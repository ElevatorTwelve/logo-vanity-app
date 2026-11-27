// Regenerates the bundled geometry libraries in public/src/vendor/ (no build step is needed to run the app):
//   clipper2.js  Clipper2 polygon union / offset (from @countertype/clipper2-ts)
//   cdt.js       Delaunator + Constrainautor constrained triangulation
// LICENSES.txt next to the bundles carries the full notices of the bundled libraries (BSL-1.0, ISC).
// Usage: npm run vendor
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const nm = (p) => path.join(root, 'node_modules', p);
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lv-vendor-'));
const bundles = {
  'clipper2.js': `export { Clipper64, ClipperOffset, JoinType, EndType, FillRule, ClipType, PolyTree64, makePath } from '${nm('@countertype/clipper2-ts/dist/index.js')}';`,
  'cdt.js': `import Delaunator from '${nm('delaunator/index.js')}';\nimport Constrainautor from '${nm('@kninnug/constrainautor/lib/Constrainautor.mjs')}';\nexport { Delaunator, Constrainautor };`,
};
for (const [out, source] of Object.entries(bundles)) {
  const entry = path.join(dir, out);
  fs.writeFileSync(entry, source);
  execFileSync(nm('.bin/esbuild'), [entry, '--bundle', '--format=esm', '--minify', '--legal-comments=eof', `--outfile=${path.join(root, 'public', 'src', 'vendor', out)}`], { stdio: 'inherit' });
}
const notices = [
  ['Clipper2 (@countertype/clipper2-ts), Boost Software License 1.0', '@countertype/clipper2-ts/LICENSE'],
  ['Delaunator, ISC License', 'delaunator/LICENSE'],
  ['Constrainautor (@kninnug/constrainautor), ISC License', '@kninnug/constrainautor/LICENSE'],
];
const bar = '='.repeat(78);
fs.writeFileSync(
  path.join(root, 'public', 'src', 'vendor', 'LICENSES.txt'),
  `Third-party code bundled into clipper2.js and cdt.js in this directory.\n\n${notices.map(([title, file]) => `${bar}\n${title}\n${bar}\n\n${fs.readFileSync(nm(file), 'utf8').trim()}\n`).join('\n')}`,
);
fs.rmSync(dir, { recursive: true, force: true });
