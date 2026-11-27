import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';
import { start } from '../server.js';
import { ingest, normalizeSvg } from '../server/ingest.js';
import { BEVEL_PRESETS } from '../public/src/bevel-profiles.js';
import { checkMesh } from './lib/meshcheck.mjs';
import { launch, shoot } from './lib/shoot.mjs';

/*
 * Round 3: real client logos through ingest and a full render (parts view + default / Round / Deco Ridge looks), and the
 * solid-background detector on small inline SVGs.   PORT=4334 node tests/r3-logos.test.mjs
 * The client files are not in the repository: the real-logo steps are skipped when the folder is missing.
 */

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dir = process.env.LOGO_TEST_DIR || path.join(root, 'Artifacts', 'EPS-for Test');
const outDir = path.join(root, 'tests', 'out', 'r3-logos');
fs.mkdirSync(outDir, { recursive: true });
const PORT = Number(process.env.PORT || 4334);

/** Fixed expectations, recorded from the first full run: [min parts, max parts, had a background plate]. */
const EXPECT = {
  'carrot.eps': [22, 26, true],
  'echo.eps': [25, 29, true],
  'elite.eps': [22, 26, true],
  'nasa-6.svg': [54, 58, false],
  'NYE_CTC_2027__LOGO.eps': [26, 30, false],
  'red-bull-logo.svg': [35, 39, false],
  'S-crown.eps': [5, 7, true],
};

let failed = 0;
const step = async (name, fn) => {
  try { await fn(); console.log(`ok   ${name}`); } catch (err) { failed++; console.log(`FAIL ${name}\n     ${err.stack || err}`); }
};

/** A part that looks like a plate: no holes, covers 95% of the logo bounds, fills its box. */
function plates(info, vb) {
  return info.filter((p) => {
    const w = p.bbox.maxX - p.bbox.minX, h = p.bbox.maxY - p.bbox.minY;
    return !p.holes && w >= 0.95 * vb.w && h >= 0.95 * vb.h && p.area >= 0.9 * w * h;
  });
}

// ---------------------------------------------------------------- background detector (inline SVGs)
const art = '<path fill="#ff3300" d="M20 20H40V80H20Z"/><path fill="#00aa55" d="M55 30H80V70H55Z"/>';
const svg = (body, vb = '0 0 100 100') => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${vb}">${body}</svg>`;

await step('detector: a solid plate under artwork is removed and reported', () => {
  const r = normalizeSvg(svg(`<rect width="100" height="100" fill="#112233"/>${art}`, '-5 -5 110 110'));
  assert.equal(r.parts, 2);
  assert.equal(r.removedBackground.color, '#112233');
  assert.deepEqual(r.removedBackground.bounds, { x: 0, y: 0, w: 100, h: 100 });
});

await step('detector: a rounded plate and a plate split in two stacked rects are removed', () => {
  const rounded = normalizeSvg(svg(`<rect width="100" height="100" rx="12" fill="#222"/>${art}`, '-5 -5 110 110'));
  assert.equal(rounded.parts, 2);
  const split = normalizeSvg(svg(`<rect width="100" height="100" fill="#222"/><rect width="100" height="100" fill="#222"/>${art}`, '-5 -5 110 110'));
  assert.equal(split.parts, 2);
  assert.equal(split.removedBackground.count, 2);
});

await step('detector: a white page rectangle (artboard sized) is removed', () => {
  const r = normalizeSvg(svg(`<rect x="0" y="0" width="100" height="100" fill="#ffffff"/>${art}`));
  assert.equal(r.parts, 2);
  assert.equal(r.removedBackground.color, '#ffffff');
});

await step('detector: a hairline border around the whole artwork is removed', () => {
  const r = normalizeSvg(svg(`<path fill="#000" fill-rule="evenodd" d="M0 0H100V100H0Z M0.3 0.3V99.7H99.7V0.3Z"/>${art}`));
  assert.equal(r.parts, 2);
  assert.ok(r.removedBackground);
});

await step('detector: a lone rectangle is kept', () => {
  const r = normalizeSvg(svg('<rect x="10" y="10" width="80" height="80" fill="#c00"/>'));
  assert.equal(r.parts, 1);
  assert.equal(r.removedBackground, null);
});

await step('detector: a badge disc under letters, an ellipse and a plate with cut-out holes are kept', () => {
  const disc = normalizeSvg(svg(`<circle cx="50" cy="50" r="50" fill="#123"/>${art}`));
  assert.equal(disc.parts, 3);
  assert.equal(disc.removedBackground, null);
  const ellipse = normalizeSvg(svg(`<ellipse cx="60" cy="40" rx="60" ry="40" fill="#123"/><path fill="#fa0" d="M30 20H50V60H30Z"/>`, '0 0 120 80'));
  assert.equal(ellipse.parts, 2);
  const holed = normalizeSvg(svg(`<path fill="#123" fill-rule="evenodd" d="M0 0H100V100H0Z M20 20H40V80H20Z"/><path fill="#fa0" d="M60 30H80V70H60Z"/>`, '-5 -5 110 110'));
  assert.equal(holed.parts, 2);
  assert.equal(holed.removedBackground, null);
});

await step('detector: a plate with a gradient fill, or above the artwork in paint order, is kept', () => {
  const grad = normalizeSvg(svg(`<defs><linearGradient id="g"><stop offset="0" stop-color="#000"/><stop offset="1" stop-color="#555"/></linearGradient></defs><rect width="100" height="100" fill="url(#g)"/>${art}`, '-5 -5 110 110'));
  assert.equal(grad.parts, 3);
  const above = normalizeSvg(svg(`${art}<rect width="100" height="100" fill="#112233" fill-opacity="0.5"/>`, '-5 -5 110 110'));
  assert.equal(above.parts, 3);
});

await step('detector: options.keepBackground keeps the plate (and ingest passes it through)', async () => {
  const text = svg(`<rect width="100" height="100" fill="#112233"/>${art}`, '-5 -5 110 110');
  assert.equal(normalizeSvg(text, { keepBackground: true }).parts, 3);
  assert.equal(normalizeSvg(text, { keepBackground: true }).removedBackground, null);
  const on = await ingest({ svg: Buffer.from(text), options: { keepBackground: true } });
  const off = await ingest({ svg: Buffer.from(text) });
  assert.equal(on.parts, 3);
  assert.equal(off.parts, 2);
  assert.equal(off.removedBackground.color, '#112233');
});

await step('detector: a circular emblem outline is kept (only a rectangular hairline border goes)', () => {
  const ring = `<path fill="#000" fill-rule="evenodd" d="M0 50A50 50 0 1 0 100 50A50 50 0 1 0 0 50Z M1 50A49 49 0 1 0 99 50A49 49 0 1 0 1 50Z"/>${art}`;
  const r = normalizeSvg(svg(ring));
  assert.equal(r.parts, 3);
  assert.equal(r.removedBackground, null);
});

await step('detector: an inset panel on a plate is artwork, only the plate goes', () => {
  const nested = `<rect width="100" height="100" rx="12" fill="#1a8f3c"/><rect x="10" y="10" width="80" height="80" rx="8" fill="#ffffff"/><path fill="#1a8f3c" d="M30 30H40V70H30Z"/><path fill="#1a8f3c" d="M55 30H70V70H55Z"/>`;
  const r = normalizeSvg(svg(nested, '-5 -5 110 110'));
  assert.equal(r.parts, 3, 'panel and bars stay');
  assert.equal(r.removedBackground.count, 1);
  assert.equal(r.removedBackground.color, '#1a8f3c');
});

await step('detector: a square badge with only a glyph on it drops the badge by default; Keep background restores it', async () => {
  const text = svg('<rect width="100" height="100" fill="#c00"/><path fill="#fff" d="M30 20H70V30H55V80H45V30H30Z"/>');
  const off = normalizeSvg(text);
  assert.equal(off.parts, 1);
  assert.equal(off.removedBackground.color, '#cc0000');
  const on = normalizeSvg(text, { keepBackground: true });
  assert.equal(on.parts, 2);
  assert.equal(on.removedBackground, null);
  assert.equal((await ingest({ svg: Buffer.from(text), options: { keepBackground: true } })).parts, 2);
});

// ---------------------------------------------------------------- browser: UI line and switch, real logos
const server = await start(PORT);
const browser = await launch();
const errors = [];
try {
  const page = await browser.newPage();
  await page.setViewport({ width: 1400, height: 900 });
  page.on('console', (m) => { if (['error', 'warning'].includes(m.type())) errors.push(`${m.type()}: ${m.text()}`); });
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
  await page.goto(`http://127.0.0.1:${PORT}`, { waitUntil: 'load' });
  await page.waitForFunction('window.app && window.app.presets.length > 0');

  await step('UI: "Removed a solid background" line and the Keep background switch re-ingest the file', async () => {
    const file = path.join(outDir, 'plate-test.svg');
    fs.writeFileSync(file, svg(`<rect width="100" height="100" fill="#112233"/>${art}`, '-5 -5 110 110'));
    await (await page.$('#file-input')).uploadFile(file);
    await page.waitForFunction(() => document.querySelectorAll('#parts .li').length === 2);
    assert.match(await page.$eval('#bg-note', (e) => e.textContent), /Removed a solid background/);
    await page.click('#keep-background');
    await page.waitForFunction(() => document.querySelectorAll('#parts .li').length === 3);
    assert.equal(await page.$eval('#keep-background', (e) => e.checked), true);
    await page.click('#keep-background');
    await page.waitForFunction(() => document.querySelectorAll('#parts .li').length === 2);
  });

  if (!fs.existsSync(dir)) console.log(`skip real logos: ${dir} not found (client files are not in the repository)`);
  else {
    const meshReport = (svgText, logo) => page.evaluate(async (text, logo, src) => {
      const check = new Function(`return ${src}`)();
      const { parseLogoSvg, buildLogoParts } = await import('/src/geometry.js');
      const { createDefaultSequence } = await import('/src/schema.js');
      const lp = { ...createDefaultSequence().logo, ...logo };
      const parts = buildLogoParts(parseLogoSvg(text, lp.fitWidth), lp);
      const bad = [];
      for (const p of parts) {
        const m = check(p.geometry.attributes.position.array, p.geometry.attributes.normal.array);
        if (m.open || m.nonManifold || m.degenerate || m.collapsed || m.volume <= 0) bad.push({ id: p.id, ...m });
      }
      return { parts: parts.length, bad, unsound: parts.reduce((s, p) => s + p.geometry.userData.stats.unsound, 0) };
    }, svgText, logo, checkMesh.toString());

    const looks = [
      ['default', {}],
      ...['round', 'deco-ridge'].map((id) => {
        const p = BEVEL_PRESETS.find((b) => b.id === id);
        return [id, { bevel: { preset: id }, bevelSize: p.suggest.size, bevelThickness: p.suggest.depth, bevelSegments: p.suggest.segments }];
      }),
    ];

    for (const file of fs.readdirSync(dir).sort()) {
      if (!EXPECT[file]) continue;
      const name = file.replace(/\.\w+$/, '');
      const [lo, hi, hadPlate] = EXPECT[file];
      await step(`${file}: ingest, no plate left, watertight meshes, parts + renders in tests/out/r3-logos/`, async () => {
        const buf = fs.readFileSync(path.join(dir, file));
        const r = await ingest(file.endsWith('.eps') ? { eps: buf } : { svg: buf });
        assert.ok(r.ok);
        assert.ok(r.parts >= lo && r.parts <= hi, `${r.parts} parts, expected ${lo}..${hi}`);
        assert.equal(Boolean(r.removedBackground), hadPlate, `removedBackground ${JSON.stringify(r.removedBackground)}`);
        const full = normalizeSvg(r.svg, { keepBackground: true });
        assert.deepEqual(plates(full.partsInfo, full.viewBox), [], 'no plate remains');
        fs.writeFileSync(path.join(outDir, `${name}.svg`), r.svg);
        await sharp(Buffer.from(r.svg), { density: 96 }).resize({ width: 900, height: 700, fit: 'inside' }).flatten({ background: '#6b6f78' }).png().toFile(path.join(outDir, `${name}_parts.png`));
        const tiles = [];
        for (const [look, logo] of looks) {
          const m = await meshReport(r.svg, logo);
          assert.equal(m.bad.length, 0, `${look}: ${JSON.stringify(m.bad.slice(0, 2))}`);
          assert.equal(m.unsound, 0, `${look}: unsound triangulation`);
          const png = await shoot(page, r.svg, { w: 1000, h: 700, logo, samples: 4 });
          tiles.push(await sharp(png).flatten({ background: '#2b2e34' }).resize(500, 350).png().toBuffer());
        }
        await sharp({ create: { width: 1500, height: 350, channels: 3, background: '#000' } }).composite(tiles.map((input, i) => ({ input, left: i * 500, top: 0 }))).png().toFile(path.join(outDir, `${name}_render.png`));
      });
    }
  }
  assert.deepEqual(errors.filter((e) => !/favicon|Failed to load resource/.test(e)), [], 'no console errors');
} finally {
  await browser.close();
  server.close();
}


if (failed) { console.log(`\n${failed} step(s) failed`); process.exit(1); }
console.log('\nall r3-logos steps passed');
