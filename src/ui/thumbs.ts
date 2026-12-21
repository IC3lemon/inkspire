// Little pictures of drawings for the timeline. A drawing is made of tiles that are shared between
// its versions, so after a stroke only the tiles it touched are shrunk again.
import { signal } from '@preact/signals';
import type { Cel, Doc, Tile, Tiles } from '../core/doc.ts';
import { gesture, playing } from '../state.ts';
import { engine } from '../studio.ts';

const bits = new WeakMap<Tile, Uint8ClampedArray>();
const made = new WeakMap<Tiles, HTMLCanvasElement>();
const last = new Map<string, HTMLCanvasElement>();
const queue = new Map<string, { cel: Cel; w: number; h: number }>();
/** bumps when more pictures are ready */
export const fresh = signal(0);

/** a tile as k×k pixels. Lines are kept darker than a true average, or they'd vanish at this size */
function shrink(t: Tile, k: number): Uint8ClampedArray {
  let out = bits.get(t);
  if (out?.length === k * k * 4) return out;
  out = new Uint8ClampedArray(k * k * 4);
  const px = engine.inflate(t), n = 64 / k;
  for (let y = 0; y < k; y++) for (let x = 0; x < k; x++) {
    let r = 0, g = 0, b = 0, a = 0;
    for (let j = y * n; j < (y + 1) * n; j += 1) for (let i = (j * 64 + x * n) * 4, e = i + n * 4; i < e; i += 4) {
      const v = px[i + 3];
      if (!v) continue;
      r += px[i]; g += px[i + 1]; b += px[i + 2]; a += v;
    }
    if (!a) continue;
    const o = (y * k + x) * 4, q = 255 / a;
    out[o] = r * q; out[o + 1] = g * q; out[o + 2] = b * q;
    out[o + 3] = 255 * (1 - Math.pow(1 - a / (n * n * 255), 2.6));
  }
  bits.set(t, out);
  return out;
}

function make(c: Cel, w: number, h: number): void {
  const k = Math.max(w, h) > 1300 ? 4 : 8, tx = Math.ceil(w / 64), s = k / 64;
  const cv = document.createElement('canvas');
  cv.width = Math.round(w * s);
  cv.height = Math.round(h * s);
  const g = cv.getContext('2d')!;
  for (const [i, t] of c.tiles) g.putImageData(new ImageData(shrink(t, k) as Uint8ClampedArray<ArrayBuffer>, k, k), (i % tx) * k, Math.floor(i / tx) * k);
  made.set(c.tiles, cv);
  last.set(c.id, cv);
}

let timer = 0;
function work(): void {
  timer = 0;
  if (playing.peek() || gesture.down) return later(160);
  const t0 = performance.now();
  for (const [id, q] of queue) {
    queue.delete(id);
    make(q.cel, q.w, q.h);
    if (performance.now() - t0 > 5) break;
  }
  fresh.value++;
  if (queue.size) later(12);
}
const later = (ms: number) => { timer ||= window.setTimeout(work, ms); };

/** the drawing's picture, or the last one known while a new one is on its way */
let film = '';
export function thumb(c: Cel, d: Doc): HTMLCanvasElement | undefined {
  const which = `${d.id} ${d.w} ${d.h}`;
  if (which !== film) { last.clear(); queue.clear(); film = which; }
  const hit = made.get(c.tiles);
  if (hit) return hit;
  if (!queue.has(c.id) || queue.get(c.id)!.cel !== c) queue.set(c.id, { cel: c, w: d.w, h: d.h });
  later(40);
  return last.get(c.id);
}
