/**
 * Per-object and per-group geometry settings.
 *
 * `Sequence.logo.overrides = { byPart: {id: GeometryPatch}, byGroup: {id: GeometryPatch} }` holds partial `logo` settings.
 * Resolution order per field, like materials: part override > nearest group that sets the field > sequence default (`logo`).
 * A GeometryPatch has any of OVERRIDE_FIELDS plus a partial `bevel` (with a partial `bevel.back`). `bevel.points` and `bevel.back.points`
 * hold the user's custom profile as one value (an array replaces, it is never merged point by point).
 */
import { ancestorsOf, kindOf, isSafeKey } from './scene-graph.js';
import { getPath, setPath } from './util.js';
import { cleanPoints } from './bevel-profiles.js';

/** Scalar `logo` fields that can be overridden per object, with their allowed range. */
export const OVERRIDE_FIELDS = {
  depth: [0.01, 20],
  hairlineDepth: [0, 100],
  bevelSize: [0, 5],
  bevelThickness: [0, 5],
  bevelSegments: [0, 32],
  creaseAngle: [0, 180],
  uvScale: [0.001, 10],
};

const BEVEL_STRING = { preset: /^[\w-]{1,40}$/, mode: /^(inward|outward)$/, join: /^(miter|round)$/ };
const BEVEL_NUMBER = { bulge: [-1, 1], size: [0, 5], depth: [0, 5], segments: [0, 32], miterLimit: [1, 20] };
const BEVEL_BOOL = ['limit', 'linked'];

const num = (v, [lo, hi]) => (typeof v === 'number' && Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : undefined);

function cleanBevel(src, allowBack = true) {
  const out = {};
  if (!src || typeof src !== 'object') return out;
  for (const [k, re] of Object.entries(BEVEL_STRING)) if (typeof src[k] === 'string' && re.test(src[k])) out[k] = src[k];
  for (const [k, range] of Object.entries(BEVEL_NUMBER)) {
    if (src[k] === null && ['size', 'depth', 'segments'].includes(k)) out[k] = null;
    else { const v = num(src[k], range); if (v !== undefined) out[k] = v; }
  }
  for (const k of BEVEL_BOOL) if (typeof src[k] === 'boolean') out[k] = src[k];
  const points = cleanPoints(src.points);
  if (points) out.points = points;
  if (allowBack && src.back && typeof src.back === 'object') {
    const back = cleanBevel(src.back, false);
    delete back.linked;
    if (Object.keys(back).length) out.back = back;
  }
  return out;
}

/** A clean patch: only known fields, finite numbers inside their range. Never mutates the input. */
export function cleanPatch(src) {
  const out = {};
  if (!src || typeof src !== 'object') return out;
  for (const [k, range] of Object.entries(OVERRIDE_FIELDS)) {
    const v = num(src[k], range);
    if (v !== undefined) out[k] = v;
  }
  const bevel = cleanBevel(src.bevel);
  if (Object.keys(bevel).length) out.bevel = bevel;
  return out;
}

/** Sanitised `{byPart, byGroup}` of untrusted input (prototype-safe keys, clean patches, empty patches dropped). */
export function normalizeOverrides(input) {
  const out = { byPart: {}, byGroup: {} };
  for (const map of ['byPart', 'byGroup']) {
    const src = input?.[map];
    if (!src || typeof src !== 'object') continue;
    for (const [id, patch] of Object.entries(src)) {
      if (!isSafeKey(id)) continue;
      const clean = cleanPatch(patch);
      if (Object.keys(clean).length) out[map][id] = clean;
    }
  }
  return out;
}

/** The override holder of an object (groups: byGroup, everything else: byPart), or undefined. */
export function overrideOf(seq, id) {
  const o = seq.logo.overrides;
  const map = kindOf(seq, id) === 'group' ? o?.byGroup : o?.byPart;
  return map && Object.hasOwn(map, id) ? map[id] : undefined;
}

/** Dotted field paths ('depth', 'bevel.preset', 'bevel.back.size') set in a patch. */
export function patchPaths(patch) {
  const out = [];
  if (!patch) return out;
  for (const k of Object.keys(OVERRIDE_FIELDS)) if (patch[k] !== undefined) out.push(k);
  for (const k of Object.keys(patch.bevel || {})) {
    if (k === 'back') for (const b of Object.keys(patch.bevel.back)) out.push(`bevel.back.${b}`);
    else out.push(`bevel.${k}`);
  }
  return out;
}

/** True when the object has any geometry override of its own. */
export const hasGeometryOverride = (seq, id) => patchPaths(overrideOf(seq, id)).length > 0;

/** Remove a dotted path from a patch and prune emptied bevel objects. */
export function deletePath(patch, path) {
  const keys = path.split('.');
  const chain = [patch];
  for (const k of keys.slice(0, -1)) { if (!chain.at(-1)?.[k]) return; chain.push(chain.at(-1)[k]); }
  delete chain.at(-1)[keys.at(-1)];
  for (let i = keys.length - 2; i >= 0; i--) if (!Object.keys(chain[i + 1]).length) delete chain[i][keys[i]];
}

/** Where a field's current value comes from for one object: 'own', a group id, or 'default'. */
export function sourceOf(seq, id, path) {
  const chain = [id, ...ancestorsOf(seq, id)];
  for (const c of chain) if (getPath(overrideOf(seq, c), path) !== undefined) return c === id ? 'own' : c;
  return 'default';
}

/**
 * Effective `logo` parameters of one object: the sequence default with every group override (outermost first) and the object's own
 * override applied field by field. Returns `seq.logo` itself when nothing applies.
 */
export function resolveLogoParams(seq, id) {
  const lp = seq.logo;
  const o = lp.overrides;
  if (!o || (!Object.keys(o.byPart).length && !Object.keys(o.byGroup).length)) return lp;
  const chain = [...ancestorsOf(seq, id).reverse(), id].map((c) => overrideOf(seq, c)).filter(Boolean);
  if (!chain.length) return lp;
  const out = { ...lp, bevel: { ...(lp.bevel || {}), back: { ...(lp.bevel?.back || {}) } } };
  for (const patch of chain) {
    for (const k of Object.keys(OVERRIDE_FIELDS)) if (patch[k] !== undefined) out[k] = patch[k];
    if (patch.bevel) {
      const { back, ...rest } = patch.bevel;
      Object.assign(out.bevel, rest);
      if (back) Object.assign(out.bevel.back, back);
    }
  }
  return out;
}

/** Every leaf path a GeometryPatch can set: OVERRIDE_FIELDS, `bevel.*` and `bevel.back.*`. */
const PATCH_LEAVES = [
  ...Object.keys(OVERRIDE_FIELDS),
  ...[...Object.keys(BEVEL_STRING), ...Object.keys(BEVEL_NUMBER), ...BEVEL_BOOL, 'points'].map((k) => `bevel.${k}`),
  ...[...Object.keys(BEVEL_STRING), ...Object.keys(BEVEL_NUMBER), 'points'].map((k) => `bevel.back.${k}`),
];

/**
 * Run a structural edit (`mutate`: ungroup, remove from group, move into another group, ...) and keep the geometry look of `ids`: every
 * resolved geometry field that the edit would change (because it came from a group the object no longer sits in) is written into the
 * object's own override, so the objects look exactly as before. Objects keep following whatever still applies. Call it with the
 * affected objects (for an ungroup: the group's descendants) around the existing edit:
 * `keepGeometryLook(seq, descendantsOf(seq, gid, partIds), () => { ...existing ungroup... })`.
 * @param {import('./schema.js').Sequence} seq mutated in place by `mutate` and by the baked overrides
 * @param {string[]} ids objects that must keep their look
 * @param {()=>void} mutate the structural edit
 * @returns {string[]} ids that received baked fields
 */
export function keepGeometryLook(seq, ids, mutate) {
  const before = new Map(ids.map((id) => [id, resolveLogoParams(seq, id)]));
  const kinds = new Map(ids.map((id) => [id, kindOf(seq, id)]));
  mutate();
  const baked = [];
  for (const id of ids) {
    const was = before.get(id);
    const now = resolveLogoParams(seq, id);
    const kind = kinds.get(id);
    if (kind !== 'group' && kind !== 'part') continue;
    if (kind === 'group' && kindOf(seq, id) !== 'group') continue;
    const map = (seq.logo.overrides ||= { byPart: {}, byGroup: {} })[kind === 'group' ? 'byGroup' : 'byPart'];
    let patch = Object.hasOwn(map, id) ? map[id] : null;
    for (const path of PATCH_LEAVES) {
      const v = getPath(was, path);
      if (v === undefined || v === getPath(now, path)) continue;
      patch ||= (map[id] = {});
      if (getPath(patch, path) === undefined) { setPath(patch, path, v !== null && typeof v === 'object' ? structuredClone(v) : v); if (!baked.includes(id)) baked.push(id); }
    }
  }
  return baked;
}

/** What forces every part to be re-read and rebuilt: the logo scale and the curve quality (the polygon cache depends on them). */
export const structureGeometrySig = (lp) => JSON.stringify([lp.fitWidth, lp.curveSegments]);

/** Geometry signature of one part: its resolved parameters and own offsets. */
export function partGeometrySig(seq, id) {
  const { overrides, partOffsets, ...rest } = resolveLogoParams(seq, id);
  return JSON.stringify([rest, seq.logo.partOffsets?.[id] || null]);
}

export { getPath, setPath };
