import * as THREE from 'three';
import { FullScreenQuad } from 'three/addons/postprocessing/Pass.js';
import { hashString, mulberry32, urlKey, isLocalImageUrl } from './util.js';

const SIZE = 512;
/** Textures kept per kind before the least recently used one is disposed. */
const MAX_PATTERNS = 12;
const MAX_IMAGES = 4;
/** A failed gobo image is retried no sooner than this (ms). */
const RETRY_MS = 3000;

const MAP_SIZE = 1024;

/** Code-generated gobo patterns. `tiles` = repeats across the cone at scale 1; `tile` = repeats seamlessly, otherwise the outside is dark. */
export const GOBO_PATTERNS = {
  blinds: { label: 'Window blinds', tiles: 1.5, tile: true },
  panes: { label: 'Window panes', tiles: 1, tile: true },
  foliage: { label: 'Foliage dapple', tiles: 1.5, tile: true },
  breakup: { label: 'Breakup', tiles: 1.5, tile: true },
  radial: { label: 'Radial streaks', tiles: 1, tile: false },
  grid: { label: 'Grid', tiles: 2, tile: true },
};
export const GOBO_PATTERN_IDS = [...Object.keys(GOBO_PATTERNS), 'image'];

const gray = (v) => { const c = Math.round(Math.min(1, Math.max(0, v)) * 255); return `rgb(${c},${c},${c})`; };

/** Draw a soft disc / ellipse that wraps around the tile edges so the pattern tiles seamlessly. */
function wrapBlob(ctx, x, y, rx, ry, rot, value, hardness) {
  for (const dx of [-SIZE, 0, SIZE]) {
    for (const dy of [-SIZE, 0, SIZE]) {
      const px = x + dx, py = y + dy;
      if (px + rx < 0 || px - rx > SIZE || py + ry < 0 || py - ry > SIZE) continue;
      ctx.save();
      ctx.translate(px, py);
      ctx.rotate(rot);
      ctx.scale(rx, ry);
      const g = ctx.createRadialGradient(0, 0, 0, 0, 0, 1);
      g.addColorStop(0, gray(value));
      g.addColorStop(hardness, gray(value));
      g.addColorStop(1, gray(value).replace('rgb', 'rgba').replace(')', ',0)'));
      ctx.fillStyle = g;
      ctx.beginPath();
      ctx.arc(0, 0, 1, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }
  }
}

const DRAW = {
  blinds(ctx) {
    ctx.fillStyle = '#000';
    ctx.fillRect(0, 0, SIZE, SIZE);
    const n = 8, p = SIZE / n;
    for (let i = 0; i < n; i++) {
      const g = ctx.createLinearGradient(0, i * p, 0, (i + 1) * p);
      g.addColorStop(0, '#000');
      g.addColorStop(0.12, '#fff');
      g.addColorStop(0.58, '#fff');
      g.addColorStop(0.72, '#000');
      g.addColorStop(1, '#000');
      ctx.fillStyle = g;
      ctx.fillRect(0, i * p, SIZE, p);
    }
  },
  panes(ctx) {
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, SIZE, SIZE);
    ctx.fillStyle = '#000';
    const bar = 18;
    for (const c of [0, SIZE / 2]) {
      ctx.fillRect(c - bar / 2, 0, bar, SIZE);
      ctx.fillRect(c + SIZE - bar / 2, 0, bar, SIZE);
      ctx.fillRect(0, c - bar / 2, SIZE, bar);
      ctx.fillRect(0, c + SIZE - bar / 2, SIZE, bar);
    }
  },
  grid(ctx) {
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, SIZE, SIZE);
    ctx.fillStyle = '#000';
    const n = 4, p = SIZE / n, line = 14;
    for (let i = 0; i < n; i++) {
      ctx.fillRect(i * p - line / 2, 0, line, SIZE);
      ctx.fillRect(i * p - line / 2 + SIZE, 0, line, SIZE);
      ctx.fillRect(0, i * p - line / 2, SIZE, line);
      ctx.fillRect(0, i * p - line / 2 + SIZE, SIZE, line);
    }
  },
  foliage(ctx, rng) {
    ctx.fillStyle = gray(0.1);
    ctx.fillRect(0, 0, SIZE, SIZE);
    for (let i = 0; i < 140; i++) {
      const r = 10 + rng() * 34;
      wrapBlob(ctx, rng() * SIZE, rng() * SIZE, r, r * (0.45 + rng() * 0.4), rng() * Math.PI, 0.55 + rng() * 0.45, 0.35 + rng() * 0.3);
    }
    for (let i = 0; i < 90; i++) {
      const r = 6 + rng() * 22;
      wrapBlob(ctx, rng() * SIZE, rng() * SIZE, r, r * (0.5 + rng() * 0.4), rng() * Math.PI, 0.02, 0.4);
    }
  },
  breakup(ctx, rng) {
    ctx.fillStyle = gray(0.5);
    ctx.fillRect(0, 0, SIZE, SIZE);
    for (const [count, lo, hi] of [[22, 60, 130], [60, 26, 60], [150, 8, 26]]) {
      for (let i = 0; i < count; i++) {
        const r = lo + rng() * (hi - lo);
        wrapBlob(ctx, rng() * SIZE, rng() * SIZE, r, r * (0.6 + rng() * 0.4), rng() * Math.PI, rng() < 0.5 ? 0.04 : 1, 0.1);
      }
    }
  },
  radial(ctx, rng) {
    ctx.fillStyle = '#000';
    ctx.fillRect(0, 0, SIZE, SIZE);
    const c = SIZE / 2;
    const rays = 46;
    for (let i = 0; i < rays; i++) {
      const a = (i / rays) * Math.PI * 2 + (rng() - 0.5) * 0.08;
      const w = 0.015 + rng() * 0.05;
      const len = c * (0.55 + rng() * 0.6);
      const g = ctx.createRadialGradient(c, c, 4, c, c, len);
      g.addColorStop(0, gray(0.2 + rng() * 0.3));
      g.addColorStop(0.45, gray(0.55 + rng() * 0.45));
      g.addColorStop(1, 'rgba(0,0,0,0)');
      ctx.fillStyle = g;
      ctx.beginPath();
      ctx.moveTo(c, c);
      ctx.arc(c, c, len, a - w, a + w);
      ctx.closePath();
      ctx.fill();
    }
  },
};

/**
 * Draw one pattern into a SIZE x SIZE canvas. Deterministic for (pattern, seed).
 * @param {keyof typeof GOBO_PATTERNS} pattern
 * @param {number} seed
 * @returns {HTMLCanvasElement}
 */
export function drawGoboPattern(pattern, seed) {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = SIZE;
  const ctx = canvas.getContext('2d');
  (DRAW[pattern] || DRAW.blinds)(ctx, mulberry32(hashString(`gobo:${pattern}:${seed}`)));
  return canvas;
}

const VS = 'varying vec2 vUv; void main(){ vUv=uv; gl_Position=vec4(position.xy,0.0,1.0); }';
const FS = `
varying vec2 vUv; uniform sampler2D tPattern; uniform float uTiles; uniform float uScale; uniform float uRot; uniform float uTile; uniform float uLod;
void main(){
  vec2 p = (vUv - 0.5) / max(uScale, 0.01);
  float c = cos(uRot), s = sin(uRot);
  p = vec2(c * p.x - s * p.y, s * p.x + c * p.y);
  vec2 uv = p * uTiles + 0.5;
  vec3 col;
  if (uTile > 0.5) {
    col = textureLod(tPattern, fract(uv), uLod).rgb;
  } else {
    float inside = step(0.0, uv.x) * step(uv.x, 1.0) * step(0.0, uv.y) * step(uv.y, 1.0);
    col = textureLod(tPattern, clamp(uv, 0.0, 1.0), uLod).rgb * inside;
  }
  gl_FragColor = vec4(col, 1.0);
}`;

/**
 * Per-light gobo textures: the pattern is transformed (scale, rotation, softness) on the GPU into a square map that
 * lines up with a SpotLight's projection. The same map feeds `SpotLight.map` and the volumetric beam.
 */
export class GoboBank {
  /** @param {THREE.WebGLRenderer} renderer */
  constructor(renderer) {
    this.renderer = renderer;
    this.quad = new FullScreenQuad(new THREE.ShaderMaterial({
      vertexShader: VS, fragmentShader: FS, depthTest: false, depthWrite: false,
      uniforms: { tPattern: { value: null }, uTiles: { value: 1 }, uScale: { value: 1 }, uRot: { value: 0 }, uTile: { value: 1 }, uLod: { value: 0 } },
    }));
    /** Maps are in least-recently-used order; images are keyed by a short URL key, never by the data URL itself. */
    this.patterns = new Map();
    this.images = new Map();
    this.failed = new Map();
    this.targets = new Map();
    this.pending = new Set();
  }

  /** Move a cache entry to the most recent position and evict beyond `max`. */
  #touch(map, key, max) {
    const v = map.get(key);
    map.delete(key);
    map.set(key, v);
    while (map.size > max) {
      const [old, t] = map.entries().next().value;
      t?.dispose();
      map.delete(old);
    }
    return v;
  }

  #pattern(name, seed) {
    const key = `${name}:${seed}`;
    if (!this.patterns.has(key)) {
      const tex = new THREE.CanvasTexture(drawGoboPattern(name, seed));
      tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
      tex.generateMipmaps = true;
      tex.minFilter = THREE.LinearMipmapLinearFilter;
      this.patterns.set(key, tex);
    }
    return this.#touch(this.patterns, key, MAX_PATTERNS);
  }

  /** Decoded image texture, null while it loads or when it failed. Only data: images and blob: URLs are loaded. */
  #image(url) {
    const key = urlKey(url);
    if (this.images.has(key)) return this.#touch(this.images, key, MAX_IMAGES);
    const failedAt = this.failed.get(key);
    if (failedAt !== undefined && (failedAt === Infinity || performance.now() - failedAt < RETRY_MS)) return null;
    if (!isLocalImageUrl(url)) { this.failed.set(key, Infinity); return null; }
    if (![...this.pending].some((p) => p.key === key)) {
      const p = new Promise((resolve) => {
        new THREE.TextureLoader().load(url, (tex) => {
          tex.colorSpace = THREE.SRGBColorSpace;
          tex.generateMipmaps = true;
          tex.minFilter = THREE.LinearMipmapLinearFilter;
          this.failed.delete(key);
          this.images.set(key, tex);
          this.#touch(this.images, key, MAX_IMAGES);
          resolve();
        }, undefined, () => { this.failed.set(key, performance.now()); resolve(); });
      }).finally(() => this.pending.delete(p));
      p.key = key;
      this.pending.add(p);
    }
    return null;
  }

  /** Start decoding an uploaded gobo image so the first rendered frame already has it. */
  preload(def) {
    if (def?.enabled && def.pattern === 'image' && def.imageUrl) this.#image(def.imageUrl);
  }

  /** Resolves when every uploaded gobo image requested so far has decoded. */
  ready() {
    return Promise.all([...this.pending]);
  }

  /**
   * Render the transformed map for a light and return its texture (null while an uploaded image is still decoding).
   * @param {string} key light id
   * @param {import('./schema.js').GoboDef} def
   * @param {number} rotation degrees at the current time
   * @returns {THREE.Texture|null}
   */
  map(key, def, rotation) {
    const isImage = def.pattern === 'image';
    const src = isImage ? (def.imageUrl ? this.#image(def.imageUrl) : null) : this.#pattern(def.pattern, def.seed);
    if (!src) return null;
    const info = GOBO_PATTERNS[def.pattern] || { tiles: 1, tile: false };
    let rt = this.targets.get(key);
    if (!rt) {
      rt = new THREE.WebGLRenderTarget(MAP_SIZE, MAP_SIZE, { format: THREE.RGBAFormat, type: THREE.HalfFloatType, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter, depthBuffer: false });
      this.targets.set(key, rt);
    }
    const u = this.quad.material.uniforms;
    u.tPattern.value = src;
    u.uTiles.value = info.tiles;
    u.uTile.value = info.tile ? 1 : 0;
    u.uScale.value = def.scale;
    u.uRot.value = (rotation * Math.PI) / 180;
    u.uLod.value = def.softness * 5.5;
    const r = this.renderer;
    const prev = r.getRenderTarget();
    r.setRenderTarget(rt);
    this.quad.render(r);
    r.setRenderTarget(prev);
    return rt.texture;
  }

  /** Release GPU resources. */
  dispose() {
    for (const m of [this.patterns, this.images]) { for (const t of m.values()) t.dispose(); m.clear(); }
    for (const rt of this.targets.values()) rt.dispose();
    this.targets.clear();
    this.quad.material.dispose();
    this.quad.dispose();
  }

  /** Free the maps of lights that no longer exist. */
  prune(keys) {
    for (const [k, rt] of this.targets) if (!keys.has(k)) { rt.dispose(); this.targets.delete(k); }
  }
}
