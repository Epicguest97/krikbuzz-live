import type { Server } from 'node:http';
import { WebSocketServer, WebSocket } from 'ws';
import type { Ball } from '../../shared/types.ts';
import type { Matches } from '../matches.ts';
import type { Bus, BusEvent } from './bus.ts';

interface Client {
  ws: WebSocket;
  matchId: string;
  /** Last ball sent to this client. The next one must be exactly lastSeq + 1. */
  lastSeq: number;
  /** While true, balls come only from the database, in order. */
  syncing: boolean;
  /** Highest live ball that arrived while syncing. */
  pendingSeq: number;
  alive: boolean;
}

const PAGE = 500;
const MAX_BUFFERED = 1024 * 1024;
const HEARTBEAT_MS = 25_000;
const PRESENCE_MS = 5_000;

/**
 * Fans out balls to every connected fan. The one rule: a client only ever receives
 * ball lastSeq + 1. Anything else means it is behind, and it is refilled from the
 * database before it goes back to live balls. First connection, reconnection and a
 * lost Redis message are all the same case.
 */
export class Hub {
  private wss = new WebSocketServer({ noServer: true, maxPayload: 1024, perMessageDeflate: false });
  private rooms = new Map<string, Set<Client>>();
  private presence = new Map<string, Map<string, { count: number; at: number }>>();
  private timers: NodeJS.Timeout[];

  constructor(
    private matches: Matches,
    private bus: Bus,
  ) {
    bus.subscribe((e) => this.onEvent(e));
    this.timers = [setInterval(() => this.heartbeat(), HEARTBEAT_MS), setInterval(() => this.announcePresence(), PRESENCE_MS)];
    this.timers.forEach((t) => t.unref());
  }

  attach(server: Server) {
    server.on('upgrade', (req, socket, head) => {
      const url = new URL(req.url ?? '/', 'http://localhost');
      if (url.pathname !== '/ws') {
        socket.end('HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n');
        return;
      }
      socket.on('error', () => socket.destroy());
      this.wss.handleUpgrade(req, socket, head, (ws) => {
        ws.on('error', () => ws.terminate());
        this.join(ws, url.searchParams.get('matchId') ?? 'demo', url.searchParams.get('since')).catch((err: Error) => {
          console.error('ws join:', err.message);
          ws.close(1011, 'Could not load this match');
        });
      });
    });
  }

  /** Fans watching a match across all instances. */
  viewers(matchId: string): number {
    const local = this.rooms.get(matchId)?.size ?? 0;
    let remote = 0;
    for (const [id, p] of this.presence.get(matchId) ?? [])
      if (id !== this.bus.instanceId && Date.now() - p.at < PRESENCE_MS * 3) remote += p.count;
    return local + remote;
  }

  private async join(ws: WebSocket, matchId: string, sinceParam: string | null) {
    const match = await this.matches.get(matchId).catch(() => null);
    if (!match) return ws.close(4404, 'No such match');
    if (sinceParam !== null && !/^\d{1,9}$/.test(sinceParam)) return ws.close(4400, 'since must be a whole number');

    const oldestSeq = await this.matches.oldestSeq(matchId);
    // Without `since` a client wants live balls only. A `since` from the future
    // (the database was reset) would block everything, so it is clamped.
    const since = Math.min(sinceParam === null ? match.latest_seq : Number(sinceParam), match.latest_seq);
    const client: Client = { ws, matchId, lastSeq: since, syncing: false, pendingSeq: 0, alive: true };

    if (ws.readyState !== WebSocket.OPEN) return;
    const room = this.rooms.get(matchId) ?? new Set();
    this.rooms.set(matchId, room.add(client));
    ws.on('close', () => room.delete(client));
    ws.on('pong', () => (client.alive = true));
    ws.send(JSON.stringify({ type: 'hello', matchId, latestSeq: match.latest_seq, oldestSeq, since, truncated: since < oldestSeq - 1 }));
    ws.send(JSON.stringify({ type: 'viewers', count: this.viewers(matchId) }));
    await this.catchUp(client);
    if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type: 'live', seq: client.lastSeq }));
  }

  /**
   * Sends stored balls until the client has everything. A ball is broadcast only
   * after its transaction commits, so any ball missing from the last page read here
   * must arrive as a live event and show up in `pendingSeq`, which triggers another read.
   */
  private async catchUp(c: Client) {
    if (c.syncing) return;
    c.syncing = true;
    try {
      while (c.ws.readyState === WebSocket.OPEN) {
        const balls = await this.matches.balls(c.matchId, c.lastSeq, PAGE);
        for (const b of balls) {
          c.ws.send(JSON.stringify(b));
          c.lastSeq = b.seq;
        }
        if (balls.length === 0 || (balls.length < PAGE && c.pendingSeq <= c.lastSeq)) break;
        while (c.ws.bufferedAmount > MAX_BUFFERED && c.ws.readyState === WebSocket.OPEN) await new Promise((r) => setTimeout(r, 20));
      }
    } finally {
      c.syncing = false;
    }
  }

  private onEvent({ matchId, message }: BusEvent) {
    if (message.type === 'presence') {
      const counts = this.presence.get(matchId) ?? new Map();
      this.presence.set(matchId, counts.set(message.instance, { count: message.count, at: Date.now() }));
      return;
    }
    const room = this.rooms.get(matchId);
    if (!room?.size) return;
    const payload = JSON.stringify(message); // serialised once, however many fans
    for (const c of room) {
      if (c.ws.readyState !== WebSocket.OPEN) continue;
      if (message.type === 'ball') this.sendBall(c, message, payload);
      else c.ws.send(payload);
    }
  }

  private sendBall(c: Client, ball: Ball, payload: string) {
    if (c.syncing) {
      c.pendingSeq = Math.max(c.pendingSeq, ball.seq);
    } else if (c.ws.bufferedAmount > MAX_BUFFERED) {
      // Too slow to keep up. It reconnects with its last seq and loses nothing.
      c.ws.terminate();
    } else if (ball.seq === c.lastSeq + 1) {
      c.ws.send(payload);
      c.lastSeq = ball.seq;
    } else if (ball.seq > c.lastSeq) {
      this.catchUp(c).catch(() => c.ws.terminate());
    }
  }

  private heartbeat() {
    for (const room of this.rooms.values())
      for (const c of room) {
        if (!c.alive) {
          c.ws.terminate();
          continue;
        }
        c.alive = false;
        c.ws.ping();
      }
  }

  private announcePresence() {
    for (const [matchId, room] of this.rooms) {
      this.bus.publish({ matchId, message: { type: 'presence', instance: this.bus.instanceId, count: room.size } });
      const payload = JSON.stringify({ type: 'viewers', count: this.viewers(matchId) });
      for (const c of room) if (c.ws.readyState === WebSocket.OPEN) c.ws.send(payload);
    }
  }

  close() {
    this.timers.forEach(clearInterval);
    for (const room of this.rooms.values()) for (const c of room) c.ws.close(1012, 'Server restarting');
    this.wss.close();
  }
}
