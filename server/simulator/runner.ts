import type { Db } from '../db.ts';
import type { Ball, GameState } from '../../shared/types.ts';
import { applyBall, scoreDelivery } from '../../shared/engine.ts';
import type { Matches, MatchRow } from '../matches.ts';
import type { Predictions } from '../predictions.ts';
import type { Bus } from '../realtime/bus.ts';
import { bowl, chooseBowler, type Rng } from './deliveries.ts';
import { templateCommentary } from './commentary.ts';

const LEASE_SECONDS = 5;
const STANDBY_POLL_MS = 1000;
/** How often an instance looks for live matches that were started elsewhere. */
const DISCOVER_MS = 10_000;

export interface BallEvent {
  ball: Ball;
  state: GameState;
  match: MatchRow;
}

/**
 * Drives live matches. Any number of instances can run it: a lease on the match row
 * lets one of them bowl, and the others take over within seconds if it dies.
 */
export class Simulator {
  private timers = new Map<string, NodeJS.Timeout>();
  private inFlight = new Set<Promise<unknown>>();
  private stopped = false;
  private discovery?: NodeJS.Timeout;
  private listeners: ((e: BallEvent) => void)[] = [];

  constructor(
    private db: Db,
    private matches: Matches,
    private predictions: Predictions,
    private bus: Bus,
    private opts: { gamesKept: number; rng?: Rng },
  ) {}

  /** Side effects of a ball (AI, push). They run after the ball has been sent to fans. */
  onBall(fn: (e: BallEvent) => void) {
    this.listeners.push(fn);
  }

  async startAll() {
    const discover = async () => {
      for (const id of await this.matches.live()) this.ensureRunning(id);
    };
    await discover();
    this.discovery = setInterval(() => discover().catch((err: Error) => console.error('simulator:', err.message)), DISCOVER_MS);
    this.discovery.unref();
  }

  ensureRunning(matchId: string) {
    if (!this.stopped && !this.timers.has(matchId)) this.schedule(matchId, Date.now());
  }

  private schedule(matchId: string, at: number) {
    const timer = setTimeout(() => {
      const work = this.tick(matchId, at).finally(() => this.inFlight.delete(work));
      this.inFlight.add(work);
    }, Math.max(0, at - Date.now()));
    this.timers.set(matchId, timer);
  }

  private async tick(matchId: string, due: number) {
    let next = Date.now() + STANDBY_POLL_MS;
    let finished = false;
    try {
      const m = await this.matches.get(matchId);
      if (m.status !== 'live') finished = true;
      else if (!m.lease_live || m.lease_holder === this.bus.instanceId) {
        const e = await this.bowlNext(matchId);
        // Aim from when this ball was due, not when it finished, so delays do not add up.
        if (e) next = Math.max(Date.now(), due + e.match.interval_ms);
        finished = e?.match.status === 'completed';
      }
    } catch (err) {
      console.error(`simulator ${matchId}:`, (err as Error).message);
    }
    this.timers.delete(matchId);
    if (!finished && !this.stopped) this.schedule(matchId, next);
  }

  /**
   * Stores one ball, then broadcasts it. Returns null if another instance holds the
   * lease. `force` lets an admin bowl from any instance: the row lock keeps `seq`
   * contiguous, and the lease holder rebuilds its state when it sees a seq it did not write.
   */
  async bowlNext(matchId: string, force = false): Promise<BallEvent | null> {
    const event = await this.db.tx(async (q) => {
      const match = await this.matches.get(matchId, q, 'FOR UPDATE');
      if (match.status !== 'live') return null;
      const mine = !match.lease_live || match.lease_holder === this.bus.instanceId;
      if (!mine && !force) return null;

      const before = await this.matches.state(match, q);
      const rng = this.opts.rng ?? Math.random;
      const bowler = chooseBowler(match.config, before, rng);
      const ball = scoreDelivery(match.config, before, bowl(match.config, before, bowler, rng), { matchId, bowler, ts: Date.now() });
      ball.commentary = templateCommentary(ball);
      const state = applyBall(match.config, before, ball);

      await this.matches.insertBall(q, ball);
      const newGame = ball.game !== match.game;
      const status = ball.gameComplete && !match.loop ? 'completed' : 'live';
      await q.query(
        `UPDATE matches SET latest_seq = $2, game = $3, game_start_seq = $4, innings = $5, over_no = $6,
           innings_complete = $7, game_complete = $8, status = $9
           ${mine ? `, lease_holder = $10, lease_expires = clock_timestamp() + interval '${LEASE_SECONDS} seconds'` : ''}
         WHERE id = $1`,
        [matchId, ball.seq, ball.game, newGame ? ball.seq : match.game_start_seq, ball.innings, ball.over, ball.inningsComplete, ball.gameComplete, status, ...(mine ? [this.bus.instanceId] : [])],
      );
      const scored = await this.predictions.settle(q, ball, state.innings.at(-1)!.overs.at(-1)!.runs);
      return { ball, state, scored, match: { ...match, status } as MatchRow };
    });
    if (!event) return null;
    this.matches.remember(matchId, event.state);

    this.bus.publish({ matchId, message: event.ball });
    if (event.scored) {
      this.predictions
        .leaderboard(matchId)
        .then((rows) => this.bus.publish({ matchId, message: { type: 'leaderboard', rows } }))
        .catch((err: Error) => console.error('leaderboard:', err.message));
    }
    if (event.ball.gameComplete && event.match.loop) this.prune(matchId, event.ball.game);
    for (const fn of this.listeners) fn(event);
    return event;
  }

  /** The demo runs forever; keep the last few games and drop the rest. */
  private prune(matchId: string, game: number) {
    const oldest = game - this.opts.gamesKept + 1;
    Promise.all([
      this.db.query('DELETE FROM balls WHERE match_id = $1 AND game < $2', [matchId, oldest]),
      this.db.query('DELETE FROM innings_summaries WHERE match_id = $1 AND game < $2', [matchId, oldest]),
    ]).catch((err: Error) => console.error('prune:', err.message));
  }

  /** Finishes the current ball and gives up the lease so another instance can start at once. */
  async stop() {
    this.stopped = true;
    clearInterval(this.discovery);
    for (const t of this.timers.values()) clearTimeout(t);
    await Promise.allSettled(this.inFlight);
    await this.db.query('UPDATE matches SET lease_expires = NULL WHERE lease_holder = $1', [this.bus.instanceId]);
  }
}

