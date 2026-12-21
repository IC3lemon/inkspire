// Time, laid out on the table. Every drawing is a little sheet; they overlap like a fanned stack, and
// the further apart two of them lie, the longer the first is held. The row you're working on is the
// big one. Frames are counted along a wooden rule with a brass slide on it: that's where you are.
import { effect, signal } from '@preact/signals';
import { useEffect, useLayoutEffect, useRef } from 'preact/hooks';
import { assets, decoded, patchClip, record, recording } from '../audio/audio.ts';
import { blockAt, blockStart, hexToRgb, trackLength, uid, type AudioClip, type Block, type Doc, type Layer } from '../core/doc.ts';
import {
  addDrawing, addLayer, changeHold, editLayer, goto, holdAll, moveBlocks, playPause, removeDrawings, reorderLayer, setBlockHold,
} from '../film.ts';
import { bring } from '../io/import.ts';
import { people } from '../net/room.ts';
import { clipFrames, commit, doc, frame, kind, layer, layerId, length, onion, panel, playing, prefs, range, restore, setPref, stock, through, toggle, tool } from '../state.ts';
import { dropPage, shiftPage } from '../comic.ts';
import { PanelsPop } from './comicpanels.tsx';
import { keysOf } from '../core/camera.ts';
import { retimeKey } from '../film.ts';
import { clockHour, dim, isNight, sunSide } from '../view.ts';
import { lightAt, type Light } from '../sun.ts';
import { Act, Btn, cx, Glyph, pct, Pop, px, Reset, Seg, Slider, Text } from './bits.tsx';
import { LayerPop } from './effects.tsx';
import { sprite } from './objects.ts';
import { fresh, thumb } from './thumbs.ts';

/** the rule, a resting row, a strip of sound, and the bit of table before frame 1 */
/** the camera's red */
const CAM = '#b5402a';
const RULER = 36, LOW = 25, TAPE = 34, PAD = 18;
const tall = () => (innerHeight < 640 ? 46 : 64);
/** where each row starts below the rule, and where the last one ends */
const tops = (ls: readonly Layer[], active: string): number[] => {
  const t = [0];
  for (const l of ls) t.push(t[t.length - 1] + (l.id === active ? tall() : LOW));
  return t;
};
/** the row at a height; ls.length = past the last */
const rowAt = (t: readonly number[], y: number): number => { let i = 0; while (i < t.length - 1 && y >= t[i + 1]) i++; return i; };
export const MIN_CELL = 5, MAX_CELL = 64;

/** what the pointer is doing to the sheet right now, for the drawing code */
const ghost = signal<{ at: number; w: number; layers: readonly string[] } | null>(null);
const over = signal<{ row: string; x: number } | null>(null);
const pickRow = (id: string) => { layerId.value = id; };

export function Timeline() {
  const p = prefs.value;
  return (
    <section class="timeline" aria-label="Timeline">
      <Transport />
      {p.timeline && <Rows />}
      {doc.value.layers.map((l) => <LayerPop key={l.id} l={l} rename={() => { panel.value = null; naming.value = l.id; }} />)}
      {doc.value.audio.map((a) => <TapePop key={a.id} a={a} />)}
    </section>
  );
}

// ── transport and what you can do to drawings

function Transport() {
  const f = frame.value, n = length.value, d = doc.value, r = range.value;
  const many = r && r.to > r.from, k = kind.value;
  if (k === 'drawing') return (
    <div class="transport">
      <div class="group">
        <button type="button" class="count" data-tip="Name and page" onClick={() => toggle('film')}><b>Drawing</b><span class="secs">{d.w} × {d.h}</span></button>
      </div>
      <span class="steps low"><Act id="undo">Undo</Act><Act id="redo">Redo</Act></span>
      <div class="group end">
        <span class="gap" />
        <Btn n={p().timeline ? 'fold' : 'unfold'} tip={p().timeline ? 'Put the layers away' : 'Lay the layers out'} onClick={() => setPref({ timeline: !p().timeline })} />
      </div>
    </div>
  );
  if (k === 'comic') return (
    <div class="transport">
      <div class="group">
        <button type="button" class="count" data-tip="Page, and how many there are" onClick={() => toggle('film')}>
          <span>Page</span><b>{f + 1}</b><span>/ {n}</span>
        </button>
      </div>
      <span class="steps low"><Act id="undo">Undo</Act><Act id="redo">Redo</Act></span>
      <div class="group mid">
        <Act id="new">New page</Act>
        <Act id="dup">Copy page</Act>
        <span class="stepper" role="group" aria-label="Move this page">
          <Btn n="minus" tip="Move this page earlier" off={f === 0} onClick={() => shiftPage(-1)} />
          <span data-tip="Move this page">Move</span>
          <Btn n="plus" tip="Move this page later" off={f >= n - 1} onClick={() => shiftPage(1)} />
        </span>
        <Btn tip="Take this page out" k="Shift+Delete" off={n <= 1} onClick={dropPage}>Remove</Btn>
      </div>
      <div class="group end">
        <Btn tip="Panel layouts, gutters and borders" pop="panels">Panels</Btn>
        <span class="gap" />
        <Btn n={p().timeline ? 'fold' : 'unfold'} tip={p().timeline ? 'Put the pages away' : 'Lay the pages out'} onClick={() => setPref({ timeline: !p().timeline })} />
      </div>
      <PanelsPop />
    </div>
  );
  return (
    <div class="transport">
      <div class="group">
        <Knob />
        <button type="button" class="count" data-tip="Frame, and how many there are" onClick={() => toggle('film')}>
          <b>{f + 1}</b><span>/ {n}</span><span class="secs">{(n / d.fps).toFixed(1)} s</span>
        </button>
      </div>
      <span class="steps low"><Act id="undo">Undo</Act><Act id="redo">Redo</Act></span>
      <div class="group mid">
        <Act id="new">New</Act>
        <Act id="dup">Duplicate</Act>
        <span class="stepper" role="group" aria-label="How long it's held">
          <Btn n="minus" tip="Hold shorter" k="-" onClick={() => changeHold(-1)} />
          <span data-tip="Frames this drawing is held">{many ? '·' : holdHere()}</span>
          <Btn n="plus" tip="Hold longer" k="=" onClick={() => changeHold(1)} />
        </span>
        <Btn tip={many ? 'Take these drawings out' : 'Take this drawing out'} k="Shift+Delete" onClick={removeDrawings}>Remove</Btn>
        {(many || clipFrames.value) && <span class="gap" />}
        {many && <Act id="copy">Copy</Act>}
        {clipFrames.value && <Act id="paste">Paste</Act>}
        {many && <>
          <Act id="repeat">Repeat</Act>
          <Act id="reverse">Reverse</Act>
          <span class="holds" data-tip="Frames per drawing">{[1, 2, 3].map((x) => <button type="button" key={x} class="btn" aria-label={`Put on ${x}s`} onClick={() => holdAll(x)}>{x}s</button>)}</span>
          <Btn tip={`Let go of ${r.to - r.from + 1} frames`} k="Escape" onClick={() => { range.value = null; }}>Let go</Btn>
        </>}
      </div>
      <div class="group end">
        <span class="split"><Act id="onion" on={onion.value.on}><span>Onion<span class="xs-hide"> skin</span></span></Act><button type="button" class="btn xs-hide" data-pop="onion" aria-label="Onion skin settings" data-tip="Onion skin settings" onClick={() => toggle('onion')}><Glyph n="unfold" /></button></span>
        <Btn tip="Go round and round" on={p().loop} cls="xs-hide" onClick={() => setPref({ loop: !p().loop })}>Loop</Btn>
        {keysOf(doc.value).length > 0 && <Act id="through" on={through.value}>Camera</Act>}
        <span class="gap xs-hide" />
        <Btn tip="Add sound" cls="sm-hide" onClick={pickSound}>Sound</Btn>
        <Btn tip={recording.value ? 'Stop recording' : 'Record your voice from here'} on={recording.value} cls={cx('sm-hide xs-hide', recording.value && 'rec')} onClick={() => void record(frame.peek() / doc.peek().fps)}>Voice</Btn>
        <Btn n={p().timeline ? 'fold' : 'unfold'} tip={p().timeline ? 'Put the drawings away' : 'Lay the drawings out'} onClick={() => setPref({ timeline: !p().timeline })} />
      </div>
      <OnionPop />
    </div>
  );
}

/** a knob: press to play, roll sideways to wind through the film by hand */
function Knob() {
  const ref = useRef<HTMLCanvasElement>(null), on = playing.value, night = isNight(), side = sunSide.value;
  useLayoutEffect(() => {
    const t = setTimeout(() => {
      const pic = sprite('knob', '#000000', false, night), cv = ref.current!;
      cv.width = pic.width;
      cv.height = pic.height;
      cv.getContext('2d')!.drawImage(pic, 0, 0);
    });
    return () => clearTimeout(t);
  }, [night, side]);
  const down = (e: PointerEvent) => {
    if (e.button) return;
    const el = e.currentTarget as HTMLElement, x0 = e.clientX, f0 = frame.peek();
    let wound = false;
    el.setPointerCapture(e.pointerId);
    el.onpointermove = (q) => {
      if (!wound && Math.abs(q.clientX - x0) < 6) return;
      if (!wound) playing.value = false;
      wound = true;
      const n = length.peek();
      goto((((f0 + Math.round((q.clientX - x0) / 7)) % n) + n) % n, true);
    };
    el.onpointerup = el.onpointercancel = (q) => {
      el.onpointermove = el.onpointerup = el.onpointercancel = null;
      if (!wound && q.type === 'pointerup') playPause();
    };
  };
  return (
    <button type="button" class="knob play" aria-label={on ? 'Pause' : 'Play'} data-tip={on ? 'Pause' : 'Play, or roll it'} data-key="Space" onPointerDown={down} onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') playPause(); }}>
      <canvas ref={ref} aria-hidden="true" />
      <svg viewBox="0 0 26 26" aria-hidden="true"><path d={on ? 'M8.2 7.200L11 7 11.200 19 8.400 19.200ZM14.900 7L17.700 7.200 17.800 19 15 19.200Z' : 'M9.400 6.800C13 8.900 16.500 10.900 19.600 13.100 16.300 15.200 12.900 17.300 9.600 19.300 9.200 15.200 9.200 11 9.400 6.800Z'} /></svg>
    </button>
  );
}
const p = () => prefs.value;
const holdHere = (): number => {
  const l = doc.value.layers.find((x) => x.id === layerId.value);
  return l ? (blockAt(l, frame.value).block?.hold ?? 1) : 1;
};

export function pickFiles(accept: string, multiple = true): void {
  const i = document.createElement('input');
  i.type = 'file';
  i.accept = accept;
  i.multiple = multiple;
  i.onchange = () => void bring([...(i.files ?? [])]);
  i.click();
}
const pickSound = () => pickFiles('audio/*,video/*,.mp3,.wav,.ogg,.m4a,.flac');

const LOOKS = ['before', 'after', 'opacity', 'falloff', 'tint'] as const;
function OnionPop() {
  const o = onion.value, set = (x: Partial<typeof o>) => { onion.value = { ...onion.peek(), on: true, ...x }; };
  return (
    <Pop id="onion" side="above" title="Onion skin" w={272}>
      <Slider label="Before" v={o.before} min={0} max={10} step={1} def={2} set={(v) => set({ before: v })} />
      <Slider label="After" v={o.after} min={0} max={10} step={1} def={1} set={(v) => set({ after: v })} />
      <Slider label="Strength" v={o.opacity} min={0.05} max={1} show={pct} def={0.5} set={(v) => set({ opacity: v })} />
      <Slider label="Fade with age" v={o.falloff} min={0} max={1} show={pct} def={0.5} set={(v) => set({ falloff: v })} />
      <Slider label="Red and blue" v={o.tint} min={0} max={1} show={pct} def={0.75} set={(v) => set({ tint: v })} />
      <footer><span /><Reset show={!stock(onion, LOOKS)} onClick={() => restore(onion, LOOKS)} /></footer>
    </Pop>
  );
}

// ── rows

function Rows() {
  const scroll = useRef<HTMLDivElement>(null), canvas = useRef<HTMLCanvasElement>(null);
  const d = doc.value, cell = prefs.value.cell, rows = [...d.layers].reverse(), on = layer.value.id;
  const h = RULER + tops(rows, on)[rows.length] + d.audio.length * TAPE;
  const tail = d.audio.reduce((m, a) => Math.max(m, (a.start + a.dur) * d.fps), 0);
  useEffect(() => wire(scroll.current!, canvas.current!), []);
  return (
    <div class="rows" ref={scroll} style={{ '--ruler': `${RULER}px`, '--tape': `${TAPE}px` }}>
      <div class="heads">
        <div class="corner"><Act id="layernew">+ Layer</Act></div>
        {rows.map((l, i) => <Head key={l.id} l={l} i={i} n={rows.length} />)}
        {d.audio.map((a) => <TapeHead key={a.id} a={a} />)}
      </div>
      <div class="field" style={{ width: `${PAD + (Math.max(length.value, Math.min(tail, length.value * 4)) + 18) * cell}px`, height: `${h}px` }}>
        <canvas ref={canvas} />
      </div>
    </div>
  );
}

const naming = signal<string | null>(null);
const lift = signal<{ id: string; to: number } | null>(null);

function Head({ l, i, n }: { l: Layer; i: number; n: number }) {
  const on = layerId.value === l.id, up = lift.value;
  const down = (e: PointerEvent) => {
    if ((e.target as Element).closest('button, input') || e.button) return;
    layerId.value = l.id;
    const el = e.currentTarget as HTMLElement, y0 = e.clientY;
    el.setPointerCapture(e.pointerId);
    let to = i;
    el.onpointermove = (q) => {
      if (!lift.peek() && Math.abs(q.clientY - y0) < 6) return;
      const t = tops([...doc.peek().layers].reverse(), layerId.peek());
      to = Math.min(n - 1, rowAt(t, t[i] + (t[i + 1] - t[i]) / 2 + q.clientY - y0));
      lift.value = { id: l.id, to };
    };
    el.onpointerup = el.onpointercancel = (q) => {
      el.onpointermove = el.onpointerup = el.onpointercancel = null;
      const moved = lift.peek() && to !== i && q.type === 'pointerup';
      lift.value = null;
      if (moved) reorderLayer(l.id, n - 1 - to);
    };
  };
  return (
    <div class={cx('head', on && 'on', !l.visible && 'off', up?.id === l.id && 'up', up && up.to === i && up.id !== l.id && 'drop')} style={{ '--h': px(on ? tall() : LOW) }} onPointerDown={down}>
      <Btn n={l.visible ? 'eye' : 'shut'} tip={l.visible ? 'Hide' : 'Show'} on={undefined} onClick={() => editLayer(l.id, { visible: !l.visible })} />
      {l.clip && <span class="clip" data-tip="Clipped to the layer below">↳</span>}
      {naming.value === l.id ? <Text auto label="Layer name" v={l.name} max={40} set={(name) => { naming.value = null; if (name !== l.name) editLayer(l.id, { name }); }} />
        : <span class="name" onDblClick={() => { naming.value = l.id; }}>{l.name}</span>}
      {l.fx.some((f) => f.on) && <span class="badge" data-tip="Has effects">fx</span>}
      {l.opacity < 1 && <span class="badge">{pct(l.opacity)}</span>}
      {l.locked && <span class="badge" data-tip="Locked"><Glyph n="lock" /></span>}
      <Btn n="more" tip="Layer settings" cls="more" pop={`layer:${l.id}`} />
    </div>
  );
}

function TapeHead({ a }: { a: AudioClip }) {
  void decoded.value;
  return (
    <div class={cx('head tape', a.muted && 'off')} style={{ '--h': px(TAPE) }}>
      <Btn n={a.muted ? 'shut' : 'eye'} tip={a.muted ? 'Unmute' : 'Mute'} onClick={() => patchClip(a.id, { muted: !a.muted })} />
      <span class="name">{a.name}</span>
      <Btn n="more" tip="Sound settings" cls="more" pop={`tape:${a.id}`} />
    </div>
  );
}

function TapePop({ a }: { a: AudioClip }) {
  return (
    <Pop id={`tape:${a.id}`} side="above" title="Sound" w={264}>
      <Slider label="Volume" v={a.gain} min={0} max={2} def={1} show={pct} set={(v) => patchClip(a.id, { gain: v }, 'gain' + a.id)} />
      <Slider label="Starts at" v={a.start * doc.value.fps} min={0} max={Math.max(48, length.value)} step={1} show={(v) => `${Math.round(v) + 1}`} set={(v) => patchClip(a.id, { start: v / doc.peek().fps }, 'start' + a.id)} />
      <footer><button type="button" class="link danger" onClick={() => { const x = doc.peek(); commit({ ...x, audio: x.audio.filter((k) => k.id !== a.id) }); panel.value = null; }}>Remove sound</button></footer>
    </Pop>
  );
}

export function FpsSeg() {
  return <Seg label="Frames per second" v={doc.value.fps} set={(fps) => commit({ ...doc.peek(), fps })} opts={[[8, '8'], [12, '12'], [15, '15'], [24, '24'], [30, '30'], [60, '60']]} />;
}

// ── the sheet itself: one canvas the size of the window, redrawn when anything it shows changes

interface Ink { ink: string; red: string; blue: string; line: string; cast: string; night: boolean; sun: Light }
let ink: Ink;
const readInk = () => {
  const c = getComputedStyle(document.documentElement), v = (n: string) => c.getPropertyValue('--' + n).trim();
  ink = { ink: v('ink'), red: v('red'), blue: v('blue'), line: v('line-c'), cast: v('cast'), night: isNight(), sun: lightAt(clockHour(), dim.peek()) };
};

const FONT = "'Inkspire Lettering', system-ui, sans-serif";
const beatOf = (fps: number): number => (fps % 2 ? Math.round(fps / 3) || 1 : fps / 2);

const STICK = 24;
/** how a sheet happens to have landed, always the same for the same drawing */
const askew = (id: string): number => {
  let h = 0;
  for (let i = 0; i < id.length; i++) h = (h * 31 + id.charCodeAt(i)) | 0;
  return (((h >>> 0) % 1000) / 1000 - 0.5) * 0.075;
};

function wire(box: HTMLDivElement, cv: HTMLCanvasElement): () => void {
  const g = cv.getContext('2d')!;
  /** a soft shadow under something lying on the desk, falling away from the light. lift: how far off the desk it is */
  const castShadow = (x: number, y: number, w: number, h: number, lift: number) => {
    const s = ink.sun, dx = s.x * 0.5 * lift, dy = s.y * 0.5 * lift, b = s.blur * 0.35 * lift, a = g.globalAlpha;
    g.fillStyle = ink.cast;
    g.globalAlpha = a * 0.5; g.fillRect(x + dx * 0.6, y + dy * 0.6, w, h);
    g.globalAlpha = a * 0.4; g.fillRect(x + dx - b / 2, y + dy - b / 2, w + b, h + b);
    g.globalAlpha = a * 0.25; g.fillRect(x + dx * 1.2 - b, y + dy * 1.2 - b, w + 2 * b, h + 2 * b);
    g.globalAlpha = a;
  };
  let W = 0, H = 0, raf = 0;
  const cw = () => prefs.peek().cell;
  const rows = () => [...doc.peek().layers].reverse();
  const bigSheet = (): [number, number] => {
    const d = doc.peek(), h = tall() - 17;
    return [Math.round(h * Math.max(0.56, Math.min(1.8, d.w / d.h))), h];
  };
  /** how far right of the last frame the next drawing's place is, px */
  const beyond = (l: Layer): number => {
    const last = l.track[l.track.length - 1];
    return last.cel ? Math.max(0, bigSheet()[0] - last.hold * cw()) + 7 : 4;
  };

  const draw = () => {
    raf = 0;
    const d = doc.peek(), c = cw(), sx = box.scrollLeft - PAD, sy = box.scrollTop, r = devicePixelRatio, n = length.peek(), now = frame.peek();
    const active = layer.peek().id, ls = rows(), t = tops(ls, active), sel = range.peek(), at = over.peek(), play = playing.peek();
    if (cv.width !== Math.round(W * r) || cv.height !== Math.round(H * r)) {
      cv.width = Math.round(W * r);
      cv.height = Math.round(H * r);
    }
    g.setTransform(r, 0, 0, r, 0, 0);
    g.clearRect(0, 0, W, H);
    const X = (f: number) => f * c - sx, Y = (i: number) => RULER + t[i] - sy, ai = ls.findIndex((l) => l.id === active);
    const bottom = Math.min(H, Y(ls.length) + d.audio.length * TAPE), paper = d.paper.colour;

    g.save();
    g.beginPath();
    g.rect(0, RULER, W, H - RULER);
    g.clip();
    ls.forEach((l, i) => { if (i !== ai) resting(l, X, Y(i), c, n, paper, d); });
    d.audio.forEach((a, i) => drawTape(a, Y(ls.length) + i * TAPE, c, sx, d.fps));

    // the hair on the slide runs down across everything
    g.fillStyle = ink.red;
    g.globalAlpha = 0.75;
    g.fillRect(X(now) + c / 2 - 0.6, RULER, 1.2, bottom - RULER);
    g.globalAlpha = 1;

    working(ls[ai], X, Y(ai), c, n, now, play, at?.row === active ? at.x : -1, paper, d);

    if (sel) {
      const ids = sel.layers.map((id) => ls.findIndex((l) => l.id === id)).filter((i) => i >= 0), a = Math.min(...ids), b = Math.max(...ids);
      const x = X(sel.from), y = Y(a), w = (sel.to - sel.from + 1) * c, h = Y(b + 1) - y;
      g.fillStyle = g.strokeStyle = ink.blue;
      g.globalAlpha = 0.17;
      g.fillRect(x, y + 1, w, h - 2);
      g.globalAlpha = 1;
      // ringed in blue pencil
      g.lineWidth = 1.8;
      g.lineCap = 'round';
      g.beginPath();
      g.moveTo(x + 7, y + 1.5);
      g.lineTo(x + w - 2, y + 0.5);
      g.quadraticCurveTo(x + w + 1, y + 1, x + w, y + 6);
      g.lineTo(x + w - 1, y + h - 5);
      g.quadraticCurveTo(x + w - 1, y + h - 1, x + w - 6, y + h - 1.5);
      g.lineTo(x + 4, y + h - 0.5);
      g.quadraticCurveTo(x, y + h - 1, x + 0.5, y + h - 6);
      g.lineTo(x - 0.5, y + 5);
      g.quadraticCurveTo(x, y + 0.5, x + 12, y + 2.5);
      g.stroke();
    }
    const gh = ghost.peek();
    if (gh) {
      const ids = gh.layers.map((id) => ls.findIndex((l) => l.id === id)), y = Y(Math.min(...ids)), h = Y(Math.max(...ids) + 1) - y;
      g.fillStyle = ink.blue;
      g.globalAlpha = 0.24;
      g.fillRect(X(gh.at), y, gh.w * c, h);
      g.globalAlpha = 1;
      g.fillRect(X(gh.at) - 1.5, y, 3, h);
    }
    for (const q of people.value) {
      const i = ls.findIndex((l) => l.id === q.layer);
      if (i < 0) continue;
      g.strokeStyle = q.colour;
      g.lineWidth = 2;
      g.beginPath();
      g.moveTo(X(q.frame) + 1, Y(i + 1) - 3);
      g.lineTo(X(q.frame + 1) - 1, Y(i + 1) - 3.5);
      g.stroke();
    }
    g.restore();
    rule(X, c, n, now, Math.floor(sx / c), Math.ceil((sx + W) / c), beatOf(d.fps), d.fps, play);
  };

  const rule = (X: (f: number) => number, c: number, n: number, now: number, f0: number, f1: number, beat: number, fps: number, play: boolean) => {
    const y = 4, x0 = Math.max(-40, X(0) - 11);
    castShadow(x0, y, W + 60, STICK, 0.55);
    g.save();
    g.beginPath();
    g.roundRect(x0, y, W + 60, STICK, 3);
    g.clip();
    // a clear plastic rule: the light comes through it, and its cut edge is green
    g.clearRect(x0, y, W + 60, STICK);
    g.fillStyle = ink.night ? 'rgb(150 170 205 / 0.13)' : 'rgb(255 255 252 / 0.5)';
    g.fillRect(x0, y, W + 60, STICK);
    g.fillStyle = ink.night ? 'rgb(120 175 170 / 0.16)' : 'rgb(140 196 190 / 0.32)';
    g.fillRect(x0, y + STICK - 4, W + 60, 4);
    g.fillStyle = ink.night ? 'rgb(255 255 255 / 0.12)' : 'rgb(255 255 255 / 0.8)';
    g.fillRect(x0, y + 1, W + 60, 1);
    const step = [1, 2, beat, fps, fps * 2, fps * 5, fps * 10, fps * 30].find((k) => k * c >= (k < beat ? 26 : 38)) ?? fps * 60;
    g.font = `14px ${FONT}`;
    g.textBaseline = 'middle';
    g.textAlign = 'center';
    g.fillStyle = ink.ink;
    for (let f = Math.max(0, f0 - 1); f <= f1; f++) {
      const x = X(f), long = f % fps === 0 ? 10 : f % beat === 0 ? 7 : 4;
      if (c >= 7 || f % beat === 0) { g.globalAlpha = f > n ? 0.4 : 0.85; g.fillRect(x - 0.5, y + STICK - long, 1, long); }
      // counted the way a timing sheet is: frame 1 first, and labels on the beat
      if (step === 1 || (f + 1) % step === 0 || f === 0) { g.globalAlpha = f < n ? 0.92 : 0.4; g.fillText(String(f + 1), x + c / 2, y + 9.5); }
    }
    g.globalAlpha = 1;
    g.restore();
    g.strokeStyle = ink.night ? 'rgb(170 205 215 / 0.35)' : 'rgb(64 110 118 / 0.5)';
    g.lineWidth = 1;
    g.beginPath();
    g.roundRect(x0, y, W + 60, STICK, 3);
    g.stroke();

    // how far the onion skin reaches, in red and blue pencil under the rule
    if (onion.peek().on && !play) {
      const [b0, a1] = reach(), arm = (xa: number, xb: number, col: string) => {
        g.strokeStyle = g.fillStyle = col;
        g.lineWidth = 2;
        g.lineCap = 'round';
        g.beginPath();
        g.moveTo(xa, RULER - 3.5);
        g.quadraticCurveTo((xa + xb) / 2, RULER - 2.3, xb, RULER - 3.8);
        g.stroke();
        g.beginPath();
        g.arc(xb, RULER - 4, 3.6, 0, 7);
        g.fill();
      };
      arm(X(now), X(b0), ink.red);
      arm(X(now + 1), X(a1), ink.blue);
    }
    for (const q of people.value) { g.fillStyle = q.colour; g.fillRect(X(q.frame), y + STICK - 3, Math.max(3, c), 3); }

    // the camera's keys, in red pencil along the top of the rule: a line where it's moving, a gap where it cuts
    const keys = keysOf(doc.peek());
    if (keys.length) {
      g.strokeStyle = g.fillStyle = CAM;
      g.lineWidth = 1.4;
      g.lineCap = 'round';
      for (let i = 0; i < keys.length - 1; i++) {
        if (keys[i].ease === 'cut') continue;
        g.beginPath();
        g.moveTo(X(keys[i].f) + c / 2 + 5, y + 4.5);
        g.lineTo(X(keys[i + 1].f) + c / 2 - 5, y + 4.5);
        g.stroke();
      }
      for (const k of keys) {
        const kx = X(k.f) + c / 2;
        g.beginPath();
        g.moveTo(kx, y); g.lineTo(kx + 4.5, y + 4.5); g.lineTo(kx, y + 9); g.lineTo(kx - 4.5, y + 4.5);
        g.closePath();
        g.globalAlpha = k.f >= n ? 0.45 : 1;
        g.fill();
        if (k.shake) { g.beginPath(); g.moveTo(kx + 6, y + 2); g.lineTo(kx + 8, y + 4.5); g.lineTo(kx + 6, y + 7); g.stroke(); }
        g.globalAlpha = 1;
      }
    }

    // the slide: a window in a frame
    const text = String(now + 1);
    g.font = `17px ${FONT}`;
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    const w = Math.max(c + 2, g.measureText(text).width + 14, 26), x = X(now) + c / 2 - w / 2;
    castShadow(x, 2, w, STICK + 4, 1.1);
    g.fillStyle = ink.night ? '#d3c8ae' : '#fdfaf1';
    g.fillRect(x, 2, w, STICK + 4);
    g.fillStyle = ink.night ? '#97503d' : '#c45c44';
    g.fillRect(x, 2, w, 3);
    g.fillRect(x, STICK + 3, w, 3);
    g.strokeStyle = ink.line;
    g.lineWidth = 1.1;
    g.beginPath();
    g.roundRect(x, 2, w, STICK + 4, 2);
    g.stroke();
    g.fillStyle = '#98200f';
    g.fillText(text, x + w / 2, 4 + STICK / 2);
  };

  /** one sheet on the table. up = 1: pulled up out of the fan, still in its place */
  const sheet = (x: number, mid: number, w: number, h: number, turn: number, up: number, b: Block, paper: string, d: Doc) => {
    g.save();
    g.translate(x, mid - up * 9 + turn * 34 * (1 - up));
    g.rotate(turn * (1 - up * 0.8));
    const y = -h / 2;
    castShadow(0, y, w, h, 1 + up * 1.3);
    g.fillStyle = paper;
    g.fillRect(0, y, w, h);
    const pic = thumb(d.cels.get(b.cel!)!, d);
    if (pic) { g.imageSmoothingQuality = 'high'; g.drawImage(pic, 1.5, y + 1.5, w - 3, h - 3); }
    if (ink.night) { g.fillStyle = 'rgb(30 34 30 / 0.2)'; g.fillRect(0, y, w, h); }
    g.strokeStyle = ink.line;
    g.lineWidth = 0.9;
    g.strokeRect(0, y, w, h);
    g.restore();
  };
  /** a pencil line for as long as a drawing stays up */
  const held = (x0: number, x1: number, y: number, dots: boolean) => {
    if (x1 - x0 < 9) return;
    const was = g.globalAlpha;
    g.globalAlpha = was * 0.55;
    g.strokeStyle = ink.ink;
    g.lineWidth = 1.3;
    g.lineCap = 'round';
    g.setLineDash(dots ? [1, 5] : []);
    g.beginPath();
    g.moveTo(x0, y);
    g.quadraticCurveTo((x0 + x1) / 2, y + 1.2, x1, y - 0.4);
    g.stroke();
    g.setLineDash([]);
    if (!dots) { g.beginPath(); g.moveTo(x1, y - 3.5); g.lineTo(x1 + 0.4, y + 3.5); g.stroke(); }
    g.globalAlpha = was;
  };
  /** nothing drawn here: a cross, as on a timing sheet */
  const none = (x: number, y: number, q: number) => {
    const was = g.globalAlpha;
    g.globalAlpha = was * 0.6;
    g.strokeStyle = ink.ink;
    g.lineWidth = 1.3;
    g.lineCap = 'round';
    g.beginPath();
    g.moveTo(x - q, y - q); g.lineTo(x + q, y + q);
    g.moveTo(x + q, y - q * 1.1); g.lineTo(x - q, y + q);
    g.stroke();
    g.globalAlpha = was;
  };

  const resting = (l: Layer, X: (f: number) => number, y: number, c: number, n: number, paper: string, d: Doc) => {
    if (y > H || y + LOW < RULER) return;
    const h = LOW - 9, w = Math.round(h * Math.max(0.6, Math.min(1.8, d.w / d.h))), m = y + LOW / 2 - 1;
    let s = 0;
    g.globalAlpha = l.visible ? 0.94 : 0.32;
    for (const b of l.track) {
      const x = X(s), x1 = X(s + b.hold);
      s += b.hold;
      if (x > W) break;
      if (x1 + w < 0) continue;
      if (!b.cel) { none(x + c / 2, m, Math.min(3, c / 4)); continue; }
      sheet(x + 1, m, w, h, askew(b.id), 0, b, paper, d);
      held(x + w + 5, x1 - 4, m, false);
    }
    const last = l.track[l.track.length - 1];
    s = trackLength(l);
    if (last.cel && s < n) held(Math.max(X(s), X(s - last.hold) + w) + 5, X(n) - 3, m, true);
    g.globalAlpha = 1;
  };

  const working = (l: Layer, X: (f: number) => number, y: number, c: number, n: number, now: number, play: boolean, hot: number, paper: string, d: Doc) => {
    const [w, h] = bigSheet(), m = y + tall() / 2 + 4, dark = hexToRgb(paper).reduce((a, v) => a + v, 0) < 330, end = l.track[l.track.length - 1];
    if (y > H || y + tall() < RULER) return;
    const show = l.visible ? 1 : 0.4;
    const one = (b: Block, s: number, num: number, up: number) => {
      const x = X(s);
      g.globalAlpha = show;
      if (!b.cel) {
        if (c >= 7 || up) none(x + c / 2, m, Math.min(4.5, c / 4));
        if (up) {
          g.strokeStyle = ink.red;
          g.lineWidth = 1.5;
          g.beginPath();
          g.ellipse(x + c / 2, m, Math.max(7, Math.min(13, c * 0.6)), 12, 0.1, 0.2, 6.7);
          g.stroke();
        }
        return;
      }
      sheet(x + 0.5, m, w, h, askew(b.id), up, b, paper, d);
      if (b.hold * c > w + 9) held(x + w + 5, x + b.hold * c - 4, m, false);
      if (c < 14 && !up) return;
      g.font = `${up ? 16 : 13}px ${FONT}`;
      g.textAlign = 'left';
      g.textBaseline = 'middle';
      g.fillStyle = up ? '#b32c18' : dark ? '#e9e5dc' : '#332c25';
      g.fillText(String(num), x + 4 + up, m - h / 2 + 9 - up * 8);
    };
    let s = 0, num = 0;
    for (const b of l.track) {
      if (b.cel) num++;
      const x = X(s);
      if (x > W) break;
      if (x + Math.max(w, b.hold * c) + 8 > 0) one(b, s, num, now >= s && (now < s + b.hold || b === end) ? 1 : 0);
      s += b.hold;
    }
    // the last drawing stays up until the film ends
    s = trackLength(l);
    const next = X(s) + beyond(l);
    g.globalAlpha = show;
    if (end.cel && s < n) held(next + (play ? 0 : w + 8), X(n) - 3, m, true);
    if (!play && next < W) {
      // where the next drawing would go
      g.globalAlpha = hot >= next && hot < next + w ? 1 : 0.5;
      g.strokeStyle = ink.ink;
      g.lineWidth = 1.2;
      g.lineCap = 'round';
      g.setLineDash([5, 5]);
      g.strokeRect(next + 1, m - h / 2 + 1, w - 2, h - 2);
      g.setLineDash([]);
      const mx = next + w / 2;
      g.lineWidth = 1.6;
      g.beginPath();
      g.moveTo(mx - 6, m + 0.4); g.lineTo(mx + 6, m - 0.3);
      g.moveTo(mx + 0.3, m - 6); g.lineTo(mx - 0.2, m + 6);
      g.stroke();
    }
    g.globalAlpha = 1;
  };

  const drawTape = (a: AudioClip, y: number, c: number, sx: number, fps: number) => {
    const ps = c * fps, x0 = a.start * ps - sx, w = a.dur * ps, m = y + TAPE / 2 - 1, pk = assets.get(a.asset)?.peaks, h = TAPE - 8;
    if (x0 > W || x0 + w < 0) return;
    g.globalAlpha = a.muted ? 0.4 : 1;
    // brown paper tape, torn off at both ends
    const left = Math.max(x0, -20), right = Math.min(x0 + w, W + 20);
    const shape = (o: number) => {
      g.beginPath();
      g.moveTo(left, y + 3 + o);
      g.lineTo(right, y + 3 + o);
      for (let k = 1; k <= 5; k++) g.lineTo(right - (k % 2 ? 3 : 0.5), y + 3 + o + (h * k) / 5);
      g.lineTo(left, y + 3 + h + o);
      for (let k = 4; k >= 1; k--) g.lineTo(left + (k % 2 ? 3 : 0.5), y + 3 + o + (h * k) / 5);
      g.closePath();
      g.fill();
    };
    const a0 = g.globalAlpha;
    g.fillStyle = ink.cast;
    g.globalAlpha = a0 * 0.6;
    for (const k of [0.35, 0.7]) { g.save(); g.translate(ink.sun.x * k, ink.sun.y * k); shape(0); g.restore(); }
    g.globalAlpha = a0;
    g.fillStyle = ink.night ? 'rgb(143 118 84 / 0.94)' : 'rgb(228 203 154 / 0.9)';
    shape(0);
    g.strokeStyle = ink.line;
    g.lineWidth = 1;
    g.stroke();
    if (pk?.length) {
      g.strokeStyle = ink.night ? '#2c2418' : '#5b4731';
      g.lineWidth = 1.1;
      g.lineCap = 'round';
      g.beginPath();
      const from = Math.max(2, Math.floor(x0) + 4), to = Math.min(W, x0 + w - 4), per = 100 / ps;
      for (let x = from; x < to; x += 2.5) {
        const q = (x - x0) * per + a.trim * 100;
        let v = 0;
        for (let k = Math.floor(q), e = Math.max(k + 1, q + per * 2.5); k < e && k < pk.length; k++) v = Math.max(v, pk[k]);
        const hh = Math.max(0.6, Math.min(1, v * a.gain) * (h - 8) / 2);
        g.moveTo(x, m - hh);
        g.lineTo(x + 0.7, m + hh);
      }
      g.stroke();
    }
    g.globalAlpha = 1;
  };

  /** how far the onion skin reaches on this layer: [first frame behind, end frame ahead] */
  const reach = (): [number, number] => {
    const l = doc.peek().layers.find((x) => x.id === layerId.peek())!, o = onion.peek(), { i, start, block } = blockAt(l, frame.peek());
    let b = start, a = start + (block?.hold ?? 1), k = i - 1;
    for (let n = 0; n < o.before && k >= 0; k--) { b -= l.track[k].hold; if (l.track[k].cel) n++; }
    k = i + 1;
    for (let n = 0; n < o.after && k < l.track.length; k++) { a += l.track[k].hold; if (l.track[k].cel) n++; }
    return [o.before ? b : frame.peek(), o.after ? Math.max(a, frame.peek() + 1) : frame.peek() + 1];
  };

  const ask = () => { raf ||= requestAnimationFrame(draw); };
  const size = new ResizeObserver(() => {
    const r = box.getBoundingClientRect(), heads = box.firstElementChild!.getBoundingClientRect().width;
    W = Math.max(50, box.clientWidth - heads);
    H = Math.max(RULER, Math.min(box.clientHeight, r.height));
    cv.style.width = `${W}px`;
    cv.style.height = `${H}px`;
    ask();
  });
  size.observe(box);

  // ── hands

  type Spot = { zone: 'ruler' | 'row' | 'tape' | 'none'; f: number; x: number; l?: Layer; b?: Block; s?: number; tape?: AudioClip; edge?: boolean; add?: boolean; knob?: 'before' | 'after'; key?: string };
  const spot = (e: { clientX: number; clientY: number }): Spot => {
    const r = cv.getBoundingClientRect(), c = cw(), x = e.clientX - r.left, y = e.clientY - r.top, f = (x + box.scrollLeft - PAD) / c, d = doc.peek(), ls = rows();
    if (y < RULER) {
      // with the camera in hand, its keys can be slid along the rule
      if (tool.peek() === 'camera' && y < 20) {
        const k = keysOf(d).find((k) => Math.abs((k.f + 0.5) * c - f * c) < Math.max(7, c / 2));
        if (k) return { zone: 'ruler', f, x, key: k.id };
      }
      if (onion.peek().on && y > RULER - 11) {
        const [b, a] = reach();
        if (Math.abs(a * c - f * c) < 8) return { zone: 'ruler', f, x, knob: 'after' };
        if (Math.abs(b * c - f * c) < 8) return { zone: 'ruler', f, x, knob: 'before' };
      }
      return { zone: 'ruler', f, x };
    }
    const yy = y - RULER + box.scrollTop, t = tops(ls, layerId.peek()), i = rowAt(t, yy), l = ls[i];
    if (l) {
      let s = 0;
      for (const b of l.track) {
        if (f < s + b.hold) {
          const edge = (s + b.hold - f) * c < 6 && c >= 9;
          return { zone: 'row', f, x, l, b, s, edge };
        }
        s += b.hold;
      }
      // just past the end still grabs the last drawing's edge
      const last = l.track[l.track.length - 1], past = (f - s) * c;
      if (past < 4) return { zone: 'row', f, x, l, b: last, s: s - last.hold, edge: true };
      if (l.id === layerId.peek()) {
        // its sheet reaches further than its frames do; then comes the place for the next one
        const free = beyond(l);
        if (past < free) return { zone: 'row', f: s - 0.5, x, l, b: last, s: s - last.hold };
        if (past < free + bigSheet()[0]) return { zone: 'row', f, x, l, add: true };
      }
      return { zone: 'row', f, x, l };
    }
    const a = d.audio[Math.floor((yy - t[ls.length]) / TAPE)];
    return a ? { zone: 'tape', f, x, tape: a } : { zone: 'none', f, x };
  };

  let drag: { move: (e: PointerEvent) => void; up?: (e: PointerEvent) => void } | null = null;
  let hold = 0; // long-press timer
  let picking = false;
  const clampF = (f: number) => Math.max(0, Math.floor(f));

  const pick = (from: Spot, e: PointerEvent): typeof drag => {
    const ls = rows(), a = ls.findIndex((l) => l.id === from.l!.id), f0 = clampF(from.f), x0 = e.clientX, y0 = e.clientY;
    let moved = false;
    return {
      move(q) {
        if (!moved && Math.hypot(q.clientX - x0, q.clientY - y0) < 5) return;
        moved = true;
        const r = cv.getBoundingClientRect(), f1 = clampF((q.clientX - r.left + box.scrollLeft - PAD) / cw());
        const b = Math.min(ls.length - 1, rowAt(tops(ls, layerId.peek()), q.clientY - r.top - RULER + box.scrollTop));
        const layers = ls.slice(Math.min(a, b), Math.max(a, b) + 1);
        // picks whole drawings, never half a hold
        let lo = Math.min(f0, f1), hi = Math.max(f0, f1);
        const main = ls[a], s = blockAt(main, lo), t = blockAt(main, hi);
        if (lo < trackLength(main)) lo = s.start;
        hi = Math.min(length.peek() - 1, hi < trackLength(main) ? t.start + t.block!.hold - 1 : hi);
        if (lo > hi) return;
        range.value = { layers: layers.map((l) => l.id), from: lo, to: hi };
        goto(Math.min(f1, length.peek() - 1));
        if (q.clientX > r.right - 24) box.scrollLeft += 14;
        else if (q.clientX < r.left + 24) box.scrollLeft -= 14;
      },
    };
  };

  const down = (e: PointerEvent) => {
    if (e.button === 1) {
      e.preventDefault();
      let x = e.clientX;
      cv.setPointerCapture(e.pointerId);
      drag = { move(q) { box.scrollLeft -= q.clientX - x; x = q.clientX; } };
      return;
    }
    if (e.button === 2) return;
    const s = spot(e), c = cw(), touch = e.pointerType === 'touch';
    playing.value = false;
    panel.value = null;
    if (s.zone === 'ruler') {
      cv.setPointerCapture(e.pointerId);
      if (s.key) {
        const id = s.key;
        drag = {
          move(q) {
            const to = Math.max(0, Math.floor(spot({ clientX: q.clientX, clientY: 0 }).f));
            const k = keysOf(doc.peek()).find((k) => k.id === id);
            if (k && k.f !== to && !keysOf(doc.peek()).some((o) => o.f === to)) { retimeKey(id, to); goto(to); }
          },
        };
        const k = keysOf(doc.peek()).find((k) => k.id === id);
        if (k) goto(k.f);
        return;
      }
      if (s.knob) {
        const side = s.knob;
        drag = {
          move(q) {
            const l = doc.peek().layers.find((x) => x.id === layerId.peek())!, f = spot({ clientX: q.clientX, clientY: 0 }).f, { i } = blockAt(l, frame.peek());
            let n = 0;
            if (side === 'before') { for (let k = i - 1; k >= 0; k--) if (blockStart(l, k) + l.track[k].hold / 2 > f && l.track[k].cel) n++; }
            else for (let k = i + 1; k < l.track.length; k++) if (blockStart(l, k) + l.track[k].hold / 2 < f && l.track[k].cel) n++;
            onion.value = { ...onion.peek(), [side]: n };
          },
        };
        return;
      }
      const go = (q: PointerEvent) => {
        const r = cv.getBoundingClientRect();
        goto(Math.max(0, Math.min(length.peek() - 1, Math.floor((q.clientX - r.left + box.scrollLeft - PAD) / cw()))), true);
        if (q.clientX > r.right - 20) box.scrollLeft += 10;
        else if (q.clientX < r.left + 20) box.scrollLeft -= 10;
      };
      go(e);
      drag = { move: go };
      return;
    }
    if (s.zone === 'tape') {
      cv.setPointerCapture(e.pointerId);
      const a = s.tape!, fps = doc.peek().fps, f = s.f / fps, near = 7 / (c * fps);
      const left = Math.abs(f - a.start) < near, right = Math.abs(f - a.start - a.dur) < near;
      if (!left && !right && (f < a.start || f > a.start + a.dur)) return;
      const full = assets.get(a.asset)?.buffer?.duration ?? a.trim + a.dur, snap = (t: number) => Math.round(t * fps) / fps;
      drag = {
        move(q) {
          const dt = (q.clientX - e.clientX) / (cw() * fps);
          if (right) patchClip(a.id, { dur: Math.max(0.05, Math.min(full - a.trim, snap(a.start + a.dur + dt) - a.start)) }, 'tape' + a.id);
          else if (left) {
            const t = Math.max(a.start - a.trim, Math.min(a.start + a.dur - 0.05, snap(a.start + dt)));
            patchClip(a.id, { start: t, trim: a.trim + t - a.start, dur: a.dur - (t - a.start) }, 'tape' + a.id);
          } else patchClip(a.id, { start: snap(a.start + dt) }, 'tape' + a.id);
        },
      };
      return;
    }
    if (s.zone !== 'row') return;
    const l = s.l!;

    if (s.add) {
      goto(trackLength(l) - 1);
      addDrawing();
      return;
    }
    const r = range.peek(), f = clampF(s.f);
    const inRange = r && r.layers.includes(l.id) && f >= r.from && f <= r.to;

    if (s.edge && !touch) {
      cv.setPointerCapture(e.pointerId);
      const id = s.b!.id, start = s.s!, key = uid();
      pickRow(l.id);
      drag = { move(q) { setBlockHold(l.id, id, Math.max(1, Math.round(spot({ clientX: q.clientX, clientY: 0 }).f - start)), key); } };
      return;
    }
    if (inRange) {
      cv.setPointerCapture(e.pointerId);
      const grab = s.f - r.from, w = r.to - r.from + 1;
      let to: number | null = null;
      drag = {
        move(q) {
          if (to === null && Math.abs(q.clientX - e.clientX) < 5) return;
          to = spot({ clientX: q.clientX, clientY: 0 }).f - grab;
          // land where moveBlocks will really put it
          const row = doc.peek().layers.find((x) => x.id === r.layers[0])!;
          let t = 0, acc = 0;
          for (const b of row.track) {
            const mine = t >= r.from && t <= r.to;
            t += b.hold;
            if (mine) continue;
            if (acc + b.hold / 2 < to) acc += b.hold; else break;
          }
          ghost.value = { at: acc, w, layers: r.layers };
        },
        up() {
          ghost.value = null;
          if (to === null) { range.value = null; goto(Math.min(f, length.peek() - 1), true); } else moveBlocks(r, to);
        },
      };
      return;
    }
    const was = l.id === layerId.peek() && s.b && frame.peek() >= s.s! && frame.peek() < s.s! + s.b.hold;
    if (e.shiftKey) {
      const a = Math.min(frame.peek(), f), b = Math.max(frame.peek(), f), ls = rows();
      const i = ls.findIndex((x) => x.id === layerId.peek()), j = ls.indexOf(l), A = blockAt(l, a), B = blockAt(l, b);
      range.value = { layers: ls.slice(Math.min(i, j), Math.max(i, j) + 1).map((x) => x.id), from: A.start, to: Math.min(length.peek() - 1, B.start + B.block!.hold - 1) };
      return;
    }
    const tap = () => {
      pickRow(l.id);
      goto(Math.min(f, length.peek() - 1), true);
      // a second tap on the drawing you're already on takes hold of it
      range.value = was && !r ? { layers: [l.id], from: s.s!, to: s.s! + s.b!.hold - 1 } : null;
    };
    if (touch) {
      // a finger scrolls; resting it first picks
      const x = e.clientX, y = e.clientY;
      let gone = false;
      hold = window.setTimeout(() => {
        if (gone) return;
        cv.setPointerCapture(e.pointerId);
        tap();
        range.value = s.b ? { layers: [l.id], from: s.s!, to: s.s! + s.b.hold - 1 } : null;
        drag = pick(s, e);
        picking = true;
        navigator.vibrate?.(8);
      }, 320);
      drag = { move(q) { if (Math.hypot(q.clientX - x, q.clientY - y) > 8) { gone = true; clearTimeout(hold); } }, up() { if (!gone) tap(); } };
      return;
    }
    cv.setPointerCapture(e.pointerId);
    tap();
    drag = pick(s, e);
  };
  const move = (e: PointerEvent) => {
    if (drag) return drag.move(e);
    const s = spot(e);
    over.value = s.zone === 'row' ? { row: s.l!.id, x: s.x } : null;
    const r = range.peek(), f = clampF(s.f);
    const a = s.tape, fps = doc.peek().fps, near = 7 / (cw() * fps);
    cv.style.cursor = s.edge || s.knob || (a && (Math.abs(s.f / fps - a.start) < near || Math.abs(s.f / fps - a.start - a.dur) < near)) ? 'ew-resize'
      : a && s.f / fps > a.start && s.f / fps < a.start + a.dur ? 'grab'
      : s.zone === 'row' && r && r.layers.includes(s.l!.id) && f >= r.from && f <= r.to ? 'grab' : 'default';
  };
  const up = (e: PointerEvent) => {
    clearTimeout(hold);
    const was = drag;
    drag = null;
    picking = false;
    if (e.type === 'pointerup') was?.up?.(e);
    else ghost.value = null;
  };
  const leave = () => { over.value = null; };
  const wheel = (e: WheelEvent) => {
    if (e.ctrlKey || e.metaKey) {
      e.preventDefault();
      const x = e.clientX - cv.getBoundingClientRect().left, f = (x + box.scrollLeft - PAD) / cw();
      const c = Math.max(MIN_CELL, Math.min(MAX_CELL, cw() * Math.exp(-e.deltaY * 0.0025)));
      setPref({ cell: Math.round(c * 10) / 10 });
      requestAnimationFrame(() => { box.scrollLeft = f * cw() - x + PAD; });
    } else if (!e.deltaX && !e.shiftKey && box.scrollHeight <= box.clientHeight + 1) {
      e.preventDefault();
      box.scrollLeft += e.deltaY;
    }
  };
  // once a press has turned into picking, the finger must not scroll any more
  const still = (e: TouchEvent) => { if (picking) e.preventDefault(); };
  cv.addEventListener('pointerdown', down);
  cv.addEventListener('pointermove', move);
  cv.addEventListener('pointerup', up);
  cv.addEventListener('pointercancel', up);
  cv.addEventListener('pointerleave', leave);
  cv.addEventListener('touchmove', still, { passive: false });
  box.addEventListener('wheel', wheel, { passive: false });
  box.addEventListener('scroll', ask, { passive: true });

  const gestureOnSheet = () => !!drag;
  const stops = [
    effect(() => {
      void [prefs.value.theme, sunSide.value];
      isNight();
      requestAnimationFrame(() => { readInk(); ask(); });
    }),
    effect(() => {
      void [doc.value, frame.value, layerId.value, range.value, onion.value, playing.value, prefs.value.cell, over.value, ghost.value, decoded.value, people.value, fresh.value];
      ask();
    }),
    // keep the playhead in sight
    effect(() => {
      const f = frame.value, c = prefs.peek().cell, x = f * c + PAD;
      if (gestureOnSheet()) return;
      if (x - PAD < box.scrollLeft) box.scrollLeft = playing.peek() ? x - PAD : Math.max(0, x - W * 0.3);
      else if (x + c * 2 > box.scrollLeft + W && W) box.scrollLeft = playing.peek() ? x - c : x + c * 3 - W;
    }),
  ];
  readInk();
  const night = matchMedia('(prefers-color-scheme: dark)'), re = () => { readInk(); ask(); };
  night.addEventListener('change', re);
  void document.fonts.load(`14px ${FONT}`).then(ask);
  return () => {
    stops.forEach((s) => s());
    size.disconnect();
    night.removeEventListener('change', re);
    cancelAnimationFrame(raf);
  };
}

export { addLayer };
