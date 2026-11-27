import * as THREE from 'three';
import { FullScreenQuad } from 'three/addons/postprocessing/Pass.js';

import { urlKey, isLocalImageUrl } from './util.js';

const D2R = Math.PI / 180;
/** A failed image load is retried no sooner than this (ms). */
const RETRY_MS = 3000;
/** Gaussian sigmas (degrees) of the pre-blurred backdrop levels; the blur slider (sigma 14 deg x blur^1.6) mixes between neighbouring levels. */
const BLUR_SIGMAS = [0.5, 1.2, 2.5, 4.5, 7.5, 14];

const DOME_VS = `
varying vec3 vDir;
void main(){
  vDir = position;
  mat4 v = viewMatrix; v[3] = vec4(0.0, 0.0, 0.0, 1.0);
  gl_Position = projectionMatrix * v * vec4(position * 50.0, 1.0);
}`;

const DOME_FS = `
varying vec3 vDir; uniform sampler2D tMap; uniform sampler2D tMap2; uniform float uMix; uniform float uSpan; uniform float uAspect; uniform float uRot; uniform float uBright;
const float PI = 3.14159265358979;
void main(){
  vec3 d = normalize(vDir);
  float lon = atan(d.x, -d.z) - uRot;
  lon = mod(lon + PI, 2.0 * PI) - PI;
  float lat = asin(clamp(d.y, -1.0, 1.0));
  vec2 uv = vec2(0.5 + lon / uSpan, 0.5 + lat * uAspect / uSpan);
  vec2 dx = dFdx(uv), dy = dFdy(uv);
  float jump = 2.0 * PI / uSpan;
  dx.x -= jump * round(dx.x / jump);
  dy.x -= jump * round(dy.x / jump);
  vec3 c = textureGrad(tMap, uv, dx, dy).rgb;
  if (uMix > 0.0) c = mix(c, textureGrad(tMap2, uv, dx, dy).rgb, uMix);
  gl_FragColor = vec4(c * uBright, 1.0);
}`;

const BLUR_VS = 'varying vec2 vUv; void main(){ vUv=uv; gl_Position=vec4(position.xy,0.0,1.0); }';
const BLUR_FS = `
varying vec2 vUv; uniform sampler2D tSrc; uniform vec2 uDir; uniform float uSigma; uniform float uStep; uniform float uLod;
void main(){
  vec3 sum = vec3(0.0); float wsum = 0.0;
  for (int i = -160; i <= 160; i++) {
    float o = float(i) * uStep;
    if (abs(o) > 3.0 * uSigma) continue;
    float w = exp(-0.5 * o * o / (uSigma * uSigma));
    sum += textureLod(tSrc, vUv + uDir * o, uLod).rgb * w;
    wsum += w;
  }
  gl_FragColor = vec4(sum / wsum, 1.0);
}`;

/**
 * The backdrop: an uploaded image wrapped on a sphere around the camera (translation-free, like a backplate dome),
 * or the current environment shown blurred. It lives only in the visible scene; it is never part of any lighting
 * or reflection source (`scene.environment` is untouched).
 */
export class BackgroundDome {
  /**
   * @param {THREE.Scene} scene
   * @param {THREE.WebGLRenderer} renderer
   */
  constructor(scene, renderer) {
    this.scene = scene;
    this.renderer = renderer;
    this.material = new THREE.ShaderMaterial({
      vertexShader: DOME_VS, fragmentShader: DOME_FS, side: THREE.BackSide, depthTest: false, depthWrite: false, toneMapped: false,
      uniforms: { tMap: { value: null }, tMap2: { value: null }, uMix: { value: 0 }, uSpan: { value: Math.PI * 2 }, uAspect: { value: 2 }, uRot: { value: 0 }, uBright: { value: 1 } },
    });
    this.mesh = new THREE.Mesh(new THREE.SphereGeometry(1, 48, 24), this.material);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = -1000;
    this.mesh.visible = false;
    scene.add(this.mesh);
    this.quad = new FullScreenQuad(new THREE.ShaderMaterial({
      vertexShader: BLUR_VS, fragmentShader: BLUR_FS, depthTest: false, depthWrite: false,
      uniforms: { tSrc: { value: null }, uDir: { value: new THREE.Vector2() }, uSigma: { value: 0 }, uStep: { value: 0 }, uLod: { value: 0 } },
    }));
    /** Decoded textures by short URL key (never the multi-MB data URL itself). */
    this.images = new Map();
    /** Failed loads by key: time of the failure (Infinity = refused URL, never retried). */
    this.failed = new Map();
    this.loading = new Map();
    this.pyramid = null;
  }

  /** Decoded texture for a URL, null when it failed, undefined while it loads (the load starts on first request). Only data: images and blob: URLs are ever loaded. */
  #get(url) {
    const key = urlKey(url);
    if (this.images.has(key)) return this.images.get(key);
    const failedAt = this.failed.get(key);
    if (failedAt !== undefined && (failedAt === Infinity || performance.now() - failedAt < RETRY_MS)) return null;
    if (!isLocalImageUrl(url)) { this.failed.set(key, Infinity); return null; }
    if (!this.loading.has(key)) {
      this.loading.set(key, new Promise((resolve) => {
        new THREE.TextureLoader().load(url, (tex) => {
          tex.colorSpace = THREE.SRGBColorSpace;
          tex.generateMipmaps = true;
          tex.minFilter = THREE.LinearMipmapLinearFilter;
          tex.magFilter = THREE.LinearFilter;
          tex.anisotropy = 8;
          this.failed.delete(key);
          this.images.set(key, tex);
          for (const [old, t] of this.images) if (this.images.size > 2 && old !== key) { t.dispose(); this.images.delete(old); }
          resolve();
        }, undefined, () => { this.failed.set(key, performance.now()); resolve(); });
      }).finally(() => this.loading.delete(key)));
    }
    return undefined;
  }

  /** Release GPU resources. */
  dispose() {
    for (const t of this.images.values()) t.dispose();
    this.images.clear();
    this.#dropPyramid();
    this.mesh.geometry.dispose();
    this.material.dispose();
    this.quad.material.dispose();
    this.quad.dispose();
    this.scene.remove(this.mesh);
  }

  #dropPyramid() {
    this.pyramid?.levels.forEach((l) => l.target?.dispose());
    this.pyramid = null;
  }

  /**
   * The image blurred at the fixed `BLUR_SIGMAS` (degrees), computed once per (image, span): level 0 is the image itself. A keyed or
   * dragged blur only picks and mixes two of these levels per frame, so changing it allocates nothing and re-renders nothing,
   * and the result is a pure function of the blur value. Each level is a two-pass gaussian into a half-float target sized for its sigma.
   */
  #levels(tex, span) {
    const key = `${tex.uuid}:${span}`;
    if (this.pyramid?.key === key) return this.pyramid.levels;
    this.#dropPyramid();
    const aspect = tex.image.width / tex.image.height;
    const r = this.renderer;
    const prev = r.getRenderTarget();
    const u = this.quad.material.uniforms;
    // Taps sit at most one target texel apart (a sparse comb of taps shows as streaks) and the source is read from the
    // mip that matches the target texel, so thin bright lines blur into a smooth falloff at every blur amount.
    const pass = (src, dst, dir, sigma, texels, lod) => {
      u.tSrc.value = src;
      u.uDir.value.copy(dir);
      u.uSigma.value = sigma;
      u.uStep.value = Math.max(1 / texels, (3 * sigma) / 158);
      u.uLod.value = lod;
      r.setRenderTarget(dst);
      this.quad.render(r);
    };
    const levels = [{ sigma: 0, target: null, texture: tex }];
    for (const sigmaDeg of BLUR_SIGMAS) {
      const sigmaUv = (sigmaDeg * D2R) / (span * D2R);
      const w = Math.round(THREE.MathUtils.clamp(4 / sigmaUv, 64, Math.min(2048, tex.image.width)));
      const h = Math.max(8, Math.round(w / aspect));
      const opts = { format: THREE.RGBAFormat, type: THREE.HalfFloatType, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter, depthBuffer: false, wrapS: span >= 359 ? THREE.RepeatWrapping : THREE.ClampToEdgeWrapping, wrapT: THREE.ClampToEdgeWrapping };
      const a = new THREE.WebGLRenderTarget(w, h, opts);
      const b = new THREE.WebGLRenderTarget(w, h, opts);
      pass(tex, a, new THREE.Vector2(1, 0), sigmaUv, w, Math.max(0, Math.log2(tex.image.width / w)));
      pass(a.texture, b, new THREE.Vector2(0, 1), sigmaUv * aspect, h, 0);
      a.dispose();
      levels.push({ sigma: sigmaDeg, target: b, texture: b.texture });
    }
    r.setRenderTarget(prev);
    this.pyramid = { key, levels };
    return levels;
  }

  /** Point the dome at the two pyramid levels around a blur strength (0..1) and set their mix. */
  #applyBlur(tex, blur, span) {
    const levels = this.#levels(tex, span);
    const sigma = 14 * Math.pow(blur, 1.6);
    let i = 0;
    while (i < levels.length - 2 && sigma > levels[i + 1].sigma) i++;
    const lo = levels[i], hi = levels[i + 1];
    const u = this.material.uniforms;
    u.tMap.value = lo.texture;
    u.tMap2.value = hi.texture;
    u.uMix.value = THREE.MathUtils.clamp((sigma - lo.sigma) / (hi.sigma - lo.sigma), 0, 1);
  }

  /**
   * Update the backdrop for the current frame (synchronous; an uploaded image that is still decoding shows nothing yet).
   * @param {import('./schema.js').Background|null} bg null = no backdrop (inspect mode)
   * @param {{texture:THREE.Texture|null, rotation:number}} env current environment texture and its rotation in degrees
   */
  update(bg, env) {
    const scene = this.scene;
    if (bg?.enabled && bg.source === 'environment' && env.texture) {
      scene.background = env.texture;
      scene.backgroundBlurriness = bg.blur;
      scene.backgroundIntensity = bg.brightness;
      scene.backgroundRotation.set(0, (env.rotation + bg.rotation) * D2R, 0);
      this.mesh.visible = false;
      return;
    }
    this.#clearEnvBackground();
    const tex = bg?.enabled && bg.source === 'image' && bg.imageUrl ? this.#get(bg.imageUrl) : null;
    if (!tex) {
      this.mesh.visible = false;
      return;
    }
    const u = this.material.uniforms;
    const span = THREE.MathUtils.clamp(bg.span, 20, 360) * D2R;
    const wrap = span >= Math.PI * 2 - 0.01 ? THREE.RepeatWrapping : THREE.ClampToEdgeWrapping;
    if (tex.wrapS !== wrap) { tex.wrapS = wrap; tex.needsUpdate = true; }
    u.uSpan.value = span;
    u.uAspect.value = tex.image.width / tex.image.height;
    u.uRot.value = bg.rotation * D2R;
    u.uBright.value = bg.brightness;
    if (bg.blur > 0.004) this.#applyBlur(tex, bg.blur, span / D2R);
    else {
      u.tMap.value = tex;
      u.tMap2.value = tex;
      u.uMix.value = 0;
    }
    this.mesh.visible = true;
  }

  #clearEnvBackground() {
    if (this.scene.background?.isTexture) {
      this.scene.background = null;
      this.scene.backgroundBlurriness = 0;
      this.scene.backgroundIntensity = 1;
    }
  }

  /** Remove the backdrop (inspect mode). */
  hide() {
    this.mesh.visible = false;
    this.#clearEnvBackground();
  }

  /** Start decoding the uploaded image (if any) and resolve once it is ready to draw. */
  load(bg) {
    if (bg?.enabled && bg.source === 'image' && bg.imageUrl) this.#get(bg.imageUrl);
    return Promise.all([...this.loading.values()]);
  }
}
