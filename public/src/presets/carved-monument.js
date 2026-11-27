/**
 * Carved Monument: stone relief lit by a rising sun.
 * Camera: low-angle crane up from below the letters to a level front hold (bezier).
 * Light:  warm raking sun that climbs from the horizon and whitens, cool sky fill; sunrise dome swings round with it.
 * Material: weathered stone with layered grain, chisel marks, clustered irregular pitting and worn pale coved bevels.
 * Animation: extrude-grow, letters grow out of the wall, one after another.
 */
import { holdDistance, timing } from './_helpers.js';

export default {
  id: 'carved-monument',
  name: 'Carved Monument',
  description: 'Carved stone letters grow out of the wall under a rising sun, low-angle crane up.',
  tags: ['epic', 'stone', 'documentary', 'sunrise'],
  build(ctx) {
    const d = holdDistance(ctx, 30, 0.68);
    const T = 8;
    return {
      name: 'Carved Monument',
      meta: { fps: 24, duration: T, seed: 141 },
      logo: { depth: 2.0, bevelSize: 0.08, bevelThickness: 0.08, bevelSegments: 8, curveSegments: 24, uvScale: 0.18, bevel: { preset: 'cove', size: 0.08, depth: 0.08, segments: 8 } },
      camera: {
        keyframes: [
          { t: 0, position: [-2.4, -4.2, d * 1.05], target: [0, 1.6, 0], fov: 30, roll: 0, interp: 'bezier' },
          { t: 3.8, position: [-1.0, -1.8, d * 1.0], target: [0, 0.6, 0], fov: 30, roll: 0, interp: 'bezier' },
          { t: T, position: [0.5, 0.4, d * 0.95], target: [0, 0, 0], fov: 30, roll: 0, interp: 'bezier' },
        ],
        shake: { amount: 0.002, rotation: 0.01, frequency: 0.4, seed: 21 },
        dof: { enabled: true, focusDistance: null, aperture: 0.04 },
      },
      lights: [
        {
          id: 'sun', type: 'spot', color: '#ffd3a6', intensity: 1400, position: [-20, 0.5, 6], target: [0, 0, 0], angle: 26, penumbra: 0.35, castShadow: true,
          tracks: {
            position: [{ t: 0, v: [-20, 0.5, 6], interp: 'bezier' }, { t: 4, v: [-17, 4, 8], interp: 'bezier' }, { t: T, v: [-13, 8, 11] }],
            color: [{ t: 0, v: '#ffd3a6', interp: 'smooth' }, { t: T, v: '#fff6ea' }],
            intensity: [{ t: 0, v: 900, interp: 'smooth' }, { t: 4, v: 1700, interp: 'smooth' }, { t: T, v: 2600 }],
          },
        },
        { id: 'sky', type: 'area', color: '#dfe6ff', intensity: 0.9, position: [7, 4, 12], target: [0, 0, 0], size: [8, 6] },
      ],
      environment: {
        kind: 'procedural', preset: 'overcast', intensity: 0.3,
        rotationTrack: [{ t: 0, v: 40, interp: 'smooth' }, { t: T, v: -15 }],
      },
      materials: {
        default: {
          face: { base: 'weathered-stone', overrides: { color: '#e4e1da' } },
          bevel: { base: 'weathered-stone', overrides: { color: '#fbf6ea', roughness: 0.62, bumpScale: 1.2 } },
          side: { base: 'weathered-stone', overrides: { color: '#b9b6b0', bumpScale: 4 } },
        },
      },
      animation: {
        style: 'extrude-grow', params: { from: 0.03 },
        ...timing(ctx, { start: 0.6, duration: 2.6, span: 1.6, maxStagger: 0.3 }), order: 'center-out',
      },
      post: {
        toneMapping: 'neutral', exposure: 1.0,
        bloom: { enabled: true, strength: 0.18, radius: 0.5, threshold: 1.1, knee: 0.6 },
        chromaticAberration: 0, grain: 0.05,
      },
      shadows: { enabled: true, radius: 3 },
    };
  },
};
