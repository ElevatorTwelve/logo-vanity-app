// Stream A (geometry, vector ingest, bevels): clean outlines, stroke outlining, inset-based watertight bevels,
// presets, fracture compatibility, the Geometry panel, performance, and the picture evidence in tests/out/v2-geometry/.
// Usage: PORT=4301 node tests/v2-geometry.test.mjs   (the real client EPS is optional; its tests skip when missing)
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import express from 'express';
import sharp from 'sharp';
import { start } from '../server.js';
import { normalizeSvg, ingestEps } from '../server/ingest.js';
import { extrudePolys, thinnestStroke } from '../public/src/extrude.js';
import { BEVEL_PRESETS, buildProfile } from '../public/src/bevel-profiles.js';
import { unionRings, cleanPolys, cleanPolysSafe, cleanRing, resolvePinches, separatePinches, touchesItself, ringArea } from '../public/src/offset.js';
import { checkMesh } from './lib/meshcheck.mjs';
import { launch, shoot } from './lib/shoot.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const outDir = path.join(root, 'tests', 'out', 'v2-geometry');
fs.mkdirSync(outDir, { recursive: true });
const PORT = Number(process.env.PORT || 4301);
const LOGO_DIR = process.env.LOGO_DIR || '';
const EPS = LOGO_DIR ? path.join(LOGO_DIR, 'NYE_CTC_2027__LOGO.eps') : '';
const REF_PNG = LOGO_DIR ? path.join(LOGO_DIR, 'NYE_CTC__2027_MAIN LOGO__TEXT ONLY.png') : '';
const V1_COMMIT = 'c08aea5';

let failed = 0;
const step = async (name, fn) => {
  const t0 = Date.now();
  try {
    await fn();
    console.log(`ok   ${name} (${Date.now() - t0} ms)`);
  } catch (err) {
    failed++;
    console.log(`FAIL ${name}\n     ${err.stack || err}`);
  }
};
const skip = (name, why) => console.log(`skip ${name} (${why})`);
const readFixture = (f) => fs.readFileSync(path.join(root, f), 'utf8');

/** Keep only the parts of a normalized SVG matching `pred(partInfo)`, plus two tiny anchors so the logo fit is unchanged. */
function subsetSvg(result, pred, anchors = true) {
  const keep = new Set(result.partsInfo.filter(pred).map((p) => p.id));
  const lines = result.svg.split('\n').filter((l) => !l.startsWith('<path') || keep.has(/id="([^"]+)"/.exec(l)[1]));
  if (anchors) {
    const b = result.viewBox;
    lines.splice(lines.length - 1, 0,
      `<path id="anchor-a" fill="#000" d="M${b.x} ${b.y}L${b.x + 1} ${b.y}L${b.x + 1} ${b.y + 1}Z"/>`,
      `<path id="anchor-b" fill="#000" d="M${b.x + b.w - 1} ${b.y + b.h - 1}L${b.x + b.w} ${b.y + b.h - 1}L${b.x + b.w} ${b.y + b.h}Z"/>`);
  }
  return lines.join('\n');
}

const label = (text, w, h) => Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}"><text x="14" y="30" font-family="Helvetica, Arial" font-size="22" fill="#fff" stroke="#000" stroke-width="0.7" paint-order="stroke">${text}</text></svg>`);
const labelled = async (buf, text, w, h) => sharp({ create: { width: w, height: h, channels: 4, background: '#101114' } })
  .composite([{ input: await sharp(buf).resize(w, h, { fit: 'cover' }).toBuffer() }, { input: label(text, w, h) }]).png().toBuffer();

// ------------------------------------------------------------------ pure node: ingest + polygon core
const circle = (r, n, cw = false, cx = 0, cy = 0) => Array.from({ length: n }, (_, i) => { const a = ((cw ? -1 : 1) * i * 2 * Math.PI) / n; return [cx + r * Math.cos(a), cy + r * Math.sin(a)]; });
const star = (spikes, ro, ri) => Array.from({ length: spikes * 2 }, (_, i) => { const a = (i * Math.PI) / spikes, r = i % 2 ? ri : ro; return [r * Math.cos(a), r * Math.sin(a)]; });
const NASTY = {
  square: [{ outer: [[0, 0], [2, 0], [2, 2], [0, 2]], holes: [] }],
  ring: [{ outer: circle(1, 72), holes: [circle(0.55, 48, true)] }],
  star: [{ outer: star(5, 1.2, 0.35), holes: [] }],
  sharpSpike: [{ outer: [[0, 0], [3, 0.05], [0, 0.1], [0.5, 0.5], [0, 1]], holes: [] }],
  thinBar: [{ outer: [[0, 0], [4, 0], [4, 0.04], [0, 0.04]], holes: [] }],
  letterA: [{ outer: [[0, 0], [0.3, 0], [0.4, 0.3], [1.1, 0.3], [1.2, 0], [1.5, 0], [0.95, 2], [0.55, 2]], holes: [[[0.5, 0.6], [0.8, 1.4], [1.0, 0.6]]] }],
  islandInHole: [{ outer: circle(1.5, 60), holes: [circle(1, 48, true)] }, { outer: circle(0.5, 32), holes: [] }],
};

await step('ingest: strokes become filled outline parts (width, caps, joins)', async () => {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 200 100">
    <circle cx="50" cy="50" r="30" fill="none" stroke="#ff0000" stroke-width="6"/>
    <path d="M110 20 L180 20" stroke="#00ff00" stroke-width="10" stroke-linecap="round" fill="none"/>
    <path d="M110 60 L180 60 L180 90" stroke="#0000ff" stroke-width="8" stroke-linejoin="miter" fill="none"/>
    <rect x="110" y="30" width="30" height="20" fill="#ffff00" stroke="#000" stroke-width="4"/>
  </svg>`;
  const r = normalizeSvg(svg);
  assert.ok(r.warnings.some((w) => /Stroke/i.test(w)), 'warns that strokes were converted');
  const by = (fill) => r.partsInfo.filter((p) => p.fill === fill);
  const ring = by('#ff0000')[0];
  assert.ok(ring && ring.holes === 1, 'circle stroke is a ring with a hole');
  const expected = Math.PI * (33 ** 2 - 27 ** 2);
  assert.ok(Math.abs(ring.area - expected) / expected < 0.01, `ring area ${ring.area.toFixed(1)} vs ${expected.toFixed(1)}`);
  const cap = by('#00ff00')[0];
  assert.ok(Math.abs(cap.area - (70 * 10 + Math.PI * 25)) / (70 * 10 + Math.PI * 25) < 0.01, 'round caps add two half discs');
  assert.ok(Math.abs(by('#0000ff')[0].area - 800) < 2, `miter join keeps the sharp outer corner (${by('#0000ff')[0].area.toFixed(1)} vs 800)`);
  assert.ok(by('#ffff00')[0].area < 30 * 20 - 40, 'fill is trimmed where the stroke covers it (no stacked surfaces)');
});

await step('ingest: duplicate points and zero-length segments are removed', async () => {
  const svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><path fill="#123456" d="M10 10L10 10L50 10L50 10L50 50L10 50L10 50ZM60 60L60 60Z"/></svg>';
  const r = normalizeSvg(svg);
  assert.equal(r.parts, 1);
  assert.equal(r.partsInfo[0].subs[0].segs.length, 3);
});

await step('polygon cleanup: overlaps unioned, self-intersection resolved, duplicates and slivers removed', async () => {
  const bowtie = [[0, 0], [2, 2], [2, 0], [0, 2]];
  const polys = cleanPolys(unionRings([bowtie], { fillRule: 'nonzero' }), 1e-4);
  assert.equal(polys.length, 2, 'bow-tie splits into two clean triangles');
  const overlap = unionRings([[[0, 0], [2, 0], [2, 2], [0, 2]], [[1, 1], [3, 1], [3, 3], [1, 3]]], { fillRule: 'nonzero' });
  assert.equal(overlap.length, 1, 'overlapping squares become one island');
  const dups = cleanPolys(unionRings([[[0, 0], [0, 0], [1, 0], [2, 0], [2, 1], [2, 1.00000001], [2, 2], [0, 2]]]), 1e-4);
  assert.equal(dups[0].outer.length, 4, 'duplicate and collinear points are dropped');
});

const checkOk = (m, what) => {
  assert.equal(m.open, 0, `${what}: open edges`);
  assert.equal(m.nonManifold, 0, `${what}: non-manifold edges`);
  assert.equal(m.degenerate, 0, `${what}: degenerate triangles`);
  assert.equal(m.collapsed, 0, `${what}: collapsed triangles`);
  assert.ok(m.volume > 0, `${what}: outward winding (volume ${m.volume})`);
};
const BASE = { depth: 0.6, wallOffset: 0, join: 'miter', miterLimit: 3, creaseAngle: 48, uvScale: 0.25, tol: 0.002, scale: 1e5 };

await step('watertight: every preset x every outline x inward/outward/round-join/unlinked (synthetic polygons)', async () => {
  let n = 0;
  const lines = [];
  for (const [name, raw] of Object.entries(NASTY)) {
    let polys = cleanPolys(unionRings(raw.flatMap((p) => [p.outer, ...p.holes]), { fillRule: 'nonzero' }), 0.0005);
    if (touchesItself(polys, 2e-5)) polys = cleanPolys(separatePinches(polys, 0.0004), 0.0005);
    for (const preset of BEVEL_PRESETS) {
      for (const mode of ['inward', 'outward']) {
        for (const join of ['miter', 'round']) {
          for (const size of [0.04, 0.12, 0.3]) {
            const f = buildProfile({ preset: preset.id, size, depth: size, segments: 5, bulge: 0 });
            const b = buildProfile({ preset: 'chamfer', size: size * 0.6, depth: size, segments: 1, bulge: 0 });
            const g = extrudePolys(polys, { ...BASE, join, wallOffset: mode === 'outward' ? size : 0, front: f, back: n % 2 ? b : f });
            checkOk(checkMesh(g.attributes.position.array, g.attributes.normal.array), `${name}/${preset.id}/${mode}/${join}/${size}`);
            n++;
          }
        }
      }
    }
    lines.push(name);
  }
  console.log(`     ${n} solids watertight (${lines.join(', ')})`);
});

await step('watertight: 400 random blobs, spikes, slits and overlaps with random bevels (seeded fuzz)', async () => {
  let seed = 12345;
  const rnd = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; };
  const blob = (cx, cy, r, n, jag) => Array.from({ length: n }, (_, i) => { const a = (i / n) * 2 * Math.PI, k = r * (1 + jag * (rnd() - 0.5) * 2); return [cx + k * Math.cos(a), cy + k * Math.sin(a)]; });
  const bad = [];
  for (let i = 0; i < 400; i++) {
    const rings = [blob(0, 0, 1 + rnd(), 5 + Math.floor(rnd() * 40), rnd() * 0.7)];
    for (let k = Math.floor(rnd() * 3); k > 0; k--) rings.push(blob((rnd() - 0.5) * 1.2, (rnd() - 0.5) * 1.2, 0.15 + rnd() * 0.5, 4 + Math.floor(rnd() * 20), rnd() * 0.5));
    let polys = cleanPolys(unionRings(rings, { fillRule: rnd() < 0.5 ? 'nonzero' : 'evenodd' }), 0.0005);
    if (touchesItself(polys, 2e-5)) polys = cleanPolys(separatePinches(polys, 0.0004), 0.0005);
    if (!polys.length) continue;
    const preset = BEVEL_PRESETS[Math.floor(rnd() * BEVEL_PRESETS.length)].id;
    const size = 0.02 + rnd() * 0.4;
    const f = buildProfile({ preset, size, depth: size * (0.3 + rnd()), segments: 1 + Math.floor(rnd() * 8), bulge: rnd() * 2 - 1 });
    const mode = rnd() < 0.3 ? 'outward' : 'inward';
    try {
      const g = extrudePolys(polys, { ...BASE, join: rnd() < 0.4 ? 'round' : 'miter', wallOffset: mode === 'outward' ? size : 0, front: f, back: rnd() < 0.5 ? f : buildProfile({ preset: 'chamfer', size: size / 2, depth: size, segments: 1 }) });
      const m = checkMesh(g.attributes.position.array, g.attributes.normal.array);
      if (m.open || m.nonManifold || m.degenerate || m.collapsed || m.volume <= 0 || g.userData.stats.unsound) bad.push(`#${i} ${preset} ${mode} ${size.toFixed(3)}: open ${m.open} nm ${m.nonManifold} deg ${m.degenerate} unsound ${g.userData.stats.unsound}`);
    } catch (e) { bad.push(`#${i} threw ${e.message}`); }
  }
  assert.equal(bad.length, 0, bad.slice(0, 6).join('\n'));
});

// ------------------------------------------------------------------ browser
const server = await start(PORT);
const base = `http://127.0.0.1:${PORT}`;
await step('cleanRing removes one vertex at a time: adjacent near-duplicates at the ring seam keep the corner', async () => {
  const ring = [[0, 0], [10, 0], [10, 10], [0, 10], [0, 0.00001]];
  const out = cleanRing(ring, 0.01, 0.001);
  assert.equal(out.length, 4, `4 corners remain (${JSON.stringify(out)})`);
  assert.ok(out.some((p) => Math.hypot(p[0], p[1]) < 0.01), 'the (0,0) corner survives instead of being cut by both duplicates');
  assert.ok(Math.abs(ringArea(out) - 100) < 0.01, `area ${ringArea(out)}`);
  const seam = [[0.00001, 0], [5, 0], [10, 0], [10, 10], [0, 10], [0, 0.000005]];
  const out2 = cleanRing(seam, 0.01, 0.001);
  assert.ok(Math.abs(ringArea(out2) - 100) < 0.01 && out2.some((p) => Math.hypot(p[0], p[1]) < 0.01), `seam pair: ${JSON.stringify(out2)}`);
});

/** One case of the reviewer's seeded fuzz (random blobs + random bevel); returns the mesh report. */
function fuzzCase(seed0) {
  let seed = seed0;
  const rnd = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; };
  const blob = (cx, cy, r, n, jag) => Array.from({ length: n }, (_, i) => { const a = (i / n) * 2 * Math.PI, k = r * (1 + jag * (rnd() - 0.5) * 2); return [cx + k * Math.cos(a), cy + k * Math.sin(a)]; });
  const rings = [blob(0, 0, 1 + rnd(), 5 + Math.floor(rnd() * 40), rnd() * 0.7)];
  for (let k = Math.floor(rnd() * 3); k > 0; k--) rings.push(blob((rnd() - 0.5) * 1.2, (rnd() - 0.5) * 1.2, 0.15 + rnd() * 0.5, 4 + Math.floor(rnd() * 20), rnd() * 0.5));
  let polys = cleanPolysSafe(unionRings(rings, { fillRule: rnd() < 0.5 ? 'nonzero' : 'evenodd' }), 0.0005);
  polys = resolvePinches(polys, 2e-5, 0.0004, 0.0005, undefined, 1e5);
  if (!polys.length) return null;
  const preset = BEVEL_PRESETS[Math.floor(rnd() * BEVEL_PRESETS.length)].id;
  const size = 0.02 + rnd() * 0.4;
  const f = buildProfile({ preset, size, depth: size * (0.3 + rnd()), segments: 1 + Math.floor(rnd() * 8), bulge: rnd() * 2 - 1 });
  const mode = rnd() < 0.3 ? 'outward' : 'inward';
  const join = rnd() < 0.4 ? 'round' : 'miter';
  const back = rnd() < 0.5 ? f : buildProfile({ preset: 'chamfer', size: size / 2, depth: size, segments: 1 });
  const g = extrudePolys(polys, { ...BASE, join, wallOffset: mode === 'outward' ? size : 0, front: f, back });
  const m = checkMesh(g.attributes.position.array, g.attributes.normal.array);
  return { seed: seed0, preset, mode, join, ...m, unsound: g.userData.stats.unsound };
}
const fuzzBad = (r) => r && (r.open || r.nonManifold || r.collapsed || r.volume <= 0 || r.unsound);

await step('watertight: a hairline ring (stroke 0.0017) with a Deco Ridge bevel scaled down to it stays closed (profile steps below the clean tolerance are merged)', () => {
  const polys = JSON.parse(fs.readFileSync(path.join(root, 'tests', 'lib', 'hairline-ring.json'), 'utf8'));
  const stroke = thinnestStroke(polys);
  assert.ok(stroke < 0.002, `fixture is a hairline (${stroke})`);
  const size = 0.45 * stroke;
  const f = buildProfile({ preset: 'deco-ridge', size, depth: size * 0.88, segments: 1 });
  const g = extrudePolys(polys, { ...BASE, depth: stroke * 10, tol: 0.0008, scale: 1e5, front: f, back: f });
  const m = checkMesh(g.attributes.position.array, g.attributes.normal.array);
  assert.deepEqual([m.open, m.nonManifold, m.collapsed, g.userData.stats.unsound], [0, 0, 0, 0]);
  assert.ok(m.volume > 0);
});

await step('watertight: seeds that broke cleanRing / ring nesting / pinched necks stay fixed, plus 3000 fresh fuzz cases', async () => {
  const known = [46467474, 72053763, 148828468, 212663527, 239548532, 200395258, 46429100, 79673063, 133870696, 35880991, 229654, 120345046, 16679657, 40040707, 41307747];
  const bad = known.map(fuzzCase).filter(fuzzBad);
  assert.deepEqual(bad.map((b) => b.seed), [], `regression seeds: ${JSON.stringify(bad.slice(0, 3))}`);
  let n = 0;
  for (let i = 0; i < 3000; i++) {
    const r = fuzzCase(9001 + i * 7919);
    if (r) n++;
    if (fuzzBad(r)) bad.push(r);
  }
  assert.deepEqual(bad.map((b) => b.seed), [], `fuzz failures: ${JSON.stringify(bad.slice(0, 3))}`);
  console.log(`     ${known.length} regression seeds + ${n} fuzz solids sound`);
});

await step('thinnestStroke ignores speck islands but still sees real thin islands', async () => {
  const rect = (x, y, w, h) => ({ outer: [[x, y], [x + w, y], [x + w, y + h], [x, y + h]], holes: [] });
  const big = rect(0, 0, 10, 2);
  const withSpeck = thinnestStroke([big, rect(20, 0, 0.02, 0.02)]);
  assert.ok(Math.abs(withSpeck - thinnestStroke([big])) < 1e-9, `a speck must not clamp the letter (${withSpeck})`);
  assert.ok(thinnestStroke([big, rect(20, 0, 10, 0.05)]) < 0.1, 'a real hairline island of comparable area still counts');
});

const browser = await launch();
const errors = [];
let oldServer = null, oldDir = null;
try {
  const page = await browser.newPage();
  await page.setViewport({ width: 1440, height: 900 });
  page.on('console', (m) => { if (['error', 'warning'].includes(m.type())) errors.push(`${m.type()}: ${m.text()}`); });
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
  await page.goto(base, { waitUntil: 'load' });
  await page.waitForFunction('window.app && window.app.presets.length > 0');

  const meshReport = (svg, logo) => page.evaluate(async (svgText, logo, src) => {
    const check = new Function('return ' + src)();
    const { parseLogoSvg, buildLogoParts } = await import('/src/geometry.js');
    const { createDefaultSequence } = await import('/src/schema.js');
    const lp = { ...createDefaultSequence().logo, ...logo };
    const parsed = parseLogoSvg(svgText, lp.fitWidth);
    const t0 = performance.now();
    const parts = buildLogoParts(parsed, lp);
    const ms = performance.now() - t0;
    const bad = [];
    let tris = 0, badNormals = 0;
    for (const p of parts) {
      const m = check(p.geometry.attributes.position.array, p.geometry.attributes.normal.array);
      tris += m.tris; badNormals += m.badNormals;
      if (m.open || m.nonManifold || m.degenerate || m.collapsed || m.volume <= 0) bad.push({ id: p.id, ...m });
    }
    return { parts: parts.length, tris, bad, badNormals, ms: Math.round(ms), unsound: parts.reduce((s, p) => s + p.geometry.userData.stats.unsound, 0) };
  }, svg, logo, checkMesh.toString());

  const SETTINGS = [
    { name: 'default round', logo: {} },
    { name: 'round large', logo: { bevelSize: 0.3, bevelThickness: 0.3, bevelSegments: 8 } },
    { name: 'no limit', logo: { bevelSize: 0.5, bevelThickness: 0.3, bevelSegments: 4, bevel: { limit: false } } },
    ...BEVEL_PRESETS.map((p) => ({ name: p.id, logo: { bevel: { preset: p.id }, bevelSize: p.suggest.size, bevelThickness: p.suggest.depth, bevelSegments: p.suggest.segments } })),
    { name: 'deco outward', logo: { bevel: { preset: 'deco-ridge', mode: 'outward' }, bevelSize: 0.2, bevelThickness: 0.2, bevelSegments: 1 } },
    { name: 'round-join step', logo: { bevel: { preset: 'step', join: 'round' }, bevelSize: 0.12, bevelThickness: 0.1, bevelSegments: 1 } },
    { name: 'unlinked back', logo: { bevel: { preset: 'cove', linked: false, back: { preset: 'chamfer', size: 0.05, depth: 0.2 } }, bevelSize: 0.1, bevelThickness: 0.1, bevelSegments: 6 } },
    { name: 'bulge concave/convex', logo: { bevel: { preset: 'round', bulge: -0.9 }, bevelSize: 0.12, bevelThickness: 0.12, bevelSegments: 8 } },
    { name: 'no bevel', logo: { bevelSize: 0 } },
    { name: 'huge bevel', logo: { bevelSize: 0.6, bevelThickness: 0.6, bevelSegments: 12 } },
  ];

  const HAIR = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 40"><path id="part-0" fill="#ddd" d="M5 12 H95 V12.8 H5 Z"/><path id="part-1" fill="#ddd" d="M48.8 28 a1.2 1.2 0 1 0 2.4 0 a1.2 1.2 0 1 0 -2.4 0 Z"/><path id="part-2" fill="#ddd" d="M5 20 H20 V35 H5 Z"/></svg>';
  const OVERLAP = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><path id="part-0" fill="#c33" fill-rule="nonzero" d="M10 10H60V60H10Z M40 40H90V90H40Z M20 70L45 95L70 70L45 80Z M60 10L90 10L60 10Z"/><path id="part-1" fill="#33c" d="M70 10L95 40L95 10L70 40Z"/></svg>';
  const fixtures = [['nova', readFixture('fixtures/nova.svg')], ['orbit', readFixture('fixtures/orbit.svg')], ['duo', readFixture('fixtures/duo.svg')], ['test-logo', readFixture('tests/test-logo.svg')], ['hairline+dot', HAIR], ['overlap+self-intersect', OVERLAP]];

  await step('watertight: all fixtures x all bevel settings through the real parse/tessellate/build path', async () => {
    let solids = 0;
    for (const [fname, svg] of fixtures) {
      for (const s of SETTINGS) {
        const r = await meshReport(svg, s.logo);
        assert.equal(r.bad.length, 0, `${fname} / ${s.name}: ${JSON.stringify(r.bad.slice(0, 2))}`);
        assert.equal(r.unsound, 0, `${fname} / ${s.name}: unsound triangulation`);
        solids += r.parts;
      }
    }
    console.log(`     ${solids} solids watertight over ${fixtures.length} fixtures x ${SETTINGS.length} settings`);
  });

  let epsResult = null;
  if (fs.existsSync(EPS)) {
    epsResult = await ingestEps(fs.readFileSync(EPS));
    fs.writeFileSync(path.join(outDir, 'eps-normalized.svg'), epsResult.svg);
  }

  if (!epsResult) skip('real EPS', 'client file not found');
  else {
    await step('real EPS: ingest outlines the ring strokes into parts', async () => {
      assert.equal(epsResult.parts, 28, 'text parts plus three outlined ring strokes');
      assert.ok(epsResult.warnings.some((w) => /Stroke/i.test(w)));
      assert.equal(epsResult.partsInfo.filter((p) => p.fill !== '#100f0d').length, 3, 'three grey ring parts');
    });

    await step('real EPS: watertight at every bevel setting; thin COUNTDOWN strokes stay clean', async () => {
      const lines = [];
      for (const s of SETTINGS) {
        const r = await meshReport(epsResult.svg, s.logo);
        assert.equal(r.bad.length, 0, `EPS / ${s.name}: ${JSON.stringify(r.bad.slice(0, 2))}`);
        assert.equal(r.unsound, 0, `EPS / ${s.name}: unsound triangulation`);
        lines.push(`${s.name}: ${r.parts} parts, ${r.tris} tris, ${r.ms} ms${r.badNormals ? `, ${r.badNormals} sliver tris with disputed normals` : ''}`);
      }
      fs.writeFileSync(path.join(outDir, 'watertight-report.txt'), `Real EPS, all parts watertight (open=0, non-manifold=0, degenerate=0, outward volume>0)\n${lines.join('\n')}\n`);
      console.log(lines.map((l) => `     ${l}`).join('\n'));
    });

    await step('performance: a 25-part logo rebuilds fast enough for live slider drags', async () => {
      const t = await page.evaluate(async (svgText) => {
        const { parseLogoSvg, buildLogoParts } = await import('/src/geometry.js');
        const { createDefaultSequence } = await import('/src/schema.js');
        const lp = { ...createDefaultSequence().logo, bevel: { preset: 'deco-ridge' }, bevelSize: 0.3, bevelThickness: 0.2, bevelSegments: 1 };
        const time = (l) => { const t0 = performance.now(); buildLogoParts(parseLogoSvg(svgText, l.fitWidth), l); return Math.round(performance.now() - t0); };
        const cold = time(lp);
        const depth = time({ ...lp, depth: 1.6 });
        const size = time({ ...lp, bevelSize: 0.28 });
        const size2 = time({ ...lp, bevelSize: 0.26 });
        const round = time({ ...lp, bevel: { preset: 'round' }, bevelSegments: 8 });
        return { cold, depth, size, size2, round };
      }, epsResult.svg);
      console.log(`     cold ${t.cold} ms, depth change ${t.depth} ms, size change ${t.size} / ${t.size2} ms, round x8 ${t.round} ms`);
      assert.ok(t.depth < 400, `depth drag ${t.depth} ms`);
      assert.ok(t.size < 1500 && t.size2 < 1500, `size drag ${t.size} / ${t.size2} ms`);
    });
  }

  await step('legacy mapping: v1 logo params (no logo.bevel) equal an explicit round bevel', async () => {
    const r = await page.evaluate(async (svgText) => {
      const { parseLogoSvg, buildLogoParts } = await import('/src/geometry.js');
      const { normalizeSequence } = await import('/src/schema.js');
      const legacy = { fitWidth: 10, depth: 1.1, bevelSize: 0.09, bevelThickness: 0.05, bevelSegments: 5, curveSegments: 24, creaseAngle: 48, uvScale: 0.25, partOffsets: {} };
      const a = normalizeSequence({ logo: legacy }).logo;
      const b = { ...a, bevel: { preset: 'round', size: 0.09, depth: 0.05, segments: 5 } };
      const parsed = parseLogoSvg(svgText, 10);
      const pa = buildLogoParts(parsed, a), pb = buildLogoParts(parsed, b);
      const same = pa.every((p, i) => p.geometry.attributes.position.count === pb[i].geometry.attributes.position.count && p.bbox.size.every((v, k) => Math.abs(v - pb[i].bbox.size[k]) < 1e-6));
      const thick = pa[0].bbox.size[2];
      return { same, hasBevel: Boolean(a.bevel), thick };
    }, fixtures[0][1]);
    assert.ok(r.same && r.hasBevel);
    assert.ok(Math.abs(r.thick - (1.1 + 2 * 0.05)) < 1e-4, `thickness = depth + 2 x bevel thickness (${r.thick})`);
  });

  await step('hairline strokes and dots clamp cleanly; thick shapes keep the bevel', async () => {
    const r = await page.evaluate(async (svgText) => {
      const { parseLogoSvg, buildLogoParts } = await import('/src/geometry.js');
      const { createDefaultSequence } = await import('/src/schema.js');
      const lp = { ...createDefaultSequence().logo, bevelSize: 0.07, bevelThickness: 0.07, bevelSegments: 4 };
      return buildLogoParts(parseLogoSvg(svgText, lp.fitWidth), lp).map((p) => {
        const g = p.geometry, pos = g.getAttribute('position'), face = g.groups.find((x) => x.materialIndex === 0);
        let y0 = Infinity, y1 = -Infinity, x0 = Infinity, x1 = -Infinity;
        for (let i = face.start; i < face.start + face.count; i++) { y0 = Math.min(y0, pos.getY(i)); y1 = Math.max(y1, pos.getY(i)); x0 = Math.min(x0, pos.getX(i)); x1 = Math.max(x1, pos.getX(i)); }
        return { size: p.bbox.size, cap: [x1 - x0, y1 - y0] };
      });
    }, HAIR);
    const [bar, dot, block] = r;
    assert.ok(bar.cap[1] > 0.04 * bar.size[1] && bar.cap[1] < 0.2 * bar.size[1], `hairline cap ${bar.cap[1]} of ${bar.size[1]}`);
    assert.ok(dot.cap[0] > 0.05 * dot.size[0] && dot.cap[0] < 0.9 * dot.size[0], 'dot keeps a small cap');
    assert.ok(block.cap[0] > 0.8 * block.size[0], 'thick shapes keep the full bevel');
  });

  await step('fracture still works on the new geometry (shards keep volume, bevel and cut groups)', async () => {
    const r = await page.evaluate(async (svgText, src) => {
      const check = new Function('return ' + src)();
      const { parseLogoSvg, buildLogoParts, svgTransform, shapesToGroups } = await import('/src/geometry.js');
      const { fractureSites, carveShards } = await import('/src/fracture.js');
      const { createDefaultSequence } = await import('/src/schema.js');
      const lp = { ...createDefaultSequence().logo, bevel: { preset: 'deco-ridge' }, bevelSize: 0.12, bevelThickness: 0.1, bevelSegments: 1 };
      const parsed = parseLogoSvg(svgText, lp.fitWidth);
      const parts = buildLogoParts(parsed, lp);
      const xf = svgTransform(parsed.fit);
      const out = [];
      for (const i of [0, 2]) {
        const groups = shapesToGroups(parsed.parts[i].shapes, xf, lp.curveSegments);
        const sites = fractureSites(groups, { count: 9, seed: 5 });
        const [cx, cy] = parts[i].center;
        const shards = carveShards(parts[i].geometry, sites.map((p) => [p[0] - cx, p[1] - cy]));
        out.push({ shards: shards.length, bad: shards.filter((s) => { const m = check(s.geometry.attributes.position.array, null); return m.volume <= 0; }).length, detail: shards.map((s) => { const m = check(s.geometry.attributes.position.array, null); return [m.open, m.degenerate, +m.volume.toFixed(4)]; }), groups: [...new Set(shards.flatMap((s) => s.geometry.groups.map((g) => g.materialIndex)))].sort() });
      }
      return out;
    }, fixtures[0][1], checkMesh.toString());
    for (const o of r) {
      assert.ok(o.shards >= 4, `${o.shards} shards`);
      assert.equal(o.bad, 0, `shards have positive volume ${JSON.stringify(o.detail)}`);
      assert.ok(o.groups.includes(3) && o.groups.includes(1), `shard groups ${o.groups} include bevel and cut`);
    }
  });

  await step('Geometry panel: 8 presets with icons, selection rebuilds the logo, bulge and direction controls work', async () => {
    await page.evaluate((s) => window.app.loadSvgText(s), fixtures[0][1]);
    await page.evaluate(() => window.app.applyPreset('hero-gold'));
    await page.click('#tab-geometry');
    await page.waitForSelector('#bevel-presets .bevel-preset');
    const info = await page.$$eval('#bevel-presets .bevel-preset', (els) => els.map((e) => ({ id: e.dataset.preset, name: e.textContent, icon: Boolean(e.querySelector('svg path')) })));
    assert.deepEqual(info.map((i) => i.id), BEVEL_PRESETS.map((p) => p.id));
    assert.ok(info.every((i) => i.icon && i.name), 'each preset has a drawn icon and a name');
    const before = await page.evaluate(() => window.engine.getParts()[0].geometry.attributes.position.count);
    await page.click('#bevel-presets [data-preset="deco-ridge"]');
    await page.evaluate(() => window.app.flush());
    await new Promise((r) => setTimeout(r, 400));
    const s = await page.evaluate(() => ({ b: window.app.store.state.logo.bevel, size: window.app.store.state.logo.bevelSize, on: document.querySelector('#bevel-presets .on')?.dataset.preset }));
    assert.equal(s.b.preset, 'deco-ridge');
    assert.equal(s.on, 'deco-ridge');
    assert.equal(s.size, 0.34);
    const after = await page.evaluate(() => window.engine.getParts()[0].geometry.attributes.position.count);
    assert.ok(after > before * 1.2, `deco ridge adds geometry (${before} -> ${after})`);
    const labels = await page.$$eval('#inspector > .panel:not([hidden]) .row .lbl', (els) => els.map((e) => e.textContent));
    for (const l of ['Bevel size', 'Bevel thickness', 'Bevel segments', 'Bulge', 'Direction', 'Corner join', 'Miter limit', 'Avoid overlap', 'Back cap']) assert.ok(labels.includes(l), `row ${l}`);
    await page.evaluate(() => window.app.ctx.edit((st) => { st.logo.bevel = { ...st.logo.bevel, linked: false }; }));
    await new Promise((r) => setTimeout(r, 300));
    const labels2 = await page.$$eval('#inspector > .panel:not([hidden]) .row .lbl', (els) => els.map((e) => e.textContent));
    assert.ok(labels2.includes('Back size'), 'unlinked back cap shows its own controls');
    await page.evaluate(() => window.app.ctx.edit((st) => { st.logo.bevel = { ...st.logo.bevel, linked: true, mode: 'outward' }; }));
    await page.evaluate(() => window.app.flush());
    await new Promise((r) => setTimeout(r, 300));
    const wide = await page.evaluate(() => window.engine.getParts()[0].bbox.size[0]);
    await page.evaluate(() => window.app.ctx.edit((st) => { st.logo.bevel = { ...st.logo.bevel, mode: 'inward' }; }));
    await page.evaluate(() => window.app.flush());
    await new Promise((r) => setTimeout(r, 300));
    const narrow = await page.evaluate(() => window.engine.getParts()[0].bbox.size[0]);
    assert.ok(wide > narrow + 0.05, `outward bevel grows the letter (${narrow.toFixed(3)} -> ${wide.toFixed(3)})`);
    await page.screenshot({ path: path.join(outDir, 'geometry-panel.png') });
  });

  // -------------------------------------------------------------- pictures
  const GOLD = { face: 'brushed-gold', bevel: 'polished-gold', side: 'brushed-gold' };
  const shot = async (name, svg, opts) => {
    const buf = await shoot(page, svg, opts);
    fs.writeFileSync(path.join(outDir, name), buf);
    return buf;
  };

  if (epsResult) {
    await step('pictures: before/after grazing close-ups of the real EPS (same camera, same outlines)', async () => {
      const fills = (p) => p.fill === '#100f0d';
      const plain = subsetSvg(epsResult, fills, false);
      const cam = { cam: [-6.4, 1.2, 4.8], target: [-3.3, 2.5, 0], fov: 21, w: 1500, h: 700, logo: { depth: 1.2, bevelSize: 0.12, bevelThickness: 0.12, bevelSegments: 8 }, mat: 'clay-gray', env: 'studio-softbox', samples: 6 };
      const after = await shoot(page, plain, cam);
      fs.writeFileSync(path.join(outDir, 'after_grazing_closeup.png'), after);
      let before = null;
      try {
        oldDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lv-v1-'));
        execFileSync('sh', ['-c', `git -C "${root}" archive ${V1_COMMIT} public | tar -x -C "${oldDir}"`]);
        const app = express();
        app.use('/vendor/three/build', express.static(path.join(root, 'node_modules/three/build')));
        app.use('/vendor/three/addons', express.static(path.join(root, 'node_modules/three/examples/jsm')));
        app.use(express.static(path.join(oldDir, 'public')));
        oldServer = await new Promise((res) => { const s = app.listen(PORT + 1, '127.0.0.1', () => res(s)); });
        const oldPage = await browser.newPage();
        await oldPage.goto(`http://127.0.0.1:${PORT + 1}`, { waitUntil: 'load' });
        await oldPage.waitForFunction('window.app && window.app.presets.length > 0');
        before = await shoot(oldPage, plain, cam);
        await oldPage.close();
        fs.writeFileSync(path.join(outDir, 'before_grazing_closeup.png'), before);
      } catch (e) {
        console.log(`     v1 tree unavailable (${e.message.split('\n')[0]}); before picture skipped`);
      }
      if (before) {
        const W = 1500, H = 700;
        await sharp({ create: { width: W, height: H * 2, channels: 4, background: '#000' } }).composite([
          { input: await labelled(before, 'BEFORE (v1 extrusion)', W, H), top: 0, left: 0 },
          { input: await labelled(after, 'AFTER (inset-based bevel)', W, H), top: H, left: 0 },
        ]).png().toFile(path.join(outDir, 'before_after_grazing.png'));
      }
      const withRings = await shoot(page, epsResult.svg, { ...cam, w: 1500, h: 700 });
      fs.writeFileSync(path.join(outDir, 'after_with_outlined_rings.png'), withRings);
    });

    await step('pictures: hairline ring strokes before / after the stroke-proportional depth limit (real EPS, grazing)', async () => {
      const cam = { cam: [-11, 2.5, 7], target: [0, -0.4, 0], fov: 30, w: 1500, h: 700, mat: 'clay-gray', env: 'studio-softbox', samples: 6 };
      const logo = { depth: 1.2, bevelSize: 0.08, bevelThickness: 0.08, bevelSegments: 6 };
      const before = await shoot(page, epsResult.svg, { ...cam, logo: { ...logo, hairlineDepth: 0 } });
      const after = await shoot(page, epsResult.svg, { ...cam, logo });
      fs.writeFileSync(path.join(outDir, 'hairline_before.png'), before);
      fs.writeFileSync(path.join(outDir, 'hairline_after.png'), after);
      const W = 1500, H = 700;
      await sharp({ create: { width: W, height: H * 2, channels: 4, background: '#000' } }).composite([
        { input: await labelled(before, 'BEFORE (rings extruded to the full depth: deep fins)', W, H), top: 0, left: 0 },
        { input: await labelled(after, 'AFTER (depth limited by stroke thickness: fine wires)', W, H), top: H, left: 0 },
      ]).png().toFile(path.join(outDir, 'hairline_before_after.png'));
      assert.notDeepEqual(before, after, 'the depth limit must change the render');
    });

    await step('pictures: contact sheet of the 8 bevel presets on the real 2027 and on nova', async () => {
      const digits = subsetSvg(epsResult, (p) => p.bbox.minY > 330 && p.bbox.maxY - p.bbox.minY > 200);
      const sheet = async (svg, name, opts) => {
        const cells = [];
        for (const p of BEVEL_PRESETS) {
          const logo = { ...(opts.logo || {}), bevel: { preset: p.id }, bevelSize: p.suggest.size, bevelThickness: p.suggest.depth, bevelSegments: p.suggest.segments };
          cells.push(await labelled(await shoot(page, svg, { ...opts, w: 700, h: 450, logo }), p.name, 700, 450));
        }
        await sharp({ create: { width: 1400, height: 1800, channels: 4, background: '#000' } })
          .composite(cells.map((c, i) => ({ input: c, left: (i % 2) * 700, top: Math.floor(i / 2) * 450 }))).png().toFile(path.join(outDir, name));
      };
      await sheet(digits, 'presets_real_2027.png', { cam: [0.5, -3.9, 13.6], target: [0.4, -1.6, 0], fov: 22, mat: GOLD, logo: { depth: 1.6 } });
      await sheet(readFixture('fixtures/nova.svg'), 'presets_nova.png', { cam: [-3, 1.2, 13.5], target: [0, 0, 0], fov: 30, mat: GOLD, logo: { depth: 1.2 } });
    });

    await step('pictures: Deco Ridge on the real "2027" next to the client reference', async () => {
      const digits = subsetSvg(epsResult, (p) => p.bbox.minY > 330 && p.bbox.maxY - p.bbox.minY > 200);
      const ours = await shoot(page, digits, {
        cam: [0.1, -2.6, 14.5], target: [0.4, -1.6, 0], fov: 22, w: 1120, h: 700, samples: 8, mat: GOLD,
        logo: { depth: 1.2, bevelSize: 0.34, bevelThickness: 0.3, bevelSegments: 1, bevel: { preset: 'deco-ridge' } },
        lights: [
          { id: 'key', type: 'area', color: '#fff2d6', intensity: 55, position: [-2, 9, 10], target: [0, -1.5, 0], size: [10, 3] },
          { id: 'fill', type: 'area', color: '#ffc7e8', intensity: 14, position: [8, -4, 7], target: [0, -1.5, 0], size: [4, 6] },
        ],
      });
      fs.writeFileSync(path.join(outDir, 'deco_ridge_render.png'), ours);
      if (!fs.existsSync(REF_PNG)) { skip('reference side-by-side', 'reference PNG missing'); return; }
      const ref = await sharp(REF_PNG).extract({ left: 250, top: 320, width: 740, height: 345 }).resize(1120, 523).png().toBuffer();
      await sharp({ create: { width: 2240, height: 700, channels: 4, background: '#08080a' } }).composite([
        { input: await sharp(ref).flatten({ background: '#08080a' }).extend({ top: 88, bottom: 89, background: '#08080a' }).toBuffer(), left: 0, top: 0 },
        { input: await sharp(ours).flatten({ background: '#08080a' }).toBuffer(), left: 1120, top: 0 },
        { input: label('REFERENCE (client render)', 1120, 700), left: 0, top: 0 },
        { input: label('DECO RIDGE (this app)', 1120, 700), left: 1120, top: 0 },
      ]).png().toFile(path.join(outDir, 'deco_ridge_vs_reference.png'));
    });
  } else skip('pictures: real-EPS evidence', 'client file not found');

  await step('a speck smaller than the geometry tolerance is skipped with a warning; bounds, camera and render stay finite', async () => {
    const r = await page.evaluate(async () => {
      const svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 4"><path id="part-0" fill="#ddd" d="M0 0H10V4H0Z"/><path id="part-1" fill="#f00" d="M4 1h0.00015v0.00015h-0.00015Z"/></svg>';
      window.app.loadSvgText(svg);
      window.app.setMode('sequence');
      const e = window.app.engine;
      const box = e.logoBox;
      e.renderAt(1);
      const parts = e.getParts();
      const finite = [...box.min.toArray(), ...box.max.toArray()].every(Number.isFinite);
      const geoOk = parts.every((p) => p.geometry.attributes.position.count > 0 && Number.isFinite(p.geometry.boundingSphere.radius));
      return { parts: parts.length, ids: parts.map((p) => p.id), finite, geoOk, warnings: e.logoWarnings, raw: e.nodes.map((n) => n.raw.id) };
    });
    assert.equal(r.parts, 1, 'the speck is not built');
    assert.ok(r.finite && r.geoOk, 'bounds and geometry are finite');
    assert.deepEqual(r.raw, ['part-0']);
    assert.equal(r.warnings.length, 1, 'one warning for the skipped speck');
    await page.evaluate(async (svgText) => window.app.loadSvgText(svgText), readFixture('fixtures/nova.svg'));
  });

  await step('server drops the same specks the builder would (aligned thresholds)', async () => {
    const svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="-1 -1 12 6"><path fill="#ddd" d="M0 0H10V4H0Z"/><path fill="#f00" d="M4 1h0.00015v0.00015h-0.00015Z"/><path fill="#0f0" d="M6 1h0.01v0.01h-0.01Z"/></svg>';
    const r = normalizeSvg(svg, { keepBackground: true });
    assert.deepEqual(r.partsInfo.map((p) => p.fill).sort(), ['#00ff00', '#dddddd'], 'sub-tolerance speck dropped, 0.01-unit dot kept');
  });

  await step('hairline parts extrude as fine wires; the per-part depth offset overrides', async () => {
    const r = await page.evaluate(async (svgText) => {
      const { parseLogoSvg, buildLogoParts } = await import('/src/geometry.js');
      const { createDefaultSequence } = await import('/src/schema.js');
      const lp = { ...createDefaultSequence().logo, depth: 1.2, bevelSize: 0.02, bevelThickness: 0.02 };
      const z = (l) => buildLogoParts(parseLogoSvg(svgText, l.fitWidth), l).map((p) => p.bbox.size[2]);
      return { auto: z(lp), off: z({ ...lp, hairlineDepth: 0 }), over: z({ ...lp, partOffsets: { 'part-0': { depth: 1 } } }) };
    }, '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 200 40"><path id="part-0" fill="#ddd" d="M5 12 H195 V12.5 H5 Z"/><path id="part-2" fill="#ddd" d="M5 20 H25 V38 H5 Z"/></svg>');
    assert.ok(r.auto[0] < 0.4 * r.off[0], `hairline bar depth ${r.auto[0].toFixed(3)} vs unclamped ${r.off[0].toFixed(3)}`);
    assert.ok(Math.abs(r.auto[1] - r.off[1]) < 1e-6, 'a thick block keeps its full depth');
    assert.ok(r.over[0] > r.auto[0] + 0.9, `depth offset adds on top (${r.over[0]})`);
  });

  await step('no console errors during the geometry run', async () => {
    const real = errors.filter((e) => !/favicon|404/.test(e));
    assert.deepEqual(real, []);
  });
} finally {
  await browser.close();
  server.close();
  oldServer?.close();
  if (oldDir) fs.rmSync(oldDir, { recursive: true, force: true });
}

console.log(failed ? `\n${failed} step(s) FAILED` : '\nAll v2 geometry tests passed');
process.exit(failed ? 1 : 0);
