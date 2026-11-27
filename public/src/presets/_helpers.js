/** Small shared helpers for preset builders: framing, stagger scaling, light tracks, per-part colour. */

import { mulberry32 } from '../util.js';

const D2R = Math.PI / 180;

/**
 * Camera distance at which the logo fills `fill` of the frame width of the output aspect and never more than
 * `fillH` of the frame height, so wide, square and tall logos keep margins in landscape, square and portrait frames.
 */
export function holdDistance(ctx, fov, fill = 0.62, fillH = 0.6) {
  const byWidth = ctx.fitDistance(fov, fill);
  const byHeight = ctx.height / fillH / (2 * Math.tan((fov * D2R) / 2));
  return Math.max(byWidth, byHeight);
}

/** Point on a horizontal orbit around the logo: yaw 0 = straight on, positive yaw = camera to the right. */
export const orbit = (dist, yawDeg, y = 0) => [Math.sin(yawDeg * D2R) * dist, y, Math.cos(yawDeg * D2R) * dist];

/**
 * Animation timing that keeps the whole reveal inside a fixed window however many parts there are.
 * Part i starts at `start + i * stagger` and the last part finishes at `start + span + duration`.
 * @param {{parts:any[]}} ctx
 * @param {{start:number, duration:number, span:number, maxStagger?:number}} o
 */
export function timing(ctx, { start, duration, span, maxStagger = 0.4 }) {
  const n = ctx.parts.length;
  return { start, duration, stagger: n > 1 ? Math.min(maxStagger, span / (n - 1)) : 0 };
}

/** A light that sweeps from `from` to `to` between t0 and t1, fading in and out (reflection travels across bevels). */
export function sweep({ id, type = 'area', color = '#ffffff', size = [2, 8], from, to, t0, t1, peak, aim = [0, 0, 0], castShadow = false }) {
  const mid = (t0 + t1) / 2;
  return {
    id, type, color, size, intensity: 0, position: from, target: aim, castShadow,
    tracks: {
      position: [{ t: t0, v: from, interp: 'smooth' }, { t: t1, v: to }],
      intensity: [{ t: t0, v: 0, interp: 'smooth' }, { t: mid, v: peak, interp: 'smooth' }, { t: t1, v: 0 }],
    },
  };
}

/** Hex colour helpers. */
export function hexToHsl(hex) {
  const n = parseInt(hex.replace('#', ''), 16);
  const r = ((n >> 16) & 255) / 255, g = ((n >> 8) & 255) / 255, b = (n & 255) / 255;
  const max = Math.max(r, g, b), min = Math.min(r, g, b), l = (max + min) / 2;
  if (max === min) return [0, 0, l];
  const d = max - min, s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  const h = max === r ? (g - b) / d + (g < b ? 6 : 0) : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return [h / 6, s, l];
}

export function hslToHex(h, s, l) {
  const f = (n) => {
    const k = (n + h * 12) % 12;
    const a = s * Math.min(l, 1 - l);
    return Math.round(255 * (l - a * Math.max(-1, Math.min(k - 3, 9 - k, 1))));
  };
  return '#' + [f(0), f(8), f(4)].map((v) => v.toString(16).padStart(2, '0')).join('');
}

/** Hue of a logo colour pushed to a given saturation/lightness; near-greys fall back to `fallbackHue`. */
export function recolor(hex, s, l, fallbackHue = 0.55) {
  const [h, sat] = hexToHsl(hex);
  return hslToHex(sat < 0.12 ? fallbackHue : h, s, l);
}

/**
 * Per-part material overrides. `slots` maps slot name -> {base, overrides}; `colorFn(part, index)` returns the
 * colour applied to the chosen `colorSlots` of that part.
 */
export function colorParts(ctx, slots, colorFn, colorSlots = Object.keys(slots)) {
  const byPart = {};
  ctx.parts.forEach((part, i) => {
    const c = colorFn(part, i);
    byPart[part.id] = {};
    for (const [slot, def] of Object.entries(slots)) {
      byPart[part.id][slot] = colorSlots.includes(slot) ? { base: def.base, overrides: { ...(def.overrides || {}), color: c } } : def;
    }
  });
  return byPart;
}

/** Evenly spaced palette lookup. */
export const cycle = (palette) => (_part, i) => palette[i % palette.length];

/** Seeded flicker track: random intensity steps around `base` (+-`amp`) between t0 and t1, ending exactly on `base`. */
export function flickerTrack(base, amp, t0, t1, seed, step = 0.11) {
  const r = mulberry32(seed);
  const keys = [];
  for (let t = t0; t < t1 - step; t += step) keys.push({ t: +t.toFixed(3), v: +(base * (1 + (r() * 2 - 1) * amp)).toFixed(2), interp: 'linear' });
  keys.push({ t: t1, v: base });
  return keys;
}

/** Light-turn-on track: off until t, ramps to `v` over `ramp` seconds. */
export const switchOn = (t, v, ramp = 0.35) => [{ t: Math.max(0, t - 0.01), v: 0, interp: 'smooth' }, { t: t + ramp, v }];
