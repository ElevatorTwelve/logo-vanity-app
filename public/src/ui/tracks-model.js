import { sampleTrack } from '../tracks.js';
import { SEQ_KEYABLE, LIGHT_KEYABLE, getPath, setPath } from '../keyable.js';
import { TRANSFORM_PROPS, recordOf, ensureRecord, identityTransform, nameOf, ownEntry, deletedOf } from '../scene-graph.js';
import { getAnimation, exitParams } from '../animations.js';

/** Keyable light properties and their value kinds (the table lives in keyable.js). */
export const LIGHT_PROPS = LIGHT_KEYABLE;

/**
 * Where the clock puts the animation now, as 0..1: `fn(kind, t, id)` with kind `'intro'`, `'exit'` or `'part'` (the engine answers; main.js wires it).
 * A progress track starts from this value, so adding its first key changes nothing on screen.
 */
export const clockProbe = { fn: () => 0 };

/** Timeline row ids of the animation keys: `anim:progress`, `exit:progress`, `anim:p:<param>`, `exit:p:<param>` and `pprog:<partId>` (one part's own progress). */
export const INTRO_PROGRESS_ROW = 'anim:progress';
export const EXIT_PROGRESS_ROW = 'exit:progress';
const PARAM_ROW = /^(anim|exit):p:(.+)$/;
/** Split `pprog:<partId>` ; null for any other row. */
export const parsePartProgressRow = (rowId) => (rowId.startsWith('pprog:') && rowId.length > 6 ? { id: rowId.slice(6) } : null);

/** Timeline row of the independent camera-target keys (`camera.targetTrack`). */
export const CAMERA_TARGET_ROW = 'cam:target';

/** Light types that only fill the scene (no position in space): they have no viewport gizmo. */
export const FILL_LIGHT_TYPES = new Set(['sky', 'ambient']);

const hex2 = (x) => Math.round(Math.min(1, Math.max(0, x)) * 255).toString(16).padStart(2, '0');
const rgbToHex = (c) => `#${hex2(c[0])}${hex2(c[1])}${hex2(c[2])}`;

/** Light ids appear inside `light:<id>:<prop>` row ids, so they may not contain ':'. */
export const sanitizeLightId = (id) => String(id ?? '').replace(/[:\u0000-\u001f]+/g, '-').trim();

/** Make every light id a non-empty, ':'-free, unique string (project files and old autosaves may hold anything). */
export function sanitizeLightIds(seq) {
  const seen = new Set();
  seq.lights.forEach((l, i) => {
    let id = sanitizeLightId(l.id) || `light-${i}`;
    for (let n = 2; seen.has(id); n++) id = `${sanitizeLightId(l.id) || `light-${i}`}-${n}`;
    seen.add(id);
    l.id = id;
  });
}

/** Split `light:<id>:<prop>` at the first and last ':' (the id itself is never trusted to be ':'-free). */
export function parseLightRow(rowId) {
  if (!rowId.startsWith('light:')) return null;
  const last = rowId.lastIndexOf(':');
  return last > 5 ? { id: rowId.slice(6, last), prop: rowId.slice(last + 1) } : null;
}

/** Split `obj:<objectId>:<prop>` (scene object transform rows) at the first and last ':'. */
export function parseObjectRow(rowId) {
  if (!rowId.startsWith('obj:')) return null;
  const last = rowId.lastIndexOf(':');
  return last > 3 ? { id: rowId.slice(4, last), prop: rowId.slice(last + 1) } : null;
}

/**
 * Describe a keyable property by id: `obj:<objectId>:<position|rotation|scale>`, `light:<lightId>:<prop>`, or any id of SEQ_KEYABLE (keyable.js).
 * @returns {{kind:'scalar'|'vec'|'color', label:string, track:(seq:Object,create?:boolean)=>Object[]|null, base:(seq:Object)=>*, setBase:(seq:Object,v:*)=>void, clear:(seq:Object)=>void}|null}
 */
export function describe(id) {
  const object = parseObjectRow(id);
  if (object) {
    const { id: a, prop } = object;
    if (!TRANSFORM_PROPS.includes(prop)) return null;
    return {
      kind: 'vec', label: `${a} / ${prop}`,
      track(seq, create) {
        const rec = create ? ensureRecord(seq, a) : recordOf(seq, a);
        if (!rec) return null;
        if (create && !rec.tracks[prop]) rec.tracks[prop] = [];
        return rec.tracks[prop] || null;
      },
      base: (seq) => recordOf(seq, a)?.transform[prop] ?? identityTransform()[prop],
      setBase(seq, v) { ensureRecord(seq, a).transform[prop] = v; },
      clear(seq) { const rec = recordOf(seq, a); if (rec?.tracks) delete rec.tracks[prop]; },
    };
  }
  const animation = describeAnimation(id);
  if (animation) return animation;
  const parsed = parseLightRow(id);
  if (parsed) {
    const { id: a, prop: b } = parsed;
    const prop = LIGHT_PROPS[b];
    if (!prop) return null;
    const light = (seq) => seq.lights.find((l) => l.id === a);
    return {
      kind: prop.kind, label: `${a} / ${prop.label}`,
      track(seq, create) {
        const l = light(seq);
        if (!l) return null;
        l.tracks ||= {};
        if (create && !l.tracks[b]) l.tracks[b] = [];
        return l.tracks[b] || null;
      },
      base: (seq) => getPath(light(seq), prop.base || [b]),
      setBase(seq, v) {
        const l = light(seq);
        if (l) setPath(l, prop.base || [b], v);
      },
      clear(seq) { const l = light(seq); if (l?.tracks) delete l.tracks[b]; },
    };
  }
  if (id === CAMERA_TARGET_ROW) {
    return {
      kind: 'vec', label: 'Camera target',
      track: (seq, create) => (create ? (seq.camera.targetTrack ||= []) : seq.camera.targetTrack),
      base: (seq) => seq.camera.keyframes[0].target,
      setBase(seq, v) { for (const k of seq.camera.keyframes) k.target = copy(v); },
      clear(seq) { seq.camera.targetTrack = []; },
    };
  }
  const spec = SEQ_KEYABLE[id];
  if (!spec) return null;
  return {
    kind: 'scalar', label: spec.label,
    track(seq, create) {
      const keys = getPath(seq, spec.track);
      if (keys || !create) return keys;
      setPath(seq, spec.track, []);
      return getPath(seq, spec.track);
    },
    base: (seq) => getPath(seq, spec.base),
    setBase(seq, v) { setPath(seq, spec.base, v); },
    clear(seq) { setPath(seq, spec.track, []); },
  };
}

/** Descriptor of an animation row (see `describe`), or null. Progress rows have no static value: writing one with no keys adds a key. */
function describeAnimation(id) {
  const progress = (kind, block, label) => ({
    kind: 'scalar', label, autoKey: true, interp: 'linear',
    track: (seq, create) => (create ? (block(seq).progressTrack ||= []) : block(seq).progressTrack),
    base: (seq, t = 0) => clockProbe.fn(kind, t),
    setBase() {},
    clear(seq) { block(seq).progressTrack = []; },
  });
  if (id === INTRO_PROGRESS_ROW) return progress('intro', (seq) => seq.animation, 'Intro progress');
  if (id === EXIT_PROGRESS_ROW) return progress('exit', (seq) => seq.animation.exit, 'Exit progress');
  const part = parsePartProgressRow(id);
  if (part) {
    const entry = (seq, create) => (create ? ownEntry(seq.animation.partOverrides, part.id) : Object.hasOwn(seq.animation.partOverrides, part.id) ? seq.animation.partOverrides[part.id] : null);
    return {
      kind: 'scalar', label: `${part.id} / progress`, autoKey: true, interp: 'linear',
      track: (seq, create) => {
        const o = entry(seq, create);
        if (!o) return null;
        if (create && !o.progressTrack) o.progressTrack = [];
        return o.progressTrack || null;
      },
      base: (seq, t = 0) => clockProbe.fn('part', t, part.id),
      setBase() {},
      clear(seq) {
        const o = entry(seq);
        if (!o) return;
        delete o.progressTrack;
        if (!Object.keys(o).length) delete seq.animation.partOverrides[part.id];
      },
    };
  }
  const m = PARAM_ROW.exec(id);
  if (!m) return null;
  const [, which, key] = m;
  const block = (seq) => (which === 'exit' ? seq.animation.exit : seq.animation);
  return {
    kind: 'scalar', label: `${which === 'exit' ? 'Exit' : 'Intro'} ${key}`,
    track: (seq, create) => {
      const b = block(seq);
      if (create) { b.paramTracks ||= {}; if (!b.paramTracks[key]) b.paramTracks[key] = []; }
      return b.paramTracks?.[key] || null;
    },
    base: (seq) => {
      const a = seq.animation;
      if (which === 'exit') {
        const style = getAnimation(a.exit.style) || getAnimation('tracking-z');
        return exitParams(style, a.style === a.exit.style ? a.params : {}, a.exit.params)[key];
      }
      return a.params[key] ?? getAnimation(a.style)?.defaults[key];
    },
    setBase(seq, v) { block(seq).params[key] = v; },
    clear(seq) { if (block(seq).paramTracks) delete block(seq).paramTracks[key]; },
  };
}

/** Index of the key within `eps` seconds of t, or -1. */
export function keyIndexAt(track, t, eps) {
  if (!track) return -1;
  return track.findIndex((k) => Math.abs(k.t - t) <= eps);
}

const copy = (v) => (Array.isArray(v) ? v.slice() : v);

/** Current value of a property at time t (colours as '#rrggbb'). */
export function valueAt(seq, id, t) {
  const d = describe(id);
  const track = d.track(seq);
  if (!track || !track.length) return copy(d.base(seq, t));
  const v = sampleTrack(track, t, d.base(seq, t), d.kind === 'color');
  return d.kind === 'color' ? rgbToHex(v) : copy(v);
}

/** 'none' | 'some' (animated, no key at t) | 'at' (key at t). */
export function keyState(seq, id, t, eps) {
  const track = describe(id)?.track(seq);
  if (!track || !track.length) return 'none';
  return keyIndexAt(track, t, eps) >= 0 ? 'at' : 'some';
}

/**
 * The Euler triple (degrees, XYZ order) that turns the same way as `rot` and lies nearest `ref`: each component moved by whole turns,
 * and the alternate solution (x + 180, 180 - y, z + 180) tried too. Keys written this way interpolate the short way (170 to 185, not to -175).
 */
export function nearestRotation(rot, ref) {
  const wrap = (v, r) => v + 360 * Math.round((r - v) / 360);
  const options = [rot, [rot[0] + 180, 180 - rot[1], rot[2] + 180]].map((c) => c.map((v, i) => wrap(v, ref[i])));
  const cost = (c) => c.reduce((n, v, i) => n + Math.abs(v - ref[i]), 0);
  const best = cost(options[1]) < cost(options[0]) - 1e-9 ? options[1] : options[0];
  return best.map((v) => +v.toFixed(4));
}

/**
 * Write a value at time t: edits the base value when the property has no keys, otherwise sets / inserts a key at t.
 * @param {Object} seq draft sequence
 */
export function writeValue(seq, id, t, v, eps) {
  const d = describe(id);
  let track = d.track(seq);
  if (!track || !track.length) {
    if (!d.autoKey) { d.setBase(seq, copy(v)); return; }
    track = d.track(seq, true);
  }
  const i = keyIndexAt(track, t, eps);
  if (parseLightRow(id)?.prop === 'rotation') {
    const others = track.filter((_, k) => k !== i);
    if (others.length) v = nearestRotation(v, others.reduce((best, k) => (Math.abs(k.t - t) < Math.abs(best.t - t) ? k : best)).v);
  }
  if (i >= 0) track[i].v = copy(v);
  else {
    const prev = [...track].reverse().find((k) => k.t < t);
    track.push({ t, v: copy(v), interp: prev?.interp || d.interp || 'smooth' });
    track.sort((a, b) => a.t - b.t);
  }
}

/** Add a key at t holding the current value, or remove the key that is there. */
export function toggleKey(seq, id, t, eps) {
  const d = describe(id);
  const current = valueAt(seq, id, t);
  const track = d.track(seq, true);
  const i = keyIndexAt(track, t, eps);
  if (i >= 0) {
    const [gone] = track.splice(i, 1);
    if (!track.length) { d.clear(seq); d.setBase(seq, copy(gone.v)); }
    return;
  }
  track.push({ t, v: current, interp: d.interp || 'smooth' });
  track.sort((a, b) => a.t - b.t);
}

/** Key every transform property (position, rotation, scale) of an object at t with its current value. */
export function keyObject(seq, id, t, eps) {
  for (const prop of TRANSFORM_PROPS) {
    const rowId = `obj:${id}:${prop}`;
    const value = valueAt(seq, rowId, t);
    const track = describe(rowId).track(seq, true);
    const i = keyIndexAt(track, t, eps);
    if (i >= 0) { track[i].v = value; continue; }
    const prev = [...track].reverse().find((k) => k.t < t);
    track.push({ t, v: value, interp: prev?.interp || 'smooth' });
    track.sort((a, b) => a.t - b.t);
  }
}

/** Key array of a timeline row ('cam' or a property id). */
export function rowKeys(seq, rowId) {
  if (rowId === 'cam') return seq.camera.keyframes;
  return describe(rowId)?.track(seq) || null;
}

/** Retime a key; returns its new index after re-sorting. Collisions with another key are rejected. */
export function moveKey(seq, rowId, index, t, eps) {
  const keys = rowKeys(seq, rowId);
  const k = keys[index];
  if (keys.some((o, i) => i !== index && Math.abs(o.t - t) < eps)) return index;
  k.t = t;
  keys.sort((a, b) => a.t - b.t);
  return keys.indexOf(k);
}

/** Timeline rows for every animated track in the sequence. `partName(id)` names plain logo parts. */
export function trackRows(seq, partName) {
  const rows = [{ id: 'cam', label: 'Camera' }];
  if (seq.camera.targetTrack?.length) rows.push({ id: CAMERA_TARGET_ROW, label: 'Camera target' });
  for (const l of seq.lights) {
    for (const prop of Object.keys(LIGHT_PROPS)) if (l.tracks?.[prop]?.length) rows.push({ id: `light:${l.id}:${prop}`, label: `${l.id} / ${LIGHT_PROPS[prop].label}` });
  }
  const deleted = new Set(deletedOf(seq));
  for (const rec of [...seq.scene.groups, ...seq.scene.primitives, ...Object.values(seq.scene.parts)]) {
    if (deleted.has(rec.id)) continue;
    for (const prop of TRANSFORM_PROPS) if (rec.tracks?.[prop]?.length) rows.push({ id: `obj:${rec.id}:${prop}`, label: `${nameOf(seq, rec.id, partName)} ${prop}` });
  }
  for (const [id, spec] of Object.entries(SEQ_KEYABLE)) if (getPath(seq, spec.track)?.length) rows.push({ id, label: spec.row });
  const a = seq.animation;
  if (a.progressTrack?.length) rows.push({ id: INTRO_PROGRESS_ROW, label: 'Intro progress' });
  for (const key of Object.keys(a.paramTracks || {})) if (a.paramTracks[key]?.length) rows.push({ id: `anim:p:${key}`, label: `Intro ${key}` });
  if (a.exit.progressTrack?.length) rows.push({ id: EXIT_PROGRESS_ROW, label: 'Exit progress' });
  for (const key of Object.keys(a.exit.paramTracks || {})) if (a.exit.paramTracks[key]?.length) rows.push({ id: `exit:p:${key}`, label: `Exit ${key}` });
  for (const [id, ov] of Object.entries(a.partOverrides)) if (ov.progressTrack?.length && !deleted.has(id)) rows.push({ id: `pprog:${id}`, label: `${nameOf(seq, id, partName)} progress` });
  return rows;
}
