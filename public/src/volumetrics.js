import * as THREE from 'three';
import { FullScreenQuad } from 'three/addons/postprocessing/Pass.js';
import { hashString, mulberry32 } from './util.js';

/*
 * Volumetric light: a ray march through the light's cone (analytic cone / sphere intersection, jittered start,
 * logo shadow looked up in a depth map rendered from the light, gobo looked up in the spot's projection map),
 * plus drifting dust particles lit by the same beam function. Everything is written as additive premultiplied light
 * into the pipeline's volume target; post.js adds it after tone mapping exactly like bloom, so beams over
 * transparency become alpha. The jitter changes per sub-sample, so multi-sample accumulation converges it.
 */

const DUST_MAX = 6000;

const QUAD_VS = 'varying vec2 vUv; void main(){ vUv=uv; gl_Position=vec4(position.xy,0.0,1.0); }';

const DEPTH_VS = 'varying vec3 vWorld; void main(){ vec4 w = modelMatrix * vec4(position,1.0); vWorld = w.xyz; gl_Position = projectionMatrix * viewMatrix * w; }';
/** Fading letters occlude in proportion to their opacity: screen-door dither against the mesh's current opacity. */
const COVERAGE = 'uniform float uOpacity; void coverage(){ if (uOpacity < 0.999 && fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715)))) >= uOpacity) discard; }';
const EYE_FS = `varying vec3 vWorld; ${COVERAGE} void main(){ coverage(); gl_FragColor = vec4(length(vWorld - cameraPosition), 0.0, 0.0, 1.0); }`;
const LIGHT_DEPTH_FS = `
varying vec3 vWorld; uniform vec3 uOrigin; uniform vec3 uAxis; uniform float uOrtho; ${COVERAGE}
void main(){ coverage(); vec3 d = vWorld - uOrigin; gl_FragColor = vec4(uOrtho > 0.5 ? dot(d, uAxis) : length(d), 0.0, 0.0, 1.0); }`;

/** Shared beam model: how much light reaches point P (cone, falloff, gobo, logo shadow). */
const COMMON = `
uniform vec3 uLPos; uniform vec3 uAxis; uniform float uType; uniform float uCosOuter; uniform float uCosInner;
uniform float uRef; uniform float uFalloff; uniform float uRange; uniform vec3 uCenter;
uniform sampler2D tShadow; uniform mat4 uShadowVP; uniform float uOcclude; uniform float uOrtho; uniform vec2 uShadowTexel; uniform float uBias;
uniform sampler2D tGobo; uniform float uHasGobo;
uniform sampler2D tEye; uniform vec3 uColor; uniform float uAniso;

float ign(vec2 p){ return fract(52.9829189 * fract(dot(p, vec2(0.06711056, 0.00583715)))); }

float beam(vec3 P, float rot){
  vec3 Lv = P - uLPos;
  float d = length(Lv);
  float a;
  if (uType < 0.5) {
    a = smoothstep(uCosOuter, uCosInner, dot(Lv / max(d, 1e-4), uAxis)) * (1.0 - smoothstep(uRange * 0.7, uRange, dot(Lv, uAxis)));
    float dn = d / uRef;
    a *= mix(1.0, 2.0 / (1.0 + dn * dn), uFalloff);
  } else if (uType < 1.5) {
    a = 1.0 - smoothstep(uRange * 0.5, uRange, d);
    float dn = d / uRef;
    a *= mix(1.0, 2.0 / (1.0 + dn * dn), uFalloff);
  } else {
    float r = length(P - uCenter);
    a = 1.0 - smoothstep(uRange * 0.5, uRange, r);
  }
  if (a <= 0.0) return 0.0;
  vec4 sc = uShadowVP * vec4(P, 1.0);
  vec2 suv = sc.xy / sc.w * 0.5 + 0.5;
  bool inMap = sc.w > 0.0 && suv.x > 0.0 && suv.x < 1.0 && suv.y > 0.0 && suv.y < 1.0;
  if (uHasGobo > 0.5) a *= inMap ? textureLod(tGobo, suv, 0.0).r : 0.0;
  if (uOcclude > 0.5 && inMap && a > 0.0) {
    float dist = uOrtho > 0.5 ? dot(Lv, uAxis) : d;
    vec2 o1 = vec2(cos(rot), sin(rot)) * uShadowTexel * 1.5;
    vec2 o2 = vec2(-o1.y, o1.x);
    float vis = step(dist - uBias, textureLod(tShadow, suv + o1, 0.0).r) + step(dist - uBias, textureLod(tShadow, suv - o1, 0.0).r)
              + step(dist - uBias, textureLod(tShadow, suv + o2, 0.0).r) + step(dist - uBias, textureLod(tShadow, suv - o2, 0.0).r);
    a *= vis * 0.25;
  }
  return a;
}

float phase(vec3 P, vec3 rd){
  vec3 ld = uType > 1.5 ? uAxis : normalize(P - uLPos);
  float ct = dot(ld, -rd);
  float g = uAniso;
  return (1.0 - g * g) / pow(max(1.0 + g * g - 2.0 * g * ct, 1e-3), 1.5);
}
`;

const MARCH_FS = `
varying vec2 vUv;
uniform mat4 uInvProj; uniform mat4 uCamWorld; uniform vec3 uCamPos; uniform float uSigma; uniform float uSteps; uniform float uSample;
${COMMON}
vec2 segment(vec3 ro, vec3 rd, float sd){
  float lo = 0.0, hi = min(sd, 1e4);
  if (uType < 0.5) {
    vec3 co = ro - uLPos;
    float c2 = uCosOuter * uCosOuter;
    float dA = dot(rd, uAxis), cA = dot(co, uAxis);
    if (abs(dA) < 1e-6) dA = dA < 0.0 ? -1e-6 : 1e-6;
    float a = dA * dA - c2;
    if (abs(a) < 1e-6) a = a < 0.0 ? -1e-6 : 1e-6;
    float b = 2.0 * (dA * cA - c2 * dot(rd, co));
    float cc = cA * cA - c2 * dot(co, co);
    float disc = b * b - 4.0 * a * cc;
    float tp = -cA / dA;
    float tFar = (uRange - cA) / dA;
    float l = -1e9, h = 1e9;
    if (disc < 0.0) {
      if (a < 0.0) return vec2(0.0, -1.0);
    } else {
      float sq = sqrt(disc);
      float r1 = (-b - sq) / (2.0 * a), r2 = (-b + sq) / (2.0 * a);
      if (r1 > r2) { float tmp = r1; r1 = r2; r2 = tmp; }
      if (a < 0.0) { l = r1; h = r2; }
      else if (dA > 0.0) l = r2;
      else h = r1;
    }
    if (dA > 0.0) { l = max(l, tp); h = min(h, tFar); } else { h = min(h, tp); l = max(l, tFar); }
    return vec2(max(l, lo), min(h, hi));
  }
  vec3 c = uType < 1.5 ? uLPos : uCenter;
  vec3 oc = ro - c;
  float b = dot(oc, rd);
  float disc = b * b - (dot(oc, oc) - uRange * uRange);
  if (disc < 0.0) return vec2(0.0, -1.0);
  float sq = sqrt(disc);
  return vec2(max(-b - sq, lo), min(-b + sq, hi));
}
void main(){
  vec4 vp = uInvProj * vec4(vUv * 2.0 - 1.0, 1.0, 1.0);
  vec3 rd = normalize((uCamWorld * vec4(vp.xyz / vp.w, 0.0)).xyz);
  float sd = textureLod(tEye, vUv, 0.0).r;
  vec2 seg = segment(uCamPos, rd, sd);
  if (seg.y <= seg.x) { gl_FragColor = vec4(0.0); return; }
  float n = fract(ign(gl_FragCoord.xy) + 0.61803398875 * uSample);
  float rot = n * 6.2831853;
  float dt = (seg.y - seg.x) / uSteps;
  float acc = 0.0;
  for (int i = 0; i < 160; i++) {
    if (float(i) >= uSteps) break;
    vec3 P = uCamPos + rd * (seg.x + (float(i) + n) * dt);
    float b = beam(P, rot);
    if (b > 0.0) acc += b * phase(P, rd);
  }
  gl_FragColor = vec4(uColor * (acc * dt * uSigma), 0.0);
}`;

const DUST_VS = `
attribute vec4 aRand;
uniform float uTime; uniform vec3 uBoxCenter; uniform vec3 uBox; uniform float uSpeed; uniform float uSizePx; uniform float uGain; uniform vec3 uCamPos;
varying float vB; varying float vDist;
${COMMON}
void main(){
  float tt = uTime * uSpeed;
  vec3 vel = vec3(0.35 * sin(aRand.w * 50.0), -0.18 - 0.14 * fract(aRand.w * 7.0), 0.3 * cos(aRand.w * 31.0));
  vec3 q = fract(aRand.xyz + vel * tt / uBox);
  vec3 P = uBoxCenter + (q - 0.5) * uBox;
  P += 0.18 * vec3(sin(0.7 * tt + aRand.w * 40.0), cos(0.9 * tt + aRand.w * 23.0), sin(0.5 * tt + aRand.w * 17.0));
  vec4 mv = viewMatrix * vec4(P, 1.0);
  vec3 rd = normalize(P - uCamPos);
  float b = beam(P, 0.0);
  float twinkle = 0.65 + 0.35 * sin(tt * 1.7 + aRand.w * 90.0);
  float size = uSizePx * (0.55 + 0.9 * fract(aRand.w * 13.0)) / max(-mv.z, 0.1);
  float px = clamp(size, 1.6, 26.0);
  vB = b > 0.0 ? b * phase(P, rd) * twinkle * uGain * min(1.0, (size * size) / (px * px)) : 0.0;
  vDist = length(P - uCamPos);
  gl_Position = projectionMatrix * mv;
  gl_PointSize = px;
}`;

const DUST_FS = `
varying float vB; varying float vDist;
uniform vec2 uRes;
${COMMON}
void main(){
  if (vB <= 0.0) discard;
  float sd = textureLod(tEye, gl_FragCoord.xy / uRes, 0.0).r;
  if (vDist > sd) discard;
  float r = length(gl_PointCoord - 0.5) * 2.0;
  float f = 1.0 - smoothstep(0.0, 1.0, r);
  gl_FragColor = vec4(uColor * (vB * f * f), 0.0);
}`;

const ADD = { blending: THREE.CustomBlending, blendEquation: THREE.AddEquation, blendSrc: THREE.OneFactor, blendDst: THREE.OneFactor, blendSrcAlpha: THREE.OneFactor, blendDstAlpha: THREE.OneFactor, transparent: true, depthTest: false, depthWrite: false };

const beamUniforms = () => ({
  uLPos: { value: new THREE.Vector3() }, uAxis: { value: new THREE.Vector3(0, 0, -1) }, uType: { value: 0 }, uCosOuter: { value: 0.9 }, uCosInner: { value: 0.95 },
  uRef: { value: 10 }, uFalloff: { value: 0.5 }, uRange: { value: 30 }, uCenter: { value: new THREE.Vector3() },
  tShadow: { value: null }, uShadowVP: { value: new THREE.Matrix4() }, uOcclude: { value: 0 }, uOrtho: { value: 0 }, uShadowTexel: { value: new THREE.Vector2(1 / 1024, 1 / 1024) }, uBias: { value: 0.2 },
  tGobo: { value: null }, uHasGobo: { value: 0 }, tEye: { value: null }, uColor: { value: new THREE.Vector3() }, uAniso: { value: 0.4 },
});

/** Renders volumetric beams and dust for the sequence's lights into a pipeline's volume target. */
export class Volumetrics {
  /**
   * @param {THREE.WebGLRenderer} renderer
   * @param {import('./lights.js').LightRig} rig
   * @param {THREE.Object3D} occluders objects that block light (the logo)
   */
  constructor(renderer, rig, occluders) {
    this.renderer = renderer;
    this.rig = rig;
    this.occluders = occluders;
    this.quad = new FullScreenQuad(null);
    this.eyeMat = new THREE.ShaderMaterial({ vertexShader: DEPTH_VS, fragmentShader: EYE_FS, side: THREE.DoubleSide, uniforms: { uOpacity: { value: 1 } } });
    this.lightMat = new THREE.ShaderMaterial({
      vertexShader: DEPTH_VS, fragmentShader: LIGHT_DEPTH_FS, side: THREE.DoubleSide,
      uniforms: { uOrigin: { value: new THREE.Vector3() }, uAxis: { value: new THREE.Vector3() }, uOrtho: { value: 0 }, uOpacity: { value: 1 } },
    });
    this.march = new THREE.ShaderMaterial({
      vertexShader: QUAD_VS, fragmentShader: MARCH_FS, ...ADD,
      uniforms: { ...beamUniforms(), uInvProj: { value: new THREE.Matrix4() }, uCamWorld: { value: new THREE.Matrix4() }, uCamPos: { value: new THREE.Vector3() }, uSigma: { value: 0.05 }, uSteps: { value: 64 }, uSample: { value: 0 } },
    });
    const geo = new THREE.BufferGeometry();
    const rng = mulberry32(hashString('dust'));
    const rand = new Float32Array(DUST_MAX * 4);
    for (let i = 0; i < rand.length; i++) rand[i] = rng();
    geo.setAttribute('aRand', new THREE.BufferAttribute(rand, 4));
    geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(DUST_MAX * 3), 3));
    this.dustGeo = geo;
    this.dustMat = new THREE.ShaderMaterial({
      vertexShader: DUST_VS, fragmentShader: DUST_FS, ...ADD,
      uniforms: {
        ...beamUniforms(), uTime: { value: 0 }, uBoxCenter: { value: new THREE.Vector3() }, uBox: { value: new THREE.Vector3(1, 1, 1) }, uSpeed: { value: 0.5 },
        uSizePx: { value: 1 }, uGain: { value: 1 }, uCamPos: { value: new THREE.Vector3() }, uRes: { value: new THREE.Vector2() },
      },
    });
    this.dust = new THREE.Points(geo, this.dustMat);
    this.dust.frustumCulled = false;
    this.dustScene = new THREE.Scene();
    this.dustScene.add(this.dust);
    this.shadowRT = null;
    /** Eye-depth targets by pipeline size (preview and export sizes alternate without reallocating). */
    this.eyeTargets = new Map();
    this.eyeRT = null;
    this.shadowCam = new THREE.PerspectiveCamera(60, 1, 0.5, 100);
    this.orthoCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.1, 100);
    this.clear = new THREE.Color().setRGB(1e5, 1e5, 1e5);
    /** Scratch objects reused for every beam of every sample (nothing allocates per frame). */
    this.dust3 = { box: new THREE.Box3(), base: new THREE.Vector3(), side: new THREE.Vector3(), up: new THREE.Vector3(), pt: new THREE.Vector3(), center: new THREE.Vector3(), size: new THREE.Vector3(), unitX: new THREE.Vector3(1, 0, 0), unitY: new THREE.Vector3(0, 1, 0), minSize: new THREE.Vector3(1, 1, 1) };
    this.tmp = { camPos: new THREE.Vector3(), L: new THREE.Vector3(), aim: new THREE.Vector3(), axis: new THREE.Vector3(), origin: new THREE.Vector3(), vp: new THREE.Matrix4(), rgb: new THREE.Vector3(), aimFallback: new THREE.Vector3() };
  }

  /** @returns {{def:Object,light:THREE.Light}[]} rig entries whose beam is visible right now */
  #beams() {
    return this.rig.entries.filter(({ def, light }) => def.volumetric?.enabled && def.enabled !== false && light.visible && light.intensity > 0 && (def.type === 'spot' || def.type === 'point' || def.type === 'directional'));
  }

  /** True when this frame needs volumetric work. */
  wanted() {
    return this.#beams().length > 0;
  }

  #targets(w, h) {
    const key = `${w}x${h}`;
    let rt = this.eyeTargets.get(key);
    if (!rt) {
      rt = new THREE.WebGLRenderTarget(w, h, { format: THREE.RGBAFormat, type: THREE.FloatType, minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter, depthBuffer: true });
      this.eyeTargets.set(key, rt);
      if (this.eyeTargets.size > 3) {
        const [oldest, old] = this.eyeTargets.entries().next().value;
        old.dispose();
        this.eyeTargets.delete(oldest);
      }
    }
    this.eyeRT = rt;
    this.shadowRT ||= new THREE.WebGLRenderTarget(1024, 1024, { format: THREE.RGBAFormat, type: THREE.FloatType, minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter, depthBuffer: true });
  }

  /** How much of the beam a mesh blocks right now: its most opaque material, reduced by transmission (glass lets light through). */
  static #coverage(mesh) {
    let best = 0;
    const all = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
    // Only the material slots the geometry actually draws count (a part's unused 'cut' slot must not make glass opaque).
    const groups = mesh.geometry?.groups;
    const used = Array.isArray(mesh.material) && groups?.length ? [...new Set(groups.map((g) => g.materialIndex))].map((i) => all[i]) : all;
    for (const m of used) {
      if (!m) continue;
      const glass = m.userData?.glass ? m.userData.glass.opacity ?? 0.2 : 1;
      best = Math.max(best, (m.opacity ?? 1) * glass * (1 - Math.min(1, m.transmission || 0)));
    }
    return best;
  }

  /** Render the occluders with a depth material into a target; invisible, fully faded and glass meshes do not block light. */
  #depthPass(material, camera, target) {
    const r = this.renderer;
    const swapped = [];
    this.occluders.traverse((o) => {
      if (!o.isMesh) return;
      const cover = Volumetrics.#coverage(o);
      const prevHook = o.onBeforeRender, prevVisible = o.visible;
      swapped.push([o, o.material, prevHook, prevVisible]);
      o.material = material;
      if (cover < 0.02) o.visible = false;
      else o.onBeforeRender = (_r, _s, _c, _g, mat) => { mat.uniforms.uOpacity.value = cover; mat.uniformsNeedUpdate = true; };
    });
    r.setRenderTarget(target);
    r.setClearColor(this.clear, 1);
    r.clear(true, true, true);
    r.render(this.occluders, camera);
    for (const [o, m, hook, visible] of swapped) { o.material = m; o.onBeforeRender = hook; o.visible = visible; }
  }

  /** Release GPU resources. */
  dispose() {
    for (const rt of this.eyeTargets.values()) rt.dispose();
    this.eyeTargets.clear();
    this.eyeRT = null;
    this.shadowRT?.dispose();
    this.shadowRT = null;
    for (const m of [this.eyeMat, this.lightMat, this.march, this.dustMat]) m.dispose();
    this.dustGeo.dispose();
    this.quad.dispose();
  }

  /**
   * Draw this sample's volumetric light into `pipe.volumeTarget`.
   * @param {import('./post.js').PostPipeline} pipe
   * @param {THREE.Camera} camera the camera used for the scene render (jittered projection included)
   * @param {number} t seconds
   * @param {{sample?:number, quality?:'preview'|'final', haze?:number, shadowRadius?:number}} o
   * @returns {boolean} false when nothing is lit (the volume target was not touched)
   */
  render(pipe, camera, t, o = {}) {
    const beams = this.#beams();
    const r = this.renderer;
    const target = pipe.volumeTarget;
    r.setRenderTarget(target);
    r.setClearColor(0x000000, 0);
    r.clear(true, false, false);
    if (!beams.length) return false;
    camera.updateMatrixWorld(true);
    this.#targets(pipe.width, pipe.height);
    this.occluders.updateMatrixWorld(true);
    const prevAuto = r.autoClear;
    r.autoClear = false;
    this.#depthPass(this.eyeMat, camera, this.eyeRT);
    const T = this.tmp;
    const camPos = T.camPos.setFromMatrixPosition(camera.matrixWorld);
    const haze = o.haze ?? 0;
    const final = o.quality === 'final';
    for (const { def, light, vol: keyed } of beams) {
      const vol = keyed || def.volumetric;
      const type = def.type;
      const L = T.L.copy(light.position);
      const aim = T.aim.copy(light.target ? light.target.position : T.aimFallback.fromArray(def.target));
      const axis = T.axis.copy(aim).sub(L);
      const dRef = Math.max(axis.length(), 1);
      axis.normalize();
      const range = type === 'directional' ? Math.max(8, (o.shadowRadius ?? 8) * 1.6) : 2 * dRef;
      const occlude = vol.occlude && type !== 'point';
      const vp = T.vp;
      let origin = L;
      let ortho = 0;
      if (type === 'spot') {
        const cam = this.shadowCam;
        cam.fov = Math.min(170, 2 * (light.angle * 180) / Math.PI);
        cam.near = 0.5;
        cam.far = range + 5;
        cam.updateProjectionMatrix();
        cam.position.copy(L);
        cam.up.set(0, 1, 0);
        cam.lookAt(aim);
        cam.updateMatrixWorld(true);
        vp.multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse);
        if (occlude) this.#shadowPass(cam, origin, axis, 0);
      } else if (type === 'directional') {
        const cam = this.orthoCam;
        cam.left = cam.bottom = -range;
        cam.right = cam.top = range;
        cam.near = 0.1;
        cam.far = 2 * range + 0.2;
        cam.updateProjectionMatrix();
        origin = T.origin.copy(aim).addScaledVector(axis, -range - 0.1);
        cam.position.copy(origin);
        cam.up.set(0, 1, 0);
        if (Math.abs(axis.y) > 0.99) cam.up.set(0, 0, 1);
        cam.lookAt(aim);
        cam.updateMatrixWorld(true);
        vp.multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse);
        ortho = 1;
        if (occlude) this.#shadowPass(cam, origin, axis, 1);
      }
      const color = light.color;
      const lux = type === 'directional' ? light.intensity : light.intensity / (dRef * dRef);
      const k = lux / Math.PI;
      const rgb = T.rgb.set(color.r * k, color.g * k, color.b * k);
      const sigma = (vol.density * (1 + 2 * haze) + 0.15 * haze) * 0.06;
      const gobo = type === 'spot' && def.gobo?.enabled ? light.map : null;
      const apply = (u) => {
        u.uLPos.value.copy(origin);
        u.uAxis.value.copy(axis);
        u.uType.value = type === 'spot' ? 0 : type === 'point' ? 1 : 2;
        u.uCosOuter.value = Math.cos(light.angle || 0.5);
        u.uCosInner.value = Math.cos((light.angle || 0.5) * (1 - Math.max(light.penumbra ?? 0.5, 0.45)));
        u.uRef.value = dRef;
        u.uFalloff.value = vol.falloff;
        u.uRange.value = range;
        u.uCenter.value.copy(aim);
        u.tShadow.value = this.shadowRT.texture;
        u.uShadowVP.value.copy(vp);
        u.uOcclude.value = occlude ? 1 : 0;
        u.uOrtho.value = ortho;
        u.uShadowTexel.value.set(1 / 1024, 1 / 1024);
        u.uBias.value = ortho ? 0.15 : 0.12 + 0.004 * dRef;
        u.tGobo.value = gobo;
        u.uHasGobo.value = gobo ? 1 : 0;
        u.tEye.value = this.eyeRT.texture;
        u.uColor.value.copy(rgb);
        u.uAniso.value = vol.anisotropy;
      };
      r.setRenderTarget(target);
      const mu = this.march.uniforms;
      apply(mu);
      mu.uInvProj.value.copy(camera.projectionMatrixInverse);
      mu.uCamWorld.value.copy(camera.matrixWorld);
      mu.uCamPos.value.copy(camPos);
      mu.uSigma.value = sigma;
      mu.uSteps.value = final ? 112 : 56;
      mu.uSample.value = o.sample ?? 0;
      this.quad.material = this.march;
      this.quad.render(r);
      if (vol.dust > 0.001) this.#dust(camera, camPos, t, vol, type, L, aim, axis, range, light.angle, rgb, apply, target, pipe);
    }
    r.autoClear = prevAuto;
    r.setClearColor(0x000000, 0);
    r.setRenderTarget(null);
    return true;
  }

  #shadowPass(cam, origin, axis, ortho) {
    const u = this.lightMat.uniforms;
    u.uOrigin.value.copy(origin);
    u.uAxis.value.copy(axis);
    u.uOrtho.value = ortho;
    this.#depthPass(this.lightMat, cam, this.shadowRT);
  }

  #dust(camera, camPos, t, vol, type, L, aim, axis, range, angle, rgb, apply, target, pipe) {
    const D = this.dust3;
    const box = D.box.makeEmpty();
    if (type === 'spot') {
      D.base.copy(L).addScaledVector(axis, range);
      const rad = range * Math.tan(angle);
      D.side.crossVectors(axis, Math.abs(axis.y) > 0.9 ? D.unitX : D.unitY).normalize();
      D.up.crossVectors(axis, D.side);
      box.expandByPoint(L);
      for (let i = 0; i < 16; i++) {
        const a = (i / 16) * Math.PI * 2;
        box.expandByPoint(D.pt.copy(D.base).addScaledVector(D.side, Math.cos(a) * rad).addScaledVector(D.up, Math.sin(a) * rad));
      }
    } else {
      const c = type === 'point' ? L : aim;
      box.expandByPoint(D.pt.copy(c).addScalar(range));
      box.expandByPoint(D.pt.copy(c).addScalar(-range));
    }
    const center = box.getCenter(D.center), size = box.getSize(D.size).max(D.minSize);
    const u = this.dustMat.uniforms;
    apply(u);
    u.uTime.value = vol.dustPhase ?? t;
    u.uBoxCenter.value.copy(center);
    u.uBox.value.copy(size);
    u.uSpeed.value = vol.dustPhase == null ? vol.dustSpeed : 1;
    const scale = 0.5 * pipe.height * camera.projectionMatrix.elements[5];
    u.uSizePx.value = 0.045 * vol.dustSize * scale;
    u.uGain.value = 2.2;
    u.uCamPos.value.copy(camPos);
    u.uRes.value.set(pipe.width, pipe.height);
    this.dustGeo.setDrawRange(0, Math.round(Math.min(1, vol.dust) * DUST_MAX));
    this.renderer.setRenderTarget(target);
    this.renderer.render(this.dustScene, camera);
  }
}
