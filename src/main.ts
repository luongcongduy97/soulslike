// src/main.ts
import * as THREE from 'three/webgpu';
import { Engine } from '@/core/Engine';
import { AssetLoader } from '@/core/AssetLoader';
import { InputManager } from '@/input/InputManager';
import { PhysicsWorld } from '@/physics/PhysicsWorld';
import { CharacterController } from '@/character/CharacterController';
import { LockOnSystem } from '@/camera/LockOnSystem';
import { ThirdPersonCamera } from '@/camera/ThirdPersonCamera';
import { CombatController } from '@/combat/CombatController';
import { HitboxVisualizer } from '@/combat/HitboxVisualizer';
import { TrainingDummy } from '@/entities/TrainingDummy';
import { GameHUD } from '@/ui/GameHUD';
import { GameFlow } from '@/game/GameFlow';
import { FlaskProp } from '@/entities/player/FlaskProp';
import { SwordRig } from '@/entities/player/SwordRig';
import { SiteOfGrace } from '@/world/SiteOfGrace';
import { SparkSystem } from '@/rendering/SparkSystem';
import { ArenaBoss } from '@/entities/bosses/ArenaBoss';

const FOG_COLOR = 0x0b0d12;

function createGridTexture(maxAnisotropy: number): THREE.CanvasTexture {
  const size = 512;
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('2D canvas context unavailable');

  ctx.fillStyle = '#34312d';
  ctx.fillRect(0, 0, size, size);
  for (let i = 0; i < 4000; i++) {
    const shade = 40 + Math.random() * 30;
    ctx.fillStyle = `rgba(${shade},${shade - 3},${shade - 8},0.25)`;
    ctx.fillRect(Math.random() * size, Math.random() * size, 2, 2);
  }
  ctx.strokeStyle = '#15130f';
  ctx.lineWidth = 6;
  ctx.strokeRect(0, 0, size, size);
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(size / 2, 0);
  ctx.lineTo(size / 2, size);
  ctx.moveTo(0, size / 2);
  ctx.lineTo(size, size / 2);
  ctx.stroke();

  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.wrapS = texture.wrapT = THREE.RepeatWrapping;
  texture.repeat.set(30, 30);
  texture.anisotropy = maxAnisotropy;
  return texture;
}

const engine = await Engine.create();
const assets = await AssetLoader.create(engine.renderer);
const { scene, camera, renderer } = engine;
const physics = await PhysicsWorld.create(scene);

scene.background = new THREE.Color(FOG_COLOR);
scene.fog = new THREE.FogExp2(FOG_COLOR, 0.035);
const spawn = new THREE.Vector3(0, 0.05, 3);

const sun = new THREE.DirectionalLight(0xffd9a8, 2.5);
sun.position.set(8, 12, 5);
sun.castShadow = true;
sun.shadow.mapSize.set(2048, 2048);
sun.shadow.camera.left = -12;
sun.shadow.camera.right = 12;
sun.shadow.camera.top = 12;
sun.shadow.camera.bottom = -12;
sun.shadow.camera.far = 50;
sun.shadow.bias = -0.0005;

const ambient = new THREE.HemisphereLight(0x6f7f9f, 0x1a1410, 0.5);

const torch = new THREE.PointLight(0xff8a3d, 60, 12, 2);
torch.position.set(-2, 2.2, 2);

const ground = new THREE.Mesh(
  new THREE.PlaneGeometry(60, 60),
  new THREE.MeshStandardMaterial({ map: createGridTexture(renderer.getMaxAnisotropy()), roughness: 0.95 }),
);
ground.rotation.x = -Math.PI / 2;
ground.receiveShadow = true;

const hero = new THREE.Group();
const heroBody = new THREE.Mesh(
  new THREE.CapsuleGeometry(0.35, 1, 8, 16),
  new THREE.MeshStandardMaterial({ color: 0x9aa0a8, metalness: 0.85, roughness: 0.35 }),
);
const heroVisor = new THREE.Mesh(
  new THREE.BoxGeometry(0.4, 0.14, 0.2),
  new THREE.MeshStandardMaterial({ color: 0x1a1410, roughness: 0.5 }),
);
heroVisor.position.set(0, 0.45, 0.3);
heroBody.castShadow = true;
heroVisor.castShadow = true;
hero.add(heroBody, heroVisor);

scene.add(sun, ambient, torch, ground, hero);

physics.createGroundCollider(60, 60);
physics.createStaticBox(new THREE.Vector3(16, 3, 1), new THREE.Vector3(0, 1.5, -7));
physics.createStaticBox(new THREE.Vector3(4, 0.3, 6), new THREE.Vector3(-6, 0.9, 0), new THREE.Euler(-0.35, 0, 0));
for (let i = 0; i < 6; i++) {
  const height = (i + 1) * 0.3;
  physics.createStaticBox(new THREE.Vector3(3, height, 1), new THREE.Vector3(6, height / 2, 4 - i));
}
physics.createStaticBox(new THREE.Vector3(3, 1.8, 4), new THREE.Vector3(6, 0.9, -3.5));
physics.createStaticBox(new THREE.Vector3(3, 0.35, 2), new THREE.Vector3(1.5, 0.175, -2));
physics.createStaticBox(new THREE.Vector3(2, 1.2, 2), new THREE.Vector3(-1.5, 0.6, -4.5));
physics.createStaticBox(new THREE.Vector3(4, 0.3, 5), new THREE.Vector3(-12, 2, 0), new THREE.Euler(-1.05, 0, 0));

const input = new InputManager(renderer.domElement);
const lockOn = new LockOnSystem();
lockOn.setOrigin(hero, new THREE.Vector3(0, 0.45, 0));
const thirdPerson = new ThirdPersonCamera(camera, { target: hero, physics, input, lockOn });
const character = new CharacterController(physics, input, thirdPerson, hero, { spawn, lockOn });
thirdPerson.snap();

const combat = new CombatController(physics, character);
character.motionOverride = combat.motion;
const hud = new GameHUD();
const hitbox = new HitboxVisualizer(scene, combat, hero);
const aimPoint = new THREE.Vector3();

const swordRig = new SwordRig(scene, hero, combat);
const sparks = new SparkSystem(scene);
const graceBase = new THREE.Vector3(-2.5, 0, 0.5);
const grace = new SiteOfGrace(scene, graceBase);
const graceEmbers = sparks.addAmbientEmitter(new THREE.Vector3(graceBase.x, 0.2, graceBase.z), { radius: 0.45 });

const flaskProp = new FlaskProp(hero);
const healLight = new THREE.PointLight(0xffb060, 0, 7, 2);
healLight.position.set(0, 0.4, 0.2);
hero.add(healLight);
let healGlow = 0;
const sparkOrigin = new THREE.Vector3();
const sparkDirection = new THREE.Vector3();

const offCombatEvents = combat.onEvent((e) => {
  switch (e.type) {
    case 'attackStarted':
      hud.log(`attack ${e.step.id}`);
      break;
    case 'dodgeStarted':
      hud.log(e.backstep ? 'backstep' : 'roll');
      break;
    case 'hit': {
      hud.log(`${e.step.id} -> ${e.target.id} -${e.result.applied.toFixed(0)}${e.result.staggered ? ' STAGGER' : ''}${e.result.killed ? ' KILLED' : ''}`);
      const away = sparkDirection.set(e.target.position.x - combat.position.x, 0, e.target.position.z - combat.position.z);
      if (away.lengthSq() > 1e-6) away.normalize();
      sparkOrigin.set(
        e.target.position.x - away.x * e.target.hurtRadius,
        combat.position.y + 0.15,
        e.target.position.z - away.z * e.target.hurtRadius,
      );
      sparkDirection.multiplyScalar(0.7).setY(0.45);
      sparks.burst(sparkOrigin, sparkDirection, { count: e.result.killed ? 40 : e.result.staggered ? 28 : 16 });
      break;
    }
    case 'damaged': {
      hud.flashDamage();
      hud.log(`took ${e.amount.toFixed(0)} from ${e.source.id}${e.result.staggered ? ' (STAGGERED)' : ''}`);
      const toward = sparkDirection.set(combat.position.x - e.source.position.x, 0, combat.position.z - e.source.position.z);
      if (toward.lengthSq() > 1e-6) toward.normalize();
      sparkOrigin.set(combat.position.x, combat.position.y + 0.2, combat.position.z);
      sparkDirection.multiplyScalar(0.6).setY(0.5);
      sparks.burst(sparkOrigin, sparkDirection, { count: 14, color: 0xff4a2a, hotColor: 0xffc08a });
      break;
    }
    case 'dodgedAttack':
      hud.log(`I-FRAMES: dodged ${e.source.id}`);
      break;
    case 'staminaDenied':
      hud.log(`no stamina for ${e.action}`);
      break;
    case 'flaskStarted':
      hud.log(`Crimson Flask (${e.remaining} left)`);
      break;
    case 'healed': {
      hud.log(`+${e.amount.toFixed(0)} HP`);
      hud.flashHeal();
      healGlow = 1;
      sparkOrigin.set(combat.position.x, combat.position.y - 0.4, combat.position.z);
      sparks.burst(sparkOrigin, sparkDirection.set(0, 1, 0), {
        count: 30,
        speed: [1.2, 3.6],
        spread: 0.6,
        life: [0.5, 1.0],
        gravity: 0.15,
        color: 0xffd27a,
        hotColor: 0xff4a3a,
      });
      break;
    }
    case 'flaskDenied':
      hud.log(e.reason === 'empty' ? 'No flasks left' : 'HP already full');
      break;
    case 'flaskInterrupted':
      hud.log('Flask interrupted!');
      break;
    case 'died':
      hud.log('YOU DIED');
      break;
    default:
      break;
  }
});

// dummy-c stands behind the back wall to demonstrate the line-of-sight block.
const dummies = (
  [['dummy-a', 3.5, -4.5], ['dummy-b', -5, -5.5], ['dummy-c', 0, -10]] as const
).map(([id, x, z]) => {
  const dummy = new TrainingDummy(physics, scene, id, new THREE.Vector3(x, 1, z));
  lockOn.register(dummy);
  combat.register(dummy);
  dummy.onDied = () => lockOn.unregister(dummy.id);
  dummy.onRespawned = () => lockOn.register(dummy);
  return dummy;
});

// The Ashen Warden waits in the open ground south of the spawn (behind the starting camera view).
const boss = new ArenaBoss(physics, scene, combat, {
  position: new THREE.Vector3(0, 0, 14),
  yaw: Math.PI,
  isFrozen: () => combat.isInHitstop,
});
combat.register(boss);
lockOn.register(boss);
boss.onDied = () => lockOn.unregister(boss.id);
boss.onRespawned = () => lockOn.register(boss);

const offBossEvents = boss.onEvent((e) => {
  switch (e.type) {
    case 'aggro':
      hud.log(`${boss.name} awakens`);
      break;
    case 'telegraph':
      hud.log(`!! ${e.attack.label}`);
      break;
    case 'strike':
      sparks.burst(e.point, sparkDirection.set(0, 1, 0), {
        count: e.attack.id === 'slam' ? 36 : 14,
        speed: [3, 9],
        spread: 1.4,
        color: 0xff9a3a,
      });
      break;
    case 'staggered':
      hud.log('BOSS STAGGERED - punish!');
      break;
    case 'recovered':
      hud.log('boss recovers');
      break;
    case 'died':
      hud.log(`${boss.name} defeated`);
      hud.banner('felled');
      break;
    default:
      break;
  }
});

const hasLineOfSight = (from: THREE.Vector3, to: THREE.Vector3): boolean => physics.hasLineOfSight(from, to);

const flow = new GameFlow({
  combat,
  character,
  input,
  hud,
  gracePosition: graceBase,
  onWorldReset: (reason) => {
    boss.reset();
    for (const dummy of dummies) dummy.reset();
    lockOn.clear();
    if (reason === 'respawn') thirdPerson.snap();
  },
  onRest: () => {
    sparkOrigin.set(character.position.x, 0.3, character.position.z);
    sparks.burst(sparkOrigin, sparkDirection.set(0, 1, 0), {
      count: 44,
      speed: [1, 4],
      spread: 1.1,
      life: [0.6, 1.3],
      gravity: 0.15,
      color: 0xffd27a,
      hotColor: 0xfff3d0,
    });
  },
});

const onDebugKey = (e: KeyboardEvent): void => {
  if (e.code === 'KeyO') combat.reset();
  if (e.code === 'KeyB') boss.reset();
  if (e.code !== 'KeyP') return;
  const source = dummies[0];
  if (!source) return;
  hud.log('incoming hit in 0.6s...');
  setTimeout(() => {
    const dir = new THREE.Vector3(character.position.x - source.position.x, 0, character.position.z - source.position.z);
    if (dir.lengthSq() > 1e-6) dir.normalize();
    combat.applyDamage(18, 25, dir, source);
  }, 600);
};
window.addEventListener('keydown', onDebugKey);

// const gltf = await assets.loadGLTF('/models/hero.glb');
// scene.remove(hero);
// scene.add(gltf.scene);
// const albedo = await assets.loadKTX2('/textures/stone_albedo.ktx2');
// albedo.wrapS = albedo.wrapT = THREE.RepeatWrapping;
// albedo.repeat.set(30, 30);
// (ground.material as THREE.MeshStandardMaterial).map = albedo;
// gltf.scene.traverse((o) => { if (o instanceof THREE.Mesh) physics.createTrimeshFromMesh(o); });

let squash = 1;

engine.update = (dt) => {
  if (input.consumePressed('lockOn')) lockOn.toggleLockOn(camera, undefined, undefined, hasLineOfSight);
  if (input.consumePressed('targetLeft')) lockOn.cycleTarget(-1, camera, undefined, undefined, hasLineOfSight);
  if (input.consumePressed('targetRight')) lockOn.cycleTarget(1, camera, undefined, undefined, hasLineOfSight);

  flow.update(dt);
  const dodge = input.consumePressed('dodge', 80);
  const light = input.consumePressed('lightAttack', 80);
  const heavy = input.consumePressed('heavyAttack', 80);
  const flask = input.consumePressed('flask', 80);
  if (input.consumePressed('toggleControls')) hud.toggleControls();
  if (flow.acceptsInput) {
    if (dodge) combat.queueAction('dodge');
    if (light) combat.queueAction('light');
    if (heavy) combat.queueAction('heavy');
    if (flask) combat.queueAction('flask');
  }
  combat.setAimTarget(lockOn.getTargetPoint(aimPoint));

  combat.update(dt);
  physics.step(dt, (fixedDt) => {
    combat.fixedUpdate(fixedDt);
    boss.fixedUpdate(fixedDt);
    character.fixedUpdate(fixedDt);
  });
  character.update(dt, physics.alpha);
  swordRig.update(dt, physics.alpha);
  boss.update(dt, physics.alpha);
  thirdPerson.update(dt);
  lockOn.update(camera, dt, hasLineOfSight);

  for (const dummy of dummies) dummy.update(dt);
  grace.update(dt);
  sparks.update(dt);
  hitbox.update();
  flaskProp.update(combat);
  healGlow = Math.max(0, healGlow - dt * 1.8);
  healLight.intensity = 30 * healGlow;
  hud.update(
    {
      player: {
        hp: combat.hp,
        maxHp: combat.maxHp,
        stamina: combat.stamina,
        maxStamina: combat.maxStamina,
        flasks: combat.flasks,
        maxFlasks: combat.maxFlasks,
      },
      boss: boss.isEngaged
        ? { name: boss.name, hp: boss.hp, maxHp: boss.maxHp, poise: boss.poise, maxPoise: boss.maxPoise }
        : null,
      reticle: lockOn.indicator,
      prompt: flow.prompt,
    },
    dt,
  );

  squash += ((combat.state === 'dodge' ? 0.65 : 1) - squash) * Math.min(1, 18 * dt);
  hero.scale.y = squash;
};

engine.start();

import.meta.hot?.dispose(() => {
  window.removeEventListener('keydown', onDebugKey);
  offCombatEvents();
  offBossEvents();
  boss.dispose();
  flow.dispose();
  flaskProp.dispose();
  healLight.removeFromParent();
  swordRig.dispose();
  graceEmbers.remove();
  sparks.dispose();
  grace.dispose();
  hitbox.dispose();
  hud.dispose();
  for (const dummy of dummies) dummy.dispose();
  thirdPerson.dispose();
  character.dispose();
  input.dispose();
  physics.dispose();
  assets.dispose();
  engine.dispose();
});