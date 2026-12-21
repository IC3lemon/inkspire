// Lettering. Words are typed in a box lying on the page where they'll go (ui/textbox.tsx), then set in
// paint and held up like anything picked up, to be moved, sized and turned before they're put down.
import { signal } from '@preact/signals';
import { hexToRgb } from './core/doc.ts';
import { colour, doc, lettering, type Font } from './state.ts';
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
  const lines = t.text.split('\n'), lh = o.size * LINE, out = o.outline ? outlineWidth(o.size) : 0, pad = Math.ceil(o.size * 0.5 + out);
  const m = new OffscreenCanvas(1, 1).getContext('2d')!;
  m.font = font;
  const wide = Math.max(1, ...lines.map((l) => m.measureText(l).width));
  const W = Math.ceil(wide + pad * 2), H = Math.ceil(lines.length * lh + pad * 2);
  const g = new OffscreenCanvas(W, H).getContext('2d', { willReadFrequently: true })!;
  g.font = font;
  g.textBaseline = 'middle';
  g.lineJoin = 'round';
  lines.forEach((l, i) => {
    const y = pad + (i + 0.5) * lh;
    if (out) {
      g.lineWidth = out * 2;
      g.strokeStyle = outlineOf();
      g.strokeText(l, pad, y);
    }
    g.fillStyle = colour.peek();
    g.fillText(l, pad, y);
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
  pastePixels({ x: Math.round(t.x - pad + x0), y: Math.round(t.y - pad + y0), w, h, px }, true);
  if (down) settle();
  return true;
}
