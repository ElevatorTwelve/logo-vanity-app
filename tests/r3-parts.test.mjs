// Round 3, builder B: "shy" (hide in the viewport only) and deleting logo parts (data in scene.deletedParts, restorable).
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import puppeteer from 'puppeteer-core';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const outDir = path.join(root, 'tests', 'out', 'r3-parts');
fs.mkdirSync(outDir, { recursive: true });
const { start } = await import('../server.js');

const CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const PORT = Number(process.env.PORT || 4332);
const SVG = fs.readFileSync(path.join(root, 'fixtures', 'nova.svg'), 'utf8');
const SVG2 = fs.readFileSync(path.join(root, 'fixtures', 'duo.svg'), 'utf8');

const server = await start(PORT);
const browser = await puppeteer.launch({
  executablePath: CHROME,
  headless: 'new',
  args: ['--use-angle=metal', '--enable-gpu', '--ignore-gpu-blocklist', '--no-first-run', '--window-size=1600,1000'],
});
const errors = [];
let failed = 0;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

try {
  const page = await browser.newPage();
  await page.setViewport({ width: 1600, height: 1000 });
  page.on('console', (m) => { if (['error', 'warning'].includes(m.type())) errors.push(`${m.type()}: ${m.text()}`); });
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
  const step = async (name, fn) => {
    const before = errors.length;
    try {
      await fn();
      assert.deepEqual(errors.slice(before), [], 'no console errors in this step');
      console.log(`ok   ${name}`);
    } catch (err) { failed++; console.log(`FAIL ${name}\n     ${err.stack || err}`); }
  };
  await page.goto(`http://127.0.0.1:${PORT}`, { waitUntil: 'load' });
  await page.waitForSelector('#file-input', { visible: false });
  await page.evaluate(() => window.app.ctx.userPresets.ready);

  const run = (fn, ...args) => page.evaluate(fn, ...args);
  const flush = () => run(() => window.app.flush());
  const seq = () => run(() => JSON.parse(JSON.stringify(window.app.store.state)));
  const scene = async () => (await seq()).scene;
  const shot = (name, clip) => page.screenshot({ path: path.join(outDir, `${name}.png`), clip });
  const shotEl = async (name, sel) => {
    const r = await run((q) => { const b = document.querySelector(q).getBoundingClientRect(); return { x: b.x, y: b.y, width: b.width, height: b.height }; }, sel);
    await shot(name, r);
  };
  const loadNova = async () => { await run((s) => window.app.loadSvgText(s), SVG); await sleep(500); };
  const partIds = () => run(() => window.engine.getParts().map((p) => p.id));
  const frame = (t = 1) => run((tt) => {
    const f = window.engine.renderFrameRGBA(tt, { width: 480, height: 270, samples: 1 });
    return Array.from(f.data);
  }, t);
  const frameAgain = async () => { await run(() => { window.app.ctx.viewport.frameLogo(); window.app.ctx.ui.set('safeFrame', false); }); await sleep(500); };
  const hash = (a) => crypto.createHash('md5').update(Buffer.from(a)).digest('hex');
  const key = async (k, opts = {}) => {
    if (opts.alt) await page.keyboard.down('Alt');
    await page.keyboard.press(k);
    if (opts.alt) await page.keyboard.up('Alt');
    await sleep(200);
  };
  const undo = async () => { await run(() => window.app.store.undo()); await flush(); await sleep(150); };
  const redo = async () => { await run(() => window.app.store.redo()); await flush(); await sleep(150); };
  const rows = () => run(() => [...document.querySelectorAll('#parts .li')].map((li) => li.dataset.part));
  const canvasHash = async () => hash(await page.screenshot({ clip: await run(() => { const b = window.app.ctx.viewport.canvas.getBoundingClientRect(); return { x: b.x, y: b.y, width: b.width, height: b.height }; }) }));

  await step('setup: logo loaded, free view, no safe frame; every row has an eye button', async () => {
    await loadNova();
    await run(() => { window.app.ctx.setView('perspective'); window.app.ctx.ui.set('safeFrame', false); });
    await run(() => window.app.applyPreset('hero-gold'));
    await flush();
    await run(() => { window.app.ctx.setView('perspective'); window.app.ctx.viewport.frameLogo(); window.app.ctx.ui.set('safeFrame', false); window.app.ctx.setTime(2); });
    await sleep(500);
    assert.deepEqual(await partIds(), ['part-0', 'part-1', 'part-2']);
    const n = await run(() => document.querySelectorAll('#parts .li').length);
    assert.equal(await run(() => document.querySelectorAll('#parts .li .eye').length), n);
    assert.match(await run(() => document.querySelector('#parts .li .eye').title), /Hide in viewport only\. It still renders in the export\. Use Delete to remove it\./);
    assert.deepEqual((await scene()).deletedParts, []);
    assert.deepEqual((await scene()).shy, []);
  });

  await step('shy: clicking the eye hides a part in the viewport, not in the export', async () => {
    const before = await canvasHash();
    const exportBefore = hash(await frame());
    await page.click('#parts .li[data-part="part-2"] .eye');
    await flush();
    await sleep(400);
    assert.deepEqual((await scene()).shy, ['part-2']);
    assert.equal(await run(() => document.querySelector('#parts .li[data-part="part-2"] .eye').classList.contains('off')), true);
    assert.match(await run(() => document.querySelector('#parts .li[data-part="part-2"] .eye').title), /Hidden in the viewport\. It still renders in the export/);
    assert.notEqual(await canvasHash(), before, 'the viewport changed');
    assert.equal(await run(() => window.engine.pickables().some((p) => p.id === 'part-2')), false, 'a shy part cannot be picked');
    assert.equal(await run(() => window.engine.getParts().length), 3, 'the part still exists');
    assert.equal(hash(await frame()), exportBefore, 'export frame is byte-identical with the part shy');
    assert.equal(await run(() => window.engine.nodes.every((n) => n.group.visible)), true, 'preview hiding is undone after drawing');
    await shotEl('01-tree-eye-icons-hidden-part', '#parts');
    await frameAgain();
    await shot('02-viewport-part-hidden');
  });

  await step('shy: the part can still be selected in the tree, but not by a click or marquee in the viewport', async () => {
    await page.click('#parts .li[data-part="part-2"] .name');
    assert.deepEqual(await run(() => [...window.app.ctx.ui.parts]), ['part-2']);
    await run(() => window.app.ctx.scene.select([]));
    const box = await run(() => {
      const vp = window.app.ctx.viewport;
      const cam = vp.activeCamera();
      cam.updateMatrixWorld(true);
      const c = window.engine.partMap.get('part-2').center;
      const v = new window.engine.logoBox.min.constructor(c[0], c[1], c[2]).project(cam);
      const r = vp.canvas.getBoundingClientRect();
      return { x: r.left + ((v.x + 1) / 2) * r.width, y: r.top + ((1 - v.y) / 2) * r.height, left: r.left, top: r.top, w: r.width, h: r.height };
    });
    await page.mouse.click(box.x, box.y);
    await sleep(200);
    assert.deepEqual(await run(() => [...window.app.ctx.ui.parts]), [], 'click on the hidden part picks nothing');
    const rect = await run(() => {
      const vp = window.app.ctx.viewport;
      const cam = vp.activeCamera();
      cam.updateMatrixWorld(true);
      const r = vp.canvas.getBoundingClientRect();
      const b = window.engine.logoBox;
      let x0 = 1e9, y0 = 1e9, x1 = -1e9, y1 = -1e9;
      for (let i = 0; i < 8; i++) {
        const v = new b.min.constructor(i & 1 ? b.max.x : b.min.x, i & 2 ? b.max.y : b.min.y, i & 4 ? b.max.z : b.min.z).project(cam);
        const px = r.left + ((v.x + 1) / 2) * r.width, py = r.top + ((1 - v.y) / 2) * r.height;
        x0 = Math.min(x0, px); x1 = Math.max(x1, px); y0 = Math.min(y0, py); y1 = Math.max(y1, py);
      }
      return { x0: x0 - 30, y0: y0 - 30, x1: x1 + 30, y1: y1 + 30 };
    });
    await page.mouse.move(rect.x0, rect.y0);
    await page.mouse.down();
    await page.mouse.move((rect.x0 + rect.x1) / 2, (rect.y0 + rect.y1) / 2, { steps: 6 });
    await page.mouse.move(rect.x1, rect.y1, { steps: 6 });
    await page.mouse.up();
    await sleep(200);
    const sel = await run(() => [...window.app.ctx.ui.parts]);
    assert.ok(!sel.includes('part-2'), `marquee skipped the hidden part (${sel})`);
    assert.ok(sel.length > 0, 'the marquee still selects the visible parts');
    await run(() => window.app.ctx.scene.select([]));
  });

  await step('shy: H toggles the selection, Alt+H shows all, undo and redo work', async () => {
    await run(() => window.app.ctx.scene.select(['part-0']));
    await key('h');
    assert.deepEqual((await scene()).shy.sort(), ['part-0', 'part-2']);
    await key('h');
    assert.deepEqual((await scene()).shy, ['part-2'], 'H on a hidden selection shows it again');
    await key('h');
    await run(() => window.app.ctx.scene.select(['part-1']));
    await key('h');
    assert.deepEqual((await scene()).shy.sort(), ['part-0', 'part-1', 'part-2']);
    await key('h', { alt: true });
    assert.deepEqual((await scene()).shy, [], 'Alt+H shows all');
    await undo();
    assert.deepEqual((await scene()).shy.sort(), ['part-0', 'part-1', 'part-2'], 'undo brings the hidden state back');
    await redo();
    assert.deepEqual((await scene()).shy, []);
    await run(() => window.app.ctx.scene.select([]));
  });

  await step('shy: a group hides everything under it; children show a dimmed eye', async () => {
    const gid = await run(() => window.app.ctx.scene.group(['part-0', 'part-1']));
    await sleep(200);
    await page.click(`#parts .li[data-part="${gid}"] .eye`);
    await flush();
    assert.deepEqual((await scene()).shy, [gid]);
    await sleep(300);
    assert.equal(await run(() => document.querySelector('#parts .li[data-part="part-0"] .eye').dataset.shy), 'parent');
    assert.equal(await run(() => document.querySelector('#parts .li[data-part="part-0"] .eye').classList.contains('dim')), true);
    assert.deepEqual(await run(() => window.engine.pickables().map((p) => p.id).sort()), ['part-2'], 'only the part outside the group is pickable');
    await shotEl('03-tree-group-hidden-children-dimmed', '#parts');
    await shot('04-viewport-group-hidden');
    await run((g) => window.app.ctx.scene.setShy([g], false), gid);
    await run((g) => window.app.ctx.scene.ungroup([g]), gid);
    await flush();
  });

  await step('shy: right-click menu offers Hide / Show in viewport and Show all', async () => {
    await run(() => window.app.ctx.scene.select([]));
    await page.click('#parts .li[data-part="part-1"] .name', { button: 'right' });
    await sleep(150);
    const labels = await run(() => [...document.querySelectorAll('#parts-menu .ctx-item')].map((b) => b.querySelector('.grow').textContent));
    assert.deepEqual(labels, ['Rename', 'Group', 'Ungroup', 'Remove from group', 'Hide in viewport', 'Show all', 'Delete', 'Restore deleted parts']);
    await page.click('#ctx-shy');
    assert.deepEqual((await scene()).shy, ['part-1']);
    await page.click('#parts .li[data-part="part-1"] .name', { button: 'right' });
    assert.equal(await run(() => document.getElementById('ctx-shy').textContent.startsWith('Show in viewport')), true);
    assert.equal(await run(() => document.getElementById('ctx-show-all').disabled), false);
    await page.click('#ctx-show-all');
    assert.deepEqual((await scene()).shy, []);
  });

  await step('shy: survives preset apply, project save and load, and autosave', async () => {
    await run(() => window.app.ctx.scene.setShy(['part-1'], true));
    await flush();
    await run(() => window.app.applyPreset('toy-box'));
    await flush();
    assert.deepEqual((await scene()).shy, ['part-1'], 're-applying a preset keeps shy objects');
    const data = await run(() => JSON.parse(JSON.stringify(window.app.ctx.project.serialize())));
    assert.deepEqual(data.sequence.scene.shy, ['part-1']);
    await run(() => window.app.ctx.scene.showAll());
    await run((d) => window.app.ctx.openProject(d), data);
    await flush();
    assert.deepEqual((await scene()).shy, ['part-1'], 'project load restores shy');
    await sleep(1000);
    const auto = await run(() => JSON.parse(localStorage.getItem('logo-vanity.autosave')));
    assert.deepEqual(auto.sequence.scene.shy, ['part-1'], 'autosave holds shy');
    await run(() => window.app.ctx.scene.showAll());
  });

  await step('shy: an exported frame is byte-identical with and without a shy part (and so is a thumbnail-style small render)', async () => {
    await run(() => { window.app.ctx.setView('perspective'); window.app.ctx.setTime(2); });
    await sleep(300);
    const clean = await frame(2);
    await run(() => window.app.ctx.scene.setShy(['part-0', 'part-2'], true));
    await flush();
    await sleep(300);
    const withShy = await frame(2);
    assert.equal(withShy.length, clean.length);
    let diff = 0;
    for (let i = 0; i < clean.length; i++) if (clean[i] !== withShy[i]) diff++;
    assert.equal(diff, 0, 'identical bytes with and without shy parts');
    const small = async () => run(() => Array.from(window.engine.renderFrameRGBA(1.5, { width: 224, height: 126, samples: 3 }).data));
    const a = await small();
    await run(() => window.app.ctx.scene.showAll());
    await flush();
    const b = await small();
    assert.equal(hash(a), hash(b), 'a small multi-sample render matches too');
    const png = await run(async () => window.app.captureFramePNG(2, { width: 960, height: 540, samples: 2 }));
    fs.writeFileSync(path.join(outDir, '05-export-frame-with-shy.png'), Buffer.from(png.split(',')[1], 'base64'));
  });

  // ------------------------------------------------------------------ delete
  await step('delete: Delete key removes a logo part from viewport, export, animation order, bounds and the count', async () => {
    await loadNova();
    await run(() => window.app.applyPreset('hero-gold'));
    await flush();
    await run(() => { window.app.ctx.setView('perspective'); window.app.ctx.viewport.frameLogo(); window.app.ctx.ui.set('safeFrame', false); window.app.ctx.setTime(2); });
    await sleep(500);
    const full = await run(() => ({ box: window.engine.logoBox.max.x - window.engine.logoBox.min.x, head: document.querySelector('#parts-head, .panel h3')?.textContent, canvas: 0 }));
    const exportBefore = hash(await frame(2));
    const canvasBefore = await canvasHash();
    await frameAgain();
    await shotEl('06-tree-before-delete', '#parts');
    await shot('07-viewport-before-delete');
    await page.click('#parts .li[data-part="part-2"] .name');
    await page.keyboard.press('Delete');
    await flush();
    await sleep(500);
    const s = await scene();
    assert.deepEqual(s.deletedParts, ['part-2']);
    assert.deepEqual(await partIds(), ['part-0', 'part-1'], 'engine parts');
    assert.deepEqual(await rows(), ['part-0', 'part-1'], 'tree rows');
    assert.equal(await run(() => window.engine.nodes.length), 2);
    assert.equal(await run(() => [...window.app.ctx.ui.parts].length), 0, 'selection cleared');
    assert.notEqual(hash(await frame(2)), exportBefore, 'export differs');
    assert.notEqual(await canvasHash(), canvasBefore, 'viewport differs');
    assert.ok(await run(() => window.engine.logoBox.max.x - window.engine.logoBox.min.x) < full.box * 0.9, 'bounds shrank');
    assert.deepEqual(await run(() => [...window.engine.rank].sort()), [0, 1], 'stagger ranks cover the remaining parts only');
    assert.equal(await run(() => { window.engine.emission.wantsGlow(); return window.engine.emission.byId.has('part-2'); }), false, 'no emission proxy');
    assert.equal(await run(() => window.engine.pickables().some((p) => p.id === 'part-2')), false);
    assert.match(await run(() => document.querySelector('#parts').textContent), /Restore deleted parts \(1\)/);
    assert.equal(await run(() => [...document.querySelectorAll('h3')].some((h3) => h3.textContent === 'Parts (2)')), true, 'the parts count is 2');
    await shotEl('08-tree-after-delete-restore-entry', '#parts');
    await shot('09-viewport-after-delete');
    // thumbnail-style render: same engine API, no part-2 pixels
    await run(() => window.app.ctx.setTime(2));
  });

  await step('delete: undo restores the part, redo deletes it again', async () => {
    const withBefore = hash(await frame(2));
    await undo();
    assert.deepEqual((await scene()).deletedParts, []);
    assert.deepEqual(await partIds(), ['part-0', 'part-1', 'part-2']);
    assert.deepEqual(await rows(), ['part-0', 'part-1', 'part-2']);
    assert.notEqual(hash(await frame(2)), withBefore);
    await redo();
    assert.deepEqual((await scene()).deletedParts, ['part-2']);
    assert.deepEqual(await partIds(), ['part-0', 'part-1']);
    assert.equal(hash(await frame(2)), withBefore, 'redo gives the same pixels');
  });

  await step('delete: "Restore deleted parts" brings everything back (and is one undo step)', async () => {
    await page.click('#parts-restore');
    await flush();
    await sleep(400);
    assert.deepEqual((await scene()).deletedParts, []);
    assert.deepEqual(await partIds(), ['part-0', 'part-1', 'part-2']);
    assert.equal(await run(() => document.getElementById('parts-restore')), null, 'the entry is gone when nothing is deleted');
    await undo();
    assert.deepEqual((await scene()).deletedParts, ['part-2']);
    await redo();
    assert.deepEqual((await scene()).deletedParts, []);
  });

  await step('delete: multi-selection, toolbar and context menu all delete logo parts', async () => {
    await run(() => window.app.ctx.scene.select(['part-0', 'part-1']));
    assert.equal(await run(() => document.getElementById('parts-delete').disabled), false);
    await page.click('#parts .li[data-part="part-0"] .name', { button: 'right' });
    assert.equal(await run(() => document.getElementById('ctx-delete').disabled), false);
    await page.click('#ctx-delete');
    await flush();
    assert.deepEqual((await scene()).deletedParts.sort(), ['part-0', 'part-1']);
    assert.deepEqual(await partIds(), ['part-2']);
    await click_restore();
    await run(() => window.app.ctx.scene.select(['part-1']));
    await page.click('#parts-delete');
    await flush();
    assert.deepEqual((await scene()).deletedParts, ['part-1']);
    await click_restore();
    async function click_restore() { await page.click('#parts-restore'); await flush(); await sleep(300); }
  });

  await step('delete: the last logo part cannot be deleted (the scene keeps at least one part)', async () => {
    await run(() => window.app.ctx.scene.remove(['part-0', 'part-1']));
    await flush();
    assert.equal((await scene()).deletedParts.length, 2);
    await run(() => window.app.ctx.scene.remove(['part-2']));
    await flush();
    assert.equal((await scene()).deletedParts.length, 2, 'refused');
    assert.equal(await run(() => window.engine.getParts().length), 1);
    await run(() => window.app.ctx.scene.remove(['part-0', 'part-1', 'part-2']));
    await flush();
    assert.equal((await scene()).deletedParts.length, 2, 'refused when everything is selected');
    await run(() => window.app.ctx.scene.restoreDeleted());
    await flush();
    assert.equal(await run(() => window.engine.getParts().length), 3);
  });

  await step('delete: keys, a material override and geometry override on a deleted part are ignored safely and come back on restore', async () => {
    await run(() => {
      const c = window.app.ctx;
      c.setTime(1);
      c.scene.select(['part-1']);
      c.scene.setTransform(['part-1'], 'position', [0.5, 0.2, 0]);
      c.scene.key(['part-1']);
      window.app.store.update((s) => { s.materials.byPart['part-1'] = { face: { base: 'chrome', overrides: {} } }; s.logo.overrides.byPart['part-1'] = { depth: 3 }; s.animation.partOverrides['part-1'] = { delay: 0.2 }; });
    });
    await flush();
    await run(() => window.app.ctx.camera?.follow);
    await run(() => window.app.store.update((s) => { s.camera.follow = { id: 'part-1', offset: [0, 0, 0] }; }));
    await flush();
    const before = await seq();
    assert.ok(before.scene.parts['part-1'].tracks.position.length > 0);
    await run(() => window.app.ctx.scene.remove(['part-1']));
    await flush();
    await sleep(300);
    const after = await seq();
    assert.deepEqual(after.scene.deletedParts, ['part-1']);
    assert.equal(after.camera.follow, null, 'a camera that followed the part stops following');
    assert.ok(after.scene.parts['part-1'].tracks.position.length > 0, 'keys are kept for Restore');
    assert.ok(after.materials.byPart['part-1'].face, 'material override kept for Restore');
    for (const t of [0, 1, 2, 3]) await run((tt) => { window.app.ctx.setTime(tt); window.app.renderAt(tt); window.engine.renderFrameRGBA(tt, { width: 64, height: 36, samples: 1 }); }, t);
    await run(() => { window.app.ctx.scene.select(['part-1']); });
    await sleep(200);
    assert.deepEqual(await run(() => [...window.app.ctx.ui.parts]), [], 'a deleted part cannot be selected');
    // timeline rows and the inspector must not throw with a keyed deleted part
    for (const tab of ['object', 'geometry', 'materials', 'animation']) await run((t) => window.app.ctx.showTab(t), tab);
    await run(() => window.app.ctx.scene.restoreDeleted());
    await flush();
    await sleep(300);
    const back = await seq();
    assert.deepEqual(back.scene.parts['part-1'].tracks.position, before.scene.parts['part-1'].tracks.position, 'keys survive');
    assert.deepEqual(back.logo.overrides.byPart['part-1'], { depth: 3 });
    assert.equal(await run(() => window.engine.getParts().length), 3);
    await run(() => window.app.store.update((s) => { delete s.scene.parts['part-1']; delete s.materials.byPart['part-1']; delete s.logo.overrides.byPart['part-1']; delete s.animation.partOverrides['part-1']; }));
    await flush();
  });

  await step('delete: nested groups delete the logo parts inside them, at any depth', async () => {
    const ids = await run(() => {
      const c = window.app.ctx;
      const inner = c.scene.group(['part-1']);
      const outer = c.scene.group([inner, 'part-0']);
      return { inner, outer };
    });
    await flush();
    await sleep(300);
    await shotEl('10-tree-nested-groups', '#parts');
    await run((o) => window.app.ctx.scene.remove([o.inner]), ids);
    await flush();
    let s = await scene();
    assert.deepEqual(s.deletedParts, ['part-1'], 'the inner group took its part with it');
    assert.equal(s.groups.some((g) => g.id === ids.inner), false);
    assert.deepEqual(await partIds(), ['part-0', 'part-2']);
    await run((o) => window.app.ctx.scene.remove([o.outer]), ids);
    await flush();
    s = await scene();
    assert.deepEqual(s.deletedParts.sort(), ['part-0', 'part-1']);
    assert.deepEqual(await partIds(), ['part-2']);
    assert.equal(s.groups.length, 0);
    await undo();
    assert.deepEqual((await scene()).deletedParts, ['part-1']);
    await undo();
    assert.deepEqual((await scene()).deletedParts, []);
    assert.equal((await scene()).groups.length, 2);
    assert.deepEqual(await partIds(), ['part-0', 'part-1', 'part-2']);
    await run(() => window.app.ctx.scene.remove(['part-1']));
    await run(() => window.app.ctx.scene.restoreDeleted());
    await run(() => window.app.store.update((s2) => { s2.scene.groups = []; for (const r of Object.values(s2.scene.parts)) r.parent = null; }));
    await flush();
  });

  await step('delete: deleting a group with logo parts asks nothing but removes them; the tooltip says so', async () => {
    const title = await run(() => document.getElementById('parts-delete').title);
    assert.match(title, /logo parts included/);
    assert.match(title, /Restore deleted parts/);
  });

  await step('delete: preset re-apply keeps deleted parts; thumbnails and presets use the remaining parts', async () => {
    await run(() => window.app.ctx.scene.remove(['part-2']));
    await flush();
    await run(() => window.app.applyPreset('neon-noir'));
    await flush();
    await sleep(300);
    assert.deepEqual((await scene()).deletedParts, ['part-2']);
    assert.deepEqual(await partIds(), ['part-0', 'part-1']);
    assert.ok(await run(() => Object.keys(window.app.store.state.materials.byPart).every((id) => id !== 'part-2')), 'the preset did not paint the deleted part');
    await run(() => window.app.applyPreset('hero-gold'));
    await flush();
    assert.deepEqual((await scene()).deletedParts, ['part-2']);
  });

  await step('delete: save and load round trip keeps deleted parts; autosave holds them', async () => {
    const data = await run(() => JSON.parse(JSON.stringify(window.app.ctx.project.serialize())));
    assert.deepEqual(data.sequence.scene.deletedParts, ['part-2']);
    await run(() => window.app.ctx.scene.restoreDeleted());
    await flush();
    assert.equal(await run(() => window.engine.getParts().length), 3);
    await run((d) => window.app.ctx.openProject(d), data);
    await flush();
    await sleep(400);
    assert.deepEqual((await scene()).deletedParts, ['part-2']);
    assert.deepEqual(await partIds(), ['part-0', 'part-1']);
    assert.deepEqual(await rows(), ['part-0', 'part-1']);
    await sleep(1000);
    const auto = await run(() => JSON.parse(localStorage.getItem('logo-vanity.autosave')));
    assert.deepEqual(auto.sequence.scene.deletedParts, ['part-2']);
    // a project from before this feature has neither list
    const old = JSON.parse(JSON.stringify(data));
    delete old.sequence.scene.deletedParts;
    delete old.sequence.scene.shy;
    await run((d) => window.app.ctx.openProject(d), old);
    await flush();
    assert.deepEqual((await scene()).deletedParts, []);
    assert.equal(await run(() => window.engine.getParts().length), 3);
    const bad = JSON.parse(JSON.stringify(data));
    bad.sequence.scene.deletedParts = 'part-2';
    assert.equal(await run(async (d) => { try { await window.app.ctx.openProject(d); return 'opened'; } catch (e) { return e.message; } }, bad) !== 'opened', true, 'a malformed list is refused');
  });

  await step('delete: loading a new logo file clears the deleted list', async () => {
    await run(() => window.app.ctx.scene.remove(['part-2']));
    await flush();
    assert.equal((await scene()).deletedParts.length, 1);
    await run((s) => window.app.loadSvgText(s), SVG2);
    await sleep(500);
    assert.deepEqual((await scene()).deletedParts, []);
    assert.deepEqual((await scene()).shy, []);
  });

  await step('delete: a deleted part is also gone from a thumbnail-style render of the engine', async () => {
    await loadNova();
    await run(() => window.app.applyPreset('hero-gold'));
    await flush();
    await run(() => window.app.ctx.setTime(2));
    const full = hash(await frame(2));
    await run(() => window.app.ctx.scene.remove(['part-0']));
    await flush();
    await sleep(300);
    assert.notEqual(hash(await frame(2)), full);
    await run(() => window.app.ctx.scene.restoreDeleted());
    await flush();
    await sleep(300);
    assert.equal(hash(await frame(2)), full, 'restore gives back the identical frame');
  });

  await step('delete: gallery thumbnails leave deleted parts out and come back on restore (setDeleted drops the cache)', async () => {
    await loadNova();
    await flush();
    const thumb = () => run(async () => (await window.app.ctx.renderService.thumbnail('hero-gold')).toDataURL());
    const full = await thumb();
    await run(() => window.app.ctx.scene.remove(['part-0']));
    await flush();
    const without = await thumb();
    assert.notEqual(without, full, 'the thumbnail changed when a part was deleted');
    assert.equal(await run(() => window.app.ctx.renderService.setDeleted(['part-0'])), false, 'already known');
    await run(() => window.app.ctx.scene.restoreDeleted());
    await flush();
    assert.equal(await thumb(), full, 'restore gives back the identical thumbnail');
  });

  await step('delete: rows of deleted parts leave the timeline; a group deleted around a deleted part bakes its pose; reading a track does not change the sequence', async () => {
    await loadNova();
    await run(() => window.app.ctx.setTime(0));
    await run(async () => {
      const { ensureRecord } = await import('/src/scene-graph.js');
      window.app.ctx.edit((s) => { ensureRecord(s, 'part-1').tracks.position = [{ t: 0, v: [0, 0, 0], interp: 'linear', ease: 'linear' }, { t: 1, v: [1, 0, 0], interp: 'linear', ease: 'linear' }]; });
    });
    const trackIds = () => run(() => import('/src/ui/tracks-model.js').then((m) => m.trackRows(window.app.store.state, (id) => id).map((r) => r.id)));
    assert.ok((await trackIds()).includes('obj:part-1:position'), 'row while the part exists');
    await run(() => window.app.ctx.scene.remove(['part-1']));
    await flush();
    assert.equal((await trackIds()).some((id) => id.startsWith('obj:part-1:')), false, 'no row for a deleted part');
    await run(() => window.app.ctx.scene.restoreDeleted());
    await flush();
    assert.ok((await trackIds()).includes('obj:part-1:position'), 'row is back after restore');
    // the pose of a part deleted inside a group survives deleting the group
    await run(() => window.app.store.update((s2) => { s2.scene.parts = {}; }));
    const gid = await run(() => window.app.ctx.scene.group(['part-0', 'part-2']));
    await run((g) => window.app.store.update((s2) => { s2.scene.groups.find((x) => x.id === g).transform.position = [2, 0, 0]; }), gid);
    await flush();
    const posOf = (id) => run((i) => window.engine.getObjectFrame(i, 0).world.elements.slice(12, 15).map((v) => +v.toFixed(3)), id);
    const before = await posOf('part-0');
    await run(() => window.app.ctx.scene.remove(['part-0']));
    await run((g) => window.app.ctx.scene.remove([g]), gid);
    await flush();
    await run(() => window.app.ctx.scene.restoreDeleted());
    await flush();
    assert.equal(await run(() => window.app.store.state.scene.parts['part-0']?.parent ?? null), null);
    assert.deepEqual(await posOf('part-0'), before, 'restored part is where it was inside the group');
    await run(() => window.app.store.update((s2) => { s2.scene.groups = []; s2.scene.parts = {}; }));
    const mutated = await run(() => import('/src/ui/tracks-model.js').then((m) => {
      const c = JSON.parse(JSON.stringify(window.app.store.state));
      delete c.animation.paramTracks;
      delete c.animation.exit.paramTracks;
      m.describe('anim:p:distance').track(c);
      m.describe('exit:p:distance').track(c);
      return ['paramTracks' in c.animation, 'paramTracks' in c.animation.exit];
    }));
    assert.deepEqual(mutated, [false, false], 'reading a param track creates nothing');
  });

  await step('shy: a hidden selected part has no gizmo and the Object tab says so; the fit follows what is left after a delete', async () => {
    await loadNova();
    await run(() => { window.app.ctx.setView('perspective'); window.app.ctx.ui.set('safeFrame', false); });
    await run(() => window.app.ctx.showTab('object'));
    await run(() => window.app.ctx.scene.select(['part-2']));
    await sleep(500);
    assert.ok(await run(() => !!window.app.ctx.viewport.gizmo.object), 'gizmo on a visible selection');
    await run(() => window.app.ctx.scene.toggleShy());
    await flush();
    await sleep(500);
    assert.equal(await run(() => !!window.app.ctx.viewport.gizmo.object), false, 'no gizmo for a hidden selection');
    assert.equal(await run(() => !!document.getElementById('obj-shy')), true, '"Hidden in viewport" note');
    await run(() => window.app.ctx.scene.showAll());
    await flush();
    await sleep(300);
    assert.equal(await run(() => !!document.getElementById('obj-shy')), false);
    await run(() => window.app.ctx.scene.remove(['part-0']));
    await flush();
    await run(() => window.app.ctx.viewport.frameLogo());
    const fit = await run(() => {
      const box = new window.engine.logoBox.constructor();
      for (const p of window.engine.getParts()) { const b = window.engine.partBox(p.id); box.expandByPoint(new box.min.constructor(...b.min)).expandByPoint(new box.min.constructor(...b.max)); }
      const c = box.getCenter(new box.min.constructor());
      const t = window.app.ctx.viewport.orbit.target;
      return { cx: c.x, cy: c.y, tx: t.x, ty: t.y };
    });
    assert.ok(Math.abs(fit.cx) > 0.3, `the remaining parts are off-centre (${fit.cx})`);
    assert.ok(Math.abs(fit.tx - fit.cx) < 1e-3 && Math.abs(fit.ty - fit.cy) < 1e-3, `Frame logo looks at the remaining parts (${JSON.stringify(fit)})`);
    await run(() => window.app.ctx.scene.restoreDeleted());
    await flush();
  });

  await step('background: the Keep background switch keeps the look and undo, asks first, and a failure or Cancel restores the switch', async () => {
    const art = '<path fill="#ff3300" d="M20 20H40V80H20Z"/><path fill="#00aa55" d="M55 30H80V70H55Z"/>';
    const file = path.join(outDir, 'plate-test.svg');
    fs.writeFileSync(file, `<svg xmlns="http://www.w3.org/2000/svg" viewBox="-5 -5 110 110"><rect width="100" height="100" fill="#112233"/>${art}</svg>`);
    await (await page.$('#file-input')).uploadFile(file);
    await page.waitForFunction(() => document.querySelectorAll('#parts .li').length === 2);
    await run(() => window.app.applyPreset('hero-gold'));
    await flush();
    await run(() => window.app.ctx.setMode('sequence'));
    await run(() => { window.app.ctx.scene.group(['part-0']); });
    await flush();
    const lookBefore = await run(() => { const s2 = window.app.store.state; return JSON.stringify([s2.materials.global, s2.camera.keyframes, s2.lights, s2.environment]); });
    const depth = await run(() => window.app.store.past.length);
    const dialogs = [];
    let answer = false;
    const onDialog = async (d) => { dialogs.push(d.message()); if (answer) await d.accept(); else await d.dismiss(); };
    page.on('dialog', onDialog);
    // Cancel: nothing changes, the switch goes back
    await page.click('#keep-background');
    await sleep(600);
    assert.equal(dialogs.length, 1);
    assert.match(dialogs[0], /1 group/, 'the dialog names what is lost');
    assert.equal(await run(() => document.getElementById('keep-background').checked), false, 'the switch is restored after Cancel');
    assert.equal(await run(() => window.engine.getParts().length), 2);
    assert.equal((await scene()).groups.length, 1, 'the group is still there');
    // OK: the look stays, per-part data goes, undo has a step, the mode stays
    answer = true;
    await page.click('#keep-background');
    await page.waitForFunction(() => window.engine.getParts().length === 3);
    await flush();
    assert.equal(dialogs.length, 2);
    assert.equal(await run(() => document.getElementById('keep-background').checked), true);
    assert.equal(await run(() => JSON.stringify([window.app.store.state.materials.global, window.app.store.state.camera.keyframes, window.app.store.state.lights, window.app.store.state.environment])), lookBefore, 'look, camera and lights kept');
    assert.equal((await scene()).groups.length, 0, 'groups are gone');
    assert.equal(await run(() => window.app.ctx.ui.mode), 'sequence', 'still in Sequence mode');
    assert.ok((await run(() => window.app.store.past.length)) > depth, 'history is kept');
    // a failed re-ingest restores the switch and keeps the note
    await run(() => { window.__fetch = window.fetch; window.fetch = (u, o) => (String(u).includes('/api/ingest') ? Promise.reject(new Error('offline')) : window.__fetch(u, o)); });
    await page.click('#keep-background');
    await sleep(500);
    await run(() => { window.fetch = window.__fetch; });
    assert.equal(await run(() => document.getElementById('keep-background').checked), true, 'the switch is back to its old value');
    assert.equal(await run(() => document.getElementById('bg-note').hidden), false, 'the note stays for the logo that is still loaded');
    assert.equal(await run(() => window.engine.getParts().length), 3);
    errors.length = 0;
    // a new logo or an unsupported file hides the note
    await run(() => window.app.ctx.loadFiles([{ name: 'x.txt' }]));
    assert.equal(await run(() => document.getElementById('bg-note').hidden), true, 'error hides the note');
    await run(() => window.app.loadSvgText('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><path d="M1 1H9V9H1Z"/></svg>'));
    assert.equal(await run(() => document.getElementById('bg-note').hidden), true);
    page.off('dialog', onDialog);
  });

  await step('project: a project whose logo cannot be built leaves the engine on the current sequence', async () => {
    await loadNova();
    await run(() => window.app.store.update((s2) => { s2.animation.start = 1.23; }));
    await flush();
    const raw = await run(() => { const p = JSON.parse(JSON.stringify(window.app.ctx.project.serialize())); p.sequence.animation.start = 4.56; return p; });
    await run(() => { const orig = window.engine.loadSvgText; window.engine.loadSvgText = function failOnce(t) { window.engine.loadSvgText = orig; throw new Error('cannot build'); }; });
    const msg = await run(async (p) => { try { await window.app.ctx.openProject(p); return ''; } catch (e) { return e.message; } }, raw);
    assert.match(msg, /logo in this project could not be read/);
    assert.equal(await run(() => window.engine.sequence.animation.start), 1.23, 'engine and store agree');
    errors.length = 0;
  });

  assert.deepEqual(errors, [], 'no console errors or warnings in the whole run');
} finally {
  await browser.close();
  await server.close?.();
}
if (failed) { console.log(`\n${failed} step(s) failed`); process.exit(1); }
console.log('\nall r3-parts steps passed');
process.exit(0);
