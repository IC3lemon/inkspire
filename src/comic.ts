// Comics: pages of panels. The panels of each page are a drawing on the Panels layer, made from a
// layout and the comic's panel style (core/panels.ts), so they're saved, shared, undone and exported like
// any drawing, and can be drawn on by hand once that layer is unlocked. While you draw, each stroke
// stays inside the panel it started in, by way of the paint engine's selection.
import {
  addPage as pageAfter, docLength, kindOf, layerById, movePage as pageTo, PANEL_STYLE, panelLayer, pageTracks, removePage as pageOut, setCel, setTrack, uid, wordsLayer,
  type Cel, type Doc, type PanelStyle,
} from './core/doc.ts';
import { layoutById, place, startingLayout } from './core/panels.ts';
import { effect } from '@preact/signals';
import { commit, doc, frame, hasSelection, kind, layerId, prefs, range, say, through, tool } from './state.ts';
import { borrowSelection, engine, settle, tilesFrom, turnPage } from './studio.ts';

export const styleOf = (d: Doc): PanelStyle => d.panels ?? PANEL_STYLE;

// only films have a camera
effect(() => {
  if (kind.value === 'film') return;
  if (tool.peek() === 'camera') tool.value = 'brush';
  through.value = false;
});

// in a comic, lettering goes on the Words layer, above the panels, so a balloon can cross a border;
// putting the lettering down takes you back to the layer you were drawing on
let drawingOn: string | null = null;
effect(() => {
  const t = tool.value, d = doc.peek(), words = wordsLayer(d);
  if (kindOf(d) !== 'comic' || !words) { drawingOn = null; return; }
  if (t === 'text') {
    if (layerId.peek() !== words.id) { drawingOn = layerId.peek(); layerId.value = words.id; }
  } else if (drawingOn) {
    if (layerId.peek() === words.id && layerById(d, drawingOn)) layerId.value = drawingOn;
    drawingOn = null;
  }
});

/** the panels of one layout, drawn at the page's size */
function draw(d: Doc, layoutId: string, s: PanelStyle): Cel['tiles'] {
  const l = layoutById(layoutId);
  const c = new OffscreenCanvas(d.w, d.h), g = c.getContext('2d', { willReadFrequently: true })!;
  g.fillStyle = s.paper;
  g.fillRect(0, 0, d.w, d.h);
  const rects = l ? place(l, d.w, d.h, s) : [];
  const shape = (x: number, y: number, w: number, h: number) => {
    g.beginPath();
    const r = Math.max(0, Math.min(s.round, w / 2, h / 2));
    if (r > 0) g.roundRect(x, y, w, h, r);
    else g.rect(x, y, w, h);
  };
  g.globalCompositeOperation = 'destination-out';
  for (const r of rects) { shape(r.x, r.y, r.w, r.h); g.fill(); }
  g.globalCompositeOperation = 'source-over';
  if (s.border > 0) {
    g.strokeStyle = s.ink;
    g.lineWidth = s.border;
    g.lineJoin = 'round';
    // the line sits just inside each panel's edge, so the gutters stay the width they were asked to be
    for (const r of rects) { const b = s.border / 2; shape(r.x + b, r.y + b, r.w - s.border, r.h - s.border); g.stroke(); }
  }
  const px = new Uint8Array(g.getImageData(0, 0, d.w, d.h).data.buffer);
  // the paint engine keeps colour premultiplied
  for (let i = 0; i < px.length; i += 4) {
    const a = px[i + 3];
    if (a === 255) continue;
    px[i] = Math.round((px[i] * a) / 255); px[i + 1] = Math.round((px[i + 1] * a) / 255); px[i + 2] = Math.round((px[i + 2] * a) / 255);
  }
  return tilesFrom(px);
}

/** the layout this page's panels were made from, if they were */
export function layoutHere(d = doc.peek(), f = frame.peek()): string | null {
  const l = panelLayer(d), cel = l?.track[Math.min(f, l.track.length - 1)]?.cel;
  return cel ? (styleOf(d).layouts[cel] ?? 'custom') : null;
}

/** gives this page (or every page) panels in this layout; null takes them away */
export function setLayout(layoutId: string | null, every = false): void {
  settle();
  let d = pageTracks(doc.peek());
  const l = panelLayer(d);
  if (!l || kindOf(d) !== 'comic') return;
  const f = Math.min(frame.peek(), l.track.length - 1), s = styleOf(d);
  let cel: string | null = null;
  const layouts: Record<string, string> = {};
  if (layoutId) {
    cel = uid();
    d = setCel(d, { id: cel, tiles: draw(d, layoutId, s) });
    layouts[cel] = layoutId;
  }
  d = setTrack(d, l.id, l.track.map((b, i) => (every || i === f ? { ...b, cel } : b)));
  // only the layouts of sheets still in use are worth remembering
  const used = new Set(layerById(d, l.id)!.track.map((b) => b.cel));
  for (const [k, v] of Object.entries(s.layouts)) if (used.has(k)) layouts[k] = v;
  commit({ ...d, panels: { ...s, layouts } });
}

let later = 0;
/** changes how the panels look. This page is redrawn at once, the rest a moment after the last change */
export function restyle(p: Partial<Omit<PanelStyle, 'layouts'>>): void {
  settle();
  const d = doc.peek(), s = { ...styleOf(d), ...p }, here = panelLayer(d)?.track[frame.peek()]?.cel;
  commit(redraw({ ...d, panels: s }, here ? [here] : []), 'panelstyle');
  clearTimeout(later);
  later = window.setTimeout(() => {
    const now = doc.peek();
    commit(redraw(now, Object.keys(styleOf(now).layouts).filter((k) => k !== here)), 'panelstyle');
  }, 500);
}
function redraw(d: Doc, ids: readonly string[]): Doc {
  const s = styleOf(d);
  for (const id of ids) {
    const lay = s.layouts[id];
    if (lay && d.cels.has(id)) d = setCel(d, { id, tiles: draw(d, lay, s) });
  }
  return d;
}

/** a new comic's first page gets panels to start with */
export function firstPanels(): void {
  const d = doc.peek();
  if (kindOf(d) === 'comic' && !layoutHere(d, 0)) setLayout(startingLayout(d.w, d.h), true);
}

// ── pages

export function newPage(copy = false): void {
  settle();
  const f = frame.peek();
  turnPage(true);
  commit(pageAfter(doc.peek(), f, copy));
  frame.value = f + 1;
  range.value = null;
}
export function dropPage(): void {
  settle();
  const d = doc.peek();
  if (docLength(d) <= 1) return say('A comic needs at least one page');
  const f = frame.peek();
  commit(pageOut(d, f));
  frame.value = Math.min(f, docLength(doc.peek()) - 1);
  range.value = null;
}
export function shiftPage(by: -1 | 1): void {
  settle();
  const d = doc.peek(), f = frame.peek(), to = f + by;
  if (to < 0 || to >= docLength(d)) return;
  commit(pageTo(d, f, to));
  frame.value = to;
}

// ── keeping a stroke inside its panel

/** the panels sheet of one page, as which-region-is-each-pixel: 0 where there's paint, else a region number */
interface Regions { cel: Cel; w: number; h: number; ink: Uint8Array; label: Uint16Array; boxes: number[] }
let known: Regions | null = null;

function regions(cel: Cel, w: number, h: number): Regions {
  if (known?.cel === cel && known.w === w && known.h === h) return known;
  const ink = new Uint8Array(w * h), tx = Math.ceil(w / 64);
  for (const [i, t] of cel.tiles) {
    const px = engine.inflate(t), ox = (i % tx) * 64, oy = Math.floor(i / tx) * 64;
    for (let y = 0; y < 64 && oy + y < h; y++) for (let x = 0; x < 64 && ox + x < w; x++) ink[(oy + y) * w + ox + x] = px[(y * 64 + x) * 4 + 3];
  }
  // flood out each open area in turn
  const label = new Uint16Array(w * h), boxes: number[] = [0, 0, 0, 0], stack = new Int32Array(w * h);
  let n = 0;
  for (let s = 0; s < w * h; s++) {
    if (label[s] || ink[s] >= 128) continue;
    if (n === 65535) break;
    n++;
    let top = 0, x0 = w, y0 = h, x1 = 0, y1 = 0;
    stack[top++] = s;
    label[s] = n;
    while (top) {
      const p = stack[--top], x = p % w, y = (p - x) / w;
      if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
      if (x > 0 && !label[p - 1] && ink[p - 1] < 128) { label[p - 1] = n; stack[top++] = p - 1; }
      if (x < w - 1 && !label[p + 1] && ink[p + 1] < 128) { label[p + 1] = n; stack[top++] = p + 1; }
      if (y > 0 && !label[p - w] && ink[p - w] < 128) { label[p - w] = n; stack[top++] = p - w; }
      if (y < h - 1 && !label[p + w] && ink[p + w] < 128) { label[p + w] = n; stack[top++] = p + w; }
    }
    boxes.push(x0, y0, x1, y1);
  }
  return (known = { cel, w, h, ink, label, boxes });
}

/** a stroke starting here keeps to its panel: true if the engine's selection now holds that panel */
export function clipToPanel(x: number, y: number): boolean {
  const d = doc.peek();
  if (kindOf(d) !== 'comic' || !prefs.peek().panelClip || hasSelection.peek()) return false;
  const l = panelLayer(d), f = frame.peek();
  if (!l || !l.visible || l.id === layerId.peek()) return false;
  const c = l.track[Math.min(f, l.track.length - 1)]?.cel, cel = c ? d.cels.get(c) : null;
  if (!cel?.tiles.size) return false;
  const i = Math.floor(x), j = Math.floor(y);
  if (i < 0 || j < 0 || i >= d.w || j >= d.h) return false;
  const r = regions(cel, d.w, d.h), n = r.label[j * d.w + i];
  if (!n) return false;
  // the panel, and under its border, so lines run right up to it
  const pad = Math.ceil(styleOf(d).border) + 4, b = r.boxes.slice(n * 4, n * 4 + 4);
  const x0 = Math.max(0, b[0] - pad), y0 = Math.max(0, b[1] - pad), x1 = Math.min(d.w - 1, b[2] + pad), y1 = Math.min(d.h - 1, b[3] + pad);
  // a panel that is the whole page isn't a panel
  if (b[0] === 0 && b[1] === 0 && b[2] === d.w - 1 && b[3] === d.h - 1) return false;
  engine.x.selectFill(0);
  const u8 = engine.u8, at = engine.selPtr, stride = engine.stride;
  for (let yy = y0; yy <= y1; yy++) {
    const row = yy * d.w, out = at + yy * stride;
    for (let xx = x0; xx <= x1; xx++) if (r.label[row + xx] === n || r.ink[row + xx] > 0) u8[out + xx] = 255;
  }
  borrowSelection();
  return true;
}
