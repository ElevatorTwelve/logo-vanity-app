// Presets / look-dev stream of v2: 25 presets, the five new genre presets and their v2 features, every preset on the real
// 28-part client EPS, the Deco Ridge match against the client reference, and the picture evidence in tests/out/v2-presets/.
// Usage: PORT=4305 node tests/v2-presets.test.mjs   (the real client files are optional; their steps skip when missing)
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';
import { start } from '../server.js';
import { ingestEps } from '../server/ingest.js';
import { launch, shoot } from './lib/shoot.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const outDir = path.join(root, 'tests', 'out', 'v2-presets');
fs.mkdirSync(outDir, { recursive: true });
const PORT = Number(process.env.PORT || 4305);
const LOGO_DIR = process.env.LOGO_DIR || '';
const EPS = LOGO_DIR ? path.join(LOGO_DIR, 'NYE_CTC_2027__LOGO.eps') : '';
const REF_PNG = LOGO_DIR ? path.join(LOGO_DIR, 'NYE_CTC__2027_MAIN LOGO__TEXT ONLY.png') : '';
const NEW_IDS = ['countdown-gold', 'spotlight-haze', 'venetian-noir', 'stadium-fly-through', 'soft-clay-pop'];
const WEAK_IDS = ['night-terror', 'carved-monument', 'midnight-reveal', 'toy-box'];
const BG = { r: 36, g: 38, b: 42, alpha: 1 };

let failed = 0;
const step = async (name, fn) => {
  const t0 = Date.now();
  try {
    await fn();
    console.log(`ok   ${name} (${Date.now() - t0} ms)`);
  } catch (err) {
    failed++;
    console.log(`FAIL ${name}\n     ${err.stack || err}`);
  }
};
const skip = (name, why) => console.log(`skip ${name} (${why})`);

const label = (text, w, h) => Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}"><text x="14" y="30" font-family="Helvetica, Arial" font-size="22" fill="#fff" stroke="#000" stroke-width="0.7" paint-order="stroke">${text}</text></svg>`);

/** Keep only the parts of a normalized SVG matching `pred(partInfo)`, plus two tiny anchors so the logo fit is unchanged. */
function subsetSvg(result, pred) {
  const keep = new Set(result.partsInfo.filter(pred).map((p) => p.id));
  const lines = result.svg.split('\n').filter((l) => !l.startsWith('<path') || keep.has(/id="([^"]+)"/.exec(l)[1]));
  const b = result.viewBox;
  lines.splice(lines.length - 1, 0,
    `<path id="anchor-a" fill="#000" d="M${b.x} ${b.y}L${b.x + 1} ${b.y}L${b.x + 1} ${b.y + 1}Z"/>`,
    `<path id="anchor-b" fill="#000" d="M${b.x + b.w - 1} ${b.y + b.h - 1}L${b.x + b.w} ${b.y + b.h - 1}L${b.x + b.w} ${b.y + b.h}Z"/>`);
  return lines.join('\n');
}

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

  const loadNova = async () => page.evaluate((svg) => window.app.loadSvgText(svg), fs.readFileSync(path.join(root, 'fixtures', 'nova.svg'), 'utf8'));
  const cap = async (t, w, h, samples) => Buffer.from((await page.evaluate((tt, o) => window.app.captureFramePNG(tt, o), t, { width: w, height: h, samples })).split(',')[1], 'base64');
  const onGrey = async (raw, w, h) => sharp({ create: { width: w, height: h, channels: 4, background: BG } }).composite([{ input: raw }]).png().toBuffer();
  /** The time of the hold: the end of the shot, or just before the exit animation starts. */
  const holdTime = () => page.evaluate(() => {
    const s = window.engine.getSequence();
    return s.animation.exit.enabled ? s.animation.exit.start - 0.05 : s.meta.duration;
  });
  const strip = async (id, file) => {
    await page.evaluate((p) => window.app.applyPreset(p), id);
    const { dur, exit } = await page.evaluate(() => { const s = window.engine.getSequence(); return { dur: s.meta.duration, exit: s.animation.exit }; });
    const hold = exit.enabled ? exit.start - 0.05 : dur;
    const fr = exit.enabled ? [0.06, 0.16, 0.3, 0.6, 0.83, 0.92].map((f) => f * dur) : [0.08, 0.25, 0.42, 0.6, 0.8, 1].map((f) => f * dur);
    if (!exit.enabled) fr[5] = hold;
    const tiles = [];
    for (let i = 0; i < 6; i++) tiles.push({ input: await onGrey(await cap(+fr[i].toFixed(3), 640, 360, 4), 640, 360), left: (i % 3) * 640, top: Math.floor(i / 3) * 360 });
    await sharp({ create: { width: 1920, height: 720, channels: 4, background: BG } }).composite(tiles).png().toFile(file);
  };

  await step('library holds 25 presets including the five new ones', async () => {
    const ids = await page.evaluate(() => window.app.presets);
    assert.equal(new Set(ids).size, 25);
    for (const id of NEW_IDS) assert.ok(ids.includes(id), id);
  });

  await step('new presets use their v2 features and stay alpha-clean', async () => {
    await loadNova();
    const seqs = await page.evaluate(async (ids) => {
      const { getPreset } = await import('/src/presets/index.js');
      const { presetContext } = await import('/src/presets/context.js');
      const { normalizeSequence } = await import('/src/schema.js');
      const ctx = presetContext(window.engine);
      return Object.fromEntries(ids.map((id) => [id, normalizeSequence(getPreset(id).build(ctx))]));
    }, NEW_IDS);
    const cg = seqs['countdown-gold'];
    assert.equal(cg.logo.bevel.preset, 'deco-ridge');
    assert.ok(cg.lights.some((l) => l.id === 'rim' && l.color === '#f01fe0'), 'magenta rim light');
    const sh = seqs['spotlight-haze'];
    assert.ok(sh.lights.some((l) => l.type === 'spot' && l.volumetric?.enabled && l.volumetric.occlude && l.volumetric.dust > 0), 'volumetric occluded spot with dust');
    assert.ok(sh.environment.haze > 0);
    const vn = seqs['venetian-noir'];
    const blinds = vn.lights.find((l) => l.gobo?.enabled && l.gobo.pattern === 'blinds');
    assert.ok(blinds?.volumetric?.enabled, 'blinds gobo with volumetric shafts');
    assert.ok(blinds.tracks.goboRotation.length >= 2, 'drifting gobo rotation');
    const st = seqs['stadium-fly-through'];
    assert.equal(st.animation.style, 'tracking-z');
    assert.ok(st.animation.exit.enabled && st.animation.exit.start + st.animation.exit.duration <= st.meta.duration);
    assert.ok(['step', 'chamfer'].includes(st.logo.bevel.preset));
    const sc = seqs['soft-clay-pop'];
    assert.equal(sc.logo.bevel.preset, 'pillow');
    assert.ok(sc.lights.some((l) => l.type === 'sky') && sc.lights.some((l) => l.type === 'ambient') && sc.environment.lightIntensity > 0, 'sky + ambient + environment light');
    for (const [id, s] of Object.entries(seqs)) assert.equal(s.environment.background.enabled, false, `${id} keeps a transparent background`);
  });

  let eps = null;
  if (fs.existsSync(EPS)) eps = await ingestEps(fs.readFileSync(EPS));
  else skip('real EPS steps', 'client file not found');

  if (eps) {
    await step('every preset frames and renders the 28-part real EPS (hold frame, alpha, margins, speed)', async () => {
      assert.equal(eps.parts, 28);
      await page.evaluate((s) => window.app.loadSvgText(s), eps.svg);
      const ids = await page.evaluate(() => window.app.presets);
      for (const id of ids) {
        const t0 = Date.now();
        await page.evaluate((p) => window.app.applyPreset(p), id);
        const hold = await holdTime();
        const raw = await cap(hold, 960, 540, 2);
        const ms = Date.now() - t0;
        const { data, info } = await sharp(raw).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
        const rowN = new Uint32Array(info.height), colN = new Uint32Array(info.width);
        let solid = 0;
        for (let y = 0; y < info.height; y++) for (let x = 0; x < info.width; x++) {
          const a = data[(y * info.width + x) * 4 + 3];
          if (a > 200) { rowN[y]++; colN[x]++; solid++; }
        }
        const lo = (arr) => arr.findIndex((n) => n >= 6), hi = (arr) => { for (let i = arr.length - 1; i >= 0; i--) if (arr[i] >= 6) return i; return -1; };
        const [x0, y0, x1, y1] = [lo(colN), lo(rowN), hi(colN), hi(rowN)];
        assert.ok(solid / (info.width * info.height) > 0.01, `${id}: logo must be visible on the EPS`);
        assert.ok(x0 >= info.width * 0.03 && y0 >= info.height * 0.03 && x1 <= info.width * 0.97 && y1 <= info.height * 0.97, `${id}: EPS bbox ${[x0, y0, x1, y1]} violates the margin`);
        assert.ok(ms < 20000, `${id}: ${ms} ms for one EPS hold frame`);
      }
    });

    await step('pictures: hero frame of each new preset on the real EPS', async () => {
      await page.evaluate((s) => window.app.loadSvgText(s), eps.svg);
      for (const id of NEW_IDS) {
        await page.evaluate((p) => window.app.applyPreset(p), id);
        const raw = await cap(await holdTime(), 1280, 720, 8);
        await sharp(await onGrey(raw, 1280, 720)).composite([{ input: label(id, 1280, 720) }]).png().toFile(path.join(outDir, `${id}_eps_hero.png`));
      }
    });

    await step('pictures: Deco Ridge on the real "2027" next to the client reference (plus a 1920 px zoom crop)', async () => {
      const digits = subsetSvg(eps, (p) => p.bbox.minY > 330 && p.bbox.maxY - p.bbox.minY > 200);
      const gold = (extra) => ({ base: 'satin-gold-fine', overrides: extra });
      const shot = (w, h) => shoot(page, digits, {
        cam: [0.8, -1.0, 20.5], target: [0.4, -1.6, 0], fov: 14, w, h, samples: 8, env: 'studio-softbox', envI: 0.35,
        mat: { face: gold({ color: '#e2bf72', metalness: 0.9 }), bevel: gold({ color: '#e6c680', metalness: 0.8, roughness: 0.45 }), side: gold({ color: '#c01878', roughness: 0.45 }) },
        logo: { depth: 0.9, bevelSize: 0.34, bevelThickness: 0.3, bevelSegments: 1, bevel: { preset: 'deco-ridge' } },
        lights: [
          { id: 'key', type: 'area', color: '#fff0cc', intensity: 26, position: [14, 9, 5], target: [0, -1.5, 0], size: [6, 4] },
          { id: 'mag', type: 'area', color: '#f01fe0', intensity: 14, position: [-13, -3, 3], target: [0, -1.5, 0], size: [4, 7] },
          { id: 'mag2', type: 'area', color: '#f01fe0', intensity: 9, position: [2, -12, 8], target: [0, -1.5, 0], size: [10, 3] },
        ],
      });
      const ours = await shot(1120, 700);
      fs.writeFileSync(path.join(outDir, 'deco_ridge_render.png'), ours);
      const big = await sharp(await shot(1920, 1080)).flatten({ background: '#08080a' }).extract({ left: 640, top: 190, width: 700, height: 460 }).png().toBuffer();
      fs.writeFileSync(path.join(outDir, 'deco_ridge_zoom_crop.png'), big);
      if (!fs.existsSync(REF_PNG)) { skip('reference side-by-side', 'reference PNG missing'); return; }
      const ref = await sharp(REF_PNG).extract({ left: 250, top: 320, width: 740, height: 345 }).resize(1120, 523).png().toBuffer();
      await sharp({ create: { width: 2240, height: 700, channels: 4, background: '#08080a' } }).composite([
        { input: await sharp(ref).flatten({ background: '#08080a' }).extend({ top: 88, bottom: 89, background: '#08080a' }).toBuffer(), left: 0, top: 0 },
        { input: await sharp(ours).flatten({ background: '#08080a' }).toBuffer(), left: 1120, top: 0 },
        { input: label('REFERENCE (client render)', 1120, 700), left: 0, top: 0 },
        { input: label('DECO RIDGE (this app)', 1120, 700), left: 1120, top: 0 },
      ]).png().toFile(path.join(outDir, 'deco_ridge_vs_reference.png'));
    });
  }

  await step('pictures: 6-frame strip of each new preset on nova', async () => {
    await loadNova();
    for (const id of NEW_IDS) await strip(id, path.join(outDir, `${id}_nova_strip.png`));
  });

  await step('pictures: after hero of the four refined presets (and before/after when the before frames exist)', async () => {
    await loadNova();
    for (const id of WEAK_IDS) {
      await page.evaluate((p) => window.app.applyPreset(p), id);
      const after = await onGrey(await cap(await holdTime(), 1280, 720, 8), 1280, 720);
      fs.writeFileSync(path.join(outDir, `${id}_after.png`), after);
      const beforeFile = path.join(outDir, 'before', `${id}_nova_hero.png`);
      if (!fs.existsSync(beforeFile)) continue;
      await sharp({ create: { width: 2560, height: 720, channels: 4, background: BG } }).composite([
        { input: await sharp(beforeFile).resize(1280, 720).png().toBuffer(), left: 0, top: 0 },
        { input: after, left: 1280, top: 0 },
        { input: label(`${id} BEFORE`, 1280, 720), left: 0, top: 0 },
        { input: label(`${id} AFTER`, 1280, 720), left: 1280, top: 0 },
      ]).png().toFile(path.join(outDir, `${id}_before_after.png`));
    }
  });

  await step('pictures: overview sheet of all 25 presets (hold frames on nova)', async () => {
    await loadNova();
    const ids = await page.evaluate(() => window.app.presets);
    const tiles = [];
    for (let i = 0; i < ids.length; i++) {
      await page.evaluate((p) => window.app.applyPreset(p), ids[i]);
      const img = await onGrey(await cap(await holdTime(), 480, 270, 4), 480, 270);
      tiles.push({ input: await sharp(img).composite([{ input: label(ids[i], 480, 270) }]).png().toBuffer(), left: (i % 5) * 480, top: Math.floor(i / 5) * 270 });
    }
    await sharp({ create: { width: 2400, height: 270 * Math.ceil(ids.length / 5), channels: 4, background: BG } }).composite(tiles).png().toFile(path.join(outDir, 'overview_25.png'));
  });

  await step('no console errors during the presets run', async () => {
    assert.deepEqual(errors.filter((e) => !/favicon|404/.test(e)), []);
  });
} finally {
  await browser.close();
  server.close();
}
console.log(failed ? `${failed} step(s) failed` : 'all steps passed');
process.exit(failed ? 1 : 0);
