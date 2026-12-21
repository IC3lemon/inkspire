// Every action with a name, in one place: keys, menus and the shortcut sheet all read this list.
import { signal } from '@preact/signals';
import { addDrawing, changeHold, copyFrames, pasteCopied, playPause, removeDrawings, repeat, reverse, step, stepDrawing, stepLayer, addLayer, holdAll, stopAndReturn, dropKeyHere } from './film.ts';
import { BRUSHES } from './paint/brushes.ts';
import {
  brushId, canRedo, canUndo, clipKind, clipPixels, hasSelection, mirror, onion, panel, playing, prefs, range, redo, setPref, tool, undo,
  zen, colour, useColour, recent, say, type Tool,
} from './state.ts';
import { abandon, clearDrawing, copyPixels, floating, pastePixels, selectAll, selectInvert, selectNone, settle, settleAcross, unsettle } from './studio.ts';
import { busyHand, flipFloat, handsOff, held, hover, nudgeSize, palette, turnedByHand } from './tools.ts';
import { blocksIn } from './core/doc.ts';
import { doc, gesture, kind, layer, through } from './state.ts';
import { dropPage, newPage } from './comic.ts';
import { actual, flip, home, turnBy, turnTo, zoomAt } from './view.ts';
import { bring } from './io/import.ts';
import { download, fileName, saveNow, toFile } from './io/store.ts';

export interface Command { id: string; label: string; keys: string[]; group: string; run: () => void; when?: () => boolean }

/** frames already used by a transform that should spread over the picked drawings */
function applyMove(): void {
  const r = range.peek();
  const ids = r ? [...new Set(blocksIn(doc.peek(), { ...r, layers: [layer.peek().id] }).flatMap(({ layer: l, first, last }) => l.track.slice(first, last + 1).flatMap((b) => (b.cel ? [b.cel] : []))))] : [];
  ids.length > 1 ? void settleAcross(ids) : settle();
}

export async function saveCopy(): Promise<void> {
  settle();
  download(await toFile(doc.peek()), `${fileName(doc.peek())}.ink`);
}

const C = (group: string, id: string, label: string, keys: string | string[], run: () => void, when?: () => boolean): Command => ({
  group, id, label, keys: [keys].flat(), run, when,
});

/** time works on films; a comic has pages instead, and a drawing has just the one */
const byKind = (film: () => void, comic?: () => void) => (): void => {
  const k = kind.peek();
  if (k === 'film') film();
  else if (k === 'comic') comic?.();
  else if (comic) say('A drawing is one page. To have more, make it a comic or a film in its settings', 4200);
};

export const COMMANDS: readonly Command[] = [
  C('Draw', 'undo', 'Undo', 'Ctrl+Z', undo, () => canUndo.value),
  C('Draw', 'redo', 'Redo', ['Ctrl+Shift+Z', 'Ctrl+Y'], redo, () => canRedo.value),
  C('Draw', 'smaller', 'Smaller brush', '[', () => nudgeSize(1 / 1.15)),
  C('Draw', 'bigger', 'Bigger brush', ']', () => nudgeSize(1.15)),
  C('Draw', 'palette', 'Quick palette at the pen', 'Q', () => {
    const h = hover.peek();
    palette.value = palette.peek() ? null : h ? { x: h.x, y: h.y } : { x: innerWidth / 2, y: innerHeight / 2 };
  }),
  C('Draw', 'swap', 'Swap to the last colour', 'X', () => {
    const c = recent.peek().find((x) => x !== colour.peek());
    if (c) useColour(c);
  }),
  C('Draw', 'mirror', 'Mirror drawing', 'Shift+M', () => { mirror.value = !mirror.peek(); }),
  C('Draw', 'clear', 'Clear drawing or selection', ['Delete', 'Backspace'], () => (tool.peek() === 'camera' ? dropKeyHere() : clearDrawing())),

  C('Time', 'prev', 'Previous drawing', 'A', () => stepDrawing(-1)),
  C('Time', 'next', 'Next drawing', 'D', () => stepDrawing(1)),
  C('Time', 'back', 'Back a frame', ['ArrowLeft', ','], () => step(-1)),
  C('Time', 'forward', 'Forward a frame', ['ArrowRight', '.'], () => step(1)),
  C('Time', 'new', 'New drawing (in a comic, a new page)', ['W', 'Enter'], byKind(() => addDrawing(), () => newPage())),
  C('Time', 'dup', 'New drawing from this one (in a comic, a copy of the page)', 'Shift+W', byKind(() => addDrawing(true), () => newPage(true))),
  C('Time', 'longer', 'Hold longer', ['=', '+'], byKind(() => changeHold(1))),
  C('Time', 'shorter', 'Hold shorter', '-', byKind(() => changeHold(-1))),
  C('Time', 'ones', 'Put on ones', 'Shift+1', byKind(() => holdAll(1))),
  C('Time', 'twos', 'Put on twos', 'Shift+2', byKind(() => holdAll(2))),
  C('Time', 'threes', 'Put on threes', 'Shift+3', byKind(() => holdAll(3))),
  C('Time', 'remove', 'Remove drawing from the sheet (in a comic, the page)', ['Shift+Delete', 'Shift+Backspace'], byKind(removeDrawings, dropPage)),
  C('Time', 'repeat', 'Repeat (same drawings)', 'Shift+R', byKind(repeat)),
  C('Time', 'reverse', 'Reverse', 'Shift+D', byKind(reverse)),
  C('Time', 'onion', 'Onion skin', 'O', () => { onion.value = { ...onion.peek(), on: !onion.peek().on }; }),

  C('Edit', 'copy', 'Copy selection, or frames', 'Ctrl+C', () => { if (!(hasSelection.peek() && copyPixels())) copyFrames(); }),
  C('Edit', 'cut', 'Cut', 'Ctrl+X', () => { if (!(hasSelection.peek() && copyPixels(true))) copyFrames(true); }),
  C('Edit', 'paste', 'Paste', 'Ctrl+V', () => {
    if (clipKind.peek() === 'pixels' && clipPixels.peek()) pastePixels(clipPixels.peek()!);
    else pasteCopied();
  }),
  C('Edit', 'all', 'Select all', 'Ctrl+A', selectAll),
  C('Edit', 'none', 'Select nothing', 'Ctrl+D', () => { selectNone(); range.value = null; }),
  C('Edit', 'invert', 'Invert selection', 'Ctrl+I', selectInvert),
  C('Edit', 'fliph', 'Flip what you’re moving', 'Shift+H', () => flipFloat(false)),

  C('Layers', 'layerup', 'Layer above', 'ArrowUp', () => stepLayer(1)),
  C('Layers', 'layerdown', 'Layer below', 'ArrowDown', () => stepLayer(-1)),
  C('Layers', 'layernew', 'New layer', 'Shift+N', addLayer),

  C('View', 'fit', 'Put the page back', '0', home),
  C('View', 'actual', 'Actual pixels', 'Ctrl+0', actual),
  C('View', 'in', 'Zoom in', ['Ctrl+=', 'Ctrl++'], () => zoomAt(innerWidth / 2, innerHeight / 2, 1.25)),
  C('View', 'out', 'Zoom out', 'Ctrl+-', () => zoomAt(innerWidth / 2, innerHeight / 2, 0.8)),
  C('View', 'flip', 'Mirror the view to check a drawing', 'M', flip),
  C('View', 'left', 'Turn the page left', 'Alt+[', () => turnBy(-Math.PI / 12)),
  C('View', 'right', 'Turn the page right', 'Alt+]', () => turnBy(Math.PI / 12)),
  C('View', 'straight', 'Straighten the page', 'Alt+0', () => turnTo(0)),
  C('View', 'guides', 'Guides', 'H', () => setPref({ guides: !prefs.peek().guides })),
  C('View', 'through', 'Look through the camera', 'Shift+C', () => { through.value = !through.peek(); }),
  C('View', 'zen', 'Just the paper', '\\', () => { zen.value = !zen.peek(); panel.value = null; }),
  C('View', 'full', 'Full screen', ['Shift+F', 'F11'], () => {
    (document.fullscreenElement ? document.exitFullscreen() : document.documentElement.requestFullscreen({ navigationUI: 'hide' })).catch(() => say("This browser won't go full screen here"));
  }, () => document.fullscreenEnabled),

  C('File', 'save', 'Download a copy', 'Ctrl+S', () => { void saveNow(); void saveCopy(); }),
  C('File', 'export', 'Export', 'Ctrl+E', () => { panel.value = 'export'; }),
  C('File', 'help', 'Keys and settings', ['?', 'F1'], () => { panel.value = panel.peek() === 'settings' ? null : 'settings'; }),
];
export const command = (id: string): Command => COMMANDS.find((c) => c.id === id)!;

/** tool keys work as switches, or as springs: hold one, use it, let go, and you're back */
export const TOOL_KEYS: Record<string, Tool> = { B: 'brush', E: 'eraser', F: 'fill', G: 'shape', S: 'select', V: 'move', T: 'text', C: 'camera', I: 'pick' };

const mac = /Mac|iP(hone|ad)/.test(navigator.platform);
const pretty: Record<string, string> = { ArrowLeft: '←', ArrowRight: '→', ArrowUp: '↑', ArrowDown: '↓', Delete: 'Del', Backspace: '⌫' };
export const keyLabel = (k: string): string =>
  k.split(/\+(?!$)/).map((p) => (mac && p === 'Ctrl' ? '⌘' : (pretty[p] ?? p))).join(mac ? '' : '+');

const table = new Map<string, Command>();
for (const c of COMMANDS) for (const k of c.keys) table.set(k.toLowerCase(), c);

/** bumps whenever the app should ignore the keyboard (text fields do this on their own) */
export const muted = signal(false);

export function listen(): void {
  let spring: { key: string; from: Tool; at: number; used: boolean } | null = null;
  let space = 0, turnAt = 0;
  const typing = (t: EventTarget | null) => t instanceof HTMLElement && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName)) && (t as HTMLInputElement).type !== 'range';
  const mods = (e: KeyboardEvent | PointerEvent) => {
    const h = held.peek();
    const n = { ...h, alt: e.altKey, shift: e.shiftKey, ctrl: e.ctrlKey || e.metaKey };
    if (n.alt !== h.alt || n.shift !== h.shift || n.ctrl !== h.ctrl) held.value = n;
  };

  addEventListener('keydown', (e) => {
    mods(e);
    const el = e.target instanceof HTMLElement ? e.target : null;
    // a slider or button reached with the keyboard keeps the keys that work it
    if (el?.matches('input[type=range]') && /^(Arrow|Home|End|Page)/.test(e.key)) return;
    if (el?.matches('button:focus-visible, a:focus-visible') && (e.key === ' ' || e.key === 'Enter')) return;
    if (typing(e.target) || muted.peek()) {
      if (e.key === 'Escape') (e.target as HTMLElement).blur();
      return;
    }
    if (e.key === 'Alt') e.preventDefault(); // or the browser menu steals focus
    if (e.key === ' ') {
      e.preventDefault();
      if (!e.repeat) {
        space = performance.now();
        held.value = { ...held.peek(), space: true };
      }
      return;
    }
    if (busyHand()) return; // never pull the rug mid-stroke
    const key = e.key.length === 1 ? e.key.toUpperCase() : e.key, ctrl = e.ctrlKey || e.metaKey;

    if (e.key === 'Escape') {
      if (palette.peek()) palette.value = null;
      else if (panel.peek()) panel.value = null;
      else if (playing.peek()) stopAndReturn();
      else if (floating()) { unsettle(); if (tool.peek() === 'move') tool.value = 'brush'; }
      else if (zen.peek()) zen.value = false;
      else if (range.peek()) range.value = null;
      else if (hasSelection.peek()) selectNone();
      else abandon();
      return;
    }
    if (e.key === 'Enter' && floating()) {
      applyMove();
      if (tool.peek() === 'move') tool.value = 'brush';
      return;
    }
    if (!ctrl && !e.shiftKey && !e.altKey) {
      if (key === 'R' && !e.repeat) {
        held.value = { ...held.peek(), turn: true };
        turnAt = performance.now();
        handsOff();
        return;
      }
      const t = TOOL_KEYS[key];
      if (t === 'camera' && kind.peek() !== 'film') return;
      if (t) {
        if (e.repeat) return;
        const from = tool.peek();
        spring = { key, from, at: performance.now(), used: false };
        tool.value = t === from && t === 'eraser' ? 'brush' : t;
        return;
      }
      if (/^[1-9]$/.test(key)) {
        const b = BRUSHES[+key - 1];
        if (b) {
          brushId.value = b.id;
          tool.value = 'brush';
        }
        return;
      }
    }
    // the physical digit, because Shift+1 types "!" (or something else entirely) on most layouts
    const digit = /^Digit(\d)$/.exec(e.code)?.[1], bracket = { BracketLeft: '[', BracketRight: ']' }[e.code];
    const name = digit && (ctrl || e.shiftKey || e.altKey) ? digit : e.altKey && bracket ? bracket : key;
    const full = `${ctrl ? 'ctrl+' : ''}${e.altKey ? 'alt+' : ''}${e.shiftKey && (name.length > 1 || /[A-Z0-9]/.test(name)) ? 'shift+' : ''}${name.toLowerCase()}`;
    const c = table.get(full);
    if (!c) return;
    e.preventDefault();
    if (e.repeat && !['undo', 'redo', 'prev', 'next', 'back', 'forward', 'smaller', 'bigger', 'in', 'out'].includes(c.id)) return;
    if (!c.when || c.when()) c.run();
  });

  addEventListener('keyup', (e) => {
    mods(e);
    const key = e.key.length === 1 ? e.key.toUpperCase() : e.key;
    if (e.key === ' ' && held.peek().space) {
      const tap = performance.now() - space < 260 && !panned;
      held.value = { ...held.peek(), space: false };
      panned = false;
      if (tap && !typing(e.target)) playPause();
    }
    if (key === 'R' && held.peek().turn) {
      held.value = { ...held.peek(), turn: false };
      // a tap, not a turn: square it up again
      if (!turnedByHand && performance.now() - turnAt < 300) turnTo(0);
    }
    if (spring?.key === key) {
      if (spring.used && performance.now() - spring.at > 280) tool.value = spring.from;
      spring = null;
    }
  });
  let panned = false;
  for (const t of ['pointerup', 'pointercancel']) addEventListener(t, () => { gesture.down = false; }, true);
  addEventListener('pointerdown', () => {
    gesture.down = true;
    if (spring) spring.used = true;
    if (held.peek().space) panned = true;
  }, true);
  addEventListener('pointermove', mods, { passive: true });
  addEventListener('blur', () => { held.value = { space: false, alt: false, turn: false, shift: false, ctrl: false }; });

  addEventListener('paste', (e) => {
    if (typing(e.target)) return;
    const f = [...(e.clipboardData?.files ?? [])];
    if (f.length) void bring(f);
  });
}
