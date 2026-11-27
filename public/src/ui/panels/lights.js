import { h } from '../dom.js';
import { button, colorField, numberField, row, section, selectField, slider, toggle, vec3Field } from '../controls.js';
import { makePanel, animated } from '../panel.js';
import { ui } from '../session.js';
import { LIGHT_RIGS, NEW_LIGHT, completeLight } from '../light-rigs.js';
import { writeValue, valueAt, sanitizeLightId, FILL_LIGHT_TYPES } from '../tracks-model.js';
import { areaFrame, aimFromRotation, rotationFromQuaternion, overflowDiscs } from '../../lights.js';
import { DISC_MAX } from '../../materials.js';
import { GOBO_DEFAULT, VOLUMETRIC_DEFAULT } from '../../schema.js';
import { GOBO_PATTERNS } from '../../gobos.js';
import { readImageFile } from '../image-file.js';

const TYPES = ['area', 'spot', 'point', 'directional', 'sky', 'ambient'];
const TYPE_LABELS = { area: 'area', spot: 'spot', point: 'point', directional: 'directional', sky: 'sky (hemisphere)', ambient: 'ambient (flat fill)' };
const BEAM_TYPES = new Set(['spot', 'point', 'directional']);
const SHAPES = [{ value: 'rect', label: 'Rectangle' }, { value: 'disc', label: 'Disc' }];
const AIMS = [{ value: 'rotation', label: 'Rotation (free)' }, { value: 'target', label: 'Aim at target' }];
const MIN_SIDE = 0.05;
const r4 = (x) => +x.toFixed(4);
const unique = (base, ids) => { let n = 1, id = base; while (ids.includes(id)) id = `${base}-${++n}`; return id; };

export function createLightsPanel(ctx) {
  const lights = () => ctx.seq.lights;
  const current = () => lights().find((l) => l.id === ui.light) || null;

  function select(id) {
    ui.set('light', id);
    ui.set('gizmo', id && !FILL_LIGHT_TYPES.has(lights().find((l) => l.id === id)?.type) ? { kind: 'lightPos', id } : null);
  }

  function addLight(type) {
    const id = unique(type, lights().map((l) => l.id));
    ctx.edit((s) => { s.lights.push(completeLight({ id, ...NEW_LIGHT[type] })); });
    select(id);
  }

  function duplicate() {
    const l = current();
    if (!l) return;
    const id = unique(l.id.replace(/-\d+$/, ''), lights().map((x) => x.id));
    ctx.edit((s) => { s.lights.push({ ...structuredClone(l), id }); });
    select(id);
  }

  function remove() {
    const l = current();
    if (!l) return;
    ctx.edit((s) => { s.lights = s.lights.filter((x) => x.id !== l.id); });
    select(null);
  }

  function applyRig(rig) {
    const k = ctx.seq.logo.fitWidth / 10;
    ctx.edit((s) => {
      s.lights = rig.lights.map((l) => completeLight({
        ...l, position: l.position.map((x) => x * k), ...(l.size ? { size: l.size.map((x) => x * k) } : {}),
      }));
    });
    select(null);
  }

  const sweep = { start: 1, end: 4, intensity: 26 };
  function addSweep() {
    const id = unique('sweep', lights().map((l) => l.id));
    const x = ctx.seq.logo.fitWidth * 1.3;
    const s0 = Math.min(sweep.start, sweep.end - 0.1), s1 = Math.max(sweep.end, sweep.start + 0.1);
    ctx.edit((s) => {
      s.lights.push(completeLight({
        id, type: 'area', color: '#fff1d6', intensity: 0, position: [-x, 1, 11], size: [2.2, 9],
        tracks: {
          position: [{ t: s0, v: [-x, 1, 11], interp: 'smooth' }, { t: s1, v: [x, 1, 11] }],
          intensity: [{ t: s0, v: 0, interp: 'smooth' }, { t: (s0 + s1) / 2, v: sweep.intensity, interp: 'smooth' }, { t: s1, v: 0 }],
        },
      }));
    });
    select(id);
  }

  const light = (s, id) => s.lights.find((q) => q.id === id);
  /** Keep proportion between width and height while typing in one of them. */
  const link = { on: false };

  /**
   * Switch an area light between 'rotation' and 'target' mode without changing where it faces at the playhead. To rotation: the
   * rotation is read from the current facing. To target: the target goes the old distance (at least 1) in front of the light.
   * Keys of the mode switched to are dropped, since they no longer describe the light.
   */
  function setAim(l, mode) {
    if (mode === (l.aim === 'rotation' ? 'rotation' : 'target')) return;
    const f = areaFrame(l, ui.time);
    const rot = rotationFromQuaternion(f.quaternion);
    const tgt = valueAt(ctx.seq, `light:${l.id}:target`, ui.time);
    const dist = Math.max(1, Math.hypot(...tgt.map((v, i) => v - f.position[i])));
    ctx.edit((s) => {
      const x = light(s, l.id);
      x.aim = mode;
      if (mode === 'rotation') { x.rotation = rot; delete x.tracks?.rotation; } else { x.target = aimFromRotation(f.position, rot, dist); delete x.tracks?.target; }
    });
  }

  /** The rows only an area light has: shape, width and height with a link switch, aim mode with rotation or target, visible in render. */
  function areaRows(l, b, id, edit, prop) {
    const rows = [];
    rows.push(row('Shape', b.add(selectField({ id: 'area-shape', options: SHAPES, value: l.shape || 'rect', onChange: edit((x, v) => { x.shape = v; }, 'shape') }), () => current()?.shape || 'rect'), null, 'A disc is an ellipse with the same width and height; it is a circle when they are equal'));
    const cur = () => valueAt(ctx.seq, id('size'), ui.time);
    const field = (i) => numberField({ min: MIN_SIDE, step: 0.1, decimals: 2, def: [4, 3][i], onInput: (x) => change(i, x) });
    const fields = [field(0), field(1)];
    function change(i, x) {
      const now = cur(), next = now.slice();
      next[i] = x;
      if (link.on && now[i] > 1e-6) { next[1 - i] = Math.max(MIN_SIDE, now[1 - i] * (x / now[i])); fields[1 - i].set(next[1 - i]); }
      prop('size', next.map(r4));
    }
    const sizeCtl = { el: fields[0].el, set(v) { fields[0].set(v[0]); fields[1].set(v[1]); } };
    rows.push(row('Width', fields[0], animated(ctx, b, id('size'), sizeCtl), 'Width and height share one key'));
    rows.push(row('Height', fields[1]));
    rows.push(row('Link', b.add(toggle({ id: 'area-link', value: link.on, label: 'Keep proportion', onChange: (v) => { link.on = v; } }), () => link.on)));
    const posCtl = vec3Field({ step: 0.1, onInput: (v) => prop('position', v) });
    rows.push(row('Position', posCtl, animated(ctx, b, id('position'), posCtl)));
    rows.push(row('Aim', b.add(selectField({ id: 'area-aim', options: AIMS, value: l.aim === 'rotation' ? 'rotation' : 'target', onChange: (v) => setAim(current(), v) }), () => (current()?.aim === 'rotation' ? 'rotation' : 'target')), null, 'Rotation turns the light freely. Aim at target always faces a point.'));
    if (l.aim === 'rotation') {
      const rotCtl = vec3Field({ step: 1, decimals: 1, onInput: (v) => prop('rotation', v) });
      rows.push(row('Rotation', rotCtl, animated(ctx, b, id('rotation'), rotCtl), 'Degrees. At 0, 0, 0 the light shines along -Z (towards the back of the scene)'));
    } else {
      const tgtCtl = vec3Field({ step: 0.1, onInput: (v) => prop('target', v) });
      rows.push(row('Target', tgtCtl, animated(ctx, b, id('target'), tgtCtl)));
    }
    rows.push(row('Render', b.add(toggle({ id: 'area-visible', value: !!l.visibleInRender, label: 'Visible in render', onChange: edit((x, v) => { x.visibleInRender = v; }, 'visible'), title: 'Draw the light plane as a glowing surface in renders and exports' }), () => !!current()?.visibleInRender)));
    rows.push(h('p', { class: 'hint' }, 'Drag the dots on the edge of the light in the viewport to change its size. Shift keeps the proportion, Alt scales from the centre.'));
    if (ui.mode === 'sequence' && ui.viewKind === 'camera') rows.push(h('p', { class: 'hint', id: 'area-camera-view-hint' }, 'Switch to Perspective to see and drag the light.'));
    return rows;
  }

  function goboSection(l, b, id, edit, prop) {
    const g = { ...GOBO_DEFAULT, enabled: false, ...(l.gobo || {}) };
    const gset = (key) => (v) => ctx.edit((s) => { const x = light(s, l.id); x.gobo = { ...GOBO_DEFAULT, ...(x.gobo || {}) }; x.gobo[key] = v; }, `light.${l.id}.gobo.${key}`);
    const file = h('input', { type: 'file', id: 'gobo-input', accept: 'image/png,image/jpeg', class: 'visually-hidden', onChange: async (ev) => {
      const f = ev.target.files[0];
      ev.target.value = '';
      if (!f) return;
      try {
        const img = await readImageFile(f, { maxSide: 1536, maxBytes: 1_500_000 });
        ctx.edit((s) => { const x = light(s, l.id); x.gobo = { ...GOBO_DEFAULT, ...(x.gobo || {}), enabled: true, pattern: 'image', imageUrl: img.dataUrl, imageName: f.name }; });
      } catch (err) { ctx.toast(err.message); }
    } });
    const rot = slider({ min: -360, max: 360, step: 1, decimals: 0, def: 0, onInput: (v) => prop('goboRotation', v) });
    const rows = [
      row('Gobo', b.add(toggle({ id: 'toggle-gobo', value: g.enabled, label: 'Project a pattern', onChange: (v) => gset('enabled')(v) }), () => current()?.gobo?.enabled)),
    ];
    if (g.enabled) {
      rows.push(
        row('Pattern', b.add(selectField({ id: 'gobo-pattern', options: [...Object.entries(GOBO_PATTERNS).map(([v, p]) => ({ value: v, label: p.label })), { value: 'image', label: 'Upload image' }], value: g.pattern, onChange: (v) => { if (v === 'image' && !g.imageUrl) file.click(); else gset('pattern')(v); } }), () => current()?.gobo?.pattern)),
      );
      if (g.pattern === 'image') rows.push(button(g.imageUrl ? `Image: ${g.imageName}` : 'Choose PNG / JPG', () => file.click(), { id: 'gobo-upload' }), file);
      rows.push(
        row('Scale', b.add(slider({ min: 0.2, max: 4, step: 0.01, def: 1, onInput: gset('scale') }), () => current()?.gobo?.scale)),
        row('Rotation', rot, animated(ctx, b, id('goboRotation'), rot)),
        row('Softness', b.add(slider({ min: 0, max: 1, step: 0.01, def: 0.15, onInput: gset('softness') }), () => current()?.gobo?.softness)),
        h('p', { class: 'hint' }, 'Key the rotation to drift the pattern. Patterns are generated in code; uploads are embedded in the project.'));
    }
    return section('Gobo', rows, { id: 'light-gobo' });
  }

  function volumetricSection(l, b, id, prop) {
    const v = { ...VOLUMETRIC_DEFAULT, enabled: false, ...(l.volumetric || {}) };
    const vset = (key) => (val) => ctx.edit((s) => { const x = light(s, l.id); x.volumetric = { ...VOLUMETRIC_DEFAULT, ...(x.volumetric || {}) }; x.volumetric[key] = val; }, `light.${l.id}.vol.${key}`);
    const cur = (key) => () => current()?.volumetric?.[key];
    /** A keyable beam parameter: slider at the playhead plus its keyframe diamond (track `vol<Name>`). */
    const keyed = (label, track, o, title) => {
      const ctl = slider({ ...o, onInput: (val) => prop(track, val) });
      return row(label, ctl, animated(ctx, b, id(track), ctl), title);
    };
    const rows = [row('Beam', b.add(toggle({ id: 'toggle-volumetric', value: v.enabled, label: 'Visible light beam', onChange: (val) => vset('enabled')(val) }), cur('enabled')))];
    if (v.enabled) {
      rows.push(
        keyed('Density', 'volDensity', { min: 0, max: 3, step: 0.01, def: 0.5 }),
        keyed('Falloff', 'volFalloff', { min: 0, max: 1, step: 0.01, def: 0.5 }, '0 = even beam, 1 = fades with distance'),
        keyed('Forward scatter', 'volAnisotropy', { min: 0, max: 0.9, step: 0.01, def: 0.45 }, 'Brighter when looking towards the light'),
        l.type !== 'point' ? row('Logo shadow', b.add(toggle({ value: v.occlude, label: 'Logo blocks the beam', onChange: vset('occlude') }), cur('occlude'))) : null,
        keyed('Dust', 'volDust', { min: 0, max: 1, step: 0.01, def: 0.5 }),
        keyed('Dust size', 'volDustSize', { min: 0.2, max: 4, step: 0.05, def: 1 }),
        keyed('Dust speed', 'volDustSpeed', { min: 0, max: 3, step: 0.05, def: 0.5 }, 'Keyed speed is integrated, so the dust never jumps'),
        h('p', { class: 'hint' }, l.type === 'point' ? 'Point beams are not shadowed by the logo.' : 'Beams add light over transparency, like glow.'));
    }
    return section('Volumetric', rows, { id: 'light-volumetric' });
  }

  function hazeSection(b) {
    return section('Haze', [
      (() => {
        const haze = slider({ min: 0, max: 1, step: 0.01, def: 0, onInput: (v) => ctx.setProp('env:haze', v) });
        return row('Global haze', haze, animated(ctx, b, 'env:haze', haze), 'Thickens every volumetric beam');
      })(),
      h('p', { class: 'hint' }, 'Only lights with a visible beam are affected.'),
    ], { id: 'light-haze', open: false });
  }

  return makePanel({
    sig: () => {
      const l = current();
      return [lights().map((x) => `${x.id}:${x.type}:${x.enabled === false}`).join(), ui.light, l?.castShadow, l?.gobo?.enabled, l?.gobo?.pattern, l?.gobo?.imageName, l?.volumetric?.enabled, l?.shape, l?.aim, l?.visibleInRender, ctx.seq.meta.duration, overflowDiscs(lights()).map((d) => d.id).join(), ui.mode === 'sequence' && ui.viewKind === 'camera'].join('|');
    },
    build(b) {
      const l = current();
      const rigs = h('div', { class: 'chips' }, LIGHT_RIGS.map((r) => h('button', { class: 'chip', type: 'button', 'data-rig': r.id, title: r.description, onClick: () => applyRig(r) }, r.name)));

      const list = h('div', { class: 'list', id: 'light-list' }, lights().map((x) => h('div', { class: `li${x.id === ui.light ? ' on' : ''}`, 'data-light': x.id, onClick: () => select(x.id) },
        h('input', { type: 'checkbox', checked: x.enabled !== false, title: 'Enabled', 'aria-label': `Enable ${x.id}`, onClick: (e) => e.stopPropagation(), onChange: (e) => ctx.edit((s) => { s.lights.find((q) => q.id === x.id).enabled = e.target.checked; }) }),
        h('span', { class: 'grow' }, x.id), h('span', { class: 'tag' }, x.type))));
      const addType = selectField({ options: TYPES.map((v) => ({ value: v, label: TYPE_LABELS[v] })), value: 'area', id: 'light-type' });
      const actions = h('div', { class: 'btnrow' },
        addType.el,
        button('Add', () => addLight(addType.get()), { id: 'light-add', cls: 'primary' }),
        button('Duplicate', duplicate, { disabled: !l }),
        button('Remove', remove, { id: 'light-remove', disabled: !l }));

      const sw = h('div', null,
        row('Start', numberField({ value: sweep.start, min: 0, step: 0.1, unit: 's', onInput: (v) => { sweep.start = v; } })),
        row('End', numberField({ value: sweep.end, min: 0, step: 0.1, unit: 's', onInput: (v) => { sweep.end = v; } })),
        row('Intensity', numberField({ value: sweep.intensity, min: 0, step: 1, decimals: 0, onInput: (v) => { sweep.intensity = v; } })),
        button('Add light sweep', addSweep, { id: 'light-sweep', title: 'Animated strip light passing across the logo over the chosen time range' }));

      const over = overflowDiscs(lights());
      const sections = [
        section('Rigs', rigs, { id: 'light-rigs' }),
        section('Lights', [list, actions, over.length ? h('p', { class: 'hint warn', id: 'light-disc-overflow' }, `Only ${DISC_MAX} disc lights are lit as discs. ${over.map((d) => d.id).join(', ')} ${over.length > 1 ? 'are' : 'is'} lit as a rectangle of the same area.`) : null], { id: 'light-list-sec' }),
      ];
      if (l) {
        const id = (p) => `light:${l.id}:${p}`;
        const edit = (fn, ck) => (v) => ctx.edit((s) => fn(s.lights.find((q) => q.id === l.id), v), `light.${l.id}.${ck}`);
        const eps = ctx.eps();
        const prop = (p, v) => ctx.edit((s) => writeValue(s, id(p), ctx.snap(ui.time), v, eps), `light.${l.id}.${p}`);
        const name = h('input', { class: 'text', id: 'light-name', value: l.id, 'aria-label': 'Light name', onChange: (e) => {
          const nid = sanitizeLightId(e.target.value);
          if (!nid || lights().some((q) => q.id === nid)) { e.target.value = l.id; return; }
          ctx.edit((s) => { s.lights.find((q) => q.id === l.id).id = nid; });
          ui.set('light', nid);
          ui.set('gizmo', FILL_LIGHT_TYPES.has(l.type) ? null : { kind: 'lightPos', id: nid });
        } });
        const rows = [
          row('Name', name),
          row('Type', b.add(selectField({ options: TYPES.map((v) => ({ value: v, label: TYPE_LABELS[v] })), value: l.type, onChange: edit((x, v) => { x.type = v; for (const k of ['angle', 'penumbra', 'size', 'groundColor']) if (NEW_LIGHT[v][k] !== undefined && x[k] === undefined) x[k] = NEW_LIGHT[v][k]; }, 'type') }), () => current()?.type)),
        ];
        const colorCtl = colorField({ onInput: (v) => prop('color', v) });
        const colorKey = animated(ctx, b, id('color'), colorCtl);
        const intensityCtl = slider({ min: 0, max: { area: 200, directional: 20, sky: 10, ambient: 10 }[l.type] ?? 3000, step: FILL_LIGHT_TYPES.has(l.type) ? 0.05 : l.type === 'area' || l.type === 'directional' ? 0.1 : 1, decimals: FILL_LIGHT_TYPES.has(l.type) ? 2 : l.type === 'spot' || l.type === 'point' ? 0 : 1, onInput: (v) => prop('intensity', v) });
        const intensityKey = animated(ctx, b, id('intensity'), intensityCtl);
        rows.push(row(l.type === 'sky' ? 'Sky colour' : 'Colour', colorCtl, colorKey));
        if (l.type === 'sky') {
          const gCtl = colorField({ onInput: (v) => prop('groundColor', v) });
          rows.push(row('Ground colour', gCtl, animated(ctx, b, id('groundColor'), gCtl)));
        }
        rows.push(row('Intensity', intensityCtl, intensityKey));
        if (l.type === 'area') rows.push(...areaRows(l, b, id, edit, prop));
        else if (!FILL_LIGHT_TYPES.has(l.type)) {
          const posCtl = vec3Field({ step: 0.1, onInput: (v) => prop('position', v) });
          rows.push(row('Position', posCtl, animated(ctx, b, id('position'), posCtl)));
        } else rows.push(h('p', { class: 'hint' }, l.type === 'sky' ? 'Lights every material evenly from above and below, including metals.' : 'Lights every material evenly from all sides, including metals.'));
        if (l.type !== 'point' && l.type !== 'area' && !FILL_LIGHT_TYPES.has(l.type)) {
          const tgtCtl = vec3Field({ step: 0.1, onInput: (v) => prop('target', v) });
          rows.push(row('Target', tgtCtl, animated(ctx, b, id('target'), tgtCtl)));
        }
        if (l.type === 'spot') {
          const coneCtl = slider({ min: 1, max: 80, step: 0.5, decimals: 1, def: 35, onInput: (v) => prop('angle', v) });
          rows.push(row('Cone angle', coneCtl, animated(ctx, b, id('angle'), coneCtl)));
          const penCtl = slider({ min: 0, max: 1, step: 0.01, def: 0.6, onInput: (v) => prop('penumbra', v) });
          rows.push(row('Penumbra', penCtl, animated(ctx, b, id('penumbra'), penCtl)));
        }
        if (!['area', 'sky', 'ambient'].includes(l.type)) rows.push(row('Cast shadow', b.add(toggle({ value: l.castShadow, onChange: (v) => ctx.edit((s) => { s.lights.find((q) => q.id === l.id).castShadow = v; }) }), () => current()?.castShadow)));
        sections.push(section(`Light: ${l.id}`, rows, { id: 'light-detail' }));
        if (l.type === 'spot') sections.push(goboSection(l, b, id, edit, prop));
        if (BEAM_TYPES.has(l.type)) sections.push(volumetricSection(l, b, id, prop));
      }
      sections.push(hazeSection(b));
      sections.push(section('Light sweep', sw, { id: 'light-sweep-sec', open: false }));
      return sections;
    },
  });
}
