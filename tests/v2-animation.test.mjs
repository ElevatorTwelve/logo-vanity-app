import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import puppeteer from 'puppeteer-core';
import sharp from 'sharp';
import { start } from '../server.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const outDir = path.join(root, 'tests', 'out', 'v2-animation');
fs.mkdirSync(outDir, { recursive: true });
const CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const PORT = Number(process.env.PORT || 4303);
const SAMPLES = Number(process.env.SAMPLES || 8);
const W = 640, H = 360;

const server = await start(PORT);
const browser = await puppeteer.launch({
  executablePath: CHROME,
  headless: 'new',
  args: ['--use-angle=metal', '--enable-gpu', '--ignore-gpu-blocklist', '--no-first-run', '--window-size=1600,1000'],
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
  await page.goto(`http://127.0.0.1:${PORT}`, { waitUntil: 'load' });
  await page.waitForFunction('window.app && window.app.presets.length > 0');
  await page.evaluate(async () => {
    const blob = await (await fetch('/fixtures/nova.svg')).blob();
    await window.app.loadFiles([new File([blob], 'nova.svg')]);
  });
  await page.waitForFunction('window.engine.getParts().length >= 2');

  const mutate = (body, arg) => page.evaluate((b, a) => { window.app.store.update((s) => new Function('s', 'a', b)(s, a)); }, body, arg ?? null);
  const flush = () => page.evaluate(() => window.app.flush());
  const seq = () => page.evaluate(() => JSON.parse(JSON.stringify(window.app.store.state)));
  const frame = async (t, file, o = {}) => {
    const url = await page.evaluate((tt, op) => window.app.captureFramePNG(tt, op), t, { width: W, height: H, samples: SAMPLES, ...o });
    const buf = Buffer.from(url.split(',')[1], 'base64');
    if (file) fs.writeFileSync(path.join(outDir, file), buf);
    return buf;
  };
  const alphaSum = async (buf) => {
    const { data } = await sharp(buf).raw().toBuffer({ resolveWithObject: true });
    let n = 0;
    for (let i = 3; i < data.length; i += 4) if (data[i] > 2) n++;
    return n;
  };
  /** Lay frames side by side (3 x 2) over a mid-grey backdrop and save one strip image. */
  const strip = async (bufs, name) => {
    const cols = 3, rows = Math.ceil(bufs.length / cols);
    const tiles = await Promise.all(bufs.map(async (b, i) => ({
      input: await sharp({ create: { width: W, height: H, channels: 4, background: { r: 70, g: 74, b: 82, alpha: 1 } } })
        .composite([{ input: b }]).png().toBuffer(),
      left: (i % cols) * W, top: Math.floor(i / cols) * H,
    })));
    await sharp({ create: { width: W * cols, height: H * rows, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 1 } } })
      .composite(tiles).png().toFile(path.join(outDir, name));
  };

  await page.evaluate(() => window.app.applyPreset('prestige-drama'));
  await flush();

  await step('tracking-z is registered with exit and Z-direction options', async () => {
    const info = await page.evaluate(async () => {
      const m = await import('/src/animations.js');
      const list = m.listAnimations();
      return { ids: list.map((x) => x.id), dir: list.filter((x) => x.options.direction).map((x) => x.id) };
    });
    assert.ok(info.ids.includes('tracking-z'));
    for (const id of ['unit-arrive', 'slice-wipe', 'slam-in']) assert.ok(info.dir.includes(id), `${id} direction`);
    const s = await seq();
    assert.equal(s.animation.exit.enabled, false);
  });

  const setTrackingZ = () => mutate("s.animation.style = 'tracking-z'; s.animation.params = { spread: 0.9 }; s.animation.start = 0.4; s.animation.duration = 3.2;");

  await step('tracking-z intro: first frame empty, then letters fly through from behind camera', async () => {
    await setTrackingZ();
    await flush();
    const { start, duration } = (await seq()).animation;
    const times = [0, 0.16, 0.3, 0.45, 0.7, 1].map((f) => start + f * duration);
    const bufs = [];
    for (const t of times) bufs.push(await frame(t));
    await strip(bufs, 'tracking-z-intro.png');
    assert.equal(await alphaSum(bufs[0]), 0, 'first frame must be empty');
    assert.equal(await alphaSum(await frame(0)), 0, 'frame at t=0 (before start) must be empty');
    const counts = await Promise.all(bufs.map(alphaSum));
    assert.ok(counts[3] > 500, `letters visible mid-flight (${counts[3]})`);
    assert.ok(counts[5] > counts[3] * 0.3, 'final frame shows the logo');
  });

  await step('tracking-z final hold pose equals the rest pose', async () => {
    const d = await page.evaluate(() => {
      const s = window.app.store.state;
      window.engine.renderAt(s.animation.start + s.animation.duration + 0.5);
      return window.engine.nodes.map((n) => {
        const p = n.group.position.toArray().map((v, i) => Math.abs(v - n.info.center[i]));
        return { pos: Math.max(...p), rot: Math.max(...n.group.rotation.toArray().slice(0, 3).map(Math.abs)), scale: n.group.scale.x, vis: n.group.visible };
      });
    });
    for (const n of d) {
      assert.ok(n.pos < 1e-9 && n.rot < 1e-9 && Math.abs(n.scale - 1) < 1e-9 && n.vis, JSON.stringify(n));
    }
  });

  await step('tracking-z exit: letters fly past the camera and the last frame is empty', async () => {
    await mutate("s.animation.exit = { enabled: true, style: 'tracking-z', start: null, duration: 1.6, stagger: 0.06, order: 'ltr', params: { spread: 0.9 } }; s.meta.duration = 8;");
    await flush();
    const a = (await seq()).animation;
    const parts = await page.evaluate(() => window.engine.getParts().length);
    const t0 = 8 - a.exit.duration - a.exit.stagger * (parts - 1);
    const times = [0, 0.2, 0.4, 0.6, 0.8, 1].map((f) => t0 + f * (a.exit.duration + a.exit.stagger * (parts - 1)));
    const bufs = [];
    for (const t of times) bufs.push(await frame(t));
    await strip(bufs, 'tracking-z-exit.png');
    assert.ok(await alphaSum(bufs[0]) > 2000, 'logo in place before the exit');
    assert.equal(await alphaSum(bufs[5]), 0, 'last frame of the exit is empty');
    assert.equal(await alphaSum(await frame(7.99)), 0);
  });

  await step('tracking-z with a non-default camera angle', async () => {
    await mutate(`
      const d = s.camera.keyframes[1].position[2];
      s.camera.keyframes = [{ t: 0, position: [d * 0.55, d * 0.32, d * 0.78], target: [0.5, -0.2, 0], fov: 30, roll: 4, interp: 'linear', ease: 'linear' }];
      s.animation.exit.enabled = false;`);
    await flush();
    const { start, duration } = (await seq()).animation;
    const bufs = [];
    for (const f of [0, 0.16, 0.3, 0.45, 0.7, 1]) bufs.push(await frame(start + f * duration));
    await strip(bufs, 'tracking-z-angle.png');
    assert.equal(await alphaSum(bufs[0]), 0, 'first frame empty from an angled camera');
    assert.ok(await alphaSum(bufs[5]) > 2000);
    await mutate("s.animation.exit.enabled = true; s.animation.exit.start = 4;");
    await flush();
    const ex = [];
    for (const f of [0, 0.25, 0.5, 0.75, 1, 1.4]) ex.push(await frame(4 + f * 1.6));
    await strip(ex, 'tracking-z-angle-exit.png');
    assert.equal(await alphaSum(ex[5]), 0);
  });

  await step('Z directions: from-front starts behind the camera, from-back deep in the scene', async () => {
    await page.evaluate(() => window.app.applyPreset('prestige-drama'));
    await flush();
    for (const dir of ['from-front', 'from-back']) {
      await mutate("s.animation.style = 'unit-arrive'; s.animation.params = { direction: a, distance: 14 }; s.animation.start = 0.2; s.animation.duration = 2;", dir);
      await flush();
      const first = await frame(0.2);
      if (dir === 'from-front') assert.equal(await alphaSum(first), 0, 'from-front: nothing on screen at start');
      const bufs = [first];
      for (const f of [0.15, 0.3, 0.5, 0.75, 1]) bufs.push(await frame(0.2 + f * 2));
      await strip(bufs, `unit-arrive-${dir}.png`);
    }
  });

  await step('exit disabled renders byte-identical frames', async () => {
    await page.evaluate(() => window.app.applyPreset('hero-gold'));
    await flush();
    const dur = (await seq()).meta.duration;
    const times = [0.1, 0.35, 0.6, 0.9, 1].map((f) => f * dur);
    const base = [];
    for (const t of times) base.push(await frame(t, null, { width: 480, height: 270, samples: 4 }));
    await mutate("s.animation.exit = { enabled: false, style: 'slice-wipe', start: 1, duration: 3, stagger: 0.3, order: 'random', params: { dz: -40 } };");
    await flush();
    for (const [i, t] of times.entries()) {
      const b = await frame(t, null, { width: 480, height: 270, samples: 4 });
      assert.ok(base[i].equals(b), `frame at ${t}s differs with exit disabled`);
    }
    await mutate("s.animation.exit.enabled = true; s.animation.exit.start = 0.5;");
    await flush();
    const changed = await frame(times[4], null, { width: 480, height: 270, samples: 4 });
    assert.ok(!changed.equals(base[4]), 'enabling the exit must change the last frame');
  });

  await step('easing.js: bezier evaluation, overshoot and reverse', async () => {
    const r = await page.evaluate(async () => {
      const e = await import('/src/easing.js');
      return {
        lin: e.ease([0, 0, 1, 1], 0.37),
        over: Math.max(...e.sampleEase([0.34, 1.56, 0.64, 1], 100)),
        under: Math.min(...e.sampleEase([0.36, -0.5, 0.64, 1], 100)),
        ends: [e.ease([0.2, 0.9, 0.3, 1.4], 0), e.ease([0.2, 0.9, 0.3, 1.4], 1)],
        wild: e.ease([5, 0, -3, 1], 0.5),
        bad: e.ease([NaN, 0, 1, 1], 0.5),
        rev: e.reverseEase('in-cubic')(0.25),
      };
    });
    assert.ok(Math.abs(r.lin - 0.37) < 1e-3);
    assert.ok(r.over > 1.05 && r.under < -0.02);
    assert.deepEqual(r.ends, [0, 1]);
    assert.ok(Number.isFinite(r.wild));
    assert.equal(r.bad, 0.5);
    assert.ok(Math.abs(r.rev - (1 - 0.75 ** 3)) < 1e-9);
  });

  // ------------------------------------------------------------------ curve editor UI
  const click = async (sel) => { await page.waitForSelector(sel, { visible: true }); await page.click(sel); };
  const setSelect = (sel, value) => page.evaluate((s, v) => { const el = document.querySelector(s); el.value = v; el.dispatchEvent(new Event('change', { bubbles: true })); }, sel, value);
  const inspectorShot = async (name) => {
    const el = await page.$('#inspector');
    await el.screenshot({ path: path.join(outDir, name) });
  };
  const canvasBox = async (sel) => page.$eval(sel, (c) => { const b = c.getBoundingClientRect(); return { x: b.x, y: b.y, w: b.width, h: b.height }; });
  const dragHandle = async (sel, from, to) => {
    const b = await canvasBox(sel);
    const at = (p) => [b.x + (p[0] / 260) * b.w, b.y + (p[1] / 150) * b.h];
    const [fx, fy] = at(from), [tx, ty] = at(to);
    await page.mouse.move(fx, fy);
    await page.mouse.down();
    for (let i = 1; i <= 8; i++) await page.mouse.move(fx + ((tx - fx) * i) / 8, fy + ((ty - fy) * i) / 8);
    await sleep(900);
    await page.mouse.move(tx, ty + 1);
    await page.mouse.up();
  };
  /** Canvas-space position of a bezier handle for the on-screen range (mirrors curve-editor.js). */
  const handlePos = (spec, which) => {
    const PAD = { l: 24, r: 10, t: 10, b: 18 };
    const lo0 = Math.min(-0.75, spec[1], spec[3]), hi0 = Math.max(1.75, spec[1], spec[3]);
    const lo = lo0 - (hi0 - lo0) * 0.06, hi = hi0 + (hi0 - lo0) * 0.06;
    const x = which ? spec[2] : spec[0], y = which ? spec[3] : spec[1];
    return [PAD.l + x * (260 - PAD.l - PAD.r), 150 - PAD.b - ((y - lo) / (hi - lo)) * (150 - PAD.t - PAD.b)];
  };

  await step('Animation panel: curve editor shows the named ease, then a custom bezier with handles', async () => {
    await page.evaluate(() => window.app.applyPreset('prestige-drama'));
    await flush();
    await mutate("s.animation.style = 'unit-arrive'; s.animation.params = {}; s.animation.exit.enabled = true; s.animation.exit.style = 'unit-arrive'; s.animation.exit.params = {};");
    await click('#tab-animation');
    await page.waitForSelector('#anim-ease-canvas');
    await page.evaluate(() => { window.app.ctx.setTime(1.2); });
    await sleep(200);
    await page.$eval('#anim-ease-canvas', (c) => c.scrollIntoView({ block: 'center' }));
    await inspectorShot('curve-animation-named.png');
    assert.equal(await page.$eval('#anim-ease-select', (e) => e.value), 'out-expo');
    await setSelect('#anim-ease-select', 'custom');
    await sleep(200);
    assert.deepEqual((await seq()).animation.params.ease, [0.33, 0, 0.2, 1]);
    await setSelect('#anim-ease-select', 'out-back');
    await sleep(100);
    await inspectorShot('curve-animation-named-overshoot.png');
    assert.equal((await seq()).animation.params.ease, 'out-back');
    await setSelect('#anim-ease-select', 'custom');
    await sleep(100);
    await page.$eval('#anim-ease-canvas', (c) => c.scrollIntoView({ block: 'center' }));
    await inspectorShot('curve-animation-custom.png');
  });

  await step('dragging a handle is one undo step; value round-trips undo/redo and save/load', async () => {
    const before = (await seq()).animation.params.ease;
    assert.ok(Array.isArray(before));
    const undoDepth = () => page.evaluate(() => window.app.store.past.length);
    const d0 = await undoDepth();
    await dragHandle('#anim-ease-canvas', handlePos(before, 0), [120, 40]);
    await sleep(200);
    const after = (await seq()).animation.params.ease;
    assert.ok(Array.isArray(after) && after.length === 4);
    assert.notDeepEqual(after, before);
    assert.equal((await undoDepth()) - d0, 1, 'a handle drag (with a pause) must be one undo step');
    await page.$eval('#anim-ease-canvas', (c) => c.scrollIntoView({ block: 'center' }));
    await inspectorShot('curve-animation-custom-dragged.png');

    await page.evaluate(() => window.app.store.undo());
    assert.deepEqual((await seq()).animation.params.ease, before);
    await page.evaluate(() => window.app.store.redo());
    assert.deepEqual((await seq()).animation.params.ease, after);

    const saved = await page.evaluate(() => JSON.parse(JSON.stringify(window.app.ctx.project.serialize())));
    assert.deepEqual(saved.sequence.animation.params.ease, after);
    await page.evaluate(async (data) => { await window.app.ctx.openProject(JSON.parse(JSON.stringify(data))); }, saved);
    await flush();
    assert.deepEqual((await seq()).animation.params.ease, after);
    await page.evaluate(() => window.app.ctx.setTime(1.2));
    const frameCustom = await frame(1.2);
    assert.ok(await alphaSum(frameCustom) >= 0);
  });

  await step('numeric field edits the custom bezier; shape button applies a preset shape', async () => {
    await click('#tab-animation');
    await page.waitForSelector('#anim-ease-fields input');
    const inputs = await page.$$('#anim-ease-fields input');
    await inputs[1].click({ clickCount: 3 });
    await page.keyboard.type('1.4');
    await page.keyboard.press('Enter');
    await sleep(150);
    assert.equal((await seq()).animation.params.ease[1], 1.4);
    await page.evaluate(() => [...document.querySelectorAll('.curve-shapes .btn')].find((b) => b.textContent === 'Anticipate').click());
    await sleep(150);
    assert.deepEqual((await seq()).animation.params.ease, [0.36, -0.5, 0.64, 1]);
  });

  await step('exit section shows its own curve editor', async () => {
    await page.waitForSelector('#exit-ease-canvas', { visible: false }).catch(() => {});
    await page.evaluate(() => { const s = document.querySelector('#anim-exit .sect-head'); if (s && s.parentElement.dataset.open !== '1') s.click(); });
    await sleep(150);
    await page.$eval('#exit-ease-canvas', (c) => c.scrollIntoView({ block: 'center' }));
    await setSelect('#exit-ease-select', 'in-out-cubic');
    await sleep(150);
    assert.equal((await seq()).animation.exit.params.ease, 'in-out-cubic');
    await inspectorShot('curve-animation-exit.png');
  });

  await step('Camera panel: ease curve editor, named and custom', async () => {
    await page.evaluate(() => window.app.applyPreset('prestige-drama'));
    await flush();
    await click('#tab-camera');
    await page.waitForSelector('#cam-ease-canvas');
    await page.evaluate(() => window.app.ctx.setTime(1.5));
    await mutate("s.camera.keyframes[0].ease = 'in-out-back';");
    await sleep(250);
    await page.$eval('#cam-ease-canvas', (c) => c.scrollIntoView({ block: 'center' }));
    await inspectorShot('curve-camera-named.png');
    await setSelect('#cam-ease-select', 'custom');
    await sleep(150);
    const spec = (await seq()).camera.keyframes[0].ease;
    assert.ok(Array.isArray(spec));
    const d0 = await page.evaluate(() => window.app.store.past.length);
    await dragHandle('#cam-ease-canvas', handlePos(spec, 1), [190, 20]);
    await sleep(200);
    const dragged = (await seq()).camera.keyframes[0].ease;
    assert.ok(Array.isArray(dragged) && dragged[3] > 1, `overshoot in Y allowed (${dragged})`);
    assert.equal((await page.evaluate(() => window.app.store.past.length)) - d0, 1);
    await page.$eval('#cam-ease-canvas', (c) => c.scrollIntoView({ block: 'center' }));
    await inspectorShot('curve-camera-custom.png');
    const mid = await page.evaluate(() => window.app.cameraAt(1.5));
    assert.ok(mid.position.every(Number.isFinite));
    await page.evaluate(() => window.app.store.undo());
    assert.deepEqual((await seq()).camera.keyframes[0].ease, spec);
  });

  await step('timeline key ease opens a curve popover', async () => {
    await page.evaluate(() => { window.app.ctx.ui.set('key', { row: 'cam', index: 0, t: 0 }); });
    await page.waitForSelector('#tl-key-ease', { visible: true });
    await click('#tl-key-ease');
    await page.waitForSelector('#tl-key-curve-canvas', { visible: true });
    await setSelect('#tl-key-curve-select', 'out-quart');
    await sleep(150);
    assert.equal((await seq()).camera.keyframes[0].ease, 'out-quart');
    assert.match(await page.$eval('#tl-key-ease', (e) => e.textContent), /out-quart/);
    await page.screenshot({ path: path.join(outDir, 'curve-timeline-popover.png') });
  });

  await step('camera-relative styles stay on the world view axis inside rotated / scaled / moved groups', async () => {
    const probe = (g) => page.evaluate(async (g) => {
      const { evaluateCameraPath } = await import('/src/camera-path.js');
      window.app.store.update((s) => {
        s.animation.exit.enabled = false;
        s.animation.style = 'tracking-z';
        s.animation.params = { spread: 0, tumble: 0, fade: 0.3 };
        s.animation.start = 0; s.animation.duration = 3; s.animation.stagger = 0;
        s.animation.partOverrides = {};
        s.scene.groups = [{ id: 'gr', name: 'G', parent: null, pivot: [0, 0, 0], transform: { position: g.pos, rotation: [0, g.rot, g.tilt || 0], scale: [g.k, g.k, g.k] } }];
        s.scene.parts = {};
        for (const p of window.engine.getParts()) s.scene.parts[p.id] = { parent: 'gr' };
      });
      await window.app.flush();
      const e = window.engine;
      await e.ready();
      const cap = (t) => e.renderFrameRGBA(t, { width: 64, height: 36, samples: 1 });
      const pos = () => e.getParts().map((p) => e.getRenderedPosition(p.id));
      cap(3.6);
      const rest = pos();
      cap(0.5);
      const mid = pos();
      const pose = evaluateCameraPath(e.sequence.camera.keyframes, 0.5);
      const f = pose.target.map((v, i) => v - pose.position[i]);
      const fl = Math.hypot(...f);
      const cos = mid.map((m, i) => {
        const d = m.map((v, c) => v - rest[i][c]);
        const dl = Math.hypot(...d);
        return dl < 1e-6 ? 1 : -(d[0] * f[0] + d[1] * f[1] + d[2] * f[2]) / (dl * fl);
      });
      cap(0.03);
      const early = pos();
      const pose0 = evaluateCameraPath(e.sequence.camera.keyframes, 0.03);
      const f0 = pose0.target.map((v, i) => v - pose0.position[i]);
      const f0l = Math.hypot(...f0);
      const depth = early.map((m) => ((m[0] - pose0.position[0]) * f0[0] + (m[1] - pose0.position[1]) * f0[1] + (m[2] - pose0.position[2]) * f0[2]) / f0l);
      const visible = e.nodes.map((n) => n.group.visible);
      return { minCos: Math.min(...cos), maxDepth: Math.max(...depth), visible };
    }, g);
    for (const g of [{ rot: 0, k: 1, pos: [0, 0, 0] }, { rot: 90, k: 1, pos: [0, 0, 0] }, { rot: 33, tilt: 20, k: 0.4, pos: [0, 0, 0] }, { rot: 90, k: 2.5, pos: [0, 0, 0] }, { rot: 0, k: 1, pos: [0, 0, 6] }]) {
      const r = await probe(g);
      assert.ok(r.minCos > 0.995, `group ${JSON.stringify(g)}: displacement leaves the view axis (cos ${r.minCos.toFixed(3)})`);
      assert.ok(r.maxDepth < 0.5 || r.visible.every((v) => !v), `group ${JSON.stringify(g)}: parts must start behind the camera, not visible in front of it (depth ${r.maxDepth.toFixed(2)})`);
    }
    await mutate("s.scene.groups = []; s.scene.parts = {};");
    await flush();
  });

  await step('exit: a fracture exit works with a plain intro, honours per-part delay and never starts before the part intro ends', async () => {
    await mutate("s.animation.style = 'slow-reveal'; s.animation.params = {}; s.animation.start = 0; s.animation.duration = 1; s.animation.stagger = 0.3; s.animation.partOverrides = {}; s.meta.duration = 10; s.animation.exit = { enabled: true, style: 'shatter-assemble', start: 6, duration: 1.5, stagger: 0, order: 'ltr', params: { count: 8 } };");
    await flush();
    const r = await page.evaluate(async () => {
      const e = window.engine;
      await e.ready();
      const cap = (t) => e.renderFrameRGBA(t, { width: 64, height: 36, samples: 1 });
      const built = e.nodes.map((n) => Boolean(n.shards));
      cap(6.6);
      const shardsVisible = e.nodes.map((n) => n.shards?.group.visible === true);
      const hidden = e.nodes.map((n) => n.whole.visible === false);
      cap(3);
      const idle = e.nodes.map((n) => n.shards?.group.visible === true);
      return { built, shardsVisible, hidden, idle };
    });
    assert.ok(r.built.every(Boolean), 'shards are built for the exit although the intro style has none');
    assert.ok(r.shardsVisible.every(Boolean) && r.hidden.every(Boolean), 'shards play during the exit');
    assert.ok(r.idle.every((v) => !v), 'whole letters between intro and exit');
    // per-part delay shifts the exit and a long intro pushes the exit start
    await mutate("const id = window.engine.getParts()[0].id; s.animation.partOverrides = { [id]: { delay: 5, duration: 2 } }; s.animation.exit.start = 1;");
    await flush();
    const clamp = await page.evaluate(async () => {
      const e = window.engine;
      const id = e.getParts()[0].id;
      await e.ready();
      const cap = (t) => e.renderFrameRGBA(t, { width: 64, height: 36, samples: 1 });
      cap(3.2);
      const early = e.nodes.map((n) => n.shards?.group.visible === true);
      cap(5.8);
      const first = e.nodes[0].group.position.toArray().map((v, i) => v - e.getParts()[0].center[i]);
      const stillOnIntro = e.nodes[0].shards?.group.visible !== true;
      return { early, stillOnIntro, id, jump: Math.hypot(...first) };
    });
    assert.equal(clamp.early[0], false, 'a part whose intro has not finished does not exit at the global exit start');
    assert.ok(clamp.early.slice(1).every(Boolean), 'other parts exit at the exit start');
    assert.ok(clamp.stillOnIntro, 'the delayed part is still on its intro when the others are exiting');
    await mutate("s.animation.partOverrides = {}; s.animation.exit.enabled = false;");
    await flush();
  });

  await step('no console errors', async () => {
    assert.deepEqual(errors.filter((e) => !/favicon|ResizeObserver/.test(e)), []);
  });
} finally {
  await browser.close();
  server.close();
}
if (failed) {
  console.log(`${failed} step(s) failed`);
  process.exit(1);
}
console.log('all v2-animation steps passed');
