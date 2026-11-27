import { Emitter, download } from './dom.js';
import { cloneDoc } from './store.js';
import { isImageUrl } from './project.js';
import { sanitizeLightIds } from './tracks-model.js';
import { normalizeSequence } from '../schema.js';
import { sanitizeIdMaps } from '../scene-graph.js';
import { registerUserPreset, unregisterUserPreset } from '../presets/index.js';
import { extractLook, userPresetToPreset } from '../presets/user.js';

const FORMAT = 'logo-vanity-preset';
const VERSION = 1;
const API = '/api/user-presets';
const DRAFT = 'user-draft';
const LOCAL_KEY = 'logo-vanity.user-presets';
const PENDING_KEY = 'logo-vanity.user-presets.pending';
const RETRY_MS = 15_000;
const MAX_THUMB_CHARS = 400_000;
const MAX_SUMMARY_THUMB = 256_000;
const HEADERS = { 'X-Logo-Vanity': '1', 'Content-Type': 'application/json' };
const SECTIONS = ['meta', 'logo', 'camera', 'materials', 'environment', 'post', 'shadows', 'animation', 'scene'];

const isObject = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const bad = (what) => new Error(`This preset file is damaged: ${what}.`);
const newId = () => `user-${[...crypto.getRandomValues(new Uint8Array(6))].map((b) => b.toString(36).padStart(2, '0')).join('').slice(0, 12)}`;
const cleanTags = (tags) => (Array.isArray(tags) ? [...new Set(tags.filter((t) => typeof t === 'string').map((t) => t.trim().toLowerCase().replace(/[^\w -]/g, '')).filter(Boolean).map((t) => t.slice(0, 24)))].slice(0, 8) : []);

/**
 * Validate and normalise an untrusted preset record (a file, the server store or localStorage). Same rules as projects: plain data only,
 * no prototype keys, images only as bounded PNG / JPEG data URLs, nothing is ever fetched.
 * @returns {{id:string,name:string,description:string,tags:string[],created:number,includeObjects:boolean,thumb:string|null,frame:{aspect:number},look:Object}}
 */
export function sanitizeUserPreset(raw, { keepId = false } = {}) {
  if (!isObject(raw) || raw.format !== FORMAT) throw new Error('This is not a Vertice-3D preset file.');
  if (raw.version !== undefined && !(Number.isInteger(raw.version) && raw.version >= 1 && raw.version <= VERSION)) throw new Error('This preset was saved by a newer version of Vertice-3D.');
  const name = typeof raw.name === 'string' ? raw.name.trim().slice(0, 80) : '';
  if (!name) throw bad('it has no name');
  if (!isObject(raw.look)) throw bad('the look is missing');
  for (const k of SECTIONS) if (raw.look[k] !== undefined && !isObject(raw.look[k])) throw bad(`"${k}" must be an object`);
  if (raw.look.lights !== undefined && !Array.isArray(raw.look.lights)) throw bad('the lights are invalid');
  const includeObjects = raw.includeObjects === true;
  let look;
  try {
    const seq = normalizeSequence(raw.look);
    seq.environment.hdrUrl = null;
    for (const l of seq.lights) if (l.gobo && !isImageUrl(l.gobo.imageUrl)) l.gobo.imageUrl = null;
    if (!isImageUrl(seq.environment.background.imageUrl)) seq.environment.background.imageUrl = null;
    sanitizeLightIds(seq);
    sanitizeIdMaps(seq);
    look = extractLook(seq, { includeObjects });
  } catch {
    throw bad('the look could not be read');
  }
  const aspect = Number.isFinite(raw.frame?.aspect) && raw.frame.aspect > 0.1 && raw.frame.aspect < 10 ? raw.frame.aspect : 16 / 9;
  const id = keepId && typeof raw.id === 'string' && /^user-[a-z0-9]{6,40}$/.test(raw.id) ? raw.id : newId();
  return {
    format: FORMAT, version: VERSION, id, name,
    description: typeof raw.description === 'string' ? raw.description.trim().slice(0, 300) : '',
    tags: cleanTags(raw.tags),
    created: Number.isFinite(raw.created) ? raw.created : Date.now(),
    includeObjects,
    thumb: typeof raw.thumb === 'string' && raw.thumb.length <= MAX_THUMB_CHARS && isImageUrl(raw.thumb) ? raw.thumb : null,
    frame: { aspect },
    look,
  };
}

/** Validate a list entry from `?summary=1` (a record without its `look`; the look is fetched when the preset is used). */
function sanitizeSummary(raw) {
  if (!isObject(raw) || raw.format !== FORMAT || typeof raw.id !== 'string' || !/^user-[a-z0-9]{6,40}$/.test(raw.id)) throw bad('it is not a preset');
  const name = typeof raw.name === 'string' ? raw.name.trim().slice(0, 80) : '';
  if (!name) throw bad('it has no name');
  const aspect = Number.isFinite(raw.frame?.aspect) && raw.frame.aspect > 0.1 && raw.frame.aspect < 10 ? raw.frame.aspect : 16 / 9;
  return {
    format: FORMAT, version: VERSION, id: raw.id, name,
    description: typeof raw.description === 'string' ? raw.description.trim().slice(0, 300) : '',
    tags: cleanTags(raw.tags),
    created: Number.isFinite(raw.created) ? raw.created : Date.now(),
    includeObjects: raw.includeObjects === true,
    thumb: typeof raw.thumb === 'string' && raw.thumb.length <= MAX_SUMMARY_THUMB && isImageUrl(raw.thumb) ? raw.thumb : null,
    frame: { aspect },
    look: null,
  };
}

/**
 * The user's own presets. Stored on the local server (one JSON file per preset in the git-ignored `user-presets/` folder), which survives
 * clearing the browser cache; a copy is mirrored to localStorage and used when the server cannot be reached.
 * Every record is registered in presets/index.js so thumbnails, loops and apply use the same code as built-in presets.
 */
export function createUserPresets(ctx) {
  const em = new Emitter();
  let items = [];
  /** Ids whose latest version still has to reach the server, and ids deleted locally whose DELETE still has to reach it. */
  const dirty = new Set();
  const tomb = new Set();
  /** Why the last server write failed ('' when everything is in sync). */
  let lastError = '';
  let retryTimer = null;
  let flushing = null;
  let again = false;
  const loading = new Map();
  const centers = (id) => ctx.engine.partMap.get(id)?.center;

  const writeKey = (key, value) => { try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* storage full or unavailable: the server copy remains */ } };
  const readKey = (key, fallback) => { try { const v = JSON.parse(localStorage.getItem(key)); return v ?? fallback; } catch { return fallback; } };
  const mirror = () => {
    const old = new Map(readMirror().map((r) => [r.id, r]));
    writeKey(LOCAL_KEY, items.map((r) => (r.look ? r : old.get(r.id))).filter(Boolean)); writeKey(PENDING_KEY, { dirty: [...dirty], tomb: [...tomb] });
  };
  const readMirror = () => { const v = readKey(LOCAL_KEY, []); return Array.isArray(v) ? v : []; };
  const parseSummaries = (list) => list.map((r) => { try { return sanitizeSummary(r); } catch { return null; } }).filter(Boolean);
  const parseAll = (list) => list.map((r) => { try { return sanitizeUserPreset(r, { keepId: true }); } catch { return null; } }).filter(Boolean);

  function adopt(list) {
    for (const old of items) unregisterUserPreset(old.id);
    items = list.sort((a, b) => a.created - b.created);
    for (const rec of items) registerUserPreset(userPresetToPreset({ ...rec, look: rec.look || {} }));
    em.emit('change', items);
  }

  async function remote(method, id, body, query = '') {
    const res = await fetch((id ? `${API}/${id}` : API) + query, { method, headers: HEADERS, body: body ? JSON.stringify(body) : undefined });
    const json = await res.json().catch(() => ({}));
    if (method === 'DELETE' && res.status === 404) return json;
    if (!res.ok || !json.ok) throw new Error(json.error || `The preset store answered ${res.status}.`);
    return json;
  }

  const pendingCount = () => dirty.size + tomb.size;

  /** Send every pending write (writes queued while one runs are sent in the same run); whatever fails stays pending and is retried in the background. */
  function flush() {
    if (flushing) { again = true; return flushing; }
    flushing = (async () => {
      do {
        again = false;
        lastError = '';
        for (const id of [...tomb]) {
          try { await remote('DELETE', id); tomb.delete(id); } catch (err) { lastError = err.message || 'The preset store is unreachable.'; }
        }
        for (const id of [...dirty]) {
          const rec = items.find((r) => r.id === id);
          if (!rec) { dirty.delete(id); continue; }
          try { await remote('PUT', id, rec); dirty.delete(id); } catch (err) { lastError = err.message || 'The preset store is unreachable.'; }
        }
        mirror();
      } while (again);
      clearTimeout(retryTimer);
      if (pendingCount()) retryTimer = setTimeout(flush, RETRY_MS);
      flushing = null;
      em.emit('sync', { pending: pendingCount(), error: lastError });
    })();
    return flushing;
  }
  window.addEventListener('online', () => { if (pendingCount()) flush(); });

  const api = {
    on: (...a) => em.on(...a),
    list: () => items.slice(),
    get: (id) => items.find((r) => r.id === id),
    /** true once the first load finished */
    ready: null,
    /** Make sure the preset's look is loaded (the gallery list only carries summaries): call before applying, rendering or exporting it. */
    ensure(id) {
      const rec = items.find((r) => r.id === id);
      if (!rec || rec.look) return Promise.resolve(rec);
      loading.has(id) || loading.set(id, (async () => {
        try {
          const full = sanitizeUserPreset((await remote('GET', id)).preset, { keepId: true });
          const i = items.findIndex((r) => r.id === id);
          if (i >= 0) { items[i] = full; registerUserPreset(userPresetToPreset(full)); }
          return full;
        } finally { loading.delete(id); }
      })());
      return loading.get(id);
    },
    /** true when this preset (or its deletion) has not reached the server yet */
    isPending: (id) => dirty.has(id) || tomb.has(id),
    pending: pendingCount,
    /** send every pending write now (also retried every 15 s and when the browser comes back online) */
    flush,
    error: () => lastError,

    /**
     * Merge the server store with the local mirror by id. A preset the server does not know is never dropped: it is kept and sent again;
     * one with unsent edits wins over the server's copy; one deleted locally stays deleted (the delete is retried).
     */
    async load() {
      const pending = readKey(PENDING_KEY, {});
      for (const id of Array.isArray(pending.dirty) ? pending.dirty : []) dirty.add(id);
      for (const id of Array.isArray(pending.tomb) ? pending.tomb : []) tomb.add(id);
      const local = parseAll(readMirror());
      let server = null;
      try { server = parseSummaries((await remote('GET', null, null, '?summary=1')).presets); } catch (err) { lastError = err.message || 'The preset store is unreachable.'; }
      const byId = new Map((server || []).map((r) => [r.id, r]));
      for (const rec of local) {
        if (tomb.has(rec.id)) continue;
        if (dirty.has(rec.id) || !byId.has(rec.id)) {
          byId.set(rec.id, rec);
          if (server) dirty.add(rec.id);
        }
      }
      for (const id of tomb) byId.delete(id);
      adopt([...byId.values()]);
      mirror();
      if (server && pendingCount()) await flush(); else if (!server) retryTimer = setTimeout(() => api.load(), RETRY_MS);
    },

    /**
     * Save the current look. `thumb` is a PNG data URL (see `thumbnailOf`). Resolves once the server answered; `isPending(rec.id)` tells
     * whether it did (otherwise the preset lives in this browser only and is sent again automatically).
     * @param {{name:string,description?:string,tags?:string[],includeObjects?:boolean,thumb?:string|null}} meta
     */
    async save({ name, description = '', tags = [], includeObjects = false, thumb = null }) {
      const seq = normalizeSequence(cloneDoc(ctx.store.state));
      const rec = sanitizeUserPreset({
        format: FORMAT, version: VERSION, name, description, tags, includeObjects, thumb, created: Date.now(),
        frame: { aspect: seq.meta.width / seq.meta.height }, look: extractLook(seq, { includeObjects, partCenter: centers }),
      });
      adopt([...items, rec]);
      dirty.add(rec.id);
      mirror();
      await flush();
      return rec;
    },

    /** Register the current look as the throwaway preset `user-draft` and return a PNG data URL of how it renders on the current logo. */
    async thumbnailOf(includeObjects = false) {
      const seq = normalizeSequence(cloneDoc(ctx.store.state));
      registerUserPreset(userPresetToPreset({ id: DRAFT, name: seq.name, description: '', tags: [], includeObjects, frame: { aspect: seq.meta.width / seq.meta.height }, look: extractLook(seq, { includeObjects, partCenter: centers }) }));
      ctx.renderService.forgetPreset(DRAFT);
      const canvas = await ctx.renderService.thumbnail(DRAFT);
      return { canvas, url: canvas.toDataURL('image/png') };
    },

    async rename(id, name) {
      await api.ensure(id);
      const rec = items.find((r) => r.id === id);
      const clean = String(name).trim().slice(0, 80);
      if (!rec || !clean) return;
      const next = { ...rec, name: clean };
      adopt(items.map((r) => (r.id === id ? next : r)));
      dirty.add(id);
      mirror();
      await flush();
    },

    async remove(id) {
      if (!items.some((r) => r.id === id)) return;
      adopt(items.filter((r) => r.id !== id));
      ctx.renderService.forgetPreset(id);
      dirty.delete(id);
      tomb.add(id);
      mirror();
      await flush();
    },

    async exportFile(id) {
      const rec = await api.ensure(id);
      if (!rec) return;
      download(new Blob([JSON.stringify(rec, null, 1)], { type: 'application/json' }), `${rec.name.replace(/[^\w.-]+/g, '_')}.logovanitypreset.json`);
    },

    /** Import a preset file's text. Validated first; throws a readable error and changes nothing on any failure. */
    async importText(text) {
      let raw;
      try { raw = JSON.parse(text); } catch { throw new Error('This file is not valid JSON.'); }
      const rec = sanitizeUserPreset(raw);
      adopt([...items, rec]);
      dirty.add(rec.id);
      mirror();
      await flush();
      return rec;
    },
  };
  return api;
}
