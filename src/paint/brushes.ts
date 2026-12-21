// The pencil case. Every brush is the same engine with different numbers.
import { MODE, type BrushParams } from './engine.ts';

export interface Brush {
  id: string;
  name: string;
  /** default diameter in page pixels */
  size: number;
  max: number;
  params: BrushParams;
  /** paints by moving wet colour, so it can't be used as an eraser */
  wetPaint?: boolean;
  /** tools where colour is irrelevant */
  colourless?: boolean;
}

const D: BrushParams = {
  size: 10, opacity: 1, flow: 1, hard: 1, spacing: 0.1, round: 1, angle: 0, angleMode: 0, sizeMin: 1, sizeGamma: 1,
  flowMin: 1, flowGamma: 1, scatter: 0, jitSize: 0, jitAngle: 0, jitFlow: 0, grain: -1, grainScale: 1, grainAmt: 0,
  grainHard: 0.2, grainLo: 0, grainHi: 1, tip: -1, tipHard: 0, tipLo: 1, tipHi: 1, mode: MODE.ink, wet: 0, tiltSize: 0,
  tiltFlow: 0, rough: 0, pickup: 0, load: 1, count: 1, dither: 0,
};

const GRAIN = { paper: 0, rough: 1, canvas: 2, tone: 3, charcoal: 4 } as const;
const TIP = { hair: 0, chalk: 1, spatter: 2, paint: 3 } as const;

const b = (id: string, name: string, size: number, max: number, p: Partial<BrushParams>, extra: Partial<Brush> = {}): Brush => ({
  id, name, size, max, params: { ...D, ...p }, ...extra,
});

export const BRUSHES: readonly Brush[] = [
  b('pencil', 'Pencil', 5, 60, {
    mode: MODE.build, hard: 0.35, spacing: 0.12, sizeMin: 0.55, sizeGamma: 1.2, flow: 0.42, flowMin: 0.05, flowGamma: 1.5,
    grain: GRAIN.paper, grainAmt: 0.9, grainHard: 0.06, grainLo: 0.34, grainHi: 1.05, tiltSize: 5, tiltFlow: 0.7, opacity: 0.94,
    jitFlow: 0.3,
  }),
  b('soft', 'Soft pencil', 14, 120, {
    mode: MODE.build, hard: 0.15, spacing: 0.1, sizeMin: 0.45, sizeGamma: 0.9, flow: 0.3, flowMin: 0.03, flowGamma: 1.4,
    grain: GRAIN.charcoal, grainAmt: 0.94, grainHard: 0.09, grainLo: 0.28, grainHi: 1.0, tiltSize: 3, tiltFlow: 0.5, jitFlow: 0.3,
    tip: TIP.chalk, tipLo: 0.75, tipHi: 1.1, tipHard: 0.1, angleMode: 3,
  }),
  b('ink', 'G-pen', 9, 120, {
    mode: MODE.ink, sizeMin: 0.03, sizeGamma: 1.25, grain: GRAIN.paper, rough: 0.55,
  }),
  b('liner', 'Fineliner', 4, 60, { mode: MODE.ink, sizeMin: 0.82, sizeGamma: 0.8, grain: GRAIN.paper, rough: 0.35 }),
  b('brushpen', 'Brush pen', 30, 260, {
    mode: MODE.wash, hard: 0.86, spacing: 0.03, sizeMin: 0.04, sizeGamma: 1.35, tip: TIP.hair, tipHard: 0.75, tipLo: 0.62, tipHi: 1.5,
    angleMode: 1, grain: GRAIN.paper, grainAmt: 0.35, grainHard: 0.3, grainLo: 0.35, grainHi: 1.5,
  }),
  b('marker', 'Marker', 36, 300, {
    mode: MODE.wash, hard: 0.93, spacing: 0.04, round: 0.38, angle: -0.7, opacity: 0.55, sizeMin: 0.9, grain: GRAIN.paper,
    grainAmt: 0.12, grainHard: 0.05, grainLo: 0.6, grainHi: 0.9,
  }),
  b('charcoal', 'Charcoal', 44, 400, {
    mode: MODE.build, hard: 0.55, spacing: 0.07, sizeMin: 0.5, flow: 0.34, flowMin: 0.04, flowGamma: 1.3, tip: TIP.chalk, tipHard: 0.2,
    tipLo: 0.7, tipHi: 1.15, angleMode: 3, grain: GRAIN.charcoal, grainAmt: 1, grainHard: 0.2, grainLo: 0.2, grainHi: 0.9,
    tiltSize: 1.6, tiltFlow: 0.4, jitSize: 0.15,
  }),
  b('wash', 'Watercolour', 70, 500, {
    mode: MODE.build, hard: 0.42, spacing: 0.06, sizeMin: 0.4, sizeGamma: 0.8, flow: 0.11, flowMin: 0.25, opacity: 0.62, wet: 0.85,
    grain: GRAIN.rough, grainAmt: 0.5, grainHard: 0.02, grainLo: 0.55, grainHi: 1, jitSize: 0.22, jitFlow: 0.4, scatter: 0.05,
    dither: 0.6,
  }),
  b('paint', 'Gouache', 48, 400, {
    mode: MODE.mix, hard: 0.72, spacing: 0.045, sizeMin: 0.35, sizeGamma: 0.9, flow: 0.8, flowMin: 0.25, tip: TIP.paint, tipHard: 0.3,
    tipLo: 0.5, tipHi: 1.25, angleMode: 1, grain: GRAIN.canvas, grainAmt: 0.25, grainHard: 0.1, grainLo: 0.4, grainHi: 1.2, pickup: 0.28,
    load: 0.05,
  }, { wetPaint: true }),
  b('air', 'Airbrush', 160, 1000, {
    mode: MODE.build, hard: 0, spacing: 0.08, flow: 0.11, flowMin: 0, flowGamma: 1.4, dither: 1,
  }),
  b('chalk', 'Crayon', 22, 200, {
    mode: MODE.build, hard: 0.8, spacing: 0.1, sizeMin: 0.7, flow: 0.6, flowMin: 0.2, tip: TIP.chalk, tipLo: 0.85, tipHi: 1.2, tipHard: 0.3,
    angleMode: 3, grain: GRAIN.rough, grainScale: 2.1, grainAmt: 1, grainHard: 0.5, grainLo: 0.3, grainHi: 0.88,
  }),
  b('spatter', 'Spatter', 130, 700, {
    mode: MODE.wash, hard: 0.9, spacing: 0.32, sizeMin: 0.5, tip: TIP.spatter, tipHard: 0.8, tipLo: 0.9, tipHi: 1, angleMode: 3,
    scatter: 0.6, jitSize: 0.5,
  }),
  b('tone', 'Screentone', 110, 800, {
    mode: MODE.wash, hard: 0.96, spacing: 0.05, grain: GRAIN.tone, grainScale: 1.6, grainAmt: 1, grainHard: 0.75, grainLo: 0.06, grainHi: 0.6,
  }),
  b('pixel', 'Pixel', 1, 64, { mode: MODE.pixel }),
  b('smudge', 'Smudge', 46, 400, {
    mode: MODE.smudge, hard: 0.3, spacing: 0.045, sizeMin: 0.6, flow: 0.92, flowMin: 0.35, pickup: 0.16,
  }, { wetPaint: true, colourless: true }),
];

/** the rubber: deliberately boring, hard edge, a touch of pressure */
export const ERASERS: readonly Brush[] = [
  b('rub', 'Hard eraser', 40, 600, { mode: MODE.ink, sizeMin: 0.25, sizeGamma: 0.9, hard: 0.92 }),
  b('knead', 'Soft eraser', 90, 800, {
    mode: MODE.build, hard: 0.1, spacing: 0.08, flow: 0.22, flowMin: 0.05, sizeMin: 0.6, grain: GRAIN.paper, grainAmt: 0.35, grainHard: 0.1,
    grainLo: 0.3, grainHi: 1.2,
  }),
];

export const brushById = (id: string): Brush => BRUSHES.find((x) => x.id === id) ?? ERASERS.find((x) => x.id === id) ?? BRUSHES[0];
