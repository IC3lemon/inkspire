// The shelf: films, drawings and comics.
import { signal } from '@preact/signals';
import { useEffect, useState } from 'preact/hooks';
import { kindOf, newDoc, type Kind } from '../core/doc.ts';
import { firstPanels } from '../comic.ts';
import { list, load, remove, saveNow, treatAsNew, type Shelved } from '../io/store.ts';
import { swap } from '../io/import.ts';
import { clearHistory, doc, panel, say } from '../state.ts';
import { Btn, cx, Seg } from './bits.tsx';
import { pickFiles } from './timeline.tsx';
import { KIND_NAMES, sizesFor } from './panels.tsx';

const films = signal<readonly Shelved[] | null>(null);

const openFilm = async (id: string) => { if (!(await swap(() => load(id)))) say("Couldn't open that film"); };
/** which kind of thing the shelf offers to start */
const making = signal<Kind>('film');
export const blankFilm = async (w: number, h: number, kind: Kind = 'film') => {
  const made = await swap(async () => {
    treatAsNew();
    const n = (films.peek() ?? []).filter((f) => /^Untitled/.test(f.name)).length;
    return newDoc({ w, h, kind, name: n ? `Untitled ${n + 1}` : 'Untitled' });
  });
  // a comic starts with panels on its first page
  if (made && kind === 'comic') { firstPanels(); clearHistory(); }
  return made;
};

const ago = (t: number): string => {
  const m = (Date.now() - t) / 60000, f = new Intl.RelativeTimeFormat(undefined, { numeric: 'auto' });
  return m < 60 ? f.format(-Math.round(m), 'minute') : m < 1440 ? f.format(-Math.round(m / 60), 'hour') : f.format(-Math.round(m / 1440), 'day');
};

function Card({ f }: { f: Shelved }) {
  const [url, setUrl] = useState(''), [sure, setSure] = useState(false), here = f.id === doc.value.id;
  useEffect(() => {
    if (!f.thumb) return;
    const u = URL.createObjectURL(f.thumb);
    setUrl(u);
    return () => URL.revokeObjectURL(u);
  }, [f.thumb]);
  return (
    <li class={cx('card', here && 'on')}>
      <button type="button" class="open" onClick={() => (here ? (panel.value = null) : void openFilm(f.id))}>
        <span class="frame">{url && <img src={url} alt="" style={{ aspectRatio: `${f.w}/${f.h}` }} />}</span>
        <b>{f.name}</b><small>{f.kind && f.kind !== 'film' ? `${KIND_NAMES[f.kind]} · ` : ''}{here ? 'Open now' : ago(f.updated)}</small>
      </button>
      {!here && (sure
        ? <span class="sure"><button type="button" class="btn word danger" onClick={() => void remove(f.id).then(refresh)}>Delete for good</button><Btn n="x" tip="Keep it" onClick={() => setSure(false)} /></span>
        : <Btn tip={`Delete this ${KIND_NAMES[f.kind ?? 'film'].toLowerCase()}`} cls="bin" onClick={() => setSure(true)}>Delete</Btn>)}
    </li>
  );
}
const refresh = () => void list().then((l) => { films.value = l; }, () => { films.value = []; });

export function Home() {
  const open = panel.value === 'home', k = making.value;
  useEffect(() => { if (open) { making.value = kindOf(doc.peek()); void saveNow().then(refresh); } }, [open]);
  if (!open) return null;
  return (
    <div class="home" role="dialog" aria-label="Your shelf" onPointerDown={(e) => { if (e.target === e.currentTarget) panel.value = null; }}>
      <div class="shelf">
        <header><h1>Your shelf</h1><button type="button" class="btn" onClick={() => pickFiles('.ink')}>Open a file</button><Btn tip="Back to drawing" k="Escape" onClick={() => { panel.value = null; }}>Back</Btn></header>
        <div class="making">
          <span>Start a new</span>
          <Seg label="Kind" v={k} set={(v) => { making.value = v; }} opts={[['film', 'Film', 'Drawings that move'], ['drawing', 'Drawing', 'One page, with layers'], ['comic', 'Comic', 'Pages of panels, with balloons']]} />
        </div>
        <div class="fresh">
          {sizesFor(k).map(([n, w, h]) => (
            <button type="button" key={n} aria-label={`New ${KIND_NAMES[k].toLowerCase()}, ${n}`} onClick={() => void blankFilm(w, h, k)}>
              <i style={{ width: `${(w / Math.max(w, h)) * 92}px`, height: `${(h / Math.max(w, h)) * 92}px` }}>+</i><span>{n}<small>{w} × {h}</small></span>
            </button>
          ))}
        </div>
        {films.value && films.value.length > 0 && <ul>{films.value.map((f) => <Card key={f.id} f={f} />)}</ul>}
        <p class="fine">Everything here lives in this browser and saves itself. Download a copy of anything you'd hate to lose.</p>
      </div>
    </div>
  );
}
