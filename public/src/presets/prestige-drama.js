/**
 * Prestige Drama: restrained awards-season title.
 * Camera: nearly still, a slow lateral track left to right.
 * Light:  one very large soft source from camera-left that drifts a little; faint thin rim.
 * Material: lacquered black with a crisp pearl-chrome bevel line.
 * Animation: tracking-in, letter-spacing relaxes while the letters fade up.
 */
import { holdDistance } from './_helpers.js';

export default {
  id: 'prestige-drama',
  name: 'Prestige Drama',
  description: 'Matte black letters with pearl edges, one huge soft source, almost still slow lateral track.',
  tags: ['minimal', 'drama', 'luxury', 'dark'],
  build(ctx) {
    const d = holdDistance(ctx, 24, 0.64);
    const T = 8;
    return {
      name: 'Prestige Drama',
      meta: { fps: 24, duration: T, seed: 111 },
      logo: { depth: 0.9, bevelSize: 0.06, bevelThickness: 0.06, bevelSegments: 8, curveSegments: 32 },
      camera: {
        keyframes: [
          { t: 0, position: [-1.6, 0.1, d * 1.03], target: [-0.3, 0, 0], fov: 24, roll: 0, interp: 'bezier' },
          { t: 4, position: [0, 0.05, d * 1.0], target: [0, 0, 0], fov: 24, roll: 0, interp: 'bezier' },
          { t: T, position: [1.0, 0, d * 0.98], target: [0.1, 0, 0], fov: 24, roll: 0, interp: 'bezier' },
        ],
        shake: { amount: 0, rotation: 0, frequency: 1, seed: 1 },
        dof: { enabled: true, focusDistance: null, aperture: 0.03 },
      },
      lights: [
        {
          id: 'soft', type: 'area', color: '#fff6ea', intensity: 12, position: [-9, 5, 11], target: [0, 0, 0], size: [14, 16],
          tracks: { position: [{ t: 0, v: [-11, 4, 10], interp: 'smooth' }, { t: T, v: [-6, 6, 13] }], intensity: [{ t: 0, v: 1.5, interp: 'smooth' }, { t: 3, v: 12, interp: 'smooth' }, { t: T, v: 11 }] },
        },
        { id: 'rim', type: 'area', color: '#cfdcff', intensity: 14, position: [6, 3, -8], target: [0, 0, 0], size: [10, 0.6] },
      ],
      environment: {
        kind: 'procedural', preset: 'single-softbox', intensity: 0.7,
        rotationTrack: [{ t: 0, v: 15, interp: 'smooth' }, { t: T, v: -15 }],
      },
      materials: {
        default: {
          face: { base: 'black-matte', overrides: { color: '#16161a', roughness: 0.16, clearcoat: 0.7, clearcoatRoughness: 0.18, sheen: 0 } },
          bevel: { base: 'chrome', overrides: { color: '#f6efe4', roughness: 0.05 } },
          side: { base: 'black-matte', overrides: { color: '#0a0a0c', roughness: 0.3, clearcoat: 0.5 } },
        },
      },
      animation: { style: 'tracking-in', params: { spread: 0.9, drift: 0.3, fade: 0.7 }, start: 0.4, duration: 3.6, stagger: 0, order: 'ltr' },
      post: {
        toneMapping: 'agx', exposure: 1.1,
        bloom: { enabled: true, strength: 0.15, radius: 0.5, threshold: 1.0, knee: 0.6 },
        chromaticAberration: 0.04, grain: 0.05,
      },
      shadows: { enabled: true, radius: 6 },
    };
  },
};
