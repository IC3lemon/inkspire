// Comics: panel layouts, and pages that each keep their own drawings.
import test from 'node:test';
import assert from 'node:assert/strict';
import { addPage, asKind, docLength, kindOf, movePage, newDoc, ownPage, pageTracks, panelLayer, removePage, setCel, setTrack, topLayer, wordsLayer, type Doc } from '../src/core/doc.ts';
import { cells, LAYOUTS, layoutById, place, startingLayout } from '../src/core/panels.ts';
import { apply, diff } from '../src/core/patch.ts';
import { engine } from './helpers.ts';

const ops = engine();
const tracks = (d: Doc) => Object.fromEntries(d.layers.map((l) => [l.name, l.track.map((b) => b.cel)]));

test('every layout cuts the whole page into panels that don\'t overlap', () => {
  for (const l of LAYOUTS) {
    const cs = cells(l), area = cs.reduce((s, c) => s + c.w * c.h, 0);
    assert.ok(Math.abs(area - 1) < 1e-9, `${l.id} covers the page`);
    for (const a of cs) for (const b of cs) {
      if (a === b) continue;
      const w = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x), h = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y);
      assert.ok(w <= 1e-9 || h <= 1e-9, `${l.id}: two panels overlap`);
    }
  }
  assert.equal(cells(layoutById('grid6')!).length, 6);
  assert.equal(cells(layoutById('classic')!).length, 4);
  // a layout of columns: the tall one is on the left, the full height of the page
  const tall = cells(layoutById('tall')!).find((c) => c.h === 1)!;
  assert.equal(tall.x, 0);
});

test('panels sit inside the margin with a gutter wherever two meet', () => {
  const [a, b] = place(layoutById('side')!, 1000, 600, { gutter: 20, margin: 40 });
  assert.deepEqual([a.x, a.y, a.y + a.h], [40, 40, 560], 'the margin all round');
  assert.equal(b.x - (a.x + a.w), 20, 'one gutter between');
  assert.equal(b.x + b.w, 960);
  // no gutter at all: panels touch
  const [c, d] = place(layoutById('side')!, 1000, 600, { gutter: 0, margin: 0 });
  assert.equal(c.x + c.w, d.x);
  // a strip of paper gets a row of panels, a tall page gets rows
  assert.equal(startingLayout(2400, 800), 'strip3');
  assert.equal(startingLayout(1500, 2250), 'classic');
});

test('a comic has panels and words layers, and starts on a layer you can draw on', () => {
  const d = newDoc({ kind: 'comic', w: 1500, h: 2250 });
  assert.equal(kindOf(d), 'comic');
  assert.deepEqual(d.layers.map((l) => l.name), ['Colour', 'Line', 'Panels', 'Words']);
  assert.ok(panelLayer(d)!.locked, 'the panels are locked');
  assert.equal(wordsLayer(d)!.role, 'words');
  assert.equal(topLayer(d).name, 'Line');
  assert.equal(kindOf(newDoc()), 'film', 'films are films');
  // and turning a film into a comic keeps everything, adding the two layers
  const film = newDoc({ w: 640, h: 360 }), comic = asKind(film, 'comic');
  assert.deepEqual(comic.layers.slice(0, 2), film.layers);
  assert.equal(asKind(comic, 'comic').layers.length, 4, 'not twice');
});

test('each page gets its own drawing on every layer, and held drawings don\'t run on', () => {
  let d = newDoc({ kind: 'comic', w: 640, h: 360 });
  const line = d.layers[1];
  // a film-style track: one drawing held for three, and a layer one drawing long
  d = setTrack(d, line.id, [{ id: 'a', cel: 'x', hold: 3 }]);
  d = setCel(d, { id: 'x', tiles: new Map() });
  const p = pageTracks(d);
  assert.equal(docLength(p), 3);
  for (const l of p.layers) assert.deepEqual(l.track.map((b) => b.hold), [1, 1, 1], l.name);
  assert.deepEqual(tracks(p).Line, ['x', 'x', 'x'], 'a held drawing is on each page it was held over');
  assert.deepEqual(tracks(p).Colour, [null, null, null], 'past a layer\'s end, blank pages');
  // drawing on page 2 gives it a drawing of its own, so pages 1 and 3 don't change with it
  const own = ownPage(p, line.id, 1), t = tracks(own).Line;
  assert.equal(t[0], 'x');
  assert.equal(t[2], 'x');
  assert.notEqual(t[1], 'x');
  assert.ok(own.cels.has(t[1]!));
});

test('pages are added after this one with the panels carried, copied, moved and taken out', () => {
  let d = newDoc({ kind: 'comic', w: 640, h: 360 });
  const panels = panelLayer(d)!, line = d.layers[1];
  d = setCel(setCel(d, { id: 'P', tiles: new Map() }), { id: 'L', tiles: new Map() });
  d = setTrack(setTrack(d, panels.id, [{ id: 'p0', cel: 'P', hold: 1 }]), line.id, [{ id: 'l0', cel: 'L', hold: 1 }]);
  const two = addPage(d, 0, false);
  assert.equal(docLength(two), 2);
  assert.deepEqual(tracks(two).Panels, ['P', 'P'], 'the panels come along');
  assert.deepEqual(tracks(two).Line, ['L', null], 'the drawing doesn\'t');
  const copy = addPage(two, 0, true);
  assert.equal(docLength(copy), 3);
  const c = tracks(copy).Line;
  assert.ok(c[1] && c[1] !== 'L' && copy.cels.get(c[1])!.tiles === copy.cels.get('L')!.tiles, 'a copy is a new drawing with the same picture');
  const moved = movePage(copy, 0, 2);
  assert.deepEqual(tracks(moved).Line, [c[1], null, 'L']);
  const out = removePage(moved, 2);
  assert.equal(docLength(out), 2);
  assert.ok(!out.cels.has('L'), 'a drawing on no page is let go');
  const one = removePage(out, 0);
  assert.equal(docLength(one), 1);
  assert.equal(removePage(one, 0), one, 'the last page stays');
});

test('the kind and the panel style travel to the others in a room', () => {
  const a = newDoc({ w: 640, h: 360 }), b = asKind(a, 'comic');
  const styled = { ...b, panels: { ...b.panels!, gutter: 40, layouts: { P: 'grid4' } } };
  const there = apply(a, diff(a, styled, ops), ops);
  assert.equal(there.kind, 'comic');
  assert.equal(there.panels!.gutter, 40);
  assert.deepEqual(there.panels!.layouts, { P: 'grid4' });
  assert.deepEqual(there.layers.map((l) => [l.name, l.role ?? '', l.locked]), styled.layers.map((l) => [l.name, l.role ?? '', l.locked]));
});
