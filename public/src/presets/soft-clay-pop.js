/**
 * Soft Clay Pop: trendy pastel 3D.
 * Camera: gentle bouncy sway from slightly above to a friendly front hold.
 * Light:  sky and ambient fill plus environment light fake bounce GI, one soft big key; a pink-to-blue bounce between the sky and ground colours.
 * Material: soft clay, each part a pastel version of its own logo colour; Pillow bevel gives inflated edges.
 * Animation: pop-bounce, parts scale up with a big overshoot and a hop.
 */
import { holdDistance, timing, recolor, colorParts, hexToHsl, cycle } from './_helpers.js';

const PALETTE = ['#9fe3c8', '#f7b6a0', '#c9b8f2', '#f6e39a', '#a8d4f5', '#f4a9c8'];

export default {
  id: 'soft-clay-pop',
  name: 'Soft Clay Pop',
  description: 'Inflated pillow-bevel clay in pastel versions of the logo colours, sky + ambient + environment bounce light, bouncy overshoot pops.',
  tags: ['pastel', 'clay', 'playful', 'soft', 'recolor'],
  build(ctx) {
    const d = holdDistance(ctx, 32, 0.7);
    const T = 6;
    const clay = { base: 'soft-clay', overrides: {} };
    const hues = new Set(ctx.parts.filter((p) => hexToHsl(p.color)[1] > 0.12).map((p) => Math.round(hexToHsl(p.color)[0] * 12)));
    const fromLogo = hues.size > 1;
    const next = cycle(PALETTE);
    const pastel = (part, i) => (fromLogo ? recolor(part.color, 0.62, 0.8) : next(part, i));
    return {
      name: 'Soft Clay Pop',
      meta: { fps: 24, duration: T, seed: 505 },
      logo: { depth: 1.5, bevelSize: 0.2, bevelThickness: 0.22, bevelSegments: 10, curveSegments: 28, bevel: { preset: 'pillow', size: 0.2, depth: 0.22, segments: 10 } },
      camera: {
        keyframes: [
          { t: 0, position: [-1.8, d * 0.3, d * 1.05], target: [0, 0, 0], fov: 32, roll: 0, interp: 'bezier' },
          { t: 2.4, position: [0.9, d * 0.12, d * 0.99], target: [0, 0, 0], fov: 32, roll: 0, interp: 'bezier' },
          { t: T, position: [-0.3, 0.2, d * 0.95], target: [0, 0, 0], fov: 32, roll: 0, interp: 'bezier' },
        ],
        shake: { amount: 0, rotation: 0, frequency: 1, seed: 1 },
        dof: { enabled: false, focusDistance: null, aperture: 0.03 },
      },
      lights: [
        { id: 'sky', type: 'sky', color: '#fff3f8', groundColor: '#b8cdf5', intensity: 0.55, position: [0, 0, 0], target: [0, 0, 0] },
        { id: 'amb', type: 'ambient', color: '#ffffff', intensity: 0.1 },
        {
          id: 'key', type: 'area', color: '#fff6ea', intensity: 12, position: [-6, 9, 11], target: [0, 0, 0], size: [10, 8],
          tracks: { position: [{ t: 0, v: [-3, 11, 8], interp: 'smooth' }, { t: T, v: [-7, 8, 12] }] },
        },
        { id: 'pink', type: 'area', color: '#ffb8d8', intensity: 2.6, position: [9, -4, 8], target: [0, 0, 0], size: [6, 6] },
      ],
      environment: {
        kind: 'procedural', preset: 'soft-wrap', intensity: 0.45, lightIntensity: 0.5,
        rotationTrack: [{ t: 0, v: 25, interp: 'smooth' }, { t: T, v: -25 }],
      },
      materials: {
        default: { face: clay, bevel: clay, side: clay },
        byPart: colorParts(ctx, { face: clay, bevel: clay, side: clay }, pastel),
      },
      animation: {
        style: 'pop-bounce', params: { overshoot: 2.8, hop: 1.1, wobble: 0.16, ease: 'out-back' },
        ...timing(ctx, { start: 0.35, duration: 1.1, span: 1.5, maxStagger: 0.3 }), order: 'ltr',
      },
      post: {
        toneMapping: 'neutral', exposure: 1.05,
        bloom: { enabled: false, strength: 0, radius: 0.4, threshold: 1.2, knee: 0.5 },
        chromaticAberration: 0, grain: 0.015,
      },
      shadows: { enabled: true, radius: 9 },
    };
  },
};
