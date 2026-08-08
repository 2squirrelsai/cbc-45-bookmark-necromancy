#!/usr/bin/env node
/**
 * icons.mjs — generates 16/32/48/128 PNGs so every app loads unpacked cleanly
 * and passes the Web Store's required-icons check. Zero dependencies (node:zlib).
 *
 *   node tools/icons.mjs 01-cowork-dropbox "#e08b5f" CD
 *   node tools/icons.mjs --all
 */
import { deflateSync } from 'node:zlib';
import { writeFileSync, mkdirSync, readdirSync, statSync, existsSync } from 'node:fs';
import { join } from 'node:path';

const SIZES = [16, 32, 48, 128];

const crcTable = (() => {
  const t = new Int32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c;
  }
  return t;
})();
const crc32 = (buf) => {
  let c = -1;
  for (const b of buf) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ -1) >>> 0;
};
const chunk = (type, data) => {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(body));
  return Buffer.concat([len, body, crc]);
};
function png(size, rgba) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0); ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; ihdr[9] = 6; // 8-bit RGBA
  const raw = Buffer.alloc(size * (size * 4 + 1));
  for (let y = 0; y < size; y++) {
    raw[y * (size * 4 + 1)] = 0; // filter: none
    rgba.copy(raw, y * (size * 4 + 1) + 1, y * size * 4, (y + 1) * size * 4);
  }
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0))
  ]);
}
const hex = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));

/** Rounded square with a lighter inner mark — recognizable at 16px, no font needed. */
function draw(size, color) {
  const [r, g, b] = hex(color);
  const buf = Buffer.alloc(size * size * 4);
  const rad = size * 0.22, inset = size * 0.06, m = size - inset;
  const inR = size * 0.30, cx = size / 2, cy = size / 2;
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    const i = (y * size + x) * 4;
    const px = x + 0.5, py = y + 0.5;
    // rounded-rect coverage
    const dx = Math.max(inset + rad - px, 0, px - (m - rad));
    const dy = Math.max(inset + rad - py, 0, py - (m - rad));
    const d = Math.hypot(dx, dy);
    const inside = px >= inset && px <= m && py >= inset && py <= m;
    const a = inside ? Math.max(0, Math.min(1, rad - d + 0.5)) : 0;
    if (a <= 0) continue;
    // inner circle mark, lightened
    const lift = Math.hypot(px - cx, py - cy) < inR ? 0.55 : 0;
    buf[i]     = Math.round(r + (255 - r) * lift);
    buf[i + 1] = Math.round(g + (255 - g) * lift);
    buf[i + 2] = Math.round(b + (255 - b) * lift);
    buf[i + 3] = Math.round(a * 255);
  }
  return buf;
}

function emit(appDir, color) {
  const out = join(appDir, 'icons');
  mkdirSync(out, { recursive: true });
  for (const s of SIZES) writeFileSync(join(out, `${s}.png`), png(s, draw(s, color)));
  return out;
}

const PALETTE = ['#e08b5f', '#7aa6d6', '#b98ad4', '#6fb8a0', '#d97b7b', '#d4b25e', '#8fc4e8', '#c58ed0'];
const [arg, colorArg] = process.argv.slice(2);

if (arg === '--all') {
  const apps = readdirSync(process.cwd())
    .filter((d) => /^\d\d-/.test(d) && statSync(d).isDirectory());
  apps.forEach((a, i) => {
    console.log('  ' + emit(a, PALETTE[i % PALETTE.length]));
  });
} else if (arg) {
  if (!existsSync(arg)) { console.error(`no such app: ${arg}`); process.exit(1); }
  console.log('  ' + emit(arg, colorArg || PALETTE[0]));
} else {
  console.error('usage: node tools/icons.mjs <appDir> [#hex] | --all');
  process.exit(1);
}
