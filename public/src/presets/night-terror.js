/**
 * Night Terror: horror title.
 * Camera: handheld creep-in on a slow linear push, drifting off-axis then correcting.
 * Light:  one swaying, stuttering overhead bulb (seeded flicker) over a very dark cold dome; steadies for the hold.
 * Material: oxidised iron, orange-red rust blooms on cold blue-black steel, dark wet patches.
 * Animation: flicker-in, each letter stutters on and off before holding.
 */
import { holdDistance, timing, flickerTrack } from './_helpers.js';

const swing = (T) => {
  const keys = [];
  for (let t = 0; t <= T; t += 0.2) {
    const k = Math.exp(-t / 3);
    keys.push({ t: +t.toFixed(2), v: [Math.sin(t * 1.5) * 9 * k + Math.sin(t * 0.4) * 1.2, 7 + Math.cos(t * 1.5) * 0.8 * k, 6.5], interp: 'linear' });
  }
  return keys;
};

export default {
  id: 'night-terror',
  name: 'Night Terror',
  description: 'Rusted iron lit by a single swinging, flickering bulb in a cold dark room, handheld creep-in, letters flicker on.',
  tags: ['horror', 'dark', 'rust'],
  build(ctx) {
    const d = holdDistance(ctx, 30, 0.68);
    const T = 7;
    return {
      name: 'Night Terror',
      meta: { fps: 24, duration: T, seed: 81 },
      logo: { depth: 1.4, bevelSize: 0.06, bevelThickness: 0.06, bevelSegments: 4, curveSegments: 24, bevel: { preset: 'chamfer', size: 0.07, depth: 0.07, segments: 1 } },
      camera: {
        keyframes: [
          { t: 0, position: [1.2, -0.5, d * 1.3], target: [0, 0.1, 0], fov: 30, roll: 1.5, interp: 'linear' },
          { t: 3.5, position: [0.5, -0.2, d * 1.12], target: [0, 0, 0], fov: 30, roll: 0.5, interp: 'linear' },
          { t: T, position: [0, 0.1, d * 1.0], target: [0, 0, 0], fov: 30, roll: 0, interp: 'linear' },
        ],
        shake: { amount: 0.035, rotation: 0.12, frequency: 2.2, seed: 14 },
        dof: { enabled: true, focusDistance: null, aperture: 0.07 },
      },
      lights: [
        {
          id: 'bulb', type: 'spot', color: '#ffe0b0', intensity: 2800, position: [0, 7, 6.5], target: [0, 0, 0], angle: 30, penumbra: 0.25, castShadow: true,
          tracks: { position: swing(T), intensity: flickerTrack(2800, 0.5, 0, 4.4, 3, 0.07).concat([{ t: T, v: 2900 }]) },
        },
        { id: 'moon', type: 'sky', color: '#5f78a8', groundColor: '#1a1418', intensity: 0.22, position: [0, 0, 0], target: [0, 0, 0] },
        { id: 'cold', type: 'area', color: '#6f8fc8', intensity: 6, position: [8, 2, -7], target: [0, 0, 0], size: [3, 8] },
        { id: 'hold', type: 'area', color: '#9fb2d8', intensity: 0, position: [-4, 3, 12], target: [0, 0, 0], size: [8, 4], tracks: { intensity: [{ t: 3, v: 0, interp: 'smooth' }, { t: 5, v: 3.6 }] } },
      ],
      environment: {
        kind: 'procedural', preset: 'cold-moon', intensity: 0.1, lightIntensity: 0.15,
        rotationTrack: [{ t: 0, v: 160, interp: 'smooth' }, { t: T, v: 100 }],
      },
      materials: {
        default: {
          face: { base: 'cold-rust', overrides: {} },
          bevel: { base: 'cold-rust', overrides: { roughness: 0.5, metalness: 0.8, color: '#e6ecf8' } },
          side: { base: 'cold-rust', overrides: { color: '#9aa4b8' } },
        },
      },
      animation: {
        style: 'flicker-in', params: { rate: 14, mode: 'both', settle: 0.8 },
        ...timing(ctx, { start: 0.6, duration: 3.0, span: 1.6, maxStagger: 0.35 }), order: 'random',
      },
      post: {
        toneMapping: 'agx', exposure: 1.0,
        bloom: { enabled: true, strength: 0.2, radius: 0.5, threshold: 1.0, knee: 0.6 },
        chromaticAberration: 0.12, grain: 0.08,
      },
      shadows: { enabled: true, radius: 1.5 },
    };
  },
};
