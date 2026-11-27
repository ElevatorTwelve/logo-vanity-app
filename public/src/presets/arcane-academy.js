/**
 * Arcane Academy: magical-school fantasy.
 * Camera: slow floating crane, rises on a bezier from low-left then settles centred.
 * Light:  moonlit cold dome plus two warm flickering candle points (seeded flicker) and a soft front glow for the hold.
 * Material: aged gold with a cloudy roughness break-up.
 * Animation: drift-converge, weightless letters tumble slowly and glide together.
 */
import { holdDistance, orbit, timing, flickerTrack } from './_helpers.js';

export default {
  id: 'arcane-academy',
  name: 'Arcane Academy',
  description: 'Aged gold, weightless letters drift together under cold moonlight with warm flickering candle lights, floating crane camera.',
  tags: ['magic', 'fantasy', 'gold'],
  build(ctx) {
    const d = holdDistance(ctx, 28, 0.68);
    const T = 8;
    return {
      name: 'Arcane Academy',
      meta: { fps: 24, duration: T, seed: 71 },
      logo: { depth: 1.3, bevelSize: 0.12, bevelThickness: 0.12, bevelSegments: 8, curveSegments: 28 },
      camera: {
        keyframes: [
          { t: 0, position: orbit(d * 1.18, -22, -2.4), target: [0, 0.6, 0], fov: 28, roll: 1.2, interp: 'bezier' },
          { t: 3.5, position: orbit(d * 1.08, -6, 1.6), target: [0, 0.2, 0], fov: 28, roll: 0.3, interp: 'bezier' },
          { t: T, position: orbit(d * 0.98, 2, 0.5), target: [0, 0, 0], fov: 28, roll: 0, interp: 'bezier' },
        ],
        shake: { amount: 0.003, rotation: 0.012, frequency: 0.45, seed: 12 },
        dof: { enabled: true, focusDistance: null, aperture: 0.06 },
      },
      lights: [
        { id: 'candle-l', type: 'point', color: '#ffae55', intensity: 160, position: [-6.5, -1.5, 6], target: [0, 0, 0], tracks: { intensity: flickerTrack(160, 0.35, 0, T, 5) } },
        { id: 'candle-r', type: 'point', color: '#ff9a45', intensity: 140, position: [6.5, -2, 5], target: [0, 0, 0], tracks: { intensity: flickerTrack(140, 0.4, 0, T, 9) } },
        { id: 'moon', type: 'area', color: '#9fc0ff', intensity: 14, position: [4, 8, -8], target: [0, 0, 0], size: [8, 2] },
        { id: 'glow', type: 'area', color: '#ffe9c8', intensity: 0, position: [0, 3, 12], target: [0, 0, 0], size: [10, 4], tracks: { intensity: [{ t: 3, v: 0, interp: 'smooth' }, { t: 6, v: 2.2 }] } },
      ],
      environment: {
        kind: 'procedural', preset: 'cold-moon', intensity: 0.9,
        rotationTrack: [{ t: 0, v: 40, interp: 'smooth' }, { t: T, v: -30 }],
      },
      materials: {
        default: {
          face: { base: 'aged-gold', overrides: { roughness: 0.36 } },
          bevel: { base: 'aged-gold', overrides: { roughness: 0.16 } },
          side: { base: 'aged-gold', overrides: { roughness: 0.42, color: '#a47b2f' } },
        },
      },
      animation: {
        style: 'drift-converge', params: { radius: 8, depth: 6, tumble: 1.8, bob: 0.5 },
        ...timing(ctx, { start: 0.2, duration: 3.6, span: 1.2, maxStagger: 0.2 }), order: 'center-out',
      },
      post: {
        toneMapping: 'neutral', exposure: 1.0,
        bloom: { enabled: true, strength: 0.4, radius: 0.7, threshold: 0.9, knee: 0.6 },
        chromaticAberration: 0.06, grain: 0.04,
      },
      shadows: { enabled: true, radius: 5 },
    };
  },
};
