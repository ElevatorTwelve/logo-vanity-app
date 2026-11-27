import { download } from './dom.js';
import { cloneDoc } from './store.js';
import { ui } from './session.js';
import { normalizeSequence } from '../schema.js';
import { sanitizeLightIds } from './tracks-model.js';
import { sanitizeIdMaps } from '../scene-graph.js';

const KEY = 'logo-vanity.autosave';
const FORMAT = 'logo-vanity-project';
const VERSION = 1;
const SECTIONS = ['meta', 'logo', 'camera', 'materials', 'environment', 'post', 'shadows', 'animation', 'scene'];

/** Embedded images are accepted only as PNG / JPEG data URLs of bounded size (a project never fetches anything when opened). */
const IMAGE_URL = /^data:image\/(png|jpeg);base64,[A-Za-z0-9+/]+={0,2}$/;
const MAX_IMAGE_CHARS = 14_000_000;
export const isImageUrl = (v) => typeof v === 'string' && v.length <= MAX_IMAGE_CHARS && IMAGE_URL.test(v);

const isObject = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const isVec3 = (v) => Array.isArray(v) && v.length === 3 && v.every(Number.isFinite);
const bad = (what) => new Error(`This project file is damaged: ${what}.`);

function checkSvg(text) {
  const doc = new DOMParser().parseFromString(text, 'image/svg+xml');
  if (doc.querySelector('parsererror') || doc.documentElement.localName !== 'svg') throw bad('the logo is not a valid SVG');
}

/**
 * Validate and normalise untrusted project data without touching any application state.
 * @returns {{svg:string, sequence:Object, savedAngles:Object[], hdr:{name:string,format:string}|null, presetId:string, imagesOmitted:boolean, sceneDropped:number}}
 */
export function prepareProject(data) {
  if (!isObject(data) || data.format !== FORMAT) throw new Error('This is not a Vertice-3D project file.');
  if (data.version !== undefined && !(Number.isInteger(data.version) && data.version >= 1 && data.version <= VERSION)) {
    throw new Error('This project was saved by a newer version of Vertice-3D.');
  }
  if (typeof data.svg !== 'string' || !data.svg) throw bad('the logo is missing');
  checkSvg(data.svg);
  const raw = data.sequence;
  if (!isObject(raw)) throw bad('the sequence is missing');
  for (const k of SECTIONS) if (raw[k] !== undefined && !isObject(raw[k])) throw bad(`"${k}" must be an object`);
  for (const k of ['width', 'height', 'fps', 'duration']) {
    const v = raw.meta?.[k];
    if (v !== undefined && !(Number.isFinite(v) && v > 0)) throw bad(`meta.${k} must be a positive number`);
  }
  const keyframes = raw.camera?.keyframes;
  if (keyframes !== undefined && (!Array.isArray(keyframes) || keyframes.some((k) => !isObject(k) || !Number.isFinite(k.t) || (k.position !== undefined && !isVec3(k.position)) || (k.target !== undefined && !isVec3(k.target))))) {
    throw bad('the camera keys are invalid');
  }
  if (raw.lights !== undefined && (!Array.isArray(raw.lights) || raw.lights.some((l) => !isObject(l) || (l.position !== undefined && !isVec3(l.position)) || (l.tracks !== undefined && !isObject(l.tracks))))) {
    throw bad('the lights are invalid');
  }
  const scene = raw.scene;
  if (scene && ['groups', 'primitives'].some((k) => scene[k] !== undefined && !Array.isArray(scene[k]))) throw bad('the scene objects are invalid');
  if (scene?.parts !== undefined && !isObject(scene.parts)) throw bad('the scene objects are invalid');
  if (['deletedParts', 'shy'].some((k) => scene?.[k] !== undefined && !Array.isArray(scene[k]))) throw bad('the scene objects are invalid');
  let sequence;
  try {
    sequence = normalizeSequence(raw);
    sequence.name = String(sequence.name ?? '').trim() || 'Untitled';
    sequence.environment.hdrUrl = null;
    for (const l of sequence.lights) if (l.gobo && !isImageUrl(l.gobo.imageUrl)) l.gobo.imageUrl = null;
    if (!isImageUrl(sequence.environment.background.imageUrl)) sequence.environment.background.imageUrl = null;
    sanitizeLightIds(sequence);
    sanitizeIdMaps(sequence);
  } catch {
    throw bad('the sequence could not be read');
  }
  const count = (sc) => (Array.isArray(sc?.groups) ? sc.groups.length : 0) + (Array.isArray(sc?.primitives) ? sc.primitives.length : 0) + (isObject(sc?.parts) ? Object.keys(sc.parts).length : 0);
  const sceneDropped = Math.max(0, count(scene) - count(sequence.scene));
  const angles = Array.isArray(data.savedAngles) ? data.savedAngles : [];
  const savedAngles = angles.filter((a) => isObject(a) && isVec3(a.position) && isVec3(a.target) && Number.isFinite(a.fov)).map((a, i) => ({
    name: String(a.name ?? `Angle ${i + 1}`), position: a.position.slice(), target: a.target.slice(), fov: a.fov, roll: Number.isFinite(a.roll) ? a.roll : 0,
  }));
  const hdr = isObject(data.hdr) ? { name: String(data.hdr.name ?? ''), format: data.hdr.format === 'exr' ? 'exr' : 'hdr' } : null;
  return { svg: data.svg, sequence, savedAngles, hdr, presetId: typeof data.presetId === 'string' ? data.presetId : '', imagesOmitted: data.imagesOmitted === true, sceneDropped };
}

/** Save / load the whole project (Sequence + normalized SVG + saved angles) and keep a localStorage autosave. */
export function createProject(ctx) {
  /** `withImages: false` leaves the embedded images out (the browser autosave is too small for them). */
  function serialize({ withImages = true, withBaked = true } = {}) {
    const sequence = cloneDoc(ctx.store.state);
    let imagesOmitted = false;
    if (!withBaked) sequence.camera.baked = null;
    if (!withImages) {
      const bg = sequence.environment.background;
      if (bg.imageUrl) { bg.imageUrl = null; imagesOmitted = true; }
      for (const l of sequence.lights) if (l.gobo?.imageUrl) { l.gobo.imageUrl = null; imagesOmitted = true; }
    }
    const env = sequence.environment;
    const hdr = env.hdrUrl ? { name: ctx.hdrName, format: env.hdrFormat } : null;
    if (env.hdrUrl) env.hdrUrl = null;
    return { format: FORMAT, version: VERSION, sequence, svg: ctx.svg, savedAngles: ui.savedAngles, hdr, presetId: ctx.presetId, ...(imagesOmitted ? { imagesOmitted } : {}) };
  }

  function save() {
    const name = `${String(ctx.store.state.name).replace(/[^\w.-]+/g, '_')}.logovanity.json`;
    download(new Blob([JSON.stringify(serialize(), null, 1)], { type: 'application/json' }), name);
  }

  async function load(file) {
    let data;
    try { data = JSON.parse(await file.text()); } catch { throw new Error('This file is not valid JSON.'); }
    await ctx.openProject(data);
  }

  let timer = null;
  let warnedStorage = false;
  let warnedBaked = false;
  function scheduleAutosave() {
    if (!ctx.svg) return;
    clearTimeout(timer);
    timer = setTimeout(() => {
      try { localStorage.setItem(KEY, JSON.stringify(serialize({ withImages: false }))); } catch {
        if (ctx.store.state.camera.baked) {
          try {
            localStorage.setItem(KEY, JSON.stringify(serialize({ withImages: false, withBaked: false })));
            if (!warnedBaked) {
              warnedBaked = true;
              ctx.toast('The imported camera is too big for the browser autosave, so the autosave leaves it out. Use Save to keep it.', 8000);
            }
            return;
          } catch { /* still too big or storage unavailable: handled below */ }
        }
        try { localStorage.removeItem(KEY); } catch { /* storage unavailable: nothing stale to remove */ }
        if (warnedStorage) return;
        warnedStorage = true;
        ctx.toast('Autosave is not working: browser storage is full or unavailable. The older autosave was removed. Use Save to keep your work.', 8000);
      }
    }, 800);
  }
  ctx.store.on('change', scheduleAutosave);
  ui.on('savedAngles', scheduleAutosave);

  function readAutosave() {
    try {
      const data = JSON.parse(localStorage.getItem(KEY));
      return data?.format === FORMAT ? data : null;
    } catch { return null; }
  }

  return { serialize, save, load, readAutosave, prepare: prepareProject };
}
