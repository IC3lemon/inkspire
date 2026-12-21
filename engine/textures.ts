// Procedural paper grain and brush tips. Everything is derived from a fixed seed with
// deterministic math, so every machine grows exactly the same sheet of paper.
import { GRAIN_N, TIP_N, grains, tips } from "./mem";

let rs: u32 = 0x9e3779b9;
export function seed(s: u32): void {
  rs = s == 0 ? 0x9e3779b9 : s;
}
export function rnd(): f32 {
  rs ^= rs << 13;
  rs ^= rs >>> 17;
  rs ^= rs << 5;
  return <f32>(rs >>> 8) * <f32>(1.0 / 16777216.0);
}

const N: i32 = GRAIN_N;
const NN: i32 = N * N;

let fieldA: usize = 0; // accumulated height
let fieldB: usize = 0; // current octave
let fieldC: usize = 0; // blur temp

@inline function at(f: usize, i: i32): usize {
  return f + (<usize>i << 2);
}

function whiteNoise(dst: usize, n: i32): void {
  for (let i = 0; i < n; i++) store<f32>(at(dst, i), rnd() - 0.5);
}

/** wrapping separable gaussian with independent x/y radii, then normalised to unit variance */
function blur(buf: usize, n: i32, sx: f32, sy: f32): void {
  const k = fieldC + <usize>(NN * 4);
  for (let pass = 0; pass < 2; pass++) {
    const s = pass == 0 ? sx : sy;
    if (s < 0.15) continue;
    const r = <i32>Mathf.ceil(s * 3);
    let sum: f32 = 0;
    for (let i = -r; i <= r; i++) {
      const v = Mathf.exp(-(<f32>(i * i)) / (2 * s * s));
      store<f32>(at(k, i + r), v);
      sum += v;
    }
    for (let y = 0; y < n; y++) {
      for (let x = 0; x < n; x++) {
        let a: f32 = 0;
        for (let i = -r; i <= r; i++) {
          const j = pass == 0 ? y * n + ((x + i) & (n - 1)) : ((y + i) & (n - 1)) * n + x;
          a += load<f32>(at(buf, j)) * load<f32>(at(k, i + r));
        }
        store<f32>(at(fieldC, y * n + x), a / sum);
      }
    }
    memory.copy(buf, fieldC, <usize>(n * n * 4));
  }
  let m: f64 = 0, v: f64 = 0;
  for (let i = 0; i < n * n; i++) m += load<f32>(at(buf, i));
  m /= <f64>(n * n);
  for (let i = 0; i < n * n; i++) {
    const d = <f64>load<f32>(at(buf, i)) - m;
    v += d * d;
  }
  const g = <f32>(1.0 / Math.sqrt(v / <f64>(n * n) + 1e-12));
  for (let i = 0; i < n * n; i++) store<f32>(at(buf, i), (load<f32>(at(buf, i)) - <f32>m) * g);
}

function addOctave(amp: f32, sx: f32, sy: f32): void {
  whiteNoise(fieldB, NN);
  blur(fieldB, N, sx, sy);
  for (let i = 0; i < NN; i++) store<f32>(at(fieldA, i), load<f32>(at(fieldA, i)) + amp * load<f32>(at(fieldB, i)));
}

/**
 * Histogram-equalise height → u8. After this, "height > t" is true for exactly (1-t) of the
 * sheet, so pressure maps linearly onto how much of the paper's tooth gets covered.
 */
function equalise(dst: usize): void {
  const bins = fieldC;
  const B = 8192;
  memory.fill(bins, 0, <usize>(B * 4));
  let lo: f32 = 1e9, hi: f32 = -1e9;
  for (let i = 0; i < NN; i++) {
    const v = load<f32>(at(fieldA, i));
    lo = min(lo, v);
    hi = max(hi, v);
  }
  const k = <f32>(B - 1) / (hi - lo);
  for (let i = 0; i < NN; i++) {
    const p = at(bins, <i32>((load<f32>(at(fieldA, i)) - lo) * k));
    store<u32>(p, load<u32>(p) + 1);
  }
  let acc: u32 = 0;
  for (let i = 0; i < B; i++) {
    acc += load<u32>(at(bins, i));
    store<u32>(at(bins, i), acc);
  }
  for (let i = 0; i < NN; i++) {
    const b = <i32>((load<f32>(at(fieldA, i)) - lo) * k);
    store<u8>(dst + <usize>i, <u8>((<u64>load<u32>(at(bins, b)) * 255) / <u64>NN));
  }
}

const TAU: f32 = 6.2831853;

export function buildTextures(tmp: usize): void {
  fieldA = tmp;
  fieldB = fieldA + <usize>(NN * 4);
  fieldC = fieldB + <usize>(NN * 4);
  seed(0x1b2c3d4f);

  // 0 — sketch paper: a fine, slightly fibrous tooth
  memory.fill(fieldA, 0, <usize>(NN * 4));
  addOctave(1.0, 0.55, 0.55);
  addOctave(0.6, 1.0, 1.0);
  addOctave(0.28, 2.6, 0.5);
  addOctave(0.28, 0.5, 2.6);
  addOctave(0.16, 4, 4);
  equalise(grains);

  // 1 — cold-press watercolour paper: big soft dimples
  memory.fill(fieldA, 0, <usize>(NN * 4));
  addOctave(1.0, 3.4, 3.4);
  addOctave(0.55, 1.6, 1.6);
  addOctave(0.25, 0.7, 0.7);
  addOctave(0.5, 9, 9);
  equalise(grains + <usize>NN);

  // 2 — canvas weave
  memory.fill(fieldA, 0, <usize>(NN * 4));
  addOctave(0.45, 0.9, 0.9);
  addOctave(0.3, 6, 6);
  for (let y = 0; y < N; y++) {
    for (let x = 0; x < N; x++) {
      const over = (((x >> 3) ^ (y >> 3)) & 1) == 1;
      const u = Mathf.cos((<f32>x + 0.5) * TAU / 8), v = Mathf.cos((<f32>y + 0.5) * TAU / 8);
      const h = over ? -u * 1.1 - v * 0.25 : -v * 1.1 - u * 0.25;
      const p = at(fieldA, y * N + x);
      store<f32>(p, load<f32>(p) + h);
    }
  }
  equalise(grains + <usize>(NN * 2));

  // 3 — screentone: a 45° dot lattice. Thresholding it by pressure grows the dots.
  for (let y = 0; y < N; y++) {
    for (let x = 0; x < N; x++) {
      const a = Mathf.cos(<f32>(x + y) * TAU / 16), b = Mathf.cos(<f32>(x - y) * TAU / 16);
      store<f32>(at(fieldA, y * N + x), a + b + (rnd() - 0.5) * 0.002);
    }
  }
  equalise(grains + <usize>(NN * 3));

  // 4 — charcoal: coarse, broken, directional
  memory.fill(fieldA, 0, <usize>(NN * 4));
  addOctave(1.0, 0.7, 0.7);
  addOctave(0.75, 1.5, 1.5);
  addOctave(0.35, 4.5, 1.1);
  addOctave(0.3, 3.5, 3.5);
  equalise(grains + <usize>(NN * 4));

  buildTips();
}

function tipAt(t: i32, x: i32, y: i32): usize {
  return tips + <usize>((t * TIP_N + y) * TIP_N + x);
}

function splat(t: i32, cx: f32, cy: f32, r: f32, h: f32, hard: f32): void {
  const x0 = max(0, <i32>(cx - r - 1)), x1 = min(TIP_N - 1, <i32>(cx + r + 2));
  const y0 = max(0, <i32>(cy - r - 1)), y1 = min(TIP_N - 1, <i32>(cy + r + 2));
  for (let y = y0; y <= y1; y++) {
    for (let x = x0; x <= x1; x++) {
      const dx = <f32>x - cx, dy = <f32>y - cy;
      const d = Mathf.sqrt(dx * dx + dy * dy) / r;
      if (d >= 1) continue;
      let f: f32 = min<f32>(1, (1 - d) / (1 - hard));
      f = f * f * (3 - 2 * f) * h;
      const p = tipAt(t, x, y);
      const v = <u8>(f * 255);
      if (v > load<u8>(p)) store<u8>(p, v);
    }
  }
}

function buildTips(): void {
  memory.fill(tips, 0, <usize>(4 * TIP_N * TIP_N));
  const c: f32 = <f32>TIP_N * 0.5 - 0.5;

  // 0 — hair bristles: many fine dots of uneven height
  for (let i = 0; i < 240; i++) {
    const a = rnd() * TAU, r = Mathf.sqrt(rnd()) * (c - 4);
    splat(0, c + Mathf.cos(a) * r, c + Mathf.sin(a) * r, 2.2 + rnd() * 4.2, 0.35 + rnd() * 0.65, 0.2);
  }

  // 1 — chalk: a crumbly lump with a torn edge
  const n = TIP_N;
  const tmpA = fieldA, tmpB = fieldB;
  whiteNoise(tmpA, n * n);
  blur(tmpA, n, 2.4, 2.4);
  whiteNoise(tmpB, n * n);
  blur(tmpB, n, 7, 7);
  for (let y = 0; y < n; y++) {
    for (let x = 0; x < n; x++) {
      const dx = (<f32>x - c) / c, dy = (<f32>y - c) / c;
      const d = Mathf.sqrt(dx * dx + dy * dy);
      const edge: f32 = (0.86 + 0.07 * load<f32>(at(tmpB, y * n + x)) - d) * 7;
      const body: f32 = 0.62 + 0.3 * load<f32>(at(tmpA, y * n + x));
      const v = max<f32>(0, min<f32>(1, edge)) * max<f32>(0, min<f32>(1, body));
      store<u8>(tipAt(1, x, y), d >= 0.98 ? 0 : <u8>(v * 255));
    }
  }

  // 2 — spatter: a few fat drops and a lot of mist
  for (let i = 0; i < 70; i++) {
    const a = rnd() * TAU, r = Mathf.pow(rnd(), 0.6) * (c - 8);
    const q = rnd();
    splat(2, c + Mathf.cos(a) * r, c + Mathf.sin(a) * r, 1.4 + q * q * q * q * 9, 1, 0.65);
  }

  // 3 — loose paint bristles: clumps, so a stroke splits into ribbons
  for (let k = 0; k < 26; k++) {
    const a = rnd() * TAU, r = Mathf.sqrt(rnd()) * (c - 14);
    const cx = c + Mathf.cos(a) * r, cy = c + Mathf.sin(a) * r, h: f32 = 0.45 + rnd() * 0.55;
    for (let i = 0; i < 12; i++) {
      splat(3, cx + (rnd() - 0.5) * 22, cy + (rnd() - 0.5) * 22, 3 + rnd() * 6, h * (0.7 + rnd() * 0.3), 0.1);
    }
  }
}
