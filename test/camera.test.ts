import test from 'node:test';
import assert from 'node:assert/strict';
import { cornersOf, curve, dropKey, frameAt, keyed, keysOf, refit, retime, shotAt, toFrame, toPageFrom, whole } from '../src/core/camera.ts';
import { newDoc, uid } from '../src/core/doc.ts';
import { apply, diff } from '../src/core/patch.ts';
import { pack, unpack } from '../src/core/pack.ts';
import { engine } from './helpers.ts';

const near = (a: number, b: number, e = 1e-6) => assert.ok(Math.abs(a - b) < e, `${a} ≈ ${b}`);

test('no keys: the camera sees the whole page, and a film from before cameras reads the same', () => {
  const d = newDoc({ w: 640, h: 360 });
  assert.deepEqual(keyed(d, 5), whole(d));
  assert.deepEqual(keysOf({ ...d, camera: undefined }), []);
});

test('keys: held before the first and after the last, eased between', () => {
  let d = newDoc({ w: 640, h: 360 });
  d = frameAt(d, 4, { x: 100, y: 100, s: 0.5, r: 0 }, uid);
  d = frameAt(d, 12, { x: 300, y: 200, s: 0.25, r: 1 }, uid);
  assert.equal(keyed(d, 0).x, 100);
  assert.equal(keyed(d, 40).x, 300);
  const mid = keyed(d, 8);
  near(mid.x, 200); near(mid.y, 150);
  near(mid.s, Math.sqrt(0.5 * 0.25)); // closer by the same factor each frame
  near(mid.r, 0.5);
  // smooth starts slower than steady and ends the same
  assert.ok(curve('smooth', 0.2) < curve('steady', 0.2));
  near(curve('smooth', 1), 1); near(curve('snap', 1), 1);
  assert.ok(curve('snap', 0.2) > curve('steady', 0.2));
  assert.equal(curve('cut', 0.99), 0);
  // moving a key on top of another is refused; moving it elsewhere keeps them in order
  assert.equal(retime(d, keysOf(d)[0].id, 12), d);
  const r = retime(d, keysOf(d)[1].id, 2);
  assert.deepEqual(keysOf(r).map((k) => k.f), [2, 4]);
  assert.deepEqual(keysOf(dropKey(d, 4)).map((k) => k.f), [12]);
});

test('the frame maps to the page and back', () => {
  const d = newDoc({ w: 640, h: 360 }), o = { x: 250, y: 140, s: 0.4, r: 0.7 };
  for (const [x, y] of [[0, 0], [640, 0], [320, 180], [17, 333]]) {
    const [px, py] = toPageFrom(o, d, x, y), [fx, fy] = toFrame(o, d, px, py);
    near(fx, x, 1e-9); near(fy, y, 1e-9);
  }
  const [a, b, c] = cornersOf(o, d);
  near(Math.hypot(b[0] - a[0], b[1] - a[1]), 640 * 0.4);
  near(Math.hypot(c[0] - b[0], c[1] - b[1]), 360 * 0.4);
});

test('shake is the same every time the film plays, and only on keys that ask for it', () => {
  let d = frameAt(newDoc(), 0, { x: 960, y: 540, s: 0.5, r: 0 }, uid);
  assert.deepEqual(shotAt(d, 3), keyed(d, 3));
  d = { ...d, camera: keysOf(d).map((k) => ({ ...k, shake: 0.8 })) };
  assert.deepEqual(shotAt(d, 3), shotAt(d, 3));
  assert.notDeepEqual(shotAt(d, 3), shotAt(d, 4));
  assert.ok(Math.abs(shotAt(d, 3).x - 960) < 960 * 0.05);
});

test('camera keys travel to collaborators and through saved files', () => {
  const ops = engine(), a = newDoc({ w: 640, h: 360 });
  const b = frameAt(a, 6, { x: 200, y: 100, s: 0.5, r: 0.2 }, uid);
  const p = diff(a, b, ops);
  assert.ok(p.props?.camera);
  assert.deepEqual(apply(a, unpack(pack(p)), ops).camera, b.camera);
});

test('cropping or stretching the page carries the camera with the drawings', () => {
  const d = frameAt(newDoc({ w: 640, h: 360 }), 0, { x: 320, y: 180, s: 0.5, r: 0 }, uid);
  const ks = refit(d, 1280, 720, 2, 0, 0)!;
  assert.equal(ks[0].x, 640); assert.equal(ks[0].y, 360); near(ks[0].s, 0.5);
  const crop = refit(d, 320, 360, 1, -160, 0)!;
  assert.equal(crop[0].x, 160); near(crop[0].s, 1);
});
