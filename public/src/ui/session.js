import { Emitter } from './dom.js';

/**
 * Non-document UI state (time, selection, view). `set` emits the key name and 'any'.
 * Selection of keys / gizmos is addressed as plain objects so panels, viewport and timeline stay decoupled.
 */
class Session extends Emitter {
  time = 0;
  playing = false;
  loop = true;
  mode = 'inspect';
  /** 'shot' | 'free': derived from `viewKind` (camera view = shot, every other view = free); kept for the scripted API. */
  view = 'free';
  /** Viewport: 'perspective' (free orbit) | 'camera' (the shot camera) | 'top' | 'bottom' | 'left' | 'right' | 'front' | 'back'. */
  viewKind = 'perspective';
  fly = false;
  tab = 'geometry';
  /** @type {Set<string>} selected part ids */
  parts = new Set();
  /** selected camera keyframe index (-1 none) */
  camKey = -1;
  /** selected light id or null */
  light = null;
  /** selected timeline key: {row:string,index:number}|null */
  key = null;
  /** viewport gizmo currently under the transform tool: {kind,...}|null */
  gizmo = null;
  inspect = { wireframe: false, colorId: false, look: 'clay' };
  /** object transform tool: 'move' | 'rotate' | 'scale' */
  tool = 'move';
  /** show the ground grid reference in the free / inspect views */
  grid = true;
  /** @type {Set<string>} collapsed group ids in the parts tree */
  folded = new Set();
  background = 'checker';
  customBackground = '#3a5f8a';
  envBackground = false;
  safeFrame = true;
  exporting = false;
  hasLogo = false;
  savedAngles = [];

  set(key, value) {
    if (this[key] === value && typeof value !== 'object') return;
    this[key] = value;
    this.emit(key, value);
    this.emit('any', key);
  }

  /** Emit without assignment (after mutating a Set or array in place). */
  touch(key) {
    this.emit(key, this[key]);
    this.emit('any', key);
  }
}

export const ui = new Session();
