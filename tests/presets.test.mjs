import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import puppeteer from 'puppeteer-core';
import sharp from 'sharp';
import { start } from '../server.js';

/*
 * Preset library test. For every preset and for two fixture logos it renders five frames
 * (10/35/60/85/100 % of the duration; for a preset with an exit animation the last frame is the hold just before the exit) through the offline path, saves them composited over dark gray,
 * builds a contact sheet per preset and an overview of all hero holds, and checks the Sequence contract.
 *   ONLY=hero-gold,crimson-epic  limit presets      LOGOS=nova,orbit  limit fixtures      SAMPLES=8
 */

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const outDir = path.join(root, 'tests', 'out', 'presets');
fs.mkdirSync(outDir, { recursive: true });

const CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const only = process.env.ONLY ? process.env.ONLY.split(',') : null;
const logos = process.env.LOGOS ? process.env.LOGOS.split(',') : ['nova', 'orbit'];
const SAMPLES = Number(process.env.SAMPLES || 8);
const W = 960, H = 540;
const FRACTIONS = [0.1, 0.35, 0.6, 0.85, 1];
const BG = { r: 36, g: 38, b: 42, alpha: 1 };
const THUMB_W = 480, THUMB_H = 270;
const ASPECTS = [[1080, 1080], [1080, 1920]];

const server = await start(0);
const base = `http://127.0.0.1:${server.address().port}`;
const browser = await puppeteer.launch({
  executablePath: CHROME,
  headless: 'new',
  args: ['--use-angle=metal', '--enable-gpu', '--ignore-gpu-blocklist', '--no-first-run', '--window-size=1400,900'],
});
const errors = [];
let failed = 0;
const step = async (name, fn) => {
  try {
    await fn();
    console.log(`ok   ${name}`);
  } catch (err) {
    failed++;
    console.log(`FAIL ${name}\n     ${err.stack || err}`);
  }
};

/**
 * Alpha-channel bounding box and solid-pixel fraction of a straight-alpha PNG. With `bboxAlpha` above 8 (volumetric haze) the box
 * is measured on rows and columns that hold at least 6 pixels above that alpha, so single dust particles do not stretch it.
 */
async function analyze(file, bboxAlpha = 8) {
  const { data, info } = await sharp(file).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  const rowN = new Uint32Array(info.height), colN = new Uint32Array(info.width);
  let solid = 0;
  for (let y = 0; y < info.height; y++) {
    for (let x = 0; x < info.width; x++) {
      const a = data[(y * info.width + x) * 4 + 3];
      if (a > 250) solid++;
      if (a > bboxAlpha) { rowN[y]++; colN[x]++; }
    }
  }
  const need = bboxAlpha > 8 ? 6 : 1;
  const first = (arr) => arr.findIndex((n) => n >= need);
  const last = (arr) => { for (let i = arr.length - 1; i >= 0; i--) if (arr[i] >= need) return i; return -1; };
  const px = (x, y) => data[(y * info.width + x) * 4 + 3];
  const corners = [px(0, 0), px(info.width - 1, 0), px(0, info.height - 1), px(info.width - 1, info.height - 1)];
  return { info, bbox: [first(colN), first(rowN), last(colN), last(rowN)], solidFrac: solid / (info.width * info.height), corners };
}

const mean = async (file) => (await sharp(file).stats()).channels.slice(0, 3).map((c) => c.mean);

try {
  const page = await browser.newPage();
  await page.setViewport({ width: 1400, height: 900 });
  page.on('console', (m) => { if (['error', 'warning'].includes(m.type())) errors.push(`${m.type()}: ${m.text()}`); });
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
  await page.goto(base, { waitUntil: 'load' });
  await page.waitForFunction('window.app && window.app.presets.length > 0');

  const ids = (await page.evaluate(() => window.app.presets)).filter((id) => !only || only.includes(id));
  assert.ok(ids.length > 0, 'no presets selected');
  if (!only) assert.equal(ids.length, 25, 'the library must hold 25 presets');

  for (const logo of logos) {
    const dir = logo === 'nova' ? outDir : path.join(outDir, logo);
    fs.mkdirSync(dir, { recursive: true });
    const svgText = fs.readFileSync(path.join(root, 'fixtures', `${logo}.svg`), 'utf8');
    await page.evaluate(async (svg) => {
      const file = new File([new Blob([svg], { type: 'image/svg+xml' })], 'logo.svg');
      await window.app.loadFiles([file]);
    }, svgText);
    const partCount = await page.evaluate(() => window.engine.getParts().length);
    console.log(`\n== ${logo}: ${partCount} parts`);
    const finals = [];

    for (const id of ids) {
      await step(`${logo} / ${id}`, async () => {
        const errorsBefore = errors.length;
        // contract: build -> normalize -> JSON round trip
        const contract = await page.evaluate(async (presetId) => {
          const { getPreset } = await import('/src/presets/index.js');
          const { presetContext } = await import('/src/presets/context.js');
          const { normalizeSequence } = await import('/src/schema.js');
          const ctx = presetContext(window.engine);
          const raw = getPreset(presetId).build(ctx);
          const norm = normalizeSequence(raw);
          return { same: JSON.stringify(normalizeSequence(norm)) === JSON.stringify(norm) && JSON.stringify(JSON.parse(JSON.stringify(norm))) === JSON.stringify(norm), seq: norm };
        }, id);
        assert.ok(contract.same, 'Sequence must be idempotent under normalizeSequence and survive a JSON round trip');
        const seq = contract.seq;
        assert.ok(seq.meta.duration >= 5 && seq.meta.duration <= 8, `duration ${seq.meta.duration}`);
        assert.ok([24, 30].includes(seq.meta.fps), `fps ${seq.meta.fps}`);
        assert.ok(seq.camera.keyframes.length >= 3, 'camera needs >= 3 keyframes');
        const animated = seq.lights.some((l) => Object.values(l.tracks || {}).some((t) => t.length > 1)) || seq.environment.rotationTrack.length > 1;
        assert.ok(animated, 'needs an animated light or environment rotation track');

        assert.equal(seq.meta.width, 1920, 'presets leave the resolution to the user (schema default)');
        await page.evaluate((p) => window.app.applyPreset(p), id);
        const duration = await page.evaluate(() => window.engine.getSequence().meta.duration);
        const exit = seq.animation.exit;
        const holdT = exit.enabled ? +(exit.start - 0.05).toFixed(4) : duration;
        if (exit.enabled) assert.ok(exit.start > 0 && exit.start + exit.duration <= duration + 1e-6, 'exit must play inside the shot');
        const files = [];
        for (let n = 0; n < FRACTIONS.length; n++) {
          const t = n === FRACTIONS.length - 1 ? holdT : +(FRACTIONS[n] * holdT).toFixed(4);
          const url = await page.evaluate((tt, o) => window.app.captureFramePNG(tt, o), t, { width: W, height: H, samples: SAMPLES });
          const raw = path.join(dir, `raw_${id}_${n}.png`);
          fs.writeFileSync(raw, Buffer.from(url.split(',')[1], 'base64'));
          const file = path.join(dir, `${id}_${n}.png`);
          await sharp({ create: { width: W, height: H, channels: 4, background: BG } }).composite([{ input: raw }]).png().toFile(file);
          files.push({ raw, file });
        }

        // a volumetric beam is translucent haze over transparency: corners may carry a little alpha and the logo box is measured on solid pixels
        const haze = seq.lights.some((l) => l.volumetric?.enabled) || seq.environment.haze > 0;
        const bboxAlpha = haze ? 200 : 8;
        const last = await analyze(files[4].raw, bboxAlpha);
        if (haze) assert.ok(last.corners.every((c) => c < 96), `haze must stay translucent in the corners (${last.corners})`);
        else assert.deepEqual(last.corners, [0, 0, 0, 0], 'corners of the final frame must be transparent');
        assert.ok(last.solidFrac > 0.02, `final frame needs opaque logo pixels (${last.solidFrac.toFixed(3)})`);
        const [x0, y0, x1, y1] = last.bbox;
        const mx = W * 0.04, my = H * 0.04;
        assert.ok(x0 >= mx && y0 >= my && x1 <= W - 1 - mx && y1 <= H - 1 - my, `logo bbox ${last.bbox} violates the 4% margin`);
        const lum = (await mean(files[4].raw)).reduce((a, b) => a + b, 0) / 3;
        assert.ok(lum > 4, `final hold is too dark to read (mean ${lum.toFixed(1)})`);
        const sums = [];
        for (const f of files) sums.push((await mean(f.raw)).map((v) => v.toFixed(2)).join());
        assert.ok(new Set(sums).size >= 4, 'frames must differ over time');

        if (exit.enabled) {
          const url = await page.evaluate((tt, o) => window.app.captureFramePNG(tt, o), duration, { width: W, height: H, samples: 2 });
          const endRaw = path.join(dir, `raw_${id}_end.png`);
          fs.writeFileSync(endRaw, Buffer.from(url.split(',')[1], 'base64'));
          const end = await analyze(endRaw);
          fs.rmSync(endRaw);
          assert.ok(end.solidFrac < 0.5 * last.solidFrac, `exit must clear the frame (hold ${last.solidFrac.toFixed(3)}, end ${end.solidFrac.toFixed(3)})`);
          await page.evaluate((tt, o) => window.app.captureFramePNG(tt, o), holdT, { width: W, height: H, samples: 2 });
        }
        const rest = await page.evaluate(() => {
          const e = window.engine;
          const bad = [];
          e.nodes.forEach((n, i) => {
            const p = n.group.position, r = n.group.rotation, s = n.group.scale;
            const c = n.info.center;
            const d = Math.hypot(p.x - c[0], p.y - c[1], p.z - c[2]) + Math.abs(r.x) + Math.abs(r.y) + Math.abs(r.z) + Math.abs(s.x - 1) + Math.abs(s.y - 1) + Math.abs(s.z - 1);
            const op = n.mats.every((m) => Math.abs(m.opacity - m.userData.baseOpacity) < 1e-6);
            if (d > 1e-4 || !n.whole.visible || !n.group.visible || !op) bad.push({ i, d });
          });
          return bad;
        });
        assert.deepEqual(rest, [], 'final-frame transforms must equal the rest pose');
        assert.equal(errors.length, errorsBefore, `console errors: ${errors.slice(errorsBefore).join(' | ')}`);

        try {
          for (const [aw, ah] of ASPECTS) {
            await page.evaluate((w, h) => window.app.setSequence({ ...window.engine.getSequence(), meta: { ...window.engine.getSequence().meta, width: w, height: h } }), aw, ah);
            await page.evaluate((p) => window.app.applyPreset(p), id);
            const kept = await page.evaluate(() => window.engine.getSequence().meta);
            assert.deepEqual([kept.width, kept.height], [aw, ah], 'applying a preset must keep the user resolution');
            const url = await page.evaluate((tt, o) => window.app.captureFramePNG(tt, o), holdT, { width: aw, height: ah, samples: 2 });
            const rawA = path.join(dir, `raw_${id}_${aw}x${ah}.png`);
            fs.writeFileSync(rawA, Buffer.from(url.split(',')[1], 'base64'));
            const aa = await analyze(rawA, bboxAlpha);
            fs.rmSync(rawA);
            const [ax0, ay0, ax1, ay1] = aa.bbox;
            const amx = aw * 0.04, amy = ah * 0.04;
            assert.ok(ax0 >= amx && ay0 >= amy && ax1 <= aw - 1 - amx && ay1 <= ah - 1 - amy, `${aw}x${ah}: logo bbox ${aa.bbox} violates the 4% margin`);
            assert.ok(ax1 - ax0 > 0.4 * aw || ay1 - ay0 > 0.4 * ah, `${aw}x${ah}: logo bbox ${aa.bbox} is too small in frame`);
          }
        } finally {
          await page.evaluate(() => window.app.setSequence({ ...window.engine.getSequence(), meta: { ...window.engine.getSequence().meta, width: 1920, height: 1080 } }));
        }

        const row = [];
        for (const f of files) row.push({ input: await sharp(f.file).resize(THUMB_W, THUMB_H).png().toBuffer(), left: row.length * THUMB_W, top: 0 });
        await sharp({ create: { width: THUMB_W * 5, height: THUMB_H, channels: 4, background: BG } }).composite(row).png().toFile(path.join(dir, `sheet_${id}.png`));
        finals.push({ id, file: files[4].file });
        for (const f of files) fs.rmSync(f.raw);
      });
    }

    if (finals.length) {
      const cols = 5;
      const rows = Math.ceil(finals.length / cols);
      const tiles = [];
      for (let i = 0; i < finals.length; i++) {
        tiles.push({ input: await sharp(finals[i].file).resize(THUMB_W, THUMB_H).png().toBuffer(), left: (i % cols) * THUMB_W, top: Math.floor(i / cols) * THUMB_H });
      }
      await sharp({ create: { width: THUMB_W * cols, height: THUMB_H * rows, channels: 4, background: BG } }).composite(tiles).png().toFile(path.join(dir, only ? 'overview_partial.png' : 'overview.png'));
    }
  }

  if (errors.length) console.log('Browser console issues:\n  ' + [...new Set(errors)].join('\n  '));
} finally {
  await browser.close();
  server.close();
}
console.log(failed ? `${failed} step(s) failed` : 'all steps passed');
process.exit(failed ? 1 : 0);
