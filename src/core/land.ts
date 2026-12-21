// Putting a finished stroke down. The drawing it was made on may have changed while the pen was down:
// in company somebody can draw on it too, take the drawing back, or take the whole page (or its layer)
// away. Only the pixels this stroke changed ever move; nothing the engine still remembers from a
// drawing that has gone can come along with them.
import { editTiles, NO_TILES, setTrack, type Doc, type Tile, type Tiles } from './doc.ts';
import type { TileOps } from './patch.ts';

/** what was on the desk when the stroke began */
export interface Desk {
  layer: string;
  block: string;
  cel: string;
  /** the page was blank: this stroke starts its drawing */
  fresh: boolean;
  /** the drawing as it was loaded */
  tiles: Tiles;
}

export interface Landed {
  doc: Doc;
  /** the drawing the stroke went onto */
  cel: string;
  /** the film's copy of that drawing is exactly what the engine holds, tile for tile */
  same: boolean;
}

/** `edits`: whole tiles as the engine has them now (null = emptied). null = the page has gone, and the stroke with it */
export function land(d: Doc, s: Desk, edits: Map<number, Tile | null>, ops: TileOps): Landed | null {
  const l = d.layers.find((x) => x.id === s.layer), block = l?.track.find((b) => b.id === s.block);
  if (!l || !block) return null;
  // the marks go on whatever drawing the page has now; if the drawing was taken back, on a sheet of their own
  const cel = block.cel ?? s.cel, now = d.cels.get(cel)?.tiles ?? NO_TILES;
  onto(now, s.tiles, edits, ops);
  if (block.cel !== cel) d = setTrack(d, l.id, l.track.map((b) => (b.id === block.id ? { ...b, cel } : b)));
  return { doc: editTiles(d, cel, edits), cel, same: cel === s.cel && now === s.tiles };
}

/** edits made against `was`, put onto the drawing as it is `now`: only the pixels that changed travel */
export function onto(now: Tiles, was: Tiles, edits: Map<number, Tile | null>, ops: TileOps): Map<number, Tile | null> {
  if (now !== was)
    for (const [i, t] of edits) {
      const theirs = now.get(i) ?? null, mine = was.get(i) ?? null;
      if (theirs !== mine) edits.set(i, ops.merge(theirs, ops.diff(mine, t)));
    }
  return edits;
}
