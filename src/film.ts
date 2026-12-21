// The timesheet: moving through time, timing drawings, playing back.
import {
  blockAt, blocksIn, blockStart, copyCel, copyRange, deleteRange, duplicateLayer, insertAfter, layerById, mapRange, newLayer,
  pasteFrames, patchLayer, prune, setHold, setTrack, trackLength, uid, type Block, type Layer, type Range,
} from './core/doc.ts';
import { dropKey, editKey, frameAt, keyAt, keyed, keysOf, retime, whole, type Ease } from './core/camera.ts';
import { scrub, startClock, stopAudio } from './audio/audio.ts';
import { clipFrames, clipKind, commit, doc, frame, layer, layerId, length, playing, prefs, range, say } from './state.ts';
import { readAhead, repaint, settle, tickers, turnPage } from './studio.ts';

export function goto(f: number, sound = false): void {
  f = Math.max(0, Math.round(f));
  if (f === frame.peek()) return;
  frame.value = f;
  if (sound) scrub(f / doc.peek().fps, 1 / doc.peek().fps);
}
export function step(n: number): void {
  playing.value = false;
  const len = length.peek();
  goto((frame.peek() + n + len) % len, true);
}
/** previous / next drawing on this layer, skipping holds */
export function stepDrawing(n: -1 | 1): void {
  playing.value = false;
  const l = layer.peek(), { i, start } = blockAt(l, frame.peek());
  if (n < 0 && frame.peek() > start) return goto(start, true);
  const to = i + n;
  if (to < 0 || to >= l.track.length) return;
  turnPage(n < 0);
  goto(blockStart(l, to), true);
}

/** the picked frames, or just the drawing under the playhead */
export function target(): Range {
  const r = range.peek();
  if (r) return r;
  const l = layer.peek(), { block, start } = blockAt(l, frame.peek());
  return { layers: [l.id], from: start, to: start + (block?.hold ?? 1) - 1 };
}

const like = (hold: number): number => (hold <= 4 ? hold : 1);

/** turn to a fresh page. `copy` starts it from the current drawing. */
export function addDrawing(copy = false): void {
  settle();
  let d = doc.peek();
  const l = layer.peek();
  if (l.locked) return say(`${l.name} is locked`);
  const { i, block, start } = blockAt(l, frame.peek()), f = frame.peek(), end = trackLength(l);
  let cel: string | null = null;
  if (copy) [d, cel] = copyCel(d, block?.cel ?? null);
  const fresh: Block = { id: uid(), cel, hold: like(block?.hold ?? 1) };
  turnPage(true); // a clean sheet comes down over this one
  if (block && f >= end) {
    // out past the last drawing, which has been holding: it stops here and the new one starts
    d = setTrack(d, l.id, [...l.track.slice(0, i), { ...block, hold: f - start }, fresh]);
    commit(d);
    frame.value = f;
  } else {
    d = insertAfter(d, l.id, f, [fresh]);
    commit(d);
    frame.value = start + (block?.hold ?? 0);
  }
  range.value = null;
}

export function removeDrawings(): void {
  settle();
  const r = target(), d = doc.peek();
  commit(deleteRange(d, r));
  range.value = null;
  goto(Math.min(r.from, length.peek() - 1));
}

/** empties the timesheet cells but keeps the timing */
export function blankDrawings(): void {
  settle();
  commit(prune(mapRange(doc.peek(), target(), (bs) => bs.map((b) => ({ ...b, cel: null })))));
}

export function changeHold(by: number): void {
  const r = target();
  commit(mapRange(doc.peek(), r, (bs) => bs.map((b) => ({ ...b, hold: Math.max(1, b.hold + by) }))), 'hold');
  if (range.peek()) reselect(r);
}
export function holdAll(n: number): void {
  const r = target();
  commit(mapRange(doc.peek(), r, (bs) => bs.map((b) => ({ ...b, hold: n }))));
  if (range.peek()) reselect(r);
}
/** after retiming, keep the same drawings picked */
function reselect(was: Range): void {
  const ids = was.layers.filter((id) => layerById(doc.peek(), id));
  const n = Math.max(...ids.map((id) => trackLength(layerById(doc.peek(), id)!)), 1);
  range.value = { layers: ids, from: was.from, to: Math.min(was.to, n - 1) };
}
export function setBlockHold(layerId: string, blockId: string, hold: number, key = 'hold' + blockId): void {
  commit(setHold(doc.peek(), layerId, blockId, hold), key);
}
export function reverse(): void {
  settle();
  commit(mapRange(doc.peek(), target(), (bs) => [...bs].reverse()));
}
/** play it again: the repeat uses the same drawings, so fixing one fixes every pass */
export function repeat(): void {
  settle();
  const r = target(), w = r.to - r.from + 1;
  commit(mapRange(doc.peek(), r, (bs) => [...bs, ...bs.map((b) => ({ ...b, id: uid() }))]));
  if (range.peek()) range.value = { ...r, to: r.to + w };
}

export function copyFrames(cut = false): void {
  settle();
  const r = target();
  clipFrames.value = copyRange(doc.peek(), r);
  clipKind.value = 'frames';
  const n = clipFrames.peek()!.rows.reduce((m, x) => m + x.blocks.length, 0);
  if (cut) removeDrawings();
  say(`${cut ? 'Cut' : 'Copied'} ${n === 1 ? '1 drawing' : `${n} drawings`}`, 1400);
}
export function pasteCopied(): void {
  const c = clipFrames.peek();
  if (!c) return;
  settle();
  const l = layer.peek(), { block, start } = blockAt(l, frame.peek());
  const at = Math.min(trackLength(l), start + (block?.hold ?? 0));
  const [d, n] = pasteFrames(doc.peek(), c, l.id, frame.peek());
  commit(d);
  goto(at);
  if (n > 1) {
    const i = d.layers.findIndex((x) => x.id === l.id);
    range.value = { layers: d.layers.slice(i, i + c.rows.length).map((x) => x.id), from: at, to: at + n - 1 };
  }
}

/** drag-and-drop on the sheet: lift blocks out, drop them before the block at `to` */
export function moveBlocks(r: Range, to: number): void {
  settle();
  let d = doc.peek();
  const hit = blocksIn(d, r);
  if (!hit.length) return;
  let landed = 0;
  for (const { layer: l, first, last } of hit) {
    const moving = l.track.slice(first, last + 1), rest = [...l.track.slice(0, first), ...l.track.slice(last + 1)];
    let s = 0, i = 0;
    while (i < rest.length && s + rest[i].hold / 2 < to) s += rest[i++].hold;
    d = setTrack(d, l.id, [...rest.slice(0, i), ...moving, ...rest.slice(i)]);
    landed = s;
  }
  commit(d);
  const w = r.to - r.from;
  range.value = { ...r, from: landed, to: landed + w };
  goto(landed);
}

// ── layers

export function addLayer(): void {
  settle();
  const d = doc.peek(), i = d.layers.findIndex((l) => l.id === layerId.peek());
  const l = newLayer(`Layer ${d.layers.length + 1}`);
  commit({ ...d, layers: [...d.layers.slice(0, i + 1), l, ...d.layers.slice(i + 1)] });
  layerId.value = l.id;
}
export function copyLayer(id: string): void {
  settle();
  const [d, nid] = duplicateLayer(doc.peek(), id);
  commit(d);
  layerId.value = nid;
}
export function removeLayer(id: string): void {
  settle();
  const d = doc.peek();
  if (d.layers.length < 2) return say('A film needs at least one layer');
  const i = d.layers.findIndex((l) => l.id === id);
  commit(prune({ ...d, layers: d.layers.filter((l) => l.id !== id) }));
  if (layerId.peek() === id || !layerById(doc.peek(), layerId.peek())) layerId.value = doc.peek().layers[Math.max(0, i - 1)].id;
}
export function reorderLayer(id: string, to: number): void {
  const d = doc.peek(), l = layerById(d, id)!;
  const rest = d.layers.filter((x) => x.id !== id);
  commit({ ...d, layers: [...rest.slice(0, to), l, ...rest.slice(to)] });
}
export const editLayer = (id: string, p: Partial<Layer>, key?: string): void => commit(patchLayer(doc.peek(), id, p), key && key + id);
export function stepLayer(n: -1 | 1): void {
  const ls = doc.peek().layers, i = ls.findIndex((l) => l.id === layerId.peek()) + n;
  if (ls[i]) layerId.value = ls[i].id;
}

// ── playback

let clock: (() => number | null) | null = null;
let span: [number, number] = [0, 0];
let cameFrom = 0;

function tick(): void {
  const d = doc.peek(), t = clock!();
  if (t === null) {
    playing.value = false;
    return;
  }
  frame.value = Math.max(span[0], Math.min(span[1], Math.floor(t * d.fps + 1e-3)));
  const n = span[1] - span[0] + 1, here = frame.peek() - span[0];
  readAhead(Array.from({ length: Math.min(8, n - 1) }, (_, k) => span[0] + ((here + k + 1) % n)));
}

playing.subscribe((on) => {
  if (on) {
    settle();
    const r = range.peek(), n = length.peek();
    span = r && r.to > r.from ? [r.from, Math.min(r.to, n - 1)] : [0, n - 1];
    cameFrom = frame.peek();
    const at = cameFrom < span[0] || cameFrom >= span[1] ? span[0] : cameFrom;
    const fps = doc.peek().fps;
    clock = startClock(doc.peek(), at / fps, [span[0] / fps, (span[1] + 1) / fps], () => prefs.peek().loop);
    frame.value = at;
    tickers.add(tick);
    repaint();
  } else if (clock) {
    clock = null;
    tickers.delete(tick);
    stopAudio();
  }
});
export function playPause(): void { playing.value = !playing.peek(); }
/** stop and go back to the drawing you were on */
export function stopAndReturn(): void {
  if (!playing.peek()) return;
  playing.value = false;
  goto(cameFrom);
}

// ── the camera's keys

/** keeps the camera where it is on this frame */
export function keyHere(): void {
  const d = doc.peek(), f = frame.peek();
  if (!keyAt(d, f)) commit(frameAt(d, f, keyed(d, f), uid));
}
export function dropKeyHere(): void {
  const d = doc.peek(), f = frame.peek();
  if (keyAt(d, f)) commit(dropKey(d, f));
}
/** the whole page, on this frame */
export const wholeHere = (): void => commit(frameAt(doc.peek(), frame.peek(), whole(doc.peek()), uid));
export const easeHere = (ease: Ease): void => commit(editKey(doc.peek(), frame.peek(), { ease }), 'ease');
export const shakeHere = (shake: number): void => commit(editKey(doc.peek(), frame.peek(), { shake }), 'shake');
export function noCamera(): void {
  if (keysOf(doc.peek()).length) commit({ ...doc.peek(), camera: [] });
  say('The camera is back to the whole page');
}
/** slides a key along the timesheet */
export const retimeKey = (id: string, f: number): void => commit(retime(doc.peek(), id, f), 'retime');
