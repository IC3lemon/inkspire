// Film out: MP4, WebM, GIF, PNG sequence.
import { keysOf, shotAt } from '../core/camera.ts';
import { celAt, docLength, type Doc } from '../core/doc.ts';
import { isMoving } from '../core/fx.ts';
import { mixdown } from '../audio/audio.ts';
import { gpu, invalidate, settle, unmultiply } from '../studio.ts';
import { busy, doc, playing, range, say } from '../state.ts';
import { download, fileName } from './store.ts';
import type { VideoCodec } from 'mediabunny';

export type Format = 'mp4' | 'webm' | 'gif' | 'png';
export interface ExportOptions { format: Format; scale: number; paper: boolean; picked: boolean }

class Stopped extends Error {}
const breathe = () => new Promise((r) => setTimeout(r));

/** yields each distinct picture once with how long it stays up, so held frames cost nothing */
async function* frames(d: Doc, from: number, to: number, w: number, h: number, paper: boolean, alive: () => boolean, progress: (done: number) => void) {
  const full = new OffscreenCanvas(d.w, d.h), fg = full.getContext('2d', { willReadFrequently: true })!;
  const out = new OffscreenCanvas(w, h), og = out.getContext('2d', { willReadFrequently: true, alpha: !paper })!;
  og.imageSmoothingQuality = 'high';
  const px = new Uint8Array(d.w * d.h * 4), img = new ImageData(new Uint8ClampedArray(px.buffer), d.w, d.h);
  const restless = isMoving(d.fx) || d.layers.some((l) => l.visible && isMoving(l.fx)), cam = keysOf(d).length > 0;
  // a held drawing is one picture, unless the camera moves over it
  const look = (f: number) => (restless ? String(f) : d.layers.map((l) => (l.visible ? (celAt(d, l, f)?.id ?? '') : '')).join()) + (cam ? JSON.stringify(shotAt(d, f)) : '');
  for (let f = from; f <= to;) {
    if (!alive()) throw new Stopped();
    let n = 1;
    while (f + n <= to && look(f + n) === look(f)) n++;
    gpu.compose(d, { frame: f, paper });
    gpu.read(px);
    unmultiply(px);
    fg.putImageData(img, 0, 0);
    og.setTransform(1, 0, 0, 1, 0, 0);
    og.clearRect(0, 0, w, h);
    if (!cam) og.drawImage(full, 0, 0, w, h);
    else {
      // through the camera: what it frames fills the picture, and past the page there's more paper
      const o = shotAt(d, f);
      if (paper) { og.fillStyle = d.paper.colour; og.fillRect(0, 0, w, h); }
      og.setTransform(w / d.w, 0, 0, h / d.h, 0, 0);
      og.translate(d.w / 2, d.h / 2);
      og.scale(1 / o.s, 1 / o.s);
      og.rotate(-o.r);
      og.translate(-o.x, -o.y);
      og.drawImage(full, 0, 0);
      og.setTransform(1, 0, 0, 1, 0, 0);
    }
    yield { canvas: out, ctx: og, frame: f - from, count: n };
    progress((f + n - from) / (to - from + 1));
    f += n;
    await breathe();
  }
}

export async function exportFilm(o: ExportOptions): Promise<void> {
  settle();
  playing.value = false;
  const d = doc.peek(), r = o.picked ? range.peek() : null;
  const from = r?.from ?? 0, to = Math.min(r?.to ?? Infinity, docLength(d) - 1), n = to - from + 1;
  const even = (v: number) => Math.max(2, Math.round((v * o.scale) / 2) * 2);
  const w = even(d.w), h = even(d.h), name = fileName(d);
  let live = true;
  busy.value = { text: 'Exporting', done: 0, cancel: () => { live = false; } };
  const film = () => frames(d, from, to, w, h, o.paper, () => live, (done) => { busy.value = { ...busy.peek()!, done }; });
  try {
    if (o.format === 'gif') {
      const { GIFEncoder, quantize, applyPalette } = await import('gifenc');
      const gif = GIFEncoder();
      let shown = 0; // GIF time is in hundredths; carry the rounding so long films stay in step
      for await (const { ctx, frame, count } of film()) {
        const px = ctx.getImageData(0, 0, w, h).data, until = Math.round(((frame + count) * 100) / d.fps);
        const format = o.paper ? 'rgb565' : 'rgba4444';
        const palette = quantize(px, 256, { format, oneBitAlpha: !o.paper }), index = applyPalette(px, palette, format);
        const clear = palette.findIndex((c) => c[3] === 0);
        gif.writeFrame(index, w, h, { palette, delay: (until - shown) * 10, ...(clear >= 0 && !o.paper ? { transparent: true, transparentIndex: clear, dispose: 2 } : {}) });
        shown = until;
      }
      gif.finish();
      download(new Blob([gif.bytes()], { type: 'image/gif' }), `${name}.gif`);
    } else if (o.format === 'png') {
      const files: { name: string; data: Uint8Array<ArrayBuffer> }[] = [];
      for await (const { canvas, frame, count } of film()) {
        const data = new Uint8Array(await (await canvas.convertToBlob({ type: 'image/png' })).arrayBuffer());
        for (let k = 0; k < count; k++) files.push({ name: `${name}_${String(frame + k + 1).padStart(4, '0')}.png`, data });
      }
      download(zip(files), `${name}.zip`);
    } else download(await video(o.format, film, { d, n, w, h, from }), `${name}.${o.format}`);
  } catch (e) {
    if (!(e instanceof Stopped)) throw e;
  } finally {
    busy.value = null;
    invalidate();
  }
}

const CODECS: Record<'mp4' | 'webm', VideoCodec[]> = { mp4: ['avc', 'hevc', 'av1'], webm: ['vp9', 'av1', 'vp8'] };
interface VideoOptions {
  d: Doc; n: number; w: number; h: number; from: number;
  codec?: VideoCodec;
  /** bits per second; very high quality if not given */
  bitrate?: number;
  /** handed the first picture, as it goes into the video */
  first?: (c: OffscreenCanvas) => Promise<void>;
  /** the pictures this many times over; the sound plays once */
  repeat?: number;
}

async function video(format: 'mp4' | 'webm', film: () => ReturnType<typeof frames>, o: VideoOptions): Promise<Blob> {
  const mb = await import('mediabunny');
  const { d, n, w, h } = o;
  const vc = o.codec ?? (await mb.getFirstEncodableVideoCodec(CODECS[format], { width: w, height: h }));
  if (!vc) throw new Error(`This browser can't encode ${format.toUpperCase()} video at ${w}×${h}. Try GIF or PNG.`);
  const output = new mb.Output({ format: format === 'mp4' ? new mb.Mp4OutputFormat() : new mb.WebMOutputFormat(), target: new mb.BufferTarget() });
  const stage = new OffscreenCanvas(w, h), g = stage.getContext('2d', { alpha: false })!;
  const src = new mb.CanvasSource(stage, { codec: vc, quality: o.bitrate ? new mb.Quality({ bitrate: o.bitrate }) : mb.QUALITY_VERY_HIGH });
  output.addVideoTrack(src, { frameRate: d.fps });

  const shifted = { ...d, audio: d.audio.map((a) => ({ ...a, start: a.start - o.from / d.fps })).filter((a) => a.start + a.dur > 0) };
  const sound = await mixdown(shifted, n / d.fps);
  let track: InstanceType<typeof mb.AudioBufferSource> | null = null;
  if (sound) {
    const ac = await mb.getFirstEncodableAudioCodec(format === 'mp4' ? ['aac', 'opus'] : ['opus'], { numberOfChannels: 2, sampleRate: 48000 });
    if (ac) {
      track = new mb.AudioBufferSource({ codec: ac, quality: mb.QUALITY_HIGH });
      output.addAudioTrack(track);
    }
  }
  await output.start();
  if (track && sound) await track.add(sound);
  g.fillStyle = '#fff';
  try {
    for (let r = 0; r < (o.repeat ?? 1); r++) {
      for await (const { canvas, frame, count } of film()) {
        g.fillRect(0, 0, w, h);
        g.drawImage(canvas, 0, 0);
        if (frame === 0 && r === 0) await o.first?.(stage);
        for (let k = 0; k < count; k++) await src.add((r * n + frame + k) / d.fps, 1 / d.fps);
      }
    }
  } catch (e) {
    await output.cancel();
    throw e;
  }
  await output.finalize();
  return new Blob([output.target.buffer!], { type: `video/${format}` });
}

export interface Clip { video: Blob; poster: Blob; w: number; h: number; duration: number; sound: boolean }

/** the film as a short clip to show other people: no longer than `seconds`, no bigger than `side` on its longest
 * edge, MP4 where this browser can make one (it plays everywhere) and WebM where it can't, with its first
 * picture as a cover. Null if it was stopped. */
export async function clip(o: { seconds: number; side: number; picked: boolean; alive: () => boolean; progress: (done: number) => void }): Promise<Clip | null> {
  settle();
  playing.value = false;
  const d = doc.peek(), r = o.picked ? range.peek() : null;
  const from = r?.from ?? 0, to = Math.min(r?.to ?? Infinity, docLength(d) - 1, from + Math.round(o.seconds * d.fps) - 1), n = to - from + 1;
  const scale = Math.min(1, o.side / Math.max(d.w, d.h)), even = (v: number) => Math.max(2, Math.round((v * scale) / 2) * 2);
  // a very short film (a single drawing, say) goes round until it's a second long: browsers won't show a
  // video of a frame or two
  const repeat = Math.max(1, Math.ceil(d.fps / n)), w = even(d.w), h = even(d.h), duration = (n * repeat) / d.fps;
  const mb = await import('mediabunny');
  const can = async (format: 'mp4' | 'webm', codecs: VideoCodec[]) => {
    const codec = await mb.getFirstEncodableVideoCodec(codecs, { width: w, height: h });
    return codec ? { format, codec } : null;
  };
  const how = (await can('mp4', ['avc'])) ?? (await can('webm', ['vp9', 'vp8', 'av1'])) ?? (await can('mp4', ['av1', 'hevc']));
  if (!how) throw new Error("This browser can't make video, so it can't post. Try another browser.");
  // drawings are mostly still paper, so this is plenty, and twenty seconds stays well under the 15 MB a post can be
  const bitrate = Math.min(3_000_000, Math.max(800_000, (w * h * d.fps) / 4));
  let poster: Blob | null = null;
  const first = async (c: OffscreenCanvas) => {
    poster = await c.convertToBlob({ type: 'image/webp', quality: 0.82 });
    // Safari makes PNGs when asked for WebP, which can be big
    if (poster.type !== 'image/webp') poster = await c.convertToBlob({ type: 'image/jpeg', quality: 0.85 });
  };
  try {
    const film = () => frames(d, from, to, w, h, true, o.alive, o.progress);
    const v = await video(how.format, film, { d, n, w, h, from, codec: how.codec, bitrate, first, repeat });
    return poster && { video: v, poster, w, h, duration, sound: d.audio.some((a) => !a.muted) };
  } catch (e) {
    if (e instanceof Stopped) return null;
    throw e;
  } finally {
    invalidate();
  }
}

/** PNGs are already compressed, so a plain "stored" archive is all that's needed */
export function zip(files: { name: string; data: Uint8Array<ArrayBuffer> }[]): Blob {
  const table = Array.from({ length: 256 }, (_, n) => {
    for (let k = 0; k < 8; k++) n = n & 1 ? 0xedb88320 ^ (n >>> 1) : n >>> 1;
    return n >>> 0;
  });
  const parts: Uint8Array<ArrayBuffer>[] = [], index: Uint8Array<ArrayBuffer>[] = [];
  let at = 0;
  const sums = new Map<Uint8Array, number>();
  for (const f of files) {
    let c = sums.get(f.data);
    if (c === undefined) {
      c = 0xffffffff;
      for (const b of f.data) c = table[(c ^ b) & 255] ^ (c >>> 8);
      c = (c ^ 0xffffffff) >>> 0;
      sums.set(f.data, c);
    }
    const nm = new TextEncoder().encode(f.name);
    const head = (central: boolean) => {
      const b = new Uint8Array((central ? 46 : 30) + nm.length), v = new DataView(b.buffer), o = central ? 2 : 0;
      v.setUint32(0, central ? 0x02014b50 : 0x04034b50, true);
      if (central) v.setUint16(4, 20, true);
      v.setUint16(4 + o, 20, true);
      v.setUint16(6 + o, 0x0800, true);
      v.setUint16(12 + o, 0x21, true);
      v.setUint32(14 + o, c!, true);
      v.setUint32(18 + o, f.data.length, true);
      v.setUint32(22 + o, f.data.length, true);
      v.setUint16(26 + o, nm.length, true);
      if (central) v.setUint32(42, at, true);
      b.set(nm, central ? 46 : 30);
      return b;
    };
    const h = head(false);
    index.push(head(true));
    parts.push(h, f.data);
    at += h.length + f.data.length;
  }
  const size = index.reduce((n, b) => n + b.length, 0), end = new Uint8Array(22), v = new DataView(end.buffer);
  v.setUint32(0, 0x06054b50, true);
  v.setUint16(8, files.length, true);
  v.setUint16(10, files.length, true);
  v.setUint32(12, size, true);
  v.setUint32(16, at, true);
  return new Blob([...parts, ...index, end], { type: 'application/zip' });
}

// ── pictures: a drawing, or a comic's pages

export type PictureFormat = 'png' | 'jpeg' | 'webp';
const MIME: Record<PictureFormat, string> = { png: 'image/png', jpeg: 'image/jpeg', webp: 'image/webp' };

/** one page as a picture, `scale` times the page's size. JPEG has no see-through, so it always has its paper */
export function picture(d: Doc, f: number, scale: number, paper: boolean): OffscreenCanvas {
  const px = new Uint8Array(d.w * d.h * 4);
  gpu.compose(d, { frame: f, paper });
  gpu.read(px);
  unmultiply(px);
  const full = new OffscreenCanvas(d.w, d.h);
  full.getContext('2d')!.putImageData(new ImageData(new Uint8ClampedArray(px.buffer), d.w, d.h), 0, 0);
  if (scale === 1) return full;
  const out = new OffscreenCanvas(Math.max(1, Math.round(d.w * scale)), Math.max(1, Math.round(d.h * scale))), g = out.getContext('2d')!;
  g.imageSmoothingQuality = 'high';
  g.drawImage(full, 0, 0, out.width, out.height);
  return out;
}
async function encode(c: OffscreenCanvas, format: PictureFormat, paperColour: string): Promise<Blob> {
  if (format === 'jpeg') {
    // flattened onto its paper first, or see-through parts come out black
    const flat = new OffscreenCanvas(c.width, c.height), g = flat.getContext('2d')!;
    g.fillStyle = paperColour;
    g.fillRect(0, 0, c.width, c.height);
    g.drawImage(c, 0, 0);
    c = flat;
  }
  const b = await c.convertToBlob({ type: MIME[format], quality: format === 'png' ? undefined : 0.92 });
  // some browsers make a PNG when asked for something they can't write
  if (b.type !== MIME[format]) throw new Error(`This browser can't make ${format.toUpperCase()} pictures. Try PNG.`);
  return b;
}

/** the page in front of you, as a picture file */
export async function exportPicture(o: { format: PictureFormat; scale: number; paper: boolean; page?: number }): Promise<void> {
  settle();
  const d = doc.peek(), f = o.page ?? 0;
  try {
    const b = await encode(picture(d, f, o.scale, o.paper || o.format === 'jpeg'), o.format, d.paper.colour);
    const many = docLength(d) > 1;
    download(b, `${fileName(d)}${many ? `_${f + 1}` : ''}.${o.format === 'jpeg' ? 'jpg' : o.format}`);
  } finally {
    invalidate();
  }
}

export type PagesAs = 'pages' | 'strip' | 'pdf';
/** the longest a picture can be in most browsers */
const TALLEST = 32000;

/** every page of a comic: a picture each (in a zip), one long strip to scroll down, or a PDF */
export async function exportPages(o: { as: PagesAs; format: 'png' | 'jpeg'; scale: number; paper: boolean }): Promise<void> {
  settle();
  playing.value = false;
  const d = doc.peek(), n = docLength(d), name = fileName(d);
  let live = true;
  busy.value = { text: 'Exporting', done: 0, cancel: () => { live = false; } };
  const step = async (i: number) => { busy.value = { ...busy.peek()!, done: (i + 1) / n }; await breathe(); if (!live) throw new Stopped(); };
  try {
    if (o.as === 'pages') {
      const files: { name: string; data: Uint8Array<ArrayBuffer> }[] = [];
      for (let f = 0; f < n; f++) {
        const b = await encode(picture(d, f, o.scale, o.paper || o.format === 'jpeg'), o.format, d.paper.colour);
        files.push({ name: `${name}_${String(f + 1).padStart(3, '0')}.${o.format === 'jpeg' ? 'jpg' : 'png'}`, data: new Uint8Array(await b.arrayBuffer()) });
        await step(f);
      }
      download(zip(files), `${name}.zip`);
    } else if (o.as === 'strip') {
      // as tall as browsers allow: past that, smaller
      const scale = Math.min(o.scale, TALLEST / (d.h * n));
      const w = Math.round(d.w * scale), h = Math.round(d.h * scale), strip = new OffscreenCanvas(w, h * n), g = strip.getContext('2d')!;
      for (let f = 0; f < n; f++) {
        g.drawImage(picture(d, f, scale, o.paper || o.format === 'jpeg'), 0, f * h, w, h);
        await step(f);
      }
      download(await encode(strip, o.format, d.paper.colour), `${name}.${o.format === 'jpeg' ? 'jpg' : 'png'}`);
      if (scale < o.scale) say(`It came out ${Math.round((scale / o.scale) * 100)}% of the size you asked for: browsers can't make a picture any longer`, 6000);
    } else {
      const pages: { jpeg: Uint8Array<ArrayBuffer>; w: number; h: number }[] = [];
      for (let f = 0; f < n; f++) {
        const c = picture(d, f, o.scale, true);
        pages.push({ jpeg: new Uint8Array(await (await encode(c, 'jpeg', d.paper.colour)).arrayBuffer()), w: c.width, h: c.height });
        await step(f);
      }
      download(pdf(pages, d.name), `${name}.pdf`);
    }
  } catch (e) {
    if (!(e instanceof Stopped)) throw e;
  } finally {
    busy.value = null;
    invalidate();
  }
}

/** a PDF of whole-page pictures, at 150 pictures' pixels to the inch. Pictures are JPEG, which PDF takes as it is */
export function pdf(pages: readonly { jpeg: Uint8Array<ArrayBuffer>; w: number; h: number }[], title: string): Blob {
  const enc = new TextEncoder(), parts: Uint8Array<ArrayBuffer>[] = [], at: number[] = [];
  let size = 0;
  const put = (b: Uint8Array<ArrayBuffer> | string) => { const u = typeof b === 'string' ? enc.encode(b) : b; parts.push(u as Uint8Array<ArrayBuffer>); size += u.length; };
  const obj = (n: number, body: string, stream?: Uint8Array<ArrayBuffer>) => {
    at[n] = size;
    put(`${n} 0 obj\n${body}\n`);
    if (stream) { put('stream\n'); put(stream); put('\nendstream\n'); }
    put('endobj\n');
  };
  // PDF strings are bytes; anything past ASCII is left out of the title rather than garbled
  const safe = title.replace(/[^\x20-\x7e]/g, '').replace(/[()\\]/g, (c) => '\\' + c) || 'inkspire';
  put('%PDF-1.4\n%\xe2\xe3\xcf\xd3\n');
  const kids = pages.map((_, i) => `${4 + i * 3} 0 R`).join(' ');
  obj(1, '<< /Type /Catalog /Pages 2 0 R >>');
  obj(2, `<< /Type /Pages /Kids [${kids}] /Count ${pages.length} >>`);
  obj(3, `<< /Title (${safe}) /Producer (inkspire) >>`);
  pages.forEach((p, i) => {
    const page = 4 + i * 3, img = page + 1, ink = page + 2, W = +((p.w * 72) / 150).toFixed(2), H = +((p.h * 72) / 150).toFixed(2);
    obj(page, `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${W} ${H}] /Resources << /XObject << /P ${img} 0 R >> >> /Contents ${ink} 0 R >>`);
    obj(img, `<< /Type /XObject /Subtype /Image /Width ${p.w} /Height ${p.h} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${p.jpeg.length} >>`, p.jpeg);
    const draw = enc.encode(`q ${W} 0 0 ${H} 0 0 cm /P Do Q`) as Uint8Array<ArrayBuffer>;
    obj(ink, `<< /Length ${draw.length} >>`, draw);
  });
  const count = 4 + pages.length * 3, xref = size;
  put(`xref\n0 ${count}\n0000000000 65535 f \n`);
  for (let n = 1; n < count; n++) put(`${String(at[n]).padStart(10, '0')} 00000 n \n`);
  put(`trailer\n<< /Size ${count} /Root 1 0 R /Info 3 0 R >>\nstartxref\n${xref}\n%%EOF\n`);
  return new Blob(parts, { type: 'application/pdf' });
}
