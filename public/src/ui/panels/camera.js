import { h } from '../dom.js';
import { button, keyButton, numberField, row, section, segmented, selectField, slider, toggle, vec3Field } from '../controls.js';
import { makePanel } from '../panel.js';
import { ui } from '../session.js';
import { moveKey, keyIndexAt, keyState, CAMERA_TARGET_ROW } from '../tracks-model.js';
import { toggleTargetKey, writeTarget } from '../camera-target.js';
import { nameOf } from '../../scene-graph.js';
import { bezierControls } from '../../tracks.js';
import { createCurveEditor } from '../curve-editor.js';

import { fovToFocal, focalToFov } from '../../camera-gltf.js';

let lensUnit = 'fov';
let exportFormat = 'glb';
const pickedAngles = new Set();

export function createCameraPanel(ctx) {
  const kf = () => ctx.seq.camera.keyframes;
  const sensor = () => ctx.seq.camera.exchange.sensorHeight;
  const fovToMm = (fov) => fovToFocal(fov, sensor());
  const mmToFov = (mm) => focalToFov(mm, sensor());
  const bc = () => ctx.blenderCamera;
  const sel = () => Math.min(Math.max(ui.camKey, 0), kf().length - 1);

  function selectKey(i) {
    ui.set('camKey', i);
    ui.set('gizmo', { kind: 'camKey', index: i });
    ctx.setTime(kf()[i].t);
  }

  /** Pose of what the viewport shows: the free camera in Perspective, the shot pose in Camera. Axis views are orthographic and have no pose: null (with a toast). */
  function viewPose() {
    if (ui.viewKind !== 'perspective' && ui.viewKind !== 'camera') { ctx.toast('The axis views have no camera pose. Switch to Perspective (key 1) or Camera (key 2) first.'); return null; }
    return ui.view === 'free' || ui.mode === 'inspect' ? ctx.viewport.getFreePose() : ctx.engine.shotPose(ui.time);
  }

  /** Upsert a key at the playhead from the current free-camera view (or the shot pose when the shot camera is active). */
  function setKeyFromView() {
    if (ctx.seq.camera.baked) { ctx.toast('The shot uses an imported camera. Clear it (Camera tab) before you set camera keys.'); return; }
    const pose = viewPose();
    if (!pose) return;
    const t = ctx.snap(ui.time);
    let index = -1;
    ctx.edit((s) => {
      const keys = s.camera.keyframes;
      index = keyIndexAt(keys, t, ctx.eps());
      if (index >= 0) Object.assign(keys[index], { position: pose.position, target: pose.target, fov: pose.fov });
      else {
        const prev = [...keys].reverse().find((k) => k.t < t) || keys[0];
        keys.push({ t, position: pose.position, target: pose.target, fov: pose.fov, roll: pose.roll, interp: prev.interp, ease: prev.ease });
        keys.sort((a, b) => a.t - b.t);
        index = keys.findIndex((k) => k.t === t);
      }
    });
    ui.set('camKey', index);
    ui.set('gizmo', { kind: 'camKey', index });
  }

  ctx.setCameraKey = setKeyFromView;

  /** Frame for a duplicate of key i: nearest free frame between it and the next key (or the end), or null. */
  function duplicateTime(i) {
    const keys = kf(), k = keys[i], next = keys[i + 1];
    const fps = ctx.seq.meta.fps, eps = ctx.eps();
    const lo = Math.round(k.t * fps) + 1;
    const hi = next ? Math.round(next.t * fps) - 1 : Math.floor(ctx.seq.meta.duration * fps + 1e-9);
    const pref = Math.min(hi, Math.max(lo, Math.round(ctx.snap(next ? (k.t + next.t) / 2 : k.t + 0.5) * fps)));
    const free = (f) => f >= lo && f <= hi && !keys.some((o) => Math.abs(o.t - f / fps) < eps);
    for (let d = 0; pref - d >= lo || pref + d <= hi; d++) {
      if (free(pref + d)) return (pref + d) / fps;
      if (free(pref - d)) return (pref - d) / fps;
    }
    return null;
  }

  function deleteKey() {
    if (kf().length < 2) return;
    const i = sel();
    ctx.edit((s) => { s.camera.keyframes.splice(i, 1); });
    ui.set('camKey', Math.min(i, kf().length - 1));
    ui.set('gizmo', null);
  }

  function duplicateKey() {
    const i = sel();
    const t = duplicateTime(i);
    if (t === null) return;
    ctx.edit((s) => { s.camera.keyframes.splice(i + 1, 0, structuredClone({ ...s.camera.keyframes[i], t })); });
    selectKey(i + 1);
  }

  function setSegmentTangents(i, manual) {
    ctx.edit((s) => {
      const keys = s.camera.keyframes;
      if (!manual) { delete keys[i].tangentOut; delete keys[i + 1].tangentIn; return; }
      const c = bezierControls(keys.map((k) => k.position), keys.map((k) => k.t), i);
      keys[i].tangentOut = c[1].map((x, n) => x - keys[i].position[n]);
      keys[i + 1].tangentIn = c[2].map((x, n) => x - keys[i + 1].position[n]);
    });
  }

  function buildFromAngles() {
    const angles = ui.savedAngles.filter((_, i) => pickedAngles.has(i) || !pickedAngles.size);
    if (angles.length < 2) return;
    ctx.edit((s) => {
      const d = s.meta.duration;
      s.camera.keyframes = angles.map((a, i) => ({
        t: ctx.snap((d * i) / (angles.length - 1)), position: a.position.slice(), target: a.target.slice(), fov: a.fov, roll: a.roll,
        interp: 'bezier', ease: 'smooth',
      }));
    });
    ui.set('camKey', 0);
  }

  const scrubbing = () => !!document.querySelector('#inspector .num.scrub');
  let lastSig = '';

  return makePanel({
    sig: () => {
      if (scrubbing()) return lastSig;
      const k = kf()[sel()];
      const next = kf()[sel() + 1];
      return lastSig = [kf().length, sel(), duplicateTime(sel()) !== null, k.interp, !!(k.tangentOut || next?.tangentIn), ui.view, ui.fly, lensUnit, ui.savedAngles.map((a) => a.name).join(), ctx.seq.camera.dof.enabled, ctx.seq.camera.dof.focusDistance === null, ui.mode, ui.viewKind, ctx.seq.camera.targetTrack.length > 0, ctx.seq.camera.follow?.id ?? '', ctx.seq.scene.groups.length + ctx.seq.scene.primitives.length, ctx.engine.getParts().length, ctx.seq.camera.baked?.count ?? 0, ctx.seq.camera.baked?.name ?? '', ctx.seq.camera.exchange.sensorHeight, bc()?.state.notice, !!bc()?.state.pending, bc()?.state.offerDuration, exportFormat].join('|');
    },
    build(b) {
      const keys = kf();
      const i = sel();
      const k = keys[i];
      const next = keys[i + 1];
      let cur = i;
      const key = (fn, ck) => (v) => ctx.edit((s) => fn(s.camera.keyframes[i], v), `cam.${i}.${ck}`);

      const view = h('div', null,
        h('p', { class: 'hint' }, 'Choose the view in the viewport corner (keys 1-8). Perspective is the free orbit camera; Camera is the shot camera that exports.'),
        row('Fly mode', b.add(toggle({ id: 'toggle-fly', value: ui.fly, label: 'WASD, Q/E, Shift', onChange: (v) => ui.set('fly', v) }), () => ui.fly)),
        h('div', { class: 'btnrow' },
          button('Match free to shot', () => { ctx.setView('perspective'); ctx.viewport.matchShot(); }, { id: 'cam-match', title: 'Place the free camera at the shot camera pose' }),
          button('Frame view', () => ctx.viewport.frameView(), { id: 'cam-frame-logo', title: 'Frame the logo in the current view' }),
          button('Frame path', () => { ctx.setView('perspective'); ctx.viewport.framePath(); }, { id: 'cam-frame-path', title: 'Pull the free camera back to see the whole camera path' })));

      const followId = ctx.seq.camera.follow?.id || '';
      const objects = [{ value: '', label: 'None' }, ...[...ctx.seq.scene.groups, ...ctx.seq.scene.primitives].map((o) => ({ value: o.id, label: nameOf(ctx.seq, o.id) })),
        ...ctx.engine.getParts().map((p) => ({ value: p.id, label: nameOf(ctx.seq, p.id, () => p.name) }))];
      if (followId && !objects.some((o) => o.value === followId)) objects.push({ value: followId, label: `${followId} (missing)` });
      const targetNow = () => ctx.engine.shotPose(ui.time).target;
      const keyedTarget = () => !!ctx.seq.camera.targetTrack.length;
      const targetKey = keyButton({
        state: () => keyState(ctx.seq, CAMERA_TARGET_ROW, ctx.snap(ui.time), ctx.eps()),
        toggle: () => { const now = ctx.engine.shotPose(ui.time).target; ctx.edit((s) => toggleTargetKey(s, ctx.snap(ui.time), ctx.eps(), now)); },
        title: 'Key the camera target at the playhead (independent of the camera position keys)',
      });
      targetKey.el.id = 'cam-target-key';
      b.add(targetKey, () => 0);
      const targetBody = h('div', null,
        row('Position', b.add(vec3Field({ step: 0.1, onInput: (v) => ctx.edit((s) => { if (s.camera.follow?.id) s.camera.follow.offset = v.map((x, n) => x - (targetNow()[n] - (ctx.seq.camera.follow.offset[n] || 0))); else writeTarget(s, ctx.snap(ui.time), v, ctx.eps()); }, 'cam.target') }), targetNow), targetKey),
        row('Follow object', selectField({ id: 'cam-follow', options: objects, value: followId, onChange: (v) => ctx.edit((s) => { s.camera.follow = v ? { id: v, offset: [0, 0, 0] } : null; }) })),
        followId ? row('Offset', b.add(vec3Field({ step: 0.1, onInput: (v) => ctx.edit((s) => { if (s.camera.follow) s.camera.follow.offset = v; }, 'cam.followoffset') }), () => ctx.seq.camera.follow?.offset || [0, 0, 0])) : null,
        h('div', { class: 'btnrow' },
          button('Select target', () => { ui.set('gizmo', { kind: 'camTarget', index: -1 }); }, { id: 'cam-target-select', title: 'Select the target null in the viewport to move it with the gizmo' }),
          keyedTarget() ? button('Unkey target', () => ctx.edit((s) => { const v = ctx.engine.shotPose(ui.time).target; s.camera.targetTrack = []; for (const k of s.camera.keyframes) k.target = v.slice(); }), { id: 'cam-target-unkey', title: 'Remove the target keys and hold the target where it is now' }) : null),
        h('p', { class: 'hint' }, followId ? 'The target follows the object at every frame; dragging the null changes the offset.' : keyedTarget() ? 'The target has its own keys; the camera keys no longer move it.' : 'Move the null in the Perspective or axis views. Key it to animate the target on its own.'));

      const list = h('div', { class: 'list', id: 'cam-keys' }, keys.map((kk, n) => h('div', { class: `li${n === i ? ' on' : ''}`, 'data-key': n, onClick: () => selectKey(n) },
        h('span', { class: 'mono dim' }, String(n + 1).padStart(2, '0')),
        h('span', { class: 'mono' }, `${kk.t.toFixed(2)}s`),
        h('span', { class: 'grow' }, `${kk.fov.toFixed(0)} deg`),
        h('span', { class: 'tag' }, kk.interp))));
      const keyActions = h('div', { class: 'btnrow' },
        button('Set key from view', setKeyFromView, { id: 'cam-set-key', cls: 'primary', title: 'Add or update a key at the playhead from the free camera (K)' }),
        button('Duplicate', duplicateKey, { id: 'cam-dup', disabled: duplicateTime(i) === null, title: 'Copy this key to the nearest free frame after it' }),
        button('Delete', deleteKey, { id: 'cam-del', disabled: keys.length < 2 }));

      const fovCtl = lensUnit === 'fov'
        ? numberField({ min: 4, max: 140, step: 0.5, decimals: 1, def: 32, unit: 'deg', onInput: key((kk, v) => { kk.fov = v; }, 'fov') })
        : numberField({ min: 8, max: 400, step: 1, decimals: 0, def: 50, unit: 'mm', onInput: key((kk, v) => { kk.fov = mmToFov(v); }, 'fov') });
      const detail = h('div', null,
        row('Time', b.add(numberField({
          min: 0, max: ctx.seq.meta.duration, step: 0.05, decimals: 3, unit: 's',
          onInput: (v) => {
            const wasKey = ui.key?.row === 'cam' && ui.key.index === cur;
            ctx.edit((s) => { cur = moveKey(s, 'cam', cur, ctx.snap(v), ctx.eps()); }, 'cam.t');
            ui.set('camKey', cur);
            if (wasKey) ui.set('key', { row: 'cam', index: cur, t: kf()[cur].t });
          },
          onCommit: () => ctx.refreshPanels(),
        }), () => kf()[sel()].t)),
        row('Position', b.add(vec3Field({ step: 0.1, onInput: key((kk, v) => { kk.position = v; }, 'pos') }), () => kf()[sel()].position)),
        keyedTarget() || followId ? null : row('Target', b.add(vec3Field({ step: 0.1, onInput: key((kk, v) => { kk.target = v; }, 'tgt') }), () => kf()[sel()].target)),
        row(lensUnit === 'fov' ? 'Field of view' : 'Focal length', b.add(fovCtl, () => (lensUnit === 'fov' ? kf()[sel()].fov : fovToMm(kf()[sel()].fov)))),
        row('Lens units', selectField({ options: [{ value: 'fov', label: 'FOV (deg)' }, { value: 'mm', label: `Focal length (mm, ${sensor()} mm sensor height)` }], value: lensUnit, onChange: (v) => { lensUnit = v; ctx.refreshPanels(true); } })),
        row('Roll', b.add(numberField({ min: -180, max: 180, step: 0.5, decimals: 1, def: 0, unit: 'deg', onInput: key((kk, v) => { kk.roll = v; }, 'roll') }), () => kf()[sel()].roll)));

      const manual = !!(k.tangentOut || next?.tangentIn);
      const segment = next ? h('div', null,
        row('Path', b.add(segmented({ id: 'cam-interp', options: [{ value: 'linear', label: 'Linear' }, { value: 'bezier', label: 'Bezier' }], value: k.interp, onChange: key((kk, v) => { kk.interp = v; }, 'interp') }), () => kf()[sel()].interp)),
        h('div', { class: 'curve-row' }, h('label', { class: 'lbl dim' }, 'Easing'), b.add(createCurveEditor({
          id: 'cam-ease',
          progress: () => (ui.time >= kf()[sel()].t && kf()[sel() + 1] && ui.time <= kf()[sel() + 1].t ? (ui.time - kf()[sel()].t) / (kf()[sel() + 1].t - kf()[sel()].t) : null),
          onInput: (v, gesture) => ctx.edit((s) => { s.camera.keyframes[i].ease = v ?? 'linear'; }, gesture || `cam.${i}.ease`),
        }), () => kf()[sel()].ease).el),
        k.interp === 'bezier' ? row('Tangents', segmented({ id: 'cam-tangents', options: [{ value: 'auto', label: 'Auto' }, { value: 'manual', label: 'Manual' }], value: manual ? 'manual' : 'auto', onChange: (v) => setSegmentTangents(i, v === 'manual') })) : null,
        k.interp === 'bezier' && manual ? h('p', { class: 'hint' }, 'Drag the tangent handles in the Free view.') : null)
        : h('p', { class: 'hint' }, 'The last key has no outgoing segment.');

      const angles = h('div', null,
        h('div', { class: 'btnrow' },
          button('Save current view', () => {
            const pose = viewPose();
            if (!pose) return;
            ui.savedAngles.push({ name: `Angle ${ui.savedAngles.length + 1}`, ...pose });
            ui.touch('savedAngles');
            ctx.refreshPanels();
          }, { id: 'angle-save' }),
          button('Build path from angles', buildFromAngles, { id: 'angle-build', title: 'Replace the camera keys with the checked angles (all if none checked), spaced evenly over the duration' })),
        h('div', { class: 'list', id: 'angles' }, ui.savedAngles.map((a, n) => h('div', { class: 'li' },
          h('input', { type: 'checkbox', checked: pickedAngles.has(n), 'aria-label': `Use ${a.name}`, onChange: (e) => { e.target.checked ? pickedAngles.add(n) : pickedAngles.delete(n); } }),
          h('input', { class: 'name', value: a.name, 'aria-label': 'Angle name', onChange: (e) => { a.name = e.target.value; ui.touch('savedAngles'); } }),
          button('Go', () => { ctx.setView('free'); ctx.viewport.setFreePose(a); }, { title: 'Jump the free camera to this angle' }),
          button('Set', () => { const pose = viewPose(); if (!pose) return; Object.assign(a, pose); ui.touch('savedAngles'); }, { title: 'Overwrite with the current free view' }),
          button('x', () => { ui.savedAngles.splice(n, 1); pickedAngles.clear(); ui.touch('savedAngles'); ctx.refreshPanels(); }, { title: 'Delete angle' })))));

      const sh = ctx.seq.camera.shake;
      const shake = h('div', null, [['amount', 'Position', 0, 1, 0.001, 3], ['rotation', 'Rotation', 0, 4, 0.01, 2], ['frequency', 'Frequency', 0.05, 8, 0.05, 2], ['seed', 'Seed', 0, 999, 1, 0]].map(([p, label, min, max, step, decimals]) =>
        row(label, b.add(slider({ min, max, step, decimals, value: sh[p], def: p === 'seed' ? 7 : 0, onInput: (v) => ctx.edit((s) => { s.camera.shake[p] = v; }, `shake.${p}`) }), () => ctx.seq.camera.shake[p]))));

      const dof = ctx.seq.camera.dof;
      const dofBody = h('div', null,
        row('Enabled', b.add(toggle({ id: 'toggle-dof', value: dof.enabled, onChange: (v) => ctx.edit((s) => { s.camera.dof.enabled = v; }) }), () => ctx.seq.camera.dof.enabled)),
        row('Auto focus', b.add(toggle({ value: dof.focusDistance === null, label: 'Focus on target', onChange: (v) => ctx.edit((s) => { s.camera.dof.focusDistance = v ? null : 14; }) }), () => ctx.seq.camera.dof.focusDistance === null)),
        dof.focusDistance === null ? null : row('Focus distance', b.add(numberField({ min: 0.1, max: 400, step: 0.1, decimals: 2, onInput: (v) => ctx.edit((s) => { s.camera.dof.focusDistance = v; }, 'dof.focus') }), () => ctx.seq.camera.dof.focusDistance)),
        row('Aperture', b.add(slider({ min: 0, max: 0.6, step: 0.005, decimals: 3, def: 0.05, value: dof.aperture, onInput: (v) => ctx.edit((s) => { s.camera.dof.aperture = v; }, 'dof.aperture') }), () => ctx.seq.camera.dof.aperture)),
        h('p', { class: 'hint' }, 'Depth of field appears in exports with 2 or more samples, not in the live preview.'));

      const x = ctx.seq.camera.exchange;
      const baked = ctx.seq.camera.baked;
      const st = bc()?.state || {};
      const fileInput = h('input', { type: 'file', id: 'cam-import-file', accept: '.glb,.gltf', hidden: true, onChange: (e) => { const f = e.target.files[0]; e.target.value = ''; if (f) bc().importFile(f); } });
      const first = baked ? { fov: baked.fov[0] } : kf()[0];
      const exchange = h('div', null,
        h('p', { class: 'hint' }, 'Move one camera between this app, Blender and the Fireworks app. The file is glTF (Y up, metres). Blender converts its own axes. Animation is written for every frame.'),
        row('1 unit =', b.add(numberField({ min: 1e-6, max: 1e6, step: 0.1, decimals: 4, def: 1, unit: 'm', title: 'Scene scale: how many metres one world unit of this app is', onInput: (v) => ctx.edit((s) => { s.camera.exchange.metresPerUnit = v; }, 'cam.xscale') }), () => ctx.seq.camera.exchange.metresPerUnit)),
        row('Origin', b.add(vec3Field({ step: 1, onInput: (v) => ctx.edit((s) => { s.camera.exchange.originMetres = v; }, 'cam.xorigin') }), () => ctx.seq.camera.exchange.originMetres), null, 'Where this app\'s (0, 0, 0) sits in the other program, in metres'),
        row('Sensor height', b.add(numberField({ min: 1, max: 200, step: 0.25, decimals: 2, def: 20.25, unit: 'mm', title: 'Focal length = sensor height / 2 / tan(fov / 2). 20.25 mm matches the Fireworks app and the Blender scripts.', onInput: (v) => ctx.edit((s) => { s.camera.exchange.sensorHeight = v; }, 'cam.xsensor') }), () => ctx.seq.camera.exchange.sensorHeight)),
        h('p', { class: 'hint', id: 'cam-lens-info' }, `Now: ${fovToMm(first.fov).toFixed(1)} mm focal length on a ${x.sensorHeight} mm sensor height (${first.fov.toFixed(2)} deg vertical). The sensor fit is vertical, so the field of view stays the same for 16:9, 1:1 and 9:16.`),
        row('Format', selectField({ id: 'cam-export-format', options: [{ value: 'glb', label: '.glb (binary)' }, { value: 'gltf', label: '.gltf (embedded)' }], value: exportFormat, onChange: (v) => { exportFormat = v; } })),
        h('div', { class: 'btnrow' },
          button('Export camera', () => bc().exportCamera(exportFormat), { id: 'cam-export', cls: 'primary', title: 'Save the shot camera, with its animation, as glTF' }),
          button('Import camera (glTF)', () => fileInput.click(), { id: 'cam-import', title: 'Use the camera of a .glb or .gltf file as the shot camera' }),
          fileInput),
        h('div', { class: 'btnrow' },
          button('Download Blender script', () => bc().downloadScript('import_camera.py'), { id: 'cam-script-import', title: 'import_camera.py: run it in Blender (Scripting tab) to load the exported camera' }),
          button('Blender export script', () => bc().downloadScript('export_camera.py'), { id: 'cam-script-export', title: 'export_camera.py: run it in Blender to save the active camera for this app' })),
        st.pending ? h('div', { class: 'btnrow', id: 'cam-pick' },
          selectField({ id: 'cam-pick-select', options: st.pending.cameras.map((c) => ({ value: String(c.node), label: c.name })), value: String(st.pending.cameras[0].node), onChange: (v) => { st.pickNode = Number(v); } }),
          button('Use this camera', () => bc().choose(st.pickNode ?? st.pending.cameras[0].node), { id: 'cam-pick-use', cls: 'primary' }),
          button('Cancel', () => bc().cancelPending())) : null,
        st.notice ? h('p', { class: 'hint', id: 'cam-notice' }, st.notice) : null,
        st.offerDuration ? h('div', { class: 'btnrow' }, button(`Set shot length to ${st.offerDuration.toFixed(2)} s`, () => bc().setShotLength(), { id: 'cam-set-length' })) : null);
      const bakedBody = baked ? h('div', null,
        h('p', { class: 'hint', id: 'cam-baked-info' }, `Imported camera (${baked.count} frames) "${baked.name}", ${baked.fps} fps, ${(baked.count / baked.fps).toFixed(2)} s. It plays back exactly. The camera keys and the target are not used.`),
        h('div', { class: 'btnrow' },
          button('Convert to keys', () => bc().convertToKeys(), { id: 'cam-baked-keys', title: 'Replace it with about 30 camera keys (close, not frame exact)' }),
          button('Clear', () => bc().clear(), { id: 'cam-baked-clear', title: 'Remove the imported camera; the shot camera holds its first pose' }))) : null;

      return [
        section('View', view, { id: 'cam-view' }),
        baked ? section(`Imported camera (${baked.count} frames)`, bakedBody, { id: 'cam-baked' }) : null,
        baked ? null : section('Target', targetBody, { id: 'cam-target' }),
        baked ? null : section('Keyframes', [list, keyActions], { id: 'cam-keys-sec' }),
        baked ? null : section(`Key ${i + 1}`, detail, { id: 'cam-detail' }),
        baked ? null : section('Segment to next key', segment, { id: 'cam-seg' }),
        section('Blender camera (glTF)', exchange, { id: 'cam-blender', open: false }),
        section('Saved angles', angles, { id: 'cam-angles', open: false }),
        section('Shake', shake, { id: 'cam-shake', open: false }),
        section('Depth of field', dofBody, { id: 'cam-dof', open: false }),
      ];
    },
  });
}
