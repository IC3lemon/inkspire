// Pencil on paper: filtered noise whose loudness and brightness follow the speed and weight of
// the stroke. Off by default; some people can't draw without it.

let ctx: AudioContext | null = null;
let gain: GainNode, band: BiquadFilterNode;
let last = { x: 0, y: 0, t: 0 };
let timer = 0;

function setup(): void {
  ctx = new AudioContext();
  const n = ctx.sampleRate * 2, buf = ctx.createBuffer(1, n, ctx.sampleRate), d = buf.getChannelData(0);
  // grit: noise with a slowly wandering amplitude, like a tip skipping over fibres
  let g = 0.5;
  for (let i = 0; i < n; i++) {
    if (i % 90 === 0) g += (Math.random() - g) * 0.5;
    d[i] = (Math.random() * 2 - 1) * (0.35 + g * 0.65);
  }
  const src = ctx.createBufferSource();
  src.buffer = buf;
  src.loop = true;
  band = ctx.createBiquadFilter();
  band.type = 'bandpass';
  band.Q.value = 0.55;
  const top = ctx.createBiquadFilter();
  top.type = 'lowpass';
  top.frequency.value = 7800;
  gain = ctx.createGain();
  gain.gain.value = 0;
  src.connect(band).connect(top).connect(gain).connect(ctx.destination);
  src.start();
}

export function scratch(x: number, y: number, p: number): void {
  if (!ctx) setup();
  if (ctx!.state === 'suspended') void ctx!.resume();
  const t = performance.now(), dt = Math.max(1, t - last.t);
  const v = Math.min(6, Math.hypot(x - last.x, y - last.y) / dt);
  const fresh = dt > 200;
  last = { x, y, t };
  if (fresh) return;
  const now = ctx!.currentTime;
  gain.gain.setTargetAtTime(Math.min(0.16, Math.sqrt(v) * 0.055 * (0.35 + p)), now, 0.012);
  band.frequency.setTargetAtTime(1500 + v * 620 + p * 500, now, 0.02);
  clearTimeout(timer);
  timer = window.setTimeout(hush, 60);
}
export function hush(): void {
  if (ctx) gain.gain.setTargetAtTime(0, ctx.currentTime, 0.02);
}
