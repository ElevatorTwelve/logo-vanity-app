// Run: node tests/full-export.mjs
// Full-duration 1920x1080 export of fixtures/nova.svg with preset hero-gold (16 samples, all formats).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import puppeteer from 'puppeteer-core';
import { start } from '../server.js';

const execFileP = promisify(execFile);
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const outDir = path.join(root, 'tests', 'out');
fs.mkdirSync(outDir, { recursive: true });

const CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const FFMPEG = fs.existsSync('/opt/homebrew/bin/ffmpeg') ? '/opt/homebrew/bin/ffmpeg' : 'ffmpeg';
const FFPROBE = fs.existsSync('/opt/homebrew/bin/ffprobe') ? '/opt/homebrew/bin/ffprobe' : 'ffprobe';

const probeStream = async (file, entries) => {
  const { stdout } = await execFileP(FFPROBE, ['-v', 'error', '-select_streams', 'v:0', '-show_entries', `stream=${entries}`, '-of', 'json', file]);
  return JSON.parse(stdout).streams[0];
};

const server = await start(0);
const base = `http://127.0.0.1:${server.address().port}`;
const browser = await puppeteer.launch({
  executablePath: CHROME,
  headless: 'new',
  args: ['--use-angle=metal', '--enable-gpu', '--ignore-gpu-blocklist', '--no-first-run', '--window-size=1400,900'],
});

try {
  const page = await browser.newPage();
  page.setDefaultTimeout(0);
  await page.setViewport({ width: 1400, height: 900 });
  page.on('pageerror', (e) => console.log(`pageerror: ${e.message}`));
  await page.goto(base, { waitUntil: 'load' });
  await page.waitForFunction('window.app && window.app.presets.length > 0');

  await page.evaluate(async () => {
    const blob = await (await fetch('/fixtures/nova.svg')).blob();
    await window.app.loadFiles([new File([blob], 'nova.svg')]);
  });
  await page.evaluate(() => window.app.applyPreset('hero-gold'));
  const { duration, fps } = await page.evaluate(() => ({ duration: window.engine.getSequence().meta.duration, fps: window.engine.getSequence().meta.fps }));
  console.log(`duration=${duration} fps=${fps} frames=${Math.round(duration * fps)}`);

  const res = await page.evaluate(() => window.app.exportSequence({ width: 1920, height: 1080, samples: 16, format: 'all', name: 'nova-hero-gold' }));
  console.log('result:', JSON.stringify(res, null, 2));
  console.log('outputs:');
  for (const o of res.outputs) console.log('  ' + path.join(root, o));

  const dir = res.absoluteFolder;
  const mov = path.join(root, res.outputs.find((o) => o.endsWith('.mov')));

  const m = await probeStream(mov, 'codec_name,profile,pix_fmt,width,height,nb_frames,r_frame_rate,color_transfer,color_primaries');
  console.log('mov ffprobe:', JSON.stringify(m, null, 2));

  const firstPng = fs.readdirSync(dir).filter((f) => f.endsWith('.png')).sort()[0];
  const png = await probeStream(path.join(dir, firstPng), 'pix_fmt');
  console.log(`first PNG (${firstPng}) pix_fmt: ${png.pix_fmt}`);

  const movDuration = Number((await execFileP(FFPROBE, ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', mov])).stdout.trim());
  const t = (0.75 * movDuration).toFixed(3);
  const frameOut = path.join(outDir, 'full-export-frame.png');
  await execFileP(FFMPEG, [
    '-y', '-v', 'error', '-i', mov, '-ss', t,
    '-filter_complex', '[0:v]format=rgba[fg];color=c=0x808080:s=1920x1080,format=rgba[bg];[bg][fg]overlay=format=auto,format=rgb24',
    '-frames:v', '1', frameOut,
  ]);
  console.log(`frame at t=${t}s (75% of ${movDuration.toFixed(3)}s) -> ${frameOut}`);
} finally {
  await browser.close();
  await new Promise((r) => server.close(r));
}
