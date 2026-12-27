import type { Ball, Bucket, ChatMessage, GameState, InningsSummary, LeaderboardRow, MatchSummary, Prediction } from '../shared/types.ts';

export interface User {
  id: string;
  name: string;
  email: string;
  role: 'fan' | 'admin';
}
export interface Session {
  token: string;
  user: User;
}

/** Where the backend is. Empty when it also serves this page; set at build time when it does not (Vercel). */
export const API_URL: string = (import.meta.env.VITE_API_URL ?? '').replace(/\/+$/, '');

const SESSION_KEY = 'krikbuzz.session';
let session: Session | null = JSON.parse(localStorage.getItem(SESSION_KEY) ?? 'null');
const listeners = new Set<() => void>();

export const sessionStore = {
  get: () => session,
  set(next: Session | null) {
    session = next;
    if (next) localStorage.setItem(SESSION_KEY, JSON.stringify(next));
    else localStorage.removeItem(SESSION_KEY);
    listeners.forEach((l) => l());
  },
  subscribe(l: () => void) {
    listeners.add(l);
    return () => void listeners.delete(l);
  },
};

export class ApiError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
  }
}

async function call<T>(method: string, path: string, body?: unknown): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`${API_URL}/api${path}`, {
      method,
      headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), ...(session ? { Authorization: `Bearer ${session.token}` } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
  } catch {
    throw new ApiError(0, "Can't reach the server. Check your connection and try again.");
  }
  const data = await res.json().catch(() => ({}));
  if (res.status === 401 && session) sessionStore.set(null);
  if (!res.ok) throw new ApiError(res.status, data.error ?? 'Something went wrong. Try again.');
  return data as T;
}

const match = (id: string) => `/matches/${encodeURIComponent(id)}`;
export const api = {
  signup: (b: { email: string; password: string; name: string }) => call<Session>('POST', '/auth/signup', b),
  login: (b: { email: string; password: string }) => call<Session>('POST', '/auth/login', b),
  matches: () => call<{ matches: MatchSummary[] }>('GET', '/matches'),
  match: (id: string) => call<{ match: MatchSummary; state: GameState; summaries: InningsSummary[]; viewers: number }>('GET', match(id)),
  balls: (id: string, since: number) => call<{ balls: Ball[] }>('GET', `${match(id)}/balls?since=${since}`),
  chat: (id: string) => call<{ messages: ChatMessage[] }>('GET', `${match(id)}/chat`),
  say: (id: string, text: string) => call<{ message: ChatMessage }>('POST', `${match(id)}/chat`, { text }),
  leaderboard: (id: string) => call<{ leaderboard: LeaderboardRow[] }>('GET', `${match(id)}/leaderboard`),
  predictions: (id: string) => call<{ predictions: Prediction[] }>('GET', `${match(id)}/predictions`),
  predict: (id: string, p: { game: number; innings: number; over: number; bucket: Bucket }) => call<{ prediction: Prediction }>('POST', `${match(id)}/predictions`, p),
  ask: (id: string, question: string) => call<{ answer: string; answered: boolean }>('POST', `${match(id)}/ask`, { question }),
  simulate: (id: string, body: object) => call('POST', `${match(id)}/simulate`, body),
  pushKey: () => call<{ publicKey: string }>('GET', '/push/key'),
  pushOn: (id: string, s: PushSubscriptionJSON) => call('POST', `${match(id)}/push`, { endpoint: s.endpoint, keys: s.keys }),
  pushOff: (endpoint: string) => call('DELETE', '/push', { endpoint }),
};
