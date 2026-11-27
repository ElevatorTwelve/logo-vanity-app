import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import puppeteer from 'puppeteer-core';
import sharp from 'sharp';
import { start } from '../server.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const outDir = path.join(root, 'tests', 'out', 'v2-scene');
fs.mkdirSync(outDir, { recursive: true });
const CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const PORT = Number(process.env.PORT || 4302);
const SVG = fs.readFileSync(path.join(root, 'fixtures', 'nova.svg'), 'utf8');

const server = await start(PORT);
const browser = await puppeteer.launch({
  executablePath: CHROME,
  headless: 'new',
  args: ['--use-angle=metal', '--enable-gpu', '--ignore-gpu-blocklist', '--no-first-run', '--enable-precise-memory-info', '--window-size=1600,1000'],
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
  /** World position of a part's animation node after rendering at t. */
  const partPos = (id, t) => run((pid, time) => {
    window.app.renderAt(time);
    const n = window.engine.nodes.find((x) => x.info.id === pid);
    n.group.updateWorldMatrix(true, false);
    return n.group.getWorldPosition(new window.engine.scene.position.constructor()).toArray();
  }, id, t);

  await run((s) => window.app.loadSvgText(s), SVG);
  await sleep(500);
  await run(() => window.app.applyPreset('hero-gold'));
  await flush();
  // finished animation: every part sits at rest, so transforms are visible in isolation
  await run(() => window.app.store.update((s) => { s.animation.start = -10; s.animation.stagger = 0; }));
  await flush();
  await run(() => window.app.ctx.setView('free'));
  await sleep(300);

  await step('identity scene leaves part transforms equal to the animation-only result', async () => {
    const r = await run(() => {
      const e = window.engine;
      window.app.renderAt(2);
      return e.nodes.map((n) => {
        n.group.updateWorldMatrix(true, false);
        const w = n.group.matrixWorld.elements, l = n.group.matrix.elements;
        return Math.max(...w.map((x, i) => Math.abs(x - l[i])));
      });
    });
    for (const d of r) assert.ok(d < 1e-5, `world differs from local by ${d}`);
  });

  await step('viewport: ground grid and tools toolbar are present, grid toggles', async () => {
    assert.equal(await run(() => window.engine.showGrid), true);
    await click('#toggle-grid');
    assert.equal(await run(() => window.engine.showGrid), false);
    await click('#toggle-grid');
    assert.equal(await run(() => window.engine.showGrid), true);
  });

  await step('selection highlight and gizmo: select a letter (screenshot)', async () => {
    await run(() => { window.app.ctx.viewport.frameLogo(); window.app.ctx.scene.select(['part-1']); });
    await sleep(400);
    assert.equal(await run(() => window.engine.selection.has('part-1')), true);
    assert.equal(await run(() => window.app.ctx.viewport.gizmo.object !== undefined), true);
    await shot('01-viewport-grid-selection-gizmo');
    await run(() => window.app.ctx.scene.setTool('rotate'));
    await sleep(250);
    await shot('01b-rotate-gizmo');
    await run(() => window.app.ctx.scene.setTool('move'));
  });

  await step('transform tracks interpolate and move the part in X, Y and Z', async () => {
    const rest = await partPos('part-1', 2);
    await run(() => window.app.store.update((s) => {
      s.scene.parts['part-1'] = {
        id: 'part-1', parent: null, transform: { position: [0, 0, 0], rotation: [0, 0, 0], scale: [1, 1, 1] },
        tracks: { position: [{ t: 0, v: [0, 0, 0], interp: 'linear' }, { t: 2, v: [4, 2, -6], interp: 'linear' }] },
      };
    }));
    await flush();
    const mid = await partPos('part-1', 1);
    const end = await partPos('part-1', 2);
    for (let i = 0; i < 3; i++) { near(mid[i] - rest[i], [2, 1, -3][i]); near(end[i] - rest[i], [4, 2, -6][i]); }
    const eased = await run(() => {
      window.app.store.update((s) => { s.scene.parts['part-1'].tracks.position[0].ease = 'in-quad'; });
      return window.engine.getObjectFrame('part-1', 1).transform.position;
    });
    await run(() => window.app.store.update((s) => { delete s.scene.parts['part-1']; }));
    assert.ok(eased[0] < 2, 'ease changes the interpolation');
  });

  await step('key button writes position, rotation and scale keys at the playhead; keys show on the timeline', async () => {
    await run(() => { window.app.ctx.setTime(1); window.app.ctx.scene.select(['part-2']); });
    await click('#tool-key');
    let s = await seq();
    for (const p of ['position', 'rotation', 'scale']) assert.equal(s.scene.parts['part-2'].tracks[p].length, 1);
    assert.equal(s.scene.parts['part-2'].tracks.scale[0].t, 1);
    assert.deepEqual(s.scene.parts['part-2'].tracks.scale[0].v, [1, 1, 1]);
    await run(() => { window.app.ctx.setTime(3); window.app.ctx.scene.setTransform(['part-2'], 'position', [2, 0, 0]); });
    s = await seq();
    assert.equal(s.scene.parts['part-2'].tracks.position.length, 2, 'editing an animated property keys it');
    await sleep(200);
    assert.equal(await run(() => document.querySelectorAll('.tl-lane[data-row="obj:part-2:position"] .tkey').length), 2);
    // select and delete a key like any other timeline key
    await run(() => document.querySelector('.tl-lane[data-row="obj:part-2:position"] .tkey[data-index="1"]').dispatchEvent(new PointerEvent('pointerdown', { button: 0, bubbles: true, clientX: 10, clientY: 10 })));
    await run(() => window.dispatchEvent(new PointerEvent('pointerup', { bubbles: true })));
    await page.keyboard.press('Delete');
    await sleep(150);
    s = await seq();
    assert.equal(s.scene.parts['part-2'].tracks.position.length, 1);
    await run(() => window.app.ctx.setTime(0));
    await run(() => window.app.store.update((s2) => { delete s2.scene.parts['part-2']; }));
  });

  await step('undo of a gizmo drag is one step (even with a pause longer than the merge window)', async () => {
    await run(() => { window.app.ctx.setTime(0); window.app.ctx.scene.select(['part-0']); window.app.ctx.scene.setTool('move'); });
    await sleep(300);
    const before = await run(() => window.app.store.past.length);
    await run(() => {
      const tc = window.app.ctx.viewport.gizmo;
      tc.dragging = true;
      tc.dispatchEvent({ type: 'dragging-changed', value: true });
      tc.object.position.x += 0.5;
      tc.dispatchEvent({ type: 'objectChange' });
    });
    await sleep(900);
    await run(() => {
      const tc = window.app.ctx.viewport.gizmo;
      tc.object.position.x += 0.5;
      tc.object.position.y += 0.25;
      tc.dispatchEvent({ type: 'objectChange' });
      tc.dragging = false;
      tc.dispatchEvent({ type: 'dragging-changed', value: false });
    });
    const s = await seq();
    near(s.scene.parts['part-0'].transform.position[0], 1);
    near(s.scene.parts['part-0'].transform.position[1], 0.25);
    assert.equal(await run(() => window.app.store.past.length), before + 1);
    await run(() => window.app.store.undo());
    assert.deepEqual(Object.keys((await seq()).scene.parts).includes('part-0') ? (await seq()).scene.parts['part-0'].transform.position : [0, 0, 0], [0, 0, 0]);
  });

  await step('rotate and scale gizmo drags write rotation and scale', async () => {
    await run(() => { window.app.ctx.scene.select(['part-0']); window.app.ctx.scene.setTool('rotate'); });
    await sleep(250);
    await run(() => {
      const tc = window.app.ctx.viewport.gizmo;
      tc.dragging = true;
      tc.dispatchEvent({ type: 'dragging-changed', value: true });
      tc.object.rotateOnWorldAxis(new window.engine.scene.position.constructor(0, 0, 1), Math.PI / 4);
      tc.dispatchEvent({ type: 'objectChange' });
      tc.dragging = false;
      tc.dispatchEvent({ type: 'dragging-changed', value: false });
    });
    near((await seq()).scene.parts['part-0'].transform.rotation[2], 45, 0.01);
    await run(() => { window.app.ctx.scene.setTool('scale'); });
    await sleep(250);
    await run(() => {
      const tc = window.app.ctx.viewport.gizmo;
      tc.dragging = true;
      tc.dispatchEvent({ type: 'dragging-changed', value: true });
      tc.object.scale.set(1.5, 1.5, 1.5);
      tc.dispatchEvent({ type: 'objectChange' });
      tc.dragging = false;
      tc.dispatchEvent({ type: 'dragging-changed', value: false });
    });
    near((await seq()).scene.parts['part-0'].transform.scale[0], 1.5);
    await run(() => { window.app.store.update((s) => { delete s.scene.parts['part-0']; }); window.app.ctx.scene.setTool('move'); });
  });

  let gid;
  await step('group: transforming the null moves its children about the group centre', async () => {
    const restA = await partPos('part-0', 2);
    const restB = await partPos('part-1', 2);
    const restC = await partPos('part-2', 2);
    gid = await run(() => window.app.ctx.scene.group(['part-0', 'part-1']));
    assert.ok(gid);
    let s = await seq();
    assert.equal(s.scene.parts['part-0'].parent, gid);
    assert.equal(s.scene.parts['part-1'].parent, gid);
    const pivot = s.scene.groups[0].pivot;
    // grouping alone changes nothing
    const grouped = await partPos('part-0', 2);
    for (let i = 0; i < 3; i++) near(grouped[i], restA[i]);
    await run((id) => window.app.ctx.setProp(`obj:${id}:position`, [0, 3, -2]), gid);
    const moved = await partPos('part-0', 2);
    near(moved[1] - restA[1], 3); near(moved[2] - restA[2], -2);
    const movedC = await partPos('part-2', 2);
    for (let i = 0; i < 3; i++) near(movedC[i], restC[i]);
    await run((id) => window.app.ctx.setProp(`obj:${id}:position`, [0, 0, 0]), gid);
    await run((id) => window.app.ctx.setProp(`obj:${id}:rotation`, [0, 0, 90]), gid);
    const rot = await partPos('part-1', 2);
    // rotating 90 degrees about Z about the pivot: (dx, dy) -> (-dy, dx)
    near(rot[0], pivot[0] - (restB[1] - pivot[1]), 1e-2);
    near(rot[1], pivot[1] + (restB[0] - pivot[0]), 1e-2);
    await run((id) => window.app.ctx.setProp(`obj:${id}:rotation`, [0, 0, 0]), gid);
    s = await seq();
    assert.equal(s.scene.groups.length, 1);
  });

  await step('group keyframes animate all children (per-letter stagger still works inside the group)', async () => {
    await run(() => window.app.store.update((s) => { s.animation.start = 0; s.animation.stagger = 0.3; s.animation.duration = 1; }));
    await flush();
    const inGroup = await run(() => { window.app.renderAt(0.5); return window.engine.nodes.map((n) => n.group.position.toArray()); });
    await run(() => window.app.ctx.scene.ungroup([window.app.store.state.scene.groups[0].id]));
    const outOfGroup = await run(() => { window.app.renderAt(0.5); return window.engine.nodes.map((n) => n.group.position.toArray()); });
    assert.deepEqual(inGroup, outOfGroup, 'animation-style transform is independent of grouping');
    assert.notDeepEqual(inGroup[0], inGroup[2], 'letters are staggered');
    gid = await run(() => window.app.ctx.scene.group(['part-0', 'part-1']));
    await run(() => window.app.store.update((s) => { s.animation.start = -10; s.animation.stagger = 0; }));
    await flush();
    const rest = await partPos('part-0', 2);
    await run((id) => window.app.store.update((s) => {
      const g = s.scene.groups.find((x) => x.id === id);
      g.tracks.position = [{ t: 0, v: [0, 0, 0], interp: 'linear' }, { t: 4, v: [8, 0, 0], interp: 'linear' }];
    }), gid);
    const a = await partPos('part-0', 1), b = await partPos('part-1', 1);
    near(a[0] - rest[0], 2);
    const restB = (await run(() => window.engine.getParts().find((p) => p.id === 'part-1').center))[0];
    near(b[0] - restB, 2);
    await run((id) => window.app.store.update((s) => { s.scene.groups.find((x) => x.id === id).tracks = {}; }), gid);
  });

  await step('group material applies to children; a child override wins (part > group > default)', async () => {
    const metal = () => run(() => window.engine.nodes.map((n) => n.mats[0].metalness));
    const side = () => run(() => window.engine.nodes.map((n) => n.mats[2].metalness));
    const base = await metal();
    assert.equal(base[0], 1, 'hero-gold default is metal');
    await run((id) => window.app.store.update((s) => { s.materials.byGroup[id] = { face: { base: 'clay-gray', overrides: {} } }; }), gid);
    await flush();
    let m = await metal();
    assert.equal(m[0], 0); assert.equal(m[1], 0); assert.equal(m[2], 1, 'outside the group keeps the default');
    await run(() => window.app.store.update((s) => { s.materials.byPart['part-1'] = { face: { base: 'chrome', overrides: {} } }; }));
    await flush();
    m = await metal();
    assert.equal(m[0], 0); assert.equal(m[1], 1, 'child override beats the group'); assert.equal(m[2], 1);
    assert.equal((await side())[1], 1, 'slots the group does not set fall through to the default');
    await run((id) => window.app.store.update((s) => { s.materials.byGroup[id].side = { base: 'clay-gray', overrides: {} }; }), gid);
    await flush();
    assert.deepEqual(await side(), [0, 0, 1], 'group side slot applies to children that do not override it');
    await run(() => window.app.store.update((s) => { delete s.materials.byPart['part-1']; }));
  });

  await step('Materials tab: assigning a material with a group selected applies to the group', async () => {
    await run(() => window.app.store.update((s) => { s.materials.byGroup = {}; }));
    await run((id) => window.app.ctx.scene.select([id]), gid);
    await click('#tab-materials');
    await page.waitForSelector('#mat-library .tile');
    await click('#mat-library .tile[data-material="rose-gold"]');
    await flush();
    const s = await seq();
    assert.equal(s.materials.byGroup[gid].face.base, 'rose-gold');
    assert.equal(s.materials.byPart['part-0'], undefined);
    assert.equal(await run(() => window.engine.nodes[0].mats[0].userData.baseTransparent !== undefined), true);
    await click('#tab-geometry');
  });

  await step('parts tree: folder, icons, no hex text (screenshot)', async () => {
    await run(() => window.app.ctx.scene.select(['part-2']));
    await run(() => window.app.ctx.scene.key(['part-2']));
    await sleep(300);
    const rows = await run(() => [...document.querySelectorAll('#parts .li')].map((r) => ({ kind: r.dataset.kind, part: r.dataset.part, mat: !!r.querySelector('.flag.mat'), key: !!r.querySelector('.flag.key'), text: r.textContent })));
    assert.ok(rows.find((r) => r.kind === 'group' && r.mat), 'folder shows the material icon');
    assert.ok(rows.find((r) => r.part === 'part-2' && r.key), 'part shows the keyframe icon');
    for (const r of rows) assert.ok(!/#[0-9a-f]{6}/i.test(r.text), 'no hex text');
    await run(() => window.app.ctx.setTime(0));
    await shot('02-parts-tree', { x: 0, y: 330, width: 290, height: 300 });
    await run(() => window.app.store.update((s) => { delete s.scene.parts['part-2']; }));
  });

  await step('parts tree: collapse, rename, drag into a group, take out, ungroup', async () => {
    await click(`#parts .li[data-part="${gid}"] .twirl`);
    assert.equal(await run((id) => window.app.ctx.ui.folded.has(id), gid), true);
    assert.equal(await run(() => document.querySelectorAll('#parts .li').length), 2, 'collapsed folder hides its children');
    await click(`#parts .li[data-part="${gid}"] .twirl`);
    await run((id) => document.querySelector(`#parts .li[data-part="${id}"] .name`).dispatchEvent(new MouseEvent('dblclick', { bubbles: true })), gid);
    await page.keyboard.type('Hero');
    await page.keyboard.press('Enter');
    await sleep(200);
    assert.equal((await seq()).scene.groups[0].name, 'Hero');
    await run(() => {
      window.__dt = new DataTransfer();
      const row = document.querySelector('#parts .li[data-part="part-2"]');
      row.dispatchEvent(new DragEvent('dragstart', { bubbles: true, dataTransfer: window.__dt }));
      const folder = document.querySelector('#parts .li[data-kind="group"]');
      folder.dispatchEvent(new DragEvent('dragover', { bubbles: true, dataTransfer: window.__dt }));
      folder.dispatchEvent(new DragEvent('drop', { bubbles: true, dataTransfer: window.__dt }));
    });
    assert.equal((await seq()).scene.parts['part-2'].parent, gid, 'dragging a row onto a folder moves it in');
    await run(() => window.app.ctx.scene.select(['part-2']));
    await click('#parts-out');
    assert.equal((await seq()).scene.parts['part-2'].parent, null, 'Out button removes it from the group');
    await run((id) => window.app.ctx.scene.select([id]), gid);
    await click('#parts-ungroup');
    const s = await seq();
    assert.equal(s.scene.groups.length, 0);
    assert.equal(s.scene.parts['part-0'].parent, null);
    // ungroup keeps materials of the former group out of the way
    gid = await run(() => window.app.ctx.scene.group(['part-0', 'part-1']));
    await run(() => window.app.ctx.scene.select(['part-0', 'part-1']));
    await click('#parts-group');
    assert.equal((await seq()).scene.groups.length, 2, 'Group button groups the selection (nested group)');
    await run(() => window.app.ctx.scene.ungroup([window.app.store.state.scene.groups[1].id]));
    assert.equal((await seq()).scene.groups.length, 1);
  });

  await step('ungroup bakes the group transform so children stay in place', async () => {
    await run((id) => window.app.ctx.setProp(`obj:${id}:rotation`, [0, 0, 30]), gid);
    await run((id) => window.app.ctx.setProp(`obj:${id}:position`, [1, 2, 0]), gid);
    const before = await run(() => { window.app.renderAt(2); return window.engine.nodes.map((n) => { n.group.updateWorldMatrix(true, false); return n.group.matrixWorld.elements.slice(); }); });
    await run((id) => window.app.ctx.scene.ungroup([id]), gid);
    const after = await run(() => { window.app.renderAt(2); return window.engine.nodes.map((n) => { n.group.updateWorldMatrix(true, false); return n.group.matrixWorld.elements.slice(); }); });
    for (let i = 0; i < before.length; i++) for (let k = 0; k < 16; k++) near(before[i][k], after[i][k], 2e-3);
    assert.equal((await seq()).scene.groups.length, 0);
  });

  let torusId, cubeId;
  await step('primitives: add cube and torus from the Add menu; full scene objects', async () => {
    await click('#parts-add');
    await click('#add-torus');
    torusId = (await seq()).scene.primitives.at(-1).id;
    await click('#parts-add');
    await click('#add-cube');
    cubeId = (await seq()).scene.primitives.at(-1).id;
    for (const k of ['sphere', 'cylinder', 'cone']) await run((kind) => window.app.ctx.scene.addPrimitive(kind), k);
    await flush();
    const s = await seq();
    assert.deepEqual(s.scene.primitives.map((p) => p.kind), ['torus', 'cube', 'sphere', 'cylinder', 'cone']);
    assert.equal(await run(() => window.engine.prims.length), 5);
    assert.equal(await run(() => window.engine.prims.every((p) => p.mesh.castShadow && p.mesh.receiveShadow)), true);
    // materials map onto slots: cylinder wall uses the side slot, caps the face slot
    await run(() => window.app.store.update((st) => {
      const cyl = st.scene.primitives.find((p) => p.kind === 'cylinder').id;
      st.materials.byPart[cyl] = { face: { base: 'chrome', overrides: {} }, side: { base: 'clay-gray', overrides: {} } };
    }));
    await flush();
    const mats = await run(() => { const p = window.engine.prims.find((x) => x.kind === 'cylinder'); return p.mesh.material.map((m) => m.metalness); });
    assert.deepEqual(mats, [0, 1, 1]);
    // size parameters rebuild the geometry
    await run((id) => window.app.store.update((st) => { st.scene.primitives.find((p) => p.id === id).params.radius = 3; }), torusId);
    await flush();
    const maxX = await run((id) => { const g = window.engine.prims.find((p) => p.id === id).mesh.geometry; g.computeBoundingBox(); return g.boundingBox.max.x; }, torusId);
    near(maxX, 3 + 0.45, 1e-3);
    // delete the extras with the Delete hotkey
    await run(() => window.app.ctx.scene.select(window.app.store.state.scene.primitives.slice(2).map((p) => p.id)));
    await page.keyboard.press('Delete');
    await sleep(200);
    assert.equal((await seq()).scene.primitives.length, 2);
    assert.equal(await run(() => window.engine.prims.length), 2);
  });

  await step('primitives can be grouped with letters, keyed and shaded', async () => {
    const g2 = await run((a, b) => window.app.ctx.scene.group([a, b, 'part-2']), torusId, cubeId);
    let s = await seq();
    assert.equal(s.scene.primitives.find((p) => p.id === torusId).parent, g2);
    await run((id) => window.app.store.update((st) => { st.materials.byGroup[id] = { face: { base: 'polished-gold', overrides: {} } }; }), g2);
    await flush();
    assert.equal(await run((id) => window.engine.prims.find((p) => p.id === id).mats[0].metalness, torusId), 1);
    assert.equal(await run(() => window.engine.nodes[2].mats[0].metalness), 1);
    await run((id) => window.app.ctx.scene.ungroup([id]), g2);
    s = await seq();
    assert.equal(s.scene.groups.length, 0);
  });

  await step('keyframed group move plus keyframed torus: frame strip', async () => {
    await run(() => window.app.ctx.scene.select([]));
    const g = await run(() => window.app.ctx.scene.group(['part-0', 'part-1']));
    await run((id, tor) => window.app.store.update((s) => {
      s.animation.start = -10;
      s.meta.duration = 4;
      s.scene.groups.find((x) => x.id === id).tracks.position = [{ t: 0, v: [0, 0, 0], interp: 'smooth' }, { t: 2, v: [0, 2.2, 0], interp: 'smooth' }, { t: 4, v: [0, 0, 0], interp: 'smooth' }];
      s.scene.groups.find((x) => x.id === id).tracks.rotation = [{ t: 0, v: [0, 0, 0], interp: 'smooth' }, { t: 4, v: [0, 0, 20], interp: 'smooth' }];
      const t = s.scene.primitives.find((p) => p.id === tor);
      t.transform.position = [-7, -1, 1];
      t.tracks.position = [{ t: 0, v: [-7, -1, 1], interp: 'smooth' }, { t: 4, v: [-7, 2, 1], interp: 'smooth' }];
      t.tracks.rotation = [{ t: 0, v: [0, 0, 0], interp: 'linear' }, { t: 4, v: [0, 360, 0], interp: 'linear' }];
      s.materials.byPart[tor] = { face: { base: 'rose-gold', overrides: {} }, bevel: { base: 'rose-gold', overrides: {} }, side: { base: 'rose-gold', overrides: {} } };
      s.camera.keyframes = [{ t: 0, position: [-1, 0.5, 22], target: [-1, 0, 0], fov: 32, roll: 0, interp: 'linear', ease: 'linear' }];
    }), g, torusId);
    await flush();
    await run(() => window.app.ctx.setView('shot'));
    const frames = [];
    for (const t of [0, 1, 2, 3, 4]) {
      const png = await run(async (time) => window.app.captureFramePNG(time, { width: 480, height: 270, samples: 3 }), t);
      const buf = Buffer.from(png.split(',')[1], 'base64');
      frames.push(buf);
    }
    const composite = sharp({ create: { width: 480 * 5, height: 270, channels: 4, background: '#2a2d33' } })
      .composite(frames.map((input, i) => ({ input, left: i * 480, top: 0 })));
    await composite.png().toFile(path.join(outDir, '03-frame-strip.png'));
    const hashes = new Set(frames.map((b) => crypto.createHash('md5').update(b).digest('hex')));
    assert.equal(hashes.size, 5, 'every frame differs');
    await run(() => window.app.ctx.setView('free'));
  });

  await step('export frames contain no grid, highlight or gizmo', async () => {
    await run(() => { window.app.ctx.scene.select(['part-2']); window.app.ctx.setTime(1); });
    await run(() => window.app.ctx.setView('free'));
    await sleep(300);
    assert.equal(await run(() => window.engine.showGrid), true);
    const withAids = await run(() => { const f = window.engine.renderFrameRGBA(1, { width: 640, height: 360, samples: 1 }); return Array.from(f.data); });
    await run(() => { window.app.ctx.ui.grid = false; window.app.ctx.ui.touch('grid'); window.app.ctx.scene.select([]); });
    await sleep(300);
    assert.equal(await run(() => window.engine.showGrid), false);
    const clean = await run(() => { const f = window.engine.renderFrameRGBA(1, { width: 640, height: 360, samples: 1 }); return Array.from(f.data); });
    assert.equal(withAids.length, clean.length);
    let diff = 0;
    for (let i = 0; i < clean.length; i++) if (withAids[i] !== clean[i]) diff++;
    assert.equal(diff, 0, 'identical bytes with and without viewport aids');
    // restore aids and save the export frame for visual proof
    await run(() => { window.app.ctx.ui.grid = true; window.app.ctx.ui.touch('grid'); window.app.ctx.scene.select(['part-2']); });
    await sleep(300);
    const png = await run(async () => window.app.captureFramePNG(1, { width: 960, height: 540, samples: 2 }));
    fs.writeFileSync(path.join(outDir, '04-export-frame-no-aids.png'), Buffer.from(png.split(',')[1], 'base64'));
    await shot('04b-viewport-same-moment');
    await run(() => window.app.ctx.scene.select([]));
  });

  await step('save and load round-trips groups, primitives, transforms and tracks', async () => {
    const before = await seq();
    assert.equal(before.scene.groups.length, 1);
    const json = await run(() => JSON.parse(JSON.stringify(window.app.ctx.project.serialize())));
    await run(() => window.app.ctx.scene.select([]));
    await run((raw) => { window.app.store.update((s) => { s.scene = { groups: [], primitives: [], parts: {} }; s.materials.byGroup = {}; }); return raw; }, json);
    assert.equal((await seq()).scene.groups.length, 0);
    await run(async (raw) => { await window.app.ctx.openProject(JSON.parse(JSON.stringify(raw))); }, json);
    await flush();
    const after = await seq();
    assert.deepEqual(after.scene, before.scene);
    assert.deepEqual(after.materials.byGroup, before.materials.byGroup);
    assert.ok(after.scene.groups[0].tracks.position.length >= 2);
    assert.equal(await run(() => window.engine.prims.length), 2);
    // an old v1 project without a scene still loads
    const old = JSON.parse(JSON.stringify(json));
    delete old.sequence.scene;
    delete old.sequence.materials.byGroup;
    await run(async (raw) => { await window.app.ctx.openProject(raw); }, old);
    const s = await seq();
    assert.deepEqual(s.scene, { groups: [], primitives: [], parts: {}, deletedParts: [], shy: [] });
    // hostile scene data is refused or cleaned
    const bad = JSON.parse(JSON.stringify(json));
    bad.sequence.scene = { groups: 'x' };
    const msg = await run(async (raw) => { try { await window.app.ctx.openProject(raw); return ''; } catch (e) { return e.message; } }, bad);
    assert.match(msg, /damaged/);
    await run(async (raw) => { await window.app.ctx.openProject(raw); }, json);
    await flush();
  });

  await step('fracture preset still works with grouped parts', async () => {
    await run(() => window.app.applyPreset('shatter-steel'));
    await flush();
    await run(() => window.app.ctx.scene.group(['part-0', 'part-1']));
    const r = await run(() => {
      const e = window.engine;
      const seqNow = window.app.store.state;
      let shards = 0;
      for (let t = 0; t < 3; t += 0.1) { window.app.renderAt(t); shards += e.nodes.filter((n) => n.shards?.group.visible).length; }
      return { shards, parts: e.nodes.length, styled: seqNow.animation.style };
    });
    assert.equal(r.styled, 'shatter-assemble');
    assert.ok(r.shards > 0, 'shards are shown while assembling');
  });

  await step('Inspect look: full look shows lights, materials and environment while orbiting', async () => {
    await run(() => window.app.applyPreset('hero-gold'));
    await flush();
    await run(() => { window.app.setMode('inspect'); });
    await sleep(300);
    await run(() => window.app.ctx.setTime(3));
    await sleep(300);
    await shot('05a-inspect-clay');
    await click('#look-full');
    await sleep(500);
    assert.equal(await run(() => window.engine.lookFull), true);
    assert.equal(await run(() => window.engine.lights.entries.every((e) => e.light.visible)), true);
    assert.equal(await run(() => window.engine.inspectRig.visible), false);
    await shot('05-inspect-full-look');
    const px = (name) => sharp(path.join(outDir, name)).raw().toBuffer();
    const [a, b] = await Promise.all([px('05a-inspect-clay.png'), px('05-inspect-full-look.png')]);
    let d = 0;
    for (let i = 0; i < a.length; i += 11) d += Math.abs(a[i] - b[i]);
    assert.ok(d > 20000, `full look differs visibly from clay (${d})`);
    // live edit: change the environment while in Inspect Full look
    await run(() => window.app.store.update((s) => { s.environment.preset = 'dark-strips'; s.environment.intensity = 2.4; }));
    await flush();
    await run(() => window.app.renderAt(3));
    await shot('05b-inspect-full-look-env-edit');
    const e1 = await px('05b-inspect-full-look-env-edit.png');
    let d2 = 0;
    for (let i = 0; i < b.length; i += 11) d2 += Math.abs(b[i] - e1[i]);
    assert.ok(d2 > 5000, `environment edit shows live in Inspect (${d2})`);
    await click('#look-clay');
    assert.equal(await run(() => window.engine.lookFull), false);
    await run(() => window.app.setMode('sequence'));
  });

  await step('logo preview is shown under the drop zone on a neutral checker', async () => {
    const info = await run(() => {
      const img = document.getElementById('logo-preview-img');
      const box = document.getElementById('logo-preview');
      return { w: img.naturalWidth, h: img.naturalHeight, hidden: box.hidden, bg: getComputedStyle(box).backgroundImage.slice(0, 20), below: box.getBoundingClientRect().top >= document.getElementById('drop').getBoundingClientRect().bottom };
    });
    assert.equal(info.hidden, false);
    assert.ok(info.w > 0 && info.h > 0, 'preview image decoded');
    assert.ok(info.below);
    await shot('06-logo-preview', { x: 0, y: 40, width: 290, height: 330 });
  });

  // ---------------------------------------------------------------- review fixes
  const resetLogo = async () => {
    await run((svg) => window.app.loadSvgText(svg), SVG);
    await sleep(400);
  };
  const settle = async () => {
    await run(() => window.app.store.update((s) => { s.animation.start = -10; s.animation.stagger = 0; }));
    await flush();
  };
  const drag = (fn) => run((src) => {
    const tc = window.app.ctx.viewport.gizmo;
    tc.dragging = true;
    tc.dispatchEvent({ type: 'dragging-changed', value: true });
    new Function('tc', 'THREE', src)(tc, { Z: new window.engine.scene.position.constructor(0, 0, 1) });
    tc.dispatchEvent({ type: 'objectChange' });
    tc.dragging = false;
    tc.dispatchEvent({ type: 'dragging-changed', value: false });
  }, fn);

  await step('H1: entering Sequence from Inspect keeps the objects, materials and environment built so far', async () => {
    await resetLogo();
    await run(() => {
      const c = window.app.ctx;
      c.scene.addPrimitive('cube');
      c.scene.group(['part-0', 'part-1']);
      window.app.store.update((s) => {
        s.materials.byGroup['grp-1'] = { face: structuredClone(s.materials.default.face) };
        s.environment.intensity = 2.7;
        s.post.exposure = 1.4;
      });
    });
    assert.equal(await run(() => window.app.ctx.sequenceReady), false);
    await run(() => window.app.setMode('sequence'));
    await sleep(300);
    const s = await seq();
    assert.equal(await run(() => window.app.ctx.sequenceReady), true);
    assert.deepEqual([s.scene.groups.length, s.scene.primitives.length], [1, 1]);
    assert.ok(s.materials.byGroup['grp-1'], 'group material survives');
    near(s.environment.intensity, 2.7);
    near(s.post.exposure, 1.4);
    assert.equal(s.camera.keyframes.length, 1);
    assert.ok(s.camera.keyframes[0].position[2] > 1, 'camera is framed on the logo');
  });

  await step('M5: the preset confirm offers "Keep my objects" (on when objects exist) and applying keeps them', async () => {
    await run(() => window.app.ctx.store.edited || window.app.store.update((s) => { s.post.exposure = 1.41; }));
    await click('.card[data-preset="hero-gold"]');
    await page.waitForSelector('#keep-objects');
    assert.equal(await run(() => document.getElementById('keep-objects').checked), true);
    await (await page.$('#preset-confirm')).screenshot({ path: path.join(outDir, '07-keep-my-objects-confirm.png') });
    await click('#preset-confirm-apply');
    await flush();
    const s = await seq();
    assert.deepEqual([s.scene.groups.length, s.scene.primitives.length], [1, 1], 'objects kept');
    assert.ok(s.materials.byGroup['grp-1'], 'materials of the kept group are kept');
    assert.equal(s.scene.parts['part-0']?.parent, 'grp-1');
  });

  await step('M5: replacing objects prunes orphaned materials, offsets and overrides; a new group does not inherit them', async () => {
    await run(() => window.app.store.update((s) => {
      s.logo.partOffsets['prim-1'] = { z: 1 };
      s.animation.partOverrides['grp-1'] = { delay: 1 };
    }));
    await run(() => window.app.ctx.applyPreset('hero-gold', { materials: true, objects: false }));
    let s = await seq();
    assert.deepEqual(s.scene.groups, []);
    assert.deepEqual(Object.keys(s.materials.byGroup), []);
    await run(() => { window.app.store.update((x) => { x.logo.partOffsets['prim-1'] = { z: 1 }; }); window.app.ctx.scene.group(['part-2']); });
    assert.equal(await run(() => window.app.ctx.scene.selection()[0]), 'grp-1');
    assert.equal(await run(() => Object.keys(window.app.store.state.materials.byGroup).length), 0, 'new grp-1 inherits nothing');
    await run(() => window.app.ctx.scene.ungroup(['grp-1']));
    s = await seq();
    assert.deepEqual(Object.keys(s.logo.partOffsets).filter((k) => !k.startsWith('part-')), [], 'offsets of removed objects are pruned');
  });

  await step('H2: undo history shares embedded images instead of copying them per step', async () => {
    const r = await run(() => {
      const big = `data:image/png;base64,${'A'.repeat(3_000_000)}`;
      const st = window.app.store;
      st.update((s) => { s.environment.background.imageUrl = big; });
      const before = performance.memory.usedJSHeapSize;
      for (let i = 0; i < 60; i++) st.update((s) => { s.post.exposure = 0.5 + i * 0.01; });
      const growth = performance.memory.usedJSHeapSize - before;
      const steps = st.past.length;
      for (let i = 0; i < 61; i++) st.undo();
      const undone = st.state.environment.background.imageUrl;
      for (let i = 0; i < 61; i++) st.redo();
      return { growth, steps, undone, redone: st.state.environment.background.imageUrl === big };
    });
    assert.ok(r.growth < 40e6, `60 edits grew the heap by ${(r.growth / 1e6).toFixed(0)} MB (a copy per step would be ~180 MB)`);
    assert.equal(r.undone, null, 'undo of the image upload restores no image');
    assert.equal(r.redone, true, 'redo brings the image back');
  });

  await step('H2/M11: autosave leaves images out so it fits; project save keeps them', async () => {
    await sleep(1200);
    const r = await run(() => {
      const raw = localStorage.getItem('logo-vanity.autosave');
      const saved = window.app.ctx.project.serialize();
      return { stored: !!raw, hasImage: !!raw && raw.includes('base64,AAAA'), flag: raw ? JSON.parse(raw).imagesOmitted : null, saveKeepsImage: saved.sequence.environment.background.imageUrl?.length };
    });
    assert.equal(r.stored, true, 'autosave exists');
    assert.equal(r.hasImage, false);
    assert.equal(r.flag, true);
    assert.ok(r.saveKeepsImage > 3_000_000, 'saved project file keeps the image');
    await run(() => window.app.store.update((s) => { s.environment.background.imageUrl = null; }));
  });

  await step('M11: a failing autosave removes the stale older one', async () => {
    const r = await run(async () => {
      localStorage.setItem('logo-vanity.autosave', '{"format":"logo-vanity-project","stale":true}');
      const orig = Storage.prototype.setItem;
      Storage.prototype.setItem = function () { throw new DOMException('full', 'QuotaExceededError'); };
      window.app.store.update((s) => { s.post.exposure = 0.77; });
      await new Promise((res) => setTimeout(res, 1200));
      Storage.prototype.setItem = orig;
      return localStorage.getItem('logo-vanity.autosave');
    });
    assert.equal(r, null);
  });

  await step('M12/H3/M4: opening a project validates image URLs, ids and duplicate objects', async () => {
    const r = await run(() => {
      const data = JSON.parse(JSON.stringify(window.app.ctx.project.serialize()));
      const png = 'data:image/png;base64,iVBORw0KGgo=';
      data.sequence.environment.background.imageUrl = 'https://example.com/x.png';
      data.sequence.lights = [{ id: 'g', type: 'spot', gobo: { enabled: true, pattern: 'image', imageUrl: 'data:text/html;base64,AAAA' } }, { id: 'h', type: 'spot', gobo: { enabled: true, pattern: 'image', imageUrl: png } }];
      data.sequence.materials.byPart = JSON.parse('{"__proto__":{"polluted":1},"part-0":{}}');
      data.sequence.scene = { groups: [{ id: '__proto__' }, { id: 'dup' }, { id: 'dup' }, { id: 'part-1' }], primitives: [{ id: 'dup', kind: 'cube' }, { id: 'ok', kind: 'cube' }], parts: {} };
      const prepared = window.app.ctx.project.prepare(data);
      const big = JSON.parse(JSON.stringify(window.app.ctx.project.serialize()));
      big.sequence.environment.background.imageUrl = `data:image/png;base64,${'A'.repeat(15_000_000)}`;
      return {
        bg: prepared.sequence.environment.background.imageUrl, gobos: prepared.sequence.lights.map((l) => l.gobo.imageUrl),
        byPart: Object.keys(prepared.sequence.materials.byPart), groups: prepared.sequence.scene.groups.map((g) => g.id), prims: prepared.sequence.scene.primitives.map((q) => q.id),
        dropped: prepared.sceneDropped, polluted: ({}).polluted, tooBig: window.app.ctx.project.prepare(big).sequence.environment.background.imageUrl,
      };
    });
    assert.equal(r.bg, null);
    assert.deepEqual(r.gobos, [null, 'data:image/png;base64,iVBORw0KGgo=']);
    assert.deepEqual(r.byPart, ['part-0']);
    assert.deepEqual(r.groups, ['dup']);
    assert.deepEqual(r.prims, ['ok']);
    assert.equal(r.dropped, 4);
    assert.equal(r.polluted, undefined);
    assert.equal(r.tooBig, null, 'oversized image is refused');
  });

  await step('H3: panels never write through __proto__ (materials, offsets, overrides)', async () => {
    const r = await run(async () => {
      const ctx = window.app.ctx;
      const { ownEntry } = await import('/src/scene-graph.js');
      ctx.edit((s) => { ownEntry(s.materials.byPart, '__proto__').polluted = 1; ownEntry(s.logo.partOffsets, '__proto__').polluted = 1; ownEntry(s.animation.partOverrides, 'constructor').polluted = 1; });
      return ({}).polluted;
    });
    assert.equal(r, undefined);
  });

  await step('M8/M9/M6/M7: grouping across parents bakes, Delete removes contents, multi gizmo drags are correct', async () => {
    await run(() => window.app.applyPreset('hero-gold'));
    await flush();
    await settle();
    await run(() => window.app.ctx.setTime(2));
    // M8: members of two different groups
    const rest0 = await partPos('part-0', 2);
    await run(() => {
      const c = window.app.ctx;
      const a = c.scene.group(['part-0']);
      const b = c.scene.group(['part-1']);
      window.app.store.update((s) => { s.scene.groups.find((g) => g.id === a).transform.position = [2, 1, 0]; s.scene.groups.find((g) => g.id === b).transform.rotation = [0, 0, 30]; });
    });
    const posed = [await partPos('part-0', 2), await partPos('part-1', 2)];
    assert.ok(Math.hypot(...posed[0].map((v, i) => v - rest0[i])) > 1, 'the group transforms moved the parts');
    await run(() => window.app.ctx.scene.group(['part-0', 'part-1']));
    for (const [i, id] of ['part-0', 'part-1'].entries()) {
      const now = await partPos(id, 2);
      assert.ok(Math.hypot(...now.map((v, k) => v - posed[i][k])) < 1e-3, `${id} did not jump (${now} vs ${posed[i]})`);
    }
    const afterGroup = [await partPos('part-0', 2), await partPos('part-1', 2)];
    const parents = await run(() => ['part-0', 'part-1'].map((id) => window.app.store.state.scene.parts[id].parent));
    assert.equal(parents[0], parents[1]);
    // M9: Delete on a group removes its contents, logo parts included (they go into scene.deletedParts)
    const outer = parents[0];
    await run((g) => { window.app.ctx.scene.addPrimitive('sphere'); window.app.ctx.scene.moveTo(['prim-1'], g); }, outer);
    await run((g) => window.app.ctx.scene.remove([g]), outer);
    const s = await seq();
    assert.equal(s.scene.primitives.find((p) => p.id === 'prim-1'), undefined, 'primitive inside the deleted group is gone');
    assert.equal(s.scene.groups.some((g) => g.id === outer), false);
    assert.deepEqual(s.scene.deletedParts.sort(), ['part-0', 'part-1'], 'logo parts inside the deleted group are deleted too');
    assert.equal(await run(() => window.engine.getParts().some((p) => p.id === 'part-0' || p.id === 'part-1')), false);
    await run(() => window.app.ctx.scene.restoreDeleted());
    await flush();
    assert.equal(await run(() => window.app.ctx.scene.partTargets(['part-0', 'prim-9']).join()), 'part-0');
  });

  await step('M6/M7: a gizmo drag on a selected group and its child moves the child once; rotate and scale use the whole selection', async () => {
    await run(() => window.app.applyPreset('hero-gold', { objects: false }));
    await flush();
    await settle();
    await run(() => window.app.ctx.setTime(2));
    const [a0, b0] = [await partPos('part-0', 2), await partPos('part-1', 2)];
    await run(() => { const c = window.app.ctx; const g = c.scene.group(['part-0', 'part-1']); c.scene.select([g, 'part-0']); c.scene.setTool('move'); });
    await sleep(300);
    await drag('tc.object.position.x += 0.5;');
    const [a1, b1] = [await partPos('part-0', 2), await partPos('part-1', 2)];
    near(a1[0] - a0[0], 0.5, 0.01);
    near(b1[0] - b0[0], 0.5, 0.01);
    assert.deepEqual((await seq()).scene.parts['part-0'].transform.position, [0, 0, 0], 'the child kept its own transform');
    await run(() => { window.app.store.undo(); window.app.ctx.scene.select(['part-0', 'part-1']); window.app.ctx.scene.setTool('rotate'); });
    await sleep(300);
    const gizmoAt = await run(() => window.app.ctx.viewport.gizmo.object.position.toArray());
    const mid = a0.map((v, i) => (v + b0[i]) / 2);
    near(gizmoAt[0], mid[0], 0.05);
    near(gizmoAt[1], mid[1], 0.05);
    const before = await run(() => window.app.store.past.length);
    await drag('tc.object.rotateOnWorldAxis(THREE.Z, Math.PI / 2);');
    assert.equal(await run(() => window.app.store.past.length), before + 1, 'one undo step');
    const [a2, b2] = [await partPos('part-0', 2), await partPos('part-1', 2)];
    for (const [rest, now] of [[a0, a2], [b0, b2]]) {
      const dx = rest[0] - mid[0], dy = rest[1] - mid[1];
      near(now[0], mid[0] - dy, 0.02);
      near(now[1], mid[1] + dx, 0.02);
    }
    const sRot = await seq();
    for (const id of ['part-0', 'part-1']) near(sRot.scene.parts[id].transform.rotation[2], 90, 0.05);
    await run(() => { window.app.store.undo(); window.app.ctx.scene.setTool('scale'); });
    await sleep(300);
    await drag('tc.object.scale.set(2, 2, 2);');
    const [a3, b3] = [await partPos('part-0', 2), await partPos('part-1', 2)];
    near(a3[0], mid[0] + 2 * (a0[0] - mid[0]), 0.02);
    near(b3[0], mid[0] + 2 * (b0[0] - mid[0]), 0.02);
    const sScale = await seq();
    near(sScale.scene.parts['part-0'].transform.scale[0], 2, 0.01);
    near(sScale.scene.parts['part-1'].transform.scale[0], 2, 0.01);
    await run(() => { window.app.store.undo(); window.app.ctx.scene.setTool('move'); });
  });

  await step('L17: the object gizmo sits where the part is drawn while an intro animation displaces it', async () => {
    await run(() => {
      window.app.ctx.scene.select(['part-0']);
      window.app.store.update((s) => { s.animation.style = 'rise-from-below'; s.animation.start = 0; s.animation.duration = 2; s.animation.stagger = 0; });
    });
    await flush();
    await run(() => window.app.ctx.setTime(0.3));
    await sleep(500);
    const r = await run(() => {
      const gizmo = window.app.ctx.viewport.gizmo.object.position.toArray();
      const rendered = window.engine.getRenderedPosition('part-0');
      const rest = window.engine.getObjectFrame('part-0', 0.3).world.elements.slice(12, 15);
      return { gizmo, rendered, rest };
    });
    const dist = (a, b) => Math.hypot(...a.map((v, i) => v - b[i]));
    assert.ok(dist(r.rendered, r.rest) > 0.05, `the style displaces the part (${dist(r.rendered, r.rest)})`);
    assert.ok(dist(r.gizmo, r.rendered) < 1e-3, `gizmo ${r.gizmo} follows the rendered part ${r.rendered}`);
    await settle();
  });

  await step('M10: a new logo clears the selection outline and folded groups', async () => {
    await run(() => { const c = window.app.ctx; c.scene.select(['part-0']); c.scene.group(['part-1']); c.ui.folded.add('grp-9'); });
    assert.ok(await run(() => window.engine.selection.size > 0));
    await resetLogo();
    assert.equal(await run(() => window.engine.selection.size), 0);
    assert.equal(await run(() => window.app.ctx.ui.folded.size), 0);
    assert.deepEqual(await run(() => Object.keys(window.app.store.state.scene.parts)), []);
  });

  await step('M13: part offsets and per-part overrides target the logo parts inside a group', async () => {
    await run(() => window.app.ctx.setMode('sequence'));
    await run(() => { const c = window.app.ctx; const g = c.scene.group(['part-0', 'part-1']); c.scene.addPrimitive('cube'); c.scene.select([g, 'prim-1']); c.ui.set('tab', 'geometry'); c.showTab('geometry'); });
    await sleep(300);
    assert.deepEqual(await run(() => window.app.ctx.scene.partTargets()), ['part-0', 'part-1']);
    assert.ok((await run(() => document.getElementById('inspector').textContent)).includes('2 selected parts'));
    await run(() => window.app.ctx.showTab('animation'));
    await sleep(200);
    await run(() => window.app.ctx.edit((s) => { for (const id of window.app.ctx.scene.partTargets()) s.animation.partOverrides[id] = { delay: 0.5 }; }));
    assert.deepEqual(Object.keys((await seq()).animation.partOverrides).sort(), ['part-0', 'part-1']);
    await run(() => { window.app.ctx.showTab('geometry'); });
  });

  await step('L15/L21: dragging a tree row over the viewport is ignored; the tree is keyboard operable', async () => {
    const r = await run(() => {
      const stage = document.getElementById('stage');
      const dt = new DataTransfer();
      dt.setData('text/plain', 'part-0');
      stage.dispatchEvent(new DragEvent('dragover', { dataTransfer: dt, bubbles: true, cancelable: true }));
      const marked = stage.classList.contains('drag');
      stage.dispatchEvent(new DragEvent('drop', { dataTransfer: dt, bubbles: true, cancelable: true }));
      return { marked, status: document.getElementById('ingest-status').textContent };
    });
    assert.equal(r.marked, false);
    assert.ok(!r.status.includes('Unsupported'));
    assert.equal(await run(() => document.getElementById('parts').getAttribute('role')), 'tree');
    await run(() => { window.app.ctx.scene.select([]); document.querySelector('#parts .li').focus(); });
    const first = await run(() => document.activeElement.dataset.part);
    await page.keyboard.press('ArrowDown');
    const second = await run(() => document.activeElement.dataset.part);
    assert.notEqual(first, second);
    await page.keyboard.press('Enter');
    assert.deepEqual(await run(() => [...window.app.ctx.ui.parts]), [second]);
    assert.equal(await run(() => document.activeElement.getAttribute('aria-selected')), 'true');
    assert.equal(await run(() => document.activeElement.getAttribute('role')), 'treeitem');
    await page.keyboard.press('F2');
    assert.equal(await run(() => document.activeElement.classList.contains('rename')), true);
    await page.keyboard.press('Escape');
    assert.equal(await run(() => document.activeElement.dataset.part), second, 'focus returns to the row');
    await run(() => document.activeElement.blur());
  });

  await step('L16/L18: selecting a key of a sky light attaches no gizmo; the ease popover closes on Escape and outside click', async () => {
    await run(() => {
      window.app.store.update((s) => {
        s.lights.push({ id: 'skyt', type: 'sky', color: '#aabbff', groundColor: '#332211', intensity: 1, tracks: { intensity: [{ t: 0, v: 1, interp: 'linear' }, { t: 1, v: 2, interp: 'linear' }] } });
      });
    });
    await sleep(300);
    const pressKey = (sel) => run((q) => {
      const el = document.querySelector(q);
      const r = el.getBoundingClientRect();
      el.dispatchEvent(new PointerEvent('pointerdown', { button: 0, bubbles: true, clientX: r.left + 2, clientY: r.top + 2 }));
      window.dispatchEvent(new PointerEvent('pointerup', { button: 0, clientX: r.left + 2, clientY: r.top + 2 }));
    }, sel);
    await pressKey('.tkey[data-row="light:skyt:intensity"][data-index="0"]');
    assert.equal(await run(() => window.app.ctx.ui.light), 'skyt');
    assert.equal(await run(() => window.app.ctx.ui.gizmo), null);
    await pressKey('.tkey[data-row="cam"][data-index="0"]');
    await click('#tl-key-ease');
    assert.equal(await run(() => document.querySelector('.curve-pop').hidden), false);
    await page.keyboard.press('Escape');
    assert.equal(await run(() => document.querySelector('.curve-pop').hidden), true, 'Escape closes the popover');
    assert.ok((await run(() => window.app.ctx.ui.key)) !== null, 'Escape only closed the popover');
    await click('#tl-key-ease');
    await page.mouse.click(700, 300);
    await sleep(100);
    assert.equal(await run(() => document.querySelector('.curve-pop').hidden), true, 'outside click closes the popover');
    const calls = await run(async () => {
      let n = 0;
      const orig = window.getComputedStyle;
      window.getComputedStyle = function (...a) { n++; return orig.apply(this, a); };
      for (let i = 0; i < 20; i++) window.app.ctx.setTime(0.1 * i);
      await new Promise((res) => setTimeout(res, 100));
      window.getComputedStyle = orig;
      return n;
    });
    assert.ok(calls < 10, `hidden ease editor does not repaint on playback (${calls} style reads)`);
    await run(() => window.app.store.update((s) => { s.lights = s.lights.filter((l) => l.id !== 'skyt'); }));
  });

  await step('tabs: the nine inspector tabs sit on a vertical rail, all visible at 1600 px (screenshot)', async () => {
    const r = await run(() => {
      const tabs = [...document.querySelectorAll('#tabs button')];
      const rects = tabs.map((b) => b.getBoundingClientRect());
      const gaps = rects.slice(1).map((q, i) => q.top - rects[i].bottom);
      return { n: tabs.length, ids: tabs.map((b) => b.dataset.tab), gap: Math.min(...gaps), visible: rects.every((q) => q.bottom <= innerHeight), titles: tabs.every((b) => b.title) };
    });
    assert.equal(r.n, 9);
    assert.ok(r.gap >= -0.5 && r.titles && r.visible);
    await (await page.$('#tabs')).screenshot({ path: path.join(outDir, '08-inspector-tabs.png') });
  });

  await step('export lock: scene tools are inert while exporting', async () => {
    await run(() => { window.app.ctx.ui.set('exporting', true); });
    assert.equal(await run(() => document.getElementById('stage').inert && document.getElementById('left').inert), true);
    const before = await run(() => window.app.store.past.length);
    await run(() => window.app.ctx.scene.addPrimitive('cube'));
    assert.equal(await run(() => window.app.store.past.length), before, 'store refuses edits while locked');
    await run(() => { window.app.ctx.ui.set('exporting', false); });
    assert.equal(await run(() => document.getElementById('stage').inert), false);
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
console.log('\nall v2-scene steps passed');
