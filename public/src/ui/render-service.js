import { Engine } from '../engine.js';
import { normalizeSequence } from '../schema.js';
import { getPreset } from '../presets/index.js';
import { hashString } from '../util.js';
import { presetContext } from './preset-context.js';
import { ui } from './session.js';

const DISC_SVG = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="-5 -5 10 10"><path id="part-0" fill="#8d8d8f" d="M5 0A5 5 0 1 1 -5 0A5 5 0 1 1 5 0Z"/></svg>';
const SWATCH = 96;

/** Draw straight-alpha RGBA into a canvas. */
function toCanvas({ width, height, data }) {
  const c = document.createElement('canvas');
  c.width = width;
  c.height = height;
  c.getContext('2d').putImageData(new ImageData(new Uint8ClampedArray(data.buffer, data.byteOffset, data.length), width, height), 0, 0);
  return c;
}

/** A moment where the logo has settled: end of the part animations plus a beat. */
export function heroTime(seq, parts) {
  const a = seq.animation;
  const end = a.start + a.duration + a.stagger * Math.max(0, parts - 1) + 0.4;
  return Math.min(seq.meta.duration * 0.95, end);
}

/**
 * Renders one still thumbnail per preset (with the user's logo) and material / environment swatches with real engine
 * instances on offscreen canvases. Work is queued and runs one job per timer tick; results are cached.
 */
export function createRenderService() {
  let thumbEngine = null;
  let swatchEngine = null;
  let svg = '';
  let svgKey = 0;
  let frame = { width: 1920, height: 1080 };
  let deleted = [];
  const cache = new Map();
  const queue = [];
  let running = false;

  async function pump() {
    if (running) return;
    running = true;
    while (queue.length) {
      while (ui.exporting) await new Promise((r) => setTimeout(r, 200));
      const job = queue.shift();
      await new Promise((r) => setTimeout(r, 24));
      try { job.resolve(await job.run()); } catch (err) { job.reject(err); }
    }
    running = false;
  }

  /** Memoised queued job. */
  function enqueue(key, run) {
    if (!cache.has(key)) {
      cache.set(key, new Promise((resolve, reject) => { queue.push({ key, run, resolve, reject }); pump(); }));
    }
    return cache.get(key);
  }

  function thumbs() {
    thumbEngine ||= new Engine(document.createElement('canvas'), { pixelRatio: 1 });
    if (thumbEngine.svgText !== svg) thumbEngine.loadSvgText(svg);
    return thumbEngine;
  }

  function swatches() {
    if (!swatchEngine) {
      swatchEngine = new Engine(document.createElement('canvas'), { pixelRatio: 1 });
      swatchEngine.loadSvgText(DISC_SVG);
    }
    return swatchEngine;
  }

  async function renderChip(engine, { base, overrides = {}, env }) {
    const slot = { base, overrides };
    await engine.setSequence({
      meta: { width: SWATCH, height: SWATCH, fps: 24, duration: 4 },
      logo: { fitWidth: 10, depth: 1.4, bevelSize: 2.4, bevelThickness: 2.2, bevelSegments: 14, curveSegments: 40, creaseAngle: 80 },
      camera: { keyframes: [{ t: 0, position: [0, 0, 17], target: [0, 0, 0], fov: 32 }] },
      lights: [{ id: 'k', type: 'directional', intensity: 1.6, position: [-6, 8, 12], target: [0, 0, 0], color: '#ffffff' }],
      environment: env || { preset: 'studio-softbox', intensity: 1 },
      materials: { default: { face: slot, bevel: slot, side: slot } },
      animation: { start: -10, duration: 1 },
      post: { bloom: { enabled: false } },
      shadows: { enabled: false },
    });
    engine.setMode('sequence');
    return toCanvas(engine.renderFrameRGBA(1, { width: SWATCH, height: SWATCH, samples: 3 }));
  }

  /** Forget every cached thumbnail and drop the ones still waiting to render. */
  function dropThumbnails() {
    for (const k of [...cache.keys()]) if (k.startsWith('thumb:')) cache.delete(k);
    for (let i = queue.length - 1; i >= 0; i--) {
      if (queue[i].key.startsWith('thumb:')) queue.splice(i, 1);
    }
  }

  /** Put the thumbnail engine into the look of a preset on the current logo. */
  async function showPreset(presetId) {
    const e = thumbs();
    const m = e.getSequence().meta;
    if (m.width !== frame.width || m.height !== frame.height) await e.setSequence({ meta: { ...m, width: frame.width, height: frame.height } });
    const seq = normalizeSequence(getPreset(presetId).build(presetContext(e)));
    seq.meta.width = frame.width;
    seq.meta.height = frame.height;
    seq.scene.deletedParts = deleted.slice();
    await e.setSequence(seq);
    e.setMode('sequence');
    return { e, seq };
  }

  return {
    /** Drop cached and queued work that references an object URL about to be revoked. */
    forgetUrl(url) {
      for (const k of [...cache.keys()]) if (k.includes(url)) cache.delete(k);
      for (let i = queue.length - 1; i >= 0; i--) if (queue[i].key.includes(url)) queue.splice(i, 1);
    },

    /** Tell the service which logo to render; invalidates cached thumbnails when it changes. */
    setLogo(text) {
      if (text === svg) return;
      svg = text;
      svgKey = hashString(text);
      dropThumbnails();
    },

    /** The project's output size: thumbnails are built for its aspect ratio. @returns {boolean} true when the aspect changed */
    setFrame(width, height) {
      if (width / height === frame.width / frame.height) return false;
      frame = { width, height };
      dropThumbnails();
      return true;
    },

    /** The logo parts the user deleted: thumbnails leave them out. @returns {boolean} true when the list changed */
    setDeleted(ids) {
      const next = [...(ids || [])].sort();
      if (next.join('|') === deleted.join('|')) return false;
      deleted = next;
      dropThumbnails();
      return true;
    },

    /** @returns {Promise<HTMLCanvasElement>} hero-hold frame of a preset with the current logo */
    thumbnail(presetId) {
      return enqueue(`thumb:${svgKey}:${frame.width / frame.height}:${deleted.join(',')}:${presetId}`, async () => {
        const { e, seq } = await showPreset(presetId);
        const w = 224;
        const h = Math.round((w * seq.meta.height) / seq.meta.width);
        return toCanvas(e.renderFrameRGBA(heroTime(seq, e.getParts().length), { width: w, height: h, samples: 3 }));
      });
    },

    /** Forget everything cached for one preset (its definition changed or it was deleted). */
    forgetPreset(presetId) {
      for (const k of [...cache.keys()]) if (k.startsWith('thumb:') && k.endsWith(`:${presetId}`)) cache.delete(k);
    },

    /** @returns {Promise<HTMLCanvasElement>} bevelled disc in a library material */
    swatch(base, overrides = {}) {
      return enqueue(`swatch:${base}:${JSON.stringify(overrides)}`, () => renderChip(swatches(), { base, overrides }));
    },

    /** @returns {Promise<HTMLCanvasElement>} three reference chips lit by an environment */
    envPreview(env) {
      return enqueue(`env:${JSON.stringify(env)}`, async () => {
        const out = document.createElement('canvas');
        out.width = SWATCH * 3;
        out.height = SWATCH;
        const g = out.getContext('2d');
        for (const [i, base] of ['chrome', 'black-glass', 'clay-gray'].entries()) g.drawImage(await renderChip(swatches(), { base, env }), i * SWATCH, 0);
        return out;
      });
    },
  };
}
