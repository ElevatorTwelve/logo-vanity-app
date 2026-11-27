import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import puppeteer from 'puppeteer-core';
import sharp from 'sharp';
import { normalizeSequence } from '../public/src/schema.js';
import { start } from '../server.js';

/*
 * Round 4, area light: rectangle and disc shapes, rotation mode, outline and edit handles in the viewport, keys, export purity.
 * Pictures: tests/out/r4-area-light/.  PORT=4401 node tests/r4-area-light.test.mjs
 */

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const outDir = path.join(root, 'tests', 'out', 'r4-area-light');
fs.mkdirSync(outDir, { recursive: true });
const CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const PORT = Number(process.env.PORT || 4401);
const SVG = fs.readFileSync(path.join(root, 'fixtures', 'nova.svg'), 'utf8');

const server = await start(PORT);
const browser = await puppeteer.launch({
  executablePath: CHROME,
  headless: 'new',
  ignoreDefaultArgs: ['--hide-scrollbars'],
  args: ['--use-angle=metal', '--enable-gpu', '--ignore-gpu-blocklist', '--no-first-run', '--disable-features=OverlayScrollbar', '--window-size=1600,1000'],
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
const near = (a, b, eps = 1e-3, msg = '') => assert.ok(Math.abs(a - b) <= eps, `${msg} ${a} != ${b} (eps ${eps})`);
const nearAll = (a, b, eps, msg) => a.forEach((v, i) => near(v, b[i], eps, `${msg}[${i}]`));

try {
  const page = await browser.newPage();
  await page.setViewport({ width: 1600, height: 1000 });
  page.on('console', (m) => { if (['error', 'warning'].includes(m.type())) errors.push(`${m.type()}: ${m.text()}`); });
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
  await page.goto(`http://127.0.0.1:${PORT}`, { waitUntil: 'load' });
  await page.waitForFunction('window.app && window.app.presets.length > 0');

  const run = (fn, ...args) => page.evaluate(fn, ...args);
  const seq = () => run(() => JSON.parse(JSON.stringify(window.app.store.state)));
  const light = async (id) => (await seq()).lights.find((l) => l.id === id);
  const flush = () => run(() => window.app.flush());
  const edit = (body, arg) => run((b, a) => { window.app.ctx.edit((s) => new Function('s', 'a', b)(s, a)); }, body, arg ?? null);
  const undo = () => run(() => window.app.store.undo());
  /** A row of the open "Light: <id>" section of the Lights panel, by its label. */
  const lightRow = async (label) => (await page.evaluateHandle((lbl) => {
    const sec = [...document.querySelectorAll('.sect')].find((x) => x.querySelector('.sect-head span')?.textContent.startsWith('Light: '));
    return sec ? [...sec.querySelectorAll('.row')].find((r) => r.querySelector('.lbl')?.textContent === lbl) || null : null;
  }, label)).asElement();
  const rowLabels = () => run(() => {
    const sec = [...document.querySelectorAll('.sect')].find((x) => x.querySelector('.sect-head span')?.textContent.startsWith('Light: '));
    return sec ? [...sec.querySelectorAll('.row .lbl')].map((x) => x.textContent) : [];
  });
  const countHandles = () => run(() => window.engine.overlay.children[0].children.filter((c) => c.isMesh && c.userData.areaHandle).length);
  const shot = (name, clip) => page.screenshot({ path: path.join(outDir, `${name}.png`), clip });

  /** Render a frame of the current sequence: straight RGBA, no antialiasing, no motion blur. */
  const render = async (t = 0.5, w = 480, h = 270) => {
    const b64 = await run((tt, ww, hh) => {
      const f = window.engine.renderFrameRGBA(tt, { width: ww, height: hh, samples: 1, shutter: 0 });
      let bin = '';
      for (let i = 0; i < f.data.length; i += 0x8000) bin += String.fromCharCode.apply(null, f.data.subarray(i, i + 0x8000));
      return btoa(bin);
    }, t, w, h);
    return { w, h, data: Buffer.from(b64, 'base64') };
  };
  const setSeq = (s) => run((x) => window.app.setSequence(x), s);
  const same = (a, b) => Buffer.compare(a.data, b.data) === 0;
  const meanDiff = (a, b) => { let s = 0; for (let i = 0; i < a.data.length; i++) s += Math.abs(a.data[i] - b.data[i]); return s / a.data.length; };
  const lumaAt = (img, x, y) => { const i = (y * img.w + x) * 4; return 0.2126 * img.data[i] + 0.7152 * img.data[i + 1] + 0.0722 * img.data[i + 2]; };
  const savePng = (name, img) => sharp(img.data, { raw: { width: img.w, height: img.h, channels: 4 } }).flatten({ background: '#101014' }).png().toFile(path.join(outDir, `${name}.png`));

  await page.evaluate(async (svg) => { window.app.loadSvgText(svg); }, SVG);
  await sleep(600);

  // ---------------------------------------------------------------- scenes
  /** A flat floor far from the logo, a camera that only sees the floor, one glossy or matte material. */
  const floorScene = (lights, { rough = 0.12, base = 'candy-plastic', color = '#303036', cam, extra = {} } = {}) => ({
    meta: { width: 480, height: 270, duration: 4, fps: 24 },
    animation: { style: 'none' },
    camera: { keyframes: [{ t: 0, position: cam?.position || [40, 13, 2], target: cam?.target || [40, -2.4, 0], fov: cam?.fov || 40 }] },
    materials: { default: { face: { base: 'chrome' }, bevel: { base: 'chrome' }, side: { base: 'chrome' } }, byPart: { floor: { face: { base, overrides: { color, roughness: rough } } } } },
    scene: { primitives: [{ id: 'floor', kind: 'cube', params: { width: 120, height: 0.4, depth: 80 }, transform: { position: [40, -2.6, 0], rotation: [0, 0, 0], scale: [1, 1, 1] } }] },
    environment: { kind: 'procedural', preset: 'dark-strips', intensity: 0, lightIntensity: 0 },
    post: { bloom: { enabled: false } },
    lights,
    ...extra,
  });
  /** An area light over the floor, shining straight down. */
  const down = (shape, size, extra = {}) => ({ id: 'a', type: 'area', color: '#ffffff', intensity: 40, position: [40, 6, 0], size, shape, aim: 'rotation', rotation: [-90, 0, 0], ...extra });
  const DISC_D = Math.sqrt((4 * 16) / Math.PI); // a disc of the same area as a 4 x 4 square

  // ---------------------------------------------------------------- 1. old projects
  await step('1: an old area light (no shape, aim or rotation) renders exactly like the same light with shape rect and aim target', async () => {
    const withArea = [];
    for (const id of await run(() => window.app.presets)) {
      await run((p) => window.app.applyPreset(p), id);
      await flush();
      const s = await seq();
      if (s.lights.some((l) => l.type === 'area')) withArea.push(id);
      if (withArea.length >= 3) break;
    }
    assert.ok(withArea.length >= 2, `built-in presets use area lights (${withArea.join()})`);
    for (const id of withArea) {
      await run((p) => window.app.applyPreset(p), id);
      await flush();
      const old = await render(2.5, 320, 180);
      for (const l of (await seq()).lights) assert.ok(l.shape === undefined && l.aim === undefined, `${id}: the preset light ${l.id} carries no new fields`);
      await edit("for (const l of s.lights) if (l.type === 'area') { l.shape = 'rect'; l.aim = 'target'; l.visibleInRender = false; }");
      await flush();
      assert.ok(same(old, await render(2.5, 320, 180)), `${id}: explicit rect + target equals the old light`);
    }
  });

  // ---------------------------------------------------------------- 2. disc diffuse energy
  await step('2: a disc and a square of equal area light a matte floor about equally (within 10%)', async () => {
    const rect = await (async () => { await setSeq(floorScene([down('rect', [4, 4], { intensity: 5 })], { base: 'soft-clay', color: '#c8c8cc', rough: 0.9 })); return render(); })();
    const disc = await (async () => { await setSeq(floorScene([down('disc', [DISC_D, DISC_D], { intensity: 5 })], { base: 'soft-clay', color: '#c8c8cc', rough: 0.9 })); return render(); })();
    const mean = (img) => { let s = 0, n = 0; for (let y = 100; y < 170; y++) for (let x = 180; x < 300; x++) { s += lumaAt(img, x, y); n++; } return s / n; };
    const a = mean(rect), b = mean(disc);
    assert.ok(a > 20 && a < 200, `the floor is lit, not saturated (${a.toFixed(1)})`);
    assert.ok(Math.abs(a - b) / a < 0.1, `rect ${a.toFixed(1)} vs disc ${b.toFixed(1)}`);
    // the same disc, twice as wide, lights the floor more; a disc of zero strength lights nothing (the shader really reads the disc)
    await setSeq(floorScene([down('disc', [DISC_D * 1.5, DISC_D * 1.5], { intensity: 5 })], { base: 'soft-clay', color: '#c8c8cc', rough: 0.9 }));
    const big = mean(await render());
    assert.ok(big > b * 1.2, `a bigger disc is brighter (${b.toFixed(1)} -> ${big.toFixed(1)})`);
    await setSeq(floorScene([down('disc', [DISC_D, DISC_D], { intensity: 0 })], { base: 'soft-clay', color: '#c8c8cc', rough: 0.9 }));
    assert.ok(mean(await render()) < 2, 'intensity 0 gives a dark floor');
  });

  // ---------------------------------------------------------------- 3. disc highlight is round
  await step('3: the highlight of a disc on a glossy floor is round, that of a rectangle is square', async () => {
    const stats = (img) => {
      let x0 = 1e9, y0 = 1e9, x1 = -1, y1 = -1, n = 0;
      for (let y = 0; y < img.h; y++) for (let x = 0; x < img.w; x++) if (lumaAt(img, x, y) > 215) { x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y); n++; }
      const w = x1 - x0 + 1, h = y1 - y0 + 1;
      return { w, h, fill: n / (w * h), aspect: w / h };
    };
    const opts = { base: 'candy-plastic', color: '#101014', rough: 0.08, cam: { position: [40, 13, 2], target: [40, -2.4, 0], fov: 40 } };
    await setSeq(floorScene([down('rect', [4, 4], { intensity: 60 })], opts));
    const r = await render(0.5, 640, 360);
    await setSeq(floorScene([down('disc', [DISC_D, DISC_D], { intensity: 60 })], opts));
    const d = await render(0.5, 640, 360);
    await savePng('highlight_rect', r);
    await savePng('highlight_disc', d);
    const sr = stats(r), sd = stats(d);
    assert.ok(sr.w > 30 && sd.w > 30, `highlights are visible (${sr.w}, ${sd.w} px)`);
    assert.ok(sr.fill > 0.9, `rectangle highlight fills its box (${sr.fill.toFixed(3)})`);
    assert.ok(sd.fill > 0.7 && sd.fill < 0.86, `disc highlight fills about pi/4 of its box (${sd.fill.toFixed(3)})`);
    assert.ok(Math.abs(sd.aspect - 1) < 0.1, `a circle disc is as wide as high (${sd.w} x ${sd.h})`);
    // an ellipse stays an ellipse
    await setSeq(floorScene([down('disc', [DISC_D * 1.6, DISC_D * 0.7], { intensity: 60 })], opts));
    const e = stats(await render(0.5, 640, 360));
    assert.ok(e.aspect > 1.8 || e.aspect < 0.55, `an ellipse disc is oblong (${e.w} x ${e.h})`);
    assert.ok(e.fill > 0.7 && e.fill < 0.86, `and still round-edged (${e.fill.toFixed(3)})`);
  });

  // ---------------------------------------------------------------- 4. materials: metals, glass, clearcoat
  await step('4: the disc lights metals, glass and clear-coated materials too (project materials)', async () => {
    for (const [base, color, rough] of [['chrome', '#c0c0c8', 0.15], ['clear-glass', '#ffffff', 0.05], ['ceramic', '#e9e5dc', 0.2], ['polished-gold', '#ffc766', 0.2]]) {
      await setSeq(floorScene([down('disc', [DISC_D, DISC_D])], { base, color, rough }));
      const lit = await render();
      await setSeq(floorScene([down('disc', [DISC_D, DISC_D], { enabled: false })], { base, color, rough }));
      const dark = await render();
      assert.ok(meanDiff(lit, dark) > 1.5, `${base}: the disc changes the frame (${meanDiff(lit, dark).toFixed(2)})`);
    }
  });

  // ---------------------------------------------------------------- 5. rotation <-> target
  await step('5: switching Aim between rotation and target keeps the rendered frame', async () => {
    const lights = [{ id: 'a', type: 'area', color: '#ffffff', intensity: 40, position: [38, 6, 4], target: [41, -2.4, 0], size: [4, 3] }];
    const scene = floorScene(lights, { base: 'candy-plastic', color: '#202026', rough: 0.15 });
    await setSeq(scene);
    await run(() => { window.app.ctx.ui.set('light', 'a'); window.app.ctx.ui.set('gizmo', { kind: 'lightPos', id: 'a' }); window.app.ctx.showTab('lights'); });
    await sleep(200);
    const before = await render(0.5, 640, 360);
    assert.equal(await run(() => document.querySelector('#area-aim').value), 'target', 'an old light shows Aim at target');
    await run(() => { const s = document.querySelector('#area-aim'); s.value = 'rotation'; s.dispatchEvent(new Event('change', { bubbles: true })); });
    await flush();
    const l = await light('a');
    assert.equal(l.aim, 'rotation');
    assert.equal(l.rotation.length, 3);
    const rot = await render(0.5, 640, 360);
    assert.ok(meanDiff(before, rot) < 0.05, `rotation mode renders like target mode (${meanDiff(before, rot).toFixed(4)})`);
    await run(() => { const s = document.querySelector('#area-aim'); s.value = 'target'; s.dispatchEvent(new Event('change', { bubbles: true })); });
    await flush();
    const back = await light('a');
    assert.equal(back.aim, 'target');
    assert.ok(meanDiff(before, await render(0.5, 640, 360)) < 0.05, 'and back again');
  });

  // ---------------------------------------------------------------- 6. a new area light
  await step('6: a new area light is a rectangle in rotation mode; the panel shows its controls', async () => {
    await run(() => window.app.applyPreset('hero-gold'));
    await flush();
    await run(() => { window.app.ctx.setView('perspective'); window.app.ctx.showTab('lights'); });
    await edit("s.lights = [];");
    await flush();
    await page.waitForSelector('#light-add', { visible: true });
    // the panel can redraw between finding the button and clicking it, so set the type and click in one page task
    await run(() => {
      const type = document.querySelector('#light-type');
      type.value = 'area';
      type.dispatchEvent(new Event('change', { bubbles: true }));
      document.querySelector('#light-add').click();
    });
    await sleep(200);
    const l = (await seq()).lights.at(-1);
    assert.equal(l.type, 'area');
    assert.equal(l.shape, 'rect');
    assert.equal(l.aim, 'rotation');
    assert.equal(l.rotation.length, 3);
    assert.ok(l.rotation[0] < 0 && Math.abs(l.rotation[1]) < 1e-6, `tilted down to face the origin (${l.rotation})`);
    for (const sel of ['#area-shape', '#area-aim', '#area-link', '#area-visible']) assert.ok(await page.$(sel), `${sel} exists`);
    const labels = await rowLabels();
    for (const want of ['Shape', 'Width', 'Height', 'Position', 'Rotation']) assert.ok(labels.includes(want), `row ${want} (${labels.join()})`);
    // a duplicate of an old-style light stays in target mode
    await edit("s.lights.push({ id: 'old', type: 'area', color: '#ffffff', intensity: 8, position: [0, 4, 8], target: [0, 0, 0], size: [3, 3], tracks: {} });");
    await run(() => { window.app.ctx.ui.set('light', 'old'); });
    await sleep(150);
    assert.ok((await rowLabels()).includes('Target'), 'old light keeps the Target row');
  });

  // ---------------------------------------------------------------- 7. panel: width, height, link, rotation, shape
  await step('7: width, height, link, rotation and shape controls write the light', async () => {
    await edit("s.lights = [{ id: 'a', type: 'area', color: '#ffffff', intensity: 12, position: [0, 6, 10], target: [0, 0, 0], size: [4, 3], shape: 'rect', aim: 'rotation', rotation: [-30, 0, 0], tracks: {} }];");
    await run(() => { window.app.ctx.ui.set('light', 'a'); window.app.ctx.showTab('lights'); });
    await sleep(200);
    const typeIn = async (label, value, nth = 0) => {
      const el = (await (await lightRow(label)).$$('input.num'))[nth];
      await el.click({ clickCount: 3 });
      await page.keyboard.type(String(value));
      await page.keyboard.press('Enter');
      await sleep(120);
    };
    await typeIn('Width', 6);
    assert.deepEqual((await light('a')).size, [6, 3]);
    await page.click('#area-link');
    await typeIn('Height', 6);
    assert.deepEqual((await light('a')).size, [12, 6], 'with the link on, width follows height');
    await page.click('#area-link');
    await typeIn('Position', 2, 0);
    near((await light('a')).position[0], 2, 1e-6);
    await typeIn('Rotation', 45, 1);
    near((await light('a')).rotation[1], 45, 1e-6, 'rotation Y');
    await page.select('#area-shape', 'disc');
    await sleep(120);
    assert.equal((await light('a')).shape, 'disc');
    await page.click('#area-visible');
    await sleep(120);
    assert.equal((await light('a')).visibleInRender, true);
    await shot('panel_lights', { x: 1050, y: 0, width: 550, height: 1000 });
  });

  // ---------------------------------------------------------------- 8. visible in render
  await step('8: "Visible in render" draws the light plane in frames; off by default; the disc plane is round', async () => {
    const lights = (shape, vis) => [{ id: 'a', type: 'area', color: '#ffffff', intensity: 20, position: [40, 3, -4], size: [6, 4], shape, aim: 'rotation', rotation: [0, 180, 0], visibleInRender: vis }];
    const opts = { base: 'candy-plastic', color: '#202026', rough: 0.2, cam: { position: [40, 2, 12], target: [40, 2, 0], fov: 34 } };
    await setSeq(floorScene(lights('rect', false), opts));
    const off = await render(0.5, 480, 270);
    await setSeq(floorScene(lights('rect', true), opts));
    const rect = await render(0.5, 480, 270);
    await setSeq(floorScene(lights('disc', true), opts));
    const disc = await render(0.5, 480, 270);
    assert.ok(meanDiff(off, rect) > 3, 'the plane shows when on');
    assert.ok(lumaAt(rect, 240, 135) > 200, 'and glows (centre of the plane)');
    assert.ok(lumaAt(rect, 240 - 100, 135 - 70) > 200 || lumaAt(rect, 240 - 70, 135 - 50) > 200, 'a rectangle reaches its corners');
    assert.ok(lumaAt(disc, 240, 135) > 200, 'a disc glows in the centre');
    // the corner of the box around the disc is dark: pixels at the bounding box corner stay below the plane brightness
    let x0 = 1e9, x1 = -1, y0 = 1e9, y1 = -1;
    for (let y = 0; y < 270; y++) for (let x = 0; x < 480; x++) if (lumaAt(disc, x, y) > 235) { x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y); }
    assert.ok(lumaAt(disc, x0 + 2, y0 + 2) < 200 && lumaAt(disc, x1 - 2, y1 - 2) < 200, 'the corners of the disc box are not filled');
    await savePng('visible_rect', rect);
    await savePng('visible_disc', disc);
    // viewed from behind, the plane is not drawn (it shines to one side)
    const back = floorScene(lights('rect', true), { ...opts, cam: { position: [40, 2, -14], target: [40, 2, 0], fov: 34 } });
    await setSeq(back);
    const behind = await render(0.5, 480, 270);
    assert.ok(lumaAt(behind, 240, 135) < 200, 'the back of the plane is dark');
  });

  // ---------------------------------------------------------------- 9. keys
  await step('9: keys on size, rotation and position play back', async () => {
    const tracks = {
      size: [{ t: 0, v: [3, 3] }, { t: 4, v: [6, 6] }],
      rotation: [{ t: 0, v: [-90, 0, 0] }, { t: 4, v: [-90, 0, 90] }],
      position: [{ t: 0, v: [38, 6, 0] }, { t: 4, v: [42, 6, 0] }],
    };
    await setSeq(floorScene([down('rect', [4, 4], { tracks })], { base: 'candy-plastic', color: '#303036', rough: 0.3 }));
    const probe = await run(async () => {
      const out = [];
      for (const t of [0, 1, 2, 4]) { window.engine.renderAt(t); const e = window.engine.lights.entries[0]; out.push({ p: e.light.position.toArray(), w: e.light.width, h: e.light.height, q: e.light.quaternion.toArray() }); }
      return out;
    });
    near(probe[0].w, 3, 1e-6); near(probe[2].w, 4.5, 1e-6, 'size at 2s'); near(probe[3].h, 6, 1e-6);
    near(probe[1].p[0], 39, 1e-6, 'position at 1s'); near(probe[3].p[0], 42, 1e-6);
    assert.ok(Math.abs(probe[0].q[2] - probe[3].q[2]) > 0.3, 'the rotation turned about Z');
    const f0 = await render(0), f2 = await render(2), f4 = await render(4);
    assert.ok(meanDiff(f0, f2) > 0.5 && meanDiff(f2, f4) > 0.5, 'frames change over time');
    // the panel key diamond adds keys and a typed value at another time writes a key too
    await run(() => { window.app.ctx.ui.set('light', 'a'); window.app.ctx.showTab('lights'); window.app.ctx.setTime(0); });
    await edit("s.lights[0].tracks = {};");
    await sleep(200);
    for (const label of ['Width', 'Rotation', 'Position']) { await (await (await lightRow(label)).$('.keybtn')).click(); await sleep(100); }
    const tr = (await light('a')).tracks;
    assert.equal(tr.size.length, 1); assert.equal(tr.rotation.length, 1); assert.equal(tr.position.length, 1);
    await run(() => window.app.ctx.setTime(2));
    await sleep(150);
    await (await (await lightRow('Width')).$('input.num')).click({ clickCount: 3 });
    await page.keyboard.type('8');
    await page.keyboard.press('Enter');
    await sleep(150);
    const tr2 = (await light('a')).tracks;
    assert.equal(tr2.size.length, 2, 'editing the width at another time adds a key');
    assert.deepEqual(tr2.size[1].v, [8, 4]);
  });

  // ---------------------------------------------------------------- viewport scene for 10..13
  const VIEW = { position: [0, 6, 24], target: [0, 6, 0], fov: 32 };
  const setupView = async (shape = 'rect', size = [4, 3], extra = {}) => {
    await run(() => window.app.applyPreset('hero-gold'));
    await flush();
    await edit(`s.lights = [{ id: 'L', type: 'area', color: '#ffe9c8', intensity: 14, position: [0, 6, 10], target: [0, 0, 0], size: a.size, shape: a.shape, aim: 'rotation', rotation: [0, 0, 0], tracks: {}, ...a.extra }];`, { shape, size, extra });
    await run((v) => {
      const { ctx } = window.app;
      ctx.setView('perspective');
      ctx.setTime(0);
      ctx.viewport.setFreePose({ ...v, roll: 0 });
      ctx.showTab('lights');
      ctx.ui.set('light', 'L');
      ctx.ui.set('gizmo', { kind: 'lightPos', id: 'L' });
      ctx.ui.set('tool', 'move');
    }, VIEW);
    await sleep(400);
  };
  /** Page position of a handle of the light (sx, sy in -1..1 along its width and height) or of any local point. */
  const handlePx = (sx, sy, id = 'L') => run(async (a) => {
    const m = await import('/src/lights.js');
    const d = window.app.store.state.lights.find((l) => l.id === a.id);
    const f = m.areaFrame(d, window.app.ctx.ui.time);
    const V = window.engine.freeCamera.position.constructor;
    const p = new V(a.sx * f.size[0] / 2, a.sy * f.size[1] / 2, 0).applyQuaternion(f.quaternion).add(new V(...f.position));
    const vp = window.app.ctx.viewport;
    const cam = vp.activeCamera();
    cam.updateMatrixWorld(true);
    p.project(cam);
    const r = vp.canvas.getBoundingClientRect();
    return { x: r.left + ((p.x + 1) / 2) * r.width, y: r.top + ((1 - p.y) / 2) * r.height };
  }, { sx, sy, id });
  /** Page pixels per world unit at the plane of the light (the view looks straight at it). */
  const pxPerUnit = async () => {
    const a = await handlePx(0, 0), b = await handlePx(1, 0);
    const w = (await light('L')).size[0] / 2;
    return (b.x - a.x) / w;
  };
  const drag = async (from, to, { shift = false, alt = false, steps = 10 } = {}) => {
    if (shift) await page.keyboard.down('Shift');
    if (alt) await page.keyboard.down('Alt');
    await page.mouse.move(from.x, from.y);
    await page.mouse.down();
    for (let i = 1; i <= steps; i++) { await page.mouse.move(from.x + ((to.x - from.x) * i) / steps, from.y + ((to.y - from.y) * i) / steps); await sleep(12); }
    await page.mouse.up();
    if (alt) await page.keyboard.up('Alt');
    if (shift) await page.keyboard.up('Shift');
    await sleep(120);
  };
  const snapshot = async () => { const l = await light('L'); return { position: l.position.slice(), size: l.size.slice(), rotation: l.rotation?.slice(), target: l.target.slice() }; };
  const dragHandle = async (sx, sy, du, dv, mods) => {
    const k = await pxPerUnit();
    const from = await handlePx(sx, sy);
    const before = await snapshot();
    await drag(from, { x: from.x + du * k, y: from.y - dv * k }, mods);
    return { before, after: await snapshot() };
  };

  await step('10: the outline of the light is drawn in the viewport and clicking it selects the light', async () => {
    await setupView();
    await run(() => { window.app.ctx.ui.set('gizmo', null); window.app.ctx.ui.set('light', null); });
    await sleep(200);
    const hasOutline = () => run(() => window.engine.overlay.children[0].children.some((c) => c.isGroup && c.children.length === 2));
    assert.ok(await hasOutline(), 'the outline of an unselected area light is drawn');
    const p = await handlePx(1, 0);
    await page.mouse.move(p.x, p.y);
    await page.mouse.click(p.x, p.y);
    await sleep(200);
    assert.equal(await run(() => window.app.ctx.ui.light), 'L', 'clicking the outline selected the light');
    assert.equal(await run(() => window.app.ctx.ui.gizmo?.kind), 'lightPos');
    assert.equal(await run(() => window.app.ctx.ui.parts.size), 0, 'no logo part got selected');
    const handles = await countHandles();
    assert.equal(handles, 8, 'a rectangle shows 8 handles');
  });

  await step('11: edge, corner, Shift and Alt handle drags on a rectangle; one undo step per gesture', async () => {
    await setupView('rect', [4, 3]);
    const eps = 0.05;
    // right edge +1: width 5, the left edge stays, so the centre moves by 0.5
    let r = await dragHandle(1, 0, 1, 0);
    nearAll(r.after.size, [5, 3], eps, 'edge size'); nearAll(r.after.position, [r.before.position[0] + 0.5, 6, 10], eps, 'edge position');
    await undo(); await flush();
    nearAll((await snapshot()).size, [4, 3], 1e-9, 'one undo restored the size');
    nearAll((await snapshot()).position, [0, 6, 10], 1e-9, 'and the position');
    // top edge up 1: height 4, centre up 0.5
    r = await dragHandle(0, 1, 0, 1);
    nearAll(r.after.size, [4, 4], eps, 'top edge size'); nearAll(r.after.position, [0, 6.5, 10], eps, 'top edge position');
    await undo();
    // left edge dragged left by 2
    r = await dragHandle(-1, 0, -2, 0);
    nearAll(r.after.size, [6, 3], eps, 'left edge size'); nearAll(r.after.position, [-1, 6, 10], eps, 'left edge position');
    await undo();
    // corner: both change, the opposite corner is fixed
    r = await dragHandle(1, 1, 1, 0.5);
    nearAll(r.after.size, [5, 3.5], eps, 'corner size'); nearAll(r.after.position, [0.5, 6.25, 10], eps, 'corner position');
    await undo();
    r = await dragHandle(-1, -1, -1, -1);
    nearAll(r.after.size, [5, 4], eps, 'lower left corner size'); nearAll(r.after.position, [-0.5, 5.5, 10], eps, 'lower left corner position');
    await undo();
    // Shift keeps the proportion (4:3), opposite corner fixed
    r = await dragHandle(1, 1, 2, 0, { shift: true });
    near(r.after.size[0] / r.after.size[1], 4 / 3, 0.01, 'shift keeps the proportion');
    nearAll(r.after.size, [6, 4.5], eps, 'shift corner size'); nearAll(r.after.position, [1, 6.75, 10], eps, 'shift corner position');
    await undo();
    r = await dragHandle(1, 0, 2, 0, { shift: true });
    near(r.after.size[0] / r.after.size[1], 4 / 3, 0.01, 'shift on an edge keeps the proportion');
    nearAll(r.after.size, [6, 4.5], eps, 'shift edge size');
    await undo();
    // Alt scales from the centre: the centre does not move
    r = await dragHandle(1, 0, 1, 0, { alt: true });
    nearAll(r.after.size, [6, 3], eps, 'alt edge size'); nearAll(r.after.position, [0, 6, 10], eps, 'alt keeps the centre');
    await undo();
    r = await dragHandle(1, 1, 1, 1, { alt: true });
    nearAll(r.after.size, [6, 5], eps, 'alt corner size'); nearAll(r.after.position, [0, 6, 10], eps, 'alt corner keeps the centre');
    await undo();
    r = await dragHandle(1, 1, 1, 0, { alt: true, shift: true });
    near(r.after.size[0] / r.after.size[1], 4 / 3, 0.01, 'alt + shift keeps the proportion');
    nearAll(r.after.position, [0, 6, 10], eps, 'alt + shift keeps the centre');
    await undo();
    // a drag cannot make the light vanish
    r = await dragHandle(1, 0, -6, 0);
    assert.ok(r.after.size[0] >= 0.05 - 1e-9 && r.after.size[0] < 0.3, `the width stops at a small minimum (${r.after.size[0]})`);
    await undo();
    // the whole gesture is exactly one undo step: nothing else changed
    const l0 = await light('L');
    await dragHandle(1, 1, 1, 1);
    await undo();
    assert.deepEqual(await light('L'), l0, 'one undo undoes the whole drag');
    assert.deepEqual(await run(() => window.app.ctx.ui.parts.size), 0, 'the logo selection is untouched');
  });

  await step('12: a light that aims at a target keeps its facing when a handle moves it', async () => {
    await setupView();
    await edit("const l = s.lights[0]; l.aim = 'target'; l.rotation = undefined; l.position = [0, 6, 10]; l.target = [0, 6, 0];");
    await sleep(200);
    const r = await dragHandle(1, 0, 1, 0);
    nearAll(r.after.size, [5, 3], 0.05, 'size');
    nearAll(r.after.target, [r.before.target[0] + 0.5, 6, 0], 0.05, 'the target moved with the light, so it still faces -Z');
    await undo();
  });

  await step('13: handles on a disc: 4 axis ends; keys are written at the playhead for an animated light', async () => {
    await setupView('disc', [4, 4]);
    const n = await countHandles();
    assert.equal(n, 4, 'a disc shows 4 handles');
    let r = await dragHandle(1, 0, 1, 0);
    nearAll(r.after.size, [5, 4], 0.05, 'disc width'); nearAll(r.after.position, [0.5, 6, 10], 0.05, 'disc centre');
    await undo();
    r = await dragHandle(0, -1, 0, -1.5, { alt: true });
    nearAll(r.after.size, [4, 7], 0.05, 'disc height from the centre'); nearAll(r.after.position, [0, 6, 10], 0.05, 'disc centre kept');
    await undo();
    r = await dragHandle(1, 0, 2, 0, { shift: true });
    nearAll(r.after.size, [6, 6], 0.05, 'a disc keeps its roundness with shift');
    await undo();
    // animated: a key track on the size gets a key at the playhead instead of the base value changing
    await edit("s.lights[0].tracks = { size: [{ t: 0, v: [4, 4] }, { t: 4, v: [4, 4] }] };");
    await run(() => window.app.ctx.setTime(2));
    await sleep(200);
    await dragHandle(1, 0, 1, 0);
    const tr = (await light('L')).tracks.size;
    assert.equal(tr.length, 3, 'a key was added at 2 s');
    near(tr[1].t, 2, 1e-6);
    assert.ok(tr[1].v[0] > 4.8, 'with the new width');
    await undo();
    await run(() => window.app.ctx.setTime(0));
  });

  await step('14: handles do not fight the marquee, the orbit, the camera target or the object gizmo', async () => {
    await setupView();
    // a marquee that starts on empty space far from the light still selects logo parts and does not move the light
    const l0 = await light('L');
    const r = await run(() => { const b = window.app.ctx.viewport.canvas.getBoundingClientRect(); return { x: b.left, y: b.top, w: b.width, h: b.height }; });
    await drag({ x: r.x + r.w * 0.3, y: r.y + r.h * 0.55 }, { x: r.x + r.w * 0.7, y: r.y + r.h * 0.85 });
    assert.deepEqual(await light('L'), l0, 'a marquee does not touch the light');
    assert.ok(await run(() => window.app.ctx.ui.parts.size) >= 1, 'the marquee selected parts');
    // that selection removed the light handles
    assert.equal(await countHandles(), 0, 'handles hide when the light is deselected');
    // select the light again and orbit with Alt: the view turns, the light does not change
    await run(() => { window.app.ctx.ui.set('light', 'L'); window.app.ctx.ui.set('gizmo', { kind: 'lightPos', id: 'L' }); });
    await sleep(200);
    const cam0 = await run(() => window.engine.freeCamera.position.toArray());
    await drag({ x: r.x + r.w * 0.2, y: r.y + r.h * 0.2 }, { x: r.x + r.w * 0.3, y: r.y + r.h * 0.2 }, { alt: true });
    const cam1 = await run(() => window.engine.freeCamera.position.toArray());
    assert.ok(Math.hypot(...cam0.map((v, i) => v - cam1[i])) > 0.1, 'Alt-drag on empty space still orbits');
    assert.deepEqual(await light('L'), l0, 'orbiting does not touch the light');
    await run((v) => window.app.ctx.viewport.setFreePose({ ...v, roll: 0 }), VIEW);
    await sleep(200);
    // a drag on the light's move gizmo moves the light, not its size
    const before = await snapshot();
    const pos = await handlePx(0, 0);
    let moved = null;
    for (let dx = 8; dx < 160 && !moved; dx += 4) {
      await page.mouse.move(pos.x + dx, pos.y);
      if (await run(() => window.app.ctx.viewport.gizmo.axis === 'X')) moved = dx;
    }
    assert.ok(moved, 'the X arrow of the move gizmo is found beside the light centre');
    await page.mouse.down();
    for (let i = 1; i <= 8; i++) { await page.mouse.move(pos.x + moved + i * 6, pos.y); await sleep(12); }
    await page.mouse.up();
    await sleep(150);
    const after = await snapshot();
    assert.ok(after.position[0] > before.position[0] + 0.1, `the gizmo moved the light (${before.position[0]} -> ${after.position[0]})`);
    nearAll(after.size, before.size, 1e-9, 'size unchanged by a move');
    await undo();
  });

  await step('15: gizmo: rotate (E) turns the light, scale (R) sets width and height; one undo step each', async () => {
    await setupView();
    const findAxis = async (pred) => {
      const pos = await handlePx(0, 0);
      for (let rad = 6; rad < 220; rad += 3) {
        for (const ang of [0, 0.35, 3.14, 2.8, 1.57, 4.7, 0.8, 2.3]) {
          const x = pos.x + Math.cos(ang) * rad, y = pos.y + Math.sin(ang) * rad;
          await page.mouse.move(x, y);
          const axis = await run(() => window.app.ctx.viewport.gizmo.axis);
          if (axis && pred(axis)) return { x, y, axis };
        }
      }
      return null;
    };
    // rotate
    await run(() => window.app.ctx.scene.setTool('rotate'));
    await sleep(200);
    const rot0 = (await light('L')).rotation.slice();
    const hit = await findAxis((a) => a === 'Z' || a === 'Y' || a === 'X');
    assert.ok(hit, 'a rotation ring is found');
    await page.mouse.down();
    for (let i = 1; i <= 10; i++) { await page.mouse.move(hit.x + i * 3, hit.y + i * 3); await sleep(12); }
    await page.mouse.up();
    await sleep(150);
    const rot1 = (await light('L')).rotation;
    assert.ok(Math.hypot(...rot1.map((v, i) => v - rot0[i])) > 3, `the rotation changed (${rot0} -> ${rot1})`);
    await undo();
    nearAll((await light('L')).rotation, rot0, 1e-9, 'one undo restored the rotation');
    // rotating a light that aims at a target turns it into a rotation-mode light and keeps what it faced
    await edit("const l = s.lights[0]; l.aim = 'target'; l.rotation = undefined; l.target = [0, 6, 0];");
    await sleep(200);
    const hit2 = await findAxis((a) => a === 'Z' || a === 'Y' || a === 'X');
    await page.mouse.down();
    for (let i = 1; i <= 6; i++) { await page.mouse.move(hit2.x + i * 3, hit2.y + i * 3); await sleep(12); }
    await page.mouse.up();
    await sleep(150);
    const l2 = await light('L');
    assert.equal(l2.aim, 'rotation', 'rotating switched the light to rotation mode');
    assert.notDeepEqual(l2.rotation, undefined);
    await undo();
    assert.equal((await light('L')).aim, 'target', 'one undo took the mode switch back too');
    await edit("const l = s.lights[0]; l.aim = 'rotation'; l.rotation = [0, 0, 0];");
    // scale
    await run(() => window.app.ctx.scene.setTool('scale'));
    await sleep(200);
    const size0 = (await light('L')).size.slice();
    const s1 = await findAxis((a) => a === 'X');
    assert.ok(s1, 'the X scale handle is found');
    await page.mouse.down();
    for (let i = 1; i <= 10; i++) { await page.mouse.move(s1.x + i * 6, s1.y); await sleep(12); }
    await page.mouse.up();
    await sleep(150);
    const size1 = (await light('L')).size;
    assert.ok(size1[0] > size0[0] * 1.15, `the width grew (${size0} -> ${size1})`);
    near(size1[1], size0[1], 1e-6, 'the height did not change');
    await undo();
    nearAll((await light('L')).size, size0, 1e-9, 'one undo restored the size');
    await run(() => window.app.ctx.scene.setTool('move'));
  });

  await step('16: the outline, fill, arrow and handles never reach exports or thumbnails (byte-identical frames)', async () => {
    await setupView('rect', [4, 3], { visibleInRender: false });
    await edit("s.lights[0].position = [0, 5, 6]; s.lights[0].rotation = [-25, 0, 0];");
    await sleep(200);
    const overlayOn = await run(() => window.engine.overlay.visible && window.engine.overlay.children[0].children.length > 5);
    assert.ok(overlayOn, 'the overlay with the outline is up');
    const withOutline = await render(1.5, 320, 180);
    await run(() => { window.app.ctx.ui.set('gizmo', null); window.app.ctx.ui.set('light', null); window.app.ctx.setView('top'); });
    await sleep(200);
    await run(() => window.app.ctx.setView('camera'));
    const hiddenOverlay = await run(() => ({ vis: window.engine.overlay.visible }));
    const without = await render(1.5, 320, 180);
    assert.ok(same(withOutline, without), `export frames are byte identical with the outline shown or hidden (overlay now ${hiddenOverlay.vis})`);
    await run(() => { window.app.ctx.setView('perspective'); window.app.ctx.ui.set('light', 'L'); window.app.ctx.ui.set('gizmo', { kind: 'lightPos', id: 'L' }); });
    await sleep(200);
    assert.ok(same(withOutline, await render(1.5, 320, 180)), 'and again with the handles up');
    // a thumbnail engine renders a scene with the same light
    const hashes = await run(async () => {
      const { Engine } = await import('/src/engine.js');
      const e = new Engine(document.createElement('canvas'), { pixelRatio: 1 });
      e.loadSvgText(await (await fetch('/fixtures/nova.svg')).text());
      e.setMode('sequence');
      e.setSequence(window.app.store.state);
      const h = () => { const d = e.renderFrameRGBA(1.5, { width: 320, height: 180, samples: 1, shutter: 0 }).data; let x = 2166136261; for (let i = 0; i < d.length; i += 3) { x ^= d[i]; x = Math.imul(x, 16777619); } return x >>> 0; };
      return { overlay: e.overlay.children.length, hash: h() };
    });
    assert.equal(hashes.overlay, 0, 'a separate engine draws no light outline');
  });

  await step('17: save and load keep shape, aim, rotation, visibleInRender and keys', async () => {
    await setupView('disc', [3, 5], { visibleInRender: true, rotation: [10, 20, 30], tracks: { rotation: [{ t: 0, v: [10, 20, 30] }, { t: 2, v: [0, 90, 0] }], size: [{ t: 0, v: [3, 5] }, { t: 2, v: [4, 6] }] } });
    const s = await seq();
    const round = normalizeSequence(JSON.parse(JSON.stringify(s)));
    assert.deepEqual(normalizeSequence(JSON.parse(JSON.stringify(round))).lights, round.lights, 'loading a saved project twice changes nothing');
    const l = round.lights[0];
    assert.equal(l.shape, 'disc'); assert.equal(l.aim, 'rotation'); assert.deepEqual(l.rotation, [10, 20, 30]); assert.equal(l.visibleInRender, true);
    assert.equal(l.tracks.rotation.length, 2); assert.equal(l.tracks.size.length, 2);
    const a = await render(1, 320, 180);
    await setSeq(round);
    assert.ok(same(a, await render(1, 320, 180)), 'the loaded project renders the same frame');
    // junk values fall back to the defaults
    const junk = normalizeSequence({ lights: [{ id: 'j', type: 'area', shape: 'star', aim: 'sideways', rotation: 'x' }, { id: 'k', type: 'area', aim: 'rotation', rotation: [1, 'a', 3] }] });
    assert.equal(junk.lights[0].shape, 'rect'); assert.equal(junk.lights[0].aim, 'target');
    assert.deepEqual(junk.lights[1].rotation, [0, 0, 0]);
  });

  // ---------------------------------------------------------------- pictures
  await step('pictures: a rectangle and a disc light over a glossy floor, the viewport with handles, the Lights panel', async () => {
    await run(() => window.app.applyPreset('hero-gold'));
    await flush();
    await edit(`
      s.lights = [
        { id: 'rect', type: 'area', color: '#e8f1ff', intensity: 12, position: [-7, 4.2, -4], target: [0, 0, 0], size: [5, 3.5], shape: 'rect', aim: 'rotation', rotation: [18, 160, 0], visibleInRender: true, tracks: {} },
        { id: 'disc', type: 'area', color: '#e8f1ff', intensity: 12, position: [7, 4.6, -4], target: [0, 0, 0], size: [4.4, 3.2], shape: 'disc', aim: 'rotation', rotation: [18, -160, 0], visibleInRender: true, tracks: {} },
        { id: 'sky', type: 'sky', color: '#9fb4e6', groundColor: '#101014', intensity: 0.15, position: [0, 1, 0], target: [0, 0, 0], tracks: {} },
      ];
      s.scene.primitives = [{ id: 'floor', kind: 'cube', params: { width: 60, height: 0.4, depth: 40 }, transform: { position: [0, -3.2, 0], rotation: [0, 0, 0], scale: [1, 1, 1] } }];
      s.materials.byPart.floor = { face: { base: 'candy-plastic', overrides: { color: '#16171c', roughness: 0.14 } } };
      s.camera.keyframes = [{ t: 0, position: [0, 3.2, 17], target: [0, 1.4, 0], fov: 38, interp: 'linear', ease: 'linear' }];
      s.post.bloom = { ...s.post.bloom, enabled: true, strength: 0.3, radius: 0.5, threshold: 0.95 };
      s.animation.style = 'none';
    `);
    await flush();
    const img = await render(1.5, 1280, 720);
    await savePng('reference_scene', img);
    // viewport pictures: selected rectangle, selected disc (planes and bloom off so the outline reads)
    await edit("for (const l of s.lights) if (l.type === 'area') l.visibleInRender = false; s.post.bloom.enabled = false;");
    await run(() => {
      const { ctx } = window.app;
      ctx.setView('perspective');
      ctx.setTime(1.5);
      ctx.viewport.setFreePose({ position: [3, 5, 24], target: [0, 1, 0], fov: 34, roll: 0 });
      ctx.showTab('lights');
      ctx.ui.set('light', 'rect');
      ctx.ui.set('gizmo', { kind: 'lightPos', id: 'rect' });
    });
    await sleep(500);
    await shot('viewport_rect_handles');
    await run(() => { window.app.ctx.ui.set('light', 'disc'); window.app.ctx.ui.set('gizmo', { kind: 'lightPos', id: 'disc' }); });
    await sleep(500);
    await shot('viewport_disc_handles');
    await shot('panel_lights_disc', { x: 1050, y: 0, width: 550, height: 1000 });
  });

  // ---------------------------------------------------------------- review fixes
  await step('18: a rotation key written past 180 degrees plays back the short way (panel and gizmo writes)', async () => {
    await setupView();
    await edit(`s.lights[0].tracks = { rotation: [{ t: 0, v: [0, 170, 0], interp: 'linear' }] };`);
    const r = await run(async () => {
      const { writeValue } = await import('/src/ui/tracks-model.js');
      const m = await import('/src/lights.js');
      const THREE = await import('three');
      const q = new THREE.Quaternion().setFromEuler(new THREE.Euler(0, (185 * Math.PI) / 180, 0, 'XYZ'));
      const wrapped = m.rotationFromQuaternion(q); // what the gizmo gets from three.js: [180, -5, 180]
      window.app.ctx.edit((x) => writeValue(x, 'light:L:rotation', 1, wrapped, 0.01));
      const panel = [0, -175, 0]; // what a user types in the panel
      window.app.ctx.edit((x) => writeValue(x, 'light:L:rotation', 2, panel, 0.01));
      const d = window.app.store.state.lights[0];
      const mid = m.areaFrame(d, 0.5).quaternion;
      const want = new THREE.Quaternion().setFromEuler(new THREE.Euler(0, (177.5 * Math.PI) / 180, 0, 'XYZ'));
      return { wrapped, keys: d.tracks.rotation.map((k) => k.v), midAngle: mid.angleTo(want) };
    });
    assert.deepEqual(r.wrapped.map((v) => Math.round(Math.abs(v))), [180, 5, 180], 'the gizmo value is the wrapped triple');
    nearAll(r.keys[1], [0, 185, 0], 1e-3, 'gizmo key unwrapped');
    nearAll(r.keys[2], [0, 185, 0], 1e-3, 'panel key unwrapped to the nearest neighbour');
    assert.ok(r.midAngle < 1e-3, `halfway is 177.5 degrees, not the long way (off by ${r.midAngle} rad)`);
  });

  await step('19: the visible plane follows the intensity: hidden at 0, brightness scales with it', async () => {
    await setupView();
    const r = await run(async () => {
      window.app.ctx.edit((s) => { Object.assign(s.lights[0], { color: '#ffffff', visibleInRender: true, tracks: { intensity: [{ t: 0, v: 0, interp: 'linear' }, { t: 1, v: 20, interp: 'linear' }] } }); });
      await window.app.flush();
      const rig = window.engine.lights, plane = () => rig.entries[0].plane;
      const at = (t) => { rig.update(t); return { visible: plane().visible, r: plane().material.color.r }; };
      return { zero: at(0), half: at(0.5), full: at(1) };
    });
    assert.equal(r.zero.visible, false, 'no glowing plane at intensity 0');
    assert.ok(r.half.visible && r.full.visible);
    near(r.half.r / r.full.r, 0.5, 1e-6, 'brightness is proportional');
    assert.ok(r.full.r >= 10, 'a normal intensity still reads as a bright source');
  });

  await step('20: a fifth disc light is lit as a rectangle of equal area and the Lights panel says so', async () => {
    await setupView();
    const r = await run(async () => {
      const mk = (i) => ({ id: `D${i}`, type: 'area', color: '#ffffff', intensity: 10, position: [i, 6, 10], target: [0, 0, 0], size: [3, 2], shape: 'disc', aim: 'rotation', rotation: [0, 0, 0], tracks: {} });
      window.app.ctx.edit((s) => { s.lights = [0, 1, 2, 3, 4].map(mk); });
      await window.app.flush();
      const rig = window.engine.lights;
      rig.update(0);
      const e = rig.entries;
      return { discs: window.engine.fill.disc.n.value, intensities: e.map((x) => x.light.intensity), w: e[4].light.width, h: e[4].light.height };
    });
    await sleep(300);
    r.warn = await run(() => document.querySelector('#light-disc-overflow')?.textContent ?? null);
    assert.equal(r.discs, 4, 'four discs go to the disc shader');
    assert.deepEqual(r.intensities.slice(0, 4), [0, 0, 0, 0]);
    assert.equal(r.intensities[4], 10, 'the fifth is a normal rectangle light');
    near(r.w * r.h, (Math.PI / 4) * 3 * 2, 1e-9, 'same area as the disc');
    assert.match(r.warn, /D4 is lit as a rectangle/);
    await run(() => window.app.ctx.edit((s) => { s.lights.length = 2; }));
    await sleep(100);
    assert.equal(await run(() => !!document.querySelector('#light-disc-overflow')), false, 'the warning goes away');
  });

  await step('21: the Camera view says how to see and drag the light', async () => {
    await setupView();
    const hint = () => run(() => !!document.querySelector('#area-camera-view-hint'));
    assert.equal(await hint(), false, 'no hint in Perspective');
    await run(() => window.app.ctx.setView('camera'));
    await sleep(300);
    assert.equal(await hint(), true);
    assert.match(await run(() => document.querySelector('#area-camera-view-hint').textContent), /Switch to Perspective to see and drag the light/);
    await run(() => window.app.ctx.setView('perspective'));
    await sleep(200);
  });

  await step('22: a hidden overlay has no live handles; 50 rebuilds free their geometries', async () => {
    await setupView();
    const hx = await handlePx(1, 0);
    await run(() => { window.engine.overlay.visible = false; });
    const before = await snapshot();
    await drag(hx, { x: hx.x + 60, y: hx.y });
    assert.deepEqual(await snapshot(), before, 'a handle under a hidden overlay does not start a drag');
    await run(() => { window.engine.overlay.visible = true; });
    const geometries = () => run(async () => { await window.app.flush(); window.engine.renderAt(window.app.ctx.ui.time); return window.engine.renderer.info.memory.geometries; });
    for (let i = 0; i < 5; i++) { await edit(`s.lights[0].size = [4 + ${i} * 0.01, 3];`); await geometries(); }
    const warm = await geometries();
    for (let i = 0; i < 50; i++) { await edit(`s.lights[0].size = [4.1 + ${i} * 0.01, 3];`); await run(() => window.app.flush()); }
    assert.equal(await geometries(), warm, 'the geometry count does not grow with rebuilds');
  });

  await step('no console errors or warnings', async () => {
    assert.deepEqual(errors, []);
  });
} finally {
  await browser.close();
  server.close();
}
console.log(failed ? `\n${failed} step(s) FAILED` : '\nall steps passed');
process.exit(failed ? 1 : 0);
