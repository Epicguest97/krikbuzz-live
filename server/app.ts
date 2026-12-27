import { createServer, type Server } from 'node:http';
import { existsSync } from 'node:fs';
import path from 'node:path';
import compression from 'compression';
import express, { type NextFunction, type Request, type Response } from 'express';
import { Redis } from 'ioredis';
import { z } from 'zod';
import type { Config } from './config.ts';
import { openDb } from './db.ts';
import { Auth } from './auth.ts';
import { HttpError, badRequest, conflict, notFound, tooMany } from './errors.ts';
import { Matches } from './matches.ts';
import { Predictions } from './predictions.ts';
import { Chat } from './chat.ts';
import { Push } from './push.ts';
import { MemoryLimiter, RedisLimiter } from './rateLimit.ts';
import { LocalBus, RedisBus } from './realtime/bus.ts';
import { Hub } from './realtime/hub.ts';
import { Simulator } from './simulator/runner.ts';
import { seedMatches } from './seed.ts';
import { LlmClient, type Llm } from './ai/llm.ts';
import { Commentator } from './ai/commentary.ts';
import { summariseInnings } from './ai/summary.ts';
import { askMatch } from './ai/ask.ts';
import { BUCKETS } from '../shared/engine.ts';

export interface App {
  server: Server;
  simulator: Simulator;
  instanceId: string;
  close(): Promise<void>;
}

const email = z.string().trim().toLowerCase().max(254).pipe(z.email('Enter a valid email address.'));
const signupBody = z.object({
  email,
  password: z.string().min(6, 'Use at least 6 characters for the password.').max(200),
  name: z.string().trim().min(1, 'Enter your name.').max(40),
});
const loginBody = z.object({ email, password: z.string().min(1).max(200) });
const predictionBody = z.object({
  innings: z.number().int().min(1).max(2),
  over: z.number().int().min(1).max(50),
  bucket: z.enum(BUCKETS as ['0-5', '6-10', '11+'], 'bucket must be 0-5, 6-10 or 11+.'),
  game: z.number().int().min(1).optional(),
});
const chatBody = z.object({ text: z.string().trim().min(1, 'Write a message first.').max(300, 'Keep messages under 300 characters.') });
const askBody = z.object({ question: z.string().trim().min(1, 'Ask a question first.').max(300, 'Keep questions under 300 characters.') });
const simulateBody = z
  .object({ action: z.enum(['start', 'stop', 'ball']).default('start'), balls: z.number().int().min(1).max(6).default(1), intervalMs: z.number().int().min(500).max(3000).optional() })
  .prefault({});
const team = z.object({ name: z.string().trim().min(1).max(40), short: z.string().trim().min(2).max(4), players: z.array(z.string().trim().min(1).max(40)).length(11) });
const matchBody = z.object({
  id: z.string().regex(/^[a-z0-9-]{2,40}$/),
  title: z.string().trim().min(1).max(80),
  venue: z.string().trim().min(1).max(80),
  oversPerInnings: z.number().int().min(1).max(20),
  teams: z.tuple([team, team]).refine((t) => new Set(t.flatMap((x) => x.players)).size === 22 && t[0].name !== t[1].name, 'Team and player names must be unique.'),
});
const subscriptionBody = z.object({ endpoint: z.url().max(1000), keys: z.object({ p256dh: z.string().max(200), auth: z.string().max(100) }) });

function parse<T>(schema: z.ZodType<T>, value: unknown): T {
  const r = schema.safeParse(value);
  if (r.success) return r.data;
  const issue = r.error.issues[0]!;
  throw badRequest(issue.message.startsWith('Invalid') ? `${issue.path.join('.') || 'body'}: ${issue.message}` : issue.message);
}

export async function createApp(config: Config, overrides: { llm?: Llm } = {}): Promise<App> {
  const db = await openDb({ url: config.DATABASE_URL, host: config.PGHOST, dir: config.PGLITE_DIR });
  const redis = config.REDIS_URL ? new Redis(config.REDIS_URL, { maxRetriesPerRequest: 1 }) : null;
  redis?.on('error', (err) => console.error('redis:', err.message));

  const bus = redis ? await new RedisBus(redis).start() : new LocalBus();
  const limiter = redis ? new RedisLimiter(redis) : new MemoryLimiter();
  const llm = overrides.llm ?? new LlmClient(config);
  const auth = new Auth(db, config.jwtSecret);
  const matches = new Matches(db);
  const predictions = new Predictions(db, matches);
  const chat = new Chat(db, bus, limiter, llm);
  const push = await Push.create(db, config.PUSH_CONTACT);
  const hub = new Hub(matches, bus);
  const simulator = new Simulator(db, matches, predictions, bus, { gamesKept: config.DEMO_GAMES_KEPT });
  const commentator = new Commentator(db, bus, llm, config.COMMENTARY_CALLS_PER_MIN);

  await seedMatches(db, config);
  if (config.ADMIN_EMAIL && config.ADMIN_PASSWORD) await auth.ensureAdmin(config.ADMIN_EMAIL, config.ADMIN_PASSWORD);

  const logged = (what: string) => (err: Error) => console.error(`${what}:`, err.message);
  simulator.onBall(({ ball, state, match }) => {
    if (hub.viewers(match.id) > 0) commentator.add(ball, match.config);
    if (ball.wicket) push.wicket(ball).catch(logged('push'));
    if (ball.inningsComplete) summariseInnings({ db, bus, llm }, match.id, match.config, state).catch(logged('summary'));
  });

  const limit = async (key: string, max: number, windowMs: number, message: string) => {
    const wait = await limiter.hit(key, max, windowMs);
    if (wait > 0) throw tooMany(message, wait);
  };

  const app = express();
  app.disable('x-powered-by');
  if (config.TRUST_PROXY) app.set('trust proxy', config.TRUST_PROXY);
  app.use((_req, res, next) => {
    res.set({
      'Content-Security-Policy':
        "default-src 'self'; connect-src 'self' ws: wss:; img-src 'self' data:; style-src 'self' 'unsafe-inline'; font-src 'self' data:; frame-ancestors 'none'; base-uri 'self'; form-action 'self'",
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'same-origin',
    });
    next();
  });
  app.use(compression());

  const api = express.Router();
  // The web app may be hosted elsewhere. Any origin is safe here: requests are
  // authorised by a bearer token the page must hold, never by a cookie.
  api.use((req, res, next) => {
    res.set('Access-Control-Allow-Origin', '*');
    if (req.method !== 'OPTIONS') return next();
    res.set({ 'Access-Control-Allow-Methods': 'GET, POST, DELETE', 'Access-Control-Allow-Headers': 'Authorization, Content-Type', 'Access-Control-Max-Age': '7200' });
    res.status(204).end();
  });
  api.use(express.json({ limit: '20kb' }));
  api.use((_req, res, next) => {
    res.set('Cache-Control', 'no-store');
    next();
  });

  api.get('/health', (_req, res) => void res.json({ status: 'ok' }));

  api.post('/auth/signup', async (req, res) => {
    const body = parse(signupBody, req.body);
    await limit(`signup:${req.ip}`, 200, 600_000, 'Too many sign-ups from this network. Try again in a few minutes.');
    res.status(201).json(await auth.signup(body.email, body.password, body.name));
  });
  api.post('/auth/login', async (req, res) => {
    const body = parse(loginBody, req.body);
    await limit(`login:${req.ip}:${body.email}`, 20, 300_000, 'Too many login attempts. Try again in a few minutes.');
    res.json(await auth.login(body.email, body.password));
  });
  api.get('/auth/me', auth.requireUser, (req, res) => void res.json({ user: req.user }));

  api.get('/matches', async (_req, res) => void res.json({ matches: await matches.list() }));
  api.post('/matches', auth.requireUser, auth.requireAdmin, async (req, res) => {
    const b = parse(matchBody, req.body);
    const [row] = await db.query(
      `INSERT INTO matches (id, title, venue, config, interval_ms) VALUES ($1, $2, $3, $4, $5) ON CONFLICT DO NOTHING RETURNING id`,
      [b.id, b.title, b.venue, JSON.stringify({ teams: b.teams, oversPerInnings: b.oversPerInnings }), config.BALL_INTERVAL_MS],
    );
    if (!row) throw conflict('match_exists', 'A match with this id already exists.');
    res.status(201).json({ match: matches.summary(await matches.get(b.id)) });
  });

  api.get('/matches/:id', async (req, res) => {
    const m = await matches.get(req.params.id);
    const [state, summaries] = await Promise.all([matches.state(m), matches.summaries(m.id, m.game)]);
    res.json({ match: matches.summary(m), state, summaries, viewers: hub.viewers(m.id) });
  });
  api.get('/matches/:id/balls', async (req, res) => {
    const raw = req.query.since ?? '0';
    if (typeof raw !== 'string' || !/^\d{1,9}$/.test(raw)) throw badRequest('since must be a whole number, 0 or more.');
    const m = await matches.get(req.params.id);
    const oldestSeq = await matches.oldestSeq(m.id);
    res.json({ balls: await matches.balls(m.id, Number(raw)), oldestSeq, truncated: Number(raw) < oldestSeq - 1 });
  });

  api.post('/matches/:id/predictions', auth.requireUser, async (req, res) => {
    const body = parse(predictionBody, req.body);
    res.status(201).json({ prediction: await predictions.place(req.user!.id, String(req.params.id), body) });
  });
  api.get('/matches/:id/predictions', auth.requireUser, async (req, res) => {
    const m = await matches.get(String(req.params.id));
    res.json({ predictions: await predictions.mine(req.user!.id, m.id) });
  });
  api.get('/matches/:id/leaderboard', async (req, res) => {
    const m = await matches.get(req.params.id);
    res.json({ leaderboard: await predictions.leaderboard(m.id) });
  });

  api.get('/matches/:id/chat', async (req, res) => {
    const m = await matches.get(req.params.id);
    res.json({ messages: await chat.history(m.id) });
  });
  api.post('/matches/:id/chat', auth.requireUser, async (req, res) => {
    const { text } = parse(chatBody, req.body);
    const m = await matches.get(String(req.params.id));
    res.status(201).json({ message: await chat.post(req.user!, m.id, text) });
  });

  api.post('/matches/:id/ask', auth.requireUser, async (req, res) => {
    const { question } = parse(askBody, req.body);
    await limit(`ask:${req.user!.id}`, 30, 60_000, 'That is a lot of questions. Try again in a minute.');
    const m = await matches.get(String(req.params.id));
    res.json(await askMatch(question, m.config, await matches.state(m), llm));
  });

  api.post('/matches/:id/simulate', auth.requireUser, auth.requireAdmin, async (req, res) => {
    const { action, balls, intervalMs } = parse(simulateBody, req.body);
    const id = String(req.params.id);
    const m = await matches.get(id);
    if (action === 'stop') {
      if (m.loop) throw conflict('always_live', 'The demo match is always live and cannot be stopped.');
      await db.query(`UPDATE matches SET status = 'upcoming' WHERE id = $1 AND status = 'live'`, [id]);
    } else {
      if (m.status === 'completed') throw conflict('completed', 'This match has finished.');
      await db.query(`UPDATE matches SET status = 'live', interval_ms = coalesce($2::int, interval_ms) WHERE id = $1 AND status <> 'completed'`, [id, intervalMs ?? null]);
      if (action === 'ball') for (let i = 0; i < balls; i++) await simulator.bowlNext(id, true);
      if (config.SIMULATOR === 'on') simulator.ensureRunning(id);
    }
    res.json({ match: matches.summary(await matches.get(id)) });
  });

  api.get('/push/key', (_req, res) => void res.json({ publicKey: push.publicKey }));
  api.post('/matches/:id/push', auth.requireUser, async (req, res) => {
    const m = await matches.get(String(req.params.id));
    await push.subscribe(req.user!.id, m.id, parse(subscriptionBody, req.body));
    res.status(201).json({ ok: true });
  });
  api.delete('/push', auth.requireUser, async (req, res) => {
    await push.unsubscribe(req.user!.id, parse(z.object({ endpoint: z.string() }), req.body).endpoint);
    res.json({ ok: true });
  });
  api.use(() => {
    throw notFound('No such endpoint.');
  });
  app.use('/api', api);

  const web = path.resolve('dist/web');
  if (config.WEB_URL) {
    // Temporary, so browsers do not remember it if the web app moves. The path always follows our own origin.
    app.get('/{*path}', (req, res) => res.redirect(302, config.WEB_URL + (req.originalUrl.startsWith('/') ? req.originalUrl : '/')));
  } else if (existsSync(web)) {
    app.use('/assets', express.static(path.join(web, 'assets'), { immutable: true, maxAge: '1y', fallthrough: false }));
    app.use(express.static(web, { setHeaders: (res) => void res.setHeader('Cache-Control', 'no-cache') }));
    app.get('/{*path}', (_req, res) => void res.set('Cache-Control', 'no-cache').sendFile(path.join(web, 'index.html')));
  }

  app.use((err: Error & { status?: number }, _req: Request, res: Response, _next: NextFunction) => {
    if (err instanceof HttpError) return void res.status(err.status).set(err.headers).json({ error: err.message, code: err.code });
    // Body parser and static file errors carry a 4xx status of their own.
    if (err.status && err.status < 500) return void res.status(err.status).json({ error: 'The request could not be read.', code: 'bad_request' });
    console.error(err);
    res.status(500).json({ error: 'Something went wrong on our side. Try again.', code: 'internal' });
  });

  const server = createServer(app);
  hub.attach(server);
  if (config.SIMULATOR === 'on') await simulator.startAll();

  return {
    server,
    simulator,
    instanceId: bus.instanceId,
    async close() {
      commentator.stop();
      await simulator.stop().catch(logged('simulator stop'));
      hub.close();
      await new Promise<void>((done) => {
        server.close(() => done());
        server.closeAllConnections();
      });
      await bus.close();
      redis?.disconnect();
      await db.close();
    },
  };
}
