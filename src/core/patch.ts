// Differences between two documents. One mechanism serves undo-in-company, live collaboration
// and server storage: diff(before, after) on one machine, apply() everywhere else in the same
// order, and everyone ends up with the same film.
import type { AudioClip, Block, Cel, Doc, Layer, Tile } from './doc.ts';

type PlainLayer = Omit<Layer, 'track'>;

export interface ListPatch<T> {
  del: string[];
  /** insert-or-replace `item` right after `after` (null = first). `edit`: it was already there, so this
   *  changes or moves it; if someone has taken it away meanwhile, it stays away */
  put: { after: string | null; item: T; edit?: 1 }[];
}

export interface Patch {
  props?: Partial<Pick<Doc, 'name' | 'w' | 'h' | 'fps' | 'paper' | 'fx' | 'camera' | 'kind' | 'panels'>>;
  layers?: ListPatch<PlainLayer>;
  tracks?: Record<string, ListPatch<Block>>;
  audio?: ListPatch<AudioClip>;
  /** tile edits: untouched pixels are marked, so neighbours' strokes survive. `edit`: the drawing was
   *  already there; if someone has taken it away meanwhile, this doesn't bring it back */
  cels?: { id: string; gone?: true; edit?: 1; tiles: [number, Uint8Array][] }[];
}

/** pixel-level tile work, done by the engine */
export interface TileOps {
  diff(before: Tile | null, after: Tile | null): Uint8Array;
  merge(cur: Tile | null, patch: Uint8Array): Tile | null;
}

const PROPS = ['name', 'w', 'h', 'fps', 'paper', 'fx', 'camera', 'kind', 'panels'] as const;

function listDiff<T extends { id: string }>(a: readonly T[], b: readonly T[], same: (x: T, y: T) => boolean): ListPatch<T> | undefined {
  if (a === b) return;
  const ai = new Map(a.map((x, i) => [x.id, i]));
  const bIds = new Set(b.map((x) => x.id));
  const del = a.filter((x) => !bIds.has(x.id)).map((x) => x.id);
  const put: ListPatch<T>['put'] = [];
  const kept = a.filter((x) => bIds.has(x.id)).map((x) => x.id);
  // walk both lists: anything that isn't where the survivors already are gets re-inserted
  let k = 0;
  const moved = new Set<string>();
  b.forEach((item, i) => {
    while (k < kept.length && moved.has(kept[k])) k++;
    const after = i ? b[i - 1].id : null;
    const old = ai.get(item.id);
    if (old !== undefined && kept[k] === item.id) {
      k++;
      if (!same(a[old], item)) put.push({ after, item, edit: 1 });
    } else {
      moved.add(item.id);
      put.push(old === undefined ? { after, item } : { after, item, edit: 1 });
    }
  });
  return del.length || put.length ? { del, put } : undefined;
}

function listApply<T extends { id: string }>(a: readonly T[], p: ListPatch<T>, join?: (old: T | undefined, item: T) => T): T[] {
  const del = new Set(p.del);
  const out = a.filter((x) => !del.has(x.id));
  for (const { after, item, edit } of p.put) {
    const at = out.findIndex((x) => x.id === item.id);
    // a change to something someone else has since removed: their removal wins
    if (at < 0 && edit) continue;
    const old = at >= 0 ? out.splice(at, 1)[0] : undefined;
    let to = after === null ? 0 : out.findIndex((x) => x.id === after) + 1;
    if (after !== null && to === 0) to = at >= 0 ? at : out.length; // its neighbour is gone: stay put
    out.splice(to, 0, join ? join(old, item) : item);
  }
  return out;
}

const plain = ({ track: _, ...rest }: Layer): PlainLayer => rest;
const sameBlock = (a: Block, b: Block) => a === b || (a.cel === b.cel && a.hold === b.hold);
const samePlain = (a: Layer, b: Layer) =>
  a === b || (Object.keys(b) as (keyof Layer)[]).every((k) => k === 'track' || a[k] === b[k]);

export function diff(a: Doc, b: Doc, ops: TileOps): Patch {
  const p: Patch = {};
  const props = PROPS.filter((k) => a[k] !== b[k]);
  if (props.length) p.props = Object.fromEntries(props.map((k) => [k, b[k]]));
  if (a.layers !== b.layers) {
    const l = listDiff(a.layers, b.layers, samePlain);
    if (l) p.layers = { del: l.del, put: l.put.map((x) => ({ ...x, item: plain(x.item) })) };
    for (const lb of b.layers) {
      const la = a.layers.find((l) => l.id === lb.id);
      const t = listDiff(la?.track ?? [], lb.track, sameBlock);
      if (t) (p.tracks ??= {})[lb.id] = t;
    }
  }
  const au = listDiff(a.audio, b.audio, (x, y) => x === y);
  if (au) p.audio = au;
  if (a.cels !== b.cels) {
    const cels: NonNullable<Patch['cels']> = [];
    for (const id of a.cels.keys()) if (!b.cels.has(id)) cels.push({ id, gone: true, tiles: [] });
    for (const [id, cb] of b.cels) {
      const ca = a.cels.get(id);
      if (ca === cb) continue;
      const tiles: [number, Uint8Array][] = [];
      if (ca) for (const [i, t] of ca.tiles) if (!cb.tiles.has(i)) tiles.push([i, ops.diff(t, null)]);
      for (const [i, t] of cb.tiles) {
        const old = ca?.tiles.get(i) ?? null;
        if (old !== t) tiles.push([i, ops.diff(old, t)]);
      }
      if (!ca) cels.push({ id, tiles });
      else if (tiles.length) cels.push({ id, edit: 1, tiles });
    }
    if (cels.length) p.cels = cels;
  }
  return p;
}

/** The patch that takes back (or repeats) one of my own steps without taking anyone else's work
 *  with it: if somebody has since drawn on a sheet this step created, only my marks come off. */
export function step(cur: Doc, from: Doc, to: Doc, ops: TileOps): Patch {
  const p = diff(from, to, ops);
  const keep = new Set<string>();
  for (const c of p.cels ?? []) {
    const was = from.cels.get(c.id);
    if (!c.gone || !was || !cur.cels.has(c.id) || cur.cels.get(c.id) === was) continue;
    keep.add(c.id);
    delete c.gone;
    c.edit = 1;
    c.tiles = [...was.tiles].map(([i, t]) => [i, ops.diff(t, null)]);
  }
  // a sheet or layer that has since been drawn on by someone else stays on the timesheet
  const theirs = (b: Block) => b.cel !== null && cur.cels.has(b.cel) && (keep.has(b.cel) || !from.cels.has(b.cel));
  for (const [id, t] of Object.entries(p.tracks ?? {})) {
    const held = new Map((cur.layers.find((l) => l.id === id)?.track ?? []).filter(theirs).map((b) => [b.id, b.cel]));
    t.put = t.put.map((x) => (held.has(x.item.id) && !x.item.cel ? { ...x, item: { ...x.item, cel: held.get(x.item.id)! } } : x));
    t.del = t.del.filter((b) => !held.has(b));
  }
  if (p.layers) p.layers.del = p.layers.del.filter((id) => !cur.layers.find((l) => l.id === id)?.track.some(theirs));
  return p;
}

export const isEmpty = (p: Patch): boolean => !p.props && !p.layers && !p.tracks && !p.audio && !p.cels;

export function apply(d: Doc, p: Patch, ops: TileOps): Doc {
  let next: Doc = p.props ? { ...d, ...p.props } : d;
  if (p.layers)
    next = {
      ...next,
      layers: listApply<Layer>(next.layers, p.layers as ListPatch<Layer>, (old, item) => ({ ...item, track: old?.track ?? [] })),
    };
  if (p.tracks) {
    const tracks = p.tracks;
    next = { ...next, layers: next.layers.map((l) => (Object.hasOwn(tracks, l.id) ? { ...l, track: listApply(l.track, tracks[l.id]) } : l)) };
  }
  if (p.audio) next = { ...next, audio: listApply(next.audio, p.audio) };
  if (p.cels) {
    const cels = new Map<string, Cel>(next.cels);
    for (const c of p.cels) {
      if (c.gone) {
        cels.delete(c.id);
        continue;
      }
      if (c.edit && !cels.has(c.id)) continue;
      const tiles = new Map(cels.get(c.id)?.tiles);
      for (const [i, t] of c.tiles) {
        const m = ops.merge(tiles.get(i) ?? null, t);
        m ? tiles.set(i, m) : tiles.delete(i);
      }
      cels.set(c.id, { id: c.id, tiles });
    }
    next = { ...next, cels };
  }
  return next;
}
