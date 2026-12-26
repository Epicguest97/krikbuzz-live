import type { Redis } from 'ioredis';
import { randomUUID } from 'node:crypto';

export interface RateLimiter {
  /** Records an attempt. Returns 0 if allowed, otherwise ms until the next one is. */
  hit(key: string, limit: number, windowMs: number): Promise<number>;
}

/** Sliding window: at most `limit` allowed hits in any `windowMs`, not per clock tick. */
export class MemoryLimiter implements RateLimiter {
  private hits = new Map<string, { times: number[]; expires: number }>();
  constructor() {
    setInterval(() => {
      for (const [k, v] of this.hits) if (v.expires < Date.now()) this.hits.delete(k);
    }, 60_000).unref();
  }
  async hit(key: string, limit: number, windowMs: number) {
    const now = Date.now();
    const times = (this.hits.get(key)?.times ?? []).filter((t) => t > now - windowMs);
    if (times.length >= limit) return times[0]! + windowMs - now;
    times.push(now);
    this.hits.set(key, { times, expires: now + windowMs });
    return 0;
  }
}

/** The same window shared by every instance. The script makes check-and-add atomic. */
export class RedisLimiter implements RateLimiter {
  private static SCRIPT = `
    local t = redis.call('TIME')
    local now = t[1] * 1000 + math.floor(t[2] / 1000)
    local window = tonumber(ARGV[2])
    redis.call('ZREMRANGEBYSCORE', KEYS[1], 0, now - window)
    if redis.call('ZCARD', KEYS[1]) >= tonumber(ARGV[1]) then
      return redis.call('ZRANGE', KEYS[1], 0, 0, 'WITHSCORES')[2] + window - now
    end
    redis.call('ZADD', KEYS[1], now, ARGV[3])
    redis.call('PEXPIRE', KEYS[1], window)
    return 0`;
  private fallback = new MemoryLimiter();
  constructor(private redis: Redis) {}
  async hit(key: string, limit: number, windowMs: number) {
    try {
      return Number(await this.redis.eval(RedisLimiter.SCRIPT, 1, `krikbuzz:limit:${key}`, limit, windowMs, randomUUID()));
    } catch {
      return this.fallback.hit(key, limit, windowMs);
    }
  }
}
