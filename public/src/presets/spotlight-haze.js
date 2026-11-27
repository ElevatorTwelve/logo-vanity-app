/**
 * Spotlight Haze: stage reveal in a smoky dark room.
 * Camera: slow arc from the left to the right at a slightly low angle, tiny settle in.
 * Light:  one volumetric spot from above and behind that the logo occludes, with haze and drifting dust; soft cool front fill and a warm top kicker for readability.
 * Material: brushed steel with a bright satin bevel.
 * Animation: slow reveal, the logo fades up out of the dark as the beam swells.
 */
import { holdDistance, timing } from './_helpers.js';

export default {
  id: 'spotlight-haze',
  name: 'Spotlight Haze',
  description: 'Stage reveal: a volumetric spot from above and behind cuts through haze and dust, logo occludes the beam, slow arc.',
  tags: ['volumetric', 'haze', 'stage', 'dark', 'cinematic'],
  build(ctx) {
    const d = holdDistance(ctx, 30, 0.66);
    const T = 8;
    const rig = (x) => [x, 22, -14];
    return {
      name: 'Spotlight Haze',
      meta: { fps: 24, duration: T, seed: 331 },
      logo: { depth: 1.3, bevelSize: 0.1, bevelThickness: 0.1, bevelSegments: 6, curveSegments: 28, bevel: { preset: 'chamfer', size: 0.08, depth: 0.09, segments: 1 } },
      camera: {
        keyframes: [
          { t: 0, position: [-4.4, -0.8, d * 1.08], target: [0, 0.1, 0], fov: 30, roll: 0, interp: 'bezier' },
          { t: 4, position: [-1.4, -0.5, d * 1.0], target: [0, 0, 0], fov: 30, roll: 0, interp: 'bezier' },
          { t: T, position: [2.2, -0.3, d * 0.95], target: [0, 0, 0], fov: 30, roll: 0, interp: 'bezier' },
        ],
        shake: { amount: 0.003, rotation: 0.01, frequency: 0.5, seed: 9 },
        dof: { enabled: false, focusDistance: null, aperture: 0.04 },
      },
      lights: [
        {
          id: 'beam', type: 'spot', color: '#fff0dc', intensity: 5400, position: rig(-3), target: [0, -0.5, 0], angle: 13, penumbra: 0.7, castShadow: true,
          volumetric: { enabled: true, density: 0.12, falloff: 0.3, anisotropy: 0.6, occlude: true, dust: 0.8, dustSize: 1, dustSpeed: 0.35 },
          tracks: {
            position: [{ t: 0, v: rig(-3), interp: 'smooth' }, { t: T, v: rig(3) }],
            intensity: [{ t: 0, v: 700, interp: 'smooth' }, { t: 2.4, v: 4700, interp: 'smooth' }, { t: T, v: 5800 }],
          },
        },
        { id: 'front', type: 'area', color: '#aebfe6', intensity: 12, position: [-6, 3, 13], target: [0, 0, 0], size: [10, 4], tracks: { intensity: [{ t: 0, v: 0.6, interp: 'smooth' }, { t: 3.5, v: 12 }] } },
        { id: 'kicker', type: 'area', color: '#ffd9a8', intensity: 22, position: [7, 6, 4], target: [0, 0, 0], size: [8, 1.4] },
      ],
      environment: {
        kind: 'procedural', preset: 'gallery-dark', intensity: 0.3, haze: 0.1,
        rotationTrack: [{ t: 0, v: 30, interp: 'smooth' }, { t: T, v: -30 }],
      },
      materials: {
        default: {
          face: { base: 'brushed-steel', overrides: { roughness: 0.42, color: '#aeb4be' } },
          bevel: { base: 'brushed-steel', overrides: { roughness: 0.2, color: '#e3e8f0' } },
          side: { base: 'brushed-steel', overrides: { roughness: 0.4, color: '#868c97' } },
        },
      },
      animation: { style: 'slow-reveal', params: { fade: 0.8, drift: 0.8, startScale: 0.98 }, ...timing(ctx, { start: 0.6, duration: 2.6, span: 1.4 }), order: 'center-out' },
      post: {
        toneMapping: 'agx', exposure: 1.15,
        bloom: { enabled: true, strength: 0.3, radius: 0.7, threshold: 0.95, knee: 0.7 },
        chromaticAberration: 0.04, grain: 0.05,
      },
      shadows: { enabled: true, radius: 4 },
    };
  },
};
