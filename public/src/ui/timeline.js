import { h, fill, clamp } from './dom.js';
import { button, iconButton, numberField, selectField, toggle } from './controls.js';
import { createCurveEditor } from './curve-editor.js';
import { ui } from './session.js';
import { trackRows, rowKeys, moveKey, describe, parseLightRow, parseObjectRow, parsePartProgressRow, FILL_LIGHT_TYPES } from './tracks-model.js';

const MIN_LABEL_PX = 70;
const MIN_FRAMES_VISIBLE = 4;
/** 1-2-5 ladder of ruler steps in seconds, from a millisecond up to ten minutes. */
const STEPS = [];
for (let e = -3; e <= 2; e++) for (const m of [1, 2, 5]) STEPS.push(m * 10 ** e);
STEPS.push(...[300, 600]);
const CAM_INTERP = ['linear', 'bezier'];
const PROP_INTERP = ['linear', 'smooth', 'step', 'bezier'];

/** Bottom dock: transport, ruler, playhead and keyframe / animation rows. */
export function createTimeline(ctx) {
  const root = document.getElementById('timeline');
  const labels = h('div', { class: 'tl-labels' });
  const lanes = h('div', { class: 'tl-lanes' });
  const playhead = h('div', { class: 'tl-playhead', id: 'playhead' });
  const scroll = h('div', { class: 'tl-scroll' }, h('div', { class: 'tl-grid' }, labels, lanes));
  const bar = h('div', { class: 'tl-bar' });
  fill(root, bar, scroll);
  const duration = () => ctx.seq.meta.duration;
  const partName = (id) => ctx.engine.getParts().find((p) => p.id === id)?.name;
  const overviewThumb = h('i');
  const overview = h('div', { class: 'tl-overview', id: 'tl-overview' }, overviewThumb);
  root.insertBefore(overview, scroll);

  /** Visible time window: `fit` keeps it equal to the whole duration. */
  const view = { start: 0, span: 1, fit: true };
  const minSpan = () => Math.min(duration(), MIN_FRAMES_VISIBLE / ctx.seq.meta.fps);
  function clampView() {
    const d = duration();
    if (view.fit) { view.start = 0; view.span = d; return; }
    view.span = clamp(view.span, minSpan(), d);
    view.start = clamp(view.start, 0, d - view.span);
    if (view.span >= d - 1e-9) view.fit = true;
  }

  // ---- transport bar
  const frameField = numberField({ min: 0, step: 1, decimals: 0, onInput: (v) => ctx.setTime(v / ctx.seq.meta.fps) });
  frameField.input.id = 'tl-frame';
  const timeLabel = h('span', { class: 'mono dim', id: 'tl-time' });
  const durField = numberField({ min: 0.5, max: 600, step: 0.1, decimals: 2, unit: 's', onInput: (v) => ctx.edit((s) => { s.meta.duration = v; }, 'meta.duration') });
  durField.input.id = 'tl-duration';
  const fpsField = numberField({ min: 1, max: 120, step: 1, decimals: 0, unit: 'fps', onInput: (v) => ctx.edit((s) => { s.meta.fps = Math.round(v); }, 'meta.fps') });
  fpsField.input.id = 'tl-fps';
  const playBtn = iconButton('Play', 'Play / pause (Space)', () => ui.set('playing', !ui.playing));
  playBtn.id = 'tl-play';
  const loopT = toggle({ value: ui.loop, label: 'Loop', onChange: (v) => ui.set('loop', v) });
  const keyEditor = h('div', { class: 'tl-keyedit', id: 'tl-keyedit' });
  const step = (n) => ctx.setTime(ctx.snap(ui.time) + n / ctx.seq.meta.fps);
  fill(bar,
    iconButton('|<', 'Go to start (Home)', () => ctx.setTime(0)),
    iconButton('<', 'Previous frame (Left)', () => step(-1)),
    playBtn,
    iconButton('>', 'Next frame (Right)', () => step(1)),
    iconButton('>|', 'Go to end (End)', () => ctx.setTime(duration())),
    loopT.el,
    h('span', { class: 'lbl' }, 'Frame'), frameField.el, timeLabel,
    h('span', { class: 'grow' }),
    keyEditor,
    iconButton('-', 'Zoom out', () => zoomAt(0.5, 1.6)), iconButton('+', 'Zoom in', () => zoomAt(0.5, 1 / 1.6)),
    iconButton('Fit', 'Fit the whole duration', () => fitView()),
    h('span', { class: 'lbl' }, 'Duration'), durField.el, fpsField.el);

  // ---- geometry helpers
  const xToTime = (x) => {
    const r = lanes.getBoundingClientRect();
    return ctx.snap(clamp(view.start + ((x - r.left) / r.width) * view.span, 0, duration()));
  };
  const pct = (t) => `${clamp(((t - view.start) / view.span) * 100, -1000, 1100).toFixed(3)}%`;

  // ---- zoom and pan
  function setView(next) {
    Object.assign(view, next);
    rebuild();
  }
  function fitView() { setView({ fit: true }); }
  /** Zoom by `factor` (>1 zooms out) keeping the time under fraction `frac` of the lane width fixed. */
  function zoomAt(frac, factor) {
    const t = view.start + frac * view.span;
    const span = clamp(view.span * factor, minSpan(), duration());
    setView({ fit: false, span, start: t - frac * span });
  }
  const panBy = (dt) => { if (!view.fit) setView({ start: view.start + dt }); };

  scroll.addEventListener('wheel', (e) => {
    const r = lanes.getBoundingClientRect();
    const frac = clamp((e.clientX - r.left) / r.width, 0, 1);
    if (e.ctrlKey || e.metaKey || e.altKey || e.target.closest('.tl-ruler')) {
      e.preventDefault();
      zoomAt(frac, Math.exp(clamp(e.deltaY, -50, 50) * (e.ctrlKey ? 0.012 : 0.006)));
    } else if (Math.abs(e.deltaX) > Math.abs(e.deltaY) || e.shiftKey) {
      e.preventDefault();
      panBy(((e.shiftKey && !e.deltaX ? e.deltaY : e.deltaX) / r.width) * view.span);
    }
  }, { passive: false });

  /** Middle-button drag pans the window. */
  scroll.addEventListener('pointerdown', (e) => {
    if (e.button !== 1 || view.fit) return;
    e.preventDefault();
    const x0 = e.clientX, start0 = view.start;
    track(e, (ev) => setView({ start: start0 - ((ev.clientX - x0) / lanes.getBoundingClientRect().width) * view.span }));
  });

  overview.addEventListener('pointerdown', (e) => {
    if (e.button !== 0 || view.fit) return;
    const r = overview.getBoundingClientRect();
    const toTime = (x) => ((x - r.left) / r.width) * duration();
    const grabbed = e.target === overviewThumb;
    const offset = grabbed ? toTime(e.clientX) - view.start : view.span / 2;
    setView({ start: toTime(e.clientX) - offset });
    track(e, (ev) => setView({ start: toTime(ev.clientX) - offset }));
  });

  function track(e, onMove, onEnd) {
    const move = (ev) => onMove(ev);
    const up = (ev) => { window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up); onEnd?.(ev); };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  }

  const scrub = (e) => {
    if (e.button !== 0) return;
    ctx.setTime(xToTime(e.clientX));
    track(e, (ev) => ctx.setTime(xToTime(ev.clientX)));
  };

  function selectKey(row, index) {
    ui.set('key', { row, index, t: rowKeys(ctx.seq, row)?.[index]?.t });
    const light = parseLightRow(row);
    const object = parseObjectRow(row) || parsePartProgressRow(row);
    if (object) {
      if (!ui.parts.has(object.id) || ui.parts.size !== 1) ctx.scene.select([object.id]);
    } else if (row === 'cam') { ui.set('camKey', index); ui.set('gizmo', { kind: 'camKey', index }); }
    else if (light) {
      ui.set('light', light.id);
      ui.set('gizmo', FILL_LIGHT_TYPES.has(ctx.seq.lights.find((l) => l.id === light.id)?.type) ? null : { kind: 'lightPos', id: light.id });
    }
  }

  function keyView(row, k, index) {
    const sel = ui.key && ui.key.row === row && ui.key.index === index;
    return h('i', {
      class: `tkey${sel ? ' on' : ''}`, style: { left: pct(k.t) }, 'data-row': row, 'data-index': index, 'data-t': k.t, title: `${k.t.toFixed(3)}s`,
      onPointerdown: (e) => {
        if (e.button !== 0) return;
        e.stopPropagation();
        selectKey(row, index);
        const start = { x: e.clientX, moved: false };
        let idx = index;
        track(e, (ev) => {
          if (!start.moved && Math.abs(ev.clientX - start.x) < 3) return;
          start.moved = true;
          const t = xToTime(ev.clientX);
          ctx.edit((s) => { idx = moveKey(s, row, idx, t, ctx.eps()); }, `tl:${row}`);
          selectKey(row, idx);
        });
      },
    });
  }

  function animBar() {
    const a = ctx.seq.animation;
    const n = Math.max(1, ctx.engine.getParts().length);
    const spread = a.stagger * (n - 1);
    const end = a.start + a.duration + spread;
    const el = h('div', { class: 'tl-anim', id: 'tl-anim', style: { left: pct(a.start), width: `${((clamp(end, 0, duration()) - clamp(a.start, 0, duration())) / view.span) * 100}%` }, title: 'Animation range: drag to move, drag the right edge to change duration' },
      h('span', null, a.style), h('b', { class: 'grip', title: 'Duration' }));
    el.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      e.stopPropagation();
      const resize = e.target.classList.contains('grip');
      const x0 = e.clientX, start0 = a.start, dur0 = a.duration;
      const dt = (ev) => ((ev.clientX - x0) / lanes.getBoundingClientRect().width) * view.span;
      track(e, (ev) => {
        ctx.edit((s) => {
          if (resize) s.animation.duration = Math.max(0.05, ctx.snap(dur0 + dt(ev)));
          else s.animation.start = ctx.snap(start0 + dt(ev));
        }, 'tl:anim');
      });
    });
    return el;
  }

  // ---- rows
  const fmtLabel = (t, step) => {
    if (t >= 60) return `${Math.floor(t / 60)}:${String(Math.floor(t % 60)).padStart(2, '0')}`;
    return `${+t.toFixed(Math.max(0, 1 - Math.floor(Math.log10(step))))}s`;
  };

  const rulerEl = h('div', { class: 'tl-ruler' });
  rulerEl.addEventListener('pointerdown', scrub);

  /** Repopulate the persistent ruler element (kept in the DOM so a wheel gesture stays latched to it). */
  function ruler() {
    const w = lanes.clientWidth || 800;
    const pxPerSec = w / view.span;
    const step = STEPS.find((x) => x * pxPerSec >= MIN_LABEL_PX) || STEPS.at(-1);
    const r = rulerEl;
    r.replaceChildren();
    const fps = ctx.seq.meta.fps;
    const end = view.start + view.span;
    if (pxPerSec / fps >= 6) for (let f = Math.ceil(view.start * fps - 1e-6); f / fps <= end + 1e-6; f++) r.append(h('i', { class: 'tick minor', style: { left: pct(f / fps) } }));
    for (let n = Math.ceil(view.start / step - 1e-6); n * step <= end + 1e-6; n++) {
      const t = n * step;
      r.append(h('i', { class: 'tick', style: { left: pct(t) } }, h('span', null, fmtLabel(t, step))));
    }
    return r;
  }

  /** Reposition everything that depends on the visible window, in place (no element is replaced). */
  function relayout() {
    ruler();
    for (const el of lanes.querySelectorAll('.tkey')) el.style.left = pct(Number(el.dataset.t));
    const bar = lanes.querySelector('#tl-anim');
    if (bar) {
      const a = ctx.seq.animation;
      const end = a.start + a.duration + a.stagger * (Math.max(1, ctx.engine.getParts().length) - 1);
      Object.assign(bar.style, { left: pct(a.start), width: `${((clamp(end, 0, duration()) - clamp(a.start, 0, duration())) / view.span) * 100}%` });
    }
    overview.classList.toggle('on', !view.fit);
    Object.assign(overviewThumb.style, { left: `${(view.start / duration()) * 100}%`, width: `${(view.span / duration()) * 100}%` });
  }

  const rowsSig = () => {
    const seq = ctx.seq;
    return JSON.stringify([trackRows(seq, partName).map((r) => [r.id, r.label, rowKeys(seq, r.id).map((k) => k.t)]), seq.animation, duration(), seq.meta.fps, ctx.engine.getParts().length]);
  };
  let lastRows = '';
  let lastView = '';

  /** Rebuilds the ruler and rows only when keys, duration, zoom or width changed. */
  function rebuild(force = false) {
    clampView();
    const sig = rowsSig();
    if (force || sig !== lastRows) {
      lastRows = sig;
      const seq = ctx.seq;
      const rows = trackRows(seq, partName);
      fill(labels, h('div', { class: 'tl-label head' }, 'Tracks'), ...rows.map((r) => h('div', { class: 'tl-label', title: r.label }, r.label)), h('div', { class: 'tl-label' }, 'Animation'));
      const laneRows = rows.map((r) => {
        const lane = h('div', { class: 'tl-lane', 'data-row': r.id }, rowKeys(seq, r.id).map((k, i) => keyView(r.id, k, i)));
        lane.addEventListener('pointerdown', scrub);
        return lane;
      });
      const animLane = h('div', { class: 'tl-lane', 'data-row': 'anim' }, animBar());
      animLane.addEventListener('pointerdown', scrub);
      fill(lanes, rulerEl, ...laneRows, animLane, playhead);
      lastView = '';
    }
    const viewSig = JSON.stringify([view, Math.round(lanes.clientWidth)]);
    if (viewSig !== lastView) { lastView = viewSig; relayout(); }
    buildKeyEditor();
    refreshSelection();
    refreshTime();
  }

  function refreshSelection() {
    for (const el of lanes.querySelectorAll('.tkey')) {
      el.classList.toggle('on', !!ui.key && ui.key.row === el.dataset.row && ui.key.index === Number(el.dataset.index));
    }
  }

  let lastEditor = '';
  let easeSync = null;
  /** the open ease popover of the current key editor, closed by an outside click or Escape */
  let openPop = null;
  const closePop = () => { if (openPop) { openPop.hidden = true; openPop = null; } };
  document.addEventListener('pointerdown', (e) => { if (openPop && !e.target.closest?.('.curve-pop, #tl-key-ease')) closePop(); });
  window.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape' || !openPop) return;
    e.stopImmediatePropagation();
    closePop();
  }, true);
  function buildKeyEditor() {
    const sel = ui.key;
    const keys = sel && rowKeys(ctx.seq, sel.row);
    const k = keys?.[sel.index];
    const sig = JSON.stringify([sel, k && { ...k, ease: undefined }]);
    if (sig === lastEditor) return;
    lastEditor = sig;
    closePop();
    easeSync = null;
    if (!k) { fill(keyEditor); return; }
    const isCam = sel.row === 'cam';
    const edit = (fn) => ctx.edit((s) => fn(rowKeys(s, sel.row)[sel.index]), `tl:key:${sel.row}`);
    const label = isCam ? 'Camera key' : describe(sel.row).label;
    const interp = selectField({ id: 'tl-key-interp', options: isCam ? CAM_INTERP : PROP_INTERP, value: k.interp || (isCam ? 'linear' : 'linear'), onChange: (v) => edit((x) => { x.interp = v; }), title: 'Interpolation to the next key' });
    const easeLabel = (e) => `ease: ${e === undefined ? 'default' : typeof e === 'string' ? e : 'custom'}`;
    const curveEd = createCurveEditor({
      id: 'tl-key-curve', allowDefault: true,
      progress: () => { const ks = rowKeys(ctx.seq, sel.row) || [], cur = ks[sel.index], next = ks[sel.index + 1]; return cur && next && ui.time >= cur.t && ui.time <= next.t ? (ui.time - cur.t) / (next.t - cur.t) : null; },
      onInput: (v, gesture) => ctx.edit((s) => { const x = rowKeys(s, sel.row)[sel.index]; if (v === undefined) delete x.ease; else x.ease = v; }, gesture || `tl:key:${sel.row}:ease`),
    });
    const pop = h('div', { class: 'curve-pop', hidden: true }, curveEd.el);
    const ease = button(easeLabel(k.ease), () => {
      if (!pop.hidden) { closePop(); return; }
      pop.hidden = false;
      openPop = pop;
      const r = ease.getBoundingClientRect();
      Object.assign(pop.style, { position: 'fixed', left: `${Math.max(8, Math.min(r.left, innerWidth - 296))}px`, bottom: `${innerHeight - r.top + 4}px` });
      curveEd.redraw();
    }, { id: 'tl-key-ease', title: 'Easing of the segment after this key (opens the curve editor)' });
    curveEd.set(k.ease);
    easeSync = () => {
      const cur = rowKeys(ctx.seq, sel.row)?.[sel.index];
      if (!cur) return;
      ease.textContent = easeLabel(cur.ease);
      curveEd.set(cur.ease);
    };
    fill(keyEditor, h('span', { class: 'dim' }, `${label} @ ${k.t.toFixed(2)}s`), interp.el, ease, pop,
      iconButton('Delete key', 'Delete selected key (Delete)', () => ctx.deleteSelectedKey()));
  }

  function refreshTime() {
    const fps = ctx.seq.meta.fps;
    if (ui.playing && !view.fit && (ui.time < view.start || ui.time > view.start + view.span)) {
      setView({ start: ui.time - view.span * 0.1 });
      return;
    }
    playhead.style.left = pct(ui.time);
    frameField.set(Math.round(ui.time * fps));
    timeLabel.textContent = `${ui.time.toFixed(2)}s / ${duration().toFixed(2)}s`;
    durField.set(duration());
    fpsField.set(fps);
    playBtn.textContent = ui.playing ? 'Pause' : 'Play';
  }

  ctx.store.on('change', () => { rebuild(); easeSync?.(); });
  ui.on('time', () => easeSync?.());
  ui.on('time', refreshTime);
  ui.on('playing', refreshTime);
  ui.on('key', () => { buildKeyEditor(); refreshSelection(); });
  ui.on('hasLogo', () => rebuild());
  new ResizeObserver(() => rebuild()).observe(lanes);
  rebuild(true);
  return { rebuild, getView: () => ({ ...view }), zoomAt, fitView };
}
