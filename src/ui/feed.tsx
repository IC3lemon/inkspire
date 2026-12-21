// The showcase: films, drawings and comics people have posted, laid one under another on the desk. A
// film plays, without sound, only while it's in view; a comic's pages are turned sideways. A like or a dislike from each browser; no accounts, so whoever posted
// something keeps the key to take it down in this browser.
import { effect, signal } from '@preact/signals';
import { useEffect, useRef, useState } from 'preact/hooks';
import { muted } from '../commands.ts';
import { docLength, kindOf, uid } from '../core/doc.ts';
import { pack } from '../core/pack.ts';
import { clip, picture } from '../io/export.ts';
import { invalidate } from '../studio.ts';
import { doc, frame, panel, prefs, range, say, setPref } from '../state.ts';
import { Btn, cx, Glyph, Seg } from './bits.tsx';
import './feed.css';

// ── the server

/** where the inkspire server is: this site, or the one the build was pointed at */
const HOME = ((import.meta.env.VITE_SERVER as string | undefined) ?? '').replace(/\/$/, '');
const api = (path: string): string => new URL(HOME ? `${HOME}/api/${path}` : `api/${path}`, location.href).href;
/** is there a server to hold the showcase? null = don't know yet */
const reach = signal<boolean | null>(null);
async function look(): Promise<boolean> {
  try {
    const r = await fetch(api('hello'), { signal: AbortSignal.timeout(4000) });
    reach.value = r.ok && ((await r.json()) as { app?: string }).app === 'inkspire';
  } catch {
    reach.value = false;
  }
  return reach.peek()!;
}

interface Shown {
  id: string; title: string; author: string; created: number; w: number; h: number; duration: number; sound: boolean; up: number; down: number; mine: 1 | -1 | 0;
  /** from a server older than drawings and comics, neither is there */
  kind?: 'film' | 'drawing' | 'comic'; pages?: number;
}
type Sort = 'new' | 'top';

const stored = <T,>(key: string, start: T): T => {
  try { const s = localStorage.getItem(`ink.feed.${key}`); return s === null ? start : (JSON.parse(s) as T); } catch { return start; }
};
const store = (key: string, v: unknown) => { try { localStorage.setItem(`ink.feed.${key}`, JSON.stringify(v)); } catch { /* full or blocked */ } };
/** this browser, for votes: the same every visit */
const me = ((): string => {
  const c = stored<string>('client', '');
  if (/^[a-z0-9]{8,40}$/.test(c)) return c;
  const n = uid(16);
  store('client', n);
  return n;
})();
/** keys to the posts made from this browser */
const keys = signal(stored<Record<string, string>>('keys', {}));
/** posts reported from here, which this browser won't show again */
const reported = signal(new Set(stored<string[]>('reported', [])));

async function call<T>(path: string, init?: RequestInit): Promise<T> {
  let r: Response;
  try {
    r = await fetch(api(path), { ...init, signal: AbortSignal.timeout(15_000) });
  } catch {
    throw new Error("Couldn't reach the showcase. Check the connection and try again.");
  }
  const body = (await r.json().catch(() => ({}))) as T & { error?: string };
  if (!r.ok) throw new Error(body.error ?? `The showcase said no (${r.status})`);
  return body;
}
const send = <T,>(path: string, o: unknown) => call<T>(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(o) });

const postLink = (id: string): string => {
  const u = new URL(location.href);
  u.search = '';
  u.hash = '';
  u.searchParams.set('post', id);
  return u.href;
};
const copyLink = (id: string) => void (navigator.clipboard?.writeText(postLink(id)) ?? Promise.reject(new Error('no clipboard'))).then(() => say('Link copied'), () => say(postLink(id), 6000));

const ago = (t: number): string => {
  const m = (Date.now() - t) / 60000, f = new Intl.RelativeTimeFormat(undefined, { numeric: 'auto' });
  if (m < 1) return 'just now';
  if (m < 60) return f.format(-Math.round(m), 'minute');
  if (m < 1440) return f.format(-Math.round(m / 60), 'hour');
  if (m < 43200) return f.format(-Math.round(m / 1440), 'day');
  return new Date(t).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: m > 525600 ? 'numeric' : undefined });
};

// ── posting, from the export slip

const LONGEST = 20;
const SIDE = 720;
/** a drawing's or comic page's longest side, as posted: room to look closely, small enough to send */
const PICTURE_SIDE = 1600;
const PAGES = 24;
const MB = 1024 * 1024;

/** a drawing, or a comic's pages, as pictures to post. Null if it was stopped */
async function pictures(alive: () => boolean, progress: (done: number) => void): Promise<{ w: number; h: number; pages: Uint8Array<ArrayBuffer>[] } | null> {
  const d = doc.peek(), comic = kindOf(d) === 'comic', n = comic ? Math.min(docLength(d), PAGES) : 1, first = comic ? 0 : frame.peek();
  const scale = Math.min(1, PICTURE_SIDE / Math.max(d.w, d.h)), pages: Uint8Array<ArrayBuffer>[] = [];
  // Safari makes PNGs when asked for WebP, which can be big: there, every page goes as JPEG
  const probe = new OffscreenCanvas(1, 1);
  probe.getContext('2d');
  const type = (await probe.convertToBlob({ type: 'image/webp' })).type === 'image/webp' ? 'image/webp' : 'image/jpeg';
  try {
    for (let i = 0; i < n; i++) {
      if (!alive()) return null;
      const c = picture(d, first + i, scale, true);
      let b = await c.convertToBlob({ type, quality: type === 'image/webp' ? 0.88 : 0.9 });
      if (b.size > 3.8 * MB) b = await c.convertToBlob({ type, quality: 0.72 });
      pages.push(new Uint8Array(await b.arrayBuffer()));
      progress((i + 1) / n);
      await new Promise((r) => setTimeout(r));
    }
  } finally {
    invalidate();
  }
  return { w: Math.round(d.w * scale), h: Math.round(d.h * scale), pages };
}
type Posting =
  | { stage: 'drawing' | 'sending'; done: number; cancel: () => void }
  | { stage: 'done'; id: string }
  | { stage: 'failed'; why: string };
export const posting = signal<Posting | null>(null);
// what was said about the last post is about that piece: opening another one clears it
let postedFrom = doc.peek().id;
effect(() => {
  const id = doc.value.id;
  if (id === postedFrom) return;
  postedFrom = id;
  const p = posting.peek();
  if (p && (p.stage === 'done' || p.stage === 'failed')) posting.value = null;
});

let runs = 0;
/** draws the film out as a short video and sends it to the showcase */
async function postFilm(title: string, author: string, picked: boolean): Promise<void> {
  if (posting.peek()?.stage === 'drawing' || posting.peek()?.stage === 'sending') return;
  // a stopped post lets go of the slip at once and winds down on its own; only the latest one speaks
  const run = ++runs, mine = () => run === runs, set = (v: Posting | null) => { if (mine()) posting.value = v; };
  let live = true, xhr: XMLHttpRequest | null = null;
  const cancel = () => { live = false; xhr?.abort(); set(null); runs++; };
  set({ stage: 'drawing', done: 0, cancel });
  try {
    const k = kindOf(doc.peek()), progress = (done: number) => set({ stage: 'drawing', done, cancel });
    let body: Uint8Array<ArrayBuffer>;
    if (k === 'film') {
      const c = await clip({ seconds: LONGEST, side: SIDE, picked, alive: () => live, progress });
      if (!c || !live) return;
      if (c.video.size > 15 * MB) throw new Error(`That came out at ${Math.round(c.video.size / MB)} MB, more than the 15 a post can be. Try fewer frames.`);
      body = pack({
        title, author, w: c.w, h: c.h, duration: c.duration, sound: c.sound,
        video: new Uint8Array(await c.video.arrayBuffer()), poster: new Uint8Array(await c.poster.arrayBuffer()),
      });
    } else {
      const p = await pictures(() => live, progress);
      if (!p || !live) return;
      const size = p.pages.reduce((n, b) => n + b.length, 0);
      if (size > 15 * MB) throw new Error(`That came out at ${Math.round(size / MB)} MB, more than the 15 a post can be. Try fewer pages.`);
      body = pack({ kind: k, title, author, w: p.w, h: p.h, pages: p.pages });
    }
    if (!live) return;
    set({ stage: 'sending', done: 0, cancel });
    const made = await new Promise<{ id: string; key: string } | null>((ok, no) => {
      const x = (xhr = new XMLHttpRequest());
      x.open('POST', api('feed'));
      x.setRequestHeader('content-type', 'application/octet-stream');
      x.upload.onprogress = (e) => { if (e.lengthComputable && live) set({ stage: 'sending', done: e.loaded / e.total, cancel }); };
      x.onload = () => {
        const r = (() => { try { return JSON.parse(x.responseText) as { id?: string; key?: string; error?: string }; } catch { return {}; } })();
        x.status === 201 && r.id && r.key ? ok({ id: r.id, key: r.key }) : no(new Error(r.error ?? `The showcase said no (${x.status})`));
      };
      x.onerror = () => no(new Error("Couldn't reach the showcase. Check the connection and try again."));
      x.onabort = () => ok(null);
      x.send(body);
    });
    if (!made) return;
    // kept even if it was stopped at the last moment: it's up, and only this key takes it down
    keys.value = { ...keys.peek(), [made.id]: made.key };
    store('keys', keys.peek());
    if (!mine()) return;
    set({ stage: 'done', id: made.id });
    if (panel.peek() !== 'export') say('Posted. It’s in the showcase now.', 4000);
  } catch (e) {
    if (!mine() || !live) return;
    const why = e instanceof Error ? e.message : 'That didn’t post.';
    set({ stage: 'failed', why });
    if (panel.peek() !== 'export') say(why, 6000);
  }
}

/** the showcase, open at one post */
function openPost(id: string): void {
  linked.value = id;
  panel.value = 'showcase';
}

/** what Export → Post to the showcase shows */
export function PostForm({ picked, back }: { picked: boolean; back: () => void }) {
  const d = doc.value, r = range.value, p = posting.value, o = reach.value;
  const [title, setTitle] = useState(d.name), [name, setName] = useState(prefs.value.name);
  useEffect(() => { if (!reach.peek()) void look(); }, []);
  const n = picked && r ? r.to - r.from + 1 : docLength(d), secs = n / d.fps, cut = secs > LONGEST + 0.01, k = kindOf(d);
  const scale = Math.min(1, (k === 'film' ? SIDE : PICTURE_SIDE) / Math.max(d.w, d.h)), even = (v: number) => Math.max(2, Math.round((v * scale) / 2) * 2);
  const about = k === 'film'
    ? `${even(d.w)} × ${even(d.h)}, ${Math.min(secs, LONGEST).toFixed(1)} s${cut ? `, the first ${LONGEST}` : ''}${picked && r ? ', the picked frames' : ''}`
    : k === 'comic' ? `${Math.round(d.w * scale)} × ${Math.round(d.h * scale)}, ${Math.min(n, PAGES)} ${n === 1 ? 'page' : 'pages'}${n > PAGES ? `, the first ${PAGES}` : ''}`
    : `${Math.round(d.w * scale)} × ${Math.round(d.h * scale)}${n > 1 ? `, page ${frame.value + 1}` : ''}`;
  const go = () => {
    const a = name.trim();
    if (a !== prefs.peek().name) setPref({ name: a.slice(0, 30) });
    void postFilm(title.trim() || d.name, a, picked);
  };
  const enter = (e: KeyboardEvent) => { if (e.key === 'Enter') go(); };
  if (p?.stage === 'drawing' || p?.stage === 'sending') {
    return <div class="posting">
      <h2>Posting…</h2>
      <p class="fine">{p.stage === 'drawing' ? 'Drawing it out' : 'Sending it'}</p>
      <div class="pencilbar" role="progressbar" aria-valuenow={Math.round(p.done * 100)} aria-valuemin={0} aria-valuemax={100} style={{ '--done': `${(p.done * 100).toFixed(1)}%` }}><i /></div>
      <footer><button type="button" class="link" onClick={p.cancel}>Stop</button></footer>
    </div>;
  }
  if (p?.stage === 'done') {
    return <div class="posting">
      <h2>Posted</h2>
      <p>It’s in the showcase now, for anyone to see.</p>
      <div class="menu">
        <button type="button" class="btn word on" onClick={() => { posting.value = null; openPost(p.id); }}>See it</button>
        <button type="button" class="btn word" onClick={() => copyLink(p.id)}>Copy link</button>
      </div>
      <footer><button type="button" class="link" onClick={() => { posting.value = null; back(); }}>Done</button></footer>
    </div>;
  }
  return <div class="posting">
    <h2>Post to the showcase</h2>
    {o === false ? <>
      <p>The showcase lives on the inkspire server, and this copy is running without one.</p>
      <div class="menu"><button type="button" class="btn word" onClick={() => void look()}>Check again</button></div>
    </> : <>
      <label class="slider pick"><span>Title</span><input class="text" type="text" value={title} maxLength={80} spellcheck={false} autocomplete="off" aria-label="Title" onInput={(e) => setTitle(e.currentTarget.value)} onKeyDown={enter} /></label>
      <label class="slider pick"><span>Your name</span><input class="text" type="text" value={name} maxLength={30} spellcheck={false} autocomplete="nickname" aria-label="Your name" placeholder="Someone" onInput={(e) => setName(e.currentTarget.value)} onKeyDown={enter} /></label>
      <p class="fine">{about}</p>
      {p?.stage === 'failed' && <p class="said">{p.why}</p>}
      <p class="fine">It will be public: anyone can {k === 'film' ? 'watch' : 'see'} it, like it or not. You can take it down from the showcase.</p>
      <button type="button" class="big" disabled={o !== true} onClick={go}>{o === null ? 'Finding the showcase…' : 'Post'}</button>
    </>}
    <footer><button type="button" class="link" onClick={() => { if (p?.stage === 'failed') posting.value = null; back(); }}>Back to export</button></footer>
  </div>;
}

// ── the feed

/** a post asked for by a link, shown first */
const linked = signal<string | null>(null);
{
  const asked = new URL(location.href).searchParams.get('post');
  if (asked && /^[a-z0-9]{10}$/.test(asked)) linked.value = asked;
}
let linkSeen = false;
/** sound for posts that have it, once asked for */
const loud = signal(false);

/** a film plays only while most of it is in view, and its cover is fetched only once it's near; watched
 * from the feed's own scrolling page, so "near" can reach past the bottom of the window */
const watchers = new WeakMap<Element, IntersectionObserver[]>();
function watch(v: HTMLVideoElement): () => void {
  const root = v.closest('.feed');
  if (!root || typeof IntersectionObserver === 'undefined') {
    v.poster = v.dataset.poster!;
    v.src = v.dataset.src!;
    return () => {};
  }
  let w = watchers.get(root);
  if (!w) {
    w = [
      new IntersectionObserver((es) => {
        for (const e of es) {
          const t = e.target as HTMLVideoElement;
          if (e.isIntersecting && !t.poster && t.dataset.poster) t.poster = t.dataset.poster;
        }
      }, { root, rootMargin: '0px 0px 150% 0px' }),
      new IntersectionObserver((es) => {
        for (const e of es) {
          const t = e.target as HTMLVideoElement;
          if (e.intersectionRatio >= 0.55) {
            if (!t.src && t.dataset.src) t.src = t.dataset.src;
            if (t.dataset.held !== '1') void t.play().catch(() => {});
          } else if (!t.paused) t.pause();
        }
      }, { root, threshold: [0, 0.55] }),
    ];
    watchers.set(root, w);
  }
  for (const o of w) o.observe(v);
  return () => { for (const o of w) o.unobserve(v); };
}

/** a drawing, or a comic's pages side by side, turned with a swipe, the arrows or the dots */
function Pages({ p }: { p: Shown }) {
  const n = Math.max(1, p.pages ?? 1), [at, setAt] = useState(0), strip = useRef<HTMLDivElement>(null);
  const turn = (i: number) => {
    const el = strip.current;
    if (el) el.scrollTo({ left: Math.max(0, Math.min(n - 1, i)) * el.clientWidth, behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
  };
  return <>
    <div ref={strip} class="pagestrip" tabIndex={n > 1 ? 0 : undefined} aria-label={n > 1 ? `${p.title}, ${n} pages` : undefined}
      onScroll={(e) => { const el = e.currentTarget; setAt(Math.round(el.scrollLeft / Math.max(1, el.clientWidth))); }}
      onKeyDown={(e) => { if (e.key === 'ArrowRight') { e.preventDefault(); turn(at + 1); } else if (e.key === 'ArrowLeft') { e.preventDefault(); turn(at - 1); } }}>
      {Array.from({ length: n }, (_, i) => (
        <img key={i} src={api(`feed/${p.id}/page/${i + 1}`)} alt={n > 1 ? `${p.title}, page ${i + 1}` : p.title} loading="lazy" decoding="async" draggable={false} />
      ))}
    </div>
    {n > 1 && <>
      {at > 0 && <button type="button" class="turn back" aria-label="Page before" onClick={() => turn(at - 1)}>‹</button>}
      {at < n - 1 && <button type="button" class="turn on" aria-label="Next page" onClick={() => turn(at + 1)}>›</button>}
      <span class="pageno" aria-hidden="true">{at + 1} / {n}</span>
      <span class="dots" role="group" aria-label="Pages">
        {Array.from({ length: n }, (_, i) => <button type="button" key={i} class={cx(i === at && 'on')} aria-label={`Page ${i + 1}`} aria-current={i === at} onClick={() => turn(i)} />)}
      </span>
    </>}
  </>;
}

function Post({ p: start, gone }: { p: Shown; gone: (id: string) => void }) {
  const [p, setP] = useState(start), [ask, setAsk] = useState<'report' | 'remove' | null>(null), [leaving, setLeaving] = useState(false);
  const [paused, setPaused] = useState(false), still = !!p.kind && p.kind !== 'film';
  const video = useRef<HTMLVideoElement>(null), ownKey = keys.value[p.id];
  useEffect(() => {
    const v = video.current;
    if (!v) return;
    const stop = watch(v);
    return () => { stop(); v.pause(); v.removeAttribute('src'); v.load(); };
  }, []);
  const leave = (said: string) => { setLeaving(true); say(said); setTimeout(() => gone(p.id), 420); };
  const vote = (v: 1 | -1) => {
    const next = p.mine === v ? 0 : v, was = p;
    // shown straight away, put right when the server answers
    setP({ ...p, mine: next, up: p.up - (p.mine === 1 ? 1 : 0) + (next === 1 ? 1 : 0), down: p.down - (p.mine === -1 ? 1 : 0) + (next === -1 ? 1 : 0) });
    send<{ up: number; down: number; mine: 1 | -1 | 0 }>(`feed/${p.id}/vote`, { client: me, v: next }).then((r) => setP((q) => ({ ...q, ...r })), (e: unknown) => {
      setP(was);
      say(e instanceof Error ? e.message : 'That vote didn’t go through');
    });
  };
  const report = (why: string) => {
    send(`feed/${p.id}/report`, { client: me, why }).then(() => {
      reported.value = new Set([...reported.peek(), p.id]);
      store('reported', [...reported.peek()].slice(-500));
      leave('Thanks. You won’t see it again.');
    }, (e: unknown) => say(e instanceof Error ? e.message : 'That report didn’t go through'));
  };
  const remove = () => {
    call(`feed/${p.id}`, { method: 'DELETE', headers: { 'x-key': ownKey } }).then(() => {
      const k = { ...keys.peek() };
      delete k[p.id];
      keys.value = k;
      store('keys', k);
      leave('Taken down');
    }, (e: unknown) => say(e instanceof Error ? e.message : 'That couldn’t be taken down'));
  };
  const toggle = () => {
    const v = video.current!;
    if (v.paused) { v.dataset.held = ''; setPaused(false); if (!v.src) v.src = v.dataset.src!; void v.play().catch(() => {}); }
    else { v.dataset.held = '1'; setPaused(true); v.pause(); }
  };
  const ratio = p.w / p.h;
  return (
    <li class={cx('post', leaving && 'leaving')}>
      <i class="paper" aria-hidden="true" />
      <div class={cx('film', still && 'still')} style={{ aspectRatio: `${p.w} / ${p.h}`, width: `min(100%, calc(var(--tallest) * ${ratio.toFixed(4)}))` }}>
        {still ? <Pages p={p} /> : <>
          <video ref={video} muted={!(loud.value && p.sound)} loop playsInline preload="none" disablePictureInPicture data-src={api(`feed/${p.id}/video`)} data-poster={api(`feed/${p.id}/poster`)}
            aria-label={p.title} onClick={toggle} />
          {paused && <span class="held" aria-hidden="true">paused</span>}
        </>}
      </div>
      <h2>{p.title}</h2>
      <p class="by">{p.author || 'Someone'}<span> · </span>{p.kind === 'comic' ? `a comic, ${p.pages} ${p.pages === 1 ? 'page' : 'pages'} · ` : p.kind === 'drawing' ? 'a drawing · ' : ''}{ago(p.created)}</p>
      {ask === 'report' ? (
        <footer class="ask">
          <span>Report it as</span>
          <button type="button" class="btn word danger" onClick={() => report('unkind')}>unkind</button>
          <button type="button" class="btn word danger" onClick={() => report('spam')}>spam</button>
          <button type="button" class="btn word danger" onClick={() => report('other')}>something else</button>
          <Btn n="x" tip="Never mind" cls="end" onClick={() => setAsk(null)} />
        </footer>
      ) : ask === 'remove' ? (
        <footer class="ask">
          <span>Take it down for good?</span>
          <button type="button" class="btn word danger" onClick={remove}>Take it down</button>
          <Btn n="x" tip="Keep it up" cls="end" onClick={() => setAsk(null)} />
        </footer>
      ) : (
        <footer>
          <Btn tip={p.mine === 1 ? 'Liked' : 'Like it'} on={p.mine === 1} cls="vote" onClick={() => vote(1)}><Glyph n="up" /><span>{p.up}</span></Btn>
          <Btn tip={p.mine === -1 ? 'Disliked' : 'Not for me'} on={p.mine === -1} cls="vote" onClick={() => vote(-1)}><Glyph n="down" /><span>{p.down}</span></Btn>
          <span class="gap" />
          {p.sound && <Btn tip={loud.value ? 'Quiet' : 'With sound'} on={loud.value} cls="quiet" onClick={() => { loud.value = !loud.peek(); }}>Sound</Btn>}
          <Btn tip="Copy a link to it" cls="quiet" onClick={() => copyLink(p.id)}>Link</Btn>
          {ownKey
            ? <Btn tip="Only you see this" cls="quiet" onClick={() => setAsk('remove')}>Take down</Btn>
            : <Btn tip="Something wrong with it?" cls="quiet" onClick={() => setAsk('report')}>Report</Btn>}
        </footer>
      )}
    </li>
  );
}

/** along the top of the desk; on a phone there's only room for its mark */
export function ShowcaseButton() {
  return <Btn tip="Showcase: films, drawings and comics people have posted" pop="showcase" cls="showcase"><span class="long">Showcase</span><Glyph n="eye" /></Btn>;
}

/** the showcase: a full page over the desk */
export function Showcase() {
  const open = panel.value === 'showcase';
  const [shown, setShown] = useState(open);
  // a link to a post opens the showcase as the app starts
  useEffect(() => {
    if (linkSeen) return;
    linkSeen = true;
    if (linked.peek()) panel.value = 'showcase';
  }, []);
  // fades out rather than vanishing
  useEffect(() => {
    if (open) { setShown(true); return; }
    const t = setTimeout(() => setShown(false), 220);
    return () => clearTimeout(t);
  }, [open]);
  if (!open && !shown) return null;
  return <Feed open={open} />;
}

function Feed({ open }: { open: boolean }) {
  const [sort, setSort] = useState<Sort>('new');
  const [posts, setPosts] = useState<Shown[]>([]), [first, setFirst] = useState<Shown | null>(null);
  const [next, setNext] = useState<string | null>(null), [state, setState] = useState<'loading' | 'ready' | 'more' | 'failed'>('loading');
  const page = useRef<HTMLDivElement>(null), end = useRef<HTMLDivElement>(null), round = useRef(0);
  const o = reach.value;

  // while it's open, the app's own keys stay out of the way, so the page scrolls like a page
  useEffect(() => {
    if (!open) return;
    const before = muted.peek();
    muted.value = true;
    page.current?.focus({ preventScroll: true });
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape' && !(e.target as Element).closest?.('input')) { e.preventDefault(); panel.value = null; } };
    document.addEventListener('keydown', key, true);
    if (reach.peek() !== true) void look();
    return () => {
      muted.value = before;
      document.removeEventListener('keydown', key, true);
      // the address loses the post it was opened at
      const u = new URL(location.href);
      if (u.searchParams.has('post')) { u.searchParams.delete('post'); history.replaceState(history.state, '', u); }
      linked.value = null;
    };
  }, [open]);

  const fetchPage = (s: Sort, cursor: string | null) => {
    const r = round.current;
    setState(cursor ? 'more' : 'loading');
    call<{ posts: Shown[]; next: string | null }>(`feed?sort=${s}&client=${me}${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`).then((got) => {
      if (r !== round.current) return;
      setPosts((had) => {
        const all = cursor ? [...had] : [], ids = new Set(all.map((p) => p.id));
        for (const p of got.posts) if (!ids.has(p.id)) { ids.add(p.id); all.push(p); }
        return all;
      });
      setNext(got.next);
      setState('ready');
    }, () => { if (r === round.current) setState('failed'); });
  };
  useEffect(() => {
    if (o !== true) return;
    round.current++;
    setPosts([]);
    setNext(null);
    page.current?.scrollTo({ top: 0 });
    fetchPage(sort, null);
  }, [sort, o]);
  // the post a link asked for
  useEffect(() => {
    const id = linked.peek();
    if (o !== true || !id) return;
    call<Shown>(`feed/${id}?client=${me}`).then(setFirst, () => say('That post isn’t there any more'));
  }, [o]);
  // more as you near the end
  useEffect(() => {
    const el = end.current;
    if (!el || !next || state !== 'ready') return;
    const watch = new IntersectionObserver((es) => { if (es.some((e) => e.isIntersecting)) { watch.disconnect(); fetchPage(sort, next); } }, { root: page.current, rootMargin: '0px 0px 900px 0px' });
    watch.observe(el);
    return () => watch.disconnect();
  }, [next, state, sort]);

  const gone = (id: string) => {
    setPosts((ps) => ps.filter((p) => p.id !== id));
    if (first?.id === id) setFirst(null);
  };
  const hide = reported.value, list = [...(first ? [first] : []), ...posts.filter((p) => p.id !== first?.id)].filter((p) => !hide.has(p.id));
  return (
    <div ref={page} class={cx('feed', !open && 'going')} role="dialog" aria-label="Showcase" tabIndex={-1}>
      <div class="column">
        <header>
          <h1>Showcase</h1>
          {o && <Seg label="Order" v={sort} set={setSort} opts={[['new', 'New', 'Newest first'], ['top', 'Top', 'Most liked first']]} />}
          <Btn tip="Back to drawing" k="Escape" onClick={() => { panel.value = null; }}>Back</Btn>
        </header>
        {o === null && <p class="fine note">Looking for the showcase…</p>}
        {o === false && <div class="note">
          <p>The showcase lives on the inkspire server, and this copy is running without one.</p>
          <p class="fine">Where inkspire runs with <code>npm start</code>, what's posted from Export shows up here.</p>
          <div class="menu"><button type="button" class="btn word" onClick={() => void look()}>Check again</button></div>
        </div>}
        {o && state === 'failed' && !list.length && <div class="note">
          <p>The showcase didn’t answer.</p>
          <div class="menu"><button type="button" class="btn word" onClick={() => fetchPage(sort, null)}>Try again</button></div>
        </div>}
        {o && state === 'ready' && !list.length && <p class="note">Nothing here yet. Post yours from <button type="button" class="link" onClick={() => { panel.value = 'export'; }}>Export</button>.</p>}
        <ul>{list.map((p) => <Post key={p.id} p={p} gone={gone} />)}</ul>
        <div ref={end} class="fine end">
          {o && list.length > 0 && (state === 'more' || state === 'loading' ? 'More coming…' : state === 'failed' ? <button type="button" class="link" onClick={() => fetchPage(sort, next)}>Try again</button> : !next ? 'That’s everything so far.' : '')}
          {o && !list.length && state === 'loading' && 'Fetching…'}
        </div>
      </div>
    </div>
  );
}
