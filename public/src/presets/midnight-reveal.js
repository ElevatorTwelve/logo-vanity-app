/**
 * Midnight Reveal: near-black glass and chrome revealed by one slow softbox sweep.
 * Camera: almost static, a barely perceptible lateral creep.
 * Light:  single tall softbox sweeping left to right plus a thin cool edge strip; strip dome rotates and fades up.
 * Material: deep black glass faces (tight clearcoat highlights only), chrome bevels.
 * Animation: gentle fade and settle (slow-reveal).
 */
import { holdDistance, sweep } from './_helpers.js';

export default {
  id: 'midnight-reveal',
  name: 'Midnight Reveal',
  description: 'Black glass with chrome bevels, one slow softbox sweep, almost static camera creep.',
  tags: ['dark', 'glass', 'minimal', 'luxury'],
  build(ctx) {
    const d = holdDistance(ctx, 26, 0.66);
    const T = 8;
    return {
      name: 'Midnight Reveal',
      meta: { fps: 24, duration: T, seed: 21 },
      logo: { depth: 1.2, bevelSize: 0.09, bevelThickness: 0.09, bevelSegments: 8, curveSegments: 28, bevel: { preset: 'chamfer', size: 0.13, depth: 0.12, segments: 1 } },
      camera: {
        keyframes: [
          { t: 0, position: [0.5, 0.25, d * 1.02], target: [0, 0, 0], fov: 26, roll: 0, interp: 'linear', ease: 'smooth' },
          { t: 4, position: [0.05, 0.15, d * 1.0], target: [0, 0, 0], fov: 26, roll: 0, interp: 'linear' },
          { t: T, position: [-0.45, 0.05, d * 0.97], target: [0, 0, 0], fov: 26, roll: 0, interp: 'linear' },
        ],
        shake: { amount: 0.002, rotation: 0.01, frequency: 0.5, seed: 4 },
        dof: { enabled: true, focusDistance: null, aperture: 0.04 },
      },
      lights: [
        sweep({ id: 'sweep', color: '#f4f7ff', size: [2.6, 10], from: [-12, 2.5, 10], to: [12, 2, 10], t0: 0.8, t1: 7.2, peak: 120 }),
        { id: 'edge', type: 'area', color: '#7fa4ff', intensity: 30, position: [0, 6, -9], target: [0, 0, 0], size: [12, 0.8] },
        { id: 'hold', type: 'area', color: '#dfe8ff', intensity: 0, position: [-5, 4, 12], target: [0, 0, 0], size: [8, 3], tracks: { intensity: [{ t: 4.5, v: 0, interp: 'smooth' }, { t: 6.2, v: 14 }] } },
      ],
      environment: {
        kind: 'procedural', preset: 'dark-strips', intensity: 0.9,
        rotationTrack: [{ t: 0, v: 20, interp: 'smooth' }, { t: T, v: -25 }],
        intensityTrack: [{ t: 0, v: 0.1, interp: 'smooth' }, { t: 4, v: 1.2, interp: 'smooth' }, { t: T, v: 1.0 }],
      },
      materials: {
        default: {
          face: { base: 'black-glass' },
          bevel: { base: 'chrome', overrides: { roughness: 0.05, color: '#e4e8f0' } },
          side: { base: 'black-glass' },
        },
      },
      animation: { style: 'slow-reveal', params: { fade: 0.75, drift: 0.6, startScale: 0.985 }, start: 0.3, duration: 4.6, stagger: 0, order: 'ltr' },
      post: {
        toneMapping: 'agx', exposure: 1.45,
        bloom: { enabled: true, strength: 0.35, radius: 0.7, threshold: 0.9, knee: 0.7 },
        chromaticAberration: 0.06, grain: 0.04,
      },
      shadows: { enabled: true, radius: 4 },
    };
  },
};
