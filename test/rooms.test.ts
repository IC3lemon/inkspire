import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { editTiles, newDoc, setTrack, type Doc } from '../src/core/doc.ts';
import { apply, diff } from '../src/core/patch.ts';
import { pack, unpack } from '../src/core/pack.ts';
import type { Message } from '../src/net/room.ts';
import { LIMITS, Rooms } from '../server/rooms.ts';
import { engine, line, pixel, style } from './helpers.ts';

const ROOM = 'abcdefghij0123456789';
const ops = engine();

function shop(t: { after(f: () => void): void }): { rooms: Rooms; dir: string } {
  const dir = mkdtempSync(join(tmpdir(), 'ink-test-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return { rooms: new Rooms(dir), dir };
}

async function person(rooms: Rooms, client: string, create = false) {
  const got: Message[] = [], shut: [number, string][] = [];
  const line = await rooms.enter(ROOM, create, { send: (b) => got.push(unpack<Message>(b)), close: (c, why) => shut.push([c, why]) }, client, client);
  const of = <T extends Message['t']>(k: T) => got.filter((m): m is Extract<Message, { t: T }> => m.t === k);
  return { got, shut, of, say: (m: unknown) => line!.receive(pack(m)), leave: () => line!.leave(), in: !!line };
}

/** a film with one drawing, and the same film with a stroke at x */
function film(): Doc {
  const d = newDoc({ w: 640, h: 360 }), l = d.layers[1];
  return editTiles(setTrack(d, l.id, [{ ...l.track[0], cel: 'c' }]), 'c', new Map());
}
function stroke(d: Doc, x: number): Doc {
  const e = engine();
  e.load(d.cels.get('c')!.tiles);
  return editTiles(d, 'c', line(e, style('ink', 4), x, 10, x, 50));
}
const inked = (d: Doc, x: number) => {
  const e = engine();
  e.load(d.cels.get('c')!.tiles);
  return pixel(e, x, 30)[3] === 255;
};

test('a room passes edits on, acknowledges them, and shows latecomers the result', async (t) => {
  const { rooms } = shop(t), d = film();
  const a = await person(rooms, 'client-a'.replace('-', '0'), true);
  assert.equal(a.of('welcome')[0].doc, null);
  a.say({ t: 'init', doc: d });
  const b = await person(rooms, 'client0b');
  assert.equal(a.of('join')[0].who.name, 'client0b');
  a.say({ t: 'patch', n: 1, p: diff(d, stroke(d, 10), ops) });
  b.say({ t: 'patch', n: 1, p: diff(d, stroke(d, 40), ops) });
  assert.deepEqual([a.of('ack').length, b.of('ack').length], [1, 1]);
  const atB = apply(stroke(d, 40), b.of('patch')[0].p, ops);
  assert.ok(inked(atB, 10) && inked(atB, 40));
  const late = (await person(rooms, 'client0c')).of('welcome')[0].doc!;
  assert.ok(inked(late, 10) && inked(late, 40));
});

test('an edit sent twice is applied once, even across a server restart', async (t) => {
  const { rooms, dir } = shop(t), d = film(), one = diff(d, stroke(d, 10), ops);
  const a = await person(rooms, 'client0a', true);
  a.say({ t: 'init', doc: d });
  a.say({ t: 'patch', n: 1, p: one });
  a.say({ t: 'patch', n: 1, p: one });
  assert.equal(a.of('ack').length, 2);
  await rooms.flush();
  const again = await person(new Rooms(dir), 'client0a'), w = again.of('welcome')[0];
  assert.equal(w.seen, 1);
  assert.ok(inked(w.doc!, 10));
});

test('the same browser coming back replaces its old connection', async (t) => {
  const { rooms } = shop(t);
  const a = await person(rooms, 'client0a', true);
  a.say({ t: 'init', doc: film() });
  const back = await person(rooms, 'client0a');
  assert.equal(a.shut[0][0], 4001);
  assert.equal(back.of('welcome')[0].people.length, 0);
});

test('rooms turn away what they should', async (t) => {
  const { rooms } = shop(t);
  assert.equal((await person(rooms, 'client0a')).shut[0][1], 'That room has closed');
  const a = await person(rooms, 'client0a', true), b = await person(rooms, 'client0b');
  a.say({ t: 'init', doc: film() });
  // a broken message costs the sender their seat, nobody else's
  b.say({ t: 'patch', n: 1, p: { props: { w: 1e9 } } });
  assert.equal(b.shut[0][0], 4002);
  assert.equal(a.shut.length, 0);
  assert.equal(a.of('gone').length, 1);
  for (let i = 1; i < LIMITS.people; i++) assert.ok((await person(rooms, `client1${i}`)).in);
  assert.equal((await person(rooms, 'onetoomany')).shut[0][1], 'That room is full');
});
