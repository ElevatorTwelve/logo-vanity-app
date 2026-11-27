/**
 * Blockbuster Trailer: loud chrome title.
 * Camera: fast aggressive push with a whip-roll, small pull-back settle, then a slow creep.
 * Light:  anamorphic horizontal strips (teal and amber) sweeping vertically through the chrome, hot back rim.
 * Material: mirror chrome with a faintly tinted bevel.
 * Animation: assemble-fly-in with a white flash as each part locks.
 */
import { holdDistance, timing, sweep } from './_helpers.js';

export default {
  id: 'blockbuster-trailer',
  name: 'Blockbuster Trailer',
  description: 'Mirror chrome, aggressive push with whip settle, anamorphic-style horizontal light strips sweeping the letters.',
  tags: ['action', 'chrome', 'trailer', 'cinematic'],
  build(ctx) {
    const d = holdDistance(ctx, 30, 0.7);
    const T = 6;
    return {
      name: 'Blockbuster Trailer',
      meta: { fps: 24, duration: T, seed: 101 },
      logo: { depth: 1.6, bevelSize: 0.12, bevelThickness: 0.1, bevelSegments: 1, curveSegments: 28, bevel: { preset: 'step', size: 0.12, depth: 0.1, segments: 1 } },
      camera: {
        keyframes: [
          { t: 0, position: [1.5, 0.8, d * 2.1], target: [0, 0, 0], fov: 30, roll: 7, interp: 'linear', ease: 'out-expo' },
          { t: 1.9, position: [0, 0.2, d * 0.84], target: [0, 0, 0], fov: 30, roll: -1.2, interp: 'linear', ease: 'out-back' },
          { t: 2.6, position: [0, 0.3, d * 1.0], target: [0, 0, 0], fov: 30, roll: 0, interp: 'linear', ease: 'smooth' },
          { t: T, position: [0, 0.2, d * 0.95], target: [0, 0, 0], fov: 30, roll: 0, interp: 'linear' },
        ],
        shake: { amount: 0.008, rotation: 0.04, frequency: 1.4, seed: 17 },
        dof: { enabled: true, focusDistance: null, aperture: 0.05 },
      },
      lights: [
        sweep({ id: 'strip-teal', color: '#5fd6ff', size: [16, 0.5], from: [0, -5, 11], to: [0, 5, 11], t0: 1.6, t1: 4.0, peak: 40 }),
        sweep({ id: 'strip-amber', color: '#ffb061', size: [16, 0.5], from: [0, 5, 11], to: [0, -4, 11], t0: 2.8, t1: 5.4, peak: 40 }),
        { id: 'rim', type: 'area', color: '#ffc58a', intensity: 14, position: [0, 4, -10], target: [0, 0, 0], size: [12, 1.6] },
        { id: 'key', type: 'area', color: '#e6efff', intensity: 3, position: [-5, 4, 13], target: [0, 0, 0], size: [9, 3] },
      ],
      environment: {
        kind: 'procedural', preset: 'anamorphic', intensity: 1.0,
        rotationTrack: [{ t: 0, v: -20, interp: 'smooth' }, { t: T, v: 25 }],
      },
      materials: {
        default: {
          face: { base: 'chrome', overrides: { roughness: 0.06, color: '#eef1f6' } },
          bevel: { base: 'chrome', overrides: { roughness: 0.03, color: '#f6e8d8' } },
          side: { base: 'chrome', overrides: { roughness: 0.12, color: '#b9bfc9' } },
        },
      },
      animation: {
        style: 'assemble-fly-in', params: { radius: 22, spin: 2.6, overshoot: 1.4, flash: 0.9, fade: 0.15 },
        ...timing(ctx, { start: 0.1, duration: 1.5, span: 0.7, maxStagger: 0.12 }), order: 'ltr',
      },
      post: {
        toneMapping: 'neutral', exposure: 1.15,
        bloom: { enabled: true, strength: 0.5, radius: 0.85, threshold: 0.9, knee: 0.6 },
        chromaticAberration: 0.3, grain: 0.05,
      },
      shadows: { enabled: true, radius: 4 },
    };
  },
};
