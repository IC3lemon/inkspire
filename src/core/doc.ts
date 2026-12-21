// The document. It is immutable: every edit makes a new Doc that shares everything it didn't
// touch. Undo is "go back to the old object", duplicating a frame copies a map of references,
// and autosave / multiplayer / the GPU cache all find out what changed by comparing pointers.

import type { CamKey } from './camera.ts';

/** one encoded 64×64 tile — see engine/codec.ts */
export type Tile = Uint8Array;
export type Tiles = ReadonlyMap<number, Tile>;

/** a drawing: one sheet of paper */
export interface Cel {
  readonly id: string;
  readonly tiles: Tiles;
}

/** a drawing's place on the timesheet. cel === null is a blank; hold is in frames */
export interface Block {
  readonly id: string;
  readonly cel: string | null;
  readonly hold: number;
}

export type FxType =
  | 'blur' | 'motion' | 'glow' | 'outline' | 'colour' | 'split' | 'boil' | 'tone' | 'pixel' | 'grain' | 'vignette';

export interface Fx {
  readonly id: string;
  readonly type: FxType;
  readonly on: boolean;
  readonly p: Readonly<Record<string, number>>;
}

export const BLENDS = [
  'normal', 'multiply', 'screen', 'overlay', 'add', 'darken', 'lighten',
  'colour dodge', 'colour burn', 'soft light', 'hard light', 'difference',
] as const;
export type Blend = (typeof BLENDS)[number];

export interface Layer {
  readonly id: string;
  readonly name: string;
  readonly visible: boolean;
  readonly locked: boolean;
  readonly opacity: number;
  readonly blend: Blend;
  /** only show where the layer below has paint */
  readonly clip: boolean;
  /** paint only where there is already paint */
  readonly alphaLock: boolean;
  readonly fx: readonly Fx[];
  readonly track: readonly Block[];
  /** 'panels': a comic's panel borders and gutters, laid over the drawing (core/panels.ts).
   *  'words': a comic's lettering, above the panels, so balloons can cross a border */
  readonly role?: 'panels' | 'words';
}

export interface AudioClip {
  readonly id: string;
  readonly name: string;
  /** key of the original file bytes */
  readonly asset: string;
  /** seconds */
  readonly start: number;
  readonly trim: number;
  readonly dur: number;
  readonly gain: number;
  readonly muted: boolean;
}

export interface Paper {
  readonly colour: string;
  /** 0..1 visible tooth */
  readonly grain: number;
}

/** what it is: a film plays, a drawing is one page, a comic is pages of panels */
export type Kind = 'film' | 'drawing' | 'comic';
export const KINDS: readonly Kind[] = ['film', 'drawing', 'comic'];

/** how a comic's panels look, the same on every page */
export interface PanelStyle {
  /** page px between panels */
  readonly gutter: number;
  /** page px of paper round the outside */
  readonly margin: number;
  /** page px of the line round each panel */
  readonly border: number;
  /** page px of rounding at the corners */
  readonly round: number;
  readonly ink: string;
  /** the colour between panels */
  readonly paper: string;
  /** which layout each page's panel sheet was made from, by drawing id, so a change of style can redraw them */
  readonly layouts: Readonly<Record<string, string>>;
}

export interface Doc {
  readonly id: string;
  /** films from before there were kinds have none, and are films */
  readonly kind?: Kind;
  readonly name: string;
  readonly w: number;
  readonly h: number;
  readonly fps: number;
  readonly paper: Paper;
  readonly fx: readonly Fx[];
  /** bottom → top */
  readonly layers: readonly Layer[];
  readonly cels: ReadonlyMap<string, Cel>;
  readonly audio: readonly AudioClip[];
  /** where the camera is, key by key (core/camera.ts). Films from before there was a camera have none */
  readonly camera?: readonly CamKey[];
  /** a comic's panel style */
  readonly panels?: PanelStyle;
}

export const kindOf = (d: Doc): Kind => d.kind ?? 'film';
/** the layer that holds a comic's panels, if it has one */
export const panelLayer = (d: Doc): Layer | undefined => d.layers.find((l) => l.role === 'panels');
/** the layer a comic's lettering goes on */
export const wordsLayer = (d: Doc): Layer | undefined => d.layers.find((l) => l.role === 'words');
/** the layer to start drawing on: the top one that isn't a comic's panels or words */
export const topLayer = (d: Doc): Layer => [...d.layers].reverse().find((l) => !l.role) ?? d.layers.at(-1)!;

export const NO_TILES: Tiles = new Map();

const ALPHABET = '0123456789abcdefghijklmnopqrstuvwxyz';
export function uid(n = 10): string {
  const b = crypto.getRandomValues(new Uint8Array(n));
  let s = '';
  for (const v of b) s += ALPHABET[v % 36];
  return s;
}

/** stable small hash, used to give every drawing its own offset into the paper grain */
export function hashOf(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return h >>> 0;
}

// ── building ────────────────────────────────────────────────────────────────────────────────

export function newLayer(name: string, props: Partial<Layer> = {}): Layer {
  return {
    id: uid(), name, visible: true, locked: false, opacity: 1, blend: 'normal', clip: false,
    alphaLock: false, fx: [], track: [{ id: uid(), cel: null, hold: 1 }], ...props,
  };
}

export const PANEL_STYLE: PanelStyle = { gutter: 28, margin: 48, border: 6, round: 0, ink: '#1c1e24', paper: '#ffffff', layouts: {} };

export function newDoc(o: { name?: string; w?: number; h?: number; fps?: number; paper?: Paper; kind?: Kind } = {}): Doc {
  const d: Doc = {
    id: uid(), name: o.name ?? 'Untitled', w: o.w ?? 1920, h: o.h ?? 1080, fps: o.fps ?? 12,
    paper: o.paper ?? { colour: '#ffffff', grain: 0.5 }, fx: [],
    layers: [newLayer('Colour'), newLayer('Line')],
    cels: new Map(), audio: [],
  };
  return o.kind && o.kind !== 'film' ? asKind(d, o.kind) : d;
}

/** the same work as another kind. A comic gets a panels layer on top if it has none; nothing is thrown away */
export function asKind(d: Doc, kind: Kind): Doc {
  let next: Doc = { ...d, kind };
  const n = Math.max(1, docLength(d)), blank = () => Array.from({ length: n }, () => ({ id: uid(), cel: null, hold: 1 }));
  if (kind === 'comic' && !panelLayer(d)) {
    next = { ...next, layers: [...next.layers, newLayer('Panels', { role: 'panels', locked: true, track: blank() })], panels: d.panels ?? PANEL_STYLE };
  }
  if (kind === 'comic' && !wordsLayer(d)) next = { ...next, layers: [...next.layers, newLayer('Words', { role: 'words', track: blank() })] };
  return kind === 'comic' ? pageTracks(next) : next;
}

// ── reading ─────────────────────────────────────────────────────────────────────────────────

export function trackLength(l: Layer): number {
  let n = 0;
  for (const b of l.track) n += b.hold;
  return n;
}

/** film length in frames: the longest layer, stretched to cover nothing else */
export function docLength(d: Doc): number {
  let n = 1;
  for (const l of d.layers) n = Math.max(n, trackLength(l));
  return n;
}

export interface Spot {
  /** index into layer.track, −1 when the layer is empty */
  i: number;
  block: Block | null;
  /** first frame of the block */
  start: number;
}

/** the block showing at a frame. A layer's last block holds to the end of the film. */
export function blockAt(l: Layer, frame: number): Spot {
  let start = 0;
  const n = l.track.length;
  for (let i = 0; i < n; i++) {
    const b = l.track[i];
    if (frame < start + b.hold || i === n - 1) return { i, block: b, start };
    start += b.hold;
  }
  return { i: -1, block: null, start: 0 };
}

export function blockStart(l: Layer, index: number): number {
  let s = 0;
  for (let i = 0; i < index; i++) s += l.track[i].hold;
  return s;
}

export function celAt(d: Doc, l: Layer, frame: number): Cel | null {
  const b = blockAt(l, frame).block;
  return b?.cel ? (d.cels.get(b.cel) ?? null) : null;
}

export function layerById(d: Doc, id: string): Layer | undefined {
  return d.layers.find((l) => l.id === id);
}

export function hexToRgb(h: string): [number, number, number] {
  const n = parseInt(h.slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}
export function rgbToHex(r: number, g: number, b: number): string {
  const c = (v: number) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, '0');
  return '#' + c(r) + c(g) + c(b);
}

// ── editing ─────────────────────────────────────────────────────────────────────────────────

export function patchLayer(d: Doc, id: string, p: Partial<Layer>): Doc {
  return { ...d, layers: d.layers.map((l) => (l.id === id ? { ...l, ...p } : l)) };
}

export function setCel(d: Doc, cel: Cel): Doc {
  const cels = new Map(d.cels);
  cels.set(cel.id, cel);
  return { ...d, cels };
}

/** drops drawings no block refers to any more */
export function prune(d: Doc): Doc {
  const used = new Set<string>();
  for (const l of d.layers) for (const b of l.track) if (b.cel) used.add(b.cel);
  let cels: Map<string, Cel> | null = null;
  for (const id of d.cels.keys()) {
    if (used.has(id)) continue;
    cels ??= new Map(d.cels);
    cels.delete(id);
  }
  return cels ? { ...d, cels } : d;
}

/** merges tile edits into a cel (null removes a tile); creates it if needed */
export function editTiles(d: Doc, celId: string, edits: ReadonlyMap<number, Tile | null>): Doc {
  const tiles = new Map(d.cels.get(celId)?.tiles ?? NO_TILES);
  for (const [i, t] of edits) t ? tiles.set(i, t) : tiles.delete(i);
  return setCel(d, { id: celId, tiles });
}

/** a fresh sheet with the same picture on it (tiles are shared, so this is nearly free) */
export function copyCel(d: Doc, celId: string | null): [Doc, string | null] {
  const c = celId && d.cels.get(celId);
  if (!c) return [d, null];
  const id = uid();
  return [setCel(d, { id, tiles: c.tiles }), id];
}

export function setTrack(d: Doc, layerId: string, track: readonly Block[]): Doc {
  return patchLayer(d, layerId, { track: track.length ? track : [{ id: uid(), cel: null, hold: 1 }] });
}

/** insert blocks after whatever is showing at `frame` */
export function insertAfter(d: Doc, layerId: string, frame: number, blocks: readonly Block[]): Doc {
  const l = layerById(d, layerId);
  if (!l) return d;
  const { i } = blockAt(l, frame);
  return setTrack(d, layerId, [...l.track.slice(0, i + 1), ...blocks, ...l.track.slice(i + 1)]);
}

export function setHold(d: Doc, layerId: string, blockId: string, hold: number): Doc {
  const l = layerById(d, layerId);
  if (!l) return d;
  return setTrack(d, layerId, l.track.map((b) => (b.id === blockId ? { ...b, hold: Math.max(1, Math.round(hold)) } : b)));
}

/** a rectangle on the timesheet: some layers × an inclusive run of frames */
export interface Range {
  readonly layers: readonly string[];
  readonly from: number;
  readonly to: number;
}

/** per layer, the indices of the blocks a range touches */
export function blocksIn(d: Doc, r: Range): { layer: Layer; first: number; last: number }[] {
  const out: { layer: Layer; first: number; last: number }[] = [];
  for (const l of d.layers) {
    if (!r.layers.includes(l.id)) continue;
    let s = 0, first = -1, last = -1;
    l.track.forEach((b, i) => {
      if (s <= r.to && s + b.hold - 1 >= r.from) {
        if (first < 0) first = i;
        last = i;
      }
      s += b.hold;
    });
    if (first >= 0) out.push({ layer: l, first, last });
  }
  return out;
}

export function deleteRange(d: Doc, r: Range): Doc {
  for (const { layer, first, last } of blocksIn(d, r))
    d = setTrack(d, layer.id, [...layer.track.slice(0, first), ...layer.track.slice(last + 1)]);
  return prune(d);
}

export function mapRange(d: Doc, r: Range, f: (blocks: readonly Block[]) => readonly Block[]): Doc {
  for (const { layer, first, last } of blocksIn(d, r))
    d = setTrack(d, layer.id, [...layer.track.slice(0, first), ...f(layer.track.slice(first, last + 1)), ...layer.track.slice(last + 1)]);
  return d;
}

/** frames lifted off the timesheet. Holds its own cels so it outlives the originals. */
export interface FrameClip {
  readonly rows: readonly { blocks: readonly { tiles: Tiles | null; hold: number }[] }[];
}

export function copyRange(d: Doc, r: Range): FrameClip {
  return {
    rows: blocksIn(d, r).map(({ layer, first, last }) => ({
      blocks: layer.track.slice(first, last + 1).map((b) => ({ tiles: b.cel ? (d.cels.get(b.cel)?.tiles ?? null) : null, hold: b.hold })),
    })),
  };
}

/** paste after the current frame, starting at `layerId` and going up. Returns the pasted length. */
export function pasteFrames(d: Doc, clip: FrameClip, layerId: string, frame: number): [Doc, number] {
  const at = d.layers.findIndex((l) => l.id === layerId);
  let len = 0;
  clip.rows.forEach((row, k) => {
    const layer = d.layers[Math.min(d.layers.length - 1, at + k)];
    if (!layer || (k > 0 && at + k >= d.layers.length)) return;
    const blocks = row.blocks.map((b): Block => {
      if (!b.tiles) return { id: uid(), cel: null, hold: b.hold };
      const id = uid();
      d = setCel(d, { id, tiles: b.tiles });
      return { id: uid(), cel: id, hold: b.hold };
    });
    d = insertAfter(d, layer.id, frame, blocks);
    len = Math.max(len, blocks.reduce((n, b) => n + b.hold, 0));
  });
  return [d, len];
}

export function duplicateLayer(d: Doc, id: string): [Doc, string] {
  const i = d.layers.findIndex((l) => l.id === id);
  const src = d.layers[i];
  const map = new Map<string, string | null>();
  for (const b of src.track) {
    if (!b.cel || map.has(b.cel)) continue;
    const [nd, nid] = copyCel(d, b.cel);
    d = nd;
    map.set(b.cel, nid);
  }
  const copy: Layer = {
    ...src, id: uid(), name: src.name + ' copy',
    fx: src.fx.map((f) => ({ ...f, id: uid() })),
    track: src.track.map((b) => ({ id: uid(), cel: b.cel ? map.get(b.cel)! : null, hold: b.hold })),
  };
  return [{ ...d, layers: [...d.layers.slice(0, i + 1), copy, ...d.layers.slice(i + 1)] }, copy.id];
}

// ── pages: a comic's frames, one drawing per layer on each

/** every layer with exactly one block per page, so a drawing never runs on onto the pages after it.
 *  Held drawings become the same drawing on each page they were held over; past a layer's end, blank */
export function pageTracks(d: Doc): Doc {
  const n = Math.max(1, docLength(d));
  let changed = false;
  const layers = d.layers.map((l) => {
    if (l.track.length === n && l.track.every((b) => b.hold === 1)) return l;
    changed = true;
    const track: Block[] = [];
    for (const b of l.track) {
      track.push(b.hold === 1 ? b : { ...b, hold: 1 });
      for (let k = 1; k < b.hold && track.length < n; k++) track.push({ id: uid(), cel: b.cel, hold: 1 });
      if (track.length >= n) break;
    }
    while (track.length < n) track.push({ id: uid(), cel: null, hold: 1 });
    return { ...l, track };
  });
  return changed ? { ...d, layers } : d;
}

/** before drawing on a page: the page has its own block, and a drawing no other page shares */
export function ownPage(d: Doc, layerId: string, page: number): Doc {
  d = pageTracks(d);
  const l = layerById(d, layerId), b = l?.track[page];
  if (!l || !b?.cel || !l.track.some((o) => o !== b && o.cel === b.cel)) return d;
  const [next, cel] = copyCel(d, b.cel);
  return setTrack(next, layerId, l.track.map((o) => (o === b ? { ...o, cel } : o)));
}

/** a page after `page`: blank, or a copy of it. The panels come along either way */
export function addPage(d: Doc, page: number, copy: boolean): Doc {
  d = pageTracks(d);
  for (const l of d.layers) {
    const b = l.track[page];
    let cel: string | null = null;
    if (l.role === 'panels') cel = b?.cel ?? null;
    else if (copy) [d, cel] = copyCel(d, b?.cel ?? null);
    const now = layerById(d, l.id)!;
    d = setTrack(d, l.id, [...now.track.slice(0, page + 1), { id: uid(), cel, hold: 1 }, ...now.track.slice(page + 1)]);
  }
  return d;
}

/** takes a page out of every layer; the last page stays */
export function removePage(d: Doc, page: number): Doc {
  d = pageTracks(d);
  if (docLength(d) <= 1) return d;
  for (const l of d.layers) d = setTrack(d, l.id, l.track.filter((_, i) => i !== page));
  return prune(d);
}

/** moves a page to another place */
export function movePage(d: Doc, from: number, to: number): Doc {
  d = pageTracks(d);
  for (const l of d.layers) {
    const t = [...l.track], [b] = t.splice(from, 1);
    t.splice(to, 0, b);
    d = setTrack(d, l.id, t);
  }
  return d;
}
