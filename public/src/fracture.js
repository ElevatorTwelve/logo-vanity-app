import * as THREE from 'three';
import { mulberry32 } from './util.js';

const area2 = (poly) => {
  let s = 0;
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i], b = poly[(i + 1) % poly.length];
    s += a[0] * b[1] - b[0] * a[1];
  }
  return s;
};

/** Decorrelates site picking from the animation's own randomness, which is seeded from the same hash. */
const SITE_SALT = 0x85ebca6b;

/** Triangulate outline groups and pick evenly spread Voronoi sites (best-candidate sampling). */
function prepare(groups, opts) {
  const tris = [];
  for (const g of groups) {
    const toV = (p) => new THREE.Vector2(p[0], p[1]);
    const contour = g.outer.map(toV), holes = g.holes.map((h) => h.map(toV));
    const all = [...g.outer, ...g.holes.flat()];
    for (const [a, b, c] of THREE.ShapeUtils.triangulateShape(contour, holes)) {
      const t = [all[a], all[b], all[c]];
      if (area2(t) < 0) t.reverse();
      tris.push(t);
    }
  }
  const areas = tris.map((t) => area2(t) / 2);
  const total = areas.reduce((s, v) => s + v, 0);
  const rng = mulberry32(opts.seed ^ SITE_SALT);
  const pick = () => {
    let r = rng() * total, i = 0;
    while (i < tris.length - 1 && r > areas[i]) { r -= areas[i]; i++; }
    const t = tris[i];
    let u = rng(), v = rng();
    if (u + v > 1) { u = 1 - u; v = 1 - v; }
    return [t[0][0] + (t[1][0] - t[0][0]) * u + (t[2][0] - t[0][0]) * v, t[0][1] + (t[1][1] - t[0][1]) * u + (t[2][1] - t[0][1]) * v];
  };
  const sites = [pick()];
  while (sites.length < opts.count) {
    let best = null, bestD = -1;
    for (let c = 0; c < 10; c++) {
      const p = pick();
      const d = Math.min(...sites.map((s) => (s[0] - p[0]) ** 2 + (s[1] - p[1]) ** 2));
      if (d > bestD) { bestD = d; best = p; }
    }
    sites.push(best);
  }
  return { tris, total, sites };
}

/**
 * Voronoi sites for fracturing an outline.
 * @param {{outer:number[][], holes:number[][][]}[]} groups sampled outlines
 * @param {{count:number, seed:number}} opts
 * @returns {number[][]} [x,y] sites
 */
export function fractureSites(groups, opts) {
  return prepare(groups, opts).sites;
}

const KQ = 1e4;
const vkey = (v) => `${Math.round(v[0] * KQ)},${Math.round(v[1] * KQ)},${Math.round(v[2] * KQ)}`;
const CUT_GROUP = 3;

/** Vertex layout inside the carve: [x,y,z, nx,ny,nz, u,v]. */
function lerpVertex(a, b, u) {
  const out = new Float64Array(8);
  for (let i = 0; i < 8; i++) out[i] = a[i] + (b[i] - a[i]) * u;
  const l = Math.hypot(out[3], out[4], out[5]) || 1;
  out[3] /= l; out[4] /= l; out[5] /= l;
  return out;
}

/** Intersection of edge a-b with the plane; endpoints are ordered so neighbouring triangles get identical points. */
function cutPoint(a, b, sa, sb) {
  const swap = a[0] !== b[0] ? a[0] > b[0] : a[1] !== b[1] ? a[1] > b[1] : a[2] > b[2];
  return swap ? lerpVertex(b, a, sb / (sb - sa)) : lerpVertex(a, b, sa / (sa - sb));
}

/**
 * Cut a closed triangle soup by a vertical half-space (keeps (p - m) . d <= 0) and close the cut with a flat cap.
 * @param {{g:number, v:Float64Array[]}[]} tris
 * @param {number[]} m point on the plane (xy)
 * @param {number[]} d outward normal (xy, unit)
 */
function cutMesh(tris, m, d) {
  const side = (v) => (v[0] - m[0]) * d[0] + (v[1] - m[1]) * d[1];
  const out = [];
  const segs = [];
  for (const tri of tris) {
    const s = tri.v.map(side);
    if (s[0] <= 0 && s[1] <= 0 && s[2] <= 0) { out.push(tri); continue; }
    if (s[0] > 0 && s[1] > 0 && s[2] > 0) continue;
    const poly = [];
    let exit = null, entry = null;
    for (let i = 0; i < 3; i++) {
      const a = tri.v[i], b = tri.v[(i + 1) % 3], sa = s[i], sb = s[(i + 1) % 3];
      if (sa <= 0) poly.push(a);
      if ((sa < 0 && sb > 0) || (sa > 0 && sb < 0)) {
        const p = cutPoint(a, b, sa, sb);
        poly.push(p);
        if (sa < 0) exit = p; else entry = p;
      }
    }
    if (exit && entry) segs.push([exit, entry]);
    for (let i = 1; i + 1 < poly.length; i++) out.push({ g: tri.g, v: [poly[0], poly[i], poly[i + 1]] });
  }
  return out.concat(capLoops(segs, d));
}

/** Chain cut segments into loops and triangulate each as a flat cap facing along d. */
function capLoops(segs, d) {
  const next = new Map();
  for (const sg of segs) next.set(vkey(sg[0]), sg);
  const used = new Set();
  const tangent = [-d[1], d[0]];
  const caps = [];
  for (const start of segs) {
    if (used.has(start)) continue;
    const loop = [];
    let cur = start;
    while (cur && !used.has(cur)) {
      used.add(cur);
      loop.push(cur[0]);
      cur = next.get(vkey(cur[1]));
    }
    if (loop.length < 3) continue;
    const uv = loop.map((p) => [p[0] * tangent[0] + p[1] * tangent[1], p[2]]);
    if (area2(uv) < 0) { loop.reverse(); uv.reverse(); }
    const pts = uv.map((p) => new THREE.Vector2(p[0], p[1]));
    for (const [a, b, c] of THREE.ShapeUtils.triangulateShape(pts, [])) {
      const tri = area2([uv[a], uv[b], uv[c]]) < 0 ? [c, b, a] : [a, b, c];
      const v = tri.map((i) => { const o = new Float64Array(8); o.set(loop[i].subarray(0, 3)); o[3] = d[0]; o[4] = d[1]; return o; });
      caps.push({ g: CUT_GROUP, v });
    }
  }
  return caps;
}

/** Split a triangle list into edge-connected components. */
function components(tris) {
  const parent = new Map();
  const find = (k) => { let r = k; while (parent.get(r) !== r) r = parent.get(r); parent.set(k, r); return r; };
  for (const t of tris) for (const v of t.v) { const k = vkey(v); if (!parent.has(k)) parent.set(k, k); }
  for (const t of tris) {
    const r = find(vkey(t.v[0]));
    for (let i = 1; i < 3; i++) parent.set(find(vkey(t.v[i])), r);
  }
  const groups = new Map();
  for (const t of tris) {
    const r = find(vkey(t.v[0]));
    if (!groups.has(r)) groups.set(r, []);
    groups.get(r).push(t);
  }
  return [...groups.values()];
}

function trisToGeometry(tris) {
  const buckets = [[], [], [], []];
  for (const t of tris) buckets[t.g].push(t);
  const n = tris.length * 3;
  const pos = new Float32Array(n * 3), nor = new Float32Array(n * 3), uv = new Float32Array(n * 2);
  const geo = new THREE.BufferGeometry();
  let w = 0;
  buckets.forEach((list, g) => {
    const start = w;
    for (const t of list) {
      for (const v of t.v) {
        pos.set([v[0], v[1], v[2]], w * 3);
        nor.set([v[3], v[4], v[5]], w * 3);
        uv.set([v[6], v[7]], w * 2);
        w++;
      }
    }
    if (w > start) geo.addGroup(start, w - start, g);
  });
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  geo.setAttribute('normal', new THREE.BufferAttribute(nor, 3));
  geo.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  return geo;
}

/**
 * Carve a finished (bevelled, extruded) part mesh into Voronoi prisms. Every piece keeps the exact original
 * surface, bevel and normals of the whole letter on its outside; the fresh interior cuts become material
 * group 3 (a flat "cut" cap), so pieces reassemble into a pixel-identical letter.
 * @param {THREE.BufferGeometry} geometry non-indexed part geometry with groups 0 face, 1 bevel, 2 side
 * @param {number[][]} sites Voronoi sites in the geometry's own xy space
 * @returns {{geometry:THREE.BufferGeometry, center:number[]}[]} pieces re-centred on their bounding box; `center` is the piece pivot in geometry space
 */
export function carveShards(geometry, sites) {
  const pos = geometry.getAttribute('position'), nor = geometry.getAttribute('normal'), uv = geometry.getAttribute('uv');
  const vertex = (i) => Float64Array.of(pos.getX(i), pos.getY(i), pos.getZ(i), nor.getX(i), nor.getY(i), nor.getZ(i), uv.getX(i), uv.getY(i));
  const whole = [];
  for (const grp of geometry.groups) {
    for (let i = grp.start; i < grp.start + grp.count; i += 3) whole.push({ g: grp.materialIndex, v: [vertex(i), vertex(i + 1), vertex(i + 2)] });
  }
  const pieces = [];
  sites.forEach((si, i) => {
    const planes = sites
      .filter((_, j) => j !== i)
      .map((sj) => {
        const dx = sj[0] - si[0], dy = sj[1] - si[1], l = Math.hypot(dx, dy) || 1;
        return { m: [(si[0] + sj[0]) / 2, (si[1] + sj[1]) / 2], d: [dx / l, dy / l], dist: l };
      })
      .sort((a, b) => a.dist - b.dist);
    let tris = whole;
    for (const pl of planes) {
      tris = cutMesh(tris, pl.m, pl.d);
      if (!tris.length) break;
    }
    for (const comp of components(tris)) {
      const geo = trisToGeometry(comp);
      geo.computeBoundingBox();
      const c = geo.boundingBox.getCenter(new THREE.Vector3());
      geo.translate(-c.x, -c.y, -c.z);
      geo.computeBoundingSphere();
      if (geo.boundingSphere.radius < 1e-3) continue;
      pieces.push({ geometry: geo, center: c.toArray() });
    }
  });
  return pieces;
}
