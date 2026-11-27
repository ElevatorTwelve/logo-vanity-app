import * as THREE from 'three';
import { ease, reverseEase, exitEaseName } from './easing.js';
import { clamp, hashString, mulberry32 } from './util.js';

/**
 * @typedef {Object} PartState
 * @property {number[]} [position] offset from the rest position (world units)
 * @property {number[]} [rotation] euler XYZ radians about the part pivot
 * @property {number|number[]} [scale] uniform or per-axis scale about the pivot
 * @property {number} [opacity] 0..1
 * @property {number} [materialMix] 0..1 emissive flash (warm white) added on top of the material
 * @property {number} [emissiveScale] multiplier on the material's emissiveIntensity (1 = unchanged); drives glow, flicker and cooling
 * @property {'whole'|'shards'} [mode] 'shards' shows the pre-fractured pieces (styles with `fracture`)
 */

/**
 * @typedef {Object} AnimationStyle
 * @property {string} name human readable
 * @property {Object} defaults default `params`
 * @property {(part:import('./geometry.js').PartInfo, index:number, count:number, t:number, duration:number, params:Object, rng:()=>number, env?:Object)=>PartState} evaluate
 *   pure function. `t` is seconds since THIS part's animation start (negative before it begins); index is the part's
 *   reading-order index, `rng` a fresh seeded generator (same sequence every call). `env` = { camera:{position,target,fov,near} }
 *   is the shot camera at the current time, for camera-relative motion (may be undefined in tests). The engine expresses it in
 *   the local frame the part's offset is applied in (the part's parent node, below its group and user transform), so an offset
 *   along the view axis lands on the world view axis however the part or its groups are rotated, scaled or moved.
 * @property {Function} [evaluateOut] optional exit-specific evaluate (same signature); without it the exit plays `evaluate` reversed in time
 * @property {string[]} [keyable] names of the numeric `defaults` that are continuous amounts read every frame: these can carry key tracks (`animation.paramTracks`).
 *   Timing, counts and thresholds (`fade`, `rate`, `count`, `bounces`, `height`, `healAt`, ...) are left out: they shape the curve itself, so changing them mid-shot has no clear meaning.
 * @property {Object<string,string[]>} [options] allowed values of string parameters that are not easings (drives the select in the UI)
 * @property {(params:Object)=>{count:number,bevelScale?:number}} [fracture] request pre-fractured shards per part
 * @property {(shard:{index:number,count:number,offset:number[],dist:number}, part:import('./geometry.js').PartInfo, index:number, count:number, t:number, duration:number, params:Object, rng:()=>number)=>PartState} [evaluateShard]
 *   per-shard state, relative to the shard's rest pose; shard.offset = shard centroid relative to the part pivot
 * @property {(part:import('./geometry.js').PartInfo, index:number, count:number, t:number, duration:number, params:Object)=>number} [impulse]
 *   camera shake impulse 0..1 contributed by this part at local time t
 */

/** @type {Map<string,AnimationStyle>} */
const REGISTRY = new Map();

/**
 * Register an animation style.
 * @param {string} id
 * @param {AnimationStyle} style
 */
export function registerAnimation(id, style) {
  REGISTRY.set(id, style);
}

/** @param {string} id @returns {AnimationStyle|undefined} */
export const getAnimation = (id) => REGISTRY.get(id);

/** @returns {{id:string,name:string,defaults:Object,options:Object<string,string[]>,keyable:string[]}[]} all registered styles */
export const listAnimations = () => [...REGISTRY].map(([id, s]) => ({ id, name: s.name, defaults: s.defaults, options: s.options || {}, keyable: s.keyable || [] }));

const _v = new THREE.Vector3();
const _e = new THREE.Euler();
const _qq = new THREE.Quaternion();

/**
 * Offset that makes a part move as if rigidly attached to a group rotated/scaled about the logo origin.
 * @param {import('./geometry.js').PartInfo} part
 * @param {number[]} euler rotation radians
 * @param {number} scale uniform scale
 * @returns {number[]} position delta to add
 */
export function groupOffset(part, euler, scale = 1) {
  const [cx, cy, cz] = part.center;
  _v.set(cx, cy, cz);
  _qq.setFromEuler(_e.set(euler[0], euler[1], euler[2], 'XYZ'));
  _v.applyQuaternion(_qq).multiplyScalar(scale);
  return [_v.x - cx, _v.y - cy, _v.z - cz];
}

const DEFAULT_CAMERA = { position: [0, 0, 14], target: [0, 0, 0], near: 0.1 };
const Z_DIRECTIONS = ['default', 'from-front', 'from-back'];
const _f = new THREE.Vector3();

/** View axis and the part's depth along it: { f:Vector3 (unit, camera to target), depth, r (part radius) }. */
function viewInfo(part, env) {
  const cam = env?.camera || DEFAULT_CAMERA;
  _f.fromArray(cam.target).sub(_v.fromArray(cam.position));
  if (_f.lengthSq() < 1e-12) _f.set(0, 0, -1);
  _f.normalize();
  const depth = _v.fromArray(part.center).sub(_qv.fromArray(cam.position)).dot(_f);
  return { f: _f, depth, r: Math.hypot(part.bbox.size[0], part.bbox.size[1], part.bbox.size[2]) / 2, near: cam.near ?? 0.1 };
}
const _qv = new THREE.Vector3();

/** Offset that puts the part just behind the camera lens along the view axis. */
function behindCamera(part, env) {
  const { f, depth, r, near } = viewInfo(part, env);
  const k = -(depth + r + near + 1);
  return [f.x * k, f.y * k, f.z * k];
}

/**
 * Start offset for a style `direction` param. 'from-front' = from behind the camera, 'from-back' = from deep in the scene
 * along the view axis; anything else keeps the style's own `base` offset.
 */
function startOffset(direction, base, part, env, deep) {
  if (direction === 'from-front') return behindCamera(part, env);
  if (direction === 'from-back') {
    const { f } = viewInfo(part, env);
    return [f.x * deep, f.y * deep, f.z * deep];
  }
  return base;
}

/**
 * Opacity factor 0..1 that fades a part out as it nears the camera lens, so it never pops through the near plane.
 * @param {Object} part
 * @param {Object} env
 * @param {number[]} offset current position offset from the rest pose
 * @param {number} span fraction of the rest distance over which the fade runs
 */
function lensFade(part, env, offset, span = 0.3) {
  const { f, depth, r, near } = viewInfo(part, env);
  const cur = depth + f.x * offset[0] + f.y * offset[1] + f.z * offset[2];
  const lo = r + near + 0.2;
  return ease('smooth', (cur - lo) / Math.max(1, span * depth));
}
const fadeFront = (direction, part, env, offset, span) => (direction === 'from-front' ? lensFade(part, env, offset, span) : 1);

const prog = (t, d) => clamp(t / Math.max(1e-6, d), 0, 1);
const randDir = (rng) => {
  const z = rng() * 2 - 1, a = rng() * Math.PI * 2, r = Math.sqrt(1 - z * z);
  return [r * Math.cos(a), r * Math.sin(a), z];
};
const add = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];

registerAnimation('none', {
  name: 'None',
  defaults: {},
  evaluate: () => ({}),
});

registerAnimation('unit-arrive', {
  name: 'Unit Arrive',
  defaults: { distance: 10, startScale: 0.9, yaw: 0.22, pitch: 0.05, ease: 'out-expo', fade: 0.3, direction: 'default' },
  keyable: ['distance', 'startScale', 'yaw', 'pitch'],
  options: { direction: Z_DIRECTIONS },
  evaluate(part, i, n, t, d, p, rng, env) {
    const e = ease(p.ease, prog(t, d));
    const rot = [p.pitch * (1 - e), p.yaw * (1 - e), 0];
    const s = p.startScale + (1 - p.startScale) * e;
    const off = groupOffset(part, rot, s);
    const start = startOffset(p.direction, [0, 0, -p.distance], part, env, p.distance);
    const position = add(off, start.map((v) => v * (1 - e)));
    return { position, rotation: rot, scale: s, opacity: ease('smooth', prog(t, d * p.fade)) * fadeFront(p.direction, part, env, position) };
  },
});

registerAnimation('assemble-fly-in', {
  name: 'Assemble Fly-In',
  defaults: { radius: 16, spin: 3.2, overshoot: 1.9, ease: 'out-back', fade: 0.25, depthBias: 0.6, flash: 0 },
  keyable: ['radius', 'spin', 'overshoot', 'depthBias', 'flash'],
  evaluate(part, i, n, t, d, p, rng) {
    const dir = randDir(rng);
    const r = p.radius * (0.55 + rng() * 0.6);
    const start = [dir[0] * r, dir[1] * r * 0.7, Math.abs(dir[2]) * r * p.depthBias + r * 0.15];
    const rot0 = [(rng() - 0.5) * p.spin, (rng() - 0.5) * p.spin, (rng() - 0.5) * p.spin];
    const u = prog(t, d);
    const e = ease(p.ease, u, p.overshoot);
    const er = ease('out-expo', u);
    return {
      position: start.map((v) => v * (1 - e)),
      rotation: rot0.map((v) => v * (1 - er)),
      scale: 1,
      opacity: ease('smooth', prog(t, d * p.fade)),
      materialMix: Math.max(0, 1 - Math.abs(u - 0.88) / 0.1) * p.flash,
    };
  },
});
registerAnimation('shatter-assemble', {
  name: 'Shatter Assemble',
  defaults: { count: 16, radius: 9, tumble: 5.5, delaySpread: 0.4, ease: 'out-expo', overshoot: 1.12, healAt: 1 },
  keyable: ['radius', 'tumble', 'overshoot'],
  fracture: (p) => ({ count: p.count }),
  evaluate(part, i, n, t, d, p) {
    return { mode: t >= d * p.healAt ? 'whole' : 'shards', opacity: t < 0 ? 0 : 1 };
  },
  evaluateShard(shard, part, i, n, t, d, p, rng) {
    const dir = randDir(rng);
    const outward = Math.hypot(shard.offset[0], shard.offset[1]) || 1;
    const radial = [shard.offset[0] / outward, shard.offset[1] / outward];
    const dist = p.radius * (0.35 + rng() * 0.9);
    const start = [
      (radial[0] * 0.5 + dir[0]) * dist,
      (radial[1] * 0.5 + dir[1]) * dist,
      (Math.abs(dir[2]) * 0.8 + 0.25) * dist,
    ];
    const tum = [(rng() - 0.5) * p.tumble, (rng() - 0.5) * p.tumble, (rng() - 0.5) * p.tumble];
    const spread = clamp(p.delaySpread, 0, 0.95);
    const delay = rng() * spread;
    const u = clamp((prog(t, d) - delay) / (1 - spread), 0, 1);
    const e = ease('out-back', ease('out-expo', u), (p.overshoot - 1) * 8);
    const er = ease('out-expo', u);
    return {
      position: start.map((v) => v * (1 - e)),
      rotation: tum.map((v) => v * (1 - er)),
      scale: 1,
      opacity: ease('smooth', prog(t - delay * d * 0.2, d * 0.12)),
    };
  },
});

registerAnimation('slow-reveal', {
  name: 'Slow Reveal',
  defaults: { fade: 0.7, drift: 0.5, startScale: 0.985, ease: 'smooth' },
  keyable: ['drift', 'startScale'],
  evaluate(part, i, n, t, d, p) {
    const u = prog(t, d);
    const e = ease(p.ease, u);
    const s = p.startScale + (1 - p.startScale) * e;
    return { position: add(groupOffset(part, [0, 0, 0], s), [0, 0, -p.drift * (1 - e)]), scale: s, opacity: ease('smooth', prog(t, d * p.fade)) };
  },
});

registerAnimation('rise-from-below', {
  name: 'Rise From Below',
  defaults: { distance: 7, tilt: 0.45, ease: 'out-expo', fade: 0.35, heatFrom: 1, heatTo: 1, heatTime: 3 },
  keyable: ['distance', 'tilt', 'heatFrom', 'heatTo'],
  evaluate(part, i, n, t, d, p) {
    const e = ease(p.ease, prog(t, d));
    return {
      position: [0, -p.distance * (1 - e), 0], rotation: [p.tilt * (1 - e), 0, 0], scale: 1, opacity: ease('smooth', prog(t, d * p.fade)),
      emissiveScale: p.heatFrom + (p.heatTo - p.heatFrom) * ease('smooth', prog(t, p.heatTime)),
    };
  },
});

registerAnimation('spin-lock', {
  name: 'Spin Lock',
  defaults: { turns: 1, overshoot: 0.9, pop: 0.9, fade: 0.2 },
  keyable: ['turns', 'overshoot', 'pop'],
  evaluate(part, i, n, t, d, p) {
    const u = prog(t, d);
    const e = ease('out-back', ease('out-expo', u), p.overshoot);
    return {
      position: [0, 0, Math.sin(Math.PI * Math.min(1, u * 1.15)) * p.pop],
      rotation: [0, Math.PI * 2 * p.turns * (1 - e), 0],
      scale: 1,
      opacity: ease('smooth', prog(t, d * p.fade)),
    };
  },
});

/** Time-parametrised drop with restitution bounces; returns { y, impactTime }. */
function dropCurve(t, d, p) {
  let sum = 0;
  for (let k = 1; k <= p.bounces; k++) sum += p.restitution ** k;
  const tf = d / (1 + 2 * sum);
  const g = (2 * p.height) / (tf * tf);
  const v = g * tf;
  if (t <= 0) return { y: p.height, tf };
  if (t < tf) return { y: p.height - 0.5 * g * t * t, tf };
  let tau = t - tf;
  for (let k = 1; k <= p.bounces; k++) {
    const vk = v * p.restitution ** k;
    const flight = (2 * vk) / g;
    if (tau < flight) return { y: vk * tau - 0.5 * g * tau * tau, tf };
    tau -= flight;
  }
  return { y: 0, tf };
}

registerAnimation('drop-impact', {
  name: 'Drop Impact',
  defaults: { height: 11, restitution: 0.22, bounces: 2, shake: 1 },
  keyable: ['shake'],
  evaluate(part, i, n, t, d, p) {
    const { y, tf } = dropCurve(t, d, p);
    const settle = Math.max(0, 1 - Math.max(0, t - tf) / 0.5);
    return {
      position: [0, y, 0],
      rotation: [0, 0, Math.sin((t - tf) * 22) * 0.012 * settle * (i % 2 ? 1 : -1)],
      scale: 1,
      opacity: t <= 0 ? 0 : 1,
    };
  },
  impulse(part, i, n, t, d, p) {
    const { tf } = dropCurve(0.001, d, p);
    const since = t - tf;
    return since < 0 ? 0 : (p.shake / Math.sqrt(n)) * Math.exp(-since / 0.22);
  },
});

/** Cheap deterministic hash in [0,1) of two integers. */
const hash01 = (a, b) => {
  let h = Math.imul(a | 0, 374761393) + Math.imul(b | 0, 668265263);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
};

registerAnimation('flip-up', {
  name: 'Flip Up',
  defaults: { angle: 1.5708, overshoot: 1.1, ease: 'out-back', fade: 0.1 },
  keyable: ['angle', 'overshoot'],
  evaluate(part, i, n, t, d, p) {
    const a = -p.angle * (1 - ease(p.ease, prog(t, d), p.overshoot));
    const hy = part.bbox.size[1] / 2;
    return {
      position: [0, hy * (Math.cos(a) - 1), hy * Math.sin(a)],
      rotation: [a, 0, 0],
      scale: 1,
      opacity: ease('smooth', prog(t, d * p.fade)),
    };
  },
});

registerAnimation('pop-bounce', {
  name: 'Pop Bounce',
  defaults: { overshoot: 2.4, hop: 0.9, wobble: 0.12, ease: 'out-back' },
  keyable: ['overshoot', 'hop', 'wobble'],
  evaluate(part, i, n, t, d, p) {
    const u = prog(t, d);
    const s = Math.max(1e-3, ease(p.ease, u, p.overshoot));
    const side = i % 2 ? 1 : -1;
    return {
      position: [0, Math.sin(Math.PI * u) * p.hop * (1 - u), 0],
      rotation: [0, 0, side * Math.sin(u * Math.PI * 2) * p.wobble * (1 - u)],
      scale: s,
      opacity: t <= 0 ? 0 : 1,
    };
  },
});

registerAnimation('drift-converge', {
  name: 'Drift Converge',
  defaults: { radius: 7, depth: 5, tumble: 1.5, bob: 0.45, ease: 'smoother', fade: 0.3 },
  keyable: ['radius', 'depth', 'tumble', 'bob'],
  evaluate(part, i, n, t, d, p, rng) {
    const dir = randDir(rng);
    const r = p.radius * (0.55 + rng() * 0.6);
    const start = [dir[0] * r, dir[1] * r * 0.6, dir[2] * p.depth];
    const tum = [(rng() - 0.5) * p.tumble, (rng() - 0.5) * p.tumble * 1.4, (rng() - 0.5) * p.tumble];
    const ph = [rng() * 6.28, rng() * 6.28, rng() * 6.28];
    const u = prog(t, d);
    const e = ease(p.ease, u);
    const k = (1 - e) * (1 - e);
    const bob = [Math.sin(t * 1.3 + ph[0]), Math.sin(t * 1.7 + ph[1]), Math.sin(t * 1.1 + ph[2])].map((v) => v * p.bob * k);
    return {
      position: start.map((v, c) => v * (1 - e) + bob[c]),
      rotation: tum.map((v) => v * (1 - e)),
      scale: 1,
      opacity: ease('smooth', prog(t, d * p.fade)),
    };
  },
});

registerAnimation('flicker-in', {
  name: 'Flicker In',
  defaults: { rate: 16, mode: 'both', dim: 0.05, surge: 1.7, settle: 0.8, startOn: 0.12 },
  keyable: ['dim', 'surge'],
  evaluate(part, i, n, t, d, p) {
    const seed = hashString(part.id);
    const on = (k) => {
      if (k / p.rate >= d * p.settle) return true;
      return hash01(seed, k) < p.startOn + (1 - p.startOn) * ((k / p.rate) / (d * p.settle)) ** 1.4;
    };
    const k = Math.floor(t * p.rate);
    const lit = t >= 0 && (t >= d * p.settle || on(k));
    const surging = lit && t < d * p.settle && !on(k - 1);
    const glow = lit ? (surging ? p.surge : 1) : p.dim;
    return { opacity: p.mode === 'emissive' || lit ? 1 : 0, emissiveScale: p.mode === 'opacity' ? 1 : glow };
  },
});

registerAnimation('slice-wipe', {
  name: 'Slice Wipe',
  defaults: { dx: 0, dy: 0, dz: -12, skew: 0, ease: 'out-expo', fade: 0.2, direction: 'default' },
  keyable: ['dx', 'dy', 'dz', 'skew'],
  options: { direction: Z_DIRECTIONS },
  evaluate(part, i, n, t, d, p, rng, env) {
    const e = ease(p.ease, prog(t, d));
    const start = startOffset(p.direction, [p.dx, p.dy, p.dz], part, env, Math.abs(p.dz) || 12);
    const position = start.map((v) => v * (1 - e));
    return {
      position,
      rotation: [0, p.skew * (1 - e), 0],
      scale: 1,
      opacity: ease('smooth', prog(t, d * p.fade)) * fadeFront(p.direction, part, env, position),
    };
  },
});

registerAnimation('orbit-swarm', {
  name: 'Orbit Swarm',
  defaults: { spread: 0.9, turns: 1.1, tilt: 0.6, ease: 'in-out-cubic', fade: 0.25 },
  keyable: ['spread', 'turns', 'tilt'],
  evaluate(part, i, n, t, d, p, rng) {
    const e = ease(p.ease, prog(t, d));
    const k = 1 - e;
    const turns = p.turns * (0.75 + rng() * 0.5);
    const rot = [(rng() - 0.5) * 2 * p.tilt * k, Math.PI * 2 * turns * k, 0];
    const off = groupOffset(part, rot, 1 + p.spread * k * k);
    return { position: off, rotation: rot, scale: 1, opacity: ease('smooth', prog(t, d * p.fade)) };
  },
});

registerAnimation('extrude-grow', {
  name: 'Extrude Grow',
  defaults: { from: 0.02, ease: 'out-expo', fade: 0.15 },
  keyable: ['from'],
  evaluate(part, i, n, t, d, p) {
    const s = p.from + (1 - p.from) * ease(p.ease, prog(t, d));
    return {
      position: [0, 0, -(1 - s) * part.bbox.size[2] / 2],
      scale: [1, 1, s],
      opacity: ease('smooth', prog(t, d * p.fade)),
    };
  },
});

/** Normalised time of the slam impact inside a slam-in part animation. */
const SLAM_HIT = 0.55;

registerAnimation('slam-in', {
  name: 'Slam In',
  defaults: { distance: 16, rebound: 0.5, shake: 0.8, ease: 'in-cubic', direction: 'default' },
  keyable: ['distance', 'rebound', 'shake'],
  options: { direction: Z_DIRECTIONS },
  evaluate(part, i, n, t, d, p, rng, env) {
    const u = prog(t, d);
    const fall = u < SLAM_HIT;
    const tau = (u - SLAM_HIT) / (1 - SLAM_HIT);
    if (p.direction === 'default' || !fall) {
      const z = fall ? p.distance * (1 - ease(p.ease, u / SLAM_HIT)) : p.rebound * Math.sin(Math.PI * tau) * (1 - tau);
      return { position: [0, 0, z], scale: 1, opacity: t <= 0 ? 0 : 1 };
    }
    const start = startOffset(p.direction, [0, 0, p.distance], part, env, p.distance);
    const position = start.map((v) => v * (1 - ease(p.ease, u / SLAM_HIT)));
    return { position, scale: 1, opacity: t <= 0 ? 0 : fadeFront(p.direction, part, env, position, 0.15) };
  },
  impulse(part, i, n, t, d, p) {
    const since = t - d * SLAM_HIT;
    return since < 0 ? 0 : (p.shake / Math.sqrt(n)) * Math.exp(-since / 0.2);
  },
});

registerAnimation('tracking-z', {
  name: 'Tracking Z',
  defaults: { spread: 0.7, ease: 'out-quart', fade: 0.3, tumble: 0 },
  keyable: ['spread', 'tumble'],
  evaluate(part, i, n, t, d, p, rng, env) {
    const u = prog(t, d);
    const e = ease(p.ease, u);
    const k = 1 - ease('smoother', u);
    const position = behindCamera(part, env).map((v) => v * (1 - e));
    position[0] += (part.normX - 0.5) * p.spread * k;
    return {
      position,
      rotation: [0, 0, p.tumble * (i % 2 ? 1 : -1) * (1 - e)],
      scale: 1,
      opacity: lensFade(part, env, position, p.fade),
    };
  },
});

registerAnimation('tracking-in', {
  name: 'Tracking In',
  defaults: { spread: 0.7, drift: 0.3, ease: 'smoother', fade: 0.6 },
  keyable: ['spread', 'drift'],
  evaluate(part, i, n, t, d, p) {
    const k = 1 - ease(p.ease, prog(t, d));
    return { position: [(part.normX - 0.5) * p.spread * k, 0, -p.drift * k], scale: 1, opacity: ease('smooth', prog(t, d * p.fade)) };
  },
});

const FLIPPED = new WeakMap();

/**
 * The exit version of a style: it plays in reverse (progress 0 = in place, 1 = gone), or through `evaluateOut` when the
 * style has one. Eases in `params.ease` are time-mirrored so the curve the user sees is the exit's own progress curve.
 * @param {AnimationStyle} style
 * @returns {AnimationStyle}
 */
export function exitStyle(style) {
  if (FLIPPED.has(style)) return FLIPPED.get(style);
  const flipped = new WeakMap();
  const flip = (p) => {
    if (!p || p.ease === undefined) return p;
    let f = flipped.get(p);
    if (!f) flipped.set(p, (f = { ...p, ease: reverseEase(p.ease) }));
    return f;
  };
  const out = {
    ...style,
    impulse: undefined,
    evaluate: style.evaluateOut || ((part, i, n, t, d, p, rng, env) => style.evaluate(part, i, n, d - t, d, flip(p), rng, env)),
    evaluateShard: style.evaluateShard && ((sh, part, i, n, t, d, p, rng) => style.evaluateShard(sh, part, i, n, d - t, d, flip(p), rng)),
  };
  FLIPPED.set(style, out);
  return out;
}

/** Default exit start: the last part finishes exactly at the end of the shot. */
export const defaultExitStart = (exit, shotDuration, count) => Math.max(0, shotDuration - exit.duration - exit.stagger * Math.max(0, count - 1));

/**
 * Reading-order ranks (0 = first) of parts for an exit `order`.
 * @param {{center:number[],normX:number}[]} parts
 * @param {'ltr'|'rtl'|'center-out'|'random'} order
 * @param {number|string} seed
 * @returns {number[]} rank per part index
 */
export function rankParts(parts, order, seed) {
  const idx = parts.map((_, i) => i);
  if (order === 'ltr') idx.sort((a, b) => parts[a].center[0] - parts[b].center[0]);
  else if (order === 'rtl') idx.sort((a, b) => parts[b].center[0] - parts[a].center[0]);
  else if (order === 'center-out') idx.sort((a, b) => Math.abs(parts[a].normX - 0.5) - Math.abs(parts[b].normX - 0.5));
  else {
    const r = mulberry32(hashString(`exit-order${seed}`));
    for (let i = idx.length - 1; i > 0; i--) { const j = Math.floor(r() * (i + 1)); [idx[i], idx[j]] = [idx[j], idx[i]]; }
  }
  const rank = new Array(idx.length);
  idx.forEach((partIndex, r) => { rank[partIndex] = r; });
  return rank;
}

/**
 * Parameters for an exit: style defaults, then the intro's params when the exit reuses the intro style (except `ease`),
 * then the exit's own. The ease defaults to the mirrored intro ease (out-quart in, in-quart out).
 */
export function exitParams(style, introParams, own) {
  const { ease: _ignored, ...inherited } = introParams || {};
  const base = { ...style.defaults, ...inherited };
  if (base.ease !== undefined) base.ease = exitEaseName(style.defaults.ease);
  return { ...base, ...own };
}
