// Build one first-person rig shared by every weapon: public/assets/models/fps-viewmodel.glb.
//
// The 9 mm pack ships detailed gloves and sleeves but a 928-joint control rig; the M4 pack ships a good
// rifle with bare, low-detail arms at a different scale. This script keeps the pistol pack's arms on a
// compact deform skeleton, retargets the M4 hand animation onto them finger by finger, and writes both
// weapons, one pair of arms and one clip set per weapon. The knife (Poly Haven, CC0) has no clips of its own:
// its poses are authored below as key frames for the right hand. Sources and licenses: public/assets/LICENSE.txt.
//
// Output space: camera at the origin looking down -Z, metres.
// Usage: node art/build_fps_rig.mjs [downloads-folder]
import { NodeIO, Accessor } from '@gltf-transform/core';
import { ALL_EXTENSIONS, KHRMaterialsSpecular } from '@gltf-transform/extensions';
import { cloneDocument, dedup, mergeDocuments, metalRough, prune, quantize, resample, textureCompress, transformPrimitive, unpartition } from '@gltf-transform/functions';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import * as THREE from 'three';
import sharp from 'sharp';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DOWNLOADS = path.resolve(process.argv[2] ?? path.join(ROOT, 'downloads'));
const OUTPUT = path.join(ROOT, 'public', 'assets', 'models', 'fps-viewmodel.glb');
const FPS = 30;
const io = new NodeIO().registerExtensions(ALL_EXTENSIONS);

const P12 = {
  file: '9mm_pistol__first_person_animations.glb', eye: [0, 1.407, 0], scale: 1,
  clips: {
    idle: ['Idle', 0, 4.166], walk: ['Walk', 0, 1.25], fire: ['Fire', 0, 0.416],
    reload: ['Reload', 0, 2.75], reloadEmpty: ['Reload_Empty', 0, 3.6], draw: ['Equip', 0, 0.6], holster: ['Unequip', 0, 0.6],
  },
  weapon: ['Weapon_922', 'Slidder_919', 'Barrel_920', 'Weapon_Trigger_921', 'Magazine_924', 'Bullet_923', 'Magazine_2_926', 'Bullet_2_925'],
};
const AR4 = {
  file: 'm4_-_fps_weapon_animations_pack_v.1.glb', eye: [0.011, 1.539, -0.10],
  clips: { fire: ['Fire', 7.68, 8.33], reload: ['Reload', 0, 3.6], reloadEmpty: ['Reload_Empty', 3.8, 7.45], draw: ['Draw', 9.0, 9.95], holster: ['Holster', 8.4, 8.93] },
  weapon: ['Main_j_049', 'Mag1_j_050', 'Mag2_j_051', 'Bolt_j_052', 'BoltCatch_j_053', 'Trigger_j_054'],
};
const KNIFE = path.join(ROOT, 'art', 'sources', 'fish_knife', 'fish_knife_1k.gltf');
const FINGERS = ['thumb', 'index', 'middle', 'ring', 'pinky'];

// ---------------------------------------------------------------- loading and sampling
async function read({ file }) {
  const document = await io.read(path.join(DOWNLOADS, file));
  for (const node of document.getRoot().listNodes()) {
    if (['Skybox_Baked_1163', 'Aim_1165'].includes(node.getName())) node.traverse((child) => child.dispose());
  }
  if (file.startsWith('9mm')) document.createExtension(KHRMaterialsSpecular).dispose();
  // The glove emissive map is a baked UV wireframe, not intended glow.
  for (const material of document.getRoot().listMaterials()) {
    if (material.getName() === 'Gloves') material.setEmissiveTexture(null).setEmissiveFactor([0, 0, 0]);
  }
  await document.transform(metalRough(), prune());
  return document;
}

// three.js samples the clips exactly like the game does; textures cannot be decoded in Node, so drop them.
async function sampler(document) {
  const copy = cloneDocument(document);
  copy.getRoot().listTextures().forEach((texture) => texture.dispose());
  const gltf = await new GLTFLoader().parseAsync((await io.writeBinary(copy)).slice().buffer, '');
  const mixer = new THREE.AnimationMixer(gltf.scene);
  const nodes = new Map();
  gltf.scene.traverse((object) => nodes.set(object.name, object));
  return {
    pose(clipName, time) {
      mixer.stopAllAction();
      mixer.clipAction(THREE.AnimationClip.findByName(gltf.animations, clipName)).reset().play();
      mixer.setTime(time);
      gltf.scene.updateMatrixWorld(true);
      return (name) => {
        const object = nodes.get(THREE.PropertyBinding.sanitizeNodeName(name));
        if (!object) throw new Error(`Missing node ${name}`);
        return object.matrixWorld.clone();
      };
    },
    local: (name) => nodes.get(THREE.PropertyBinding.sanitizeNodeName(name)).matrix.clone(),
  };
}

function bindMatrices(document) {
  const bind = new Map();
  for (const skin of document.getRoot().listSkins()) {
    const ibm = skin.getInverseBindMatrices();
    skin.listJoints().forEach((joint, i) => bind.set(joint.getName(), new THREE.Matrix4().fromArray(ibm.getElement(i, [])).invert()));
  }
  return bind;
}

const position = (matrix) => new THREE.Vector3().setFromMatrixPosition(matrix);
const rotation = (matrix) => new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().extractRotation(matrix));
const viewMatrix = ({ eye, scale }) => new THREE.Matrix4().makeRotationY(Math.PI)
  .premultiply(new THREE.Matrix4().makeScale(scale, scale, scale)).multiply(new THREE.Matrix4().makeTranslation(-eye[0], -eye[1], -eye[2]));
const mid = (...points) => points.reduce((sum, point) => sum.add(point), new THREE.Vector3()).divideScalar(points.length);

// Right-handed frame whose Y axis follows `along` and whose X axis is as close to `side` as possible.
function frame(along, side) {
  const y = along.clone().normalize();
  const z = side.clone().cross(y).normalize();
  return new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().makeBasis(y.clone().cross(z), y, z));
}

// ---------------------------------------------------------------- skeleton description
function findJoint(joints, prefix) {
  const name = joints.find((joint) => new RegExp(`^${prefix.replaceAll('.', '\\.')}_\\d+$`).test(joint));
  if (!name) throw new Error(`Missing joint ${prefix}`);
  return name;
}

function describeArms(joints) {
  const bones = [];
  const add = (name, source, parent) => { bones.push({ name, source: findJoint(joints, source), parent }); return name; };
  for (const S of ['L', 'R']) {
    const shoulder = add(`Shoulder${S}`, `DEF-shoulder.${S}`, null);
    const upper = add(`UpperArm${S}`, `DEF-upper_arm.${S}`, shoulder);
    const upperTwist = add(`UpperTwist${S}`, `DEF-upper_arm.${S}.001`, upper);
    const fore = add(`Forearm${S}`, `DEF-forearm.${S}`, upperTwist);
    const foreTwist = add(`ForeTwist${S}`, `DEF-forearm.${S}.001`, fore);
    const hand = add(`Hand${S}`, `DEF-hand.${S}`, foreTwist);
    for (let i = 1; i <= 4; i++) add(`Palm${i}${S}`, `DEF-palm.0${i}.${S}`, hand);
    FINGERS.forEach((finger, i) => {
      const source = finger === 'thumb' ? 'DEF-thumb' : `DEF-f_${finger}`;
      let parent = finger === 'thumb' ? hand : `Palm${i}${S}`;
      for (let k = 1; k <= 3; k++) parent = add(`${finger}${k}${S}`, `${source}.0${k}.${S}`, parent);
    });
  }
  return bones;
}

// ---------------------------------------------------------------- retargeting
const capital = (text) => text[0].toUpperCase() + text.slice(1);
const sourceName = (joints, S, part) => findJoint(joints, `${S === 'L' ? 'Left' : 'Right'}${part}`);

// Joint positions plus the axes used to compare the two hands, in bind pose.
function anatomy(get, tips) {
  const wrist = position(get('wrist'));
  const knuckles = Object.fromEntries(FINGERS.slice(1).map((finger) => [finger, position(get(`${finger}1`))]));
  const along = mid(...Object.values(knuckles)).sub(wrist).normalize();
  const across = knuckles.pinky.clone().sub(knuckles.index).normalize();
  const palm = across.clone().cross(along).normalize();
  const segments = {};
  for (const finger of FINGERS) {
    const points = [1, 2, 3].map((k) => position(get(`${finger}${k}`))).concat(tips[finger]);
    segments[finger] = [0, 1, 2].map((k) => frame(points[k + 1].clone().sub(points[k]), finger === 'thumb' ? palm : across));
  }
  return { grip: mid(...Object.values(knuckles)), hand: frame(along, across), segments, points: knuckles };
}

function makeRetarget(target, source) {
  const plans = {};
  const posed = source.sampler.pose('Reload', 0);
  let ratio = 0;
  for (const S of ['L', 'R']) {
    const targetGet = (key) => target.bind.get(target.jointOf(key === 'wrist' ? `Hand${S}` : `${key}${S}`));
    const joint = (key) => sourceName(source.joints, S, key === 'wrist' ? 'Hand' : `Hand${capital(key)}`);
    const sourceGet = (key) => source.bind.get(joint(key));
    const targetTips = Object.fromEntries(FINGERS.map((finger) => [finger, target.tips.get(`${finger}3${S}`)]));
    // Unweighted fingertip joints carry no usable bind matrix; rebuild them from the node hierarchy.
    const sourceTips = Object.fromEntries(FINGERS.map((finger) => [finger, position(sourceGet(`${finger}3`).clone().multiply(source.sampler.local(joint(`${finger}4`))))]));
    const length = (get) => ['index', 'middle', 'ring', 'pinky'].reduce((sum, finger) => sum + position(get(`${finger}1`)).distanceTo(position(get(`${finger}2`))) + position(get(`${finger}2`)).distanceTo(position(get(`${finger}3`))), 0);
    // Measured on a posed frame because the bind matrices of the M4 pack are in centimetres.
    ratio += length(targetGet) / length((key) => posed(joint(key))) / 2;
    plans[S] = { joint, sourceGet, targetGet, target: anatomy(targetGet, targetTips), source: anatomy(sourceGet, sourceTips) };
  }
  return { plans, ratio };
}

// Forearm and upper arm for a hand that is already placed. Both packs were posed for a camera that hides the
// wrists and bend them up to 60 degrees, so the elbow swings in line with the hand until the bend is believable.
const WRIST_LIMIT = { L: 17, R: 20 }; // degrees, approached softly
function solveArm(out, S, target, plan, shoulder, elbowHint) {
  const bindOf = (bone) => target.bind.get(target.jointOf(bone));
  const elbowBind = position(bindOf(`Forearm${S}`)), wristBind = position(bindOf(`Hand${S}`)), shoulderBind = position(bindOf(`UpperArm${S}`));
  const wrist = position(out.get(`Hand${S}`));
  const handTurn = rotation(out.get(`Hand${S}`)).multiply(rotation(bindOf(`Hand${S}`)).invert());
  const handFrame = handTurn.multiply(plan.target.hand);
  const straight = new THREE.Vector3(0, -1, 0).applyQuaternion(handFrame);
  const direction = elbowHint.clone().sub(wrist).normalize();
  const bent = straight.angleTo(direction), limit = THREE.MathUtils.degToRad(WRIST_LIMIT[S]);
  if (bent > 1e-3) direction.copy(straight).applyAxisAngle(straight.clone().cross(elbowHint.clone().sub(wrist)).normalize(), limit * Math.tanh(bent / limit));
  const elbow = wrist.clone().addScaledVector(direction, elbowBind.distanceTo(wristBind));

  const across = new THREE.Vector3(1, 0, 0).applyQuaternion(handFrame);
  const acrossBind = new THREE.Vector3(1, 0, 0).applyQuaternion(plan.target.hand);
  const limb = (bone, startBind, endBind, start, end, sideBind, side) => {
    const turned = frame(end.clone().sub(start), side).multiply(frame(endBind.clone().sub(startBind), sideBind).invert());
    const offset = position(bindOf(bone)).sub(startBind).applyQuaternion(turned);
    out.set(bone, new THREE.Matrix4().compose(start.clone().add(offset), turned.multiply(rotation(bindOf(bone))), new THREE.Vector3(1, 1, 1)));
  };
  const bendBind = wristBind.clone().sub(elbowBind).cross(shoulderBind.clone().sub(elbowBind)).normalize();
  const bend = wrist.clone().sub(elbow).cross(shoulder.clone().sub(elbow)).normalize();
  // Pronation is spread over the two forearm bones: a quarter at the elbow, most of it at the wrist.
  const twist = (amount) => {
    const axis = wrist.clone().sub(elbow).normalize(), axisBind = wristBind.clone().sub(elbowBind).normalize();
    const angle = (from, to, around) => { const a = from.clone().projectOnPlane(around).normalize(), b = to.clone().projectOnPlane(around).normalize(); return Math.atan2(a.clone().cross(b).dot(around), a.dot(b)); };
    let extra = angle(bend, across, axis) - angle(bendBind, acrossBind, axisBind);
    extra = Math.atan2(Math.sin(extra), Math.cos(extra));
    return bend.clone().applyAxisAngle(axis, extra * amount);
  };
  limb(`Forearm${S}`, elbowBind, wristBind, elbow, wrist, bendBind, twist(0.25));
  limb(`ForeTwist${S}`, elbowBind, wristBind, elbow, wrist, bendBind, twist(0.75));
  const upperStart = elbow.clone().addScaledVector(shoulder.clone().sub(elbow).normalize(), shoulderBind.distanceTo(elbowBind));
  limb(`UpperArm${S}`, shoulderBind, elbowBind, upperStart, elbow, bendBind, bend);
  limb(`UpperTwist${S}`, shoulderBind, elbowBind, upperStart, elbow, bendBind, bend);
  out.set(`Shoulder${S}`, new THREE.Matrix4().makeTranslation(...upperStart.clone().sub(shoulderBind).toArray()).multiply(bindOf(`Shoulder${S}`)));
}

// Support-hand grip on the rifle, authored in idle view space: the pack rests the handguard on a flat palm.
// The palm sits against the lower left of the handguard, the thumb runs along its side and the fingers close until they touch.
const SUPPORT = {
  centre: [0.0653, -0.068], half: [0.019, 0.020], round: 0.010, // handguard cross-section (rounded box)
  knuckles: [0.062, -0.124, -0.415], along: [0.60, 0.10, -0.79], palm: [0.30, 0.87, 0.4],
  thumb: [[0.05, 0.62, -0.78], [0.12, 0.42, -0.90], [0.20, 0.20, -0.96]],
  fingerRadius: 0.0105,
};
function supportGrip(target, plan) {
  const along = new THREE.Vector3(...SUPPORT.along).normalize();
  const across = along.clone().cross(new THREE.Vector3(...SUPPORT.palm)).normalize();
  const handTurn = frame(along, across).multiply(plan.target.hand.clone().invert());
  const knuckles = new THREE.Vector3(...SUPPORT.knuckles);
  const place = (point) => point.clone().sub(plan.target.grip).applyQuaternion(handTurn).add(knuckles);
  const clearance = (p) => {
    const x = Math.abs(p.x - SUPPORT.centre[0]) - SUPPORT.half[0], y = Math.abs(p.y - SUPPORT.centre[1]) - SUPPORT.half[1];
    return Math.hypot(Math.max(x, 0), Math.max(y, 0)) + Math.min(Math.max(x, y), 0) - SUPPORT.round - SUPPORT.fingerRadius;
  };
  const turns = {};
  for (const finger of FINGERS) {
    const points = [1, 2, 3].map((k) => position(plan.targetGet(`${finger}${k}`))).concat(target.tips.get(`${finger}3L`));
    let origin = place(points[0]), curl = 0;
    turns[finger] = [0, 1, 2].map((k) => {
      const step = points[k + 1].clone().sub(points[k]);
      let turned;
      if (finger === 'thumb') {
        turned = new THREE.Quaternion().setFromUnitVectors(step.clone().applyQuaternion(handTurn).normalize(), new THREE.Vector3(...SUPPORT.thumb[k]).normalize()).multiply(handTurn);
      } else {
        const at = (angle) => new THREE.Quaternion().setFromAxisAngle(across, angle).multiply(handTurn);
        const touches = (angle) => [0.5, 0.75, 1].some((t) => clearance(origin.clone().addScaledVector(step.clone().applyQuaternion(at(angle)), t)) < 0);
        const most = curl + [0.9, 1.25, 0.8][k];
        let angle = curl + (k ? 0.05 : -0.45);
        while (angle < most && !touches(angle + 0.02)) angle += 0.02;
        curl = angle;
        turned = at(angle);
      }
      origin = origin.clone().add(step.applyQuaternion(turned));
      return turned;
    });
    console.log('support', finger, `gap ${(clearance(origin) * 1000).toFixed(0)} mm`, origin.toArray().map((x) => x.toFixed(3)).join(' '), finger === 'thumb' ? '' : `curl ${(curl * 57.3).toFixed(0)}`);
  }
  return { knuckles, handTurn, turns };
}

// World matrices for every arm bone so that the gloved hands reproduce the M4 pack's motion.
// support: { grip, gun, rest } - authored grip, gun motion since idle, and where the source hand rests on the gun.
function retargetPose(plans, target, sourceWorld, view, shoulders, tune, support) {
  const out = new Map();
  const viewRotation = rotation(view);
  for (const S of ['L', 'R']) {
    const plan = plans[S];
    const delta = (key) => { // rotation of a source joint away from its bind pose, in view space
      const now = viewRotation.clone().multiply(rotation(sourceWorld(plan.joint(key))));
      return now.multiply(rotation(plan.sourceGet(key)).invert());
    };
    const point = (key) => position(sourceWorld(plan.joint(key)).premultiply(view));
    const bindRotation = (key) => rotation(plan.targetGet(key));
    // Turn anatomical frames, not raw joints: both packs orient their bones differently.
    const turn = (sourceFrame, targetFrame, key) => delta(key).multiply(sourceFrame).multiply(targetFrame.clone().invert());

    let handTurn = turn(plan.source.hand, plan.target.hand, 'wrist');
    const grip = mid(point('index1'), point('middle1'), point('ring1'), point('pinky1'));
    grip.add(new THREE.Vector3(...tune[S].grip).applyQuaternion(handTurn.clone().multiply(plan.target.hand)));
    // On the handguard the authored grip takes over; it fades out as the source hand leaves for the magazine.
    let hold = 0;
    const gunTurn = support ? rotation(support.gun) : null;
    if (support && S === 'L') {
      hold = 1 - THREE.MathUtils.smoothstep(grip.clone().applyMatrix4(support.gun.clone().invert()).distanceTo(support.rest), 0.008, 0.10);
      grip.lerp(support.grip.knuckles.clone().applyMatrix4(support.gun), hold);
      handTurn = handTurn.clone().slerp(gunTurn.clone().multiply(support.grip.handTurn), hold);
    }
    // Rigid move of the whole hand about the knuckle centre, so palm contact survives the size difference.
    const rigid = new THREE.Matrix4().makeTranslation(grip.x, grip.y, grip.z)
      .multiply(new THREE.Matrix4().makeRotationFromQuaternion(handTurn))
      .multiply(new THREE.Matrix4().makeTranslation(-plan.target.grip.x, -plan.target.grip.y, -plan.target.grip.z));
    const place = (bone) => out.set(bone, rigid.clone().multiply(target.bind.get(target.jointOf(bone))));
    place(`Hand${S}`);
    for (let i = 1; i <= 4; i++) place(`Palm${i}${S}`);
    for (const finger of FINGERS) {
      let origin = position(plan.targetGet(`${finger}1`)).applyMatrix4(rigid);
      for (let k = 1; k <= 3; k++) {
        const key = `${finger}${k}`;
        const turned = turn(plan.source.segments[finger][k - 1], plan.target.segments[finger][k - 1], key);
        if (hold) turned.slerp(gunTurn.clone().multiply(support.grip.turns[finger][k - 1]), hold);
        const open = tune[S].open?.[finger] ?? 0; // radians; relaxes a finger so the thicker glove does not sink into the gun
        if (open) turned.premultiply(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0).applyQuaternion(turned.clone().multiply(plan.target.segments[finger][k - 1])), open));
        out.set(`${key}${S}`, new THREE.Matrix4().compose(origin, turned.clone().multiply(bindRotation(key)), new THREE.Vector3(1, 1, 1)));
        if (k < 3) {
          const step = position(plan.targetGet(`${finger}${k + 1}`)).sub(position(plan.targetGet(key)));
          origin = origin.clone().add(step.applyQuaternion(turned));
        }
      }
    }

    const elbowHint = position(sourceWorld(sourceName(source4.joints, S, 'ForeArm')).premultiply(view)).sub(point('wrist')).add(position(out.get(`Hand${S}`)));
    solveArm(out, S, target, plan, shoulders[S], elbowHint);
  }
  return out;
}

// ---------------------------------------------------------------- build
const [p12Document, ar4Document] = await Promise.all([read(P12), read(AR4)]);
const p12Sampler = await sampler(p12Document), ar4Sampler = await sampler(ar4Document);
const armNode = p12Document.getRoot().listNodes().find((node) => node.getMesh()?.listPrimitives()[0].getMaterial()?.getName() === 'Gloves');
const jointNames = armNode.getSkin().listJoints().map((joint) => joint.getName());
const bones = describeArms(jointNames);
const target = {
  bind: bindMatrices(p12Document),
  jointOf: (bone) => bones.find((item) => item.name === bone).source,
  tips: new Map(),
};
const source4 = { bind: bindMatrices(ar4Document), sampler: ar4Sampler };
source4.joints = [...source4.bind.keys()];

// Finger 3 has no child joint; its direction comes from the glove vertices it drives.
{
  const primitive = armNode.getMesh().listPrimitives()[0];
  const [P, J, W] = ['POSITION', 'JOINTS_0', 'WEIGHTS_0'].map((name) => primitive.getAttribute(name));
  for (const bone of bones.filter(({ name }) => /^[a-z]+3[LR]$/.test(name))) {
    const index = jointNames.indexOf(bone.source), origin = position(target.bind.get(bone.source));
    const points = [];
    for (let i = 0; i < P.getCount(); i++) {
      const joints = J.getElement(i, []), weights = W.getElement(i, []);
      if (joints.some((joint, k) => joint === index && weights[k] > 0.75)) points.push(new THREE.Vector3(...P.getElement(i, [])));
    }
    target.tips.set(bone.name, mid(...points.sort((a, b) => b.distanceTo(origin) - a.distanceTo(origin)).slice(0, Math.ceil(points.length / 3))));
  }
}
const { plans, ratio } = makeRetarget(target, source4);
AR4.scale = ratio; // scaling about the eye keeps the on-screen framing and gives both weapons the same hands
console.log(`M4 scaled by ${ratio.toFixed(3)} to match the gloves`);

const p12View = viewMatrix(P12), ar4View = viewMatrix(AR4); // p12View without extra motion
const nodeSpecs = [
  ...bones.map(({ name, parent }) => ({ name, parent })),
  ...P12.weapon.map((source) => ({ name: `P12_${source.replace(/_\d+$/, '')}`, source, set: 'p12', parent: { Slidder_919: 'P12_Weapon', Barrel_920: 'P12_Weapon', Weapon_Trigger_921: 'P12_Weapon', Bullet_923: 'P12_Magazine', Bullet_2_925: 'P12_Magazine_2' }[source] ?? null })),
  ...AR4.weapon.map((source, i) => ({ name: `AR4_${source.replace(/_j_\d+$/, '')}`, source, set: 'ar4', parent: i ? 'AR4_Main' : null })),
  { name: 'Knife_Weapon', set: 'knife', parent: 'HandR' }, // rides in the fist, so blending clips never makes it slip
];

function p12Frame(clip, time, move = null) {
  const world = p12Sampler.pose(clip, time), out = new Map(), p12View = move ? move.clone().multiply(viewMatrix(P12)) : viewMatrix(P12);
  for (const { name, source } of bones) out.set(name, world(source).premultiply(p12View));
  for (const spec of nodeSpecs.filter(({ set }) => set === 'p12')) out.set(spec.name, world(spec.source).premultiply(p12View));
  for (const S of ['L', 'R']) solveArm(out, S, target, plans[S], position(out.get(`UpperArm${S}`)), position(out.get(`Forearm${S}`)));
  return out;
}
const idle = p12Frame('Idle', 0);
const shoulders = Object.fromEntries(['L', 'R'].map((S) => [S, position(p12Sampler.pose('Idle', 0)(target.jointOf(`UpperArm${S}`)).premultiply(p12View))]));
const TUNE = {
  // grip: metres along (across knuckles, along fingers, out of the back of the hand)
  L: { grip: [0, 0, 0.005], open: {} },
  R: { grip: [0, 0, 0], open: {} },
};
const gunAt = (world, view) => world('Main_j_049').premultiply(view);
const gunIdle = gunAt(ar4Sampler.pose('Reload', 0), ar4View);
const restingHand = (() => {
  const world = ar4Sampler.pose('Reload', 0);
  return mid(...['Index1', 'Middle1', 'Ring1', 'Pinky1'].map((name) => position(world(sourceName(source4.joints, 'L', `Hand${name}`)).premultiply(ar4View))));
})();
const grip = supportGrip(target, plans.L);
function ar4Frame(clip, time, move = null) {
  const world = ar4Sampler.pose(clip, time);
  const view = move ? move.clone().multiply(ar4View) : ar4View;
  const out = retargetPose(plans, target, world, view, shoulders, TUNE, { grip, gun: gunAt(world, view).multiply(gunIdle.clone().invert()), rest: restingHand });
  for (const spec of nodeSpecs.filter(({ set }) => set === 'ar4')) out.set(spec.name, world(spec.source).premultiply(view));
  return out;
}

// The M4 pack has no idle, walk or sprint clips: move gun and hands together about the stock and let the arms follow.
const PIVOT = new THREE.Vector3(0.07, -0.13, -0.08);
function rigMove([x, y, z], [pitch, yaw, roll]) {
  return new THREE.Matrix4().makeTranslation(PIVOT.x + x, PIVOT.y + y, PIVOT.z + z)
    .multiply(new THREE.Matrix4().makeRotationFromEuler(new THREE.Euler(pitch, yaw, roll, 'YXZ')))
    .multiply(new THREE.Matrix4().makeTranslation(-PIVOT.x, -PIVOT.y, -PIVOT.z));
}
const cycle = (phase, harmonic = 1, shift = 0) => Math.sin((phase * harmonic + shift) * Math.PI * 2);
// Sprint: the gun is tucked in and carried, not waved about. Each footfall presses it down once; sideways motion stays small.
const footfall = (p) => 0.5 - Math.abs(Math.sin(p * Math.PI * 2 + 0.35)) ** 0.8;
const sprintMove = (p, [x, y, z], [pitch, yaw, roll]) => rigMove(
  [x + 0.0045 * cycle(p), y + 0.011 * footfall(p), z + 0.004 * footfall(p)],
  [pitch + 0.020 * footfall(p), yaw + 0.010 * cycle(p, 1, 0.05), roll + 0.014 * cycle(p, 1, 0.1)]);
const AR4_LOOPS = {
  idle: [4, (p) => rigMove([0.0008 * cycle(p), 0.0022 * cycle(p, 1, 0.1), 0], [0.004 * cycle(p, 1, 0.3), 0.003 * cycle(p, 1, 0.55), 0.003 * cycle(p, 1, 0.2)])],
  walk: [0.9, (p) => rigMove([0.006 * cycle(p), -0.004 + 0.004 * cycle(p, 2, 0.1), 0.003 * cycle(p, 2)], [0.008 * cycle(p, 2, 0.25), 0.012 * cycle(p, 1, 0.1), 0.012 * cycle(p, 1, 0.2)])],
  run: [0.52, (p) => sprintMove(p, [-0.012, -0.004, -0.022], [-0.10, 0.36, 0.15])],
};

// ---------------------------------------------------------------- knife
// The pistol fist holds the knife: index finger closed like the middle one, everything curled a little further around the thinner handle.
// Poses move the whole hand about the handle. Angles relative to a fist pointing straight ahead with the blade up:
// pitch lifts the knuckles, yaw turns them left, roll tips the blade left; lean tips the blade forward inside the fist.
const HANDLE = new THREE.Vector3(0.027, -0.110, -0.341);
const KNIFE_ELBOW = new THREE.Vector3(0.13, -0.17, 0.27); // from the wrist
const knifeFist = (() => {
  const fist = new Map(bones.filter(({ name }) => /^(Hand|Palm\d|[a-z]+\d)R$/.test(name)).map(({ name }) => [name, idle.get(name)]));
  const bindOf = (bone) => target.bind.get(target.jointOf(bone));
  const across = position(idle.get('pinky1R')).sub(position(idle.get('index1R'))).normalize();
  for (const finger of FINGERS.slice(1)) {
    let origin = position(fist.get(`${finger}1R`));
    for (let k = 1; k <= 3; k++) {
      const model = `${finger === 'index' ? 'middle' : finger}${k}R`, bone = `${finger}${k}R`;
      const turned = new THREE.Quaternion().setFromAxisAngle(across, [0.04, 0.16, 0.34][k - 1])
        .multiply(rotation(idle.get(model))).multiply(rotation(bindOf(model)).invert());
      fist.set(bone, new THREE.Matrix4().compose(origin, turned.clone().multiply(rotation(bindOf(bone))), new THREE.Vector3(1, 1, 1)));
      if (k < 3) origin = origin.clone().add(position(bindOf(`${finger}${k + 1}R`)).sub(position(bindOf(bone))).applyQuaternion(turned));
    }
  }
  return fist;
})();
function knifeFrame({ at, turn: [pitch, yaw, roll], lean }) {
  const out = new Map(idle);
  for (const spec of nodeSpecs) if (spec.set) out.delete(spec.name);
  const move = new THREE.Matrix4().makeTranslation(...at)
    .multiply(new THREE.Matrix4().makeRotationFromEuler(new THREE.Euler(pitch, yaw, roll, 'YXZ')))
    .multiply(new THREE.Matrix4().makeTranslation(-HANDLE.x, -HANDLE.y, -HANDLE.z));
  for (const [name, matrix] of knifeFist) out.set(name, matrix.clone().premultiply(move));
  const wrist = position(out.get('HandR'));
  solveArm(out, 'R', target, plans.R, wrist.clone().add(new THREE.Vector3(0.22, -0.10, 0.36)), wrist.clone().add(KNIFE_ELBOW));
  // The free hand waits below the picture.
  const away = new THREE.Matrix4().makeTranslation(-0.10, -0.30, 0.12);
  for (const { name } of bones) if (name.endsWith('L')) out.set(name, idle.get(name).clone().premultiply(away));
  // Knife axes: blade +Y, cutting edge towards the knuckles.
  out.set('Knife_Weapon', move.multiply(new THREE.Matrix4().makeTranslation(...HANDLE))
    .multiply(new THREE.Matrix4().makeRotationX(-lean)).multiply(new THREE.Matrix4().makeRotationY(Math.PI / 2)));
  return out;
}
const HOLD = { at: [0.135, -0.118, -0.37], turn: [0.16, 0.34, 0.42], lean: 0.62 };
const BELOW = { at: [0.20, -0.40, -0.26], turn: [0.30, 0.20, -0.25], lean: 0.62 };
const nudge = (pose, [x, y, z], [pitch, yaw, roll]) => ({ at: [pose.at[0] + x, pose.at[1] + y, pose.at[2] + z], turn: [pose.turn[0] + pitch, pose.turn[1] + yaw, pose.turn[2] + roll], lean: pose.lean });
// Key frames [seconds, pose], joined by a monotone cubic so the hand accelerates into the blow and never overshoots.
function keyed(keys) {
  const values = keys.map(([, { at, turn, lean }]) => [...at, ...turn, lean]), times = keys.map(([time]) => time);
  const slope = (i, c) => (values[i + 1][c] - values[i][c]) / (times[i + 1] - times[i]);
  const tangent = (i, c) => {
    if (i === 0 || i === keys.length - 1) return 0;
    const a = slope(i - 1, c), b = slope(i, c);
    return a * b <= 0 ? 0 : 2 * a * b / (a + b);
  };
  return (time) => {
    const i = Math.min(keys.length - 2, Math.max(0, times.findLastIndex((t) => t <= time))), step = times[i + 1] - times[i];
    const u = Math.min(1, (time - times[i]) / step), v = values[i].map((from, c) => {
      const to = values[i + 1][c];
      return from + (to - from) * u * u * (3 - 2 * u) + step * u * (1 - u) * ((1 - u) * tangent(i, c) - u * tangent(i + 1, c));
    });
    return knifeFrame({ at: v.slice(0, 3), turn: v.slice(3, 6), lean: v[6] });
  };
}
// The blow lands at `hit` in KNIFE_ATTACKS (src/gameplay.js).
const KNIFE_CLIPS = {
  draw: [[0, BELOW], [0.24, nudge(HOLD, [0.01, 0.015, 0], [0.05, 0, -0.1])], [0.36, HOLD]],
  holster: [[0, HOLD], [0.2, BELOW]],
  slash: [[0, HOLD], [0.08, { at: [0.225, -0.045, -0.35], turn: [0.24, -0.05, -0.12], lean: 0.62 }], [0.16, { at: [0.06, -0.055, -0.46], turn: [0.14, 0.42, 0.72], lean: 0.75 }],
    [0.26, { at: [-0.115, -0.135, -0.41], turn: [0.02, 0.86, 1.15], lean: 0.75 }], [0.32, { at: [-0.10, -0.155, -0.39], turn: [0.02, 0.84, 1.1], lean: 0.7 }], [0.5, HOLD]],
  slash2: [[0, HOLD], [0.08, { at: [-0.03, -0.055, -0.37], turn: [0.14, 0.86, 1.05], lean: 0.7 }], [0.16, { at: [0.09, -0.06, -0.47], turn: [0.10, 0.44, 0.45], lean: 0.8 }],
    [0.26, { at: [0.245, -0.13, -0.40], turn: [0.06, -0.02, -0.25], lean: 0.75 }], [0.32, { at: [0.24, -0.15, -0.39], turn: [0.08, 0, -0.2], lean: 0.7 }], [0.5, HOLD]],
  stab: [[0, HOLD], [0.15, { at: [0.185, -0.085, -0.27], turn: [0.06, 0.06, 1.2], lean: 0.95 }], [0.24, { at: [0.075, -0.105, -0.53], turn: [0.14, -0.02, 1.05], lean: 0.98 }],
    [0.33, { at: [0.076, -0.108, -0.52], turn: [0.13, -0.01, 1.08], lean: 0.98 }], [0.5, { at: [0.15, -0.12, -0.34], turn: [0.10, 0.18, 0.9], lean: 0.8 }], [0.8, HOLD]],
};
const KNIFE_LOOPS = {
  idle: [4, (p) => nudge(HOLD, [0.001 * cycle(p), 0.003 * cycle(p, 1, 0.1), 0], [0.012 * cycle(p, 1, 0.3), 0.010 * cycle(p, 1, 0.55), 0.015 * cycle(p, 1, 0.2)])],
  walk: [0.9, (p) => nudge(HOLD, [0.007 * cycle(p), -0.004 + 0.005 * cycle(p, 2, 0.1), 0.008 * cycle(p, 1, 0.25)], [0.018 * cycle(p, 2, 0.25), 0.02 * cycle(p, 1, 0.1), 0.03 * cycle(p, 1, 0.2)])],
  run: [0.52, (p) => nudge(HOLD, [0.012 + 0.010 * cycle(p), -0.012 + 0.012 * footfall(p), 0.02 + 0.022 * cycle(p, 1, 0.25)], [0.08 + 0.05 * cycle(p, 1, 0.25), 0.05 * cycle(p, 1, 0.05), 0.22 + 0.05 * cycle(p, 1, 0.1)])],
};

const clips = [];
function bake(name, duration, evaluate) {
  const count = Math.max(2, Math.round(duration * FPS) + 1);
  const times = Array.from({ length: count }, (_, i) => (duration * i) / (count - 1));
  clips.push({ name, times, frames: times.map((time) => evaluate(time, time / duration)) });
}
bake('p12_run', 0.52, (_, phase) => p12Frame('Idle', 0, sprintMove(phase, [-0.004, 0.012, 0.012], [-0.10, 0.10, 0.12])));
for (const [name, [clip, start, end]] of Object.entries(P12.clips)) bake(`p12_${name}`, end - start, (time) => p12Frame(clip, start + time));
for (const [name, [clip, start, end]] of Object.entries(AR4.clips)) bake(`ar4_${name}`, end - start, (time) => ar4Frame(clip, start + time));
for (const [name, [duration, move]] of Object.entries(AR4_LOOPS)) bake(`ar4_${name}`, duration, (_, phase) => ar4Frame('Reload', 0, move(phase)));
for (const [name, keys] of Object.entries(KNIFE_CLIPS)) bake(`knife_${name}`, keys.at(-1)[0], keyed(keys));
for (const [name, [duration, pose]] of Object.entries(KNIFE_LOOPS)) bake(`knife_${name}`, duration, (_, phase) => knifeFrame(pose(phase)));

// ---------------------------------------------------------------- write
const document = p12Document;
mergeDocuments(document, ar4Document);
const root = document.getRoot();
const buffer = root.listBuffers()[0];
const oldMeshNodes = root.listNodes().filter((node) => node.getMesh());
const byName = (name) => root.listNodes().find((node) => node.getName() === name);
root.listAnimations().forEach((animation) => animation.dispose());

// Rigid M4 parts hang below animated joints; bake their static offset so they can sit directly on the new nodes.
const rigidParts = [];
for (const node of oldMeshNodes) {
  if (node.getSkin()) continue;
  let joint = node;
  while (joint && !AR4.weapon.includes(joint.getName())) joint = joint.getParentNode();
  if (!joint) throw new Error(`${node.getName()} has no weapon joint`);
  const offset = new THREE.Matrix4().fromArray(joint.getWorldMatrix()).invert().multiply(new THREE.Matrix4().fromArray(node.getWorldMatrix()));
  rigidParts.push({ mesh: node.getMesh(), joint: joint.getName(), offset, name: node.getName() });
}
const skinnedParts = oldMeshNodes.filter((node) => node.getSkin() && !['Hand_D', 'Glove_D'].includes(node.getMesh().listPrimitives()[0].getMaterial()?.getName()));

const scene = root.listScenes()[0].setName('Viewmodel');
root.listScenes().slice(1).forEach((other) => other.dispose());
const oldRoots = scene.listChildren();
const nodes = new Map();
for (const { name, parent } of nodeSpecs) {
  const node = document.createNode(name);
  nodes.set(name, node);
  if (parent) nodes.get(parent).addChild(node); else scene.addChild(node);
}

function setRest(frameMap) {
  for (const { name, parent } of nodeSpecs) {
    if (!frameMap.has(name)) continue;
    const local = parent ? frameMap.get(parent).clone().invert().multiply(frameMap.get(name)) : frameMap.get(name);
    nodes.get(name).setMatrix(local.toArray());
  }
}
setRest(ar4Frame('Reload', 0)); setRest(knifeFrame(HOLD)); setRest(idle);

const accessor = (type, array) => document.createAccessor().setType(type).setArray(array).setBuffer(buffer);
function reskin(node, names, sources, fallback) {
  const old = node.getSkin().listJoints().map((joint) => joint.getName());
  const skin = document.createSkin(`${names[0]}-skin`);
  names.forEach((name) => skin.addJoint(nodes.get(name)));
  skin.setInverseBindMatrices(accessor(Accessor.Type.MAT4, new Float32Array(sources.flatMap((source) => target.bind.get(source).clone().invert().toArray()))));
  for (const primitive of node.getMesh().listPrimitives()) {
    const J = primitive.getAttribute('JOINTS_0'), W = primitive.getAttribute('WEIGHTS_0');
    const joints = new Uint8Array(J.getCount() * 4), weights = new Float32Array(J.getCount() * 4);
    for (let i = 0; i < J.getCount(); i++) {
      const j = J.getElement(i, []), w = W.getElement(i, []);
      const sum = w.reduce((a, b) => a + b, 0) || 1;
      for (let k = 0; k < 4; k++) {
        let index = sources.indexOf(old[j[k]]);
        if (index < 0 && w[k] > 0) index = names.indexOf(fallback(old[j[k]]));
        joints[i * 4 + k] = Math.max(0, index); weights[i * 4 + k] = w[k] / sum;
      }
    }
    primitive.setAttribute('JOINTS_0', accessor(Accessor.Type.VEC4, joints)).setAttribute('WEIGHTS_0', accessor(Accessor.Type.VEC4, weights));
  }
  return skin;
}
const armNames = bones.map(({ name }) => name), armSources = bones.map(({ source }) => source);
const p12Specs = nodeSpecs.filter(({ set }) => set === 'p12');
const NAMES = { Uniform: 'Sleeves', Gloves: 'Gloves', Slide: 'P12_Slide', Magazine: 'P12_Mag', Body: 'P12_Body' };
for (const node of skinnedParts) {
  const material = node.getMesh().listPrimitives()[0].getMaterial().getName();
  const isArm = material === 'Uniform' || material === 'Gloves';
  const skin = isArm
    ? reskin(node, armNames, armSources, (name) => `Shoulder${name.includes('.L') ? 'L' : 'R'}`)
    : reskin(node, p12Specs.map(({ name }) => name), p12Specs.map(({ source }) => source), () => 'P12_Weapon');
  scene.addChild(document.createNode(NAMES[material]).setMesh(node.getMesh()).setSkin(skin));
}
for (const { mesh, joint, offset, name } of rigidParts) {
  const spec = nodeSpecs.find(({ source }) => source === joint);
  nodes.get(spec.name).addChild(document.createNode(`AR4_${name.replace(/_[A-Z]\w*_D_0$|_D_0$/, '')}_mesh`).setMesh(mesh).setMatrix(offset.toArray()));
}
// The scan is a 10 cm folding knife; a longer, broader blade makes it a fighting knife at first-person distance.
{
  const names = [], knife = await io.read(KNIFE);
  for (const node of knife.getRoot().listNodes()) { node.setName(node.getName().endsWith('blade') ? 'Knife_Blade' : 'Knife_Handle'); names.push(node.getName()); }
  mergeDocuments(document, knife);
  root.listScenes().slice(1).forEach((other) => other.dispose());
  for (const name of names) {
    const node = byName(name), blade = name === 'Knife_Blade';
    const fit = new THREE.Matrix4().makeTranslation(0, 0.052, 0).multiply(new THREE.Matrix4().makeScale(blade ? 1.3 : 1.05, blade ? 1.55 : 1.05, 1.1));
    // Bake the uneven scale into the vertices: node matrices in this rig stay rigid.
    const matrix = fit.multiply(new THREE.Matrix4().fromArray(node.getWorldMatrix()));
    for (const primitive of node.getMesh().listPrimitives()) transformPrimitive(primitive, matrix.toArray());
    node.setMatrix(new THREE.Matrix4().toArray());
    nodes.get('Knife_Weapon').addChild(node);
  }
}
oldRoots.forEach((node) => { const all = []; node.traverse((child) => all.push(child)); all.forEach((child) => child.dispose()); });

for (const { name, times, frames } of clips) {
  const animation = document.createAnimation(name);
  const input = accessor(Accessor.Type.SCALAR, new Float32Array(times));
  for (const { name: nodeName, parent } of nodeSpecs) {
    if (!frames[0].has(nodeName)) continue;
    const T = new Float32Array(times.length * 3), R = new Float32Array(times.length * 4);
    const t = new THREE.Vector3(), r = new THREE.Quaternion(), s = new THREE.Vector3(), last = new THREE.Quaternion();
    frames.forEach((frameMap, i) => {
      const local = parent ? frameMap.get(parent).clone().invert().multiply(frameMap.get(nodeName)) : frameMap.get(nodeName).clone();
      local.decompose(t, r, s);
      if (i && r.dot(last) < 0) r.set(-r.x, -r.y, -r.z, -r.w);
      last.copy(r); t.toArray(T, i * 3); r.toArray(R, i * 4);
    });
    for (const [pathName, type, array] of [['translation', Accessor.Type.VEC3, T], ['rotation', Accessor.Type.VEC4, R]]) {
      const output = document.createAnimationSampler().setInput(input).setOutput(accessor(type, array)).setInterpolation('LINEAR');
      animation.addSampler(output).addChannel(document.createAnimationChannel().setTargetNode(nodes.get(nodeName)).setTargetPath(pathName).setSampler(output));
    }
  }
}

// Repainted arm materials (art/paint_viewmodel_arms.py) and a wear-aware metal finish for the M4, which ships colour and normals only.
const PAINT = path.join(ROOT, 'art', 'viewmodel-textures');
const png = (name, bytes) => document.createTexture(name).setMimeType('image/png').setImage(new Uint8Array(bytes));
const painted = async (name) => png(name, await readFile(path.join(PAINT, `${name}.png`)));
const materials = Object.fromEntries(root.listMaterials().map((material) => [material.getName(), material]));
const FULL = [1, 1, 1, 1];
for (const [name, file] of [['Gloves', 'gloves'], ['Uniform', 'sleeves']]) {
  const finish = await painted(`${file}-orm`);
  materials[name].setBaseColorTexture(await painted(`${file}-color`)).setNormalTexture(await painted(`${file}-normal`)).setNormalScale(1)
    .setMetallicRoughnessTexture(finish).setOcclusionTexture(finish).setMetallicFactor(1).setRoughnessFactor(1).setBaseColorFactor(FULL);
}
{
  const { data, info } = await sharp(materials.M4_D.getBaseColorTexture().getImage()).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  const finish = Buffer.alloc(data.length);
  for (let i = 0; i < data.length; i += 3) {
    const tone = (data[i] + data[i + 1] + data[i + 2]) / 765;
    const wear = THREE.MathUtils.smoothstep(tone, 0.12, 0.34); // brighter texels are rubbed edges and bare steel
    finish[i] = 255; finish[i + 1] = Math.round(255 * (0.56 - 0.2 * wear)); finish[i + 2] = Math.round(255 * (0.55 + 0.4 * wear));
    for (let k = 0; k < 3; k++) data[i + k] = Math.min(255, Math.round(data[i + k] * 1.45 + 6));
  }
  const encode = (pixels) => sharp(pixels, { raw: { width: info.width, height: info.height, channels: 3 } }).png().toBuffer();
  materials.M4_D.setBaseColorTexture(png('m4-color', await encode(data))).setMetallicRoughnessTexture(png('m4-finish', await encode(finish)))
    .setMetallicFactor(1).setRoughnessFactor(1).setBaseColorFactor(FULL);
}

await document.transform(
  prune(), dedup(), resample({ tolerance: 5e-5 }),
  textureCompress({ encoder: sharp, targetFormat: 'webp', resize: [2048, 2048], quality: 88 }),
  quantize({ quantizePosition: 16, quantizeTexcoord: 14 }), unpartition(), prune(),
);
await io.write(OUTPUT, document);
console.log(`${path.relative(ROOT, OUTPUT)}: ${root.listSkins().map((skin) => skin.listJoints().length).join(' + ')} joints, ${root.listAnimations().length} clips`);
if (byName('GLTF_created_0_rootJoint')) throw new Error('Old control rig was not removed');
