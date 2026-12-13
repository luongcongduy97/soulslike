// src/main.ts
import * as THREE from 'three/webgpu';
import '@/audio/bootstrap';
import { Engine } from '@/core/Engine';
import { AssetLoader } from '@/core/AssetLoader';
import { InputManager } from '@/input/InputManager';
import { PhysicsWorld } from '@/physics/PhysicsWorld';
import { CharacterController } from '@/character/CharacterController';
import { LockOnSystem } from '@/camera/LockOnSystem';
import { ThirdPersonCamera } from '@/camera/ThirdPersonCamera';
import { LockOnMarker } from '@/camera/LockOnMarker';
import { CameraShake } from '@/camera/CameraShake';
import { CameraFov } from '@/camera/CameraFov';
import { CombatController } from '@/combat/CombatController';
import { HitboxVisualizer } from '@/combat/HitboxVisualizer';
import { TrainingDummy } from '@/entities/TrainingDummy';
import { GameHUD } from '@/ui/GameHUD';
import { GameFlow } from '@/game/GameFlow';
import { CombatFeedback } from '@/game/CombatFeedback';
import { HitVfx } from '@/game/HitVfx';
import { BossVfx } from '@/game/BossVfx';
import { HealVfx } from '@/game/HealVfx';
import { BossPhaseVfx } from '@/game/BossPhaseVfx';
import { PostureVfx } from '@/game/PostureVfx';
import { BurstWarningVfx } from '@/game/BurstWarningVfx';
import { RushWarningVfx } from '@/game/RushWarningVfx';
import { LowHealthVfx } from '@/game/LowHealthVfx';
import { GameModes } from '@/game/GameModes';
import { RunStats } from '@/game/RunStats';
import { buildBossConfig } from '@/ai/BossDifficulty';
import type { GameDifficulty } from '@/ai/BossDifficulty';
import { RunSummaryPanel } from '@/ui/RunSummaryPanel';
import { ModeHud } from '@/ui/ModeHud';
import { FlaskProp } from '@/entities/player/FlaskProp';
import { SwordRig } from '@/entities/player/SwordRig';
import { SiteOfGrace } from '@/world/SiteOfGrace';
import { GraceAura } from '@/world/GraceAura';
import { ArenaAtmosphere } from '@/world/ArenaAtmosphere';
import { BossTrail } from '@/entities/bosses/BossTrail';
import { audio } from '@/audio';
import { AudioControls } from '@/ui/AudioControls';
import { SparkSystem } from '@/rendering/SparkSystem';
import { ImpactFlash } from '@/rendering/ImpactFlash';
import { ShockwaveRing } from '@/rendering/ShockwaveRing';
import { TrailStyler } from '@/rendering/TrailStyler';
import { ArenaBoss } from '@/entities/bosses/ArenaBoss';
import { BossSkin } from '@/entities/bosses/BossSkin';
import { AnimatedActor } from '@/character/AnimatedActor';
import { PlayerAnimator } from '@/character/PlayerAnimator';
import { loadEnvironment } from '@/world/EnvironmentLoader';
import { applyTextureSet, disposeTextureSet, loadTextureSet } from '@/assets/TextureUtils';
import {
  ARENA_ENVIRONMENT,
  BOSS_ANIMATION,
  BOSS_MODEL,
  GROUND_TEXTURES,
  PLAYER_ANIMATION,
  PLAYER_MODEL,
} from '@/assets/ModelSpecs';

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
// Brief FOV kicks (parry, critical riposte, victory) on top of the camera's base FOV.
const fov = new CameraFov(camera);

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

const gridTexture = createGridTexture(renderer.getMaxAnisotropy());
const groundMaterial = new THREE.MeshStandardMaterial({ map: gridTexture, roughness: 0.95 });
const ground = new THREE.Mesh(new THREE.PlaneGeometry(60, 60), groundMaterial);
ground.rotation.x = -Math.PI / 2;
ground.receiveShadow = true;

// Optional public/textures/ground_*.ktx2 replaces the canvas grid; missing files are skipped.
const groundTextures = await loadTextureSet(assets, GROUND_TEXTURES);
if (groundTextures.textures.length > 0) {
  applyTextureSet(groundMaterial, groundTextures);
  if (groundTextures.map) gridTexture.dispose();
}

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

// public/models/player.glb replaces the capsule; without it the capsule is animated procedurally instead.
const heroActor = await AnimatedActor.create({
  assets,
  spec: PLAYER_MODEL,
  animation: PLAYER_ANIMATION,
  fallback: () => {
    const placeholder = new THREE.Group();
    placeholder.add(heroBody, heroVisor);
    return placeholder;
  },
});
hero.add(heroActor.root);
if (heroActor.usingModel) {
  heroBody.geometry.dispose();
  heroVisor.geometry.dispose();
  heroBody.material.dispose();
  heroVisor.material.dispose();
}

scene.add(sun, ambient, torch, hero);

// public/models/arena.glb replaces the placeholder arena (ground plane + boxes) and becomes the static colliders.
const arena = await loadEnvironment(assets, scene, ARENA_ENVIRONMENT, (mesh) => {
  physics.createTrimeshFromMesh(mesh);
});
if (!arena) {
  scene.add(ground);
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
}

const input = new InputManager(renderer.domElement);
const lockOn = new LockOnSystem();
lockOn.setOrigin(hero, new THREE.Vector3(0, 0.45, 0));
const thirdPerson = new ThirdPersonCamera(camera, { target: hero, physics, input, lockOn });
const character = new CharacterController(physics, input, thirdPerson, hero, { spawn, lockOn });
thirdPerson.snap();
// Ring on the floor around the locked target: spins, pulses, goes gold when its posture breaks, red while it winds up.
const lockMarker = new LockOnMarker(scene);

const combat = new CombatController(physics, character);
character.motionOverride = combat.motion;
const hud = new GameHUD();
const audioControls = new AudioControls(audio, { parent: hud.toolbar, inline: true });
const hitbox = new HitboxVisualizer(scene, combat, hero);
const aimPoint = new THREE.Vector3();

if (arena) hud.log(`arena.glb loaded (${arena.colliderMeshes.length} colliders)`);

const swordRig = new SwordRig(scene, hero, combat);
// With a model the sword rides the hand bone and the clips do the swinging; the rig's `swing` window
// (built from CombatController's hit window) drives the trail. Without one, SwordRig keeps its procedural swing.
if (heroActor.usingModel) swordRig.mountOn(heroActor.anchor('weaponGrip'));
const offSwing = heroActor.rig.addListener((e) => {
  if (e.type === 'window' && e.name === 'swing') swordRig.setTrailRecording(e.active);
});
const animator = new PlayerAnimator(heroActor, combat, character);
const sparks = new SparkSystem(scene);
const flashes = new ImpactFlash(scene);
const waves = new ShockwaveRing(scene);
const trailStyler = new TrailStyler(combat, swordRig.trail);
const graceBase = new THREE.Vector3(-2.5, 0, 0.5);
const grace = new SiteOfGrace(scene, graceBase);
const graceEmbers = sparks.addAmbientEmitter(new THREE.Vector3(graceBase.x, 0.2, graceBase.z), { radius: 0.45 });
const graceAura = new GraceAura(scene, grace, sparks, waves);

const flaskProp = new FlaskProp(hero);
if (heroActor.usingModel && heroActor.hasAnchor('flaskGrip')) flaskProp.mountOn(heroActor.anchor('flaskGrip'));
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
    case 'hit':
      hud.log(`${e.step.id} -> ${e.target.id} -${e.result.applied.toFixed(0)}${e.result.staggered ? ' STAGGER' : ''}${e.result.killed ? ' KILLED' : ''}`);
      break;
    case 'damaged':
      hud.flashDamage();
      hud.log(`took ${e.amount.toFixed(0)} from ${e.source.id}${e.result.staggered ? ' (STAGGERED)' : ''}`);
      break;
    case 'dodgedAttack':
      hud.log(`I-FRAMES: dodged ${e.source.id}`);
      break;
    case 'parried':
      hud.log(`PARRY! deflected ${e.source.id}`);
      fov.kick('parry');
      break;
    case 'staminaDenied':
      hud.log(`no stamina for ${e.action}`);
      hud.pulseStamina();
      break;
    case 'exhausted':
      hud.log('EXHAUSTED');
      hud.pulseStamina();
      break;
    case 'staminaRecovered':
      hud.log('stamina recovered');
      break;
    case 'riposteStarted':
      hud.log('critical riposte');
      break;
    case 'riposteHit':
      hud.log(`RIPOSTE -${e.result.applied.toFixed(0)}${e.result.killed ? ' KILLED' : ''}`);
      fov.kick('riposte');
      break;
    case 'flaskStarted':
      hud.log(`Crimson Flask (${e.remaining} left)`);
      break;
    case 'healed': {
      hud.log(`+${e.amount.toFixed(0)} HP`);
      hud.flashHeal();
      healGlow = 1;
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
// public/models/boss.glb replaces the procedural rig; the skin keeps hit flash, rim light, telegraph glow and dissolve.
const bossSkin = new BossSkin();
const bossActor = await AnimatedActor.tryCreate({
  assets,
  spec: BOSS_MODEL,
  animation: BOSS_ANIMATION,
  remapMaterial: bossSkin.remap,
});
if (!bossActor) bossSkin.dispose();

const boss = new ArenaBoss(physics, scene, combat, {
  position: new THREE.Vector3(0, 0, 14),
  yaw: Math.PI,
  isFrozen: () => combat.isInHitstop,
  threat: combat,
  actor: bossActor,
  skin: bossActor ? bossSkin : null,
});
combat.register(boss);
lockOn.register(boss);
boss.onDied = () => lockOn.unregister(boss.id);
boss.onRespawned = () => lockOn.register(boss);

// Sound effects, footsteps and camera shake, driven by combat / boss events.
const shake = new CameraShake();
// Arena ash / ember motes (they heat up in phase 2) and the low-HP vignette + heartbeat.
const atmosphere = new ArenaAtmosphere(scene);
const lowHealth = new LowHealthVfx({ hud });
// Mode settings (Inner Warden / practice), the victory summary and the numbers behind it.
const modes = new GameModes();
let appliedDifficulty: GameDifficulty = 'standard';
const summaryPanel = new RunSummaryPanel();
const runStats = new RunStats({
  combat,
  boss,
  modes,
  onVictory: (summary) => {
    const firstClear = !summary.practice && !modes.cleared;
    if (!summary.practice) modes.markCleared();
    summaryPanel.show(summary, firstClear ? 'Inner Warden unlocked: press [N] at the Site of Grace' : undefined);
    hud.log(`clear time ${summary.time.toFixed(1)}s, ${summary.deaths} deaths, ${summary.damageTaken} damage taken`);
  },
});
const offModes = modes.onChange((m) => {
  hud.log(`mode: ${m.difficulty === 'innerWarden' ? 'Inner Warden' : 'Ashen Warden'}, practice ${m.practice ? 'on' : 'off'}`);
});
const feedback = new CombatFeedback({ combat, character, boss, listener: camera, shake });
const hitVfx = new HitVfx({ combat, sparks, flashes, scene, armoredIds: [boss.id] });
const healVfx = new HealVfx({ combat, sparks, flashes, waves });
// The boss .glb has no weapon trail of its own; the placeholder rig keeps its built-in one.
const bossTrail = bossActor
  ? new BossTrail(scene, boss, bossActor.anchor('weaponGrip'), { isFrozen: () => combat.isInHitstop, sparks })
  : null;
// Phase 2 (below 50% HP): roar, chest core, ignited blade and aura. Resets itself with the boss.
const bossPhaseVfx = new BossPhaseVfx({
  boss,
  sparks,
  flashes,
  waves,
  scene,
  camera,
  trail: bossTrail,
  isFrozen: () => combat.isInHitstop,
});
const bossVfx = new BossVfx({ boss, sparks, flashes, waves, scene, isFrozen: () => combat.isInHitstop });
// Posture break cue (burst, pulsing beacon while the boss is open) and the critical riposte impact.
const postureVfx = new PostureVfx({ combat, boss, sparks, flashes, waves, scene });
// Ground warning for the phase-2 burst's blast radius: fills during the roar, flashes when it goes off.
const burstWarning = new BurstWarningVfx({ boss, scene });
// Ground lane and landing zone for the phase-2 rush-slam, filled during its wind-up.
const rushWarning = new RushWarningVfx({ boss, scene });

const offBossEvents = boss.onEvent((e) => {
  switch (e.type) {
    case 'aggro':
      hud.log(`${boss.name} awakens`);
      break;
    case 'telegraph':
      hud.log(`!! ${e.attack.label}`);
      break;
    case 'postureBroken':
      hud.log('POSTURE BROKEN - riposte!');
      break;
    case 'burstHit':
      hud.log(
        e.result.parried
          ? 'BURST PARRIED'
          : e.result.dodged
            ? 'BURST dodged'
            : `BURST hit -${e.result.applied.toFixed(0)}`,
      );
      break;
    case 'guardStarted':
      hud.log('boss raises its guard');
      break;
    case 'guardBlock':
      hud.log(e.broken ? 'GUARD BROKEN' : `blocked (${e.kind})`);
      break;
    case 'phaseTransition':
      hud.log('BOSS ENRAGED - PHASE 2');
      break;
    case 'recovered':
      hud.log('boss recovers');
      break;
    case 'died':
      hud.log(`${boss.name} defeated`);
      hud.banner('felled');
      fov.kick('victory');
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
    // Mode settings take effect here (rest or respawn): the new boss tuning is in before the boss resets.
    if (modes.difficulty !== appliedDifficulty) {
      appliedDifficulty = modes.difficulty;
      boss.applyConfig(buildBossConfig(appliedDifficulty));
    }
    combat.setPractice(modes.practice);
    boss.reset();
    for (const dummy of dummies) dummy.reset();
    lockOn.clear();
    lockMarker.clear();
    feedback.onWorldReset();
    hitVfx.clear();
    healVfx.clear();
    postureVfx.clear();
    burstWarning.clear();
    rushWarning.clear();
    bossVfx.clear();
    bossPhaseVfx.clear();
    bossTrail?.clear();
    sparks.clear();
    waves.clear();
    fov.reset();
    atmosphere.reset();
    lowHealth.reset();
    runStats.reset();
    summaryPanel.reset();
    modeHud.reset();
    if (reason === 'respawn') thirdPerson.snap();
  },
  onRest: () => {
    feedback.onRest();
    graceAura.rest();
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

// Grace menu + mode tag. Changing a mode rests the player, which runs the world reset that applies it.
const modeHud = new ModeHud({
  onToggleDifficulty: () => {
    if (!modes.cleared) return false;
    modes.toggleDifficulty();
    flow.restAtGrace();
    return true;
  },
  onTogglePractice: () => {
    modes.togglePractice();
    flow.restAtGrace();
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

engine.update = (dt) => {
  shake.undo(camera); // every system below sees the un-shaken camera
  // Real-time FOV kick, applied before anything projects through the camera (lock-on, reticle, render).
  fov.update(dt);
  fov.apply(camera);
  if (input.consumePressed('lockOn')) lockOn.toggleLockOn(camera, undefined, undefined, hasLineOfSight);
  if (input.consumePressed('targetLeft')) lockOn.cycleTarget(-1, camera, undefined, undefined, hasLineOfSight);
  if (input.consumePressed('targetRight')) lockOn.cycleTarget(1, camera, undefined, undefined, hasLineOfSight);

  flow.update(dt);
  const dodge = input.consumePressed('dodge', 80);
  const light = input.consumePressed('lightAttack', 80);
  const heavy = input.consumePressed('heavyAttack', 80);
  const flask = input.consumePressed('flask', 80);
  const parry = input.consumePressed('parry', 80);
  if (input.consumePressed('toggleControls')) hud.toggleControls();
  if (flow.acceptsInput) {
    if (dodge) combat.queueAction('dodge');
    if (light) combat.queueAction('light');
    if (heavy) combat.queueAction('heavy');
    if (flask) combat.queueAction('flask');
    if (parry) combat.queueAction('parry');
  }
  combat.setAimTarget(lockOn.getTargetPoint(aimPoint));

  combat.update(dt);
  physics.step(dt, (fixedDt) => {
    combat.fixedUpdate(fixedDt);
    boss.fixedUpdate(fixedDt);
    character.fixedUpdate(fixedDt);
  });
  runStats.update(dt); // events from the fixed steps above have fired: finish a pending victory summary
  character.update(dt, physics.alpha);
  animator.update(dt); // poses the hero (and hand bone) before the sword / trail sample it
  swordRig.update(dt, physics.alpha);
  // Hold the boss's pose and hit flash during the player's hit-stop, matching its frozen fixedUpdate.
  boss.update(combat.isInHitstop ? 0 : dt, physics.alpha);
  feedback.update(dt);
  thirdPerson.update(dt);
  lockOn.update(camera, dt, hasLineOfSight);
  const lockedBoss = lockOn.activeTarget?.id === boss.id;
  lockMarker.update(dt, lockOn, lockedBoss ? (boss.postureBroken ? 'broken' : boss.state === 'telegraph' ? 'danger' : 'normal') : 'normal');

  for (const dummy of dummies) dummy.update(dt);
  grace.update(dt);
  graceAura.setNear(flow.prompt !== null);
  graceAura.update(dt);
  sparks.update(dt);
  flashes.update(dt, camera);
  waves.update(dt);
  bossVfx.update(dt);
  bossPhaseVfx.update(dt);
  hitVfx.update(dt);
  healVfx.update(dt);
  postureVfx.update(dt);
  burstWarning.update(dt);
  rushWarning.update(dt);
  // Motes cool and sink in phase 1; they warm up during the roar (0.6) and burn at full heat once phase 2 is running.
  const heat = boss.isAlive ? (boss.state === 'roar' ? 0.6 : boss.phase === 2 ? 1 : 0) : 0;
  atmosphere.update(dt, character.position, heat);
  lowHealth.update(dt, combat.hp / combat.maxHp, combat.isAlive && boss.isAlive);
  bossTrail?.update(dt);
  trailStyler.update(dt);
  hitbox.update();
  flaskProp.update(combat);
  healGlow = Math.max(0, healGlow - dt * 1.8);
  healLight.intensity = 30 * healGlow;
  summaryPanel.update(dt);
  modeHud.update({ difficulty: modes.difficulty, practice: modes.practice, innerWardenUnlocked: modes.cleared }, flow.prompt !== null);
  hud.update(
    {
      player: {
        hp: combat.hp,
        maxHp: combat.maxHp,
        stamina: combat.stamina,
        maxStamina: combat.maxStamina,
        exhausted: combat.isExhausted,
        staminaRecover: combat.staminaRecoverRatio,
        flasks: combat.flasks,
        maxFlasks: combat.maxFlasks,
      },
      boss: boss.isEngaged
        ? {
            name: boss.name,
            hp: boss.hp,
            maxHp: boss.maxHp,
            poise: boss.poise,
            maxPoise: boss.maxPoise,
            broken: boss.postureBroken,
            riposteReady: boss.isRiposteReady,
            guarding: boss.isGuarding,
          }
        : null,
      reticle: lockOn.indicator,
      prompt: flow.prompt ?? (flow.acceptsInput && combat.canRiposte ? '[F / G] Critical Riposte' : null),
    },
    dt,
  );
  shake.apply(camera, dt);
};

engine.start();

import.meta.hot?.dispose(() => {
  window.removeEventListener('keydown', onDebugKey);
  offCombatEvents();
  offBossEvents();
  feedback.dispose();
  hitVfx.dispose();
  healVfx.dispose();
  postureVfx.dispose();
  burstWarning.dispose();
  rushWarning.dispose();
  bossTrail?.dispose();
  graceAura.dispose();
  atmosphere.dispose();
  lowHealth.dispose();
  runStats.dispose();
  summaryPanel.dispose();
  modeHud.dispose();
  offModes();
  modes.dispose();
  audioControls.destroy();
  bossVfx.dispose();
  bossPhaseVfx.dispose();
  waves.dispose();
  trailStyler.dispose();
  flashes.dispose();
  boss.dispose();
  flow.dispose();
  flaskProp.dispose();
  healLight.removeFromParent();
  offSwing();
  animator.dispose();
  swordRig.dispose();
  heroActor.dispose();
  arena?.dispose();
  disposeTextureSet(groundTextures);
  groundMaterial.dispose();
  gridTexture.dispose();
  graceEmbers.remove();
  sparks.dispose();
  grace.dispose();
  hitbox.dispose();
  hud.dispose();
  for (const dummy of dummies) dummy.dispose();
  thirdPerson.dispose();
  lockMarker.dispose();
  character.dispose();
  input.dispose();
  physics.dispose();
  assets.dispose();
  engine.dispose();
});