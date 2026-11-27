import * as THREE from 'three';
import { ui } from './session.js';
import { keyObject, writeValue } from './tracks-model.js';
import { BEVEL_DEFAULTS } from '../bevel-profiles.js';
import { OVERRIDE_FIELDS, cleanPatch, deletePath, patchPaths, keepGeometryLook } from '../geometry-overrides.js';
import {
  PRIM_KINDS, PRIMITIVE_DEFS, kindOf, recordOf, ensureRecord, parentOf, childrenOf, isInside, hasKeys, objectFrame,
  createGroup, addPrimitive, removeObject, setParent, restBounds, primitiveHalfSize, descendantsOf, expandSelection, pruneOrphans, ancestorsOf, setDeleted, setShy, shyState, deletedOf, shyOf,
} from '../scene-graph.js';

const R2D = 180 / Math.PI;
/** Sequence-wide `logo` fields that cannot be overridden per object (they shape the shared outline), with their range. */
const GLOBAL_FIELDS = { curveSegments: [4, 64], fitWidth: [0.5, 100] };
const round = (v) => v.map((x) => +x.toFixed(5));

/**
 * Scene object operations used by the parts tree, the Object panel, hotkeys and tests (`window.app.ctx.scene`).
 * Every operation is one undoable store edit.
 */
export function createSceneOps(ctx) {
  const { engine } = ctx;
  const partIds = () => engine.getParts().map((p) => p.id);
  /** Every part of the logo, deleted ones included: a group that goes away must also re-parent the parts deleted inside it. */
  const fullIds = () => engine.fullPartIds || partIds();
  const center = (id) => engine.partMap.get(id)?.center;
  const exists = (id) => (engine.partMap.has(id) && !deletedOf(ctx.seq).includes(id)) || !!ctx.seq.scene.groups.concat(ctx.seq.scene.primitives).find((r) => r.id === id);
  const selection = () => [...ui.parts].filter(exists);
  /** The shot camera's current target when it follows an object (baked into the camera if that object is deleted), else null. */
  const followTarget = () => (ctx.seq.camera.follow?.id ? engine.shotPose(ui.time).target.map((v) => +v.toFixed(4)) : null);

  function select(ids, { add = false } = {}) {
    const live = ids.filter(exists);
    ui.parts = add ? new Set([...ui.parts, ...live]) : new Set(live);
    ui.touch('parts');
  }

  /** Static means no keyframes on the object or any ancestor, so its current pose can be baked when it changes parent. */
  const isStatic = (s, id) => [id, ...ancestorIds(s, id)].every((x) => !hasKeys(s, x));
  const ancestorIds = (s, id) => { const out = []; for (let c = parentOf(s, id); c && out.length < 64; c = parentOf(s, c)) out.push(c); return out; };

  /** Move an object to a new parent group (null = root); keeps its look in place when nothing involved is animated. */
  function reparent(s, id, groupId, t) {
    if (groupId && (id === groupId || isInside(s, groupId, id))) return;
    const rec = ensureRecord(s, id);
    if (isStatic(s, id) && (!groupId || isStatic(s, groupId))) {
      const world = objectFrame(s, id, t, center).world;
      const inner = new THREE.Matrix4();
      if (groupId) {
        const f = objectFrame(s, groupId, t, center);
        inner.copy(f.world).multiply(new THREE.Matrix4().makeTranslation(-f.pivot.x, -f.pivot.y, -f.pivot.z));
      }
      const local = inner.invert().multiply(world);
      const pos = new THREE.Vector3(), q = new THREE.Quaternion(), sc = new THREE.Vector3();
      local.decompose(pos, q, sc);
      const pivot = kindOf(s, id) === 'group' ? rec.pivot : kindOf(s, id) === 'primitive' ? [0, 0, 0] : center(id) || [0, 0, 0];
      const e = new THREE.Euler().setFromQuaternion(q, 'XYZ');
      rec.transform.position = round([pos.x - pivot[0], pos.y - pivot[1], pos.z - pivot[2]]);
      rec.transform.rotation = round([e.x * R2D, e.y * R2D, e.z * R2D]);
      rec.transform.scale = round([sc.x, sc.y, sc.z]);
    }
    setParent(s, [id], groupId);
  }

  const ops = {
    select,
    selection,

    /** Group the selection (or `ids`) under a new group; returns its id. */
    group(ids = selection()) {
      if (!ids.length) { ctx.toast('Select one or more objects to group.'); return null; }
      let gid = null;
      ctx.edit((s) => { gid = createGroup(s, ids, (id) => engine.partBox(id), partIds(), (d, id, groupId) => reparent(d, id, groupId, ui.time)); });
      if (gid) select([gid]);
      return gid;
    },

    /** Logo parts affected by objects: logo parts themselves plus every part inside the given groups (primitives are not logo parts). */
    partTargets(ids = selection()) {
      const all = partIds();
      const parts = new Set(all);
      return [...expandSelection(ctx.seq, ids, all)].filter((id) => parts.has(id));
    },

    /** Dissolve groups; the children move up one level and stay where they are (unless animated). */
    ungroup(ids = selection()) {
      const groups = ids.filter((id) => kindOf(ctx.seq, id) === 'group');
      if (!groups.length) return;
      const kids = [];
      const baked = followTarget();
      ctx.edit((s) => {
        for (const gid of groups) {
          const g = recordOf(s, gid);
          if (!g) continue;
          keepGeometryLook(s, descendantsOf(s, gid, fullIds()), () => {
            for (const c of childrenOf(s, gid, fullIds())) { reparent(s, c, g.parent, ui.time); kids.push(c); }
            removeObject(s, gid);
          });
        }
        pruneOrphans(s, partIds(), baked);
      });
      select(kids);
    },

    /** Move objects into a group (null = scene root). */
    moveTo(ids, groupId) {
      ctx.edit((s) => { keepGeometryLook(s, ids, () => { for (const id of ids) reparent(s, id, groupId, ui.time); }); });
    },

    /** Take objects out of their group (one level up). */
    removeFromGroup(ids = selection()) {
      ctx.edit((s) => { keepGeometryLook(s, ids, () => { for (const id of ids) if (parentOf(s, id)) reparent(s, id, parentOf(s, parentOf(s, id)), ui.time); }); });
    },

    /** Add a primitive next to the logo and select it. */
    addPrimitive(kind) {
      if (!PRIM_KINDS.includes(kind) || !ui.hasLogo) return null;
      const box = engine.logoBox;
      let id = null;
      ctx.edit((s) => {
        const half = primitiveHalfSize(kind, PRIMITIVE_DEFS[kind].params);
        const x = box.max.x + half[0] + 0.8;
        id = addPrimitive(s, kind, partIds(), [+x.toFixed(3), +((box.min.y + box.max.y) / 2).toFixed(3), 0]);
      });
      select([id]);
      return id;
    },

    /**
     * Delete groups with everything inside them, primitives and logo parts. Logo parts are not removed from the logo: their ids go into
     * `scene.deletedParts` (undo and "Restore deleted parts" bring them back). At least one logo part must stay.
     */
    remove(ids = selection()) {
      const all = partIds();
      const parts = new Set(all);
      const full = new Set(fullIds());
      const gone = new Set();
      for (const id of ids) {
        if (parts.has(id)) gone.add(id);
        else if (kindOf(ctx.seq, id) === 'group') for (const d of descendantsOf(ctx.seq, id, all)) if (parts.has(d)) gone.add(d);
      }
      const doomed = ids.filter((id) => kindOf(ctx.seq, id) !== 'part');
      if (!doomed.length && !gone.size) return;
      if (gone.size >= all.length) { ctx.toast('A logo needs at least one part. Keep one part, or load a new logo.'); return; }
      const baked = followTarget();
      ctx.edit((s) => {
        for (const id of doomed) {
          const g = recordOf(s, id);
          if (!g || kindOf(s, id) !== 'group') continue;
          const inside = descendantsOf(s, id, fullIds()).filter((d) => full.has(d));
          keepGeometryLook(s, inside, () => {
            for (const d of inside) reparent(s, d, g.parent, ui.time);
            removeObject(s, id);
          });
        }
        for (const id of doomed) removeObject(s, id);
        setDeleted(s, [...gone], true);
        pruneOrphans(s, all, baked);
      });
      select(selection());
    },

    /** Bring every deleted logo part back. */
    restoreDeleted() {
      if (!deletedOf(ctx.seq).length) return;
      ctx.edit((s) => { setDeleted(s, null); });
    },

    /** Hide (`on`) or show objects in the viewport only. Exports and thumbnails still draw them. */
    setShy(ids, on) {
      const ok = ids.filter(exists);
      if (!ok.length) return;
      ctx.edit((s) => { setShy(s, ok, on); });
    },

    /** Hide the selection in the viewport, or show it when every selected object is already hidden. */
    toggleShy(ids = selection()) {
      if (!ids.length) return;
      ops.setShy(ids, !ids.every((id) => shyState(ctx.seq, id) === 'self'));
    },

    /** Show every object that is hidden in the viewport. */
    showAll() {
      if (!shyOf(ctx.seq).length) return;
      ctx.edit((s) => { setShy(s, null); });
    },

    rename(id, name) {
      const clean = String(name).trim();
      ctx.edit((s) => {
        const rec = clean || kindOf(s, id) === 'part' ? ensureRecord(s, id) : recordOf(s, id);
        if (!rec) return;
        if (clean) rec.name = clean; else if (kindOf(s, id) === 'part') delete rec.name;
      });
    },

    /** Write the current position, rotation and scale of objects at the playhead into their tracks. */
    key(ids = selection()) {
      if (!ids.length) { ctx.toast('Select an object to keyframe.'); return; }
      const t = ctx.snap(ui.time), eps = ctx.eps();
      ctx.edit((s) => { for (const id of ids) keyObject(s, id, t, eps); });
    },

    /** Set a transform property at the playhead (writes a key when that property is animated); one undo step for all ids. */
    setTransform(ids, prop, value) {
      const t = ctx.snap(ui.time), eps = ctx.eps();
      ctx.edit((s) => { for (const id of ids) writeValue(s, `obj:${id}:${prop}`, t, value, eps); }, `prop:obj:${ids.join(',')}:${prop}`);
    },

    resetPivot(gid) {
      const box = restBounds(ctx.seq, childrenOf(ctx.seq, gid, partIds()), (id) => engine.partBox(id), partIds());
      if (!box) return;
      ctx.edit((s) => { recordOf(s, gid).pivot = box.min.map((v, i) => +((v + box.max[i]) / 2).toFixed(4)); });
    },

    /** Remove the material overrides of everything inside a group so the group's material applies. */
    clearChildOverrides(gid) {
      const walk = (s, g) => {
        for (const c of childrenOf(s, g, partIds())) {
          if (kindOf(s, c) === 'group') { delete s.materials.byGroup[c]; walk(s, c); } else delete s.materials.byPart[c];
        }
      };
      ctx.edit((s) => walk(s, gid));
    },

    followTarget,

    /** The selection without objects that sit inside another selected object (those follow their ancestor). */
    topLevel(ids = selection()) {
      return ids.filter((id) => !ancestorsOf(ctx.seq, id).some((a) => ids.includes(a)));
    },

    /** Objects whose geometry the Geometry tab edits: the selected logo parts and groups (primitives have no extrusion). Empty = the sequence default. */
    geometryTargets() {
      return ops.topLevel(selection()).filter((id) => kindOf(ctx.seq, id) !== 'primitive');
    },

    /** true when something is selected but none of it has extrusion settings (only primitives): the Geometry tab must not fall back to the global default. */
    geometryNone() {
      const sel = selection();
      return sel.length > 0 && !ops.geometryTargets().length;
    },

    /**
     * Change geometry settings (any of OVERRIDE_FIELDS plus a partial `bevel` with an optional partial `bevel.back`) of `ids`
     * (default: the Geometry tab target). No target writes the sequence default. One undo step; `key` coalesces drags.
     */
    setGeometry(patch, key, ids = ops.geometryTargets()) {
      const clean = cleanPatch(patch);
      const globals = {};
      if (!ids.length) {
        for (const [k, [lo, hi]] of Object.entries(GLOBAL_FIELDS)) if (Number.isFinite(patch?.[k])) globals[k] = Math.min(hi, Math.max(lo, patch[k]));
      }
      if (!Object.keys(clean).length && !Object.keys(globals).length) return;
      if (!ids.length && ops.geometryNone()) return;
      ctx.edit((s) => {
        if (!ids.length) {
          Object.assign(s.logo, globals);
          for (const k of Object.keys(OVERRIDE_FIELDS)) if (clean[k] !== undefined) s.logo[k] = clean[k];
          if (clean.bevel) {
            const cur = { ...BEVEL_DEFAULTS, ...(s.logo.bevel || {}) };
            const { back, ...rest } = clean.bevel;
            s.logo.bevel = { ...cur, ...rest, back: { ...(cur.back || {}), ...(back || {}) } };
          }
          return;
        }
        s.logo.overrides ||= { byPart: {}, byGroup: {} };
        for (const id of ids) {
          const map = kindOf(s, id) === 'group' ? s.logo.overrides.byGroup : s.logo.overrides.byPart;
          const cur = Object.hasOwn(map, id) ? map[id] : {};
          const { bevel, ...flat } = clean;
          const next = { ...cur, ...flat };
          if (bevel) {
            const { back, ...rest } = bevel;
            next.bevel = { ...(cur.bevel || {}), ...rest };
            if (back) next.bevel.back = { ...(cur.bevel?.back || {}), ...back };
          }
          map[id] = next;
        }
      }, key && (key.startsWith('drag:') ? `drag:geo:${ids.join(',')}:${key}` : `geo:${ids.join(',')}:${key}`));
    },

    /** Drop geometry overrides of `ids` so they inherit again: only the dotted `paths` ('depth', 'bevel.preset', ...) or everything when omitted. */
    resetGeometry(paths = null, ids = ops.geometryTargets()) {
      ctx.edit((s) => {
        for (const id of ids) {
          const map = kindOf(s, id) === 'group' ? s.logo.overrides?.byGroup : s.logo.overrides?.byPart;
          if (!map || !Object.hasOwn(map, id)) continue;
          if (!paths) delete map[id];
          else {
            for (const path of paths) deletePath(map[id], path);
            if (!patchPaths(map[id]).length) delete map[id];
          }
        }
      });
    },

    setTool(tool) { ui.set('tool', tool); },
  };

  const dropGone = () => {
    const live = selection();
    if (live.length !== ui.parts.size) select(live);
  };
  ctx.store.on('change', dropGone);
  engine.on('sequence', dropGone);
  return ops;
}
