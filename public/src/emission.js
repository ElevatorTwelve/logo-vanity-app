import * as THREE from 'three';
import { hashString, mulberry32 } from './util.js';
import { GLOW_LAYER } from './lights.js';

/*
 * Emissive materials as light sources and as glow.
 *
 * 1. Animation: `flicker` and `pulse` scale a material's emissive intensity. Both are pure functions of (t, seed, object, slot),
 *    so a frame is identical every time and sub-frame samples average the motion like any other animation.
 * 2. Glow: a material with `glow` > 0 is drawn into a separate HDR "glow source" (emissive colour x intensity x glow, everything else
 *    black so it occludes correctly). The post pipeline blurs it with its own radius and adds it like bloom, independent of the
 *    global bloom settings, so a neon tube reads as neon even with bloom off.
 * 3. Scene lighting (`sequence.emission.enabled`): the strongest emitters get proxy lights fitted to their world bounds, with
 *    power taken from the emitting surface area (radiance x area, the same units as the area lights of the rig):
 *    a RectAreaLight facing the shot camera (shaped reflections in glossy surfaces) plus an omnidirectional point light
 *    (coloured spill on every neighbour, floor primitives included). Which emitters get lights is decided from the static
 *    sequence (never from animated values) and the light count is constant for a given sequence, so nothing pops between
 *    sub-samples; an emitter that is hidden or faded out simply casts zero light. No shadows from proxy lights.
 *    The shadow catcher ground cannot be lit by lights (it only shows shadow), so it gets the same emitters as a coloured light pool
 *    drawn as premultiplied light into the alpha channel (analytic, per pixel, up to 8 emitters).
 *    Off = no lights exist and no extra pass runs: frames are identical to a sequence without the feature.
 * 4. Glow groups: materials whose `glowRadius` differs clearly (> GROUP_SPLIT) are drawn and blurred as separate glow sources (at most
 *    MAX_GROUPS), so a tight neon line and a wide halo can coexist. Groups come from the static material settings only.
 */

/** Glow source brightness per unit of `glow` (the blur spreads it, so a halo needs more than the surface's own radiance). */
const GLOW_GAIN = 2.2;
const QUALITY = { low: 2, medium: 4, high: 8 };
/** Glow radii closer than this share one glow source; farther apart they get their own (up to MAX_GROUPS). */
const GROUP_SPLIT = 0.25;
const MAX_GROUPS = 3;
/**
 * Artistic gain on the omnidirectional proxy light. Half of an emitter's flux (pi * L * A) spread over a sphere is I = L * A / 8
 * candela; the proxy sits at the front of the emitter's bounds, so it lights the logo's own faces from a short distance, which the
 * physical value leaves too dim next to the shaped area light. The shipped looks (neon-noir) are tuned with this gain.
 */
const POINT_GAIN = 2;
/** Share of an emitter's flux sent into the camera-facing area light; the rest goes into the omnidirectional light. */
const RECT_SHARE = 0.5;

const smooth = (x) => x * x * (3 - 2 * x);

/** Memo of the flicker dice (a pure function of seed, key and cell number), so a frame allocates no strings. Bounded; shared safely between engines. */
const cellCache = new Map();
function flickerCell(seed, key, n) {
  let per = cellCache.get(seed);
  if (!per) { if (cellCache.size > 64) cellCache.clear(); per = new Map(); cellCache.set(seed, per); }
  let cells = per.get(key);
  if (!cells) { if (per.size > 512) per.clear(); cells = new Map(); per.set(key, cells); }
  let u = cells.get(n);
  if (u === undefined) {
    if (cells.size > 4096) cells.clear();
    const r = mulberry32(hashString(`${seed}:${key}:${n}`))();
    u = r > 0.72 ? (r - 0.72) / 0.28 : 0;
    cells.set(n, u);
  }
  return u;
}

/**
 * Brightness multiplier of an emissive material at time t (1 = unchanged).
 * `pulse` 0..1 is the depth of a smooth sine breathing at `pulseRate` Hz; `flicker` 0..1 is the depth of random neon dropouts that
 * re-roll `flickerRate` times per second (hash of seed, object and slot: no state, so no drift between renders).
 */
export function emissionFactor(em, t, seed, key) {
  let f = 1;
  if (em.pulse > 0) f *= 1 - em.pulse * 0.5 * (1 - Math.cos(2 * Math.PI * em.pulseRate * t));
  if (em.flicker > 0) {
    const x = t * Math.max(0.01, em.flickerRate);
    const i = Math.floor(x);
    const cell = (n) => flickerCell(seed, key, n);
    const fr = x - i;
    // dropouts snap on quickly and recover along a short ramp: the buzz of a failing tube
    const drop = Math.max(cell(i) * (1 - smooth(Math.min(1, fr * 1.5))), cell(i - 1) * (1 - smooth(Math.min(1, 0.5 + fr * 0.5))) * 0.5);
    f *= 1 - em.flicker * Math.min(1, drop);
  }
  return f;
}

const POOL_MAX = 8;
/** Assumed albedo of the invisible ground when it shows the light pool of the emitters. */
const POOL_ALBEDO = 0.5;

const lum = (c) => 0.2126 * c.r + 0.7152 * c.g + 0.0722 * c.b;

/** Emitting surface area per material index of a geometry (cached): sum of triangle areas of each draw group. */
const areaCache = new WeakMap();
function groupAreas(geometry) {
  let a = areaCache.get(geometry);
  if (a) return a;
  a = [];
  const pos = geometry.attributes.position, idx = geometry.index;
  const groups = geometry.groups.length ? geometry.groups : [{ start: 0, count: idx ? idx.count : pos.count, materialIndex: 0 }];
  const A = new THREE.Vector3(), B = new THREE.Vector3(), C = new THREE.Vector3();
  for (const g of groups) {
    let sum = 0;
    for (let i = g.start; i + 2 < g.start + g.count; i += 3) {
      const ia = idx ? idx.getX(i) : i, ib = idx ? idx.getX(i + 1) : i + 1, ic = idx ? idx.getX(i + 2) : i + 2;
      A.fromBufferAttribute(pos, ia); B.fromBufferAttribute(pos, ib); C.fromBufferAttribute(pos, ic);
      sum += B.sub(A).cross(C.sub(A)).length() * 0.5;
    }
    a[g.materialIndex] = (a[g.materialIndex] || 0) + sum;
  }
  areaCache.set(geometry, a);
  return a;
}

/** Emissive materials of the engine's parts and primitives: animation, glow pass and proxy lights. */
export class EmissionSystem {
  /** @param {import('./engine.js').Engine} engine */
  constructor(engine) {
    this.engine = engine;
    this.group = new THREE.Group();
    this.group.visible = false;
    engine.scene.add(this.group);
    this.lightSig = '';
    this.proxies = [];
    this.black = new THREE.MeshBasicMaterial({ color: 0x000000, toneMapped: false });
    /** Per source material: `{glow, occ}` (its glow-source material and its alpha-aware occluder), released with the material. */
    this.glowMats = new Map();
    /** Glow groups of the static sequence: `[{radius}]` (empty = nothing glows). */
    this.groups = [];
    this.groupOf = new Map();
    this.objects = null;
    this.objectsStamp = -1;
    this.byId = new Map();
    this.pool = { pos: Array.from({ length: POOL_MAX }, () => new THREE.Vector3()), col: Array.from({ length: POOL_MAX }, () => new THREE.Vector3()), n: { value: 0 } };
    this.catcherPatched = false;
    this.tmpBox = new THREE.Box3();
    this.tmpA = new THREE.Vector3();
    this.tmpB = new THREE.Vector3();
    this.tmpC = new THREE.Vector3();
  }

  /** Release the proxy lights and the glow materials. */
  dispose() {
    this.#clearLights();
    this.group.parent?.remove(this.group);
    this.black.dispose();
    for (const e of this.glowMats.values()) { e.glow?.dispose(); e.occ?.dispose(); }
    this.glowMats.clear();
  }

  /**
   * Every object that can emit: `{id, mesh, mats, owner, node|prim, meshes:[{mesh, out}], keys}` (mesh = the mesh whose geometry carries the slots).
   * Cached until the engine's `structureStamp` changes (logo, scene, material or shard rebuild).
   */
  #objects() {
    const e = this.engine;
    if (this.objects && this.objectsStamp === e.structureStamp) return this.objects;
    const out = [];
    const add = (o) => {
      o.keys = o.mats.map((_, i) => `${o.id}:${i}`);
      o.meshes = o.meshes.map((mesh) => ({ mesh, out: [] }));
      out.push(o);
    };
    for (const n of e.nodes) if (n.mats) add({ id: n.info.id, mesh: n.whole, mats: n.mats, owner: n.group, meshes: [n.whole, ...(n.shards?.meshes || [])], node: n });
    for (const p of e.prims) if (p.mats) add({ id: p.id, mesh: p.mesh, mats: Array.isArray(p.mesh.material) ? p.mesh.material : [p.mesh.material], owner: p.mesh, meshes: [p.mesh], prim: p });
    this.objects = out;
    this.objectsStamp = e.structureStamp;
    this.byId = new Map(out.map((o) => [o.id, o]));
    this.#buildGroups(out);
    return out;
  }

  /** Cluster the glowing materials by static glow radius, and release the glow materials of materials that no longer exist. */
  #buildGroups(objects) {
    const live = new Set();
    const items = [];
    for (const o of objects) {
      for (const m of o.mats) {
        live.add(m);
        const em = m.userData.emission;
        if (!(em?.glow > 0)) continue;
        const w = em.glow * m.userData.baseEmissiveIntensity * lum(m.userData.baseEmissive);
        if (w > 0) items.push({ m, r: em.glowRadius, w });
      }
    }
    for (const [m, e] of this.glowMats) if (!live.has(m)) { e.glow?.dispose(); e.occ?.dispose(); this.glowMats.delete(m); }
    items.sort((a, b) => a.r - b.r);
    const groups = [];
    this.groupOf = new Map();
    for (const it of items) {
      let g = groups.at(-1);
      if (!g || (it.r - g.min > GROUP_SPLIT && groups.length < MAX_GROUPS)) { g = { min: it.r, wsum: 0, rsum: 0 }; groups.push(g); }
      g.wsum += it.w;
      g.rsum += it.w * it.r;
      this.groupOf.set(it.m, groups.length - 1);
    }
    this.groups = groups.map((g) => ({ radius: g.rsum / g.wsum }));
  }

  /**
   * True when any material has a glow: decided from the static (un-animated) emission, so an emitter fading in from 0 still
   * glows from its first frame and every sub-sample of a frame agrees.
   */
  wantsGlow() {
    this.#objects();
    return this.groups.length > 0;
  }

  /** Number of glow groups (separate glow sources) of the static sequence. */
  get glowGroups() {
    this.#objects();
    return this.groups;
  }

  /**
   * Apply flicker / pulse to the materials and (when enabled) place the proxy lights for time t.
   * Call after the animation of the frame has set the base emissive values.
   * @param {number} t seconds
   * @param {THREE.Vector3} aim position of the camera that is rendering (the area lights face it)
   */
  update(t, aim) {
    const e = this.engine, seq = e.sequence, seed = seq.meta.seed;
    const objects = this.#objects();
    for (const o of objects) {
      o.mats.forEach((m, i) => {
        const em = m.userData.emission;
        if (!em || !(em.flicker > 0 || em.pulse > 0)) return;
        const f = emissionFactor(em, t, seed, o.keys[i]);
        // parts get their emissive reset by the animation pass every frame; primitives are reset from their base here
        m.emissiveIntensity = (o.prim ? m.userData.baseEmissiveIntensity : m.emissiveIntensity) * f;
      });
    }
    this.#updateLights(objects, seq, aim);
  }

  /** Hide everything (Inspect with the clay look). */
  hide() {
    this.group.visible = false;
  }

  /** Let the shadow catcher show the emitters as a light pool: premultiplied light added to its shadow alpha (identical output while no emitter is lit). */
  #patchCatcher() {
    if (this.catcherPatched) return;
    this.catcherPatched = true;
    const mat = this.engine.catcher.material;
    const pool = this.pool;
    mat.onBeforeCompile = (shader) => {
      shader.uniforms.uPoolPos = { value: pool.pos };
      shader.uniforms.uPoolCol = { value: pool.col };
      shader.uniforms.uPoolN = pool.n;
      shader.vertexShader = shader.vertexShader
        .replace('void main() {', 'varying vec3 vPoolPos;\nvoid main() {')
        .replace('#include <fog_vertex>', '#include <fog_vertex>\n  vPoolPos = ( modelMatrix * vec4( position, 1.0 ) ).xyz;');
      shader.fragmentShader = shader.fragmentShader
        .replace('void main() {', `varying vec3 vPoolPos; uniform vec3 uPoolPos[${POOL_MAX}]; uniform vec3 uPoolCol[${POOL_MAX}]; uniform int uPoolN;\nvoid main() {`)
        .replace(/gl_FragColor = vec4\( color, opacity \* \( 1\.0 - getShadowMask\(\) \) \);/, `float shadowA = opacity * ( 1.0 - getShadowMask() );
  vec3 pool = vec3( 0.0 );
  for ( int i = 0; i < ${POOL_MAX}; i ++ ) {
    if ( i >= uPoolN ) break;
    vec3 d = uPoolPos[ i ] - vPoolPos;
    float r2 = max( dot( d, d ), 0.25 );
    pool += uPoolCol[ i ] * ( max( d.y, 0.0 ) * inversesqrt( r2 ) ) / r2;
  }
  gl_FragColor = vec4( color * shadowA + pool, max( shadowA, min( 1.0, max( pool.r, max( pool.g, pool.b ) ) ) ) );`);
    };
    mat.customProgramCacheKey = () => 'logo-vanity-catcher-pool';
    mat.blending = THREE.CustomBlending;
    mat.blendEquation = THREE.AddEquation;
    mat.blendSrc = mat.blendSrcAlpha = THREE.OneFactor;
    mat.blendDst = mat.blendDstAlpha = THREE.OneMinusSrcAlphaFactor;
    mat.needsUpdate = true;
  }

  // ------------------------------------------------------------ proxy lights

  #clearLights() {
    for (const p of this.proxies) { p.rect.dispose?.(); p.point.dispose?.(); this.group.remove(p.rect, p.point); }
    this.proxies = [];
    this.lightSig = '';
  }

  /** Emitters of the static sequence ranked by emitted power: `[{o, power}]`, strongest first, capped by the quality setting. */
  #pick(objects, cap) {
    const ranked = [];
    for (const o of objects) {
      const areas = groupAreas(o.mesh.geometry);
      let power = 0;
      o.mats.forEach((m, i) => {
        if (m.userData.emission?.emitLight === false) return;
        power += (areas[i] || 0) * m.userData.baseEmissiveIntensity * lum(m.userData.baseEmissive);
      });
      if (power > 1e-5) ranked.push({ o, power });
    }
    ranked.sort((a, b) => b.power - a.power || (a.o.id < b.o.id ? -1 : 1));
    return ranked.slice(0, cap);
  }

  #updateLights(objects, seq, aim) {
    const cfg = seq.emission;
    this.#patchCatcher();
    this.pool.n.value = 0;
    if (!cfg?.enabled) {
      if (this.proxies.length) this.#clearLights();
      this.group.visible = false;
      return;
    }
    const picked = this.#pick(objects, QUALITY[cfg.quality] ?? QUALITY.medium);
    const sig = picked.map((p) => p.o.id).join('|');
    if (sig !== this.lightSig) {
      this.#clearLights();
      this.lightSig = sig;
      for (const p of picked) {
        const rect = new THREE.RectAreaLight(0xffffff, 0, 1, 1);
        const point = new THREE.PointLight(0xffffff, 0, 0, 2);
        rect.layers.enable(GLOW_LAYER);
        point.layers.enable(GLOW_LAYER);
        this.group.add(rect, point);
        this.proxies.push({ id: p.o.id, rect, point });
      }
    }
    this.group.visible = picked.length > 0;
    const e = this.engine;
    e.logoGroup.updateMatrixWorld(true);
    let pooled = 0;
    for (const proxy of this.proxies) {
      const o = this.byId.get(proxy.id);
      this.#fit(proxy, o, cfg.strength, aim);
      const { rect, point } = proxy;
      const eq = point.intensity + rect.intensity * rect.width * rect.height * 0.35;
      if (eq > 0 && pooled < POOL_MAX) {
        this.pool.pos[pooled].copy(point.position);
        this.pool.col[pooled].set(point.color.r, point.color.g, point.color.b).multiplyScalar((eq * POOL_ALBEDO) / Math.PI);
        pooled++;
      }
    }
    this.pool.n.value = e.catcher.visible ? pooled : 0;
  }

  /** True when an emitter is on screen: its container chain is visible and either the whole part or its shards are shown. */
  #shown(o) {
    for (let c = o.owner; c; c = c.parent) if (!c.visible) return false;
    return !o.node || o.node.whole.visible || !!o.node.shards?.group.visible;
  }

  /** Fit one emitter's lights to its current world bounds and emission; the area light faces `aim`. */
  #fit(proxy, o, strength, aim) {
    const { rect, point } = proxy;
    const geo = o.mesh.geometry;
    if (!geo.boundingBox) geo.computeBoundingBox();
    const owner = o.mesh;
    owner.updateWorldMatrix(true, false);
    const visible = this.#shown(o);
    const areas = groupAreas(geo);
    const e = owner.matrixWorld.elements;
    const scale = Math.cbrt(Math.abs(e[0] * (e[5] * e[10] - e[6] * e[9]) - e[4] * (e[1] * e[10] - e[2] * e[9]) + e[8] * (e[1] * e[6] - e[2] * e[5]))) || 1;
    let area = 0;
    const lum3 = this.tmpA.set(0, 0, 0);
    o.mats.forEach((m, i) => {
      if (m.userData.emission?.emitLight === false) return;
      const a = (areas[i] || 0) * scale * scale;
      if (a <= 0) return;
      area += a;
      lum3.x += a * m.emissive.r * m.emissiveIntensity * m.opacity;
      lum3.y += a * m.emissive.g * m.emissiveIntensity * m.opacity;
      lum3.z += a * m.emissive.b * m.emissiveIntensity * m.opacity;
    });
    const on = visible && area > 0 && strength > 0;
    if (!on) { rect.intensity = 0; point.intensity = 0; return; }
    const box = this.tmpBox.copy(geo.boundingBox).applyMatrix4(owner.matrixWorld);
    const size = box.getSize(this.tmpB);
    const center = box.getCenter(this.tmpC);
    const radiance = lum3.multiplyScalar(1 / area);
    const colorMax = Math.max(radiance.x, radiance.y, radiance.z, 1e-6);
    rect.color.setRGB(radiance.x / colorMax, radiance.y / colorMax, radiance.z / colorMax, THREE.LinearSRGBColorSpace);
    point.color.copy(rect.color);
    const w = Math.max(0.2, size.x), h = Math.max(0.2, size.y);
    rect.width = w;
    rect.height = h;
    rect.position.set(center.x, center.y, box.max.z + 0.03);
    rect.lookAt(aim.x, aim.y, aim.z);
    // flux = pi * radiance * area; the rectangle spreads its share over its own face, the point light spreads the rest over the sphere
    rect.intensity = (strength * RECT_SHARE * colorMax * area) / (w * h);
    // just in front of the emitter's bounds, so it never sits inside a neighbouring part (a point light inside geometry would blow out the faces around it)
    point.position.set(center.x, center.y, box.max.z + 0.2 * Math.max(w, h));
    point.intensity = (strength * (1 - RECT_SHARE) * colorMax * area * POINT_GAIN) / 8;
  }

  // ------------------------------------------------------------------- glow

  #entry(m) {
    let e = this.glowMats.get(m);
    if (!e) { e = { glow: null, occ: null }; this.glowMats.set(m, e); }
    return e;
  }

  /** Material that hides glow behind `m`: solid black when opaque, scaled by the surface's opacity (and transmission) when it is glass or fading. */
  #occluder(m) {
    const glass = m.userData.glass;
    const alpha = Math.min(1, Math.max(0, m.opacity * (glass ? glass.opacity : 1) * (1 - 0.9 * (m.transmission || 0))));
    if (alpha >= 0.999 && m.side === THREE.FrontSide) return this.black;
    const entry = this.#entry(m);
    const occ = entry.occ ||= new THREE.MeshBasicMaterial({ color: 0x000000, toneMapped: false, transparent: true, depthWrite: false });
    occ.opacity = alpha;
    occ.visible = alpha >= 0.02;
    if (occ.side !== m.side) { occ.side = m.side; occ.needsUpdate = true; }
    return occ;
  }

  #glowMat(m, group) {
    const amount = m.userData.emission?.glow ?? 0;
    if (!(amount > 0) || this.groupOf.get(m) !== group || !(m.emissiveIntensity > 0)) return this.#occluder(m);
    const entry = this.#entry(m);
    const g = entry.glow ||= new THREE.MeshBasicMaterial({ toneMapped: false });
    g.color.copy(m.emissive).multiplyScalar(m.emissiveIntensity * amount * GLOW_GAIN * m.opacity);
    const map = m.emissiveMap || null;
    if (g.map !== map) { g.map = map; g.needsUpdate = true; }
    if (g.side !== m.side) { g.side = m.side; g.needsUpdate = true; }
    return g;
  }

  /**
   * Render this sample's glow source of one glow group into `pipe.glowSource(group)`: every part and primitive is drawn with its glow
   * colour when it belongs to the group, and as a black (opacity-scaled) occluder otherwise, so glow behind it is hidden. Uses the
   * sample's camera so jitter accumulates like the scene. Lights stay on the glow layer, so the light state of the scene
   * is identical in every pass and three.js does not re-resolve programs between passes.
   * @param {import('./post.js').PostPipeline} pipe
   * @param {THREE.Camera} camera
   * @param {number} [group] glow group index (see `glowGroups`)
   */
  renderGlow(pipe, camera, group = 0) {
    const e = this.engine, r = e.renderer;
    const objects = this.#objects();
    for (const o of objects) {
      for (const slot of o.meshes) {
        const orig = slot.mesh.material;
        slot.orig = orig;
        if (Array.isArray(orig)) {
          slot.out.length = orig.length;
          for (let i = 0; i < orig.length; i++) slot.out[i] = this.#glowMat(orig[i], group);
          slot.mesh.material = slot.out;
        } else slot.mesh.material = this.#glowMat(orig, group);
        slot.mesh.layers.enable(GLOW_LAYER);
      }
    }
    const prevTarget = r.getRenderTarget(), prevMask = camera.layers.mask, prevBg = e.scene.background;
    const prevAuto = r.shadowMap.autoUpdate, prevNeeds = r.shadowMap.needsUpdate, prevAlpha = r.getClearAlpha();
    const prevColor = r.getClearColor(this.tmpColor ||= new THREE.Color());
    r.setRenderTarget(pipe.glowSource(group));
    r.setClearColor(0x000000, 0);
    r.clear(true, true, true);
    e.scene.background = null;
    r.shadowMap.autoUpdate = false;
    r.shadowMap.needsUpdate = false;
    camera.layers.set(GLOW_LAYER);
    r.render(e.scene, camera);
    camera.layers.mask = prevMask;
    r.shadowMap.autoUpdate = prevAuto;
    r.shadowMap.needsUpdate = prevNeeds;
    e.scene.background = prevBg;
    r.setClearColor(prevColor, prevAlpha);
    r.setRenderTarget(prevTarget);
    for (const o of objects) for (const slot of o.meshes) slot.mesh.material = slot.orig;
  }
}
