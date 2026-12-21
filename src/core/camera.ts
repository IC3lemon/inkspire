// The camera: a frame the shape of the film, laid over the page and moved, turned and brought
// closer key by key. Between keys it travels on a curve; on a key with shake it trembles until the
// next one. What it frames is what plays back and what gets exported.
import { hashOf, type Doc } from './doc.ts';

/** how the camera gets from one key to the next */
export type Ease = 'smooth' | 'steady' | 'snap' | 'cut';
export const EASES: readonly Ease[] = ['smooth', 'steady', 'snap', 'cut'];

export interface CamKey {
  readonly id: string;
  /** the frame it's on */
  readonly f: number;
  /** the middle of the frame, page px */
  readonly x: number;
  readonly y: number;
  /** how much of the page it takes in: 1 = all of it, 0.5 = twice as close */
  readonly s: number;
  /** radians */
  readonly r: number;
  readonly ease: Ease;
  /** 0..1, how hard it shakes until the next key */
  readonly shake: number;
}

/** where the camera is at one moment */
export interface Shot { x: number; y: number; s: number; r: number }

export const keysOf = (d: Doc): readonly CamKey[] => d.camera ?? [];
export const whole = (d: Doc): Shot => ({ x: d.w / 2, y: d.h / 2, s: 1, r: 0 });
const wrap = (a: number) => Math.atan2(Math.sin(a), Math.cos(a));

/** 0..1 → 0..1 along the way */
export function curve(e: Ease, t: number): number {
  if (e === 'steady') return t;
  if (e === 'cut') return 0;
  if (e === 'snap') return 1 - (1 - t) ** 3;
  return t * t * t * (t * (t * 6 - 15) + 10);
}

/** the key on this frame, if there is one */
export const keyAt = (d: Doc, f: number): CamKey | undefined => keysOf(d).find((k) => k.f === f);
/** the key whose move is under way at this frame: the last one at or before it, else the first */
export function keyBefore(d: Doc, f: number): CamKey | undefined {
  const ks = keysOf(d);
  let at = ks[0];
  for (const k of ks) if (k.f <= f) at = k;
  return at;
}

/** where the keys put the camera, before any shake */
export function keyed(d: Doc, f: number): Shot {
  const ks = keysOf(d);
  if (!ks.length) return whole(d);
  if (f <= ks[0].f) return ks[0];
  for (let i = 0; i < ks.length - 1; i++) {
    const a = ks[i], b = ks[i + 1];
    if (f >= b.f) continue;
    const t = curve(a.ease, (f - a.f) / (b.f - a.f));
    // getting closer feels even when the size changes by the same factor each frame
    return { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t, s: a.s * Math.pow(b.s / a.s, t), r: a.r + wrap(b.r - a.r) * t };
  }
  return ks[ks.length - 1];
}

const rnd = (n: number) => { const s = Math.sin(n * 12.9898) * 43758.5453; return (s - Math.floor(s)) * 2 - 1; };

/** where the camera is, shake and all */
export function shotAt(d: Doc, f: number): Shot {
  const s = keyed(d, f), k = keyBefore(d, f);
  if (!k?.shake) return s;
  // a new jolt every frame, the same every time the film plays, and as big on screen at any distance
  const seed = (hashOf(k.id) % 9973) + Math.round(f) * 7.31, a = k.shake * k.shake, far = Math.min(d.w, d.h) * s.s * 0.035 * a;
  return { x: s.x + rnd(seed) * far, y: s.y + rnd(seed + 3.7) * far, s: s.s * (1 + rnd(seed + 9.1) * 0.012 * a), r: s.r + rnd(seed + 5.3) * 0.022 * a };
}

/** a point in the camera's picture (0..w, 0..h) → the page */
export function toPageFrom(o: Shot, d: Doc, px: number, py: number): [number, number] {
  const c = Math.cos(o.r) * o.s, s = Math.sin(o.r) * o.s, u = px - d.w / 2, v = py - d.h / 2;
  return [o.x + c * u - s * v, o.y + s * u + c * v];
}
/** a point on the page → the camera's picture */
export function toFrame(o: Shot, d: Doc, x: number, y: number): [number, number] {
  const c = Math.cos(o.r) / o.s, s = Math.sin(o.r) / o.s, u = x - o.x, v = y - o.y;
  return [d.w / 2 + c * u + s * v, d.h / 2 - s * u + c * v];
}
/** row-major 3×3: camera picture → page */
export function frameMatrix(o: Shot, d: Doc): number[] {
  const c = Math.cos(o.r) * o.s, s = Math.sin(o.r) * o.s;
  return [c, -s, o.x - c * d.w / 2 + s * d.h / 2, s, c, o.y - s * d.w / 2 - c * d.h / 2, 0, 0, 1];
}
/** the frame's corners on the page, clockwise from top left */
export const cornersOf = (o: Shot, d: Doc): [number, number][] => [[0, 0], [d.w, 0], [d.w, d.h], [0, d.h]].map(([x, y]) => toPageFrom(o, d, x, y));

// ── changing the keys

const tidy = (o: Shot): Shot => ({ x: Math.round(o.x * 10) / 10, y: Math.round(o.y * 10) / 10, s: Math.max(0.04, Math.min(4, Math.round(o.s * 1e4) / 1e4)), r: Math.round(wrap(o.r) * 1e4) / 1e4 });
const sorted = (ks: CamKey[]): CamKey[] => ks.sort((a, b) => a.f - b.f);

/** puts the camera here on this frame, making a key if there isn't one */
export function frameAt(d: Doc, f: number, o: Shot, id: () => string): Doc {
  const ks = keysOf(d), at = ks.find((k) => k.f === f), was = keyBefore(d, f);
  const key: CamKey = { id: at?.id ?? id(), f, ...tidy(o), ease: at?.ease ?? was?.ease ?? 'smooth', shake: at?.shake ?? 0 };
  return { ...d, camera: sorted([...ks.filter((k) => k.f !== f), key]) };
}
export function editKey(d: Doc, f: number, p: Partial<Pick<CamKey, 'ease' | 'shake'>>): Doc {
  return { ...d, camera: keysOf(d).map((k) => (k.f === f ? { ...k, ...p } : k)) };
}
export function dropKey(d: Doc, f: number): Doc {
  return { ...d, camera: keysOf(d).filter((k) => k.f !== f) };
}
/** moves a key to another frame, unless one is there already */
export function retime(d: Doc, id: string, f: number): Doc {
  const ks = keysOf(d);
  f = Math.max(0, Math.round(f));
  if (ks.some((k) => k.f === f)) return d;
  return { ...d, camera: sorted(ks.map((k) => (k.id === id ? { ...k, f } : k))) };
}
/** after the page is cropped, extended or stretched: k = how much the drawings grew, (ox, oy) where their corner went */
export function refit(d: Doc, w: number, h: number, k: number, ox: number, oy: number): readonly CamKey[] | undefined {
  if (!d.camera) return undefined;
  return d.camera.map((c) => ({ ...c, x: c.x * k + ox, y: c.y * k + oy, s: (c.s * d.w * k) / w }));
}
