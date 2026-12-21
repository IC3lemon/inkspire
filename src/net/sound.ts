// The parts of the voice path that need no browser: µ-law for when Opus isn't there, and the two small
// sound shapers that run on the audio thread. Those two are sent there as source text (net/voice.ts),
// so each has to stand entirely on its own: nothing from outside itself, everything set up in the constructor.

const BIAS = 0x84, CLIP = 32635;

/** 16-bit telephone µ-law, one byte a sample */
export function toUlaw(x: ArrayLike<number>): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(x.length);
  for (let i = 0; i < x.length; i++) {
    let s = Math.round(Math.max(-1, Math.min(1, x[i])) * 32767);
    const sign = s < 0 ? 0x80 : 0;
    if (sign) s = -s;
    s = Math.min(CLIP, s) + BIAS;
    let exp = 7;
    for (let mask = 0x4000; (s & mask) === 0 && exp > 0; mask >>= 1) exp--;
    out[i] = ~(sign | (exp << 4) | ((s >> (exp + 3)) & 0x0f)) & 0xff;
  }
  return out;
}

const FROM_ULAW = new Float32Array(256).map((_, i) => {
  const u = ~i & 0xff, exp = (u >> 4) & 7, s = ((((u & 0x0f) << 3) + BIAS) << exp) - BIAS;
  return (u & 0x80 ? -s : s) / 32768;
});
export function fromUlaw(b: Uint8Array): Float32Array<ArrayBuffer> {
  const out = new Float32Array(b.length);
  for (let i = 0; i < b.length; i++) out[i] = FROM_ULAW[b[i]];
  return out;
}

/** loudness of a frame, 0 (silence) to 1 (shouting), on a scale that suits a voice */
export function loudness(x: ArrayLike<number>): number {
  let s = 0;
  for (let i = 0; i < x.length; i++) s += x[i] * x[i];
  const db = 10 * Math.log10(s / Math.max(1, x.length) + 1e-12);
  return Math.max(0, Math.min(1, (db + 62) / 46));
}

/** Changes sample rate as samples stream through. Going down it averages whatever falls into each new
 *  sample (a rough low-pass, plenty for a voice); going up it draws straight lines between them. */
export class Resample {
  k: number;
  acc: number;
  sum: number;
  n: number;
  t: number;
  last: number;
  constructor(from: number, to: number) {
    this.k = from / to;
    this.acc = 0;
    this.sum = 0;
    this.n = 0;
    this.t = 0;
    this.last = 0;
  }
  push(x: ArrayLike<number>, out: (v: number) => void): void {
    const k = this.k;
    if (k === 1) {
      for (let i = 0; i < x.length; i++) out(x[i]);
    } else if (k > 1) {
      for (let i = 0; i < x.length; i++) {
        this.sum += x[i];
        this.n++;
        if (++this.acc >= k) {
          out(this.sum / this.n);
          this.acc -= k;
          this.sum = 0;
          this.n = 0;
        }
      }
    } else {
      for (let i = 0; i < x.length; i++) {
        const v = x[i];
        while (this.t < 1) {
          out(this.last + (v - this.last) * this.t);
          this.t += k;
        }
        this.t -= 1;
        this.last = v;
      }
    }
  }
}

/** Someone's voice waiting to be played. Frames come over the network in bursts and lulls; this keeps a
 *  little in hand so the voice comes out even, more when the line has been jumpy, and never lets it
 *  fall far behind. A lull after someone stops talking is just quiet, not a reason to wait longer. */
export class Jitter {
  rate: number;
  buf: Float32Array;
  r: number;
  w: number;
  size: number;
  want: number;
  playing: boolean;
  starved: number;
  clock: number;
  gain: number;
  constructor(rate: number) {
    this.rate = rate;
    this.buf = new Float32Array(rate * 2);
    this.r = 0;
    this.w = 0;
    this.size = 0;
    this.want = rate * 0.06;
    this.playing = false;
    this.starved = -1;
    this.clock = 0;
    this.gain = 0;
  }
  /** samples at the playback rate */
  put(x: ArrayLike<number>): void {
    const rate = this.rate, cap = this.buf.length;
    // ran dry a moment ago and the next bit has already come: the line is jumpy, keep more in hand
    if (this.starved >= 0) {
      if (this.clock - this.starved < rate * 0.25) this.want = Math.min(rate * 0.32, this.want + rate * 0.02);
      this.starved = -1;
    }
    for (let i = 0; i < x.length; i++) {
      this.buf[this.w] = x[i];
      this.w = (this.w + 1) % cap;
      if (this.size < cap) this.size++;
      else this.r = (this.r + 1) % cap;
    }
    // too far behind: skip ahead to where it should be
    if (this.size > this.want + rate * 0.22) {
      const skip = this.size - Math.round(this.want);
      this.r = (this.r + skip) % cap;
      this.size -= skip;
    }
  }
  /** fills `out` with what's due (silence when there's nothing). True while sound is coming out */
  take(out: Float32Array): boolean {
    const cap = this.buf.length;
    this.clock += out.length;
    if (!this.playing) {
      if (this.size < this.want) {
        out.fill(0);
        return false;
      }
      this.playing = true;
    }
    for (let i = 0; i < out.length; i++) {
      // a few milliseconds of fade either side, so starting and stopping never clicks
      const left = this.size;
      const to = left > 96 ? 1 : left / 96;
      this.gain += (to - this.gain) * 0.08;
      if (left) {
        out[i] = this.buf[this.r] * this.gain;
        this.r = (this.r + 1) % cap;
        this.size--;
      } else {
        out[i] = 0;
        if (this.playing) {
          this.playing = false;
          this.starved = this.clock;
          this.gain = 0;
        }
      }
    }
    // a steady line earns back the slack slowly
    if (this.playing && this.want > this.rate * 0.05) this.want -= out.length * 0.002;
    return this.playing;
  }
}
