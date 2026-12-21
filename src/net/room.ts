// Drawing together. The server puts everyone's edits in one order; each browser shows
// "what the server has confirmed, plus mine on top". Your own pen never waits for the network.
import { effect, signal } from '@preact/signals';
import { assets, loadAsset } from '../audio/audio.ts';
import { layerById, NO_TILES, uid, type Doc } from '../core/doc.ts';
import { pack, unpack } from '../core/pack.ts';
import { apply, diff, isEmpty, type Patch } from '../core/patch.ts';
import { remove, saved, saveNow, setAside, treatAsNew } from '../io/store.ts';
import { BLEND, MODE, type Engine, type StrokeStyle } from '../paint/engine.ts';
import { doc, frame, hooks, layerId, prefs, say, show } from '../state.ts';
import { engine, follow, gpu, invalidate, openDoc, setGhost, spare, wire } from '../studio.ts';
import { hover } from '../tools.ts';
import { fit, toPage, view } from '../view.ts';

export interface Person {
  id: string;
  name: string;
  colour: string;
  /** page coordinates; null = not over the page */
  x: number | null;
  y: number;
  frame: number;
  layer: string;
}
export interface Join { id: string; name: string }

/** everything that crosses the wire, in both directions */
export type Message =
  | { t: 'welcome'; you: string; seen: number; people: Join[]; doc: Doc | null }
  | { t: 'init'; doc: Doc }
  | { t: 'patch'; n: number; p: Patch; from?: string }
  | { t: 'ack'; n: number }
  | { t: 'asset'; id: string; type: string; bytes: Uint8Array<ArrayBuffer> }
  | { t: 'join'; who: Join }
  | { t: 'gone'; id: string }
  | { t: 'name'; name: string; from?: string }
  | { t: 'at'; x: number | null; y: number; frame: number; layer: string; from?: string }
  | { t: 'pen'; s: StrokeStyle; layer: string; block: string; from?: string }
  | { t: 'ink'; pts: Uint8Array<ArrayBuffer>; from?: string }
  | { t: 'lift'; from?: string };

export const room = signal<{ id: string; state: 'joining' | 'live' | 'lost' } | null>(null);
export const people = signal<readonly Person[]>([]);
/** is there a server behind this page? null = don't know yet */
export const online = signal<boolean | null>(null);

const HOME = ((import.meta.env.VITE_SERVER as string | undefined) ?? '').replace(/\/$/, '');
const api = (path: string) => new URL(HOME ? `${HOME}/api/${path}` : `api/${path}`, location.href);
export const link = (): string => `${location.origin}${location.pathname}?room=${room.value?.id ?? ''}`;

const COLOURS = ['#e2432f', '#2f7fc4', '#2a9d62', '#c4572f', '#8b4fc2', '#c2378a', '#b8860b', '#16909c'];
const colourOf = (id: string) => COLOURS[[...id].reduce((h, c) => (h * 31 + c.charCodeAt(0)) >>> 0, 7) % COLOURS.length];

export async function probe(): Promise<boolean> {
  try {
    const r = await fetch(api('hello'), { signal: AbortSignal.timeout(4000) });
    online.value = r.ok && ((await r.json()) as { app?: string }).app === 'inkspire';
  } catch {
    online.value = false;
  }
  return online.peek()!;
}

// ── the document

let ws: WebSocket | null = null;
let confirmed: Doc | null = null;
let pending: { n: number; before: Doc; after: Doc; patch: Patch }[] = [];
let seq = 0;
/** stays the same across reconnects, so the server can tell us which edits it already has */
const client = uid(16);
let shared = new Set<string>();
let retry = 0;

const send = (m: Message): void => { if (ws?.readyState === WebSocket.OPEN) ws.send(pack(m)); };

function shareSounds(d: Doc): void {
  for (const a of d.audio) {
    const s = assets.get(a.asset);
    if (!s || shared.has(a.asset)) continue;
    shared.add(a.asset);
    send({ t: 'asset', id: a.asset, type: s.type, bytes: s.bytes });
  }
}

/** remembers, across a reload, that this film has drawings the room never got */
const unsent = (id: string | null) => { try { id ? localStorage.setItem('ink.unsent', id) : localStorage.removeItem('ink.unsent'); } catch { /* private window */ } };
const wasUnsent = (id: string) => { try { return localStorage.getItem('ink.unsent') === id; } catch { return false; } };

function sent(before: Doc, after: Doc): void {
  const patch = diff(before, after, engine);
  if (isEmpty(patch)) return;
  if (room.peek()?.state === 'lost') unsent(after.id);
  if (after.audio !== before.audio) shareSounds(after);
  const n = ++seq;
  pending.push({ n, before, after, patch });
  send({ t: 'patch', n, p: patch });
}

/** puts my unconfirmed edits back on top of what the server says */
function rebase(): void {
  let d = confirmed!;
  for (const q of pending) {
    q.before = d;
    d = q.after = apply(d, q.patch, engine);
  }
  follow(d);
}

function receive(m: Message): void {
  switch (m.t) {
    case 'welcome': {
      people.value = m.people.map(arrive);
      const back = confirmed !== null;
      if (m.doc) {
        confirmed = m.doc;
        pending = pending.filter((q) => q.n > m.seen);
        shared = new Set(m.doc.audio.map((a) => a.asset));
        if (back) {
          rebase();
          for (const q of pending) send({ t: 'patch', n: q.n, p: q.patch });
          unsent(null);
          say('Back in the room');
        } else {
          if (wasUnsent(m.doc.id)) {
            void setAside(m.doc.id);
            unsent(null);
          }
          openDoc(m.doc);
          treatAsNew();
          fit();
        }
      } else {
        confirmed = doc.peek();
        shared = new Set();
        send({ t: 'init', doc: confirmed });
        shareSounds(confirmed);
      }
      retry = 0;
      room.value = { ...room.peek()!, state: 'live' };
      return;
    }
    case 'ack': {
      const i = pending.findIndex((q) => q.n === m.n);
      if (i < 0) return;
      const q = pending[i];
      confirmed = q.before === confirmed ? q.after : apply(confirmed!, q.patch, engine);
      pending.splice(i, 1);
      return;
    }
    case 'patch':
      confirmed = apply(confirmed!, m.p, engine);
      rebase();
      endGhost(m.from!);
      return;
    case 'asset':
      shared.add(m.id);
      if (!assets.has(m.id)) loadAsset(m.id, m.bytes, m.type).catch(() => {});
      return;
    case 'join':
      people.value = [...people.peek(), arrive(m.who)];
      say(`${m.who.name || 'Someone'} is here`);
      return;
    case 'gone': {
      const p = people.peek().find((x) => x.id === m.id);
      people.value = people.peek().filter((x) => x.id !== m.id);
      endGhost(m.id);
      pens.delete(m.id);
      if (p) say(`${p.name || 'Someone'} left`);
      return;
    }
    case 'name': patch(m.from!, { name: m.name }); return;
    case 'at': patch(m.from!, { x: m.x, y: m.y, frame: m.frame, layer: m.layer }); return;
    case 'pen': return beginGhost(m.from!, m.s, m.layer, m.block);
    case 'ink': return inkGhost(m.from!, m.pts);
    case 'lift': return liftGhost(m.from!);
  }
}
const arrive = (j: Join): Person => ({ ...j, colour: colourOf(j.id), x: null, y: 0, frame: -10, layer: '' });
const patch = (id: string, p: Partial<Person>) => { people.value = people.peek().map((x) => (x.id === id ? { ...x, ...p } : x)); };

// ── coming and going

function connect(id: string, create: boolean): void {
  const u = api(`room/${id}`);
  u.protocol = u.protocol === 'https:' ? 'wss:' : 'ws:';
  u.searchParams.set('client', client);
  u.searchParams.set('name', prefs.peek().name);
  if (create) u.searchParams.set('create', '1');
  const s = (ws = new WebSocket(u));
  s.binaryType = 'arraybuffer';
  s.onmessage = (e) => { if (ws === s) receive(unpack<Message>(new Uint8Array(e.data as ArrayBuffer))); };
  s.onclose = (e) => {
    if (ws !== s) return;
    ws = null;
    people.value = [];
    if (e.code >= 4000) {
      // the server said no, and meant it
      stop();
      say(e.reason || 'That room has closed', 5000);
      return;
    }
    room.value = { id, state: 'lost' };
    window.setTimeout(() => { if (room.peek()?.id === id && !ws) connect(id, false); }, Math.min(15000, 600 * 2 ** retry++));
  };
}

function enter(id: string, create: boolean): void {
  confirmed = null;
  pending = [];
  seq = 0;
  room.value = { id, state: 'joining' };
  hooks.sent = sent;
  wire.begin = penDown;
  wire.point = penMove;
  wire.end = penUp;
  connect(id, create);
  const u = new URL(location.href);
  u.searchParams.set('room', id);
  history.replaceState(null, '', u);
}
export function startRoom(): void { enter(uid(20), true); }
export function joinRoom(id: string): void { if (/^[a-z0-9]{12,40}$/.test(id)) enter(id, false); else say('That room link looks broken'); }

function stop(): void {
  room.value = null;
  people.value = [];
  hooks.sent = wire.begin = wire.point = wire.end = null;
  for (const id of pens.keys()) endGhost(id);
  pens.clear();
  const u = new URL(location.href);
  u.searchParams.delete('room');
  history.replaceState(null, '', u);
}
/** You keep the film as it was when you left. From here on it's a film of its own, so opening the
 *  room again later can't write over what you do to it. */
export function leaveRoom(): void {
  const s = ws, joined = confirmed !== null, old = doc.peek().id;
  ws = null;
  s?.close();
  stop();
  if (!joined) return;
  unsent(null);
  show({ ...doc.peek(), id: uid() });
  treatAsNew();
  void saveNow().then(() => { if (saved.peek() === 'saved') void remove(old); });
}
export function rename(name: string): void {
  prefs.value = { ...prefs.peek(), name };
  send({ t: 'name', name });
}

// ── my hand, for others to see

let at = '', atTimer = 0;
effect(() => {
  const h = hover.value, r = room.value;
  void [frame.value, layerId.value, view.value];
  if (r?.state !== 'live' || atTimer) return;
  atTimer = window.setTimeout(() => {
    atTimer = 0;
    const p = hover.peek() && toPage(hover.peek()!.x, hover.peek()!.y);
    const m: Message = { t: 'at', x: p ? Math.round(p[0]) : null, y: p ? Math.round(p[1]) : 0, frame: frame.peek(), layer: layerId.peek() };
    const s = JSON.stringify(m);
    if (s !== at) send(m);
    at = s;
  }, 45);
  void h;
});

let ink: number[] | null = null, inkTimer = 0;
function penDown(s: StrokeStyle, layer: string, block: string): void {
  ink = null;
  // anything that depends on what's already there can't be previewed faithfully elsewhere; it arrives when done
  if (!people.peek().length || s.useSel || s.blend === BLEND.erase || s.blend === BLEND.lock || s.brush.mode === MODE.mix || s.brush.mode === MODE.smudge) return;
  send({ t: 'pen', s, layer, block });
  ink = [];
}
function penMove(x: number, y: number, p: number, tilt: number, azimuth: number): void {
  if (!ink) return;
  ink.push(x, y, p, tilt, azimuth);
  inkTimer ||= window.setTimeout(flushInk, 33);
}
function flushInk(): void {
  clearTimeout(inkTimer);
  inkTimer = 0;
  if (ink?.length) send({ t: 'ink', pts: new Uint8Array(new Float32Array(ink).buffer) });
  if (ink) ink = [];
}
function penUp(): void {
  if (!ink) return;
  flushInk();
  send({ t: 'lift' });
  ink = null;
}

// ── their hands

const pens = new Map<string, { e: Engine | null; cel: string; on: boolean; timer: number }>();
const idle: Engine[] = [];

function beginGhost(from: string, s: StrokeStyle, layer: string, block: string): void {
  endGhost(from);
  if (!layerById(doc.peek(), layer)) return;
  const busy = [...pens.values()].filter((p) => p.e).length;
  const e = idle.pop() ?? (busy < 3 ? spare(engine.w, engine.h) : null);
  if (!e) return;
  if (e.w !== engine.w || e.h !== engine.h) e.setup(engine.w, engine.h, engine);
  const cel = `ghost:${from}`;
  pens.set(from, { e, cel, on: true, timer: 0 });
  e.begin(s);
  gpu.goLive(cel, NO_TILES);
  setGhost(from, { layerId: layer, block, cel });
}
function inkGhost(from: string, bytes: Uint8Array<ArrayBuffer>): void {
  const g = pens.get(from);
  if (!g?.e || !g.on) return;
  const f = new Float32Array(bytes.slice().buffer), dirty: number[] = [];
  for (let i = 0; i + 4 < f.length; i += 5) g.e.point(f[i], f[i + 1], f[i + 2], f[i + 3], f[i + 4]);
  g.e.resolve((t) => dirty.push(t));
  gpu.pushLive(g.cel, g.e, dirty);
  invalidate();
}
function liftGhost(from: string): void {
  const g = pens.get(from);
  if (!g?.e) return;
  g.e.end();
  const dirty: number[] = [];
  g.e.resolve((t) => dirty.push(t));
  gpu.pushLive(g.cel, g.e, dirty);
  invalidate();
  // the real thing is right behind; if it was cancelled instead, don't leave it hanging
  g.timer = window.setTimeout(() => endGhost(from), 1500);
}
function endGhost(from: string): void {
  const g = pens.get(from);
  if (!g?.e) return;
  clearTimeout(g.timer);
  g.e.revert();
  g.e.resolve(() => {});
  if (idle.length < 2) idle.push(g.e);
  g.e = null;
  gpu.endLive(g.cel, null);
  setGhost(from, null);
}
