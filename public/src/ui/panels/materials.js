import { h } from '../dom.js';
import { button, colorField, row, section, segmented, selectField, slider, toggle } from '../controls.js';
import { makePanel } from '../panel.js';
import { ui } from '../session.js';
import { MATERIAL_IDS, MATERIAL_LIBRARY } from '../../materials.js';
import { kindOf, nameOf, ownEntry, resolveSlots } from '../../scene-graph.js';

const SLOTS = ['face', 'bevel', 'side'];
const ALL_SLOTS = [...SLOTS, 'cut'];
const PROPS = [
  ['color', 'Colour', 'color', '#ffffff'],
  ['roughness', 'Roughness', [0, 1, 0.01], 1],
  ['metalness', 'Metalness', [0, 1, 0.01], 0],
  ['clearcoat', 'Clearcoat', [0, 1, 0.01], 0],
  ['clearcoatRoughness', 'Coat roughness', [0, 1, 0.01], 0],
  ['opacity', 'Opacity', [0, 1, 0.01], 1],
  ['envMapIntensity', 'Reflection', [0, 4, 0.01], 1],
  ['bumpScale', 'Bump', [0, 4, 0.01], 1],
  ['iridescence', 'Iridescence', [0, 1, 0.01], 0],
  ['sheen', 'Sheen', [0, 1, 0.01], 0],
  ['anisotropy', 'Anisotropy', [0, 1, 0.01], 0],
];

/** Emission controls (stored as material overrides; see emission.js): key, label, range or 'color', fallback, hint. */
const EMISSION = [
  ['emissive', 'Colour', 'color', '#000000', 'Colour of the light the surface gives off'],
  ['emissiveIntensity', 'Intensity', [0, 20, 0.05], 1, 'Brightness of the emitted light'],
  ['glow', 'Glow amount', [0, 4, 0.01], 0, 'Halo around this material, independent of the global bloom (0 = off)'],
  ['glowRadius', 'Glow radius', [0, 1, 0.01], 0.5, 'Small = tight neon halo, large = wide haze'],
  ['flicker', 'Flicker', [0, 1, 0.01], 0, 'Random dropouts like a failing tube (same every render)'],
  ['flickerRate', 'Flicker rate', [0.5, 30, 0.5], 9, 'Dropouts per second'],
  ['pulse', 'Pulse', [0, 1, 0.01], 0, 'Depth of a slow breathing'],
  ['pulseRate', 'Pulse rate', [0.05, 8, 0.05], 0.5, 'Breaths per second'],
];

/** The material holder of a part, primitive or group (the sequence default for null), created on demand. */
const holderOf = (s, id) => (!id ? s.materials.default : ownEntry(kindOf(s, id) === 'group' ? s.materials.byGroup : s.materials.byPart, id));

let slotMode = 'all';
let clipboard = null;

export function createMaterialsPanel(ctx) {
  const resolve = (id, slot) => (id ? resolveSlots(ctx.seq, id) : ctx.seq.materials.default)[slot];
  const targets = () => (ui.parts.size ? [...ui.parts] : [null]);
  const slots = () => (slotMode === 'all' ? SLOTS : [slotMode]);

  /** Apply fn to every targeted slot (copying the inherited slot into a part first). */
  function editSlots(fn, ck) {
    const ids = targets(), sl = slots();
    ctx.edit((s) => {
      for (const id of ids) {
        const holder = holderOf(s, id);
        for (const slot of sl) {
          holder[slot] ||= structuredClone(id ? resolveSlots(s, id)[slot] : s.materials.default[slot]);
          fn(holder[slot], id, slot);
        }
      }
    }, ck);
  }

  function assign(base) {
    editSlots((slot) => { slot.base = base; slot.overrides = {}; });
  }

  function tile(id) {
    const cv = h('canvas', { width: 96, height: 96 });
    ctx.renderService.swatch(id).then((c) => cv.getContext('2d').drawImage(c, 0, 0));
    return h('button', { class: 'tile', type: 'button', 'data-material': id, title: MATERIAL_LIBRARY[id].label, onClick: () => assign(id) }, cv, h('span', null, MATERIAL_LIBRARY[id].label));
  }

  return makePanel({
    sig: () => [[...ui.parts].join(), slotMode, ctx.seq.materials.default[slots()[0]].base, ui.parts.size ? resolve([...ui.parts][0], slots()[0]).base : '', ui.hasLogo, !!clipboard, ctx.seq.emission.enabled].join('|'),
    build(b) {
      if (!ui.hasLogo) return h('p', { class: 'hint' }, 'Upload a logo to assign materials.');
      const first = targets()[0];
      const names = ui.parts.size ? [...ui.parts].map((id) => nameOf(ctx.seq, id, (pid) => ctx.engine.getParts().find((p) => p.id === pid)?.name)).join(', ') : 'Default (all parts)';
      const head = h('div', null,
        h('p', { class: 'hint', id: 'mat-target' }, `Editing: ${names}`),
        row('Slot', b.add(segmented({ id: 'mat-slot', options: [{ value: 'all', label: 'All' }, { value: 'face', label: 'Face' }, { value: 'bevel', label: 'Bevel' }, { value: 'side', label: 'Side' }, { value: 'cut', label: 'Cut', title: 'Interior faces of shattered pieces' }], value: slotMode, onChange: (v) => { slotMode = v; ctx.refreshPanels(true); } }), () => slotMode)),
        h('p', { class: 'hint' }, `Material: ${MATERIAL_LIBRARY[resolve(first, slots()[0]).base]?.label || resolve(first, slots()[0]).base}`));
      const library = h('div', { class: 'tiles', id: 'mat-library' }, MATERIAL_IDS.map(tile));

      const lib = MATERIAL_LIBRARY[resolve(first, slots()[0]).base]?.params || {};
      const current = () => resolve(first, slots()[0]);
      const propRow = ([key, label, kind, fallback, hint]) => {
        const libDefault = lib[key] ?? fallback;
        const value = () => current().overrides[key] ?? libDefault;
        const set = (v) => editSlots((slot) => { slot.overrides[key] = v; }, `mat.${key}`);
        const ctl = kind === 'color' ? colorField({ value: value(), onInput: set }) : slider({ min: kind[0], max: kind[1], step: kind[2], decimals: 2, def: libDefault, value: value(), onInput: set });
        return row(label, b.add(ctl, value), null, hint);
      };
      const props = PROPS.map(propRow);
      const em = ctx.seq.emission;
      const emitCtl = toggle({ id: 'toggle-emit-light', value: current().overrides.emitLight !== false, label: 'Lights nearby surfaces', onChange: (v) => editSlots((slot) => { slot.overrides.emitLight = v; }, 'mat.emitLight') });
      const emission = [
        ...EMISSION.map(propRow),
        row('Emit light', b.add(emitCtl, () => current().overrides.emitLight !== false), null, 'This material casts light and reflections on other objects when "Emission lights the scene" is on'),
        h('p', { class: 'hint' }, 'Glow and flicker affect this material only. For neon, set a dark base colour and a bright emission colour.'),
        row('Lights the scene', b.add(toggle({ id: 'toggle-emission-scene', value: em.enabled, label: 'Emission lights the scene', onChange: (v) => ctx.edit((s) => { s.emission.enabled = v; }) }), () => ctx.seq.emission.enabled), null, 'Emissive parts light and reflect in neighbouring surfaces and floor shapes (no shadows from this light)'),
        em.enabled ? row('Quality', b.add(selectField({ id: 'emission-quality', options: [{ value: 'low', label: 'Low (2 emitters)' }, { value: 'medium', label: 'Medium (4 emitters)' }, { value: 'high', label: 'High (8 emitters)' }], value: em.quality, onChange: (v) => ctx.edit((s) => { s.emission.quality = v; }) }), () => ctx.seq.emission.quality), null, 'How many emissive objects get a light (the strongest ones)') : null,
        em.enabled ? row('Strength', b.add(slider({ min: 0, max: 4, step: 0.01, def: 1, onInput: (v) => ctx.edit((s) => { s.emission.strength = v; }, 'emission.strength') }), () => ctx.seq.emission.strength)) : null,
      ];
      const actions = h('div', { class: 'btnrow' },
        button('Original logo colour', () => {
          const ids = [...ui.parts];
          ctx.edit((s) => {
            for (const id of ids) {
              const color = ctx.engine.getParts().find((p) => p.id === id)?.color;
              if (!color) continue;
              const holder = holderOf(s, id);
              for (const slot of slots()) { holder[slot] ||= structuredClone(resolveSlots(s, id)[slot]); holder[slot].overrides.color = color; }
            }
          });
        }, { id: 'mat-original', disabled: !ui.parts.size, title: 'Set the colour of the selected parts to the colour in the uploaded logo' }),
        button('Reset overrides', () => editSlots((slot) => { slot.overrides = {}; }), { id: 'mat-reset-overrides' }));
      const clip = h('div', { class: 'btnrow' },
        button('Copy', () => { clipboard = Object.fromEntries(ALL_SLOTS.map((s) => [s, structuredClone(resolve(first, s))])); ctx.refreshPanels(true); }, { id: 'mat-copy' }),
        button('Paste', () => {
          const ids = targets();
          ctx.edit((s) => {
            for (const id of ids) {
              Object.assign(holderOf(s, id), structuredClone(clipboard));
            }
          });
        }, { id: 'mat-paste', disabled: !clipboard }),
        button('Reset part', () => {
          const ids = [...ui.parts];
          ctx.edit((s) => { for (const id of ids) { if (Object.hasOwn(s.materials.byPart, id)) delete s.materials.byPart[id]; if (Object.hasOwn(s.materials.byGroup, id)) delete s.materials.byGroup[id]; } });
        }, { id: 'mat-reset-part', disabled: !ui.parts.size, title: 'Remove the overrides so the object follows its group or the default materials' }));
      return [
        section('Target', head, { id: 'mat-head' }),
        section('Library', library, { id: 'mat-lib' }),
        section('Overrides', [h('div', null, props), actions], { id: 'mat-props' }),
        section('Emission', emission, { id: 'mat-emission' }),
        section('Part tools', clip, { id: 'mat-tools' }),
      ];
    },
  });
}
