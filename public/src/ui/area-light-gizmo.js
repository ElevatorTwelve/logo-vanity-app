import * as THREE from 'three';
import { areaFrame, rotationFromQuaternion } from '../lights.js';
import { writeValue, valueAt } from './tracks-model.js';

/**
 * Viewport drawing and editing of area lights, in the same overlay as the camera path and light markers (never drawn in exports).
 * Every enabled area light is drawn as an outline of its real shape and size with a faint fill in its colour and a short arrow on
 * the side it shines to. The selected light also shows edit handles: 8 on a rectangle (4 corners, 4 edge middles), 4 on a disc (the
 * ends of its two axes). The outline can be clicked to select the light.
 */

const EDGE = 0xffd27a;
const HANDLE_PX = 5;
const OUTLINE_PX = 6;
const SLACK_PX = 4;
const MIN_SIDE = 0.05;
const DISC_POINTS = 64;
const RECT_HANDLES = [[1, 1], [-1, 1], [-1, -1], [1, -1], [1, 0], [-1, 0], [0, 1], [0, -1]];
const DISC_HANDLES = [[1, 0], [-1, 0], [0, 1], [0, -1]];
const r4 = (x) => +x.toFixed(4);

const lineMat = (color, opacity) => new THREE.LineBasicMaterial({ color, transparent: true, opacity, depthTest: false });

/** Unit outline: a square of half-side 1 or a circle of radius 1, in the XY plane. */
function outlinePoints(disc) {
  if (!disc) return [[-1, -1], [1, -1], [1, 1], [-1, 1]];
  return Array.from({ length: DISC_POINTS }, (_, i) => [Math.cos((i / DISC_POINTS) * Math.PI * 2), Math.sin((i / DISC_POINTS) * Math.PI * 2)]);
}

/** Short arrow along local -Z, unit length, as line segments. */
function arrowGeometry() {
  const pts = [[0, 0, 0], [0, 0, -1]];
  for (const [x, y] of [[0.16, 0], [-0.16, 0], [0, 0.16], [0, -0.16]]) pts.push([0, 0, -1], [x, y, -0.78]);
  return new THREE.BufferGeometry().setFromPoints(pts.map((p) => new THREE.Vector3(...p)));
}

/**
 * @param {{ctx:Object, store:Object, ui:Object, dyn:THREE.Group, canvas:HTMLCanvasElement, activeCamera:()=>THREE.Camera, overlayVisible?:()=>boolean}} o
 */
export function createAreaGizmo({ ctx, store, ui, dyn, canvas, activeCamera, overlayVisible = () => true }) {
  /** Per drawn light: {id, group, shape, fill, line, arrow, handles:[{mesh, sx, sy}]}. */
  let live = [];
  const raycaster = new THREE.Raycaster();
  const _v = new THREE.Vector3(), _w = new THREE.Vector3();

  const areaDef = (id) => store.state.lights.find((l) => l.id === id && l.type === 'area') || null;
  /** True when the light exists and is an area light. */
  const isArea = (id) => !!areaDef(id);
  const selectedId = () => (ui.gizmo && ui.gizmo.id && ui.light === ui.gizmo.id && isArea(ui.gizmo.id) ? ui.gizmo.id : null);

  /** Pose of an area light at the playhead: {position, size, quaternion} or null. */
  function frameOf(id) {
    const def = areaDef(id);
    return def ? areaFrame(def, ui.time) : null;
  }

  /** Create the outline and handles of every enabled area light (call after the overlay's old objects are disposed). */
  function build() {
    live = [];
    const seq = store.state;
    const picked = selectedId();
    for (const l of seq.lights) {
      if (l.type !== 'area' || l.enabled === false) continue;
      const disc = l.shape === 'disc';
      const sel = picked === l.id;
      const group = new THREE.Group();
      const shape = new THREE.Group();
      const line = new THREE.LineLoop(new THREE.BufferGeometry().setFromPoints(outlinePoints(disc).map(([x, y]) => new THREE.Vector3(x, y, 0))), lineMat(sel ? EDGE : 0xffffff, sel ? 1 : 0.7));
      line.renderOrder = 9;
      line.frustumCulled = false;
      const fillGeo = disc ? new THREE.CircleGeometry(1, DISC_POINTS) : new THREE.PlaneGeometry(2, 2);
      const fill = new THREE.Mesh(fillGeo, new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: sel ? 0.16 : 0.1, depthTest: false, depthWrite: false, side: THREE.DoubleSide }));
      fill.renderOrder = 8;
      fill.frustumCulled = false;
      shape.add(fill, line);
      const arrow = new THREE.LineSegments(arrowGeometry(), lineMat(sel ? EDGE : 0xffffff, sel ? 1 : 0.7));
      arrow.renderOrder = 9;
      arrow.frustumCulled = false;
      group.add(shape, arrow);
      dyn.add(group);
      const entry = { id: l.id, group, shape, fill, line, arrow, handles: [] };
      if (sel) {
        for (const [sx, sy] of disc ? DISC_HANDLES : RECT_HANDLES) {
          const corner = sx !== 0 && sy !== 0;
          const mesh = new THREE.Mesh(new THREE.SphereGeometry(1, 12, 8), new THREE.MeshBasicMaterial({ color: corner ? 0xffffff : EDGE, depthTest: false }));
          mesh.renderOrder = 12;
          mesh.frustumCulled = false;
          mesh.userData = { screen: true, px: HANDLE_PX, areaHandle: true };
          const ring = new THREE.Mesh(mesh.geometry, new THREE.MeshBasicMaterial({ color: 0x14161a, side: THREE.BackSide, depthTest: false }));
          ring.scale.setScalar(1.45);
          ring.renderOrder = 11;
          ring.frustumCulled = false;
          mesh.add(ring);
          dyn.add(mesh);
          entry.handles.push({ mesh, sx, sy });
        }
      }
      live.push(entry);
    }
    update();
  }

  /** Follow the playhead: pose, size and colour of every drawn light, and the handle positions. */
  function update() {
    const seq = store.state;
    for (const e of live) {
      const def = seq.lights.find((l) => l.id === e.id);
      if (!def) continue;
      const f = areaFrame(def, ui.time);
      e.group.position.fromArray(f.position);
      e.group.quaternion.copy(f.quaternion);
      e.shape.scale.set(f.size[0] / 2, f.size[1] / 2, 1);
      e.arrow.scale.setScalar(Math.max(0.3, Math.min(f.size[0], f.size[1]) * 0.4));
      e.fill.material.color.set(valueAt(seq, `light:${e.id}:color`, ui.time));
      for (const hd of e.handles) {
        _v.set(hd.sx * f.size[0] / 2, hd.sy * f.size[1] / 2, 0).applyQuaternion(f.quaternion);
        hd.mesh.position.set(f.position[0] + _v.x, f.position[1] + _v.y, f.position[2] + _v.z);
      }
    }
  }

  const project = (p, cam, r) => {
    _w.copy(p).project(cam);
    return _w.z > 1 || _w.z < -1 ? null : [r.left + ((_w.x + 1) / 2) * r.width, r.top + ((1 - _w.y) / 2) * r.height];
  };

  /** The handle under the pointer ({id, sx, sy}), or null. Only the selected light has handles. */
  function pickHandle(e) {
    if (!overlayVisible() || !live.some((l) => l.handles.length) || !canvas.clientWidth) return null;
    const r = canvas.getBoundingClientRect();
    const cam = activeCamera();
    let best = null, bestD = Infinity;
    for (const l of live) {
      for (const hd of l.handles) {
        const p = project(hd.mesh.position, cam, r);
        if (!p) continue;
        const d = Math.hypot(p[0] - e.clientX, p[1] - e.clientY);
        if (d <= HANDLE_PX + SLACK_PX && d < bestD) { best = { id: l.id, sx: hd.sx, sy: hd.sy }; bestD = d; }
      }
    }
    return best;
  }

  /** The light whose outline is within a few pixels of the pointer, as a gizmo target ({kind:'lightPos', id}), or null. */
  function pickOutline(e) {
    if (!live.length || !canvas.clientWidth) return null;
    const r = canvas.getBoundingClientRect();
    const cam = activeCamera();
    let best = null, bestD = OUTLINE_PX;
    for (const l of live) {
      const def = areaDef(l.id);
      if (!def) continue;
      const f = areaFrame(def, ui.time);
      const pts = outlinePoints(def.shape === 'disc').map(([x, y]) => {
        _v.set(x * f.size[0] / 2, y * f.size[1] / 2, 0).applyQuaternion(f.quaternion);
        return project(_v.set(f.position[0] + _v.x, f.position[1] + _v.y, f.position[2] + _v.z), cam, r);
      });
      for (let i = 0; i < pts.length; i++) {
        const a = pts[i], b = pts[(i + 1) % pts.length];
        if (!a || !b) continue;
        const dx = b[0] - a[0], dy = b[1] - a[1];
        const len2 = dx * dx + dy * dy;
        const t = len2 > 0 ? Math.max(0, Math.min(1, ((e.clientX - a[0]) * dx + (e.clientY - a[1]) * dy) / len2)) : 0;
        const d = Math.hypot(a[0] + dx * t - e.clientX, a[1] + dy * t - e.clientY);
        if (d < bestD) { best = { kind: 'lightPos', id: l.id }; bestD = d; }
      }
    }
    return best;
  }

  /** Point of the light's plane under the pointer, as [u, v] along the light's own width and height axes (null when the view is edge-on). */
  function planePoint(drag, e) {
    const r = canvas.getBoundingClientRect();
    raycaster.setFromCamera({ x: ((e.clientX - r.left) / r.width) * 2 - 1, y: -((e.clientY - r.top) / r.height) * 2 + 1 }, activeCamera());
    const hit = raycaster.ray.intersectPlane(drag.plane, _v);
    if (!hit) return null;
    _v.sub(drag.origin);
    return [_v.dot(drag.ex), _v.dot(drag.ey)];
  }

  /**
   * Start dragging a handle. The returned drag keeps the light's pose at the start, so every move is computed from it (no drift).
   * @param {PointerEvent} e
   * @param {{id:string,sx:number,sy:number}} handle
   * @param {string} key undo key of the whole gesture (starts with 'drag:')
   */
  function begin(e, handle, key) {
    const def = areaDef(handle.id);
    if (!def) return null;
    const f = areaFrame(def, ui.time);
    const q = f.quaternion;
    const drag = {
      ...handle, key, size: f.size.slice(),
      origin: new THREE.Vector3().fromArray(f.position),
      ex: new THREE.Vector3(1, 0, 0).applyQuaternion(q), ey: new THREE.Vector3(0, 1, 0).applyQuaternion(q),
      plane: new THREE.Plane().setFromNormalAndCoplanarPoint(new THREE.Vector3(0, 0, 1).applyQuaternion(q), new THREE.Vector3().fromArray(f.position)),
      target: def.aim === 'rotation' ? null : valueAt(store.state, `light:${handle.id}:target`, ui.time),
      grab: [0, 0],
    };
    const p = planePoint(drag, e);
    if (!p) return null;
    drag.grab = [p[0] - handle.sx * f.size[0] / 2, p[1] - handle.sy * f.size[1] / 2];
    return drag;
  }

  /**
   * New length and centre offset along one axis for a handle on side `s` (-1, 0, 1) when its edge is at `m`.
   * Without Alt the opposite edge stays where it is; with Alt the light grows from its centre.
   */
  function axis(s, m, len, alt) {
    if (s === 0) return { len, c: 0 };
    if (alt) return { len: Math.max(MIN_SIDE, 2 * s * m), c: 0 };
    const fixed = (-s * len) / 2;
    const next = Math.max(MIN_SIDE, s * (m - fixed));
    return { len: next, c: fixed + (s * next) / 2 };
  }

  /** The new {size, centre offset [u, v]} of a drag at the pointer position, or null while the view is edge-on. */
  function solve(drag, e, { shift, alt }) {
    const p = planePoint(drag, e);
    if (!p) return null;
    const [w, h] = drag.size;
    const { sx, sy } = drag;
    const m = [p[0] - drag.grab[0], p[1] - drag.grab[1]];
    let a = axis(sx, m[0], w, alt), b = axis(sy, m[1], h, alt);
    if (shift) {
      const k = Math.max(MIN_SIDE / Math.min(w, h), sx && sy ? Math.max(a.len / w, b.len / h) : sx ? a.len / w : b.len / h);
      const grow = (s, len, next) => (s === 0 || alt ? { len: next, c: 0 } : { len: next, c: (-s * len) / 2 + (s * next) / 2 });
      a = grow(sx, w, w * k);
      b = grow(sy, h, h * k);
    }
    return { size: [a.len, b.len], centre: [a.c, b.c] };
  }

  /** Apply a drag step: writes size and position (and the target in target mode, so the light keeps facing the same way). One undo step per gesture. */
  function move(drag, e) {
    const s = solve(drag, e, { shift: e.shiftKey, alt: e.altKey });
    if (!s) return;
    const t = ctx.snap(ui.time), eps = ctx.eps();
    const shift = _v.copy(drag.ex).multiplyScalar(s.centre[0]).addScaledVector(drag.ey, s.centre[1]);
    const pos = [drag.origin.x + shift.x, drag.origin.y + shift.y, drag.origin.z + shift.z].map(r4);
    const delta = [shift.x, shift.y, shift.z];
    ctx.edit((seq) => {
      writeValue(seq, `light:${drag.id}:position`, t, pos, eps);
      writeValue(seq, `light:${drag.id}:size`, t, s.size.map(r4), eps);
      if (drag.target) writeValue(seq, `light:${drag.id}:target`, t, drag.target.map((x, i) => r4(x + delta[i])), eps);
    }, drag.key);
  }

  /** Write the gizmo proxy's rotation or scale to the light (rotate and scale tools). Rotating a light that aims at a target switches it to rotation mode. */
  function writeProxy(id, tool, proxy, key) {
    const t = ctx.snap(ui.time), eps = ctx.eps();
    ctx.edit((seq) => {
      if (tool === 'rotate') {
        const l = seq.lights.find((x) => x.id === id);
        if (l && l.aim !== 'rotation') l.aim = 'rotation';
        writeValue(seq, `light:${id}:rotation`, t, rotationFromQuaternion(proxy.quaternion), eps);
      } else writeValue(seq, `light:${id}:size`, t, [Math.max(MIN_SIDE, proxy.scale.x), Math.max(MIN_SIDE, proxy.scale.y)].map(r4), eps);
    }, key);
  }

  /** Forget the drawn lights (their objects were disposed with the overlay). */
  const reset = () => { live = []; };

  return { build, reset, update, pickHandle, pickOutline, begin, move, writeProxy, frameOf, isArea };
}
