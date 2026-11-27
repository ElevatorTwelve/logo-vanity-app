/**
 * Molten Forge: glowing lava-metal letters rise and cool to dark iron.
 * Camera: bezier crane down from a high three-quarter view to a level front hold.
 * Light:  heat-orange underlights that fade out while cold blue-white rim light comes up; forge dome dims.
 * Material: cracked molten face (emissive map) cooling to near black, forged-iron bevels and walls.
 * Animation: rise-from-below with the emissive glow cooling over time (heatFrom/heatTo/heatTime).
 */
import { holdDistance, orbit, timing } from './_helpers.js';

export default {
  id: 'molten-forge',
  name: 'Molten Forge',
  description: 'Glowing molten letters rise from below and cool to dark forged iron, heat-orange light fading to cold rim light.',
  tags: ['action', 'fire', 'heat', 'epic'],
  build(ctx) {
    const d = holdDistance(ctx, 30, 0.7);
    const T = 7;
    return {
      name: 'Molten Forge',
      meta: { fps: 24, duration: T, seed: 131 },
      logo: { depth: 1.6, bevelSize: 0.12, bevelThickness: 0.12, bevelSegments: 6, curveSegments: 24 },
      camera: {
        keyframes: [
          { t: 0, position: orbit(d * 1.12, 26, 3.4), target: [0, -0.4, 0], fov: 30, roll: 0.8, interp: 'bezier' },
          { t: 3.4, position: orbit(d * 1.04, 10, 1.4), target: [0, 0, 0], fov: 30, roll: 0.2, interp: 'bezier' },
          { t: T, position: orbit(d * 0.97, 0, 0.3), target: [0, 0, 0], fov: 30, roll: 0, interp: 'bezier' },
        ],
        shake: { amount: 0.004, rotation: 0.02, frequency: 0.8, seed: 6 },
        dof: { enabled: true, focusDistance: null, aperture: 0.05 },
      },
      lights: [
        {
          id: 'heat', type: 'area', color: '#ff6a1a', intensity: 22, position: [0, -6, 8], target: [0, 0, 0], size: [14, 3],
          tracks: { intensity: [{ t: 0, v: 22, interp: 'smooth' }, { t: 4.5, v: 4, interp: 'smooth' }, { t: T, v: 2 }], color: [{ t: 0, v: '#ff6a1a', interp: 'smooth' }, { t: 5, v: '#ff9a52' }] },
        },
        {
          id: 'rim', type: 'area', color: '#9fc2ff', intensity: 4, position: [-8, 5, -7], target: [0, 0, 0], size: [2, 9],
          tracks: { intensity: [{ t: 0, v: 3, interp: 'smooth' }, { t: 4, v: 16, interp: 'smooth' }, { t: T, v: 16 }] },
        },
        {
          id: 'key', type: 'spot', color: '#dfe8ff', intensity: 0, position: [8, 8, 14], target: [0, 0, 0], angle: 32, penumbra: 0.9, castShadow: true,
          tracks: { intensity: [{ t: 2, v: 0, interp: 'smooth' }, { t: 5, v: 800 }] },
        },
      ],
      environment: {
        kind: 'procedural', preset: 'heat-forge', intensity: 1.0,
        rotationTrack: [{ t: 0, v: 0, interp: 'smooth' }, { t: T, v: 60 }],
        intensityTrack: [{ t: 0, v: 1.4, interp: 'smooth' }, { t: 5, v: 0.8 }],
      },
      materials: {
        default: {
          face: { base: 'molten', overrides: { roughness: 0.42, metalness: 0.45, emissiveIntensity: 3.2 } },
          bevel: { base: 'forged-iron', overrides: { roughness: 0.3, color: '#5a5c63' } },
          side: { base: 'forged-iron', overrides: {} },
        },
      },
      animation: {
        style: 'rise-from-below', params: { distance: 7, tilt: 0.5, heatFrom: 1, heatTo: 0.3, heatTime: 4.2 },
        ...timing(ctx, { start: 0.3, duration: 2.2, span: 1.0, maxStagger: 0.18 }), order: 'ltr',
      },
      post: {
        toneMapping: 'agx', exposure: 1.1,
        bloom: { enabled: true, strength: 0.5, radius: 0.7, threshold: 0.9, knee: 0.7 },
        chromaticAberration: 0.08, grain: 0.05,
      },
      shadows: { enabled: true, radius: 4 },
    };
  },
};
