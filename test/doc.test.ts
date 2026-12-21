import test from 'node:test';
import assert from 'node:assert/strict';
import { blockAt, copyRange, deleteRange, docLength, editTiles, insertAfter, mapRange, newDoc, newLayer, pasteFrames, setTrack, uid, type Doc } from '../src/core/doc.ts';
import { apply, diff, isEmpty, step } from '../src/core/patch.ts';
import { pack, unpack } from '../src/core/pack.ts';
import { engine, line, picture, pixel, style } from './helpers.ts';

const emptyDoc = (id: string): Doc => ({ ...newDoc(), id, name: '', w: 1, h: 1, layers: [] });

const ops = engine();
const plain = (d: Doc) => JSON.stringify({ ...d, cels: [...d.cels].sort().map(([k, c]) => [k, [...c.tiles].sort((a, b) => a[0] - b[0]).map(([i, t]) => [i, [...t]])]) });
const same = (a: Doc, b: Doc) => assert.equal(plain(a), plain(b));

function film(): Doc {
  let d = newDoc({ w: 640, h: 360 });
  const l = d.layers[1];
  const e = engine();
  const blocks = ['a', 'b', 'c'].map((cel, i) => {
    e.load(new Map());
    d = editTiles(d, cel, line(e, style('ink', 12), 40, 60 + i * 80, 500, 80 + i * 60));
    return { id: uid(), cel, hold: i + 1 };
  });
  return setTrack(d, l.id, blocks);
}

test('holds: frames map to drawings, and the last one holds forever', () => {
  const l = film().layers[1];
  assert.deepEqual([0, 1, 2, 3, 5, 99].map((f) => blockAt(l, f).block!.cel), ['a', 'b', 'b', 'c', 'c', 'c']);
  assert.equal(docLength(film()), 6);
});

test('cut, copy, paste and reverse frames', () => {
  let d = film();
  const id = d.layers[1].id;
  const clip = copyRange(d, { layers: [id], from: 1, to: 2 });
  assert.equal(clip.rows[0].blocks.length, 1);
  const [p, len] = pasteFrames(d, clip, id, 5);
  assert.equal(len, 2);
  assert.equal(docLength(p), 8);
  const pasted = p.layers[1].track[3];
  assert.notEqual(pasted.cel, 'b');
  assert.equal(p.cels.get(pasted.cel!)!.tiles.get(40), d.cels.get('b')!.tiles.get(40), 'shares storage');
  d = mapRange(d, { layers: [id], from: 0, to: 5 }, (b) => [...b].reverse());
  assert.deepEqual(d.layers[1].track.map((b) => b.cel), ['c', 'b', 'a']);
  d = deleteRange(d, { layers: [id], from: 0, to: 2 });
  assert.deepEqual([...d.cels.keys()].sort(), ['a', 'b']);
});

test('diff + apply reproduces any edit, including a full snapshot and back', () => {
  const a = film();
  let b = insertAfter(a, a.layers[1].id, 0, [{ id: uid(), cel: null, hold: 4 }]);
  b = { ...b, name: 'new', layers: [b.layers[1], newLayer('Top', { opacity: 0.5 }), b.layers[0]], fps: 24 };
  b = deleteRange(b, { layers: [b.layers[0].id], from: 0, to: 0 });
  b = { ...b, audio: [{ id: 'x', name: 'song', asset: 'y', start: 0, trim: 0, dur: 3, gain: 1, muted: false }] };
  for (const [from, to] of [[a, b], [b, a], [emptyDoc(a.id), a], [emptyDoc(a.id), b]]) {
    const wire = unpack<ReturnType<typeof diff>>(pack(diff(from, to, ops)));
    same(apply(from, wire, ops), to);
  }
  assert.ok(isEmpty(diff(a, a, ops)));
});

test('random list shuffles always converge', () => {
  let s = 7;
  const r = (n: number) => (s = (Math.imul(s, 48271) >>> 0) % 2147483647) % n;
  const base = film();
  const id = base.layers[1].id;
  let cur = base;
  for (let i = 0; i < 300; i++) {
    const t = [...cur.layers[1].track];
    for (let k = r(4); k >= 0; k--) {
      const op = r(4), at = r(t.length + 1);
      if (op === 0) t.splice(at, 0, { id: uid(), cel: null, hold: 1 + r(3) });
      else if (op === 1 && t.length > 1) t.splice(r(t.length), 1);
      else if (op === 2) t.splice(at, 0, ...t.splice(r(t.length), 1 + r(2)));
      else if (t.length) { const j = r(t.length); t[j] = { ...t[j], hold: 1 + r(5) }; }
    }
    const next = setTrack(cur, id, t);
    same(apply(cur, diff(cur, next, ops), ops), next);
    cur = next;
  }
});

test('two people drawing in the same tile at once both keep their strokes', () => {
  const d = editTiles(newDoc({ w: 640, h: 360 }), 'c', new Map());
  const draw = (x: number) => {
    const e = engine();
    e.load(d.cels.get('c')!.tiles);
    return editTiles(d, 'c', line(e, style('ink', 4), x, 10, x, 50));
  };
  const mine = diff(d, draw(10), ops), theirs = diff(d, draw(40), ops);
  const here = apply(apply(d, mine, ops), theirs, ops);
  const e = engine();
  e.load(here.cels.get('c')!.tiles);
  assert.equal(pixel(e, 10, 30)[3], 255);
  assert.equal(pixel(e, 40, 30)[3], 255);
});

test('undoing your own stroke keeps what others drew since', () => {
  const d0 = editTiles(newDoc({ w: 640, h: 360 }), 'c', new Map());
  const e = engine();
  const d1 = editTiles(d0, 'c', line(e, style('ink', 4), 10, 10, 10, 50));
  const d2 = editTiles(d1, 'c', line(e, style('ink', 4), 40, 10, 40, 50));
  const undone = apply(d2, diff(d1, d0, ops), ops);
  e.load(undone.cels.get('c')!.tiles);
  assert.equal(pixel(e, 10, 30)[3], 0);
  assert.equal(pixel(e, 40, 30)[3], 255);
  assert.ok(picture(e).some((v) => v > 0));
});

test('undoing a step that made a sheet or a page leaves what others have put there', () => {
  const start = newDoc({ w: 640, h: 360 }), l = start.layers[1], block = l.track[0].id, e = engine();
  const on = (d: Doc, cel: string, x: number) => {
    e.load(d.cels.get(cel)?.tiles ?? new Map());
    return editTiles(d, cel, line(e, style('ink', 4), x, 10, x, 50));
  };
  // I start the drawing, someone adds to it, I undo
  const mine = on(setTrack(start, l.id, [{ id: block, cel: 'c', hold: 1 }]), 'c', 10), both = on(mine, 'c', 40);
  const undone = apply(both, step(both, mine, start, ops), ops);
  assert.equal(undone.layers[1].track[0].cel, 'c');
  e.load(undone.cels.get('c')!.tiles);
  assert.equal(pixel(e, 10, 30)[3], 0);
  assert.equal(pixel(e, 40, 30)[3], 255);
  // nobody touched it: it goes away completely
  same(apply(mine, step(mine, mine, start, ops), ops), start);
  // I add a page, someone draws on it, I undo
  const page = insertAfter(mine, l.id, 0, [{ id: 'n', cel: null, hold: 1 }]);
  const drawn = on(setTrack(page, l.id, page.layers[1].track.map((b) => (b.id === 'n' ? { ...b, cel: 'their' } : b))), 'their', 20);
  assert.equal(apply(drawn, step(drawn, page, mine, ops), ops).layers[1].track[1]?.cel, 'their');
});
