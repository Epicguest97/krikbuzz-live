import { createServer } from 'node:http';
import { WebSocket, WebSocketServer } from 'ws';

/**
 * Vercel only. Its rewrites carry HTTP but not WebSocket upgrades, so this function
 * joins each socket to the real hub. Vercel closes it after a few minutes; clients
 * reconnect with `since` and miss nothing. The web app connects to the hub directly.
 */
const HUB = process.env.VITE_API_URL || 'https://13-204-226-12.sslip.io';

const server = createServer((_req, res) => void res.writeHead(426, { 'Content-Type': 'application/json' }).end('{"error":"Connect with a WebSocket.","code":"upgrade_required"}'));

new WebSocketServer({ server, maxPayload: 1024, perMessageDeflate: false }).on('connection', (fan, req) => {
  const hub = new URL('/ws', HUB);
  hub.protocol = hub.protocol.replace('http', 'ws');
  hub.search = new URL(req.url ?? '/', HUB).search;

  const upstream = new WebSocket(hub, { perMessageDeflate: false, handshakeTimeout: 10_000 });
  upstream.on('message', (data) => fan.readyState === WebSocket.OPEN && fan.send(data.toString()));
  // 1005 and 1006 mean "no code was sent" and may not be sent on.
  upstream.on('close', (code, reason) => fan.close(code === 1005 || code === 1006 ? 1011 : code, reason.toString()));
  upstream.on('error', () => fan.close(1011, 'The live feed is not reachable'));
  fan.on('close', () => upstream.terminate());
  fan.on('error', () => fan.terminate());
});

export default server;
