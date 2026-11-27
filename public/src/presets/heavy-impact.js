/**
 * Heavy Impact: action-movie title.
 * Camera: hard cuts between three set-ups (wide low, tight side, high angle), then a slow push for the hold; shake on every slam.
 * Light:  cold hard top light plus white strobe flashes timed to the cuts; side light sweeps.
 * Material: brushed steel slabs with darker walls.
 * Animation: slam-in, each part drops in on Z one by one.
 */
import { holdDistance, orbit, timing } from './_helpers.js';

const cut = (t, position, target, fov = 30, roll = 0) => [
  { t, position, target, fov, roll, interp: 'linear' },
  { t: t + 0.02, position, target, fov, roll, interp: 'linear' },
];

export default {
  id: 'heavy-impact',
  name: 'Heavy Impact',
  description: 'Brushed steel slabs slam in on Z one by one with camera shake, hard cuts between angles, cold hard light with strobe flashes.',
  tags: ['action', 'steel', 'cuts', 'trailer'],
  build(ctx) {
    const d = holdDistance(ctx, 30, 0.7);
    const T = 6;
    const flash = (t) => [{ t: t - 0.03, v: 0, interp: 'linear' }, { t, v: 40, interp: 'linear' }, { t: t + 0.25, v: 0 }];
    return {
      name: 'Heavy Impact',
      meta: { fps: 24, duration: T, seed: 161 },
      logo: { depth: 2.2, bevelSize: 0.12, bevelThickness: 0.12, bevelSegments: 1, curveSegments: 24, bevel: { preset: 'chamfer', size: 0.12, depth: 0.12, segments: 1 } },
      camera: {
        keyframes: [
          ...cut(0, orbit(d * 1.2, -24, -2.6), [0, 0.4, 0], 30, -2),
          ...cut(1.5, orbit(d * 0.7, 50, 0.4), [0, 0, 0], 34, 1.5),
          ...cut(2.7, orbit(d * 1.05, -10, 5.2), [0, 0, 0], 30, 0),
          { t: 3.8, position: orbit(d * 1.1, 0, 0.5), target: [0, 0, 0], fov: 30, roll: 0, interp: 'linear', ease: 'smooth' },
          { t: T, position: orbit(d * 0.96, 0, 0.3), target: [0, 0, 0], fov: 30, roll: 0, interp: 'linear' },
        ],
        shake: { amount: 0.004, rotation: 0.02, frequency: 1.0, seed: 19 },
        dof: { enabled: true, focusDistance: null, aperture: 0.05 },
      },
      lights: [
        { id: 'top', type: 'spot', color: '#dbe8ff', intensity: 1800, position: [-4, 13, 12], target: [0, 0, 0], angle: 32, penumbra: 0.5, castShadow: true },
        { id: 'strobe', type: 'area', color: '#ffffff', intensity: 0, position: [0, 3, 12], target: [0, 0, 0], size: [14, 5], tracks: { intensity: [...flash(0.5), ...flash(1.52), ...flash(2.72)] } },
        { id: 'side', type: 'area', color: '#ffd9a8', intensity: 6, position: [-12, 1, 6], target: [0, 0, 0], size: [2, 8], tracks: { position: [{ t: 0, v: [-12, 1, 6], interp: 'smooth' }, { t: T, v: [-12, 1, 12] }] } },
      ],
      environment: {
        kind: 'procedural', preset: 'concrete-cold', intensity: 1.0,
        rotationTrack: [{ t: 0, v: 0, interp: 'smooth' }, { t: T, v: 50 }],
      },
      materials: {
        default: {
          face: { base: 'brushed-steel', overrides: { roughness: 0.38 } },
          bevel: { base: 'chrome', overrides: { roughness: 0.12, color: '#d4d9e0' } },
          side: { base: 'brushed-steel', overrides: { roughness: 0.42, color: '#80868f' } },
        },
      },
      animation: {
        style: 'slam-in', params: { distance: 18, rebound: 0.5, shake: 1.0 },
        ...timing(ctx, { start: 0.3, duration: 0.7, span: 2.4, maxStagger: 0.45 }), order: 'ltr',
      },
      post: {
        toneMapping: 'neutral', exposure: 1.0,
        bloom: { enabled: true, strength: 0.25, radius: 0.5, threshold: 1.0, knee: 0.6 },
        chromaticAberration: 0.12, grain: 0.06,
      },
      shadows: { enabled: true, radius: 3 },
    };
  },
};
