#!/usr/bin/env node
// scripts/generate-models.mjs
//
// Generates public/models/{player,boss,arena}.glb (binary glTF) with plain `three` - no Blender, no FBX.
//   player.glb  skinned knight, 1.8 m, +Z forward, level sword-guard stance, clips: Idle Walk Run Dodge_Roll Backstep Light_Attack_1..3
//               Heavy_Attack Drink Hit_Reaction Stagger Death. Bones RightHand / LeftHand / Head match the
//               weaponGrip / flaskGrip anchors in src/assets/ModelSpecs.ts. The sword is a node named "Sword".
//   boss.glb    skinned warden, 2.6 m, +Z forward, clips: Idle Walk Strafe Telegraph_* Attack_* Recovery Stagger
//               Death (Sweep / Slam / Thrust in the order of DEFAULT_BOSS_CONFIG.attacks).
//   arena.glb   ruined circular arena, 28 m inner diameter, floor top at y = 0, `col_*` collision proxies.
//
// Run:  node scripts/generate-models.mjs            all three files   (or: npm run gen:models)
//       node scripts/generate-models.mjs player     just player.glb   (also: boss, arena, or any combination)
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as THREE from 'three';
import { GLTFExporter } from 'three/examples/jsm/exporters/GLTFExporter.js';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { RoundedBoxGeometry } from 'three/examples/jsm/geometries/RoundedBoxGeometry.js';

// --- Node polyfill: GLTFExporter reads its buffers back through FileReader -----------------------------------
if (typeof globalThis.FileReader === 'undefined') {
  globalThis.FileReader = class FileReader {
    readAsArrayBuffer(blob) {
      blob.arrayBuffer().then((buffer) => { this.result = buffer; this.onloadend?.({ target: this }); }, (e) => this.onerror?.(e));
    }
    readAsDataURL(blob) {
      blob.arrayBuffer().then((buffer) => {
        this.result = `data:${blob.type || 'application/octet-stream'};base64,${Buffer.from(buffer).toString('base64')}`;
        this.onloadend?.({ target: this });
      }, (e) => this.onerror?.(e));
    }
  };
}

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const OUT_DIR = resolve(ROOT, 'public/models');

// --- small utilities ---------------------------------------------------------------------------------------
const V = (x, y, z) => new THREE.Vector3(x, y, z);
const rad = (d) => (d * Math.PI) / 180;
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const hash2 = (x, z, s = 0) => { const v = Math.sin(x * 127.1 + z * 311.7 + s * 74.7) * 43758.5453; return v - Math.floor(v); };
function seeded(seed) {
  let a = seed | 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function place(geometry, pos = [0, 0, 0], rot = [0, 0, 0], scl = [1, 1, 1]) {
  geometry.applyMatrix4(new THREE.Matrix4().compose(
    V(...pos), new THREE.Quaternion().setFromEuler(new THREE.Euler(...rot)), V(...scl)));
  return geometry;
}
const box = (w, h, d, pos, rot, r = 0) =>
  place(r > 0 ? new RoundedBoxGeometry(w, h, d, 2, r) : new THREE.BoxGeometry(w, h, d), pos, rot);
const ball = (r, pos, scl, rot) => place(new THREE.SphereGeometry(r, 16, 12), pos, rot, scl);
const cone = (r, h, pos, rot, seg = 8) => place(new THREE.ConeGeometry(r, h, seg), pos, rot);
const ring = (r, t, pos, rot) => place(new THREE.TorusGeometry(r, t, 8, 20), pos, rot);

/** Cylinder from point a to point b (radius ra at a, rb at b). */
function tube(a, b, ra, rb, seg = 10) {
  const A = V(...a), B = V(...b);
  const dir = B.clone().sub(A);
  const length = dir.length();
  dir.normalize();
  const g = new THREE.CylinderGeometry(rb, ra, length, seg, 1);
  const q = new THREE.Quaternion().setFromUnitVectors(V(0, 1, 0), dir);
  g.applyMatrix4(new THREE.Matrix4().compose(A.clone().add(B).multiplyScalar(0.5), q, V(1, 1, 1)));
  return g;
}

/** Flat blade: profile (x = width, y = length) extruded by `thick`, then laid along +Z starting at z0. */
function blade(profile, thick, at) {
  const shape = new THREE.Shape();
  profile.forEach(([x, y], i) => (i === 0 ? shape.moveTo(x, y) : shape.lineTo(x, y)));
  shape.closePath();
  const g = new THREE.ExtrudeGeometry(shape, { depth: thick, bevelEnabled: false });
  g.translate(0, 0, -thick / 2);
  g.rotateX(Math.PI / 2); // length (y) -> +Z, thickness (z) -> -Y
  g.translate(...at);
  return g;
}

/** Spins geometry 90 degrees about the blade's long axis (a +Z line through x, y): flats face sideways, edges face up / down. */
function spinAboutBlade(x, y) {
  return (g) => { g.translate(-x, -y, 0); g.rotateZ(Math.PI / 2); g.translate(x, y, 0); return g; };
}

/** Non-indexed copy holding exactly position / normal / uv (+ color if present), so merges never mismatch. */
function prepare(src) {
  if (!src.getAttribute('normal')) src.computeVertexNormals();
  const g = src.index ? src.toNonIndexed() : src.clone();
  const out = new THREE.BufferGeometry();
  for (const name of ['position', 'normal', 'uv', 'color']) if (g.getAttribute(name)) out.setAttribute(name, g.getAttribute(name));
  return out;
}

// --- rig ------------------------------------------------------------------------------------------------------
/** defs: [{ name, parent?, pos: world bind position, rot?: world bind euler }] in parent-first order. */
function buildRig(defs, wristTilt = 0) {
  const armature = new THREE.Group();
  armature.name = 'Armature';
  const byName = new Map(), worldPos = new Map(), worldQuat = new Map();
  const bones = [];
  for (const def of defs) {
    const bone = new THREE.Bone();
    bone.name = def.name;
    const wp = V(...def.pos);
    const wq = new THREE.Quaternion().setFromEuler(new THREE.Euler(...(def.rot ?? [0, 0, 0])));
    if (def.parent) {
      const pq = worldQuat.get(def.parent).clone().invert();
      bone.position.copy(wp).sub(worldPos.get(def.parent)).applyQuaternion(pq);
      bone.quaternion.copy(pq.multiply(wq));
      byName.get(def.parent).add(bone);
    } else {
      bone.position.copy(wp);
      bone.quaternion.copy(wq);
      armature.add(bone);
    }
    byName.set(def.name, bone);
    worldPos.set(def.name, wp);
    worldQuat.set(def.name, wq);
    bones.push(bone);
  }
  armature.updateMatrixWorld(true);
  const skeleton = new THREE.Skeleton(bones);
  return {
    armature, bones, skeleton, byName, wristTilt,
    index: (name) => { const i = bones.findIndex((b) => b.name === name); if (i < 0) throw new Error(`unknown bone ${name}`); return i; },
    bindQuat: new Map(bones.map((b) => [b.name, b.quaternion.clone()])),
    bindPos: new Map(bones.map((b) => [b.name, b.position.clone()])),
  };
}

function humanoidBones(p) {
  const legs = [['Left', 1], ['Right', -1]].flatMap(([side, s]) => [
    { name: `${side}UpperLeg`, parent: 'Hips', pos: [s * p.legX, p.hipJ, 0] },
    { name: `${side}LowerLeg`, parent: `${side}UpperLeg`, pos: [s * p.legX, p.knee, 0] },
    { name: `${side}Foot`, parent: `${side}LowerLeg`, pos: [s * p.legX, p.ankle, 0] },
  ]);
  return [
    { name: 'Hips', pos: [0, p.hips, 0] },
    { name: 'Spine', parent: 'Hips', pos: [0, p.spine, 0] },
    { name: 'Chest', parent: 'Spine', pos: [0, p.chest, 0] },
    { name: 'Neck', parent: 'Chest', pos: [0, p.neck, 0] },
    { name: 'Head', parent: 'Neck', pos: [0, p.head, 0] },
    // Left arm hangs straight down (character's left is +X when facing +Z).
    { name: 'LeftUpperArm', parent: 'Chest', pos: [p.shX, p.shY, 0] },
    { name: 'LeftLowerArm', parent: 'LeftUpperArm', pos: [p.shX, p.elY, 0] },
    { name: 'LeftHand', parent: 'LeftLowerArm', pos: [p.shX, p.elY - p.fore, 0] },
    // Right arm: forearm points forward (+Z); the hand bone's +Y axis runs along the sword (forward).
    { name: 'RightUpperArm', parent: 'Chest', pos: [-p.shX, p.shY, 0] },
    { name: 'RightLowerArm', parent: 'RightUpperArm', pos: [-p.shX, p.elY, 0], rot: [-Math.PI / 2, 0, 0] },
    { name: 'RightHand', parent: 'RightLowerArm', pos: [-p.shX, p.elY, p.fore], rot: [Math.PI / 2 - rad(p.wristTilt ?? 0), 0, 0] },
    ...legs,
    { name: 'Cape1', parent: 'Chest', pos: p.cape1 },
    { name: 'Cape2', parent: 'Cape1', pos: p.cape2 },
  ];
}

// --- skinned mesh kit -------------------------------------------------------------------------------------------
class Kit {
  constructor(rig, materials = new Map(), pre = null) {
    this.rig = rig;
    this.pre = pre; // optional in-place transform applied to every part (used to cock the sword in the wrist)
    this.materials = materials;
    this.parts = new Map();
  }
  material(name, params) {
    if (!this.materials.has(name)) this.materials.set(name, new THREE.MeshStandardMaterial({ name, ...params }));
    this.parts.set(name, this.parts.get(name) ?? []);
    return this.materials.get(name);
  }
  use(name) { this.parts.set(name, this.parts.get(name) ?? []); }
  add(material, geometry, bone) { this.addWeighted(material, geometry, () => [[bone, 1]]); }
  addWeighted(material, geometry, weights) {
    if (this.pre) this.pre(geometry);
    const g = prepare(geometry);
    const count = g.getAttribute('position').count;
    const idx = new Uint16Array(count * 4), wgt = new Float32Array(count * 4), v = new THREE.Vector3();
    for (let i = 0; i < count; i++) {
      v.fromBufferAttribute(g.getAttribute('position'), i);
      const list = weights(v).slice(0, 4);
      const total = list.reduce((s, [, w]) => s + w, 0) || 1;
      list.forEach(([bone, w], k) => { idx[i * 4 + k] = this.rig.index(bone); wgt[i * 4 + k] = w / total; });
    }
    g.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(idx, 4));
    g.setAttribute('skinWeight', new THREE.Float32BufferAttribute(wgt, 4));
    this.parts.get(material).push(g);
  }
  build(name) {
    const geometries = [], materials = [];
    for (const [matName, list] of this.parts) {
      if (list.length === 0) continue;
      geometries.push(mergeGeometries(list, false));
      materials.push(this.materials.get(matName));
    }
    const mesh = new THREE.SkinnedMesh(mergeGeometries(geometries, true), materials);
    mesh.name = name;
    mesh.frustumCulled = false;
    mesh.castShadow = mesh.receiveShadow = true;
    mesh.bind(this.rig.skeleton, new THREE.Matrix4());
    return mesh;
  }
}

/** Tapered, gently draped cloth strip skinned across Chest -> Cape1 -> Cape2. */
function capeGeometry({ top, bottom, ragged = 0, seed = 1 }) {
  const g = new THREE.PlaneGeometry(1, 1, 5, 12);
  const pos = g.getAttribute('position');
  const rnd = seeded(seed);
  for (let i = 0; i < pos.count; i++) {
    const u = pos.getX(i), v = 0.5 - pos.getY(i);
    let y = top.y + (bottom.y - top.y) * v;
    if (v > 0.92) y -= rnd() * ragged;
    pos.setXYZ(i, u * (top.w + (bottom.w - top.w) * v), y, top.z + (bottom.z - top.z) * v + 0.035 * Math.sin((u + 0.5) * Math.PI * 3) * v);
  }
  g.computeVertexNormals();
  return g;
}
const capeWeights = (c1y, c2y) => (v) => {
  if (v.y >= c1y) return [['Chest', 1]];
  if (v.y <= c2y) return [['Cape2', 1]];
  const t = (c1y - v.y) / (c1y - c2y);
  return [['Cape1', 1 - t], ['Cape2', t]];
};

// --- animation ---------------------------------------------------------------------------------------------------
const BONE_KEYS = {
  H: 'Hips', SP: 'Spine', CH: 'Chest', NK: 'Neck', HD: 'Head',
  RUA: 'RightUpperArm', RLA: 'RightLowerArm', RH: 'RightHand',
  LUA: 'LeftUpperArm', LLA: 'LeftLowerArm', LH: 'LeftHand',
  RUL: 'RightUpperLeg', RLL: 'RightLowerLeg', RF: 'RightFoot',
  LUL: 'LeftUpperLeg', LLL: 'LeftLowerLeg', LF: 'LeftFoot',
}; // Cape1 / Cape2 are not posed by hand: addCapeMotion simulates them from the finished clips.

/**
 * keys: [[t (0..1), pose]]. A pose maps short bone names to [x, y, z] degrees applied in the bone's own frame
 * (x+ = swing back / lean forward on a hanging limb vs. spine; see POSE NOTES below) plus `hy` (hips height offset, m).
 * POSE NOTES - facing +Z, left = +X.  Hanging limbs (arms, legs) point down: x- swings them forward / up, x+ back;
 * z- moves them toward -X.  Spine / head point up: x+ leans forward, y+ turns toward +X (the left).
 */
function makeClip(rig, name, duration, keys) {
  const times = keys.map(([t]) => t * duration);
  keys = keys.map(([t, pose]) => [t, resolveSword(pose)]);
  const tracks = [];
  const previous = new Map();
  const tmp = new THREE.Quaternion(), euler = new THREE.Euler();
  for (const [short, boneName] of Object.entries(BONE_KEYS)) {
    const bind = rig.bindQuat.get(boneName);
    if (!bind) continue;
    const values = [];
    let active = false;
    for (const [, pose] of keys) {
      const d = pose[short] ?? [0, 0, 0];
      if (d.some((n) => n !== 0)) active = true;
      euler.set(rad(d[0]), rad(d[1]), rad(d[2]), 'XYZ');
      tmp.copy(bind).multiply(new THREE.Quaternion().setFromEuler(euler));
      const last = previous.get(short);
      if (last && tmp.dot(last) < 0) tmp.set(-tmp.x, -tmp.y, -tmp.z, -tmp.w);
      previous.set(short, tmp.clone());
      values.push(tmp.x, tmp.y, tmp.z, tmp.w);
    }
    if (active) tracks.push(new THREE.QuaternionKeyframeTrack(`${boneName}.quaternion`, times, values));
  }
  const base = rig.bindPos.get('Hips');
  const hips = keys.flatMap(([, pose]) => [base.x, base.y + (pose.hy ?? 0), base.z]);
  tracks.push(new THREE.VectorKeyframeTrack('Hips.position', times, hips));
  previous.clear();
  return new THREE.AnimationClip(name, duration, tracks);
}

/**
 * `sword: [upper, yaw, elevation, roll?, raw?, wrist?, bladeRoll?]` is expanded into RUA / RLA / RH.
 *   upper     upper-arm swing (x-: forward / up, x+: back)
 *   yaw       blade yaw in the chest's frame, degrees toward +X (the character's left)
 *   elevation the BLADE's elevation above horizontal, measured against the world, so the torso's forward lean
 *             (Hips + Spine + Chest pitch) is added back unless `raw` is set or the body is lying down
 *   roll      upper-arm roll (z-: away from the body)
 *   wrist     degrees the hand is flexed so the blade points above the forearm (0 = blade runs along the forearm)
 *   bladeRoll degrees the hand rolls about the blade's own axis (0 = edges up / down, 90 = edges lead a horizontal cut)
 */
function resolveSword(pose) {
  if (!pose.sword) return pose;
  const [upper, yaw, elev, roll = -6, raw = false, wrist = 0, bladeRoll = 0] = pose.sword;
  const lean = (pose.H?.[0] ?? 0) + (pose.SP?.[0] ?? 0) + (pose.CH?.[0] ?? 0);
  const compensate = !raw && Math.abs(pose.H?.[0] ?? 0) < 45;
  const hand = wrist || bladeRoll ? { RH: pose.RH ?? [-wrist, bladeRoll, 0] } : {};
  let forearm = elev + (compensate ? lean : 0) - wrist;
  // Relaxed carry (flexed wrist, arm hanging): a torso leaning back would push the forearm behind a straight elbow.
  // Stop just short of straight and let the blade ride up with the torso instead.
  if (wrist) forearm = Math.max(forearm, -MAX_ELBOW - upper);
  return { ...pose, ...hand, ...aim(upper, yaw, forearm, roll) };
}
const MAX_ELBOW = 84; // RLA x at which the elbow counts as straight enough (90 = dead straight)

// --- timing curves ---------------------------------------------------------------------------------------------
// An easing maps a segment's time (0..1) to pose progress (0..1). hermite(m0, m1) sets the start / end speed relative
// to linear (monotonic while m0^2 + m1^2 <= 9), so speed can be carried through a key instead of stopping on it.
const hermite = (m0, m1) => (u) => (u ** 3 - 2 * u ** 2 + u) * m0 + (3 * u ** 2 - 2 * u ** 3) + (u ** 3 - u ** 2) * m1;
const linear = (u) => u;
const easeIn = (u) => u * u; // accelerate: gravity, drops
const easeOut = (u) => 1 - (1 - u) ** 2; // decelerate: hit flinches, follow-through, settling
const easeInOut = hermite(0, 0); // rest to rest: wind-ups, recoveries
const easeSwing = hermite(0, 1); // strikes: accelerate, then arrive at average speed so the follow-through can take over
const easeChop = hermite(0, 0.6); // overhead strikes into the floor: peak mid-swing and already braking at impact
const easeFall = (u) => 4 * u ** 3 - 3 * u ** 4; // weighted drop: speed peaks late, then lands without a dead stop
const carryOut = hermite(0, 0.15), carryIn = hermite(1.5, 0); // a big return flowing into a small one without stopping
const EASE_FPS = 60;

/**
 * Follow-through: used in place of an easing on the segment after a strike. Each bone leaves the previous key at the
 * speed it arrived with and comes to rest on the next one, running past it and settling back if the momentum calls for
 * it. `body` scales the momentum kept by the hips and legs (feet are planted), `torso` by the spine and chest, `blade`
 * by the sword arm; the last two come down where the blade is already at the floor.
 */
const momentum = ({ blade = 1, body = 0.3, torso = 1 } = {}) => ({ blade, body, torso });
const gainFor = (ease, trackName) => (/^Hips|Leg|Foot/.test(trackName) ? ease.body : /^Right(Upper|Lower)Arm|^RightHand/.test(trackName) ? ease.blade : /^Spine|^Chest/.test(trackName) ? ease.torso : 1);
const rotationVector = (q) => {
  const sign = q.w < 0 ? -1 : 1, sin = Math.hypot(q.x, q.y, q.z);
  const k = sin < 1e-9 ? 2 : (2 * Math.atan2(sin, sign * q.w)) / sin;
  return new THREE.Vector3(q.x, q.y, q.z).multiplyScalar(k * sign);
};
const fromRotationVector = (v) => {
  const angle = v.length();
  return angle < 1e-9 ? new THREE.Quaternion() : new THREE.Quaternion().setFromAxisAngle(v.clone().divideScalar(angle), angle);
};
/** Cubic from `from` (velocity `carried`, per unit of u) to `from + travel` (velocity 0). */
const settle = (u, carried, travel) => (u ** 3 - 2 * u ** 2 + u) * carried + (3 * u ** 2 - 2 * u ** 3) * travel;

/** Appends the in-between keys of a momentum segment, continuing from the last two keys already in `times` / `values`. */
function pushMomentum(ease, track, i, times, values) {
  const size = track.getValueSize(), n = times.length;
  const t0 = track.times[i - 1], t1 = track.times[i], steps = Math.max(2, Math.ceil((t1 - t0) * EASE_FPS));
  const stretch = ((t1 - t0) / (times[n - 1] - times[n - 2])) * gainFor(ease, track.name);
  const prev = values.slice((n - 2) * size, (n - 1) * size), from = values.slice((n - 1) * size), to = [...track.values.slice(i * size, (i + 1) * size)];
  if (size === 4) {
    const q0 = new THREE.Quaternion().fromArray(from);
    const carried = rotationVector(new THREE.Quaternion().fromArray(prev).invert().multiply(q0)).multiplyScalar(stretch);
    const travel = rotationVector(q0.clone().invert().multiply(new THREE.Quaternion().fromArray(to)));
    for (let s = 1; s < steps; s++) {
      const u = s / steps, r = new THREE.Vector3(...['x', 'y', 'z'].map((a) => settle(u, carried[a], travel[a])));
      times.push(t0 + (t1 - t0) * u);
      values.push(...q0.clone().multiply(fromRotationVector(r)).toArray());
    }
  } else {
    for (let s = 1; s < steps; s++) {
      const u = s / steps;
      times.push(t0 + (t1 - t0) * u);
      values.push(...from.map((v, k) => v + settle(u, (v - prev[k]) * stretch, to[k] - v)));
    }
  }
}

/**
 * makeClip plus eased timing. A key is [t, pose, easing], where `easing` shapes the segment that ARRIVES at that key
 * (default linear). In-between keys are sampled from makeClip's own interpolation at a warped time, so they stay on the
 * same path between the authored poses; the authored keys are copied unchanged at their original times.
 */
function easedClip(rig, name, duration, keys) {
  const clip = makeClip(rig, name, duration, keys);
  for (const track of clip.tracks) {
    const size = track.getValueSize();
    const interpolant = track.createInterpolant(new Float32Array(size));
    const times = [track.times[0]];
    const values = [...track.values.slice(0, size)];
    for (let i = 1; i < keys.length; i++) {
      const ease = keys[i][2] ?? linear;
      const t0 = track.times[i - 1], t1 = track.times[i];
      if (typeof ease === 'object') pushMomentum(ease, track, i, times, values);
      else {
        const steps = ease === linear ? 1 : Math.max(2, Math.ceil((t1 - t0) * EASE_FPS));
        for (let s = 1; s < steps; s++) {
          times.push(t0 + ((t1 - t0) * s) / steps);
          values.push(...interpolant.evaluate(t0 + (t1 - t0) * ease(s / steps)));
        }
      }
      times.push(t1);
      values.push(...track.values.slice(i * size, (i + 1) * size));
    }
    if (track instanceof THREE.QuaternionKeyframeTrack) {
      const tmp = new THREE.Quaternion(), last = new THREE.Quaternion();
      for (let i = 4; i < values.length; i += 4) {
        last.fromArray(values, i - 4);
        if (tmp.fromArray(values, i).dot(last) < 0) for (let k = 0; k < 4; k++) values[i + k] *= -1;
      }
    }
    track.times = new Float32Array(times);
    track.values = new Float32Array(values);
  }
  return clip;
}

/** Fails the build rather than exporting a NaN / Infinity keyframe. */
function assertFinite(clip) {
  for (const track of clip.tracks) {
    if (!track.times.every(Number.isFinite) || !track.values.every(Number.isFinite)) throw new Error(`${clip.name}: non-finite keyframe in ${track.name}`);
  }
  return clip;
}

/** n samples of fn(phase) over one loop; the last key repeats the first so the clip loops seamlessly. */
const cycle = (n, fn) => Array.from({ length: n + 1 }, (_, i) => [i / n, fn((i / n) * Math.PI * 2)]);
const deg = (r) => (r * 180) / Math.PI;
/**
 * Sword-arm solver. Returns RUA / RLA so the forearm (= blade) points at `yaw` degrees toward +X from straight
 * ahead and `elev` degrees above horizontal, in the chest's frame; `upper` is the upper-arm swing (x- = forward).
 * Solves  d = Rx(upper) * Ry(yaw') * Rx(elbow) * (0,0,1)  for the arm's twist yaw' and the elbow flex.
 */
function aim(upper, yaw, elev, roll = -6) {
  const a = rad(upper), e = rad(elev), w = rad(yaw);
  const d = [Math.cos(e) * Math.sin(w), Math.sin(e), Math.cos(e) * Math.cos(w)];
  const u = [d[0], d[1] * Math.cos(a) + d[2] * Math.sin(a), -d[1] * Math.sin(a) + d[2] * Math.cos(a)];
  let twist = deg(Math.atan2(u[0], u[2])), elbow = deg(-Math.asin(clamp(u[1], -1, 1)));
  // A target past a straight elbow (torso leaning back) would otherwise roll the upper arm ~180 degrees to reach it.
  // Take the other solution for the SAME forearm direction: upper arm stays put, elbow goes past 90.
  if (u[2] < 0 && u[1] < 0) { twist = deg(Math.atan2(-u[0], -u[2])); elbow = 180 - elbow; }
  return { RUA: [upper, twist, roll], RLA: [elbow, 0, 0] };
}

// ===================================================================================================================
// PLAYER
// ===================================================================================================================
const PLAYER = {
  hips: 0.95, spine: 1.08, chest: 1.28, neck: 1.52, head: 1.6, shX: 0.27, shY: 1.46, elY: 1.2, fore: 0.25,
  legX: 0.11, hipJ: 0.93, knee: 0.52, ankle: 0.1, cape1: [0, 1.46, -0.13], cape2: [0, 1.05, -0.17],
  wristTilt: 0, // blade runs straight along the forearm, so a level forearm means a level blade
};

function buildPlayer() {
  const rig = buildRig(humanoidBones(PLAYER), PLAYER.wristTilt);
  const mats = new Map();
  const kit = new Kit(rig, mats);
  kit.material('Armor', { color: 0x3b414d, metalness: 0.85, roughness: 0.42 });
  kit.material('Trim', { color: 0x9a7a35, metalness: 0.8, roughness: 0.38 });
  kit.material('Leather', { color: 0x2a1c14, roughness: 0.85 });
  kit.material('Cloth', { color: 0x4a1218, roughness: 0.95, side: THREE.DoubleSide });
  kit.material('Visor', { color: 0x08080a, roughness: 0.4, metalness: 0.3 });
  kit.material('Glow', { color: 0xff8a3a, emissive: 0xff7a1a, emissiveIntensity: 2.2, roughness: 0.5 });

  // pelvis, belt, tassets
  kit.add('Armor', box(0.36, 0.18, 0.24, [0, 0.95, 0], undefined, 0.03), 'Hips');
  kit.add('Leather', box(0.38, 0.05, 0.26, [0, 1.04, 0], undefined, 0.01), 'Hips');
  kit.add('Trim', box(0.07, 0.06, 0.03, [0, 1.04, 0.135], undefined, 0.01), 'Hips');
  kit.add('Armor', box(0.16, 0.24, 0.03, [0, 0.84, 0.125], undefined, 0.01), 'Hips');
  kit.add('Armor', box(0.16, 0.24, 0.03, [0, 0.84, -0.125], undefined, 0.01), 'Hips');
  kit.add('Cloth', box(0.13, 0.3, 0.012, [0, 0.76, 0.145]), 'Hips');
  kit.add('Armor', box(0.03, 0.22, 0.17, [0.19, 0.84, 0], undefined, 0.01), 'LeftUpperLeg');
  kit.add('Armor', box(0.03, 0.22, 0.17, [-0.19, 0.84, 0], undefined, 0.01), 'RightUpperLeg');
  // waist and chest
  kit.add('Leather', tube([0, 1.06, 0], [0, 1.28, 0], 0.14, 0.15), 'Spine');
  [1.12, 1.17, 1.22].forEach((y, i) => kit.add('Armor', box(0.34 + i * 0.03, 0.05, 0.23, [0, y, 0], undefined, 0.012), 'Spine'));
  kit.add('Armor', box(0.44, 0.32, 0.27, [0, 1.36, 0], undefined, 0.05), 'Chest');
  kit.add('Trim', box(0.05, 0.3, 0.05, [0, 1.36, 0.145], undefined, 0.01), 'Chest');
  kit.add('Armor', box(0.4, 0.3, 0.05, [0, 1.36, -0.14], undefined, 0.02), 'Chest');
  kit.add('Armor', tube([0, 1.49, 0], [0, 1.58, 0], 0.14, 0.09), 'Chest');
  // pauldrons, arms
  for (const [side, s] of [['Left', 1], ['Right', -1]]) {
    const ua = `${side}UpperArm`, la = `${side}LowerArm`, hand = `${side}Hand`;
    kit.add('Armor', ball(0.125, [s * 0.31, 1.5, 0], [1.25, 0.8, 1.2]), ua);
    kit.add('Trim', box(0.2, 0.025, 0.2, [s * 0.31, 1.455, 0], undefined, 0.01), ua);
    kit.add('Trim', cone(0.03, 0.1, [s * 0.33, 1.6, 0], [0, 0, -s * 0.3]), ua);
    kit.add('Armor', tube([s * 0.27, 1.46, 0], [s * 0.27, 1.2, 0], 0.065, 0.055), ua);
    kit.add('Trim', ball(0.062, [s * 0.27, 1.2, 0]), la);
  }
  kit.add('Armor', tube([0.27, 1.2, 0], [0.27, 0.97, 0], 0.058, 0.05), 'LeftLowerArm');
  kit.add('Armor', box(0.1, 0.12, 0.08, [0.27, 0.9, 0], undefined, 0.02), 'LeftHand');
  kit.add('Armor', tube([-0.27, 1.2, 0], [-0.27, 1.2, 0.23], 0.058, 0.05), 'RightLowerArm');
  kit.add('Armor', box(0.09, 0.09, 0.12, [-0.27, 1.2, 0.29], undefined, 0.02), 'RightHand');
  // legs
  for (const [side, s] of [['Left', 1], ['Right', -1]]) {
    const x = s * 0.11;
    kit.add('Leather', tube([x, 0.93, 0], [x, 0.53, 0], 0.085, 0.07), `${side}UpperLeg`);
    kit.add('Armor', box(0.12, 0.3, 0.025, [x, 0.75, 0.085], undefined, 0.01), `${side}UpperLeg`);
    kit.add('Trim', ball(0.075, [x, 0.52, 0.01]), `${side}LowerLeg`);
    kit.add('Armor', tube([x, 0.52, 0], [x, 0.14, 0], 0.07, 0.052), `${side}LowerLeg`);
    kit.add('Armor', ball(0.05, [x, 0.1, 0]), `${side}Foot`);
    kit.add('Leather', box(0.12, 0.1, 0.26, [x, 0.05, 0.05], undefined, 0.03), `${side}Foot`);
    kit.add('Armor', box(0.11, 0.05, 0.1, [x, 0.045, 0.2], undefined, 0.015), `${side}Foot`);
  }
  // head
  kit.add('Armor', tube([0, 1.5, 0], [0, 1.6, 0], 0.05, 0.05), 'Neck');
  kit.add('Armor', ball(0.125, [0, 1.67, 0], [1, 1.12, 1.08]), 'Head');
  kit.add('Armor', box(0.2, 0.09, 0.2, [0, 1.6, 0.02], undefined, 0.03), 'Head');
  kit.add('Visor', box(0.2, 0.07, 0.03, [0, 1.66, 0.115], undefined, 0.01), 'Head');
  kit.add('Glow', box(0.15, 0.012, 0.01, [0, 1.665, 0.134]), 'Head');
  for (const s of [1, -1]) kit.add('Armor', box(0.03, 0.1, 0.12, [s * 0.115, 1.63, 0.03], undefined, 0.01), 'Head');
  for (let i = 0; i < 7; i++) {
    const z = 0.08 - i * 0.034, h = 0.05 + 0.035 * Math.sin((i / 6) * Math.PI) + (i > 4 ? 0.02 : 0);
    kit.add('Cloth', box(0.026, h, 0.05, [0, 1.775 + h / 2 - 0.02 - i * 0.006, z]), 'Head');
  }
  // cape
  kit.addWeighted('Cloth', capeGeometry({ top: { y: 1.47, z: -0.15, w: 0.36 }, bottom: { y: 0.62, z: -0.3, w: 0.52 }, ragged: 0.06, seed: 3 }),
    capeWeights(PLAYER.cape1[1], PLAYER.cape2[1]));

  // sword: blade runs along +Z from the right hand (hand bone +Y); same 1.35 m reach SwordRig's trail anchors assume
  const hx = -PLAYER.shX, hy = PLAYER.elY, hz = PLAYER.fore;
  const S = (z, dx = 0, dy = 0) => [hx + dx, hy + dy, hz + z];
  const spin = spinAboutBlade(hx, hy);
  const cock = (g) => { g.translate(-hx, -hy, -hz); g.rotateX(-rad(PLAYER.wristTilt)); g.translate(hx, hy, hz); return g; };
  const sword = new Kit(rig, mats, (g) => cock(spin(g)));
  sword.material('Steel', { color: 0xcfd6dd, metalness: 0.9, roughness: 0.25 });
  sword.use('Trim'); sword.use('Leather'); sword.use('Armor');
  // The fist closes ~12 cm up the handle (away from the pommel); the guard and blade stay where SwordRig's trail expects.
  sword.add('Trim', ball(0.037, S(-0.13)), 'RightHand');
  sword.add('Leather', tube(S(-0.11), S(0.22), 0.022, 0.022, 8), 'RightHand');
  for (const z of [-0.06, 0.0, 0.06, 0.12, 0.18]) sword.add('Trim', tube(S(z - 0.007), S(z + 0.007), 0.027, 0.027, 8), 'RightHand');
  // Compact arming sword: ruler-straight edges, 1.03 m blade (tip 1.30 m from the hand), wide enough to read from behind.
  sword.add('Trim', box(0.32, 0.05, 0.055, S(0.245), undefined, 0.012), 'RightHand');
  sword.add('Trim', box(0.06, 0.08, 0.07, S(0.245), undefined, 0.015), 'RightHand');
  sword.add('Steel', blade([[-0.052, 0], [0.052, 0], [0.049, 0.84], [0, 1.03], [-0.049, 0.84]], 0.026, S(0.27)), 'RightHand');
  sword.add('Armor', box(0.014, 0.03, 0.66, S(0.64), undefined, 0.004), 'RightHand');

  const scene = new THREE.Scene();
  scene.name = 'Player';
  scene.add(rig.armature, kit.build('Body'), sword.build('Sword'));
  return { scene, rig, animations: playerClips(rig) };
}

function playerClips(rig) {
  // Relaxed low guard (Dark Souls style): the right arm hangs by the side with a ~25 deg elbow bend, fist at hip height,
  // and the wrist flexed ~85 deg so the sword points forward and 25 deg above horizontal. Left arm hangs relaxed too.
  // Staggered feet (left forward) with a slight crouch.
  const GUARD = [-14, 0, 25, -4, false, 85, 0]; // upper, yaw, blade elevation, roll, raw, wrist, bladeRoll
  const LEAD = { LUA: [-10, 0, 4], LLA: [-22, 0, 0] };
  const IDLE = {
    SP: [5, 0, 0], CH: [3, 0, 0], HD: [-5, 0, 0], hy: -0.01, sword: GUARD, ...LEAD,
    LUL: [-12, 0, 3], LLL: [14, 0, 0], RUL: [8, 0, -3], RLL: [14, 0, 0],
  };
  const P = (o) => ({ ...IDLE, ...o });
  // Exactly what Idle shows at phase 0. Action clips start and end on this so nothing pops.
  const REST = P({ LUA: [-10, 0, 2] });
  const clips = [];

  clips.push(makeClip(rig, 'Idle', 2.2, cycle(24, (f) => {
    const b = Math.sin(f);
    return P({ hy: -0.01 + b * 0.006, SP: [5 + b * 1.4, 0, 0], CH: [3 + b * 1.2, 0, 0], HD: [-5 - b * 1.2, 0, 0],
      LUA: [LEAD.LUA[0] + b * 1.5, 0, 2], sword: [GUARD[0] + b * 1.2, GUARD[1], GUARD[2] + b, GUARD[3], false, GUARD[5]] });
  })));

  const gait = (A, K, lean, arm, bob, elbow) => (f) => {
    const kl = K * Math.max(0, -Math.sin(f)), kr = K * Math.max(0, Math.sin(f));
    return P({
      hy: -bob * Math.cos(2 * f),
      SP: [5 + lean, -4 * Math.cos(f), 0], CH: [3 + lean * 0.5, -3 * Math.cos(f), 0], HD: [-5 - lean * 0.8, 0, 0],
      LUL: [-A * Math.cos(f), 0, 2], LLL: [kl + 4, 0, 0],
      RUL: [A * Math.cos(f), 0, -2], RLL: [kr + 4, 0, 0],
      LUA: [LEAD.LUA[0] + arm * Math.cos(f), 0, 2], LLA: [LEAD.LLA[0] - elbow * 0.5, 0, 0],
      sword: [GUARD[0] - arm * 0.15 * Math.cos(f), GUARD[1], GUARD[2] - elbow * 0.1, GUARD[3], false, GUARD[5]],
    });
  };
  clips.push(makeClip(rig, 'Walk', 1.0, cycle(24, gait(26, 40, 4, 22, 0.02, 4))));
  clips.push(makeClip(rig, 'Run', 0.7, cycle(24, gait(45, 85, 16, 42, 0.05, 40))));

  // Roll: tucked, sword held sideways so it spins around its own axis instead of through the floor.
  // The sword is longer than the clearance under a tumbling body, so it cannot lie front-to-back. It is laid across the
  // body along the roll axis, centred over it, with explicit arm angles (no `sword` solver).
  const ACROSS = { sword: undefined, RUA: [1, -12, -85], RLA: [-2, 0, 0], RH: [-95, 0, -1] };
  const HALFWAY = { sword: undefined, RUA: [8, 10, -33], RLA: [11, 0, 0], RH: [-71, 0, 9] }; // between guard and ACROSS
  const TUCK = P({ SP: [38, 0, 0], CH: [28, 0, 0], NK: [10, 0, 0], HD: [8, 0, 0], LUL: [-95, 0, 4], LLL: [115, 0, 0], RUL: [-95, 0, -4], RLL: [115, 0, 0],
    LUA: [-60, 0, 25], LLA: [-70, 0, 0], ...ACROSS });
  clips.push(easedClip(rig, 'Dodge_Roll', 0.55, [
    [0, REST],
    [0.1, P({ SP: [20, 0, 0], H: [8, 0, 0], hy: -0.3, LUL: [-50, 0, 0], LLL: [60, 0, 0], RUL: [-50, 0, 0], RLL: [60, 0, 0], ...HALFWAY }), hermite(0, 1.5)],
    ...[[0.2, 70], [0.34, 140], [0.48, 210], [0.62, 280], [0.76, 340]].map(([t, a], i) => [t, { ...TUCK, H: [a, 0, 0], hy: -0.42 }, i === 0 ? hermite(1, 0.8) : linear]),
    [0.88, P({ SP: [25, 0, 0], H: [360, 0, 0], hy: -0.25, LUL: [-40, 0, 0], LLL: [60, 0, 0], RUL: [-40, 0, 0], RLL: [60, 0, 0], ...HALFWAY }), hermite(1.6, 0.5)],
    [1, REST, hermite(0.8, 0)],
  ]));

  clips.push(easedClip(rig, 'Backstep', 0.45, [
    [0, REST],
    [0.25, P({ hy: -0.1, H: [-6, 0, 0], SP: [-6, 0, 0], LUL: [-30, 0, 4], LLL: [50, 0, 0], RUL: [10, 0, -4], RLL: [40, 0, 0] }), easeInOut],
    [0.55, P({ hy: 0.1, H: [-10, 0, 0], SP: [-10, 0, 0], HD: [2, 0, 0], LUL: [-20, 0, 6], LLL: [40, 0, 0], RUL: [-25, 0, -6], RLL: [50, 0, 0], sword: [GUARD[0] - 6, GUARD[1], GUARD[2] - 5, GUARD[3], false, GUARD[5]] }), easeOut],
    [0.85, P({ hy: -0.06, SP: [10, 0, 0], LUL: [-25, 0, 2], LLL: [45, 0, 0], RUL: [-25, 0, -2], RLL: [45, 0, 0] }), easeFall],
    [1, REST, easeInOut],
  ]));

  // Horizontal slashes: torso twist + arm yaw. Facing +Z, the right side is -X, so a right-to-left cut ends at +X.
  const legsLunge = { LUL: [-14, 0, 2], RUL: [8, 0, -2], LLL: [14, 0, 0], RLL: [10, 0, 0] };
  const windR = P({ H: [0, -8, 0], SP: [8, -22, 0], CH: [4, -16, 0], HD: [-3, 14, 0], sword: [-40, -32, 4, -6, false, 0, 90], LUA: [-5, 0, 30], hy: -0.04, ...legsLunge });
  const cutL = P({ H: [0, 12, 0], SP: [14, 22, 0], CH: [8, 18, 0], HD: [-3, -16, 0], sword: [-44, 28, 0, -6, false, 0, 90], LUA: [-5, 0, 40], hy: -0.07, LUL: [12, 0, 2], RUL: [-18, 0, -2], LLL: [10, 0, 0], RLL: [18, 0, 0] });
  const followL = { ...cutL, sword: [-40, 44, 4, -6, false, 0, 90], SP: [16, 28, 0] };
  const windL = P({ H: [0, 10, 0], SP: [8, 24, 0], CH: [4, 18, 0], HD: [-3, -14, 0], sword: [-40, 34, 4, -6, false, 0, 90], LUA: [-5, 0, 40], hy: -0.04, ...legsLunge });
  const cutR = P({ H: [0, -10, 0], SP: [14, -20, 0], CH: [8, -16, 0], HD: [-3, 14, 0], sword: [-44, -30, 0, -6, false, 0, 90], LUA: [-5, 0, 30], hy: -0.07, LUL: [-18, 0, 2], RUL: [12, 0, -2], LLL: [18, 0, 0], RLL: [10, 0, 0] });
  const followR = { ...cutR, sword: [-40, -46, 4, -6, false, 0, 90], SP: [16, -26, 0] };
  clips.push(easedClip(rig, 'Light_Attack_1', 0.6, [
    [0, REST], [0.16, windR, easeInOut], [0.3, cutL, easeSwing], [0.55, followL, momentum()], [0.8, P({ SP: [6, 6, 0] }), carryOut], [1, REST, carryIn],
  ]));
  clips.push(easedClip(rig, 'Light_Attack_2', 0.62, [
    [0, REST], [0.16, windL, easeInOut], [0.3, cutR, easeSwing], [0.55, followR, momentum()], [0.8, P({ SP: [6, -6, 0] }), carryOut], [1, REST, carryIn],
  ]));

  const chopUp = P({ SP: [-10, -8, 0], CH: [-8, -6, 0], HD: [-6, 0, 0], sword: [-130, 0, 78], LUA: [-70, 0, 30], LLA: [-30, 0, 0], H: [-4, 0, 0], hy: 0.02, LUL: [-10, 0, 0], RUL: [12, 0, 0] });
  const chopDown = P({ SP: [34, 0, 0], CH: [20, 0, 0], HD: [8, 0, 0], sword: [-30, 0, -22], LUA: [-20, 0, 22], LLA: [-50, 0, 0], H: [8, 0, 0], hy: -0.16, LUL: [-46, 0, 2], LLL: [50, 0, 0], RUL: [22, 0, -2], RLL: [26, 0, 0] });
  clips.push(easedClip(rig, 'Light_Attack_3', 0.9, [
    [0, REST], [0.18, chopUp, easeInOut], [0.34, chopDown, easeChop], [0.56, { ...chopDown, SP: [28, 0, 0] }, momentum({ blade: 0.5 })], [0.8, P({ SP: [8, 0, 0] }), carryOut], [1, REST, carryIn],
  ]));
  const heavyDown = { ...chopDown, SP: [40, 0, 0], CH: [24, 0, 0], sword: [-28, 0, -26], hy: -0.24, H: [10, 0, 0], LUL: [-56, 0, 2], LLL: [60, 0, 0] };
  clips.push(easedClip(rig, 'Heavy_Attack', 1.1, [
    [0, REST],
    [0.22, P({ SP: [-6, -8, 0], sword: [-80, -4, 36], H: [-2, 0, 0], hy: -0.05, LUL: [-12, 0, 0], LLL: [20, 0, 0], RUL: [10, 0, 0], RLL: [20, 0, 0] }), hermite(0, 1)],
    [0.4, { ...chopUp, SP: [-16, -10, 0], sword: [-150, 0, 70], hy: 0.06, H: [-8, 0, 0] }, hermite(1.2, 0)],
    [0.52, heavyDown, easeChop],
    [0.7, { ...heavyDown, SP: [42, 0, 0], sword: [-26, 0, -30], hy: -0.26 }, momentum({ blade: 0.3, torso: 0.2 })],
    [0.87, P({ SP: [14, 0, 0], sword: [-28, 4, -10], hy: -0.1, LUL: [-24, 0, 2], LLL: [30, 0, 0] }), hermite(0, 1)],
    [1, REST, hermite(1, 0)],
  ]));

  const drinkLeft = { LUA: [-85, 0, -26], LLA: [-125, 0, 0], HD: [-26, 0, 0], SP: [-8, 0, 0], hy: -0.02 };
  clips.push(easedClip(rig, 'Drink', 1.1, [
    [0, REST],
    [0.3, P({ LUA: [-70, 0, -18], LLA: [-105, 0, 0], HD: [-14, 0, 0], SP: [-4, 0, 0], hy: -0.02 }), hermite(0, 0.6)],
    [0.5, P(drinkLeft), hermite(1.4, 0)], [0.78, P(drinkLeft)], [1, REST, easeInOut],
  ]));

  const flail = aim(-10, 24, 14);
  clips.push(easedClip(rig, 'Hit_Reaction', 0.4, [
    [0, REST],
    [0.22, P({ SP: [-14, 8, 0], CH: [-10, 6, 0], HD: [-20, 10, 0], H: [-6, 0, 0], hy: -0.03, LUA: [20, 0, 20], sword: undefined, ...flail, LUL: [-14, 0, 2], RUL: [14, 0, -2], LLL: [14, 0, 0] }), easeOut],
    [0.6, P({ SP: [8, 0, 0], HD: [4, 0, 0], hy: -0.02 }), easeInOut], [1, REST, easeInOut],
  ]));
  const hunch = (n) => P({ SP: [n, 0, 0], CH: [n * 0.6, 0, 0], HD: [n * 0.45, 0, 0], H: [6, 0, 0], hy: -0.22, LUA: [5, 0, 14], LLA: [-20, 0, 0], sword: [14, 6, -30], LUL: [-44, 0, 2], LLL: [60, 0, 0], RUL: [-24, 0, -2], RLL: [40, 0, 0] });
  clips.push(easedClip(rig, 'Stagger', 0.9, [
    [0, REST],
    [0.12, P({ SP: [-18, 10, 0], CH: [-12, 8, 0], HD: [-26, 10, 0], H: [-8, 0, 0], hy: -0.04, LUA: [30, 0, 30], sword: [10, 30, 20], LUL: [-16, 0, 2], RUL: [16, 0, -2], LLL: [20, 0, 0] }), easeOut],
    [0.32, hunch(38), easeFall], [0.72, hunch(34), easeInOut], [1, REST, easeInOut],
  ]));

  const lying = (z) => ({ H: [-90, 0, 0], hy: -0.64, SP: [0, 0, 0], CH: [0, 0, 0], HD: [0, 0, 0], LUL: [0, 0, z], LLL: [4, 0, 0], RUL: [0, 0, -z], RLL: [4, 0, 0], LUA: [0, 0, 40], LLA: [0, 0, 0], sword: [0, 0, -90, -40, true] });
  clips.push(easedClip(rig, 'Death', 1.8, [
    [0, REST],
    [0.14, P({ SP: [-16, 6, 0], CH: [-10, 0, 0], HD: [-22, 0, 0], H: [-6, 0, 0], hy: -0.03, LUA: [30, 0, 30], sword: [14, 20, 30, -30] }), easeOut],
    [0.34, P({ SP: [8, 0, 0], HD: [10, 0, 0], H: [4, 0, 0], hy: -0.36, LUL: [-30, 0, 4], LLL: [110, 0, 0], RUL: [-80, 0, -6], RLL: [100, 0, 0], LUA: [10, 0, 30], sword: [18, 10, -25, -24] }), easeFall],
    [0.6, P({ SP: [4, 0, 0], HD: [-10, 0, 0], H: [-48, 0, 0], hy: -0.54, LUL: [-30, 0, 4], LLL: [70, 0, 0], RUL: [-50, 0, -6], RLL: [60, 0, 0], LUA: [22, 0, 40], sword: [10, 0, -45, -35] }), easeInOut],
    [0.82, lying(4), easeIn], [0.9, { ...lying(4), H: [-86, 0, 0], hy: -0.62 }, easeOut], [1, lying(5), easeInOut],
  ]));
  return clips.map(assertFinite);
}

// ===================================================================================================================
// BOSS
// ===================================================================================================================
const BOSS = {
  hips: 1.25, spine: 1.42, chest: 1.72, neck: 2.05, head: 2.12, shX: 0.58, shY: 1.98, elY: 1.52, fore: 0.42,
  legX: 0.2, hipJ: 1.22, knee: 0.68, ankle: 0.14, cape1: [0, 2.0, -0.2], cape2: [0, 1.45, -0.27],
  wristTilt: 0,
};

function buildBoss() {
  const rig = buildRig(humanoidBones(BOSS), BOSS.wristTilt);
  const mats = new Map();
  const kit = new Kit(rig, mats);
  kit.material('Armor', { color: 0x23262e, metalness: 0.75, roughness: 0.5 });
  kit.material('Plate', { color: 0x3a3e49, metalness: 0.8, roughness: 0.42 });
  kit.material('Trim', { color: 0x7a4a20, metalness: 0.7, roughness: 0.5 });
  kit.material('Bone', { color: 0xd8cfba, roughness: 0.6 });
  kit.material('Cloth', { color: 0x1c1618, roughness: 0.95, side: THREE.DoubleSide });
  kit.material('Leather', { color: 0x2a1c14, roughness: 0.85 });
  kit.material('Glow', { color: 0xff6a1a, emissive: 0xff4a0a, emissiveIntensity: 3, roughness: 0.5 });

  // pelvis / belt / tassets
  kit.add('Armor', box(0.62, 0.3, 0.4, [0, 1.25, 0], undefined, 0.05), 'Hips');
  kit.add('Leather', box(0.66, 0.09, 0.44, [0, 1.4, 0], undefined, 0.02), 'Hips');
  kit.add('Bone', ball(0.07, [0, 1.4, 0.23]), 'Hips');
  for (const s of [1, -1]) {
    kit.add('Armor', box(0.22, 0.42, 0.05, [s * 0.15, 1.02, 0.22], undefined, 0.015), 'Hips');
    kit.add('Armor', box(0.22, 0.42, 0.05, [s * 0.15, 1.02, -0.22], undefined, 0.015), 'Hips');
    kit.add('Plate', box(0.05, 0.38, 0.28, [s * 0.33, 1.05, 0], undefined, 0.015), s > 0 ? 'LeftUpperLeg' : 'RightUpperLeg');
  }
  // waist / chest
  kit.add('Leather', tube([0, 1.38, 0], [0, 1.74, 0], 0.22, 0.28), 'Spine');
  [1.5, 1.58, 1.66].forEach((y, i) => kit.add('Armor', box(0.52 + i * 0.05, 0.07, 0.36, [0, y, 0], undefined, 0.02), 'Spine'));
  kit.add('Armor', box(0.9, 0.55, 0.5, [0, 1.95, 0], undefined, 0.08), 'Chest');
  kit.add('Plate', box(0.78, 0.18, 0.46, [0, 2.2, 0], undefined, 0.05), 'Chest');
  kit.add('Trim', ring(0.14, 0.03, [0, 1.95, 0.26]), 'Chest');
  kit.add('Glow', ball(0.085, [0, 1.95, 0.255]), 'Chest');
  kit.add('Plate', box(0.8, 0.5, 0.1, [0, 1.95, -0.27], undefined, 0.03), 'Chest');
  [1.8, 2.0, 2.2].forEach((y) => kit.add('Bone', cone(0.04, 0.2, [0, y, -0.38], [-Math.PI / 2, 0, 0]), 'Chest'));
  kit.add('Plate', tube([0, 2.14, 0], [0, 2.32, 0], 0.3, 0.2), 'Chest');
  // arms and pauldrons
  for (const [side, s] of [['Left', 1], ['Right', -1]]) {
    const ua = `${side}UpperArm`, la = `${side}LowerArm`;
    kit.add('Plate', ball(0.27, [s * 0.72, 2.1, 0], [1.2, 0.75, 1.15]), ua);
    kit.add('Armor', box(0.46, 0.05, 0.42, [s * 0.74, 1.99, 0], [0, 0, -s * 0.2], 0.02), ua);
    for (const [dx, dz, tilt] of [[0, 0, 0.1], [0.12, 0.12, 0.45], [0.12, -0.12, 0.45]]) {
      kit.add('Bone', cone(0.05, 0.3, [s * (0.72 + dx), 2.3, dz], [dz * 2, 0, -s * tilt]), ua);
    }
    kit.add('Armor', tube([s * 0.58, 1.98, 0], [s * 0.58, 1.52, 0], 0.12, 0.1), ua);
    kit.add('Trim', ball(0.11, [s * 0.58, 1.52, 0]), la);
  }
  kit.add('Armor', tube([0.58, 1.52, 0], [0.58, 1.14, 0], 0.11, 0.09), 'LeftLowerArm');
  kit.add('Plate', box(0.16, 0.2, 0.16, [0.58, 1.02, 0], undefined, 0.03), 'LeftHand');
  kit.add('Armor', tube([-0.58, 1.52, 0], [-0.58, 1.52, 0.4], 0.11, 0.09), 'RightLowerArm');
  kit.add('Plate', box(0.17, 0.17, 0.16, [-0.58, 1.52, 0.46], undefined, 0.03), 'RightHand');
  // legs
  for (const [side, s] of [['Left', 1], ['Right', -1]]) {
    const x = s * 0.2;
    kit.add('Armor', tube([x, 1.22, 0], [x, 0.7, 0], 0.15, 0.12), `${side}UpperLeg`);
    kit.add('Trim', ball(0.13, [x, 0.68, 0.02]), `${side}LowerLeg`);
    kit.add('Bone', cone(0.05, 0.16, [x, 0.68, 0.16], [Math.PI / 2, 0, 0]), `${side}LowerLeg`);
    kit.add('Armor', tube([x, 0.68, 0], [x, 0.2, 0], 0.12, 0.09), `${side}LowerLeg`);
    kit.add('Armor', ball(0.08, [x, 0.14, 0]), `${side}Foot`);
    kit.add('Plate', box(0.2, 0.16, 0.42, [x, 0.08, 0.08], undefined, 0.04), `${side}Foot`);
  }
  // horned helm
  kit.add('Armor', tube([0, 2.02, 0], [0, 2.14, 0], 0.09, 0.09), 'Neck');
  kit.add('Armor', ball(0.17, [0, 2.24, 0], [1, 1.1, 1.1]), 'Head');
  kit.add('Plate', box(0.26, 0.2, 0.06, [0, 2.2, 0.16], undefined, 0.02), 'Head');
  for (const s of [1, -1]) {
    kit.add('Glow', box(0.07, 0.022, 0.02, [s * 0.06, 2.24, 0.195]), 'Head');
    kit.add('Bone', tube([s * 0.13, 2.31, 0], [s * 0.33, 2.44, 0.0], 0.055, 0.04), 'Head');
    kit.add('Bone', tube([s * 0.33, 2.44, 0], [s * 0.37, 2.62, 0.05], 0.04, 0.008), 'Head');
    kit.add('Bone', cone(0.025, 0.12, [s * 0.1, 2.1, 0.16], [Math.PI, 0, s * 0.3]), 'Head');
  }
  kit.add('Armor', box(0.03, 0.14, 0.3, [0, 2.46, -0.02], undefined, 0.01), 'Head');
  // tattered cloak
  kit.addWeighted('Cloth', capeGeometry({ top: { y: 2.1, z: -0.3, w: 0.8 }, bottom: { y: 0.55, z: -0.42, w: 1.1 }, ragged: 0.35, seed: 11 }),
    capeWeights(BOSS.cape1[1], BOSS.cape2[1]));

  // greatsword
  // The fist closes high on the handle (0.22 m up from the pommel, just below the guard) for a balanced, controlled hold.
  const GRIP = 0.22;
  const hx = -BOSS.shX, hy = BOSS.elY, hz = BOSS.fore;
  const S = (z, dx = 0, dy = 0) => [hx + dx, hy + dy, hz + z - GRIP];
  const sword = new Kit(rig, mats, spinAboutBlade(hx, hy));
  sword.material('Steel', { color: 0x8a8f99, metalness: 0.9, roughness: 0.3 });
  sword.use('Trim'); sword.use('Leather'); sword.use('Glow'); sword.use('Armor');
  sword.add('Trim', ball(0.06, S(-0.03)), 'RightHand');
  sword.add('Leather', tube(S(0), S(0.34), 0.035, 0.035, 8), 'RightHand');
  sword.add('Trim', box(0.62, 0.07, 0.09, S(0.37), undefined, 0.02), 'RightHand');
  for (const s of [1, -1]) sword.add('Trim', cone(0.04, 0.14, S(0.37, s * 0.34), [0, 0, -s * Math.PI / 2]), 'RightHand');
  sword.add('Steel', blade([[-0.1, 0], [0.1, 0], [0.095, 1.55], [0, 1.85], [-0.095, 1.55]], 0.035, S(0.43)), 'RightHand');
  sword.add('Glow', box(0.03, 0.045, 1.2, S(1.25), undefined, 0.01), 'RightHand');
  sword.add('Armor', box(0.02, 0.05, 1.3, S(1.3, 0.07), undefined, 0.005), 'RightHand');

  const scene = new THREE.Scene();
  scene.name = 'Boss';
  scene.add(rig.armature, kit.build('Body'), sword.build('Greatsword'));
  return { scene, rig, animations: bossClips(rig) };
}

function bossClips(rig) {
  // Relaxed low carry (scaled from the knight): right arm hangs by its side with a ~25 deg elbow bend, fist at hip height,
  // wrist flexed so the greatsword points forward and 20 deg above horizontal, a little outward (never across the torso).
  // The tip rides ~1.9 m high - well clear of the floor. Left arm hangs relaxed.
  const CARRY = [-12, -8, 20, -8, false, 82, 0]; // upper, yaw, blade elevation, roll, raw, wrist, bladeRoll
  const IDLE = {
    SP: [4, 0, 0], CH: [3, 0, 0], HD: [-2, 0, 0], sword: CARRY,
    LUA: [-8, 0, 8], LLA: [-22, 0, 0],
    RUL: [-3, 0, -3], RLL: [6, 0, 0], LUL: [4, 0, 3], LLL: [8, 0, 0],
  };
  const P = (o) => ({ ...IDLE, ...o });
  const REST = P({}); // exactly what Idle shows at phase 0
  const clips = [];

  clips.push(makeClip(rig, 'Idle', 2.6, cycle(24, (f) => {
    const b = Math.sin(f);
    return P({ hy: b * 0.01, SP: [4 + b * 1.6, 0, 0], CH: [3 + b * 1.4, 0, 0], HD: [-2 - b, 0, 0], sword: [CARRY[0] + b * 1.2, CARRY[1], CARRY[2] + b * 0.8, CARRY[3], false, CARRY[5]], LUA: [-8 + b * 1.2, 0, 8] });
  })));
  clips.push(makeClip(rig, 'Walk', 1.1, cycle(24, (f) => {
    const kl = 34 * Math.max(0, -Math.sin(f)), kr = 34 * Math.max(0, Math.sin(f));
    return P({
      hy: -0.035 * Math.cos(2 * f), SP: [8, -6 * Math.cos(f), 0], CH: [4, -5 * Math.cos(f), 0], HD: [-6, 0, 0],
      LUL: [-24 * Math.cos(f), 0, 3], LLL: [kl + 6, 0, 0], RUL: [24 * Math.cos(f), 0, -3], RLL: [kr + 6, 0, 0],
      LUA: [-8 + 18 * Math.cos(f), 0, 8], sword: [CARRY[0] - 4 * Math.cos(f), CARRY[1], CARRY[2] + 2 * Math.sin(2 * f), CARRY[3], false, CARRY[5]],
    });
  })));
  clips.push(makeClip(rig, 'Strafe', 1.2, cycle(24, (f) => P({
    hy: -0.03 * Math.cos(2 * f), H: [0, -18, 0], SP: [8, 22, 0], CH: [4, 8, 0], HD: [-4, -24, 0],
    LUL: [-10, 0, 12 + 12 * Math.sin(f)], LLL: [10 + 12 * Math.max(0, Math.sin(f)), 0, 0],
    RUL: [-6, 0, -12 + 12 * Math.sin(f + Math.PI)], RLL: [10 + 12 * Math.max(0, -Math.sin(f)), 0, 0],
  }))));

  // Windup / strike / follow-through shared by Telegraph_* and Attack_* so the clips join seamlessly.
  const SWEEP = {
    wind: P({ H: [0, -12, 0], SP: [10, -36, 0], CH: [6, -24, 0], HD: [-4, 24, 0], sword: [-26, -26, -4, -6, false, 0, 90], LUA: [-30, 0, 40], hy: -0.12, LUL: [-26, 0, 6], LLL: [30, 0, 0], RUL: [16, 0, -6], RLL: [30, 0, 0] }),
    strike: P({ H: [0, 14, 0], SP: [20, 36, 0], CH: [10, 24, 0], HD: [-4, -24, 0], sword: [-30, 24, -4, -6, false, 0, 90], LUA: [-20, 0, 50], hy: -0.16, LUL: [-8, 0, 6], LLL: [24, 0, 0], RUL: [-34, 0, -6], RLL: [44, 0, 0] }),
  };
  SWEEP.follow = { ...SWEEP.strike, sword: [-26, 38, -2, -6, false, 0, 90], SP: [24, 44, 0], H: [0, 20, 0] };
  const SLAM = {
    wind: P({ H: [-4, 0, 0], SP: [-20, 0, 0], CH: [-14, 0, 0], HD: [-10, 0, 0], sword: [-150, 0, 72], LUA: [-90, 0, 24], LLA: [-30, 0, 0], hy: 0.04, LUL: [-8, 0, 3], RUL: [14, 0, -3], LLL: [14, 0, 0], RLL: [14, 0, 0] }),
    strike: P({ H: [12, 0, 0], SP: [54, 0, 0], CH: [30, 0, 0], HD: [14, 0, 0], sword: [-30, 0, -18], LUA: [-24, 0, 24], LLA: [-60, 0, 0], hy: -0.3, LUL: [-64, 0, 3], LLL: [70, 0, 0], RUL: [26, 0, -3], RLL: [30, 0, 0] }),
  };
  SLAM.follow = { ...SLAM.strike, SP: [48, 0, 0], hy: -0.32 };
  // Thrust: torso yaw + is "right shoulder forward". Wind-up coils the right shoulder BACK (left arm leads for balance);
  // the strike drives the right shoulder FORWARD so the blade (yaw countered against the torso) points dead ahead while
  // the left arm snaps back. The right leg lunges at the strike.
  const THRUST = {
    wind: P({ H: [-6, -10, 0], SP: [-10, -26, 0], CH: [-6, -18, 0], HD: [-2, 24, 0], sword: [12, 52, 2], LUA: [-30, 0, 10], LLA: [-45, 0, 0], hy: -0.14, LUL: [-26, 0, 3], LLL: [30, 0, 0], RUL: [14, 0, -3], RLL: [40, 0, 0] }),
    strike: P({ H: [8, 10, 0], SP: [28, 24, 0], CH: [18, 16, 0], HD: [-6, -22, 0], sword: [-78, -62, 2], LUA: [14, 0, 26], LLA: [-30, 0, 0], hy: -0.26, LUL: [22, 0, 3], LLL: [26, 0, 0], RUL: [-58, 0, -3], RLL: [66, 0, 0] }),
  };
  THRUST.follow = { ...THRUST.strike, SP: [34, 28, 0], hy: -0.28 };

  // Extra torso coil during the telegraph hold; the clip still ends exactly on `wind`.
  SWEEP.coil = { ...SWEEP.wind, SP: [11, -40, 0], CH: [7, -27, 0], hy: -0.145 };
  SLAM.coil = { ...SLAM.wind, SP: [-23, 0, 0], CH: [-16, 0, 0], hy: 0.015 };
  THRUST.coil = { ...THRUST.wind, SP: [-12, -30, 0], CH: [-7, -21, 0], hy: -0.165 };
  // Where every Attack_* comes to rest and where Recovery starts, so any attack hands off without a jump.
  const SPENT = P({ H: [6, 0, 0], SP: [30, 0, 0], CH: [18, 0, 0], HD: [14, 0, 0], sword: [-8, 8, -18], LUA: [-12, 0, 18], LLA: [-36, 0, 0], hy: -0.14, LUL: [-20, 0, 4], LLL: [38, 0, 0], RUL: [-10, 0, -4], RLL: [38, 0, 0] });

  for (const [label, set, duration, strikeAt, followAt, strikeEase, follow] of [
    ['Sweep', SWEEP, 0.62, 0.27, 0.57, easeSwing, momentum()],
    ['Slam', SLAM, 0.95, 0.56, 0.76, easeChop, momentum({ blade: 0.4 })],
    ['Thrust', THRUST, 0.7, 0.39, 0.62, easeSwing, momentum({ blade: 0.6 })],
  ]) {
    clips.push(easedClip(rig, `Telegraph_${label}`, 0.8, [
      [0, REST], [0.75, set.wind, easeInOut], [0.87, set.coil, easeInOut], [1, set.wind, easeInOut],
    ]));
    clips.push(easedClip(rig, `Attack_${label}`, duration, [
      [0, set.wind], [strikeAt, set.strike, strikeEase], [followAt, set.follow, follow], [1, SPENT, easeInOut],
    ]));
  }
  clips.push(easedClip(rig, 'Recovery', 1.0, [
    [0, SPENT],
    [0.25, { ...SPENT, SP: [33, 0, 0], CH: [20, 0, 0], HD: [17, 0, 0], hy: -0.16 }, easeInOut],
    [0.6, P({ SP: [26, 0, 0], CH: [16, 0, 0], HD: [12, 0, 0], sword: [-8, 8, -12], hy: -0.12, LUL: [-18, 0, 3], LLL: [24, 0, 0] }), hermite(0, 1.6)],
    [1, REST, hermite(0.6, 0)],
  ]));
  const kneel = (n) => P({ SP: [n, 0, 0], CH: [n * 0.65, 0, 0], HD: [n * 0.75, 0, 0], H: [4, 0, 0], hy: -0.5, LUA: [4, 0, 16], LLA: [-12, 0, 0], sword: [20, 6, -14], LUL: [-82, 0, 3], LLL: [96, 0, 0], RUL: [-28, 0, -3], RLL: [110, 0, 0] });
  clips.push(easedClip(rig, 'Stagger', 1.2, [
    [0, REST],
    [0.1, P({ SP: [-22, 8, 0], CH: [-14, 6, 0], HD: [-28, 8, 0], H: [-6, 0, 0], hy: -0.06, LUA: [34, 0, 30], sword: [18, 36, 10], LUL: [-16, 0, 3], RUL: [16, 0, -3], LLL: [20, 0, 0] }), easeOut],
    [0.26, kneel(40), easeFall], [0.85, kneel(38), easeInOut], [1, REST, easeInOut],
  ]));
  const prone = (z) => ({ H: [90, 0, 0], hy: -0.9, SP: [0, 0, 0], CH: [0, 0, 0], HD: [-30, 0, 0], LUL: [0, 0, z], LLL: [6, 0, 0], RUL: [0, 0, -z], RLL: [6, 0, 0], LUA: [0, 0, 26], LLA: [0, 0, 0], sword: [0, 0, 90, -26] });
  clips.push(easedClip(rig, 'Death', 2.4, [
    [0, REST],
    [0.12, P({ SP: [-24, 8, 0], CH: [-14, 0, 0], HD: [-30, 0, 0], H: [-6, 0, 0], hy: -0.06, LUA: [34, 0, 30], sword: [18, 36, 10] }), easeOut],
    [0.34, kneel(40), easeFall],
    [0.6, P({ SP: [56, 0, 0], CH: [32, 0, 0], HD: [34, 0, 0], H: [30, 0, 0], hy: -0.62, LUA: [10, 0, 20], sword: [-80, 0, 10, -16], LUL: [-90, 0, 3], LLL: [110, 0, 0], RUL: [-30, 0, -3], RLL: [120, 0, 0] }), easeInOut],
    [0.74, { ...prone(6), H: [62, 0, 0], hy: -0.78, SP: [18, 0, 0], HD: [-10, 0, 0] }, hermite(0, 1.4)],
    [0.88, prone(6), hermite(1.2, 1.6)], [0.93, { ...prone(6), H: [87, 0, 0], hy: -0.87 }, easeOut], [1, prone(7), easeInOut],
  ]));
  return clips.map(assertFinite);
}

// ===================================================================================================================
// ARENA
// ===================================================================================================================
/** World angle theta runs from +Z toward +X (so the boss spawn at (0, 0, 14) is theta = 0). */
const polar = (r, theta) => [r * Math.sin(theta), r * Math.cos(theta)];
const GRACE = [-2.5, 0.5]; // graceBase in src/main.ts

function sectorShape(r0, r1, t0, t1, steps = 8) {
  const shape = new THREE.Shape();
  const pts = [];
  for (let i = 0; i <= steps; i++) pts.push(polar(r1, t0 + ((t1 - t0) * i) / steps));
  if (r0 > 0) for (let i = steps; i >= 0; i--) pts.push(polar(r0, t0 + ((t1 - t0) * i) / steps));
  else pts.push([0, 0]);
  pts.forEach(([x, z], i) => (i === 0 ? shape.moveTo(x, -z) : shape.lineTo(x, -z))); // shape y = -world z
  shape.closePath();
  return shape;
}

/** Extrudes a shape (built with y = -z) upward so its top face sits at `top`; side/bottom reach down by `depth`. */
function slab(shape, depth, top, bevel = 0) {
  const g = new THREE.ExtrudeGeometry(shape, { depth, bevelEnabled: bevel > 0, bevelSize: bevel, bevelThickness: bevel, bevelSegments: 1, curveSegments: 10 });
  g.rotateX(-Math.PI / 2); // (x, y, z) -> (x, z, -y)
  g.translate(0, top - depth - bevel, 0);
  return g;
}

function jaggedTop(geometry, top, amount, seed) {
  const pos = geometry.getAttribute('position');
  for (let i = 0; i < pos.count; i++) {
    if (pos.getY(i) > top - 0.02) {
      const k = hash2(Math.round(pos.getX(i) * 20), Math.round(pos.getZ(i) * 20), seed);
      pos.setY(i, pos.getY(i) - k * amount);
    }
  }
  geometry.computeVertexNormals();
  return geometry;
}

function tint(geometry, [r, g, b], rnd, variance = 0.1) {
  const out = prepare(geometry);
  const count = out.getAttribute('position').count;
  const k = 1 + (rnd() - 0.5) * variance * 2;
  const colors = new Float32Array(count * 3);
  for (let i = 0; i < count; i++) {
    const y = out.getAttribute('position').getY(i);
    const shade = clamp(0.8 + y * 0.05, 0.62, 1.12) * k; // darker toward the ground
    colors.set([r * shade, g * shade, b * shade], i * 3);
  }
  out.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  return out;
}

function buildArena() {
  const rnd = seeded(20260808);
  const visual = [];
  const colliders = [];
  const STONE = { floor: [0.5, 0.48, 0.44], wall: [0.4, 0.38, 0.35], pillar: [0.46, 0.44, 0.4], ring: [0.55, 0.52, 0.47], rubble: [0.36, 0.34, 0.31] };
  const addCollider = (name, geometry) => colliders.push({ name, geometry });

  // floor: beveled slabs in concentric rings (top face at y = 0)
  const rings = [[0, 3.6, 1], [3.6, 7.2, 10], [7.2, 11.2, 16], [11.2, 15.3, 24]];
  for (const [r0, r1, count] of rings) {
    for (let i = 0; i < count; i++) {
      const gap = 0.035;
      const shape = r0 === 0
        ? (() => { const s = new THREE.Shape(); s.absarc(0, 0, r1 - gap, 0, Math.PI * 2, false); return s; })()
        : sectorShape(r0 + gap, r1 - gap, (i / count) * Math.PI * 2 + gap / r1, ((i + 1) / count) * Math.PI * 2 - gap / r1, 6);
      const top = (rnd() - 0.5) * 0.012;
      visual.push(tint(slab(shape, 0.3, top, 0.03), STONE.floor, rnd, 0.12));
    }
  }
  addCollider('col_floor', place(new THREE.CylinderGeometry(15.3, 15.3, 0.6, 64), [0, -0.3, 0]));

  // broken perimeter wall, inner radius 14 m (28 m across); breach centred on +Z where the boss waits
  const SEG = 30, STEP = (Math.PI * 2) / SEG;
  for (let i = 0; i < SEG; i++) {
    const t0 = i * STEP, t1 = (i + 1) * STEP, centre = (t0 + t1) / 2;
    const fromZ = Math.min(centre, Math.PI * 2 - centre);
    if (fromZ < STEP) continue; // the two segments flanking theta = 0 are gone
    const roll = rnd();
    const height = roll < 0.25 ? 3.4 + rnd() * 0.4 : roll < 0.7 ? 1.5 + rnd() * 1.3 : 0.6 + rnd() * 0.5;
    const shape = sectorShape(14.0, 15.2, t0 + 0.004, t1 - 0.004, 6);
    const broken = height < 3.3;
    const g = slab(shape, height + 0.3, height, 0);
    visual.push(tint(broken ? jaggedTop(g, height, 0.55, i) : g, STONE.wall, rnd, 0.12));
    addCollider(`col_wall_${i}`, slab(shape, height + 0.3, height, 0));
    // a few buttress stones at the foot of intact sections
    if (!broken && rnd() > 0.4) visual.push(tint(place(new THREE.BoxGeometry(0.9, 0.5, 0.7), [...polar(13.8, centre).reduce((a, v, k) => (k === 0 ? [v, 0.25] : [...a, v]), [])], [0, centre, 0]), STONE.wall, rnd));
  }

  // 8 weathered pillars on a 10.5 m ring
  for (let k = 0; k < 8; k++) {
    const theta = (22.5 + 45 * k) * (Math.PI / 180);
    const [x, z] = polar(10.5, theta);
    const intact = [5.2, 3.4, 5.2, 2.6, 5.0, 1.8, 4.6, 3.0][k];
    const top = intact;
    visual.push(tint(box(1.5, 0.35, 1.5, [x, 0.175, z], [0, theta, 0], 0.04), STONE.pillar, rnd));
    const shaft = place(new THREE.CylinderGeometry(0.5, 0.58, top - 0.35, 12, 4), [x, 0.35 + (top - 0.35) / 2, z]);
    const isBroken = intact < 4;
    visual.push(tint(isBroken ? jaggedTop(shaft.toNonIndexed(), top, 0.45, k) : shaft, STONE.pillar, rnd, 0.14));
    if (!isBroken) visual.push(tint(box(1.25, 0.3, 1.25, [x, top + 0.15, z], [0, theta, 0], 0.04), STONE.pillar, rnd));
    if (isBroken) { // a fallen drum at its foot
      const [fx, fz] = polar(10.5 - 1.3, theta + 0.12);
      visual.push(tint(place(new THREE.CylinderGeometry(0.46, 0.5, 0.9, 12), [fx, 0.46, fz], [0, theta, Math.PI / 2]), STONE.rubble, rnd));
    }
    addCollider(`col_pillar_${k}`, place(new THREE.CylinderGeometry(0.62, 0.62, top + 0.2, 12), [x, (top - 0.2) / 2 + 0.1, z]));
  }

  // collapsed inner wall at z = -7 (the line-of-sight demo for the dummy behind it)
  [[-8, -4.5, 1.3], [-4.5, -1.5, 3.1], [-1.5, 2, 3.5], [2, 5.5, 3.0], [5.5, 8, 1.1]].forEach(([x0, x1, h], i) => {
    const w = x1 - x0, cx = (x0 + x1) / 2;
    const g = place(new THREE.BoxGeometry(w, h + 0.3, 1.0, 6, 1, 2), [cx, (h - 0.3) / 2, -7]).toNonIndexed();
    visual.push(tint(h < 3 ? jaggedTop(g, h, 0.5, 40 + i) : g, STONE.wall, rnd, 0.12));
    addCollider(`col_innerwall_${i}`, place(new THREE.BoxGeometry(w, h + 0.3, 1.0), [cx, (h - 0.3) / 2, -7]));
  });

  // stone ring around the Site of Grace
  for (let i = 0; i < 12; i++) {
    const step = (Math.PI * 2) / 12;
    const g = slab(sectorShape(1.2, 1.75, i * step + 0.05, (i + 1) * step - 0.05, 4), 0.35, 0.34, 0.03);
    visual.push(tint(place(g, [GRACE[0], 0, GRACE[1]]), STONE.ring, rnd, 0.1));
  }
  const ringShape = new THREE.Shape();
  ringShape.absarc(0, 0, 1.75, 0, Math.PI * 2, false);
  const hole = new THREE.Path();
  hole.absarc(0, 0, 1.2, 0, Math.PI * 2, true);
  ringShape.holes.push(hole);
  addCollider('col_grace_ring', place(slab(ringShape, 0.35, 0.34, 0), [GRACE[0], 0, GRACE[1]]));

  // rubble, thickest around the breach and the wall foot
  for (let i = 0; i < 70; i++) {
    const nearBreach = i < 26;
    const theta = nearBreach ? (rnd() - 0.5) * 0.8 : rnd() * Math.PI * 2;
    const [x, z] = polar(nearBreach ? 13 + rnd() * 2.4 : 12 + rnd() * 2.2, theta);
    const s = 0.12 + rnd() * 0.34;
    visual.push(tint(place(new THREE.IcosahedronGeometry(s, 0), [x, s * 0.45, z], [rnd() * 3, rnd() * 3, rnd() * 3], [1, 0.6 + rnd() * 0.5, 1 + rnd() * 0.4]), STONE.rubble, rnd, 0.15));
  }

  const scene = new THREE.Scene();
  scene.name = 'Arena';
  const stone = new THREE.MeshStandardMaterial({ name: 'Stone', color: 0xffffff, vertexColors: true, roughness: 0.95, metalness: 0 });
  const mesh = new THREE.Mesh(mergeGeometries(visual.map((g) => prepare(g)), false), stone);
  mesh.name = 'arena_visual';
  mesh.castShadow = mesh.receiveShadow = true;
  scene.add(mesh);
  const proxy = new THREE.MeshBasicMaterial({ name: 'Collider', color: 0x808080 });
  for (const { name, geometry } of colliders) {
    const m = new THREE.Mesh(prepare(geometry), proxy);
    m.name = name;
    scene.add(m);
  }
  return { scene, animations: [] };
}

// ===================================================================================================================
// CAPE - spring-damper simulation of Cape1 / Cape2, run on the finished clips
// ===================================================================================================================
// Each cape segment is a point mass on a fixed-length link. It feels gravity, a spring toward its natural drape on the
// parent, friction against that drape's motion, and air drag from the character's travel. Because the masses live in
// world space, torso turns, leans and `hy` drops make the cloth lag, carry past and settle by itself. The result is
// then clamped to joint limits and pushed out of the floor and the legs, and exported as ordinary keyframes.
const CAPE_DT = 1 / 240; // simulation sub-step (s)
const CAPE_FPS = 60; // exported keys per second
const CAPE = {
  gravity: 9.8,
  stiffness: [34, 24], // spring toward the drape, per segment (1/s^2)
  damping: [6.5, 5], // friction (1/s); both segments are under-damped, so they overshoot a little
  wind: 2.5, // air drag per m/s of travel
  drape: [16, 14], // natural angle back from the parent (deg)
  pitch: [[-3, 65], [-15, 45]], // joint limits (deg): negative = toward the body
  side: 22, // side sway limit (deg)
  blend: 0.35, // longest ease (s) into the state the next clip starts from
  maxSpeed: 480, // fastest a cape joint may turn against its parent (deg/s); keeps contacts from snapping the cloth
  floor: 0.02, // clearance (m)
};
const LEG_CAPSULES = [ // [from, to, radius at the player's scale]
  ['Hips', 'Hips', 0.15],
  ['LeftUpperLeg', 'LeftLowerLeg', 0.095], ['LeftLowerLeg', 'LeftFoot', 0.08],
  ['RightUpperLeg', 'RightLowerLeg', 0.095], ['RightLowerLeg', 'RightFoot', 0.08],
];

/** How fast the game moves the character during a clip (m/s, [sideways, forward]); the clips themselves are in place. */
const surge = (speed) => (u) => [0, speed * (1 + 0.15 * Math.cos(4 * Math.PI * u))];
const burst = (speed) => (u) => [0, speed * Math.sin(Math.PI * u)];
/**
 * Per clip: `loop`, or `from` (state it starts in) and `to` (state it eases into). States: 'Idle' = Idle at phase 0,
 * 'spent' = hanging at rest in Recovery's first pose, null = free,
 * a clip name = whatever that clip ended with. Anything not listed goes from 'Idle' to 'Idle'.
 */
const PLAYER_CAPE = {
  Idle: { loop: true },
  Walk: { loop: true, travel: surge(1.6) },
  Run: { loop: true, travel: surge(4.5) },
  Dodge_Roll: { travel: burst(3.5) },
  Backstep: { travel: burst(-2.5) },
  Death: { to: null },
};
const BOSS_CAPE = {
  Idle: { loop: true },
  Walk: { loop: true, travel: surge(1.4) },
  Strafe: { loop: true, travel: (u) => [1.1 * Math.sin(2 * Math.PI * u), 0] },
  ...Object.fromEntries(['Sweep', 'Slam', 'Thrust'].flatMap((l) => [
    [`Telegraph_${l}`, { to: null }],
    [`Attack_${l}`, { from: `Telegraph_${l}`, to: 'spent' }],
  ])),
  Recovery: { from: 'spent' },
  Death: { to: null },
};

/** Everything the simulation needs to know about the model: cape vertices, link lengths, leg colliders. */
function capeModel(scene, rig) {
  const bindAt = (name) => rig.byName.get(name).getWorldPosition(new THREE.Vector3());
  const geometry = scene.getObjectByName('Body').geometry;
  const { position, skinIndex, skinWeight } = geometry.attributes;
  const points = new Map();
  for (let i = 0; i < position.count; i++) {
    const weights = [0, 1, 2, 3].map((k) => [rig.bones[skinIndex.getComponent(i, k)].name, skinWeight.getComponent(i, k)]).filter(([, w]) => w > 0);
    if (weights.reduce((sum, [bone, w]) => sum + (bone.startsWith('Cape') ? w : 0), 0) < 0.25) continue;
    const v = new THREE.Vector3().fromBufferAttribute(position, i);
    points.set(v.toArray().map((n) => n.toFixed(3)).join(), { y: v.y, z: v.z, parts: weights.map(([bone, w]) => ({ bone, w, offset: v.clone().sub(bindAt(bone)) })) });
  }
  const list = [...points.values()].sort((a, b) => a.y - b.y);
  const hem = list.slice(0, 6);
  const tip = new THREE.Vector3(0, hem.reduce((s, q) => s + q.y, 0) / hem.length, hem.reduce((s, q) => s + q.z, 0) / hem.length);
  const links = [rig.byName.get('Cape2').position.clone(), tip.sub(bindAt('Cape2')).setX(0)];
  return {
    points: list,
    anchor: rig.byName.get('Cape1').position.clone(), // in Chest space
    links,
    length: links.map((l) => l.length()),
    lean: links.map((l) => Math.atan2(-l.z, -l.y)), // how far back each link already hangs in the bind pose
    direction: links.map((l) => l.clone().normalize()),
    scale: rig.bindPos.get('Hips').y / 0.95,
  };
}

/** Poses the skeleton at time t of a clip and returns the parts the cape interacts with. */
function capeBody(rig, clip) {
  const tracks = clip.tracks.map((track) => {
    const [bone, property] = track.name.split('.');
    return { bone: rig.byName.get(bone), property, interpolant: track.createInterpolant() };
  });
  const rest = () => {
    for (const bone of rig.bones) { bone.quaternion.copy(rig.bindQuat.get(bone.name)); bone.position.copy(rig.bindPos.get(bone.name)); }
  };
  const at = (t) => {
    rest();
    for (const { bone, property, interpolant } of tracks) bone[property].fromArray(interpolant.evaluate(t));
    rig.armature.updateMatrixWorld(true);
    const chest = rig.byName.get('Chest').matrixWorld.clone();
    const turn = new THREE.Quaternion().setFromRotationMatrix(chest);
    const legs = LEG_CAPSULES.map(([a, b, r]) => ({
      line: new THREE.Line3(rig.byName.get(a).getWorldPosition(new THREE.Vector3()), rig.byName.get(b).getWorldPosition(new THREE.Vector3())), r,
    }));
    return { chest, turn, legs };
  };
  return { at, rest };
}

/** Joint rotation for a link: `pitch` back from the bind direction, `side` toward +X. */
function capeQuat(model, i, pitch, side) {
  const x = new THREE.Vector3(1, 0, 0), lean = model.lean[i];
  return new THREE.Quaternion().setFromAxisAngle(x, rad(pitch) + lean)
    .multiply(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), rad(side)))
    .multiply(new THREE.Quaternion().setFromAxisAngle(x, -lean));
}

/** Angles [pitch1, side1, pitch2, side2] to joint positions and frames. */
function capeChain(model, body, a) {
  const q1 = capeQuat(model, 0, a[0], a[1]), q2 = capeQuat(model, 1, a[2], a[3]);
  const start = model.anchor.clone().applyMatrix4(body.chest);
  const frame1 = body.turn.clone().multiply(q1), frame2 = frame1.clone().multiply(q2);
  const mid = start.clone().add(model.links[0].clone().applyQuaternion(frame1));
  const end = mid.clone().add(model.links[1].clone().applyQuaternion(frame2));
  return { start, frame1, frame2, mid, end };
}

/** The link's angles when it points along `world` inside `parent`; `previous` keeps the pitch from wrapping around. */
function capeAngles(model, i, parent, world, previous) {
  const d = world.clone().applyQuaternion(parent.clone().invert()).normalize();
  let pitch = deg(Math.atan2(-d.z, -d.y) - model.lean[i]);
  pitch += 360 * Math.round((previous - pitch) / 360);
  return [clamp(pitch, ...CAPE.pitch[i]), clamp(deg(Math.asin(clamp(d.x, -1, 1))), -CAPE.side, CAPE.side)];
}

/** Total depth (m) by which the cloth is under the floor or (unless `legs` is false) inside a leg. */
function capeDepth(model, body, a, legs = true) {
  const chain = capeChain(model, body, a);
  const joints = { Chest: [null, null], Cape1: [chain.start, chain.frame1], Cape2: [chain.mid, chain.frame2] };
  const p = new THREE.Vector3(), part = new THREE.Vector3(), nearest = new THREE.Vector3();
  let depth = 0;
  for (const point of model.points) {
    p.set(0, 0, 0);
    for (const { bone, w, offset } of point.parts) {
      const [origin, frame] = joints[bone];
      if (origin) part.copy(offset).applyQuaternion(frame).add(origin);
      else part.copy(offset).applyMatrix4(body.chest);
      p.addScaledVector(part, w);
    }
    depth += Math.max(0, CAPE.floor - p.y);
    if (legs) for (const { line, r } of body.legs) depth += Math.max(0, r * model.scale - line.closestPointToPoint(p, true, nearest).distanceTo(p));
  }
  return depth;
}

/**
 * The floor splits the clear shapes of a falling body into "flung out behind" and "lying against the back", with no
 * way between them. So walk from the against-the-back shape toward the wanted one and stop where the floor is first met:
 * the cloth is then swept under the body as it drops, instead of being stranded and having to jump across later.
 */
function capeReach(model, body, angles) {
  const height = model.anchor.clone().applyMatrix4(body.chest).y;
  if (height - model.length[0] - model.length[1] > CAPE.floor) return angles; // can still hang straight: nothing to do
  if (new THREE.Vector3(0, 0, -1).applyQuaternion(body.turn).y > -0.35) return angles; // only when tipped backward
  const at = (f) => angles.map((v, i) => (i % 2 ? v : CAPE.pitch[i / 2][0] + (v - CAPE.pitch[i / 2][0]) * f));
  const inLegs = (a) => capeDepth(model, body, a) - capeDepth(model, body, a, false);
  const blocked = (f) => capeDepth(model, body, at(f), false) > 0.01;
  if (blocked(0)) return angles; // no room even against the back: left to capeCollide
  for (let k = 1; k <= 12; k++) {
    if (!blocked(k / 12)) continue;
    let clear = (k - 1) / 12, hit = k / 12;
    for (let n = 0; n < 5; n++) {
      const mid = (clear + hit) / 2;
      if (blocked(mid)) hit = mid;
      else clear = mid;
    }
    return inLegs(at(clear)) > 0.05 ? angles : at(clear); // never trade a floor contact for a leg through the cloth
  }
  return angles;
}

/** Nearest angles (by small steps in the two pitches) that lift the cloth out of the floor and legs. */
function capeCollide(model, body, angles) {
  const settle = (from) => {
    let best = [...from], depth = capeDepth(model, body, best);
    for (let step = 8; step >= 0.25 && depth > 1e-4;) {
      let moved = false;
      for (const [i, sign] of [[0, 1], [0, -1], [2, 1], [2, -1]]) {
        const next = [...best];
        next[i] = clamp(next[i] + sign * step, ...CAPE.pitch[i / 2]);
        const d = capeDepth(model, body, next);
        if (d < depth - 1e-4) { best = next; depth = d; moved = true; }
      }
      if (!moved) step /= 2;
    }
    return { best, depth };
  };
  let result = settle(angles);
  if (result.depth > 0.05) {
    // Still stuck in a folded shape: try from a few simple ones, and take one only if it is clearly better.
    for (const [first, second] of [[CAPE.drape[0], 0], [0, -CAPE.drape[1]], [30, 0], [60, -10]]) {
      const other = settle([first, angles[1], second, angles[3]]);
      if (other.depth < 0.5 * result.depth) result = other;
    }
  }
  if (result.depth > 1e-4) return result.best;
  // The search moves in coarse steps: come back toward where the cloth wanted to be, so contacts push only as far as needed.
  let near = 0, far = 1;
  const toward = (f) => angles.map((v, i) => v + (result.best[i] - v) * f);
  for (let n = 0; n < 7; n++) {
    const mid = (near + far) / 2;
    if (capeDepth(model, body, toward(mid)) > 1e-4) near = mid;
    else far = mid;
  }
  return toward(far);
}

/**
 * Runs the cape over `duration` seconds of `body`, starting in `start` = { a, rate }. Returns one angle set per exported
 * key. `to` = { a, rate } eases the end into that state (matching its speed too).
 */
function simulateCape(model, body, duration, start, { travel = () => [0, 0], to = null, clock = (t) => t } = {}) {
  const keys = Math.max(2, Math.round(duration * CAPE_FPS));
  const perKey = Math.max(1, Math.ceil(duration / keys / CAPE_DT - 1e-9));
  const h = duration / keys / perKey;
  let pose = body.at(clock(0)), angles = [...start.a], chain = capeChain(model, pose, angles);
  const soon = capeChain(model, body.at(clock(h)), angles.map((v, i) => v + start.rate[i] * h));
  const pos = [chain.mid.clone(), chain.end.clone()];
  const vel = [soon.mid.clone().sub(chain.mid).divideScalar(h), soon.end.clone().sub(chain.end).divideScalar(h)];
  /** Spring targets: each link's natural drape on its parent, as the parent is right now. */
  const drapeTargets = (body_, frames) => [
    capeChain(model, body_, [CAPE.drape[0], 0, CAPE.drape[1], 0]).mid,
    frames.mid.clone().add(model.links[1].clone().applyQuaternion(frames.frame1.clone().multiply(capeQuat(model, 1, CAPE.drape[1], 0)))),
  ];
  let home = drapeTargets(pose, chain);
  const out = [[...angles]];
  const blend = Math.min(CAPE.blend, 0.45 * duration);

  for (let k = 1; k <= keys * perKey; k++) {
    const t = k * h;
    pose = body.at(clock(t));
    const [vx, vz] = travel(t / duration);
    const frames = capeChain(model, pose, angles);
    const targets = drapeTargets(pose, frames), follows = [];
    for (let i = 0; i < 2; i++) {
      const follow = (follows[i] = targets[i].clone().sub(home[i]).divideScalar(h));
      const force = targets[i].clone().sub(pos[i]).multiplyScalar(CAPE.stiffness[i]);
      force.addScaledVector(vel[i].clone().sub(follow), -CAPE.damping[i]);
      force.x -= CAPE.wind * vx;
      force.y -= CAPE.gravity;
      force.z -= CAPE.wind * vz;
      vel[i].addScaledVector(force, h);
      pos[i].addScaledVector(vel[i], h);
      home[i] = targets[i];
    }
    // Links keep their length and the joints stay inside their limits.
    const next = [...angles];
    [next[0], next[1]] = capeAngles(model, 0, pose.turn, pos[0].clone().sub(frames.start), angles[0]);
    const upper = pose.turn.clone().multiply(capeQuat(model, 0, next[0], next[1]));
    const elbow = frames.start.clone().add(model.links[0].clone().applyQuaternion(upper));
    [next[2], next[3]] = capeAngles(model, 1, upper, pos[1].clone().sub(elbow), angles[2]);
    const most = CAPE.maxSpeed * h;
    angles = capeCollide(model, pose, capeReach(model, pose, next)).map((v, i) => angles[i] + clamp(v - angles[i], -most, most));
    const origins = [frames.start, null], before = [chain.start, chain.mid]; // `chain` is still the previous step's
    chain = capeChain(model, pose, angles);
    origins[1] = chain.mid;
    for (const [i, joint] of [[0, chain.mid], [1, chain.end]]) {
      // The link cannot stretch: along its own line, the mass moves exactly with the joint it hangs from.
      const along = pos[i].clone().sub(origins[i]).normalize();
      const carried = origins[i].clone().sub(i ? before[1] : before[0]).divideScalar(h);
      vel[i].addScaledVector(along, -vel[i].clone().sub(carried).dot(along));
      // Contacts and limits are inelastic: take away the speed that pushed into them, never add the push back as speed.
      const push = joint.clone().sub(origins[i]).sub(along.multiplyScalar(model.length[i]));
      if (push.lengthSq() > 1e-12) {
        push.normalize();
        const into = vel[i].clone().sub(follows[i]).dot(push);
        if (into < 0) vel[i].addScaledVector(push, -into);
      }
      pos[i].copy(joint);
    }

    if (k % perKey === 0) {
      let key = angles;
      if (to && t > duration - blend) {
        const u = clamp((t - (duration - blend)) / blend, 0, 1), w = u * u * (3 - 2 * u);
        // Both ends of this blend are already clear of the body, so it is not re-collided (that could snap).
        key = k === keys * perKey ? [...to.a] : angles.map((v, i) => v + (to.a[i] + to.rate[i] * (t - duration) - v) * w);
      }
      out.push([...key]);
    }
  }
  return out;
}

const capeState = (samples, duration) => {
  const last = samples.length - 1, h = duration / last;
  return { a: samples[last], rate: samples[last].map((v, i) => (v - samples[last - 1][i]) / h) };
};

/** Simulates the cape over the finished clips and appends Cape1 / Cape2 rotation tracks to each. */
function addCapeMotion(scene, rig, animations, plan) {
  scene.updateMatrixWorld(true);
  const model = capeModel(scene, rig);
  const clips = new Map(animations.map((clip) => [clip.name, clip]));
  const still = [0, 0, 0, 0];
  const hanging = { a: [CAPE.drape[0], 0, CAPE.drape[1], 0], rate: still };
  const results = new Map(), ends = new Map();
  /** Where the cape comes to rest if the body holds the pose at time t of a clip. */
  const settled = (name, t) => { // t = the moment of the clip whose pose is held
    const samples = simulateCape(model, capeBody(rig, clips.get(name)), 4, hanging, { clock: () => t });
    return { a: samples[samples.length - 1], rate: still };
  };

  // Loops first: warm up until one period repeats the next, then close the remaining hair's breadth exactly.
  for (const clip of animations.filter((c) => plan[c.name]?.loop)) {
    const body = capeBody(rig, clip), { travel } = plan[clip.name];
    let state = hanging, samples;
    for (let pass = 0; pass < 30; pass++) {
      samples = simulateCape(model, body, clip.duration, state, { travel });
      const next = capeState(samples, clip.duration);
      const change = Math.max(...next.a.map((v, i) => Math.abs(v - state.a[i])));
      state = next;
      if (pass > 1 && change < 0.02) break;
    }
    samples = simulateCape(model, body, clip.duration, state, { travel });
    const last = samples.length - 1, gap = samples[last].map((v, i) => v - samples[0][i]);
    results.set(clip.name, samples.map((key, k) => key.map((v, i) => v - (gap[i] * k) / last)));
  }
  const idle = results.get('Idle'), period = clips.get('Idle').duration, hIdle = period / (idle.length - 1);
  const atIdle = { a: idle[0], rate: idle[0].map((_, i) => (idle[1][i] - idle[idle.length - 2][i]) / (2 * hIdle)) };
  const spent = plan.Recovery ? settled('Recovery', 0) : null;

  const stateFor = (which, clip) => {
    if (which === null) return null;
    if (which === 'Idle') return atIdle;
    if (which === 'spent') return spent;
    if (!ends.has(which)) throw new Error(`${clip.name}: cape state of ${which} is not simulated yet`);
    return ends.get(which);
  };
  for (const clip of animations) {
    const { from = 'Idle', to = 'Idle', travel, loop } = plan[clip.name] ?? {};
    if (!loop) {
      const samples = simulateCape(model, capeBody(rig, clip), clip.duration, stateFor(from, clip), { travel, to: stateFor(to, clip) });
      results.set(clip.name, samples);
      ends.set(clip.name, capeState(samples, clip.duration));
    }
  }

  capeBody(rig, animations[0]).rest(); // the exporter writes node transforms, so leave the rig in its bind pose
  rig.armature.updateMatrixWorld(true);
  for (const clip of animations) {
    const samples = results.get(clip.name);
    const times = samples.map((_, k) => (clip.duration * k) / (samples.length - 1));
    for (const [i, bone] of [[0, 'Cape1'], [1, 'Cape2']]) {
      const values = [];
      let last = null;
      for (const a of samples) {
        const q = capeQuat(model, i, a[i * 2], a[i * 2 + 1]);
        if (last && q.dot(last) < 0) q.set(-q.x, -q.y, -q.z, -q.w);
        last = q;
        values.push(q.x, q.y, q.z, q.w);
      }
      clip.tracks.push(new THREE.QuaternionKeyframeTrack(`${bone}.quaternion`, times, values));
    }
    assertFinite(clip);
  }
}

// ===================================================================================================================
// export + verification
// ===================================================================================================================
function exportGLB(root, animations) {
  return new Promise((resolveExport, reject) => {
    new GLTFExporter().parse(root, (result) => resolveExport(Buffer.from(result)), reject,
      { binary: true, trs: true, onlyVisible: true, animations });
  });
}

function parseGLB(buffer) {
  const data = buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength);
  return new Promise((ok, fail) => new GLTFLoader().parse(data, '', ok, fail));
}

const countTriangles = (root) => {
  let n = 0;
  root.traverse((o) => { if (o.isMesh) n += (o.geometry.index ? o.geometry.index.count : o.geometry.getAttribute('position').count) / 3; });
  return Math.round(n);
};

async function verify(file, buffer, expect) {
  const gltf = await parseGLB(buffer);
  const names = new Set(); gltf.scene.traverse((o) => names.add(o.name));
  const clips = new Set(gltf.animations.map((c) => c.name));
  const missing = [
    ...(expect.nodes ?? []).filter((n) => !names.has(n)).map((n) => `node ${n}`),
    ...(expect.clips ?? []).filter((n) => !clips.has(n)).map((n) => `clip ${n}`),
  ];
  const meshes = []; gltf.scene.traverse((o) => { if (o.isMesh) meshes.push(o); });
  if (expect.colliders && !meshes.some((m) => m.name.startsWith('col_'))) missing.push('col_* collision proxies');
  if (missing.length) throw new Error(`${file}: generated file is missing ${missing.join(', ')}`);
  const size = new THREE.Box3().setFromObject(gltf.scene).getSize(new THREE.Vector3());
  return { gltf, size, clips: gltf.animations.length };
}

const PLAYER_EXPECT = {
  nodes: ['Hips', 'Head', 'RightHand', 'LeftHand', 'Sword'],
  clips: ['Idle', 'Walk', 'Run', 'Dodge_Roll', 'Backstep', 'Light_Attack_1', 'Light_Attack_2', 'Light_Attack_3', 'Heavy_Attack', 'Drink', 'Hit_Reaction', 'Stagger', 'Death'],
};
const BOSS_EXPECT = {
  nodes: ['Hips', 'Head', 'RightHand', 'Greatsword'],
  clips: ['Idle', 'Walk', 'Strafe', 'Telegraph_Sweep', 'Telegraph_Slam', 'Telegraph_Thrust', 'Attack_Sweep', 'Attack_Slam', 'Attack_Thrust', 'Recovery', 'Stagger', 'Death'],
};

async function main() {
  await mkdir(OUT_DIR, { recursive: true });
  const jobs = [
    ['player.glb', buildPlayer, PLAYER_EXPECT, PLAYER_CAPE],
    ['boss.glb', buildBoss, BOSS_EXPECT, BOSS_CAPE],
    ['arena.glb', buildArena, { nodes: ['arena_visual', 'col_floor'], colliders: true }],
  ];
  const only = process.argv.slice(2).map((n) => n.replace(/\.glb$/, ''));
  for (const [file, build, expect, cape] of jobs) {
    if (only.length > 0 && !only.includes(file.replace('.glb', ''))) continue;
    const { scene, rig, animations } = build();
    if (cape) addCapeMotion(scene, rig, animations, cape);
    const buffer = await exportGLB(scene, animations);
    const { size, clips } = await verify(file, buffer, expect);
    const target = resolve(OUT_DIR, file);
    await writeFile(target, buffer);
    console.log(`${relative(ROOT, target).padEnd(26)} ${(buffer.length / 1024).toFixed(0).padStart(5)} KB  ${String(countTriangles(scene)).padStart(6)} tris  ${clips} clips  bounds ${size.x.toFixed(1)} x ${size.y.toFixed(2)} x ${size.z.toFixed(1)} m`);
  }
}

main().catch((error) => { console.error(error); process.exit(1); });