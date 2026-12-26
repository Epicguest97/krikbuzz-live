import { describe, expect, it } from 'vitest';
import { applyBall, bucketFor, newGame, pointsFor, predictableOver, replay, scoreDelivery } from '../shared/engine.ts';
import type { Ball } from '../shared/types.ts';
import { bowl, chooseBowler } from '../server/simulator/deliveries.ts';
import { config, extra, play, run, wicket } from './helpers.ts';

describe('scoring', () => {
  it('counts only legal balls towards the over', () => {
    const { innings, balls } = play(config(), [run(1), extra('wide', 1), extra('noball', 1, 4), run(0), run(2)]);
    expect(innings.legalBalls).toBe(3);
    expect(balls.at(-1)!.score.overs).toBe('0.3');
    expect(innings.runs).toBe(1 + 1 + 5 + 0 + 2);
    expect(balls.at(-1)!.score.runRate).toBe(18);
  });

  it('completes an over after six legal balls and swaps the strike', () => {
    const { innings, balls } = play(config(), [run(0), run(0), extra('wide', 1), run(0), run(0), run(0), run(0)]);
    expect(balls.map((b) => b.overComplete)).toEqual([false, false, false, false, false, false, true]);
    expect(innings.striker).toBe('Alpha2');
  });

  it('rotates strike on runs actually run, not on the penalty', () => {
    expect(play(config(), [run(1)]).innings.striker).toBe('Alpha2');
    expect(play(config(), [extra('wide', 1)]).innings.striker).toBe('Alpha1');
    expect(play(config(), [extra('wide', 2)]).innings.striker).toBe('Alpha2');
    expect(play(config(), [extra('noball', 1, 1)]).innings.striker).toBe('Alpha2');
    expect(play(config(), [extra('legbye', 1)]).innings.striker).toBe('Alpha2');
  });

  it('charges wides and no-balls to the bowler but not byes', () => {
    const { innings } = play(config(), [extra('wide', 1), extra('noball', 1, 2), extra('bye', 4), extra('legbye', 1), run(3)]);
    expect(innings.bowlers[0]!.runs).toBe(1 + 3 + 3);
    expect(innings.runs).toBe(1 + 3 + 4 + 1 + 3);
  });

  it('awards a maiden only when the bowler concedes nothing', () => {
    const dots = Array.from({ length: 5 }, () => run(0));
    expect(play(config(), [...dots, extra('bye', 4)]).innings.bowlers[0]!.maidens).toBe(1);
    expect(play(config(), [...dots, run(1)]).innings.bowlers[0]!.maidens).toBe(0);
    expect(play(config(), [extra('noball', 1), ...dots, run(0)]).innings.bowlers[0]!.maidens).toBe(0);
    expect(play(config(), [extra('wide', 1), ...dots, run(0)]).innings.bowlers[0]!.maidens).toBe(0);
  });

  it('does not credit a run out to the bowler and brings in the next batter', () => {
    const { innings } = play(config(), [wicket('run out', 1), wicket('bowled')]);
    expect(innings.wickets).toBe(2);
    expect(innings.bowlers[0]!.wickets).toBe(1);
    expect(innings.batters.map((b) => b.name)).toContain('Alpha4');
    expect([innings.striker, innings.nonStriker]).not.toContain('Alpha1');
  });

  it('keeps the free hit through a wide', () => {
    const { balls } = play(config(), [extra('noball', 1), extra('wide', 1), run(0), run(0)]);
    expect(balls.map((b) => b.freeHit)).toEqual([false, true, true, false]);
  });

  it('ends an innings when all out, and gives the result', () => {
    const allOut = Array.from({ length: 10 }, () => wicket());
    const first = play(config(2), [run(4), ...allOut]);
    expect(first.innings.complete).toBe(true);
    const chase = play(config(2), [run(4), ...allOut, run(4), run(1)]);
    expect(chase.state.innings[1]!.target).toBe(5);
    expect(chase.state.result).toBe('Beta won by 10 wickets');
    expect(play(config(2), [run(4), ...allOut, run(4), ...allOut]).state.result).toBe('Match tied');
    expect(play(config(2), [run(4), ...allOut, run(3), ...allOut]).state.result).toBe('Alpha won by 1 run');
  });

  it('rolls into a new game with the sequence still increasing', () => {
    const over = Array.from({ length: 6 }, () => run(0));
    const { balls, state } = play(config(1), [...over, ...over, run(6)]);
    expect(balls.at(-1)).toMatchObject({ seq: 13, game: 2, innings: 1, over: 1, battingTeam: 'Beta' });
    expect(state.innings).toHaveLength(1);
  });
});

describe('predictions', () => {
  it.each([[0, '0-5'], [5, '0-5'], [6, '6-10'], [10, '6-10'], [11, '11+'], [36, '11+']])('%i runs is %s', (r, b) =>
    expect(bucketFor(r)).toBe(b));
  it('gives 10, 3 or 0', () => {
    expect(pointsFor('6-10', 7)).toBe(10);
    expect(pointsFor('0-5', 7)).toBe(3);
    expect(pointsFor('11+', 7)).toBe(3);
    expect(pointsFor('0-5', 12)).toBe(0);
  });
});

describe('predictableOver', () => {
  const dots = (n: number) => Array.from({ length: n }, () => run(0));
  it.each([
    [0, { game: 1, innings: 1, over: 1 }],
    [1, { game: 1, innings: 1, over: 2 }],
    [6, { game: 1, innings: 1, over: 2 }],
    [7, { game: 1, innings: 2, over: 1 }],
    [12, { game: 1, innings: 2, over: 1 }],
    [19, { game: 2, innings: 1, over: 1 }],
  ])('after %i balls', (n, expected) => expect(predictableOver(config(2), play(config(2), dots(n)).state, true)).toEqual(expected));
  it('is null at the end of a match that does not loop', () =>
    expect(predictableOver(config(1), play(config(1), dots(12)).state, false)).toBeNull());
});

describe('simulator invariants', () => {
  it('holds over 300 random games', () => {
    let seed = 42;
    const rng = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 2 ** 32);
    const cfg = config(10);
    let state = newGame(1, 0);
    let game: Ball[] = [];
    const seen = new Set<string>();
    while (state.game <= 300) {
      const bowler = chooseBowler(cfg, state, rng);
      const ball = scoreDelivery(cfg, state, bowl(cfg, state, bowler, rng), { matchId: 'm', bowler, ts: 0 });
      state = applyBall(cfg, state, ball);
      game.push(ball);
      seen.add(ball.wicket?.kind ?? ball.extraType ?? String(ball.batRuns));
      if (ball.freeHit && ball.wicket) expect(ball.wicket.kind).toBe('run out');
      if (!ball.inningsComplete) continue;
      const inn = state.innings.at(-1)!;
      const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0);
      const extras = sum(Object.values(inn.extras));
      expect(sum(inn.batters.map((b) => b.runs)) + extras).toBe(inn.runs);
      expect(sum(inn.bowlers.map((b) => b.runs)) + inn.extras.bye + inn.extras.legbye).toBe(inn.runs);
      expect(sum(inn.bowlers.map((b) => b.legalBalls))).toBe(inn.legalBalls);
      expect(sum(inn.overs.map((o) => o.runs))).toBe(inn.runs);
      expect(inn.batters.filter((b) => b.out)).toHaveLength(inn.wickets);
      expect(Math.max(...inn.bowlers.map((b) => b.legalBalls))).toBeLessThanOrEqual(12);
      expect(ball.score.runs).toBe(inn.runs);
      if (ball.gameComplete) {
        expect(replay(cfg, game)).toEqual(state);
        game = [];
        if (state.game === 300) break;
      }
    }
    for (const kind of ['caught', 'bowled', 'lbw', 'run out', 'stumped', 'wide', 'noball', 'bye', 'legbye', '6'])
      expect(seen).toContain(kind);
  });
});
