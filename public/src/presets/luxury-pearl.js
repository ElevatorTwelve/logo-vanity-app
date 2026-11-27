/**
 * Luxury Pearl: beauty / fashion title.
 * Camera: gentle turntable-style orbit from the left, decelerating onto the front.
 * Light:  soft wraparound panels warm and cool, a slow moving highlight panel; the soft dome turns with the orbit.
 * Material: iridescent pearl faces, polished rose-gold bevels and walls.
 * Animation: drift-converge in a small radius, letters float into place like petals.
 */
import { holdDistance, orbit, timing, sweep } from './_helpers.js';

export default {
  id: 'luxury-pearl',
  name: 'Luxury Pearl',
  description: 'Pearlescent faces with rose-gold edges, soft wraparound light, gentle turntable orbit, letters float into place.',
  tags: ['luxury', 'beauty', 'soft', 'fashion'],
  build(ctx) {
    const d = holdDistance(ctx, 28, 0.68);
    const T = 8;
    return {
      name: 'Luxury Pearl',
      meta: { fps: 24, duration: T, seed: 151 },
      logo: { depth: 1.2, bevelSize: 0.14, bevelThickness: 0.14, bevelSegments: 10, curveSegments: 32 },
      camera: {
        keyframes: [
          { t: 0, position: orbit(d * 1.08, -38, 0.8), target: [0, 0, 0], fov: 28, roll: 0, interp: 'bezier' },
          { t: 3.5, position: orbit(d * 1.04, -16, 0.9), target: [0, 0, 0], fov: 28, roll: 0, interp: 'bezier' },
          { t: T, position: orbit(d * 0.98, 0, 0.3), target: [0, 0, 0], fov: 28, roll: 0, interp: 'bezier' },
        ],
        shake: { amount: 0, rotation: 0, frequency: 1, seed: 1 },
        dof: { enabled: true, focusDistance: null, aperture: 0.04 },
      },
      lights: [
        { id: 'key', type: 'area', color: '#fff0e4', intensity: 5, position: [-8, 5, 11], target: [0, 0, 0], size: [9, 7] },
        { id: 'fill', type: 'area', color: '#e4ecff', intensity: 2.6, position: [9, 2, 10], target: [0, 0, 0], size: [7, 7] },
        sweep({ id: 'glow', color: '#ffeef2', size: [4, 7], from: [-12, 2, 9], to: [12, 3, 9], t0: 1.5, t1: 7.0, peak: 12 }),
      ],
      environment: {
        kind: 'procedural', preset: 'soft-wrap', intensity: 0.75,
        rotationTrack: [{ t: 0, v: -50, interp: 'smooth' }, { t: T, v: 30 }],
      },
      materials: {
        default: {
          face: { base: 'pearlescent', overrides: { roughness: 0.2 } },
          bevel: { base: 'rose-gold', overrides: {} },
          side: { base: 'rose-gold', overrides: { roughness: 0.28, color: '#c98474', envMapIntensity: 0.8 } },
        },
      },
      animation: {
        style: 'drift-converge', params: { radius: 3.2, depth: 2.2, tumble: 0.7, bob: 0.2, ease: 'smoother', fade: 0.45 },
        ...timing(ctx, { start: 0.3, duration: 3.2, span: 1.2, maxStagger: 0.2 }), order: 'ltr',
      },
      post: {
        toneMapping: 'neutral', exposure: 1.05,
        bloom: { enabled: true, strength: 0.25, radius: 0.6, threshold: 1.0, knee: 0.6 },
        chromaticAberration: 0.04, grain: 0.02,
      },
      shadows: { enabled: true, radius: 6 },
    };
  },
};
