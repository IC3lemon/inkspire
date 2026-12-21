import { effect } from '@preact/signals';
import { useEffect, useRef, useState } from 'preact/hooks';
import { bring } from '../io/import.ts';
import { list, load, saved, startAutosave } from '../io/store.ts';
import { joinRoom, people, probe, room } from '../net/room.ts';
import { doc, frame, layer, panel, playing, prefs, toggle, zen } from '../state.ts';
import { open, openDoc, repaint, tickers, turned } from '../studio.ts';
import { breeze } from '../breeze.ts';
import { attach } from '../tools.ts';
import { listen } from '../commands.ts';
import { clockHour, dim, insets, lampDue, lampOn, refit, fit, margins, sunSide, tick, toScreen, view } from '../view.ts';
import { lightAt } from '../sun.ts';
import { blockAt, hexToRgb } from '../core/doc.ts';
import { Act, Btn, cx, px, Tips } from './bits.tsx';
import { QuickPalette } from './colour.tsx';
import { Dock, Strip } from './dock.tsx';
import { ScenePop } from './effects.tsx';
import { Home } from './home.tsx';
import { Notices, Overlay } from './overlay.tsx';
import { Welcome } from './welcome.tsx';
import { ExportPop, FilmPop, SettingsPop, TogetherPop } from './panels.tsx';
import { Showcase, ShowcaseButton } from './feed.tsx';
import { Timeline } from './timeline.tsx';
import { ViewDial } from './viewdial.tsx';
import { TextBox } from './textbox.tsx';

async function boot(canvas: HTMLCanvasElement): Promise<void> {
  await open(canvas);
  const invited = new URL(location.href).searchParams.get('room');
  if (!invited) {
    const last = (await list().catch(() => []))[0], d = last && (await load(last.id).catch(() => null));
    if (d) openDoc(d);
  }
  attach(canvas);
  listen();
  startAutosave();
  fit();
  void probe();
  if (invited) joinRoom(invited);
  // double-clicking a .ink file, once installed as an app
  (window as { launchQueue?: { setConsumer(f: (p: { files?: FileSystemFileHandle[] }) => void): void } }).launchQueue
    ?.setConsumer((p) => void Promise.all((p.files ?? []).map((f) => f.getFile())).then((f) => (f.length ? bring(f) : undefined)));
}

export function App() {
  const canvas = useRef<HTMLCanvasElement>(null), chrome = useRef<HTMLDivElement>(null);
  const [state, setState] = useState<'opening' | 'ready' | string>('opening');
  // nothing shows until the page has been laid out where it belongs; then the desk fades up and the
  // things on it come in from their edges, one after another
  const [shown, setShown] = useState(false), [entering, setEntering] = useState(true);
  useEffect(() => {
    if (!shown) return;
    const t = setTimeout(() => setEntering(false), 1700);
    return () => clearTimeout(t);
  }, [shown]);

  useEffect(() => {
    boot(canvas.current!).then(() => setState('ready'), (e: unknown) => setState(e instanceof Error ? e.message : String(e)));
    const drop = (e: DragEvent) => { e.preventDefault(); if (e.dataTransfer?.files.length) void bring([...e.dataTransfer.files]); };
    const over = (e: DragEvent) => e.preventDefault();
    addEventListener('drop', drop);
    addEventListener('dragover', over);
    addEventListener('resize', refit);
    // the light follows the clock: shadows fall away from it, longer and softer as it gets low, and at
    // dusk the lamp goes on
    const light = () => {
      const h = clockHour(), l = lightAt(h, dim.value), st = document.documentElement.style;
      st.setProperty('--sx', `${l.x}px`);
      st.setProperty('--sy', `${l.y}px`);
      st.setProperty('--sb', `${l.blur}px`);
      sunSide.value = l.side;
      repaint();
    };
    // the lamp going on or off fades the room across, but never while the pen is down
    let first = true, down = 0, waiting = false;
    const lamp = () => {
      const on = lampDue.value, root = document.documentElement;
      if (on === lampOn.peek() && !first) return;
      if (down) { waiting = true; return; }
      waiting = false;
      const change = () => { lampOn.value = on; root.dataset.theme = on ? 'dark' : 'light'; };
      const fade = (document as Document & { startViewTransition?: (f: () => void) => unknown }).startViewTransition;
      first || !fade || matchMedia('(prefers-reduced-motion: reduce)').matches ? change() : fade.call(document, change);
      first = false;
    };
    const press = () => { down++; };
    const lift = () => { down = Math.max(0, down - 1); if (!down && waiting) lamp(); };
    addEventListener('pointerdown', press, true);
    addEventListener('pointerup', lift, true);
    addEventListener('pointercancel', lift, true);
    const stops = [effect(light), effect(lamp), breeze(tickers, repaint)];
    // the clock: every few seconds, so the light creeps rather than steps, and straight away when the page
    // comes back after a while away
    const clock = setInterval(tick, 15_000);
    const back = () => { if (document.visibilityState === 'visible') tick(); };
    document.addEventListener('visibilitychange', back);
    return () => {
      removeEventListener('drop', drop); removeEventListener('dragover', over); removeEventListener('resize', refit);
      removeEventListener('pointerdown', press, true); removeEventListener('pointerup', lift, true); removeEventListener('pointercancel', lift, true);
      document.removeEventListener('visibilitychange', back);
      for (const stop of stops) stop();
      clearInterval(clock);
    };
  }, []);

  // tell the page how much room the chrome leaves
  useEffect(() => {
    const el = chrome.current!, measure = () => {
      const t = el.querySelector('.timeline')?.getBoundingClientRect(), dock = el.querySelector('.dock')?.getBoundingClientRect();
      const strip = el.querySelector('.strip')?.getBoundingClientRect();
      const side = dock ? dock.width + (innerWidth < 600 ? -14 : 4) : 0, right = prefs.peek().dock === 'right';
      const dial = el.querySelector('.viewdial')?.getBoundingClientRect().width ?? 0, far = dial ? dial + 2 : 0;
      insets.value = { top: strip ? strip.bottom : 0, bottom: t ? innerHeight - t.top : 0, left: right ? far : side, right: right ? side : far };
      document.documentElement.style.setProperty('--foot', `${insets.peek().bottom}px`);
      refit();
      // shown once the layout has stopped moving: fonts in, timeline drawn, page fitted
      clearTimeout(settle);
      if (state === 'ready') settle = window.setTimeout(() => void document.fonts.ready.then(() => requestAnimationFrame(() => setShown(true))), 140);
    };
    let settle = 0;
    const o = new ResizeObserver(measure);
    o.observe(el.querySelector('.timeline') ?? el);
    const stop = effect(() => { void [zen.value, prefs.value.dock]; requestAnimationFrame(measure); });
    return () => { o.disconnect(); stop(); clearTimeout(settle); };
  }, [state, zen.value]);

  // clicks on the chrome shouldn't steal the keyboard from the page
  const keepFocus = (e: MouseEvent) => { if (!(e.target as Element).closest('input, select, textarea')) e.preventDefault(); };
  const broken = state !== 'opening' && state !== 'ready';
  return (
    <>
      <canvas ref={canvas} class={cx('desk', shown && 'shown')} />
      <Overlay />
      <TextBox />
      {broken && <div class="broken slip" role="alert"><h1>inkspire can't start here</h1><p>{state}</p></div>}
      <div ref={chrome} class={cx('chrome', (state !== 'ready' || !shown) && 'wait', shown && entering && 'enter', (panel.value === 'home' || panel.value === 'showcase') && 'away')} onMouseDown={keepFocus}>
        {state === 'ready' && !zen.value && <>
          <SheetName />
          <FilmPop />
          <TopLeft />
          <Strip />
          <TopRight />
          <Dock />
          <Timeline />
          <ViewDial />
        </>}
        {zen.value && <Btn tip="Bring the tools back" k={'\\'} cls="unzen" onClick={() => { zen.value = false; }}>Tools</Btn>}
        <QuickPalette />
        <Home />
      </div>
      <Notices />
      {shown && state === 'ready' && !prefs.value.welcomed && <Welcome />}
      <Tips />
    </>
  );
}

function TopLeft() {
  return (
    <div class="top left">
      <Btn tip="Your films, drawings and comics" pop="home">Shelf</Btn>
      <span class="steps"><Act id="undo">Undo</Act><Act id="redo">Redo</Act></span>
    </div>
  );
}

function TopRight() {
  const n = people.value.length;
  return (
    <div class="top right">
      <ShowcaseButton />
      <Btn tip="Effects over the whole film" pop="scene" on={doc.value.fx.some((f) => f.on)}>Effects</Btn>
      <Btn tip="Draw together" pop="together" on={!!room.value} onClick={() => { if (panel.peek() !== 'together' && !room.peek()) void probe(); toggle('together'); }}>Together{room.value && ` ${n + 1}`}</Btn>
      <Btn tip="Settings and keys" k="?" pop="settings">Settings</Btn>
      <Btn tip="Make a video, GIF or pictures" k="Ctrl+E" pop="export" cls="export">Export</Btn>
      <ScenePop /><TogetherPop /><SettingsPop /><ExportPop /><Showcase />
    </div>
  );
}

/** pencilled in the margin by the pegs, and it moves with the paper: the film's name, and which drawing this is */
function SheetName() {
  const v = view.value, d = doc.value, m = margins(d), s = saved.value, l = layer.value, { block } = blockAt(l, frame.value);
  const y = d.h + m[3] * 0.52, a = toScreen(0, y, v), b = toScreen(d.w, y, v), [p, q] = v.flip ? [b, a] : [a, b];
  const size = Math.max(11.5, Math.min(60, m[3] * v.zoom * 0.34)), turn = Math.atan2(q[1] - p[1], q[0] - p[0]);
  const [r, g, bl] = hexToRgb(d.paper.colour), number = block?.cel ? l.track.filter((x) => x.cel).indexOf(block) + 1 : 0;
  return (
    <div class={cx('sheetname', r * 0.3 + g * 0.6 + bl * 0.1 < 115 && 'dark', turned.value && 'away')}
      style={{ width: px(Math.hypot(q[0] - p[0], q[1] - p[1])), fontSize: px(size), transform: `translate(${p[0]}px, ${p[1]}px) rotate(${turn}rad)` }}>
      <button type="button" data-pop="film" data-tip="Name, page and speed" onClick={() => toggle('film')}><span>{d.name}</span><i class={s} aria-label={s === 'saved' ? 'Saved in this browser' : 'Saving'} /></button>
      {!playing.value && <span aria-hidden="true">{l.name} {number || ''}</span>}
    </div>
  );
}
