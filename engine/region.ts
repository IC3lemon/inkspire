// Everything that works on areas instead of strokes: bucket fill, lasso, selection,
// lifting pixels off the page and putting them back somewhere else.
import { W, H, SW, SH, TX, TY, io, base, work, mask, sel, flags, flo, ref, scratch, markBox } from "./mem";

const WHITE: u8 = 0, IN: u8 = 1, SPILL: u8 = 2;

@inline function absdiff(a: i32, b: i32): i32 {
  return a > b ? a - b : b - a;
}

// ── bucket ──────────────────────────────────────────────────────────────────────────────────

let x0r: i32 = 0, y0r: i32 = 0, x1r: i32 = 0, y1r: i32 = 0; // region bounds

/**
 * Floods `ref` from (x, y) into the u8 plane at `scratch` (1 = area, 2 = grown under the lines).
 * `gap` seals openings in the line art up to that many pixels wide: the walls are thickened,
 * the thinner room is flooded, and the result grows back to the real walls.
 */
export function flood(x: i32, y: i32, tol: i32, gap: i32, grow: i32): bool {
  if (x < 0 || y < 0 || x >= W || y >= H) return false;
  const n = SW * SH;
  const region = scratch, wall = scratch + <usize>n, near = scratch + <usize>(n * 2), temp = scratch + <usize>(n * 3);
  memory.fill(region, WHITE, <usize>n);
  const s = load<u32>(ref + <usize>((y * SW + x) << 2));
  const sr = <i32>(s & 255), sg = <i32>((s >> 8) & 255), sb = <i32>((s >> 16) & 255), sa = <i32>(s >>> 24);
  for (let j = 0; j < H; j++) {
    let p = ref + <usize>((j * SW) << 2), w = wall + <usize>(j * SW);
    for (let i = 0; i < W; i++, p += 4, w++) {
      const v = load<u32>(p);
      let d = 0;
      if (v != s) {
        d = absdiff(<i32>(v & 255), sr);
        d = max(d, absdiff(<i32>((v >> 8) & 255), sg));
        d = max(d, absdiff(<i32>((v >> 16) & 255), sb));
        d = max(d, absdiff(<i32>(v >>> 24), sa));
      }
      store<u8>(w, d > tol ? 1 : 0);
    }
  }
  let block = wall;
  const g = (gap + 1) >> 1;
  if (g > 0) {
    distanceTo(wall, near, g);
    if (load<u8>(near + <usize>(y * SW + x)) == 0) block = near;
  }
  spread(region, block, x, y);
  if (block == near) for (let k = 0; k <= g; k++) dilate(region, temp, wall, IN, (k & 1) == 0);
  for (let k = 0; k < grow; k++) dilate(region, temp, 0, SPILL, (k & 1) == 0);
  return true;
}

/** out = 1 wherever a wall is within `r` pixels */
function distanceTo(wall: usize, out: usize, r: i32): void {
  const lim = r * 3;
  for (let pass = 0; pass < 2; pass++) {
    for (let jj = 0; jj < H; jj++) {
      const j = pass == 0 ? jj : H - 1 - jj, dj = pass == 0 ? -1 : 1;
      const row = out + <usize>(j * SW), prev = row + <usize>(dj * SW), edge = jj == 0;
      for (let ii = 0; ii < W; ii++) {
        const i = pass == 0 ? ii : W - 1 - ii;
        let d: i32 = pass == 0 ? (load<u8>(wall + <usize>(j * SW + i)) ? 0 : 250) : <i32>load<u8>(row + <usize>i);
        if (ii > 0) d = min(d, <i32>load<u8>(row + <usize>(i + dj)) + 3);
        if (!edge) {
          d = min(d, <i32>load<u8>(prev + <usize>i) + 3);
          if (i > 0) d = min(d, <i32>load<u8>(prev + <usize>(i - 1)) + 4);
          if (i < W - 1) d = min(d, <i32>load<u8>(prev + <usize>(i + 1)) + 4);
        }
        store<u8>(row + <usize>i, <u8>min(d, 250));
      }
    }
  }
  for (let j = 0; j < H; j++) {
    let p = out + <usize>(j * SW);
    for (let i = 0; i < W; i++, p++) store<u8>(p, <i32>load<u8>(p) <= lim ? 1 : 0);
  }
}

/** span-filling flood; the stack lives in the floating-pixel buffer, which is idle during a fill */
function spread(region: usize, block: usize, x: i32, y: i32): void {
  let sp = 0;
  const cap = SW * SH - 4;
  store<u32>(flo, (<u32>y << 16) | <u32>x);
  sp = 1;
  x0r = x; x1r = x; y0r = y; y1r = y;
  while (sp > 0) {
    sp--;
    const v = load<u32>(flo + (<usize>sp << 2));
    const j = <i32>(v >>> 16);
    let i = <i32>(v & 0xffff);
    const rr = region + <usize>(j * SW), bb = block + <usize>(j * SW);
    if (load<u8>(rr + <usize>i) || load<u8>(bb + <usize>i)) continue;
    while (i > 0 && !load<u8>(bb + <usize>(i - 1)) && !load<u8>(rr + <usize>(i - 1))) i--;
    if (i < x0r) x0r = i;
    if (j < y0r) y0r = j;
    if (j > y1r) y1r = j;
    let up = false, dn = false;
    for (; i < W && !load<u8>(bb + <usize>i) && !load<u8>(rr + <usize>i); i++) {
      store<u8>(rr + <usize>i, IN);
      if (j > 0) {
        const open = !load<u8>(bb - <usize>SW + <usize>i) && !load<u8>(rr - <usize>SW + <usize>i);
        if (open && !up && sp < cap) { store<u32>(flo + (<usize>sp << 2), (<u32>(j - 1) << 16) | <u32>i); sp++; }
        up = open;
      }
      if (j < H - 1) {
        const open = !load<u8>(bb + <usize>(SW + i)) && !load<u8>(rr + <usize>(SW + i));
        if (open && !dn && sp < cap) { store<u32>(flo + (<usize>sp << 2), (<u32>(j + 1) << 16) | <u32>i); sp++; }
        dn = open;
      }
    }
    if (i - 1 > x1r) x1r = i - 1;
  }
}

function dilate(region: usize, temp: usize, walls: usize, value: u8, diagonal: bool): void {
  x0r = max(0, x0r - 1); y0r = max(0, y0r - 1); x1r = min(W - 1, x1r + 1); y1r = min(H - 1, y1r + 1);
  for (let j = y0r; j <= y1r; j++)
    memory.copy(temp + <usize>(j * SW + x0r), region + <usize>(j * SW + x0r), <usize>(x1r - x0r + 1));
  for (let j = y0r; j <= y1r; j++) {
    for (let i = x0r; i <= x1r; i++) {
      const o = <usize>(j * SW + i), p = temp + o;
      if (load<u8>(p) || (walls && load<u8>(walls + o))) continue;
      let hit = (i > x0r && load<u8>(p - 1)) || (i < x1r && load<u8>(p + 1)) ||
        (j > y0r && load<u8>(p - <usize>SW)) || (j < y1r && load<u8>(p + <usize>SW));
      if (!hit && diagonal)
        hit = (i > x0r && j > y0r && load<u8>(p - <usize>SW - 1)) || (i < x1r && j > y0r && load<u8>(p - <usize>SW + 1)) ||
          (i > x0r && j < y1r && load<u8>(p + <usize>SW - 1)) || (i < x1r && j < y1r && load<u8>(p + <usize>SW + 1));
      if (hit) store<u8>(region + o, value);
    }
  }
}

/** 3×3 coverage, so a filled shape has a soft edge instead of stairs */
@inline function soft(p: usize, i: i32, j: i32): i32 {
  let c = 0;
  for (let b = -1; b <= 1; b++)
    for (let a = -1; a <= 1; a++) {
      const x = i + a, y = j + b;
      c += x < 0 || y < 0 || x >= W || y >= H || load<u8>(p + <usize>(b * SW + a)) ? 1 : 0;
    }
  return c;
}

/** paints the flooded region. With `under`, the part grown beneath line art goes behind it. */
export function floodPaint(r: f32, g: f32, b: f32, a: f32, under: bool, erase: bool, useSel: bool): void {
  markBox(x0r, y0r, x1r, y1r, 3);
  const C = f32x4(r, g, b, 255);
  for (let j = y0r; j <= y1r; j++) {
    for (let i = x0r; i <= x1r; i++) {
      const o = <usize>(j * SW + i), p = scratch + o, v = load<u8>(p);
      if (v == 0) continue;
      let k: f32 = a * <f32>soft(p, i, j) * <f32>(1.0 / 9.0);
      if (useSel) k *= <f32>load<u8>(sel + o) * <f32>(1.0 / 255.0);
      if (k <= 0) continue;
      const q = work + (o << 2);
      const D = f32x4.convert_i32x4_u(i32x4.extend_low_i16x8_u(i16x8.extend_low_i8x16_u(v128.load32_zero(q))));
      let out: v128;
      if (erase) out = f32x4.mul(D, f32x4.splat(1 - k));
      else if (under && v == SPILL) out = f32x4.add(D, f32x4.mul(C, f32x4.splat(k * (1 - f32x4.extract_lane(D, 3) * <f32>(1.0 / 255.0)))));
      else out = f32x4.add(D, f32x4.mul(f32x4.sub(C, D), f32x4.splat(k)));
      const t = i32x4.trunc_sat_f32x4_u(f32x4.add(out, f32x4.splat(0.5)));
      const s = i16x8.narrow_i32x4_u(t, t);
      v128.store32_lane(q, i8x16.narrow_i16x8_u(s, s), 0);
    }
  }
}

export function floodSelect(op: i32): void {
  if (op == 0) memory.fill(sel, 0, <usize>(SW * SH));
  for (let j = 0; j < H; j++)
    for (let i = 0; i < W; i++) {
      const o = <usize>(j * SW + i);
      combine(sel + o, load<u8>(scratch + o) ? <u8>((soft(scratch + o, i, j) * 255) / 9) : 0, op);
    }
}

@inline function combine(p: usize, v: u8, op: i32): void {
  const o = load<u8>(p);
  if (op == 2) store<u8>(p, <u8>((<u32>o * (255 - <u32>v)) / 255));
  else if (op == 3) store<u8>(p, min(o, v));
  else store<u8>(p, max(o, v));
}

// ── polygons ────────────────────────────────────────────────────────────────────────────────

let px0: i32 = 0, py0: i32 = 0, px1: i32 = 0, py1: i32 = 0;

/** exact-area scan conversion of the n points at `io` (x,y f32 pairs) into signed coverage deltas */
function scan(n: i32): void {
  const st = SW + 1;
  memory.fill(scratch, 0, <usize>(st * SH * 4));
  let mnx: f32 = 1e9, mny: f32 = 1e9, mxx: f32 = -1e9, mxy: f32 = -1e9;
  for (let i = 0; i < n; i++) {
    const x = load<f32>(io + <usize>(i << 3)), y = load<f32>(io + <usize>(i << 3), 4);
    mnx = min(mnx, x); mny = min(mny, y); mxx = max(mxx, x); mxy = max(mxy, y);
  }
  px0 = max(0, <i32>Mathf.floor(mnx)); py0 = max(0, <i32>Mathf.floor(mny));
  px1 = min(W - 1, <i32>Mathf.ceil(mxx)); py1 = min(H - 1, <i32>Mathf.ceil(mxy));
  for (let i = 0; i < n; i++) {
    const a = io + <usize>(i << 3), b = io + <usize>(((i + 1) % n) << 3);
    edge(load<f32>(a), load<f32>(a, 4), load<f32>(b), load<f32>(b, 4), st);
  }
}

@inline function bump(i: i32, v: f32): void {
  const p = scratch + (<usize>i << 2);
  store<f32>(p, load<f32>(p) + v);
}

function edge(ax: f32, ay: f32, bx: f32, by: f32, st: i32): void {
  if (ay == by) return;
  let dir: f32 = 1;
  if (ay > by) {
    dir = -1;
    let t = ax; ax = bx; bx = t;
    t = ay; ay = by; by = t;
  }
  if (by <= 0 || ay >= <f32>H) return;
  const dxdy = (bx - ax) / (by - ay);
  let x = ax;
  if (ay < 0) x -= ay * dxdy;
  const yEnd = min(H, <i32>Mathf.ceil(by));
  for (let y = max(0, <i32>ay); y < yEnd; y++) {
    const dy: f32 = min<f32>(<f32>(y + 1), by) - max<f32>(<f32>y, ay);
    const xn = x + dxdy * dy;
    const d: f32 = dy * dir;
    const l = max<f32>(0, min<f32>(<f32>W, min<f32>(x, xn))), r = max<f32>(0, min<f32>(<f32>W, max<f32>(x, xn)));
    x = xn;
    if (l >= <f32>W) continue;
    const row = y * st, lf = Mathf.floor(l), li = <i32>lf, rc = Mathf.ceil(r), ri = <i32>rc;
    if (ri <= li + 1) {
      const m: f32 = 0.5 * (l + r) - lf;
      bump(row + li, d - d * m);
      bump(row + li + 1, d * m);
    } else {
      const s = <f32>1 / (r - l), f0 = l - lf, a0: f32 = 0.5 * s * (1 - f0) * (1 - f0), f1 = r - rc + 1, am: f32 = 0.5 * s * f1 * f1;
      bump(row + li, d * a0);
      if (ri == li + 2) bump(row + li + 1, d * (1 - a0 - am));
      else {
        const a1 = s * (1.5 - f0);
        bump(row + li + 1, d * (a1 - a0));
        for (let i = li + 2; i < ri - 1; i++) bump(row + i, d * s);
        bump(row + ri - 1, d * (1 - (a1 + <f32>(ri - li - 3) * s) - am));
      }
      bump(row + ri, d * am);
    }
  }
}

export function polyMask(n: i32): void {
  scan(n);
  if (px1 < px0 || py1 < py0) return;
  markBox(px0, py0, px1, py1, 3);
  for (let y = py0; y <= py1; y++) {
    let acc: f32 = 0;
    for (let x = 0; x <= px1; x++) {
      acc += load<f32>(scratch + (<usize>(y * (SW + 1) + x) << 2));
      const c = min<f32>(1, Mathf.abs(acc));
      if (c > 0.001) store<u16>(mask + (<usize>(y * SW + x) << 1), <u16>(c * 65535 + 0.5));
    }
  }
}

export function polySelect(n: i32, op: i32): void {
  scan(n);
  if (op == 0) memory.fill(sel, 0, <usize>(SW * SH));
  for (let y = 0; y < H; y++) {
    let acc: f32 = 0;
    for (let x = 0; x < W; x++) {
      acc += load<f32>(scratch + (<usize>(y * (SW + 1) + x) << 2));
      combine(sel + <usize>(y * SW + x), <u8>(min<f32>(1, Mathf.abs(acc)) * 255), op);
    }
  }
}

// ── selection ───────────────────────────────────────────────────────────────────────────────

export function selectFill(v: i32): void {
  memory.fill(sel, <u8>v, <usize>(SW * SH));
}
export function selectInvert(): void {
  for (let i = 0; i < SW * SH; i += 16) v128.store(sel + <usize>i, v128.not(v128.load(sel + <usize>i)));
}

/** bounds of drawn (and, optionally, selected) pixels → 4 × i32 at io; false when empty */
export function bounds(useSel: bool): bool {
  let ax = W, ay = H, bx = -1, by = -1;
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const o = <usize>(y * SW + x);
      if (load<u8>(work + (o << 2), 3) == 0 || (useSel && load<u8>(sel + o) == 0)) continue;
      if (x < ax) ax = x;
      if (x > bx) bx = x;
      if (y < ay) ay = y;
      by = y;
    }
  }
  store<i32>(io, ax); store<i32>(io, ay, 4); store<i32>(io, bx - ax + 1, 8); store<i32>(io, by - ay + 1, 12);
  return bx >= 0;
}

/** copies the box at io to `flo` (tightly packed, weighted by selection); optionally cuts it out */
export function lift(useSel: bool, cut: bool): void {
  const ax = load<i32>(io), ay = load<i32>(io, 4), w = load<i32>(io, 8), h = load<i32>(io, 12);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const o = <usize>((y + ay) * SW + x + ax), q = flo + (<usize>(y * w + x) << 2), p = work + (o << 2);
      const v = load<u32>(p), s: u32 = useSel ? <u32>load<u8>(sel + o) : 255;
      if (s == 255) {
        store<u32>(q, v);
        if (cut) store<u32>(p, 0);
      } else if (s == 0) store<u32>(q, 0);
      else {
        const t = scale(v, s);
        store<u32>(q, t);
        if (cut) store<u32>(p, sub(v, t));
      }
    }
  }
  if (cut) markBox(ax, ay, ax + w - 1, ay + h - 1, 3);
}

@inline function scale(v: u32, s: u32): u32 {
  return (((v & 255) * s + 127) / 255) | ((((v >> 8) & 255) * s + 127) / 255) << 8 |
    ((((v >> 16) & 255) * s + 127) / 255) << 16 | (((v >>> 24) * s + 127) / 255) << 24;
}
@inline function sub(a: u32, b: u32): u32 {
  return ((a & 255) - (b & 255)) | (((a >> 8) & 255) - ((b >> 8) & 255)) << 8 |
    (((a >> 16) & 255) - ((b >> 16) & 255)) << 16 | ((a >>> 24) - (b >>> 24)) << 24;
}

let fw: i32 = 0, fh: i32 = 0;

@inline function texel(x: i32, y: i32): v128 {
  if (x < 0 || y < 0 || x >= fw || y >= fh) return f32x4.splat(0);
  return f32x4.convert_i32x4_u(i32x4.extend_low_i16x8_u(i16x8.extend_low_i8x16_u(v128.load32_zero(flo + (<usize>(y * fw + x) << 2)))));
}
@inline function lerp(a: v128, b: v128, t: f32): v128 {
  return f32x4.add(a, f32x4.mul(f32x4.sub(b, a), f32x4.splat(t)));
}
function bilinear(u: f32, v: f32): v128 {
  u -= 0.5; v -= 0.5;
  const fx = Mathf.floor(u), fy = Mathf.floor(v), x = <i32>fx, y = <i32>fy;
  return lerp(lerp(texel(x, y), texel(x + 1, y), u - fx), lerp(texel(x, y + 1), texel(x + 1, y + 1), u - fx), v - fy);
}
@inline function cr0(t: f32): f32 { return t * (-0.5 + t * (1 - 0.5 * t)); }
@inline function cr1(t: f32): f32 { return 1 + t * t * (-2.5 + 1.5 * t); }
/** Catmull-Rom, which keeps rotated line art noticeably crisper than bilinear */
function bicubic(u: f32, v: f32): v128 {
  u -= 0.5; v -= 0.5;
  const fx = Mathf.floor(u), fy = Mathf.floor(v), x = <i32>fx, y = <i32>fy, tx = u - fx, ty = v - fy;
  const a = cr0(tx), b = cr1(tx), c = cr1(1 - tx), d = cr0(1 - tx);
  let out = f32x4.splat(0);
  for (let j = -1; j <= 2; j++) {
    const w = j == -1 ? cr0(ty) : j == 0 ? cr1(ty) : j == 1 ? cr1(1 - ty) : cr0(1 - ty);
    let r = f32x4.mul(texel(x - 1, y + j), f32x4.splat(a));
    r = f32x4.add(r, f32x4.mul(texel(x, y + j), f32x4.splat(b)));
    r = f32x4.add(r, f32x4.mul(texel(x + 1, y + j), f32x4.splat(c)));
    r = f32x4.add(r, f32x4.mul(texel(x + 2, y + j), f32x4.splat(d)));
    out = f32x4.add(out, f32x4.mul(r, f32x4.splat(w)));
  }
  const al = min<f32>(255, max<f32>(0, f32x4.extract_lane(out, 3)));
  return f32x4.max(f32x4.splat(0), f32x4.min(f32x4.replace_lane(out, 3, al), f32x4.splat(al)));
}

/**
 * Draws the w×h floating pixels onto `work` through the inverse homography at io (9 × f32,
 * page → float). `box` limits the area. Shrinking supersamples, so reduced drawings stay clean.
 */
export function place(w: i32, h: i32, bx0: i32, by0: i32, bx1: i32, by1: i32, nearest: bool): void {
  fw = w;
  fh = h;
  const a = load<f32>(io), b = load<f32>(io, 4), c = load<f32>(io, 8), d = load<f32>(io, 12), e = load<f32>(io, 16),
    f = load<f32>(io, 20), g = load<f32>(io, 24), hh = load<f32>(io, 28), i9 = load<f32>(io, 32);
  bx0 = max(0, bx0); by0 = max(0, by0); bx1 = min(W - 1, bx1); by1 = min(H - 1, by1);
  if (bx1 < bx0 || by1 < by0) return;
  markBox(bx0, by0, bx1, by1, 3);
  for (let y = by0; y <= by1; y++) {
    for (let x = bx0; x <= bx1; x++) {
      const X = <f32>x + 0.5, Y = <f32>y + 0.5;
      const q = <f32>1 / (g * X + hh * Y + i9);
      const u = (a * X + b * Y + c) * q, v = (d * X + e * Y + f) * q;
      // local footprint of this pixel in the source, for shrink supersampling
      const ux = (a - g * u) * q, vx = (d - g * v) * q, uy = (b - hh * u) * q, vy = (e - hh * v) * q;
      const foot = Mathf.sqrt(max(ux * ux + vx * vx, uy * uy + vy * vy));
      if (u < -2 - foot || v < -2 - foot || u > <f32>w + 2 + foot || v > <f32>h + 2 + foot) continue;
      let s: v128;
      if (nearest) s = texel(<i32>Mathf.floor(u), <i32>Mathf.floor(v));
      else if (foot <= 1.25) s = bicubic(u, v);
      else {
        const n = min(8, <i32>Mathf.ceil(foot));
        const k: f32 = <f32>1 / <f32>n;
        s = f32x4.splat(0);
        for (let j = 0; j < n; j++)
          for (let i = 0; i < n; i++) {
            const ox = (<f32>i + 0.5) * k - 0.5, oy = (<f32>j + 0.5) * k - 0.5;
            s = f32x4.add(s, bilinear(u + ux * ox + uy * oy, v + vx * ox + vy * oy));
          }
        s = f32x4.mul(s, f32x4.splat(k * k));
      }
      const sa = f32x4.extract_lane(s, 3);
      if (sa < 0.4) continue;
      const p = work + (<usize>(y * SW + x) << 2);
      const D = f32x4.convert_i32x4_u(i32x4.extend_low_i16x8_u(i16x8.extend_low_i8x16_u(v128.load32_zero(p))));
      const o = f32x4.add(s, f32x4.mul(D, f32x4.splat(1 - sa * <f32>(1.0 / 255.0))));
      const t = i32x4.trunc_sat_f32x4_u(f32x4.add(o, f32x4.splat(0.5)));
      const r = i16x8.narrow_i32x4_u(t, t);
      v128.store32_lane(p, i8x16.narrow_i16x8_u(r, r), 0);
    }
  }
}

/** wipes the drawing (or just its selected part) */
export function wipe(useSel: bool): void {
  for (let t = 0; t < TX * TY; t++) {
    const tx = (t % TX) << 6, ty = (t / TX) << 6;
    let hit = false;
    for (let y = ty; y < ty + 64; y++) {
      for (let x = tx; x < tx + 64; x++) {
        const o = <usize>(y * SW + x), p = work + (o << 2), v = load<u32>(p);
        if (v == 0) continue;
        const s: u32 = useSel ? <u32>load<u8>(sel + o) : 255;
        if (s == 0) continue;
        store<u32>(p, s == 255 ? 0 : sub(v, scale(v, s)));
        hit = true;
      }
    }
    if (hit) store<u8>(flags + <usize>t, 3);
  }
}

export function copyBaseToRef(): void {
  memory.copy(ref, base, <usize>(SW * SH * 4));
}
