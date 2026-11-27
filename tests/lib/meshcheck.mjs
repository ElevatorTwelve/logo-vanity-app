// Mesh integrity check for non-indexed triangle soups. Self-contained so it can be serialized into the browser page.
export function checkMesh(pos, nor) {
  const Q = 1e5;
  const ids = new Map();
  const id = (i) => {
    const k = `${Math.round(pos[i * 3] * Q)},${Math.round(pos[i * 3 + 1] * Q)},${Math.round(pos[i * 3 + 2] * Q)}`;
    let v = ids.get(k);
    if (v === undefined) { v = ids.size; ids.set(k, v); }
    return v;
  };
  const tris = pos.length / 9;
  const directed = new Map();
  let degenerate = 0, volume = 0, badNormals = 0, collapsed = 0;
  for (let t = 0; t < tris; t++) {
    const a = id(t * 3), b = id(t * 3 + 1), c = id(t * 3 + 2);
    if (a === b || b === c || a === c) { collapsed++; continue; }
    const o = t * 9;
    const ux = pos[o + 3] - pos[o], uy = pos[o + 4] - pos[o + 1], uz = pos[o + 5] - pos[o + 2];
    const vx = pos[o + 6] - pos[o], vy = pos[o + 7] - pos[o + 1], vz = pos[o + 8] - pos[o + 2];
    const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    const l = Math.hypot(nx, ny, nz);
    if (l / 2 < 1e-10) degenerate++;
    volume += (pos[o] * (pos[o + 4] * pos[o + 8] - pos[o + 5] * pos[o + 7]) - pos[o + 1] * (pos[o + 3] * pos[o + 8] - pos[o + 5] * pos[o + 6]) + pos[o + 2] * (pos[o + 3] * pos[o + 7] - pos[o + 4] * pos[o + 6])) / 6;
    if (nor) {
      let d = 0;
      for (let v = 0; v < 3; v++) d += (nx * nor[o + v * 3] + ny * nor[o + v * 3 + 1] + nz * nor[o + v * 3 + 2]) / (l || 1);
      if (d < 0) badNormals++;
    }
    for (const [p, q] of [[a, b], [b, c], [c, a]]) {
      const k = p * 4294967296 + q;
      directed.set(k, (directed.get(k) || 0) + 1);
    }
  }
  let open = 0, nonManifold = 0;
  for (const [k, n] of directed) {
    const p = Math.floor(k / 4294967296), q = k % 4294967296;
    if (n > 1) nonManifold++;
    if (directed.get(q * 4294967296 + p) !== n) open++;
  }
  return { tris, verts: ids.size, open, nonManifold, degenerate, collapsed, volume, badNormals };
}
