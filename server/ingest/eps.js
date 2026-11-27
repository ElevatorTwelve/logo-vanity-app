// EPS -> SVG via Ghostscript (EPS -> PDF, text to outlines) and poppler's pdftocairo (PDF -> SVG).
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtemp, writeFile, readFile, rm, access } from 'node:fs/promises';
import { constants } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { IngestError } from './errors.js';

const execFileP = promisify(execFile);
const EXTRA_PATHS = ['/opt/homebrew/bin', '/usr/local/bin', '/opt/local/bin'];
const SEARCH = [...(process.env.PATH || '').split(path.delimiter), ...EXTRA_PATHS].filter(Boolean);
const MAX_EPS_BYTES = 80 * 1024 * 1024;
let toolsPromise = null;

async function find(bin) {
  for (const dir of SEARCH) {
    const p = path.join(dir, bin);
    try { await access(p, constants.X_OK); return p; } catch { /* next */ }
  }
  return null;
}

export function detectEpsTools(refresh = false) {
  if (!toolsPromise || refresh) {
    toolsPromise = (async () => {
      const [gs, pdftocairo] = await Promise.all([find('gs'), find('pdftocairo')]);
      return { gs, pdftocairo, available: Boolean(gs && pdftocairo) };
    })();
  }
  return toolsPromise;
}

export async function epsTool() {
  const t = await detectEpsTools();
  return t.available ? 'ghostscript+pdftocairo' : null;
}

export const EPS_MISSING_HINT = 'Install the EPS tools with: brew install ghostscript poppler';

export async function epsToSvg(buffer) {
  const tools = await detectEpsTools();
  if (!tools.available) {
    throw new IngestError('EPS conversion tools (ghostscript, poppler) are not installed.', EPS_MISSING_HINT, 501);
  }
  if (buffer.length > MAX_EPS_BYTES) throw new IngestError('The EPS file is too large.', 'Use an EPS under 80 MB.', 413);
  const head = buffer.subarray(0, 4);
  const looksEps = head.toString('latin1') === '%!PS' || (head[0] === 0xc5 && head[1] === 0xd0 && head[2] === 0xd3 && head[3] === 0xc6);
  if (!looksEps) throw new IngestError('The file does not look like an EPS (PostScript) document.', 'Export the logo as EPS from your design tool, or upload SVG/PNG.', 415);

  const dir = await mkdtemp(path.join(tmpdir(), 'logovanity-eps-'));
  try {
    const inFile = path.join(dir, 'in.eps');
    const pdf = path.join(dir, 'out.pdf');
    const svgFile = path.join(dir, 'out.svg');
    await writeFile(inFile, buffer);
    try {
      await execFileP(tools.gs, [
        '-dSAFER', '-dBATCH', '-dNOPAUSE', '-dQUIET', '-dEPSCrop', '-dNoOutputFonts',
        '-dAutoRotatePages=/None', '-sDEVICE=pdfwrite', `-sOutputFile=${pdf}`, inFile,
      ], { timeout: 60000, maxBuffer: 16 * 1024 * 1024, cwd: dir });
    } catch (e) {
      throw new IngestError('Ghostscript could not convert the EPS.', 'The EPS may be corrupt or use unsupported features. Re-export it, or upload an SVG/PNG.', 422);
    }
    try {
      await execFileP(tools.pdftocairo, ['-svg', pdf, svgFile], { timeout: 60000, maxBuffer: 16 * 1024 * 1024, cwd: dir });
    } catch (e) {
      throw new IngestError('pdftocairo could not convert the EPS to SVG.', 'Re-export the EPS, or upload an SVG/PNG.', 422);
    }
    return await readFile(svgFile, 'utf8');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
