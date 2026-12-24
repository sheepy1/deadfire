import {
  Application,
  Assets,
  BitmapFont,
  BitmapText,
  Container,
  Sprite,
  Spritesheet,
  Texture,
} from 'pixi.js';
import type { ActiveSkillId, CoreId, ElementType, EnemyKindId, GunSkinId } from '../data';
import type {
  BattleEvent,
  BattleSnapshot,
  EnemySnapshot,
  HazardSnapshot,
  ProjectileSnapshot,
} from '../engine/types';
import {
  ARC_FRAMES,
  ATLAS_JSON_URL,
  BLIZZARD_VORTEX_FRAMES,
  CYCLONE_FRAMES,
  DRONE_FRAMES,
  FIRE_TORNADO_FRAMES,
  LAVA_ORB_FRAMES,
  MUZZLE_FLASH_FRAMES,
  chapterBgUrl,
} from './atlasManifest';
import {
  DAMAGE_STYLE_MAP,
  DamageTextAggregator,
  type DamagePopup,
} from './damageAggregator';

export const SCENE_TARGET_FPS = 60;
export const LOGICAL_VIEWPORT = {
  width: 540,
  height: 960,
} as const;

const WALL_Y = 770;
const WALL_VISUAL_Y = 778;
const WALL_SCALE_X = 1.02;
const WALL_SCALE_Y = 1.26;
const WALL_WIRE_Y = 755;

const HERO_X = 270;
const HERO_Y = 810;
const HERO_BASE_SCALE = 0.64;
const HERO_MAX_AIM_ROT = Math.PI / 6; // ±30° natural human upper-body turn
const HERO_FIRE_LIGHT_MS = 82;

const CORE_PET_X = 200;
const CORE_PET_Y = 804;
const CORE_PET_BASE_SCALE = 0.5;

const ENEMY_VISUAL_SCALE_BOOST = 1.26;

const DAMAGE_FONT_NAME = 'DeadfireDamageFont';
const DAMAGE_POOL_SIZE = 80;
const PARTICLE_POOL_SIZE = 360;
const AMBIENT_POOL_SIZE = 20;
const IMPACT_GLOW_POOL_SIZE = 24;
const GROUND_LIGHT_POOL_SIZE = 16;
const DECAL_POOL_SIZE = 24;
const SHELL_POOL_SIZE = 24;
const ARC_POOL_SIZE = 48;
const RING_POOL_SIZE = 36;
const EMP_PILLAR_POOL_SIZE = 12;

export interface BattleSceneOptions {
  container: HTMLElement;
  chapterId: 1 | 2 | 3 | 4;
  onFocusPoint?: (x: number, y: number) => void;
}

const ELEMENT_TINT: Readonly<Record<ElementType, number>> = {
  physical: 0xfde68a,
  fire: 0xf97316,
  ice: 0x38bdf8,
  electric: 0xc084fc,
  energy: 0xf472b6,
  wind: 0x34d399,
  ordnance: 0xfbbf24,
};

const CORE_AURA_TINT: Readonly<Record<CoreId, number>> = {
  core_thermo: 0xf97316,
  core_cryo: 0x38bdf8,
  core_emp: 0xc084fc,
  core_bastion: 0xfacc15,
};

const CORE_ELEMENT_MAP: Readonly<Record<CoreId, ElementType>> = {
  core_thermo: 'fire',
  core_cryo: 'ice',
  core_emp: 'electric',
  core_bastion: 'ordnance',
};

const HERO_MUZZLE_LOCAL_OFFSET: Readonly<Record<GunSkinId, { dx: number; dy: number }>> = {
  standard_rifle: { dx: 16, dy: -56 },
  twin_gatling: { dx: 18, dy: -58 },
  pulse_carbine: { dx: 17, dy: -56 },
  frostfire_twin: { dx: 17, dy: -56 },
};

// ============================================================================
// Asset Preloading Cache (Singleton memoization)
// ============================================================================

let atlasPromise: Promise<Spritesheet> | null = null;
const bgPromises = new Map<1 | 2 | 3 | 4, Promise<Texture>>();
let damageFontInstalled = false;

function loadAtlas(): Promise<Spritesheet> {
  if (!atlasPromise) {
    atlasPromise = Assets.load<Spritesheet>(ATLAS_JSON_URL).catch((err) => {
      atlasPromise = null;
      throw err;
    });
  }
  return atlasPromise;
}

function loadChapterBg(chapterId: 1 | 2 | 3 | 4): Promise<Texture> {
  let promise = bgPromises.get(chapterId);
  if (!promise) {
    promise = Assets.load<Texture>(chapterBgUrl(chapterId)).catch((err) => {
      bgPromises.delete(chapterId);
      throw err;
    });
    bgPromises.set(chapterId, promise);
  }
  return promise;
}

function ensureDamageFontInstalled(): void {
  if (damageFontInstalled) return;
  BitmapFont.install({
    name: DAMAGE_FONT_NAME,
    style: {
      fontFamily: 'Impact, "Arial Black", "PingFang SC", "Hiragino Sans GB", sans-serif',
      fontSize: 28,
      fontWeight: '900',
      fill: '#ffffff',
      stroke: { color: '#0b0f19', width: 4.5, join: 'round' },
      letterSpacing: 0.4,
    },
    chars: [
      ['0', '9'],
      ['A', 'Z'],
      '.,+-!×秒杀传送格挡免疫 ',
    ],
    resolution: 2,
    padding: 4,
  });
  damageFontInstalled = true;
}

export async function preloadBattleAssets(chapterId: 1 | 2 | 3 | 4 = 1): Promise<void> {
  await Promise.all([loadAtlas(), loadChapterBg(chapterId)]);
}

// ============================================================================
// Pooled Entity & Effect Structures (Zero per-frame allocations)
// ============================================================================

interface EnemyVisual {
  container: Container;
  body: Sprite;
  hitFlash: Sprite;
  iceOverlay: Sprite;
  burnOverlay: Sprite;
  shockOverlay: Sprite;
  bossShieldOverlay: Sprite;
  hpBg: Sprite;
  hpFill: Sprite;
  shieldFill: Sprite;
  shadow: Sprite;
  inAir: boolean;
  hitFlashMs: number;
  squashT: number;
  lastAnimPhase: number;
  lastFrameIdx: number;
  seenTick: number;
}

interface ActiveArc {
  sprite: Sprite;
  lifeMs: number;
  maxLifeMs: number;
  swapElapsedMs: number;
  frameIdx: number;
}

interface ActiveRing {
  ring: Sprite;
  cloud: Sprite;
  flash: Sprite;
  lifeMs: number;
  maxLifeMs: number;
  startScale: number;
  endScale: number;
  cloudBaseScale: number;
  flashBaseScale: number;
  cloudVRot: number;
}

interface TornadoVisual {
  funnel: Sprite;
  groundShadow: Sprite;
  groundAura: Sprite;
  ringContainer: Container;
  outerRing: Sprite;
  innerDarkRing: Sprite;
}

interface ActiveEmpPillar {
  pillar: Sprite;
  coreFlash: Sprite;
  groundSpot: Sprite;
  ringContainer: Container;
  groundRing: Sprite;
  lifeMs: number;
  maxLifeMs: number;
  targetX: number;
  targetY: number;
  baseScaleX: number;
  baseScaleY: number;
  ringTargetScale: number;
  strobeSeed: number;
}

interface ActiveImpactGlow {
  sprite: Sprite;
  lifeMs: number;
  maxLifeMs: number;
  startScale: number;
  endScale: number;
  maxAlpha: number;
}

interface ActiveGroundLight {
  sprite: Sprite;
  lifeMs: number;
  maxLifeMs: number;
  startScale: number;
  endScale: number;
  maxAlpha: number;
}

interface ActiveDecal {
  sprite: Sprite;
  lifeMs: number;
  maxLifeMs: number;
  baseAlpha: number;
}

interface ActiveShell {
  sprite: Sprite;
  x: number;
  y: number;
  vx: number;
  vy: number;
  floorY: number;
  vRot: number;
  bounces: number;
  lifeMs: number;
  maxLifeMs: number;
}

interface ActiveParticle {
  sprite: Sprite;
  vx: number;
  vy: number;
  gravity: number;
  drag: number;
  vRot: number;
  lifeMs: number;
  maxLifeMs: number;
  startScale: number;
  endScale: number;
  baseAlpha: number;
  spiralCenterX: number;
  spiralRadius: number;
  spiralRadiusVel: number;
  spiralAngle: number;
  spiralAngVel: number;
}

interface AmbientParticle {
  sprite: Sprite;
  x: number;
  y: number;
  vx: number;
  vy: number;
  phase: number;
  swayAmp: number;
  swayFreq: number;
  baseAlpha: number;
  baseScaleX: number;
  baseScaleY: number;
  vRot: number;
}

interface ActiveDamageText {
  text: BitmapText;
  active: boolean;
  x: number;
  y: number;
  vx: number;
  risePx: number;
  lifeMs: number;
  maxLifeMs: number;
  baseScale: number;
  popScale: number;
  isPunchy: boolean;
}

interface ActiveBeamPair {
  outerBeam: Sprite;
  coreBeam: Sprite;
  capStart: Sprite;
  startGlow: Sprite;
  startRayA: Sprite;
  startRayB: Sprite;
  capEnd: Sprite;
}

function wrapAngleDiff(from: number, to: number): number {
  let diff = (to - from) % (Math.PI * 2);
  if (diff > Math.PI) diff -= Math.PI * 2;
  if (diff < -Math.PI) diff += Math.PI * 2;
  return diff;
}

function matchesCoreSkill(coreId: CoreId, skillId: ActiveSkillId, synergy?: string): boolean {
  if (coreId === 'core_thermo') {
    return (
      skillId === 'thermobaric' ||
      Boolean(synergy && (synergy.includes('fire') || synergy.includes('thermo') || synergy.includes('napalm') || synergy.includes('scorched') || synergy.includes('melt')))
    );
  }
  if (coreId === 'core_cryo') {
    return (
      skillId === 'dry_ice' ||
      Boolean(synergy && (synergy.includes('ice') || synergy.includes('frost') || synergy.includes('blizzard') || synergy.includes('cryo')))
    );
  }
  if (coreId === 'core_emp') {
    return (
      skillId === 'emp_strike' ||
      skillId === 'beam_ray' ||
      Boolean(synergy && (synergy.includes('emp') || synergy.includes('volt') || synergy.includes('arc') || synergy.includes('thunder') || synergy.includes('tesla') || synergy.includes('beam') || synergy.includes('orbital')))
    );
  }
  // core_bastion resonates with heavy defense / vehicles / drones
  return skillId === 'armored_car' || skillId === 'drone_strike';
}

// ============================================================================
// BattleScene — PixiJS v8 High-Performance Hand-Drawn Battlefield Renderer
// ============================================================================

export class BattleScene {
  private readonly app: Application;
  private readonly containerEl: HTMLElement;
  private readonly sheet: Spritesheet;
  private readonly onFocusPoint?: (x: number, y: number) => void;

  // Full-bleed Cover backdrop layer (zero top/bottom black bars on tall 9:19.5 mobile viewports)
  private readonly backdropLayer = new Container();

  // Root world container for camera shake + logical 540×960 fit
  private readonly worldContainer = new Container();

  // Logical battlefield scene layers
  private readonly groundFxLayer = new Container();
  private readonly decalLayer = new Container();
  private readonly groundHazardLayer = new Container();
  private readonly groundLightLayer = new Container();
  private readonly shadowLayer = new Container();
  private readonly entityLayer = new Container();
  private readonly tornadoLayer = new Container();
  private readonly airLayer = new Container();
  private readonly wallAndTurretLayer = new Container();
  private readonly shellLayer = new Container();
  private readonly projectileLayer = new Container();
  private readonly additiveFxLayer = new Container();
  private readonly damageTextLayer = new Container();
  private readonly overlayLayer = new Container();

  // Persistent scene objects
  private readonly bgSprite: Sprite;
  private readonly wallTopShadowSprite: Sprite;
  private readonly wallBaseShadowSprite: Sprite;
  private readonly wallBaseCreaseSprite: Sprite;
  private readonly wallSprite: Sprite;
  private readonly wallFlashSprite: Sprite;
  private readonly wallShieldSprite: Sprite;
  private readonly wallShieldGlowBar: Sprite;
  private readonly wallWireGlowSprite: Sprite;
  private readonly wallWireArcSprite: Sprite;

  // Q-Chibi Vanguard Hero + Dynamic Gunfire Lights + Muzzle VFX
  private readonly heroFireDeckLight: Sprite;
  private readonly heroShadowSprite: Sprite;
  private readonly heroSprite: Sprite;
  private readonly heroShoulderLight: Sprite;
  private readonly muzzleGlowSprite: Sprite;
  private readonly muzzleFlashSprite: Sprite;

  // Core Companion Floating Pet + Ground Light + Skill Charge Halo
  private readonly coreShadowSprite: Sprite;
  private readonly coreGroundLightSprite: Sprite;
  private readonly coreAuraSprite: Sprite;
  private readonly corePetSprite: Sprite;
  private readonly coreChargeRingSprite: Sprite;
  private readonly coreChargeFlareSprite: Sprite;

  // Tactical & screen overlays
  private readonly focusReticleSprite: Sprite;
  private readonly pulseWaveSprite: Sprite;
  private readonly pulseWashSprite: Sprite;
  private readonly redVignetteSprite: Sprite;

  // Object pools
  private readonly activeEnemies = new Map<number, EnemyVisual>();
  private readonly freeEnemies: EnemyVisual[] = [];
  private readonly projectilePool: Sprite[] = [];
  private readonly groundHazardPool: Sprite[] = [];
  private readonly tornadoPool: TornadoVisual[] = [];
  private readonly decalPool: ActiveDecal[] = [];
  private readonly groundLightPool: ActiveGroundLight[] = [];
  private readonly shellPool: ActiveShell[] = [];
  private readonly vehiclePool: { sprite: Sprite; shadow: Sprite }[] = [];
  private readonly dronePool: { sprite: Sprite; shadow: Sprite }[] = [];
  private readonly ballLightningPool: Sprite[] = [];
  private readonly beamPool: ActiveBeamPair[] = [];
  private readonly empPillarPool: ActiveEmpPillar[] = [];
  private readonly arcPool: ActiveArc[] = [];
  private readonly ringPool: ActiveRing[] = [];
  private readonly impactGlowPool: ActiveImpactGlow[] = [];
  private readonly particlePool: ActiveParticle[] = [];
  private readonly ambientPool: AmbientParticle[] = [];
  private readonly damageTexts: ActiveDamageText[] = [];
  private damageTextCursor = 0;

  // Dynamic state
  private readonly aggregator = new DamageTextAggregator(150);
  private clockMs = 0;
  private renderSeq = 0;
  private currentChapterId: 1 | 2 | 3 | 4;
  private currentGunSkin: GunSkinId = 'standard_rifle';
  private currentCoreId: CoreId | null = null;
  private turretVisualAngle = -Math.PI / 2;
  private heroVisualRot = 0;
  private heroRecoil = 0;
  private heroFireLightMs = 0;
  private muzzleFlashMs = 0;
  private muzzleFrame = 0;
  private corePulseMs = 0;
  private corePulseMaxMs = 420;
  private corePulseStrength = 1;
  private coreChargeMs = 0;
  private coreChargeMaxMs = 380;
  private coreChargeAngle = -Math.PI / 2;
  private wallHitFlashMs = 0;
  private redVignetteMs = 0;
  private pulseWaveMs = 0;
  private shakeIntensity = 0;
  private shakeTimeMs = 0;
  private observedMaxAnimPhase = 0;
  private worldScale = 1;
  private worldOffsetX = 0;
  private worldOffsetY = 0;
  private backdropScale = 1;
  private backdropOffsetX = 0;
  private backdropOffsetY = 0;
  private destroyed = false;
  private rngSeed = 0x9e3779b9;

  private readonly boundResize: () => void;
  private readonly boundPointerDown: (e: PointerEvent) => void;
  private resizeObserver: ResizeObserver | null = null;

  private constructor(
    app: Application,
    sheet: Spritesheet,
    bgTexture: Texture,
    options: BattleSceneOptions,
  ) {
    this.app = app;
    this.sheet = sheet;
    this.containerEl = options.container;
    this.currentChapterId = options.chapterId;
    this.onFocusPoint = options.onFocusPoint;

    ensureDamageFontInstalled();

    // Assemble full-bleed Cover backdrop + logical 540×960 battlefield hierarchy
    this.entityLayer.sortableChildren = true;
    this.tornadoLayer.sortableChildren = true;
    this.groundFxLayer.addChild(
      this.decalLayer,
      this.groundHazardLayer,
      this.groundLightLayer,
    );
    this.worldContainer.addChild(
      this.groundFxLayer,
      this.shadowLayer,
      this.entityLayer,
      this.tornadoLayer,
      this.airLayer,
      this.wallAndTurretLayer,
      this.projectileLayer,
      this.additiveFxLayer,
      this.damageTextLayer,
      this.overlayLayer,
    );
    this.app.stage.addChild(this.backdropLayer, this.worldContainer);

    // 1. Background (full-bleed Cover inside independent backdropLayer)
    this.bgSprite = new Sprite(bgTexture);
    this.bgSprite.width = LOGICAL_VIEWPORT.width;
    this.bgSprite.height = LOGICAL_VIEWPORT.height;
    this.backdropLayer.addChild(this.bgSprite);

    // 6. Bastion Wall (seamless cover over background parapet seam + contact occlusion + breathing wire)
    this.wallTopShadowSprite = new Sprite(this.tex('shadow_ellipse'));
    this.wallTopShadowSprite.anchor.set(0.5);
    this.wallTopShadowSprite.position.set(LOGICAL_VIEWPORT.width / 2, 722);
    this.wallTopShadowSprite.width = 620;
    this.wallTopShadowSprite.height = 34;
    this.wallTopShadowSprite.alpha = 0.56;

    this.wallBaseShadowSprite = new Sprite(this.tex('shadow_ellipse'));
    this.wallBaseShadowSprite.anchor.set(0.5);
    this.wallBaseShadowSprite.position.set(LOGICAL_VIEWPORT.width / 2, 846);
    this.wallBaseShadowSprite.width = 640;
    this.wallBaseShadowSprite.height = 58;
    this.wallBaseShadowSprite.alpha = 0.8;

    this.wallBaseCreaseSprite = new Sprite(this.tex('shadow_ellipse'));
    this.wallBaseCreaseSprite.anchor.set(0.5);
    this.wallBaseCreaseSprite.position.set(LOGICAL_VIEWPORT.width / 2, 842);
    this.wallBaseCreaseSprite.width = 580;
    this.wallBaseCreaseSprite.height = 22;
    this.wallBaseCreaseSprite.alpha = 0.62;

    this.wallSprite = new Sprite(this.tex('wall_ok'));
    this.wallSprite.anchor.set(0.5, 0.48);
    this.wallSprite.position.set(LOGICAL_VIEWPORT.width / 2, WALL_VISUAL_Y);
    this.wallSprite.scale.set(WALL_SCALE_X, WALL_SCALE_Y);

    this.wallFlashSprite = new Sprite(this.tex('wall_ok'));
    this.wallFlashSprite.anchor.set(0.5, 0.48);
    this.wallFlashSprite.position.set(LOGICAL_VIEWPORT.width / 2, WALL_VISUAL_Y);
    this.wallFlashSprite.scale.set(WALL_SCALE_X, WALL_SCALE_Y);
    this.wallFlashSprite.blendMode = 'add';
    this.wallFlashSprite.tint = 0xff3b30;
    this.wallFlashSprite.alpha = 0;
    this.wallFlashSprite.visible = false;

    // Contour-hugging wall energy shield
    this.wallShieldSprite = new Sprite(this.tex('wall_ok'));
    this.wallShieldSprite.anchor.set(0.5, 0.48);
    this.wallShieldSprite.position.set(LOGICAL_VIEWPORT.width / 2, WALL_VISUAL_Y - 2);
    this.wallShieldSprite.scale.set(WALL_SCALE_X * 1.01, WALL_SCALE_Y * 1.05);
    this.wallShieldSprite.blendMode = 'add';
    this.wallShieldSprite.tint = 0x38bdf8;
    this.wallShieldSprite.alpha = 0;
    this.wallShieldSprite.visible = false;

    this.wallShieldGlowBar = new Sprite(this.tex('fx_glow_soft'));
    this.wallShieldGlowBar.anchor.set(0.5);
    this.wallShieldGlowBar.position.set(LOGICAL_VIEWPORT.width / 2, WALL_WIRE_Y);
    this.wallShieldGlowBar.width = LOGICAL_VIEWPORT.width * 1.15;
    this.wallShieldGlowBar.height = 48;
    this.wallShieldGlowBar.blendMode = 'add';
    this.wallShieldGlowBar.tint = 0x7dd3fc;
    this.wallShieldGlowBar.alpha = 0;
    this.wallShieldGlowBar.visible = false;

    // Breathing electric barbed wire ambient luminescence & subtle fractal shimmer
    this.wallWireGlowSprite = new Sprite(this.tex('fx_glow_soft'));
    this.wallWireGlowSprite.anchor.set(0.5);
    this.wallWireGlowSprite.position.set(LOGICAL_VIEWPORT.width / 2, WALL_WIRE_Y);
    this.wallWireGlowSprite.width = LOGICAL_VIEWPORT.width * 1.04;
    this.wallWireGlowSprite.height = 24;
    this.wallWireGlowSprite.blendMode = 'add';
    this.wallWireGlowSprite.tint = 0x38bdf8;
    this.wallWireGlowSprite.alpha = 0.22;

    this.wallWireArcSprite = new Sprite(this.tex(ARC_FRAMES[0]));
    this.wallWireArcSprite.anchor.set(0, 0.5);
    this.wallWireArcSprite.position.set(52, WALL_WIRE_Y);
    this.wallWireArcSprite.width = LOGICAL_VIEWPORT.width - 104;
    this.wallWireArcSprite.height = 17;
    this.wallWireArcSprite.blendMode = 'add';
    this.wallWireArcSprite.tint = 0x7dd3fc;
    this.wallWireArcSprite.alpha = 0.24;

    // Additive warm deck illumination cast by hero gunfire
    this.heroFireDeckLight = new Sprite(this.tex('fx_glow_soft'));
    this.heroFireDeckLight.anchor.set(0.5);
    this.heroFireDeckLight.position.set(HERO_X + 6, HERO_Y + 24);
    this.heroFireDeckLight.width = 186;
    this.heroFireDeckLight.height = 84;
    this.heroFireDeckLight.blendMode = 'add';
    this.heroFireDeckLight.tint = 0xfdba74;
    this.heroFireDeckLight.alpha = 0;
    this.heroFireDeckLight.visible = false;

    // Core Companion Pet (left-front flank of Vanguard Hero)
    this.coreShadowSprite = new Sprite(this.tex('shadow_ellipse'));
    this.coreShadowSprite.anchor.set(0.5);
    this.coreShadowSprite.position.set(CORE_PET_X, CORE_PET_Y + 38);
    this.coreShadowSprite.width = 48;
    this.coreShadowSprite.height = 20;
    this.coreShadowSprite.alpha = 0.52;
    this.coreShadowSprite.visible = false;

    this.coreGroundLightSprite = new Sprite(this.tex('fx_glow_soft'));
    this.coreGroundLightSprite.anchor.set(0.5);
    this.coreGroundLightSprite.position.set(CORE_PET_X, CORE_PET_Y + 36);
    this.coreGroundLightSprite.width = 92;
    this.coreGroundLightSprite.height = 38;
    this.coreGroundLightSprite.blendMode = 'add';
    this.coreGroundLightSprite.alpha = 0.34;
    this.coreGroundLightSprite.visible = false;

    this.coreAuraSprite = new Sprite(this.tex('fx_glow_soft'));
    this.coreAuraSprite.anchor.set(0.5);
    this.coreAuraSprite.position.set(CORE_PET_X, CORE_PET_Y);
    this.coreAuraSprite.blendMode = 'add';
    this.coreAuraSprite.alpha = 0.42;
    this.coreAuraSprite.scale.set(0.72);
    this.coreAuraSprite.visible = false;

    this.corePetSprite = new Sprite(this.tex('core_thermo'));
    this.corePetSprite.anchor.set(0.5);
    this.corePetSprite.position.set(CORE_PET_X, CORE_PET_Y);
    this.corePetSprite.scale.set(CORE_PET_BASE_SCALE);
    this.corePetSprite.visible = false;

    this.coreChargeRingSprite = new Sprite(this.tex('fx_ring_shockwave'));
    this.coreChargeRingSprite.anchor.set(0.5);
    this.coreChargeRingSprite.blendMode = 'add';
    this.coreChargeRingSprite.visible = false;

    this.coreChargeFlareSprite = new Sprite(this.tex('fx_glow_soft'));
    this.coreChargeFlareSprite.anchor.set(0.5);
    this.coreChargeFlareSprite.blendMode = 'add';
    this.coreChargeFlareSprite.visible = false;

    // Q-Chibi Vanguard Hero standing firmly on bastion platform center (270, 810)
    this.heroShadowSprite = new Sprite(this.tex('shadow_ellipse'));
    this.heroShadowSprite.anchor.set(0.5);
    this.heroShadowSprite.position.set(HERO_X, HERO_Y + 42);
    this.heroShadowSprite.width = 76;
    this.heroShadowSprite.height = 30;
    this.heroShadowSprite.alpha = 0.72;

    this.heroSprite = new Sprite(this.tex('hero_standard_rifle'));
    this.heroSprite.anchor.set(0.5, 0.56);
    this.heroSprite.position.set(HERO_X, HERO_Y);
    this.heroSprite.scale.set(HERO_BASE_SCALE);

    this.heroShoulderLight = new Sprite(this.tex('fx_glow_soft'));
    this.heroShoulderLight.anchor.set(0.5);
    this.heroShoulderLight.position.set(HERO_X + 12, HERO_Y - 12);
    this.heroShoulderLight.blendMode = 'add';
    this.heroShoulderLight.tint = 0xfdba74;
    this.heroShoulderLight.alpha = 0;
    this.heroShoulderLight.visible = false;

    this.muzzleGlowSprite = new Sprite(this.tex('fx_glow_soft'));
    this.muzzleGlowSprite.anchor.set(0.5);
    this.muzzleGlowSprite.blendMode = 'add';
    this.muzzleGlowSprite.tint = 0xfdba74;
    this.muzzleGlowSprite.visible = false;

    this.muzzleFlashSprite = new Sprite(this.tex(MUZZLE_FLASH_FRAMES[0]));
    this.muzzleFlashSprite.anchor.set(0.5, 0.78);
    this.muzzleFlashSprite.blendMode = 'add';
    this.muzzleFlashSprite.visible = false;

    this.wallAndTurretLayer.addChild(
      this.wallTopShadowSprite,
      this.wallBaseShadowSprite,
      this.wallBaseCreaseSprite,
      this.wallSprite,
      this.wallFlashSprite,
      this.wallShieldSprite,
      this.wallShieldGlowBar,
      this.wallWireGlowSprite,
      this.wallWireArcSprite,
      this.heroFireDeckLight,
      this.coreShadowSprite,
      this.coreGroundLightSprite,
      this.coreAuraSprite,
      this.corePetSprite,
      this.coreChargeRingSprite,
      this.coreChargeFlareSprite,
      this.heroShadowSprite,
      this.heroSprite,
      this.heroShoulderLight,
      this.shellLayer,
      this.muzzleGlowSprite,
      this.muzzleFlashSprite,
    );

    // 10. Overlays (generously oversized so full-screen flashes cover tall Cover margins too)
    this.focusReticleSprite = new Sprite(this.tex('focus_reticle'));
    this.focusReticleSprite.anchor.set(0.5);
    this.focusReticleSprite.scale.set(0.62);
    this.focusReticleSprite.visible = false;

    this.pulseWaveSprite = new Sprite(this.tex('fx_ring_shockwave'));
    this.pulseWaveSprite.anchor.set(0.5);
    this.pulseWaveSprite.blendMode = 'add';
    this.pulseWaveSprite.tint = 0x38bdf8;
    this.pulseWaveSprite.visible = false;

    this.pulseWashSprite = new Sprite(this.tex('pixel_white'));
    this.pulseWashSprite.position.set(-240, -360);
    this.pulseWashSprite.width = LOGICAL_VIEWPORT.width + 480;
    this.pulseWashSprite.height = LOGICAL_VIEWPORT.height + 720;
    this.pulseWashSprite.blendMode = 'add';
    this.pulseWashSprite.tint = 0x7dd3fc;
    this.pulseWashSprite.visible = false;

    this.redVignetteSprite = new Sprite(this.tex('pixel_white'));
    this.redVignetteSprite.position.set(-240, -360);
    this.redVignetteSprite.width = LOGICAL_VIEWPORT.width + 480;
    this.redVignetteSprite.height = LOGICAL_VIEWPORT.height + 720;
    this.redVignetteSprite.tint = 0xdc2626;
    this.redVignetteSprite.alpha = 0;
    this.redVignetteSprite.visible = false;

    this.overlayLayer.addChild(
      this.focusReticleSprite,
      this.pulseWashSprite,
      this.pulseWaveSprite,
      this.redVignetteSprite,
    );

    // Pre-allocate pools for 0 runtime allocations under 300-enemy load
    this.initPools();
    this.configureAmbientForChapter(this.currentChapterId);

    // Attach canvas & input listeners
    const canvas = this.app.canvas;
    canvas.style.display = 'block';
    canvas.style.width = '100%';
    canvas.style.height = '100%';
    canvas.style.touchAction = 'none';
    this.containerEl.appendChild(canvas);

    this.boundResize = () => this.resize();
    this.boundPointerDown = (e: PointerEvent) => this.handlePointerDown(e);
    canvas.addEventListener('pointerdown', this.boundPointerDown);
    if (typeof ResizeObserver !== 'undefined') {
      this.resizeObserver = new ResizeObserver(this.boundResize);
      this.resizeObserver.observe(this.containerEl);
    }
    window.addEventListener('resize', this.boundResize);
    this.resize();
  }

  static async create(options: BattleSceneOptions): Promise<BattleScene> {
    const [sheet, bgTexture] = await Promise.all([
      loadAtlas(),
      loadChapterBg(options.chapterId),
    ]);
    const rect = options.container.getBoundingClientRect();
    const width = Math.max(1, Math.round(rect.width || LOGICAL_VIEWPORT.width));
    const height = Math.max(1, Math.round(rect.height || LOGICAL_VIEWPORT.height));

    const app = new Application();
    await app.init({
      width,
      height,
      backgroundColor: 0x0b0f19,
      antialias: true,
      resolution: Math.min(window.devicePixelRatio || 1, 2),
      autoDensity: true,
      autoStart: false,
      preference: 'webgl',
    });

    return new BattleScene(app, sheet, bgTexture, options);
  }

  // ==========================================================================
  // Public API
  // ==========================================================================

  async setChapter(chapterId: 1 | 2 | 3 | 4): Promise<void> {
    if (this.destroyed || this.currentChapterId === chapterId) return;
    this.currentChapterId = chapterId;
    this.configureAmbientForChapter(chapterId);
    const tex = await loadChapterBg(chapterId);
    if (this.destroyed) return;
    this.bgSprite.texture = tex;
  }

  resize(): void {
    if (this.destroyed) return;
    const rect = this.containerEl.getBoundingClientRect();
    const cw = Math.max(1, Math.round(rect.width || LOGICAL_VIEWPORT.width));
    const ch = Math.max(1, Math.round(rect.height || LOGICAL_VIEWPORT.height));
    this.app.renderer.resize(cw, ch);

    const sx = cw / LOGICAL_VIEWPORT.width;
    const sy = ch / LOGICAL_VIEWPORT.height;

    // World container: exact Contain uniform scale preserving 540×960 logical coordinates & input math
    this.worldScale = Math.min(sx, sy);
    this.worldOffsetX = (cw - LOGICAL_VIEWPORT.width * this.worldScale) * 0.5;
    this.worldOffsetY = (ch - LOGICAL_VIEWPORT.height * this.worldScale) * 0.5;
    this.worldContainer.scale.set(this.worldScale);
    this.worldContainer.position.set(this.worldOffsetX, this.worldOffsetY);

    // Independent backdropLayer: full-bleed Cover (Math.max) + slight shake bleed so tall mobile screens have ZERO black bars
    const shakeBleed = 1 + 20 / Math.min(LOGICAL_VIEWPORT.width, LOGICAL_VIEWPORT.height);
    this.backdropScale = Math.max(sx, sy) * shakeBleed;
    this.backdropOffsetX = (cw - LOGICAL_VIEWPORT.width * this.backdropScale) * 0.5;
    this.backdropOffsetY = (ch - LOGICAL_VIEWPORT.height * this.backdropScale) * 0.5;
    this.backdropLayer.scale.set(this.backdropScale);
    this.backdropLayer.position.set(this.backdropOffsetX, this.backdropOffsetY);
  }

  render(snapshot: BattleSnapshot, events: readonly BattleEvent[], frameDtMs: number): void {
    if (this.destroyed) return;
    const dtMs = Math.max(0, Math.min(frameDtMs, 100));
    const dtSec = dtMs / 1000;
    this.clockMs += dtMs;
    this.renderSeq += 1;

    // 1. Sync wall, Vanguard hero, core companion pet, entities, projectiles, hazards
    this.syncWall(snapshot, dtMs);
    this.syncHeroAndCorePet(snapshot, dtMs, dtSec);
    this.syncEnemies(snapshot.enemies, dtMs);
    this.syncProjectiles(snapshot.projectiles, dtMs);
    this.syncHazards(snapshot.hazards, dtMs, dtSec);
    this.syncFocusReticle(snapshot, dtSec);

    // 2. Consume frame-batched BattleEvents
    this.consumeEvents(events);

    // 3. Flush matured 150ms DoT damage windows
    const duePopups = this.aggregator.flushDue(this.clockMs);
    for (let i = 0; i < duePopups.length; i++) {
      this.spawnDamageText(duePopups[i]!);
    }

    // 4. Advance transient VFX & physics pools (zero GC)
    this.updateDecals(dtMs);
    this.updateGroundLights(dtMs);
    this.updateShellCasings(dtMs, dtSec);
    this.updateEmpPillars(dtMs);
    this.updateArcs(dtMs);
    this.updateRings(dtMs, dtSec);
    this.updateImpactGlows(dtMs);
    this.updateParticles(dtMs, dtSec);
    this.updateAmbientParticles(dtSec);
    this.updateDamageTexts(dtMs);
    this.updateOverlaysAndShake(dtMs);

    // Explicitly render frame (caller drives RAF loop)
    this.app.render();
  }

  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    this.aggregator.clear();
    this.app.canvas.removeEventListener('pointerdown', this.boundPointerDown);
    window.removeEventListener('resize', this.boundResize);
    this.resizeObserver?.disconnect();
    this.resizeObserver = null;
    this.app.destroy(
      { removeView: true },
      { children: true, texture: false, textureSource: false },
    );
  }

  // ==========================================================================
  // Texture Helpers & Pool Initialization
  // ==========================================================================

  private tex(name: string): Texture {
    return this.sheet.textures[name] ?? Texture.WHITE;
  }

  private rand(): number {
    // Fast deterministic-enough visual PRNG (xorshift32) for zero-GC VFX jitter
    let x = this.rngSeed;
    x ^= x << 13;
    x ^= x >>> 17;
    x ^= x << 5;
    this.rngSeed = x >>> 0;
    return (this.rngSeed & 0xffff) / 0xffff;
  }

  private initPools(): void {
    // Pre-allocate 80 BitmapText instances
    for (let i = 0; i < DAMAGE_POOL_SIZE; i++) {
      const bt = new BitmapText({
        text: '0',
        style: {
          fontFamily: DAMAGE_FONT_NAME,
          fontSize: 28,
          align: 'center',
        },
      });
      bt.anchor.set(0.5);
      bt.visible = false;
      this.damageTextLayer.addChild(bt);
      this.damageTexts.push({
        text: bt,
        active: false,
        x: 0,
        y: 0,
        vx: 0,
        risePx: 34,
        lifeMs: 0,
        maxLifeMs: 600,
        baseScale: 0.72,
        popScale: 0.94,
        isPunchy: false,
      });
    }

    // Pre-allocate batched electric arcs (additive, zero Graphics)
    const arcTex = this.tex(ARC_FRAMES[0]);
    for (let i = 0; i < ARC_POOL_SIZE; i++) {
      const sprite = new Sprite(arcTex);
      sprite.anchor.set(0, 0.5);
      sprite.blendMode = 'add';
      sprite.visible = false;
      this.additiveFxLayer.addChild(sprite);
      this.arcPool.push({
        sprite,
        lifeMs: 0,
        maxLifeMs: 160,
        swapElapsedMs: 0,
        frameIdx: i % 3,
      });
    }

    // Pre-allocate shockwave rings, volumetric explosion clouds & white-hot core flash
    const ringTex = this.tex('fx_ring_shockwave');
    const cloudTex = this.tex('fx_explosion_glow');
    const softGlowTex = this.tex('fx_glow_soft');
    for (let i = 0; i < RING_POOL_SIZE; i++) {
      const ring = new Sprite(ringTex);
      ring.anchor.set(0.5);
      ring.blendMode = 'add';
      ring.visible = false;

      const cloud = new Sprite(cloudTex);
      cloud.anchor.set(0.5);
      cloud.blendMode = 'normal';
      cloud.visible = false;

      const flash = new Sprite(softGlowTex);
      flash.anchor.set(0.5);
      flash.blendMode = 'add';
      flash.tint = 0xffffff;
      flash.visible = false;

      this.additiveFxLayer.addChild(cloud, ring, flash);
      this.ringPool.push({
        ring,
        cloud,
        flash,
        lifeMs: 0,
        maxLifeMs: 450,
        startScale: 0.25,
        endScale: 1.15,
        cloudBaseScale: 1.0,
        flashBaseScale: 1.0,
        cloudVRot: 0,
      });
    }

    // Pre-allocate sky-falling EMP lightning pillars (emp_strike)
    const empPillarTex = this.tex('fx_emp_pillar');
    for (let i = 0; i < EMP_PILLAR_POOL_SIZE; i++) {
      const groundSpot = new Sprite(softGlowTex);
      groundSpot.anchor.set(0.5);
      groundSpot.blendMode = 'add';
      groundSpot.tint = 0x8b5cf6;
      groundSpot.visible = false;
      this.groundLightLayer.addChild(groundSpot);

      const ringContainer = new Container();
      ringContainer.scale.set(1, 0.44);
      ringContainer.visible = false;
      const groundRing = new Sprite(ringTex);
      groundRing.anchor.set(0.5);
      groundRing.blendMode = 'add';
      groundRing.tint = 0xa78bfa;
      ringContainer.addChild(groundRing);
      this.groundHazardLayer.addChild(ringContainer);

      const pillar = new Sprite(empPillarTex);
      pillar.anchor.set(0.5, 0.91);
      pillar.blendMode = 'add';
      pillar.visible = false;

      const coreFlash = new Sprite(empPillarTex);
      coreFlash.anchor.set(0.5, 0.91);
      coreFlash.blendMode = 'add';
      coreFlash.tint = 0xe0f2fe;
      coreFlash.visible = false;

      this.additiveFxLayer.addChild(pillar, coreFlash);
      this.empPillarPool.push({
        pillar,
        coreFlash,
        groundSpot,
        ringContainer,
        groundRing,
        lifeMs: 0,
        maxLifeMs: 240,
        targetX: 0,
        targetY: 0,
        baseScaleX: 1,
        baseScaleY: 1,
        ringTargetScale: 1,
        strobeSeed: i * 1.37,
      });
    }

    // Pre-allocate 24 soft radial impact bloom glows (crits, executes, explosions)
    for (let i = 0; i < IMPACT_GLOW_POOL_SIZE; i++) {
      const sprite = new Sprite(softGlowTex);
      sprite.anchor.set(0.5);
      sprite.blendMode = 'add';
      sprite.visible = false;
      this.additiveFxLayer.addChild(sprite);
      this.impactGlowPool.push({
        sprite,
        lifeMs: 0,
        maxLifeMs: 140,
        startScale: 0.2,
        endScale: 0.9,
        maxAlpha: 0.85,
      });
    }

    // Pre-allocate 24 ground scorch/frost battle decals (bottom of groundFxLayer, zero GC)
    const scorchTex = this.tex('fx_decal_scorch');
    for (let i = 0; i < DECAL_POOL_SIZE; i++) {
      const sprite = new Sprite(scorchTex);
      sprite.anchor.set(0.5);
      sprite.visible = false;
      this.decalLayer.addChild(sprite);
      this.decalPool.push({
        sprite,
        lifeMs: 0,
        maxLifeMs: 4500,
        baseAlpha: 0.78,
      });
    }

    // Pre-allocate 16 additive dynamic ground lights (illuminates asphalt on blasts & arcs)
    for (let i = 0; i < GROUND_LIGHT_POOL_SIZE; i++) {
      const sprite = new Sprite(softGlowTex);
      sprite.anchor.set(0.5);
      sprite.blendMode = 'add';
      sprite.visible = false;
      this.groundLightLayer.addChild(sprite);
      this.groundLightPool.push({
        sprite,
        lifeMs: 0,
        maxLifeMs: 260,
        startScale: 0.5,
        endScale: 1.4,
        maxAlpha: 0.5,
      });
    }

    // Pre-allocate 24 brass shell casings (parabolic rightward ejection + deck bounce)
    const shellTex = this.tex('fx_shell_casing');
    for (let i = 0; i < SHELL_POOL_SIZE; i++) {
      const sprite = new Sprite(shellTex);
      sprite.anchor.set(0.5);
      sprite.visible = false;
      this.shellLayer.addChild(sprite);
      this.shellPool.push({
        sprite,
        x: 0,
        y: 0,
        vx: 0,
        vy: 0,
        floorY: HERO_Y + 40,
        vRot: 0,
        bounces: 0,
        lifeMs: 0,
        maxLifeMs: 1000,
      });
    }

    // Pre-allocate 360 elemental particles (linear + spiral tornado streams + projectile trails)
    const emberTex = this.tex('fx_particle_ember');
    for (let i = 0; i < PARTICLE_POOL_SIZE; i++) {
      const sprite = new Sprite(emberTex);
      sprite.anchor.set(0.5);
      sprite.blendMode = 'add';
      sprite.visible = false;
      this.additiveFxLayer.addChild(sprite);
      this.particlePool.push({
        sprite,
        vx: 0,
        vy: 0,
        gravity: 0,
        drag: 0.94,
        vRot: 0,
        lifeMs: 0,
        maxLifeMs: 400,
        startScale: 0.5,
        endScale: 0.05,
        baseAlpha: 1,
        spiralCenterX: 0,
        spiralRadius: 0,
        spiralRadiusVel: 0,
        spiralAngle: 0,
        spiralAngVel: 0,
      });
    }

    // Pre-allocate 20 chapter ambient atmosphere particles (zero per-frame alloc)
    for (let i = 0; i < AMBIENT_POOL_SIZE; i++) {
      const sprite = new Sprite(emberTex);
      sprite.anchor.set(0.5);
      sprite.visible = true;
      this.airLayer.addChild(sprite);
      this.ambientPool.push({
        sprite,
        x: this.rand() * LOGICAL_VIEWPORT.width,
        y: this.rand() * LOGICAL_VIEWPORT.height,
        vx: 0,
        vy: 0,
        phase: this.rand() * Math.PI * 2,
        swayAmp: 0,
        swayFreq: 1,
        baseAlpha: 0.3,
        baseScaleX: 0.3,
        baseScaleY: 0.3,
        vRot: 0,
      });
    }

    // Warm enemy visual pool with 64 slots (grows on demand up to 300)
    for (let i = 0; i < 64; i++) {
      this.freeEnemies.push(this.createEnemyVisual());
    }
  }

  private configureAmbientForChapter(chapterId: 1 | 2 | 3 | 4): void {
    for (let i = 0; i < this.ambientPool.length; i++) {
      const a = this.ambientPool[i]!;
      a.x = this.rand() * LOGICAL_VIEWPORT.width;
      a.y = this.rand() * LOGICAL_VIEWPORT.height;
      a.phase = this.rand() * Math.PI * 2;
      a.sprite.rotation = 0;

      if (chapterId === 1) {
        // Wasteland Highway: warm drifting sand dust + faint floating embers
        const isEmber = i % 4 === 0;
        a.sprite.texture = this.tex(isEmber ? 'fx_particle_ember' : 'fx_particle_smoke');
        a.sprite.blendMode = isEmber ? 'add' : 'normal';
        a.sprite.tint = isEmber ? 0xfb923c : 0xd6b07c;
        a.vx = 18 + this.rand() * 26;
        a.vy = isEmber ? -12 - this.rand() * 14 : 6 + this.rand() * 12;
        a.swayAmp = 10 + this.rand() * 10;
        a.swayFreq = 0.0016 + this.rand() * 0.0012;
        a.baseAlpha = isEmber ? 0.35 + this.rand() * 0.25 : 0.14 + this.rand() * 0.14;
        a.baseScaleX = isEmber ? 0.16 + this.rand() * 0.12 : 0.38 + this.rand() * 0.35;
        a.baseScaleY = a.baseScaleX;
        a.vRot = (this.rand() - 0.5) * 0.8;
      } else if (chapterId === 2) {
        // Power Hub: slanted fine rain streaks + occasional ionized cyan/violet motes
        const isIon = i % 5 === 0;
        if (isIon) {
          a.sprite.texture = this.tex('fx_glow_soft');
          a.sprite.blendMode = 'add';
          a.sprite.tint = i % 2 === 0 ? 0x38bdf8 : 0xc084fc;
          a.vx = (this.rand() - 0.5) * 14;
          a.vy = -16 - this.rand() * 18;
          a.swayAmp = 12;
          a.swayFreq = 0.0028;
          a.baseAlpha = 0.24 + this.rand() * 0.22;
          a.baseScaleX = 0.1 + this.rand() * 0.08;
          a.baseScaleY = a.baseScaleX;
          a.vRot = 0;
        } else {
          a.sprite.texture = this.tex('fx_particle_spark');
          a.sprite.blendMode = 'add';
          a.sprite.tint = 0x93c5fd;
          a.vx = -62 - this.rand() * 25;
          a.vy = 260 + this.rand() * 110;
          a.swayAmp = 0;
          a.swayFreq = 0;
          a.baseAlpha = 0.18 + this.rand() * 0.16;
          a.baseScaleX = 0.65 + this.rand() * 0.45;
          a.baseScaleY = 0.12;
          a.sprite.rotation = Math.atan2(a.vy, a.vx);
          a.vRot = 0;
        }
      } else if (chapterId === 3) {
        // Cryo Vault: gentle swaying snow crystals & frost mist
        const isFlake = i % 3 !== 0;
        a.sprite.texture = this.tex(isFlake ? 'fx_particle_shard' : 'fx_glow_soft');
        a.sprite.blendMode = 'add';
        a.sprite.tint = isFlake ? 0xe0f2fe : 0xbae6fd;
        a.vx = -8 + this.rand() * 16;
        a.vy = 24 + this.rand() * 28;
        a.swayAmp = 18 + this.rand() * 14;
        a.swayFreq = 0.0018 + this.rand() * 0.0014;
        a.baseAlpha = isFlake ? 0.34 + this.rand() * 0.24 : 0.2 + this.rand() * 0.16;
        a.baseScaleX = isFlake ? 0.16 + this.rand() * 0.14 : 0.12 + this.rand() * 0.08;
        a.baseScaleY = a.baseScaleX;
        a.vRot = (this.rand() - 0.5) * 1.4;
      } else {
        // Meltdown Lab: rising glowing magma embers & drifting heat sparks
        const isGlow = i % 4 === 0;
        a.sprite.texture = this.tex(isGlow ? 'fx_glow_soft' : 'fx_particle_ember');
        a.sprite.blendMode = 'add';
        a.sprite.tint = i % 3 === 0 ? 0xfef08a : i % 2 === 0 ? 0xf97316 : 0xef4444;
        a.vx = (this.rand() - 0.5) * 18;
        a.vy = -34 - this.rand() * 44;
        a.swayAmp = 14 + this.rand() * 12;
        a.swayFreq = 0.0022 + this.rand() * 0.0015;
        a.baseAlpha = isGlow ? 0.28 + this.rand() * 0.2 : 0.42 + this.rand() * 0.32;
        a.baseScaleX = isGlow ? 0.13 + this.rand() * 0.08 : 0.16 + this.rand() * 0.14;
        a.baseScaleY = a.baseScaleX;
        a.vRot = (this.rand() - 0.5) * 2.2;
      }

      a.sprite.scale.set(a.baseScaleX, a.baseScaleY);
      a.sprite.alpha = a.baseAlpha;
      a.sprite.position.set(a.x, a.y);
    }
  }

  private createEnemyVisual(): EnemyVisual {
    const container = new Container();
    container.visible = false;

    const body = new Sprite(this.tex('walker_0'));
    body.anchor.set(0.5, 0.72);

    const hitFlash = new Sprite(this.tex('walker_0'));
    hitFlash.anchor.set(0.5, 0.72);
    hitFlash.blendMode = 'add';
    hitFlash.alpha = 0.88;
    hitFlash.visible = false;

    const iceOverlay = new Sprite(this.tex('fx_ice_shell'));
    iceOverlay.anchor.set(0.5, 0.65);
    iceOverlay.alpha = 0.82;
    iceOverlay.visible = false;

    const burnOverlay = new Sprite(this.tex('fx_burn'));
    burnOverlay.anchor.set(0.5, 0.75);
    burnOverlay.blendMode = 'add';
    burnOverlay.alpha = 0.85;
    burnOverlay.visible = false;

    const shockOverlay = new Sprite(this.tex('fx_shock'));
    shockOverlay.anchor.set(0.5, 0.65);
    shockOverlay.blendMode = 'add';
    shockOverlay.alpha = 0.9;
    shockOverlay.visible = false;

    const bossShieldOverlay = new Sprite(this.tex('fx_boss_shield'));
    bossShieldOverlay.anchor.set(0.5, 0.62);
    bossShieldOverlay.blendMode = 'add';
    bossShieldOverlay.alpha = 0.85;
    bossShieldOverlay.visible = false;

    // Atlas-batched HP & Shield bars (uses pixel_white from same battle-atlas!)
    const white = this.tex('pixel_white');
    const hpBg = new Sprite(white);
    hpBg.anchor.set(0, 0.5);
    hpBg.tint = 0x090d16;
    hpBg.alpha = 0.82;
    hpBg.visible = false;

    const hpFill = new Sprite(white);
    hpFill.anchor.set(0, 0.5);
    hpFill.tint = 0xef4444;
    hpFill.visible = false;

    const shieldFill = new Sprite(white);
    shieldFill.anchor.set(0, 0.5);
    shieldFill.tint = 0x38bdf8;
    shieldFill.visible = false;

    container.addChild(
      body,
      hitFlash,
      iceOverlay,
      burnOverlay,
      shockOverlay,
      bossShieldOverlay,
      hpBg,
      hpFill,
      shieldFill,
    );
    this.entityLayer.addChild(container);

    const shadow = new Sprite(this.tex('shadow_ellipse'));
    shadow.anchor.set(0.5);
    shadow.visible = false;
    this.shadowLayer.addChild(shadow);

    return {
      container,
      body,
      hitFlash,
      iceOverlay,
      burnOverlay,
      shockOverlay,
      bossShieldOverlay,
      hpBg,
      hpFill,
      shieldFill,
      shadow,
      inAir: false,
      hitFlashMs: 0,
      squashT: 0,
      lastAnimPhase: 0,
      lastFrameIdx: 0,
      seenTick: 0,
    };
  }

  // ==========================================================================
  // Sync Scene Entities from BattleSnapshot
  // ==========================================================================

  private syncWall(snapshot: BattleSnapshot, dtMs: number): void {
    const ratio = snapshot.maxWallHp > 0 ? snapshot.wallHp / snapshot.maxWallHp : 0;
    const stateFrame =
      ratio > 0.6 ? 'wall_ok' : ratio > 0.25 ? 'wall_damaged' : 'wall_critical';
    const wallTex = this.tex(stateFrame);
    if (this.wallSprite.texture !== wallTex) {
      this.wallSprite.texture = wallTex;
      this.wallFlashSprite.texture = wallTex;
      this.wallShieldSprite.texture = wallTex;
    }

    if (this.wallHitFlashMs > 0) {
      this.wallHitFlashMs = Math.max(0, this.wallHitFlashMs - dtMs);
      this.wallFlashSprite.visible = this.wallHitFlashMs > 0;
      this.wallFlashSprite.alpha = (this.wallHitFlashMs / 140) * 0.72;
    }

    // Subtle breathing luminescence & gentle crackling electric barbed wire along the parapet
    const breath = 0.5 + 0.5 * Math.sin(this.clockMs * 0.0044);
    const hum = 0.5 + 0.5 * Math.sin(this.clockMs * 0.019 + Math.sin(this.clockMs * 0.0068) * 1.9);
    const arcStep = Math.floor(this.clockMs / 115);
    const wireArcTex = this.tex(ARC_FRAMES[arcStep % 3]!);
    if (this.wallWireArcSprite.texture !== wireArcTex) {
      this.wallWireArcSprite.texture = wireArcTex;
    }
    const wireSign = arcStep % 2 === 0 ? 1 : -1;
    this.wallWireArcSprite.scale.y = (17 / 72) * wireSign;

    if (stateFrame === 'wall_ok') {
      this.wallWireGlowSprite.tint = 0x38bdf8;
      this.wallWireArcSprite.tint = 0x7dd3fc;
      this.wallWireGlowSprite.alpha = 0.14 + breath * 0.14;
      this.wallWireArcSprite.alpha = 0.15 + breath * 0.14 + hum * 0.07;
    } else if (stateFrame === 'wall_damaged') {
      this.wallWireGlowSprite.tint = 0xf59e0b;
      this.wallWireArcSprite.tint = 0xfde68a;
      this.wallWireGlowSprite.alpha = 0.18 + hum * 0.16;
      this.wallWireArcSprite.alpha = 0.14 + hum * 0.2;
    } else {
      this.wallWireGlowSprite.tint = 0xef4444;
      this.wallWireArcSprite.tint = 0xfca5a5;
      this.wallWireGlowSprite.alpha = 0.24 + hum * 0.22;
      this.wallWireArcSprite.alpha = 0.2 + hum * 0.24;
    }

    const shielded = snapshot.wallInvulnSec > 0 || snapshot.wallImmuneHitsLeft > 0;
    this.wallShieldSprite.visible = shielded;
    this.wallShieldGlowBar.visible = shielded;
    if (shielded) {
      const pulse = 0.5 + 0.5 * Math.sin(this.clockMs * 0.014);
      this.wallShieldSprite.alpha = 0.28 + 0.24 * pulse;
      this.wallShieldGlowBar.alpha = 0.36 + 0.28 * pulse;
    }
  }

  private syncHeroAndCorePet(snapshot: BattleSnapshot, dtMs: number, dtSec: number): void {
    // 1. Q-Chibi Vanguard Hero skin sync
    if (snapshot.turretSkinId !== this.currentGunSkin) {
      this.currentGunSkin = snapshot.turretSkinId;
      this.heroSprite.texture = this.tex(`hero_${snapshot.turretSkinId}`);
    }

    // Smooth aim tracking (clamped to ±30° so human hero never twists unnaturally)
    const targetAngle = Number.isFinite(snapshot.turretAngle)
      ? snapshot.turretAngle
      : -Math.PI / 2;
    const diff = wrapAngleDiff(this.turretVisualAngle, targetAngle);
    this.turretVisualAngle += diff * Math.min(1, dtSec * 18);

    const aimOffset = wrapAngleDiff(-Math.PI / 2, this.turretVisualAngle);
    const heroRot = Math.max(
      -HERO_MAX_AIM_ROT,
      Math.min(HERO_MAX_AIM_ROT, aimOffset * 0.68),
    );
    this.heroVisualRot = heroRot;

    // Crisp recoil kickback + breathing squash recovery
    this.heroRecoil = Math.max(0, this.heroRecoil - dtSec * 46);
    const recoilT = Math.min(1, this.heroRecoil / 9);
    const recoilY = this.heroRecoil * 0.9;
    const recoilX = -Math.sin(heroRot) * this.heroRecoil * 0.35;
    const idleBreath = Math.sin(this.clockMs * 0.0042) * 0.014;

    this.heroSprite.position.set(HERO_X + recoilX, HERO_Y + recoilY);
    this.heroSprite.rotation = heroRot;
    this.heroSprite.scale.set(
      HERO_BASE_SCALE * (1 + recoilT * 0.055),
      HERO_BASE_SCALE * (1 + idleBreath - recoilT * 0.065),
    );
    this.heroShadowSprite.position.set(HERO_X + recoilX * 0.4, HERO_Y + 42);
    this.heroShadowSprite.scale.set(1 + recoilT * 0.04, 1);

    // Gun barrel muzzle flash + warm/elemental additive light bloom
    if (this.muzzleFlashMs > 0) {
      this.muzzleFlashMs = Math.max(0, this.muzzleFlashMs - dtMs);
      const visible = this.muzzleFlashMs > 0;
      this.muzzleFlashSprite.visible = visible;
      this.muzzleGlowSprite.visible = visible;
      if (visible) {
        const local = HERO_MUZZLE_LOCAL_OFFSET[this.currentGunSkin];
        const cosH = Math.cos(heroRot);
        const sinH = Math.sin(heroRot);
        const mx = HERO_X + recoilX + (local.dx * cosH - local.dy * sinH);
        const my = HERO_Y + recoilY + (local.dx * sinH + local.dy * cosH);
        const t = this.muzzleFlashMs / 60;

        this.muzzleFlashSprite.position.set(mx, my);
        this.muzzleFlashSprite.rotation = this.turretVisualAngle + Math.PI / 2;
        this.muzzleFlashSprite.scale.set(0.58 + t * 0.34);
        this.muzzleFlashSprite.alpha = Math.min(1, t * 1.45);

        this.muzzleGlowSprite.position.set(mx, my);
        this.muzzleGlowSprite.scale.set(0.45 + t * 0.42);
        this.muzzleGlowSprite.alpha = Math.min(0.85, t * 0.95);
      }
    }

    // Dynamic gunfire additive warm light on defense deck & hero shoulder
    if (this.heroFireLightMs > 0) {
      this.heroFireLightMs = Math.max(0, this.heroFireLightMs - dtMs);
      const lt = this.heroFireLightMs / HERO_FIRE_LIGHT_MS;
      const lit = lt > 0;
      this.heroFireDeckLight.visible = lit;
      this.heroShoulderLight.visible = lit;
      if (lit) {
        const curve = lt * lt * 0.35 + lt * 0.65;
        this.heroFireDeckLight.position.set(
          HERO_X + recoilX * 0.4 + Math.sin(heroRot) * 14,
          HERO_Y + 24,
        );
        this.heroFireDeckLight.width = 180 + curve * 40;
        this.heroFireDeckLight.height = 80 + curve * 18;
        this.heroFireDeckLight.alpha = curve * 0.48;

        this.heroShoulderLight.position.set(
          HERO_X + recoilX + 11 * Math.cos(heroRot) + 12 * Math.sin(heroRot),
          HERO_Y + recoilY - 12,
        );
        this.heroShoulderLight.scale.set(0.54 + curve * 0.24);
        this.heroShoulderLight.alpha = curve * 0.42;
      }
    }

    // 2. Floating Core Companion Pet sync + persistent elemental ground light + directional charge halo
    const coreId = snapshot.equippedCoreId;
    if (coreId !== this.currentCoreId) {
      this.currentCoreId = coreId;
      if (coreId) {
        const tint = CORE_AURA_TINT[coreId];
        this.corePetSprite.texture = this.tex(coreId);
        this.coreAuraSprite.tint = tint;
        this.coreGroundLightSprite.tint = tint;
        this.coreChargeRingSprite.tint = tint;
        this.coreChargeFlareSprite.tint = tint;
      }
    }

    const hasCore = coreId !== null;
    this.corePetSprite.visible = hasCore;
    this.coreAuraSprite.visible = hasCore;
    this.coreShadowSprite.visible = hasCore;
    this.coreGroundLightSprite.visible = hasCore;
    if (!hasCore) {
      this.coreChargeRingSprite.visible = false;
      this.coreChargeFlareSprite.visible = false;
    }

    if (hasCore) {
      const hoverSin = Math.sin(this.clockMs * 0.0046);
      const hoverY = hoverSin * 5.5;
      const swayX = Math.cos(this.clockMs * 0.0026) * 2.5;
      const breathe = 1 + Math.sin(this.clockMs * 0.0068) * 0.028;

      let pulseBoost = 0;
      if (this.corePulseMs > 0) {
        this.corePulseMs = Math.max(0, this.corePulseMs - dtMs);
        const p = 1 - this.corePulseMs / this.corePulseMaxMs;
        pulseBoost = Math.sin(p * Math.PI) * this.corePulseStrength;
      }

      const petY = CORE_PET_Y + hoverY - pulseBoost * 10;
      const petX = CORE_PET_X + swayX;
      const petScale = CORE_PET_BASE_SCALE * breathe * (1 + pulseBoost * 0.32);

      this.corePetSprite.position.set(petX, petY);
      this.corePetSprite.scale.set(petScale);
      this.corePetSprite.rotation = Math.sin(this.clockMs * 0.0032) * 0.07;

      const auraScale = 0.68 + 0.08 * Math.sin(this.clockMs * 0.006) + pulseBoost * 0.65;
      this.coreAuraSprite.position.set(petX, petY + 2);
      this.coreAuraSprite.scale.set(auraScale);
      this.coreAuraSprite.alpha = Math.min(0.95, 0.36 + 0.12 * hoverSin + pulseBoost * 0.56);

      // Shadow contracts subtly as pet rises; persistent elemental ground light glows warmly on the deck
      const shadowScale = 1 - hoverSin * 0.1 - pulseBoost * 0.14;
      this.coreShadowSprite.position.set(petX, CORE_PET_Y + 38);
      this.coreShadowSprite.scale.set(shadowScale);
      this.coreShadowSprite.alpha = 0.48 - hoverSin * 0.08;

      this.coreGroundLightSprite.position.set(petX, CORE_PET_Y + 36);
      this.coreGroundLightSprite.width = (88 + pulseBoost * 44) * (1 - hoverSin * 0.06);
      this.coreGroundLightSprite.height = (36 + pulseBoost * 20) * (1 - hoverSin * 0.06);
      this.coreGroundLightSprite.alpha = Math.min(
        0.84,
        0.34 - hoverSin * 0.06 + pulseBoost * 0.42,
      );

      // Directional elemental skill-cast charge halo aiming toward skill target
      if (this.coreChargeMs > 0) {
        this.coreChargeMs = Math.max(0, this.coreChargeMs - dtMs);
        const active = this.coreChargeMs > 0;
        this.coreChargeRingSprite.visible = active;
        this.coreChargeFlareSprite.visible = active;
        if (active) {
          const p = 1 - this.coreChargeMs / this.coreChargeMaxMs;
          const ease = 1 - (1 - p) * (1 - p);
          const dirX = Math.cos(this.coreChargeAngle);
          const dirY = Math.sin(this.coreChargeAngle);

          const ringScale = 0.28 + ease * 0.52;
          this.coreChargeRingSprite.position.set(
            petX + dirX * (8 + ease * 20),
            petY + dirY * (8 + ease * 20),
          );
          this.coreChargeRingSprite.rotation = this.coreChargeAngle + Math.PI / 2;
          this.coreChargeRingSprite.scale.set(ringScale, ringScale * 0.56);
          this.coreChargeRingSprite.alpha = (1 - p) * 0.92;

          this.coreChargeFlareSprite.position.set(
            petX + dirX * (16 + ease * 28),
            petY + dirY * (16 + ease * 28),
          );
          this.coreChargeFlareSprite.rotation = this.coreChargeAngle;
          this.coreChargeFlareSprite.scale.set(0.42 + ease * 0.78, 0.2 * (1 - p * 0.35));
          this.coreChargeFlareSprite.alpha = Math.sin(p * Math.PI) * 0.88;
        }
      } else {
        this.coreChargeRingSprite.visible = false;
        this.coreChargeFlareSprite.visible = false;
      }
    }
  }

  private triggerCorePulse(
    strength: number,
    spawnSparkles: boolean,
    targetX?: number,
    targetY?: number,
  ): void {
    if (!this.currentCoreId) return;
    this.corePulseMaxMs = strength >= 0.8 ? 440 : 280;
    this.corePulseMs = Math.max(this.corePulseMs, this.corePulseMaxMs);
    this.corePulseStrength = Math.max(this.corePulseStrength, strength);
    const petX = this.corePetSprite.x;
    const petY = this.corePetSprite.y;
    if (targetX !== undefined && targetY !== undefined) {
      const dx = targetX - petX;
      const dy = targetY - petY;
      this.coreChargeAngle = Math.hypot(dx, dy) > 12 ? Math.atan2(dy, dx) : -Math.PI / 2;
    } else {
      this.coreChargeAngle = -Math.PI / 2;
    }
    if (spawnSparkles) {
      const elem = CORE_ELEMENT_MAP[this.currentCoreId];
      this.coreChargeMaxMs = 380;
      this.coreChargeMs = 380;
      this.spawnDirectionalSparks(petX, petY, this.coreChargeAngle, elem, 6);
      this.spawnImpactGlow(petX, petY, elem, 0.78, 220);
    }
  }

  private resolveEnemyFrame(kind: EnemyKindId, enemy: EnemySnapshot, vis: EnemyVisual): Texture {
    if (kind === 'lava_orb') {
      const idx = Math.floor(Math.abs(this.clockMs * 0.008)) % 2;
      return this.tex(LAVA_ORB_FRAMES[idx]!);
    }

    // Freeze pose when frozen or stunned
    if (enemy.freezeRemaining > 0 || enemy.stunRemaining > 0) {
      return this.tex(`${kind}_${vis.lastFrameIdx}`);
    }

    const p = Math.abs(enemy.animPhase);
    if (p > this.observedMaxAnimPhase) {
      this.observedMaxAnimPhase = p;
    }

    let frameIdx: number;
    if (this.observedMaxAnimPhase <= 1.001 && p <= 1.001) {
      frameIdx = Math.floor((((p % 1) + 1) % 1) * 4) % 4;
    } else {
      frameIdx = Math.floor(p) % 4;
    }
    vis.lastFrameIdx = frameIdx;
    vis.lastAnimPhase = enemy.animPhase;
    return this.tex(`${kind}_${frameIdx}`);
  }

  private syncEnemies(enemies: readonly EnemySnapshot[], dtMs: number): void {
    const seq = this.renderSeq;

    for (let i = 0; i < enemies.length; i++) {
      const e = enemies[i]!;
      let vis = this.activeEnemies.get(e.id);
      if (!vis) {
        vis = this.freeEnemies.pop() ?? this.createEnemyVisual();
        vis.hitFlashMs = 0;
        vis.squashT = 0;
        vis.lastAnimPhase = e.animPhase;
        vis.lastFrameIdx = 0;
        this.activeEnemies.set(e.id, vis);
      }
      vis.seenTick = seq;

      // Ensure flying vs ground layering
      if (e.flying !== vis.inAir) {
        vis.inAir = e.flying;
        vis.container.parent?.removeChild(vis.container);
        if (e.flying) {
          this.airLayer.addChild(vis.container);
        } else {
          this.entityLayer.addChild(vis.container);
        }
      }

      // Near-large / far-small perspective scale (0.84 -> 1.04 along highway depth)
      const depthT = Math.max(0, Math.min(1, e.y / WALL_Y));
      const perspScale = 0.84 + depthT * 0.2;

      // Base display size derived from entity radius (+26% visual boost for crisp hand-drawn presence, collision radius unchanged)
      const frameTex = this.resolveEnemyFrame(e.kind, e, vis);
      vis.body.texture = frameTex;
      const baseDiamMult = e.isBoss ? 2.8 : e.isElite ? 2.85 : 2.95;
      const targetDiameter = e.radius * baseDiamMult * ENEMY_VISUAL_SCALE_BOOST;
      const baseScale = (targetDiameter / Math.max(32, frameTex.width)) * perspScale;

      // Hit squash-and-stretch spring (1.15 × 0.85 -> 1.0)
      let sx = baseScale;
      let sy = baseScale;
      if (vis.squashT > 0) {
        vis.squashT = Math.max(0, vis.squashT - dtMs / 170);
        const spring = Math.sin(vis.squashT * Math.PI) * vis.squashT;
        sx *= 1 + 0.15 * spring;
        sy *= 1 - 0.15 * spring;
      }

      // Subtle flying hover bob
      const hoverOffset = e.flying ? Math.sin(this.clockMs * 0.009 + e.id) * 4 : 0;

      vis.container.visible = true;
      vis.container.position.set(e.x, e.y + hoverOffset);
      vis.container.zIndex = e.y;
      vis.body.scale.set(sx, sy);

      // Subtle tint modulation for freeze/slow
      if (e.freezeRemaining > 0) {
        vis.body.tint = 0xbae6fd;
      } else if (e.slowRemaining > 0) {
        vis.body.tint = 0xc7e2f5;
      } else {
        vis.body.tint = 0xffffff;
      }

      // 60ms Additive Hit Flash (zero filter / zero draw-call break!)
      if (vis.hitFlashMs > 0) {
        vis.hitFlashMs = Math.max(0, vis.hitFlashMs - dtMs);
        vis.hitFlash.visible = vis.hitFlashMs > 0;
        vis.hitFlash.texture = frameTex;
        vis.hitFlash.scale.set(sx, sy);
        vis.hitFlash.alpha = (vis.hitFlashMs / 60) * 0.85;
      } else {
        vis.hitFlash.visible = false;
      }

      // Status Overlays (Translucent Crystalline Ice Cage, Volumetric Burn, Fractal Shock, Fresnel Hex Shield)
      vis.iceOverlay.visible = e.freezeRemaining > 0;
      if (vis.iceOverlay.visible) {
        vis.iceOverlay.scale.set((targetDiameter * 1.04) / 128);
        vis.iceOverlay.alpha = 0.88;
      }

      vis.burnOverlay.visible = e.burnRemaining > 0;
      if (vis.burnOverlay.visible) {
        const burnBase = (targetDiameter * 0.94) / 96;
        const flicker = 0.88 + 0.16 * Math.sin(this.clockMs * 0.02 + e.id * 1.7);
        vis.burnOverlay.scale.set(burnBase * flicker, burnBase * (1.05 / flicker));
      }

      vis.shockOverlay.visible = e.shockRemaining > 0;
      if (vis.shockOverlay.visible) {
        vis.shockOverlay.scale.set((targetDiameter * 1.06) / 112);
        vis.shockOverlay.rotation = this.clockMs * 0.008 + e.id;
      }

      vis.bossShieldOverlay.visible = e.shieldHp > 0;
      if (vis.bossShieldOverlay.visible) {
        const shScale = (targetDiameter * 1.18) / 192;
        vis.bossShieldOverlay.scale.set(shScale);
        vis.bossShieldOverlay.alpha = 0.72 + 0.2 * Math.sin(this.clockMs * 0.01);
      }

      // Ground Contact Shadow (proportioned to +26% larger grounded silhouette)
      vis.shadow.visible = true;
      const shadowY = e.flying ? e.y + e.radius * 1.32 + 14 : e.y + e.radius * 0.68;
      vis.shadow.position.set(e.x, shadowY);
      const shadowW = e.radius * (e.flying ? 1.85 : 2.55) * perspScale;
      vis.shadow.width = shadowW;
      vis.shadow.height = shadowW * 0.45;
      vis.shadow.alpha = e.flying ? 0.36 : 0.68;

      // Compact HP & Shield Bar (shown when damaged or Boss/Elite)
      const showHp = e.hp < e.maxHp || e.isBoss || e.isElite || e.shieldHp > 0;
      vis.hpBg.visible = showHp;
      vis.hpFill.visible = showHp;
      vis.shieldFill.visible = showHp && e.shieldHp > 0 && e.maxShieldHp > 0;
      if (showHp) {
        const barW = e.isBoss ? 88 : e.isElite ? 50 : 32;
        const barH = e.isBoss ? 6 : 4;
        const barY = -targetDiameter * 0.68 - 6;
        const hpRatio = Math.max(0, Math.min(1, e.hp / Math.max(1, e.maxHp)));

        vis.hpBg.position.set(-barW / 2 - 1, barY);
        vis.hpBg.width = barW + 2;
        vis.hpBg.height = barH + 2;

        vis.hpFill.position.set(-barW / 2, barY);
        vis.hpFill.width = barW * hpRatio;
        vis.hpFill.height = barH;
        vis.hpFill.tint = e.isBoss ? 0xf97316 : e.isElite ? 0xfacc15 : 0xef4444;

        if (vis.shieldFill.visible) {
          const shRatio = Math.max(0, Math.min(1, e.shieldHp / Math.max(1, e.maxShieldHp)));
          vis.shieldFill.position.set(-barW / 2, barY - barH - 2);
          vis.shieldFill.width = barW * shRatio;
          vis.shieldFill.height = 3;
        }
      }
    }

    // Recycle enemies no longer present in snapshot
    for (const [id, vis] of this.activeEnemies) {
      if (vis.seenTick !== seq) {
        vis.container.visible = false;
        vis.shadow.visible = false;
        this.activeEnemies.delete(id);
        this.freeEnemies.push(vis);
      }
    }
  }

  private resolveProjectileTexture(p: ProjectileSnapshot): Texture {
    switch (p.kind) {
      case 'bullet':
        if (p.element === 'fire') return this.tex('proj_bullet_fire');
        if (p.element === 'ice') return this.tex('proj_bullet_ice');
        if (p.element === 'electric') return this.tex('proj_bullet_electric');
        if (p.skinId === 'twin_gatling') return this.tex('proj_bullet_gatling');
        if (p.skinId === 'pulse_carbine') return this.tex('proj_bullet_pulse');
        if (p.skinId === 'frostfire_twin') return this.tex('proj_bullet_frostfire');
        return this.tex('proj_bullet_physical');
      case 'bullet_split':
        return this.tex('proj_bullet_split');
      case 'wind_blade':
        return this.tex('proj_wind_blade');
      case 'thermobaric':
        return this.tex('proj_thermobaric');
      case 'dry_ice':
        return this.tex('proj_dry_ice');
      case 'drone_bomb':
        return this.tex('proj_drone_bomb');
      case 'napalm_bomb':
        return this.tex('proj_napalm_bomb');
      case 'cryo_bomb':
        return this.tex('proj_cryo_bomb');
      case 'enemy_spit':
        return this.tex('proj_enemy_spit');
      case 'enemy_volt':
        return this.tex('proj_enemy_volt');
    }
  }

  private syncProjectiles(projectiles: readonly ProjectileSnapshot[], dtMs: number): void {
    const count = projectiles.length;
    while (this.projectilePool.length < count) {
      const sp = new Sprite(this.tex('proj_bullet_physical'));
      sp.anchor.set(0.5);
      sp.visible = false;
      this.projectileLayer.addChild(sp);
      this.projectilePool.push(sp);
    }

    const emitTrails = dtMs > 0;
    for (let i = 0; i < count; i++) {
      const p = projectiles[i]!;
      const sp = this.projectilePool[i]!;
      const tex = this.resolveProjectileTexture(p);
      sp.texture = tex;
      sp.visible = true;
      sp.position.set(p.x, p.y);
      const angle = Number.isFinite(p.angle) ? p.angle : Math.atan2(p.vy, p.vx);
      sp.rotation = angle + Math.PI / 2;

      const isTracer = p.kind === 'bullet' || p.kind === 'bullet_split';
      sp.blendMode =
        isTracer || p.kind === 'wind_blade' || p.kind === 'enemy_volt' ? 'add' : 'normal';

      if (p.kind === 'bullet') {
        // Slim, razor-sharp glowing 22×92 tracer needle
        sp.scale.set(0.84, 0.96);
      } else if (p.kind === 'bullet_split') {
        sp.scale.set(0.72, 0.74);
      } else if (p.kind === 'wind_blade') {
        const s = Math.max(0.68, (p.radius * 2.55) / 104);
        sp.scale.set(s);
      } else if (p.kind === 'thermobaric' || p.kind === 'dry_ice') {
        // Bold sculpted 56×116 warhead / crystalline ice lance
        sp.scale.set(0.84);
      } else if (p.kind === 'enemy_volt') {
        const s = Math.max(0.56, (p.radius * 2.4) / 56);
        sp.scale.set(s);
      } else if (p.kind === 'enemy_spit') {
        const s = Math.max(0.56, (p.radius * 2.3) / 48);
        sp.scale.set(s);
      } else {
        sp.scale.set(0.68);
      }

      if (emitTrails) {
        this.emitProjectileTrail(p, angle);
      }
    }

    for (let i = count; i < this.projectilePool.length; i++) {
      this.projectilePool[i]!.visible = false;
    }
  }

  private emitProjectileTrail(p: ProjectileSnapshot, angle: number): void {
    const backX = -Math.cos(angle);
    const backY = -Math.sin(angle);
    const perpX = -backY;
    const perpY = backX;

    if (p.kind === 'dry_ice') {
      // Crystal frost snowflake shard + icy mist vapor every frame
      const shard = this.acquireParticle();
      if (shard) {
        const lat = (this.rand() - 0.5) * 14;
        shard.sprite.texture = this.tex('fx_particle_shard');
        shard.sprite.tint = this.rand() > 0.45 ? 0x7dd3fc : 0xe0f2fe;
        shard.sprite.blendMode = 'add';
        shard.sprite.position.set(p.x + backX * 26 + perpX * lat, p.y + backY * 26 + perpY * lat);
        shard.sprite.rotation = this.rand() * Math.PI * 2;
        shard.sprite.visible = true;
        shard.sprite.alpha = 0.92;
        shard.baseAlpha = 0.92;
        shard.vx = backX * (38 + this.rand() * 42) + perpX * (this.rand() - 0.5) * 44;
        shard.vy = backY * (38 + this.rand() * 42) + perpY * (this.rand() - 0.5) * 44;
        shard.gravity = 0;
        shard.drag = 0.92;
        shard.vRot = (this.rand() - 0.5) * 10;
        shard.startScale = 0.36 + this.rand() * 0.2;
        shard.endScale = 0.06;
        shard.lifeMs = 240 + this.rand() * 110;
        shard.maxLifeMs = shard.lifeMs;
        shard.sprite.scale.set(shard.startScale);
      }
      const mist = this.acquireParticle();
      if (mist) {
        mist.sprite.texture = this.tex('fx_particle_smoke');
        mist.sprite.tint = 0xbae6fd;
        mist.sprite.blendMode = 'add';
        mist.sprite.position.set(p.x + backX * 20, p.y + backY * 20);
        mist.sprite.rotation = this.rand() * Math.PI * 2;
        mist.sprite.visible = true;
        mist.sprite.alpha = 0.45;
        mist.baseAlpha = 0.45;
        mist.vx = backX * 22 + (this.rand() - 0.5) * 24;
        mist.vy = backY * 22 + (this.rand() - 0.5) * 24;
        mist.gravity = 0;
        mist.drag = 0.94;
        mist.vRot = (this.rand() - 0.5) * 3;
        mist.startScale = 0.22;
        mist.endScale = 0.56;
        mist.lifeMs = 260 + this.rand() * 90;
        mist.maxLifeMs = mist.lifeMs;
        mist.sprite.scale.set(mist.startScale);
      }
    } else if (p.kind === 'thermobaric' || p.kind === 'napalm_bomb') {
      const nozzleDist = p.kind === 'thermobaric' ? 30 : 18;
      // Blazing fiery spark/ember + billowing dark ash smoke every frame
      const ember = this.acquireParticle();
      if (ember) {
        const lat = (this.rand() - 0.5) * 10;
        const isSpark = this.rand() > 0.45;
        ember.sprite.texture = this.tex(isSpark ? 'fx_particle_spark' : 'fx_particle_ember');
        ember.sprite.tint = this.rand() > 0.4 ? 0xf97316 : 0xfef08a;
        ember.sprite.blendMode = 'add';
        ember.sprite.position.set(
          p.x + backX * nozzleDist + perpX * lat,
          p.y + backY * nozzleDist + perpY * lat,
        );
        ember.sprite.rotation = angle + Math.PI + (this.rand() - 0.5) * 0.4;
        ember.sprite.visible = true;
        ember.sprite.alpha = 0.95;
        ember.baseAlpha = 0.95;
        const spd = 65 + this.rand() * 65;
        ember.vx = backX * spd + perpX * (this.rand() - 0.5) * 52;
        ember.vy = backY * spd + perpY * (this.rand() - 0.5) * 52;
        ember.gravity = 0;
        ember.drag = 0.9;
        ember.vRot = isSpark ? 0 : (this.rand() - 0.5) * 8;
        ember.startScale = isSpark ? 0.48 : 0.46;
        ember.endScale = 0.06;
        ember.lifeMs = 210 + this.rand() * 100;
        ember.maxLifeMs = ember.lifeMs;
        ember.sprite.scale.set(ember.startScale);
      }
      const smoke = this.acquireParticle();
      if (smoke) {
        const lat = (this.rand() - 0.5) * 8;
        smoke.sprite.texture = this.tex('fx_particle_smoke');
        smoke.sprite.tint = this.rand() > 0.5 ? 0x3f3f46 : 0x52525b;
        smoke.sprite.blendMode = 'normal';
        smoke.sprite.position.set(
          p.x + backX * (nozzleDist + 8) + perpX * lat,
          p.y + backY * (nozzleDist + 8) + perpY * lat,
        );
        smoke.sprite.rotation = this.rand() * Math.PI * 2;
        smoke.sprite.visible = true;
        smoke.sprite.alpha = 0.58;
        smoke.baseAlpha = 0.58;
        smoke.vx = backX * 26 + perpX * (this.rand() - 0.5) * 30;
        smoke.vy = backY * 26 + perpY * (this.rand() - 0.5) * 30 - 10;
        smoke.gravity = -18;
        smoke.drag = 0.95;
        smoke.vRot = (this.rand() - 0.5) * 4;
        smoke.startScale = 0.24;
        smoke.endScale = 0.68;
        smoke.lifeMs = 340 + this.rand() * 140;
        smoke.maxLifeMs = smoke.lifeMs;
        smoke.sprite.scale.set(smoke.startScale);
      }
    } else if (p.kind === 'cryo_bomb') {
      const mist = this.acquireParticle();
      if (mist) {
        mist.sprite.texture = this.tex('fx_particle_smoke');
        mist.sprite.tint = 0x7dd3fc;
        mist.sprite.blendMode = 'add';
        mist.sprite.position.set(p.x + backX * 14, p.y + backY * 14);
        mist.sprite.rotation = this.rand() * Math.PI * 2;
        mist.sprite.visible = true;
        mist.sprite.alpha = 0.56;
        mist.baseAlpha = 0.56;
        mist.vx = backX * 24 + (this.rand() - 0.5) * 28;
        mist.vy = backY * 24 + (this.rand() - 0.5) * 28;
        mist.gravity = 0;
        mist.drag = 0.94;
        mist.vRot = (this.rand() - 0.5) * 3.5;
        mist.startScale = 0.28;
        mist.endScale = 0.66;
        mist.lifeMs = 300 + this.rand() * 120;
        mist.maxLifeMs = mist.lifeMs;
        mist.sprite.scale.set(mist.startScale);
      }
      if ((this.renderSeq & 1) === 0) {
        const flake = this.acquireParticle();
        if (flake) {
          flake.sprite.texture = this.tex('fx_particle_shard');
          flake.sprite.tint = 0xe0f2fe;
          flake.sprite.blendMode = 'add';
          flake.sprite.position.set(
            p.x + (this.rand() - 0.5) * 14,
            p.y + (this.rand() - 0.5) * 14,
          );
          flake.sprite.rotation = this.rand() * Math.PI * 2;
          flake.sprite.visible = true;
          flake.sprite.alpha = 0.85;
          flake.baseAlpha = 0.85;
          flake.vx = (this.rand() - 0.5) * 40;
          flake.vy = (this.rand() - 0.5) * 40;
          flake.gravity = 0;
          flake.drag = 0.92;
          flake.vRot = (this.rand() - 0.5) * 10;
          flake.startScale = 0.34;
          flake.endScale = 0.06;
          flake.lifeMs = 240;
          flake.maxLifeMs = 240;
          flake.sprite.scale.set(flake.startScale);
        }
      }
    } else if (p.kind === 'wind_blade') {
      // Emerald crescent afterimage ghost + wind-shear streak
      const ghost = this.acquireParticle();
      if (ghost) {
        ghost.sprite.texture = this.tex('proj_wind_blade');
        ghost.sprite.tint = 0x34d399;
        ghost.sprite.blendMode = 'add';
        ghost.sprite.position.set(p.x + backX * 12, p.y + backY * 12);
        ghost.sprite.rotation = angle + Math.PI / 2;
        ghost.sprite.visible = true;
        ghost.sprite.alpha = 0.42;
        ghost.baseAlpha = 0.42;
        ghost.vx = backX * 18;
        ghost.vy = backY * 18;
        ghost.gravity = 0;
        ghost.drag = 0.92;
        ghost.vRot = 0;
        const s = Math.max(0.56, (p.radius * 2.25) / 104);
        ghost.startScale = s;
        ghost.endScale = s * 0.65;
        ghost.lifeMs = 135;
        ghost.maxLifeMs = 135;
        ghost.sprite.scale.set(s);
      }
      const streak = this.acquireParticle();
      if (streak) {
        const side = this.rand() > 0.5 ? 1 : -1;
        const spread = (0.35 + this.rand() * 0.55) * p.radius;
        streak.sprite.texture = this.tex('fx_particle_spark');
        streak.sprite.tint = 0x6ee7b7;
        streak.sprite.blendMode = 'add';
        streak.sprite.position.set(
          p.x + backX * 10 + perpX * side * spread,
          p.y + backY * 10 + perpY * side * spread,
        );
        streak.sprite.rotation = angle + Math.PI;
        streak.sprite.visible = true;
        streak.sprite.alpha = 0.82;
        streak.baseAlpha = 0.82;
        streak.vx = backX * 65 + perpX * side * 22;
        streak.vy = backY * 65 + perpY * side * 22;
        streak.gravity = 0;
        streak.drag = 0.9;
        streak.vRot = 0;
        streak.startScale = 0.52;
        streak.endScale = 0.08;
        streak.lifeMs = 180;
        streak.maxLifeMs = 180;
        streak.sprite.scale.set(0.52);
      }
    }
  }

  private emitTornadoSpiralParticles(
    kind: 'cyclone' | 'fire_tornado' | 'blizzard_vortex',
    cx: number,
    cy: number,
    radius: number,
    funnelH: number,
    hazardId: number,
  ): void {
    const count = 2 + (((this.renderSeq >> 1) + hazardId) & 1); // 2-3 spiraling particles every 2 frames
    for (let k = 0; k < count; k++) {
      const p = this.acquireParticle();
      if (!p) break;

      const startAng = this.rand() * Math.PI * 2;
      const startRad = Math.max(12, radius * (0.14 + this.rand() * 0.24));
      const startY = cy + 6 - this.rand() * (funnelH * 0.28);

      p.spiralCenterX = cx;
      p.spiralRadius = startRad;
      p.spiralRadiusVel = radius * (0.55 + this.rand() * 0.45);
      p.spiralAngle = startAng;
      p.spiralAngVel = (kind === 'fire_tornado' ? 11.5 : 10.2) + this.rand() * 4.5;
      p.vx = 0;
      p.vy = -(funnelH * (0.95 + this.rand() * 0.55));
      p.gravity = 0;
      p.drag = 1;

      p.sprite.position.set(cx + Math.cos(startAng) * startRad, startY);
      p.sprite.visible = true;

      if (kind === 'cyclone') {
        const isSpark = k % 2 === 0;
        p.sprite.texture = this.tex(isSpark ? 'fx_particle_spark' : 'fx_particle_shard');
        p.sprite.tint = this.rand() > 0.4 ? 0x34d399 : 0xa7f3d0;
        p.sprite.blendMode = 'add';
        p.baseAlpha = 0.92;
        p.vRot = (this.rand() - 0.5) * 14;
        p.startScale = isSpark ? 0.55 : 0.42;
        p.endScale = 0.1;
      } else if (kind === 'fire_tornado') {
        const isSmoke = k === 2 && this.rand() > 0.5;
        p.sprite.texture = this.tex(
          isSmoke ? 'fx_particle_smoke' : k % 2 === 0 ? 'fx_particle_ember' : 'fx_particle_spark',
        );
        p.sprite.tint = isSmoke ? 0x44403c : this.rand() > 0.4 ? 0xf97316 : 0xfef08a;
        p.sprite.blendMode = isSmoke ? 'normal' : 'add';
        p.baseAlpha = isSmoke ? 0.52 : 0.96;
        p.vRot = (this.rand() - 0.5) * 10;
        p.startScale = isSmoke ? 0.34 : 0.52;
        p.endScale = isSmoke ? 0.72 : 0.08;
      } else {
        const isShard = k % 2 === 0;
        p.sprite.texture = this.tex(isShard ? 'fx_particle_shard' : 'fx_particle_ember');
        p.sprite.tint = this.rand() > 0.4 ? 0x38bdf8 : 0xe0f2fe;
        p.sprite.blendMode = 'add';
        p.baseAlpha = 0.95;
        p.vRot = (this.rand() - 0.5) * 14;
        p.startScale = isShard ? 0.52 : 0.38;
        p.endScale = 0.1;
      }

      p.lifeMs = 340 + this.rand() * 200;
      p.maxLifeMs = p.lifeMs;
      p.sprite.alpha = p.baseAlpha;
      p.sprite.scale.set(p.startScale);
    }
  }

  private emitBeamSparks(
    x1: number,
    y1: number,
    dx: number,
    dy: number,
    len: number,
    isOrbital: boolean,
    element: ElementType,
  ): void {
    const ux = dx / len;
    const uy = dy / len;
    const px = -uy;
    const py = ux;

    // Clip ray to visible arena so scorching sparks always land onscreen
    let tMax = len;
    if (ux > 1e-4) tMax = Math.min(tMax, (LOGICAL_VIEWPORT.width - 12 - x1) / ux);
    else if (ux < -1e-4) tMax = Math.min(tMax, (12 - x1) / ux);
    if (uy > 1e-4) tMax = Math.min(tMax, (LOGICAL_VIEWPORT.height - 16 - y1) / uy);
    else if (uy < -1e-4) tMax = Math.min(tMax, (16 - y1) / uy);
    const visLen = Math.max(24, Math.min(len, tMax));

    // 2 scorching sparks tearing off mid-beam + 1-2 intense plasma sparks at visible beam tip/impact
    const count = isOrbital ? 3 : 2;
    for (let k = 0; k < count; k++) {
      const p = this.acquireParticle();
      if (!p) break;
      const isTip = k === count - 1;
      const distAlong = isTip
        ? visLen * (isOrbital ? 0.98 : 0.82 + this.rand() * 0.16)
        : visLen * (0.18 + this.rand() * 0.64);
      const side = this.rand() > 0.5 ? 1 : -1;
      const sx = x1 + ux * distAlong + px * (this.rand() - 0.5) * (isOrbital ? 28 : 12);
      const sy = y1 + uy * distAlong + py * (this.rand() - 0.5) * (isOrbital ? 28 : 12);

      const sprayAng = isTip
        ? this.rand() * Math.PI * 2
        : Math.atan2(uy, ux) + side * (0.55 + this.rand() * 0.9);
      const speed = (isTip ? 115 : 85) + this.rand() * 145;

      p.sprite.texture = this.tex(this.rand() > 0.35 ? 'fx_particle_spark' : 'fx_particle_ember');
      p.sprite.tint = isOrbital
        ? this.rand() > 0.45
          ? 0xfef08a
          : 0xf472b6
        : this.rand() > 0.35
          ? 0xffffff
          : ELEMENT_TINT[element];
      p.sprite.blendMode = 'add';
      p.sprite.position.set(sx, sy);
      p.sprite.rotation = sprayAng;
      p.sprite.visible = true;
      p.sprite.alpha = 0.96;
      p.baseAlpha = 0.96;
      p.vx = Math.cos(sprayAng) * speed;
      p.vy = Math.sin(sprayAng) * speed;
      p.gravity = 0;
      p.drag = 0.89;
      p.vRot = 0;
      p.startScale = isTip ? 0.62 : 0.46;
      p.endScale = 0.08;
      p.lifeMs = 150 + this.rand() * 110;
      p.maxLifeMs = p.lifeMs;
      p.sprite.scale.set(p.startScale);
    }
  }

  private syncHazards(hazards: readonly HazardSnapshot[], dtMs: number, dtSec: number): void {
    let groundIdx = 0;
    let tornadoIdx = 0;
    let vehIdx = 0;
    let droneIdx = 0;
    let ballIdx = 0;
    let beamIdx = 0;

    for (let i = 0; i < hazards.length; i++) {
      const h = hazards[i]!;
      const lifeRatio =
        h.durationSec > 0 ? Math.max(0, Math.min(1, h.remainingSec / h.durationSec)) : 1;
      const fadeAlpha = lifeRatio < 0.2 ? lifeRatio / 0.2 : 1;

      if (
        h.kind === 'cyclone' ||
        h.kind === 'fire_tornado' ||
        h.kind === 'blizzard_vortex'
      ) {
        if (tornadoIdx >= this.tornadoPool.length) {
          const groundShadow = new Sprite(this.tex('shadow_ellipse'));
          groundShadow.anchor.set(0.5);
          groundShadow.visible = false;
          this.shadowLayer.addChild(groundShadow);

          const groundAura = new Sprite(this.tex('fx_glow_soft'));
          groundAura.anchor.set(0.5);
          groundAura.blendMode = 'add';
          groundAura.visible = false;
          this.groundLightLayer.addChild(groundAura);

          const ringContainer = new Container();
          ringContainer.scale.set(1, 0.44);
          ringContainer.visible = false;

          const innerDarkRing = new Sprite(this.tex('fx_ring_shockwave'));
          innerDarkRing.anchor.set(0.5);
          innerDarkRing.blendMode = 'normal';
          innerDarkRing.alpha = 0.56;

          const outerRing = new Sprite(this.tex('fx_ring_shockwave'));
          outerRing.anchor.set(0.5);
          outerRing.blendMode = 'add';

          ringContainer.addChild(innerDarkRing, outerRing);
          this.groundHazardLayer.addChild(ringContainer);

          const funnel = new Sprite(this.tex('haz_cyclone'));
          funnel.anchor.set(0.5, 0.86);
          funnel.blendMode = 'normal';
          funnel.visible = false;
          this.tornadoLayer.addChild(funnel);

          this.tornadoPool.push({
            funnel,
            groundShadow,
            groundAura,
            ringContainer,
            outerRing,
            innerDarkRing,
          });
        }

        const tv = this.tornadoPool[tornadoIdx++]!;
        const isFire = h.kind === 'fire_tornado';
        const isIce = h.kind === 'blizzard_vortex';
        const frames = isFire
          ? FIRE_TORNADO_FRAMES
          : isIce
            ? BLIZZARD_VORTEX_FRAMES
            : CYCLONE_FRAMES;

        // 4-beat high-frequency wave frame swap + micro-mirror breathing (NO flat disc rotation!)
        const beat = Math.floor(this.clockMs / 85 + h.id) % 4;
        const frameIdx = beat & 1;
        const mirror = beat < 2 ? 1 : -1;
        const breathe = Math.sin(this.clockMs * 0.013 + h.id * 1.3);
        const targetH = Math.max(156, h.radius * 2.18);
        const baseScale = targetH / 208;

        tv.funnel.texture = this.tex(frames[frameIdx]!);
        tv.funnel.visible = true;
        tv.funnel.position.set(h.x, h.y + 8);
        tv.funnel.zIndex = h.y;
        tv.funnel.rotation = Math.sin(this.clockMs * 0.0042 + h.id * 1.7) * 0.085;
        tv.funnel.scale.set(
          mirror * baseScale * (1 + 0.072 * breathe),
          baseScale * (1 - 0.042 * breathe),
        );
        tv.funnel.alpha = fadeAlpha * 0.98;

        // Ground dark shadow + perspective spinning dark vortex dust & bright elemental ring
        tv.groundShadow.visible = true;
        tv.groundShadow.position.set(h.x, h.y + 10);
        tv.groundShadow.width = h.radius * 1.7;
        tv.groundShadow.height = h.radius * 0.72;
        tv.groundShadow.alpha = fadeAlpha * 0.62;

        const elemTint = isFire ? 0xf97316 : isIce ? 0x38bdf8 : 0x34d399;
        const darkRingTint = isFire ? 0x291108 : isIce ? 0x0c2d48 : 0x0a2e26;

        tv.groundAura.visible = true;
        tv.groundAura.position.set(h.x, h.y + 6);
        tv.groundAura.tint = elemTint;
        const auraW = h.radius * (2.05 + 0.14 * breathe);
        tv.groundAura.width = auraW;
        tv.groundAura.height = auraW * 0.46;
        tv.groundAura.alpha = fadeAlpha * (0.42 + 0.1 * breathe);

        tv.ringContainer.visible = true;
        tv.ringContainer.position.set(h.x, h.y + 7);
        const ringScale = (h.radius * 1.85) / 192;
        tv.outerRing.tint = elemTint;
        tv.outerRing.scale.set(ringScale * (1 + 0.05 * breathe));
        tv.outerRing.alpha = fadeAlpha * 0.72;
        tv.outerRing.rotation += dtSec * 7.2;

        tv.innerDarkRing.tint = darkRingTint;
        tv.innerDarkRing.scale.set(ringScale * 0.76);
        tv.innerDarkRing.alpha = fadeAlpha * 0.58;
        tv.innerDarkRing.rotation -= dtSec * 5.6;

        // Every 2 frames spray 2-3 spiraling particles climbing up around the funnel
        if (dtMs > 0 && ((this.renderSeq + h.id) & 1) === 0) {
          this.emitTornadoSpiralParticles(h.kind, h.x, h.y, h.radius, targetH, h.id);
        }
      } else if (
        h.kind === 'fire_zone' ||
        h.kind === 'scorched_trail' ||
        h.kind === 'cryo_mist'
      ) {
        if (groundIdx >= this.groundHazardPool.length) {
          const sp = new Sprite(this.tex('haz_fire_zone'));
          sp.anchor.set(0.5);
          this.groundHazardLayer.addChild(sp);
          this.groundHazardPool.push(sp);
        }
        const sp = this.groundHazardPool[groundIdx++]!;
        sp.texture = this.tex(`haz_${h.kind}`);
        sp.visible = true;
        sp.position.set(h.x, h.y);
        const diameter = Math.max(48, h.radius * 2.15);
        sp.width = diameter;
        sp.height = diameter;
        sp.alpha = fadeAlpha * (h.kind === 'scorched_trail' ? 0.85 : 0.92);
        sp.rotation = (h.id * 1.37) % (Math.PI * 2);
      } else if (h.kind === 'armored_car' || h.kind === 'doomsday_tank') {
        if (vehIdx >= this.vehiclePool.length) {
          const sp = new Sprite(this.tex('veh_armored_car'));
          sp.anchor.set(0.5);
          this.entityLayer.addChild(sp);
          const sh = new Sprite(this.tex('shadow_ellipse'));
          sh.anchor.set(0.5);
          this.shadowLayer.addChild(sh);
          this.vehiclePool.push({ sprite: sp, shadow: sh });
        }
        const pair = this.vehiclePool[vehIdx++]!;
        const isTank = h.kind === 'doomsday_tank';
        pair.sprite.texture = this.tex(isTank ? 'veh_doomsday_tank' : 'veh_armored_car');
        pair.sprite.visible = true;
        const rumble = Math.sin(this.clockMs * 0.04 + h.id) * 1.5;
        pair.sprite.position.set(h.x + rumble, h.y);
        pair.sprite.zIndex = h.y;
        const vehScale = isTank ? 0.78 : 0.68;
        pair.sprite.scale.set(vehScale);
        pair.sprite.rotation = (h.angle ?? -Math.PI / 2) + Math.PI / 2;

        pair.shadow.visible = true;
        pair.shadow.position.set(h.x, h.y + 12);
        pair.shadow.width = isTank ? 116 : 92;
        pair.shadow.height = isTank ? 58 : 46;
        pair.shadow.alpha = 0.62;
      } else if (h.kind === 'drone') {
        if (droneIdx >= this.dronePool.length) {
          const sp = new Sprite(this.tex(DRONE_FRAMES[0]));
          sp.anchor.set(0.5);
          this.airLayer.addChild(sp);
          const sh = new Sprite(this.tex('shadow_ellipse'));
          sh.anchor.set(0.5);
          this.shadowLayer.addChild(sh);
          this.dronePool.push({ sprite: sp, shadow: sh });
        }
        const pair = this.dronePool[droneIdx++]!;
        const frame = Math.floor(this.clockMs * 0.022) % 2;
        pair.sprite.texture = this.tex(DRONE_FRAMES[frame]!);
        pair.sprite.visible = true;
        const bob = Math.sin(this.clockMs * 0.01 + h.id) * 3.5;
        pair.sprite.position.set(h.x, h.y + bob);
        pair.sprite.scale.set(0.72);
        pair.sprite.rotation = Math.sin(this.clockMs * 0.005 + h.id) * 0.1;

        pair.shadow.visible = true;
        pair.shadow.position.set(h.x, h.y + 34);
        pair.shadow.width = 52;
        pair.shadow.height = 24;
        pair.shadow.alpha = 0.36;
      } else if (h.kind === 'ball_lightning') {
        if (ballIdx >= this.ballLightningPool.length) {
          const sp = new Sprite(this.tex('haz_ball_lightning'));
          sp.anchor.set(0.5);
          sp.blendMode = 'add';
          this.additiveFxLayer.addChild(sp);
          this.ballLightningPool.push(sp);
        }
        const sp = this.ballLightningPool[ballIdx++]!;
        sp.visible = true;
        sp.position.set(h.x, h.y);
        const pulse = 0.92 + 0.14 * Math.sin(this.clockMs * 0.024 + h.id);
        const d = Math.max(46, h.radius * 2.2) * pulse;
        sp.width = d;
        sp.height = d;
        sp.rotation += dtSec * 6;
        sp.alpha = fadeAlpha;
      } else if (h.kind === 'beam_ray' || h.kind === 'orbital_laser') {
        if (beamIdx >= this.beamPool.length) {
          const outerBeam = new Sprite(this.tex('beam_segment'));
          outerBeam.anchor.set(0.5, 1);
          outerBeam.blendMode = 'add';

          const coreBeam = new Sprite(this.tex('beam_segment'));
          coreBeam.anchor.set(0.5, 1);
          coreBeam.blendMode = 'add';
          coreBeam.tint = 0xffffff;

          const startGlow = new Sprite(this.tex('fx_glow_soft'));
          startGlow.anchor.set(0.5);
          startGlow.blendMode = 'add';

          const capStart = new Sprite(this.tex('beam_cap'));
          capStart.anchor.set(0.5);
          capStart.blendMode = 'add';

          const startRayA = new Sprite(this.tex('fx_particle_spark'));
          startRayA.anchor.set(0.5);
          startRayA.blendMode = 'add';
          startRayA.tint = 0xffffff;

          const startRayB = new Sprite(this.tex('fx_particle_spark'));
          startRayB.anchor.set(0.5);
          startRayB.blendMode = 'add';
          startRayB.tint = 0xffffff;

          const capEnd = new Sprite(this.tex('beam_cap'));
          capEnd.anchor.set(0.5);
          capEnd.blendMode = 'add';

          this.additiveFxLayer.addChild(
            outerBeam,
            coreBeam,
            startGlow,
            capStart,
            startRayA,
            startRayB,
            capEnd,
          );
          this.beamPool.push({
            outerBeam,
            coreBeam,
            capStart,
            startGlow,
            startRayA,
            startRayB,
            capEnd,
          });
        }
        const b = this.beamPool[beamIdx++]!;
        const isOrbital = h.kind === 'orbital_laser';
        const beamTex = this.tex(isOrbital ? 'beam_orbital' : 'beam_segment');
        b.outerBeam.texture = beamTex;
        b.coreBeam.texture = beamTex;
        b.outerBeam.visible = true;
        b.coreBeam.visible = true;
        b.capStart.visible = true;
        b.startGlow.visible = true;
        b.startRayA.visible = true;
        b.startRayB.visible = true;
        b.capEnd.visible = true;

        const x1 = h.x;
        const y1 = isOrbital ? 0 : h.y;
        const x2 =
          h.x2 !== undefined
            ? h.x2
            : isOrbital
              ? h.x
              : h.x + Math.cos(h.angle ?? -Math.PI / 2) * 860;
        const y2 =
          h.y2 !== undefined
            ? h.y2
            : isOrbital
              ? h.y
              : h.y + Math.sin(h.angle ?? -Math.PI / 2) * 860;

        const dx = x2 - x1;
        const dy = y2 - y1;
        const len = Math.max(16, Math.hypot(dx, dy));
        const rot = Math.atan2(dy, dx) + Math.PI / 2;
        const perpX = -dy / len;
        const perpY = dx / len;

        // Dual-core beam: broad pulsating outer plasma halo + intensely jittering white-hot inner core
        const outerPulse = 0.88 + 0.2 * Math.sin(this.clockMs * 0.045 + h.id);
        const coreJitter = 0.72 + 0.52 * this.rand();
        const lateralJitter = (this.rand() - 0.5) * 3.4;
        const baseW = h.width ?? (isOrbital ? 90 : 28);
        const outerW = baseW * 1.85 * outerPulse;
        const coreW = baseW * 0.5 * coreJitter;
        const tint = isOrbital ? 0xfef08a : ELEMENT_TINT[h.element];

        b.outerBeam.position.set(x1, y1);
        b.outerBeam.rotation = rot;
        b.outerBeam.width = outerW;
        b.outerBeam.height = len;
        b.outerBeam.alpha = fadeAlpha * 0.84;
        b.outerBeam.tint = isOrbital ? 0xf59e0b : tint;

        b.coreBeam.position.set(x1 + perpX * lateralJitter, y1 + perpY * lateralJitter);
        b.coreBeam.rotation = rot;
        b.coreBeam.width = coreW;
        b.coreBeam.height = len;
        b.coreBeam.alpha = fadeAlpha * (0.85 + 0.15 * this.rand());
        b.coreBeam.tint = 0xffffff;

        // High-energy muzzle charge starburst at beam origin
        const starPulse = 0.85 + 0.32 * this.rand();
        b.startGlow.position.set(x1, y1);
        b.startGlow.width = outerW * 1.85 * starPulse;
        b.startGlow.height = outerW * 1.85 * starPulse;
        b.startGlow.alpha = fadeAlpha * 0.72;
        b.startGlow.tint = tint;

        b.capStart.position.set(x1, y1);
        b.capStart.width = outerW * 1.05 * starPulse;
        b.capStart.height = outerW * 1.05 * starPulse;
        b.capStart.alpha = fadeAlpha * 0.96;
        b.capStart.tint = 0xffffff;

        const rayRot = this.clockMs * 0.012 + h.id;
        const rayLen = outerW * (1.25 + 0.45 * this.rand());
        const rayThick = Math.max(8, baseW * 0.36);
        b.startRayA.position.set(x1, y1);
        b.startRayA.rotation = rayRot;
        b.startRayA.width = rayLen;
        b.startRayA.height = rayThick;
        b.startRayA.alpha = fadeAlpha * 0.92;

        b.startRayB.position.set(x1, y1);
        b.startRayB.rotation = rayRot + Math.PI * 0.5;
        b.startRayB.width = rayLen * 0.9;
        b.startRayB.height = rayThick;
        b.startRayB.alpha = fadeAlpha * 0.92;

        b.capEnd.position.set(x2, y2);
        b.capEnd.width = outerW * 1.45 * starPulse;
        b.capEnd.height = outerW * 1.45 * starPulse;
        b.capEnd.alpha = fadeAlpha;
        b.capEnd.tint = tint;

        // Continuous ionizing scorching sparks along visible mid-section & beam end
        if (dtMs > 0) {
          this.emitBeamSparks(x1, y1, dx, dy, len, isOrbital, h.element);
        }
      }
    }

    for (let i = tornadoIdx; i < this.tornadoPool.length; i++) {
      const tv = this.tornadoPool[i]!;
      tv.funnel.visible = false;
      tv.groundShadow.visible = false;
      tv.groundAura.visible = false;
      tv.ringContainer.visible = false;
    }
    for (let i = groundIdx; i < this.groundHazardPool.length; i++) {
      this.groundHazardPool[i]!.visible = false;
    }
    for (let i = vehIdx; i < this.vehiclePool.length; i++) {
      this.vehiclePool[i]!.sprite.visible = false;
      this.vehiclePool[i]!.shadow.visible = false;
    }
    for (let i = droneIdx; i < this.dronePool.length; i++) {
      this.dronePool[i]!.sprite.visible = false;
      this.dronePool[i]!.shadow.visible = false;
    }
    for (let i = ballIdx; i < this.ballLightningPool.length; i++) {
      this.ballLightningPool[i]!.visible = false;
    }
    for (let i = beamIdx; i < this.beamPool.length; i++) {
      const b = this.beamPool[i]!;
      b.outerBeam.visible = false;
      b.coreBeam.visible = false;
      b.capStart.visible = false;
      b.startGlow.visible = false;
      b.startRayA.visible = false;
      b.startRayB.visible = false;
      b.capEnd.visible = false;
    }
  }

  private syncFocusReticle(snapshot: BattleSnapshot, dtSec: number): void {
    const active = snapshot.focusRemainingSec > 0;
    this.focusReticleSprite.visible = active;
    if (!active) return;
    this.focusReticleSprite.position.set(snapshot.focusTargetX, snapshot.focusTargetY);
    this.focusReticleSprite.rotation += dtSec * 2.4;
    const pulse = 0.56 + 0.08 * Math.sin(this.clockMs * 0.014);
    this.focusReticleSprite.scale.set(pulse);
    this.focusReticleSprite.alpha = Math.min(1, snapshot.focusRemainingSec * 2);
  }

  // ==========================================================================
  // Event Consumption (Gun, Skill, Hit, Kill, Explosion, Chain Arc, Wall, Pulse)
  // ==========================================================================

  private consumeEvents(events: readonly BattleEvent[]): void {
    for (let i = 0; i < events.length; i++) {
      const ev = events[i]!;
      switch (ev.type) {
        case 'gun_fire': {
          this.heroRecoil = ev.barrage ? 9 : 5.5;
          this.muzzleFlashMs = 60;
          this.heroFireLightMs = HERO_FIRE_LIGHT_MS;
          this.muzzleFrame = (this.muzzleFrame + 1) % 2;
          this.muzzleFlashSprite.texture = this.tex(MUZZLE_FLASH_FRAMES[this.muzzleFrame]!);
          const flashTint =
            ev.element === 'physical' ? 0xffffff : ELEMENT_TINT[ev.element];
          const lightTint =
            ev.element === 'physical' ? 0xfdba74 : ELEMENT_TINT[ev.element];
          this.muzzleFlashSprite.tint = flashTint;
          this.muzzleGlowSprite.tint = lightTint;
          this.heroFireDeckLight.tint = lightTint;
          this.heroShoulderLight.tint = lightTint;

          // Eject gleaming brass shell casing(s) to the right onto the defense deck
          this.spawnShellCasing(this.heroVisualRot);
          if (ev.barrage || ev.skinId === 'twin_gatling') {
            this.spawnShellCasing(this.heroVisualRot);
          }
          break;
        }
        case 'skill_cast': {
          const tx = ev.targetX ?? ev.x;
          const ty = ev.targetY ?? ev.y;
          if (ev.skillId === 'emp_strike') {
            this.spawnEmpPillar(tx, ty);
          }
          if (this.currentCoreId) {
            const strong = matchesCoreSkill(
              this.currentCoreId,
              ev.skillId,
              ev.synergyVariant,
            );
            this.triggerCorePulse(strong ? 1.0 : 0.42, strong, tx, ty);
          }
          break;
        }
        case 'enemy_hit': {
          const vis = this.activeEnemies.get(ev.enemyId);
          if (vis && !ev.blocked && !ev.immune) {
            vis.hitFlashMs = 60;
            if (!ev.dot) {
              vis.squashT = 1.0;
            }
          }
          const popup = this.aggregator.push(ev, this.clockMs);
          if (popup) {
            this.spawnDamageText(popup);
          }
          if (!ev.dot && !ev.blocked && !ev.immune && (ev.crit || ev.execute)) {
            this.spawnHitSparks(ev.x, ev.y, ev.element, ev.execute ? 7 : 4);
            this.spawnImpactGlow(
              ev.x,
              ev.y,
              ev.execute ? 'fire' : ev.element,
              ev.execute ? 1.05 : 0.56,
              ev.execute ? 190 : 120,
            );
            if (ev.execute) this.addShake(4.5);
          }
          break;
        }
        case 'enemy_killed': {
          const pending = this.aggregator.flushEnemy(ev.enemyId);
          for (let j = 0; j < pending.length; j++) {
            this.spawnDamageText(pending[j]!);
          }
          this.spawnDeathParticles(ev.x, ev.y, ev.element, ev.wasFrozen, ev.isBoss);
          if (ev.isBoss) {
            this.spawnExplosionRing(ev.x, ev.y, 130, 'fire');
            this.spawnImpactGlow(ev.x, ev.y, 'fire', 2.1, 360);
            this.spawnGroundDecal(
              ev.x,
              ev.y,
              118,
              ev.wasFrozen || ev.element === 'ice' ? 'frost' : 'scorch',
              true,
            );
            this.spawnGroundLight(ev.x, ev.y, 'fire', 220, 0.72, 460);
            this.addShake(8);
          }
          break;
        }
        case 'explosion': {
          this.spawnExplosionRing(ev.x, ev.y, ev.radius, ev.element);
          this.spawnImpactGlow(
            ev.x,
            ev.y,
            ev.element,
            Math.max(0.65, (ev.radius * 2.1) / 128),
            ev.big ? 260 : 180,
          );
          this.spawnGroundDecal(
            ev.x,
            ev.y,
            ev.radius,
            ev.element === 'ice' ? 'frost' : 'scorch',
            Boolean(ev.big),
          );
          this.spawnGroundLight(
            ev.x,
            ev.y,
            ev.element,
            Math.max(96, ev.radius * 2.15),
            ev.big ? 0.62 : 0.46,
            ev.big ? 380 : 250,
          );
          this.spawnBurstParticles(ev.x, ev.y, ev.element, ev.big ? 22 : 16);
          this.addShake(ev.big ? 7.5 : 4.5);
          break;
        }
        case 'chain_arc': {
          this.spawnChainArc(ev.x1, ev.y1, ev.x2, ev.y2, ev.element);
          this.spawnGroundLight(ev.x2, ev.y2, ev.element, 76, 0.3, 150);
          break;
        }
        case 'wall_hit': {
          if (!ev.blocked) {
            this.wallHitFlashMs = 140;
            this.redVignetteMs = 220;
            this.addShake(ev.damage >= 50 ? 7 : 4);
          } else {
            this.spawnExplosionRing(ev.x, WALL_Y, 44, 'ice');
            if (this.currentCoreId === 'core_bastion') {
              this.triggerCorePulse(0.9, true);
            }
          }
          if (ev.reflected) {
            this.spawnChainArc(
              ev.x,
              WALL_Y,
              ev.x + (this.rand() - 0.5) * 40,
              WALL_Y - 48,
              'electric',
            );
          }
          break;
        }
        case 'wall_heal': {
          if (this.currentCoreId === 'core_bastion') {
            this.triggerCorePulse(0.7, true);
          }
          break;
        }
        case 'emergency_pulse': {
          this.pulseWaveMs = 680;
          this.addShake(8);
          if (this.currentCoreId) {
            this.triggerCorePulse(1.0, true);
          }
          break;
        }
        case 'boss_spawn': {
          this.redVignetteMs = 340;
          this.addShake(6.5);
          break;
        }
        default:
          break;
      }
    }
  }

  // ==========================================================================
  // VFX Spawners & Frame Updaters
  // ==========================================================================

  private addShake(amount: number): void {
    this.shakeIntensity = Math.min(8, Math.max(this.shakeIntensity, amount));
    this.shakeTimeMs = Math.max(this.shakeTimeMs, 180);
  }

  private spawnImpactGlow(
    x: number,
    y: number,
    element: ElementType,
    endScale: number,
    lifeMs: number,
  ): void {
    let slot: ActiveImpactGlow | undefined;
    for (let i = 0; i < this.impactGlowPool.length; i++) {
      if (this.impactGlowPool[i]!.lifeMs <= 0) {
        slot = this.impactGlowPool[i];
        break;
      }
    }
    if (!slot) slot = this.impactGlowPool[0]!;

    slot.sprite.position.set(x, y);
    slot.sprite.tint = element === 'physical' ? 0xfef08a : ELEMENT_TINT[element];
    slot.startScale = endScale * 0.35;
    slot.endScale = endScale;
    slot.maxAlpha = 0.88;
    slot.sprite.scale.set(slot.startScale);
    slot.sprite.alpha = slot.maxAlpha;
    slot.sprite.visible = true;
    slot.lifeMs = lifeMs;
    slot.maxLifeMs = lifeMs;
  }

  private spawnChainArc(
    x1: number,
    y1: number,
    x2: number,
    y2: number,
    element: 'electric' | 'energy',
  ): void {
    let slot: ActiveArc | undefined;
    for (let i = 0; i < this.arcPool.length; i++) {
      if (this.arcPool[i]!.lifeMs <= 0) {
        slot = this.arcPool[i];
        break;
      }
    }
    if (!slot) slot = this.arcPool[0]!;

    const dx = x2 - x1;
    const dy = y2 - y1;
    const dist = Math.max(12, Math.hypot(dx, dy));
    slot.frameIdx = Math.floor(this.rand() * 3) % 3;
    slot.sprite.texture = this.tex(ARC_FRAMES[slot.frameIdx]!);
    slot.sprite.position.set(x1, y1);
    slot.sprite.rotation = Math.atan2(dy, dx);
    slot.sprite.width = dist;
    slot.sprite.height = Math.min(64, Math.max(32, dist * 0.34));
    slot.sprite.tint = element === 'energy' ? 0xf472b6 : 0xffffff;
    slot.sprite.alpha = 1;
    slot.sprite.visible = true;
    slot.lifeMs = 170;
    slot.maxLifeMs = 170;
    slot.swapElapsedMs = 0;
  }

  private spawnEmpPillar(tx: number, ty: number): void {
    let slot = this.empPillarPool[0]!;
    let minLife = Number.POSITIVE_INFINITY;
    for (let i = 0; i < this.empPillarPool.length; i++) {
      const cand = this.empPillarPool[i]!;
      if (cand.lifeMs <= 0) {
        slot = cand;
        break;
      }
      if (cand.lifeMs < minLife) {
        minLife = cand.lifeMs;
        slot = cand;
      }
    }

    const pillarH = Math.max(320, ty + 48);
    const depthBoost = Math.max(0, Math.min(0.36, (ty / WALL_Y) * 0.36));
    slot.targetX = tx;
    slot.targetY = ty;
    slot.baseScaleX = 0.94 + depthBoost + this.rand() * 0.16;
    slot.baseScaleY = pillarH / 310;
    slot.ringTargetScale = 0.95 + this.rand() * 0.2;
    slot.strobeSeed = this.rand() * 10;
    slot.lifeMs = 240;
    slot.maxLifeMs = 240;

    slot.pillar.position.set(tx, ty);
    slot.pillar.scale.set(slot.baseScaleX * 1.28, slot.baseScaleY * 0.45);
    slot.pillar.alpha = 1;
    slot.pillar.visible = true;

    slot.coreFlash.position.set(tx, ty);
    slot.coreFlash.scale.set(-slot.baseScaleX * 0.85, slot.baseScaleY * 0.45);
    slot.coreFlash.alpha = 0.9;
    slot.coreFlash.visible = true;

    slot.groundSpot.position.set(tx, ty + 2);
    slot.groundSpot.tint = 0x8b5cf6;
    slot.groundSpot.scale.set(1.15, 0.52);
    slot.groundSpot.alpha = 0.92;
    slot.groundSpot.visible = true;

    slot.ringContainer.position.set(tx, ty + 2);
    slot.ringContainer.visible = true;
    slot.groundRing.scale.set(0.28);
    slot.groundRing.alpha = 0.96;
    slot.groundRing.tint = 0x93c5fd;

    this.spawnGroundLight(tx, ty, 'electric', 138, 0.72, 280);
    this.addShake(5.5);

    // 14 high-voltage sparks erupting from lightning strike ground point
    for (let i = 0; i < 14; i++) {
      const p = this.acquireParticle();
      if (!p) break;
      const angle = this.rand() * Math.PI * 2;
      const speed = 125 + this.rand() * 195;
      p.sprite.texture = this.tex(i % 4 === 0 ? 'fx_particle_ember' : 'fx_particle_spark');
      p.sprite.tint = i % 3 === 0 ? 0xffffff : i % 2 === 0 ? 0xc084fc : 0x38bdf8;
      p.sprite.blendMode = 'add';
      p.sprite.position.set(tx + (this.rand() - 0.5) * 14, ty + (this.rand() - 0.5) * 10);
      p.sprite.rotation = angle;
      p.sprite.visible = true;
      p.sprite.alpha = 1;
      p.baseAlpha = 1;
      p.vx = Math.cos(angle) * speed;
      p.vy = Math.sin(angle) * speed * 0.65 - 35;
      p.gravity = 120;
      p.drag = 0.89;
      p.vRot = 0;
      p.startScale = 0.58 + this.rand() * 0.25;
      p.endScale = 0.08;
      p.lifeMs = 220 + this.rand() * 140;
      p.maxLifeMs = p.lifeMs;
      p.sprite.scale.set(p.startScale);
    }
  }

  private spawnExplosionRing(x: number, y: number, radius: number, element: ElementType): void {
    let slot: ActiveRing | undefined;
    for (let i = 0; i < this.ringPool.length; i++) {
      if (this.ringPool[i]!.lifeMs <= 0) {
        slot = this.ringPool[i];
        break;
      }
    }
    if (!slot) slot = this.ringPool[0]!;

    const tint = ELEMENT_TINT[element];
    const targetScale = Math.max(0.38, (radius * 2.15) / 192);
    slot.ring.position.set(x, y);
    slot.ring.tint = tint;
    slot.ring.scale.set(targetScale * 0.25);
    slot.ring.alpha = 0.96;
    slot.ring.visible = true;

    const isWarmVolumetric =
      element === 'fire' || element === 'ordnance' || element === 'physical';
    if (isWarmVolumetric) {
      slot.cloud.texture = this.tex('fx_explosion_glow');
      slot.cloud.blendMode = 'normal';
      slot.cloud.tint = 0xffffff;
    } else if (element === 'ice') {
      slot.cloud.texture = this.tex('haz_cryo_mist');
      slot.cloud.blendMode = 'add';
      slot.cloud.tint = 0xdbf4ff;
    } else if (element === 'electric') {
      slot.cloud.texture = this.tex('haz_ball_lightning');
      slot.cloud.blendMode = 'add';
      slot.cloud.tint = 0xede9fe;
    } else {
      slot.cloud.texture = this.tex('fx_explosion_glow');
      slot.cloud.blendMode = 'add';
      slot.cloud.tint = element === 'wind' ? 0x6ee7b7 : 0xf9a8d4;
    }

    const cloudRefSize = isWarmVolumetric || element === 'wind' || element === 'energy' ? 196 : 160;
    const cloudBaseScale = Math.max(0.45, (radius * 2.05) / cloudRefSize);
    slot.cloud.position.set(x, y);
    slot.cloud.rotation = (this.rand() - 0.5) * 0.7;
    slot.cloud.scale.set(cloudBaseScale * 0.28);
    slot.cloud.alpha = 0.6;
    slot.cloud.visible = true;

    const flashBaseScale = Math.max(0.55, (radius * 2.1) / 128);
    slot.flash.position.set(x, y);
    slot.flash.tint = 0xffffff;
    slot.flash.scale.set(flashBaseScale * 0.45);
    slot.flash.alpha = 0.96;
    slot.flash.visible = true;

    slot.startScale = targetScale * 0.25;
    slot.endScale = targetScale * 1.18;
    slot.cloudBaseScale = cloudBaseScale;
    slot.flashBaseScale = flashBaseScale;
    slot.cloudVRot = (this.rand() > 0.5 ? 1 : -1) * (0.65 + this.rand() * 0.85);
    slot.lifeMs = 450; // 90ms elastic burst + 360ms rolling dissipation
    slot.maxLifeMs = 450;
  }

  private spawnGroundDecal(
    x: number,
    y: number,
    radius: number,
    kind: 'scorch' | 'frost',
    big: boolean,
  ): void {
    // Pick first free slot, otherwise recycle the oldest (smallest remaining lifeMs)
    let slot = this.decalPool[0]!;
    let minLife = Number.POSITIVE_INFINITY;
    for (let i = 0; i < this.decalPool.length; i++) {
      const candidate = this.decalPool[i]!;
      if (candidate.lifeMs <= 0) {
        slot = candidate;
        break;
      }
      if (candidate.lifeMs < minLife) {
        minLife = candidate.lifeMs;
        slot = candidate;
      }
    }

    const decalY = Math.min(y, WALL_VISUAL_Y - 58);
    const diameter = Math.max(66, Math.min(184, radius * 2.05));
    const scaleX = diameter / 144;
    slot.sprite.texture = this.tex(kind === 'frost' ? 'fx_decal_frost' : 'fx_decal_scorch');
    slot.sprite.position.set(x, decalY);
    slot.sprite.rotation = this.rand() * Math.PI * 2;
    slot.sprite.scale.set(scaleX, scaleX * 0.78);
    slot.baseAlpha = kind === 'frost' ? (big ? 0.86 : 0.72) : big ? 0.88 : 0.74;
    slot.sprite.alpha = slot.baseAlpha;
    slot.sprite.visible = true;
    slot.lifeMs = big ? 5200 : 4500;
    slot.maxLifeMs = slot.lifeMs;
  }

  private spawnGroundLight(
    x: number,
    y: number,
    element: ElementType,
    radiusPx: number,
    maxAlpha: number,
    lifeMs: number,
  ): void {
    let slot = this.groundLightPool[0]!;
    let minLife = Number.POSITIVE_INFINITY;
    for (let i = 0; i < this.groundLightPool.length; i++) {
      const candidate = this.groundLightPool[i]!;
      if (candidate.lifeMs <= 0) {
        slot = candidate;
        break;
      }
      if (candidate.lifeMs < minLife) {
        minLife = candidate.lifeMs;
        slot = candidate;
      }
    }

    const endScale = (radiusPx * 2) / 128;
    slot.sprite.position.set(x, Math.min(y, WALL_VISUAL_Y - 36));
    slot.sprite.tint = element === 'physical' ? 0xfdba74 : ELEMENT_TINT[element];
    slot.startScale = endScale * 0.45;
    slot.endScale = endScale;
    slot.maxAlpha = maxAlpha;
    slot.sprite.scale.set(slot.startScale, slot.startScale * 0.72);
    slot.sprite.alpha = maxAlpha;
    slot.sprite.visible = true;
    slot.lifeMs = lifeMs;
    slot.maxLifeMs = lifeMs;
  }

  private spawnShellCasing(heroRot: number): void {
    let slot = this.shellPool[0]!;
    let minLife = Number.POSITIVE_INFINITY;
    for (let i = 0; i < this.shellPool.length; i++) {
      const candidate = this.shellPool[i]!;
      if (candidate.lifeMs <= 0) {
        slot = candidate;
        break;
      }
      if (candidate.lifeMs < minLife) {
        minLife = candidate.lifeMs;
        slot = candidate;
      }
    }

    const cosH = Math.cos(heroRot);
    const sinH = Math.sin(heroRot);
    const ex = HERO_X + (16 * cosH + 12 * sinH) + (this.rand() - 0.5) * 4;
    const ey = HERO_Y + (16 * sinH - 12 * cosH) + (this.rand() - 0.5) * 4;

    slot.x = ex;
    slot.y = ey;
    slot.vx = 78 + this.rand() * 68;
    slot.vy = -125 - this.rand() * 68;
    slot.floorY = HERO_Y + 34 + this.rand() * 14;
    slot.vRot = 14 + this.rand() * 14;
    slot.bounces = 0;
    slot.lifeMs = 950 + this.rand() * 260;
    slot.maxLifeMs = slot.lifeMs;

    const sc = 0.58 + this.rand() * 0.14;
    slot.sprite.position.set(ex, ey);
    slot.sprite.rotation = this.rand() * Math.PI * 2;
    slot.sprite.scale.set(sc);
    slot.sprite.alpha = 1;
    slot.sprite.visible = true;
  }

  private spawnDirectionalSparks(
    x: number,
    y: number,
    dirAngle: number,
    element: ElementType,
    count: number,
  ): void {
    for (let i = 0; i < count; i++) {
      const p = this.acquireParticle();
      if (!p) break;
      const angle = dirAngle + (this.rand() - 0.5) * 0.78;
      const speed = 135 + this.rand() * 145;
      p.sprite.texture = this.tex('fx_particle_spark');
      p.sprite.tint = ELEMENT_TINT[element];
      p.sprite.blendMode = 'add';
      p.sprite.position.set(x, y);
      p.sprite.rotation = angle;
      p.sprite.visible = true;
      p.sprite.alpha = 1;
      p.vx = Math.cos(angle) * speed;
      p.vy = Math.sin(angle) * speed;
      p.gravity = 0;
      p.drag = 0.9;
      p.vRot = 0;
      p.startScale = 0.55;
      p.endScale = 0.1;
      p.lifeMs = 230 + this.rand() * 90;
      p.maxLifeMs = p.lifeMs;
      p.sprite.scale.set(0.55);
    }
  }

  private acquireParticle(): ActiveParticle | null {
    for (let i = 0; i < this.particlePool.length; i++) {
      const p = this.particlePool[i]!;
      if (p.lifeMs <= 0) {
        p.spiralAngVel = 0;
        p.spiralRadiusVel = 0;
        p.baseAlpha = 1;
        p.sprite.rotation = 0;
        return p;
      }
    }
    return null;
  }

  private spawnDeathParticles(
    x: number,
    y: number,
    element: ElementType,
    wasFrozen: boolean,
    isBoss: boolean,
  ): void {
    const count = isBoss ? 24 : 8;
    const isIce = wasFrozen || element === 'ice';
    const isFire = !isIce && element === 'fire';
    const isElec = !isIce && (element === 'electric' || element === 'energy');

    for (let i = 0; i < count; i++) {
      const p = this.acquireParticle();
      if (!p) break;
      const angle = this.rand() * Math.PI * 2;
      const speed = (isBoss ? 140 : 85) + this.rand() * (isBoss ? 180 : 120);

      p.sprite.position.set(x + (this.rand() - 0.5) * 14, y + (this.rand() - 0.5) * 14);
      p.sprite.visible = true;
      p.sprite.alpha = 1;

      if (isIce) {
        p.sprite.texture = this.tex('fx_particle_shard');
        p.sprite.tint = i % 2 === 0 ? 0x7dd3fc : 0xe0f2fe;
        p.sprite.blendMode = 'add';
        p.vx = Math.cos(angle) * speed * 1.15;
        p.vy = Math.sin(angle) * speed - 35;
        p.gravity = 240;
        p.drag = 0.96;
        p.vRot = (this.rand() - 0.5) * 14;
        p.startScale = isBoss ? 0.8 : 0.52;
        p.endScale = 0.1;
        p.lifeMs = 360 + this.rand() * 200;
      } else if (isFire) {
        const smoke = i % 3 === 0;
        p.sprite.texture = this.tex(smoke ? 'fx_particle_smoke' : 'fx_particle_ember');
        p.sprite.tint = smoke ? 0x44403c : i % 2 === 0 ? 0xfb923c : 0xfef08a;
        p.sprite.blendMode = smoke ? 'normal' : 'add';
        p.vx = (this.rand() - 0.5) * 90;
        p.vy = -55 - this.rand() * 115;
        p.gravity = -40;
        p.drag = 0.95;
        p.vRot = (this.rand() - 0.5) * 6;
        p.startScale = smoke ? 0.55 : 0.48;
        p.endScale = smoke ? 1.05 : 0.08;
        p.lifeMs = 420 + this.rand() * 260;
      } else if (isElec) {
        p.sprite.texture = this.tex('fx_particle_spark');
        p.sprite.tint = element === 'energy' ? 0xf472b6 : i % 2 === 0 ? 0xc084fc : 0x38bdf8;
        p.sprite.blendMode = 'add';
        p.vx = Math.cos(angle) * speed * 1.6;
        p.vy = Math.sin(angle) * speed * 1.6;
        p.gravity = 0;
        p.drag = 0.88;
        p.vRot = 0;
        p.sprite.rotation = angle;
        p.startScale = isBoss ? 0.9 : 0.6;
        p.endScale = 0.12;
        p.lifeMs = 240 + this.rand() * 140;
      } else {
        const dust = i % 3 === 0;
        p.sprite.texture = this.tex(dust ? 'fx_particle_smoke' : 'fx_particle_shard');
        p.sprite.tint = dust ? 0x78716c : ELEMENT_TINT[element];
        p.sprite.blendMode = dust ? 'normal' : 'add';
        p.vx = Math.cos(angle) * speed;
        p.vy = Math.sin(angle) * speed - 45;
        p.gravity = 160;
        p.drag = 0.93;
        p.vRot = (this.rand() - 0.5) * 10;
        p.startScale = isBoss ? 0.72 : 0.44;
        p.endScale = 0.08;
        p.lifeMs = 320 + this.rand() * 180;
      }
      p.maxLifeMs = p.lifeMs;
      p.sprite.scale.set(p.startScale);
    }
  }

  private spawnHitSparks(x: number, y: number, element: ElementType, count: number): void {
    for (let i = 0; i < count; i++) {
      const p = this.acquireParticle();
      if (!p) break;
      const angle = this.rand() * Math.PI * 2;
      const speed = 90 + this.rand() * 120;
      p.sprite.texture = this.tex('fx_particle_spark');
      p.sprite.tint = ELEMENT_TINT[element];
      p.sprite.blendMode = 'add';
      p.sprite.position.set(x, y);
      p.sprite.rotation = angle;
      p.sprite.visible = true;
      p.sprite.alpha = 1;
      p.vx = Math.cos(angle) * speed;
      p.vy = Math.sin(angle) * speed;
      p.gravity = 0;
      p.drag = 0.88;
      p.vRot = 0;
      p.startScale = 0.48;
      p.endScale = 0.08;
      p.lifeMs = 185;
      p.maxLifeMs = 185;
      p.sprite.scale.set(0.48);
    }
  }

  private spawnBurstParticles(x: number, y: number, element: ElementType, count: number): void {
    const isIce = element === 'ice';
    const isFire = element === 'fire' || element === 'ordnance' || element === 'physical';
    const isElec = element === 'electric' || element === 'energy';
    const isBig = count >= 20;

    for (let i = 0; i < count; i++) {
      const p = this.acquireParticle();
      if (!p) break;
      const angle = (i / count) * Math.PI * 2 + (this.rand() - 0.5) * 0.42;
      const speed = (isBig ? 135 : 95) + this.rand() * (isBig ? 185 : 135);

      p.sprite.position.set(x + (this.rand() - 0.5) * 16, y + (this.rand() - 0.5) * 16);
      p.sprite.visible = true;
      p.sprite.alpha = 1;
      p.baseAlpha = 1;

      if (isIce) {
        const isMist = i % 4 === 0;
        p.sprite.texture = this.tex(isMist ? 'fx_particle_smoke' : 'fx_particle_shard');
        p.sprite.tint = isMist ? 0x7dd3fc : i % 2 === 0 ? 0x38bdf8 : 0xe0f2fe;
        p.sprite.blendMode = 'add';
        p.baseAlpha = isMist ? 0.58 : 0.96;
        p.vx = Math.cos(angle) * speed * (isMist ? 0.6 : 1.15);
        p.vy = Math.sin(angle) * speed * (isMist ? 0.6 : 1.0) - (isMist ? 10 : 30);
        p.gravity = isMist ? 0 : 210;
        p.drag = 0.94;
        p.vRot = (this.rand() - 0.5) * 14;
        p.startScale = isMist ? 0.45 : isBig ? 0.72 : 0.54;
        p.endScale = isMist ? 0.95 : 0.1;
        p.lifeMs = 340 + this.rand() * 210;
      } else if (isFire) {
        const isSmoke = i % 4 === 0;
        const isSpark = !isSmoke && i % 2 === 1;
        p.sprite.texture = this.tex(
          isSmoke ? 'fx_particle_smoke' : isSpark ? 'fx_particle_spark' : 'fx_particle_ember',
        );
        p.sprite.tint = isSmoke
          ? 0x44403c
          : i % 3 === 0
            ? 0xfef08a
            : 0xf97316;
        p.sprite.blendMode = isSmoke ? 'normal' : 'add';
        p.baseAlpha = isSmoke ? 0.62 : 0.98;
        p.vx = Math.cos(angle) * speed * (isSmoke ? 0.52 : 1.12);
        p.vy = Math.sin(angle) * speed * (isSmoke ? 0.52 : 1.0) - (isSmoke ? 24 : 20);
        p.gravity = isSmoke ? -35 : 130;
        p.drag = isSmoke ? 0.95 : 0.92;
        p.vRot = isSpark ? 0 : (this.rand() - 0.5) * 8;
        if (isSpark) p.sprite.rotation = angle;
        p.startScale = isSmoke ? 0.46 : isBig ? 0.68 : 0.52;
        p.endScale = isSmoke ? 1.15 : 0.08;
        p.lifeMs = (isSmoke ? 440 : 320) + this.rand() * 200;
      } else if (isElec) {
        p.sprite.texture = this.tex(i % 3 === 0 ? 'fx_particle_ember' : 'fx_particle_spark');
        p.sprite.tint =
          element === 'energy'
            ? i % 2 === 0
              ? 0xf472b6
              : 0xffffff
            : i % 3 === 0
              ? 0xffffff
              : i % 2 === 0
                ? 0xc084fc
                : 0x38bdf8;
        p.sprite.blendMode = 'add';
        p.vx = Math.cos(angle) * speed * 1.4;
        p.vy = Math.sin(angle) * speed * 1.4;
        p.gravity = 0;
        p.drag = 0.88;
        p.vRot = 0;
        p.sprite.rotation = angle;
        p.startScale = isBig ? 0.78 : 0.58;
        p.endScale = 0.1;
        p.lifeMs = 220 + this.rand() * 140;
      } else {
        p.sprite.texture = this.tex(i % 2 === 0 ? 'fx_particle_spark' : 'fx_particle_shard');
        p.sprite.tint = ELEMENT_TINT[element];
        p.sprite.blendMode = 'add';
        p.vx = Math.cos(angle) * speed;
        p.vy = Math.sin(angle) * speed;
        p.gravity = 0;
        p.drag = 0.92;
        p.vRot = (this.rand() - 0.5) * 10;
        p.startScale = 0.54;
        p.endScale = 0.08;
        p.lifeMs = 300 + this.rand() * 160;
      }

      p.maxLifeMs = p.lifeMs;
      p.sprite.alpha = p.baseAlpha;
      p.sprite.scale.set(p.startScale);
    }
  }

  private spawnDamageText(popup: DamagePopup): void {
    const slot = this.damageTexts[this.damageTextCursor]!;
    this.damageTextCursor = (this.damageTextCursor + 1) % DAMAGE_POOL_SIZE;

    const style = DAMAGE_STYLE_MAP[popup.kind];
    const isPunchy = popup.kind === 'crit' || popup.kind === 'execute';
    slot.active = true;
    slot.x = popup.x + (this.rand() - 0.5) * 28;
    slot.y = popup.y - 16 + (this.rand() - 0.5) * 10;
    slot.vx = (this.rand() - 0.5) * 20;
    slot.risePx = style.risePx;
    slot.lifeMs = style.lifeMs;
    slot.maxLifeMs = style.lifeMs;
    slot.baseScale = style.baseScale;
    slot.popScale = style.popScale;
    slot.isPunchy = isPunchy;

    slot.text.text = popup.text;
    slot.text.tint = style.tint;
    slot.text.position.set(slot.x, slot.y);
    slot.text.scale.set(isPunchy ? style.baseScale * 0.65 : style.popScale);
    slot.text.alpha = 1;
    slot.text.visible = true;
  }

  private updateDecals(dtMs: number): void {
    for (let i = 0; i < this.decalPool.length; i++) {
      const d = this.decalPool[i]!;
      if (d.lifeMs <= 0) continue;
      d.lifeMs -= dtMs;
      if (d.lifeMs <= 0) {
        d.sprite.visible = false;
        continue;
      }
      const p = 1 - d.lifeMs / d.maxLifeMs;
      // Hold steady for first 45% (~2s), then smoothly dissolve into the highway
      const fade = p < 0.45 ? 1 : Math.max(0, 1 - (p - 0.45) / 0.55);
      d.sprite.alpha = d.baseAlpha * fade * fade;
    }
  }

  private updateGroundLights(dtMs: number): void {
    for (let i = 0; i < this.groundLightPool.length; i++) {
      const g = this.groundLightPool[i]!;
      if (g.lifeMs <= 0) continue;
      g.lifeMs -= dtMs;
      if (g.lifeMs <= 0) {
        g.sprite.visible = false;
        continue;
      }
      const p = 1 - g.lifeMs / g.maxLifeMs;
      const easeOut = 1 - (1 - p) * (1 - p);
      const s = g.startScale + (g.endScale - g.startScale) * easeOut;
      g.sprite.scale.set(s, s * 0.72);
      g.sprite.alpha = g.maxAlpha * (1 - p) * (1 - p * 0.5);
    }
  }

  private updateShellCasings(dtMs: number, dtSec: number): void {
    const restFriction = Math.pow(0.82, dtMs / 16.67);
    for (let i = 0; i < this.shellPool.length; i++) {
      const s = this.shellPool[i]!;
      if (s.lifeMs <= 0) continue;
      s.lifeMs -= dtMs;
      if (s.lifeMs <= 0) {
        s.sprite.visible = false;
        continue;
      }
      s.vy += 580 * dtSec;
      s.x += s.vx * dtSec;
      s.y += s.vy * dtSec;
      s.sprite.rotation += s.vRot * dtSec;

      if (s.y >= s.floorY && s.vy > 0) {
        s.y = s.floorY;
        if (s.bounces < 2) {
          s.vy = -s.vy * 0.42;
          s.vx *= 0.62;
          s.vRot *= 0.52;
          s.bounces += 1;
        } else {
          s.vy = 0;
          s.vx *= restFriction;
          s.vRot *= restFriction;
        }
      }
      s.sprite.position.set(s.x, s.y);
      s.sprite.alpha = s.lifeMs < 300 ? Math.max(0, s.lifeMs / 300) : 1;
    }
  }

  private updateEmpPillars(dtMs: number): void {
    for (let i = 0; i < this.empPillarPool.length; i++) {
      const e = this.empPillarPool[i]!;
      if (e.lifeMs <= 0) continue;
      e.lifeMs -= dtMs;
      if (e.lifeMs <= 0) {
        e.pillar.visible = false;
        e.coreFlash.visible = false;
        e.groundSpot.visible = false;
        e.ringContainer.visible = false;
        continue;
      }
      const elapsed = e.maxLifeMs - e.lifeMs;
      const p = elapsed / e.maxLifeMs;

      // Instant sky-slam in first 30ms, then 220ms high-voltage strobe flicker
      const slamT = Math.min(1, elapsed / 30);
      const slamEase = 1 - (1 - slamT) * (1 - slamT);
      const tailFade = elapsed > 210 ? Math.max(0, 1 - (elapsed - 210) / 30) : 1;
      const strobePhase = Math.floor(elapsed / 26);
      const strobeHigh = (strobePhase & 1) === 0;
      const flip = ((strobePhase >> 1) & 1) === 0 ? 1 : -1;
      const jitterX = 0.88 + this.rand() * 0.34;

      const curScaleY = e.baseScaleY * (0.45 + 0.55 * slamEase);
      e.pillar.position.set(e.targetX + (this.rand() - 0.5) * 4, e.targetY);
      e.pillar.scale.set(flip * e.baseScaleX * jitterX * (1.2 - 0.2 * slamEase), curScaleY);
      e.pillar.alpha = (strobeHigh ? 1.0 : 0.44) * tailFade;

      e.coreFlash.position.set(e.targetX + (this.rand() - 0.5) * 5, e.targetY);
      e.coreFlash.scale.set(-flip * e.baseScaleX * (0.72 + 0.25 * this.rand()), curScaleY);
      e.coreFlash.alpha = (strobeHigh ? 0.92 : 0.32) * tailFade;

      // Ground purple-blue ionized bright spot
      const spotScale = (1.1 + 0.45 * p) * (strobeHigh ? 1.08 : 0.92);
      e.groundSpot.position.set(e.targetX, e.targetY + 2);
      e.groundSpot.tint = strobeHigh ? 0x60a5fa : 0x8b5cf6;
      e.groundSpot.scale.set(spotScale, spotScale * 0.46);
      e.groundSpot.alpha = (1 - p * 0.85) * 0.88;

      // Perspective expanding shock electric ring on ground
      const ringEase = 1 - (1 - p) * (1 - p);
      e.groundRing.scale.set(0.28 + e.ringTargetScale * ringEase);
      e.groundRing.alpha = Math.max(0, (1 - p) * 0.95);
      e.groundRing.rotation += dtMs * 0.008;
    }
  }

  private updateArcs(dtMs: number): void {
    for (let i = 0; i < this.arcPool.length; i++) {
      const a = this.arcPool[i]!;
      if (a.lifeMs <= 0) continue;
      a.lifeMs -= dtMs;
      if (a.lifeMs <= 0) {
        a.sprite.visible = false;
        continue;
      }
      a.swapElapsedMs += dtMs;
      if (a.swapElapsedMs >= 50) {
        a.swapElapsedMs = 0;
        a.frameIdx = (a.frameIdx + 1) % 3;
        a.sprite.texture = this.tex(ARC_FRAMES[a.frameIdx]!);
      }
      a.sprite.alpha = Math.min(1, (a.lifeMs / a.maxLifeMs) * 1.4);
    }
  }

  private updateRings(dtMs: number, dtSec: number): void {
    for (let i = 0; i < this.ringPool.length; i++) {
      const r = this.ringPool[i]!;
      if (r.lifeMs <= 0) continue;
      r.lifeMs -= dtMs;
      if (r.lifeMs <= 0) {
        r.ring.visible = false;
        r.cloud.visible = false;
        r.flash.visible = false;
        continue;
      }
      const elapsed = r.maxLifeMs - r.lifeMs;

      // Shockwave ring expands swiftly in first 340ms
      const ringP = Math.min(1, elapsed / 340);
      const ringEase = 1 - (1 - ringP) * (1 - ringP);
      r.ring.scale.set(r.startScale + (r.endScale - r.startScale) * ringEase);
      r.ring.alpha = Math.max(0, 1 - ringP);

      // Hand-painted volumetric explosion cloud: 90ms elastic burst (0.28 -> 1.32) + instant white flash + 360ms rolling fade
      if (elapsed <= 90) {
        const u = elapsed / 90;
        const c1 = 1.45;
        const c3 = c1 + 1;
        const backOut = 1 + c3 * Math.pow(u - 1, 3) + c1 * Math.pow(u - 1, 2);
        const mult = 0.28 + (1.32 - 0.28) * backOut;
        r.cloud.scale.set(r.cloudBaseScale * mult);
        r.cloud.alpha = Math.min(1, 0.55 + u * 0.65);

        r.flash.visible = true;
        r.flash.scale.set(r.flashBaseScale * (0.45 + 0.85 * Math.sin(u * Math.PI * 0.65)));
        r.flash.alpha = 0.96 * (1 - u * 0.22);
      } else {
        const v = Math.min(1, (elapsed - 90) / 360);
        const mult = 1.32 + 0.22 * v;
        r.cloud.scale.set(r.cloudBaseScale * mult);
        r.cloud.rotation += r.cloudVRot * dtSec;
        r.cloud.alpha = Math.max(0, (1 - v) * (1 - v * 0.35));

        if (v < 0.24) {
          r.flash.visible = true;
          r.flash.scale.set(r.flashBaseScale * (1.28 + v * 0.8));
          r.flash.alpha = Math.max(0, (1 - v / 0.24) * 0.72);
        } else {
          r.flash.visible = false;
        }
      }
    }
  }

  private updateImpactGlows(dtMs: number): void {
    for (let i = 0; i < this.impactGlowPool.length; i++) {
      const g = this.impactGlowPool[i]!;
      if (g.lifeMs <= 0) continue;
      g.lifeMs -= dtMs;
      if (g.lifeMs <= 0) {
        g.sprite.visible = false;
        continue;
      }
      const p = 1 - g.lifeMs / g.maxLifeMs;
      const easeOut = 1 - (1 - p) * (1 - p);
      g.sprite.scale.set(g.startScale + (g.endScale - g.startScale) * easeOut);
      g.sprite.alpha = g.maxAlpha * (1 - p) * (1 - p * 0.4);
    }
  }

  private updateParticles(dtMs: number, dtSec: number): void {
    const dragStep = Math.pow(0.95, dtMs / 16.67);
    for (let i = 0; i < this.particlePool.length; i++) {
      const p = this.particlePool[i]!;
      if (p.lifeMs <= 0) continue;
      p.lifeMs -= dtMs;
      if (p.lifeMs <= 0) {
        p.sprite.visible = false;
        continue;
      }

      if (p.spiralAngVel !== 0) {
        p.spiralAngle += p.spiralAngVel * dtSec;
        p.spiralRadius += p.spiralRadiusVel * dtSec;
        p.sprite.x = p.spiralCenterX + Math.cos(p.spiralAngle) * p.spiralRadius;
        p.sprite.y += p.vy * dtSec;
        p.sprite.rotation += p.vRot * dtSec;
      } else {
        p.vy += p.gravity * dtSec;
        p.vx *= dragStep;
        p.vy *= dragStep;
        p.sprite.x += p.vx * dtSec;
        p.sprite.y += p.vy * dtSec;
        p.sprite.rotation += p.vRot * dtSec;
      }

      const progress = 1 - p.lifeMs / p.maxLifeMs;
      const scale = p.startScale + (p.endScale - p.startScale) * progress;
      p.sprite.scale.set(scale);
      const depthBoost = p.spiralAngVel !== 0 ? 0.72 + 0.28 * Math.sin(p.spiralAngle) : 1;
      p.sprite.alpha = Math.max(0, p.baseAlpha * depthBoost * (1 - progress * progress));
    }
  }

  private updateAmbientParticles(dtSec: number): void {
    const w = LOGICAL_VIEWPORT.width;
    const h = LOGICAL_VIEWPORT.height;
    const pad = 28;
    for (let i = 0; i < this.ambientPool.length; i++) {
      const a = this.ambientPool[i]!;
      a.x += a.vx * dtSec;
      a.y += a.vy * dtSec;

      if (a.x > w + pad) a.x = -pad;
      else if (a.x < -pad) a.x = w + pad;
      if (a.y > h + pad) a.y = -pad;
      else if (a.y < -pad) a.y = h + pad;

      const sway =
        a.swayAmp > 0 ? Math.sin(this.clockMs * a.swayFreq + a.phase) * a.swayAmp : 0;
      a.sprite.position.set(a.x + sway, a.y);
      if (a.vRot !== 0) {
        a.sprite.rotation += a.vRot * dtSec;
      }
      const shimmer = 0.8 + 0.2 * Math.sin(this.clockMs * 0.004 + a.phase);
      a.sprite.alpha = a.baseAlpha * shimmer;
    }
  }

  private updateDamageTexts(dtMs: number): void {
    const dtSec = dtMs / 1000;
    for (let i = 0; i < this.damageTexts.length; i++) {
      const d = this.damageTexts[i]!;
      if (!d.active) continue;
      d.lifeMs -= dtMs;
      if (d.lifeMs <= 0) {
        d.active = false;
        d.text.visible = false;
        continue;
      }
      const p = 1 - d.lifeMs / d.maxLifeMs;
      const easeOut = 1 - (1 - p) * (1 - p);
      d.x += d.vx * dtSec;
      d.text.position.set(d.x, d.y - d.risePx * easeOut);

      let scale: number;
      if (d.isPunchy) {
        // Elastic pop-in for crits & executes: 0.65*base -> popScale -> baseScale
        if (p < 0.14) {
          const t = p / 0.14;
          const e = 1 - (1 - t) * (1 - t);
          scale = d.baseScale * 0.65 + (d.popScale - d.baseScale * 0.65) * e;
        } else if (p < 0.32) {
          const t = (p - 0.14) / 0.18;
          scale = d.popScale + (d.baseScale - d.popScale) * t;
        } else {
          scale = d.baseScale;
        }
      } else {
        scale =
          p < 0.2
            ? d.popScale - ((d.popScale - d.baseScale) * p) / 0.2
            : d.baseScale;
      }
      d.text.scale.set(scale);
      d.text.alpha = p > 0.66 ? Math.max(0, (1 - p) / 0.34) : 1;
    }
  }

  private updateOverlaysAndShake(dtMs: number): void {
    // Emergency Defense Pulse full-screen shockwave
    if (this.pulseWaveMs > 0) {
      this.pulseWaveMs = Math.max(0, this.pulseWaveMs - dtMs);
      const p = 1 - this.pulseWaveMs / 680;
      const ease = 1 - Math.pow(1 - p, 3);
      this.pulseWaveSprite.visible = this.pulseWaveMs > 0;
      this.pulseWaveSprite.position.set(HERO_X, WALL_Y);
      this.pulseWaveSprite.scale.set(0.5 + ease * 8.5);
      this.pulseWaveSprite.alpha = Math.max(0, (1 - p) * 0.95);

      this.pulseWashSprite.visible = this.pulseWaveMs > 300;
      this.pulseWashSprite.alpha = Math.max(0, ((this.pulseWaveMs - 300) / 380) * 0.42);
    }

    // Wall hit red flash overlay
    if (this.redVignetteMs > 0) {
      this.redVignetteMs = Math.max(0, this.redVignetteMs - dtMs);
      this.redVignetteSprite.visible = this.redVignetteMs > 0;
      this.redVignetteSprite.alpha = (this.redVignetteMs / 240) * 0.24;
    }

    // 4–8px synchronized screen shake across both worldContainer and full-bleed backdropLayer
    if (this.shakeTimeMs > 0) {
      this.shakeTimeMs = Math.max(0, this.shakeTimeMs - dtMs);
      const decay = this.shakeTimeMs / 180;
      const mag = this.shakeIntensity * decay;
      const sx = (this.rand() * 2 - 1) * mag * this.worldScale;
      const sy = (this.rand() * 2 - 1) * mag * this.worldScale;
      this.worldContainer.position.set(this.worldOffsetX + sx, this.worldOffsetY + sy);
      this.backdropLayer.position.set(this.backdropOffsetX + sx, this.backdropOffsetY + sy);
      if (this.shakeTimeMs === 0) {
        this.shakeIntensity = 0;
        this.worldContainer.position.set(this.worldOffsetX, this.worldOffsetY);
        this.backdropLayer.position.set(this.backdropOffsetX, this.backdropOffsetY);
      }
    }
  }

  // ==========================================================================
  // Input: Convert screen pointer coordinates -> 540×960 logical coordinates
  // ==========================================================================

  private handlePointerDown(e: PointerEvent): void {
    if (!this.onFocusPoint || this.destroyed) return;
    const rect = this.app.canvas.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;

    const canvasX = ((e.clientX - rect.left) / rect.width) * this.app.screen.width;
    const canvasY = ((e.clientY - rect.top) / rect.height) * this.app.screen.height;

    const logicalX = (canvasX - this.worldOffsetX) / this.worldScale;
    const logicalY = (canvasY - this.worldOffsetY) / this.worldScale;

    if (
      logicalX >= 0 &&
      logicalX <= LOGICAL_VIEWPORT.width &&
      logicalY >= 0 &&
      logicalY <= LOGICAL_VIEWPORT.height
    ) {
      this.onFocusPoint(logicalX, logicalY);
    }
  }
}
