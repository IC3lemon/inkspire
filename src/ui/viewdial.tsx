// How the page sits, down the far edge of the desk: which way it's turned and how close it is. Drag the
// dial round to turn the page, tap it to square it up; tap the size to fit the page again. Once it has
// been moved, Reset puts it all back. At the foot, full screen.
import { useEffect, useState } from 'preact/hooks';
import { command } from '../commands.ts';
import { doc, prefs } from '../state.ts';
import { home, moved, pageMiddle, turnBy, turnTo, view, zoomAt } from '../view.ts';
import { Btn, cx } from './bits.tsx';

/** four corners, pointing out to fill the screen or in to leave it */
function Corners({ out }: { out: boolean }) {
  const c = out ? 'M2 6V2H6M10 2H14V6M14 10V14H10M6 14H2V10' : 'M6 2V6H2M14 6H10V2M10 14V10H14M2 10H6V14';
  return <svg viewBox="0 0 16 16" aria-hidden="true" class="corners"><path d={c} /></svg>;
}

function Full() {
  const [on, setOn] = useState(!!document.fullscreenElement), c = command('full');
  useEffect(() => {
    const seen = () => setOn(!!document.fullscreenElement);
    document.addEventListener('fullscreenchange', seen);
    return () => document.removeEventListener('fullscreenchange', seen);
  }, []);
  return <Btn tip={on ? 'Leave full screen' : 'Full screen'} k={c.keys[0]} cls="word full" onClick={c.run}><Corners out={!on} /></Btn>;
}

export function ViewDial() {
  const v = view.value, deg = Math.round((v.turn * 180) / Math.PI), size = Math.round(v.zoom * devicePixelRatio * 100);
  void doc.value.w;
  const zoom = (k: number) => zoomAt(...pageMiddle(), k);
  const down = (e: PointerEvent) => {
    if (e.button) return;
    const el = e.currentTarget as HTMLElement, r = (el.querySelector('svg') ?? el).getBoundingClientRect(), mx = r.left + r.width / 2, my = r.top + r.height / 2;
    const t0 = view.peek().turn, a0 = Math.atan2(e.clientY - my, e.clientX - mx);
    let moved = false;
    el.setPointerCapture(e.pointerId);
    el.onpointermove = (q) => {
      if (!moved && Math.hypot(q.clientX - e.clientX, q.clientY - e.clientY) < 3) return;
      moved = true;
      let t = t0 + Math.atan2(q.clientY - my, q.clientX - mx) - a0;
      t = Math.atan2(Math.sin(t), Math.cos(t));
      const step = Math.PI / 12, sq = Math.round(t / step) * step;
      if (q.shiftKey || Math.abs(t - sq) < 0.03) t = sq;
      turnTo(t);
    };
    el.onpointerup = el.onpointercancel = () => {
      el.onpointermove = el.onpointerup = el.onpointercancel = null;
      if (!moved) turnTo(0);
    };
  };
  const wheel = (e: WheelEvent) => { e.preventDefault(); turnBy(Math.sign(e.deltaY || e.deltaX) * (Math.PI / 12)); };
  const a = v.turn * (v.flip ? -1 : 1);
  return (
    <div class={cx('viewdial', prefs.value.dock === 'right' && 'left')} role="group" aria-label="How the page sits">
      <button type="button" class={cx('dial', deg !== 0 && 'turned')} aria-label={`Turn the page, now ${deg}°. Tap to straighten`} data-tip={deg ? 'Drag round to turn the page. Tap to straighten' : 'Drag round to turn the page'} data-key="R"
        onPointerDown={down} onWheel={wheel} onKeyDown={(e) => { if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') { e.preventDefault(); e.stopPropagation(); turnBy((e.key === 'ArrowLeft' ? -1 : 1) * (Math.PI / 12)); } }}>
        <svg viewBox="-16 -16 32 32" aria-hidden="true">
          <circle r="12.5" class="rim" />
          <g transform={`rotate(${(a * 180) / Math.PI})`}>
            <path d="M0 -12.5V-5" class="needle" />
            <circle cy="-12.5" r="3" class="grip" />
          </g>
          <circle r="1.6" class="pin" />
        </svg>
        <span>{deg}°</span>
      </button>
      <Btn tip="Closer" k="Ctrl+=" cls="word" onClick={() => zoom(1.25)}>+</Btn>
      <Btn tip="Fit the page" k="0" cls="word size" onClick={home}>{size}%</Btn>
      <Btn tip="Further away" k="Ctrl+-" cls="word" onClick={() => zoom(0.8)}>−</Btn>
      {/* its place is always kept, so the dial never jumps when it appears mid-turn */}
      <Btn tip="Put the page back: fitted, straight and not mirrored" k="0" cls={cx('word back', !moved() && 'idle')} off={!moved()} onClick={home}>Reset</Btn>
      {document.fullscreenEnabled && <Full />}
    </div>
  );
}
