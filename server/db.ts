import { mkdirSync } from 'node:fs';
import pg from 'pg';
import { PGlite } from '@electric-sql/pglite';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type Row = Record<string, any>;
export interface Queryable {
  query<T extends Row = Row>(sql: string, params?: unknown[]): Promise<T[]>;
}
export interface Db extends Queryable {
  tx<T>(fn: (q: Queryable) => Promise<T>): Promise<T>;
  close(): Promise<void>;
}

/** Real Postgres when a URL or PGHOST is given, otherwise embedded Postgres. The SQL is the same. */
export async function openDb(opts: { url?: string; host?: string; dir: string }): Promise<Db> {
  const db = opts.url || opts.host ? openPostgres(opts.url) : await openEmbedded(opts.dir);
  await migrate(db);
  return db;
}

function openPostgres(url?: string): Db {
  const pool = new pg.Pool({ connectionString: url, max: 10, connectionTimeoutMillis: 10_000 });
  pool.on('error', (err) => console.error('postgres: idle connection failed:', err.message));
  const wrap = (c: pg.Pool | pg.PoolClient): Queryable => ({
    query: async <T extends Row>(sql: string, params?: unknown[]) => (await c.query(sql, params as unknown[])).rows as T[],
  });
  return {
    ...wrap(pool),
    async tx(fn) {
      const client = await pool.connect();
      let broken: Error | undefined;
      try {
        await client.query('BEGIN');
        const result = await fn(wrap(client));
        await client.query('COMMIT');
        return result;
      } catch (err) {
        await client.query('ROLLBACK').catch((e: Error) => (broken = e));
        throw err;
      } finally {
        client.release(broken);
      }
    },
    close: () => pool.end(),
  };
}

async function openEmbedded(dir: string): Promise<Db> {
  if (!dir.startsWith('memory://')) mkdirSync(dir, { recursive: true });
  const lite = await PGlite.create(dir);
  const wrap = (c: Pick<PGlite, 'query'>): Queryable => ({
    query: async <T extends Row>(sql: string, params?: unknown[]) => (await c.query<T>(sql, params)).rows,
  });
  return {
    ...wrap(lite),
    tx: (fn) => lite.transaction((t) => fn(wrap(t as unknown as PGlite))) as Promise<never>,
    close: () => lite.close(),
  };
}

const MIGRATIONS: string[][] = [
  [
    `CREATE TABLE users (
      id uuid PRIMARY KEY,
      email text NOT NULL UNIQUE,
      name text NOT NULL,
      password_hash text NOT NULL,
      role text NOT NULL DEFAULT 'fan' CHECK (role IN ('fan', 'admin')),
      created_at timestamptz NOT NULL DEFAULT now()
    )`,
    // The position columns (game, innings, over_no) are what prediction locking reads.
    `CREATE TABLE matches (
      id text PRIMARY KEY,
      title text NOT NULL,
      venue text NOT NULL,
      config jsonb NOT NULL,
      loop boolean NOT NULL DEFAULT false,
      status text NOT NULL DEFAULT 'upcoming' CHECK (status IN ('upcoming', 'live', 'completed')),
      interval_ms int NOT NULL,
      latest_seq int NOT NULL DEFAULT 0,
      game int NOT NULL DEFAULT 1,
      game_start_seq int NOT NULL DEFAULT 1,
      innings int NOT NULL DEFAULT 0,
      over_no int NOT NULL DEFAULT 0,
      innings_complete boolean NOT NULL DEFAULT false,
      game_complete boolean NOT NULL DEFAULT false,
      lease_holder text,
      lease_expires timestamptz,
      created_at timestamptz NOT NULL DEFAULT now()
    )`,
    `CREATE TABLE balls (
      match_id text NOT NULL REFERENCES matches(id) ON DELETE CASCADE,
      seq int NOT NULL,
      game int NOT NULL,
      innings int NOT NULL,
      over_no int NOT NULL,
      ball_in_over int NOT NULL,
      batting_team text NOT NULL,
      bowling_team text NOT NULL,
      striker text NOT NULL,
      non_striker text NOT NULL,
      bowler text NOT NULL,
      bat_runs int NOT NULL,
      extras int NOT NULL,
      extra_type text CHECK (extra_type IN ('wide', 'noball', 'bye', 'legbye')),
      legal boolean NOT NULL,
      free_hit boolean NOT NULL,
      wicket jsonb,
      score jsonb NOT NULL,
      target int,
      over_complete boolean NOT NULL,
      innings_complete boolean NOT NULL,
      game_complete boolean NOT NULL,
      result text,
      commentary text NOT NULL,
      commentary_source text NOT NULL CHECK (commentary_source IN ('template', 'ai')),
      created_at timestamptz NOT NULL,
      PRIMARY KEY (match_id, seq)
    )`,
    `CREATE TABLE predictions (
      id uuid PRIMARY KEY,
      user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      match_id text NOT NULL REFERENCES matches(id) ON DELETE CASCADE,
      game int NOT NULL,
      innings int NOT NULL,
      over_no int NOT NULL,
      bucket text NOT NULL CHECK (bucket IN ('0-5', '6-10', '11+')),
      status text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'scored', 'void')),
      points int,
      over_runs int,
      created_at timestamptz NOT NULL DEFAULT now(),
      UNIQUE (match_id, game, innings, over_no, user_id)
    )`,
    `CREATE INDEX predictions_by_user ON predictions (user_id, match_id, created_at DESC)`,
    `CREATE TABLE chat_messages (
      id int GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
      match_id text NOT NULL REFERENCES matches(id) ON DELETE CASCADE,
      user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      body text NOT NULL,
      created_at timestamptz NOT NULL DEFAULT now()
    )`,
    `CREATE INDEX chat_by_match ON chat_messages (match_id, id DESC)`,
    `CREATE TABLE innings_summaries (
      match_id text NOT NULL REFERENCES matches(id) ON DELETE CASCADE,
      game int NOT NULL,
      innings int NOT NULL,
      batting_team text NOT NULL,
      summary text NOT NULL,
      highlights jsonb NOT NULL,
      source text NOT NULL,
      created_at timestamptz NOT NULL DEFAULT now(),
      PRIMARY KEY (match_id, game, innings)
    )`,
    `CREATE TABLE push_subscriptions (
      endpoint text PRIMARY KEY,
      match_id text NOT NULL REFERENCES matches(id) ON DELETE CASCADE,
      user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      keys jsonb NOT NULL,
      created_at timestamptz NOT NULL DEFAULT now()
    )`,
    `CREATE TABLE settings (key text PRIMARY KEY, value jsonb NOT NULL)`,
  ],
];

async function migrate(db: Db) {
  await db.tx(async (q) => {
    // Two instances may boot at once; the second waits here and finds nothing to do.
    await q.query('SELECT pg_advisory_xact_lock(727001)');
    await q.query('CREATE TABLE IF NOT EXISTS schema_migrations (version int PRIMARY KEY)');
    const [row] = await q.query<{ v: number }>('SELECT coalesce(max(version), 0)::int AS v FROM schema_migrations');
    for (let v = row!.v; v < MIGRATIONS.length; v++) {
      for (const statement of MIGRATIONS[v]!) await q.query(statement);
      await q.query('INSERT INTO schema_migrations VALUES ($1)', [v + 1]);
    }
  });
}
