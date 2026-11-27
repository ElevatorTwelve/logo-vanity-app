import express from 'express';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { registerExport } from './server/export.js';
import { apiGuard } from './server/guard.js';
import { registerUserPresets } from './server/user-presets.js';
import { registerUserBevels } from './server/user-bevels.js';

const root = path.dirname(fileURLToPath(import.meta.url));
const app = express();

app.disable('x-powered-by');
app.use('/api', apiGuard);
app.use(express.json({ limit: '1mb' }));

const three = path.join(root, 'node_modules', 'three');
app.use('/vendor/three/build', express.static(path.join(three, 'build')));
app.use('/vendor/three/addons', express.static(path.join(three, 'examples', 'jsm')));
app.use(express.static(path.join(root, 'public')));
app.use('/fixtures', express.static(path.join(root, 'fixtures')));
// The Blender scripts: only .py files of scripts/blender (no listing, no dotfiles, no other file types).
app.use('/blender-scripts', (req, res, next) => (/^\/[\w-]+\.py$/.test(req.path) ? next() : res.status(404).end()), express.static(path.join(root, 'scripts', 'blender'), { index: false, dotfiles: 'deny' }));

registerExport(app, path.resolve(root, process.env.LOGO_VANITY_EXPORTS_DIR || 'exports'));
const presetsDir = path.resolve(root, process.env.LOGO_VANITY_PRESETS_DIR || 'user-presets');
registerUserPresets(app, presetsDir);
registerUserBevels(app, path.join(presetsDir, 'bevels'));

try {
  const { registerIngest } = await import('./server/ingest.js');
  registerIngest(app);
} catch (err) {
  if (err.code !== 'ERR_MODULE_NOT_FOUND') throw err;
  console.warn('ingest module not available yet; /api/ingest disabled');
}

app.use((err, _req, res, _next) => {
  const status = err.status || 500;
  if (status >= 500) console.error('request failed:', err);
  res.status(status).json({ ok: false, error: status >= 500 ? 'The request could not be completed.' : err.message });
});

/**
 * Start the server on 127.0.0.1.
 * @param {number} [port]
 * @returns {Promise<import('node:http').Server>}
 */
export function start(port = Number(process.env.PORT) || 4173) {
  return new Promise((resolve, reject) => {
    const server = app.listen(port, '127.0.0.1', (err) => {
      if (err) {
        if (err.code === 'EADDRINUSE') {
          err.message = `Port ${port} is in use. Another copy of Vertice-3D may be running. `
            + `Stop it (lsof -ti tcp:${port} | xargs kill) or start with PORT=<other> npm start.`;
        }
        reject(err);
        return;
      }
      console.log(`Vertice-3D running at http://127.0.0.1:${server.address().port}`);
      resolve(server);
    });
  });
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  await start().catch((err) => {
    console.error(err.message);
    process.exit(1);
  });
}
