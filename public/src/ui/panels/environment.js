import { h } from '../dom.js';
import { button, numberField, row, section, segmented, selectField, slider, toggle } from '../controls.js';
import { makePanel, animated } from '../panel.js';
import { ui } from '../session.js';
import { ENV_PRESET_IDS } from '../../environments.js';
import { readImageFile } from '../image-file.js';

const pretty = (id) => id.replace(/-/g, ' ').replace(/^./, (c) => c.toUpperCase());

export function createEnvironmentPanel(ctx) {
  const env = () => ctx.seq.environment;
  const hdrReady = () => env().kind === 'hdr' && !!env().hdrUrl;
  const bg = () => env().background;
  const bgSet = (key, ck) => (v) => ctx.edit((s) => { s.environment.background[key] = v; }, ck ? `env.bg.${key}` : undefined);
  const bgRow = (b, label, key, o, title) => row(label, b.add(slider({ ...o, onInput: bgSet(key, true) }), () => bg()[key]), null, title);
  const blurRow = (b) => {
    const i = slider({ min: 0, max: 1, step: 0.01, def: 0.6, onInput: (v) => ctx.setProp('env:blur', v) });
    return row('Blur', i, animated(ctx, b, 'env:blur', i), 'How far out of focus the backdrop is');
  };

  async function loadBackground(file) {
    try {
      const img = await readImageFile(file);
      const pano = img.width / img.height >= 1.9;
      ctx.edit((s) => { Object.assign(s.environment.background, { enabled: true, source: 'image', imageUrl: img.dataUrl, imageName: file.name, span: pano ? 360 : 110, rotation: 0 }); });
    } catch (err) { ctx.toast(err.message); }
  }

  function backgroundSection(b) {
    const g = bg();
    const input = h('input', { type: 'file', id: 'bg-input', accept: 'image/png,image/jpeg', class: 'visually-hidden', onChange: (ev) => { const f = ev.target.files[0]; if (f) loadBackground(f); ev.target.value = ''; } });
    const drop = h('div', {
      class: 'drop small', id: 'bg-drop', tabindex: '0', role: 'button',
      onClick: () => input.click(),
      onKeydown: (ev) => { if (ev.key === 'Enter') input.click(); },
      onDragover: (ev) => { ev.preventDefault(); drop.classList.add('over'); },
      onDragleave: () => drop.classList.remove('over'),
      onDrop: (ev) => { ev.preventDefault(); drop.classList.remove('over'); const f = ev.dataTransfer.files[0]; if (f) loadBackground(f); },
    }, g.imageUrl ? `Image: ${g.imageName}` : 'Drop or choose a PNG / JPG', input);
    const rows = [
      row('Backdrop', b.add(toggle({ id: 'toggle-bg', value: g.enabled, label: 'Show backdrop', onChange: bgSet('enabled') }), () => bg().enabled)),
    ];
    if (g.enabled) {
      rows.push(
        row('Source', b.add(segmented({ id: 'bg-source', options: [{ value: 'image', label: 'Image' }, { value: 'environment', label: 'Environment' }], value: g.source, onChange: bgSet('source') }), () => bg().source)),
        g.source === 'image' ? drop : h('p', { class: 'hint' }, 'Shows the current environment, blurred. It does not change lighting or reflections.'),
        blurRow(b),
        bgRow(b, 'Brightness', 'brightness', { min: 0, max: 4, step: 0.01, def: 1 }),
        bgRow(b, 'Rotation', 'rotation', { min: -360, max: 360, step: 1, decimals: 0, def: 0 }),
        g.source === 'image' ? bgRow(b, 'Coverage', 'span', { min: 30, max: 360, step: 1, decimals: 0, def: 360 }, 'Horizontal degrees the image covers on the backdrop sphere (360 = full panorama)') : null,
        h('p', { class: 'hint' }, 'The backdrop is part of the render and fills the frame: exports are opaque. It never lights or reflects. Images are embedded in the project (scaled to 3072 px).'));
    }
    return section('Background', rows, { id: 'env-background' });
  }

  function preview() {
    const holder = h('div', { class: 'envstrip', id: 'env-preview' });
    const e = env();
    const spec = { kind: e.kind, preset: e.preset, hdrUrl: e.hdrUrl, hdrFormat: e.hdrFormat, intensity: 1, rotation: 0 };
    ctx.renderService.envPreview(spec).then((c) => {
      const cv = h('canvas', { width: c.width, height: c.height });
      cv.getContext('2d').drawImage(c, 0, 0);
      holder.replaceChildren(cv);
    });
    return holder;
  }

  return makePanel({
    sig: () => [env().kind, env().preset, env().hdrUrl, ctx.hdrName, ctx.seq.shadows.catcher.enabled, ctx.seq.shadows.enabled, bg().enabled, bg().source, bg().imageName].join('|'),
    build(b) {
      const e = env();
      const fileInput = h('input', { type: 'file', id: 'hdr-input', accept: '.hdr,.exr', class: 'visually-hidden', onChange: (ev) => { const f = ev.target.files[0]; if (f) ctx.loadHDRFile(f); ev.target.value = ''; } });
      const drop = h('div', {
        class: 'drop small', id: 'hdr-drop', tabindex: '0', role: 'button',
        onClick: () => fileInput.click(),
        onKeydown: (ev) => { if (ev.key === 'Enter') fileInput.click(); },
        onDragover: (ev) => { ev.preventDefault(); drop.classList.add('over'); },
        onDragleave: () => drop.classList.remove('over'),
        onDrop: (ev) => { ev.preventDefault(); drop.classList.remove('over'); const f = ev.dataTransfer.files[0]; if (f) ctx.loadHDRFile(f); },
      }, hdrReady() ? `HDR: ${ctx.hdrName}` : 'Drop or choose an .hdr / .exr file', fileInput);

      const source = h('div', null,
        row('Source', b.add(segmented({
          id: 'env-source', options: [{ value: 'procedural', label: 'Procedural' }, { value: 'hdr', label: 'HDR' }], value: e.kind,
          onChange: (v) => { if (v === 'hdr' && !e.hdrUrl) fileInput.click(); else ctx.edit((s) => { s.environment.kind = v; }); },
        }), () => env().kind)),
        e.kind === 'procedural' ? row('Preset', b.add(selectField({ id: 'env-preset', options: ENV_PRESET_IDS.map((id) => ({ value: id, label: pretty(id) })), value: e.preset, onChange: (v) => ctx.edit((s) => { s.environment.preset = v; }) }), () => env().preset)) : null,
        e.kind === 'hdr' && !e.hdrUrl && ctx.hdrName ? h('p', { class: 'warn' }, `Project used "${ctx.hdrName}". Choose that file again to relink it.`) : null,
        drop,
        (() => {
          const i = slider({ min: 0, max: 4, step: 0.01, def: 1, onInput: (v) => ctx.setProp('env:intensity', v) });
          return row('Intensity', i, animated(ctx, b, 'env:intensity', i));
        })(),
        (() => {
          const r = slider({ min: -360, max: 360, step: 1, decimals: 0, def: 0, onInput: (v) => ctx.setProp('env:rotation', v) });
          return row('Rotation', r, animated(ctx, b, 'env:rotation', r));
        })(),
        (() => {
          const i = slider({ min: 0, max: 4, step: 0.01, def: 0, onInput: (v) => ctx.setProp('env:light', v) });
          return row('Light', i, animated(ctx, b, 'env:light', i), 'Soft light from the environment map on every material (metals included), separate from reflection strength.');
        })(),
        preview(),
        row('Viewport', b.add(toggle({ id: 'toggle-env-bg', value: ui.envBackground, label: 'Show as background (preview only)', onChange: (v) => ui.set('envBackground', v) }), () => ui.envBackground)));

      const sh = ctx.seq.shadows;
      const shadows = h('div', null,
        row('Shadows', b.add(toggle({ value: sh.enabled, onChange: (v) => ctx.edit((s) => { s.shadows.enabled = v; }) }), () => ctx.seq.shadows.enabled)),
        (() => {
          const i = slider({ min: 0, max: 16, step: 0.1, decimals: 1, def: 4, value: sh.radius, onInput: (v) => ctx.setProp('shadow:softness', v) });
          return row('Softness', i, animated(ctx, b, 'shadow:softness', i), 'Blur of the shadow edges');
        })(),
        row('Catcher', b.add(toggle({ id: 'toggle-catcher', value: sh.catcher.enabled, label: 'Ground shadow in alpha', onChange: (v) => ctx.edit((s) => { s.shadows.catcher.enabled = v; }) }), () => ctx.seq.shadows.catcher.enabled)),
        sh.catcher.enabled ? row('Ground Y', b.add(numberField({ min: -50, max: 50, step: 0.05, decimals: 2, def: -2.2, onInput: (v) => ctx.edit((s) => { s.shadows.catcher.y = v; }, 'catcher.y') }), () => ctx.seq.shadows.catcher.y)) : null,
        sh.catcher.enabled ? row('Opacity', b.add(slider({ min: 0, max: 1, step: 0.01, def: 0.45, value: sh.catcher.opacity, onInput: (v) => ctx.edit((s) => { s.shadows.catcher.opacity = v; }, 'catcher.opacity') }), () => ctx.seq.shadows.catcher.opacity)) : null,
        button('Use procedural environment', () => ctx.edit((s) => { s.environment.kind = 'procedural'; }), { disabled: e.kind === 'procedural' }));
      return [section('Environment', source, { id: 'env-main' }), backgroundSection(b), section('Shadows', shadows, { id: 'env-shadows' })];
    },
  });
}
