// Colour: a hue ring around a square, the way painters' programs have always done it.
import { effect, signal } from '@preact/signals';
import { useRef } from 'preact/hooks';
import { hexToRgb, rgbToHex } from '../core/doc.ts';
import { BRUSHES } from '../paint/brushes.ts';
import { brushId, colour, recent, tool, useColour } from '../state.ts';
import { palette } from '../tools.ts';
import { Btn, cx, px, Text } from './bits.tsx';
import { Stroke } from './strokes.tsx';

export function toHsv(hex: string): [number, number, number] {
  const [r, g, b] = hexToRgb(hex).map((v) => v / 255), m = Math.max(r, g, b), d = m - Math.min(r, g, b);
  const h = d === 0 ? 0 : m === r ? ((g - b) / d + 6) % 6 : m === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return [h * 60, m ? d / m : 0, m];
}
export function fromHsv(h: number, s: number, v: number): string {
  const f = (n: number) => {
    const k = (n + h / 60) % 6;
    return 255 * (v - v * s * Math.max(0, Math.min(k, 4 - k, 1)));
  };
  return rgbToHex(f(5), f(3), f(1));
}

/** what the wheel shows. Kept apart from the colour so greys remember the hue they came from */
const hsv = signal(toHsv(colour.peek()));
effect(() => {
  const c = colour.value;
  if (fromHsv(...hsv.peek()) !== c) {
    const n = toHsv(c);
    if (n[1] === 0 || n[2] === 0) n[0] = hsv.peek()[0];
    hsv.value = n;
  }
});

/** `value`/`set` let it edit something other than the brush colour */
export function Wheel({ size = 196, value, set }: { size?: number; value?: string; set?: (c: string) => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const own = useRef<[number, number, number] | null>(null);
  if (value !== undefined && (!own.current || fromHsv(...own.current) !== value)) {
    const n = toHsv(value);
    if (own.current && (n[1] === 0 || n[2] === 0)) n[0] = own.current[0];
    own.current = n;
  }
  const [h, s, v] = value !== undefined ? own.current! : hsv.value;
  const put = (a: number, b: number, c: number) => {
    const hex = fromHsv(a, b, c);
    if (set) { own.current = [a, b, c]; set(hex); } else { hsv.value = [a, b, c]; useColour(hex); }
  };
  const ring = size * 0.105, r = size / 2 - ring / 2, side = (size - ring * 2 - 12) / Math.SQRT2;
  const down = (e: PointerEvent) => {
    e.preventDefault();
    const el = ref.current!, box = el.getBoundingClientRect(), mid = size / 2;
    el.setPointerCapture(e.pointerId);
    let [ch, cs, cv] = [h, s, v];
    const at = (q: PointerEvent) => [q.clientX - box.left - mid, q.clientY - box.top - mid] as const;
    const onRing = Math.hypot(...at(e)) > size / 2 - ring - 4;
    const move = (q: PointerEvent) => {
      const [x, y] = at(q);
      if (onRing) ch = (Math.atan2(y, x) * 180 / Math.PI + 450) % 360;
      else {
        cs = Math.max(0, Math.min(1, x / side + 0.5));
        cv = Math.max(0, Math.min(1, 0.5 - y / side));
      }
      put(ch, cs, cv);
    };
    move(e);
    el.onpointermove = move;
    el.onpointerup = el.onpointercancel = () => { el.onpointermove = el.onpointerup = el.onpointercancel = null; };
  };
  const a = (h - 90) * Math.PI / 180;
  return (
    <div ref={ref} class="wheel" style={{ width: px(size), height: px(size), '--ring': `${ring}px` }} onPointerDown={down}>
      <div class="hues" />
      <div class="sv" style={{ width: px(side), height: px(side), background: `linear-gradient(to top, #000, transparent), linear-gradient(to right, #fff, hsl(${h} 100% 50%))` }} />
      <i style={{ left: px(size / 2 + Math.cos(a) * r), top: px(size / 2 + Math.sin(a) * r), width: px(ring + 2), height: px(ring + 2), background: `hsl(${h} 100% 50%)` }} />
      <i style={{ left: px(size / 2 + (s - 0.5) * side), top: px(size / 2 + (0.5 - v) * side), background: fromHsv(h, s, v) }} />
    </div>
  );
}

export function Recents() {
  const now = colour.value;
  return (
    <div class="recents" role="group" aria-label="Recent colours">
      {recent.value.slice(0, 16).map((c) => (
        <button type="button" key={c} class={cx('dot', c === now && 'on')} style={{ '--c': c }} aria-label={`Colour ${c}`} onClick={() => useColour(c)} />
      ))}
    </div>
  );
}

export function HexRow() {
  return (
    <div class="hexrow">
      <span class="well" style={{ '--c': colour.value }} />
      <Text label="Colour code" v={colour.value.slice(1).toUpperCase()} max={7} set={(t) => {
        let c = t.replace('#', '');
        if (/^[0-9a-f]{3}$/i.test(c)) c = [...c].map((x) => x + x).join('');
        if (/^[0-9a-f]{6}$/i.test(c)) useColour('#' + c.toLowerCase());
      }} />
      <Btn tip="Pick a colour from the page" k="I" on={tool.value === 'pick'} onClick={() => { tool.value = 'pick'; palette.value = null; }}>From page</Btn>
    </div>
  );
}

/** everything you reach for mid-drawing, right where the pen is */
export function QuickPalette() {
  const p = palette.value;
  if (!p) return null;
  const w = Math.min(400, innerWidth - 16), h = 284, x = Math.max(8, Math.min(innerWidth - w - 8, p.x - 120)), y = Math.max(8, Math.min(innerHeight - h - 8, p.y - h / 2));
  return (
    <div class="quickwrap"><div class="slip quick" role="dialog" aria-label="Quick palette" style={{ left: px(x), top: px(y), width: px(w) }}>
      <div>
        <Wheel />
        <Recents />
      </div>
      <div class="quickbrushes">
        {BRUSHES.slice(0, 9).map((b) => (
          <button type="button" key={b.id} class={cx(tool.value === 'brush' && brushId.value === b.id && 'on')} aria-label={b.name}
            onClick={() => { brushId.value = b.id; tool.value = 'brush'; palette.value = null; }}>
            <Stroke b={b} /><span>{b.name}</span>
          </button>
        ))}
      </div>
    </div></div>
  );
}
