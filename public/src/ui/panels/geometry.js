import { h } from '../dom.js';
import { button, row, section, segmented, slider, toggle } from '../controls.js';
import { makePanel } from '../panel.js';
import { ui } from '../session.js';
import { ownEntry, kindOf, nameOf } from '../../scene-graph.js';
import { overrideOf, resolveLogoParams, patchPaths, getPath } from '../../geometry-overrides.js';
import { BEVEL_PRESETS, BEVEL_DEFAULTS, getBevelPreset, presetToPoints, profileIcon, resolveBevel } from '../../bevel-profiles.js';
import { createBevelCurveEditor } from '../bevel-curve-editor.js';

const EXTRUDE = [
  ['depth', 'Extrude depth', 0.05, 6, 0.01, 2, 1.1],
  ['curveSegments', 'Curve segments', 4, 64, 1, 0, 24],
  ['creaseAngle', 'Crease angle', 0, 90, 1, 0, 48],
  ['uvScale', 'UV scale', 0.02, 1, 0.01, 2, 0.25],
];

const BEVEL = [
  ['bevelSize', 'Bevel size', 0, 0.6, 0.005, 3, 0.07],
  ['bevelThickness', 'Bevel thickness', 0, 0.6, 0.005, 3, 0.07],
  ['bevelSegments', 'Bevel segments', 0, 16, 1, 0, 6],
];

/**
 * Grid of preset buttons, each with a code-drawn cross-section of its profile: the built-ins, a tile for the current custom curve
 * (when it is the active one) and the user's saved bevels.
 * @param {string} current preset id
 * @param {(id:string)=>void} onPick
 * @param {{id:string,name:string,points:object[]}[]} mine saved user bevels
 * @param {(rec:object)=>void} onPickMine
 * @param {object[]|null} customPoints points of the active custom curve (a tile is shown while it is the active preset)
 */
function presetGrid(current, onPick, mine, onPickMine, customPoints) {
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  const tile = (attrs, title, icon, name, onClick) => h('button', { type: 'button', class: 'bevel-preset', title, ...attrs, onClick }, icon, h('span', null, name));
  const btns = BEVEL_PRESETS.map((p) => tile({ 'data-preset': p.id }, p.name, profileIcon(p.id), p.name, () => onPick(p.id)));
  const own = current === 'custom' && customPoints
    ? [tile({ 'data-preset': 'custom' }, 'Your custom curve (edit it below)', profileIcon('custom', { points: customPoints }), 'Custom', () => onPick('custom'))] : [];
  const saved = mine.map((r) => tile({ 'data-user-bevel': r.id }, r.name, profileIcon('custom', { points: r.points }), r.name, () => onPickMine(r)));
  const all = [...btns, ...own, ...saved];
  const el = h('div', { class: 'bevel-grid', id: 'bevel-presets' }, all);
  const set = (id) => {
    for (const b of all) {
      const user = b.dataset.userBevel ? mine.find((r) => r.id === b.dataset.userBevel) : null;
      b.classList.toggle('on', user ? current === 'custom' && same(user.points, customPoints) : b.dataset.preset === id);
    }
  };
  set(current);
  return { el, set };
}

/** Nested patch for a dotted field path: 'depth' -> {depth: v}, 'bevel.back.size' -> {bevel:{back:{size: v}}}. */
const patchOf = (path, v) => path.split('.').reduceRight((acc, k) => ({ [k]: acc }), v);

export function createGeometryPanel(ctx) {
  const targets = () => (ui.hasLogo ? ctx.scene.geometryTargets() : []);
  /** Settings the first target resolves to (inherited values included); the sequence default when nothing is selected. */
  const eff = () => { const t = targets(); return t.length ? resolveLogoParams(ctx.seq, t[0]) : ctx.seq.logo; };
  const bevelOf = () => ({ ...BEVEL_DEFAULTS, ...(eff().bevel || {}) });
  const overridden = (path) => targets().some((id) => getPath(overrideOf(ctx.seq, id), path) !== undefined);
  const anyOverride = () => targets().some((id) => patchPaths(overrideOf(ctx.seq, id)).length > 0);
  const setField = (path, v, key) => ctx.scene.setGeometry(patchOf(path, v), key && `${path}`);
  const setBevel = (patch, key) => ctx.scene.setGeometry({ bevel: patch }, key);
  const setBack = (patch, key) => ctx.scene.setGeometry({ bevel: { back: patch } }, key);
  const none = () => ui.hasLogo && ctx.scene.geometryNone();
  const label = () => {
    const t = targets();
    if (none()) return { text: 'Shapes', hint: 'Shapes have no extrusion settings. Their size and shape live in the Object tab.' };
    if (!t.length) return { text: 'Global', hint: 'Sequence default: applies to every object that does not override it' };
    if (t.length === 1) return { text: kindOf(ctx.seq, t[0]) === 'group' ? `Group: ${nameOf(ctx.seq, t[0], (id) => ctx.engine.partMap.get(id)?.name)}` : `Object: ${nameOf(ctx.seq, t[0], (id) => ctx.engine.partMap.get(id)?.name)}`, hint: 'Overrides apply to this selection only' };
    return { text: `${t.length} objects`, hint: 'Overrides apply to every selected object' };
  };

  /** Row whose trailing dot shows (and clears) a per-object override of the dotted `path`. */
  const ovrRow = (b, text, path, control, get, title) => {
    const dot = h('button', { type: 'button', class: 'ovr-dot', 'data-path': path, title: 'Overridden here. Click to inherit again', 'aria-label': `Reset ${text} to inherited`, onClick: () => ctx.scene.resetGeometry([path]) }, '\u25CF');
    const r = row(text, b.add(control, get), dot, title);
    b.add({ set() { const on = overridden(path); dot.hidden = !on; r.classList.toggle('ovr', on); } }, () => 0);
    return r;
  };

  const mineOf = () => ctx.userBevels?.list() || [];
  const backPreset = () => bevelOf().back?.preset || bevelOf().preset;
  const panel = makePanel({
    sig: () => `${ui.hasLogo}|${none()}|${targets().join(',')}|${ctx.scene.partTargets().join(',')}|${bevelOf().linked}|${bevelOf().join}|${bevelOf().preset}|${backPreset()}|${mineOf().map((r) => r.id + r.name).join(',')}|${label().text}`,
    build(b) {
      if (!ui.hasLogo) return h('p', { class: 'hint' }, 'Upload a logo to edit its geometry.');
      const display = h('div', null,
        row('Wireframe', b.add(toggle({ id: 'toggle-wireframe', value: ui.inspect.wireframe, onChange: (v) => ctx.setInspect({ wireframe: v }) }), () => ui.inspect.wireframe), null, 'Inspect view as wireframe'),
        row('Part colours', b.add(toggle({ id: 'toggle-ids', value: ui.inspect.colorId, onChange: (v) => ctx.setInspect({ colorId: v }) }), () => ui.inspect.colorId), null, 'Colour each part with a distinct ID colour'),
        row('Camera', button('Frame logo', () => ctx.viewport.frameLogo(), { title: 'Fit the free camera to the logo' })));

      const scoped = targets().length > 0;
      const numRow = ([key, text, min, max, step, decimals, def]) => ovrRow(b, text, key, slider({
        min, max, step, decimals, def, value: eff()[key],
        onInput: (v) => setField(key, v, true),
      }), () => eff()[key], scoped && key === 'curveSegments' ? 'Curve quality is global' : undefined);
      const extrude = h('div', null, EXTRUDE.filter(([key]) => !(scoped && key === 'curveSegments')).map(numRow),
        scoped ? h('p', { class: 'hint' }, 'Curve segments is a global setting.') : null);

      const pick = (id) => {
        const p = getBevelPreset(id);
        ctx.scene.setGeometry({ bevel: { preset: id, bulge: 0, size: null, depth: null, segments: null }, bevelSize: p.suggest.size, bevelThickness: p.suggest.depth, bevelSegments: p.suggest.segments });
      };
      const bevelNum = (text, path, min, max, step, decimals, def, get, set, title) => ovrRow(b, text, path, slider({ min, max, step, decimals, def, value: get(), onInput: set }), get, title);
      const front = bevelOf();
      const back = (key) => front.back?.[key] ?? resolveBevel(eff())[key];
      const customize = (side) => {
        const bv = bevelOf();
        const backSide = side === 'back';
        const id = backSide ? backPreset() : bv.preset;
        const bulge = (backSide ? bv.back?.bulge ?? bv.bulge : bv.bulge) ?? 0;
        const existing = id !== 'custom' ? null : backSide ? bv.back?.points || (bv.preset === 'custom' ? bv.points : null) : bv.points;
        if (backSide) setBack(existing ? { preset: 'custom' } : { preset: 'custom', points: presetToPoints(id, bulge), bulge: 0, segments: 2 });
        else if (existing) setBevel({ preset: 'custom' });
        else ctx.scene.setGeometry({ bevel: { preset: 'custom', points: presetToPoints(id, bulge), bulge: 0, segments: null }, bevelSegments: 2 });
      };
      const pickMine = (rec) => ctx.scene.setGeometry({
        bevel: { preset: 'custom', points: rec.points, bulge: 0, size: null, depth: null, segments: null, mode: rec.mode, join: rec.join },
        bevelSize: rec.size, bevelThickness: rec.depth, bevelSegments: rec.segments,
      });
      const grid = b.add(presetGrid(front.preset, (id) => (id === 'custom' ? customize('front') : pick(id)), mineOf(), pickMine, front.points || null), () => bevelOf().preset);
      const presetMark = h('button', { type: 'button', class: 'ovr-dot', hidden: true, 'data-path': 'bevel.preset', title: 'Bevel preset overridden here. Click to inherit again', onClick: () => ctx.scene.resetGeometry(['bevel.preset', 'bevel.points', 'bevel.size', 'bevel.depth', 'bevel.segments', 'bevel.bulge', 'bevelSize', 'bevelThickness', 'bevelSegments']) }, '\u25CF');
      b.add({ set() { presetMark.hidden = !overridden('bevel.preset'); } }, () => 0);
      const choice = (text, path, options, get, set, extra) => ovrRow(b, text, path, segmented({ options, value: get(), onChange: set }), get, extra);

      /** Curve editor, "Edit as custom" button and "Save as preset" row for one cap side. */
      const profileBlock = (side) => {
        const backSide = side === 'back';
        const path = backSide ? 'bevel.back.points' : 'bevel.points';
        const id = backSide ? backPreset() : bevelOf().preset;
        if (id !== 'custom') {
          return h('div', { class: 'bevel-custom' }, button(`Edit ${getBevelPreset(id).name} as custom curve`, () => customize(side), { cls: 'bevel-to-custom', id: `bevel-to-custom-${side}`, title: 'Turn this bevel into a curve you can edit point by point' }));
        }
        const points = () => (backSide ? bevelOf().back?.points || bevelOf().points : bevelOf().points);
        const write = backSide ? setBack : setBevel;
        const ed = b.add(createBevelCurveEditor({ id: `bevel-ed-${side}`, onInput: (pts, key) => write({ points: pts }, key) }), points);
        const dot = h('button', { type: 'button', class: 'ovr-dot', 'data-path': path, title: 'Overridden here. Click to inherit again', onClick: () => ctx.scene.resetGeometry([path]) }, '\u25CF');
        b.add({ set() { dot.hidden = !overridden(path); } }, () => 0);
        const name = h('input', { class: 'text bevel-name', type: 'text', placeholder: 'Preset name', maxlength: 80, value: 'My bevel', id: `bevel-name-${side}` });
        const save = () => {
          const r = resolveBevel(eff());
          const bk = (key) => (backSide ? back(key) : r[key]);
          const label = name.value.trim();
          if (!label || !ctx.userBevels) return;
          ctx.userBevels.save({ name: label, points: ed.get(), size: bk('size'), depth: bk('depth'), segments: bk('segments'), mode: r.mode, join: r.join })
            .then((rec) => ctx.toast(ctx.userBevels.isPending(rec.id) ? `Saved in this browser only (${ctx.userBevels.error() || 'bevel store unreachable'}). It will be sent again.` : `Saved bevel preset "${rec.name}".`));
        };
        return h('div', { class: 'bevel-custom' },
          h('div', { class: 'ovr-head' }, h('span', { class: 'dim' }, backSide ? 'Back profile curve' : 'Profile curve'), dot),
          ed.el,
          h('div', { class: 'bevel-save' }, name, button('Save as preset', save, { id: `bevel-save-${side}`, title: 'Keep this curve with its size, depth and segments in your bevel presets' })));
      };
      const mine = mineOf();
      const manage = h('div', { class: 'bevel-mine', id: 'bevel-mine' },
        mine.map((r) => {
          const nameEl = h('span', { class: 'bevel-mine-name', title: r.name }, r.name);
          const rename = () => {
            const input = h('input', { class: 'text', type: 'text', maxlength: 80, value: r.name });
            let done = false;
            const finish = (ok) => { if (done) return; done = true; if (ok && input.value.trim()) ctx.userBevels.rename(r.id, input.value); else input.replaceWith(nameEl); };
            input.addEventListener('keydown', (e) => { if (e.key === 'Enter') finish(true); else if (e.key === 'Escape') finish(false); });
            input.addEventListener('blur', () => finish(true));
            nameEl.replaceWith(input);
            input.focus();
            input.select();
          };
          return h('div', { class: 'bevel-mine-row', 'data-user-bevel': r.id }, nameEl,
            button('Rename', rename, { cls: 'bevel-rename', title: 'Rename this bevel preset' }),
            button('Export', () => ctx.userBevels.exportFile(r.id), { cls: 'bevel-export', title: 'Save this bevel preset to a file' }),
            button('Delete', () => ctx.userBevels.remove(r.id), { cls: 'bevel-delete', title: 'Delete this bevel preset' }));
        }),
        ctx.userBevels ? h('label', { class: 'btn bevel-import', title: 'Load a bevel preset file' }, 'Import bevel', h('input', {
          type: 'file', accept: '.json,application/json', id: 'bevel-import', hidden: true,
          onChange: async (e) => {
            const file = e.target.files[0];
            e.target.value = '';
            if (!file) return;
            try { const rec = await ctx.userBevels.importText(await file.text()); ctx.toast(`Imported bevel preset "${rec.name}".`); } catch (err) { ctx.toast(err.message, 6000); }
          },
        })) : null);

      const bevel = h('div', null,
        h('div', { class: 'ovr-head' }, h('span', { class: 'dim' }, 'Bevel preset'), presetMark),
        grid.el,
        manage,
        profileBlock('front'),
        BEVEL.map(numRow),
        front.preset === 'custom' ? null : bevelNum('Bulge', 'bevel.bulge', -1, 1, 0.01, 2, 0, () => bevelOf().bulge ?? 0, (v) => setBevel({ bulge: v }, 'bevel.bulge'), 'Concave (-1) to convex (+1), added to the preset curvature'),
        choice('Direction', 'bevel.mode', [{ value: 'inward', label: 'Inward', title: 'Keep the letter silhouette; the bevel eats into the face' }, { value: 'outward', label: 'Outward', title: 'The bevel grows the letter outwards' }], () => bevelOf().mode, (v) => setBevel({ mode: v })),
        choice('Corner join', 'bevel.join', [{ value: 'miter', label: 'Miter', title: 'Sharp mitred corners' }, { value: 'round', label: 'Round', title: 'Rounded inset corners' }], () => bevelOf().join, (v) => setBevel({ join: v })),
        front.join === 'miter' ? bevelNum('Miter limit', 'bevel.miterLimit', 1, 8, 0.1, 1, 3, () => bevelOf().miterLimit ?? 3, (v) => setBevel({ miterLimit: v }, 'bevel.miterLimit'), 'Longest corner spike as a multiple of the inset') : null,
        ovrRow(b, 'Avoid overlap', 'bevel.limit', toggle({ id: 'toggle-bevel-limit', value: front.limit !== false, onChange: (v) => setBevel({ limit: v }) }), () => bevelOf().limit !== false, 'Clamp the bevel to the local stroke width so thin letters stay clean'),
        choice('Back cap', 'bevel.linked', [{ value: 'linked', label: 'Linked', title: 'Back mirrors the front' }, { value: 'separate', label: 'Separate' }], () => (bevelOf().linked === false ? 'separate' : 'linked'), (v) => setBevel({ linked: v === 'linked' })),
        front.linked === false ? h('div', { class: 'bevel-back' },
          choice('Back preset', 'bevel.back.preset', [...BEVEL_PRESETS.map((p) => ({ value: p.id, label: p.name.split(' ')[0], title: p.name })), { value: 'custom', label: 'Custom', title: 'A curve you draw yourself' }], backPreset, (v) => (v === 'custom' ? customize('back') : setBack({ preset: v }))),
          profileBlock('back'),
          bevelNum('Back size', 'bevel.back.size', 0, 0.6, 0.005, 3, 0.07, () => back('size'), (v) => setBack({ size: v }, 'bevel.back.size')),
          bevelNum('Back thickness', 'bevel.back.depth', 0, 0.6, 0.005, 3, 0.07, () => back('depth'), (v) => setBack({ depth: v }, 'bevel.back.depth')),
          bevelNum('Back segments', 'bevel.back.segments', 1, 16, 1, 0, 6, () => back('segments'), (v) => setBack({ segments: v }, 'bevel.back.segments')),
          backPreset() === 'custom' ? null : bevelNum('Back bulge', 'bevel.back.bulge', -1, 1, 0.01, 2, 0, () => bevelOf().back?.bulge ?? bevelOf().bulge ?? 0, (v) => setBack({ bulge: v }, 'bevel.back.bulge'))) : null);

      const parts = ctx.scene.partTargets();
      const offsets = parts.length ? h('div', null,
        h('p', { class: 'hint' }, `${parts.length} selected part${parts.length > 1 ? 's' : ''}`),
        [['depth', 'Extra depth', -1, 3], ['z', 'Z shift', -3, 3]].map(([key, label, min, max]) => row(label,
          b.add(slider({
            min, max, step: 0.01, decimals: 2, def: 0, value: 0,
            onInput: (v) => ctx.edit((s) => { for (const id of parts) ownEntry(s.logo.partOffsets, id)[key] = v; }, `logo.offset.${key}`),
          }), () => ctx.seq.logo.partOffsets[parts[0]]?.[key] ?? 0)))) : h('p', { class: 'hint' }, 'Select a logo part (or a group of parts) to offset its depth or Z position.');
      const resetBtn = button('Reset to inherited', () => ctx.scene.resetGeometry(), { id: 'geo-reset-all', title: 'Remove every geometry override from the selection' });
      b.add({ set() { resetBtn.disabled = !anyOverride(); } }, () => 0);
      const lbl = label();
      const header = h('div', { class: 'geo-target', id: 'geo-target' },
        h('div', { class: 'geo-target-row' }, h('b', { id: 'geo-target-label' }, `Editing: ${lbl.text}`), scoped ? resetBtn : null),
        h('p', { class: 'hint' }, lbl.hint));
      const locked = none();
      const lock = (el) => { if (locked) { el.inert = true; el.classList.add('geo-locked'); } return el; };
      return [
        section('Target', header, { id: 'geo-target-sect' }),
        section('Inspect', display, { id: 'geo-inspect' }),
        locked ? h('div', { class: 'pad', id: 'geo-none' }, button('Open Object tab', () => ctx.showTab('object'), { id: 'geo-open-object', title: 'Size and shape of primitives live in the Object tab' })) : null,
        lock(section('Extrusion', extrude, { id: 'geo-params' })),
        lock(section('Bevel and caps', bevel, { id: 'geo-bevel' })),
        lock(section('Part offsets', offsets, { id: 'geo-offsets' })),
      ];
    },
  });
  ctx.userBevels?.on('change', () => panel.update());
  return panel;
}
