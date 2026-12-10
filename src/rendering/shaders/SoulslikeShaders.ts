// src/rendering/shaders/SoulslikeShaders.ts
import * as THREE from 'three/webgpu';
import {
  abs,
  float,
  mix,
  mx_noise_float,
  normalMap,
  normalView,
  oneMinus,
  positionLocal,
  positionViewDirection,
  saturate,
  sin,
  smoothstep,
  step,
  texture,
  time,
  uniform,
  uv,
  vec2,
  vec3,
} from 'three/tsl';

const floatUniform = (value: number) => uniform(value);
const colorUniform = (value: THREE.ColorRepresentation) => uniform(new THREE.Color(value));

export type FloatUniform = ReturnType<typeof floatUniform>;
export type ColorUniform = ReturnType<typeof colorUniform>;

/** Fragments whose dissolve visibility drops to this value or below are discarded. */
const ALPHA_CUTOFF = 0.01;

/** Discards faded fragments in the main pass and the shadow pass so a dissolving mesh stops casting its full shadow. */
const applyCutout = (material: THREE.MeshStandardNodeMaterial, visibility: ReturnType<typeof buildDissolve>['visibility']): void => {
  material.opacityNode = visibility;
  material.alphaTest = Math.max(material.alphaTest, ALPHA_CUTOFF);
  material.maskShadowNode = visibility.greaterThan(ALPHA_CUTOFF);
};

// ---------------------------------------------------------------------------
// Dissolve
// ---------------------------------------------------------------------------

export interface DissolveOptions {
  /** Initial dissolve progress, 0 (intact) to 1 (gone). */
  amount?: number;
  edgeColor?: THREE.ColorRepresentation;
  /** Width of the ember band in noise units (0..1). */
  edgeWidth?: number;
  edgeIntensity?: number;
  /** Object-space frequency of the 3D noise. */
  noiseScale?: number;
  /** 0 = pure noise, 1 = dissolve strictly bottom-to-top. */
  verticalBias?: number;
  /** Local-space mesh height, used to normalise `verticalBias`. */
  height?: number;
}

export interface DissolveUniforms {
  uDissolve: FloatUniform;
  uEdgeColor: ColorUniform;
  uEdgeWidth: FloatUniform;
  uEdgeIntensity: FloatUniform;
  uNoiseScale: FloatUniform;
  uVerticalBias: FloatUniform;
  uHeight: FloatUniform;
}

const createDissolveUniforms = (options: DissolveOptions = {}): DissolveUniforms => ({
  uDissolve: floatUniform(options.amount ?? 0),
  uEdgeColor: colorUniform(options.edgeColor ?? 0xff5a14),
  uEdgeWidth: floatUniform(options.edgeWidth ?? 0.08),
  uEdgeIntensity: floatUniform(options.edgeIntensity ?? 5),
  uNoiseScale: floatUniform(options.noiseScale ?? 2.4),
  uVerticalBias: floatUniform(options.verticalBias ?? 0),
  uHeight: floatUniform(options.height ?? 2),
});

const buildDissolve = (u: DissolveUniforms) => {
  const p = positionLocal.mul(u.uNoiseScale);
  const coarse = mx_noise_float(p).mul(0.35).add(0.5);
  const fine = mx_noise_float(p.mul(2.3)).mul(0.15);
  const noise = smoothstep(0.2, 0.8, coarse.add(fine));
  const heightGradient = saturate(positionLocal.y.div(u.uHeight).add(0.5));
  const pattern = mix(noise, heightGradient, u.uVerticalBias);

  // visibility is 0 at the burn front: <= 0 is discarded, [0, edgeWidth) is the ember band.
  const cut = u.uDissolve.mul(u.uEdgeWidth.add(1.0));
  const visibility = pattern.sub(cut).add(u.uEdgeWidth);

  const emberMask = oneMinus(smoothstep(0.0, u.uEdgeWidth, visibility)).mul(step(0.0001, u.uDissolve));
  const hot = mix(u.uEdgeColor, vec3(1.0, 0.85, 0.45), emberMask.pow(3.0));
  const flicker = sin(time.mul(28.0).add(pattern.mul(24.0))).mul(0.2).add(0.8);
  const ember = hot.mul(emberMask).mul(u.uEdgeIntensity).mul(flicker);

  const scorch = oneMinus(smoothstep(0.0, u.uEdgeWidth.mul(3.0), visibility)).mul(smoothstep(0.0, 0.1, u.uDissolve));
  const charFactor = oneMinus(scorch.mul(0.85));

  return { visibility, ember, charFactor };
};

/**
 * Node modifier: adds an ember dissolve to an existing standard node material.
 * Adds to `emissiveNode`, replaces `opacityNode`, and enables alpha-test discard (main and shadow pass).
 * It does not char the base color; use `createDissolveMaterial` / `createEnemyMaterial` for that.
 */
export const applyDissolve = (material: THREE.MeshStandardNodeMaterial, options: DissolveOptions = {}): DissolveUniforms => {
  const uniforms = createDissolveUniforms(options);
  const graph = buildDissolve(uniforms);
  const existingEmissive = material.emissiveNode ? vec3(material.emissiveNode as THREE.Node<'vec3'>) : vec3(0.0);
  material.emissiveNode = existingEmissive.add(graph.ember);
  applyCutout(material, graph.visibility);
  return uniforms;
};

export interface DissolveMaterialOptions extends DissolveOptions {
  color?: THREE.ColorRepresentation;
  roughness?: number;
  metalness?: number;
}

export interface DissolveMaterialHandle {
  readonly material: THREE.MeshStandardNodeMaterial;
  readonly uniforms: DissolveUniforms;
  setAmount(amount: number): void;
}

export const createDissolveMaterial = (options: DissolveMaterialOptions = {}): DissolveMaterialHandle => {
  const material = new THREE.MeshStandardNodeMaterial({
    roughness: options.roughness ?? 0.8,
    metalness: options.metalness ?? 0.1,
  });
  const uniforms = createDissolveUniforms(options);
  const graph = buildDissolve(uniforms);
  const base = colorUniform(options.color ?? 0x7a3b2e);

  material.colorNode = base.mul(graph.charFactor);
  material.emissiveNode = graph.ember;
  applyCutout(material, graph.visibility);

  return {
    material,
    uniforms,
    setAmount: (amount) => {
      uniforms.uDissolve.value = THREE.MathUtils.clamp(amount, 0, 1);
    },
  };
};

// ---------------------------------------------------------------------------
// Enemy: hit flash + rim light + dissolve
// ---------------------------------------------------------------------------

export interface EnemyMaterialOptions {
  /** Base colour; multiplied with `map` when one is given (use white for an untinted texture). */
  color?: THREE.ColorRepresentation;
  /** Constant self-illumination (eyes, runes, a glowing core). Fades out with the dissolve. */
  emissive?: THREE.ColorRepresentation;
  emissiveIntensity?: number;
  /** sRGB albedo, e.g. a `.ktx2` loaded through `AssetLoader.loadKTX2`. */
  map?: THREE.Texture | null;
  normalMap?: THREE.Texture | null;
  normalScale?: number;
  /** glTF-packed occlusion (R) / roughness (G) / metalness (B). Replaces the scalar roughness and metalness. */
  orm?: THREE.Texture | null;
  roughness?: number;
  metalness?: number;
  flashColor?: THREE.ColorRepresentation;
  flashIntensity?: number;
  /** Exponential decay rate of the hit flash per second. */
  flashDecay?: number;
  rimColor?: THREE.ColorRepresentation;
  rimPower?: number;
  rimIntensity?: number;
  /** Glow colour used to telegraph an incoming attack (see `setTelegraph`). */
  telegraphColor?: THREE.ColorRepresentation;
  telegraphIntensity?: number;
  dissolve?: DissolveOptions;
}

export interface EnemyUniforms extends DissolveUniforms {
  uBaseColor: ColorUniform;
  uHitFlash: FloatUniform;
  uFlashColor: ColorUniform;
  uFlashIntensity: FloatUniform;
  uRimColor: ColorUniform;
  uRimPower: FloatUniform;
  uRimIntensity: FloatUniform;
  uTelegraph: FloatUniform;
  uTelegraphColor: ColorUniform;
  uTelegraphIntensity: FloatUniform;
}

export interface EnemyMaterialHandle {
  readonly material: THREE.MeshStandardNodeMaterial;
  readonly uniforms: EnemyUniforms;
  readonly dissolveAmount: number;
  /** Starts (or retriggers) a hit flash; call from the damage callback. */
  trigger(strength?: number): void;
  /** Sets the pulsing wind-up glow, 0 (off) to 1 (full). Drive it every frame while telegraphing. */
  setTelegraph(strength: number): void;
  /** Animates `uDissolve` from its current value to 1 over `duration` seconds. */
  startDissolve(duration: number): void;
  resetDissolve(): void;
  /** Per frame: decays the flash and advances a running dissolve. */
  update(dt: number): void;
  dispose(): void;
}

export const createEnemyMaterial = (options: EnemyMaterialOptions = {}): EnemyMaterialHandle => {
  const material = new THREE.MeshStandardNodeMaterial({
    roughness: options.roughness ?? 0.8,
    metalness: options.metalness ?? 0.1,
  });

  const uniforms: EnemyUniforms = {
    ...createDissolveUniforms(options.dissolve),
    uBaseColor: colorUniform(options.color ?? 0x7a3b2e),
    uHitFlash: floatUniform(0),
    uFlashColor: colorUniform(options.flashColor ?? 0xffa63a),
    uFlashIntensity: floatUniform(options.flashIntensity ?? 3),
    uRimColor: colorUniform(options.rimColor ?? 0x7aa2e0),
    uRimPower: floatUniform(options.rimPower ?? 3),
    uRimIntensity: floatUniform(options.rimIntensity ?? 1.4),
    uTelegraph: floatUniform(0),
    uTelegraphColor: colorUniform(options.telegraphColor ?? 0xff3b1a),
    uTelegraphIntensity: floatUniform(options.telegraphIntensity ?? 3.5),
  };

  const dissolve = buildDissolve(uniforms);
  const flash = saturate(uniforms.uHitFlash);
  const flashGlow = mix(uniforms.uFlashColor, vec3(1.0, 1.0, 1.0), smoothstep(0.55, 1.0, flash));
  const glow = flashGlow.mul(flash).mul(uniforms.uFlashIntensity);

  const fresnel = oneMinus(saturate(normalView.dot(positionViewDirection))).pow(uniforms.uRimPower);
  const rim = uniforms.uRimColor.mul(fresnel).mul(uniforms.uRimIntensity).mul(oneMinus(uniforms.uDissolve));

  const pulse = sin(time.mul(18.0)).mul(0.25).add(0.75);
  const telegraphGlow = uniforms.uTelegraphColor
    .mul(saturate(uniforms.uTelegraph))
    .mul(uniforms.uTelegraphIntensity)
    .mul(pulse)
    .mul(fresnel.mul(1.6).add(0.4));

  const baseTint = options.map ? texture(options.map).rgb.mul(uniforms.uBaseColor) : uniforms.uBaseColor;
  const lit = mix(baseTint, vec3(1.0, 1.0, 1.0), flash.mul(0.35));
  material.colorNode = lit.mul(dissolve.charFactor);
  if (options.normalMap) {
    material.normalNode = normalMap(texture(options.normalMap), vec2(options.normalScale ?? 1, options.normalScale ?? 1));
  }
  if (options.orm) {
    const packed = texture(options.orm);
    material.aoNode = packed.r;
    material.roughnessNode = packed.g;
    material.metalnessNode = packed.b;
  }
  const selfGlow = new THREE.Color(options.emissive ?? 0x000000).multiplyScalar(options.emissiveIntensity ?? 1);
  const constantGlow = vec3(selfGlow.r, selfGlow.g, selfGlow.b).mul(oneMinus(uniforms.uDissolve));
  material.emissiveNode = glow.add(rim).add(telegraphGlow).add(dissolve.ember).add(constantGlow);
  applyCutout(material, dissolve.visibility);

  const decay = options.flashDecay ?? 7;
  let flashLevel = 0;
  let dissolveSpeed = 0;

  return {
    material,
    uniforms,
    get dissolveAmount(): number {
      return uniforms.uDissolve.value;
    },
    trigger: (strength = 1) => {
      flashLevel = Math.max(flashLevel, THREE.MathUtils.clamp(strength, 0, 1));
      uniforms.uHitFlash.value = flashLevel;
    },
    setTelegraph: (strength) => {
      uniforms.uTelegraph.value = THREE.MathUtils.clamp(strength, 0, 1);
    },
    startDissolve: (duration) => {
      dissolveSpeed = 1 / Math.max(duration, 1e-3);
    },
    resetDissolve: () => {
      dissolveSpeed = 0;
      uniforms.uDissolve.value = 0;
    },
    update: (dt) => {
      if (flashLevel > 0) {
        flashLevel *= Math.exp(-decay * dt);
        if (flashLevel < 0.003) flashLevel = 0;
        uniforms.uHitFlash.value = flashLevel;
      }
      if (dissolveSpeed > 0) {
        const next = Math.min(1, uniforms.uDissolve.value + dissolveSpeed * dt);
        uniforms.uDissolve.value = next;
        if (next >= 1) dissolveSpeed = 0;
      }
    },
    dispose: () => material.dispose(),
  };
};

// ---------------------------------------------------------------------------
// Grace / aura flame
// ---------------------------------------------------------------------------

export interface GraceFlameOptions {
  color?: THREE.ColorRepresentation;
  coreColor?: THREE.ColorRepresentation;
  tipColor?: THREE.ColorRepresentation;
  intensity?: number;
  speed?: number;
  noiseScale?: number;
  opacity?: number;
  /** Time offset so neighbouring flames do not animate in lockstep. */
  seed?: number;
}

export interface GraceFlameUniforms {
  uColor: ColorUniform;
  uCoreColor: ColorUniform;
  uTipColor: ColorUniform;
  uIntensity: FloatUniform;
  uSpeed: FloatUniform;
  uNoiseScale: FloatUniform;
  uOpacity: FloatUniform;
  uSeed: FloatUniform;
}

export interface GraceFlameHandle {
  readonly material: THREE.MeshBasicNodeMaterial;
  readonly uniforms: GraceFlameUniforms;
}

/** Expects UVs with v = 0 at the base and v = 1 at the tip (a standard plane or cylinder side). */
export const createGraceFlameMaterial = (options: GraceFlameOptions = {}): GraceFlameHandle => {
  const uniforms: GraceFlameUniforms = {
    uColor: colorUniform(options.color ?? 0xffa21f),
    uCoreColor: colorUniform(options.coreColor ?? 0xfff0b8),
    uTipColor: colorUniform(options.tipColor ?? 0xc23a0a),
    uIntensity: floatUniform(options.intensity ?? 2.2),
    uSpeed: floatUniform(options.speed ?? 1),
    uNoiseScale: floatUniform(options.noiseScale ?? 2.2),
    uOpacity: floatUniform(options.opacity ?? 1),
    uSeed: floatUniform(options.seed ?? Math.random() * 100),
  };

  const coord = uv();
  const h = coord.y;
  const t = time.mul(uniforms.uSpeed).add(uniforms.uSeed);
  const scale = uniforms.uNoiseScale;

  const n1 = mx_noise_float(
    vec3(coord.x.mul(scale), h.mul(scale).mul(1.6).sub(t.mul(1.4)), t.mul(0.35)),
  ).mul(0.5).add(0.5);
  const n2 = mx_noise_float(
    vec3(coord.x.mul(scale).mul(2.1).add(7.3), h.mul(scale).mul(3.4).sub(t.mul(2.2)), t.mul(0.6)),
  ).mul(0.5).add(0.5);

  const sway = sin(h.mul(4.0).sub(t.mul(2.0))).mul(0.07).mul(h);
  const x = coord.x.sub(0.5).mul(2.0).add(sway).add(n1.sub(0.5).mul(0.45).mul(h));
  const halfWidth = mix(float(0.85), float(0.06), h.pow(0.75));

  const body = oneMinus(smoothstep(halfWidth.mul(0.35), halfWidth, abs(x)));
  const baseFade = smoothstep(0.0, 0.1, h);
  const topFade = oneMinus(smoothstep(0.6, 1.0, h));
  const erosion = h.mul(0.8);
  const ragged = smoothstep(erosion.sub(0.15), erosion.add(0.15), n2.add(0.2));
  const alpha = body.mul(baseFade).mul(topFade).mul(ragged).mul(uniforms.uOpacity);

  const lower = mix(uniforms.uCoreColor, uniforms.uColor, smoothstep(0.0, 0.35, h));
  const ramp = mix(lower, uniforms.uTipColor, smoothstep(0.35, 0.95, h));
  const core = saturate(oneMinus(abs(x))).pow(3.0);
  const flicker = sin(t.mul(13.0).add(n1.mul(6.0))).mul(0.12).add(0.95);
  const rgb = ramp.add(uniforms.uCoreColor.mul(core).mul(0.35)).mul(uniforms.uIntensity).mul(flicker);

  const material = new THREE.MeshBasicNodeMaterial({
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    side: THREE.DoubleSide,
    fog: false,
  });
  material.colorNode = rgb;
  material.opacityNode = alpha;

  return { material, uniforms };
};

export interface GraceFlameCardsOptions {
  width?: number;
  height?: number;
  cards?: number;
}

/** Crossed vertical cards so the flame reads from every side; origin sits at the base. */
export const createGraceFlameCards = (material: THREE.Material, options: GraceFlameCardsOptions = {}): THREE.Group => {
  const width = options.width ?? 0.9;
  const height = options.height ?? 1.8;
  const cards = Math.max(1, options.cards ?? 2);
  const group = new THREE.Group();
  for (let i = 0; i < cards; i++) {
    const geometry = new THREE.PlaneGeometry(width, height);
    geometry.translate(0, height / 2, 0);
    const card = new THREE.Mesh(geometry, material);
    card.rotation.y = (Math.PI * i) / cards;
    card.renderOrder = 4;
    group.add(card);
  }
  return group;
};

export const disposeGraceFlameCards = (group: THREE.Group): void => {
  for (const child of group.children) {
    if (child instanceof THREE.Mesh) child.geometry.dispose();
  }
  group.removeFromParent();
};

// ---------------------------------------------------------------------------
// Weapon trail
// ---------------------------------------------------------------------------

export interface WeaponTrailMaterialOptions {
  color?: THREE.ColorRepresentation;
  coreColor?: THREE.ColorRepresentation;
  intensity?: number;
  opacity?: number;
}

export interface WeaponTrailMaterialHandle {
  readonly material: THREE.MeshBasicNodeMaterial;
  readonly uniforms: {
    uColor: ColorUniform;
    uCoreColor: ColorUniform;
    uIntensity: FloatUniform;
    uOpacity: FloatUniform;
  };
}

/** Expects ribbon UVs: u = normalised sample age (0 newest, 1 expired), v = 0 at the blade base, 1 at the tip. */
export const createWeaponTrailMaterial = (options: WeaponTrailMaterialOptions = {}): WeaponTrailMaterialHandle => {
  const uniforms = {
    uColor: colorUniform(options.color ?? 0xffa94d),
    uCoreColor: colorUniform(options.coreColor ?? 0xfff1cf),
    uIntensity: floatUniform(options.intensity ?? 2.6),
    uOpacity: floatUniform(options.opacity ?? 1),
  };

  const coord = uv();
  const age = coord.x;
  const across = coord.y;

  const ageFade = oneMinus(saturate(age)).pow(1.7);
  const baseSoft = smoothstep(0.0, 0.3, across);
  const tipGlow = smoothstep(0.35, 1.0, across);
  const streak = mx_noise_float(vec3(across.mul(6.0), age.mul(2.5).sub(time.mul(3.0)), 0.0)).mul(0.25).add(0.85);

  const alpha = ageFade.mul(baseSoft.mul(0.6).add(tipGlow.mul(0.4))).mul(streak).mul(uniforms.uOpacity);
  const rgb = mix(uniforms.uColor, uniforms.uCoreColor, tipGlow.mul(ageFade)).mul(uniforms.uIntensity);

  const material = new THREE.MeshBasicNodeMaterial({
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    side: THREE.DoubleSide,
    fog: false,
  });
  material.colorNode = rgb;
  material.opacityNode = alpha;

  return { material, uniforms };
};