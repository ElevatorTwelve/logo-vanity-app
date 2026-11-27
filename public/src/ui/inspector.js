import { h } from './dom.js';
import { ui } from './session.js';
import { createGeometryPanel } from './panels/geometry.js';
import { createObjectPanel } from './panels/object.js';
import { createCameraPanel } from './panels/camera.js';
import { createLightsPanel } from './panels/lights.js';
import { createEnvironmentPanel } from './panels/environment.js';
import { createMaterialsPanel } from './panels/materials.js';
import { createAnimationPanel } from './panels/animation.js';
import { createPostPanel } from './panels/post.js';
import { createExportPanel } from './panels/export.js';

const SVG_NS = 'http://www.w3.org/2000/svg';
/** Code-drawn 20px tab icons (24-unit grid, stroke only). */
const TAB_ICONS = {
  geometry: '<path d="M12 3 20 7.5v9L12 21 4 16.5v-9z"/><path d="M4 7.5 12 12l8-4.5M12 12v9"/>',
  object: '<path d="M12 3v18M3 12h18M12 3l-2.5 2.8M12 3l2.5 2.8M12 21l-2.5-2.8M12 21l2.5-2.8M3 12l2.8-2.5M3 12l2.8 2.5M21 12l-2.8-2.5M21 12l-2.8 2.5"/>',
  camera: '<rect x="3" y="7" width="13" height="11" rx="2"/><path d="m16 11.5 5-3v7l-5-3"/>',
  lights: '<path d="M9 18h6M10 21h4"/><path d="M12 3a6 6 0 0 0-3.6 10.8c.6.5 1 1.2 1 2v.2h5.2v-.2c0-.8.4-1.5 1-2A6 6 0 0 0 12 3z"/>',
  environment: '<circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3c3 3 3 15 0 18M12 3c-3 3-3 15 0 18"/>',
  materials: '<circle cx="12" cy="12" r="8.5"/><path d="M7.5 9a5.5 5.5 0 0 1 4-3.2"/><path d="M5 15.5c3 1.6 11 1.6 14-1"/>',
  animation: '<circle cx="12" cy="12" r="9"/><path d="m10 8.5 5.5 3.5-5.5 3.5z"/>',
  post: '<path d="M4 7h9M17 7h3M4 12h3M11 12h9M4 17h11M19 17h1"/><circle cx="15" cy="7" r="2"/><circle cx="9" cy="12" r="2"/><circle cx="17" cy="17" r="2"/>',
  export: '<path d="M12 3v11M8 7l4-4 4 4"/><path d="M4 14v5a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-5"/>',
};

function tabIcon(id) {
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('class', 'tab-ico');
  svg.setAttribute('aria-hidden', 'true');
  svg.innerHTML = TAB_ICONS[id] || '';
  return svg;
}

/** Right column: a vertical tab rail (icon + short label, all tabs visible) plus the panels; only the visible panel is kept up to date. */
export function createInspector(ctx) {
  const tabs = document.getElementById('tabs');
  const body = document.getElementById('inspector');
  const defs = [
    ['geometry', 'Geometry', 'Geometry', createGeometryPanel], ['object', 'Object', 'Object: move, rotate, scale and keys', createObjectPanel], ['camera', 'Camera', 'Camera, target and views', createCameraPanel], ['lights', 'Lights', 'Lights, haze and gobos', createLightsPanel],
    ['environment', 'Env', 'Environment and background', createEnvironmentPanel], ['materials', 'Materials', 'Materials', createMaterialsPanel],
    ['animation', 'Animation', 'Animation style and timing', createAnimationPanel], ['post', 'Post', 'Post-processing: bloom, grain, tone mapping', createPostPanel], ['export', 'Export', 'Export the sequence', createExportPanel],
  ];
  const panels = new Map(defs.map(([id, , , make]) => [id, make(ctx)]));
  const buttons = new Map();
  for (const [id, label, title] of defs) {
    const b = h('button', { type: 'button', role: 'tab', id: `tab-${id}`, 'data-tab': id, title, 'aria-label': title, 'aria-controls': 'inspector', onClick: () => show(id) }, tabIcon(id), h('span', null, label));
    buttons.set(id, b);
    tabs.append(b);
    const el = panels.get(id).el;
    el.hidden = true;
    body.append(el);
  }

  tabs.addEventListener('keydown', (e) => {
    const order = defs.map(([id]) => id);
    const i = order.indexOf(ui.tab);
    const to = { ArrowDown: order[(i + 1) % order.length], ArrowUp: order[(i + order.length - 1) % order.length], Home: order[0], End: order.at(-1) }[e.key];
    if (!to) return;
    e.preventDefault();
    show(to);
    buttons.get(to).focus();
  });

  function show(id) {
    ui.set('tab', id);
    for (const [k, b] of buttons) {
      b.classList.toggle('on', k === id);
      b.setAttribute('aria-selected', String(k === id));
      b.tabIndex = k === id ? 0 : -1;
      panels.get(k).el.hidden = k !== id;
    }
    panels.get(id).update();
  }

  let queued = false;
  const refresh = (force) => {
    if (force) { panels.get(ui.tab).update(true); return; }
    if (queued) return;
    queued = true;
    requestAnimationFrame(() => { queued = false; panels.get(ui.tab).update(); });
  };
  ctx.store.on('change', () => refresh());
  ui.on('any', () => refresh());
  show(ui.tab);
  return { show, refresh };
}
