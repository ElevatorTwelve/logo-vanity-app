// Real Blender check (headless) of the camera exchange. Needs Blender; set BLENDER_PATH if it is not in /Applications.
// Run: npm run verify:blender   (PORT, default 4403, is the test server)
// A) this app -> Blender: an animated camera is exported, import_camera.py loads it, the camera world matrix, lens and scene settings are compared.
// B) Blender -> this app: an animated Blender camera (parent, own keys, animated lens) is saved by export_camera.py and read by camera-gltf.js and by the app.
//    The app keeps its own "1 unit = X m" and Origin (2.5 and a non-zero origin here) for a camera made in Blender.
// C) app -> Blender -> app: a camera imported with import_camera.py and exported again by export_camera.py brings the scale, origin and sensor height back.
import puppeteer from 'puppeteer-core';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as G from '../public/src/camera-gltf.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT = path.join(ROOT, 'tests', 'out', 'r4-camera', 'blender');
const BLENDER = process.env.BLENDER_PATH || '/Applications/Blender.app/Contents/MacOS/Blender';
if (!fs.existsSync(BLENDER)) {
  console.log('SKIP Blender was not found (set BLENDER_PATH). The Blender camera exchange is NOT verified against Blender.');
  process.exit(2);
}
fs.mkdirSync(OUT, { recursive: true });
let failed = 0;
const check = (name, pass, detail = {}) => { if (!pass) failed++; console.log(pass ? 'PASS' : 'FAIL', name, JSON.stringify(detail).slice(0, 500)); };
const blender = (args) => spawnSync(BLENDER, ['--background', ...args], { encoding: 'utf8' });
const script = (name) => path.join(ROOT, 'scripts', 'blender', name);

// quaternions are [w,x,y,z]
const mul = (a, b) => [a[0] * b[0] - a[1] * b[1] - a[2] * b[2] - a[3] * b[3], a[0] * b[1] + a[1] * b[0] + a[2] * b[3] - a[3] * b[2], a[0] * b[2] - a[1] * b[3] + a[2] * b[0] + a[3] * b[1], a[0] * b[3] + a[1] * b[2] - a[2] * b[1] + a[3] * b[0]];
const conj = (a) => [a[0], -a[1], -a[2], -a[3]];
const C = [Math.SQRT1_2, Math.SQRT1_2, 0, 0]; // world axis change glTF (Y up) -> Blender (Z up): +90 degrees about X
const dotAbs = (a, b) => Math.abs(a.reduce((s, v, i) => s + v * b[i], 0)) / (Math.hypot(...a) * Math.hypot(...b)); // Blender quaternions are float32 and not exactly unit
const toBlender = (p) => [p[0], -p[2], p[1]];
const fromBlender = (p) => [p[0], p[2], -p[1]];
const maxDiff = (a, b) => Math.max(...a.map((v, i) => Math.abs(v - b[i])));

const version = /Blender (\S+)/.exec(blender(['--version']).stdout)?.[1] ?? 'unknown';
console.log(`Blender ${version} at ${BLENDER}`);

const { start } = await import('../server.js');
const PORT = Number(process.env.PORT || 4403);
const server = await start(PORT);
const browser = await puppeteer.launch({
  executablePath: process.env.CHROME_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', headless: 'new',
  args: ['--use-angle=metal', '--enable-gpu', '--ignore-gpu-blocklist', '--no-first-run'],
});
try {
  const page = await browser.newPage();
  await page.goto(`http://127.0.0.1:${PORT}`, { waitUntil: 'load' });
  await page.waitForSelector('#file-input', { visible: false });
  await page.evaluate(() => window.app.ctx.userPresets.ready);
  await page.evaluate((s) => window.app.loadSvgText(s), fs.readFileSync(path.join(ROOT, 'fixtures', 'nova.svg'), 'utf8'));
  await new Promise((r) => setTimeout(r, 500));
  await page.evaluate(() => window.app.applyPreset('stadium-fly-through'));
  await page.evaluate(() => window.app.flush());
  await page.evaluate(() => window.app.ctx.edit((s) => { s.camera.exchange.metresPerUnit = 2.5; s.camera.exchange.originMetres = [1, 0.5, -3]; s.meta.width = 1080; s.meta.height = 1920; }));

  // ---------------------------------------------------------------- A) app -> Blender
  const exported = await page.evaluate(() => {
    const bc = window.app.ctx.blenderCamera, o = bc.exportOptions('glb'), f = bc.encode('glb');
    const x = window.app.ctx.seq.camera.exchange;
    return { bytes: Array.from(f.data), frames: o.frames, fps: o.fps, scale: x.metresPerUnit, origin: x.originMetres };
  });
  const glb = path.join(OUT, 'app-camera.glb');
  fs.writeFileSync(glb, Uint8Array.from(exported.bytes));
  const rep = path.join(OUT, 'blender-import-report.json');
  const run = blender(['--python', script('import_camera.py'), '--', glb, rep]);
  check('blender_imported_the_glb', fs.existsSync(rep) && /camera imported/.test(run.stdout), { tail: run.stdout.split('\n').filter((l) => /imported|Error|error/.test(l)).slice(-3).join(' | ') });
  const b = JSON.parse(fs.readFileSync(rep, 'utf8'));
  const n = exported.frames.length;
  check('scene_settings', b.frame_start === 0 && b.frame_end === n - 1 && Math.abs(b.fps - exported.fps) < 1e-6 && b.resolution[0] === 1080 && b.resolution[1] === 1920 && b.sensor_fit === 'VERTICAL' && Math.abs(b.sensor_height - 20.25) < 1e-6 && b.active,
    { start: b.frame_start, end: b.frame_end, fps: b.fps, res: b.resolution, fit: b.sensor_fit, sensor: b.sensor_height, active: b.active });
  for (const row of b.rows) {
    const f = exported.frames[row.frame];
    const metres = f.position.map((v, i) => v * exported.scale + exported.origin[i]);
    const wantLoc = toBlender(metres);
    const wantQ = mul(C, [f.quaternion[3], f.quaternion[0], f.quaternion[1], f.quaternion[2]]);
    const wantFov = f.fov, gotFov = (row.angle_y * 180) / Math.PI;
    const wantLens = 20.25 / 2 / Math.tan((wantFov * Math.PI) / 360);
    check(`app_to_blender_frame_${row.frame}`, maxDiff(wantLoc, row.location) < 2e-4 && dotAbs(wantQ, row.quat_wxyz) > 1 - 1e-9 && Math.abs(gotFov - wantFov) < 1e-4 && Math.abs(row.lens - wantLens) < 1e-3,
      { frame: row.frame, location_want: wantLoc, location_got: row.location, quat_dot: dotAbs(wantQ, row.quat_wxyz), fov_want: wantFov, fov_got: gotFov, lens_mm: row.lens });
  }

  // animated field of view: glTF cannot carry it, so import_camera.py keys the focal length from extras
  {
    const frames = Array.from({ length: 24 }, (_, i) => ({ position: [i * 0.1, 1, 10], quaternion: [0, 0, 0, 1], fov: 20 + i * (40 / 23) }));
    const file = path.join(OUT, 'zoom-camera.glb'), zrep = path.join(OUT, 'zoom-report.json');
    fs.writeFileSync(file, G.encodeCameraGltf({ name: 'Zoom', fps: 24, frames, width: 1920, height: 1080 }).data);
    blender(['--python', script('import_camera.py'), '--', file, zrep]);
    const z = JSON.parse(fs.readFileSync(zrep, 'utf8'));
    const worst = Math.max(...z.rows.map((r) => Math.abs((r.angle_y * 180) / Math.PI - frames[r.frame].fov)));
    check('animated_fov_keyed_as_lens', z.rows.length === 3 && worst < 1e-4, { frames: z.rows.map((r) => r.frame), lens_mm: z.rows.map((r) => +r.lens.toFixed(3)), worst_fov_error_deg: worst });
  }

  // ---------------------------------------------------------------- B) Blender -> app
  const blend = path.join(OUT, 'shot.blend'), out = path.join(OUT, 'blender-camera.glb'), ref = path.join(OUT, 'blender-reference.json');
  blender(['--python', script('make_camera.py'), '--', blend]);
  check('blender_made_the_test_scene', fs.existsSync(blend));
  blender([blend, '--python', script('read_camera.py'), '--', ref]);
  const r1 = blender([blend, '--python', script('export_camera.py'), '--', out]);
  check('blender_exported_the_glb', fs.existsSync(out) && /camera exported/.test(r1.stdout), { tail: r1.stdout.split('\n').filter((l) => /exported|Error|error/.test(l)).slice(-2).join(' | ') });
  const want = JSON.parse(fs.readFileSync(ref, 'utf8'));
  const doc = G.parseGltf(fs.readFileSync(out));
  const cam = G.readCamera(doc, G.listCameras(doc)[0].node, { fps: want.fps, useFileScale: true });
  check('export_has_animation_and_extras', cam.animated && cam.frames.length === want.rows.length && cam.extras?.fps === want.fps && cam.extras.width === 1080 && cam.extras.height === 1920 && cam.extras.fovDegrees?.length === want.rows.length, { frames: cam.frames.length, extras: cam.extras && { fps: cam.extras.fps, w: cam.extras.width, h: cam.extras.height } });
  let worstLoc = 0, worstQ = 1, worstFov = 0;
  want.rows.forEach((row, i) => {
    const f = cam.frames[i];
    worstLoc = Math.max(worstLoc, maxDiff(fromBlender(row.location), f.position));
    const wantQ = mul(conj(C), row.quat_wxyz);
    worstQ = Math.min(worstQ, dotAbs(wantQ, [f.quaternion[3], f.quaternion[0], f.quaternion[1], f.quaternion[2]]));
    worstFov = Math.max(worstFov, Math.abs(row.vfov_deg - f.fov));
  });
  check('blender_to_parser_all_frames', worstLoc < 2e-4 && worstQ > 1 - 1e-9 && worstFov < 1e-6, { frames: want.rows.length, worst_location_error: worstLoc, worst_quaternion_dot: worstQ, worst_fov_error_deg: worstFov });
  // the same file through the app (fps 25 like the scene, so frames map one to one)
  const inApp = await page.evaluate(async (bytes, fps) => {
    window.app.ctx.edit((s) => { s.meta.fps = fps; });
    const res = window.app.ctx.blenderCamera.importData(Uint8Array.from(bytes).buffer, 'blender.glb');
    await window.app.flush();
    const b = window.app.store.state.camera.baked;
    return { res, count: b?.count, exchange: window.app.store.state.camera.exchange, poses: [0, 6, 12].map((i) => window.app.cameraAt(i / fps)) };
  }, Array.from(fs.readFileSync(out)), want.fps);
  check('app_imported_blender_camera', inApp.count === want.rows.length, { count: inApp.count });
  check('blender_camera_keeps_the_app_scale_and_origin', inApp.exchange.metresPerUnit === 2.5 && inApp.exchange.originMetres.join() === '1,0.5,-3' && inApp.exchange.sensorHeight === 20.25, inApp.exchange);
  const toUnits = (m) => m.map((v, i) => (v - exported.origin[i]) / exported.scale);
  [0, 6, 12].forEach((i, k) => {
    const row = want.rows[i], pose = inApp.poses[k];
    const wantPos = toUnits(fromBlender(row.location));
    check(`blender_to_app_frame_${i}`, maxDiff(wantPos, pose.position) < 2e-4 && Math.abs(row.vfov_deg - pose.fov) < 1e-4, { want: wantPos, got: pose.position, fov_want: row.vfov_deg, fov_got: pose.fov });
  });

  // ---------------------------------------------------------------- C) app -> Blender -> app keeps scale, origin and sensor height
  {
    const carried = await page.evaluate(() => {
      const { ctx } = window.app;
      ctx.edit((s) => { s.camera.exchange.sensorHeight = 24; s.camera.baked = null; });
      const bc = ctx.blenderCamera;
      return { bytes: Array.from(bc.encode('glb').data), frames: bc.exportOptions('glb').frames };
    });
    const inGlb = path.join(OUT, 'carried-in.glb'), outGlb = path.join(OUT, 'carried-out.glb'), wrapper = path.join(OUT, 'carry.py');
    fs.writeFileSync(inGlb, Uint8Array.from(carried.bytes));
    fs.writeFileSync(wrapper, ['import runpy, sys', 'a, b, c, d = sys.argv[sys.argv.index("--") + 1:]',
      'sys.argv = ["blender", "--", a]', 'runpy.run_path(b)', 'sys.argv = ["blender", "--", c]', 'runpy.run_path(d)'].join('\n'));
    const rc = blender(['--python', wrapper, '--', inGlb, script('import_camera.py'), outGlb, script('export_camera.py')]);
    check('blender_round_trip_exported', fs.existsSync(outGlb) && /camera exported/.test(rc.stdout), { tail: rc.stdout.split('\n').filter((l) => /exported|Error|error/.test(l)).slice(-2).join(' | ') });
    const back = await page.evaluate(async (bytes) => {
      const { ctx, store } = window.app;
      ctx.edit((s) => { s.camera.exchange = { metresPerUnit: 1, originMetres: [0, 0, 0], sensorHeight: 20.25 }; });
      ctx.blenderCamera.importData(Uint8Array.from(bytes).buffer, 'round-trip.glb');
      await window.app.flush();
      return { exchange: store.state.camera.exchange, pos: store.state.camera.baked?.position.slice(0, 3) };
    }, Array.from(fs.readFileSync(outGlb)));
    const f0 = carried.frames[0];
    check('blender_round_trip_brings_back_scale_origin_sensor', back.exchange.metresPerUnit === 2.5 && back.exchange.originMetres.join() === '1,0.5,-3' && back.exchange.sensorHeight === 24, back.exchange);
    check('blender_round_trip_positions', !!back.pos && maxDiff(back.pos, f0.position) < 2e-4, { want: f0.position, got: back.pos });
  }
} finally {
  await browser.close();
  server.close?.();
}
console.log(failed ? `\n${failed} check(s) FAILED` : '\nall Blender checks passed');
process.exit(failed ? 1 : 0);
