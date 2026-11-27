import { h } from '../dom.js';
import { keyButton, numberField, row, section, selectField, slider, toggle, vec3Field } from '../controls.js';
import { makePanel, animated } from '../panel.js';
import { ui } from '../session.js';
import { ownEntry } from '../../scene-graph.js';
import { describe, keyState, toggleKey, valueAt, writeValue, INTRO_PROGRESS_ROW, EXIT_PROGRESS_ROW } from '../tracks-model.js';
import { listAnimations, defaultExitStart, exitParams } from '../../animations.js';
import { EASINGS } from '../../easing.js';
import { button } from '../controls.js';
import { createCurveEditor } from '../curve-editor.js';

const ORDERS = [{ value: 'ltr', label: 'Left to right' }, { value: 'rtl', label: 'Right to left' }, { value: 'center-out', label: 'Centre out' }, { value: 'random', label: 'Random' }];
const stepFor = (v) => (Math.abs(v) >= 10 ? 0.5 : Math.abs(v) >= 1 ? 0.05 : 0.01);

export function createAnimationPanel(ctx) {
  const anim = () => ctx.seq.animation;

  const exit = () => anim().exit;
  const partCount = () => ctx.engine.getParts().length;
  const exitStart = () => exit().start ?? defaultExitStart(exit(), ctx.seq.meta.duration, partCount());
  /** 0..1 position of the playhead inside the first part's intro / exit */
  const introProgress = () => (ui.time - anim().start) / anim().duration;
  const exitProgress = () => (ui.time - exitStart()) / exit().duration;

  /**
   * One control per default parameter, typed from the default value.
   * `target` addresses the param bag: the intro (`animation.params`) or the exit (`animation.exit.params`).
   */
  function paramRow(b, key, def, style, target = { bag: (a) => a.params, base: () => anim().params, tag: 'anim', progress: introProgress }) {
    const get = () => target.base()[key] ?? def;
    const set = (v, gesture) => ctx.edit((s) => { target.bag(s.animation)[key] = v; }, gesture || `${target.tag}.${key}`);
    let ctl;
    if (typeof def === 'number' && style?.keyable?.includes(key)) {
      const id = `${target.tag}:p:${key}`;
      ctl = numberField({ step: stepFor(def), decimals: 2, def, onInput: (v) => ctx.setProp(id, v) });
      return row(label(key), ctl, animated(ctx, b, id, ctl), 'Key this value over the shot');
    }
    if (typeof def === 'number') ctl = numberField({ step: stepFor(def), decimals: 2, def, onInput: set });
    else if (typeof def === 'boolean') ctl = toggle({ onChange: set });
    else if (key === 'ease' && typeof def === 'string' && EASINGS[def]) {
      ctl = createCurveEditor({ id: `${target.tag}-ease`, progress: target.progress, onInput: set });
      return h('div', { class: 'curve-row' }, h('label', { class: 'lbl dim' }, target.tag === 'exit' ? 'Exit ease' : 'Ease'), b.add(ctl, get).el);
    } else if (style?.options?.[key]) ctl = selectField({ id: `${target.tag}-${key}`, options: style.options[key], onChange: set });
    else if (typeof def === 'string' && EASINGS[def]) ctl = selectField({ options: Object.keys(EASINGS), onChange: set });
    else if (Array.isArray(def) && def.length >= 2 && def.length <= 3 && def.every((x) => typeof x === 'number')) ctl = vec3Field({ labels: ['X', 'Y', 'Z'].slice(0, def.length), step: stepFor(def[0]), def, onInput: set });
    else return null;
    return row(label(key), b.add(ctl, get));
  }

  const label = (key) => key.replace(/([A-Z])/g, ' $1').replace(/^./, (c) => c.toUpperCase());

  /** Progress slider with a key diamond, plus a button that hands the animation back to the clock. */
  function progressRow(b, id, text, hint) {
    const ctl = slider({ min: 0, max: 1, step: 0.01, decimals: 2, def: 0, onInput: (v) => ctx.setProp(id, v) });
    const clock = button('Use the clock again', () => ctx.edit((s) => describe(id).clear(s)), { id: `${id.replace(':', '-')}-clock`, title: 'Remove the progress keys. The shot clock drives the animation again.' });
    b.add({ set() { clock.hidden = !describe(id).track(ctx.seq)?.length; } }, () => 0);
    return [row(text, ctl, animated(ctx, b, id, ctl), hint), h('div', { class: 'row-note' }, clock)];
  }

  return makePanel({
    sig: () => [anim().style, exit().enabled, exit().style, exit().start === null, ctx.scene.partTargets().join(), JSON.stringify(Object.keys(anim().partOverrides)), ui.hasLogo].join('|'),
    build(b) {
      const styles = listAnimations();
      const a = anim();
      const style = styles.find((x) => x.id === a.style) || styles[0];
      const picker = h('div', { id: 'anim-style-sec' },
        row('Style', b.add(selectField({
          id: 'anim-style', options: styles.map((x) => ({ value: x.id, label: x.name || x.id })), value: a.style,
          onChange: (v) => ctx.edit((s) => { s.animation.style = v; s.animation.params = {}; s.animation.paramTracks = {}; }),
        }), () => anim().style)),
        Object.entries(style.defaults || {}).map(([k, v]) => paramRow(b, k, v, style)));
      const timing = h('div', { id: 'anim-timing' },
        row('Start', b.add(numberField({ min: -5, max: 60, step: 0.05, decimals: 2, def: 0, unit: 's', onInput: (v) => ctx.edit((s) => { s.animation.start = v; }, 'anim.start') }), () => anim().start)),
        row('Duration', b.add(numberField({ min: 0.05, max: 60, step: 0.05, decimals: 2, def: 1.5, unit: 's', onInput: (v) => ctx.edit((s) => { s.animation.duration = v; }, 'anim.duration') }), () => anim().duration)),
        row('Stagger', b.add(numberField({ min: 0, max: 10, step: 0.01, decimals: 2, def: 0, unit: 's', onInput: (v) => ctx.edit((s) => { s.animation.stagger = v; }, 'anim.stagger') }), () => anim().stagger)),
        row('Order', b.add(selectField({ id: 'anim-order', options: ORDERS, value: a.order, onChange: (v) => ctx.edit((s) => { s.animation.order = v; }) }), () => anim().order)),
        progressRow(b, INTRO_PROGRESS_ROW, 'Progress', 'Hand-time the intro: 0 = nothing has started, 1 = every part has arrived'),
        h('p', { class: 'hint' }, 'Progress is off until you add a key. With keys it replaces the clock, so you can hold, reverse or ease the intro with the curve editor. Start, duration and stagger still set how the parts are spread.'));

      const xs = styles.find((x) => x.id === exit().style) || styles[0];
      const exitTarget = { bag: (a) => a.exit.params, base: () => exitParams(xs ? { defaults: xs.defaults } : { defaults: {} }, exit().style === anim().style ? anim().params : {}, exit().params), tag: 'exit', progress: exitProgress };
      const exitEdit = (key) => (v) => ctx.edit((s) => { s.animation.exit[key] = v; }, `exit.${key}`);
      const exitBody = h('div', { id: 'anim-exit' },
        row('Enabled', b.add(toggle({ id: 'exit-enabled', label: 'Animate off screen', onChange: (v) => ctx.edit((s) => { s.animation.exit.enabled = v; }) }), () => exit().enabled)),
        exit().enabled ? [
          row('Style', b.add(selectField({
            id: 'exit-style', options: styles.map((x) => ({ value: x.id, label: x.name || x.id })), value: exit().style,
            onChange: (v) => ctx.edit((s) => { s.animation.exit.style = v; s.animation.exit.params = {}; s.animation.exit.paramTracks = {}; }),
          }), () => exit().style)),
          row('Start', b.add(numberField({ min: 0, max: 600, step: 0.05, decimals: 2, def: 0, unit: 's', onInput: exitEdit('start') }), exitStart),
            button('End', () => ctx.edit((s) => { s.animation.exit.start = null; }), { id: 'exit-align', title: 'Finish exactly at the end of the shot' })),
          row('Duration', b.add(numberField({ min: 0.05, max: 60, step: 0.05, decimals: 2, def: 1.4, unit: 's', onInput: exitEdit('duration') }), () => exit().duration)),
          row('Stagger', b.add(numberField({ min: 0, max: 10, step: 0.01, decimals: 2, def: 0, unit: 's', onInput: exitEdit('stagger') }), () => exit().stagger)),
          row('Order', b.add(selectField({ id: 'exit-order', options: ORDERS, value: exit().order, onChange: (v) => ctx.edit((s) => { s.animation.exit.order = v; }) }), () => exit().order)),
          progressRow(b, EXIT_PROGRESS_ROW, 'Progress', 'Hand-time the exit: 0 = in place, 1 = every part has left'),
          Object.entries(xs.defaults || {}).map(([k, v]) => paramRow(b, k, v, xs, exitTarget)),
          h('p', { class: 'hint' }, 'The exit plays the style reversed; the same style as the intro inherits its parameters. The exit still plays by the clock.'),
        ] : null);

      const ids = ctx.scene.partTargets();
      const ov = (id) => (Object.hasOwn(anim().partOverrides, id) ? anim().partOverrides[id] : {});
      const OV_KEYS = ['style', 'delay', 'duration', 'progressTrack'];
      const overridden = (key) => ids.some((id) => (key === 'progressTrack' ? ov(id).progressTrack?.length : ov(id)[key] !== undefined));
      const setOv = (key, v) => ctx.edit((s) => {
        for (const id of ids) {
          const o = ownEntry(s.animation.partOverrides, id);
          if (v === undefined || v === '') delete o[key]; else o[key] = v;
          if (!Object.keys(o).length) delete s.animation.partOverrides[id];
        }
      }, `anim.ov.${key}`);
      const resetOv = (keys) => ctx.edit((s) => {
        for (const id of ids) {
          const o = Object.hasOwn(s.animation.partOverrides, id) ? s.animation.partOverrides[id] : null;
          if (!o) continue;
          for (const k of keys) delete o[k];
          if (!Object.keys(o).length) delete s.animation.partOverrides[id];
        }
      });
      /** Row whose trailing blue dot shows (and clears) an override of `key` on the selection. */
      const ovRow = (text, key, control, trailing, title) => {
        const dot = h('button', { type: 'button', class: 'ovr-dot', 'data-path': key, title: 'Overridden here. Click to inherit again', 'aria-label': `Reset ${text} to inherited`, onClick: () => resetOv([key]) }, '\u25CF');
        const r = row(text, control, h('span', { class: 'trail-pair' }, dot, trailing?.el || null), title);
        b.add({ set() { const on = overridden(key); dot.hidden = !on; r.classList.toggle('ovr', on); } }, () => 0);
        return r;
      };
      const progressId = (id) => `pprog:${id}`;
      const selProgress = slider({
        min: 0, max: 1, step: 0.01, decimals: 2, def: 0,
        onInput: (v) => ctx.edit((s) => { for (const id of ids) writeValue(s, progressId(id), ctx.snap(ui.time), v, ctx.eps()); }, 'anim.pprog'),
      });
      const selKey = keyButton({
        state: () => keyState(ctx.seq, progressId(ids[0]), ctx.snap(ui.time), ctx.eps()),
        toggle: () => ctx.edit((s) => {
          const t = ctx.snap(ui.time), eps = ctx.eps();
          const add = keyState(ctx.seq, progressId(ids[0]), t, eps) !== 'at';
          for (const id of ids) if ((keyState(s, progressId(id), t, eps) === 'at') !== add) toggleKey(s, progressId(id), t, eps);
        }),
        title: 'Key the progress of the selected parts at the playhead',
      });
      const overrides = ids.length ? h('div', { id: 'anim-ov' },
        h('p', { class: 'hint' }, `${ids.length} selected part${ids.length > 1 ? 's' : ''}. A blue dot marks a value that differs from the shared animation.`),
        ovRow('Style', 'style', b.add(selectField({ options: [{ value: '', label: 'Inherit' }, ...styles.map((x) => ({ value: x.id, label: x.name || x.id }))], value: ov(ids[0]).style || '', onChange: (v) => setOv('style', v || undefined) }), () => ov(ids[0]).style || '')),
        ovRow('Delay offset', 'delay', b.add(numberField({ min: -10, max: 30, step: 0.05, decimals: 2, def: 0, unit: 's', onInput: (v) => setOv('delay', v || undefined) }), () => ov(ids[0]).delay ?? 0)),
        ovRow('Duration', 'duration', b.add(numberField({ min: 0.05, max: 60, step: 0.05, decimals: 2, unit: 's', onInput: (v) => setOv('duration', v) }), () => ov(ids[0]).duration ?? anim().duration)),
        ovRow('Progress', 'progressTrack', b.add(selProgress, () => valueAt(ctx.seq, progressId(ids[0]), ui.time)), b.add(selKey, () => 0), 'Key these parts in or out by hand while the rest follow the style. Off until you add a key.'),
        h('div', { class: 'row-note' }, button('Reset to inherited', () => resetOv(OV_KEYS), { id: 'anim-ov-reset', title: 'Remove the style, delay, duration and progress keys of the selected parts' })))
        : h('p', { class: 'hint', id: 'anim-ov' }, 'Select logo parts (or a group of parts) to change their style, delay or duration, or to key their progress by hand.');
      return [section('Style', picker, { id: 'anim-style-sec' }), section('Timing', timing, { id: 'anim-timing' }), section('Exit (off screen)', exitBody, { id: 'anim-exit', open: false }), section('Selection', overrides, { id: 'anim-ov' })];
    },
  });
}
