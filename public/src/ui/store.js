import { Emitter } from './dom.js';

const MAX_HISTORY = 200;
const COALESCE_MS = 700;

/**
 * Deep copy of a JSON document. Strings are immutable, so a copy keeps pointing at the same text: large embedded
 * images (data URLs) are shared between the live document and every undo step instead of being duplicated per edit.
 * A frozen object or array (the imported camera's per-frame data) is immutable, so it is shared by reference the same way.
 */
export function cloneDoc(v) {
  if (v && typeof v === 'object' && Object.isFrozen(v)) return v;
  if (Array.isArray(v)) return v.map(cloneDoc);
  if (v && typeof v === 'object') {
    const out = {};
    for (const k of Object.keys(v)) if (k !== '__proto__') out[k] = cloneDoc(v[k]);
    return out;
  }
  return v;
}

/** Structural equality of two JSON documents (identical strings compare without reading them). */
export function docEqual(a, b) {
  if (Object.is(a, b)) return true;
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object') return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  const defined = (o) => Object.keys(o).filter((k) => o[k] !== undefined);
  const ka = defined(a);
  if (ka.length !== defined(b).length) return false;
  for (const k of ka) if (!Object.hasOwn(b, k) || !docEqual(a[k], b[k])) return false;
  return true;
}

/**
 * Holds the Sequence (a plain JSON document), its undo history and change events.
 * Every edit goes through `update(mutator)`; the mutator receives a private copy.
 */
export class Store extends Emitter {
  /** @param {import('../schema.js').Sequence} seq */
  constructor(seq) {
    super();
    this.state = seq;
    this.past = [];
    this.future = [];
    this.lastKey = null;
    this.lastAt = 0;
    /** true once the user changed anything since the last preset / project load (restored with undo / redo) */
    this.edited = false;
    /** while true every change is refused (an export is reading the document) */
    this.locked = false;
    /** optional predicate: undo and redo wait while it returns true (a drag is in progress) */
    this.busy = null;
  }

  #entry() { return { state: this.state, edited: this.edited }; }

  /**
   * Apply an edit.
   * @param {(draft:import('../schema.js').Sequence)=>void} mutator
   * @param {{coalesceKey?:string}} [opts] successive edits with the same key within 700 ms share one undo step (keys starting with 'drag:' merge for the whole gesture)
   */
  update(mutator, opts = {}) {
    if (this.locked) return;
    const next = cloneDoc(this.state);
    mutator(next);
    if (docEqual(next, this.state)) return;
    const now = performance.now();
    const merge = opts.coalesceKey && opts.coalesceKey === this.lastKey && (now - this.lastAt < COALESCE_MS || opts.coalesceKey.startsWith('drag:'));
    if (!merge) {
      this.past.push(this.#entry());
      if (this.past.length > MAX_HISTORY) this.past.shift();
    }
    this.lastKey = opts.coalesceKey || null;
    this.lastAt = now;
    this.future = [];
    this.state = next;
    this.edited = true;
    this.emit('change', { source: 'edit' });
  }

  /** Replace the whole document (preset, project load). Clears nothing from history unless `reset`. */
  replace(seq, { edited = false, reset = false } = {}) {
    if (this.locked) return;
    if (reset) this.past = [];
    else this.past.push(this.#entry());
    this.future = [];
    this.lastKey = null;
    this.state = seq;
    this.edited = edited;
    this.emit('change', { source: 'replace' });
  }

  get canUndo() { return this.past.length > 0; }
  get canRedo() { return this.future.length > 0; }

  undo() {
    if (this.locked || this.busy?.() || !this.past.length) return;
    this.future.push(this.#entry());
    ({ state: this.state, edited: this.edited } = this.past.pop());
    this.lastKey = null;
    this.emit('change', { source: 'undo' });
  }

  redo() {
    if (this.locked || this.busy?.() || !this.future.length) return;
    this.past.push(this.#entry());
    ({ state: this.state, edited: this.edited } = this.future.pop());
    this.lastKey = null;
    this.emit('change', { source: 'redo' });
  }
}
