import type { Db } from './db.ts';
import type { ChatMessage } from '../shared/types.ts';
import type { User } from './auth.ts';
import type { Bus } from './realtime/bus.ts';
import type { RateLimiter } from './rateLimit.ts';
import type { Llm } from './ai/llm.ts';
import { moderate } from './ai/moderation.ts';
import { HttpError, tooMany } from './errors.ts';

export class Chat {
  constructor(
    private db: Db,
    private bus: Bus,
    private limiter: RateLimiter,
    private llm: Llm,
  ) {}

  /** The limit is checked first, so blocked messages count and cannot run up the AI bill. */
  async post(user: User, matchId: string, text: string): Promise<ChatMessage> {
    const wait = await this.limiter.hit(`chat:${matchId}:${user.id}`, 5, 10_000);
    if (wait > 0) throw tooMany(`You can send 5 messages every 10 seconds. Try again in ${Math.ceil(wait / 1000)}s.`, wait);

    // A slow model must not stretch five messages past the 10-second window and hide the
    // limit, so only the first message of a burst may wait long for it.
    const burst = (await this.limiter.hit(`chat-burst:${user.id}`, 1, 10_000)) > 0;
    const verdict = await moderate(text, this.llm, burst ? 1000 : 4500);
    if (!verdict.allowed) throw new HttpError(422, 'message_blocked', 'That message was blocked for abusive language. Keep it about the cricket.');

    const [row] = await this.db.query<{ id: number; created_at: Date }>(
      'INSERT INTO chat_messages (match_id, user_id, body) VALUES ($1, $2, $3) RETURNING id, created_at',
      [matchId, user.id, text],
    );
    const message: ChatMessage = { id: row!.id, userId: user.id, name: user.name, text, ts: new Date(row!.created_at).getTime() };
    this.bus.publish({ matchId, message: { type: 'chat', ...message } });
    return message;
  }

  async history(matchId: string): Promise<ChatMessage[]> {
    const rows = await this.db.query(
      `SELECT c.id, c.user_id, u.name, c.body, c.created_at FROM chat_messages c JOIN users u ON u.id = c.user_id
       WHERE c.match_id = $1 ORDER BY c.id DESC LIMIT 50`,
      [matchId],
    );
    return rows.reverse().map((r) => ({ id: r.id, userId: r.user_id, name: r.name, text: r.body, ts: new Date(r.created_at).getTime() }));
  }
}
