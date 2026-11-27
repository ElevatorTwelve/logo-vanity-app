/**
 * Crimson Epic: ancient-war epic.
 * Camera: low hero angle with bezier rise, impact shake on every slam, settles frontal.
 * Light:  hard dusty warm key from high left, deep red rim lights left and right that swell after the impacts.
 * Material: dark beaten bronze with hammered dents and brighter worn bevels; crushed blacks.
 * Animation: drop-impact, heavy letters crash down one by one with a short bounce.
 */
import { holdDistance, timing } from './_helpers.js';

export default {
  id: 'crimson-epic',
  name: 'Crimson Epic',
  description: 'Beaten bronze, hard dusty key and deep red rim light, heavy letters drop with camera shake, low hero angle.',
  tags: ['epic', 'war', 'bronze', 'action'],
  build(ctx) {
    const d = holdDistance(ctx, 30, 0.7);
    const T = 7;
    return {
      name: 'Crimson Epic',
      meta: { fps: 24, duration: T, seed: 61 },
      logo: { depth: 1.9, bevelSize: 0.1, bevelThickness: 0.1, bevelSegments: 6, curveSegments: 24 },
      camera: {
        keyframes: [
          { t: 0, position: [-2.6, -3.4, d * 1.08], target: [0, 1.0, 0], fov: 30, roll: -1.6, interp: 'bezier' },
          { t: 3.2, position: [-0.9, -1.8, d * 1.0], target: [0, 0.4, 0], fov: 30, roll: -0.5, interp: 'bezier' },
          { t: T, position: [0.6, -0.6, d * 0.93], target: [0, 0, 0], fov: 30, roll: 0, interp: 'bezier' },
        ],
        shake: { amount: 0.006, rotation: 0.03, frequency: 0.9, seed: 8 },
        dof: { enabled: true, focusDistance: null, aperture: 0.05 },
      },
      lights: [
        {
          id: 'key', type: 'spot', color: '#ffd9a6', intensity: 2600, position: [-12, 10, 15], target: [0, 0, 0], angle: 22, penumbra: 0.08, castShadow: true,
          tracks: { intensity: [{ t: 0, v: 700, interp: 'smooth' }, { t: 2.5, v: 2600, interp: 'smooth' }, { t: T, v: 2300 }] },
        },
        {
          id: 'rim-red-l', type: 'area', color: '#e0100c', intensity: 14, position: [-9, 3, -8], target: [0, 0, 0], size: [2, 9],
          tracks: { intensity: [{ t: 0, v: 2, interp: 'smooth' }, { t: 3, v: 34, interp: 'smooth' }, { t: T, v: 30 }] },
        },
        {
          id: 'rim-red-r', type: 'area', color: '#e81a10', intensity: 14, position: [9, 3, -8], target: [0, 0, 0], size: [2, 9],
          tracks: { intensity: [{ t: 0, v: 2, interp: 'smooth' }, { t: 3.4, v: 28, interp: 'smooth' }, { t: T, v: 24 }] },
        },
        { id: 'fill', type: 'area', color: '#ffd9b0', intensity: 0.12, position: [6, 1, 13], target: [0, 0, 0], size: [8, 4] },
      ],
      environment: {
        kind: 'procedural', preset: 'cold-moon', intensity: 0.12,
        rotationTrack: [{ t: 0, v: -25, interp: 'smooth' }, { t: T, v: 25 }],
      },
      materials: {
        default: {
          face: { base: 'beaten-bronze', overrides: { roughness: 0.36, color: '#6e4d2e', bumpScale: 0.7 } },
          bevel: { base: 'beaten-bronze', overrides: { roughness: 0.2, bumpScale: 0.1, color: '#b98650' } },
          side: { base: 'beaten-bronze', overrides: { roughness: 0.5, color: '#3d2a18' } },
        },
      },
      animation: {
        style: 'drop-impact', params: { height: 11, restitution: 0.2, bounces: 2, shake: 0.9 },
        ...timing(ctx, { start: 0.5, duration: 1.7, span: 1.6, maxStagger: 0.45 }), order: 'ltr',
      },
      post: {
        toneMapping: 'agx', exposure: 0.95,
        bloom: { enabled: true, strength: 0.2, radius: 0.5, threshold: 1.0, knee: 0.6 },
        chromaticAberration: 0.1, grain: 0.05,
      },
      shadows: { enabled: true, radius: 3 },
    };
  },
};
