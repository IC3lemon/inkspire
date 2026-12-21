// Tile codec. A 64×64 premultiplied RGBA tile becomes a few hundred bytes, fast enough to
// run on every pen lift. Colour is predicted from alpha (inked lines are one colour with a
// varying alpha), which turns three of the four planes into zeros; an LZ pass eats the rest.
//
//   [1, r, g, b, a]            solid
//   [2, r, g, b, lz…]          predicted planes, compressed
//   [3, r, g, b, 16384 bytes]  predicted planes, raw
import { TILE, TILE_BYTES, planes, hash } from "./mem";

const PX: i32 = TILE * TILE;

@inline function mul255(a: u32, b: u32): u32 {
  const t = a * b + 128;
  return (t + (t >> 8)) >> 8;
}

/** returns the encoded length, or 0 when the tile is fully transparent */
export function encodeTile(src: usize, stride: i32, dst: usize): i32 {
  const first = load<u32>(src);
  let same = true;
  let best: u32 = 0;
  let bestA: u32 = 0;
  for (let y = 0; y < TILE && (same || bestA < 255); y++) {
    let p = src + <usize>(y * stride);
    for (let x = 0; x < TILE; x++, p += 4) {
      const v = load<u32>(p);
      if (v != first) same = false;
      if (v >>> 24 > bestA) {
        bestA = v >>> 24;
        best = v;
      }
    }
  }
  if (same) {
    if (first == 0) return 0;
    store<u8>(dst, 1);
    store<u32>(dst + 1, first);
    return 5;
  }
  let cr: u32 = best & 255, cg: u32 = (best >> 8) & 255, cb: u32 = (best >> 16) & 255;
  if (bestA > 0 && bestA < 255) {
    cr = min<u32>(255, (cr * 255 + (bestA >> 1)) / bestA);
    cg = min<u32>(255, (cg * 255 + (bestA >> 1)) / bestA);
    cb = min<u32>(255, (cb * 255 + (bestA >> 1)) / bestA);
  }
  let o = planes;
  for (let y = 0; y < TILE; y++) {
    let p = src + <usize>(y * stride);
    for (let x = 0; x < TILE; x++, p += 4, o++) {
      const v = load<u32>(p);
      const a = v >>> 24;
      store<u8>(o, <u8>((v & 255) - mul255(cr, a)));
      store<u8>(o + PX, <u8>(((v >> 8) & 255) - mul255(cg, a)));
      store<u8>(o + PX * 2, <u8>(((v >> 16) & 255) - mul255(cb, a)));
      store<u8>(o + PX * 3, <u8>a);
    }
  }
  store<u8>(dst, 2);
  store<u8>(dst + 1, <u8>cr);
  store<u8>(dst + 2, <u8>cg);
  store<u8>(dst + 3, <u8>cb);
  const n = lzEncode(planes, TILE_BYTES, dst + 4, TILE_BYTES);
  if (n > 0) return n + 4;
  store<u8>(dst, 3);
  memory.copy(dst + 4, planes, <usize>TILE_BYTES);
  return TILE_BYTES + 4;
}

export function decodeTile(src: usize, len: i32, dst: usize, stride: i32): void {
  const kind = load<u8>(src);
  if (kind == 1) {
    const v = load<u32>(src + 1);
    const q = i32x4.splat(v);
    for (let y = 0; y < TILE; y++) {
      const p = dst + <usize>(y * stride);
      for (let x = 0; x < TILE * 4; x += 16) v128.store(p + <usize>x, q);
    }
    return;
  }
  let o = planes;
  if (kind == 2) lzDecode(src + 4, len - 4, planes, TILE_BYTES);
  else o = src + 4;
  const cr: u32 = load<u8>(src + 1), cg: u32 = load<u8>(src + 2), cb: u32 = load<u8>(src + 3);
  for (let y = 0; y < TILE; y++) {
    let p = dst + <usize>(y * stride);
    for (let x = 0; x < TILE; x++, p += 4, o++) {
      const a: u32 = load<u8>(o + PX * 3);
      if (a == 0 && load<u8>(o) == 0) {
        store<u32>(p, 0);
        continue;
      }
      const r = (load<u8>(o) + mul255(cr, a)) & 255;
      const g = (load<u8>(o + PX) + mul255(cg, a)) & 255;
      const b = (load<u8>(o + PX * 2) + mul255(cb, a)) & 255;
      store<u32>(p, r | (g << 8) | (b << 16) | (a << 24));
    }
  }
}

// ── byte-oriented LZ77 in the spirit of LZ4: token, literals, 16-bit offset, match length

function putLen(op: usize, n: i32): usize {
  while (n >= 255) {
    store<u8>(op++, 255);
    n -= 255;
  }
  store<u8>(op++, <u8>n);
  return op;
}

function lzEncode(src: usize, n: i32, dst: usize, cap: i32): i32 {
  memory.fill(hash, 0, 8192);
  let ip = 0, anchor = 0;
  let op = dst;
  const limit = n - 12;
  const opEnd = dst + <usize>(cap - 16);
  while (ip < limit) {
    const v = load<u32>(src + <usize>ip);
    const h = hash + <usize>(((v * 2654435761) >>> 20) << 1);
    const cand = <i32>load<u16>(h);
    store<u16>(h, <u16>ip);
    if (cand < ip && load<u32>(src + <usize>cand) == v) {
      let m = 4;
      const maxM = n - 5 - ip;
      while (m + 8 <= maxM && load<u64>(src + <usize>(ip + m)) == load<u64>(src + <usize>(cand + m))) m += 8;
      while (m < maxM && load<u8>(src + <usize>(ip + m)) == load<u8>(src + <usize>(cand + m))) m++;
      const lit = ip - anchor;
      if (op + <usize>(lit + lit / 255 + m / 255 + 8) > opEnd) return 0;
      const tok = op++;
      const ml = m - 4;
      store<u8>(tok, <u8>((min(lit, 15) << 4) | min(ml, 15)));
      if (lit >= 15) op = putLen(op, lit - 15);
      memory.copy(op, src + <usize>anchor, <usize>lit);
      op += <usize>lit;
      store<u16>(op, <u16>(ip - cand));
      op += 2;
      if (ml >= 15) op = putLen(op, ml - 15);
      ip += m;
      anchor = ip;
    } else {
      ip += 1 + ((ip - anchor) >> 6);
    }
  }
  const lit = n - anchor;
  if (op + <usize>(lit + lit / 255 + 8) > opEnd) return 0;
  store<u8>(op++, <u8>(min(lit, 15) << 4));
  if (lit >= 15) op = putLen(op, lit - 15);
  memory.copy(op, src + <usize>anchor, <usize>lit);
  op += <usize>lit;
  return <i32>(op - dst);
}

/** bounds-checked on both sides: tiles arrive over the network too */
function lzDecode(src: usize, n: i32, dst: usize, cap: i32): void {
  let ip = src;
  const end = src + <usize>n;
  let op = dst;
  const oend = dst + <usize>cap;
  while (ip < end) {
    const tok: i32 = load<u8>(ip++);
    let lit = tok >> 4;
    if (lit == 15) {
      let b: i32 = 255;
      while (b == 255 && ip < end) {
        b = load<u8>(ip++);
        lit += b;
      }
    }
    if (ip + <usize>lit > end || op + <usize>lit > oend) break;
    memory.copy(op, ip, <usize>lit);
    op += <usize>lit;
    ip += <usize>lit;
    if (ip + 2 > end) break;
    const off = <i32>load<u16>(ip);
    ip += 2;
    let ml = tok & 15;
    if (ml == 15) {
      let b: i32 = 255;
      while (b == 255 && ip < end) {
        b = load<u8>(ip++);
        ml += b;
      }
    }
    ml += 4;
    if (off == 0 || op - <usize>off < dst || op + <usize>ml > oend) break;
    if (off == 1) {
      memory.fill(op, load<u8>(op - 1), <usize>ml);
      op += <usize>ml;
    } else if (off >= 8) {
      const e = op + <usize>ml;
      while (op + 8 <= e) {
        store<u64>(op, load<u64>(op - <usize>off));
        op += 8;
      }
      while (op < e) {
        store<u8>(op, load<u8>(op - <usize>off));
        op++;
      }
    } else {
      const e = op + <usize>ml;
      while (op < e) {
        store<u8>(op, load<u8>(op - <usize>off));
        op++;
      }
    }
  }
  if (op < oend) memory.fill(op, 0, oend - op);
}
