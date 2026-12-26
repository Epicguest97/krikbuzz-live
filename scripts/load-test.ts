/**
 * Checks the realtime promise against any running server:
 *   npm run load-test -- https://your-app.example.com --clients 50 --seconds 30
 * Every client must get every ball, in order, within 1 second, and a client that
 * drops out must get exactly the balls it missed.
 */
import { parseArgs } from 'node:util';
import { WebSocket } from 'ws';
import type { ServerMessage } from '../shared/types.ts';

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: { clients: { type: 'string', default: '50' }, seconds: { type: 'string', default: '30' }, match: { type: 'string', default: 'demo' } },
});
const base = positionals[0] ?? 'http://localhost:3000';
const clients = Number(values.clients);
const wsUrl = (since?: number) => `${base.replace(/^http/, 'ws')}/ws?matchId=${values.match}${since === undefined ? '' : `&since=${since}`}`;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

interface Fan {
  ws: WebSocket;
  /** seq -> when it arrived */
  got: Map<number, number>;
  order: number[];
  live: boolean;
}
const sentAt = new Map<number, number>();

function join(since?: number): Fan {
  const fan: Fan = { ws: new WebSocket(wsUrl(since)), got: new Map(), order: [], live: false };
  fan.ws.on('message', (raw) => {
    const now = Date.now();
    const m = JSON.parse(raw.toString()) as ServerMessage;
    if (m.type === 'live') fan.live = true;
    if (m.type !== 'ball') return;
    fan.got.set(m.seq, now);
    fan.order.push(m.seq);
    sentAt.set(m.seq, m.ts);
  });
  fan.ws.on('error', (err) => console.error('socket error:', err.message));
  return fan;
}
async function waitFor(what: string, done: () => boolean, ms = 20_000) {
  const end = Date.now() + ms;
  while (!done()) {
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await sleep(20);
  }
}

console.log(`${clients} clients on ${base}, match ${values.match}, ${values.seconds}s`);
const fans = Array.from({ length: clients }, () => join());
await waitFor('all clients to connect', () => fans.every((f) => f.live));
const start = Math.max(...fans.map((f) => f.order.at(-1) ?? 0));

// One fan loses network a third of the way in and comes back later.
await sleep((Number(values.seconds) * 1000) / 3);
const lost = join();
await waitFor('a ball before dropping', () => lost.order.length > 0);
lost.ws.close();
const lastSeen = lost.order.at(-1)!;
await sleep((Number(values.seconds) * 1000) / 3);
const returned = join(lastSeen);
await waitFor('the returning client', () => returned.live);
await sleep((Number(values.seconds) * 1000) / 3);

const end = Math.min(...fans.map((f) => f.order.at(-1) ?? 0));
const seqs = [...sentAt.keys()].filter((s) => s > start && s <= end).sort((a, b) => a - b);
const missing = fans.reduce((n, f) => n + seqs.filter((s) => !f.got.has(s)).length, 0);
const disordered = fans.filter((f) => f.order.some((s, i) => i > 0 && s !== f.order[i - 1]! + 1)).length;
const delays = fans.flatMap((f) => seqs.filter((s) => f.got.has(s)).map((s) => f.got.get(s)! - sentAt.get(s)!)).sort((a, b) => a - b);
const spread = Math.max(...seqs.map((s) => { const t = fans.flatMap((f) => f.got.get(s) ?? []); return Math.max(...t) - Math.min(...t); }));
const pct = (p: number) => delays[Math.min(delays.length - 1, Math.floor(delays.length * p))]!;
const times = seqs.map((s) => sentAt.get(s)!);
const slowestGap = Math.max(...times.slice(1).map((t, i) => t - times[i]!));
const replayOk = returned.order[0] === lastSeen + 1 && returned.order.every((s, i) => i === 0 || s === returned.order[i - 1]! + 1);

console.log(`balls checked:        ${seqs.length} (longest gap between balls ${slowestGap} ms)`);
console.log(`missing deliveries:   ${missing}`);
console.log(`clients out of order: ${disordered}`);
console.log(`delay p50/p99/max:    ${pct(0.5)}/${pct(0.99)}/${pct(1)} ms (server clock to client clock)`);
console.log(`first to last client: ${spread} ms at worst`);
console.log(`reconnect from ${lastSeen}:  ${replayOk ? 'replayed with no gap' : `BROKEN ${returned.order.slice(0, 5)}`}`);
for (const f of [...fans, returned]) f.ws.terminate();
const pass = seqs.length > 0 && !missing && !disordered && pct(1) < 1000 && slowestGap <= 3000 && replayOk;
console.log(pass ? 'PASS' : 'FAIL');
process.exit(pass ? 0 : 1);
