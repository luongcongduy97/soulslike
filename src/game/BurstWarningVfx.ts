// src/game/BurstWarningVfx.ts
import * as THREE from 'three/webgpu';
import type { BossEvent } from '@/ai/BossTypes';
import type { ArenaBoss } from '@/entities/bosses/ArenaBoss';

export interface BurstWarningVfxOptions {
  boss: ArenaBoss;
  scene: THREE.Object3D;
}

type Stage = 'off' | 'warn' | 'burst';

const WARN_COLOR = new THREE.Color(0xff5a2a);
const BURST_COLOR = new THREE.Color(0xfff0d0);
/** Seconds the ring takes to flash out after the burst goes off. */
const BURST_FADE = 0.3;
/** Lift above the floor so the ring does not z-fight with the ground. */
const GROUND_LIFT = 0.05;

/**
 * Ground warning for the phase-2 burst's shockwave. When the roar starts it draws the blast radius around the
 * boss: a pulsing edge (faster as the burst nears) and a disc that fills outward until it reaches the edge exactly at
 * the burst, which is when the damage lands. Then it flashes out. The radius comes from the boss's events, so the
 * ring is always the real blast area: stand outside it, roll through the burst moment, or parry it.
 * Pure visual; call `update(dt)` every frame with real time and `clear()` on rest / respawn.
 */
export class BurstWarningVfx {
  private readonly o: BurstWarningVfxOptions;
  private readonly root = new THREE.Group();
  private readonly edgeGeometry = new THREE.RingGeometry(0.96, 1, 72);
  private readonly fillGeometry = new THREE.CircleGeometry(1, 48);
  private readonly edgeMaterial: THREE.MeshBasicMaterial;
  private readonly fillMaterial: THREE.MeshBasicMaterial;
  private readonly fill: THREE.Mesh;
  private readonly offBoss: () => void;
  private readonly position = new THREE.Vector3();
  private stage: Stage = 'off';
  private radius = 6;
  private clock = 0;
  private fade = 0;

  constructor(options: BurstWarningVfxOptions) {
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
    this.edgeMaterial = make(0);
    this.fillMaterial = make(0);

    // Ring and circle geometries face +z; tilt them flat onto the floor.
    const tilt = new THREE.Group();
    tilt.rotation.x = -Math.PI / 2;
    const edge = new THREE.Mesh(this.edgeGeometry, this.edgeMaterial);
    edge.renderOrder = 4;
    this.fill = new THREE.Mesh(this.fillGeometry, this.fillMaterial);
    this.fill.renderOrder = 4;
    tilt.add(edge, this.fill);

    this.root.add(tilt);
    this.root.visible = false;
    options.scene.add(this.root);
    this.offBoss = options.boss.onEvent((event) => this.onBossEvent(event));
  }

  update(dt: number): void {
    if (this.stage === 'off') return;
    this.clock += dt;
    const { boss } = this.o;

    boss.object.getWorldPosition(this.position);
    this.root.position.set(this.position.x, this.position.y + GROUND_LIFT, this.position.z);
    this.root.scale.setScalar(this.radius);

    if (this.stage === 'warn') {
      const progress = boss.burstProgress;
      this.fill.scale.setScalar(Math.max(progress, 1e-3));
      this.edgeMaterial.color.copy(WARN_COLOR);
      this.fillMaterial.color.copy(WARN_COLOR);
      this.fillMaterial.opacity = 0.1 + 0.28 * progress;
      this.edgeMaterial.opacity = 0.45 + 0.4 * (0.5 + 0.5 * Math.sin(this.clock * (8 + 14 * progress)));
      return;
    }

    // Burst: the disc is full and the whole ring flashes white, then fades.
    this.fade = Math.max(0, this.fade - dt / BURST_FADE);
    this.fill.scale.setScalar(1);
    this.edgeMaterial.color.copy(BURST_COLOR);
    this.fillMaterial.color.copy(BURST_COLOR);
    this.fillMaterial.opacity = 0.45 * this.fade;
    this.edgeMaterial.opacity = this.fade;
    if (this.fade <= 0) this.clear();
  }

  /** Hides the ring at once (rest / respawn, boss reset or death). */
  clear(): void {
    this.stage = 'off';
    this.fade = 0;
    this.root.visible = false;
  }

  dispose(): void {
    this.offBoss();
    this.root.removeFromParent();
    this.o.scene.remove(this.root);
    this.edgeGeometry.dispose();
    this.fillGeometry.dispose();
    this.edgeMaterial.dispose();
    this.fillMaterial.dispose();
  }

  private onBossEvent(event: BossEvent): void {
    switch (event.type) {
      case 'phaseTransition':
        this.radius = event.burstRadius;
        this.stage = 'warn';
        this.clock = 0;
        this.root.visible = true;
        break;
      case 'phaseBurst':
        this.radius = event.radius;
        this.stage = 'burst';
        this.fade = 1;
        this.root.visible = true;
        break;
      case 'reset':
      case 'died':
        this.clear();
        break;
      default:
        break;
    }
  }
}