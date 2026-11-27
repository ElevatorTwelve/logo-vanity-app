import { row, section, selectField, slider, toggle } from '../controls.js';
import { makePanel, animated } from '../panel.js';

export function createPostPanel(ctx) {
  const post = () => ctx.seq.post;
  return makePanel({
    sig: () => String(post().bloom.enabled),
    build(b) {
      const p = post();
      const keyedRow = (label, id, o) => {
        const ctl = slider({ ...o, onInput: (v) => ctx.setProp(id, v) });
        return row(label, ctl, animated(ctx, b, id, ctl));
      };
      const exposure = slider({ min: 0, max: 4, step: 0.01, def: 1, onInput: (v) => ctx.setProp('post:exposure', v) });
      const strength = slider({ min: 0, max: 2, step: 0.01, def: 0.25, onInput: (v) => ctx.setProp('post:bloom', v) });
      const tone = [
        row('Tone mapping', b.add(selectField({ id: 'post-tone', options: [{ value: 'aces', label: 'ACES' }, { value: 'agx', label: 'AgX' }, { value: 'neutral', label: 'Neutral' }, { value: 'none', label: 'None' }], value: p.toneMapping, onChange: (v) => ctx.edit((s) => { s.post.toneMapping = v; }) }), () => post().toneMapping)),
        row('Exposure', exposure, animated(ctx, b, 'post:exposure', exposure)),
      ];
      const bloom = [
        row('Enabled', b.add(toggle({ id: 'toggle-bloom', value: p.bloom.enabled, onChange: (v) => ctx.edit((s) => { s.post.bloom.enabled = v; }) }), () => post().bloom.enabled)),
        row('Strength', strength, animated(ctx, b, 'post:bloom', strength)),
        ...[['radius', 'Radius', 0, 1, 0.01], ['threshold', 'Threshold', 0, 4, 0.01], ['knee', 'Knee', 0, 1, 0.01]].map(([k, label, min, max, step]) =>
          keyedRow(label, `post:bloom${k[0].toUpperCase()}${k.slice(1)}`, { min, max, step, def: { radius: 0.5, threshold: 1, knee: 0.5 }[k] })),
      ];
      const lens = [
        keyedRow('Chromatic aberration', 'post:ca', { min: 0, max: 1, step: 0.005, decimals: 3, def: 0 }),
        keyedRow('Grain', 'post:grain', { min: 0, max: 1, step: 0.005, decimals: 3, def: 0 }),
      ];
      return [section('Tone', tone, { id: 'post-tone-sec' }), section('Bloom', bloom, { id: 'post-bloom' }), section('Lens', lens, { id: 'post-lens' })];
    },
  });
}
