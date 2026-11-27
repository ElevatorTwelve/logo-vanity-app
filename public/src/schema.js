/**
 * The Sequence: one plain JSON document describing an entire shot.
 * The engine is a pure function of (logo geometry, Sequence, time t).
 * Presets build Sequences; the UI edits them. Everything is seconds / world units / degrees.
 */
import { deepMerge, clonePlain } from './util.js';
import { BEVEL_DEFAULTS, cleanPoints } from './bevel-profiles.js';
import { getAnimation } from './animations.js';
import { normalizeScene, isSafeKey } from './scene-graph.js';
import { normalizeOverrides } from './geometry-overrides.js';
import { SEQ_KEYABLE, LIGHT_KEYABLE, getPath, setPath } from './keyable.js';
import { cleanTrack, cleanFollow, cleanEmission, cleanEmissionOverrides } from './sequence-clean.js';
import { cleanBakedCamera, cleanExchange } from './camera-path.js';

/**
 * @typedef {Object} Meta
 * @property {number} fps frames per second
 * @property {number} duration seconds
 * @property {number} width output width in pixels
 * @property {number} height output height in pixels
 * @property {number} seed master seed for all deterministic randomness
 */

/**
 * @typedef {Object} LogoParams
 * @property {number} fitWidth world width the logo is scaled to (default 10)
 * @property {number} depth extrusion depth (world units)
 * @property {number} bevelSize bevel inset (world units); 0 disables bevel
 * @property {number} bevelThickness bevel depth along Z
 * @property {number} bevelSegments bevel round-over segments (smooth highlight roll-off)
 * @property {number} curveSegments curve quality: 24 = default; curves are tessellated adaptively (tolerance scales with it), higher = smoother
 * @property {number} creaseAngle degrees; side/bevel normals smooth below this angle, crisp above
 * @property {number} hairlineDepth a part's default extrusion depth is at most this many times its own stroke thickness, so hairlines read as fine wires, not fins (0 = off); the per-part depth offset is added on top
 * @property {number} uvScale world units per texture repeat is 1/uvScale
 * @property {import('./bevel-profiles.js').BevelParams} bevel Cinema 4D style cap control: profile preset, bulge, inward/outward, join, linked back cap. `size`/`depth`/`segments` inside it override bevelSize/bevelThickness/bevelSegments when set
 * @property {Object<string,{depth?:number,z?:number}>} partOffsets per-part extra depth and Z shift
 * @property {{byPart:Object<string,Object>,byGroup:Object<string,Object>}} overrides per-object and per-group geometry: partial `logo` fields (depth, hairlineDepth, bevelSize, bevelThickness, bevelSegments, creaseAngle, uvScale, bevel); resolution part > nearest group > these defaults (see geometry-overrides.js)
 */

/**
 * @typedef {Object} CameraKey
 * @property {number} t seconds
 * @property {number[]} position [x,y,z]
 * @property {number[]} target [x,y,z]
 * @property {number} fov vertical degrees
 * @property {number} roll degrees
 * @property {'linear'|'bezier'} interp path type for the segment starting at this key
 * @property {string|number[]} ease temporal easing of the segment: name or [x1,y1,x2,y2]
 * @property {number[]} [tangentOut] optional bezier control offset from this key's position
 * @property {number[]} [tangentIn] optional bezier control offset (back) from this key's position
 */

/**
 * @typedef {Object} CameraFollow
 * @property {string} id scene object (part, group or primitive) the camera target follows
 * @property {number[]} offset [x,y,z] world offset added to the object's pivot position
 */

/**
 * @typedef {Object} CameraShake
 * @property {number} amount positional shake amplitude (world units, 0 = off)
 * @property {number} rotation rotational shake amplitude (degrees)
 * @property {number} frequency noise frequency in Hz
 * @property {number} seed integer seed
 */

/**
 * @typedef {Object} Dof
 * @property {boolean} enabled
 * @property {number|null} focusDistance world distance; null = distance to camera target
 * @property {number} aperture lens radius in world units (bokeh size); only visible when rendering with samples > 1
 */

/**
 * @typedef {Object} LightDef
 * @property {string} id
 * @property {'area'|'spot'|'point'|'directional'|'sky'|'ambient'} type sky = hemisphere (colour above, `groundColor` below), ambient = flat fill; both ignore position / target and light every material evenly, metals and glass included (their radiance is also added to the specular term)
 * @property {string} color '#rrggbb'
 * @property {number} intensity area: nits, spot/point: candela, directional: lux
 * @property {number[]} position
 * @property {number[]} target aim point (area/spot/directional)
 * @property {number[]} size [w,h] for area lights
 * @property {'rect'|'disc'} [shape] area lights: rectangle (default) or disc (an ellipse with the same width and height; a circle when equal)
 * @property {'target'|'rotation'} [aim] area lights: 'target' (default; faces `target`) or 'rotation' (faces along `rotation`)
 * @property {number[]} [rotation] area lights in rotation mode: [x,y,z] degrees, three.js Euler order 'XYZ'; [0,0,0] shines along world -Z (keyable)
 * @property {boolean} [visibleInRender] area lights: draw the light plane as a glowing surface in renders and exports (default off)
 * @property {number} angle spot cone half-angle in degrees
 * @property {number} penumbra 0..1
 * @property {boolean} castShadow (spot/point/directional; area lights cannot cast shadows in three.js)
 * @property {boolean} [enabled] false switches the light off (default on)
 * @property {string} [groundColor] '#rrggbb' lower hemisphere colour of a sky light (keyframable)
 * @property {GoboDef} [gobo] pattern projected by a spot light
 * @property {VolumetricDef} [volumetric] visible light beam (spot / point / directional)
 * @property {Object<string,TrackKeyLike[]>} tracks keyframe tracks ({t,v,interp,ease}) named after the properties of LIGHT_KEYABLE (keyable.js): intensity, color, position, target, size, groundColor, goboRotation, angle, penumbra, volDensity, volFalloff, volAnisotropy, volDust, volDustSize, volDustSpeed
 */

/**
 * @typedef {Object} GoboDef
 * @property {boolean} enabled
 * @property {'blinds'|'panes'|'foliage'|'breakup'|'radial'|'grid'|'image'} pattern code-generated pattern (gobos.js) or 'image' for an upload
 * @property {number} scale pattern size relative to the cone (1 = default, larger = bigger features)
 * @property {number} rotation degrees; keyframable through tracks.goboRotation
 * @property {number} softness 0..1 edge blur
 * @property {number} seed integer seed of the generated patterns
 * @property {string|null} imageUrl data URL of the uploaded gobo image (pattern 'image')
 * @property {string} imageName file name of the upload
 */

/**
 * @typedef {Object} VolumetricDef
 * @property {boolean} enabled
 * @property {number} density how much haze the beam passes through
 * @property {number} falloff 0 = even along the beam, 1 = physical inverse-square fade
 * @property {number} anisotropy forward scattering 0..0.9 (brighter when looking towards the light)
 * @property {boolean} occlude the logo casts a shadow into the beam
 * @property {number} dust 0..1 amount of lit dust particles
 * @property {number} dustSize particle size multiplier
 * @property {number} dustSpeed drift speed multiplier
 */

/**
 * @typedef {Object} Background
 * @property {boolean} enabled false = transparent exactly as before
 * @property {'image'|'environment'} source uploaded image or the (blurred) environment map
 * @property {string|null} imageUrl data URL of the uploaded image
 * @property {string} imageName
 * @property {number} blur 0..1 defocus amount
 * @property {number} brightness linear multiplier
 * @property {number} rotation degrees about Y
 * @property {number} span horizontal degrees the image covers on the backdrop sphere (360 = equirectangular panorama)
 */

/**
 * @typedef {Object} TrackKeyLike
 * @property {number} t
 * @property {*} v
 * @property {string} [interp] 'linear'|'smooth'|'step'|'bezier'
 * @property {string|number[]} [ease]
 */

/**
 * @typedef {Object} Environment
 * @property {'procedural'|'hdr'} kind
 * @property {string} preset studio-softbox|dark-strips|warm-sunset-dome|cold-moon|neutral-gray|cold-steel|soft-wrap|overcast|dusty-warm|anamorphic|single-softbox|space-sun|heat-forge|sunrise-dome|concrete-cold|retro-sunset|golden-hour|gallery-dark|night-street (see environments.js ENV_PRESETS)
 * @property {string|null} hdrUrl URL of a .hdr/.exr (blob URLs allowed)
 * @property {'hdr'|'exr'|null} hdrFormat required for blob URLs without extension
 * @property {number} intensity reflection / IBL strength
 * @property {number} lightIntensity soft light from the environment (spherical-harmonic probe) on every material, metals and glass included (diffuse light, plus the same radiance added to the specular term), 0 = off; additive on top of the reflections that `intensity` controls
 * @property {number} haze 0..1 global haze added to every volumetric light
 * @property {TrackKeyLike[]} hazeTrack keyframed haze; also `lightIntensityTrack`, `background.blurTrack`, `shadows.radiusTrack` and the `post` tracks: every keyable parameter is listed in SEQ_KEYABLE (keyable.js)
 * @property {TrackKeyLike[]} lightIntensityTrack keyframed `lightIntensity`
 * @property {Background} background backdrop sphere; never lights or reflects
 * @property {number} rotation degrees about Y
 * @property {TrackKeyLike[]} rotationTrack keyframed rotation degrees; overrides `rotation` when non-empty
 * @property {TrackKeyLike[]} intensityTrack keyframed intensity
 */

/**
 * @typedef {Object} MaterialSlot
 * @property {string} base material library id (see materials.js MATERIAL_IDS)
 * @property {Object} [overrides] glow / flicker / pulse emission controls (glow, glowRadius, flicker, flickerRate, pulse, pulseRate, emitLight; see emission.js) plus color, roughness, metalness, emissive, emissiveIntensity, clearcoat, clearcoatRoughness, opacity, envMapIntensity, bumpScale, iridescence, sheen, ...
 */

/**
 * @typedef {Object} PartMaterials
 * @property {MaterialSlot} face front/back caps
 * @property {MaterialSlot} bevel rounded edge
 * @property {MaterialSlot} side extrusion walls
 * @property {MaterialSlot} [cut] interior fracture faces of shattered pieces (default 'cut-metal'); only visible while shards are apart
 */

/**
 * @typedef {Object} AnimationDef
 * @property {string} style registered animation id (animations.js)
 * @property {Object} params style specific parameters (see each style's defaults)
 * @property {number} start seconds before the first part begins
 * @property {number} duration seconds each part takes
 * @property {number} stagger seconds between consecutive parts
 * @property {'ltr'|'rtl'|'center-out'|'random'} order
 * @property {Object<string,{delay?:number,duration?:number,style?:string,params?:Object,progressTrack?:TrackKeyLike[]}>} partOverrides keyed by part id;
 *   `progressTrack` (0..1 keys) replaces the clock for that part's intro, so single letters can be keyed in or out by hand
 * @property {TrackKeyLike[]} progressTrack empty = the clock drives the intro. With keys, 0..1 progress across all parts replaces the clock (hold, reverse, ease by hand)
 * @property {Object<string,TrackKeyLike[]>} paramTracks keys for the numeric style params listed in the style's `keyable` (name -> keys)
 * @property {{enabled:boolean,style:string,start:number|null,duration:number,stagger:number,order:'ltr'|'rtl'|'center-out'|'random',params:Object}} exit
 *   optional outro: plays a registered style out (reversed, or its `evaluateOut`) after `start` seconds (null = finish exactly at the
 *   end of the shot). Disabled by default. When `style` equals the intro style, the intro `params` are inherited under `params`.
 *   `progressTrack` and `paramTracks` work like the intro's.
 */

/**
 * @typedef {Object} Post
 * @property {'aces'|'agx'|'neutral'|'none'} toneMapping
 * @property {number} exposure
 * @property {TrackKeyLike[]} exposureTrack
 * @property {{enabled:boolean,strength:number,radius:number,threshold:number,knee:number,strengthTrack:TrackKeyLike[]}} bloom
 * @property {number} chromaticAberration 0..1 (subtle: 0.1-0.3)
 * @property {number} grain 0..1 (subtle: 0.03-0.08)
 */

/**
 * @typedef {Object} Emission
 * @property {boolean} enabled false = emissive materials do not light or reflect in other surfaces (no cost, frames identical to a sequence without the field)
 * @property {'low'|'medium'|'high'} quality how many emitters get a proxy light (2, 4, 8)
 * @property {number} strength multiplier of the light the emitters cast on the scene
 */

/**
 * @typedef {Object} Shadows
 * @property {boolean} enabled
 * @property {number} radius soft-shadow blur
 * @property {{enabled:boolean,y:number,opacity:number}} catcher optional ground plane that renders only its shadow (into alpha)
 */

/**
 * @typedef {Object} Sequence
 * @property {number} version
 * @property {string} name
 * @property {{partOffsets:Object,partOverrides:Object,byGroup:Object,byPart:Object}|null} presetBase what the last applied preset authored for per-part data (null = none): lets "keep my objects" tell the user's edits from the preset's own entries; travels with undo, save and load
 * @property {Meta} meta
 * @property {LogoParams} logo
 * @property {{keyframes:CameraKey[],shake:CameraShake,dof:Dof,targetTrack:TrackKeyLike[],follow:CameraFollow|null,baked:import('./camera-path.js').BakedCamera|null,exchange:import('./camera-path.js').CameraExchange}} camera `targetTrack` (empty = unused): independent keys of the camera target (`v` = [x,y,z]); when set it replaces the per-key `target` of `keyframes`. `follow` (null = unused): the target is a scene object's position plus an offset and replaces both
 * @property {LightDef[]} lights
 * @property {Environment} environment
 * @property {{default:PartMaterials,byPart:Object<string,Partial<PartMaterials>>,byGroup:Object<string,Partial<PartMaterials>>}} materials
 *   resolution per slot: byPart[object] > byGroup[nearest ancestor group] > default (byPart also holds primitives)
 * @property {{groups:Object[],primitives:Object[],parts:Object<string,Object>,deletedParts:string[],shy:string[]}} scene user scene objects: groups (nulls), primitives and per-part
 *   parent/transform/tracks; `deletedParts` = logo parts the user deleted (gone from every render, restorable), `shy` = objects hidden in the viewport only (still in every export); see scene-graph.js for the record shapes and the transform order
 * @property {AnimationDef} animation
 * @property {Post} post
 * @property {Shadows} shadows
 * @property {Emission} emission emissive materials as light sources (see emission.js)
 */

const KEY_DEFAULT = { t: 0, position: [0, 0, 14], target: [0, 0, 0], fov: 32, roll: 0, interp: 'linear', ease: 'linear' };

const LIGHT_DEFAULT = {
  id: 'light', type: 'area', color: '#ffffff', intensity: 10, position: [0, 4, 8], target: [0, 0, 0],
  size: [6, 3], angle: 35, penumbra: 0.6, castShadow: false, tracks: {},
};

/** Defaults filled into a light's `gobo` / `volumetric` when present. */
export const GOBO_DEFAULT = { enabled: true, pattern: 'blinds', scale: 1, rotation: 0, softness: 0.15, seed: 1, imageUrl: null, imageName: '' };
export const VOLUMETRIC_DEFAULT = { enabled: true, density: 0.5, falloff: 0.5, anisotropy: 0.45, occlude: true, dust: 0.5, dustSize: 1, dustSpeed: 0.5 };
export const BACKGROUND_DEFAULT = { enabled: false, source: 'image', imageUrl: null, imageName: '', blur: 0.6, brightness: 1, rotation: 0, span: 360 };

const SLOT_DEFAULT = { base: 'clay-gray', overrides: {} };

/**
 * A complete, valid default Sequence: static camera, empty light rig, clay material, no animation.
 * @returns {Sequence}
 */
export function createDefaultSequence() {
  return {
    version: 1,
    name: 'Untitled',
    presetBase: null,
    meta: { fps: 24, duration: 6, width: 1920, height: 1080, seed: 1 },
    logo: {
      fitWidth: 10, depth: 1.1, bevelSize: 0.07, bevelThickness: 0.07, bevelSegments: 6,
      curveSegments: 24, creaseAngle: 48, hairlineDepth: 10, uvScale: 0.25, bevel: { ...BEVEL_DEFAULTS, back: {} }, partOffsets: {}, overrides: { byPart: {}, byGroup: {} },
    },
    camera: {
      keyframes: [{ ...KEY_DEFAULT }],
      shake: { amount: 0, rotation: 0, frequency: 1.4, seed: 7 },
      dof: { enabled: false, focusDistance: null, aperture: 0.05 },
      targetTrack: [],
      follow: null,
      baked: null,
      exchange: { metresPerUnit: 1, originMetres: [0, 0, 0], sensorHeight: 20.25 },
    },
    lights: [],
    environment: {
      kind: 'procedural', preset: 'neutral-gray', hdrUrl: null, hdrFormat: null,
      intensity: 1, rotation: 0, rotationTrack: [], intensityTrack: [],
      lightIntensity: 0, haze: 0, lightIntensityTrack: [], hazeTrack: [], background: { ...BACKGROUND_DEFAULT, blurTrack: [] },
    },
    materials: {
      default: { face: { ...SLOT_DEFAULT }, bevel: { ...SLOT_DEFAULT }, side: { ...SLOT_DEFAULT } },
      byPart: {},
      byGroup: {},
    },
    animation: {
      style: 'none', params: {}, start: 0, duration: 1.5, stagger: 0, order: 'ltr', partOverrides: {}, progressTrack: [], paramTracks: {},
      exit: { enabled: false, style: 'tracking-z', start: null, duration: 1.4, stagger: 0, order: 'ltr', params: {}, progressTrack: [], paramTracks: {} },
    },
    post: {
      toneMapping: 'aces', exposure: 1, exposureTrack: [],
      bloom: { enabled: true, strength: 0.25, radius: 0.5, threshold: 1.0, knee: 0.5, strengthTrack: [], radiusTrack: [], thresholdTrack: [], kneeTrack: [] },
      chromaticAberration: 0, grain: 0, chromaticAberrationTrack: [], grainTrack: [],
    },
    shadows: { enabled: true, radius: 4, radiusTrack: [], catcher: { enabled: false, y: -2.2, opacity: 0.45 } },
    scene: { groups: [], primitives: [], parts: {}, deletedParts: [], shy: [] },
    emission: { enabled: false, quality: 'medium', strength: 1 },
  };
}

const isObject = (v) => !!v && typeof v === 'object' && !Array.isArray(v);

/** Sanitise the key tracks of an animation block (`progressTrack`, `paramTracks`): finite keys only, empty tracks dropped, only the style's keyable params. */
function cleanAnimationTracks(block) {
  block.progressTrack = cleanTrack(block.progressTrack);
  const clean = {};
  const tracks = isObject(block.paramTracks) ? block.paramTracks : {};
  const keyable = getAnimation(block.style)?.keyable || [];
  for (const name of Object.keys(tracks)) {
    if (!isSafeKey(name) || !keyable.includes(name)) continue;
    const keys = cleanTrack(tracks[name]);
    if (keys.length) clean[name] = keys;
  }
  block.paramTracks = clean;
}

const normSlot = (s) => {
  if (typeof s === 'string') return { base: s, overrides: {} };
  return { ...SLOT_DEFAULT, ...(s || {}), overrides: cleanEmissionOverrides({ ...((s && s.overrides) || {}) }) };
};

/**
 * Fill every missing field with defaults and clean up shorthand (string material slots,
 * unsorted keyframes). Safe to call repeatedly; never mutates its input.
 * @param {Partial<Sequence>} input
 * @returns {Sequence}
 */
export function normalizeSequence(input) {
  const seq = deepMerge(createDefaultSequence(), clonePlain(input || {}));
  const camKeys = (input?.camera?.keyframes?.length ? input.camera.keyframes : seq.camera.keyframes);
  seq.camera.keyframes = camKeys.map((k) => ({ ...KEY_DEFAULT, ...k })).sort((a, b) => a.t - b.t);
  seq.lights = (input?.lights || []).map((l, i) => ({ ...LIGHT_DEFAULT, id: `light-${i}`, ...l, tracks: { ...(l.tracks || {}) } }));
  for (const light of seq.lights) {
    const clean = {};
    for (const name of Object.keys(light.tracks)) {
      const spec = Object.hasOwn(LIGHT_KEYABLE, name) ? LIGHT_KEYABLE[name] : null;
      if (spec) clean[name] = cleanTrack(light.tracks[name], spec.kind === 'vec' ? spec.n : spec.kind);
    }
    light.tracks = clean;
  }
  for (const light of seq.lights) {
    if (light.gobo) light.gobo = { ...GOBO_DEFAULT, ...light.gobo };
    if (light.volumetric) light.volumetric = { ...VOLUMETRIC_DEFAULT, ...light.volumetric };
    if (light.type === 'sky') light.groundColor ||= '#26262e';
    if (light.shape !== undefined && light.shape !== 'disc') light.shape = 'rect';
    if (light.aim !== undefined && light.aim !== 'rotation') light.aim = 'target';
    if (light.aim === 'rotation' && !(Array.isArray(light.rotation) && light.rotation.length === 3 && light.rotation.every(Number.isFinite))) light.rotation = [0, 0, 0];
  }
  const defaults = createDefaultSequence();
  for (const spec of Object.values(SEQ_KEYABLE)) {
    setPath(seq, spec.track, cleanTrack(getPath(seq, spec.track)));
    if (!Number.isFinite(getPath(seq, spec.base))) setPath(seq, spec.base, getPath(defaults, spec.base));
  }
  if (!isObject(seq.animation.exit)) seq.animation.exit = clonePlain(defaults.animation.exit);
  if (!isObject(seq.animation.partOverrides)) seq.animation.partOverrides = {};
  cleanAnimationTracks(seq.animation);
  cleanAnimationTracks(seq.animation.exit);
  for (const o of Object.values(seq.animation.partOverrides)) if (o && typeof o === 'object' && o.progressTrack !== undefined) o.progressTrack = cleanTrack(o.progressTrack);
  seq.camera.targetTrack = cleanTrack(seq.camera.targetTrack, 3);
  seq.camera.follow = cleanFollow(seq.camera.follow);
  seq.camera.baked = cleanBakedCamera(seq.camera.baked);
  seq.camera.exchange = cleanExchange(seq.camera.exchange);
  seq.emission = cleanEmission(seq.emission);
  for (const slot of ['face', 'bevel', 'side']) seq.materials.default[slot] = normSlot(input?.materials?.default?.[slot]);
  seq.materials.default.cut = normSlot(input?.materials?.default?.cut ?? 'cut-metal');
  for (const id of Object.keys(seq.materials.byPart)) {
    for (const slot of Object.keys(seq.materials.byPart[id])) seq.materials.byPart[id][slot] = normSlot(seq.materials.byPart[id][slot]);
  }
  seq.materials.byGroup ||= {};
  for (const id of Object.keys(seq.materials.byGroup)) {
    for (const slot of Object.keys(seq.materials.byGroup[id])) seq.materials.byGroup[id][slot] = normSlot(seq.materials.byGroup[id][slot]);
  }
  seq.scene = normalizeScene(seq.scene);
  if (seq.camera.follow && seq.scene.deletedParts.includes(seq.camera.follow.id)) seq.camera.follow = null;
  seq.logo.overrides = normalizeOverrides(input?.logo?.overrides);
  for (const b of [seq.logo.bevel, seq.logo.bevel?.back]) {
    if (!b || typeof b !== 'object') continue;
    const points = cleanPoints(b.points);
    if (points) b.points = points; else delete b.points;
  }
  return seq;
}
