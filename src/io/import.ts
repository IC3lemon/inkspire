// Anything dropped, pasted or picked: films, sound, pictures.
import { addAudio } from '../audio/audio.ts';
import { uid, type Doc } from '../core/doc.ts';
import { addDrawing } from '../film.ts';
import { leaveRoom, room } from '../net/room.ts';
import { doc, frame, panel, playing, say } from '../state.ts';
import { openDoc, pastePixels, settle } from '../studio.ts';
import { fit } from '../view.ts';
import { fromFile, saveNow, treatAsNew } from './store.ts';

/** The one way to put a different film on the desk: what's there is saved first, and a room is left
 *  before anything changes, so a new film never lands on top of somebody else's. */
export async function swap(next: () => Promise<Doc | null>): Promise<boolean> {
  settle();
  playing.value = false;
  await saveNow();
  if (room.peek()) {
    leaveRoom();
    await saveNow();
  }
  const d = await next();
  if (!d) return false;
  openDoc(d);
  fit();
  panel.value = null;
  return true;
}

export async function bring(files: readonly File[]): Promise<void> {
  const pics: File[] = [];
  for (const f of files) {
    if (f.name.endsWith('.ink')) {
      const d = await fromFile(f).catch(() => null);
      if (!d) say(`${f.name} isn't an inkspire film`);
      else {
        // a copy of its own, so opening an old backup can't write over the film it came from
        await swap(async () => {
          treatAsNew();
          return { ...d, id: uid() };
        });
        say(`Opened ${d.name}`);
      }
      return;
    }
    if (f.type.startsWith('audio/') || f.type.startsWith('video/') || /\.(mp3|wav|ogg|m4a|flac|aac|opus)$/i.test(f.name)) await addAudio(f, frame.peek() / doc.peek().fps);
    else if (f.type.startsWith('image/')) pics.push(f);
    else say(`Don't know what to do with ${f.name}`);
  }
  // several pictures at once are a sequence: one per drawing
  pics.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
  for (const [i, f] of pics.entries()) {
    if (i) { settle(); addDrawing(); }
    await place(f);
  }
  if (pics.length > 1) settle();
}

async function place(f: File): Promise<void> {
  let bmp: ImageBitmap;
  try {
    bmp = await createImageBitmap(f);
  } catch {
    return say(`Couldn't read ${f.name}`);
  }
  const d = doc.peek(), k = Math.min(1, d.w / bmp.width, d.h / bmp.height);
  const w = Math.max(1, Math.round(bmp.width * k)), h = Math.max(1, Math.round(bmp.height * k));
  const c = new OffscreenCanvas(w, h), g = c.getContext('2d')!;
  g.imageSmoothingQuality = 'high';
  g.drawImage(bmp, 0, 0, w, h);
  bmp.close();
  const img = g.getImageData(0, 0, w, h).data, px = new Uint8Array(img.buffer);
  for (let i = 0; i < px.length; i += 4) {
    const a = px[i + 3] / 255;
    px[i] = Math.round(px[i] * a);
    px[i + 1] = Math.round(px[i + 1] * a);
    px[i + 2] = Math.round(px[i + 2] * a);
  }
  pastePixels({ w, h, x: Math.round((d.w - w) / 2), y: Math.round((d.h - h) / 2), px });
}
