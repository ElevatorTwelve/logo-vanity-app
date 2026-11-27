// PNG -> raw multi-colour vector (one potrace layer per flat colour), plus raster sampling helpers.
import sharp from 'sharp';
import potrace from 'potrace';
import { IngestError } from './errors.js';
import { rgbToHex } from './colors.js';

const { Potrace } = potrace;
const dist = (r1, g1, b1, r2, g2, b2) => Math.hypot(r1 - r2, g1 - g2, b1 - b2);

export async function loadRaster(buffer, { minLong = 0, maxLong = 100000 } = {}) {
  let meta;
  try {
    meta = await sharp(buffer, { limitInputPixels: 120e6 }).metadata();
  } catch {
    throw new IngestError('The PNG could not be read.', 'Upload a valid PNG file.');
  }
  if (!meta.width || !meta.height) throw new IngestError('The PNG has no pixels.', 'Upload a valid PNG file.');
  const long = Math.max(meta.width, meta.height);
  let scale = 1;
  if (long < minLong) scale = Math.min(4, minLong / long);
  else if (long > maxLong) scale = maxLong / long;
  const w = Math.max(1, Math.round(meta.width * scale));
  const h = Math.max(1, Math.round(meta.height * scale));
  let pipe = sharp(buffer, { limitInputPixels: 120e6 }).ensureAlpha();
  if (w !== meta.width || h !== meta.height) pipe = pipe.resize(w, h, { kernel: 'lanczos3', fit: 'fill' });
  const { data } = await pipe.raw().toBuffer({ resolveWithObject: true });
  return { data, w, h, scale, origW: meta.width, origH: meta.height };
}

// Decide how to separate foreground from background.
export function detectForeground(ras, warnings = []) {
  const { data, w, h } = ras;
  const n = w * h;
  let transparent = 0;
  for (let i = 0; i < n; i++) if (data[i * 4 + 3] < 250) transparent++;
  if (transparent / n > 0.01) return { mode: 'alpha', bg: null };

  // Opaque: find a flat background colour from the border.
  const hist = new Map();
  const add = (x, y) => {
    const o = (y * w + x) * 4;
    const k = ((data[o] >> 3) << 10) | ((data[o + 1] >> 3) << 5) | (data[o + 2] >> 3);
    const e = hist.get(k) || { c: 0, r: 0, g: 0, b: 0 };
    e.c++; e.r += data[o]; e.g += data[o + 1]; e.b += data[o + 2];
    hist.set(k, e);
  };
  let total = 0;
  for (let x = 0; x < w; x++) { add(x, 0); add(x, h - 1); total += 2; }
  for (let y = 1; y < h - 1; y++) { add(0, y); add(w - 1, y); total += 2; }
  let best = null;
  for (const e of hist.values()) if (!best || e.c > best.c) best = e;
  const bg = [best.r / best.c, best.g / best.c, best.b / best.c];
  if (best.c / total < 0.6) {
    warnings.push('The PNG background is not a single flat colour; results around the edges may be rough. A transparent PNG works best.');
  }
  return { mode: 'opaque', bg };
}

// Build the palette of flat foreground colours.
function buildPalette(ras, fg, maxColors) {
  const { data, w, h } = ras;
  const n = w * h;
  const isConf = (o) => (fg.mode === 'alpha' ? data[o + 3] >= 250 : dist(data[o], data[o + 1], data[o + 2], ...fg.bg) >= 48);
  const similar = (o, o2) => dist(data[o], data[o + 1], data[o + 2], data[o2], data[o2 + 1], data[o2 + 2]) < 14;
  const collect = (requireFlat) => {
    const pix = [];
    const step = Math.max(1, Math.floor(n / 80000));
    for (let i = 0; i < n; i += step) {
      const x = i % w, y = (i / w) | 0;
      const o = i * 4;
      if (!isConf(o)) continue;
      if (requireFlat) {
        if (x < 2 || y < 2 || x >= w - 2 || y >= h - 2) continue;
        if (!(similar(o, o + 8) && similar(o, o - 8) && similar(o, o + 8 * w) && similar(o, o - 8 * w))) continue;
        if (fg.mode === 'alpha' && (data[o + 11] < 250 || data[o - 5] < 250)) continue;
      }
      pix.push([data[o], data[o + 1], data[o + 2]]);
    }
    return pix;
  };
  let pix = collect(true);
  if (pix.length < 20) pix = collect(false);
  if (!pix.length) return [];

  const bins = new Map();
  for (const p of pix) {
    const k = ((p[0] >> 4) << 8) | ((p[1] >> 4) << 4) | (p[2] >> 4);
    const e = bins.get(k) || { c: 0, r: 0, g: 0, b: 0 };
    e.c++; e.r += p[0]; e.g += p[1]; e.b += p[2];
    bins.set(k, e);
  }
  const sorted = [...bins.values()].sort((a, b) => b.c - a.c).map((e) => ({ c: e.c, col: [e.r / e.c, e.g / e.c, e.b / e.c] }));
  let centers = [];
  for (const b of sorted) {
    if (centers.length >= maxColors) break;
    if (centers.every((c) => dist(...c, ...b.col) > 56)) centers.push(b.col);
  }
  for (let it = 0; it < 4; it++) {
    const acc = centers.map(() => [0, 0, 0, 0]);
    for (const p of pix) {
      let bi = 0, bd = Infinity;
      for (let k = 0; k < centers.length; k++) {
        const d = dist(...p, ...centers[k]);
        if (d < bd) { bd = d; bi = k; }
      }
      acc[bi][0] += p[0]; acc[bi][1] += p[1]; acc[bi][2] += p[2]; acc[bi][3]++;
    }
    centers = centers.map((c, k) => (acc[k][3] ? [acc[k][0] / acc[k][3], acc[k][1] / acc[k][3], acc[k][2] / acc[k][3]] : c));
    centers = centers.filter((c, k) => acc[k][3] / pix.length >= 0.005 || k === 0);
  }
  // merge near-duplicates
  const out = [];
  for (const c of centers) if (out.every((o) => dist(...o, ...c) > 36)) out.push(c);
  return out;
}

function runPotrace(pngBuf, params) {
  return new Promise((resolve, reject) => {
    const p = new Potrace(params);
    p.loadImage(pngBuf, (err) => {
      if (err) return reject(err);
      try { resolve(p.getSVG()); } catch (e) { reject(e); }
    });
  });
}

export async function tracePng(buffer, { threshold = 128, colors = 6, simplify } = {}) {
  const warnings = [];
  const ras = await loadRaster(buffer, { minLong: 1600, maxLong: 2400 });
  const { data, w, h } = ras;
  const n = w * h;
  const fg = detectForeground(ras, warnings);
  const thr = Math.min(0.95, Math.max(0.05, threshold / 255));
  colors = Math.max(1, Math.min(12, Math.round(colors) || 6));

  let palette = buildPalette(ras, fg, colors);
  if (!palette.length) {
    // Fall back to any visible pixels (e.g. very pale artwork).
    if (fg.mode === 'alpha') {
      let r = 0, g = 0, b = 0, c = 0;
      for (let i = 0; i < n; i++) if (data[i * 4 + 3] >= 128) { r += data[i * 4]; g += data[i * 4 + 1]; b += data[i * 4 + 2]; c++; }
      if (c) palette = [[r / c, g / c, b / c]];
    }
    if (!palette.length) throw new IngestError('No logo artwork was found in the PNG.', 'Use a PNG with a transparent or plain-colour background and a clearly visible logo.');
  }
  // Label pixels
  const K = palette.length;
  const label = new Int8Array(n).fill(-1);
  if (fg.mode === 'alpha') {
    const aT = thr * 255;
    for (let i = 0; i < n; i++) {
      const o = i * 4;
      if (data[o + 3] < aT) continue;
      let bi = 0, bd = Infinity;
      for (let k = 0; k < K; k++) {
        const d = dist(data[o], data[o + 1], data[o + 2], ...palette[k]);
        if (d < bd) { bd = d; bi = k; }
      }
      label[i] = bi;
    }
  } else {
    const [br, bgc, bb] = fg.bg;
    const dirs = palette.map((c) => {
      const v = [c[0] - br, c[1] - bgc, c[2] - bb];
      return { v, l2: v[0] * v[0] + v[1] * v[1] + v[2] * v[2] };
    });
    for (let i = 0; i < n; i++) {
      const o = i * 4;
      const px = data[o] - br, py = data[o + 1] - bgc, pz = data[o + 2] - bb;
      if (Math.hypot(px, py, pz) < 20) continue;
      let bi = -1, bs = Infinity, bt = 0;
      for (let k = 0; k < K; k++) {
        const { v, l2 } = dirs[k];
        let t = (px * v[0] + py * v[1] + pz * v[2]) / l2;
        t = t < 0 ? 0 : t > 1 ? 1 : t;
        const score = Math.hypot(px - t * v[0], py - t * v[1], pz - t * v[2]) + 0.002 * dist(data[o], data[o + 1], data[o + 2], ...palette[k]);
        if (score < bs) { bs = score; bi = k; bt = t; }
      }
      if (bt >= thr) label[i] = bi;
    }
  }

  // Trace each colour layer
  const minTurd = Math.max(2, Math.round((w * h) / 120000));
  const tol = Number.isFinite(simplify) && simplify > 0 ? Math.min(simplify, 10) : 0.4;
  const blur = Math.min(3, 0.9 + 0.5 * Math.max(0, ras.scale - 1));
  const paths = [];
  for (let k = 0; k < K; k++) {
    const mask = Buffer.alloc(n, 255);
    let cnt = 0;
    for (let i = 0; i < n; i++) if (label[i] === k) { mask[i] = 0; cnt++; }
    if (cnt < Math.max(16, n * 0.00005)) continue;
    const png = await sharp(mask, { raw: { width: w, height: h, channels: 1 } }).blur(blur).threshold(128).png().toBuffer();
    const svg = await runPotrace(png, {
      turnPolicy: Potrace.TURNPOLICY_MINORITY, turdSize: minTurd, alphaMax: 1, optCurve: true, optTolerance: tol,
      threshold: 128, blackOnWhite: true,
    });
    const d = /<path[^>]*\sd="([^"]+)"/.exec(svg)?.[1];
    if (d) paths.push({ d, color: rgbToHex(...palette[k]), cnt });
  }
  if (!paths.length) throw new IngestError('Tracing the PNG produced no shapes.', 'Use a higher-contrast PNG with the logo clearly separated from the background.');

  const inv = 1 / ras.scale;
  const svg =
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${ras.origW} ${ras.origH}"><g transform="scale(${inv})">` +
    paths.map((p) => `<path fill="${p.color}" fill-rule="evenodd" d="${p.d}"/>`).join('') +
    '</g></svg>';
  if (K > 1) warnings.push(`PNG traced as ${paths.length} flat colour layer(s).`);
  return { svg, warnings, colors: paths.map((p) => p.color), mode: fg.mode };
}

// ---- sample colours from a PNG for already-vectorised parts -------------------
export async function sampleColors(buffer, parts, viewBox) {
  const ras = await loadRaster(buffer, { maxLong: 900 });
  const { data, w, h } = ras;
  const fg = detectForeground(ras);
  const isFg = (o) => (fg.mode === 'alpha' ? data[o + 3] >= 200 : dist(data[o], data[o + 1], data[o + 2], ...fg.bg) >= 48);
  let x0 = w, y0 = h, x1 = -1, y1 = -1;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    if (isFg((y * w + x) * 4)) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
  }
  if (x1 < 0) return null;
  const sx = (x1 - x0 + 1) / viewBox.w, sy = (y1 - y0 + 1) / viewBox.h;
  const res = [];
  for (const p of parts) {
    const hist = new Map();
    const N = 14;
    for (let a = 0; a < N; a++) for (let b = 0; b < N; b++) {
      const vx = p.bbox.minX + ((a + 0.5) / N) * (p.bbox.maxX - p.bbox.minX);
      const vy = p.bbox.minY + ((b + 0.5) / N) * (p.bbox.maxY - p.bbox.minY);
      if (!p.contains(vx, vy)) continue;
      const px = Math.min(w - 1, Math.max(0, Math.floor(x0 + (vx - viewBox.x) * sx)));
      const py = Math.min(h - 1, Math.max(0, Math.floor(y0 + (vy - viewBox.y) * sy)));
      const o = (py * w + px) * 4;
      if (!isFg(o)) continue;
      const k = ((data[o] >> 4) << 8) | ((data[o + 1] >> 4) << 4) | (data[o + 2] >> 4);
      const e = hist.get(k) || { c: 0, r: 0, g: 0, b: 0 };
      e.c++; e.r += data[o]; e.g += data[o + 1]; e.b += data[o + 2];
      hist.set(k, e);
    }
    let best = null;
    for (const e of hist.values()) if (!best || e.c > best.c) best = e;
    res.push(best ? rgbToHex(best.r / best.c, best.g / best.c, best.b / best.c) : null);
  }
  return res;
}
