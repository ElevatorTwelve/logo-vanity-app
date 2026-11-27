/**
 * Shatter Steel: fractured shards fly in and lock into steel letters.
 * Camera: bezier orbit from a hard three-quarter side view round to front, soft handheld.
 * Light:  cold blue rim spots, white key softbox, a late glint strip; cold strip dome rotating behind.
 * Material: brushed steel faces, mirror chrome bevel on the letter outline only, dark "cut metal" fracture faces.
 * Animation: Voronoi shards per letter tumble in and settle exactly at rest (carved from the final mesh, so the swap to the whole letter is invisible).
 */
import { holdDistance, orbit, timing, sweep } from './_helpers.js';

export default {
  id: 'shatter-steel',
  name: 'Shatter Steel',
  description: 'Voronoi shards converge into brushed-steel letters with chrome bevels, cold rim lights, orbiting camera.',
  tags: ['shatter', 'steel', 'cold', 'cinematic', 'action'],
  build(ctx) {
    const d = holdDistance(ctx, 32, 0.7);
    const T = 7;
    return {
      name: 'Shatter Steel',
      meta: { fps: 24, duration: T, seed: 5 },
      logo: { depth: 1.3, bevelSize: 0.1, bevelThickness: 0.1, bevelSegments: 7, curveSegments: 24 },
      camera: {
        keyframes: [
          { t: 0, position: orbit(d * 1.08, 62, 2.4), target: [0, 0, 0], fov: 32, roll: -1.5, interp: 'bezier' },
          { t: 2.8, position: orbit(d * 1.04, 30, 1.5), target: [0, 0, 0], fov: 32, roll: -0.5, interp: 'bezier' },
          { t: 5, position: orbit(d, 8, 0.6), target: [0, 0, 0], fov: 32, roll: 0, interp: 'bezier' },
          { t: T, position: orbit(d * 0.97, 0, 0.3), target: [0, 0, 0], fov: 32, roll: 0, interp: 'bezier' },
        ],
        shake: { amount: 0.006, rotation: 0.03, frequency: 1.1, seed: 9 },
        dof: { enabled: true, focusDistance: null, aperture: 0.05 },
      },
      lights: [
        { id: 'key', type: 'area', color: '#f2f6ff', intensity: 4, position: [-6, 7, 13], target: [0, 0, 0], size: [9, 4] },
        { id: 'rim-l', type: 'spot', color: '#6fb0ff', intensity: 3200, position: [-13, 4, -8], target: [0, 0, 0], angle: 30, penumbra: 0.9, castShadow: true },
        { id: 'rim-r', type: 'spot', color: '#9cd8ff', intensity: 3600, position: [13, 5, -8], target: [0, 0, 0], angle: 30, penumbra: 0.9, castShadow: true },
        sweep({ id: 'glint', size: [1.2, 8], from: [10, 4, 9], to: [-10, 4, 9], t0: 3.4, t1: 6.6, peak: 22 }),
      ],
      environment: {
        kind: 'procedural', preset: 'cold-steel', intensity: 1.0,
        rotationTrack: [{ t: 0, v: 70, interp: 'smooth' }, { t: T, v: -20 }],
      },
      materials: {
        default: {
          face: { base: 'brushed-steel', overrides: { roughness: 0.32 } },
          bevel: { base: 'chrome', overrides: { roughness: 0.05, color: '#dfe6f0' } },
          side: { base: 'brushed-steel', overrides: { roughness: 0.3, color: '#8d939c' } },
          cut: { base: 'cut-metal', overrides: { color: '#1d2026' } },
        },
      },
      animation: {
        style: 'shatter-assemble', params: { count: 16, radius: 9, tumble: 6, delaySpread: 0.4 },
        ...timing(ctx, { start: 0.1, duration: 2.6, span: 1.0, maxStagger: 0.14 }), order: 'ltr',
      },
      post: {
        toneMapping: 'neutral', exposure: 1.0,
        bloom: { enabled: true, strength: 0.26, radius: 0.5, threshold: 1.0, knee: 0.5 },
        chromaticAberration: 0.1, grain: 0.03,
      },
      shadows: { enabled: true, radius: 4 },
    };
  },
};
