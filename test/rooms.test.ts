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

test('a new name reaches everyone, and whoever comes in later', async (t) => {
  const { rooms } = shop(t);
  const a = await person(rooms, 'client0a', true), b = await person(rooms, 'client0b');
  a.say({ t: 'init', doc: film() });
  a.say({ t: 'name', name: '  Ada\n\u0007 Lovelace  ' });
  assert.deepEqual(b.of('name').map((m) => [m.name, m.from]), [['Ada Lovelace', a.of('welcome')[0].you]]);
  assert.equal(a.of('name').length, 0);
  const c = await person(rooms, 'client0c');
  assert.equal(c.of('welcome')[0].people.find((p) => p.id === a.of('welcome')[0].you)!.name, 'Ada Lovelace');
});

test('the same browser keeps its place in the room, and its old line closing late changes nothing', async (t) => {
  const { rooms } = shop(t);
  const a = await person(rooms, 'client0a', true), b = await person(rooms, 'client0b');
  a.say({ t: 'init', doc: film() });
  const was = a.of('welcome')[0].you;
  const back = await person(rooms, 'client0a');
  assert.equal(back.of('welcome')[0].you, was);
  // the old connection only now notices it's gone, and says something on its way out
  a.say({ t: 'chat', text: 'from the old line' });
  a.leave();
  assert.equal(b.of('chat').length, 0);
  assert.deepEqual(b.of('gone').map((m) => m.id), [was]);
  assert.equal(b.of('join').at(-1)!.who.id, was);
  back.say({ t: 'chat', text: 'still here' });
  assert.equal(b.of('chat')[0].text, 'still here');
});

test('saying goodbye is heard as leaving, not as a dropped line', async (t) => {
  const { rooms } = shop(t);
  const a = await person(rooms, 'client0a', true), b = await person(rooms, 'client0b');
  a.say({ t: 'init', doc: film() });
  b.say({ t: 'bye' });
  b.leave();
  assert.deepEqual(a.of('gone').map((m) => [m.id, m.bye]), [[b.of('welcome')[0].you, true]]);
});

test('notes are plain, short, not too many at once, and the last ones wait for latecomers', async (t) => {
  const { rooms } = shop(t);
  const a = await person(rooms, 'client0a', true), b = await person(rooms, 'client0b');
  a.say({ t: 'init', doc: film() });
  a.say({ t: 'name', name: 'Ada' });
  a.say({ t: 'chat', text: '<b>hi</b>\n\nthere\u0000' });
  a.say({ t: 'chat', text: 'x'.repeat(2000) });
  a.say({ t: 'chat', text: '   ' });
  a.say({ t: 'chat', text: { evil: true } });
  const got = b.of('chat');
  assert.equal(got[0].text, '<b>hi</b> there');
  assert.equal(got[0].name, 'Ada');
  assert.equal(got[1].text.length, LIMITS.note);
  assert.equal(got.length, 2, 'only words are passed on');
  assert.equal(a.of('chat').length, 0, 'your own notes come back to you');
  // a burst, then quiet
  for (let i = 0; i < 20; i++) a.say({ t: 'chat', text: `flood ${i}` });
  assert.ok(b.of('chat').length <= LIMITS.noteBurst + 1, `${b.of('chat').length} notes went through`);
  const late = await person(rooms, 'client0c');
  assert.deepEqual(late.of('welcome')[0].chat!.map((c) => c.text), b.of('chat').map((c) => c.text));
});

test('a room keeps only the last notes', async (t) => {
  const { rooms } = shop(t);
  const a = await person(rooms, 'client0a', true);
  a.say({ t: 'init', doc: film() });
  for (let i = 0; i < LIMITS.notes + 10; i++) {
    const p = await person(rooms, `writer${i.toString().padStart(4, '0')}`);
    p.say({ t: 'chat', text: `note ${i}` });
    p.leave();
  }
  const kept = (await person(rooms, 'client0z')).of('welcome')[0].chat!;
  assert.equal(kept.length, LIMITS.notes);
  assert.equal(kept.at(-1)!.text, `note ${LIMITS.notes + 9}`);
});

test('voices go to the others in the room as they come, within limits, and are never kept', async (t) => {
  const { rooms, dir } = shop(t);
  const a = await person(rooms, 'client0a', true), b = await person(rooms, 'client0b');
  a.say({ t: 'init', doc: film() });
  a.say({ t: 'mic', on: true, opus: false });
  assert.deepEqual(b.of('mic').map((m) => [m.on, m.opus]), [[true, false]]);
  const frame = new Uint8Array(70).fill(7);
  a.say({ t: 'voice', c: 1, d: frame, v: 250 });
  const v = b.of('voice')[0];
  assert.deepEqual([v.c, v.v, v.from, [...v.d]], [1, 99, a.of('welcome')[0].you, [...frame]]);
  assert.equal(a.of('voice').length, 0);
  // too big, a codec nobody knows, nothing at all
  a.say({ t: 'voice', c: 2, d: new Uint8Array(LIMITS.voiceBytes + 1), v: 1 });
  a.say({ t: 'voice', c: 9, d: frame, v: 1 });
  a.say({ t: 'voice', c: 2, d: 'not bytes', v: 1 });
  assert.equal(b.of('voice').length, 1);
  // far faster than anyone talks
  for (let i = 0; i < 200; i++) a.say({ t: 'voice', c: 2, d: frame, v: 1 });
  assert.ok(b.of('voice').length <= LIMITS.voiceBurst + 2, `${b.of('voice').length} frames went through`);
  await rooms.flush();
  const kept = (await person(new Rooms(dir), 'client0c')).got;
  assert.equal(kept.filter((m) => m.t === 'voice').length, 0);
  assert.equal(kept[0].t === 'welcome' && kept[0].people.length, 0);
});

test("where someone's pen is gets tidied before it's passed on", async (t) => {
  const { rooms } = shop(t);
  const a = await person(rooms, 'client0a', true), b = await person(rooms, 'client0b');
  a.say({ t: 'init', doc: film() });
  a.say({ t: 'at', x: 12.5, y: 'oops', frame: 3.7, layer: 'x'.repeat(100), down: 1, extra: 'dropped' });
  a.say({ t: 'at', x: null, y: 0, frame: 0, layer: 'l' });
  const [m, off] = b.of('at');
  assert.deepEqual({ ...m }, { t: 'at', x: 12.5, y: 0, frame: 3, layer: 'x'.repeat(40), down: true, from: a.of('welcome')[0].you });
  assert.equal(off.x, null);
});
