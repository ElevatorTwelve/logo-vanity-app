import * as THREE from 'three';
import { normalizeSequence, createDefaultSequence } from './schema.js';
import { parseLogoSvg, buildLogoParts, buildLogoPart, assignNormX, shapesToGroups, svgTransform } from './geometry.js';
import { resolveLogoParams, structureGeometrySig, partGeometrySig } from './geometry-overrides.js';
import { fractureSites, carveShards } from './fracture.js';
import { createMaterial, createFill, clearFill } from './materials.js';
import { EnvironmentManager, EnvironmentLight } from './environments.js';
import { LightRig, buildInspectRig } from './lights.js';
import { BackgroundDome } from './background.js';
import { Volumetrics } from './volumetrics.js';
import { EmissionSystem } from './emission.js';
import { sampleTrack } from './tracks.js';
import { evaluateShotCamera, shakeOffset, applyPose } from './camera-path.js';
import { getAnimation, exitStyle, exitParams, defaultExitStart, rankParts } from './animations.js';
import { PostPipeline } from './post.js';
import { evalKeyed, evalAnimKeyed } from './keyable.js';
import { hashString, mulberry32 } from './util.js';
import { buildPrimitiveGeometry, slotOrder } from './primitives.js';
import { recordOf, parentOf, sampleTransform, objectFrame, restBounds, expandSelection, resolveSlots, shyIds, deletedOf } from './scene-graph.js';

const NO_IDS = new Set();

const D2R = Math.PI / 180;
const WARM = new THREE.Color(1, 0.86, 0.62);
const FLASH = new THREE.Color();
const INSPECT_POST = { toneMapping: 'aces', exposure: 1, bloom: { enabled: false, strength: 0, radius: 0.5, threshold: 1, knee: 0.5 }, chromaticAberration: 0, grain: 0 };

const SLOTS = ['face', 'bevel', 'side', 'cut'];
const SELECT_COLOR = [1, 0.63, 0.2];
const OUTLINE_VERT = 'varying vec2 vUv; void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }';
const OUTLINE_FRAG = `
uniform sampler2D tMask; uniform vec2 texel; uniform vec3 color; uniform float width; varying vec2 vUv;
void main() {
  float m = texture2D(tMask, vUv).a;
  float n = 0.0;
  for (int i = 0; i < 16; i++) {
    float a = 6.2831853 * float(i) / 16.0;
    n = max(n, texture2D(tMask, vUv + vec2(cos(a), sin(a)) * texel * width).a);
  }
  float a = clamp(n * (1.0 - m) * 1.4, 0.0, 1.0) * 0.95 + m * 0.14;
  gl_FragColor = vec4(color * a, a);
}`;

const halton = (i, b) => { let f = 1, r = 0; while (i > 0) { f /= b; r += f * (i % b); i = Math.floor(i / b); } return r; };

/**
 * @typedef {Object} InspectOptions
 * @property {boolean} wireframe draw the clay model as wireframe
 * @property {boolean} colorId colour every part with a distinct ID colour
 */

/**
 * The rendering engine: a function of (logo geometry, Sequence, time).
 *
 * Public API: `loadSvgText`, `setSequence`, `setMode`, `setInspect`, `setSize`, `renderAt`,
 * `renderFrameRGBA`, `loadHDR`, `ready`, `fitFreeCamera`, `getParts`, `getSequence`, `on`.
 * `renderAt(t)` and `renderFrameRGBA(t)` depend only on (geometry, sequence, t).
 */
export class Engine {
  /**
   * @param {HTMLCanvasElement} canvas
   * @param {{pixelRatio?:number}} [opts]
   */
  constructor(canvas, opts = {}) {
    this.canvas = canvas;
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: false, alpha: true, premultipliedAlpha: true, preserveDrawingBuffer: true, powerPreference: 'high-performance' });
    this.renderer.toneMapping = THREE.NoToneMapping;
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFShadowMap;
    this.pixelRatio = opts.pixelRatio ?? Math.min(window.devicePixelRatio || 1, 2);
    this.scene = new THREE.Scene();
    this.freeCamera = new THREE.PerspectiveCamera(35, 16 / 9, 0.1, 400);
    this.seqCamera = new THREE.PerspectiveCamera(35, 16 / 9, 0.1, 400);
    this.envs = new EnvironmentManager(this.renderer);
    /** This engine's sky / ambient / environment fill radiance (shared by its materials only). */
    this.fill = createFill();
    this.lights = new LightRig(this.scene, this.renderer, this.fill);
    this.background = new BackgroundDome(this.scene, this.renderer);
    this.envLight = new EnvironmentLight(this.renderer, this.scene);
    this.inspectRig = buildInspectRig(this.scene);
    this.pipeline = new PostPipeline(this.renderer);
    this.exportPipelines = new Map();
    this.logoGroup = new THREE.Group();
    this.scene.add(this.logoGroup);
    this.volumetrics = new Volumetrics(this.renderer, this.lights, this.logoGroup);
    this.emission = new EmissionSystem(this);
    this.catcher = new THREE.Mesh(new THREE.PlaneGeometry(80, 80), new THREE.ShadowMaterial({ opacity: 0.45 }));
    this.catcher.rotation.x = -Math.PI / 2;
    this.catcher.receiveShadow = true;
    this.scene.add(this.catcher);
    /** Preview-only helpers (gizmos); hidden for every offline frame. */
    this.overlay = new THREE.Group();
    this.scene.add(this.overlay);
    /** Preview-only reference aids (ground grid); hidden for every offline frame. The selection outline is drawn after the scene in `renderAt` only. */
    this.guides = new THREE.Group();
    this.scene.add(this.guides);
    this.showGrid = true;
    /** Plane the reference grid lies in: 'xz' (floor) or, for the axis views, 'xy' / 'yz'. */
    this.gridPlane = 'xz';
    /** Preview-only camera (orthographic axis views) used instead of the free camera while set. */
    this.viewCamera = null;
    this.grid = null;
    this.logoBox = new THREE.Box3(new THREE.Vector3(-5, -2, -1), new THREE.Vector3(5, 2, 1));
    /** Scene containers by object id: `{id, kind, outer, inner, pivot}`; `outer` carries the user transform. */
    this.items = new Map();
    /** Primitive scene objects: `{id, mesh, mats}`. */
    this.prims = [];
    this.partMap = new Map();
    this.sceneSig = '';
    /** Bumped whenever nodes, primitives, their materials or shards are rebuilt (caches of derived lists compare it). */
    this.structureStamp = 0;
    this.selection = new Set();
    this.outline = null;
    /** 'shot' renders the Sequence camera in sequence mode, 'free' the orbit camera. */
    this.view = 'shot';
    /** Preview-only: show the environment as the viewport background. */
    this.showEnvBackground = false;
    this.mode = 'inspect';
    this.inspect = { wireframe: false, colorId: false, look: 'clay' };
    this.svgText = null;
    this.parsed = null;
    /** @type {import('./geometry.js').PartInfo[]} */
    this.parts = [];
    this.nodes = [];
    /** Messages about the last logo build (parts skipped as too small). */
    this.logoWarnings = [];
    this.sig = {};
    this.sequence = normalizeSequence(createDefaultSequence());
    this.listeners = {};
    this.envTexture = null;
    this.envToken = 0;
    this.envPending = Promise.resolve();
    /** Last HDR load failure, or null once an environment applied cleanly. */
    this.envError = null;
    this.inspectMats = null;
    this.setSize(canvas.clientWidth || 960, canvas.clientHeight || 540);
    this.lights.setVisible(false);
    this.#applyEnvironment();
  }

  /** Release every GPU resource the engine owns (render targets, textures, materials, geometry). The canvas stays usable by a new Engine. */
  dispose() {
    for (const n of this.nodes) {
      n.info.geometry.dispose();
      n.shards?.meshes.forEach((m) => m.geometry.dispose());
      n.mats?.forEach((m) => m.dispose());
    }
    for (const p of this.prims) {
      p.mesh.geometry.dispose();
      p.mats?.forEach((m) => m.dispose());
    }
    this.nodes = [];
    this.prims = [];
    this.logoGroup.clear();
    if (this.inspectMats) {
      this.inspectMats.clay.dispose();
      this.inspectMats.wire.dispose();
      for (const m of this.inspectMats.ids.values()) m.dispose();
      this.inspectMats = null;
    }
    if (this.outline) {
      this.outline.rt.dispose();
      this.outline.mask.dispose();
      this.outline.quad.material.dispose();
      this.outline.quad.geometry.dispose();
      this.outline = null;
    }
    this.grid?.geometry.dispose();
    this.catcher.geometry.dispose();
    this.catcher.material.dispose();
    this.volumetrics.dispose();
    this.emission.dispose();
    this.background.dispose();
    this.envLight.dispose();
    this.lights.dispose();
    this.pipeline.dispose();
    for (const p of this.exportPipelines.values()) p.dispose();
    this.exportPipelines.clear();
    this.envs.dispose();
    this.renderer.dispose();
  }

  /** Subscribe to engine events ('logo', 'sequence', 'mode', 'fit', 'envError', 'warning'). */
  on(name, fn) {
    (this.listeners[name] ||= []).push(fn);
    return this;
  }

  #emit(name, payload) {
    for (const fn of this.listeners[name] || []) fn(payload);
  }

  /** Resize the preview drawing buffer (CSS pixels). */
  setSize(w, h) {
    this.renderer.setPixelRatio(1);
    this.renderer.setSize(Math.round(w * this.pixelRatio), Math.round(h * this.pixelRatio), false);
    this.freeCamera.aspect = w / h;
    this.freeCamera.updateProjectionMatrix();
  }

  /** @returns {import('./schema.js').Sequence} the current normalized Sequence */
  getSequence() {
    return this.sequence;
  }

  /** @returns {import('./geometry.js').PartInfo[]} metadata for each logo part */
  getParts() {
    return this.parts;
  }

  /** Switch between 'inspect' (clay, free camera) and 'sequence' (full shot). */
  setMode(mode) {
    this.mode = mode;
    this.#applyLook();
    this.#emit('mode', mode);
  }

  /** @param {Partial<InspectOptions>} o */
  setInspect(o) {
    Object.assign(this.inspect, o);
    this.#applyLook();
  }

  /**
   * Load a normalized SVG (from /api/ingest) and build the 3D logo.
   * @param {string} svgText
   */
  loadSvgText(svgText) {
    this.svgText = svgText;
    this.#rebuildLogo();
    this.#emit('logo', this.parts);
  }

  /**
   * Replace the Sequence. Rebuilds only the parts of the scene whose inputs changed.
   * @param {Partial<import('./schema.js').Sequence>} input
   * @returns {Promise<void>} resolves once HDR environment (if any) is ready
   */
  setSequence(input) {
    const seq = normalizeSequence(input);
    this.sequence = seq;
    const logoSig = structureGeometrySig(seq.logo) + JSON.stringify(seq.scene.deletedParts);
    if (this.svgText && logoSig !== this.sig.logo) this.#rebuildLogo();
    else if (this.svgText) {
      const changed = this.nodes.filter((n) => partGeometrySig(seq, n.info.id) !== n.geoSig).map((n) => n.info.id);
      if (changed.length) this.#rebuildParts(changed);
      this.#computeOrder();
      this.#ensureShards();
    }
    this.sig.logo = logoSig;
    this.#syncScene();
    const matSig = JSON.stringify([seq.materials, this.sceneSig]);
    if (matSig !== this.sig.mats && (this.nodes.length || this.prims.length)) this.#buildMaterials();
    this.sig.mats = matSig;
    this.lights.sync(seq.lights, seq.shadows);
    this.lights.setVisible(this.lookFull);
    this.catcher.material.opacity = seq.shadows.catcher.opacity;
    this.catcher.position.y = seq.shadows.catcher.y;
    this.#applyEnvironment();
    this.#emit('sequence', seq);
    return this.envPending;
  }

  /**
   * Resolves once the sequence environment (HDR) is loaded; rejects if it failed to load.
   * @returns {Promise<void>}
   */
  async ready() {
    await this.envPending;
    if (this.envError) throw this.envError;
  }

  /**
   * Load a user .hdr/.exr and set it as the sequence environment.
   * @param {string} url object or http URL
   * @param {'hdr'|'exr'} format
   */
  async loadHDR(url, format) {
    const seq = { ...this.sequence, environment: { ...this.sequence.environment, kind: 'hdr', hdrUrl: url, hdrFormat: format } };
    await this.setSequence(seq);
  }

  // ---------------------------------------------------------------- logo

  #rebuildLogo() {
    const lp = this.sequence.logo;
    for (const n of this.nodes) {
      n.info.geometry.dispose();
      n.shards?.meshes.forEach((m) => m.geometry.dispose());
      n.mats?.forEach((m) => m.dispose());
    }
    this.logoGroup.clear();
    for (const m of this.inspectMats?.ids.values() || []) m.dispose();
    this.inspectMats?.ids.clear();
    const full = parseLogoSvg(this.svgText, lp.fitWidth);
    // Deleted parts are left out of everything built from the logo (geometry, animation order, bounds, emission); an all-deleted list is ignored.
    this.fullPartIds = full.parts.map((p) => p.id);
    const deleted = new Set(deletedOf(this.sequence, this.fullPartIds));
    if (!deleted.size) this.sequence.scene.deletedParts = [];
    this.parsed = { ...full, parts: full.parts.filter((p) => !deleted.has(p.id)) };
    this.parts = buildLogoParts(this.parsed, lp, (id) => resolveLogoParams(this.sequence, id));
    this.structureStamp++;
    this.nodes = this.parts.map((info) => {
      const group = new THREE.Group();
      group.position.fromArray(info.center);
      const whole = new THREE.Mesh(info.geometry);
      whole.castShadow = whole.receiveShadow = true;
      group.add(whole);
      this.logoGroup.add(group);
      return { info, raw: this.parsed.parts[info.rawIndex], group, whole, shards: null, mats: null, geoSig: partGeometrySig(this.sequence, info.id) };
    });
    this.partMap = new Map(this.parts.map((p) => [p.id, p]));
    this.sceneSig = '';
    this.#syncScene();
    this.#computeOrder();
    this.#buildMaterials();
    this.#ensureShards();
    this.logoWarnings = this.parts.skipped?.length ? [`${this.parts.skipped.length} part(s) too small to build were skipped: ${this.parts.skipped.slice(0, 4).join(', ')}${this.parts.skipped.length > 4 ? ', ...' : ''}`] : [];
    for (const w of this.logoWarnings) this.#emit('warning', w);
    this.#updateBounds();
  }

  #updateBounds() {
    const box = new THREE.Box3();
    for (const p of this.parts) box.expandByPoint(new THREE.Vector3(...p.bbox.min).add(new THREE.Vector3(...p.center))).expandByPoint(new THREE.Vector3(...p.bbox.max).add(new THREE.Vector3(...p.center)));
    if (box.isEmpty()) box.set(new THREE.Vector3(-5, -2, -1), new THREE.Vector3(5, 2, 1));
    this.lights.setBounds(1.5 * box.getBoundingSphere(new THREE.Sphere()).radius + 1);
    this.logoBox = box;
  }

  /** Rebuild only the given parts (per-object / per-group geometry edits); everything else keeps its geometry. */
  #rebuildParts(ids) {
    for (const id of ids) {
      const n = this.nodes.find((x) => x.info.id === id);
      const info = buildLogoPart(this.parsed, n.info.rawIndex, resolveLogoParams(this.sequence, id));
      if (!info) { this.#rebuildLogo(); return; }
      n.info.geometry.dispose();
      if (n.shards) {
        n.group.remove(n.shards.group);
        n.shards.meshes.forEach((m) => m.geometry.dispose());
        n.shards = null;
      }
      info.index = n.info.index;
      n.info = info;
      n.geoSig = partGeometrySig(this.sequence, id);
      n.group.position.fromArray(info.center);
      n.whole.geometry = info.geometry;
      this.parts[info.index] = info;
      this.partMap.set(id, info);
    }
    assignNormX(this.parts);
    this.#updateBounds();
  }

  #computeOrder() {
    const { order } = this.sequence.animation;
    const idx = this.parts.map((_, i) => i);
    const x = (i) => this.parts[i].center[0];
    if (order === 'ltr') idx.sort((a, b) => x(a) - x(b));
    else if (order === 'rtl') idx.sort((a, b) => x(b) - x(a));
    else if (order === 'center-out') idx.sort((a, b) => Math.abs(this.parts[a].normX - 0.5) - Math.abs(this.parts[b].normX - 0.5));
    else {
      const r = mulberry32(hashString('order' + this.sequence.meta.seed));
      for (let i = idx.length - 1; i > 0; i--) { const j = Math.floor(r() * (i + 1)); [idx[i], idx[j]] = [idx[j], idx[i]]; }
    }
    this.rank = new Array(idx.length);
    idx.forEach((partIndex, r) => { this.rank[partIndex] = r; });
  }

  /** Style, params and overrides of a part. `keyed` = the keyed intro params of this frame (they replace the sequence params, not a part's own). */
  #styleFor(info, keyed = null) {
    const anim = this.sequence.animation;
    const ov = anim.partOverrides?.[info.id] || {};
    const id = ov.style || anim.style;
    const style = getAnimation(id) || getAnimation('unit-arrive');
    const params = { ...style.defaults, ...(ov.style ? {} : anim.params), ...(ov.style ? {} : keyed), ...(ov.params || {}) };
    return { style, params, ov };
  }

  /** Intro start and duration of part `i` (the part's own delay and duration override the shared ones). */
  #introTiming(i, anim) {
    const ov = anim.partOverrides?.[this.nodes[i].info.id] || {};
    return { start: anim.start + this.rank[i] * anim.stagger + (ov.delay || 0), duration: ov.duration ?? anim.duration };
  }

  /** The time span the intro covers across all parts: `[first start, last end]`. */
  #introSpan(anim) {
    let lo = Infinity, hi = -Infinity;
    for (let i = 0; i < this.nodes.length; i++) {
      const { start, duration } = this.#introTiming(i, anim);
      lo = Math.min(lo, start); hi = Math.max(hi, start + duration);
    }
    return lo <= hi ? [lo, hi] : [0, 1];
  }

  /** The time span the exit covers across all parts (each part leaves with its own delay): `[first start, last end]`. */
  #exitSpan(anim, plan) {
    let lo = Infinity, hi = -Infinity;
    for (let i = 0; i < this.nodes.length; i++) {
      const start = plan.start + plan.rank[i] * anim.exit.stagger + (anim.partOverrides?.[this.nodes[i].info.id]?.delay || 0);
      lo = Math.min(lo, start); hi = Math.max(hi, start + anim.exit.duration);
    }
    return lo <= hi ? [lo, hi] : [0, 1];
  }

  /**
   * Where the clock puts the animation at time t, as a 0..1 progress: `'intro'` and `'exit'` for the whole logo, `'part'` for one part
   * (or the first part of a group). Used to start a progress track from the value the clock gives now, so adding the first key changes nothing.
   * @param {'intro'|'exit'|'part'} kind
   * @param {number} t seconds
   * @param {string} [id] object id for `'part'`
   */
  clockProgress(kind, t, id) {
    const anim = this.sequence.animation;
    if (!this.nodes.length) return 0;
    let lo, hi;
    if (kind === 'part') {
      const partIds = this.parts.map((p) => p.id);
      const pid = partIds.includes(id) ? id : [...expandSelection(this.sequence, [id], partIds)].find((x) => partIds.includes(x));
      const i = this.nodes.findIndex((n) => n.info.id === pid);
      if (i < 0) return 0;
      const { start, duration } = this.#introTiming(i, anim);
      lo = start; hi = start + duration;
    } else if (kind === 'exit') {
      [lo, hi] = this.#exitSpan(anim, this.#exitPlan(this.nodes.length));
    } else [lo, hi] = this.#introSpan(anim);
    return Math.min(1, Math.max(0, (t - lo) / Math.max(1e-6, hi - lo)));
  }

  /** Build pre-fractured shard meshes for every part whose style requests them. */
  #ensureShards() {
    const lp = this.sequence.logo, seed = this.sequence.meta.seed;
    const xf = svgTransform(this.parsed.fit);
    const ex = this.sequence.animation.exit;
    const exitBase = ex?.enabled ? getAnimation(ex.style) || getAnimation('tracking-z') : null;
    const exitCfg = exitBase?.fracture?.(exitParams(exitBase, this.sequence.animation.style === ex.style ? this.sequence.animation.params : {}, ex.params));
    for (const n of this.nodes) {
      const { style, params } = this.#styleFor(n.info);
      const cfg = style.fracture?.(params) || exitCfg;
      if (!cfg) { if (n.shards) n.shards.group.visible = false; continue; }
      const key = JSON.stringify([cfg, seed, lp.curveSegments, n.geoSig]);
      if (n.shards?.key === key) continue;
      if (n.shards) { n.group.remove(n.shards.group); n.shards.meshes.forEach((m) => m.geometry.dispose()); }
      const groups = shapesToGroups(n.raw.shapes, xf, lp.curveSegments);
      const sites = fractureSites(groups, { count: cfg.count, seed: hashString(seed + n.info.id) });
      const [cx, cy] = n.info.center;
      const pieces = carveShards(n.info.geometry, sites.map((p) => [p[0] - cx, p[1] - cy]));
      const group = new THREE.Group();
      const meshes = pieces.map((piece, si) => {
        const mesh = new THREE.Mesh(piece.geometry);
        mesh.castShadow = mesh.receiveShadow = true;
        mesh.userData = { rest: piece.center, index: si, dist: Math.hypot(piece.center[0], piece.center[1]) };
        mesh.position.fromArray(piece.center);
        group.add(mesh);
        return mesh;
      });
      group.visible = false;
      n.group.add(group);
      n.shards = { key, group, meshes };
    }
    this.structureStamp++;
    this.#assignMaterials();
  }

  // ------------------------------------------------------------ materials

  #buildMaterials() {
    this.structureStamp++;
    for (const n of this.nodes) {
      n.mats?.forEach((m) => m.dispose());
      n.mats = this.#makeMats(resolveSlots(this.sequence, n.info.id));
    }
    for (const p of this.prims) {
      p.mats?.forEach((m) => m.dispose());
      p.mats = this.#makeMats(resolveSlots(this.sequence, p.id));
    }
    this.#assignMaterials();
  }

  #makeMats(set) {
    return SLOTS.map((slot) => {
      const m = createMaterial(set[slot].base, set[slot].overrides, this.fill);
      m.userData.baseOpacity = m.opacity;
      m.userData.baseTransparent = m.transparent;
      m.userData.baseEmissive = m.emissive.clone();
      m.userData.baseEmissiveIntensity = m.emissiveIntensity;
      return m;
    });
  }

  #inspectMaterials() {
    if (!this.inspectMats) {
      this.inspectMats = {
        clay: createMaterial('clay-gray', {}, this.fill),
        wire: Object.assign(createMaterial('clay-gray', {}, this.fill), { wireframe: true }),
        ids: new Map(),
      };
    }
    return this.inspectMats;
  }

  #assignMaterials() {
    const inspect = !this.lookFull;
    const im = this.#inspectMaterials();
    this.nodes.forEach((n, i) => {
      let mat;
      if (!inspect) mat = n.mats;
      else if (this.inspect.colorId) {
        if (!im.ids.has(i)) {
          const c = new THREE.Color().setHSL(((i * 0.381966) % 1), 0.65, 0.55);
          im.ids.set(i, createMaterial('clay-gray', { color: '#' + c.getHexString(), roughness: 0.6 }, this.fill));
        }
        mat = im.ids.get(i);
      } else mat = this.inspect.wireframe ? im.wire : im.clay;
      n.whole.material = mat;
      n.shards?.meshes.forEach((m) => { m.material = mat; });
    });
    for (const p of this.prims) {
      let mat;
      if (!inspect && !p.mats) continue;
      if (!inspect) mat = slotOrder(p.kind).map((slot) => p.mats[SLOTS.indexOf(slot)]);
      else if (this.inspect.colorId) {
        const key = `p:${p.id}`;
        if (!im.ids.has(key)) {
          const c = new THREE.Color().setHSL((hashString(p.id) % 1000) / 1000, 0.65, 0.55);
          im.ids.set(key, createMaterial('clay-gray', { color: '#' + c.getHexString(), roughness: 0.6 }, this.fill));
        }
        mat = im.ids.get(key);
      } else mat = this.inspect.wireframe ? im.wire : im.clay;
      p.mesh.material = Array.isArray(mat) && mat.length === 1 ? mat[0] : mat;
    }
  }

  // ---------------------------------------------------------- environment

  #applyEnvironment() {
    const seq = this.sequence;
    const env = !this.lookFull ? { kind: 'procedural', preset: 'neutral-gray' } : seq.environment;
    const token = ++this.envToken;
    if (env.kind === 'hdr' && env.hdrUrl) {
      this.envPending = this.envs.hdr(env.hdrUrl, env.hdrFormat).then((tex) => {
        if (token !== this.envToken) return;
        this.scene.environment = tex;
        this.envError = null;
      }, (err) => {
        if (token !== this.envToken) return;
        this.envError = new Error(`Could not load the HDR environment: ${err?.message || err}`);
        this.#emit('envError', this.envError);
      });
    } else {
      this.scene.environment = this.envs.procedural(env.preset);
      this.envError = null;
      this.envPending = Promise.resolve();
    }
    this.envPending = Promise.all([this.envPending, this.background.load(seq.environment.background), this.lights.ready()]).then(() => {});
  }

  // ----------------------------------------------------------- scene objects

  /** True when lights, materials and environment of the Sequence are shown: Sequence mode, or Inspect with the full look. */
  get lookFull() {
    return this.mode === 'sequence' || this.inspect.look === 'full';
  }

  #applyLook() {
    const full = this.lookFull;
    this.lights.setVisible(full);
    this.inspectRig.visible = !full;
    this.#assignMaterials();
    this.#applyEnvironment();
  }

  /**
   * Build the container nodes for groups, parts and primitives: parts and primitives hang under their group's
   * `inner` node (which cancels the group pivot), so rest positions stay in logo space. No-op when the structure is unchanged.
   */
  #syncScene() {
    const seq = this.sequence;
    const sig = JSON.stringify([seq.scene.groups.map((g) => [g.id, g.parent, g.pivot]), seq.scene.primitives.map((q) => [q.id, q.kind, q.parent, q.params]), this.parts.map((q) => parentOf(seq, q.id))]);
    if (sig === this.sceneSig) return;
    this.sceneSig = sig;
    this.structureStamp++;
    for (const p of this.prims) {
      p.mesh.geometry.dispose();
      p.mats?.forEach((m) => m.dispose());
    }
    this.logoGroup.clear();
    this.items = new Map();
    this.prims = [];
    const make = (id, kind, pivot) => {
      const outer = new THREE.Group();
      const inner = new THREE.Group();
      inner.position.fromArray(pivot).negate();
      outer.add(inner);
      const item = { id, kind, outer, inner, pivot };
      this.items.set(id, item);
      return item;
    };
    for (const g of seq.scene.groups) make(g.id, 'group', g.pivot);
    for (const n of this.nodes) make(n.info.id, 'part', n.info.center).inner.add(n.group);
    for (const q of seq.scene.primitives) {
      const item = make(q.id, 'primitive', [0, 0, 0]);
      const mesh = new THREE.Mesh(buildPrimitiveGeometry(q.kind, q.params));
      mesh.castShadow = mesh.receiveShadow = true;
      item.inner.add(mesh);
      this.prims.push({ id: q.id, kind: q.kind, mesh, mats: null });
    }
    for (const item of this.items.values()) {
      const parent = this.items.get(parentOf(seq, item.id));
      (parent?.kind === 'group' ? parent.inner : this.logoGroup).add(item.outer);
    }
    this.#applySelectionLayers();
  }

  /** Position every container from its user transform (tracks sampled at t). Ground truth of the transform order. */
  #applySceneTransforms(t) {
    const seq = this.sequence;
    for (const item of this.items.values()) {
      const tr = sampleTransform(recordOf(seq, item.id), t);
      const o = item.outer;
      o.position.set(item.pivot[0] + tr.position[0], item.pivot[1] + tr.position[1], item.pivot[2] + tr.position[2]);
      o.rotation.set(tr.rotation[0] * D2R, tr.rotation[1] * D2R, tr.rotation[2] * D2R, 'XYZ');
      o.scale.fromArray(tr.scale);
    }
  }

  /** Rest pose (no animation style): used by Inspect. */
  #applyRest() {
    for (const n of this.nodes) {
      n.group.position.fromArray(n.info.center);
      n.group.rotation.set(0, 0, 0);
      n.group.scale.setScalar(1);
      n.group.visible = true;
      n.whole.visible = true;
      if (n.shards) n.shards.group.visible = false;
      for (const m of n.mats || []) {
        m.opacity = m.userData.baseOpacity;
        const transparent = m.userData.baseTransparent;
        if (m.transparent !== transparent) { m.transparent = transparent; m.needsUpdate = true; }
        m.emissive.copy(m.userData.baseEmissive);
        m.emissiveIntensity = m.userData.baseEmissiveIntensity;
      }
    }
    return 0;
  }

  /** Shot camera pose at t, including the independent target track and the follow-object target. */
  shotPose(t) {
    const seq = this.sequence;
    const gone = deletedOf(seq, this.fullPartIds);
    return evaluateShotCamera(seq, t, (id) => (!gone.includes(id) && (this.partMap.has(id) || recordOf(seq, id)) ? this.getObjectFrame(id, t).world.elements.slice(12, 15) : null));
  }

  /**
   * The shot camera at t exactly as a render sees it: path, target track or follow, shake and animation impulse (an imported camera has no impulse).
   * Used to bake the camera for export. Leaves the scene posed at t (the next render re-poses it).
   * @returns {{position:number[], quaternion:number[], fov:number, distance:number}} quaternion [x,y,z,w]; distance = camera to target (before shake)
   */
  shotCameraAt(t) {
    this.#applySceneTransforms(t);
    const pose = this.shotPose(t);
    const impulse = this.#applyAnimation(t, pose);
    const cam = this.bakeCamera ||= new THREE.PerspectiveCamera(35, 16 / 9, 0.1, 400);
    applyPose(cam, pose, { shake: shakeOffset(this.sequence.camera.shake, t, this.sequence.camera.baked ? 0 : impulse) });
    return { position: cam.position.toArray(), quaternion: cam.quaternion.toArray(), fov: cam.fov, distance: new THREE.Vector3().fromArray(pose.position).distanceTo(new THREE.Vector3().fromArray(pose.target)) };
  }

  /** Frame of an object ignoring its animation style: `{parent, world, pivot, transform}` (see scene-graph.js objectFrame). */
  getObjectFrame(id, t) {
    return objectFrame(this.sequence, id, t, (pid) => this.partMap.get(pid)?.center);
  }

  /** World position of an object's pivot as last rendered, including its animation style (null for unknown ids). Viewport helper. */
  getRenderedPosition(id) {
    const node = this.nodes.find((n) => n.info.id === id)?.group || this.items.get(id)?.outer;
    if (!node) return null;
    node.updateWorldMatrix(true, false);
    return node.matrixWorld.elements.slice(12, 15);
  }

  /** Rest-space box `{min,max}` of a logo part (null for unknown ids). */
  partBox(id) {
    const p = this.partMap.get(id);
    if (!p) return null;
    return { min: p.bbox.min.map((v, i) => v + p.center[i]), max: p.bbox.max.map((v, i) => v + p.center[i]) };
  }

  /** Rest-space bounds `{min,max}` of objects, or null. */
  restBounds(ids) {
    return restBounds(this.sequence, ids, (id) => this.partBox(id), this.parts.map((p) => p.id));
  }

  /** Meshes that can be picked in the viewport, with their object id. */
  pickables() {
    const out = [];
    for (const n of this.nodes) if (n.group.visible && n.whole.visible && this.#chainVisible(n.group)) out.push({ id: n.info.id, mesh: n.whole });
    for (const p of this.prims) out.push({ id: p.id, mesh: p.mesh });
    const shy = this.#shyObjects();
    return shy.size ? out.filter((i) => !shy.has(i.id)) : out;
  }

  /** Ids of the objects hidden in the viewport (shy objects and everything inside shy groups). Viewport only: exports never read this. */
  #shyObjects() {
    if (!this.sequence.scene.shy.length) return NO_IDS;
    if (this.shyCache?.seq !== this.sequence || this.shyCache.stamp !== this.structureStamp) {
      this.shyCache = { seq: this.sequence, stamp: this.structureStamp, ids: shyIds(this.sequence, this.parts.map((p) => p.id)) };
    }
    return this.shyCache.ids;
  }

  #chainVisible(o) {
    for (let c = o; c; c = c.parent) if (!c.visible) return false;
    return true;
  }

  /** Highlight objects in the preview (a group highlights everything inside it). Never part of an offline render. */
  setSelection(ids) {
    this.selection = expandSelection(this.sequence, ids, this.parts.map((p) => p.id));
    this.#applySelectionLayers();
  }

  #applySelectionLayers() {
    for (const n of this.nodes) {
      const on = this.selection.has(n.info.id);
      for (const m of [n.whole, ...(n.shards?.meshes || [])]) { if (on) m.layers.enable(1); else m.layers.disable(1); }
    }
    for (const p of this.prims) { if (this.selection.has(p.id)) p.mesh.layers.enable(1); else p.mesh.layers.disable(1); }
  }

  #updateGrid() {
    if (!this.grid) {
      this.grid = new THREE.GridHelper(80, 80, 0x7d8590, 0x454b53);
      for (const m of [this.grid.material].flat()) Object.assign(m, { transparent: true, opacity: 0.55, depthWrite: false, toneMapped: false });
      this.grid.renderOrder = -1;
      this.guides.add(this.grid);
    }
    const c = this.sequence.shadows.catcher;
    const b = this.logoBox;
    this.grid.rotation.set(this.gridPlane === 'xy' ? Math.PI / 2 : 0, 0, this.gridPlane === 'yz' ? Math.PI / 2 : 0);
    this.grid.position.set(this.gridPlane === 'yz' ? b.min.x : 0, this.gridPlane === 'xz' ? (c.enabled ? c.y : b.min.y) : 0, this.gridPlane === 'xy' ? b.min.z : 0);
    for (const m of [this.grid.material].flat()) m.opacity = this.gridPlane === 'xz' ? 0.55 : 1;
    this.grid.visible = this.showGrid;
  }

  /** Draw the selection tint and outline over the finished frame (preview only). */
  #renderSelection(camera, size) {
    const meshes = [];
    for (const n of this.nodes) if (this.selection.has(n.info.id)) meshes.push(n.whole);
    if (!meshes.length && !this.prims.some((p) => this.selection.has(p.id))) return;
    const r = this.renderer;
    if (!this.outline) {
      const quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), new THREE.ShaderMaterial({
        uniforms: { tMask: { value: null }, texel: { value: new THREE.Vector2() }, color: { value: new THREE.Vector3(...SELECT_COLOR) }, width: { value: 2 } },
        vertexShader: OUTLINE_VERT, fragmentShader: OUTLINE_FRAG, transparent: true, depthTest: false, depthWrite: false, toneMapped: false,
        blending: THREE.CustomBlending, blendEquation: THREE.AddEquation, blendSrc: THREE.OneFactor, blendDst: THREE.OneMinusSrcAlphaFactor,
        blendSrcAlpha: THREE.OneFactor, blendDstAlpha: THREE.OneMinusSrcAlphaFactor,
      }));
      quad.frustumCulled = false;
      const sc = new THREE.Scene();
      sc.add(quad);
      this.outline = { quad, scene: sc, cam: new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1), rt: new THREE.WebGLRenderTarget(4, 4, { samples: 4 }), mask: new THREE.MeshBasicMaterial({ color: 0xffffff }) };
    }
    const o = this.outline;
    if (o.rt.width !== size.x || o.rt.height !== size.y) o.rt.setSize(size.x, size.y);
    const prev = { target: r.getRenderTarget(), auto: r.autoClear, alpha: r.getClearAlpha(), color: r.getClearColor(new THREE.Color()), bg: this.scene.background, mask: camera.layers.mask, override: this.scene.overrideMaterial };
    r.setRenderTarget(o.rt);
    r.setClearColor(0x000000, 0);
    r.clear();
    this.scene.background = null;
    this.scene.overrideMaterial = o.mask;
    camera.layers.set(1);
    this.guides.visible = false;
    r.render(this.scene, camera);
    this.guides.visible = true;
    camera.layers.mask = prev.mask;
    this.scene.overrideMaterial = prev.override;
    this.scene.background = prev.bg;
    r.setRenderTarget(null);
    r.autoClear = false;
    o.quad.material.uniforms.tMask.value = o.rt.texture;
    o.quad.material.uniforms.texel.value.set(1 / size.x, 1 / size.y);
    o.quad.material.uniforms.width.value = Math.max(2, 1.25 * this.pixelRatio);
    r.render(o.scene, o.cam);
    r.autoClear = prev.auto;
    r.setClearColor(prev.color, prev.alpha);
    r.setRenderTarget(prev.target);
  }

  // ----------------------------------------------------------- evaluation

  /** Apply sequence state at time t to the scene; returns the active camera and resolved post settings. */
  #evaluate(t, aspect, jitter = {}, previewCamera = null) {
    const seq = this.sequence;
    if (!this.lookFull) {
      this.freeCamera.aspect = aspect;
      this.freeCamera.updateProjectionMatrix();
      this.#applyRest();
      this.#applySceneTransforms(t);
      this.catcher.visible = false;
      this.scene.environmentIntensity = 0.55;
      this.scene.environmentRotation.set(0, 0, 0);
      this.background.hide();
      this.envLight.update(null, 0, 0);
      this.emission.hide();
      clearFill(this.fill);
      return { camera: this.freeCamera, post: INSPECT_POST };
    }
    this.#applySceneTransforms(t);
    const inspectFull = this.mode === 'inspect';
    const pose = this.shotPose(t);
    const impulse = inspectFull ? this.#applyRest() : this.#applyAnimation(t, pose);
    if (inspectFull) {
      this.freeCamera.aspect = aspect;
      this.freeCamera.updateProjectionMatrix();
    }
    const kv = (this.keyed = evalKeyed(seq, t, this.keyedScratch ||= {}));
    this.lights.update(t, kv);
    this.catcher.visible = seq.shadows.enabled && seq.shadows.catcher.enabled;
    const env = seq.environment;
    this.scene.environmentIntensity = kv['env:intensity'];
    const envRot = kv['env:rotation'];
    this.scene.environmentRotation.set(0, envRot * D2R, 0);
    this.background.update({ ...env.background, blur: kv['env:blur'] }, { texture: this.scene.environment, rotation: envRot });
    this.envLight.update(this.scene.environment, envRot, kv['env:light'], this.#usesEnvLight(seq));
    const cam = this.seqCamera;
    cam.aspect = aspect;
    const dof = seq.camera.dof;
    let lens;
    let focusDistance;
    if (jitter.lens && dof.enabled) {
      const dist = new THREE.Vector3().fromArray(pose.position).distanceTo(new THREE.Vector3().fromArray(pose.target));
      focusDistance = dof.focusDistance ?? dist;
      lens = [jitter.lens[0] * dof.aperture, jitter.lens[1] * dof.aperture];
    }
    applyPose(cam, pose, { shake: shakeOffset(seq.camera.shake, t, seq.camera.baked ? 0 : impulse), lens, focusDistance });
    if (jitter.pixel) {
      cam.projectionMatrix.elements[8] += (2 * jitter.pixel[0]) / jitter.size[0];
      cam.projectionMatrix.elements[9] += (2 * jitter.pixel[1]) / jitter.size[1];
      cam.projectionMatrixInverse.copy(cam.projectionMatrix).invert();
    }
    this.emission.update(t, (previewCamera || (inspectFull ? this.freeCamera : cam)).position);
    const p = seq.post;
    return {
      camera: inspectFull ? this.freeCamera : cam,
      post: {
        ...p, exposure: kv['post:exposure'], chromaticAberration: kv['post:ca'], grain: kv['post:grain'],
        bloom: { ...p.bloom, strength: kv['post:bloom'], radius: kv['post:bloomRadius'], threshold: kv['post:bloomThreshold'], knee: kv['post:bloomKnee'] },
      },
    };
  }

  /** True when the sequence uses the environment light at all (its value or any key above 0): decided from the static data, cached per Sequence. */
  #usesEnvLight(seq) {
    if (this.envLightCache?.seq !== seq) this.envLightCache = { seq, on: seq.environment.lightIntensity > 0 || seq.environment.lightIntensityTrack.some((k) => k.v > 0) };
    return this.envLightCache.on;
  }

  /** Exit (outro) style, params, start time and per-part ranks; cached per Sequence and logo build. */
  #exitPlan(count) {
    const anim = this.sequence.animation, ex = anim.exit;
    if (this.exitCache?.seq === this.sequence && this.exitCache.parts === this.parts) return this.exitCache.plan;
    const base = getAnimation(ex.style) || getAnimation('tracking-z');
    const plan = {
      style: exitStyle(base),
      params: exitParams(base, anim.style === ex.style ? anim.params : {}, ex.params),
      start: ex.start ?? defaultExitStart(ex, this.sequence.meta.duration, count),
      rank: rankParts(this.parts, ex.order, this.sequence.meta.seed),
    };
    this.exitCache = { seq: this.sequence, parts: this.parts, plan };
    return plan;
  }

  /** Express the shot camera in the frame a part's animation offset is applied in (its parent node); returns `env`. */
  #cameraFor(node, pose, scratch) {
    const parent = node.group.parent;
    scratch.inv.copy(parent.matrixWorld).invert();
    scratch.pos.fromArray(pose.position).applyMatrix4(scratch.inv);
    scratch.target.fromArray(pose.target).applyMatrix4(scratch.inv);
    const e = parent.matrixWorld.elements;
    const k = Math.cbrt(Math.abs(e[0] * (e[5] * e[10] - e[6] * e[9]) - e[4] * (e[1] * e[10] - e[2] * e[9]) + e[8] * (e[1] * e[6] - e[2] * e[5]))) || 1;
    const cam = scratch.env.camera;
    cam.position[0] = scratch.pos.x; cam.position[1] = scratch.pos.y; cam.position[2] = scratch.pos.z;
    cam.target[0] = scratch.target.x; cam.target[1] = scratch.target.y; cam.target[2] = scratch.target.z;
    cam.fov = pose.fov;
    cam.near = this.seqCamera.near / k;
    return scratch.env;
  }

  /** Evaluate the animation for every part; returns summed camera impulse. `camPose` is the shot camera pose at `t`. */
  #applyAnimation(t, camPose) {
    const anim = this.sequence.animation;
    const seed = this.sequence.meta.seed;
    const count = this.nodes.length;
    let impulse = 0;
    const scratch = this.animScratch ||= { inv: new THREE.Matrix4(), pos: new THREE.Vector3(), target: new THREE.Vector3(), env: { camera: { position: [0, 0, 0], target: [0, 0, 0], fov: 35, near: 0.1 } } };
    this.logoGroup.updateMatrixWorld(true);
    const exit = anim.exit?.enabled ? this.#exitPlan(count) : null;
    const keyed = evalAnimKeyed(anim, t);
    // Progress keys replace the clock: the intro runs on a virtual time spanning the whole intro, the exit likewise.
    const introClock = keyed.progress === null ? t : (([lo, hi]) => lo + keyed.progress * (hi - lo))(this.#introSpan(anim));
    const exitKeyed = exit && keyed.exitProgress !== null;
    const exitClock = exitKeyed && keyed.exitProgress > 0 ? (([lo, hi]) => lo + keyed.exitProgress * (hi - lo))(this.#exitSpan(anim, exit)) : null;
    const exitParamsNow = exit && keyed.exitParams ? { ...exit.params, ...keyed.exitParams } : exit?.params;
    // The exit keeps running by the clock unless its own progress is keyed (also over a hand-timed intro).
    const exitByClock = exit && !exitKeyed;
    this.nodes.forEach((n, i) => {
      const { info } = n;
      let { style, params, ov } = this.#styleFor(info, keyed.params);
      const timing = this.#introTiming(i, anim);
      let duration = timing.duration;
      let lt = introClock - timing.start;
      const own = ov.progressTrack;
      const handTimed = !!own?.length || keyed.progress !== null;
      if (own?.length) lt = Math.min(1, Math.max(0, sampleTrack(own, t, 0))) * duration;
      if (exitClock !== null || exitByClock) {
        // A clock-driven part leaves no earlier than its own intro ends (no jump); a hand-timed one leaves at the exit start. A delayed part leaves correspondingly later.
        const delay = ov.delay || 0;
        const exitStart = exit.start + exit.rank[i] * anim.exit.stagger + delay;
        const exitLt = exitClock !== null ? exitClock - exitStart : t - (handTimed ? exitStart : Math.max(exitStart, timing.start + duration));
        if (exitLt >= 0) ({ style, params, duration, lt } = { style: exit.style, params: exitParamsNow, duration: anim.exit.duration, lt: exitLt });
      }
      const rng = mulberry32(hashString(`${seed}:${info.id}`));
      const st = style.evaluate(info, i, count, lt, duration, params, rng, this.#cameraFor(n, camPose, scratch)) || {};
      if (style.impulse) impulse += style.impulse(info, i, count, lt, duration, params);
      const op = st.opacity ?? 1;
      const useShards = st.mode === 'shards' && n.shards;
      n.group.position.set(info.center[0] + (st.position?.[0] || 0), info.center[1] + (st.position?.[1] || 0), info.center[2] + (st.position?.[2] || 0));
      n.group.rotation.set(st.rotation?.[0] || 0, st.rotation?.[1] || 0, st.rotation?.[2] || 0);
      const sc = st.scale ?? 1;
      if (Array.isArray(sc)) n.group.scale.fromArray(sc); else n.group.scale.setScalar(sc);
      n.group.visible = op > 0.001 || useShards;
      n.whole.visible = !useShards;
      if (n.shards) n.shards.group.visible = !!useShards;
      if (useShards && style.evaluateShard) {
        const cnt = n.shards.meshes.length;
        for (const m of n.shards.meshes) {
          const { rest, index, dist } = m.userData;
          const srng = mulberry32(hashString(`${seed}:${info.id}:${index}`));
          const s = style.evaluateShard({ index, count: cnt, offset: rest, dist }, info, i, count, lt, duration, params, srng) || {};
          m.position.set(rest[0] + (s.position?.[0] || 0), rest[1] + (s.position?.[1] || 0), rest[2] + (s.position?.[2] || 0));
          m.rotation.set(s.rotation?.[0] || 0, s.rotation?.[1] || 0, s.rotation?.[2] || 0);
          m.scale.setScalar((s.scale ?? 1) * Math.min(1, s.opacity ?? 1));
          m.visible = (s.opacity ?? 1) > 0.001;
        }
      }
      const flash = st.materialMix || 0;
      for (const m of n.mats || []) {
        const o = m.userData.baseOpacity * (useShards ? 1 : op);
        m.opacity = o;
        const transparent = m.userData.baseTransparent || o < 0.999;
        if (m.transparent !== transparent) {
          m.transparent = transparent;
          m.needsUpdate = true;
        }
        m.emissive.copy(m.userData.baseEmissive);
        m.emissiveIntensity = m.userData.baseEmissiveIntensity * (st.emissiveScale ?? 1);
        if (flash > 0) m.emissive.add(FLASH.copy(WARM).multiplyScalar(flash * 0.6));
      }
    });
    return Math.min(1.5, impulse);
  }

  // ------------------------------------------------------------ rendering

  /** Place the inspection camera so the whole logo fits, looking down -Z. */
  fitFreeCamera() {
    if (!this.parts.length) return;
    const box = new THREE.Box3();
    for (const p of this.parts) box.expandByPoint(new THREE.Vector3(...p.bbox.min).add(new THREE.Vector3(...p.center))).expandByPoint(new THREE.Vector3(...p.bbox.max).add(new THREE.Vector3(...p.center)));
    const size = box.getSize(new THREE.Vector3());
    const c = this.freeCamera;
    const tan = Math.tan((c.fov * D2R) / 2);
    const d = Math.max((size.x * 0.62) / (tan * c.aspect), (size.y * 0.7) / tan) + size.z;
    c.position.set(0, size.y * 0.08, d);
    c.lookAt(0, 0, 0);
    c.updateMatrixWorld(true);
    this.#emit('fit', { distance: d });
  }

  /**
   * Real-time preview render to the canvas (1 sample, MSAA, no motion blur).
   * @param {number} t seconds
   */
  renderAt(t) {
    const hidden = [];
    for (const id of this.sequence.scene.shy) {
      const item = this.items.get(id);
      if (item?.outer.visible) { item.outer.visible = false; hidden.push(item.outer); }
    }
    try { this.#renderPreview(t); } finally { for (const o of hidden) o.visible = true; }
  }

  #renderPreview(t) {
    const w = this.renderer.getDrawingBufferSize(new THREE.Vector2());
    this.pipeline.resize(w.x, w.y);
    const free = this.mode === 'sequence' && this.view === 'free';
    const ev = this.#evaluate(t, w.x / w.y, {}, this.viewCamera && (free || this.mode === 'inspect') ? this.viewCamera : free ? this.freeCamera : null);
    if (free) {
      this.freeCamera.aspect = w.x / w.y;
      this.freeCamera.updateProjectionMatrix();
    }
    if (this.showEnvBackground) {
      this.scene.background = this.scene.environment;
      this.scene.backgroundRotation.copy(this.scene.environmentRotation);
      this.scene.backgroundIntensity = this.scene.environmentIntensity;
    }
    this.#updateGrid();
    const camera = this.#previewCamera(free, ev);
    this.pipeline.renderScene(this.scene, camera);
    const groups = this.lookFull && this.emission.wantsGlow() ? this.emission.glowGroups : null;
    if (groups) for (let g = 0; g < groups.length; g++) this.emission.renderGlow(this.pipeline, camera, g);
    const vol = this.lookFull && !camera.isOrthographicCamera && this.volumetrics.wanted() && this.volumetrics.render(this.pipeline, camera, t, { quality: 'preview', haze: this.keyed['env:haze'], shadowRadius: this.lights.shadowRadius });
    this.scene.background = null;
    this.pipeline.resolve(this.pipeline.sceneTarget.texture, ev.post, { output: 'screen', seed: 0, vol: vol ? this.pipeline.volTarget.texture : null, glow: groups ? groups.map((g, i) => ({ texture: this.pipeline.glowSource(i).texture, radius: g.radius })) : null });
    this.#renderSelection(camera, w);
  }

  /** Camera the preview is drawn with: the orthographic view camera when one is set, else the free or shot camera. */
  #previewCamera(free, ev) {
    if (this.viewCamera && (free || this.mode === 'inspect')) return this.viewCamera;
    return free ? this.freeCamera : ev.camera;
  }

  #exportPipeline(w, h) {
    const k = `${w}x${h}`;
    for (const [key, p] of this.exportPipelines) if (key !== k) { p.dispose(); this.exportPipelines.delete(key); }
    if (!this.exportPipelines.has(k)) {
      const p = new PostPipeline(this.renderer);
      p.resize(w, h);
      this.exportPipelines.set(k, p);
    }
    return this.exportPipelines.get(k);
  }

  /**
   * Offline, deterministic, film-quality frame: K sub-samples with sub-pixel jitter, sub-frame time offsets
   * across the shutter, optional lens jitter for depth of field; accumulated in float and resolved with straight alpha.
   * Always renders the Sequence camera (mode must be 'sequence' for animation; inspect mode renders the free camera, 1 sample).
   * @param {number} t frame time in seconds
   * @param {{width?:number,height?:number,samples?:number,shutter?:number,fps?:number,frame?:number,bitDepth?:8|16}} [o] shutter in degrees (default 180); bitDepth 8 (default, dithered) or 16
   * @returns {{width:number,height:number,bitDepth:8|16,data:Uint8Array|Uint16Array}} straight-alpha RGBA, top row first
   */
  renderFrameRGBA(t, o = {}) {
    const seq = this.sequence;
    const w = o.width ?? seq.meta.width, h = o.height ?? seq.meta.height;
    const K = Math.max(1, Math.round(o.samples ?? 8));
    const shutter = o.shutter ?? 180;
    const fps = o.fps ?? seq.meta.fps;
    const pipe = this.#exportPipeline(w, h);
    const aspect = w / h;
    const bitDepth = o.bitDepth === 16 ? 16 : 8;
    const overlayVisible = this.overlay.visible;
    const guidesVisible = this.guides.visible;
    this.overlay.visible = false;
    this.guides.visible = false;
    let post;
    let useVol = false;
    let glowGroups = null;
    for (let k = 0; k < K; k++) {
      const tk = K === 1 ? t : t + (((k + 0.5) / K) - 0.5) * (shutter / 360) / fps;
      const jitter = K === 1 ? {} : {
        pixel: [halton(k + 1, 2) - 0.5, halton(k + 1, 3) - 0.5], size: [w, h],
        lens: (() => { const r = Math.sqrt(halton(k + 1, 5)), a = 2 * Math.PI * halton(k + 1, 7); return [r * Math.cos(a), r * Math.sin(a)]; })(),
      };
      const ev = this.#evaluate(tk, aspect, jitter);
      if (k === Math.floor(K / 2)) post = ev.post;
      pipe.renderScene(this.scene, ev.camera);
      if (k === 0) useVol = this.lookFull && this.volumetrics.wanted();
      if (useVol) this.volumetrics.render(pipe, ev.camera, tk, { sample: k, quality: 'final', haze: this.keyed['env:haze'], shadowRadius: this.lights.shadowRadius });
      if (k === 0) glowGroups = this.lookFull && this.emission.wantsGlow() ? this.emission.glowGroups : null;
      if (glowGroups) for (let g = 0; g < glowGroups.length; g++) this.emission.renderGlow(pipe, ev.camera, g);
      if (K > 1) {
        pipe.accumulate(1 / K, k === 0);
        if (useVol) pipe.accumulateVol(1 / K, k === 0);
        if (glowGroups) for (let g = 0; g < glowGroups.length; g++) pipe.accumulateGlow(1 / K, k === 0, g);
      }
    }
    const vol = useVol ? (K === 1 ? pipe.volTarget.texture : pipe.accumulatedVol) : null;
    const glow = glowGroups ? glowGroups.map((g, i) => ({ texture: K === 1 ? pipe.glowSource(i).texture : pipe.accumulatedGlow(i), radius: g.radius })) : null;
    pipe.resolve(K === 1 ? pipe.sceneTarget.texture : pipe.accumulated, post, { output: 'straight', bitDepth, seed: o.frame ?? Math.round(t * fps), vol, glow });
    const target = pipe.outputTarget(bitDepth);
    let data;
    if (bitDepth === 16) {
      const f = new Float32Array(w * h * 4);
      this.renderer.readRenderTargetPixels(target, 0, 0, w, h, f);
      data = new Uint16Array(f.length);
      for (let i = 0; i < f.length; i++) data[i] = Math.round(Math.min(1, Math.max(0, f[i])) * 65535);
    } else {
      data = new Uint8Array(w * h * 4);
      this.renderer.readRenderTargetPixels(target, 0, 0, w, h, data);
    }
    this.renderer.setRenderTarget(null);
    this.overlay.visible = overlayVisible;
    this.guides.visible = guidesVisible;
    return { width: w, height: h, bitDepth, data };
  }
}
