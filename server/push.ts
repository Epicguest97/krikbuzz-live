import * as webpush from 'web-push';
import type { Db } from './db.ts';
import type { Ball } from '../shared/types.ts';
import { badRequest } from './errors.ts';

/** We POST to the endpoint a browser gives us, so only real push services are accepted. */
const PUSH_HOSTS = /(^|\.)(fcm\.googleapis\.com|push\.services\.mozilla\.com|push\.apple\.com|notify\.windows\.com)$/;

export interface Subscription {
  endpoint: string;
  keys: { p256dh: string; auth: string };
}

export class Push {
  private constructor(
    private db: Db,
    readonly publicKey: string,
  ) {}

  /** The key pair is created on first boot and kept in the database, so there is nothing to configure. */
  static async create(db: Db, contact: string) {
    const fresh = webpush.generateVAPIDKeys();
    await db.query(`INSERT INTO settings VALUES ('vapid', $1) ON CONFLICT DO NOTHING`, [JSON.stringify(fresh)]);
    const [row] = await db.query<{ value: typeof fresh }>(`SELECT value FROM settings WHERE key = 'vapid'`);
    webpush.setVapidDetails(contact, row!.value.publicKey, row!.value.privateKey);
    return new Push(db, row!.value.publicKey);
  }

  async subscribe(userId: string, matchId: string, s: Subscription) {
    const url = new URL(s.endpoint);
    if (url.protocol !== 'https:' || !PUSH_HOSTS.test(url.hostname)) throw badRequest('That is not a known push service.');
    await this.db.query(
      `INSERT INTO push_subscriptions (endpoint, match_id, user_id, keys) VALUES ($1, $2, $3, $4)
       ON CONFLICT (endpoint) DO UPDATE SET match_id = excluded.match_id, user_id = excluded.user_id, keys = excluded.keys`,
      [s.endpoint, matchId, userId, JSON.stringify(s.keys)],
    );
  }

  async unsubscribe(userId: string, endpoint: string) {
    await this.db.query('DELETE FROM push_subscriptions WHERE endpoint = $1 AND user_id = $2', [endpoint, userId]);
  }

  async wicket(ball: Ball) {
    const subs = await this.db.query<Subscription & Record<string, unknown>>('SELECT endpoint, keys FROM push_subscriptions WHERE match_id = $1', [ball.matchId]);
    const payload = JSON.stringify({
      title: `Wicket! ${ball.wicket!.player} is out`,
      body: `${ball.battingTeam} ${ball.score.runs}/${ball.score.wickets} (${ball.score.overs}). ${ball.commentary}`,
      tag: `wicket-${ball.matchId}`,
      url: `/?match=${encodeURIComponent(ball.matchId)}`,
    });
    for (let i = 0; i < subs.length; i += 50)
      await Promise.all(
        subs.slice(i, i + 50).map((s) =>
          webpush.sendNotification(s, payload, { TTL: 60, timeout: 5000 }).catch(async (err: { statusCode?: number; message: string }) => {
            if (err.statusCode === 404 || err.statusCode === 410) await this.db.query('DELETE FROM push_subscriptions WHERE endpoint = $1', [s.endpoint]);
            else console.warn('push:', err.message);
          }),
        ),
      );
  }
}
