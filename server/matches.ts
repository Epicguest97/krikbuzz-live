import type { Db, Queryable, Row } from './db.ts';
import type { Ball, GameState, InningsSummary, MatchConfig, MatchSummary } from '../shared/types.ts';
import { newGame, replay } from '../shared/engine.ts';
import { notFound } from './errors.ts';

export interface MatchRow {
  id: string;
  title: string;
  venue: string;
  config: MatchConfig;
  loop: boolean;
  status: MatchSummary['status'];
  interval_ms: number;
  latest_seq: number;
  game: number;
  game_start_seq: number;
  innings: number;
  over_no: number;
  innings_complete: boolean;
  game_complete: boolean;
  lease_holder: string | null;
  lease_live: boolean;
}

const MATCH_COLUMNS = `*, coalesce(lease_expires > clock_timestamp(), false) AS lease_live`;

export function toBall(r: Row): Ball {
  return {
    type: 'ball',
    matchId: r.match_id,
    seq: r.seq,
    game: r.game,
    innings: r.innings,
    over: r.over_no,
    ballInOver: r.ball_in_over,
    battingTeam: r.batting_team,
    bowlingTeam: r.bowling_team,
    striker: r.striker,
    nonStriker: r.non_striker,
    bowler: r.bowler,
    runs: r.bat_runs + r.extras,
    batRuns: r.bat_runs,
    extras: r.extras,
    extraType: r.extra_type,
    legal: r.legal,
    freeHit: r.free_hit,
    wicket: r.wicket,
    score: r.score,
    target: r.target,
    overComplete: r.over_complete,
    inningsComplete: r.innings_complete,
    gameComplete: r.game_complete,
    result: r.result,
    commentary: r.commentary,
    commentarySource: r.commentary_source,
    ts: new Date(r.created_at).getTime(),
  };
}

/** Reads and writes for matches and their balls. */
export class Matches {
  private cache = new Map<string, GameState>();
  constructor(private db: Db) {}

  async get(id: string, q: Queryable = this.db, lock: '' | 'FOR UPDATE' | 'FOR SHARE' = ''): Promise<MatchRow> {
    const [row] = await q.query<MatchRow>(`SELECT ${MATCH_COLUMNS} FROM matches WHERE id = $1 ${lock}`, [id]);
    if (!row) throw notFound(`There is no match with id "${id}".`);
    return row;
  }

  async live(): Promise<string[]> {
    return (await this.db.query<{ id: string }>(`SELECT id FROM matches WHERE status = 'live'`)).map((r) => r.id);
  }

  async list(): Promise<MatchSummary[]> {
    const rows = await this.db.query(
      `SELECT m.*, b.score, b.batting_team, b.innings AS ball_innings FROM matches m
       LEFT JOIN balls b ON b.match_id = m.id AND b.seq = m.latest_seq
       ORDER BY m.status = 'live' DESC, m.created_at, m.id`,
    );
    return rows.map((r) => ({
      ...this.summary(r as unknown as MatchRow),
      score: r.score && { battingTeam: r.batting_team, innings: r.ball_innings, runs: r.score.runs, wickets: r.score.wickets, overs: r.score.overs },
    }));
  }

  summary(m: MatchRow): MatchSummary {
    return {
      id: m.id,
      title: m.title,
      venue: m.venue,
      status: m.status,
      loop: m.loop,
      oversPerInnings: m.config.oversPerInnings,
      teams: m.config.teams,
      game: m.game,
      gameStartSeq: m.game_start_seq,
      latestSeq: m.latest_seq,
      score: null,
    };
  }

  /** Every stored ball after `since`, in order. */
  async balls(id: string, since: number, limit?: number, q: Queryable = this.db): Promise<Ball[]> {
    const rows = await q.query(
      `SELECT * FROM balls WHERE match_id = $1 AND seq > $2 ORDER BY seq ${limit ? `LIMIT ${Number(limit)}` : ''}`,
      [id, since],
    );
    return rows.map(toBall);
  }

  async oldestSeq(id: string): Promise<number> {
    const [r] = await this.db.query<{ seq: number }>('SELECT seq FROM balls WHERE match_id = $1 ORDER BY seq LIMIT 1', [id]);
    return r?.seq ?? 1;
  }

  /** The current game's scorecard, rebuilt from its stored balls. */
  async state(m: MatchRow, q: Queryable = this.db): Promise<GameState> {
    const cached = this.cache.get(m.id);
    if (cached?.seq === m.latest_seq) return cached;
    const balls = (await this.balls(m.id, m.game_start_seq - 1, undefined, q)).filter((b) => b.game === m.game);
    const state = replay(m.config, balls) ?? newGame(m.game, m.latest_seq);
    this.remember(m.id, state);
    return state;
  }

  remember(id: string, state: GameState) {
    if (state.seq >= (this.cache.get(id)?.seq ?? 0)) this.cache.set(id, state);
  }

  async insertBall(q: Queryable, b: Ball) {
    await q.query(
      `INSERT INTO balls (match_id, seq, game, innings, over_no, ball_in_over, batting_team, bowling_team, striker,
        non_striker, bowler, bat_runs, extras, extra_type, legal, free_hit, wicket, score, target, over_complete,
        innings_complete, game_complete, result, commentary, commentary_source, created_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,$25,$26)`,
      [
        b.matchId, b.seq, b.game, b.innings, b.over, b.ballInOver, b.battingTeam, b.bowlingTeam, b.striker,
        b.nonStriker, b.bowler, b.batRuns, b.extras, b.extraType, b.legal, b.freeHit,
        b.wicket && JSON.stringify(b.wicket), JSON.stringify(b.score), b.target, b.overComplete,
        b.inningsComplete, b.gameComplete, b.result, b.commentary, b.commentarySource, new Date(b.ts),
      ],
    );
  }

  async summaries(id: string, game: number): Promise<InningsSummary[]> {
    return this.db.query<InningsSummary & Row>(
      `SELECT game, innings, batting_team AS "battingTeam", summary, highlights, source
       FROM innings_summaries WHERE match_id = $1 AND game >= $2 ORDER BY game DESC, innings DESC LIMIT 2`,
      [id, game - 1],
    );
  }
}
