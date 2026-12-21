// Drawing in company: what happens to a stroke, or an undo, when someone else has changed the film
// underneath it. These are the cases that used to bring removed drawings back.
import test from 'node:test';
import assert from 'node:assert/strict';
import { editTiles, newDoc, newLayer, setTrack, type Doc, type Tile } from '../src/core/doc.ts';
import { land, type Desk } from '../src/core/land.ts';
import { apply, diff, step } from '../src/core/patch.ts';
import { engine, line, pixel, style } from './helpers.ts';

const ops = engine();
const ink = style('ink', 6);

/** a film with one layer of three drawings, each with a line across it at a different height */
function film(): { d: Doc; layer: string } {
  let d = newDoc({ w: 640, h: 360 });
  const l = d.layers[1];
  d = setTrack(d, l.id, [1, 2, 3].map((i) => ({ id: `b${i}`, cel: `c${i}`, hold: 1 })));
  for (const i of [1, 2, 3]) d = editTiles(d, `c${i}`, line(engine(), ink, 20, i * 100 - 40, 600, i * 100 - 40));
  return { d, layer: l.id };
}
const without = (d: Doc, layer: string, block: string): Doc => {
  const l = d.layers.find((x) => x.id === layer)!, b = l.track.find((x) => x.id === block)!;
  const cels = new Map(d.cels);
  if (b.cel) cels.delete(b.cel);
  return { ...setTrack(d, layer, l.track.filter((x) => x.id !== block)), cels };
};
/** how solid a drawing is at a point */
const alpha = (d: Doc, cel: string, x: number, y: number): number => {
  const e = engine();
  e.load(d.cels.get(cel)?.tiles ?? new Map());
  return pixel(e, x, y)[3];
};
const desk = (d: Doc, layer: string, block: string, cel: string): Desk => ({ layer, block, cel, fresh: false, tiles: d.cels.get(cel)!.tiles });

test('a stroke on a drawing someone removed lands nowhere, and leaves nothing behind for the next one', () => {
  const { d, layer } = film(), e = engine();
  // I'm drawing on the third drawing (line at y 260)...
  e.load(d.cels.get('c3')!.tiles);
  const s = desk(d, layer, 'b3', 'c3');
  const mine = line(e, ink, 300, 20, 300, 340);
  // ...and while I am, someone takes it away
  const now = without(d, layer, 'b3');
  assert.equal(land(now, s, mine, e), null);
  // the next stroke, on the first drawing, must not pick up any of the third one
  e.load(now.cels.get('c1')!.tiles);
  const after = editTiles(now, 'c1', line(e, ink, 500, 20, 500, 340));
  assert.equal(alpha(after, 'c1', 100, 260), 0, 'the removed drawing came back under the new stroke');
  assert.equal(alpha(after, 'c1', 300, 200), 0, 'the stroke made on the removed drawing came back');
  assert.ok(alpha(after, 'c1', 100, 60) > 200 && alpha(after, 'c1', 500, 200) > 200);
  assert.ok(!after.cels.has('c3'));
});

test('a stroke on a drawing someone wiped meanwhile keeps my marks and none of what was wiped', () => {
  const { d, layer } = film(), e = engine();
  e.load(d.cels.get('c2')!.tiles);
  const s = desk(d, layer, 'b2', 'c2'), mine = line(e, ink, 300, 20, 300, 340);
  const wiped = editTiles(d, 'c2', new Map([...d.cels.get('c2')!.tiles.keys()].map((i): [number, Tile | null] => [i, null])));
  const got = land(wiped, s, mine, e)!;
  assert.ok(got && !got.same);
  assert.equal(alpha(got.doc, 'c2', 100, 160), 0);
  assert.ok(alpha(got.doc, 'c2', 300, 100) > 200 && alpha(got.doc, 'c2', 300, 200) > 200);
});

test('two people drawing on one drawing at once both keep their strokes', () => {
  const { d, layer } = film(), me = engine(), them = engine();
  me.load(d.cels.get('c1')!.tiles);
  them.load(d.cels.get('c1')!.tiles);
  const s = desk(d, layer, 'b1', 'c1'), mine = line(me, ink, 100, 20, 100, 340);
  const now = editTiles(d, 'c1', line(them, ink, 400, 20, 400, 340));
  const got = land(now, s, mine, me)!;
  for (const [x, y] of [[100, 200], [400, 200], [250, 60]]) assert.ok(alpha(got.doc, 'c1', x, y) > 200, `lost the mark at ${x},${y}`);
});

test('a stroke on a layer someone deleted lands nowhere', () => {
  const { d, layer } = film(), e = engine();
  e.load(d.cels.get('c1')!.tiles);
  const s = desk(d, layer, 'b1', 'c1'), mine = line(e, ink, 100, 20, 100, 340);
  assert.equal(land({ ...d, layers: d.layers.filter((l) => l.id !== layer) }, s, mine, e), null);
});

test('the first stroke on a blank drawing names its sheet on the timesheet', () => {
  const { d, layer } = film(), e = engine();
  const blank = setTrack(d, layer, [...d.layers[1].track, { id: 'b4', cel: null, hold: 1 }]);
  const got = land(blank, { layer, block: 'b4', cel: 'cb4', fresh: true, tiles: new Map() }, line(e, ink, 10, 10, 100, 100), e)!;
  assert.equal(got.doc.layers[1].track.at(-1)!.cel, 'cb4');
  assert.ok(alpha(got.doc, 'cb4', 55, 55) > 200);
});

test("an edit to a drawing someone removed doesn't bring it back", () => {
  const { d, layer } = film(), e = engine();
  e.load(d.cels.get('c2')!.tiles);
  const mine = diff(d, editTiles(d, 'c2', line(e, ink, 300, 20, 300, 340)), ops);
  const theirs = diff(d, without(d, layer, 'b2'), ops);
  // the server put the removal first
  const after = apply(apply(d, theirs, ops), mine, ops);
  assert.ok(!after.cels.has('c2'));
  assert.deepEqual(after.layers[1].track.map((b) => b.id), ['b1', 'b3']);
});

test("a change to a layer someone deleted doesn't bring it back", () => {
  const { d, layer } = film();
  const mine = diff(d, { ...d, layers: d.layers.map((l) => (l.id === layer ? { ...l, opacity: 0.5 } : l)) }, ops);
  const theirs = diff(d, { ...d, layers: d.layers.filter((l) => l.id !== layer) }, ops);
  assert.ok(!apply(apply(d, theirs, ops), mine, ops).layers.some((l) => l.id === layer));
});

test('undoing my stroke after someone removed that drawing leaves it removed', () => {
  const { d, layer } = film(), e = engine();
  e.load(d.cels.get('c2')!.tiles);
  const drawn = editTiles(d, 'c2', line(e, ink, 300, 20, 300, 340));
  const now = without(drawn, layer, 'b2');
  const undone = apply(now, step(now, drawn, d, ops), ops);
  assert.ok(!undone.cels.has('c2'), 'the removed drawing came back');
  assert.deepEqual(undone.layers[1].track.map((b) => b.id), ['b1', 'b3']);
});

test('undoing a change to my layer after someone deleted it leaves it deleted', () => {
  const { d } = film(), mine = newLayer('Mine');
  const added = { ...d, layers: [...d.layers, mine] };
  const renamed = { ...added, layers: added.layers.map((l) => (l.id === mine.id ? { ...l, name: 'Sky' } : l)) };
  const now = { ...renamed, layers: renamed.layers.filter((l) => l.id !== mine.id) };
  assert.ok(!apply(now, step(now, renamed, added, ops), ops).layers.some((l) => l.id === mine.id));
});

test('undoing my own removal still brings the drawing back', () => {
  const { d, layer } = film();
  const removed = without(d, layer, 'b2');
  const undone = apply(removed, step(removed, removed, d, ops), ops);
  assert.deepEqual(undone.layers[1].track.map((b) => b.id), ['b1', 'b2', 'b3']);
  assert.ok(alpha(undone, 'c2', 100, 160) > 200);
});

test('undoing my stroke while someone else drew on the same drawing keeps theirs', () => {
  const { d } = film(), me = engine(), them = engine();
  me.load(d.cels.get('c1')!.tiles);
  them.load(d.cels.get('c1')!.tiles);
  const drawn = editTiles(d, 'c1', line(me, ink, 100, 20, 100, 340));
  const now = apply(drawn, diff(d, editTiles(d, 'c1', line(them, ink, 400, 20, 400, 340)), ops), ops);
  const undone = apply(now, step(now, drawn, d, ops), ops);
  assert.equal(alpha(undone, 'c1', 100, 200), 0);
  assert.ok(alpha(undone, 'c1', 400, 200) > 200 && alpha(undone, 'c1', 250, 60) > 200);
});
