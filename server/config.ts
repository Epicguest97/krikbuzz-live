import { z } from 'zod';

const flag = z.enum(['true', 'false', '1', '0', '']).default('').transform((v) => v === 'true' || v === '1');
const optional = z.string().optional().transform((v) => v?.trim() || undefined);

const schema = z.object({
  NODE_ENV: z.string().default('development'),
  PORT: z.coerce.number().default(3000),
  /** Postgres connection string. Without it an embedded Postgres (PGlite) is used. */
  DATABASE_URL: optional,
  /** Where the embedded database lives. `memory://` keeps nothing. */
  PGLITE_DIR: z.string().default('.data/pg'),
  /** Set to run more than one instance. */
  REDIS_URL: optional,
  JWT_SECRET: optional,
  ADMIN_EMAIL: optional,
  ADMIN_PASSWORD: optional,
  TRUST_PROXY: flag,
  SIMULATOR: z.enum(['on', 'off']).default('on'),
  /** The contract is one ball every 3 seconds; the margin covers database latency. */
  BALL_INTERVAL_MS: z.coerce.number().min(20).max(3000).default(2500),
  DEMO_OVERS: z.coerce.number().int().min(1).max(20).default(10),
  /** The demo never ends, so old games are pruned. */
  DEMO_GAMES_KEPT: z.coerce.number().int().min(1).default(12),
  GROQ_API_KEY: optional,
  GROQ_MODEL: z.string().default('openai/gpt-oss-20b'),
  GEMINI_API_KEY: optional,
  GEMINI_MODEL: z.string().default('gemini-3.5-flash-lite'),
  OPENROUTER_API_KEY: optional,
  OPENROUTER_MODEL: z.string().default('openrouter/free'),
  /** Caps commentary calls so chat moderation and "Ask" keep their share of the quota. */
  COMMENTARY_CALLS_PER_MIN: z.coerce.number().min(1).default(8),
  PUSH_CONTACT: z.string().default('https://github.com'),
});

export type Config = z.infer<typeof schema> & { jwtSecret: string };

export function loadConfig(env: Record<string, string | undefined> = process.env): Config {
  const c = schema.parse(env);
  if (c.NODE_ENV === 'production' && (c.JWT_SECRET?.length ?? 0) < 32)
    throw new Error('JWT_SECRET must be set to at least 32 characters in production');
  return { ...c, jwtSecret: c.JWT_SECRET ?? 'development-only-secret-do-not-deploy' };
}
