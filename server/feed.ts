// The showcase: short films, drawings and comics people post for anyone to see, and a like or a dislike
// from each browser.
// Feed knows nothing about HTTP, so it can be tested without a network; serveFeed() at the bottom is
// the HTTP side of it.
//
// On disk, one folder per post: a film's video and poster, or a drawing's or comic's pages (page1.webp,
// page2.webp…), and meta.json, votes.json ({ client: 1 | -1 }) and reports.json. A post is written into a hidden folder and renamed into place, so a half-written one
// is never seen.
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { createReadStream, existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { mkdir, rename, rm, writeFile } from 'node:fs/promises';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { join } from 'node:path';
import { unpack } from '../src/core/pack.ts';

const MB = 1024 * 1024;
export const LIMITS = {
  video: 15 * MB,
  poster: 1 * MB,
  /** a drawing is one page; a comic up to this many */
  pages: 24,
  /** one page of a drawing or comic */
  picture: 4 * MB,
  /** the JSON part of a post, everything but the two files */
  head: 64 * 1024,
  title: 80,
  author: 40,
  why: 200,
  seconds: 30,
  page: 20,
  /** different people reporting a post before it's taken out of the feed */
  reports: 3,
  /** posts being received at once, and from one address; each is held in memory until it's checked */
  uploads: 3,
  /** a post that hasn't arrived in this long is given up on, so a slow trickle can't hold a place */
  upload: 180_000,
};
/** per address: how many, in how long */
export const RATES = {
  post: [6, 3_600_000],
  /** tries, failed ones included, so a broken or hostile client can't keep sending 15 MB */
  upload: [20, 3_600_000],
  vote: [300, 3_600_000],
  report: [12, 3_600_000],
} as const satisfies Record<string, readonly [number, number]>;

type VideoKind = 'mp4' | 'webm';
type PosterKind = 'webp' | 'png' | 'jpeg';
const TYPES: Record<VideoKind | PosterKind, string> = { mp4: 'video/mp4', webm: 'video/webm', webp: 'image/webp', png: 'image/png', jpeg: 'image/jpeg' };

export type PostKind = 'film' | 'drawing' | 'comic';
export interface Meta {
  id: string;
  /** posts from before there were drawings and comics are films */
  kind?: PostKind;
  title: string;
  author: string;
  created: number;
  w: number;
  h: number;
  /** a film's length; 0 for pictures */
  duration: number;
  sound: boolean;
  /** a film's */
  video?: VideoKind;
  /** a film's cover, or the kind of picture a drawing's or comic's pages are */
  poster: PosterKind;
  /** how many pages a drawing or comic has */
  pages?: number;
  up: number;
  down: number;
  hidden: boolean;
  /** video and poster together */
  bytes: number;
  /** sha256 of the owner's delete key */
  key: string;
}
/** a post as the feed shows it */
export interface Shown {
  id: string; kind: PostKind; pages: number; title: string; author: string; created: number; w: number; h: number; duration: number; sound: boolean;
  up: number; down: number;
  /** the asking browser's own vote */
  mine: 1 | -1 | 0;
}
interface Post { meta: Meta; votes: Map<string, 1 | -1>; reports: Record<string, { why: string; at: number; from: string }> }

export class FeedError extends Error {
  readonly status: number;
  constructor(status: number, message: string) { super(message); this.status = status; }
}

// ── checking what comes in

const ascii = (b: Uint8Array, at: number, s: string) => [...s].every((c, i) => b[at + i] === c.charCodeAt(0));
export function videoKind(b: Uint8Array): VideoKind | null {
  if (b.length >= 12 && ascii(b, 4, 'ftyp')) return 'mp4';
  // EBML, and a DocType of webm near the top
  if (b.length >= 32 && b[0] === 0x1a && b[1] === 0x45 && b[2] === 0xdf && b[3] === 0xa3) {
    for (let i = 4; i < Math.min(b.length - 4, 64); i++) if (ascii(b, i, 'webm')) return 'webm';
  }
  return null;
}
export function posterKind(b: Uint8Array): PosterKind | null {
  if (b.length >= 12 && ascii(b, 0, 'RIFF') && ascii(b, 8, 'WEBP')) return 'webp';
  if (b.length >= 8 && [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a].every((v, i) => b[i] === v)) return 'png';
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'jpeg';
  return null;
}
/** one line of plain text: no control or direction-changing characters, spaces squeezed, at most `max` characters */
export function clean(v: unknown, max: number): string {
  if (typeof v !== 'string') return '';
  const s = v.normalize('NFC').replace(/[\p{Cc}\p{Cs}\u200b-\u200f\u2028-\u202e\u2060-\u2069\ufeff]/gu, ' ').replace(/\s+/g, ' ').trim();
  return [...s].slice(0, max).join('').trim();
}
const CLIENT = /^[a-z0-9]{8,40}$/;
const ID = /^[a-z0-9]{10}$/;
const sha = (s: string) => createHash('sha256').update(s).digest('hex');
const same = (a: string, b: string) => { const x = Buffer.from(sha(a)), y = Buffer.from(sha(b)); return timingSafeEqual(x, y); };

/** so many per address in a sliding window */
export class Limiter {
  private hits = new Map<string, number[]>();
  private readonly n: number;
  private readonly ms: number;
  private readonly now: () => number;
  constructor(n: number, ms: number, now: () => number = Date.now) { this.n = n; this.ms = ms; this.now = now; }
  private recent(k: string): number[] {
    const since = this.now() - this.ms, r = (this.hits.get(k) ?? []).filter((t) => t > since);
    if (r.length) this.hits.set(k, r);
    else this.hits.delete(k);
    return r;
  }
  /** would one more be allowed? */
  ok(k: string): boolean { return this.recent(k).length < this.n; }
  /** counts one, if it's allowed */
  hit(k: string): boolean {
    const r = this.recent(k);
    if (r.length >= this.n) return false;
    r.push(this.now());
    this.hits.set(k, r);
    return true;
  }
  sweep(): void { for (const k of [...this.hits.keys()]) this.recent(k); }
}

// ── the feed

export interface FeedOptions {
  /** everything posted, together, in bytes */
  maxBytes?: number;
  /** a token that can take any post down; empty means nobody can */
  admin?: string;
  now?: () => number;
}

export class Feed {
  readonly dir: string;
  private readonly maxBytes: number;
  private readonly admin: string;
  private readonly now: () => number;
  private posts = new Map<string, Post>();
  private bytes = 0;
  private salt = '';
  private uploads = 0;
  private uploading = new Map<string, number>();
  private dirty = new Set<string>();
  private timer: ReturnType<typeof setTimeout> | null = null;
  readonly limits: Record<keyof typeof RATES, Limiter>;

  constructor(dir: string, o: FeedOptions = {}) {
    this.dir = dir;
    this.maxBytes = o.maxBytes ?? 5000 * MB;
    this.admin = o.admin ?? '';
    this.now = o.now ?? Date.now;
    this.limits = Object.fromEntries(Object.entries(RATES).map(([k, [n, ms]]) => [k, new Limiter(n, ms, this.now)])) as Feed['limits'];
  }

  /** reads what's on disk, and clears away anything half-written */
  async load(): Promise<void> {
    await mkdir(this.dir, { recursive: true });
    const saltFile = join(this.dir, '.salt');
    if (!existsSync(saltFile)) await writeFile(saltFile, randomBytes(16).toString('hex'));
    this.salt = readFileSync(saltFile, 'utf8').trim();
    for (const f of readdirSync(this.dir, { withFileTypes: true })) {
      if (!f.isDirectory()) continue;
      const at = join(this.dir, f.name);
      if (!ID.test(f.name)) { if (f.name.endsWith('.new')) await rm(at, { recursive: true, force: true }); continue; }
      try {
        const meta = JSON.parse(readFileSync(join(at, 'meta.json'), 'utf8')) as Meta;
        const votes = new Map(Object.entries(read(join(at, 'votes.json')) as Record<string, 1 | -1>).filter(([, v]) => v === 1 || v === -1));
        const post: Post = { meta, votes, reports: read(join(at, 'reports.json')) as Post['reports'] };
        tally(post);
        this.posts.set(meta.id, post);
        this.bytes += meta.bytes;
      } catch (e) {
        console.error(`[feed] skipping ${f.name}:`, e instanceof Error ? e.message : e);
      }
    }
  }

  get used(): number { return this.bytes; }
  get count(): number { return this.posts.size; }

  /** whether a post of this many bytes could be taken right now, before it's read */
  admit(ip: string, size: number): void {
    if (size > LIMITS.video + LIMITS.poster + LIMITS.head) throw new FeedError(413, "That's too big to post. Keep it under 15 MB.");
    if (!this.limits.post.ok(ip)) throw new FeedError(429, "You've posted a lot this hour. Try again later.");
    if (!this.limits.upload.hit(ip)) throw new FeedError(429, 'Too many tries. Wait a while and post again.');
    if (this.bytes + Math.min(size || 0, LIMITS.video + LIMITS.poster) > this.maxBytes) throw new FeedError(507, 'The showcase is full for now.');
    if (this.uploading.has(ip)) throw new FeedError(429, 'One post at a time, please.');
    if (this.uploads >= LIMITS.uploads) throw new FeedError(503, 'The showcase is busy. Try again in a moment.');
  }
  /** holds a place while a post is being received; call the result when done */
  receiving(ip: string): () => void {
    this.uploads++;
    this.uploading.set(ip, (this.uploading.get(ip) ?? 0) + 1);
    let done = false;
    return () => {
      if (done) return;
      done = true;
      this.uploads--;
      const n = (this.uploading.get(ip) ?? 1) - 1;
      if (n > 0) this.uploading.set(ip, n);
      else this.uploading.delete(ip);
    };
  }

  /** a packed post (src/core/pack.ts): a film is { title, author, w, h, duration, sound, video, poster };
   *  a drawing or comic is { kind, title, author, w, h, pages: [picture, …] } */
  async create(body: Uint8Array, ip: string): Promise<{ id: string; key: string }> {
    if (body.length < 4) throw new FeedError(400, 'That post was empty.');
    const head = new DataView(body.buffer, body.byteOffset, 4).getUint32(0, true);
    if (head > LIMITS.head) throw new FeedError(400, "That post couldn't be read.");
    let o: Record<string, unknown>;
    try {
      o = unpack<Record<string, unknown>>(body);
    } catch {
      throw new FeedError(400, "That post couldn't be read.");
    }
    if (!o || typeof o !== 'object') throw new FeedError(400, "That post couldn't be read.");
    const size = (v: unknown) => (Number.isInteger(v) && (v as number) >= 16 && (v as number) <= 4096 ? (v as number) : 0);
    const w = size(o.w), h = size(o.h);
    if (!w || !h) throw new FeedError(400, "That post's size doesn't look right.");
    const files: [string, Uint8Array][] = [];
    let kind: PostKind = 'film', pk: PosterKind, vk: VideoKind | undefined, duration = 0, pages: number | undefined;
    if (Array.isArray(o.pages)) {
      // a drawing (one page) or a comic (a few)
      kind = o.kind === 'comic' ? 'comic' : 'drawing';
      const ps = o.pages as unknown[];
      if (!ps.length || ps.length > (kind === 'comic' ? LIMITS.pages : 1)) throw new FeedError(400, kind === 'comic' ? `A comic can have up to ${LIMITS.pages} pages.` : 'A drawing is one picture.');
      if (!ps.every((p) => p instanceof Uint8Array)) throw new FeedError(400, "That post couldn't be read.");
      const kinds = new Set((ps as Uint8Array[]).map(posterKind));
      if (kinds.size !== 1 || kinds.has(null)) throw new FeedError(415, 'Pages have to be WebP, PNG or JPEG, all the same.');
      pk = [...kinds][0]!;
      if ((ps as Uint8Array[]).some((p) => p.length > LIMITS.picture)) throw new FeedError(413, `A page can be up to ${LIMITS.picture / MB} MB.`);
      (ps as Uint8Array[]).forEach((p, i) => files.push([`page${i + 1}.${pk}`, p]));
      pages = ps.length;
    } else {
      if (!(o.video instanceof Uint8Array) || !(o.poster instanceof Uint8Array)) throw new FeedError(400, "That post couldn't be read.");
      const video = o.video, poster = o.poster, k = videoKind(video), p = posterKind(poster);
      if (!k) throw new FeedError(415, 'Only MP4 or WebM video can be posted.');
      if (!p) throw new FeedError(415, 'The cover picture has to be WebP, PNG or JPEG.');
      if (video.length > LIMITS.video) throw new FeedError(413, "That's too big to post. Keep it under 15 MB.");
      if (poster.length > LIMITS.poster) throw new FeedError(413, 'The cover picture is too big.');
      duration = Number(o.duration);
      if (!(duration > 0 && duration <= LIMITS.seconds)) throw new FeedError(400, `Posts can be up to ${LIMITS.seconds} seconds long.`);
      vk = k;
      pk = p;
      files.push([`video.${k}`, video], [`poster.${p}`, poster]);
    }
    const bytes = files.reduce((n, [, b]) => n + b.length, 0);
    if (pages && bytes > LIMITS.video) throw new FeedError(413, "That's too big to post. Keep it under 15 MB.");
    if (this.bytes + bytes > this.maxBytes) throw new FeedError(507, 'The showcase is full for now.');
    if (!this.limits.post.hit(ip)) throw new FeedError(429, "You've posted a lot this hour. Try again later.");

    let id: string;
    do id = randomId(); while (this.posts.has(id));
    const key = randomBytes(18).toString('base64url');
    const meta: Meta = {
      id, kind, title: clean(o.title, LIMITS.title) || 'Untitled', author: clean(o.author, LIMITS.author), created: this.now(),
      w, h, duration: Math.round(duration * 100) / 100, sound: kind === 'film' && o.sound === true, video: vk, poster: pk, pages, up: 0, down: 0, hidden: false, bytes, key: sha(key),
    };
    const tmp = join(this.dir, `.${id}.new`), at = join(this.dir, id);
    this.bytes += bytes; // held before the first await, so two at once can't both squeeze past the cap
    try {
      await mkdir(tmp, { recursive: true });
      for (const [name, b] of files) await writeFile(join(tmp, name), b);
      await writeFile(join(tmp, 'votes.json'), '{}');
      await writeFile(join(tmp, 'reports.json'), '{}');
      await writeFile(join(tmp, 'meta.json'), JSON.stringify(meta));
      await rename(tmp, at);
    } catch (e) {
      this.bytes -= bytes;
      await rm(tmp, { recursive: true, force: true }).catch(() => {});
      throw e;
    }
    this.posts.set(id, { meta, votes: new Map(), reports: {} });
    return { id, key };
  }

  private shown(p: Post, client: string): Shown {
    const m = p.meta;
    return {
      id: m.id, kind: m.kind ?? 'film', pages: m.pages ?? 0, title: m.title, author: m.author, created: m.created, w: m.w, h: m.h,
      duration: m.duration, sound: m.sound, up: m.up, down: m.down, mine: p.votes.get(client) ?? 0,
    };
  }
  private visible(id: string): Post | null {
    const p = ID.test(id) ? this.posts.get(id) : undefined;
    return p && !p.meta.hidden ? p : null;
  }

  /** a page of the feed, newest first or best liked first; `cursor` is the `next` of the page before */
  list(sort: 'new' | 'top', cursor: string | null, client = '', n = LIMITS.page): { posts: Shown[]; next: string | null } {
    const key = (m: Meta): (number | string)[] => (sort === 'top' ? [m.up - m.down, m.created, m.id] : [m.created, m.id]);
    // descending, all the way down the key
    const cmp = (a: (number | string)[], b: (number | string)[]) => {
      for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return a[i] < b[i] ? 1 : -1;
      return 0;
    };
    // the cursor is the last key of the page before: numbers, then an id
    let after: (number | string)[] | null = null;
    const parts = cursor?.split('~') ?? [];
    if (parts.length === (sort === 'top' ? 3 : 2)) {
      after = parts.map((s, i) => (i === parts.length - 1 ? s : Number(s)));
      if (after.some((v) => typeof v === 'number' && !Number.isFinite(v))) after = null;
    }
    const all = [...this.posts.values()].filter((p) => !p.meta.hidden).sort((a, b) => cmp(key(a.meta), key(b.meta)));
    const from = after ? all.findIndex((p) => cmp(key(p.meta), after) > 0) : 0;
    const page = from < 0 ? [] : all.slice(from, from + n);
    const last = page.at(-1);
    return { posts: page.map((p) => this.shown(p, client)), next: last && from + n < all.length ? key(last.meta).join('~') : null };
  }

  get(id: string, client = ''): Shown | null {
    const p = this.visible(id);
    return p && this.shown(p, client);
  }

  vote(id: string, client: string, v: number, ip: string): { up: number; down: number; mine: 1 | -1 | 0 } {
    if (!CLIENT.test(client) || ![1, -1, 0].includes(v)) throw new FeedError(400, "That vote couldn't be read.");
    const p = this.visible(id);
    if (!p) throw new FeedError(404, "That post isn't there any more.");
    if (!this.limits.vote.hit(ip)) throw new FeedError(429, 'Slow down a little.');
    if (v) p.votes.set(client, v as 1 | -1);
    else p.votes.delete(client);
    tally(p);
    this.later(id);
    return { up: p.meta.up, down: p.meta.down, mine: p.votes.get(client) ?? 0 };
  }

  /** after LIMITS.reports different people (different browsers on different addresses), it leaves the feed */
  report(id: string, client: string, why: unknown, ip: string): { hidden: boolean } {
    if (!CLIENT.test(client)) throw new FeedError(400, "That report couldn't be read.");
    const p = this.visible(id);
    if (!p) return { hidden: true };
    if (!this.limits.report.hit(ip)) throw new FeedError(429, "You've reported a lot this hour. Try again later.");
    const from = sha(this.salt + ip).slice(0, 16);
    if (!p.reports[client] && !Object.values(p.reports).some((r) => r.from === from)) {
      p.reports[client] = { why: clean(why, LIMITS.why), at: this.now(), from };
      if (Object.keys(p.reports).length >= LIMITS.reports) {
        p.meta.hidden = true;
        console.log(`[feed] ${id} hidden after ${LIMITS.reports} reports`);
      }
      this.later(id);
    }
    return { hidden: p.meta.hidden };
  }

  /** with the key handed out when it was posted, or the admin token */
  async remove(id: string, key: string, admin = ''): Promise<void> {
    const p = ID.test(id) ? this.posts.get(id) : undefined;
    if (!p) throw new FeedError(404, "That post isn't there any more.");
    const byAdmin = !!this.admin && !!admin && same(admin, this.admin);
    const byOwner = !!key && timingSafeEqual(Buffer.from(sha(key)), Buffer.from(p.meta.key));
    if (!byAdmin && !byOwner) throw new FeedError(403, 'Only the person who posted it can take it down.');
    this.posts.delete(id);
    this.dirty.delete(id);
    this.bytes -= p.meta.bytes;
    await rm(join(this.dir, id), { recursive: true, force: true });
  }

  /** where a post's video, poster or page (counted from 1) is, for serving. A drawing's or comic's
   *  poster is its first page */
  file(id: string, which: 'video' | 'poster' | 'page', page = 1): { path: string; type: string } | null {
    const p = this.visible(id);
    if (!p) return null;
    const m = p.meta, pk = m.poster;
    if (m.pages) {
      if (which === 'video' || !Number.isInteger(page) || page < 1 || page > m.pages) return null;
      return { path: join(this.dir, id, `page${which === 'poster' ? 1 : page}.${pk}`), type: TYPES[pk] };
    }
    if (which === 'page') return null;
    const kind = which === 'video' ? m.video! : pk;
    return { path: join(this.dir, id, `${which}.${kind}`), type: TYPES[kind] };
  }

  private later(id: string): void {
    this.dirty.add(id);
    this.timer ??= setTimeout(() => void this.flush(), 2000);
    this.timer.unref?.();
  }
  async flush(): Promise<void> {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    const ids = [...this.dirty];
    this.dirty.clear();
    for (const id of ids) {
      const p = this.posts.get(id);
      if (!p) continue;
      const at = join(this.dir, id);
      try {
        await put(join(at, 'votes.json'), JSON.stringify(Object.fromEntries(p.votes)));
        await put(join(at, 'reports.json'), JSON.stringify(p.reports));
        await put(join(at, 'meta.json'), JSON.stringify(p.meta));
      } catch (e) {
        if (this.posts.has(id)) this.dirty.add(id);
        console.error(`[feed] couldn't save ${id}:`, e instanceof Error ? e.message : e);
      }
    }
  }
  sweep(): void { for (const l of Object.values(this.limits)) l.sweep(); }
}

function tally(p: Post): void {
  let up = 0, down = 0;
  for (const v of p.votes.values()) v > 0 ? up++ : down++;
  p.meta.up = up;
  p.meta.down = down;
}
function read(file: string): object {
  try { return JSON.parse(readFileSync(file, 'utf8')) as object; } catch { return {}; }
}
async function put(file: string, s: string): Promise<void> {
  await writeFile(`${file}.new`, s);
  await rename(`${file}.new`, file);
}
function randomId(): string {
  let s = '';
  for (const b of randomBytes(10)) s += '0123456789abcdefghijklmnopqrstuvwxyz'[b % 36];
  return s;
}

// ── over HTTP

const CORS = {
  'access-control-allow-origin': '*',
  'access-control-allow-methods': 'GET, HEAD, POST, DELETE, OPTIONS',
  'access-control-allow-headers': 'content-type, x-key, x-admin',
  'access-control-max-age': '86400',
};

/** the caller's address; a reverse proxy's X-Forwarded-For is believed only when the proxy is on this machine or network */
export function clientIp(req: IncomingMessage): string {
  const peer = (req.socket.remoteAddress ?? '').replace(/^::ffff:/, '');
  const near = /^(127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|::1$|f[cd][0-9a-f]{2}:|fe80:)/i.test(peer);
  const fwd = req.headers['x-forwarded-for'];
  if (near && typeof fwd === 'string' && fwd.trim()) return fwd.split(',').at(-1)!.trim().replace(/^::ffff:/, '') || peer;
  return peer;
}

function json(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { ...CORS, 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' });
  res.end(JSON.stringify(body));
}

/** the whole body, refused as soon as it passes `max`, or if it takes longer than `ms` */
function body(req: IncomingMessage, max: number, ms = 30_000): Promise<Uint8Array> {
  return new Promise((ok, no) => {
    const parts: Buffer[] = [];
    let n = 0, over = false;
    const late = setTimeout(() => { over = true; parts.length = 0; no(new FeedError(408, 'That took too long to arrive. Try again.')); req.destroy(); }, ms);
    const stop = (e: Error) => { over = true; parts.length = 0; clearTimeout(late); no(e); };
    req.on('data', (c: Buffer) => {
      if (over) return;
      n += c.length;
      if (n > max) { stop(new FeedError(413, "That's too big to post. Keep it under 15 MB.")); return; }
      parts.push(c);
    });
    req.on('end', () => {
      clearTimeout(late);
      if (over) return;
      const b = Buffer.concat(parts, n);
      ok(new Uint8Array(b.buffer, b.byteOffset, b.length));
    });
    req.on('error', (e) => { if (!over) stop(e); });
    req.on('close', () => { if (!req.complete && !over) stop(new FeedError(400, 'The post was cut off.')); });
  });
}
async function form(req: IncomingMessage): Promise<Record<string, unknown>> {
  const b = await body(req, 4096);
  try {
    const o = JSON.parse(new TextDecoder().decode(b)) as unknown;
    if (o && typeof o === 'object') return o as Record<string, unknown>;
  } catch { /* falls through */ }
  throw new FeedError(400, "That couldn't be read.");
}

function sendFile(req: IncomingMessage, res: ServerResponse, f: { path: string; type: string }, etag: string): void {
  let size: number;
  try {
    size = statSync(f.path).size;
  } catch {
    return json(res, 404, { error: 'Not here' });
  }
  const head: Record<string, string | number> = {
    ...CORS, 'content-type': f.type, 'x-content-type-options': 'nosniff', 'cache-control': 'public, max-age=86400',
    'accept-ranges': 'bytes', etag, 'cross-origin-resource-policy': 'cross-origin', 'content-security-policy': "default-src 'none'; sandbox",
  };
  if (req.headers['if-none-match'] === etag) { res.writeHead(304, head); res.end(); return; }
  let start = 0, end = size - 1, status = 200;
  const range = req.headers.range, m = range ? /^bytes=(\d*)-(\d*)$/.exec(range.trim()) : null;
  if (m && (m[1] || m[2])) {
    if (m[1]) { start = Number(m[1]); if (m[2]) end = Math.min(Number(m[2]), size - 1); }
    else start = Math.max(0, size - Number(m[2]));
    if (start >= size || start > end) {
      res.writeHead(416, { ...head, 'content-range': `bytes */${size}` });
      res.end();
      return;
    }
    status = 206;
    head['content-range'] = `bytes ${start}-${end}/${size}`;
  }
  head['content-length'] = end - start + 1;
  res.writeHead(status, head);
  if (req.method === 'HEAD' || size === 0) { res.end(); return; }
  const s = createReadStream(f.path, { start, end });
  s.on('error', () => res.destroy());
  res.on('close', () => s.destroy());
  s.pipe(res);
}

/** answers anything under /api/feed; false for anything else */
export async function serveFeed(feed: Feed, req: IncomingMessage, res: ServerResponse, path: string, q: URLSearchParams): Promise<boolean> {
  if (path !== '/api/feed' && !path.startsWith('/api/feed/')) return false;
  const method = req.method ?? 'GET', parts = path.split('/').slice(3), [id, what] = parts, ip = clientIp(req);
  try {
    if (method === 'OPTIONS') { res.writeHead(204, CORS); res.end(); return true; }
    if (parts.length === 0) {
      if (method === 'GET') {
        const sort = q.get('sort') === 'top' ? 'top' : 'new';
        json(res, 200, feed.list(sort, q.get('cursor'), q.get('client') ?? ''));
        return true;
      }
      if (method === 'POST') {
        const size = Number(req.headers['content-length'] ?? 0);
        feed.admit(ip, Number.isFinite(size) ? size : 0);
        const done = feed.receiving(ip);
        try {
          const made = await feed.create(await body(req, LIMITS.video + LIMITS.poster + LIMITS.head, LIMITS.upload), ip);
          console.log(`[feed] ${made.id} posted (${feed.count} posts, ${Math.round(feed.used / MB)} MB)`);
          json(res, 201, made);
        } finally {
          done();
        }
        return true;
      }
    } else if (parts.length === 1) {
      if (method === 'GET') {
        const p = feed.get(id, q.get('client') ?? '');
        p ? json(res, 200, p) : json(res, 404, { error: "That post isn't there any more." });
        return true;
      }
      if (method === 'DELETE') {
        const h = (k: string) => { const v = req.headers[k]; return typeof v === 'string' ? v : ''; };
        await feed.remove(id, h('x-key'), h('x-admin'));
        console.log(`[feed] ${id} taken down`);
        json(res, 200, { ok: true });
        return true;
      }
    } else if (parts.length === 2) {
      if ((what === 'video' || what === 'poster') && (method === 'GET' || method === 'HEAD')) {
        const f = feed.file(id, what);
        f ? sendFile(req, res, f, `"${id}-${what}"`) : json(res, 404, { error: 'Not here' });
        return true;
      }
      if (what === 'vote' && method === 'POST') {
        const o = await form(req);
        json(res, 200, feed.vote(id, String(o.client ?? ''), Number(o.v), ip));
        return true;
      }
      if (what === 'report' && method === 'POST') {
        const o = await form(req);
        json(res, 200, feed.report(id, String(o.client ?? ''), o.why, ip));
        return true;
      }
    }
    if (parts.length === 3 && what === 'page' && /^\d{1,2}$/.test(parts[2]) && (method === 'GET' || method === 'HEAD')) {
      const n = Number(parts[2]), f = feed.file(id, 'page', n);
      f ? sendFile(req, res, f, `"${id}-page${n}"`) : json(res, 404, { error: 'Not here' });
      return true;
    }
    json(res, parts.length > 2 ? 404 : 405, { error: 'Not here' });
  } catch (e) {
    if (e instanceof FeedError) {
      if (res.headersSent) { res.destroy(); return true; }
      json(res, e.status, { error: e.message });
      // a body that's still coming is not wanted: it's thrown away for a moment, so the answer can be
      // read before the line is cut, and then cut
      if (!req.complete) {
        req.resume();
        setTimeout(() => req.destroy(), 1500).unref();
      }
    } else {
      console.error('[feed] failed:', e);
      if (!res.headersSent) json(res, 500, { error: 'Something went wrong on the server.' });
      else res.destroy();
    }
  }
  return true;
}
