/**
 * Stadium Fly-Through: sports-broadcast open.
 * Camera: fast whip in from low left, sweeping up to a front hold, then a short push before the letters leave.
 * Light:  hard white key, team-colour strip lights on both sides, strobing glints; bright studio dome for the chrome.
 * Material: mirror chrome faces, team-red step risers, navy side walls.
 * Animation: tracking-z, letters fly in from behind the camera; the exit flies them back past the lens.
 */
import { holdDistance, timing, sweep } from './_helpers.js';

export default {
  id: 'stadium-fly-through',
  name: 'Stadium Fly-Through',
  description: 'Sports open: chrome step-bevel letters fly in from behind camera and out past it again, team-colour strips, fast whip camera.',
  tags: ['sports', 'chrome', 'broadcast', 'energetic', 'exit'],
  build(ctx) {
    const d = holdDistance(ctx, 32, 0.7);
    const T = 6;
    return {
      name: 'Stadium Fly-Through',
      meta: { fps: 30, duration: T, seed: 77 },
      logo: { depth: 1.7, bevelSize: 0.1, bevelThickness: 0.12, bevelSegments: 1, curveSegments: 24, bevel: { preset: 'step', size: 0.1, depth: 0.12, segments: 1 } },
      camera: {
        keyframes: [
          { t: 0, position: [-6.5, -2.4, d * 0.9], target: [0, 0, 0], fov: 32, roll: -3, interp: 'bezier' },
          { t: 1.6, position: [-1.2, -0.8, d * 1.0], target: [0, 0, 0], fov: 32, roll: -0.6, interp: 'bezier' },
          { t: 3.6, position: [0.4, -0.3, d * 0.92], target: [0, 0, 0], fov: 32, roll: 0, interp: 'bezier' },
          { t: T, position: [1.2, -0.2, d * 0.9], target: [0, 0, 0], fov: 32, roll: 0, interp: 'linear' },
        ],
        shake: { amount: 0.01, rotation: 0.04, frequency: 1.2, seed: 3 },
        dof: { enabled: false, focusDistance: null, aperture: 0.03 },
      },
      lights: [
        { id: 'key', type: 'spot', color: '#ffffff', intensity: 1500, position: [-9, 10, 16], target: [0, 0, 0], angle: 36, penumbra: 0.6, castShadow: true },
        { id: 'red', type: 'area', color: '#ff2a3c', intensity: 34, position: [-10, -1, 4], target: [0, 0, 0], size: [2.5, 10] },
        { id: 'blue', type: 'area', color: '#2f6bff', intensity: 38, position: [10, 1, 3], target: [0, 0, 0], size: [2.5, 10] },
        { id: 'front', type: 'area', color: '#e8f0ff', intensity: 3.5, position: [-2, 3, 18], target: [0, 0, 0], size: [16, 6] },
        sweep({ id: 'strobe', color: '#ffffff', size: [1.6, 9], from: [-13, 2, 10], to: [13, 2, 10], t0: 1.0, t1: 3.2, peak: 40 }),
        sweep({ id: 'strobe2', color: '#bcd4ff', size: [1.4, 9], from: [14, 0, 9], to: [-12, 0, 9], t0: 3.0, t1: 4.6, peak: 26 }),
      ],
      environment: {
        kind: 'procedural', preset: 'studio-softbox', intensity: 0.85,
        rotationTrack: [{ t: 0, v: -60, interp: 'smooth' }, { t: T, v: 50 }],
      },
      materials: {
        default: {
          face: { base: 'chrome', overrides: { roughness: 0.14, color: '#f2f5fa' } },
          bevel: { base: 'candy-plastic', overrides: { color: '#b30b1c', roughness: 0.3, emissive: '#b30b1c', emissiveIntensity: 0.05 } },
          side: { base: 'chrome', overrides: { roughness: 0.22, color: '#27489e' } },
        },
      },
      animation: {
        style: 'tracking-z', params: { spread: 1.4, ease: 'out-quart', fade: 0.3, tumble: 0.3 },
        ...timing(ctx, { start: 0.25, duration: 1.3, span: 0.8, maxStagger: 0.2 }), order: 'ltr',
        exit: { enabled: true, style: 'tracking-z', start: 4.7, duration: 1.1, stagger: 0.1, order: 'ltr', params: { spread: 1.0, ease: 'in-quart', fade: 0.3, tumble: 0.2 } },
      },
      post: {
        toneMapping: 'agx', exposure: 1.0,
        bloom: { enabled: true, strength: 0.3, radius: 0.5, threshold: 1.0, knee: 0.5 },
        chromaticAberration: 0.15, grain: 0.03,
      },
      shadows: { enabled: true, radius: 3 },
    };
  },
};
