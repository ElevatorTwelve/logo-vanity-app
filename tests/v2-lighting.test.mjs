import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import puppeteer from 'puppeteer-core';
import sharp from 'sharp';
import { start } from '../server.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const outDir = path.join(root, 'tests', 'out', 'v2-lighting');
fs.mkdirSync(outDir, { recursive: true });
const CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const W = 960, H = 540;
const SAMPLES = Number(process.env.SAMPLES || 8);

const server = await start(Number(process.env.PORT) || 4304);
const base = `http://127.0.0.1:${server.address().port}`;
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
  const page = await browser.newPage();
  await page.setViewport({ width: 1440, height: 900 });
  page.on('console', (m) => { if (['error', 'warning'].includes(m.type())) errors.push(`${m.type()}: ${m.text()}`); });
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
  await page.goto(base, { waitUntil: 'load' });
  await page.waitForFunction('window.app && window.app.presets.length > 0');
  await page.evaluate(async () => {
    window.app.loadSvgText(await (await fetch('/fixtures/nova.svg')).text());
  });

  /** Sequence builder runs in the page: a metal nova in a studio, static 3/4 camera, no lights unless given. */
  const makeSeq = (patch = {}) => page.evaluate((p) => {
    const gold = { base: 'polished-gold', overrides: {} };
    const seq = {
      name: 'v2-lighting', meta: { fps: 24, duration: 6, width: 960, height: 540, seed: 5 },
      camera: { keyframes: [{ t: 0, position: [5, 1.5, 23], target: [0, 0, 0], fov: 32, roll: 0, interp: 'linear', ease: 'linear' }] },
      materials: { default: { face: gold, bevel: gold, side: gold } },
      environment: { kind: 'procedural', preset: 'studio-softbox', intensity: 1 },
      post: { bloom: { enabled: true, strength: 0.2 } },
      animation: { style: 'unit-arrive', duration: 1.2, start: 0, stagger: 0, params: {} },
      lights: [],
    };
    const merge = (a, b) => { for (const k of Object.keys(b)) { if (b[k] && typeof b[k] === 'object' && !Array.isArray(b[k]) && a[k] && typeof a[k] === 'object' && !Array.isArray(a[k])) merge(a[k], b[k]); else a[k] = b[k]; } return a; };
    return merge(seq, p);
  }, patch);
  const setSeq = async (patch) => {
    const seq = await makeSeq(patch);
    await page.evaluate((s) => window.app.setSequence(s), seq);
  };
  const T = 4;
  const capture = (t = T, o = {}) => page.evaluate((tt, op) => window.app.captureFramePNG(tt, op), t, { width: W, height: H, samples: SAMPLES, ...o });
  const raw = async (name, dataUrl, bg) => {
    const file = path.join(outDir, `${name}.png`);
    const buf = Buffer.from(dataUrl.split(',')[1], 'base64');
    fs.writeFileSync(file, buf);
    if (bg) await sharp({ create: { width: W, height: H, channels: 4, background: { r: bg.r, g: bg.g, b: bg.b, alpha: 1 } } }).composite([{ input: buf }]).png().toFile(path.join(outDir, `${name}_on_${bg.tag}.png`));
    const { data, info } = await sharp(buf).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
    return { data, w: info.width, h: info.height, buf };
  };
  const shot = async (name, patch, o = {}) => {
    await setSeq(patch);
    const img = await raw(name, await capture(o.t ?? T, o));
    if (o.dark !== false) await sharp({ create: { width: W, height: H, channels: 4, background: { r: 18, g: 18, b: 22, alpha: 1 } } }).composite([{ input: img.buf }]).png().toFile(path.join(outDir, `${name}_on_dark.png`));
    return img;
  };
  const alphaSum = (img, pred = () => true) => { let s = 0; for (let y = 0; y < img.h; y++) for (let x = 0; x < img.w; x++) if (pred(x, y)) s += img.data[(y * img.w + x) * 4 + 3]; return s; };
  const luma = (img, x, y) => { const i = (y * img.w + x) * 4; return 0.2126 * img.data[i] + 0.7152 * img.data[i + 1] + 0.0722 * img.data[i + 2]; };
  const same = (a, b) => Buffer.compare(Buffer.from(a.data), Buffer.from(b.data)) === 0;

  // test background: gradient + circles, generated in code
  const bgImage = await page.evaluate(() => {
    const c = document.createElement('canvas');
    c.width = 1600; c.height = 800;
    const g = c.getContext('2d');
    const grad = g.createLinearGradient(0, 0, 1600, 800);
    grad.addColorStop(0, '#0f6e86'); grad.addColorStop(0.5, '#7a3fa0'); grad.addColorStop(1, '#e0792e');
    g.fillStyle = grad; g.fillRect(0, 0, 1600, 800);
    g.fillStyle = 'rgba(255,255,255,0.85)';
    for (let i = 0; i < 40; i++) { g.beginPath(); g.arc(((i * 337) % 1600), ((i * 211) % 800), 14 + (i % 5) * 9, 0, 7); g.fill(); }
    g.strokeStyle = '#fff'; g.lineWidth = 6;
    for (let x = 0; x < 1600; x += 160) { g.beginPath(); g.moveTo(x, 0); g.lineTo(x, 800); g.stroke(); }
    return c.toDataURL('image/png');
  });

  const key = { id: 'key', type: 'spot', color: '#ffe8c8', intensity: 700, position: [-9, 8, 14], target: [0, 0, 0], angle: 32, penumbra: 0.7, castShadow: true };
  let off;
  let withBg;

  await step('background off is transparent and identical to a sequence that never had the fields', async () => {
    off = await shot('bg_off', { lights: [key] });
    assert.equal(off.data[3], 0, 'corner alpha');
    assert.ok(alphaSum(off) > 0);
    await setSeq({ lights: [key], environment: { background: { enabled: true, imageUrl: bgImage, imageName: 'test.png' } } });
    await page.evaluate(() => window.app.flush());
    await setSeq({ lights: [key], environment: { background: { enabled: false, imageUrl: bgImage } } });
    const again = await raw('bg_off_again', await capture());
    assert.ok(same(off, again), 'enabling and disabling the backdrop must leave no trace');
    // sequence JSON without any of the new fields (a v1 project)
    const legacy = await page.evaluate(() => {
      const s = JSON.parse(JSON.stringify(window.app.store.state));
      delete s.environment.background; delete s.environment.lightIntensity; delete s.environment.haze;
      return s;
    });
    await page.evaluate((s) => window.app.setSequence(s), legacy);
    const old = await raw('bg_off_legacy', await capture());
    assert.ok(same(off, old), 'a v1-style sequence must render identically');
  });

  await step('uploaded background is blurred behind the logo and does not touch reflections', async () => {
    withBg = await shot('bg_image', { lights: [key], environment: { background: { enabled: true, source: 'image', imageUrl: bgImage, imageName: 'test.png', blur: 0.55, brightness: 1.2, rotation: 0, span: 110 } } });
    assert.ok(withBg.data[3] === 255 && withBg.data[(W * H - 1) * 4 + 3] === 255, 'opaque where the backdrop covers');
    // inside the logo (alpha 255 in the no-backdrop frame, away from the silhouette) the two frames must be identical
    let checked = 0, maxDiff = 0;
    for (let y = 2; y < H - 2; y++) {
      for (let x = 2; x < W - 2; x++) {
        const i = (y * W + x) * 4;
        let solid = true;
        for (const [dx, dy] of [[-2, 0], [2, 0], [0, -2], [0, 2], [0, 0]]) if (off.data[((y + dy) * W + x + dx) * 4 + 3] < 255) { solid = false; break; }
        if (!solid) continue;
        checked++;
        for (let c = 0; c < 3; c++) maxDiff = Math.max(maxDiff, Math.abs(off.data[i + c] - withBg.data[i + c]));
      }
    }
    assert.ok(checked > 5000, `enough logo pixels checked (${checked})`);
    assert.ok(maxDiff <= 3, `reflections changed by the backdrop (max diff ${maxDiff})`);
    const envSame = await page.evaluate(() => {
      const e = window.engine;
      return e.scene.environment === e.envs.procedural('studio-softbox') && !e.background.material.envMap;
    });
    assert.ok(envSame, 'scene.environment is still the procedural studio map');
    // the backdrop really is blurred: horizontal gradient of the far-left strip stays small
    let grad = 0;
    for (let x = 2; x < 120; x++) grad = Math.max(grad, Math.abs(luma(withBg, x, 60) - luma(withBg, x - 1, 60)));
    assert.ok(grad < 12, `backdrop looks sharp (max step ${grad})`);
  });

  await step('environment as background', async () => {
    const img = await shot('bg_environment', { lights: [key], environment: { preset: 'warm-sunset-dome', background: { enabled: true, source: 'environment', blur: 0.5, brightness: 0.5 } } });
    assert.equal(img.data[3], 255);
    assert.equal(img.data[(W * H - 1) * 4 + 3], 255);
    assert.ok(!same(img, off));
    const none = await shot('bg_environment_off', { lights: [key], environment: { preset: 'warm-sunset-dome', background: { enabled: false } } }, { dark: false });
    assert.equal(none.data[3], 0);
  });

  await step('sky + ambient light only', async () => {
    const clay = { base: 'soft-clay', overrides: {} };
    const dark = { lights: [], environment: { intensity: 0, preset: 'dark-strips' }, materials: { default: { face: clay, bevel: clay, side: clay } }, post: { bloom: { enabled: false } } };
    const none = await shot('fill_none', dark);
    const filled = await shot('fill_sky_ambient', {
      ...dark,
      lights: [{ id: 'sky', type: 'sky', color: '#a8c4ff', groundColor: '#4a3828', intensity: 2.2 }, { id: 'amb', type: 'ambient', color: '#ffffff', intensity: 0.6 }],
    });
    const mean = (img) => { let s = 0, n = 0; for (let i = 0; i < img.data.length; i += 4) if (img.data[i + 3] > 250) { s += img.data[i] + img.data[i + 1] + img.data[i + 2]; n++; } return s / (3 * Math.max(n, 1)); };
    assert.ok(mean(filled) > mean(none) + 25, `sky + ambient should light the clay (${mean(none).toFixed(1)} -> ${mean(filled).toFixed(1)})`);
    assert.equal(filled.data[3], 0);
    // environment light alone (reflection strength 0)
    const envOnly = await shot('fill_env_light', { ...dark, environment: { intensity: 0, preset: 'studio-softbox', lightIntensity: 1.2 } });
    assert.ok(mean(envOnly) > mean(none) + 25, 'environment light should light the clay with reflections off');
  });

  await step('environment light rotates with the reflections (diffuse bright side = reflection bright side)', async () => {
    const sphere = (id, x) => ({ id, kind: 'sphere', parent: null, transform: { position: [x, 0, 0] }, params: { radius: 2 } });
    const mat = (base) => ({ face: { base, overrides: {} }, bevel: { base, overrides: {} }, side: { base, overrides: {} } });
    const scene = { primitives: [sphere('matte', -4.2), sphere('mirror', 4.2)] };
    const materials = { default: mat('soft-clay'), byPart: { matte: mat('soft-clay'), mirror: mat('chrome') } };
    const camera = { keyframes: [{ t: 0, position: [0, 0, 30], target: [0, 0, 0], fov: 30, roll: 0, interp: 'linear', ease: 'linear' }] };
    const base = { lights: [], scene, materials, camera, post: { bloom: { enabled: false } } };
    // x offset (px) of the brightest part of a sphere: centroid of its brightest fraction of pixels
    const R = Math.round(2 * (H / 2) / (30 * Math.tan(15 * Math.PI / 180)));
    const brightSide = (img, cx, frac) => {
      const px = [];
      for (let y = H / 2 - R; y < H / 2 + R; y++) for (let x = cx - R; x < cx + R; x++) {
        if (Math.hypot(x - cx, y - H / 2) > R * 0.92 || img.data[(Math.round(y) * img.w + x) * 4 + 3] < 250) continue;
        px.push([x - cx, luma(img, x, Math.round(y))]);
      }
      px.sort((p, q) => q[1] - p[1]);
      const top = px.slice(0, Math.ceil(px.length * frac));
      return top.reduce((t, v) => t + v[0], 0) / top.length;
    };
    const cxOf = (x) => Math.round(W / 2 + x * (H / 2) / (30 * Math.tan(15 * Math.PI / 180)));
    const results = [];
    for (const rot of [0, 90, 180, 270]) {
      const env = { kind: 'procedural', preset: 'studio-softbox', rotation: rot };
      const diffuse = await shot(`envrot_diffuse_${rot}`, { ...base, environment: { ...env, intensity: 0, lightIntensity: 2.2 } }, { dark: false });
      const mirror = await shot(`envrot_mirror_${rot}`, { ...base, environment: { ...env, intensity: 1, lightIntensity: 0 } }, { dark: false });
      results.push({ rot, diffuse: Math.round(brightSide(diffuse, cxOf(-4.2), 0.25)), mirror: Math.round(brightSide(mirror, cxOf(4.2), 0.02)) });
    }
    console.log('     ', JSON.stringify(results));
    const usable = results.filter((r) => Math.abs(r.mirror) > 8 && Math.abs(r.diffuse) > 8);
    assert.ok(usable.length >= 2, `need rotations where both balls have a clear bright side: ${JSON.stringify(results)}`);
    for (const r of usable) assert.equal(Math.sign(r.diffuse), Math.sign(r.mirror), `rotation ${r.rot}: diffuse bright side ${r.diffuse}px vs reflection ${r.mirror}px`);
  });

  await step('gobo (blinds) projects stripes on the logo', async () => {
    const clay = { base: 'soft-clay', overrides: {} };
    const mat = { materials: { default: { face: clay, bevel: clay, side: clay } }, environment: { intensity: 0.05 }, post: { bloom: { enabled: false } } };
    const spot = { id: 'g', type: 'spot', color: '#ffffff', intensity: 2600, position: [0, 3, 22], target: [0, 0, 0], angle: 22, penumbra: 0.4, castShadow: false };
    const plain = await shot('gobo_off', { ...mat, lights: [spot] });
    const gobo = await shot('gobo_blinds', { ...mat, lights: [{ ...spot, gobo: { enabled: true, pattern: 'blinds', scale: 1, rotation: 0, softness: 0.1 } }] });
    // row profile through the logo: striping raises the row-to-row variation
    const rowVar = (img) => {
      const rows = [];
      for (let y = 150; y < 400; y++) { let s = 0, n = 0; for (let x = 250; x < 710; x++) { const i = (y * W + x) * 4; if (img.data[i + 3] > 250) { s += luma(img, x, y); n++; } } if (n > 20) rows.push(s / n); }
      let d = 0; for (let i = 1; i < rows.length; i++) d += Math.abs(rows[i] - rows[i - 1]);
      return d / rows.length;
    };
    const a = rowVar(plain), b = rowVar(gobo);
    assert.ok(b > a * 2 + 1, `blinds should add row-to-row contrast (${a.toFixed(2)} vs ${b.toFixed(2)})`);
    for (const p of ['panes', 'foliage', 'breakup', 'radial', 'grid']) {
      const img = await shot(`gobo_${p}`, { ...mat, lights: [{ ...spot, gobo: { enabled: true, pattern: p, scale: 1, rotation: 15, softness: 0.1 } }] }, { dark: false });
      assert.ok(!same(img, plain), `${p} must change the lighting`);
    }
    const r0 = await shot('gobo_blinds_t0', { ...mat, lights: [{ ...spot, gobo: { enabled: true, pattern: 'blinds', rotation: 0 }, tracks: { goboRotation: [{ t: 0, v: 0 }, { t: 6, v: 40 }] } }] }, { t: 0.5, dark: false });
    const r1 = await shot('gobo_blinds_t5', { ...mat, lights: [{ ...spot, gobo: { enabled: true, pattern: 'blinds', rotation: 0 }, tracks: { goboRotation: [{ t: 0, v: 0 }, { t: 6, v: 40 }] } }] }, { t: 5.5, dark: false });
    assert.ok(!same(r0, r1), 'keyed gobo rotation must change the pattern over time');
  });

  const beamSpot = { id: 'beam', type: 'spot', color: '#ffe2b0', intensity: 1200, position: [-10, 11, 5], target: [0, 0, 0], angle: 22, penumbra: 0.4, castShadow: true };
  const volCam = { camera: { keyframes: [{ t: 0, position: [13, 3, 19], target: [0, 0, 0], fov: 32, roll: 0, interp: 'linear', ease: 'linear' }] } };
  let volImg;
  let volOcc;

  await step('volumetric spot: beam alpha outside the logo, logo shadow shaft', async () => {
    const plain = await shot('vol_off', { ...volCam, lights: [beamSpot] }, { dark: false });
    volImg = await shot('vol_haze_dust', { ...volCam, environment: { haze: 0.1 }, lights: [{ ...beamSpot, volumetric: { enabled: true, density: 0.5, dust: 0.6, dustSize: 1.4 } }] }, { samples: 16 });
    const logoMask = (x, y) => plain.data[(y * W + x) * 4 + 3] > 8;
    const beamArea = alphaSum(volImg, (x, y) => !logoMask(x, y));
    const plainArea = alphaSum(plain, (x, y) => !logoMask(x, y));
    assert.ok(beamArea > plainArea + 200000, `beam must add alpha outside the logo (${plainArea} -> ${beamArea})`);
    // pixel known to be inside the beam cone, away from the logo
    const i = (80 * W + 220) * 4;
    assert.ok(volImg.data[i + 3] > 20, `alpha inside the beam: ${volImg.data[i + 3]}`);
    volOcc = await shot('vol_no_occlusion', { ...volCam, environment: { haze: 0.1 }, lights: [{ ...beamSpot, volumetric: { enabled: true, density: 0.5, dust: 0.6, dustSize: 1.4, occlude: false } }] }, { samples: 16, dark: false });
    // the shadow shaft behind the logo: lower right region is darker with occlusion on
    const region = (x, y) => x > 520 && y > 300 && !logoMask(x, y);
    assert.ok(alphaSum(volOcc, region) > alphaSum(volImg, region) * 1.08, 'logo must block part of the beam');
  });

  await step('beams are blocked in proportion to letter opacity: fading-in letters and glass do not cut the beam like opaque ones', async () => {
    const vol = { ...beamSpot, volumetric: { enabled: true, density: 0.5, dust: 0.6, dustSize: 1.4 } };
    const mask = await shot('vol_fade_mask', { ...volCam, lights: [beamSpot] }, { dark: false });
    const logoMask = (x, y) => mask.data[(y * W + x) * 4 + 3] > 8;
    const region = (x, y) => x > 520 && y > 300 && !logoMask(x, y);
    const fade = { animation: { style: 'slow-reveal', start: 0, duration: 6, stagger: 0, params: { fade: 1, drift: 0, startScale: 1 } } };
    const opaque = alphaSum(volImg, region), free = alphaSum(volOcc, region);
    const partial = await shot('vol_fading_letters', { ...volCam, ...fade, environment: { haze: 0.1 }, lights: [vol] }, { samples: 16, dark: false, t: 2.2 });
    const faded = alphaSum(partial, (x, y) => region(x, y));
    assert.ok(faded > opaque * 1.03, `a 30% opaque logo must cast a much weaker shaft than an opaque one (${opaque} opaque, ${faded} fading, ${free} unoccluded)`);
    const glassM = { base: 'clear-glass', overrides: {} };
    const glass = await shot('vol_glass_letters', { ...volCam, environment: { haze: 0.1 }, materials: { default: { face: glassM, bevel: glassM, side: glassM } }, lights: [vol] }, { samples: 16, dark: false });
    assert.ok(alphaSum(glass, region) > opaque * 1.03, `glass lets most of the beam through (${alphaSum(glass, region)} vs opaque ${opaque})`);
    // leave the engine in the state the next step expects (the unoccluded beam render)
    await setSeq({ ...volCam, environment: { haze: 0.1 }, lights: [{ ...beamSpot, volumetric: { enabled: true, density: 0.5, dust: 0.6, dustSize: 1.4, occlude: false } }] });
  });

  await step('primitives without a logo get their materials (not the default white)', async () => {
    const fresh = await page.evaluateHandle(async () => {
      const { Engine } = await import('/src/engine.js');
      const canvas = document.createElement('canvas');
      canvas.width = 320; canvas.height = 180;
      const e = new Engine(canvas, { pixelRatio: 1 });
      e.setMode('sequence');
      await e.setSequence({
        environment: { kind: 'procedural', preset: 'studio-softbox', intensity: 1 },
        scene: { primitives: [{ id: 'ball', kind: 'sphere', parent: null, transform: { position: [0, 0, 0] }, params: { radius: 2 } }] },
        materials: { default: { face: 'polished-gold' }, byPart: { ball: { face: { base: 'brushed-steel' } } } },
        camera: { keyframes: [{ t: 0, position: [0, 0, 14], target: [0, 0, 0], fov: 30, roll: 0, interp: 'linear', ease: 'linear' }] },
      });
      return e;
    });
    const info = await page.evaluate((e) => {
      const p = e.prims[0];
      const m = Array.isArray(p.mesh.material) ? p.mesh.material[0] : p.mesh.material;
      const out = { hasMats: Boolean(p.mats), metalness: m.metalness, color: '#' + m.color.getHexString(), type: m.type };
      e.dispose();
      return out;
    }, fresh);
    assert.equal(info.hasMats, true, 'prim materials are built without any logo loaded');
    assert.ok(info.metalness > 0.5, `brushed steel is metallic (${info.metalness})`);
  });

  await step('dispose frees every GPU resource; gobo / backdrop caches are keyed by short hashes and refuse remote URLs', async () => {
    const r = await page.evaluate(async (bg) => {
      const { Engine } = await import('/src/engine.js');
      const canvas = document.createElement('canvas');
      canvas.width = 320; canvas.height = 180;
      const e = new Engine(canvas, { pixelRatio: 1 });
      e.setMode('sequence');
      const big = bg + '#' + 'x'.repeat(2 * 1024 * 1024);
      const seq = (url) => ({
        environment: { kind: 'procedural', preset: 'studio-softbox', intensity: 1, haze: 0.1, background: { enabled: true, source: 'image', imageUrl: url, blur: 0.3 } },
        scene: { primitives: [{ id: 'ball', kind: 'sphere', parent: null, transform: { position: [0, 0, 0] }, params: { radius: 2 } }] },
        lights: [{ id: 'k', type: 'spot', color: '#ffffff', intensity: 900, position: [-6, 8, 8], target: [0, 0, 0], angle: 30, penumbra: 0.4, castShadow: true, gobo: { enabled: true, pattern: 'image', imageUrl: url }, volumetric: { enabled: true, density: 0.5, dust: 0.3 } }],
        camera: { keyframes: [{ t: 0, position: [0, 0, 14], target: [0, 0, 0], fov: 30, roll: 0, interp: 'linear', ease: 'linear' }] },
      });
      const t0 = performance.now();
      await e.setSequence(seq(big));
      for (let i = 0; i < 20; i++) await e.setSequence(seq(big));
      const setMs = performance.now() - t0;
      e.renderAt(0.5);
      e.renderFrameRGBA(0.5, { width: 160, height: 90, samples: 2 });
      e.renderFrameRGBA(0.5, { width: 200, height: 112, samples: 2 });
      e.renderAt(0.5);
      const rtBefore = e.volumetrics.eyeTargets.size;
      for (let i = 0; i < 4; i++) { e.renderFrameRGBA(0.5, { width: 160, height: 90, samples: 1 }); e.renderAt(0.5); }
      const sameTargets = e.volumetrics.eyeTargets.size === rtBefore;
      const keys = [...e.background.images.keys(), ...e.lights.gobos.images.keys()];
      const remote = new Engine(document.createElement('canvas'), { pixelRatio: 1 });
      const calls = [];
      const origFetch = window.fetch;
      window.fetch = (...a) => { calls.push(String(a[0])); return origFetch(...a); };
      await remote.setSequence({ environment: { background: { enabled: true, source: 'image', imageUrl: 'http://127.0.0.1:1/never.png' } }, lights: [{ id: 'k', type: 'spot', gobo: { enabled: true, pattern: 'image', imageUrl: 'https://example.invalid/g.png' } }] });
      remote.renderAt(0);
      window.fetch = origFetch;
      const remoteImages = remote.background.images.size + remote.lights.gobos.images.size;
      const resources = performance.getEntriesByType('resource').map((x) => x.name).filter((n) => /never\.png|example\.invalid/.test(n));
      remote.dispose();
      e.dispose();
      const mem = e.renderer.info.memory;
      return { keys: keys.map((k) => k.length), sameTargets, setMs: Math.round(setMs), textures: mem.textures, geometries: mem.geometries, remoteImages, resources, calls };
    }, bgImage);
    assert.ok(r.keys.length >= 2 && r.keys.every((n) => n < 120), `cache keys are short (${r.keys.join(',')})`);
    assert.ok(r.sameTargets, 'alternating preview and export sizes keeps per-size depth targets instead of reallocating');
    assert.equal(r.textures, 0, 'no textures left after dispose');
    assert.equal(r.geometries, 0, 'no geometries left after dispose');
    assert.equal(r.remoteImages, 0, 'remote URLs are never loaded as images');
    assert.deepEqual(r.resources, [], 'no network request for a remote backdrop / gobo URL');
    assert.ok(r.setMs < 4000, `21 setSequence calls with a 2 MB data URL (${r.setMs} ms)`);
  });

  await step('normalizeSequence copies structurally: same result as the JSON round trip, multi-MB data URLs are not re-serialised', async () => {
    const r = await page.evaluate(async (bg) => {
      const { clonePlain } = await import('/src/util.js');
      const { normalizeSequence, createDefaultSequence } = await import('/src/schema.js');
      const state = JSON.parse(JSON.stringify(window.app.store.state));
      const viaJson = JSON.stringify(JSON.parse(JSON.stringify({ ...state, nothing: undefined, nan: NaN, list: [undefined, 1, Infinity] })));
      const viaClone = JSON.stringify(clonePlain({ ...state, nothing: undefined, nan: NaN, list: [undefined, 1, Infinity] }));
      const big = bg + '#' + 'x'.repeat(8 * 1024 * 1024);
      const seq = createDefaultSequence();
      seq.environment.background = { enabled: true, source: 'image', imageUrl: big, blur: 0.3 };
      const t0 = performance.now();
      let out;
      for (let i = 0; i < 20; i++) out = normalizeSequence(seq);
      return { same: viaJson === viaClone, ms: performance.now() - t0, shared: out.environment.background.imageUrl === big };
    }, bgImage);
    assert.ok(r.same, 'clonePlain matches the JSON round trip');
    assert.ok(r.shared, 'the data URL string is carried over, not copied');
    assert.ok(r.ms < 400, `20 normalizations of a sequence holding an 8 MB data URL took ${Math.round(r.ms)} ms`);
  });

  await step('volumetric export alpha: no dark fringe, soft cone edge, no banding', async () => {
    const dark = { r: 0, g: 0, b: 0, alpha: 1, tag: 'black' };
    const gray = { r: 128, g: 128, b: 128, alpha: 1, tag: 'gray' };
    const dataUrl = await capture(T, { samples: 16 });
    const img = await raw('vol_export', dataUrl, dark);
    await raw('vol_export_gray', dataUrl, gray);
    const logo = await raw('vol_logo_mask', await (async () => { await setSeq({ ...volCam, lights: [beamSpot] }); return capture(T, { samples: 4 }); })());
    await setSeq({ ...volCam, environment: { haze: 0.1 }, lights: [{ ...beamSpot, volumetric: { enabled: true, density: 0.5, dust: 0.6, dustSize: 1.4 } }] });
    const isLogo = (x, y) => { for (let dy = -3; dy <= 3; dy++) for (let dx = -3; dx <= 3; dx++) { const xx = x + dx, yy = y + dy; if (xx >= 0 && yy >= 0 && xx < W && yy < H && logo.data[(yy * W + xx) * 4 + 3] > 8) return true; } return false; };
    // straight colour of beam pixels must stay bright (a dark fringe would show as dim straight colour at partial alpha)
    let worst = 255, n = 0;
    for (let y = 0; y < H; y += 2) for (let x = 0; x < W; x += 2) {
      const i = (y * W + x) * 4, a = img.data[i + 3];
      if (a < 14 || a > 200 || isLogo(x, y)) continue;
      n++;
      worst = Math.min(worst, Math.max(img.data[i], img.data[i + 1], img.data[i + 2]));
    }
    assert.ok(n > 500, `beam pixels with partial alpha (${n})`);
    assert.ok(worst > 150, `dark fringe: straight colour as low as ${worst} at partial alpha`);
    // soft cone edge: neighbouring pixels never jump (3x3 minimum removes the 1-3 px dust specks)
    const sm = new Uint8Array(W * H);
    for (let y = 1; y < H - 1; y++) for (let x = 1; x < W - 1; x++) { let m = 255; for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) m = Math.min(m, img.data[((y + dy) * W + x + dx) * 4 + 3]); sm[y * W + x] = m; }
    let maxStep = 0;
    for (let y = 20; y < H - 20; y += 3) for (let x = 3; x < W - 2; x++) {
      if (isLogo(x, y) || isLogo(x - 1, y)) continue;
      maxStep = Math.max(maxStep, Math.abs(sm[y * W + x] - sm[y * W + x - 1]));
    }
    assert.ok(maxStep <= 10, `hard edge in beam alpha (max step ${maxStep})`);
    // banding: a long smooth gradient row must not consist of long flat runs followed by jumps
    const y = 60;
    const runs = [];
    let run = 1;
    for (let x = 1; x < W; x++) {
      const a = img.data[(y * W + x) * 4 + 3], b = img.data[(y * W + x - 1) * 4 + 3];
      if (a === b) run++; else { if (b > 4 && b < 240) runs.push(run); run = 1; }
    }
    assert.ok(runs.length > 20 && Math.max(...runs) < 20, `banding: flat run of ${Math.max(...runs)} px in the beam gradient`);
  });

  await step('new light rigs render beams and gobo shafts', async () => {
    const rigs = await page.evaluate(async () => (await import('/src/ui/light-rigs.js')).LIGHT_RIGS.filter((r) => ['hazy-spot', 'blinds-gobo'].includes(r.id)).map((r) => ({ id: r.id, lights: r.lights })));
    assert.equal(rigs.length, 2);
    for (const rig of rigs) {
      const img = await shot(`rig_${rig.id}`, { ...volCam, lights: rig.lights }, { samples: 16 });
      assert.ok(alphaSum(img) > 400000, `${rig.id}: beam should add alpha`);
    }
  });

  await step('determinism and no flicker', async () => {
    await setSeq({ ...volCam, environment: { haze: 0.1 }, lights: [{ ...beamSpot, volumetric: { enabled: true, density: 0.5, dust: 0.6, dustSize: 1.4 } }] });
    const a = await raw('det_a', await capture(T, { samples: 8, frame: 96 }));
    const b = await raw('det_b', await capture(T, { samples: 8, frame: 96 }));
    assert.ok(same(a, b), 'same t must render identical pixels');
    const f0 = await raw('flicker_f0', await capture(T, { samples: 8 }));
    const f1 = await raw('flicker_f1', await capture(T + 1 / 24, { samples: 8 }));
    let sum = 0, n = 0;
    for (let i = 0; i < f0.data.length; i += 4) { sum += Math.abs(f0.data[i + 3] - f1.data[i + 3]); n++; }
    const mean0 = alphaSum(f0) / n, mean1 = alphaSum(f1) / n;
    assert.ok(Math.abs(mean0 - mean1) / mean0 < 0.03, `overall beam alpha jumps between frames (${mean0.toFixed(2)} vs ${mean1.toFixed(2)})`);
    assert.ok(sum / n < 4, `frame-to-frame alpha difference too large (${(sum / n).toFixed(2)})`);
  });

  await step('save / load round trip keeps backdrop, gobo image, volumetrics, sky and ambient', async () => {
    const goboPng = await page.evaluate(() => {
      const c = document.createElement('canvas'); c.width = c.height = 64;
      const g = c.getContext('2d'); g.fillStyle = '#000'; g.fillRect(0, 0, 64, 64); g.fillStyle = '#fff';
      for (let i = 0; i < 64; i += 16) g.fillRect(i, 0, 8, 64);
      return c.toDataURL('image/png');
    });
    await setSeq({
      ...volCam,
      environment: { haze: 0.2, lightIntensity: 0.4, background: { enabled: true, source: 'image', imageUrl: bgImage, imageName: 'test.png', blur: 0.4, span: 120 } },
      lights: [
        { ...beamSpot, gobo: { enabled: true, pattern: 'image', imageUrl: goboPng, imageName: 'stripes.png', scale: 1.3 }, volumetric: { enabled: true, dust: 0.3 }, tracks: { goboRotation: [{ t: 0, v: 0 }, { t: 6, v: 30 }] } },
        { id: 'sky', type: 'sky', color: '#aabbff', groundColor: '#332211', intensity: 0.8 },
        { id: 'amb', type: 'ambient', color: '#ffffff', intensity: 0.2 },
      ],
    });
    const before = await raw('roundtrip_before', await capture(T, { samples: 4 }), null);
    const json = await page.evaluate(async () => {
      await window.app.flush();
      const data = JSON.parse(JSON.stringify(window.app.ctx.project.serialize()));
      return data;
    });
    assert.ok(json.sequence.environment.background.imageUrl.startsWith('data:image/png'), 'backdrop embedded as data URL');
    assert.ok(json.sequence.lights[0].gobo.imageUrl.startsWith('data:image/png'), 'gobo image embedded as data URL');
    await setSeq({ lights: [] });
    await page.evaluate((d) => window.app.ctx.openProject(JSON.parse(JSON.stringify(d))), json);
    const seq = await page.evaluate(() => JSON.parse(JSON.stringify(window.engine.getSequence())));
    assert.equal(seq.environment.background.imageUrl, bgImage);
    assert.equal(seq.environment.background.enabled, true);
    assert.equal(seq.lights[0].volumetric.enabled, true);
    assert.equal(seq.lights[0].gobo.imageUrl, json.sequence.lights[0].gobo.imageUrl);
    assert.deepEqual(seq.lights.map((l) => l.type), ['spot', 'sky', 'ambient']);
    assert.equal(seq.lights[1].groundColor, '#332211');
    assert.equal(seq.environment.lightIntensity, 0.4);
    const after = await raw('roundtrip_after', await capture(T, { samples: 4 }), null);
    assert.ok(same(before, after), 'rendering after load must match rendering before save');
  });

  await step('UI: new light types, gobo / volumetric sections, backdrop controls', async () => {
    await page.evaluate(() => window.app.setMode('sequence'));
    await page.click('#tab-environment');
    await page.waitForSelector('#toggle-bg', { visible: true });
    await page.evaluate(() => document.querySelector('#toggle-bg').click());
    await sleep(150);
    assert.equal(await page.evaluate(() => window.app.store.state.environment.background.enabled), false);
    await page.evaluate(() => document.querySelector('#toggle-bg').click());
    await sleep(150);
    assert.equal(await page.evaluate(() => window.app.store.state.environment.background.enabled), true);
    await page.screenshot({ path: path.join(outDir, 'ui_environment.png') });
    await page.click('#tab-lights');
    await page.waitForSelector('#light-type', { visible: true });
    const options = await page.$$eval('#light-type option', (o) => o.map((x) => x.value));
    assert.ok(options.includes('sky') && options.includes('ambient'), options.join());
    await page.evaluate(() => window.app.setMode('sequence'));
    for (const t of ['sky', 'ambient', 'spot']) {
      await page.select('#light-type', t);
      await page.click('#light-add');
      await sleep(120);
    }
    const added = await page.evaluate(() => window.app.store.state.lights.map((l) => l.type));
    assert.ok(added.slice(-3).join() === 'sky,ambient,spot', added.join());
    await page.waitForSelector('#toggle-gobo', { visible: true });
    await page.evaluate(() => document.querySelector('#toggle-gobo').click());
    await page.evaluate(() => document.querySelector('#toggle-volumetric').click());
    await sleep(200);
    const spot = await page.evaluate(() => window.app.store.state.lights.at(-1));
    assert.equal(spot.gobo.enabled, true);
    assert.equal(spot.volumetric.enabled, true);
    await page.screenshot({ path: path.join(outDir, 'ui_lights.png') });
  });

  assert.deepEqual(errors.filter((e) => !/favicon|Failed to load resource/.test(e)), [], 'no console errors');
} finally {
  await browser.close();
  server.close();
}
if (failed) {
  console.log(`${failed} step(s) failed`);
  process.exit(1);
}
console.log('v2-lighting: all steps passed');
process.exit(0);
