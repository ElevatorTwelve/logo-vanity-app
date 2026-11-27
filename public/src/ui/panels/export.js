import { h, download } from '../dom.js';
import { button, numberField, row, section, selectField, toggle } from '../controls.js';
import { makePanel } from '../panel.js';
import { ui } from '../session.js';
import { exportSequence, encodePNG } from '../../exporter.js';

export const RESOLUTIONS = [
  { id: '1080p', label: '1080p  1920 x 1080', w: 1920, h: 1080 },
  { id: '1440p', label: '1440p  2560 x 1440', w: 2560, h: 1440 },
  { id: '4k', label: '4K UHD  3840 x 2160', w: 3840, h: 2160 },
  { id: 'square', label: 'Square  1080 x 1080', w: 1080, h: 1080 },
  { id: 'vertical', label: 'Vertical 9:16  1080 x 1920', w: 1080, h: 1920 },
];
const QUALITY = { draft: 4, good: 16, final: 32 };
const FORMATS = [
  { value: 'prores4444', label: 'ProRes 4444 with alpha (.mov)' },
  { value: 'png-sequence', label: 'PNG sequence with alpha' },
  { value: 'webm-alpha', label: 'WebM VP9 with alpha' },
  { value: 'all', label: 'All formats' },
];

const fmtTime = (s) => `${Math.floor(s / 60)}:${String(Math.round(s % 60)).padStart(2, '0')}`;

export function createExportPanel(ctx) {
  const opts = { samples: 16, shutter: 180, format: 'prores4444', start: 0, end: null };
  let abort = null;
  const draft = { open: false, name: '', description: '', tags: '', includeObjects: false, thumb: null, busy: false, gen: 0, thumbKey: null, thumbCanvas: null };
  const total = () => Math.max(1, Math.round(ctx.seq.meta.duration * ctx.seq.meta.fps));
  const resId = () => RESOLUTIONS.find((r) => r.w === ctx.seq.meta.width && r.h === ctx.seq.meta.height)?.id || 'custom';
  const qualityId = () => Object.keys(QUALITY).find((k) => QUALITY[k] === opts.samples) || 'custom';
  const progress = h('div', { class: 'progress', id: 'export-progress', hidden: true }, h('div', { class: 'bar' }, h('i')), h('span', { class: 'mono' }));
  const result = h('div', { class: 'result', id: 'export-result' });
  const setProgress = (frac, text) => {
    progress.hidden = false;
    progress.querySelector('i').style.width = `${Math.round(frac * 100)}%`;
    progress.querySelector('span').textContent = text;
  };

  async function run() {
    if (ui.exporting) return;
    if (ui.mode !== 'sequence') ctx.setMode('sequence');
    abort = new AbortController();
    ui.set('exporting', true);
    result.replaceChildren();
    const t0 = performance.now();
    ctx.refreshPanels(true);
    try {
      await ctx.flush();
      const n = total();
      const start = Math.min(opts.start, n - 1);
      const end = Math.min(opts.end ?? n - 1, n - 1);
      const frames = Math.max(1, end - start + 1);
      const seq = ctx.seq;
      const out = await exportSequence(ctx.engine, {
        name: seq.name, width: seq.meta.width, height: seq.meta.height, fps: seq.meta.fps, samples: opts.samples, shutter: opts.shutter,
        format: opts.format, startFrame: start, frames,
      }, {
        signal: abort.signal,
        onProgress: (p) => {
          if (p.phase === 'encode') { setProgress(1, 'Encoding...'); return; }
          const done = p.frame / p.total, elapsed = (performance.now() - t0) / 1000;
          setProgress(done, `Frame ${p.frame + 1}/${p.total}${p.frame > 0 ? `  ETA ${fmtTime((elapsed / p.frame) * (p.total - p.frame))}` : ''}`);
        },
      });
      setProgress(1, `Done in ${fmtTime((performance.now() - t0) / 1000)}`);
      result.replaceChildren(
        h('div', { class: 'ok' }, 'Export complete'),
        h('code', { class: 'path', id: 'export-folder' }, out.absoluteFolder),
        h('ul', null, out.outputs.map((o) => h('li', { class: 'mono' }, o.split('/').pop() || o))));
    } catch (err) {
      setProgress(0, err.message === 'cancelled' ? 'Cancelled' : 'Failed');
      result.replaceChildren(err.message === 'cancelled' ? '' : h('div', { class: 'err', id: 'export-error' }, err.message));
    } finally {
      abort = null;
      ui.set('exporting', false);
      ctx.viewport.invalidate();
      ctx.refreshPanels(true);
    }
  }

  async function saveStill() {
    await ctx.enterSequence();
    await ctx.flush();
    const seq = ctx.seq;
    const f = ctx.engine.renderFrameRGBA(ui.time, { width: seq.meta.width, height: seq.meta.height, samples: opts.samples, shutter: opts.shutter, fps: seq.meta.fps, frame: Math.round(ui.time * seq.meta.fps) });
    download(await encodePNG(f.width, f.height, f.data), `${seq.name}_f${String(Math.round(ui.time * seq.meta.fps)).padStart(4, '0')}.png`);
    ctx.viewport.invalidate();
  }

  function paintDraftThumb(canvas) {
    const src = draft.thumbCanvas;
    if (!src) return;
    canvas.width = src.width;
    canvas.height = src.height;
    canvas.getContext('2d').drawImage(src, 0, 0);
  }

  /** Render the draft's thumbnail once per dialog open (and when "Include objects" changes); panel rebuilds only repaint the kept image. A newer request cancels an older one. */
  async function renderDraftThumb(canvas) {
    const key = String(draft.includeObjects);
    if (draft.thumbKey === key && draft.thumbCanvas) { paintDraftThumb(canvas); return; }
    const gen = ++draft.gen;
    try {
      const { canvas: src, url } = await ctx.userPresets.thumbnailOf(draft.includeObjects);
      if (gen !== draft.gen) return;
      Object.assign(draft, { thumb: url, thumbCanvas: src, thumbKey: key });
      paintDraftThumb(canvas);
    } catch { if (gen === draft.gen) draft.thumb = null; }
  }

  /** "Save as new preset": name, description, tags, include-objects switch and a thumbnail of the current look. */
  function savePresetSection(busy) {
    const open = (on) => { draft.open = on; draft.gen++; draft.thumbKey = null; draft.thumbCanvas = null; if (on && !draft.name) draft.name = ctx.seq.name; ctx.refreshPanels(true); };
    const trigger = h('div', { class: 'btnrow' }, button('Save as new preset', () => open(true), { id: 'save-preset-btn', disabled: busy || !ui.hasLogo, title: 'Keep the current camera, lights, environment, materials, animation, post and geometry defaults as a reusable preset' }));
    if (!draft.open || busy) return trigger;
    const preview = h('canvas', { class: 'thumbprev', id: 'save-preset-thumb', width: 224, height: 126 });
    renderDraftThumb(preview);
    const text = (id, key, extra = {}) => h('input', { type: 'text', class: 'text', id, value: draft[key], onInput: (e) => { draft[key] = e.target.value; }, ...extra });
    const confirm = button('Save preset', async () => {
      const name = draft.name.trim();
      if (!name || draft.busy) return;
      draft.busy = true;
      try {
        const rec = await ctx.userPresets.save({ name, description: draft.description, tags: draft.tags.split(',').map((t) => t.trim()).filter(Boolean), includeObjects: draft.includeObjects, thumb: draft.thumb });
        Object.assign(draft, { open: false, name: '', description: '', tags: '', includeObjects: false, thumb: null, thumbKey: null, thumbCanvas: null, gen: draft.gen + 1 });
        if (ctx.userPresets.isPending(rec.id)) ctx.toast(`Preset saved in this browser only: the preset store did not accept it (${ctx.userPresets.error() || 'unreachable'}). It will be sent again automatically.`, 9000);
        else ctx.toast('Preset saved. Find it under "my presets" in the gallery.');
      } catch (err) {
        ctx.toast(err.message, 6000);
      } finally {
        draft.busy = false;
        ctx.refreshPanels(true);
      }
    }, { id: 'save-preset-confirm', cls: 'primary' });
    return h('div', { class: 'save-preset', id: 'save-preset-dialog' },
      h('div', { class: 'field' }, h('label', { for: 'save-preset-name' }, 'Name'), text('save-preset-name', 'name', { maxlength: 80 })),
      h('div', { class: 'field' }, h('label', { for: 'save-preset-desc' }, 'Description (optional)'), text('save-preset-desc', 'description', { maxlength: 300 })),
      h('div', { class: 'field' }, h('label', { for: 'save-preset-tags' }, 'Tags (optional, comma separated)'), text('save-preset-tags', 'tags')),
      row('Include objects', toggle({ id: 'save-preset-objects', value: draft.includeObjects, onChange: (v) => { draft.includeObjects = v; renderDraftThumb(preview); } }), null, 'Also store groups, shapes, transforms, per-object materials and geometry. Without it the preset only holds the look and can be applied to any logo.'),
      preview,
      h('p', { class: 'hint' }, 'Stores camera, lights, environment, material defaults, animation, post and geometry defaults. Uploaded images and HDR files are not stored.'),
      ctx.seq.camera.baked ? h('p', { class: 'hint', id: 'save-preset-baked-note' }, 'The imported camera is not saved in a preset.') : null,
      h('div', { class: 'btnrow' }, confirm, button('Cancel', () => open(false), { id: 'save-preset-cancel' })));
  }

  return makePanel({
    sig: () => [ui.exporting, total(), ctx.seq.environment.background.enabled, draft.open, ui.hasLogo].join('|'),
    build(b) {
      const meta = () => ctx.seq.meta;
      const n = total();
      const busy = ui.exporting;
      const output = h('div', null,
        row('Name', b.add({ el: h('input', { class: 'text', id: 'export-name', value: ctx.seq.name, onChange: (e) => ctx.edit((s) => { s.name = e.target.value.trim() || 'Untitled'; }) }), set: (v) => { const i = document.getElementById('export-name'); if (i && document.activeElement !== i) i.value = v; } }, () => ctx.seq.name)),
        row('Resolution', b.add(selectField({
          id: 'export-res', options: [...RESOLUTIONS.map((r) => ({ value: r.id, label: r.label })), { value: 'custom', label: 'Custom' }], value: resId(),
          onChange: (v) => { const r = RESOLUTIONS.find((x) => x.id === v); if (r) ctx.edit((s) => { s.meta.width = r.w; s.meta.height = r.h; }); },
        }), resId)),
        row('Size', h('span', { class: 'vec' },
          b.add(numberField({ min: 16, max: 7680, step: 2, decimals: 0, unit: 'w', onInput: (v) => ctx.edit((s) => { s.meta.width = Math.round(v); }, 'meta.w') }), () => meta().width).el,
          b.add(numberField({ min: 16, max: 7680, step: 2, decimals: 0, unit: 'h', onInput: (v) => ctx.edit((s) => { s.meta.height = Math.round(v); }, 'meta.h') }), () => meta().height).el)),
        row('Frame rate', b.add(numberField({ min: 1, max: 120, step: 1, decimals: 0, def: 24, unit: 'fps', onInput: (v) => ctx.edit((s) => { s.meta.fps = Math.round(v); }, 'meta.fps') }), () => meta().fps)),
        row('Frame range', h('span', { class: 'vec' },
          numberField({ value: opts.start, min: 0, max: n - 1, step: 1, decimals: 0, def: 0, onInput: (v) => { opts.start = Math.round(v); } }).el,
          numberField({ value: opts.end ?? n - 1, min: 0, max: n - 1, step: 1, decimals: 0, def: n - 1, onInput: (v) => { opts.end = Math.round(v); } }).el)),
        row('Format', selectField({ id: 'export-format', options: FORMATS, value: opts.format, onChange: (v) => { opts.format = v; } })));
      const quality = h('div', null,
        row('Quality', b.add(selectField({
          id: 'export-quality', options: [{ value: 'draft', label: 'Draft (4)' }, { value: 'good', label: 'Good (16)' }, { value: 'final', label: 'Final (32)' }, { value: 'custom', label: 'Custom' }], value: qualityId(),
          onChange: (v) => { if (QUALITY[v]) { opts.samples = QUALITY[v]; ctx.refreshPanels(true); } },
        }), qualityId)),
        row('Samples', numberField({ value: opts.samples, min: 1, max: 128, step: 1, decimals: 0, def: 16, onCommit: (v) => { opts.samples = Math.round(v); ctx.refreshPanels(true); } }), null, 'Samples per frame: anti-aliasing, motion blur and depth of field'),
        row('Shutter angle', numberField({ value: opts.shutter, min: 0, max: 360, step: 1, decimals: 0, def: 180, unit: 'deg', onInput: (v) => { opts.shutter = v; } })));
      const actions = h('div', { class: 'btnrow' },
        button('Export', run, { id: 'export-start', cls: 'primary', disabled: busy || !ui.hasLogo }),
        busy ? button('Cancel', () => abort?.abort(), { id: 'export-cancel' }) : null,
        button('Save still', saveStill, { id: 'save-still', disabled: busy || !ui.hasLogo, title: 'PNG with alpha of the frame at the playhead' }));
      const sections = [section('Output', output, { id: 'exp-output' }), section('Quality', quality, { id: 'exp-quality' })];
      for (const el of sections) el.inert = busy;
      const bgHint = ctx.seq.environment.background.enabled ? h('p', { class: 'hint pad', id: 'export-bg-hint' }, 'The backdrop is on: exports are opaque where it covers (no transparency).') : null;
      const presets = section('Presets', savePresetSection(busy), { id: 'exp-presets' });
      presets.inert = busy;
      return [...sections, presets, bgHint, h('div', { class: 'pad' }, actions, progress, result)];
    },
  });
}
