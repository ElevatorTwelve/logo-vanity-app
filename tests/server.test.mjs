import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { start } from '../server.js';

/*
 * Server tests: the /api guard (Host / Origin / custom header) and the export job lifecycle
 * (frame contiguity, 16-bit frames, colour tags, cancel cleanup).
 */

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const FFPROBE = fs.existsSync('/opt/homebrew/bin/ffprobe') ? '/opt/homebrew/bin/ffprobe' : 'ffprobe';
const server = await start(0);
const port = server.address().port;
let failed = 0;
const test = async (name, fn) => {
  try {
    const info = await fn();
    console.log(`PASS  ${name}${info ? '  ' + info : ''}`);
  } catch (err) {
    failed++;
    console.log(`FAIL  ${name}\n      ${err.stack || err}`);
  }
};

/** Raw request so Host and Origin can be spoofed (fetch forbids both). */
const call = (method, url, { headers = {}, body } = {}) =>
  new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, method, path: url, headers: { Host: `127.0.0.1:${port}`, ...headers } }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString();
        let json = null;
        try { json = JSON.parse(text); } catch { /* not JSON */ }
        resolve({ status: res.statusCode, json });
      });
    });
    req.on('error', reject);
    req.end(body);
  });
const OK = { 'X-Logo-Vanity': '1' };
const JSONH = { ...OK, 'Content-Type': 'application/json' };
const post = (url, obj, headers = JSONH) => call('POST', url, { headers, body: JSON.stringify(obj) });
const frameBody = (w, h, depth, i) => {
  const px = new (depth === 16 ? Uint16Array : Uint8Array)(w * h * 4);
  const max = depth === 16 ? 65535 : 255;
  for (let p = 0; p < w * h; p++) {
    const x = p % w;
    px.set([Math.round((x / (w - 1)) * max), Math.round(((i * 40) % 256) / 255 * max), max >> 1, x > 8 && x < w - 8 ? max : Math.round((x / w) * max * 0.3)], p * 4);
  }
  return Buffer.from(px.buffer);
};
const sendFrame = (id, n, w, h, depth) => call('POST', `/api/export/${id}/frame/${n}?raw=${w}x${h}&depth=${depth}`, { headers: { ...OK, 'Content-Type': 'application/octet-stream' }, body: frameBody(w, h, depth, n) });

await test('guard: normal GET and POST are accepted', async () => {
  assert.equal((await call('GET', '/api/ingest/capabilities')).status, 200);
  const r = await post('/api/export/start', { name: 'guard-ok', fps: 24, width: 16, height: 16, frames: 1 });
  assert.equal(r.status, 200);
  assert.equal(r.json.ok, true);
  assert.match(r.json.jobId, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/, 'job id is a UUID');
  await post(`/api/export/${r.json.jobId}/cancel`, {});
});
await test('guard: spoofed Origin -> 403', async () => {
  for (const origin of ['http://evil.example', 'null', `http://127.0.0.1:${port + 1}`, `https://127.0.0.1:${port}`]) {
    const r = await post('/api/export/start', { fps: 24 }, { ...JSONH, Origin: origin });
    assert.equal(r.status, 403, origin);
    assert.equal(r.json.ok, false);
  }
  assert.equal((await call('GET', '/api/ingest/capabilities', { headers: { Origin: 'http://evil.example' } })).status, 403);
  assert.equal((await post('/api/export/start', { fps: 24 }, { ...JSONH, Origin: `http://localhost:${port}` })).status, 200, 'own origin is fine');
});
await test('guard: missing custom header -> 403', async () => {
  const r = await post('/api/export/start', { fps: 24 }, { 'Content-Type': 'application/json' });
  assert.equal(r.status, 403);
  assert.equal((await post('/api/export/start', { fps: 24 }, { 'Content-Type': 'text/plain', 'X-Logo-Vanity': '0' })).status, 403);
  assert.equal((await call('POST', '/api/ingest', { headers: { 'Content-Type': 'multipart/form-data; boundary=x' }, body: '--x--' })).status, 403);
});
await test('guard: wrong Host (DNS rebinding) -> 403', async () => {
  for (const host of ['evil.example', `evil.example:${port}`, `127.0.0.1:${port + 1}`, '127.0.0.1']) {
    const r = await post('/api/export/start', { fps: 24 }, { ...JSONH, Host: host });
    assert.equal(r.status, 403, host);
  }
  assert.equal((await call('GET', '/api/ingest/capabilities', { headers: { Host: 'evil.example' } })).status, 403);
  assert.equal((await post('/api/export/start', { fps: 24 }, { ...JSONH, Host: `localhost:${port}` })).status, 200, 'localhost is fine');
});

const W = 64, H = 48;
await test('export: 16-bit frames -> PNG sequence (rgba64be), ProRes 4444 and WebM with colour tags', async () => {
  const start1 = await post('/api/export/start', { name: 'server-test', fps: 24, width: W, height: H, frames: 4 });
  const id = start1.json.jobId;
  for (let n = 0; n < 4; n++) assert.equal((await sendFrame(id, n, W, H, 16)).status, 200);
  assert.equal((await call('POST', `/api/export/${id}/frame/9?raw=${W}x${H}&depth=16`, { headers: { ...OK, 'Content-Type': 'application/octet-stream' }, body: frameBody(W, H, 16, 0) })).status, 400, 'index beyond total');
  assert.equal((await call('POST', `/api/export/${id}/frame/0?raw=${W}x${H}&depth=16`, { headers: { ...OK, 'Content-Type': 'application/octet-stream' }, body: frameBody(W, H, 8, 0) })).status, 400, '8-bit body for a 16-bit declaration is a size mismatch');
  const fin = await post(`/api/export/${id}/finish`, { format: 'all', fps: 24 });
  assert.equal(fin.status, 200, JSON.stringify(fin.json));
  const dir = fin.json.absoluteFolder;
  const probe = (f, extra) => JSON.parse(execFileSync(FFPROBE, ['-v', 'error', '-select_streams', 'v:0', '-show_entries', `stream=codec_name,profile,pix_fmt,color_space,color_transfer,color_primaries,color_range${extra || ''}`, '-of', 'json', f])).streams[0];
  const png = probe(path.join(dir, 'frame_00001.png'));
  assert.equal(png.pix_fmt, 'rgba64be');
  const mov = probe(path.join(dir, 'server-test.mov'));
  assert.equal(mov.codec_name, 'prores');
  assert.equal(mov.profile, '4444');
  assert.deepEqual([mov.color_primaries, mov.color_transfer, mov.color_space], ['bt709', 'iec61966-2-1', 'bt709'], `mov tags ${JSON.stringify(mov)}`);
  const webm = probe(path.join(dir, 'server-test.webm'));
  assert.deepEqual([webm.color_primaries, webm.color_transfer, webm.color_space], ['bt709', 'iec61966-2-1', 'bt709'], `webm tags ${JSON.stringify(webm)}`);
  const prog = await call('GET', `/api/export/${id}/progress`);
  assert.equal(prog.json.state, 'done');
  assert.equal((await post(`/api/export/${id}/finish`, { format: 'all' })).status, 409, 'finish twice is rejected');
  return `mov ${mov.color_primaries}/${mov.color_transfer}/${mov.color_space}, webm ${webm.color_primaries}/${webm.color_transfer}/${webm.color_space}`;
});
await test('export: finish requires every frame 1..total and names the missing ones', async () => {
  const id = (await post('/api/export/start', { name: 'gap', fps: 24, width: W, height: H, frames: 5 })).json.jobId;
  for (const n of [0, 1, 4]) await sendFrame(id, n, W, H, 8);
  const fin = await post(`/api/export/${id}/finish`, { format: 'png-sequence' });
  assert.equal(fin.status, 400);
  assert.match(fin.json.error, /missing 2 of 5 frames: 3, 4/);
  await sendFrame(id, 2, W, H, 8);
  await sendFrame(id, 3, W, H, 8);
  assert.equal((await post(`/api/export/${id}/finish`, { format: 'png-sequence' })).status, 200, 'job stays receiving after a rejected finish');
});
await test('export: invalid fps and bad format are rejected without leaving the receiving state', async () => {
  const id = (await post('/api/export/start', { fps: 24, width: W, height: H, frames: 1 })).json.jobId;
  await sendFrame(id, 0, W, H, 8);
  for (const fps of [0, -3, 1000, 'abc']) assert.equal((await post(`/api/export/${id}/finish`, { format: 'png-sequence', fps })).status, 400, String(fps));
  assert.equal((await post(`/api/export/${id}/finish`, { format: 'gif' })).status, 400);
  assert.equal((await post(`/api/export/${id}/finish`, { format: 'png-sequence' })).status, 200);
});
await test('export: cancelled jobs lose their frames; later frames are refused', async () => {
  const start1 = await post('/api/export/start', { name: 'cancel-me', fps: 24, width: W, height: H, frames: 3 });
  const id = start1.json.jobId;
  await sendFrame(id, 0, W, H, 8);
  assert.ok(fs.existsSync(start1.json.absoluteFolder));
  assert.equal((await post(`/api/export/${id}/cancel`, {})).status, 200);
  assert.equal(fs.existsSync(start1.json.absoluteFolder), false, 'folder removed');
  assert.equal((await sendFrame(id, 1, W, H, 8)).status, 409);
  assert.equal((await post(`/api/export/${id}/finish`, { format: 'png-sequence' })).status, 409);
  assert.equal(fs.existsSync(start1.json.absoluteFolder), false);
});

for (const d of fs.readdirSync(path.join(root, 'exports'))) if (/^(server-test|gap|guard-ok|cancel-me)-/.test(d)) fs.rmSync(path.join(root, 'exports', d), { recursive: true, force: true });
server.close();
console.log(failed ? `\n${failed} test(s) FAILED` : '\nAll server tests passed');
process.exit(failed ? 1 : 0);
