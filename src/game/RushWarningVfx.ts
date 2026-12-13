// src/game/RushWarningVfx.ts
import * as THREE from 'three/webgpu';
import type { BossAttackConfig, BossEvent } from '@/ai/BossTypes';
import type { ArenaBoss } from '@/entities/bosses/ArenaBoss';

export interface RushWarningVfxOptions {
  boss: ArenaBoss;
  scene: THREE.Object3D;
}

type Stage = 'off' | 'warn' | 'go' | 'burst';

const RUSH_ID = 'rushslam';
const WARN_COLOR = new THREE.Color(0xff3a1a);
const BURST_COLOR = new THREE.Color(0xfff0d0);
/** Half the width of the rush lane, in metres (the boss's body plus a margin). */
const LANE_HALF_WIDTH = 0.9;
const BURST_FADE = 0.3;
const GROUND_LIFT = 0.05;

/**
 * Ground telegraph for the phase-2 Rush-Slam: the lane the boss will rush along and the circle where the slam
 * lands. Both fill with the wind-up (so the moment to move is clear), follow the boss's aim while it is still tracking,
 * lock when it commits, and flash white on the slam. Sizes come from the attack's own numbers, so the picture is the
 * real danger area. Pure visual; call `update(dt)` every frame with real time and `clear()` on rest / respawn.
 */
export class RushWarningVfx {
  private readonly o: RushWarningVfxOptions;
  private readonly root = new THREE.Group();
  private readonly laneGeometry = new THREE.PlaneGeometry(1, 1);
  private readonly zoneGeometry = new THREE.CircleGeometry(1, 48);
  private readonly ringGeometry = new THREE.RingGeometry(0.95, 1, 64);
  private readonly laneMaterial: THREE.MeshBasicMaterial;
  private readonly zoneMaterial: THREE.MeshBasicMaterial;
  private readonly ringMaterial: THREE.MeshBasicMaterial;
  private readonly lane: THREE.Mesh;
  private readonly laneFill: THREE.Mesh;
  private readonly zone: THREE.Mesh;
  private readonly zoneFill: THREE.Mesh;
  private readonly ring: THREE.Mesh;
  private readonly offBoss: () => void;
  private readonly position = new THREE.Vector3();
  private stage: Stage = 'off';
  private duration = 1;
  private elapsed = 0;
  private fade = 0;
  private clock = 0;

  constructor(options: RushWarningVfxOptions) {
    this.o = options;

    const make = (opacity: number): THREE.MeshBasicMaterial =>
      new THREE.MeshBasicMaterial({
        color: 0xffffff,
        transparent: true,
        opacity,
        depthWrite: false,
        side: THREE.DoubleSide,
        blending: THREE.AdditiveBlending,
        toneMapped: false,
      });
    this.laneMaterial = make(0);
    this.zoneMaterial = make(0);
    this.ringMaterial = make(0);

    // Flat on the floor; the root is turned to the boss's aim, so +z is "forward".
    this.laneGeometry.rotateX(-Math.PI / 2);
    this.zoneGeometry.rotateX(-Math.PI / 2);
    this.ringGeometry.rotateX(-Math.PI / 2);
    const mesh = (geometry: THREE.BufferGeometry, material: THREE.Material): THREE.Mesh => {
      const m = new THREE.Mesh(geometry, material);
      m.renderOrder = 4;
      this.root.add(m);
      return m;
    };
    this.lane = mesh(this.laneGeometry, this.laneMaterial);
    this.laneFill = mesh(this.laneGeometry, this.laneMaterial);
    this.zone = mesh(this.zoneGeometry, this.zoneMaterial);
    this.zoneFill = mesh(this.zoneGeometry, this.zoneMaterial);
    this.ring = mesh(this.ringGeometry, this.ringMaterial);

    this.root.visible = false;
    options.scene.add(this.root);
    this.offBoss = options.boss.onEvent((event) => this.onBossEvent(event));
  }

  update(dt: number): void {
    if (this.stage === 'off') return;
    const { boss } = this.o;
    this.clock += dt;

    boss.object.getWorldPosition(this.position);
    this.root.position.set(this.position.x, this.position.y + GROUND_LIFT, this.position.z);
    this.root.rotation.y = boss.facingYaw;

    if (this.stage === 'warn' || this.stage === 'go') {
      if (this.stage === 'warn') this.elapsed = Math.min(this.duration, this.elapsed + dt);
      const progress = this.stage === 'go' ? 1 : this.elapsed / this.duration;
      const pulse = 0.5 + 0.5 * Math.sin(this.clock * (8 + 14 * progress));
      this.setColor(WARN_COLOR);
      // Faint full lane and landing zone, plus a brighter fill growing along the lane / out from the zone's centre.
      this.laneMaterial.opacity = 0.1 + 0.22 * progress;
      this.zoneMaterial.opacity = 0.1 + 0.3 * progress;
      this.ringMaterial.opacity = 0.45 + 0.4 * pulse;
      this.setFills(progress);
      return;
    }

    // Burst: everything flashes white once, then fades.
    this.fade = Math.max(0, this.fade - dt / BURST_FADE);
    this.setColor(BURST_COLOR);
    this.setFills(1);
    this.laneMaterial.opacity = 0.35 * this.fade;
    this.zoneMaterial.opacity = 0.5 * this.fade;
    this.ringMaterial.opacity = this.fade;
    if (this.fade <= 0) this.clear();
  }

  /** Hides the warning at once (rest / respawn, boss reset or death, interrupted wind-up). */
  clear(): void {
    this.stage = 'off';
    this.fade = 0;
    this.root.visible = false;
  }

  dispose(): void {
    this.offBoss();
    this.root.removeFromParent();
    this.o.scene.remove(this.root);
    this.laneGeometry.dispose();
    this.zoneGeometry.dispose();
    this.ringGeometry.dispose();
    this.laneMaterial.dispose();
    this.zoneMaterial.dispose();
    this.ringMaterial.dispose();
  }

  private setColor(color: THREE.Color): void {
    this.laneMaterial.color.copy(color);
    this.zoneMaterial.color.copy(color);
    this.ringMaterial.color.copy(color);
  }

  /** `progress` 0..1: the lane fill grows from the boss towards the zone, the zone fill grows from its centre. */
  private setFills(progress: number): void {
    const p = Math.max(progress, 1e-3);
    this.laneFill.scale.set(LANE_HALF_WIDTH * 2, 1, this.laneLength * p);
    this.laneFill.position.set(0, 0, (this.laneLength * p) / 2);
    this.zoneFill.scale.setScalar(this.zoneRadius * p);
  }

  private laneLength = 4;
  private zoneRadius = 3;

  private arm(attack: BossAttackConfig): void {
    const shape = attack.shape;
    const forward = shape.kind === 'circle' ? shape.forward : 2.5;
    this.zoneRadius = shape.kind === 'circle' ? shape.radius : 3;
    // The rush covers `stepSpeed * stepDuration / 2` metres (its speed decays linearly to zero).
    this.laneLength = Math.max(0.5, (attack.stepSpeed * attack.stepDuration) / 2);

    this.lane.scale.set(LANE_HALF_WIDTH * 2, 1, this.laneLength);
    this.lane.position.set(0, 0, this.laneLength / 2);
    const zoneZ = this.laneLength + forward;
    this.zone.scale.setScalar(this.zoneRadius);
    this.zone.position.set(0, 0, zoneZ);
    this.zoneFill.position.set(0, 0, zoneZ);
    this.ring.scale.setScalar(this.zoneRadius);
    this.ring.position.set(0, 0, zoneZ);
  }

  private onBossEvent(event: BossEvent): void {
    switch (event.type) {
      case 'telegraph':
        if (event.attack.id === RUSH_ID) {
          this.arm(event.attack);
          this.duration = Math.max(event.attack.telegraphTime, 1e-3);
          this.elapsed = 0;
          this.clock = 0;
          this.stage = 'warn';
          this.root.visible = true;
        } else {
          this.clear();
        }
        break;
      case 'attackStarted':
        if (event.attack.id === RUSH_ID) this.stage = 'go';
        else this.clear();
        break;
      case 'strike':
        if (event.attack.id === RUSH_ID) {
          this.stage = 'burst';
          this.fade = 1;
        }
        break;
      case 'staggered':
      case 'phaseTransition':
      case 'guardStarted':
      case 'reset':
      case 'died':
        this.clear();
        break;
      default:
        break;
    }
  }
}