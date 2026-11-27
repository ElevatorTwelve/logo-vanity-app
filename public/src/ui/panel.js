import { h, fill } from './dom.js';
import { Binder, keyButton } from './controls.js';
import { ui } from './session.js';
import { keyState, toggleKey, valueAt } from './tracks-model.js';

/**
 * A panel that rebuilds its DOM only when its structural signature changes, and otherwise just refreshes
 * the values of its controls (so typing, scrubbing and focus are never disturbed).
 * @param {{sig:()=>string, build:(binder:Binder)=>Node|Node[]}} o
 */
export function makePanel({ sig, build }) {
  const el = h('div', { class: 'panel' });
  let last = null;
  let binder = new Binder();
  return {
    el,
    update(force = false) {
      const s = sig();
      if (force || s !== last) {
        last = s;
        binder = new Binder();
        fill(el, build(binder));
      }
      binder.refresh();
    },
  };
}

/**
 * Wire a control to a keyable property: shows the value at the playhead, writes via auto-key rules,
 * and returns the keyframe button.
 */
export function animated(ctx, binder, id, ctl) {
  binder.add(ctl, () => valueAt(ctx.seq, id, ui.time));
  const kb = keyButton({
    state: () => keyState(ctx.seq, id, ctx.snap(ui.time), ctx.eps()),
    toggle: () => ctx.edit((s) => toggleKey(s, id, ctx.snap(ui.time), ctx.eps())),
  });
  binder.add(kb, () => 0);
  return kb;
}
