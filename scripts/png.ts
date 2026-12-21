import { deflateSync } from 'node:zlib';
import { writeFileSync } from 'node:fs';

/** premultiplied RGBA over white → png, for looking at engine output without a browser */
export function writePng(path: string, w: number, h: number, stride: number, px: Uint8Array): void {
  const raw = Buffer.alloc((w * 3 + 1) * h);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const i = y * stride * 4 + x * 4, o = y * (w * 3 + 1) + 1 + x * 3, a = 255 - px[i + 3];
      raw[o] = px[i] + a;
      raw[o + 1] = px[i + 1] + a;
      raw[o + 2] = px[i + 2] + a;
    }
  const crcT = Array.from({ length: 256 }, (_, n) => {
    for (let k = 0; k < 8; k++) n = n & 1 ? 0xedb88320 ^ (n >>> 1) : n >>> 1;
    return n >>> 0;
  });
  const chunk = (type: string, data: Buffer) => {
    const b = Buffer.alloc(12 + data.length);
    b.writeUInt32BE(data.length, 0);
    b.write(type, 4);
    data.copy(b, 8);
    let c = 0xffffffff;
    for (const v of b.subarray(4, 8 + data.length)) c = crcT[(c ^ v) & 255] ^ (c >>> 8);
    b.writeUInt32BE((c ^ 0xffffffff) >>> 0, 8 + data.length);
    return b;
  };
  const head = Buffer.alloc(13);
  head.writeUInt32BE(w, 0);
  head.writeUInt32BE(h, 4);
  head.set([8, 2, 0, 0, 0], 8);
  writeFileSync(path, Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', head), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0)),
  ]));
}
