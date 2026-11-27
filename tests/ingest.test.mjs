// Run: node tests/ingest.test.mjs
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import express from 'express';
import sharp from 'sharp';
import { ingest, normalizeSvg, getCapabilities, registerIngest, IngestError } from '../server/ingest.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const fx = (f) => fs.readFileSync(path.join(here, '..', 'fixtures', f));
const outDir = path.join(here, 'out');
const HDR = { 'X-Logo-Vanity': '1' };
fs.mkdirSync(outDir, { recursive: true });

let failed = 0;
const results = [];
async function test(name, fn) {
  try {
    const info = await fn();
    console.log(`PASS  ${name}${info ? '  ' + info : ''}`);
  } catch (e) {
    failed++;
    console.log(`FAIL  ${name}\n      ${e.message.split('\n').join('\n      ')}`);
  }
}

async function raster(name, svg) {
  await sharp(Buffer.from(svg), { density: 96 }).resize({ width: 900 }).flatten({ background: '#cfcfcf' }).png().toFile(path.join(outDir, `${name}.png`));
}

// Parse the normalized SVG output (contract check, independent of internal structures)
function parseOut(svg) {
  const vb = /viewBox="([^"]+)"/.exec(svg)[1].split(' ').map(Number);
  const paths = [...svg.matchAll(/<path ([^>]*)\/>/g)].map((m) => {
    const a = Object.fromEntries([...m[1].matchAll(/([\w-]+)="([^"]*)"/g)].map((x) => [x[1], x[2]]));
    a.subpaths = (a.d.match(/M/g) || []).length;
    const xs = [], ys = [];
    let cur = null;
    for (const seg of a.d.match(/[MLC][^MLCZ]*/g)) {
      const n = seg.slice(1).trim().split(/[ ]+/).map(Number);
      if (seg[0] === 'C') {
        for (let t = 0.05; t <= 1.0001; t += 0.05) {
          const u = 1 - t;
          xs.push(u * u * u * cur[0] + 3 * u * u * t * n[0] + 3 * u * t * t * n[2] + t * t * t * n[4]);
          ys.push(u * u * u * cur[1] + 3 * u * u * t * n[1] + 3 * u * t * t * n[3] + t * t * t * n[5]);
        }
        cur = [n[4], n[5]];
      } else { cur = [n[0], n[1]]; xs.push(cur[0]); ys.push(cur[1]); }
    }
    a.minX = Math.min(...xs); a.maxX = Math.max(...xs); a.minY = Math.min(...ys); a.maxY = Math.max(...ys);
    a.cx = (a.minX + a.maxX) / 2;
    return a;
  });
  return { vb, paths };
}

function checkContract(r, expectSource) {
  assert.equal(r.ok, true);
  assert.equal(r.source, expectSource);
  assert.ok(Array.isArray(r.warnings));
  const { vb, paths } = parseOut(r.svg);
  assert.equal(paths.length, r.parts, 'parts count matches path count');
  assert.ok(vb.length === 4 && vb[2] > 0 && vb[3] > 0, 'viewBox sane');
  paths.forEach((p, i) => {
    assert.equal(p.id, `part-${i + 1}`);
    assert.match(p.fill, /^#[0-9a-f]{6}$/);
    assert.ok(['evenodd', 'nonzero'].includes(p['fill-rule']));
    assert.ok(p['data-name']);
    assert.ok(!/[ARSTQHV]/.test(p.d.replace(/[MCLZ]/g, '')), 'only M/L/C/Z commands');
  });
  // tight viewBox: artwork spans the viewBox (bbox of control points may overshoot slightly)
  const minX = Math.min(...paths.map((p) => p.minX)), maxX = Math.max(...paths.map((p) => p.maxX));
  assert.ok(Math.abs(minX - vb[0]) < vb[2] * 0.005 + 0.5, 'viewBox left is tight');
  assert.ok(maxX - (vb[0] + vb[2]) < vb[2] * 0.005 + 0.5, 'viewBox right is tight');
  // reading order: centres left-to-right (ties by top)
  for (let i = 1; i < paths.length; i++) {
    const a = paths[i - 1], b = paths[i];
    const tol = vb[2] * 0.012;
    assert.ok(a.cx <= b.cx + tol, `part-${i} before part-${i + 1} in reading order`);
    if (Math.abs(a.cx - b.cx) <= tol) assert.ok(a.minY <= b.minY + 1, 'tie broken top-to-bottom');
  }
  return { vb, paths };
}

const hexDist = (a, b) => Math.hypot(...[1, 3, 5].map((i) => parseInt(a.slice(i, i + 2), 16) - parseInt(b.slice(i, i + 2), 16)));
const fmtCase = (r, paths) => `${r.parts} parts [${paths.map((p) => p.subpaths).join(',')}] subpaths, warnings=${r.warnings.length}`;

// ---------- nova: ring, triangle, N, O, V, A ----------
function checkNova(r, source, { vbAspect = 872.207 / 260, aspectTol = 0.03 } = {}) {
  const { vb, paths } = checkContract(r, source);
  assert.equal(r.parts, 6, 'ring + triangle + N,O,V,A');
  assert.deepEqual(paths.map((p) => p.subpaths), [2, 1, 1, 2, 1, 2], 'ring(2) triangle(1) N(1) O(2) V(1) A(2)');
  assert.ok(Math.abs(vb[2] / vb[3] / vbAspect - 1) < aspectTol, `viewBox aspect ${(vb[2] / vb[3]).toFixed(3)} ~ ${vbAspect.toFixed(3)}`);
  paths.forEach((p) => assert.ok(hexDist(p.fill, '#0b5fff') < 40, `colour ${p.fill} ~ #0b5fff`));
  return paths;
}

for (const [name, key, file, source] of [
  ['nova.svg', 'svg', 'nova.svg', 'svg'],
  ['nova.eps', 'eps', 'nova.eps', 'eps'],
  ['nova.png (transparent, 1600px)', 'png', 'nova.png', 'png'],
  ['nova-white-bg.png (opaque)', 'png', 'nova-white-bg.png', 'png'],
  ['nova-small.png (360px, upscaled)', 'png', 'nova-small.png', 'png'],
]) {
  await test(name, async () => {
    const r = await ingest({ [key]: fx(file) });
    const paths = checkNova(r, source);
    await raster(`nova-${file.replace(/\.\w+$/, '')}-${key}`, r.svg);
    return fmtCase(r, paths);
  });
}
await test('nova.svg names + fill-rule', async () => {
  const r = await ingest({ svg: fx('nova.svg') });
  const { paths } = parseOut(r.svg);
  assert.equal(paths[0]['data-name'], 'ring');
  assert.equal(paths[0]['fill-rule'], 'evenodd');
  assert.equal(paths[1]['data-name'], 'triangle');
});

// ---------- orbit (serif; ring + planet disc inside the ring hole, one compound path) ----------
for (const [key, file] of [['svg', 'orbit.svg'], ['eps', 'orbit.eps'], ['png', 'orbit.png']]) {
  await test(file, async () => {
    const r = await ingest({ [key]: fx(file) });
    const { paths } = checkContract(r, key);
    // ring, planet, O, r, b, i-stem, i-dot, t
    assert.equal(r.parts, 8, 'ring, planet, O r b i dot t');
    assert.deepEqual(paths.map((p) => p.subpaths), [2, 1, 2, 1, 2, 1, 1, 1], 'ring/O/b keep counters, planet is its own island');
    assert.ok(paths.slice(0, 2).every((p) => hexDist(p.fill, '#e8590c') < 40));
    assert.ok(paths.slice(2).every((p) => hexDist(p.fill, '#1a1a1a') < 40));
    await raster(`orbit-${key}`, r.svg);
    return fmtCase(r, paths);
  });
}

// ---------- duo (two colours, artboard background) ----------
for (const [key, file] of [['svg', 'duo.svg'], ['eps', 'duo.eps'], ['png', 'duo.png']]) {
  await test(file, async () => {
    const r = await ingest({ [key]: fx(file) });
    const { paths } = checkContract(r, key);
    assert.equal(r.parts, 4, 'ring + D U O');
    assert.deepEqual(paths.map((p) => p.subpaths), [2, 2, 1, 2]);
    assert.ok(hexDist(paths[0].fill, '#ff6a00') < 40, `ring colour ${paths[0].fill}`);
    paths.slice(1).forEach((p) => assert.ok(hexDist(p.fill, '#14213d') < 40, `letter colour ${p.fill}`));
    if (key !== 'png') assert.ok(r.warnings.some((w) => /background/i.test(w)), 'background rect reported');
    await raster(`duo-${key}`, r.svg);
    return fmtCase(r, paths);
  });
}
await test('duo-black.eps + duo.png (colours sampled from PNG)', async () => {
  const plain = await ingest({ eps: fx('duo-black.eps') });
  assert.ok(parseOut(plain.svg).paths.every((p) => p.fill === '#000000'), 'EPS alone is black');
  const r = await ingest({ eps: fx('duo-black.eps'), png: fx('duo.png') });
  const { paths } = checkContract(r, 'eps');
  assert.equal(r.parts, 4);
  assert.ok(hexDist(paths[0].fill, '#ff6a00') < 40, `ring ${paths[0].fill}`);
  paths.slice(1).forEach((p) => assert.ok(hexDist(p.fill, '#14213d') < 40, `letter ${p.fill}`));
  assert.ok(r.warnings.some((w) => /sampled from the PNG/.test(w)));
  await raster('duo-eps+png', r.svg);
  return fmtCase(r, paths);
});

// ---------- priority + fallback + errors ----------
await test('priority svg > eps > png', async () => {
  const r = await ingest({ svg: fx('nova.svg'), eps: fx('nova.eps'), png: fx('nova.png') });
  assert.equal(r.source, 'svg');
  const r2 = await ingest({ eps: fx('nova.eps'), png: fx('nova.png') });
  assert.equal(r2.source, 'eps');
});
await test('pathological contour counts are rejected with a 422', async () => {
  const d = Array.from({ length: 2600 }, (_, i) => `M${i % 60} ${Math.floor(i / 60)} h0.5 v0.5 h-0.5z`).join(' ');
  const t0 = Date.now();
  assert.throws(
    () => normalizeSvg(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 60 50"><path d="${d}"/></svg>`),
    (e) => e instanceof IngestError && e.status === 422 && /too complex/.test(e.message) && Boolean(e.hint),
  );
  return `${Date.now() - t0} ms`;
});
await test('non-finite and absurd numbers are a clean 422, never a hang', async () => {
  const wrap = (body) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><rect width="10" height="10"/>${body}</svg>`;
  const bad = [
    wrap('<path d="M0 0 C 1e400 0 5 5 10 10" stroke="#f00" stroke-width="1" fill="none"/>'),
    wrap('<path d="M0 0 L 1e300 1e300" stroke="#f00" fill="none"/>'),
    wrap('<g transform="scale(1e400)"><path d="M0 0h5v5z"/></g>'),
    wrap('<g transform="matrix(1e200 0 0 1e200 0 0)"><g transform="scale(1e200)"><path d="M0 0h5v5z"/></g></g>'),
    wrap('<g transform="scale(1e300)"><path d="M0 0h5v5z"/></g>'),
  ];
  const t0 = Date.now();
  for (const svg of bad) {
    assert.throws(() => normalizeSvg(svg), (e) => e instanceof IngestError && e.status === 422 && Boolean(e.hint), svg.slice(100, 180));
  }
  const many = wrap(Array.from({ length: 200 }, (_, i) => `<path d="M0 ${i} C 1e400 0 5 5 10 ${i}" stroke="#f00" fill="none"/>`).join(''));
  assert.throws(() => normalizeSvg(many), (e) => e instanceof IngestError);
  assert.ok(Date.now() - t0 < 2000, `took ${Date.now() - t0} ms`);
});
await test('strokes follow SVG: user-space width under skew, non-scaling-stroke, dots, bevel fallback', async () => {
  const wrap = (body) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 200 200"><rect x="150" y="150" width="20" height="20"/>${body}</svg>`;
  const part = (r, i = 0) => r.partsInfo.filter((p) => p.fill === '#ff0000')[i];
  const hh = (p) => p.bbox.maxY - p.bbox.minY, ww = (p) => p.bbox.maxX - p.bbox.minX;
  const squash = normalizeSvg(wrap('<path d="M10 100 H110" stroke="#f00" stroke-width="10" fill="none" transform="scale(1 0.2)"/>'));
  assert.ok(Math.abs(hh(part(squash)) - 2) < 0.05 && Math.abs(ww(part(squash)) - 100) < 0.05, `non-uniform scale: ${hh(part(squash))} x ${ww(part(squash))}`);
  const fixed = normalizeSvg(wrap('<path d="M10 100 H110" stroke="#f00" stroke-width="10" fill="none" vector-effect="non-scaling-stroke" transform="scale(1 0.2)"/>'));
  assert.ok(Math.abs(hh(part(fixed)) - 10) < 0.05, `non-scaling-stroke keeps the document width: ${hh(part(fixed))}`);
  const dotR = normalizeSvg(wrap('<path d="M50 50 h0" stroke="#f00" stroke-width="10" stroke-linecap="round" fill="none"/>'));
  assert.ok(Math.abs(ww(part(dotR)) - 10) < 0.05 && Math.abs(part(dotR).area - Math.PI * 25) < 3, `round dot: ${ww(part(dotR))} ${part(dotR).area}`);
  assert.equal(normalizeSvg(wrap('<path d="M50 50 h0" stroke="#f00" stroke-width="10" fill="none"/>')).partsInfo.filter((p) => p.fill === '#ff0000').length, 0, 'butt caps draw no dot');
  const dotS = normalizeSvg(wrap('<path d="M50 50 z" stroke="#f00" stroke-width="10" stroke-linecap="square" fill="none"/>'));
  assert.ok(Math.abs(part(dotS).area - 100) < 0.5, `square dot: ${part(dotS).area}`);
  const miter = normalizeSvg(wrap('<path d="M10 50 L110 50 L10 55" stroke="#f00" stroke-width="10" stroke-miterlimit="4" fill="none"/>'));
  assert.ok(part(miter).bbox.maxX < 110.5, `miter past the limit bevels instead of squaring off: ${part(miter).bbox.maxX}`);
  const ok = normalizeSvg(wrap('<path d="M10 50 L110 50 L110 100" stroke="#f00" stroke-width="10" fill="none"/>'));
  assert.ok(Math.abs(part(ok).bbox.maxX - 115) < 0.05, `a 90 degree miter within the limit stays sharp: ${part(ok).bbox.maxX}`);
});
await test('corrupt EPS falls back to PNG with a warning', async () => {
  const r = await ingest({ eps: Buffer.from('%!PS-Adobe-3.0 EPSF-3.0\n%%BoundingBox: 0 0 10 10\n(((garbage'), png: fx('nova.png') });
  assert.equal(r.source, 'png');
  assert.ok(r.warnings.some((w) => /EPS/.test(w)), r.warnings.join('|'));
});
await test('errors are IngestErrors with hint', async () => {
  await assert.rejects(ingest({}), (e) => e instanceof IngestError && e.status === 400 && Boolean(e.hint));
  await assert.rejects(ingest({ svg: Buffer.from('not svg') }), (e) => e instanceof IngestError && Boolean(e.hint));
  await assert.rejects(ingest({ png: Buffer.from('not a png') }), (e) => e instanceof IngestError && Boolean(e.hint));
  await assert.rejects(ingest({ eps: Buffer.from('hello') }), (e) => e instanceof IngestError && Boolean(e.hint));
});

// ---------- normalizer unit cases ----------
await test('normalizer: arcs, use, nested transforms, nonzero holes, gradients, strokes, text', async () => {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" viewBox="0 0 200 100">
    <defs><linearGradient id="g"><stop offset="0" stop-color="#ff0000"/><stop offset="1" stop-color="#0000ff"/></linearGradient>
      <path id="sq" d="M0 0h20v20h-20z"/></defs>
    <g transform="translate(10 10) scale(2)"><use xlink:href="#sq" x="5" fill="url(#g)"/></g>
    <path d="M120 10h60v60h-60zM130 20v40h40v-40z" fill="#00aa00"/>
    <circle cx="100" cy="50" r="10" fill="none" stroke="#000" stroke-width="4"/>
    <text x="0" y="90">Hi</text>
  </svg>`;
  const r = normalizeSvg(svg);
  assert.equal(r.parts, 3, 'use square + nonzero ring (one island each) + the stroked circle outlined into a filled ring');
  assert.ok(r.warnings.some((w) => /Gradient/.test(w)) && r.warnings.some((w) => /Stroke/i.test(w)) && r.warnings.some((w) => /text/i.test(w)));
  const { paths } = parseOut(r.svg);
  assert.equal(paths[0].fill, '#800080');
  assert.equal(paths[0].minX, 20);
});
await test('normalizer: nonzero opposite-direction contour is a hole', async () => {
  const r = normalizeSvg('<svg viewBox="0 0 100 100"><path d="M0 0h50v50h-50zM10 10v30h30v-30z" fill="#123456"/></svg>');
  assert.equal(r.parts, 1);
  assert.equal(r.partsInfo[0].subpaths, 2);
});

// ---------- capabilities + HTTP ----------
await test('capabilities', async () => {
  const c = await getCapabilities();
  assert.equal(c.png, true);
  assert.equal(c.svg, true);
  assert.equal(c.eps, true, 'ghostscript + pdftocairo installed');
  assert.equal(c.epsTool, 'ghostscript+pdftocairo');
  return JSON.stringify(c);
});
await test('HTTP POST /api/ingest + capabilities + errors', async () => {
  const app = express();
  registerIngest(app);
  const server = await new Promise((res) => { const s = app.listen(0, '127.0.0.1', () => res(s)); });
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const cap = await (await fetch(`${base}/api/ingest/capabilities`)).json();
    assert.equal(cap.eps, true);
    const fd = new FormData();
    fd.append('eps', new Blob([fx('duo-black.eps')]), 'duo.eps');
    fd.append('png', new Blob([fx('duo.png')], { type: 'image/png' }), 'duo.png');
    fd.append('colors', '4');
    const res = await fetch(`${base}/api/ingest`, { method: 'POST', body: fd, headers: HDR });
    const j = await res.json();
    assert.equal(res.status, 200);
    assert.equal(j.ok, true);
    assert.equal(j.source, 'eps');
    assert.equal(j.parts, 4);
    const fd2 = new FormData();
    fd2.append('threshold', '300');
    fd2.append('png', new Blob([fx('nova.png')]), 'n.png');
    const bad = await fetch(`${base}/api/ingest`, { method: 'POST', body: fd2, headers: HDR });
    assert.equal(bad.status, 400);
    const bj = await bad.json();
    assert.equal(bj.ok, false);
    assert.ok(bj.error && bj.hint);
    const none = await fetch(`${base}/api/ingest`, { method: 'POST', body: new FormData(), headers: HDR });
    assert.equal(none.status, 400);
    const fd3 = new FormData();
    fd3.append('svg', new Blob(['<svg xmlns="http://www.w3.org/2000/svg"><text>x</text></svg>']), 'a.svg');
    const bad3 = await fetch(`${base}/api/ingest`, { method: 'POST', body: fd3, headers: HDR });
    assert.equal(bad3.status, 422);
  } finally {
    server.close();
  }
});

console.log(failed ? `\n${failed} test(s) FAILED` : '\nAll ingest tests passed');
process.exit(failed ? 1 : 0);
