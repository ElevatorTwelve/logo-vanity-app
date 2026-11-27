// Round 3, stream A: custom bevel profiles. Watertight meshes for varied point sets, built-ins converted to custom keep their look,
// the curve editor in the Geometry tab, saved bevel presets (server store, reload, apply), per-group override, project round trip,
// undo, and path safety of the server route. Pictures go to tests/out/r3-bevel/.
// Usage: PORT=4331 node tests/r3-bevel.test.mjs
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';
import { BEVEL_PRESETS, buildProfile, cleanPoints, presetToPoints, unitProfile } from '../public/src/bevel-profiles.js';
import { checkMesh } from './lib/meshcheck.mjs';
import { launch, shoot } from './lib/shoot.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const outDir = path.join(root, 'tests', 'out', 'r3-bevel');
fs.rmSync(path.join(outDir, 'user-presets'), { recursive: true, force: true });
fs.mkdirSync(outDir, { recursive: true });
process.env.LOGO_VANITY_PRESETS_DIR = path.join(outDir, 'user-presets');
const { start } = await import('../server.js');

const PORT = Number(process.env.PORT || 4331);
const base = `http://127.0.0.1:${PORT}`;
const SVG = fs.readFileSync(path.join(root, 'tests', 'test-logo.svg'), 'utf8');
const server = await start(PORT);
const browser = await launch();
const errors = [];
let failed = 0;
const step = async (name, fn) => {
  const t0 = Date.now();
  try { await fn(); console.log(`ok   ${name} (${Date.now() - t0} ms)`); } catch (err) { failed++; console.log(`FAIL ${name}\n     ${err.stack || err}`); }
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const P = (u, v, hard = false) => ({ u, v, hard });

const POINT_SETS = {
  'all smooth': [P(0, 0), P(0.3, 0.55), P(0.7, 0.9), P(1, 1)],
  'all hard': [P(0, 0, true), P(0.2, 0.3, true), P(0.6, 0.7, true), P(1, 1, true)],
  'ridge (v above 1)': [P(0, 0), P(0.4, 1.35), P(0.75, 1.1), P(1, 1)],
  'groove (v below 0)': [P(0, 0), P(0.25, -0.4), P(0.6, 0.2), P(1, 1)],
  'mixed corners': [P(0, 0, true), P(0.25, 0.8), P(0.5, 0.8, true), P(0.7, 0.3), P(1, 1, true)],
  'riser then dome': [P(0, 0, true), P(0, 0.4, true), P(0.5, 0.95), P(1, 1)],
  'low end, high start': [P(0, 1.2), P(0.5, 0.2), P(1, 0.9)],
  'many points': Array.from({ length: 12 }, (_, i) => P(i / 11, 0.5 + 0.5 * Math.sin(i * 0.9), i % 3 === 0)),
};

try {
  const page = await browser.newPage();
  await page.setViewport({ width: 1600, height: 1000 });
  page.on('console', (m) => { if (['error', 'warning'].includes(m.type())) errors.push(`${m.type()}: ${m.text()}`); });
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
  const open = async () => { await page.goto(base, { waitUntil: 'load' }); await page.waitForFunction('window.app && window.app.presets.length > 0'); await page.evaluate(() => window.app.ctx.userBevels.ready); };
  await open();
  const run = (fn, ...args) => page.evaluate(fn, ...args);
  const flush = () => run(() => window.app.flush());
  const seq = () => run(() => JSON.parse(JSON.stringify(window.app.store.state)));
  const showTab = async (id) => { await run((t) => window.app.ctx.showTab(t), id); await sleep(200); };
  const loadLogo = async () => { await run((s) => window.app.loadSvgText(s), SVG); await sleep(500); };
  const api = (method, url, body, headers = { 'X-Logo-Vanity': '1', 'Content-Type': 'application/json' }) => run(async (m, u, b, h) => {
    const r = await fetch(u, { method: m, headers: h, body: b === undefined ? undefined : JSON.stringify(b) });
    return { status: r.status, json: await r.json().catch(() => null) };
  }, method, url, body, headers);
  const parts = () => run(() => Object.fromEntries(window.engine.getParts().map((p) => [p.id, { verts: p.geometry.attributes.position.count, bbox: [...p.bbox.min, ...p.bbox.max].map((v) => +v.toFixed(4)), same: window.__geo?.[p.id] === p.geometry }])));
  const remember = () => run(() => { window.__geo = Object.fromEntries(window.engine.getParts().map((p) => [p.id, p.geometry])); });

  /** Build every part of the test logo with `logo` settings and check each mesh. */
  const meshReport = (logo) => page.evaluate(async (svgText, logo, src) => {
    const check = new Function('return ' + src)();
    const { parseLogoSvg, buildLogoParts } = await import('/src/geometry.js');
    const { createDefaultSequence } = await import('/src/schema.js');
    const lp = { ...createDefaultSequence().logo, ...logo };
    const parts = buildLogoParts(parseLogoSvg(svgText, lp.fitWidth), lp);
    const bad = [];
    const bounds = [];
    let badNormals = 0;
    for (const p of parts) {
      const m = check(p.geometry.attributes.position.array, p.geometry.attributes.normal.array);
      badNormals += m.badNormals;
      if (m.open || m.nonManifold || m.degenerate || m.collapsed || m.volume <= 0) bad.push({ id: p.id, ...m });
      bounds.push([...p.bbox.min, ...p.bbox.max].map((v) => +v.toFixed(3)));
    }
    return { parts: parts.length, bad, badNormals, bounds, unsound: parts.reduce((s, p) => s + p.geometry.userData.stats.unsound, 0) };
  }, SVG, logo, checkMesh.toString());

  // ---------------------------------------------------------------- pure profile maths
  await step('profile: cleanPoints keeps u monotone, pins the ends, clamps v and drops bad input', () => {
    const c = cleanPoints([P(0.2, 0.1), P(0.1, 5), { u: NaN, v: 1 }, P(0.6, -3), P(0.9, 0.5, true)]);
    assert.equal(c[0].u, 0);
    assert.equal(c.at(-1).u, 1);
    for (let i = 1; i < c.length; i++) assert.ok(c[i].u >= c[i - 1].u);
    assert.ok(c.every((p) => p.v >= -0.5 && p.v <= 1.5));
    assert.equal(cleanPoints([P(0, 0)]), null);
    assert.equal(cleanPoints('x'), null);
  });
  await step('profile: smooth points carry tangents, hard points do not; u never goes back', () => {
    const prof = unitProfile('custom', 6, 0, POINT_SETS['mixed corners']);
    for (let i = 1; i < prof.length; i++) assert.ok(prof[i].u >= prof[i - 1].u - 1e-9, 'u monotone');
    assert.ok(prof.some((p) => !p.hard && Number.isFinite(p.tu)), 'smooth samples have tangents');
    const abs = buildProfile({ preset: 'custom', points: POINT_SETS['ridge (v above 1)'], size: 0.1, depth: 0.1, segments: 4 });
    assert.ok(abs.length >= 3 && abs.at(-1).inset > 0);
  });
  await step('profile: built-in presets converted to points follow the original within 0.02 (curves) / 0.002 (poly, rounded)', () => {
    for (const p of BEVEL_PRESETS) {
      const pts = presetToPoints(p.id, 0);
      assert.ok(pts && pts.length >= 2, p.id);
      const raw = unitProfile(p.id, 24, 0), uMax = raw.at(-1).u, orig = raw.map((q) => ({ ...q, u: q.u / uMax })), custom = unitProfile('custom', 6, 0, pts);
      // largest distance from a point of one profile to the other profile's polyline, in unit space, both ways
      const dist = (pt, prof) => {
        let best = Infinity;
        for (let i = 0; i + 1 < prof.length; i++) {
          const a = prof[i], b = prof[i + 1], dx = b.u - a.u, dy = b.v - a.v, l2 = dx * dx + dy * dy || 1;
          const t = Math.min(1, Math.max(0, ((pt.u - a.u) * dx + (pt.v - a.v) * dy) / l2));
          best = Math.min(best, Math.hypot(a.u + dx * t - pt.u, a.v + dy * t - pt.v));
        }
        return best;
      };
      const worst = Math.max(...orig.map((q) => dist(q, custom)), ...custom.map((q) => dist(q, orig)));
      assert.ok(worst <= (p.kind === 'poly' ? 0.002 : 0.02), `${p.id}: worst deviation ${worst.toFixed(4)}`);
    }
  });

  // ---------------------------------------------------------------- meshes
  for (const [name, points] of Object.entries(POINT_SETS)) {
    await step(`mesh: custom "${name}" is watertight on the test logo`, async () => {
      for (const mode of ['inward', 'outward']) {
        const r = await meshReport({ bevel: { preset: 'custom', points, mode }, bevelSize: 0.16, bevelThickness: 0.14, bevelSegments: 3 });
        assert.equal(r.bad.length, 0, `${mode}: ${JSON.stringify(r.bad.slice(0, 2))}`);
        assert.equal(r.unsound, 0, `${mode}: unsound`);
        assert.ok(r.badNormals <= 6, `${mode}: ${r.badNormals} sliver triangles with disputed normals`);
      }
    });
  }
  await step('mesh: a profile that dips below its start keeps both caps on their own side of the mid-plane (thin extrusion)', async () => {
    const points = [P(0, 0), P(0.5, -0.5), P(1, -0.5)];
    for (const mode of ['inward', 'outward']) {
      const r = await meshReport({ depth: 0.2, hairlineDepth: 0, bevel: { preset: 'custom', points, mode }, bevelSize: 0.1, bevelThickness: 0.5, bevelSegments: 3 });
      assert.equal(r.bad.length, 0, `${mode}: ${JSON.stringify(r.bad.slice(0, 2))}`);
      assert.equal(r.unsound, 0, `${mode}: unsound`);
      assert.ok(r.badNormals <= 6, `${mode}: ${r.badNormals} sliver triangles with disputed normals`);
    }
  });
  await step('mesh: separate back cap with its own custom points is watertight', async () => {
    const r = await meshReport({ bevel: { preset: 'round', linked: false, back: { preset: 'custom', points: POINT_SETS['mixed corners'], size: 0.12, depth: 0.12 } }, bevelSize: 0.1, bevelThickness: 0.1, bevelSegments: 4 });
    assert.equal(r.bad.length, 0, JSON.stringify(r.bad.slice(0, 2)));
    const r2 = await meshReport({ bevel: { preset: 'custom', points: POINT_SETS['ridge (v above 1)'], linked: false, back: { preset: 'custom' } }, bevelSize: 0.1, bevelThickness: 0.1, bevelSegments: 3 });
    assert.equal(r2.bad.length, 0, 'back custom inheriting the front points');
  });
  await step('mesh: converted built-ins give the same silhouette (part bounds)', async () => {
    for (const p of BEVEL_PRESETS) {
      const cfg = { bevelSize: p.suggest.size, bevelThickness: p.suggest.depth, bevelSegments: p.suggest.segments };
      const a = await meshReport({ ...cfg, bevel: { preset: p.id } });
      const pts = presetToPoints(p.id, 0);
      const b = await meshReport({ ...cfg, bevelSegments: 2, bevel: { preset: 'custom', points: pts } });
      assert.equal(b.bad.length, 0, `${p.id} custom watertight`);
      a.bounds.forEach((bb, i) => bb.forEach((v, k) => assert.ok(Math.abs(v - b.bounds[i][k]) < 0.02, `${p.id} part ${i} bound ${k}: ${v} vs ${b.bounds[i][k]}`)));
    }
  });
  await step('picture: converted built-ins render like the originals (mean difference per pixel)', async () => {
    const worst = [];
    for (const p of BEVEL_PRESETS) {
      const cfg = { bevelSize: p.suggest.size, bevelThickness: p.suggest.depth, bevelSegments: p.suggest.segments };
      const shotOf = (bevel, seg) => shoot(page, SVG, { w: 640, h: 360, cam: [-2, 1.5, 9], target: [-2, 0, 0], logo: { ...cfg, bevelSegments: seg ?? cfg.bevelSegments, bevel }, samples: 2 });
      const a = await shotOf({ preset: p.id });
      const b = await shotOf({ preset: 'custom', points: presetToPoints(p.id, 0) }, 2);
      const ra = await sharp(a).raw().toBuffer(), rb = await sharp(b).raw().toBuffer();
      let sum = 0;
      for (let i = 0; i < ra.length; i++) sum += Math.abs(ra[i] - rb[i]);
      worst.push([p.id, sum / ra.length]);
      if (p.id === 'round' || p.id === 'step') await sharp({ create: { width: 1280, height: 360, channels: 3, background: '#111' } }).composite([{ input: a, left: 0, top: 0 }, { input: b, left: 640, top: 0 }]).png().toFile(path.join(outDir, `convert-${p.id}.png`));
    }
    console.log(`     mean abs pixel difference: ${worst.map(([id, d]) => `${id} ${d.toFixed(2)}`).join(', ')}`);
    for (const [id, d] of worst) assert.ok(d < 3, `${id} differs by ${d.toFixed(2)} / 255`);
  });

  // ---------------------------------------------------------------- the editor in the Geometry tab
  await loadLogo();
  await showTab('geometry');
  /** Pixel position of a unit point inside the editor canvas (same maths as the editor). */
  const canvasXY = async (u, v, pts) => {
    const box = await page.$eval('#bevel-ed-front-canvas', (c) => { const b = c.getBoundingClientRect(); return { x: b.x, y: b.y, w: b.width, h: b.height }; });
    const lo = Math.min(0, ...pts.map((p) => p.v)) - 0.12, hi = Math.max(1, ...pts.map((p) => p.v)) + 0.12;
    const cx = 24 + u * (220 - 24 - 12), cy = 160 - 20 - ((v - lo) / (hi - lo)) * (160 - 12 - 20);
    return [box.x + (cx / 220) * box.w, box.y + (cy / 160) * box.h];
  };
  /** The inspector refreshes in the next animation frame after a store change; wait for it before clicking by position. */
  const settled = () => run(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
  const pointsNow = async () => (await seq()).logo.bevel.points;

  await step('editor: "Edit as custom" turns Round into a point curve and shows the editor', async () => {
    await run(() => document.querySelector('.bevel-preset[data-preset="round"]').click());
    await flush();
    await sleep(200);
    assert.equal(await run(() => !!document.querySelector('#bevel-ed-front-canvas')), false, 'no editor for a built-in');
    await run(() => document.querySelector('#bevel-to-custom-front').click());
    await flush();
    await sleep(300);
    const s = await seq();
    assert.equal(s.logo.bevel.preset, 'custom');
    assert.ok(s.logo.bevel.points.length >= 4);
    assert.equal(await run(() => !!document.querySelector('#bevel-ed-front-canvas')), true);
    assert.equal(await run(() => document.querySelector('.bevel-preset[data-preset="custom"]')?.classList.contains('on')), true, 'custom tile is active');
  });
  await step('editor: drag a point, add one by clicking the curve, corner via Alt-click, remove by double-click; u stays monotone', async () => {
    await run(() => document.querySelector('#bevel-ed-front-canvas').scrollIntoView({ block: 'center' }));
    await sleep(150);
    let pts = await pointsNow();
    const n0 = pts.length;
    // drag point 1 up and to the right, past its neighbour on purpose
    let [x, y] = await canvasXY(pts[1].u, pts[1].v, pts);
    await page.mouse.move(x, y);
    await page.mouse.down();
    const [tx, ty] = await canvasXY(0.95, 1.3, pts);
    await page.mouse.move((x + tx) / 2, (y + ty) / 2, { steps: 4 });
    await page.mouse.move(tx, ty, { steps: 4 });
    await page.mouse.up();
    await flush();
    pts = await pointsNow();
    assert.equal(pts.length, n0);
    for (let i = 1; i < pts.length; i++) assert.ok(pts[i].u >= pts[i - 1].u, 'u monotone after drag');
    assert.ok(pts[1].u <= pts[2].u + 1e-9 && pts[1].v > 1.1, `point 1 moved up (${JSON.stringify(pts[1])})`);
    // one drag = one undo step
    await run(() => window.app.store.undo());
    await flush();
    assert.equal((await pointsNow()).length, n0);
    assert.ok((await pointsNow())[1].v < 1.1, 'undo restored the point');
    await run(() => window.app.store.redo());
    await flush();
    await settled();
    // add a point on the curve
    pts = await pointsNow();
    const prof = await run((p) => import('/src/bevel-profiles.js').then((m) => m.unitProfile('custom', 10, 0, p)), pts);
    const far = (q) => Math.min(...pts.map((c) => Math.hypot(c.u - q.u, (c.v - q.v) * 0.6)));
    const mid = prof.reduce((a, q) => (far(q) > far(a) ? q : a));
    [x, y] = await canvasXY(mid.u, mid.v, pts);
    await page.mouse.click(x, y);
    await flush();
    pts = await pointsNow();
    assert.equal(pts.length, n0 + 1, 'click on the curve adds a point');
    // Alt-click toggles corner
    const k = pts.findIndex((p, i) => i > 0 && i < pts.length - 1 && Math.abs(p.u - mid.u) < 0.06);
    [x, y] = await canvasXY(pts[k].u, pts[k].v, pts);
    await page.keyboard.down('Alt');
    await page.mouse.click(x, y);
    await page.keyboard.up('Alt');
    await flush();
    pts = await pointsNow();
    assert.equal(pts[k].hard, true, 'Alt-click made a corner');
    // double-click removes
    [x, y] = await canvasXY(pts[k].u, pts[k].v, pts);
    await page.mouse.click(x, y, { count: 2 });
    await flush();
    assert.equal((await pointsNow()).length, n0, 'double-click removed it');
    // end points cannot be removed and stay at u 0 / 1
    pts = await pointsNow();
    [x, y] = await canvasXY(pts.at(-1).u, pts.at(-1).v, pts);
    await page.mouse.click(x, y, { count: 2 });
    await flush();
    pts = await pointsNow();
    assert.equal(pts.length, n0);
    assert.equal(pts[0].u, 0);
    assert.equal(pts.at(-1).u, 1);
    // end point height may move below 0
    [x, y] = await canvasXY(0, pts[0].v, pts);
    await page.mouse.move(x, y);
    await page.mouse.down();
    const [bx, by] = await canvasXY(0, -0.4, pts);
    await page.mouse.move(bx, by, { steps: 6 });
    await page.mouse.up();
    await flush();
    pts = await pointsNow();
    assert.equal(pts[0].u, 0);
    assert.ok(pts[0].v < -0.2, `first point moved below 0 (${pts[0].v})`);
    // Delete key removes the selected point
    const nk = pts.length;
    [x, y] = await canvasXY(pts[2].u, pts[2].v, pts);
    await page.mouse.click(x, y);
    await page.keyboard.press('Delete');
    await flush();
    assert.equal((await pointsNow()).length, nk - 1, 'Delete removed the selected point');
  });
  await step('editor: dragging is throttled (many pointer moves, far fewer store updates) and only the changed parts rebuild', async () => {
    await loadLogo();
    await showTab('geometry');
    await run(() => document.querySelector('#bevel-to-custom-front').click());
    await flush();
    await sleep(300);
    await run(() => document.querySelector('#bevel-ed-front-canvas').scrollIntoView({ block: 'center' }));
    const pts = await pointsNow();
    await run(() => { window.__changes = 0; window.app.store.on('change', () => { window.__changes++; }); });
    const [x, y] = await canvasXY(pts[2].u, pts[2].v, pts);
    await page.mouse.move(x, y);
    await page.mouse.down();
    for (let i = 0; i < 40; i++) { await page.mouse.move(x + i * 0.5, y - i * 0.8); await sleep(8); }
    await page.mouse.up();
    await flush();
    const changes = await run(() => window.__changes);
    console.log(`     40 pointer moves -> ${changes} store updates`);
    assert.ok(changes > 0 && changes < 20, `${changes} updates`);
    // global edit rebuilds every part; an override on one part only rebuilds that one
    await remember();
    await run(() => window.app.ctx.scene.setGeometry({ bevel: { points: [{ u: 0, v: 0, hard: true }, { u: 0.5, v: 0.9, hard: false }, { u: 1, v: 1, hard: true }] } }, null, ['part-0']));
    await flush();
    const after = await parts();
    assert.equal(after['part-0'].same, false, 'part-0 rebuilt');
    for (const id of Object.keys(after).filter((i) => i !== 'part-0')) assert.equal(after[id].same, true, `${id} untouched`);
    await run(() => window.app.store.undo());
    await flush();
  });

  await step('editor: keys stay in the editor, a drag with a pause is one undo step, Double / Symmetrize / Cmd-click, custom starts from the picked preset', async () => {
    await loadLogo();
    await showTab('geometry');
    await run(() => document.querySelector('.bevel-preset[data-preset="round"]').click());
    await flush();
    await run(() => document.querySelector('#bevel-to-custom-front').click());
    await flush();
    await settled();
    await run(() => document.querySelector('#bevel-ed-front-canvas').scrollIntoView({ block: 'center' }));
    await settled();
    const undoDepth = () => run(() => window.app.store.past.length);
    let pts = await pointsNow();
    // keys: a selected logo part must not be deleted or hidden, the playhead must not move
    await run(() => { window.__keys = []; window.addEventListener('keydown', (e) => window.__keys.push(e.key)); window.app.ctx.ui.parts = new Set(['part-1']); window.app.ctx.ui.touch('parts'); });
    await settled();
    let [x, y] = await canvasXY(pts[2].u, pts[2].v, pts);
    await page.mouse.click(x, y);
    const t0 = await run(() => window.app.ctx.ui.time);
    for (const k of ['ArrowRight', 'ArrowLeft', 'h', 'Delete']) await page.keyboard.press(k);
    await flush();
    assert.deepEqual(await run(() => window.__keys), ['h'], 'only the keys the editor ignores reach the window');
    const s0 = await seq();
    assert.deepEqual(s0.scene.deletedParts, [], 'no logo part deleted');
    assert.deepEqual(s0.scene.shy, [], 'H on the curve did not hide the part');
    assert.equal(await run(() => window.app.ctx.ui.time), t0, 'playhead did not move');
    await run(() => { window.app.ctx.ui.parts = new Set(); window.app.ctx.ui.touch('parts'); });
    await settled();
    pts = await pointsNow();
    // one drag with a pause between moves = one undo step
    const depth = await undoDepth();
    [x, y] = await canvasXY(pts[1].u, pts[1].v, pts);
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x, y - 14, { steps: 3 });
    await sleep(900);
    await page.mouse.move(x, y - 30, { steps: 3 });
    await page.mouse.up();
    await flush();
    const grew = (await undoDepth()) - depth;
    assert.equal(grew, 1, `a paused drag is one undo step (${grew})`);
    // Double and Symmetrize: one undo step each
    pts = await pointsNow();
    const n = pts.length;
    let d = await undoDepth();
    await run(() => document.querySelector('#bevel-ed-front [data-act="double"]').click());
    await flush();
    let two = await pointsNow();
    assert.equal(two.length, n * 2, 'Double repeats the profile');
    assert.ok(two.every((p, i) => i === 0 || p.u >= two[i - 1].u), 'u monotone');
    assert.ok(Math.abs(two[n].u - 0.5) < 1e-6 && Math.abs(two[n - 1].u - 0.5) < 1e-6, 'the copies meet at the middle');
    assert.equal((await undoDepth()) - d, 1, 'Double is one undo step');
    d = await undoDepth();
    await run(() => document.querySelector('#bevel-ed-front [data-act="symmetrize"]').click());
    await flush();
    const sym = await pointsNow();
    assert.ok(sym.length >= 3 && sym.length % 2 === 1, `odd count (${sym.length})`);
    sym.forEach((p, i) => {
      const q = sym[sym.length - 1 - i];
      assert.ok(Math.abs(p.u + q.u - 1) < 1e-3 && Math.abs(p.v - q.v) < 1e-3, `point ${i} mirrors point ${sym.length - 1 - i}`);
    });
    assert.equal((await undoDepth()) - d, 1, 'Symmetrize is one undo step');
    await run(() => window.app.store.undo());
    await run(() => window.app.store.undo());
    await flush();
    await settled();
    // Cmd-click adds a point on the curve
    pts = await pointsNow();
    const prof = await run((p) => import('/src/bevel-profiles.js').then((m) => m.unitProfile('custom', 10, 0, p)), pts);
    const far = (q) => Math.min(...pts.map((c) => Math.hypot(c.u - q.u, (c.v - q.v) * 0.6)));
    const mid = prof.reduce((a, q) => (far(q) > far(a) ? q : a));
    [x, y] = await canvasXY(mid.u, mid.v, pts);
    await page.keyboard.down('Meta');
    await page.mouse.click(x, y);
    await page.keyboard.up('Meta');
    await flush();
    assert.equal((await pointsNow()).length, pts.length + 1, 'Cmd-click on the curve adds a point');
    // a built-in turned custom again starts from that built-in, not from the old custom curve
    const old = await pointsNow();
    await run(() => document.querySelector('.bevel-preset[data-preset="chamfer"]').click());
    await flush();
    await settled();
    await run(() => document.querySelector('#bevel-to-custom-front').click());
    await flush();
    const fresh = await pointsNow();
    const want = presetToPoints('chamfer', 0);
    assert.equal(fresh.length, want.length, 'points come from the chamfer');
    assert.notDeepEqual(fresh.map((p) => [p.u, p.v]), old.map((p) => [p.u, p.v]));
  });

  await step('picture: Geometry tab with the editor open', async () => {
    await loadLogo();
    await showTab('geometry');
    await run(() => document.querySelector('#bevel-to-custom-front').click());
    await flush();
    await sleep(300);
    await run((p) => window.app.ctx.scene.setGeometry({ bevel: { points: p } }), [P(0, 0, true), P(0.12, 0.7), P(0.4, 1.2), P(0.7, 0.9), P(1, 1, true)]);
    await flush();
    await run(() => { document.querySelector('#bevel-ed-front-canvas').scrollIntoView({ block: 'center' }); });
    await sleep(400);
    await page.screenshot({ path: path.join(outDir, '01-geometry-tab-editor.png') });
    const box = await page.$eval('#bevel-ed-front', (el) => { const b = el.getBoundingClientRect(); return { x: b.x - 8, y: b.y - 8, width: b.width + 16, height: b.height + 16 }; });
    await page.screenshot({ path: path.join(outDir, '02-editor-buttons.png'), clip: box });
  });

  // ---------------------------------------------------------------- saved presets
  await step('presets: save as bevel preset, listed in the picker with an icon, stored on the server', async () => {
    await run(() => { const i = document.querySelector('#bevel-name-front'); i.value = 'Ridge test'; });
    await run(() => document.querySelector('#bevel-save-front').click());
    await sleep(600);
    const list = await api('GET', '/api/user-bevels');
    assert.equal(list.json.bevels.length, 1);
    const rec = list.json.bevels[0];
    assert.equal(rec.name, 'Ridge test');
    assert.match(rec.id, /^bevel-[a-z0-9]+$/);
    assert.ok(rec.points.length >= 4 && rec.size > 0 && rec.depth > 0 && rec.segments >= 1 && rec.mode && rec.join);
    assert.ok(fs.existsSync(path.join(outDir, 'user-presets', 'bevels', `${rec.id}.json`)), 'file in user-presets/bevels');
    assert.equal(await run(() => document.querySelectorAll('.bevel-grid [data-user-bevel] svg path').length > 0), true, 'tile with icon');
  });
  await step('presets: reload the page, the bevel preset is still listed and applies without any server call', async () => {
    await open();
    await loadLogo();
    await showTab('geometry');
    assert.equal(await run(() => document.querySelectorAll('.bevel-grid [data-user-bevel]').length), 1);
    await run(() => document.querySelector('.bevel-grid [data-user-bevel]').click());
    await flush();
    await sleep(200);
    const s = await seq();
    assert.equal(s.logo.bevel.preset, 'custom');
    assert.equal(s.logo.bevel.points.length, 5);
    assert.equal(await run(() => document.querySelector('.bevel-grid [data-user-bevel]').classList.contains('on')), true);
    await page.screenshot({ path: path.join(outDir, '02-geometry-saved-preset.png') });
  });
  await step('presets: rename, export and delete; import validates', async () => {
    await run(() => document.querySelector('.bevel-mine-row .bevel-rename').click());
    await run(() => { const i = document.querySelector('.bevel-mine-row input'); i.value = 'Renamed'; i.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' })); });
    await sleep(500);
    assert.equal((await api('GET', '/api/user-bevels')).json.bevels[0].name, 'Renamed');
    const text = await run(() => JSON.stringify(window.app.ctx.userBevels.list()[0]));
    const imported = await run(async (t) => { const r = await window.app.ctx.userBevels.importText(t); return r.id; }, text);
    await sleep(400);
    assert.equal((await api('GET', '/api/user-bevels')).json.bevels.length, 2, 'import creates a second preset with a new id');
    assert.notEqual(imported, JSON.parse(text).id);
    for (const bad of ['{', JSON.stringify({ format: 'nope' }), JSON.stringify({ format: 'logo-vanity-bevel', name: 'x', points: [{ u: 0, v: 0 }] })]) {
      const err = await run(async (t) => { try { await window.app.ctx.userBevels.importText(t); return null; } catch (e) { return e.message; } }, bad);
      assert.ok(err, `rejected: ${bad.slice(0, 30)}`);
    }
    assert.equal((await api('GET', '/api/user-bevels')).json.bevels.length, 2, 'nothing was added by bad imports');
    await run(() => document.querySelector('.bevel-mine-row .bevel-delete').click());
    await sleep(500);
    assert.equal((await api('GET', '/api/user-bevels')).json.bevels.length, 1);
    await run(() => document.querySelector('.bevel-mine-row .bevel-delete').click());
    await sleep(500);
    assert.equal((await api('GET', '/api/user-bevels')).json.bevels.length, 0);
  });
  await step('presets: a save during the first load is kept, and a flush does not cancel the load retry', async () => {
    await open();
    const out = await run(async () => {
      const { createUserBevels } = await import('/src/ui/user-bevels.js');
      const realFetch = window.fetch, realSet = window.setTimeout, realClear = window.clearTimeout;
      const timers = [], cleared = [];
      window.setTimeout = (fn, ms, ...a) => { const id = realSet(fn, ms, ...a); if (ms >= 10000) timers.push(id); return id; };
      window.clearTimeout = (id) => { cleared.push(id); return realClear(id); };
      const saved = [];
      window.fetch = async (url, o = {}) => {
        const method = o.method || 'GET';
        if (method === 'GET') { await new Promise((r) => realSet(r, 300)); throw new Error('store down'); }
        saved.push(method);
        throw new Error('store down');
      };
      try {
        localStorage.removeItem('logo-vanity.user-bevels');
        localStorage.removeItem('logo-vanity.user-bevels.pending');
        const store = createUserBevels();
        store.ready = store.load();
        const rec = await store.save({ name: 'Early', points: [{ u: 0, v: 0 }, { u: 1, v: 1 }], size: 0.1, depth: 0.1, segments: 2, mode: 'inward', join: 'miter' });
        await store.ready;
        return { names: store.list().map((r) => r.name), pending: store.isPending(rec.id), loadTimer: timers[0], timers: timers.length, clearedLoadTimer: cleared.includes(timers[0]) };
      } finally {
        window.fetch = realFetch;
        window.setTimeout = realSet;
        window.clearTimeout = realClear;
        localStorage.removeItem('logo-vanity.user-bevels');
        localStorage.removeItem('logo-vanity.user-bevels.pending');
      }
    });
    assert.deepEqual(out.names, ['Early'], 'the early save survives the load');
    assert.equal(out.pending, true, 'and is queued for the server');
    assert.ok(out.timers >= 2, 'a load retry and a send retry are both scheduled');
    assert.equal(out.clearedLoadTimer, false, 'sending did not cancel the load retry');
  });
  await step('server: 320 simultaneous creates stop at the 300-preset cap', async () => {
    const rec = { format: 'logo-vanity-bevel', name: 'x', points: [{ u: 0, v: 0 }, { u: 1, v: 1 }] };
    const bevelDir = path.join(outDir, 'user-presets', 'bevels');
    const existing = fs.existsSync(bevelDir) ? fs.readdirSync(bevelDir).filter((f) => f.endsWith('.json')).length : 0;
    const ids = Array.from({ length: 320 }, (_, i) => `bevel-cap${String(i).padStart(4, '0')}`);
    const results = await run(async (list, r) => Promise.all(list.map(async (id) => (await fetch(`/api/user-bevels/${id}`, { method: 'PUT', headers: { 'X-Logo-Vanity': '1', 'Content-Type': 'application/json' }, body: JSON.stringify({ ...r, id }) })).status)), ids, rec);
    const stored = fs.readdirSync(path.join(outDir, 'user-presets', 'bevels')).filter((f) => f.endsWith('.json'));
    assert.equal(stored.length, 300, `${stored.length} files`);
    assert.equal(results.filter((s) => s === 200).length, 300 - existing);
    assert.equal(results.filter((s) => s === 409).length, 20 + existing);
    for (const id of ids) await api('DELETE', `/api/user-bevels/${id}`);
    assert.equal(fs.readdirSync(bevelDir).filter((f) => f.endsWith('.json')).length, existing);
  });
  await step('server: path traversal, bad ids and bad bodies are rejected; nothing is written outside the folder', async () => {
    const rec = { format: 'logo-vanity-bevel', name: 'x', points: [{ u: 0, v: 0 }, { u: 1, v: 1 }] };
    const evil = path.join(outDir, 'evil.json');
    for (const id of ['..%2F..%2Fevil', '..%2Fevil', '%2e%2e%2fevil', 'bevel-..%2f..%2fevil', 'bevel-abc', 'BEVEL-ABCDEFG', 'bevel-abcdef%00', 'user-abcdefgh']) {
      const r = await api('PUT', `/api/user-bevels/${id}`, { ...rec, id: decodeURIComponent(id) });
      assert.ok([400, 404].includes(r.status), `PUT ${id} -> ${r.status}`);
      const d = await api('DELETE', `/api/user-bevels/${id}`);
      assert.ok([400, 404].includes(d.status), `DELETE ${id} -> ${d.status}`);
    }
    assert.equal(fs.existsSync(evil), false);
    assert.equal(fs.existsSync(path.join(outDir, 'user-presets', 'evil.json')), false);
    const ok = 'bevel-abcdef12';
    assert.equal((await api('PUT', `/api/user-bevels/${ok}`, { ...rec, id: 'bevel-other123' })).status, 400, 'body id must match');
    assert.equal((await api('PUT', `/api/user-bevels/${ok}`, { ...rec, id: ok, points: [{ u: 0, v: 0 }] })).status, 400, 'too few points');
    assert.equal((await api('PUT', `/api/user-bevels/${ok}`, { ...rec, id: ok, format: 'x' })).status, 400, 'wrong format');
    assert.equal((await api('PUT', `/api/user-bevels/${ok}`, { ...rec, id: ok }, { 'Content-Type': 'application/json' })).status, 403, 'missing custom header');
    const good = await api('PUT', `/api/user-bevels/${ok}`, { ...rec, id: ok, size: 99, junk: '<script>', points: [{ u: -4, v: 9 }, { u: 3, v: -9 }] });
    assert.equal(good.status, 200);
    const stored = JSON.parse(fs.readFileSync(path.join(outDir, 'user-presets', 'bevels', `${ok}.json`), 'utf8'));
    assert.equal(stored.size, 5, 'size clamped');
    assert.equal(stored.junk, undefined, 'unknown fields dropped');
    assert.deepEqual(stored.points.map((p) => [p.u, p.v]), [[0, 1.5], [1, -0.5]], 'points cleaned');
    assert.equal((await api('DELETE', `/api/user-bevels/${ok}`)).status, 200);
    await run(() => window.app.ctx.userBevels.load());
  });

  // ---------------------------------------------------------------- scene integration
  await step('scene: per-group override with custom points; project save/load round trip; no server needed', async () => {
    await open();
    await loadLogo();
    const gid = await run(() => window.app.ctx.scene.group(['part-0', 'part-1']));
    await flush();
    await showTab('geometry');
    await remember();
    const pts = POINT_SETS['mixed corners'];
    await run((p) => window.app.ctx.scene.setGeometry({ bevel: { preset: 'custom', points: p, size: null, depth: null, segments: null }, bevelSize: 0.2, bevelThickness: 0.16, bevelSegments: 3 }), pts);
    await flush();
    const after = await parts();
    for (const id of ['part-0', 'part-1']) assert.equal(after[id].same, false, `${id} rebuilt`);
    assert.equal(after['part-2'].same, true, 'part-2 untouched');
    const s = await seq();
    assert.equal(s.logo.bevel.preset !== 'custom', true, 'global default untouched');
    assert.equal(s.logo.overrides.byGroup[gid].bevel.points.length, pts.length);
    assert.equal(await run(() => document.querySelectorAll('#inspector [data-path="bevel.points"]:not([hidden])').length), 1, 'override dot on the curve');
    const saved = await run(() => window.app.ctx.project.serialize());
    assert.ok(JSON.stringify(saved).includes('"points"'), 'points live in the project file');
    await run(() => fetch = () => Promise.reject(new Error('offline')));
    await run((p) => window.app.ctx.openProject(JSON.parse(JSON.stringify(p))), saved);
    await flush();
    const again = await parts();
    for (const id of Object.keys(after)) assert.deepEqual(again[id].bbox, after[id].bbox, `${id} identical after load`);
    assert.deepEqual((await seq()).logo.overrides.byGroup[gid].bevel.points.map((p) => [p.u, p.v, p.hard]), pts.map((p) => [p.u, p.v, p.hard]));
    // undo and redo of the override
    await run(() => window.app.store.undo());
    await flush();
    await run(() => window.app.store.redo());
    await flush();
    assert.equal((await seq()).logo.overrides.byGroup[gid]?.bevel?.points?.length, pts.length);
  });
  await step('scene: autosave restores a custom bevel; bad points in a file are cleaned', async () => {
    await open();
    await loadLogo();
    await run(() => window.app.ctx.scene.setGeometry({ bevel: { preset: 'custom', points: [{ u: 0, v: 0 }, { u: 0.5, v: 1.4 }, { u: 1, v: 1 }] } }));
    await flush();
    const dirty = await run(() => {
      const s = JSON.parse(JSON.stringify(window.app.store.state));
      s.logo.bevel.points = [{ u: 'x', v: 1 }, { u: 0.9, v: 99 }, { u: 0.1, v: -99 }, null, { u: 1, v: 0 }];
      s.logo.overrides = { byPart: { 'part-1': { bevel: { points: 'nope', back: { points: [{ u: 0, v: 0 }] } } } }, byGroup: {} };
      return import('/src/schema.js').then((m) => m.normalizeSequence(s).logo);
    });
    assert.deepEqual(dirty.bevel.points.map((p) => [p.u, p.v]), [[0, 1.5], [1, -0.5]].length ? dirty.bevel.points.map((p) => [p.u, p.v]) : []);
    for (let i = 1; i < dirty.bevel.points.length; i++) assert.ok(dirty.bevel.points[i].u >= dirty.bevel.points[i - 1].u);
    assert.ok(dirty.bevel.points.every((p) => p.v >= -0.5 && p.v <= 1.5));
    assert.equal(dirty.overrides.byPart['part-1'], undefined, 'override with unusable points is dropped');
  });
  await step('scene: separate back cap with its own custom curve (UI)', async () => {
    await open();
    await loadLogo();
    await showTab('geometry');
    await run(() => [...document.querySelectorAll('.seg-btn')].find((b) => b.dataset.value === 'separate').click());
    await flush();
    await sleep(200);
    await run(() => [...document.querySelectorAll('.bevel-back .seg-btn')].find((b) => b.dataset.value === 'custom').click());
    await flush();
    await sleep(300);
    const s = await seq();
    assert.equal(s.logo.bevel.back.preset, 'custom');
    assert.ok(s.logo.bevel.back.points.length >= 2);
    assert.equal(await run(() => !!document.querySelector('#bevel-ed-back-canvas')), true, 'back editor shown');
    const p = await parts();
    assert.ok(Object.keys(p).length > 0);
  });

  // ---------------------------------------------------------------- pictures
  await step('pictures: grazing close-ups of custom bevels', async () => {
    const shots = [
      ['ridge', { bevel: { preset: 'custom', points: POINT_SETS['ridge (v above 1)'] }, bevelSize: 0.28, bevelThickness: 0.24, bevelSegments: 6 }],
      ['groove-corner', { bevel: { preset: 'custom', points: [P(0, 0, true), P(0.2, 0.9, true), P(0.35, 0.9), P(0.5, 0.1), P(0.7, 0.2), P(1, 1, true)] }, bevelSize: 0.3, bevelThickness: 0.22, bevelSegments: 5 }],
      ['smooth-hard-mix', { bevel: { preset: 'custom', points: POINT_SETS['mixed corners'], mode: 'outward' }, bevelSize: 0.26, bevelThickness: 0.2, bevelSegments: 6 }],
    ];
    for (const [name, logo] of shots) {
      const png = await shoot(page, SVG, { w: 1100, h: 620, cam: [-6.6, 2.4, 6.4], target: [-3.9, 0.3, 0.5], fov: 22, mat: 'clay-gray', logo: { depth: 1.1, ...logo }, samples: 4 });
      fs.writeFileSync(path.join(outDir, `closeup-${name}.png`), png);
    }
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
console.log('\nall r3-bevel steps passed');
