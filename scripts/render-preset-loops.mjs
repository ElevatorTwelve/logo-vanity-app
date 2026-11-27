// Renders the pre-rendered rollover loops of the preset gallery. Run: npm run loops  (ONLY=hero-gold,toy-box limits it to some presets)
// Output: public/preset-loops/<preset-id>.webp (horizontal sprite sheet, FRAMES frames) and public/preset-loops/index.json.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import opentype from 'opentype.js';
import puppeteer from 'puppeteer-core';
import sharp from 'sharp';
import { start } from '../server.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const outDir = path.join(root, 'public', 'preset-loops');
const WORDMARK = path.join(root, 'fixtures', 'vertice-3d.svg');
const CHROME = process.env.CHROME || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const FONT = '/System/Library/Fonts/Supplemental/Arial Black.ttf';

const FRAMES = 24;
const WIDTH = 320;
const HEIGHT = 180;
const DURATION = 2;
const FPS = FRAMES / DURATION; // every sheet shows its whole intro plus the hold squeezed into the same DURATION, so one fps plays them all in 2 s
const HOLD = 1.2;
const QUALITY = Number(process.env.QUALITY || 88);
const SUPERSAMPLE = 2;
const CARD_BG = { r: 23, g: 24, b: 27, alpha: 1 };

/** Write fixtures/vertice-3d.svg: the word as outlines (no font file is kept). Only runs when the file is missing. */
function makeWordmark() {
  const b = fs.readFileSync(FONT);
  const font = opentype.parse(b.buffer.slice(b.byteOffset, b.byteOffset + b.length));
  const p = font.getPath('Vertice-3D', 0, 0, 100);
  const box = p.getBoundingBox();
  const f = (v) => +v.toFixed(2);
  const d = p.toPathData(2);
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${f(box.x1)} ${f(box.y1)} ${f(box.x2 - box.x1)} ${f(box.y2 - box.y1)}">\n  <path fill="#ffffff" fill-rule="nonzero" d="${d}"/>\n</svg>\n`;
  fs.writeFileSync(WORDMARK, svg);
}

if (!fs.existsSync(WORDMARK)) makeWordmark();
fs.mkdirSync(outDir, { recursive: true });

const server = await start(0);
const base = `http://127.0.0.1:${server.address().port}`;
const browser = await puppeteer.launch({
  executablePath: CHROME,
  headless: 'new',
  args: ['--use-angle=metal', '--enable-gpu', '--ignore-gpu-blocklist', '--no-first-run', '--window-size=1400,900'],
});

const sizes = {};
try {
  const page = await browser.newPage();
  await page.setViewport({ width: 1400, height: 900 });
  page.on('pageerror', (e) => console.error(`page error: ${e.message}`));
  await page.goto(base, { waitUntil: 'load' });
  await page.waitForFunction('window.app && window.app.presets.length > 0');
  const only = process.env.ONLY ? process.env.ONLY.split(',') : null;
  const ids = (await page.evaluate(() => window.app.presets)).filter((id) => !only || only.includes(id));
  const svgText = fs.readFileSync(WORDMARK, 'utf8');
  await page.evaluate(async (svg) => {
    await window.app.loadFiles([new File([new Blob([svg], { type: 'image/svg+xml' })], 'vertice-3d.svg')]);
  }, svgText);
  await page.waitForFunction('window.engine.getParts().length > 0');

  for (const id of ids) {
    await page.evaluate((p) => window.app.applyPreset(p), id);
    const times = await page.evaluate(async (frames, hold) => {
      const { defaultExitStart } = await import('/src/animations.js');
      const seq = window.engine.getSequence();
      const a = seq.animation;
      const parts = window.engine.getParts().length;
      const introEnd = a.start + a.duration + a.stagger * Math.max(0, parts - 1);
      const ex = a.exit;
      const limit = ex.enabled ? (ex.start ?? defaultExitStart(ex, seq.meta.duration, parts)) - 0.05 : seq.meta.duration;
      const end = Math.min(limit, introEnd + hold);
      return Array.from({ length: frames }, (_, i) => +((end * i) / (frames - 1)).toFixed(4));
    }, FRAMES, HOLD);
    const tiles = [];
    for (const t of times) {
      const url = await page.evaluate((tt, o) => window.app.captureFramePNG(tt, o), t, { width: WIDTH * SUPERSAMPLE, height: HEIGHT * SUPERSAMPLE, samples: 8 });
      tiles.push(await sharp(Buffer.from(url.split(',')[1], 'base64')).resize(WIDTH, HEIGHT, { kernel: 'lanczos3' }).png().toBuffer());
    }
    const sheet = await sharp({ create: { width: WIDTH * FRAMES, height: HEIGHT, channels: 4, background: CARD_BG } })
      .composite(tiles.map((input, i) => ({ input, left: i * WIDTH, top: 0 })))
      .flatten({ background: CARD_BG })
      .webp({ quality: QUALITY, effort: 6, smartSubsample: true })
      .toBuffer();
    fs.writeFileSync(path.join(outDir, `${id}.webp`), sheet);
    sizes[id] = sheet.length;
    console.log(`${id.padEnd(22)} ${(sheet.length / 1024).toFixed(1)} KB  t=0..${times.at(-1)}s`);
  }
} finally {
  await browser.close();
  server.close();
}

if (!process.env.ONLY) {
  fs.writeFileSync(path.join(outDir, 'index.json'), `${JSON.stringify({ frames: FRAMES, width: WIDTH, height: HEIGHT, fps: FPS, presets: Object.keys(sizes) }, null, 2)}\n`);
  const total = Object.values(sizes).reduce((a, b) => a + b, 0);
  console.log(`${Object.keys(sizes).length} sheets, ${(total / 1024 / 1024).toFixed(2)} MB`);
}
