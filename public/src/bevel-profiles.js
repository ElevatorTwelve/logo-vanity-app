// Bevel profiles: an ordered list of (inset, height) points swept around a letter outline.
// A point is { u, v, hard? } in unit space: u = inset from the outline as a fraction of the bevel size (0 at the side wall,
// 1 where the flat cap starts), v = height above the side-wall top as a fraction of the bevel depth. u never decreases;
// equal u gives a vertical riser. Smooth points carry a tangent (tu, tv) so round bevels shade without facets.

/**
 * @typedef {Object} BevelParams
 * @property {string} preset preset id from BEVEL_PRESETS, or 'custom' (then `points` is the profile)
 * @property {{u:number,v:number,hard?:boolean}[]} [points] user profile for the 'custom' preset (u 0..1 never decreasing, v -0.5..1.5)
 * @property {number} [size] inset in world units (default: logo.bevelSize)
 * @property {number} [depth] bevel height in world units (default: logo.bevelThickness)
 * @property {number} [segments] bands for curved profiles (default: logo.bevelSegments)
 * @property {number} bulge -1 (concave) .. 1 (convex), added to the preset's own curvature
 * @property {'inward'|'outward'} mode inward keeps the letter's silhouette in the middle of its depth; outward grows the letter
 * @property {'miter'|'round'} join corner join of the inset outline
 * @property {number} miterLimit longest miter as a multiple of the inset
 * @property {boolean} limit clamp the bevel so it never exceeds the local stroke width (avoids self-intersection)
 * @property {boolean} linked back cap mirrors the front cap
 * @property {{preset?:string,points?:{u:number,v:number,hard?:boolean}[],size?:number,depth?:number,segments?:number,bulge?:number}} back overrides for the back cap when unlinked
 */

export const BEVEL_DEFAULTS = {
  preset: 'round', bulge: 0, mode: 'inward', join: 'miter', miterLimit: 3, limit: true, linked: true, back: {},
};

const pt = (u, v, hard = true) => ({ u, v, hard });

// Deco Ridge: three crisp stairs on the outer edge (steep riser, nearly flat tread, each about a tenth of the bevel width),
// then one wide sharp chamfer that climbs almost to the stroke centre (a hipped roof on straight strokes), narrow flat cap.
function decoPoints() {
  const pts = [pt(0, 0)];
  for (let i = 0; i < 3; i++) {
    const u = i * 0.1, v = i * 0.075;
    pts.push(pt(u + 0.018, v + 0.065), pt(u + 0.1, v + 0.075));
  }
  const u0 = 0.3, v0 = 0.225;
  for (let k = 1; k <= 3; k++) pts.push(pt(u0 + ((0.93 - u0) * k) / 3, v0 + ((1 - v0) * k) / 3));
  pts.push(pt(1, 1));
  return pts;
}

/**
 * Named bevel presets. `curve` presets are superellipse families controlled by `base` (curvature) and the bulge slider;
 * `poly` presets are hand-placed points. `suggest` is applied when the preset is picked in the panel.
 */
export const BEVEL_PRESETS = [
  { id: 'round', name: 'Round', kind: 'curve', base: 0.5, suggest: { size: 0.07, depth: 0.07, segments: 6 } },
  { id: 'chamfer', name: 'Chamfer', kind: 'curve', base: 0, flat: true, suggest: { size: 0.08, depth: 0.08, segments: 1 } },
  { id: 'step', name: 'Step', kind: 'poly', points: [pt(0, 0), pt(0, 0.5), pt(0.5, 0.5), pt(0.5, 1), pt(1, 1)], suggest: { size: 0.12, depth: 0.1, segments: 1 } },
  { id: 'double-step', name: 'Double Step', kind: 'poly', points: [pt(0, 0), pt(0, 0.34), pt(0.34, 0.34), pt(0.34, 0.67), pt(0.67, 0.67), pt(0.67, 1), pt(1, 1)], suggest: { size: 0.16, depth: 0.12, segments: 1 } },
  { id: 'cove', name: 'Cove', kind: 'curve', base: -0.5, suggest: { size: 0.1, depth: 0.1, segments: 8 } },
  { id: 'pillow', name: 'Pillow', kind: 'curve', base: 0.8, suggest: { size: 0.2, depth: 0.22, segments: 10 } },
  {
    id: 'engraved', name: 'Engraved Inset', kind: 'poly',
    points: [pt(0, 0), pt(0.1, 0.9), pt(0.2, 1), pt(0.3, 1), pt(0.38, 0.35), pt(0.5, 0.35)],
    suggest: { size: 0.22, depth: 0.1, segments: 1 },
  },
  { id: 'deco-ridge', name: 'Deco Ridge', kind: 'poly', points: decoPoints(), suggest: { size: 0.34, depth: 0.3, segments: 1 } },
];

/** The user-made profile. Not in BEVEL_PRESETS (it has no fixed shape); its points live in `bevel.points`. */
export const CUSTOM_PRESET = { id: 'custom', name: 'Custom', kind: 'custom', suggest: { size: 0.1, depth: 0.1, segments: 2 } };

/** Limits of a custom point: v may leave 0..1 for ridges and grooves. */
export const POINT_V = [-0.5, 1.5];
export const MAX_POINTS = 48;

const BY_ID = new Map([...BEVEL_PRESETS, CUSTOM_PRESET].map((p) => [p.id, p]));
export const getBevelPreset = (id) => BY_ID.get(id) || BY_ID.get('round');

/** Merge the legacy flat fields (bevelSize / bevelThickness / bevelSegments) and `logo.bevel` into one parameter set. */
export function resolveBevel(lp) {
  const b = { ...BEVEL_DEFAULTS, ...(lp.bevel || {}) };
  const segments = Math.round(b.segments ?? lp.bevelSegments ?? 1);
  const off = segments < 1 && getBevelPreset(b.preset).kind === 'curve';
  return {
    ...b,
    size: off ? 0 : Math.max(0, b.size ?? lp.bevelSize ?? 0),
    depth: off ? 0 : Math.max(0, b.depth ?? lp.bevelThickness ?? 0),
    segments: Math.max(1, segments),
    back: b.back || {},
  };
}

/**
 * Clean user points: finite numbers, v inside POINT_V, u never decreasing, the first point at u = 0 and the last at u = 1,
 * identical neighbours dropped. Returns null when fewer than two points remain.
 * @param {unknown} src
 * @returns {{u:number,v:number,hard:boolean}[]|null}
 */
export function cleanPoints(src) {
  if (!Array.isArray(src)) return null;
  const out = [];
  for (const p of src.slice(0, MAX_POINTS)) {
    if (!p || typeof p !== 'object' || !Number.isFinite(p.u) || !Number.isFinite(p.v)) continue;
    const u = Math.min(1, Math.max(out.length ? out.at(-1).u : 0, p.u));
    const v = Math.min(POINT_V[1], Math.max(POINT_V[0], p.v));
    const q = out.at(-1);
    if (q && Math.abs(q.u - u) < 1e-6 && Math.abs(q.v - v) < 1e-6) continue;
    out.push({ u, v, hard: p.hard === true });
  }
  if (out.length < 2) return null;
  out[0].u = 0;
  out.at(-1).u = 1;
  return out;
}

/** Points of a built-in preset as editable custom points (curve presets are sampled, with the bulge baked in). */
export function presetToPoints(presetId, bulge = 0) {
  const preset = getBevelPreset(presetId);
  if (preset.kind === 'custom') return null;
  const unit = unitProfile(presetId, preset.flat && !bulge ? 1 : 4, bulge);
  const uMax = unit.at(-1).u || 1;
  return cleanPoints(unit.map((p) => ({ u: Math.round((p.u / uMax) * 1000) / 1000, v: Math.round(p.v * 1000) / 1000, hard: p.hard })));
}

const hermite = (a, b, ma, mb, t) => {
  const t2 = t * t, t3 = t2 * t;
  return a * (2 * t3 - 3 * t2 + 1) + ma * (t3 - 2 * t2 + t) + b * (-2 * t3 + 3 * t2) + mb * (t3 - t2);
};
const hermiteD = (a, b, ma, mb, t) => {
  const t2 = t * t;
  return a * (6 * t2 - 6 * t) + ma * (3 * t2 - 4 * t + 1) + b * (-6 * t2 + 6 * t) + mb * (3 * t2 - 2 * t);
};

/**
 * Sample a custom profile: hard points stay corners, smooth points are joined by cubic Hermite spans whose u never goes back
 * (Catmull-Rom tangents, limited so each span is monotone in u) and carry unit tangents for smooth shading.
 */
function customProfile(points, segments) {
  const pts = cleanPoints(points) || [{ u: 0, v: 0, hard: true }, { u: 1, v: 1, hard: true }];
  const n = pts.length;
  const seg = Math.max(1, Math.round(segments));
  // Catmull-Rom tangent of each point (end points use the chord), per unit of span parameter
  const tan = pts.map((_, i) => {
    const a = pts[Math.max(0, i - 1)], b = pts[Math.min(n - 1, i + 1)];
    const k = i === 0 || i === n - 1 ? 1 : 0.5;
    return [(b.u - a.u) * k, (b.v - a.v) * k];
  });
  const unitTan = (i) => {
    if (pts[i].hard) return { tu: NaN, tv: NaN };
    const [tu, tv] = tan[i];
    const l = Math.hypot(tu, tv);
    return l > 1e-9 ? { tu: tu / l, tv: tv / l } : { tu: NaN, tv: NaN };
  };
  // End tangent of one span: a hard end follows the chord; a smooth end is limited to the monotone range [0, 3 du] in u
  // (v scaled with it so the direction is kept).
  const endTan = (i, du, chord) => {
    if (pts[i].hard) return chord;
    const [mu, mv] = tan[i];
    if (mu <= 0) return [0, mv];
    const s = mu > 3 * du ? (3 * du) / mu : 1;
    return [mu * s, mv * s];
  };
  const out = [{ ...pts[0], ...unitTan(0) }];
  for (let i = 0; i + 1 < n; i++) {
    const a = pts[i], b = pts[i + 1];
    const du = b.u - a.u;
    if (!((a.hard && b.hard) || du < 1e-9 || seg === 1)) {
      const chord = [du, b.v - a.v];
      const ma = endTan(i, du, chord), mb = endTan(i + 1, du, chord);
      for (let k = 1; k < seg; k++) {
        const t = k / seg;
        const du2 = hermiteD(a.u, b.u, ma[0], mb[0], t), dv2 = hermiteD(a.v, b.v, ma[1], mb[1], t);
        const l = Math.hypot(du2, dv2) || 1;
        out.push({ u: Math.min(b.u, Math.max(out.at(-1).u, hermite(a.u, b.u, ma[0], mb[0], t))), v: hermite(a.v, b.v, ma[1], mb[1], t), hard: false, tu: du2 / l, tv: dv2 / l });
      }
    }
    out.push({ ...b, ...unitTan(i + 1) });
  }
  return out.map((p) => (p.hard || Number.isFinite(p.tu) ? p : { u: p.u, v: p.v, hard: true }));
}

/** Unit-space profile points for a preset: [{u, v, hard, tu?, tv?}] from the outline (0,0) to the cap edge (1, v). */
export function unitProfile(presetId, segments, bulge, points) {
  const preset = getBevelPreset(presetId);
  if (preset.kind === 'custom') return customProfile(points, segments);
  if (preset.kind === 'poly') return preset.points.map((p) => ({ ...p }));
  const t = Math.max(-1, Math.min(1, preset.base + (bulge || 0)));
  const concave = t < 0;
  const p = 1 + 2 * Math.abs(t);
  const n = preset.flat && Math.abs(bulge || 0) < 1e-6 ? 1 : Math.max(1, Math.round(segments));
  const e = 2 / p;
  const out = [];
  for (let i = 0; i <= n; i++) {
    const th = (i / n) * (Math.PI / 2);
    const c = Math.cos(th), s = Math.sin(th);
    let U = 1 - Math.pow(Math.max(c, 0), e), V = Math.pow(Math.max(s, 0), e);
    let dU = e * Math.pow(Math.max(c, 1e-9), e - 1) * s, dV = e * Math.pow(Math.max(s, 1e-9), e - 1) * c;
    if (i === 0) { U = 0; V = 0; dU = 0; dV = 1; }
    if (i === n) { U = 1; V = 1; dU = 1; dV = 0; }
    if (Math.abs(p - 1) < 1e-6) { dU = 1; dV = 1; }
    const point = concave ? { u: V, v: U, tu: dV, tv: dU } : { u: U, v: V, tu: dU, tv: dV };
    const l = Math.hypot(point.tu, point.tv) || 1;
    point.tu /= l; point.tv /= l;
    point.hard = p <= 1 + 1e-6;
    out.push(point);
  }
  return out;
}

/**
 * Absolute profile for one cap side.
 * @param {BevelParams & {size:number,depth:number,segments:number}} b
 * @returns {{inset:number,h:number,hard:boolean,tu:number,tv:number}[]} points from the wall (inset 0, h 0) to the cap edge
 */
export function buildProfile(b) {
  if (!(b.size > 0) || !(b.depth > 0)) return [{ inset: 0, h: 0, hard: true, tu: 0, tv: 1 }];
  const unit = unitProfile(b.preset, b.segments, b.bulge, b.points);
  const uMax = unit[unit.length - 1].u || 1;
  return unit.map((p) => {
    const du = (p.tu ?? 0) * (b.size / uMax), dh = (p.tv ?? 0) * b.depth;
    const l = Math.hypot(du, dh) || 1;
    return { inset: (p.u / uMax) * b.size, h: p.v * b.depth, hard: Boolean(p.hard), tu: p.tu === undefined ? NaN : du / l, tv: p.tu === undefined ? NaN : dh / l };
  });
}

/** Small cross-section drawing of a preset as an inline SVG element (outline on the left, cap on the right). */
export function profileIcon(presetId, { w = 44, h = 26, points } = {}) {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', `0 0 ${w} ${h}`);
  svg.setAttribute('width', w);
  svg.setAttribute('height', h);
  svg.setAttribute('aria-hidden', 'true');
  const pts = unitProfile(presetId, 8, 0, points);
  const vMax = Math.max(...pts.map((p) => p.v), 1), vMin = Math.min(...pts.map((p) => p.v), 0), uMax = pts[pts.length - 1].u || 1;
  const x0 = 4, x1 = w * 0.62, yBase = h - 5, yTop = 5;
  const X = (u) => x0 + (u / uMax) * (x1 - x0);
  const Y = (v) => yBase - ((v - vMin) / (vMax - vMin || 1)) * (yBase - yTop);
  const d = [`M${x0} ${h - 1}`, `L${x0} ${yBase}`, ...pts.map((p) => `L${X(p.u).toFixed(1)} ${Y(p.v).toFixed(1)}`), `L${w - 3} ${Y(pts[pts.length - 1].v).toFixed(1)}`];
  const body = document.createElementNS(ns, 'path');
  body.setAttribute('d', `${d.join(' ')} L${w - 3} ${h - 1} Z`);
  body.setAttribute('fill', 'currentColor');
  body.setAttribute('fill-opacity', '0.14');
  const line = document.createElementNS(ns, 'path');
  line.setAttribute('d', d.slice(1).join(' ').replace(/^L/, 'M'));
  line.setAttribute('fill', 'none');
  line.setAttribute('stroke', 'currentColor');
  line.setAttribute('stroke-width', '1.6');
  line.setAttribute('stroke-linejoin', 'round');
  svg.append(body, line);
  return svg;
}
