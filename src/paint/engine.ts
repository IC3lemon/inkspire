// Typed shell around the WASM engine. One instance = one canvas-sized sheet being painted.
// The app keeps one for you and one for everyone else in the room.
import type { Tile, Tiles } from '../core/doc.ts';
import { NO_TILES } from '../core/doc.ts';
import type { TileOps } from '../core/patch.ts';

interface Exports {
  memory: WebAssembly.Memory;
  setup(w: number, h: number): void;
  setupBare(w: number, h: number): void;
  textureBytes(): number;
  ptr(which: number): number;
  tileCount(): number;
  strokeBegin(seed: number): void;
  strokePoint(x: number, y: number, p: number, tilt: number, azimuth: number): void;
  strokeEnd(): void;
  resolve(): number;
  commit(): number;
  revert(): void;
  setDirect(v: number): void;
  setColour(r: number, g: number, b: number, a: number, blend: number, sel: number): void;
  flood(x: number, y: number, tol: number, gap: number, grow: number): number;
  floodPaint(r: number, g: number, b: number, a: number, under: number, erase: number, sel: number): void;
  floodSelect(op: number): void;
  polyMask(n: number): void;
  polySelect(n: number, op: number): void;
  selectFill(v: number): void;
  selectInvert(): void;
  bounds(sel: number): number;
  lift(sel: number, cut: number): void;
  place(w: number, h: number, x0: number, y0: number, x1: number, y1: number, nearest: number): void;
  wipe(sel: number): void;
  copyBaseToRef(): void;
  pack(which: number, t: number): number;
  unpack(t: number, len: number): void;
  inflate(len: number): number;
  diffTile(a: number, b: number): number;
  mergeTile(a: number, d: number): number;
}

/** order matters: these are the f32 slots read by engine/stroke.ts */
const PARAMS = [
  'size', 'opacity', 'flow', 'hard', 'spacing', 'round', 'angle', 'angleMode', 'sizeMin', 'sizeGamma', 'flowMin', 'flowGamma',
  'scatter', 'jitSize', 'jitAngle', 'jitFlow', 'grain', 'grainScale', 'grainAmt', 'grainHard', 'grainLo', 'grainHi',
  'tip', 'tipHard', 'tipLo', 'tipHi', 'mode', 'wet', 'tiltSize', 'tiltFlow', 'rough', 'pickup', 'load',
] as const;
export type Param = (typeof PARAMS)[number];
export type BrushParams = Record<Param, number> & { count: number; dither: number };

export const MODE = { ink: 0, build: 1, wash: 2, mix: 3, smudge: 4, pixel: 5 } as const;
export const BLEND = { normal: 0, erase: 1, lock: 2, behind: 3 } as const;
export const SELECT = { replace: 0, add: 1, subtract: 2, intersect: 3 } as const;

export interface StrokeStyle {
  brush: BrushParams;
  rgb: readonly [number, number, number];
  blend: number;
  seed: number;
  /** offset into the paper, so every drawing is its own sheet */
  paper: number;
  /** bit 1 mirrors left/right, bit 2 top/bottom */
  sym: number;
  symX: number;
  symY: number;
  useSel: boolean;
}

export interface Box { x: number; y: number; w: number; h: number }

const BASE = 3, WORK = 4, REF = 9;
export const FROM_WORK = WORK, FROM_REF = REF, FROM_BASE = BASE;

export class Engine implements TileOps {
  readonly x: Exports;
  w = 0;
  h = 0;
  tx = 0;
  ty = 0;
  /** what is loaded on the sheet right now */
  loaded: Tiles = NO_TILES;
  u8!: Uint8Array<ArrayBuffer>;
  private f32!: Float32Array<ArrayBuffer>;
  private i32!: Int32Array<ArrayBuffer>;
  private p: number[] = [];

  constructor(module: WebAssembly.Module) {
    this.x = new WebAssembly.Instance(module, {}).exports as unknown as Exports;
  }

  /** `from`: take paper and brush-tip textures from an engine that already has them */
  setup(w: number, h: number, from?: Engine): void {
    from ? this.x.setupBare(w, h) : this.x.setup(w, h);
    this.w = w;
    this.h = h;
    this.tx = Math.ceil(w / 64);
    this.ty = Math.ceil(h / 64);
    this.loaded = NO_TILES;
    const b = this.x.memory.buffer as ArrayBuffer;
    this.u8 = new Uint8Array(b);
    this.f32 = new Float32Array(b);
    this.i32 = new Int32Array(b);
    this.p = Array.from({ length: 10 }, (_, i) => this.x.ptr(i));
    if (from) this.u8.set(from.u8.subarray(from.p[2], from.p[2] + from.x.textureBytes()), this.p[2]);
  }

  get stride(): number { return this.tx * 64; }
  get io(): number { return this.p[0]; }
  get work(): number { return this.p[WORK]; }
  get selPtr(): number { return this.p[6]; }
  get floatPtr(): number { return this.p[8]; }
  get refPtr(): number { return this.p[REF]; }
  grain(kind: number): Uint8Array { return this.u8.subarray(this.p[2] + kind * 262144, this.p[2] + (kind + 1) * 262144); }

  // ── sheets

  /** puts a drawing on the desk, touching only tiles that differ from what's already there */
  load(tiles: Tiles): void {
    if (tiles === this.loaded) return;
    for (const i of this.loaded.keys()) if (!tiles.has(i) && i < this.tx * this.ty) this.x.unpack(i, 0);
    const n = this.tx * this.ty;
    for (const [i, t] of tiles) {
      if (this.loaded.get(i) === t || i >= n) continue;
      this.u8.set(t, this.io);
      this.x.unpack(i, t.length);
    }
    this.loaded = tiles;
  }

  /** decodes one tile to a tight 64×64 RGBA block valid until the next call */
  inflate(t: Tile): Uint8Array<ArrayBuffer> {
    this.u8.set(t, this.io);
    const p = this.x.inflate(t.length);
    return this.u8.subarray(p, p + 16384);
  }

  packTile(from: number, i: number): Tile | null {
    const n = this.x.pack(from, i);
    return n ? this.u8.slice(this.io, this.io + n) : null;
  }

  // ── strokes

  begin(s: StrokeStyle): void {
    const o = this.p[1] >> 2, f = this.f32;
    PARAMS.forEach((k, i) => { f[o + i] = s.brush[k]; });
    f[o + 33] = s.blend;
    f[o + 34] = s.rgb[0];
    f[o + 35] = s.rgb[1];
    f[o + 36] = s.rgb[2];
    f[o + 37] = s.brush.count;
    f[o + 38] = s.paper & 511;
    f[o + 39] = (s.paper >> 9) & 511;
    f[o + 40] = s.sym;
    f[o + 41] = s.symX;
    f[o + 42] = s.symY;
    f[o + 43] = s.useSel ? 1 : 0;
    f[o + 44] = s.brush.dither;
    this.x.strokeBegin(s.seed | 0);
  }
  point(x: number, y: number, p: number, tilt: number, azimuth: number): void {
    this.x.strokePoint(x, y, p, tilt, azimuth);
  }
  end(): void { this.x.strokeEnd(); }

  /** brings the picture up to date and reports each tile that changed */
  resolve(each: (tile: number) => void): number {
    const n = this.x.resolve(), l = this.p[7] >> 2;
    for (let i = 0; i < n; i++) each(this.i32[l + i]);
    return n;
  }
  revert(): void { this.x.revert(); }

  /** keeps the stroke; returns only tiles whose pixels really changed */
  commit(): Map<number, Tile | null> {
    const n = this.x.commit(), l = this.p[7] >> 2;
    const ids = this.i32.slice(l, l + n);
    const out = new Map<number, Tile | null>();
    const now = new Map(this.loaded);
    for (const i of ids) {
      const t = this.packTile(BASE, i), old = this.loaded.get(i);
      if (old && t && equal(old, t)) continue;
      if (!old && !t) continue;
      out.set(i, t);
      t ? now.set(i, t) : now.delete(i);
    }
    if (out.size) this.loaded = now;
    return out;
  }

  // ── areas

  private points(pts: ArrayLike<number>): number {
    const n = Math.min(pts.length >> 1, 100000), o = this.io >> 2;
    for (let i = 0; i < n * 2; i++) this.f32[o + i] = pts[i];
    return n;
  }
  lassoFill(pts: ArrayLike<number>, rgb: readonly number[], a: number, blend: number, useSel: boolean): void {
    this.x.setColour(rgb[0], rgb[1], rgb[2], a, blend, useSel ? 1 : 0);
    this.x.polyMask(this.points(pts));
  }
  lassoSelect(pts: ArrayLike<number>, op: number): void { this.x.polySelect(this.points(pts), op); }

  bounds(useSel: boolean): Box | null {
    if (!this.x.bounds(useSel ? 1 : 0)) return null;
    const o = this.io >> 2;
    return { x: this.i32[o], y: this.i32[o + 1], w: this.i32[o + 2], h: this.i32[o + 3] };
  }
  /** lifts pixels into the float buffer; with `cut` they leave a hole behind */
  lift(b: Box, useSel: boolean, cut: boolean): void {
    this.i32.set([b.x, b.y, b.w, b.h], this.io >> 2);
    this.x.setDirect(1);
    this.x.lift(useSel ? 1 : 0, cut ? 1 : 0);
  }
  floatPixels(w: number, h: number): Uint8Array<ArrayBuffer> { return this.u8.subarray(this.floatPtr, this.floatPtr + w * h * 4); }
  /** `inv` maps page pixels to float pixels */
  place(w: number, h: number, inv: ArrayLike<number>, box: readonly [number, number, number, number], nearest: boolean): void {
    this.f32.set(inv, this.io >> 2);
    this.x.setDirect(1);
    this.x.place(w, h, box[0], box[1], box[2], box[3], nearest ? 1 : 0);
  }
  wipe(useSel: boolean): void {
    this.x.setDirect(1);
    this.x.wipe(useSel ? 1 : 0);
  }
  hasSelection(): boolean {
    const s = this.u8.subarray(this.selPtr, this.selPtr + this.stride * this.ty * 64);
    return s.some((v) => v > 0);
  }

  // ── tile arithmetic for patches

  diff(before: Tile | null, after: Tile | null): Uint8Array {
    if (before) this.u8.set(before, this.io);
    if (after) this.u8.set(after, this.io + 0x8000);
    const n = this.x.diffTile(before?.length ?? 0, after?.length ?? 0);
    return this.u8.slice(this.io + 0x20000, this.io + 0x20000 + n);
  }
  merge(cur: Tile | null, patch: Uint8Array): Tile | null {
    if (patch.length === 0) return null; // every pixel became transparent
    if (patch.length > 0x7fff) throw new Error('oversized tile');
    if (cur) this.u8.set(cur, this.io);
    this.u8.set(patch, this.io + 0x8000);
    const n = this.x.mergeTile(cur?.length ?? 0, patch.length);
    return n ? this.u8.slice(this.io + 0x20000, this.io + 0x20000 + n) : null;
  }
}

export function equal(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}
