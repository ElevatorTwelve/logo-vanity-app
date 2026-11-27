// Robust polygon union / offset / stroke outlining on top of a vendored Clipper2 bundle (vendor/clipper2.js).
// Shared by the browser geometry builder and the server ingest. Polygons are { outer, holes } with points [x, y];
// outer rings come back counter-clockwise (y up) and holes clockwise.
import { Clipper64, ClipperOffset, JoinType, EndType, FillRule, ClipType, PolyTree64, makePath } from './vendor/clipper2.js';

const JOINS = { miter: JoinType.Miter, round: JoinType.Round, square: JoinType.Square, bevel: JoinType.Bevel };
const ENDS = { butt: EndType.Butt, square: EndType.Square, round: EndType.Round };

const toPath = (ring, s) => {
  const flat = new Array(ring.length * 2);
  for (let i = 0; i < ring.length; i++) { flat[i * 2] = Math.round(ring[i][0] * s); flat[i * 2 + 1] = Math.round(ring[i][1] * s); }
  return makePath(flat);
};
const fromPath = (path, s) => path.map((p) => [p.x / s, p.y / s]);

function treeToPolys(tree, s) {
  const out = [];
  const visit = (node) => {
    for (let i = 0; i < node.count; i++) {
      const c = node.child(i);
      if (!c.polygon || c.polygon.length < 3) continue;
      if (c.isHole) continue;
      const poly = { outer: fromPath(c.polygon, s), holes: [] };
      for (let j = 0; j < c.count; j++) {
        const h = c.child(j);
        if (h.polygon && h.polygon.length >= 3) poly.holes.push(fromPath(h.polygon, s));
        visit(h);
      }
      out.push(poly);
    }
  };
  visit(tree);
  return out;
}

const ringsOf = (polys) => polys.flatMap((p) => [p.outer, ...p.holes]);

/**
 * Union (with a fill rule) of arbitrary rings: resolves self-intersections, overlaps, winding and holes.
 * @param {number[][][]} rings
 * @param {{fillRule?:'nonzero'|'evenodd', scale?:number}} [o]
 * @returns {{outer:number[][], holes:number[][][]}[]}
 */
export function unionRings(rings, o = {}) {
  const s = o.scale || 1e5;
  const c = new Clipper64();
  c.addSubject(rings.filter((r) => r.length >= 3).map((r) => toPath(r, s)));
  const tree = new PolyTree64();
  c.execute(ClipType.Union, o.fillRule === 'evenodd' ? FillRule.EvenOdd : FillRule.NonZero, tree);
  return treeToPolys(tree, s);
}

/** a minus b, both polygon lists. */
export function differencePolys(a, b, o = {}) {
  const s = o.scale || 1e5;
  const c = new Clipper64();
  c.addSubject(ringsOf(a).map((r) => toPath(r, s)));
  if (b.length) c.addClip(ringsOf(b).map((r) => toPath(r, s)));
  const tree = new PolyTree64();
  c.execute(ClipType.Difference, FillRule.NonZero, tree);
  return treeToPolys(tree, s);
}

/** a intersected with b, both polygon lists. */
export function intersectPolys(a, b, o = {}) {
  const s = o.scale || 1e5;
  const c = new Clipper64();
  c.addSubject(ringsOf(a).map((r) => toPath(r, s)));
  c.addClip(ringsOf(b).map((r) => toPath(r, s)));
  const tree = new PolyTree64();
  c.execute(ClipType.Intersection, FillRule.NonZero, tree);
  return treeToPolys(tree, s);
}

/**
 * Offset polygons by a signed distance (positive grows, negative shrinks) with real join handling:
 * thin parts collapse, concave corners never cross, shapes split and merge.
 * @param {{outer:number[][], holes:number[][][]}[]} polys
 * @param {number} delta
 * @param {{join?:'miter'|'round'|'square'|'bevel', miterLimit?:number, arcTolerance?:number, scale?:number}} [o]
 */
export function offsetPolys(polys, delta, o = {}) {
  const s = o.scale || 1e5;
  if (Math.abs(delta) * s < 0.5) return polys;
  // Clipper's round joins need the arc tolerance well below the offset distance.
  const arc = Math.min(o.arcTolerance || 0.002, Math.abs(delta) / 4);
  const co = new ClipperOffset(o.miterLimit || 3, Math.max(arc * s, 0.01));
  co.addPaths(ringsOf(polys).map((r) => toPath(r, s)), JOINS[o.join] ?? JoinType.Miter, EndType.Polygon);
  const tree = new PolyTree64();
  co.execute(delta * s, tree);
  return treeToPolys(tree, s);
}

/**
 * Outline open or closed polylines into filled polygons, following SVG stroke rules: miter joins past the miter limit
 * fall back to a bevel, caps and joins are exact. Built as the union of one quad per segment plus a polygon per join and
 * cap, so zero-width necks and tiny segments cannot fold. Zero-length paths are not outlined here (see `dots`).
 * @param {{pts:number[][], closed:boolean}[]} paths
 * @param {number} width stroke width
 * @param {{cap?:'butt'|'square'|'round', join?:'miter'|'round'|'bevel', miterLimit?:number, arcTolerance?:number, scale?:number, dots?:number[][]}} [o]
 *   `dots` are centres of zero-length subpaths, drawn as discs (round cap) or axis-aligned squares (square cap).
 */
export function strokePolys(paths, width, o = {}) {
  const s = o.scale || 1e5;
  const h = width / 2;
  const join = o.join === 'round' || o.join === 'bevel' ? o.join : 'miter';
  const cap = o.cap === 'round' || o.cap === 'square' ? o.cap : 'butt';
  const miterLimit = Math.max(1, o.miterLimit || 4);
  const arcTol = Math.min(o.arcTolerance || width / 40, h / 2);
  const step = Math.min(0.6, Math.max(0.05, 2 * Math.acos(Math.max(-1, 1 - arcTol / h))));
  const rings = [];
  // Joins and caps start a few grid units inside the stroke body: sharing an exact edge with a segment quad would let
  // the integer rounding open hairline slits that split the union into stray islands.
  const ov = 3 / s;
  const add = (ring) => rings.push(ringArea(ring) < 0 ? ring.reverse() : ring);
  const arc = (c, nx, ny, delta) => {
    const n = Math.max(1, Math.ceil(Math.abs(delta) / step));
    const out = [];
    for (let i = 0; i <= n; i++) {
      const a = (delta * i) / n, ca = Math.cos(a), sa = Math.sin(a);
      out.push([c[0] + h * (nx * ca - ny * sa), c[1] + h * (nx * sa + ny * ca)]);
    }
    return out;
  };
  const dedupe = (pts, closed) => {
    const out = [];
    for (const p of pts) { const q = out[out.length - 1]; if (!q || Math.hypot(p[0] - q[0], p[1] - q[1]) > width * 1e-7) out.push(p); }
    if (closed) while (out.length > 1 && Math.hypot(out[0][0] - out[out.length - 1][0], out[0][1] - out[out.length - 1][1]) <= width * 1e-7) out.pop();
    return out;
  };
  for (const path of paths) {
    const pts = dedupe(path.pts, path.closed);
    const n = pts.length;
    if (n < 2) continue;
    const segCount = path.closed ? n : n - 1;
    const dirs = [];
    for (let i = 0; i < segCount; i++) {
      const a = pts[i], b = pts[(i + 1) % n], l = Math.hypot(b[0] - a[0], b[1] - a[1]);
      dirs.push([(b[0] - a[0]) / l, (b[1] - a[1]) / l]);
      const nx = (-(b[1] - a[1]) / l) * h, ny = ((b[0] - a[0]) / l) * h;
      add([[a[0] + nx, a[1] + ny], [b[0] + nx, b[1] + ny], [b[0] - nx, b[1] - ny], [a[0] - nx, a[1] - ny]]);
    }
    const joinAt = (v, d0, d1) => {
      const cross = d0[0] * d1[1] - d0[1] * d1[0], dot = d0[0] * d1[0] + d0[1] * d1[1];
      if (cross * cross < 1e-18 && dot > 0) return;
      const reversal = cross * cross < 1e-18;
      const sgn = reversal ? 1 : cross > 0 ? -1 : 1;
      const delta = reversal ? -Math.PI : Math.atan2(cross, dot);
      const n0 = [-d0[1] * sgn, d0[0] * sgn], n1 = [-d1[1] * sgn, d1[0] * sgn];
      const p0 = [v[0] + h * n0[0], v[1] + h * n0[1]], p1 = [v[0] + h * n1[0], v[1] + h * n1[1]];
      // c0 / c1 sit on the centre line just behind and ahead of the vertex, inside the two segment quads.
      const c0 = [v[0] - ov * d0[0], v[1] - ov * d0[1]], c1 = [v[0] + ov * d1[0], v[1] + ov * d1[1]];
      if (join === 'round') add([c0, ...arc(v, n0[0], n0[1], delta), c1]);
      else if (join === 'miter' && !reversal && 1 / Math.cos(Math.abs(delta) / 2) <= miterLimit) {
        const k = h / (1 + dot);
        add([c0, p0, [v[0] + (n0[0] + n1[0]) * k, v[1] + (n0[1] + n1[1]) * k], p1, c1]);
      } else add([c0, p0, p1, c1]);
    };
    for (let i = 1; i < segCount; i++) joinAt(pts[i], dirs[i - 1], dirs[i]);
    if (path.closed) joinAt(pts[0], dirs[segCount - 1], dirs[0]);
    else if (cap !== 'butt') {
      const endCap = (v, d) => {
        const nx = -d[1], ny = d[0];
        const bx = v[0] - ov * d[0], by = v[1] - ov * d[1];
        if (cap === 'round') add([[bx + h * nx, by + h * ny], ...arc(v, nx, ny, -Math.PI), [bx - h * nx, by - h * ny]]);
        else add([[bx + h * nx, by + h * ny], [v[0] + h * (nx + d[0]), v[1] + h * (ny + d[1])], [v[0] + h * (-nx + d[0]), v[1] + h * (-ny + d[1])], [bx - h * nx, by - h * ny]]);
      };
      endCap(pts[0], [-dirs[0][0], -dirs[0][1]]);
      endCap(pts[n - 1], dirs[segCount - 1]);
    }
  }
  if (cap !== 'butt') {
    for (const c of o.dots || []) {
      if (cap === 'round') add(arc(c, 1, 0, 2 * Math.PI).slice(0, -1));
      else add([[c[0] - h, c[1] - h], [c[0] + h, c[1] - h], [c[0] + h, c[1] + h], [c[0] - h, c[1] + h]]);
    }
  }
  return unionRings(rings, { scale: s });
}

/** Signed area (positive counter-clockwise). */
export function ringArea(ring) {
  let a = 0;
  for (let i = 0, n = ring.length; i < n; i++) { const p = ring[i], q = ring[(i + 1) % n]; a += p[0] * q[1] - q[0] * p[1]; }
  return a / 2;
}

/**
 * Drop duplicate points (closer than `dup`) and points that are collinear within `tol` (distance to the chord of their
 * neighbours).
 * @param {number[][]} ring
 * @param {number} tol
 * @param {number} [dup] default tol / 10
 */
export function cleanRing(ring, tol, dup = tol * 0.1) {
  const n0 = ring.length;
  if (n0 < 3) return [];
  const tol2 = tol * tol, dup2 = dup * dup;
  const prev = new Int32Array(n0), next = new Int32Array(n0), alive = new Uint8Array(n0).fill(1);
  for (let i = 0; i < n0; i++) { prev[i] = (i + n0 - 1) % n0; next[i] = (i + 1) % n0; }
  const removable = (i) => {
    const p = ring[i], a = ring[prev[i]], b = ring[next[i]];
    const abx = b[0] - a[0], aby = b[1] - a[1];
    const l2 = abx * abx + aby * aby;
    const pa2 = (p[0] - a[0]) ** 2 + (p[1] - a[1]) ** 2;
    if (pa2 < dup2) return true;
    let d2;
    if (l2 < 1e-30) d2 = pa2;
    else {
      const cr = (p[0] - a[0]) * aby - (p[1] - a[1]) * abx;
      const t = ((p[0] - a[0]) * abx + (p[1] - a[1]) * aby) / l2;
      d2 = t > 0 && t < 1 ? (cr * cr) / l2 : Infinity;
    }
    return d2 < tol2 * 0.04;
  };
  // Remove one vertex at a time and re-test its surviving neighbours, so a decision never rests on a stale neighbour.
  const stack = [];
  for (let i = n0 - 1; i >= 0; i--) stack.push(i);
  let n = n0;
  while (stack.length && n >= 3) {
    const i = stack.pop();
    if (!alive[i] || !removable(i)) continue;
    alive[i] = 0;
    n--;
    next[prev[i]] = next[i];
    prev[next[i]] = prev[i];
    stack.push(prev[i], next[i]);
  }
  if (n < 3) return [];
  let start = 0;
  while (!alive[start]) start++;
  const pts = [];
  for (let i = start, k = 0; k < n; i = next[i], k++) pts.push(ring[i]);
  return Math.abs(ringArea(pts)) > tol2 ? pts : [];
}

/** Clean every ring of a polygon list; drops degenerate polygons and holes. */
export function cleanPolys(polys, tol, dup) {
  const out = [];
  for (const p of polys) {
    const outer = cleanRing(p.outer, tol, dup);
    if (!outer.length) continue;
    out.push({ outer, holes: p.holes.map((h) => cleanRing(h, tol, dup)).filter((h) => h.length) });
  }
  return out;
}

/**
 * `cleanPolys` followed by a union when cleaning changed anything: dropping a vertex next to a neck narrower than the
 * tolerance can push an edge across the opposite wall, and the union resolves such a crossing into valid rings.
 */
export function cleanPolysSafe(polys, tol, dup, o = {}) {
  const out = cleanPolys(polys, tol, dup);
  const count = (list) => list.reduce((n, p) => n + p.outer.length + p.holes.reduce((m, h) => m + h.length, 0), 0);
  if (count(out) === count(polys)) return out;
  return unionRings(ringsOf(out), o);
}

/** Point in ring (even-odd). */
export function pointInRing(ring, x, y) {
  let c = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const a = ring[i], b = ring[j];
    if ((a[1] > y) !== (b[1] > y) && x < ((b[0] - a[0]) * (y - a[1])) / (b[1] - a[1]) + a[0]) c = !c;
  }
  return c;
}

/**
 * True when a vertex lies on (or within `eps` of) an edge that is not its own, or two vertices coincide: the outline
 * touches itself or another ring at a point, which would make the extruded wall non-manifold.
 * @param {{outer:number[][], holes:number[][][]}[]} polys
 * @param {number} eps
 */
export function touchesItself(polys, eps) {
  const rings = polys.flatMap((p) => [p.outer, ...p.holes]);
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const r of rings) for (const v of r) { if (v[0] < x0) x0 = v[0]; if (v[0] > x1) x1 = v[0]; if (v[1] < y0) y0 = v[1]; if (v[1] > y1) y1 = v[1]; }
  const cell = Math.max((Math.max(x1 - x0, y1 - y0) || 1) / 256, eps * 4);
  const grid = new Map();
  const key = (cx, cy) => cx * 73856093 ^ cy * 19349663;
  const edges = [];
  rings.forEach((r, ri) => {
    for (let i = 0; i < r.length; i++) {
      const a = r[i], b = r[(i + 1) % r.length], id = edges.length;
      edges.push([a, b, ri, i, (i + 1) % r.length]);
      const steps = Math.max(1, Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / cell));
      const seen = new Set();
      for (let s = 0; s <= steps; s++) {
        const cx = Math.floor((a[0] + ((b[0] - a[0]) * s) / steps - x0) / cell), cy = Math.floor((a[1] + ((b[1] - a[1]) * s) / steps - y0) / cell);
        for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) {
          const k = key(cx + dx, cy + dy);
          if (seen.has(k)) continue;
          seen.add(k);
          let list = grid.get(k);
          if (!list) grid.set(k, (list = []));
          list.push(id);
        }
      }
    }
  });
  const e2 = eps * eps;
  for (let ri = 0; ri < rings.length; ri++) {
    const r = rings[ri];
    for (let i = 0; i < r.length; i++) {
      const p = r[i];
      const list = grid.get(key(Math.floor((p[0] - x0) / cell), Math.floor((p[1] - y0) / cell)));
      if (!list) continue;
      for (const id of list) {
        const [a, b, rj, ia, ib] = edges[id];
        if (rj === ri && (ia === i || ib === i)) continue;
        const dx = b[0] - a[0], dy = b[1] - a[1], l2 = dx * dx + dy * dy;
        const t = l2 < 1e-30 ? 0 : Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / l2));
        const qx = a[0] + dx * t - p[0], qy = a[1] + dy * t - p[1];
        if (qx * qx + qy * qy < e2) return true;
      }
    }
  }
  return false;
}

/**
 * Pull apart rings that touch at a point or touch themselves (a pinched outline is not a manifold surface): shrink
 * slightly past the neck, then grow back by half that, so the contour moves by at most `gap / 2` and sharp corners keep
 * their miters. Features thinner than `2 * gap` vanish.
 */
export function separatePinches(polys, gap, o = {}) {
  const grow = { join: 'miter', miterLimit: 50, scale: o.scale };
  return offsetPolys(offsetPolys(polys, -gap, grow), gap / 2, grow);
}

/**
 * Repeat pinch separation and cleaning until no ring touches itself or another (cleaning can move a vertex back onto a
 * neck), widening the gap each round. Returns the polygons as they stand after the last round.
 */
export function resolvePinches(polys, eps, gap, cleanTol, dup, scale) {
  let out = polys;
  for (let k = 0; k < 3 && touchesItself(out, eps); k++) out = cleanPolysSafe(separatePinches(out, gap * (1 + k), { scale }), cleanTol, dup, { scale });
  return out;
}
