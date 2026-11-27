import zlib from 'node:zlib';
import { promisify } from 'node:util';

const deflate = promisify(zlib.deflate);

/**
 * Encode straight-alpha RGBA16 as a 16-bit PNG (sharp cannot ingest 16-bit raw input).
 * @param {Buffer} rgba native-endian uint16 RGBA, top row first
 * @param {number} width
 * @param {number} height
 * @returns {Promise<Buffer>}
 */
export async function encodePng16(rgba, width, height) {
  const bpp = 8;
  const stride = width * bpp;
  const raw = Buffer.alloc((stride + 1) * height);
  const line = Buffer.alloc(stride);
  for (let y = 0; y < height; y++) {
    const o = y * (stride + 1);
    for (let i = 0; i < stride; i += 2) {
      line[i] = rgba[y * stride + i + 1];
      line[i + 1] = rgba[y * stride + i];
    }
    raw[o] = 1; // Sub filter
    for (let i = 0; i < stride; i++) raw[o + 1 + i] = (line[i] - (i >= bpp ? line[i - bpp] : 0)) & 255;
  }
  const chunk = (type, data) => {
    const out = Buffer.alloc(12 + data.length);
    out.writeUInt32BE(data.length, 0);
    out.write(type, 4, 'latin1');
    data.copy(out, 8);
    out.writeUInt32BE(zlib.crc32(out.subarray(4, 8 + data.length)), 8 + data.length);
    return out;
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr.set([16, 6, 0, 0, 0], 8);
  const idat = await deflate(raw, { level: 3 });
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', idat), chunk('IEND', Buffer.alloc(0))]);
}
