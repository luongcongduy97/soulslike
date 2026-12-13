// src/assets/ModelSpecs.ts
//
// Everything you tune when dropping in your own assets lives here:
//   public/models/player.glb   public/models/boss.glb   public/models/arena.glb
//   public/textures/*.ktx2
// Missing files are fine - the game keeps its placeholder meshes.
import type { AnimationConfig } from '@/character/AnimationRig';
import type { ModelSpec } from '@/assets/ModelLoader';
import type { EnvironmentSpec } from '@/world/EnvironmentLoader';
import type { TextureSetSpec } from '@/assets/TextureUtils';

const BASE = import.meta.env.BASE_URL;
export const MODEL_DIR = `${BASE}models`;
export const TEXTURE_DIR = `${BASE}textures`;

/** Anchor names the rest of the game asks for. */
export const ANCHORS = {
  weaponGrip: 'weaponGrip',
  /** Left hand: holds the crimson flask while drinking. */
  flaskGrip: 'flaskGrip',
  head: 'head',
} as const;

const RIGHT_HAND = ['righthand', 'hand_r', 'handr', 'rhand', 'handright'];
const LEFT_HAND = ['lefthand', 'hand_l', 'handl', 'lhand', 'handleft'];
const HEAD = ['head'];

// --- Player --------------------------------------------------------------

export const PLAYER_MODEL: ModelSpec = {
  url: `${MODEL_DIR}/player.glb`,
  targetHeight: 1.7, // CharacterController capsule: 2 * 0.5 + 2 * 0.35
  pivot: 'center', // hero group origin = capsule centre (CENTER_OFFSET above the feet)
  yawOffset: 0, // Math.PI if the model faces the wrong way
  textures: [
    {
      match: null,
      set: {
        map: `${TEXTURE_DIR}/player_albedo.ktx2`,
        normalMap: `${TEXTURE_DIR}/player_normal.ktx2`,
        orm: `${TEXTURE_DIR}/player_orm.ktx2`,
        emissiveMap: `${TEXTURE_DIR}/player_emissive.ktx2`,
      },
    },
  ],
  anchors: {
    // SwordRig mounts here: the sword's blade runs along +Z, so the anchor's +Z is rotated onto the
    // hand bone's +Y (fingers axis on most rigs). Tune rotation / offset until the grip looks right.
    // SwordRig creates its own trail base / tip anchors on the sword, so none are needed here.
    [ANCHORS.weaponGrip]: { bones: RIGHT_HAND, rotation: [-Math.PI / 2, 0, 0], fallback: [-0.46, 0.2, 0.12] },
    // FlaskProp mounts here (flask's +Y = up the bottle). The drink clip carries it to the mouth.
    [ANCHORS.flaskGrip]: { bones: LEFT_HAND, fallback: [0.32, 0, 0.42] },
  },
};

export type PlayerAnimState =
  | 'idle'
  | 'walk'
  | 'run'
  | 'dodge'
  | 'light'
  | 'heavy'
  | 'drink'
  | 'parry'
  | 'hitstun'
  | 'stagger'
  | 'death';

export const PLAYER_ANIMATION: AnimationConfig<PlayerAnimState> = {
  initial: 'idle',
  rootMotionBones: ['hips', 'pelvis', 'root'],
  states: {
    idle: {
      clips: [['idle', 'idle_loop', 'breathing', 'stand']],
      loop: true,
      fade: 0.25,
      procedural: 'idle',
      fallbackDuration: 2,
    },
    walk: {
      clips: [['walk', 'walk_forward', 'walkfwd']],
      loop: true,
      fade: 0.2,
      speed: 0.7,
      fallbackTo: 'run',
      procedural: 'walk',
      fallbackDuration: 1,
    },
    run: {
      clips: [['run', 'run_forward', 'jog', 'sprint']],
      loop: true,
      fade: 0.2,
      fallbackTo: 'walk',
      procedural: 'run',
      fallbackDuration: 0.7,
    },
    dodge: {
      // variant 0 = roll, variant 1 = backstep (falls back to the roll when there is no backstep clip)
      clips: [
        ['dodge_roll', 'roll', 'dodge', 'evade'],
        ['backstep', 'back_step', 'dodge_back', 'step_back'],
      ],
      loop: false,
      fade: 0.08,
      procedural: 'roll',
      fallbackDuration: 0.55,
      windows: [{ name: 'iframes', start: 0.05, end: 0.6 }],
    },
    light: {
      // One alias list per combo step; steps with no matching clip are skipped.
      clips: [
        ['light_attack_1', 'lightattack1', 'attack_light_1', 'slash_1', 'attack_1', 'light1', 'light_attack', 'attack'],
        ['light_attack_2', 'lightattack2', 'attack_light_2', 'slash_2', 'attack_2', 'light2'],
        ['light_attack_3', 'lightattack3', 'attack_light_3', 'slash_3', 'attack_3', 'light3'],
      ],
      loop: false,
      fade: 0.08,
      procedural: 'strike',
      fallbackDuration: 0.6,
      windows: [
        { name: 'active', start: 0.3, end: 0.55 },
        { name: 'recovery', start: 0.55, end: 1 },
      ],
    },
    heavy: {
      clips: [['heavy_attack', 'attack_heavy', 'heavy', 'slam', 'overhead']],
      loop: false,
      fade: 0.1,
      speed: 0.85,
      fallbackTo: 'light',
      procedural: 'strike',
      fallbackDuration: 0.95,
      windows: [
        { name: 'active', start: 0.45, end: 0.68 },
        { name: 'recovery', start: 0.68, end: 1 },
      ],
    },
    parry: {
      // A dedicated clip if the model ships one; otherwise it borrows the light slash (variant 1) as the deflect swing.
      clips: [['parry', 'deflect', 'block', 'guard', 'parry_1']],
      loop: false,
      fade: 0.05,
      fallbackTo: 'light',
      procedural: 'strike',
      fallbackDuration: 0.5,
      windows: [{ name: 'active', start: 0.1, end: 0.45 }],
    },
    drink: {
      clips: [['drink', 'flask', 'estus', 'heal', 'use_item']],
      loop: false,
      fade: 0.15,
      procedural: 'drink',
      fallbackDuration: 1.2,
    },
    hitstun: {
      clips: [['hit', 'hit_reaction', 'hurt', 'damage', 'flinch']],
      loop: false,
      fade: 0.06,
      procedural: 'recoil',
      fallbackDuration: 0.35,
    },
    stagger: {
      clips: [['stagger', 'stunned', 'stun', 'knockback', 'hit_heavy']],
      loop: false,
      fade: 0.1,
      fallbackTo: 'hitstun',
      procedural: 'recoil',
      fallbackDuration: 0.9,
    },
    death: {
      clips: [['death', 'die', 'dying', 'dead', 'defeat']],
      loop: false,
      fade: 0.15,
      procedural: 'collapse',
      fallbackDuration: 1.4,
    },
  },
};

// --- Arena boss ----------------------------------------------------------

export const BOSS_MODEL: ModelSpec = {
  url: `${MODEL_DIR}/boss.glb`,
  targetHeight: 2.8, // ArenaBoss capsule: 2 * HALF_HEIGHT (0.8) + 2 * RADIUS (0.6); raise it for a taller model
  pivot: 'feet', // ArenaBoss.object has its origin at the feet
  yawOffset: 0,
  textures: [
    {
      match: null,
      set: {
        map: `${TEXTURE_DIR}/boss_albedo.ktx2`,
        normalMap: `${TEXTURE_DIR}/boss_normal.ktx2`,
        orm: `${TEXTURE_DIR}/boss_orm.ktx2`,
        emissiveMap: `${TEXTURE_DIR}/boss_emissive.ktx2`,
      },
    },
  ],
  anchors: {
    // BossTrail rides this anchor and needs its +Z along the blade, rotated onto the hand bone's +Y exactly like the
    // player's grip above. Tune the rotation if the trail points the wrong way (BossTrail's distances are in metres).
    [ANCHORS.weaponGrip]: { bones: RIGHT_HAND, rotation: [-Math.PI / 2, 0, 0], fallback: [0.7, 1.4, 0.4] },
    [ANCHORS.head]: { bones: HEAD, fallback: [0, 2.5, 0.2] },
  },
};

export type BossAnimState =
  | 'idle'
  | 'chase'
  | 'strafe'
  | 'telegraph'
  | 'attack'
  | 'guard'
  | 'recovery'
  | 'stagger'
  | 'dead';

export const BOSS_ANIMATION: AnimationConfig<BossAnimState> = {
  initial: 'idle',
  rootMotionBones: ['hips', 'pelvis', 'root'],
  states: {
    idle: {
      clips: [['idle', 'boss_idle', 'idle_combat']],
      loop: true,
      fade: 0.3,
      procedural: 'idle',
      fallbackDuration: 2.4,
    },
    chase: {
      clips: [['run', 'chase', 'walk_forward', 'walk']],
      loop: true,
      fade: 0.2,
      procedural: 'walk',
      fallbackDuration: 1,
    },
    strafe: {
      clips: [['strafe', 'walk_left', 'side_step', 'circle', 'walk']],
      loop: true,
      fade: 0.25,
      speed: 0.8,
      procedural: 'walk',
      fallbackDuration: 1.1,
    },
    telegraph: {
      // Variants follow the boss config's attack order: sweep, slam, thrust.
      clips: [
        ['telegraph_sweep', 'windup_sweep', 'sweep_windup', 'telegraph', 'windup', 'wind_up', 'roar', 'charge', 'raise'],
        ['telegraph_slam', 'windup_slam', 'slam_windup'],
        ['telegraph_thrust', 'windup_thrust', 'thrust_windup'],
      ],
      loop: false,
      fade: 0.12,
      procedural: 'windup',
      fallbackDuration: 0.8,
      markers: [{ name: 'telegraph', at: 0 }],
    },
    attack: {
      // Variants follow the boss config's attack order: sweep, slam, thrust.
      clips: [
        ['attack_sweep', 'sweep', 'swing', 'attack_1', 'attack'],
        ['attack_slam', 'slam', 'smash', 'overhead', 'attack_2'],
        ['attack_thrust', 'thrust', 'lunge', 'stab', 'attack_3'],
      ],
      loop: false,
      fade: 0.06,
      procedural: 'strike',
      fallbackDuration: 0.7,
      windows: [{ name: 'active', start: 0.35, end: 0.6 }],
    },
    guard: {
      // Add a clip named guard / block / defend to boss.glb and it is used; until then the boss holds its idle loop
      // (the guard is still readable from the steel light, the HUD label and the block sparks).
      clips: [['guard', 'block', 'defend', 'guard_idle']],
      loop: true,
      fade: 0.1,
      fallbackTo: 'idle',
      procedural: 'idle',
      fallbackDuration: 1.2,
    },
    recovery: {
      clips: [['recovery', 'recover', 'idle_tired', 'exhausted', 'attack_end']],
      loop: false,
      fade: 0.2,
      procedural: 'idle',
      fallbackDuration: 0.9,
    },
    stagger: {
      clips: [['stagger', 'stunned', 'stun', 'hit_reaction', 'hit']],
      loop: false,
      fade: 0.08,
      procedural: 'recoil',
      fallbackDuration: 1.2,
    },
    dead: {
      clips: [['death', 'die', 'dead', 'defeat', 'collapse']],
      loop: false,
      fade: 0.15,
      procedural: 'collapse',
      fallbackDuration: 2,
    },
  },
};

// --- Level ----------------------------------------------------------------

/** Optional KTX2 set swapped onto the placeholder ground plane (tiles 30x like the canvas texture). */
export const GROUND_TEXTURES: TextureSetSpec = {
  map: `${TEXTURE_DIR}/ground_albedo.ktx2`,
  normalMap: `${TEXTURE_DIR}/ground_normal.ktx2`,
  orm: `${TEXTURE_DIR}/ground_orm.ktx2`,
  repeat: [30, 30],
};

export const ARENA_ENVIRONMENT: EnvironmentSpec = {
  url: `${MODEL_DIR}/arena.glb`,
  scale: 1,
  position: [0, 0, 0],
  colliders: 'proxy', // name invisible collision meshes "col_*" in Blender
  colliderPrefix: 'col_',
  noColliderPrefix: 'nocol_',
  textures: [
    {
      match: null,
      set: {
        map: `${TEXTURE_DIR}/arena_albedo.ktx2`,
        normalMap: `${TEXTURE_DIR}/arena_normal.ktx2`,
        orm: `${TEXTURE_DIR}/arena_orm.ktx2`,
        repeat: [4, 4],
      },
    },
  ],
};