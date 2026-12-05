import * as THREE from 'three/webgpu';
import { Engine } from '@/core/Engine';
import { AssetLoader } from '@/core/AssetLoader';
import { InputManager } from '@/core/InputManager';
import { PhysicsWorld } from '@/physics/PhysicsWorld';
import { CharacterController } from '@/character/CharacterController';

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
const cameraOffset = new THREE.Vector3(0, 5, 9);
camera.position.copy(spawn).add(cameraOffset);
camera.lookAt(spawn.x, spawn.y + 1, spawn.z);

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

const input = new InputManager();
const character = new CharacterController(physics, input, camera, hero, { spawn });

// const gltf = await assets.loadGLTF('/models/hero.glb');
// scene.remove(hero);
// scene.add(gltf.scene);
// const albedo = await assets.loadKTX2('/textures/stone_albedo.ktx2');
// albedo.wrapS = albedo.wrapT = THREE.RepeatWrapping;
// albedo.repeat.set(30, 30);
// (ground.material as THREE.MeshStandardMaterial).map = albedo;
// gltf.scene.traverse((o) => { if (o instanceof THREE.Mesh) physics.createTrimeshFromMesh(o); });

const cameraTarget = new THREE.Vector3();

engine.update = (dt) => {
  physics.step(dt, (fixedDt) => character.fixedUpdate(fixedDt));
  character.update(dt, physics.alpha);
  cameraTarget.copy(hero.position).add(cameraOffset);
  camera.position.lerp(cameraTarget, 1 - Math.exp(-6 * dt));
};

engine.start();

import.meta.hot?.dispose(() => {
  character.dispose();
  input.dispose();
  physics.dispose();
  assets.dispose();
  engine.dispose();
});