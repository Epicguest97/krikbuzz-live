import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startServer, range } from './server.ts';
import { applyBall, newGame } from '../shared/engine.ts';

let s: Awaited<ReturnType<typeof startServer>>;
beforeAll(async () => void (s = await startServer({ SIMULATOR: 'on', BALL_INTERVAL_MS: '30' })));
afterAll(() => s.app.close());

const isContiguous = (seqs: number[]) => seqs.every((q, i) => i === 0 || q === seqs[i - 1]! + 1);

describe('websocket', () => {
  it('replays missed balls in order, then goes live, with no gap or repeat', async () => {
    const first = s.connect('matchId=demo&since=0');
    await first.until(() => first.balls().length >= 20);
    await first.close();
    const last = first.seqs().at(-1)!;
    await new Promise((r) => setTimeout(r, 400));

    const again = s.connect(`matchId=demo&since=${last}`);
    await again.live();
    await again.until(() => again.balls().length >= 25);
    const seqs = again.seqs();
    expect(seqs[0]).toBe(last + 1);
    expect(isContiguous(seqs)).toBe(true);
    await again.close();
  });

  it('sends every ball to 50 clients that join while balls are being bowled', async () => {
    const clients = await Promise.all(
      range(1, 50).map(async (i) => {
        await new Promise((r) => setTimeout(r, i * 7));
        return s.connect('matchId=demo&since=0');
      }),
    );
    await Promise.all(clients.map((c) => c.live()));
    const target = Math.max(...clients.map((c) => c.seqs().at(-1)!)) + 20;
    await Promise.all(clients.map((c) => c.until(() => c.seqs().at(-1)! >= target)));
    for (const c of clients) expect(c.seqs().filter((q) => q <= target)).toEqual(range(1, target));
    await Promise.all(clients.map((c) => c.close()));
  });

  it('lets a client rebuild the exact server scorecard from the socket alone', async () => {
    const { match } = (await s.call('GET', '/matches/demo')).body;
    const c = s.connect('matchId=demo&since=0');
    await c.until(() => c.balls().length >= 40);
    let state = newGame(1, 0);
    const config = { teams: match.teams, oversPerInnings: match.oversPerInnings };
    for (const b of c.balls()) {
      state = applyBall(config, state, b);
      expect(state.innings.at(-1)).toMatchObject({ runs: b.score.runs, wickets: b.score.wickets, legalBalls: b.score.legalBalls });
    }
    await c.close();
  });

  it('sends only live balls without since, and clamps a since from the future', async () => {
    for (const query of ['matchId=demo', 'matchId=demo&since=999999']) {
      const c = s.connect(query);
      await c.until(() => c.balls().length >= 2);
      const hello = c.messages[0]!;
      expect(hello.type === 'hello' && c.seqs()[0] === hello.latestSeq + 1).toBe(true);
      await c.close();
    }
  });

  it('closes unknown matches with a clear code', async () => {
    const c = s.connect('matchId=nope');
    expect(await new Promise((r) => c.ws.on('close', r))).toBe(4404);
  });
});

describe('retention', () => {
  it('prunes old demo games and says so', async () => {
    const t = await startServer({ DEMO_GAMES_KEPT: '1', DEMO_OVERS: '1' });
    await t.bowlUntil((b) => b.gameComplete && b.game === 3);
    await expect.poll(async () => (await t.call('GET', '/matches/demo/balls?since=0')).body.balls[0].game).toBe(3);
    const { balls, truncated, oldestSeq } = (await t.call('GET', '/matches/demo/balls?since=0')).body;
    expect(truncated).toBe(true);
    expect(balls[0].seq).toBe(oldestSeq);
    await t.app.close();
  });
});
