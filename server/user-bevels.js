import fs from 'node:fs/promises';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { cleanPoints } from '../public/src/bevel-profiles.js';

const ID = /^bevel-[a-z0-9]{6,40}$/;
const MAX_BEVELS = 300;
const MAX_FILE = 65_536;

const num = (v, lo, hi, fallback) => (typeof v === 'number' && Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : fallback);

/**
 * The stored shape of a bevel preset: only known fields, finite numbers inside their range. Returns null when the body has no usable
 * profile or name. Used for every write, so a file on disk is always plain data.
 * @param {unknown} raw
 */
export function cleanBevelRecord(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw) || raw.format !== 'logo-vanity-bevel') return null;
  const name = typeof raw.name === 'string' ? raw.name.trim().slice(0, 80) : '';
  const points = cleanPoints(raw.points);
  if (!name || !points) return null;
  return {
    format: 'logo-vanity-bevel', version: 1,
    id: raw.id, name, created: num(raw.created, 0, 8.64e15, Date.now()), points,
    size: num(raw.size, 0, 5, 0.1), depth: num(raw.depth, 0, 5, 0.1), segments: Math.round(num(raw.segments, 1, 32, 2)),
    mode: raw.mode === 'outward' ? 'outward' : 'inward', join: raw.join === 'round' ? 'round' : 'miter',
  };
}

/**
 * Register the user bevel preset store. One JSON file per bevel in `dir`:
 *  GET    /api/user-bevels       -> {ok, bevels:[records]}
 *  PUT    /api/user-bevels/:id   body = bevel record (re-sanitised before it is written)
 *  DELETE /api/user-bevels/:id
 * Ids are `bevel-` plus lowercase letters and digits only, so a request can never leave the folder. Errors carry generic messages.
 * @param {import('express').Express} app
 * @param {string} dir absolute folder (inside the git-ignored user-presets folder)
 */
export function registerUserBevels(app, dir) {
  const bad = (res, status, error) => res.status(status).json({ ok: false, error });
  const fail = (res, what, err) => {
    console.error(`user bevels: ${what}:`, err);
    return bad(res, 500, `The bevel preset could not be ${what}.`);
  };
  const queues = new Map();
  const serial = (id, task) => {
    const run = (queues.get(id) || Promise.resolve()).then(task, task);
    const tail = run.catch(() => {}).finally(() => { if (queues.get(id) === tail) queues.delete(id); });
    queues.set(id, tail);
    return run;
  };
  const ids = async () => {
    try {
      return (await fs.readdir(dir)).filter((f) => f.endsWith('.json') && ID.test(f.slice(0, -5))).map((f) => f.slice(0, -5)).sort();
    } catch (err) {
      if (err.code === 'ENOENT') return [];
      throw err;
    }
  };

  app.get('/api/user-bevels', async (_req, res) => {
    try {
      const bevels = [];
      for (const id of await ids()) {
        try {
          const file = path.join(dir, `${id}.json`);
          const st = await fs.lstat(file);
          if (!st.isFile() || st.size > MAX_FILE) continue;
          const rec = cleanBevelRecord(JSON.parse(await fs.readFile(file, 'utf8')));
          if (rec && rec.id === id) bevels.push(rec);
        } catch { /* a damaged file is skipped */ }
      }
      res.json({ ok: true, bevels });
    } catch (err) {
      fail(res, 'listed', err);
    }
  });

  app.put('/api/user-bevels/:id', async (req, res) => {
    const { id } = req.params;
    if (!ID.test(id)) return bad(res, 400, 'invalid bevel id');
    const rec = req.body?.id === id ? cleanBevelRecord(req.body) : null;
    if (!rec) return bad(res, 400, 'invalid bevel preset');
    await serial('*', async () => {
      let tmp = null;
      try {
        await fs.mkdir(dir, { recursive: true });
        const real = await fs.realpath(dir);
        const final = path.join(real, `${id}.json`);
        const exists = await fs.lstat(final).then(() => true, () => false);
        if (!exists && (await ids()).length >= MAX_BEVELS) return bad(res, 409, 'too many bevel presets');
        tmp = path.join(real, `${id}.${randomBytes(8).toString('hex')}.tmp`);
        await fs.writeFile(tmp, JSON.stringify(rec), { flag: 'wx', mode: 0o600 });
        if (path.dirname(await fs.realpath(tmp)) !== real) throw new Error('temporary file left the bevel folder');
        if (exists && path.dirname(await fs.realpath(final)) !== real) throw new Error('existing bevel resolves outside the bevel folder');
        await fs.rename(tmp, final);
        tmp = null;
        res.json({ ok: true });
      } catch (err) {
        if (tmp) await fs.rm(tmp, { force: true }).catch(() => {});
        fail(res, 'saved', err);
      }
    });
  });

  app.delete('/api/user-bevels/:id', async (req, res) => {
    const { id } = req.params;
    if (!ID.test(id)) return bad(res, 400, 'invalid bevel id');
    await serial('*', async () => {
      try {
        await fs.rm(path.join(dir, `${id}.json`), { force: true });
        res.json({ ok: true });
      } catch (err) {
        fail(res, 'deleted', err);
      }
    });
  });
}
