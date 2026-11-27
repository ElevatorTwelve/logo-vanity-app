/**
 * Clean Documentary: understated corporate / documentary title.
 * Camera: gentle bezier orbit of a few degrees with a slow push.
 * Light:  big soft neutral key window, overcast dome, faint cool fill; no drama.
 * Material: off-white glazed ceramic.
 * Animation: slow-reveal, parts fade up together with a hair of scale.
 */
import { holdDistance, orbit } from './_helpers.js';

export default {
  id: 'clean-documentary',
  name: 'Clean Documentary',
  description: 'Off-white ceramic letters, soft neutral light, slow reveal and a gentle orbit; understated and corporate.',
  tags: ['minimal', 'corporate', 'documentary', 'soft'],
  build(ctx) {
    const d = holdDistance(ctx, 28, 0.66);
    const T = 6;
    return {
      name: 'Clean Documentary',
      meta: { fps: 24, duration: T, seed: 181 },
      logo: { depth: 0.9, bevelSize: 0.08, bevelThickness: 0.08, bevelSegments: 8, curveSegments: 32 },
      camera: {
        keyframes: [
          { t: 0, position: orbit(d * 1.06, -14, 0.9), target: [0, 0, 0], fov: 28, roll: 0, interp: 'bezier' },
          { t: 3, position: orbit(d * 1.02, -5, 0.6), target: [0, 0, 0], fov: 28, roll: 0, interp: 'bezier' },
          { t: T, position: orbit(d * 0.98, 4, 0.3), target: [0, 0, 0], fov: 28, roll: 0, interp: 'bezier' },
        ],
        shake: { amount: 0, rotation: 0, frequency: 1, seed: 1 },
        dof: { enabled: false, focusDistance: null, aperture: 0.03 },
      },
      lights: [
        {
          id: 'window', type: 'area', color: '#fff8f0', intensity: 5, position: [-8, 6, 11], target: [0, 0, 0], size: [10, 8],
          tracks: { position: [{ t: 0, v: [-10, 5, 10], interp: 'smooth' }, { t: T, v: [-6, 7, 12] }] },
        },
        { id: 'fill', type: 'area', color: '#dfe8f8', intensity: 1.8, position: [9, 1, 10], target: [0, 0, 0], size: [8, 8] },
      ],
      environment: {
        kind: 'procedural', preset: 'overcast', intensity: 1.0,
        rotationTrack: [{ t: 0, v: -12, interp: 'smooth' }, { t: T, v: 12 }],
      },
      materials: {
        default: {
          face: { base: 'ceramic', overrides: {} },
          bevel: { base: 'ceramic', overrides: { roughness: 0.18 } },
          side: { base: 'ceramic', overrides: { color: '#d4cfc4' } },
        },
      },
      animation: { style: 'slow-reveal', params: { fade: 0.8, drift: 0.3, startScale: 0.99 }, start: 0.2, duration: 3.2, stagger: 0, order: 'ltr' },
      post: {
        toneMapping: 'neutral', exposure: 1.0,
        bloom: { enabled: false, strength: 0, radius: 0.4, threshold: 1.2, knee: 0.5 },
        chromaticAberration: 0, grain: 0.02,
      },
      shadows: { enabled: true, radius: 8 },
    };
  },
};
