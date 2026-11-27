import { download } from './dom.js';
import { ui } from './session.js';
import { encodeCameraGltf, parseGltf, listCameras, readCamera, fovToFocal, isOwnSource } from '../camera-gltf.js';
import { aimFromQuaternion, bakedToKeys, cleanBakedCamera } from '../camera-path.js';

const SCRIPT_URL = '/blender-scripts/';
const MAX_FILE_BYTES = 200 * 1024 * 1024;

/**
 * Camera exchange with Blender and the Fireworks app (glTF): export the shot camera with its animation, import a camera as the shot camera.
 * `state` is read by the Camera panel: `notice` (a message), `pending` (a file with several cameras waiting for a choice),
 * `offerDuration` (seconds, when the imported camera is as long as another shot length).
 */
export function createBlenderCamera(ctx) {
  const state = { notice: '', pending: null, offerDuration: null };
  const refresh = () => ctx.refreshPanels?.(true);
  const say = (text) => { state.notice = text; ctx.toast(text, 7000); refresh(); };

  /** Every frame of the shot camera exactly as a render sees it (path, target track, follow, shake, animation impulse). */
  function bakeShot() {
    const { fps, duration } = ctx.seq.meta;
    const count = Math.max(1, Math.round(duration * fps));
    const frames = [];
    for (let i = 0; i < count; i++) frames.push(ctx.engine.shotCameraAt(i / fps));
    ctx.viewport?.invalidate();
    return frames;
  }

  const same = (a, b) => a.fov === b.fov && a.position.every((v, i) => Math.abs(v - b.position[i]) < 1e-9) && a.quaternion.every((v, i) => Math.abs(v - b.quaternion[i]) < 1e-9);

  /** The options of `encodeCameraGltf` for the current shot. A shot whose camera never moves is written as a still. */
  function exportOptions(format = 'glb') {
    const seq = ctx.seq, { fps, width, height } = seq.meta;
    const all = bakeShot();
    const still = all.every((f) => same(f, all[0]));
    const x = seq.camera.exchange;
    return {
      name: seq.name ? `${seq.name} camera` : 'Vertice-3D camera', fps, frames: still ? [all[0]] : all, frameCount: all.length, width, height,
      sensorHeight: x.sensorHeight, metresPerUnit: x.metresPerUnit, originMetres: x.originMetres, format,
    };
  }

  /** Build the camera file for the current shot. */
  const encode = (format = 'glb') => encodeCameraGltf(exportOptions(format));

  function exportCamera(format = 'glb') {
    try {
      const file = encode(format);
      const base = String(ctx.seq.name || 'camera').replace(/[^\w.-]+/g, '_');
      download(new Blob([file.data], { type: file.mime }), `${base}-camera.${file.extension}`);
      ctx.toast(`Saved the camera as .${file.extension}. In Blender, run import_camera.py or use File > Import > glTF 2.0.`, 6000);
    } catch (err) {
      ctx.toast(`Camera export failed: ${err.message}`);
    }
  }

  async function downloadScript(name) {
    try {
      const res = await fetch(SCRIPT_URL + name);
      if (!res.ok) throw new Error('The script was not found on the server.');
      download(new Blob([await res.text()], { type: 'text/x-python' }), name);
    } catch (err) {
      ctx.toast(`Could not download ${name}: ${err.message}`);
    }
  }

  /**
   * Distance in front of the camera where the hidden target and the focus sit: along the view axis to the plane through the logo centre
   * (the app origin), never less than half a logo width (and 1 unit), so a camera that looks away or passes the logo keeps a usable focus.
   */
  function targetDistance(position, quaternion) {
    const aim = aimFromQuaternion(position, quaternion, 1);
    const f = aim.target.map((v, i) => v - position[i]);
    const d = -(position[0] * f[0] + position[1] * f[1] + position[2] * f[2]);
    return Math.max(d, 1, ctx.seq.logo.fitWidth * 0.5);
  }

  /** Make the camera in a parsed file the shot camera. Returns a summary. */
  function useCamera(doc, node) {
    const { fps, duration } = ctx.seq.meta;
    const x = ctx.seq.camera.exchange;
    const cam = readCamera(doc, node, { fps, metresPerUnit: x.metresPerUnit, originMetres: x.originMetres, useFileScale: true });
    const own = isOwnSource(cam.extras?.source);
    const first = cam.frames[0];
    const fileDistances = cam.frames.every((f) => f.distance > 0);
    const distances = cam.frames.map((f) => (fileDistances ? f.distance : targetDistance(f.position, f.quaternion)));
    const dist = distances[0];
    const length = cam.frames.length / fps;
    const baked = cam.animated ? cleanBakedCamera({
      name: cam.name, fps, count: cam.frames.length, targetDistance: dist, targetDistances: distances,
      position: cam.frames.flatMap((f) => f.position), quaternion: cam.frames.flatMap((f) => f.quaternion), fov: cam.frames.map((f) => f.fov),
    }) : null;
    if (cam.animated && !baked) throw new Error('The camera animation has values this app cannot use.');
    ctx.edit((s) => {
      const c = s.camera;
      c.targetTrack = [];
      c.follow = null;
      if (own) {
        c.shake.amount = 0;
        c.shake.rotation = 0;
        if (cam.extras.metresPerUnit) c.exchange.metresPerUnit = cam.metresPerUnit;
        if (cam.extras.originMetres) c.exchange.originMetres = cam.originMetres.slice();
        if (cam.extras.sensorHeightMm) c.exchange.sensorHeight = cam.extras.sensorHeightMm;
      }
      if (cam.animated) {
        c.baked = baked;
        c.keyframes = [{ ...c.keyframes[0], t: 0, ...aimFromQuaternion(first.position, first.quaternion, dist), fov: first.fov, interp: 'linear', ease: 'linear' }];
      } else {
        c.baked = null;
        c.keyframes = [{ t: 0, ...aimFromQuaternion(first.position, first.quaternion, dist), fov: first.fov, interp: 'linear', ease: 'linear' }];
      }
    });
    ui.set('camKey', 0);
    ctx.setTime(Math.min(ui.time, ctx.seq.meta.duration));
    state.pending = null;
    state.offerDuration = cam.animated && Math.abs(length - duration) > 0.5 / fps ? length : null;
    const parts = [cam.animated ? `Imported camera "${cam.name}": ${cam.frames.length} frames, ${length.toFixed(2)} s.` : `Imported camera "${cam.name}" as the still shot camera.`];
    if (cam.sourceFps && Math.abs(cam.sourceFps - fps) > 1e-6) parts.push(`The file is ${cam.sourceFps} fps; it was resampled to this shot's ${fps} fps.`);
    if (state.offerDuration) parts.push(`The shot is ${duration.toFixed(2)} s long; the camera is ${length.toFixed(2)} s. Use "Set shot length" to match.`);
    if (cam.otherAnimations.length) parts.push(`The file has more animations that move this camera (${cam.otherAnimations.join(', ')}); only the first one was used.`);
    say(parts.join(' '));
    return { name: cam.name, frames: cam.frames.length, animated: cam.animated, length };
  }

  /**
   * Read a camera file (bytes or text). One camera is used at once; several wait in `state.pending` for a choice.
   * @param {ArrayBuffer|Uint8Array|string} data
   */
  function importData(data, fileName = 'camera') {
    let doc;
    try {
      doc = parseGltf(data);
      const cams = listCameras(doc);
      if (!cams.length) throw new Error('There is no camera in the file. In Blender, tick Include > Cameras when you export glTF.');
      if (cams.length > 1) {
        state.pending = { doc, cameras: cams, fileName };
        state.notice = `${cams.length} cameras found in ${fileName}. Choose one.`;
        refresh();
        return { pending: cams.length };
      }
      return useCamera(doc, cams[0].node);
    } catch (err) {
      state.pending = null;
      say(`Camera import failed: ${err.message}`);
      return null;
    }
  }

  async function importFile(file) {
    if (file.size > MAX_FILE_BYTES) { say('Camera import failed: the file is larger than 200 MB.'); return null; }
    const isText = /\.gltf$/i.test(file.name);
    return importData(isText ? await file.text() : await file.arrayBuffer(), file.name);
  }

  function choose(node) {
    const p = state.pending;
    if (!p) return null;
    try { return useCamera(p.doc, node); } catch (err) { say(`Camera import failed: ${err.message}`); return null; }
  }

  function cancelPending() { state.pending = null; state.notice = ''; refresh(); }

  function setShotLength() {
    const seconds = state.offerDuration;
    if (!seconds) return;
    ctx.edit((s) => { s.meta.duration = Math.round(seconds * s.meta.fps) / s.meta.fps; });
    state.offerDuration = null;
    refresh();
  }

  /** Replace the imported camera by approximate camera keys (about 30 keys, bezier path). */
  function convertToKeys() {
    const b = ctx.seq.camera.baked;
    if (!b) return;
    ctx.edit((s) => { s.camera.keyframes = bakedToKeys(s.camera.baked); s.camera.baked = null; });
    ui.set('camKey', 0);
    say('Converted the imported camera to camera keys. The keys follow the path closely but are not frame exact.');
  }

  /** Remove the imported camera; the shot camera holds its first pose. */
  function clear() {
    if (!ctx.seq.camera.baked) return;
    ctx.edit((s) => { s.camera.baked = null; });
    ui.set('camKey', 0);
    state.notice = '';
    refresh();
  }

  return { state, bakeShot, exportOptions, encode, exportCamera, downloadScript, importData, importFile, choose, cancelPending, setShotLength, convertToKeys, clear, fovToFocal };
}
