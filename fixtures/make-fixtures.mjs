// Generates the test logos from real system-font glyph outlines + simple geometry. Run: node fixtures/make-fixtures.mjs
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import opentype from 'opentype.js';
import sharp from 'sharp';
import { parsePathData, transformSubs, ellipseSubs, subBounds, unionBounds, subsToD, fmt } from '../server/ingest/geom.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const FONTS = '/System/Library/Fonts/Supplemental/';
const loadFont = (f) => {
  const b = fs.readFileSync(FONTS + f);
  return opentype.parse(b.buffer.slice(b.byteOffset, b.byteOffset + b.length));
};
const sans = loadFont('Arial Bold.ttf');
const serif = loadFont('Georgia Bold.ttf');

const text = (font, str, x, y, size) => parsePathData(font.getPath(str, x, y, size).toPathData(3));
const circle = (cx, cy, r) => ellipseSubs(cx, cy, r, r);
const poly = (pts) => [{ start: pts[0], segs: pts.slice(1).map((p) => ({ t: 'L', p })) }];
const T = (dx, dy) => [1, 0, 0, 1, dx, dy];

// A logo = { w, h, shift:[dx,dy] (svg group translate), shapes:[{subs, rule, color}], bg }
function svgOf(logo, { withBg }) {
  const [dx, dy] = logo.shift;
  const inner = logo.shapes.map((s) => {
    const sh = transformSubs(s.subs, T(-dx, -dy));
    if (s.as === 'polygon') {
      const pts = [sh[0].start, ...sh[0].segs.map((g) => g.p)].map((p) => p.map(fmt).join(',')).join(' ');
      return `  <polygon points="${pts}" style="fill:rgb(11,95,255)"/>`;
    }
    const d = subsToD(sh);
    if (s.as === 'class') return `  <path class="word" d="${d}"/>`;
    return `  <path fill="${s.color}" fill-rule="${s.rule}" d="${d}"/>`;
  }).join('\n');
  const bg = withBg ? `  <rect width="${logo.w}" height="${logo.h}" fill="#ffffff"/>\n` : '';
  const css = logo.shapes.some((s) => s.as === 'class') ? `  <style>.word{fill:${logo.shapes.find((s) => s.as === 'class').color}}</style>\n` : '';
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${logo.w}" height="${logo.h}" viewBox="0 0 ${logo.w} ${logo.h}">\n${css}${bg}  <g transform="translate(${dx} ${dy})">\n${inner}\n  </g>\n</svg>\n`;
}

function epsOf(logo, { withBg, mono }) {
  const all = logo.shapes.flatMap((s) => s.subs.map(subBounds));
  const b = unionBounds(withBg ? [...all, { minX: 0, minY: 0, maxX: logo.w, maxY: logo.h }] : all);
  const H = logo.h;
  const X = (v) => fmt(v), Y = (v) => fmt(H - v);
  const rgb = (hex) => [1, 3, 5].map((i) => fmt(parseInt(hex.slice(i, i + 2), 16) / 255)).join(' ');
  let ps = `%!PS-Adobe-3.0 EPSF-3.0\n%%Title: ${logo.name}\n%%Creator: Logo Vanity fixture generator\n%%BoundingBox: ${Math.floor(b.minX)} ${Math.floor(H - b.maxY)} ${Math.ceil(b.maxX)} ${Math.ceil(H - b.minY)}\n%%HiResBoundingBox: ${fmt(b.minX)} ${fmt(H - b.maxY)} ${fmt(b.maxX)} ${fmt(H - b.minY)}\n%%LanguageLevel: 2\n%%EndComments\n%%BeginProlog\n%%EndProlog\ngsave\n`;
  const shapePs = (subs, rule, color) => {
    let s = `${mono ? '0 0 0' : rgb(color)} setrgbcolor\nnewpath\n`;
    for (const sub of subs) {
      s += `${X(sub.start[0])} ${Y(sub.start[1])} moveto\n`;
      for (const g of sub.segs) {
        s += g.t === 'L'
          ? `${X(g.p[0])} ${Y(g.p[1])} lineto\n`
          : `${X(g.c1[0])} ${Y(g.c1[1])} ${X(g.c2[0])} ${Y(g.c2[1])} ${X(g.p[0])} ${Y(g.p[1])} curveto\n`;
      }
      s += 'closepath\n';
    }
    return s + (rule === 'evenodd' ? 'eofill\n' : 'fill\n');
  };
  if (withBg) ps += shapePs(poly([[0, 0], [logo.w, 0], [logo.w, logo.h], [0, logo.h]]), 'nonzero', '#ffffff');
  for (const s of logo.shapes) ps += shapePs(s.subs, s.rule, s.color);
  return ps + 'grestore\nshowpage\n%%EOF\n';
}

async function writeLogo(name, logo, { bg = false, png = true } = {}) {
  fs.writeFileSync(path.join(here, `${name}.svg`), svgOf(logo, { withBg: bg }));
  fs.writeFileSync(path.join(here, `${name}.eps`), epsOf(logo, { withBg: bg, mono: false }));
  return svgOf(logo, { withBg: bg });
}

const render = (svg, file, width, flatten) => {
  let p = sharp(Buffer.from(svg), { density: (72 * width) / 1000 });
  if (flatten) p = p.flatten({ background: '#ffffff' });
  return p.resize({ width }).png().toFile(path.join(here, file));
};

// ---- nova: ring + triangle + "NOVA" (one compound path) ----
const BLUE = '#0b5fff';
const nova = {
  name: 'nova', w: 1000, h: 360, shift: [40, 20],
  shapes: [
    { subs: [...circle(190, 180, 130), ...circle(190, 180, 88)], rule: 'evenodd', color: BLUE },
    { subs: poly([[190, 118], [236, 208], [144, 208]]), rule: 'nonzero', color: BLUE, as: 'polygon' },
    { subs: text(sans, 'NOVA', 370, 250, 200), rule: 'nonzero', color: BLUE, as: 'class' },
  ],
};
// ---- orbit: serif wordmark + orbit ring with a planet disc inside its hole (one compound path) ----
const orbit = {
  name: 'orbit', w: 1000, h: 360, shift: [0, 0],
  shapes: [
    { subs: [...circle(170, 180, 130), ...circle(170, 180, 108), ...circle(170, 180, 56)], rule: 'evenodd', color: '#e8590c' },
    { subs: text(serif, 'Orbit', 350, 250, 230), rule: 'nonzero', color: '#1a1a1a' },
  ],
};
// ---- duo: two colours on a white artboard background ----
const duo = {
  name: 'duo', w: 1000, h: 360, shift: [0, 0],
  shapes: [
    { subs: [...circle(180, 180, 120), ...circle(180, 180, 78)], rule: 'evenodd', color: '#ff6a00' },
    { subs: text(sans, 'DUO', 360, 250, 200), rule: 'nonzero', color: '#14213d' },
  ],
};

const novaSvg = await writeLogo('nova', nova);
await render(novaSvg, 'nova.png', 1600, false);
await render(novaSvg, 'nova-small.png', 360, false);
await render(novaSvg, 'nova-white-bg.png', 1600, true);

const orbitSvg = await writeLogo('orbit', orbit);
await render(orbitSvg, 'orbit.png', 1600, false);

const duoSvg = await writeLogo('duo', duo, { bg: true });
await render(duoSvg, 'duo.png', 1600, false);
fs.writeFileSync(path.join(here, 'duo-black.eps'), epsOf(duo, { withBg: false, mono: true }));
console.log('fixtures written');
