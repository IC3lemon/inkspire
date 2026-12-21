// Talking while drawing. Voices travel over the room's own connection and the server passes them on,
// so it works wherever drawing does (a phone on mobile data, a laptop behind a router) with no new
// ports and nothing peer-to-peer to get stuck behind a carrier's NAT. The mic is off until you ask for
// it, and only then does the browser ask for permission.
//
// Each 20 ms of voice goes out as Opus (WebCodecs) when this browser can make it and everyone in the
// room can play it, otherwise as 16 kHz µ-law. Quiet isn't sent at all. On the way in, each person
// has a little buffer that smooths out the network before their voice is played.
import { signal } from '@preact/signals';
import { ears, live, me, news, people, transmit, type Voice } from './room.ts';
import { fromUlaw, Jitter, loudness, Resample, toUlaw } from './sound.ts';

/** the mic in the UI; false hides it everywhere */
export const VOICE_READY = true;
export const mic = signal<'off' | 'asking' | 'on'>('off');
/** who is talking right now, me included */
export const talking = signal<ReadonlySet<string>>(new Set());
/** how loud I am, 0–1, for the little meter by the mic */
export const level = signal(0);
/** what has gone through, for checking it works */
export const stats = { sent: 0, heard: 0, played: 0, codec: '' };

const OPUS = { codec: 'opus', sampleRate: 48000, numberOfChannels: 1 } as const;
let opusIn = false, opusOut = false;
/** Opus where every listener can play it (about 24 kbps a talker); false sends everyone µ-law (about 128 kbps) */
const TRY_OPUS = true;
const ready = (async () => {
  if (!TRY_OPUS) return;
  try { opusIn = typeof AudioDecoder !== 'undefined' && !!(await AudioDecoder.isConfigSupported(OPUS)).supported; } catch { /* no WebCodecs */ }
  try { opusOut = typeof AudioEncoder !== 'undefined' && !!(await AudioEncoder.isConfigSupported({ ...OPUS, bitrate: 24000 })).supported; } catch { /* no WebCodecs */ }
})();
ears.mic = () => ({ on: mic.peek() === 'on', opus: opusIn });
void ready.then(() => { if (live()) transmit({ t: 'mic', ...ears.mic() }); });

// ── the audio thread: one module, two processors

const WORKLET = `
const Resample = (${Resample.toString()});
const Jitter = (${Jitter.toString()});
class Capture extends AudioWorkletProcessor {
  constructor(o) {
    super();
    const rate = o.processorOptions.rate;
    this.rs = new Resample(sampleRate, rate);
    this.len = Math.round(rate / 50);
    this.f = new Float32Array(this.len);
    this.n = 0;
    this.done = false;
    this.port.onmessage = () => { this.done = true; };
    this.put = (v) => {
      this.f[this.n++] = v;
      if (this.n === this.len) { this.port.postMessage(this.f, [this.f.buffer]); this.f = new Float32Array(this.len); this.n = 0; }
    };
  }
  process(inputs) {
    const ch = inputs[0] && inputs[0][0];
    if (ch) this.rs.push(ch, this.put);
    return !this.done;
  }
}
class Play extends AudioWorkletProcessor {
  constructor() {
    super();
    this.j = new Jitter(sampleRate);
    this.rs = null;
    this.from = 0;
    this.done = false;
    this.out = [];
    this.port.onmessage = (e) => {
      if (!e.data.pcm) { this.done = true; return; }
      if (e.data.rate !== this.from) { this.from = e.data.rate; this.rs = new Resample(this.from, sampleRate); }
      this.out.length = 0;
      this.rs.push(e.data.pcm, (v) => this.out.push(v));
      this.j.put(this.out);
    };
  }
  process(_, outputs) {
    const o = outputs[0] && outputs[0][0];
    if (o) this.j.take(o);
    return !this.done;
  }
}
registerProcessor('ink-capture', Capture);
registerProcessor('ink-play', Play);
`;

let ctx: AudioContext | null = null, master: GainNode | null = null, loading: Promise<void> | null = null, loaded = false;
/** the audio context, made (or woken) inside a tap or click so the browser lets it make sound */
function context(): AudioContext {
  if (!ctx) {
    try { ctx = new AudioContext({ sampleRate: 48000, latencyHint: 'interactive' }); } catch { ctx = new AudioContext({ latencyHint: 'interactive' }); }
    master = ctx.createGain();
    master.connect(ctx.destination);
    loading = addWorklet(ctx).then(() => { loaded = true; });
  }
  if (ctx.state !== 'running') ctx.resume().catch(() => {});
  return ctx;
}
const workletUrl = URL.createObjectURL(new Blob([WORKLET], { type: 'text/javascript' }));
const addWorklet = (c: BaseAudioContext): Promise<void> => c.audioWorklet.addModule(workletUrl);

// a browser that won't play sound until it's been touched: the next touch wakes it
let waking = false;
function wake(): void {
  if (waking || !ctx || ctx.state === 'running') return;
  waking = true;
  const go = () => { waking = false; removeEventListener('pointerdown', go, true); removeEventListener('keydown', go, true); context(); };
  addEventListener('pointerdown', go, true);
  addEventListener('keydown', go, true);
}

// ── my voice, out

let stream: MediaStream | null = null, capture: AudioWorkletNode | null = null, source: MediaStreamAudioSourceNode | null = null;
let side: AudioContext | null = null, sink: GainNode | null = null;
let encoder: AudioEncoder | null = null, stamp = 0, lastV = 0, hang = 0, before: Float32Array<ArrayBuffer>[] = [];
const down = { r: new Resample(48000, 16000) };

export async function toggleMic(): Promise<void> {
  if (mic.peek() !== 'off') return micOff();
  if (!live()) return;
  if (!navigator.mediaDevices?.getUserMedia) {
    news('This page can only use a mic over https', { key: 'mic', life: 5000 });
    return;
  }
  mic.value = 'asking';
  // woken now, while the tap still counts
  const c = context();
  try {
    stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 } });
  } catch (e) {
    mic.value = 'off';
    const no = e instanceof DOMException && (e.name === 'NotAllowedError' || e.name === 'SecurityError');
    news(no ? 'The mic wasn’t allowed. It can be let in from the address bar' : 'No mic could be found', { key: 'mic', life: 5000 });
    return;
  }
  if (mic.peek() !== 'asking' || !live()) return micOff();
  await ready;
  try {
    await loading;
    const rate = opusOut ? 48000 : 16000;
    let at: AudioContext = c;
    try {
      source = c.createMediaStreamSource(stream);
    } catch {
      // some browsers can't take a mic at a sample rate other than its own: give it a context of its own
      side = new AudioContext();
      await addWorklet(side);
      at = side;
      source = side.createMediaStreamSource(stream);
    }
    capture = new AudioWorkletNode(at, 'ink-capture', { processorOptions: { rate }, numberOfOutputs: 1 });
    // kept running by a silent line to the speakers
    sink = at.createGain();
    sink.gain.value = 0;
    source.connect(capture).connect(sink).connect(at.destination);
    capture.port.onmessage = (e) => frame(e.data as Float32Array<ArrayBuffer>);
    if (opusOut) startEncoder();
    stats.codec = opusOut ? 'opus' : 'ulaw';
  } catch {
    news('The mic couldn’t be started here', { key: 'mic', life: 5000 });
    return micOff();
  }
  mic.value = 'on';
  transmit({ t: 'mic', ...ears.mic() });
}

function startEncoder(): void {
  try {
    encoder = new AudioEncoder({
      output: (chunk) => {
        const d = new Uint8Array(chunk.byteLength);
        chunk.copyTo(d);
        transmit({ t: 'voice', c: 1, d, v: lastV });
        stats.sent++;
      },
      error: () => { encoder = null; },
    });
    encoder.configure({ ...OPUS, bitrate: 24000, opus: { frameDuration: 20000, application: 'voip', signal: 'voice' } } as AudioEncoderConfig);
  } catch {
    try {
      encoder?.configure({ ...OPUS, bitrate: 24000 });
    } catch {
      encoder = null;
    }
  }
  stamp = 0;
}

export function micOff(): void {
  const was = mic.peek();
  mic.value = 'off';
  for (const t of stream?.getTracks() ?? []) t.stop();
  stream = null;
  capture?.port.postMessage(0);
  source?.disconnect();
  capture?.disconnect();
  sink?.disconnect();
  source = capture = sink = null;
  void side?.close();
  side = null;
  if (encoder && encoder.state !== 'closed') encoder.close();
  encoder = null;
  before = [];
  hang = 0;
  level.value = 0;
  quiet(me.peek());
  if (was === 'on' && live()) transmit({ t: 'mic', ...ears.mic() });
}

/** 20 ms from the mic */
function frame(x: Float32Array<ArrayBuffer>): void {
  if (mic.peek() !== 'on') return;
  const l = loudness(x);
  level.value = l;
  // a voice, and a moment after it so words aren't clipped at the end
  if (l > 0.2) hang = 22;
  else if (hang > 0) hang--;
  if (!hang) {
    // the start of the next word is in here somewhere: keep a little
    before.push(x);
    if (before.length > 3) before.shift();
    return;
  }
  speaking(me.peek(), 6);
  for (const b of before) out(b, l);
  before = [];
  out(x, l);
}

function out(x: Float32Array<ArrayBuffer>, l: number): void {
  if (!live()) return;
  const v = Math.round(l * 99);
  // Opus only if everyone listening can play it
  if (encoder && encoder.state === 'configured' && x.length === 960 && people.peek().every((p) => p.opus)) {
    lastV = v;
    const a = new AudioData({ format: 'f32-planar', sampleRate: 48000, numberOfFrames: x.length, numberOfChannels: 1, timestamp: stamp, data: x });
    stamp += 20000;
    encoder.encode(a);
    a.close();
    return;
  }
  let pcm: ArrayLike<number> = x;
  if (x.length === 960) {
    const y: number[] = [];
    down.r.push(x, (s) => y.push(s));
    pcm = y;
  }
  transmit({ t: 'voice', c: 2, d: toUlaw(pcm), v });
  stats.sent++;
}

// ── their voices, in

interface Player { node: AudioWorkletNode; dec: AudioDecoder | null; t: number }
const players = new Map<string, Player>();

function player(id: string): Player | null {
  const c = context();
  if (c.state !== 'running') wake();
  if (!loaded || !master) return null;
  let p = players.get(id);
  if (!p) {
    const node = new AudioWorkletNode(c, 'ink-play', { numberOfInputs: 0, numberOfOutputs: 1, outputChannelCount: [1] });
    node.connect(master);
    p = { node, dec: null, t: 0 };
    players.set(id, p);
  }
  return p;
}

function decoder(p: Player): AudioDecoder | null {
  if (p.dec && p.dec.state !== 'closed') return p.dec;
  try {
    const dec = new AudioDecoder({
      output: (a) => {
        const pcm = new Float32Array(a.numberOfFrames);
        try {
          a.copyTo(pcm, { planeIndex: 0, format: 'f32-planar' });
        } catch {
          // a decoder that only hands out whole numbers
          const s = new Int16Array(a.numberOfFrames * a.numberOfChannels);
          a.copyTo(s, { planeIndex: 0 });
          for (let i = 0; i < pcm.length; i++) pcm[i] = s[i * a.numberOfChannels] / 32768;
        }
        // counted before it's handed over: handing it over empties it here
        stats.played += pcm.length;
        p.node.port.postMessage({ pcm, rate: a.sampleRate }, [pcm.buffer]);
        a.close();
      },
      error: () => { p.dec = null; },
    });
    dec.configure(OPUS);
    p.dec = dec;
  } catch {
    p.dec = null;
  }
  return p.dec;
}

function hear(m: Voice): void {
  const id = m.from;
  if (!id || !m.d?.length) return;
  stats.heard++;
  speaking(id, m.v);
  const p = player(id);
  if (!p) return;
  if (m.c === 2) {
    const pcm = fromUlaw(m.d);
    stats.played += pcm.length;
    p.node.port.postMessage({ pcm, rate: 16000 }, [pcm.buffer]);
  } else if (opusIn) {
    const dec = decoder(p);
    if (!dec) return;
    try {
      dec.decode(new EncodedAudioChunk({ type: 'key', timestamp: p.t, data: m.d }));
      p.t += 20000;
    } catch {
      p.dec = null;
    }
  }
}

function forget(id: string): void {
  const p = players.get(id);
  players.delete(id);
  quiet(id);
  if (!p) return;
  p.node.port.postMessage({});
  p.node.disconnect();
  if (p.dec && p.dec.state !== 'closed') p.dec.close();
}

ears.hear = hear;
ears.gone = forget;
ears.stop = () => {
  micOff();
  for (const id of [...players.keys()]) forget(id);
};

// ── who's talking

const hush = new Map<string, number>();
/** a frame of someone's voice at loudness v (0–99): they're talking for the next moment */
function speaking(id: string, v: number): void {
  if (!id || v < 6) return;
  clearTimeout(hush.get(id));
  hush.set(id, window.setTimeout(() => quiet(id), 420));
  if (!talking.peek().has(id)) talking.value = new Set([...talking.peek(), id]);
}
function quiet(id: string): void {
  clearTimeout(hush.get(id));
  hush.delete(id);
  if (!talking.peek().has(id)) return;
  const s = new Set(talking.peek());
  s.delete(id);
  talking.value = s;
}

/** for checking: how loud the room's voices are coming out right now */
let meter: AnalyserNode | null = null;
/** how loud the voices coming out of this browser are right now (for checking it works) */
export function outputLevel(): number {
  if (!ctx || !master) return 0;
  if (!meter) { meter = ctx.createAnalyser(); master.connect(meter); }
  const buf = new Float32Array(meter.fftSize);
  meter.getFloatTimeDomainData(buf);
  return Math.sqrt(buf.reduce((s, v) => s + v * v, 0) / buf.length);
}
