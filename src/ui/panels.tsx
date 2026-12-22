// Film, export, together, settings.
import { useEffect, useState } from 'preact/hooks';
import { COMMANDS, keyLabel, saveCopy } from '../commands.ts';
import { asKind, docLength, kindOf, type Kind } from '../core/doc.ts';
import { exportFilm, exportPages, exportPicture, type Format, type PagesAs, type PictureFormat } from '../io/export.ts';
import { download, fileName } from '../io/store.ts';
import { leaveRoom, link, me, nameOf, online, people, probe, room, startRoom, unread } from '../net/room.ts';
import { mic, talking, toggleMic, VOICE_READY } from '../net/voice.ts';
import { NameBox, Waves } from './room.tsx';
import { commit, doc, frame, kind, panel, prefs, range, restore, say, setPref, SETTINGS, stock, tweaks } from '../state.ts';
import { resizePage, settle, snapshot } from '../studio.ts';
import { fit } from '../view.ts';
import { Act, Check, cx, pct, Pop, Reset, Seg, Slider, Text } from './bits.tsx';
import { Wheel } from './colour.tsx';
import { posting, PostForm } from './feed.tsx';
import { FpsSeg } from './timeline.tsx';

type Size = readonly [string, number, number];
export const SIZES: readonly Size[] = [
  ['Wide', 1920, 1080], ['Tall', 1080, 1920], ['Square', 1080, 1080], ['4 : 3', 1440, 1080],
];
const DRAWING_SIZES: readonly Size[] = [['Square', 2048, 2048], ['Portrait', 1536, 2048], ['Landscape', 2048, 1536], ['Wide', 1920, 1080]];
const COMIC_SIZES: readonly Size[] = [['Page', 1500, 2250], ['Strip', 2400, 800], ['Square', 2000, 2000], ['Phone', 1080, 1920]];
export const sizesFor = (k: Kind): readonly Size[] => (k === 'comic' ? COMIC_SIZES : k === 'drawing' ? DRAWING_SIZES : SIZES);
export const KIND_NAMES: Record<Kind, string> = { film: 'Film', drawing: 'Drawing', comic: 'Comic' };

export function FilmPop() {
  const d = doc.value, [stretch, setStretch] = useState(false), [paper, setPaper] = useState(false);
  const size = (w: number, h: number) => {
    const c = (v: number) => Math.max(64, Math.min(4096, Math.round(v)));
    if (Number.isFinite(w) && Number.isFinite(h)) { resizePage(c(w), c(h), stretch); fit(); }
  };
  const set = (p: Partial<typeof d.paper>) => commit({ ...doc.peek(), paper: { ...doc.peek().paper, ...p } }, 'paper');
  const k = kindOf(d), many = docLength(d) > 1;
  const become = (to: Kind) => {
    if (to === k) return;
    settle();
    commit(asKind(doc.peek(), to));
    if (to === 'drawing' && many) say('A drawing shows one page: the others are kept, and come back if it turns into a film or a comic', 6000);
  };
  return (
    <Pop id="film" side="above" title={`This ${KIND_NAMES[k].toLowerCase()}`} w={300}>
      <Text label="Name" cls="title" v={d.name} set={(name) => name !== d.name && commit({ ...doc.peek(), name })} />
      <Seg label="Kind" v={k} set={become} opts={[['film', 'Film', 'Drawings that move'], ['drawing', 'Drawing', 'One page'], ['comic', 'Comic', 'Pages of panels']]} />
      {k === 'film' && <><h3>Frames per second</h3>
      <FpsSeg /></>}
      <h3>Page</h3>
      <div class="sizes">
        {sizesFor(k).map(([n, w, h]) => (
          <button type="button" key={n} class={cx('btn word', d.w === w && d.h === h && 'on')} onClick={() => size(w, h)}>
            <i style={{ width: `${(w / Math.max(w, h)) * 30}px`, height: `${(h / Math.max(w, h)) * 30}px` }} />{n}
          </button>
        ))}
      </div>
      <div class="pair">
        <Text label="Page width" v={String(d.w)} max={4} set={(t) => size(+t, d.h)} /><span>×</span>
        <Text label="Page height" v={String(d.h)} max={4} set={(t) => size(d.w, +t)} /><span>px</span>
        <Check label="Scale drawings" v={stretch} set={setStretch} />
      </div>
      <h3>Paper</h3>
      <div class="papers">
        {['#ffffff', '#f7f1e3', '#e9e4d8', '#dfe6ea', '#8e9499', '#23262b'].map((c) => (
          <button type="button" key={c} class={cx('dot', c === d.paper.colour && 'on')} style={{ '--c': c }} aria-label={`Paper ${c}`} onClick={() => set({ colour: c })} />
        ))}
        <button type="button" class="link" onClick={() => setPaper(!paper)}>Other…</button>
      </div>
      {paper && <div class="inlinewheel"><Wheel size={168} value={d.paper.colour} set={(colour) => set({ colour })} /></div>}
      <Slider label="Tooth" v={d.paper.grain} min={0} max={1} show={pct} def={0.5} set={(grain) => set({ grain })} />
    </Pop>
  );
}

export function ExportPop() {
  const k = kind.value;
  return k === 'film' ? <FilmExport /> : <PictureExport k={k} />;
}

/** a drawing as a picture; a comic as its pages, one long strip, or a PDF */
function PictureExport({ k }: { k: 'drawing' | 'comic' }) {
  const [format, setFormat] = useState<PictureFormat>('png'), [scale, setScale] = useState(1), [paper, setPaper] = useState(true);
  const [as, setAs] = useState<PagesAs>('pages'), [post, setPost] = useState(false), open = panel.value === 'export';
  const sending = !!posting.value;
  useEffect(() => { if (!open && !sending) setPost(false); }, [open, sending]);
  const d = doc.value, n = docLength(d), comic = k === 'comic', w = Math.round(d.w * scale), h = Math.round(d.h * scale);
  const fail = (e: unknown) => say(e instanceof Error ? e.message : 'Export failed', 8000);
  const go = () => {
    panel.value = null;
    if (comic) exportPages({ as, format: format === 'webp' ? 'png' : format, scale, paper }).catch(fail);
    else exportPicture({ format, scale, paper, page: frame.peek() }).catch(fail);
  };
  const what = !comic ? format.toUpperCase() : as === 'pdf' ? 'PDF' : as === 'strip' ? 'one long strip' : `${n} ${n === 1 ? 'page' : 'pages'}`;
  return (
    <Pop id="export" side="below" title="Export" w={300}>
      {post ? <PostForm picked={false} back={() => setPost(false)} /> : <>
      {comic && <Seg label="As" v={as} set={setAs} opts={[['pages', 'Pages', 'A picture of each page, in a zip'], ['strip', 'Strip', 'Every page, one under another, in one long picture'], ['pdf', 'PDF', 'A PDF to read or print']]} />}
      {!(comic && as === 'pdf') && <Seg label="Format" v={comic && format === 'webp' ? 'png' : format} set={setFormat}
        opts={comic ? [['png', 'PNG'], ['jpeg', 'JPEG']] : [['png', 'PNG'], ['jpeg', 'JPEG'], ['webp', 'WebP']]} />}
      <Seg label="Size" v={scale} set={setScale} opts={[[0.25, '¼'], [0.5, '½'], [1, 'Full'], [2, '2×']]} />
      {format !== 'jpeg' && !(comic && as === 'pdf') && <Check label="Include the paper" hint="Off leaves the background see-through" v={paper} set={setPaper} />}
      <p class="fine">{w} × {comic && as === 'strip' ? h * n : h}{comic ? `, ${n} ${n === 1 ? 'page' : 'pages'}` : ''}</p>
      <button type="button" class="big" onClick={go}>Export {what}</button>
      <hr />
      <div class="menu">
        {comic && <button type="button" class="btn word" onClick={() => { panel.value = null; exportPicture({ format: 'png', scale: 1, paper: true, page: frame.peek() }).catch(fail); }}>This page as PNG</button>}
        <Act id="save" cls="word">{comic ? 'Comic' : 'Drawing'} file (.ink)</Act>
        <button type="button" class="btn word" onClick={() => setPost(true)}>Post to the showcase</button>
      </div>
      </>}
    </Pop>
  );
}

function FilmExport() {
  const [format, setFormat] = useState<Format>('mp4'), [scale, setScale] = useState(1), [paper, setPaper] = useState(true), [picked, setPicked] = useState(false);
  const d = doc.value, r = range.value, n = picked && r ? r.to - r.from + 1 : docLength(d), even = (v: number) => Math.round((v * scale) / 2) * 2;
  // posting to the showcase takes the slip over; it opens on export again unless a post is on its way
  const [post, setPost] = useState(false), open = panel.value === 'export';
  const sending = !!posting.value;
  useEffect(() => { if (!open && !sending) setPost(false); }, [open, sending]);
  const go = () => {
    panel.value = null;
    exportFilm({ format, scale, paper: paper || format === 'mp4' || format === 'webm', picked: picked && !!r })
      .then(() => {}, (e: unknown) => say(e instanceof Error ? e.message : 'Export failed', 8000));
  };
  const still = () => {
    settle();
    snapshot(frame.peek(), paper).toBlob((b) => b && download(b, `${fileName(d)}_${frame.peek() + 1}.png`));
  };
  return (
    <Pop id="export" side="below" title="Export" w={300}>
      {post ? <PostForm picked={picked && !!r} back={() => setPost(false)} /> : <>
      <Seg label="Format" v={format} set={(f) => { setFormat(f); if (f === 'gif' && scale === 1) setScale(0.5); if (f !== 'gif' && scale === 0.5) setScale(1); }}
        opts={[['mp4', 'MP4'], ['webm', 'WebM'], ['gif', 'GIF'], ['png', 'PNGs']]} />
      <Seg label="Size" v={scale} set={setScale} opts={[[0.25, '¼'], [0.5, '½'], [1, 'Full'], [2, '2×']]} />
      {(format === 'gif' || format === 'png') && <Check label="Include the paper" hint="Off leaves the background see-through" v={paper} set={setPaper} />}
      {r && <Check label={`Only the ${r.to - r.from + 1} picked frames`} v={picked} set={setPicked} />}
      <p class="fine">{even(d.w)} × {even(d.h)}, {(n / d.fps).toFixed(1)} s{d.audio.length > 0 && (format === 'gif' || format === 'png') ? ', without sound' : ''}</p>
      <button type="button" class="big" onClick={go}>Export {format === 'png' ? 'PNG sequence' : format === 'webm' ? 'WebM' : format.toUpperCase()}</button>
      <hr />
      <div class="menu">
        <button type="button" class="btn word" onClick={still}>This frame as PNG</button>
        <Act id="save" cls="word">Film file (.ink)</Act>
        <button type="button" class="btn word" onClick={() => setPost(true)}>Post to the showcase</button>
      </div>
      </>}
    </Pop>
  );
}

export function TogetherPop() {
  const r = room.value, o = online.value;
  return (
    <Pop id="together" side="below" title="Draw together" w={300}>
      {!r && o === null && <p class="fine">Looking for the room server…</p>}
      {!r && o === false && <>
        <h2>Draw together</h2>
        <p>This copy of inkspire is running without its room server, so it's solo for now.</p>
        <p class="fine">Run <code>npm start</code> where it's hosted and this button starts working. Until then you can pass a film file back and forth.</p>
        <div class="menu"><button type="button" class="btn word" onClick={() => void probe()}>Check again</button><button type="button" class="btn word" onClick={() => void saveCopy()}>Download film file</button></div>
      </>}
      {!r && o && <>
        <h2>Draw together</h2>
        <p>Open this film as a room. Anyone with the link can draw in it with you, live.</p>
        <label class="slider pick"><span>Your name</span><NameBox /></label>
        <button type="button" class="big" onClick={startRoom}>Open a room</button>
      </>}
      {r && <>
        <h2>{r.state === 'live' ? 'Drawing together' : r.state === 'joining' ? 'Joining…' : 'Reconnecting…'}</h2>
        <div class="linkrow"><input class="text" readOnly value={link()} aria-label="Room link" onFocus={(e) => e.currentTarget.select()} />
          <button type="button" class="btn word on" onClick={() => void (navigator.clipboard?.writeText(link()) ?? Promise.reject(new Error('no clipboard'))).then(() => say('Link copied'), () => say('Select the link to copy it'))}>Copy</button></div>
        <ul class="people">
          <li style={{ '--c': 'var(--ink)' }}><i style={{ background: 'var(--ink)' }} /><NameBox /><Waves on={talking.value.has(me.value)} /><span class="fine">{mic.value === 'on' ? 'you, mic open' : 'you'}</span></li>
          {people.value.map((p) => (
            <li key={p.id} style={{ '--c': p.colour }}><i style={{ background: p.colour }} /><button type="button" class="link" onClick={() => { if (p.frame >= 0) frame.value = p.frame; }}>{nameOf(p)}</button>
              <Waves on={talking.value.has(p.id)} /><span class="fine">{[p.mic && 'mic', p.frame >= 0 && `frame ${p.frame + 1}`].filter(Boolean).join(' · ')}</span></li>
          ))}
        </ul>
        {!people.value.length && <p class="fine">Nobody else yet. Send them the link.</p>}
        <footer class="menu">
          {VOICE_READY && <button type="button" class={cx('btn word', mic.value === 'on' && 'on')} disabled={r.state !== 'live' && mic.value === 'off'} onClick={() => void toggleMic()}>{mic.value === 'on' ? 'Close mic' : mic.value === 'asking' ? 'Mic…' : 'Talk'}</button>}
          <button type="button" class="btn word" disabled={r.state !== 'live'} onClick={() => { panel.value = 'chat'; }}>Notes{unread.value ? ` (${unread.value})` : ''}</button>
          <button type="button" class="link" style={{ marginLeft: 'auto' }} onClick={leaveRoom}>Leave (you keep a copy)</button>
        </footer>
      </>}
    </Pop>
  );
}

const GROUPS = ['Draw', 'Time', 'Edit', 'Layers', 'View', 'File'];
const TOOL_NAMES: readonly [string, string][] = [['B', 'Brush'], ['E', 'Eraser'], ['F', 'Fill'], ['G', 'Shape'], ['S', 'Lasso'], ['V', 'Move'], ['T', 'Lettering'], ['C', 'Camera'], ['I', 'Pick colour']];
const HANDS: readonly [string, string][] = [
  ['Space', 'Play. Hold and drag to pan'], ['Wheel', 'Zoom'], ['R', 'Hold and drag to turn the page. Tap to straighten'], ['Alt+Wheel', 'Turn the page'], ['Alt', 'Pick a colour'], ['Ctrl+Alt', 'Drag sideways for brush size'],
  ['Right click', 'Quick palette'], ['Shift', 'Straight line from your last mark'], ['Pause', 'Rest at the end of a stroke to make it a clean line or oval'],
];

export function SettingsPop() {
  const p = prefs.value, [tab, setTab] = useState<'feel' | 'keys'>('feel');
  return (
    <Pop id="settings" side="below" title="Settings" w={340}>
      <Seg label="Section" v={tab} set={setTab} opts={[['feel', 'Settings'], ['keys', 'Keys']]} />
      {tab === 'feel' ? <>
        <h3>Pen</h3>
        <Slider label="Steady hand" v={p.steady} min={0} max={1} show={pct} def={0.18} set={(v) => setPref({ steady: v })} />
        <Check label="Pen pressure" hint={p.pressureOn ? undefined : 'Off: a tablet pen draws evenly, at full size'} v={p.pressureOn} set={(v) => setPref({ pressureOn: v })} />
        <Slider label="Pressure" v={-Math.log2(p.pressure)} min={-1.6} max={1.6} step={0.05} def={0} show={(v) => (Math.abs(v) < 0.08 ? 'Even' : v > 0 ? 'Softer' : 'Firmer')} set={(v) => setPref({ pressure: 2 ** -v })} />
        <Check label="Draw with a finger" hint="Off, or once a pen is seen, one finger moves the page" v={p.fingerDraws} set={(v) => setPref({ fingerDraws: v })} />
        <Check label="Pencil sound" v={p.sound} set={(v) => setPref({ sound: v })} />
        <Check label="Lowest pen lag" hint="Skips a step in the browser. Turn off if the page flickers. Needs a reload" v={p.lowLatency} set={(v) => setPref({ lowLatency: v })} />
        <h3>Table</h3>
        <Seg label="Light" v={p.theme} set={(theme) => setPref({ theme })} opts={[['auto', 'By the clock'], ['light', 'Window'], ['dark', 'Lamp']]} />
        <Seg label="Tools on the" v={p.dock} set={(dock) => setPref({ dock })} opts={[['left', 'Tools on the left'], ['right', 'On the right']]} />
        <Check label="Guides" hint="Thirds and centre, never exported" v={p.guides} set={(v) => setPref({ guides: v })} />
        <footer class="resets">
          <Reset show={!stock(prefs, SETTINGS)} tip="Pen, light and table back how they came. Your drawings stay" onClick={() => restore(prefs, SETTINGS)}>Reset settings</Reset>
          <Reset show={Object.keys(tweaks.value).length > 0} tip="Every brush and eraser back how it came" onClick={() => { tweaks.value = {}; }}>Reset all brushes</Reset>
          <Reset show={p.welcomed} tip="The notes from your first visit, once more" onClick={() => { setPref({ welcomed: false, hint: true }); panel.value = null; }}>Show the first notes again</Reset>
        </footer>
      </> : <div class="keys">
        <h3>Tools</h3>
        <p class="fine">Tap to switch. Hold to borrow one, and let go to get yours back.</p>
        <dl>{TOOL_NAMES.map(([k, n]) => <div key={k}><dt>{n}</dt><dd><kbd>{k}</kbd></dd></div>)}<div><dt>Brushes</dt><dd><kbd>1</kbd> to <kbd>9</kbd></dd></div></dl>
        <h3>Hands</h3>
        <dl>{HANDS.map(([k, n]) => <div key={k}><dt>{n}</dt><dd><kbd>{keyLabel(k)}</kbd></dd></div>)}</dl>
        {GROUPS.map((g) => <><h3>{g}</h3><dl>{COMMANDS.filter((c) => c.group === g && c.keys.length).map((c) => <div key={c.id}><dt>{c.label}</dt><dd>{c.keys.slice(0, 2).map((k) => <kbd key={k}>{keyLabel(k)}</kbd>)}</dd></div>)}</dl></>)}
      </div>}
    </Pop>
  );
}
