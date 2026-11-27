// Stroke outlining: turns stroked SVG geometry into filled polygons (as line-only subpaths) using real polygon offsets.
import { strokePolys, differencePolys, unionRings } from '../../public/src/offset.js';
import { flattenAdaptive, subBounds, unionBounds, degenerateDots } from './geom.js';

/** Points a document's stroked paths may flatten to before the file is rejected as too complex. */
const MAX_STROKE_POINTS = 300000;

const toSubs = (polys) => polys.flatMap((p) => [p.outer, ...p.holes]).map((ring) => ({
  start: ring[0],
  segs: ring.slice(1).map((pt) => ({ t: 'L', p: pt })),
  closed: true,
}));

/**
 * @param {object[]} subs subpaths in document space (closed flag = explicit Z)
 * @param {{width:number, cap:string, join:string, miterLimit:number, budget?:{left:number}}} st stroke style, width in the units of `subs`; `budget` is the point allowance shared by a whole document
 * @returns {{subs:object[], polys:object[], scale:number, tol:number, budget:{left:number}}} outlined stroke as filled subpaths
 */
export function outlineStroke(subs, st) {
  const dots = degenerateDots(subs);
  const b = unionBounds(subs.map(subBounds));
  const extent = Math.max(b.maxX - b.minX, b.maxY - b.minY, st.width) + st.width;
  const scale = 1e6 / extent;
  const tol = Math.max(st.width * 0.01, extent * 2e-5);
  const budget = st.budget || { left: MAX_STROKE_POINTS };
  const paths = subs.map((s) => ({ pts: flattenAdaptive(s, tol, budget), closed: Boolean(s.closed) }));
  const polys = strokePolys(paths, st.width, { cap: st.cap, join: st.join, miterLimit: st.miterLimit, scale, arcTolerance: tol, dots });
  return { subs: toSubs(polys), polys, scale, tol, budget };
}

/** Fill geometry with the stroke area removed, so a filled and stroked shape does not stack two surfaces. */
export function fillMinusStroke(subs, rule, stroke) {
  const rings = subs.map((s) => flattenAdaptive(s, stroke.tol / 2, stroke.budget));
  const fillPolys = unionRings(rings, { fillRule: rule, scale: stroke.scale });
  return toSubs(differencePolys(fillPolys, stroke.polys, { scale: stroke.scale }));
}
