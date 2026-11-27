/**
 * @typedef {Object} ExportOptions
 * @property {string} [name] file base name
 * @property {number} [width] default sequence width
 * @property {number} [height] default sequence height
 * @property {number} [fps] default sequence fps
 * @property {number} [samples] sub-samples per frame (1 = no motion blur / jitter AA), default 8
 * @property {number} [shutter] shutter angle in degrees, default 180
 * @property {'png-sequence'|'prores4444'|'webm-alpha'|'all'} [format]
 * @property {number} [startFrame] first frame index (default 0)
 * @property {number} [frames] number of frames (default duration*fps)
 * @property {8|16} [bitDepth] frame precision sent to the encoder, default 16 (8 keeps the dithered 8-bit path)
 */

const CRC = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

function crc32(bytes) {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) c = CRC[(c ^ bytes[i]) & 255] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

/**
 * Encode straight-alpha RGBA8 into a PNG (exact: no canvas premultiplication round trip).
 * @param {number} width
 * @param {number} height
 * @param {Uint8Array} rgba
 * @returns {Promise<Blob>}
 */
export async function encodePNG(width, height, rgba) {
  const stride = width * 4;
  const raw = new Uint8Array((stride + 1) * height);
  for (let y = 0; y < height; y++) raw.set(rgba.subarray(y * stride, (y + 1) * stride), y * (stride + 1) + 1);
  const z = new Uint8Array(await new Response(new Blob([raw]).stream().pipeThrough(new CompressionStream('deflate'))).arrayBuffer());
  const chunk = (type, data) => {
    const out = new Uint8Array(12 + data.length);
    const dv = new DataView(out.buffer);
    dv.setUint32(0, data.length);
    for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
    out.set(data, 8);
    dv.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)));
    return out;
  };
  const ihdr = new Uint8Array(13);
  const dv = new DataView(ihdr.buffer);
  dv.setUint32(0, width);
  dv.setUint32(4, height);
  ihdr.set([8, 6, 0, 0, 0], 8);
  return new Blob([new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', z), chunk('IEND', new Uint8Array(0))], { type: 'image/png' });
}

/**
 * Render one frame to a straight-alpha PNG data URL.
 * @param {import('./engine.js').Engine} engine
 * @param {number} t seconds
 * @param {{width?:number,height?:number,samples?:number,shutter?:number}} [opts]
 * @returns {Promise<string>} data:image/png;base64,...
 */
export async function captureFramePNG(engine, t, opts = {}) {
  await engine.ready();
  const { width, height, data } = engine.renderFrameRGBA(t, { ...opts, bitDepth: 8 });
  const blob = await encodePNG(width, height, data);
  return new Promise((resolve) => {
    const r = new FileReader();
    r.onload = () => resolve(r.result);
    r.readAsDataURL(blob);
  });
}

const post = async (url, body, headers = {}) => {
  const res = await fetch(url, { method: 'POST', body, headers: { 'X-Logo-Vanity': '1', ...headers } });
  const json = await res.json();
  if (!json.ok) throw new Error(json.error || `request failed: ${url}`);
  return json;
};

/**
 * Render every frame offline and upload them to the server, then encode.
 * @param {import('./engine.js').Engine} engine
 * @param {ExportOptions} opts
 * @param {{onProgress?:(p:{frame:number,total:number,phase:string})=>void, signal?:AbortSignal}} [hooks]
 * @returns {Promise<{outputs:string[],folder:string,frames:number}>}
 */
export async function exportSequence(engine, opts = {}, hooks = {}) {
  const seq = engine.getSequence();
  const width = opts.width ?? seq.meta.width, height = opts.height ?? seq.meta.height, fps = opts.fps ?? seq.meta.fps;
  const total = opts.frames ?? Math.max(1, Math.round(seq.meta.duration * fps));
  const first = opts.startFrame ?? 0;
  const bitDepth = opts.bitDepth === 8 ? 8 : 16;
  await engine.ready();
  const { jobId } = await post('/api/export/start', JSON.stringify({ name: opts.name || seq.name, fps, width, height, frames: total }), { 'Content-Type': 'application/json' });
  let pending = null;
  try {
    for (let i = 0; i < total; i++) {
      if (hooks.signal?.aborted) throw new Error('cancelled');
      hooks.onProgress?.({ frame: i, total, phase: 'render' });
      await new Promise((r) => setTimeout(r));
      const f = engine.renderFrameRGBA((first + i) / fps, { width, height, samples: opts.samples ?? 8, shutter: opts.shutter ?? 180, fps, frame: first + i, bitDepth });
      await pending;
      pending = post(`/api/export/${jobId}/frame/${i}?raw=${f.width}x${f.height}&depth=${bitDepth}`, f.data, { 'Content-Type': 'application/octet-stream' });
    }
    await pending;
    hooks.onProgress?.({ frame: total, total, phase: 'encode' });
    return await post(`/api/export/${jobId}/finish`, JSON.stringify({ format: opts.format || 'prores4444', fps, bitDepth }), { 'Content-Type': 'application/json' });
  } catch (err) {
    pending?.catch(() => {});
    await fetch(`/api/export/${jobId}/cancel`, { method: 'POST', headers: { 'X-Logo-Vanity': '1' } }).catch(() => {});
    throw err;
  }
}
