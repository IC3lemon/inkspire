// Soundtrack: decoding, waveforms, sample-accurate playback and scrubbing.
import { signal } from '@preact/signals';
import { uid, type AudioClip, type Doc } from '../core/doc.ts';
import { commit, doc, say } from '../state.ts';

export interface Asset {
  bytes: Uint8Array<ArrayBuffer>;
  type: string;
  buffer: AudioBuffer | null;
  /** loudest sample per 1/100 s, 0..1 */
  peaks: Float32Array;
}
export const assets = new Map<string, Asset>();
/** bumps when an asset finishes decoding, so waveforms redraw */
export const decoded = signal(0);

let ctx: AudioContext | null = null;
let out: GainNode;
let playing: AudioBufferSourceNode[] = [];

function context(): AudioContext {
  if (!ctx) {
    ctx = new AudioContext({ latencyHint: 'interactive' });
    out = ctx.createGain();
    out.connect(ctx.destination);
  }
  if (ctx.state === 'suspended') void ctx.resume();
  return ctx;
}

export async function loadAsset(id: string, bytes: Uint8Array<ArrayBuffer>, type: string): Promise<Asset> {
  const a: Asset = { bytes, type, buffer: null, peaks: new Float32Array(0) };
  assets.set(id, a);
  // an offline context decodes without needing a click first
  const buf = await new OfflineAudioContext(2, 1, 48000).decodeAudioData(bytes.slice().buffer);
  const n = Math.ceil(buf.duration * 100), step = buf.sampleRate / 100, peaks = new Float32Array(n);
  for (let c = 0; c < buf.numberOfChannels; c++) {
    const d = buf.getChannelData(c);
    for (let i = 0; i < n; i++) {
      let m = peaks[i];
      for (let k = Math.floor(i * step), e = Math.min(d.length, Math.floor((i + 1) * step)); k < e; k += 4) m = Math.max(m, Math.abs(d[k]));
      peaks[i] = m;
    }
  }
  a.buffer = buf;
  a.peaks = peaks;
  decoded.value++;
  return a;
}

export async function addAudio(file: File, startSec: number): Promise<void> {
  const id = uid(16);
  try {
    const a = await loadAsset(id, new Uint8Array(await file.arrayBuffer()), file.type || 'audio/mpeg');
    const clip: AudioClip = {
      id: uid(), name: file.name.replace(/\.[^.]+$/, ''), asset: id, start: startSec, trim: 0, dur: a.buffer!.duration, gain: 1, muted: false,
    };
    commit({ ...doc.peek(), audio: [...doc.peek().audio, clip] });
  } catch {
    assets.delete(id);
    say(`Couldn't read ${file.name} as audio`);
  }
}

export const patchClip = (id: string, p: Partial<AudioClip>, key?: string): void => {
  const d = doc.peek();
  commit({ ...d, audio: d.audio.map((c) => (c.id === id ? { ...c, ...p } : c)) }, key);
};

/** plays every clip that overlaps film time [from, to), starting at `when` on the audio clock */
function schedule(c: AudioContext, d: Doc, from: number, to: number, when: number): void {
  for (const k of d.audio) {
    const b = assets.get(k.asset)?.buffer;
    if (!b || k.muted || k.gain <= 0 || k.start >= to || k.start + k.dur <= from) continue;
    const s = c.createBufferSource(), g = c.createGain();
    s.buffer = b;
    g.gain.value = k.gain;
    s.connect(g).connect(out);
    const late = Math.max(0, from - k.start), end = Math.min(to, k.start + k.dur);
    s.start(when + Math.max(0, k.start - from), k.trim + late, end - Math.max(from, k.start));
    s.onended = () => { playing = playing.filter((x) => x !== s); };
    playing.push(s);
  }
}

/** The playback clock: film time in seconds, or null once it has run past the end.
 *  Passes of a loop are queued ahead on the audio clock, so it comes round without a seam. */
export function startClock(d: Doc, from: number, span: readonly [number, number], loop: () => boolean): () => number | null {
  stopAudio();
  const [a, b] = span, len = b - a, first = b - from;
  const at = (t: number) => (t < first ? from + t : loop() ? a + ((t - first) % len) : null);
  const p0 = performance.now();
  if (!d.audio.length) return () => at((performance.now() - p0) / 1000);

  const c = context(), t0 = c.currentTime + 0.05;
  schedule(c, d, from, b, t0);
  let next = t0 + first;
  // the audio clock moves in steps, so ride the smooth one and lean gently towards it
  let offset = NaN;
  return () => {
    while (loop() && next < c.currentTime + 0.4) {
      schedule(c, d, a, b, next);
      next += len;
    }
    const smooth = (performance.now() - p0) / 1000, heard = c.currentTime - t0 - (c.outputLatency || 0), err = heard - smooth - offset;
    offset = Math.abs(err) < 0.08 ? offset + err * 0.04 : heard - smooth;
    return at(Math.max(0, smooth + offset));
  };
}
export function stopAudio(): void {
  for (const s of playing) try { s.stop(); } catch { /* not started yet */ }
  playing = [];
}

/** a short slice of sound while the playhead is dragged: how you find the syllable */
export function scrub(sec: number, len: number): void {
  const d = doc.peek();
  if (!d.audio.length) return;
  stopAudio();
  const c = context();
  for (const k of d.audio) {
    const b = assets.get(k.asset)?.buffer;
    if (!b || k.muted || sec < k.start || sec >= k.start + k.dur) continue;
    const s = c.createBufferSource(), g = c.createGain(), n = c.currentTime, l = Math.max(0.06, len);
    s.buffer = b;
    g.gain.setValueAtTime(0, n);
    g.gain.linearRampToValueAtTime(k.gain, n + 0.006);
    g.gain.setValueAtTime(k.gain, n + l - 0.012);
    g.gain.linearRampToValueAtTime(0, n + l);
    s.connect(g).connect(out);
    s.start(n, k.trim + sec - k.start, l);
    playing.push(s);
  }
}

/** the whole soundtrack as one buffer, for export */
export async function mixdown(d: Doc, seconds: number): Promise<AudioBuffer | null> {
  const clips = d.audio.filter((c) => !c.muted && c.gain > 0 && assets.get(c.asset)?.buffer && c.start < seconds);
  if (!clips.length) return null;
  const o = new OfflineAudioContext(2, Math.ceil(seconds * 48000), 48000);
  for (const k of clips) {
    const s = o.createBufferSource(), g = o.createGain();
    s.buffer = assets.get(k.asset)!.buffer;
    g.gain.value = k.gain;
    s.connect(g).connect(o.destination);
    const late = Math.max(0, -k.start);
    s.start(Math.max(0, k.start), k.trim + late, k.dur - late);
  }
  return o.startRendering();
}

// ── scratch voice track

let rec: MediaRecorder | null = null;
export const recording = signal(false);
export async function record(startSec: number): Promise<void> {
  if (rec) { rec.stop(); return; }
  try {
    const mic = await navigator.mediaDevices.getUserMedia({ audio: true });
    const r = (rec = new MediaRecorder(mic)), parts: Blob[] = [];
    r.ondataavailable = (e) => parts.push(e.data);
    r.onstop = () => {
      rec = null;
      recording.value = false;
      mic.getTracks().forEach((t) => t.stop());
      void addAudio(new File(parts, 'Voice.webm', { type: r.mimeType }), startSec);
    };
    r.start();
    recording.value = true;
  } catch {
    say('No microphone access');
  }
}
