// Effects, described as data: the panel builds its sliders from this and the GPU reads the numbers.
import { uid, type Fx, type FxType } from './doc.ts';

export interface FxParam {
  key: string;
  label: string;
  min: number;
  max: number;
  def: number;
  step: number;
  colour?: true;
}
export interface FxDef {
  type: FxType;
  label: string;
  params: readonly FxParam[];
  /** changes from frame to frame even when the drawing doesn't */
  moving?: true;
}

const p = (key: string, label: string, min: number, max: number, def: number, step = 1): FxParam => ({ key, label, min, max, def, step });
const ink = (key: string, label: string, def: number): FxParam => ({ key, label, min: 0, max: 0xffffff, def, step: 1, colour: true });

export const FX: readonly FxDef[] = [
  { type: 'blur', label: 'Blur', params: [p('r', 'Radius', 0, 120, 12)] },
  { type: 'motion', label: 'Motion blur', params: [p('r', 'Length', 0, 200, 40), p('angle', 'Angle', -90, 90, 0)] },
  {
    type: 'glow', label: 'Glow',
    params: [p('r', 'Radius', 1, 160, 36), p('k', 'Strength', 0, 3, 1.2, 0.05), p('cut', 'Only bright', 0, 1, 0, 0.01), p('tint', 'Tint', 0, 1, 0, 0.01), ink('colour', 'Colour', 0xff7a3c)],
  },
  { type: 'outline', label: 'Outline', params: [p('r', 'Width', 1, 24, 5, 0.5), ink('colour', 'Colour', 0xffffff)] },
  {
    type: 'colour', label: 'Adjust colour',
    params: [p('hue', 'Hue', -180, 180, 0), p('sat', 'Saturation', 0, 2, 1, 0.01), p('lum', 'Brightness', -1, 1, 0, 0.01), p('con', 'Contrast', 0, 2, 1, 0.01)],
  },
  { type: 'split', label: 'RGB split', params: [p('r', 'Amount', 0, 40, 5, 0.5), p('angle', 'Angle', -90, 90, 0)] },
  { type: 'boil', label: 'Line boil', moving: true, params: [p('r', 'Amount', 0, 20, 3, 0.1), p('size', 'Scale', 8, 200, 46), p('hold', 'Every n frames', 1, 8, 2)] },
  { type: 'tone', label: 'Halftone', params: [p('size', 'Dot size', 3, 40, 9, 0.5), p('angle', 'Angle', -90, 90, 45), p('keep', 'Keep colour', 0, 1, 0, 0.01)] },
  { type: 'pixel', label: 'Pixelate', params: [p('size', 'Size', 2, 80, 8)] },
  { type: 'grain', label: 'Film grain', moving: true, params: [p('k', 'Amount', 0, 1, 0.25, 0.01), p('size', 'Size', 1, 6, 1.5, 0.1)] },
  { type: 'vignette', label: 'Vignette', params: [p('k', 'Amount', 0, 1, 0.4, 0.01), p('soft', 'Softness', 0.1, 1, 0.6, 0.01)] },
];

export const fxDef = (t: FxType): FxDef => FX.find((f) => f.type === t)!;
export const newFx = (type: FxType): Fx => ({
  id: uid(), type, on: true, p: Object.fromEntries(fxDef(type).params.map((q) => [q.key, q.def])),
});
export const isMoving = (list: readonly Fx[]): boolean => list.some((f) => f.on && fxDef(f.type).moving);
