import * as zlib from 'zlib';

/**
 * A tiny PNG encoder.
 *
 * The visual-diff test needs real, inspectable images with an obvious pixel
 * difference, and a file-based demo cannot ship binaries. Writing the encoder
 * here keeps the demo suite self-contained and dependency-free: a PNG is just a
 * signature, three chunks, and zlib-deflated scanlines.
 */

/** Precomputed CRC-32 table, built once. */
const CRC_TABLE = (() => {
  const table = new Uint32Array(256);

  for (let n = 0; n < 256; n += 1) {
    let c = n;

    for (let k = 0; k < 8; k += 1) {
      c = (c & 1) === 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }

    table[n] = c >>> 0;
  }

  return table;
})();

/** CRC-32 over a buffer, as PNG chunks require. */
function crc32(buffer: Buffer): number {
  let crc = 0xffffffff;

  for (const byte of buffer) {
    crc = (CRC_TABLE[(crc ^ byte) & 0xff] as number) ^ (crc >>> 8);
  }

  return (crc ^ 0xffffffff) >>> 0;
}

/** Wraps `data` in a PNG chunk with its length, type and checksum. */
function chunk(type: string, data: Buffer): Buffer {
  const length = Buffer.alloc(4);

  length.writeUInt32BE(data.length, 0);

  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);

  crc.writeUInt32BE(crc32(body), 0);

  return Buffer.concat([length, body, crc]);
}

/** An RGBA pixel. */
export interface Rgba {
  r: number;
  g: number;
  b: number;
  a?: number;
}

/** Encodes a solid-colour PNG of the given size. */
export function solidPng(width: number, height: number, colour: Rgba): Buffer {
  const header = Buffer.alloc(13);

  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8; // bit depth
  header[9] = 6; // colour type: truecolour with alpha
  header[10] = 0; // deflate
  header[11] = 0; // adaptive filtering
  header[12] = 0; // no interlace

  // Every scanline is prefixed with filter type 0 (None).
  const stride = width * 4;
  const raw = Buffer.alloc((stride + 1) * height);

  for (let y = 0; y < height; y += 1) {
    const rowStart = y * (stride + 1);

    raw[rowStart] = 0;

    for (let x = 0; x < width; x += 1) {
      const offset = rowStart + 1 + x * 4;

      raw[offset] = colour.r;
      raw[offset + 1] = colour.g;
      raw[offset + 2] = colour.b;
      raw[offset + 3] = colour.a ?? 255;
    }
  }

  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', header),
    chunk('IDAT', zlib.deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

/** The size every generated screenshot uses. */
export const IMAGE_SIZE = { width: 320, height: 200 } as const;

/** The baseline image the visual test expects. */
export function expectedImage(): Buffer {
  return solidPng(IMAGE_SIZE.width, IMAGE_SIZE.height, { r: 24, g: 104, b: 183 });
}

/** The image the app actually rendered — the left half is the wrong colour. */
export function actualImage(): Buffer {
  const { width, height } = IMAGE_SIZE;

  return buildTwoTone(width, height, { r: 24, g: 104, b: 183 }, { r: 220, g: 38, b: 38 });
}

/** The rendered diff image, highlighting every pixel that changed. */
export function diffImage(): Buffer {
  const { width, height } = IMAGE_SIZE;

  return buildTwoTone(width, height, { r: 9, g: 13, b: 18 }, { r: 239, g: 68, b: 68 });
}

/** Builds a PNG whose left half and right half carry different colours. */
function buildTwoTone(width: number, height: number, left: Rgba, right: Rgba): Buffer {
  const header = Buffer.alloc(13);

  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  header[9] = 6;

  const stride = width * 4;
  const raw = Buffer.alloc((stride + 1) * height);
  const half = Math.floor(width / 2);

  for (let y = 0; y < height; y += 1) {
    const rowStart = y * (stride + 1);

    raw[rowStart] = 0;

    for (let x = 0; x < width; x += 1) {
      const colour = x < half ? left : right;
      const offset = rowStart + 1 + x * 4;

      raw[offset] = colour.r;
      raw[offset + 1] = colour.g;
      raw[offset + 2] = colour.b;
      raw[offset + 3] = colour.a ?? 255;
    }
  }

  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', header),
    chunk('IDAT', zlib.deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}
