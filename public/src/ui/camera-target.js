import { CAMERA_TARGET_ROW, keyIndexAt, toggleKey, writeValue } from './tracks-model.js';

/** The camera target as its own animated property: `camera.targetTrack` keys ([x,y,z] values), independent of the camera keys. */

/** True when no camera key moves the target (all keys aim at the same point). */
export function targetIsStatic(seq) {
  const [a, ...rest] = seq.camera.keyframes;
  return rest.every((k) => k.target.every((x, i) => x === a.target[i]));
}

/** Create the target track from the camera keys' own targets (same path, same easing) when it does not exist yet. */
export function ensureTargetTrack(seq) {
  const cam = seq.camera;
  if (!cam.targetTrack?.length) {
    cam.targetTrack = cam.keyframes.map((k) => ({ t: k.t, v: k.target.slice(), interp: k.interp === 'bezier' ? 'bezier' : 'linear', ease: k.ease }));
  }
  return cam.targetTrack;
}

/**
 * Edit the target at time t. A target that is not animated is simply moved (no key); an animated one gets a key at t
 * (the first edit of a target that the camera keys animate converts it into its own track).
 */
export function writeTarget(seq, t, v, eps) {
  const cam = seq.camera;
  if (!cam.targetTrack?.length && targetIsStatic(seq)) { for (const k of cam.keyframes) k.target = v.slice(); return; }
  ensureTargetTrack(seq);
  writeValue(seq, CAMERA_TARGET_ROW, t, v, eps);
}

/**
 * The target key diamond. Turning it on always leaves a key at t holding `current` (the target as the camera sees it now), whether or not
 * the target already had its own track; turning it off removes only the key at t.
 */
export function toggleTargetKey(seq, t, eps, current) {
  const had = !!seq.camera.targetTrack?.length;
  const track = ensureTargetTrack(seq);
  if (had) { toggleKey(seq, CAMERA_TARGET_ROW, t, eps); return; }
  if (keyIndexAt(track, t, eps) < 0) {
    track.push({ t, v: current.slice(), interp: 'smooth' });
    track.sort((a, b) => a.t - b.t);
  }
}
