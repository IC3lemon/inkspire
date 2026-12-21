// The things lying on the table. Each is a small sculpture, a function from a point to how high the
// object stands there and which part of it that is, and then it's inked and painted like a prop in
// an animation: one flat colour a part, one shadow with an edge, a line round the outside in a dark of
// its own colour. Its shadow on the desk is left to the page, so it can follow the sun.
import { hexToRgb } from '../core/doc.ts';
import { sunSide } from '../view.ts';

/** what's at a point: height above the table (0 = nothing there), colour, whether it's glossy, and
    the part. A line is drawn wherever the whole number of the part changes */
interface M { z: number; r: number; g: number; b: number; gloss: boolean; part: number }
type Rgb = readonly [number, number, number];
/** x runs from the table's edge (0) to the working end, y across, both from the middle of the object */
type Form = (x: number, y: number, m: M, c: Rgb) => void;

const fr = (v: number) => v - Math.floor(v);
const hash = (x: number, y: number) => fr(Math.sin(x * 127.1 + y * 311.7) * 43758.5453);
const noise = (x: number, y: number): number => {
  const i = Math.floor(x), j = Math.floor(y), u = x - i, v = y - j, a = u * u * (3 - 2 * u), b = v * v * (3 - 2 * v);
  return (hash(i, j) * (1 - a) + hash(i + 1, j) * a) * (1 - b) + (hash(i, j + 1) * (1 - a) + hash(i + 1, j + 1) * a) * b;
};
const clamp = (v: number) => Math.max(0, Math.min(1, v));
const step = (a: number, b: number, x: number) => { const t = clamp((x - a) / (b - a)); return t * t * (3 - 2 * t); };
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const put = (m: M, z: number, c: Rgb, part = 1, gloss = false) => { m.z = z; m.r = c[0]; m.g = c[1]; m.b = c[2]; m.part = part; m.gloss = gloss; };
const dome = (r: number, y: number) => (Math.abs(y) < r ? Math.sqrt(r * r - y * y) : 0);
/** distance to a stick from a to b that's r0 thick at a and r1 at b; < 0 inside */
const stick = (x: number, y: number, ax: number, ay: number, bx: number, by: number, r0: number, r1: number): number => {
  const dx = bx - ax, dy = by - ay, t = clamp(((x - ax) * dx + (y - ay) * dy) / (dx * dx + dy * dy));
  return Math.hypot(x - ax - dx * t, y - ay - dy * t) - mix(r0, r1, t);
};

// the paintbox: a few colours, used everywhere
const MUSTARD: Rgb = [228, 178, 82], BRICK: Rgb = [196, 92, 68], TEAL: Rgb = [86, 128, 126], NAVY: Rgb = [66, 92, 124], CREAM: Rgb = [247, 240, 222], TAN: Rgb = [226, 190, 142], STEEL: Rgb = [196, 208, 208], SLATE: Rgb = [84, 94, 98], INK: Rgb = [44, 50, 50];
const END = 132; // where working ends reach

const pencil = (paint: Rgb, r: number, cone: number, blunt: number): Form => (x, y, m, c) => {
  const from = END - x;
  if (from < 0) return;
  const z = Math.min(dome(r, y), dome(blunt + (from / cone) * (r - blunt), y));
  if (z <= 0) return;
  // six flat sides, and the scallops the sharpener leaves where the paint stops
  const side = Math.abs(y + r * 0.1) < r * 0.46 ? 0 : 1;
  if (from > cone + 2.6 * Math.abs(Math.sin((y / r) * 3.6 + 0.4))) return put(m, z, x > 82 && x < 87 ? CREAM : paint, x > 82 && x < 87 ? 3 : side ? 1 : 2, true);
  put(m, z, from > cone * 0.34 ? TAN : c, from > cone * 0.34 ? 4 : 5);
};

const brush = (o: { r: number; neck: number; metal: Rgb; wood: Rgb; hair: number; tuft: 'point' | 'flat' | 'blunt' | 'mop'; ferrule?: number }): Form => {
  const f0 = END - o.hair, f1 = f0 - (o.ferrule ?? 22);
  return (x, y, m, c) => {
    if (x > END) return;
    if (x < f1) return void ((m.z = dome(mix(o.r, o.neck, step(f1 - 60, f1, x)), y)) && put(m, m.z, o.wood, 1, true));
    if (x < f0) {
      const t = (x - f1) / (f0 - f1), wide = o.tuft === 'flat' ? mix(o.neck, 10.5, t) : o.neck + t, z = dome(wide, y);
      if (z) put(m, z, o.metal, Math.abs(x - f1 - 6) < 1 ? 3 : 2, true);
      return;
    }
    const t = (x - f0) / o.hair, n = o.neck + 1;
    const r = o.tuft === 'flat' ? 10.5 + Math.sin(t * 3) : o.tuft === 'blunt' ? n * mix(1, 1.35, t) : n * mix(1, o.tuft === 'mop' ? 1.75 : 1.35, step(0, 0.35, t)) * Math.sqrt(Math.max(0, 1 - Math.pow(t, 2.1)));
    if (x > END - (o.tuft === 'flat' || o.tuft === 'blunt' ? 3 * Math.abs(Math.sin(y * 0.62)) : 0)) return;
    const z = dome(r, y);
    // wet with paint up to a wavy line
    if (z) t > 0.34 + 0.1 * Math.sin(y * 0.75 + 1) ? put(m, z, c, 4.5, true) : put(m, z, TAN, 4);
  };
};

const FORMS: Record<string, Form> = {
  pencil: pencil(MUSTARD, 9, 26, 1.6),
  soft: pencil(SLATE, 10, 20, 3.4),

  // a dip pen
  ink: (x, y, m, c) => {
    const nib = 98;
    if (x < nib) {
      const z = dome(x < 78 ? mix(8, 5.8, step(20, 78, x)) : 6.8, y);
      if (z) x < 78 ? put(m, z, BRICK, 1, true) : put(m, z, MUSTARD, 2, true);
      return;
    }
    const t = (x - nib) / (END - nib);
    if (t > 1) return;
    const r = 6.6 * (t < 0.35 ? 1 + 0.12 * Math.sin(t * 9) : Math.pow(1 - (t - 0.35) / 0.65, 0.8)) + 0.5;
    if (Math.abs(y) > r) return;
    put(m, dome(8, y) * 0.6 + 1.5, t > 0.6 ? c : Math.hypot(x - 111, y) < 1.6 ? INK : STEEL, t > 0.6 ? 4 : x > 111 && y > 0 ? 3 : 3, true);
    if (x > 111 && Math.abs(y) < 0.5) put(m, 2, INK, 3.5);
  },

  // a technical pen
  liner: (x, y, m, c) => {
    const part = x < 72 ? 1 : x < 82 ? 2 : x < 98 ? 3 : x < 114 ? 4 : 5;
    const z = dome(x < 98 ? 8 : x < 114 ? mix(6.8, 4, (x - 98) / 16) : x < 122 ? 3 : x < END ? 1.5 : 0, y);
    if (z) put(m, z, part === 2 ? c : part === 4 ? INK : part === 5 ? STEEL : CREAM, part, part < 5);
  },

  brushpen: brush({ r: 7.4, neck: 6.8, metal: INK, wood: TEAL, hair: 32, tuft: 'point', ferrule: 10 }),
  wash: brush({ r: 7, neck: 6, metal: MUSTARD, wood: BRICK, hair: 34, tuft: 'mop', ferrule: 20 }),
  paint: brush({ r: 6.6, neck: 5.6, metal: STEEL, wood: TAN, hair: 24, tuft: 'flat', ferrule: 26 }),
  spatter: brush({ r: 8, neck: 7.4, metal: STEEL, wood: NAVY, hair: 18, tuft: 'blunt', ferrule: 18 }),

  marker: (x, y, m, c) => {
    const z = dome(x < 98 ? 11 : x < 112 ? 8.6 : 0, y);
    if (z) return put(m, z, x > 68 && x < 78 ? c : x < 98 ? SLATE : INK, x > 68 && x < 78 ? 2 : x < 98 ? 1 : 3, true);
    // felt, cut to a chisel
    if (x >= 112 && x < END - 5 - y * 1.1 && Math.abs(y) < 6) put(m, 4, c, 4);
  },

  charcoal: (x, y, m) => {
    const w = 8 + 1.6 * noise(x * 0.05, 2), off = 3 * (noise(x * 0.03, 5) - 0.5), z = x < END - 3 - 6 * noise(y * 0.35, 1) - Math.abs(y) * 0.4 ? dome(w, y - off) : 0;
    if (z) put(m, z, [78, 80, 80], 1);
  },

  air: (x, y, m, c) => {
    const part = x < 64 ? 1 : x < 70 ? 2 : x < 100 ? 1 : 3, cup = Math.hypot(x - 84, y + 2) - 10;
    if (cup < 0) return put(m, cup > -2.4 ? 16 : 13, cup > -2.4 ? STEEL : c, cup > -2.4 ? 5 : 6, cup > -2.4);
    const z = dome(x < 64 ? 7.8 : x < 70 ? 9.4 : x < 100 ? 7.4 : x < 122 ? mix(6.4, 2.6, (x - 100) / 22) : x < END ? 1.5 : 0, y);
    if (z) put(m, z, part === 2 ? MUSTARD : STEEL, part, true);
  },

  // a wax crayon in its paper
  chalk: (x, y, m, c) => {
    const r = x < 104 ? 10 : x < 109 ? 8.6 : mix(8.6, 4.2, step(109, END - 2, x)), z = x < END - 1 ? dome(r, y) : 0;
    if (!z) return;
    const band = x > 93 && x < 97;
    put(m, z, x >= 104 ? c : band ? INK : [mix(247, c[0], 0.4), mix(240, c[1], 0.4), mix(222, c[2], 0.4)], x >= 104 ? 2 : band ? 1.5 : 1);
  },

  // the knife that cuts screentone
  tone: (x, y, m) => {
    if (x < 96) { const z = dome(x < 80 ? 7 : 8, y); if (z) put(m, z, x < 80 ? BRICK : SLATE, x < 80 ? 1 : 2, true); return; }
    const t = (x - 96) / (END - 96);
    if (t <= 1 && y < 5.4 && y > -5.4 + t * 10.800) put(m, y > 2.4 ? 5 - (y - 2.4) * 1.4 : 5, STEEL, 3);
  },

  // a square stick with a square end
  pixel: (x, y, m, c) => { if (x < END - 4 && Math.abs(y) < 8.5) put(m, 8 + Math.min(1.6, 8.5 - Math.abs(y)), x > 110 ? c : TAN, x > 110 ? 2 : 1); },

  // a paper stump for smudging
  smudge: (x, y, m) => {
    const z = x < END ? dome(x < 100 ? 8.800 : mix(8.800, 1.8, (x - 100) / (END - 100)), y) : 0;
    if (z) put(m, z, x > 117 + 2 * Math.sin(y * 0.8) ? [150, 154, 152] : CREAM, x > 117 + 2 * Math.sin(y * 0.8) ? 0.5 + Math.floor((x + y * 0.9) / 19) : Math.floor((x + y * 0.9) / 19));
  },

  // a block of rubber in its sleeve, worn at one corner
  rub: (x, y, m) => {
    const right = 119 - step(2, 14, y) * 7, e = Math.min(right - x, 14.5 - Math.abs(y));
    if (e < 0) return;
    if (x < 90) return put(m, 12, Math.abs(y) < 4.6 ? CREAM : NAVY, Math.abs(y) < 4.6 ? 1.5 : 1);
    put(m, 9 * Math.sqrt(Math.min(1, e / 6) * (2 - Math.min(1, e / 6))), [250, 248, 240], 2);
  },
  // a putty eraser: a pinched lump
  knead: (x, y, m) => {
    const dx = (x - 96) / 25, dy = y / 15, a = Math.atan2(dy, dx), d = Math.hypot(dx, dy) * (1 + 0.16 * Math.sin(a * 3 + 1) + 0.08 * Math.sin(a * 5));
    if (d < 1) put(m, 12 * Math.sqrt(1 - d * d), [168, 178, 180], 1);
  },

  // a bucket of paint, some of it already down the side
  fill: (x, y, m, c) => {
    const u = x - 101, v = y - 0.5, rim = Math.hypot(u / 18, (v + 11) / 6.2), half = mix(17.500, 13, clamp((v + 11) / 28)), low = 16.500 + 3.200 * Math.sqrt(Math.max(0, 1 - (u / 13) ** 2));
    if (rim < 0.83) return put(m, 12, c, 5);
    const run = [[-7, 1], [-1.5, 9], [4, 4.5]].some(([a, b]) => Math.abs(u - a) < 2.9 && v > -9 && v < b - 1 + Math.sqrt(Math.max(0, 8.4 - (u - a) ** 2)));
    if (run && rim > 0.83) return put(m, 13, c, 5.2);
    if (rim < 1) return put(m, 14, STEEL, 4);
    if (v > -11 && v < low && Math.abs(u) < half) return put(m, 4 + dome(half + 1, u) * 0.6, v > 5 && v < 11 ? CREAM : STEEL, v > 5 && v < 11 ? 2 : 1);
    if (v < -11 && Math.abs(Math.hypot(u / 17, (v + 11) / 15) - 1) < 0.085) put(m, 3, SLATE, 3);
  },

  // a set square
  shape: (x, y, m) => {
    const tip = 131 - (y + 22) * 1.6, e = Math.min(y + 22, 22 - y, (tip - x) * 0.53), inner = Math.min(y + 10, 12 - y, (tip - 30 - x) * 0.53, x - 20);
    if (e < 0 || inner > 0) return;
    const at = fr(x / 7), tick = x < 118 && at < 0.2 && y < (Math.floor(x / 7) % 2 ? -16.5 : -14);
    put(m, 3, tick ? INK : [158, 198, 196], tick ? 1.5 : 1);
  },

  // a lasso: a loop of rope through a knot, its tail running back to the edge
  select: (x, y, m) => {
    const R = 3.3, ROPE: Rgb = [216, 178, 112];
    // twisted: the strands cross the rope on a slant
    const twist = (along: number, across: number) => 1 + (Math.floor((along + across * 1.2) / 5) & 1);
    const k = Math.hypot(x - 78, y - 6);
    if (k < 5.2) return put(m, R + 1.4 + dome(5.2, k) * 0.35, ROPE, 3);
    const lx = (x - 102) / 25, ly = (y + 1) / 20.5, off = (Math.hypot(lx, ly) - 1) * 22.5;
    if (Math.abs(off) < R) return put(m, dome(R, off), ROPE, twist((Math.atan2(ly, lx) + Math.PI) * 22.5, off));
    const a = stick(x, y, -8, 9, 36, 15, R, R), b = stick(x, y, 36, 15, 76, 7, R, R), d = Math.min(a, b);
    if (d < 0) return put(m, dome(R, d + R), ROPE, twist(x, d + R));
  },

  // a piece cut out of a drawing, to be put somewhere else
  move: (x, y, m) => {
    const u = (x - 102) * 0.985 + y * 0.17, v = y * 0.985 - (x - 102) * 0.17, h = 18;
    if (Math.abs(u) > h || Math.abs(v) > h) return;
    const fold = u - v + 25.5; // the corner that's come up
    if (fold < 0) return;
    if (fold < 9 && u < -h + 9.2 && v > h - 9.2) return put(m, 5, [226, 222, 204], 2);
    const a = Math.abs(u), b = Math.abs(v), far = Math.max(a, b), near = Math.min(a, b);
    const arrow = far < 12.600 && (near < 1.1 || (far > 7.400 && near < (12.600 - far) * 0.95));
    put(m, 2, arrow ? INK : [253, 251, 244], arrow ? 1.5 : 1);
  },

  // a typewriter key: a ring of steel round a glass top with the letter under it
  text: (x, y, m) => {
    const u = x - 100, d = Math.hypot(u, y), R = 20;
    if (d > R) return;
    if (d > R - 3.4) return put(m, 9 + dome(1.7, d - R + 1.7) * 0.8, STEEL, 1, true);
    const T = (Math.abs(u) < 8.6 && y > -9.4 && y < -5.4) || (Math.abs(u) < 2.2 && y > -9.4 && y < 9.4);
    put(m, 10 + 4 * Math.sqrt(Math.max(0, 1 - (d / (R - 3.4)) ** 2)), T ? CREAM : INK, T ? 3 : 2, true);
  },

  // a film camera, its lens toward the page, two reels on top
  camera: (x, y, m) => {
    const body = Math.max(Math.abs(x - 88) - 21, Math.abs(y) - 13);
    for (const [cx, r] of [[70, 11.5], [93, 9]] as const) {
      const d = Math.hypot(x - cx, y);
      if (d < r) return put(m, 22 + dome(r, d) * 0.15, d < 2.6 ? STEEL : d < r - 2 && fr(Math.atan2(y, x - cx) / 1.05) < 0.5 && d > 4.6 ? SLATE : NAVY, d < 2.6 ? 4 : 3);
    }
    if (body < 0) return put(m, 14 + Math.min(3, -body), Math.abs(y) < 2 && x > 103 ? STEEL : SLATE, 1, true);
    if (x >= 109 && x < 128 && Math.abs(y) < 8.5 - (x > 124 ? 0 : (x - 109) * 0.08)) {
      const r = 8.5 - (x > 124 ? 0 : (x - 109) * 0.08);
      return put(m, 7 + dome(r, y), x > 124 ? [70, 96, 140] : x > 113 && x < 116 ? BRICK : STEEL, x > 124 ? 6 : x > 113 && x < 116 ? 5.5 : 5, true);
    }
  },

  // the knob you play with
  knob: (x, y, m) => {
    const d = Math.hypot(x - 96, y), R = 20;
    if (d > R) return;
    d > R - 3.6 ? put(m, 6, BRICK, 1) : put(m, 8 + 7 * Math.sqrt(Math.max(0, 1 - (d / 17) ** 2)), MUSTARD, 2);
  },

  // an enamel dish, the paint you're using in the middle
  dish: (x, y, m, c) => {
    const d = Math.hypot(x - 96, y), R = 25;
    if (d > R) return;
    const a = Math.atan2(y, x - 96), pool = 14.5 + 1.800 * Math.sin(a * 3 + 0.6) + 1.2 * Math.sin(a * 5 + 2);
    if (d < pool) return put(m, 3 + 3 * Math.sqrt(1 - (d / pool) ** 2), c, 3, true);
    d > R - 3.4 ? put(m, 8, NAVY, 1) : put(m, 2 + 8 * Math.pow(d / R, 3), [252, 251, 246], 2);
  },
};

/** these look the same whatever colour you're holding */
const PLAIN = new Set(['charcoal', 'tone', 'smudge', 'rub', 'knead', 'shape', 'select', 'move', 'knob', 'text', 'camera']);

export const W = 156, H = 64;
const cache = new Map<string, HTMLCanvasElement>();

/** A picture of an object, `flip` for tables set up left-handed. The canvas is W × H CSS px. */
export function sprite(id: string, colour: string, flip: boolean, night: boolean): HTMLCanvasElement {
  const dpr = Math.min(3, devicePixelRatio), ss = dpr < 1.4 ? 3 : dpr < 2.2 ? 2 : 1.5, side = sunSide.peek(), key = [id, PLAIN.has(id) ? '' : colour, flip, night, dpr, side].join();
  const lx = side * 0.5, ly = -0.72 + 0.12 * Math.abs(side), lz = 0.69 - 0.07 * Math.abs(side), ll = Math.hypot(lx, ly, lz);
  const LIGHT = [lx / ll, ly / ll, lz / ll] as const;
  let out = cache.get(key);
  if (out) return out;
  if (cache.size > 90) cache.clear();
  const k = dpr * ss, w = Math.round(W * k), h = Math.round(H * k), n = w * h, form = FORMS[id] ?? FORMS.pencil, c = hexToRgb(colour);
  const z = new Float32Array(n), rgb = new Float32Array(n * 3), part = new Float32Array(n), gloss = new Uint8Array(n), m: M = { z: 0, r: 0, g: 0, b: 0, gloss: false, part: 0 };
  // nothing on a table lies perfectly straight
  const lean = (hash(id.length, id.charCodeAt(0)) - 0.5) * 0.1 * (id === 'dish' || id === 'fill' || id === 'knob' || id === 'text' ? 0 : 1), cl = Math.cos(lean), sl = Math.sin(lean);
  // and no line drawn by hand is quite true
  const wave = (len: number, seed: number) => Float32Array.from({ length: len }, (_, i) => (noise((i / k) * 0.075, seed) - 0.5) * 1.3 + (noise((i / k) * 0.3, seed + 4) - 0.5) * 0.35);
  const wx = wave(h, 7), wy = wave(w, 30);
  let i0 = w, i1 = 0, j0 = h, j1 = 0;
  for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) {
    const x0 = (i + 0.5) / k, y0 = (j + 0.5) / k - H / 2 + 2, x1 = (flip ? W - x0 : x0) - 90;
    m.z = 0;
    form(x1 * cl + y0 * sl + 90 + wx[j], y0 * cl - x1 * sl + wy[i], m, c);
    if (m.z <= 0) continue;
    const p = j * w + i;
    if (i < i0) i0 = i; if (i > i1) i1 = i; if (j < j0) j0 = j; if (j > j1) j1 = j;
    z[p] = m.z * k + 0.01;
    rgb[p * 3] = m.r; rgb[p * 3 + 1] = m.g; rgb[p * 3 + 2] = m.b;
    part[p] = m.part; gloss[p] = m.gloss ? 1 : 0;
  }
  const img = new ImageData(w, h), px = img.data, at = (i: number, j: number) => (i < 0 || j < 0 || i >= w || j >= h ? 0 : z[j * w + i]);
  const lamp: Rgb = night ? [0.97, 0.87, 0.72] : [1, 1, 1], shadow: Rgb = night ? [0.56, 0.54, 0.64] : [0.8, 0.82, 0.93];
  const hl = Math.hypot(LIGHT[0], LIGHT[1], LIGHT[2] + 1), hx = LIGHT[0] / hl, hy = LIGHT[1] / hl, hz = (LIGHT[2] + 1) / hl, e = Math.max(1, Math.round(k * 0.7));
  for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) {
    const p = j * w + i, q = p * 4;
    if (!z[p]) continue;
    // the surface, measured a little way out so it's shaded in shapes and not in pixels. Parts don't shade each other
    const near = (a: number, b: number) => { const v = at(a, b); return v && Math.floor(part[b * w + a]) === Math.floor(part[p]) ? v : 0; };
    const l = near(i - e, j), r = near(i + e, j), u = near(i, j - e), d = near(i, j + e);
    let nx = l && r ? (l - r) / (2 * e) : l ? (l - z[p]) / e : r ? (z[p] - r) / e : 0, ny = u && d ? (u - d) / (2 * e) : u ? (u - z[p]) / e : d ? (z[p] - d) / e : 0;
    const len = 1 / Math.hypot(nx, ny, 1);
    nx *= len; ny *= len;
    const lit = nx * LIGHT[0] + ny * LIGHT[1] + len * LIGHT[2] > 0.36, hi = gloss[p] && Math.abs(nx * hx + ny * hy + len * hz) > 0.985;
    for (let a = 0; a < 3; a++) { const v = rgb[p * 3 + a] * lamp[a]; px[q + a] = hi ? v + (255 * lamp[a] - v) * 0.5 : lit ? v : v * shadow[a]; }
    px[q + 3] = 255;
  }
  // the line, in a dark of the thing's own colour: heavier on the side away from the light, and never the same weight for long
  const line: Rgb = night ? [14, 18, 30] : [38, 44, 62], lc = [0, 0, 0];
  const dot = (i: number, j: number, rad: number) => {
    const o = Math.ceil(rad);
    for (let b = -o; b <= o; b++) for (let a = -o; a <= o; a++) {
      if (a * a + b * b > rad * rad || i + a < 0 || j + b < 0 || i + a >= w || j + b >= h) continue;
      const q = ((j + b) * w + i + a) * 4;
      px[q] = lc[0]; px[q + 1] = lc[1]; px[q + 2] = lc[2]; px[q + 3] = 255;
    }
  };
  for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) {
    const p = j * w + i;
    if (!z[p]) continue;
    const lo = !at(i + 1, j) || !at(i, j + 1), up = !at(i - 1, j) || !at(i, j - 1);
    const seam = !lo && !up && (Math.floor(part[p]) !== Math.floor(part[p + 1]) || Math.floor(part[p]) !== Math.floor(part[p + w]));
    if (!lo && !up && !seam) continue;
    for (let a = 0; a < 3; a++) lc[a] = rgb[p * 3 + a] * 0.3 + line[a] * 0.5;
    dot(i, j, (lo ? 0.64 : up ? 0.48 : 0.3) * (0.85 + 0.35 * noise((i / k) * 0.07, (j / k) * 0.07 + 60)) * k);
  }
  const big = document.createElement('canvas');
  big.width = w; big.height = h;
  big.getContext('2d')!.putImageData(img, 0, 0);
  out = document.createElement('canvas');
  out.width = Math.round(W * dpr); out.height = Math.round(H * dpr);
  const g = out.getContext('2d')!;
  g.imageSmoothingQuality = 'high';
  g.drawImage(big, 0, 0, out.width, out.height);
  cache.set(key, out);
  return out;
}
export const OBJECTS = Object.keys(FORMS);
