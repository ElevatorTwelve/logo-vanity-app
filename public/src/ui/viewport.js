import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { TransformControls } from 'three/addons/controls/TransformControls.js';
import { evaluateCameraPath, applyPose } from '../camera-path.js';
import { bezierControls } from '../tracks.js';
import { ui } from './session.js';
import { h } from './dom.js';
import { writeValue, valueAt } from './tracks-model.js';
import { writeTarget } from './camera-target.js';
import { createAreaGizmo } from './area-light-gizmo.js';
import { ancestorsOf, expandSelection, shyState } from '../scene-graph.js';

const ACCENT = 0x5aa3e0;
const WHITE = 0xd7dadf;
const LIGHT_COLOR = 0xe0b25a;
const PICK_PX = 4;
const PICK_SLACK_PX = 4;
const ORTHO_DIST = 500;

/** Axis views: `dir` is the camera's offset from its target, `up` its screen-up axis, `size` the world axes shown horizontally / vertically. */
export const AXIS_VIEWS = {
  top: { label: 'Top', dir: [0, 1, 0], up: [0, 0, -1], size: [0, 2], plane: 'xz' },
  bottom: { label: 'Bottom', dir: [0, -1, 0], up: [0, 0, 1], size: [0, 2], plane: 'xz' },
  front: { label: 'Front', dir: [0, 0, 1], up: [0, 1, 0], size: [0, 1], plane: 'xy' },
  back: { label: 'Back', dir: [0, 0, -1], up: [0, 1, 0], size: [0, 1], plane: 'xy' },
  right: { label: 'Right', dir: [1, 0, 0], up: [0, 1, 0], size: [2, 1], plane: 'yz' },
  left: { label: 'Left', dir: [-1, 0, 0], up: [0, 1, 0], size: [2, 1], plane: 'yz' },
};
/** Label of the reset-view shortcut. */
const RESET_KEY = /Mac|iPhone|iPad/.test(globalThis.navigator?.platform || '') ? '\u23180' : 'Ctrl+0';
export const VIEW_LIST = [
  { id: 'perspective', label: 'Perspective', key: '1', title: 'Free orbit camera' },
  { id: 'camera', label: 'Camera', key: '2', title: 'The shot camera: what the export renders' },
  { id: 'top', label: 'Top', key: '3' }, { id: 'bottom', label: 'Bottom', key: '4' },
  { id: 'left', label: 'Left', key: '5' }, { id: 'right', label: 'Right', key: '6' },
  { id: 'front', label: 'Front', key: '7' }, { id: 'back', label: 'Back', key: '8' },
];

const lineMat = (color, opacity = 1) => new THREE.LineBasicMaterial({ color, transparent: opacity < 1, opacity, depthTest: false });
/** Unit-radius sphere; `scaleMarkers` sizes it to a constant number of screen pixels. */
const sphere = (color, opacity = 1) => {
  const m = new THREE.Mesh(new THREE.SphereGeometry(1, 14, 10), new THREE.MeshBasicMaterial({ color, depthTest: false, transparent: opacity < 1, opacity }));
  m.renderOrder = 10;
  m.frustumCulled = false;
  return m;
};
const lineBetween = (a, b, color, opacity = 0.7) => {
  const l = new THREE.Line(new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(...a), new THREE.Vector3(...b)]), lineMat(color, opacity));
  l.renderOrder = 9;
  l.frustumCulled = false;
  return l;
};

/** The camera target null: a small 3D cross (X red, Y green, Z blue) with a ring, unit size, scaled to a constant pixel size. */
function nullMark(selected) {
  const g = new THREE.Group();
  const axes = [[0xe0716a, [1, 0, 0]], [0x7fb685, [0, 1, 0]], [0x6b9bd9, [0, 0, 1]]];
  for (const [color, d] of axes) {
    const l = lineBetween(d.map((x) => -x), d, selected ? 0xffffff : color, 1);
    l.renderOrder = 11;
    g.add(l);
  }
  const ring = new THREE.LineLoop(new THREE.BufferGeometry().setFromPoints(Array.from({ length: 28 }, (_, i) => new THREE.Vector3(Math.cos((i / 28) * Math.PI * 2) * 0.62, Math.sin((i / 28) * Math.PI * 2) * 0.62, 0))), lineMat(selected ? ACCENT : 0xf0f0f0, 1));
  ring.renderOrder = 11;
  ring.frustumCulled = false;
  g.add(ring);
  return g;
}

/**
 * The 3D viewport: canvas sizing, orbit / fly navigation, safe-frame, picking, camera-path and light gizmos
 * (draggable through a single TransformControls), and the render loop.
 */
export function createViewport(ctx) {
  const { engine, store } = ctx;
  const stage = document.getElementById('stage');
  const canvas = document.getElementById('view');
  const safe = document.getElementById('safe');
  const orbit = new OrbitControls(engine.freeCamera, canvas);
  orbit.enableDamping = false;
  orbit.zoomToCursor = false;
  // Alt + left-drag and right-drag orbit, middle-drag (or Alt + Shift + left-drag) pans, the wheel zooms; plain left-drag is the marquee.
  orbit.mouseButtons = { LEFT: THREE.MOUSE.ROTATE, MIDDLE: THREE.MOUSE.PAN, RIGHT: THREE.MOUSE.ROTATE };
  const ortho = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.1, ORTHO_DIST * 3);
  /** Per axis view: the point at the centre of the view and the half-height of the view in world units. */
  const orthoState = new Map();
  const tc = new TransformControls(engine.freeCamera, canvas);
  tc.setSize(0.75);
  const dyn = new THREE.Group();
  const proxy = new THREE.Object3D();
  engine.overlay.add(dyn, proxy, tc.getHelper());
  const helperCam = new THREE.PerspectiveCamera(30, 16 / 9, 0.4, 2.6);
  const raycaster = new THREE.Raycaster();
  raycaster.params.Line = { threshold: 0.2 };
  const pathCache = { sig: '', line: null };
  let dirty = true;
  let sized = '';
  let freeRoll = 0;
  let last = performance.now();
  const keys = new Set();

  const sequenceMode = () => ui.mode === 'sequence';
  const freeActive = () => !sequenceMode() || ui.viewKind !== 'camera';
  const axisView = () => (freeActive() ? AXIS_VIEWS[ui.viewKind] || null : null);
  const activeCamera = () => (axisView() ? ortho : freeActive() ? engine.freeCamera : engine.seqCamera);
  /** Camera path, frustum and light markers show in the free view of a Sequence and in Inspect with the full look. */
  const rigShown = () => freeActive() && (sequenceMode() || ui.inspect.look === 'full');
  const primaryObject = () => {
    const id = !ui.gizmo && ui.hasLogo && ui.parts.size ? [...ui.parts].at(-1) : null;
    return id && !shyState(store.state, id) ? id : null;
  };
  const TOOL_MODE = { move: 'translate', rotate: 'rotate', scale: 'scale' };
  const area = createAreaGizmo({ ctx, store, ui, dyn, canvas, activeCamera, overlayVisible: () => engine.overlay.visible });
  let dragKey = null;
  /** The pointer gesture in progress: {kind:'nav'|'gizmo'|'select'|'none', x, y, button, marquee, mode}. */
  let gesture = null;
  let dragSeq = 0;
  let dragStart = null;

  // ------------------------------------------------------------ toolbar
  const toolBtn = (id, label, title, onClick) => h('button', { type: 'button', class: 'vp-btn', id, title, onClick }, label);
  const lookBtns = [['clay', 'Clay', 'Neutral grey clay under the inspect light'], ['full', 'Full look', 'Show the lights, materials and environment of the sequence while orbiting']]
    .map(([value, label, title]) => h('button', { type: 'button', class: 'vp-btn', id: `look-${value}`, 'data-look': value, title, onClick: () => ctx.setInspect({ look: value }) }, label));
  const toolbar = h('div', { class: 'vp-tools', id: 'vp-tools' },
    toolBtn('tool-move', 'Move', 'Move (W)', () => ctx.scene.setTool('move')),
    toolBtn('tool-rotate', 'Rotate', 'Rotate (E)', () => ctx.scene.setTool('rotate')),
    toolBtn('tool-scale', 'Scale', 'Scale (R)', () => ctx.scene.setTool('scale')),
    h('span', { class: 'vp-sep' }),
    toolBtn('tool-key', 'Key', 'Keyframe the selected objects at the playhead (I)', () => ctx.scene.key()),
    h('span', { class: 'vp-sep' }),
    toolBtn('toggle-grid', 'Grid', 'Ground grid reference (never rendered)', () => ui.set('grid', !ui.grid)),
    h('span', { class: 'vp-sep look-only' }),
    h('span', { class: 'vp-look look-only', id: 'look-toggle' }, lookBtns));
  stage.append(toolbar);

  const viewBtn = h('button', { type: 'button', class: 'vp-btn vp-viewbtn', id: 'vp-view-btn', 'aria-haspopup': 'menu', 'aria-expanded': 'false', title: 'Viewport: perspective, shot camera and axis views (1-8)' });
  const viewMenu = h('div', { class: 'vp-menu', id: 'vp-view-menu', role: 'menu', hidden: true },
    VIEW_LIST.map((v) => h('button', { type: 'button', role: 'menuitemradio', class: 'vp-item', 'data-view': v.id, title: v.title || `${v.label} view (${v.key})`, onClick: () => { closeViewMenu(); ctx.setView(v.id); canvas.focus(); } },
      h('span', { class: 'grow' }, v.label), h('kbd', null, v.key))),
    h('span', { class: 'vp-sep-h' }),
    h('button', { type: 'button', role: 'menuitem', class: 'vp-action', id: 'vp-reset-view', title: 'Frame the whole scene again in this view', onClick: () => { closeViewMenu(); resetView(); canvas.focus(); } },
      h('span', { class: 'grow' }, 'Reset view'), h('kbd', null, RESET_KEY)));
  const viewBox = h('div', { class: 'vp-view', id: 'vp-view' }, viewBtn, viewMenu);
  function closeViewMenu() { viewMenu.hidden = true; viewBtn.setAttribute('aria-expanded', 'false'); }
  viewBtn.addEventListener('click', () => {
    viewMenu.hidden = !viewMenu.hidden;
    viewBtn.setAttribute('aria-expanded', String(!viewMenu.hidden));
    if (!viewMenu.hidden) viewMenu.querySelector(`[data-view="${ui.viewKind}"]`)?.focus();
  });
  viewMenu.addEventListener('keydown', (e) => {
    const items = [...viewMenu.querySelectorAll('.vp-item, .vp-action')];
    const i = items.indexOf(document.activeElement);
    if (e.key === 'Escape') { e.stopPropagation(); closeViewMenu(); viewBtn.focus(); } else if (e.key === 'ArrowDown') { e.preventDefault(); items[(i + 1) % items.length].focus(); } else if (e.key === 'ArrowUp') { e.preventDefault(); items[(i + items.length - 1) % items.length].focus(); }
  });
  document.addEventListener('pointerdown', (e) => { if (!viewMenu.hidden && !viewBox.contains(e.target)) closeViewMenu(); });
  const mouseHint = h('div', { class: 'vp-mouse', id: 'vp-mouse' });
  stage.append(viewBox, mouseHint);

  const MOUSE_HINTS = {
    persp: 'Drag: marquee select · Alt+drag or right-drag: orbit · middle-drag or Alt+Shift+drag: pan · wheel: zoom · Cmd+0: reset view · Shift adds, Cmd removes',
    axis: 'Drag: marquee select · right-drag, middle-drag or Alt+drag: pan · wheel: zoom · Shift adds, Cmd removes',
    camera: 'Shot camera (export view). Drag: marquee select · Shift adds, Cmd or Alt removes',
  };
  function syncViewMenu() {
    const v = VIEW_LIST.find((x) => x.id === ui.viewKind) || VIEW_LIST[0];
    viewBtn.textContent = `${v.label} \u25BE`;
    for (const b of viewMenu.querySelectorAll('.vp-item[data-view]')) b.setAttribute('aria-checked', String(b.dataset.view === v.id));
    mouseHint.textContent = axisView() ? MOUSE_HINTS.axis : freeActive() ? MOUSE_HINTS.persp : MOUSE_HINTS.camera;
    mouseHint.hidden = !ui.hasLogo;
    viewBox.hidden = !ui.hasLogo;
  }
  function syncToolbar() {
    for (const k of ['move', 'rotate', 'scale']) document.getElementById(`tool-${k}`).classList.toggle('on', ui.tool === k);
    document.getElementById('toggle-grid').classList.toggle('on', ui.grid);
    for (const b of lookBtns) b.classList.toggle('on', b.dataset.look === ui.inspect.look);
    toolbar.classList.toggle('inspecting', !sequenceMode());
    toolbar.hidden = !ui.hasLogo;
  }

  // ------------------------------------------------------------ layout
  function layout() {
    const w = stage.clientWidth, h = stage.clientHeight;
    const { width, height } = store.state.meta;
    const a = width / height;
    let cw = w, ch = h;
    if (!freeActive()) {
      cw = Math.min(w - 24, (h - 24) * a);
      ch = cw / a;
    }
    canvas.style.width = `${Math.max(2, cw)}px`;
    canvas.style.height = `${Math.max(2, ch)}px`;
    const sizeKey = `${Math.round(cw)}x${Math.round(ch)}@${a.toFixed(4)}`;
    if (sizeKey !== sized) { sized = sizeKey; engine.setSize(Math.max(2, cw), Math.max(2, ch)); }
    const sw = freeActive() ? Math.min(w * 0.9, h * 0.9 * a) : cw;
    Object.assign(safe.style, { width: `${sw}px`, height: `${sw / a}px`, display: (ui.safeFrame || !freeActive()) && ui.hasLogo ? 'block' : 'none' });
    safe.dataset.label = `${width} x ${height}`;
    stage.classList.toggle('empty', !ui.hasLogo);
    applyView();
    syncToolbar();
    syncViewMenu();
    invalidate();
  }
  new ResizeObserver(layout).observe(stage);

  /** Orbit is live only for the perspective view and only while the pointer gesture in progress is a navigation one. */
  function syncOrbit() {
    orbit.enabled = freeActive() && !axisView() && !tc.dragging && (!gesture || gesture.kind === 'nav');
  }

  /** Point the engine and the gizmo at the camera of the current view. */
  function applyView() {
    const axis = axisView();
    if (axis) poseOrtho(ui.viewKind);
    engine.viewCamera = axis ? ortho : null;
    engine.gridPlane = axis ? axis.plane : 'xz';
    tc.camera = activeCamera();
    engine.showGrid = ui.grid && freeActive();
    syncOrbit();
  }

  /** Bounds of the logo and the scene objects in world space (a default box before a logo exists). */
  function sceneBox() {
    const box = new THREE.Box3();
    for (const p of engine.getParts()) {
      const b = engine.partBox(p.id);
      if (b) box.expandByPoint(new THREE.Vector3(...b.min)).expandByPoint(new THREE.Vector3(...b.max));
    }
    if (box.isEmpty()) box.copy(engine.logoBox);
    return box;
  }

  /** Centre and size an axis view on the whole scene. */
  function fitOrtho(view) {
    const box = sceneBox();
    const size = box.getSize(new THREE.Vector3()).toArray();
    const [hx, hy] = AXIS_VIEWS[view].size;
    const aspect = Math.max(0.2, canvas.clientWidth / Math.max(1, canvas.clientHeight));
    const extent = Math.max(50, box.getBoundingSphere(new THREE.Sphere()).radius * 3 + 20);
    orthoState.set(view, { target: box.getCenter(new THREE.Vector3()), h: Math.max(0.5, size[hy] / 2, size[hx] / 2 / aspect) * 1.25, extent });
  }
  engine.on('logo', () => orthoState.clear());

  /** Place the orthographic camera for an axis view from its remembered centre and zoom. */
  function poseOrtho(view) {
    if (!orthoState.has(view)) fitOrtho(view);
    const { target, h: half, extent } = orthoState.get(view);
    const dist = Math.max(ORTHO_DIST, extent * 1.5);
    const def = AXIS_VIEWS[view];
    const aspect = Math.max(0.05, canvas.clientWidth / Math.max(1, canvas.clientHeight));
    ortho.up.fromArray(def.up);
    ortho.position.copy(target).addScaledVector(new THREE.Vector3(...def.dir), dist);
    ortho.lookAt(target);
    Object.assign(ortho, { left: -half * aspect, right: half * aspect, top: half, bottom: -half, near: Math.max(0.1, dist - extent), far: dist + extent });
    ortho.updateProjectionMatrix();
    ortho.updateMatrixWorld(true);
  }

  /** Pan the orthographic view by a pointer movement in pixels. */
  function panOrtho(dx, dy) {
    const st = orthoState.get(ui.viewKind);
    const wpp = (2 * st.h) / Math.max(1, canvas.clientHeight);
    const e = ortho.matrixWorld.elements;
    st.target.addScaledVector(new THREE.Vector3(e[0], e[1], e[2]), -dx * wpp).addScaledVector(new THREE.Vector3(e[4], e[5], e[6]), dy * wpp);
    applyView();
    invalidate();
  }

  /** Zoom the orthographic view about the pointer so the point under it stays put. */
  function zoomOrtho(e) {
    const st = orthoState.get(ui.viewKind);
    const r = canvas.getBoundingClientRect();
    const nx = ((e.clientX - r.left) / r.width) * 2 - 1, ny = -(((e.clientY - r.top) / r.height) * 2 - 1);
    const next = Math.min(2000, Math.max(0.05, st.h * Math.exp(e.deltaY * 0.0015)));
    const m = ortho.matrixWorld.elements;
    const aspect = r.width / r.height;
    st.target.addScaledVector(new THREE.Vector3(m[0], m[1], m[2]), nx * aspect * (st.h - next)).addScaledVector(new THREE.Vector3(m[4], m[5], m[6]), ny * (st.h - next));
    st.h = next;
    applyView();
    invalidate();
  }
  canvas.addEventListener('wheel', (e) => {
    if (!axisView()) return;
    e.preventDefault();
    zoomOrtho(e);
  }, { passive: false });

  /** Frame the whole scene in the current view (the orbit view re-frames the logo). */
  function frameView() {
    if (axisView()) { fitOrtho(ui.viewKind); applyView(); invalidate(); } else frameLogo();
  }

  function applyBackground() {
    const bg = ui.background;
    stage.dataset.bg = bg;
    stage.style.setProperty('--custom-bg', ui.customBackground);
    engine.showEnvBackground = ui.envBackground;
    invalidate();
  }

  function invalidate() { dirty = true; }

  // ------------------------------------------------------------ free camera
  const getFreePose = () => ({
    position: engine.freeCamera.position.toArray(), target: orbit.target.toArray(), fov: engine.freeCamera.fov, roll: freeRoll,
  });
  function setFreePose(p) {
    freeRoll = p.roll || 0;
    engine.freeCamera.position.fromArray(p.position);
    engine.freeCamera.fov = p.fov;
    engine.freeCamera.updateProjectionMatrix();
    orbit.target.fromArray(p.target);
    orbit.update();
    invalidate();
  }
  function matchShot() {
    setFreePose(engine.shotPose(ui.time));
  }
  /** Pull the free camera back so the logo and the whole camera path are in view (lights may fall outside). */
  function framePath() {
    const box = new THREE.Box3();
    const parts = engine.getParts();
    if (parts.length) for (const p of parts) box.expandByPoint(new THREE.Vector3(...p.bbox.min)).expandByPoint(new THREE.Vector3(...p.bbox.max));
    else box.set(new THREE.Vector3(-5, -3, -1), new THREE.Vector3(5, 3, 1));
    for (const k of store.state.camera.keyframes) box.expandByPoint(new THREE.Vector3(...k.position));
    const sph = box.getBoundingSphere(new THREE.Sphere());
    const dist = (sph.radius / Math.sin((engine.freeCamera.fov * Math.PI) / 360)) * 1.05;
    setFreePose({
      position: sph.center.clone().add(new THREE.Vector3(0.55, 0.4, 1).normalize().multiplyScalar(dist)).toArray(),
      target: sph.center.toArray(), fov: engine.freeCamera.fov, roll: 0,
    });
  }
  function frameLogo() {
    freeRoll = 0;
    engine.fitFreeCamera();
    // fitFreeCamera looks at the origin; move the view onto the middle of what is left (a deleted part may have been off-centre)
    const centre = engine.getParts().length ? sceneBox().getCenter(new THREE.Vector3()) : new THREE.Vector3();
    engine.freeCamera.position.add(centre);
    orbit.target.copy(centre);
    orbit.update();
    invalidate();
  }
  // ------------------------------------------------------------ orbit around the selection
  const _selBox = new THREE.Box3(), _selOne = new THREE.Box3(), _pv = new THREE.Vector3(), _pf = new THREE.Vector3();
  /** While an orbit gesture runs around a selection: `centre` (world), `local` (its offset from the view axis, camera space), `dist` (pivot distance to restore). */
  let pivot = null;

  /** Centre of the world bounding box of the selected objects as drawn now (animation and transforms included), or null. */
  function selectionCentre() {
    if (!ui.hasLogo || !ui.parts.size) return null;
    const ids = expandSelection(store.state, [...ui.parts], engine.getParts().map((p) => p.id));
    _selBox.makeEmpty();
    // every drawn mesh, hidden-in-viewport (shy) ones included: pickables() leaves those out
    const meshes = [...engine.nodes.map((n) => ({ id: n.info.id, mesh: n.whole })), ...engine.prims.map((p) => ({ id: p.id, mesh: p.mesh }))];
    for (const item of meshes) {
      if (!ids.has(item.id)) continue;
      item.mesh.updateWorldMatrix(true, false);
      _selBox.union(_selOne.setFromObject(item.mesh));
    }
    return _selBox.isEmpty() ? null : _selBox.getCenter(new THREE.Vector3());
  }

  /**
   * An orbit (Alt+drag or right-drag) turns about the selection. The camera keeps its place and its direction: the pivot moves onto the view
   * axis at the depth of the selection, and every change shifts camera and pivot together so the selection stays where it is on screen.
   */
  orbit.addEventListener('start', () => {
    pivot = null;
    const g = gesture;
    if (!g || g.kind !== 'nav' || axisView() || g.pans || !(g.button === 2 || g.button === 0)) return;
    const centre = selectionCentre();
    if (!centre) return;
    const cam = engine.freeCamera;
    cam.updateMatrixWorld(true);
    cam.getWorldDirection(_pf);
    const depth = _pv.copy(centre).sub(cam.position).dot(_pf);
    if (depth < 0.05) return;
    const onAxis = cam.position.clone().addScaledVector(_pf, depth);
    pivot = { centre, local: centre.clone().sub(onAxis).applyQuaternion(cam.quaternion.clone().invert()), dist: cam.position.distanceTo(orbit.target) };
    orbit.target.copy(onAxis);
  });
  orbit.addEventListener('change', () => {
    invalidate();
    if (!pivot) return;
    const cam = engine.freeCamera;
    const shift = _pv.copy(pivot.local).applyQuaternion(cam.quaternion).negate().add(pivot.centre).sub(orbit.target);
    if (shift.lengthSq() < 1e-14) return;
    cam.position.add(shift);
    orbit.target.add(shift);
  });
  orbit.addEventListener('end', () => {
    if (!pivot) return;
    const cam = engine.freeCamera;
    orbit.target.copy(cam.position).addScaledVector(cam.getWorldDirection(_pf), pivot.dist);
    pivot = null;
    invalidate();
  });

  /** Back to the default framing of the current view: the perspective view re-frames the scene, an axis view re-fits; the Camera view is untouched. */
  function resetView() {
    if (!freeActive()) return;
    frameView();
  }

  function flyStep(dt) {
    if (!ui.fly || !freeActive() || axisView()) return;
    const cam = engine.freeCamera;
    const speed = cam.position.distanceTo(orbit.target) * 1.1 * dt * (keys.has('shift') ? 4 : 1);
    const move = new THREE.Vector3();
    const fwd = new THREE.Vector3(); cam.getWorldDirection(fwd);
    const right = new THREE.Vector3().crossVectors(fwd, cam.up).normalize();
    if (keys.has('w')) move.add(fwd);
    if (keys.has('s')) move.sub(fwd);
    if (keys.has('d')) move.add(right);
    if (keys.has('a')) move.sub(right);
    if (keys.has('e')) move.add(cam.up);
    if (keys.has('q')) move.sub(cam.up);
    if (!move.lengthSq()) return;
    move.normalize().multiplyScalar(speed);
    cam.position.add(move);
    orbit.target.add(move);
    orbit.update();
    invalidate();
  }
  window.addEventListener('keydown', (e) => {
    if (e.target.closest?.('input,select,textarea') || e.metaKey || e.ctrlKey) return;
    const k = e.key.toLowerCase();
    if (['w', 'a', 's', 'd', 'q', 'e'].includes(k) && ui.fly) { keys.add(k); e.preventDefault(); }
    if (e.key === 'Shift') keys.add('shift');
  });
  window.addEventListener('keyup', (e) => { keys.delete(e.key.toLowerCase()); if (e.key === 'Shift') keys.delete('shift'); });
  window.addEventListener('blur', () => keys.clear());

  // ------------------------------------------------------------ gizmos
  function gizmoPosition(g) {
    const seq = store.state;
    if (g.kind === 'camKey') return seq.camera.keyframes[g.index]?.position;
    if (g.kind === 'camTarget') return engine.shotPose(ui.time).target;
    if (g.kind === 'tanOut' || g.kind === 'tanIn') return handlePositions(seq.camera.keyframes, g.index)[g.kind];
    if (g.kind === 'lightPos') return seq.lights.some((l) => l.id === g.id) ? valueAt(seq, `light:${g.id}:position`, ui.time) : null;
    if (g.kind === 'lightTarget') return seq.lights.some((l) => l.id === g.id) ? valueAt(seq, `light:${g.id}:target`, ui.time) : null;
    return null;
  }

  /** World positions of the bezier handles around key i (null where not applicable). */
  function handlePositions(kf, i) {
    const out = { tanOut: null, tanIn: null };
    const vals = kf.map((k) => k.position), times = kf.map((k) => k.t);
    if (kf[i].interp === 'bezier' && i < kf.length - 1) out.tanOut = bezierControls(vals, times, i, kf[i].tangentOut, kf[i + 1].tangentIn)[1];
    if (i > 0 && kf[i - 1].interp === 'bezier') out.tanIn = bezierControls(vals, times, i - 1, kf[i - 1].tangentOut, kf[i].tangentIn)[2];
    return out;
  }

  /** An area light is selected and the rotate or scale tool is on: the gizmo turns or resizes the light instead of moving it. */
  const areaTool = () => ui.gizmo?.kind === 'lightPos' && ui.tool !== 'move' && area.isArea(ui.gizmo.id);

  function writeGizmo(g, p) {
    const eps = ctx.eps(), t = ctx.snap(ui.time);
    ctx.edit((s) => {
      const kf = s.camera.keyframes;
      if (g.kind === 'camKey') kf[g.index].position = p;
      else if (g.kind === 'camTarget') writeTargetGizmo(s, p, t, eps);
      else if (g.kind === 'tanOut') kf[g.index].tangentOut = p.map((x, c) => x - kf[g.index].position[c]);
      else if (g.kind === 'tanIn') kf[g.index].tangentIn = p.map((x, c) => x - kf[g.index].position[c]);
      else if (g.kind === 'lightPos') writeValue(s, `light:${g.id}:position`, t, p, eps);
      else if (g.kind === 'lightTarget') writeValue(s, `light:${g.id}:target`, t, p, eps);
    }, dragKey || `gizmo:${g.kind}:${g.index ?? g.id}`);
  }

  /** Dragging the target null: moves the follow offset when it follows an object, else edits (or keys) the target at the playhead. */
  function writeTargetGizmo(s, p, t, eps) {
    const follow = s.camera.follow;
    if (follow?.id) {
      const at = engine.getObjectFrame(follow.id, ui.time).world.elements;
      follow.offset = [p[0] - at[12], p[1] - at[13], p[2] - at[14]].map((x) => +x.toFixed(4));
    } else writeTarget(s, t, p.map((x) => +x.toFixed(4)), eps);
  }

  const round = (v) => v.map((x) => +x.toFixed(4));
  const _v = new THREE.Vector3(), _q = new THREE.Quaternion(), _s = new THREE.Vector3(), _e = new THREE.Euler();

  /** Selected objects that the gizmo moves: an object inside another selected object follows its ancestor and is left out. */
  function gizmoTargets() {
    const sel = [...ui.parts];
    return sel.filter((id) => !ancestorsOf(store.state, id).some((a) => ui.parts.has(a)));
  }

  /** Snapshot of the selected objects' frames when a drag starts; the drag is applied relative to it. */
  function captureObjectDrag() {
    const ids = gizmoTargets();
    const primary = ids.at(-1);
    const frames = new Map(ids.map((id) => [id, engine.getObjectFrame(id, ui.time)]));
    const pivot = new THREE.Vector3();
    for (const f of frames.values()) pivot.add(_v.setFromMatrixPosition(f.world));
    pivot.divideScalar(Math.max(1, frames.size));
    return { ids, primary, frames, pos: proxy.position.clone(), pivot, multi: ids.length > 1 };
  }

  /** Apply the gizmo's current pose to the objects (writes keys for animated properties, base values otherwise). */
  function writeObjectDrag() {
    const d = dragStart;
    if (!d) return;
    const t = ctx.snap(ui.time), eps = ctx.eps();
    ctx.edit((s) => {
      if (ui.tool === 'move') {
        const delta = proxy.position.clone().sub(d.pos);
        for (const id of d.ids) {
          const f = d.frames.get(id);
          const inv = f.parent.clone().invert();
          const local = delta.clone().applyMatrix4(inv).sub(_v.set(0, 0, 0).applyMatrix4(inv));
          writeValue(s, `obj:${id}:position`, t, round(f.transform.position.map((x, i) => x + local.getComponent(i))), eps);
        }
      } else if (d.multi) {
        writeAbout(s, d, t, eps);
      } else if (ui.tool === 'rotate') {
        writeRotation(s, d, t, eps);
      } else writeValue(s, `obj:${d.primary}:scale`, t, round(proxy.scale.toArray()), eps);
    }, dragKey);
  }
  function writeRotation(s, d, t, eps) {
    d.frames.get(d.primary).parent.decompose(_v, _q, _s);
    _e.setFromQuaternion(_q.invert().multiply(proxy.quaternion), 'XYZ');
    writeValue(s, `obj:${d.primary}:rotation`, t, round([_e.x * 180 / Math.PI, _e.y * 180 / Math.PI, _e.z * 180 / Math.PI]), eps);
  }

  /** Rotate or scale several objects together about the selection centre (the gizmo starts at identity / unit scale). */
  function writeAbout(s, d, t, eps) {
    const rotate = ui.tool === 'rotate';
    const about = new THREE.Matrix4().makeTranslation(d.pivot.x, d.pivot.y, d.pivot.z)
      .multiply(new THREE.Matrix4().compose(new THREE.Vector3(), rotate ? proxy.quaternion : new THREE.Quaternion(), rotate ? new THREE.Vector3(1, 1, 1) : proxy.scale))
      .multiply(new THREE.Matrix4().makeTranslation(-d.pivot.x, -d.pivot.y, -d.pivot.z));
    const pos = new THREE.Vector3(), q = new THREE.Quaternion(), sc = new THREE.Vector3(), e = new THREE.Euler();
    for (const id of d.ids) {
      const f = d.frames.get(id);
      new THREE.Matrix4().copy(f.parent).invert().multiply(about).multiply(f.world).decompose(pos, q, sc);
      writeValue(s, `obj:${id}:position`, t, round([pos.x - f.pivot.x, pos.y - f.pivot.y, pos.z - f.pivot.z]), eps);
      if (rotate) {
        e.setFromQuaternion(q, 'XYZ');
        writeValue(s, `obj:${id}:rotation`, t, round([e.x * 180 / Math.PI, e.y * 180 / Math.PI, e.z * 180 / Math.PI]), eps);
      } else writeValue(s, `obj:${id}:scale`, t, round(sc.toArray()), eps);
    }
  }

  tc.addEventListener('dragging-changed', (e) => {
    syncOrbit();
    if (e.value) {
      dragKey = `drag:${++dragSeq}`;
      dragStart = ui.gizmo ? null : captureObjectDrag();
    } else { dragKey = null; dragStart = null; }
    invalidate();
  });
  tc.addEventListener('objectChange', () => {
    if (areaTool()) area.writeProxy(ui.gizmo.id, ui.tool, proxy, dragKey);
    else if (ui.gizmo) writeGizmo(ui.gizmo, proxy.position.toArray());
    else writeObjectDrag();
  });
  tc.addEventListener('change', invalidate);

  /** Gizmo pose of the selected objects: where they are drawn at the playhead (the animation style may displace them). */
  function syncObjectProxy(ids) {
    const first = engine.getObjectFrame(ids.at(-1), ui.time);
    const where = (id) => engine.getRenderedPosition?.(id) || engine.getObjectFrame(id, ui.time).world.elements.slice(12, 15);
    if (ids.length > 1) {
      const c = new THREE.Vector3();
      for (const id of ids) c.add(_v.fromArray(where(id)));
      proxy.position.copy(c.divideScalar(ids.length));
      proxy.quaternion.identity();
      proxy.scale.set(1, 1, 1);
      return;
    }
    first.world.decompose(_v, proxy.quaternion, _s);
    proxy.position.fromArray(where(ids[0]));
    proxy.scale.fromArray(first.transform.scale);
  }

  function syncProxy() {
    const g = ui.gizmo;
    const objectId = primaryObject();
    if (objectId && engine.overlay.visible) {
      if (!tc.dragging) syncObjectProxy(gizmoTargets());
      tc.setMode(TOOL_MODE[ui.tool] || 'translate');
      tc.setSpace(ui.tool === 'scale' && gizmoTargets().length === 1 ? 'local' : 'world');
      proxy.updateMatrixWorld(true);
      if (tc.object !== proxy) tc.attach(proxy);
      return;
    }
    const p = g && engine.overlay.visible && rigShown() ? gizmoPosition(g) : null;
    if (!p) { tc.detach(); return; }
    const tool = areaTool() ? ui.tool : 'move';
    tc.setMode(TOOL_MODE[tool]);
    tc.setSpace(tool === 'scale' ? 'local' : 'world');
    if (!tc.dragging) {
      proxy.position.fromArray(p);
      const f = tool === 'move' ? null : area.frameOf(g.id);
      proxy.quaternion.copy(f ? f.quaternion : _q.identity());
      if (f) proxy.scale.set(f.size[0], f.size[1], 1); else proxy.scale.set(1, 1, 1);
    }
    proxy.updateMatrixWorld(true);
    if (tc.object !== proxy) tc.attach(proxy);
  }

  const disposeDyn = () => {
    for (const o of [...dyn.children]) {
      dyn.remove(o);
      if (o.userData.keep) continue;
      o.traverse((c) => { c.geometry?.dispose(); c.material?.dispose?.(); });
    }
  };

  /** A draggable dot `px` screen pixels in radius at `pos`. */
  function marker(color, pos, data, px, opacity = 1) {
    const m = sphere(color, opacity);
    m.position.fromArray(pos);
    m.userData = { ...data, screen: true, pick: true, px };
    dyn.add(m);
    return m;
  }

  function pathLine(kf) {
    const sig = JSON.stringify(kf);
    if (pathCache.sig !== sig) {
      pathCache.line?.geometry.dispose();
      const pts = [];
      const t0 = kf[0].t, t1 = kf[kf.length - 1].t;
      const n = kf.length > 1 ? 240 : 0;
      for (let i = 0; i <= n; i++) pts.push(new THREE.Vector3(...evaluateCameraPath(kf, t0 + ((t1 - t0) * i) / n).position));
      const line = new THREE.Line(new THREE.BufferGeometry().setFromPoints(pts), lineMat(ACCENT, 0.85));
      line.renderOrder = 9;
      line.userData.keep = true;
      pathCache.line = line;
      pathCache.sig = sig;
    }
    return pathCache.line;
  }

  /** Live objects whose position follows the playhead (lights, shot frustum); filled by `rebuildOverlay`. */
  let live = { lights: [], frustum: null, cross: null, aim: null };

  const lightPose = (l) => ({
    pos: valueAt(store.state, `light:${l.id}:position`, ui.time),
    target: valueAt(store.state, `light:${l.id}:target`, ui.time),
  });
  const setLine = (line, a, b) => {
    const attr = line.geometry.attributes.position;
    attr.setXYZ(0, ...a);
    attr.setXYZ(1, ...b);
    attr.needsUpdate = true;
  };

  function rebuildOverlay() {
    disposeDyn();
    area.reset();
    live = { lights: [], frustum: null, cross: null, aim: null };
    overlaySig = overlayStructure();
    const visible = rigShown() || !!primaryObject();
    engine.overlay.visible = visible;
    if (!visible) { tc.detach(); return; }
    const seq = store.state;
    if (rigShown()) {
      const imported = !!seq.camera.baked;
      const kf = imported ? [] : seq.camera.keyframes;
      if (kf.length > 1) dyn.add(pathLine(kf));
      kf.forEach((k, i) => {
        const sel = ui.camKey === i;
        marker(sel ? ACCENT : WHITE, k.position, { kind: 'camKey', index: i }, sel ? 6 : 5);
        if (sel) {
          const h = handlePositions(kf, i);
          for (const kind of ['tanOut', 'tanIn']) {
            if (!h[kind]) continue;
            dyn.add(lineBetween(k.position, h[kind], ACCENT, 0.8));
            marker(0x8cc4f0, h[kind], { kind, index: i }, 4);
          }
        }
      });
      const frustum = new THREE.CameraHelper(helperCam);
      frustum.setColors(new THREE.Color(ACCENT), new THREE.Color(ACCENT), new THREE.Color(WHITE), new THREE.Color(WHITE), new THREE.Color(0x707780));
      frustum.userData.frustum = true;
      frustum.frustumCulled = false;
      dyn.add(frustum);
      live.frustum = frustum;
      if (!imported) {
        const pose = engine.shotPose(ui.time);
        const selected = ui.gizmo?.kind === 'camTarget';
        const cross = nullMark(selected);
        cross.position.fromArray(pose.target);
        cross.userData = { screen: true, pick: true, px: 9, kind: 'camTarget', index: -1 };
        dyn.add(cross);
        live.cross = cross;
        const aim = lineBetween(pose.position, pose.target, WHITE, selected ? 0.8 : 0.4);
        dyn.add(aim);
        live.aim = aim;
      }
      for (const l of seq.lights) {
        if (l.enabled === false || l.type === 'sky' || l.type === 'ambient') continue;
        const sel = ui.light === l.id;
        const { pos, target } = lightPose(l);
        const entry = { id: l.id, mesh: marker(sel ? 0xffd27a : LIGHT_COLOR, pos, { kind: 'lightPos', id: l.id }, sel ? 6.5 : 5.5), line: null, targetMesh: null };
        if (l.type !== 'point' && !(l.type === 'area' && l.aim === 'rotation')) {
          entry.line = lineBetween(pos, target, LIGHT_COLOR, sel ? 0.9 : 0.4);
          dyn.add(entry.line);
          if (sel) entry.targetMesh = marker(0xffe6b0, target, { kind: 'lightTarget', id: l.id }, 3.5, 0.55);
        }
        live.lights.push(entry);
      }
      area.build();
      updateLive();
    }
    syncProxy();
  }

  /** Move the playhead-dependent overlay objects in place (no allocation of meshes or helpers). */
  function updateLive() {
    const seq = store.state;
    const pose = engine.shotPose(ui.time);
    helperCam.fov = pose.fov;
    helperCam.aspect = seq.meta.width / seq.meta.height;
    helperCam.updateProjectionMatrix();
    applyPose(helperCam, pose);
    helperCam.updateMatrixWorld(true);
    live.frustum?.update();
    live.cross?.position.fromArray(pose.target);
    area.update();
    if (live.aim) setLine(live.aim, pose.position, pose.target);
    for (const e of live.lights) {
      const l = seq.lights.find((q) => q.id === e.id);
      if (!l) continue;
      const { pos, target } = lightPose(l);
      e.mesh.position.fromArray(pos);
      if (e.line) setLine(e.line, pos, target);
      e.targetMesh?.position.fromArray(target);
    }
  }

  /** Everything that decides which overlay objects exist; when unchanged, only positions need updating. */
  const overlayStructure = () => {
    const s = store.state;
    return JSON.stringify([sequenceMode(), ui.viewKind, ui.inspect.look, ui.tool, [...ui.parts], ui.gizmo, ui.camKey, ui.light, s.camera.keyframes, s.camera.targetTrack, s.camera.follow, !!s.camera.baked, s.lights, s.meta.width, s.meta.height, s.logo, s.scene.shy]);
  };
  let overlaySig = '';

  function refreshOverlay() {
    if (overlayStructure() !== overlaySig) { rebuildOverlay(); return; }
    if (engine.overlay.visible) { if (rigShown()) updateLive(); syncProxy(); }
  }

  function scaleMarkers() {
    const cam = activeCamera();
    const ortho2 = cam.isOrthographicCamera;
    const worldPerPx = ortho2 ? (cam.top - cam.bottom) / Math.max(1, canvas.clientHeight) : (2 * Math.tan((cam.fov * Math.PI) / 360)) / Math.max(1, canvas.clientHeight);
    for (const o of dyn.children) {
      if (!o.userData.screen) continue;
      o.scale.setScalar(Math.max(1e-4, (ortho2 ? 1 : cam.position.distanceTo(o.position)) * worldPerPx * o.userData.px));
    }
  }

  // ------------------------------------------------------------ picking
  const pointer = new THREE.Vector2();
  function ray(e) {
    const r = canvas.getBoundingClientRect();
    pointer.set(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
    raycaster.setFromCamera(pointer, activeCamera());
  }

  /** Nearest gizmo marker whose screen position is within its radius (plus a little slack) of the pointer. */
  function pickGizmo(e) {
    if (!engine.overlay.visible) return null;
    const r = canvas.getBoundingClientRect();
    const cam = activeCamera();
    let best = null, bestD = Infinity;
    for (const o of dyn.children) {
      if (!o.userData.pick) continue;
      const v = o.position.clone().project(cam);
      if (v.z > 1) continue;
      const d = Math.hypot(r.left + ((v.x + 1) / 2) * r.width - e.clientX, r.top + ((1 - v.y) / 2) * r.height - e.clientY);
      if (d <= o.userData.px + PICK_SLACK_PX && d < bestD) { best = o; bestD = d; }
    }
    return best?.userData || area.pickOutline(e);
  }

  /** A mesh the viewer can actually see now: every ancestor visible and some material not (almost) fully transparent. */
  function seen(mesh) {
    for (let o = mesh; o; o = o.parent) if (!o.visible) return false;
    return [mesh.material].flat().some((m) => !m || m.opacity === undefined || m.opacity > 0.02);
  }

  function pickPart(e) {
    ray(e);
    const items = engine.pickables().filter((i) => seen(i.mesh));
    const hit = raycaster.intersectObjects(items.map((i) => i.mesh), false)[0];
    return hit ? items.find((i) => i.mesh === hit.object)?.id || null : null;
  }

  const marqueeEl = h('div', { class: 'marquee', id: 'marquee', hidden: true });
  stage.append(marqueeEl);

  /** Refresh the gizmo's hover state for this pointer (the handle under it is what a press would grab). */
  function hoverGizmo(e) {
    if (!tc.object || !tc.enabled || !engine.overlay.visible) return null;
    const r = canvas.getBoundingClientRect();
    tc.pointerHover({ x: ((e.clientX - r.left) / r.width) * 2 - 1, y: -((e.clientY - r.top) / r.height) * 2 + 1, button: -1 });
    return tc.axis;
  }

  /**
   * Mouse mapping: left-drag on a gizmo handle moves it; Alt + left-drag or right-drag orbits (perspective) or pans (axis views);
   * middle-drag pans; the wheel zooms; any other left-drag is a marquee selection and a left click picks. The gesture is decided
   * here, before the orbit controls see the press, so a gizmo drag or a marquee can never turn the view.
   */
  canvas.addEventListener('pointerdown', (e) => {
    if (e.button === 0 && e.target === canvas) closeViewMenu();
    const navigable = freeActive();
    let kind = 'none';
    let areaHit = null;
    if (e.button === 0) {
      if (hoverGizmo(e)) kind = 'gizmo';
      else if ((areaHit = area.pickHandle(e))) kind = 'area';
      else if (e.altKey && navigable) kind = 'nav';
      else kind = 'select';
    } else if ((e.button === 1 || e.button === 2) && navigable) kind = 'nav';
    gesture = { kind, x: e.clientX, y: e.clientY, last: [e.clientX, e.clientY], button: e.button, marquee: false, pans: e.shiftKey || e.metaKey || e.ctrlKey, mod: { shift: e.shiftKey, remove: e.metaKey || e.ctrlKey || (e.altKey && !navigable) } };
    if (kind === 'area') {
      gesture.drag = area.begin(e, areaHit, `drag:${++dragSeq}`);
      if (!gesture.drag) gesture.kind = kind = 'none';
    }
    syncOrbit();
    if (kind === 'select' || kind === 'area' || (kind === 'nav' && axisView())) canvas.setPointerCapture(e.pointerId);
    if (kind === 'nav' && axisView()) e.preventDefault();
  }, true);

  canvas.addEventListener('pointermove', (e) => {
    const g = gesture;
    if (!g) return;
    const [lx, ly] = g.last;
    g.last = [e.clientX, e.clientY];
    if (g.kind === 'area') {
      area.move(g.drag, e);
    } else if (g.kind === 'nav' && axisView()) {
      panOrtho(e.clientX - lx, e.clientY - ly);
    } else if (g.kind === 'select' && ui.hasLogo) {
      if (!g.marquee && Math.hypot(e.clientX - g.x, e.clientY - g.y) > PICK_PX) g.marquee = true;
      if (g.marquee) drawMarquee(g, e);
    }
  });

  function drawMarquee(g, e) {
    const sr = stage.getBoundingClientRect();
    const x0 = Math.min(g.x, e.clientX), x1 = Math.max(g.x, e.clientX), y0 = Math.min(g.y, e.clientY), y1 = Math.max(g.y, e.clientY);
    marqueeEl.hidden = false;
    marqueeEl.classList.toggle('remove', g.mod.remove);
    Object.assign(marqueeEl.style, { left: `${x0 - sr.left}px`, top: `${y0 - sr.top}px`, width: `${x1 - x0}px`, height: `${y1 - y0}px` });
  }

  const _box = new THREE.Box3();
  const _corner = new THREE.Vector3();
  const _rayCaster = new THREE.Raycaster();
  const _ndc = new THREE.Vector2();
  const RECT_SAMPLES = 6;

  /** Does the mesh really show inside the page-pixel rectangle: a projected vertex falls inside it, or a ray through a grid of points of the rectangle hits it. */
  function meshInRect(mesh, cam, r, x0, y0, x1, y1) {
    const pos = mesh.geometry?.attributes?.position;
    if (pos) {
      const stride = Math.max(1, Math.floor(pos.count / 2000));
      for (let i = 0; i < pos.count; i += stride) {
        _corner.fromBufferAttribute(pos, i).applyMatrix4(mesh.matrixWorld);
        if (!cam.isOrthographicCamera && _corner.clone().applyMatrix4(cam.matrixWorldInverse).z > -cam.near) continue;
        _corner.project(cam);
        const px = r.left + ((_corner.x + 1) / 2) * r.width, py = r.top + ((1 - _corner.y) / 2) * r.height;
        if (px >= x0 && px <= x1 && py >= y0 && py <= y1) return true;
      }
    }
    for (let iy = 0; iy < RECT_SAMPLES; iy++) {
      for (let ix = 0; ix < RECT_SAMPLES; ix++) {
        const px = x0 + ((x1 - x0) * (ix + 0.5)) / RECT_SAMPLES, py = y0 + ((y1 - y0) * (iy + 0.5)) / RECT_SAMPLES;
        _ndc.set(((px - r.left) / r.width) * 2 - 1, -((py - r.top) / r.height) * 2 + 1);
        _rayCaster.setFromCamera(_ndc, cam);
        if (_rayCaster.intersectObject(mesh, false).length) return true;
      }
    }
    return false;
  }

  /** Ids of visible objects whose drawn shape overlaps the rectangle (page pixels). */
  function idsInRect(x0, y0, x1, y1) {
    const r = canvas.getBoundingClientRect();
    const cam = activeCamera();
    cam.updateMatrixWorld(true);
    const hit = [];
    for (const item of engine.pickables()) {
      if (!seen(item.mesh)) continue;
      item.mesh.updateWorldMatrix(true, false);
      _box.setFromObject(item.mesh);
      if (_box.isEmpty()) continue;
      let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
      for (let i = 0; i < 8; i++) {
        _corner.set(i & 1 ? _box.max.x : _box.min.x, i & 2 ? _box.max.y : _box.min.y, i & 4 ? _box.max.z : _box.min.z);
        if (_corner.clone().applyMatrix4(cam.matrixWorldInverse).z > -cam.near && !cam.isOrthographicCamera) { minX = minY = -Infinity; maxX = maxY = Infinity; break; }
        _corner.project(cam);
        const px = r.left + ((_corner.x + 1) / 2) * r.width, py = r.top + ((1 - _corner.y) / 2) * r.height;
        minX = Math.min(minX, px); maxX = Math.max(maxX, px); minY = Math.min(minY, py); maxY = Math.max(maxY, py);
      }
      if (!(maxX >= x0 && minX <= x1 && maxY >= y0 && minY <= y1)) continue;
      if (meshInRect(item.mesh, cam, r, x0, y0, x1, y1)) hit.push(item.id);
    }
    return hit;
  }

  function applyMarquee(g, e) {
    const hit = idsInRect(Math.min(g.x, e.clientX), Math.min(g.y, e.clientY), Math.max(g.x, e.clientX), Math.max(g.y, e.clientY));
    let next;
    if (g.mod.remove) next = new Set([...ui.parts].filter((id) => !hit.includes(id)));
    else if (g.mod.shift) next = new Set([...ui.parts, ...hit]);
    else next = new Set(hit);
    if (!hit.length && !g.mod.shift && !g.mod.remove) ui.set('gizmo', null);
    ui.parts = next;
    ui.touch('parts');
  }

  function clickSelect(e) {
    const g = pickGizmo(e);
    if (g) {
      ui.set('gizmo', { kind: g.kind, index: g.index, id: g.id });
      if (g.kind === 'camKey' || g.kind === 'tanOut' || g.kind === 'tanIn') ui.set('camKey', g.index);
      else if (g.kind !== 'camTarget') ui.set('light', g.id);
      rebuildOverlay();
      return;
    }
    const id = pickPart(e);
    const multi = e.shiftKey || e.metaKey || e.ctrlKey;
    if (id) {
      if (multi) { ui.parts.has(id) ? ui.parts.delete(id) : ui.parts.add(id); } else ui.parts = new Set([id]);
    } else if (!multi) {
      ui.parts = new Set();
      ui.set('gizmo', null);
    }
    ui.touch('parts');
  }

  function endGesture(e, cancelled) {
    const g = gesture;
    gesture = null;
    marqueeEl.hidden = true;
    syncOrbit();
    if (!g || g.cancelled || cancelled || g.button !== 0 || g.kind !== 'select' || !ui.hasLogo) return;
    if (g.marquee) applyMarquee(g, e);
    else if (Math.hypot(e.clientX - g.x, e.clientY - g.y) <= PICK_PX) clickSelect(e);
  }
  /** true while a pointer gesture or a gizmo drag is in progress (undo, redo and Delete must wait for it). */
  const busy = () => tc.dragging || (!!gesture && gesture.kind !== 'none');
  /**
   * Abandon whatever pointer gesture is running: the marquee, a navigation drag, or a gizmo drag (`revert` also takes back what the
   * drag wrote). Selection and the document are never touched otherwise.
   */
  function cancelGestures({ revert = false } = {}) {
    if (gesture) gesture.cancelled = true;
    const areaKey = gesture?.kind === 'area' ? gesture.drag?.key : null;
    gesture = null;
    if (revert && areaKey && store.lastKey === areaKey) store.undo();
    marqueeEl.hidden = true;
    if (tc.dragging) {
      const key = dragKey;
      tc.pointerUp({ button: 0 });
      tc.domElement.removeEventListener('pointermove', tc._onPointerMove);
      if (revert && key && store.lastKey === key) store.undo();
    }
    syncOrbit();
  }

  canvas.addEventListener('pointerup', (e) => endGesture(e, false));
  canvas.addEventListener('pointercancel', (e) => { cancelGestures(); endGesture(e, true); });
  canvas.addEventListener('lostpointercapture', (e) => { if (gesture && gesture.kind !== 'gizmo' && gesture.kind !== 'area') endGesture(e, true); });
  window.addEventListener('pointerup', (e) => { if (gesture) endGesture(e, false); });
  window.addEventListener('blur', () => cancelGestures());
  document.addEventListener('visibilitychange', () => { if (document.hidden) cancelGestures(); });
  canvas.addEventListener('contextmenu', (e) => e.preventDefault());
  window.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape' || !busy()) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    cancelGestures({ revert: true });
  });

  // ------------------------------------------------------------ loop
  function tick(now) {
    const dt = Math.min(0.1, (now - last) / 1000);
    last = now;
    if (!ui.exporting) {
      flyStep(dt);
      if (ui.playing) {
        const d = store.state.meta.duration;
        let t = ui.time + dt;
        if (t >= d) { if (ui.loop) t %= d; else { t = d; ui.set('playing', false); } }
        ctx.setTime(t);
      }
      if (dirty && engine.parts.length) {
        dirty = false;
        scaleMarkers();
        engine.renderAt(ui.time);
        settleProxy();
      }
    }
    requestAnimationFrame(tick);
  }
  requestAnimationFrame(tick);

  /** After a render the displayed object positions are known: move the gizmo onto them (one more frame when it shifted). */
  function settleProxy() {
    if (tc.dragging || !primaryObject() || !engine.overlay.visible) return;
    const before = proxy.position.clone();
    syncProxy();
    if (!before.equals(proxy.position)) dirty = true;
  }

  let frameKey = '';
  /** The selection that gets an outline: objects hidden in the viewport have none. */
  const drawnSelection = () => [...ui.parts].filter((id) => !shyState(store.state, id));
  store.on('change', () => {
    const { width, height } = store.state.meta;
    if (`${width}x${height}` !== frameKey) { frameKey = `${width}x${height}`; layout(); } else invalidate();
    refreshOverlay();
  });
  ui.on('time', () => { refreshOverlay(); invalidate(); });
  ui.on('parts', () => {
    if (ui.gizmo) ui.set('gizmo', null);
    engine.setSelection(drawnSelection());
    invalidate();
  });
  store.on('change', () => engine.setSelection(drawnSelection()));
  for (const k of ['view', 'viewKind', 'mode', 'parts', 'camKey', 'light', 'gizmo', 'safeFrame', 'hasLogo', 'tool', 'grid', 'inspect']) ui.on(k, () => { if (k === 'view' || k === 'viewKind' || k === 'mode') cancelGestures(); layout(); rebuildOverlay(); });
  for (const k of ['background', 'customBackground', 'envBackground']) ui.on(k, applyBackground);
  applyBackground();

  return { layout, busy, cancelGestures, activeCamera, invalidate, getFreePose, setFreePose, matchShot, frameLogo, framePath, frameView, resetView, rebuildOverlay, idsInRect, orbit, ortho, canvas, gizmo: tc };
}
