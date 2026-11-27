/**
 * Neon Noir: glowing neon-tube letters on dark glass.
 * Camera: slow lateral dolly (bezier) from the left, drifting to a centred hold.
 * Light:  magenta and cyan strips and spots sliding past; night-street dome rotating through the glass reflections.
 * Material: black glass faces and walls, emissive tube bevels tinted from each part's own hue (recolours to a neon version of the logo colours).
 * Animation: flicker-in, tubes buzz on one after another and surge as they strike.
 */
import { holdDistance, timing, recolor, sweep } from './_helpers.js';

export default {
  id: 'neon-noir',
  name: 'Neon Noir',
  description: 'Emissive neon tubes on black glass, neon hues taken from the logo colours, sequential flicker-on, bloom, slow lateral dolly.',
  tags: ['neon', 'night', 'glow', 'recolor'],
  build(ctx) {
    const d = holdDistance(ctx, 30, 0.68);
    const T = 7;
    const glass = { base: 'black-glass', overrides: {} };
    const tube = { base: 'emissive-neon', overrides: { emissiveIntensity: 2.8, roughness: 0.2, color: '#0a0d12' } };
    const neon = (part) => recolor(part.color, 1, 0.5, 0.52);
    const byPart = {};
    for (const part of ctx.parts) byPart[part.id] = { bevel: { base: tube.base, overrides: { ...tube.overrides, emissive: neon(part) } } };
    return {
      name: 'Neon Noir',
      meta: { fps: 24, duration: T, seed: 91 },
      logo: { depth: 1.1, bevelSize: 0.12, bevelThickness: 0.12, bevelSegments: 10, curveSegments: 28 },
      camera: {
        keyframes: [
          { t: 0, position: [-5.5, 0.4, d * 1.12], target: [-0.4, 0, 0], fov: 30, roll: 0, interp: 'bezier' },
          { t: 3.8, position: [-2.2, 0.2, d * 1.05], target: [-0.1, 0, 0], fov: 30, roll: 0, interp: 'bezier' },
          { t: T, position: [0.8, 0.1, d * 1.0], target: [0, 0, 0], fov: 30, roll: 0, interp: 'bezier' },
        ],
        shake: { amount: 0.002, rotation: 0.01, frequency: 0.6, seed: 2 },
        dof: { enabled: true, focusDistance: null, aperture: 0.05 },
      },
      lights: [
        sweep({ id: 'magenta', color: '#ff2a9a', size: [1.6, 8], from: [-11, 1, 8], to: [6, 1, 9], t0: 0.5, t1: 6.5, peak: 14 }),
        sweep({ id: 'cyan', color: '#2ad8ff', size: [1.6, 8], from: [11, 1, 8], to: [-6, 1, 9], t0: 0.5, t1: 6.5, peak: 14 }),
        { id: 'top', type: 'area', color: '#cfd8ff', intensity: 1.2, position: [0, 7, 9], target: [0, 0, 0], size: [10, 2] },
      ],
      environment: {
        kind: 'procedural', preset: 'night-street', intensity: 1.0,
        rotationTrack: [{ t: 0, v: -50, interp: 'smooth' }, { t: T, v: 40 }],
      },
      materials: { default: { face: glass, bevel: tube, side: glass }, byPart },
      animation: {
        style: 'flicker-in', params: { rate: 18, mode: 'emissive', dim: 0.04, surge: 1.9, settle: 0.7 },
        ...timing(ctx, { start: 0.5, duration: 1.6, span: 2.6, maxStagger: 0.5 }), order: 'ltr',
      },
      post: {
        toneMapping: 'agx', exposure: 1.05,
        bloom: { enabled: true, strength: 1.4, radius: 0.8, threshold: 0.3, knee: 0.7 },
        chromaticAberration: 0.15, grain: 0.05,
      },
      shadows: { enabled: true, radius: 4 },
      emission: { enabled: true, quality: 'medium', strength: 1 },
    };
  },
};
