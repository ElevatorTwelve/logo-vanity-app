import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import puppeteer from 'puppeteer-core';
import sharp from 'sharp';
import { start } from '../server.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const outDir = path.join(root, 'tests', 'out');
fs.mkdirSync(outDir, { recursive: true });

const CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const only = process.env.ONLY ? process.env.ONLY.split(',') : null;
const W = 960, H = 540;
const SAMPLES = Number(process.env.SAMPLES || 8);

const server = await start(0);
const base = `http://127.0.0.1:${server.address().port}`;
const browser = await puppeteer.launch({
  executablePath: CHROME,
  headless: 'new',
  args: ['--use-angle=metal', '--enable-gpu', '--ignore-gpu-blocklist', '--no-first-run', '--window-size=1400,900'],
});
const errors = [];
let failed = 0;
const step = async (name, fn) => {
  try {
    await fn();
    console.log(`ok   ${name}`);
  } catch (err) {
    failed++;
    console.log(`FAIL ${name}\n     ${err.stack || err}`);
  }
};

try {
  const page = await browser.newPage();
  await page.setViewport({ width: 1400, height: 900 });
  page.on('console', (m) => { if (['error', 'warning'].includes(m.type())) errors.push(`${m.type()}: ${m.text()}`); });
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
  await page.goto(base, { waitUntil: 'load' });
  await page.waitForFunction('window.app && window.app.presets.length > 0');

  const gl = await page.evaluate(() => {
    const g = window.engine.renderer.getContext();
    return { webgl2: g instanceof WebGL2RenderingContext, renderer: g.getParameter(g.RENDERER) };
  });
  console.log('GL:', JSON.stringify(gl));
  assert.ok(gl.webgl2, 'WebGL2 context required');

  const logoFile = process.env.LOGO || 'tests/test-logo.svg';
  const svg = fs.readFileSync(path.join(root, logoFile), 'utf8');
  const logoTag = path.basename(logoFile, '.svg');
  await page.evaluate((s) => window.app.loadSvgText(s), svg);

  const analyze = async (file) => {
    const { data, info } = await sharp(file).raw().toBuffer({ resolveWithObject: true });
    const px = (x, y) => data.slice((y * info.width + x) * 4, (y * info.width + x) * 4 + 4);
    let solid = 0, partial = 0;
    for (let i = 3; i < data.length; i += 4) { if (data[i] > 250) solid++; else if (data[i] > 4) partial++; }
    return {
      info, corners: [px(0, 0), px(info.width - 1, 0), px(0, info.height - 1), px(info.width - 1, info.height - 1)].map((p) => p[3]),
      solidFrac: solid / (info.width * info.height), partialFrac: partial / (info.width * info.height),
    };
  };
  const save = async (name, dataUrl) => {
    const file = path.join(outDir, name);
    fs.writeFileSync(file, Buffer.from(dataUrl.split(',')[1], 'base64'));
    return file;
  };
  const composite = async (file, name, bg) => {
    const meta = await sharp(file).metadata();
    await sharp({ create: { width: meta.width, height: meta.height, channels: 4, background: bg } })
      .composite([{ input: file }]).png().toFile(path.join(outDir, name));
  };

  await step('inspect frame', async () => {
    await page.evaluate(() => window.app.setMode('inspect'));
    const f = await save(`${logoTag}_inspect.png`, await page.evaluate((o) => window.app.captureFramePNG(0, o), { width: W, height: H, samples: 1 }));
    const a = await analyze(f);
    assert.deepEqual(a.corners, [0, 0, 0, 0], 'corner alpha must be 0');
    assert.ok(a.solidFrac > 0.03, `logo should be visible (${a.solidFrac})`);
    await page.evaluate(() => window.app.setInspect({ wireframe: true }));
    await save(`${logoTag}_inspect_wire.png`, await page.evaluate((o) => window.app.captureFramePNG(0, o), { width: W, height: H, samples: 1 }));
    await page.evaluate(() => window.app.setInspect({ wireframe: false, colorId: true }));
    await save(`${logoTag}_inspect_ids.png`, await page.evaluate((o) => window.app.captureFramePNG(0, o), { width: W, height: H, samples: 1 }));
    await page.evaluate(() => window.app.setInspect({ colorId: false }));
  });

  const presets = await page.evaluate(() => window.app.presets);
  for (const id of presets.filter((p) => !only || only.includes(p))) {
    await step(`preset ${id}`, async () => {
      await page.evaluate((p) => window.app.applyPreset(p), id);
      // presets with an exit animation hold just before it; volumetric haze is translucent light over transparency
      const { fly, duration, hold, haze } = await page.evaluate(() => {
        const sq = window.engine.getSequence();
        const ex = sq.animation.exit;
        return { fly: sq.animation.style === 'tracking-z', duration: sq.meta.duration, hold: ex.enabled ? ex.start - 0.05 : sq.meta.duration, haze: sq.lights.some((l) => l.volumetric?.enabled) || sq.environment.haze > 0 };
      });
      const fractions = (process.env.FRACTIONS || '0.04,0.18,0.35,0.55,0.8,1').split(',').map(Number);
      const hashes = [];
      let last;
      for (const fr of fractions) {
        const t = +(fr * hold).toFixed(3);
        const f = await save(`${logoTag}_${id}_${t.toFixed(2)}.png`, await page.evaluate((tt, o) => window.app.captureFramePNG(tt, o), t, { width: W, height: H, samples: SAMPLES }));
        hashes.push((await sharp(f).raw().toBuffer()).toString('base64').slice(0, 4000) + (await sharp(f).stats()).channels.map((c) => c.mean.toFixed(3)).join());
        last = f;
        const a = await analyze(f);
        if (fly && fr !== fractions[fractions.length - 1]) { /* letters flying past the lens may cover the corners mid-animation */ } else if (haze) assert.ok(a.corners.every((c) => c < 96), `haze corner alpha must stay translucent at t=${t}: ${a.corners}`);
        else assert.deepEqual(a.corners, [0, 0, 0, 0], `corner alpha must be 0 at t=${t}`);
      }
      const a = await analyze(last);
      assert.ok(a.solidFrac > 0.03, `final frame must show opaque logo pixels (${a.solidFrac})`);
      assert.ok(new Set(hashes).size > 2, 'frames must differ over time');
      await composite(last, `${logoTag}_${id}_final_on_white.png`, { r: 255, g: 255, b: 255, alpha: 1 });
      await composite(last, `${logoTag}_${id}_final_on_magenta.png`, { r: 255, g: 0, b: 255, alpha: 1 });
      await composite(last, `${logoTag}_${id}_final_on_dark.png`, { r: 22, g: 24, b: 28, alpha: 1 });
    });
  }

  if (fs.existsSync(path.join(root, 'fixtures', 'nova.svg')) && !process.env.LOGO) {
    await step('ingest fixtures/nova.svg -> all presets final frame', async () => {
      await page.evaluate(async () => {
        const blob = await (await fetch('/fixtures/nova.svg')).blob();
        await window.app.loadFiles([new File([blob], 'nova.svg')]);
      });
      assert.ok(await page.evaluate(() => window.engine.getParts().length) >= 2);
      for (const id of presets) {
        await page.evaluate((p) => window.app.applyPreset(p), id);
        const { d, haze } = await page.evaluate(() => {
          const sq = window.engine.getSequence();
          const ex = sq.animation.exit;
          return { d: ex.enabled ? ex.start - 0.05 : sq.meta.duration * 0.98, haze: sq.lights.some((l) => l.volumetric?.enabled) || sq.environment.haze > 0 };
        });
        const f = await save(`nova_${id}.png`, await page.evaluate((tt, o) => window.app.captureFramePNG(tt, o), d, { width: W, height: H, samples: SAMPLES }));
        const a = await analyze(f);
        if (haze) assert.ok(a.corners.every((c) => c < 96)); else assert.deepEqual(a.corners, [0, 0, 0, 0]);
        assert.ok(a.solidFrac > 0.03);
        await composite(f, `nova_${id}_on_dark.png`, { r: 22, g: 24, b: 28, alpha: 1 });
      }
      await page.evaluate((s) => window.app.loadSvgText(s), svg);
    });
  }

  await step('user HDR (.hdr) environment through PMREM', async () => {
    // tiny flat Radiance file: bright warm top row, dark bottom row
    const header = Buffer.from('#?RADIANCE\nFORMAT=32-bit_rle_rgbe\n\n-Y 2 +X 4\n');
    const px = (r, g, b) => { const e = Math.floor(Math.log2(Math.max(r, g, b))) + 1; return [r, g, b].map((v) => Math.min(255, Math.round((v / 2 ** e) * 256))).concat(e + 128); };
    const bytes = Buffer.concat([header, Buffer.from([...Array(4).fill(px(6, 4, 2)).flat(), ...Array(4).fill(px(0.05, 0.05, 0.08)).flat()])]);
    await page.evaluate(() => window.app.applyPreset('hero-gold'));
    const url = await page.evaluate(async (b64) => {
      const bin = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
      const u = URL.createObjectURL(new Blob([bin]));
      await window.engine.loadHDR(u, 'hdr');
      return u;
    }, bytes.toString('base64'));
    assert.ok(url.startsWith('blob:'));
    assert.equal(await page.evaluate(() => window.engine.getSequence().environment.kind), 'hdr');
    const f = await save(`${logoTag}_hdr_env.png`, await page.evaluate((o) => window.app.captureFramePNG(5, o), { width: W, height: H, samples: 4 }));
    const a = await analyze(f);
    assert.deepEqual(a.corners, [0, 0, 0, 0]);
    assert.ok(a.solidFrac > 0.03);
    await composite(f, `${logoTag}_hdr_env_on_dark.png`, { r: 22, g: 24, b: 28, alpha: 1 });
  });

  await step('determinism: renderAt(t) independent of history', async () => {
    const a = await page.evaluate(async (o) => { const x = await window.app.captureFramePNG(2.0, o); await window.app.captureFramePNG(5.0, o); return [x, await window.app.captureFramePNG(2.0, o)]; }, { width: 480, height: 270, samples: 4 });
    assert.equal(a[0], a[1]);
  });

  await step('bevel is clamped on hairline strokes and small dots (no self-intersection)', async () => {
    const hair = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 40"><path id="part-0" fill="#dddddd" d="M5 12 H95 V12.8 H5 Z"/><path id="part-1" fill="#dddddd" d="M48.8 28 a1.2 1.2 0 1 0 2.4 0 a1.2 1.2 0 1 0 -2.4 0 Z"/><path id="part-2" fill="#dddddd" d="M5 20 H20 V35 H5 Z"/></svg>';
    const r = await page.evaluate(async (svgText) => {
      const { parseLogoSvg, buildLogoParts } = await import('/src/geometry.js');
      const lp = { ...window.engine.getSequence().logo, bevelSize: 0.07, bevelThickness: 0.07, bevelSegments: 4 };
      const parsed = parseLogoSvg(svgText, lp.fitWidth);
      return buildLogoParts(parsed, lp).map((p) => {
        const g = p.geometry, pos = g.getAttribute('position'), face = g.groups.find((x) => x.materialIndex === 0);
        let y0 = Infinity, y1 = -Infinity, x0 = Infinity, x1 = -Infinity;
        for (let i = face.start; i < face.start + face.count; i++) { y0 = Math.min(y0, pos.getY(i)); y1 = Math.max(y1, pos.getY(i)); x0 = Math.min(x0, pos.getX(i)); x1 = Math.max(x1, pos.getX(i)); }
        return { size: p.bbox.size, cap: [x1 - x0, y1 - y0] };
      });
    }, hair);
    const [bar, dot, block] = r;
    assert.ok(bar.cap[1] > 0.04 * bar.size[1] && bar.cap[1] < 0.2 * bar.size[1], `hairline cap height ${bar.cap[1].toFixed(4)} of ${bar.size[1].toFixed(4)}`);
    assert.ok(dot.cap[0] > 0.05 * dot.size[0] && dot.cap[0] < 0.9 * dot.size[0], `dot cap ${dot.cap[0].toFixed(4)} of ${dot.size[0].toFixed(4)}`);
    assert.ok(block.cap[0] > 0.8 * block.size[0], 'thick shapes keep the full bevel');
    await page.evaluate((t) => window.app.loadSvgText(t), hair);
    await page.evaluate(() => window.app.setMode('inspect'));
    await save('hairline_bevel.png', await page.evaluate((o) => window.app.captureFramePNG(0, o), { width: W, height: H, samples: 4 }));
    await page.evaluate((s) => window.app.loadSvgText(s), svg);
  });

  await step('fade output is independent of render history (transparent flag recompiles)', async () => {
    const PRESET = 'luxury-pearl';
    const freshPage = async () => {
      const p = await browser.newPage();
      await p.setViewport({ width: 1400, height: 900 });
      await p.goto(base, { waitUntil: 'load' });
      await p.waitForFunction('window.app && window.app.presets.length > 0');
      await p.evaluate((s) => window.app.loadSvgText(s), svg);
      await p.evaluate((id) => window.app.applyPreset(id), PRESET);
      return p;
    };
    const alphaSum = async (p, t) => {
      const url = await p.evaluate((tt, o) => window.app.captureFramePNG(tt, o), t, { width: 480, height: 270, samples: 2 });
      const { data } = await sharp(Buffer.from(url.split(',')[1], 'base64')).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
      let sum = 0;
      for (let i = 3; i < data.length; i += 4) sum += data[i];
      return sum;
    };
    const probe = await freshPage();
    const { hold, mid } = await probe.evaluate(() => {
      const e = window.engine, d = e.getSequence().meta.duration;
      for (let t = 0; t < d; t += 0.05) {
        e.renderAt(t);
        const o = e.nodes.map((n) => n.mats[0].opacity);
        if (o.some((v) => v > 0.25 && v < 0.75)) return { hold: d, mid: t };
      }
      return { hold: d, mid: -1 };
    });
    await probe.close();
    assert.ok(mid >= 0, 'preset must have a partial-opacity frame');
    const clean = await freshPage();
    const expected = await alphaSum(clean, mid);
    await clean.close();
    const dirty = await freshPage();
    await alphaSum(dirty, hold);
    const actual = await alphaSum(dirty, mid);
    await dirty.close();
    console.log(`     mid-fade t=${mid.toFixed(2)} alpha sum fresh=${expected} after-hold=${actual}`);
    assert.equal(actual, expected, 'a fade frame rendered after the hold frame must equal the same frame on a fresh page');
  });

  if (!only || only.includes('export')) {
    await step('export ProRes 4444 + PNG sequence (1280x720, 24 frames, 8 samples)', async () => {
      await page.evaluate(() => window.app.applyPreset('hero-gold'));
      const res = await page.evaluate(() => window.app.exportSequence({ width: 1280, height: 720, fps: 24, samples: 8, frames: 24, format: 'all', name: 'test-export' }));
      assert.ok(res.outputs.length >= 2);
      const mov = path.join(root, res.outputs.find((o) => o.endsWith('.mov')));
      const webm = path.join(root, res.outputs.find((o) => o.endsWith('.webm')));
      const dir = path.join(root, res.folder);
      const probe = (f) => JSON.parse(execFileSync('/opt/homebrew/bin/ffprobe', ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=codec_name,profile,pix_fmt,width,height,nb_frames,r_frame_rate', '-of', 'json', f])).streams[0];
      const m = probe(mov);
      console.log('     mov:', JSON.stringify(m));
      assert.equal(m.codec_name, 'prores');
      assert.equal(m.profile, '4444');
      // the encoder is fed yuva444p10le; ffprobe reports the ProRes 4444 decoder format (12-bit container) for the file
      assert.ok(['yuva444p10le', 'yuva444p12le'].includes(m.pix_fmt), `pix_fmt ${m.pix_fmt}`);
      assert.equal(m.width, 1280);
      const w = probe(webm);
      console.log('     webm:', JSON.stringify(w));
      const frames = fs.readdirSync(dir).filter((f) => f.endsWith('.png'));
      assert.equal(frames.length, 24);
      const meta = await sharp(path.join(dir, frames[0])).metadata();
      assert.equal(meta.channels, 4);
      assert.equal(meta.hasAlpha, true);
      assert.equal(meta.depth, 'ushort', 'exports default to 16-bit PNG frames');
      assert.equal(probe(path.join(dir, frames[0])).pix_fmt, 'rgba64be');
      const a = await analyze(path.join(dir, frames[frames.length - 1]));
      assert.deepEqual(a.corners, [0, 0, 0, 0]);
      fs.copyFileSync(path.join(dir, frames[23]), path.join(outDir, 'export_frame_24.png'));
      // alpha survives the ProRes round trip
      const decoded = path.join(outDir, 'prores_decoded_last.png');
      execFileSync('/opt/homebrew/bin/ffmpeg', ['-v', 'error', '-y', '-sseof', '-0.1', '-i', mov, '-frames:v', '1', '-c:v', 'png', '-pix_fmt', 'rgba', decoded]);
      const d = await analyze(decoded);
      console.log('     prores decoded alpha corners:', d.corners, 'solid', d.solidFrac.toFixed(3));
      assert.deepEqual(d.corners, [0, 0, 0, 0]);
      assert.ok(d.solidFrac > 0.02);
    });
  }

  if (errors.length) console.log('Browser console issues:\n  ' + [...new Set(errors)].join('\n  '));
} finally {
  await browser.close();
  server.close();
}
console.log(failed ? `${failed} step(s) failed` : 'all steps passed');
process.exit(failed ? 1 : 0);
