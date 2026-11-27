import { h } from './dom.js';
import { MAX_POINTS, POINT_V, cleanPoints, unitProfile } from '../bevel-profiles.js';

const W = 220, H = 160;
const PAD = { l: 24, r: 12, t: 12, b: 20 };
const HIT = 9;
const THROTTLE_MS = 110;
const SAMPLES = 10;

let gestureCount = 0;
const round = (v) => Math.round(v * 1000) / 1000;
const cssOf = (style) => (name, fallback) => style.getPropertyValue(name).trim() || fallback;

/**
 * Cross-section editor for a custom bevel profile. The box shows one side of the bevel: bottom left is the top of the side wall
 * (u 0, v 0) and the top right is where the flat cap starts (u 1, v 1). Points are dragged, added by clicking the curve and removed
 * with a double-click or Delete. Alt-click (or the Smooth / Hard buttons) turns a point into a corner. The end points stay at
 * u = 0 and u = 1; their height may move. u never goes back while dragging.
 * @param {{
 *   id?:string,
 *   onInput?:(points:{u:number,v:number,hard:boolean}[], gesture:string)=>void,
 *   onCommit?:(points:{u:number,v:number,hard:boolean}[])=>void,
 * }} o `onInput` is throttled while a point is dragged; `gesture` is one coalescing key per drag (one undo step) or per click edit
 * @returns {{el:HTMLElement, get:()=>object[], set:(points:object[])=>void, redraw:()=>void}}
 */
export function createBevelCurveEditor({ id, onInput, onCommit } = {}) {
  let pts = cleanPoints([{ u: 0, v: 0 }, { u: 1, v: 1 }]);
  let sel = 0;
  let drag = null;
  let frozen = null;
  let timer = null;
  let pending = false;
  let lastSent = 0;
  let drawn = '';

  const canvas = h('canvas', { class: 'bevel-canvas', width: W * 2, height: H * 2, tabindex: 0, id: id ? `${id}-canvas` : undefined, 'aria-label': 'Bevel profile curve' });
  const c2 = canvas.getContext('2d');
  const smoothBtn = h('button', { type: 'button', class: 'seg-btn', 'data-value': 'smooth', title: 'The curve flows through this point', onClick: () => setHard(false) }, 'Smooth');
  const hardBtn = h('button', { type: 'button', class: 'seg-btn', 'data-value': 'hard', title: 'A sharp corner at this point (Alt-click)', onClick: () => setHard(true) }, 'Corner');
  const delBtn = h('button', { type: 'button', class: 'btn bevel-del', title: 'Remove this point (Delete)', onClick: () => removePoint(sel) }, 'Delete point');
  const doubleBtn = h('button', { type: 'button', class: 'btn', 'data-act': 'double', title: 'Repeat this profile twice across the width', onClick: () => doubleProfile() }, 'Double');
  const symBtn = h('button', { type: 'button', class: 'btn', 'data-act': 'symmetrize', title: 'Mirror the first half onto the second half', onClick: () => symmetrize() }, 'Symmetrize');
  const tools = h('div', { class: 'bevel-ed-tools' }, h('div', { class: 'seg' }, smoothBtn, hardBtn), delBtn, doubleBtn, symBtn);
  const el = h('div', { class: 'bevel-ed', id }, canvas, tools,
    h('p', { class: 'hint' }, 'Drag a point. Click the curve (or Cmd/Ctrl-click) to add one. Double-click a point or press Delete to remove it. Alt-click makes a corner.'));

  const range = () => ({ lo: Math.min(0, ...pts.map((p) => p.v)) - 0.12, hi: Math.max(1, ...pts.map((p) => p.v)) + 0.12 });
  const px = (u) => PAD.l + u * (W - PAD.l - PAD.r);
  const py = (v, r) => H - PAD.b - ((v - r.lo) / (r.hi - r.lo)) * (H - PAD.t - PAD.b);
  const unpx = (x) => Math.min(1, Math.max(0, (x - PAD.l) / (W - PAD.l - PAD.r)));
  const unpy = (y, r) => r.lo + ((H - PAD.b - y) / (H - PAD.t - PAD.b)) * (r.hi - r.lo);

  function syncTools() {
    const p = pts[sel];
    smoothBtn.classList.toggle('on', !!p && !p.hard);
    hardBtn.classList.toggle('on', !!p && p.hard);
    delBtn.disabled = !p || sel === 0 || sel === pts.length - 1 || pts.length <= 2;
    doubleBtn.disabled = pts.length * 2 > MAX_POINTS;
  }

  function draw(force = false) {
    if (!canvas.getClientRects().length) { drawn = ''; return; }
    const key = JSON.stringify([pts, sel, drag ? 1 : 0]);
    if (!force && key === drawn) return;
    drawn = key;
    const r = frozen || range();
    const css = cssOf(getComputedStyle(document.documentElement));
    const ink = css('--text', '#cfd2d7'), dim = css('--faint', '#50545b'), accent = css('--accent', '#5aa3e0'), line = css('--line-2', '#33363c');
    const c = c2;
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
    for (const v of [0, 1]) {
      const y = Math.round(py(v, r)) + 0.5;
      c.beginPath(); c.moveTo(PAD.l, y); c.lineTo(W - PAD.r, y); c.stroke();
      c.fillText(String(v), PAD.l - 4, y);
    }
    c.textAlign = 'center';
    c.textBaseline = 'top';
    for (const u of [0, 0.5, 1]) {
      const x = Math.round(px(u)) + 0.5;
      c.beginPath(); c.moveTo(x, PAD.t); c.lineTo(x, H - PAD.b); c.stroke();
      c.fillText(u === 0.5 ? 'inset' : String(u), x, H - PAD.b + 4);
    }
    const prof = unitProfile('custom', SAMPLES, 0, pts);
    c.save();
    c.beginPath();
    c.rect(PAD.l - 1, 0, W - PAD.l - PAD.r + 2, H);
    c.clip();
    c.beginPath();
    c.moveTo(px(0), py(r.lo, r));
    prof.forEach((p) => c.lineTo(px(p.u), py(p.v, r)));
    c.lineTo(px(1), py(r.lo, r));
    c.closePath();
    c.fillStyle = `${accent}22`;
    c.fill();
    c.strokeStyle = accent;
    c.lineWidth = 2;
    c.lineJoin = 'round';
    c.beginPath();
    prof.forEach((p, i) => (i ? c.lineTo(px(p.u), py(p.v, r)) : c.moveTo(px(p.u), py(p.v, r))));
    c.stroke();
    c.restore();
    pts.forEach((p, i) => {
      const x = px(p.u), y = py(p.v, r);
      c.beginPath();
      if (p.hard) c.rect(x - 4.5, y - 4.5, 9, 9); else c.arc(x, y, 5, 0, Math.PI * 2);
      c.fillStyle = i === sel ? accent : css('--panel', '#131417');
      c.fill();
      c.strokeStyle = ink;
      c.lineWidth = 1.5;
      c.stroke();
    });
  }

  const redrawAll = () => { syncTools(); draw(); };

  function send(gesture) {
    onInput?.(pts.map((p) => ({ u: round(p.u), v: round(p.v), hard: p.hard })), gesture);
  }
  /** Send at most one update per THROTTLE_MS while dragging: the first at once, the newest after the pause. */
  function sendThrottled() {
    const wait = lastSent + THROTTLE_MS - performance.now();
    if (wait <= 0) { lastSent = performance.now(); pending = false; send(drag.key); return; }
    pending = true;
    if (!timer) timer = setTimeout(() => { timer = null; if (pending && drag) { pending = false; lastSent = performance.now(); send(drag.key); } }, wait);
  }
  function stopThrottle() { clearTimeout(timer); timer = null; pending = false; }

  const edit = (fn) => { fn(); pts = cleanPoints(pts) || pts; redrawAll(); send(`bevel-pts:${++gestureCount}`); onCommit?.(pts); };
  function setHard(hard) { if (pts[sel] && pts[sel].hard !== hard) edit(() => { pts[sel] = { ...pts[sel], hard }; }); }
  function removePoint(i) { if (i > 0 && i < pts.length - 1 && pts.length > 2) edit(() => { pts.splice(i, 1); sel = Math.min(sel, pts.length - 1); }); }

  /** Two copies of the profile side by side; the seam between them is a corner. */
  function doubleProfile() {
    if (pts.length * 2 > MAX_POINTS) return;
    edit(() => {
      const a = pts.map((p) => ({ ...p, u: p.u / 2 }));
      const b = pts.map((p) => ({ ...p, u: 0.5 + p.u / 2 }));
      a.at(-1).hard = true;
      b[0].hard = true;
      pts = [...a, ...b];
      sel = 0;
    });
  }
  /** Keep the first half and mirror it onto the second half. */
  function symmetrize() {
    edit(() => {
      const prof = unitProfile('custom', SAMPLES, 0, pts);
      let mid = prof.at(-1).v;
      for (let i = 0; i + 1 < prof.length; i++) {
        if (prof[i].u <= 0.5 && prof[i + 1].u >= 0.5) {
          const span = prof[i + 1].u - prof[i].u;
          mid = span < 1e-9 ? prof[i].v : prof[i].v + ((0.5 - prof[i].u) / span) * (prof[i + 1].v - prof[i].v);
          break;
        }
      }
      const half = pts.filter((p) => p.u < 0.5 - 1e-6);
      const first = [...half, { u: 0.5, v: mid, hard: false }];
      const mirror = half.map((p) => ({ ...p, u: 1 - p.u })).reverse();
      pts = [...first, ...mirror];
      sel = Math.min(sel, pts.length - 1);
    });
  }

  const local = (e) => {
    const b = canvas.getBoundingClientRect();
    return [((e.clientX - b.left) / b.width) * W, ((e.clientY - b.top) / b.height) * H];
  };
  const nearestPoint = (mx, my, r) => {
    let best = -1, bd = HIT;
    pts.forEach((p, i) => { const d = Math.hypot(px(p.u) - mx, py(p.v, r) - my); if (d <= bd) { bd = d; best = i; } });
    return best;
  };
  /** Index of the span under the cursor and the curve point on it, or null when the cursor is not near the curve. */
  const onCurve = (mx, my, r) => {
    const prof = unitProfile('custom', SAMPLES, 0, pts);
    let best = null, bd = 8;
    for (let i = 0; i + 1 < prof.length; i++) {
      const ax = px(prof[i].u), ay = py(prof[i].v, r), bx = px(prof[i + 1].u), by = py(prof[i + 1].v, r);
      const dx = bx - ax, dy = by - ay, l2 = dx * dx + dy * dy || 1;
      const t = Math.min(1, Math.max(0, ((mx - ax) * dx + (my - ay) * dy) / l2));
      const d = Math.hypot(ax + dx * t - mx, ay + dy * t - my);
      if (d < bd) { bd = d; best = { u: prof[i].u + (prof[i + 1].u - prof[i].u) * t, v: prof[i].v + (prof[i + 1].v - prof[i].v) * t }; }
    }
    return best;
  };

  canvas.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    canvas.focus();
    const [mx, my] = local(e);
    const r = range();
    const addMode = e.metaKey || e.ctrlKey;
    let i = addMode ? -1 : nearestPoint(mx, my, r);
    let added = false;
    if (i >= 0 && e.altKey) { sel = i; setHard(!pts[i].hard); e.preventDefault(); return; }
    if (i < 0) {
      const hit = pts.length < MAX_POINTS ? onCurve(mx, my, r) : null;
      if (!hit) { redrawAll(); return; }
      i = pts.findIndex((p) => p.u > hit.u);
      if (i < 0) i = pts.length - 1;
      pts.splice(i, 0, { u: round(hit.u), v: round(hit.v), hard: false });
      pts = cleanPoints(pts) || pts;
      added = true;
    }
    sel = i;
    frozen = r;
    drag = { i, key: `drag:bevel:${++gestureCount}` };
    lastSent = 0;
    canvas.setPointerCapture(e.pointerId);
    e.preventDefault();
    redrawAll();
    if (added) sendThrottled();
  });
  canvas.addEventListener('pointermove', (e) => {
    if (!drag) return;
    const [mx, my] = local(e);
    const i = drag.i, last = pts.length - 1;
    const lo = i > 0 ? pts[i - 1].u : 0, hi = i < last ? pts[i + 1].u : 1;
    const u = i === 0 ? 0 : i === last ? 1 : Math.min(hi, Math.max(lo, unpx(mx)));
    const v = Math.min(POINT_V[1], Math.max(POINT_V[0], unpy(my, frozen)));
    pts[i] = { ...pts[i], u, v };
    redrawAll();
    sendThrottled();
  });
  const end = (e) => {
    if (!drag) return;
    const done = e.type === 'pointerup';
    const key = drag.key;
    drag = null;
    frozen = null;
    stopThrottle();
    if (done) { send(key); onCommit?.(pts); }
    redrawAll();
  };
  canvas.addEventListener('pointerup', end);
  canvas.addEventListener('pointercancel', end);
  canvas.addEventListener('lostpointercapture', end);
  canvas.addEventListener('contextmenu', (e) => e.preventDefault());
  canvas.addEventListener('dblclick', (e) => {
    const [mx, my] = local(e);
    const i = nearestPoint(mx, my, range());
    if (i > 0 && i < pts.length - 1) removePoint(i);
  });
  canvas.addEventListener('keydown', (e) => {
    if (e.key === 'Delete' || e.key === 'Backspace') { removePoint(sel); e.preventDefault(); e.stopPropagation(); }
    else if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') { sel = Math.min(pts.length - 1, Math.max(0, sel + (e.key === 'ArrowRight' ? 1 : -1))); redrawAll(); e.preventDefault(); e.stopPropagation(); }
  });

  syncTools();
  return {
    el,
    get: () => pts.map((p) => ({ ...p })),
    /** Show new points (ignored while a point is being dragged). */
    set(next) {
      if (drag) return;
      const clean = cleanPoints(next);
      if (!clean) return;
      pts = clean;
      sel = Math.min(sel, pts.length - 1);
      redrawAll();
    },
    redraw: () => draw(true),
  };
}
