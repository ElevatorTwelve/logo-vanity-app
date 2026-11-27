import { h, fill } from './dom.js';
import { ui } from './session.js';
import { hasGeometryOverride } from '../geometry-overrides.js';
import { PRIM_KINDS, PRIMITIVE_DEFS, TRANSFORM_PROPS, childrenOf, descendantsOf, hasKeys, hasMaterialOverride, kindOf, nameOf, parentOf, recordOf, shyState, deletedOf, shyOf } from '../scene-graph.js';

const SVG_NS = 'http://www.w3.org/2000/svg';
const ICONS = {
  folder: '<path d="M1.5 4.2h4l1.2 1.5h5.8v5.6h-11z" fill="currentColor" fill-opacity=".25"/><path d="M1.5 4.2h4l1.2 1.5h5.8v5.6h-11z"/>',
  part: '<path d="M2.5 11.5 6 2.5l3.5 9M3.6 8.7h4.8" /><path d="M10.4 6.5v5" />',
  cube: '<path d="M7 1.8 12 4.4v5.2L7 12.2 2 9.6V4.4zM2 4.4 7 7l5-2.6M7 7v5.2" />',
  sphere: '<circle cx="7" cy="7" r="5.2"/><ellipse cx="7" cy="7" rx="5.2" ry="2" />',
  cylinder: '<ellipse cx="7" cy="3.6" rx="4" ry="1.6"/><path d="M3 3.6v6.8c0 .9 1.8 1.6 4 1.6s4-.7 4-1.6V3.6"/>',
  cone: '<path d="M7 1.8 11.6 10.4c0 .9-2 1.6-4.6 1.6S2.4 11.3 2.4 10.4z"/><path d="M2.4 10.4c0 .9 2 1.6 4.6 1.6s4.6-.7 4.6-1.6"/>',
  torus: '<ellipse cx="7" cy="7" rx="5.3" ry="5.3"/><circle cx="7" cy="7" r="2.2"/>',
  material: '<circle cx="7" cy="7" r="5"/><path d="M4.4 5.2a3.4 3.4 0 0 1 2.6-1.4" />',
  key: '<path d="M7 1.8 12.2 7 7 12.2 1.8 7z" fill="currentColor"/>',
  chev: '<path d="M4.5 3 9 7l-4.5 4" />',
  geo: '<path d="M2 11.5V6.7l2.2-2.7h5.6L12 6.7v4.8z"/><path d="M2 6.7h10"/>',
  add: '<path d="M7 2.5v9M2.5 7h9"/>',
  rename: '<path d="M2.5 11.5l.6-2.6 6.4-6.4 2 2-6.4 6.4z"/><path d="M8.2 3.8l2 2"/>',
  group: '<path d="M1.5 4h4l1.2 1.5h5.8v6h-11z"/><path d="M7 7.3v2.9M5.5 8.75h3"/>',
  ungroup: '<path d="M1.5 4h4l1.2 1.5h5.8v6h-11z" stroke-dasharray="2 1.5"/>',
  out: '<path d="M5 4 2.5 6.5 5 9"/><path d="M2.5 6.5h8A1.5 1.5 0 0 1 12 8v3.5"/>',
  eye: '<path d="M1.2 7S3.5 3 7 3s5.8 4 5.8 4-2.3 4-5.8 4S1.2 7 1.2 7z"/><circle cx="7" cy="7" r="1.7"/>',
  eyeoff: '<path d="M1.2 7S3.5 3 7 3s5.8 4 5.8 4-2.3 4-5.8 4S1.2 7 1.2 7z"/><circle cx="7" cy="7" r="1.7"/><path d="M2.2 12 11.8 2"/>',
  restore: '<path d="M3 7a4 4 0 1 1 1.2 2.9"/><path d="M3 3.6V7h3.4"/>',
  trash: '<path d="M2.5 4h9M5.5 4V2.5h3V4M3.8 4l.5 7.5h5.4l.5-7.5M6 6v3.2M8 6v3.2"/>',
};

/** A small code-drawn 14px icon (stroke icons inherit currentColor). */
export function icon(name, cls = '') {
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('viewBox', '0 0 14 14');
  svg.setAttribute('width', '14');
  svg.setAttribute('height', '14');
  svg.setAttribute('class', `ico ${cls}`.trim());
  svg.setAttribute('aria-hidden', 'true');
  svg.innerHTML = ICONS[name] || '';
  return svg;
}

/**
 * The Parts list as a tree: folders (groups), logo parts and primitives with material / keyframe icons,
 * collapse, double-click rename, drag and drop to regroup, and the Add / Group / Ungroup toolbar.
 */
export function createPartsTree(ctx) {
  const list = h('div', { class: 'list', id: 'parts', role: 'tree', 'aria-label': 'Parts', 'aria-multiselectable': 'true' });
  const partName = (id) => ctx.engine.getParts().find((p) => p.id === id)?.name;
  let lastModel = '';
  let lastStructure = '';
  /** ids being dragged from this tree (dataTransfer is unreadable during dragover) */
  let dragIds = [];
  /** the row that holds the tab stop / keyboard focus */
  let focusId = null;

  /**
   * Cheap fingerprint of everything that decides the rows (structure, names, material and key flags, folding);
   * transform values are left out so gizmo drags do not rebuild the model on every frame.
   */
  function structure() {
    const seq = ctx.seq;
    const keyed = (r) => (TRANSFORM_PROPS.some((p) => r.tracks?.[p]?.length) ? 1 : 0);
    const withMaterial = (map) => Object.keys(map || {}).filter((id) => Object.keys(map[id]).length);
    return JSON.stringify([
      seq.scene.groups.map((g) => [g.id, g.name, g.parent, keyed(g)]),
      seq.scene.primitives.map((p) => [p.id, p.name, p.kind, p.parent, keyed(p)]),
      Object.values(seq.scene.parts).map((p) => [p.id, p.name, p.parent, keyed(p)]),
      shyOf(seq), deletedOf(seq), ctx.engine.getParts().length,
      withMaterial(seq.materials.byPart), withMaterial(seq.materials.byGroup), [...ui.folded],
      [...Object.keys(seq.logo.overrides?.byPart || {}), ...Object.keys(seq.logo.overrides?.byGroup || {})].filter((id) => hasGeometryOverride(seq, id)),
    ]);
  }

  /** Flat row descriptors in display order (also the render signature). */
  function model() {
    const seq = ctx.seq;
    const partIds = ctx.engine.getParts().map((p) => p.id);
    const colors = new Map(ctx.engine.getParts().map((p) => [p.id, p.color]));
    const rows = [];
    const walk = (parent, depth) => {
      for (const id of childrenOf(seq, parent, partIds)) {
        const kind = kindOf(seq, id);
        const folded = kind === 'group' && ui.folded.has(id);
        rows.push({
          id, kind, depth, name: nameOf(seq, id, partName), color: colors.get(id) || null, prim: recordOf(seq, id)?.kind || null,
          shy: shyState(seq, id), folded, mat: hasMaterialOverride(seq, id), geo: kind !== 'primitive' && hasGeometryOverride(seq, id), keys: hasKeys(seq, id),
          count: kind === 'group' ? descendantsOf(seq, id, partIds).length : 0,
        });
        if (kind === 'group' && !folded) walk(id, depth + 1);
      }
    };
    walk(null, 0);
    return rows;
  }

  /** Forget folded groups that no longer exist (a new group may reuse an old id). */
  function pruneFolded() {
    const groups = new Set(ctx.seq.scene.groups.map((g) => g.id));
    for (const id of [...ui.folded]) if (!groups.has(id)) ui.folded.delete(id);
  }

  function select(id, e) {
    if (e.shiftKey || e.metaKey || e.ctrlKey) {
      if (ui.parts.has(id)) ui.parts.delete(id); else ui.parts.add(id);
      ui.touch('parts');
    } else ctx.scene.select([id]);
  }

  function startRename(row, span) {
    const input = h('input', { class: 'text rename', value: row.name, 'aria-label': 'Rename' });
    let done = false;
    const finish = (commit, refocus = false) => {
      if (done) return;
      done = true;
      if (commit) ctx.scene.rename(row.id, input.value);
      lastModel = '';
      lastStructure = '';
      render();
      if (refocus) list.querySelector(`.li[data-part="${CSS.escape(row.id)}"]`)?.focus();
    };
    input.addEventListener('keydown', (e) => { e.stopPropagation(); if (e.key === 'Enter') finish(true, true); else if (e.key === 'Escape') finish(false, true); });
    input.addEventListener('blur', () => finish(true));
    input.addEventListener('click', (e) => e.stopPropagation());
    input.addEventListener('dblclick', (e) => e.stopPropagation());
    span.replaceWith(input);
    input.focus();
    input.select();
  }

  const dragged = () => dragIds;

  function setFolded(id, folded) {
    if (folded) ui.folded.add(id); else ui.folded.delete(id);
    render();
  }

  /** Keyboard operation of a row: Enter / Space select, F2 rename, arrows move, Left / Right fold. */
  function rowKey(e, row, name) {
    if (e.target !== e.currentTarget) return;
    const items = [...list.querySelectorAll('.li')];
    const i = items.indexOf(e.currentTarget);
    const focusAt = (n) => items[Math.max(0, Math.min(items.length - 1, n))]?.focus();
    const handled = () => { e.preventDefault(); e.stopPropagation(); };
    if (e.key === 'Enter' || e.key === ' ') { handled(); select(row.id, e); }
    else if (e.key === 'F2') { handled(); startRename(row, name); }
    else if (e.key === 'ArrowDown') { handled(); focusAt(i + 1); }
    else if (e.key === 'ArrowUp') { handled(); focusAt(i - 1); }
    else if (e.key === 'Home') { handled(); focusAt(0); }
    else if (e.key === 'End') { handled(); focusAt(items.length - 1); }
    else if (e.key === 'ArrowRight' && row.kind === 'group') {
      handled();
      if (row.folded) setFolded(row.id, false); else focusAt(i + 1);
    } else if (e.key === 'ArrowLeft') {
      handled();
      if (row.kind === 'group' && !row.folded) setFolded(row.id, true);
      else { const parent = parentOf(ctx.seq, row.id); if (parent) list.querySelector(`.li[data-part="${CSS.escape(parent)}"]`)?.focus(); }
    }
  }

  const SHY_TIP = 'Hide in viewport only. It still renders in the export. Use Delete to remove it.';
  const SHOW_TIP = 'Hidden in the viewport. It still renders in the export. Click to show it.';

  /** The eye button of a row: click hides or shows the object in the viewport (never in exports). */
  function eyeButton(row) {
    const hidden = row.shy === 'self';
    const byParent = row.shy === 'parent';
    const tip = byParent ? 'Hidden in the viewport because its group is hidden. It still renders in the export. Click to hide this object on its own too.' : hidden ? SHOW_TIP : SHY_TIP;
    return h('button', {
      type: 'button', class: `eye${hidden ? ' off' : ''}${byParent ? ' dim' : ''}`, tabindex: '-1', title: tip, 'aria-label': hidden || byParent ? 'Show in viewport' : 'Hide in viewport', 'aria-pressed': String(hidden),
      'data-shy': row.shy || '',
      onClick: (e) => { e.stopPropagation(); ctx.scene.setShy([row.id], !hidden); },
      onDblclick: (e) => e.stopPropagation(),
    }, icon(hidden || byParent ? 'eyeoff' : 'eye'));
  }

  function rowView(row) {
    const isGroup = row.kind === 'group';
    const name = h('span', { class: 'grow name', title: `${row.name} (double-click or F2 to rename, right-click for more)` }, row.name);
    const el = h('div', {
      class: `li tree${ui.parts.has(row.id) ? ' on' : ''}${isGroup ? ' folder' : ''}`, 'data-part': row.id, 'data-kind': row.kind, draggable: 'true',
      role: 'treeitem', 'aria-level': String(row.depth + 1), 'aria-selected': String(ui.parts.has(row.id)), tabindex: row.id === focusId ? '0' : '-1',
      ...(isGroup ? { 'aria-expanded': String(!row.folded) } : {}),
      style: { paddingLeft: `${6 + row.depth * 14}px` },
      onFocus: () => { focusId = row.id; for (const li of list.querySelectorAll('.li')) li.tabIndex = li === el ? 0 : -1; },
      onKeydown: (e) => rowKey(e, row, name),
      onClick: (e) => select(row.id, e),
      onDblclick: (e) => { e.preventDefault(); startRename(row, name); },
      onContextmenu: (e) => {
        e.preventDefault();
        if (!ui.parts.has(row.id)) ctx.scene.select([row.id]);
        openContextMenu(e.clientX, e.clientY, row, name);
      },
      onDragstart: (e) => {
        dragIds = ui.parts.has(row.id) ? [...ui.parts] : [row.id];
        e.dataTransfer.setData('text/plain', dragIds.join(','));
        e.dataTransfer.effectAllowed = 'move';
        list.classList.add('dragging');
      },
      onDragend: () => { list.classList.remove('dragging'); dragIds = []; for (const x of list.querySelectorAll('.droptarget')) x.classList.remove('droptarget'); },
      onDragover: (e) => { e.preventDefault(); e.stopPropagation(); el.classList.add('droptarget'); },
      onDragleave: () => el.classList.remove('droptarget'),
      onDrop: (e) => {
        e.preventDefault();
        e.stopPropagation();
        el.classList.remove('droptarget');
        list.classList.remove('dragging');
        const target = isGroup ? row.id : parentOf(ctx.seq, row.id);
        ctx.scene.moveTo(dragged().filter((id) => id !== row.id), target);
      },
    },
    isGroup ? h('button', { type: 'button', class: 'twirl', tabindex: '-1', 'aria-label': row.folded ? 'Expand' : 'Collapse', 'data-folded': row.folded ? '1' : '0', onClick: (e) => {
      e.stopPropagation();
      setFolded(row.id, !row.folded);
    } }, icon('chev')) : h('span', { class: 'twirl-gap' }),
    icon(isGroup ? 'folder' : row.kind === 'primitive' ? row.prim : 'part', `kind ${row.kind}`),
    name,
    isGroup && row.folded ? h('span', { class: 'dim count' }, String(row.count)) : null,
    h('span', { class: 'flags' },
      row.mat ? h('span', { class: 'flag mat', title: isGroup ? 'Material assigned to this group' : 'Has its own material' }, icon('material')) : null,
      row.geo ? h('span', { class: 'flag geo', title: isGroup ? 'Group has its own geometry settings (Geometry tab)' : 'Has its own geometry settings (Geometry tab)' }, icon('geo')) : null,
      row.keys ? h('span', { class: 'flag key', title: 'Has keyframes' }, icon('key')) : null),
    row.color ? h('i', { class: 'swatch', style: { background: row.color }, title: `Source colour ${row.color}` }) : null,
    eyeButton(row));
    return el;
  }

  function render() {
    pruneFolded();
    const shape = structure();
    if (shape === lastStructure && lastModel) return;
    lastStructure = shape;
    const rows = model();
    const deleted = deletedOf(ctx.seq).length;
    const sig = JSON.stringify([rows, deleted]);
    if (sig === lastModel) return;
    lastModel = sig;
    const hadFocus = list.contains(document.activeElement);
    if (!rows.some((r) => r.id === focusId)) focusId = rows.find((r) => ui.parts.has(r.id))?.id ?? rows[0]?.id ?? null;
    const total = ctx.engine.getParts().length;
    head.textContent = `Parts${total ? ` (${total})` : ''}`;
    const rootDrop = h('div', {
      class: 'rootdrop', id: 'parts-root-drop', onDragover: (e) => { e.preventDefault(); rootDrop.classList.add('droptarget'); }, onDragleave: () => rootDrop.classList.remove('droptarget'),
      onDrop: (e) => { e.preventDefault(); rootDrop.classList.remove('droptarget'); list.classList.remove('dragging'); ctx.scene.moveTo(dragged(), null); },
    }, 'Drop here to move to the top level');
    const restore = deleted ? h('button', { type: 'button', class: 'btn restore-parts', id: 'parts-restore', title: 'Bring back every logo part you deleted', onClick: () => ctx.scene.restoreDeleted() }, icon('restore'), `Restore deleted parts (${deleted})`) : null;
    fill(list, rows.length ? [...rows.map(rowView), rootDrop, restore] : h('p', { class: 'hint' }, 'No logo loaded.'));
    if (hadFocus && focusId) list.querySelector(`.li[data-part="${CSS.escape(focusId)}"]`)?.focus();
    syncTools();
  }

  // ---- toolbar
  const head = h('h3', null, 'Parts');
  const menu = h('div', { class: 'addmenu', id: 'add-menu', hidden: true },
    PRIM_KINDS.map((k) => h('button', { type: 'button', class: 'btn', id: `add-${k}`, onClick: () => { menu.hidden = true; ctx.scene.addPrimitive(k); } }, icon(k), PRIMITIVE_DEFS[k].label)));
  const toolBtn = (id, iconName, label, title, onClick) => h('button', { type: 'button', class: 'btn icon-btn', id, title: `${label}: ${title}`, 'aria-label': label, onClick }, icon(iconName));
  const addBtn = toolBtn('parts-add', 'add', 'Add', 'Add a primitive shape', () => { menu.hidden = !menu.hidden; });
  const renameBtn = toolBtn('parts-rename', 'rename', 'Rename', 'Rename the selected group, shape or part (F2 or double-click)', () => renameSelected());
  const groupBtn = toolBtn('parts-group', 'group', 'Group', 'Group the selection (Cmd+G)', () => ctx.scene.group());
  const ungroupBtn = toolBtn('parts-ungroup', 'ungroup', 'Ungroup', 'dissolve the selected group, its contents stay where they are (Cmd+Shift+G)', () => ctx.scene.ungroup());
  const outBtn = toolBtn('parts-out', 'out', 'Remove from group', 'Take the selection out of its group', () => ctx.scene.removeFromGroup());
  const delBtn = toolBtn('parts-delete', 'trash', 'Delete', 'Delete the selection. A group is deleted together with everything in it, logo parts included. Undo (Cmd+Z) or "Restore deleted parts" brings logo parts back (Delete)', () => ctx.scene.remove());
  const tools = h('div', { class: 'tree-tools', id: 'parts-tools' }, addBtn, renameBtn, groupBtn, ungroupBtn, outBtn, delBtn);

  function syncTools() {
    const ids = ctx.scene.selection();
    const seq = ctx.seq;
    addBtn.disabled = !ui.hasLogo;
    renameBtn.disabled = !ids.length;
    groupBtn.disabled = !ids.length;
    ungroupBtn.disabled = !ids.some((id) => kindOf(seq, id) === 'group');
    outBtn.disabled = !ids.some((id) => parentOf(seq, id));
    delBtn.disabled = !ids.length;
  }

  /** Rename the primary selected object in place (unfolds the groups that hide its row). */
  function renameSelected() {
    const id = ctx.scene.selection().at(-1);
    if (!id) return;
    for (let p = parentOf(ctx.seq, id); p; p = parentOf(ctx.seq, p)) ui.folded.delete(p);
    render();
    const span = list.querySelector(`.li[data-part="${CSS.escape(id)}"] .name`);
    if (span) startRename({ id, name: span.textContent }, span);
  }
  ctx.renameSelected = renameSelected;

  // ---- right-click menu
  const menuEl = h('div', { class: 'ctxmenu', id: 'parts-menu', role: 'menu', hidden: true });
  document.body.append(menuEl);
  const closeMenu = () => { menuEl.hidden = true; };
  function openContextMenu(x, y) {
    const ids = ctx.scene.selection();
    const seq = ctx.seq;
    const allShy = ids.length > 0 && ids.every((id) => shyState(seq, id) === 'self');
    const item = (label, key, enabled, run, id) => h('button', { type: 'button', role: 'menuitem', class: 'ctx-item', id, disabled: !enabled, onClick: () => { closeMenu(); run(); } }, h('span', { class: 'grow' }, label), key ? h('kbd', null, key) : null);
    fill(menuEl, [
      item('Rename', 'F2', ids.length > 0, renameSelected, 'ctx-rename'),
      h('div', { class: 'ctx-sep' }),
      item('Group', 'Cmd+G', ids.length > 0, () => ctx.scene.group(), 'ctx-group'),
      item('Ungroup', 'Cmd+Shift+G', ids.some((id) => kindOf(seq, id) === 'group'), () => ctx.scene.ungroup(), 'ctx-ungroup'),
      item('Remove from group', null, ids.some((id) => parentOf(seq, id)), () => ctx.scene.removeFromGroup(), 'ctx-out'),
      h('div', { class: 'ctx-sep' }),
      item(allShy ? 'Show in viewport' : 'Hide in viewport', 'H', ids.length > 0, () => ctx.scene.toggleShy(), 'ctx-shy'),
      item('Show all', 'Alt+H', shyOf(seq).length > 0, () => ctx.scene.showAll(), 'ctx-show-all'),
      h('div', { class: 'ctx-sep' }),
      item('Delete', 'Del', ids.length > 0, () => ctx.scene.remove(), 'ctx-delete'),
      item('Restore deleted parts', null, deletedOf(seq).length > 0, () => ctx.scene.restoreDeleted(), 'ctx-restore')]);
    menuEl.hidden = false;
    const r = menuEl.getBoundingClientRect();
    Object.assign(menuEl.style, { left: `${Math.max(4, Math.min(x, window.innerWidth - r.width - 4))}px`, top: `${Math.max(4, Math.min(y, window.innerHeight - r.height - 4))}px` });
    menuEl.querySelector('.ctx-item:not(:disabled)')?.focus();
  }
  menuEl.addEventListener('keydown', (e) => {
    const items = [...menuEl.querySelectorAll('.ctx-item:not(:disabled)')];
    const i = items.indexOf(document.activeElement);
    if (e.key === 'Escape') { e.stopPropagation(); closeMenu(); } else if (e.key === 'ArrowDown') { e.preventDefault(); items[(i + 1) % items.length]?.focus(); } else if (e.key === 'ArrowUp') { e.preventDefault(); items[(i + items.length - 1) % items.length]?.focus(); }
  });
  document.addEventListener('pointerdown', (e) => { if (!menuEl.hidden && !menuEl.contains(e.target)) closeMenu(); }, true);
  window.addEventListener('blur', closeMenu);
  list.addEventListener('scroll', closeMenu);

  ctx.store.on('change', render);
  ctx.engine.on('sequence', render);
  ctx.engine.on('logo', () => { lastModel = ''; lastStructure = ''; render(); });
  ui.on('parts', () => {
    for (const li of list.querySelectorAll('.li')) {
      li.classList.toggle('on', ui.parts.has(li.dataset.part));
      li.setAttribute('aria-selected', String(ui.parts.has(li.dataset.part)));
    }
    syncTools();
  });
  ui.on('hasLogo', syncTools);
  document.addEventListener('click', (e) => { if (!menu.hidden && !e.target.closest('#add-menu, #parts-add')) menu.hidden = true; });
  render();

  return { head, tools, menu, list, render };
}
