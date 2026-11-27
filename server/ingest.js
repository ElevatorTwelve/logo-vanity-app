// INGEST module: logo files (SVG / EPS / PNG) -> normalized part-per-shape SVG.
import multer from 'multer';
import { normalizeSvg } from './ingest/normalize.js';
import { tracePng, sampleColors } from './ingest/png.js';
import { epsToSvg, detectEpsTools, epsTool, EPS_MISSING_HINT } from './ingest/eps.js';
import { IngestError } from './ingest/errors.js';
import { flatten, insideEO } from './ingest/geom.js';
import { hexToRgb } from './ingest/colors.js';

export { normalizeSvg, IngestError };

const MAX_SVG = 20 * 1024 * 1024;
const MAX_EPS = 80 * 1024 * 1024;
const MAX_PNG = 40 * 1024 * 1024;

export async function getCapabilities() {
  const tool = await epsTool();
  return { eps: Boolean(tool), epsTool: tool || null, png: true, svg: true };
}

export function ingestSvg(input, options = {}) {
  const text = Buffer.isBuffer(input) ? input.toString('utf8') : String(input);
  if (text.length > MAX_SVG) throw new IngestError('The SVG file is too large.', 'Use an SVG under 20 MB.', 413);
  return { ...normalizeSvg(text, { keepBackground: options.keepBackground }), source: 'svg' };
}

export async function ingestEps(buffer, options = {}) {
  const svgText = await epsToSvg(buffer);
  return { ...normalizeSvg(svgText, { keepBackground: options.keepBackground }), source: 'eps' };
}

export async function ingestPng(buffer, options = {}) {
  const traced = await tracePng(buffer, options);
  const r = normalizeSvg(traced.svg, { minPartAreaFrac: 0.00003, keepBackground: options.keepBackground });
  return { ...r, warnings: [...traced.warnings, ...r.warnings], source: 'png' };
}

const isBlackish = (hex) => hexToRgb(hex).every((v) => v < 28);

// Re-colour all-black vector parts using a companion PNG (best effort).
export async function colorizeFromPng(result, pngBuffer) {
  const infos = result.partsInfo.map((p) => {
    const polys = p.subs.map((s) => flatten(s, 8));
    return {
      bbox: p.bbox,
      contains: (x, y) => polys.reduce((c, poly) => c + (insideEO(poly, x, y) ? 1 : 0), 0) % 2 === 1,
    };
  });
  const cols = await sampleColors(pngBuffer, infos, result.viewBox);
  if (!cols || cols.every((c) => !c || isBlackish(c))) return null;
  let svg = result.svg;
  result.partsInfo.forEach((p, i) => {
    if (!cols[i]) return;
    svg = svg.replace(new RegExp(`(<path id="${p.id}"[^>]*? fill=")#[0-9a-f]{6}`), `$1${cols[i]}`);
  });
  return { svg, fills: cols };
}

// Pure orchestrator: priority svg > eps > png. Inputs are Buffers (or a string for svg).
export async function ingest({ svg, eps, png, options = {} } = {}) {
  if (!svg && !eps && !png) {
    throw new IngestError('No logo file was provided.', 'Upload an SVG, EPS or PNG file.', 400);
  }
  const warnings = [];
  const failures = [];
  let result = null;

  if (svg) {
    try { result = ingestSvg(svg, options); } catch (e) { fail('SVG', e); }
  }
  if (!result && eps) {
    try { result = await ingestEps(eps, options); } catch (e) { fail('EPS', e, e.hint === EPS_MISSING_HINT); }
  }
  if (!result && png) {
    try { result = await ingestPng(png, options); } catch (e) { fail('PNG', e); }
  }
  if (!result) throw failures[0];

  function fail(kind, e, missingTool = false) {
    if (!(e instanceof IngestError)) {
      e = new IngestError(`The ${kind} file could not be processed.`, 'Try re-exporting the file or uploading another format.', 422);
    }
    failures.push(e);
    const others = (kind === 'SVG' ? eps || png : kind === 'EPS' ? png : null);
    if (others) {
      warnings.push(missingTool ? `EPS tools are missing (${EPS_MISSING_HINT}); fell back to PNG tracing.` : `The ${kind} could not be used (${e.message}); fell back to the next format.`);
    }
  }

  const base = result.warnings;
  let outSvg = result.svg;
  if (result.source === 'eps' && png && result.partsInfo.every((p) => isBlackish(p.fill))) {
    try {
      const c = await colorizeFromPng(result, png);
      if (c) {
        outSvg = c.svg;
        base.push('EPS parts had no colour; colours were sampled from the PNG.');
      }
    } catch { /* best effort */ }
  }

  return { ok: true, source: result.source, svg: outSvg, parts: result.parts, removedBackground: result.removedBackground || null, warnings: [...warnings, ...base] };
}

// ---- HTTP -----------------------------------------------------------------------------
function intField(v, lo, hi, name) {
  if (v === undefined || v === '') return undefined;
  const n = Number(v);
  if (!Number.isFinite(n) || n < lo || n > hi) throw new IngestError(`Invalid "${name}" value.`, `${name} must be a number between ${lo} and ${hi}.`, 400);
  return Math.round(n);
}

export function registerIngest(app) {
  const upload = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: MAX_EPS, files: 3, fields: 20 },
  }).fields([{ name: 'eps', maxCount: 1 }, { name: 'png', maxCount: 1 }, { name: 'svg', maxCount: 1 }]);

  app.get('/api/ingest/capabilities', async (_req, res) => {
    res.json(await getCapabilities());
  });

  app.post('/api/ingest', (req, res) => {
    upload(req, res, async (uerr) => {
      try {
        if (uerr) {
          const big = uerr.code === 'LIMIT_FILE_SIZE';
          throw new IngestError(big ? 'A file is too large.' : `Upload failed: ${uerr.message}`, big ? 'Use files under 80 MB (PNG under 40 MB, SVG under 20 MB).' : 'Send multipart form-data with fields eps, png and/or svg.', big ? 413 : 400);
        }
        const f = req.files || {};
        const svg = f.svg?.[0]?.buffer, eps = f.eps?.[0]?.buffer, png = f.png?.[0]?.buffer;
        if (svg && svg.length > MAX_SVG) throw new IngestError('The SVG file is too large.', 'Use an SVG under 20 MB.', 413);
        if (png && png.length > MAX_PNG) throw new IngestError('The PNG file is too large.', 'Use a PNG under 40 MB.', 413);
        const b = req.body || {};
        const options = {
          threshold: intField(b.threshold, 0, 255, 'threshold'),
          colors: intField(b.colors, 1, 12, 'colors'),
          keepBackground: b.keepBackground === '1' || b.keepBackground === 'true',
          simplify: b.simplify === undefined || b.simplify === '' ? undefined : Number(b.simplify),
        };
        if (options.simplify !== undefined && !Number.isFinite(options.simplify)) {
          throw new IngestError('Invalid "simplify" value.', 'simplify must be a number.', 400);
        }
        res.json(await ingest({ svg, eps, png, options }));
      } catch (e) {
        const err = e instanceof IngestError ? e : new IngestError('Unexpected error while processing the logo.', 'Try a different file or format.', 500);
        res.status(err.status || 422).json({ ok: false, error: err.message, hint: err.hint });
      }
    });
  });
}

export { detectEpsTools };
