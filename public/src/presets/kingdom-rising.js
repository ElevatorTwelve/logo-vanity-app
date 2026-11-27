/**
 * Kingdom Rising: high-fantasy title.
 * Camera: sweeping bezier crane and arc from low left, over the top of the letters, down to a centred hold.
 * Light:  huge warm back light (god-ray feel through bloom) swelling as the letters rise, soft cool front fill for the hold.
 * Material: bronze with verdigris patina.
 * Animation: rise-from-below, heavy letters lift out of the ground one after another.
 */
import { holdDistance, orbit, timing } from './_helpers.js';

export default {
  id: 'kingdom-rising',
  name: 'Kingdom Rising',
  description: 'Patinated bronze letters rise from below against a strong warm back light with bloom, sweeping crane arc.',
  tags: ['fantasy', 'epic', 'bronze', 'backlit'],
  build(ctx) {
    const d = holdDistance(ctx, 30, 0.68);
    const T = 8;
    return {
      name: 'Kingdom Rising',
      meta: { fps: 24, duration: T, seed: 191 },
      logo: { depth: 1.8, bevelSize: 0.16, bevelThickness: 0.12, bevelSegments: 1, curveSegments: 28, bevel: { preset: 'double-step', size: 0.16, depth: 0.12, segments: 1 } },
      camera: {
        keyframes: [
          { t: 0, position: orbit(d * 1.2, -40, -3.2), target: [0, 0.8, 0], fov: 30, roll: 2, interp: 'bezier' },
          { t: 3.2, position: orbit(d * 1.1, -14, 2.2), target: [0, 0.2, 0], fov: 30, roll: 0.5, interp: 'bezier' },
          { t: 5.6, position: orbit(d * 1.02, 10, 1.4), target: [0, 0, 0], fov: 30, roll: 0, interp: 'bezier' },
          { t: T, position: orbit(d * 0.97, 0, 0.4), target: [0, 0, 0], fov: 30, roll: 0, interp: 'bezier' },
        ],
        shake: { amount: 0.003, rotation: 0.015, frequency: 0.5, seed: 23 },
        dof: { enabled: true, focusDistance: null, aperture: 0.05 },
      },
      lights: [
        {
          id: 'backlight', type: 'area', color: '#ffc27a', intensity: 12, position: [0, 3, -12], target: [0, 0, 0], size: [18, 7],
          tracks: { intensity: [{ t: 0, v: 5, interp: 'smooth' }, { t: 4, v: 34, interp: 'smooth' }, { t: T, v: 26 }], position: [{ t: 0, v: [-6, 2, -12], interp: 'smooth' }, { t: T, v: [4, 4, -12] }] },
        },
        { id: 'front', type: 'area', color: '#cfdcff', intensity: 0, position: [-5, 3, 13], target: [0, 0, 0], size: [10, 5], tracks: { intensity: [{ t: 2, v: 0.4, interp: 'smooth' }, { t: 5.5, v: 3 }] } },
        { id: 'key', type: 'spot', color: '#ffe0b0', intensity: 700, position: [8, 9, 14], target: [0, 0, 0], angle: 32, penumbra: 0.9, castShadow: true },
      ],
      environment: {
        kind: 'procedural', preset: 'golden-hour', intensity: 1.0,
        rotationTrack: [{ t: 0, v: -30, interp: 'smooth' }, { t: T, v: 20 }],
      },
      materials: {
        default: {
          face: { base: 'bronze-patina', overrides: {} },
          bevel: { base: 'bronze-patina', overrides: { roughness: 0.55 } },
          side: { base: 'bronze-patina', overrides: {} },
        },
      },
      animation: {
        style: 'rise-from-below', params: { distance: 8, tilt: 0.35 },
        ...timing(ctx, { start: 0.4, duration: 2.4, span: 1.6, maxStagger: 0.3 }), order: 'center-out',
      },
      post: {
        toneMapping: 'neutral', exposure: 1.0,
        bloom: { enabled: true, strength: 0.7, radius: 0.9, threshold: 0.8, knee: 0.7 },
        chromaticAberration: 0.08, grain: 0.04,
      },
      shadows: { enabled: true, radius: 4 },
    };
  },
};
