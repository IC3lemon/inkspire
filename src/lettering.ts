// Lettering. Words are typed in a box lying on the page where they'll go (ui/textbox.tsx), then set in
// paint and held up like anything picked up, to be moved, sized and turned before they're put down.
import { signal } from '@preact/signals';
import { hexToRgb } from './core/doc.ts';
import { colour, doc, lettering, type Balloon, type Font, type Tail } from './state.ts';
import { pastePixels, settle } from './studio.ts';

export const FONTS: Record<Font, string> = {
  hand: '"Inkspire Lettering", "Comic Sans MS", cursive',
  comic: '"Comic Sans MS", "Comic Neue", "Chalkboard SE", "Comic Relief", cursive',
  sans: 'system-ui, -apple-system, "Segoe UI", Roboto, "Helvetica Neue", sans-serif',
  serif: 'Georgia, "Iowan Old Style", "Times New Roman", serif',
};
/** line height, in sizes */
export const LINE = 1.2;
export const fontOf = (o = lettering.peek()): string => `${o.bold ? 'bold ' : ''}${o.size}px ${FONTS[o.font]}`;
/** an outline the other way from the letters: paper round dark words, ink round pale ones */
export function outlineOf(c = colour.peek()): string {
  const [r, g, b] = hexToRgb(c);
  return (r * 0.3 + g * 0.59 + b * 0.11) / 255 > 0.6 ? '#1c222b' : doc.peek().paper.colour;
}
export const outlineWidth = (size: number): number => Math.max(2, size * 0.09);

/** words being typed, and where the top left of their box is on the page */
export const typing = signal<{ x: number; y: number; text: string } | null>(null);

/** a box to type in, its first line centred on this page point */
export function startText(x: number, y: number): void {
  settle();
  typing.value = { x, y: y - (lettering.peek().size * LINE) / 2, text: '' };
}
export const cancelText = (): void => { typing.value = null; };

/** sets the words in paint and holds them up. `down`: put them straight down instead */
export async function placeText(down = false): Promise<boolean> {
  const t = typing.peek();
  typing.value = null;
  if (!t || !t.text.trim()) return false;
  const o = lettering.peek(), font = fontOf(o);
  await document.fonts.load(font, t.text).catch(() => []);
  const lines = t.text.split('\n'), lh = o.size * LINE, out = o.outline ? outlineWidth(o.size) : 0;
  const m = new OffscreenCanvas(1, 1).getContext('2d')!;
  m.font = font;
  const wide = Math.max(1, ...lines.map((l) => m.measureText(l).width)), tall = lines.length * lh;
  // room for the words, and for a balloon and its tail round them
  const room = o.balloon === 'none' ? Math.ceil(o.size * 0.5 + out) : Math.ceil(o.size * 4 + out);
  const W = Math.ceil(wide + room * 2), H = Math.ceil(tall + room * 2);
  const g = new OffscreenCanvas(W, H).getContext('2d', { willReadFrequently: true })!;
  if (o.balloon !== 'none') balloon(g, o.balloon, o.tail, W / 2, H / 2, wide, tall, o.size, t.text);
  g.font = font;
  g.textBaseline = 'middle';
  g.lineJoin = 'round';
  // in a balloon each line is centred, as balloons are lettered
  const centred = o.balloon !== 'none';
  g.textAlign = centred ? 'center' : 'left';
  lines.forEach((l, i) => {
    const x = centred ? W / 2 : room, y = room + (i + 0.5) * lh;
    if (out) {
      g.lineWidth = out * 2;
      g.strokeStyle = outlineOf();
      g.strokeText(l, x, y);
    }
    g.fillStyle = colour.peek();
    g.fillText(l, x, y);
  });
  const img = g.getImageData(0, 0, W, H).data;
  let x0 = W, y0 = H, x1 = -1, y1 = -1;
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    if (!img[(y * W + x) * 4 + 3]) continue;
    if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
  }
  if (x1 < 0) return false;
  // the paint engine keeps colour premultiplied
  const w = x1 - x0 + 1, h = y1 - y0 + 1, px = new Uint8Array(w * h * 4);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const s = ((y + y0) * W + x + x0) * 4, d = (y * w + x) * 4, a = img[s + 3];
    px[d] = Math.round((img[s] * a) / 255); px[d + 1] = Math.round((img[s + 1] * a) / 255); px[d + 2] = Math.round((img[s + 2] * a) / 255); px[d + 3] = a;
  }
  pastePixels({ x: Math.round(t.x - room + x0), y: Math.round(t.y - room + y0), w, h, px }, true);
  if (down) settle();
  return true;
}

// ── balloons

const BALLOON_INK = '#1c1e24';
export const BALLOON_PAPER = '#ffffff';
const CAPTION_PAPER = '#fbf1cf';
const COMPASS: Record<Exclude<Tail, 'none'>, [number, number]> = {
  n: [0, -1], ne: [0.71, -0.71], e: [1, 0], se: [0.71, 0.71], s: [0, 1], sw: [-0.71, 0.71], w: [-1, 0], nw: [-0.71, -0.71],
};
/** the same wobble every time for the same words, so redoing one doesn't change its shape */
function seeded(text: string): () => number {
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 16777619);
  return () => { h = Math.imul(h ^ (h >>> 15), 2246822507); h = Math.imul(h ^ (h >>> 13), 3266489909); return ((h ^= h >>> 16) >>> 0) / 4294967296; };
}

/** the outside of a shape is drawn by stroking every part twice as thick as the line, then filling every
 *  part: the fill covers the inner half of each stroke and every seam, and one clean line is left round
 *  the lot */
function balloon(g: OffscreenCanvasRenderingContext2D, kind: Exclude<Balloon, 'none'>, tail: Tail, cx: number, cy: number, tw: number, th: number, size: number, text: string): void {
  const line = Math.max(2, size * 0.055), pad = size * 0.5, rnd = seeded(text);
  const parts: Path2D[] = [];
  const dir = tail === 'none' ? null : COMPASS[tail];
  if (kind === 'caption') {
    const p = new Path2D();
    p.rect(cx - tw / 2 - pad, cy - th / 2 - pad * 0.7, tw + pad * 2, th + pad * 1.4);
    parts.push(p);
  } else {
    // an oval the words fit inside, never much taller than it is wide
    const b = (th / 2) * 1.55 + pad * 0.6;
    let a = tw / 2 / Math.sqrt(1 - (th / 2 / b) ** 2) + pad * 0.6;
    a = Math.max(a, b * 1.15);
    const at = (u: number): [number, number] => [cx + a * Math.cos(u), cy + b * Math.sin(u)];
    if (kind === 'shout') {
      // spikes round the outside, some longer than others
      const p = new Path2D(), n = Math.max(14, Math.round((a + b) / (size * 0.32)));
      for (let i = 0; i < n * 2; i++) {
        const u = (i / (n * 2)) * Math.PI * 2, k = i % 2 ? 1 + 0.12 + rnd() * 0.1 : 1.32 + rnd() * 0.22, [x, y] = [cx + a * k * Math.cos(u), cy + b * k * Math.sin(u)];
        i ? p.lineTo(x, y) : p.moveTo(x, y);
      }
      p.closePath();
      parts.push(p);
    } else if (kind === 'thought') {
      // a cloud: puffs all the way round
      const core = new Path2D();
      core.ellipse(cx, cy, a, b, 0, 0, Math.PI * 2);
      parts.push(core);
      const n = Math.max(9, Math.round((Math.PI * (a + b)) / (size * 0.85)));
      for (let i = 0; i < n; i++) {
        const u = ((i + rnd() * 0.3) / n) * Math.PI * 2, [x, y] = at(u), r = size * (0.42 + rnd() * 0.16), p = new Path2D();
        p.arc(x, y, r, 0, Math.PI * 2);
        parts.push(p);
      }
    } else {
      const p = new Path2D();
      p.ellipse(cx, cy, a, b, 0, 0, Math.PI * 2);
      parts.push(p);
    }
    if (dir) {
      // the tail leaves the oval facing its way: where on the oval that is, and how far it reaches
      const u = Math.atan2(dir[1] * a, dir[0] * b), [px, py] = at(u), reach = size * (kind === 'thought' ? 1.7 : 1.45);
      const tip: [number, number] = [px + dir[0] * reach, py + dir[1] * reach];
      if (kind === 'thought') {
        // little puffs trailing off towards whoever's thinking
        [[0.42, 0.26], [0.72, 0.18], [0.95, 0.11]].forEach(([k, r]) => {
          const p = new Path2D();
          p.arc(px + (tip[0] - px) * k + dir[0] * size * 0.2, py + (tip[1] - py) * k + dir[1] * size * 0.2, size * r, 0, Math.PI * 2);
          parts.push(p);
        });
      } else {
        const span = (size * 0.36) / Math.hypot(a * Math.sin(u), b * Math.cos(u)), [ax, ay] = at(u - span), [bx, by] = at(u + span);
        // pulled inside the oval a little, so the tail's seam is under the fill
        const sink = (x: number, y: number): [number, number] => [x + (cx - x) * 0.08, y + (cy - y) * 0.08];
        const [sx, sy] = sink(ax, ay), [ex, ey] = sink(bx, by), bend = kind === 'shout' ? 0 : size * 0.22;
        const p = new Path2D();
        p.moveTo(sx, sy);
        p.quadraticCurveTo((sx + tip[0]) / 2 - dir[1] * bend, (sy + tip[1]) / 2 + dir[0] * bend, tip[0], tip[1]);
        p.quadraticCurveTo((ex + tip[0]) / 2 - dir[1] * bend * 0.4, (ey + tip[1]) / 2 + dir[0] * bend * 0.4, ex, ey);
        p.closePath();
        parts.push(p);
      }
    }
  }
  g.save();
  g.lineJoin = kind === 'shout' ? 'miter' : 'round';
  g.miterLimit = 6;
  g.strokeStyle = BALLOON_INK;
  g.lineWidth = line * 2;
  if (kind === 'whisper') g.setLineDash([line * 3, line * 2.6]);
  for (const p of parts) g.stroke(p);
  g.fillStyle = kind === 'caption' ? CAPTION_PAPER : BALLOON_PAPER;
  for (const p of parts) g.fill(p);
  g.restore();
}
