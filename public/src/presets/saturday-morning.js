/**
 * Saturday Morning: kids' show open.
 * Camera: playful bezier arc swinging from low-left up and over to a straight-on hold.
 * Light:  bright soft studio, big warm key panel plus cool fill, a soft highlight that bounces across.
 * Material: glossy candy plastic, every part a different bright colour (recolours the logo).
 * Animation: pop-bounce, letters spring in one after another with overshoot.
 */
import { holdDistance, orbit, timing, sweep, colorParts, cycle } from './_helpers.js';

const PALETTE = ['#ff3d5a', '#ffb000', '#27d66b', '#2aa7ff', '#a35cff', '#ff7a1c'];

export default {
  id: 'saturday-morning',
  name: 'Saturday Morning',
  description: 'Glossy candy plastic, each part recoloured from a bright palette, pop-bounce letters, soft bright studio, playful arc camera.',
  tags: ['kids', 'playful', 'bright', 'recolor'],
  build(ctx) {
    const d = holdDistance(ctx, 34, 0.72);
    const T = 6;
    const candy = { base: 'candy-plastic', overrides: { roughness: 0.18, clearcoat: 1, clearcoatRoughness: 0.04, sheen: 0.2 } };
    return {
      name: 'Saturday Morning',
      meta: { fps: 24, duration: T, seed: 31 },
      logo: { depth: 1.7, bevelSize: 0.22, bevelThickness: 0.24, bevelSegments: 10, curveSegments: 28, bevel: { preset: 'pillow', size: 0.22, depth: 0.24, segments: 10 } },
      camera: {
        keyframes: [
          { t: 0, position: orbit(d * 1.12, -34, -1.4), target: [0, 0.2, 0], fov: 34, roll: -2.5, interp: 'bezier' },
          { t: 2.2, position: orbit(d * 1.04, 12, 1.6), target: [0, 0, 0], fov: 34, roll: 1, interp: 'bezier' },
          { t: 4.2, position: orbit(d * 1.0, -5, 0.8), target: [0, 0, 0], fov: 34, roll: 0, interp: 'bezier' },
          { t: T, position: orbit(d * 0.97, 0, 0.3), target: [0, 0, 0], fov: 34, roll: 0, interp: 'bezier' },
        ],
        shake: { amount: 0, rotation: 0, frequency: 1, seed: 1 },
        dof: { enabled: false, focusDistance: null, aperture: 0.03 },
      },
      lights: [
        { id: 'key', type: 'area', color: '#fff3e0', intensity: 7, position: [-7, 8, 13], target: [0, 0, 0], size: [10, 6] },
        { id: 'fill', type: 'area', color: '#cfe3ff', intensity: 3, position: [9, 1, 12], target: [0, 0, 0], size: [6, 8] },
        sweep({ id: 'bounce', color: '#ffffff', size: [3, 8], from: [-12, 1, 10], to: [12, 3, 10], t0: 1.5, t1: 5.2, peak: 16 }),
      ],
      environment: {
        kind: 'procedural', preset: 'studio-softbox', intensity: 1.0,
        rotationTrack: [{ t: 0, v: -30, interp: 'smooth' }, { t: T, v: 20 }],
      },
      materials: {
        default: { face: candy, bevel: candy, side: candy },
        byPart: colorParts(ctx, { face: candy, bevel: candy, side: candy }, cycle(PALETTE)),
      },
      animation: {
        style: 'pop-bounce', params: { overshoot: 2.6, hop: 1.0, wobble: 0.14 },
        ...timing(ctx, { start: 0.3, duration: 0.95, span: 1.7, maxStagger: 0.3 }), order: 'ltr',
      },
      post: {
        toneMapping: 'neutral', exposure: 1.0,
        bloom: { enabled: true, strength: 0.15, radius: 0.4, threshold: 1.1, knee: 0.5 },
        chromaticAberration: 0, grain: 0,
      },
      shadows: { enabled: true, radius: 6 },
    };
  },
};
