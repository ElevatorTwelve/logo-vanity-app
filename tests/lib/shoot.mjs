// Shared helpers for the v2 geometry test and its evidence scripts: browser launch and a one-call still renderer.
import puppeteer from 'puppeteer-core';

export const CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';

export function launch() {
  return puppeteer.launch({
    executablePath: CHROME,
    headless: 'new',
    args: ['--use-angle=metal', '--enable-gpu', '--ignore-gpu-blocklist', '--no-first-run', '--window-size=1400,900'],
  });
}

/**
 * Load `svg` in the app and render one still of a studio shot.
 * @param {import('puppeteer-core').Page} page a page already on the app with window.app ready
 * @param {string} svg normalized SVG text
 * @param {{w?:number,h?:number,cam?:number[],target?:number[],fov?:number,logo?:Object,mat?:string,lights?:Object[],env?:string,envI?:number,samples?:number}} o
 * @returns {Promise<Buffer>} PNG
 */
export async function shoot(page, svg, o = {}) {
  await page.evaluate((s) => window.app.loadSvgText(s), svg);
  const url = await page.evaluate(async (o) => {
    const w = o.w || 1400, h = o.h || 900;
    const mat = o.mat || 'clay-gray';
    await window.app.setSequence({
      name: 'shot',
      meta: { fps: 24, duration: 1, width: w, height: h, seed: 1 },
      logo: { fitWidth: 10, depth: 1.1, bevelSize: 0.07, bevelThickness: 0.07, bevelSegments: 6, curveSegments: 24, creaseAngle: 48, uvScale: 0.25, partOffsets: {}, ...(o.logo || {}) },
      camera: { keyframes: [{ t: 0, position: o.cam || [0, 0, 14], target: o.target || [0, 0, 0], fov: o.fov || 30, roll: 0 }] },
      lights: o.lights || [
        { id: 'key', type: 'area', color: '#fff4e0', intensity: 40, position: [-6, 8, 9], target: [0, 0, 0], size: [8, 4] },
        { id: 'rim', type: 'area', color: '#aac4ff', intensity: 18, position: [8, 3, 6], target: [0, 0, 0], size: [6, 2] },
      ],
      environment: { kind: 'procedural', preset: o.env || 'studio-softbox', intensity: o.envI ?? 0.8 },
      materials: { default: { face: o.mat?.face || mat, bevel: o.mat?.bevel || mat, side: o.mat?.side || mat } },
      animation: { style: 'unit-arrive', params: {}, start: 0, duration: 0.1, stagger: 0 },
      post: { bloom: { enabled: false } },
    });
    return window.app.captureFramePNG(0.5, { width: w, height: h, samples: o.samples || 4 });
  }, o);
  return Buffer.from(url.split(',')[1], 'base64');
}
