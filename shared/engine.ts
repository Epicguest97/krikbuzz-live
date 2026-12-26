import type { Ball, Bucket, Delivery, GameState, Innings, MatchConfig, Bowler, Batter } from './types.ts';

/**
 * The scoring engine. Pure functions, used by the server to score each ball and
 * by the web client to rebuild the scoreboard from the same balls, so the two
 * can never disagree.
 */

export const oversText = (legalBalls: number) => `${Math.floor(legalBalls / 6)}.${legalBalls % 6}`;

export const runRate = (runs: number, legalBalls: number) =>
  legalBalls === 0 ? 0 : Math.round((runs / legalBalls) * 6 * 100) / 100;

export const bucketFor = (runs: number): Bucket => (runs <= 5 ? '0-5' : runs <= 10 ? '6-10' : '11+');

export const BUCKETS: Bucket[] = ['0-5', '6-10', '11+'];

/** 10 for the right bucket, 3 for a neighbouring one, otherwise 0. */
export function pointsFor(predicted: Bucket, overRuns: number): number {
  const distance = Math.abs(BUCKETS.indexOf(predicted) - BUCKETS.indexOf(bucketFor(overRuns)));
  return distance === 0 ? 10 : distance === 1 ? 3 : 0;
}

export const newGame = (game: number, seq: number): GameState => ({
  game,
  seq,
  innings: [],
  complete: false,
  result: null,
});

/** Teams take turns to bat first, so a looping match does not repeat itself. */
export function battingFirst(config: MatchConfig, game: number) {
  const [a, b] = config.teams;
  return game % 2 === 1 ? { first: a, second: b } : { first: b, second: a };
}

const newBatter = (name: string): Batter => ({ name, runs: 0, balls: 0, fours: 0, sixes: 0, out: null });

function openInnings(config: MatchConfig, state: GameState): Innings {
  const { first, second } = battingFirst(config, state.game);
  const no = state.innings.length + 1;
  const batting = no === 1 ? first : second;
  const bowling = no === 1 ? second : first;
  const [p1, p2] = batting.players as [string, string];
  return {
    no,
    battingTeam: batting.name,
    bowlingTeam: bowling.name,
    runs: 0,
    wickets: 0,
    legalBalls: 0,
    extras: { wide: 0, noball: 0, bye: 0, legbye: 0 },
    batters: [newBatter(p1), newBatter(p2)],
    bowlers: [],
    striker: p1,
    nonStriker: p2,
    bowler: null,
    overs: [],
    fallOfWickets: [],
    partnership: { runs: 0, balls: 0 },
    target: no === 1 ? null : state.innings[0]!.runs + 1,
    freeHit: false,
    complete: false,
  };
}

/**
 * The state the next delivery will be bowled in: rolls over to the second
 * innings, or to a new game, when the previous one has finished.
 */
export function prepareNext(config: MatchConfig, state: GameState): { state: GameState; innings: Innings } {
  let next = state;
  if (next.complete) next = newGame(state.game + 1, state.seq);
  const current = next.innings.at(-1);
  if (!current || current.complete) next = { ...next, innings: [...next.innings, openInnings(config, next)] };
  return { state: next, innings: next.innings.at(-1)! };
}

/** The over that a delivery bowled now would belong to, and whether it opens that over. */
export function nextOver(innings: Innings): { over: number; isNew: boolean } {
  const last = innings.overs.at(-1);
  return !last || last.complete ? { over: innings.overs.length + 1, isNew: true } : { over: last.over, isNew: false };
}

export function ballLabel(b: Pick<Ball, 'batRuns' | 'extras' | 'extraType' | 'wicket' | 'runs'>): string {
  if (b.wicket) return b.runs > 0 ? `W${b.runs}` : 'W';
  if (b.extraType === 'wide') return b.extras > 1 ? `${b.extras}wd` : 'wd';
  if (b.extraType === 'noball') return b.batRuns > 0 ? `nb${b.batRuns}` : 'nb';
  if (b.extraType === 'bye') return `${b.extras}b`;
  if (b.extraType === 'legbye') return `${b.extras}lb`;
  return String(b.batRuns);
}

export function dismissalText(w: NonNullable<Ball['wicket']>, bowler: string): string {
  switch (w.kind) {
    case 'bowled':
      return `b ${bowler}`;
    case 'lbw':
      return `lbw b ${bowler}`;
    case 'caught':
      return w.fielder === bowler ? `c and b ${bowler}` : `c ${w.fielder} b ${bowler}`;
    case 'stumped':
      return `st ${w.fielder} b ${bowler}`;
    case 'run out':
      return `run out (${w.fielder})`;
  }
}

function resultText(config: MatchConfig, state: GameState): string {
  const [one, two] = state.innings as [Innings, Innings];
  if (two.runs >= two.target!) {
    const wicketsLeft = 10 - two.wickets;
    return `${two.battingTeam} won by ${wicketsLeft} wicket${wicketsLeft === 1 ? '' : 's'}`;
  }
  const margin = one.runs - two.runs;
  if (margin === 0) return 'Match tied';
  return `${one.battingTeam} won by ${margin} run${margin === 1 ? '' : 's'}`;
}

export interface BallContext {
  matchId: string;
  bowler: string;
  ts: number;
}

/** Turns a raw delivery into a fully scored ball. Does not change `state`. */
export function scoreDelivery(config: MatchConfig, state: GameState, d: Delivery, ctx: BallContext): Ball {
  const { state: prepared, innings } = prepareNext(config, state);
  const { over } = nextOver(innings);
  const draft: Ball = {
    type: 'ball',
    matchId: ctx.matchId,
    seq: state.seq + 1,
    game: prepared.game,
    innings: innings.no,
    over,
    ballInOver: 0,
    battingTeam: innings.battingTeam,
    bowlingTeam: innings.bowlingTeam,
    striker: innings.striker,
    nonStriker: innings.nonStriker,
    bowler: ctx.bowler,
    runs: d.batRuns + d.extras,
    batRuns: d.batRuns,
    extras: d.extras,
    extraType: d.extraType,
    legal: d.extraType !== 'wide' && d.extraType !== 'noball',
    freeHit: innings.freeHit,
    wicket: d.wicket ? { player: innings.striker, ...d.wicket } : null,
    score: { runs: 0, wickets: 0, legalBalls: 0, overs: '0.0', runRate: 0 },
    target: innings.target,
    overComplete: false,
    inningsComplete: false,
    gameComplete: false,
    result: null,
    commentary: '',
    commentarySource: 'template',
    ts: ctx.ts,
  };
  const after = applyBall(config, state, draft);
  const inn = after.innings.at(-1)!;
  return {
    ...draft,
    ballInOver: inn.legalBalls - (over - 1) * 6,
    score: {
      runs: inn.runs,
      wickets: inn.wickets,
      legalBalls: inn.legalBalls,
      overs: oversText(inn.legalBalls),
      runRate: runRate(inn.runs, inn.legalBalls),
    },
    overComplete: inn.overs.at(-1)!.complete,
    inningsComplete: inn.complete,
    gameComplete: after.complete,
    result: after.result,
  };
}

/** Folds one ball into the state and returns a new state. */
export function applyBall(config: MatchConfig, prev: GameState, ball: Ball): GameState {
  const { state: prepared, innings: old } = prepareNext(config, prev);
  const inn: Innings = structuredClone(old);
  const isWide = ball.extraType === 'wide';
  const isNoBall = ball.extraType === 'noball';

  // Over
  const { over, isNew } = nextOver(inn);
  if (isNew) inn.overs.push({ over, bowler: ball.bowler, runs: 0, wickets: 0, balls: [], complete: false });
  const thisOver = inn.overs.at(-1)!;
  thisOver.runs += ball.runs;
  thisOver.balls.push(ballLabel(ball));
  inn.bowler = ball.bowler;

  // Team total
  inn.runs += ball.runs;
  if (ball.legal) inn.legalBalls += 1;
  if (ball.extraType) inn.extras[ball.extraType] += ball.extras;
  inn.partnership.runs += ball.runs;
  if (ball.legal) inn.partnership.balls += 1;

  // Batter. A no-ball counts as faced; a wide does not.
  const batter = inn.batters.find((b) => b.name === ball.striker)!;
  batter.runs += ball.batRuns;
  if (!isWide) batter.balls += 1;
  if (ball.batRuns === 4) batter.fours += 1;
  if (ball.batRuns === 6) batter.sixes += 1;

  // Bowler. Byes and leg byes are not charged.
  let bowler: Bowler | undefined = inn.bowlers.find((b) => b.name === ball.bowler);
  if (!bowler) {
    bowler = { name: ball.bowler, legalBalls: 0, runs: 0, wickets: 0, maidens: 0 };
    inn.bowlers.push(bowler);
  }
  const charged = (b: Pick<Ball, 'batRuns' | 'extras' | 'extraType'>) =>
    b.batRuns + (b.extraType === 'wide' || b.extraType === 'noball' ? b.extras : 0);
  bowler.runs += charged(ball);
  if (ball.legal) bowler.legalBalls += 1;

  // Strike changes on odd runs actually run; the wide/no-ball penalty is not run.
  const runsRun = ball.runs - (isWide || isNoBall ? 1 : 0);
  if (runsRun % 2 === 1) [inn.striker, inn.nonStriker] = [inn.nonStriker, inn.striker];

  // Wicket
  if (ball.wicket) {
    inn.wickets += 1;
    thisOver.wickets += 1;
    if (ball.wicket.kind !== 'run out') bowler.wickets += 1;
    const out = inn.batters.find((b) => b.name === ball.wicket!.player)!;
    out.out = dismissalText(ball.wicket, ball.bowler);
    inn.fallOfWickets.push({
      wicket: inn.wickets,
      score: inn.runs,
      overs: oversText(inn.legalBalls),
      player: out.name,
    });
    if (inn.wickets < 10) {
      const team = config.teams.find((t) => t.name === inn.battingTeam)!;
      const incoming = team.players[inn.batters.length]!;
      inn.batters.push(newBatter(incoming));
      if (inn.striker === out.name) inn.striker = incoming;
      else inn.nonStriker = incoming;
      inn.partnership = { runs: 0, balls: 0 };
    }
  }

  // A free hit survives a wide or another no-ball.
  inn.freeHit = isNoBall || (inn.freeHit && !ball.legal);

  if (ball.legal && inn.legalBalls % 6 === 0) {
    thisOver.complete = true;
    [inn.striker, inn.nonStriker] = [inn.nonStriker, inn.striker];
    // Only byes and leg byes can be scored in a maiden.
    const conceded = thisOver.balls.every((l) => l === '0' || l === 'W' || l.endsWith('b'));
    if (conceded && !thisOver.balls.includes('nb')) bowler.maidens += 1;
  }

  const chased = inn.target !== null && inn.runs >= inn.target;
  if (inn.wickets === 10 || inn.legalBalls === config.oversPerInnings * 6 || chased) {
    inn.complete = true;
    thisOver.complete = true;
  }

  const state: GameState = {
    ...prepared,
    seq: ball.seq,
    innings: [...prepared.innings.slice(0, -1), inn],
  };
  if (inn.complete && inn.no === 2) {
    state.complete = true;
    state.result = resultText(config, state);
  }
  return state;
}

/** Rebuilds the current game from stored balls (all from the same game, in order). */
export function replay(config: MatchConfig, balls: Ball[]): GameState | null {
  const first = balls[0];
  if (!first) return null;
  return balls.reduce((s, b) => applyBall(config, s, b), newGame(first.game, first.seq - 1));
}

/** The next over fans can predict, or null when nothing is left to bowl. */
export function predictableOver(config: MatchConfig, state: GameState, loop: boolean): { game: number; innings: number; over: number } | null {
  const inn = state.innings.at(-1);
  const nextGame = loop ? { game: state.game + 1, innings: 1, over: 1 } : null;
  if (!inn) return { game: state.game, innings: 1, over: 1 };
  if (state.complete) return nextGame;
  if (inn.complete) return { game: state.game, innings: 2, over: 1 };
  const over = inn.overs.length + 1;
  if (over <= config.oversPerInnings) return { game: state.game, innings: inn.no, over };
  return inn.no === 1 ? { game: state.game, innings: 2, over: 1 } : nextGame;
}
