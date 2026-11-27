import { Emitter, download } from './dom.js';
import { cleanPoints } from '../bevel-profiles.js';

const FORMAT = 'logo-vanity-bevel';
const API = '/api/user-bevels';
const LOCAL_KEY = 'logo-vanity.user-bevels';
const PENDING_KEY = 'logo-vanity.user-bevels.pending';
const ID = /^bevel-[a-z0-9]{6,40}$/;
const RETRY_MS = 15_000;
const HEADERS = { 'X-Logo-Vanity': '1', 'Content-Type': 'application/json' };

const isObject = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const num = (v, lo, hi, fallback) => (typeof v === 'number' && Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : fallback);
const newId = () => `bevel-${[...crypto.getRandomValues(new Uint8Array(6))].map((b) => b.toString(36).padStart(2, '0')).join('').slice(0, 12)}`;

/**
 * Validate and normalise an untrusted bevel preset record (a file, the server store or localStorage). Plain data only.
 * @returns {{format:string,version:number,id:string,name:string,created:number,points:{u:number,v:number,hard:boolean}[],size:number,depth:number,segments:number,mode:string,join:string}}
 */
export function sanitizeUserBevel(raw, { keepId = false } = {}) {
  if (!isObject(raw) || raw.format !== FORMAT) throw new Error('This is not a Vertice-3D bevel preset file.');
  const name = typeof raw.name === 'string' ? raw.name.trim().slice(0, 80) : '';
  if (!name) throw new Error('This bevel preset file is damaged: it has no name.');
  const points = cleanPoints(raw.points);
  if (!points) throw new Error('This bevel preset file is damaged: the profile needs at least two points.');
  return {
    format: FORMAT, version: 1, id: keepId && ID.test(raw.id) ? raw.id : newId(), name,
    created: num(raw.created, 0, 8.64e15, Date.now()), points,
    size: num(raw.size, 0, 5, 0.1), depth: num(raw.depth, 0, 5, 0.1), segments: Math.round(num(raw.segments, 1, 32, 2)),
    mode: raw.mode === 'outward' ? 'outward' : 'inward', join: raw.join === 'round' ? 'round' : 'miter',
  };
}

/**
 * The user's own bevel presets. Stored on the local server (one JSON file each in `user-presets/bevels/`); a copy is mirrored to
 * localStorage and sent again when the server could not be reached. A scene never depends on this store: applying a preset copies
 * its points into the sequence.
 */
export function createUserBevels() {
  const em = new Emitter();
  let items = [];
  const dirty = new Set();
  const tomb = new Set();
  let lastError = '';
  let retryTimer = null;
  let loadTimer = null;
  let flushing = null;
  let again = false;

  const read = (key, fallback) => { try { return JSON.parse(localStorage.getItem(key)) ?? fallback; } catch { return fallback; } };
  const write = (key, value) => { try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* storage unavailable: the server copy remains */ } };
  const mirror = () => { write(LOCAL_KEY, items); write(PENDING_KEY, { dirty: [...dirty], tomb: [...tomb] }); };
  const parse = (list) => (Array.isArray(list) ? list : []).map((r) => { try { return sanitizeUserBevel(r, { keepId: true }); } catch { return null; } }).filter(Boolean);
  const adopt = (list) => { items = list.sort((a, b) => a.created - b.created); em.emit('change', items); };

  async function remote(method, id, body) {
    const res = await fetch(id ? `${API}/${id}` : API, { method, headers: HEADERS, body: body ? JSON.stringify(body) : undefined });
    const json = await res.json().catch(() => ({}));
    if (!res.ok || !json.ok) throw new Error(json.error || `The bevel store answered ${res.status}.`);
    return json;
  }

  function flush() {
    if (flushing) { again = true; return flushing; }
    flushing = (async () => {
      do {
        again = false;
        lastError = '';
        for (const id of [...tomb]) {
          try { await remote('DELETE', id); tomb.delete(id); } catch (err) { lastError = err.message; }
        }
        for (const id of [...dirty]) {
          const rec = items.find((r) => r.id === id);
          if (!rec) { dirty.delete(id); continue; }
          try { await remote('PUT', id, rec); dirty.delete(id); } catch (err) { lastError = err.message; }
        }
        mirror();
      } while (again);
      clearTimeout(retryTimer);
      if (dirty.size + tomb.size) retryTimer = setTimeout(flush, RETRY_MS);
      flushing = null;
    })();
    return flushing;
  }

  const commit = (list, id) => { adopt(list); if (id) dirty.add(id); mirror(); return flush(); };

  const api = {
    on: (...a) => em.on(...a),
    list: () => items.slice(),
    get: (id) => items.find((r) => r.id === id),
    isPending: (id) => dirty.has(id) || tomb.has(id),
    error: () => lastError,
    ready: null,

    /** Merge the server store with the local mirror by id; whatever the server does not know is kept and sent again. */
    async load() {
      const pending = read(PENDING_KEY, {});
      for (const id of Array.isArray(pending.dirty) ? pending.dirty : []) dirty.add(id);
      for (const id of Array.isArray(pending.tomb) ? pending.tomb : []) tomb.add(id);
      const local = parse(read(LOCAL_KEY, []));
      let server = null;
      try { server = parse((await remote('GET')).bevels); } catch (err) { lastError = err.message; }
      const byId = new Map((server || []).map((r) => [r.id, r]));
      for (const rec of local) {
        if (tomb.has(rec.id)) continue;
        if (dirty.has(rec.id) || !byId.has(rec.id)) { byId.set(rec.id, rec); if (server) dirty.add(rec.id); }
      }
      for (const id of tomb) byId.delete(id);
      adopt([...byId.values()]);
      mirror();
      if (server && dirty.size + tomb.size) await flush(); else if (!server) { clearTimeout(loadTimer); loadTimer = setTimeout(() => api.load(), RETRY_MS); }
    },

    /**
     * Save a profile as a new bevel preset.
     * @param {{name:string,points:object[],size:number,depth:number,segments:number,mode:string,join:string}} src
     */
    async save(src) {
      await api.ready;
      const rec = sanitizeUserBevel({ ...src, format: FORMAT, created: Date.now() });
      await commit([...items, rec], rec.id);
      return rec;
    },

    async rename(id, name) {
      await api.ready;
      const rec = items.find((r) => r.id === id);
      const clean = String(name).trim().slice(0, 80);
      if (rec && clean) await commit(items.map((r) => (r.id === id ? { ...r, name: clean } : r)), id);
    },

    async remove(id) {
      await api.ready;
      if (!items.some((r) => r.id === id)) return;
      dirty.delete(id);
      tomb.add(id);
      await commit(items.filter((r) => r.id !== id));
    },

    exportFile(id) {
      const rec = items.find((r) => r.id === id);
      if (rec) download(new Blob([JSON.stringify(rec, null, 1)], { type: 'application/json' }), `${rec.name.replace(/[^\w.-]+/g, '_')}.logovanitybevel.json`);
    },

    /** Import a bevel preset file's text. Throws a readable error and changes nothing when it is not valid. */
    async importText(text) {
      let raw;
      try { raw = JSON.parse(text); } catch { throw new Error('This file is not valid JSON.'); }
      const rec = sanitizeUserBevel(raw);
      await api.ready;
      await commit([...items, rec], rec.id);
      return rec;
    },
  };
  window.addEventListener('online', () => { if (dirty.size + tomb.size) flush(); });
  return api;
}
