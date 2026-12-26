#!/usr/bin/env node
// Makes the play site's link preview picture, apps/client/public/play-preview.png (1200 by 630
// pixels): a card with the site's name and one short line on the quiet background, beside a close
// view of the field (oranges as a game starts, some trash on the river, characters drawn large and
// without labels), so that it reads at a feed's size, about 500 pixels wide. The card is the page
// apps/client/dev/preview.tsx. play.html's og:image names the picture
// (apps/server/src/http/play-page.ts), and the build copies it into apps/client/dist/, so it ships
// with the client.
//
//   npm run build && node scripts/preview-image.mjs [--out <file>] [--port <port>]
//
// It starts a play site from the build (SITE=play, the shipped config/, a fresh data folder) on a
// free port for its browser copy of the play file (the name, the rules, the map), serves the card
// with Vite's dev server on the next port, opens it in Playwright's Chromium (from tests/e2e) with
// reduced motion, so the picture holds still, and saves it with a palette of 256 colours, which
// keeps it small (link previews want well under 200 kB) and looks the same. Run it again after a
// change to the site's name, the field's drawing, the play conditions' oranges or the map, and
// commit the picture.
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { deflateSync, inflateSync } from 'node:zlib';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join, relative, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { REPO } from './check.mjs';

export const PREVIEW_FILE = join(REPO, 'apps', 'client', 'public', 'play-preview.png');
export const PREVIEW_SIZE = { width: 1200, height: 630 };
/** Above this, link previews may be slow to load or refused; the picture should stay well under it. */
export const PREVIEW_MAX_BYTES = 200 * 1024;

/** A free port on this machine. */
function freePort() {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
}

async function waitForHealth(base, child, seconds = 30) {
  for (let i = 0; i < seconds * 4; i++) {
    if (child.exitCode !== null) throw new Error(`the play site stopped with ${child.exitCode} before it answered`);
    try {
      if ((await fetch(`${base}/api/health`)).ok) return;
    } catch {
      // Not listening yet.
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(`the play site did not answer at ${base} within ${seconds} seconds`);
}

/** The play site's browser copy of the play file, as a visit answers it. */
async function playConfig(base) {
  const response = await fetch(`${base}/api/play/visit`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ tab: 'preview', device: { width: PREVIEW_SIZE.width, height: PREVIEW_SIZE.height, mobile: false, pointer: 'fine' } }),
  });
  if (!response.ok) throw new Error(`the play site answered its visit with ${response.status}`);
  return (await response.json()).config;
}

export async function makePreview({ out = PREVIEW_FILE, port } = {}) {
  const clientDir = join(REPO, 'apps', 'client');
  const bundle = join(REPO, 'apps', 'server', 'dist', 'index.js');
  if (!existsSync(join(clientDir, 'dist', 'play.html')) || !existsSync(bundle)) throw new Error('Build first: npm run build');
  const { chromium } = await import('@playwright/test');
  const chosen = port ?? (await freePort());
  const base = `http://localhost:${chosen}`;
  const data = mkdtempSync(join(tmpdir(), 'river-preview-'));
  const child = spawn(process.execPath, [bundle], {
    cwd: REPO,
    stdio: ['ignore', 'ignore', 'inherit'],
    env: {
      ...process.env,
      SITE: 'play',
      NODE_ENV: 'production',
      PORT: String(chosen),
      PUBLIC_URL: base,
      DATA_DIR: data,
      CONFIG_DIR: join(REPO, 'config'),
      CLIENT_DIR: join(clientDir, 'dist'),
      ADMIN_TOKEN: randomBytes(24).toString('hex'),
    },
  });
  let browser;
  let vite;
  try {
    await waitForHealth(base, child);
    const config = await playConfig(base);
    const { createServer: viteServer } = await import('vite');
    vite = await viteServer({
      root: clientDir,
      configFile: join(clientDir, 'vite.config.ts'),
      logLevel: 'warn',
      server: { port: port ? port + 1 : await freePort(), strictPort: true, host: 'localhost' },
    });
    await vite.listen();
    const card = `http://localhost:${vite.config.server.port}/dev/preview.html`;
    browser = await chromium.launch();
    const page = await browser.newPage({ viewport: PREVIEW_SIZE, deviceScaleFactor: 1, colorScheme: 'light', reducedMotion: 'reduce' });
    const problems = [];
    page.on('pageerror', (error) => problems.push(error.message));
    await page.addInitScript((value) => {
      window.previewConfig = value;
    }, config);
    await page.goto(card);
    await page.waitForFunction(() => window.previewReady === true || document.getElementById('preview-problem'), null, { timeout: 60_000 });
    const said = await page.locator('#preview-problem').textContent().catch(() => null);
    if (said || problems.length) throw new Error(`the preview card could not be drawn: ${said ?? problems.join('; ')}`);
    await page.locator('canvas').waitFor({ timeout: 30_000 });
    await page.evaluate(() => document.fonts.ready);
    // The field fits itself to its size, then draws its still picture.
    await page.waitForTimeout(1500);
    const png = await page.screenshot({ clip: { x: 0, y: 0, ...PREVIEW_SIZE } });
    writeFileSync(out, encodeIndexedPng(quantize(decodePng(png))));
    return { out, bytes: statSync(out).size };
  } finally {
    await browser?.close();
    await vite?.close();
    child.kill('SIGTERM');
    await new Promise((resolve) => (child.exitCode !== null ? resolve() : child.once('exit', resolve)));
    rmSync(data, { recursive: true, force: true });
  }
}

// ---------------------------------------------------------------- a PNG with a palette, without a dependency

/** Playwright's screenshot (8-bit RGB or RGBA, not interlaced) as RGBA pixels. */
export function decodePng(buffer) {
  if (buffer.readUInt32BE(0) !== 0x89504e47) throw new Error('not a PNG');
  let offset = 8;
  let width = 0;
  let height = 0;
  let channels = 0;
  const idat = [];
  while (offset < buffer.length) {
    const length = buffer.readUInt32BE(offset);
    const type = buffer.toString('ascii', offset + 4, offset + 8);
    const body = buffer.subarray(offset + 8, offset + 8 + length);
    if (type === 'IHDR') {
      width = body.readUInt32BE(0);
      height = body.readUInt32BE(4);
      if (body[8] !== 8 || (body[9] !== 2 && body[9] !== 6) || body[12] !== 0) throw new Error('unsupported PNG');
      channels = body[9] === 6 ? 4 : 3;
    } else if (type === 'IDAT') idat.push(body);
    else if (type === 'IEND') break;
    offset += 12 + length;
  }
  const raw = inflateSync(Buffer.concat(idat));
  const stride = width * channels;
  const rows = new Uint8Array(height * stride);
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)];
    const line = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1));
    for (let x = 0; x < stride; x++) {
      const a = x >= channels ? rows[y * stride + x - channels] : 0;
      const b = y > 0 ? rows[(y - 1) * stride + x] : 0;
      const c = x >= channels && y > 0 ? rows[(y - 1) * stride + x - channels] : 0;
      let value = line[x];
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
  const data = new Uint8Array(width * height * 4);
  for (let i = 0, j = 0; i < width * height; i++, j += channels) {
    data[i * 4] = rows[j];
    data[i * 4 + 1] = rows[j + 1];
    data[i * 4 + 2] = rows[j + 2];
    data[i * 4 + 3] = channels === 4 ? rows[j + 3] : 255;
  }
  return { width, height, data };
}

/**
 * The picture with at most `colours` colours (median cut over colours of 5 bits a channel, each
 * pixel to the nearest): { width, height, palette: [r, g, b][], indices }. Opaque pictures only.
 */
export function quantize({ width, height, data }, colours = 256) {
  const bins = new Map();
  for (let i = 0; i < width * height; i++) {
    const r = data[i * 4];
    const g = data[i * 4 + 1];
    const b = data[i * 4 + 2];
    const key = ((r >> 3) << 10) | ((g >> 3) << 5) | (b >> 3);
    const bin = bins.get(key);
    if (bin) {
      bin.n += 1;
      bin.r += r;
      bin.g += g;
      bin.b += b;
    } else bins.set(key, { key, n: 1, r, g, b });
  }
  const mean = (bin, c) => bin[c] / bin.n;
  const spread = (box) => {
    let best = { channel: 'r', range: -1 };
    for (const channel of ['r', 'g', 'b']) {
      let low = 255;
      let high = 0;
      for (const bin of box) {
        const v = mean(bin, channel);
        if (v < low) low = v;
        if (v > high) high = v;
      }
      if (high - low > best.range) best = { channel, range: high - low };
    }
    return best;
  };
  let boxes = [[...bins.values()]];
  while (boxes.length < colours) {
    // Split the box whose colours spread widest, weighted by how many pixels it holds.
    let at = -1;
    let score = 0;
    let how = null;
    boxes.forEach((box, i) => {
      if (box.length < 2) return;
      const s = spread(box);
      const pixels = box.reduce((sum, bin) => sum + bin.n, 0);
      if (s.range * Math.sqrt(pixels) > score) {
        score = s.range * Math.sqrt(pixels);
        at = i;
        how = s;
      }
    });
    if (at < 0) break;
    const box = boxes[at].sort((p, q) => mean(p, how.channel) - mean(q, how.channel));
    const half = box.reduce((sum, bin) => sum + bin.n, 0) / 2;
    let count = 0;
    let cut = 1;
    for (; cut < box.length - 1; cut++) {
      count += box[cut - 1].n;
      if (count >= half) break;
    }
    boxes = [...boxes.slice(0, at), box.slice(0, cut), box.slice(cut), ...boxes.slice(at + 1)];
  }
  const palette = boxes.map((box) => {
    const n = box.reduce((sum, bin) => sum + bin.n, 0);
    return ['r', 'g', 'b'].map((c) => Math.round(box.reduce((sum, bin) => sum + bin[c], 0) / n));
  });
  const nearest = new Map();
  for (const key of bins.keys()) {
    const bin = bins.get(key);
    const [r, g, b] = [mean(bin, 'r'), mean(bin, 'g'), mean(bin, 'b')];
    let best = 0;
    let distance = Infinity;
    palette.forEach(([pr, pg, pb], i) => {
      const d = (pr - r) ** 2 + (pg - g) ** 2 + (pb - b) ** 2;
      if (d < distance) {
        distance = d;
        best = i;
      }
    });
    nearest.set(key, best);
  }
  const indices = new Uint8Array(width * height);
  for (let i = 0; i < width * height; i++) {
    indices[i] = nearest.get(((data[i * 4] >> 3) << 10) | ((data[i * 4 + 1] >> 3) << 5) | (data[i * 4 + 2] >> 3));
  }
  return { width, height, palette, indices };
}

const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});

function crc32(bytes) {
  let c = 0xffffffff;
  for (const byte of bytes) c = CRC_TABLE[(c ^ byte) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type, body) {
  const head = Buffer.alloc(8);
  head.writeUInt32BE(body.length, 0);
  head.write(type, 4, 'ascii');
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([head.subarray(4), body])), 0);
  return Buffer.concat([head, body, crc]);
}

/** An 8-bit PNG with a palette (colour type 3), each row unfiltered, as PNG advises for palettes. */
export function encodeIndexedPng({ width, height, palette, indices }) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 3;
  const raw = Buffer.alloc(height * (width + 1));
  for (let y = 0; y < height; y++) raw.set(indices.subarray(y * width, (y + 1) * width), y * (width + 1) + 1);
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('PLTE', Buffer.from(palette.flat())),
    chunk('IDAT', deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const { values } = parseArgs({ options: { out: { type: 'string' }, port: { type: 'string' } } });
  makePreview({ ...(values.out ? { out: values.out } : {}), ...(values.port ? { port: Number(values.port) } : {}) }).then(
    ({ out, bytes }) => {
      console.log(`Wrote ${relative(process.cwd(), out) || out}: ${PREVIEW_SIZE.width} by ${PREVIEW_SIZE.height}, ${Math.round(bytes / 1024)} kB.`);
      if (bytes > PREVIEW_MAX_BYTES) {
        console.error(`It is over ${PREVIEW_MAX_BYTES / 1024} kB; link previews may not show it. Make the picture simpler.`);
        process.exitCode = 1;
      }
    },
    (error) => {
      console.error(error instanceof Error ? error.message : error);
      process.exitCode = 1;
    },
  );
}
