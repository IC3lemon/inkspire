// The few controls everything is built from.
import { signal } from '@preact/signals';
import type { ComponentChildren } from 'preact';
import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';
import { command, keyLabel } from '../commands.ts';
import { panel, toggle } from '../state.ts';

export const cx = (...c: (string | false | null | undefined)[]): string => c.filter(Boolean).join(' ');

/** the few signs that aren't words, all drawn in the lettering itself */
const GLYPH = { x: '×', up: '↑', down: '↓', plus: '+', minus: '-', more: '···', check: '✓', fold: '\u2304', unfold: '\u2303', eye: '\ue001', shut: '\ue002', loop: '\ue003', lock: '\ue004' };
export type GlyphName = keyof typeof GLYPH;
export const Glyph = ({ n }: { n: GlyphName }) => <span class="glyph" aria-hidden="true">{GLYPH[n]}</span>;

interface BtnProps {
  n?: GlyphName;
  tip: string;
  k?: string;
  on?: boolean;
  off?: boolean;
  cls?: string;
  /** opens this panel */
  pop?: string;
  onClick?: (e: MouseEvent) => void;
  children?: ComponentChildren;
}
export function Btn({ n, tip, k, on, off, cls, pop, onClick, children }: BtnProps) {
  const open = pop !== undefined && panel.value === pop;
  return (
    <button type="button" class={cx('btn', (on || open) && 'on', cls)} aria-label={tip} aria-pressed={on} aria-expanded={pop ? open : undefined}
      data-tip={tip} data-key={k && keyLabel(k)} data-pop={pop} disabled={off} onClick={onClick ?? (pop ? () => toggle(pop) : undefined)}>
      {n && <Glyph n={n} />}{children}
    </button>
  );
}

/** puts something back how it came; only there once it has been changed */
export function Reset({ show, tip = 'Back to how it came', onClick, children = 'Reset' }: { show: boolean; tip?: string; onClick: () => void; children?: ComponentChildren }) {
  return show ? <button type="button" class="link reset" data-tip={tip} onClick={onClick}>{children}</button> : null;
}

/** a button for something in the command list: label, key and state come from there */
export function Act({ id, n, on, cls, children }: { id: string; n?: GlyphName; on?: boolean; cls?: string; children?: ComponentChildren }) {
  const c = command(id);
  return <Btn n={n} tip={c.label} k={c.keys[0]} on={on} off={c.when && !c.when()} cls={cls} onClick={c.run}>{children}</Btn>;
}

interface SliderProps {
  label: string;
  v: number;
  min: number;
  max: number;
  step?: number;
  /** even steps in ratio instead of amount: for sizes */
  log?: boolean;
  def?: number;
  show?: (v: number) => string;
  set: (v: number) => void;
}
export function Slider({ label, v, min, max, step = 0.01, log, def, show, set }: SliderProps) {
  const to = (x: number) => (log ? Math.log(x / min) / Math.log(max / min) : x);
  const from = (t: number) => (log ? min * Math.pow(max / min, t) : t);
  const lo = log ? 0 : min, hi = log ? 1 : max, t = Math.max(lo, Math.min(hi, to(v)));
  return (
    <label class="slider" onDblClick={() => def !== undefined && set(def)}>
      <span>{label}</span>
      <input type="range" min={lo} max={hi} step={log ? 0.001 : step} value={t} style={{ '--f': `${((t - lo) / (hi - lo)) * 100}%` }}
        onInput={(e) => set(from(+e.currentTarget.value))} onPointerUp={(e) => e.currentTarget.blur()} />
      <output>{show ? show(v) : step >= 1 ? Math.round(v) : v.toFixed(step < 0.1 ? 2 : 1)}</output>
    </label>
  );
}
/** Preact leaves bare numbers alone in styles */
export const px = (v: number): string => `${v}px`;
export const pct = (v: number): string => `${Math.round(v * 100)}%`;

export function Seg<T extends string | number | boolean>({ v, opts, set, label }: { v: T; opts: readonly (readonly [T, ComponentChildren, string?])[]; set: (v: T) => void; label: string }) {
  return (
    <div class="seg" role="radiogroup" aria-label={label}>
      {opts.map(([x, text, tip]) => (
        <button type="button" role="radio" key={String(x)} aria-checked={x === v} class={cx(x === v && 'on')} onClick={() => set(x)}
          aria-label={tip} data-tip={tip}>{text}</button>
      ))}
    </div>
  );
}

export function Check({ label, v, set, hint }: { label: string; v: boolean; set: (v: boolean) => void; hint?: string }) {
  return (
    <label class="check">
      <input type="checkbox" role="switch" checked={v} onChange={(e) => set(e.currentTarget.checked)} />
      <span>{label}{hint && <small>{hint}</small>}</span>
    </label>
  );
}

/** text that only commits when you're done with it */
export function Text({ v, set, label, cls, auto, max = 80 }: { v: string; set: (v: string) => void; label: string; cls?: string; auto?: boolean; max?: number }) {
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => { if (auto) { ref.current!.focus(); ref.current!.select(); } }, []);
  return (
    <input ref={ref} class={cx('text', cls)} type="text" aria-label={label} value={v} maxLength={max} spellcheck={false} autocomplete="off"
      onBlur={(e) => { const t = e.currentTarget.value.trim(); t ? set(t) : (e.currentTarget.value = v); }}
      onKeyDown={(e) => { if (e.key === 'Enter') e.currentTarget.blur(); if (e.key === 'Escape') { e.currentTarget.value = v; e.currentTarget.blur(); } }} />
  );
}

/** a slip of paper that opens next to whichever button has data-pop={id} */
export function Pop({ id, side, title, w = 288, children }: { id: string; side: 'right' | 'below' | 'above'; title: string; w?: number; children: ComponentChildren }) {
  return panel.value === id ? <Slip id={id} side={side} title={title} w={w}>{children}</Slip> : null;
}
function Slip({ id, side, title, w, children }: { id: string; side: 'right' | 'below' | 'above'; title: string; w: number; children: ComponentChildren }) {
  const ref = useRef<HTMLDivElement>(null);
  const [at, put] = useState<{ left: number; top: number; max: number } | null>(null);
  useLayoutEffect(() => {
    const el = ref.current!;
    const place = () => {
      const a = document.querySelector(`[data-pop="${CSS.escape(id)}"]`)?.getBoundingClientRect() ?? new DOMRect(innerWidth / 2, innerHeight / 2, 0, 0);
      const gap = 10, edge = 8, r = el.firstElementChild!.scrollHeight + 2, ww = el.offsetWidth;
      let left: number, top: number, max = innerHeight - edge * 2;
      if (side === 'right') {
        left = a.left > innerWidth / 2 ? a.left - ww - gap : a.right + gap;
        top = Math.min(a.top - 8, innerHeight - edge - Math.min(r, max));
      } else {
        left = a.left + a.width / 2 - ww / 2;
        max = side === 'below' ? innerHeight - a.bottom - gap - edge : a.top - gap - edge;
        top = side === 'below' ? a.bottom + gap : a.top - gap - Math.min(r, max);
      }
      put({ left: Math.max(edge, Math.min(innerWidth - ww - edge, left)), top: Math.max(edge, top), max });
    };
    const o = new ResizeObserver(place);
    o.observe(el.firstElementChild!);
    addEventListener('resize', place);
    return () => { o.disconnect(); removeEventListener('resize', place); };
  }, [id, side]);
  return (
    <div ref={ref} class={`pop ${side}`} role="dialog" aria-label={title} style={{ width: px(w), left: px(at?.left ?? 0), top: px(at?.top ?? 0), maxHeight: at ? px(at.max) : undefined, visibility: at ? 'visible' : 'hidden' }}>
      <div class="inner slip">{children}</div>
    </div>
  );
}

// ── one tooltip for the whole app

const tip = signal<{ text: string; key?: string; x: number; y: number; side: string } | null>(null);
let tipTimer = 0, warmUntil = 0;
export function Tips() {
  useEffect(() => {
    const over = (e: PointerEvent) => {
      const el = (e.target as Element).closest?.<HTMLElement>('[data-tip]');
      clearTimeout(tipTimer);
      if (tip.peek()) warmUntil = performance.now() + 300;
      tip.value = null;
      if (!el || e.pointerType === 'touch' || e.buttons) return;
      tipTimer = window.setTimeout(() => {
        const r = el.getBoundingClientRect();
        if (!r.width) return;
        const dock = !!el.closest('.dock'), low = r.top > innerHeight / 2;
        tip.value = dock
          ? { text: el.dataset.tip!, key: el.dataset.key, x: r.left > innerWidth / 2 ? r.left - 8 : r.right + 8, y: r.top + r.height / 2, side: r.left > innerWidth / 2 ? 'left' : 'right' }
          : { text: el.dataset.tip!, key: el.dataset.key, x: Math.max(70, Math.min(innerWidth - 70, r.left + r.width / 2)), y: low ? r.top - 8 : r.bottom + 8, side: low ? 'up' : 'down' };
      }, performance.now() < warmUntil ? 40 : 420);
    };
    const hide = () => { clearTimeout(tipTimer); tip.value = null; };
    document.addEventListener('pointerover', over);
    document.addEventListener('pointerdown', hide, true);
    return () => { document.removeEventListener('pointerover', over); document.removeEventListener('pointerdown', hide, true); };
  }, []);
  const t = tip.value;
  return t && <div class={`tip ${t.side}`} style={{ left: px(t.x), top: px(t.y) }}>{t.text}{t.key && <kbd>{t.key}</kbd>}</div>;
}
