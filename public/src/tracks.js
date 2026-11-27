import { ease } from './easing.js';

/**
 * @typedef {Object} TrackKey
 * @property {number} t time in seconds
 * @property {number|number[]|string} v value (number, vector, or '#rrggbb' for colour tracks)
 * @property {'linear'|'smooth'|'step'|'bezier'} [interp] interpolation of the segment that STARTS at this key
 * @property {string|number[]} [ease] optional temporal easing (name or [x1,y1,x2,y2]) for the segment
 */

/** Parse '#rgb' / '#rrggbb' / 0xrrggbb / [r,g,b] into sRGB [r,g,b] 0..1. */
export function parseColor(c) {
  if (Array.isArray(c)) return c.slice(0, 3);
  if (typeof c === 'number') return [((c >> 16) & 255) / 255, ((c >> 8) & 255) / 255, (c & 255) / 255];
  let s = String(c || '#ffffff').replace('#', '');
  if (s.length === 3) s = s.split('').map((x) => x + x).join('');
  const n = parseInt(s, 16);
  return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
}

const asVec = (v) => (Array.isArray(v) ? v : [v]);
const lerpVec = (a, b, u) => a.map((x, i) => x + (b[i] - x) * u);

/**
 * Cubic bezier control points for the segment i -> i+1 using Catmull-Rom
 * (time-aware) auto tangents. `tout` / `tin` are optional explicit control
 * offsets (relative to the end points) that override the auto tangents.
 * @param {number[][]} vals key values
 * @param {number[]} times key times
 * @param {number} i segment start index
 * @param {number[]} [tout] offset of control 1 from vals[i]
 * @param {number[]} [tin] offset of control 2 from vals[i+1]
 * @returns {number[][]} four control points
 */
export function bezierControls(vals, times, i, tout, tin) {
  const n = vals.length;
  const dt = times[i + 1] - times[i];
  const tangent = (k) => {
    const a = Math.max(0, k - 1), b = Math.min(n - 1, k + 1);
    const span = times[b] - times[a] || 1;
    return vals[k].map((_, c) => (vals[b][c] - vals[a][c]) / span);
  };
  const m0 = tangent(i), m1 = tangent(i + 1);
  const c1 = tout ? vals[i].map((x, c) => x + tout[c]) : vals[i].map((x, c) => x + (m0[c] * dt) / 3);
  const c2 = tin ? vals[i + 1].map((x, c) => x + tin[c]) : vals[i + 1].map((x, c) => x - (m1[c] * dt) / 3);
  return [vals[i], c1, c2, vals[i + 1]];
}

/** Evaluate cubic bezier points at u in [0,1]. */
export function evalBezier(c, u) {
  const v = 1 - u;
  const w0 = v * v * v, w1 = 3 * v * v * u, w2 = 3 * v * u * u, w3 = u * u * u;
  return c[0].map((_, k) => w0 * c[0][k] + w1 * c[1][k] + w2 * c[2][k] + w3 * c[3][k]);
}

/**
 * Sample a keyframe track at time t. Holds first/last value outside the range.
 * @param {TrackKey[]} keys sorted by t
 * @param {number} t seconds
 * @param {number|number[]|string} fallback value if the track is empty
 * @param {boolean} [color] treat values as colours (returns sRGB [r,g,b])
 * @returns {number|number[]} number for scalar tracks, array otherwise
 */
export function sampleTrack(keys, t, fallback, color = false) {
  if (!keys || !keys.length) return color ? parseColor(fallback) : fallback;
  const conv = (v) => (color ? parseColor(v) : v);
  const scalar = !color && !Array.isArray(keys[0].v);
  const out = (v) => (scalar ? v[0] : v);
  if (t <= keys[0].t) return conv(keys[0].v);
  const last = keys.length - 1;
  if (t >= keys[last].t) return conv(keys[last].v);
  let i = 0;
  while (keys[i + 1].t <= t) i++;
  const a = keys[i], b = keys[i + 1];
  const va = asVec(conv(a.v)), vb = asVec(conv(b.v));
  if (a.interp === 'step') return out(va);
  let u = (t - a.t) / (b.t - a.t);
  if (a.ease) u = ease(a.ease, u);
  else if (a.interp === 'smooth') u = u * u * (3 - 2 * u);
  if (a.interp === 'bezier' && keys.length > 2) {
    const vals = new Array(keys.length), times = new Array(keys.length);
    for (let k = Math.max(0, i - 1); k <= Math.min(last, i + 2); k++) { vals[k] = asVec(conv(keys[k].v)); times[k] = keys[k].t; }
    return out(evalBezier(bezierControls(vals, times, i), u));
  }
  return out(lerpVec(va, vb, u));
}
