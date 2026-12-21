// The desk: one sheet being painted, one picture being shown, and the rules for moving between
// them. Everything that changes pixels goes through begin() → … → finish().
import { frameMatrix, refit } from './core/camera.ts';
import { effect, signal } from '@preact/signals';
import {
  blockAt, celAt, docLength, editTiles, hashOf, hexToRgb, kindOf, NO_TILES, ownPage, setCel, topLayer, uid,
  type Block, type Cel, type Doc, type Layer, type Tile, type Tiles,
} from './core/doc.ts';
import { isMoving } from './core/fx.ts';
import { land, onto } from './core/land.ts';
import { Compositor, type Float, type FrameSpec } from './gpu/compositor.ts';
import { BLEND, Engine, FROM_REF, SELECT, type Box, type StrokeStyle } from './paint/engine.ts';
import wasmUrl from './paint/engine.wasm?url';
import {
  activeBrush, brushParams, clipKind, clipPixels, colour, commit, doc, fill, frame, hasSelection, hooks, layer, layerId, mirror,
  onion, panel, playing, prefs, say, tool, busy, range, show, clearHistory, through,
} from './state.ts';
import { clockHour, dim, inverse, lens, margins, view } from './view.ts';
import { wind } from './breeze.ts';

let module: WebAssembly.Module;
export let engine: Engine;
export let gpu: Compositor;
export let canvas: HTMLCanvasElement;

export async function open(el: HTMLCanvasElement): Promise<void> {
  canvas = el;
  module = await WebAssembly.compileStreaming(fetch(wasmUrl)).catch(async () => WebAssembly.compile(await (await fetch(wasmUrl)).arrayBuffer()));
  engine = new Engine(module);
  const d = doc.peek();
  engine.setup(d.w, d.h);
  hooks.ops = engine;
  hooks.settle = settle;
  startGpu();
  el.addEventListener('webglcontextlost', (e) => e.preventDefault());
  el.addEventListener('webglcontextrestored', startGpu);
  new ResizeObserver(resize).observe(el);
  resize();
  effect(() => {
    // anything the picture depends on
    void [doc.value, frame.value, layerId.value, onion.value, playing.value, mirror.value];
    invalidate();
  });
  effect(() => {
    void [view.value, prefs.value.guides, prefs.value.theme, hasSelection.value, panel.value === 'home' || panel.value === 'showcase', through.value, tool.value === 'camera'];
    repaint();
  });
  matchMedia('(prefers-color-scheme: dark)').addEventListener('change', repaint);
  setInterval(repaint, 9e5); // the sun moves
}

/** freehand strokes, as they happen, for anyone watching */
export const wire: {
  begin: ((s: StrokeStyle, layerId: string, block: string) => void) | null;
  point: ((x: number, y: number, p: number, tilt: number, azimuth: number) => void) | null;
  end: (() => void) | null;
} = { begin: null, point: null, end: null };

/** a spare engine: collaborators' strokes, brush previews, resizing */
export function spare(w: number, h: number): Engine {
  const e = new Engine(module);
  e.setup(w, h, engine);
  return e;
}

function startGpu(): void {
  const gl = canvas.getContext('webgl2', {
    alpha: false, antialias: false, depth: false, stencil: false, powerPreference: 'high-performance',
    desynchronized: prefs.peek().lowLatency, preserveDrawingBuffer: false,
  });
  if (!gl) throw new Error('This browser has no WebGL2, which inkspire needs to draw.');
  gpu = new Compositor(gl, engine);
  gpu.resize(doc.peek().w, doc.peek().h);
  if (hasSelection.peek()) pushSelection();
  invalidate();
}

let settled = 0, settling = 0;
function resize(): void {
  const r = devicePixelRatio;
  const w = Math.round(canvas.clientWidth * r), h = Math.round(canvas.clientHeight * r);
  if (canvas.width !== w || canvas.height !== h) {
    canvas.width = w;
    canvas.height = h;
    settled = performance.now() + 140;
    clearTimeout(settling);
    settling = window.setTimeout(repaint, 160);
  }
  repaint();
}

/** swap in a whole document: opening a file, making a new one, joining a room */
export function openDoc(d: Doc): void {
  drop();
  range.value = null;
  clearHistory();
  engine.setup(d.w, d.h);
  gpu.resize(d.w, d.h);
  hasSelection.value = false;
  gpu.setSelection(null);
  show(d);
  layerId.value = topLayer(d).id;
  frame.value = 0;
}

/** a collaborator's edit: same film, newer version */
export function follow(d: Doc): void {
  if (d.w !== engine.w || d.h !== engine.h) {
    drop();
    engine.setup(d.w, d.h);
    gpu.resize(d.w, d.h);
    hasSelection.value = false;
    gpu.setSelection(null);
    clearHistory();
  }
  show(d);
}

// ── drawing the screen: only when something changed, at most once per display frame ─────────

let raf = 0;
let stale = true;
let antTimer = 0;
export const stats = { frames: 0, ms: 0 };

export function invalidate(): void {
  stale = true;
  repaint();
}
export function repaint(): void {
  if (!raf) raf = requestAnimationFrame(render);
}

/** things that want to run at the start of each frame while they're active */
export const tickers = new Set<(now: number) => void>();

export interface Ghost { layerId: string; block: string; cel: string }
const ghosts = new Map<string, Ghost>();
export function setGhost(id: string, g: Ghost | null): void {
  g ? ghosts.set(id, g) : ghosts.delete(id);
  invalidate();
}

/** other people's strokes in progress, if they're on a drawing that's showing right now */
function ghostsHere(f: number): Ghost[] {
  if (!ghosts.size) return [];
  return [...ghosts.values()].filter((g) => {
    const l = doc.peek().layers.find((x) => x.id === g.layerId);
    return l && blockAt(l, f).block?.id === g.block;
  });
}

function spec(): FrameSpec {
  const o = onion.peek(), f = frame.peek();
  return {
    frame: f, paper: true, live: live && { layerId: live.layer.id, cel: live.cel }, float: float?.gpu ?? null, ghosts: ghostsHere(f),
    // a comic's pages and a drawing aren't in-betweens of each other
    onion: o.on && !playing.peek() && kindOf(doc.peek()) === 'film' ? { ...o, layerId: layer.peek().id } : null,
  };
}

/** Playback. A film that fits on the GPU drawing by drawing is simply composed; a bigger one keeps
 *  finished frames, so from the second time round it only has to show them. */
const look = (d: Doc, f: number): string =>
  isMoving(d.fx) || d.layers.some((l) => l.visible && isMoving(l.fx)) ? String(f) : d.layers.map((l) => (l.visible ? (blockAt(l, f).block?.cel ?? '') : '')).join();

/** uploads drawings for coming frames a few milliseconds at a time, so a page turn never waits */
export function readAhead(frames: readonly number[]): void {
  const d = doc.peek(), t0 = performance.now();
  for (const f of frames) {
    if (reelOn && d === reelDoc && gpu.has(look(d, f))) continue;
    for (const l of d.layers) {
      const c = l.visible && celAt(d, l, f);
      if (c && gpu.warm(c) && performance.now() - t0 > 4) return;
    }
  }
}

const paperTone = (d: Doc): number[] => hexToRgb(d.paper.colour).map((v) => v / 255 - 0.012 * d.paper.grain);

// ── turning a page

const TURN = 260;
let turn: { at: number; back: boolean } | null = null, lastTurn = 0;
/** a sheet is in the air */
export const turned = signal(false);
const calm = matchMedia('(prefers-reduced-motion: reduce)');
/** Call just before moving to another drawing. Flipping quickly goes straight there, as a thumb would. */
export function turnPage(back: boolean): void {
  const now = performance.now(), quick = now - lastTurn < TURN + 60;
  lastTurn = now;
  turn = null;
  turned.value = false;
  if (quick || calm.matches || playing.peek() || live || !gpu) return;
  gpu.compose(doc.peek(), { ...spec(), onion: null });
  gpu.keepForTurn();
  stale = true;
  turn = { at: 0, back };
  turned.value = true;
}
/** how far over the sheet is */
function turning(now: number): number {
  if (!turn) return 0;
  turn.at ||= now;
  const t = (now - turn.at) / TURN;
  if (t >= 1 || live) { turn = null; turned.value = false; return 0; }
  const e = t * t * (3 - 2 * t);
  return Math.max(0.001, turn.back ? 1 - e : e);
}

let reelDoc: Doc | null = null, reelScale = 0, reelOn = false;
function roll(): void {
  const d = doc.peek(), f = frame.peek(), scale = Math.max(0.35, Math.min(1, view.peek().zoom * devicePixelRatio));
  if (d !== reelDoc || Math.abs(scale / reelScale - 1) > 0.25) {
    gpu.clearReel();
    reelDoc = d;
    reelScale = scale;
    const shown = new Set(d.layers.filter((l) => l.visible).flatMap((l) => l.track.map((b) => b.cel)));
    reelOn = shown.size > gpu.capacity * 0.9 || d.fx.some((x) => x.on) || d.layers.filter((l) => l.visible && l.fx.some((x) => x.on)).length > 1;
  }
  if (!reelOn) {
    gpu.compose(d, spec());
    return;
  }
  const key = look(d, f);
  if (gpu.replay(key)) return;
  gpu.compose(d, spec());
  gpu.keep(key, reelScale);
}

function render(now: number): void {
  raf = 0;
  if (!gpu) return; // asked for before the desk is set up: it draws everything when it is
  const t0 = performance.now();
  for (const t of tickers) t(now);
  flush();
  if (stale) {
    stale = false;
    playing.peek() ? roll() : gpu.compose(doc.peek(), spec());
  }
  const v = view.peek(), r = devicePixelRatio, night = dim.peek(), ants = hasSelection.peek() && (!float || !floatMoved()), d = doc.peek();
  const over = turning(now);
  const o = lens();
  gpu.present({ inv: inverse(r), scale: v.zoom * r, cam: o && frameMatrix(o, d), cs: o?.s }, {
    dpr: r, hour: clockHour(), night, wind: [wind.t, wind.s], rough: now < settled, edge: margins(d), paper: paperTone(d), under: Math.min(4, layer.peek().track.filter((b) => b.cel).length - 1),
    roll: over, rollNew: turn?.back ?? false, bare: panel.peek() === 'home' || panel.peek() === 'showcase', ants, guides: prefs.peek().guides, time: (now / 600) % 1,
  });
  stats.frames++;
  stats.ms += (performance.now() - t0 - stats.ms) * 0.1;
  if (tickers.size || turn) repaint();
  else if (ants && !antTimer) antTimer = window.setTimeout(() => { antTimer = 0; repaint(); }, 90);
}

// ── one editing session on one drawing ──────────────────────────────────────────────────────

interface Session {
  layer: Layer;
  block: Block;
  cel: string;
  fresh: boolean;
  tiles: Tiles;
}
let live: Session | null = null;
const dirty: number[] = [];

/** puts the current drawing on the desk, making a new sheet if this spot on the timesheet is blank */
export function begin(): boolean {
  settle();
  if (live || across) return false;
  let d = doc.peek(), l = layer.peek();
  if (l.locked) { say(`${l.name} is locked`); return false; }
  if (!l.visible) { say(`${l.name} is hidden`); return false; }
  // a comic page is drawn on by itself: its own block, and a drawing no other page shares
  if (kindOf(d) === 'comic') {
    const own = ownPage(d, l.id, frame.peek());
    if (own !== d) { commit(own); d = doc.peek(); l = layer.peek(); }
  }
  const spot = blockAt(l, frame.peek());
  if (!spot.block) return false;
  // two people starting on the same blank sheet must end up drawing on the same one, so its name
  // comes from the block (unless a copy of this block's old drawing is still in use elsewhere)
  const own = 'c' + spot.block.id;
  const cel = spot.block.cel ?? (d.cels.has(own) ? uid() : own), tiles = d.cels.get(cel)?.tiles ?? NO_TILES;
  live = { layer: l, block: spot.block, cel, fresh: !spot.block.cel, tiles };
  engine.load(tiles);
  gpu.goLive(cel, tiles);
  return true;
}

/** sends freshly painted tiles to the GPU */
export function flush(): void {
  if (!live) return;
  dirty.length = 0;
  engine.resolve((i) => dirty.push(i));
  if (dirty.length) {
    gpu.pushLive(live.cel, engine, dirty);
    stale = true;
  }
}

let lent = false;
/** the selection holds something only for the stroke under way (a comic's panel): it's emptied when the stroke ends */
export function borrowSelection(): void { lent = true; }
export const borrowed = (): boolean => lent;
function giveBack(): void {
  if (!lent) return;
  lent = false;
  engine.x.selectFill(0);
}

/** keeps what was painted as one undo step */
export function finish(): void {
  if (!live) return;
  flush();
  const s = live, edits = engine.commit();
  live = null;
  giveBack();
  invalidate();
  // engine.loaded now says exactly what the engine holds (the drawing as loaded, plus this), and so does
  // the texture. Both must stay true whatever the film has done meanwhile: a drawing the engine
  // remembers but the film no longer has would come back under the next stroke, anywhere
  gpu.endLive(s.cel, edits.size || !s.fresh ? engine.loaded : null);
  if (!edits.size) return;
  // in company the drawing may have changed under the pen: drawn on, taken back, or taken away
  const got = land(doc.peek(), { layer: s.layer.id, block: s.block.id, cel: s.cel, fresh: s.fresh, tiles: s.tiles }, edits, engine);
  if (!got) {
    say('That page was taken away while you were drawing on it', 3600);
    return;
  }
  if (got.same) {
    // nothing else touched it: the film and the engine share the very same tiles, so the next load is free
    engine.loaded = got.doc.cels.get(got.cel)!.tiles;
    gpu.endLive(got.cel, engine.loaded);
  }
  commit(got.doc);
}

/** walks away from the session without a trace */
export function abandon(): void {
  if (!live) return;
  const s = live;
  engine.revert();
  flush();
  live = null;
  giveBack();
  gpu.endLive(s.cel, s.fresh ? null : s.tiles);
  invalidate();
}

function drop(): void {
  float = null;
  floatBox.value = null;
  abandon();
}

// ── strokes

export function strokeStyle(seed = (Math.random() * 2 ** 31) | 0): StrokeStyle {
  const b = activeBrush.peek(), t = tool.peek(), l = layer.peek(), d = doc.peek();
  const paper = live ? hashOf(live.cel) : 0;
  return {
    brush: brushParams(b), rgb: hexToRgb(colour.peek()), seed, paper,
    blend: t === 'eraser' ? BLEND.erase : l.alphaLock ? BLEND.lock : BLEND.normal,
    sym: mirror.peek() ? 1 : 0, symX: d.w / 2, symY: d.h / 2, useSel: hasSelection.peek() || lent,
  };
}

// ── areas

/** the visible picture without paper, onion skin or effects, put where the fill tool can read it */
function reference(all: boolean): void {
  if (!all) return engine.x.copyBaseToRef();
  gpu.compose(doc.peek(), { frame: frame.peek(), paper: false, noFx: true, live: live && { layerId: live.layer.id, cel: live.cel } });
  gpu.read(engine.u8, engine.refPtr, engine.stride);
  stale = true;
}

export function bucket(x: number, y: number, erase: boolean): void {
  if (!begin()) return;
  const f = fill.peek(), [r, g, b] = hexToRgb(colour.peek());
  reference(f.all);
  if (engine.x.flood(Math.floor(x), Math.floor(y), f.tolerance, f.gap, f.grow)) {
    engine.x.setDirect(1);
    engine.x.floodPaint(r, g, b, 1, 1, erase ? 1 : 0, hasSelection.peek() ? 1 : 0);
  }
  finish();
}

export function fillPath(pts: number[], erase: boolean): void {
  if (pts.length < 6) return;
  engine.lassoFill(pts, hexToRgb(colour.peek()), 1, erase ? BLEND.erase : layer.peek().alphaLock ? BLEND.lock : BLEND.normal, hasSelection.peek() || lent);
}

// ── selection

export function pushSelection(): void {
  hasSelection.value = engine.hasSelection();
  gpu.setSelection(hasSelection.peek() ? engine.u8 : null, engine.selPtr, engine.stride);
  repaint();
}
export function selectPath(pts: number[], op: number): void {
  if (pts.length < 6) { if (op === SELECT.replace) selectNone(); return; }
  engine.lassoSelect(pts, op);
  pushSelection();
}
export function selectWand(x: number, y: number, op: number): void {
  settle();
  if (live || across) return;
  const f = fill.peek(), cel = celAt(doc.peek(), layer.peek(), frame.peek());
  engine.load(cel?.tiles ?? NO_TILES);
  reference(f.all);
  if (!engine.x.flood(Math.floor(x), Math.floor(y), f.tolerance, f.gap, f.grow)) return;
  engine.x.floodSelect(op);
  pushSelection();
  invalidate();
}
/** is this page point inside the selection */
export function selectedAt(x: number, y: number): boolean {
  const d = doc.peek(), i = Math.floor(x), j = Math.floor(y);
  if (!hasSelection.peek() || i < 0 || j < 0 || i >= d.w || j >= d.h) return false;
  return engine.u8[engine.selPtr + j * engine.stride + i] > 127;
}
export function selectAll(): void { settle(); engine.x.selectFill(255); pushSelection(); }
export function selectNone(): void { settle(); engine.x.selectFill(0); pushSelection(); }
export function selectInvert(): void { settle(); engine.x.selectInvert(); pushSelection(); }

// ── moving pixels around

export type Pt = readonly [number, number];
interface Floating { w: number; h: number; corners: Pt[]; start: string; gpu: Float; sharp: boolean; box: Box | null }
let float: Floating | null = null;
/** corners of the floating pixels on the page, clockwise from top left; the overlay draws from this */
export const floatBox = signal<readonly Pt[] | null>(null);

export const floating = (): boolean => !!float;
/** picked up and taken somewhere, not just held */
export const floatMoved = (): boolean => !!float && JSON.stringify(float.corners) !== float.start;
export const painting = (): boolean => !!live && !float;
export const liveSpot = (): { layer: string; block: string } => ({ layer: live?.layer.id ?? layerId.peek(), block: live?.block.id ?? '' });

/** picks up the selected pixels (or the whole drawing) */
export function pickUp(): boolean {
  if (float) return true;
  const cel = celAt(doc.peek(), layer.peek(), frame.peek());
  if (!cel || !cel.tiles.size || !begin()) return false;
  const useSel = hasSelection.peek(), box = engine.bounds(useSel);
  if (!box) { finish(); return false; }
  engine.lift(box, useSel, true);
  hold(box.w, box.h, [[box.x, box.y], [box.x + box.w, box.y], [box.x + box.w, box.y + box.h], [box.x, box.y + box.h]], box);
  return true;
}

function hold(w: number, h: number, corners: Pt[], box: Box | null): void {
  const tex = gpu.makeFloat(engine.floatPixels(w, h), w, h);
  float = { w, h, corners, start: JSON.stringify(corners), sharp: false, box, gpu: { tex, w, h, inv: unmap(w, h, corners) } };
  floatBox.value = corners;
  invalidate();
}

export function reshape(corners: Pt[]): void {
  if (!float) return;
  const inv = unmap(float.w, float.h, corners);
  if (!inv.every(Number.isFinite)) return;
  float.corners = corners;
  float.gpu.inv = inv;
  floatBox.value = corners;
  invalidate();
}

/** sets the pixels down where they are */
export function settle(): void {
  if (!float) return;
  const f = float;
  float = null;
  floatBox.value = null;
  gpu.gl.deleteTexture(f.gpu.tex);
  if (f.box && JSON.stringify(f.corners) === f.start) return abandon();
  stamp(f);
  finish();
  if (hasSelection.peek()) {
    // the selection travels with what it selected
    engine.lassoSelect(f.corners.flat(), SELECT.replace);
    pushSelection();
  }
}

function stamp(f: Floating): void {
  const xs = f.corners.map((c) => c[0]), ys = f.corners.map((c) => c[1]);
  engine.place(f.w, f.h, f.gpu.inv, [Math.floor(Math.min(...xs)) - 3, Math.floor(Math.min(...ys)) - 3, Math.ceil(Math.max(...xs)) + 3, Math.ceil(Math.max(...ys)) + 3], f.sharp);
}

/** puts the pixels back where they came from */
export function unsettle(): void {
  if (!float) return;
  gpu.gl.deleteTexture(float.gpu.tex);
  float = null;
  floatBox.value = null;
  abandon();
}

export function floatingCorners(): Pt[] | null { return float ? [...float.corners] : null; }

/** the same move, applied to every picked drawing on the timesheet */
let across = false;
export async function settleAcross(cels: readonly string[]): Promise<void> {
  if (!float?.box) return settle();
  const f = float, here = live?.cel, inv = f.gpu.inv, useSel = hasSelection.peek();
  const rest = cels.filter((c) => c !== here);
  settle();
  const from = doc.peek(), moved: [string, Tiles, Map<number, Tile | null>][] = [];
  let n = 0;
  // nothing else may use the engine until this is done
  across = true;
  try {
    for (const id of rest) {
      const cel = from.cels.get(id);
      if (!cel?.tiles.size) continue;
      engine.load(cel.tiles);
      engine.lift(f.box!, useSel, true);
      engine.place(f.w, f.h, inv, [0, 0, from.w - 1, from.h - 1], f.sharp);
      engine.resolve(() => {});
      const edits = engine.commit();
      if (edits.size) moved.push([id, cel.tiles, edits]);
      if (++n % 4 === 0) {
        busy.value = { text: 'Moving drawings', done: n / rest.length };
        await new Promise(requestAnimationFrame);
      }
    }
  } finally {
    across = false;
    busy.value = null;
  }
  // the film may have moved on while this ran (in company it often has): put the moves onto it as it is now
  let d = doc.peek();
  for (const [id, was, edits] of moved) {
    const now = d.cels.get(id)?.tiles;
    if (now) d = editTiles(d, id, onto(now, was, edits, engine));
  }
  commit(d);
}

/** homography taking page coordinates to float pixels */
function unmap(w: number, h: number, c: readonly Pt[]): number[] {
  const [[x0, y0], [x1, y1], [x2, y2], [x3, y3]] = c;
  const dx1 = x1 - x2, dx2 = x3 - x2, dx3 = x0 - x1 + x2 - x3, dy1 = y1 - y2, dy2 = y3 - y2, dy3 = y0 - y1 + y2 - y3;
  const det = dx1 * dy2 - dx2 * dy1, g = (dx3 * dy2 - dx2 * dy3) / det, k = (dx1 * dy3 - dx3 * dy1) / det;
  const m = [
    (x1 - x0 + g * x1) / w, (x3 - x0 + k * x3) / h, x0,
    (y1 - y0 + g * y1) / w, (y3 - y0 + k * y3) / h, y0,
    g / w, k / h, 1,
  ];
  const [a, b, cc, dd, e, f, gg, hh, i] = m;
  const A = e * i - f * hh, B = f * gg - dd * i, C = dd * hh - e * gg, q = 1 / (a * A + b * B + cc * C);
  return [A, cc * hh - b * i, b * f - cc * e, B, a * i - cc * gg, cc * dd - a * f, C, b * gg - a * hh, a * e - b * dd].map((v) => v * q);
}

// ── clipboard & clearing

export function copyPixels(cut = false): boolean {
  settle();
  const cel = celAt(doc.peek(), layer.peek(), frame.peek());
  if (!cel || !begin()) return false;
  const useSel = hasSelection.peek(), box = engine.bounds(useSel);
  if (!box) { finish(); return false; }
  engine.lift(box, useSel, cut);
  clipPixels.value = { ...box, px: engine.floatPixels(box.w, box.h).slice() };
  clipKind.value = 'pixels';
  finish();
  return true;
}

/** lays pixels on the drawing, still movable. `stay`: keep the tool in hand rather than going to Move */
export function pastePixels(p: { w: number; h: number; x: number; y: number; px: Uint8Array<ArrayBuffer> }, stay = false): void {
  if (!begin()) return;
  engine.x.setDirect(1);
  engine.floatPixels(p.w, p.h).set(p.px);
  hold(p.w, p.h, [[p.x, p.y], [p.x + p.w, p.y], [p.x + p.w, p.y + p.h], [p.x, p.y + p.h]], null);
  if (!stay && tool.peek() !== 'select') tool.value = 'move';
}

/** a copy of what's selected, held over the original so it can be carried off. The clipboard is left alone */
export function duplicatePixels(): boolean {
  settle();
  const cel = celAt(doc.peek(), layer.peek(), frame.peek());
  if (!cel || !begin()) return false;
  const useSel = hasSelection.peek(), box = engine.bounds(useSel);
  if (!box) { finish(); return false; }
  engine.lift(box, useSel, false);
  const px = engine.floatPixels(box.w, box.h).slice();
  finish();
  pastePixels({ ...box, px }, true);
  return true;
}

export function clearDrawing(): void {
  if (float) {
    // deleting what you're holding: drop it and keep the hole
    gpu.gl.deleteTexture(float.gpu.tex);
    float = null;
    floatBox.value = null;
    return finish();
  }
  if (!begin()) return;
  engine.wipe(hasSelection.peek());
  finish();
}

// ── reading pictures back

/** colour of the visible picture at a page point */
export function colourAt(x: number, y: number): [number, number, number] | null {
  const d = doc.peek();
  x = Math.floor(x);
  y = Math.floor(y);
  if (x < 0 || y < 0 || x >= d.w || y >= d.h) return null;
  gpu.compose(d, { frame: frame.peek(), paper: true });
  const px = new Uint8Array(4);
  gpu.read(px, 0, 1, x, y, 1, 1);
  stale = true;
  return [px[0], px[1], px[2]];
}

/** a full-size still */
export function snapshot(f: number, paper = true): HTMLCanvasElement {
  const d = doc.peek(), c = document.createElement('canvas'), px = new Uint8Array(d.w * d.h * 4);
  gpu.compose(d, { frame: f, paper });
  gpu.read(px);
  invalidate();
  unmultiply(px);
  c.width = d.w;
  c.height = d.h;
  c.getContext('2d')!.putImageData(new ImageData(new Uint8ClampedArray(px.buffer), d.w, d.h), 0, 0);
  return c;
}
/** a small still on paper, quick enough for autosave */
export function thumbnail(f: number, side: number): HTMLCanvasElement {
  const d = doc.peek(), k = side / Math.max(d.w, d.h), c = document.createElement('canvas');
  c.width = Math.round(d.w * k);
  c.height = Math.round(d.h * k);
  gpu.compose(d, { frame: f, paper: true });
  c.getContext('2d')!.putImageData(new ImageData(gpu.thumb(c.width, c.height), c.width, c.height), 0, 0);
  invalidate();
  return c;
}
export function unmultiply(px: Uint8Array): void {
  for (let i = 0; i < px.length; i += 4) {
    const a = px[i + 3];
    if (a === 255 || a === 0) continue;
    const k = 255 / a;
    px[i] *= k;
    px[i + 1] *= k;
    px[i + 2] *= k;
  }
}

/** premultiplied page-sized pixels → tiles */
export function tilesFrom(px: Uint8Array): Tiles {
  engine.u8.fill(0, engine.refPtr, engine.refPtr + engine.stride * engine.ty * 64 * 4);
  for (let y = 0; y < engine.h; y++) engine.u8.set(px.subarray(y * engine.w * 4, (y + 1) * engine.w * 4), engine.refPtr + y * engine.stride * 4);
  const out = new Map<number, Tile>();
  for (let i = 0; i < engine.tx * engine.ty; i++) {
    const t = engine.packTile(FROM_REF, i);
    if (t) out.set(i, t);
  }
  return out;
}

// ── layers and pages

/** frames at which any of these layers changes picture */
function beats(d: Doc, ls: readonly Layer[]): number[] {
  const at = new Set<number>([0]);
  const n = docLength(d);
  for (const l of ls) {
    let s = 0;
    for (const b of l.track) { at.add(s); s += b.hold; }
    if (isMoving(l.fx)) for (let i = 0; i < n; i++) at.add(i);
  }
  return [...at].filter((f) => f < n).sort((a, b) => a - b);
}

/** bakes a layer into the one below it, effects, opacity, blending and all */
export function mergeDown(id: string): void {
  settle();
  const d = doc.peek(), i = d.layers.findIndex((l) => l.id === id);
  if (i < 1) return;
  const pair = [{ ...d.layers[i - 1], visible: true, clip: false }, { ...d.layers[i], visible: true }];
  bake(d, pair, { ...d.layers[i - 1], visible: true, opacity: 1, fx: [], blend: d.layers[i - 1].blend }, d.layers.slice(0, i - 1), d.layers.slice(i + 1));
}

/** turns a layer's effects into plain pixels */
export function bakeFx(id: string): void {
  settle();
  const d = doc.peek(), i = d.layers.findIndex((l) => l.id === id), l = d.layers[i];
  bake(d, [{ ...l, visible: true, clip: false, opacity: 1, blend: 'normal' }], { ...l, fx: [] }, d.layers.slice(0, i), d.layers.slice(i + 1));
}

function bake(d: Doc, src: Layer[], into: Layer, below: readonly Layer[], above: readonly Layer[]): void {
  const at = beats(d, src), n = docLength(d), px = new Uint8Array(d.w * d.h * 4);
  const flat: Doc = { ...d, fx: [], layers: src };
  let out = d;
  const track = at.map((f, k): Block => {
    gpu.compose(flat, { frame: f, paper: false });
    gpu.read(px);
    const tiles = tilesFrom(px), hold = (at[k + 1] ?? n) - f;
    if (!tiles.size) return { id: uid(), cel: null, hold };
    const cel = uid();
    out = setCel(out, { id: cel, tiles });
    return { id: uid(), cel, hold };
  });
  const cels = new Map(out.cels);
  for (const l of src) for (const b of l.track) if (b.cel) cels.delete(b.cel);
  commit({ ...out, cels, layers: [...below, { ...into, track }, ...above] });
  invalidate();
}

/** crop or extend the page, keeping the drawings centred (scale = stretch them to fit instead) */
export function resizePage(w: number, h: number, scale: boolean): void {
  settle();
  const d = doc.peek();
  if (w === d.w && h === d.h) return;
  const from = spare(d.w, d.h), big = spare(Math.max(w, d.w), Math.max(h, d.h)), to = spare(w, h);
  const k = scale ? Math.min(w / d.w, h / d.h) : 1;
  const ox = (w - d.w * k) / 2, oy = (h - d.h * k) / 2;
  const x = scale ? ox : Math.round(ox), y = scale ? oy : Math.round(oy);
  const cels = new Map<string, Cel>();
  for (const c of d.cels.values()) {
    from.load(c.tiles);
    const b = from.bounds(false), tiles = new Map<number, Tile>();
    if (b) {
      from.lift(b, false, false);
      big.floatPixels(b.w, b.h).set(from.floatPixels(b.w, b.h));
      big.x.setDirect(1);
      big.wipe(false);
      big.place(b.w, b.h, [1 / k, 0, -b.x - x / k, 0, 1 / k, -b.y - y / k, 0, 0, 1], [0, 0, w - 1, h - 1], false);
      for (let r = 0; r < h; r++) {
        const o = big.work + r * big.stride * 4;
        to.u8.set(big.u8.subarray(o, o + w * 4), to.refPtr + r * to.stride * 4);
      }
      for (let i = 0; i < to.tx * to.ty; i++) {
        const t = to.packTile(FROM_REF, i);
        if (t) tiles.set(i, t);
      }
    }
    cels.set(c.id, { id: c.id, tiles });
  }
  const next = { ...d, w, h, cels, camera: refit(d, w, h, k, x, y) };
  engine.setup(w, h);
  gpu.resize(w, h);
  hasSelection.value = false;
  gpu.setSelection(null);
  clearHistory(); // older steps are in the old page's tile grid
  show(next);
  hooks.sent?.(d, next);
}
