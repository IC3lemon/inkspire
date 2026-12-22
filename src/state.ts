// Everything the interface shows, as signals. The document itself only changes through
// commit() / undo() / redo(), so nothing can slip past history, autosave or the network.
import { computed, effect, signal, type Signal } from '@preact/signals';
import { docLength, kindOf, layerById, newDoc, topLayer, type Doc, type FrameClip, type Range } from './core/doc.ts';
import { apply, step as stepBack, type TileOps } from './core/patch.ts';
import { brushById, type Brush } from './paint/brushes.ts';
import type { BrushParams } from './paint/engine.ts';

export type Tool = 'brush' | 'eraser' | 'fill' | 'shape' | 'select' | 'move' | 'pick' | 'text' | 'camera';
export type ShapeKind = 'line' | 'rect' | 'ellipse' | 'free';
export type SelectKind = 'lasso' | 'rect' | 'wand';

const starts = new WeakMap<Signal<never>, unknown>();
type Parts<T> = readonly (keyof T)[];
/** puts a remembered setting back the way it came: all of it, or just the parts named */
export function restore<T extends object>(sig: Signal<T>, parts?: Parts<T>): void {
  const s = starts.get(sig as Signal<never>) as T;
  sig.value = { ...sig.peek(), ...(parts ? Object.fromEntries(parts.map((k) => [k, s[k]])) : s) };
}
/** is it (or the parts named) still the way it came? */
export function stock<T extends object>(sig: Signal<T>, parts?: Parts<T>): boolean {
  const s = starts.get(sig as Signal<never>) as T, v = sig.value;
  return (parts ?? (Object.keys(s) as (keyof T)[])).every((k) => JSON.stringify(v[k]) === JSON.stringify(s[k]));
}

/** a signal that remembers its value between visits */
function kept<T>(key: string, start: T): Signal<T> {
  let v = start;
  try {
    const s = localStorage.getItem('ink.' + key);
    if (s !== null) {
      const p = JSON.parse(s) as T;
      v = p && typeof p === 'object' && !Array.isArray(p) ? { ...start, ...p } : p;
    }
  } catch { /* private mode, or an old format: start fresh */ }
  const sig = signal(v);
  starts.set(sig as Signal<never>, start);
  let first = true;
  effect(() => {
    const s = JSON.stringify(sig.value);
    if (first) { first = false; return; }
    try { localStorage.setItem('ink.' + key, s); } catch { /* full or blocked */ }
  });
  return sig;
}

// ── the work

export const doc = signal<Doc>(newDoc());
export const frame = signal(0);
export const layerId = signal(doc.peek().layers[1].id);
export const layer = computed(() => layerById(doc.value, layerId.value) ?? topLayer(doc.value));
export const length = computed(() => docLength(doc.value));
/** film, drawing or comic */
export const kind = computed(() => kindOf(doc.value));
/** frames picked on the timesheet */
export const range = signal<Range | null>(null);
export const clipFrames = signal<FrameClip | null>(null);
export const clipPixels = signal<{ w: number; h: number; x: number; y: number; px: Uint8Array<ArrayBuffer> } | null>(null);
/** which of the two clipboards was filled last */
export const clipKind = signal<'frames' | 'pixels' | null>(null);
export const playing = signal(false);
export const hasSelection = signal(false);

// ── tools

export const tool = signal<Tool>('brush');
export const shape = kept<ShapeKind>('shape', 'line');
export const shapeFill = kept('shapeFill', false);
export const selectKind = kept<SelectKind>('select', 'lasso');
export const brushId = kept('brush', 'pencil');
export const eraserId = kept('eraser', 'rub');
/** your tweaks, per brush */
export const tweaks = kept<Record<string, Partial<BrushParams>>>('tweaks', {});
export const colour = kept('colour', '#1c1e24');
export const recent = kept<string[]>('recent', ['#1c1e24', '#d8392b', '#2b6fc2', '#3a9a5b', '#f2b632', '#f4c9a8', '#8a5a3c', '#ffffff']);
export const fill = kept('fill', { tolerance: 24, gap: 6, grow: 2, all: true });
export const mirror = signal(false);

export const activeBrush = computed<Brush>(() => brushById(tool.value === 'eraser' ? eraserId.value : brushId.value));
export function brushParams(b: Brush, t = tweaks.value[b.id]): BrushParams {
  return { ...b.params, size: b.size, ...t };
}
export function tweak(b: Brush, p: Partial<BrushParams> | null): void {
  const next = { ...tweaks.peek() };
  if (p) next[b.id] = { ...next[b.id], ...p };
  else delete next[b.id];
  tweaks.value = next;
}

// ── preferences

export type Font = 'hand' | 'comic' | 'sans' | 'serif';
/** lettering: size is in page px */
export type Balloon = 'none' | 'speech' | 'thought' | 'shout' | 'whisper' | 'caption';
/** where a balloon's tail points, as a compass point, or nowhere */
export type Tail = 'none' | 'n' | 'ne' | 'e' | 'se' | 's' | 'sw' | 'w' | 'nw';
export const lettering = kept('text', { font: 'hand' as Font, size: 72, bold: false, outline: false, balloon: 'none' as Balloon, tail: 'sw' as Tail });
/** the page is shown the way the camera sees it */
export const through = signal(false);

export const onion = kept('onion', { on: true, before: 2, after: 1, opacity: 0.5, falloff: 0.5, tint: 0.75 });
export const prefs = kept('prefs', {
  theme: 'auto' as 'auto' | 'light' | 'dark',
  /** 0..1 line stabiliser */
  steady: 0.18,
  /** <1 = soft touch goes further, >1 = needs a firmer hand */
  pressure: 1,
  /** off, a pen tablet's pressure is left out and its lines come out even. A mouse or finger keeps the
   *  pressure it's given from its speed */
  pressureOn: true,
  sound: false,
  guides: false,
  fingerDraws: true,
  lowLatency: false,
  loop: true,
  timeline: true,
  cell: 24,
  name: '',
  dock: 'left' as 'left' | 'right',
  hint: true,
  /** the first visit's notes have been seen */
  welcomed: false,
  /** in a comic, a stroke stays inside the panel it starts in */
  panelClip: true,
});
/** the settings a person chooses, as opposed to what the app remembers for them */
export const SETTINGS = ['theme', 'steady', 'pressure', 'pressureOn', 'sound', 'guides', 'fingerDraws', 'lowLatency', 'loop', 'dock'] as const;
export const setPref = (p: Partial<(typeof prefs)['value']>): void => { prefs.value = { ...prefs.peek(), ...p }; };

/** all chrome hidden */
export const zen = signal(false);
export const panel = signal<string | null>(null);
export const toggle = (p: string): void => { panel.value = panel.peek() === p ? null : p; };

export const toast = signal<{ text: string; id: number } | null>(null);
let toastTimer = 0;
export function say(text: string, ms = 2600): void {
  toast.value = { text, id: Date.now() };
  clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => { toast.value = null; }, ms);
}
export const busy = signal<{ text: string; done: number; cancel?: () => void } | null>(null);

export function useColour(c: string): void {
  colour.value = c;
  if (tool.peek() === 'eraser' || tool.peek() === 'pick') tool.value = 'brush';
}
export function rememberColour(): void {
  const c = colour.peek();
  if (recent.peek()[0] !== c) recent.value = [c, ...recent.peek().filter((x) => x !== c)].slice(0, 16);
}

// ── history

interface Step { before: Doc; after: Doc; frame: number; layer: string; key?: string; at: number }
const past: Step[] = [];
let future: Step[] = [];
export const canUndo = signal(false);
export const canRedo = signal(false);
const LIMIT = 300;

/** set by the app once the engine exists */
export const hooks: {
  ops: TileOps | null;
  /** finish anything half-done (a transform, a stroke) before the document moves on */
  settle: () => void;
  /** tell collaborators */
  sent: ((before: Doc, after: Doc) => void) | null;
} = { ops: null, settle: () => {}, sent: null };

const refresh = () => {
  canUndo.value = past.length > 0;
  canRedo.value = future.length > 0;
};

/** a pointer held down keeps folding into the same step, however slowly it's dragged */
export const gesture = { down: false };

/** `key` folds a run of the same kind of change (dragging a slider) into one undo step */
export function commit(next: Doc, key?: string): void {
  const before = doc.peek();
  if (next === before) return;
  const last = past.at(-1), now = performance.now();
  if (key && last?.key === key && last.after === before && (gesture.down || now - last.at < 1200)) {
    last.after = next;
    last.at = now;
  } else {
    past.push({ before, after: next, frame: frame.peek(), layer: layerId.peek(), key, at: now });
    if (past.length > LIMIT) past.shift();
  }
  future = [];
  show(next);
  hooks.sent?.(before, next);
  refresh();
}

/** swap the document in without making history (opening a file, a collaborator's edit) */
export function show(next: Doc): void {
  doc.value = next;
  if (!layerById(next, layerId.peek())) layerId.value = topLayer(next).id;
  const r = range.peek();
  if (r && !r.layers.some((id) => layerById(next, id))) range.value = null;
}

function travel(s: Step, from: Doc, to: Doc): void {
  const cur = doc.peek();
  // alone, history is just a pointer swap; in company, undo only what this step changed
  const next = cur === from ? to : apply(cur, stepBack(cur, from, to, hooks.ops!), hooks.ops!);
  show(next);
  hooks.sent?.(cur, next);
  if (layerById(next, s.layer)) layerId.value = s.layer;
  frame.value = s.frame;
  refresh();
}
export function undo(): void {
  hooks.settle();
  const s = past.pop();
  if (!s) return;
  future.push(s);
  travel(s, s.after, s.before);
}
export function redo(): void {
  hooks.settle();
  const s = future.pop();
  if (!s) return;
  past.push(s);
  travel(s, s.before, s.after);
}
export function clearHistory(): void {
  past.length = 0;
  future = [];
  refresh();
}
