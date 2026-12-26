import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import pg from 'pg';
import { startServer } from './server.ts';

/** Two real instances on one Postgres and one Redis. CI provides both; the database must be empty. */
const { TEST_DATABASE_URL, TEST_REDIS_URL } = process.env;

describe.skipIf(!TEST_DATABASE_URL || !TEST_REDIS_URL)('two instances', () => {
  /** `a` is the instance holding the simulator lease, `b` the one on standby. */
  let a: Awaited<ReturnType<typeof startServer>>;
  let b: Awaited<ReturnType<typeof startServer>>;
  const env = { DATABASE_URL: TEST_DATABASE_URL!, REDIS_URL: TEST_REDIS_URL!, SIMULATOR: 'on', BALL_INTERVAL_MS: '100' };
  beforeAll(async () => {
    // Booting together also exercises concurrent migrations.
    const both = await Promise.all([startServer(env), startServer(env)]);
    const db = new pg.Client(TEST_DATABASE_URL!);
    await db.connect();
    const holder = async () => (await db.query(`SELECT lease_holder FROM matches WHERE id = 'demo'`)).rows[0].lease_holder;
    await vi.waitFor(async () => expect(await holder()).toBeTruthy(), 5000);
    [a, b] = (await holder()) === both[0].app.instanceId ? both : [both[1], both[0]];
    await db.end();
  });
  afterAll(() => b.app.close());

  it('shares balls, chat and rate limits, and survives losing the instance that bowls', async () => {
    const [onA, onB] = [a.connect('matchId=demo&since=0'), b.connect('matchId=demo&since=0')];
    await Promise.all([onA.live(), onB.live()]);
    await onB.until(() => onB.balls().length >= 20);
    await onA.until(() => onA.balls().length >= 20);
    expect(onA.seqs().slice(0, 20)).toEqual(onB.seqs().slice(0, 20));

    const fan = await a.fan('Traveller');
    const say = (s: typeof a, text: string) => s.call('POST', '/matches/demo/chat', { text }, fan);
    expect((await say(a, 'hello from A')).status).toBe(201);
    await onB.until(() => onB.messages.some((m) => m.type === 'chat' && m.text === 'hello from A'));
    const rest = [await say(b, '2'), await say(a, '3'), await say(b, '4'), await say(a, '5'), await say(b, '6')];
    expect(rest.map((r) => r.status)).toEqual([201, 201, 201, 201, 429]);

    await a.app.close();
    const at = onB.seqs().at(-1)!;
    await onB.until(() => onB.seqs().at(-1)! >= at + 15);
    expect(onB.seqs().every((q, i) => q === i + 1)).toBe(true);
    await onB.close();
  });
});
