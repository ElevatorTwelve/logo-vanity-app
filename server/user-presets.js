import fs from 'node:fs/promises';
import path from 'node:path';
import { randomBytes } from 'node:crypto';

const ID = /^user-[a-z0-9]{6,40}$/;
const MAX_PRESETS = 300;
/** Largest preset file read (the request body limit is 1 MB) and the cap on all bodies returned by one full listing. */
const MAX_FILE = 1_048_576 + 4096;
const MAX_LIST_BYTES = 48 * 1024 * 1024;
const MAX_THUMB_CHARS = 262_144;
const READ_BATCH = 8;

/**
 * Register the user preset store. One JSON file per preset in `dir`, so the presets survive browser cache clears:
 *  GET    /api/user-presets            -> {ok, presets:[full records], truncated?}   (all bodies, capped to MAX_LIST_BYTES)
 *  GET    /api/user-presets?summary=1  -> {ok, presets:[record without `look`]}      (id, name, description, tags, created, includeObjects, frame, thumb)
 *  GET    /api/user-presets/:id        -> {ok, preset}                               (one full record, on demand)
 *  PUT    /api/user-presets/:id        body = preset JSON (the client validates and sanitises it again when it loads it)
 *  DELETE /api/user-presets/:id
 * Errors carry generic messages; the details go to the server log only.
 * @param {import('express').Express} app
 * @param {string} dir absolute folder (git-ignored)
 */
export function registerUserPresets(app, dir) {
  const fileOf = (id) => path.join(dir, `${id}.json`);
  const bad = (res, status, error) => res.status(status).json({ ok: false, error });
  const fail = (res, what, err) => {
    console.error(`user presets: ${what}:`, err);
    return bad(res, 500, `The preset ${what === 'list' ? 'folder could not be read' : `could not be ${what}`}.`);
  };
  /** Writes and deletes of one preset run in request order (the client does not wait between a save and a delete). */
  const queues = new Map();
  const serial = (id, task) => {
    const run = (queues.get(id) || Promise.resolve()).then(task, task);
    const tail = run.catch(() => {}).finally(() => { if (queues.get(id) === tail) queues.delete(id); });
    queues.set(id, tail);
    return run;
  };
  /** Summaries by file, keyed by size and mtime, so listing an unchanged store parses nothing. */
  const summaries = new Map();

  const ids = async () => {
    try {
      return (await fs.readdir(dir)).filter((f) => f.endsWith('.json') && ID.test(f.slice(0, -5))).map((f) => f.slice(0, -5)).sort();
    } catch (err) {
      if (err.code === 'ENOENT') return [];
      throw err;
    }
  };

  const readRecord = async (id) => {
    const file = fileOf(id);
    const st = await fs.lstat(file);
    if (!st.isFile() || st.size > MAX_FILE) return null;
    try { return { rec: JSON.parse(await fs.readFile(file, 'utf8')), st }; } catch { return null; }
  };

  const summaryOf = (rec) => {
    const { look: _look, thumb, ...rest } = rec;
    return { ...rest, thumb: typeof thumb === 'string' && thumb.length <= MAX_THUMB_CHARS ? thumb : null };
  };

  app.get('/api/user-presets', async (req, res) => {
    try {
      const all = await ids();
      const wantSummary = req.query.summary === '1';
      const presets = [];
      let bytes = 0, truncated = false;
      for (let i = 0; i < all.length && !truncated; i += READ_BATCH) {
        const batch = await Promise.all(all.slice(i, i + READ_BATCH).map(async (id) => {
          try {
            if (wantSummary) {
              const st = await fs.lstat(fileOf(id));
              const hit = summaries.get(id);
              if (hit && hit.size === st.size && hit.mtimeMs === st.mtimeMs) return { rec: hit.summary, size: 0 };
              const read = await readRecord(id);
              if (!read) return null;
              const summary = summaryOf(read.rec);
              summaries.set(id, { size: read.st.size, mtimeMs: read.st.mtimeMs, summary });
              return { rec: summary, size: 0 };
            }
            const read = await readRecord(id);
            return read ? { rec: read.rec, size: read.st.size } : null;
          } catch { return null; }
        }));
        for (const item of batch) {
          if (!item) continue;
          if (bytes + item.size > MAX_LIST_BYTES) { truncated = true; break; }
          bytes += item.size;
          presets.push(item.rec);
        }
      }
      res.json(truncated ? { ok: true, presets, truncated } : { ok: true, presets });
    } catch (err) {
      fail(res, 'list', err);
    }
  });

  app.get('/api/user-presets/:id', async (req, res) => {
    const { id } = req.params;
    if (!ID.test(id)) return bad(res, 400, 'invalid preset id');
    try {
      const read = await readRecord(id);
      if (!read) return bad(res, 404, 'preset not found');
      res.json({ ok: true, preset: read.rec });
    } catch (err) {
      if (err.code === 'ENOENT') return bad(res, 404, 'preset not found');
      fail(res, 'read', err);
    }
  });

  app.put('/api/user-presets/:id', async (req, res) => {
    const { id } = req.params;
    if (!ID.test(id)) return bad(res, 400, 'invalid preset id');
    const body = req.body;
    if (!body || typeof body !== 'object' || Array.isArray(body) || body.id !== id) return bad(res, 400, 'invalid preset');
    await serial(id, async () => {
      let tmp = null;
      try {
        await fs.mkdir(dir, { recursive: true });
        const real = await fs.realpath(dir);
        const final = path.join(real, `${id}.json`);
        const exists = await fs.lstat(final).then(() => true, () => false);
        if (!exists && (await ids()).length >= MAX_PRESETS) return bad(res, 409, 'too many presets');
        // a fresh random name opened with O_EXCL: never follows a link that was planted at the temporary path
        tmp = path.join(real, `${id}.${randomBytes(8).toString('hex')}.tmp`);
        await fs.writeFile(tmp, JSON.stringify(body), { flag: 'wx', mode: 0o600 });
        const placed = await fs.realpath(tmp);
        if (path.dirname(placed) !== real) throw new Error('temporary file left the presets folder');
        if (exists) {
          const old = await fs.realpath(final);
          if (path.dirname(old) !== real) throw new Error('existing preset resolves outside the presets folder');
        }
        await fs.rename(tmp, final);
        tmp = null;
        summaries.delete(id);
        res.json({ ok: true });
      } catch (err) {
        if (tmp) await fs.rm(tmp, { force: true }).catch(() => {});
        fail(res, 'saved', err);
      }
    });
  });

  app.delete('/api/user-presets/:id', async (req, res) => {
    const { id } = req.params;
    if (!ID.test(id)) return bad(res, 400, 'invalid preset id');
    await serial(id, async () => {
      try {
        await fs.rm(fileOf(id), { force: true });
        summaries.delete(id);
        res.json({ ok: true });
      } catch (err) {
        fail(res, 'deleted', err);
      }
    });
  });
}
