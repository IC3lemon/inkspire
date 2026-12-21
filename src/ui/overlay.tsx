// Things drawn over the paper that aren't paint.
import { useEffect, useState } from 'preact/hooks';
import { activeBrush, brushParams, busy, doc, frame, layer, length, panel, prefs, setPref, toast, tool } from '../state.ts';
import { cornersOf, keyAt, keyed, keysOf, toPageFrom } from '../core/camera.ts';
import { nameOf, people } from '../net/room.ts';
import { talking } from '../net/voice.ts';
import { RoomSide } from './room.tsx';
import { floatBox } from '../studio.ts';
import { bigBrush, dragCamCorner, dragCamSpin, dragHandle, dragSpin, dropper, hover, sizing, trail } from '../tools.ts';
import { pageScale, toScreen, view } from '../view.ts';

const touch = matchMedia('(pointer: coarse)');

export function Overlay() {
  return (
    <svg class="overlay" aria-hidden="true">
      <Camera />
      <Trail />
      <Box />
      <Ring />
      <Hands />
    </svg>
  );
}

/** where everyone else's pen is: a dot in their colour with their name beside it, a ring round it while
 *  it's on the paper. Fainter when they're on another drawing; it fades once they've kept still a while */
function Hands() {
  const v = view.value, f = frame.value, t = talking.value;
  return (
    <>
      {people.value.filter((p) => p.x !== null).map((p) => {
        const [x, y] = toScreen(p.x!, p.y, v);
        return (
          <g key={p.id} class={cx('hand', p.frame !== f && 'away', p.still && 'still')} style={{ transform: `translate(${x.toFixed(1)}px, ${y.toFixed(1)}px)`, '--c': p.colour }}>
            {p.down && <circle r="9" class="halo" />}
            <circle r={p.down ? 3.6 : 4.4} class="tip" />
            <text x="11" y="5" class="nametag">{nameOf(p)}</text>
            {t.has(p.id) && <g transform="translate(-21 -7)"><path d="M3 4.5q2.2 2.5 0 5M6.4 2.6q4 4.4 0 8.8M9.8 1q5.6 6 0 12" class="waves on" transform="scale(-1 1) translate(-14 0)" /></g>}
          </g>
        );
      })}
    </>
  );
}
const cx = (...c: (string | false)[]): string => c.filter(Boolean).join(' ');

/** the camera's frame on this frame, where it goes through the film, and the page it leaves out */
function Camera() {
  if (tool.value !== 'camera') return null;
  const d = doc.value, f = frame.value, v = view.value, n = length.value, keys = keysOf(d);
  const pt = (x: number, y: number) => toScreen(x, y, v).map((k) => k.toFixed(1)).join(' ');
  const o = keyed(d, f), q = cornersOf(o, d).map(([x, y]) => toScreen(x, y, v)), frameD = `M${q.map((p) => p.join(' ')).join('L')}Z`;
  const here = keyAt(d, f);
  // the way the middle of the frame goes, a dot a frame
  const trail: string[] = [];
  if (keys.length > 1) for (let k = 0; k < Math.max(n, keys.at(-1)!.f + 1); k++) { const s = keyed(d, k); trail.push(pt(s.x, s.y)); }
  // the frame on the other keys, faint
  const ghosts = keys.filter((k) => k.f !== f).map((k) => `M${cornersOf(k, d).map(([x, y]) => pt(x, y)).join('L')}Z`).join('');
  // thirds, to frame by
  const at = (u: number, w: number) => pt(...toPageFrom(o, d, u * d.w, w * d.h));
  const thirds = [1 / 3, 2 / 3].map((t) => `M${at(t, 0)}L${at(t, 1)}M${at(0, t)}L${at(1, t)}`).join('');
  const mids = q.map((p, i) => [(p[0] + q[(i + 1) % 4][0]) / 2, (p[1] + q[(i + 1) % 4][1]) / 2]);
  const cx = q.reduce((a, p) => a + p[0], 0) / 4, cy = q.reduce((a, p) => a + p[1], 0) / 4, [tx, ty] = mids[0], far = Math.hypot(tx - cx, ty - cy) || 1;
  const kx = tx + ((tx - cx) / far) * 34, ky = ty + ((ty - cy) / far) * 34;
  return (
    <g class="cam">
      <path d={`M-9 -9H${innerWidth + 9}V${innerHeight + 9}H-9Z${frameD}`} class="dim" />
      {ghosts && <path d={ghosts} class="ghost" />}
      {trail.length > 1 && <path d={`M${trail.join('L')}`} class="way" />}
      {trail.map((p, i) => keys.some((k) => k.f === i) ? null : <circle key={i} cx={p.split(' ')[0]} cy={p.split(' ')[1]} r={i === f ? 3 : 1.6} class={i === f ? 'dot now' : 'dot'} />)}
      {keys.map((k) => { const [x, y] = toScreen(k.x, k.y, v); return <path key={k.id} d={`M${x} ${y - 5}l5 5-5 5-5-5z`} class={k.f === f ? 'key now' : 'key'} />; })}
      <path d={thirds} class="thirds" />
      <path d={`M${tx} ${ty}L${kx} ${ky}`} class="under" /><path d={`M${tx} ${ty}L${kx} ${ky}`} class="edge" />
      <path d={frameD} class="under" /><path d={frameD} class={here ? 'edge keyed' : 'edge'} />
      <g style={{ cursor: 'grab' }} onPointerDown={(e) => dragCamSpin(e as unknown as PointerEvent)} data-tip="Turn the camera (Shift: in steps)">
        <circle cx={kx} cy={ky} r="16" fill="transparent" />
        <circle cx={kx} cy={ky} r="6.5" class="knot" />
        <path d={`M${kx - 3.2} ${ky - 1.2}A3.4 3.4 0 1 1 ${kx - 1.4} ${ky + 3}`} class="spinmark" />
      </g>
      {q.map(([x, y], i) => (
        <g key={i} style={{ cursor: i % 2 ? 'nesw-resize' : 'nwse-resize' }} onPointerDown={(e) => dragCamCorner(e as unknown as PointerEvent)}>
          <circle cx={x} cy={y} r="15" fill="transparent" />
          <path d={`M${x - 3} ${y + 11}V${y - 3}H${x + 11}`} transform={`rotate(${[0, 90, 180, 270][i] + (Math.atan2(q[1][1] - q[0][1], q[1][0] - q[0][0]) * 180) / Math.PI} ${x} ${y})`} class="corner" />
        </g>
      ))}
    </g>
  );
}

function Trail() {
  const t = trail.value, v = view.value;
  if (!t || t.pts.length < 4) return null;
  let d = '';
  for (let i = 0; i < t.pts.length; i += 2) d += `${i ? 'L' : 'M'}${toScreen(t.pts[i], t.pts[i + 1], v).map((n) => n.toFixed(1)).join(' ')}`;
  return t.kind === 'fill' ? <path d={d + 'Z'} class="lassofill" /> : <><path d={d} class="lasso under" /><path d={d} class="lasso" /></>;
}

function Box() {
  const q = floatBox.value, v = view.value;
  if (!q) return null;
  const s = q.map(([x, y]) => toScreen(x, y, v)), path = s.map((p) => p.join(' ')).join('L');
  const mids = s.map((p, i) => [(p[0] + s[(i + 1) % 4][0]) / 2, (p[1] + s[(i + 1) % 4][1]) / 2]);
  const turn = (i: number) => {
    // point the resize cursor along the side it stretches
    const a = i < 4 ? [s[i], s[(i + 2) % 4]] : [mids[i - 4], mids[(i - 2) % 4]];
    const deg = ((Math.atan2(a[1][1] - a[0][1], a[1][0] - a[0][0]) * 180) / Math.PI + 360 + 22.5) % 180;
    return ['ew-resize', 'nwse-resize', 'ns-resize', 'nesw-resize'][Math.floor(deg / 45)];
  };
  // the knob: out from the middle of the top edge, away from the middle of the box
  const cx = s.reduce((a, p) => a + p[0], 0) / 4, cy = s.reduce((a, p) => a + p[1], 0) / 4, [tx, ty] = mids[0], far = Math.hypot(tx - cx, ty - cy) || 1;
  const kx = tx + ((tx - cx) / far) * 30, ky = ty + ((ty - cy) / far) * 30;
  return (
    <g class="box">
      <path d={`M${tx} ${ty}L${kx} ${ky}`} class="under" /><path d={`M${tx} ${ty}L${kx} ${ky}`} />
      <g style={{ cursor: 'grab' }} onPointerDown={(e) => dragSpin(e as unknown as PointerEvent)} data-tip="Turn it (Shift: in steps)">
        <circle cx={kx} cy={ky} r="16" fill="transparent" />
        <circle cx={kx} cy={ky} r="6.5" class="knot spin" />
        <path d={`M${kx - 3.2} ${ky - 1.2}A3.4 3.4 0 1 1 ${kx - 1.4} ${ky + 3}`} class="spinmark" />
      </g>
      <path d={`M${path}Z`} class="under" /><path d={`M${path}Z`} />
      {[...s, ...mids].map(([x, y], i) => (
        <g key={i} style={{ cursor: turn(i) }} onPointerDown={(e) => dragHandle(e as unknown as PointerEvent, i)}>
          <circle cx={x} cy={y} r="15" fill="transparent" />
          <circle cx={x} cy={y} r={i < 4 ? 5.5 : 4} class="knot" />
        </g>
      ))}
    </g>
  );
}

function Ring() {
  void frame.value;
  void view.value;
  const h = hover.value, size = brushParams(activeBrush.value).size * pageScale();
  if (sizing.value) {
    // adjusting from the slider: show the real size in the middle of the page
    const x = innerWidth / 2, y = innerHeight / 2;
    return <g><circle cx={x} cy={y} r={size / 2} class="ring under" /><circle cx={x} cy={y} r={size / 2} class="ring" /></g>;
  }
  if (!h || h.type === 'touch' || !bigBrush()) return null;
  return <g><circle cx={h.x} cy={h.y} r={size / 2} class="ring under" /><circle cx={h.x} cy={h.y} r={size / 2} class="ring" /></g>;
}

/** after the first drawing, once: how to get the next sheet. It fades by itself */
function NextHint() {
  useEffect(() => {
    const t = setTimeout(() => setPref({ hint: false }), 6500);
    return () => clearTimeout(t);
  }, []);
  return <p class="toast hint once">{touch.matches ? <>Now tap New for the next page, then play.</> : <>Now <kbd>W</kbd> for a clean sheet, <kbd>Space</kbd> to play them.</>}</p>;
}

/** a word from the app; it goes the way it came rather than just vanishing */
function Toast() {
  const t = toast.value, [last, keep] = useState(t);
  useEffect(() => {
    if (t) return keep(t);
    const k = setTimeout(() => keep(null), 450);
    return () => clearTimeout(k);
  }, [t]);
  const shown = t ?? last;
  return shown ? <div class={cx('toast', !t && 'going')} role="status" key={shown.id}>{shown.text}</div> : null;
}

export function Notices() {
  const t = toast.value, b = busy.value, d = dropper.value;
  return (
    <>
      {d && <div class="drop" style={{ left: `${d.x}px`, top: `${d.y}px`, '--c': d.colour }} />}
      {b && (
        <div class="toast busy" role="status">
          <span>{b.text}</span><progress value={b.done} /><output>{Math.round(b.done * 100)}%</output>
          {b.cancel && <button type="button" class="btn word" onClick={b.cancel}>Cancel</button>}
        </div>
      )}
      {!b && <Toast />}
      {panel.value !== 'home' && panel.value !== 'showcase' && <RoomSide />}
      {prefs.value.hint && prefs.value.welcomed && !t && !b && !panel.value && doc.value.cels.size === 1 && layer.value.track.length === 1 && tool.value === 'brush' && <NextHint />}
    </>
  );
}
