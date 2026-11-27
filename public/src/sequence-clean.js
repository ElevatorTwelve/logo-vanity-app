/**
 * Sanitisers for untrusted Sequence data (project files, presets, pasted JSON): every round-2 field that feeds the renderer is
 * reduced to finite numbers / known strings here, so a hand-edited file can never put NaN into a camera, a light or a material.
 */
import { isSafeKey } from './scene-graph.js';

const INTERPS = new Set(['linear', 'smooth', 'step', 'bezier']);
const QUALITIES = new Set(['low', 'medium', 'high']);
const finite = (v) => typeof v === 'number' && Number.isFinite(v);
const finiteVec = (v, n) => Array.isArray(v) && v.length === n && v.every(finite);
const HEX = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i;
const NAMED_EASE = /^[\w-]{1,40}$/;

/**
 * A clean, time-sorted copy of a keyframe track: keys with a finite `t` and a value of the right kind (`'scalar'`, `'color'` or a vector length).
 * @param {unknown} keys
 * @param {'scalar'|'color'|number} kind
 * @returns {import('./tracks.js').TrackKey[]}
 */
export function cleanTrack(keys, kind = 'scalar') {
  if (!Array.isArray(keys)) return [];
  const out = [];
  for (const k of keys) {
    if (!k || typeof k !== 'object' || !finite(k.t)) continue;
    let v;
    if (kind === 'scalar') v = finite(k.v) ? k.v : undefined;
    else if (kind === 'color') v = typeof k.v === 'string' && HEX.test(k.v) ? k.v : undefined;
    else v = finiteVec(k.v, kind) ? k.v.slice() : undefined;
    if (v === undefined) continue;
    const key = { t: k.t, v };
    if (INTERPS.has(k.interp)) key.interp = k.interp;
    if (typeof k.ease === 'string' && NAMED_EASE.test(k.ease)) key.ease = k.ease;
    else if (finiteVec(k.ease, 4)) key.ease = k.ease.slice();
    out.push(key);
  }
  return out.sort((a, b) => a.t - b.t);
}

/** `camera.follow`: `{id, offset:[x,y,z]}` with a safe object id and finite offsets, or null. */
export function cleanFollow(f) {
  if (!f || typeof f !== 'object' || !isSafeKey(f.id)) return null;
  const offset = [0, 1, 2].map((i) => (Array.isArray(f.offset) && finite(f.offset[i]) ? f.offset[i] : 0));
  return { id: f.id, offset };
}

/** `emission`: `{enabled, quality, strength}` with the allowed quality names and a finite strength >= 0. */
export function cleanEmission(e) {
  return {
    enabled: e?.enabled === true,
    quality: QUALITIES.has(e?.quality) ? e.quality : 'medium',
    strength: finite(e?.strength) ? Math.max(0, e.strength) : 1,
  };
}

const EMISSION_RANGES = { glow: [0, 20], glowRadius: [0, 1], flicker: [0, 1], flickerRate: [0.01, 60], pulse: [0, 1], pulseRate: [0, 30] };

/** Material override emission controls: out-of-type values are removed (the default applies), numbers are clamped. Mutates `overrides`. */
export function cleanEmissionOverrides(overrides) {
  for (const [k, [lo, hi]] of Object.entries(EMISSION_RANGES)) {
    if (overrides[k] === undefined) continue;
    if (finite(overrides[k])) overrides[k] = Math.min(hi, Math.max(lo, overrides[k]));
    else delete overrides[k];
  }
  if (overrides.emitLight !== undefined && typeof overrides.emitLight !== 'boolean') delete overrides.emitLight;
  return overrides;
}
