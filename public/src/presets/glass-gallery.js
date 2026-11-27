/**
 * Glass Gallery: museum installation.
 * Camera: slow dolly in with a little crane, settles centred.
 * Light:  total darkness, then four museum spots switch on one by one (tight tracks); the dome keeps only pin-point reflections.
 * Material: clear refractive glass faces and bevels over black glass walls.
 * Animation: spin-lock, each part turns a slow full rotation and locks.
 */
import { holdDistance, orbit, timing, switchOn } from './_helpers.js';

export default {
  id: 'glass-gallery',
  name: 'Glass Gallery',
  description: 'Refractive clear glass letters with dispersive bevels and black glass walls, museum spot lights turn on one by one, slow dolly.',
  tags: ['glass', 'museum', 'minimal', 'luxury'],
  build(ctx) {
    const d = holdDistance(ctx, 28, 0.68);
    const T = 7;
    const w = ctx.width;
    const spot = (id, x, aim, t, i, c) => ({
      id, type: 'spot', color: c, intensity: 0, position: [x, 9, 12], target: [aim * w, 0, 0], angle: 17, penumbra: 0.8, castShadow: i === 0,
      tracks: { intensity: switchOn(t, 520), position: [{ t: 0, v: [x, 9, 12], interp: 'smooth' }, { t: T, v: [x * 0.85, 9, 13] }] },
    });
    return {
      name: 'Glass Gallery',
      meta: { fps: 24, duration: T, seed: 201 },
      logo: { depth: 1.0, bevelSize: 0.1, bevelThickness: 0.1, bevelSegments: 8, curveSegments: 28 },
      camera: {
        keyframes: [
          { t: 0, position: orbit(d * 1.2, 8, -0.8), target: [0, 0, 0], fov: 28, roll: 0, interp: 'bezier' },
          { t: 3.5, position: orbit(d * 1.08, 3, 0.2), target: [0, 0, 0], fov: 28, roll: 0, interp: 'bezier' },
          { t: T, position: orbit(d * 0.98, 0, 0.4), target: [0, 0, 0], fov: 28, roll: 0, interp: 'bezier' },
        ],
        shake: { amount: 0, rotation: 0, frequency: 1, seed: 1 },
        dof: { enabled: true, focusDistance: null, aperture: 0.04 },
      },
      lights: [
        spot('spot-1', -10, -0.32, 0.8, 0, '#fff3e0'),
        spot('spot-2', -4, -0.1, 1.8, 1, '#ffffff'),
        spot('spot-3', 4, 0.12, 2.8, 2, '#fff8ee'),
        spot('spot-4', 10, 0.34, 3.8, 3, '#e8f0ff'),
        { id: 'wash', type: 'area', color: '#dfe8ff', intensity: 0, position: [0, 3, 13], target: [0, 0, 0], size: [10, 4], tracks: { intensity: [{ t: 4, v: 0, interp: 'smooth' }, { t: 5.5, v: 1.0 }] } },
      ],
      environment: {
        kind: 'procedural', preset: 'glass-studio', intensity: 1.1,
        rotationTrack: [{ t: 0, v: -20, interp: 'smooth' }, { t: T, v: 25 }],
      },
      materials: {
        default: {
          face: { base: 'clear-glass', overrides: { color: '#a9d8e6' } },
          bevel: { base: 'clear-glass', overrides: { color: '#c8ecf5', glass: { opacity: 0.3, thickness: 1.6, dispersion: 0.05, edge: 1.4, edgePower: 2 } } },
          side: { base: 'black-glass', overrides: {} },
        },
      },
      animation: {
        style: 'spin-lock', params: { turns: 1, overshoot: 0.5, pop: 0.6, fade: 0.25 },
        ...timing(ctx, { start: 0.5, duration: 2.2, span: 1.4, maxStagger: 0.25 }), order: 'ltr',
      },
      post: {
        toneMapping: 'agx', exposure: 1.1,
        bloom: { enabled: true, strength: 0.25, radius: 0.6, threshold: 0.9, knee: 0.7 },
        chromaticAberration: 0.04, grain: 0.04,
      },
      shadows: { enabled: true, radius: 5 },
    };
  },
};
