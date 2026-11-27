import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import puppeteer from 'puppeteer-core';
import sharp from 'sharp';
import { start } from '../server.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const outDir = path.join(root, 'tests', 'out', 'ui');
fs.mkdirSync(outDir, { recursive: true });
const CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const FFPROBE = '/opt/homebrew/bin/ffprobe';

const server = await start(0);
const base = `http://127.0.0.1:${server.address().port}`;
const browser = await puppeteer.launch({
  executablePath: CHROME,
  headless: 'new',
  args: ['--use-angle=metal', '--enable-gpu', '--ignore-gpu-blocklist', '--no-first-run', '--window-size=1920,1080'],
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
  page.on('console', (m) => { if (['error', 'warning'].includes(m.type())) errors.push(`${m.type()}: ${m.text()} ${m.location().url}`); });
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
  const downloads = fs.mkdtempSync(path.join(os.tmpdir(), 'lv-ui-'));
  const cdp = await page.createCDPSession();
  await cdp.send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: downloads });

  const shot = (name) => page.screenshot({ path: path.join(outDir, `${name}.png`) });
  const flush = () => page.evaluate(() => window.app.flush());
  const seq = () => page.evaluate(() => JSON.parse(JSON.stringify(window.app.store.state)));
  const engineSeq = () => page.evaluate(() => JSON.parse(JSON.stringify(window.engine.getSequence())));
  const retry = async (fn) => {
    for (let i = 0; ; i++) {
      try { return await fn(); } catch (err) { if (i > 4 || !/detached|not clickable|not found/i.test(err.message)) throw err; await sleep(120); }
    }
  };
  const click = (sel) => retry(async () => { await page.waitForSelector(sel, { visible: true }); await page.click(sel); });
  const domClick = (sel) => page.evaluate((s) => document.querySelector(s).click(), sel);
  const tab = async (id) => { await click(`#tab-${id}`); await sleep(120); };
  const rowEl = (label, nth = 0) => page.evaluateHandle((l, n) => [...document.querySelectorAll('#inspector > .panel:not([hidden]) .row')].filter((r) => r.querySelector('.lbl')?.textContent === l)[n], label, nth);
  const typeIn = async (el, text) => { await retry(() => el.click()); await page.keyboard.type(text); await page.keyboard.press('Enter'); };
  const typeRow = async (label, text, nth = 0, sel = '.num') => {
    await retry(async () => { const r = await rowEl(label, nth); await typeIn(await r.$(sel), text); });
    await sleep(160);
  };
  const setFrame = async (f) => { await typeIn(await page.$('#tl-frame'), String(f)); await sleep(80); };
  const waitFor = (fn, arg, timeout = 30000) => page.waitForFunction(fn, { timeout }, arg);

  await page.goto(base, { waitUntil: 'load' });
  await page.waitForSelector('#file-input', { visible: false });
  await waitFor(() => document.querySelector('#ingest-caps')?.textContent.length > 0);

  await step('upload nova.eps + nova.png -> inspect view with 6 parts', async () => {
    const input = await page.$('#file-input');
    await input.uploadFile(path.join(root, 'fixtures/nova.eps'), path.join(root, 'fixtures/nova.png'));
    await waitFor(() => document.querySelectorAll('#parts .li').length === 6);
    assert.equal(await page.evaluate(() => window.engine.getParts().length), 6);
    assert.equal(await page.evaluate(() => window.engine.mode), 'inspect');
    const status = await page.$eval('#ingest-status', (e) => e.textContent);
    assert.match(status, /EPS/);
    assert.match(status, /6 parts/);
    await sleep(400);
    await shot('01-inspect');
  });

  await step('toggle wireframe, part colours, select part from list and from viewport', async () => {
    await tab('geometry');
    await domClick('#toggle-wireframe');
    assert.equal(await page.evaluate(() => window.engine.inspect.wireframe), true);
    await sleep(200);
    await shot('02-wireframe');
    await domClick('#toggle-wireframe');
    await domClick('#toggle-ids');
    assert.equal(await page.evaluate(() => window.engine.inspect.colorId), true);
    await sleep(200);
    await shot('03-part-ids');
    await domClick('#toggle-ids');
    await click('#parts .li:nth-child(1)');
    assert.equal(await page.evaluate(() => [...window.app.ctx.ui.parts].length), 1);
    // click the "N" letter in the viewport (raycast)
    const target = await page.evaluate(() => {
      const e = window.engine, cam = e.freeCamera;
      const p = e.getParts().find((q) => q.name === 'triangle');
      const v = new e.freeCamera.position.constructor(...p.center).project(cam);
      const r = document.getElementById('view').getBoundingClientRect();
      return { id: p.id, x: r.left + ((v.x + 1) / 2) * r.width, y: r.top + ((1 - v.y) / 2) * r.height };
    });
    await page.mouse.click(target.x, target.y);
    await sleep(150);
    const sel = await page.evaluate(() => [...window.app.ctx.ui.parts]);
    assert.ok(sel.length === 1, `viewport click selects one part (${sel})`);
    const listed = await page.$$eval('#parts .li.on', (els) => els.map((e) => e.dataset.part));
    assert.deepEqual(listed, sel, 'list follows viewport selection');
    await shot('04-part-selected');
    await page.keyboard.press('Escape');
  });

  await step('change bevel rebuilds geometry live', async () => {
    const before = await page.evaluate(() => window.engine.getParts()[0].geometry.attributes.position.count);
    await typeRow('Bevel segments', '2');
    await typeRow('Bevel size', '0.14');
    await sleep(400);
    await flush();
    const s = await seq();
    assert.equal(s.logo.bevelSegments, 2);
    assert.ok(Math.abs(s.logo.bevelSize - 0.14) < 1e-6);
    const after = await page.evaluate(() => window.engine.getParts()[0].geometry.attributes.position.count);
    assert.notEqual(before, after, 'geometry vertex count changed');
    assert.equal((await engineSeq()).logo.bevelSegments, 2);
  });

  await step('apply a preset from the gallery (with unsaved-edit warning)', async () => {
    await waitFor(() => document.querySelectorAll('#gallery .card.ready').length >= 1, null, 60000);
    await shot('05-gallery');
    await click('#gallery [data-preset="hero-gold"]');
    await waitFor(() => !document.getElementById('preset-confirm').hidden);
    await shot('06-preset-confirm');
    await domClick('#keep-lights');
    await click('#preset-confirm-apply');
    await waitFor(() => window.app.ctx.presetId === 'hero-gold' && window.engine.mode === 'sequence');
    await flush();
    assert.equal((await seq()).lights.length, 0, 'kept (empty) lights from the custom edit');
    await sleep(600);
    await shot('07-preset-applied');
    await click('#gallery [data-preset="hero-gold"]');
    assert.equal(await page.$eval('#preset-confirm', (e) => e.hidden), true, 'no warning when nothing was edited');
    await flush();
    assert.ok((await seq()).lights.length > 0, 'preset lights restored when not kept');
  });

  await step('free camera: add key from view, Linear vs Bezier differ', async () => {
    await tab('camera');
    await click('#vp-view-btn');
    await click('#vp-view-menu [data-view="perspective"]');
    assert.equal(await page.evaluate(() => window.engine.view), 'free');
    await sleep(300);
    // orbit with a real mouse drag, then key at 1.0 s
    const box = await (await page.$('#view')).boundingBox();
    const cx = box.x + box.width / 2, cy = box.y + box.height / 2;
    await page.mouse.move(cx, cy);
    await page.mouse.down();
    await page.mouse.move(cx + 140, cy - 60, { steps: 8 });
    await page.mouse.up();
    await setFrame(24);
    const before = (await seq()).camera.keyframes.length;
    await click('#cam-set-key');
    let keys = (await seq()).camera.keyframes;
    assert.equal(keys.length, before + 1);
    const added = keys.find((k) => Math.abs(k.t - 1) < 0.01);
    assert.ok(added, 'key at 1.0 s');
    const freePos = await page.evaluate(() => window.engine.freeCamera.position.toArray());
    assert.ok(added.position.every((x, i) => Math.abs(x - freePos[i]) < 1e-3), 'key equals the free camera position');
    await shot('08-free-camera-path');
    // first segment: linear vs bezier
    await click('#cam-keys .li[data-key="0"]');
    await sleep(100);
    const tMid = await page.evaluate(() => { const k = window.app.store.state.camera.keyframes; return (k[0].t + k[1].t) / 2; });
    await click('#cam-interp [data-value="linear"]');
    await flush();
    const linear = await page.evaluate((t) => window.app.cameraAt(t).position, tMid);
    await click('#cam-interp [data-value="bezier"]');
    await flush();
    const bezier = await page.evaluate((t) => window.app.cameraAt(t).position, tMid);
    const diff = Math.hypot(...linear.map((x, i) => x - bezier[i]));
    assert.ok(diff > 1e-3, `sampled path differs (${diff})`);
    await click('#cam-tangents [data-value="manual"]');
    const manual = (await seq()).camera.keyframes[0];
    assert.ok(manual.tangentOut && (await seq()).camera.keyframes[1].tangentIn, 'manual tangents written');
    await shot('09-camera-tangents');
    await click('#cam-tangents [data-value="auto"]');
    assert.ok(!(await seq()).camera.keyframes[0].tangentOut);
  });

  await step('retime a camera key by dragging it on the timeline (snaps to frames)', async () => {
    const tBefore = (await seq()).camera.keyframes[2].t;
    const key = await page.$('.tl-lane[data-row="cam"] .tkey[data-index="2"]');
    const b = await key.boundingBox();
    await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2);
    await page.mouse.down();
    await page.mouse.move(b.x + b.width / 2 + 60, b.y + b.height / 2, { steps: 6 });
    await page.mouse.up();
    await flush();
    const t = (await seq()).camera.keyframes[2].t;
    assert.ok(t > tBefore, `key moved later (${tBefore} -> ${t})`);
    assert.ok(Math.abs(t * 24 - Math.round(t * 24)) < 1e-9, 'snapped to a frame');
    await domClick('#undo');
    assert.equal((await seq()).camera.keyframes[2].t, tBefore, 'one undo step reverts the whole drag');
  });

  await step('add a light and animate its intensity', async () => {
    await tab('lights');
    const n = (await seq()).lights.length;
    await click('#light-add');
    const s = await seq();
    assert.equal(s.lights.length, n + 1);
    const id = s.lights.at(-1).id;
    await setFrame(24);
    const intensityRow = await rowEl('Intensity');
    await (await intensityRow.$('.keybtn')).click();
    await typeRow('Intensity', '5');
    await setFrame(72);
    await typeRow('Intensity', '40');
    await flush();
    const track = (await seq()).lights.find((l) => l.id === id).tracks.intensity;
    assert.equal(track.length, 2);
    const vals = await page.evaluate((lid) => {
      const e = window.engine;
      const at = (t) => { e.renderAt(t); return e.lights.entries.find((x) => x.def.id === lid).light.intensity; };
      return [at(1), at(2), at(3)];
    }, id);
    assert.ok(Math.abs(vals[0] - 5) < 1e-6 && Math.abs(vals[2] - 40) < 1e-6 && vals[1] > 5 && vals[1] < 40, `evaluated intensity ${vals}`);
    await shot('10-lights-keyed');
  });

  await step('assign a different material to one part only', async () => {
    await tab('materials');
    const before = await page.evaluate(() => window.engine.nodes.map((n) => n.mats.map((m) => m.userData.base).join()));
    await click('#parts .li:nth-child(2)');
    await sleep(150);
    await click('#mat-library [data-material="chrome"]');
    await flush();
    const s = await seq();
    const ids = Object.keys(s.materials.byPart);
    assert.equal(ids.length, 1);
    const after = await page.evaluate(() => window.engine.nodes.map((n) => n.mats.map((m) => m.userData.base).join()));
    const changed = after.map((a, i) => a !== before[i]);
    assert.equal(changed.filter(Boolean).length, 1, `only one part changed: ${changed}`);
    assert.ok(after[1].startsWith('chrome,chrome,chrome'));
    await typeRow('Roughness', '0.4');
    assert.equal((await seq()).materials.byPart[ids[0]].face.overrides.roughness, 0.4);
    await sleep(500);
    await shot('11-materials');
  });

  await step('load an HDR through the Environment panel', async () => {
    const header = Buffer.from('#?RADIANCE\nFORMAT=32-bit_rle_rgbe\n\n-Y 2 +X 4\n');
    const px = (r, g, b) => { const e = Math.floor(Math.log2(Math.max(r, g, b))) + 1; return [r, g, b].map((v) => Math.min(255, Math.round((v / 2 ** e) * 256))).concat(e + 128); };
    const hdr = path.join(outDir, 'test.hdr');
    fs.writeFileSync(hdr, Buffer.concat([header, Buffer.from([...Array(4).fill(px(6, 4, 2)).flat(), ...Array(4).fill(px(0.05, 0.05, 0.08)).flat()])]));
    await tab('environment');
    const input = await page.$('#hdr-input');
    await input.uploadFile(hdr);
    await waitFor(() => window.engine.getSequence().environment.kind === 'hdr');
    await flush();
    assert.ok((await engineSeq()).environment.hdrUrl.startsWith('blob:'));
    assert.ok(await page.evaluate(() => !!window.engine.scene.environment));
    await domClick('#toggle-env-bg');
    await sleep(500);
    await shot('12-environment-hdr');
    await domClick('#toggle-env-bg');
  });

  await step('undo / redo (button + keyboard) and slider coalescing', async () => {
    const a = JSON.stringify(await seq());
    await page.evaluate(() => { for (let i = 0; i < 5; i++) window.app.ctx.edit((s) => { s.post.exposure = 1 + i * 0.1; }, 'test-drag'); });
    const past = await page.evaluate(() => window.app.store.past.length);
    await page.evaluate(() => { for (let i = 0; i < 5; i++) window.app.ctx.edit((s) => { s.post.exposure = 2 + i * 0.1; }, 'test-drag'); });
    assert.equal(await page.evaluate(() => window.app.store.past.length), past, 'drag edits coalesce into one step');
    await domClick('#undo');
    assert.equal((await seq()).post.exposure, JSON.parse(a).post.exposure, 'undo reverts the whole drag');
    await page.keyboard.down('Meta');
    await page.keyboard.down('Shift');
    await page.keyboard.press('z');
    await page.keyboard.up('Shift');
    await page.keyboard.up('Meta');
    assert.ok(Math.abs((await seq()).post.exposure - 2.4) < 1e-9, 'redo via Shift+Cmd+Z');
    await page.keyboard.down('Meta');
    await page.keyboard.press('z');
    await page.keyboard.up('Meta');
    assert.equal(JSON.stringify(await seq()), a, 'Cmd+Z restores the earlier state');
  });

  await step('transport hotkeys', async () => {
    await page.mouse.click(5, 450);
    await page.keyboard.press('Home');
    assert.equal(await page.evaluate(() => window.app.ctx.ui.time), 0);
    await page.keyboard.press('ArrowRight');
    assert.ok(Math.abs(await page.evaluate(() => window.app.ctx.ui.time) - 1 / 24) < 1e-9);
    await page.keyboard.press('Space');
    assert.equal(await page.evaluate(() => window.app.ctx.ui.playing), true);
    await page.keyboard.press('Space');
    assert.equal(await page.evaluate(() => window.app.ctx.ui.playing), false);
    await page.keyboard.press('End');
    assert.equal(await page.evaluate(() => window.app.ctx.ui.time), await page.evaluate(() => window.app.store.state.meta.duration));
    await page.keyboard.press('Home');
  });

  await step('save project JSON and reload it to an identical Sequence', async () => {
    const before = await seq();
    await click('#project-save');
    await waitFor(() => true);
    let file;
    for (let i = 0; i < 50 && !file; i++) { await sleep(100); file = fs.readdirSync(downloads).find((f) => f.endsWith('.logovanity.json')); }
    assert.ok(file, 'project file downloaded');
    const saved = JSON.parse(fs.readFileSync(path.join(downloads, file), 'utf8'));
    assert.equal(saved.format, 'logo-vanity-project');
    assert.ok(saved.svg.includes('<svg'));
    assert.equal(saved.hdr.name, 'test.hdr');
    await page.reload({ waitUntil: 'load' });
    await waitFor(() => document.querySelector('#project-input'));
    await (await page.$('#project-input')).uploadFile(path.join(downloads, file));
    await waitFor(() => document.querySelectorAll('#parts .li').length === 6 && window.engine.mode === 'sequence');
    await flush();
    const after = await seq();
    before.environment.hdrUrl = null;
    assert.deepEqual(after, before);
    assert.deepEqual(await engineSeq(), after, 'engine holds the same Sequence');
    await sleep(600);
    await shot('13-project-reloaded');
  });

  await step('short export 640x360, 12 frames, 4 samples: ProRes 4444 + PNG sequence', async () => {
    await tab('export');
    await (await rowEl('Size')).$$('.num').then(async ([w, h]) => { await typeIn(w, '640'); await typeIn(h, '360'); });
    await typeIn(await page.$('#tl-duration'), '0.5');
    await page.select('#export-quality', 'draft');
    await page.select('#export-format', 'all');
    await sleep(200);
    assert.equal(await page.evaluate(() => window.app.store.state.meta.width), 640);
    await click('#export-start');
    await waitFor(() => document.getElementById('export-progress') && !document.getElementById('export-progress').hidden);
    await shot('14-export-running');
    await waitFor(() => document.getElementById('export-folder') || document.getElementById('export-error'), null, 180000);
    assert.equal(await page.$('#export-error'), null, 'no export error');
    const folder = await page.$eval('#export-folder', (e) => e.textContent);
    assert.ok(path.isAbsolute(folder), `absolute folder shown: ${folder}`);
    const files = fs.readdirSync(folder);
    const frames = files.filter((f) => f.endsWith('.png'));
    assert.equal(frames.length, 12);
    const meta = await sharp(path.join(folder, frames[0])).metadata();
    assert.deepEqual([meta.width, meta.height, meta.hasAlpha], [640, 360, true]);
    const mov = files.find((f) => f.endsWith('.mov'));
    const probe = JSON.parse(execFileSync(FFPROBE, ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=codec_name,profile,pix_fmt,width,height', '-of', 'json', path.join(folder, mov)])).streams[0];
    assert.equal(probe.codec_name, 'prores');
    assert.equal(probe.profile, '4444');
    assert.ok(/^yuva444p/.test(probe.pix_fmt), `alpha pix_fmt ${probe.pix_fmt}`);
    assert.equal(probe.width, 640);
    assert.ok(files.some((f) => f.endsWith('.webm')));
    const { data, info } = await sharp(path.join(folder, frames[0])).raw().toBuffer({ resolveWithObject: true });
    assert.equal(data[3], 0, 'corner pixel transparent');
    assert.equal(info.channels, 4);
    await shot('15-export-done');
  });

  /** 1 when every inspector tab sits fully visible on the vertical rail, else 99. */
  const tabRows = () => page.$eval('#tabs', (t) => ([...t.children].every((b) => { const q = b.getBoundingClientRect(), r = t.getBoundingClientRect(); return q.top >= r.top - 1 && q.bottom <= r.bottom + 1 && q.bottom <= innerHeight && q.right <= r.right + 1; }) ? 1 : 99));
  let probedUrl = null;
  const evalApp = (fn, arg) => page.evaluate(fn, arg);
  const restoreSeq = async (s) => { await evalApp((x) => window.app.store.replace(x, { edited: true }), s); await flush(); };
  const lockState = () => page.evaluate(() => ({
    inert: ['topbar', 'left', 'timeline', 'stage', 'tabs'].map((id) => document.getElementById(id).inert),
    sections: [...document.querySelectorAll('#inspector .panel:not([hidden]) .sect')].map((s) => s.inert),
    locked: window.app.store.locked,
  }));

  await step('export locks the UI and the Sequence; restored after cancel and after a failed export', async () => {
    await tab('export');
    await page.select('#export-quality', 'final');
    await sleep(150);
    const before = JSON.stringify(await seq());
    await click('#export-start');
    await waitFor(() => window.app.ctx.ui.exporting === true);
    await waitFor(() => document.getElementById('export-cancel'));
    const locked = await lockState();
    assert.ok(locked.inert.every(Boolean), `panes inert while exporting: ${locked.inert}`);
    assert.ok(locked.sections.length > 0 && locked.sections.every(Boolean), 'export settings inert');
    assert.equal(locked.locked, true);
    assert.equal(await page.evaluate(() => document.getElementById('export-cancel').closest('[inert]')), null, 'Cancel stays usable');
    await page.evaluate(() => {
      const { ctx, store } = window.app;
      ctx.edit((s) => { s.post.exposure = 3.3; });
      ctx.edit((s) => { s.meta.width = 800; });
      store.undo();
      store.replace(structuredClone(store.state), { edited: true });
    });
    await page.keyboard.press('Space');
    await page.keyboard.press('Home');
    assert.equal(await page.evaluate(() => window.app.ctx.ui.playing), false, 'hotkeys ignored while exporting');
    assert.equal(JSON.stringify(await seq()), before, 'Sequence unchanged by edits attempted mid-export');
    await shot('14b-export-locked');
    await click('#export-cancel');
    await waitFor(() => window.app.ctx.ui.exporting === false, null, 60000);
    const free = await lockState();
    assert.ok(free.inert.every((x) => !x) && free.sections.every((x) => !x) && !free.locked, 'UI restored after cancel');
    assert.equal(JSON.stringify(await seq()), before);
    await page.evaluate(() => {
      window.__fetch = window.fetch;
      window.fetch = (url, ...rest) => (String(url).includes('/api/export') ? Promise.reject(new Error('boom')) : window.__fetch(url, ...rest));
    });
    await click('#export-start');
    await waitFor(() => document.getElementById('export-error'), null, 30000);
    await page.evaluate(() => { window.fetch = window.__fetch; });
    const after = await lockState();
    assert.ok(after.inert.every((x) => !x) && !after.locked, 'UI restored after a failed export');
    await page.select('#export-quality', 'draft');
    await page.evaluate(() => window.app.ctx.edit((s) => { s.post.exposure = 1.25; }));
    assert.equal((await seq()).post.exposure, 1.25, 'edits work again');
    await restoreSeq(JSON.parse(before));
  });

  await step('gizmo drags coalesce into one undo step; gizmo detaches in Inspect', async () => {
    await page.evaluate(() => { const { ctx } = window.app; ctx.setMode('sequence'); ctx.setView('free'); ctx.ui.set('camKey', 0); ctx.ui.set('gizmo', { kind: 'camKey', index: 0 }); });
    await sleep(200);
    const r = await page.evaluate(() => {
      const { ctx, store } = window.app;
      const tc = ctx.viewport.gizmo;
      const proxy = tc.object;
      const before = store.past.length;
      for (let i = 0; i < 6; i++) { proxy.position.x += 0.1; tc.dispatchEvent({ type: 'objectChange' }); }
      return { attached: !!proxy, steps: store.past.length - before };
    });
    assert.ok(r.attached, 'gizmo attached in sequence + free view');
    assert.equal(r.steps, 1, 'six drag frames = one undo step');
    await domClick('#undo');
    const inspect = await page.evaluate(() => {
      const { ctx } = window.app;
      ctx.setMode('inspect');
      const out = { gizmo: ctx.ui.gizmo, attached: !!ctx.viewport.gizmo.object };
      ctx.setMode('sequence');
      return { ...out, after: !!ctx.viewport.gizmo.object };
    });
    assert.equal(inspect.gizmo, null);
    assert.equal(inspect.attached, false, 'detached while in Inspect');
    assert.equal(inspect.after, false, 'not re-attached on returning to Sequence');
    await page.evaluate(() => window.app.ctx.setView('shot'));
  });

  await step('materials: Paste with no part keeps the Cut slot; Cut slot is selectable', async () => {
    await tab('materials');
    await page.evaluate(() => { const { ctx } = window.app; ctx.ui.parts = new Set(); ctx.ui.touch('parts'); });
    await click('#mat-copy');
    await click('#mat-paste');
    await click('#mat-slot [data-value="cut"]');
    await flush();
    const s = await seq();
    assert.ok(s.materials.default.cut?.base, 'default.cut still present');
    assert.ok(await page.$('#mat-library'), 'panel renders for the Cut slot');
    await click('#mat-slot [data-value="all"]');
  });

  await step('camera Duplicate picks a free frame and is disabled when none exists', async () => {
    await tab('camera');
    const orig = await seq();
    const setKeys = (times) => page.evaluate((ts) => {
      const { ctx } = window.app;
      ctx.edit((s) => { const k0 = s.camera.keyframes[0]; s.camera.keyframes = ts.map((t) => ({ ...structuredClone(k0), t })); });
      ctx.ui.set('camKey', 0);
    }, times);
    const dur = orig.meta.duration;
    await setKeys([0, 1 / 24]);
    await sleep(150);
    assert.equal(await page.$eval('#cam-dup', (b) => b.disabled), true, 'keys one frame apart: nothing free');
    await setKeys([0, dur]);
    await page.evaluate(() => window.app.ctx.ui.set('camKey', 1));
    await sleep(150);
    assert.equal(await page.$eval('#cam-dup', (b) => b.disabled), true, 'last key at the end of the shot');
    await page.evaluate(() => window.app.ctx.ui.set('camKey', 0));
    await sleep(150);
    await click('#cam-dup');
    const times = (await seq()).camera.keyframes.map((k) => k.t);
    assert.equal(times.length, 3);
    assert.ok(new Set(times.map((t) => Math.round(t * 24))).size === 3, `distinct frames ${times}`);
    assert.ok(times[1] > 0 && times[1] < dur);
    await restoreSeq(orig);
  });

  await step('keys are written on frames; playback stop snaps; hotkeys leave focused controls alone', async () => {
    const orig = await seq();
    await page.evaluate(() => { const { ctx } = window.app; ctx.setTime(0.3); });
    await tab('environment');
    const r = await rowEl('Intensity');
    await (await r.$('.keybtn')).click();
    let t = (await seq()).environment.intensityTrack[0]?.t;
    assert.ok(Math.abs(t * 24 - Math.round(t * 24)) < 1e-9 && Math.abs(t - 0.3) < 1 / 24, `env key on a frame (${t})`);
    await restoreSeq(orig);
    const stopped = await page.evaluate(() => { const { ctx } = window.app; ctx.setTime(0.3); ctx.ui.set('playing', true); ctx.ui.set('playing', false); return ctx.ui.time; });
    assert.ok(Math.abs(stopped * 24 - Math.round(stopped * 24)) < 1e-9, `snapped on stop (${stopped})`);
    await page.evaluate(() => window.app.ctx.setTime(0));
    await page.focus('#toggle-safe');
    await page.keyboard.press('ArrowRight');
    await page.keyboard.press('Space');
    assert.equal(await page.evaluate(() => window.app.ctx.ui.time), 0, 'arrows do not move the playhead from a checkbox');
    assert.equal(await page.evaluate(() => window.app.ctx.ui.playing), false, 'Space does not play from a checkbox');
    await page.keyboard.press('Space');
    await page.evaluate(() => document.activeElement.blur());
  });

  await step('undo / redo restore the edited flag; selected timeline key follows structural edits', async () => {
    const r = await page.evaluate(() => {
      const { store, ctx } = window.app;
      store.replace(structuredClone(store.state), { edited: false });
      const out = [store.edited];
      ctx.edit((x) => { x.post.exposure = 1.7; });
      out.push(store.edited);
      store.undo();
      out.push(store.edited);
      store.redo();
      out.push(store.edited);
      return out;
    });
    assert.deepEqual(r, [false, true, false, true]);
    const orig = await seq();
    const idx = await page.evaluate(() => {
      const { ctx, store } = window.app;
      const k = store.state.camera.keyframes;
      ctx.ui.set('key', { row: 'cam', index: 1, t: k[1].t });
      const mid = (k[0].t + k[1].t) / 2;
      ctx.edit((x) => { x.camera.keyframes.splice(1, 0, { ...structuredClone(x.camera.keyframes[0]), t: mid }); });
      return { key: ctx.ui.key, t: k[1].t, now: store.state.camera.keyframes[ctx.ui.key.index].t };
    });
    assert.equal(idx.key.index, 2, 'selection re-indexed after an insert');
    assert.equal(idx.now, idx.t, 'still the same key');
    await page.evaluate(() => window.app.store.undo());
    assert.equal(JSON.stringify(await seq()), JSON.stringify(orig));
  });

  await step('layouts at 1440x900 and 1920x1080', async () => {
    await tab('camera');
    await click('#vp-view-btn');
    await click('#vp-view-menu [data-view="camera"]');
    await setFrame(11);
    await sleep(400);
    await shot('16-shot-view-1440');
    assert.equal(await tabRows(), 1, 'all inspector tabs visible on the rail at 1440');
    await page.setViewport({ width: 1920, height: 1080 });
    await sleep(500);
    await shot('17-shot-view-1920');
    assert.equal(await tabRows(), 1, 'all inspector tabs visible on the rail at 1920');
    await tab('lights');
    await click('#vp-view-btn');
    await click('#vp-view-menu [data-view="perspective"]');
    await sleep(400);
    await shot('18-free-view-1920');
    const overflow = await page.evaluate(() => ({ x: document.documentElement.scrollWidth > innerWidth, y: document.documentElement.scrollHeight > innerHeight }));
    assert.deepEqual(overflow, { x: false, y: false });
  });

  await step('resolution change follows in the safe frame and viewport aspect (after a preset)', async () => {
    await page.setViewport({ width: 1440, height: 900 });
    await click('#vp-view-btn');
    await click('#vp-view-menu [data-view="camera"]');
    await tab('export');
    const ratios = () => page.evaluate(() => {
      const c = document.getElementById('view').getBoundingClientRect(), s = document.getElementById('safe').getBoundingClientRect();
      return { canvas: c.width / c.height, safe: s.width / s.height, label: document.getElementById('safe').dataset.label };
    });
    await page.select('#export-res', 'square');
    await sleep(200);
    let r = await ratios();
    assert.ok(Math.abs(r.canvas - 1) < 0.02 && Math.abs(r.safe - 1) < 0.02, `square (${JSON.stringify(r)})`);
    assert.equal(r.label, '1080 x 1080');
    await click('#gallery [data-preset="hero-gold"]');
    if (!(await page.$eval('#preset-confirm', (e) => e.hidden))) await click('#preset-confirm-apply');
    await waitFor(() => window.app.ctx.presetId === 'hero-gold');
    await flush();
    assert.equal((await seq()).meta.width, 1080, 'preset keeps the project aspect');
    const ar = await page.evaluate(() => { const e = window.engine; return e.getSequence().meta.width / e.getSequence().meta.height; });
    assert.equal(ar, 1);
    await page.select('#export-res', 'vertical');
    await sleep(200);
    r = await ratios();
    assert.ok(Math.abs(r.canvas - 9 / 16) < 0.02 && Math.abs(r.safe - 9 / 16) < 0.02, `vertical (${JSON.stringify(r)})`);
    await page.select('#export-res', '1080p');
    await sleep(200);
    r = await ratios();
    assert.ok(Math.abs(r.canvas - 16 / 9) < 0.02 && Math.abs(r.safe - 16 / 9) < 0.02, `1080p (${JSON.stringify(r)})`);
  });

  await step('timeline zoom around the cursor, pan, fit, and sane ruler labels', async () => {
    const labels = () => page.$$eval('.tl-ruler .tick:not(.minor) span', (els) => els.map((e) => e.textContent));
    const view = () => page.evaluate(() => window.app.ctx.timeline.getView());
    const tAtX = (x) => page.evaluate((px) => { const v = window.app.ctx.timeline.getView(), r = document.querySelector('.tl-lanes').getBoundingClientRect(); return v.start + ((px - r.left) / r.width) * v.span; }, x);
    const sane = (l) => l.length >= 2 && new Set(l).size === l.length && l.every((t) => /^(\d+(\.\d+)?s|\d+:\d{2})$/.test(t));
    await page.evaluate(() => window.app.ctx.edit((s) => { s.meta.duration = 6; }));
    await sleep(150);
    let v = await view();
    assert.equal(v.fit, true);
    assert.ok(sane(await labels()), `fit labels ${await labels()}`);
    const lane = await (await page.$('.tl-lanes')).boundingBox();
    const x = lane.x + lane.width * 0.7, y = lane.y + 10;
    const t0 = await tAtX(x);
    await page.mouse.move(x, y);
    await page.mouse.wheel({ deltaY: -120 });
    await sleep(120);
    assert.ok((await view()).span < 5, 'a real wheel event zooms');
    await page.evaluate((px, py) => {
      for (let i = 0; i < 5; i++) document.querySelector('.tl-ruler').dispatchEvent(new WheelEvent('wheel', { deltaY: -120, clientX: px, clientY: py, bubbles: true, cancelable: true }));
    }, x, y);
    await sleep(150);
    v = await view();
    assert.equal(v.fit, false);
    assert.ok(v.span < 3, `zoomed in (span ${v.span})`);
    assert.ok(Math.abs((await tAtX(x)) - t0) < 0.05, 'time under the cursor stays put');
    const zl = await labels();
    assert.ok(sane(zl), `zoomed labels ${zl}`);
    assert.ok(await page.$eval('#tl-overview', (e) => e.classList.contains('on')), 'overview strip shown');
    await shot('19-timeline-zoomed');
    const start = v.start;
    await page.mouse.move(x, lane.y + 40);
    await page.mouse.wheel({ deltaX: 150, deltaY: 0 });
    await sleep(100);
    assert.notEqual((await view()).start, start, 'horizontal scroll pans');
    await page.click('button[aria-label="Fit the whole duration"]');
    assert.equal((await view()).fit, true);
    await page.evaluate(() => window.app.ctx.edit((s) => { s.meta.duration = 0.5; }));
    await sleep(150);
    assert.ok(sane(await labels()), `short-duration labels ${await labels()}`);
    await page.evaluate(() => { const t = window.app.ctx.timeline; t.zoomAt(0.5, 0.01); });
    assert.ok(sane(await labels()), `max-zoom labels ${await labels()}`);
    assert.ok((await view()).span >= 4 / 24 - 1e-9, 'cannot zoom below a few frames');
    await page.evaluate(() => window.app.ctx.timeline.fitView());
  });

  await step('a project with __proto__ keys does not pollute Object.prototype', async () => {
    const proj = JSON.parse(await page.evaluate(() => JSON.stringify(window.app.ctx.project.serialize())));
    const raw = JSON.stringify({ ...proj, sequence: '@@' }).replace('"@@"', '{"__proto__":{"pwned":"yes"},"constructor":{"prototype":{"pwned2":"yes"}},"name":42,"lights":[{"id":"bad:id:intensity","type":"point","position":[0,5,5]}]}');
    const file = path.join(downloads, 'pollute.json');
    fs.writeFileSync(file, raw);
    await (await page.$('#project-input')).uploadFile(file);
    await waitFor(() => window.app.store.state.lights.length === 1 && window.app.store.state.lights[0].id.includes('bad'));
    const r = await page.evaluate(() => ({ polluted: ({}).pwned ?? ({}).pwned2 ?? null, id: window.app.store.state.lights[0].id, name: window.app.store.state.name }));
    assert.equal(r.polluted, null);
    assert.ok(!r.id.includes(':'), `light id sanitised (${r.id})`);
    assert.equal(r.name, '42');
    const direct = await page.evaluate(async () => {
      const { deepMerge } = await import('/src/util.js');
      deepMerge({}, JSON.parse('{"__proto__":{"polluted3":1}}'));
      return ({}).polluted3 ?? null;
    });
    assert.equal(direct, null);
    await tab('lights');
    await click('#light-list .li');
    await sleep(200);
    await page.evaluate(() => window.app.ctx.setView('free'));
    await sleep(200);
    assert.ok(await page.$('#light-name'), 'lights panel renders for the loaded light');
    await shot('20-lights-sanitised');
  });

  await step('light ids: rename strips ":"; row ids parse with first/last separator; one failing listener cannot starve the rest', async () => {
    await page.click('#light-name', { clickCount: 3 });
    await page.keyboard.type('a:b:c');
    await page.keyboard.press('Enter');
    await sleep(200);
    const id = (await seq()).lights[0].id;
    assert.ok(!id.includes(':'), `renamed to ${id}`);
    const r = await page.evaluate(async () => {
      const { describe, parseLightRow } = await import('/src/ui/tracks-model.js');
      const { Emitter } = await import('/src/ui/dom.js');
      const d = describe('light:we:ird:id:intensity');
      const e = new Emitter();
      const calls = [];
      e.on('x', () => { throw new Error('listener failure'); });
      e.on('x', () => calls.push('second'));
      e.emit('x'); e.emit('x');
      return { parsed: parseLightRow('light:we:ird:id:intensity'), label: d?.label, calls };
    });
    assert.deepEqual(r.parsed, { id: 'we:ird:id', prop: 'intensity' });
    assert.ok(r.label?.startsWith('we:ird:id'));
    assert.deepEqual(r.calls, ['second', 'second']);
    const logged = errors.filter((e) => /Listener for "x" failed/.test(e));
    assert.equal(logged.length, 1, 'failure logged once');
    for (const e of logged) errors.splice(errors.indexOf(e), 1);
  });

  await step('malformed project files are rejected as a whole and leave the project untouched', async () => {
    const good = JSON.parse(await page.evaluate(() => JSON.stringify(window.app.ctx.project.serialize())));
    const before = JSON.stringify(await seq());
    const svgBefore = await page.evaluate(() => window.app.ctx.svg);
    const cases = {
      'null.json': 'null',
      'array.json': '[]',
      'badsvg.json': JSON.stringify({ ...good, svg: '<not-svg' }),
      'badkeys.json': JSON.stringify({ ...good, sequence: { ...good.sequence, camera: { keyframes: 'nope' } } }),
      'badlights.json': JSON.stringify({ ...good, sequence: { ...good.sequence, lights: { a: 1 } } }),
      'badmeta.json': JSON.stringify({ ...good, sequence: { ...good.sequence, meta: { width: 'wide' } } }),
      'future.json': JSON.stringify({ ...good, version: 99 }),
    };
    for (const [name, body] of Object.entries(cases)) {
      const file = path.join(downloads, name);
      fs.writeFileSync(file, body);
      await page.evaluate(() => { document.getElementById('toasts')?.replaceChildren(); });
      await (await page.$('#project-input')).uploadFile(file);
      await waitFor(() => document.querySelector('#toasts .toast'));
      assert.equal(JSON.stringify(await seq()), before, `${name}: sequence untouched`);
      assert.equal(await page.evaluate(() => window.app.ctx.svg), svgBefore, `${name}: logo untouched`);
    }
    const odd = path.join(downloads, 'odd-angles.json');
    fs.writeFileSync(odd, JSON.stringify({ ...good, savedAngles: {}, sequence: { ...good.sequence, name: 7 } }));
    await (await page.$('#project-input')).uploadFile(odd);
    await waitFor(() => window.app.store.state.name === '7');
    assert.equal(await page.evaluate(() => Array.isArray(window.app.ctx.ui.savedAngles)), true);
    await tab('camera');
    assert.ok(await page.$('#cam-keys'), 'camera panel renders');
    await click('#project-save');
    await sleep(300);
  });

  await step('upload failures: status cleared, non-JSON 413 and server hints are readable', async () => {
    const run = (mode) => page.evaluate(async (m) => {
      window.__fetch = window.fetch;
      window.fetch = (url, ...rest) => {
        if (!String(url).includes('/api/ingest') || String(url).includes('capabilities')) return window.__fetch(url, ...rest);
        if (m === 'html') return Promise.resolve(new Response('<html>Payload Too Large</html>', { status: 413, headers: { 'content-type': 'text/html' } }));
        if (m === 'json') return Promise.resolve(new Response(JSON.stringify({ ok: false, error: 'Bad logo', hint: 'Try a PNG' }), { status: 422, headers: { 'content-type': 'application/json' } }));
        return Promise.reject(new Error('offline'));
      };
      await window.app.ctx.loadFiles([new File(['x'], 'x.svg')]);
      window.fetch = window.__fetch;
      return { status: document.getElementById('ingest-status').textContent, top: document.getElementById('status').textContent };
    }, mode);
    let r = await run('html');
    assert.ok(/too large/i.test(r.status) && !/JSON|Unexpected/.test(r.status), r.status);
    assert.equal(r.top, '');
    r = await run('json');
    assert.ok(r.status.includes('Bad logo') && r.status.includes('Try a PNG'), r.status);
    assert.equal(r.top, '');
    r = await run('net');
    assert.ok(/offline/.test(r.status));
    assert.equal(r.top, '');
  });

  await step('second upload refreshes preset thumbnails and revokes HDR object URLs', async () => {
    await tab('environment');
    const header = Buffer.from('#?RADIANCE\nFORMAT=32-bit_rle_rgbe\n\n-Y 1 +X 2\n');
    const hdr = path.join(outDir, 'test.hdr');
    fs.writeFileSync(hdr, Buffer.concat([header, Buffer.from([128, 128, 128, 129, 100, 100, 100, 129])]));
    await (await page.$('#hdr-input')).uploadFile(hdr);
    await waitFor(() => window.engine.getSequence().environment.kind === 'hdr');
    await flush();
    const url = await page.evaluate(() => window.app.store.state.environment.hdrUrl);
    assert.ok(url.startsWith('blob:'));
    await waitFor(() => document.querySelectorAll('#gallery .card.ready').length >= 1, null, 60000);
    const before = await page.evaluate(() => {
      const card = document.querySelector('#gallery .card.ready');
      window.__card = card;
      return { id: card.dataset.preset, png: card.querySelector('canvas').toDataURL() };
    });
    await (await page.$('#file-input')).uploadFile(path.join(root, 'tests/test-logo.svg'));
    await waitFor(() => window.__card && !document.contains(window.__card));
    await waitFor((id) => document.querySelector(`#gallery .card.ready[data-preset="${id}"]`), before.id, 60000);
    const after = await page.evaluate((id) => document.querySelector(`#gallery .card.ready[data-preset="${id}"] canvas`).toDataURL(), before.id);
    assert.notEqual(after, before.png, 'thumbnail re-rendered with the new logo');
    probedUrl = url;
    const alive = await page.evaluate((u) => fetch(u).then(() => true, () => false), url);
    await sleep(300);
    assert.equal(alive, false, 'HDR object URL revoked after a new logo reset the project');
    await sleep(300);
    await shot('21-second-logo-gallery');
  });

  // the probe of the revoked HDR URL is expected to log a failed load (possibly several times)
  const real = errors.filter((e) => !/favicon/.test(e) && !(probedUrl && e.includes(probedUrl)));
  await step('no console errors', async () => { assert.deepEqual(real, []); });
} finally {
  await browser.close();
  server.close();
}
console.log(failed ? `${failed} step(s) failed` : 'all steps passed');
process.exit(failed ? 1 : 0);
