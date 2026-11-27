/**
 * Tiny element builder. Props: class, style (object), on<Event> handlers, data-* / aria-* / other attributes,
 * `text`, `value`, `checked`, `disabled` set as properties.
 * @param {string} tag
 * @param {Object|null} [props]
 * @param {...(Node|string|null|false|Array)} kids
 * @returns {HTMLElement}
 */
export function h(tag, props, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (v === undefined || v === null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k === 'style') Object.assign(el.style, v);
    else if (k.startsWith('on')) el.addEventListener(k.slice(2).toLowerCase(), v);
    else if (['value', 'checked', 'disabled', 'selected', 'text'].includes(k)) el[k === 'text' ? 'textContent' : k] = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  append(el, kids);
  return el;
}

function append(el, kids) {
  for (const k of kids.flat(Infinity)) {
    if (k === null || k === undefined || k === false) continue;
    el.append(k instanceof Node ? k : document.createTextNode(String(k)));
  }
}

/** Replace all children of `el`. */
export function fill(el, ...kids) {
  el.replaceChildren();
  append(el, kids);
  return el;
}

export const clamp = (x, a, b) => Math.min(b, Math.max(a, x));

/** Trigger a browser download of a Blob. */
export function download(blob, name) {
  const a = h('a', { href: URL.createObjectURL(blob), download: name });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 4000);
}

/** Minimal event emitter. */
export class Emitter {
  #l = new Map();
  #reported = new Set();
  on(name, fn) {
    if (!this.#l.has(name)) this.#l.set(name, new Set());
    this.#l.get(name).add(fn);
    return () => this.#l.get(name).delete(fn);
  }
  /** Calls every listener; one that throws is logged (once per message) and cannot starve the others. */
  emit(name, payload) {
    for (const fn of [...(this.#l.get(name) || [])]) {
      try { fn(payload); } catch (err) {
        const key = `${name}:${err?.message}`;
        if (this.#reported.has(key)) continue;
        this.#reported.add(key);
        console.error(`Listener for "${name}" failed:`, err);
      }
    }
  }
}
