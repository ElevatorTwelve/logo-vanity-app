import { rotationFromAim } from '../lights.js';

/**
 * Code-defined lighting schemes for a logo about 10 units wide facing +Z.
 * Each rig is a list of LightDef (see schema.js); applying one replaces the Sequence's lights.
 * @type {{id:string,name:string,description:string,lights:Object[]}[]}
 */
export const LIGHT_RIGS = [
  {
    id: 'three-point-soft', name: 'Three-point soft', description: 'Large warm key, cool fill, rim strip behind.',
    lights: [
      { id: 'key', type: 'area', color: '#fff0dc', intensity: 14, position: [-9, 6, 12], target: [0, 0, 0], size: [7, 5] },
      { id: 'fill', type: 'area', color: '#c9dcff', intensity: 5, position: [10, 1, 11], target: [0, 0, 0], size: [6, 6] },
      { id: 'rim', type: 'area', color: '#ffffff', intensity: 30, position: [3, 6, -9], target: [0, 0, 0], size: [10, 1.5] },
    ],
  },
  {
    id: 'dramatic-rim', name: 'Dramatic rim', description: 'Two hard strips from behind and one low-key spot.',
    lights: [
      { id: 'rim-left', type: 'area', color: '#8fb4ff', intensity: 45, position: [-9, 3, -8], target: [0, 0, 0], size: [1.4, 11] },
      { id: 'rim-right', type: 'area', color: '#ffd9a8', intensity: 45, position: [9, 3, -8], target: [0, 0, 0], size: [1.4, 11] },
      { id: 'low-key', type: 'spot', color: '#ffffff', intensity: 260, position: [-4, 5, 15], target: [0, 0, 0], angle: 26, penumbra: 0.9, castShadow: true },
    ],
  },
  {
    id: 'top-sweep', name: 'Top sweep', description: 'Wide overhead strip with a soft frontal wash.',
    lights: [
      { id: 'top', type: 'area', color: '#ffffff', intensity: 22, position: [0, 12, 6], target: [0, 0, 0], size: [14, 3] },
      { id: 'front', type: 'directional', color: '#e8eeff', intensity: 1.6, position: [0, 3, 16], target: [0, 0, 0], castShadow: true },
      { id: 'floor', type: 'area', color: '#ffe4c4', intensity: 3, position: [0, -8, 8], target: [0, 0, 0], size: [10, 2] },
    ],
  },
  {
    id: 'under-light', name: 'Under-light horror', description: 'Sickly green spot from below, dim red back light.',
    lights: [
      { id: 'under', type: 'spot', color: '#9dffb8', intensity: 700, position: [0, -10, 11], target: [0, 0, 0], angle: 38, penumbra: 0.75, castShadow: true },
      { id: 'back', type: 'area', color: '#ff3a2a', intensity: 10, position: [0, 4, -10], target: [0, 0, 0], size: [10, 2] },
    ],
  },
  {
    id: 'hazy-spot', name: 'Hazy spot', description: 'Hard spot from above-left through haze and dust; the logo casts a shaft behind it. Raise Global haze to thicken the beam.',
    lights: [
      { id: 'beam', type: 'spot', color: '#ffe3b8', intensity: 1300, position: [-10, 11, 5], target: [0, 0, 0], angle: 24, penumbra: 0.5, castShadow: true,
        volumetric: { enabled: true, density: 0.55, falloff: 0.4, anisotropy: 0.5, dust: 0.6, dustSize: 1.2, dustSpeed: 0.5 } },
      { id: 'fill', type: 'area', color: '#bcd0ff', intensity: 5, position: [10, 1, 12], target: [0, 0, 0], size: [6, 6] },
      { id: 'sky', type: 'sky', color: '#9fb4e6', groundColor: '#2a2420', intensity: 0.35, position: [0, 1, 0], target: [0, 0, 0] },
    ],
  },
  {
    id: 'blinds-gobo', name: 'Blinds gobo', description: 'Spot projected through window blinds with visible shafts; the slats drift slowly.',
    lights: [
      { id: 'blinds', type: 'spot', color: '#fff0d6', intensity: 1700, position: [-8, 6, 14], target: [0, 0, 0], angle: 30, penumbra: 0.35, castShadow: true,
        gobo: { enabled: true, pattern: 'blinds', scale: 1, rotation: 0, softness: 0.18, seed: 1, imageUrl: null, imageName: '' },
        volumetric: { enabled: true, density: 0.5, falloff: 0.35, anisotropy: 0.5, dust: 0.45, dustSize: 1, dustSpeed: 0.4 },
        tracks: { goboRotation: [{ t: 0, v: -4, interp: 'smooth' }, { t: 8, v: 5 }] } },
      { id: 'rim', type: 'area', color: '#8fb4ff', intensity: 28, position: [8, 4, -9], target: [0, 0, 0], size: [8, 1.5] },
      { id: 'ambient', type: 'ambient', color: '#c8d4f0', intensity: 0.25, position: [0, 0, 0], target: [0, 0, 0] },
    ],
  },
  {
    id: 'twin-strips', name: 'Twin strips', description: 'Two tall strip boxes left and right, soft top fill.',
    lights: [
      { id: 'strip-left', type: 'area', color: '#ffffff', intensity: 30, position: [-9, 0, 9], target: [0, 0, 0], size: [1.2, 10] },
      { id: 'strip-right', type: 'area', color: '#ffffff', intensity: 30, position: [9, 0, 9], target: [0, 0, 0], size: [1.2, 10] },
      { id: 'top-fill', type: 'area', color: '#dfe8ff', intensity: 6, position: [0, 9, 8], target: [0, 0, 0], size: [8, 3] },
    ],
  },
];

/** Defaults for a newly added light of each type. A new area light is a rectangle in rotation mode, tilted to face the origin. */
export const NEW_LIGHT = {
  area: { type: 'area', color: '#ffffff', intensity: 12, position: [0, 6, 10], target: [0, 0, 0], size: [4, 3], shape: 'rect', aim: 'rotation', rotation: rotationFromAim([0, 6, 10], [0, 0, 0]), visibleInRender: false },
  spot: { type: 'spot', color: '#ffffff', intensity: 600, position: [-6, 8, 12], target: [0, 0, 0], angle: 30, penumbra: 0.7, castShadow: true },
  point: { type: 'point', color: '#ffffff', intensity: 300, position: [4, 4, 8], target: [0, 0, 0] },
  directional: { type: 'directional', color: '#ffffff', intensity: 3, position: [-6, 8, 12], target: [0, 0, 0], castShadow: true },
  sky: { type: 'sky', color: '#bcd2ff', groundColor: '#3a3128', intensity: 1.4, position: [0, 1, 0], target: [0, 0, 0] },
  ambient: { type: 'ambient', color: '#ffffff', intensity: 0.8, position: [0, 0, 0], target: [0, 0, 0] },
};

const LIGHT_BASE = { angle: 35, penumbra: 0.6, castShadow: false, size: [6, 3], target: [0, 0, 0], tracks: {} };

/** A LightDef with every field present (so edits never depend on the engine's normalisation). */
export const completeLight = (l) => ({ ...structuredClone(LIGHT_BASE), ...structuredClone(l) });
