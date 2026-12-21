import { readFileSync } from 'node:fs';
import { Engine, BLEND, type StrokeStyle } from '../src/paint/engine.ts';
import { brushById } from '../src/paint/brushes.ts';

const module = await WebAssembly.compile(readFileSync(new URL('../src/paint/engine.wasm', import.meta.url)));

export function engine(w = 640, h = 360): Engine {
  const e = new Engine(module);
  e.setup(w, h);
  return e;
}

export function style(id: string, size: number, over: Partial<StrokeStyle> = {}): StrokeStyle {
  return {
    brush: { ...brushById(id).params, size }, rgb: [20, 22, 30], blend: BLEND.normal, seed: 42, paper: 99, sym: 0, symX: 0, symY: 0,
    useSel: false, ...over,
  };
}

export function line(e: Engine, s: StrokeStyle, x0: number, y0: number, x1: number, y1: number, n = 24) {
  e.begin(s);
  for (let i = 0; i <= n; i++) e.point(x0 + ((x1 - x0) * i) / n, y0 + ((y1 - y0) * i) / n, 0.3 + 0.6 * Math.sin((i / n) * 3.14), 0, 0);
  e.end();
  e.resolve(() => {});
  return e.commit();
}

export const pixel = (e: Engine, x: number, y: number): number[] => {
  const o = e.work + (y * e.stride + x) * 4;
  return [...e.u8.subarray(o, o + 4)];
};
export const picture = (e: Engine): Uint8Array => e.u8.slice(e.work, e.work + e.stride * e.ty * 64 * 4);
