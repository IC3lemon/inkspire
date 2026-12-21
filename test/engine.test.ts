import test from 'node:test';
import assert from 'node:assert/strict';
import { BLEND, SELECT, FROM_REF } from '../src/paint/engine.ts';
import { BRUSHES } from '../src/paint/brushes.ts';
import { engine, line, picture, pixel, style } from './helpers.ts';

test('tiles survive an encode/decode round trip for every brush', () => {
  for (const b of BRUSHES) {
    const a = engine(), c = engine();
    line(a, style('ink', 30, { rgb: [220, 60, 40] }), 20, 60, 600, 300);
    line(a, style(b.id, b.size), 30, 180, 600, 170);
    c.load(a.loaded);
    assert.deepEqual(picture(c), picture(a), b.id);
  }
});

test('random and solid tiles survive too', () => {
  const e = engine(128, 64);
  const ref = e.u8.subarray(e.refPtr, e.refPtr + 128 * 64 * 4);
  let s = 1;
  for (let i = 0; i < ref.length; i += 4) {
    s = (Math.imul(s, 1103515245) + 12345) >>> 0;
    const a = (s >>> 8) & 255;
    ref[i + 3] = a;
    for (let k = 0; k < 3; k++) ref[i + k] = ((s >>> (k * 5)) & 255) * a / 255;
  }
  const want = ref.slice();
  e.load(new Map([[0, e.packTile(FROM_REF, 0)!], [1, e.packTile(FROM_REF, 1)!]]));
  assert.deepEqual(picture(e), want);
  for (let i = 0; i < ref.length; i += 4) ref.set([10, 20, 30, 200], i);
  const t = e.packTile(FROM_REF, 0)!;
  assert.equal(t.length, 5);
  assert.deepEqual([...e.inflate(t).subarray(0, 8)], [10, 20, 30, 200, 10, 20, 30, 200]);
});

test('the same stroke gives the same pixels on two machines', () => {
  const a = engine(), b = engine();
  for (const id of ['pencil', 'paint', 'wash', 'spatter']) {
    line(a, style(id, 40), 40, 40, 560, 300);
    line(b, style(id, 40), 40, 40, 560, 300);
  }
  assert.deepEqual(picture(a), picture(b));
});

test('cancelling a stroke leaves no trace', () => {
  const e = engine();
  line(e, style('ink', 20), 40, 40, 560, 300);
  const before = picture(e);
  for (const id of ['charcoal', 'paint', 'smudge']) {
    e.begin(style(id, 60));
    for (let i = 0; i < 20; i++) e.point(100 + i * 20, 180, 0.8, 0, 0);
    e.resolve(() => {});
    e.revert();
    e.resolve(() => {});
  }
  assert.deepEqual(picture(e), before);
});

test('colour never exceeds alpha (premultiplied stays valid)', () => {
  const e = engine();
  for (const b of BRUSHES) line(e, style(b.id, b.size, { rgb: [250, 200, 40] }), 30, 30, 600, 320);
  line(e, style('knead', 80, { blend: BLEND.erase }), 30, 320, 600, 30);
  const p = picture(e);
  for (let i = 0; i < p.length; i += 4) if (Math.max(p[i], p[i + 1], p[i + 2]) > p[i + 3]) assert.fail(`pixel ${i / 4}: ${p.slice(i, i + 4)}`);
});

test('erasing, alpha lock and paint-behind do what they say', () => {
  const e = engine();
  line(e, style('ink', 40, { rgb: [200, 0, 0] }), 60, 100, 560, 100);
  const red = pixel(e, 300, 100);
  line(e, style('ink', 80, { rgb: [0, 0, 200], blend: BLEND.behind }), 300, 40, 300, 160);
  assert.deepEqual(pixel(e, 300, 100), red);
  assert.deepEqual(pixel(e, 300, 70), [0, 0, 200, 255]);
  line(e, style('ink', 200, { rgb: [0, 200, 0], blend: BLEND.lock }), 60, 100, 560, 100);
  assert.deepEqual(pixel(e, 300, 100), [0, 200, 0, 255]);
  assert.deepEqual(pixel(e, 100, 60), [0, 0, 0, 0]);
  line(e, style('ink', 300, { blend: BLEND.erase }), 0, 100, 640, 100);
  assert.deepEqual(pixel(e, 300, 100), [0, 0, 0, 0]);
});

test('bucket fill stays inside, sneaks under the line, and can close gaps', () => {
  const e = engine();
  const box = (gap: number) => {
    line(e, style('liner', 6), 100, 60, 500, 60);
    line(e, style('liner', 6), 500, 60, 500, 300);
    line(e, style('liner', 6), 500, 300, 100, 300);
    line(e, style('liner', 6), 100, 300, 100, 60 + gap);
  };
  box(14);
  e.x.copyBaseToRef();
  e.x.flood(300, 180, 40, 0, 0);
  assert.equal(e.u8[scratchAt(e, 20, 20)], 1, 'leaks without gap closing');
  e.x.flood(300, 180, 40, 20, 2);
  assert.equal(e.u8[scratchAt(e, 20, 20)], 0, 'sealed with gap closing');
  assert.equal(e.u8[scratchAt(e, 110, 180)], 1, 'reaches the wall');
  e.x.setDirect(1);
  e.x.floodPaint(250, 200, 0, 1, 1, 0, 0);
  e.resolve(() => {});
  e.commit();
  assert.deepEqual(pixel(e, 300, 180), [250, 200, 0, 255]);
  assert.deepEqual(pixel(e, 300, 60).slice(0, 3), [20, 22, 30]);
});

// the region plane is the engine's scratch buffer, which follows the reference picture
const scratchAt = (e: ReturnType<typeof engine>, x: number, y: number) =>
  ((e.refPtr + e.stride * e.ty * 64 * 4 + 15) & ~15) + y * e.stride + x;

test('lasso fill covers exactly the polygon area', () => {
  const e = engine();
  e.lassoFill([100, 100, 300.5, 100, 300.5, 200, 100, 200], [0, 0, 0], 1, BLEND.normal, false);
  e.resolve(() => {});
  e.commit();
  assert.deepEqual(pixel(e, 200, 150), [0, 0, 0, 255]);
  assert.equal(pixel(e, 300, 150)[3], 128);
  assert.equal(pixel(e, 301, 150)[3], 0);
  assert.equal(pixel(e, 99, 150)[3], 0);
});

test('selection limits brushes; lift + place puts pixels back exactly', () => {
  const e = engine();
  e.lassoSelect([0, 0, 320, 0, 320, 360, 0, 360], SELECT.replace);
  line(e, style('ink', 40, { useSel: true }), 60, 180, 600, 180);
  assert.equal(pixel(e, 200, 180)[3], 255);
  assert.equal(pixel(e, 400, 180)[3], 0);
  const before = picture(e), b = e.bounds(false)!;
  e.lift(b, false, true);
  assert.equal(pixel(e, 200, 180)[3], 0);
  e.place(b.w, b.h, [1, 0, -b.x, 0, 1, -b.y, 0, 0, 1], [0, 0, 639, 359], false);
  assert.deepEqual(picture(e), before);
  e.commit();
});
