import { ui } from './session.js';

const isField = (el) => el?.closest?.('input:not([type=checkbox]):not([type=range]),select,textarea');
const isControl = (el) => el?.closest?.('button,select,input[type=checkbox],input[type=range],[role=button]');
const VIEW_KEYS = { 1: 'perspective', 2: 'camera', 3: 'top', 4: 'bottom', 5: 'left', 6: 'right', 7: 'front', 8: 'back' };
const TRANSPORT = new Set([' ', 'ArrowLeft', 'ArrowRight', 'Home', 'End']);

/** Global keyboard shortcuts. */
export function installHotkeys(ctx) {
  window.addEventListener('keydown', (e) => {
    if (ui.exporting || e.defaultPrevented) return;
    const mod = e.metaKey || e.ctrlKey;
    const field = isField(e.target);
    const num = e.target.classList?.contains('num');
    if (mod && e.key.toLowerCase() === 'z') {
      if (field && !num) return;
      e.preventDefault();
      if (e.shiftKey) ctx.store.redo(); else ctx.store.undo();
      return;
    }
    if (mod && !e.altKey && !e.shiftKey && (e.key === '0' || e.code === 'Digit0')) {
      if (field || ui.viewKind === 'camera') return;
      e.preventDefault();
      ctx.viewport.resetView();
      return;
    }
    if (mod && e.key.toLowerCase() === 'y') { e.preventDefault(); ctx.store.redo(); return; }
    if (mod && e.key.toLowerCase() === 's') { e.preventDefault(); ctx.project.save(); return; }
    if (mod && e.key.toLowerCase() === 'g' && !field) { e.preventDefault(); if (e.shiftKey) ctx.scene.ungroup(); else ctx.scene.group(); return; }
    if (e.code?.startsWith('Numpad') && !field && !e.altKey && !mod) {
      const view = { Numpad0: 'camera', Numpad5: 'perspective', Numpad1: e.shiftKey ? 'back' : 'front', Numpad3: e.shiftKey ? 'left' : 'right', Numpad7: e.shiftKey ? 'bottom' : 'top' }[e.code];
      if (view) { e.preventDefault(); ctx.setView(view); return; }
    }
    if (e.altKey && !mod && !field && e.code === 'KeyH') { e.preventDefault(); ctx.scene.showAll(); return; }
    if (field || mod || e.altKey || e.target.closest?.('.bevel-ed')) return;
    if (TRANSPORT.has(e.key) && isControl(e.target)) return;
    const fps = ctx.seq.meta.fps;
    switch (e.key) {
      case ' ': e.preventDefault(); ui.set('playing', !ui.playing); break;
      case 'ArrowLeft': e.preventDefault(); ctx.setTime(ctx.snap(ui.time) - (e.shiftKey ? 10 : 1) / fps); break;
      case 'ArrowRight': e.preventDefault(); ctx.setTime(ctx.snap(ui.time) + (e.shiftKey ? 10 : 1) / fps); break;
      case 'Home': e.preventDefault(); ctx.setTime(0); break;
      case 'End': e.preventDefault(); ctx.setTime(ctx.seq.meta.duration); break;
      case 'Delete': case 'Backspace':
        if (ctx.viewport.busy()) { e.preventDefault(); break; }
        if (ui.key) { e.preventDefault(); ctx.deleteSelectedKey(); } else if (ui.parts.size) { e.preventDefault(); ctx.scene.remove(); }
        break;
      case 'Escape': ui.parts = new Set(); ui.touch('parts'); ui.set('gizmo', null); ui.set('key', null); break;
      case 'c': case 'C': ctx.setView(ui.viewKind === 'camera' ? 'perspective' : 'camera'); break;
      case '1': case '2': case '3': case '4': case '5': case '6': case '7': case '8': ctx.setView(VIEW_KEYS[e.key]); break;
      case 'F2': e.preventDefault(); ctx.renameSelected?.(); break;
      case 'f': case 'F': ui.set('fly', !ui.fly); break;
      case 'k': case 'K': ctx.setCameraKey(); break;
      case 'i': case 'I': ctx.scene.key(); break;
      case 'h': case 'H': ctx.scene.toggleShy(); break;
      case 'w': case 'W': if (!ui.fly) ctx.scene.setTool('move'); break;
      case 'e': case 'E': if (!ui.fly) ctx.scene.setTool('rotate'); break;
      case 'r': case 'R': if (!ui.fly) ctx.scene.setTool('scale'); break;
      default: break;
    }
  });
  window.addEventListener('keyup', (e) => { if (e.key === ' ' && !isField(e.target) && !isControl(e.target)) e.preventDefault(); });
}
