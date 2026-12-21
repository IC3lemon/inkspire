// Layer settings and effects. Effects never touch the drawing: they're a list you can reorder,
// switch off or throw away at any time.
import { useState } from 'preact/hooks';
import { BLENDS, type Blend, type Fx, type FxType, type Layer } from '../core/doc.ts';
import { FX, fxDef, newFx } from '../core/fx.ts';
import { addLayer, copyLayer, editLayer, removeLayer } from '../film.ts';
import { commit, doc, panel } from '../state.ts';
import { bakeFx, mergeDown } from '../studio.ts';
import { Btn, Check, cx, pct, Pop, Reset, Slider } from './bits.tsx';
import { Wheel } from './colour.tsx';

const hex = (n: number) => '#' + n.toString(16).padStart(6, '0');

function FxList({ list, set, scene }: { list: readonly Fx[]; set: (l: readonly Fx[], key?: string) => void; scene?: boolean }) {
  const [open, setOpen] = useState<string | null>(null), [adding, setAdding] = useState(false), [wheel, setWheel] = useState<string | null>(null);
  const edit = (id: string, p: Partial<Fx>, key?: string) => set(list.map((f) => (f.id === id ? { ...f, ...p } : f)), key);
  const move = (i: number, by: number) => {
    const l = [...list], [f] = l.splice(i, 1);
    l.splice(Math.max(0, Math.min(l.length, i + by)), 0, f);
    set(l);
  };
  const add = (t: FxType) => {
    const f = newFx(t);
    set([...list, f]);
    setOpen(f.id);
    setAdding(false);
  };
  // grain and vignette belong to the picture as a whole; line effects belong to layers
  const offer = FX.filter((f) => (scene ? f.type !== 'outline' : f.type !== 'grain' && f.type !== 'vignette'));
  return (
    <div class="fxs">
      {list.map((f, i) => {
        const def = fxDef(f.type), on = open === f.id;
        return (
          <div key={f.id} class={cx('fx', on && 'open', !f.on && 'off')}>
            <div class="fxhead">
              <Btn n={f.on ? 'eye' : 'shut'} tip={f.on ? 'Turn off' : 'Turn on'} onClick={() => edit(f.id, { on: !f.on })} />
              <button type="button" class="name" aria-expanded={on} onClick={() => setOpen(on ? null : f.id)}>{def.label}</button>
              {on && list.length > 1 && <><Btn n="up" tip="Earlier" off={i === 0} onClick={() => move(i, -1)} /><Btn n="down" tip="Later" off={i === list.length - 1} onClick={() => move(i, 1)} /></>}
              <Btn n="x" tip={`Remove ${def.label.toLowerCase()}`} onClick={() => set(list.filter((x) => x.id !== f.id))} />
            </div>
            {on && def.params.map((q) => {
              const v = f.p[q.key] ?? q.def, put = (n: number) => edit(f.id, { p: { ...f.p, [q.key]: n } }, `fx${f.id}${q.key}`);
              if (!q.colour) return <Slider key={q.key} label={q.label} v={v} min={q.min} max={q.max} step={q.step} def={q.def} set={put} />;
              return (
                <div key={q.key} class="slider">
                  <span>{q.label}</span>
                  <button type="button" class="swatch" style={{ background: hex(v) }} aria-label={`${q.label}: ${hex(v)}`} onClick={() => setWheel(wheel === f.id ? null : f.id)} />
                  {wheel === f.id && <div class="inlinewheel"><Wheel size={168} value={hex(v)} set={(c) => put(parseInt(c.slice(1), 16))} /></div>}
                </div>
              );
            })}
            {on && <div class="fxfoot"><Reset show={def.params.some((q) => (f.p[q.key] ?? q.def) !== q.def)} tip={`${def.label} back how it came`} onClick={() => edit(f.id, { p: Object.fromEntries(def.params.map((q) => [q.key, q.def])) })} /></div>}
          </div>
        );
      })}
      {adding
        ? <div class="fxmenu">{offer.map((f) => <button type="button" key={f.type} class="btn word" onClick={() => add(f.type)}>{f.label}</button>)}</div>
        : <button type="button" class="link" onClick={() => setAdding(true)}>+ Add an effect</button>}
    </div>
  );
}

export function LayerPop({ l, rename }: { l: Layer; rename: () => void }) {
  const set = (p: Partial<Layer>, key?: string) => editLayer(l.id, p, key), i = doc.value.layers.findIndex((x) => x.id === l.id);
  const then = (f: () => void) => () => { panel.value = null; f(); };
  return (
    <Pop id={`layer:${l.id}`} side="above" title={`${l.name} settings`} w={292}>
      <Slider label="Opacity" v={l.opacity} min={0} max={1} show={pct} def={1} set={(v) => set({ opacity: v }, 'opacity')} />
      <label class="slider pick"><span>Blending</span>
        <select value={l.blend} onChange={(e) => set({ blend: e.currentTarget.value as Blend })}>{BLENDS.map((b) => <option key={b} value={b}>{b[0].toUpperCase() + b.slice(1)}</option>)}</select>
      </label>
      <div class="checks">
        <Check label="Clip to layer below" v={l.clip} set={(v) => set({ clip: v })} />
        <Check label="Only paint over paint" v={l.alphaLock} set={(v) => set({ alphaLock: v })} />
        <Check label="Locked" v={l.locked} set={(v) => set({ locked: v })} />
      </div>
      <hr />
      <FxList list={l.fx} set={(fx, key) => set({ fx }, key)} />
      <hr />
      <div class="menu">
        <button type="button" class="btn word" onClick={rename}>Rename</button>
        <button type="button" class="btn word" onClick={then(() => copyLayer(l.id))}>Duplicate</button>
        <button type="button" class="btn word" disabled={i < 1} onClick={then(() => mergeDown(l.id))}>Merge down</button>
        {l.fx.length > 0 && <button type="button" class="btn word" onClick={then(() => bakeFx(l.id))}>Bake effects</button>}
        <button type="button" class="btn word danger" disabled={doc.value.layers.length < 2} onClick={then(() => removeLayer(l.id))}>Delete</button>
      </div>
    </Pop>
  );
}

export function ScenePop() {
  return (
    <Pop id="scene" side="below" title="Effects on the whole film" w={292}>
      <h2>Over the whole film</h2>
      <FxList scene list={doc.value.fx} set={(fx, key) => commit({ ...doc.peek(), fx }, key)} />
    </Pop>
  );
}

export { addLayer };
