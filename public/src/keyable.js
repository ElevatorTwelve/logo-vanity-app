import { sampleTrack } from './tracks.js';
import { getPath, setPath } from './util.js';

/**
 * The table of keyable properties. Every entry is one parameter that can carry a keyframe track in the standard
 * `{t,v,interp,ease}` format. Adding the next keyable parameter is one line here (plus a default empty track in
 * schema.js and a `animated(...)` control in its panel); the timeline row, the keyframe toggle, evaluation in
 * `renderAt`, undo, save/load and the ease popover all follow from the table.
 *
 * `base` is the path of the static value and `track` the path of its key array, both relative to the Sequence.
 */
export const SEQ_KEYABLE = {
  'env:rotation': { label: 'Environment rotation', row: 'Env rotation', base: 'environment.rotation', track: 'environment.rotationTrack' },
  'env:intensity': { label: 'Environment intensity', row: 'Env intensity', base: 'environment.intensity', track: 'environment.intensityTrack' },
  'env:light': { label: 'Environment light', row: 'Env light', base: 'environment.lightIntensity', track: 'environment.lightIntensityTrack' },
  'env:haze': { label: 'Global haze', row: 'Haze', base: 'environment.haze', track: 'environment.hazeTrack' },
  'env:blur': { label: 'Background blur', row: 'Backdrop blur', base: 'environment.background.blur', track: 'environment.background.blurTrack' },
  'shadow:softness': { label: 'Shadow softness', row: 'Shadow softness', base: 'shadows.radius', track: 'shadows.radiusTrack' },
  'post:exposure': { label: 'Exposure', row: 'Exposure', base: 'post.exposure', track: 'post.exposureTrack' },
  'post:bloom': { label: 'Bloom strength', row: 'Bloom', base: 'post.bloom.strength', track: 'post.bloom.strengthTrack' },
  'post:bloomRadius': { label: 'Bloom radius', row: 'Bloom radius', base: 'post.bloom.radius', track: 'post.bloom.radiusTrack' },
  'post:bloomThreshold': { label: 'Bloom threshold', row: 'Bloom threshold', base: 'post.bloom.threshold', track: 'post.bloom.thresholdTrack' },
  'post:bloomKnee': { label: 'Bloom knee', row: 'Bloom knee', base: 'post.bloom.knee', track: 'post.bloom.kneeTrack' },
  'post:ca': { label: 'Chromatic aberration', row: 'Chromatic aberr.', base: 'post.chromaticAberration', track: 'post.chromaticAberrationTrack' },
  'post:grain': { label: 'Grain', row: 'Grain', base: 'post.grain', track: 'post.grainTrack' },
};

/**
 * Keyable light properties: `kind` is the value kind, `base` the path of the static value inside the light when it is
 * not the property itself. The track of property `p` lives in `light.tracks[p]`.
 */
export const LIGHT_KEYABLE = {
  intensity: { kind: 'scalar', label: 'Intensity' },
  color: { kind: 'color', label: 'Colour' },
  position: { kind: 'vec', n: 3, label: 'Position' },
  target: { kind: 'vec', n: 3, label: 'Target' },
  size: { kind: 'vec', n: 2, label: 'Size' },
  rotation: { kind: 'vec', n: 3, label: 'Rotation' },
  groundColor: { kind: 'color', label: 'Ground colour' },
  goboRotation: { kind: 'scalar', label: 'Gobo rotation', base: ['gobo', 'rotation'] },
  angle: { kind: 'scalar', label: 'Cone angle' },
  penumbra: { kind: 'scalar', label: 'Penumbra' },
  volDensity: { kind: 'scalar', label: 'Beam density', base: ['volumetric', 'density'] },
  volFalloff: { kind: 'scalar', label: 'Beam falloff', base: ['volumetric', 'falloff'] },
  volAnisotropy: { kind: 'scalar', label: 'Forward scatter', base: ['volumetric', 'anisotropy'] },
  volDust: { kind: 'scalar', label: 'Dust', base: ['volumetric', 'dust'] },
  volDustSize: { kind: 'scalar', label: 'Dust size', base: ['volumetric', 'dustSize'] },
  volDustSpeed: { kind: 'scalar', label: 'Dust speed', base: ['volumetric', 'dustSpeed'] },
};

export { getPath, setPath };

const SEQ_KEYABLE_IDS = Object.keys(SEQ_KEYABLE);

/**
 * Evaluate every sequence-level keyable property at time t: `{[id]: number}` (the static value when there are no keys).
 * @param {import('./schema.js').Sequence} seq
 * @param {number} t seconds
 * @param {Object<string,number>} [out] object to fill and return (a render loop passes one scratch object to avoid a per-frame allocation)
 */
export function evalKeyed(seq, t, out = {}) {
  for (const id of SEQ_KEYABLE_IDS) {
    const spec = SEQ_KEYABLE[id];
    out[id] = sampleTrack(getPath(seq, spec.track), t, getPath(seq, spec.base));
  }
  return out;
}

/** 5-point Gauss-Legendre nodes and weights on [-1, 1]. */
const GAUSS = [[-0.906179845938664, 0.2369268850561891], [-0.5384693101056831, 0.4786286704993665], [0, 0.5688888888888889], [0.5384693101056831, 0.4786286704993665], [0.906179845938664, 0.2369268850561891]];
/** Fixed subdivisions of an eased / smooth / bezier segment: the grid belongs to the segment, never to t. */
const SEGMENT_CELLS = 16;

const gauss = (f, a, b) => {
  const h = (b - a) / 2, m = (a + b) / 2;
  let s = 0;
  for (const [x, w] of GAUSS) s += w * f(m + h * x);
  return s * h;
};

/**
 * Integral of a scalar track from 0 to t (a drifting phase): continuous and a pure function of t, so a keyed speed never
 * jumps or flickers (multiplying t by a changing speed would). With no keys the result is exactly `base * t`.
 * Exact per segment: closed form for held (step) and plain linear segments, and for eased / smooth / bezier segments a fixed
 * 5-point quadrature on a grid that is anchored to the segment (only the last cell stretches to t), so the result is
 * monotonic in t for a non-negative speed.
 * @param {import('./tracks.js').TrackKey[]|undefined} keys
 * @param {number} t seconds
 * @param {number} base value used when the track is empty
 */
export function integrateTrack(keys, t, base) {
  if (!keys || !keys.length) return base * t;
  if (t <= 0) return 0;
  const f = (x) => sampleTrack(keys, x, base);
  const first = keys[0], last = keys[keys.length - 1];
  let sum = first.v * Math.min(t, first.t);
  if (t <= first.t) return sum;
  for (let i = 0; i + 1 < keys.length && keys[i].t < t; i++) {
    const a = keys[i], b = keys[i + 1];
    const len = b.t - a.t;
    if (!(len > 0)) continue;
    const d = Math.min(t, b.t) - a.t;
    if (a.interp === 'step') sum += a.v * d;
    else if (!a.ease && a.interp !== 'smooth' && a.interp !== 'bezier') sum += a.v * d + ((b.v - a.v) * d * d) / (2 * len);
    else {
      const cell = len / SEGMENT_CELLS;
      const whole = Math.min(SEGMENT_CELLS, Math.floor(d / cell));
      for (let c = 0; c < whole; c++) sum += gauss(f, a.t + c * cell, a.t + (c + 1) * cell);
      const rest = d - whole * cell;
      if (rest > 1e-12) sum += gauss(f, a.t + whole * cell, a.t + d);
    }
  }
  if (t > last.t) sum += last.v * (t - last.t);
  return sum;
}

/** Keyed values of the animation at one moment; every field is null when nothing is keyed (`progress` and `exitProgress` are 0..1). */
const NO_ANIM_KEYS = Object.freeze({ progress: null, exitProgress: null, params: null, exitParams: null });
const clamp01 = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);

/**
 * Evaluate the animation key tracks at time t: the intro and exit `progress` overrides (0..1) and the keyed style params
 * (`{name: value}`, intro and exit). Returns a shared frozen object when nothing is keyed, so an un-keyed shot allocates nothing per frame.
 * @param {import('./schema.js').AnimationDef} anim
 * @param {number} t seconds
 */
export function evalAnimKeyed(anim, t) {
  const exit = anim.exit;
  const prog = (keys) => (keys?.length ? clamp01(sampleTrack(keys, t, 0)) : null);
  const bag = (tracks) => {
    let out = null;
    if (tracks) for (const name of Object.keys(tracks)) if (tracks[name]?.length) (out ||= {})[name] = sampleTrack(tracks[name], t, 0);
    return out;
  };
  const progress = prog(anim.progressTrack), params = bag(anim.paramTracks);
  const exitProgress = exit ? prog(exit.progressTrack) : null, exitParams = exit ? bag(exit.paramTracks) : null;
  if (progress === null && !params && exitProgress === null && !exitParams) return NO_ANIM_KEYS;
  return { progress, exitProgress, params, exitParams };
}
