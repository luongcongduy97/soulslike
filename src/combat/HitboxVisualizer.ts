// src/combat/HitboxVisualizer.ts
import * as THREE from 'three/webgpu';
import type { CombatController } from './CombatController';

const DEG = Math.PI / 180;

const buildFan = (arcDegrees: number): THREE.BufferGeometry => {
  const arc = arcDegrees * DEG;
  const segments = Math.max(4, Math.ceil(arc / 0.15));
  const positions: number[] = [0, 0, 0];
  const indices: number[] = [];
  for (let i = 0; i <= segments; i++) {
    const a = -arc / 2 + (arc * i) / segments;
    positions.push(Math.sin(a), 0, Math.cos(a));
    if (i < segments) indices.push(0, i + 1, i + 2);
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geometry.setIndex(indices);
  return geometry;
};

export class HitboxVisualizer {
  readonly mesh: THREE.Mesh;
  private readonly scene: THREE.Object3D;
  private readonly combat: CombatController;
  private readonly anchor: THREE.Object3D;
  private readonly material: THREE.MeshBasicMaterial;
  private readonly geometries = new Map<string, THREE.BufferGeometry>();

  constructor(scene: THREE.Object3D, combat: CombatController, anchor: THREE.Object3D) {
    this.scene = scene;
    this.combat = combat;
    this.anchor = anchor;
    this.material = new THREE.MeshBasicMaterial({
      color: 0xffffff,
      transparent: true,
      opacity: 0.12,
      depthWrite: false,
      side: THREE.DoubleSide,
    });
    this.mesh = new THREE.Mesh(new THREE.BufferGeometry(), this.material);
    this.mesh.visible = false;
    this.mesh.renderOrder = 10;
    scene.add(this.mesh);
  }

  update(): void {
    const step = this.combat.currentStep;
    if (!step) {
      this.mesh.visible = false;
      return;
    }
    let geometry = this.geometries.get(step.id);
    if (!geometry) {
      geometry = buildFan(step.arcDegrees);
      this.geometries.set(step.id, geometry);
    }
    const active = this.combat.hitboxActive;
    this.mesh.geometry = geometry;
    this.mesh.scale.setScalar(step.range);
    this.mesh.position.set(this.anchor.position.x, this.anchor.position.y - 0.8, this.anchor.position.z);
    this.mesh.rotation.y = this.combat.attackAimYaw;
    this.material.opacity = active ? 0.55 : 0.12;
    this.material.color.setHex(active ? 0xff3b30 : 0xffffff);
    this.mesh.visible = true;
  }

  dispose(): void {
    this.scene.remove(this.mesh);
    for (const geometry of this.geometries.values()) geometry.dispose();
    this.material.dispose();
  }
}