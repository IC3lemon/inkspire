// The whole surface JS can see. Pointers cross the boundary; pixels never get copied twice.
import {
  allocStatics, allocCanvas, IO_BYTES, TILE_BYTES, GRAIN_N, GRAINS, TIP_N, TIPS, TX, TY, SW,
  io, brush, grains, base, work, mask, sel, flags, list, flo, ref, scratch,
} from "./mem";
import { buildTextures } from "./textures";
import { encodeTile, decodeTile } from "./codec";

export {
  strokeBegin, strokePoint, strokeEnd, resolve, commit, revert, setDirect, setColour,
} from "./stroke";
export {
  flood, floodPaint, floodSelect, polyMask, polySelect, selectFill, selectInvert, bounds, lift, place, wipe, copyBaseToRef,
} from "./region";

let ready = false;

export function setup(w: i32, h: i32): void {
  if (!ready) {
    allocStatics();
    // texture synthesis borrows a canvas-sized scratch area before any canvas exists
    allocCanvas(2048, 2048);
    buildTextures(scratch);
    ready = true;
  }
  allocCanvas(w, h);
}

/** for second engines: room for the textures without the work of making them — the caller copies them in */
export function setupBare(w: i32, h: i32): void {
  if (!ready) {
    allocStatics();
    ready = true;
  }
  allocCanvas(w, h);
}
export function textureBytes(): i32 { return GRAINS * GRAIN_N * GRAIN_N + TIPS * TIP_N * TIP_N; }

/** 0 io · 1 brush · 2 grain · 3 base · 4 work · 5 mask · 6 selection · 7 tile list · 8 float · 9 reference */
export function ptr(which: i32): usize {
  switch (which) {
    case 0: return io;
    case 1: return brush;
    case 2: return grains;
    case 3: return base;
    case 4: return work;
    case 5: return mask;
    case 6: return sel;
    case 7: return list;
    case 8: return flo;
    default: return ref;
  }
}
export function ioBytes(): i32 { return IO_BYTES; }
export function grainSize(): i32 { return GRAIN_N; }

@inline function tileAt(buf: usize, t: i32): usize {
  return buf + <usize>((((t / TX) << 6) * SW + ((t % TX) << 6)) << 2);
}

/** encode tile t of a canvas buffer to io; 0 = empty */
export function pack(which: i32, t: i32): i32 {
  return encodeTile(tileAt(ptr(which), t), SW * 4, io);
}

/** decode `len` bytes at io into tile t of the drawing (len 0 clears it) */
export function unpack(t: i32, len: i32): void {
  const b = tileAt(base, t), w = tileAt(work, t), st = SW * 4;
  if (len > 0) decodeTile(io, len, b, st);
  for (let y = 0; y < 64; y++) {
    const o = <usize>(y * st);
    if (len == 0) memory.fill(b + o, 0, 256);
    memory.copy(w + o, b + o, 256);
  }
  store<u8>(flags + <usize>t, 0);
}

/** decode `len` bytes at io to a tight 64×64 block; returns where it is */
export function inflate(len: i32): usize {
  const out = io + 0x10000;
  decodeTile(io, len, out, 256);
  return out;
}

// Network patches are tiles in which untouched pixels hold a value no real pixel can have
// (red without alpha), so two people drawing in the same tile never overwrite each other.
const KEEP: u32 = 1;

/** `a` bytes of the old tile at io, `b` bytes of the new one at io+32K → patch at io+128K */
export function diffTile(a: i32, b: i32): i32 {
  const A = io + 0x10000, B = io + 0x18000;
  if (a > 0) decodeTile(io, a, A, 256);
  else memory.fill(A, 0, TILE_BYTES);
  if (b > 0) decodeTile(io + 0x8000, b, B, 256);
  else memory.fill(B, 0, TILE_BYTES);
  for (let i: usize = 0; i < <usize>TILE_BYTES; i += 4) if (load<u32>(A + i) == load<u32>(B + i)) store<u32>(B + i, KEEP);
  return encodeTile(B, 256, io + 0x20000);
}

/** `a` bytes of the current tile at io, `d` bytes of a patch at io+32K → merged tile at io+128K */
export function mergeTile(a: i32, d: i32): i32 {
  const A = io + 0x10000, D = io + 0x18000;
  if (a > 0) decodeTile(io, a, A, 256);
  else memory.fill(A, 0, TILE_BYTES);
  decodeTile(io + 0x8000, d, D, 256);
  for (let i: usize = 0; i < <usize>TILE_BYTES; i += 4) {
    const v = load<u32>(D + i);
    if (v != KEEP) store<u32>(A + i, v);
  }
  return encodeTile(A, 256, io + 0x20000);
}

export function tileCount(): i32 { return TX * TY; }
