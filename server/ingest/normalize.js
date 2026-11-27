// SVG normalizer: any SVG -> flat list of filled <path> parts (one per island), reading order, tight viewBox.
import { parseXml, findFirst } from './xml.js';
import {
  IDENTITY, mul, parseTransform, parsePathData, transformSubs, rectSubs, ellipseSubs, polySubs,
  subBounds, unionBounds, flatten, signedArea, winding, insideEO, subsToD, fmt, cleanSubs,
} from './geom.js';
import { outlineStroke, fillMinusStroke } from './stroke.js';
import { parseColor, rgbToHex, hexToRgb } from './colors.js';
import { IngestError } from './errors.js';

const MAX_SUBPATHS_PER_ELEMENT = 2500;
const MAX_SUBPATHS_TOTAL = 10000;

const SKIP_TAGS = new Set([
  'defs', 'clipPath', 'mask', 'symbol', 'pattern', 'linearGradient', 'radialGradient', 'marker', 'title', 'desc',
  'metadata', 'style', 'filter', 'foreignObject', 'script', 'namedview', 'font', 'font-face', 'animate',
  'animateTransform', 'set', 'a:ext',
]);
const INHERITED = ['fill', 'fill-opacity', 'fill-rule', 'stroke', 'stroke-width', 'stroke-linecap', 'stroke-linejoin', 'stroke-miterlimit', 'stroke-dasharray', 'visibility', 'color'];
const STYLE_PROPS = [...INHERITED, 'display', 'opacity', 'stroke-opacity'];
const MIN_STROKE_PX = 1e-6;
const GENERIC_ID = /^(path|shape|rect|circle|ellipse|polygon|polyline|line|g|use|svg|layer|surface|glyph|clip|st|xmlid|group|compound|object|vector|artboard|frame|image|text|tspan|symbol|def|unnamed|untitled)[-_ :]*\d*([-_]\d+)*$/i;

// ---- CSS (very small subset: tag, .class, #id, tag.class) ----------------------------
function parseCss(text) {
  const rules = [];
  text = text.replace(/\/\*[\s\S]*?\*\//g, '');
  const re = /([^{}]+)\{([^}]*)\}/g;
  let m;
  while ((m = re.exec(text))) {
    const decls = parseDecls(m[2]);
    for (const sel of m[1].split(',')) {
      const s = /^\s*([a-zA-Z][\w-]*|\*)?(#[\w-]+)?((?:\.[\w-]+)*)\s*$/.exec(sel);
      if (!s) continue;
      rules.push({ tag: s[1] || null, id: s[2] ? s[2].slice(1) : null, classes: s[3] ? s[3].split('.').filter(Boolean) : [], decls });
    }
  }
  return rules;
}

function parseDecls(str) {
  const out = {};
  for (const part of str.split(';')) {
    const i = part.indexOf(':');
    if (i < 0) continue;
    const k = part.slice(0, i).trim().toLowerCase();
    const v = part.slice(i + 1).replace(/!important/i, '').trim();
    if (k) out[k] = v;
  }
  return out;
}

function ruleMatches(r, node) {
  if (r.tag && r.tag !== '*' && r.tag !== node.tag) return false;
  if (r.id && r.id !== node.attrs.id) return false;
  if (r.classes.length) {
    const cl = (node.attrs.class || '').split(/\s+/);
    if (!r.classes.every((c) => cl.includes(c))) return false;
  }
  return true;
}

// ---- main ---------------------------------------------------------------------------
export function normalizeSvg(svgText, opts = {}) {
  const { minPartAreaFrac = 0, maxParts = 5000, keepBackground = false } = opts;
  let removedBackground = null;
  const warnings = [];
  const warned = new Set();
  const warn = (w) => { if (!warned.has(w)) { warned.add(w); warnings.push(w); } };

  const doc = parseXml(String(svgText));
  const svgRoot = findFirst(doc, 'svg');
  if (!svgRoot) throw new IngestError('The file is not a valid SVG.', 'Upload a valid SVG, or an EPS/PNG version of the logo.');

  const ids = new Map();
  const cssRules = [];
  (function index(n) {
    if (n.attrs.id) ids.set(n.attrs.id, n);
    if (n.tag === 'style') cssRules.push(...parseCss(n.text));
    n.children.forEach(index);
  })(svgRoot);

  // Artboard (for background detection)
  let artboard = null;
  {
    const vb = (svgRoot.attrs.viewBox || '').split(/[\s,]+/).map(Number);
    if (vb.length === 4 && vb.every(Number.isFinite) && vb[2] > 0 && vb[3] > 0) artboard = { minX: vb[0], minY: vb[1], maxX: vb[0] + vb[2], maxY: vb[1] + vb[3] };
    else {
      const w = parseFloat(svgRoot.attrs.width), h = parseFloat(svgRoot.attrs.height);
      if (w > 0 && h > 0) artboard = { minX: 0, minY: 0, maxX: w, maxY: h };
    }
  }

  const stats = { stroked: 0, dashed: 0, text: 0, image: 0, mask: 0, clip: 0, pattern: 0 };

  function styleFor(node, parent) {
    const st = {};
    for (const k of INHERITED) if (parent && parent[k] !== undefined) st[k] = parent[k];
    const apply = (decls) => {
      for (const k of STYLE_PROPS) if (decls[k] !== undefined) st[k] = decls[k];
    };
    apply(node.attrs);
    for (const r of cssRules) if (ruleMatches(r, node)) apply(r.decls);
    if (node.attrs.style) apply(parseDecls(node.attrs.style));
    if (st.fill === 'inherit') st.fill = parent?.fill;
    return st;
  }

  function gradientColor(node, depth = 0) {
    let stops = node.children.filter((c) => c.tag === 'stop');
    if (!stops.length && node.attrs.href && depth < 5) {
      const ref = ids.get(node.attrs.href.replace(/^#/, ''));
      if (ref) return gradientColor(ref, depth + 1);
    }
    const cols = [];
    for (const s of stops) {
      const st = { ...s.attrs, ...parseDecls(s.attrs.style || '') };
      const c = parseColor(st['stop-color'] ?? '#000000');
      if (c) cols.push(hexToRgb(c));
    }
    if (!cols.length) return null;
    const avg = [0, 1, 2].map((i) => cols.reduce((a, c) => a + c[i], 0) / cols.length);
    return rgbToHex(...avg);
  }

  let gradientPaint = false;
  function resolvePaint(v, st) {
    if (v === undefined) return '#000000';
    v = v.trim();
    if (!v || v === 'none' || v === 'transparent') return null;
    if (v === 'currentColor') return parseColor(st.color) || '#000000';
    const u = /^url\(\s*['"]?#([^'")]+)['"]?\s*\)\s*(.*)$/.exec(v);
    if (u) {
      const ref = ids.get(u[1]);
      if (ref && (ref.tag === 'linearGradient' || ref.tag === 'radialGradient')) {
        warn('Gradients were replaced by a flat representative colour.');
        gradientPaint = true;
        return gradientColor(ref) || parseColor(u[2]) || '#808080';
      }
      if (ref && ref.tag === 'pattern') {
        stats.pattern++;
        gradientPaint = true;
        warn('Pattern fills were replaced by a flat colour.');
        return parseColor(u[2]) || '#808080';
      }
      return parseColor(u[2]) || '#000000';
    }
    return parseColor(v) || '#000000';
  }

  const elements = []; // { subs, fill, rule, name }
  const strokeBudget = { left: 300000 };
  let depthGuard = 0;

  /** Subpaths of a shape in its own user space (null when the element is not a shape). */
  function subsForShape(node) {
    const a = node.attrs;
    const L = (v) => parseFloat(v) || 0;
    let subs = [];
    switch (node.tag) {
      case 'path': subs = parsePathData(a.d); break;
      case 'rect': {
        const w = L(a.width), h = L(a.height);
        if (w > 0 && h > 0) subs = rectSubs(L(a.x), L(a.y), w, h, L(a.rx), L(a.ry));
        break;
      }
      case 'circle': if (L(a.r) > 0) subs = ellipseSubs(L(a.cx), L(a.cy), L(a.r), L(a.r)); break;
      case 'ellipse': if (L(a.rx) > 0 && L(a.ry) > 0) subs = ellipseSubs(L(a.cx), L(a.cy), L(a.rx), L(a.ry)); break;
      case 'polygon': subs = polySubs(a.points); break;
      case 'polyline': subs = polySubs(a.points, false); break;
      case 'line': subs = [{ start: [L(a.x1), L(a.y1)], segs: [{ t: 'L', p: [L(a.x2), L(a.y2)] }], closed: false }]; break;
      default: return null;
    }
    return subs;
  }

  function visit(node, m, parentStyle) {
    if (++depthGuard > 200000) throw new IngestError('SVG is too complex to process.', 'Simplify the artwork and try again.');
    if (SKIP_TAGS.has(node.tag)) return;
    const st = styleFor(node, parentStyle);
    if (st.display === 'none' || st.visibility === 'hidden' || st.visibility === 'collapse') return;
    if (parseFloat(st.opacity) === 0) return;
    if (node.attrs.mask) { stats.mask++; }
    const cp = node.attrs['clip-path'];
    if (cp) {
      const ref = ids.get((/url\(\s*['"]?#([^'")]+)/.exec(cp) || [])[1]);
      const simple = ref && ref.children.length === 1 && ['rect', 'path'].includes(ref.children[0].tag);
      if (!simple) stats.clip++;
    }
    const local = mul(m, parseTransform(node.attrs.transform));

    if (node.tag === 'text') { stats.text++; return; }
    if (node.tag === 'image') { stats.image++; return; }

    if (node.tag === 'use') {
      const ref = ids.get((node.attrs.href || '').replace(/^#/, ''));
      if (!ref || depthGuard > 100000) return;
      const um = mul(local, [1, 0, 0, 1, parseFloat(node.attrs.x) || 0, parseFloat(node.attrs.y) || 0]);
      if (ref.tag === 'symbol' || ref.tag === 'svg') {
        const s2 = styleFor(ref, st);
        for (const c of ref.children) visit(c, um, s2);
      } else visit(ref, um, st);
      return;
    }

    const userSubs = subsForShape(node);
    if (userSubs) {
      const subs = cleanSubs(transformSubs(userSubs, local));
      gradientPaint = false;
      const fill = resolvePaint(st.fill, st);
      const flat = !gradientPaint;
      const fo = parseFloat(st['fill-opacity']);
      const so = parseFloat(st['stroke-opacity']);
      const det = Math.abs(local[0] * local[3] - local[1] * local[2]);
      const userWidth = parseFloat(st['stroke-width'] ?? '1') || 0;
      // vector-effect="non-scaling-stroke" keeps the width in document units; otherwise the stroke lives in user space.
      const fixedWidth = (node.attrs['vector-effect'] || '').trim() === 'non-scaling-stroke';
      const width = userWidth * (fixedWidth ? 1 : Math.sqrt(det));
      const strokePaint = st.stroke && width > MIN_STROKE_PX && !(Number.isFinite(so) && so <= 0.01) ? resolvePaint(st.stroke, st) : null;
      const nm = node.attrs['data-name'] || node.attrs['inkscape:label'] || node.attrs['aria-label'] || node.attrs.id || '';
      const srcName = nm && !GENERIC_ID.test(nm) ? nm.replace(/[^\w .-]/g, '').trim().slice(0, 40) : '';
      const rule = (st['fill-rule'] || 'nonzero').trim() === 'evenodd' ? 'evenodd' : 'nonzero';
      const dashed = st['stroke-dasharray'] && st['stroke-dasharray'] !== 'none';
      let stroke = null;
      let place = (list) => list;
      if (strokePaint && userSubs.length) {
        const cap = (st['stroke-linecap'] || 'butt').trim();
        const join = (st['stroke-linejoin'] || 'miter').trim();
        const style = {
          width: fixedWidth ? width : userWidth, cap: ['round', 'square'].includes(cap) ? cap : 'butt',
          join: ['round', 'bevel'].includes(join) ? join : 'miter',
          miterLimit: parseFloat(st['stroke-miterlimit']) || 4, budget: strokeBudget,
        };
        // Outline in user space and then transform, so a non-uniform scale or skew shapes the stroke like a renderer would.
        if (fixedWidth) stroke = outlineStroke(subs, style);
        else {
          stroke = outlineStroke(userSubs, style);
          place = (list) => cleanSubs(transformSubs(list, local));
        }
        stats.stroked++;
        if (dashed) stats.dashed++;
      }
      const fillVisible = fill && !(Number.isFinite(fo) && fo <= 0.01) && subs.length;
      if (fillVisible) {
        elements.push({ subs: stroke ? place(fillMinusStroke(fixedWidth ? subs : userSubs, rule, stroke)) : subs, fill, rule, srcName, flat });
      }
      const strokeSubs = stroke ? place(stroke.subs) : [];
      if (strokeSubs.length) elements.push({ subs: strokeSubs, fill: strokePaint, rule: 'nonzero', srcName, flat: true });
      return;
    }
    for (const c of node.children) visit(c, local, st);
  }

  visit(svgRoot, IDENTITY, null);
  // Root-level style / transform is applied by visit(svgRoot).

  if (stats.text) warn(`${stats.text} live <text> element(s) were skipped. Convert text to outlines before exporting.`);
  if (stats.image) warn('Embedded raster <image> elements were skipped.');
  if (stats.mask) warn('Masks were ignored.');
  if (stats.clip) warn('Complex clip paths were dropped; artwork may extend past its original crop.');
  if (stats.stroked) warn(`Strokes were converted to filled outlines (${stats.stroked} element(s)).`);
  if (stats.dashed) warn('Dashed strokes were outlined as solid lines.');

  if (!elements.length) {
    throw new IngestError(
      'No filled vector shapes were found in the file.',
      stats.text ? 'Convert text to outlines (paths) and re-export.' : 'Check that the file contains filled shapes, or upload a PNG instead.',
    );
  }

  // Global extent for degenerate-contour filtering.
  const allB = unionBounds(elements.flatMap((e) => e.subs.map(subBounds)));
  // Contours smaller than the 3D builder can represent (2e-5 of the logo width) are dropped here, not as empty parts later.
  const extent = (allB.maxX - allB.minX) || (allB.maxY - allB.minY) || 1;
  const minArea = (extent * 2e-5) ** 2;

  // The island/hole classification below is quadratic in the subpaths of one element.
  const subTotal = elements.reduce((n, e) => n + e.subs.length, 0);
  if (subTotal > MAX_SUBPATHS_TOTAL || elements.some((e) => e.subs.length > MAX_SUBPATHS_PER_ELEMENT)) {
    throw new IngestError(
      `The artwork is too complex (${subTotal} contours).`,
      `Simplify the file so a single shape has under ${MAX_SUBPATHS_PER_ELEMENT} contours and the whole logo under ${MAX_SUBPATHS_TOTAL}, or upload a PNG instead.`,
      422,
    );
  }

  // ---- split each element into islands (with their holes) ----
  let parts = [];
  for (const [order, el] of elements.entries()) {
    const items = [];
    for (const s of el.subs) {
      if (!s.segs.length) continue;
      const poly = flatten(s, 10);
      if (poly.length < 3) continue;
      const area = signedArea(poly);
      if (Math.abs(area) < minArea) continue;
      items.push({ sub: s, poly, area, b: subBounds(s) });
    }
    if (!items.length) continue;
    const test = (w) => (el.rule === 'evenodd' ? w % 2 !== 0 : w !== 0);
    for (const it of items) {
      // sample on boundary: midpoint of first non-degenerate edge
      let sp = null;
      for (let i = 0; i < it.poly.length; i++) {
        const p = it.poly[i], q = it.poly[(i + 1) % it.poly.length];
        if (Math.hypot(q[0] - p[0], q[1] - p[1]) > 1e-9) { sp = [(p[0] + q[0]) / 2, (p[1] + q[1]) / 2]; break; }
      }
      it.sp = sp || it.poly[0];
      let wo = 0;
      for (const o of items) {
        if (o === it) continue;
        if (it.sp[0] < o.b.minX || it.sp[0] > o.b.maxX || it.sp[1] < o.b.minY || it.sp[1] > o.b.maxY) continue;
        wo += winding(o.poly, it.sp[0], it.sp[1]);
      }
      const s = it.area > 0 ? 1 : -1;
      const out = test(wo), inn = test(wo + s);
      it.role = !out && inn ? 'island' : out && !inn ? 'hole' : 'neutral';
    }
    const islands = items.filter((i) => i.role === 'island').map((i) => ({ ...i, holes: [] }));
    for (const h of items.filter((i) => i.role === 'hole')) {
      let best = null;
      for (const isl of islands) {
        if (h.sp[0] < isl.b.minX || h.sp[0] > isl.b.maxX || h.sp[1] < isl.b.minY || h.sp[1] > isl.b.maxY) continue;
        if (insideEO(isl.poly, h.sp[0], h.sp[1]) && (!best || Math.abs(isl.area) < Math.abs(best.area))) best = isl;
      }
      if (best) best.holes.push(h);
    }
    for (const isl of islands) {
      const subs = [isl.sub, ...isl.holes.map((h) => h.sub)];
      parts.push({
        subs,
        fill: el.fill,
        rule: el.rule,
        srcName: el.srcName,
        srcCount: islands.length,
        order,
        flat: el.flat,
        b: isl.b,
        area: Math.abs(isl.area) - isl.holes.reduce((a, h) => a + Math.abs(h.area), 0),
        outerPoly: isl.poly,
        outerArea: Math.abs(isl.area),
        holeCount: isl.holes.length,
        holePoly: isl.holes[0]?.poly,
        holeBounds: isl.holes[0]?.b,
      });
    }
  }

  // ---- background plate ----
  if (!keepBackground && parts.length > 1) {
    const dropped = [];
    const isRect = (p) => {
      const w = p.b.maxX - p.b.minX, h = p.b.maxY - p.b.minY;
      return p.holeCount === 0 && p.outerArea >= 0.97 * w * h && p.subs[0].segs.every((g) => g.t === 'L');
    };
    if (artboard) {
      const aw = artboard.maxX - artboard.minX, ah = artboard.maxY - artboard.minY;
      parts = parts.filter((p) => {
        const w = p.b.maxX - p.b.minX, h = p.b.maxY - p.b.minY;
        const hit = isRect(p) && w >= 0.97 * aw && h >= 0.97 * ah;
        if (hit) dropped.push(p);
        return !hit;
      });
    }
    // A hairline border around the whole artwork (a rectangle with one big hole and almost no area of its own).
    {
      const ub = unionBounds(parts.map((p) => p.b));
      const aw = ub.maxX - ub.minX, ah = ub.maxY - ub.minY;
      parts = parts.filter((p) => {
        const w = p.b.maxX - p.b.minX, h = p.b.maxY - p.b.minY;
        const hb = p.holeBounds;
        // Both the outline and its hole must be rectangles: a circular emblem ring is artwork.
        const rectLike = p.holeCount === 1 && hb && p.outerArea >= 0.97 * w * h && isConvex(p.outerPoly)
          && polyArea(p.holePoly) >= 0.97 * (hb.maxX - hb.minX) * (hb.maxY - hb.minY);
        const hit = rectLike && w >= 0.95 * aw && h >= 0.95 * ah && p.area <= 0.03 * w * h
          && hb.maxX - hb.minX >= 0.9 * w && hb.maxY - hb.minY >= 0.9 * h && parts.length > 1;
        if (hit) dropped.push(p);
        return !hit;
      });
    }
    // A plate: the lowest shape in paint order, flat colour, no holes, a rectangle or rounded rectangle covering the artwork bounds.
    // Coverage is measured against the original artwork, and only a plate with the same bounds as the first one goes too
    // (a plate split in two identical stacked shapes); an inset panel on top of the plate is artwork.
    const ub = unionBounds(parts.map((p) => p.b));
    const aw = ub.maxX - ub.minX, ah = ub.maxY - ub.minY;
    let plate = null;
    const sameBounds = (a, c) => ['minX', 'maxX', 'minY', 'maxY'].every((k) => Math.abs(a[k] - c[k]) <= 0.005 * Math.max(aw, ah));
    for (let again = parts.length > 1; again;) {
      again = false;
      const lowest = Math.min(...parts.map((p) => p.order));
      for (const p of parts) {
        const w = p.b.maxX - p.b.minX, h = p.b.maxY - p.b.minY;
        if (p.order !== lowest || !p.flat || p.holeCount || w < 0.95 * aw || h < 0.95 * ah) continue;
        if (p.outerArea < 0.9 * w * h || !isConvex(p.outerPoly)) continue;
        if (plate && !sameBounds(plate, p.b)) continue;
        if (parts.some((o) => o !== p && o.order === p.order)) continue;
        if (parts.length < 2) continue;
        plate ||= p.b;
        dropped.push(p);
        parts = parts.filter((o) => o !== p);
        again = parts.length > 1;
        break;
      }
    }
    if (dropped.length && parts.length) {
      for (const p of dropped) warn(`Dropped a solid background shape (${p.fill}).`);
      const top = dropped.reduce((a, p) => (p.area > a.area ? p : a));
      const b = unionBounds(dropped.map((p) => p.b));
      removedBackground = { color: top.fill, bounds: { x: b.minX, y: b.minY, w: b.maxX - b.minX, h: b.maxY - b.minY }, count: dropped.length };
    } else if (dropped.length) parts = dropped;
  }

  if (minPartAreaFrac > 0 && parts.length > 1) {
    const ub = unionBounds(parts.map((p) => p.b));
    const lim = minPartAreaFrac * (ub.maxX - ub.minX) * (ub.maxY - ub.minY);
    const keep = parts.filter((p) => p.area >= lim);
    if (keep.length) parts = keep;
  }

  if (!parts.length) throw new IngestError('No usable shapes remained after cleanup.', 'Check the artwork has visible filled shapes.');
  if (parts.length > maxParts) {
    warn(`The logo has ${parts.length} separate shapes; only the largest ${maxParts} were kept.`);
    parts = parts.sort((a, b) => b.area - a.area).slice(0, maxParts);
  }

  // ---- reading order ----
  const ub = unionBounds(parts.map((p) => p.b));
  const W = ub.maxX - ub.minX, H = ub.maxY - ub.minY;
  const eps = 0.01 * W;
  parts.forEach((p) => { p.cx = (p.b.minX + p.b.maxX) / 2; });
  parts.sort((a, b) => (Math.abs(a.cx - b.cx) <= eps ? a.b.minY - b.b.minY || a.cx - b.cx : a.cx - b.cx));

  // ---- names ----
  parts.forEach((p, i) => { p.name = guessName(p, i, ub); });

  const vb = `${fmt(ub.minX)} ${fmt(ub.minY)} ${fmt(W)} ${fmt(H)}`;
  const body = parts
    .map((p, i) => `<path id="part-${i + 1}" data-name="${p.name}" fill="${p.fill}" fill-rule="${p.rule}" d="${subsToD(p.subs)}"/>`)
    .join('\n');
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${vb}">\n${body}\n</svg>`;

  return {
    svg,
    parts: parts.length,
    warnings,
    removedBackground,
    viewBox: { x: ub.minX, y: ub.minY, w: W, h: H },
    partsInfo: parts.map((p, i) => ({
      id: `part-${i + 1}`, name: p.name, fill: p.fill, fillRule: p.rule, bbox: p.b, subpaths: p.subs.length,
      holes: p.holeCount, outerPoly: p.outerPoly, subs: p.subs, area: p.area,
    })),
  };
}

function guessName(p, i, ub) {
  const w = p.b.maxX - p.b.minX, h = p.b.maxY - p.b.minY;
  if (p.srcName) {
    const safe = p.srcName.replace(/"/g, '');
    return p.srcCount > 1 ? `${safe}-${i + 1}` : safe;
  }
  const circ = (area, bw, bh) => bw > 0 && bh > 0 && Math.abs(bw / bh - 1) < 0.1 && Math.abs(area / ((Math.PI / 4) * bw * bh) - 1) < 0.06;
  const outerCircle = circ(p.outerArea, w, h);
  if (outerCircle && p.holeCount > 0) return 'ring';
  if (outerCircle) {
    const big = Math.max(ub.maxX - ub.minX, ub.maxY - ub.minY);
    return Math.max(w, h) < 0.06 * big ? 'dot' : 'disc';
  }
  const first = p.subs[0];
  const allLines = first.segs.every((g) => g.t === 'L');
  if (allLines && p.holeCount === 0) {
    const corners = first.segs.length + 1 - (Math.hypot(first.segs.at(-1).p[0] - first.start[0], first.segs.at(-1).p[1] - first.start[1]) < 1e-9 ? 1 : 0);
    if (corners === 3) return 'triangle';
    if (corners === 4) return Math.abs(w / h - 1) < 0.05 ? 'square' : 'rect';
  }
  return `shape-${i + 1}`;
}

/** Unsigned area of a polygon. */
function polyArea(poly) {
  let a = 0;
  for (let i = 0; i < poly.length; i++) {
    const [x1, y1] = poly[i], [x2, y2] = poly[(i + 1) % poly.length];
    a += x1 * y2 - x2 * y1;
  }
  return Math.abs(a) / 2;
}

/** True when a closed polygon never turns back on itself (tolerates collinear points). */
function isConvex(poly) {
  let sign = 0;
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i], b = poly[(i + 1) % poly.length], c = poly[(i + 2) % poly.length];
    const cr = (b[0] - a[0]) * (c[1] - b[1]) - (b[1] - a[1]) * (c[0] - b[0]);
    if (Math.abs(cr) < 1e-9 * (Math.abs(b[0] - a[0]) + Math.abs(b[1] - a[1]) + 1)) continue;
    const s = cr > 0 ? 1 : -1;
    if (sign && s !== sign) return false;
    sign = s;
  }
  return true;
}
