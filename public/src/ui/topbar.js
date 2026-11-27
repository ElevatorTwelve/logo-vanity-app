import { h, fill } from './dom.js';
import { button, iconButton, segmented, toggle } from './controls.js';
import { ui } from './session.js';

/** Top bar: project name, mode and camera toggles, history, project file actions, viewport background. */
export function createTopbar(ctx) {
  const root = document.getElementById('topbar');
  const name = h('input', { class: 'text name', id: 'project-name', 'aria-label': 'Project name', value: ctx.seq.name, onChange: (e) => ctx.edit((s) => { s.name = e.target.value.trim() || 'Untitled'; }) });
  const mode = segmented({ id: 'mode-toggle', options: [{ value: 'inspect', label: 'Inspect', title: 'Clay model, free orbit (view menu in the viewport corner)' }, { value: 'sequence', label: 'Sequence', title: 'Full shot with materials, lights and animation' }], value: ui.mode, onChange: (v) => ctx.setMode(v) });
  const undo = iconButton('Undo', 'Undo (Cmd+Z)', () => ctx.store.undo());
  const redo = iconButton('Redo', 'Redo (Shift+Cmd+Z)', () => ctx.store.redo());
  undo.id = 'undo';
  redo.id = 'redo';
  const projectInput = h('input', { type: 'file', id: 'project-input', accept: '.json,application/json', class: 'visually-hidden', onChange: async (e) => {
    const f = e.target.files[0];
    e.target.value = '';
    if (!f) return;
    try { await ctx.project.load(f); } catch (err) { ctx.toast(err.message); }
  } });
  const bg = segmented({ id: 'bg-toggle', options: [{ value: 'checker', label: 'Checker' }, { value: 'black', label: 'Black' }, { value: 'white', label: 'White' }, { value: 'custom', label: 'Colour' }], value: ui.background, onChange: (v) => ui.set('background', v) });
  const bgColor = h('input', { type: 'color', class: 'color', id: 'bg-color', value: ui.customBackground, title: 'Custom background colour', onInput: (e) => { ui.set('customBackground', e.target.value); ui.set('background', 'custom'); bg.set('custom'); } });
  const safe = toggle({ id: 'toggle-safe', value: ui.safeFrame, label: 'Safe frame', onChange: (v) => ui.set('safeFrame', v) });
  const status = h('span', { class: 'status-line', id: 'status', role: 'status' });

  fill(root,
    h('b', { class: 'brand' }, 'Vertice-3D'), name,
    h('span', { class: 'sep' }), mode.el,
    h('span', { class: 'sep' }), undo, redo,
    h('span', { class: 'sep' }), button('Open', () => projectInput.click(), { id: 'project-open', title: 'Open a project file' }), button('Save', () => ctx.project.save(), { id: 'project-save', title: 'Save project JSON (Cmd+S)' }), projectInput,
    h('span', { class: 'grow' }), status,
    safe.el, bg.el, bgColor,
    button('Export', () => ctx.showTab('export'), { id: 'top-export', cls: 'primary' }));

  const sync = () => {
    mode.set(ui.mode);
    undo.disabled = !ctx.store.canUndo;
    redo.disabled = !ctx.store.canRedo;
    if (document.activeElement !== name) name.value = ctx.seq.name;
    bgColor.classList.toggle('on', ui.background === 'custom');
  };
  ctx.store.on('change', sync);
  ui.on('any', sync);
  sync();
  return { setStatus: (msg) => { status.textContent = msg; } };
}
