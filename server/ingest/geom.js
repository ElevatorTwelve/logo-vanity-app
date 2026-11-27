// Path geometry: parsing, transforms, bounds, flattening, serialising.
// Subpath = { start:[x,y], segs:[{t:'L',p}|{t:'C',c1,c2,p}] } ; all subpaths are treated as closed (fill semantics).

import { IngestError } from './errors.js';

export const IDENTITY = [1, 0, 0, 1, 0, 0];

/** Coordinates beyond this are not artwork: they only produce infinities and runaway subdivision downstream. */
const MAX_COORD = 1e12;
const rangeError = () => new IngestError('The SVG contains numbers that are out of range.', 'Check the path data and transforms for huge or non-finite values (for example 1e400).', 422);

export function mul(m, n) {
  return [
    m[0] * n[0] + m[2] * n[1],
    m[1] * n[0] + m[3] * n[1],
    m[0] * n[2] + m[2] * n[3],
    m[1] * n[2] + m[3] * n[3],
    m[0] * n[4] + m[2] * n[5] + m[4],
    m[1] * n[4] + m[3] * n[5] + m[5],
  ];
}

export function applyPt(m, p) {
  return [m[0] * p[0] + m[2] * p[1] + m[4], m[1] * p[0] + m[3] * p[1] + m[5]];
}

export function parseTransform(str) {
  let m = IDENTITY;
  if (!str) return m;
  const re = /(matrix|translate|scale|rotate|skewX|skewY)\s*\(([^)]*)\)/g;
  let t;
  while ((t = re.exec(str))) {
    const a = t[2].split(/[\s,]+/).filter(Boolean).map(Number);
    let k = null;
    switch (t[1]) {
      case 'matrix': if (a.length === 6) k = a; break;
      case 'translate': k = [1, 0, 0, 1, a[0] || 0, a[1] || 0]; break;
      case 'scale': k = [a[0], 0, 0, a.length > 1 ? a[1] : a[0], 0, 0]; break;
      case 'rotate': {
        const r = ((a[0] || 0) * Math.PI) / 180;
        const c = Math.cos(r), s = Math.sin(r);
        k = [c, s, -s, c, 0, 0];
        if (a.length === 3) k = mul(mul([1, 0, 0, 1, a[1], a[2]], k), [1, 0, 0, 1, -a[1], -a[2]]);
        break;
      }
      case 'skewX': k = [1, 0, Math.tan(((a[0] || 0) * Math.PI) / 180), 1, 0, 0]; break;
      case 'skewY': k = [1, Math.tan(((a[0] || 0) * Math.PI) / 180), 0, 1, 0, 0]; break;
    }
    if (k && k.every(Number.isFinite)) {
      m = mul(m, k);
      if (!m.every((v) => Number.isFinite(v) && Math.abs(v) < MAX_COORD)) throw rangeError();
    } else if (k && a.some((v) => v === Infinity || v === -Infinity)) throw rangeError();
  }
  return m;
}

// ---- arc -> cubic --------------------------------------------------------
function arcToCubics(x1, y1, rx, ry, phiDeg, fa, fs, x2, y2) {
  if (rx === 0 || ry === 0 || (x1 === x2 && y1 === y2)) return [{ t: 'L', p: [x2, y2] }];
  rx = Math.abs(rx); ry = Math.abs(ry);
  const phi = (phiDeg * Math.PI) / 180;
  const cp = Math.cos(phi), sp = Math.sin(phi);
  const dx = (x1 - x2) / 2, dy = (y1 - y2) / 2;
  const x1p = cp * dx + sp * dy, y1p = -sp * dx + cp * dy;
  const lam = (x1p * x1p) / (rx * rx) + (y1p * y1p) / (ry * ry);
  if (lam > 1) { const s = Math.sqrt(lam); rx *= s; ry *= s; }
  const num = rx * rx * ry * ry - rx * rx * y1p * y1p - ry * ry * x1p * x1p;
  const den = rx * rx * y1p * y1p + ry * ry * x1p * x1p;
  let co = den === 0 ? 0 : Math.sqrt(Math.max(0, num / den));
  if (fa === fs) co = -co;
  const cxp = (co * rx * y1p) / ry, cyp = (-co * ry * x1p) / rx;
  const cx = cp * cxp - sp * cyp + (x1 + x2) / 2;
  const cy = sp * cxp + cp * cyp + (y1 + y2) / 2;
  const ang = (ux, uy, vx, vy) => {
    const a = Math.atan2(ux * vy - uy * vx, ux * vx + uy * vy);
    return a;
  };
  const th1 = ang(1, 0, (x1p - cxp) / rx, (y1p - cyp) / ry);
  let dth = ang((x1p - cxp) / rx, (y1p - cyp) / ry, (-x1p - cxp) / rx, (-y1p - cyp) / ry);
  if (!fs && dth > 0) dth -= 2 * Math.PI;
  else if (fs && dth < 0) dth += 2 * Math.PI;
  const nseg = Math.max(1, Math.ceil(Math.abs(dth) / (Math.PI / 2) - 1e-9));
  const d = dth / nseg;
  const k = (4 / 3) * Math.tan(d / 4);
  const out = [];
  let t = th1;
  const pt = (a) => {
    const ca = Math.cos(a), sa = Math.sin(a);
    return [cp * rx * ca - sp * ry * sa + cx, sp * rx * ca + cp * ry * sa + cy];
  };
  const dr = (a) => {
    const ca = Math.cos(a), sa = Math.sin(a);
    return [-cp * rx * sa - sp * ry * ca, -sp * rx * sa + cp * ry * ca];
  };
  for (let i = 0; i < nseg; i++) {
    const p0 = pt(t), p3 = pt(t + d);
    const d0 = dr(t), d3 = dr(t + d);
    out.push({
      t: 'C',
      c1: [p0[0] + k * d0[0], p0[1] + k * d0[1]],
      c2: [p3[0] - k * d3[0], p3[1] - k * d3[1]],
      p: i === nseg - 1 ? [x2, y2] : p3,
    });
    t += d;
  }
  return out;
}

// ---- path data parser ------------------------------------------------------
export function parsePathData(d) {
  const subs = [];
  if (!d) return subs;
  let i = 0;
  const n = d.length;
  const skip = () => { while (i < n && (d[i] === ' ' || d[i] === ',' || d[i] === '\n' || d[i] === '\t' || d[i] === '\r')) i++; };
  const numRe = /[-+]?(?:\d*\.\d+|\d+\.?)(?:[eE][-+]?\d+)?/y;
  const num = () => {
    skip();
    numRe.lastIndex = i;
    const m = numRe.exec(d);
    if (!m) return NaN;
    i = numRe.lastIndex;
    const v = parseFloat(m[0]);
    if (!Number.isFinite(v) || Math.abs(v) > MAX_COORD) throw rangeError();
    return v;
  };
  const flag = () => {
    skip();
    const c = d[i];
    if (c === '0' || c === '1') { i++; return Number(c); }
    return NaN;
  };

  let cur = null;
  let x = 0, y = 0, sx = 0, sy = 0;
  let lastCtl = null;
  let lastType = '';
  let prevCmd = '';
  const begin = (px, py) => { cur = { start: [px, py], segs: [] }; subs.push(cur); sx = px; sy = py; };
  const ensure = () => { if (!cur) begin(x, y); };
  const ARGS = { M: 2, L: 2, H: 1, V: 1, C: 6, S: 4, Q: 4, T: 2, A: 7 };

  while (true) {
    skip();
    if (i >= n) break;
    let cmd;
    if (/[a-zA-Z]/.test(d[i])) cmd = d[i++];
    else if (prevCmd && prevCmd.toUpperCase() !== 'Z') cmd = prevCmd === 'M' ? 'L' : prevCmd === 'm' ? 'l' : prevCmd;
    else break;
    prevCmd = cmd;
    const rel = cmd === cmd.toLowerCase();
    const C = cmd.toUpperCase();
    if (C === 'Z') {
      if (cur) { cur.closed = true; x = sx; y = sy; cur = null; }
      lastCtl = null; lastType = 'Z';
      continue;
    }
    const nargs = ARGS[C];
    if (!nargs) break;
    const a = [];
    for (let k = 0; k < nargs; k++) a.push(C === 'A' && (k === 3 || k === 4) ? flag() : num());
    if (a.some(Number.isNaN)) break;
    const ox = rel ? x : 0, oy = rel ? y : 0;
    switch (C) {
      case 'M': x = a[0] + ox; y = a[1] + oy; begin(x, y); lastCtl = null; break;
      case 'L': ensure(); x = a[0] + ox; y = a[1] + oy; cur.segs.push({ t: 'L', p: [x, y] }); lastCtl = null; break;
      case 'H': ensure(); x = a[0] + ox; cur.segs.push({ t: 'L', p: [x, y] }); lastCtl = null; break;
      case 'V': ensure(); y = a[0] + oy; cur.segs.push({ t: 'L', p: [x, y] }); lastCtl = null; break;
      case 'C': {
        ensure();
        const c1 = [a[0] + ox, a[1] + oy], c2 = [a[2] + ox, a[3] + oy], p = [a[4] + ox, a[5] + oy];
        cur.segs.push({ t: 'C', c1, c2, p }); lastCtl = c2; x = p[0]; y = p[1]; break;
      }
      case 'S': {
        ensure();
        const c1 = lastCtl && (lastType === 'C' || lastType === 'S') ? [2 * x - lastCtl[0], 2 * y - lastCtl[1]] : [x, y];
        const c2 = [a[0] + ox, a[1] + oy], p = [a[2] + ox, a[3] + oy];
        cur.segs.push({ t: 'C', c1, c2, p }); lastCtl = c2; x = p[0]; y = p[1]; break;
      }
      case 'Q': case 'T': {
        ensure();
        let q, p;
        if (C === 'Q') { q = [a[0] + ox, a[1] + oy]; p = [a[2] + ox, a[3] + oy]; }
        else {
          q = lastCtl && (lastType === 'Q' || lastType === 'T') ? [2 * x - lastCtl[0], 2 * y - lastCtl[1]] : [x, y];
          p = [a[0] + ox, a[1] + oy];
        }
        cur.segs.push({
          t: 'C',
          c1: [x + (2 / 3) * (q[0] - x), y + (2 / 3) * (q[1] - y)],
          c2: [p[0] + (2 / 3) * (q[0] - p[0]), p[1] + (2 / 3) * (q[1] - p[1])],
          p,
        });
        lastCtl = q; x = p[0]; y = p[1]; break;
      }
      case 'A': {
        ensure();
        const p = [a[5] + ox, a[6] + oy];
        for (const s of arcToCubics(x, y, a[0], a[1], a[2], a[3], a[4], p[0], p[1])) cur.segs.push(s);
        x = p[0]; y = p[1]; lastCtl = null; break;
      }
    }
    lastType = C;
  }
  return subs;
}

export function transformSubs(subs, m) {
  const pt = (p) => {
    const q = applyPt(m, p);
    if (!(Math.abs(q[0]) < MAX_COORD && Math.abs(q[1]) < MAX_COORD)) throw rangeError();
    return q;
  };
  return subs.map((s) => ({
    closed: s.closed,
    start: pt(s.start),
    segs: s.segs.map((g) => (g.t === 'L' ? { t: 'L', p: pt(g.p) } : { t: 'C', c1: pt(g.c1), c2: pt(g.c2), p: pt(g.p) })),
  }));
}

export function rectSubs(x, y, w, h, rx = 0, ry = 0) {
  if (rx <= 0 && ry <= 0) {
    return [{ start: [x, y], segs: [{ t: 'L', p: [x + w, y] }, { t: 'L', p: [x + w, y + h] }, { t: 'L', p: [x, y + h] }] }];
  }
  rx = Math.min(rx || ry, w / 2); ry = Math.min(ry || rx, h / 2);
  const d = `M${x + rx} ${y}H${x + w - rx}A${rx} ${ry} 0 0 1 ${x + w} ${y + ry}V${y + h - ry}A${rx} ${ry} 0 0 1 ${x + w - rx} ${y + h}H${x + rx}A${rx} ${ry} 0 0 1 ${x} ${y + h - ry}V${y + ry}A${rx} ${ry} 0 0 1 ${x + rx} ${y}Z`;
  return parsePathData(d);
}

export function ellipseSubs(cx, cy, rx, ry) {
  const d = `M${cx + rx} ${cy}A${rx} ${ry} 0 0 1 ${cx} ${cy + ry}A${rx} ${ry} 0 0 1 ${cx - rx} ${cy}A${rx} ${ry} 0 0 1 ${cx} ${cy - ry}A${rx} ${ry} 0 0 1 ${cx + rx} ${cy}Z`;
  return parsePathData(d);
}

export function polySubs(pointsStr, closed = true) {
  const v = (pointsStr || '').split(/[\s,]+/).filter(Boolean).map(Number);
  if (v.length < 6 || v.some(Number.isNaN)) return [];
  const segs = [];
  for (let i = 2; i + 1 < v.length; i += 2) segs.push({ t: 'L', p: [v[i], v[i + 1]] });
  return [{ start: [v[0], v[1]], segs, closed }];
}

// ---- bounds / flatten --------------------------------------------------------
function cubicExtrema(p0, p1, p2, p3) {
  const ts = [];
  for (let k = 0; k < 2; k++) {
    const a = -p0[k] + 3 * p1[k] - 3 * p2[k] + p3[k];
    const b = 2 * (p0[k] - 2 * p1[k] + p2[k]);
    const c = p1[k] - p0[k];
    if (Math.abs(a) < 1e-12) {
      if (Math.abs(b) > 1e-12) ts.push(-c / b);
    } else {
      const disc = b * b - 4 * a * c;
      if (disc >= 0) {
        const s = Math.sqrt(disc);
        ts.push((-b + s) / (2 * a), (-b - s) / (2 * a));
      }
    }
  }
  return ts.filter((t) => t > 0 && t < 1);
}

const cub = (p0, p1, p2, p3, t) => {
  const u = 1 - t;
  return [
    u * u * u * p0[0] + 3 * u * u * t * p1[0] + 3 * u * t * t * p2[0] + t * t * t * p3[0],
    u * u * u * p0[1] + 3 * u * u * t * p1[1] + 3 * u * t * t * p2[1] + t * t * t * p3[1],
  ];
};

export function subBounds(sub) {
  let minX = sub.start[0], maxX = minX, minY = sub.start[1], maxY = minY;
  const add = (p) => {
    if (p[0] < minX) minX = p[0]; if (p[0] > maxX) maxX = p[0];
    if (p[1] < minY) minY = p[1]; if (p[1] > maxY) maxY = p[1];
  };
  let prev = sub.start;
  for (const s of sub.segs) {
    if (s.t === 'L') add(s.p);
    else {
      add(s.p);
      for (const t of cubicExtrema(prev, s.c1, s.c2, s.p)) add(cub(prev, s.c1, s.c2, s.p, t));
    }
    prev = s.p;
  }
  return { minX, minY, maxX, maxY };
}

export function unionBounds(bs) {
  const r = { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity };
  for (const b of bs) {
    r.minX = Math.min(r.minX, b.minX); r.minY = Math.min(r.minY, b.minY);
    r.maxX = Math.max(r.maxX, b.maxX); r.maxY = Math.max(r.maxY, b.maxY);
  }
  return r;
}

const MAX_SUB_POINTS = 50000;

export function flatten(sub, steps = 12) {
  const pts = [sub.start];
  let prev = sub.start;
  for (const s of sub.segs) {
    if (s.t === 'L') pts.push(s.p);
    else {
      for (let i = 1; i <= steps; i++) pts.push(cub(prev, s.c1, s.c2, s.p, i / steps));
    }
    prev = s.p;
  }
  // drop duplicate closing point
  const f = pts[0], l = pts[pts.length - 1];
  if (pts.length > 1 && Math.abs(f[0] - l[0]) < 1e-9 && Math.abs(f[1] - l[1]) < 1e-9) pts.pop();
  return pts;
}

/**
 * Flatten a subpath adaptively: every curve is subdivided until the polyline deviates less than `tol` from it.
 * Returns the points without a duplicated closing point. A subpath stops subdividing at `MAX_SUB_POINTS` points, and
 * `budget` ({left:number}, shared by a whole document) throws a 422 ingest error once it is spent.
 */
export function flattenAdaptive(sub, tol, budget = null) {
  const pts = [sub.start];
  let prev = sub.start;
  const dist = (p, a, b) => {
    const dx = b[0] - a[0], dy = b[1] - a[1], l2 = dx * dx + dy * dy;
    if (l2 < 1e-30) return Math.hypot(p[0] - a[0], p[1] - a[1]);
    return Math.abs((p[0] - a[0]) * dy - (p[1] - a[1]) * dx) / Math.sqrt(l2);
  };
  const mid = (a, b) => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
  const rec = (p0, p1, p2, p3, depth) => {
    const dev = 0.75 * Math.max(dist(p1, p0, p3), dist(p2, p0, p3));
    // A non-finite deviation (overflowing coordinates) counts as flat instead of recursing to the maximum depth.
    if (depth >= 18 || pts.length >= MAX_SUB_POINTS || !(dev > tol)) { pts.push(p3); return; }
    const a = mid(p0, p1), b = mid(p1, p2), c = mid(p2, p3), ab = mid(a, b), bc = mid(b, c), m = mid(ab, bc);
    rec(p0, a, ab, m, depth + 1);
    rec(m, bc, c, p3, depth + 1);
  };
  for (const g of sub.segs) {
    if (g.t === 'L') pts.push(g.p);
    else rec(prev, g.c1, g.c2, g.p, 0);
    prev = g.p;
  }
  if (budget) {
    budget.left -= pts.length;
    if (budget.left < 0) throw new IngestError('The stroked artwork is too complex.', 'Simplify the strokes (fewer or smoother curves), or expand them to outlines before exporting.', 422);
  }
  const f = pts[0], l = pts[pts.length - 1];
  if (pts.length > 1 && Math.abs(f[0] - l[0]) < 1e-9 && Math.abs(f[1] - l[1]) < 1e-9) pts.pop();
  return pts;
}

/** Centres of subpaths with no length (a lone `M x y Z` or `M x y L x y`): they draw dots with round or square caps. */
export function degenerateDots(subs, eps = 1e-9) {
  const out = [];
  for (const s of subs) {
    if (!s.segs.length && !s.closed) continue;
    const near = (p) => Math.abs(p[0] - s.start[0]) <= eps && Math.abs(p[1] - s.start[1]) <= eps;
    if (s.segs.every((g) => near(g.p) && (g.t === 'L' || (near(g.c1) && near(g.c2))))) out.push(s.start);
  }
  return out;
}

/** Remove zero-length segments (exact or near duplicate points) from subpaths; drops subpaths that collapse. */
export function cleanSubs(subs, eps = 1e-6) {
  const same = (a, b) => Math.abs(a[0] - b[0]) < eps && Math.abs(a[1] - b[1]) < eps;
  const out = [];
  for (const s of subs) {
    const segs = [];
    let prev = s.start;
    for (const g of s.segs) {
      if (same(g.p, prev) && (g.t === 'L' || (same(g.c1, prev) && same(g.c2, prev)))) continue;
      segs.push(g);
      prev = g.p;
    }
    if (segs.length) out.push({ ...s, segs });
  }
  return out;
}

export function signedArea(poly) {
  let a = 0;
  for (let i = 0, n = poly.length; i < n; i++) {
    const p = poly[i], q = poly[(i + 1) % n];
    a += p[0] * q[1] - q[0] * p[1];
  }
  return a / 2;
}

// Winding number of polygon around point (positive for counter-clockwise in a y-up frame).
export function winding(poly, px, py) {
  let w = 0;
  for (let i = 0, n = poly.length; i < n; i++) {
    const a = poly[i], b = poly[(i + 1) % n];
    if (a[1] <= py) {
      if (b[1] > py && (b[0] - a[0]) * (py - a[1]) - (px - a[0]) * (b[1] - a[1]) > 0) w++;
    } else if (b[1] <= py && (b[0] - a[0]) * (py - a[1]) - (px - a[0]) * (b[1] - a[1]) < 0) w--;
  }
  return w;
}

export function insideEO(poly, px, py) {
  let c = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[i], b = poly[j];
    if ((a[1] > py) !== (b[1] > py) && px < ((b[0] - a[0]) * (py - a[1])) / (b[1] - a[1]) + a[0]) c = !c;
  }
  return c;
}

// ---- serialise -----------------------------------------------------------------
export function fmt(v) {
  const r = Math.round(v * 10000) / 10000;
  return Object.is(r, -0) ? '0' : String(r);
}

export function subsToD(subs) {
  const out = [];
  for (const s of subs) {
    let d = `M${fmt(s.start[0])} ${fmt(s.start[1])}`;
    for (const g of s.segs) {
      d += g.t === 'L'
        ? `L${fmt(g.p[0])} ${fmt(g.p[1])}`
        : `C${fmt(g.c1[0])} ${fmt(g.c1[1])} ${fmt(g.c2[0])} ${fmt(g.c2[1])} ${fmt(g.p[0])} ${fmt(g.p[1])}`;
    }
    out.push(d + 'Z');
  }
  return out.join('');
}
