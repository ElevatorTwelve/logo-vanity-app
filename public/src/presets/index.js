import heroGold from './hero-gold.js';
import shatterSteel from './shatter-steel.js';
import midnightReveal from './midnight-reveal.js';
import saturdayMorning from './saturday-morning.js';
import toyBox from './toy-box.js';
import crimsonEpic from './crimson-epic.js';
import arcaneAcademy from './arcane-academy.js';
import nightTerror from './night-terror.js';
import neonNoir from './neon-noir.js';
import blockbusterTrailer from './blockbuster-trailer.js';
import prestigeDrama from './prestige-drama.js';
import deepSpace from './deep-space.js';
import moltenForge from './molten-forge.js';
import carvedMonument from './carved-monument.js';
import luxuryPearl from './luxury-pearl.js';
import heavyImpact from './heavy-impact.js';
import retroChrome from './retro-chrome.js';
import cleanDocumentary from './clean-documentary.js';
import kingdomRising from './kingdom-rising.js';
import glassGallery from './glass-gallery.js';
import countdownGold from './countdown-gold.js';
import spotlightHaze from './spotlight-haze.js';
import venetianNoir from './venetian-noir.js';
import stadiumFlyThrough from './stadium-fly-through.js';
import softClayPop from './soft-clay-pop.js';

/**
 * @typedef {Object} PresetContext
 * @property {{id:string,name:string,color:string,center:number[]}[]} parts logo parts in reading order
 * @property {number} width logo world width
 * @property {number} height logo world height
 * @property {number} aspect output frame width / height the preset must frame for
 * @property {(fov:number, fill?:number, aspect?:number)=>number} fitDistance camera distance at which the logo fills `fill` of the frame width (default: the output aspect)
 */

/**
 * @typedef {Object} Preset
 * @property {string} id
 * @property {string} name
 * @property {string} description
 * @property {string[]} tags
 * @property {(ctx:PresetContext)=>import('../schema.js').Sequence} build produce a complete Sequence for the loaded logo
 */

/** @type {Preset[]} */
export const PRESETS = [
  heroGold,
  shatterSteel,
  midnightReveal,
  saturdayMorning,
  toyBox,
  crimsonEpic,
  arcaneAcademy,
  nightTerror,
  neonNoir,
  blockbusterTrailer,
  prestigeDrama,
  deepSpace,
  moltenForge,
  carvedMonument,
  luxuryPearl,
  heavyImpact,
  retroChrome,
  cleanDocumentary,
  kingdomRising,
  glassGallery,
  countdownGold,
  spotlightHaze,
  venetianNoir,
  stadiumFlyThrough,
  softClayPop,
];

/** User presets by id (registered by ui/user-presets.js); they are not part of PRESETS so the built-in list stays fixed. */
const USER_PRESETS = new Map();
export const registerUserPreset = (preset) => { USER_PRESETS.set(preset.id, preset); };
export const unregisterUserPreset = (id) => { USER_PRESETS.delete(id); };

/** @param {string} id @returns {Preset|undefined} built-in or user preset */
export const getPreset = (id) => PRESETS.find((p) => p.id === id) || USER_PRESETS.get(id);
