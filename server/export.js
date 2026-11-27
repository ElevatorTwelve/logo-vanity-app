import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import sharp from 'sharp';
import { encodePng16 } from './png16.js';

const FFMPEG = process.env.FFMPEG_PATH || (fs.existsSync('/opt/homebrew/bin/ffmpeg') ? '/opt/homebrew/bin/ffmpeg' : 'ffmpeg');
const MAX_FRAME_BYTES = 256 * 1024 * 1024;
const MAX_FRAMES = 20000;
const MAX_DIM = 7680;
const FORMATS = ['png-sequence', 'prores4444', 'webm-alpha', 'all'];
const PNG_SIG = Buffer.from([0x89, 0x50, 0x4e, 0x47]);
const JOB_TTL_MS = 10 * 60 * 1000;
// frames are sRGB-encoded Rec.709-primaries content
const COLOR_TAGS = ['-color_primaries', 'bt709', '-color_trc', 'iec61966-2-1', '-colorspace', 'bt709', '-color_range', 'tv'];
const SET_PARAMS = 'setparams=color_primaries=bt709:color_trc=iec61966-2-1:colorspace=bt709:range=tv';

const safeName = (s) => String(s || 'logo').replace(/[^A-Za-z0-9._-]+/g, '_').replace(/^\.+/, '').slice(0, 60) || 'logo';

/**
 * Register the export API:
 *  POST /api/export/start            {name,fps,width,height,frames} -> {jobId, folder}
 *  POST /api/export/:id/frame/:n     body = PNG, or raw straight RGBA with ?raw=WxH[&depth=8|16] (16 = native-endian uint16; n is 0-based -> frame_{n+1}.png)
 *  POST /api/export/:id/finish       {format,fps} -> {outputs:[...]}; every frame 1..total must have been received
 *  GET  /api/export/:id/progress     {state,frames,total,encodePercent,outputs}
 *  POST /api/export/:id/cancel
 * @param {import('express').Express} app
 * @param {string} exportsRoot absolute folder holding export jobs
 */
export function registerExport(app, exportsRoot) {
  fs.mkdirSync(exportsRoot, { recursive: true });
  const jobs = new Map();
  let counter = 0;

  app.use('/exports', express.static(exportsRoot));

  const getJob = (req, res) => {
    const job = jobs.get(req.params.id);
    if (!job) res.status(404).json({ ok: false, error: 'unknown job' });
    return job;
  };

  const discard = (job) => fs.promises.rm(job.dir, { recursive: true, force: true }).catch(() => {});

  const settle = (job, state) => {
    job.state = state;
    job.endedAt = Date.now();
  };

  const prune = () => {
    const now = Date.now();
    for (const [id, job] of jobs) if (job.endedAt && now - job.endedAt > JOB_TTL_MS) jobs.delete(id);
  };

  app.post('/api/export/start', (req, res) => {
    const { name, fps = 24, width, height, frames } = req.body || {};
    if (!(fps > 0 && fps <= 240)) return res.status(400).json({ ok: false, error: 'invalid fps' });
    if (width > MAX_DIM || height > MAX_DIM) return res.status(400).json({ ok: false, error: 'resolution too large' });
    if (frames !== undefined && !(Number.isInteger(frames) && frames > 0 && frames <= MAX_FRAMES)) return res.status(400).json({ ok: false, error: 'invalid frame count' });
    prune();
    const stamp = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14);
    const folderName = `${safeName(name)}-${stamp}-${++counter}`;
    const dir = path.join(exportsRoot, folderName);
    fs.mkdirSync(dir, { recursive: true });
    const id = crypto.randomUUID();
    jobs.set(id, { id, name: safeName(name), dir, folderName, fps, width, height, total: frames || 0, received: new Set(), state: 'receiving', encodePercent: 0, outputs: [], child: null, endedAt: 0 });
    res.json({ ok: true, jobId: id, folder: path.join('exports', folderName), absoluteFolder: dir });
  });

  app.post('/api/export/:id/frame/:n', express.raw({ type: '*/*', limit: MAX_FRAME_BYTES }), async (req, res) => {
    const job = getJob(req, res);
    if (!job) return;
    if (job.state !== 'receiving') return res.status(409).json({ ok: false, error: `job is ${job.state}` });
    const n = Number(req.params.n);
    if (!Number.isInteger(n) || n < 0 || n >= MAX_FRAMES || (job.total && n >= job.total)) return res.status(400).json({ ok: false, error: 'invalid frame index' });
    const body = req.body;
    if (!Buffer.isBuffer(body) || !body.length) return res.status(400).json({ ok: false, error: 'empty body' });
    const file = path.join(job.dir, `frame_${String(n + 1).padStart(5, '0')}.png`);
    try {
      if (req.query.raw) {
        const m = /^(\d{1,5})x(\d{1,5})$/.exec(String(req.query.raw));
        if (!m) return res.status(400).json({ ok: false, error: 'invalid raw size' });
        const depth = req.query.depth === undefined ? 8 : Number(req.query.depth);
        if (depth !== 8 && depth !== 16) return res.status(400).json({ ok: false, error: 'invalid raw depth' });
        const [w, h] = [Number(m[1]), Number(m[2])];
        if (w > MAX_DIM || h > MAX_DIM || body.length !== w * h * 4 * (depth / 8)) return res.status(400).json({ ok: false, error: 'raw size mismatch' });
        if (depth === 16) await fs.promises.writeFile(file, await encodePng16(body, w, h));
        else await sharp(body, { raw: { width: w, height: h, channels: 4 } }).png({ compressionLevel: 3 }).toFile(file);
      } else {
        if (!body.subarray(0, 4).equals(PNG_SIG)) return res.status(400).json({ ok: false, error: 'body is not a PNG' });
        await fs.promises.writeFile(file, body);
      }
      if (job.state !== 'receiving') {
        await discard(job);
        return res.status(409).json({ ok: false, error: `job is ${job.state}` });
      }
      job.received.add(n);
      res.json({ ok: true, frame: n });
    } catch (err) {
      res.status(500).json({ ok: false, error: err.message });
    }
  });

  const run = (job, args, total) =>
    new Promise((resolve, reject) => {
      const child = spawn(FFMPEG, ['-hide_banner', '-loglevel', 'error', '-nostats', '-progress', 'pipe:1', '-y', ...args], { stdio: ['ignore', 'pipe', 'pipe'] });
      job.child = child;
      let err = '';
      child.stderr.on('data', (d) => { err += d; });
      child.stdout.on('data', (d) => {
        const m = /frame=(\d+)/g;
        let last;
        for (let r; (r = m.exec(String(d)));) last = Number(r[1]);
        if (last !== undefined && total) job.encodePercent = Math.min(100, Math.round((last / total) * 100));
      });
      child.on('error', reject);
      child.on('close', (code) => {
        job.child = null;
        if (job.state === 'cancelled') reject(new Error('cancelled'));
        else if (code === 0) resolve();
        else reject(new Error(err.trim() || `ffmpeg exited with ${code}`));
      });
    });

  /** Names the frames missing from 1..expected, or null when the set is complete. */
  const missingFrames = (job) => {
    const expected = job.total || Math.max(0, ...job.received) + 1;
    const missing = [];
    for (let n = 0; n < expected; n++) if (!job.received.has(n)) missing.push(n + 1);
    if (!missing.length) return null;
    const shown = missing.slice(0, 20).join(', ');
    return `missing ${missing.length} of ${expected} frames: ${shown}${missing.length > 20 ? ', ...' : ''}`;
  };

  app.post('/api/export/:id/finish', async (req, res) => {
    const job = getJob(req, res);
    if (!job) return;
    if (job.state !== 'receiving') return res.status(409).json({ ok: false, error: `job is ${job.state}` });
    const format = req.body?.format || 'png-sequence';
    const fps = req.body?.fps === undefined ? job.fps : Number(req.body.fps);
    if (!FORMATS.includes(format)) return res.status(400).json({ ok: false, error: 'invalid format' });
    if (!(fps > 0 && fps <= 240)) return res.status(400).json({ ok: false, error: 'invalid fps' });
    if (!job.received.size) return res.status(400).json({ ok: false, error: 'no frames received' });
    const missing = missingFrames(job);
    if (missing) return res.status(400).json({ ok: false, error: missing });
    job.state = 'encoding';
    job.encodePercent = 0;
    const count = job.received.size;
    const input = ['-framerate', String(fps), '-start_number', '1', '-i', path.join(job.dir, 'frame_%05d.png')];
    const outputs = [];
    try {
      if (format === 'png-sequence' || format === 'all') outputs.push(path.join('exports', job.folderName));
      if (format === 'prores4444' || format === 'all') {
        const out = path.join(job.dir, `${job.name}.mov`);
        await run(job, [...input, '-vf', `scale=out_color_matrix=bt709:out_range=tv,format=yuva444p10le,${SET_PARAMS}`, '-c:v', 'prores_ks', '-profile:v', '4444', '-pix_fmt', 'yuva444p10le', '-alpha_bits', '16', '-vendor', 'apl0', '-qscale:v', '4', ...COLOR_TAGS, out], count);
        outputs.push(path.join('exports', job.folderName, path.basename(out)));
      }
      if (format === 'webm-alpha' || format === 'all') {
        const out = path.join(job.dir, `${job.name}.webm`);
        await run(job, [...input, '-vf', `scale=out_color_matrix=bt709:out_range=tv,format=yuva420p,${SET_PARAMS}`, '-c:v', 'libvpx-vp9', '-pix_fmt', 'yuva420p', '-b:v', '0', '-crf', '20', '-auto-alt-ref', '0', '-metadata:s:v:0', 'alpha_mode=1', ...COLOR_TAGS, out], count);
        outputs.push(path.join('exports', job.folderName, path.basename(out)));
      }
      settle(job, 'done');
      job.encodePercent = 100;
      job.outputs = outputs;
      res.json({ ok: true, outputs, folder: path.join('exports', job.folderName), absoluteFolder: job.dir, frames: count });
    } catch (err) {
      const cancelled = err.message === 'cancelled';
      settle(job, cancelled ? 'cancelled' : 'error');
      await discard(job);
      res.status(cancelled ? 409 : 500).json({ ok: false, error: err.message });
    }
  });

  app.get('/api/export/:id/progress', (req, res) => {
    const job = getJob(req, res);
    if (!job) return;
    res.json({ ok: true, state: job.state, frames: job.received.size, total: job.total, encodePercent: job.encodePercent, outputs: job.outputs });
  });

  app.post('/api/export/:id/cancel', async (req, res) => {
    const job = getJob(req, res);
    if (!job) return;
    if (job.state === 'receiving' || job.state === 'encoding') {
      const encoding = job.state === 'encoding';
      settle(job, 'cancelled');
      job.child?.kill('SIGTERM');
      if (!encoding) await discard(job);
    }
    res.json({ ok: true });
  });
}
