// The brush. Pen samples go in, a centripetal spline is walked at sub-pixel steps, and marks
// land in one of two places:
//   · a 16-bit coverage mask (ink, pencil, airbrush, marker…) that is later composited over
//     the untouched drawing — so one stroke never darkens itself unless the brush asks to
//   · the drawing itself (paint mixing, smudge), which needs to read wet colour back
import {
  W, H, SW, TX, TY, GRAIN_N, TIP_N,
  brush, grains, tips, lut, heads, base, work, mask, sel, flags, list, scratch, markBox,
} from "./mem";
import { rnd, seed } from "./textures";

// parameter slots — mirrored by PARAMS in src/paint/engine.ts
const SIZE = 0, OPACITY = 1, FLOW = 2, HARD = 3, SPACING = 4, ROUND = 5, ANGLE = 6, ANGLE_MODE = 7,
  SIZE_MIN = 8, SIZE_GAMMA = 9, FLOW_MIN = 10, FLOW_GAMMA = 11, SCATTER = 12, J_SIZE = 13, J_ANGLE = 14,
  J_FLOW = 15, GRAIN = 16, GRAIN_SCALE = 17, GRAIN_AMT = 18, GRAIN_HARD = 19, GRAIN_D0 = 20, GRAIN_D1 = 21,
  TIP = 22, TIP_HARD = 23, TIP_D0 = 24, TIP_D1 = 25, MODE = 26, WET = 27, TILT_SIZE = 28, TILT_FLOW = 29,
  ROUGH = 30, PICKUP = 31, LOAD = 32, BLEND = 33, CR = 34, CG = 35, CB = 36, COUNT = 37, GX = 38, GY = 39,
  SYM = 40, SYM_X = 41, SYM_Y = 42, USE_SEL = 43, DITHER = 44;

const M_INK = 0, M_BUILD = 1, M_WASH = 2, M_MIX = 3, M_SMUDGE = 4, M_PIXEL = 5;
const BL_NORMAL = 0, BL_ERASE = 1, BL_LOCK = 2, BL_BEHIND = 3;

@inline function P(i: i32): f32 {
  return load<f32>(brush + (<usize>i << 2));
}
@inline function clamp01(v: f32): f32 {
  return max<f32>(0, min<f32>(1, v));
}

let size: f32 = 0, opacity: f32 = 1, flow: f32 = 1, hard: f32 = 1, spacing: f32 = 0.1, roundness: f32 = 1;
let angle: f32 = 0, angleMode: i32 = 0, sizeMin: f32 = 0, sizeGamma: f32 = 1, flowMin: f32 = 1, flowGamma: f32 = 1;
let scatter: f32 = 0, jSize: f32 = 0, jAngle: f32 = 0, jFlow: f32 = 0;
let grain: i32 = -1, grainPtr: usize = 0, gScale: f32 = 1, gAmt: f32 = 0, gK: f32 = 1, gD0: f32 = 0, gD1: f32 = 1;
let tip: i32 = -1, tipPtr: usize = 0, tipK: f32 = 1, tipD0: f32 = 1, tipD1: f32 = 1;
let mode: i32 = 0, tiltSize: f32 = 0, tiltFlow: f32 = 0, rough: f32 = 0, pickup: f32 = 0, loadRate: f32 = 1;
let blend: i32 = 0, cr: f32 = 0, cg: f32 = 0, cb: f32 = 0, count: i32 = 1, gx: f32 = 0, gy: f32 = 0;
let sym: i32 = 0, symX: f32 = 0, symY: f32 = 0, useSel: bool = false, dither: f32 = 0;
let direct: bool = false;
let useLut: bool = false;

@unmanaged class Head {
  n: i32;
  x0: f32; y0: f32; p0: f32; t0: f32; a0: f32;
  x1: f32; y1: f32; p1: f32; t1: f32; a1: f32;
  x2: f32; y2: f32; p2: f32; t2: f32; a2: f32;
  x3: f32; y3: f32; p3: f32; t3: f32; a3: f32;
  rem: f32; // distance left until the next dab
  lx: f32; ly: f32; lp: f32; lt: f32; la: f32; // last emitted position
  dx: f32; dy: f32; // smoothed travel direction
  r: f32; g: f32; b: f32; // colour currently on the brush (mixing)
  fresh: i32;
}

@inline function head(i: i32): Head {
  return changetype<Head>(heads + <usize>(i * 256));
}

export function strokeBegin(s: u32): void {
  seed(s);
  size = max<f32>(0.1, P(SIZE)); opacity = P(OPACITY); flow = P(FLOW); hard = clamp01(P(HARD));
  spacing = max<f32>(0.01, P(SPACING)); roundness = max<f32>(0.03, P(ROUND)); angle = P(ANGLE);
  angleMode = <i32>P(ANGLE_MODE); sizeMin = P(SIZE_MIN); sizeGamma = P(SIZE_GAMMA);
  flowMin = P(FLOW_MIN); flowGamma = P(FLOW_GAMMA); scatter = P(SCATTER);
  jSize = P(J_SIZE); jAngle = P(J_ANGLE); jFlow = P(J_FLOW);
  grain = <i32>P(GRAIN); gScale = P(GRAIN_SCALE); gAmt = P(GRAIN_AMT); gK = 1 + P(GRAIN_HARD) * 14;
  gD0 = P(GRAIN_D0); gD1 = P(GRAIN_D1);
  if (gAmt <= 0 && P(ROUGH) <= 0) grain = -1;
  grainPtr = grains + <usize>(max(0, grain) * GRAIN_N * GRAIN_N);
  tip = <i32>P(TIP); tipK = 1 + P(TIP_HARD) * 10; tipD0 = P(TIP_D0); tipD1 = P(TIP_D1);
  tipPtr = tips + <usize>(max(0, tip) * TIP_N * TIP_N);
  mode = <i32>P(MODE); tiltSize = P(TILT_SIZE); tiltFlow = P(TILT_FLOW); rough = P(ROUGH);
  pickup = P(PICKUP); loadRate = P(LOAD); blend = <i32>P(BLEND);
  cr = P(CR); cg = P(CG); cb = P(CB); count = max(1, <i32>P(COUNT)); gx = P(GX); gy = P(GY);
  sym = mode == M_SMUDGE ? 0 : <i32>P(SYM); symX = P(SYM_X); symY = P(SYM_Y);
  useSel = P(USE_SEL) > 0; dither = P(DITHER);
  direct = mode == M_MIX || mode == M_SMUDGE;
  buildWetCurve(P(WET));
  memory.fill(heads, 0, 1024);
}

/**
 * Watercolour edge: pigment is carried outwards as a wash dries, so middling coverage (the rim
 * of a soft mark) ends up darker than the middle of the pool.
 */
function buildWetCurve(w: f32): void {
  useLut = w > 0;
  if (!useLut) return;
  for (let i = 0; i <= 1025; i++) {
    const m: f32 = min<f32>(1, <f32>i / 1024);
    const rise = clamp01(m / 0.3);
    const rim = Mathf.exp(-((m - 0.34) * (m - 0.34)) / (2 * 0.11 * 0.11));
    const wet = rise * rise * (3 - 2 * rise) * 0.5 + rim * 0.5;
    store<f32>(lut + (<usize>i << 2), m * (1 - w) + wet * w);
  }
}

export function strokePoint(x: f32, y: f32, p: f32, tilt: f32, azimuth: f32): void {
  push(head(0), x, y, p, tilt, azimuth);
  const pi: f32 = 3.14159265;
  if (sym & 1) push(head(1), 2 * symX - x, y, p, tilt, pi - azimuth);
  if (sym & 2) push(head(2), x, 2 * symY - y, p, tilt, -azimuth);
  if ((sym & 3) == 3) push(head(3), 2 * symX - x, 2 * symY - y, p, tilt, pi + azimuth);
}

export function strokeEnd(): void {
  finish(head(0));
  if (sym & 1) finish(head(1));
  if (sym & 2) finish(head(2));
  if ((sym & 3) == 3) finish(head(3));
}

function push(h: Head, x: f32, y: f32, p: f32, t: f32, a: f32): void {
  if (h.n == 0) {
    h.x1 = x; h.y1 = y; h.p1 = p; h.t1 = t; h.a1 = a;
    h.lx = x; h.ly = y; h.lp = p; h.lt = t; h.la = a;
    h.r = cr; h.g = cg; h.b = cb;
    h.fresh = 1;
    h.n = 1;
    if (mode == M_INK) {
      const r = radius(p, t);
      capsule(x, y, r, x, y, r, flowAt(p, t), p);
    } else if (mode == M_PIXEL) {
      pixelLine(x, y, x, y, radius(p, t), flowAt(p, t));
    } else if (angleMode != 1) {
      dabs(h, x, y, p, t, a);
      h.rem = step(p, t);
    }
    return;
  }
  if (h.n == 1) {
    h.x2 = x; h.y2 = y; h.p2 = p; h.t2 = t; h.a2 = a;
    h.x0 = h.x1; h.y0 = h.y1;
    h.n = 2;
    return;
  }
  h.x3 = x; h.y3 = y; h.p3 = p; h.t3 = t; h.a3 = a;
  segment(h);
  h.x0 = h.x1; h.y0 = h.y1; h.p0 = h.p1;
  h.x1 = h.x2; h.y1 = h.y2; h.p1 = h.p2; h.t1 = h.t2; h.a1 = h.a2;
  h.x2 = x; h.y2 = y; h.p2 = p; h.t2 = t; h.a2 = a;
}

function finish(h: Head): void {
  if (h.n == 1) {
    if (angleMode == 1 && mode != M_INK && mode != M_PIXEL) {
      h.dx = 1;
      dabs(h, h.x1, h.y1, h.p1, h.t1, h.a1);
    }
  } else if (h.n >= 2) {
    h.x3 = h.x2; h.y3 = h.y2;
    segment(h);
  }
  h.n = 0;
}

@inline function dist(ax: f32, ay: f32, bx: f32, by: f32): f32 {
  return Mathf.sqrt((bx - ax) * (bx - ax) + (by - ay) * (by - ay));
}

/** draws P1→P2 of the four held points as a centripetal Catmull-Rom arc (via its Bézier form) */
function segment(h: Head): void {
  const chord = dist(h.x1, h.y1, h.x2, h.y2);
  if (chord < 1e-4) return;
  const d1 = Mathf.sqrt(dist(h.x0, h.y0, h.x1, h.y1)), d2 = Mathf.sqrt(chord), d3 = Mathf.sqrt(dist(h.x2, h.y2, h.x3, h.y3));
  let ax = h.x1, ay = h.y1, bx = h.x2, by = h.y2;
  if (d1 > 1e-3) {
    const k: f32 = 2 * d1 * d1 + 3 * d1 * d2 + d2 * d2, q = <f32>1 / (<f32>3 * d1 * (d1 + d2));
    ax = (d1 * d1 * h.x2 - d2 * d2 * h.x0 + k * h.x1) * q;
    ay = (d1 * d1 * h.y2 - d2 * d2 * h.y0 + k * h.y1) * q;
  }
  if (d3 > 1e-3) {
    const k: f32 = 2 * d3 * d3 + 3 * d3 * d2 + d2 * d2, q = <f32>1 / (<f32>3 * d3 * (d3 + d2));
    bx = (d3 * d3 * h.x1 - d2 * d2 * h.x3 + k * h.x2) * q;
    by = (d3 * d3 * h.y1 - d2 * d2 * h.y3 + k * h.y2) * q;
  }
  const poly = dist(h.x1, h.y1, ax, ay) + dist(ax, ay, bx, by) + dist(bx, by, h.x2, h.y2);
  const r = radius((h.p1 + h.p2) * 0.5, (h.t1 + h.t2) * 0.5);
  const st = mode == M_INK ? min<f32>(6, max<f32>(0.75, r * 0.25)) : min<f32>(3, max<f32>(0.75, r * 0.2));
  const n = max(1, min(4096, <i32>Mathf.ceil(poly / st)));
  let da = h.a2 - h.a1;
  if (da > 3.14159265) da -= 6.2831853;
  if (da < -3.14159265) da += 6.2831853;
  for (let i = 1; i <= n; i++) {
    const t = <f32>i / <f32>n, s = <f32>1 - t;
    const k0 = s * s * s, k1 = <f32>3 * s * s * t, k2 = <f32>3 * s * t * t, k3 = t * t * t;
    advance(
      h,
      k0 * h.x1 + k1 * ax + k2 * bx + k3 * h.x2,
      k0 * h.y1 + k1 * ay + k2 * by + k3 * h.y2,
      h.p1 + (h.p2 - h.p1) * t,
      h.t1 + (h.t2 - h.t1) * t,
      h.a1 + da * t,
    );
  }
}

@inline function radius(p: f32, t: f32): f32 {
  const k = sizeMin >= 1 ? <f32>1 : sizeMin + (1 - sizeMin) * Mathf.pow(clamp01(p), sizeGamma);
  return size * 0.5 * k * (1 + tiltSize * t);
}
@inline function flowAt(p: f32, t: f32): f32 {
  const k = flowMin >= 1 ? <f32>1 : flowMin + (1 - flowMin) * Mathf.pow(clamp01(p), flowGamma);
  return clamp01(flow * k * (1 - tiltFlow * t));
}
@inline function step(p: f32, t: f32): f32 {
  return max<f32>(mode == M_SMUDGE ? 1 : 0.5, radius(p, t) * 2 * spacing);
}

function advance(h: Head, x: f32, y: f32, p: f32, t: f32, a: f32): void {
  const ox = h.lx, oy = h.ly, op = h.lp, ot = h.lt, oa = h.la;
  const len = dist(ox, oy, x, y);
  if (len > 1e-5) {
    const k = (h.dx == 0 && h.dy == 0) ? <f32>1 : min<f32>(1, len / max<f32>(1, size * 0.2));
    h.dx += ((x - ox) / len - h.dx) * k;
    h.dy += ((y - oy) / len - h.dy) * k;
  }
  if (mode == M_INK) {
    capsule(ox, oy, radius(op, ot), x, y, radius(p, t), flowAt(p, t), p);
  } else if (mode == M_PIXEL) {
    pixelLine(ox, oy, x, y, radius(p, t), flowAt(p, t));
  } else {
    let pos: f32 = 0;
    while (h.rem <= len - pos) {
      pos += h.rem;
      const f = len > 1e-5 ? pos / len : <f32>1;
      const pp = op + (p - op) * f, tt = ot + (t - ot) * f;
      dabs(h, ox + (x - ox) * f, oy + (y - oy) * f, pp, tt, oa + (a - oa) * f);
      h.rem = step(pp, tt);
    }
    h.rem -= len - pos;
  }
  h.lx = x; h.ly = y; h.lp = p; h.lt = t; h.la = a;
}

function dabs(h: Head, x: f32, y: f32, p: f32, t: f32, a: f32): void {
  for (let i = 0; i < count; i++) {
    let r = radius(p, t), f = flowAt(p, t), cx = x, cy = y, an = angle;
    if (angleMode == 1) an += Mathf.atan2(h.dy, h.dx);
    else if (angleMode == 2) an += a;
    else if (angleMode == 3) an += rnd() * 6.2831853;
    if (jSize > 0) r *= 1 - jSize * rnd();
    if (jFlow > 0) f *= 1 - jFlow * rnd();
    if (jAngle > 0) an += (rnd() - 0.5) * 6.2831853 * jAngle;
    if (scatter > 0) {
      const q = rnd() * 6.2831853, m = Mathf.sqrt(rnd()) * scatter * size * 0.5;
      cx += Mathf.cos(q) * m;
      cy += Mathf.sin(q) * m;
    }
    if (r < 0.6) { // sub-pixel marks fade instead of vanishing
      f *= (r / 0.6) * (r / 0.6);
      r = 0.6;
    }
    if (f <= 0.0005) continue;
    const depth = gD0 + (gD1 - gD0) * p, td = tipD0 + (tipD1 - tipD0) * p;
    if (mode == M_SMUDGE) smudge(h, cx, cy, r, f);
    else if (mode == M_MIX) mix(h, cx, cy, r, an, f, depth, td);
    else if (grain < 0 && tip < 0 && roundness >= 0.99) roundDab(cx, cy, r, f);
    else shapedDab(cx, cy, r, max<f32>(0.6, r * roundness), an, f, depth, td);
  }
}

// ── samplers ────────────────────────────────────────────────────────────────────────────────

@inline function grainAt(x: i32, y: i32): f32 {
  const k = 1.0 / 255.0;
  if (gScale == 1) {
    const ix = (x + <i32>gx) & (GRAIN_N - 1), iy = (y + <i32>gy) & (GRAIN_N - 1);
    return <f32>load<u8>(grainPtr + <usize>(iy * GRAIN_N + ix)) * <f32>k;
  }
  const u = (<f32>x + gx) * gScale, v = (<f32>y + gy) * gScale;
  const fu = Mathf.floor(u), fv = Mathf.floor(v), tu = u - fu, tv = v - fv;
  const x0 = <i32>fu & (GRAIN_N - 1), x1 = (x0 + 1) & (GRAIN_N - 1);
  const y0 = (<i32>fv & (GRAIN_N - 1)) * GRAIN_N, y1 = ((<i32>fv + 1) & (GRAIN_N - 1)) * GRAIN_N;
  const a = <f32>load<u8>(grainPtr + <usize>(y0 + x0)), b = <f32>load<u8>(grainPtr + <usize>(y0 + x1));
  const c = <f32>load<u8>(grainPtr + <usize>(y1 + x0)), d = <f32>load<u8>(grainPtr + <usize>(y1 + x1));
  return ((a + (b - a) * tu) * (1 - tv) + (c + (d - c) * tu) * tv) * <f32>k;
}

/** how much pigment this spot of the paper takes when `depth` of its tooth is being touched */
@inline function grainTake(x: i32, y: i32, depth: f32): f32 {
  return 1 - gAmt + gAmt * clamp01((grainAt(x, y) - 1 + depth) * gK + 0.5 * min<f32>(1, depth * 4));
}

@inline function tipAt(u: f32, v: f32): f32 {
  const fx = (u * 0.5 + 0.5) * <f32>(TIP_N - 2), fy = (v * 0.5 + 0.5) * <f32>(TIP_N - 2);
  if (fx < 0 || fy < 0 || fx >= <f32>(TIP_N - 1) || fy >= <f32>(TIP_N - 1)) return 0;
  const ix = <i32>fx, iy = <i32>fy, tu = fx - <f32>ix, tv = fy - <f32>iy;
  const p = tipPtr + <usize>(iy * TIP_N + ix);
  const a = <f32>load<u8>(p), b = <f32>load<u8>(p, 1), c = <f32>load<u8>(p, 128), d = <f32>load<u8>(p, 129);
  return ((a + (b - a) * tu) * (1 - tv) + (c + (d - c) * tu) * tv) * <f32>(1.0 / 255.0);
}

@inline function deposit(m: usize, s: f32): void {
  const o = <f32>load<u16>(m);
  const v = mode == M_WASH ? max<f32>(o, s * 65535) : o + (65535 - o) * s;
  store<u16>(m, <u16>(v + 0.5));
}

// ── marks on the coverage mask ──────────────────────────────────────────────────────────────

function roundDab(cx: f32, cy: f32, r: f32, f: f32): void {
  const R = r + 1;
  const x0 = max(0, <i32>Mathf.floor(cx - R)) & ~3, x1 = min(W - 1, <i32>Mathf.ceil(cx + R));
  const y0 = max(0, <i32>Mathf.floor(cy - R)), y1 = min(H - 1, <i32>Mathf.ceil(cy + R));
  if (x1 < x0 || y1 < y0) return;
  markBox(x0, y0, x1, y1, 3);
  const ir = f32x4.splat(<f32>1 / r), lim = f32x4.splat(1 + 0.5 / r), iw = f32x4.splat(<f32>1 / max<f32>(1 - hard, <f32>1 / r));
  const zero = f32x4.splat(0), one = f32x4.splat(1), two = f32x4.splat(2), three = f32x4.splat(3);
  const full = f32x4.splat(65535), ff = f32x4.splat(f), half = f32x4.splat(0.5);
  const lane = f32x4(0.5, 1.5, 2.5, 3.5);
  const wash = mode == M_WASH;
  for (let y = y0; y <= y1; y++) {
    const dy = <f32>y + 0.5 - cy, dy2 = f32x4.splat(dy * dy);
    let m = mask + <usize>((y * SW + x0) << 1);
    for (let x = x0; x <= x1; x += 4, m += 8) {
      const dx = f32x4.add(f32x4.splat(<f32>x - cx), lane);
      const d = f32x4.mul(f32x4.sqrt(f32x4.add(f32x4.mul(dx, dx), dy2)), ir);
      const t = f32x4.min(one, f32x4.max(zero, f32x4.mul(f32x4.sub(lim, d), iw)));
      if (!v128.any_true(t)) continue;
      const s = f32x4.mul(f32x4.mul(f32x4.mul(t, t), f32x4.sub(three, f32x4.mul(two, t))), ff);
      const o = f32x4.convert_i32x4_u(v128.load16x4_u(m));
      const v = wash ? f32x4.max(o, f32x4.mul(s, full)) : f32x4.add(o, f32x4.mul(f32x4.sub(full, o), s));
      const q = i32x4.trunc_sat_f32x4_u(f32x4.add(v, half));
      v128.store64_lane(m, i16x8.narrow_i32x4_u(q, q), 0);
    }
  }
}

function shapedDab(cx: f32, cy: f32, rx: f32, ry: f32, an: f32, f: f32, depth: f32, td: f32): void {
  const R = max(rx, ry) + 1;
  const x0 = max(0, <i32>Mathf.floor(cx - R)), x1 = min(W - 1, <i32>Mathf.ceil(cx + R));
  const y0 = max(0, <i32>Mathf.floor(cy - R)), y1 = min(H - 1, <i32>Mathf.ceil(cy + R));
  if (x1 < x0 || y1 < y0) return;
  markBox(x0, y0, x1, y1, 3);
  const ca = Mathf.cos(an), sa = Mathf.sin(an), irx = <f32>1 / rx, iry = <f32>1 / ry, rm = min(rx, ry);
  const lim: f32 = 1 + 0.5 / rm, lim2 = lim * lim, iw: f32 = <f32>1 / max<f32>(1 - hard, <f32>1 / rm);
  const du = ca * irx, dv = -sa * iry;
  for (let y = y0; y <= y1; y++) {
    const dy = <f32>y + 0.5 - cy, dx = <f32>x0 + 0.5 - cx;
    let u = (dx * ca + dy * sa) * irx, v = (dy * ca - dx * sa) * iry;
    let m = mask + <usize>((y * SW + x0) << 1);
    for (let x = x0; x <= x1; x++, m += 2, u += du, v += dv) {
      const q2 = u * u + v * v;
      if (q2 >= lim2) continue;
      const t = min<f32>(1, (lim - Mathf.sqrt(q2)) * iw);
      let s = t * t * (3 - 2 * t) * f;
      if (tip >= 0) s *= clamp01((tipAt(u, v) - 1 + td) * tipK);
      if (grain >= 0) s *= grainTake(x, y, depth);
      if (s > 0) deposit(m, s);
    }
  }
}

/** one tapered stretch of ink: exact distance to a capsule, so edges have no beading at any size */
function capsule(ax: f32, ay: f32, ra: f32, bx: f32, by: f32, rb: f32, f: f32, p: f32): void {
  let k = f;
  const ravg = (ra + rb) * 0.5;
  if (ravg < 0.5) k *= ravg / 0.5;
  ra = max<f32>(0.5, ra);
  rb = max<f32>(0.5, rb);
  const w = max<f32>(1, (1 - hard) * 2 * ravg);
  const R = max(ra, rb) + w * 0.5 + 1 + (rough > 0 ? rough : 0);
  const x0 = max(0, <i32>Mathf.floor(min(ax, bx) - R)) & ~3, x1 = min(W - 1, <i32>Mathf.ceil(max(ax, bx) + R));
  const y0 = max(0, <i32>Mathf.floor(min(ay, by) - R)), y1 = min(H - 1, <i32>Mathf.ceil(max(ay, by) + R));
  if (x1 < x0 || y1 < y0) return;
  markBox(x0, y0, x1, y1, 3);
  const vx = bx - ax, vy = by - ay, vv = vx * vx + vy * vy, inv = vv > 1e-8 ? <f32>1 / vv : <f32>0, dr = rb - ra, iw = <f32>1 / w;

  if (grain >= 0) {
    const depth = gD0 + (gD1 - gD0) * p, rg = min<f32>(rough, ravg * 0.9);
    for (let y = y0; y <= y1; y++) {
      const py = <f32>y + 0.5 - ay;
      let m = mask + <usize>((y * SW + x0) << 1);
      for (let x = x0; x <= x1; x++, m += 2) {
        const px = <f32>x + 0.5 - ax;
        const h = clamp01((px * vx + py * vy) * inv);
        const ex = px - vx * h, ey = py - vy * h;
        let d = Mathf.sqrt(ex * ex + ey * ey) - (ra + dr * h);
        if (d > w * 0.5 + rg) continue;
        if (rg > 0) d += (0.5 - grainAt(x, y)) * rg;
        let c = clamp01(0.5 - d * iw) * k;
        if (gAmt > 0) c *= grainTake(x, y, depth);
        const q = <u16>(c * 65535);
        if (q > load<u16>(m)) store<u16>(m, q);
      }
    }
    return;
  }

  const Vx = f32x4.splat(vx), Vy = f32x4.splat(vy), I = f32x4.splat(inv), Ra = f32x4.splat(ra), Dr = f32x4.splat(dr);
  const Iw = f32x4.splat(iw), zero = f32x4.splat(0), one = f32x4.splat(1), half = f32x4.splat(0.5), K = f32x4.splat(k * 65535);
  const lane = f32x4(0.5, 1.5, 2.5, 3.5);
  for (let y = y0; y <= y1; y++) {
    const Py = f32x4.splat(<f32>y + 0.5 - ay), PyVy = f32x4.mul(Py, Vy);
    let m = mask + <usize>((y * SW + x0) << 1);
    for (let x = x0; x <= x1; x += 4, m += 8) {
      const Px = f32x4.add(f32x4.splat(<f32>x - ax), lane);
      const h = f32x4.min(one, f32x4.max(zero, f32x4.mul(f32x4.add(f32x4.mul(Px, Vx), PyVy), I)));
      const ex = f32x4.sub(Px, f32x4.mul(Vx, h)), ey = f32x4.sub(Py, f32x4.mul(Vy, h));
      const d = f32x4.sub(f32x4.sqrt(f32x4.add(f32x4.mul(ex, ex), f32x4.mul(ey, ey))), f32x4.add(Ra, f32x4.mul(Dr, h)));
      const c = f32x4.min(one, f32x4.max(zero, f32x4.sub(half, f32x4.mul(d, Iw))));
      if (!v128.any_true(c)) continue;
      const q = i32x4.trunc_sat_f32x4_u(f32x4.mul(c, K));
      const n = i16x8.max_u(i16x8.narrow_i32x4_u(q, q), v128.load64_zero(m));
      v128.store64_lane(m, n, 0);
    }
  }
}

function pixelLine(ax: f32, ay: f32, bx: f32, by: f32, r: f32, f: f32): void {
  const n = max(1, <i32>(r * 2 + 0.5)), o = (n - 1) >> 1;
  const steps = max(1, <i32>Mathf.ceil(max(Mathf.abs(bx - ax), Mathf.abs(by - ay))));
  const v = <u16>(clamp01(f) * 65535);
  for (let i = 0; i <= steps; i++) {
    const t = <f32>i / <f32>steps;
    const cx = <i32>Mathf.floor(ax + (bx - ax) * t) - o, cy = <i32>Mathf.floor(ay + (by - ay) * t) - o;
    markBox(cx, cy, cx + n - 1, cy + n - 1, 3);
    for (let y = max(0, cy); y < min(H, cy + n); y++)
      for (let x = max(0, cx); x < min(W, cx + n); x++) {
        const m = mask + <usize>((y * SW + x) << 1);
        if (v > load<u16>(m)) store<u16>(m, v);
      }
  }
}

// ── marks straight onto the drawing ─────────────────────────────────────────────────────────

let nz: u32 = 1;
@inline function noise(): f32 {
  nz = nz * 1664525 + 1013904223;
  return <f32>(nz >>> 16) * <f32>(1.0 / 65536.0) - 0.5;
}

@inline function loadPx(p: usize): v128 {
  return f32x4.convert_i32x4_u(i32x4.extend_low_i16x8_u(i16x8.extend_low_i8x16_u(v128.load32_zero(p))));
}
@inline function storePx(p: usize, v: v128): void {
  const i = i32x4.trunc_sat_f32x4_u(f32x4.add(v, f32x4.splat(0.5)));
  const s = i16x8.narrow_i32x4_u(i, i);
  v128.store32_lane(p, i8x16.narrow_i16x8_u(s, s), 0);
}
/** keeps premultiplied colour ≤ alpha after noisy rounding */
@inline function capped(v: v128): v128 {
  return f32x4.min(v, f32x4.splat(f32x4.extract_lane(v, 3)));
}

function mix(h: Head, cx: f32, cy: f32, r: f32, an: f32, f: f32, depth: f32, td: f32): void {
  const rx = r, ry = max<f32>(0.6, r * roundness), R = r + 1;
  const x0 = max(0, <i32>Mathf.floor(cx - R)), x1 = min(W - 1, <i32>Mathf.ceil(cx + R));
  const y0 = max(0, <i32>Mathf.floor(cy - R)), y1 = min(H - 1, <i32>Mathf.ceil(cy + R));
  if (x1 < x0 || y1 < y0) return;
  markBox(x0, y0, x1, y1, 3);

  // what colour is already under the brush?
  let sr: f32 = 0, sg: f32 = 0, sb: f32 = 0, sa: f32 = 0, n: f32 = 0;
  const st = max(1, <i32>(r * 0.2)), r2 = r * r * 0.8;
  for (let y = y0; y <= y1; y += st) {
    for (let x = x0; x <= x1; x += st) {
      const dx = <f32>x + 0.5 - cx, dy = <f32>y + 0.5 - cy;
      if (dx * dx + dy * dy > r2) continue;
      const v = load<u32>(work + <usize>((y * SW + x) << 2));
      // averaged as squares: closer to how light mixes, so blends don't go muddy
      const a = <f32>(v >>> 24);
      if (a > 0) {
        const q: f32 = <f32>1 / a;
        const R0 = <f32>(v & 255), G0 = <f32>((v >> 8) & 255), B0 = <f32>((v >> 16) & 255);
        sr += R0 * R0 * q; sg += G0 * G0 * q; sb += B0 * B0 * q;
        sa += a;
      }
      n += 255;
    }
  }
  if (sa > 0) {
    const pick = pickup * (sa / n);
    h.r = blendSq(h.r, 255 * Mathf.sqrt(sr / sa), pick);
    h.g = blendSq(h.g, 255 * Mathf.sqrt(sg / sa), pick);
    h.b = blendSq(h.b, 255 * Mathf.sqrt(sb / sa), pick);
  }
  h.r = blendSq(h.r, cr, loadRate);
  h.g = blendSq(h.g, cg, loadRate);
  h.b = blendSq(h.b, cb, loadRate);

  const ca = Mathf.cos(an), sn = Mathf.sin(an), irx = <f32>1 / rx, iry = <f32>1 / ry, rm = min(rx, ry);
  const lim: f32 = 1 + 0.5 / rm, lim2 = lim * lim, iw: f32 = <f32>1 / max<f32>(1 - hard, <f32>1 / rm);
  const du = ca * irx, dv = -sn * iry;
  const C = f32x4(h.r, h.g, h.b, 255);
  f *= opacity;
  for (let y = y0; y <= y1; y++) {
    const dy = <f32>y + 0.5 - cy, dx = <f32>x0 + 0.5 - cx;
    let u = (dx * ca + dy * sn) * irx, v = (dy * ca - dx * sn) * iry;
    let p = work + <usize>((y * SW + x0) << 2);
    for (let x = x0; x <= x1; x++, p += 4, u += du, v += dv) {
      const q2 = u * u + v * v;
      if (q2 >= lim2) continue;
      const t = min<f32>(1, (lim - Mathf.sqrt(q2)) * iw);
      let s = t * t * (3 - 2 * t) * f;
      if (tip >= 0) s *= clamp01((tipAt(u, v) - 1 + td) * tipK);
      if (grain >= 0) s *= grainTake(x, y, depth);
      if (useSel) s *= <f32>load<u8>(sel + <usize>(y * SW + x)) * <f32>(1.0 / 255.0);
      if (s < 0.002) continue;
      const D = loadPx(p);
      let c = C;
      if (blend == BL_LOCK) {
        const a = f32x4.extract_lane(D, 3);
        if (a == 0) continue;
        c = f32x4.mul(C, f32x4.splat(a * <f32>(1.0 / 255.0)));
      }
      const o = f32x4.add(f32x4.add(D, f32x4.mul(f32x4.sub(c, D), f32x4.splat(s))), f32x4.splat(noise()));
      storePx(p, capped(blend == BL_LOCK ? f32x4.replace_lane(o, 3, f32x4.extract_lane(D, 3)) : o));
    }
  }
}

@inline function blendSq(a: f32, b: f32, t: f32): f32 {
  return Mathf.sqrt(a * a + (b * b - a * a) * t);
}

/** finger-smudge: carries a float copy of what is under the tip and lays it back down as it moves */
function smudge(h: Head, cx: f32, cy: f32, r: f32, f: f32): void {
  const cap = <i32>(Mathf.sqrt(<f32>(SW * H) / 4) * 0.5) - 3;
  const R = min(cap, <i32>Mathf.ceil(size * 0.5 * (1 + tiltSize)) + 1), n = 2 * R + 1;
  r = min<f32>(r, <f32>R);
  const ix = <i32>Mathf.floor(cx), iy = <i32>Mathf.floor(cy);
  const strength = clamp01(f * opacity), keep = f32x4.splat(1 - pickup);
  const lim: f32 = 1 + 0.5 / r, iw: f32 = <f32>1 / max<f32>(1 - hard, <f32>1 / r), ir = <f32>1 / r;
  const first = h.fresh == 1;
  h.fresh = 0;
  if (!first) markBox(ix - R, iy - R, ix + R, iy + R, 3);
  for (let j = 0; j < n; j++) {
    const y = iy - R + j;
    let q = scratch + <usize>((j * n) << 4);
    const dy = <f32>y + 0.5 - cy;
    const inY = y >= 0 && y < H;
    for (let i = 0; i < n; i++, q += 16) {
      const x = ix - R + i;
      if (!inY || x < 0 || x >= W) {
        if (first) v128.store(q, f32x4.splat(0));
        continue;
      }
      const p = work + <usize>((y * SW + x) << 2);
      const c = loadPx(p);
      if (first) {
        v128.store(q, c);
        continue;
      }
      const b = v128.load(q);
      const dx = <f32>x + 0.5 - cx;
      const d = Mathf.sqrt(dx * dx + dy * dy) * ir;
      if (d < lim) {
        const t = min<f32>(1, (lim - d) * iw);
        let s = t * t * (3 - 2 * t) * strength;
        if (useSel) s *= <f32>load<u8>(sel + <usize>(y * SW + x)) * <f32>(1.0 / 255.0);
        if (s > 0.002) {
          const diff = f32x4.sub(b, c);
          if (v128.any_true(diff)) {
            const o = f32x4.add(f32x4.add(c, f32x4.mul(diff, f32x4.splat(s))), f32x4.splat(noise()));
            const lo = f32x4.max(o, f32x4.splat(0));
            storePx(p, capped(blend == BL_LOCK ? f32x4.replace_lane(lo, 3, f32x4.extract_lane(c, 3)) : lo));
          }
        }
      }
      v128.store(q, f32x4.add(c, f32x4.mul(f32x4.sub(b, c), keep)));
    }
  }
}

// ── compositing the mask over the drawing ───────────────────────────────────────────────────

/** recomposites every stale tile; leaves their indices in `list` and returns how many */
export function resolve(): i32 {
  let n = 0;
  const tiles = TX * TY;
  for (let t = 0; t < tiles; t++) {
    const p = flags + <usize>t, f = load<u8>(p);
    if ((f & 1) == 0) continue;
    if (!direct) compose(t);
    store<u8>(p, f & ~1);
    store<i32>(list + (<usize>n << 2), t);
    n++;
  }
  return n;
}

@inline function mul255(a: u32, b: u32): u32 {
  const t = a * b + 128;
  return (t + (t >> 8)) >> 8;
}

function compose(t: i32): void {
  const tx = (t % TX) << 6, ty = (t / TX) << 6;
  const R = <u32>cr, G = <u32>cg, B = <u32>cb;
  const C = f32x4(cr, cg, cb, 255), one = f32x4.splat(1), k255: f32 = 1.0 / 255.0, kM: f32 = 1.0 / 65535.0;
  for (let y = ty; y < ty + 64; y++) {
    let m = mask + <usize>((y * SW + tx) << 1);
    let o = <usize>((y * SW + tx) << 2);
    for (let x = tx; x < tx + 64; x += 8, m += 16, o += 32) {
      if (!v128.any_true(v128.load(m))) continue;
      for (let i = 0; i < 8; i++) {
        const mv = load<u16>(m + <usize>(i << 1));
        if (mv == 0) continue;
        let a: f32 = useLut ? load<f32>(lut + (<usize>(mv >> 6) << 2)) * opacity : <f32>mv * kM * opacity;
        if (useSel) a *= <f32>load<u8>(sel + <usize>(y * SW + x + i)) * k255;
        const bp = base + o + <usize>(i << 2), wp = work + o + <usize>(i << 2);
        const b = load<u32>(bp);
        if (blend == BL_NORMAL) {
          if (b == 0) {
            let af = a * 255 + 0.5;
            if (dither > 0) af += (<f32>(((x + i) * 37 + y * 113 + ((x + i) ^ y) * 59) & 63) * <f32>(1.0 / 63.0) - 0.5) * dither;
            const A = <u32>max<f32>(0, min<f32>(255, af));
            store<u32>(wp, mul255(R, A) | (mul255(G, A) << 8) | (mul255(B, A) << 16) | (A << 24));
          } else {
            const D = loadPx(bp);
            storePx(wp, f32x4.add(D, f32x4.mul(f32x4.sub(C, D), f32x4.splat(a))));
          }
        } else if (blend == BL_ERASE) {
          if (b == 0) continue;
          const D = f32x4.mul(loadPx(bp), f32x4.splat(1 - a));
          storePx(wp, f32x4.sub(D, f32x4.splat(a > 0.004 ? 0.49 : 0)));
        } else if (blend == BL_LOCK) {
          if (b >>> 24 == 0) continue;
          const D = loadPx(bp), ba = f32x4.extract_lane(D, 3);
          const S = f32x4.mul(C, f32x4.splat(ba * k255));
          storePx(wp, f32x4.replace_lane(f32x4.add(D, f32x4.mul(f32x4.sub(S, D), f32x4.splat(a))), 3, ba));
        } else {
          const D = loadPx(bp), ba = f32x4.extract_lane(D, 3) * k255;
          storePx(wp, f32x4.add(D, f32x4.mul(C, f32x4.splat(a * (1 - ba)))));
        }
      }
    }
  }
}

/** accept the stroke: work → base for touched tiles, listing them */
export function commit(): i32 {
  let n = 0;
  const tiles = TX * TY;
  for (let t = 0; t < tiles; t++) {
    const p = flags + <usize>t;
    if ((load<u8>(p) & 2) == 0) continue;
    store<u8>(p, 0);
    copyTile(work, base, t);
    clearMaskTile(t);
    store<i32>(list + (<usize>n << 2), t);
    n++;
  }
  return n;
}

/** throw the stroke away: base → work, leaving the tiles flagged for upload */
export function revert(): void {
  const tiles = TX * TY;
  for (let t = 0; t < tiles; t++) {
    const p = flags + <usize>t;
    if ((load<u8>(p) & 2) == 0) continue;
    store<u8>(p, 1);
    copyTile(base, work, t);
    clearMaskTile(t);
  }
}

function copyTile(from: usize, to: usize, t: i32): void {
  const o = <usize>((((t / TX) << 6) * SW + ((t % TX) << 6)) << 2), st = <usize>(SW << 2);
  for (let y: usize = 0; y < 64; y++) memory.copy(to + o + y * st, from + o + y * st, 256);
}

function clearMaskTile(t: i32): void {
  const o = <usize>((((t / TX) << 6) * SW + ((t % TX) << 6)) << 1), st = <usize>(SW << 1);
  for (let y: usize = 0; y < 64; y++) memory.fill(mask + o + y * st, 0, 128);
}

/** fills and transforms write `work` themselves; this stops resolve() recompositing over them */
export function setDirect(v: bool): void {
  direct = v;
}
export function setColour(r: f32, g: f32, b: f32, a: f32, bl: i32, s: bool): void {
  cr = r; cg = g; cb = b; opacity = a; blend = bl; useSel = s; useLut = false; dither = 0; direct = false;
}
