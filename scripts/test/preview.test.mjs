// Tests of scripts/preview-image.mjs and the picture it made: the link preview of the play site,
// apps/client/public/play-preview.png, is 1200 by 630, small, and the one play.html names.
// Run with `node --import tsx --test scripts/test/*.test.mjs` (part of `npm run check`).
import assert from 'node:assert/strict';
import { readFileSync, statSync } from 'node:fs';
import { basename } from 'node:path';
import { test } from 'node:test';
import { inflateSync } from 'node:zlib';
import { PREVIEW_IMAGE, PREVIEW_SIZE as SERVED_SIZE } from '../../apps/server/src/http/play-page.ts';
import { encodeIndexedPng, PREVIEW_FILE, PREVIEW_MAX_BYTES, PREVIEW_SIZE, quantize } from '../preview-image.mjs';

/** The chunks of a PNG: [{ type, body }]. */
function chunks(png) {
  assert.equal(png.subarray(0, 8).toString('hex'), '89504e470d0a1a0a', 'not a PNG');
  const out = [];
  for (let at = 8; at < png.length; ) {
    const length = png.readUInt32BE(at);
    out.push({ type: png.toString('ascii', at + 4, at + 8), body: png.subarray(at + 8, at + 8 + length) });
    at += 12 + length;
  }
  return out;
}

test('the preview picture is the one play.html names, 1200 by 630 and well under 200 kB', () => {
  assert.equal(`/${basename(PREVIEW_FILE)}`, PREVIEW_IMAGE);
  assert.deepEqual(SERVED_SIZE, PREVIEW_SIZE);
  const png = readFileSync(PREVIEW_FILE);
  const ihdr = chunks(png).find((c) => c.type === 'IHDR').body;
  assert.equal(ihdr.readUInt32BE(0), 1200);
  assert.equal(ihdr.readUInt32BE(4), 630);
  assert.ok(statSync(PREVIEW_FILE).size < PREVIEW_MAX_BYTES, `${PREVIEW_FILE} is ${statSync(PREVIEW_FILE).size} bytes`);
});

test('a picture of few colours keeps them exactly, as a PNG with a palette', () => {
  const width = 5;
  const height = 3;
  const colours = [
    [200, 90, 30],
    [100, 160, 90],
    [90, 150, 190],
  ];
  const data = new Uint8Array(width * height * 4);
  for (let i = 0; i < width * height; i++) data.set([...colours[i % 3], 255], i * 4);
  const picture = quantize({ width, height, data }, 8);
  assert.equal(picture.palette.length, 3);
  for (let i = 0; i < width * height; i++) assert.deepEqual(picture.palette[picture.indices[i]], colours[i % 3]);

  const png = encodeIndexedPng(picture);
  const parts = chunks(png);
  assert.deepEqual(parts.map((c) => c.type), ['IHDR', 'PLTE', 'IDAT', 'IEND']);
  const ihdr = parts[0].body;
  assert.deepEqual([ihdr.readUInt32BE(0), ihdr.readUInt32BE(4), ihdr[8], ihdr[9]], [width, height, 8, 3]);
  assert.deepEqual([...parts[1].body], picture.palette.flat());
  const rows = inflateSync(parts[2].body);
  assert.equal(rows.length, height * (width + 1));
  for (let y = 0; y < height; y++) {
    assert.equal(rows[y * (width + 1)], 0, 'each row is unfiltered');
    assert.deepEqual([...rows.subarray(y * (width + 1) + 1, (y + 1) * (width + 1))], [...picture.indices.subarray(y * width, (y + 1) * width)]);
  }
});

test('a picture of many colours gets at most 256', () => {
  const width = 64;
  const height = 64;
  const data = new Uint8Array(width * height * 4);
  for (let i = 0; i < width * height; i++) data.set([(i * 7) % 256, (i * 13) % 256, (i * 29) % 256, 255], i * 4);
  const picture = quantize({ width, height, data });
  assert.ok(picture.palette.length <= 256);
  assert.ok(picture.indices.every((index) => index < picture.palette.length));
});
