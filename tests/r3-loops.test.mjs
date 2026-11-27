import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import puppeteer from 'puppeteer-core';
import sharp from 'sharp';

/*
 * Pre-rendered preset rollover loops: the sheets and index exist and look right (contact sheet in tests/out/r3-loops/),
 * hovering a card plays the sheet without any live render, only a few decoded sheets stay alive, an export pauses the loop,
 * a missing sheet is silent and user presets have no loop.   PORT=4335 node tests/r3-loops.test.mjs
 */

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const outDir = path.join(root, 'tests', 'out', 'r3-loops');
fs.mkdirSync(outDir, { recursive: true });
process.env.LOGO_VANITY_PRESETS_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'lv-r3-presets-'));
const { start } = await import('../server.js');
const loopsDir = path.join(root, 'public', 'preset-loops');
const PORT = Number(process.env.PORT || 4335);
const CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';

const server = await start(PORT);
const browser = await puppeteer.launch({
  executablePath: CHROME,
  headless: 'new',
  args: ['--use-angle=metal', '--enable-gpu', '--ignore-gpu-blocklist', '--no-first-run', '--window-size=1440,900'],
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
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

try {
  const index = JSON.parse(fs.readFileSync(path.join(loopsDir, 'index.json'), 'utf8'));

  await step('sheets: index.json and one webp per preset, each under 150 KB, total under 4 MB', async () => {
    const page = await browser.newPage();
    await page.goto(`http://127.0.0.1:${PORT}`, { waitUntil: 'load' });
    await page.waitForFunction('window.app && window.app.presets.length > 0');
    const ids = await page.evaluate(() => window.app.presets);
    await page.close();
    assert.equal(ids.length, 25);
    assert.deepEqual([...index.presets].sort(), [...ids].sort(), 'index lists every built-in preset');
    assert.ok(index.frames >= 16 && index.width > 0 && index.height > 0 && index.fps > 0);
    let total = 0;
    for (const id of ids) {
      const size = fs.statSync(path.join(loopsDir, `${id}.webp`)).size;
      assert.ok(size < 150 * 1024, `${id}: ${size} bytes`);
      const m = await sharp(path.join(loopsDir, `${id}.webp`)).metadata();
      assert.equal(m.width, index.width * index.frames);
      assert.equal(m.height, index.height);
      total += size;
    }
    assert.ok(total < 4 * 1024 * 1024, `total ${total}`);
    console.log(`     ${ids.length} sheets, ${(total / 1024).toFixed(0)} KB in total, ${index.frames} frames of ${index.width}x${index.height} at ${index.fps} fps`);
  });

  await step('contact sheet: middle and last frame of every loop (tests/out/r3-loops/contact.png), none black, loops move', async () => {
    const tiles = [];
    const problems = [];
    const cw = 240, ch = 135;
    for (const [n, id] of index.presets.entries()) {
      const file = path.join(loopsDir, `${id}.webp`);
      const frame = async (i) => sharp(file).extract({ left: i * index.width, top: 0, width: index.width, height: index.height }).resize(cw, ch).png().toBuffer();
      const mid = await frame(Math.floor(index.frames / 2));
      const last = await frame(index.frames - 1);
      const first = await frame(0);
      const spread = async (b) => (await sharp(b).stats()).channels.slice(0, 3).reduce((a, c) => a + c.stdev, 0) / 3;
      if ((await spread(last)) < 2) problems.push(`${id}: the last frame is empty`);
      if (first.equals(last)) problems.push(`${id}: the loop does not move`);
      const col = n % 5, row = Math.floor(n / 5);
      tiles.push({ input: mid, left: col * (cw * 2 + 8), top: row * (ch + 8) }, { input: last, left: col * (cw * 2 + 8) + cw, top: row * (ch + 8) });
    }
    await sharp({ create: { width: 5 * (cw * 2 + 8), height: 5 * (ch + 8), channels: 3, background: '#000' } }).composite(tiles).png().toFile(path.join(outDir, 'contact.png'));
    assert.deepEqual(problems, []);
  });

  const page = await browser.newPage();
  await page.setViewport({ width: 1440, height: 900 });
  page.on('console', (m) => { if (['error', 'warning'].includes(m.type())) errors.push(`${m.type()}: ${m.text()}`); });
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
  const sheetRequests = [];
  await page.setRequestInterception(true);
  page.on('request', (req) => {
    const u = req.url();
    if (u.includes('/preset-loops/') && u.endsWith('.webp')) sheetRequests.push(path.basename(u));
    if (u.endsWith('/preset-loops/toy-box.webp')) req.respond({ status: 404, body: 'missing' });
    else req.continue();
  });
  await page.goto(`http://127.0.0.1:${PORT}`, { waitUntil: 'load' });
  await page.waitForSelector('#file-input', { visible: false });
  await page.waitForFunction('window.app && window.app.ctx.userPresets');
  const run = (fn, ...a) => page.evaluate(fn, ...a);
  const card = (id) => `.card[data-preset="${id}"]`;
  const hover = async (id) => {
    const el = await page.waitForSelector(card(id));
    await el.scrollIntoView();
    await sleep(200);
    await settle();
    await run(() => { window.__renders = 0; window.__thumbCalls = 0; });
    await el.hover();
  };
  /** Wait until the still thumbnails of cards scrolled into view have finished rendering (renders stop for a while). */
  const settle = async () => {
    for (let last = -1, quiet = 0; quiet < 5;) {
      const n = await run(() => window.__renders);
      quiet = n === last ? quiet + 1 : 0;
      last = n;
      await sleep(200);
    }
  };
  const leave = async () => { await page.mouse.move(700, 450); await sleep(250); };

  await step('hover plays the pre-rendered sheet, makes no render call, leaving stops it', async () => {
    await run(async () => {
      const { Engine } = await import('/src/engine.js');
      window.__renders = 0;
      const orig = Engine.prototype.renderFrameRGBA;
      Engine.prototype.renderFrameRGBA = function patched(...a) { window.__renders++; return orig.apply(this, a); };
      const svg = await (await fetch('/fixtures/nova.svg')).text();
      await window.app.loadFiles([new File([new Blob([svg], { type: 'image/svg+xml' })], 'nova.svg')]);
    });
    await page.waitForFunction(() => document.querySelectorAll('.card.ready').length >= 1, { timeout: 30000 });
    await run(() => {
      const th = window.app.ctx.renderService.thumbnail.bind(window.app.ctx.renderService);
      window.__thumbCalls = 0;
      window.app.ctx.renderService.thumbnail = (id) => { window.__thumbCalls++; return th(id); };
    });
    const before = sheetRequests.length;
    await hover('hero-gold');
    await page.waitForSelector(`${card('hero-gold')}.looping`, { timeout: 8000 });
    const seen = new Set();
    for (let i = 0; i < 12; i++) { seen.add(await run(() => document.querySelector('.card[data-preset="hero-gold"]').dataset.frame)); await sleep(90); }
    assert.ok(seen.size >= 6, `frames advance (${seen.size} distinct)`);
    const px = await run(() => { const cv = document.querySelector('.card[data-preset="hero-gold"] canvas.loop'); return [cv.width, cv.height, cv.getContext('2d').getImageData(0, 0, cv.width, cv.height).data.some((v) => v > 40)]; });
    assert.deepEqual(px.slice(0, 2), [index.width, index.height]);
    assert.ok(px[2], 'canvas has content');
    assert.equal(await run(() => window.__renders), 0, 'no live render while looping');
    assert.equal(await run(() => window.__thumbCalls), 0, 'no thumbnail request while looping');
    assert.deepEqual(sheetRequests.slice(before), ['hero-gold.webp'], 'one sheet fetched');
    await page.screenshot({ path: path.join(outDir, 'hover-card.png') });
    await leave();
    assert.equal(await run(() => document.querySelector('.card[data-preset="hero-gold"]').classList.contains('looping')), false);
    assert.equal(await run(() => document.querySelector('.card[data-preset="hero-gold"]').dataset.frame), undefined);
    await hover('hero-gold');
    await page.waitForSelector(`${card('hero-gold')}.looping`);
    await leave();
    assert.equal(sheetRequests.filter((n) => n === 'hero-gold.webp').length, 1, 'the decoded sheet is reused');
  });

  await step('at most 3 sheets stay decoded after hovering many cards', async () => {
    for (const id of ['shatter-steel', 'neon-noir', 'luxury-pearl', 'deep-space', 'molten-forge']) {
      await hover(id);
      await page.waitForSelector(`${card(id)}.looping`, { timeout: 8000 });
      await leave();
    }
    const s = await run(() => window.app.ctx.loops.stats());
    assert.ok(s.decoded <= 3, `decoded ${s.decoded}`);
    assert.ok(s.fetched >= 6, `fetched ${s.fetched}`);
    assert.equal(await run(() => window.__renders), 0);
  });

  await step('an export pauses the loop and blocks new ones', async () => {
    await hover('retro-chrome');
    await page.waitForSelector(`${card('retro-chrome')}.looping`, { timeout: 8000 });
    await run(() => window.app.ctx.ui.set('exporting', true));
    await sleep(200);
    assert.equal(await run(() => document.querySelector('.card[data-preset="retro-chrome"]').classList.contains('looping')), false, 'stopped by export');
    await leave();
    await hover('heavy-impact');
    await sleep(600);
    assert.equal(await run(() => document.querySelector('.card[data-preset="heavy-impact"]').classList.contains('looping')), false, 'no loop during export');
    await run(() => window.app.ctx.ui.set('exporting', false));
    await leave();
    await hover('heavy-impact');
    await page.waitForSelector(`${card('heavy-impact')}.looping`, { timeout: 8000 });
    await leave();
  });

  await step('a missing sheet is silent: no loop, no page error', async () => {
    const before = errors.length;
    await hover('toy-box');
    await sleep(900);
    assert.equal(await run(() => document.querySelector('.card[data-preset="toy-box"]').classList.contains('looping')), false);
    assert.equal(await run(() => !!document.querySelector('.card[data-preset="toy-box"] canvas.loop')), false);
    await leave();
    assert.deepEqual(errors.slice(before).filter((e) => !/Failed to load resource/.test(e)), []);
  });

  await step('user presets show their still thumbnail only', async () => {
    await run(async () => { await window.app.applyPreset('hero-gold'); await window.app.ctx.userPresets.save({ name: 'Mine' }); });
    await page.click('#preset-filters [data-tag="@mine"]');
    const el = await page.waitForSelector('.card.user');
    await sleep(500);
    await el.hover();
    await sleep(700);
    assert.equal(await run(() => document.querySelector('.card.user').classList.contains('looping')), false);
    assert.equal(await run(() => !!document.querySelector('.card.user canvas.loop')), false);
    await leave();
  });

  assert.deepEqual(errors.filter((e) => !/favicon|Failed to load resource/.test(e)), [], 'no console errors');
} finally {
  await browser.close();
  server.close();
}

if (failed) {
  console.log(`\n${failed} step(s) failed`);
  process.exit(1);
}
console.log('\nall r3-loops steps passed');
