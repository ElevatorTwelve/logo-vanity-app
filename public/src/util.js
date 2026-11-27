/** Deep-merge plain objects; arrays and primitives in `over` replace those in `base`. Returns `base` mutated. */
export function deepMerge(base, over) {
  if (!over || typeof over !== 'object') return base;
  for (const k of Object.keys(over)) {
    if (k === '__proto__' || k === 'constructor' || k === 'prototype') continue;
    const v = over[k];
    if (v && typeof v === 'object' && !Array.isArray(v) && base[k] && typeof base[k] === 'object' && !Array.isArray(base[k])) {
      deepMerge(base[k], v);
    } else base[k] = v;
  }
  return base;
}

/** Deterministic 32-bit string hash. */
export function hashString(s) {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); }
  return h >>> 0;
}

/** Seeded PRNG (mulberry32). Returns a function producing floats in [0,1). */
export function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Smooth seeded 1-D value noise in [-1,1]. */
export function noise1(seed, x) {
  const i = Math.floor(x), f = x - i;
  const h = (n) => {
    let a = (Math.imul(n | 0, 374761393) + Math.imul(seed | 0, 668265263)) | 0;
    a = Math.imul(a ^ (a >>> 13), 1274126177);
    return (((a ^ (a >>> 16)) >>> 0) / 4294967296) * 2 - 1;
  };
  const u = f * f * f * (f * (f * 6 - 15) + 10);
  return h(i) * (1 - u) + h(i + 1) * u;
}

export const clamp = (x, a, b) => Math.min(b, Math.max(a, x));
export const lerp = (a, b, t) => a + (b - a) * t;

let lastUrl = null, lastKey = '';

/** Short stable key for a (possibly multi-MB data:) URL: length plus an FNV-1a hash over every 7th code unit. Cached for the last URL, so a per-frame lookup costs a pointer compare. */
export function urlKey(url) {
  if (url === lastUrl) return lastKey;
  let h = 0x811c9dc5;
  for (let i = 0; i < url.length; i += 7) h = Math.imul(h ^ url.charCodeAt(i), 0x01000193);
  lastUrl = url;
  lastKey = url.length < 80 ? url : `${url.length}:${(h >>> 0).toString(36)}:${url.slice(-24)}`;
  return lastKey;
}

/** True for URLs a project may load images from: data:image/... and blob: only (never a remote fetch). */
export const isLocalImageUrl = (url) => typeof url === 'string' && /^(data:image\/|blob:)/i.test(url);

/**
 * Structural deep copy of JSON-like data with the semantics of `JSON.parse(JSON.stringify(v))` (undefined keys dropped,
 * non-finite numbers become null) but without serialising: strings, including multi-MB data URLs, are shared, not copied.
 */
export function clonePlain(v) {
  if (Array.isArray(v)) return v.map((x) => { const c = clonePlain(x); return c === undefined ? null : c; });
  if (v && typeof v === 'object') {
    const out = {};
    for (const k of Object.keys(v)) {
      if (k === '__proto__') continue;
      const c = clonePlain(v[k]);
      if (c !== undefined) out[k] = c;
    }
    return out;
  }
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  if (v === undefined || typeof v === 'function' || typeof v === 'symbol') return undefined;
  return v;
}

const splitPath = (path) => (Array.isArray(path) ? path : path.split('.'));
const UNSAFE = new Set(['__proto__', 'constructor', 'prototype']);

/** Read `obj` at a dotted path or key array (undefined when a link is missing). */
export function getPath(obj, path) {
  let o = obj;
  for (const k of splitPath(path)) { if (o == null) return undefined; o = o[k]; }
  return o;
}

/** Write `obj` at a dotted path or key array, creating missing objects on the way (prototype keys are refused). */
export function setPath(obj, path, value) {
  const keys = splitPath(path);
  if (keys.some((k) => UNSAFE.has(k))) return;
  let o = obj;
  for (let i = 0; i < keys.length - 1; i++) o = o[keys[i]] ||= {};
  o[keys[keys.length - 1]] = value;
}
