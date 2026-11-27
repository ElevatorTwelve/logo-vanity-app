import { h } from './dom.js';
import { numberField, selectField } from './controls.js';
import { EASINGS, ease, isBezierSpec, sampleEase } from '../easing.js';

const W = 260, H = 150;
const PAD = { l: 24, r: 10, t: 10, b: 18 };
const CUSTOM = 'custom';
const DEFAULT_CUSTOM = [0.33, 0, 0.2, 1];
const Y_LIMIT = [-0.75, 1.75];

/** One-click starting shapes for a custom curve. */
export const CURVE_SHAPES = [
  { label: 'Linear', value: [0, 0, 1, 1] },
  { label: 'Ease out', value: [0.16, 1, 0.3, 1] },
  { label: 'Ease in', value: [0.7, 0, 0.84, 0] },
  { label: 'In-out', value: [0.65, 0, 0.35, 1] },
  { label: 'Overshoot', value: [0.34, 1.56, 0.64, 1] },
  { label: 'Anticipate', value: [0.36, -0.5, 0.64, 1] },
];

let gestureCount = 0;
let editorCount = 0;
const round = (v) => Math.round(v * 1000) / 1000;
const cssOf = (style) => (name, fallback) => style.getPropertyValue(name).trim() || fallback;

/**
 * Compact ease-curve box: draws value over time for any named ease or custom cubic-bezier, with a dot that follows the
 * playhead. "Custom" shows two draggable bezier handles (Y may overshoot), numeric fields and one-click shapes.
 * The spec it edits is a name or [x1,y1,x2,y2].
 * @param {{
 *   id?:string, label?:string, allowDefault?:boolean,
 *   progress?:()=>(number|null),
 *   onInput?:(spec:(string|number[]|undefined), gesture?:string)=>void,
 *   onCommit?:(spec:(string|number[]|undefined))=>void,
 * }} o `progress` returns 0..1 position inside the eased segment (or null to hide the dot); `gesture` is a unique
 *   coalescing key during one handle drag (so the whole drag is one undo step)
 * @returns {{el:HTMLElement, get:()=>(string|number[]|undefined), set:(spec:(string|number[]|undefined))=>void}}
 */
export function createCurveEditor({ id, allowDefault = false, progress, onInput, onCommit } = {}) {
  let value = allowDefault ? undefined : 'linear';
  let lastCustom = DEFAULT_CUSTOM.slice();
  let drag = null;
  const instance = ++editorCount;
  let drawn = '';

  const names = Object.keys(EASINGS);
  const select = selectField({
    id: id ? `${id}-select` : undefined,
    options: [...(allowDefault ? [{ value: '', label: 'default' }] : []), ...names, { value: CUSTOM, label: 'Custom bezier' }],
    onChange: (v) => {
      if (v === CUSTOM) emit(lastCustom.slice(), undefined, true);
      else emit(v === '' ? undefined : v, undefined, true);
    },
  });
  const canvas = h('canvas', { class: 'curve-canvas', width: W * 2, height: H * 2, id: id ? `${id}-canvas` : undefined });
  const ctx2 = canvas.getContext('2d');

  const fields = ['x1', 'y1', 'x2', 'y2'].map((name, n) => numberField({
    min: n % 2 ? -2 : 0, max: n % 2 ? 3 : 1, step: 0.05, decimals: 2,
    onInput: (v) => {
      const next = (isBezierSpec(value) ? value : lastCustom).slice();
      next[n] = v;
      emit(next, `curve.field.${instance}.${n}`);
    },
  }));
  const fieldRow = h('div', { class: 'curve-fields', id: id ? `${id}-fields` : undefined },
    fields.map((f, n) => h('label', { class: 'curve-field' }, h('span', { class: 'dim' }, ['x1', 'y1', 'x2', 'y2'][n]), f.el)));
  const shapes = h('div', { class: 'curve-shapes' }, CURVE_SHAPES.map((s) =>
    h('button', { type: 'button', class: 'btn', title: `[${s.value.join(', ')}]`, onClick: () => emit(s.value.slice(), undefined, true) }, s.label)));
  const custom = h('div', { class: 'curve-custom', hidden: true }, fieldRow, shapes);
  const el = h('div', { class: 'curve-ed', id }, select.el, canvas, custom);

  function emit(spec, key, commit) {
    if (isBezierSpec(spec)) {
      spec = spec.map(round);
      lastCustom = spec.slice();
    }
    value = spec;
    sync();
    onInput?.(spec, key);
    if (commit) onCommit?.(spec);
  }

  const isCustom = () => isBezierSpec(value);
  const resolved = () => (value === undefined ? 'linear' : value);

  function range() {
    const samples = sampleEase(resolved(), 96);
    let lo = Math.min(0, ...samples), hi = Math.max(1, ...samples);
    if (isCustom()) {
      lo = Math.min(Y_LIMIT[0], lo, value[1], value[3]);
      hi = Math.max(Y_LIMIT[1], hi, value[1], value[3]);
    }
    const padY = (hi - lo) * 0.06;
    return { lo: lo - padY, hi: hi + padY, samples };
  }
  let frozen = null;

  const px = (x) => PAD.l + x * (W - PAD.l - PAD.r);
  const py = (y, r) => H - PAD.b - ((y - r.lo) / (r.hi - r.lo)) * (H - PAD.t - PAD.b);

  /**
   * Repaint when something visible changed. Hidden or detached editors skip the work and repaint when shown again
   * (`redraw`); an unchanged curve and playhead position are not repainted.
   */
  function draw(force = false) {
    if (!canvas.getClientRects().length) { drawn = ''; return; }
    const u = progress?.();
    const key = JSON.stringify([value, drag ? 1 : 0, Number.isFinite(u) ? Math.round(Math.min(1, Math.max(0, u)) * 1000) : null]);
    if (!force && key === drawn) return;
    drawn = key;
    paint(u);
  }

  function paint(u) {
    const r = frozen || range();
    const css = cssOf(getComputedStyle(document.documentElement));
    const ink = css('--text', '#cfd2d7'), dim = css('--faint', '#50545b'), accent = css('--accent', '#5aa3e0'), line = css('--line-2', '#33363c');
    const c = ctx2;
    c.setTransform(2, 0, 0, 2, 0, 0);
    c.clearRect(0, 0, W, H);
    c.fillStyle = css('--field', '#0f1013');
    c.fillRect(0, 0, W, H);
    c.lineWidth = 1;
    c.strokeStyle = line;
    c.font = '9px ui-monospace, Menlo, monospace';
    c.fillStyle = dim;
    c.textBaseline = 'middle';
    c.textAlign = 'right';
    for (const yv of [0, 1]) {
      const y = Math.round(py(yv, r)) + 0.5;
      c.beginPath(); c.moveTo(PAD.l, y); c.lineTo(W - PAD.r, y); c.stroke();
      c.fillText(String(yv), PAD.l - 4, y);
    }
    c.textAlign = 'center';
    c.textBaseline = 'top';
    for (const xv of [0, 0.5, 1]) {
      const x = Math.round(px(xv)) + 0.5;
      c.beginPath(); c.moveTo(x, PAD.t); c.lineTo(x, H - PAD.b); c.stroke();
      c.fillText(xv === 0.5 ? 'time' : String(xv), x, H - PAD.b + 4);
    }
    c.strokeStyle = dim;
    c.setLineDash([3, 3]);
    c.beginPath(); c.moveTo(px(0), py(0, r)); c.lineTo(px(1), py(1, r)); c.stroke();
    c.setLineDash([]);

    if (isCustom()) {
      c.strokeStyle = dim;
      c.beginPath();
      c.moveTo(px(0), py(0, r)); c.lineTo(px(value[0]), py(value[1], r));
      c.moveTo(px(1), py(1, r)); c.lineTo(px(value[2]), py(value[3], r));
      c.stroke();
    }

    c.save();
    c.beginPath();
    c.rect(PAD.l - 1, 0, W - PAD.l - PAD.r + 2, H);
    c.clip();
    c.strokeStyle = accent;
    c.lineWidth = 2;
    c.lineJoin = 'round';
    c.beginPath();
    r.samples.forEach((v, i) => {
      const x = px(i / (r.samples.length - 1)), y = py(v, r);
      if (i) c.lineTo(x, y); else c.moveTo(x, y);
    });
    c.stroke();
    c.restore();

    if (isCustom()) {
      for (const [x, y] of [[value[0], value[1]], [value[2], value[3]]]) {
        c.beginPath();
        c.arc(px(x), py(y, r), 5, 0, Math.PI * 2);
        c.fillStyle = css('--panel', '#131417');
        c.fill();
        c.strokeStyle = ink;
        c.lineWidth = 1.5;
        c.stroke();
      }
    }

    if (u !== null && u !== undefined && Number.isFinite(u)) {
      const uu = Math.min(1, Math.max(0, u));
      const v = ease(resolved(), uu);
      c.strokeStyle = line;
      c.lineWidth = 1;
      c.beginPath(); c.moveTo(px(uu), PAD.t); c.lineTo(px(uu), H - PAD.b); c.stroke();
      c.beginPath();
      c.arc(px(uu), py(v, r), 4, 0, Math.PI * 2);
      c.fillStyle = css('--warn', '#d8a657');
      c.fill();
    }
  }

  function sync() {
    const c = isCustom();
    select.set(c ? CUSTOM : value === undefined ? '' : typeof value === 'string' && EASINGS[value] ? value : 'linear');
    custom.hidden = !c;
    if (c) value.forEach((v, n) => fields[n].set(v));
    draw();
  }

  const local = (e) => {
    const b = canvas.getBoundingClientRect();
    return [((e.clientX - b.left) / b.width) * W, ((e.clientY - b.top) / b.height) * H];
  };

  canvas.addEventListener('pointerdown', (e) => {
    if (!isCustom() || e.button !== 0) return;
    const [mx, my] = local(e);
    const r = range();
    const hit = [[0, 1], [2, 3]].map(([xi, yi]) => ({ xi, yi, d: Math.hypot(px(value[xi]) - mx, py(value[yi], r) - my) })).sort((a, b) => a.d - b.d)[0];
    if (hit.d > 14) return;
    frozen = r;
    drag = { ...hit, key: `drag:curve:${++gestureCount}` };
    canvas.setPointerCapture(e.pointerId);
    e.preventDefault();
  });
  canvas.addEventListener('pointermove', (e) => {
    if (!drag) return;
    const [mx, my] = local(e);
    const r = frozen;
    const x = Math.min(1, Math.max(0, (mx - PAD.l) / (W - PAD.l - PAD.r)));
    const yRaw = r.lo + ((H - PAD.b - my) / (H - PAD.t - PAD.b)) * (r.hi - r.lo);
    const next = value.slice();
    next[drag.xi] = x;
    next[drag.yi] = Math.min(Y_LIMIT[1] + 0.5, Math.max(Y_LIMIT[0] - 0.5, yRaw));
    emit(next, drag.key);
  });
  const end = (e) => {
    if (!drag) return;
    drag = null;
    frozen = null;
    if (e.type === 'pointerup') onCommit?.(value);
    draw();
  };
  canvas.addEventListener('pointerup', end);
  canvas.addEventListener('pointercancel', end);
  canvas.addEventListener('lostpointercapture', end);

  sync();
  return {
    el,
    select,
    /** Repaint now (call after the editor becomes visible). */
    redraw: () => draw(true),
    get: () => value,
    set(spec) {
      if (drag) return;
      if (spec === undefined && !allowDefault) spec = 'linear';
      value = spec;
      if (isBezierSpec(spec)) lastCustom = spec.slice();
      sync();
    },
  };
}
