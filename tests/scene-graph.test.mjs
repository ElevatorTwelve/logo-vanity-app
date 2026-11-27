import assert from 'node:assert/strict';
import { createDefaultSequence, normalizeSequence } from '../public/src/schema.js';
import {
  normalizeScene, ownEntry, removeObject, pruneOrphans, deletedOf, createGroup, addPrimitive, setParent, sanitizeIdMaps, hasMaterialOverride, isObjectId,
} from '../public/src/scene-graph.js';
import { keepGeometryLook } from '../public/src/geometry-overrides.js';
import { cloneDoc, docEqual } from '../public/src/ui/store.js';

let failed = 0;
const step = (name, fn) => {
  try { fn(); console.log(`ok   ${name}`); } catch (err) { failed++; console.log(`FAIL ${name}\n     ${err.stack || err}`); }
};
const seqWith = (scene) => normalizeSequence({ ...createDefaultSequence(), scene });
const PARTS = ['part-1', 'part-2', 'part-3'];
const box = () => ({ min: [-1, -1, -1], max: [1, 1, 1] });

step('normalizeScene rejects reserved and malformed object ids', () => {
  const scene = normalizeScene({
    groups: [{ id: '__proto__' }, { id: 'constructor' }, { id: 'toString' }, { id: 'a b' }, { id: 'x'.repeat(65) }, { id: 'part-3' }, { id: 'grp-1' }],
    primitives: [{ id: 'hasOwnProperty', kind: 'cube' }, { id: 'prim-1', kind: 'cube' }],
  });
  assert.deepEqual(scene.groups.map((g) => g.id), ['grp-1']);
  assert.deepEqual(scene.primitives.map((p) => p.id), ['prim-1']);
  assert.ok(isObjectId('grp-12') && !isObjectId('part-3') && !isObjectId('__proto__'));
});

step('normalizeScene removes duplicate ids and cross-kind collisions', () => {
  const scene = normalizeScene({
    groups: [{ id: 'g1', name: 'first' }, { id: 'g1', name: 'second' }],
    primitives: [{ id: 'g1', kind: 'sphere' }, { id: 'p1', kind: 'cube' }, { id: 'p1', kind: 'cone' }],
    parts: { g1: { transform: { position: [1, 0, 0] } }, 'part-0': {}, __proto__: { x: 1 } },
  });
  assert.deepEqual(scene.groups.map((g) => g.name), ['first']);
  assert.deepEqual(scene.primitives.map((p) => [p.id, p.kind]), [['p1', 'cube']]);
  assert.deepEqual(Object.keys(scene.parts), ['part-0']);
});

step('own-property guards keep Object.prototype clean', () => {
  const map = {};
  ownEntry(map, '__proto__').polluted = true;
  ownEntry(map, 'constructor').polluted = true;
  ownEntry(map, 'toString').polluted = true;
  assert.equal({}.polluted, undefined);
  assert.equal(Object.keys(map).length, 0);
  ownEntry(map, 'part-1').x = 1;
  assert.deepEqual(map, { 'part-1': { x: 1 } });
  const seq = seqWith({});
  seq.materials.byPart = JSON.parse('{"__proto__":{"face":{}},"part-1":{}}');
  sanitizeIdMaps(seq);
  assert.deepEqual(Object.keys(seq.materials.byPart), ['part-1']);
  assert.equal(hasMaterialOverride(seq, 'toString'), false);
});

step('deleting a group deletes its groups and primitives and prunes their data', () => {
  const seq = seqWith({ groups: [{ id: 'g1' }, { id: 'g2', parent: 'g1' }], primitives: [{ id: 'p1', kind: 'cube', parent: 'g2' }, { id: 'p2', kind: 'cube' }], parts: { 'part-1': { parent: 'g2' } } });
  seq.materials.byGroup.g1 = { face: {} };
  seq.materials.byGroup.g2 = { face: {} };
  seq.materials.byPart.p1 = { face: {} };
  seq.logo.partOffsets.p1 = { z: 1 };
  seq.animation.partOverrides.p1 = { delay: 1 };
  removeObject(seq, 'g1');
  assert.deepEqual(seq.scene.groups, []);
  assert.deepEqual(seq.scene.primitives.map((p) => p.id), ['p2']);
  assert.equal(seq.scene.parts['part-1'].parent, null, 'logo parts are released, not deleted');
  assert.deepEqual([seq.materials.byGroup, seq.materials.byPart, seq.logo.partOffsets, seq.animation.partOverrides], [{}, {}, {}, {}]);
});

step('pruneOrphans drops data of objects that no longer exist', () => {
  const seq = seqWith({ groups: [{ id: 'g1' }], primitives: [{ id: 'p1', kind: 'cube' }], parts: { 'part-1': {}, gone: {} } });
  Object.assign(seq.materials.byGroup, { g1: { face: {} }, g9: { face: {} } });
  Object.assign(seq.materials.byPart, { 'part-1': {}, p1: {}, p9: {}, g1: {} });
  Object.assign(seq.logo.partOffsets, { 'part-1': { z: 1 }, g1: { z: 1 } });
  Object.assign(seq.animation.partOverrides, { 'part-1': { delay: 1 }, p1: { delay: 1 } });
  pruneOrphans(seq, PARTS);
  assert.deepEqual(Object.keys(seq.materials.byGroup), ['g1']);
  assert.deepEqual(Object.keys(seq.materials.byPart).sort(), ['p1', 'part-1']);
  assert.deepEqual(Object.keys(seq.logo.partOffsets), ['part-1']);
  assert.deepEqual(Object.keys(seq.animation.partOverrides), ['part-1']);
  assert.deepEqual(Object.keys(seq.scene.parts), ['part-1']);
});

step('pruneOrphans stops following a deleted object and bakes the target so the shot does not jump', () => {
  const seq = seqWith({ groups: [], primitives: [{ id: 'p1', kind: 'cube' }], parts: {} });
  seq.camera.keyframes = [{ ...seq.camera.keyframes[0], t: 0 }, { ...seq.camera.keyframes[0], t: 2 }];
  seq.camera.targetTrack = [{ t: 0, v: [1, 1, 1], interp: 'linear' }, { t: 2, v: [2, 2, 2], interp: 'linear' }];
  seq.camera.follow = { id: 'p1', offset: [0, 1, 0] };
  pruneOrphans(seq, PARTS, [3, 4, 5]);
  assert.deepEqual(seq.camera.follow, { id: 'p1', offset: [0, 1, 0] }, 'an existing object is still followed');
  removeObject(seq, 'p1');
  pruneOrphans(seq, PARTS, [3, 4, 5]);
  assert.equal(seq.camera.follow, null);
  assert.deepEqual(seq.camera.targetTrack, []);
  assert.deepEqual(seq.camera.keyframes.map((k) => k.target), [[3, 4, 5], [3, 4, 5]]);
  const other = seqWith({});
  other.camera.follow = { id: 'part-2', offset: [0, 0, 0] };
  pruneOrphans(other, PARTS);
  assert.equal(other.camera.follow.id, 'part-2', 'a logo part is kept');
  other.camera.follow.id = 'part-9';
  pruneOrphans(other, PARTS);
  assert.equal(other.camera.follow, null, 'an unknown part is dropped');
});

step('group and primitive names stay unique after deletions', () => {
  const seq = seqWith({});
  const a = createGroup(seq, ['part-1'], box, PARTS);
  const b = createGroup(seq, ['part-2'], box, PARTS);
  removeObject(seq, a);
  const c = createGroup(seq, ['part-3'], box, PARTS);
  const names = seq.scene.groups.map((g) => g.name);
  assert.equal(new Set(names).size, names.length, names.join());
  assert.notEqual(b, c);
  const p1 = addPrimitive(seq, 'cube', PARTS);
  addPrimitive(seq, 'cube', PARTS);
  removeObject(seq, p1);
  addPrimitive(seq, 'cube', PARTS);
  const pn = seq.scene.primitives.map((p) => p.name);
  assert.equal(new Set(pn).size, pn.length, pn.join());
});

step('createGroup with members from different parents uses the supplied mover', () => {
  const seq = seqWith({ groups: [{ id: 'ga' }, { id: 'gb' }] });
  setParent(seq, ['part-1'], 'ga');
  setParent(seq, ['part-2'], 'gb');
  const moved = [];
  const gid = createGroup(seq, ['part-1', 'part-2'], box, PARTS, (s, id, g) => { moved.push(id); setParent(s, [id], g); });
  assert.deepEqual(moved, ['part-1', 'part-2']);
  assert.equal(seq.scene.groups.find((g) => g.id === gid).parent, null);
});

step('cloneDoc copies structure but shares strings; docEqual ignores identical text cheaply', () => {
  const big = 'data:image/png;base64,' + 'A'.repeat(3_000_000);
  const doc = { env: { bg: { imageUrl: big } }, list: [{ a: 1 }, { a: undefined }] };
  const copy = cloneDoc(doc);
  assert.notEqual(copy, doc);
  assert.notEqual(copy.env, doc.env);
  assert.ok(docEqual(copy, doc));
  copy.list[0].a = 2;
  assert.ok(!docEqual(copy, doc));
  assert.equal(doc.list[0].a, 1);
  assert.ok(docEqual({ a: 1, b: undefined }, { a: 1 }));
  const many = [];
  for (let i = 0; i < 50; i++) many.push(cloneDoc(doc));
  assert.ok(many.every((m) => m.env.bg.imageUrl === big));
});

step('a deleted-parts list that would delete every part counts as empty (deletedOf, pruneOrphans)', () => {
  const seq = seqWith({ deletedParts: PARTS.slice(), groups: [], primitives: [] });
  assert.deepEqual(deletedOf(seq), PARTS);
  assert.deepEqual(deletedOf(seq, PARTS), []);
  assert.deepEqual(deletedOf(seq, [...PARTS, 'part-4']), PARTS, 'one part left: the list stands');
  pruneOrphans(seq, PARTS);
  assert.deepEqual(seq.scene.deletedParts, []);
});

step('normalizeSequence clears a camera follow of a deleted part', () => {
  const seq = normalizeSequence({ ...createDefaultSequence(), camera: { ...createDefaultSequence().camera, follow: { id: 'part-2', offset: [0, 0, 0] } }, scene: { deletedParts: ['part-2'] } });
  assert.equal(seq.camera.follow, null);
  const kept = normalizeSequence({ ...createDefaultSequence(), camera: { ...createDefaultSequence().camera, follow: { id: 'part-2', offset: [0, 0, 0] } }, scene: { deletedParts: ['part-3'] } });
  assert.equal(kept.camera.follow?.id, 'part-2');
});

step('normalizeSequence survives a null exit / partOverrides and keeps only keyable param tracks', () => {
  const key = [{ t: 0, v: 1 }, { t: 1, v: 2 }];
  const seq = normalizeSequence({ animation: { style: 'unit-arrive', exit: false, partOverrides: null, paramTracks: { ease: key, count: key, distance: key } } });
  assert.equal(seq.animation.exit.enabled, false);
  assert.equal(seq.animation.exit.style, 'tracking-z');
  assert.deepEqual(seq.animation.partOverrides, {});
  assert.deepEqual(Object.keys(seq.animation.paramTracks), ['distance']);
  assert.doesNotThrow(() => normalizeSequence({ animation: { exit: null } }));
});

step('keepGeometryLook copies custom bevel points instead of sharing the array', () => {
  const pts = [{ u: 0, v: 0, hard: false }, { u: 1, v: 1, hard: false }];
  const seq = seqWith({ groups: [{ id: 'grp-1' }], parts: { 'part-1': { parent: 'grp-1' } } });
  seq.logo.overrides = { byPart: {}, byGroup: { 'grp-1': { bevel: { preset: 'custom', points: pts } } } };
  const baked = keepGeometryLook(seq, ['part-1'], () => { seq.scene.parts['part-1'].parent = null; seq.scene.groups = []; delete seq.logo.overrides.byGroup['grp-1']; });
  assert.deepEqual(baked, ['part-1']);
  const got = seq.logo.overrides.byPart['part-1'].bevel.points;
  assert.deepEqual(got, pts);
  assert.notEqual(got, pts);
  got[0].v = 0.9;
  assert.equal(pts[0].v, 0);
});

if (failed) { console.log(`\n${failed} step(s) failed`); process.exit(1); }
console.log('\nall scene-graph steps passed');
