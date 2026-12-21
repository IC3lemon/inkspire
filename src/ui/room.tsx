// Drawing together, on the desk: the mic and the notes, who's talking, and small slips of paper for
// whatever the room has to say (someone came, someone went, a note). They come and go on their own.
import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';
import { chat, me, nameOf, notes, people, rename, room, unread, write, type Note } from '../net/room.ts';
import { level, mic, talking, toggleMic, VOICE_READY } from '../net/voice.ts';
import { panel, prefs, zen } from '../state.ts';
import { insets } from '../view.ts';
import { Btn, cx, Pop, px } from './bits.tsx';
import './room.css';

export function RoomSide() {
  const r = room.value, live = r?.state === 'live', n = notes.value;
  useEffect(() => {
    // "/" opens the notes, as in most places you can write while doing something else
    const key = (e: KeyboardEvent) => {
      if (e.key !== '/' || e.ctrlKey || e.metaKey || e.altKey || room.peek()?.state !== 'live') return;
      const t = e.target as HTMLElement | null;
      if (t?.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t?.tagName ?? '')) return;
      e.preventDefault();
      panel.value = 'chat';
    };
    addEventListener('keydown', key);
    return () => removeEventListener('keydown', key);
  }, []);
  if (!r && !n.length) return null;
  return (
    <>
      {/* like the rest of the chrome, a click here doesn't take the keyboard from the page */}
      <div class="roomside" style={{ top: px(insets.value.top + 4) }} onMouseDown={(e) => { if (!(e.target as Element).closest('input')) e.preventDefault(); }}>
        {r && !zen.value && (
          <div class="roombtns">
            {VOICE_READY && <Btn tip={mic.value === 'on' ? 'Your mic is open. Close it' : 'Talk to the room. Opens your mic'} on={mic.value === 'on'} off={!live && mic.value === 'off'}
              cls="micbtn" onClick={() => void toggleMic()}>{mic.value === 'asking' ? 'Mic…' : 'Mic'}{mic.value === 'on' && <Meter />}</Btn>}
            <Btn tip="Notes to the room" k="/" pop="chat" off={!live}>Notes{unread.value > 0 && <i class="unread" aria-label={`${unread.value} new`} />}</Btn>
          </div>
        )}
        {r && live && !prefs.value.name && <AskName />}
        <Talkers />
        <ul class="roomnotes" aria-live="polite">{n.map((x) => <Slip key={x.id} n={x} />)}</ul>
      </div>
      <Pop id="chat" side="below" title="Notes to the room" w={300}><Chat /></Pop>
    </>
  );
}

/** how loud you are, as three pencil ticks */
function Meter() {
  const l = level.value;
  return <span class="meter" aria-hidden="true">{[0.18, 0.42, 0.68].map((t) => <i key={t} class={l > t ? 'lit' : ''} />)}</span>;
}

/** little lines coming off whoever's talking */
export function Waves({ on }: { on: boolean }) {
  return <svg class={cx('waves', on && 'on')} viewBox="0 0 14 14" aria-hidden="true"><path d="M3 4.5q2.2 2.5 0 5M6.4 2.6q4 4.4 0 8.8M9.8 1q5.6 6 0 12" /></svg>;
}

function Talkers() {
  const t = talking.value, list = people.value.filter((p) => t.has(p.id));
  if (!list.length) return null;
  return (
    <div class="talkers">
      {list.map((p) => <p key={p.id} style={{ '--c': p.colour }}><i />{nameOf(p)}<Waves on /></p>)}
    </div>
  );
}

function Slip({ n }: { n: Note }) {
  const named = n.name && n.text.startsWith(n.name);
  return (
    <li class={cx('rnote', n.kind, n.going && 'going', n.id % 2 ? 'l' : 'r')} style={n.colour ? { '--c': n.colour } : undefined}>
      {n.kind === 'chat' ? <><b>{n.name || 'Someone'}</b> {n.text}</> : named ? <><b>{n.name}</b>{n.text.slice(n.name!.length)}</> : n.text}
    </li>
  );
}

/** your name as the room sees it. It's kept as you type (the room hears it a moment after you stop),
 *  so there's no "done" to forget before opening the room */
export function NameBox({ cls }: { cls?: string }) {
  return (
    <input class={cx('text', cls)} type="text" aria-label="Your name" placeholder="Your name" value={prefs.value.name} maxLength={30} spellcheck={false} autocomplete="nickname"
      onInput={(e) => rename(e.currentTarget.value.replace(/^\s+/, ''))}
      onBlur={(e) => { const t = e.currentTarget.value.trim(); if (t !== prefs.peek().name) rename(t); }}
      onKeyDown={(e) => { if (e.key === 'Enter') e.currentTarget.blur(); }} />
  );
}

/** someone who came in by a link hasn't said who they are yet */
function AskName() {
  const [shut, setShut] = useState(false), [v, setV] = useState('');
  if (shut) return null;
  const done = () => { if (v.trim()) rename(v.trim()); else setShut(true); };
  return (
    <label class="askname">
      <span>Your name, for the others</span>
      <input class="text" type="text" maxLength={30} value={v} enterKeyHint="done" spellcheck={false} autocomplete="nickname"
        onInput={(e) => setV(e.currentTarget.value)} onBlur={() => { if (v.trim()) rename(v.trim()); }}
        onKeyDown={(e) => { if (e.key === 'Enter') done(); if (e.key === 'Escape') setShut(true); }} />
    </label>
  );
}

function Chat() {
  const lines = chat.value, log = useRef<HTMLOListElement>(null), box = useRef<HTMLInputElement>(null), mine = me.value;
  useEffect(() => { box.current?.focus({ preventScroll: true }); }, []);
  // reading them as they come in
  useEffect(() => { unread.value = 0; }, [lines.length]);
  useLayoutEffect(() => { if (log.current) log.current.scrollTop = log.current.scrollHeight; }, [lines.length]);
  const send = () => {
    const el = box.current!;
    if (write(el.value)) el.value = '';
    el.focus({ preventScroll: true });
  };
  return (
    <>
      <ol class="chatlog" ref={log}>
        {lines.length ? lines.map((l, i) => (
          <li key={i}><b style={{ color: l.colour }}>{l.from === mine ? 'You' : l.name || 'Someone'}</b> <span>{l.text}</span></li>
        )) : <li class="fine">Nothing written yet. Notes stay in the room while anyone's here.</li>}
      </ol>
      <div class="chatrow">
        <input ref={box} class="text" type="text" maxLength={500} placeholder="Write a note" aria-label="Write a note" enterKeyHint="send" spellcheck autocomplete="off"
          onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); send(); } else if (e.key === 'Escape') panel.value = null; }} />
        <button type="button" class="btn word" onClick={send}>Send</button>
      </div>
    </>
  );
}
