/**
 * Scene objects: the user-editable layer on top of the logo parts.
 *
 * An object is a logo part (id from the SVG), a primitive, or a group (a "null"). Every object has a parent
 * group (or none), a user transform and optional keyframe tracks; all of it lives in `Sequence.scene`.
 *
 * Transform order (outermost first), for one object, in world space:
 *   ancestor group transforms (root group first)  ∘  object user transform  ∘  animation-style transform.
 * A group transform pivots about the group's `pivot`; an object's user transform pivots about its own centre
 * (part centre, primitive origin). Rotation is Euler XYZ in degrees; position is an offset from rest.
 * With no user transforms and no groups, the result equals the animation-style transform alone.
 */
import * as THREE from 'three';
import { sampleTrack } from './tracks.js';

const D2R = Math.PI / 180;

/** @typedef {{position:number[],rotation:number[],scale:number[]}} Transform */
/**
 * @typedef {Object} SceneRecord
 * @property {string} id
 * @property {string} [name]
 * @property {string|null} parent id of the containing group
 * @property {Transform} transform user transform (position offset, rotation degrees, scale)
 * @property {{position?:Object[],rotation?:Object[],scale?:Object[]}} tracks keyframes `{t,v,interp,ease}`; a non-empty track replaces the matching transform value
 */
/**
 * @typedef {Object} SceneGroup
 * @property {number[]} pivot rest-space point the group rotates and scales about
 * @typedef {Object} ScenePrimitive
 * @property {'cube'|'sphere'|'cylinder'|'cone'|'torus'} kind
 * @property {Object<string,number>} params size parameters (see PRIMITIVE_DEFS)
 */

export const TRANSFORM_PROPS = ['position', 'rotation', 'scale'];
export const PRIM_KINDS = ['cube', 'sphere', 'cylinder', 'cone', 'torus'];

/** Primitive catalogue: label, size parameters with defaults, and the material slots they use. */
export const PRIMITIVE_DEFS = {
  cube: { label: 'Cube', params: { width: 2, height: 2, depth: 2 } },
  sphere: { label: 'Sphere', params: { radius: 1.2 } },
  cylinder: { label: 'Cylinder', params: { radius: 1, height: 2.4 } },
  cone: { label: 'Cone', params: { radius: 1.2, height: 2.4 } },
  torus: { label: 'Torus', params: { radius: 1.4, tube: 0.45 } },
};

export const identityTransform = () => ({ position: [0, 0, 0], rotation: [0, 0, 0], scale: [1, 1, 1] });

const vec3 = (v, d) => (Array.isArray(v) && v.length === 3 && v.every(Number.isFinite) ? v.slice() : d.slice());
const sortKeys = (keys) => (Array.isArray(keys) ? keys.filter((k) => k && Number.isFinite(k.t)).sort((a, b) => a.t - b.t) : []);

function normRecord(r, extra = {}) {
  const id = String(r?.id ?? '');
  const out = { ...extra, id, parent: typeof r?.parent === 'string' && r.parent ? r.parent : null };
  if (typeof r?.name === 'string' && r.name) out.name = r.name;
  const tr = identityTransform();
  out.transform = { position: vec3(r?.transform?.position, tr.position), rotation: vec3(r?.transform?.rotation, tr.rotation), scale: vec3(r?.transform?.scale, tr.scale) };
  out.tracks = {};
  for (const p of TRANSFORM_PROPS) {
    const keys = sortKeys(r?.tracks?.[p]);
    if (keys.length) out.tracks[p] = keys;
  }
  return out;
}

const OBJECT_ID = /^[\w.-]{1,64}$/;
const PART_ID = /^part-\d+$/;

/** Keys that are safe to use in a plain id-keyed map (never `__proto__`, `constructor`, `toString` and the like). */
export const isSafeKey = (id) => typeof id === 'string' && id.length > 0 && id.length <= 256 && !(id in Object.prototype);

/** Ids that groups and primitives may have: short, plain characters, safe as a map key, and never shaped like a logo part id. */
export const isObjectId = (id) => typeof id === 'string' && OBJECT_ID.test(id) && isSafeKey(id) && !PART_ID.test(id);

/** The entry of an id-keyed map, created on demand; unsafe ids get a throwaway object so nothing reaches the prototype chain. */
export function ownEntry(map, id) {
  if (!isSafeKey(id)) return {};
  if (!Object.hasOwn(map, id)) map[id] = {};
  return map[id];
}

const own = (map, id) => (map && Object.hasOwn(map, id) ? map[id] : undefined);

/**
 * Clean up `Sequence.scene` (defaults, sorted tracks, dangling or cyclic parents become root).
 * Ids must be unique across groups, primitives and parts; invalid, duplicate or colliding records are dropped.
 * @param {Object} [input]
 * `deletedParts` lists logo parts the user deleted (the ingested logo is never changed); `shy` lists objects hidden in the viewport only.
 * @returns {{groups:Object[],primitives:Object[],parts:Object<string,Object>,deletedParts:string[],shy:string[]}}
 */
export function normalizeScene(input) {
  const taken = new Set();
  const take = (id) => { if (!isObjectId(id) || taken.has(id)) return false; taken.add(id); return true; };
  const groups = (Array.isArray(input?.groups) ? input.groups : []).filter((g) => g && take(g.id)).map((g, i) => normRecord(g, {
    name: g.name || `Group ${i + 1}`, pivot: vec3(g.pivot, [0, 0, 0]),
  }));
  const primitives = (Array.isArray(input?.primitives) ? input.primitives : []).filter((p) => p && PRIMITIVE_DEFS[p.kind] && take(p.id)).map((p, i) => {
    const base = PRIMITIVE_DEFS[p.kind].params;
    const params = {};
    for (const k of Object.keys(base)) params[k] = Number.isFinite(p.params?.[k]) && p.params[k] > 0 ? p.params[k] : base[k];
    return normRecord(p, { name: p.name || `${PRIMITIVE_DEFS[p.kind].label} ${i + 1}`, kind: p.kind, params });
  });
  const parts = {};
  for (const [id, rec] of Object.entries(input?.parts && typeof input.parts === 'object' ? input.parts : {})) {
    if (rec && typeof rec === 'object' && isSafeKey(id) && !taken.has(id)) parts[id] = normRecord({ ...rec, id }, {});
  }
  const idList = (list, keep) => [...new Set((Array.isArray(list) ? list : []).filter((id) => isSafeKey(id) && keep(id)))];
  const deletedParts = idList(input?.deletedParts, (id) => PART_ID.test(id));
  const shy = idList(input?.shy, (id) => taken.has(id) || PART_ID.test(id));
  const scene = { groups, primitives, parts, deletedParts, shy };
  const groupIds = new Set(groups.map((g) => g.id));
  const all = [...groups, ...primitives, ...Object.values(parts)];
  for (const rec of all) if (rec.parent && !groupIds.has(rec.parent)) rec.parent = null;
  for (const g of groups) if (cycles(scene, g.id)) g.parent = null;
  return scene;
}

/** Drop unsafe keys from every id-keyed map of a sequence (untrusted project files may carry `__proto__` and friends). */
export function sanitizeIdMaps(seq) {
  for (const map of [seq.materials?.byPart, seq.materials?.byGroup, seq.logo?.partOffsets, seq.logo?.overrides?.byPart, seq.logo?.overrides?.byGroup, seq.animation?.partOverrides]) {
    if (!map) continue;
    for (const k of Object.keys(map)) if (!isSafeKey(k)) delete map[k];
  }
}

/**
 * Remove data that belongs to objects which no longer exist: group materials, part / primitive materials,
 * part offsets and animation overrides, and scene records of unknown parts. Part-keyed maps are only pruned when `partIds` is known.
 * A camera that follows a deleted object stops following: `bakedTarget` (the target position the shot had, `[x,y,z]`) becomes its fixed target
 * so the shot does not jump.
 */
export function pruneOrphans(seq, partIds = [], bakedTarget = null) {
  const groupIds = new Set(seq.scene.groups.map((g) => g.id));
  const primIds = seq.scene.primitives.map((p) => p.id);
  const deleted = new Set(deletedOf(seq, partIds));
  if (!deleted.size) seq.scene.deletedParts = [];
  const follow = seq.camera?.follow;
  const gone = (id) => deleted.has(id) || (!groupIds.has(id) && !primIds.includes(id) && partIds.length > 0 && !partIds.includes(id));
  if (follow?.id && gone(follow.id)) {
    seq.camera.follow = null;
    if (Array.isArray(bakedTarget) && bakedTarget.length === 3 && seq.camera.keyframes?.length) {
      seq.camera.targetTrack = [];
      for (const k of seq.camera.keyframes) k.target = bakedTarget.slice();
    }
  }
  const drop = (map, keep) => { for (const k of Object.keys(map || {})) if (!keep.has(k)) delete map[k]; };
  drop(seq.materials.byGroup, groupIds);
  drop(seq.logo.overrides?.byGroup, groupIds);
  // Deleted parts keep their material, offset, animation and key data (ignored while deleted) so Restore brings them back whole.
  const known = new Set([...partIds, ...deleted]);
  seq.scene.shy = shyOf(seq).filter((id) => groupIds.has(id) || primIds.includes(id) || !partIds.length || known.has(id));
  if (!partIds.length) return;
  drop(seq.materials.byPart, new Set([...known, ...primIds]));
  drop(seq.logo.partOffsets, known);
  drop(seq.logo.overrides?.byPart, known);
  drop(seq.animation.partOverrides, known);
  drop(seq.scene.parts, known);
}

function cycles(scene, id) {
  const seen = new Set([id]);
  let cur = scene.groups.find((g) => g.id === id)?.parent;
  while (cur) {
    if (seen.has(cur)) return true;
    seen.add(cur);
    cur = scene.groups.find((g) => g.id === cur)?.parent;
  }
  return false;
}

// ------------------------------------------------------------------ lookup

/** @returns {'group'|'primitive'|'part'} */
export function kindOf(seq, id) {
  if (seq.scene.groups.some((g) => g.id === id)) return 'group';
  if (seq.scene.primitives.some((p) => p.id === id)) return 'primitive';
  return 'part';
}

/** The scene record of an object, or undefined (a part without edits has no record). */
export function recordOf(seq, id) {
  return seq.scene.groups.find((g) => g.id === id) || seq.scene.primitives.find((p) => p.id === id) || seq.scene.parts[id];
}

/** Like `recordOf` but creates the record of a plain logo part on demand (draft sequences only). */
export function ensureRecord(seq, id) {
  let rec = recordOf(seq, id);
  if (!rec) rec = seq.scene.parts[id] = normRecord({ id });
  return rec;
}

export const parentOf = (seq, id) => recordOf(seq, id)?.parent || null;

/** Ancestor group ids, nearest first. */
export function ancestorsOf(seq, id) {
  const out = [];
  let cur = parentOf(seq, id);
  while (cur && !out.includes(cur) && out.length < 64) { out.push(cur); cur = parentOf(seq, cur); }
  return out;
}

export const isInside = (seq, id, groupId) => ancestorsOf(seq, id).includes(groupId);

/** Display name of any object. */
export function nameOf(seq, id, partName) {
  const rec = recordOf(seq, id);
  return rec?.name || partName?.(id) || id;
}

/** Direct children of a group (or of the root when null): groups, then logo parts, then primitives. */
export function childrenOf(seq, groupId, partIds) {
  return [
    ...seq.scene.groups.filter((g) => g.parent === groupId).map((g) => g.id),
    ...partIds.filter((id) => parentOf(seq, id) === groupId),
    ...seq.scene.primitives.filter((p) => p.parent === groupId).map((p) => p.id),
  ];
}

/** Every object inside a group, any depth. */
export function descendantsOf(seq, groupId, partIds) {
  const out = [];
  const walk = (g) => { for (const c of childrenOf(seq, g, partIds)) { out.push(c); if (kindOf(seq, c) === 'group') walk(c); } };
  walk(groupId);
  return out;
}

/** Selection ids expanded so that groups contribute all their descendants (used for highlight and picking). */
export function expandSelection(seq, ids, partIds) {
  const out = new Set();
  for (const id of ids) {
    out.add(id);
    if (kindOf(seq, id) === 'group') for (const d of descendantsOf(seq, id, partIds)) out.add(d);
  }
  return out;
}

/**
 * Logo parts the user deleted (a draft that was never normalized may lack the list). With `partIds` (every part of the logo) a list
 * that would delete all of them counts as empty: the engine ignores it, so everything else must too.
 */
export function deletedOf(seq, partIds = null) {
  const list = seq.scene.deletedParts || [];
  return partIds?.length && partIds.every((id) => list.includes(id)) ? [] : list;
}

/** Objects hidden in the viewport themselves. */
export const shyOf = (seq) => seq.scene.shy || [];

/** Delete (`on`) or restore (`on` false) logo parts; with `ids` null every deleted part is restored. */
export function setDeleted(seq, ids, on = true) {
  const next = new Set(deletedOf(seq));
  if (!ids) next.clear();
  else for (const id of ids) { if (on) next.add(id); else next.delete(id); }
  seq.scene.deletedParts = [...next];
}

/** Hide (`on`) or show objects in the viewport only; with `ids` null everything is shown. */
export function setShy(seq, ids, on = true) {
  const next = new Set(shyOf(seq));
  if (!ids) next.clear();
  else for (const id of ids) { if (on) next.add(id); else next.delete(id); }
  seq.scene.shy = [...next];
}

/** 'self' when the object is hidden in the viewport itself, 'parent' when only a group above it is, else null. */
export function shyState(seq, id) {
  const shy = shyOf(seq);
  if (shy.includes(id)) return 'self';
  return ancestorsOf(seq, id).some((a) => shy.includes(a)) ? 'parent' : null;
}

/** Every object hidden in the viewport: the shy objects and everything inside shy groups. */
export const shyIds = (seq, partIds) => expandSelection(seq, shyOf(seq), partIds);

export const hasKeys = (seq, id) => TRANSFORM_PROPS.some((p) => recordOf(seq, id)?.tracks?.[p]?.length);

/** True when the object has a material override of its own (groups: a material assigned to the null). */
export function hasMaterialOverride(seq, id) {
  const m = seq.materials;
  const holder = own(kindOf(seq, id) === 'group' ? m.byGroup : m.byPart, id);
  return !!holder && Object.keys(holder).length > 0;
}

/**
 * Material slots of an object. Resolution order: own override > nearest group that has one > sequence default (per slot).
 * @returns {{face:Object,bevel:Object,side:Object,cut:Object}}
 */
export function resolveSlots(seq, id) {
  const m = seq.materials;
  const chain = [id, ...ancestorsOf(seq, id)];
  const out = {};
  for (const slot of ['face', 'bevel', 'side', 'cut']) {
    let found = null;
    for (const c of chain) {
      const holder = own(kindOf(seq, c) === 'group' ? m.byGroup : m.byPart, c);
      if (holder?.[slot]) { found = holder[slot]; break; }
    }
    out[slot] = found || m.default[slot];
  }
  return out;
}

// ------------------------------------------------------------------ transforms

/** Transform of an object at time t (tracks win over the base value). */
export function sampleTransform(rec, t) {
  const base = rec?.transform || identityTransform();
  const tr = rec?.tracks || {};
  const pick = (p) => {
    const v = tr[p]?.length ? sampleTrack(tr[p], t, base[p]) : base[p];
    return Array.isArray(v) ? v.slice() : [v, v, v];
  };
  return { position: pick('position'), rotation: pick('rotation'), scale: pick('scale') };
}

/** Pivot (centre) of an object in its parent's space. */
export function pivotOf(seq, id, partCenter) {
  const kind = kindOf(seq, id);
  if (kind === 'group') return recordOf(seq, id).pivot;
  if (kind === 'primitive') return [0, 0, 0];
  return partCenter(id) || [0, 0, 0];
}

const _e = new THREE.Euler();
/** Matrix of an object's own node: translate(pivot + P) * R * S. */
export function nodeMatrix(pivot, tr, out = new THREE.Matrix4()) {
  _e.set(tr.rotation[0] * D2R, tr.rotation[1] * D2R, tr.rotation[2] * D2R, 'XYZ');
  return out.compose(new THREE.Vector3(pivot[0] + tr.position[0], pivot[1] + tr.position[1], pivot[2] + tr.position[2]), new THREE.Quaternion().setFromEuler(_e), new THREE.Vector3(...tr.scale));
}

/**
 * World frame of an object at time t, ignoring the animation-style transform.
 * @returns {{parent:THREE.Matrix4,world:THREE.Matrix4,pivot:THREE.Vector3,transform:Transform}} `parent` maps the parent's inner space to world, `world` is the object's own node matrix
 */
export function objectFrame(seq, id, t, partCenter) {
  const parent = new THREE.Matrix4();
  for (const g of ancestorsOf(seq, id).reverse()) {
    const rec = recordOf(seq, g);
    parent.multiply(nodeMatrix(rec.pivot, sampleTransform(rec, t)));
    parent.multiply(new THREE.Matrix4().makeTranslation(-rec.pivot[0], -rec.pivot[1], -rec.pivot[2]));
  }
  const pivot = pivotOf(seq, id, partCenter);
  const transform = sampleTransform(recordOf(seq, id), t);
  return { parent, world: parent.clone().multiply(nodeMatrix(pivot, transform)), pivot: new THREE.Vector3(...pivot), transform };
}

/** Half extents of a primitive's bounding box. */
export function primitiveHalfSize(kind, p) {
  if (kind === 'cube') return [p.width / 2, p.height / 2, p.depth / 2];
  if (kind === 'sphere') return [p.radius, p.radius, p.radius];
  if (kind === 'torus') return [p.radius + p.tube, p.radius + p.tube, p.tube];
  return [p.radius, p.height / 2, p.radius];
}

/** Rest-space box of objects (base transforms, no rotation or scale), or null. `partBox(id)` gives a part's {min,max}. */
export function restBounds(seq, ids, partBox, partIds) {
  const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
  const add = (lo, hi, off) => { for (let i = 0; i < 3; i++) { min[i] = Math.min(min[i], lo[i] + off[i]); max[i] = Math.max(max[i], hi[i] + off[i]); } };
  const visit = (id, off) => {
    const rec = recordOf(seq, id);
    const p = rec?.transform?.position || [0, 0, 0];
    const here = [off[0] + p[0], off[1] + p[1], off[2] + p[2]];
    const kind = kindOf(seq, id);
    if (kind === 'group') { for (const c of childrenOf(seq, id, partIds)) visit(c, here); return; }
    if (kind === 'primitive') { const h = primitiveHalfSize(rec.kind, rec.params); add(h.map((x) => -x), h, here); return; }
    const b = partBox(id);
    if (b) add(b.min, b.max, here);
  };
  for (const id of ids) visit(id, [0, 0, 0]);
  return Number.isFinite(min[0]) ? { min, max } : null;
}

// ------------------------------------------------------------------ edits (draft sequences)

export function uniqueId(seq, prefix, partIds = []) {
  const used = new Set([...seq.scene.groups.map((g) => g.id), ...seq.scene.primitives.map((p) => p.id), ...Object.keys(seq.scene.parts), ...partIds]);
  for (let n = 1; ; n++) if (!used.has(`${prefix}-${n}`)) return `${prefix}-${n}`;
}

/** Move objects into `groupId` (null = root). Refuses to put a group inside itself or its own descendants. */
export function setParent(seq, ids, groupId) {
  for (const id of ids) {
    if (groupId && (id === groupId || isInside(seq, groupId, id))) continue;
    ensureRecord(seq, id).parent = groupId || null;
  }
}

/** First `${base} ${n}` (n from `from`) that no object already uses as a name. */
function freshName(base, names, from = 1) {
  const used = new Set(names);
  let n = from;
  while (used.has(`${base} ${n}`)) n++;
  return `${base} ${n}`;
}

/**
 * Group objects under a new group whose pivot is the centre of their rest bounds.
 * Objects nested inside another selected object stay where they are. The new group joins the common parent;
 * when the objects come from different parents the group goes to the root and each object is moved with `move(seq, id, groupId)`
 * (the UI passes a baking re-parent so nothing jumps).
 * @returns {string|null} the new group id
 */
export function createGroup(seq, ids, partBox, partIds, move = (s, id, gid) => setParent(s, [id], gid)) {
  const picked = [...new Set(ids)].filter((id) => !ancestorsOf(seq, id).some((a) => ids.includes(a)));
  if (!picked.length) return null;
  const parents = new Set(picked.map((id) => parentOf(seq, id)));
  const parent = parents.size === 1 ? [...parents][0] : null;
  const box = restBounds(seq, picked, partBox, partIds);
  const pivot = box ? box.min.map((v, i) => +((v + box.max[i]) / 2).toFixed(4)) : [0, 0, 0];
  const id = uniqueId(seq, 'grp', partIds);
  seq.scene.groups.push(normRecord({ id, parent }, { name: freshName('Group', seq.scene.groups.map((g) => g.name), seq.scene.groups.length + 1), pivot }));
  if (parents.size === 1) setParent(seq, picked, id);
  else for (const pid of picked) move(seq, pid, id);
  return id;
}

/** Add a primitive at the origin; returns its id. */
export function addPrimitive(seq, kind, partIds, position = [0, 0, 0], parent = null) {
  const def = PRIMITIVE_DEFS[kind];
  const id = uniqueId(seq, 'prim', partIds);
  const same = seq.scene.primitives.filter((p) => p.kind === kind).length;
  seq.scene.primitives.push(normRecord({ id, parent, transform: { position } }, { name: freshName(def.label, seq.scene.primitives.map((p) => p.name), same + 1), kind, params: { ...def.params } }));
  return id;
}

/**
 * Remove a group or primitive and everything stored for it. Deleting a group deletes the groups and primitives inside it;
 * logo parts inside are released to the group's parent (callers bake their pose first with a re-parent, then mark them deleted with `setDeleted`).
 */
export function removeObject(seq, id) {
  const rec = recordOf(seq, id);
  if (!rec) return;
  const kind = kindOf(seq, id);
  if (kind === 'part') return;
  const doomed = new Set([id]);
  if (kind === 'group') {
    for (let grew = true; grew;) {
      grew = false;
      for (const r of [...seq.scene.groups, ...seq.scene.primitives]) if (r.parent && doomed.has(r.parent) && !doomed.has(r.id)) { doomed.add(r.id); grew = true; }
    }
    for (const r of Object.values(seq.scene.parts)) if (r.parent && doomed.has(r.parent)) r.parent = rec.parent;
  }
  seq.scene.shy = shyOf(seq).filter((x) => !doomed.has(x));
  seq.scene.groups = seq.scene.groups.filter((g) => !doomed.has(g.id));
  seq.scene.primitives = seq.scene.primitives.filter((p) => !doomed.has(p.id));
  for (const d of doomed) {
    for (const map of [seq.materials.byGroup, seq.materials.byPart, seq.logo?.partOffsets, seq.logo?.overrides?.byGroup, seq.logo?.overrides?.byPart, seq.animation?.partOverrides]) if (map && Object.hasOwn(map, d)) delete map[d];
  }
}
