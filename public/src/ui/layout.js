import { ui } from './session.js';

const STORAGE_KEY = 'logo-vanity.layout';
const MIN_STAGE = 360;
const LIMITS = { left: [200, 560], right: [340, 760], timeline: [120, 560] };
const VARS = { left: '--left', right: '--right', timeline: '--tl' };

/** Height the vertical tab rail needs (9 tabs of 34px plus padding), so no tab is ever cut off by a tall timeline. */
const RAIL_NEED = 322;

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

/** Default panel sizes for the current window (smaller windows get narrower side panels). */
function defaults() {
  return {
    left: Math.round(clamp(window.innerWidth * 0.21, 240, 290)),
    right: Math.round(clamp(window.innerWidth * 0.33, 400, 470)),
    timeline: Math.round(clamp(window.innerHeight * 0.26, 150, 236)),
  };
}

function readSaved() {
  try {
    const raw = JSON.parse(localStorage.getItem(STORAGE_KEY) || '{}');
    return Object.fromEntries(Object.keys(LIMITS).filter((k) => Number.isFinite(raw[k])).map((k) => [k, raw[k]]));
  } catch { return {}; }
}

/**
 * Resizable panels: drag the inner edge of the left and right panels and the top edge of the timeline
 * (double-click or Enter resets, arrow keys nudge). Sizes are remembered in localStorage and clamped to what the window allows.
 */
export function createLayout() {
  const root = document.documentElement;
  const handles = { left: document.getElementById('rs-left'), right: document.getElementById('rs-right'), timeline: document.getElementById('rs-timeline') };
  const saved = readSaved();
  /** What the user asked for; `size` is what fits the window now, so a small window never forgets the larger sizes. */
  const wanted = { ...defaults(), ...saved };
  const size = { ...wanted };

  /** Largest size a panel may take now: the stage keeps a minimum width and the timeline a minimum of room above it. */
  function maxOf(name) {
    if (name === 'timeline') return Math.min(LIMITS.timeline[1], window.innerHeight - 38 - RAIL_NEED);
    const other = name === 'left' ? size.right : size.left;
    return Math.min(LIMITS[name][1], window.innerWidth - MIN_STAGE - other);
  }
  const fit = (name, v) => Math.round(clamp(v, LIMITS[name][0], Math.max(LIMITS[name][0], maxOf(name))));

  function apply() {
    for (const name of ['left', 'right', 'timeline']) {
      size[name] = fit(name, wanted[name]);
      root.style.setProperty(VARS[name], `${size[name]}px`);
      handles[name].setAttribute('aria-valuenow', String(size[name]));
      handles[name].setAttribute('aria-valuemin', String(LIMITS[name][0]));
      handles[name].setAttribute('aria-valuemax', String(maxOf(name)));
    }
  }
  function persist() {
    try {
      const custom = {};
      const d = defaults();
      for (const k of Object.keys(wanted)) if (wanted[k] !== d[k]) custom[k] = wanted[k];
      if (Object.keys(custom).length) localStorage.setItem(STORAGE_KEY, JSON.stringify(custom)); else localStorage.removeItem(STORAGE_KEY);
    } catch { /* storage unavailable: sizes last for this session */ }
  }

  function setSize(name, px, save = true) {
    if (ui.exporting) return size[name];
    wanted[name] = Math.round(clamp(px, LIMITS[name][0], LIMITS[name][1]));
    size[name] = fit(name, px);
    apply();
    if (save) persist();
    return size[name];
  }
  const reset = (name) => setSize(name, defaults()[name]);

  const edge = {
    left: (e) => e.clientX,
    right: (e) => window.innerWidth - e.clientX,
    timeline: (e) => window.innerHeight - e.clientY,
  };
  for (const [name, el] of Object.entries(handles)) {
    el.addEventListener('pointerdown', (e) => {
      if (e.button !== 0 || ui.exporting) return;
      el.setPointerCapture(e.pointerId);
      el.classList.add('active');
      document.body.classList.add(name === 'timeline' ? 'resizing-h' : 'resizing-v');
    });
    el.addEventListener('pointermove', (e) => { if (el.hasPointerCapture(e.pointerId)) setSize(name, edge[name](e), false); });
    const end = (e) => {
      if (!el.hasPointerCapture(e.pointerId)) return;
      el.releasePointerCapture(e.pointerId);
      el.classList.remove('active');
      document.body.classList.remove('resizing-h', 'resizing-v');
      persist();
    };
    el.addEventListener('pointerup', end);
    el.addEventListener('pointercancel', end);
    el.addEventListener('dblclick', () => reset(name));
    el.addEventListener('keydown', (e) => {
      const grow = name === 'timeline' ? e.key === 'ArrowUp' : name === 'left' ? e.key === 'ArrowRight' : e.key === 'ArrowLeft';
      const shrink = name === 'timeline' ? e.key === 'ArrowDown' : name === 'left' ? e.key === 'ArrowLeft' : e.key === 'ArrowRight';
      if (grow || shrink) { e.preventDefault(); setSize(name, size[name] + (grow ? 16 : -16) * (e.shiftKey ? 4 : 1)); } else if (e.key === 'Enter') { e.preventDefault(); reset(name); }
    });
  }
  window.addEventListener('resize', apply);
  ui.on('exporting', (on) => { for (const el of Object.values(handles)) el.inert = on; });
  apply();
  return { sizes: () => ({ ...size }), setSize, reset, defaults, limits: () => LIMITS };
}
