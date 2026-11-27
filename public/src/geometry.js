import * as THREE from 'three';
import { SVGLoader } from 'three/addons/loaders/SVGLoader.js';
import { unionRings, cleanPolysSafe, resolvePinches } from './offset.js';
import { extrudePolys, thinnestStroke } from './extrude.js';
import { resolveBevel, buildProfile } from './bevel-profiles.js';

/**
 * @typedef {Object} PartInfo
 * @property {string} id part id from the SVG ("part-0")
 * @property {string} name readable name (data-name or id)
 * @property {number} index reading-order index
 * @property {string} color original fill '#rrggbb'
 * @property {number[]} center rest position of the part pivot in logo space [x,y,z]
 * @property {{min:number[],max:number[],size:number[]}} bbox bounding box in logo space
 * @property {number} normX 0..1 horizontal position of the part centre across the whole logo
 * @property {THREE.BufferGeometry} geometry geometry centred on its pivot, groups 0=face 1=bevel 2=side
 */

/**
 * @typedef {Object} ParsedLogo
 * @property {{id:string,name:string,color:string,shapes:THREE.Path[]}[]} parts raw parts (SVG space); `shapes` are the outline sub-paths with true curves, `shapes.fillRule` resolves holes and overlaps
 * @property {{scale:number,cx:number,cy:number,width:number,height:number}} fit SVG -> logo transform
 */

/** Curve tolerance (world units) for a quality setting; `curveSegments` 24 is the default quality. */
const TOL_BASE = 0.0008;
const curveTolerance = (fitWidth, curveSegments) => TOL_BASE * (fitWidth / 10) * (24 / Math.max(2, curveSegments));
const offsetScale = (fitWidth) => 1e6 / Math.max(fitWidth, 1e-3);

let lastParse = null;

/**
 * Parse normalized SVG text into per-part outlines. Curves stay true Beziers until `buildLogoParts` tessellates them
 * adaptively, so the fit never depends on a fixed sample count. The result is memoized per (text, width).
 * @param {string} svgText
 * @param {number} fitWidth world width the logo is scaled to
 * @returns {ParsedLogo}
 */
export function parseLogoSvg(svgText, fitWidth) {
  if (lastParse && lastParse.text === svgText && lastParse.fitWidth === fitWidth) return lastParse.parsed;
  const data = new SVGLoader().parse(svgText);
  const parts = [];
  data.paths.forEach((path, i) => {
    const subs = path.subPaths.filter((sp) => sp.curves.length);
    if (!subs.length) return;
    subs.fillRule = path.userData?.style?.fillRule === 'evenodd' ? 'evenodd' : 'nonzero';
    subs.legacyShapes = () => path.toShapes();
    const node = path.userData?.node;
    const id = node?.getAttribute?.('id') || `part-${i}`;
    parts.push({
      id,
      name: node?.getAttribute?.('data-name') || id,
      color: '#' + path.color.getHexString(),
      shapes: subs,
    });
  });
  const box = new THREE.Box2();
  for (const p of parts) for (const s of p.shapes) for (const v of s.getPoints(16)) box.expandByPoint(v);
  const width = box.max.x - box.min.x, height = box.max.y - box.min.y;
  const fit = { scale: fitWidth / (width || 1), cx: (box.min.x + box.max.x) / 2, cy: (box.min.y + box.max.y) / 2, width, height };
  const parsed = { parts, fit };
  lastParse = { text: svgText, fitWidth, parsed };
  return parsed;
}

/** Affine mapping from source shape space to logo space. */
export function svgTransform(fit) {
  return { sx: fit.scale, sy: -fit.scale, sz: -fit.scale, ox: -fit.cx * fit.scale, oy: fit.cy * fit.scale, fw: fit.scale * fit.width };
}

/** Sample one curve adaptively (deviation below `tol`), appending points after the start point. */
function sampleCurve(c, tol, out) {
  const flat = (p0, p1, p2, p3, depth) => {
    const dx = p3.x - p0.x, dy = p3.y - p0.y, l = Math.hypot(dx, dy);
    const d = (p) => (l < 1e-12 ? Math.hypot(p.x - p0.x, p.y - p0.y) : Math.abs((p.x - p0.x) * dy - (p.y - p0.y) * dx) / l);
    if (depth >= 16 || 0.75 * Math.max(d(p1), d(p2)) <= tol) { out.push([p3.x, p3.y]); return; }
    const m = (a, b) => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });
    const a = m(p0, p1), b = m(p1, p2), cc = m(p2, p3), ab = m(a, b), bc = m(b, cc), mid = m(ab, bc);
    flat(p0, a, ab, mid, depth + 1);
    flat(mid, bc, cc, p3, depth + 1);
  };
  switch (c.type) {
    case 'LineCurve': out.push([c.v2.x, c.v2.y]); break;
    case 'CubicBezierCurve': flat(c.v0, c.v1, c.v2, c.v3, 0); break;
    case 'QuadraticBezierCurve': {
      const q = (a, b, t) => ({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t });
      flat(c.v0, q(c.v0, c.v1, 2 / 3), q(c.v2, c.v1, 2 / 3), c.v2, 0);
      break;
    }
    case 'EllipseCurve': {
      const r = Math.max(Math.abs(c.xRadius), Math.abs(c.yRadius), 1e-9);
      const sweep = Math.abs(c.aEndAngle - c.aStartAngle);
      const step = 2 * Math.acos(Math.max(-1, 1 - Math.min(tol / r, 1)));
      const n = Math.max(2, Math.ceil(sweep / Math.max(step, 1e-3)));
      for (let i = 1; i <= n; i++) { const p = c.getPoint(i / n); out.push([p.x, p.y]); }
      break;
    }
    default: for (let i = 1; i <= 32; i++) { const p = c.getPoint(i / 32); out.push([p.x, p.y]); }
  }
}

function tessellate(path, tol) {
  const s = path.curves[0].getPoint(0);
  const pts = [[s.x, s.y]];
  for (const c of path.curves) sampleCurve(c, tol, pts);
  const f = pts[0], l = pts[pts.length - 1];
  if (pts.length > 1 && Math.hypot(f[0] - l[0], f[1] - l[1]) < tol * 1e-3) pts.pop();
  return pts;
}

const polyCache = new WeakMap();

/**
 * Clean polygons of a part in logo space: curves tessellated adaptively, fill rule applied, overlapping
 * sub-paths unioned, self-intersections resolved, duplicate and collinear points removed, winding normalized
 * (outer counter-clockwise, holes clockwise). Cached per part and quality.
 * @param {THREE.Path[]} shapes
 * @param {{sx:number,sy:number,ox:number,oy:number,fw:number}} xf
 * @param {number} curveSegments quality (24 = default)
 * @returns {{outer:number[][], holes:number[][][]}[]}
 */
export function partPolygons(shapes, xf, curveSegments) {
  const tol = curveTolerance(xf.fw, curveSegments);
  let per = polyCache.get(shapes);
  if (!per) polyCache.set(shapes, (per = new Map()));
  const key = `${xf.sx}|${xf.ox}|${xf.oy}|${tol}`;
  let polys = per.get(key);
  if (polys) return polys;
  const k = Math.abs(xf.sx);
  const rings = [];
  for (const sub of shapes) {
    const pts = tessellate(sub, tol / k);
    if (pts.length >= 3) rings.push(pts.map(([x, y]) => [x * xf.sx + xf.ox, y * xf.sy + xf.oy]));
  }
  const scale = offsetScale(xf.fw);
  polys = cleanPolysSafe(unionRings(rings, { fillRule: shapes.fillRule, scale }), tol * 0.25, undefined, { scale });
  polys = resolvePinches(polys, 2 / scale, tol * 0.2, tol * 0.25, undefined, scale);
  per.set(key, polys);
  return polys;
}

/**
 * Recentre a geometry on its bounding-box centre (in place).
 * @param {THREE.BufferGeometry} geo
 * @returns {{center:number[], bbox:{min:number[],max:number[],size:number[]}}} the pivot (in the original space) and original bbox
 */
export function centerGeometry(geo) {
  geo.computeBoundingBox();
  const bb = geo.boundingBox;
  const center = bb.getCenter(new THREE.Vector3());
  geo.translate(-center.x, -center.y, -center.z);
  geo.computeBoundingBox();
  geo.computeBoundingSphere();
  return {
    center: center.toArray(),
    bbox: { min: bb.min.toArray(), max: bb.max.toArray(), size: bb.getSize(new THREE.Vector3()).toArray() },
  };
}

/**
 * Build one part geometry with the given (already resolved) logo parameters.
 * @param {ParsedLogo} parsed
 * @param {number} rawIndex index into `parsed.parts`
 * @param {import('./schema.js').LogoParams} lp
 * @returns {PartInfo|null} null when the part is too small to build
 */
export function buildLogoPart(parsed, rawIndex, lp) {
  const xf = svgTransform(parsed.fit);
  const p = parsed.parts[rawIndex];
  const bev = resolveBevel(lp);
  const tol = curveTolerance(xf.fw, lp.curveSegments);
  const off = lp.partOffsets?.[p.id] || {};
  const polys = partPolygons(p.shapes, xf, lp.curveSegments);
  if (!polys.length) return null;
  const stroke = thinnestStroke(polys);
  const thin = bev.limit ? 0.45 * stroke : Infinity;
  const side = (b) => {
    const f = b.size > thin ? thin / b.size : 1;
    return { ...b, size: b.size * f, depth: b.depth * f };
  };
  const front = side(bev);
  const back = bev.linked ? front : side({ ...bev, ...Object.fromEntries(Object.entries(bev.back).filter(([, v]) => v !== undefined && v !== null)) });
  // Hairline parts (stroked artwork) read as fine wires, not deep fins: the default depth follows the stroke width.
  const k = lp.hairlineDepth ?? 10;
  const autoDepth = k > 0 && Number.isFinite(stroke) ? Math.min(lp.depth, stroke * k) : lp.depth;
  const geometry = extrudePolys(polys, {
    depth: Math.max(0.01, autoDepth + (off.depth || 0)),
    front: buildProfile(front), back: buildProfile(back),
    wallOffset: bev.mode === 'outward' ? Math.max(front.size, back.size) : 0,
    join: bev.join, miterLimit: bev.miterLimit, creaseAngle: lp.creaseAngle, uvScale: lp.uvScale,
    tol, scale: offsetScale(xf.fw),
  });
  const { center, bbox } = centerGeometry(geometry);
  center[2] += off.z || 0;
  return { id: p.id, name: p.name, index: 0, rawIndex, color: p.color, center, bbox, geometry, normX: 0 };
}

/** Set `normX` of every part from the horizontal extent of the whole logo. */
export function assignNormX(parts) {
  const minX = Math.min(...parts.map((p) => p.bbox.min[0])), maxX = Math.max(...parts.map((p) => p.bbox.max[0]));
  for (const p of parts) p.normX = (p.center[0] - minX) / (maxX - minX || 1);
}

/**
 * Build all part geometries for a parsed logo.
 * @param {ParsedLogo} parsed
 * @param {import('./schema.js').LogoParams} lp
 * @param {(id:string)=>import('./schema.js').LogoParams} [lpFor] per-part resolved parameters (per-object and per-group overrides); default: `lp` for every part
 * @returns {PartInfo[]}
 */
export function buildLogoParts(parsed, lp, lpFor = () => lp) {
  const skipped = [];
  const parts = [];
  parsed.parts.forEach((p, rawIndex) => {
    const info = buildLogoPart(parsed, rawIndex, lpFor(p.id));
    if (!info) { skipped.push(p.name || p.id); return; }
    info.index = parts.length;
    parts.push(info);
  });
  assignNormX(parts);
  parts.skipped = skipped;
  return parts;
}

/**
 * Outline groups of a part in logo space (outer counter-clockwise), the input format of fracture.js. They only pick
 * where shards start, so they keep the fixed-division sampling of v1 and shard layouts stay exactly as authored.
 * @param {THREE.Path[]} shapes
 * @param {{sx:number,sy:number,ox:number,oy:number}} xf
 * @param {number} divisions curve divisions
 * @returns {{outer:number[][], holes:number[][][]}[]}
 */
export function shapesToGroups(shapes, xf, divisions) {
  const conv = (pts) => {
    const out = pts.map((p) => [p.x * xf.sx + xf.ox, p.y * xf.sy + xf.oy]);
    const f = out[0], l = out[out.length - 1];
    if (out.length > 1 && Math.abs(f[0] - l[0]) < 1e-9 && Math.abs(f[1] - l[1]) < 1e-9) out.pop();
    return out;
  };
  const signed = (poly) => poly.reduce((s, a, i) => { const b = poly[(i + 1) % poly.length]; return s + a[0] * b[1] - b[0] * a[1]; }, 0);
  return shapes.legacyShapes().map((s) => {
    const { shape, holes } = s.extractPoints(divisions);
    const outer = conv(shape);
    if (signed(outer) < 0) outer.reverse();
    return { outer, holes: holes.map(conv) };
  });
}
