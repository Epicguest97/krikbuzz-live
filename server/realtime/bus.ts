import { randomUUID } from 'node:crypto';
import { Redis } from 'ioredis';
import type { ServerMessage } from '../../shared/types.ts';

export interface BusEvent {
  matchId: string;
  message: ServerMessage | { type: 'presence'; instance: string; count: number };
}
type Handler = (e: BusEvent) => void;

export interface Bus {
  readonly instanceId: string;
  publish(e: BusEvent): void;
  subscribe(h: Handler): void;
  close(): Promise<void>;
}

/** One instance: events go straight to the local hub. */
export class LocalBus implements Bus {
  readonly instanceId = randomUUID();
  protected handlers: Handler[] = [];
  publish(e: BusEvent) {
    for (const h of this.handlers) h(e);
  }
  subscribe(h: Handler) {
    this.handlers.push(h);
  }
  async close() {}
}

/**
 * Several instances: local fans are still served directly, and the event is also
 * sent through Redis for the other instances. If Redis drops an event, their hubs
 * notice the gap in `seq` on the next ball and refill it from Postgres.
 */
export class RedisBus extends LocalBus {
  private static CHANNEL = 'krikbuzz:events';
  private sub: Redis;
  constructor(private redis: Redis) {
    super();
    this.sub = redis.duplicate();
    this.sub.on('error', (err) => console.error('redis subscriber:', err.message));
    this.sub.on('message', (_channel, raw) => {
      const { from, event } = JSON.parse(raw) as { from: string; event: BusEvent };
      if (from !== this.instanceId) super.publish(event);
    });
  }
  async start() {
    await this.sub.subscribe(RedisBus.CHANNEL);
    return this;
  }
  override publish(e: BusEvent) {
    super.publish(e);
    this.redis.publish(RedisBus.CHANNEL, JSON.stringify({ from: this.instanceId, event: e })).catch((err: Error) => console.error('redis publish:', err.message));
  }
  override async close() {
    this.sub.disconnect();
  }
}
