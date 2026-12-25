// Just enough PNG to read Playwright's screenshots (8-bit RGB or RGBA, not interlaced), so the
// tests can tell a drawn field from a blank one and measure how far two browsers' pictures differ,
// without a new dependency.
import { inflateSync } from 'node:zlib';

export interface Picture {
  width: number;
  height: number;
  /** RGBA, 4 bytes a pixel. */
  data: Uint8Array;
}

export function decodePng(buffer: Buffer): Picture {
  if (buffer.readUInt32BE(0) !== 0x89504e47) throw new Error('not a PNG');
  let offset = 8;
  let width = 0;
  let height = 0;
  let colorType = 0;
  const idat: Buffer[] = [];
  while (offset < buffer.length) {
    const length = buffer.readUInt32BE(offset);
    const type = buffer.toString('ascii', offset + 4, offset + 8);
    const body = buffer.subarray(offset + 8, offset + 8 + length);
    if (type === 'IHDR') {
      width = body.readUInt32BE(0);
      height = body.readUInt32BE(4);
      const depth = body[8];
      colorType = body[9]!;
      if (depth !== 8 || (colorType !== 2 && colorType !== 6) || body[12] !== 0) throw new Error(`unsupported PNG: depth ${depth}, colour type ${colorType}`);
    } else if (type === 'IDAT') idat.push(body);
    else if (type === 'IEND') break;
    offset += 12 + length;
  }
  const channels = colorType === 6 ? 4 : 3;
  const raw = inflateSync(Buffer.concat(idat));
  const stride = width * channels;
  const rows = new Uint8Array(height * stride);
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)];
    const line = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1));
    for (let x = 0; x < stride; x++) {
      const a = x >= channels ? rows[y * stride + x - channels]! : 0;
      const b = y > 0 ? rows[(y - 1) * stride + x]! : 0;
      const c = x >= channels && y > 0 ? rows[(y - 1) * stride + x - channels]! : 0;
      let value = line[x]!;
      if (filter === 1) value += a;
      else if (filter === 2) value += b;
      else if (filter === 3) value += (a + b) >> 1;
      else if (filter === 4) {
        const p = a + b - c;
        const pa = Math.abs(p - a);
        const pb = Math.abs(p - b);
        const pc = Math.abs(p - c);
        value += pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
      }
      rows[y * stride + x] = value & 0xff;
    }
  }
  if (channels === 4) return { width, height, data: rows };
  const data = new Uint8Array(width * height * 4);
  for (let i = 0, j = 0; i < rows.length; i += 3, j += 4) {
    data[j] = rows[i]!;
    data[j + 1] = rows[i + 1]!;
    data[j + 2] = rows[i + 2]!;
    data[j + 3] = 255;
  }
  return { width, height, data };
}

export interface FieldColours {
  /** Distinct colours after rounding each channel to 16 levels. */
  distinct: number;
  /** Share of pixels that read as grass (green above red and blue). */
  green: number;
  /** Share of pixels that read as water (blue well above red). */
  blue: number;
  /** Share of pixels that are near black: a canvas that failed to draw often is. */
  black: number;
}

/** What a picture of the field is made of: enough to tell grass and water from a blank or black box. */
export function fieldColours(picture: Picture): FieldColours {
  const seen = new Set<number>();
  let green = 0;
  let blue = 0;
  let black = 0;
  const { data } = picture;
  const pixels = data.length / 4;
  for (let i = 0; i < data.length; i += 4) {
    const r = data[i]!;
    const g = data[i + 1]!;
    const b = data[i + 2]!;
    seen.add(((r >> 4) << 8) | ((g >> 4) << 4) | (b >> 4));
    if (g > r + 8 && g > b + 8) green++;
    else if (b > r + 20 && b + 12 >= g) blue++;
    if (r < 24 && g < 24 && b < 24) black++;
  }
  return { distinct: seen.size, green: green / pixels, blue: blue / pixels, black: black / pixels };
}

/** Share of pixels where two pictures of the same size differ by more than `tolerance` in any channel. */
export function differingShare(a: Picture, b: Picture, tolerance = 40): number {
  if (a.width !== b.width || a.height !== b.height) return 1;
  let differ = 0;
  for (let i = 0; i < a.data.length; i += 4) {
    if (
      Math.abs(a.data[i]! - b.data[i]!) > tolerance ||
      Math.abs(a.data[i + 1]! - b.data[i + 1]!) > tolerance ||
      Math.abs(a.data[i + 2]! - b.data[i + 2]!) > tolerance
    )
      differ++;
  }
  return differ / (a.data.length / 4);
}
