import type { Delivery, GameState, MatchConfig, WicketKind } from '../../shared/types.ts';
import { nextOver, prepareNext } from '../../shared/engine.ts';

export type Rng = () => number;

const BOWLERS_PER_SIDE = 6;

function pick<T>(rng: Rng, options: readonly (readonly [T, number])[]): T {
  const total = options.reduce((sum, [, w]) => sum + w, 0);
  let roll = rng() * total;
  for (const [value, weight] of options) {
    roll -= weight;
    if (roll < 0) return value;
  }
  return options.at(-1)![0];
}

/**
 * Keeps the bowler through an over. At a new over, picks whoever has the most
 * overs left (never the previous bowler), which cannot run out of bowlers.
 */
export function chooseBowler(config: MatchConfig, state: GameState, rng: Rng): string {
  const { innings } = prepareNext(config, state);
  const { isNew } = nextOver(innings);
  if (!isNew) return innings.bowler!;
  const attack = config.teams.find((t) => t.name === innings.bowlingTeam)!.players.slice(-BOWLERS_PER_SIDE);
  const bowled = (name: string) => innings.overs.filter((o) => o.bowler === name).length;
  const available = attack.filter((name) => name !== innings.bowler);
  const fewest = Math.min(...available.map(bowled));
  const fresh = available.filter((name) => bowled(name) === fewest);
  return fresh[Math.floor(rng() * fresh.length)]!;
}

/** Invents the next delivery, weighted by who is batting and the stage of the innings. */
export function bowl(config: MatchConfig, state: GameState, bowler: string, rng: Rng): Delivery {
  const { innings } = prepareNext(config, state);
  const batting = config.teams.find((t) => t.name === innings.battingTeam)!;
  const bowling = config.teams.find((t) => t.name === innings.bowlingTeam)!;
  const position = batting.players.indexOf(innings.striker);
  const tail = position >= 7;
  const death = innings.legalBalls >= config.oversPerInnings * 6 * 0.75;

  const extra = pick(rng, [
    [null, 93],
    ['wide', 3.5],
    ['noball', 0.8],
    ['bye', 0.9],
    ['legbye', 1.8],
  ] as const);

  if (extra === 'wide') return { batRuns: 0, extras: pick(rng, [[1, 90], [2, 6], [5, 4]]), extraType: 'wide', wicket: null };
  if (extra === 'bye' || extra === 'legbye')
    return { batRuns: 0, extras: pick(rng, [[1, 80], [2, 8], [4, 12]]), extraType: extra, wicket: null };

  const batRuns = pick(rng, [
    [0, tail ? 42 : 29],
    [1, 37],
    [2, 9],
    [3, 0.7],
    [4, tail ? 7 : 13],
    [6, (tail ? 3 : 6) + (death ? 4 : 0)],
  ] as const);
  if (extra === 'noball') return { batRuns, extras: 1, extraType: 'noball', wicket: null };

  const wicketChance = (tail ? 0.1 : 0.045) + (death ? 0.025 : 0);
  if (rng() < wicketChance) {
    // On a free hit the only way out is a run out.
    const kind: WicketKind = innings.freeHit
      ? 'run out'
      : pick(rng, [['caught', 58], ['bowled', 20], ['lbw', 11], ['run out', 7], ['stumped', 4]]);
    const keeper = bowling.players[3]!;
    const fielders = bowling.players.filter((p) => p !== keeper && (kind !== 'run out' || p !== bowler));
    const fielder =
      kind === 'stumped'
        ? keeper
        : kind === 'caught' || kind === 'run out'
          ? fielders[Math.floor(rng() * fielders.length)]!
          : null;
    // A batter can complete a single before being run out going for the second.
    const completed = kind === 'run out' && rng() < 0.4 ? 1 : 0;
    return { batRuns: completed, extras: 0, extraType: null, wicket: { kind, fielder } };
  }
  return { batRuns, extras: 0, extraType: null, wicket: null };
}
