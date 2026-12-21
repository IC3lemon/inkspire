// Where the paper sits on the desk: pan, zoom, turn, mirror. Looking through the camera, the sheet shows
// what the camera frames, so a point on the sheet and a point on the page are no longer the same.
import { computed, signal } from '@preact/signals';
import { keysOf, shotAt, toFrame, toPageFrom, type Shot } from './core/camera.ts';
import { darkness } from './sun.ts';
import { doc, frame, prefs, through, tool, zen } from './state.ts';

export interface Placement { x: number; y: number; zoom: number; turn: number; flip: boolean }
/** x/y: offset of the paper's centre from the middle of the window, CSS px */
export const view = signal<Placement>({ x: 0, y: 0, zoom: 1, turn: 0, flip: false });

const middle = (): [number, number] => [innerWidth / 2, innerHeight / 2];

/** the camera being looked through, if it is */
export function lens(): Shot | null {
  const d = doc.peek();
  return through.peek() && tool.peek() !== 'camera' && keysOf(d).length ? shotAt(d, frame.peek()) : null;
}
/** screen px per page px */
export const pageScale = (): number => view.peek().zoom / (lens()?.s ?? 1);

/** page → screen (CSS px) */
export function toScreen(px: number, py: number, v = view.peek()): [number, number] {
  const o = lens();
  return o ? sheetToScreen(...toFrame(o, doc.peek(), px, py), v) : sheetToScreen(px, py, v);
}
/** screen (CSS px) → page */
export function toPage(sx: number, sy: number, v = view.peek()): [number, number] {
  const o = lens();
  return o ? toPageFrom(o, doc.peek(), ...toSheet(sx, sy, v)) : toSheet(sx, sy, v);
}

/** sheet → screen (CSS px) */
function sheetToScreen(px: number, py: number, v = view.peek()): [number, number] {
  const d = doc.peek(), [cx, cy] = middle();
  const x = (px - d.w / 2) * v.zoom, y = (py - d.h / 2) * v.zoom, c = Math.cos(v.turn), s = Math.sin(v.turn);
  const sx = x * c - y * s + v.x, sy = x * s + y * c + v.y;
  return [cx + (v.flip ? -sx : sx), cy + sy];
}
/** screen (CSS px) → sheet */
function toSheet(sx: number, sy: number, v = view.peek()): [number, number] {
  const d = doc.peek(), [cx, cy] = middle();
  const x = (v.flip ? cx - sx : sx - cx) - v.x, y = sy - cy - v.y, c = Math.cos(v.turn), s = Math.sin(v.turn);
  return [(x * c + y * s) / v.zoom + d.w / 2, (y * c - x * s) / v.zoom + d.h / 2];
}
/** row-major 3×3, device px → sheet */
export function inverse(dpr: number, v = view.peek()): number[] {
  const o = toSheet(0, 0, v), a = toSheet(1 / dpr, 0, v), b = toSheet(0, 1 / dpr, v);
  return [a[0] - o[0], b[0] - o[0], o[0], a[1] - o[1], b[1] - o[1], o[1], 0, 0, 1];
}

/** change the view while keeping the page point under (sx, sy) where it is */
export function pivot(sx: number, sy: number, change: Partial<Placement>): void {
  const p = toPage(sx, sy), v = { ...view.peek(), ...change };
  v.zoom = Math.max(0.05, Math.min(48, v.zoom));
  const [nx, ny] = toScreen(p[0], p[1], v);
  v.x += v.flip ? nx - sx : sx - nx;
  v.y += sy - ny;
  view.value = v;
}
export const zoomAt = (sx: number, sy: number, k: number): void => pivot(sx, sy, { zoom: view.peek().zoom * k });
/** where the middle of the page is on screen */
export const pageMiddle = (): [number, number] => { const d = doc.peek(); return sheetToScreen(d.w / 2, d.h / 2); };
/** turns the page about its own middle, radians */
export function turnTo(t: number): void {
  pivot(...pageMiddle(), { turn: Math.atan2(Math.sin(t), Math.cos(t)) });
}
/** turns by a step, landing on whole steps */
export function turnBy(step: number): void {
  turnTo(Math.round((view.peek().turn + step) / Math.abs(step)) * Math.abs(step));
}
export function pan(dx: number, dy: number): void {
  const v = view.peek();
  view.value = { ...v, x: v.x + (v.flip ? -dx : dx), y: v.y + dy };
}
export function flip(): void {
  const v = view.peek();
  view.value = { ...v, flip: !v.flip };
}

/** paper past the edge of the picture, with room for the pegs at the bottom: left, top, right, bottom in page px */
export function margins(d = doc.peek()): [number, number, number, number] {
  const m = Math.min(d.w, d.h), side = Math.round(m * 0.036), foot = Math.round(Math.max(d.h * 0.05, m * 0.094));
  return [side, side, side, foot];
}

/** free space around the chrome */
export const insets = signal({ top: 0, right: 0, bottom: 0, left: 0 });
export function fit(): void {
  const d = doc.peek(), i = zen.peek() ? { top: 0, right: 0, bottom: 0, left: 0 } : insets.peek(), pad = innerWidth < 600 ? 6 : 14, m = margins(d);
  const w = innerWidth - i.left - i.right - pad * 2, h = innerHeight - i.top - i.bottom - pad * 2;
  const zoom = Math.max(0.05, Math.min(w / (d.w + m[0] + m[2]), h / (d.h + m[1] + m[3])));
  const flipped = view.peek().flip;
  const x = (i.left - i.right) / 2;
  view.value = { zoom, turn: 0, flip: flipped, x: flipped ? -x : x, y: (i.top - i.bottom + (m[1] - m[3]) * zoom) / 2 };
  fitted = view.peek();
}
let fitted: Placement | null = null;
/** the page back the way it starts: fitted, straight and not mirrored */
export function home(): void {
  if (view.peek().flip) view.value = { ...view.peek(), flip: false, x: -view.peek().x };
  fit();
}
/** has the page been moved, zoomed, turned or mirrored since it was last fitted? */
export const moved = (): boolean => view.value !== fitted;
/** the space changed: stay fitted if nobody has moved the page since */
export function refit(): void { if (view.peek() === fitted) fit(); }
/** 100%: one page pixel per device pixel */
export function actual(): void { pivot(innerWidth / 2, innerHeight / 2, { zoom: 1 / devicePixelRatio }); }

const realHour = (): number => {
  const t = new Date(), fake = import.meta.env?.DEV ? (globalThis as { HOUR?: number }).HOUR : undefined;
  return fake ?? t.getHours() + t.getMinutes() / 60 + t.getSeconds() / 3600;
};
/** the hour by the clock, to the second, looked at every few seconds (app.tsx) */
export const hour = signal(realHour());
export function tick(): void { hour.value = realHour(); }

/** How dark the room is, 0 to 1: by the clock, unless the window or the lamp has been chosen to stay */
export const dim = computed(() => {
  const t = prefs.value.theme;
  return t === 'dark' ? 1 : t === 'light' ? 0 : darkness(hour.value);
});
/** Past this the writing on the desk is better light than dark. The room gets dark slowly; the writing
    can only be one or the other, so it changes over once, where both read about as well */
const OVER = 0.3;
/** should the writing be light? */
export const lampDue = computed(() => dim.value > OVER);
/** is it: follows lampDue, but waits for the pen to lift, and fades across (app.tsx) */
export const lampOn = signal(lampDue.peek());
export function isNight(): boolean { return lampOn.value; }

/** The hour the light is painted for. A window kept open stops at evening, and a lamp kept on in the
    day is lit at midnight. */
export function clockHour(): number {
  const h = hour.value, t = prefs.value.theme;
  if (t === 'light') return Math.max(6, Math.min(18.2, h));
  if (t === 'dark') return darkness(h) > 0.99 ? h : 22;
  return h;
}
/** which side things are lit from: -1 left, 0 above, 1 right, and anywhere between */
export const sunSide = signal(-1);
