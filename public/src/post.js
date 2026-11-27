import * as THREE from 'three';
import { FullScreenQuad } from 'three/addons/postprocessing/Pass.js';

/*
 * Alpha-correct HDR post chain. Every stage works on PREMULTIPLIED linear RGBA in half/float
 * targets. The final pass tone-maps the scene colour (straight) and the bloom (as additive, premultiplied light)
 * separately, adds the glow on top of the scene and widens alpha to cover it, so a halo over transparency composites
 * as light with either a straight or a premultiplied interpretation. It writes premultiplied (screen) or straight (export).
 */

const VS = `varying vec2 vUv; void main(){ vUv=uv; gl_Position=vec4(position.xy,0.0,1.0); }`;

const mk = (fragmentShader, uniforms) =>
  new THREE.ShaderMaterial({ vertexShader: VS, fragmentShader, uniforms, depthTest: false, depthWrite: false, toneMapped: false });

const THRESH_FS = `
varying vec2 vUv; uniform sampler2D tSrc; uniform vec2 uTexel; uniform float uThreshold; uniform float uKnee;
float luma(vec3 c){ return dot(c, vec3(0.2126,0.7152,0.0722)); }
void main(){
  vec4 s = (texture2D(tSrc, vUv+uTexel*vec2(-0.5,-0.5)) + texture2D(tSrc, vUv+uTexel*vec2(0.5,-0.5)) + texture2D(tSrc, vUv+uTexel*vec2(-0.5,0.5)) + texture2D(tSrc, vUv+uTexel*vec2(0.5,0.5))) * 0.25;
  s = min(s, vec4(40.0));
  float l = luma(s.rgb);
  float k = max(uKnee * uThreshold, 1e-4);
  float soft = clamp(l - uThreshold + k, 0.0, 2.0*k); soft = soft*soft/(4.0*k);
  float m = max(soft, l - uThreshold) / max(l, 1e-4);
  gl_FragColor = s * m;
}`;

const DOWN_FS = `
varying vec2 vUv; uniform sampler2D tSrc; uniform vec2 uTexel;
void main(){
  vec2 t=uTexel;
  vec4 a=texture2D(tSrc,vUv+t*vec2(-2,2)), b=texture2D(tSrc,vUv+t*vec2(0,2)), c=texture2D(tSrc,vUv+t*vec2(2,2));
  vec4 d=texture2D(tSrc,vUv+t*vec2(-2,0)), e=texture2D(tSrc,vUv), f=texture2D(tSrc,vUv+t*vec2(2,0));
  vec4 g=texture2D(tSrc,vUv+t*vec2(-2,-2)), h=texture2D(tSrc,vUv+t*vec2(0,-2)), i=texture2D(tSrc,vUv+t*vec2(2,-2));
  vec4 j=texture2D(tSrc,vUv+t*vec2(-1,1)), k=texture2D(tSrc,vUv+t*vec2(1,1)), l=texture2D(tSrc,vUv+t*vec2(-1,-1)), m=texture2D(tSrc,vUv+t*vec2(1,-1));
  gl_FragColor = e*0.125 + (a+c+g+i)*0.03125 + (b+d+f+h)*0.0625 + (j+k+l+m)*0.125;
}`;

const UP_FS = `
varying vec2 vUv; uniform sampler2D tCur; uniform sampler2D tPrev; uniform vec2 uTexel; uniform float uWeight; uniform float uHasPrev;
void main(){
  vec4 r = texture2D(tCur, vUv) * uWeight;
  if(uHasPrev > 0.5){
    vec2 t=uTexel;
    vec4 u = texture2D(tPrev,vUv+t*vec2(-1,1)) + texture2D(tPrev,vUv+t*vec2(1,1)) + texture2D(tPrev,vUv+t*vec2(-1,-1)) + texture2D(tPrev,vUv+t*vec2(1,-1));
    u += 2.0*(texture2D(tPrev,vUv+t*vec2(0,1)) + texture2D(tPrev,vUv+t*vec2(0,-1)) + texture2D(tPrev,vUv+t*vec2(1,0)) + texture2D(tPrev,vUv+t*vec2(-1,0)));
    u += 4.0*texture2D(tPrev,vUv);
    r += u/16.0;
  }
  gl_FragColor = r;
}`;

const ACCUM_FS = `
varying vec2 vUv; uniform sampler2D tAcc; uniform sampler2D tSample; uniform float uWeight; uniform float uHasAcc; uniform float uClamp;
void main(){
  vec4 s = min(texture2D(tSample, vUv), vec4(uClamp));
  vec4 a = uHasAcc > 0.5 ? texture2D(tAcc, vUv) : vec4(0.0);
  gl_FragColor = a + s * uWeight;
}`;

const COMPOSITE_FS = `
varying vec2 vUv;
uniform sampler2D tScene; uniform sampler2D tBloom; uniform sampler2D tVol; uniform sampler2D tGlow;
uniform float uBloom; uniform float uHasBloom; uniform float uHasVol; uniform float uHasGlow; uniform int uTone; uniform float uCA; uniform float uGrain;
uniform float uSeed; uniform float uStraight; uniform float uFlipY; uniform float uDither;
#include <tonemapping_pars_fragment>
float hash(vec2 p){ vec3 p3=fract(vec3(p.xyx)*0.1031); p3+=dot(p3,p3.yzx+33.33); return fract((p3.x+p3.y)*p3.z); }
vec3 tonemap(vec3 c){
  if(uTone==1) return clamp(ACESFilmicToneMapping(c), 0.0, 1.0);
  if(uTone==2) return clamp(AgXToneMapping(c), 0.0, 1.0);
  if(uTone==3) return clamp(NeutralToneMapping(c), 0.0, 1.0);
  return clamp(c * toneMappingExposure, 0.0, 1.0);
}
vec3 toSRGB(vec3 c){ return mix(c*12.92, 1.055*pow(max(c,0.0), vec3(1.0/2.4))-0.055, step(vec3(0.0031308), c)); }
void main(){
  vec2 uv = vec2(vUv.x, uFlipY > 0.5 ? 1.0 - vUv.y : vUv.y);
  vec4 s = texture2D(tScene, uv);
  if(uCA > 0.0){
    vec2 off = (uv-0.5) * uCA * 0.012;
    vec4 sr = texture2D(tScene, uv - off), sb = texture2D(tScene, uv + off);
    s = vec4(sr.r, s.g, sb.b, max(s.a, max(sr.a, sb.a)));
  }
  vec4 b = uHasBloom > 0.5 ? texture2D(tBloom, uv) * uBloom : vec4(0.0);
  vec3 sceneStraight = s.a > 1e-5 ? s.rgb / s.a : vec3(0.0);
  vec3 sceneTM = tonemap(sceneStraight);
  vec3 glowTM = uHasBloom > 0.5 ? max(tonemap(min(b.rgb, vec3(64.0))) - tonemap(vec3(0.0)), 0.0) : vec3(0.0);
  if(uHasVol > 0.5){
    vec3 v = texture2D(tVol, uv).rgb;
    glowTM += max(tonemap(min(v, vec3(64.0))) - tonemap(vec3(0.0)), 0.0);
  }
  if(uHasGlow > 0.5){
    vec3 g = texture2D(tGlow, uv).rgb;
    glowTM += max(tonemap(min(g, vec3(64.0))) - tonemap(vec3(0.0)), 0.0);
  }
  float a = max(s.a, max(glowTM.r, max(glowTM.g, glowTM.b)));
  vec3 straight = a > 1e-5 ? clamp((sceneTM * s.a + glowTM) / a, 0.0, 1.0) : vec3(0.0);
  vec3 m = toSRGB(straight);
  if(uDither > 0.5){
    float n = hash(gl_FragCoord.xy + uSeed * 17.0), n2 = hash(gl_FragCoord.yx * 1.37 + uSeed * 31.0);
    m += (n + n2 - 1.0) / 255.0;
    a += (a > 0.002 && a < 0.998) ? (hash(gl_FragCoord.xy * 0.73 + uSeed * 7.0) + hash(gl_FragCoord.yx * 1.91 + uSeed * 13.0) - 1.0) / 255.0 : 0.0;
  }
  m += (hash(gl_FragCoord.xy + uSeed * 17.0) - 0.5) * uGrain * 0.12 * (0.25 + dot(m, vec3(0.333)));
  m = clamp(m, 0.0, 1.0);
  a = clamp(a, 0.0, 1.0);
  gl_FragColor = vec4(uStraight > 0.5 ? m : m * a, a);
}`;

const TONE_ID = { none: 0, aces: 1, agx: 2, neutral: 3 };

/**
 * Renders a scene to an HDR target and resolves it through bloom / tone mapping / output encode.
 * One instance per output size.
 */
export class PostPipeline {
  /** @param {THREE.WebGLRenderer} renderer */
  constructor(renderer) {
    this.renderer = renderer;
    this.quad = new FullScreenQuad(null);
    this.width = 0;
    this.height = 0;
    this.thresh = mk(THRESH_FS, { tSrc: { value: null }, uTexel: { value: new THREE.Vector2() }, uThreshold: { value: 1 }, uKnee: { value: 0.5 } });
    this.down = mk(DOWN_FS, { tSrc: { value: null }, uTexel: { value: new THREE.Vector2() } });
    this.up = mk(UP_FS, { tCur: { value: null }, tPrev: { value: null }, uTexel: { value: new THREE.Vector2() }, uWeight: { value: 1 }, uHasPrev: { value: 0 } });
    this.accum = mk(ACCUM_FS, { tAcc: { value: null }, tSample: { value: null }, uWeight: { value: 1 }, uHasAcc: { value: 0 }, uClamp: { value: 64 } });
    this.composite = mk(COMPOSITE_FS, {
      tScene: { value: null }, tBloom: { value: null }, tVol: { value: null }, tGlow: { value: null }, uBloom: { value: 0 }, uHasBloom: { value: 0 }, uHasVol: { value: 0 }, uHasGlow: { value: 0 }, uTone: { value: 1 },
      uCA: { value: 0 }, uGrain: { value: 0 }, uSeed: { value: 0 }, uDither: { value: 1 }, uStraight: { value: 0 }, uFlipY: { value: 0 },
      toneMappingExposure: { value: 1 },
    });
  }

  /** (Re)allocate render targets for an output size in pixels. */
  resize(w, h) {
    if (w === this.width && h === this.height) return;
    this.dispose(true);
    this.width = w;
    this.height = h;
    const opts = { format: THREE.RGBAFormat, colorSpace: THREE.LinearSRGBColorSpace, depthBuffer: false, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter };
    this.sceneTarget = new THREE.WebGLRenderTarget(w, h, { ...opts, type: THREE.HalfFloatType, depthBuffer: true, samples: 4 });
    this.accTargets = null;
    this.volTarget = null;
    this.volAcc = null;
    this.glowTargets = [];
    this.glowAccs = [];
    this.glowSum = null;
    this.glowMips = null;
    this.mips = this.#makeMips();
    this.outTargets = {};
  }

  /** The mip pyramid of a bloom chain (one per chain: scene bloom, material glow). */
  #makeMips() {
    const opts = { format: THREE.RGBAFormat, colorSpace: THREE.LinearSRGBColorSpace, depthBuffer: false, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter };
    const levels = THREE.MathUtils.clamp(Math.ceil(Math.log2(this.height) - 4), 3, 8);
    let mw = Math.max(2, this.width >> 1), mh = Math.max(2, this.height >> 1);
    const mips = [];
    for (let i = 0; i < levels; i++) {
      mips.push({
        down: new THREE.WebGLRenderTarget(mw, mh, { ...opts, type: THREE.HalfFloatType }),
        up: new THREE.WebGLRenderTarget(mw, mh, { ...opts, type: THREE.HalfFloatType }),
      });
      mw = Math.max(2, mw >> 1);
      mh = Math.max(2, mh >> 1);
    }
    return mips;
  }

  /** Straight-alpha output target for a bit depth: 8-bit unsigned bytes or 32-bit float (read back and quantised to 16 bits). */
  outputTarget(bitDepth) {
    const key = bitDepth === 16 ? 16 : 8;
    this.outTargets[key] ||= new THREE.WebGLRenderTarget(this.width, this.height, {
      format: THREE.RGBAFormat, colorSpace: THREE.LinearSRGBColorSpace, depthBuffer: false, minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter,
      type: key === 16 ? THREE.FloatType : THREE.UnsignedByteType,
    });
    return this.outTargets[key];
  }

  /** Additive-light target for volumetric beams and dust (premultiplied light, alpha unused); allocated on first use. */
  get volumeTarget() {
    this.volTarget ||= new THREE.WebGLRenderTarget(this.width, this.height, {
      format: THREE.RGBAFormat, type: THREE.HalfFloatType, colorSpace: THREE.LinearSRGBColorSpace, depthBuffer: false, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter,
    });
    return this.volTarget;
  }

  /**
   * Add the current volume target into its float accumulation buffer (same weighting as `accumulate`).
   * @param {number} weight
   * @param {boolean} first true for the first sample
   */
  accumulateVol(weight, first) {
    if (!this.volAcc) {
      const o = { format: THREE.RGBAFormat, type: THREE.FloatType, colorSpace: THREE.LinearSRGBColorSpace, depthBuffer: false, minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter };
      this.volAcc = { targets: [new THREE.WebGLRenderTarget(this.width, this.height, o), new THREE.WebGLRenderTarget(this.width, this.height, o)], index: 0 };
    }
    const acc = this.volAcc;
    if (first) acc.index = 0;
    const u = this.accum.uniforms;
    u.tAcc.value = acc.targets[acc.index].texture;
    u.tSample.value = this.volumeTarget.texture;
    u.uWeight.value = weight;
    u.uHasAcc.value = first ? 0 : 1;
    this.#pass(this.accum, acc.targets[1 - acc.index]);
    acc.index = 1 - acc.index;
  }

  /** Accumulated volumetric light (valid after `accumulateVol`). */
  get accumulatedVol() {
    return this.volAcc.targets[this.volAcc.index].texture;
  }

  /**
   * HDR target of one glow group's source (emissive colour x glow amount of the group's surfaces, black occluders elsewhere); allocated on first use.
   * @param {number} [group]
   */
  glowSource(group = 0) {
    return (this.glowTargets[group] ||= new THREE.WebGLRenderTarget(this.width, this.height, {
      format: THREE.RGBAFormat, type: THREE.HalfFloatType, colorSpace: THREE.LinearSRGBColorSpace, depthBuffer: true, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter, samples: 4,
    }));
  }

  /** Float ping-pong pair used to accumulate samples (or to sum blurred glow groups). */
  #floatPair() {
    const o = { format: THREE.RGBAFormat, type: THREE.FloatType, colorSpace: THREE.LinearSRGBColorSpace, depthBuffer: false, minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter };
    return { targets: [new THREE.WebGLRenderTarget(this.width, this.height, o), new THREE.WebGLRenderTarget(this.width, this.height, o)], index: 0 };
  }

  /**
   * Add the current glow source of a group into its float accumulation buffer (same weighting as `accumulate`); the glow is blurred once after accumulation.
   * @param {number} weight
   * @param {boolean} first true for the first sample
   * @param {number} [group]
   */
  accumulateGlow(weight, first, group = 0) {
    const acc = (this.glowAccs[group] ||= this.#floatPair());
    if (first) acc.index = 0;
    const u = this.accum.uniforms;
    u.tAcc.value = acc.targets[acc.index].texture;
    u.tSample.value = this.glowSource(group).texture;
    u.uWeight.value = weight;
    u.uHasAcc.value = first ? 0 : 1;
    this.#pass(this.accum, acc.targets[1 - acc.index]);
    acc.index = 1 - acc.index;
  }

  /** Accumulated glow source of a group (valid after `accumulateGlow`). */
  accumulatedGlow(group = 0) {
    const acc = this.glowAccs[group];
    return acc.targets[acc.index].texture;
  }

  /** Clear the HDR scene target and render a scene into it (transparent background). */
  renderScene(scene, camera) {
    const r = this.renderer;
    r.setRenderTarget(this.sceneTarget);
    r.setClearColor(0x000000, 0);
    r.clear(true, true, true);
    r.render(scene, camera);
  }

  /**
   * Add the current scene render into the float accumulation buffer (weight = 1/K for K samples).
   * @param {number} weight
   * @param {boolean} first true for the first sample (resets the accumulator)
   */
  accumulate(weight, first) {
    if (!this.accTargets) {
      const o = { format: THREE.RGBAFormat, type: THREE.FloatType, colorSpace: THREE.LinearSRGBColorSpace, depthBuffer: false, minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter };
      this.accTargets = [new THREE.WebGLRenderTarget(this.width, this.height, o), new THREE.WebGLRenderTarget(this.width, this.height, o)];
      this.accIndex = 0;
    }
    if (first) this.accIndex = 0;
    const src = this.accTargets[this.accIndex], dst = this.accTargets[1 - this.accIndex];
    const u = this.accum.uniforms;
    u.tAcc.value = src.texture;
    u.tSample.value = this.sceneTarget.texture;
    u.uWeight.value = weight;
    u.uHasAcc.value = first ? 0 : 1;
    this.#pass(this.accum, dst);
    this.accIndex = 1 - this.accIndex;
  }

  #pass(material, target) {
    this.quad.material = material;
    this.renderer.setRenderTarget(target);
    this.quad.render(this.renderer);
  }

  #bloom(src, post, mips = this.mips) {
    const b = post.bloom;
    const n = mips.length;
    const t = this.thresh.uniforms;
    t.tSrc.value = src;
    t.uTexel.value.set(1 / this.width, 1 / this.height);
    t.uThreshold.value = b.threshold;
    t.uKnee.value = b.knee;
    this.#pass(this.thresh, mips[0].down);
    for (let i = 1; i < n; i++) {
      const s = mips[i - 1].down;
      this.down.uniforms.tSrc.value = s.texture;
      this.down.uniforms.uTexel.value.set(1 / s.width, 1 / s.height);
      this.#pass(this.down, mips[i].down);
    }
    // level i reaches 2^(i+1) px, so weights are a function of that radius relative to the frame height
    const w = [];
    for (let i = 0; i < n; i++) {
      const f = THREE.MathUtils.clamp((Math.log2(this.height) - i - 4) / 6, 0, 1);
      w.push(THREE.MathUtils.lerp(f, 1.2 - f, b.radius) * Math.min(1, f / 0.1));
    }
    const sum = w.reduce((a, c) => a + c, 0);
    for (let i = n - 1; i >= 0; i--) {
      const u = this.up.uniforms;
      u.tCur.value = mips[i].down.texture;
      u.uWeight.value = w[i] / sum;
      u.uHasPrev.value = i === n - 1 ? 0 : 1;
      if (i < n - 1) {
        u.tPrev.value = mips[i + 1].up.texture;
        u.uTexel.value.set(1 / mips[i + 1].up.width, 1 / mips[i + 1].up.height);
      }
      this.#pass(this.up, mips[i].up);
    }
    return mips[0].up.texture;
  }

  /**
   * Resolve an HDR premultiplied texture to the display.
   * @param {THREE.Texture} hdr premultiplied linear HDR input
   * @param {Object} post resolved post parameters ({toneMapping, exposure, bloom:{enabled,strength,radius,threshold,knee}, chromaticAberration, grain})
   * @param {Object} o
   * @param {number} [o.seed] frame seed for dither / grain
   * @param {'screen'|'straight'} o.output 'screen' draws premultiplied to the canvas; 'straight' fills `outputTarget(o.bitDepth)` with straight alpha, top row first
   * @param {THREE.Texture|null} [o.vol] volumetric light added after tone mapping like bloom (null = none)
   * @param {{texture:THREE.Texture,radius:number}[]|null} [o.glow] per-material glow sources (one per glow group): each blurred with its own radius, summed and added like bloom
   * @param {8|16} [o.bitDepth] output precision of the straight path; dithering is applied only at 8 bits
   */
  resolve(hdr, post, o) {
    const r = this.renderer;
    const useBloom = post.bloom.enabled && post.bloom.strength > 0;
    const bloomTex = useBloom ? this.#bloom(hdr, post) : null;
    let glowTex = null;
    if (o.glow?.length) {
      this.glowMips ||= this.#makeMips();
      const blur = (g) => this.#bloom(g.texture, { bloom: { threshold: 0, knee: 0, radius: g.radius } }, this.glowMips);
      if (o.glow.length === 1) glowTex = blur(o.glow[0]);
      else {
        // the blur chain is reused per group, so each blurred result is added into a float sum before the next group runs
        const sum = (this.glowSum ||= this.#floatPair());
        sum.index = 0;
        o.glow.forEach((g, i) => {
          const u = this.accum.uniforms;
          u.tAcc.value = sum.targets[sum.index].texture;
          u.tSample.value = blur(g);
          u.uWeight.value = 1;
          u.uHasAcc.value = i === 0 ? 0 : 1;
          this.#pass(this.accum, sum.targets[1 - sum.index]);
          sum.index = 1 - sum.index;
        });
        glowTex = sum.targets[sum.index].texture;
      }
    }
    const u = this.composite.uniforms;
    u.tScene.value = hdr;
    u.tBloom.value = bloomTex;
    u.tGlow.value = glowTex;
    u.uHasGlow.value = glowTex ? 1 : 0;
    u.tVol.value = o.vol || null;
    u.uHasVol.value = o.vol ? 1 : 0;
    u.uHasBloom.value = useBloom ? 1 : 0;
    u.uBloom.value = post.bloom.strength;
    u.uTone.value = TONE_ID[post.toneMapping] ?? 1;
    u.uCA.value = post.chromaticAberration;
    u.uGrain.value = post.grain;
    u.uSeed.value = o.seed || 0;
    u.uDither.value = o.bitDepth === 16 ? 0 : 1;
    u.uStraight.value = o.output === 'straight' ? 1 : 0;
    u.uFlipY.value = o.output === 'straight' ? 1 : 0;
    u.toneMappingExposure.value = post.exposure;
    r.toneMappingExposure = post.exposure;
    this.#pass(this.composite, o.output === 'straight' ? this.outputTarget(o.bitDepth) : null);
  }

  /** Accumulated HDR texture (valid after `accumulate`). */
  get accumulated() {
    return this.accTargets[this.accIndex].texture;
  }

  /** @param {boolean} [keepMaterials] only free targets */
  dispose(keepMaterials = false) {
    this.sceneTarget?.dispose();
    Object.values(this.outTargets || {}).forEach((t) => t.dispose());
    this.accTargets?.forEach((t) => t.dispose());
    this.volTarget?.dispose();
    this.volAcc?.targets.forEach((t) => t.dispose());
    this.glowTargets?.forEach((t) => t.dispose());
    this.glowAccs?.forEach((a) => a.targets.forEach((t) => t.dispose()));
    this.glowSum?.targets.forEach((t) => t.dispose());
    for (const mips of [this.mips, this.glowMips]) mips?.forEach((m) => { m.down.dispose(); m.up.dispose(); });
    this.glowMips = null;
    this.sceneTarget = this.accTargets = this.volTarget = this.volAcc = this.glowSum = null;
    this.glowTargets = [];
    this.glowAccs = [];
    this.outTargets = {};
    this.mips = [];
    this.width = this.height = 0;
    if (!keepMaterials) {
      for (const m of [this.thresh, this.down, this.up, this.accum, this.composite]) m.dispose();
      this.quad.dispose();
    }
  }
}
