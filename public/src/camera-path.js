import * as THREE from 'three';
import { ease } from './easing.js';
import { bezierControls, evalBezier, sampleTrack } from './tracks.js';
import { noise1, clamp } from './util.js';

const D2R = Math.PI / 180;

/**
 * @typedef {Object} CameraPose
 * @property {number[]} position
 * @property {number[]} target
 * @property {number} fov
 * @property {number} roll degrees
 */

const lerpV = (a, b, u) => a.map((x, i) => x + (b[i] - x) * u);

/**
 * Evaluate the camera path at time t. Segments whose start key is `interp:'bezier'`
 * follow a C1-continuous cubic bezier (Catmull-Rom auto tangents or explicit
 * tangentIn/tangentOut handles) for position and target; `'linear'` segments are straight.
 * Temporal easing (`ease`) remaps time inside each segment.
 * @param {import('./schema.js').CameraKey[]} keys sorted keyframes
 * @param {number} t seconds
 * @returns {CameraPose}
 */
export function evaluateCameraPath(keys, t) {
  const n = keys.length;
  const pose = (k) => ({ position: k.position.slice(), target: k.target.slice(), fov: k.fov, roll: k.roll });
  if (n === 1 || t <= keys[0].t) return pose(keys[0]);
  if (t >= keys[n - 1].t) return pose(keys[n - 1]);
  let i = 0;
  while (keys[i + 1].t <= t) i++;
  const a = keys[i], b = keys[i + 1];
  const u = ease(a.ease, (t - a.t) / (b.t - a.t));
  const times = keys.map((k) => k.t);
  let position, target;
  if (a.interp === 'bezier' && n > 2) {
    position = evalBezier(bezierControls(keys.map((k) => k.position), times, i, a.tangentOut, b.tangentIn), u);
    target = evalBezier(bezierControls(keys.map((k) => k.target), times, i), u);
  } else if (a.interp === 'bezier') {
    position = evalBezier(bezierControls(keys.map((k) => k.position), times, i, a.tangentOut, b.tangentIn), u);
    target = lerpV(a.target, b.target, u);
  } else {
    position = lerpV(a.position, b.position, u);
    target = lerpV(a.target, b.target, u);
  }
  return { position, target, fov: a.fov + (b.fov - a.fov) * u, roll: a.roll + (b.roll - a.roll) * u };
}

/**
 * Camera target at time t. Precedence: follow (an object's position plus offset), then the independent target track,
 * then the per-key `target` of the camera path (the original model, evaluated by `evaluateCameraPath`).
 * @param {import('./schema.js').Sequence} seq
 * @param {number} t
 * @param {(id:string, t:number)=>number[]|null} objectPosition world position of a scene object at t
 * @returns {number[]|null} null when the camera path's own target applies
 */
export function cameraTargetOverride(seq, t, objectPosition) {
  const { follow, targetTrack } = seq.camera;
  if (follow?.id) {
    const p = objectPosition?.(follow.id, t);
    if (p && p.length === 3 && p.every(Number.isFinite)) return p.map((x, i) => x + (Number.isFinite(follow.offset?.[i]) ? follow.offset[i] : 0));
  }
  if (targetTrack?.length) {
    const v = sampleTrack(targetTrack, t, targetTrack[0].v);
    if (Array.isArray(v) && v.length === 3 && v.every(Number.isFinite)) return v.slice();
  }
  return null;
}

/**
 * The shot camera pose at t: an imported (baked) camera when there is one, else the camera path with the target replaced by the follow / target-track result when those are used.
 * With neither set this is exactly `evaluateCameraPath`.
 * @param {import('./schema.js').Sequence} seq
 * @param {number} t
 * @param {(id:string, t:number)=>number[]|null} [objectPosition]
 * @returns {CameraPose}
 */
export function evaluateShotCamera(seq, t, objectPosition) {
  if (seq.camera.baked) return evaluateBaked(seq.camera.baked, t);
  const pose = evaluateCameraPath(seq.camera.keyframes, t);
  const target = cameraTargetOverride(seq, t, objectPosition);
  if (target) pose.target = target;
  return pose;
}

/**
 * Deterministic handheld shake offset (position + rotation), a pure function of t.
 * @param {import('./schema.js').CameraShake} shake
 * @param {number} t seconds
 * @param {number} [impulse] extra decaying impulse amplitude 0..1 (from animation styles)
 * @returns {{position:number[], rotation:number[]}} camera-local position offset, euler degrees [x,y,z]
 */
export function shakeOffset(shake, t, impulse = 0) {
  const amt = shake.amount + impulse * 0.35;
  const rot = shake.rotation + impulse * 0.9;
  if (amt <= 0 && rot <= 0) return { position: [0, 0, 0], rotation: [0, 0, 0] };
  const f = Math.max(0.05, shake.frequency + impulse * 6);
  const s = shake.seed;
  const n = (k) => noise1(s + k * 101, t * f) * 0.65 + noise1(s + k * 211, t * f * 2.3) * 0.35;
  return {
    position: [n(1) * amt, n(2) * amt, n(3) * amt * 0.5],
    rotation: [n(4) * rot, n(5) * rot, n(6) * rot * 0.5],
  };
}

const _m = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _up = new THREE.Vector3();
const _f = new THREE.Vector3();
const _p = new THREE.Vector3();
const _t = new THREE.Vector3();

/**
 * Write a pose (+ shake + lens offset) onto a THREE.PerspectiveCamera.
 * @param {THREE.PerspectiveCamera} cam
 * @param {CameraPose} pose
 * @param {{shake?:{position:number[],rotation:number[]}, lens?:number[], focusDistance?:number}} [opts]
 *  lens: [x,y] offset on the lens disc (world units) for depth-of-field sampling; the focus point stays fixed.
 */
export function applyPose(cam, pose, opts = {}) {
  _p.fromArray(pose.position);
  _t.fromArray(pose.target);
  _f.subVectors(_t, _p);
  if (_f.lengthSq() < 1e-12) _f.set(0, 0, -1);
  _f.normalize();
  if (Math.abs(_f.y) > 0.9999) _up.set(0, 0, Math.sign(_f.y));
  else _up.set(0, 1, 0);
  // roll about the view axis
  _up.applyAxisAngle(_f, pose.roll * D2R);
  const dist = _p.distanceTo(_t);
  const focus = opts.focusDistance ?? dist;
  const focusPoint = _p.clone().addScaledVector(_f, focus);
  const right = new THREE.Vector3().crossVectors(_f, _up).normalize();
  const upv = new THREE.Vector3().crossVectors(right, _f).normalize();
  if (opts.lens) _p.addScaledVector(right, opts.lens[0]).addScaledVector(upv, opts.lens[1]);
  _m.lookAt(_p, opts.lens ? focusPoint : _t, _up);
  cam.position.copy(_p);
  cam.quaternion.setFromRotationMatrix(_m);
  if (opts.shake) {
    const [sx, sy, sz] = opts.shake.position;
    cam.position.add(new THREE.Vector3(sx, sy, sz).applyQuaternion(cam.quaternion));
    const r = opts.shake.rotation;
    _q.setFromEuler(new THREE.Euler(r[0] * D2R, r[1] * D2R, r[2] * D2R, 'YXZ'));
    cam.quaternion.multiply(_q);
  }
  cam.fov = clamp(pose.fov, 4, 140);
  cam.updateProjectionMatrix();
  cam.updateMatrixWorld(true);
}

/**
 * An imported camera: one pose per frame (position, orientation quaternion, vertical fov), played back by time with linear
 * position / fov and spherical quaternion interpolation between frames. Held before the first and after the last frame.
 * @typedef {Object} BakedCamera
 * @property {string} name
 * @property {number} fps sample rate of the frames
 * @property {number} count number of frames
 * @property {number[]} position flat [x,y,z] per frame, world units
 * @property {number[]} quaternion flat [x,y,z,w] per frame
 * @property {number[]} fov vertical degrees per frame
 * @property {number} targetDistance distance in front of the camera where the (hidden) target and the focus sit
 * @property {number[]} [targetDistances] the same distance for every frame (a camera exported by this app keeps it, because animation styles read the target)
 */

/**
 * The scene scale and sensor used when a camera is exchanged with other programs through glTF.
 * @typedef {Object} CameraExchange
 * @property {number} metresPerUnit "1 unit = X metres"
 * @property {number[]} originMetres glTF position (metres) of this app's world origin
 * @property {number} sensorHeight mm; focal length = sensorHeight / 2 / tan(fov / 2)
 */

const finite = (v) => typeof v === 'number' && Number.isFinite(v);

/** A frozen copy rounded to 1 / `scale`. Frozen arrays are shared by every undo step instead of being copied per edit (see `cloneDoc`). */
const frozenRounded = (a, scale) => Object.freeze(a.map((v) => Math.round(v * scale) / scale));

/**
 * Validate a baked camera from untrusted data. Returns null when it is missing or unusable.
 * The result is frozen (arrays too) and its numbers are rounded: positions to 1e-6, quaternions to 1e-7, fov and distances to 1e-5.
 * @param {*} b
 * @returns {BakedCamera|null}
 */
export function cleanBakedCamera(b) {
  if (!b || typeof b !== 'object' || Array.isArray(b)) return null;
  const { count, fps, position, quaternion, fov, targetDistance, targetDistances } = b;
  if (!Number.isInteger(count) || count < 1 || count > 200000 || !finite(fps) || fps <= 0) return null;
  const ok = (a, n) => Array.isArray(a) && a.length === count * n && a.every(finite);
  if (!ok(position, 3) || !ok(quaternion, 4) || !ok(fov, 1)) return null;
  const out = {
    name: String(b.name ?? 'Imported camera').slice(0, 120), fps, count, position: frozenRounded(position, 1e6), quaternion: frozenRounded(quaternion, 1e7), fov: frozenRounded(fov, 1e5),
    targetDistance: finite(targetDistance) && targetDistance > 0 ? targetDistance : 10,
  };
  if (ok(targetDistances, 1) && targetDistances.every((d) => d > 0)) out.targetDistances = frozenRounded(targetDistances, 1e5);
  return Object.freeze(out);
}

/**
 * Validate the exchange settings; missing or bad values fall back to the defaults.
 * @param {*} e
 * @returns {CameraExchange}
 */
export function cleanExchange(e) {
  const pos = (v, lo, hi, d) => (finite(v) && v >= lo && v <= hi ? v : d);
  const o = e && Array.isArray(e.originMetres) && e.originMetres.length === 3 && e.originMetres.every(finite) ? e.originMetres.slice() : [0, 0, 0];
  return { metresPerUnit: pos(e?.metresPerUnit, 1e-6, 1e6, 1), originMetres: o, sensorHeight: pos(e?.sensorHeight, 1, 200, 20.25) };
}

/**
 * Aim data (target and roll) that makes `applyPose` rebuild exactly this camera orientation.
 * @param {number[]} position
 * @param {number[]} quaternion [x,y,z,w]
 * @param {number} distance how far in front of the camera the target sits
 * @returns {{position:number[], target:number[], roll:number}} roll in degrees
 */
export function aimFromQuaternion(position, quaternion, distance) {
  const q = new THREE.Quaternion().fromArray(quaternion).normalize();
  const f = new THREE.Vector3(0, 0, -1).applyQuaternion(q);
  const u = new THREE.Vector3(0, 1, 0).applyQuaternion(q);
  const ref = Math.abs(f.y) > 0.9999 ? new THREE.Vector3(0, 0, Math.sign(f.y)) : new THREE.Vector3(0, 1, 0);
  ref.addScaledVector(f, -ref.dot(f)).normalize();
  const roll = Math.atan2(u.dot(new THREE.Vector3().crossVectors(f, ref)), u.dot(ref)) / D2R;
  const target = new THREE.Vector3().fromArray(position).addScaledVector(f, distance).toArray();
  return { position: position.slice(), target, roll };
}

const _qa = new THREE.Quaternion();
const _qb = new THREE.Quaternion();

/**
 * Pose of a baked camera at time t (seconds from its first frame).
 * @param {BakedCamera} b
 * @param {number} t
 * @returns {CameraPose}
 */
export function evaluateBaked(b, t) {
  const x = clamp(t * b.fps, 0, b.count - 1);
  const i = Math.min(Math.floor(x), b.count - 1), j = Math.min(i + 1, b.count - 1), u = x - i;
  const position = [0, 1, 2].map((n) => b.position[i * 3 + n] + (b.position[j * 3 + n] - b.position[i * 3 + n]) * u);
  _qa.fromArray(b.quaternion, i * 4);
  _qb.fromArray(b.quaternion, j * 4);
  if (_qa.dot(_qb) < 0) { _qb.x = -_qb.x; _qb.y = -_qb.y; _qb.z = -_qb.z; _qb.w = -_qb.w; }
  _qa.slerp(_qb, u);
  const dist = b.targetDistances ? b.targetDistances[i] + (b.targetDistances[j] - b.targetDistances[i]) * u : b.targetDistance;
  const aim = aimFromQuaternion(position, _qa.toArray(), dist);
  return { position, target: aim.target, fov: b.fov[i] + (b.fov[j] - b.fov[i]) * u, roll: aim.roll };
}

/**
 * Approximate camera keys from a baked camera: one key about every `step` frames plus the last frame.
 * @param {BakedCamera} b
 * @param {number} [maxKeys]
 * @returns {import('./schema.js').CameraKey[]}
 */
export function bakedToKeys(b, maxKeys = 30) {
  const step = Math.max(1, Math.ceil((b.count - 1) / (maxKeys - 1)));
  const frames = [];
  for (let f = 0; f < b.count - 1; f += step) frames.push(f);
  frames.push(b.count - 1);
  return frames.map((f) => {
    const p = evaluateBaked(b, f / b.fps);
    return { t: f / b.fps, position: p.position, target: p.target, fov: p.fov, roll: p.roll, interp: 'bezier', ease: 'linear' };
  });
}
