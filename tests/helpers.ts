import type { Ball, Delivery, GameState, MatchConfig } from '../shared/types.ts';
import { applyBall, newGame, scoreDelivery } from '../shared/engine.ts';

export const config = (oversPerInnings = 2): MatchConfig => ({
  oversPerInnings,
  teams: [
    { name: 'Alpha', short: 'ALP', players: Array.from({ length: 11 }, (_, i) => `Alpha${i + 1}`) },
    { name: 'Beta', short: 'BET', players: Array.from({ length: 11 }, (_, i) => `Beta${i + 1}`) },
  ],
});

export const run = (n: number): Delivery => ({ batRuns: n, extras: 0, extraType: null, wicket: null });
export const extra = (extraType: Delivery['extraType'], extras: number, batRuns = 0): Delivery => ({ batRuns, extras, extraType, wicket: null });
export const wicket = (kind: 'bowled' | 'run out' | 'caught' = 'bowled', batRuns = 0): Delivery => ({
  batRuns, extras: 0, extraType: null, wicket: { kind, fielder: kind === 'bowled' ? null : 'Beta3' },
});

/** Bowls a scripted list of deliveries, with a fresh bowler each over. */
export function play(cfg: MatchConfig, deliveries: Delivery[], start: GameState = newGame(1, 0)) {
  let state = start;
  const balls: Ball[] = [];
  for (const d of deliveries) {
    const inn = state.innings.at(-1);
    const overs = inn && !inn.complete ? inn.overs.filter((o) => o.complete).length : 0;
    const ball = scoreDelivery(cfg, state, d, { matchId: 'm', bowler: `Bowler${(overs % 2) + 1}`, ts: 0 });
    state = applyBall(cfg, state, ball);
    balls.push(ball);
  }
  return { state, balls, innings: state.innings.at(-1)! };
}
