import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startServer, range } from './server.ts';
import { bucketFor, pointsFor } from '../shared/engine.ts';

let s: Awaited<ReturnType<typeof startServer>>;
beforeAll(async () => void (s = await startServer()));
afterAll(() => s.app.close());

describe('health and auth', () => {
  it('reports health', async () => {
    expect((await s.call('GET', '/health')).body).toEqual({ status: 'ok' });
  });

  it('signs up, logs in, and never leaks the password hash', async () => {
    const signup = await s.call('POST', '/auth/signup', { email: 'Asha@Test.local', password: 'password1', name: 'Asha', role: 'admin' });
    expect(signup.status).toBe(201);
    expect(signup.body.user).toEqual({ id: expect.any(String), email: 'asha@test.local', name: 'Asha', role: 'fan' });
    const login = await s.call('POST', '/auth/login', { email: 'asha@test.local', password: 'password1' });
    expect(login.status).toBe(200);
    expect(login.body.token).toEqual(expect.any(String));
  });

  it('rejects bad input, duplicates and wrong passwords', async () => {
    expect((await s.call('POST', '/auth/signup', { email: 'nope', password: 'password1', name: 'A' })).status).toBe(400);
    expect((await s.call('POST', '/auth/signup', { email: 'a@test.local', password: '123', name: 'A' })).status).toBe(400);
    expect((await s.call('POST', '/auth/signup', { email: 'asha@test.local', password: 'password1', name: 'A' })).status).toBe(409);
    expect((await s.call('POST', '/auth/login', { email: 'asha@test.local', password: 'wrong' })).status).toBe(401);
    expect((await s.call('POST', '/auth/login', { email: 'ghost@test.local', password: 'wrong' })).status).toBe(401);
  });

  it('enforces roles on the server', async () => {
    const fan = await s.fan();
    expect((await s.call('POST', '/matches/demo/simulate', {})).status).toBe(401);
    expect((await s.call('POST', '/matches/demo/simulate', {}, 'forged.token.here')).status).toBe(401);
    expect((await s.call('POST', '/matches/demo/simulate', {}, fan)).status).toBe(403);
    expect((await s.call('POST', '/matches/demo/simulate', {}, await s.admin())).status).toBe(200);
    expect((await s.call('POST', '/matches', {}, fan)).status).toBe(403);
  });
});

describe('matches and balls', () => {
  it('lists the demo match and 404s unknown ones', async () => {
    expect((await s.call('GET', '/matches')).body.matches[0]).toMatchObject({ id: 'demo', status: 'live' });
    expect((await s.call('GET', '/matches/nope')).status).toBe(404);
    expect((await s.call('GET', '/matches/nope/balls')).status).toBe(404);
  });

  it('returns every ball after since, in order', async () => {
    const last = await s.bowl(8);
    const all = (await s.call('GET', '/matches/demo/balls?since=0')).body.balls;
    expect(all.map((b: { seq: number }) => b.seq)).toEqual(range(1, last.seq));
    const some = (await s.call('GET', '/matches/demo/balls?since=5')).body.balls;
    expect(some.map((b: { seq: number }) => b.seq)).toEqual(range(6, last.seq));
    expect((await s.call('GET', '/matches/demo/balls?since=-1')).status).toBe(400);
  });

  it('serves a scorecard that agrees with the last ball', async () => {
    const last = await s.bowl(3);
    const { state } = (await s.call('GET', '/matches/demo')).body;
    expect(state.innings.at(-1)).toMatchObject({ runs: last.score.runs, wickets: last.score.wickets, legalBalls: last.score.legalBalls });
  });

  it('lets an admin bowl a ball now, but not stop the demo', async () => {
    const admin = await s.admin();
    const before = (await s.call('GET', '/matches/demo')).body.match.latestSeq;
    const after = await s.call('POST', '/matches/demo/simulate', { action: 'ball', balls: 3 }, admin);
    expect(after.body.match.latestSeq).toBe(before + 3);
    expect((await s.call('POST', '/matches/demo/simulate', { action: 'stop' }, admin)).status).toBe(409);
  });

  it('finishes a normal match instead of looping', async () => {
    const admin = await s.admin();
    const team = (t: string) => ({ name: t, short: t.slice(0, 3), players: range(1, 11).map((i) => `${t} ${i}`) });
    const body = { id: 'short-one', title: 'A v B', venue: 'Here', oversPerInnings: 1, teams: [team('Aaa'), team('Bbb')] };
    expect((await s.call('POST', '/matches', body, admin)).status).toBe(201);
    await s.call('POST', '/matches/short-one/simulate', {}, admin);
    while (await s.app.simulator.bowlNext('short-one'));
    const { match, state } = (await s.call('GET', '/matches/short-one')).body;
    expect(match.status).toBe('completed');
    expect(state.result).toMatch(/won by|tied/);
    expect((await s.call('POST', '/matches/short-one/simulate', {}, admin)).status).toBe(409);
  });
});

describe('a web app on another origin', () => {
  it('passes the browser preflight and can read replies, errors included', async () => {
    const pre = await fetch(`http://${s.host}/api/matches/demo/chat`, { method: 'OPTIONS' });
    expect(pre.status).toBe(204);
    expect(pre.headers.get('access-control-allow-headers')).toMatch(/Authorization/);
    const denied = await s.call('POST', '/matches/demo/chat', { text: 'hi' });
    expect([denied.status, denied.headers.get('access-control-allow-origin')]).toEqual([401, '*']);
  });
});

describe('a backend whose web app is hosted elsewhere', () => {
  it('redirects pages there and keeps serving the API and WebSocket', async () => {
    const b = await startServer({ WEB_URL: 'https://web.example.com/' });
    const visit = async (path: string) => {
      const res = await fetch(`http://${b.host}${path}`, { redirect: 'manual' });
      return [res.status, res.headers.get('location')];
    };
    expect(await visit('/')).toEqual([302, 'https://web.example.com/']);
    expect(await visit('/login?match=demo')).toEqual([302, 'https://web.example.com/login?match=demo']);
    expect(new URL((await visit('//evil.example'))[1] as string).host).toBe('web.example.com');
    expect((await visit('/api/health'))[0]).toBe(200);
    expect((await visit('/api/nothing'))[0]).toBe(404);
    const socket = b.connect('matchId=demo');
    await socket.live();
    await socket.close();
    await b.app.close();
  });
});

describe('predictions', () => {
  it('locks started overs, blocks doubles, scores and ranks', async () => {
    // Stand at the end of over 1 of an innings that is still going, so over 2 is next.
    const at = await s.bowlUntil((b) => b.over === 1 && b.overComplete && !b.inningsComplete);
    const [ann, bob] = [await s.fan('Ann'), await s.fan('Bob')];
    const post = (token: string | undefined, over: number, bucket: string, extra = {}) =>
      s.call('POST', '/matches/demo/predictions', { innings: at.innings, over, bucket, ...extra }, token);

    expect((await post(undefined, 2, '6-10')).status).toBe(401);
    expect((await post(ann, 2, '6-11')).status).toBe(400);
    expect((await post(ann, 1, '6-10')).status).toBe(409);
    expect((await post(ann, 3, '6-10')).status).toBe(400); // two-over innings
    expect((await post(ann, 2, '6-10')).status).toBe(201);
    expect((await post(ann, 2, '11+')).body.code).toBe('already_predicted');
    // Two identical requests at once: exactly one wins.
    const race = await Promise.all([post(bob, 2, '0-5'), post(bob, 2, '0-5')]);
    expect(race.map((r) => r.status).sort()).toEqual([201, 409]);

    await s.bowl(1); // over 2 starts
    // Name the game: if that ball won the chase, over 2 would otherwise mean the next game's.
    const late = await s.fan('Late');
    expect((await post(late, 2, '0-5', { game: at.game })).body.code).toBe('locked');

    const row = async (name: string) => (await s.call('GET', '/matches/demo/leaderboard')).body.leaderboard.find((r: { name: string }) => r.name === name);
    let { state } = (await s.call('GET', '/matches/demo')).body;
    if (!state.innings.at(-1).complete) {
      expect(await row('Ann')).toMatchObject({ points: 0, predictions: 1 });
      await s.bowlUntil((b) => b.overComplete);
      ({ state } = (await s.call('GET', '/matches/demo')).body);
    }
    const runs = state.innings.at(-1).overs[1].runs;
    expect(await row('Ann')).toMatchObject({ points: pointsFor('6-10', runs) });
    expect(await row('Bob')).toMatchObject({ points: pointsFor('0-5', runs) });
    const mine = (await s.call('GET', '/matches/demo/predictions', undefined, ann)).body.predictions[0];
    expect(mine).toMatchObject({ status: 'scored', overRuns: runs, bucket: '6-10' });
    expect(bucketFor(runs)).toMatch(/0-5|6-10|11\+/);
    expect(await row('Late')).toBeUndefined();
  });

  it('opens over 1 of the next game when the demo game ends', async () => {
    const end = await s.bowlUntil((b) => b.gameComplete);
    const fan = await s.fan();
    const res = await s.call('POST', '/matches/demo/predictions', { innings: 1, over: 1, bucket: '0-5' }, fan);
    expect(res.status).toBe(201);
    expect(res.body.prediction.game).toBe(end.game + 1);
  });
});

describe('chat', () => {
  it('delivers in realtime, blocks abuse with 422 and limits to 5 per 10 seconds', async () => {
    const fan = await s.fan('Chatty');
    const socket = s.connect('matchId=demo');
    await socket.live();
    const say = (text: string) => s.call('POST', '/matches/demo/chat', { text }, fan);
    expect((await s.call('POST', '/matches/demo/chat', { text: 'hi' })).status).toBe(401);
    expect((await say('   ')).status).toBe(400);
    expect((await say('What a shot!')).status).toBe(201);
    await socket.until(() => socket.messages.some((m) => m.type === 'chat' && m.text === 'What a shot!' && m.name === 'Chatty'));
    expect((await say('you are a f.u.c.k.i.n.g idiot')).status).toBe(422);
    for (let i = 0; i < 3; i++) expect((await say(`msg ${i}`)).status).toBe(201);
    const blocked = await say('one too many');
    expect(blocked.status).toBe(429);
    expect(Number(blocked.headers.get('retry-after'))).toBeGreaterThan(0);
    const { messages } = (await s.call('GET', '/matches/demo/chat')).body;
    expect(messages.map((m: { text: string }) => m.text)).toEqual(['What a shot!', 'msg 0', 'msg 1', 'msg 2']);
    await socket.close();
  });
});

describe('ask', () => {
  it('answers from stored data and refuses the rest', async () => {
    await s.bowlUntil((b) => b.batRuns > 0);
    const fan = await s.fan();
    const ask = async (question: string) => (await s.call('POST', '/matches/demo/ask', { question }, fan)).body;
    const { state } = (await s.call('GET', '/matches/demo')).body;
    const best = Math.max(...state.innings.flatMap((i: { batters: { runs: number }[] }) => i.batters.map((b) => b.runs)));
    expect((await ask('Who is the top scorer?')).answer).toContain(String(best));
    expect(await ask('What is the weather like?')).toMatchObject({ answered: false, answer: expect.stringContaining("can't answer") });
    expect((await s.call('POST', '/matches/demo/ask', { question: '' }, fan)).status).toBe(400);
  });
});
