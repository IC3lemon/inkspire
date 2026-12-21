// Turns a document and a frame number into a picture. Drawings live in an LRU pool of textures
// that remember which tiles they hold, so showing a drawing again — or a slightly different
// version of it — uploads only what changed.
import { lightAt } from '../sun.ts';
import { BLENDS, blockAt, celAt, hexToRgb, type Cel, type Doc, type Fx, type Layer, type Tile, type Tiles } from '../core/doc.ts';
import { fxDef } from '../core/fx.ts';
import type { Engine } from '../paint/engine.ts';
import { freeTarget, makeTarget, makeTexture, Program, type Target } from './gl.ts';
import { SHADERS } from './shaders.ts';

export interface Onion {
  layerId: string;
  before: number;
  after: number;
  opacity: number;
  /** 0 = every ghost equally strong, 1 = drops off fast */
  falloff: number;
  tint: number;
}
export interface Float {
  tex: WebGLTexture;
  w: number;
  h: number;
  /** page → float, row-major 3×3 */
  inv: readonly number[];
}
export interface FrameSpec {
  frame: number;
  paper: boolean;
  onion?: Onion | null;
  /** the drawing on the desk, which may be ahead of the document mid-stroke */
  live?: { layerId: string; cel: string } | null;
  float?: Float | null;
  /** strokes other people are making right now */
  ghosts?: readonly { layerId: string; cel: string }[];
  /** render a single layer, as drawn */
  only?: string;
  noFx?: boolean;
}
/** inv: device px → sheet. cam: sheet → page when looking through the camera, cs how close it is */
export interface View { inv: readonly number[]; scale: number; cam?: readonly number[] | null; cs?: number }
export interface Look {
  dpr: number;
  /** time of day, for the window */
  hour: number;
  /** how far the lamp has taken over from the sun, 0 to 1 */
  night: number;
  /** the leaves outside: how far they've swung, and how hard the wind is blowing */
  wind: readonly [number, number];
  /** the window is being resized: last table will do */
  rough: boolean;
  /** paper past the picture: left, top, right, bottom, page px */
  edge: readonly number[];
  paper: readonly number[];
  /** sheets lying underneath */
  under: number;
  /** 0 = not turning. 1 = all the way over */
  roll: number;
  /** the sheet being turned is the new one coming down */
  rollNew: boolean;
  bare: boolean;
  ants: boolean;
  guides: boolean;
  time: number;
}

interface Sheet {
  tex: WebGLTexture;
  cel: string;
  tiles: (Tile | undefined)[];
  src: Tiles | null;
  used: number;
  /** being painted on: an engine owns the contents */
  live: boolean;
  /** changes whenever the pixels do */
  version: number;
}
interface Item {
  tex: WebGLTexture;
  version: string;
  opacity: number;
  mode: number;
  clip: WebGLTexture | null;
  tint?: readonly number[];
}

const PREV = [0.91, 0.25, 0.2], NEXT = [0.12, 0.5, 0.86];
const ZERO = new Uint8Array(16384);

let versions = 1;

export class Compositor {
  readonly gl: WebGL2RenderingContext;
  private engine: Engine;
  private prog: Record<keyof typeof SHADERS, Program>;
  private w = 0;
  private h = 0;
  private tx = 0;
  private count = 0;
  private sheets: Sheet[] = [];
  private maxSheets = 24;
  private clock = 0;
  private frameClock = 0;
  private pool: Target[] = [];
  private later: Target[] = [];
  private levels: Target[][] = [];
  private accum!: [Target, Target];
  private out!: Target;
  private below!: Target;
  private belowKey = '';
  /** composed frames kept during playback, for films too big to hold drawing by drawing */
  private reel = new Map<string, Target>();
  private reelPx = 0;
  /** what present() shows when it isn't the frame just composed */
  private shown: Target | null = null;
  private fxCache = new Map<string, { key: string; t: Target }>();
  private grainTex: WebGLTexture;
  private selTex: WebGLTexture | null = null;
  private blank: WebGLTexture;
  private hdr: number;

  constructor(gl: WebGL2RenderingContext, engine: Engine) {
    this.gl = gl;
    this.engine = engine;
    this.hdr = gl.getExtension('EXT_color_buffer_float') ? gl.RGBA16F : gl.RGBA8;
    this.prog = Object.fromEntries(Object.entries(SHADERS).map(([k, s]) => [k, new Program(gl, s)])) as typeof this.prog;
    gl.bindVertexArray(gl.createVertexArray());
    gl.disable(gl.DEPTH_TEST);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    this.blank = makeTexture(gl, 1, 1, gl.RGBA8);
    this.grainTex = makeTexture(gl, 512, 512, gl.R8, 1, gl.REPEAT);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, 512, 512, gl.RED, gl.UNSIGNED_BYTE, engine.grain(0));
  }

  resize(w: number, h: number): void {
    if (w === this.w && h === this.h) return;
    const gl = this.gl;
    this.clearReel();
    for (const s of this.sheets) gl.deleteTexture(s.tex);
    for (const t of [...this.pool, ...this.levels.flat(), ...[...this.fxCache.values()].map((c) => c.t)]) if (t) freeTarget(gl, t);
    if (this.w) for (const t of [...this.accum, this.out, this.below]) freeTarget(gl, t);
    if (this.selTex) gl.deleteTexture(this.selTex);
    this.sheets = [];
    this.pool = [];
    this.levels = [];
    this.fxCache.clear();
    this.selTex = null;
    this.belowKey = '';
    this.w = w;
    this.h = h;
    this.tx = Math.ceil(w / 64);
    this.count = this.tx * Math.ceil(h / 64);
    this.accum = [makeTarget(gl, w, h), makeTarget(gl, w, h)];
    this.out = makeTarget(gl, w, h, gl.RGBA8, Math.floor(Math.log2(Math.max(w, h))) + 1);
    this.below = makeTarget(gl, w, h);
    // roughly 400 MB of drawings on the GPU: plenty for flipping, safe on shared-memory laptops
    this.maxSheets = Math.max(8, Math.min(160, Math.floor(400e6 / (w * h * 4))));
  }

  // ── drawings → textures

  private sheet(cel: string): Sheet {
    let s = this.sheets.find((x) => x.cel === cel);
    if (!s) {
      if (this.sheets.length >= this.maxSheets) {
        // anything used by the frame being composed right now is off limits
        for (const x of this.sheets) if (!x.live && x.used <= this.frameClock && (!s || x.used < s.used)) s = x;
      }
      if (!s) {
        s = { tex: makeTexture(this.gl, this.w, this.h, this.gl.RGBA8), cel, tiles: [], src: null, used: 0, live: false, version: 0 };
        this.sheets.push(s);
      }
      s.cel = cel;
      s.version = ++versions;
    }
    s.used = ++this.clock;
    return s;
  }

  private sync(s: Sheet, tiles: Tiles): void {
    if (s.live || s.src === tiles) return;
    let bound = false;
    for (let i = 0; i < this.count; i++) {
      const want = tiles.get(i);
      if (s.tiles[i] === want) continue;
      if (!bound) {
        this.gl.activeTexture(this.gl.TEXTURE0);
        this.gl.bindTexture(this.gl.TEXTURE_2D, s.tex);
        bound = true;
        s.version = ++versions;
      }
      this.uploadTile(i, want ? this.engine.inflate(want) : ZERO, 0, 64);
      s.tiles[i] = want;
    }
    s.src = tiles;
  }

  private uploadTile(i: number, px: Uint8Array<ArrayBuffer>, offset: number, stride: number): void {
    const gl = this.gl, x = (i % this.tx) * 64, y = Math.floor(i / this.tx) * 64;
    gl.pixelStorei(gl.UNPACK_ROW_LENGTH, stride);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, x, y, Math.min(64, this.w - x), Math.min(64, this.h - y), gl.RGBA, gl.UNSIGNED_BYTE, px, offset);
    gl.pixelStorei(gl.UNPACK_ROW_LENGTH, 0);
  }

  /** makes sure a drawing is on the GPU (used to stay ahead of playback). false = it already was */
  warm(cel: Cel): boolean {
    const s = this.sheet(cel.id), cold = s.src !== cel.tiles;
    this.sync(s, cel.tiles);
    return cold;
  }
  /** how many drawings fit on the GPU at once */
  get capacity(): number { return this.maxSheets; }

  has(key: string): boolean { return this.reel.has(key); }
  /** shows a frame already in the reel, or returns false */
  replay(key: string): boolean {
    this.shown = this.reel.get(key) ?? null;
    return !!this.shown;
  }
  /** puts the frame just composed in the reel, at the size it's being looked at */
  keep(key: string, scale: number): void {
    const w = Math.max(2, Math.round(this.w * scale)), h = Math.max(2, Math.round(this.h * scale));
    if (this.reelPx + w * h > 90e6) return; // ~360 MB
    const t = makeTarget(this.gl, w, h);
    this.small(t);
    this.reel.set(key, t);
    this.reelPx += w * h;
  }
  clearReel(): void {
    for (const t of this.reel.values()) freeTarget(this.gl, t);
    this.reel.clear();
    this.reelPx = 0;
    this.shown = null;
  }
  /** the composed frame, shrunk cleanly into a smaller target */
  private small(t: Target): void {
    const gl = this.gl;
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.out.tex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    gl.generateMipmap(gl.TEXTURE_2D);
    this.prog.copy.draw(t, { src: this.out.tex }, { size: [t.w, t.h] });
  }
  /** a little picture of the composed frame: cheap enough to take while somebody is working */
  thumb(w: number, h: number): Uint8ClampedArray<ArrayBuffer> {
    const gl = this.gl, t = makeTarget(gl, w, h), px = new Uint8Array(w * h * 4);
    this.small(t);
    gl.bindFramebuffer(gl.FRAMEBUFFER, t.fbo);
    gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, px);
    freeTarget(gl, t);
    return new Uint8ClampedArray(px.buffer);
  }

  /** from now on an engine writes straight into this drawing's texture */
  goLive(cel: string, tiles: Tiles): void {
    const s = this.sheet(cel);
    this.sync(s, tiles);
    s.live = true;
  }

  /** pushes the tiles an engine just repainted */
  pushLive(cel: string, e: Engine, dirty: readonly number[]): void {
    if (!dirty.length) return;
    const s = this.sheet(cel);
    this.gl.activeTexture(this.gl.TEXTURE0);
    this.gl.bindTexture(this.gl.TEXTURE_2D, s.tex);
    for (const i of dirty) {
      const x = (i % this.tx) * 64, y = Math.floor(i / this.tx) * 64;
      this.uploadTile(i, e.u8, e.work + (y * e.stride + x) * 4, e.stride);
      s.tiles[i] = ZERO; // matches nothing, so a later sync re-uploads it
    }
    s.src = null;
    s.version = ++versions;
  }

  /** the texture already shows `tiles`: take note, no upload. null = this drawing never happened */
  endLive(cel: string, tiles: Tiles | null): void {
    const s = this.sheets.find((x) => x.cel === cel);
    if (!s) return;
    s.live = false;
    if (tiles) {
      for (let i = 0; i < this.count; i++) s.tiles[i] = tiles.get(i);
      s.src = tiles;
    } else {
      s.src = null;
      s.cel = '';
    }
  }

  // ── compositing

  private grab(): Target { return this.pool.pop() ?? makeTarget(this.gl, this.w, this.h); }
  private drop(t: Target): void { this.pool.push(t); }

  private lay(i: Item): void {
    const gl = this.gl, size = [this.w, this.h], clipTex = i.clip ?? this.blank;
    if (i.mode === 0 || i.mode === 4) {
      gl.enable(gl.BLEND);
      gl.blendFuncSeparate(gl.ONE, i.mode === 4 ? gl.ONE : gl.ONE_MINUS_SRC_ALPHA, gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
      this.prog.over.draw(this.accum[0], { src: i.tex, clipTex }, { size, opacity: i.opacity, tint: i.tint ?? [0, 0, 0, 0], clip: !!i.clip });
      gl.disable(gl.BLEND);
    } else {
      this.prog.blend.draw(this.accum[1], { src: i.tex, back: this.accum[0].tex, clipTex }, { size, opacity: i.opacity, mode: i.mode, clip: !!i.clip });
      this.accum.reverse();
    }
  }

  /** a layer's picture at this frame with its effects applied */
  private layerTex(d: Doc, l: Layer, s: FrameSpec): { tex: WebGLTexture; version: string } | null {
    const live = s.live?.layerId === l.id ? s.live : null;
    const cel = live ? d.cels.get(live.cel) : celAt(d, l, s.frame);
    if (!cel && !live) return null;
    const sh = this.sheet(live ? live.cel : cel!.id);
    if (cel) this.sync(sh, cel.tiles);
    let tex = sh.tex, version = String(sh.version);
    let moved: Target | null = null;
    if (live && s.float) {
      const f = s.float;
      moved = this.grab();
      this.prog.float.draw(moved, { src: tex, flo: f.tex }, { size: [this.w, this.h], inv: f.inv, fsize: [f.w, f.h] });
      this.later.push(moved);
      tex = moved.tex;
      version = `f${++versions}`;
    }
    const fx = s.noFx ? [] : l.fx.filter((f) => f.on);
    if (!fx.length) return { tex, version };
    const key = `${version}|${this.fxKey(fx, s.frame)}`;
    const hit = this.fxCache.get(l.id);
    if (hit?.key === key) return { tex: hit.t.tex, version: key };
    const t = this.applyFx(tex, fx, s.frame);
    if (hit) this.later.push(hit.t);
    this.fxCache.set(l.id, { key, t });
    return { tex: t.tex, version: key };
  }

  private fxKey(fx: readonly Fx[], frame: number): string {
    return fx.map((f) => `${f.type}${JSON.stringify(f.p)}${fxDef(f.type).moving ? this.beat(f, frame) : ''}`).join();
  }
  private beat(f: Fx, frame: number): number { return Math.floor(frame / (f.p.hold || 1)); }

  compose(d: Doc, s: FrameSpec): Target {
    const gl = this.gl, size = [this.w, this.h];
    this.shown = null;
    this.frameClock = this.clock;
    const activeId = s.onion?.layerId ?? s.live?.layerId;
    const items: Item[] = [];
    let split = 0;
    let clipBase: { tex: WebGLTexture; version: string } | null = null;
    for (const l of d.layers) {
      if (l.id === activeId) {
        split = items.length;
        if (s.onion && l.visible) this.onion(d, l, s.frame, s.onion, items);
      }
      if (s.only ? l.id !== s.only : !l.visible) {
        if (!l.clip) clipBase = null;
        continue;
      }
      const pic = this.layerTex(d, l, s);
      if (!l.clip) clipBase = pic;
      const clip: typeof clipBase = l.clip && !s.only ? clipBase : null;
      if (l.clip && !s.only && !clip) continue;
      const how = { opacity: s.only ? 1 : l.opacity, mode: s.only ? 0 : BLENDS.indexOf(l.blend), clip: clip?.tex ?? null };
      if (pic) items.push({ tex: pic.tex, version: pic.version + (clip ? `/${clip.version}` : ''), ...how });
      for (const g of s.ghosts ?? []) {
        if (g.layerId !== l.id) continue;
        const sh = this.sheet(g.cel);
        items.push({ tex: sh.tex, version: `g${sh.version}`, ...how });
      }
    }

    const key = `${s.paper ? d.paper.colour + d.paper.grain : ''};` +
      items.slice(0, split).map((i) => `${i.version},${i.opacity},${i.mode},${i.tint ?? ''}`).join(';');
    if (split > 0 && key === this.belowKey) {
      this.prog.copy.draw(this.accum[0], { src: this.below.tex }, { size });
    } else {
      if (s.paper) {
        this.prog.paper.draw(this.accum[0], { grain: this.grainTex }, { colour: hexToRgb(d.paper.colour).map((v) => v / 255), amount: d.paper.grain });
      } else {
        gl.bindFramebuffer(gl.FRAMEBUFFER, this.accum[0].fbo);
        gl.clearColor(0, 0, 0, 0);
        gl.clear(gl.COLOR_BUFFER_BIT);
      }
      if (split > 0) {
        for (const i of items.slice(0, split)) this.lay(i);
        this.prog.copy.draw(this.below, { src: this.accum[0].tex }, { size });
        this.belowKey = key;
      }
    }
    for (const i of items.slice(split)) this.lay(i);

    const fx = s.noFx || s.only ? [] : d.fx.filter((f) => f.on);
    let src = this.accum[0].tex;
    if (fx.length) {
      const t = this.applyFx(src, fx, s.frame);
      this.later.push(t);
      src = t.tex;
    }
    this.prog.copy.draw(this.out, { src }, { size });
    for (const t of this.later) this.drop(t);
    this.later = [];
    return this.out;
  }

  private onion(d: Doc, l: Layer, frame: number, o: Onion, items: Item[]): void {
    const here = blockAt(l, frame), mine = here.block?.cel;
    const ghosts = (dir: -1 | 1, count: number, rgb: readonly number[]) => {
      const list: Item[] = [];
      for (let i = here.i + dir; list.length < count && i >= 0 && i < l.track.length; i += dir) {
        const id = l.track[i].cel, cel = id && d.cels.get(id);
        if (!cel || id === mine) continue;
        const sh = this.sheet(cel.id);
        this.sync(sh, cel.tiles);
        list.push({
          tex: sh.tex, version: `o${sh.version}`, mode: 0, clip: null, tint: [...rgb, o.tint],
          opacity: o.opacity * Math.pow(1 - o.falloff * 0.75, list.length),
        });
      }
      items.push(...list.reverse());
    };
    ghosts(-1, o.before, PREV);
    ghosts(1, o.after, NEXT);
  }

  // ── effects

  private level(i: number): Target[] {
    const k = 2 ** i, w = Math.max(1, Math.ceil(this.w / k)), h = Math.max(1, Math.ceil(this.h / k));
    return (this.levels[i] ??= [makeTarget(this.gl, w, h, this.hdr), makeTarget(this.gl, w, h, this.hdr)]);
  }

  /** gaussian at any radius for a near-constant price: shrink, blur small, grow back smoothly */
  private blurred(src: WebGLTexture, radius: number): Target {
    const P = this.prog;
    let sigma = Math.max(0.3, radius * 0.5), lv = 0;
    while (sigma > 3 && lv < 6) { sigma /= 2; lv++; }
    let cur = src, cw = this.w, ch = this.h;
    for (let i = 1; i <= lv; i++) {
      const t = this.level(i)[0];
      P.down.draw(t, { src: cur }, { size: [t.w, t.h], px: [1 / cw, 1 / ch] });
      [cur, cw, ch] = [t.tex, t.w, t.h];
    }
    const [a, b] = this.level(lv);
    P.gauss.draw(b, { src: cur }, { size: [b.w, b.h], dir: [1 / b.w, 0], sigma });
    P.gauss.draw(a, { src: b.tex }, { size: [a.w, a.h], dir: [0, 1 / a.h], sigma });
    let up = a;
    for (let i = lv - 1; i >= 0; i--) {
      const t = this.level(i)[1];
      P.down.draw(t, { src: up.tex }, { size: [t.w, t.h], px: [1 / up.w, 1 / up.h] });
      up = t;
    }
    return up;
  }

  private applyFx(src: WebGLTexture, fx: readonly Fx[], frame: number): Target {
    const size = [this.w, this.h], P = this.prog;
    const rgb = (n: number) => [(n >> 16) & 255, (n >> 8) & 255, n & 255].map((v) => v / 255);
    const ray = (deg: number, r: number) => [(Math.cos((deg * Math.PI) / 180) * r) / this.w, (Math.sin((deg * Math.PI) / 180) * r) / this.h];
    let cur = src, held: Target | null = null;
    for (const f of fx) {
      const p = f.p, to = this.grab(), T = { src: cur };
      switch (f.type) {
        case 'blur': P.copy.draw(to, { src: p.r > 0.2 ? this.blurred(cur, p.r).tex : cur }, { size }); break;
        case 'motion': P.motion.draw(to, T, { size, dir: ray(p.angle, p.r / 2) }); break;
        case 'glow': {
          const b = this.grab();
          P.bright.draw(b, T, { size, cut: p.cut });
          P.glow.draw(to, { ...T, halo: this.blurred(b.tex, p.r).tex }, { size, k: p.k, tint: [...rgb(p.colour), p.tint] });
          this.drop(b);
          break;
        }
        case 'outline': P.outline.draw(to, T, { size, r: p.r, colour: rgb(p.colour) }); break;
        case 'colour': P.colour.draw(to, T, { size, hue: p.hue, sat: p.sat, lum: p.lum, con: p.con }); break;
        case 'split': P.split.draw(to, T, { size, dir: ray(p.angle, p.r) }); break;
        case 'boil': P.boil.draw(to, T, { size, r: p.r, scale: p.size, seed: (this.beat(f, frame) % 97) + 1 }); break;
        case 'tone': P.tone.draw(to, T, { size, cell: p.size, angle: p.angle, keep: p.keep }); break;
        case 'pixel': P.pixel.draw(to, T, { size, cell: p.size }); break;
        case 'grain': P.grain.draw(to, T, { size, k: p.k, scale: p.size, seed: (frame % 61) + 1 }); break;
        case 'vignette': P.vignette.draw(to, T, { size, k: p.k, soft: p.soft }); break;
      }
      if (held) this.drop(held);
      held = to;
      cur = to.tex;
    }
    return held!;
  }

  // ── screen and back

  setSelection(mask: Uint8Array<ArrayBuffer> | null, offset = 0, stride = 0): void {
    const gl = this.gl;
    if (!mask) {
      if (this.selTex) gl.deleteTexture(this.selTex);
      this.selTex = null;
      return;
    }
    this.selTex ??= makeTexture(gl, this.w, this.h, gl.R8);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.selTex);
    gl.pixelStorei(gl.UNPACK_ROW_LENGTH, stride);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, this.w, this.h, gl.RED, gl.UNSIGNED_BYTE, mask, offset);
    gl.pixelStorei(gl.UNPACK_ROW_LENGTH, 0);
  }

  makeFloat(px: Uint8Array<ArrayBuffer>, w: number, h: number): WebGLTexture {
    const gl = this.gl;
    const t = makeTexture(gl, w, h, gl.RGBA8, Math.floor(Math.log2(Math.max(w, h))) + 1);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, px);
    gl.generateMipmap(gl.TEXTURE_2D);
    return t;
  }

  /** the table only changes with the window, the light and the wind */
  private table: Target | null = null;
  private leaves: Target | null = null;
  private tableKey = '';
  private setTable(dpr: number, hour: number, night: number, wind: readonly [number, number], rough: boolean): Target {
    const gl = this.gl, w = gl.drawingBufferWidth, h = gl.drawingBufferHeight, key = `${w},${h},${dpr},${hour},${night},${wind[1] ? wind : 0}`;
    if (this.table && (key === this.tableKey || (rough && this.table.w >= w && this.table.h >= h))) return this.table;
    if (!this.table || this.table.w !== w || this.table.h !== h) {
      if (this.table) freeTarget(gl, this.table);
      this.table = makeTarget(gl, w, h);
    }
    // the light through the leaves is soft, so it's worked out a point every couple of CSS px
    const k = Math.max(1, Math.round(dpr * 2)), lw = Math.ceil(w / k), lh = Math.ceil(h / k);
    if (!this.leaves || this.leaves.w !== lw || this.leaves.h !== lh) {
      if (this.leaves) freeTarget(gl, this.leaves);
      this.leaves = makeTarget(gl, lw, lh);
    }
    this.prog.leaflight.draw(this.leaves, {}, { full: [w, h], dpr, hour, night, wind, k });
    this.prog.desk.draw(this.table, { lit: this.leaves.tex }, { size: [w, h], lsize: [lw, lh], dpr, hour, night, k });
    this.tableKey = key;
    return this.table;
  }

  /** the sheet that was on top, kept while it's being turned over */
  private prev: Target | null = null;
  keepForTurn(): void {
    if (!this.prev || this.prev.w !== this.w || this.prev.h !== this.h) {
      if (this.prev) freeTarget(this.gl, this.prev);
      this.prev = makeTarget(this.gl, this.w, this.h);
    }
    this.prog.copy.draw(this.prev, { src: this.out.tex }, { size: [this.w, this.h] });
  }

  present(v: View, o: Look): void {
    const cs = v.cam ? (v.cs ?? 1) : 1, gl = this.gl, pic = this.shown ?? this.out, mip = !this.shown && v.scale / cs < 0.95;
    const table = this.setTable(o.dpr, o.hour, o.night, o.wind, o.rough);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, pic.tex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, mip ? gl.LINEAR_MIPMAP_LINEAR : gl.LINEAR);
    if (mip) gl.generateMipmap(gl.TEXTURE_2D);
    const sun = lightAt(o.hour, o.night);
    this.prog.present.draw(null, { src: pic.tex, prev: this.prev?.tex ?? this.blank, sel: this.selTex ?? this.blank, table: table.tex }, {
      inv: v.inv, size: [this.w, this.h], edge: o.edge, paper: o.paper, scale: v.scale, height: gl.drawingBufferHeight, time: o.time,
      under: o.under, roll: o.roll, rollNew: o.rollNew, bare: o.bare, ants: o.ants && !!this.selTex, guides: o.guides, night: o.night, dpr: o.dpr,
      hour: o.hour, sh: [sun.x * o.dpr, sun.y * o.dpr, sun.blur * o.dpr], lens: !!v.cam, cam: v.cam ?? [1, 0, 0, 0, 1, 0, 0, 0, 1], cs,
    });
  }

  /** reads the composed picture: premultiplied RGBA, top row first */
  read(into: Uint8Array<ArrayBuffer>, offset = 0, stride = this.w, x = 0, y = 0, w = this.w, h = this.h): void {
    const gl = this.gl;
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.out.fbo);
    gl.pixelStorei(gl.PACK_ROW_LENGTH, stride);
    gl.readPixels(x, y, w, h, gl.RGBA, gl.UNSIGNED_BYTE, into, offset);
    gl.pixelStorei(gl.PACK_ROW_LENGTH, 0);
  }

  /** forgets effect results for layers that no longer exist */
  tidy(d: Doc): void {
    for (const [id, c] of this.fxCache) {
      if (d.layers.some((l) => l.id === id)) continue;
      this.drop(c.t);
      this.fxCache.delete(id);
    }
  }
}
