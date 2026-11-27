import { h, fill } from './dom.js';
import { button } from './controls.js';
import { ui } from './session.js';
import { PRESETS, getPreset } from '../presets/index.js';
import { createPartsTree } from './parts-tree.js';
import { createLoopPlayer } from './preset-loops.js';

/** Left column: logo upload, part list, preset gallery. */
export function createLeft(ctx) {
  const root = document.getElementById('left-body');
  const fileInput = h('input', { type: 'file', id: 'file-input', multiple: true, accept: '.png,.eps,.svg', class: 'visually-hidden', onChange: (e) => { if (e.target.files.length) ctx.loadFiles([...e.target.files]); e.target.value = ''; } });
  const status = h('div', { id: 'ingest-status', class: 'status' });
  const caps = h('div', { id: 'ingest-caps', class: 'hint' });
  const drop = h('div', {
    id: 'drop', class: 'drop', tabindex: '0', role: 'button',
    onClick: () => fileInput.click(),
    onKeydown: (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); fileInput.click(); } },
  }, h('strong', null, 'Drop logo files'), h('span', null, 'PNG and/or EPS (SVG also works). Add both to colour a vector from the PNG.'), fileInput);
  const restore = h('div', { id: 'restore' });
  const previewImg = h('img', { alt: 'Preview of the uploaded logo', id: 'logo-preview-img' });
  const preview = h('div', { class: 'logo-preview', id: 'logo-preview', hidden: true }, previewImg);
  ctx.engine.on('logo', () => {
    const svg = ctx.engine.svgText;
    preview.hidden = !svg;
    if (svg) previewImg.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
  });
  const bgNote = h('div', { class: 'bg-note', id: 'bg-note', hidden: true });
  const uploadSection = h('section', { class: 'lsec' }, h('h3', null, 'Logo'), drop, preview, bgNote, status, caps, restore);

  // ---- parts
  const tree = createPartsTree(ctx);

  // ---- presets
  const gallery = h('div', { class: 'gallery', id: 'gallery' });
  const filters = h('div', { class: 'chips', id: 'preset-filters' });
  const confirmBox = h('div', { id: 'preset-confirm', class: 'confirm', hidden: true });
  let tag = 'all';
  let pending = null;
  const MINE = '@mine';
  const keep = { materials: false, camera: false, lights: false, objects: true };
  const keepDefaults = () => Object.assign(keep, { materials: false, camera: false, lights: false, objects: true });

  /** A user preset's look is loaded on demand (the list only carries summaries). */
  const ready = (id) => (ctx.userPresets.get(id) ? ctx.userPresets.ensure(id) : Promise.resolve());

  const observer = new IntersectionObserver((entries) => {
    for (const e of entries) {
      if (!e.isIntersecting) continue;
      observer.unobserve(e.target);
      const cv = e.target.querySelector('canvas');
      ready(e.target.dataset.preset).then(() => ctx.renderService.thumbnail(e.target.dataset.preset)).then((src) => {
        e.target.dataset.live = '1';
        cv.width = src.width;
        cv.height = src.height;
        cv.getContext('2d').drawImage(src, 0, 0);
        e.target.classList.add('ready');
      }).catch(() => e.target.classList.add('failed'));
    }
  }, { root: document.getElementById('left'), rootMargin: '120px' });

  const SCRATCH = '@scratch';
  function choose(id) {
    if (ctx.store.edited && ui.hasLogo) { pending = id; keepDefaults(); renderConfirm(); }
    else if (id === SCRATCH) ctx.startScratch();
    else ctx.applyPreset(id);
  }

  function renderConfirm() {
    confirmBox.hidden = !pending;
    if (!pending) return;
    const scratch = pending === SCRATCH;
    const p = getPreset(pending);
    const brings = !scratch && p.includesObjects;
    fill(confirmBox,
      h('p', null, scratch ? 'You have custom edits. Starting from scratch replaces the whole sequence.' : `You have custom edits. Applying "${p.name}" replaces the whole sequence.`),
      brings ? h('p', { class: 'hint', id: 'preset-brings-objects' }, 'This preset includes its own objects: your current groups, shapes and transforms are replaced.') : null,
      scratch ? null : ['materials', 'camera', 'lights', 'objects'].filter((k) => !(brings && k === 'objects')).map((k) => h('label', { class: 'toggle' }, h('input', { type: 'checkbox', id: `keep-${k}`, checked: keep[k], onChange: (e) => { keep[k] = e.target.checked; } }), h('span', { class: 'box' }), h('span', null, `Keep my ${k}`, k === 'objects' ? h('em', { class: 'dim' }, ' (groups, shapes, transforms)') : null))),
      h('div', { class: 'btnrow' },
        button(scratch ? 'Start from scratch' : 'Apply preset', () => {
          const id = pending;
          pending = null;
          renderConfirm();
          if (id === SCRATCH) ctx.startScratch(); else ctx.applyPreset(id, { ...keep, ...(getPreset(id).includesObjects ? { objects: false } : {}) });
        }, { id: 'preset-confirm-apply', cls: 'primary' }),
        button('Cancel', () => { pending = null; renderConfirm(); }, { id: 'preset-confirm-cancel' })));
  }

  const loops = createLoopPlayer();
  ctx.loops = loops;

  const tagText = (p) => (p.tags || []).join(' / ');
  /** Card of a user preset: apply by clicking it, with rename / export / delete underneath. */
  function userCard(rec) {
    const cv = h('canvas', { width: 224, height: 126 });
    const thumb = h('div', { class: 'thumb' }, cv);
    const meta = (nameNode) => h('div', { class: 'meta' }, nameNode, h('span', null, rec.description || (rec.includeObjects ? 'Includes objects' : 'Look only')), h('em', null, (rec.tags || []).join(' / ')));
    const main = h('button', { type: 'button', class: 'card-main', title: rec.description || rec.name, onClick: () => choose(rec.id) }, thumb, meta(h('b', null, rec.name)));
    const rename = () => {
      if (!main.isConnected) return;
      const input = h('input', { type: 'text', class: 'text', id: 'user-preset-rename', value: rec.name, maxlength: 80, 'aria-label': 'Preset name' });
      const editing = h('div', { class: 'card-main editing' }, thumb, meta(h('b', null, input)));
      let finished = false;
      const done = (commit) => {
        if (finished) return;
        finished = true;
        if (commit && input.value.trim()) { ctx.userPresets.rename(rec.id, input.value); return; }
        main.prepend(thumb);
        editing.replaceWith(main);
      };
      input.addEventListener('keydown', (e) => { e.stopPropagation(); if (e.key === 'Enter') done(true); else if (e.key === 'Escape') done(false); });
      input.addEventListener('blur', () => done(false));
      main.replaceWith(editing);
      input.focus();
      input.select();
    };
    const card = h('div', { class: `card user${ctx.presetId === rec.id ? ' on' : ''}`, 'data-preset': rec.id, 'data-user': '1' });
    if (rec.thumb) {
      const img = new Image();
      img.onload = () => {
        if (card.dataset.live) return;
        cv.width = img.naturalWidth;
        cv.height = img.naturalHeight;
        cv.getContext('2d').drawImage(img, 0, 0);
        card.classList.add('ready');
      };
      img.src = rec.thumb;
    }
    let armed = null;
    const del = button('Delete', () => {
      if (!armed) { del.textContent = 'Confirm delete'; armed = setTimeout(() => { armed = null; del.textContent = 'Delete'; }, 3000); return; }
      ctx.userPresets.remove(rec.id);
    }, { cls: 'user-delete', title: 'Remove this preset from the local store' });
    card.append(main, h('div', { class: 'card-tools' },
      button('Rename', rename, { cls: 'user-rename' }),
      button('Export', () => ctx.userPresets.exportFile(rec.id), { cls: 'user-export', title: 'Save this preset to a file' }),
      del));
    return card;
  }

  const importInput = h('input', { type: 'file', accept: '.json,application/json', class: 'visually-hidden', id: 'user-preset-import', onChange: async (e) => {
    const file = e.target.files[0];
    e.target.value = '';
    if (!file) return;
    try { const rec = await ctx.userPresets.importText(await file.text()); ctx.toast(ctx.userPresets.isPending(rec.id) ? `Preset imported in this browser only (${ctx.userPresets.error() || 'preset store unreachable'}). It will be sent again automatically.` : 'Preset imported.', ctx.userPresets.isPending(rec.id) ? 9000 : undefined); } catch (err) { ctx.toast(err.message, 6000); }
  } });

  function renderGallery() {
    loops.reset();
    const tags = [...new Set(PRESETS.flatMap((p) => p.tags || []))].sort();
    fill(filters, ['all', ...tags, MINE].map((t) => h('button', { type: 'button', class: `chip${t === tag ? ' on' : ''}`, 'data-tag': t, onClick: () => { tag = t; renderGallery(); } }, t === MINE ? 'my presets' : t)));
    if (tag === MINE) {
      const mine = ctx.userPresets.list();
      const cards = mine.map((rec) => {
        const card = userCard(rec);
        if (ui.hasLogo) observer.observe(card);
        return card;
      });
      fill(gallery,
        h('div', { class: 'preset-actions' }, button('Import preset...', () => importInput.click(), { id: 'user-preset-import-btn', title: 'Load a .logovanitypreset.json file' }), importInput),
        mine.length ? null : h('p', { class: 'hint', id: 'user-presets-empty' }, 'No saved presets yet. Use "Save as new preset" in the Export tab.'),
        cards);
      return;
    }
    const cards = [
      h('button', { class: 'card scratch', type: 'button', id: 'start-scratch', onClick: () => choose(SCRATCH), title: 'Clay material, static camera, no lights: build everything yourself' },
        h('div', { class: 'meta' }, h('b', null, '+ Start from scratch'), h('span', null, 'Empty rig, clay material, static camera'))),
      ...PRESETS.filter((p) => tag === 'all' || (p.tags || []).includes(tag)).map((p) => {
        const card = h('button', { class: `card${ctx.presetId === p.id ? ' on' : ''}`, type: 'button', 'data-preset': p.id, title: p.description, onClick: () => choose(p.id) },
          h('div', { class: 'thumb' }, h('canvas', { width: 224, height: 126 })),
          h('div', { class: 'meta' }, h('b', null, p.name), h('span', null, p.description), h('em', null, tagText(p))));
        if (ui.hasLogo) observer.observe(card);
        loops.attach(card, p.id);
        return card;
      }),
    ];
    fill(gallery, cards);
  }
  ctx.userPresets.on('change', () => renderGallery());
  ctx.onPresetChange = () => { for (const c of gallery.querySelectorAll('.card[data-preset]')) c.classList.toggle('on', c.dataset.preset === ctx.presetId); };

  fill(root, uploadSection, h('section', { class: 'lsec' }, tree.head, tree.tools, tree.menu, tree.list), h('section', { class: 'lsec' }, h('h3', null, 'Presets'), filters, confirmBox, gallery));
  renderGallery();

  return {
    /** Re-render the gallery so every card re-requests its thumbnail (call whenever the logo or frame aspect changes). */
    refreshGallery: renderGallery,
    showIngest(json, names, { keepBackground = false } = {}) {
      bgNote.hidden = !(json.removedBackground || keepBackground);
      fill(bgNote,
        h('span', null, keepBackground ? 'The solid background is kept.' : 'Removed a solid background.'),
        h('label', { class: 'toggle' },
          h('input', { type: 'checkbox', id: 'keep-background', checked: keepBackground, onChange: async (e) => {
            const box = e.target, want = box.checked;
            box.disabled = true;
            const ok = await ctx.loadFiles(ctx.lastFiles, { keepBackground: want, swap: true });
            if (!ok) { box.checked = !want; box.disabled = false; }
          } }),
          h('span', { class: 'box' }), h('span', null, 'Keep background')));
      fill(status,
        h('div', null, `Source: ${json.source.toUpperCase()}`, names.length > 1 ? ` (from ${names.join(' + ')})` : ''),
        h('div', null, `${json.parts} part${json.parts === 1 ? '' : 's'}`),
        (json.warnings || []).map((w) => h('div', { class: 'warn' }, w)));
      status.classList.remove('error');
    },
    hideBackgroundNote() { bgNote.hidden = true; },
    showError(msg, hint, { keepNote = false } = {}) {
      if (!keepNote) bgNote.hidden = true;
      fill(status, h('div', { class: 'err' }, msg), hint ? h('div', { class: 'hint' }, hint) : null);
    },
    showCapabilities(c) {
      fill(caps, c.eps ? `EPS conversion: ${c.epsTool}` : h('span', { class: 'warn' }, 'EPS tools missing: install Ghostscript (brew install ghostscript) or Inkscape to import EPS. PNG and SVG still work.'));
    },
    showRestore(onRestore) {
      fill(restore, onRestore ? button('Restore last session', onRestore, { id: 'restore-session' }) : '');
    },
  };
}
