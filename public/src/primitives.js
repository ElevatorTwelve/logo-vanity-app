import * as THREE from 'three';

/**
 * Build the geometry of a primitive scene object. Axis conventions: cylinder and cone stand along Y, the torus ring
 * faces +Z (toward the default camera). Material slots: cylinder and cone use `side` for the wall and `face` for the
 * caps; cube, sphere and torus use `face` for the whole surface.
 * @param {'cube'|'sphere'|'cylinder'|'cone'|'torus'} kind
 * @param {Object<string,number>} p size parameters (PRIMITIVE_DEFS)
 * @returns {THREE.BufferGeometry} with material groups indexing `slotOrder(kind)`
 */
export function buildPrimitiveGeometry(kind, p) {
  let g;
  if (kind === 'cube') g = new THREE.BoxGeometry(p.width, p.height, p.depth);
  else if (kind === 'sphere') g = new THREE.SphereGeometry(p.radius, 64, 40);
  else if (kind === 'cylinder') g = new THREE.CylinderGeometry(p.radius, p.radius, p.height, 64, 1);
  else if (kind === 'cone') g = new THREE.ConeGeometry(p.radius, p.height, 64, 1);
  else g = new THREE.TorusGeometry(p.radius, p.tube, 36, 96);
  if (kind === 'cube' || kind === 'sphere' || kind === 'torus') {
    g.clearGroups();
    g.addGroup(0, g.index.count, 0);
  }
  return g;
}

/** Slot names (of face, bevel, side) that the geometry's material groups 0, 1, 2 refer to. */
export function slotOrder(kind) {
  if (kind === 'cylinder') return ['side', 'face', 'face'];
  if (kind === 'cone') return ['side', 'face'];
  return ['face'];
}
