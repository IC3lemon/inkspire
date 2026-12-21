// A comic page's panels. A layout is a way of cutting the page into rectangles; the style says how
// wide the gutters, margins and borders are. The panels are drawn onto their own layer above the rest
// (studio does the drawing): paper in the gutters and margins, a line round each panel, and nothing
// inside, so what's drawn below shows through the panels and is covered everywhere else.
import type { PanelStyle } from './doc.ts';

export interface Rect { x: number; y: number; w: number; h: number }

/** rows of cells, each row's cells by width; heights by the first number of each row */
type Rows = readonly (readonly number[])[];

export interface Layout { id: string; name: string; rows: Rows; across?: boolean }

// a row is [height, ...widths]
export const LAYOUTS: readonly Layout[] = [
  { id: 'one', name: 'One panel', rows: [[1, 1]] },
  { id: 'strip3', name: 'Three across', rows: [[1, 1, 1, 1]] },
  { id: 'strip4', name: 'Four across', rows: [[1, 1, 1, 1, 1]] },
  { id: 'two', name: 'Two, one over the other', rows: [[1, 1], [1, 1]] },
  { id: 'side', name: 'Two, side by side', rows: [[1, 1, 1]] },
  { id: 'grid4', name: 'Four', rows: [[1, 1, 1], [1, 1, 1]] },
  { id: 'rows3', name: 'Three, one over another', rows: [[1, 1], [1, 1], [1, 1]] },
  { id: 'classic', name: 'Wide, two, wide', rows: [[1, 1], [1, 1, 1], [1, 1]] },
  { id: 'top', name: 'Big one over two', rows: [[1.4, 1], [1, 1, 1]] },
  { id: 'bottom', name: 'Two over a big one', rows: [[1, 1, 1], [1.4, 1]] },
  { id: 'grid6', name: 'Six', rows: [[1, 1, 1], [1, 1, 1], [1, 1, 1]] },
  { id: 'steps', name: 'Uneven', rows: [[1, 2, 1], [1, 1, 2], [1, 1, 1, 1]] },
  { id: 'tall', name: 'Tall one beside two', across: true, rows: [[1.3, 1], [1, 1, 1]] },
  { id: 'grid9', name: 'Nine', rows: [[1, 1, 1, 1], [1, 1, 1, 1], [1, 1, 1, 1]] },
];
export const layoutById = (id: string): Layout | undefined => LAYOUTS.find((l) => l.id === id);

/** the cells of a layout in a unit square, as fractions */
export function cells(l: Layout): Rect[] {
  const total = l.rows.reduce((s, r) => s + r[0], 0), out: Rect[] = [];
  let y = 0;
  for (const [hgt, ...ws] of l.rows) {
    const h = hgt / total, sum = ws.reduce((s, w) => s + w, 0);
    let x = 0;
    for (const w of ws) {
      out.push({ x: x / sum, y, w: w / sum, h });
      x += w;
    }
    y += h;
  }
  // a layout of columns is a layout of rows turned on its side
  return l.across ? out.map((r) => ({ x: r.y, y: r.x, w: r.h, h: r.w })) : out;
}

const near = (a: number, b: number) => Math.abs(a - b) < 1e-6;

/** where each panel goes on a page this size: inside the margin, with a gutter wherever two meet */
export function place(l: Layout, w: number, h: number, s: Pick<PanelStyle, 'gutter' | 'margin'>): Rect[] {
  const m = Math.max(0, Math.min(s.margin, Math.min(w, h) / 3)), g = Math.max(0, s.gutter) / 2;
  const iw = w - m * 2, ih = h - m * 2;
  return cells(l).map((c) => {
    // half a gutter off every side that doesn't touch the page's edge
    const x0 = m + c.x * iw + (near(c.x, 0) ? 0 : g), y0 = m + c.y * ih + (near(c.y, 0) ? 0 : g);
    const x1 = m + (c.x + c.w) * iw - (near(c.x + c.w, 1) ? 0 : g), y1 = m + (c.y + c.h) * ih - (near(c.y + c.h, 1) ? 0 : g);
    return { x: Math.round(x0), y: Math.round(y0), w: Math.max(1, Math.round(x1) - Math.round(x0)), h: Math.max(1, Math.round(y1) - Math.round(y0)) };
  });
}

/** a fitting layout for a new comic page this shape */
export function startingLayout(w: number, h: number): string {
  const a = w / h;
  return a > 2.2 ? 'strip3' : a > 1.3 ? 'side' : a > 0.85 ? 'grid4' : a > 0.6 ? 'classic' : 'rows3';
}

/** a small picture of a layout, as SVG rects in a 1 × aspect box */
export function sketch(l: Layout, aspect: number): Rect[] {
  return place(l, 100, 100 / aspect, { gutter: 6, margin: 6 });
}
