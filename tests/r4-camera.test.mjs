// Round 4, stream B: camera exchange with Blender and the Fireworks app through glTF (public/src/camera-gltf.js, ui/blender-camera.js).
// Part 1 runs in Node (pure functions). Part 2 runs in the browser: export, re-import, rendered frames, scale, undo, project save / load.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import puppeteer from 'puppeteer-core';
import sharp from 'sharp';
import * as THREE from 'three';
import { GLTFExporter } from 'three/examples/jsm/exporters/GLTFExporter.js';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import * as G from '../public/src/camera-gltf.js';
import { aimFromQuaternion, evaluateBaked } from '../public/src/camera-path.js';
import { start } from '../server.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const outDir = path.join(root, 'tests', 'out', 'r4-camera');
fs.mkdirSync(outDir, { recursive: true });
const CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const PORT = Number(process.env.PORT || 4402);
const SVG = fs.readFileSync(path.join(root, 'fixtures', 'nova.svg'), 'utf8');

let failed = 0;
const step = async (name, fn) => {
  try { await fn(); console.log(`ok   ${name}`); } catch (err) { failed++; console.log(`FAIL ${name}\n     ${err.stack || err}`); }
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const near = (a, b, eps, msg = '') => assert.ok(Math.abs(a - b) <= eps, `${msg} ${a} != ${b} (eps ${eps})`);
const nearAll = (a, b, eps, msg = '') => a.forEach((v, i) => near(v, b[i], eps, `${msg}[${i}]`));
const qdot = (a, b) => Math.abs(a.reduce((s, v, i) => s + v * b[i], 0));

const mkFrames = (n, fov = (i) => 28 + i * 0.25) => Array.from({ length: n }, (_, i) => ({
  position: [Math.sin(i * 0.2) * 3, 1.5 + i * 0.01, 12 - i * 0.1],
  quaternion: new THREE.Quaternion().setFromEuler(new THREE.Euler(-0.1 + i * 0.002, i * 0.02, 0.3 * Math.sin(i * 0.1), 'YXZ')).toArray(),
  fov: fov(i),
}));
const base = { name: 'Test', fps: 24, width: 1920, height: 1080 };

/** A glTF document with one buffer built by hand: accessors given as {data: number[], type}. */
function handGltf({ nodes, accessors = [], animations = [], cameras = [{ type: 'perspective', perspective: { yfov: 0.5, aspectRatio: 1.7, znear: 0.1, zfar: 100 } }] }) {
  const parts = [];
  let at = 0;
  const views = [];
  const accs = accessors.map((a) => {
    const f = new Float32Array(a.data);
    views.push({ buffer: 0, byteOffset: at, byteLength: f.byteLength });
    parts.push(new Uint8Array(f.buffer));
    at += f.byteLength;
    return { bufferView: views.length - 1, componentType: 5126, count: a.data.length / ({ SCALAR: 1, VEC3: 3, VEC4: 4 }[a.type]), type: a.type };
  });
  const bin = new Uint8Array(at);
  let o = 0;
  for (const p of parts) { bin.set(p, o); o += p.length; }
  const json = { asset: { version: '2.0' }, scene: 0, scenes: [{ nodes: [0] }], nodes, cameras, accessors: accs, bufferViews: views, animations, buffers: [{ byteLength: at, uri: `data:application/octet-stream;base64,${Buffer.from(bin).toString('base64')}` }] };
  return JSON.stringify(json);
}

// ====================================================================== Part 1: Node
console.log('--- camera-gltf.js (Node)');

await step('sensor and focal length conversion is consistent with the Fireworks 20.25 mm sensor', () => {
  near(G.fovToFocal(G.focalToFov(50)), 50, 1e-9);
  near(G.focalToFov(35, 20.25), 2 * Math.atan(20.25 / 2 / 35) * 180 / Math.PI, 1e-12);
  assert.equal(G.SENSOR_HEIGHT_MM, 20.25);
});

await step('still round trip: position, quaternion and fov survive; glb has one node and no animation', () => {
  const frames = mkFrames(1);
  const f = G.encodeCameraGltf({ ...base, frames, frameCount: 144 });
  assert.equal(f.extension, 'glb');
  const doc = G.parseGltf(f.data);
  assert.equal(doc.json.animations, undefined);
  assert.equal(doc.json.nodes.length, 1);
  const cams = G.listCameras(doc);
  assert.equal(cams.length, 1);
  const r = G.readCamera(doc, cams[0].node, { fps: 24, useFileScale: true });
  assert.equal(r.animated, false);
  assert.equal(r.frames.length, 1);
  nearAll(r.frames[0].position, frames[0].position, 1e-5, 'position');
  assert.ok(qdot(r.frames[0].quaternion, frames[0].quaternion) > 1 - 1e-9);
  near(r.frames[0].fov, frames[0].fov, 1e-6);
  assert.equal(r.extras.frameCount, 144);
});

await step('animated round trip: 1e-5 positions, quaternions up to sign, fov 1e-6, sampled per frame', () => {
  const frames = mkFrames(73);
  const f = G.encodeCameraGltf({ ...base, frames });
  const r = G.readCamera(G.parseGltf(f.data), 0, { fps: 24, useFileScale: true });
  assert.equal(r.animated, true);
  assert.equal(r.frames.length, 73);
  frames.forEach((fr, i) => {
    nearAll(r.frames[i].position, fr.position, 1e-5, `position ${i}`);
    assert.ok(qdot(r.frames[i].quaternion, fr.quaternion) > 1 - 1e-9, `quaternion ${i}`);
    near(r.frames[i].fov, fr.fov, 1e-6, `fov ${i}`);
  });
});

await step('scale and origin: file positions are metres; import restores the app positions', () => {
  const frames = mkFrames(10);
  const f = G.encodeCameraGltf({ ...base, frames, metresPerUnit: 25, originMetres: [100, 160, -300] });
  const doc = G.parseGltf(f.data);
  nearAll(doc.json.nodes[0].translation, frames[0].position.map((v, i) => v * 25 + [100, 160, -300][i]), 1e-3, 'file translation (metres)');
  assert.equal(doc.json.nodes[0].extras.logoVanityCamera.unitsPerMetre, 1 / 25);
  const own = G.readCamera(doc, 0, { fps: 24, useFileScale: true });
  nearAll(own.frames[3].position, frames[3].position, 2e-5, 'restored from the file');
  assert.equal(own.metresPerUnit, 25);
  const other = G.readCamera(doc, 0, { fps: 24, metresPerUnit: 50, originMetres: [0, 0, 0] });
  nearAll(other.frames[3].position, frames[3].position.map((v, i) => (v * 25 + [100, 160, -300][i]) / 50), 1e-5, 'settings used when asked');
});

await step('glb header and chunks are valid', () => {
  const f = G.encodeCameraGltf({ ...base, frames: mkFrames(5) });
  const b = f.data;
  const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
  assert.equal(dv.getUint32(0, true), 0x46546c67);
  assert.equal(dv.getUint32(4, true), 2);
  assert.equal(dv.getUint32(8, true), b.length);
  assert.equal(b.length % 4, 0);
  const jl = dv.getUint32(12, true);
  assert.equal(dv.getUint32(16, true), 0x4e4f534a);
  assert.equal(jl % 4, 0);
  assert.equal(dv.getUint32(20 + jl + 4, true), 0x004e4942);
  const bl = dv.getUint32(20 + jl, true);
  assert.equal(20 + jl + 8 + bl, b.length);
  const json = JSON.parse(new TextDecoder().decode(b.subarray(20, 20 + jl)));
  assert.equal(json.buffers[0].byteLength, bl);
  assert.equal(json.asset.version, '2.0');
  assert.equal(json.animations[0].channels.length, 2);
  assert.deepEqual(json.animations[0].samplers.map((s) => s.interpolation), ['LINEAR', 'LINEAR']);
  assert.deepEqual(json.accessors[0].max, [Math.fround(4 / 24)]);
});

await step('.gltf with an embedded base64 buffer round trips; external .bin gives the plain message', () => {
  const frames = mkFrames(12);
  const f = G.encodeCameraGltf({ ...base, frames, format: 'gltf' });
  assert.equal(f.extension, 'gltf');
  assert.ok(JSON.parse(f.data).buffers[0].uri.startsWith('data:application/octet-stream;base64,'));
  const r = G.readCamera(G.parseGltf(f.data), 0, { fps: 24, useFileScale: true });
  nearAll(r.frames[7].position, frames[7].position, 1e-5);
  const ext = JSON.parse(f.data);
  ext.buffers[0].uri = 'camera.bin';
  assert.throws(() => G.parseGltf(JSON.stringify(ext)), (e) => e.message === G.SEPARATE_BIN_MESSAGE && /glb/.test(e.message));
  assert.throws(() => G.parseGltf('not json'), /not valid glTF/);
  assert.throws(() => G.parseGltf(JSON.stringify({ asset: { version: '1.0' } })), /glTF 2.0/);
});

await step('parent transforms and node scale are applied', () => {
  // parent: translate (10,0,0), rotate 90 deg about Y, scale 2; child camera at local (1,0,0)
  const half = Math.SQRT1_2;
  const text = JSON.stringify({
    asset: { version: '2.0' }, scene: 0, scenes: [{ nodes: [0] }],
    nodes: [{ name: 'rig', translation: [10, 0, 0], rotation: [0, half, 0, half], scale: [2, 2, 2], children: [1] }, { name: 'cam', camera: 0, translation: [1, 0, 0] }],
    cameras: [{ type: 'perspective', perspective: { yfov: 0.6, znear: 0.1 } }],
  });
  const doc = G.parseGltf(text);
  const r = G.readCamera(doc, 1, { fps: 24 });
  nearAll(r.frames[0].position, [10, 0, -2], 1e-6, 'world position');
  assert.ok(qdot(r.frames[0].quaternion, [0, half, 0, half]) > 1 - 1e-9);
  near(r.frames[0].fov, 0.6 * 180 / Math.PI, 1e-9);
  const withMatrix = G.parseGltf(JSON.stringify({ ...JSON.parse(text), nodes: [{ matrix: [2, 0, 0, 0, 0, 2, 0, 0, 0, 0, 2, 0, 5, 6, 7, 1], children: [1] }, { camera: 0 }] }));
  nearAll(G.readCamera(withMatrix, 1, { fps: 24 }).frames[0].position, [5, 6, 7], 1e-9, 'matrix node');
});

await step('animation on a parent node moves the camera; fps resampling', () => {
  // parent translates x 0 -> 24 over 2 s (LINEAR); camera sampled at 12 fps -> 25 frames, 1 unit per frame
  const text = handGltf({
    nodes: [{ name: 'rig', children: [1] }, { name: 'cam', camera: 0, translation: [0, 0, 5] }],
    accessors: [{ type: 'SCALAR', data: [0, 2] }, { type: 'VEC3', data: [0, 0, 0, 24, 0, 0] }],
    animations: [{ samplers: [{ input: 0, output: 1, interpolation: 'LINEAR' }], channels: [{ sampler: 0, target: { node: 0, path: 'translation' } }] }],
  });
  const r = G.readCamera(G.parseGltf(text), 1, { fps: 12 });
  assert.equal(r.frames.length, 25);
  nearAll(r.frames[7].position, [7, 0, 5], 1e-5);
  nearAll(r.frames[24].position, [24, 0, 5], 1e-5);
  assert.equal(r.sourceFps, null);
});

await step('STEP and CUBICSPLINE samplers are sampled correctly', () => {
  // STEP: x jumps 0 -> 10 at t = 1; at 4 fps frame 3 (t = 0.75) is still 0, frame 4 (t = 1) is 10
  const step_ = handGltf({
    nodes: [{ camera: 0 }],
    accessors: [{ type: 'SCALAR', data: [0, 1, 2] }, { type: 'VEC3', data: [0, 0, 0, 10, 0, 0, 20, 0, 0] }],
    animations: [{ samplers: [{ input: 0, output: 1, interpolation: 'STEP' }], channels: [{ sampler: 0, target: { node: 0, path: 'translation' } }] }],
  });
  const a = G.readCamera(G.parseGltf(step_), 0, { fps: 4 });
  assert.equal(a.frames.length, 9);
  assert.equal(a.frames[3].position[0], 0);
  assert.equal(a.frames[4].position[0], 10);
  assert.equal(a.frames[7].position[0], 10);
  assert.equal(a.frames[8].position[0], 20);
  // CUBICSPLINE: [in, value, out] triplets. Keys 0 -> 10 over 1 s, out tangent of key 0 = 4, in tangent of key 1 = 6. At t = 0.5: 4.75
  const cubic = handGltf({
    nodes: [{ camera: 0 }],
    accessors: [{ type: 'SCALAR', data: [0, 1] }, { type: 'VEC3', data: [0, 0, 0, 0, 0, 0, 4, 0, 0, 6, 0, 0, 10, 0, 0, 0, 0, 0] }],
    animations: [{ samplers: [{ input: 0, output: 1, interpolation: 'CUBICSPLINE' }], channels: [{ sampler: 0, target: { node: 0, path: 'translation' } }] }],
  });
  const c = G.readCamera(G.parseGltf(cubic), 0, { fps: 4 });
  assert.equal(c.frames.length, 5);
  near(c.frames[0].position[0], 0, 1e-6);
  near(c.frames[2].position[0], 4.75, 1e-5);
  near(c.frames[4].position[0], 10, 1e-6);
  // CUBICSPLINE rotation stays a unit quaternion
  const q = [0, 0, 0, 1], q2 = [0, Math.SQRT1_2, 0, Math.SQRT1_2], z = [0, 0, 0, 0];
  const rot = handGltf({
    nodes: [{ camera: 0 }],
    accessors: [{ type: 'SCALAR', data: [0, 1] }, { type: 'VEC4', data: [...z, ...q, ...z, ...z, ...q2, ...z] }],
    animations: [{ samplers: [{ input: 0, output: 1, interpolation: 'CUBICSPLINE' }], channels: [{ sampler: 0, target: { node: 0, path: 'rotation' } }] }],
  });
  const rr = G.readCamera(G.parseGltf(rot), 0, { fps: 4 });
  near(Math.hypot(...rr.frames[2].quaternion), 1, 1e-9);
  assert.ok(qdot(rr.frames[4].quaternion, q2) > 1 - 1e-9);
});

await step('several cameras are listed; orthographic cameras are refused', () => {
  const text = JSON.stringify({
    asset: { version: '2.0' }, scene: 0, scenes: [{ nodes: [0, 1, 2] }],
    nodes: [{ name: 'A', camera: 0 }, { name: 'B', camera: 1, translation: [1, 2, 3] }, { name: 'mesh' }],
    cameras: [{ type: 'perspective', perspective: { yfov: 0.5, znear: 0.1 } }, { type: 'orthographic', orthographic: { xmag: 1, ymag: 1, znear: 0.1, zfar: 10 } }],
  });
  const doc = G.parseGltf(text);
  assert.deepEqual(G.listCameras(doc).map((c) => [c.node, c.name, c.type]), [[0, 'A', 'perspective'], [1, 'B', 'orthographic']]);
  assert.throws(() => G.readCamera(doc, 1, { fps: 24 }), /orthographic/);
  assert.throws(() => G.readCamera(doc, 2, { fps: 24 }), /not a camera/);
});

await step('aimFromQuaternion + evaluateBaked rebuild the same orientation through applyPose (roll, steep views)', async () => {
  const { applyPose } = await import('../public/src/camera-path.js');
  const cam = new THREE.PerspectiveCamera(30, 1.7, 0.1, 100);
  const cases = [[0.1, 0.2, 0.3, 0.9], [0.5, -0.2, 0.1, 0.8], [-0.7071, 0, 0, 0.7071], [0.7071, 0.05, 0.0, 0.7071], [0, 0.3, 0, 0.95]];
  for (const q0 of cases) {
    const q = new THREE.Quaternion(...q0).normalize().toArray();
    const aim = aimFromQuaternion([1, 2, 3], q, 7);
    applyPose(cam, { position: aim.position, target: aim.target, fov: 30, roll: aim.roll });
    assert.ok(qdot(cam.quaternion.toArray(), q) > 1 - 1e-9, `orientation ${q0}`);
  }
  const b = { name: 'x', fps: 24, count: 2, position: [0, 0, 0, 2, 0, 0], quaternion: [0, 0, 0, 1, 0, 0, 0, 1], fov: [20, 30], targetDistance: 5 };
  const mid = evaluateBaked(b, 0.5 / 24);
  nearAll(mid.position, [1, 0, 0], 1e-12);
  near(mid.fov, 25, 1e-12);
  nearAll(evaluateBaked(b, 99).position, [2, 0, 0], 1e-12);
});

await step('a file written by the Fireworks camera code parses here, and our still parses with its loader', async () => {
  // The Fireworks app writes a THREE.PerspectiveCamera (name, userData, position, quaternion) with GLTFExporter, non-binary.
  globalThis.FileReader ||= class {
    readAsDataURL(blob) { blob.arrayBuffer().then((ab) => { this.result = `data:${blob.type || 'application/octet-stream'};base64,${Buffer.from(ab).toString('base64')}`; this.onloadend?.(); }); }
    readAsArrayBuffer(blob) { blob.arrayBuffer().then((ab) => { this.result = ab; this.onloadend?.(); }); }
  };
  const rig = { camera: { fov: 31.2, position: new THREE.Vector3(30, 25, 400), quaternion: new THREE.Quaternion().setFromEuler(new THREE.Euler(-0.2, 0.3, 0)) } };
  const cam = new THREE.PerspectiveCamera(rig.camera.fov, 1920 / 1080, 0.5, 20000);
  cam.position.copy(rig.camera.position); cam.quaternion.copy(rig.camera.quaternion);
  cam.name = 'PY-BoomBoom camera'; cam.userData = { focal_mm: 60, sensor_height_mm: 20.25, source: 'PY-BoomBoom' };
  cam.updateMatrixWorld();
  const scene = new THREE.Scene(); scene.add(cam);
  const json = await new Promise((ok, fail) => new GLTFExporter().parse(scene, ok, fail, { binary: false, onlyVisible: false }));
  fs.writeFileSync(path.join(outDir, 'fireworks-style.gltf'), JSON.stringify(json));
  const doc = G.parseGltf(JSON.stringify(json));
  const cams = G.listCameras(doc);
  assert.equal(cams.length, 1);
  const r = G.readCamera(doc, cams[0].node, { fps: 24 });
  assert.equal(r.animated, false);
  nearAll(r.frames[0].position, [30, 25, 400], 1e-4);
  assert.ok(qdot(r.frames[0].quaternion, rig.camera.quaternion.toArray()) > 1 - 1e-9);
  near(r.frames[0].fov, 31.2, 1e-4);
  assert.equal(r.extras, null);

  // Fireworks reads files with GLTFLoader (first camera, world matrix, fov). Our animated glb must give frame 0.
  const frames = mkFrames(30);
  const f = G.encodeCameraGltf({ ...base, frames, metresPerUnit: 1 });
  const ab = f.data.buffer.slice(f.data.byteOffset, f.data.byteOffset + f.data.byteLength);
  const gltf = await new Promise((ok, fail) => new GLTFLoader().parse(ab, '', ok, fail));
  gltf.scene.updateMatrixWorld(true);
  let c = null;
  gltf.scene.traverse((o) => { if (o.isCamera && !c) c = o; });
  const p = new THREE.Vector3(), q = new THREE.Quaternion(), s = new THREE.Vector3();
  c.matrixWorld.decompose(p, q, s);
  nearAll(p.toArray(), frames[0].position, 1e-5);
  assert.ok(qdot(q.toArray(), frames[0].quaternion) > 1 - 1e-9);
  near(c.fov, frames[0].fov, 1e-4);
  assert.equal(gltf.animations.length, 1);
});

await step('review 1: 1000 frames at 30 fps, 1439 at 23.976 and 2997 at 29.97 keep their last frame', () => {
  for (const [n, fps] of [[1000, 30], [1439, 23.976], [2997, 29.97], [60, 24]]) {
    const frames = Array.from({ length: n }, (_, i) => ({ position: [i * 0.001, 1, 10], quaternion: [0, 0, 0, 1], fov: 30 }));
    const r = G.readCamera(G.parseGltf(G.encodeCameraGltf({ ...base, fps, frames }).data), 0, { fps });
    assert.equal(r.frames.length, n, `${n} frames at ${fps} fps`);
  }
});

await step('review 3: a runaway frame count and damaged accessors are refused before anything big is allocated', () => {
  const node = [{ camera: 0, translation: [0, 0, 0] }];
  const long = handGltf({ nodes: node, accessors: [{ data: [0, 100000], type: 'SCALAR' }, { data: [0, 0, 0, 1, 1, 1], type: 'VEC3' }], animations: [{ samplers: [{ input: 0, output: 1 }], channels: [{ sampler: 0, target: { node: 0, path: 'translation' } }] }] });
  assert.throws(() => G.readCamera(G.parseGltf(long), 0, { fps: 30 }), /too long.*200000 frames/);
  const doc = G.parseGltf(handGltf({ nodes: node, accessors: [{ data: [0, 1], type: 'SCALAR' }, { data: [0, 0, 0, 1, 1, 1], type: 'VEC3' }], animations: [{ samplers: [{ input: 0, output: 1 }], channels: [{ sampler: 0, target: { node: 0, path: 'translation' } }] }] }));
  const withAcc = (patch, view = {}) => ({ json: { ...doc.json, accessors: doc.json.accessors.map((a, i) => (i === 0 ? { ...a, ...patch } : a)), bufferViews: doc.json.bufferViews.map((v, i) => (i === 0 ? { ...v, ...view } : v)) }, buffers: doc.buffers });
  for (const bad of [withAcc({ count: 4e9 }), withAcc({ count: -1 }), withAcc({ count: 1.5 }), withAcc({ byteOffset: -4 }), withAcc({}, { byteOffset: -8 }), withAcc({ count: 2 }, { byteLength: 4 }), withAcc({ count: 3 })]) {
    assert.throws(() => G.readCamera(bad, 0, { fps: 24 }), /file|animation data/);
  }
});

await step('review 13: a data URI with media type parameters loads', () => {
  const text = handGltf({ nodes: [{ camera: 0, translation: [0, 0, 0] }], accessors: [{ data: [0, 1], type: 'SCALAR' }, { data: [0, 0, 0, 1, 1, 1], type: 'VEC3' }], animations: [{ samplers: [{ input: 0, output: 1 }], channels: [{ sampler: 0, target: { node: 0, path: 'translation' } }] }] });
  const json = JSON.parse(text);
  json.buffers[0].uri = json.buffers[0].uri.replace('application/octet-stream;base64', 'application/octet-stream;charset=binary;base64');
  const r = G.readCamera(G.parseGltf(JSON.stringify(json)), 0, { fps: 24 });
  assert.equal(r.frames.length, 25);
});

await step('review 14: the first animation that moves the camera is used; the others are named', () => {
  const acc = [{ data: [0, 1], type: 'SCALAR' }, { data: [0, 0, 0, 1, 0, 0], type: 'VEC3' }, { data: [0, 0, 0, 5, 0, 0], type: 'VEC3' }];
  const anim = (name, output) => ({ name, samplers: [{ input: 0, output }], channels: [{ sampler: 0, target: { node: 0, path: 'translation' } }] });
  const doc = G.parseGltf(handGltf({ nodes: [{ camera: 0 }], accessors: acc, animations: [anim('Take A', 1), anim('Take B', 2)] }));
  const r = G.readCamera(doc, 0, { fps: 24 });
  near(r.frames[24].position[0], 1, 1e-5, 'Take A, not a mix with Take B');
  assert.deepEqual(r.otherAnimations, ['Take B']);
});

await step('review 2 and 15: file scale is used only for files of this app (old and new source names); Blender files keep the app settings', () => {
  const frames = mkFrames(3);
  const mk = (source) => {
    const f = G.encodeCameraGltf({ ...base, frames, metresPerUnit: 2.5, originMetres: [1, 0, -3] });
    const doc = G.parseGltf(f.data);
    const x = doc.json.nodes[0].extras[G.EXTRAS_KEY];
    x.source = source;
    return doc;
  };
  assert.equal(G.encodeCameraGltf({ ...base, frames }).data.length > 0, true);
  const written = G.parseGltf(G.encodeCameraGltf({ ...base, frames }).data).json;
  assert.equal(written.nodes[0].extras[G.EXTRAS_KEY].source, 'Vertice-3D');
  assert.equal(written.asset.generator, 'Vertice-3D');
  assert.doesNotMatch(written.nodes[0].name, /Logo Vanity/);
  for (const source of ['Vertice-3D', 'Logo Vanity']) {
    const r = G.readCamera(mk(source), 0, { fps: 24, metresPerUnit: 1, originMetres: [0, 0, 0], useFileScale: true });
    assert.equal(r.metresPerUnit, 2.5, source);
    assert.deepEqual(r.originMetres, [1, 0, -3], source);
  }
  const foreign = G.readCamera(mk('Blender'), 0, { fps: 24, metresPerUnit: 4, originMetres: [0, 2, 0], useFileScale: true });
  assert.equal(foreign.metresPerUnit, 4);
  assert.deepEqual(foreign.originMetres, [0, 2, 0]);
});

await step('review 4 and 5: a baked camera is rounded and frozen; cleanBakedCamera keeps it usable', async () => {
  const { cleanBakedCamera } = await import('../public/src/camera-path.js');
  const b = cleanBakedCamera({ name: 'x', fps: 24, count: 2, position: [0.123456789, 1, 2, 3, 4, 5], quaternion: [0, 0, 0, 0.123456789123, 0, 0, 0, 1], fov: [30.123456789, 31], targetDistance: 5 });
  assert.ok(Object.isFrozen(b) && Object.isFrozen(b.position) && Object.isFrozen(b.quaternion) && Object.isFrozen(b.fov));
  assert.equal(b.position[0], 0.123457);
  assert.equal(b.quaternion[3], 0.1234568);
  assert.equal(b.fov[0], 30.12346);
  assert.deepEqual(cleanBakedCamera(JSON.parse(JSON.stringify(b))), b, 'rounding is idempotent through JSON');
  assert.equal(cleanBakedCamera({ ...b, count: 3 }), null);
});

// ====================================================================== Part 2: browser
console.log('--- browser');
const server = await start(PORT);
const browser = await puppeteer.launch({
  executablePath: CHROME,
  headless: 'new',
  args: ['--use-angle=metal', '--enable-gpu', '--ignore-gpu-blocklist', '--no-first-run', '--window-size=1600,1000'],
});
const errors = [];

try {
  const page = await browser.newPage();
  await page.setViewport({ width: 1600, height: 1000 });
  page.on('console', (m) => { if (['error', 'warning'].includes(m.type())) errors.push(`${m.type()}: ${m.text()}`); });
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
  await page.goto(`http://127.0.0.1:${PORT}`, { waitUntil: 'load' });
  await page.waitForSelector('#file-input', { visible: false });
  await page.evaluate(() => window.app.ctx.userPresets.ready);
  const run = (fn, ...a) => page.evaluate(fn, ...a);
  const showTab = async (id) => { await run((t) => window.app.ctx.showTab(t), id); await sleep(200); };

  /** RGBA frame (320 x 180, 1 sample) at time t as a base64 string. */
  const frameAt = (t) => run((time) => {
    const f = window.engine.renderFrameRGBA(time, { width: 320, height: 180, samples: 1 });
    let s = '';
    for (let i = 0; i < f.data.length; i += 0x8000) s += String.fromCharCode(...f.data.subarray(i, i + 0x8000));
    return btoa(s);
  }, t);
  const diff = (a, b) => {
    const x = Buffer.from(a, 'base64'), y = Buffer.from(b, 'base64');
    let sum = 0, big = 0;
    for (let i = 0; i < x.length; i++) { const d = Math.abs(x[i] - y[i]); sum += d; if (d > 40) big++; }
    return { mean: sum / x.length, bigFraction: big / x.length };
  };
  const png = (b64) => sharp(Buffer.from(b64, 'base64'), { raw: { width: 320, height: 180, channels: 4 } }).flatten({ background: '#3a3f47' });

  await run((s) => window.app.loadSvgText(s), SVG);
  await sleep(500);
  await run(() => window.app.applyPreset('stadium-fly-through'));
  await run(() => window.app.flush());
  await sleep(600);

  let original;
  const times = [6 / 24, 21 / 24, 41 / 24, 62 / 24, 82 / 24];

  await step('export the animated preset camera: glb has translation and rotation channels, one key per frame, fov in extras', async () => {
    await run(() => window.app.ctx.setMode?.('sequence'));
    const info = await run(() => {
      const bc = window.app.ctx.blenderCamera, f = bc.encode('glb'), o = bc.exportOptions('glb');
      return { bytes: Array.from(f.data), frames: o.frames.length, fps: o.fps, dur: window.app.ctx.seq.meta.duration };
    });
    const doc = G.parseGltf(Uint8Array.from(info.bytes));
    assert.equal(doc.json.animations[0].channels.length, 2);
    const acc = doc.json.accessors[0];
    assert.equal(acc.count, Math.round(info.dur * info.fps));
    assert.equal(info.frames, acc.count);
    const x = doc.json.nodes[0].extras.logoVanityCamera;
    assert.equal(x.fovDegrees.length, acc.count);
    assert.equal(x.fps, info.fps);
    assert.equal(x.width, 1920);
    assert.equal(x.sensorHeightMm, 20.25);
    fs.writeFileSync(path.join(outDir, 'stadium-fly-through-camera.glb'), Uint8Array.from(info.bytes));
  });

  await step('re-import: the baked camera plays back the same frames (5 times, small pixel tolerance)', async () => {
    await run(() => window.app.ctx.setMode?.('sequence'));
    original = [];
    for (const t of times) original.push(await frameAt(t));
    const originalMid = await frameAt(0.9);
    const pose0 = await run(() => window.engine.shotCameraAt(41 / 24));
    const res = await run(() => {
      const bc = window.app.ctx.blenderCamera, f = bc.encode('glb');
      return bc.importData(f.data.buffer.slice(f.data.byteOffset, f.data.byteOffset + f.data.byteLength), 'x.glb');
    });
    assert.equal(res.animated, true);
    await run(() => window.app.flush());
    await sleep(300);
    const seq = await run(() => JSON.parse(JSON.stringify(window.app.store.state.camera)));
    assert.ok(seq.baked && seq.baked.count === 144, `baked ${seq.baked?.count}`);
    const results = [];
    for (let i = 0; i < times.length; i++) {
      const again = await frameAt(times[i]);
      results.push(diff(original[i], again));
      await png(original[i]).png().toFile(path.join(outDir, `orig-${i}.png`));
      await png(again).png().toFile(path.join(outDir, `reimport-${i}.png`));
    }
    console.log('     pixel diffs', results.map((r) => `${r.mean.toFixed(3)}/${(r.bigFraction * 100).toFixed(3)}%`).join(' '));
    for (const r of results) { assert.ok(r.mean < 1.5, `mean ${r.mean}`); assert.ok(r.bigFraction < 0.01, `big ${r.bigFraction}`); }
    // between two frames the baked camera interpolates; a fast whip pan may differ a little more than on the frames
    const mid = diff(originalMid, await frameAt(0.9));
    console.log(`     mid-frame (0.9 s) diff ${mid.mean.toFixed(3)}/${(mid.bigFraction * 100).toFixed(3)}%`);
    assert.ok(mid.mean < 2 && mid.bigFraction < 0.02, `mid-frame ${JSON.stringify(mid)}`);
    // the camera pose agrees too
    const pose1 = await run(() => window.engine.shotCameraAt(41 / 24));
    nearAll(pose1.position, pose0.position, 1e-4, 'position');
    near(pose1.fov, pose0.fov, 1e-4, 'fov');
    // side by side picture
    const w = 320, h = 180;
    const tiles = [];
    for (let i = 0; i < times.length; i++) tiles.push({ input: path.join(outDir, `orig-${i}.png`), left: i * w, top: 0 }, { input: path.join(outDir, `reimport-${i}.png`), left: i * w, top: h });
    await sharp({ create: { width: w * times.length, height: h * 2, channels: 3, background: '#000' } }).composite(tiles).png().toFile(path.join(outDir, 'original-vs-reimported.png'));
  });

  await step('Camera tab shows "Imported camera (144 frames)" with Convert to keys and Clear; target section hidden', async () => {
    await showTab('camera');
    const info = await run(() => ({
      titles: [...document.querySelectorAll('#inspector .sect-head')].map((e) => e.textContent.trim()),
      clear: !!document.getElementById('cam-baked-clear'), keys: !!document.getElementById('cam-baked-keys'), target: !!document.getElementById('cam-target'),
    }));
    assert.ok(info.titles.some((t) => /Imported camera \(144 frames\)/.test(t)), info.titles.join('|'));
    assert.ok(info.clear && info.keys && !info.target);
    await run(() => { const hd = [...document.querySelectorAll('#inspector .sect-head')].find((e) => /Blender camera/.test(e.textContent)); if (hd && hd.parentElement.dataset.open !== '1') hd.click(); });
    await sleep(200);
    await page.screenshot({ path: path.join(outDir, 'camera-tab.png') });
    assert.ok(await run(() => !!document.getElementById('cam-export') && !!document.getElementById('cam-import') && !!document.getElementById('cam-script-import')));
  });

  await step('undo removes the import; redo brings it back', async () => {
    await run(() => window.app.store.undo());
    assert.equal(await run(() => window.app.store.state.camera.baked), null);
    await run(() => window.app.store.redo());
    assert.equal(await run(() => window.app.store.state.camera.baked?.count), 144);
  });

  await step('project save and load keep the baked camera', async () => {
    const before = await run(() => window.app.cameraAt(2.0));
    const ok = await run(async () => {
      const data = JSON.parse(JSON.stringify(window.app.ctx.project.serialize()));
      await window.app.ctx.openProject(data);
      await window.app.flush();
      return window.app.store.state.camera.baked?.count;
    });
    assert.equal(ok, 144);
    const after = await run(() => window.app.cameraAt(2.0));
    nearAll(after.position, before.position, 1e-9);
    near(after.fov, before.fov, 1e-9);
  });

  await step('Convert to keys makes keys and removes the baked camera; Clear holds the first pose', async () => {
    await run(() => window.app.ctx.blenderCamera.convertToKeys());
    let cam = await run(() => JSON.parse(JSON.stringify(window.app.store.state.camera)));
    assert.equal(cam.baked, null);
    assert.ok(cam.keyframes.length >= 10 && cam.keyframes.length <= 31, `keys ${cam.keyframes.length}`);
    await run(() => window.app.store.undo());
    await run(() => window.app.ctx.blenderCamera.clear());
    cam = await run(() => JSON.parse(JSON.stringify(window.app.store.state.camera)));
    assert.equal(cam.baked, null);
    assert.equal(cam.keyframes.length, 1);
  });

  await step('a hand-made glTF with a known pose renders the logo where expected; the camera is a still', async () => {
    const text = JSON.stringify({
      asset: { version: '2.0' }, scene: 0, scenes: [{ nodes: [0] }],
      nodes: [{ name: 'Hand', camera: 0, translation: [0, 0, 30] }],
      cameras: [{ type: 'perspective', perspective: { yfov: 30 * Math.PI / 180, aspectRatio: 16 / 9, znear: 0.1, zfar: 1000 } }],
    });
    const centred = async (x) => {
      await run((t) => { window.app.ctx.blenderCamera.importData(t, 'hand.gltf'); }, x);
      await run(() => window.app.flush());
      await sleep(250);
      const pose = await run(() => window.app.cameraAt(0));
      const b64 = await frameAt(3.4);
      const raw = Buffer.from(b64, 'base64');
      let minX = 320, maxX = -1, minY = 180, maxY = -1;
      for (let yy = 0; yy < 180; yy++) for (let xx = 0; xx < 320; xx++) if (raw[(yy * 320 + xx) * 4 + 3] > 40) { minX = Math.min(minX, xx); maxX = Math.max(maxX, xx); minY = Math.min(minY, yy); maxY = Math.max(maxY, yy); }
      return { pose, box: [minX, maxX, minY, maxY] };
    };
    // the preset hides nothing; start from a plain logo
    await run(() => window.app.ctx.blenderCamera.clear());
    const a = await centred(text);
    nearAll(a.pose.position, [0, 0, 30], 1e-5);
    near(a.pose.fov, 30, 1e-5);
    const [x0, x1] = a.box;
    const cx = (x0 + x1) / 2, width = (x1 - x0 + 1) / 320;
    assert.ok(Math.abs(cx - 160) < 14, `logo centre x ${cx}`);
    assert.ok(width > 0.2 && width < 0.5, `logo width fraction ${width}`);
    const moved = await centred(text.replace('"translation":[0,0,30]', '"translation":[6,0,30]'));
    nearAll(moved.pose.position, [6, 0, 30], 1e-5);
    assert.ok((moved.box[0] + moved.box[1]) / 2 < cx - 20, `logo moved left: ${(moved.box[0] + moved.box[1]) / 2} vs ${cx}`);
  });

  await step('scale setting works both ways (import of metres, export of units, restore from our own file)', async () => {
    const text = JSON.stringify({
      asset: { version: '2.0' }, scene: 0, scenes: [{ nodes: [0] }],
      nodes: [{ camera: 0, translation: [10, 20, 300] }],
      cameras: [{ type: 'perspective', perspective: { yfov: 0.5, znear: 0.1 } }],
    });
    await run(() => window.app.ctx.edit((s) => { s.camera.exchange.metresPerUnit = 10; s.camera.exchange.originMetres = [0, 0, 0]; }));
    await run((t) => window.app.ctx.blenderCamera.importData(t, 'm.gltf'), text);
    let p = await run(() => window.app.cameraAt(0).position);
    nearAll(p, [1, 2, 30], 1e-6, '1 unit = 10 m');
    await run(() => window.app.ctx.edit((s) => { s.camera.exchange.originMetres = [10, 20, 0]; }));
    await run((t) => window.app.ctx.blenderCamera.importData(t, 'm.gltf'), text);
    p = await run(() => window.app.cameraAt(0).position);
    nearAll(p, [0, 0, 30], 1e-6, 'with an origin offset');
    const exported = await run(() => Array.from(window.app.ctx.blenderCamera.encode('glb').data));
    const doc = G.parseGltf(Uint8Array.from(exported));
    nearAll(doc.json.nodes[0].translation, [10, 20, 300], 1e-3, 'exported metres');
    assert.equal(doc.json.nodes[0].extras.logoVanityCamera.metresPerUnit, 10);
    await run(() => window.app.ctx.edit((s) => { s.camera.exchange.metresPerUnit = 1; s.camera.exchange.originMetres = [0, 0, 0]; }));
    await run((b) => window.app.ctx.blenderCamera.importData(Uint8Array.from(b).buffer, 'own.glb'), exported);
    const back = await run(() => ({ p: window.app.cameraAt(0).position, x: window.app.store.state.camera.exchange }));
    nearAll(back.p, [0, 0, 30], 1e-5, 'own file restores positions');
    assert.equal(back.x.metresPerUnit, 10);
    nearAll(back.x.originMetres, [10, 20, 0], 1e-9);
    await run(() => window.app.ctx.edit((s) => { s.camera.exchange = { metresPerUnit: 1, originMetres: [0, 0, 0], sensorHeight: 20.25 }; }));
  });

  await step('1:1 and 9:16 formats keep the same vertical fov (focal length with a vertical sensor fit)', async () => {
    await run(() => window.app.ctx.edit((s) => { s.meta.width = 1080; s.meta.height = 1920; s.camera.keyframes[0].fov = 32; }));
    const o = await run(() => { const b = window.app.ctx.blenderCamera, f = b.exportOptions('glb'); return { w: f.width, h: f.height, fov: f.frames[0].fov, sensor: f.sensorHeight }; });
    assert.deepEqual([o.w, o.h], [1080, 1920]);
    near(o.fov, 32, 1e-9);
    const doc = G.parseGltf(await run(() => Array.from(window.app.ctx.blenderCamera.encode('glb').data)).then((a) => Uint8Array.from(a)));
    near(doc.json.cameras[0].perspective.yfov * 180 / Math.PI, 32, 1e-5);
    near(doc.json.cameras[0].perspective.aspectRatio, 1080 / 1920, 1e-9);
    near(doc.json.nodes[0].extras.logoVanityCamera.focalMm, G.fovToFocal(32, 20.25), 1e-9);
    await run(() => window.app.ctx.edit((s) => { s.meta.width = 1920; s.meta.height = 1080; }));
  });

  await step('a file with several cameras waits for a choice; a file with no camera gives a message', async () => {
    const text = JSON.stringify({
      asset: { version: '2.0' }, scene: 0, scenes: [{ nodes: [0, 1] }],
      nodes: [{ name: 'A', camera: 0, translation: [0, 0, 20] }, { name: 'B', camera: 0, translation: [3, 0, 40] }],
      cameras: [{ type: 'perspective', perspective: { yfov: 0.5, znear: 0.1 } }],
    });
    const r = await run((t) => window.app.ctx.blenderCamera.importData(t, 'two.gltf'), text);
    assert.equal(r.pending, 2);
    await showTab('camera');
    assert.ok(await run(() => !!document.getElementById('cam-pick-use')));
    await run(() => window.app.ctx.blenderCamera.choose(1));
    nearAll(await run(() => window.app.cameraAt(0).position), [3, 0, 40], 1e-6);
    const none = await run(() => { window.app.ctx.blenderCamera.importData(JSON.stringify({ asset: { version: '2.0' }, nodes: [] }), 'none.gltf'); return window.app.ctx.blenderCamera.state.notice; });
    assert.match(none, /no camera/i);
    const bin = await run(() => { window.app.ctx.blenderCamera.importData(JSON.stringify({ asset: { version: '2.0' }, buffers: [{ uri: 'x.bin', byteLength: 4 }] }), 'ext.gltf'); return window.app.ctx.blenderCamera.state.notice; });
    assert.match(bin, /separate \.bin/);
  });

  await step('importing a longer or faster camera offers the shot length and tells about resampling', async () => {
    const frames = mkFrames(60);
    const f = G.encodeCameraGltf({ ...base, fps: 30, frames });
    const info = await run((b) => {
      const bc = window.app.ctx.blenderCamera;
      bc.importData(Uint8Array.from(b).buffer, 'thirty.glb');
      return { notice: bc.state.notice, offer: bc.state.offerDuration, baked: window.app.store.state.camera.baked };
    }, Array.from(f.data));
    assert.match(info.notice, /30 fps.*resampled.*24 fps/);
    near(info.offer, 48 / 24, 1e-9);
    assert.equal(info.baked.count, 48);
    await run(() => window.app.ctx.blenderCamera.setShotLength());
    near(await run(() => window.app.store.state.meta.duration), 2, 1e-9);
  });

  await step('review 4: 20000 imported frames are shared by every undo snapshot; 50 edits stay fast', async () => {
    const frames = Array.from({ length: 20000 }, (_, i) => ({ position: [Math.sin(i * 0.01) * 5, 1 + i * 1e-4, 12], quaternion: [0, Math.sin(i * 1e-4), 0, Math.cos(i * 1e-4)], fov: 30 }));
    const f = G.encodeCameraGltf({ ...base, frames });
    const r = await run((b) => {
      const { ctx, store } = window.app;
      ctx.edit((s) => { s.meta.fps = 24; s.meta.duration = 5; });
      ctx.blenderCamera.importData(Uint8Array.from(b).buffer, 'long.glb');
      const baked = store.state.camera.baked;
      const t0 = performance.now();
      for (let i = 0; i < 50; i++) ctx.edit((s) => { s.post.bloom.enabled = !s.post.bloom.enabled; s.meta.seed = i; });
      const ms = performance.now() - t0;
      const snaps = [...store.past.slice(-50).map((e) => e.state), store.state];
      return { count: baked.count, same: snaps.every((st) => st.camera.baked === baked), snaps: snaps.length, frozen: Object.isFrozen(baked) && Object.isFrozen(baked.position), ms };
    }, Array.from(f.data));
    assert.equal(r.count, 20000);
    assert.equal(r.snaps, 51);
    assert.ok(r.same, 'the baked arrays of every snapshot are the same object');
    assert.ok(r.frozen);
    assert.ok(r.ms < 3000, `50 edits took ${r.ms} ms`);
  });

  await step('review 4 and 5: save and load keep the baked camera; Convert to keys works; autosave falls back without the camera on a full storage', async () => {
    const info = await run(async () => {
      const { ctx, store } = window.app;
      const before = store.state.camera.baked;
      const data = JSON.parse(JSON.stringify(ctx.project.serialize()));
      const prepared = ctx.project.prepare(data);
      const after = prepared.sequence.camera.baked;
      const text = JSON.stringify(data);
      const sameValues = after.count === before.count && after.position.every((v, i) => v === before.position[i]) && Object.isFrozen(after.position);
      // storage full whenever the camera is in the autosave
      const toasts = [];
      const toast = ctx.toast;
      ctx.toast = (m) => toasts.push(m);
      const set = Storage.prototype.setItem;
      Storage.prototype.setItem = function (k, v) { if (v.length > 200000) throw new Error('quota'); return set.call(this, k, v); };
      ctx.edit((s) => { s.meta.seed = 4242; });
      await new Promise((r) => setTimeout(r, 1200));
      ctx.edit((s) => { s.meta.seed = 4243; });
      await new Promise((r) => setTimeout(r, 1200));
      Storage.prototype.setItem = set;
      ctx.toast = toast;
      const saved = JSON.parse(localStorage.getItem('logo-vanity.autosave'));
      return { sameValues, bytes: text.length, savedBaked: saved.sequence.camera.baked, savedSeed: saved.sequence.meta.seed, toasts };
    });
    assert.ok(info.sameValues);
    assert.equal(info.savedBaked, null, 'the autosave left the camera out');
    assert.equal(info.savedSeed, 4243);
    assert.equal(info.toasts.filter((t) => /imported camera is too big/.test(t)).length, 1, 'told once');
    const keys = await run(() => { window.app.ctx.blenderCamera.convertToKeys(); const c = window.app.store.state.camera; return { baked: c.baked, n: c.keyframes.length }; });
    assert.equal(keys.baked, null);
    assert.ok(keys.n > 5 && keys.n <= 30);
    await run(() => window.app.store.undo());
  });

  await step('review 2 and 12: a camera from Blender keeps the app scale and origin and gets a focus distance per frame', async () => {
    const frames = Array.from({ length: 48 }, (_, i) => ({ position: [0, 2, 20 - i * 0.2], quaternion: [0, 0, 0, 1], fov: 30 }));
    const mkFile = (source) => {
      const file = G.encodeCameraGltf({ ...base, frames, metresPerUnit: 2, originMetres: [0, 0, 0], sensorHeight: 24, format: 'gltf' });
      const json = JSON.parse(file.data);
      json.nodes[0].extras[G.EXTRAS_KEY].source = source;
      delete json.nodes[0].extras[G.EXTRAS_KEY].targetDistances;
      json.nodes[0].extras.source = source;
      return JSON.stringify(json);
    };
    const r = await run((blender, own) => {
      const { ctx, store } = window.app;
      ctx.edit((s) => { s.meta.fps = 24; s.camera.exchange = { metresPerUnit: 3, originMetres: [1, 2, 3], sensorHeight: 20.25 }; });
      ctx.blenderCamera.importData(blender, 'blender.gltf');
      const foreign = { ex: JSON.parse(JSON.stringify(store.state.camera.exchange)), dists: store.state.camera.baked.targetDistances, pos0: store.state.camera.baked.position.slice(0, 3) };
      ctx.blenderCamera.importData(own, 'ours.gltf');
      return { foreign, ours: JSON.parse(JSON.stringify(store.state.camera.exchange)), oursDists: store.state.camera.baked.targetDistances };
    }, mkFile('Blender'), mkFile('Vertice-3D'));
    assert.deepEqual(r.foreign.ex, { metresPerUnit: 3, originMetres: [1, 2, 3], sensorHeight: 20.25 }, "the user's settings stay");
    nearAll(r.foreign.pos0, [(0 * 2 - 1) / 3, (2 * 2 - 2) / 3, (20 * 2 - 3) / 3], 1e-5, 'positions use the app scale');
    assert.equal(r.foreign.dists.length, 48, 'one distance per frame');
    assert.ok(r.foreign.dists[47] < r.foreign.dists[0] - 1, `the distance follows the camera (${r.foreign.dists[0]} to ${r.foreign.dists[47]})`);
    assert.ok(r.foreign.dists.every((d) => d >= 1));
    assert.deepEqual(r.ours, { metresPerUnit: 2, originMetres: [0, 0, 0], sensorHeight: 24 }, 'a file of this app brings its own');
  });

  await step('review 9: applying a preset keeps the exchange settings and says when the imported camera goes', async () => {
    const r = await run(async () => {
      const { ctx, store } = window.app;
      ctx.edit((s) => { s.camera.exchange = { metresPerUnit: 2.5, originMetres: [1, 0.5, -3], sensorHeight: 24 }; });
      const hadBaked = !!store.state.camera.baked;
      await window.app.applyPreset('hero-gold');
      const toasts = [...document.querySelectorAll('#toasts .toast')].map((t) => t.textContent);
      return { hadBaked, ex: store.state.camera.exchange, baked: store.state.camera.baked, toasts };
    });
    assert.ok(r.hadBaked);
    assert.deepEqual(r.ex, { metresPerUnit: 2.5, originMetres: [1, 0.5, -3], sensorHeight: 24 });
    assert.equal(r.baked, null);
    assert.ok(r.toasts.some((t) => /imported camera was removed/.test(t)), r.toasts.join(' | '));
  });

  await step('review 5: a user preset never carries the imported camera and the save dialog says so', async () => {
    const frames = mkFrames(30);
    await run((b) => window.app.ctx.blenderCamera.importData(Uint8Array.from(b).buffer, 'p.glb'), Array.from(G.encodeCameraGltf({ ...base, frames }).data));
    const look = await run(async () => {
      const { extractLook } = await import('/src/presets/user.js');
      return extractLook(window.app.store.state).camera.baked;
    });
    assert.equal(look, null);
    await showTab('export');
    await run(() => document.querySelector('#save-preset-btn').click());
    await sleep(300);
    assert.match(await run(() => document.querySelector('#save-preset-baked-note')?.textContent ?? ''), /imported camera is not saved in a preset/);
    await run(() => document.querySelector('#save-preset-cancel')?.click());
    await showTab('camera');
  });

  await step('review 17: an imported camera hides the camera target and the camera keys in the viewport', async () => {
    const marks = () => run(() => {
      const dyn = window.engine.overlay.children[0];
      return { target: dyn.children.some((c) => c.userData.kind === 'camTarget'), keys: dyn.children.filter((c) => c.userData.kind === 'camKey').length, frustum: dyn.children.some((c) => c.userData.frustum) };
    });
    await run(() => { window.app.ctx.setMode('sequence'); window.app.ctx.setView('perspective'); });
    await sleep(400);
    const imported = await marks();
    assert.equal(imported.target, false);
    assert.equal(imported.keys, 0);
    assert.equal(imported.frustum, true, 'the camera frustum still shows');
    await run(() => window.app.ctx.blenderCamera.clear());
    await sleep(400);
    const keyed = await marks();
    assert.equal(keyed.target, true);
    assert.ok(keyed.keys >= 1);
  });

  await step('the Blender scripts are served for the download buttons', async () => {
    const r = await run(async () => Promise.all(['import_camera.py', 'export_camera.py'].map(async (n) => { const res = await fetch(`/blender-scripts/${n}`); return [res.status, (await res.text()).slice(0, 40)]; })));
    assert.deepEqual(r.map((x) => x[0]), [200, 200]);
    assert.ok(r.every((x) => x[1].startsWith('# Vertice-3D')));
  });

  await step('review 10: only .py files of scripts/blender are served', async () => {
    const r = await Promise.all(['/blender-scripts/', '/blender-scripts/README.md', '/blender-scripts/..%2fserver.js', '/blender-scripts/.hidden.py', '/blender-scripts/make_camera.py', '/blender-scripts/nothing.py'].map(async (u) => (await fetch(`http://127.0.0.1:${PORT}${u}`)).status));
    assert.deepEqual(r, [404, 404, 404, 404, 200, 404]);
    assert.equal(fs.existsSync(path.join(root, 'public', 'blender-scripts')), false, 'no symlink under public');
  });

  await step('no console errors', () => { assert.deepEqual(errors, []); });
} finally {
  await browser.close();
  server.close?.();
}

console.log(failed ? `\n${failed} step(s) failed` : '\nall ok');
process.exit(failed ? 1 : 0);
