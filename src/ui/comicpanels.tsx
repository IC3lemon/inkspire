// The Panels slip: how this comic page is cut up, and how every page's panels look.
import { useState } from 'preact/hooks';
import { PANEL_STYLE, panelLayer } from '../core/doc.ts';
import { LAYOUTS, sketch } from '../core/panels.ts';
import { layoutHere, restyle, setLayout, styleOf } from '../comic.ts';
import { editLayer } from '../film.ts';
import { doc, frame, layerId, prefs, setPref } from '../state.ts';
import { Check, cx, Pop, Reset, Slider } from './bits.tsx';

const INKS = ['#1c1e24', '#3b2f2a', '#22538a', '#b8341e', '#ffffff'];
const GUTTERS = ['#ffffff', '#f7f1e3', '#1c1e24', '#e9e4d8'];

export function PanelsPop() {
  const d = doc.value, s = styleOf(d), here = layoutHere(d, frame.value), l = panelLayer(d), [every, setEvery] = useState(false);
  const aspect = d.w / d.h, px = (v: number) => `${Math.round(v)} px`, most = Math.round(Math.min(d.w, d.h) / 8);
  // every thumbnail fits a 34 px square
  const tw = aspect >= 1 ? 34 : 34 * aspect, th = aspect >= 1 ? 34 / aspect : 34;
  const stock = s.gutter === PANEL_STYLE.gutter && s.margin === PANEL_STYLE.margin && s.border === PANEL_STYLE.border && s.round === PANEL_STYLE.round && s.ink === PANEL_STYLE.ink && s.paper === PANEL_STYLE.paper;
  return (
    <Pop id="panels" side="above" title="Panels" w={330}>
      <h3>{every ? 'Every page' : 'This page'}</h3>
      <div class="layouts" role="group" aria-label="Panel layouts">
        {LAYOUTS.map((lay) => (
          <button type="button" key={lay.id} class={cx('layout', here === lay.id && 'on')} aria-label={lay.name} data-tip={lay.name} onClick={() => setLayout(lay.id, every)}>
            <svg width={tw} height={th} viewBox={`0 0 100 ${100 / aspect}`} aria-hidden="true">
              {sketch(lay, aspect).map((r, i) => <rect key={i} x={r.x} y={r.y} width={r.w} height={r.h} />)}
            </svg>
          </button>
        ))}
        <button type="button" class={cx('layout none', here === null && 'on')} aria-label="No panels" data-tip="No panels" onClick={() => setLayout(null, every)}>
          <svg width={tw} height={th} viewBox={`0 0 100 ${100 / aspect}`} aria-hidden="true"><path d={`M30 ${50 / aspect - 20} l40 40 m0 -40 l-40 40`} /></svg>
        </button>
      </div>
      <Check label="Use on every page" hint="Picking a layout changes all the pages at once" v={every} set={setEvery} />
      <h3>Every page</h3>
      <Slider label="Gutter" v={s.gutter} min={0} max={most} step={1} def={PANEL_STYLE.gutter} show={px} set={(gutter) => restyle({ gutter })} />
      <Slider label="Margin" v={s.margin} min={0} max={most * 2} step={1} def={PANEL_STYLE.margin} show={px} set={(margin) => restyle({ margin })} />
      <Slider label="Border" v={s.border} min={0} max={40} step={0.5} def={PANEL_STYLE.border} show={px} set={(border) => restyle({ border })} />
      <Slider label="Corners" v={s.round} min={0} max={most} step={1} def={PANEL_STYLE.round} show={px} set={(round) => restyle({ round })} />
      <div class="papers" role="group" aria-label="Border colour">
        <span class="fine">Line</span>
        {INKS.map((c) => <button type="button" key={c} class={cx('dot', c === s.ink && 'on')} style={{ '--c': c }} aria-label={`Border ${c}`} onClick={() => restyle({ ink: c })} />)}
      </div>
      <div class="papers" role="group" aria-label="Gutter colour">
        <span class="fine">Gutters</span>
        {GUTTERS.map((c) => <button type="button" key={c} class={cx('dot', c === s.paper && 'on')} style={{ '--c': c }} aria-label={`Gutters ${c}`} onClick={() => restyle({ paper: c })} />)}
      </div>
      <Check label="Keep strokes in their panel" hint="A line started in a panel stops at its border" v={prefs.value.panelClip} set={(panelClip) => setPref({ panelClip })} />
      {l && <p class="fine">
        {l.locked
          ? <>Panels sit on their own layer, locked. <button type="button" class="link" onClick={() => { editLayer(l.id, { locked: false }); layerId.value = l.id; }}>Unlock it</button> to draw borders by hand.</>
          : <>The panels layer is open for drawing borders by hand. <button type="button" class="link" onClick={() => editLayer(l.id, { locked: true })}>Lock it</button> when you're done.</>}
      </p>}
      <footer class="resets">
        <Reset show={!stock} tip="Gutters, margin, border and corners as they came" onClick={() => restyle({ gutter: PANEL_STYLE.gutter, margin: PANEL_STYLE.margin, border: PANEL_STYLE.border, round: PANEL_STYLE.round, ink: PANEL_STYLE.ink, paper: PANEL_STYLE.paper })}>Reset the look</Reset>
      </footer>
    </Pop>
  );
}
