// The first visit: three notes left on the desk, each with a pencilled arrow to the thing it's about,
// the tools, the page's dial and the timeline. They come in once everything else has settled and go
// as soon as the pen touches the page, for good.
import type { ComponentChildren } from 'preact';
import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';
import { panel, prefs, setPref, zen } from '../state.ts';
import { insets } from '../view.ts';
import { px } from './bits.tsx';

interface Note { id: string; say: ComponentChildren; to: [number, number]; at: { left?: number; right?: number; top?: number; bottom?: number }; from: 'left' | 'right' | 'bottom' }

const touch = matchMedia('(pointer: coarse)');
const box = (q: string) => { const r = document.querySelector(q)?.getBoundingClientRect(); return r && r.width ? r : null; };

function notes(): Note[] {
  const out: Note[] = [], W = innerWidth, H = innerHeight, k = touch.matches;
  const pen = box('.dock .thing.for-brush'), dial = box('.viewdial .dial'), tl = box('.timeline'), heads = box('.rows .heads'), rows = box('.rows');
  if (pen) {
    const right = pen.left > W / 2, y = pen.top + pen.height / 2;
    const to: [number, number] = [right ? pen.left - 4 : pen.right + 6, y];
    out.push({ id: 'tools', from: right ? 'right' : 'left', to, at: { top: y + 26, ...(right ? { right: W - to[0] + 70 } : { left: to[0] + 70 }) },
      say: k ? <>Pencils, paint and the rest. Tap one to pick it up</> : <>Pencils, paint and the rest. <kbd>H</kbd> for guides, <kbd>?</kbd> for every key</> });
  }
  if (dial && W >= 700) {
    const left = dial.left < W / 2, y = dial.top + dial.height / 2;
    const to: [number, number] = [left ? dial.right + 4 : dial.left - 4, y];
    out.push({ id: 'view', from: left ? 'left' : 'right', to, at: { bottom: H - y + 34, ...(left ? { left: to[0] + 64 } : { right: W - to[0] + 64 }) },
      say: k ? <>Turn and zoom the page here, or with two fingers</> : <>Turn and zoom the page. <span class="keys"><kbd>Space</kbd>+drag</span> moves it, <span class="keys"><kbd>Shift</kbd> <kbd>F</kbd></span> fills the screen</> });
  }
  if (tl && heads && rows) {
    const to: [number, number] = [heads.right + 26, rows.top + 46];
    out.push({ id: 'film', from: 'bottom', to, at: { bottom: H - tl.top + 30, left: Math.min(W - 300, to[0] + 90) },
      say: k ? <>Your film, a sheet for each drawing. <b>New</b> adds the next, ▶ plays them</> : <>Your film, a sheet for each drawing. <kbd>W</kbd> adds the next, <kbd>Space</kbd> plays them</> });
  }
  // never off the edge of the window
  const wide = Math.min(258, W - 16) + 8;
  for (const n of out) {
    if (n.at.left !== undefined) n.at.left = Math.max(8, Math.min(n.at.left, W - wide));
    if (n.at.right !== undefined) n.at.right = Math.max(8, Math.min(n.at.right, W - wide));
  }
  return out;
}

/** a pencilled arrow from a to b, bowed a little and never quite straight */
function arrow(a: [number, number], b: [number, number], bow: number): { line: string; head: string } {
  const dx = b[0] - a[0], dy = b[1] - a[1], len = Math.hypot(dx, dy) || 1, nx = -dy / len, ny = dx / len;
  const c: [number, number] = [a[0] + dx * 0.45 + nx * len * bow, a[1] + dy * 0.45 + ny * len * bow];
  const tx = b[0] - c[0], ty = b[1] - c[1], tl = Math.hypot(tx, ty) || 1, ux = tx / tl, uy = ty / tl, h = 10, s = 0.5;
  const wing = (sgn: number) => `${(b[0] - h * (ux * Math.cos(s) - sgn * uy * Math.sin(s))).toFixed(1)} ${(b[1] - h * (uy * Math.cos(s) + sgn * ux * Math.sin(s))).toFixed(1)}`;
  return { line: `M${a[0].toFixed(1)} ${a[1].toFixed(1)}Q${c[0].toFixed(1)} ${c[1].toFixed(1)} ${b[0].toFixed(1)} ${b[1].toFixed(1)}`, head: `M${wing(1)}L${b[0].toFixed(1)} ${b[1].toFixed(1)}L${wing(-1)}` };
}

export function Welcome() {
  const [list, setList] = useState<Note[]>([]), [lines, setLines] = useState<{ id: string; line: string; head: string }[]>([]), [going, setGoing] = useState(false);
  const layer = useRef<HTMLDivElement>(null);
  const hidden = !!panel.value || zen.value;
  // where everything is, now and whenever it moves
  useEffect(() => {
    void insets.value;
    const place = () => setList(notes());
    const t = setTimeout(place, 60);
    addEventListener('resize', place);
    return () => { clearTimeout(t); removeEventListener('resize', place); };
  }, [insets.value, prefs.value.dock]);
  // the arrows run from the edge of each note, once the notes are laid out
  useLayoutEffect(() => {
    const el = layer.current;
    if (!el) return;
    setLines(list.map((n, i) => {
      const r = el.querySelector(`[data-note="${n.id}"]`)?.getBoundingClientRect();
      if (!r) return { id: n.id, line: '', head: '' };
      const a: [number, number] = n.from === 'left' ? [r.left - 6, r.top + r.height * 0.4] : n.from === 'right' ? [r.right + 6, r.top + r.height * 0.4] : [r.left + 26, r.bottom + 6];
      return { id: n.id, ...arrow(a, n.to, i % 2 ? 0.18 : -0.2) };
    }));
  }, [list]);
  // the pen on the page: thanks, that's all
  useEffect(() => {
    let t = 0;
    const done = () => { if (t) return; setGoing(true); t = window.setTimeout(() => setPref({ welcomed: true }), 450); };
    const down = (e: PointerEvent) => { if ((e.target as Element).closest?.('.desk')) done(); };
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') done(); };
    addEventListener('pointerdown', down, true);
    addEventListener('keydown', key, true);
    return () => { removeEventListener('pointerdown', down, true); removeEventListener('keydown', key, true); };
  }, []);
  return (
    <div ref={layer} class={`welcome${going ? ' going' : ''}${hidden ? ' hush' : ''}`} aria-live="polite">
      <svg aria-hidden="true">
        {lines.map((l, i) => l.line && (
          <g key={l.id} style={{ '--d': `${1.15 + i * 0.32}s` }}>
            <path d={l.line} class="under" pathLength={1} /><path d={l.line} class="pencil" pathLength={1} />
            <path d={l.head} class="under head" pathLength={1} /><path d={l.head} class="pencil head" pathLength={1} />
          </g>
        ))}
      </svg>
      {list.map((n, i) => (
        <p key={n.id} data-note={n.id} class="note" style={{ ...Object.fromEntries(Object.entries(n.at).map(([k, v]) => [k, px(v)])), '--d': `${0.95 + i * 0.32}s`, '--r': `${[-1.2, 0.8, -0.5][i % 3]}deg` }}>{n.say}</p>
      ))}
    </div>
  );
}
