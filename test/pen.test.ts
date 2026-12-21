import test from 'node:test';
import assert from 'node:assert/strict';
import { Towline, type Sample } from '../src/paint/pen.ts';

const at = (x: number, y: number, t: number): Sample => ({ x, y, p: 0.5, tilt: 0, azimuth: 0, t });
const run = (steady: number, pts: Sample[]): Sample[] => {
  const out: Sample[] = [], tow = new Towline(steady, (s) => out.push(s));
  for (const p of pts) tow.push(p);
  tow.finish();
  return out;
};

test('a quick circle with few samples stays round', () => {
  // 16 samples round a 200 px circle: straight lines between them would dip 3.8 px inside it
  const pts = Array.from({ length: 33 }, (_, i) => at(Math.cos((i / 16) * 2 * Math.PI) * 200, Math.sin((i / 16) * 2 * Math.PI) * 200, i * 25));
  const r = run(0.02, pts).slice(30, -30).map((s) => Math.hypot(s.x, s.y));
  assert.ok(Math.max(...r) - Math.min(...r) < 1, `wobbles by ${Math.max(...r) - Math.min(...r)}`);
});

test('a straight line stays straight, however unevenly the samples land', () => {
  const out = run(0.18, [0, 1, 40, 41, 42, 200, 203, 500].map((x, i) => at(x, x / 2, i * 8)));
  for (const s of out) assert.ok(Math.abs(s.y - s.x / 2) < 1e-6);
});

test('a sharp turn is not thrown wide, and the line ends under the pen', () => {
  const out = run(0.18, [at(0, 0, 0), at(100, 0, 8), at(200, 0, 16), at(200, 5, 24), at(200, 100, 32), at(200, 200, 40)]);
  assert.ok(Math.max(...out.map((s) => s.x)) < 203);
  const z = out.at(-1)!;
  assert.deepEqual([z.x, z.y], [200, 200]);
});

test('resting the pen never moves or breaks the line', () => {
  const out = run(0.5, [at(0, 0, 0), at(30, 0, 8), at(30, 0, 16), at(30, 0, 16), at(30, 0, 200), at(60, 0, 208)]);
  for (const s of out) assert.ok(Number.isFinite(s.x) && Math.abs(s.y) < 1e-9 && s.x <= 60.001);
});

test('screen frames that pass between samples leave no corners', () => {
  const out: Sample[] = [], tow = new Towline(0.18, (s) => out.push(s));
  for (let i = 0; i <= 32; i++) {
    const a = (i / 16) * 2 * Math.PI, t = i * 25;
    tow.push(at(Math.cos(a) * 200, Math.sin(a) * 200, t));
    tow.idle(t + 12);
    tow.idle(t + 29); // later than the next sample's own time stamp
  }
  const r = out.slice(30, -30).map((s) => Math.hypot(s.x, s.y));
  assert.ok(Math.max(...r) - Math.min(...r) < 1.5, `wobbles by ${Math.max(...r) - Math.min(...r)}`);
  // and no long jumps, which the brush would draw as straight lines
  for (let i = 31; i < out.length - 30; i++) assert.ok(Math.hypot(out[i].x - out[i - 1].x, out[i].y - out[i - 1].y) < 60);
});
