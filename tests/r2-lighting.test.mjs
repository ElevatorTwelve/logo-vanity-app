import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import puppeteer from 'puppeteer-core';
import sharp from 'sharp';
import express from 'express';
import { integrateTrack } from '../public/src/keyable.js';
import { sampleTrack } from '../public/src/tracks.js';
import { normalizeSequence } from '../public/src/schema.js';
import { extractLook, userPresetToPreset } from '../public/src/presets/user.js';
import { evaluateShotCamera } from '../public/src/camera-path.js';
import { keepGeometryLook, resolveLogoParams } from '../public/src/geometry-overrides.js';
import { registerUserPresets } from '../server/user-presets.js';

/*
 * Round 2, stream C: sky / ambient / environment light on metals (note 13), neon emission with glow and scene lighting
 * (note 6), keyframes for lights / environment / post (note 11).
 * Pictures: tests/out/r2-lighting/.  PORT=4313 node tests/r2-lighting.test.mjs
 */

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const outDir = path.join(root, 'tests', 'out', 'r2-lighting');
fs.mkdirSync(outDir, { recursive: true });
const CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const W = 960, H = 540;
const SAMPLES = Number(process.env.SAMPLES || 4);

// relative on purpose: the server resolves the store folder against the project root, not the working directory
const presetsRel = path.join('tests', 'out', 'r2-lighting', 'user-presets');
fs.rmSync(path.join(root, presetsRel), { recursive: true, force: true });
process.env.LOGO_VANITY_PRESETS_DIR = presetsRel;
const { start } = await import('../server.js');
const server = await start(Number(process.env.PORT) || 4313);
const base = `http://127.0.0.1:${server.address().port}`;
const browser = await puppeteer.launch({
  executablePath: CHROME,
  headless: 'new',
  args: ['--use-angle=metal', '--enable-gpu', '--ignore-gpu-blocklist', '--no-first-run', '--window-size=1440,900'],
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
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

try {
  const page = await browser.newPage();
  await page.setViewport({ width: 1440, height: 900 });
  page.on('console', (m) => { if (['error', 'warning'].includes(m.type())) errors.push(`${m.type()}: ${m.text()}`); });
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
  await page.goto(base, { waitUntil: 'load' });
  await page.waitForFunction('window.app && window.app.presets.length > 0');
  await page.evaluate(async () => { window.app.loadSvgText(await (await fetch('/fixtures/nova.svg')).text()); });

  const capture = (t, o = {}) => page.evaluate((tt, op) => window.app.captureFramePNG(tt, op), t, { width: W, height: H, samples: SAMPLES, ...o });
  const decode = async (dataUrl) => {
    const buf = Buffer.from(dataUrl.split(',')[1], 'base64');
    const { data, info } = await sharp(buf).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
    return { buf, data, w: info.width, h: info.height };
  };
  const frame = async (t, o) => decode(await capture(t, o));
  const save = async (name, img, bg = { r: 14, g: 14, b: 18 }) => {
    await sharp({ create: { width: img.w, height: img.h, channels: 4, background: { ...bg, alpha: 1 } } }).composite([{ input: img.buf }]).png().toFile(path.join(outDir, `${name}.png`));
  };
  const same = (a, b) => Buffer.compare(Buffer.from(a.data), Buffer.from(b.data)) === 0;
  const luma = (img, x, y) => { const i = (y * img.w + x) * 4; return 0.2126 * img.data[i] + 0.7152 * img.data[i + 1] + 0.0722 * img.data[i + 2]; };
  /** Mean luminance of the covered pixels (alpha-weighted, straight colour). */
  const meanLogo = (img) => { let s = 0, n = 0; for (let i = 0; i < img.data.length; i += 4) if (img.data[i + 3] > 8) { s += 0.2126 * img.data[i] + 0.7152 * img.data[i + 1] + 0.0722 * img.data[i + 2]; n++; } return n ? s / n : 0; };
  const region = (img, x0, y0, x1, y1) => { let r = 0, g = 0, b = 0, a = 0, n = 0; for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) { const i = (y * img.w + x) * 4; r += img.data[i]; g += img.data[i + 1]; b += img.data[i + 2]; a += img.data[i + 3]; n++; } return { r: r / n, g: g / n, b: b / n, a: a / n }; };

  // ---------------------------------------------------------------- note 13
  const NEW_SKY = { id: 'sky-x', type: 'sky', color: '#bcd2ff', groundColor: '#3a3128', intensity: 1.4, position: [0, 1, 0], target: [0, 0, 0], tracks: {}, castShadow: false, angle: 35, penumbra: 0.6, size: [6, 3] };
  const NEW_AMB = { id: 'amb-x', type: 'ambient', color: '#ffffff', intensity: 0.8, position: [0, 0, 0], target: [0, 0, 0], tracks: {}, castShadow: false, angle: 35, penumbra: 0.6, size: [6, 3] };

  /** What the user did: apply a preset, switch every light off, environment intensity 0, then add sky + ambient. */
  const userScenario = async (preset) => {
    await page.evaluate((id) => window.app.applyPreset(id), preset);
    await page.evaluate(() => {
      const { ctx } = window.app;
      ctx.edit((s) => { for (const l of s.lights) l.enabled = false; s.environment.lightIntensity = 0; });
      ctx.setTime(0);
      ctx.setProp('env:intensity', 0);
    });
    await page.evaluate(() => window.app.flush());
    return frame(3);
  };
  const addFill = async (sky, amb) => {
    await page.evaluate(([a, b]) => { window.app.ctx.edit((s) => { s.lights.push(a, b); }); }, [sky, amb]);
    await page.evaluate(() => window.app.flush());
  };

  await step('note 13: sky + ambient light a full-metal logo (hero-gold, retro-chrome) and other presets', async () => {
    for (const preset of ['hero-gold', 'retro-chrome', 'clean-documentary', 'soft-clay-pop']) {
      const dark = await userScenario(preset);
      await addFill(NEW_SKY, NEW_AMB);
      const lit = await frame(3);
      if (preset === 'hero-gold' || preset === 'retro-chrome') { await save(`n13_after_${preset}_0_before`, dark); await save(`n13_after_${preset}_1_after`, lit); }
      const a = meanLogo(dark), b = meanLogo(lit);
      assert.ok(a < 6, `${preset}: all lights off and environment 0 is black (${a.toFixed(1)})`);
      assert.ok(b > a + 25, `${preset}: sky + ambient raise the logo luminance (${a.toFixed(1)} -> ${b.toFixed(1)})`);
    }
  });

  await step('note 13: sky and ambient each work alone, and a higher intensity is brighter', async () => {
    await userScenario('hero-gold');
    const measure = async (lights) => {
      await page.evaluate((ls) => { window.app.ctx.edit((s) => { s.lights = s.lights.filter((l) => l.enabled === false); s.lights.push(...ls); }); }, lights);
      await page.evaluate(() => window.app.flush());
      return meanLogo(await frame(3));
    };
    const sky = await measure([{ ...NEW_SKY, intensity: 1.4 }]);
    const sky2 = await measure([{ ...NEW_SKY, intensity: 2.8 }]);
    const amb = await measure([{ ...NEW_AMB, intensity: 0.8 }]);
    const amb2 = await measure([{ ...NEW_AMB, intensity: 1.6 }]);
    assert.ok(sky > 20 && amb > 20, `sky ${sky.toFixed(1)}, ambient ${amb.toFixed(1)}`);
    assert.ok(sky2 > sky + 5 && amb2 > amb + 5, `${sky.toFixed(1)} < ${sky2.toFixed(1)}, ${amb.toFixed(1)} < ${amb2.toFixed(1)}`);
    const off = await measure([{ ...NEW_AMB, intensity: 0.8, enabled: false }]);
    assert.ok(off < 6, `a disabled fill light does nothing (${off.toFixed(1)})`);
  });

  await step('note 13: environment light brightens metals with environment intensity 0', async () => {
    await userScenario('hero-gold');
    const dark = meanLogo(await frame(3));
    await page.evaluate(() => { window.app.ctx.edit((s) => { s.environment.lightIntensity = 1.5; }); });
    await page.evaluate(() => window.app.flush());
    const img = await frame(3);
    await save('n13_env_light_on_metal', img);
    assert.ok(meanLogo(img) > dark + 15, `environment light ${dark.toFixed(1)} -> ${meanLogo(img).toFixed(1)}`);
  });

  await step('note 13: keyed sky intensity (0 -> 2 over the shot) follows the keys', async () => {
    await userScenario('hero-gold');
    const keyedSky = { ...NEW_SKY, intensity: 0, tracks: { intensity: [{ t: 0, v: 0 }, { t: 4, v: 2, interp: 'linear' }] } };
    await addFill(keyedSky, { ...NEW_AMB, enabled: false });
    const a = meanLogo(await frame(0)), b = meanLogo(await frame(2)), c = meanLogo(await frame(4));
    assert.ok(a < 6 && b > a + 8 && c > b + 8, `${a.toFixed(1)} < ${b.toFixed(1)} < ${c.toFixed(1)}`);
  });

  await step('note 13: with no sky / ambient / environment light the fill shader term changes nothing (A/B against the unpatched shader, same tree)', async () => {
    for (const id of ['hero-gold', 'retro-chrome', 'clean-documentary', 'glass-gallery', 'molten-forge', 'neon-noir', 'midnight-reveal', 'spotlight-haze']) {
      await page.evaluate(() => window.app.setSequence({}));
      await page.evaluate((p) => window.app.applyPreset(p), id);
      await frame(2.5, { width: 480, height: 270, samples: 4 });
      const patched = await frame(2.5, { width: 480, height: 270, samples: 4 });
      // swap every material to the original shader (no fill hook, own program key), render the same frame again
      await page.evaluate(() => {
        const e = window.engine;
        for (const m of [...e.nodes.flatMap((n) => n.mats || []), ...e.prims.flatMap((q) => q.mats || [])]) {
          m.onBeforeCompile = (shader) => m.userData.glassCompile?.(shader);
          m.customProgramCacheKey = () => (m.userData.glass ? 'reference-glass' : 'reference-plain');
          m.needsUpdate = true;
        }
      });
      const reference = await frame(2.5, { width: 480, height: 270, samples: 4 });
      assert.ok(same(patched, reference), `${id}: frame changed by the fill term`);
    }
  });

  await step('note 13: the inspect clay look ignores sequence sky / ambient lights', async () => {
    await userScenario('hero-gold');
    await addFill(NEW_SKY, NEW_AMB);
    await page.evaluate(() => { window.app.setMode('inspect'); window.app.setInspect({ look: 'clay' }); });
    await sleep(100);
    const withFill = await frame(0, { samples: 1 });
    await page.evaluate(() => { window.app.ctx.edit((s) => { s.lights = s.lights.filter((l) => l.enabled === false); }); });
    await page.evaluate(() => window.app.flush());
    await page.evaluate(() => { window.app.setMode('inspect'); window.app.setInspect({ look: 'clay' }); });
    const without = await frame(0, { samples: 1 });
    await page.evaluate(() => window.app.setMode('sequence'));
    assert.ok(same(withFill, without), 'inspect clay must be identical with or without sequence fill lights');
  });

  // ---------------------------------------------------------------- note 6
  const neonScene = (extra = {}) => ({
    name: 'neon', meta: { fps: 24, duration: 6, width: W, height: H, seed: 5 },
    camera: { keyframes: [{ t: 0, position: [2, 3.5, 21], target: [0, -0.8, 0], fov: 32, roll: 0, interp: 'linear', ease: 'linear' }] },
    animation: { style: 'none' },
    materials: {
      default: { face: { base: 'candy-plastic', overrides: { color: '#0b0b10', roughness: 0.12 } }, bevel: { base: 'candy-plastic', overrides: { color: '#0b0b10', roughness: 0.12 } }, side: { base: 'candy-plastic', overrides: { color: '#0b0b10', roughness: 0.12 } } },
      byPart: {
        'part-0': Object.fromEntries(['face', 'bevel', 'side'].map((s) => [s, { base: 'emissive-neon', overrides: { emissive: '#ff2a8a', emissiveIntensity: 4, glow: 1, glowRadius: 0.5 } }])),
        ball: { face: { base: 'chrome', overrides: { color: '#202026', roughness: 0.08 } } },
        floor: { face: { base: 'soft-clay', overrides: { color: '#cfcfd4' } } },
      },
    },
    scene: {
      primitives: [
        { id: 'ball', kind: 'sphere', params: { radius: 1.3 }, transform: { position: [3.2, -1, 4.5], rotation: [0, 0, 0], scale: [1, 1, 1] } },
        { id: 'floor', kind: 'cube', params: { width: 26, height: 0.4, depth: 16 }, transform: { position: [0, -2.4, 2], rotation: [0, 0, 0], scale: [1, 1, 1] } },
      ],
    },
    environment: { kind: 'procedural', preset: 'dark-strips', intensity: 0.12 },
    post: { bloom: { enabled: true, strength: 0.15 } },
    lights: [],
    ...extra,
  });
  const setNeon = async (extra) => {
    await page.evaluate((s) => window.app.setSequence(s), neonScene(extra));
  };
  const ON = { emission: { enabled: true, quality: 'medium', strength: 1 } };

  let neonOff, neonOn;
  await step('note 6: neon part lights the floor and reflects in the dark glossy parts (picture, feature on vs off)', async () => {
    await setNeon({});
    neonOff = await frame(0.5);
    await setNeon(ON);
    neonOn = await frame(0.5);
    await save('neon_off', neonOff);
    await save('neon_on', neonOn);
    // floor patch in front of / under the ring (pink spill)
    const floorOff = region(neonOff, 250, 380, 470, 470), floorOn = region(neonOn, 250, 380, 470, 470);
    assert.ok(floorOn.r > floorOff.r + 8, `floor red ${floorOff.r.toFixed(1)} -> ${floorOn.r.toFixed(1)}`);
    assert.ok(floorOn.r > floorOn.g * 1.8 && floorOn.r > floorOn.b * 1.2, `spill is pink (${floorOn.r.toFixed(0)},${floorOn.g.toFixed(0)},${floorOn.b.toFixed(0)})`);
    // the dark glossy ball reflects the neon
    const ballOff = region(neonOff, 560, 270, 710, 410), ballOn = region(neonOn, 560, 270, 710, 410);
    assert.ok(ballOn.r > ballOff.r + 3, `ball reflection ${ballOff.r.toFixed(1)} -> ${ballOn.r.toFixed(1)}`);
    // dark lettering picks up the colour on its edges
    const textOff = region(neonOff, 420, 195, 700, 280), textOn = region(neonOn, 420, 195, 700, 280);
    assert.ok(textOn.r > textOff.r, `lettering ${textOff.r.toFixed(1)} -> ${textOn.r.toFixed(1)}`);
  });

  await step('note 6: emission disabled = identical to a sequence without the field; glow works with bloom off', async () => {
    await setNeon({ emission: { enabled: false, quality: 'high', strength: 3 } });
    const disabled = await frame(0.5);
    assert.ok(same(disabled, neonOff), 'emission.enabled=false must change nothing');
    await page.evaluate(() => { const s = JSON.parse(JSON.stringify(window.app.store.state)); delete s.emission; return window.app.setSequence(s); });
    assert.ok(same(await frame(0.5), neonOff), 'a sequence without the emission field renders the same');
    assert.equal(await page.evaluate(() => window.engine.emission.group.visible), false);
    assert.equal(await page.evaluate(() => window.engine.emission.group.children.length), 0, 'no proxy light exists while the feature is off');
    // glow independent of the global bloom
    await setNeon({ post: { bloom: { enabled: false, strength: 0 } } });
    const glowOn = await frame(0.5);
    await setNeon({ post: { bloom: { enabled: false, strength: 0 } }, materials: { byPart: { 'part-0': Object.fromEntries(['face', 'bevel', 'side'].map((s) => [s, { base: 'emissive-neon', overrides: { emissive: '#ff2a8a', emissiveIntensity: 4, glow: 0 } }])) } } });
    const glowOff = await frame(0.5);
    await save('neon_glow_on_bloom_off', glowOn);
    await save('neon_glow_off_bloom_off', glowOff);
    const halo = (img) => region(img, 215, 150, 250, 330);
    assert.ok(halo(glowOn).a > halo(glowOff).a + 20 && halo(glowOn).r > halo(glowOff).r, 'glow draws a halo with global bloom off');
  });

  await step('note 6: deterministic with emission lighting and glow on (same t twice, with sub-frame samples)', async () => {
    await setNeon(ON);
    const a = await frame(1.3, { samples: 8, shutter: 180 });
    const b = await frame(1.3, { samples: 8, shutter: 180 });
    assert.ok(same(a, b), 'two renders of the same frame differ');
    const c = await frame(1.3, { samples: 1 });
    const d = await frame(1.3, { samples: 1 });
    assert.ok(same(c, d), 'single-sample renders differ');
  });

  await step('note 6: the shadow catcher ground shows the neon as a coloured light pool in alpha (alpha export)', async () => {
    const ground = (extra) => {
      const sc = neonScene(extra);
      sc.scene.primitives = sc.scene.primitives.filter((p) => p.id !== 'floor');
      sc.shadows = { enabled: true, radius: 4, catcher: { enabled: true, y: -2.4, opacity: 0.5 } };
      sc.lights = [{ id: 'key', type: 'spot', color: '#ffffff', intensity: 300, position: [8, 12, 14], target: [0, 0, 0], angle: 34, penumbra: 0.6, castShadow: true }];
      return sc;
    };
    await page.evaluate((sc) => window.app.setSequence(sc), ground({}));
    const off = await frame(0.5);
    await page.evaluate((sc) => window.app.setSequence(sc), ground(ON));
    const on = await frame(0.5);
    await save('neon_catcher_pool_off', off, { r: 128, g: 128, b: 128 });
    await save('neon_catcher_pool_on', on, { r: 128, g: 128, b: 128 });
    fs.writeFileSync(path.join(outDir, 'neon_catcher_pool_alpha.png'), on.buf);
    const patch = region(on, 150, 400, 480, 520), patchOff = region(off, 150, 400, 480, 520);
    assert.ok(patch.a > patchOff.a + 10, `ground alpha ${patchOff.a.toFixed(1)} -> ${patch.a.toFixed(1)}`);
    assert.ok(patch.r > patch.g * 1.8, `the pool is pink (${patch.r.toFixed(0)},${patch.g.toFixed(0)},${patch.b.toFixed(0)})`);
    await page.evaluate((sc) => window.app.setSequence(sc), ground({ emission: { enabled: false, quality: 'medium', strength: 1 } }));
    assert.ok(same(await frame(0.5), off), 'feature off: catcher output unchanged');
  });

  await step('note 6: flicker and pulse are pure functions of time (stable under sub-samples)', async () => {
    const flick = { emissive: '#ff2a8a', emissiveIntensity: 4, glow: 1, flicker: 0.9, flickerRate: 6, pulse: 0.3, pulseRate: 0.7 };
    await setNeon({
      ...ON,
      materials: { byPart: { 'part-0': Object.fromEntries(['face', 'bevel', 'side'].map((s) => [s, { base: 'emissive-neon', overrides: flick }])) } },
    });
    const probe = await page.evaluate(async () => {
      const { emissionFactor } = await import('/src/emission.js');
      const em = { flicker: 0.9, flickerRate: 6, pulse: 0.3, pulseRate: 0.7 };
      const at = (t) => emissionFactor(em, t, 5, 'part-0:1');
      const values = Array.from({ length: 240 }, (_, i) => at(i / 24));
      return { repeat: values.every((v, i) => v === at(i / 24)), min: Math.min(...values), max: Math.max(...values), dropouts: values.filter((v) => v < 0.5).length };
    });
    assert.ok(probe.repeat && probe.max <= 1 && probe.min >= 0, JSON.stringify(probe));
    assert.ok(probe.dropouts > 3 && probe.max > 0.9, `flicker has dropouts and full-bright moments: ${JSON.stringify(probe)}`);
    const lum = [];
    for (let i = 0; i < 24; i++) { const f = await frame(i / 24, { samples: 1, width: 480, height: 270 }); lum.push(region(f, 100, 80, 200, 170).r); }
    assert.ok(Math.max(...lum) - Math.min(...lum) > 15, `brightness varies over time: ${Math.min(...lum).toFixed(0)}..${Math.max(...lum).toFixed(0)}`);
    const x = await frame(0.9, { samples: 4 }), y = await frame(0.9, { samples: 4 });
    assert.ok(same(x, y), 'flickering frame is reproducible');
  });

  await step('note 6: alpha export over black and gray (glow and spill are light in the alpha channel)', async () => {
    const free = neonScene(ON);
    free.scene.primitives = free.scene.primitives.filter((p) => p.id !== 'floor');
    await page.evaluate((s) => window.app.setSequence(s), free);
    const img = await frame(0.5);
    const blackFile = path.join(outDir, 'neon_alpha_on_black.png'), grayFile = path.join(outDir, 'neon_alpha_on_gray.png');
    await sharp({ create: { width: W, height: H, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 1 } } }).composite([{ input: img.buf }]).png().toFile(blackFile);
    await sharp({ create: { width: W, height: H, channels: 4, background: { r: 128, g: 128, b: 128, alpha: 1 } } }).composite([{ input: img.buf }]).png().toFile(grayFile);
    fs.writeFileSync(path.join(outDir, 'neon_alpha.png'), img.buf);
    // halo pixels outside the logo: partly transparent, pink straight colour
    let halo = 0, pink = 0;
    for (let y = 150; y < 330; y++) for (let x = 215; x < 250; x++) {
      const i = (y * W + x) * 4, a = img.data[i + 3];
      if (a > 10 && a < 240) { halo++; if (img.data[i] > img.data[i + 1] * 1.5) pink++; }
    }
    assert.ok(halo > 100 && pink > halo * 0.8, `halo pixels carry alpha and the neon colour (${halo}, ${pink})`);
    assert.equal(img.data[3], 0, 'far corner stays transparent');
    // composite check: over black the pixel equals colour * alpha, over gray colour * alpha + gray * (1 - alpha)
    const over = async (file, x, y) => { const { data } = await sharp(file).removeAlpha().raw().toBuffer({ resolveWithObject: true }); return [data[(y * W + x) * 3], data[(y * W + x) * 3 + 1], data[(y * W + x) * 3 + 2]]; };
    const px = 232, py = 240, i = (py * W + px) * 4, a = img.data[i + 3] / 255;
    const [br] = await over(blackFile, px, py), [gr] = await over(grayFile, px, py);
    assert.ok(Math.abs(br - img.data[i] * a) < 3, `over black: ${br} vs ${(img.data[i] * a).toFixed(1)}`);
    assert.ok(Math.abs(gr - (img.data[i] * a + 128 * (1 - a))) < 3, `over gray: ${gr} vs ${(img.data[i] * a + 128 * (1 - a)).toFixed(1)}`);
  });

  await step('note 6: works with the neon-noir preset (4 emitters), off = identical frames', async () => {
    // the preset ships with emission on; every side of each comparison sets its state explicitly
    const setEmission = async (enabled) => {
      await page.evaluate((on) => { window.app.ctx.edit((s) => { s.emission.enabled = on; }); }, enabled);
      await page.evaluate(() => window.app.flush());
    };
    await page.evaluate(() => window.app.applyPreset('neon-noir'));
    assert.equal(await page.evaluate(() => window.app.store.state.emission.enabled), true, 'the preset ships with emission on');
    await setEmission(false);
    const off = await frame(2.5, { width: 640, height: 360 });
    assert.equal(await page.evaluate(() => window.engine.emission.group.children.length), 0, 'no proxy lights while off');
    await setEmission(true);
    const on1 = await frame(2.5, { width: 640, height: 360 });
    const on2 = await frame(2.5, { width: 640, height: 360 });
    await save('neon_noir_emission_on', on1);
    await save('neon_noir_emission_off', off);
    assert.ok(same(on1, on2), 'deterministic');
    assert.ok(!same(on1, off), 'emission lighting changes the frame');
    const lights = await page.evaluate(() => window.engine.emission.group.children.length);
    assert.ok(lights > 0 && lights <= 16, `proxy lights: ${lights}`);
    await setEmission(false);
    assert.ok(same(await frame(2.5, { width: 640, height: 360 }), off), 'switching it off again restores the original frame');
    await setEmission(true);
  });

  // ---------------------------------------------------------------- note 11
  const spotLight = { id: 'spot1', type: 'spot', color: '#ffe3b8', intensity: 600, position: [-8, 9, 12], target: [0, 0, 0], angle: 28, penumbra: 0.5, castShadow: true, volumetric: { enabled: true, density: 0.6, falloff: 0.4, anisotropy: 0.5, dust: 0.5, dustSize: 1, dustSpeed: 0.5 } };
  const keyScene = (extra = {}) => ({
    name: 'keys', meta: { fps: 24, duration: 6, width: W, height: H, seed: 3 },
    camera: { keyframes: [{ t: 0, position: [5, 1.5, 23], target: [0, 0, 0], fov: 32, roll: 0, interp: 'linear', ease: 'linear' }] },
    animation: { style: 'none' },
    materials: { default: { face: { base: 'polished-gold' }, bevel: { base: 'polished-gold' }, side: { base: 'polished-gold' } } },
    environment: { kind: 'procedural', preset: 'dark-strips', intensity: 0.3 },
    post: { bloom: { enabled: true, strength: 0.3 } },
    lights: [spotLight],
    ...extra,
  });
  await page.evaluate((s) => window.app.setSequence(s), keyScene());

  /** Key a property at t0 and t1 through the same functions the UI diamond and the sliders use. */
  const keyProperty = (id, t0, v0, t1, v1) => page.evaluate(async (pid, a, b, c, d) => {
    const tm = await import('/src/ui/tracks-model.js');
    const { ctx } = window.app;
    ctx.setTime(a);
    ctx.edit((s) => tm.toggleKey(s, pid, ctx.snap(a), ctx.eps()));
    ctx.edit((s) => tm.writeValue(s, pid, ctx.snap(a), b, ctx.eps()));
    ctx.setTime(c);
    ctx.edit((s) => tm.writeValue(s, pid, ctx.snap(c), d, ctx.eps()));
    ctx.edit((s) => { const keys = tm.describe(pid).track(s); for (const k of keys) k.interp = 'linear'; });
    await window.app.flush();
  }, id, t0, v0, t1, v1);

  /** Render at t and read what the engine evaluated for a property id (one round trip, so the viewport loop cannot render in between). */
  const evaluated = (id, t) => page.evaluate((pid, tt) => {
    const e = window.engine;
    window.app.renderAt(tt);
    const m = /^light:([^:]+):(.+)$/.exec(pid);
    if (!m) return e.keyed[pid];
    const entry = e.lights.entries.find((x) => x.def.id === m[1]);
    const p = m[2];
    if (p === 'intensity') return entry.light.intensity;
    if (p === 'angle') return (entry.light.angle * 180) / Math.PI;
    if (p === 'penumbra') return entry.light.penumbra;
    const vol = { volDensity: 'density', volFalloff: 'falloff', volAnisotropy: 'anisotropy', volDust: 'dust', volDustSize: 'dustSize', volDustSpeed: 'dustSpeed' }[p];
    return entry.vol[vol];
  }, id, t);

  const SEQ_CASES = [
    ['env:haze', 0.1, 0.9], ['env:light', 0.2, 1.8], ['env:blur', 0.1, 0.9], ['shadow:softness', 2, 10],
    ['env:intensity', 0.2, 1.8], ['env:rotation', 0, 90], ['post:exposure', 0.6, 1.6], ['post:bloom', 0.1, 0.9],
    ['post:bloomRadius', 0.2, 0.8], ['post:bloomThreshold', 0.4, 2], ['post:bloomKnee', 0.1, 0.9], ['post:ca', 0, 0.6], ['post:grain', 0, 0.4],
  ];
  const LIGHT_CASES = [
    ['intensity', 100, 900], ['angle', 20, 50], ['penumbra', 0.2, 0.8],
    ['volDensity', 0.2, 1.4], ['volFalloff', 0.2, 0.8], ['volAnisotropy', 0.1, 0.7], ['volDust', 0.1, 0.9], ['volDustSize', 0.5, 2.5], ['volDustSpeed', 0.2, 1.4],
  ].map(([p, a, b]) => [`light:spot1:${p}`, a, b]);
  const ALL_CASES = [...SEQ_CASES, ...LIGHT_CASES];

  await step('note 11: every listed parameter interpolates at mid-time through the keyframe functions', async () => {
    for (const [id, a, b] of ALL_CASES) {
      await keyProperty(id, 0, a, 4, b);
      const mid = await evaluated(id, 2);
      assert.ok(Math.abs(mid - (a + b) / 2) < 1e-4, `${id} at 2s = ${mid}, expected ${(a + b) / 2}`);
      assert.ok(Math.abs((await evaluated(id, 0)) - a) < 1e-4, `${id} at 0`);
      assert.ok(Math.abs((await evaluated(id, 4)) - b) < 1e-4, `${id} at 4`);
    }
  });

  await step('note 11: tracks are in the timeline rows, sorted, with the standard key format', async () => {
    const info = await page.evaluate(async () => {
      const tm = await import('/src/ui/tracks-model.js');
      const rows = tm.trackRows(window.app.store.state, (id) => id).map((r) => r.id);
      const seq = window.app.store.state;
      const keys = tm.describe('light:spot1:volDustSpeed').track(seq);
      return { rows, keys, sorted: keys.every((k, i) => i === 0 || keys[i - 1].t <= k.t) };
    });
    for (const [id] of ALL_CASES) assert.ok(info.rows.includes(id), `row ${id}`);
    assert.ok(info.sorted && info.keys.length === 2 && info.keys.every((k) => typeof k.t === 'number' && typeof k.v === 'number' && k.interp), JSON.stringify(info.keys));
  });

  await step('note 11: keys survive project save and load, and the engine still evaluates them', async () => {
    const json = await page.evaluate(() => JSON.parse(JSON.stringify(window.app.ctx.project.serialize())));
    await page.evaluate((s) => window.app.setSequence(s), keyScene());
    assert.equal(await page.evaluate(() => window.app.store.state.environment.hazeTrack.length), 0);
    await page.evaluate((d) => window.app.ctx.openProject(JSON.parse(JSON.stringify(d))), json);
    await page.evaluate(() => window.app.flush());
    for (const [id, a, b] of ALL_CASES) {
      assert.ok(Math.abs((await evaluated(id, 2)) - (a + b) / 2) < 1e-4, `${id} after load`);
    }
  });

  await step('note 11: undo and redo step through the keys', async () => {
    const lens = () => page.evaluate(async () => {
      const tm = await import('/src/ui/tracks-model.js');
      const s = window.app.store.state;
      return ['env:haze', 'post:bloomRadius', 'light:spot1:angle', 'light:spot1:volDustSpeed'].map((id) => tm.describe(id).track(s).length);
    });
    assert.deepEqual(await lens(), [2, 2, 2, 2]);
    await page.evaluate(async () => {
      const tm = await import('/src/ui/tracks-model.js');
      const { ctx } = window.app;
      ctx.setTime(2);
      for (const id of ['env:haze', 'post:bloomRadius', 'light:spot1:angle', 'light:spot1:volDustSpeed']) ctx.edit((s) => tm.toggleKey(s, id, ctx.snap(2), ctx.eps()));
    });
    assert.deepEqual(await lens(), [3, 3, 3, 3], 'four diamonds add four keys');
    await page.evaluate(() => window.app.store.undo());
    assert.deepEqual(await lens(), [3, 3, 3, 2], 'undo takes back the last key');
    await page.evaluate(() => window.app.store.redo());
    assert.deepEqual(await lens(), [3, 3, 3, 3], 'redo brings it back');
    await page.evaluate(() => { for (let i = 0; i < 4; i++) window.app.store.undo(); });
    assert.deepEqual(await lens(), [2, 2, 2, 2], 'undo steps back through every key edit');
    await page.evaluate(() => window.app.store.redo());
    await page.evaluate(() => window.app.store.undo());
  });

  await step('note 11: keyed dust speed is integrated (no jumps) and keyed values are reproducible', async () => {
    const phases = await page.evaluate(() => {
      const out = [];
      for (let i = 0; i <= 480; i++) { window.app.renderAt(i / 120); out.push(window.engine.lights.entries.find((x) => x.def.id === 'spot1').vol.dustPhase); }
      return out;
    });
    let maxStep = 0;
    for (let i = 1; i < phases.length; i++) { const d = phases[i] - phases[i - 1]; assert.ok(d >= -1e-9, 'phase never runs backwards'); maxStep = Math.max(maxStep, d); }
    assert.ok(maxStep <= 1.4 / 120 * 1.02, `phase step ${maxStep} is bounded by the maximum speed`);
    // exact reference: speed ramps 0.2 -> 1.4 linearly over 0..4s => phase(4) = 3.2
    assert.ok(Math.abs(phases[480] - 3.2) < 0.01, `phase at 4s = ${phases[480]}`);
    const a = await frame(2.1, { samples: 4 }), b = await frame(2.1, { samples: 4 });
    assert.ok(same(a, b), 'frames with keyed volumetrics are reproducible');
  });

  await step('note 11: strip of 6 frames with keyed haze + spot cone angle + bloom radius', async () => {
    await page.evaluate((s) => window.app.setSequence(s), keyScene({ environment: { kind: 'procedural', preset: 'dark-strips', intensity: 0.3, haze: 0 } }));
    await keyProperty('env:haze', 0, 0, 5, 0.9);
    await keyProperty('light:spot1:angle', 0, 14, 5, 40);
    await keyProperty('post:bloomRadius', 0, 0.1, 5, 1);
    await keyProperty('post:bloom', 0, 0.6, 5, 0.6);
    const frames = [];
    for (let i = 0; i < 6; i++) frames.push(await frame(i, { width: 480, height: 270 }));
    await sharp({ create: { width: 480 * 3, height: 270 * 2, channels: 4, background: { r: 8, g: 8, b: 10, alpha: 1 } } })
      .composite(frames.map((f, i) => ({ input: f.buf, left: (i % 3) * 480, top: Math.floor(i / 3) * 270 }))).png().toFile(path.join(outDir, 'keyed_strip.png'));
    for (let i = 1; i < frames.length; i++) assert.ok(!same(frames[i], frames[i - 1]), `frame ${i} differs from the previous one`);
    const covered = frames.map((f) => { let n = 0; for (let k = 3; k < f.data.length; k += 4) if (f.data[k] > 8) n++; return n; });
    assert.ok(covered[5] > covered[0] * 1.15, `the beam widens and the haze thickens: ${covered.join()}`);
  });

  // ---------------------------------------------------------------- UI
  const ui = (fn, ...args) => page.evaluate(fn, ...args);
  /** Open a section and scroll it to the top of the inspector before a picture. */
  const showSection = (title) => ui((t) => {
    const sec = [...document.querySelectorAll('#inspector .sect')].find((s) => s.querySelector('.sect-head span')?.textContent.toLowerCase().startsWith(t.toLowerCase()));
    if (!sec) return false;
    sec.dataset.open = '1';
    const box = document.querySelector('#inspector');
    const holder = box.scrollHeight > box.clientHeight + 4 ? box : box.parentElement;
    holder.scrollTop = sec.offsetTop - box.offsetTop - 4;
    return true;
  }, title);
  await step('UI: key toggles on the Lights, Environment, Post and Materials tabs; timeline rows; pictures', async () => {
    await page.evaluate((s) => window.app.setSequence(s), keyScene());
    await page.evaluate(() => window.app.applyPreset('spotlight-haze'));
    await ui(async () => {
      const tm = await import('/src/ui/tracks-model.js');
      const { ctx } = window.app;
      const lightId = ctx.seq.lights.find((l) => l.type === 'spot').id;
      ctx.edit((s) => { const l = s.lights.find((q) => q.id === lightId); l.volumetric = { enabled: true, density: 0.5, falloff: 0.5, anisotropy: 0.45, occlude: true, dust: 0.5, dustSize: 1, dustSpeed: 0.5 }; });
      for (const [id, a, b] of [['env:haze', 0.02, 0.2], ['env:light', 0, 0.4], ['env:blur', 0.2, 0.8], ['shadow:softness', 3, 9], ['post:bloomRadius', 0.2, 0.8], ['post:ca', 0, 0.4], ['post:grain', 0, 0.2], [`light:${lightId}:angle`, 20, 40], [`light:${lightId}:volDensity`, 0.3, 1.2], [`light:${lightId}:volDustSpeed`, 0.2, 1.4]]) {
        ctx.setTime(0);
        ctx.edit((s) => tm.toggleKey(s, id, ctx.snap(0), ctx.eps()));
        ctx.edit((s) => tm.writeValue(s, id, 0, a, ctx.eps()));
        ctx.setTime(3);
        ctx.edit((s) => tm.writeValue(s, id, 3, b, ctx.eps()));
      }
      ctx.setTime(1.5);
    });
    await ui(async () => { const { ui: u } = await import('/src/ui/session.js'); const id = window.app.ctx.seq.lights.find((l) => l.type === 'spot').id; u.set('light', id); });
    await page.evaluate(() => window.app.setMode('sequence'));
    const tabShot = async (tab, name) => {
      await page.click(`#tab-${tab}`);
      await sleep(250);
      const el = await page.$('#inspector');
      await el.screenshot({ path: path.join(outDir, name) });
    };
    // Lights tab: diamonds next to cone angle, penumbra, beam density... and the haze section
    await page.click('#tab-lights');
    await sleep(250);
    const counts = await ui(() => ({ keybtn: document.querySelectorAll('#inspector .keybtn').length, labels: [...document.querySelectorAll('#inspector .row')].filter((r) => r.querySelector('.keybtn')).map((r) => r.querySelector('.lbl').textContent) }));
    for (const label of ['Intensity', 'Cone angle', 'Penumbra', 'Density', 'Falloff', 'Forward scatter', 'Dust', 'Dust size', 'Dust speed']) assert.ok(counts.labels.includes(label), `Lights tab has a key toggle for ${label}: ${counts.labels.join()}`);
    await page.evaluate(() => { for (const s of document.querySelectorAll('#inspector .sect')) if (s.querySelector('.sect-head span')?.textContent === 'Haze') s.dataset.open = '1'; });
    await sleep(100);
    assert.ok(await ui(() => [...document.querySelectorAll('#inspector .row')].some((r) => r.querySelector('.lbl')?.textContent === 'Global haze' && r.querySelector('.keybtn'))), 'Global haze has a key toggle');
    await page.screenshot({ path: path.join(outDir, 'ui_lights_keys.png') });
    await showSection('Light: ');
    await sleep(150);
    await (await page.$('#inspector')).screenshot({ path: path.join(outDir, 'ui_lights_panel.png') });
    await showSection('Volumetric');
    await sleep(150);
    await (await page.$('#inspector')).screenshot({ path: path.join(outDir, 'ui_lights_volumetric.png') });
    await page.click('#tab-environment');
    await sleep(250);
    const envLabels = await ui(() => [...document.querySelectorAll('#inspector .row')].filter((r) => r.querySelector('.keybtn')).map((r) => r.querySelector('.lbl').textContent));
    for (const label of ['Intensity', 'Rotation', 'Light', 'Softness']) assert.ok(envLabels.includes(label), `Environment tab has a key toggle for ${label}: ${envLabels.join()}`);
    await tabShot('environment', 'ui_environment_keys.png');
    await page.click('#tab-post');
    await sleep(250);
    const postLabels = await ui(() => [...document.querySelectorAll('#inspector .row')].filter((r) => r.querySelector('.keybtn')).map((r) => r.querySelector('.lbl').textContent));
    for (const label of ['Exposure', 'Strength', 'Radius', 'Threshold', 'Knee', 'Chromatic aberration', 'Grain']) assert.ok(postLabels.includes(label), `Post tab has a key toggle for ${label}: ${postLabels.join()}`);
    await tabShot('post', 'ui_post_keys.png');
    await page.screenshot({ path: path.join(outDir, 'ui_timeline_rows.png') });
    const rows = await ui(() => [...document.querySelectorAll('#timeline .tl-label')].map((e) => e.textContent));
    assert.ok(rows.length >= 11, `timeline rows: ${rows.join(' | ')}`);
    // a key toggle click really keys
    await page.click('#tab-post');
    await sleep(150);
    const before = await ui(() => window.app.store.state.post.grainTrack.length);
    await page.evaluate(() => { window.app.ctx.setTime(2); });
    await sleep(100);
    await page.evaluate(() => { const r = [...document.querySelectorAll('#inspector .row')].find((x) => x.querySelector('.lbl')?.textContent === 'Grain'); r.querySelector('.keybtn').click(); });
    await sleep(100);
    assert.equal(await ui(() => window.app.store.state.post.grainTrack.length), before + 1, 'clicking the diamond adds a key at the playhead');
    await page.evaluate(() => { const r = [...document.querySelectorAll('#inspector .row')].find((x) => x.querySelector('.lbl')?.textContent === 'Grain'); r.querySelector('.keybtn').click(); });
    await sleep(100);
    assert.equal(await ui(() => window.app.store.state.post.grainTrack.length), before, 'clicking again removes it');
  });

  await step('UI: the light sweep intensity is keyed and has a diamond; Emission section in the Materials tab', async () => {
    await page.evaluate((s) => window.app.setSequence(s), keyScene({ lights: [] }));
    await page.click('#tab-lights');
    await page.evaluate(() => { for (const s of document.querySelectorAll('#inspector .sect')) if (s.querySelector('.sect-head span')?.textContent === 'Light sweep') s.dataset.open = '1'; });
    await page.waitForSelector('#light-sweep', { visible: true });
    await page.click('#light-sweep');
    await sleep(200);
    const sweep = await ui(async () => { const tm = await import('/src/ui/tracks-model.js'); const s = window.app.store.state; return { rows: tm.trackRows(s, (i) => i).map((r) => r.id), ids: s.lights.map((l) => l.id) }; });
    assert.ok(sweep.rows.includes('light:sweep:intensity'), sweep.rows.join());
    assert.ok(await ui(() => [...document.querySelectorAll('#inspector .row')].some((r) => r.querySelector('.lbl')?.textContent === 'Intensity' && r.querySelector('.keybtn'))), 'sweep light shows an Intensity diamond');
    await page.click('#tab-materials');
    await page.evaluate(async () => { const { ui: u } = await import('/src/ui/session.js'); u.parts = new Set(['part-0']); u.touch('parts'); });
    await sleep(300);
    const sections = await ui(() => [...document.querySelectorAll('#inspector .sect-head span:not(.grow)')].map((e) => e.textContent));
    assert.ok(sections.includes('Emission'), sections.join());
    await page.evaluate(() => { for (const s of document.querySelectorAll('#inspector .sect')) if (s.querySelector('.sect-head span')?.textContent === 'Emission') s.dataset.open = '1'; });
    const labels = await ui(() => [...[...document.querySelectorAll('#inspector .sect')].find((s) => s.querySelector('.sect-head span')?.textContent === 'Emission').querySelectorAll('.lbl')].map((e) => e.textContent));
    for (const l of ['Colour', 'Intensity', 'Glow amount', 'Glow radius', 'Flicker', 'Pulse', 'Emit light', 'Lights the scene']) assert.ok(labels.includes(l), `Emission section has "${l}": ${labels.join()}`);
    await page.evaluate(() => document.querySelector('#toggle-emission-scene').click());
    await sleep(150);
    assert.equal(await ui(() => window.app.store.state.emission.enabled), true);
    await showSection('Emission');
    await sleep(150);
    await (await page.$('#inspector')).screenshot({ path: path.join(outDir, 'ui_materials_emission.png') });
    // the old "metals only" hints are gone
    await page.click('#tab-lights');
    await ui(() => { window.app.ctx.edit((s) => { s.lights.push({ id: 'sky-ui', type: 'sky', color: '#bcd2ff', groundColor: '#3a3128', intensity: 1, position: [0, 1, 0], target: [0, 0, 0], tracks: {}, castShadow: false, angle: 35, penumbra: 0.6, size: [6, 3] }); }); });
    await ui(async () => { const { ui: u } = await import('/src/ui/session.js'); u.set('light', 'sky-ui'); });
    await sleep(250);
    const hint = await ui(() => document.querySelector('#inspector').textContent);
    assert.ok(!/non-metal|only show reflections/i.test(hint), 'no "non-metal only" hint on the Lights tab');
    await page.click('#tab-environment');
    await sleep(200);
    assert.ok(!/only show reflections/i.test(await ui(() => document.querySelector('#inspector').innerHTML)), 'no "metals only" hint on the Environment tab');
  });

  // ------------------------------------------------------- review round: engine / render / server
  const SVG = fs.readFileSync(path.join(root, 'fixtures', 'nova.svg'), 'utf8');
  const partIds = await page.evaluate(() => window.engine.parts.map((p) => p.id));
  const hashOf = (u8) => { let h = 2166136261; for (let i = 0; i < u8.length; i += 3) { h ^= u8[i]; h = Math.imul(h, 16777619); } return h >>> 0; };

  await step('review 1: every Engine owns its fill light; frames of one engine never depend on another engine', async () => {
    const r = await page.evaluate(async (svg) => {
      const { Engine } = await import('/src/engine.js');
      const mk = () => { const e = new Engine(document.createElement('canvas'), { pixelRatio: 1 }); e.loadSvgText(svg); return e; };
      const hash = (e, mode, o = {}) => {
        const d = e.renderFrameRGBA(2.5, { width: 320, height: 180, samples: 1, ...o }).data;
        let h = 2166136261; for (let i = 0; i < d.length; i += 3) { h ^= d[i]; h = Math.imul(h, 16777619); } return h >>> 0;
      };
      const base = window.app.store.state;
      const plain = JSON.parse(JSON.stringify(base));
      plain.lights = plain.lights.filter((l) => l.type !== 'sky' && l.type !== 'ambient');
      plain.environment.lightIntensity = 0;
      const lit = JSON.parse(JSON.stringify(plain));
      lit.lights.push({ id: 'sky-x', type: 'sky', color: '#bcd2ff', groundColor: '#3a3128', intensity: 3, position: [0, 1, 0], target: [0, 0, 0] }, { id: 'amb-x', type: 'ambient', color: '#ffffff', intensity: 2, position: [0, 0, 0], target: [0, 0, 0] });
      const A = mk(), B = mk();
      A.setMode('sequence'); B.setMode('sequence');
      A.setSequence(plain); B.setSequence(lit);
      const a1 = hash(A), b1 = hash(B);
      const a2 = hash(A), b2 = hash(B);
      const alone = { a: a1, b: b1 };
      // clay look of A while B (sky + ambient) keeps rendering
      A.setMode('inspect'); A.setInspect({ look: 'clay' });
      const clay1 = hash(A);
      hash(B);
      const clay2 = hash(A);
      const fills = [A.fill.sky.value.length(), A.fill.amb.value.length(), B.fill.sky.value.length() > 0, B.fill.amb.value.length() > 0];
      A.dispose(); B.dispose();
      return { alone, a2, b2, clay1, clay2, fills };
    }, SVG);
    assert.equal(r.a2, r.alone.a, 'engine A frame is identical after engine B rendered in between');
    assert.equal(r.b2, r.alone.b, 'engine B frame is identical after engine A rendered in between');
    assert.notEqual(r.alone.a, r.alone.b, 'B really has fill light and A does not');
    assert.equal(r.clay1, r.clay2, 'the clay look is unaffected by another engine\'s sky / ambient light');
    assert.deepEqual(r.fills, [0, 0, true, true], 'each engine keeps its own fill radiance');
  });

  await step('review 2: keyed dust speed integral is exact per segment and monotonic at sub-sample spacing', () => {
    const SETS = {
      step: [{ t: 0, v: 0, interp: 'step' }, { t: 1.01, v: 3, interp: 'step' }],
      linear: [{ t: 0, v: 0, interp: 'linear' }, { t: 4, v: 3, interp: 'linear' }],
      smooth: [{ t: 0, v: 0, interp: 'smooth' }, { t: 2.3, v: 3, interp: 'smooth' }, { t: 5, v: 0.4, interp: 'smooth' }],
      bezier: [{ t: 0, v: 0.2, interp: 'bezier' }, { t: 1.7, v: 3, interp: 'bezier' }, { t: 3.2, v: 0.1, interp: 'bezier' }, { t: 6, v: 2, interp: 'bezier' }],
      eased: [{ t: 0.4, v: 0, interp: 'linear', ease: [0.4, 0, 0.2, 1] }, { t: 3, v: 3, interp: 'linear' }],
    };
    for (const [name, keys] of Object.entries(SETS)) {
      let prev = 0, worst = 0;
      for (let i = 0; i <= 10 * 384; i++) {
        const v = integrateTrack(keys, i / 384, 0.5);
        worst = Math.min(worst, v - prev);
        prev = v;
      }
      assert.ok(worst >= -1e-9, `${name}: integral never runs backwards (worst step ${worst})`);
    }
    const analytic = (t) => 3 * Math.max(0, t - 1.01);
    for (const t of [0.5, 1.01, 1.02, 2, 7.3]) assert.ok(Math.abs(integrateTrack(SETS.step, t, 0) - analytic(t)) < 1e-9, `step integral at ${t}`);
    const lin = (t) => (t <= 4 ? (3 / 8) * t * t : 6 + 3 * (t - 4));
    for (const t of [0.1, 1, 2.5, 4, 5.5]) assert.ok(Math.abs(integrateTrack(SETS.linear, t, 0) - lin(t)) < 1e-9, `linear integral at ${t}`);
    // the eased / smooth / bezier segments agree with a brute-force midpoint sum
    const brute = (keys, t) => { let sum = 0; const n = 200000; for (let i = 0; i < n; i++) sum += sampleTrack(keys, (i + 0.5) * (t / n), 0); return (sum * t) / n; };
    for (const name of ['smooth', 'bezier', 'eased']) {
      const ref = brute(SETS[name], 6), got = integrateTrack(SETS[name], 6, 0);
      assert.ok(Math.abs(got - ref) < 2e-3, `${name}: integral ${got} vs brute force ${ref}`);
    }
  });

  await step('review 5: untrusted camera.follow / targetTrack / emission / track keys / emission overrides are sanitised on load', () => {
    const seq = normalizeSequence({
      camera: { follow: { id: '__proto__', offset: ['a', 1, null] }, targetTrack: [{ t: 0, v: ['x', 1, 2] }, { t: 1, v: [1, 2, 3] }, { t: 'z', v: [1, 2, 3] }, { t: 2, v: [1, 2] }] },
      emission: { enabled: 'yes', quality: 'ultra', strength: -3 },
      environment: { haze: 'x', hazeTrack: [{ t: 0, v: 'a' }, { t: 1, v: 0.5 }], lightIntensity: Infinity },
      lights: [{ id: 'l', type: 'spot', tracks: { intensity: [{ t: 1, v: 2 }, { t: 0, v: 'bad' }, { t: 0.5, v: 1 }], position: [{ t: 0, v: [1, 2] }, { t: 1, v: [1, 2, 3] }], bogus: [{ t: 0, v: 1 }] } }],
      materials: { default: { face: { base: 'x', overrides: { glow: 'a', glowRadius: 9, flicker: 5, flickerRate: -1, pulse: NaN, pulseRate: '2', emitLight: 3 } } } },
    });
    assert.equal(seq.camera.follow, null, '__proto__ is not a followable id');
    assert.deepEqual(seq.camera.targetTrack.map((k) => k.t), [1], 'only keys with exactly three finite numbers survive');
    assert.deepEqual(seq.emission, { enabled: false, quality: 'medium', strength: 0 }, 'emission: boolean, allowed quality, strength >= 0');
    assert.equal(seq.environment.haze, 0);
    assert.equal(seq.environment.lightIntensity, 0);
    assert.deepEqual(seq.environment.hazeTrack, [{ t: 1, v: 0.5 }]);
    assert.deepEqual(seq.lights[0].tracks.intensity, [{ t: 0.5, v: 1 }, { t: 1, v: 2 }], 'track keys are sorted and numeric');
    assert.deepEqual(seq.lights[0].tracks.position, [{ t: 1, v: [1, 2, 3] }]);
    assert.equal(seq.lights[0].tracks.bogus, undefined, 'unknown track names are dropped');
    const ov = seq.materials.default.face.overrides;
    assert.deepEqual(ov, { glowRadius: 1, flicker: 1, flickerRate: 0.01 }, `emission overrides clamped or dropped: ${JSON.stringify(ov)}`);
    const ok = normalizeSequence({ camera: { follow: { id: 'logo-1', offset: [1, 2, 3] } } });
    assert.deepEqual(ok.camera.follow, { id: 'logo-1', offset: [1, 2, 3] });
    // a follow target that does not exist leaves the camera path alone and never yields NaN
    const pose = evaluateShotCamera(ok, 0.5, () => null);
    assert.ok(pose.target.every(Number.isFinite), 'missing followed object: camera path target');
    const nan = evaluateShotCamera(ok, 0.5, () => [NaN, 0, 0]);
    assert.ok(nan.target.every(Number.isFinite), 'a non-finite object position is ignored');
  });

  await step('review 6: user preset re-framing scales around the effective target; looks without objects do not keep a follow', () => {
    const seq = normalizeSequence({
      meta: { duration: 4 },
      camera: { keyframes: [{ t: 0, position: [10, 0, 20], target: [0, 0, 0] }, { t: 4, position: [10, 0, 20], target: [0, 0, 0] }], targetTrack: [{ t: 0, v: [10, 0, 0] }, { t: 4, v: [10, 0, 0] }] },
    });
    const rec = { id: 'user-test01', name: 'T', description: '', tags: [], includeObjects: false, frame: { aspect: 1 }, look: extractLook(seq) };
    const built = userPresetToPreset(rec).build({ aspect: 2, parts: [] });
    const k = built.camera.keyframes[0];
    assert.ok(Math.abs(k.position[2] - 10) < 1e-3 && Math.abs(k.position[0] - 10) < 1e-3, `dolly toward the track target, no sideways slide: ${k.position}`);
    // follow: a primitive that moves; a look without objects bakes it into a target track and clears follow
    const withFollow = normalizeSequence({
      meta: { duration: 4 },
      camera: { keyframes: [{ t: 0, position: [0, 0, 20], target: [0, 0, 0] }], follow: { id: 'ball', offset: [0, 1, 0] } },
      scene: { primitives: [{ id: 'ball', kind: 'sphere', params: { radius: 1 }, transform: { position: [0, 0, 0], rotation: [0, 0, 0], scale: [1, 1, 1] }, tracks: { position: [{ t: 0, v: [0, 0, 0] }, { t: 4, v: [8, 0, 0] }] } }] },
    });
    const look = extractLook(withFollow);
    assert.equal(look.camera.follow, null, 'follow cleared without objects');
    const want = evaluateShotCamera(withFollow, 2, (id, t) => (id === 'ball' ? [2 * t, 0, 0] : null)).target;
    const got = evaluateShotCamera(normalizeSequence(look), 2, () => null).target;
    assert.ok(got.every((v, i) => Math.abs(v - want[i]) < 1e-3), `baked target ${got} vs followed ${want}`);
    assert.equal(extractLook(withFollow, { includeObjects: true }).camera.follow.id, 'ball', 'objects included: follow kept');
    const rec2 = { id: 'user-test02', name: 'T', description: '', tags: [], includeObjects: true, frame: { aspect: 1 }, look: extractLook(withFollow, { includeObjects: true }) };
    const b2 = userPresetToPreset(rec2).build({ aspect: 2, parts: [] });
    const eff = evaluateShotCamera(b2, 0, (id) => (id === 'ball' ? [0, 0, 0] : null));
    assert.ok(Math.abs(eff.position[2] - 10) < 1e-3, `follow: the camera dollies around the followed target (${eff.position})`);
  });

  await step('orchestrator A: keepGeometryLook bakes a group\'s geometry override into its children when they leave it', () => {
    const seq = normalizeSequence({
      logo: { depth: 1, overrides: { byGroup: { grp: { depth: 4, bevelSize: 0.3, bevel: { preset: 'round' } } }, byPart: { 'part-0': { bevelSize: 0.05 } } } },
      scene: { groups: [{ id: 'grp', name: 'G', pivot: [0, 0, 0] }], parts: { 'part-0': { parent: 'grp' }, 'part-1': { parent: 'grp' } } },
    });
    assert.equal(resolveLogoParams(seq, 'part-1').depth, 4);
    const baked = keepGeometryLook(seq, ['part-0', 'part-1'], () => { for (const id of ['part-0', 'part-1']) seq.scene.parts[id].parent = null; delete seq.scene.groups[0]; seq.scene.groups.length = 0; delete seq.logo.overrides.byGroup.grp; });
    assert.deepEqual(baked.sort(), ['part-0', 'part-1']);
    assert.equal(resolveLogoParams(seq, 'part-1').depth, 4, 'child keeps the group depth');
    assert.equal(resolveLogoParams(seq, 'part-1').bevel.preset, 'round', 'and the group bevel preset');
    assert.equal(resolveLogoParams(seq, 'part-0').bevelSize, 0.05, 'a child\'s own field still wins');
    assert.equal(resolveLogoParams(seq, 'part-0').depth, 4);
  });

  await step('review 8 / B / 9 / 10 / 12: glow groups, static glow decision, opacity-aware occlusion, shards, aim camera, lights on the glow layer', async () => {
    const ids = partIds;
    const tube = (r, extra = {}) => Object.fromEntries(['face', 'bevel', 'side'].map((sl) => [sl, { base: 'emissive-neon', overrides: { emissive: '#ff2a8a', emissiveIntensity: 4, glow: 1, glowRadius: r, ...extra } }]));
    const scene = (byPart, extra = {}) => neonScene({ materials: { default: neonScene().materials.default, byPart }, ...extra });
    // groups: two clearly different radii = 2 groups, close radii = 1, cap 3
    await page.evaluate((s) => window.app.setSequence(s), scene({ [ids[0]]: tube(0.1), [ids[1]]: tube(0.9) }));
    const g2 = await page.evaluate(() => window.engine.emission.glowGroups.map((g) => +g.radius.toFixed(3)));
    assert.deepEqual(g2, [0.1, 0.9], 'two clearly different radii render as two glow groups');
    await page.evaluate((s) => window.app.setSequence(s), scene({ [ids[0]]: tube(0.5), [ids[1]]: tube(0.62) }));
    assert.equal(await page.evaluate(() => window.engine.emission.glowGroups.length), 1, 'similar radii share one group');
    await page.evaluate((s) => window.app.setSequence(s), scene({ [ids[0]]: tube(0.0), [ids[1]]: tube(0.3), [ids[2]]: tube(0.6), [ids[3]]: tube(1.0) }));
    assert.equal(await page.evaluate(() => window.engine.emission.glowGroups.length), 3, 'at most three groups');
    const mixed = await frame(2.5, { samples: 4 });
    assert.ok(same(mixed, await frame(2.5, { samples: 4 })), 'multi-group glow is deterministic');
    await page.evaluate((s) => window.app.setSequence(s), scene({ [ids[0]]: tube(0.05), [ids[1]]: tube(0.95) }));
    const two = await frame(2.5, { samples: 4 });
    await save('glow_two_groups_tight_and_wide', two);
    await page.evaluate((s) => window.app.setSequence(s), scene({ [ids[0]]: tube(0.5), [ids[1]]: tube(0.5) }));
    const one = await frame(2.5, { samples: 4 });
    assert.ok(!same(one, two), 'separate groups change the look');

    // 9: the glow decision is static; an emitter faded to 0 right now still gets its glow pass
    await page.evaluate((s) => window.app.setSequence(s), scene({ [ids[0]]: tube(0.5) }));
    const static0 = await page.evaluate(() => {
      const e = window.engine;
      for (const n of e.nodes) for (const m of n.mats) m.emissiveIntensity = 0;
      return e.emission.wantsGlow();
    });
    assert.equal(static0, true, 'wantsGlow reads the static base emission, not this frame\'s animated value');

    // 10: a half-transparent veil in front of a neon part lets (most of) the glow through; an opaque one blocks it
    const veilGlow = async (opacity) => {
      const veil = opacity === null ? {} : { veil: Object.fromEntries(['face', 'bevel', 'side', 'cut'].map((sl) => [sl, { base: 'soft-clay', overrides: { color: '#202028', opacity } }])) };
      const primitives = opacity === null ? [] : [{ id: 'veil', kind: 'cube', params: { width: 40, height: 20, depth: 0.2 }, transform: { position: [0, 0, 12], rotation: [0, 0, 0], scale: [1, 1, 1] } }];
      await page.evaluate((s) => window.app.setSequence(s), scene({ [ids[0]]: tube(0.5), ...veil }, { scene: { primitives } }));
      return page.evaluate(() => {
        const e = window.engine;
        e.renderFrameRGBA(2.5, { width: 320, height: 180, samples: 1 });
        const pipe = [...e.exportPipelines.values()][0];
        const rt = pipe.glowSource(0);
        const half = new Uint16Array(rt.width * rt.height * 4);
        e.renderer.readRenderTargetPixels(rt, 0, 0, rt.width, rt.height, half);
        const h2f = (h) => { const sg = h & 0x8000 ? -1 : 1, ex = (h >> 10) & 31, f = h & 1023; return ex === 0 ? sg * f * 2 ** -24 : ex === 31 ? 0 : sg * (1 + f / 1024) * 2 ** (ex - 15); };
        let sum = 0;
        for (let i = 0; i < half.length; i += 4) sum += h2f(half[i]) + h2f(half[i + 1]) + h2f(half[i + 2]);
        return sum;
      });
    };
    const freeSum = await veilGlow(null), opaqueSum = await veilGlow(1), veilSum = await veilGlow(0.2);
    assert.ok(freeSum > 1, `the neon part writes glow (${freeSum})`);
    assert.ok(opaqueSum < freeSum * 0.01, `an opaque occluder blocks the glow source (${opaqueSum} of ${freeSum})`);
    assert.ok(veilSum > freeSum * 0.6 && veilSum < freeSum * 0.95, `a 20% opaque veil lets most of the glow through (${veilSum} of ${freeSum})`);

    // 12: shards keep lighting (a fractured part is not "hidden"); the area light faces the camera that is rendering
    await page.evaluate((s) => window.app.setSequence(s), scene({ [ids[0]]: tube(0.5) }, { ...ON, animation: { style: 'shatter-assemble', params: { count: 12, radius: 9, tumble: 6, delaySpread: 0.4 }, start: 0, duration: 3, stagger: 0, order: 'ltr' } }));
    const shard = await page.evaluate(() => {
      window.app.setMode('sequence');
      window.engine.renderFrameRGBA(0.4, { width: 160, height: 90, samples: 1 });
      const n = window.engine.nodes.find((x) => x.shards?.group.visible);
      return { shardsShown: !!n, lit: window.engine.emission.proxies.some((p) => p.rect.intensity > 0 || p.point.intensity > 0) };
    });
    assert.ok(shard.shardsShown, 'a part is shattered at this time');
    assert.ok(shard.lit, 'a fractured emitter still casts light');
    await page.evaluate((s) => window.app.setSequence(s), scene({ [ids[0]]: tube(0.5) }, ON));
    const aim = await page.evaluate(() => {
      const e = window.engine;
      const dirTo = (cam) => {
        const p = e.emission.proxies[0].rect, m = p.matrixWorld.elements;
        const v = [cam.x - m[12], cam.y - m[13], cam.z - m[14]], l = Math.hypot(...v);
        return -(m[8] * v[0] + m[9] * v[1] + m[10] * v[2]) / l;
      };
      e.renderFrameRGBA(2.5, { width: 160, height: 90, samples: 1 });
      const seqAim = dirTo(e.seqCamera.position);
      e.freeCamera.position.set(-14, 6, 9);
      e.freeCamera.lookAt(0, 0, 0);
      e.freeCamera.updateMatrixWorld(true);
      e.setMode('inspect'); e.setInspect({ look: 'full' });
      e.renderAt(2.5);
      const inspectAim = dirTo(e.freeCamera.position);
      const inspectVsSeq = dirTo(e.seqCamera.position);
      e.setInspect({ look: 'clay' }); e.setMode('sequence');
      e.view = 'free';
      e.renderAt(2.5);
      const freeAim = dirTo(e.freeCamera.position);
      e.view = 'shot';
      const lights = [...e.lights.entries.map((x) => x.light), ...e.emission.proxies.flatMap((p) => [p.rect, p.point])];
      const cam = e.seqCamera.clone();
      cam.layers.set(2);
      return { seqAim, inspectAim, inspectVsSeq, freeAim, glowLayerLights: lights.every((l) => l.layers.test(cam.layers)), count: lights.length };
    });
    assert.ok(aim.seqAim > 0.9999, `sequence camera: area light faces it (${aim.seqAim})`);
    assert.ok(aim.inspectAim > 0.9999 && aim.inspectVsSeq < 0.999, `inspect (full look) camera: area light faces the free camera (${aim.inspectAim}, shot ${aim.inspectVsSeq})`);
    assert.ok(aim.freeAim > 0.9999, `free view of the sequence: area light faces the free camera (${aim.freeAim})`);
    assert.ok(aim.count > 0 && aim.glowLayerLights, 'every light is visible to the glow pass, so the light state is identical in every pass');
  });

  await step('review 14: part bounds refresh after a depth override (no stale cache; the dead "parts" event is gone)', async () => {
    await page.evaluate(() => window.app.setSequence({}));
    const [before, after] = await page.evaluate(async (id) => {
      const e = window.engine;
      const z = () => { const b = e.partBox(id); return b.max[2] - b.min[2]; };
      const a = z();
      window.app.ctx.edit((s) => { s.logo.overrides.byPart[id] = { depth: 5 }; });
      await window.app.flush();
      return [a, z()];
    }, partIds[0]);
    assert.ok(after > before + 1, `depth override changes the part box (${before} -> ${after})`);
    await page.evaluate((id) => window.app.ctx.edit((s) => { delete s.logo.overrides.byPart[id]; }), partIds[0]);
  });

  await step('review 15: the environment light probe stays in the scene while a keyed value crosses 0; frames match the no-probe frame at 0', async () => {
    const keyed = { name: 'p', meta: { fps: 24, duration: 4, width: W, height: H, seed: 1 }, materials: { default: { face: { base: 'polished-gold' }, bevel: { base: 'polished-gold' }, side: { base: 'polished-gold' } } }, environment: { kind: 'procedural', preset: 'studio-softbox', intensity: 0.8, lightIntensityTrack: [{ t: 0, v: 0 }, { t: 4, v: 1.5, interp: 'linear' }] } };
    await page.evaluate((s) => window.app.setSequence(s), keyed);
    const vis = await page.evaluate(() => [0, 1, 2, 4].map((t) => { window.app.renderAt(t); return window.engine.envLight.probe.visible; }));
    assert.deepEqual(vis, [true, true, true, true], 'probe present at value 0 and above');
    const atZero = await frame(0, { width: 320, height: 180, samples: 1 });
    await page.evaluate((s) => window.app.setSequence(s), { ...keyed, environment: { ...keyed.environment, lightIntensityTrack: [] } });
    assert.equal(await page.evaluate(() => { window.app.renderAt(0); return window.engine.envLight.probe.visible; }), false, 'no environment light anywhere = no probe (no extra shader cost)');
    const none = await frame(0, { width: 320, height: 180, samples: 1 });
    assert.ok(same(atZero, none), 'a keyed value of 0 renders exactly like no environment light');
  });

  await step('review 4: a keyed backdrop blur allocates nothing, is deterministic and smooth (picture strip)', async () => {
    const out = await page.evaluate(async () => {
      const c = document.createElement('canvas'); c.width = 1024; c.height = 512;
      const g = c.getContext('2d');
      g.fillStyle = '#10131a'; g.fillRect(0, 0, 1024, 512);
      g.fillStyle = '#ffd37a';
      for (let i = 0; i < 9; i++) g.fillRect(40 + i * 110, 0, 2 + (i % 3), 512);
      g.fillRect(0, 250, 1024, 3);
      g.fillStyle = '#6fb0ff'; g.beginPath(); g.arc(512, 256, 60, 0, 7); g.fill();
      const url = c.toDataURL('image/png');
      const seq = { name: 'bk', meta: { fps: 24, duration: 4, width: 960, height: 540, seed: 1 }, camera: { keyframes: [{ t: 0, position: [0, 0, 24], target: [0, 0, 0], fov: 32 }] }, environment: { kind: 'procedural', preset: 'neutral-gray', intensity: 0.5, background: { enabled: true, source: 'image', imageUrl: url, imageName: 'x', blur: 0.5, brightness: 1, rotation: 0, span: 120, blurTrack: [{ t: 0, v: 0.02, interp: 'linear' }, { t: 4, v: 1, interp: 'linear' }] } }, animation: { style: 'none' }, shadows: { enabled: false } };
      await window.app.setSequence(seq);
      await window.engine.ready();
      const e = window.engine;
      const hashAt = (t) => { const d = e.renderFrameRGBA(t, { width: 480, height: 270, samples: 1 }).data; let h = 2166136261; for (let i = 0; i < d.length; i += 5) { h ^= d[i]; h = Math.imul(h, 16777619); } return h >>> 0; };
      hashAt(0);
      const mem0 = { ...e.renderer.info.memory };
      const first = [];
      const times = Array.from({ length: 41 }, (_, i) => i * 0.1);
      for (const t of times) first.push(hashAt(t));
      const mem1 = { ...e.renderer.info.memory };
      const again = times.map(hashAt);
      return { mem0, mem1, same: first.every((h, i) => h === again[i]), distinct: new Set(first).size };
    });
    assert.equal(out.mem1.textures, out.mem0.textures, `no render target is (re)allocated while the blur is keyed (${out.mem0.textures} -> ${out.mem1.textures} textures)`);
    assert.ok(out.same, 'every frame of the sweep is reproducible');
    assert.ok(out.distinct > 30, `the blur keeps changing smoothly (${out.distinct} distinct frames of 41)`);
    const strip = [];
    for (const t of [0, 0.8, 1.6, 2.4, 3.2, 4]) strip.push(await frame(t, { width: 480, height: 270, samples: 1 }));
    await sharp({ create: { width: 480 * 3, height: 270 * 2, channels: 4, background: '#000' } }).composite(await Promise.all(strip.map(async (img, i) => ({ input: await sharp(img.buf).png().toBuffer(), left: (i % 3) * 480, top: Math.floor(i / 3) * 270 })))).png().toFile(path.join(outDir, 'review_keyed_backdrop_blur_strip.png'));
    // smoothness: consecutive frames 1/24 s apart never jump (no popping between pyramid levels)
    let worst = 0;
    let prev = await frame(0, { width: 240, height: 135, samples: 1 });
    for (let i = 1; i <= 96; i++) {
      const cur = await frame(i / 24, { width: 240, height: 135, samples: 1 });
      let d = 0; for (let k = 0; k < cur.data.length; k += 4) d += Math.abs(cur.data[k] - prev.data[k]);
      worst = Math.max(worst, d / (cur.data.length / 4));
      prev = cur;
    }
    assert.ok(worst < 3, `largest mean frame-to-frame change of the sweep ${worst.toFixed(2)}/255`);
  });

  await step('review 7: presets that use fill / environment light render as recorded (re-recorded after the specular fill term)', async () => {
    // mean luminance (0..255) of the covered pixels at 2.5 s, 480x270, 4 samples; re-recorded with the deliberate specular fill term
    const RECORDED = { 'night-terror': 55.0, 'toy-box': 203.3, 'soft-clay-pop': 212.8, 'venetian-noir': 218.7 };
    for (const [id, expected] of Object.entries(RECORDED)) {
      await page.evaluate((p) => window.app.applyPreset(p), id);
      const got = meanLogo(await frame(2.5, { width: 480, height: 270, samples: 4 }));
      assert.ok(Math.abs(got - expected) < 0.75, `${id}: mean luminance ${got.toFixed(2)} vs recorded ${expected}`);
      assert.ok(got > 20 && got < 235, `${id}: neither flattened nor blown out (${got.toFixed(1)})`);
    }
    // presets without any sky / ambient / environment light are unchanged against the frames recorded before round 2
    const dir = path.join(outDir, 'baseline');
    if (fs.existsSync(dir)) {
      const changed = [];
      for (const id of ['hero-gold', 'retro-chrome', 'clean-documentary', 'midnight-reveal', 'glass-gallery', 'molten-forge', 'spotlight-haze']) {
        const file = path.join(dir, `${id}.png`);
        if (!fs.existsSync(file)) continue;
        await page.evaluate((p) => window.app.applyPreset(p), id);
        const now = await frame(2.5, { width: 480, height: 270, samples: 4 });
        const then = await sharp(fs.readFileSync(file)).ensureAlpha().raw().toBuffer();
        if (Buffer.compare(Buffer.from(now.data), then) !== 0) changed.push(id);
      }
      assert.deepEqual(changed, [], 'presets without fill light render exactly as recorded');
    }
  });

  await step('review 13: user preset store: generic errors, summary + on-demand body, project-root resolution, symlink-safe writes', async () => {
    const api = (p, o) => fetch(`${base}/api/user-presets${p}`, o).then(async (r) => ({ status: r.status, body: await r.json() }));
    const H = { 'content-type': 'application/json', 'x-logo-vanity': '1' };
    const put = (id, body) => api(`/${id}`, { method: 'PUT', headers: H, body: JSON.stringify(body) });
    const dir = path.join(root, presetsRel);
    const rec = (id, name) => ({ id, name, description: '', tags: ['t'], includeObjects: false, thumb: 'data:image/png;base64,AAAA', created: 1, frame: { aspect: 1.77 }, look: { big: 'x'.repeat(5000) } });
    assert.equal((await put('user-aaaaaa1', rec('user-aaaaaa1', 'One'))).body.ok, true);
    assert.equal((await put('user-aaaaaa2', rec('user-aaaaaa2', 'Two'))).body.ok, true);
    assert.ok(fs.existsSync(path.join(dir, 'user-aaaaaa1.json')), 'the relative LOGO_VANITY_PRESETS_DIR resolves against the project root');
    const full = await api('', {});
    assert.deepEqual(full.body.presets.map((p) => p.name), ['One', 'Two']);
    assert.ok(full.body.presets.every((p) => p.look), 'the existing list shape still carries the bodies');
    const sum = await api('?summary=1', {});
    assert.ok(sum.body.presets.length === 2 && sum.body.presets.every((p) => !p.look && p.name && p.thumb), 'summary list: metadata and thumbnail, no look');
    const one = await api('/user-aaaaaa2', {});
    assert.equal(one.body.preset.look.big.length, 5000, 'one body on demand');
    assert.equal((await api('/user-zzzzzz9', {})).status, 404);
    await put('user-aaaaaa1', { ...rec('user-aaaaaa1', 'One renamed'), look: {} });
    assert.equal((await api('?summary=1', {})).body.presets[0].name, 'One renamed', 'the summary cache follows a rewrite');
    // a link planted at a preset path: the write replaces nothing outside the folder and answers generically
    const outside = path.join(root, 'tests', 'out', 'r2-lighting', 'outside-target.json');
    fs.writeFileSync(outside, 'untouched');
    fs.symlinkSync(outside, path.join(dir, 'user-bbbbbb1.json'));
    const planted = await put('user-bbbbbb1', rec('user-bbbbbb1', 'Planted'));
    assert.equal(fs.readFileSync(outside, 'utf8'), 'untouched', 'a symlinked preset file is never written through');
    assert.ok(planted.status >= 400 && !/[/\\]/.test(planted.body.error), `generic error without paths: ${planted.body.error}`);
    // a filesystem error (the store "folder" is a file) is generic and carries no absolute path
    const app = express();
    app.use(express.json());
    const blocker = path.join(root, 'tests', 'out', 'r2-lighting', 'not-a-folder');
    fs.writeFileSync(blocker, 'x');
    registerUserPresets(app, blocker);
    const tmpServer = await new Promise((resolve) => { const sv = app.listen(0, '127.0.0.1', () => resolve(sv)); });
    const url = `http://127.0.0.1:${tmpServer.address().port}/api/user-presets`;
    const bad = await fetch(`${url}/user-cccccc1`, { method: 'PUT', headers: H, body: JSON.stringify(rec('user-cccccc1', 'X')) });
    const badBody = await bad.json();
    const badList = await (await fetch(url)).json();
    tmpServer.close();
    assert.equal(bad.status, 500);
    assert.ok(!badBody.error.includes(root) && !/ENOTDIR|EEXIST|ENOENT/.test(badBody.error), `no raw filesystem message: ${badBody.error}`);
    assert.ok(badList.ok === false || badList.presets.length === 0, 'a list of an unusable folder is empty or a generic error');
    assert.equal((await api('/user-aaaaaa1', { method: 'DELETE', headers: H })).body.ok, true);
  });

  assert.deepEqual(errors.filter((e) => !/favicon|Failed to load resource/.test(e)), [], 'no console errors');
} finally {
  await browser.close();
  server.close();
}
if (failed) {
  console.log(`${failed} step(s) failed`);
  process.exit(1);
}
console.log('r2-lighting: all steps passed');
process.exit(0);
