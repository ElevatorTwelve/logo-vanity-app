import { Engine } from './engine.js';
import { createDefaultSequence, normalizeSequence } from './schema.js';
import { PRESETS, getPreset } from './presets/index.js';
import { captureFramePNG, exportSequence } from './exporter.js';
import { Store } from './ui/store.js';
import { ui } from './ui/session.js';
import { toast } from './ui/controls.js';
import { clamp } from './ui/dom.js';
import { cloneDoc } from './ui/store.js';
import { pruneOrphans } from './scene-graph.js';
import { writeValue, rowKeys, describe, clockProbe } from './ui/tracks-model.js';
import { presetContext } from './ui/preset-context.js';
import { createRenderService, heroTime } from './ui/render-service.js';
import { createUserPresets } from './ui/user-presets.js';
import { createUserBevels } from './ui/user-bevels.js';
import { createViewport } from './ui/viewport.js';
import { createLayout } from './ui/layout.js';
import { createLeft } from './ui/left.js';
import { createSceneOps } from './ui/scene-ops.js';
import { createInspector } from './ui/inspector.js';
import { createTimeline } from './ui/timeline.js';
import { createTopbar } from './ui/topbar.js';
import { createProject } from './ui/project.js';
import { createBlenderCamera } from './ui/blender-camera.js';
import { installHotkeys } from './ui/hotkeys.js';

const VIEW_KINDS = ['perspective', 'camera', 'top', 'bottom', 'left', 'right', 'front', 'back'];
const canvas = document.getElementById('view');
const stage = document.getElementById('stage');
const engine = new Engine(canvas);
const store = new Store(normalizeSequence(createDefaultSequence()));

/** Shared application context handed to every UI module. */
const ctx = {
  engine, store, ui, svg: '', presetId: '', hdrName: '', sequenceReady: false, freeFramed: false,
  renderService: createRenderService(),
  get seq() { return store.state; },
  edit(fn, key) { store.update(fn, key ? { coalesceKey: key } : {}); },
  eps() { return 0.5 / store.state.meta.fps; },
  snap(t) { const f = store.state.meta.fps; return Math.round(t * f) / f; },
  toast,
};

ctx.scene = createSceneOps(ctx);
ctx.userPresets = createUserPresets(ctx);
ctx.userPresets.ready = ctx.userPresets.load();
ctx.userBevels = createUserBevels();
ctx.userBevels.ready = ctx.userBevels.load();
ctx.blenderCamera = createBlenderCamera(ctx);

// ------------------------------------------------------------ store -> engine
let appliedLogo = JSON.stringify(store.state.logo);
let applyTimer = null;
let applying = Promise.resolve();
let galleryTimer = null;

function apply() {
  applyTimer = null;
  applying = engine.setSequence(store.state).then(() => ctx.viewport.invalidate());
}

store.on('change', () => {
  const { width, height } = store.state.meta;
  const reframed = ctx.renderService.setFrame(width, height);
  if (ctx.renderService.setDeleted(store.state.scene?.deletedParts) || reframed) { clearTimeout(galleryTimer); galleryTimer = setTimeout(() => ctx.left?.refreshGallery(), 400); }
  const logo = JSON.stringify(store.state.logo);
  if (logo !== appliedLogo) {
    appliedLogo = logo;
    clearTimeout(applyTimer);
    applyTimer = setTimeout(apply, 90);
  } else if (!applyTimer) apply();
  ctx.viewport?.invalidate();
});

ctx.flush = async () => {
  if (applyTimer) { clearTimeout(applyTimer); apply(); }
  await applying;
};

// ------------------------------------------------------------ state helpers
ctx.setTime = (t) => ui.set('time', clamp(t, 0, store.state.meta.duration));
clockProbe.fn = (kind, t, id) => engine.clockProgress(kind, t, id);
ctx.setProp = (id, v) => ctx.edit((s) => writeValue(s, id, ctx.snap(ui.time), v, ctx.eps()), `prop:${id}`);
ctx.setInspect = (o) => {
  Object.assign(ui.inspect, o);
  engine.setInspect(o);
  ui.touch('inspect');
  ctx.viewport.invalidate();
};
ctx.setMode = (mode) => {
  if (mode === 'sequence' && !ctx.sequenceReady) { ctx.startScratch({ keepEdits: true }); return; }
  if (mode !== ui.mode) {
    ui.set('gizmo', null);
    // Inspect has no shot camera; entering Sequence returns to the view last used there (the shot camera at first).
    if (mode === 'inspect' && ui.viewKind === 'camera') ctx.setView('perspective', { quiet: true, remember: false });
    if (mode === 'sequence') ctx.setView(ctx.sequenceView, { quiet: true });
  }
  ui.set('mode', mode);
  engine.setMode(mode);
  ctx.viewport.layout();
  ctx.viewport.invalidate();
};
/** The view last used in Sequence mode. */
ctx.sequenceView = 'camera';
const VIEW_ALIAS = { shot: 'camera', free: 'perspective' };
/**
 * Switch the viewport: 'perspective' (free orbit), 'camera' (the shot camera), 'top', 'bottom', 'left', 'right', 'front', 'back'.
 * The older names 'shot' and 'free' still work (camera / perspective).
 */
ctx.setView = (name, { quiet = false, remember = true } = {}) => {
  const kind = VIEW_ALIAS[name] || name;
  if (!VIEW_KINDS.includes(kind)) return;
  if (kind === 'camera' && ui.mode === 'inspect' && !quiet) ctx.setMode('sequence');
  if (kind !== 'camera' && !ctx.freeFramed && ctx.sequenceReady) { ctx.viewport.framePath(); ctx.freeFramed = true; }
  if (ui.mode === 'sequence' && remember) ctx.sequenceView = kind;
  ui.set('viewKind', kind);
  ui.set('view', kind === 'camera' ? 'shot' : 'free');
  engine.view = ui.view;
  ctx.viewport.layout();
  ctx.viewport.invalidate();
};
ctx.enterSequence = async () => {
  if (ui.mode !== 'sequence') ctx.setMode('sequence');
  await ctx.flush();
};
ctx.showTab = (id) => ctx.inspector.show(id);
ctx.refreshPanels = (force) => ctx.inspector.refresh(force);

ctx.deleteSelectedKey = () => {
  const sel = ui.key;
  if (!sel) return;
  const keys = rowKeys(store.state, sel.row);
  if (!keys?.[sel.index] || (sel.row === 'cam' && keys.length < 2)) return;
  ctx.edit((s) => {
    const arr = rowKeys(s, sel.row);
    const [gone] = arr.splice(sel.index, 1);
    if (sel.row !== 'cam' && !arr.length) {
      const d = describe(sel.row);
      d.clear(s);
      d.setBase(s, gone.v);
    }
  });
  ui.set('key', null);
};

// While an export runs the engine is shared with the exporter, so nothing may change the document or the scene.
const LOCK_ON_EXPORT = ['topbar', 'left', 'timeline', 'stage', 'tabs'];
ui.on('exporting', (on) => {
  store.locked = on;
  if (on) ui.set('playing', false);
  for (const id of LOCK_ON_EXPORT) document.getElementById(id).inert = on;
});

ui.on('playing', (playing) => { if (!playing) ctx.setTime(ctx.snap(ui.time)); });

/** Keep the selected timeline key pointing at the same key after undo, redo and structural edits (or drop it). */
store.on('change', () => {
  const sel = ui.key;
  if (!sel) return;
  const i = rowKeys(store.state, sel.row)?.findIndex((k) => k.t === sel.t) ?? -1;
  if (i < 0) ui.set('key', null);
  else if (i !== sel.index) ui.set('key', { ...sel, index: i });
});

// ------------------------------------------------------------ logo
const left = createLeft(ctx);
ctx.left = left;

function fitDistance(fov = 32) {
  return presetContext(engine).fitDistance(fov, 0.6, store.state.meta.width / store.state.meta.height);
}

/** Blob URLs created for HDR files; revoked once neither the current state nor any history entry references them. */
const hdrUrls = new Set();
function pruneHdrUrls() {
  const live = new Set();
  for (const seq of [store.state, ...store.past.map((e) => e.state), ...store.future.map((e) => e.state)]) {
    if (seq.environment?.hdrUrl) live.add(seq.environment.hdrUrl);
  }
  for (const url of hdrUrls) {
    if (live.has(url)) continue;
    ctx.renderService.forgetUrl(url);
    URL.revokeObjectURL(url);
    hdrUrls.delete(url);
  }
}

/** Load a normalized SVG as a fresh project (or into an opened project when `keepSequence`). */
ctx.loadSvg = (svg, { name, keepSequence = false, sequence = null } = {}) => {
  if (ui.exporting) return;
  if (!keepSequence) {
    const seq = normalizeSequence(createDefaultSequence());
    if (name) seq.name = name;
    store.replace(seq, { reset: true });
    ui.savedAngles = [];
    ctx.sequenceReady = false;
    ctx.freeFramed = false;
    ctx.presetId = '';
    ctx.hdrName = '';
    pruneHdrUrls();
  }
  engine.setSequence(keepSequence && sequence ? sequence : store.state);
  appliedLogo = JSON.stringify(store.state.logo);
  engine.loadSvgText(svg);
  ctx.svg = svg;
  ctx.renderService.setLogo(svg);
  ui.parts = new Set();
  ui.touch('parts');
  ui.folded.clear();
  ui.set('gizmo', null);
  ui.set('camKey', 0);
  ui.set('light', null);
  ui.set('key', null);
  ui.set('hasLogo', true);
  left.hideBackgroundNote();
  left.refreshGallery();
  ui.set('mode', 'inspect');
  engine.setMode('inspect');
  ctx.sequenceView = 'camera';
  ctx.setView('perspective', { quiet: true });
  ctx.viewport.frameLogo();
  ctx.setTime(0);
  ctx.viewport.layout();
  ctx.onPresetChange?.();
};

/** What a logo swap would drop: everything that is tied to the part ids of the current logo. */
function partDataLost(seq) {
  const n = (v) => (Array.isArray(v) ? v.length : Object.keys(v || {}).length);
  const lost = [];
  if (n(seq.scene.groups)) lost.push(`${n(seq.scene.groups)} group${n(seq.scene.groups) === 1 ? '' : 's'}`);
  if (n(seq.scene.parts)) lost.push('part transforms and keys');
  if (n(seq.scene.deletedParts)) lost.push(`${n(seq.scene.deletedParts)} deleted part${n(seq.scene.deletedParts) === 1 ? '' : 's'}`);
  if (n(seq.materials.byPart) || n(seq.materials.byGroup)) lost.push('per-object materials');
  if (n(seq.logo.partOffsets)) lost.push('part offsets');
  if (n(seq.logo.overrides?.byPart) || n(seq.logo.overrides?.byGroup)) lost.push('per-object geometry');
  if (n(seq.animation.partOverrides)) lost.push('per-part animation');
  if (seq.camera.follow) lost.push('the camera follow');
  return lost;
}

/** Drop the data of partDataLost; shapes stay (moved to the root). */
function stripPartData(seq) {
  const prims = new Set(seq.scene.primitives.map((p) => p.id));
  const only = (map) => Object.fromEntries(Object.entries(map || {}).filter(([id]) => prims.has(id)));
  seq.scene.groups = [];
  seq.scene.parts = {};
  seq.scene.deletedParts = [];
  seq.scene.shy = seq.scene.shy.filter((id) => prims.has(id));
  for (const p of seq.scene.primitives) p.parent = null;
  seq.materials.byPart = only(seq.materials.byPart);
  seq.materials.byGroup = {};
  seq.logo.partOffsets = {};
  if (seq.logo.overrides) seq.logo.overrides = { byPart: {}, byGroup: {} };
  seq.animation.partOverrides = {};
  seq.camera.follow = null;
}

/** Load a different version of the current logo (background kept or removed): look, camera and shapes stay, per-part data goes. */
function swapLogo(svg) {
  const { mode, sequenceView } = { mode: ui.mode, sequenceView: ctx.sequenceView };
  const time = ui.time;
  const seq = cloneDoc(store.state);
  stripPartData(seq);
  const previousSvg = ctx.svg;
  try {
    ctx.loadSvg(svg, { keepSequence: true, sequence: seq });
  } catch (err) {
    engine.setSequence(store.state);
    if (previousSvg) { try { engine.loadSvgText(previousSvg); } catch { /* keep the failure below */ } }
    throw err;
  }
  pruneOrphans(seq, engine.getParts().map((p) => p.id));
  store.replace(seq, { edited: true });
  ctx.sequenceView = sequenceView;
  if (mode === 'sequence') ctx.setMode('sequence');
  ctx.setTime(time);
}

/**
 * Send logo files to the ingest endpoint. `keepBackground` keeps a solid background plate that ingest would remove.
 * `swap` loads the result into the current project (the "Keep background" switch). Resolves true when the logo was loaded.
 */
ctx.loadFiles = async (files, { keepBackground = false, swap = false } = {}) => {
  if (ui.exporting) return false;
  const fd = new FormData();
  const names = [];
  for (const f of files) {
    const ext = f.name.split('.').pop().toLowerCase();
    if (['png', 'eps', 'svg'].includes(ext)) { fd.append(ext, f); names.push(f.name); }
  }
  if (!names.length) { left.showError('Unsupported file type.', 'Use PNG, EPS or SVG.'); return false; }
  if (swap) {
    const lost = partDataLost(store.state);
    if (lost.length && !window.confirm(`Switching the background loads the logo again with a different set of parts. Your look and camera stay. This will be lost: ${lost.join(', ')}. Continue?`)) return false;
  }
  if (keepBackground) fd.append('keepBackground', '1');
  topbar.setStatus('Converting logo...');
  try {
    const res = await fetch('/api/ingest', { method: 'POST', body: fd, headers: { 'X-Logo-Vanity': '1' } });
    const json = (res.headers.get('content-type') || '').includes('json') ? await res.json().catch(() => null) : null;
    if (!json) throw new Error(res.status === 413 ? 'the files are too large.' : `the server sent an unexpected response (${res.status}).`);
    if (!res.ok || !json.ok) { left.showError(json.error || `Upload failed (${res.status}).`, json.hint, { keepNote: swap }); topbar.setStatus(''); return false; }
    if (swap) swapLogo(json.svg); else ctx.loadSvg(json.svg, { name: names[0].replace(/\.[^.]+$/, '') });
    ctx.lastFiles = files;
    left.showIngest(json, names, { keepBackground });
    topbar.setStatus(`${json.parts} parts`);
    return true;
  } catch (err) {
    left.showError(`Upload failed: ${err.message}`, undefined, { keepNote: swap });
    topbar.setStatus('');
    return false;
  }
};

// ------------------------------------------------------------ presets and scratch
/**
 * Begin a Sequence without a preset. `keepEdits` (switching to Sequence from Inspect) carries over everything the user built
 * so far (objects, materials, lights, environment, ...); the plain call (gallery "Start from scratch") restarts from the defaults.
 */
ctx.startScratch = ({ keepEdits = false } = {}) => {
  if (ui.exporting) return;
  const base = createDefaultSequence();
  const fitKey = { t: 0, position: [0, 0, fitDistance()], target: [0, 0, 0], fov: 32, roll: 0, interp: 'linear', ease: 'linear' };
  let seq;
  if (keepEdits) {
    seq = cloneDoc(store.state);
    if (JSON.stringify(seq.camera.keyframes) === JSON.stringify(normalizeSequence(base).camera.keyframes)) seq.camera.keyframes = [fitKey];
  } else {
    seq = normalizeSequence({
      ...base, name: store.state.name, meta: store.state.meta, logo: store.state.logo,
      camera: { ...base.camera, keyframes: [fitKey] },
    });
    seq.logo.overrides = { byPart: {}, byGroup: {} };
  }
  store.replace(seq, { edited: keepEdits && store.edited });
  ctx.sequenceReady = true;
  ctx.freeFramed = false;
  ctx.presetId = '';
  ctx.onPresetChange?.();
  ui.set('camKey', 0);
  ui.set('gizmo', null);
  ctx.setTime(0);
  ctx.setMode('sequence');
};

/** The per-part data a freshly built preset authored (what "keep my objects" must not mistake for the user's own edits). */
const authoredBy = (seq) => structuredClone({ partOffsets: seq.logo.partOffsets, partOverrides: seq.animation.partOverrides, byGroup: seq.materials.byGroup, byPart: seq.materials.byPart });
/** Rebuild the authored baseline of a preset id for sequences saved before the baseline travelled with them. */
const baselineOf = (presetId) => {
  const p = presetId && getPreset(presetId);
  return p ? authoredBy(normalizeSequence(p.build(presetContext(engine)))) : null;
};

/**
 * Apply a built-in or user preset. `keep` preserves the user's materials / camera / lights / objects; objects (groups, primitives,
 * part transforms and keys, per-object geometry, per-object animation and material overrides) are kept unless `keep.objects` is false.
 * A user preset saved with its objects brings its own and replaces the scene.
 */
ctx.applyPreset = async (id, keep = {}) => {
  try { await ctx.userPresets.ensure(id); } catch { toast('This preset could not be loaded from the preset store.'); return; }
  const preset = getPreset(id);
  if (!preset || !engine.parsed || ui.exporting) return;
  keep = { objects: true, ...keep };
  if (preset.includesObjects) keep.objects = false;
  await ctx.flush();
  const prev = store.state;
  const seq = normalizeSequence(preset.build(presetContext(engine)));
  const dropped = !!(prev.animation.progressTrack?.length || prev.animation.exit?.progressTrack?.length || Object.values(prev.animation.partOverrides).some((o) => o.progressTrack?.length));
  seq.presetBase = authoredBy(seq);
  seq.meta.width = prev.meta.width;
  seq.meta.height = prev.meta.height;
  seq.meta.fps = prev.meta.fps;
  if (keep.materials) seq.materials = structuredClone(prev.materials);
  if (keep.camera) seq.camera = { ...structuredClone({ ...prev.camera, baked: null }), baked: prev.camera.baked };
  seq.camera.exchange = structuredClone(prev.camera.exchange);
  if (keep.lights) seq.lights = structuredClone(prev.lights);
  // Deleted logo parts stay deleted whatever the preset brings.
  const deletedParts = [...(prev.scene.deletedParts || [])];
  if (keep.objects) {
    seq.scene = structuredClone(prev.scene);
    seq.logo.overrides = structuredClone(prev.logo.overrides);
    const mine = (now, base = {}) => Object.fromEntries(Object.entries(now).filter(([k, v]) => JSON.stringify(v) !== JSON.stringify(base[k])));
    const was = prev.presetBase || baselineOf(ctx.presetId) || {};
    Object.assign(seq.logo.partOffsets, structuredClone(mine(prev.logo.partOffsets, was.partOffsets)));
    Object.assign(seq.animation.partOverrides, structuredClone(mine(prev.animation.partOverrides, was.partOverrides)));
    if (!keep.materials) {
      Object.assign(seq.materials.byGroup, structuredClone(mine(prev.materials.byGroup, was.byGroup)));
      Object.assign(seq.materials.byPart, structuredClone(mine(prev.materials.byPart, was.byPart)));
    }
  }
  seq.scene.deletedParts = deletedParts;
  // Hand-timed progress keys belong to the animation that was replaced: left behind they would freeze the new one.
  seq.animation.progressTrack = [];
  seq.animation.exit.progressTrack = [];
  for (const [pid, o] of Object.entries(seq.animation.partOverrides)) {
    delete o.progressTrack;
    if (!Object.keys(o).length) delete seq.animation.partOverrides[pid];
  }
  const baked = ctx.scene.followTarget();
  pruneOrphans(seq, engine.getParts().map((p) => p.id), baked);
  store.replace(seq, { edited: false });
  ctx.sequenceReady = true;
  ctx.freeFramed = false;
  ctx.presetId = id;
  ctx.onPresetChange?.();
  ui.set('camKey', 0);
  ui.set('gizmo', null);
  ui.set('key', null);
  const hold = ctx.snap(heroTime(seq, engine.getParts().length));
  ctx.setTime(hold);
  ctx.setMode('sequence');
  if (!keep.camera && prev.camera.baked) toast('The imported camera was removed: the new look has its own camera. Undo brings it back.', 6000);
  else if (dropped) toast('Progress keys were removed. The new look has its own animation.', 5000);
  else if (hold > 0) toast('Playhead moved to the hold frame. Press Play to see the animation.', 5000);
  await ctx.flush();
};

// ------------------------------------------------------------ environment / project
ctx.loadHDRFile = async (file) => {
  if (ui.exporting) return;
  const format = file.name.toLowerCase().endsWith('.exr') ? 'exr' : 'hdr';
  const url = URL.createObjectURL(file);
  hdrUrls.add(url);
  ctx.hdrName = file.name;
  ctx.edit((s) => { Object.assign(s.environment, { kind: 'hdr', hdrUrl: url, hdrFormat: format }); });
  await ctx.flush();
  pruneHdrUrls();
};

/** Open a project file's contents. Everything is validated first; on any failure the current project is left as it was. */
ctx.openProject = async (raw) => {
  if (ui.exporting) throw new Error('Wait for the export to finish.');
  const data = ctx.project.prepare(raw);
  const previousSvg = ctx.svg;
  try {
    ctx.loadSvg(data.svg, { keepSequence: true, sequence: data.sequence });
  } catch {
    engine.setSequence(store.state);
    if (previousSvg) { try { engine.loadSvgText(previousSvg); } catch { /* keep the failure below */ } }
    throw new Error('The logo in this project could not be read.');
  }
  ctx.hdrName = data.hdr?.name || '';
  pruneOrphans(data.sequence, engine.getParts().map((p) => p.id));
  store.replace(data.sequence, { reset: true });
  pruneHdrUrls();
  ui.savedAngles = data.savedAngles;
  ui.touch('savedAngles');
  ctx.sequenceReady = true;
  ctx.freeFramed = false;
  ctx.presetId = data.presetId;
  ctx.onPresetChange?.();
  ctx.setTime(0);
  ctx.setMode('sequence');
  if (data.hdr) toast(`This project used the HDR "${data.hdr.name}". Choose it again in Environment to relink.`, 8000);
  if (data.imagesOmitted) toast('The browser autosave does not keep uploaded images. Upload the background and gobo images again, or open your saved project file.', 8000);
  if (data.sceneDropped) toast(`${data.sceneDropped} scene object${data.sceneDropped === 1 ? ' was' : 's were'} skipped because of duplicate or invalid ids.`, 8000);
  await ctx.flush();
};

// ------------------------------------------------------------ build UI
ctx.viewport = createViewport(ctx);
ctx.layout = createLayout();
ctx.inspector = createInspector(ctx);
ctx.timeline = createTimeline(ctx);
const topbar = createTopbar(ctx);
ctx.project = createProject(ctx);
installHotkeys(ctx);
store.busy = () => ctx.viewport.busy();

ui.on('view', (v) => { engine.view = v; });

// drag and drop of logo / project files anywhere on the viewport
const hasFiles = (e) => [...(e.dataTransfer?.types || [])].includes('Files');
stage.addEventListener('dragover', (e) => { if (!hasFiles(e)) return; e.preventDefault(); stage.classList.add('drag'); });
stage.addEventListener('dragleave', () => stage.classList.remove('drag'));
stage.addEventListener('drop', (e) => {
  e.preventDefault();
  stage.classList.remove('drag');
  if (ui.exporting || !hasFiles(e)) return;
  const files = [...e.dataTransfer.files];
  if (files.length === 1 && files[0].name.endsWith('.json')) ctx.project.load(files[0]).catch((err) => toast(err.message));
  else ctx.loadFiles(files);
});

// a file dropped outside the viewport (or while it is locked) must not navigate the page away
for (const type of ['dragover', 'drop']) window.addEventListener(type, (e) => e.preventDefault());

fetch('/api/ingest/capabilities', { headers: { 'X-Logo-Vanity': '1' } }).then((r) => r.json()).then(left.showCapabilities).catch(() => left.showCapabilities({ eps: false }));
const saved = ctx.project.readAutosave();
left.showRestore(saved ? () => ctx.openProject(saved).catch((err) => toast(err.message)) : null);

// ------------------------------------------------------------ scripted API (tests and tooling)
window.engine = engine;
window.app = {
  engine,
  store,
  loadSvgText: (text) => ctx.loadSvg(text),
  loadFiles: ctx.loadFiles,
  applyPreset: (id, keep) => ctx.applyPreset(id, keep),
  setMode: (mode) => ctx.setMode(mode),
  setInspect: (o) => ctx.setInspect(o),
  setSequence: async (seq) => {
    store.replace(normalizeSequence(seq), { edited: true });
    ctx.sequenceReady = true;
    ctx.setMode('sequence');
    await ctx.flush();
  },
  renderAt: (time) => { engine.renderAt(time); },
  exportSequence: async (opts = {}) => {
    await ctx.enterSequence();
    return exportSequence(engine, opts);
  },
  captureFramePNG: (time, opts) => captureFramePNG(engine, time, opts),
  presets: PRESETS.map((p) => p.id),
  flush: () => ctx.flush(),
  cameraAt: (t) => engine.shotPose(t),
  setView: (name) => ctx.setView(name),
  ctx,
};
