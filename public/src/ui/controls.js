import { h, clamp } from './dom.js';

const trimNum = (v, d) => (Number.isFinite(v) ? v.toFixed(d) : '');

/** Collects controls and the getter that feeds each, so a panel can refresh all of them in one call. */
export class Binder {
  items = [];
  add(ctl, get) { this.items.push([ctl, get]); return ctl; }
  refresh() { for (const [c, g] of this.items) c.set(g()); }
}

export function button(label, onClick, { title, cls = '', id, disabled } = {}) {
  return h('button', { class: `btn ${cls}`.trim(), type: 'button', title, id, disabled, onClick }, label);
}

export function iconButton(glyph, title, onClick, cls = '') {
  return h('button', { class: `btn icon ${cls}`.trim(), type: 'button', title, 'aria-label': title, onClick }, glyph);
}

/**
 * Numeric input: drag horizontally to scrub, arrow keys step (Shift x10, Alt x0.1), double-click resets to `def`.
 * @param {{value?:number,min?:number,max?:number,step?:number,decimals?:number,def?:number,unit?:string,onInput?:(v:number)=>void,onCommit?:(v:number)=>void,title?:string}} o
 */
export function numberField(o = {}) {
  const { min = -Infinity, max = Infinity, step = 0.1, decimals = 2, def, unit, onInput, onCommit, title } = o;
  let value = o.value ?? 0;
  const input = h('input', { class: 'num', type: 'text', inputmode: 'decimal', spellcheck: 'false', autocomplete: 'off', title });
  const wrap = h('span', { class: 'numwrap' }, input, unit ? h('span', { class: 'unit' }, unit) : null);
  const show = () => { input.value = trimNum(value, decimals); };
  const apply = (v, commit) => {
    value = clamp(v, min, max);
    show();
    onInput?.(value);
    if (commit) onCommit?.(value);
  };
  let drag = null;
  input.addEventListener('pointerdown', (e) => {
    if (document.activeElement === input || e.button !== 0) return;
    drag = { x: e.clientX, start: value, moved: false };
    input.setPointerCapture(e.pointerId);
  });
  input.addEventListener('pointermove', (e) => {
    if (!drag) return;
    const dx = e.clientX - drag.x;
    if (!drag.moved && Math.abs(dx) < 3) return;
    drag.moved = true;
    input.classList.add('scrub');
    const mult = e.shiftKey ? 10 : e.altKey ? 0.1 : 1;
    const raw = drag.start + dx * step * mult * 0.5;
    const q = step * mult * 0.1;
    apply(Math.round(raw / q) * q, false);
  });
  const end = (e) => {
    if (!drag) return;
    const d = drag;
    drag = null;
    input.classList.remove('scrub');
    if (e.type === 'pointercancel') return;
    if (d.moved) onCommit?.(value);
    else { input.focus(); input.select(); }
  };
  input.addEventListener('pointerup', end);
  input.addEventListener('pointercancel', end);
  input.addEventListener('dblclick', () => { if (def !== undefined) apply(def, true); });
  const commit = () => {
    const n = Number(input.value.trim().replace(',', '.'));
    if (input.value.trim() !== '' && Number.isFinite(n) && Math.abs(n - value) > 1e-9) apply(n, true);
    else show();
  };
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { commit(); input.select(); e.stopPropagation(); }
    else if (e.key === 'Escape') { show(); input.blur(); }
    else if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
      e.preventDefault();
      const mult = e.shiftKey ? 10 : e.altKey ? 0.1 : 1;
      const q = Math.max(step * mult, 10 ** -decimals);
      apply(Math.round((value + (e.key === 'ArrowUp' ? q : -q)) / q) * q, true);
    }
  });
  input.addEventListener('blur', commit);
  show();
  return {
    el: wrap, input,
    get: () => value,
    set(v) { if (v === undefined || v === null || document.activeElement === input || drag) return; value = v; show(); },
  };
}

/** Range slider with a numeric field. */
export function slider(o = {}) {
  const { min = 0, max = 1, step = 0.01, decimals = 2, onInput, onCommit } = o;
  const range = h('input', { class: 'range', type: 'range', min, max, step });
  const num = numberField({
    ...o, min: -Infinity, max: Infinity, step,
    onInput: (v) => { range.value = v; onInput?.(v); },
    onCommit,
  });
  range.value = o.value ?? 0;
  range.addEventListener('input', () => {
    const v = Number(range.value);
    num.input.value = trimNum(v, decimals);
    num.set(v);
    onInput?.(v);
  });
  range.addEventListener('change', () => onCommit?.(Number(range.value)));
  range.addEventListener('dblclick', () => { if (o.def !== undefined) { range.value = o.def; num.set(o.def); onInput?.(o.def); onCommit?.(o.def); } });
  return {
    el: h('span', { class: 'sliderwrap' }, range, num.el), range, input: num.input,
    get: () => num.get(),
    set(v) { if (v === undefined || v === null) return; range.value = v; num.set(v); },
  };
}

/** Colour picker + hex field. Values are '#rrggbb'. */
export function colorField({ value = '#ffffff', onInput, onCommit } = {}) {
  const pick = h('input', { class: 'color', type: 'color', value });
  const hex = h('input', { class: 'hex', type: 'text', spellcheck: 'false', value, maxlength: 7 });
  pick.addEventListener('input', () => { hex.value = pick.value; onInput?.(pick.value); });
  pick.addEventListener('change', () => onCommit?.(pick.value));
  hex.addEventListener('change', () => {
    const v = hex.value.trim().startsWith('#') ? hex.value.trim() : `#${hex.value.trim()}`;
    if (/^#[0-9a-f]{6}$/i.test(v)) { pick.value = v.toLowerCase(); hex.value = pick.value; onInput?.(pick.value); onCommit?.(pick.value); } else hex.value = pick.value;
  });
  return {
    el: h('span', { class: 'colorwrap' }, pick, hex), pick,
    get: () => pick.value,
    set(v) { if (!v || document.activeElement === pick) return; pick.value = v; hex.value = v; },
  };
}

/** @param {{options:(string|{value:string,label:string})[], value?:string, onChange?:(v:string)=>void, id?:string}} o */
export function selectField({ options, value, onChange, id, title }) {
  const sel = h('select', { class: 'select', id, title });
  for (const opt of options) {
    const { value: v, label } = typeof opt === 'string' ? { value: opt, label: opt } : opt;
    sel.append(h('option', { value: v }, label));
  }
  if (value !== undefined) sel.value = value;
  sel.addEventListener('change', () => onChange?.(sel.value));
  return { el: sel, get: () => sel.value, set(v) { if (v !== undefined && v !== null && sel.value !== v) sel.value = v; } };
}

export function toggle({ value = false, label, onChange, id, title } = {}) {
  const cb = h('input', { type: 'checkbox', checked: value, id });
  cb.addEventListener('change', () => onChange?.(cb.checked));
  return {
    el: h('label', { class: 'toggle', title }, cb, h('span', { class: 'box' }), label ? h('span', null, label) : null),
    input: cb, get: () => cb.checked, set(v) { cb.checked = !!v; },
  };
}

/** Segmented button group. */
export function segmented({ options, value, onChange, id }) {
  const btns = options.map((o) => {
    const { value: v, label, title } = typeof o === 'string' ? { value: o, label: o } : o;
    return h('button', { type: 'button', class: 'seg-btn', 'data-value': v, title, onClick: () => { set(v); onChange?.(v); } }, label);
  });
  const el = h('div', { class: 'seg', id }, btns);
  function set(v) { for (const b of btns) b.classList.toggle('on', b.dataset.value === v); }
  set(value);
  return { el, get: () => btns.find((b) => b.classList.contains('on'))?.dataset.value, set };
}

/** Three numeric fields (X Y Z). */
export function vec3Field({ value = [0, 0, 0], step = 0.1, decimals = 2, def = [0, 0, 0], labels = ['X', 'Y', 'Z'], onInput, onCommit } = {}) {
  const v = value.slice();
  const fields = labels.map((l, i) => numberField({
    value: v[i], step, decimals, def: def[i],
    onInput: (x) => { v[i] = x; onInput?.(v.slice()); },
    onCommit: (x) => { v[i] = x; onCommit?.(v.slice()); },
  }));
  return {
    el: h('span', { class: 'vec' }, fields.map((f, i) => h('span', { class: 'vecitem' }, h('i', { class: `axis a${i}` }, labels[i]), f.el))),
    fields, get: () => v.slice(),
    set(nv) { if (!nv) return; nv.forEach((x, i) => { v[i] = x; fields[i].set(x); }); },
  };
}

/**
 * Keyframe button: hollow diamond = no keys, outlined = animated but not keyed here, filled = key at playhead.
 * @param {{state:()=>'none'|'some'|'at', toggle:()=>void, title?:string}} o
 */
export function keyButton({ state, toggle: onToggle, title = 'Add / remove keyframe at playhead' }) {
  const el = h('button', { type: 'button', class: 'keybtn', title, 'aria-label': title, onClick: () => { onToggle(); update(); } }, h('i'));
  function update() { el.dataset.state = state(); }
  update();
  return { el, update, set: update };
}

/** Labelled row: label | control | optional trailing element (e.g. key button). */
export function row(label, control, trailing, title) {
  return h('div', { class: 'row' },
    h('label', { class: 'lbl', title: title || label }, label),
    h('div', { class: 'ctl' }, control.el || control),
    h('div', { class: 'trail' }, trailing ? (trailing.el || trailing) : null));
}

const openState = new Map();

/** Collapsible section. */
export function section(title, body, { id = title, open = true, actions } = {}) {
  const isOpen = openState.has(id) ? openState.get(id) : open;
  const el = h('section', { class: 'sect', 'data-open': isOpen ? '1' : '0' },
    h('header', { class: 'sect-head', onClick: (e) => {
      if (e.target.closest('button')) return;
      const next = el.dataset.open !== '1';
      el.dataset.open = next ? '1' : '0';
      openState.set(id, next);
    } }, h('i', { class: 'chev' }), h('span', null, title), h('span', { class: 'grow' }), actions || null),
    h('div', { class: 'sect-body' }, body));
  return el;
}

export function toast(msg, ms = 4200) {
  let host = document.getElementById('toasts');
  if (!host) { host = h('div', { id: 'toasts' }); document.body.append(host); }
  if ([...host.children].some((c) => c.textContent === msg)) return;
  const t = h('div', { class: 'toast', role: 'status' }, msg);
  host.append(t);
  setTimeout(() => t.remove(), ms);
}
