import { clonePlain } from '../util.js';
import { normalizeSequence } from '../schema.js';
import { evaluateShotCamera } from '../camera-path.js';
import { objectFrame, recordOf } from '../scene-graph.js';

/** World position of a scene object at t (the camera follow lookup); `partCenter(id)` gives a logo part's rest centre. */
const positionFinder = (seq, partCenter) => (id, t) => (recordOf(seq, id) || partCenter(id) ? objectFrame(seq, id, t, partCenter).world.elements.slice(12, 15) : null);

/** Spacing of the baked target samples when a followed object is turned into a fixed target track. */
const BAKE_STEP = 0.25;

/**
 * User presets: the Sequence "look" (camera, lights, environment, material defaults, animation, post, shadows, geometry defaults)
 * saved from the current document, without anything that belongs to one logo unless `includeObjects` is set.
 */

/**
 * Strip data that cannot travel between sessions or logos from a normalized Sequence copy.
 * Without `includeObjects` a camera that follows an object is baked into a target track (the object will not exist in another
 * logo) and `follow` is cleared; `partCenter(id)` supplies the rest centre of logo parts for that bake.
 * @param {import('../schema.js').Sequence} seq
 * @param {{includeObjects?:boolean, partCenter?:(id:string)=>number[]|undefined}} [opts]
 */
export function extractLook(seq, { includeObjects = false, partCenter = () => undefined } = {}) {
  const look = clonePlain(seq);
  delete look.name;
  delete look.version;
  look.meta = { duration: look.meta.duration, seed: look.meta.seed };
  look.camera.baked = null;
  delete look.logo.fitWidth;
  const env = look.environment;
  if (env.background?.imageUrl) { env.background.imageUrl = null; env.background.enabled = false; }
  if (env.kind === 'hdr') { env.kind = 'procedural'; env.hdrUrl = null; env.hdrFormat = null; }
  for (const l of look.lights) if (l.gobo?.imageUrl) { l.gobo.imageUrl = null; l.gobo.enabled = false; }
  if (!includeObjects) {
    if (look.camera.follow) {
      const find = positionFinder(seq, partCenter);
      const keys = new Set(seq.camera.keyframes.map((k) => k.t));
      for (let t = 0; t < seq.meta.duration; t += BAKE_STEP) keys.add(+t.toFixed(4));
      keys.add(seq.meta.duration);
      look.camera.targetTrack = [...keys].sort((a, b) => a - b).map((t) => ({ t, v: evaluateShotCamera(seq, t, find).target.map((v) => +v.toFixed(5)), interp: 'linear' }));
      look.camera.follow = null;
    }
    look.materials = { default: look.materials.default, byPart: {}, byGroup: {} };
    look.animation.partOverrides = {};
    look.logo.partOffsets = {};
    look.logo.overrides = { byPart: {}, byGroup: {} };
    look.scene = { groups: [], primitives: [], parts: {} };
  }
  return look;
}

/**
 * The Preset (see presets/index.js) of a stored user preset. Camera distances are re-framed for the aspect of the current output
 * (the built-in presets frame with `fitDistance`, which scales with 1/aspect for a fixed logo width): positions move along the line to
 * their target by savedAspect / currentAspect, tangents and the DOF focus distance scale likewise.
 * @param {{id:string,name:string,description:string,tags:string[],includeObjects:boolean,frame:{aspect:number},look:Object}} rec
 */
export function userPresetToPreset(rec) {
  return {
    id: rec.id, name: rec.name, description: rec.description, tags: rec.tags, user: true, includesObjects: rec.includeObjects,
    build(ctx) {
      const seq = clonePlain(rec.look);
      const r = (rec.frame?.aspect || ctx.aspect) / ctx.aspect;
      if (Math.abs(r - 1) > 1e-3) {
        const full = normalizeSequence(seq);
        const centers = new Map((ctx.parts || []).map((p) => [p.id, p.center]));
        const find = positionFinder(full, (id) => centers.get(id));
        for (const k of seq.camera?.keyframes || []) {
          // scale around the target the shot really looks at when this key plays (follow / target track / the key's own target)
          const tgt = evaluateShotCamera(full, k.t ?? 0, find).target;
          if (k.position) k.position = k.position.map((v, i) => +(tgt[i] + (v - tgt[i]) * r).toFixed(5));
          for (const tn of ['tangentIn', 'tangentOut']) if (k[tn]) k[tn] = k[tn].map((v) => +(v * r).toFixed(5));
        }
        if (Number.isFinite(seq.camera?.dof?.focusDistance)) seq.camera.dof.focusDistance *= r;
      }
      return normalizeSequence({ ...seq, name: rec.name });
    },
  };
}
