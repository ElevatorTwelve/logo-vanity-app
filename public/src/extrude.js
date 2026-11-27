// Inset-based extrusion builder. A bevel profile is swept around the true polygon offsets of a letter outline:
// every band between two consecutive offset rings is triangulated on the rings' own vertices, so neighbouring bands,
// the side wall and the caps share vertices exactly and the mesh is watertight by construction. Thin features collapse
// cleanly because the offsets come from a robust polygon offsetter, not from per-vertex normals.
import * as THREE from 'three';
import { offsetPolys, intersectPolys, cleanPolysSafe, resolvePinches, ringArea, pointInRing } from './offset.js';
import { Delaunator, Constrainautor } from './vendor/cdt.js';

const ringCaches = new WeakMap();
let contourUid = 0;

/** Ring with per-vertex outward 2D normals (right of travel; solid on the left), corner flags and area. */
function makeContour(pts, creaseCos) {
  const n = pts.length;
  const en = new Float64Array(n * 2);
  for (let i = 0; i < n; i++) {
    const a = pts[i], b = pts[(i + 1) % n];
    const dx = b[0] - a[0], dy = b[1] - a[1], l = Math.hypot(dx, dy) || 1;
    en[i * 2] = dy / l; en[i * 2 + 1] = -dx / l;
  }
  const bis = new Float64Array(n * 2), corner = new Uint8Array(n);
  for (let k = 0; k < n; k++) {
    const p = (k + n - 1) % n;
    const px = en[p * 2], py = en[p * 2 + 1], nx = en[k * 2], ny = en[k * 2 + 1];
    let bx = px + nx, by = py + ny;
    const l = Math.hypot(bx, by);
    if (l < 1e-9) { bx = nx; by = ny; } else { bx /= l; by /= l; }
    bis[k * 2] = bx; bis[k * 2 + 1] = by;
    corner[k] = px * nx + py * ny < creaseCos ? 1 : 0;
  }
  return { pts, n, en, bis, corner, area: ringArea(pts), uid: contourUid++ };
}

const contourPoly = (p, cos) => ({ outer: makeContour(p.outer, cos), holes: p.holes.map((h) => makeContour(h, cos)) });

/** Offset ring set at a signed offset (positive grows). Cached per base polygon set. */
function ringsAt(st, offset) {
  const key = `${Math.round(offset * 1e7)}`;
  let hit = st.cache.get(key);
  if (hit) return hit;
  let polys = st.base;
  if (Math.abs(offset) >= 1e-9) {
    polys = cleanPolysSafe(offsetPolys(st.base, offset, { join: st.join, miterLimit: st.miterLimit, arcTolerance: st.tol, scale: st.scale }), st.cleanTol, 4 / st.scale, { scale: st.scale });
    // Rings that touch at a point (a neck collapsing exactly) would make the strip non-manifold: pull them apart.
    polys = resolvePinches(polys, 2 / st.scale, st.pinchGap, st.cleanTol, 4 / st.scale, st.scale);
  }
  hit = polys.map((p) => contourPoly(p, st.creaseCos));
  st.cache.set(key, hit);
  return hit;
}

/**
 * Ring set at `offset` clipped to the previous (outer) ring set `prev`, so a band always has its inner rings nested in its
 * outer rings: pinch separation and cleaning can leave an inner ring poking out, or an island that skips a level.
 */
function nestedRingsAt(st, prev, prevKey, offset) {
  const key = `${prevKey}>${Math.round(offset * 1e7)}`;
  let hit = st.cache.get(key);
  if (hit) return hit;
  const cur = ringsAt(st, offset);
  const back = (list) => list.map((c) => ({ outer: c.outer.pts, holes: c.holes.map((h) => h.pts) }));
  const clipped = cleanPolysSafe(intersectPolys(back(cur), back(prev), { scale: st.scale }), st.cleanTol, 4 / st.scale, { scale: st.scale });
  hit = { key, rings: clipped.map((p) => contourPoly(p, st.creaseCos)) };
  st.cache.set(key, hit);
  return hit;
}

/**
 * Estimated thinnest stroke width of the polygons: 2 * area / perimeter per island. Islands under 2% of the largest
 * island's area (specks, dust) are ignored so they cannot clamp the bevel of a whole letter.
 */
export function thinnestStroke(polys) {
  const info = [];
  for (const p of polys) {
    const rings = [p.outer, ...p.holes];
    const area = Math.abs(ringArea(p.outer)) - p.holes.reduce((s, h) => s + Math.abs(ringArea(h)), 0);
    const per = rings.reduce((s, r) => s + r.reduce((q, a, i) => { const b = r[(i + 1) % r.length]; return q + Math.hypot(b[0] - a[0], b[1] - a[1]); }, 0), 0);
    if (area > 0 && per > 0) info.push({ area, w: (2 * area) / per });
  }
  const big = Math.max(0, ...info.map((i) => i.area));
  let min = Infinity;
  for (const i of info) if (i.area >= big * 0.02) min = Math.min(min, i.w);
  return min;
}

/** True when most sampled vertices of ring `inner` lie inside ring `outer`. */
function mostlyInside(inner, outer) {
  const step = Math.max(1, Math.floor(inner.n / 12));
  let yes = 0, tot = 0;
  for (let i = 0; i < inner.n; i += step) {
    tot++;
    if (pointInRing(outer.pts, inner.pts[i][0], inner.pts[i][1])) yes++;
  }
  return yes * 2 > tot;
}

class MeshBuilder {
  constructor(uvScale) {
    this.uvScale = uvScale;
    this.pos = [[], [], []];
    this.nor = [[], [], []];
    this.uv = [[], [], []];
    this.stats = { tris: 0, degenerate: 0, zipper: 0, earcut: 0, cdt: 0, unsound: 0 };
    this.ids = new Map();
    this.byPos = new Map();
    this.zIds = new Map();
    this.corners = [];
  }

  /** Welded vertex id: contour vertices are looked up by identity first, then by quantised position. */
  #vid(v) {
    let zi = this.zIds.get(v.z);
    if (zi === undefined) this.zIds.set(v.z, (zi = this.zIds.size));
    const ck = (v.c.uid * 1048576 + v.k) * 256 + zi;
    let id = this.ids.get(ck);
    if (id === undefined) {
      const pk = `${Math.round(v.x * 1e6)},${Math.round(v.y * 1e6)},${Math.round(v.z * 1e6)}`;
      id = this.byPos.get(pk);
      if (id === undefined) this.byPos.set(pk, (id = this.byPos.size));
      this.ids.set(ck, id);
    }
    return id;
  }

  /** True when every directed edge is used once and has its opposite: the solid is a closed 2-manifold. */
  #watertight() {
    const N = this.byPos.size + 1, seen = new Set();
    for (let i = 0; i < this.corners.length; i += 3) {
      for (let e = 0; e < 3; e++) {
        const a = this.corners[i + e], b = this.corners[i + (e + 1) % 3];
        if (a === b) continue;
        const key = a * N + b;
        if (seen.has(key)) return false;
        seen.add(key);
      }
    }
    for (const key of seen) if (!seen.has((key % N) * N + Math.floor(key / N))) return false;
    return true;
  }

  /**
   * Add a triangle to material group `g`. `nf(v, gn)` returns the shading normal of a vertex. `up` is +1 / -1 for
   * surfaces that face +z / -z (winding follows the plan view, exact even for slivers) and 0 for vertical walls.
   */
  tri(g, a, b, c, nf, up = 0) {
    const ux = b.x - a.x, uy = b.y - a.y, uz = b.z - a.z, vx = c.x - a.x, vy = c.y - a.y, vz = c.z - a.z;
    let gx = uy * vz - uz * vy, gy = uz * vx - ux * vz, gz = ux * vy - uy * vx;
    const gl = Math.hypot(gx, gy, gz);
    if (gl < 1e-15) { this.stats.degenerate++; return; }
    gx /= gl; gy /= gl; gz /= gl;
    const gn = [gx, gy, gz];
    const na = nf(a, gn), nb = nf(b, gn), nc = nf(c, gn);
    const flip = up ? gz * up < 0 : gx * (na[0] + nb[0] + nc[0]) + gy * (na[1] + nb[1] + nc[1]) + gz * (na[2] + nb[2] + nc[2]) < 0;
    const ia = this.#vid(a), ib = this.#vid(b), ic = this.#vid(c);
    if (flip) {
      this.corners.push(ia, ic, ib);
      this.#push(g, a, c, b, na, nc, nb, [-gx, -gy, -gz]);
    } else {
      this.corners.push(ia, ib, ic);
      this.#push(g, a, b, c, na, nb, nc, gn);
    }
    this.stats.tris++;
  }

  #push(g, a, b, c, na, nb, nc, gn) {
    const P = this.pos[g], N = this.nor[g], U = this.uv[g];
    const ax = Math.abs(gn[0]), ay = Math.abs(gn[1]), az = Math.abs(gn[2]);
    const s = this.uvScale;
    for (const [v, n] of [[a, na], [b, nb], [c, nc]]) {
      P.push(v.x, v.y, v.z);
      N.push(n[0], n[1], n[2]);
      if (az >= ax && az >= ay) U.push(v.x * s, v.y * s);
      else if (ax >= ay) U.push(v.z * s, v.y * s);
      else U.push(v.x * s, v.z * s);
    }
  }

  build() {
    if (!this.stats.unsound && !this.#watertight()) this.stats.unsound++;
    const total = this.pos.reduce((s, a) => s + a.length / 3, 0);
    const pos = new Float32Array(total * 3), nor = new Float32Array(total * 3), uv = new Float32Array(total * 2);
    const geo = new THREE.BufferGeometry();
    let w = 0;
    for (let g = 0; g < 3; g++) {
      const start = w;
      pos.set(this.pos[g], w * 3); nor.set(this.nor[g], w * 3); uv.set(this.uv[g], w * 2);
      w += this.pos[g].length / 3;
      if (w > start) geo.addGroup(start, w - start, g);
    }
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    geo.setAttribute('normal', new THREE.BufferAttribute(nor, 3));
    geo.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
    geo.userData.stats = this.stats;
    return geo;
  }
}

const vtx = (c, k, z) => ({ x: c.pts[k][0], y: c.pts[k][1], z, c, k });

/** 2D outward normal at a ring vertex; at a sharp corner pick the edge normal the triangle faces. */
function outward(v, gn) {
  const { c, k } = v;
  if (!c.corner[k]) return [c.bis[k * 2], c.bis[k * 2 + 1]];
  const p = (k + c.n - 1) % c.n;
  const px = c.en[p * 2], py = c.en[p * 2 + 1], nx = c.en[k * 2], ny = c.en[k * 2 + 1];
  const hl = Math.hypot(gn[0], gn[1]);
  if (hl < 1e-6) return [c.bis[k * 2], c.bis[k * 2 + 1]];
  return Math.abs(gn[0] * px + gn[1] * py) > Math.abs(gn[0] * nx + gn[1] * ny) ? [px, py] : [nx, ny];
}

const FLAT_UP = [0, 0, 1];

/** Shading normal from a profile tangent (tu inward, tv up) at a ring vertex. side +1 front, -1 back. */
function profileNormal(v, gn, tu, tv, side) {
  const m = outward(v, gn);
  const x = m[0] * tv, y = m[1] * tv, z = side * tu;
  const l = Math.hypot(x, y, z) || 1;
  return [x / l, y / l, z / l];
}

/** Triangulate the strip between two nested rings with a zipper; null if it folds or does not tile the strip. */
function zipper(cA, cB) {
  const nA = cA.n, nB = cB.n;
  let j0 = 0, best = Infinity;
  for (let j = 0; j < nB; j++) {
    const d = (cB.pts[j][0] - cA.pts[0][0]) ** 2 + (cB.pts[j][1] - cA.pts[0][1]) ** 2;
    if (d < best) { best = d; j0 = j; }
  }
  const tris = [];
  let i = 0, j = j0, ia = 0, jb = 0;
  const d2 = (a, b) => (a[0] - b[0]) ** 2 + (a[1] - b[1]) ** 2;
  while (ia < nA || jb < nB) {
    let advA;
    if (ia >= nA) advA = false;
    else if (jb >= nB) advA = true;
    else advA = d2(cA.pts[(i + 1) % nA], cB.pts[j]) <= d2(cA.pts[i], cB.pts[(j + 1) % nB]);
    if (advA) { tris.push([[cA, i], [cA, (i + 1) % nA], [cB, j]]); i = (i + 1) % nA; ia++; }
    else { tris.push([[cA, i], [cB, (j + 1) % nB], [cB, j]]); j = (j + 1) % nB; jb++; }
  }
  let sum = 0, abs = 0;
  const signed = tris.map((t) => {
    const a = t[0][0].pts[t[0][1]], b = t[1][0].pts[t[1][1]], c = t[2][0].pts[t[2][1]];
    const s = ((b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])) / 2;
    sum += s; abs += Math.abs(s);
    return s;
  });
  const expected = Math.abs(Math.abs(cA.area) - Math.abs(cB.area));
  const sigma = Math.sign(sum) || 1;
  const tolA = 1e-7 * Math.max(Math.abs(cA.area), Math.abs(cB.area)) + 1e-14;
  if (Math.abs(abs - expected) > tolA * 10 || Math.abs(Math.abs(sum) - expected) > tolA * 10) return null;
  for (const s of signed) if (s * sigma < -1e-12) return null;
  return tris;
}

const pkey = (p) => `${p[0]},${p[1]}`;

/** True when triangles tile the polygon exactly: no zero-area triangle, every ring edge used by exactly one triangle, areas match. */
function tilesPolygon(tris, outer, holes) {
  const count = new Map();
  let sum = 0;
  for (const t of tris) {
    const p = t.map(([c, k]) => c.pts[k]);
    const a = Math.abs((p[1][0] - p[0][0]) * (p[2][1] - p[0][1]) - (p[1][1] - p[0][1]) * (p[2][0] - p[0][0])) / 2;
    if (a < 1e-13) return false;
    sum += a;
    for (let i = 0; i < 3; i++) {
      const a = pkey(p[i]), b = pkey(p[(i + 1) % 3]);
      const k = a < b ? `${a}|${b}` : `${b}|${a}`;
      count.set(k, (count.get(k) || 0) + 1);
    }
  }
  for (const c of [outer, ...holes]) {
    for (let i = 0; i < c.n; i++) {
      const a = pkey(c.pts[i]), b = pkey(c.pts[(i + 1) % c.n]);
      if (count.get(a < b ? `${a}|${b}` : `${b}|${a}`) !== 1) return false;
    }
  }
  const area = Math.abs(outer.area) - holes.reduce((s2, h) => s2 + Math.abs(h.area), 0);
  return Math.abs(sum - area) <= 1e-6 * Math.abs(outer.area) + 1e-12;
}

function earcutPolygon(outer, holes) {
  const refs = [];
  const mk = (c) => c.pts.map((p, k) => { refs.push([c, k]); return new THREE.Vector2(p[0], p[1]); });
  const contour = mk(outer);
  const hs = holes.map(mk);
  return THREE.ShapeUtils.triangulateShape(contour, hs).map((t) => t.map((i) => refs[i]));
}

/** Constrained Delaunay triangulation of a polygon with holes: keeps every ring vertex and edge, tolerates touching rings. */
function cdtPolygon(outer, holes) {
  const rings = [outer, ...holes];
  const index = new Map(), refs = [], pts = [];
  const id = (c, k) => {
    const key = pkey(c.pts[k]);
    let v = index.get(key);
    if (v === undefined) { v = pts.length; index.set(key, v); pts.push(c.pts[k]); refs.push([c, k]); }
    return v;
  };
  const edges = [];
  for (const c of rings) for (let k = 0; k < c.n; k++) edges.push([id(c, k), id(c, (k + 1) % c.n)]);
  const del = Delaunator.from(pts);
  const con = new Constrainautor(del);
  for (const [a, b] of edges) if (a !== b) con.constrainOne(a, b);
  const out = [];
  const T = del.triangles;
  for (let i = 0; i < T.length; i += 3) {
    const a = pts[T[i]], b = pts[T[i + 1]], c = pts[T[i + 2]];
    const x = (a[0] + b[0] + c[0]) / 3, y = (a[1] + b[1] + c[1]) / 3;
    let inside = 0;
    for (const r of rings) if (pointInRing(r.pts, x, y)) inside++;
    if (inside % 2 === 1) out.push([refs[T[i]], refs[T[i + 1]], refs[T[i + 2]]]);
  }
  return out;
}

/** Triangulate a polygon with holes: earcut first, constrained Delaunay when earcut does not tile it exactly. */
function triangulate(mesh, outer, holes) {
  const e = earcutPolygon(outer, holes);
  if (tilesPolygon(e, outer, holes)) { mesh.stats.earcut++; return e; }
  try {
    const d = cdtPolygon(outer, holes);
    if (tilesPolygon(d, outer, holes)) { mesh.stats.cdt++; return d; }
  } catch { /* fall through to the earcut result */ }
  mesh.stats.unsound++;
  return e;
}

/**
 * Build the extruded, bevelled solid for a set of polygons (one letter / island group).
 * @param {{outer:number[][], holes:number[][][]}[]} polys cleaned polygons in logo space (outer CCW, holes CW)
 * @param {Object} o
 * @param {number} o.depth distance between the side-wall tops of front and back (each wall ends where its profile starts)
 * @param {{inset:number,h:number,hard:boolean,tu:number,tv:number}[]} o.front front profile (absolute units)
 * @param {{inset:number,h:number,hard:boolean,tu:number,tv:number}[]} o.back back profile
 * @param {number} o.wallOffset outward offset of the side wall (outward bevels)
 * @param {'miter'|'round'} o.join
 * @param {number} o.miterLimit
 * @param {number} o.creaseAngle degrees
 * @param {number} o.uvScale
 * @param {number} o.tol curve tolerance in world units
 * @param {number} o.scale integer scale used for the polygon offsetter
 * @returns {THREE.BufferGeometry} groups 0 face, 1 bevel, 2 side; geometry.userData.stats holds triangle counts
 */
export function extrudePolys(polys, o) {
  let g = buildExtrusion(polys, o);
  // A triangulation that could not tile a strip (rings meeting exactly) is fixed by nudging the insets off the coincidence.
  for (const k of [0.9973, 1.0041, 0.9871, 1.0127, 0.9589, 1.0437]) {
    if (!g.userData.stats.unsound) break;
    const nudge = (prof) => prof.map((p) => ({ ...p, inset: p.inset * k }));
    g = buildExtrusion(polys, { ...o, front: nudge(o.front), back: nudge(o.back) });
  }
  return g;
}

/** Smallest distance of a cap from the mid-plane. */
const CAP_EPS = 0.002;

/**
 * Drop profile points that sit closer to the previous inset than the ring clean tolerance: such stair steps (a bevel scaled down to
 * a hairline stroke) cannot be told apart from rounding noise in the offset rings and leave the solid open. Risers (same inset) and the last point stay.
 */
function coarsen(profile, minGap) {
  const out = [profile[0]];
  for (let i = 1; i < profile.length; i++) {
    const gap = Math.abs(profile[i].inset - out[out.length - 1].inset);
    if (gap > 1e-9 && gap < minGap && i < profile.length - 1) continue;
    out.push(profile[i]);
  }
  return out;
}

function buildExtrusion(polys, opts) {
  const o = { ...opts, front: coarsen(opts.front, opts.tol * 0.25), back: coarsen(opts.back, opts.tol * 0.25) };
  let caches = ringCaches.get(polys);
  if (!caches) ringCaches.set(polys, (caches = new Map()));
  // Cleaning an offset ring may move it by up to the clean tolerance, so keep that far below the narrowest band.
  let gap = Infinity;
  for (const prof of [o.front, o.back]) {
    for (let i = 1; i < prof.length; i++) {
      const d = prof[i].inset - prof[i - 1].inset;
      if (d > 1e-9 && d < gap) gap = d;
    }
  }
  const cleanTol = Math.min(o.tol * 0.25, gap * 0.05);
  const ckey = [o.join, o.miterLimit, o.creaseAngle, o.scale, o.tol, cleanTol.toFixed(7)].join('|');
  let st = caches.get(ckey);
  if (!st) {
    st = {
      base: polys, cache: new Map(), join: o.join, miterLimit: o.miterLimit, tol: o.tol, scale: o.scale,
      cleanTol, pinchGap: Math.max(Math.min(o.tol * 0.2, gap * 0.1), 8 / o.scale), creaseCos: Math.cos((o.creaseAngle * Math.PI) / 180),
    };
    caches.set(ckey, st);
  }
  const mesh = new MeshBuilder(o.uvScale);
  const half = o.depth / 2;
  const W = o.wallOffset || 0;
  // The side wall ends where each profile starts. Built-in profiles start at height 0; a custom profile may start above or below it
  // (never so low that the wall disappears).
  const wallTop = (prof) => Math.max(half + (prof[0].h || 0), CAP_EPS);
  const topF = wallTop(o.front), topB = wallTop(o.back);

  // side wall
  const wall = ringsAt(st, W);
  const wallN = (v, gn) => { const m = outward(v, gn); return [m[0], m[1], 0]; };
  for (const poly of wall) {
    for (const c of [poly.outer, ...poly.holes]) {
      for (let k = 0; k < c.n; k++) {
        const k2 = (k + 1) % c.n;
        const a = vtx(c, k, topF), b = vtx(c, k2, topF), d = vtx(c, k2, -topB), e = vtx(c, k, -topB);
        mesh.tri(2, a, b, d, wallN);
        mesh.tri(2, a, d, e, wallN);
      }
    }
  }

  const sweep = (profile, side) => {
    const P = profile;
    const ringFor = [], keyFor = [];
    for (let i = 0; i < P.length; i++) {
      if (!i) { ringFor.push(ringsAt(st, W - P[0].inset)); keyFor.push(`${Math.round((W - P[0].inset) * 1e7)}`); }
      else if (Math.abs(P[i].inset - P[i - 1].inset) < 1e-9) { ringFor.push(ringFor[i - 1]); keyFor.push(keyFor[i - 1]); }
      else {
        const n = nestedRingsAt(st, ringFor[i - 1], keyFor[i - 1], W - P[i].inset);
        ringFor.push(n.rings); keyFor.push(n.key);
      }
    }
    const top = side > 0 ? topF : topB;
    // A profile that dips below its start is stopped just above the mid-plane so a thin extrusion never turns inside out.
    const zOf = (p) => side * Math.max(CAP_EPS, top + p.h - (P[0].h || 0));
    for (let i = 0; i + 1 < P.length; i++) {
      const p = P[i], q = P[i + 1];
      const A = ringFor[i], B = ringFor[i + 1];
      const zA = zOf(p), zB = zOf(q);
      if (Math.abs(q.inset - p.inset) < 1e-9) {
        const sign = Math.sign(q.h - p.h) || 1;
        const riserN = (v, gn) => { const m = outward(v, gn); return [m[0] * sign, m[1] * sign, 0]; };
        for (const poly of A) {
          for (const c of [poly.outer, ...poly.holes]) {
            for (let k = 0; k < c.n; k++) {
              const k2 = (k + 1) % c.n;
              mesh.tri(1, vtx(c, k, zA), vtx(c, k2, zA), vtx(c, k2, zB), riserN);
              mesh.tri(1, vtx(c, k, zA), vtx(c, k2, zB), vtx(c, k, zB), riserN);
            }
          }
        }
        continue;
      }
      const du = q.inset - p.inset, dh = q.h - p.h, sl = Math.hypot(du, dh) || 1;
      const segU = du / sl, segV = dh / sl;
      const inB = new Set();
      for (const poly of B) { inB.add(poly.outer); poly.holes.forEach((h) => inB.add(h)); }
      const bandN = (v, gn) => {
        const pt = inB.has(v.c) ? q : p;
        if (pt.hard || !Number.isFinite(pt.tu)) return profileNormal(v, gn, segU, segV, side);
        return profileNormal(v, gn, pt.tu, pt.tv, side);
      };
      const flatN = () => [0, 0, side];
      emitBand(mesh, A, B, zA, zB, inB, bandN, flatN, side);
    }
    // flat cap
    const last = P[P.length - 1];
    const capZ = zOf(last);
    const capN = () => [0, 0, side];
    for (const poly of ringFor[P.length - 1]) {
      for (const t of triangulate(mesh, poly.outer, poly.holes)) mesh.tri(0, vtx(t[0][0], t[0][1], capZ), vtx(t[1][0], t[1][1], capZ), vtx(t[2][0], t[2][1], capZ), capN, side);
    }
  };
  sweep(o.front, 1);
  sweep(o.back, -1);
  return mesh.build();
}

/** Triangulate the region between ring sets A (outer, height zA) and B (inner, height zB). */
function emitBand(mesh, A, B, zA, zB, inB, bandN, flatN, side) {
  const emit = (tris, nf, z) => {
    for (const t of tris) mesh.tri(1, ...t.map(([c, k]) => vtx(c, k, z(c))), nf, side);
  };
  const zOfContour = (c) => (inB.has(c) ? zB : zA);
  const claimed = new Set();
  const kidsOf = new Map(A.map((Q) => [Q, B.filter((b) => !claimed.has(b) && mostlyInside(b.outer, Q.outer) && !Q.holes.some((h) => mostlyInside(b.outer, h)) && claimed.add(b))]));
  // A ring whose vertices all graze the boundary of its parent still has to find one: take the polygon holding most of it.
  for (const b of B) {
    if (claimed.has(b)) continue;
    let best = null, bestN = 0;
    for (const Q of A) {
      const n = b.outer.pts.reduce((c, p) => c + (pointInRing(Q.outer.pts, p[0], p[1]) ? 1 : 0), 0);
      if (n > bestN) { bestN = n; best = Q; }
    }
    if (best) { kidsOf.get(best).push(b); claimed.add(b); }
  }
  for (const Q of A) {
    const kids = kidsOf.get(Q);
    if (!kids.length) {
      emit(triangulate(mesh, Q.outer, Q.holes), flatN, () => zA);
      continue;
    }
    // Every ring inside the strip belongs to the smallest kid hole around it, else to the main piece.
    const kidHoles = kids.flatMap((k) => k.holes.map((h) => ({ h, owner: k })));
    const smallestHole = (ring, skip) => {
      let best = null;
      for (const { h, owner } of kidHoles) {
        if (owner !== skip && mostlyInside(ring, h) && (!best || Math.abs(h.area) < Math.abs(best.area))) best = h;
      }
      return best;
    };
    const holesOf = new Map(kidHoles.map(({ h }) => [h, []]));
    const main = [];
    for (const k of kids) (holesOf.get(smallestHole(k.outer, k)) || main).push(k.outer);
    for (const h of Q.holes) {
      const c = smallestHole(h, null);
      if (c) holesOf.get(c).push(h);
      else if (!kids.some((k) => mostlyInside(h, k.outer))) main.push(h);
    }
    const pieces = [{ outer: Q.outer, holes: main }, ...kidHoles.map(({ h }) => ({ outer: h, holes: holesOf.get(h) }))];
    for (const pc of pieces) {
      let tris = null;
      if (pc.holes.length === 1) {
        tris = zipper(pc.outer, pc.holes[0]);
        if (tris) mesh.stats.zipper++;
      }
      if (!tris) tris = triangulate(mesh, pc.outer, pc.holes);
      emit(tris, bandN, zOfContour);
    }
  }
  for (const b of B) {
    if (claimed.has(b)) continue;
    emit(triangulate(mesh, b.outer, b.holes), bandN, () => zB);
  }
}
