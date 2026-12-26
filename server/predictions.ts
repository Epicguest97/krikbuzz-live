import { randomUUID } from 'node:crypto';
import type { Db, Queryable } from './db.ts';
import type { Ball, Bucket, LeaderboardRow, Prediction } from '../shared/types.ts';
import { pointsFor } from '../shared/engine.ts';
import { badRequest, conflict } from './errors.ts';
import type { Matches } from './matches.ts';

const COLUMNS = `game, innings, over_no AS "over", bucket, points, status, over_runs AS "overRuns"`;

export class Predictions {
  constructor(
    private db: Db,
    private matches: Matches,
  ) {}

  /**
   * Locking is decided by the database, not by a clock. This takes a shared lock on
   * the match row and the simulator takes an exclusive one to store a ball, so a
   * prediction is either fully before the first ball of the over or rejected.
   */
  async place(userId: string, matchId: string, p: { innings: number; over: number; bucket: Bucket; game?: number }): Promise<Prediction> {
    return this.db.tx(async (q) => {
      const m = await this.matches.get(matchId, q, 'FOR SHARE');
      if (p.over > m.config.oversPerInnings) throw badRequest(`Innings in this match have ${m.config.oversPerInnings} overs.`);
      if (m.status === 'completed') throw conflict('locked', 'This match has finished.');

      const nextGameOpen = m.loop && m.game_complete;
      const game = p.game ?? (nextGameOpen ? m.game + 1 : m.game);
      if (game > m.game + (m.loop ? 1 : 0)) throw badRequest('That game is too far ahead.');

      const started =
        game < m.game ||
        (game === m.game && (p.innings < m.innings || (p.innings === m.innings && p.over <= m.over_no) || m.game_complete));
      if (started) throw conflict('locked', 'That over has already started, so predictions for it are locked.');
      if (game === m.game && p.innings === m.innings && m.innings_complete)
        throw conflict('locked', 'That innings has ended, so the over will not be bowled.');

      const [row] = await q.query<Prediction & Record<string, unknown>>(
        `INSERT INTO predictions (id, user_id, match_id, game, innings, over_no, bucket)
         VALUES ($1, $2, $3, $4, $5, $6, $7)
         ON CONFLICT (match_id, game, innings, over_no, user_id) DO NOTHING RETURNING ${COLUMNS}`,
        [randomUUID(), userId, matchId, game, p.innings, p.over, p.bucket],
      );
      if (!row) throw conflict('already_predicted', 'You have already predicted this over.');
      return row;
    });
  }

  /** Runs in the same transaction as the ball that ends the over. Returns how many were scored. */
  async settle(q: Queryable, ball: Ball, overRuns: number): Promise<number> {
    if (!ball.overComplete) return 0;
    const scored = await q.query(
      `UPDATE predictions SET status = 'scored', over_runs = $5,
         points = CASE bucket WHEN '0-5' THEN $6::int WHEN '6-10' THEN $7::int ELSE $8::int END
       WHERE match_id = $1 AND game = $2 AND innings = $3 AND over_no = $4 AND status = 'open' RETURNING id`,
      [ball.matchId, ball.game, ball.innings, ball.over, overRuns, pointsFor('0-5', overRuns), pointsFor('6-10', overRuns), pointsFor('11+', overRuns)],
    );
    if (ball.inningsComplete)
      await q.query(
        `UPDATE predictions SET status = 'void', points = 0
         WHERE match_id = $1 AND game = $2 AND innings = $3 AND status = 'open'`,
        [ball.matchId, ball.game, ball.innings],
      );
    return scored.length;
  }

  mine(userId: string, matchId: string): Promise<Prediction[]> {
    return this.db.query<Prediction & Record<string, unknown>>(
      `SELECT ${COLUMNS} FROM predictions WHERE user_id = $1 AND match_id = $2
       ORDER BY game DESC, innings DESC, over_no DESC LIMIT 30`,
      [userId, matchId],
    );
  }

  leaderboard(matchId: string, limit = 50): Promise<LeaderboardRow[]> {
    return this.db.query<LeaderboardRow & Record<string, unknown>>(
      `SELECT rank() OVER (ORDER BY t.points DESC)::int AS rank, u.id AS "userId", u.name, t.points, t.predictions, t.correct
       FROM (SELECT user_id, coalesce(sum(points), 0)::int AS points, count(*)::int AS predictions,
               (count(*) FILTER (WHERE points = 10))::int AS correct
             FROM predictions WHERE match_id = $1 GROUP BY user_id) t
       JOIN users u ON u.id = t.user_id
       ORDER BY t.points DESC, t.correct DESC, u.name LIMIT $2`,
      [matchId, limit],
    );
  }
}
