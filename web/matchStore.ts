import type { Ball, ChatMessage, GameState, InningsSummary, LeaderboardRow, MatchSummary, ServerMessage } from '../shared/types.ts';
import { applyBall, newGame, replay } from '../shared/engine.ts';
import { api, API_URL, ApiError } from './api.ts';

export interface MatchView {
  status: 'loading' | 'live' | 'reconnecting' | 'error';
  error: string | null;
  match: MatchSummary | null;
  game: GameState | null;
  balls: Ball[];
  summaries: InningsSummary[];
  chat: ChatMessage[];
  leaderboard: LeaderboardRow[];
  viewers: number;
  /** When the scorecard on screen was last known to be right. */
  asOf: number | null;
}

const EMPTY: MatchView = { status: 'loading', error: null, match: null, game: null, balls: [], summaries: [], chat: [], leaderboard: [], viewers: 0, asOf: null };
const FEED_LIMIT = 400;
/** The server says something at least every 5 seconds; silence means the link is dead. */
const SILENCE_MS = 14_000;

/** Holds one match: loads it, follows it over the socket, and keeps a copy for offline use. */
export class MatchStore {
  private view = EMPTY;
  private listeners = new Set<() => void>();
  private ws: WebSocket | null = null;
  private attempt = 0;
  private retry?: number;
  private silence?: number;
  private closed = false;
  private notifyQueued = false;

  constructor(readonly id: string) {}

  getSnapshot = () => this.view;
  subscribe = (l: () => void) => {
    this.listeners.add(l);
    return () => void this.listeners.delete(l);
  };

  private set(patch: Partial<MatchView>) {
    this.view = { ...this.view, ...patch };
    if (this.notifyQueued) return;
    // Replaying many missed balls should cause one render, not one per ball.
    this.notifyQueued = true;
    setTimeout(() => {
      this.notifyQueued = false;
      this.listeners.forEach((l) => l());
    });
  }

  start() {
    this.closed = false;
    window.addEventListener('online', this.wake);
    document.addEventListener('visibilitychange', this.wake);
    void this.load();
  }

  stop() {
    this.closed = true;
    clearTimeout(this.retry);
    clearTimeout(this.silence);
    window.removeEventListener('online', this.wake);
    document.removeEventListener('visibilitychange', this.wake);
    this.ws?.close();
  }

  retryNow = () => {
    this.attempt = 0;
    clearTimeout(this.retry);
    if (this.view.game) this.connect();
    else {
      this.set({ status: 'loading', error: null });
      void this.load();
    }
  };

  private wake = () => {
    if (document.visibilityState === 'visible' && this.view.status !== 'live') this.retryNow();
  };

  private async load() {
    try {
      const { match, state, summaries, viewers } = await api.match(this.id);
      const [{ balls }, { messages }, { leaderboard }] = await Promise.all([api.balls(this.id, match.gameStartSeq - 1), api.chat(this.id), api.leaderboard(this.id)]);
      if (this.closed) return;
      const config = { teams: match.teams as [never, never], oversPerInnings: match.oversPerInnings };
      this.set({ match, game: replay(config, balls) ?? state ?? newGame(match.game, 0), balls, summaries, chat: messages, leaderboard, viewers, asOf: Date.now(), error: null });
      this.save();
      this.connect();
    } catch (err) {
      if (this.closed) return;
      const saved = err instanceof ApiError && err.status === 404 ? null : this.saved();
      if (saved) this.set({ ...saved, status: 'reconnecting' });
      else this.set({ status: 'error', error: (err as Error).message });
      if (!(err instanceof ApiError && err.status === 404)) this.scheduleRetry(() => this.load());
    }
  }

  private connect() {
    if (this.closed) return;
    clearTimeout(this.retry);
    const old = this.ws;
    this.ws = null;
    old?.close();
    const url = new URL('/ws', API_URL || location.href);
    url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
    url.search = new URLSearchParams({ matchId: this.id, since: String(this.view.game!.seq) }).toString();
    const ws = (this.ws = new WebSocket(url));
    const heard = () => {
      clearTimeout(this.silence);
      this.silence = window.setTimeout(() => ws === this.ws && this.dropped(ws), SILENCE_MS);
    };
    heard();
    ws.onmessage = (e) => {
      if (ws !== this.ws) return;
      heard();
      this.receive(JSON.parse(e.data) as ServerMessage);
    };
    ws.onclose = () => ws === this.ws && this.dropped(ws);
  }

  private dropped(ws: WebSocket) {
    this.ws = null;
    clearTimeout(this.silence);
    ws.close();
    if (this.closed) return;
    this.set({ status: 'reconnecting' });
    this.scheduleRetry(() => this.connect());
  }

  /** Backs off with jitter, so a million fans do not all return in the same second. */
  private scheduleRetry(fn: () => void) {
    const wait = Math.min(15_000, 500 * 2 ** this.attempt++) * (0.5 + Math.random() / 2);
    clearTimeout(this.retry);
    this.retry = window.setTimeout(fn, wait);
  }

  /** Starts again from the server's copy when ours cannot be continued ball by ball. */
  private reload() {
    const ws = this.ws;
    this.ws = null;
    ws?.close();
    clearTimeout(this.silence);
    void this.load();
  }

  private receive(m: ServerMessage) {
    const v = this.view;
    switch (m.type) {
      case 'hello':
        if (m.truncated || m.latestSeq < v.game!.seq) this.reload();
        return;
      case 'live':
        this.attempt = 0;
        this.set({ status: 'live', asOf: Date.now() });
        // Chat and points are not replayed, so refresh them after any reconnect.
        void Promise.all([api.chat(this.id), api.leaderboard(this.id)])
          .then(([c, l]) => this.set({ chat: c.messages, leaderboard: l.leaderboard }))
          .catch(() => {});
        return;
      case 'ball': {
        if (m.seq <= v.game!.seq) return;
        if (m.seq !== v.game!.seq + 1) return this.reload();
        const config = { teams: v.match!.teams as [never, never], oversPerInnings: v.match!.oversPerInnings };
        this.set({
          game: applyBall(config, v.game!, m),
          balls: [...v.balls, m].slice(-FEED_LIMIT),
          match: m.gameComplete && !v.match!.loop ? { ...v.match!, status: 'completed' } : v.match!.status === 'upcoming' ? { ...v.match!, status: 'live' } : v.match,
          asOf: Date.now(),
        });
        this.save();
        return;
      }
      case 'commentary':
        this.set({ balls: v.balls.map((b) => (b.seq === m.seq ? { ...b, commentary: m.text, commentarySource: 'ai' } : b)) });
        return;
      case 'chat':
        if (!v.chat.some((c) => c.id === m.id)) this.set({ chat: [...v.chat, m].slice(-100) });
        return;
      case 'leaderboard':
        this.set({ leaderboard: m.rows });
        return;
      case 'summary':
        this.set({ summaries: [m, ...v.summaries.filter((s) => s.game !== m.game || s.innings !== m.innings)].slice(0, 2) });
        return;
      case 'viewers':
        this.set({ viewers: m.count });
        return;
    }
  }

  private get storageKey() {
    return `krikbuzz.match.${this.id}`;
  }
  private save() {
    const { match, game, balls, summaries, asOf } = this.view;
    try {
      localStorage.setItem(this.storageKey, JSON.stringify({ match, game, balls: balls.slice(-60), summaries, asOf }));
    } catch {
      // Storage is full or blocked. Offline mode is lost, nothing else.
    }
  }
  private saved(): Partial<MatchView> | null {
    try {
      return JSON.parse(localStorage.getItem(this.storageKey) ?? 'null');
    } catch {
      return null;
    }
  }
}
