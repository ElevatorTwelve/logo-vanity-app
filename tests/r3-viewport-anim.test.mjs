import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import puppeteer from 'puppeteer-core';
import { start } from '../server.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const outDir = path.join(root, 'tests', 'out', 'r3-viewport-anim');
fs.mkdirSync(outDir, { recursive: true });
const CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const PORT = Number(process.env.PORT || 4333);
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

try {
  const page = await browser.newPage();
  await page.setViewport({ width: 1600, height: 1000 });
  page.on('console', (m) => { if (['error', 'warning'].includes(m.type())) errors.push(`${m.type()}: ${m.text()}`); });
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
  await page.goto(`http://127.0.0.1:${PORT}`, { waitUntil: 'load' });
  await page.waitForSelector('#file-input', { visible: false });

  const shot = (name, clip) => page.screenshot({ path: path.join(outDir, `${name}.png`), clip });
  const run = (fn, ...args) => page.evaluate(fn, ...args);
  const seq = () => run(() => JSON.parse(JSON.stringify(window.app.store.state)));
  const flush = () => run(() => window.app.flush());
  const edit = (body, arg) => run((b, a) => { window.app.store.update((s) => new Function('s', 'a', b)(s, a)); }, body, arg ?? null);
  const click = async (sel) => { await page.waitForSelector(sel, { visible: true }); await page.click(sel); await sleep(120); };
  const camState = () => run(() => {
    const c = window.engine.freeCamera;
    c.updateMatrixWorld(true);
    const fwd = c.getWorldDirection(c.position.clone());
    const t = window.app.ctx.viewport.orbit.target;
    return { pos: c.position.toArray(), quat: c.quaternion.toArray(), fwd: fwd.toArray(), target: t.toArray(), dist: c.position.distanceTo(t), m: c.matrixWorld.elements.slice() };
  });
  const toScreen = (p) => run((pt) => {
    const vp = window.app.ctx.viewport;
    const cam = vp.activeCamera();
    cam.updateMatrixWorld(true);
    const v = new cam.position.constructor(...pt).project(cam);
    const r = vp.canvas.getBoundingClientRect();
    return { x: r.left + ((v.x + 1) / 2) * r.width, y: r.top + ((1 - v.y) / 2) * r.height };
  }, p);
  /** World bounding-box centre of the given objects as drawn now (independent of the viewport code). */
  const drawnCentre = (ids) => run((list) => {
    const V = window.engine.freeCamera.position.constructor;
    const lo = new V(Infinity, Infinity, Infinity), hi = new V(-Infinity, -Infinity, -Infinity);
    for (const item of window.engine.pickables()) {
      if (!list.includes(item.id)) continue;
      item.mesh.updateWorldMatrix(true, false);
      item.mesh.geometry.computeBoundingBox();
      const b = item.mesh.geometry.boundingBox;
      for (let i = 0; i < 8; i++) {
        const c = new V(i & 1 ? b.max.x : b.min.x, i & 2 ? b.max.y : b.min.y, i & 4 ? b.max.z : b.min.z).applyMatrix4(item.mesh.matrixWorld);
        lo.min(c); hi.max(c);
      }
    }
    return lo.add(hi).multiplyScalar(0.5).toArray();
  }, ids);
  const angleDeg = (a, b) => (Math.acos(Math.max(-1, Math.min(1, a[0] * b[0] + a[1] * b[1] + a[2] * b[2]))) * 180) / Math.PI;
  const canvasRect = () => run(() => { const r = window.app.ctx.viewport.canvas.getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height }; });
  /** Pose of every part at time t (viewport render): position, rotation, scale, opacity, visibility. */
  const poses = (t) => run((tt) => {
    window.engine.renderAt(tt);
    return window.engine.nodes.map((n) => ({ id: n.info.id, p: n.group.position.toArray(), r: [n.group.rotation.x, n.group.rotation.y, n.group.rotation.z], s: n.group.scale.toArray(), o: n.mats?.[0]?.opacity ?? 1, v: n.group.visible }));
  }, t);
  const samePoses = (a, b, msg, eps = 1e-6) => {
    assert.equal(a.length, b.length);
    a.forEach((x, i) => {
      for (const k of ['p', 'r', 's']) x[k].forEach((v, c) => near(v, b[i][k][c], eps, `${msg} part ${i} ${k}[${c}]`));
      near(x.o, b[i].o, eps, `${msg} part ${i} opacity`);
    });
  };
  const maxDiff = (a, b) => Math.max(...a.map((x, i) => Math.max(...['p', 'r', 's'].flatMap((k) => x[k].map((v, c) => Math.abs(v - b[i][k][c]))), Math.abs(x.o - b[i].o))));
  const setTime = (t) => run((tt) => window.app.ctx.setTime(tt), t);

  await run((s) => window.app.loadSvgText(s), SVG);
  await sleep(500);
  const parts = await run(() => window.engine.getParts().map((p) => ({ id: p.id, c: p.center.slice() })));
  assert.ok(parts.length >= 3, `the fixture has parts (${parts.length})`);
  const farthest = parts.reduce((a, b) => (Math.abs(b.c[0]) > Math.abs(a.c[0]) ? b : a));

  await run(() => window.app.applyPreset('hero-gold'));
  await flush();
  await edit('s.animation.start = -10; s.animation.stagger = 0;');
  await flush();
  await run(() => window.app.ctx.setView('perspective'));
  await sleep(300);

  // ------------------------------------------------------------ Goal 1: orbit around the selection
  const orbitDrag = async (dx, { button = 'alt', steps = 12, hold = false } = {}) => {
    const r = await canvasRect();
    const x = r.x + r.w * 0.5, y = r.y + r.h * 0.8;
    if (button === 'alt') await page.keyboard.down('Alt');
    await page.mouse.move(x, y);
    await page.mouse.down({ button: button === 'right' ? 'right' : 'left' });
    for (let i = 1; i <= steps; i++) { await page.mouse.move(x + (dx * i) / steps, y); await sleep(16); }
    if (!hold) {
      await page.mouse.up({ button: button === 'right' ? 'right' : 'left' });
      if (button === 'alt') await page.keyboard.up('Alt');
    }
    await sleep(80);
  };

  await step('G1a: orbit pivots on the selection centre with no jump at the start and the selection stays put through 90 degrees', async () => {
    await run((id) => { window.app.ctx.viewport.frameLogo(); window.app.ctx.scene.select([id]); }, farthest.id);
    await sleep(300);
    await shot('orbit-before');
    const centre = await drawnCentre([farthest.id]);
    const s0 = await toScreen(centre);
    const cam0 = await camState();
    const r = await canvasRect();
    // press only: nothing may move
    await page.keyboard.down('Alt');
    await page.mouse.move(r.x + r.w * 0.5, r.y + r.h * 0.8);
    await page.mouse.down();
    await sleep(80);
    const pressed = await camState();
    cam0.pos.forEach((v, i) => near(v, pressed.pos[i], 1e-7, 'camera position at press'));
    cam0.quat.forEach((v, i) => near(v, pressed.quat[i], 1e-7, 'camera rotation at press'));
    // first move frame: a tiny turn only
    await page.mouse.move(r.x + r.w * 0.5 + 1, r.y + r.h * 0.8);
    await sleep(60);
    const first = await camState();
    const posDelta = Math.hypot(...first.pos.map((v, i) => v - cam0.pos[i]));
    assert.ok(posDelta < 0.2, `camera moved ${posDelta.toFixed(4)} on the first orbit frame`);
    assert.ok(angleDeg(cam0.fwd, first.fwd) < 1, 'the view direction turned by under 1 degree on the first frame');
    const s1 = await toScreen(centre);
    assert.ok(Math.hypot(s1.x - s0.x, s1.y - s0.y) < 2, `selection moved ${Math.hypot(s1.x - s0.x, s1.y - s0.y).toFixed(2)} px on the first frame`);
    // a quarter turn: dx = clientHeight / 4 is 90 degrees
    const quarter = r.h / 4;
    const x0 = r.x + r.w * 0.5 + 1, y = r.y + r.h * 0.8;
    for (let i = 1; i <= 20; i++) { await page.mouse.move(x0 + (quarter * i) / 20, y); await sleep(16); }
    await sleep(100);
    const mid = await camState();
    const turned = angleDeg(cam0.fwd, mid.fwd);
    assert.ok(Math.abs(turned - 90) < 4, `the view turned ${turned.toFixed(1)} degrees`);
    const s2 = await toScreen(centre);
    assert.ok(Math.hypot(s2.x - s0.x, s2.y - s0.y) < 4, `selection moved ${Math.hypot(s2.x - s0.x, s2.y - s0.y).toFixed(2)} px through 90 degrees`);
    await shot('orbit-after');
    await page.mouse.up();
    await page.keyboard.up('Alt');
    await sleep(100);
    // after the gesture the pivot is back on the view axis at the old distance: the wheel zooms as before
    const end = await camState();
    near(end.dist, cam0.dist, 1e-5, 'pivot distance restored');
    const toTarget = end.target.map((v, i) => v - end.pos[i]);
    const len = Math.hypot(...toTarget);
    assert.ok(angleDeg(toTarget.map((v) => v / len), end.fwd) < 0.01, 'pivot is on the view axis');
    const r2 = await canvasRect();
    await page.mouse.move(r2.x + r2.w / 2, r2.y + r2.h / 2);
    await page.mouse.wheel({ deltaY: -400 });
    await sleep(150);
    const zoomed = await camState();
    assert.ok(zoomed.dist < end.dist - 0.1, 'the wheel still dollies toward the pivot');
    assert.equal(await run(() => window.app.ctx.ui.parts.size), 1, 'the selection survived the orbit');
  });

  await step('G1b: right-drag orbits around the selection too', async () => {
    await run((id) => { window.app.ctx.viewport.frameLogo(); window.app.ctx.scene.select([id]); }, farthest.id);
    await sleep(200);
    const centre = await drawnCentre([farthest.id]);
    const s0 = await toScreen(centre);
    const r = await canvasRect();
    await orbitDrag(-r.h / 6, { button: 'right' });
    const s1 = await toScreen(centre);
    assert.ok(Math.hypot(s1.x - s0.x, s1.y - s0.y) < 4, 'selection stays put under a right-drag orbit');
  });

  await step('G1c: the pivot is the transformed position at the current time (keyed move)', async () => {
    await run((id) => { window.app.ctx.viewport.frameLogo(); window.app.ctx.setTime(0); window.app.ctx.scene.select([id]); window.app.ctx.scene.setTransform([id], 'position', [3, 1.5, 0]); }, farthest.id);
    await sleep(300);
    const centre = await drawnCentre([farthest.id]);
    const rest = await run((id) => { const b = window.engine.partBox(id); return b.min.map((v, i) => (v + b.max[i]) / 2); }, farthest.id);
    [3, 1.5, 0].forEach((d, i) => near(centre[i], rest[i] + d, 0.01, `drawn centre axis ${i}`));
    const s0 = await toScreen(centre);
    const r = await canvasRect();
    await orbitDrag(r.h / 5);
    const s1 = await toScreen(centre);
    assert.ok(Math.hypot(s1.x - s0.x, s1.y - s0.y) < 4, 'the moved part is the pivot');
    await run((id) => window.app.ctx.scene.setTransform([id], 'position', [0, 0, 0]), farthest.id);
  });

  await step('G1d: with nothing selected an orbit turns about the old pivot', async () => {
    await run(() => { window.app.ctx.viewport.frameLogo(); window.app.ctx.scene.select([]); });
    await sleep(200);
    const before = await camState();
    const r = await canvasRect();
    await orbitDrag(r.h / 6);
    const after = await camState();
    before.target.forEach((v, i) => near(v, after.target[i], 1e-9, 'target unchanged'));
    near(before.dist, after.dist, 1e-5, 'radius kept');
    assert.ok(angleDeg(before.fwd, after.fwd) > 20, 'the view turned');
  });

  await step('G1f: a hidden (shy) selection is still the orbit pivot', async () => {
    await run((id) => { window.app.ctx.viewport.frameLogo(); window.app.ctx.scene.select([id]); }, farthest.id);
    await sleep(200);
    const centre = await drawnCentre([farthest.id]);
    await run(() => window.app.ctx.scene.toggleShy());
    await flush();
    await sleep(300);
    const s0 = await toScreen(centre);
    const r = await canvasRect();
    await orbitDrag(r.h / 6);
    const s1 = await toScreen(centre);
    assert.ok(Math.hypot(s1.x - s0.x, s1.y - s0.y) < 4, `the hidden part stays put (${Math.hypot(s1.x - s0.x, s1.y - s0.y).toFixed(1)} px)`);
    await run(() => window.app.ctx.scene.showAll());
    await flush();
  });

  await step('G1g: Shift + right-drag pans the view even with a selection', async () => {
    await run((id) => { window.app.ctx.viewport.frameLogo(); window.app.ctx.scene.select([id]); }, farthest.id);
    await sleep(200);
    const before = await camState();
    const r = await canvasRect();
    await page.keyboard.down('Shift');
    await page.mouse.move(r.x + r.w * 0.5, r.y + r.h * 0.5);
    await page.mouse.down({ button: 'right' });
    for (let i = 1; i <= 10; i++) { await page.mouse.move(r.x + r.w * 0.5 + i * 15, r.y + r.h * 0.5); await sleep(16); }
    await page.mouse.up({ button: 'right' });
    await page.keyboard.up('Shift');
    await sleep(100);
    const after = await camState();
    assert.ok(Math.hypot(...after.pos.map((v, i) => v - before.pos[i])) > 0.1, 'the camera moved sideways');
    assert.ok(angleDeg(before.fwd, after.fwd) < 0.01, 'the view direction is unchanged');
  });

  await step('G1e: a middle-drag pan keeps the view direction', async () => {
    await run((id) => { window.app.ctx.viewport.frameLogo(); window.app.ctx.scene.select([id]); }, farthest.id);
    await sleep(200);
    const before = await camState();
    const r = await canvasRect();
    await page.mouse.move(r.x + r.w / 2, r.y + r.h / 2);
    await page.mouse.down({ button: 'middle' });
    await page.mouse.move(r.x + r.w / 2 + 60, r.y + r.h / 2 + 30, { steps: 6 });
    await page.mouse.up({ button: 'middle' });
    await sleep(100);
    const after = await camState();
    near(angleDeg(before.fwd, after.fwd), 0, 1e-3, 'a pan keeps the direction');
    assert.ok(Math.hypot(...after.pos.map((v, i) => v - before.pos[i])) > 0.1, 'a pan moved the camera');
  });

  // ------------------------------------------------------------ Goal 2: Cmd+0
  const hotkey0 = async () => {
    await run(() => {
      window.__prevented = null;
      if (!window.__watch0) { window.__watch0 = true; window.addEventListener('keydown', (e) => { if (e.key === '0') window.__prevented = e.defaultPrevented; }); }
    });
    await page.keyboard.down('Meta');
    await page.keyboard.press('Digit0');
    await page.keyboard.up('Meta');
    await sleep(150);
    return run(() => window.__prevented);
  };

  await step('G2a: Cmd+0 restores the default Perspective camera after orbit, pan and zoom and blocks the browser zoom', async () => {
    await run(() => { window.app.ctx.setView('perspective'); window.app.ctx.scene.select([]); window.app.ctx.viewport.frameLogo(); });
    await sleep(200);
    const def = await camState();
    const r = await canvasRect();
    await orbitDrag(r.h / 4);
    await page.mouse.move(r.x + r.w / 2, r.y + r.h / 2);
    await page.mouse.down({ button: 'middle' });
    await page.mouse.move(r.x + r.w / 2 + 80, r.y + r.h / 2 - 40, { steps: 6 });
    await page.mouse.up({ button: 'middle' });
    await page.mouse.wheel({ deltaY: -500 });
    await sleep(150);
    const moved = await camState();
    assert.ok(Math.hypot(...moved.pos.map((v, i) => v - def.pos[i])) > 1, 'the camera was moved away');
    const prevented = await hotkey0();
    assert.equal(prevented, true, 'keydown was defaultPrevented');
    const back = await camState();
    for (let i = 0; i < 16; i++) near(back.m[i], def.m[i], 1e-6, `matrix[${i}]`);
    back.target.forEach((v, i) => near(v, def.target[i], 1e-9, 'target'));
  });

  await step('G2b: Cmd+0 in a flat view re-fits that view only; in the Camera view it does nothing and is not blocked; in a text field it is left to the browser', async () => {
    await run(() => window.app.ctx.setView('top'));
    await sleep(250);
    const o0 = await run(() => { const o = window.app.ctx.viewport.ortho; return { top: o.top, pos: o.position.toArray() }; });
    const r = await canvasRect();
    await page.mouse.move(r.x + r.w / 2, r.y + r.h / 2);
    await page.mouse.wheel({ deltaY: -600 });
    await page.mouse.down({ button: 'right' });
    await page.mouse.move(r.x + r.w / 2 + 70, r.y + r.h / 2 + 20, { steps: 5 });
    await page.mouse.up({ button: 'right' });
    await sleep(150);
    const o1 = await run(() => { const o = window.app.ctx.viewport.ortho; return { top: o.top, pos: o.position.toArray() }; });
    assert.ok(o1.top < o0.top * 0.9, 'the flat view zoomed');
    const free0 = await camState();
    assert.equal(await hotkey0(), true);
    const o2 = await run(() => { const o = window.app.ctx.viewport.ortho; return { top: o.top, pos: o.position.toArray() }; });
    near(o2.top, o0.top, 1e-6, 'zoom reset');
    o0.pos.forEach((v, i) => near(v, o2.pos[i], 1e-6, 'pan reset'));
    assert.equal(await run(() => window.app.ctx.ui.viewKind), 'top', 'the view did not switch');
    const free1 = await camState();
    free0.m.forEach((v, i) => near(v, free1.m[i], 1e-9, 'the Perspective camera was not touched'));
    await run(() => window.app.ctx.setView('camera'));
    await sleep(200);
    const shotBefore = await run(() => JSON.stringify(window.app.store.state.camera));
    assert.equal(await hotkey0(), false, 'does nothing in the Camera view, so the browser zoom reset is left alone');
    assert.equal(await run(() => window.app.ctx.ui.viewKind), 'camera');
    assert.equal(await run(() => JSON.stringify(window.app.store.state.camera)), shotBefore, 'the shot camera is untouched');
    await run(() => window.app.ctx.setView('perspective'));
    await sleep(200);
    await run(() => { const i = document.createElement('input'); i.type = 'text'; i.id = 'tmp-field'; document.body.append(i); i.focus(); });
    assert.equal(await hotkey0(), false, 'a text field keeps Cmd+0');
    await run(() => document.getElementById('tmp-field').remove());
  });

  await step('G2c: the view menu lists "Reset view" with the shortcut and it works', async () => {
    await click('#vp-view-btn');
    const label = await run(() => document.getElementById('vp-reset-view').textContent);
    assert.ok(/Reset view/.test(label) && /(\u23180|Ctrl\+0)/.test(label), label);
    await shot('view-menu');
    const r = await canvasRect();
    await orbitDrag(r.h / 6);
    await click('#vp-view-btn');
    const before = await camState();
    await click('#vp-reset-view');
    const after = await camState();
    assert.ok(Math.hypot(...after.pos.map((v, i) => v - before.pos[i])) > 0.1, 'the menu item reset the view');
    const def = await run(() => { window.app.ctx.viewport.frameLogo(); const c = window.engine.freeCamera; c.updateMatrixWorld(true); return c.matrixWorld.elements.slice(); });
    for (let i = 0; i < 16; i++) near(after.m[i], def[i], 1e-6, `matrix[${i}]`);
  });

  // ------------------------------------------------------------ Goal 3: animation keys
    const prep = async (style = 'unit-arrive', extra = '') => {
    await run(() => { window.app.ctx.setView('perspective'); window.app.ctx.scene.select([]); });
    await edit(`s.animation.style = a; s.animation.params = {}; s.animation.paramTracks = {}; s.animation.progressTrack = []; s.animation.partOverrides = {}; s.animation.exit.enabled = false; s.animation.exit.progressTrack = []; s.animation.exit.paramTracks = {}; s.animation.start = 0; s.animation.duration = 1.5; s.animation.stagger = 0; s.animation.order = 'ltr'; ${extra}`, style);
    await flush();
  };

  await step('G3a: global progress keys at 0, 0.5 and 1 give the poses of the clock at those progress values; hold and reverse work', async () => {
    await prep('unit-arrive');
    await run(() => window.app.ctx.showTab('animation'));
    const clock = {};
    for (const p of [0, 0.25, 0.5, 1]) clock[p] = await poses(p * 1.5);
    assert.ok(maxDiff(clock[0], clock[1]) > 0.5, 'the style really moves');
    // progress 0 at t 0, 0.5 at t 1 (held to t 2), 1 at t 3, back to 0 at t 5
    await edit(`s.animation.progressTrack = [
      { t: 0, v: 0, interp: 'linear' }, { t: 1, v: 0.5, interp: 'linear' }, { t: 2, v: 0.5, interp: 'linear' },
      { t: 3, v: 1, interp: 'linear' }, { t: 4, v: 1, interp: 'linear' }, { t: 5, v: 0, interp: 'linear' }];`);
    await flush();
    samePoses(await poses(0), clock[0], 'P=0 at t=0');
    samePoses(await poses(1), clock[0.5], 'P=0.5 at t=1');
    samePoses(await poses(1.5), clock[0.5], 'hold at t=1.5');
    samePoses(await poses(2), clock[0.5], 'hold ends at t=2');
    samePoses(await poses(3), clock[1], 'P=1 at t=3');
    samePoses(await poses(4), clock[1], 'P=1 held at t=4');
    samePoses(await poses(4.5), clock[0.5], 'reversing: P=0.5 at t=4.5');
    samePoses(await poses(5), clock[0], 'reversed fully at t=5');
    samePoses(await poses(0.5), clock[0.25], 'P=0.25 at t=0.5 (linear between keys)');
  });

  await step('G3b: with stagger the keyed progress spreads across the parts: 0 = none started, 1 = all arrived', async () => {
    await prep('unit-arrive', 's.animation.stagger = 0.3;');
    const rest = await poses(10);
    await edit(`s.animation.progressTrack = [{ t: 0, v: 0, interp: 'linear' }, { t: 2, v: 1, interp: 'linear' }];`);
    await flush();
    samePoses(await poses(2), rest, 'P=1 shows every part arrived');
    const start = await poses(0);
    assert.ok(start.every((p) => p.o < 0.01 || !p.v), 'P=0 shows nothing arrived');
    const mid = await poses(0.5);
    assert.ok(mid.some((p) => p.o > 0.99) && mid.some((p) => p.o < 0.99), `at P=0.25 the first parts are in and the last are not (${mid.map((p) => p.o.toFixed(2))})`);
    await edit('s.animation.stagger = 0;');
  });

  await step('G3c: keyed style params (distance) match the same static value at that time; timing params are not keyable', async () => {
    await prep('unit-arrive', "s.animation.params = { distance: 10, ease: 'linear', fade: 0.01 };");
    const t = 0.6;
    await edit("s.animation.params.distance = 24;");
    await flush();
    const ref = await poses(t);
    await edit(`s.animation.params.distance = 10; s.animation.paramTracks = { distance: [{ t: 0, v: 10, interp: 'linear' }, { t: 1.2, v: 38, interp: 'linear' }] };`);
    await flush();
    samePoses(await poses(t), ref, 'distance 10 -> 38 is 24 at t=0.6');
    const table = await run(async () => (await import('/src/animations.js')).listAnimations().map((s) => [s.id, s.keyable, Object.keys(s.defaults)]));
    for (const [id, k, defaults] of table) {
      for (const name of k) assert.ok(defaults.includes(name), `${id}: ${name} is a real param`);
      for (const name of ['fade', 'ease', 'direction', 'count', 'bounces', 'rate', 'height', 'restitution', 'healAt', 'settle', 'delaySpread', 'startOn', 'mode', 'heatTime']) assert.ok(!k.includes(name), `${id}: ${name} stays un-keyed`);
    }
    assert.ok(table.filter(([, k]) => k.length).length >= 15, 'nearly every style has keyable amounts');
  });

  await step('G3d: a keyed exit progress drives the exit; without it the exit keeps playing by the clock, also over a hand-timed intro', async () => {
    await prep('unit-arrive', "s.animation.exit.enabled = true; s.animation.exit.style = 'unit-arrive'; s.animation.exit.start = 5; s.animation.exit.duration = 1.4; s.animation.exit.params = {};");
    const rest = await poses(3);
    const gone = await poses(10);
    assert.ok(maxDiff(rest, gone) > 0.5, 'the exit moves the parts');
    const halfClock = await poses(5 + 0.7);
    const halfClockLate = await poses(6);
    await edit(`s.animation.exit.progressTrack = [{ t: 0, v: 0, interp: 'linear' }, { t: 2, v: 0.5, interp: 'linear' }, { t: 3, v: 0.5, interp: 'linear' }, { t: 4, v: 1, interp: 'linear' }];`);
    await flush();
    samePoses(await poses(3), halfClock, 'exit progress 0.5 = the clock pose halfway through the exit');
    samePoses(await poses(4.5), gone, 'exit progress 1 = every part gone');
    await edit(`s.animation.exit.progressTrack = []; s.animation.progressTrack = [{ t: 0, v: 0, interp: 'linear' }, { t: 1, v: 1, interp: 'linear' }];`);
    await flush();
    samePoses(await poses(3), rest, 'a hand-timed intro stays in place before the exit start');
    samePoses(await poses(6), halfClockLate, 'without exit keys the clock exit plays over the hand-timed intro');
    samePoses(await poses(10), gone, 'and the parts are gone after the exit');
    await edit(`s.animation.progressTrack = []; s.animation.partOverrides = { '${parts[0].id}': { progressTrack: [{ t: 0, v: 1, interp: 'linear' }, { t: 1, v: 1, interp: 'linear' }] } };`);
    await flush();
    const own = await poses(10);
    assert.ok(own[0].o < 0.01 || !own[0].v, 'a part with its own progress track still exits by the clock');
    await edit('s.animation.partOverrides = {};');
  });

  await step('G4: a camera following a deleted part ignores it; a list deleting every part is ignored', async () => {
    await prep('unit-arrive');
    const a = parts[0].id;
    await edit(`s.camera.follow = { id: '${a}', offset: [0, 0, 0] }; s.scene.deletedParts = ['${a}'];`);
    await flush();
    const followed = await run(() => window.engine.shotPose(0));
    await edit('s.camera.follow = null; s.scene.deletedParts = [];');
    await flush();
    const free = await run(() => window.engine.shotPose(0));
    assert.deepEqual(followed.target.map((v) => +v.toFixed(4)), free.target.map((v) => +v.toFixed(4)), 'follow of a deleted part leaves the target alone');
    await edit(`s.scene.deletedParts = ${JSON.stringify(parts.map((p) => p.id))};`);
    await flush();
    assert.equal(await run(() => window.engine.getParts().length), parts.length, 'the engine ignores a list that deletes every part');
    assert.deepEqual(await run(() => window.engine.getSequence().scene.deletedParts), [], 'the engine trims the list');
    await edit('s.scene.deletedParts = [];');
  });

  await step('G3e: per-part progress affects only the selected parts', async () => {
    await prep('unit-arrive');
    const [a, b] = [parts[0].id, parts[1].id];
    const clockHalf = await poses(0.75);
    const idx = (id) => parts.findIndex((p) => p.id === id);
    await run((id) => { window.app.ctx.scene.select([id]); window.app.ctx.showTab('animation'); window.app.ctx.setTime(0); }, a);
    await sleep(300);
    await click('#anim-ov-reset');
    await run(() => window.app.ctx.setTime(0));
    // key through the real diamond: first key at t = 0 holds the clock value
    await page.waitForSelector('#anim-ov .keybtn', { visible: true });
    await page.click('#anim-ov .keybtn');
    await sleep(150);
    await run(() => window.app.ctx.setTime(2));
    await run((id) => window.app.ctx.setProp(`pprog:${id}`, 0.5), a);
    await flush();
    const s = await seq();
    assert.equal(s.animation.partOverrides[a].progressTrack.length, 2, 'two keys on the part');
    assert.equal(s.animation.partOverrides[b], undefined, 'the other part has no override');
    const at = await poses(2);
    near(maxDiff([at[idx(a)]], [clockHalf[idx(a)]]), 0, 1e-6, 'selected part sits at progress 0.5');
    // the other parts keep following the clock
    const others = at.filter((_, i) => i !== idx(a)), ref = (await poses(2)).filter((_, i) => i !== idx(a));
    samePoses(others, ref, 'unselected parts follow the clock');
    await edit('s.animation.partOverrides = {};');
    await flush();
    const clockAt2 = await poses(2);
    await edit(`s.animation.partOverrides['${a}'] = { progressTrack: [{ t: 0, v: 0, interp: 'linear' }, { t: 2, v: 0.5, interp: 'linear' }] };`);
    await flush();
    const keyedAt2 = await poses(2);
    samePoses(keyedAt2.filter((_, i) => i !== idx(a)), clockAt2.filter((_, i) => i !== idx(a)), 'other parts are exactly the clock poses');
    assert.ok(maxDiff([keyedAt2[idx(a)]], [clockAt2[idx(a)]]) > 1e-3, 'the keyed part differs from the clock');
  });

  await step('G3f: the Animation tab shows key diamonds, the Selection section, the blue dot and Reset to inherited', async () => {
    await prep('unit-arrive');
    const [a] = [parts[0].id];
    await run((id) => { window.app.ctx.scene.select([id]); window.app.ctx.showTab('animation'); window.app.ctx.setTime(0.5); }, a);
    await sleep(400);
    const diamonds = await run(() => [...document.querySelectorAll('#anim-style-sec .keybtn')].length);
    assert.ok(diamonds >= 3, `style params have diamonds (${diamonds})`);
    assert.ok(await run(() => !!document.querySelector('#anim-timing .keybtn')), 'the progress control has a diamond');
    const selHead = await run(() => document.querySelector('#anim-ov')?.closest('.sect')?.querySelector('.sect-head')?.textContent || document.querySelector('#anim-ov')?.textContent || '');
    assert.ok(/Selection/.test(selHead), selHead);
    assert.equal(await run(() => [...document.querySelectorAll('#anim-ov .ovr-dot')].filter((d) => !d.hidden).length), 0, 'no override yet, no dot');
    // delay offset override shows the blue dot
    await run(() => { const i = [...document.querySelectorAll('#anim-ov .row')].find((r) => r.textContent.startsWith('Delay offset')).querySelector('input'); i.focus(); i.value = '0.4'; i.dispatchEvent(new Event('input', { bubbles: true })); i.dispatchEvent(new Event('change', { bubbles: true })); i.blur(); });
    await sleep(250);
    assert.equal((await seq()).animation.partOverrides[a].delay, 0.4);
    assert.equal(await run(() => [...document.querySelectorAll('#anim-ov .ovr-dot')].filter((d) => !d.hidden).length), 1, 'one blue dot');
    // progress key on the selection
    await click('#anim-ov .keybtn');
    assert.equal((await seq()).animation.partOverrides[a].progressTrack.length, 1);
    assert.equal(await run(() => [...document.querySelectorAll('#anim-ov .ovr-dot')].filter((d) => !d.hidden).length), 2, 'delay and progress are marked');
    // a style-param key through the real diamond
    await click('#anim-style-sec .keybtn');
    assert.ok(Object.keys((await seq()).animation.paramTracks).length === 1, 'a style param got a track');
    await shot('animation-tab-selection');
    await click('#anim-ov-reset');
    const s = await seq();
    assert.equal(s.animation.partOverrides[a], undefined, 'Reset to inherited cleared the override and the progress key');
    assert.equal(await run(() => [...document.querySelectorAll('#anim-ov .ovr-dot')].filter((d) => !d.hidden).length), 0);
  });

  await step('G3f2: the Exit section says the exit still plays by the clock', async () => {
    await run(() => { window.app.ctx.edit((x) => { x.animation.exit.enabled = true; }); window.app.ctx.showTab('animation'); });
    await sleep(350);
    await run(() => { const d = document.querySelector('#anim-exit'); if (d && 'open' in d) d.open = true; });
    const text = await run(() => document.querySelector('#anim-exit')?.textContent || '');
    assert.ok(text.includes('The exit still plays by the clock.'), 'new hint');
    assert.equal(text.includes('plays only if it has progress keys'), false, 'old hint is gone');
    await run(() => window.app.ctx.edit((x) => { x.animation.exit.enabled = false; }));
  });

  await step('G3g: the keys are tracks on the timeline, the curve editor opens, undo works', async () => {
    await prep('unit-arrive');
    await run((id) => { window.app.ctx.scene.select([id]); window.app.ctx.showTab('animation'); window.app.ctx.setTime(0); }, parts[1].id);
    await sleep(300);
    await click('#anim-timing .keybtn');
    await run(() => window.app.ctx.setTime(1.5));
    await run(() => window.app.ctx.setProp('anim:progress', 1));
    await click('#anim-ov .keybtn');
    await click('#anim-style-sec .keybtn');
    await flush();
    const rows = await run(() => [...document.querySelectorAll('.tl-lane')].map((l) => l.dataset.row));
    assert.ok(rows.includes('anim:progress'), rows.join());
    assert.ok(rows.some((r) => r.startsWith('pprog:')), rows.join());
    assert.ok(rows.some((r) => r.startsWith('anim:p:')), rows.join());
    await run(() => document.querySelector('.tkey[data-row="anim:progress"]')?.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0 })));
    await sleep(150);
    await run(() => window.dispatchEvent(new PointerEvent('pointerup', { bubbles: true })));
    await click('#tl-key-ease');
    assert.ok(await run(() => !document.querySelector('.curve-pop').hidden), 'the curve editor popover opened');
    await shot('timeline-tracks');
    await run(() => document.getElementById('tl-key-ease').click());
    const keys = async () => { const q = await seq(); return [q.animation.progressTrack.length, Object.keys(q.animation.paramTracks).length]; };
    assert.deepEqual(await keys(), [2, 1]);
    await run(() => window.app.store.undo());
    assert.deepEqual(await keys(), [2, 0], 'undo took back the last key (the style param)');
    await run(() => window.app.store.undo());
    await run(() => window.app.store.undo());
    assert.deepEqual(await keys(), [1, 0], 'undo takes back progress keys one by one');
    await run(() => { window.app.store.redo(); window.app.store.redo(); window.app.store.redo(); });
    assert.deepEqual(await keys(), [2, 1], 'redo brings them back');
  });

  await step('G3h: export frames equal the viewport frames at a keyed time', async () => {
    await prep('unit-arrive');
    await edit(`s.animation.progressTrack = [{ t: 0, v: 0, interp: 'linear' }, { t: 2, v: 0.5, interp: 'linear' }, { t: 3, v: 0.5, interp: 'linear' }];
      s.animation.paramTracks = { distance: [{ t: 0, v: 10, interp: 'linear' }, { t: 3, v: 20, interp: 'linear' }] };
      s.animation.partOverrides['${parts[0].id}'] = { progressTrack: [{ t: 0, v: 1, interp: 'linear' }, { t: 3, v: 0, interp: 'linear' }] };`);
    await flush();
    const t = 1.3;
    const view = await poses(t);
    const exported = await run((tt) => {
      window.engine.renderFrameRGBA(tt, { width: 320, height: 180, samples: 1, shutter: 0 });
      return window.engine.nodes.map((n) => ({ id: n.info.id, p: n.group.position.toArray(), r: [n.group.rotation.x, n.group.rotation.y, n.group.rotation.z], s: n.group.scale.toArray(), o: n.mats?.[0]?.opacity ?? 1, v: n.group.visible }));
    }, t);
    samePoses(view, exported, 'export pose = viewport pose');
    const a = await run(async (tt) => { const u = await window.app.captureFramePNG(tt, { width: 320, height: 180, samples: 1 }); return u.length; }, t);
    const b = await run(async (tt) => { const u = await window.app.captureFramePNG(tt, { width: 320, height: 180, samples: 1 }); return u.length; }, t);
    assert.equal(a, b);
    const frameKeyed = await run(async (tt) => window.app.captureFramePNG(tt, { width: 320, height: 180, samples: 1 }), t);
    await edit('s.animation.progressTrack = []; s.animation.paramTracks = {}; s.animation.partOverrides = {};');
    await flush();
    const frameClock = await run(async (tt) => window.app.captureFramePNG(tt, { width: 320, height: 180, samples: 1 }), t);
    assert.notEqual(frameKeyed, frameClock, 'the keyed frame differs from the clock frame');
  });

  await step('G3i: preset apply leaves no progress tracks; the new animation plays normally', async () => {
    await prep('unit-arrive');
    await edit(`s.animation.progressTrack = [{ t: 0, v: 0 }, { t: 4, v: 0 }]; s.animation.exit.progressTrack = [{ t: 0, v: 0 }];
      s.animation.partOverrides['${parts[0].id}'] = { progressTrack: [{ t: 0, v: 0 }], delay: 0.3 };`);
    await flush();
    await run(() => window.app.applyPreset('prestige-drama'));
    await flush();
    const s = await seq();
    assert.equal(s.animation.progressTrack.length, 0);
    assert.equal(s.animation.exit.progressTrack.length, 0);
    for (const o of Object.values(s.animation.partOverrides)) assert.ok(!o.progressTrack, 'no per-part progress track survived');
    assert.equal(s.animation.partOverrides[parts[0].id]?.delay, 0.3, 'the user delay offset is kept');
    const rows = await run(() => [...document.querySelectorAll('.tl-lane')].map((l) => l.dataset.row));
    assert.ok(!rows.some((r) => /progress|^pprog:|^anim:p:|^exit:p:/.test(r)), rows.join());
    assert.ok(await run(() => [...document.querySelectorAll('#toasts .toast')].some((t) => /Progress keys were removed/.test(t.textContent))), 'a hint tells the user');
    // the animation is not frozen: poses at the start differ from poses at the end
    const early = await poses(0.3), late = await poses(8);
    assert.ok(maxDiff(early, late) > 0.3, 'the new animation moves');
  });

  await step('G3j: save and load round trip keeps every animation key and the poses', async () => {
    await prep('unit-arrive');
    await edit(`s.animation.progressTrack = [{ t: 0, v: 0, interp: 'linear' }, { t: 2, v: 1, interp: 'smooth', ease: 'out-expo' }];
      s.animation.paramTracks = { yaw: [{ t: 0, v: 0.1, interp: 'linear' }, { t: 2, v: 0.9, interp: 'linear' }] };
      s.animation.exit.enabled = true; s.animation.exit.progressTrack = [{ t: 3, v: 0 }, { t: 4, v: 1 }];
      s.animation.exit.paramTracks = { spread: [{ t: 3, v: 0.5 }, { t: 4, v: 0.9 }] };
      s.animation.partOverrides['${parts[1].id}'] = { progressTrack: [{ t: 0, v: 0, interp: 'linear' }, { t: 2, v: 1, interp: 'linear' }] };`);
    await flush();
    const before = await seq();
    const poseBefore = await poses(1.1);
    const saved = await run(() => JSON.parse(JSON.stringify(window.app.ctx.project.serialize())));
    await run(() => window.app.applyPreset('prestige-drama'));
    await flush();
    await run(async (data) => { await window.app.ctx.openProject(JSON.parse(JSON.stringify(data))); }, saved);
    await flush();
    const after = await seq();
    assert.deepEqual(after.animation.progressTrack, before.animation.progressTrack);
    assert.deepEqual(after.animation.paramTracks, before.animation.paramTracks);
    assert.deepEqual(after.animation.exit.progressTrack, before.animation.exit.progressTrack);
    assert.deepEqual(after.animation.exit.paramTracks, before.animation.exit.paramTracks);
    assert.deepEqual(after.animation.partOverrides[parts[1].id].progressTrack, before.animation.partOverrides[parts[1].id].progressTrack);
    samePoses(await poses(1.1), poseBefore, 'poses after load');
    // a hand-edited file cannot put junk into the tracks
    const dirty = JSON.parse(JSON.stringify(saved));
    dirty.sequence.animation.progressTrack = [{ t: 'x', v: 1 }, { t: 1, v: null }, { t: 2, v: 0.5 }];
    dirty.sequence.animation.paramTracks = { __proto__x: [{ t: 0, v: 1 }], distance: 'nope' };
    await run(async (data) => { await window.app.ctx.openProject(data); }, dirty);
    await flush();
    const clean = await seq();
    assert.deepEqual(clean.animation.progressTrack, [{ t: 2, v: 0.5 }]);
    assert.ok(!('distance' in clean.animation.paramTracks));
  });

  await step('G3k: pictures of the Animation tab and the timeline', async () => {
    await prep('unit-arrive');
    await run(() => window.app.applyPreset('hero-gold'));
    await flush();
    await edit(`s.animation.start = 0; s.animation.stagger = 0.15; s.animation.exit.enabled = true; s.animation.exit.start = null;
      s.animation.progressTrack = [{ t: 0, v: 0, interp: 'linear' }, { t: 2, v: 0.6, interp: 'linear' }, { t: 3, v: 0.6, interp: 'linear' }, { t: 4.5, v: 1, interp: 'smooth' }];
      s.animation.paramTracks = { distance: [{ t: 0, v: 10, interp: 'smooth' }, { t: 3, v: 16, interp: 'smooth' }] };
      s.animation.exit.progressTrack = [{ t: 6, v: 0, interp: 'linear' }, { t: 7.5, v: 1, interp: 'linear' }];
      s.animation.partOverrides['${parts[1].id}'] = { delay: 0.4, progressTrack: [{ t: 0, v: 0, interp: 'linear' }, { t: 3.5, v: 1, interp: 'smooth' }] };`);
    await run((id) => { window.app.ctx.scene.select([id]); window.app.ctx.showTab('animation'); window.app.ctx.setTime(2); }, parts[1].id);
    await sleep(500);
    await shot('animation-tab-final');
    await run(() => { document.querySelector('#anim-ov')?.scrollIntoView({ block: 'start' }); });
    await sleep(200);
    await shot('animation-tab-selection-section');
    await run(() => { document.getElementById('toasts')?.replaceChildren(); document.querySelector('.tl-lane[data-row="anim"]')?.scrollIntoView({ block: 'end' }); });
    await sleep(200);
    await shot('timeline-final');
  });

  await step('no console errors', async () => {
    assert.deepEqual(errors, []);
  });
} finally {
  await browser.close();
  server.close?.();
}
if (errors.length) console.log('console errors:\n' + errors.join('\n'));
console.log(failed ? `${failed} FAILED` : 'all passed');
process.exit(failed ? 1 : 0);
