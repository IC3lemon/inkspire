// The box words are typed into, lying on the page at the size and angle they'll be set at.
import { useLayoutEffect, useRef } from 'preact/hooks';
import { colour, frame, lettering, through } from '../state.ts';
import { cancelText, fontOf, LINE, outlineOf, outlineWidth, placeText, typing } from '../lettering.ts';
import { toScreen, view } from '../view.ts';
import { px } from './bits.tsx';

const ruler = new OffscreenCanvas(1, 1).getContext('2d')!;

export function TextBox() {
  const t = typing.value, o = lettering.value, ref = useRef<HTMLTextAreaElement>(null);
  void [view.value, frame.value, through.value];
  useLayoutEffect(() => { if (t) ref.current?.focus({ preventScroll: true }); }, [!!t]);
  if (!t) return null;
  // page → screen, as a matrix: whatever the view or the camera is doing, the box lies flat on the page
  const [ox, oy] = toScreen(t.x, t.y), [ax, ay] = toScreen(t.x + 1, t.y), [bx, by] = toScreen(t.x, t.y + 1);
  ruler.font = fontOf(o);
  const lines = t.text.split('\n'), wide = Math.max(...lines.map((l) => ruler.measureText(l).width), o.size * 0.6);
  const out = o.outline ? outlineWidth(o.size) : 0, ring = Array.from({ length: 12 }, (_, i) => `${(Math.cos(i / 1.91) * out).toFixed(1)}px ${(Math.sin(i / 1.91) * out).toFixed(1)}px 0 ${outlineOf()}`).join();
  return (
    <textarea ref={ref} class="lettering" spellcheck={false} aria-label="Words to put on the page" value={t.text} rows={lines.length} data-balloon={o.balloon === 'none' ? undefined : o.balloon}
      style={{ transform: `matrix(${ax - ox},${ay - oy},${bx - ox},${by - oy},${ox},${oy})`, font: fontOf(o), lineHeight: String(LINE), color: colour.value,
        width: px(Math.ceil(wide + o.size * 0.3)), height: px(Math.ceil(lines.length * o.size * LINE)), textShadow: out ? ring : 'none', '--u': String(1 / Math.max(0.02, Math.hypot(bx - ox, by - oy))),
        '--pad': px(o.size * 0.55), '--bw': px(Math.max(2, o.size * 0.055)) }}
      onInput={(e) => { typing.value = { ...t, text: e.currentTarget.value }; }}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === 'Escape') { e.preventDefault(); cancelText(); }
        else if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); void placeText(); }
      }} />
  );
}
