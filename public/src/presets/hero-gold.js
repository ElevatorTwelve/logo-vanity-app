/**
 * Hero Gold: superhero-studio epic.
 * Camera: slow bezier push-in from a low-left three-quarter view to dead centre, tiny handheld.
 * Light:  warm hard key spot sweeping across, cold rim strip, travelling white glint, rotating strip-light dome.
 * Material: polished gold bevels, brushed gold faces, darker satin side walls (no cream blow-out at grazing angles).
 * Animation: whole parts glide in from depth with a slight yaw (unit-arrive).
 */
import { holdDistance, timing, sweep } from './_helpers.js';

export default {
  id: 'hero-gold',
  name: 'Hero Gold',
  description: 'Polished gold with brushed faces, dark strip-light studio, slow bezier push-in, key-light sweep.',
  tags: ['epic', 'gold', 'cinematic', 'luxury'],
  build(ctx) {
    const d = holdDistance(ctx, 30, 0.68);
    const T = 8;
    return {
      name: 'Hero Gold',
      meta: { fps: 24, duration: T, seed: 11 },
      logo: { depth: 1.5, bevelSize: 0.11, bevelThickness: 0.11, bevelSegments: 8, curveSegments: 28 },
      camera: {
        keyframes: [
          { t: 0, position: [-3.4, 0.9, d * 1.1], target: [0, 0, 0], fov: 30, roll: 0.6, interp: 'bezier' },
          { t: 3.6, position: [-1.4, 1.0, d * 1.0], target: [0, 0.05, 0], fov: 30, roll: 0.2, interp: 'bezier' },
          { t: T, position: [0.7, 0.35, d * 0.9], target: [0, 0, 0], fov: 30, roll: 0, interp: 'bezier' },
        ],
        shake: { amount: 0.004, rotation: 0.02, frequency: 0.7, seed: 3 },
        dof: { enabled: true, focusDistance: null, aperture: 0.06 },
      },
      lights: [
        {
          id: 'key', type: 'spot', color: '#ffe2b8', intensity: 900, position: [-14, 9, 16], target: [0, 0, 0],
          angle: 34, penumbra: 0.85, castShadow: true,
          tracks: { position: [{ t: 0, v: [-14, 9, 16], interp: 'bezier' }, { t: 4, v: [-2, 11, 18], interp: 'bezier' }, { t: T, v: [13, 8, 15] }], intensity: [{ t: 0, v: 700, interp: 'smooth' }, { t: 3, v: 1100, interp: 'smooth' }, { t: T, v: 800 }] },
        },
        { id: 'rim', type: 'area', color: '#9fb6ff', intensity: 30, position: [7, 6, -9], target: [0, 0, 0], size: [10, 1.4] },
        sweep({ id: 'glint', color: '#fff1d6', size: [2.2, 9], from: [-13, 1, 11], to: [13, 1, 11], t0: 1.2, t1: 6.2, peak: 18 }),
      ],
      environment: {
        kind: 'procedural', preset: 'dark-strips', intensity: 1.0,
        rotationTrack: [{ t: 0, v: -42, interp: 'smooth' }, { t: T, v: 38 }],
      },
      materials: {
        default: {
          face: { base: 'brushed-gold', overrides: { roughness: 0.3 } },
          bevel: { base: 'polished-gold', overrides: { roughness: 0.1 } },
          side: { base: 'polished-gold', overrides: { roughness: 0.24, color: '#dba236', envMapIntensity: 0.55 } },
          cut: { base: 'cut-metal', overrides: { color: '#2a2216' } },
        },
      },
      animation: { style: 'unit-arrive', params: { distance: 9, startScale: 0.92, yaw: 0.18 }, ...timing(ctx, { start: 0.2, duration: 2.4, span: 0.0 }), order: 'ltr' },
      post: {
        toneMapping: 'neutral', exposure: 1.0,
        bloom: { enabled: true, strength: 0.3, radius: 0.55, threshold: 1.1, knee: 0.6 },
        chromaticAberration: 0.1, grain: 0.03,
      },
      shadows: { enabled: true, radius: 5 },
    };
  },
};
