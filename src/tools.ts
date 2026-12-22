// Hands on the paper: pointer events in, tool actions out.
import { effect, signal, untracked } from '@preact/signals';
import { rgbToHex } from './core/doc.ts';
import { hush, scratch } from './audio/sound.ts';
import { SELECT } from './paint/engine.ts';
import { guessShape, MousePressure, tiltOf, Towline, type Sample } from './paint/pen.ts';
import {
  abandon, begin, bucket, colourAt, duplicatePixels, engine, fillPath, finish, floatBox, floating, floatingCorners, invalidate, pickUp, reshape,
  borrowed, selectedAt, selectPath, selectWand, settle, strokeStyle, tickers, wire, canvas, liveSpot, type Pt,
} from './studio.ts';
import {
  activeBrush, brushParams, commit, doc, frame, hasSelection, layerId, panel, playing, prefs, redo, rememberColour, say, selectKind, shape, shapeFill, tool,
  tweak, undo, useColour, type Tool,
} from './state.ts';
import { pan, pageScale, pivot, toPage, toScreen, turnBy, turnTo, view } from './view.ts';
import { cornersOf, frameAt, keyed, type Shot } from './core/camera.ts';
import { uid } from './core/doc.ts';
import { placeText, startText, typing } from './lettering.ts';
import { clipToPanel } from './comic.ts';

interface Drag {
  move(e: PointerEvent): void;
  up(e: PointerEvent): void;
  cancel(): void;
  /** strokes can be taken back if a second finger lands */
  stroke?: true;
}

/** a path being dragged out, in page space, for the overlay to draw */
export const trail = signal<{ pts: number[]; kind: 'lasso' | 'fill' } | null>(null);
/** where the pointer is, CSS px; null when it isn't over the desk */
export const hover = signal<{ x: number; y: number; type: string } | null>(null);
/** colour under the dropper */
export const dropper = signal<{ x: number; y: number; colour: string } | null>(null);
/** right-click palette */
export const palette = signal<{ x: number; y: number } | null>(null);
/** live brush size while it's being changed, to show the ring */
export const sizing = signal(false);
/** keys held down that change what the pointer does */
export const held = signal<{ space: boolean; alt: boolean; turn: boolean; shift: boolean; ctrl: boolean }>({ space: false, alt: false, turn: false, shift: false, ctrl: false });

let drag: Drag | null = null;
let dragId = -1;
let downAt = 0;
let penSeen = 0;
let lastEnd: { x: number; y: number; key: string } | null = null;
const fingers = new Map<number, { x: number; y: number }>();

export const busyHand = (): boolean => !!drag;

// ── freehand, with everything that can happen to a stroke on the way ────────────────────────

function strokeDrag(e0: PointerEvent): Drag | null {
  if (!begin()) return null;
  clipToPanel(...toPage(e0.clientX, e0.clientY));
  const style = strokeStyle(), p0 = prefs.peek(), mouse = e0.pointerType === 'pen' ? null : new MousePressure();
  const pts: Sample[] = [];
  let stillSince = performance.now(), still: [number, number] = [e0.clientX, e0.clientY];
  let snap: ReturnType<typeof guessShape> = null;
  const here = liveSpot(), key = `${here.layer}/${frame.peek()}`;

  // shift: straight from the last mark, or from here if there isn't one
  if (e0.shiftKey) {
    const [x, y] = toPage(e0.clientX, e0.clientY);
    const from = lastEnd?.key === key ? lastEnd : { x, y };
    return lineDrag(from, style, (x1, y1) => { lastEnd = { x: x1, y: y1, key }; });
  }

  engine.begin(style);
  // the others see the stroke as it's drawn; where it's kept inside a panel, they see it kept once it lands
  wire.begin?.(borrowed() ? { ...style, useSel: hasSelection.peek() } : style, here.layer, here.block);
  const tow = new Towline(p0.steady, (s) => {
    engine.point(s.x, s.y, s.p, s.tilt, s.azimuth);
    wire.point?.(s.x, s.y, s.p, s.tilt, s.azimuth);
    pts.push(s);
  });

  const feed = (e: PointerEvent) => {
    const list = e.getCoalescedEvents?.() ?? [];
    for (const c of list.length ? list : [e]) {
      const [x, y] = toPage(c.clientX, c.clientY);
      // a pen with its pressure turned off draws as if pressed firmly all the way
      const raw = mouse ? mouse.at(x, y, c.timeStamp, view.peek().zoom) : p0.pressureOn ? c.pressure : 1;
      tow.push({ x, y, p: Math.pow(Math.max(0.001, raw), p0.pressure), ...tiltOf(c), t: c.timeStamp });
    }
  };
  feed(e0);
  invalidate();

  const tick = (now: number) => {
    if (!snap && now - stillSince > 520 && pts.length > 8) {
      snap = guessShape(pts);
      stillSince = Infinity;
      if (snap) {
        wire.end?.();
        redraw(e0.clientX, e0.clientY, true);
      }
    } else if (!snap && now - stillSince > 8) tow.idle(now);
  };
  tickers.add(tick);

  let grab = 1;
  const redraw = (cx: number, cy: number, first = false) => {
    const [x, y] = first ? [pts[pts.length - 1].x, pts[pts.length - 1].y] : toPage(cx, cy);
    const p = pts.reduce((m, s) => m + s.p, 0) / pts.length;
    engine.revert();
    if (snap!.kind === 'line') straight(style, pts[0].x, pts[0].y, x, y, p);
    else {
      const s = snap!, r = Math.hypot(x - s.cx, y - s.cy);
      if (first) grab = Math.max(1, r);
      oval(style, s.cx, s.cy, (s.a * r) / grab, (s.b * r) / grab, s.turn, p);
    }
    invalidate();
  };

  return {
    stroke: true,
    move(e) {
      if (Math.hypot(e.clientX - still[0], e.clientY - still[1]) > 5) {
        still = [e.clientX, e.clientY];
        if (stillSince !== Infinity) stillSince = performance.now();
      }
      if (snap) return redraw(e.clientX, e.clientY);
      feed(e);
      if (p0.sound) scratch(e.clientX, e.clientY, e.pressure || 0.5);
      invalidate();
    },
    up() {
      tickers.delete(tick);
      if (!snap) {
        tow.finish();
        engine.end();
        wire.end?.();
      }
      hush();
      const z = pts[pts.length - 1];
      lastEnd = { x: z.x, y: z.y, key };
      if (tool.peek() === 'brush') rememberColour();
      finish();
    },
    cancel() {
      tickers.delete(tick);
      hush();
      wire.end?.();
      abandon();
    },
  };
}

type Style = ReturnType<typeof strokeStyle>;

function straight(s: Style, x0: number, y0: number, x1: number, y1: number, p = 1): void {
  engine.begin(s);
  const n = Math.max(2, Math.ceil(Math.hypot(x1 - x0, y1 - y0) / 24));
  for (let i = 0; i <= n; i++) engine.point(x0 + ((x1 - x0) * i) / n, y0 + ((y1 - y0) * i) / n, p, 0, 0);
  engine.end();
}
function oval(s: Style, cx: number, cy: number, a: number, b: number, turn: number, p = 1): void {
  engine.begin(s);
  const n = Math.max(24, Math.min(240, Math.ceil((a + b) / 6))), c = Math.cos(turn), q = Math.sin(turn);
  for (let i = 0; i <= n + 1; i++) {
    const t = (i / n) * Math.PI * 2, x = Math.cos(t) * a, y = Math.sin(t) * b;
    engine.point(cx + x * c - y * q, cy + x * q + y * c, p, 0, 0);
  }
  engine.end();
}
const ovalPath = (cx: number, cy: number, a: number, b: number): number[] =>
  Array.from({ length: 144 }, (_, i) => [cx + Math.cos((i / 72) * Math.PI) * a, cy + Math.sin((i / 72) * Math.PI) * b]).flat();

const snapAngle = (x0: number, y0: number, x: number, y: number): [number, number] => {
  const r = Math.hypot(x - x0, y - y0), a = Math.round(Math.atan2(y - y0, x - x0) / (Math.PI / 12)) * (Math.PI / 12);
  return [x0 + Math.cos(a) * r, y0 + Math.sin(a) * r];
};

function lineDrag(from: { x: number; y: number }, style: Style, done?: (x: number, y: number) => void, snapWith: 'ctrlKey' | 'shiftKey' = 'ctrlKey'): Drag {
  let end: [number, number] = [from.x, from.y];
  const draw = (e: PointerEvent) => {
    end = toPage(e.clientX, e.clientY);
    if (e[snapWith]) end = snapAngle(from.x, from.y, ...end);
    engine.revert();
    straight(style, from.x, from.y, ...end);
    invalidate();
  };
  return {
    stroke: true,
    move: draw,
    up(e) { draw(e); done?.(...end); rememberColour(); finish(); },
    cancel: abandon,
  };
}

// ── shapes

function shapeDrag(e0: PointerEvent): Drag | null {
  const kind = shape.peek();
  if (kind === 'free') return pathDrag(e0, 'fill');
  if (!begin()) return null;
  clipToPanel(...toPage(e0.clientX, e0.clientY));
  const style = strokeStyle(), [x0, y0] = toPage(e0.clientX, e0.clientY), solid = shapeFill.peek();
  if (kind === 'line') return lineDrag({ x: x0, y: y0 }, style, undefined, 'shiftKey');
  const draw = (e: PointerEvent) => {
    let [x, y] = toPage(e.clientX, e.clientY);
    if (e.shiftKey) {
      const m = Math.max(Math.abs(x - x0), Math.abs(y - y0));
      x = x0 + Math.sign(x - x0 || 1) * m;
      y = y0 + Math.sign(y - y0 || 1) * m;
    }
    const ax = e.altKey ? 2 * x0 - x : x0, ay = e.altKey ? 2 * y0 - y : y0;
    engine.revert();
    if (kind === 'rect') {
      if (solid) fillPath([ax, ay, x, ay, x, y, ax, y], false);
      else {
        straight(style, ax, ay, x, ay);
        straight(style, x, ay, x, y);
        straight(style, x, y, ax, y);
        straight(style, ax, y, ax, ay);
      }
    } else {
      const cx = (ax + x) / 2, cy = (ay + y) / 2, a = Math.abs(x - ax) / 2, b = Math.abs(y - ay) / 2;
      if (solid) fillPath(ovalPath(cx, cy, a, b), false);
      else oval(style, cx, cy, a, b, 0);
    }
    invalidate();
  };
  return { stroke: true, move: draw, up() { rememberColour(); finish(); }, cancel: abandon };
}

/** lasso, for selecting or for filling */
function pathDrag(e0: PointerEvent, kind: 'lasso' | 'fill'): Drag {
  const pts = [...toPage(e0.clientX, e0.clientY)], op = selectOp(e0);
  trail.value = { pts, kind };
  return {
    move(e) {
      for (const c of e.getCoalescedEvents?.() ?? [e]) {
        const [x, y] = toPage(c.clientX, c.clientY);
        if (Math.hypot(x - pts[pts.length - 2], y - pts[pts.length - 1]) * view.peek().zoom > 1) pts.push(x, y);
      }
      trail.value = { pts, kind };
    },
    up() {
      trail.value = null;
      if (kind === 'lasso') return caught(pts, op);
      if (pts.length >= 6 && begin()) {
        fillPath(pts, false);
        rememberColour();
        finish();
      }
    },
    cancel() { trail.value = null; },
  };
}

const selectOp = (e: PointerEvent): number =>
  e.shiftKey && e.altKey ? SELECT.intersect : e.shiftKey ? SELECT.add : e.altKey ? SELECT.subtract : SELECT.replace;

let shown = false;
/** a selection is made: pick up what it caught, ready to be carried off */
function caught(pts: number[], op: number): void {
  selectPath(pts, op);
  liftSelection();
}
function liftSelection(): void {
  if (!hasSelection.peek() || !pickUp()) return;
  if (!shown) say(`Drag it to move it. Corners size it, the knob on top turns it${matchMedia('(pointer: fine)').matches ? ', Alt-drag carries off a copy' : ''}`);
  shown = true;
}

function selectDrag(e0: PointerEvent): Drag | null {
  const kind = selectKind.peek(), op = selectOp(e0);
  const [x0, y0] = toPage(e0.clientX, e0.clientY);
  // inside what's held, or what's selected: carry it (with Alt, a copy of it)
  const q = floatingCorners();
  if (q && inside(q, x0, y0)) return !e0.altKey || duplicatePixels() ? carry(e0) : null;
  if (!q && !e0.shiftKey && selectedAt(x0, y0) && (e0.altKey ? duplicatePixels() : pickUp())) return carry(e0);
  // anywhere else starts again
  if (q) settle();
  if (kind === 'wand') {
    selectWand(x0, y0, op);
    liftSelection();
    return null;
  }
  if (kind === 'lasso') return pathDrag(e0, 'lasso');
  let pts: number[] = [];
  return {
    move(e) {
      const [x, y] = toPage(e.clientX, e.clientY);
      pts = [x0, y0, x, y0, x, y, x0, y];
      trail.value = { pts, kind: 'lasso' };
    },
    up() { trail.value = null; caught(pts, op); },
    cancel() { trail.value = null; },
  };
}

// ── moving what's been picked up

const inside = (q: readonly Pt[], x: number, y: number): boolean => {
  let sign = 0;
  for (let i = 0; i < 4; i++) {
    const [ax, ay] = q[i], [bx, by] = q[(i + 1) % 4], c = (bx - ax) * (y - ay) - (by - ay) * (x - ax);
    if (c === 0) continue;
    if (sign && Math.sign(c) !== sign) return false;
    sign = Math.sign(c);
  }
  return true;
};

/** carrying what's held; Shift keeps it level or plumb */
function carry(e0: PointerEvent): Drag {
  const start = floatingCorners()!, [x0, y0] = toPage(e0.clientX, e0.clientY);
  return {
    move(e) {
      const [x, y] = toPage(e.clientX, e.clientY);
      let dx = Math.round(x - x0), dy = Math.round(y - y0);
      if (e.shiftKey) Math.abs(dx) > Math.abs(dy) ? (dy = 0) : (dx = 0);
      reshape(start.map(([px, py]) => [px + dx, py + dy]));
    },
    up() {},
    cancel() { reshape(start); },
  };
}

function moveDrag(e0: PointerEvent): Drag | null {
  if (!floating() && !pickUp()) {
    say('Nothing to move on this drawing');
    return null;
  }
  const start = floatingCorners()!, [x0, y0] = toPage(e0.clientX, e0.clientY);
  if (inside(start, x0, y0)) return carry(e0);
  // outside it: turn it
  const spin = spinner(start, x0, y0);
  return { move(e) { spin(e); }, up() {}, cancel() { reshape(start); } };
}

/** turning what's held about its middle, from a grip at (x0, y0); Shift turns in steps of 15° */
function spinner(start: Pt[], x0: number, y0: number): (e: PointerEvent) => void {
  const cx = start.reduce((s, c) => s + c[0], 0) / 4, cy = start.reduce((s, c) => s + c[1], 0) / 4, a0 = Math.atan2(y0 - cy, x0 - cx);
  return (e) => {
    const [x, y] = toPage(e.clientX, e.clientY);
    let a = Math.atan2(y - cy, x - cx) - a0;
    if (e.shiftKey) a = Math.round(a / (Math.PI / 12)) * (Math.PI / 12);
    const c = Math.cos(a), s = Math.sin(a);
    reshape(start.map(([px, py]) => [cx + (px - cx) * c - (py - cy) * s, cy + (px - cx) * s + (py - cy) * c]));
  };
}

/** follows one pointer on a handle until it lets go */
function follow(e0: PointerEvent, move: (e: PointerEvent) => void): void {
  e0.stopPropagation();
  const el = e0.currentTarget as Element, on = (ev: Event) => move(ev as PointerEvent);
  el.setPointerCapture(e0.pointerId);
  const up = () => {
    el.removeEventListener('pointermove', on);
    el.removeEventListener('pointerup', up);
    el.removeEventListener('pointercancel', up);
  };
  el.addEventListener('pointermove', on);
  el.addEventListener('pointerup', up);
  el.addEventListener('pointercancel', up);
}

/** the knob on top of what's held: turns it */
export function dragSpin(e0: PointerEvent): void {
  const start = floatingCorners();
  if (!start) return;
  follow(e0, spinner(start, ...toPage(e0.clientX, e0.clientY)));
}

/** dragging one of the eight handles. i: 0–3 corners, 4–7 edge middles, clockwise from top left */
export function dragHandle(e0: PointerEvent, i: number): void {
  const start = floatingCorners();
  if (!start) return;
  const mid = (a: Pt, b: Pt): Pt => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
  follow(e0, (e) => {
    const [x, y] = toPage(e.clientX, e.clientY);
    if (i < 4 && (e.ctrlKey || e.metaKey)) return reshape(start.map((c, k) => (k === i ? [x, y] : c))); // distort
    const from: Pt = i < 4 ? start[i] : mid(start[i - 4], start[(i - 3) % 4]);
    const to: Pt = e.altKey ? mid(start[0], start[2]) : i < 4 ? start[(i + 2) % 4] : mid(start[(i - 2) % 4], start[(i - 1) % 4]);
    // the box's own axes, so a rotated box scales along its sides
    const ux = norm(start[0], start[1]), uy = norm(start[0], start[3]);
    const det = ux[0] * uy[1] - ux[1] * uy[0];
    const split = (p: Pt): Pt => {
      const dx = p[0] - to[0], dy = p[1] - to[1];
      return [(dx * uy[1] - dy * uy[0]) / det, (dy * ux[0] - dx * ux[1]) / det];
    };
    const [fx, fy] = split(from), [nx, ny] = split([x, y]);
    let sx = Math.abs(fx) > 1e-3 ? nx / fx : 1, sy = Math.abs(fy) > 1e-3 ? ny / fy : 1;
    if (i < 4 && !e.shiftKey) {
      // keep proportions unless asked not to
      const k = (nx * fx + ny * fy) / (fx * fx + fy * fy);
      sx = sy = k;
    } else if (i >= 4) (i - 4) % 2 ? (sy = 1) : (sx = 1);
    const keep = (v: number) => (Math.abs(v) < 0.01 ? 0.01 * (v < 0 ? -1 : 1) : v);
    sx = keep(sx);
    sy = keep(sy);
    reshape(start.map((c) => {
      const [a, b] = split(c);
      return [to[0] + ux[0] * a * sx + uy[0] * b * sy, to[1] + ux[1] * a * sx + uy[1] * b * sy];
    }));
  });
}
const norm = (a: Pt, b: Pt): Pt => {
  const d = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
  return [(b[0] - a[0]) / d, (b[1] - a[1]) / d];
};
/** mirror the floating pixels in place */
export function flipFloat(vertical: boolean): void {
  if (!floating() && !pickUp()) return;
  const [a, b, c, d] = floatingCorners()!;
  reshape(vertical ? [d, c, b, a] : [b, a, d, c]);
}

// ── looking around

function panDrag(e0: PointerEvent): Drag {
  let x = e0.clientX, y = e0.clientY;
  return {
    move(e) { pan(e.clientX - x, e.clientY - y); x = e.clientX; y = e.clientY; },
    up() {},
    cancel() {},
  };
}
export let turnedByHand = false;
export const handsOff = (): void => { turnedByHand = false; };
function turnDrag(e0: PointerEvent): Drag {
  turnedByHand = true;
  const cx = innerWidth / 2, cy = innerHeight / 2, t0 = view.peek().turn, a0 = Math.atan2(e0.clientY - cy, e0.clientX - cx);
  return {
    move(e) {
      let t = t0 + (Math.atan2(e.clientY - cy, e.clientX - cx) - a0) * (view.peek().flip ? -1 : 1);
      t = Math.atan2(Math.sin(t), Math.cos(t));
      const sq = Math.round(t / (Math.PI / 12)) * (Math.PI / 12);
      if (e.shiftKey || Math.abs(t) < 0.035) t = sq;
      pivot(cx, cy, { turn: t });
    },
    up() {},
    cancel() {},
  };
}
function pickDrag(e0: PointerEvent): Drag {
  const look = (e: PointerEvent) => {
    const c = colourAt(...toPage(e.clientX, e.clientY));
    dropper.value = c && { x: e.clientX, y: e.clientY, colour: rgbToHex(...c) };
  };
  look(e0);
  return {
    move: look,
    up() {
      if (dropper.peek()) useColour(dropper.peek()!.colour);
      dropper.value = null;
      invalidate();
    },
    cancel() { dropper.value = null; },
  };
}
/** ctrl+alt drag: sideways changes size, like most paint programs */
function sizeDrag(e0: PointerEvent): Drag {
  const b = activeBrush.peek(), s0 = brushParams(b).size;
  sizing.value = true;
  return {
    move(e) { setSize(s0 * Math.exp((e.clientX - e0.clientX) / 160)); },
    up() { sizing.value = false; },
    cancel() { sizing.value = false; },
  };
}
export function setSize(v: number): void {
  const b = activeBrush.peek();
  const s = Math.max(b.id === 'pixel' ? 1 : 0.5, Math.min(b.max, v));
  tweak(b, { size: s < 10 ? Math.round(s * 10) / 10 : Math.round(s) });
}
let sizeTimer = 0;
export function nudgeSize(k: number): void {
  const s = brushParams(activeBrush.peek()).size;
  setSize(Math.abs(s * k - s) < 0.5 ? s + Math.sign(k - 1) * 0.5 : s * k);
  sizing.value = true;
  clearTimeout(sizeTimer);
  sizeTimer = window.setTimeout(() => { sizing.value = false; }, 500);
}

/** two or more fingers: pan, zoom, turn. A quick tap: two = undo, three = redo */
let pinch: { a: number; d: number; x: number; y: number; moved: number; n: number; t: number } | null = null;
function pinchFrame(): { a: number; d: number; x: number; y: number } {
  const [p, q] = [...fingers.values()];
  return { a: Math.atan2(q.y - p.y, q.x - p.x), d: Math.hypot(q.x - p.x, q.y - p.y), x: (p.x + q.x) / 2, y: (p.y + q.y) / 2 };
}

// ── wiring

function pick(e: PointerEvent): Drag | null {
  const h = held.peek();
  if (e.button === 1 || h.space) return panDrag(e);
  if (h.turn) return turnDrag(e);
  if (e.ctrlKey && e.altKey) return sizeDrag(e);
  const t = tool.peek();
  if (t === 'pick' || (e.altKey && (t === 'brush' || t === 'fill' || (t === 'shape' && !e.shiftKey)))) return pickDrag(e);
  switch (t) {
    case 'brush':
    case 'eraser': return strokeDrag(e);
    case 'fill': {
      bucket(...toPage(e.clientX, e.clientY), e.shiftKey);
      rememberColour();
      return null;
    }
    case 'shape': return shapeDrag(e);
    case 'select': return selectDrag(e);
    case 'move': return moveDrag(e);
    case 'text': return textDrag(e);
    case 'camera': return camDrag(e);
  }
}

// ── lettering

function textDrag(e0: PointerEvent): Drag | null {
  // a click away from the words being typed sets them
  if (typing.peek()) { void placeText(); return null; }
  const [x, y] = toPage(e0.clientX, e0.clientY), q = floatingCorners();
  if (q && inside(q, x, y)) return carry(e0);
  startText(x, y);
  return null;
}

// ── the camera: framing the shot on this frame

const shotHere = (): Shot => keyed(doc.peek(), frame.peek());
const aim = (o: Shot): void => commit(frameAt(doc.peek(), frame.peek(), o, uid), 'camera');
const STEP = Math.PI / 12;
/** Shift turns in steps; near square it settles square */
const snapTurn = (r: number, e: PointerEvent): number => (e.shiftKey ? Math.round(r / STEP) * STEP : Math.abs(Math.atan2(Math.sin(r), Math.cos(r))) < 0.03 ? 0 : r);

function camDrag(e0: PointerEvent): Drag {
  const o = shotHere(), [x0, y0] = toPage(e0.clientX, e0.clientY);
  // inside the frame: carry it. Outside: turn it
  if (inside(cornersOf(o, doc.peek()), x0, y0)) return {
    move(e) {
      const [x, y] = toPage(e.clientX, e.clientY);
      let dx = x - x0, dy = y - y0;
      if (e.shiftKey) Math.abs(dx) > Math.abs(dy) ? (dy = 0) : (dx = 0);
      aim({ ...o, x: o.x + dx, y: o.y + dy });
    },
    up() {},
    cancel() {},
  };
  const turn = camTurner(o, x0, y0);
  return { move: turn, up() {}, cancel() {} };
}
function camTurner(o: Shot, x0: number, y0: number): (e: PointerEvent) => void {
  const a0 = Math.atan2(y0 - o.y, x0 - o.x);
  return (e) => {
    const [x, y] = toPage(e.clientX, e.clientY);
    aim({ ...o, r: snapTurn(o.r + Math.atan2(y - o.y, x - o.x) - a0, e) });
  };
}
/** a corner of the camera's frame: closer or further, about its middle */
export function dragCamCorner(e0: PointerEvent): void {
  const o = shotHere(), [x0, y0] = toPage(e0.clientX, e0.clientY), far = Math.max(1, Math.hypot(x0 - o.x, y0 - o.y));
  follow(e0, (e) => {
    const [x, y] = toPage(e.clientX, e.clientY);
    aim({ ...o, s: (o.s * Math.hypot(x - o.x, y - o.y)) / far });
  });
}
/** the knob on top of the camera's frame */
export function dragCamSpin(e0: PointerEvent): void {
  const o = shotHere();
  follow(e0, camTurner(o, ...toPage(e0.clientX, e0.clientY)));
}

export function attach(el: HTMLElement): void {
  let restore: Tool | null = null;

  el.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    (document.activeElement as HTMLElement | null)?.blur?.();
    panel.value = null;
    palette.value = null;
    playing.value = false;

    if (e.pointerType === 'pen') penSeen = performance.now();
    if (e.pointerType === 'touch') {
      // a resting palm arrives as a wide, uninvited touch right after the pen
      if (performance.now() - penSeen < 800 && fingers.size === 0 && Math.max(e.width, e.height) > 40) return;
      fingers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      el.setPointerCapture(e.pointerId);
      if (fingers.size >= 2) {
        if (drag && (!drag.stroke || performance.now() - downAt < 350)) {
          drag.cancel();
          drag = null;
        }
        if (!drag) pinch = { ...pinchFrame(), moved: pinch?.moved ?? 0, n: fingers.size, t: pinch?.t ?? performance.now() };
        return;
      }
      if (!prefs.peek().fingerDraws || penSeen) {
        drag = panDrag(e);
        dragId = e.pointerId;
        return;
      }
    }
    if (drag) return;
    if (e.button === 2) {
      palette.value = { x: e.clientX, y: e.clientY };
      return;
    }
    el.setPointerCapture(e.pointerId);
    if (e.pointerType === 'pen' && (e.button === 5 || e.buttons & 32) && tool.peek() !== 'eraser') {
      restore = tool.peek();
      tool.value = 'eraser';
    }
    downAt = performance.now();
    drag = pick(e);
    dragId = e.pointerId;
  });

  el.addEventListener('pointermove', (e) => {
    if (e.pointerType !== 'touch') hover.value = { x: e.clientX, y: e.clientY, type: e.pointerType };
    if (fingers.has(e.pointerId)) fingers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pinch && fingers.size >= 2) {
      const f = pinchFrame();
      pinch.moved += Math.abs(f.d - pinch.d) + Math.hypot(f.x - pinch.x, f.y - pinch.y);
      if (pinch.moved > 12) {
        let da = f.a - pinch.a;
        da -= Math.round(da / (2 * Math.PI)) * 2 * Math.PI;
        const v = view.peek();
        pan(f.x - pinch.x, f.y - pinch.y);
        pivot(f.x, f.y, { zoom: v.zoom * (f.d / Math.max(1, pinch.d)), turn: v.turn + (v.flip ? -da : da) });
      }
      Object.assign(pinch, f);
      return;
    }
    if (drag && e.pointerId === dragId) drag.move(e);
  });

  const end = (e: PointerEvent, cancelled: boolean) => {
    fingers.delete(e.pointerId);
    if (pinch) {
      if (fingers.size === 0) {
        if (pinch.moved < 12 && performance.now() - pinch.t < 320) pinch.n >= 3 ? redo() : undo();
        else {
          // settle to square if it's nearly there
          const t = view.peek().turn;
          if (Math.abs(t) < 0.06) pivot(innerWidth / 2, innerHeight / 2, { turn: 0 });
        }
        pinch = null;
      } else if (fingers.size >= 2) Object.assign(pinch, pinchFrame());
      return;
    }
    if (!drag || e.pointerId !== dragId) return;
    const d = drag;
    drag = null;
    cancelled ? d.cancel() : d.up(e);
    if (restore) {
      tool.value = restore;
      restore = null;
    }
  };
  el.addEventListener('pointerup', (e) => end(e, false));
  el.addEventListener('pointercancel', (e) => end(e, true));
  el.addEventListener('pointerleave', () => { if (!drag) hover.value = null; });
  el.addEventListener('contextmenu', (e) => e.preventDefault());

  el.addEventListener('wheel', (e) => {
    e.preventDefault();
    if (drag?.stroke) return;
    // trackpads report small fractional or two-axis deltas; wheels come in fat steps
    const pad = e.deltaMode === 0 && (e.deltaX !== 0 || Math.abs(e.deltaY) < 40 || !Number.isInteger(e.deltaY));
    if (e.altKey && !e.ctrlKey) pad ? turnTo(view.peek().turn + (e.deltaY || e.deltaX) * 0.004) : turnBy(Math.sign(e.deltaY) * (Math.PI / 12));
    else if (e.ctrlKey || e.metaKey) pivot(e.clientX, e.clientY, { zoom: view.peek().zoom * Math.exp(-e.deltaY * (pad ? 0.012 : 0.0022)) });
    else if (e.shiftKey && !pad) nudgeSize(e.deltaY < 0 ? 1.1 : 1 / 1.1);
    else if (pad) pan(-e.deltaX, -e.deltaY);
    else pivot(e.clientX, e.clientY, { zoom: view.peek().zoom * Math.exp(-e.deltaY * 0.0016) });
  }, { passive: false });

  // a held-up transform belongs to the drawing it came from
  effect(() => {
    void [frame.value, layerId.value];
    untracked(() => { if (floating()) settle(); });
  });
  effect(() => {
    const t = tool.value;
    untracked(() => {
      // words still being typed are set down where they are
      if (t !== 'text' && typing.peek()) void placeText(true);
      if (t === 'move') pickUp();
      else if (floating()) settle();
    });
  });
  effect(() => cursor(el));
}

// ── cursor: a real OS cursor whenever possible, because nothing in a page can follow the pen as tightly

const ringCache = new Map<string, string>();
function cursor(el: HTMLElement): void {
  const h = held.value, t = tool.value, b = activeBrush.value;
  void [view.value, frame.value];
  const size = brushParams(b).size * pageScale();
  let c = 'crosshair';
  if (h.space) c = 'grab';
  else if (h.turn) c = 'ew-resize';
  else if (t === 'move') c = 'move';
  else if (t === 'text') {
    const at = hover.value, q = floatBox.value, p = at && q && toPage(at.x, at.y);
    c = p && inside(q, p[0], p[1]) ? 'move' : 'text';
  }
  else if (t === 'camera') {
    const at = hover.value, p = at && toPage(at.x, at.y);
    c = p && inside(cornersOf(shotHere(), doc.value), p[0], p[1]) ? 'move' : 'alias';
  }
  else if (t === 'select') {
    const at = hover.value, q = floatBox.value, p = at && toPage(at.x, at.y);
    if (p && !h.shift && (q ? inside(q, p[0], p[1]) : hasSelection.value && selectedAt(p[0], p[1]))) c = h.alt ? 'copy' : 'move';
  }
  else if (h.alt && (t === 'brush' || t === 'fill')) c = 'crosshair';
  else if (t === 'brush' || t === 'eraser') {
    const d = Math.round(size);
    if (d >= 7 && d <= 118) {
      const key = String(d);
      let url = ringCache.get(key);
      if (!url) {
        const n = d + 4, r = d / 2, m = n / 2;
        const ring = (w: number, s: string, o: number) => `<circle cx="${m}" cy="${m}" r="${r}" fill="none" stroke="${s}" stroke-width="${w}" opacity="${o}"/>`;
        url = `url('data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="${n}" height="${n}">${ring(2.4, '#fff', 0.5)}${ring(1, '#14171a', 0.85)}<circle cx="${m}" cy="${m}" r=".9" fill="#14171a"/></svg>`)}') ${m} ${m}, crosshair`;
        if (ringCache.size > 300) ringCache.clear();
        ringCache.set(key, url);
      }
      c = url;
    } else c = DOT;
  }
  if (el.style.cursor !== c) el.style.cursor = c;
}
const DOT = `url('data:image/svg+xml,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="13" height="13"><circle cx="6.5" cy="6.5" r="2.6" fill="#14171a" stroke="#fff" stroke-width="1.2"/></svg>')}') 6.5 6.5, crosshair`;

/** true when the OS cursor can't show the brush and the overlay has to draw the ring */
export const bigBrush = (): boolean => {
  const t = tool.value;
  return (t === 'brush' || t === 'eraser') && brushParams(activeBrush.value).size * view.value.zoom > 118;
};

export { canvas, toScreen };
