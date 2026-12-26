export type ExtraType = 'wide' | 'noball' | 'bye' | 'legbye';
export type WicketKind = 'bowled' | 'caught' | 'lbw' | 'stumped' | 'run out';
export type Bucket = '0-5' | '6-10' | '11+';

export interface Team {
  name: string;
  short: string;
  /** Batting order. The last BOWLERS_PER_SIDE players bowl. */
  players: string[];
}

/** What physically happened on one delivery, before any scoring is applied. */
export interface Delivery {
  batRuns: number;
  /** Total extras on the delivery, including the one-run wide/no-ball penalty. */
  extras: number;
  extraType: ExtraType | null;
  wicket: { kind: WicketKind; fielder: string | null } | null;
}

/** One stored delivery. This is both the database record and the wire format. */
export interface Ball {
  type: 'ball';
  matchId: string;
  /** Contiguous per match: 1, 2, 3... It never resets, even when the demo starts a new game. */
  seq: number;
  /** Which game of a looping match this ball belongs to. Always 1 for normal matches. */
  game: number;
  innings: number;
  /** 1-based over number. The first over of an innings is 1. */
  over: number;
  /** Legal balls bowled in this over, including this one if it was legal. */
  ballInOver: number;
  battingTeam: string;
  bowlingTeam: string;
  striker: string;
  nonStriker: string;
  bowler: string;
  /** Total runs added to the team score by this delivery. */
  runs: number;
  batRuns: number;
  extras: number;
  extraType: ExtraType | null;
  legal: boolean;
  freeHit: boolean;
  wicket: { player: string; kind: WicketKind; fielder: string | null } | null;
  score: { runs: number; wickets: number; legalBalls: number; overs: string; runRate: number };
  target: number | null;
  overComplete: boolean;
  inningsComplete: boolean;
  gameComplete: boolean;
  result: string | null;
  commentary: string;
  commentarySource: 'template' | 'ai';
  /** Server time in epoch ms, taken just before the ball is stored and sent. */
  ts: number;
}

export interface Batter {
  name: string;
  runs: number;
  balls: number;
  fours: number;
  sixes: number;
  out: string | null;
}

export interface Bowler {
  name: string;
  legalBalls: number;
  runs: number;
  wickets: number;
  maidens: number;
}

export interface OverSummary {
  over: number;
  bowler: string;
  runs: number;
  wickets: number;
  balls: string[];
  complete: boolean;
}

export interface Innings {
  no: number;
  battingTeam: string;
  bowlingTeam: string;
  runs: number;
  wickets: number;
  legalBalls: number;
  extras: { wide: number; noball: number; bye: number; legbye: number };
  batters: Batter[];
  bowlers: Bowler[];
  striker: string;
  nonStriker: string;
  bowler: string | null;
  overs: OverSummary[];
  fallOfWickets: { wicket: number; score: number; overs: string; player: string }[];
  partnership: { runs: number; balls: number };
  target: number | null;
  /** The next ball is a free hit. */
  freeHit: boolean;
  complete: boolean;
}

export interface GameState {
  game: number;
  /** Sequence number of the last ball applied. */
  seq: number;
  innings: Innings[];
  complete: boolean;
  result: string | null;
}

export interface MatchConfig {
  teams: [Team, Team];
  oversPerInnings: number;
}

export interface MatchSummary {
  id: string;
  title: string;
  venue: string;
  status: 'upcoming' | 'live' | 'completed';
  loop: boolean;
  oversPerInnings: number;
  teams: Team[];
  game: number;
  /** Pass `gameStartSeq - 1` as `since` to replay the current game only. */
  gameStartSeq: number;
  latestSeq: number;
  score: { battingTeam: string; runs: number; wickets: number; overs: string; innings: number } | null;
}

export interface InningsSummary {
  game: number;
  innings: number;
  battingTeam: string;
  summary: string;
  highlights: string[];
  source: 'template' | 'ai';
}

export interface ChatMessage {
  id: number;
  userId: string;
  name: string;
  text: string;
  ts: number;
}

export interface Prediction {
  game: number;
  innings: number;
  over: number;
  bucket: Bucket;
  /** null until the over is finished. */
  points: number | null;
  /** 'void' means the innings ended before the over was bowled. */
  status: 'open' | 'scored' | 'void';
  overRuns: number | null;
}

export interface LeaderboardRow {
  rank: number;
  userId: string;
  name: string;
  points: number;
  predictions: number;
  correct: number;
}

export type ServerMessage =
  | { type: 'hello'; matchId: string; latestSeq: number; oldestSeq: number; since: number; truncated: boolean }
  | Ball
  | { type: 'live'; seq: number }
  | { type: 'commentary'; seq: number; text: string }
  | ({ type: 'chat' } & ChatMessage)
  | { type: 'leaderboard'; rows: LeaderboardRow[] }
  | ({ type: 'summary' } & InningsSummary)
  | { type: 'viewers'; count: number };
