import * as THREE from 'three';
import { RectAreaLightUniformsLib } from 'three/addons/lights/RectAreaLightUniformsLib.js';
import { sampleTrack } from './tracks.js';
import { integrateTrack } from './keyable.js';
import { GoboBank } from './gobos.js';
import { addDisc, addFill, clearFill, createFill, DISC_MAX } from './materials.js';

let areaInit = false;

/** Layer of the glow-source pass (emission.js): lights live on it too, so the pass sees the same light state as the scene pass. */
export const GLOW_LAYER = 2;

const NO_SHADOW = new Set(['area', 'sky', 'ambient']);
const FILL_TYPES = new Set(['sky', 'ambient']);

const setColor = (c, rgb) => c.setRGB(rgb[0], rgb[1], rgb[2], THREE.SRGBColorSpace);

/** Euler order of an area light's `rotation` (degrees): three.js 'XYZ', the same as an object's rotation in the scene. At [0,0,0] the light shines along world -Z. */
export const AREA_EULER_ORDER = 'XYZ';
const DEG = Math.PI / 180;
const _eye = new THREE.Vector3(), _aim = new THREE.Vector3(), _up = new THREE.Vector3(0, 1, 0), _mat = new THREE.Matrix4(), _euler = new THREE.Euler();
const round4 = (x) => +x.toFixed(4);

/** Orientation of a light at `position` that faces `target` (the same result as `Object3D.lookAt` on a light: -Z towards the target, Y up). */
export function aimQuaternion(position, target, out = new THREE.Quaternion()) {
  _mat.lookAt(_eye.fromArray(position), _aim.fromArray(target), _up);
  return out.setFromRotationMatrix(_mat);
}

/** Orientation of an area light from its `rotation` in degrees. */
export function rotationQuaternion(rotation, out = new THREE.Quaternion()) {
  return out.setFromEuler(_euler.set(rotation[0] * DEG, rotation[1] * DEG, rotation[2] * DEG, AREA_EULER_ORDER));
}

/** `rotation` in degrees of a light at `position` that faces `target`. */
export function rotationFromAim(position, target) {
  _euler.setFromQuaternion(aimQuaternion(position, target), AREA_EULER_ORDER);
  return [round4(_euler.x / DEG), round4(_euler.y / DEG), round4(_euler.z / DEG)];
}

/** `rotation` in degrees from a quaternion. */
export function rotationFromQuaternion(q) {
  _euler.setFromQuaternion(q, AREA_EULER_ORDER);
  return [round4(_euler.x / DEG), round4(_euler.y / DEG), round4(_euler.z / DEG)];
}

/** The point `distance` in front of a light at `position` with the given `rotation` (degrees): its `target` when switched to target mode. */
export function aimFromRotation(position, rotation, distance) {
  const f = _aim.set(0, 0, -1).applyQuaternion(rotationQuaternion(rotation)).multiplyScalar(distance);
  return [round4(position[0] + f.x), round4(position[1] + f.y), round4(position[2] + f.z)];
}

/**
 * Where an area light is at time t: centre, size and orientation (from its rotation, or from its target when `aim` is 'target').
 * This is the one place that decides it, so the viewport outline and the render always agree.
 * @param {import('./schema.js').LightDef} def
 * @param {number} t seconds
 * @returns {{position:number[], size:number[], quaternion:THREE.Quaternion}}
 */
export function areaFrame(def, t) {
  const tr = def.tracks || {};
  const position = sampleTrack(tr.position, t, def.position);
  const size = sampleTrack(tr.size, t, def.size);
  const quaternion = def.aim === 'rotation'
    ? rotationQuaternion(sampleTrack(tr.rotation, t, def.rotation || [0, 0, 0]))
    : aimQuaternion(position, sampleTrack(tr.target, t, def.target));
  return { position, size, quaternion };
}

/**
 * The enabled disc-shaped area lights that do not fit the disc shader (`DISC_MAX`, in list order). They are lit as rectangles of the same area.
 * @param {import('./schema.js').LightDef[]} defs
 */
export const overflowDiscs = (defs) => defs.filter((l) => l.type === 'area' && l.shape === 'disc' && l.enabled !== false).slice(DISC_MAX);
/** Side factor of a rectangle with the area of an ellipse: sqrt(pi / 4). */
const DISC_AS_RECT = Math.sqrt(Math.PI / 4);

const FLIP_Y = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), Math.PI);
const _hw = new THREE.Vector3(), _hh = new THREE.Vector3(), _pos = new THREE.Vector3();

/** Volumetric parameter -> light track that keys it (see LIGHT_KEYABLE in keyable.js). */
const VOL_TRACKS = { density: 'volDensity', falloff: 'volFalloff', anisotropy: 'volAnisotropy', dust: 'volDust', dustSize: 'volDustSize', dustSpeed: 'volDustSpeed' };

/** Volumetric parameters at time t; `dustPhase` is the integral of a keyed dust speed (null = use time x speed). */
function evalVolumetric(v, tr, t) {
  const out = { ...v, dustPhase: null };
  for (const [key, name] of Object.entries(VOL_TRACKS)) if (tr[name]?.length) out[key] = sampleTrack(tr[name], t, v[key]);
  if (tr.volDustSpeed?.length) out.dustPhase = integrateTrack(tr.volDustSpeed, t, v.dustSpeed);
  return out;
}

/** Sequence-driven light rig: builds THREE lights from LightDefs and applies keyframe tracks per time. */
export class LightRig {
  /**
   * @param {THREE.Scene} scene
   * @param {THREE.WebGLRenderer} [renderer] needed for gobo textures
   * @param {ReturnType<typeof import('./materials.js').createFill>} [fill] the owning engine's fill-light set
   */
  constructor(scene, renderer, fill = createFill()) {
    this.fill = fill;
    if (!areaInit) { RectAreaLightUniformsLib.init(); areaInit = true; }
    this.scene = scene;
    this.gobos = renderer ? new GoboBank(renderer) : null;
    this.entries = [];
    this.shown = true;
    this.shadowRadius = 9;
    this.shadows = null;
    this.overflow = new Set();
  }

  /**
   * Size shadow frusta to the logo: `radius` is the world radius that must stay inside the shadow map
   * (the logo's bounding sphere plus room for animation travel).
   */
  setBounds(radius) {
    this.shadowRadius = Math.max(1, radius);
  }

  /**
   * Rebuild all lights.
   * @param {import('./schema.js').LightDef[]} defs
   * @param {import('./schema.js').Shadows} shadows
   */
  build(defs, shadows) {
    this.clear();
    for (const def of defs) {
      let light;
      let target = null;
      if (def.type === 'sky') {
        light = new THREE.HemisphereLight(0xffffff, 0x222228, def.intensity);
      } else if (def.type === 'ambient') {
        light = new THREE.AmbientLight(0xffffff, def.intensity);
      } else if (def.type === 'area') {
        light = new THREE.RectAreaLight(0xffffff, def.intensity, def.size[0], def.size[1]);
      } else if (def.type === 'spot') {
        light = new THREE.SpotLight(0xffffff, def.intensity, 0, (def.angle * Math.PI) / 180, def.penumbra, 2);
        target = light.target;
      } else if (def.type === 'point') {
        light = new THREE.PointLight(0xffffff, def.intensity, 0, 2);
      } else {
        light = new THREE.DirectionalLight(0xffffff, def.intensity);
        target = light.target;
      }
      if (!NO_SHADOW.has(def.type) && def.castShadow && shadows.enabled) {
        light.castShadow = true;
        const sh = light.shadow;
        sh.mapSize.set(def.type === 'point' ? 1024 : 2048, def.type === 'point' ? 1024 : 2048);
        sh.radius = shadows.radius;
        sh.bias = -0.0002;
        sh.normalBias = 0.03;
        if (def.type === 'directional') {
          const r = this.shadowRadius;
          Object.assign(sh.camera, { left: -r, right: r, top: r, bottom: -r, near: 0.5, far: 60 + 4 * r });
          sh.camera.updateProjectionMatrix();
        } else if (def.type === 'spot') { sh.camera.near = 0.5; sh.camera.far = 60 + 4 * this.shadowRadius; }
      }
      light.layers.enable(GLOW_LAYER);
      this.scene.add(light);
      if (target) this.scene.add(target);
      this.entries.push({ def, light, target, plane: def.type === 'area' && def.visibleInRender ? this.#plane(def) : null });
    }
  }

  /** The emissive plane of an area light that is visible in the render (rectangle or disc; it faces the way the light shines). */
  #plane(def) {
    const geo = def.shape === 'disc' ? new THREE.CircleGeometry(0.5, 64) : new THREE.PlaneGeometry(1, 1);
    const mesh = new THREE.Mesh(geo, new THREE.MeshBasicMaterial({ side: THREE.FrontSide }));
    mesh.matrixAutoUpdate = false;
    mesh.frustumCulled = false;
    this.scene.add(mesh);
    return mesh;
  }

  /**
   * Update light definitions; only rebuilds THREE lights when the rig structure (ids, types, shadow flags) changed.
   * @param {import('./schema.js').LightDef[]} defs
   * @param {import('./schema.js').Shadows} shadows
   */
  sync(defs, shadows) {
    for (const d of defs) this.gobos?.preload(d.gobo);
    this.shadows = shadows;
    this.overflow = new Set(overflowDiscs(defs).map((d) => d.id));
    const sig = JSON.stringify([defs.map((d) => [d.id, d.type, d.castShadow, d.type === 'area' ? d.shape === 'disc' : 0, d.type === 'area' ? !!d.visibleInRender : 0]), shadows.enabled, this.shadowRadius]);
    if (sig === this.sig && defs.length === this.entries.length) {
      defs.forEach((d, i) => { this.entries[i].def = d; });
    } else {
      this.build(defs, shadows);
      this.sig = sig;
    }
  }

  /**
   * Apply base values and keyframe tracks at time t.
   * @param {number} t seconds
   * @param {Object<string,number>} [keyed] sequence-level keyed values from `evalKeyed` (shadow softness)
   */
  update(t, keyed) {
    clearFill(this.fill);
    const softness = keyed?.['shadow:softness'] ?? this.shadows?.radius;
    for (const entry of this.entries) {
      const { def, light, target } = entry;
      const tr = def.tracks || {};
      const intensity = sampleTrack(tr.intensity, t, def.intensity);
      const disc = def.type === 'area' && def.shape === 'disc' && !this.overflow.has(def.id);
      light.intensity = disc ? 0 : intensity;
      setColor(light.color, sampleTrack(tr.color, t, def.color, true));
      if (light.shadow && softness !== undefined) light.shadow.radius = softness;
      if (FILL_TYPES.has(def.type)) {
        if (def.type === 'sky') setColor(light.groundColor, sampleTrack(tr.groundColor, t, def.groundColor || '#26262e', true));
        light.visible = this.shown && def.enabled !== false;
        if (light.visible) addFill(this.fill, def.type, light.color, light.groundColor, light.intensity);
        continue;
      }
      light.position.fromArray(sampleTrack(tr.position, t, def.position));
      if (def.type === 'area' && def.aim === 'rotation') {
        rotationQuaternion(sampleTrack(tr.rotation, t, def.rotation || [0, 0, 0]), light.quaternion);
      } else {
        const aim = sampleTrack(tr.target, t, def.target);
        if (target) target.position.fromArray(aim);
        else light.lookAt(aim[0], aim[1], aim[2]);
      }
      if (def.type === 'spot') {
        light.angle = (sampleTrack(tr.angle, t, def.angle) * Math.PI) / 180;
        light.penumbra = sampleTrack(tr.penumbra, t, def.penumbra);
        light.map = this.#goboMap(def, sampleTrack(tr.goboRotation, t, def.gobo?.rotation ?? 0));
      }
      if (def.type === 'area') {
        const size = sampleTrack(tr.size, t, def.size);
        const k = this.overflow.has(def.id) ? DISC_AS_RECT : 1;
        light.width = size[0] * k;
        light.height = size[1] * k;
      }
      entry.vol = def.volumetric ? evalVolumetric(def.volumetric, tr, t) : null;
      light.visible = this.shown && def.enabled !== false;
      light.updateMatrixWorld(true);
      target?.updateMatrixWorld(true);
      if (def.type === 'area') this.#updateArea(entry, intensity, disc, sampleTrack(tr.size, t, def.size));
    }
  }

  /** Area light extras once its pose is known: the disc's light goes to the materials, and the visible plane follows the light. */
  #updateArea({ light, plane }, intensity, disc, size) {
    if (disc && light.visible) {
      _hw.set(light.width / 2, 0, 0).applyQuaternion(light.quaternion);
      _hh.set(0, light.height / 2, 0).applyQuaternion(light.quaternion);
      addDisc(this.fill, _pos.copy(light.position), _hw, _hh, light.color, intensity);
    }
    if (!plane) return;
    plane.visible = light.visible && intensity > 0;
    if (!plane.visible) return;
    plane.matrix.compose(light.position, light.quaternion.clone().multiply(FLIP_Y), _hw.set(size[0], size[1], 1));
    plane.matrixWorld.copy(plane.matrix);
    plane.material.color.copy(light.color).multiplyScalar(intensity);
  }

  #goboMap(def, rotation) {
    if (!this.gobos || !def.gobo?.enabled) return null;
    return this.gobos.map(def.id, def.gobo, rotation);
  }

  /** Resolves when uploaded gobo images have decoded. */
  ready() {
    return this.gobos ? this.gobos.ready() : Promise.resolve();
  }

  /** Show or hide all lights (used to switch between sequence and inspect rigs). */
  setVisible(v) {
    this.shown = v;
    for (const { light, plane } of this.entries) { light.visible = v; if (plane) plane.visible = v; }
    if (!v) clearFill(this.fill);
  }

  clear() {
    clearFill(this.fill);
    this.gobos?.prune(new Set());
    for (const { light, target, plane } of this.entries) {
      light.shadow?.map?.dispose();
      if (plane) { this.scene.remove(plane); plane.geometry.dispose(); plane.material.dispose(); }
      this.scene.remove(light);
      if (target) this.scene.remove(target);
      light.dispose?.();
    }
    this.entries = [];
  }

  /** Remove every light and release the gobo maps. */
  dispose() {
    this.clear();
    this.gobos?.dispose();
  }
}

/**
 * Neutral soft rig used by Inspect mode: large wrap key, cool fill, subtle rim.
 * @param {THREE.Scene} scene
 * @returns {THREE.Group} the group holding the lights (add/remove to toggle)
 */
export function buildInspectRig(scene) {
  const g = new THREE.Group();
  const key = new THREE.DirectionalLight(0xffffff, 2.3);
  key.position.set(-6, 8, 12);
  const fill = new THREE.DirectionalLight(0xdde6ff, 0.8);
  fill.position.set(9, -2, 8);
  const rim = new THREE.DirectionalLight(0xffffff, 1.6);
  rim.position.set(2, 5, -10);
  const hemi = new THREE.HemisphereLight(0xffffff, 0x555560, 0.5);
  g.add(key, fill, rim, hemi);
  scene.add(g);
  return g;
}
