// src/entities/player/FlaskProp.ts
import * as THREE from 'three/webgpu';
import type { CombatController } from '@/combat/CombatController';

const START = new THREE.Vector3(0.32, 0.0, 0.42);
const END = new THREE.Vector3(0.02, 0.52, 0.4);

/**
 * Small crimson flask shown while the hero drinks. By default it rises to the visor procedurally; after
 * `mountOn(anchor)` it sits in a `.glb` hand and the drink clip carries it to the mouth.
 */
export class FlaskProp {
  readonly group = new THREE.Group();

  private readonly geometries: THREE.BufferGeometry[] = [];
  private readonly materials: THREE.Material[] = [];
  private mounted = false;

  constructor(hero: THREE.Object3D) {
    const glass = new THREE.MeshStandardMaterial({
      color: 0x8a1018,
      emissive: 0xcc2020,
      emissiveIntensity: 0.9,
      roughness: 0.2,
    });
    const cork = new THREE.MeshStandardMaterial({ color: 0x5b4126, roughness: 0.9 });
    this.materials.push(glass, cork);

    const body = new THREE.CylinderGeometry(0.06, 0.075, 0.16, 12);
    const neck = new THREE.CylinderGeometry(0.03, 0.03, 0.08, 10);
    const stopper = new THREE.CylinderGeometry(0.035, 0.03, 0.04, 10);
    this.geometries.push(body, neck, stopper);

    const bodyMesh = new THREE.Mesh(body, glass);
    const neckMesh = new THREE.Mesh(neck, glass);
    neckMesh.position.y = 0.12;
    const stopperMesh = new THREE.Mesh(stopper, cork);
    stopperMesh.position.y = 0.18;
    this.group.add(bodyMesh, neckMesh, stopperMesh);
    this.group.visible = false;
    hero.add(this.group);
  }

  /** Attaches the flask to a hand anchor (see `ANCHORS.flaskGrip`); the animation then does all the moving. */
  mountOn(anchor: THREE.Object3D): void {
    this.group.removeFromParent();
    this.group.position.set(0, 0, 0);
    this.group.rotation.set(0, 0, 0);
    anchor.add(this.group);
    this.mounted = true;
  }

  update(combat: CombatController): void {
    const drinking = combat.state === 'drink';
    this.group.visible = drinking;
    if (!drinking || this.mounted) return;
    const p = combat.drinkProgress;
    const eased = p * p * (3 - 2 * p);
    this.group.position.lerpVectors(START, END, eased);
    this.group.rotation.set(-1.1 * eased, 0, -0.25 * (1 - eased));
  }

  dispose(): void {
    this.group.removeFromParent();
    for (const g of this.geometries) g.dispose();
    for (const m of this.materials) m.dispose();
  }
}