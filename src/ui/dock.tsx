// The tools, lying at the edge of the table with their working ends toward the page. The one in
// your hand is slid out.
import { effect, untracked } from '@preact/signals';
import { useLayoutEffect, useRef, useState } from 'preact/hooks';
import { TOOL_KEYS } from '../commands.ts';
import { brushById, BRUSHES, ERASERS, type Brush } from '../paint/brushes.ts';
import { MODE, type BrushParams } from '../paint/engine.ts';
import {
  activeBrush, brushId, doc, frame, kind, lettering, through, clipKind, clipPixels, brushParams, colour, eraserId, fill, hasSelection, mirror, panel, prefs, selectKind, setPref, shape, shapeFill,
  restore, say, stock, toggle, tool, tweak, tweaks, type Balloon, type Tail, type Tool,
} from '../state.ts';
import { clearDrawing, duplicatePixels, floatBox, settle, unsettle } from '../studio.ts';
import { keyAt, keysOf, type Ease } from '../core/camera.ts';
import { dropKeyHere, easeHere, keyHere, noCamera, shakeHere, wholeHere } from '../film.ts';
import { cancelText, placeText, typing } from '../lettering.ts';
import { flipFloat, setSize, sizing } from '../tools.ts';
import { isNight, sunSide } from '../view.ts';
import { Act, Btn, cx, pct, Pop, Reset, Seg, Slider, Check } from './bits.tsx';
import { HexRow, Recents, Wheel } from './colour.tsx';
import { sprite } from './objects.ts';
import { Stroke, Swipe } from './strokes.tsx';

const keyOf = (t: Tool) => Object.entries(TOOL_KEYS).find(([, v]) => v === t)![0];
const onRight = () => prefs.value.dock === 'right';

/** a thing on the table. Colour is followed a few times a second while it's being mixed. */
function Thing({ id }: { id: string }) {
  const ref = useRef<HTMLCanvasElement>(null), at = useRef(0), key = [id, colour.value, onRight(), isNight(), sunSide.value, devicePixelRatio].join();
  useLayoutEffect(() => {
    const draw = () => {
      at.current = performance.now();
      const cv = ref.current, pic = sprite(id, colour.peek(), prefs.peek().dock === 'right', isNight());
      if (!cv) return;
      cv.width = pic.width;
      cv.height = pic.height;
      cv.getContext('2d')!.drawImage(pic, 0, 0);
    };
    const wait = at.current ? Math.max(0, 110 - (performance.now() - at.current)) : 0;
    const t = setTimeout(draw, wait);
    return () => clearTimeout(t);
  }, [key]);
  return <canvas ref={ref} aria-hidden="true" />;
}

function ToolBtn({ t, tip, n, opens }: { t: Tool; tip: string; n: string; opens?: string }) {
  const on = tool.value === t;
  return (
    <button type="button" class={cx('thing', `for-${t}`, on && 'on')} aria-label={tip} aria-pressed={on} data-tip={tip} data-key={keyOf(t)} data-pop={opens}
      onClick={() => (on && opens ? toggle(opens) : (tool.value = t, panel.value = null))}>
      <Thing id={n} />
    </button>
  );
}

export function Dock() {
  const b = activeBrush.value, p = brushParams(b);
  return (
    <nav class={cx('dock', prefs.value.dock)} aria-label="Tools">
      <ToolBtn t="brush" tip={brushById(brushId.value).name} n={brushId.value} opens="brushes" />
      <ToolBtn t="eraser" tip="Eraser" n={eraserId.value} opens="erasers" />
      <ToolBtn t="fill" tip="Fill" n="fill" />
      <ToolBtn t="shape" tip="Shape" n="shape" />
      <ToolBtn t="select" tip="Lasso" n="select" />
      <ToolBtn t="move" tip="Move" n="move" />
      <ToolBtn t="text" tip="Lettering" n="text" />
      {kind.value === 'film' && <ToolBtn t="camera" tip="Camera" n="camera" />}
      <button type="button" class="thing dish" data-pop="colour" data-tip="Colour" data-key="Q" aria-label="Colour" onClick={() => toggle('colour')}><Thing id="dish" /></button>
      <div class="scrap">
        <Fader label="Size" v={p.size} min={b.id === 'pixel' ? 1 : 0.5} max={b.max} log taper def={b.size} set={setSize} show={(v) => (v < 10 ? v.toFixed(1) : String(Math.round(v)))} />
        <Fader label="Opacity" v={p.opacity} min={0.02} max={1} def={b.params.opacity} set={(v) => tweak(b, { opacity: v })} show={pct} />
      </div>
      <BrushPanel />
      <Pop id="colour" side="right" title="Colour" w={244}><Wheel size={208} /><HexRow /><Recents /></Pop>
    </nav>
  );
}

/** a vertical slider: drag anywhere on it, slide away sideways for finer control */
function Fader({ label, v, min, max, log, taper, def, set, show }: { label: string; v: number; min: number; max: number; log?: boolean; taper?: boolean; def: number; set: (v: number) => void; show: (v: number) => string }) {
  const ref = useRef<HTMLDivElement>(null);
  const [live, setLive] = useState(false);
  const to = (x: number) => (log ? Math.log(x / min) / Math.log(max / min) : (x - min) / (max - min));
  const from = (t: number) => (log ? min * Math.pow(max / min, t) : min + t * (max - min));
  const t = Math.max(0, Math.min(1, to(v)));
  const down = (e: PointerEvent) => {
    e.preventDefault();
    const el = ref.current!, r = el.getBoundingClientRect(), span = r.height;
    el.setPointerCapture(e.pointerId);
    setLive(true);
    sizing.value = !!taper;
    let at = Math.abs((1 - t) * span - (e.clientY - r.top)) < 14 ? t : 1 - (e.clientY - r.top) / span, y = e.clientY;
    const go = () => set(from(Math.max(0, Math.min(1, at))));
    go();
    el.onpointermove = (q) => {
      const away = Math.max(0, Math.max(r.left - q.clientX, q.clientX - r.right) - 20);
      at = Math.max(0, Math.min(1, at - (q.clientY - y) / span / (1 + away / 40)));
      y = q.clientY;
      go();
    };
    el.onpointerup = el.onpointercancel = () => {
      el.onpointermove = el.onpointerup = el.onpointercancel = null;
      setLive(false);
      sizing.value = false;
    };
  };
  const key = (e: KeyboardEvent) => {
    const d = e.key === 'ArrowUp' ? 0.03 : e.key === 'ArrowDown' ? -0.03 : 0;
    if (d) { e.preventDefault(); e.stopPropagation(); set(from(Math.max(0, Math.min(1, t + d)))); }
  };
  return (
    <div ref={ref} class={cx('fader', taper && 'taper', live && 'live')} role="slider" tabIndex={0} aria-label={label} aria-orientation="vertical"
      aria-valuemin={min} aria-valuemax={max} aria-valuenow={v} aria-valuetext={show(v)} data-tip={live ? undefined : `${label} ${show(v)} · double-tap to reset`} onPointerDown={down} onKeyDown={key} onDblClick={() => set(def)}
      style={{ '--t': t }}>
      <Swipe b={activeBrush.value} />
      {taper && <svg viewBox="0 0 30 110" preserveAspectRatio="none" aria-hidden="true"><path d="M1 0L14.200 110M29 0L15.800 110" /></svg>}
      <i />
      {live && <output>{show(v)}</output>}
    </div>
  );
}

// ── brush library

interface Dial {
  label: string; min: number; max: number; step?: number; show?: (v: number) => string; get: (p: BrushParams) => number; put: (v: number) => Partial<BrushParams>; when?: (b: Brush) => boolean;
}
const simple = (key: keyof BrushParams, label: string, min: number, max: number, o: Partial<Dial> = {}): Dial =>
  ({ label, min, max, get: (p) => p[key], put: (v) => ({ [key]: v }), show: max <= 1 ? pct : undefined, ...o });
const stamped = (b: Brush) => b.params.mode !== MODE.ink && b.params.mode !== MODE.pixel;
const DIALS: readonly Dial[] = [
  { label: 'Thins out', min: 0, max: 1, show: pct, get: (p) => 1 - p.sizeMin, put: (v) => ({ sizeMin: 1 - v }) },
  { label: 'Fades out', min: 0, max: 1, show: pct, get: (p) => 1 - p.flowMin, put: (v) => ({ flowMin: 1 - v }), when: stamped },
  simple('flow', 'Flow', 0.01, 1, { when: stamped }),
  { label: 'Softness', min: 0, max: 1, show: pct, get: (p) => 1 - p.hard, put: (v) => ({ hard: 1 - v }), when: stamped },
  simple('grainAmt', 'Paper grain', 0, 1, { when: (b) => b.params.grain >= 0 && stamped(b) }),
  simple('rough', 'Rough edge', 0, 1, { when: (b) => b.params.mode === MODE.ink }),
  simple('wet', 'Wet edge', 0, 1, { when: (b) => b.params.wet > 0 || b.id === 'air' }),
  simple('pickup', 'Picks up colour', 0, 1, { when: (b) => b.params.mode === MODE.mix }),
];
const MORE: readonly Dial[] = [
  simple('spacing', 'Spacing', 0.02, 1, { when: stamped }),
  simple('scatter', 'Scatter', 0, 2, { when: stamped, show: pct }),
  simple('jitSize', 'Random size', 0, 1, { when: stamped }),
  simple('jitAngle', 'Random angle', 0, 1, { when: stamped }),
  simple('round', 'Roundness', 0.08, 1, { when: stamped }),
  { label: 'Angle', min: -90, max: 90, step: 1, show: (v) => `${Math.round(v)}°`, get: (p) => (p.angle * 180) / Math.PI, put: (v) => ({ angle: (v * Math.PI) / 180 }), when: stamped },
  simple('tiltSize', 'Tilt widens', 0, 6, { step: 0.1 }),
];

function Dials({ list, b }: { list: readonly Dial[]; b: Brush }) {
  const p = brushParams(b);
  return <>{list.filter((d) => !d.when || d.when(b)).map((d) => (
    <Slider key={d.label} label={d.label} v={d.get(p)} min={d.min} max={d.max} step={d.step} show={d.show} def={d.get({ ...b.params, size: b.size })} set={(v) => tweak(b, d.put(v))} />
  ))}</>;
}

function BrushPanel() {
  const eraser = panel.value === 'erasers', [more, setMore] = useState(false);
  const all = eraser ? ERASERS : BRUSHES, id = eraser ? eraserId : brushId, b = all.find((x) => x.id === id.value) ?? all[0];
  return (
    <Pop id={eraser ? 'erasers' : 'brushes'} side="right" title={eraser ? 'Erasers' : 'Brushes'} w={368}>
      <div class="brushes" role="radiogroup" aria-label={eraser ? 'Erasers' : 'Brushes'}>
        {all.map((x) => (
          <button type="button" role="radio" key={x.id} aria-checked={x.id === b.id} class={cx(x.id === b.id && 'on')} onClick={() => { id.value = x.id; }}>
            <Stroke b={x} /><span>{x.name}{tweaks.value[x.id] && Object.keys(tweaks.value[x.id]).some((k) => k !== 'size' && k !== 'opacity') && ' ·'}</span>
          </button>
        ))}
      </div>
      <hr />
      <Slider label="Size" v={brushParams(b).size} min={b.id === 'pixel' ? 1 : 0.5} max={b.max} log def={b.size} show={(v) => (v < 10 ? v.toFixed(1) : String(Math.round(v)))} set={(v) => tweak(b, { size: v < 10 ? Math.round(v * 10) / 10 : Math.round(v) })} />
      <Slider label="Opacity" v={brushParams(b).opacity} min={0.02} max={1} show={pct} def={b.params.opacity} set={(v) => tweak(b, { opacity: v })} />
      <Slider label="Steady hand" v={prefs.value.steady} min={0} max={1} show={pct} def={0.18} set={(v) => setPref({ steady: v })} />
      <Check label="Pen pressure" hint={prefs.value.pressureOn ? 'Pressing a tablet pen harder draws wider and darker' : 'Off: a tablet pen draws evenly, at full size'} v={prefs.value.pressureOn} set={(v) => setPref({ pressureOn: v })} />
      <Dials list={DIALS} b={b} />
      {more && <Dials list={MORE} b={b} />}
      <footer>
        <button type="button" class="link" onClick={() => setMore(!more)}>{more ? 'Fewer' : 'More settings'}</button>
        <Reset show={!!tweaks.value[b.id]} tip={`Every setting of the ${b.name.toLowerCase()} back how it came`} onClick={() => tweak(b, null)}>Reset {b.name.toLowerCase()}</Reset>
      </footer>
    </Pop>
  );
}

/** something drawn is on the clipboard */
const canPaste = (): boolean => clipKind.value === 'pixels' && !!clipPixels.value;

// ── what the tool in your hand can do, written along the top

export function Strip() {
  const t = tool.value, b = activeBrush.value;
  return (
    <div class="strip" role="toolbar" aria-label="Tool options">
      {(t === 'brush' || t === 'eraser') && <>
        <button type="button" class="btn now" aria-label={`${b.name}: choose another`} onClick={() => toggle(t === 'brush' ? 'brushes' : 'erasers')}><Stroke b={b} />{b.name}</button>
        <Act id="mirror" on={mirror.value}>Mirror</Act>
      </>}
      {t === 'fill' && <>
        <Slider label="Tolerance" v={fill.value.tolerance} min={0} max={160} step={1} def={24} set={(v) => { fill.value = { ...fill.peek(), tolerance: v }; }} />
        <Slider label="Close gaps" v={fill.value.gap} min={0} max={24} step={1} def={6} set={(v) => { fill.value = { ...fill.peek(), gap: v }; }} />
        <Slider label="Spread" v={fill.value.grow} min={0} max={10} step={1} def={2} set={(v) => { fill.value = { ...fill.peek(), grow: v }; }} />
        <Check label="All layers" v={fill.value.all} set={(v) => { fill.value = { ...fill.peek(), all: v }; }} />
        <Reset show={!stock(fill)} tip="Tolerance, gaps and spread back how they came" onClick={() => restore(fill)} />
      </>}
      {t === 'shape' && <>
        <Seg label="Shape" v={shape.value} set={(v) => { shape.value = v; }} opts={[['line', 'Line'], ['rect', 'Box'], ['ellipse', 'Oval'], ['free', 'Cut-out', 'Draw round an area to fill it']]} />
        {(shape.value === 'rect' || shape.value === 'ellipse') && <Check label="Filled" v={shapeFill.value} set={(v) => { shapeFill.value = v; }} />}
        <Act id="mirror" on={mirror.value}>Mirror</Act>
      </>}
      {t === 'select' && <>
        <Seg label="Select with" v={selectKind.value} set={(v) => { selectKind.value = v; }} opts={[['lasso', 'Lasso'], ['rect', 'Box'], ['wand', 'Colour', 'Everything joined up in one colour']]} />
        {selectKind.value === 'wand' && <>
          <Slider label="Tolerance" v={fill.value.tolerance} min={0} max={160} step={1} def={24} set={(v) => { fill.value = { ...fill.peek(), tolerance: v }; }} />
          <Reset show={!stock(fill, ['tolerance'])} onClick={() => restore(fill, ['tolerance'])} />
        </>}
        <span class="gap" />
        {hasSelection.value || floatBox.value ? <>
          <Act id="copy">Copy</Act>
          <Act id="cut">Cut</Act>
          {canPaste() && <Act id="paste">Paste</Act>}
          <Btn tip="A copy, to carry off (or Alt-drag it)" onClick={() => { duplicatePixels(); }}>Duplicate</Btn>
          <Btn tip="Flip left to right" k="Shift+H" onClick={() => flipFloat(false)}>Flip ↔</Btn>
          <Btn tip="Flip top to bottom" onClick={() => flipFloat(true)}>Flip ↕</Btn>
          <Btn tip="Clear what’s selected" k="Delete" onClick={clearDrawing}>Clear</Btn>
          <Act id="none">Let go</Act>
        </> : <>
          {canPaste() && <Act id="paste">Paste</Act>}
          <Act id="all">Select all</Act>
        </>}
      </>}
      {t === 'move' && <>
        <Btn tip="Flip left to right" onClick={() => flipFloat(false)}>Flip ↔</Btn>
        <Btn tip="Flip top to bottom" onClick={() => flipFloat(true)}>Flip ↕</Btn>
        {floatBox.value && <>
          <Btn tip="Put it back" k="Escape" onClick={() => { unsettle(); tool.value = 'brush'; }}>Put back</Btn>
          <Btn tip="Set it down" k="Enter" onClick={() => { settle(); tool.value = 'brush'; }}>Set down</Btn>
        </>}
      </>}
      {t === 'pick' && <span class="say">Touch the page to take its colour</span>}
      {t === 'text' && <TextStrip />}
      {t === 'camera' && <CameraStrip />}
    </div>
  );
}

// ── lettering

const TAIL_ARROWS: Record<Tail, string> = { sw: '↙', s: '↓', se: '↘', e: '→', ne: '↗', n: '↑', nw: '↖', w: '←', none: '·' };
const TAIL_NAMES: Record<Tail, string> = { sw: 'down left', s: 'down', se: 'down right', e: 'right', ne: 'up right', n: 'up', nw: 'up left', w: 'left', none: 'none' };

// where the strip has no room to say how lettering starts, it's said once when the tool is picked
let toldLettering = false;
effect(() => {
  if (tool.value !== 'text' || toldLettering) return;
  toldLettering = true;
  if (!matchMedia('(min-width: 1700px)').matches) untracked(() => say('Touch the page where the words go', 3200));
});

const BALLOONS: readonly Balloon[] = ['none', 'speech', 'thought', 'shout', 'whisper', 'caption'];
const BALLOON_NAMES: Record<Balloon, string> = { none: 'No balloon', speech: 'Speech', thought: 'Thought', shout: 'Shout', whisper: 'Whisper', caption: 'Caption' };
/** a little picture of each balloon */
function BalloonMark({ b }: { b: Balloon }) {
  const spikes = Array.from({ length: 16 }, (_, i) => { const u = (i / 16) * Math.PI * 2, k = i % 2 ? 1 : 1.35; return `${12 + Math.cos(u) * 8 * k},${10 + Math.sin(u) * 5.6 * k}`; }).join(' ');
  return (
    <svg class="balloonmark" width="24" height="20" viewBox="0 0 24 20" aria-hidden="true">
      {b === 'none' && <path d="M7 16 L12 4 L17 16 M9 11.6 H15" />}
      {(b === 'speech' || b === 'whisper') && <path class={b} d="M12 2 C19 2 22 5.2 22 8.6 C22 12 18.6 15 12 15 L6 18.6 L8.2 14.4 C4 13.4 2 11 2 8.6 C2 5.2 5 2 12 2 Z" />}
      {b === 'thought' && <><path d="M7 5 C7 2 11 1 13 3 C15 1 19 2 19 5 C22 5 23 9 20 10.5 C21 13 17 14.5 15 13 C13 15 8.6 15 8 12.6 C4.6 13 3 9.6 5 8.4 C3 7 4.4 4.4 7 5 Z" /><circle cx="5" cy="16" r="1.6" /><circle cx="2.6" cy="18.4" r="1" /></>}
      {b === 'shout' && <polygon points={spikes} />}
      {b === 'caption' && <rect x="2" y="5" width="20" height="10" />}
    </svg>
  );
}
function BalloonPop() {
  const o = lettering.value, set = (p: Partial<typeof o>) => { lettering.value = { ...lettering.peek(), ...p }; };
  const tails = o.balloon !== 'none' && o.balloon !== 'caption';
  return (
    <Pop id="balloon" side="below" title="Balloon" w={250}>
      <div class="balloons" role="radiogroup" aria-label="Balloon">
        {BALLOONS.map((b) => (
          <button type="button" key={b} role="radio" aria-checked={o.balloon === b} class={cx('btn', o.balloon === b && 'on')} onClick={() => set({ balloon: b })}>
            <BalloonMark b={b} /><span>{BALLOON_NAMES[b]}</span>
          </button>
        ))}
      </div>
      {tails && <>
        <h3>Tail</h3>
        <div class="compass" role="radiogroup" aria-label="Where the tail points">
          {(['nw', 'n', 'ne', 'w', 'none', 'e', 'sw', 's', 'se'] as const).map((t) => (
            <button type="button" key={t} role="radio" aria-checked={o.tail === t} aria-label={`Tail ${TAIL_NAMES[t]}`} data-tip={t === 'none' ? 'No tail' : `Points ${TAIL_NAMES[t]}`} class={cx('btn', o.tail === t && 'on')} onClick={() => set({ tail: t })}>{TAIL_ARROWS[t]}</button>
          ))}
        </div>
      </>}
      <p class="fine">Type the words, then set them: the balloon is drawn round them, and can be moved, sized and turned like anything picked up.</p>
    </Pop>
  );
}

function TextStrip() {
  const o = lettering.value, set = (p: Partial<typeof o>) => { lettering.value = { ...lettering.peek(), ...p }; };
  return <>
    <Seg label="Letters" v={o.font} set={(font) => set({ font })} opts={[['hand', 'Hand'], ['comic', 'Comic'], ['sans', 'Plain'], ['serif', 'Book']]} />
    <Slider label="Size" v={o.size} min={8} max={600} log def={72} show={(v) => String(Math.round(v))} set={(v) => set({ size: Math.round(v) })} />
    <Check label="Bold" v={o.bold} set={(bold) => set({ bold })} />
    <Check label="Outline" v={o.outline} set={(outline) => set({ outline })} />
    <Btn tip="A balloon round the words, and where its tail points" pop="balloon" cls="balloonbtn"><BalloonMark b={o.balloon} />{o.balloon === 'none' ? 'Balloon' : BALLOON_NAMES[o.balloon]}</Btn>
    <BalloonPop />
    <Reset show={!stock(lettering)} tip="Hand lettering, 72, plain, no balloon" onClick={() => restore(lettering)} />
    <span class="gap" />
    {typing.value ? <>
      <Btn tip="Put the words on the page" k="Ctrl+Enter" onClick={() => void placeText()}>Place</Btn>
      <Btn tip="Throw them away" k="Escape" onClick={cancelText}>Cancel</Btn>
    </> : floatBox.value ? <>
      <Btn tip="Put it back" k="Escape" onClick={unsettle}>Take back</Btn>
      <Btn tip="Set it down" k="Enter" onClick={settle}>Set down</Btn>
    </> : <span class="say roomy">Touch where the words go</span>}
  </>;
}

// ── the camera

const EASE_OPTS: readonly (readonly [Ease, string, string])[] = [
  ['smooth', 'Smooth', 'Eases away and eases in'], ['steady', 'Steady', 'The same speed all the way'],
  ['snap', 'Snap', 'Off fast, then settles'], ['cut', 'Cut', 'Stays put, then jumps'],
];
function CameraStrip() {
  const d = doc.value, f = frame.value, here = keyAt(d, f), keys = keysOf(d), last = here && keys.at(-1) === here;
  return <>
    {here ? <>
      {!last && <Seg label="On to the next key" v={here.ease} set={easeHere} opts={EASE_OPTS} />}
      <Slider label="Shake" v={here.shake} min={0} max={1} def={0} show={pct} set={shakeHere} />
      <Btn tip="Take this key away" k="Delete" onClick={dropKeyHere}>Remove key</Btn>
    </> : <Btn tip="Keep the camera where it is on this frame" onClick={keyHere}>Key here</Btn>}
    <Btn tip="Frame the whole page on this frame" onClick={wholeHere}>Whole page</Btn>
    {keys.length > 1 && <Btn tip="Take away every key" onClick={noCamera}>Clear</Btn>}
    <span class="gap" />
    {keys.length ? <Act id="through" on={through.value}>Look through</Act> : <span class="say">Frame the shot, then go to another frame and frame it again</span>}
  </>;
}
