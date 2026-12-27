import { z } from 'zod';

/** How many proxies sit in front. `true` means one. */
const hops = z.string().default('').transform((v) => (v === 'true' ? 1 : v === 'false' || v === '' ? 0 : Number(v))).pipe(z.number().int().min(0).max(5));
const optional = z.string().optional().transform((v) => v?.trim() || undefined);

const schema = z.object({
  NODE_ENV: z.string().default('development'),
  PORT: z.coerce.number().default(3000),
  /** Postgres connection string. Without it an embedded Postgres (PGlite) is used. */
  DATABASE_URL: optional,
  /** Alternative to DATABASE_URL: the standard PG* variables, which the driver reads itself. */
  PGHOST: optional,
  /** Where the embedded database lives. `memory://` keeps nothing. */
  PGLITE_DIR: z.string().default('.data/pg'),
  /** Set to run more than one instance. */
  REDIS_URL: optional,
  /** Where the web app is hosted, if not here. Pages are then redirected to it. */
  WEB_URL: z.url({ protocol: /^https?$/ }).transform((u) => new URL(u).origin).optional().or(z.literal('').transform(() => undefined)),
  JWT_SECRET: optional,
  ADMIN_EMAIL: optional,
  ADMIN_PASSWORD: optional,
  TRUST_PROXY: hops,
  SIMULATOR: z.enum(['on', 'off']).default('on'),
  /** The contract is one ball every 3 seconds; the margin covers database latency. */
  BALL_INTERVAL_MS: z.coerce.number().min(20).max(3000).default(2500),
  DEMO_OVERS: z.coerce.number().int().min(1).max(20).default(10),
  /** The demo never ends, so old games are pruned. */
  DEMO_GAMES_KEPT: z.coerce.number().int().min(1).default(12),
  GROQ_API_KEY: optional,
  GROQ_MODEL: z.string().default('openai/gpt-oss-120b,openai/gpt-oss-20b'),
  GEMINI_API_KEY: optional,
  GEMINI_MODEL: z.string().default('gemini-3.5-flash-lite'),
  OPENROUTER_API_KEY: optional,
  OPENROUTER_MODEL: z.string().default('openrouter/free'),
  /** Caps commentary calls so chat moderation and "Ask" keep their share of the quota. */
  COMMENTARY_CALLS_PER_MIN: z.coerce.number().min(1).default(8),
  /** Commentary and summaries stop after this many calls a day, leaving the rest of a small daily quota to fans. */
  LLM_BACKGROUND_CALLS_PER_DAY: z.coerce.number().int().min(0).default(1_000_000),
  PUSH_CONTACT: z.string().default('https://github.com'),
});

export type Config = z.infer<typeof schema> & { jwtSecret: string };

export function loadConfig(env: Record<string, string | undefined> = process.env): Config {
  const c = schema.parse(env);
  if (c.NODE_ENV === 'production' && (c.JWT_SECRET?.length ?? 0) < 32)
    throw new Error('JWT_SECRET must be set to at least 32 characters in production');
  return { ...c, jwtSecret: c.JWT_SECRET ?? 'development-only-secret-do-not-deploy' };
}
