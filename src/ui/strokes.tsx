// Brush previews, painted by the real engine with your real settings.
import { useLayoutEffect, useRef } from 'preact/hooks';
import { hexToRgb } from '../core/doc.ts';
import { BLEND, MODE, type Engine } from '../paint/engine.ts';
import { brushById, ERASERS, type Brush } from '../paint/brushes.ts';
import { brushParams, colour, tweaks } from '../state.ts';
import { spare, unmultiply } from '../studio.ts';

const W = 256, H = 92;
let e: Engine | null = null;
const done = new Map<string, ImageData>();

function paint(b: Brush): ImageData {
  e ??= spare(W, H);
  const p = brushParams(b), size = b.id === 'pixel' ? 7 : Math.max(3.5, Math.min(34, p.size * (p.size > 34 ? 0.5 : 1) + (p.size > 34 ? 8 : 0)));
  const stroke = (use: Brush, n: number, rgb: [number, number, number], at: (t: number) => [number, number, number]) => {
    e!.begin({ brush: { ...brushParams(use), size: n }, rgb, blend: BLEND.normal, seed: 11, paper: 1234567, sym: 0, symX: 0, symY: 0, useSel: false });
    for (let k = 0; k <= 48; k++) e!.point(...at(k / 48), 0, 0);
    e!.end();
    e!.resolve(() => {});
    e!.commit();
  };
  if (b.wetPaint)
    ([[224, 72, 56], [246, 196, 58], [52, 122, 200], [40, 160, 120]] as [number, number, number][]).forEach((c, k) =>
      stroke(brushById('ink'), 34, c, (t) => [44 + k * 56, 18 + t * 56, 1]));
  stroke(b, size, b.wetPaint ? [70, 90, 190] : [24, 26, 32], (t) => [24 + t * (W - 48), H / 2 - Math.sin(t * Math.PI * 2) * 20, Math.pow(Math.sin(Math.PI * (0.06 + t * 0.88)), 0.9)]);
  const img = new ImageData(W, H);
  for (let y = 0; y < H; y++) img.data.set(e.u8.subarray(e.work + y * e.stride * 4, e.work + (y * e.stride + W) * 4), y * W * 4);
  unmultiply(img.data as unknown as Uint8Array);
  e.x.setDirect(1);
  e.wipe(false);
  e.resolve(() => {});
  e.commit();
  return img;
}

export function Stroke({ b }: { b: Brush }) {
  const ref = useRef<HTMLCanvasElement>(null), key = b.id + JSON.stringify(tweaks.value[b.id] ?? '');
  useLayoutEffect(() => {
    const draw = () => {
      let img = done.get(key);
      if (!img) {
        if (done.size > 200) done.clear();
        done.set(key, (img = paint(b)));
      }
      ref.current?.getContext('2d')!.putImageData(img, 0, 0);
    };
    if (done.has(key)) return draw();
    const id = requestAnimationFrame(draw); // coalesces slider drags
    return () => cancelAnimationFrame(id);
  }, [key]);
  return <canvas ref={ref} class={b.wetPaint ? 'stroke' : 'stroke ink'} width={W} height={H} aria-hidden="true" />;
}

const SW = 64, SH = 220;
let sw: Engine | null = null;
/** a wide swipe of the brush down a scrap of paper, in the colour you're using */
export function Swipe({ b }: { b: Brush }) {
  const ref = useRef<HTMLCanvasElement>(null), { size: _, opacity: __, ...t } = tweaks.value[b.id] ?? {}, rgb = b.colourless || ERASERS.includes(b) ? '#6d6a66' : colour.value, key = b.id + rgb + JSON.stringify(t);
  useLayoutEffect(() => {
    const id = setTimeout(() => {
      sw ??= spare(SW, SH);
      const c = hexToRgb(rgb), stroke = (x: number) => {
        sw!.begin({ brush: { ...brushParams(b), size: b.id === 'pixel' ? 60 : 58, opacity: 1 }, rgb: c, blend: BLEND.normal, seed: 5, paper: 424242, sym: 0, symX: 0, symY: 0, useSel: false });
        for (let k = 0; k <= 40; k++) sw!.point(x + Math.sin(k * 0.3), -30 + (k / 40) * (SH + 60), 1, 0, 0);
        sw!.end();
        sw!.resolve(() => {});
        sw!.commit();
      };
      stroke(SW / 2);
      if (b.params.mode === MODE.build) stroke(SW / 2 + 2);
      const img = new ImageData(SW, SH);
      for (let y = 0; y < SH; y++) img.data.set(sw.u8.subarray(sw.work + y * sw.stride * 4, sw.work + (y * sw.stride + SW) * 4), y * SW * 4);
      unmultiply(img.data as unknown as Uint8Array);
      sw.x.setDirect(1);
      sw.wipe(false);
      sw.resolve(() => {});
      sw.commit();
      ref.current?.getContext('2d')!.putImageData(img, 0, 0);
    }, 60);
    return () => clearTimeout(id);
  }, [key]);
  return <canvas ref={ref} width={SW} height={SH} aria-hidden="true" />;
}
