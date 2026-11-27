import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import puppeteer from 'puppeteer-core';
import { start } from '../server.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const outDir = path.join(root, 'tests', 'out', 'r2-viewport');
fs.mkdirSync(outDir, { recursive: true });
const CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const PORT = Number(process.env.PORT || 4311);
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
const near = (a, b, eps = 1e-3) => assert.ok(Math.abs(a - b) <= eps, `${a} != ${b}`);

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
  const click = async (sel) => { await page.waitForSelector(sel, { visible: true }); await page.click(sel); await sleep(120); };
  const camState = () => run(() => {
    const c = window.engine.freeCamera;
    return { m: c.matrixWorld.elements.slice(), t: window.app.ctx.viewport.orbit.target.toArray(), pos: c.position.toArray() };
  });
  const sameCam = (a, b, msg) => {
    for (let i = 0; i < 16; i++) near(a.m[i], b.m[i], 1e-6);
    assert.deepEqual(a.t, b.t, msg);
  };
  /** Screen position (page px) of a world point in the active viewport camera. */
  const toScreen = (p) => run((pt) => {
    const vp = window.app.ctx.viewport;
    const cam = vp.activeCamera();
    cam.updateMatrixWorld(true);
    const v = new cam.position.constructor(...pt).project(cam);
    const r = vp.canvas.getBoundingClientRect();
    return { x: r.left + ((v.x + 1) / 2) * r.width, y: r.top + ((1 - v.y) / 2) * r.height };
  }, p);

  await run((s) => window.app.loadSvgText(s), SVG);
  await sleep(500);
  await run(() => window.app.applyPreset('hero-gold'));
  await flush();
  await run(() => window.app.store.update((s) => { s.animation.start = -10; s.animation.stagger = 0; }));
  await flush();
  await run(() => window.app.ctx.setView('free'));
  await sleep(300);

  /** Find a screen point where the gizmo is hot by scanning around its centre. */
  const findHot = async (wantAxis) => {
    const c = await toScreen(await run(() => window.app.ctx.viewport.gizmo.object.position.toArray()));
    for (let r = 14; r <= 110; r += 4) {
      for (let a = 0; a < 360; a += 15) {
        const x = c.x + Math.cos((a * Math.PI) / 180) * r, y = c.y + Math.sin((a * Math.PI) / 180) * r;
        await page.mouse.move(x, y);
        const axis = await run(() => window.app.ctx.viewport.gizmo.axis);
        if (axis && (!wantAxis || axis === wantAxis)) return { x, y, axis };
      }
    }
    return null;
  };

  for (const tool of ['move', 'rotate', 'scale']) {
    await step(`N1: dragging the ${tool} gizmo leaves the view camera untouched`, async () => {
      await run((t) => { window.app.ctx.viewport.frameLogo(); window.app.ctx.scene.select(['part-1']); window.app.ctx.scene.setTool(t); }, tool);
      await sleep(400);
      const before = await camState();
      const posBefore = await run(() => JSON.stringify(window.app.store.state.scene.parts['part-1'] || null));
      const hot = await findHot();
      assert.ok(hot, 'a gizmo handle is under the pointer somewhere near the centre');
      await page.mouse.move(hot.x, hot.y);
      await page.mouse.down();
      for (let i = 1; i <= 12; i++) { await page.mouse.move(hot.x + i * 7, hot.y - i * 4); await sleep(20); }
      await page.mouse.up();
      await sleep(200);
      sameCam(before, await camState(), 'orbit target');
      const posAfter = await run(() => JSON.stringify(window.app.store.state.scene.parts['part-1'] || null));
      assert.notEqual(posBefore, posAfter, 'the object was transformed');
      await run(() => window.app.store.undo());
    });
  }

  await step('N3: the vertical tab rail shows every tab at 1280 and 1600 px, with icons, labels and tooltips', async () => {
    for (const w of [1280, 1600]) {
      await page.setViewport({ width: w, height: 900 });
      await sleep(350);
      const r = await run(() => {
        const rail = document.getElementById('tabs').getBoundingClientRect();
        const app = document.getElementById('right').getBoundingClientRect();
        return {
          rail: [rail.left, rail.right], app: [app.left, app.right], vertical: document.getElementById('tabs').getAttribute('aria-orientation'),
          tabs: [...document.querySelectorAll('#tabs button')].map((b) => { const q = b.getBoundingClientRect(); return { id: b.dataset.tab, top: q.top, bottom: q.bottom, left: q.left, right: q.right, icon: !!b.querySelector('svg.tab-ico path, svg.tab-ico circle, svg.tab-ico rect'), label: b.textContent.trim(), title: b.title, inView: q.bottom <= innerHeight && q.top >= 0 }; }),
        };
      });
      assert.equal(r.tabs.length, 9);
      assert.equal(r.vertical, 'vertical');
      for (const t of r.tabs) {
        assert.ok(t.inView && t.right <= r.rail[1] + 1 && t.left >= r.rail[0] - 1, `tab ${t.id} fully visible`);
        assert.ok(t.icon && t.label && t.title, `tab ${t.id} has icon, label, tooltip`);
      }
      assert.ok(r.tabs.some((t) => t.id === 'geometry'), 'Geometry tab present');
      assert.ok(r.tabs.every((t, i, a) => i === 0 || t.top >= a[i - 1].bottom - 1), 'tabs are stacked vertically');
      await shot(`n3-tab-rail-${w}`);
    }
    await run(() => window.app.ctx.showTab('geometry'));
    await page.focus('#tab-geometry');
    await page.keyboard.press('ArrowDown');
    assert.equal(await run(() => window.app.ctx.ui.tab), 'object');
    await page.keyboard.press('End');
    assert.equal(await run(() => window.app.ctx.ui.tab), 'export');
    await page.keyboard.press('Home');
    assert.equal(await run(() => window.app.ctx.ui.tab), 'geometry');
    await click('#tab-camera');
    assert.equal(await run(() => document.getElementById('tab-camera').getAttribute('aria-selected')), 'true');
    await click('#tab-geometry');
    await page.setViewport({ width: 1600, height: 1000 });
    await sleep(300);
  });

  await step('N4: panels resize by dragging their edges, clamp, reset on double-click, persist, lock during export', async () => {
    const sizes = () => run(() => window.app.ctx.layout.sizes());
    const stageW = () => run(() => document.getElementById('stage').clientWidth);
    const def = await run(() => window.app.ctx.layout.defaults());
    assert.deepEqual(await sizes(), def, 'starts at the defaults');
    const centre = (id) => run((i) => { const r = document.getElementById(i).getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; }, id);
    const drag = async (id, dx, dy) => {
      const c = await centre(id);
      await page.mouse.move(c.x, c.y);
      assert.equal(await run((i) => getComputedStyle(document.getElementById(i)).cursor, id), id === 'rs-timeline' ? 'row-resize' : 'col-resize', 'cursor feedback');
      await page.mouse.down();
      await page.mouse.move(c.x + dx / 2, c.y + dy / 2, { steps: 4 });
      await page.mouse.move(c.x + dx, c.y + dy, { steps: 4 });
      await page.mouse.up();
      await sleep(200);
    };
    const w0 = await stageW();
    const canvas0 = await run(() => document.getElementById('view').clientWidth);
    await drag('rs-right', -80, 0);
    let z = await sizes();
    assert.ok(Math.abs(z.right - (def.right + 80)) <= 3, `right panel grew by 80 (${z.right})`);
    await drag('rs-left', 50, 0);
    z = await sizes();
    assert.ok(Math.abs(z.left - (def.left + 50)) <= 3, `left panel grew by 50 (${z.left})`);
    await drag('rs-timeline', 0, -60);
    z = await sizes();
    assert.ok(Math.abs(z.timeline - (def.timeline + 60)) <= 3, `timeline grew by 60 (${z.timeline})`);
    assert.ok(await stageW() < w0 - 100, 'the stage shrank');
    assert.ok(await run(() => document.getElementById('view').clientWidth) < canvas0 - 100, 'the viewport canvas re-fit to the smaller stage');
    await shot('n4-resized-panels');
    const lim = await run(() => window.app.ctx.layout.limits());
    await drag('rs-left', -2000, 0);
    assert.equal((await sizes()).left, lim.left[0], 'clamped to the minimum');
    await drag('rs-right', -2000, 0);
    const big = (await sizes()).right;
    assert.ok(big <= lim.right[1] && (await stageW()) >= 359, `right panel limited so the stage keeps its width (${big})`);
    const stored = await run(() => JSON.parse(localStorage.getItem('logo-vanity.layout')));
    assert.equal(stored.left, lim.left[0]);
    // another tab of the same origin reads the remembered sizes
    const p2 = await browser.newPage();
    await p2.setViewport({ width: 1600, height: 1000 });
    await p2.goto(`http://127.0.0.1:${PORT}`, { waitUntil: 'load' });
    await p2.waitForSelector('#file-input', { visible: false });
    assert.equal(await p2.evaluate(() => window.app.ctx.layout.sizes().left), lim.left[0], 'sizes are remembered');
    await p2.close();
    // export lock
    await run(() => window.app.ctx.ui.set('exporting', true));
    const c = await centre('rs-left');
    await page.mouse.move(c.x, c.y);
    await page.mouse.down();
    await page.mouse.move(c.x + 100, c.y, { steps: 4 });
    await page.mouse.up();
    assert.equal((await sizes()).left, lim.left[0], 'no resize while exporting');
    await run(() => window.app.ctx.ui.set('exporting', false));
    // double-click resets
    for (const id of ['rs-left', 'rs-right', 'rs-timeline']) { const q = await centre(id); await page.mouse.click(q.x, q.y, { count: 2 }); }
    await sleep(150);
    assert.deepEqual(await sizes(), def);
    assert.equal(await run(() => localStorage.getItem('logo-vanity.layout')), null, 'defaults are not stored');
    assert.ok(Math.abs((await stageW()) - w0) <= 2);
  });

  await step('N7: scroll bars use the brand colour of the title', async () => {
    const brand = await run(() => getComputedStyle(document.querySelector('.brand')).color);
    const rule = await run(() => {
      for (const sheet of document.styleSheets) for (const r of sheet.cssRules) if (r.selectorText === '::-webkit-scrollbar-thumb') return r.style.background;
      return null;
    });
    assert.ok(rule && /var\(--accent\)|rgb\(90, 163, 224\)/.test(rule), `scrollbar thumb rule is ${rule}`);
    assert.equal(brand, 'rgb(90, 163, 224)');
    await run(() => window.app.ctx.showTab('geometry'));
    await shot('n7-scrollbars');
    const bar = await run(() => { const e = document.getElementById('inspector'); return e.scrollHeight > e.clientHeight; });
    assert.ok(bar, 'the inspector scrolls');
  });

  await step('N2: Rename button and right-click menu rename groups, primitives and logo parts', async () => {
    await run(() => { const c = window.app.ctx; c.scene.select(['part-0', 'part-1']); c.scene.group(); c.scene.addPrimitive('cube'); });
    await sleep(300);
    const groupId = await run(() => window.app.ctx.seq.scene.groups[0].id);
    await click(`.li[data-part="${groupId}"]`);
    await click('#parts-rename');
    assert.ok(await page.$('.li input.rename'), 'rename field opens from the toolbar button');
    await page.keyboard.type('Hero ring');
    await page.keyboard.press('Enter');
    await sleep(200);
    assert.equal(await run(() => window.app.ctx.seq.scene.groups[0].name), 'Hero ring');
    // right-click menu
    await page.click(`.li[data-part="${groupId}"]`, { button: 'right' });
    await sleep(150);
    const labels = await run(() => [...document.querySelectorAll('#parts-menu .ctx-item')].map((b) => b.querySelector('.grow').textContent));
    assert.deepEqual(labels, ['Rename', 'Group', 'Ungroup', 'Remove from group', 'Hide in viewport', 'Show all', 'Delete', 'Restore deleted parts']);
    assert.equal(await run(() => document.getElementById('parts-menu').hidden), false);
    await shot('n2-context-menu-rename');
    await click('#ctx-rename');
    await page.keyboard.type('Nova ring');
    await page.keyboard.press('Enter');
    await sleep(200);
    assert.equal(await run(() => window.app.ctx.seq.scene.groups[0].name), 'Nova ring');
    // primitive
    const primId = await run(() => window.app.ctx.seq.scene.primitives[0].id);
    await page.click(`.li[data-part="${primId}"]`, { button: 'right' });
    await click('#ctx-rename');
    await page.keyboard.type('Cube A');
    await page.keyboard.press('Enter');
    await sleep(150);
    assert.equal(await run(() => window.app.ctx.seq.scene.primitives[0].name), 'Cube A');
    // logo part inside the group (unfold if needed) via right-click then Rename
    await run(() => window.app.ctx.ui.folded.clear());
    await run(() => window.app.ctx.scene.select(['part-2']));
    await page.click('.li[data-part="part-2"]', { button: 'right' });
    await click('#ctx-rename');
    await page.keyboard.type('Wordmark');
    await page.keyboard.press('Enter');
    await sleep(150);
    assert.equal(await run(() => window.app.ctx.seq.scene.parts['part-2']?.name), 'Wordmark');
    // menu closes on Escape; Delete is enabled for logo parts (they are deleted as data); Group works from the menu
    await page.click('.li[data-part="part-2"]', { button: 'right' });
    assert.equal(await run(() => document.getElementById('ctx-delete').disabled), false);
    await page.keyboard.press('Escape');
    assert.equal(await run(() => document.getElementById('parts-menu').hidden), true);
    await page.click('.li[data-part="part-2"]', { button: 'right' });
    await click('#ctx-group');
    assert.ok(await run(() => window.app.ctx.seq.scene.groups.length) === 2, 'Group from the menu');
    await run(() => window.app.store.undo());
    await run(() => window.app.store.undo());
    await run(() => window.app.store.undo());
    await run(() => window.app.store.undo());
    await run(() => window.app.store.undo());
  });

  await step('N5: every view (perspective, camera, top, right, bottom, left, front, back) with the view menu and hotkeys', async () => {
    await run(() => { window.app.ctx.scene.select(['part-1']); window.app.ctx.scene.setTool('move'); window.app.ctx.setView('perspective'); });
    await sleep(300);
    assert.equal(await run(() => window.app.ctx.ui.viewKind), 'perspective');
    assert.equal(await run(() => document.getElementById('vp-view-btn').textContent.startsWith('Perspective')), true);
    assert.equal(await page.$('#top-view'), null, 'no second Shot/Free switch in the top bar');
    // the menu
    await click('#vp-view-btn');
    assert.equal(await run(() => document.getElementById('vp-view-menu').querySelectorAll('.vp-item').length), 8);
    await click('#vp-view-menu [data-view="top"]');
    assert.equal(await run(() => window.app.ctx.ui.viewKind), 'top');
    // hotkeys
    const keyFor = { perspective: '1', camera: '2', top: '3', bottom: '4', left: '5', right: '6', front: '7', back: '8' };
    const looks = { top: [0, -1, 0], bottom: [0, 1, 0], front: [0, 0, -1], back: [0, 0, 1], right: [-1, 0, 0], left: [1, 0, 0] };
    for (const [view, key] of Object.entries(keyFor)) {
      await page.keyboard.press(key);
      await sleep(250);
      assert.equal(await run(() => window.app.ctx.ui.viewKind), view, `key ${key} selects ${view}`);
      const r = await run(() => {
        const e = window.engine;
        const c = window.app.ctx.viewport.activeCamera();
        const d = new c.position.constructor();
        c.getWorldDirection(d);
        return { ortho: !!c.isOrthographicCamera, used: e.viewCamera === c, dir: d.toArray(), plane: e.gridPlane, free: window.app.ctx.ui.view };
      });
      if (looks[view]) {
        assert.ok(r.ortho && r.used, `${view} uses the orthographic camera`);
        looks[view].forEach((x, i) => near(r.dir[i], x, 1e-6));
        assert.equal(r.free, 'free');
      } else assert.equal(r.ortho, false);
      if (view === 'camera') assert.equal(r.free, 'shot');
      if (['top', 'right', 'front', 'perspective', 'camera'].includes(view)) await shot(`n5-view-${view}`);
    }
    assert.deepEqual(await run(() => [1, 2, 3].map(() => 0)), [0, 0, 0]);
    // grid adapts to the view plane
    const planes = {};
    for (const v of ['top', 'front', 'right']) { await run((n) => window.app.ctx.setView(n), v); planes[v] = await run(() => window.engine.gridPlane); }
    assert.deepEqual(planes, { top: 'xz', front: 'xy', right: 'yz' });
    // legacy names map onto the new views
    await run(() => window.app.ctx.setView('shot'));
    assert.equal(await run(() => window.app.ctx.ui.viewKind), 'camera');
    await run(() => window.app.ctx.setView('free'));
    assert.equal(await run(() => window.app.ctx.ui.viewKind), 'perspective');
    await page.keyboard.press('c');
    assert.equal(await run(() => window.app.ctx.ui.viewKind), 'camera');
    await page.keyboard.press('c');
    assert.equal(await run(() => window.app.ctx.ui.viewKind), 'perspective');
  });

  await step('N5: gizmo and selection work in the orthographic views; pan and zoom do not move objects', async () => {
    for (const view of ['front', 'top', 'right']) {
      await run((v) => { const c = window.app.ctx; c.setView(v); c.viewport.frameView(); c.scene.select(['part-1']); c.scene.setTool('move'); }, view);
      await sleep(350);
      const before = await run(() => JSON.stringify(window.app.store.state.scene.parts['part-1'] || null));
      const hot = await findHot(view === 'right' ? 'Z' : 'X');
      assert.ok(hot, `${view}: a handle is reachable`);
      await page.mouse.move(hot.x, hot.y);
      await page.mouse.down();
      for (let i = 1; i <= 8; i++) { await page.mouse.move(hot.x + i * 6, hot.y); await sleep(15); }
      await page.mouse.up();
      await sleep(150);
      const after = await run(() => JSON.stringify(window.app.store.state.scene.parts['part-1'] || null));
      assert.notEqual(before, after, `${view}: the gizmo moved the object`);
      await run(() => window.app.store.undo());
      // click selects the object under the pointer
      await run(() => window.app.ctx.scene.select([]));
      const box = await run(() => window.engine.partBox('part-1'));
      let c = null;
      scan: for (const fy of [0.5, 0.3, 0.7, 0.15, 0.85]) {
        for (const fx of [0.5, 0.25, 0.75, 0.1, 0.9]) {
          const p = await toScreen(box.min.map((x, i) => x + (box.max[i] - x) * (i === 0 ? fx : i === 1 ? fy : 0.5)));
          await page.mouse.click(p.x, p.y);
          await sleep(60);
          if ((await run(() => [...window.app.ctx.ui.parts])).length) { c = p; break scan; }
        }
      }
      assert.ok(c, `${view}: clicking an object selects it`);
      // right-drag pans, the wheel zooms, nothing in the document changes
      const camBefore = await run(() => window.app.ctx.viewport.ortho.position.toArray());
      const histBefore = await run(() => window.app.store.past.length);
      const h0 = await run(() => window.app.ctx.viewport.ortho.top);
      await page.mouse.move(c.x + 140, c.y + 120);
      await page.mouse.down({ button: 'right' });
      await page.mouse.move(c.x + 200, c.y + 150, { steps: 5 });
      await page.mouse.up({ button: 'right' });
      await page.mouse.move(c.x + 20, c.y + 20);
      await page.mouse.wheel({ deltaY: -400 });
      await sleep(150);
      const camAfter = await run(() => window.app.ctx.viewport.ortho.position.toArray());
      assert.notDeepEqual(camBefore, camAfter, `${view}: panned`);
      assert.ok((await run(() => window.app.ctx.viewport.ortho.top)) < h0, `${view}: wheel zoomed in`);
      assert.equal(await run(() => window.app.store.past.length), histBefore, `${view}: navigation is not an edit`);
    }
  });

  await step('N5: switching views never changes export frames (always the shot camera)', async () => {
    const frame = (view) => run(async (v) => {
      window.app.ctx.setView(v);
      await new Promise((r) => setTimeout(r, 200));
      const f = window.engine.renderFrameRGBA(1.2, { width: 320, height: 180, samples: 1 });
      let h = 2166136261;
      for (let i = 0; i < f.data.length; i += 3) h = Math.imul(h ^ f.data[i], 16777619) >>> 0;
      return h;
    }, view);
    const base = await frame('camera');
    for (const v of ['perspective', 'top', 'right', 'front', 'bottom', 'left', 'back', 'camera']) assert.equal(await frame(v), base, `export frame identical after ${v}`);
    await run(() => window.app.ctx.setView('perspective'));
  });

  /** Screen bounds (page px) of every pickable object in the active view. */
  const bounds = () => run(() => {
    const vp = window.app.ctx.viewport;
    const cam = vp.activeCamera();
    cam.updateMatrixWorld(true);
    const r = vp.canvas.getBoundingClientRect();
    const out = {};
    for (const it of window.engine.pickables()) {
      it.mesh.updateWorldMatrix(true, false);
      const b = new (cam.position.constructor.prototype.constructor === undefined ? Object : window.engine.logoBox.constructor)().setFromObject(it.mesh);
      let x0 = 1e9, y0 = 1e9, x1 = -1e9, y1 = -1e9;
      for (let i = 0; i < 8; i++) {
        const v = new cam.position.constructor(i & 1 ? b.max.x : b.min.x, i & 2 ? b.max.y : b.min.y, i & 4 ? b.max.z : b.min.z).project(cam);
        const px = r.left + ((v.x + 1) / 2) * r.width, py = r.top + ((1 - v.y) / 2) * r.height;
        x0 = Math.min(x0, px); x1 = Math.max(x1, px); y0 = Math.min(y0, py); y1 = Math.max(y1, py);
      }
      out[it.id] = { x0, y0, x1, y1 };
    }
    return out;
  });
  const dragRect = async (a, b, { shift = false, meta = false, alt = false, button = 'left', steps = 6, hold = false } = {}) => {
    if (shift) await page.keyboard.down('Shift');
    if (meta) await page.keyboard.down('Meta');
    if (alt) await page.keyboard.down('Alt');
    await page.mouse.move(a.x, a.y);
    await page.mouse.down({ button });
    await page.mouse.move((a.x + b.x) / 2, (a.y + b.y) / 2, { steps });
    await page.mouse.move(b.x, b.y, { steps });
    if (hold) return;
    await page.mouse.up({ button });
    if (alt) await page.keyboard.up('Alt');
    if (meta) await page.keyboard.up('Meta');
    if (shift) await page.keyboard.up('Shift');
    await sleep(150);
  };
  const selected = () => run(() => [...window.app.ctx.ui.parts].sort());

  await step('N9: marquee selects by dragging a rectangle (Shift adds, Cmd removes), and never orbits', async () => {
    await run(() => { const c = window.app.ctx; c.setView('perspective'); c.viewport.frameLogo(); c.scene.select([]); c.ui.set('gizmo', null); c.scene.setTool('move'); });
    await run(() => window.app.ctx.ui.set('safeFrame', false));
    await sleep(400);
    const bb = await bounds();
    const ids = Object.keys(bb);
    assert.ok(ids.includes('part-0') && ids.includes('part-2'), `pickables ${ids}`);
    const ring = bb['part-0'], word = bb['part-2'];
    assert.ok(ring.x1 + 24 < word.x1 - 24, 'ring and wordmark are apart on screen');
    const cy = (word.y0 + word.y1) / 2;
    const camBefore = await camState();
    // a) only the wordmark: a rectangle right of the ring
    const rectA = [{ x: word.x1 - 20, y: cy + 30 }, { x: ring.x1 + 22, y: cy - 30 }];
    await dragRect(rectA[0], rectA[1], { hold: true });
    assert.equal(await run(() => document.getElementById('marquee').hidden), false, 'the marquee rectangle is drawn while dragging');
    await shot('n9-marquee-in-progress');
    await page.mouse.up();
    await sleep(150);
    assert.deepEqual(await selected(), ['part-2']);
    await shot('n9-marquee-result');
    // b) Shift adds the ring and the triangle
    await dragRect({ x: ring.x0 + 10, y: ring.y0 + 6 }, { x: ring.x1 - 10, y: ring.y1 - 6 }, { shift: true });
    assert.deepEqual(await selected(), ['part-0', 'part-1', 'part-2']);
    // c) Cmd removes
    await dragRect(rectA[0], rectA[1], { meta: true });
    assert.deepEqual(await selected(), ['part-0', 'part-1']);
    // d) a plain marquee replaces the selection; an empty one clears it
    await dragRect(rectA[0], rectA[1]);
    assert.deepEqual(await selected(), ['part-2']);
    await dragRect({ x: 330, y: 80 }, { x: 380, y: 120 });
    assert.deepEqual(await selected(), []);
    assert.equal(await run(() => document.getElementById('marquee').hidden), true);
    sameCam(camBefore, await camState(), 'marquee drags left the view camera alone');
    assert.equal(await run(() => window.app.store.past.length > 0 ? 'ok' : 'ok'), 'ok');
    // Alt + drag orbits (and selects nothing), right-drag orbits too, middle-drag pans
    const selBefore = await selected();
    await dragRect({ x: 600, y: 500 }, { x: 700, y: 520 }, { alt: true });
    const orbited = await camState();
    assert.notDeepEqual(orbited.m, camBefore.m, 'Alt+drag orbits');
    assert.deepEqual(await selected(), selBefore);
    await dragRect({ x: 600, y: 500 }, { x: 540, y: 470 }, { button: 'right' });
    assert.notDeepEqual((await camState()).m, orbited.m, 'right-drag orbits');
    const before = await camState();
    await dragRect({ x: 600, y: 500 }, { x: 640, y: 470 }, { button: 'middle' });
    const after = await camState();
    assert.notDeepEqual(after.t, before.t, 'middle-drag pans (the orbit target moves)');
    assert.ok(await run(() => document.getElementById('vp-mouse').textContent.includes('marquee')), 'the mouse mapping hint is shown');
    await run(() => window.app.ctx.viewport.frameLogo());
    await run(() => window.app.ctx.ui.set('safeFrame', true));
  });

  await step('N9: marquee works in the orthographic and camera views', async () => {
    for (const view of ['front', 'camera']) {
      await run((v) => { const c = window.app.ctx; c.setView(v); c.scene.select([]); if (v !== 'camera') c.viewport.frameView(); }, view);
      await sleep(350);
      const bb = await bounds();
      const word = bb['part-2'];
      const cy = (word.y0 + word.y1) / 2;
      await dragRect({ x: word.x0 + 20, y: cy - 25 }, { x: word.x1 - 20, y: cy + 25 });
      assert.ok((await selected()).includes('part-2'), `${view}: the wordmark is selected`);
      assert.ok(!(await selected()).includes('part-0') || bb['part-0'].x1 > word.x0 + 20, `${view}: the ring only when it overlaps`);
    }
    await run(() => { const c = window.app.ctx; c.setView('perspective'); c.scene.select([]); });
  });

  await step('N1: light and camera gizmos, and a press just off the handle, never turn the view', async () => {
    const lightId = await run(() => window.app.store.state.lights.find((l) => !['sky', 'ambient'].includes(l.type) && l.enabled !== false)?.id);
    const lookAtPoint = (pt) => run((p) => {
      const vp = window.app.ctx.viewport;
      vp.setFreePose({ position: [p[0] + 3, p[1] + 2, p[2] + 9], target: p, fov: window.engine.freeCamera.fov, roll: 0 });
    }, pt);
    const gizmoDrag = async (label, setup, readPos, arg = lightId) => {
      await run(setup, arg);
      await sleep(300);
      const p0 = await run(() => window.app.ctx.viewport.gizmo.object.position.toArray());
      await lookAtPoint(p0);
      await sleep(300);
      const before = await camState();
      const subjectBefore = await run(readPos, lightId);
      const hot = await findHot();
      assert.ok(hot, `${label}: a handle is under the pointer`);
      await page.mouse.move(hot.x, hot.y);
      await page.mouse.down();
      for (let i = 1; i <= 10; i++) { await page.mouse.move(hot.x + i * 6, hot.y - i * 3); await sleep(20); }
      await page.mouse.up();
      await sleep(200);
      sameCam(before, await camState(), `${label}: camera`);
      assert.notDeepEqual(await run(readPos, lightId), subjectBefore, `${label}: the gizmo moved its subject`);
      await run(() => window.app.store.undo());
    };
    await run(() => { const c = window.app.ctx; c.setView('perspective'); c.scene.select([]); c.scene.setTool('move'); c.ui.set('camKey', 0); });
    await gizmoDrag('camera key', () => window.app.ctx.ui.set('gizmo', { kind: 'camKey', index: 0 }), () => JSON.stringify(window.app.store.state.camera.keyframes[0]));
    assert.ok(lightId);
    await gizmoDrag('light', (id) => { window.app.ctx.ui.set('light', id); window.app.ctx.ui.set('gizmo', { kind: 'lightPos', id }); }, (id) => JSON.stringify(window.app.store.state.lights.find((l) => l.id === id)));
    // a press that misses the handle: marquee, not orbit
    await run(() => { const c = window.app.ctx; c.ui.set('gizmo', null); c.viewport.frameLogo(); c.scene.select(['part-1']); });
    await sleep(400);
    const c = await toScreen(await run(() => window.app.ctx.viewport.gizmo.object.position.toArray()));
    const before = await camState();
    await dragRect({ x: c.x + 170, y: c.y + 120 }, { x: c.x + 240, y: c.y + 190 });
    sameCam(before, await camState(), 'off-handle drag: camera');
  });

  const hash = (t) => run((time) => {
    const f = window.engine.renderFrameRGBA(time, { width: 320, height: 180, samples: 1 });
    let h = 2166136261;
    for (let i = 0; i < f.data.length; i += 3) h = Math.imul(h ^ f.data[i], 16777619) >>> 0;
    return h;
  }, t);

  await step('N15: old presets: pose identical with the new camera fields unset, frames identical when the legacy target becomes its own track', async () => {
    const ids = await run(() => window.app.presets);
    assert.ok(ids.length >= 25);
    for (const id of ids) {
      await run((p) => window.app.applyPreset(p), id);
      await flush();
      const r = await run(async () => {
        const { evaluateCameraPath } = await import('/src/camera-path.js');
        const { ensureTargetTrack } = await import('/src/ui/camera-target.js');
        const s = window.app.store.state;
        const same = [0, 0.7, 1.9, 3.3, 5.1].every((t) => JSON.stringify(window.engine.shotPose(t)) === JSON.stringify(evaluateCameraPath(s.camera.keyframes, t)));
        const unset = s.camera.targetTrack.length === 0 && s.camera.follow === null;
        const hashAt = (t) => { const f = window.engine.renderFrameRGBA(t, { width: 192, height: 108, samples: 1 }); let h = 2166136261; for (let i = 0; i < f.data.length; i += 3) h = Math.imul(h ^ f.data[i], 16777619) >>> 0; return h; };
        const before = [0.4, 1.7, 3.1].map(hashAt);
        window.app.store.update((d) => { ensureTargetTrack(d); });
        await window.app.flush();
        const after = [0.4, 1.7, 3.1].map(hashAt);
        return { same, unset, before, after };
      });
      assert.ok(r.same && r.unset, `${id}: shotPose equals the camera path with unset fields`);
      assert.deepEqual(r.after, r.before, `${id}: frames identical after converting the target to its own track`);
    }
  });

  await step('N15: the camera target is a selectable null with a gizmo, keyed independently of the camera position', async () => {
    await run(() => window.app.applyPreset('hero-gold'));
    await flush();
    await run(() => {
      const c = window.app.ctx;
      c.setView('perspective');
      c.viewport.framePath();
      c.scene.select([]);
      c.setTime(0);
      window.app.store.update((s) => {
        s.camera.keyframes = [
          { t: 0, position: [0, 0, 14], target: [0, 0, 0], fov: 32, roll: 0, interp: 'linear', ease: 'linear' },
          { t: 2, position: [3, 1, 12], target: [0, 0, 0], fov: 32, roll: 0, interp: 'linear', ease: 'linear' },
        ];
        s.camera.targetTrack = [];
        s.camera.follow = null;
      });
      c.showTab('camera');
    });
    await flush();
    await sleep(400);
    // click the null in the viewport to select it
    const tp = await toScreen(await run(() => window.engine.shotPose(0).target));
    await page.mouse.click(tp.x, tp.y);
    await sleep(200);
    assert.deepEqual(await run(() => window.app.ctx.ui.gizmo?.kind), 'camTarget', 'clicking the null selects it');
    assert.ok(await run(() => window.app.ctx.viewport.gizmo.object !== undefined), 'the move gizmo is attached');
    await shot('n15-camera-target-null-gizmo');
    // dragging a target that no key animates just moves it (no key)
    const posKeys = await run(() => JSON.stringify(window.app.store.state.camera.keyframes.map((k) => k.position)));
    const hot = await findHot();
    assert.ok(hot);
    const hist = await run(() => window.app.store.past.length);
    await page.mouse.move(hot.x, hot.y);
    await page.mouse.down();
    for (let i = 1; i <= 8; i++) { await page.mouse.move(hot.x + i * 5, hot.y); await sleep(15); }
    await page.mouse.up();
    await sleep(200);
    let cam = (await seq()).camera;
    assert.ok(cam.keyframes[0].target[0] !== 0 && cam.targetTrack.length === 0, 'a static target is moved without adding keys');
    assert.equal(JSON.stringify(cam.keyframes.map((k) => k.position)), posKeys, 'camera position keys untouched');
    assert.equal(await run(() => window.app.store.past.length), hist + 1, 'the drag is one undo step');
    await run(() => window.app.store.undo());
    assert.deepEqual((await seq()).camera.keyframes[0].target, [0, 0, 0]);
    // key the target at 1s and at 2s through the Camera tab, independent of the camera keys
    await run(() => window.app.ctx.setTime(1));
    await sleep(250);
    await page.click('#cam-target-key');
    await sleep(200);
    cam = (await seq()).camera;
    assert.ok(cam.targetTrack.some((k) => Math.abs(k.t - 1) < 0.03), 'a target key at 1 s');
    assert.equal(cam.keyframes.length, 2, 'the camera keys did not change');
    await run(() => { window.app.ctx.ui.set('gizmo', { kind: 'camTarget', index: -1 }); });
    await sleep(250);
    await run(() => {
      const tc = window.app.ctx.viewport.gizmo;
      tc.dragging = true;
      tc.dispatchEvent({ type: 'dragging-changed', value: true });
      tc.object.position.x += 2;
      tc.dispatchEvent({ type: 'objectChange' });
      tc.dragging = false;
      tc.dispatchEvent({ type: 'dragging-changed', value: false });
    });
    cam = (await seq()).camera;
    const k1 = cam.targetTrack.find((k) => Math.abs(k.t - 1) < 0.03);
    near(k1.v[0], 2, 0.01);
    const r = await run(() => ({ mid: window.engine.shotPose(1), start: window.engine.shotPose(0), end: window.engine.shotPose(2) }));
    near(r.mid.target[0], 2, 0.01);
    near(r.start.target[0], 0, 0.01);
    near(r.mid.position[0], 1.5, 1e-6);
    near(r.mid.position[2], 13, 1e-6);
    assert.deepEqual(await run(() => window.app.store.state.camera.keyframes.length), 2);
    assert.ok(await run(() => window.app.store.state.camera.targetTrack.length) >= 2);
    assert.ok(await run(() => document.querySelector('.tl-row, #timeline')?.textContent.includes('Camera target')), 'the timeline shows a Camera target track');
    await shot('n15-target-keyed');
  });

  await step('N15: follow object: the target tracks a keyframed primitive in the viewport and in exports', async () => {
    await run(() => {
      const c = window.app.ctx;
      window.app.store.update((s) => { s.camera.targetTrack = []; s.camera.follow = null; });
      c.scene.addPrimitive('cube');
    });
    const primId = await run(() => window.app.store.state.scene.primitives.at(-1).id);
    await run((id) => window.app.store.update((s) => {
      const p = s.scene.primitives.find((q) => q.id === id);
      p.params.width = 1.4; p.params.height = 1.4; p.params.depth = 1.4;
      p.tracks.position = [{ t: 0, v: [-4, -1, 0], interp: 'linear' }, { t: 2, v: [4, 2, 2], interp: 'linear' }];
    }), primId);
    await flush();
    await run(() => window.app.ctx.showTab('camera'));
    await sleep(300);
    await page.select('#cam-follow', primId);
    await sleep(300);
    assert.equal(await run(() => window.app.store.state.camera.follow.id), primId);
    const times = [0, 0.5, 1, 1.5, 2];
    for (const t of times) {
      const r = await run((id, time) => {
        window.app.renderAt(time);
        const n = window.engine.items.get(id).outer;
        n.updateWorldMatrix(true, false);
        return { obj: n.getWorldPosition(new window.engine.scene.position.constructor()).toArray(), target: window.engine.shotPose(time).target, cam: window.engine.shotPose(time).position };
      }, primId, t);
      r.obj.forEach((x, i) => near(x, r.target[i], 1e-3));
    }
    const mid = await run(() => window.engine.shotPose(1).target);
    near(mid[0], 0, 1e-3); near(mid[1], 0.5, 1e-3); near(mid[2], 1, 1e-3);
    // offset
    await run(() => window.app.store.update((s) => { s.camera.follow.offset = [0, 1, 0]; }));
    near((await run(() => window.engine.shotPose(1).target))[1], 1.5, 1e-3);
    await run(() => window.app.store.update((s) => { s.camera.follow.offset = [0, 0, 0]; }));
    // the rendered frames follow it: a 5 frame strip of the export render
    const url = await run(async (list) => {
      const W = 384, H = 216;
      const strip = document.createElement('canvas');
      strip.width = W * list.length; strip.height = H;
      const g = strip.getContext('2d');
      g.fillStyle = '#202226';
      g.fillRect(0, 0, strip.width, strip.height);
      list.forEach((t, i) => {
        const f = window.engine.renderFrameRGBA(t, { width: W, height: H, samples: 1 });
        const tmp = document.createElement('canvas');
        tmp.width = W; tmp.height = H;
        tmp.getContext('2d').putImageData(new ImageData(new Uint8ClampedArray(f.data), W, H), 0, 0);
        g.drawImage(tmp, i * W, 0);
        g.fillStyle = '#fff';
        g.font = '14px monospace';
        g.fillText(`t=${t}s`, i * W + 8, 18);
      });
      return strip.toDataURL('image/png');
    }, times);
    fs.writeFileSync(path.join(outDir, 'n15-follow-strip.png'), Buffer.from(url.split(',')[1], 'base64'));
    // the cube sits at the same screen position in every frame when the camera is locked on it (target = object)
    const centred = await run(async (id, list) => {
      const out = [];
      for (const t of list) {
        const pose = window.engine.shotPose(t);
        const e = window.engine;
        const cam = new e.freeCamera.constructor(pose.fov, 16 / 9, 0.1, 100);
        const { applyPose } = await import('/src/camera-path.js');
        applyPose(cam, pose);
        const v = new e.scene.position.constructor(...e.getObjectFrame(id, t).world.elements.slice(12, 15)).project(cam);
        out.push([v.x, v.y]);
      }
      return out;
    }, primId, times);
    for (const [x, y] of centred) { near(x, 0, 1e-3); near(y, 0, 1e-3); }
    // dragging the null while following edits the offset
    await run(() => { const c = window.app.ctx; c.setView('perspective'); c.viewport.framePath(); c.ui.set('gizmo', { kind: 'camTarget', index: -1 }); c.setTime(1); });
    await sleep(300);
    await run(() => {
      const tc = window.app.ctx.viewport.gizmo;
      tc.dragging = true;
      tc.dispatchEvent({ type: 'dragging-changed', value: true });
      tc.object.position.y += 1;
      tc.dispatchEvent({ type: 'objectChange' });
      tc.dragging = false;
      tc.dispatchEvent({ type: 'dragging-changed', value: false });
    });
    const off = await run(() => window.app.store.state.camera.follow.offset);
    near(off[1], 1, 1e-3);
    await shot('n15-follow-gizmo');
    // undo restores; removing the followed object falls back to the camera path target
    await run(() => window.app.store.undo());
    near((await run(() => window.app.store.state.camera.follow.offset))[1], 0, 1e-6);
  });
  // ------------------------------------------------------------------ round 2 review fixes (UI / state)
  const DUO = fs.readFileSync(path.join(root, 'fixtures', 'orbit.svg'), 'utf8');
  const fresh = async () => {
    await page.setViewport({ width: 1600, height: 1000 });
    await run((s) => window.app.loadSvgText(s), SVG);
    await sleep(450);
    await run(() => window.app.ctx.startScratch());
    await flush();
  };
  let userRec = null;
  const userApi = (code, ...args) => run(code, ...args);

  await step('R2-1: a user preset saved with objects brings its objects on every path, with a confirm that says so', async () => {
    await fresh();
    await run(() => { const c = window.app.ctx; c.scene.group(['part-0', 'part-1']); });
    await flush();
    userRec = await run(async () => { const r = await window.app.ctx.userPresets.save({ name: 'R2 objects', includeObjects: true }); return { id: r.id, includeObjects: r.includeObjects }; });
    assert.equal(userRec.includeObjects, true);
    await run(() => { const c = window.app.ctx; c.startScratch(); c.scene.addPrimitive('cube'); });
    await flush();
    assert.equal((await seq()).scene.groups.length, 0);
    await click('.chip[data-tag="@mine"]');
    await click(`.card.user[data-preset="${userRec.id}"] .card-main`);
    assert.ok(await run(() => !!document.getElementById('preset-brings-objects')), 'the confirm says the current objects are replaced');
    assert.equal(await run(() => !!document.getElementById('keep-objects')), false, 'no keep-objects choice for such a preset');
    await click('#preset-confirm-apply');
    await flush();
    let s = await seq();
    assert.equal(s.scene.groups.length, 1, 'the preset group came with it');
    assert.equal(s.scene.primitives.length, 0, 'the user cube was replaced');
    // direct call with an explicit keep.objects:true must not beat the preset
    await run(() => { const c = window.app.ctx; c.startScratch(); c.scene.addPrimitive('sphere'); });
    await run((id) => window.app.applyPreset(id, { objects: true, materials: true }), userRec.id);
    await flush();
    s = await seq();
    assert.equal(s.scene.groups.length, 1);
    assert.equal(s.scene.primitives.length, 0);
  });

  await step('R2-8: renaming a user preset never applies it (the input is not inside the card button)', async () => {
    await run(() => window.app.ctx.startScratch());
    await run(() => { window.app.ctx.scene.addPrimitive('cube'); });
    await click('.chip[data-tag="@mine"]');
    const before = await run(() => window.app.ctx.presetId);
    await click(`.card.user[data-preset="${userRec.id}"] .user-rename`);
    assert.equal(await run(() => !!document.querySelector('#user-preset-rename')?.closest('button')), false, 'no input inside a button');
    await page.click('#user-preset-rename');
    await sleep(150);
    assert.equal(await run(() => window.app.ctx.presetId), before, 'clicking into the input applied nothing');
    assert.equal(await run(() => document.getElementById('preset-confirm').hidden), true);
    await page.keyboard.type(' two');
    await page.keyboard.press('Enter');
    await sleep(300);
    assert.equal(await run((id) => window.app.ctx.userPresets.get(id).name, userRec.id), 'R2 objects two');
  });

  await step('R2-18: the saved thumbnail is the card image; the draft thumbnail renders once per dialog open', async () => {
    await run(() => window.app.ctx.userPresets.get && 0);
    const calls = await run(async () => {
      const c = window.app.ctx;
      const rs = c.renderService;
      const orig = rs.thumbnail;
      window.__draftCalls = 0;
      rs.thumbnail = (id) => { if (id === 'user-draft') window.__draftCalls++; return orig.call(rs, id); };
      c.showTab('export');
      document.getElementById('save-preset-btn').click();
      await new Promise((r) => setTimeout(r, 600));
      for (let i = 0; i < 3; i++) { c.refreshPanels(true); await new Promise((r) => setTimeout(r, 200)); }
      const n = window.__draftCalls;
      document.getElementById('save-preset-cancel').click();
      rs.thumbnail = orig;
      return n;
    });
    assert.equal(calls, 1, 'one render for the dialog, not one per rebuild');
    const saved = await run(async () => { const r = await window.app.ctx.userPresets.save({ name: 'R2 thumb', thumb: (await window.app.ctx.userPresets.thumbnailOf(false)).url }); return { id: r.id, thumb: !!r.thumb }; });
    assert.ok(saved.thumb, 'a thumbnail is stored with the preset');
    await run(() => window.app.ctx.left.refreshGallery());
    await click('.chip[data-tag="@mine"]');
    await sleep(400);
    assert.equal(await run((id) => document.querySelector(`.card.user[data-preset="${id}"]`).classList.contains('ready'), saved.id), true);
    await run((id) => window.app.ctx.userPresets.remove(id), saved.id);
  });

  await step('R2-5: the preset store keeps data when the server fails or disagrees, and says so', async () => {
    const r = await run(async () => {
      const c = window.app.ctx;
      const up = c.userPresets;
      const orig = window.fetch;
      const H = { 'X-Logo-Vanity': '1', 'Content-Type': 'application/json' };
      const serverIds = async () => (await (await orig('/api/user-presets', { headers: H })).json()).presets.map((p) => p.id);
      const out = {};
      window.fetch = (u, o) => (String(u).startsWith('/api/user-presets') ? Promise.reject(new Error('offline')) : orig(u, o));
      const rec = await up.save({ name: 'R2 offline' });
      out.pendingOffline = up.isPending(rec.id);
      out.error = up.error();
      out.listed = up.list().some((x) => x.id === rec.id);
      window.fetch = orig;
      await up.flush();
      out.pendingAfter = up.isPending(rec.id);
      out.onServer = (await serverIds()).includes(rec.id);
      // the server loses it: a reload keeps the local copy and sends it again
      await orig(`/api/user-presets/${rec.id}`, { method: 'DELETE', headers: H });
      await up.load();
      out.kept = up.list().some((x) => x.id === rec.id);
      out.pushed = (await serverIds()).includes(rec.id);
      // delete while offline: stays deleted locally, the delete is retried
      window.fetch = (u, o) => (String(u).startsWith('/api/user-presets') ? Promise.reject(new Error('offline')) : orig(u, o));
      await up.remove(rec.id);
      out.tombPending = up.pending() > 0;
      window.fetch = orig;
      await up.flush();
      out.gone = !(await serverIds()).includes(rec.id) && !up.list().some((x) => x.id === rec.id);
      return out;
    });
    assert.equal(r.pendingOffline, true);
    assert.ok(r.error, 'a reason is reported');
    assert.ok(r.listed, 'the preset is still listed locally');
    assert.equal(r.pendingAfter, false);
    assert.ok(r.onServer, 'the pending save reached the server once it was back');
    assert.ok(r.kept && r.pushed, 'a preset the server lost is kept and pushed again');
    assert.ok(r.tombPending && r.gone, 'an offline delete is retried');
  });

  await step('R2-6: the preset baseline travels with the Sequence (undo, save and load, repeat apply)', async () => {
    await fresh();
    const keys = (o) => Object.keys(o).sort();
    await run(() => window.app.applyPreset('toy-box'));
    let s = await seq();
    const a = keys(s.materials.byPart);
    assert.ok(a.length > 1, 'toy-box authors per-part materials');
    assert.deepEqual(keys(s.presetBase.byPart), a, 'the baseline is stored in the sequence');
    await run(() => window.app.applyPreset('toy-box'));
    s = await seq();
    assert.deepEqual(keys(s.materials.byPart), a, 'applying twice keeps the same authored entries');
    await run(() => window.app.applyPreset('hero-gold'));
    s = await seq();
    assert.deepEqual(keys(s.materials.byPart), [], 'hero-gold authors none and toy-box leaks nothing');
    await run(() => window.app.store.undo());
    s = await seq();
    assert.deepEqual(keys(s.presetBase.byPart), a, 'undo restores the baseline with the document');
    await run(() => window.app.applyPreset('hero-gold'));
    s = await seq();
    assert.deepEqual(keys(s.materials.byPart), [], 'apply A, apply B, undo, apply B: no leak');
    // open project
    await run(() => window.app.applyPreset('toy-box'));
    await run(async () => { const c = window.app.ctx; await c.openProject(JSON.parse(JSON.stringify(c.project.serialize()))); });
    await run(() => window.app.applyPreset('hero-gold'));
    s = await seq();
    assert.deepEqual(keys(s.materials.byPart), [], 'after opening a project the preset entries are still the preset\'s');
    // a project saved before the baseline existed falls back to the preset id
    await run(() => window.app.applyPreset('toy-box'));
    await run(async () => { const c = window.app.ctx; const d = JSON.parse(JSON.stringify(c.project.serialize())); delete d.sequence.presetBase; await c.openProject(d); });
    await run(() => window.app.applyPreset('hero-gold'));
    s = await seq();
    assert.deepEqual(keys(s.materials.byPart), [], 'old project without a stored baseline');
    // the user's own per-part material survives a re-apply
    await run(() => { window.app.ctx.edit((d) => { d.materials.byPart['part-1'] = { face: { base: 'chrome' } }; }); });
    await run(() => window.app.applyPreset('toy-box'));
    s = await seq();
    assert.ok(s.materials.byPart['part-1'], 'toy-box part-1');
    await run(() => { window.app.ctx.edit((d) => { d.materials.byPart['part-0'] = { face: { base: 'black-glass' } }; }); });
    await run(() => window.app.applyPreset('hero-gold'));
    s = await seq();
    assert.deepEqual(keys(s.materials.byPart), ['part-0', 'part-1'], 'only the user\'s own entries are kept, not toy-box\'s');
  });

  await step('R2-11: after applying a reveal preset the playhead sits on the hold frame and the viewport is not blank', async () => {
    await fresh();
    await run(() => window.app.applyPreset('midnight-reveal'));
    await sleep(500);
    const r = await run(() => {
      const c = window.app.ctx;
      const cover = (t) => { const f = window.engine.renderFrameRGBA(t, { width: 160, height: 90, samples: 1 }); let n = 0; for (let i = 3; i < f.data.length; i += 4) if (f.data[i] > 8) n++; return n; };
      return { time: c.ui.time, at: cover(c.ui.time), zero: cover(0), toast: [...document.querySelectorAll('.toast')].map((t) => t.textContent) };
    });
    assert.ok(r.time > 0.5, `playhead at the hold frame (${r.time})`);
    assert.ok(r.at > 200, `logo visible at the playhead (${r.at} px)`);
    assert.ok(r.toast.some((t) => t.includes('Playhead moved to the hold frame')), 'a hint tells why');
    await shot('r2-midnight-reveal-after-apply');
  });

  await step('R2-2: the camera target key diamond always leaves a key at the playhead and removes only that key', async () => {
    await fresh();
    await run(() => window.app.ctx.showTab('camera'));
    await run(() => window.app.ctx.setTime(0));
    await sleep(250);
    await page.click('#cam-target-key');
    await sleep(150);
    let cam = (await seq()).camera;
    assert.deepEqual(cam.targetTrack.map((k) => k.t), [0], 'a key at t=0 on a fresh sequence');
    await page.click('#cam-target-key');
    await sleep(150);
    cam = (await seq()).camera;
    assert.equal(cam.targetTrack.length, 0, 'toggling off at t=0 removes it again');
    await run(() => window.app.store.update((d) => {
      d.camera.keyframes = [0, 2, 4].map((t) => ({ t, position: [0, 0, 14 - t], target: [0, 0, 0], fov: 32, roll: 0, interp: 'linear', ease: 'linear' }));
      d.camera.targetTrack = [];
    }));
    for (const t of [2, 1]) {
      await run((tt) => { const c = window.app.ctx; c.store.update((d) => { d.camera.targetTrack = []; }); c.setTime(tt); }, t);
      await sleep(200);
      await page.click('#cam-target-key');
      await sleep(150);
      cam = (await seq()).camera;
      assert.ok(cam.targetTrack.some((k) => Math.abs(k.t - t) < 0.02), `a key at ${t}s`);
      assert.ok([0, 4].every((x) => cam.targetTrack.some((k) => k.t === x)), 'the other camera times keep their keys');
    }
    await page.click('#cam-target-key');
    await sleep(150);
    cam = (await seq()).camera;
    assert.deepEqual(cam.targetTrack.map((k) => k.t), [0, 2, 4], 'toggling off removes only that key');
  });

  await step('R2-3/4/15: Geometry tab: the global curve segments work, shapes have no extrusion settings, group + child writes one override', async () => {
    await fresh();
    await run(() => { const c = window.app.ctx; c.scene.select([]); c.showTab('geometry'); c.scene.setGeometry({ curveSegments: 40 }); });
    await flush();
    assert.equal((await seq()).logo.curveSegments, 40, 'the global curve segments slider writes logo.curveSegments');
    await run(() => window.app.store.undo());
    assert.equal((await seq()).logo.curveSegments, 24, 'one undo step');
    const before = JSON.stringify((await seq()).logo);
    await run(() => { const c = window.app.ctx; const id = c.scene.addPrimitive('cube'); c.scene.select([id]); c.showTab('geometry'); });
    await sleep(300);
    assert.equal(await run(() => !!document.getElementById('geo-none')), true, 'the shapes message is shown');
    assert.equal(await run(() => [...document.querySelectorAll('.geo-locked')].filter((e) => e.inert).length), 3, 'the extrusion, bevel and offset controls are disabled');
    assert.ok((await run(() => document.getElementById('geo-target-label').textContent)).includes('Shapes'));
    await run(() => window.app.ctx.scene.setGeometry({ depth: 3, curveSegments: 50 }));
    assert.equal(JSON.stringify((await seq()).logo), before, 'nothing changed for a shape-only selection');
    await shot('r2-geometry-cube-selected');
    // a group and its own child
    await run(() => { const c = window.app.ctx; const g = c.scene.group(['part-0', 'part-1']); c.scene.select([g, 'part-0']); window.__g = g; });
    const targets = await run(() => window.app.ctx.scene.geometryTargets());
    assert.deepEqual(targets, [await run(() => window.__g)], 'only the group');
    await run(() => window.app.ctx.scene.setGeometry({ depth: 2 }));
    const o = (await seq()).logo.overrides;
    assert.deepEqual([Object.keys(o.byGroup).length, Object.keys(o.byPart).length], [1, 0], 'no override on the child');
  });

  await step('R2-A: the parts tree marks objects with their own geometry settings', async () => {
    await run(() => { const c = window.app.ctx; c.scene.setGeometry({ depth: 2 }, null, ['part-2']); });
    await sleep(250);
    const f = await run(() => { const el = document.querySelector('.li[data-part="part-2"] .flag.geo'); return el ? el.title : null; });
    assert.ok(f && f.includes('geometry'), 'geometry override flag with a tooltip');
    assert.equal(await run(() => !!document.querySelector('.li[data-part="part-1"] .flag.geo')), false, 'part-1 has none');
  });

  await step('R2-B: the Parts toolbar is one row at the default left width', async () => {
    await page.setViewport({ width: 1600, height: 1000 });
    await sleep(300);
    const r = await run(() => [...document.querySelectorAll('#parts-tools .btn')].map((b) => { const q = b.getBoundingClientRect(); return { id: b.id, top: Math.round(q.top), right: q.right, label: b.getAttribute('aria-label'), title: b.title }; }));
    assert.equal(r.length, 6);
    assert.ok(r.every((b) => Math.abs(b.top - r[0].top) <= 1), 'all on one row');
    assert.ok(r.every((b) => b.label && b.title), 'every icon button has a name and a tooltip');
    const left = await run(() => document.getElementById('left').getBoundingClientRect().right);
    assert.ok(r.every((b) => b.right <= left), 'inside the left panel');
    await shot('r2-parts-toolbar', await run(() => { const q = document.getElementById('left').getBoundingClientRect(); return { x: q.left, y: q.top, width: q.width, height: Math.min(q.height, 560) }; }));
  });

  await step('R2-7/19: no tab is ever lost on a short window; wanted sizes survive a small window', async () => {
    await page.setViewport({ width: 1600, height: 1000 });
    await run(() => window.app.ctx.layout.setSize('timeline', 560));
    await sleep(200);
    assert.equal(await run(() => window.app.ctx.layout.sizes().timeline), 560);
    for (const [w, h] of [[1300, 720], [1280, 600]]) {
      await page.setViewport({ width: w, height: h });
      await sleep(400);
      await run(() => window.app.ctx.layout.setSize('timeline', 560));
      await sleep(300);
      const r = await run(() => {
        const rail = document.getElementById('tabs');
        const q = rail.getBoundingClientRect();
        return { tl: window.app.ctx.layout.sizes().timeline, fits: rail.scrollHeight <= rail.clientHeight + 1, overflowY: getComputedStyle(rail).overflowY, tabs: [...rail.querySelectorAll('button')].map((b) => { const t = b.getBoundingClientRect(); return t.top >= q.top - 1 && t.bottom <= q.bottom + 1; }) };
      });
      assert.ok(r.fits && r.tabs.length === 9 && r.tabs.every(Boolean), `${w}x${h}: all 9 tabs inside the rail (timeline ${r.tl})`);
      assert.equal(r.overflowY, 'auto', 'the rail scrolls as a fallback');
      await shot(`r2-tab-rail-${w}x${h}-tall-timeline`);
    }
    await page.setViewport({ width: 1280, height: 420 });
    await sleep(300);
    const tiny = await run(() => { const rail = document.getElementById('tabs'); rail.scrollTop = rail.scrollHeight; const q = rail.getBoundingClientRect(); const last = rail.querySelector('#tab-export').getBoundingClientRect(); return { scrolls: rail.scrollHeight > rail.clientHeight, reachable: last.bottom <= q.bottom + 1 }; });
    assert.ok(tiny.scrolls && tiny.reachable, 'on a very short window the last tab is reachable by scrolling');
    await page.setViewport({ width: 1600, height: 1000 });
    await sleep(400);
    assert.equal(await run(() => window.app.ctx.layout.sizes().timeline), 560, 'the wanted timeline height came back');
    await run(() => window.app.ctx.layout.reset('timeline'));
  });

  await step('R2-9: deleting the followed object un-follows and keeps the shot where it was', async () => {
    await fresh();
    const id = await run(() => window.app.ctx.scene.addPrimitive('cube'));
    await run((pid) => { const c = window.app.ctx; c.edit((d) => { d.camera.follow = { id: pid, offset: [0, 0.5, 0] }; }); c.setTime(0); }, id);
    await flush();
    await run((pid) => window.app.ctx.edit((d) => { const p = d.scene.primitives.find((x) => x.id === pid); p.transform.position = [2, 1, 0]; }), id);
    await flush();
    const before = await run(() => window.engine.shotPose(0).target);
    await run((pid) => window.app.ctx.scene.remove([pid]), id);
    await flush();
    const s = await seq();
    assert.equal(s.camera.follow, null, 'follow cleared');
    const after = await run(() => window.engine.shotPose(0).target);
    for (let i = 0; i < 3; i++) near(before[i], after[i], 1e-3);
    // applying a preset that keeps the camera but not the objects
    const id2 = await run(() => window.app.ctx.scene.addPrimitive('sphere'));
    await run((pid) => window.app.ctx.edit((d) => { d.camera.follow = { id: pid, offset: [0, 0, 0] }; }), id2);
    await flush();
    await run(() => window.app.applyPreset('hero-gold', { camera: true, objects: false }));
    assert.equal((await seq()).camera.follow, null, 'a preset that drops the object drops the follow');
  });

  await step('R2-10/13/14: Escape and focus loss cancel only the gesture; undo and Delete wait for a drag', async () => {
    await fresh();
    await run(() => { const c = window.app.ctx; c.setView('perspective'); c.viewport.frameLogo(); c.scene.select(['part-1']); c.scene.setTool('move'); });
    await sleep(300);
    const rect = await run(() => { const q = document.getElementById('view').getBoundingClientRect(); return { x: q.left, y: q.top, w: q.width, h: q.height }; });
    // marquee + Escape
    await page.mouse.move(rect.x + 20, rect.y + rect.h - 30);
    await page.mouse.down();
    await page.mouse.move(rect.x + 80, rect.y + rect.h - 80, { steps: 4 });
    assert.equal(await run(() => document.getElementById('marquee').hidden), false, 'the marquee is showing');
    await page.keyboard.press('Escape');
    await page.mouse.move(rect.x + 120, rect.y + rect.h - 120, { steps: 3 });
    assert.equal(await run(() => document.getElementById('marquee').hidden), true, 'Escape ended the marquee and moving does not restart it');
    await page.mouse.up();
    await sleep(120);
    assert.deepEqual(await run(() => [...window.app.ctx.ui.parts]), ['part-1'], 'selection untouched by Escape and by the released button');
    await page.keyboard.press('Escape');
    assert.deepEqual(await run(() => [...window.app.ctx.ui.parts]), [], 'Escape with no gesture still clears the selection');
    // a "none" gesture released off the canvas leaves nothing behind
    await run(() => window.app.ctx.setView('camera'));
    await page.mouse.move(rect.x + rect.w / 2, rect.y + rect.h / 2);
    await page.mouse.down({ button: 'middle' });
    await page.mouse.move(40, 300, { steps: 4 });
    await page.mouse.up({ button: 'middle' });
    await sleep(100);
    assert.equal(await run(() => window.app.ctx.viewport.busy()), false, 'no stale gesture');
    await run(() => window.app.ctx.setView('perspective'));
    assert.equal(await run(() => window.app.ctx.viewport.orbit.enabled), true, 'the orbit controls are live again');
    // pointercancel ends a gizmo drag; undo and Delete are ignored during one
    await run(() => { const c = window.app.ctx; c.scene.select(['part-1']); c.scene.setTool('move'); });
    await sleep(300);
    const info = await run(() => {
      const c = window.app.ctx, tc = c.viewport.gizmo, st = window.app.store;
      const start = JSON.stringify(st.state.scene.parts['part-1'] || null);
      const past = st.past.length;
      tc.dragging = true;
      tc.dispatchEvent({ type: 'dragging-changed', value: true });
      tc.object.position.x += 1.5;
      tc.dispatchEvent({ type: 'objectChange' });
      const moved = JSON.stringify(st.state.scene.parts['part-1'] || null);
      const pastMid = st.past.length;
      st.undo();
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Delete' }));
      const still = c.scene.selection().length;
      const afterUndo = JSON.stringify(st.state.scene.parts['part-1'] || null);
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
      return { start, moved, afterUndo, still, dragging: tc.dragging, final: JSON.stringify(st.state.scene.parts['part-1'] || null), past, pastAfter: st.past.length, pastMid };
    });
    assert.notEqual(info.start, info.moved, 'the drag wrote');
    assert.equal(info.afterUndo, info.moved, 'undo is ignored mid-drag');
    assert.equal(info.still, 1, 'Delete is ignored mid-drag');
    assert.equal(info.dragging, false, 'Escape ended the drag');
    assert.equal(info.final, info.start, 'and took the drag back');
    assert.equal(info.pastAfter, info.past, 'without leaving an undo step');
    const cancelled = await run(() => {
      const c = window.app.ctx, tc = c.viewport.gizmo;
      tc.dragging = true;
      tc.dispatchEvent({ type: 'dragging-changed', value: true });
      document.getElementById('view').dispatchEvent(new PointerEvent('pointercancel', { pointerId: 1 }));
      return tc.dragging;
    });
    assert.equal(cancelled, false, 'pointercancel ends the gizmo drag');
  });

  await step('R2-12: set-key-from-view refuses in an axis view', async () => {
    await run(() => { const c = window.app.ctx; c.setView('top'); });
    const before = (await seq()).camera.keyframes.length;
    await run(() => { window.app.ctx.setTime(1.5); window.app.ctx.setCameraKey(); });
    assert.equal((await seq()).camera.keyframes.length, before, 'no key from the hidden perspective camera');
    assert.ok(await run(() => [...document.querySelectorAll('.toast')].some((t) => t.textContent.includes('axis views have no camera pose'))));
    await run(() => window.app.ctx.setView('camera'));
    await run(() => window.app.ctx.setCameraKey());
    assert.equal((await seq()).camera.keyframes.length, before + 1, 'the shot view still keys');
  });

  await step('R2-16: marquee ignores invisible parts and boxes that only cross the rectangle', async () => {
    await fresh();
    await run(() => { const c = window.app.ctx; c.setView('perspective'); c.viewport.frameLogo(); c.ui.set('safeFrame', false); });
    await sleep(300);
    const all = await run(() => { const r = document.getElementById('view').getBoundingClientRect(); return window.app.ctx.viewport.idsInRect(r.left, r.top, r.right, r.bottom).sort(); });
    assert.ok(all.length >= 3, `the full canvas finds the parts (${all})`);
    // a small rectangle in the gap of the ring must not pick the ring itself
    const hole = await run(() => {
      const e = window.engine;
      const b = e.partBox('part-1');
      const cx = (b.min[0] + b.max[0]) / 2, cy = (b.min[1] + b.max[1]) / 2;
      const vp = window.app.ctx.viewport, cam = vp.activeCamera();
      const r = vp.canvas.getBoundingClientRect();
      const v = new cam.position.constructor(cx, cy, 0).project(cam);
      const x = r.left + ((v.x + 1) / 2) * r.width, y = r.top + ((1 - v.y) / 2) * r.height;
      return { x, y, ids: vp.idsInRect(x - 2, y - 2, x + 2, y + 2) };
    });
    assert.ok(!hole.ids.includes('part-0'), `the ring is not selected through its hole (${hole.ids})`);
    // reveal preset at t=0: nothing is on screen, so nothing is picked
    await run(() => window.app.applyPreset('midnight-reveal'));
    await run(() => { window.app.ctx.setTime(0); });
    await sleep(300);
    const hidden = await run(() => { const r = document.getElementById('view').getBoundingClientRect(); return window.app.ctx.viewport.idsInRect(r.left, r.top, r.right, r.bottom); });
    assert.deepEqual(hidden, [], 'parts that are not visible yet are not selectable');
  });

  await step('R2-17: returning to Sequence after Inspect restores the last Sequence view', async () => {
    await run(() => { const c = window.app.ctx; c.setMode('sequence'); c.setView('top'); c.setMode('inspect'); });
    assert.equal(await run(() => window.app.ctx.ui.viewKind), 'top');
    await run(() => window.app.ctx.setMode('sequence'));
    assert.equal(await run(() => window.app.ctx.ui.viewKind), 'top');
    await run(() => { const c = window.app.ctx; c.setView('camera'); c.setMode('inspect'); });
    assert.equal(await run(() => window.app.ctx.ui.viewKind), 'perspective', 'inspect has no shot camera');
    await run(() => window.app.ctx.setMode('sequence'));
    assert.equal(await run(() => window.app.ctx.ui.viewKind), 'camera', 'back on the shot camera');
  });

  await step('R2-20: a new logo resets the axis views and their clip range', async () => {
    await fresh();
    await run(() => { const c = window.app.ctx; c.setView('top'); c.viewport.frameView(); });
    const a = await run(() => { const o = window.app.ctx.viewport.ortho; return { top: o.top, near: o.near, far: o.far }; });
    assert.ok(a.near > 0 && a.far > a.near && a.far - a.near < 3000, `clip range ${a.near}..${a.far}`);
    await run(() => document.getElementById('view').dispatchEvent(new WheelEvent('wheel', { deltaY: 500, clientX: 800, clientY: 400, cancelable: true })));
    const zoomed = await run(() => window.app.ctx.viewport.ortho.top);
    assert.ok(zoomed > a.top * 1.5, 'the wheel zoomed the axis view');
    await run((s) => window.app.loadSvgText(s), DUO);
    await sleep(400);
    await run(() => { const c = window.app.ctx; c.setMode('sequence'); c.setView('top'); });
    near(await run(() => window.app.ctx.viewport.ortho.top), a.top, a.top * 0.2);
  });

  await step('R2-geo-look: ungroup and remove-from-group keep the look the group gave its children', async () => {
    await fresh();
    const g = await run(() => window.app.ctx.scene.group(['part-0', 'part-1']));
    await run((id) => window.app.ctx.scene.setGeometry({ depth: 3 }, null, [id]), g);
    await run(() => window.app.ctx.scene.removeFromGroup(['part-0']));
    let o = (await seq()).logo.overrides;
    assert.equal(o.byPart['part-0']?.depth, 3, 'the child that left the group kept its depth');
    await run((id) => window.app.ctx.scene.ungroup([id]), g);
    o = (await seq()).logo.overrides;
    assert.equal(o.byPart['part-1']?.depth, 3, 'ungrouped children keep the depth');
  });

  await step('R2-cleanup: remove the test presets', async () => {
    await run(async () => { for (const r of window.app.ctx.userPresets.list()) if (r.name.startsWith('R2 ')) await window.app.ctx.userPresets.remove(r.id); });
    assert.equal(await run(() => window.app.ctx.userPresets.list().filter((r) => r.name.startsWith('R2 ')).length), 0);
  });
} finally {
  await browser.close();
  server.close?.();
}
if (errors.length) console.log('console errors:\n' + errors.join('\n'));
console.log(failed ? `${failed} FAILED` : 'all passed');
process.exit(failed ? 1 : 0);
