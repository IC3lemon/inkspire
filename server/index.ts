// The whole backend: hands out the built app, keeps rooms in order and holds the showcase. `npm start`.
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';
import { WebSocketServer, type WebSocket } from 'ws';
import { Feed, serveFeed } from './feed.ts';
import { Rooms } from './rooms.ts';

const PORT = Number(process.env.PORT ?? 3000);
const DIST = fileURLToPath(new URL('../dist', import.meta.url));
const ROOMS = process.env.ROOMS_DIR ?? fileURLToPath(new URL('../rooms', import.meta.url));
/** rooms untouched for this long are deleted; 0 keeps them forever */
const DAYS = Number(process.env.ROOM_DAYS ?? 60);
/** the showcase: posted films, kept next to the rooms unless told otherwise */
const FEED = process.env.FEED_DIR ?? join(ROOMS, 'feed');

const feed = new Feed(FEED, { maxBytes: Number(process.env.FEED_MAX_MB ?? 5000) * 1024 * 1024, admin: process.env.ADMIN_TOKEN ?? '' });
await feed.load();
setInterval(() => feed.sweep(), 600_000).unref();

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.wasm': 'application/wasm',
  '.svg': 'image/svg+xml', '.woff2': 'font/woff2', '.webmanifest': 'application/manifest+json', '.txt': 'text/plain; charset=utf-8',
};
const files = new Map<string, { body: Buffer; zipped: Buffer | null; type: string }>();

async function serve(req: IncomingMessage, res: ServerResponse): Promise<void> {
  const url = new URL(req.url ?? '/', 'http://x'), path = decodeURIComponent(url.pathname);
  if (path === '/api/hello') {
    res.writeHead(200, { 'content-type': 'application/json', 'access-control-allow-origin': '*', 'cache-control': 'no-store' });
    res.end('{"app":"inkspire"}');
    return;
  }
  if (await serveFeed(feed, req, res, path, url.searchParams)) return;
  if (req.method !== 'GET' && req.method !== 'HEAD') { res.writeHead(405).end(); return; }
  const full = normalize(join(DIST, path.endsWith('/') ? `${path}index.html` : path));
  if (!full.startsWith(DIST + sep)) { res.writeHead(403).end(); return; }
  let f = files.get(full);
  if (!f) {
    const body = await readFile(full), type = TYPES[extname(full)] ?? 'application/octet-stream';
    f = { body, type, zipped: /text|wasm|svg|json/.test(type) ? gzipSync(body) : null };
    files.set(full, f);
  }
  const zip = f.zipped && /\bgzip\b/.test(String(req.headers['accept-encoding'] ?? ''));
  res.writeHead(200, {
    'content-type': f.type, 'x-content-type-options': 'nosniff', vary: 'accept-encoding',
    // files in /assets have their content hash in the name
    'cache-control': path.startsWith('/assets/') ? 'public, max-age=31536000, immutable' : 'no-cache',
    ...(zip ? { 'content-encoding': 'gzip' } : {}),
  });
  res.end(req.method === 'HEAD' ? undefined : zip ? f.zipped : f.body);
}

const http = createServer((req, res) => {
  serve(req, res).catch(() => {
    if (!res.headersSent) res.writeHead(404, { 'content-type': 'text/plain' });
    res.end('Not here');
  });
});

const rooms = new Rooms(ROOMS);
// drawings are already compressed, so websocket compression would only burn time
const wss = new WebSocketServer({ noServer: true, maxPayload: 256 * 1024 * 1024, perMessageDeflate: false });
const alive = new WeakMap<WebSocket, boolean>();

http.on('upgrade', (req, socket, head) => {
  const u = new URL(req.url ?? '/', 'http://x'), id = /^\/api\/room\/([a-z0-9]+)$/.exec(u.pathname)?.[1];
  if (!id) { socket.destroy(); return; }
  wss.handleUpgrade(req, socket, head, (ws) => {
    const q = u.searchParams, early: Uint8Array[] = [];
    let seat: Awaited<ReturnType<Rooms['enter']>> = null;
    alive.set(ws, true);
    ws.on('pong', () => alive.set(ws, true));
    ws.on('error', () => ws.terminate());
    ws.on('message', (data) => {
      const b = new Uint8Array(data as Buffer); // a real copy: Buffers share memory with their neighbours
      seat ? seat.receive(b) : early.push(b);
    });
    ws.on('close', () => seat?.leave());
    const pipe = { send: (b: Uint8Array) => { if (ws.readyState === ws.OPEN) ws.send(b); }, close: (c: number, why: string) => ws.close(c, why) };
    rooms.enter(id, q.has('create'), pipe, q.get('client') ?? '', q.get('name') ?? '').then((s) => {
      seat = s;
      if (ws.readyState !== ws.OPEN) return s?.leave();
      for (const b of early) s?.receive(b);
    }).catch((e: unknown) => {
      console.error('room failed to open:', e);
      ws.close(4005, "That room couldn't be opened");
    });
  });
});
setInterval(() => {
  for (const ws of wss.clients) {
    if (!alive.get(ws)) { ws.terminate(); continue; }
    alive.set(ws, false);
    ws.ping();
  }
}, 25_000).unref();
void rooms.sweep(DAYS);
setInterval(() => void rooms.sweep(DAYS), 86_400_000).unref();

for (const s of ['SIGINT', 'SIGTERM'] as const) process.on(s, () => { void Promise.all([rooms.flush(), feed.flush()]).finally(() => process.exit(0)); });
http.listen(PORT, () => console.log(`inkspire is on http://localhost:${PORT}`));
