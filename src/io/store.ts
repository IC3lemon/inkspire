// The shelf: every film lives in this browser's database and saves itself. Only drawings that
// changed since the last save are written, so autosave costs the same at frame 5 and frame 500.
import { effect, signal } from '@preact/signals';
import { kindOf, uid, type Cel, type Doc, type Kind, type Tiles } from '../core/doc.ts';
import { pack, unpack } from '../core/pack.ts';
import { assets, loadAsset } from '../audio/audio.ts';
import { doc, playing, say } from '../state.ts';
import { thumbnail } from '../studio.ts';
import { busyHand } from '../tools.ts';

export interface Shelved {
  id: string;
  name: string;
  w: number;
  h: number;
  fps: number;
  /** film, drawing or comic; shelved before there were kinds, a film */
  kind?: Kind;
  updated: number;
  thumb: Blob | null;
  meta: Uint8Array<ArrayBuffer>;
}

export const saved = signal<'saved' | 'saving' | 'unsaved'>('saved');

let db: Promise<IDBDatabase> | null = null;
function open(): Promise<IDBDatabase> {
  return (db ??= new Promise((ok, no) => {
    const r = indexedDB.open('inkspire', 1);
    r.onupgradeneeded = () => {
      r.result.createObjectStore('films', { keyPath: 'id' });
      r.result.createObjectStore('cels');
      r.result.createObjectStore('audio');
    };
    r.onsuccess = () => ok(r.result);
    r.onerror = () => no(r.error);
  }));
}
const done = (t: IDBTransaction) => new Promise<void>((ok, no) => {
  t.oncomplete = () => ok();
  t.onabort = t.onerror = () => no(t.error);
});
const got = <T>(r: IDBRequest<T>) => new Promise<T>((ok, no) => {
  r.onsuccess = () => ok(r.result);
  r.onerror = () => no(r.error);
});

// ── saving

let last: Doc | null = null; // what the database holds
let timer = 0;
let chain: Promise<void> = Promise.resolve();

async function write(d: Doc): Promise<void> {
  if (last === d) return;
  saved.value = 'saving';
  const base = last?.id === d.id ? last : null;
  const { cels, ...meta } = d;
  const thumb = await cover(d);
  const t = (await open()).transaction(['films', 'cels', 'audio'], 'readwrite');
  const box = t.objectStore('cels');
  if (!base) box.delete(inFilm(d.id)); // whatever an older copy left behind
  for (const c of cels.values()) if (base?.cels.get(c.id) !== c) box.put(pack(c.tiles), `${d.id}/${c.id}`);
  if (base) for (const id of base.cels.keys()) if (!cels.has(id)) box.delete(`${d.id}/${id}`);
  const tape = t.objectStore('audio');
  for (const a of d.audio) {
    const asset = assets.get(a.asset);
    if (asset && !base?.audio.some((x) => x.asset === a.asset)) tape.put({ bytes: asset.bytes, type: asset.type }, a.asset);
  }
  const row: Shelved = { id: d.id, name: d.name, w: d.w, h: d.h, fps: d.fps, kind: kindOf(d), updated: Date.now(), thumb, meta: pack(meta) };
  t.objectStore('films').put(row);
  await done(t);
  last = d;
  saved.value = doc.peek() === d ? 'saved' : 'unsaved';
}

const cover = (d: Doc): Promise<Blob | null> =>
  d === doc.peek() ? new Promise((ok) => thumbnail(0, 360).toBlob(ok, 'image/webp', 0.82)) : Promise.resolve(null);

export function saveNow(): Promise<void> {
  clearTimeout(timer);
  timer = 0;
  chain = chain.then(() => write(doc.peek())).catch((e: unknown) => {
    saved.value = 'unsaved';
    const full = e instanceof DOMException && e.name === 'QuotaExceededError';
    say(full ? 'This browser is out of storage. Download a copy to keep your work.' : "Couldn't save in this browser. Download a copy to be safe.", 8000);
  });
  return chain;
}

export function startAutosave(): void {
  effect(() => {
    const d = doc.value;
    if (d === last || (!last && !d.cels.size && !d.audio.length)) return;
    saved.value = 'unsaved';
    clearTimeout(timer);
    const go = () => {
      // never in the middle of a stroke
      if (busyHand() || playing.peek()) timer = window.setTimeout(go, 300);
      else void saveNow();
    };
    timer = window.setTimeout(go, 1200);
  });
  addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden' && timer) void saveNow();
  });
  addEventListener('beforeunload', (e) => {
    if (saved.peek() !== 'saved') {
      void saveNow();
      e.preventDefault();
    }
  });
  void navigator.storage?.persist?.();
}

/** the next autosave writes everything (after opening a file or leaving a room) */
export function treatAsNew(): void { last = null; }

// ── the shelf

export async function list(): Promise<Shelved[]> {
  const t = (await open()).transaction('films');
  return (await got(t.objectStore('films').getAll() as IDBRequest<Shelved[]>)).sort((a, b) => b.updated - a.updated);
}

const inFilm = (id: string) => IDBKeyRange.bound(`${id}/`, `${id}/\uffff`);

export async function load(id: string): Promise<Doc | null> {
  const t = (await open()).transaction(['films', 'cels', 'audio']);
  const row = await got(t.objectStore('films').get(id) as IDBRequest<Shelved | undefined>);
  if (!row) return null;
  const box = t.objectStore('cels');
  const [keys, vals] = await Promise.all([got(box.getAllKeys(inFilm(id))), got(box.getAll(inFilm(id)) as IDBRequest<Uint8Array[]>)]);
  const cels = new Map<string, Cel>();
  keys.forEach((k, i) => {
    const cid = String(k).slice(id.length + 1);
    cels.set(cid, { id: cid, tiles: unpack<Tiles>(vals[i]) });
  });
  const d: Doc = { ...unpack<Omit<Doc, 'cels'>>(row.meta), cels };
  const tape = t.objectStore('audio');
  const sounds = await Promise.all(d.audio.map((a) => got(tape.get(a.asset) as IDBRequest<{ bytes: Uint8Array<ArrayBuffer>; type: string } | undefined>)));
  d.audio.forEach((a, i) => {
    const s = sounds[i];
    if (s && !assets.has(a.asset)) loadAsset(a.asset, s.bytes, s.type).catch(() => say(`Couldn't decode ${a.name}`));
  });
  last = d;
  return d;
}

export async function remove(id: string): Promise<void> {
  const t = (await open()).transaction(['films', 'cels'], 'readwrite');
  t.objectStore('films').delete(id);
  t.objectStore('cels').delete(inFilm(id));
  await done(t);
  if (last?.id === id) last = null;
}

/** copies a shelved film to a new id, before anything can be written over it */
export function setAside(id: string): Promise<void> {
  chain = chain.then(async () => {
    const t = (await open()).transaction(['films', 'cels'], 'readwrite'), films = t.objectStore('films'), box = t.objectStore('cels');
    const row = await got(films.get(id) as IDBRequest<Shelved | undefined>);
    if (!row) return;
    const to = uid(), name = `${row.name} (my copy)`;
    const [keys, vals] = await Promise.all([got(box.getAllKeys(inFilm(id))), got(box.getAll(inFilm(id)))]);
    keys.forEach((k, i) => box.put(vals[i], to + String(k).slice(id.length)));
    films.put({ ...row, id: to, name, meta: pack({ ...unpack<Omit<Doc, 'cels'>>(row.meta), id: to, name }) });
    await done(t);
    say(`What you drew while the room was away is in “${name}”`, 6000);
  }).catch(() => say("Couldn't put your own version aside"));
  return chain;
}

// ── files

interface InkFile { v: 2; doc: Omit<Doc, 'cels'>; cels: ReadonlyMap<string, Cel>; audio: Record<string, { type: string; bytes: Uint8Array<ArrayBuffer> }> }

const squeeze = async (b: Uint8Array<ArrayBuffer>, dir: 'in' | 'out') =>
  new Uint8Array(await new Response(new Blob([b]).stream().pipeThrough(dir === 'in' ? new CompressionStream('gzip') : new DecompressionStream('gzip'))).arrayBuffer());

export async function toFile(d: Doc): Promise<Blob> {
  const { cels, ...meta } = d;
  const audio: InkFile['audio'] = {};
  for (const a of d.audio) {
    const s = assets.get(a.asset);
    if (s) audio[a.asset] = { type: s.type, bytes: s.bytes };
  }
  return new Blob([await squeeze(pack({ v: 2, doc: meta, cels, audio } satisfies InkFile), 'in')], { type: 'application/x-inkspire' });
}
export async function fromFile(f: Blob): Promise<Doc> {
  const file = unpack<InkFile>(await squeeze(new Uint8Array(await f.arrayBuffer()), 'out'));
  if (file.v !== 2 || !file.doc?.layers?.length || !(file.cels instanceof Map)) throw new Error('not an inkspire file');
  for (const [id, a] of Object.entries(file.audio)) if (!assets.has(id)) await loadAsset(id, a.bytes, a.type).catch(() => {});
  return { ...file.doc, cels: file.cels };
}

export function download(b: Blob, name: string): void {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(b);
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 60_000);
}
export const fileName = (d: Doc): string => d.name.trim().replace(/[^\p{L}\p{N} _-]+/gu, '').slice(0, 60) || 'inkspire';
