// Linear memory layout. Nothing here uses the AssemblyScript heap: every buffer is
// carved out of one bump region so a pixel is always a plain pointer + offset.

export const TILE: i32 = 64;
export const TILE_BYTES: i32 = TILE * TILE * 4;

export const GRAIN_N: i32 = 512; // paper textures are 512² and wrap
export const GRAINS: i32 = 5;
export const TIP_N: i32 = 128; // brush tip stamps are 128²
export const TIPS: i32 = 4;

/** canvas size in pixels */
export let W: i32 = 0;
export let H: i32 = 0;
/** canvas size in tiles, and the tile-aligned stride */
export let TX: i32 = 0;
export let TY: i32 = 0;
export let SW: i32 = 0;
export let SH: i32 = 0;

// ── fixed buffers (allocated once)
export let io: usize = 0; // codec in/out + anything JS wants to hand over
export const IO_BYTES: i32 = 1 << 20;
export let brush: usize = 0; // 64 × f32 brush parameters
export let grains: usize = 0;
export let tips: usize = 0;
export let lut: usize = 0; // 1025 × f32 mask → alpha curve
export let heads: usize = 0;
export let planes: usize = 0; // codec scratch
export let hash: usize = 0;

// ── per-canvas buffers
export let base: usize = 0; // the drawing as it was before this stroke
export let work: usize = 0; // the drawing including this stroke
export let mask: usize = 0; // u16 stroke coverage
export let sel: usize = 0; // u8 selection
export let flags: usize = 0; // u8 per tile: 1 = needs upload, 2 = touched by this stroke
export let list: usize = 0; // i32 tile list returned to JS
export let flo: usize = 0; // floating pixels being transformed / pasted
export let ref: usize = 0; // reference picture for fills
export let scratch: usize = 0; // f32 per pixel

let top: usize = 0;
let canvasStart: usize = 0;

function alloc(bytes: i32): usize {
  const p: usize = (top + 15) & ~15;
  top = p + (<usize>bytes);
  const need = <i32>((top + 0xffff) >>> 16);
  const have = memory.size();
  if (need > have) memory.grow(need - have);
  return p;
}

export function allocStatics(): void {
  top = __heap_base;
  io = alloc(IO_BYTES);
  brush = alloc(64 * 4);
  grains = alloc(GRAINS * GRAIN_N * GRAIN_N);
  tips = alloc(TIPS * TIP_N * TIP_N);
  lut = alloc(1026 * 4);
  heads = alloc(4096);
  planes = alloc(TILE_BYTES * 2);
  hash = alloc(4096 * 2);
  canvasStart = top;
}

export function allocCanvas(w: i32, h: i32): void {
  W = w;
  H = h;
  TX = (w + TILE - 1) / TILE;
  TY = (h + TILE - 1) / TILE;
  SW = TX * TILE;
  SH = TY * TILE;
  const px = SW * SH;
  top = canvasStart;
  base = alloc(px * 4);
  work = alloc(px * 4);
  mask = alloc(px * 2);
  sel = alloc(px);
  flags = alloc(TX * TY);
  list = alloc(TX * TY * 4 + 16);
  flo = alloc(px * 4);
  ref = alloc(px * 4);
  scratch = alloc(px * 4 + SH * 4 + 64);
  memory.fill(base, 0, <usize>(px * 4));
  memory.fill(work, 0, <usize>(px * 4));
  memory.fill(mask, 0, <usize>(px * 2));
  memory.fill(sel, 0, <usize>px);
  memory.fill(flags, 0, <usize>(TX * TY));
}

/** flag every tile overlapping the pixel box (inclusive) */
export function markBox(x0: i32, y0: i32, x1: i32, y1: i32, bits: u8): void {
  if (x0 < 0) x0 = 0;
  if (y0 < 0) y0 = 0;
  if (x1 >= W) x1 = W - 1;
  if (y1 >= H) y1 = H - 1;
  if (x1 < x0 || y1 < y0) return;
  const tx0 = x0 >> 6, tx1 = x1 >> 6, ty1 = y1 >> 6;
  for (let ty = y0 >> 6; ty <= ty1; ty++) {
    let p = flags + <usize>(ty * TX + tx0);
    for (let tx = tx0; tx <= tx1; tx++, p++) store<u8>(p, load<u8>(p) | bits);
  }
}
