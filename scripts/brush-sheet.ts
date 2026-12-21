// node scripts/brush-sheet.ts out.png — paints every brush, for tuning by eye
import { readFileSync } from 'node:fs';
import { Engine, BLEND } from '../src/paint/engine.ts';
import { BRUSHES } from '../src/paint/brushes.ts';
import { writePng } from './png.ts';

const e = new Engine(await WebAssembly.compile(readFileSync(new URL('../src/paint/engine.wasm', import.meta.url))));
const only = process.argv[3]?.split(',');
const list = only ? BRUSHES.filter((b) => only.includes(b.id)) : BRUSHES;
const cols = only ? 1 : 2, cw = 800, ch = only ? 260 : 170, rows = Math.ceil(list.length / cols);
let t0 = performance.now();
e.setup(cw * cols, ch * rows);
console.log('setup', (performance.now() - t0).toFixed(1), 'ms');

list.forEach((b, i) => {
  const ox = (i % cols) * cw, oy = Math.floor(i / cols) * ch;
  const stroke = (rgb: [number, number, number], f: (t: number) => [number, number, number, number?], size = b.size, n = 60, use = b) => {
    e.begin({ brush: { ...use.params, size }, rgb, blend: BLEND.normal, seed: 7 + i, paper: 1234567, sym: 0, symX: 0, symY: 0, useSel: false });
    for (let k = 0; k <= n; k++) {
      const [x, y, p, tilt] = f(k / n);
      e.point(ox + x, oy + y, p, tilt ?? 0, 0.6);
    }
    e.end();
    e.resolve(() => {});
    e.commit();
  };
  const mid = ch / 2;
  if (b.wetPaint) {
    for (let k = 0; k < 5; k++)
      stroke([[225, 60, 45], [250, 200, 40], [40, 110, 200], [30, 160, 110], [20, 20, 30]][k] as [number, number, number], (t) => [60 + k * 70, 20 + t * (ch - 40), 0.8], 40, 40, BRUSHES[2]);
  }
  t0 = performance.now();
  stroke(b.wetPaint ? [60, 90, 200] : [24, 26, 32], (t) => [40 + t * 420, mid + Math.sin(t * 9) * ch * 0.26, Math.sin(t * Math.PI) ** 0.8]);
  const ms = performance.now() - t0;
  stroke([200, 50, 40], (t) => [500 + t * 120, 25 + t * (ch - 50), 0.25]);
  stroke([40, 90, 190], (t) => [540 + t * 120, 25 + t * (ch - 50), 1]);
  for (let k = 0; k < 6; k++) stroke([24, 26, 32], (t) => [650 + t * 110, 30 + k * 9 + t * 22, 0.45, 0.9], b.size, 12);
  stroke([24, 26, 32], () => [770, mid + 40, 0.7], b.size, 0);
  console.log(b.name.padEnd(14), ms.toFixed(2), 'ms');
});
writePng(process.argv[2] ?? 'brushes.png', e.w, e.h, e.stride, e.u8.subarray(e.work, e.work + e.stride * e.ty * 64 * 4));
