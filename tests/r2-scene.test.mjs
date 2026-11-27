// Round 2, stream B: per-object / per-group geometry, preset apply keeps the scene, default animation "none",
// user presets (save / reload / apply / import validation) (hover loops: see r3-loops.test.mjs).
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import puppeteer from 'puppeteer-core';
import sharp from 'sharp';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const outDir = path.join(root, 'tests', 'out', 'r2-scene');
fs.rmSync(path.join(outDir, 'user-presets'), { recursive: true, force: true });
fs.mkdirSync(outDir, { recursive: true });
process.env.LOGO_VANITY_PRESETS_DIR = path.join(outDir, 'user-presets');
const { start } = await import('../server.js');
const { ingestEps } = await import('../server/ingest.js');

const CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const PORT = Number(process.env.PORT || 4312);
const SVG = fs.readFileSync(path.join(root, 'fixtures', 'nova.svg'), 'utf8');
const EPS = process.env.LOGO_DIR ? path.join(process.env.LOGO_DIR, 'NYE_CTC_2027__LOGO.eps') : '';

const server = await start(PORT);
const browser = await puppeteer.launch({
  executablePath: CHROME,
  headless: 'new',
  args: ['--use-angle=metal', '--enable-gpu', '--ignore-gpu-blocklist', '--no-first-run', '--window-size=1600,1000'],
});
const errors = [];
let failed = 0;
const step = async (name, fn) => {
  try { await fn(); console.log(`ok   ${name}`); } catch (err) { failed++; console.log(`FAIL ${name}\n     ${err.stack || err}`); }
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

try {
  const page = await browser.newPage();
  await page.setViewport({ width: 1600, height: 1000 });
  page.on('console', (m) => { if (['error', 'warning'].includes(m.type())) errors.push(`${m.type()}: ${m.text()}`); });
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
  const open = async () => { await page.goto(`http://127.0.0.1:${PORT}`, { waitUntil: 'load' }); await page.waitForSelector('#file-input', { visible: false }); await page.evaluate(() => window.app.ctx.userPresets.ready); };
  await open();

  const shot = (name, clip) => page.screenshot({ path: path.join(outDir, `${name}.png`), clip });
  const run = (fn, ...args) => page.evaluate(fn, ...args);
  const flush = () => run(() => window.app.flush());
  const seq = () => run(() => JSON.parse(JSON.stringify(window.app.store.state)));
  const loadNova = async () => { await run((s) => window.app.loadSvgText(s), SVG); await sleep(400); };
  const geo = () => run(() => Object.fromEntries(window.engine.getParts().map((p) => [p.id, {
    verts: p.geometry.attributes.position.count, bbox: [...p.bbox.min, ...p.bbox.max].map((v) => +v.toFixed(4)), same: window.__geo?.[p.id] === p.geometry,
  }])));
  const remember = () => run(() => { window.__geo = Object.fromEntries(window.engine.getParts().map((p) => [p.id, p.geometry])); });
  const showTab = async (id) => { await run((t) => window.app.ctx.showTab(t), id); await sleep(150); };

  // ---------------------------------------------------------------- note 14
  await step('n14: first load starts with the registered "none" animation, listed first in the style menu', async () => {
    assert.equal(await run(() => window.app.store.state.animation.style), 'none');
    await showTab('animation');
    const opts = await run(() => [...document.querySelectorAll('#anim-style option')].map((o) => o.textContent));
    assert.equal(opts[0], 'None');
    assert.equal(await run(() => document.querySelector('#anim-style').selectedOptions[0].textContent), 'None');
    await shot('01-first-load-animation-none');
  });

  await step('n14: new logo and "Start from scratch" use none; presets keep their style; old projects keep theirs', async () => {
    await loadNova();
    assert.equal(await run(() => window.app.store.state.animation.style), 'none');
    await run(() => window.app.applyPreset('hero-gold'));
    await flush();
    assert.equal(await run(() => window.app.store.state.animation.style), 'unit-arrive');
    await run(() => window.app.ctx.startScratch());
    await flush();
    assert.equal(await run(() => window.app.store.state.animation.style), 'none');
    await run(() => window.app.store.update((s) => { s.animation.style = 'slam-in'; }));
    await run(() => window.app.ctx.openProject(window.app.ctx.project.serialize()));
    assert.equal(await run(() => window.app.store.state.animation.style), 'slam-in');
    await loadNova();
    const rest = await run(() => { window.app.renderAt(0); return window.engine.nodes.map((n) => n.group.visible); });
    assert.ok(rest.every(Boolean), 'static rest pose: every part visible at t=0');
  });

  // ---------------------------------------------------------------- note 10a
  await step('n10a: a group override changes only that group; part override beats group; undo and save/load round-trip', async () => {
    await loadNova();
    await run(() => window.app.applyPreset('hero-gold'));
    await run(() => window.app.store.update((s) => { s.animation.start = -10; s.animation.stagger = 0; }));
    await flush();
    const before = await geo();
    const depth0 = (await seq()).logo.depth;
    await remember();
    const gid = await run(() => { const c = window.app.ctx; return c.scene.group(['part-0', 'part-1']); });
    await flush();
    await showTab('geometry');
    assert.match(await run(() => document.querySelector('#geo-target-label').textContent), /Editing: Group: Group 1/);
    await shot('02-geometry-group-before');
    await run(() => { const c = window.app.ctx; c.scene.setGeometry({ depth: 2.4, bevel: { preset: 'chamfer', size: null, depth: null, segments: null }, bevelSize: 0.2, bevelThickness: 0.2, bevelSegments: 1 }); });
    await flush();
    const after = await geo();
    for (const id of ['part-0', 'part-1']) {
      assert.notDeepEqual(after[id].bbox, before[id].bbox, `${id} changed`);
      assert.equal(after[id].same, false, `${id} rebuilt`);
    }
    assert.deepEqual(after['part-2'].bbox, before['part-2'].bbox, 'part-2 bounds unchanged');
    assert.equal(after['part-2'].verts, before['part-2'].verts, 'part-2 vertex count unchanged');
    assert.equal(after['part-2'].same, true, 'part-2 geometry object untouched (not rebuilt)');
    const s = await seq();
    assert.equal(s.logo.depth, depth0, 'global default untouched');
    assert.equal(s.logo.overrides.byGroup[gid].depth, 2.4);
    // UI: label, overridden marks, reset button
    await sleep(250);
    const marked = await run(() => [...document.querySelectorAll('#inspector .row.ovr .lbl')].map((l) => l.textContent));
    assert.deepEqual(marked, ['Extrude depth', 'Bevel size', 'Bevel thickness', 'Bevel segments'], 'overridden fields are marked, inherited ones are not');
    assert.equal(await run(() => document.querySelectorAll('#inspector .ovr-dot:not([hidden])').length), 5, 'four rows and the preset grid carry a dot');
    assert.equal(await run(() => document.querySelector('.bevel-preset[data-preset="chamfer"]').classList.contains('on')), true);
    assert.equal(await run(() => document.querySelector('#geo-reset-all').disabled), false);
    await run(() => window.app.ctx.viewport.frameLogo());
    await sleep(300);
    await shot('02-geometry-group-overridden');
    // part override beats the group
    await run(() => window.app.ctx.scene.setGeometry({ depth: 0.4 }, null, ['part-0']));
    await flush();
    const mixed = await geo();
    assert.ok(mixed['part-0'].bbox[5] - mixed['part-0'].bbox[2] < mixed['part-1'].bbox[5] - mixed['part-1'].bbox[2] - 0.5, 'part override is thinner than the group member');
    // undo is one step per edit; save / load keeps everything
    await run(() => window.app.store.undo());
    await flush();
    assert.deepEqual((await geo())['part-0'].bbox, after['part-0'].bbox, 'undo restores the group result');
    await run(() => window.app.store.redo());
    await flush();
    const ovBefore = (await seq()).logo.overrides;
    const saved = await run(() => window.app.ctx.project.serialize());
    await run((p) => window.app.ctx.openProject(JSON.parse(JSON.stringify(p))), saved);
    await flush();
    const again = await geo();
    assert.deepEqual(again['part-0'].bbox, mixed['part-0'].bbox);
    assert.deepEqual(again['part-1'].bbox, mixed['part-1'].bbox);
    assert.deepEqual(again['part-2'].bbox, mixed['part-2'].bbox);
    assert.deepEqual((await seq()).logo.overrides, ovBefore, 'overrides survive save and load');
    // one selected object shows its own label; reset restores inheritance
    await run(() => window.app.ctx.scene.select(['part-0']));
    await sleep(200);
    assert.match(await run(() => document.querySelector('#geo-target-label').textContent), /Editing: Object: part-0/);
    await run(() => document.querySelector('#geo-reset-all').click());
    await flush();
    assert.deepEqual((await seq()).logo.overrides.byPart, {});
    await run(() => window.app.ctx.scene.select(['part-0', 'part-1', 'part-2']));
    await sleep(200);
    assert.match(await run(() => document.querySelector('#geo-target-label').textContent), /Editing: 3 objects/);
    await run(() => window.app.ctx.scene.select([]));
    await sleep(200);
    assert.match(await run(() => document.querySelector('#geo-target-label').textContent), /Editing: Global/);
  });

  await step('n10a: global edit still changes everything that does not override; ungroup / delete / new logo prune overrides', async () => {
    await loadNova();
    await run(() => { const c = window.app.ctx; const g = c.scene.group(['part-0', 'part-1']); c.scene.setGeometry({ depth: 2 }, null, [g]); });
    await flush();
    assert.equal(Object.keys((await seq()).logo.overrides.byGroup).length, 1);
    await run(() => window.app.ctx.scene.select([]));
    await remember();
    await run(() => window.app.ctx.scene.setGeometry({ depth: 0.8 }));
    await flush();
    const g = await geo();
    assert.equal(g['part-2'].same, false, 'global change rebuilds the non-overriding part');
    assert.equal(g['part-0'].same, true, 'the group keeps its own depth, so its geometry is untouched');
    await run(() => { const c = window.app.ctx; c.scene.ungroup([c.seq.scene.groups[0].id]); });
    await flush();
    assert.deepEqual((await seq()).logo.overrides.byGroup, {});
    await run(() => { const c = window.app.ctx; const g1 = c.scene.group(['part-0']); c.scene.setGeometry({ depth: 3 }, null, [g1]); c.scene.remove([g1]); });
    assert.deepEqual((await seq()).logo.overrides.byGroup, {});
    await run(() => { const c = window.app.ctx; const g1 = c.scene.group(['part-0']); c.scene.setGeometry({ depth: 3 }, null, [g1]); });
    await loadNova();
    assert.deepEqual((await seq()).logo.overrides, { byPart: {}, byGroup: {} });
  });

  await step('n10a: shatter fracture, hairline depth and material slots keep working with overrides', async () => {
    await loadNova();
    await run(() => window.app.applyPreset('shatter-steel'));
    await flush();
    await run(() => { const c = window.app.ctx; c.scene.setGeometry({ depth: 1.8, hairlineDepth: 4 }, null, ['part-1']); });
    await flush();
    const info = await run(() => ({ shards: window.engine.nodes.map((n) => n.shards?.meshes.length || 0), mats: window.engine.nodes.map((n) => n.mats?.length || 0) }));
    assert.ok(info.shards.every((n) => n > 0), 'every part has shards');
    assert.ok(info.mats.every((n) => n >= 3));
    await run(() => window.app.renderAt(1.2));
    const px = await run(() => { const f = window.engine.renderFrameRGBA(1.2, { width: 320, height: 180, samples: 1 }); let n = 0; for (let i = 3; i < f.data.length; i += 4) if (f.data[i] > 10) n++; return n; });
    assert.ok(px > 500, 'the shattering logo renders');
    const b = await run(() => window.engine.logoBox.getSize(new window.engine.scene.position.constructor()).toArray());
    assert.ok(b.every(Number.isFinite) && b[0] > 1, 'bounds are valid');
  });

  const real = fs.existsSync(EPS) ? (await ingestEps(fs.readFileSync(EPS))).svg : null;
  await step('n10a: on the 28-part real logo a group override rebuilds only its parts (and fast)', async () => {
    if (!real) { console.log('     skipped: client EPS not found'); return; }
    await run((s) => window.app.loadSvgText(s), real);
    await sleep(800);
    await remember();
    const t = await run(async () => {
      const c = window.app.ctx;
      const ids = window.engine.getParts().map((p) => p.id);
      const g = c.scene.group(ids.slice(0, 4));
      await c.flush();
      const t0 = performance.now();
      c.scene.setGeometry({ bevel: { preset: 'step' }, bevelSize: 0.15, bevelThickness: 0.12, bevelSegments: 1 }, null, [g]);
      await c.flush();
      const part = performance.now() - t0;
      const same = window.engine.getParts().map((p) => window.__geo[p.id] === p.geometry);
      const t1 = performance.now();
      c.scene.setGeometry({ depth: 1.3 }, null, []);
      await c.flush();
      return { part, all: performance.now() - t1, same };
    });
    assert.equal(t.same.filter((x) => !x).length, 4, 'exactly the four grouped parts were rebuilt');
    assert.ok(t.part < t.all, `group rebuild ${Math.round(t.part)} ms must be cheaper than a global rebuild ${Math.round(t.all)} ms`);
    console.log(`     group of 4 parts: ${Math.round(t.part)} ms, all 28 parts: ${Math.round(t.all)} ms`);
  });

  // ---------------------------------------------------------------- notes 10b / 10c
  const buildScene = () => run(async () => {
    const c = window.app.ctx;
    await window.app.applyPreset('hero-gold');
    c.edit((s) => { s.materials.default.face = { base: 'chrome', overrides: {} }; s.lights = [{ id: 'sentinel', type: 'point', intensity: 7, position: [1, 2, 3], color: '#00ff00' }]; s.camera.keyframes = [{ t: 0, position: [0, 0, 33], target: [0, 0, 0], fov: 41 }]; });
    const g = c.scene.group(['part-0', 'part-1']);
    c.scene.addPrimitive('cube');
    c.scene.setTransform(['part-2'], 'position', [1.5, 0, 0]);
    c.scene.setTransform([g], 'rotation', [0, 20, 0]);
    c.ui.set('time', 1);
    c.scene.key(['part-2']);
    c.ui.set('time', 0);
    c.scene.setGeometry({ depth: 2 }, null, [g]);
    c.scene.select([g]);
    await c.flush();
  });
  const sceneState = () => run(() => {
    const s = window.app.store.state;
    return { groups: s.scene.groups.length, prims: s.scene.primitives.length, pos: s.scene.parts['part-2']?.transform.position, keys: s.scene.parts['part-2']?.tracks.position?.length || 0, geo: Object.keys(s.logo.overrides.byGroup).length, grot: s.scene.groups[0]?.transform.rotation };
  });

  await step('n10b: preset apply keeps groups, primitives, transforms, keys and per-object geometry by default on every path', async () => {
    await loadNova();
    // path 1: the confirm dialog, checkboxes untouched
    await buildScene();
    await showTab('geometry');
    await page.click('#start-scratch'); // opens the confirm for scratch first; cancel it
    await page.click('#preset-confirm-cancel');
    await page.click('.card[data-preset="midnight-reveal"]');
    await page.waitForSelector('#preset-confirm:not([hidden])');
    assert.equal(await run(() => document.querySelector('#keep-objects').checked), true, 'objects checked by default');
    await shot('03-preset-confirm-defaults');
    await page.click('#preset-confirm-apply');
    await sleep(800);
    let st = await sceneState();
    assert.deepEqual([st.groups, st.prims, st.pos, st.keys, st.geo, st.grot], [1, 1, [1.5, 0, 0], 1, 1, [0, 20, 0]]);
    assert.equal(await run(() => window.app.store.state.name), 'Midnight Reveal');
    assert.equal(await run(() => window.app.store.state.animation.style), 'slow-reveal');
    // path 2: not edited (the store says nothing changed since the last preset): no confirm, still keeps the scene
    await run(() => { window.app.store.edited = false; });
    await page.click('.card[data-preset="hero-gold"]');
    await sleep(800);
    assert.equal(await run(() => document.getElementById('preset-confirm').hidden), true);
    st = await sceneState();
    assert.deepEqual([st.groups, st.prims, st.pos, st.keys, st.geo], [1, 1, [1.5, 0, 0], 1, 1], 'gallery card on an unedited document');
    // path 3: scripted API
    await run(() => window.app.applyPreset('neon-noir'));
    await flush();
    st = await sceneState();
    assert.deepEqual([st.groups, st.prims, st.keys, st.geo], [1, 1, 1, 1], 'window.app.applyPreset');
    assert.equal(await run(() => window.app.store.state.animation.style !== 'none'), true);
    // geometry override still shows in the rebuilt geometry
    const g = await geo();
    assert.ok(g['part-0'].bbox[5] - g['part-0'].bbox[2] > g['part-2'].bbox[5] - g['part-2'].bbox[2], 'group depth survived the preset');
    await shot('03-preset-applied-scene-intact');
    await run(() => window.app.ctx.viewport.frameLogo());
  });

  await step('n10c: every combination of the four confirm checkboxes works without errors and leaves a consistent UI', async () => {
    const names = ['materials', 'camera', 'lights', 'objects'];
    for (let mask = 0; mask < 16; mask++) {
      const want = names.map((_, i) => !!(mask & (1 << i)));
      await loadNova();
      await buildScene();
      const errBefore = errors.length;
      await page.click('.card[data-preset="midnight-reveal"]');
      await page.waitForSelector('#preset-confirm:not([hidden])');
      for (const [i, k] of names.entries()) {
        const now = await run((key) => document.querySelector(`#keep-${key}`).checked, k);
        if (now !== want[i]) await page.click(`#keep-${k} + .box`);
      }
      assert.deepEqual(await run(() => [...document.querySelectorAll('#preset-confirm input')].map((e) => e.checked)), want);
      if (mask === 0) await shot('04-confirm-all-unchecked');
      await page.click('#preset-confirm-apply');
      await sleep(700);
      const r = await run(() => {
        const c = window.app.ctx, s = window.app.store.state;
        window.app.renderAt(1);
        const tree = document.getElementById('left-body').textContent;
        return {
          groups: s.scene.groups.length, prims: s.scene.primitives.length, sentinelLight: s.lights.some((l) => l.id === 'sentinel'), cam: s.camera.keyframes[0].fov === 41, chrome: s.materials.default.face.base === 'chrome',
          selValid: [...c.ui.parts].every((id) => s.scene.groups.some((g) => g.id === id) || s.scene.primitives.some((p) => p.id === id) || window.engine.partMap.has(id)),
          treeGroup: /Group 1/.test(tree), nodes: window.engine.nodes.length, camNow: c.ui.camKey, confirmHidden: document.getElementById('preset-confirm').hidden,
          inspector: document.querySelector('#inspector .panel:not([hidden])')?.children.length > 0, geo: Object.keys(s.logo.overrides.byGroup).length,
        };
      });
      const label = `mask ${mask} ${JSON.stringify(want)}`;
      assert.equal(r.groups, want[3] ? 1 : 0, `${label}: groups`);
      assert.equal(r.prims, want[3] ? 1 : 0, `${label}: primitives`);
      assert.equal(r.geo, want[3] ? 1 : 0, `${label}: per-group geometry`);
      assert.equal(r.treeGroup, want[3], `${label}: parts tree`);
      assert.equal(r.sentinelLight, want[2], `${label}: lights`);
      assert.equal(r.cam, want[1], `${label}: camera`);
      assert.equal(r.chrome, want[0], `${label}: materials`);
      assert.ok(r.selValid && r.confirmHidden && r.inspector && r.nodes === 3, `${label}: consistent UI ${JSON.stringify(r)}`);
      assert.deepEqual(errors.slice(errBefore).filter((e) => !/favicon|Failed to load resource/.test(e)), [], `${label}: console errors`);
      if (mask === 0) { await showTab('geometry'); await shot('04-confirm-all-unchecked-result'); }
    }
  });

  await step('n10b: a preset\'s own per-part materials and overrides survive apply (all presets)', async () => {
    await loadNova();
    const bad = await run(async () => {
      const { getPreset } = await import('/src/presets/index.js');
      const { presetContext } = await import('/src/presets/context.js');
      const { normalizeSequence } = await import('/src/schema.js');
      const out = [];
      for (const id of window.app.presets) {
        await window.app.applyPreset(id);
        const built = normalizeSequence(getPreset(id).build(presetContext(window.engine)));
        const s = window.app.store.state;
        const same = (x, y) => JSON.stringify(x) === JSON.stringify(y);
        if (!same(built.materials.byPart, s.materials.byPart) || !same(built.materials.byGroup, s.materials.byGroup) || !same(built.animation.partOverrides, s.animation.partOverrides) || !same(built.logo.partOffsets, s.logo.partOffsets)) out.push(id);
      }
      return out;
    });
    assert.deepEqual(bad, []);
  });

  // ---------------------------------------------------------------- note 12
  await step('n12: Save as new preset: dialog, gallery "my presets", reload keeps it, applying gives the same look', async () => {
    await loadNova();
    await run(async () => {
      const c = window.app.ctx;
      await window.app.applyPreset('luxury-pearl');
      c.edit((s) => { s.logo.bevel = { ...s.logo.bevel, preset: 'cove' }; s.post.grain = 0.05; });
      c.scene.group(['part-0']);
      await c.flush();
    });
    await showTab('export');
    await page.click('#save-preset-btn');
    await page.waitForSelector('#save-preset-dialog');
    await page.$eval('#save-preset-name', (e) => { e.value = ''; e.dispatchEvent(new Event('input', { bubbles: true })); });
    await page.focus('#save-preset-name');
    await page.type('#save-preset-name', 'My Pearl Look');
    await page.type('#save-preset-desc', 'Soft pearl with grain');
    await page.type('#save-preset-tags', 'pearl, soft');
    await sleep(1500);
    await shot('05-save-preset-dialog');
    assert.ok(await run(() => document.getElementById('save-preset-thumb').getContext('2d').getImageData(0, 0, 224, 126).data.some((v) => v > 0)), 'dialog thumbnail rendered');
    await page.click('#save-preset-confirm');
    await sleep(800);
    const files = fs.readdirSync(process.env.LOGO_VANITY_PRESETS_DIR);
    assert.equal(files.length, 1, 'one file in the local store');
    const rec = JSON.parse(fs.readFileSync(path.join(process.env.LOGO_VANITY_PRESETS_DIR, files[0]), 'utf8'));
    assert.deepEqual([rec.name, rec.description, rec.tags, rec.includeObjects], ['My Pearl Look', 'Soft pearl with grain', ['pearl', 'soft'], false]);
    assert.match(rec.thumb, /^data:image\/png;base64,/);
    assert.deepEqual(rec.look.scene.groups, [], 'no logo-specific objects');
    assert.deepEqual(rec.look.materials.byPart, {});
    assert.equal(rec.look.logo.bevel.preset, 'cove');
    const looks = await run(() => { const s = window.app.store.state; return { grain: s.post.grain, env: s.environment.preset, face: s.materials.default.face.base, cam: s.camera.keyframes, anim: s.animation.style, lights: s.lights.length }; });
    await page.click('#preset-filters [data-tag="@mine"]');
    await page.waitForSelector('.card.user');
    await sleep(900);
    assert.equal(await run(() => document.querySelectorAll('.card.user').length), 1);
    await shot('05-gallery-my-presets');
    // reload the page: still listed (server store), apply on a fresh logo
    await open();
    await loadNova();
    assert.equal(await run(() => window.app.ctx.userPresets.list().length), 1, 'listed after reload');
    await run(() => window.app.ctx.scene.select([]));
    const id = await run(() => window.app.ctx.userPresets.list()[0].id);
    await run((i) => window.app.applyPreset(i), id);
    await flush();
    const got = await run(() => { const s = window.app.store.state; return { grain: s.post.grain, env: s.environment.preset, face: s.materials.default.face.base, cam: s.camera.keyframes, anim: s.animation.style, lights: s.lights.length, bevel: s.logo.bevel.preset, name: s.name, groups: s.scene.groups.length }; });
    assert.deepEqual([got.grain, got.env, got.face, got.anim, got.lights, got.bevel, got.groups], [looks.grain, looks.env, looks.face, looks.anim, looks.lights, 'cove', 0]);
    assert.deepEqual(got.cam, looks.cam, 'same camera at the same aspect');
    // re-framing for a different aspect
    await run(() => window.app.store.update((s) => { s.meta.width = 1080; s.meta.height = 1920; }));
    await run((i) => window.app.applyPreset(i), id);
    await flush();
    const tall = await run(() => window.app.store.state.camera.keyframes[0].position);
    const ratio = Math.hypot(...tall) / Math.hypot(...looks.cam[0].position);
    assert.ok(Math.abs(ratio - (16 / 9) / (1080 / 1920)) < 0.02, `camera distance re-framed for 9:16 (x${ratio.toFixed(2)})`);
    await run(() => window.app.store.update((s) => { s.meta.width = 1920; s.meta.height = 1080; }));
  });

  await step('n12: rename, export, import and delete; imports are validated like projects', async () => {
    const id = await run(() => window.app.ctx.userPresets.list()[0].id);
    await run(() => window.app.ctx.userPresets.rename(window.app.ctx.userPresets.list()[0].id, 'Renamed Look'));
    await sleep(300);
    assert.equal(JSON.parse(fs.readFileSync(path.join(process.env.LOGO_VANITY_PRESETS_DIR, `${id}.json`), 'utf8')).name, 'Renamed Look');
    const text = await run(async () => { const up = window.app.ctx.userPresets; await up.ensure(up.list()[0].id); return JSON.stringify(up.list()[0]); });
    const rec = JSON.parse(text);
    // a good import gets a fresh id
    const imported = await run((t) => window.app.ctx.userPresets.importText(t).then((r) => r.id), text);
    assert.notEqual(imported, id);
    assert.equal(await run(() => window.app.ctx.userPresets.list().length), 2);
    // hostile import: prototype keys, script URLs, remote images, non-preset JSON
    const evil = JSON.parse(text);
    evil.look = JSON.parse('{"__proto__":{"polluted":1},"camera":{"keyframes":[{"t":0,"position":[0,0,9],"target":[0,0,0],"fov":30}]},"environment":{"background":{"imageUrl":"http://example.com/x.png","enabled":true},"hdrUrl":"http://example.com/a.hdr"},"materials":{"default":{"face":{"base":"chrome"}},"byPart":{"__proto__":{"face":"x"}}}}');
    evil.thumb = 'javascript:alert(1)';
    evil.name = 'Evil';
    const ok = await run((t) => window.app.ctx.userPresets.importText(t).then(() => ({ polluted: ({}).polluted, rec: window.app.ctx.userPresets.list().at(-1) })), JSON.stringify(evil));
    assert.equal(ok.polluted, undefined, 'no prototype pollution');
    assert.equal(ok.rec.thumb, null, 'non-image thumbnail dropped');
    assert.equal(ok.rec.look.environment.background.imageUrl, null);
    assert.equal(ok.rec.look.environment.hdrUrl, null);
    for (const bad of ['not json', '{"format":"x"}', JSON.stringify({ ...rec, name: '' }), JSON.stringify({ ...rec, version: 99 }), JSON.stringify({ ...rec, look: [] })]) {
      const msg = await run((t) => window.app.ctx.userPresets.importText(t).then(() => 'accepted', (e) => e.message), bad);
      assert.notEqual(msg, 'accepted', `rejects ${bad.slice(0, 30)}`);
    }
    assert.equal(await run(() => window.app.ctx.userPresets.list().length), 3);
    await run(() => { for (const r of window.app.ctx.userPresets.list().slice(1)) window.app.ctx.userPresets.remove(r.id); });
    await sleep(400);
    assert.equal(fs.readdirSync(process.env.LOGO_VANITY_PRESETS_DIR).filter((f) => f.endsWith('.json')).length, 1, 'deleted presets leave the store');
  });

  // note 8 (hover loops) is covered by tests/r3-loops.test.mjs: the loops are pre-rendered now.

  assert.deepEqual(errors.filter((e) => !/favicon|Failed to load resource/.test(e)), [], 'no console errors');
} finally {
  await browser.close();
  server.close();
}

if (failed) {
  console.log(`\n${failed} step(s) failed`);
  process.exit(1);
}
console.log('\nall r2-scene steps passed');
