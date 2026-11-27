/**
 * Countdown Gold: New-Year's-Eve broadcast title.
 * Camera: nearly frontal long lens, very slightly low, slow push-in with a small settle to the right.
 * Light:  split by direction so colours never mix on one facet: warm cream key from upper right, saturated magenta from low left and below, one cream glint raking the top facets.
 * Material: fine satin gold, magenta-tinted side walls.
 * Bevel: Deco Ridge, three crisp stairs round every outline and a wide hipped chamfer (collapses to a ridge on fat strokes).
 * Animation: digits rise into place in a quick left-to-right count.
 */
import { holdDistance, timing, sweep } from './_helpers.js';

export default {
  id: 'countdown-gold',
  name: 'Countdown Gold',
  description: 'New-Year broadcast gold: deep Deco Ridge extrusion, brushed gold faces, magenta rim and side tint, slow push-in, glints raking the ridges.',
  tags: ['gold', 'broadcast', 'celebration', 'deco', 'magenta'],
  build(ctx) {
    const d = holdDistance(ctx, 18, 0.7);
    const T = 8;
    return {
      name: 'Countdown Gold',
      meta: { fps: 24, duration: T, seed: 2027 },
      logo: {
        depth: 1.1, bevelSize: 0.34, bevelThickness: 0.3, bevelSegments: 1, curveSegments: 28,
        bevel: { preset: 'deco-ridge', size: 0.34, depth: 0.3, segments: 1 },
      },
      camera: {
        keyframes: [
          { t: 0, position: [-0.6, -0.9, d * 1.12], target: [0, 0, 0], fov: 18, roll: 0, interp: 'bezier' },
          { t: 4, position: [0.5, -0.9, d * 1.03], target: [0, 0, 0], fov: 18, roll: 0, interp: 'bezier' },
          { t: T, position: [0.9, -0.8, d * 0.97], target: [0, 0, 0], fov: 18, roll: 0, interp: 'bezier' },
        ],
        shake: { amount: 0.002, rotation: 0.006, frequency: 0.5, seed: 7 },
        dof: { enabled: false, focusDistance: null, aperture: 0.03 },
      },
      lights: [
        {
          id: 'key', type: 'area', color: '#fff0cc', intensity: 26, position: [14, 9, 5], target: [0, 0, 0], size: [6, 4],
          tracks: { intensity: [{ t: 0, v: 12, interp: 'smooth' }, { t: 3, v: 26 }] },
        },
        { id: 'rim', type: 'area', color: '#f01fe0', intensity: 14, position: [-13, -3, 3], target: [0, 0, 0], size: [4, 7] },
        { id: 'under', type: 'area', color: '#f01fe0', intensity: 9, position: [2, -12, 8], target: [0, 0, 0], size: [10, 3] },
        sweep({ id: 'glint', color: '#fff0d2', size: [1.2, 9], from: [4, 8, 8], to: [16, 9, 4], t0: 1.4, t1: 6.6, peak: 20 }),
      ],
      environment: {
        kind: 'procedural', preset: 'studio-softbox', intensity: 0.35,
        rotationTrack: [{ t: 0, v: -20, interp: 'smooth' }, { t: T, v: 20 }],
      },
      materials: {
        default: {
          face: { base: 'satin-gold-fine', overrides: { color: '#e2bf72', metalness: 0.9 } },
          bevel: { base: 'satin-gold-fine', overrides: { color: '#e6c680', metalness: 0.8, roughness: 0.45 } },
          side: { base: 'satin-gold-fine', overrides: { color: '#c01878', roughness: 0.45 } },
          cut: { base: 'cut-metal', overrides: { color: '#2a1624' } },
        },
      },
      animation: {
        style: 'rise-from-below', params: { distance: 6, tilt: 0.3, ease: 'out-expo', fade: 0.3 },
        ...timing(ctx, { start: 0.3, duration: 1.8, span: 1.5, maxStagger: 0.3 }), order: 'ltr',
      },
      post: {
        toneMapping: 'neutral', exposure: 1.0,
        bloom: { enabled: true, strength: 0.18, radius: 0.5, threshold: 1.1, knee: 0.6 },
        chromaticAberration: 0.04, grain: 0.03,
      },
      shadows: { enabled: true, radius: 4 },
    };
  },
};
