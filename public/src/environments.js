import * as THREE from 'three';
import { HDRLoader } from 'three/addons/loaders/HDRLoader.js';
import { EXRLoader } from 'three/addons/loaders/EXRLoader.js';

const D = 20;
const R2D = Math.PI / 180;

const PANEL_VS = `varying vec2 vUv; void main(){ vUv=uv; gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.0); }`;
const PANEL_FS = `
varying vec2 vUv; uniform vec3 uColor; uniform float uIntensity; uniform float uSoft; uniform float uRound; uniform vec2 uAspect; uniform float uCircle;
void main(){
  vec2 p=(vUv-0.5)*uAspect; vec2 h=0.5*uAspect;
  float d;
  if(uCircle>0.5){ d=length(p)-h.x; }
  else { vec2 q=abs(p)-h+vec2(uRound); d=length(max(q,0.0))+min(max(q.x,q.y),0.0)-uRound; }
  float a=1.0-smoothstep(-uSoft,0.0,d);
  gl_FragColor=vec4(uColor*uIntensity,a);
}`;

const DOME_FS = `
varying vec3 vDir; uniform vec3 uZenith; uniform vec3 uHorizon; uniform vec3 uNadir; uniform float uPow;
void main(){
  float y=normalize(vDir).y;
  vec3 c = y>0.0 ? mix(uHorizon,uZenith,pow(y,uPow)) : mix(uHorizon,uNadir,pow(-y,uPow));
  gl_FragColor=vec4(c,1.0);
}`;
const DOME_VS = `varying vec3 vDir; void main(){ vDir=position; gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.0); }`;

/** Panel spec: angular position (deg) and angular size (deg). */
const P = (az, el, w, h, intensity, color = [1, 1, 1], o = {}) => ({ az, el, w, h, intensity, color, soft: o.soft ?? 0.08, round: o.round ?? 0.15, circle: !!o.circle });

/**
 * Procedural studio environments, described declaratively and rendered by code.
 * dome = [zenith, horizon, nadir] HDR colours; panels = emissive softboxes / strips / discs.
 */
export const ENV_PRESETS = {
  'studio-softbox': {
    dome: { zenith: [0.1, 0.1, 0.11], horizon: [0.05, 0.05, 0.055], nadir: [0.02, 0.02, 0.02], pow: 0.6 },
    panels: [
      P(-50, 32, 60, 44, 11, [1, 0.97, 0.92], { soft: 0.3, round: 0.3 }),
      P(75, 8, 26, 58, 3.5, [0.82, 0.9, 1], { soft: 0.3, round: 0.3 }),
      P(0, 78, 80, 28, 5, [1, 1, 1], { soft: 0.25, round: 0.25 }),
      P(180, 18, 100, 8, 9, [1, 1, 1], { soft: 0.2, round: 0.5 }),
      P(30, -45, 70, 20, 0.6, [1, 0.9, 0.8], { soft: 0.4 }),
    ],
  },
  'dark-strips': {
    dome: { zenith: [0.012, 0.012, 0.015], horizon: [0.01, 0.01, 0.012], nadir: [0.004, 0.004, 0.004], pow: 0.5 },
    panels: [
      P(-80, 6, 6, 90, 2.6, [1, 0.96, 0.9], { soft: 0.3, round: 0.5 }),
      P(-38, 8, 5, 90, 1.9, [1, 0.98, 0.95], { soft: 0.3, round: 0.5 }),
      P(22, 8, 7, 90, 2.3, [0.95, 0.98, 1], { soft: 0.3, round: 0.5 }),
      P(68, 6, 5, 90, 1.8, [1, 0.95, 0.88], { soft: 0.3, round: 0.5 }),
      P(-18, 58, 70, 6, 2.2, [1, 1, 1], { soft: 0.3, round: 0.5 }),
      P(24, 66, 70, 5, 2.0, [1, 0.95, 0.9], { soft: 0.3, round: 0.5 }),
      P(150, 14, 5, 80, 0.8, [1, 0.97, 0.92], { soft: 0.2, round: 0.5 }),
      P(-150, 14, 5, 80, 0.7, [0.9, 0.95, 1], { soft: 0.2, round: 0.5 }),
      P(0, -30, 100, 4, 1.1, [1, 0.9, 0.7], { soft: 0.2, round: 0.5 }),
      P(0, 4, 110, 5, 1.5, [1, 0.96, 0.9], { soft: 0.5, round: 0.5 }),
      P(0, -3, 110, 3, 0.8, [0.92, 0.96, 1], { soft: 0.5, round: 0.5 }),
      P(10, 12, 110, 70, 0.32, [1, 0.97, 0.92], { soft: 0.9, round: 0.5 }),
    ],
  },
  'warm-sunset-dome': {
    dome: { zenith: [0.04, 0.06, 0.2], horizon: [1.5, 0.5, 0.16], nadir: [0.12, 0.05, 0.04], pow: 0.55 },
    panels: [
      P(-42, 14, 14, 14, 55, [1, 0.74, 0.42], { circle: true, soft: 0.18 }),
      P(-42, 12, 60, 34, 3.5, [1, 0.55, 0.25], { soft: 0.45, round: 0.5 }),
      P(120, 22, 70, 14, 2.4, [0.55, 0.6, 1], { soft: 0.4, round: 0.5 }),
    ],
  },
  'cold-moon': {
    dome: { zenith: [0.01, 0.02, 0.06], horizon: [0.05, 0.09, 0.2], nadir: [0.004, 0.006, 0.012], pow: 0.5 },
    panels: [
      P(58, 42, 10, 10, 38, [0.78, 0.88, 1], { circle: true, soft: 0.1 }),
      P(-122, 20, 6, 80, 9, [0.55, 0.8, 1], { soft: 0.14, round: 0.5 }),
      P(-20, 62, 80, 8, 4, [0.7, 0.85, 1], { soft: 0.25, round: 0.5 }),
      P(170, 10, 60, 6, 6, [0.6, 0.75, 1], { soft: 0.2, round: 0.5 }),
    ],
  },
  'cold-steel': {
    dome: { zenith: [0.01, 0.014, 0.024], horizon: [0.012, 0.018, 0.03], nadir: [0.004, 0.005, 0.008], pow: 0.5 },
    panels: [
      P(-70, 8, 7, 90, 3.0, [0.8, 0.9, 1], { soft: 0.3, round: 0.5 }),
      P(-30, 8, 4, 90, 1.7, [1, 1, 1], { soft: 0.3, round: 0.5 }),
      P(30, 8, 6, 90, 2.6, [0.7, 0.85, 1], { soft: 0.3, round: 0.5 }),
      P(75, 8, 4, 90, 1.6, [0.9, 0.95, 1], { soft: 0.3, round: 0.5 }),
      P(0, 62, 100, 7, 2.4, [0.9, 0.95, 1], { soft: 0.3, round: 0.5 }),
      P(180, 14, 90, 6, 1.0, [0.6, 0.8, 1], { soft: 0.2, round: 0.5 }),
      P(10, 10, 120, 70, 0.4, [0.8, 0.9, 1], { soft: 0.9, round: 0.5 }),
    ],
  },
  'soft-wrap': {
    dome: { zenith: [0.3, 0.29, 0.3], horizon: [0.2, 0.19, 0.2], nadir: [0.1, 0.09, 0.09], pow: 0.7 },
    panels: [
      P(-45, 22, 80, 70, 2.4, [1, 0.96, 0.92], { soft: 0.6, round: 0.5 }),
      P(65, 12, 70, 70, 1.6, [0.88, 0.93, 1], { soft: 0.6, round: 0.5 }),
      P(0, 72, 110, 40, 2.2, [1, 1, 1], { soft: 0.5, round: 0.5 }),
      P(180, 16, 140, 40, 1.5, [1, 0.94, 0.9], { soft: 0.5, round: 0.5 }),
      P(0, -48, 130, 40, 0.9, [1, 0.88, 0.8], { soft: 0.6, round: 0.5 }),
    ],
  },
  overcast: {
    dome: { zenith: [0.85, 0.87, 0.9], horizon: [0.55, 0.56, 0.58], nadir: [0.28, 0.27, 0.26], pow: 0.7 },
    panels: [
      P(-30, 50, 110, 60, 1.6, [1, 1, 1], { soft: 0.6, round: 0.5 }),
      P(80, 10, 60, 70, 0.8, [0.9, 0.95, 1], { soft: 0.6, round: 0.5 }),
    ],
  },
  'dusty-warm': {
    dome: { zenith: [0.05, 0.03, 0.02], horizon: [0.22, 0.12, 0.06], nadir: [0.06, 0.03, 0.02], pow: 0.55 },
    panels: [
      P(-52, 26, 9, 9, 26, [1, 0.72, 0.42], { circle: true, soft: 0.15 }),
      P(-52, 22, 60, 40, 1.3, [1, 0.6, 0.3], { soft: 0.6, round: 0.5 }),
      P(-150, 12, 8, 90, 4.5, [1, 0.12, 0.08], { soft: 0.2, round: 0.5 }),
      P(150, 12, 8, 90, 4.0, [1, 0.18, 0.1], { soft: 0.2, round: 0.5 }),
      P(0, -35, 120, 6, 0.8, [1, 0.5, 0.2], { soft: 0.3, round: 0.5 }),
    ],
  },
  anamorphic: {
    dome: { zenith: [0.006, 0.008, 0.012], horizon: [0.008, 0.01, 0.015], nadir: [0.003, 0.003, 0.004], pow: 0.5 },
    panels: [
      P(0, 6, 170, 3.2, 3.6, [0.55, 0.85, 1], { soft: 0.2, round: 0.5 }),
      P(0, 24, 170, 2.6, 3.0, [1, 0.78, 0.5], { soft: 0.2, round: 0.5 }),
      P(0, -14, 170, 3, 2.4, [1, 0.62, 0.35], { soft: 0.2, round: 0.5 }),
      P(0, 46, 150, 4, 2.2, [0.8, 0.92, 1], { soft: 0.2, round: 0.5 }),
      P(0, -34, 150, 3, 1.4, [0.5, 0.8, 1], { soft: 0.2, round: 0.5 }),
      P(180, 10, 170, 3, 1.6, [1, 0.8, 0.6], { soft: 0.2, round: 0.5 }),
      P(0, 1.5, 170, 1.6, 3.2, [1, 0.8, 0.55], { soft: 0.2, round: 0.5 }),
      P(0, -3, 170, 1.4, 2.6, [0.5, 0.8, 1], { soft: 0.2, round: 0.5 }),
      P(0, 12, 140, 70, 0.22, [0.8, 0.9, 1], { soft: 0.9, round: 0.5 }),
    ],
  },
  'single-softbox': {
    dome: { zenith: [0.012, 0.012, 0.013], horizon: [0.016, 0.016, 0.017], nadir: [0.006, 0.006, 0.006], pow: 0.6 },
    panels: [
      P(-48, 22, 70, 80, 3.4, [1, 0.97, 0.94], { soft: 0.7, round: 0.5 }),
      P(60, 8, 50, 70, 0.28, [0.9, 0.94, 1], { soft: 0.7, round: 0.5 }),
      P(180, 25, 100, 5, 0.9, [1, 1, 1], { soft: 0.3, round: 0.5 }),
    ],
  },
  'space-sun': {
    dome: { zenith: [0.002, 0.003, 0.006], horizon: [0.003, 0.004, 0.009], nadir: [0.002, 0.003, 0.006], pow: 0.5 },
    panels: [
      P(48, 26, 7, 7, 22, [1, 0.97, 0.9], { circle: true, soft: 0.1 }),
      P(-70, -6, 90, 60, 0.4, [0.5, 0.65, 1], { soft: 0.7, round: 0.5 }),
      P(-135, -25, 110, 7, 1.3, [0.4, 0.6, 1], { soft: 0.2, round: 0.5 }),
      P(0, 12, 120, 60, 0.12, [0.7, 0.8, 1], { soft: 0.9, round: 0.5 }),
    ],
  },
  'heat-forge': {
    dome: { zenith: [0.012, 0.008, 0.008], horizon: [0.05, 0.02, 0.012], nadir: [0.12, 0.04, 0.01], pow: 0.5 },
    panels: [
      P(0, -38, 140, 34, 3.2, [1, 0.38, 0.08], { soft: 0.6, round: 0.5 }),
      P(-90, 4, 7, 80, 2.4, [1, 0.45, 0.15], { soft: 0.3, round: 0.5 }),
      P(80, 6, 5, 80, 1.7, [0.6, 0.75, 1], { soft: 0.3, round: 0.5 }),
      P(0, 65, 90, 8, 2.0, [0.8, 0.88, 1], { soft: 0.3, round: 0.5 }),
      P(-20, 10, 120, 70, 0.22, [1, 0.8, 0.6], { soft: 0.9, round: 0.5 }),
    ],
  },
  'sunrise-dome': {
    dome: { zenith: [0.06, 0.09, 0.2], horizon: [0.9, 0.38, 0.16], nadir: [0.07, 0.05, 0.05], pow: 0.5 },
    panels: [
      P(-62, 8, 12, 12, 38, [1, 0.8, 0.5], { circle: true, soft: 0.15 }),
      P(-62, 10, 110, 36, 2.2, [1, 0.55, 0.22], { soft: 0.6, round: 0.5 }),
      P(115, 24, 80, 30, 1.6, [0.5, 0.62, 1], { soft: 0.5, round: 0.5 }),
    ],
  },
  'concrete-cold': {
    dome: { zenith: [0.09, 0.1, 0.12], horizon: [0.07, 0.075, 0.09], nadir: [0.03, 0.03, 0.035], pow: 0.6 },
    panels: [
      P(0, 62, 100, 34, 3.4, [0.9, 0.95, 1], { soft: 0.4, round: 0.5 }),
      P(-72, 10, 5, 80, 4.2, [1, 0.96, 0.9], { soft: 0.2, round: 0.5 }),
      P(72, 8, 8, 70, 2.0, [0.75, 0.86, 1], { soft: 0.3, round: 0.5 }),
      P(0, 2, 150, 4, 2.8, [0.9, 0.95, 1], { soft: 0.3, round: 0.5 }),
      P(0, -4, 150, 2, 1.8, [1, 0.85, 0.7], { soft: 0.3, round: 0.5 }),
      P(0, 6, 120, 50, 0.45, [0.85, 0.9, 1], { soft: 0.8, round: 0.5 }),
      P(180, 14, 90, 6, 1.2, [1, 0.9, 0.8], { soft: 0.2, round: 0.5 }),
    ],
  },
  'retro-sunset': {
    dome: { zenith: [0.06, 0.015, 0.16], horizon: [0.7, 0.14, 0.3], nadir: [0.04, 0.01, 0.1], pow: 0.5 },
    panels: [
      P(0, 11, 36, 36, 4.5, [1, 0.62, 0.22], { circle: true, soft: 0.1 }),
      P(0, 3, 170, 3.5, 4.2, [1, 0.45, 0.2], { soft: 0.2, round: 0.5 }),
      P(0, 20, 170, 3, 3.4, [1, 0.3, 0.5], { soft: 0.2, round: 0.5 }),
      P(0, 31, 170, 3, 2.6, [0.7, 0.25, 0.95], { soft: 0.2, round: 0.5 }),
      P(0, -12, 170, 3.5, 3.0, [0.25, 0.85, 1], { soft: 0.2, round: 0.5 }),
      P(0, 60, 120, 10, 1.4, [0.6, 0.5, 1], { soft: 0.3, round: 0.5 }),
    ],
  },
  'golden-hour': {
    dome: { zenith: [0.03, 0.05, 0.12], horizon: [0.3, 0.17, 0.1], nadir: [0.04, 0.03, 0.03], pow: 0.55 },
    panels: [
      P(180, 18, 50, 40, 8, [1, 0.8, 0.5], { soft: 0.4, round: 0.5 }),
      P(-60, 20, 40, 60, 1.6, [1, 0.8, 0.6], { soft: 0.5, round: 0.5 }),
      P(70, 14, 40, 60, 1.2, [0.6, 0.72, 1], { soft: 0.5, round: 0.5 }),
      P(0, 60, 110, 8, 1.6, [1, 0.95, 0.85], { soft: 0.3, round: 0.5 }),
    ],
  },
  'gallery-dark': {
    dome: { zenith: [0.004, 0.004, 0.005], horizon: [0.005, 0.005, 0.006], nadir: [0.002, 0.002, 0.002], pow: 0.5 },
    panels: [
      P(-34, 34, 5, 5, 14, [1, 0.96, 0.9], { circle: true, soft: 0.1 }),
      P(8, 40, 5, 5, 16, [1, 1, 1], { circle: true, soft: 0.1 }),
      P(46, 30, 5, 5, 12, [0.95, 0.97, 1], { circle: true, soft: 0.1 }),
      P(-90, 4, 3, 70, 2.2, [1, 0.95, 0.88], { soft: 0.3, round: 0.5 }),
      P(94, 4, 3, 70, 1.8, [0.9, 0.95, 1], { soft: 0.3, round: 0.5 }),
      P(0, 6, 120, 60, 0.1, [1, 1, 1], { soft: 0.9, round: 0.5 }),
    ],
  },
  'glass-studio': {
    dome: { zenith: [0.02, 0.025, 0.035], horizon: [0.03, 0.035, 0.045], nadir: [0.008, 0.009, 0.012], pow: 0.5 },
    panels: [
      P(-40, 28, 34, 26, 7, [1, 0.97, 0.93], { soft: 0.02, round: 0.1 }),
      P(30, 34, 28, 22, 5, [0.9, 0.95, 1], { soft: 0.02, round: 0.1 }),
      P(80, 6, 6, 70, 6, [0.8, 0.92, 1], { soft: 0.03, round: 0.5 }),
      P(-85, 4, 5, 70, 5, [1, 0.9, 0.8], { soft: 0.03, round: 0.5 }),
      P(0, 62, 90, 10, 4, [1, 1, 1], { soft: 0.03, round: 0.5 }),
      P(10, -8, 110, 5, 3, [0.7, 0.88, 1], { soft: 0.03, round: 0.5 }),
      P(0, 6, 150, 60, 0.18, [0.8, 0.9, 1], { soft: 0.9, round: 0.5 }),
      P(180, 14, 80, 30, 4, [1, 0.95, 0.9], { soft: 0.03, round: 0.2 }),
    ],
  },
  'night-street': {
    dome: { zenith: [0.006, 0.008, 0.02], horizon: [0.012, 0.012, 0.03], nadir: [0.004, 0.004, 0.008], pow: 0.5 },
    panels: [
      P(-62, 4, 4, 60, 2.8, [1, 0.15, 0.6], { soft: 0.3, round: 0.5 }),
      P(66, 6, 4, 60, 2.8, [0.12, 0.8, 1], { soft: 0.3, round: 0.5 }),
      P(-24, -22, 70, 4, 1.4, [0.7, 0.2, 1], { soft: 0.3, round: 0.5 }),
      P(120, 10, 6, 70, 2.0, [1, 0.3, 0.7], { soft: 0.3, round: 0.5 }),
      P(0, 55, 80, 5, 0.9, [0.7, 0.8, 1], { soft: 0.3, round: 0.5 }),
    ],
  },
  'neutral-gray': {
    dome: { zenith: [0.62, 0.62, 0.62], horizon: [0.42, 0.42, 0.42], nadir: [0.2, 0.2, 0.2], pow: 0.8 },
    panels: [
      P(-30, 55, 90, 50, 2.2, [1, 1, 1], { soft: 0.5, round: 0.5 }),
      P(120, 25, 80, 30, 1.2, [1, 1, 1], { soft: 0.5, round: 0.5 }),
    ],
  },
};

/** Ids of the procedural environments. */
export const ENV_PRESET_IDS = Object.keys(ENV_PRESETS);

/** Build the emissive scene for a procedural environment preset. */
function buildEnvScene(def) {
  const scene = new THREE.Scene();
  const dome = new THREE.Mesh(
    new THREE.SphereGeometry(60, 48, 24),
    new THREE.ShaderMaterial({
      side: THREE.BackSide, depthWrite: false, vertexShader: DOME_VS, fragmentShader: DOME_FS,
      uniforms: {
        uZenith: { value: new THREE.Vector3(...def.dome.zenith) },
        uHorizon: { value: new THREE.Vector3(...def.dome.horizon) },
        uNadir: { value: new THREE.Vector3(...def.dome.nadir) },
        uPow: { value: def.dome.pow },
      },
    }),
  );
  scene.add(dome);
  for (const p of def.panels) {
    const w = 2 * D * Math.tan((p.w * R2D) / 2), h = 2 * D * Math.tan((p.h * R2D) / 2);
    const mat = new THREE.ShaderMaterial({
      transparent: true, depthWrite: false, side: THREE.DoubleSide, vertexShader: PANEL_VS, fragmentShader: PANEL_FS,
      uniforms: {
        uColor: { value: new THREE.Vector3(...p.color) }, uIntensity: { value: p.intensity },
        uSoft: { value: p.soft * 0.5 * Math.min(w, h) / Math.max(w, h) + 1e-4 },
        uRound: { value: p.round * 0.5 * Math.min(w, h) / Math.max(w, h) },
        uAspect: { value: new THREE.Vector2(w / Math.max(w, h), h / Math.max(w, h)) }, uCircle: { value: p.circle ? 1 : 0 },
      },
    });
    const mesh = new THREE.Mesh(new THREE.PlaneGeometry(w, h), mat);
    const az = p.az * R2D, el = p.el * R2D;
    mesh.position.set(Math.sin(az) * Math.cos(el), Math.sin(el), Math.cos(az) * Math.cos(el)).multiplyScalar(D);
    mesh.lookAt(0, 0, 0);
    scene.add(mesh);
  }
  return scene;
}

const HDR_KEEP = 2;

/** Builds and caches PMREM environment textures (procedural presets and user HDR/EXR files). */
export class EnvironmentManager {
  /** @param {THREE.WebGLRenderer} renderer */
  constructor(renderer) {
    this.pmrem = new THREE.PMREMGenerator(renderer);
    this.cache = new Map();
    this.hdrCache = new Map();
  }

  /**
   * PMREM texture for a procedural preset (cached).
   * @param {string} preset one of ENV_PRESET_IDS
   * @returns {THREE.Texture}
   */
  procedural(preset) {
    const id = ENV_PRESETS[preset] ? preset : 'neutral-gray';
    if (!this.cache.has(id)) {
      const scene = buildEnvScene(ENV_PRESETS[id]);
      this.cache.set(id, this.pmrem.fromScene(scene, 0, 0.1, 200).texture);
      scene.traverse((o) => { o.geometry?.dispose(); o.material?.dispose(); });
    }
    return this.cache.get(id);
  }

  /**
   * Load a .hdr or .exr equirectangular map through PMREM. The load promise is cached per url, the two most
   * recently used maps stay resident, older ones are disposed. A failed load is forgotten and rejects.
   * @param {string} url http or blob URL
   * @param {'hdr'|'exr'|null} [format] required for URLs without a file extension
   * @returns {Promise<THREE.Texture>}
   */
  hdr(url, format) {
    const hit = this.hdrCache.get(url);
    if (hit) {
      this.hdrCache.delete(url);
      this.hdrCache.set(url, hit);
      return hit.promise;
    }
    const entry = { target: null, promise: null };
    entry.promise = this.#loadHdr(url, format).then((target) => {
      entry.target = target;
      while (this.hdrCache.size > HDR_KEEP) {
        const [oldUrl, old] = this.hdrCache.entries().next().value;
        this.hdrCache.delete(oldUrl);
        old.target?.dispose();
      }
      return target.texture;
    }, (err) => {
      this.hdrCache.delete(url);
      throw err;
    });
    this.hdrCache.set(url, entry);
    return entry.promise;
  }

  /** Release every cached environment and the PMREM generator. */
  dispose() {
    for (const tex of this.cache.values()) tex.dispose();
    this.cache.clear();
    for (const e of this.hdrCache.values()) e.target?.dispose();
    this.hdrCache.clear();
    this.pmrem.dispose();
  }

  async #loadHdr(url, format) {
    const fmt = format || (/\.exr(\?|$)/i.test(url) ? 'exr' : 'hdr');
    const loader = fmt === 'exr' ? new EXRLoader() : new HDRLoader();
    const tex = await loader.loadAsync(url);
    tex.mapping = THREE.EquirectangularReflectionMapping;
    try {
      return this.pmrem.fromEquirectangular(tex);
    } finally {
      tex.dispose();
    }
  }
}

const PROBE_SIZE = 24;

/**
 * Diffuse light from the environment, independent of the reflection strength: the environment is projected onto
 * second-order spherical harmonics once per environment texture and drives a LightProbe. The projection is
 * re-evaluated with the environment rotation (cheap: a few thousand samples).
 */
export class EnvironmentLight {
  /**
   * @param {THREE.WebGLRenderer} renderer
   * @param {THREE.Scene} scene
   */
  constructor(renderer, scene) {
    this.renderer = renderer;
    this.probe = new THREE.LightProbe();
    this.probe.intensity = 0;
    scene.add(this.probe);
    this.samples = new WeakMap();
    this.last = null;
  }

  /** Remove the probe from the scene. */
  dispose() {
    this.probe.parent?.remove(this.probe);
    this.probe.dispose?.();
    this.last = null;
  }

  /** Read the environment back as weighted radiance samples (direction, colour, solid-angle weight). */
  #capture(texture) {
    const r = this.renderer;
    const rt = new THREE.WebGLCubeRenderTarget(PROBE_SIZE, { type: THREE.FloatType, format: THREE.RGBAFormat });
    const scene = new THREE.Scene();
    scene.background = texture;
    scene.backgroundBlurriness = 0.35;
    const cam = new THREE.CubeCamera(0.1, 10, rt);
    const prevTarget = r.getRenderTarget();
    cam.update(r, scene);
    const n = PROBE_SIZE * PROBE_SIZE;
    const dirs = new Float32Array(6 * n * 3), rgb = new Float32Array(6 * n * 3), w = new Float32Array(6 * n);
    const buf = new Float32Array(n * 4);
    const ps = 2 / PROBE_SIZE;
    let total = 0;
    for (let f = 0; f < 6; f++) {
      r.readRenderTargetPixels(rt, 0, 0, PROBE_SIZE, PROBE_SIZE, buf, f);
      for (let i = 0; i < n; i++) {
        const c = 1 - ((i % PROBE_SIZE) + 0.5) * ps;
        const row = 1 - (Math.floor(i / PROBE_SIZE) + 0.5) * ps;
        let x, y, z;
        if (f === 0) [x, y, z] = [1, row, c];
        else if (f === 1) [x, y, z] = [-1, row, -c];
        else if (f === 2) [x, y, z] = [-c, 1, -row];
        else if (f === 3) [x, y, z] = [-c, -1, row];
        else if (f === 4) [x, y, z] = [-c, row, 1];
        else [x, y, z] = [c, row, -1];
        const lsq = x * x + y * y + z * z, l = Math.sqrt(lsq);
        const k = f * n + i;
        dirs.set([x / l, y / l, z / l], k * 3);
        rgb.set([buf[i * 4], buf[i * 4 + 1], buf[i * 4 + 2]], k * 3);
        w[k] = 4 / (l * lsq);
        total += w[k];
      }
    }
    for (let k = 0; k < w.length; k++) w[k] *= (4 * Math.PI) / total;
    r.setRenderTarget(prevTarget);
    rt.dispose();
    return { dirs, rgb, w };
  }

  /**
   * @param {THREE.Texture|null} texture environment (PMREM) texture
   * @param {number} rotationDeg environment rotation about Y
   * @param {number} intensity probe intensity
   * @param {boolean} [active] keep the probe in the scene (default: while intensity > 0). The engine passes true for a sequence that
   *   ever uses the environment light, so a keyed value crossing 0 only changes the intensity and never the shader variant of every material.
   */
  update(texture, rotationDeg, intensity, active = intensity > 0) {
    const probe = this.probe;
    probe.intensity = intensity;
    probe.visible = active && !!texture;
    if (!probe.visible) return;
    let s = this.samples.get(texture);
    if (!s) { s = this.#capture(texture); this.samples.set(texture, s); this.last = null; }
    if (this.last && this.last.texture === texture && this.last.rot === rotationDeg) return;
    this.last = { texture, rot: rotationDeg };
    // PMREM lookups use Ry(-rot) on the view direction, so radiance stored at env direction x shows up at Ry(+rot) x.
    const a = rotationDeg * R2D, ca = Math.cos(a), sa = Math.sin(a);
    const basis = [0, 0, 0, 0, 0, 0, 0, 0, 0];
    const dir = new THREE.Vector3();
    const co = probe.sh.coefficients;
    for (const c of co) c.set(0, 0, 0);
    for (let k = 0; k < s.w.length; k++) {
      const x = s.dirs[k * 3], y = s.dirs[k * 3 + 1], z = s.dirs[k * 3 + 2];
      dir.set(ca * x + sa * z, y, -sa * x + ca * z);
      THREE.SphericalHarmonics3.getBasisAt(dir, basis);
      for (let j = 0; j < 9; j++) {
        const wj = basis[j] * s.w[k];
        co[j].x += wj * s.rgb[k * 3];
        co[j].y += wj * s.rgb[k * 3 + 1];
        co[j].z += wj * s.rgb[k * 3 + 2];
      }
    }
  }
}
