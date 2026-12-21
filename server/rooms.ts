// A room is one film and the people drawing it. This file knows nothing about HTTP: give it a
// socket and it does the rest, so it can be tested without a network.
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { mkdir, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Doc } from '../src/core/doc.ts';
import { pack, unpack } from '../src/core/pack.ts';
import { apply, type Patch } from '../src/core/patch.ts';
import type { Chat, Join, Message } from '../src/net/room.ts';
import { Engine } from '../src/paint/engine.ts';

export interface Pipe {
  send(b: Uint8Array): void;
  close(code: number, reason: string): void;
}
interface Member { who: Join; client: string; pipe: Pipe; notes: Bucket; voice: Bucket }
interface Sound { type: string; bytes: Uint8Array<ArrayBuffer> }
interface Stored { v: 1; doc: Doc; sounds: Record<string, Sound>; seen: Record<string, number> }

export const LIMITS = {
  people: 12, film: 400e6, sounds: 120e6, rooms: 200,
  /** a note: this long at most, the last this many kept for whoever comes in later, and so many in a burst, then one every so often */
  note: 500, notes: 50, noteBurst: 5, noteEvery: 1500,
  /** voice is passed straight on, never kept: frames this big at most, about 50 a second (20 ms each) with a little slack */
  voiceBytes: 1024, voiceBurst: 25, voiceEvery: 1000 / 60,
};

/** lets things through at a steady rate, with a little saved up for a burst */
class Bucket {
  private readonly burst: number;
  private readonly every: number;
  private left: number;
  private at = Date.now();
  constructor(burst: number, every: number) {
    this.burst = this.left = burst;
    this.every = every;
  }
  take(): boolean {
    const now = Date.now();
    this.left = Math.min(this.burst, this.left + (now - this.at) / this.every);
    this.at = now;
    if (this.left < 1) return false;
    this.left--;
    return true;
  }
}

/** one line of plain text: no control characters, no runs of blank space */
const line = (v: unknown, max: number): string => (typeof v === 'string' ? v : '').replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g, ' ').replace(/\s{2,}/g, ' ').trim().slice(0, max);
const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? v : 0);

const wasm = new WebAssembly.Module(readFileSync(new URL('../src/paint/engine.wasm', import.meta.url)));

class Room {
  readonly id: string;
  private readonly shop: Rooms;
  /** its own little engine, so a malformed drawing can never reach another room */
  private readonly engine = new Engine(wasm);
  private doc: Doc | null = null;
  private sounds = new Map<string, Sound>();
  private members = new Map<string, Member>();
  /** last edit applied per browser, so a reconnect never applies one twice */
  private seen = new Map<string, number>();
  /** the same browser keeps the same id (and so its colour) when it comes back */
  private ids = new Map<string, string>();
  private names = 0;
  /** the last few notes, for whoever comes in later. Kept in memory only */
  private chat: Chat[] = [];
  private bytes = 0;
  private dirty = false;
  private timer: ReturnType<typeof setTimeout> | null = null;

  constructor(id: string, shop: Rooms, from?: Stored) {
    this.id = id;
    this.shop = shop;
    this.engine.setup(64, 64, donor);
    if (from) {
      this.doc = from.doc;
      this.sounds = new Map(Object.entries(from.sounds));
      this.seen = new Map(Object.entries(from.seen));
      this.weigh();
    }
  }

  get empty(): boolean { return this.members.size === 0; }
  get full(): boolean { return this.members.size >= LIMITS.people; }

  add(pipe: Pipe, client: string, name: string): { receive: (b: Uint8Array) => void; leave: () => void } {
    // the same browser coming back before its old connection was noticed missing
    for (const [id, m] of this.members) if (m.client === client) { this.remove(id); m.pipe.close(4001, 'Opened in another place'); }
    const id = this.ids.get(client) ?? `p${++this.names}`;
    this.ids.set(client, id);
    const who: Join = { id, name: line(name, 40), mic: false, opus: true };
    const me: Member = { who, client, pipe, notes: new Bucket(LIMITS.noteBurst, LIMITS.noteEvery), voice: new Bucket(LIMITS.voiceBurst, LIMITS.voiceEvery) };
    this.tell(me, { t: 'welcome', you: who.id, seen: this.seen.get(client) ?? 0, people: [...this.members.values()].map((m) => m.who), doc: this.doc, chat: this.chat });
    for (const [id, s] of this.sounds) this.tell(me, { t: 'asset', id, ...s });
    this.others(who.id, { t: 'join', who });
    this.members.set(who.id, me);
    // an old connection of this browser may only now be noticed closing: it can no longer speak for the new one
    const mine = () => this.members.get(who.id) === me;
    return {
      receive: (b) => {
        if (!mine()) return;
        try {
          this.handle(me, unpack<Message>(b), b);
        } catch (e) {
          console.error(`[${this.id}] bad message from ${who.id}:`, e instanceof Error ? e.message : e);
          this.remove(who.id);
          pipe.close(4002, 'Something went wrong in that room. Your copy is safe.');
        }
      },
      leave: () => { if (mine()) this.remove(who.id); },
    };
  }

  private handle(me: Member, m: Message, raw: Uint8Array): void {
    const from = me.who.id;
    switch (m.t) {
      case 'init':
        if (this.doc) return; // someone beat them to it
        this.doc = checked(m.doc);
        this.weigh();
        return this.save();
      case 'patch': {
        if (!this.doc) return;
        if (m.n <= (this.seen.get(me.client) ?? 0)) return this.tell(me, { t: 'ack', n: m.n });
        this.bytes += raw.length;
        if (this.bytes > LIMITS.film) this.weigh();
        if (this.bytes > LIMITS.film) throw new Error('film too large');
        this.doc = checked(apply(this.doc, m.p as Patch, this.engine));
        this.seen.set(me.client, m.n);
        this.tell(me, { t: 'ack', n: m.n });
        this.others(from, { t: 'patch', n: 0, p: m.p, from });
        return this.save();
      }
      case 'asset': {
        if (this.sounds.has(m.id) || !/^[a-z0-9]{1,40}$/.test(m.id)) return;
        const total = [...this.sounds.values()].reduce((n, s) => n + s.bytes.length, m.bytes.length);
        if (total > LIMITS.sounds) throw new Error('too much sound');
        this.sounds.set(m.id, { type: String(m.type).slice(0, 80), bytes: m.bytes });
        this.others(from, { t: 'asset', id: m.id, type: m.type, bytes: m.bytes });
        return this.save();
      }
      case 'name':
        me.who.name = line(m.name, 40);
        return this.others(from, { t: 'name', name: me.who.name, from });
      case 'at':
        return this.others(from, {
          t: 'at', x: m.x === null ? null : num(m.x), y: num(m.y), frame: Math.trunc(num(m.frame)), layer: String(m.layer ?? '').slice(0, 40), down: !!m.down, from,
        });
      case 'pen': case 'ink': case 'lift':
        return this.others(from, { ...m, from });
      case 'chat': {
        const text = line(m.text, LIMITS.note);
        if (!text || !me.notes.take()) return;
        const c: Chat = { from, name: me.who.name, text, at: Date.now() };
        this.chat.push(c);
        if (this.chat.length > LIMITS.notes) this.chat.splice(0, this.chat.length - LIMITS.notes);
        return this.others(from, { t: 'chat', ...c });
      }
      case 'bye':
        // leaving on purpose; the connection closing after this changes nothing
        return this.remove(from, true);
      case 'mic':
        me.who.mic = !!m.on;
        me.who.opus = !!m.opus;
        return this.others(from, { t: 'mic', on: me.who.mic, opus: me.who.opus, from });
      case 'voice': {
        // passed straight on to the others in the room, never kept, and never more than a voice needs
        if (!(m.d instanceof Uint8Array) || m.d.length === 0 || m.d.length > LIMITS.voiceBytes || (m.c !== 1 && m.c !== 2) || !me.voice.take()) return;
        return this.others(from, { t: 'voice', c: m.c, d: m.d, v: Math.max(0, Math.min(99, Math.round(num(m.v)))), from });
      }
    }
  }

  private remove(id: string, bye = false): void {
    if (!this.members.delete(id)) return;
    this.others(id, bye ? { t: 'gone', id, bye } : { t: 'gone', id });
    if (this.empty) this.shop.idle(this);
  }
  private tell(m: Member, msg: Message): void { m.pipe.send(pack(msg)); }
  private others(id: string, msg: Message): void {
    if (this.members.size < (this.members.has(id) ? 2 : 1)) return;
    const b = pack(msg);
    for (const [k, m] of this.members) if (k !== id) m.pipe.send(b);
  }

  private weigh(): void {
    this.bytes = 0;
    for (const c of this.doc!.cels.values()) for (const t of c.tiles.values()) this.bytes += t.length;
  }

  private save(): void {
    this.dirty = true;
    // bigger films are written less often
    this.timer ??= setTimeout(() => void this.flush(), 3000 + this.bytes / 10_000);
  }
  async flush(): Promise<void> {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    if (!this.dirty || !this.doc) return;
    this.dirty = false;
    const b = pack({ v: 1, doc: this.doc, sounds: Object.fromEntries(this.sounds), seen: Object.fromEntries(this.seen) } satisfies Stored), file = this.shop.file(this.id);
    try {
      await writeFile(`${file}.new`, b);
      await rename(`${file}.new`, file);
    } catch (e) {
      this.dirty = true;
      console.error(`[${this.id}] couldn't save:`, e instanceof Error ? e.message : e);
    }
  }
}

/** one engine builds the paper textures, every room borrows them */
const donor = new Engine(wasm);
donor.setup(64, 64);

/** refuses a film that would be unreasonable to hold or to draw */
function checked(d: Doc): Doc {
  const size = (v: number) => Number.isInteger(v) && v >= 16 && v <= 4096;
  const ok = size(d.w) && size(d.h) && d.fps >= 1 && d.fps <= 120 && typeof d.name === 'string' && d.name.length <= 200 && d.layers.length >= 1 &&
    d.layers.length <= 200 && d.audio.length <= 200 && d.cels instanceof Map && d.layers.every((l) => l.track.length <= 50_000);
  if (!ok) throw new Error('not a film');
  return d;
}

export class Rooms {
  private readonly dir: string;
  private open = new Map<string, Room>();

  constructor(dir: string) { this.dir = dir; }

  file(id: string): string { return join(this.dir, `${id}.room`); }

  async enter(id: string, create: boolean, pipe: Pipe, client: string, name: string): Promise<ReturnType<Room['add']> | null> {
    const no = (why: string) => { pipe.close(4004, why); return null; };
    if (!/^[a-z0-9]{12,40}$/.test(id) || !/^[a-z0-9]{8,40}$/.test(client)) return no('That room link looks broken');
    let r = this.open.get(id);
    if (!r) {
      if (this.open.size >= LIMITS.rooms) return no('The server is full. Try again later.');
      if (existsSync(this.file(id))) r = new Room(id, this, unpack<Stored>(new Uint8Array(readFileSync(this.file(id)))));
      else if (create) {
        await mkdir(this.dir, { recursive: true });
        r = this.open.get(id) ?? new Room(id, this);
      } else return no('That room has closed');
      this.open.set(id, r);
    }
    if (r.full) return no('That room is full');
    return r.add(pipe, client, name);
  }

  /** keeps an empty room warm for a minute, then puts it away */
  idle(r: Room): void {
    setTimeout(() => {
      if (!r.empty) return;
      void r.flush().then(() => { if (r.empty && this.open.get(r.id) === r) this.open.delete(r.id); });
    }, 60_000).unref();
  }
  async flush(): Promise<void> { await Promise.all([...this.open.values()].map((r) => r.flush())); }

  /** forgets rooms nobody has touched for this many days */
  async sweep(days: number): Promise<void> {
    if (!days || !existsSync(this.dir)) return;
    for (const f of readdirSync(this.dir)) {
      if (!f.endsWith('.room') || this.open.has(f.slice(0, -5))) continue;
      if (Date.now() - statSync(join(this.dir, f)).mtimeMs > days * 86_400_000) await rm(join(this.dir, f), { force: true });
    }
  }
}
