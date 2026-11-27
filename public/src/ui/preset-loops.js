import { h } from './dom.js';
import { ui } from './session.js';

const BASE = '/preset-loops/';
const HOVER_DELAY = 120;

/**
 * Plays the pre-rendered "Vertice-3D" rollover loops of the built-in presets. Nothing is rendered live: each preset has one
 * horizontal sprite sheet (`public/preset-loops/<id>.webp`, frames side by side) described by `index.json`. A sheet is fetched and
 * decoded on the first hover; at most `maxSheets` decoded sheets are kept (least recently used first), the rest are released.
 * A preset without a sheet (new preset, `npm run loops` not run yet) simply shows no loop.
 * @param {{maxSheets?:number}} [options]
 */
export function createLoopPlayer({ maxSheets = 3 } = {}) {
  let indexPromise = null;
  /** Decoded (or loading) sheets by preset id, least recently used first. */
  const sheets = new Map();
  const stoppers = new Set();
  const stats = { fetched: 0 };

  const loadIndex = () => (indexPromise ||= fetch(`${BASE}index.json`)
    .then((r) => (r.ok ? r.json() : null))
    .then((j) => (j && Array.isArray(j.presets) && j.frames > 0 ? j : null))
    .catch(() => null));

  function release() {
    for (const [id, e] of sheets) {
      if (sheets.size <= maxSheets) break;
      if (e.users > 0) continue;
      sheets.delete(id);
      e.ready.then((b) => b?.close?.());
    }
  }

  /** @returns {{ready:Promise<ImageBitmap|null>, users:number}} the (possibly still loading) sheet of a preset */
  function sheet(id) {
    let e = sheets.get(id);
    if (e) { sheets.delete(id); sheets.set(id, e); return e; }
    stats.fetched++;
    e = { users: 0, ready: fetch(`${BASE}${encodeURIComponent(id)}.webp`).then((r) => (r.ok ? r.blob() : null)).then((b) => (b ? createImageBitmap(b) : null)).catch(() => null) };
    sheets.set(id, e);
    e.ready.then((b) => { if (!b && sheets.get(id) === e) sheets.delete(id); });
    release();
    return e;
  }

  /** Make a card play its loop while the pointer is over it. @param {HTMLElement} card @param {string} id preset id */
  function attach(card, id) {
    let timer = null, delay = null, run = 0, entry = null;
    const stop = () => {
      run++;
      clearTimeout(delay);
      clearInterval(timer);
      if (entry) entry.users--;
      entry = null;
      card.classList.remove('looping');
      delete card.dataset.frame;
    };
    stoppers.add(stop);
    async function start() {
      if (ui.exporting || document.hidden) return;
      const mine = ++run;
      const index = await loadIndex();
      if (mine !== run || !index?.presets.includes(id)) return;
      const e = sheet(id);
      e.users++;
      const bitmap = await e.ready;
      if (mine !== run || !bitmap) { e.users--; release(); return; }
      entry = e;
      const { frames, width, height } = index;
      let cv = card.querySelector('canvas.loop');
      if (!cv) { cv = h('canvas', { class: 'loop', width, height }); card.querySelector('.thumb').append(cv); }
      const g = cv.getContext('2d');
      let i = 0;
      const draw = () => {
        if (document.hidden || ui.exporting) { stop(); return; }
        const n = i++ % frames;
        g.clearRect(0, 0, width, height);
        g.drawImage(bitmap, n * width, 0, width, height, 0, 0, width, height);
        card.dataset.frame = String(n);
      };
      draw();
      timer = setInterval(draw, 1000 / (index.fps || 12));
      card.classList.add('looping');
    }
    card.addEventListener('pointerenter', () => { clearTimeout(delay); delay = setTimeout(start, HOVER_DELAY); });
    card.addEventListener('pointerleave', stop);
  }

  const stopAll = () => { for (const stop of stoppers) stop(); };
  ui.on('exporting', (on) => { if (on) stopAll(); });
  window.addEventListener('blur', stopAll);
  document.addEventListener('visibilitychange', () => { if (document.hidden) stopAll(); });

  return {
    attach,
    /** Stop every loop and forget the cards (call before the gallery is drawn again). */
    reset() { stopAll(); stoppers.clear(); },
    /** Decoded or loading sheets right now, and how many sheet files were requested so far. */
    stats: () => ({ decoded: sheets.size, fetched: stats.fetched }),
  };
}
