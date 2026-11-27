/**
 * Deep Space: cold titanium in vacuum.
 * Camera: large slow bezier orbit from behind the logo round to the front, easing out.
 * Light:  one hard white sun that crosses the sky, faint blue earth-shine fill; the dome rotates with the orbit.
 * Material: brushed titanium faces, polished chrome bevels.
 * Animation: orbit-swarm, every part spirals in on its own orbit and locks.
 */
import { holdDistance, orbit, timing } from './_helpers.js';

export default {
  id: 'deep-space',
  name: 'Deep Space',
  description: 'Cold titanium and chrome, hard single sun with faint blue fill, big slow orbit from behind to front, parts spiral in.',
  tags: ['sci-fi', 'space', 'metal', 'cold'],
  build(ctx) {
    const d = holdDistance(ctx, 32, 0.7);
    const T = 8;
    return {
      name: 'Deep Space',
      meta: { fps: 24, duration: T, seed: 121 },
      logo: { depth: 1.2, bevelSize: 0.08, bevelThickness: 0.08, bevelSegments: 7, curveSegments: 28 },
      camera: {
        keyframes: [
          { t: 0, position: orbit(d * 1.3, 168, 1.2), target: [0, 0, 0], fov: 32, roll: 0, interp: 'bezier' },
          { t: 2.7, position: orbit(d * 1.22, 112, 2.2), target: [0, 0, 0], fov: 32, roll: 0, interp: 'bezier' },
          { t: 5.4, position: orbit(d * 1.08, 42, 1.2), target: [0, 0, 0], fov: 32, roll: 0, interp: 'bezier' },
          { t: T, position: orbit(d * 0.98, 0, 0.3), target: [0, 0, 0], fov: 32, roll: 0, interp: 'bezier' },
        ],
        shake: { amount: 0, rotation: 0, frequency: 1, seed: 1 },
        dof: { enabled: false, focusDistance: null, aperture: 0.04 },
      },
      lights: [
        {
          id: 'sun', type: 'spot', color: '#fff6ea', intensity: 2300, position: [12, 6, 16], target: [0, 0, 0], angle: 30, penumbra: 0.25, castShadow: true,
          tracks: { position: [{ t: 0, v: [-14, 5, -12], interp: 'bezier' }, { t: 4, v: [14, 9, -6], interp: 'bezier' }, { t: T, v: [11, 6, 16] }] },
        },
        { id: 'earthshine', type: 'area', color: '#5a86ff', intensity: 3, position: [-8, -3, 10], target: [0, 0, 0], size: [10, 6] },
        { id: 'front', type: 'area', color: '#cddcff', intensity: 0, position: [-3, 2, 14], target: [0, 0, 0], size: [8, 4], tracks: { intensity: [{ t: 4.5, v: 0, interp: 'smooth' }, { t: 6.5, v: 2 }] } },
      ],
      environment: {
        kind: 'procedural', preset: 'space-sun', intensity: 1.0,
        rotationTrack: [{ t: 0, v: 150, interp: 'smooth' }, { t: T, v: -10 }],
      },
      materials: {
        default: {
          face: { base: 'titanium', overrides: {} },
          bevel: { base: 'chrome', overrides: { roughness: 0.05, color: '#d3dcea' } },
          side: { base: 'titanium', overrides: { roughness: 0.34, color: '#7a818c' } },
        },
      },
      animation: {
        style: 'orbit-swarm', params: { spread: 1.1, turns: 1.2, tilt: 0.7 },
        ...timing(ctx, { start: 0.3, duration: 3.4, span: 0.8, maxStagger: 0.12 }), order: 'center-out',
      },
      post: {
        toneMapping: 'neutral', exposure: 1.0,
        bloom: { enabled: true, strength: 0.3, radius: 0.6, threshold: 1.0, knee: 0.6 },
        chromaticAberration: 0.06, grain: 0.03,
      },
      shadows: { enabled: true, radius: 2 },
    };
  },
};
