import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { createServer, request, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pack } from '../src/core/pack.ts';
import { clean, Feed, FeedError, LIMITS, Limiter, posterKind, RATES, serveFeed, videoKind } from '../server/feed.ts';

const MP4 = new Uint8Array([0, 0, 0, 24, ...[...'ftypisom'].map((c) => c.charCodeAt(0)), 0, 0, 2, 0, 1, 2, 3, 4, 5, 6, 7, 8]);
const WEBM = new Uint8Array([0x1a, 0x45, 0xdf, 0xa3, 0x9f, 0x42, 0x86, 0x81, 0x01, 0x42, 0x82, 0x84, ...[...'webm'].map((c) => c.charCodeAt(0)), ...new Array(24).fill(0)]);
const WEBP = new Uint8Array([...[...'RIFF'].map((c) => c.charCodeAt(0)), 30, 0, 0, 0, ...[...'WEBPVP8 '].map((c) => c.charCodeAt(0)), 1, 2, 3]);
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]);
const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 16]);

function shop(t: { after(f: () => unknown): void }, o: ConstructorParameters<typeof Feed>[1] = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'ink-feed-'));
  let now = 1_700_000_000_000;
  const clock = { now: () => now, wait: (ms: number) => { now += ms; } }, feed = new Feed(dir, { now: clock.now, ...o });
  t.after(async () => { await feed.flush(); rmSync(dir, { recursive: true, force: true }); });
  return { dir, clock, feed };
}
const post = (o: Record<string, unknown> = {}) => pack({ title: 'A swallow', author: 'Lemon', w: 640, h: 360, duration: 2.5, sound: false, video: MP4, poster: WEBP, ...o });
/** posts `mb` megabytes of nothing, a megabyte at a time, and gives back the status it got, if it got one */
function send(url: string, headers: Record<string, string>, mb: number): Promise<number | null> {
  return new Promise((ok) => {
    const r = request(url, { method: 'POST', headers, agent: false }, (res) => { res.resume(); ok(res.statusCode ?? null); });
    r.on('error', () => ok(null));
    let n = 0;
    const more = () => {
      while (n < mb) {
        n++;
        if (!r.write(new Uint8Array(1024 * 1024))) { r.once('drain', more); return; }
      }
      r.end();
    };
    more();
  });
}
async function fails(p: Promise<unknown> | (() => unknown), status: number) {
  try {
    await (typeof p === 'function' ? p() : p);
  } catch (e) {
    assert.ok(e instanceof FeedError, String(e));
    assert.equal(e.status, status, e.message);
    return;
  }
  assert.fail(`expected ${status}`);
}

test('files are told apart by their first bytes, not by what they claim to be', () => {
  assert.equal(videoKind(MP4), 'mp4');
  assert.equal(videoKind(WEBM), 'webm');
  assert.equal(videoKind(WEBP), null);
  assert.equal(videoKind(new TextEncoder().encode('<html><script>alert(1)</script></html>')), null);
  assert.equal(posterKind(WEBP), 'webp');
  assert.equal(posterKind(PNG), 'png');
  assert.equal(posterKind(JPEG), 'jpeg');
  assert.equal(posterKind(MP4), null);
});

test('titles and names lose control characters and are cut to length', () => {
  assert.equal(clean('  a\u0000b\nc\u202e d\t ', 80), 'a b c d');
  assert.equal(clean('x'.repeat(200), LIMITS.title).length, LIMITS.title);
  assert.equal(clean('🐦'.repeat(50), 40), '🐦'.repeat(40));
  assert.equal(clean(42, 10), '');
});

test('a post is checked, written, listed and served', async (t) => {
  const { feed, dir } = shop(t);
  await feed.load();
  const { id, key } = await feed.create(post({ title: ' Hill\u0007 at dusk ', author: 'Lemon\n' }), '1.2.3.4');
  assert.match(id, /^[a-z0-9]{10}$/);
  assert.ok(key.length >= 20);
  const [p] = feed.list('new', null).posts;
  assert.deepEqual({ id: p.id, title: p.title, author: p.author, up: p.up, mine: p.mine }, { id, title: 'Hill at dusk', author: 'Lemon', up: 0, mine: 0 });
  const meta = JSON.parse(readFileSync(join(dir, id, 'meta.json'), 'utf8'));
  assert.notEqual(meta.key, key, 'only a hash of the key is kept');
  assert.equal(feed.file(id, 'video')!.type, 'video/mp4');
  assert.equal(feed.file(id, 'poster')!.type, 'image/webp');
  assert.ok(!readdirSync(dir).some((f) => f.endsWith('.new')));
  // and it's all still there after a restart
  const again = new Feed(dir);
  await again.load();
  assert.equal(again.get(id)?.title, 'Hill at dusk');
});

test('anything that isn\'t a short video and a picture is refused', async (t) => {
  const { feed } = shop(t);
  await feed.load();
  await fails(feed.create(post({ video: new TextEncoder().encode('<!doctype html><p>hi</p>') }), '1.1.1.1'), 415);
  await fails(feed.create(post({ poster: MP4 }), '1.1.1.1'), 415);
  await fails(feed.create(post({ video: 'not bytes' }), '1.1.1.1'), 400);
  await fails(feed.create(post({ duration: 99 }), '1.1.1.1'), 400);
  await fails(feed.create(post({ w: 99999 }), '1.1.1.1'), 400);
  await fails(feed.create(new Uint8Array([1, 2]), '1.1.1.1'), 400);
  await fails(feed.create(new Uint8Array([255, 255, 255, 255, 0, 0]), '1.1.1.1'), 400);
  const big = new Uint8Array(LIMITS.poster + 1);
  big.set(PNG);
  await fails(feed.create(post({ poster: big }), '1.1.1.1'), 413);
  await fails(() => feed.admit('1.1.1.1', LIMITS.video + LIMITS.poster + LIMITS.head + 1), 413);
  assert.equal(feed.count, 0);
});

test('drawings and comics are posted as pictures, a page each', async (t) => {
  const { feed, dir } = shop(t);
  await feed.load();
  const pics = (o: Record<string, unknown>) => pack({ title: 'Lake', author: 'Lemon', w: 1500, h: 2250, ...o });
  const one = await feed.create(pics({ kind: 'drawing', pages: [WEBP] }), '1.2.3.4');
  const many = await feed.create(pics({ kind: 'comic', pages: [WEBP, WEBP, WEBP] }), '1.2.3.5');
  const d = feed.get(one.id)!, c = feed.get(many.id)!;
  assert.deepEqual([d.kind, d.pages, d.duration, d.sound], ['drawing', 1, 0, false]);
  assert.deepEqual([c.kind, c.pages], ['comic', 3]);
  assert.deepEqual(readdirSync(join(dir, many.id)).filter((f) => f.startsWith('page')).sort(), ['page1.webp', 'page2.webp', 'page3.webp']);
  assert.equal(feed.file(many.id, 'page', 3)!.type, 'image/webp');
  assert.equal(feed.file(many.id, 'page', 4), null, 'no page past the last');
  assert.equal(feed.file(many.id, 'page', 0), null);
  assert.equal(feed.file(many.id, 'video'), null, 'a comic has no video');
  assert.match(feed.file(many.id, 'poster')!.path, /page1\.webp$/, 'its cover is its first page');
  assert.equal(feed.file(one.id, 'page', 1)!.type, 'image/webp');
  // posts from before there were kinds are films
  const film = await feed.create(post(), '1.2.3.6');
  assert.deepEqual([feed.get(film.id)!.kind, feed.get(film.id)!.pages], ['film', 0]);
  assert.equal(feed.file(film.id, 'page', 1), null);
});

test('pictures that aren\'t pictures, too many pages or too big a page are refused', async (t) => {
  const { feed } = shop(t);
  await feed.load();
  const pics = (o: Record<string, unknown>) => pack({ title: 'Lake', author: 'Lemon', w: 1500, h: 2250, kind: 'comic', ...o });
  await fails(feed.create(pics({ pages: [] }), '1.1.1.1'), 400);
  await fails(feed.create(pics({ kind: 'drawing', pages: [WEBP, WEBP] }), '1.1.1.1'), 400);
  await fails(feed.create(pics({ pages: new Array(LIMITS.pages + 1).fill(WEBP) }), '1.1.1.1'), 400);
  await fails(feed.create(pics({ pages: [WEBP, MP4] }), '1.1.1.1'), 415);
  await fails(feed.create(pics({ pages: [WEBP, PNG] }), '1.1.1.1'), 415);
  await fails(feed.create(pics({ pages: [WEBP, 'not bytes'] }), '1.1.1.1'), 400);
  const big = new Uint8Array(LIMITS.picture + 1);
  big.set(WEBP);
  await fails(feed.create(pics({ pages: [big] }), '1.1.1.1'), 413);
  const most = new Uint8Array(LIMITS.picture - 10);
  most.set(WEBP);
  await fails(feed.create(pics({ pages: [most, most, most, most] }), '1.1.1.1'), 413);
  assert.equal(feed.count, 0);
});

test('one vote per browser, changeable, and the feed shows each browser its own', async (t) => {
  const { feed } = shop(t);
  await feed.load();
  const { id } = await feed.create(post(), '1.1.1.1');
  assert.deepEqual(feed.vote(id, 'aaaaaaaa1', 1, '2.2.2.2'), { up: 1, down: 0, mine: 1 });
  assert.deepEqual(feed.vote(id, 'aaaaaaaa1', 1, '2.2.2.2'), { up: 1, down: 0, mine: 1 });
  assert.deepEqual(feed.vote(id, 'bbbbbbbb2', -1, '2.2.2.2'), { up: 1, down: 1, mine: -1 });
  assert.deepEqual(feed.vote(id, 'aaaaaaaa1', -1, '2.2.2.2'), { up: 0, down: 2, mine: -1 });
  assert.deepEqual(feed.vote(id, 'aaaaaaaa1', 0, '2.2.2.2'), { up: 0, down: 1, mine: 0 });
  assert.equal(feed.get(id, 'bbbbbbbb2')!.mine, -1);
  assert.equal(feed.get(id, 'cccccccc3')!.mine, 0);
  assert.throws(() => feed.vote(id, 'x', 1, '2.2.2.2'), FeedError);
  assert.throws(() => feed.vote(id, 'aaaaaaaa1', 5, '2.2.2.2'), FeedError);
  assert.throws(() => feed.vote('nope000000', 'aaaaaaaa1', 1, '2.2.2.2'), FeedError);
  // votes are written down, a little later
  await feed.flush();
  const again = new Feed(feed.dir);
  await again.load();
  assert.deepEqual([again.get(id)!.up, again.get(id)!.down], [0, 1]);
});

test('pages come newest first or best liked first, and follow on without repeats', async (t) => {
  const { feed, clock } = shop(t);
  await feed.load();
  const ids: string[] = [];
  for (let i = 0; i < 7; i++) {
    ids.push((await feed.create(post({ title: `n${i}` }), `9.9.9.${i}`)).id);
    clock.wait(1000);
  }
  feed.vote(ids[2], 'aaaaaaaa1', 1, '3.3.3.3');
  feed.vote(ids[2], 'bbbbbbbb1', 1, '3.3.3.3');
  feed.vote(ids[5], 'aaaaaaaa1', 1, '3.3.3.3');
  feed.vote(ids[6], 'aaaaaaaa1', -1, '3.3.3.3');
  const walk = (sort: 'new' | 'top') => {
    const seen: string[] = [];
    let c: string | null = null;
    do {
      const page = feed.list(sort, c, '', 3);
      seen.push(...page.posts.map((p) => p.title));
      c = page.next;
    } while (c);
    return seen;
  };
  assert.deepEqual(walk('new'), ['n6', 'n5', 'n4', 'n3', 'n2', 'n1', 'n0']);
  assert.deepEqual(walk('top'), ['n2', 'n5', 'n4', 'n3', 'n1', 'n0', 'n6']);
  assert.deepEqual(feed.list('new', 'rubbish', '', 3).posts.length, 3);
});

test('three different people reporting a post take it out of the feed', async (t) => {
  const { feed } = shop(t);
  await feed.load();
  const { id } = await feed.create(post(), '1.1.1.1');
  assert.deepEqual(feed.report(id, 'aaaaaaaa1', 'rude', '5.5.5.1'), { hidden: false });
  // the same browser again, or another browser from the same address, doesn't count twice
  assert.deepEqual(feed.report(id, 'aaaaaaaa1', 'rude', '5.5.5.9'), { hidden: false });
  assert.deepEqual(feed.report(id, 'aaaaaaaa2', 'rude', '5.5.5.1'), { hidden: false });
  assert.deepEqual(feed.report(id, 'aaaaaaaa3', 'spam', '5.5.5.2'), { hidden: false });
  assert.deepEqual(feed.report(id, 'aaaaaaaa4', '', '5.5.5.3'), { hidden: true });
  assert.equal(feed.list('new', null).posts.length, 0);
  assert.equal(feed.get(id), null);
  assert.equal(feed.file(id, 'video'), null);
  await feed.flush();
  const again = new Feed(feed.dir);
  await again.load();
  assert.equal(again.get(id), null, 'stays hidden after a restart');
});

test('posting, voting and reporting are limited per address', async (t) => {
  const { feed, clock } = shop(t);
  await feed.load();
  const [n, ms] = RATES.post;
  for (let i = 0; i < n; i++) await feed.create(post(), '7.7.7.7');
  await fails(feed.create(post(), '7.7.7.7'), 429);
  await fails(() => feed.admit('7.7.7.7', 1000), 429);
  await feed.create(post(), '7.7.7.8'); // someone else is fine
  clock.wait(ms + 1);
  feed.admit('7.7.7.7', 1000);
  await feed.create(post(), '7.7.7.7');
  const { id } = await feed.create(post(), '1.1.1.1');
  for (let i = 0; i < RATES.vote[0]; i++) feed.vote(id, 'aaaaaaaa1', i % 2 ? 1 : -1, '6.6.6.6');
  assert.throws(() => feed.vote(id, 'aaaaaaaa1', 1, '6.6.6.6'), (e: FeedError) => e.status === 429);
  // one upload at a time from an address
  const done = feed.receiving('8.8.8.8');
  await fails(() => feed.admit('8.8.8.8', 1000), 429);
  feed.admit('8.8.8.9', 1000);
  done();
  feed.admit('8.8.8.8', 1000);
  const l = new Limiter(2, 1000, clock.now);
  assert.ok(l.hit('a') && l.hit('a') && !l.hit('a') && l.hit('b'));
  clock.wait(1001);
  assert.ok(l.ok('a'));
});

test('the whole showcase has a size cap', async (t) => {
  const { feed } = shop(t, { maxBytes: MP4.length + WEBP.length + 10 });
  await feed.load();
  await feed.create(post(), '1.1.1.1');
  await fails(feed.create(post(), '1.1.1.2'), 507);
  await fails(() => feed.admit('1.1.1.3', 1000), 507);
});

test('only the key it was posted with, or the admin token, takes a post down', async (t) => {
  const { feed, dir } = shop(t, { admin: 'sesame-sesame' });
  await feed.load();
  const a = await feed.create(post(), '1.1.1.1'), b = await feed.create(post(), '1.1.1.1');
  const used = feed.used;
  await fails(feed.remove(a.id, 'wrong'), 403);
  await fails(feed.remove(a.id, b.key), 403);
  await fails(feed.remove(a.id, '', 'sesame'), 403);
  await feed.remove(a.id, a.key);
  assert.ok(!existsSync(join(dir, a.id)));
  assert.ok(feed.used < used);
  await fails(feed.remove(a.id, a.key), 404);
  await feed.remove(b.id, '', 'sesame-sesame');
  assert.equal(feed.count, 0);
  // with no admin token set, nothing works as one
  const { feed: open } = shop(t);
  await open.load();
  const c = await open.create(post(), '1.1.1.1');
  await fails(open.remove(c.id, '', ''), 403);
});

test('over HTTP: CORS, ranges for Safari, and a body that is too big is cut off', async (t) => {
  const { feed } = shop(t);
  await feed.load();
  const video = new Uint8Array(5000);
  video.set(MP4);
  for (let i = MP4.length; i < video.length; i++) video[i] = i & 255;
  const { id, key } = await feed.create(post({ video }), '1.1.1.1');
  const server: Server = createServer((req, res) => {
    const u = new URL(req.url ?? '/', 'http://x');
    void serveFeed(feed, req, res, u.pathname, u.searchParams).then((ok) => { if (!ok) res.writeHead(404).end(); });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const at = `http://127.0.0.1:${(server.address() as { port: number }).port}/api/feed`;

  const pre = await fetch(at, { method: 'OPTIONS' });
  assert.equal(pre.status, 204);
  assert.equal(pre.headers.get('access-control-allow-origin'), '*');
  assert.match(pre.headers.get('access-control-allow-headers')!, /x-key/);

  const list = await fetch(`${at}?sort=top&client=aaaaaaaa1`);
  assert.equal(list.headers.get('access-control-allow-origin'), '*');
  assert.equal(((await list.json()) as { posts: unknown[] }).posts.length, 1);

  const whole = await fetch(`${at}/${id}/video`);
  assert.equal(whole.headers.get('content-type'), 'video/mp4');
  assert.equal(whole.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(whole.headers.get('accept-ranges'), 'bytes');
  assert.equal((await whole.arrayBuffer()).byteLength, 5000);
  const part = await fetch(`${at}/${id}/video`, { headers: { range: 'bytes=100-199' } });
  assert.equal(part.status, 206);
  assert.equal(part.headers.get('content-range'), 'bytes 100-199/5000');
  assert.deepEqual([...new Uint8Array(await part.arrayBuffer())].slice(0, 3), [100, 101, 102]);
  const tail = await fetch(`${at}/${id}/video`, { headers: { range: 'bytes=-10' } });
  assert.equal(tail.headers.get('content-range'), 'bytes 4990-4999/5000');
  await tail.arrayBuffer();
  const open = await fetch(`${at}/${id}/video`, { headers: { range: 'bytes=0-' } });
  assert.equal(open.headers.get('content-range'), 'bytes 0-4999/5000');
  await open.arrayBuffer();
  const past = await fetch(`${at}/${id}/video`, { headers: { range: 'bytes=9000-' } });
  assert.equal(past.status, 416);
  const poster = await fetch(`${at}/${id}/poster`);
  assert.equal(poster.headers.get('content-type'), 'image/webp');
  await poster.arrayBuffer();

  const vote = await fetch(`${at}/${id}/vote`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ client: 'aaaaaaaa1', v: 1 }) });
  assert.deepEqual(await vote.json(), { up: 1, down: 0, mine: 1 });

  const made = await fetch(at, { method: 'POST', headers: { 'content-type': 'application/octet-stream' }, body: post() });
  assert.equal(made.status, 201);
  const { id: id2 } = (await made.json()) as { id: string };
  assert.equal(feed.count, 2);

  // too big by its own say-so: refused before it's read; too big without saying so: cut off on the way in
  assert.equal(await send(`${at}`, { 'content-length': String(40 * 1024 * 1024) }, 1), 413);
  // (an answer sent while the upload is still coming can lose the race with the cut, so either will do)
  assert.ok([413, null].includes(await send(`${at}`, {}, 40)));
  assert.equal(feed.count, 2);
  assert.equal((await fetch(at, { method: 'POST', body: post() })).status, 201, 'and the server is still taking posts');

  const no = await fetch(`${at}/${id}`, { method: 'DELETE', headers: { 'x-key': 'nope' } });
  assert.equal(no.status, 403);
  const yes = await fetch(`${at}/${id}`, { method: 'DELETE', headers: { 'x-key': key } });
  assert.equal(yes.status, 200);
  assert.equal((await fetch(`${at}/${id}/video`)).status, 404);
  assert.equal((await fetch(`${at}/${id2}`)).status, 200);
  assert.equal(feed.count, 2);
});
