import type { AddressInfo } from 'node:net';
import { WebSocket } from 'ws';
import { createApp, type App } from '../server/app.ts';
import { loadConfig } from '../server/config.ts';
import type { Llm } from '../server/ai/llm.ts';
import type { Ball, ServerMessage } from '../shared/types.ts';

export const ADMIN = { email: 'admin@test.local', password: 'admin-password' };
export const noLlm: Llm = { available: false, json: async () => null };

export async function startServer(env: Record<string, string> = {}, llm: Llm = noLlm) {
  const app: App = await createApp(
    loadConfig({ PGLITE_DIR: 'memory://', SIMULATOR: 'off', DEMO_OVERS: '2', ADMIN_EMAIL: ADMIN.email, ADMIN_PASSWORD: ADMIN.password, ...env }),
    { llm },
  );
  await new Promise<void>((r) => app.server.listen(0, r));
  const host = `127.0.0.1:${(app.server.address() as AddressInfo).port}`;

  const call = async (method: string, path: string, body?: unknown, token?: string) => {
    const res = await fetch(`http://${host}/api${path}`, {
      method,
      headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    return { status: res.status, headers: res.headers, body: (await res.json()) as any };
  };
  let n = 0;
  return {
    app,
    host,
    call,
    fan: async (name = 'Fan') => (await call('POST', '/auth/signup', { email: `fan${++n}@test.local`, password: 'password1', name })).body.token as string,
    admin: async () => (await call('POST', '/auth/login', ADMIN)).body.token as string,
    bowl: async (count = 1) => {
      let last: Ball | undefined;
      for (let i = 0; i < count; i++) last = (await app.simulator.bowlNext('demo'))!.ball;
      return last!;
    },
    /** Bowls until the condition holds for a ball, and returns that ball. */
    bowlUntil: async (done: (b: Ball) => boolean) => {
      for (;;) {
        const { ball } = (await app.simulator.bowlNext('demo'))!;
        if (done(ball)) return ball;
      }
    },
    connect: (query: string) => connect(`ws://${host}/ws?${query}`),
  };
}

export function connect(url: string) {
  const ws = new WebSocket(url);
  const messages: ServerMessage[] = [];
  const waiting = new Set<() => void>();
  ws.on('message', (raw) => {
    messages.push(JSON.parse(raw.toString()));
    for (const w of waiting) w();
  });
  const until = (done: () => boolean, ms = 8000) =>
    new Promise<void>((ok, fail) => {
      const timer = setTimeout(() => (waiting.delete(check), fail(new Error(`timed out; got ${messages.map((m) => m.type).slice(-5)}`))), ms);
      const check = () => {
        if (!done()) return;
        clearTimeout(timer);
        waiting.delete(check);
        ok();
      };
      waiting.add(check);
      check();
    });
  const balls = () => messages.filter((m) => m.type === 'ball');
  return {
    ws,
    messages,
    balls,
    seqs: () => balls().map((b) => b.seq),
    until,
    live: () => until(() => messages.some((m) => m.type === 'live')),
    close: () => new Promise<void>((r) => (ws.once('close', () => r()), ws.close())),
  };
}

export const range = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => from + i);
