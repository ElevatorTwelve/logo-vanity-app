/**
 * Venetian Noir: detective-film title behind window blinds.
 * Camera: slow lateral dolly, slightly high, drifting back as the light settles.
 * Light:  one volumetric spot through a blinds gobo whose angle drifts, cold edge strip behind; the logo catches the slats.
 * Material: dark gunmetal, half-metal faces so the slats print on them, polished edge.
 * Animation: slice-wipe, each letter slides in from the side like a shadow crossing the room.
 */
import { holdDistance, timing } from './_helpers.js';

export default {
  id: 'venetian-noir',
  name: 'Venetian Noir',
  description: 'Window-blind gobo with volumetric shafts raking across dark gunmetal letters, drifting slats, moody dolly.',
  tags: ['gobo', 'volumetric', 'noir', 'dark', 'moody'],
  build(ctx) {
    const d = holdDistance(ctx, 30, 0.68);
    const T = 8;
    return {
      name: 'Venetian Noir',
      meta: { fps: 24, duration: T, seed: 613 },
      logo: { depth: 1.2, bevelSize: 0.08, bevelThickness: 0.08, bevelSegments: 5, curveSegments: 28, bevel: { preset: 'chamfer', size: 0.07, depth: 0.07, segments: 1 } },
      camera: {
        keyframes: [
          { t: 0, position: [-3.2, 1.5, d * 1.06], target: [0, 0, 0], fov: 30, roll: 0, interp: 'bezier' },
          { t: 4, position: [-0.8, 1.1, d * 1.0], target: [0, 0, 0], fov: 30, roll: 0, interp: 'bezier' },
          { t: T, position: [1.8, 0.7, d * 0.96], target: [0, 0, 0], fov: 30, roll: 0, interp: 'bezier' },
        ],
        shake: { amount: 0.002, rotation: 0.008, frequency: 0.4, seed: 5 },
        dof: { enabled: false, focusDistance: null, aperture: 0.04 },
      },
      lights: [
        {
          id: 'blinds', type: 'spot', color: '#ffe6c0', intensity: 7500, position: [-11, 8, 13], target: [0, 0, 0], angle: 28, penumbra: 0.35, castShadow: true,
          gobo: { enabled: true, pattern: 'blinds', scale: 1.15, rotation: -12, softness: 0.12, seed: 4 },
          volumetric: { enabled: true, density: 0.08, falloff: 0.4, anisotropy: 0.6, occlude: true, dust: 0.45, dustSize: 1, dustSpeed: 0.3 },
          tracks: {
            goboRotation: [{ t: 0, v: -16, interp: 'smooth' }, { t: T, v: 6 }],
            position: [{ t: 0, v: [-11, 8, 13], interp: 'smooth' }, { t: T, v: [-8, 10, 13] }],
            intensity: [{ t: 0, v: 800, interp: 'smooth' }, { t: 2, v: 7500, interp: 'smooth' }, { t: T, v: 6500 }],
          },
        },
        { id: 'edge', type: 'area', color: '#6f95ff', intensity: 16, position: [8, 5, -8], target: [0, 0, 0], size: [10, 1.2] },
        { id: 'lift', type: 'ambient', color: '#8d9bb8', intensity: 0.05 },
      ],
      environment: {
        kind: 'procedural', preset: 'gallery-dark', intensity: 0.35, haze: 0.05,
        rotationTrack: [{ t: 0, v: -20, interp: 'smooth' }, { t: T, v: 25 }],
      },
      materials: {
        default: {
          face: { base: 'brushed-steel', overrides: { roughness: 0.5, metalness: 0.45, color: '#a2a8b4' } },
          bevel: { base: 'brushed-steel', overrides: { roughness: 0.14, color: '#c4cad4' } },
          side: { base: 'brushed-steel', overrides: { roughness: 0.5, metalness: 0.4, color: '#7a808c' } },
        },
      },
      animation: {
        style: 'slice-wipe', params: { dx: -8, dz: 0, skew: 0.25, ease: 'out-expo', fade: 0.3 },
        ...timing(ctx, { start: 0.5, duration: 2.2, span: 1.4 }), order: 'ltr',
      },
      post: {
        toneMapping: 'agx', exposure: 1.2,
        bloom: { enabled: true, strength: 0.25, radius: 0.6, threshold: 1.0, knee: 0.6 },
        chromaticAberration: 0.05, grain: 0.07,
      },
      shadows: { enabled: true, radius: 3 },
    };
  },
};
