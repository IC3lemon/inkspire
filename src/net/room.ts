// Drawing together. The server puts everyone's edits in one order; each browser shows
// "what the server has confirmed, plus mine on top". Your own pen never waits for the network.
import { effect, signal } from '@preact/signals';
import { assets, loadAsset } from '../audio/audio.ts';
import { layerById, NO_TILES, uid, type Doc } from '../core/doc.ts';
import { pack, unpack } from '../core/pack.ts';
import { apply, diff, isEmpty, type Patch } from '../core/patch.ts';
import { remove, saved, saveNow, setAside, treatAsNew } from '../io/store.ts';
import { BLEND, MODE, type Engine, type StrokeStyle } from '../paint/engine.ts';
import { doc, frame, hooks, layerId, panel, prefs, say, show } from '../state.ts';
import { canvas, engine, follow, gpu, invalidate, openDoc, setGhost, spare, wire } from '../studio.ts';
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
  /** pen or finger on the paper */
  down: boolean;
  /** hasn't moved for a while: their marker fades away */
  still: boolean;
  /** their mic is open */
  mic: boolean;
  /** can hear Opus (otherwise send them µ-law) */
  opus: boolean;
}
export interface Join { id: string; name: string; mic?: boolean; opus?: boolean }
/** a note passed round the room */
export interface Chat { from: string; name: string; text: string; at: number }

/** everything that crosses the wire, in both directions */
export type Message =
  | { t: 'welcome'; you: string; seen: number; people: Join[]; doc: Doc | null; chat?: Chat[] }
  | { t: 'init'; doc: Doc }
  | { t: 'patch'; n: number; p: Patch; from?: string }
  | { t: 'ack'; n: number }
  | { t: 'asset'; id: string; type: string; bytes: Uint8Array<ArrayBuffer> }
  | { t: 'join'; who: Join }
  | { t: 'gone'; id: string; bye?: boolean }
  | { t: 'bye' }
  | { t: 'name'; name: string; from?: string }
  | { t: 'at'; x: number | null; y: number; frame: number; layer: string; down?: boolean; from?: string }
  | { t: 'pen'; s: StrokeStyle; layer: string; block: string; from?: string }
  | { t: 'ink'; pts: Uint8Array<ArrayBuffer>; from?: string }
  | { t: 'lift'; from?: string }
  | ({ t: 'chat'; text: string } & Partial<Chat>)
  | { t: 'mic'; on: boolean; opus: boolean; from?: string }
  /** 20 ms of someone's voice. c: 1 Opus, 2 µ-law 16 kHz. v: how loud, 0–99 */
  | { t: 'voice'; c: 1 | 2; d: Uint8Array<ArrayBuffer>; v: number; from?: string };

export type Voice = Extract<Message, { t: 'voice' }>;

export const room = signal<{ id: string; state: 'joining' | 'live' | 'lost' } | null>(null);
export const people = signal<readonly Person[]>([]);
/** my id in this room (it stays the same if I come back) */
export const me = signal('');
/** is there a server behind this page? null = don't know yet */
export const online = signal<boolean | null>(null);

const HOME = ((import.meta.env.VITE_SERVER as string | undefined) ?? '').replace(/\/$/, '');
const api = (path: string) => new URL(HOME ? `${HOME}/api/${path}` : `api/${path}`, location.href);
export const link = (): string => `${location.origin}${location.pathname}?room=${room.value?.id ?? ''}`;

const COLOURS = ['#e2432f', '#2f7fc4', '#2a9d62', '#c4572f', '#8b4fc2', '#c2378a', '#b8860b', '#16909c'];
export const colourOf = (id: string): string => COLOURS[[...id].reduce((h, c) => (h * 31 + c.charCodeAt(0)) >>> 0, 7) % COLOURS.length];
export const nameOf = (p: { name: string } | undefined): string => p?.name || 'Someone';

export async function probe(): Promise<boolean> {
  try {
    const r = await fetch(api('hello'), { signal: AbortSignal.timeout(4000) });
    online.value = r.ok && ((await r.json()) as { app?: string }).app === 'inkspire';
  } catch {
    online.value = false;
  }
  return online.peek()!;
}

// ── what the room says to you: small notes that come and go (ui/room.tsx shows them)

export interface Note {
  id: number;
  /** news: someone came or went, the line dropped. chat: somebody wrote */
  kind: 'news' | 'chat';
  text: string;
  who?: string;
  name?: string;
  colour?: string;
  /** on its way out */
  going?: boolean;
}
export const notes = signal<readonly Note[]>([]);
let noteId = 0;
const sticky = new Map<string, number>();

/** a note for a while. `key`: one of a kind (a newer one replaces it); `life` 0 = until dropped */
export function news(text: string, o: { who?: string; name?: string; key?: string; life?: number; kind?: Note['kind'] } = {}): void {
  if (o.key) drop(o.key);
  const n: Note = { id: ++noteId, kind: o.kind ?? 'news', text, who: o.who, name: o.name, colour: o.who ? colourOf(o.who) : undefined };
  if (o.key) sticky.set(o.key, n.id);
  notes.value = [...notes.peek(), n].slice(-6);
  const life = o.life ?? 4200;
  if (life) window.setTimeout(() => fade(n.id), life);
}
function fade(id: number): void {
  if (!notes.peek().some((n) => n.id === id && !n.going)) return;
  notes.value = notes.peek().map((n) => (n.id === id ? { ...n, going: true } : n));
  window.setTimeout(() => { notes.value = notes.peek().filter((n) => n.id !== id); }, 700);
}
function drop(key: string): void {
  const id = sticky.get(key);
  sticky.delete(key);
  if (id) fade(id);
}

// ── notes passed round

export interface Line extends Chat { colour: string; mine: boolean }
/** what's been written in this room, oldest first */
export const chat = signal<readonly Line[]>([]);
/** written since the notes were last looked at */
export const unread = signal(0);
const toLine = (c: Chat): Line => ({ ...c, colour: colourOf(c.from), mine: c.from === me.peek() });

export function write(text: string): boolean {
  text = text.replace(/\s+/g, ' ').trim().slice(0, 500);
  if (!text || room.peek()?.state !== 'live') return false;
  send({ t: 'chat', text });
  chat.value = [...chat.peek(), toLine({ from: me.peek(), name: prefs.peek().name, text, at: Date.now() })].slice(-50);
  return true;
}
function heard(c: Chat): void {
  chat.value = [...chat.peek(), toLine(c)].slice(-50);
  if (panel.peek() === 'chat') return;
  unread.value++;
  news(c.text, { who: c.from, name: c.name || nameOf(people.peek().find((p) => p.id === c.from)), kind: 'chat', life: Math.min(14000, 5000 + c.text.length * 70) });
}

// ── the voice module (net/voice.ts) plugs in here

export const ears: {
  hear: ((m: Voice) => void) | null;
  /** what to tell the room about my mic */
  mic: () => { on: boolean; opus: boolean };
  gone: ((id: string) => void) | null;
  stop: (() => void) | null;
} = { hear: null, mic: () => ({ on: false, opus: true }), gone: null, stop: null };
/** sends straight away if the room is there; drops it otherwise */
export const transmit = (m: Message): void => send(m);
export const live = (): boolean => room.peek()?.state === 'live';

// ── the document

let ws: WebSocket | null = null;
let confirmed: Doc | null = null;
let pending: { n: number; before: Doc; after: Doc; patch: Patch }[] = [];
let seq = 0;
/** stays the same across reconnects, so the server can tell us which edits it already has */
const client = uid(16);
let shared = new Set<string>();
let retry = 0;
/** the name the room knows me by */
let told = '';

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
      const back = confirmed !== null;
      me.value = m.you;
      people.value = m.people.map(arrive);
      for (const p of m.people) { clearTimeout(leaving.get(p.id)); leaving.delete(p.id); }
      chat.value = (m.chat ?? []).map(toLine);
      if (m.doc) {
        confirmed = m.doc;
        pending = pending.filter((q) => q.n > m.seen);
        shared = new Set(m.doc.audio.map((a) => a.asset));
        if (back) {
          rebase();
          for (const q of pending) send({ t: 'patch', n: q.n, p: q.patch });
          unsent(null);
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
      // the name may have changed while the line was being opened
      if (prefs.peek().name !== told) tellName();
      send({ t: 'mic', ...ears.mic() });
      const n = m.people.length + 1;
      if (lostAt) news(n > 1 ? `Back in the room · ${n} here` : 'Back in the room', { key: 'line' });
      else news(n > 1 ? `You're in the room · ${n} here` : `You're in the room · just you so far`, { key: 'line' });
      lostAt = 0;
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
    case 'join': {
      people.value = [...people.peek().filter((x) => x.id !== m.who.id), arrive(m.who)];
      // the same person coming straight back after a blip on the line: nothing to say
      const t = leaving.get(m.who.id);
      if (t !== undefined) {
        clearTimeout(t);
        leaving.delete(m.who.id);
        return;
      }
      news(`${nameOf(m.who)} is here`, { who: m.who.id, name: nameOf(m.who) });
      return;
    }
    case 'gone': {
      const p = people.peek().find((x) => x.id === m.id);
      people.value = people.peek().filter((x) => x.id !== m.id);
      endGhost(m.id);
      pens.delete(m.id);
      ears.gone?.(m.id);
      if (!p) return;
      const left = () => { leaving.delete(m.id); news(`${nameOf(p)} left`, { who: p.id, name: nameOf(p) }); };
      // they said goodbye: say so now. Otherwise their line may only have dropped for a moment
      if (m.bye) left();
      else leaving.set(m.id, window.setTimeout(left, 6000));
      return;
    }
    case 'name': return patch(m.from!, { name: m.name });
    case 'at':
      seen.set(m.from!, performance.now());
      // off the paper: the marker stays where it was last and fades from there
      if (m.x === null) return patch(m.from!, { down: false, still: true, frame: m.frame, layer: m.layer });
      return patch(m.from!, { x: m.x, y: m.y, frame: m.frame, layer: m.layer, down: !!m.down, still: false });
    case 'pen': return beginGhost(m.from!, m.s, m.layer, m.block);
    case 'ink': return inkGhost(m.from!, m.pts);
    case 'lift': return liftGhost(m.from!);
    case 'chat': return heard({ from: m.from!, name: m.name ?? '', text: m.text, at: m.at ?? Date.now() });
    case 'mic': return patch(m.from!, { mic: m.on, opus: m.opus });
    case 'voice': return ears.hear?.(m);
  }
}
const arrive = (j: Join): Person => ({ id: j.id, name: j.name, colour: colourOf(j.id), x: null, y: 0, frame: -10, layer: '', down: false, still: true, mic: !!j.mic, opus: j.opus !== false });
const patch = (id: string, p: Partial<Person>) => { people.value = people.peek().map((x) => (x.id === id ? { ...x, ...p } : x)); };
/** someone whose line went: if they're not back soon, say they left */
const leaving = new Map<string, number>();
/** when each person's hand last moved */
const seen = new Map<string, number>();

// ── coming and going

let lostAt = 0, lostTimer = 0;
function connect(id: string, create: boolean): void {
  const u = api(`room/${id}`);
  u.protocol = u.protocol === 'https:' ? 'wss:' : 'ws:';
  u.searchParams.set('client', client);
  told = prefs.peek().name;
  u.searchParams.set('name', told);
  if (create) u.searchParams.set('create', '1');
  const s = (ws = new WebSocket(u));
  s.binaryType = 'arraybuffer';
  s.onmessage = (e) => { if (ws === s) receive(unpack<Message>(new Uint8Array(e.data as ArrayBuffer))); };
  s.onclose = (e) => {
    if (ws !== s) return;
    ws = null;
    for (const p of people.peek()) { endGhost(p.id); ears.gone?.(p.id); }
    people.value = [];
    if (e.code >= 4000) {
      // the server said no, and meant it
      stop();
      news(e.reason || 'That room has closed', { key: 'line', life: 6000 });
      return;
    }
    room.value = { id, state: 'lost' };
    if (!lostAt) {
      lostAt = performance.now();
      // a blink isn't worth a word; a real drop is
      clearTimeout(lostTimer);
      lostTimer = window.setTimeout(() => { if (room.peek()?.state === 'lost') news('Lost the room. Trying again…', { key: 'line', life: 0 }); }, 1500);
    }
    window.setTimeout(() => { if (room.peek()?.id === id && !ws) connect(id, false); }, Math.min(15000, 600 * 2 ** retry++));
  };
}

function enter(id: string, create: boolean): void {
  confirmed = null;
  pending = [];
  seq = 0;
  lostAt = 0;
  chat.value = [];
  unread.value = 0;
  room.value = { id, state: 'joining' };
  hooks.sent = sent;
  wire.begin = penDown;
  wire.point = penMove;
  wire.end = penUp;
  watch();
  connect(id, create);
  const u = new URL(location.href);
  u.searchParams.set('room', id);
  history.replaceState(null, '', u);
}
export function startRoom(): void { enter(uid(20), true); }
export function joinRoom(id: string): void { if (/^[a-z0-9]{12,40}$/.test(id)) enter(id, false); else say('That room link looks broken'); }

function stop(): void {
  ears.stop?.();
  room.value = null;
  people.value = [];
  me.value = '';
  hooks.sent = wire.begin = wire.point = wire.end = null;
  for (const id of pens.keys()) endGhost(id);
  pens.clear();
  for (const t of leaving.values()) clearTimeout(t);
  leaving.clear();
  clearTimeout(lostTimer);
  unwatch();
  if (panel.peek() === 'chat') panel.value = null;
  const u = new URL(location.href);
  u.searchParams.delete('room');
  history.replaceState(null, '', u);
}
/** You keep the film as it was when you left. From here on it's a film of its own, so opening the
 *  room again later can't write over what you do to it. */
export function leaveRoom(): void {
  const s = ws, joined = confirmed !== null, old = doc.peek().id;
  // goodbye first, so the others hear it straight away rather than wondering if the line dropped
  send({ t: 'bye' });
  ws = null;
  s?.close(1000);
  stop();
  if (!joined) return;
  news('You left the room. Your copy stays with you', { key: 'line', life: 5000 });
  unsent(null);
  show({ ...doc.peek(), id: uid() });
  treatAsNew();
  void saveNow().then(() => { if (saved.peek() === 'saved') void remove(old); });
}

/** what others see me called. Saved for next time too */
export function rename(name: string): void {
  prefs.value = { ...prefs.peek(), name: name.slice(0, 30) };
}
let nameTimer = 0;
function tellName(): void {
  clearTimeout(nameTimer);
  nameTimer = window.setTimeout(() => {
    const name = prefs.peek().name;
    if (name === told || !live()) return;
    told = name;
    send({ t: 'name', name });
    chat.value = chat.peek().map((l) => (l.mine ? { ...l, name } : l));
  }, 350);
}
// however it's changed (the Together slip, the first-visit notes, typing it before the room opened), the room hears it
effect(() => { void prefs.value.name; if (room.peek()) tellName(); });

// ── my hand, for others to see: where the pointer is, or where the finger was last

const hand = { sx: 0, sy: 0, on: false, down: false, pinned: null as [number, number] | null };
const touches = new Set<number>();
let at = '', atTimer = 0;

function pointer(e: PointerEvent): void {
  const touch = e.pointerType === 'touch';
  if (e.type === 'pointerdown' && touch) touches.add(e.pointerId);
  // two fingers are moving the page, not pointing at it
  if (touch && touches.size > 1) return;
  if (e.type === 'pointerup' || e.type === 'pointercancel') {
    if (touch) touches.delete(e.pointerId);
    hand.down = false;
    // a finger leaves nothing to follow: it stays where it lifted
    if (touch || e.type === 'pointercancel') hand.pinned = toPage(e.clientX, e.clientY);
  } else if (e.type === 'pointerleave') {
    if (hand.down || touch) return;
    hand.on = false;
  } else {
    hand.sx = e.clientX;
    hand.sy = e.clientY;
    hand.on = true;
    hand.pinned = null;
    if (e.type === 'pointerdown') hand.down = true;
  }
  tell();
}
function tell(): void {
  if (!live() || atTimer) return;
  atTimer = window.setTimeout(() => {
    atTimer = 0;
    if (!live()) return;
    const p = !hand.on ? null : hand.pinned ?? toPage(hand.sx, hand.sy);
    const m: Message = { t: 'at', x: p ? Math.round(p[0]) : null, y: p ? Math.round(p[1]) : 0, frame: frame.peek(), layer: layerId.peek(), down: hand.down };
    const s = JSON.stringify(m);
    if (s !== at) send(m);
    at = s;
  }, 45);
}
const KINDS = ['pointerdown', 'pointermove', 'pointerup', 'pointercancel', 'pointerleave'] as const;
let watching: HTMLElement | null = null, stopTell: (() => void) | null = null, stillTimer = 0;
function watch(): void {
  if (watching || !canvas) return;
  watching = canvas;
  for (const k of KINDS) watching.addEventListener(k, pointer, { passive: true });
  // turning the page or moving it moves what's under a resting pointer
  stopTell ??= effect(() => { void [frame.value, layerId.value, view.value, room.value]; tell(); });
  // markers that haven't moved for a few seconds fade; one held on the paper stays
  stillTimer = window.setInterval(() => {
    const now = performance.now();
    if (people.peek().some((p) => !p.still && !p.down && now - (seen.get(p.id) ?? 0) > 3500))
      people.value = people.peek().map((p) => (!p.still && !p.down && now - (seen.get(p.id) ?? 0) > 3500 ? { ...p, still: true } : p));
  }, 500);
}
function unwatch(): void {
  if (watching) for (const k of KINDS) watching.removeEventListener(k, pointer);
  watching = null;
  stopTell?.();
  stopTell = null;
  clearInterval(stillTimer);
  touches.clear();
  at = '';
}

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
