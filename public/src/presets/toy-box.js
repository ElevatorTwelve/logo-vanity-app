/**
 * Toy Box: pastel clay letters flip up from the floor.
 * Camera: starts almost top-down, tilts and glides down to a front hold (bezier).
 * Light:  big wraparound softboxes, a gentle overhead key that drifts; env turns slowly.
 * Material: matte pastel clay / rubber on pillow bevels, each part its own soft colour (recolours the logo).
 * Animation: flip-up, each letter hinges up from lying flat with a soft overshoot.
 */
import { holdDistance, timing, colorParts, cycle } from './_helpers.js';

const PALETTE = ['#f59ab0', '#8fd0f2', '#fbd96a', '#9fe0b4', '#c9a6f2', '#ffb27d'];

export default {
  id: 'toy-box',
  name: 'Toy Box',
  description: 'Matte pastel clay, each part recoloured from a soft palette, letters flip up from flat, top-down tilt to front.',
  tags: ['kids', 'soft', 'pastel', 'recolor'],
  build(ctx) {
    const d = holdDistance(ctx, 32, 0.7);
    const T = 6;
    const clay = { base: 'soft-clay', overrides: {} };
    return {
      name: 'Toy Box',
      meta: { fps: 24, duration: T, seed: 41 },
      logo: { depth: 1.5, bevelSize: 0.16, bevelThickness: 0.18, bevelSegments: 10, curveSegments: 28, bevel: { preset: 'pillow', size: 0.16, depth: 0.18, segments: 10 } },
      camera: {
        keyframes: [
          { t: 0, position: [0, d * 0.98, d * 0.34], target: [0, -0.4, 0], fov: 32, roll: 0, interp: 'bezier' },
          { t: 2.4, position: [0.8, d * 0.5, d * 0.88], target: [0, -0.1, 0], fov: 32, roll: 0, interp: 'bezier' },
          { t: T, position: [0, 0.35, d * 0.98], target: [0, 0, 0], fov: 32, roll: 0, interp: 'bezier' },
        ],
        shake: { amount: 0, rotation: 0, frequency: 1, seed: 1 },
        dof: { enabled: false, focusDistance: null, aperture: 0.03 },
      },
      lights: [
        { id: 'sky', type: 'sky', color: '#fff6ee', groundColor: '#9fb0d8', intensity: 0.25, position: [0, 0, 0], target: [0, 0, 0] },
        {
          id: 'key', type: 'area', color: '#fff4e6', intensity: 20, position: [-6, 10, 8], target: [0, 0, 0], size: [10, 8],
          tracks: { position: [{ t: 0, v: [-2, 12, 6], interp: 'smooth' }, { t: T, v: [-7, 8, 12] }] },
        },
        { id: 'fill', type: 'area', color: '#dfeaff', intensity: 1.2, position: [9, 3, 10], target: [0, 0, 0], size: [8, 8] },
      ],
      environment: {
        kind: 'procedural', preset: 'soft-wrap', intensity: 0.3, lightIntensity: 0.25,
        rotationTrack: [{ t: 0, v: 30, interp: 'smooth' }, { t: T, v: -20 }],
      },
      materials: {
        default: { face: clay, bevel: clay, side: clay },
        byPart: colorParts(ctx, { face: clay, bevel: clay, side: clay }, cycle(PALETTE)),
      },
      animation: {
        style: 'flip-up', params: { overshoot: 1.2 },
        ...timing(ctx, { start: 0.4, duration: 1.0, span: 1.8, maxStagger: 0.3 }), order: 'ltr',
      },
      post: {
        toneMapping: 'neutral', exposure: 1.05,
        bloom: { enabled: false, strength: 0, radius: 0.4, threshold: 1.2, knee: 0.5 },
        chromaticAberration: 0, grain: 0.02,
      },
      shadows: { enabled: true, radius: 5 },
    };
  },
};
