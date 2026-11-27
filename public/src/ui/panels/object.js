import { h } from '../dom.js';
import { button, numberField, row, section, vec3Field } from '../controls.js';
import { makePanel, animated } from '../panel.js';
import { ui } from '../session.js';
import { PRIMITIVE_DEFS, kindOf, recordOf, nameOf, parentOf, shyState } from '../../scene-graph.js';

const PROPS = [
  ['position', 'Position', 0.1, 3, [0, 0, 0]],
  ['rotation', 'Rotation', 1, 2, [0, 0, 0]],
  ['scale', 'Scale', 0.01, 3, [1, 1, 1]],
];
const PARAM_LABEL = { width: 'Width', height: 'Height', depth: 'Depth', radius: 'Radius', tube: 'Tube' };

/** Right column "Object" tab: transform fields with keyframe buttons for the selected part, group or primitive. */
export function createObjectPanel(ctx) {
  const primary = () => [...ui.parts].at(-1);
  const partName = (id) => ctx.engine.getParts().find((p) => p.id === id)?.name;

  return makePanel({
    sig: () => {
      const id = primary();
      const rec = id ? recordOf(ctx.seq, id) : null;
      return JSON.stringify([ui.hasLogo, id, ui.parts.size, id && kindOf(ctx.seq, id), rec?.name, rec?.kind, rec?.parent, id && parentOf(ctx.seq, id), id && shyState(ctx.seq, id)]);
    },
    build(b) {
      if (!ui.hasLogo) return h('p', { class: 'hint' }, 'Upload a logo to work with scene objects.');
      const id = primary();
      if (!id) return h('p', { class: 'hint', id: 'obj-empty' }, 'Select a part, group or primitive in the viewport or the Parts list.');
      const seq = ctx.seq;
      const kind = kindOf(seq, id);
      const rec = recordOf(seq, id);
      const name = h('input', {
        class: 'text', id: 'obj-name', value: nameOf(seq, id, partName), 'aria-label': 'Object name',
        onChange: (e) => ctx.scene.rename(id, e.target.value),
      });
      const parent = parentOf(seq, id);
      const head = h('div', null,
        row('Name', name),
        shyState(seq, id) ? h('p', { class: 'hint', id: 'obj-shy' }, 'Hidden in viewport') : null,
        h('p', { class: 'hint', id: 'obj-info' }, `${{ part: 'Logo part', group: 'Group', primitive: 'Primitive' }[kind]}${parent ? ` in ${nameOf(seq, parent, partName)}` : ''}${ui.parts.size > 1 ? `, ${ui.parts.size} selected (fields edit the last one)` : ''}`),
        h('div', { class: 'btnrow' },
          button('Key (I)', () => ctx.scene.key(), { id: 'obj-key', title: 'Keyframe position, rotation and scale at the playhead' }),
          parent ? button('Out of group', () => ctx.scene.removeFromGroup([id]), { id: 'obj-out' }) : null,
          kind === 'group' ? button('Ungroup', () => ctx.scene.ungroup([id]), { id: 'obj-ungroup' }) : null,
          kind !== 'part' ? button('Delete', () => ctx.scene.remove([id]), { id: 'obj-delete' }) : null));
      const rows = PROPS.map(([prop, label, step, decimals, def]) => {
        const rowId = `obj:${id}:${prop}`;
        const ctl = vec3Field({ step, decimals, def, value: def, onInput: (v) => ctx.setProp(rowId, v) });
        return row(label, ctl, animated(ctx, b, rowId, ctl));
      });
      const sections = [
        section('Object', head, { id: 'obj-head' }),
        section('Transform', [h('div', { id: 'obj-transform' }, rows), h('p', { class: 'hint' }, 'Order: group, then this transform, then the animation style. Position is an offset from rest.')], { id: 'obj-xform' }),
      ];
      if (kind === 'primitive') {
        const params = Object.keys(PRIMITIVE_DEFS[rec.kind].params).map((key) => row(PARAM_LABEL[key] || key, b.add(numberField({
          min: 0.01, step: 0.05, decimals: 2,
          onInput: (v) => ctx.edit((s) => { recordOf(s, id).params[key] = v; }, `prim:${id}:${key}`),
        }), () => recordOf(ctx.seq, id)?.params[key])));
        sections.push(section(`${PRIMITIVE_DEFS[rec.kind].label} size`, [h('div', { id: 'obj-params' }, params), h('p', { class: 'hint' }, 'Primitives use the Materials tab like logo parts (Face for the body, Side for cylinder and cone walls). They do not take part in the logo animation style; animate them with keys.')], { id: 'obj-prim' }));
      }
      if (kind === 'group') {
        const pivot = vec3Field({ step: 0.1, decimals: 3, onInput: (v) => ctx.edit((s) => { recordOf(s, id).pivot = v; }, `pivot:${id}`) });
        sections.push(section('Group', [
          row('Pivot', b.add(pivot, () => recordOf(ctx.seq, id)?.pivot)),
          h('div', { class: 'btnrow' },
            button('Pivot to centre', () => ctx.scene.resetPivot(id), { id: 'obj-pivot' }),
            button('Clear child materials', () => ctx.scene.clearChildOverrides(id), { id: 'obj-clear-mats', title: 'Remove the material overrides of everything inside, so the group material applies to all' })),
          h('p', { class: 'hint' }, 'A material assigned to the group (Materials tab) applies to everything inside; a child with its own material keeps it.'),
        ], { id: 'obj-group' }));
      }
      return sections;
    },
  });
}
