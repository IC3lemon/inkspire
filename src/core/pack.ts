// Binary envelope: JSON with its Uint8Arrays lifted out and appended raw. Used for project
// files, the local database and every network message.

const enc = new TextEncoder();
const dec = new TextDecoder();

export function pack(value: unknown): Uint8Array<ArrayBuffer> {
  const blobs: Uint8Array[] = [];
  let at = 0;
  const json = enc.encode(
    JSON.stringify(value, (_, v) => {
      if (v instanceof Uint8Array) {
        blobs.push(v);
        const ref = { $b: [at, v.length] };
        at += v.length;
        return ref;
      }
      if (v instanceof Map) return { $m: [...v] };
      return v;
    }),
  );
  const out = new Uint8Array(4 + json.length + at);
  new DataView(out.buffer).setUint32(0, json.length, true);
  out.set(json, 4);
  let o = 4 + json.length;
  for (const b of blobs) {
    out.set(b, o);
    o += b.length;
  }
  return out;
}

export function unpack<T>(bytes: Uint8Array): T {
  if (bytes.length < 4) throw new Error('truncated message');
  const n = new DataView(bytes.buffer, bytes.byteOffset, 4).getUint32(0, true);
  if (4 + n > bytes.length) throw new Error('truncated message');
  const body = 4 + n;
  return JSON.parse(dec.decode(bytes.subarray(4, body)), (_, v) => {
    if (v && typeof v === 'object') {
      if (Array.isArray(v.$b)) return bytes.slice(body + v.$b[0], body + v.$b[0] + v.$b[1]);
      if (Array.isArray(v.$m)) return new Map(v.$m);
    }
    return v;
  }) as T;
}
