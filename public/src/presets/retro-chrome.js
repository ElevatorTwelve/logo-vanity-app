/**
 * Retro Chrome: 80s airbrush chrome.
 * Camera: dead-straight push-in down the axis, wide lens.
 * Light:  magenta and cyan side strips; the sunset dome with banded horizon rotates so the gradient rolls across the chrome.
 * Material: mirror chrome faces and bevels, slightly tinted walls.
 * Animation: slice-wipe, each part slides in sideways with a skew and locks.
 */
import { holdDistance, timing } from './_helpers.js';

export default {
  id: 'retro-chrome',
  name: 'Retro Chrome',
  description: 'Mirror chrome reflecting a banded sunset dome, magenta and cyan strips, slice-wipe reveal, straight push-in.',
  tags: ['retro', 'chrome', 'synthwave', 'sci-fi'],
  build(ctx) {
    const d = holdDistance(ctx, 40, 0.7);
    const T = 6;
    return {
      name: 'Retro Chrome',
      meta: { fps: 24, duration: T, seed: 171 },
      logo: { depth: 1.4, bevelSize: 0.14, bevelThickness: 0.14, bevelSegments: 1, curveSegments: 28, bevel: { preset: 'chamfer', size: 0.14, depth: 0.14, segments: 1 } },
      camera: {
        keyframes: [
          { t: 0, position: [0, 0.2, d * 1.3], target: [0, 0, 0], fov: 40, roll: 0, interp: 'linear', ease: 'smooth' },
          { t: 3.5, position: [0, 0.2, d * 1.08], target: [0, 0, 0], fov: 40, roll: 0, interp: 'linear' },
          { t: T, position: [0, 0.2, d * 0.97], target: [0, 0, 0], fov: 40, roll: 0, interp: 'linear' },
        ],
        shake: { amount: 0, rotation: 0, frequency: 1, seed: 1 },
        dof: { enabled: false, focusDistance: null, aperture: 0.03 },
      },
      lights: [
        { id: 'magenta', type: 'area', color: '#ff3aa8', intensity: 10, position: [-10, 2, 8], target: [0, 0, 0], size: [2, 9], tracks: { position: [{ t: 0, v: [-10, 4, 8], interp: 'smooth' }, { t: T, v: [-10, -2, 8] }] } },
        { id: 'cyan', type: 'area', color: '#35dcff', intensity: 10, position: [10, 2, 8], target: [0, 0, 0], size: [2, 9], tracks: { position: [{ t: 0, v: [10, -4, 8], interp: 'smooth' }, { t: T, v: [10, 3, 8] }] } },
        { id: 'front', type: 'area', color: '#ffe0f0', intensity: 2, position: [0, 2, 14], target: [0, 0, 0], size: [10, 3] },
      ],
      environment: {
        kind: 'procedural', preset: 'retro-sunset', intensity: 1.0,
        rotationTrack: [{ t: 0, v: -60, interp: 'smooth' }, { t: T, v: 25 }],
      },
      materials: {
        default: {
          face: { base: 'chrome', overrides: { roughness: 0.05 } },
          bevel: { base: 'chrome', overrides: { roughness: 0.03 } },
          side: { base: 'chrome', overrides: { roughness: 0.1, color: '#c9b9e6' } },
        },
      },
      animation: {
        style: 'slice-wipe', params: { dx: 16, dz: -3, skew: 0.5, ease: 'out-expo' },
        ...timing(ctx, { start: 0.3, duration: 1.4, span: 1.4, maxStagger: 0.25 }), order: 'ltr',
      },
      post: {
        toneMapping: 'neutral', exposure: 1.0,
        bloom: { enabled: true, strength: 0.45, radius: 0.8, threshold: 0.9, knee: 0.6 },
        chromaticAberration: 0.2, grain: 0.04,
      },
      shadows: { enabled: true, radius: 4 },
    };
  },
};
