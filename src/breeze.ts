// Now and then a breeze goes through the tree outside the window and the leaves' shadows stir on the
// desk, then settle. Between gusts nothing is drawn for it at all. While one blows only the desk is
// drawn again, thirty times a second; it holds still while the pen is down, and never blows for anyone
// who has asked their computer for less motion.
import { gesture } from './state.ts';

/** t: how far the leaves have swung (seconds of wind), s: how hard it's blowing, 0 to 1 */
export const wind = { t: 0, s: 0 };

const FRAME = 1000 / 30;
let kick: (() => void) | null = null;
/** a gust now, rather than whenever the next one comes */
export function gust(): void { kick?.(); }

export function breeze(tickers: Set<(now: number) => void>, repaint: () => void): () => void {
  const still = matchMedia('(prefers-reduced-motion: reduce)');
  let timer = 0, blow: { age: number; long: number; peak: number } | null = null, last = 0, shown = 0, t = 0;
  const wait = () => { timer = window.setTimeout(begin, 8000 + Math.random() * 30000); };
  const end = () => { blow = null; wind.s = 0; tickers.delete(step); repaint(); };
  function begin() {
    if (still.matches || document.hidden) return wait();
    blow = { age: 0, long: 4 + Math.random() * 6, peak: 0.4 + Math.random() * 0.6 };
    last = 0;
    tickers.add(step);
    repaint();
  }
  function step(now: number) {
    const dt = last ? Math.min(0.05, (now - last) / 1000) : 0;
    last = now;
    if (!blow || gesture.down) return;
    blow.age += dt;
    t += dt;
    const p = blow.age / blow.long;
    if (p >= 1) { end(); wait(); return; }
    // the desk is drawn again only when the leaves are shown to have moved
    if (now - shown < FRAME) return;
    shown = now;
    wind.t = t;
    wind.s = blow.peak * Math.sin(Math.PI * p) ** 2;
  }
  kick = () => { if (!blow) { clearTimeout(timer); begin(); } };
  wait();
  return () => { clearTimeout(timer); kick = null; if (blow) end(); };
}
