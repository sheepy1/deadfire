import {
  Application,
  Assets,
  BitmapFont,
  BitmapText,
  Container,
  Rectangle,
  Sprite,
  Spritesheet,
  Texture,
  type Filter,
} from 'pixi.js';
import type { ActiveSkillId, BossId, CoreId, ElementType, EnemyKindId, GunSkinId } from '../data';
import type {
  BattleEvent,
  BattleSnapshot,
  EnemySnapshot,
  HazardSnapshot,
  ProjectileSnapshot,
  VehiclePhase,
} from '../engine/types';
import { getAudioManager } from '../audio/AudioManager';
import {
  ARC_FRAMES,
  ATLAS_JSON_URL,
  BLIZZARD_VORTEX_FRAMES,
  CYCLONE_FRAMES,
  DRONE_FRAMES,
  EMP_PILLAR_FRAMES,
  EXPLOSION_FLIPBOOK_FRAMES,
  FIRE_TORNADO_FRAMES,
  ICE_BURST_FRAMES,
  LAVA_ORB_FRAMES,
  MUZZLE_FLASH_FRAMES,
  chapterBgUrl,
} from './atlasManifest';
import {
  DAMAGE_STYLE_MAP,
  DamageTextAggregator,
  clampDamageTextSpawnY,
  type DamagePopup,
} from './damageAggregator';
import {
  DeathAnimPool,
  VfxFlipbookPool,
  type DeathEmitParticleCallback,
  type DeathParticleKind,
} from './fx';
import {
  BossRig,
  CORE_PET_AURA_TINT,
  CorePetRig,
  HeroRig,
  type MutableVec2,
} from './rig';
import { createBattleShaderSuite, type BattleShaderSuite } from './shaders';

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
const HERO_FIRE_LIGHT_MS = 82;

const CORE_PET_X = 200;
const CORE_PET_Y = 804;
const CORE_PET_BASE_SCALE = 0.5;

const TORNADO_FRAME_MS = 62.5; // 16 fps smooth 6-frame helical funnel cycle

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

/** v0.3.1 battlefield range guide, top fog fade & VFX budget constants (01 §5, 04 §1 & §1.2) */
export const TOP_FOG_STRIP_COUNT = 10;
export const TOP_FOG_STRIP_HEIGHT = 11; // 10 × 11 = 110px covering y ∈ [0, 110]
export const TOP_FOG_ALPHA_START = 0.65;
export const TOP_FOG_ALPHA_END = 0.03;

/** Hard cap <= 24 concurrent warning/range-guide sprites (6 gun + 5 car + 12 warning rings = 23 <= 24) */
export const MAX_GUIDE_AND_WARNING_SPRITES = 24;
export const GUN_GUIDE_SPRITE_COUNT = 6;
export const CAR_GUIDE_SPRITE_COUNT = 5;
export const WARNING_RING_POOL_SIZE = 12;

export const CYCLONE_MAX_LEAN_RAD = (10 * Math.PI) / 180;
export const DRONE_SHADOW_OFFSET_Y = 42;
export const CAR_BRAKE_SLAM_SCALE_Y = 0.92;
export const CAR_PLOW_VIBRATION_PX = 1.2;
export const CAR_RETREAT_FADE_SEC = 0.45;
export const BEAM_ACQUIRE_VISUAL_SEC = 0.08;
export const BEAM_END_BURST_VISUAL_SEC = 0.1;

export interface ParabolicShellVisual {
  readonly yOffset: number;
  readonly scaleMult: number;
  readonly shadowScale: number;
  readonly shadowAlpha: number;
}

export interface WarningRingVisual {
  readonly scale: number;
  readonly alpha: number;
}

export interface BeamFocusVisual {
  readonly widthMult: number;
  readonly coreRatio: number;
  readonly outerTint: number;
  readonly coreAlpha: number;
}

export interface CarPlowVfxParams {
  readonly sparkCount: number;
  readonly dustScaleMult: number;
  readonly vibrationPx: number;
}

export interface DroneOrientation {
  readonly rotation: number;
  readonly bankScaleX: number;
}

/**
 * Quadratic ease-out alpha ramp for the 10 horizontal top fog strips (y ∈ [0, 110]):
 * 0.65 at top edge decaying smoothly to 0.03 at y = 110 (single batched pixel_white DrawCall).
 */
export function computeTopFogStripAlphas(): number[] {
  const alphas: number[] = [];
  const denom = Math.max(1, TOP_FOG_STRIP_COUNT - 1);
  for (let i = 0; i < TOP_FOG_STRIP_COUNT; i++) {
    const t = i / denom;
    const ease = (1 - t) * (1 - t);
    const alpha = TOP_FOG_ALPHA_END + (TOP_FOG_ALPHA_START - TOP_FOG_ALPHA_END) * ease;
    alphas.push(Number(alpha.toFixed(4)));
  }
  return alphas;
}

/**
 * Parabolic thermobaric / bomber shell loft offset, 0.95 -> 1.37 -> 0.95 scale bell curve,
 * and separated ground shadow contraction.
 */
export function computeParabolicShellVisual(
  arcHeight: number,
  flightProgress: number,
): ParabolicShellVisual {
  const h = Number.isFinite(arcHeight) ? Math.max(0, arcHeight) : 0;
  const u = Number.isFinite(flightProgress) ? Math.max(0, Math.min(1, flightProgress)) : 0;
  const bell = 4 * u * (1 - u); // 0 -> 1 -> 0
  const scaleMult = Number((0.95 + 0.42 * bell).toFixed(4)); // 0.95 -> 1.37 -> 0.95
  const hNorm = Math.min(1, h / 95);
  return {
    yOffset: -h,
    scaleMult,
    shadowScale: Number((1 - 0.35 * hNorm).toFixed(4)),
    shadowAlpha: Number((0.52 - 0.22 * hNorm).toFixed(4)),
  };
}

/**
 * Contracting ground telegraph ring driven by projectile flightProgress (0..1).
 */
export function computeWarningRingVisual(
  flightProgress: number,
  targetRadiusPx: number,
): WarningRingVisual {
  const u = Number.isFinite(flightProgress) ? Math.max(0, Math.min(1, flightProgress)) : 0;
  const baseScale = Math.max(0.32, (targetRadiusPx * 2) / 192);
  const scale = Number((baseScale * (1.18 - 0.86 * u)).toFixed(4));
  const alpha = Number((0.32 + 0.54 * u).toFixed(4));
  return { scale, alpha };
}

/**
 * Beam ray focusHeat (0..3) visual ramp: narrows beam slightly and intensifies white-hot core.
 */
export function computeBeamFocusVisual(
  baseWidth: number,
  focusHeat: 0 | 1 | 2 | 3,
): BeamFocusVisual {
  const heat = Math.max(0, Math.min(3, Math.floor(focusHeat))) as 0 | 1 | 2 | 3;
  const widthMult = Number((1 - heat * 0.08).toFixed(4)); // 1.0 -> 0.92 -> 0.84 -> 0.76
  const coreRatio = Number((0.5 + heat * 0.14).toFixed(4)); // 0.50 -> 0.64 -> 0.78 -> 0.92
  const outerTint =
    heat === 3 ? 0xffffff : heat === 2 ? 0xfef08a : heat === 1 ? 0xf9a8d4 : 0xf472b6;
  const coreAlpha = Number(Math.min(1, 0.88 + heat * 0.04).toFixed(4));
  // Reference baseWidth cleanly so callers can pass it directly without unused warnings
  void baseWidth;
  return { widthMult, coreRatio, outerTint, coreAlpha };
}

/**
 * Velocity-driven lean tilt for roaming cyclones, hard-clamped to ±10°.
 */
export function computeCycloneLeanRad(vx: number | undefined, refSpeedPxS = 90): number {
  if (vx === undefined || !Number.isFinite(vx) || vx === 0) return 0;
  const norm = Math.max(-1, Math.min(1, vx / Math.max(1, refSpeedPxS)));
  return Number((norm * CYCLONE_MAX_LEAN_RAD).toFixed(4));
}

/**
 * Armored car plowing VFX intensity scaled by current pushedCount weight.
 */
export function computeCarPlowVfxParams(pushedCount: number): CarPlowVfxParams {
  const pushed = Number.isFinite(pushedCount) ? Math.max(0, pushedCount) : 0;
  if (pushed <= 0) {
    return { sparkCount: 0, dustScaleMult: 1, vibrationPx: 0.35 };
  }
  const sparkCount = Math.min(5, 1 + Math.floor(pushed * 0.6));
  const dustScaleMult = Number((1 + Math.min(0.85, pushed * 0.1)).toFixed(4));
  return {
    sparkCount,
    dustScaleMult,
    vibrationPx: CAR_PLOW_VIBRATION_PX,
  };
}

/**
 * Drone fuselage orientation aligned to movement tangent (vx, vy) with lateral banking feel.
 */
export function computeDroneOrientation(
  vx: number | undefined,
  vy: number | undefined,
  fallbackAngle: number | undefined,
): DroneOrientation {
  const hasVel =
    vx !== undefined &&
    vy !== undefined &&
    Number.isFinite(vx) &&
    Number.isFinite(vy) &&
    Math.hypot(vx, vy) > 4;
  const moveAngle = hasVel
    ? Math.atan2(vy!, vx!)
    : fallbackAngle !== undefined && Number.isFinite(fallbackAngle)
      ? fallbackAngle
      : -Math.PI / 2;
  const lateralNorm = hasVel ? Math.min(1, Math.abs(vx!) / 320) : 0;
  let rotation = moveAngle + Math.PI / 2;
  while (rotation > Math.PI) rotation -= Math.PI * 2;
  while (rotation <= -Math.PI) rotation += Math.PI * 2;
  return {
    rotation,
    bankScaleX: Number((1 - lateralNorm * 0.14).toFixed(4)),
  };
}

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

const CORE_ELEMENT_MAP: Readonly<Record<CoreId, ElementType>> = {
  core_thermo: 'fire',
  core_cryo: 'ice',
  core_emp: 'electric',
  core_bastion: 'ordnance',
};

function asBossId(kind: EnemyKindId): BossId | null {
  if (
    kind === 'boss_bulldozer' ||
    kind === 'boss_volt_queen' ||
    kind === 'boss_cryo_titan' ||
    kind === 'boss_meltdown'
  ) {
    return kind;
  }
  return null;
}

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
  bossRageGlow: Sprite;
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
  isLaser: boolean;
}

interface ActiveRing {
  ring: Sprite;
  flash: Sprite;
  lifeMs: number;
  maxLifeMs: number;
  startScale: number;
  endScale: number;
  flashBaseScale: number;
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
  groundSpot: Sprite;
  ringContainer: Container;
  groundRing: Sprite;
  lifeMs: number;
  maxLifeMs: number;
  targetX: number;
  targetY: number;
  ringTargetScale: number;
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

interface FrostBeaconVisual {
  crystal: Sprite;
  mist: Sprite;
  pulseRing: Sprite;
}

interface EmpTelegraphVisual {
  verticalArc: Sprite;
  glow: Sprite;
}

interface ElectricGridVisual {
  arcA: Sprite;
  arcB: Sprite;
  node1: Sprite;
  node2: Sprite;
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
  private readonly rangeGuideLayer = new Container();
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
  private readonly topFogLayer = new Container();
  private readonly damageTextLayer = new Container();
  private readonly overlayLayer = new Container();

  // v0.3.1 battlefield depth fog (10 batched pixel_white strips) & range guide sprites (<= 24 total incl. warning rings)
  private readonly topFogStrips: Sprite[] = [];
  private readonly gunGuideLeftShoulder: Sprite;
  private readonly gunGuideRightShoulder: Sprite;
  private readonly gunGuideDashes: Sprite[] = [];
  private readonly carLeftPostBg: Sprite;
  private readonly carLeftPostStripe: Sprite;
  private readonly carRightPostBg: Sprite;
  private readonly carRightPostStripe: Sprite;
  private readonly carSweepBand: Sprite;
  private readonly warningRingPool: Sprite[] = [];
  private warningRingUsed = 0;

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

  // Q-Chibi Vanguard Hero Skeletal Rig + Dynamic Gunfire Lights + Muzzle VFX
  private readonly heroFireDeckLight: Sprite;
  private readonly heroShadowSprite: Sprite;
  private readonly heroRig: HeroRig;
  private readonly heroShoulderLight: Sprite;
  private readonly muzzleGlowSprite: Sprite;
  private readonly muzzleFlashSprite: Sprite;

  // Core Companion Floating Pet Skeletal Rig + Ground Light + Skill Charge Halo
  private readonly coreShadowSprite: Sprite;
  private readonly coreGroundLightSprite: Sprite;
  private readonly coreAuraSprite: Sprite;
  private readonly corePetRig: CorePetRig;
  private readonly coreChargeRingSprite: Sprite;
  private readonly coreChargeFlareSprite: Sprite;

  // Boss Skeletal Motion Rig + Pooled Death Disintegration & Multi-Frame Flipbook FX + GLSL Shaders
  private readonly bossRig: BossRig;
  private readonly deathAnimPool: DeathAnimPool;
  private readonly normalFlipbookPool: VfxFlipbookPool;
  private readonly addFlipbookPool: VfxFlipbookPool;
  private readonly shaderSuite: BattleShaderSuite;
  private readonly shockwaveFilters: Filter[] | null;
  private readonly localScreenFilterArea = new Rectangle(
    0,
    0,
    LOGICAL_VIEWPORT.width,
    LOGICAL_VIEWPORT.height,
  );

  // Pre-cached flipbook & 6-frame tornado texture arrays (zero per-frame allocations)
  private readonly explosionTextures: readonly Texture[];
  private readonly empPillarTextures: readonly Texture[];
  private readonly iceBurstTextures: readonly Texture[];
  private readonly cycloneTextures: readonly Texture[];
  private readonly fireTornadoTextures: readonly Texture[];
  private readonly blizzardVortexTextures: readonly Texture[];

  // Reusable zero-GC scratch vector & bound death particle emitter
  private readonly tmpVec: MutableVec2 = { x: 0, y: 0 };
  private readonly boundDeathParticleEmit: DeathEmitParticleCallback;

  // Tactical & screen overlays
  private readonly focusReticleSprite: Sprite;
  private readonly pulseWaveSprite: Sprite;
  private readonly pulseWashSprite: Sprite;
  private readonly redVignetteSprite: Sprite;

  // Object pools
  private readonly activeEnemies = new Map<number, EnemyVisual>();
  private readonly freeEnemies: EnemyVisual[] = [];
  private readonly projectilePool: Sprite[] = [];
  private readonly projectileShadowPool: Sprite[] = [];
  private readonly groundHazardPool: Sprite[] = [];
  private readonly tornadoPool: TornadoVisual[] = [];
  private readonly frostBeaconPool: FrostBeaconVisual[] = [];
  private readonly empTelegraphPool: EmpTelegraphVisual[] = [];
  private readonly electricGridPool: ElectricGridVisual[] = [];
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
  private isBossActive = false;
  private currentChapterId: 1 | 2 | 3 | 4;
  private currentGunSkin: GunSkinId = 'standard_rifle';
  private currentCoreId: CoreId | null = null;
  private activeBossId: number | null = null;
  private activeBossKind: BossId | null = null;
  private lastBossX = LOGICAL_VIEWPORT.width * 0.5;
  private lastBossY = 180;
  private lastBossShieldHp = 0;
  private lastBossHitRigMs = -1000;
  private displayedGunTriggerY = 260;
  private lastGunTriggerTargetY = 260;
  private gunGuidePulseMs = 0;
  private gunRangeEnemyFlashMs = 0;
  private hadEnemyInGunRange = false;
  private carSweepMs = 0;
  private hasActiveEmpTelegraph = false;
  private readonly prevDryIcePositions = new Map<number, { x: number; y: number }>();
  private readonly seenDryIceIds = new Set<number>();
  private readonly prevEmpTelegraphs = new Map<number, { x: number; y: number }>();
  private readonly seenEmpTelegraphIds = new Set<number>();
  private readonly beamEndBurstTriggered = new Set<number>();
  private readonly seenBeamIds = new Set<number>();
  private readonly vehiclePhaseMap = new Map<number, VehiclePhase>();
  private readonly vehicleRetreatStartSecMap = new Map<number, number>();
  private readonly seenVehicleIds = new Set<number>();
  private heroFireLightMs = 0;
  private muzzleFlashMs = 0;
  private muzzleFrame = 0;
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

    // Pre-cache multi-frame flipbook & 6-frame tornado texture arrays once (zero per-frame GC)
    this.explosionTextures = EXPLOSION_FLIPBOOK_FRAMES.map((name) => this.tex(name));
    this.empPillarTextures = EMP_PILLAR_FRAMES.map((name) => this.tex(name));
    this.iceBurstTextures = ICE_BURST_FRAMES.map((name) => this.tex(name));
    this.cycloneTextures = CYCLONE_FRAMES.map((name) => this.tex(name));
    this.fireTornadoTextures = FIRE_TORNADO_FRAMES.map((name) => this.tex(name));
    this.blizzardVortexTextures = BLIZZARD_VORTEX_FRAMES.map((name) => this.tex(name));

    // Initialize skeletal rigs, pooled elemental death & flipbook FX, and WebGL2 GLSL shader suite
    this.bossRig = new BossRig({ textures: this.sheet.textures });
    this.deathAnimPool = new DeathAnimPool(32);
    this.normalFlipbookPool = new VfxFlipbookPool(48);
    this.addFlipbookPool = new VfxFlipbookPool(48);
    this.boundDeathParticleEmit = (kind, x, y, tint) =>
      this.emitDeathPoolParticle(kind, x, y, tint);

    this.shaderSuite = createBattleShaderSuite({
      renderer: this.app.renderer,
      aspect: LOGICAL_VIEWPORT.width / LOGICAL_VIEWPORT.height,
      bloomOptions: {
        threshold: 0.48,
        intensity: 0.54,
        spread: 2.2,
      },
    });
    this.shockwaveFilters = this.shaderSuite.shockwave
      ? [this.shaderSuite.shockwave.filter]
      : null;

    // Mount selective HDR bloom strictly on additiveFxLayer (entities & damage text stay razor-sharp)
    if (this.shaderSuite.bloom) {
      this.additiveFxLayer.filters = [this.shaderSuite.bloom];
    }
    // Mount real-time heat-haze/airflow shader on tornadoLayer (disabled when 0 tornadoes active -> 0 GPU cost)
    if (this.shaderSuite.energyFlow) {
      this.shaderSuite.energyFlow.enabled = false;
      this.tornadoLayer.filters = [this.shaderSuite.energyFlow];
    }

    // Assemble full-bleed Cover backdrop + logical 540×960 battlefield hierarchy
    this.entityLayer.sortableChildren = true;
    this.tornadoLayer.sortableChildren = true;
    this.groundFxLayer.addChild(
      this.decalLayer,
      this.groundHazardLayer,
      this.groundLightLayer,
    );
    this.additiveFxLayer.addChild(this.addFlipbookPool.container);
    this.worldContainer.addChild(
      this.rangeGuideLayer,
      this.groundFxLayer,
      this.shadowLayer,
      this.entityLayer,
      this.deathAnimPool.container,
      this.tornadoLayer,
      this.airLayer,
      this.wallAndTurretLayer,
      this.projectileLayer,
      this.normalFlipbookPool.container,
      this.additiveFxLayer,
      this.topFogLayer,
      this.damageTextLayer,
      this.overlayLayer,
    );
    this.app.stage.addChild(this.backdropLayer, this.worldContainer);

    // 0. Top Fog Fade Mask (10 horizontal 540x11 pixel_white strips, quadratic ease-out 0.65 -> 0.03, 1 DrawCall)
    const whiteTex = this.tex('pixel_white');
    const fogAlphas = computeTopFogStripAlphas();
    for (let i = 0; i < TOP_FOG_STRIP_COUNT; i++) {
      const strip = new Sprite(whiteTex);
      strip.position.set(0, i * TOP_FOG_STRIP_HEIGHT);
      strip.width = LOGICAL_VIEWPORT.width;
      strip.height = TOP_FOG_STRIP_HEIGHT;
      strip.tint = 0x0b0f19;
      strip.alpha = fogAlphas[i] ?? TOP_FOG_ALPHA_END;
      this.topFogLayer.addChild(strip);
      this.topFogStrips.push(strip);
    }

    // 0b. Range Guide Layer (6 gun guide sprites + 5 armored car sprites + 12 warning ring pool = 23 <= 24)
    this.gunGuideLeftShoulder = new Sprite(whiteTex);
    this.gunGuideLeftShoulder.anchor.set(0, 0.5);
    this.gunGuideLeftShoulder.position.set(16, this.displayedGunTriggerY);
    this.gunGuideLeftShoulder.width = 36;
    this.gunGuideLeftShoulder.height = 3;
    this.gunGuideLeftShoulder.tint = 0xf59e0b;
    this.gunGuideLeftShoulder.alpha = 0.18;

    this.gunGuideRightShoulder = new Sprite(whiteTex);
    this.gunGuideRightShoulder.anchor.set(1, 0.5);
    this.gunGuideRightShoulder.position.set(LOGICAL_VIEWPORT.width - 16, this.displayedGunTriggerY);
    this.gunGuideRightShoulder.width = 36;
    this.gunGuideRightShoulder.height = 3;
    this.gunGuideRightShoulder.tint = 0xf59e0b;
    this.gunGuideRightShoulder.alpha = 0.18;

    this.rangeGuideLayer.addChild(this.gunGuideLeftShoulder, this.gunGuideRightShoulder);

    const dashCount = GUN_GUIDE_SPRITE_COUNT - 2; // 4 center dashes
    const dashSpanStart = 96;
    const dashSpanEnd = LOGICAL_VIEWPORT.width - 96;
    const dashStep = (dashSpanEnd - dashSpanStart) / dashCount;
    for (let i = 0; i < dashCount; i++) {
      const dash = new Sprite(whiteTex);
      dash.anchor.set(0.5);
      dash.position.set(dashSpanStart + dashStep * (i + 0.5), this.displayedGunTriggerY);
      dash.width = 38;
      dash.height = 2;
      dash.tint = 0xf59e0b;
      dash.alpha = 0.14;
      this.rangeGuideLayer.addChild(dash);
      this.gunGuideDashes.push(dash);
    }

    // Armored car yellow-black shoulder warning posts + 0.35s rollout sweep band (5 sprites)
    this.carLeftPostBg = new Sprite(whiteTex);
    this.carLeftPostBg.anchor.set(0.5);
    this.carLeftPostBg.position.set(22, 460);
    this.carLeftPostBg.width = 10;
    this.carLeftPostBg.height = 24;
    this.carLeftPostBg.tint = 0x111827;
    this.carLeftPostBg.alpha = 0.28;
    this.carLeftPostBg.visible = false;

    this.carLeftPostStripe = new Sprite(whiteTex);
    this.carLeftPostStripe.anchor.set(0.5);
    this.carLeftPostStripe.position.set(22, 460);
    this.carLeftPostStripe.width = 10;
    this.carLeftPostStripe.height = 10;
    this.carLeftPostStripe.rotation = -0.35;
    this.carLeftPostStripe.tint = 0xfacc15;
    this.carLeftPostStripe.alpha = 0.22;
    this.carLeftPostStripe.visible = false;

    this.carRightPostBg = new Sprite(whiteTex);
    this.carRightPostBg.anchor.set(0.5);
    this.carRightPostBg.position.set(LOGICAL_VIEWPORT.width - 22, 460);
    this.carRightPostBg.width = 10;
    this.carRightPostBg.height = 24;
    this.carRightPostBg.tint = 0x111827;
    this.carRightPostBg.alpha = 0.28;
    this.carRightPostBg.visible = false;

    this.carRightPostStripe = new Sprite(whiteTex);
    this.carRightPostStripe.anchor.set(0.5);
    this.carRightPostStripe.position.set(LOGICAL_VIEWPORT.width - 22, 460);
    this.carRightPostStripe.width = 10;
    this.carRightPostStripe.height = 10;
    this.carRightPostStripe.rotation = 0.35;
    this.carRightPostStripe.tint = 0xfacc15;
    this.carRightPostStripe.alpha = 0.22;
    this.carRightPostStripe.visible = false;

    this.carSweepBand = new Sprite(whiteTex);
    this.carSweepBand.anchor.set(0.5);
    this.carSweepBand.position.set(LOGICAL_VIEWPORT.width * 0.5, 460);
    this.carSweepBand.width = LOGICAL_VIEWPORT.width;
    this.carSweepBand.height = 14;
    this.carSweepBand.blendMode = 'add';
    this.carSweepBand.tint = 0xfbbf24;
    this.carSweepBand.alpha = 0;
    this.carSweepBand.visible = false;

    this.rangeGuideLayer.addChild(
      this.carLeftPostBg,
      this.carLeftPostStripe,
      this.carRightPostBg,
      this.carRightPostStripe,
      this.carSweepBand,
    );

    // Pre-allocated ground warning ring pool (hard cap = WARNING_RING_POOL_SIZE = 12)
    const warnRingTex = this.tex('fx_ring_shockwave');
    for (let i = 0; i < WARNING_RING_POOL_SIZE; i++) {
      const wr = new Sprite(warnRingTex);
      wr.anchor.set(0.5);
      wr.blendMode = 'add';
      wr.visible = false;
      this.rangeGuideLayer.addChild(wr);
      this.warningRingPool.push(wr);
    }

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

    this.corePetRig = new CorePetRig({
      textures: this.sheet.textures,
      coreId: this.currentCoreId,
      x: CORE_PET_X,
      y: CORE_PET_Y,
      scale: CORE_PET_BASE_SCALE,
    });

    this.coreChargeRingSprite = new Sprite(this.tex('fx_ring_shockwave'));
    this.coreChargeRingSprite.anchor.set(0.5);
    this.coreChargeRingSprite.blendMode = 'add';
    this.coreChargeRingSprite.visible = false;

    this.coreChargeFlareSprite = new Sprite(this.tex('fx_glow_soft'));
    this.coreChargeFlareSprite.anchor.set(0.5);
    this.coreChargeFlareSprite.blendMode = 'add';
    this.coreChargeFlareSprite.visible = false;

    // Q-Chibi Vanguard Hero multi-part skeletal rig standing firmly on bastion platform center (270, 810)
    this.heroShadowSprite = new Sprite(this.tex('shadow_ellipse'));
    this.heroShadowSprite.anchor.set(0.5);
    this.heroShadowSprite.position.set(HERO_X, HERO_Y + 42);
    this.heroShadowSprite.width = 76;
    this.heroShadowSprite.height = 30;
    this.heroShadowSprite.alpha = 0.72;

    this.heroRig = new HeroRig({
      textures: this.sheet.textures,
      skinId: this.currentGunSkin,
      x: HERO_X,
      y: HERO_Y,
      scale: HERO_BASE_SCALE,
    });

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
      this.corePetRig.root,
      this.coreChargeRingSprite,
      this.coreChargeFlareSprite,
      this.heroShadowSprite,
      this.heroRig.root,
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

    // PixiJS v8 applies container.worldTransform to filterArea; map full viewport into worldContainer local space
    this.localScreenFilterArea.x = -this.worldOffsetX / this.worldScale;
    this.localScreenFilterArea.y = -this.worldOffsetY / this.worldScale;
    this.localScreenFilterArea.width = cw / this.worldScale;
    this.localScreenFilterArea.height = ch / this.worldScale;
    this.worldContainer.filterArea = this.localScreenFilterArea;
    if (this.shaderSuite.bloom) {
      this.additiveFxLayer.filterArea = this.localScreenFilterArea;
    }
  }

  render(snapshot: BattleSnapshot, events: readonly BattleEvent[], frameDtMs: number): void {
    if (this.destroyed) return;
    const dtMs = Math.max(0, Math.min(frameDtMs, 100));
    const dtSec = dtMs / 1000;
    this.clockMs += dtMs;
    this.renderSeq += 1;
    this.isBossActive = snapshot.bossActive !== null;
    this.warningRingUsed = 0;

    // 1. Sync range guides, wall, Vanguard hero rig, core companion pet rig, entities, projectiles, hazards
    this.syncRangeGuides(snapshot, dtMs);
    this.syncWall(snapshot, dtMs);
    this.syncHeroAndCorePet(snapshot, dtMs);
    this.syncEnemies(snapshot.enemies, dtMs);
    this.syncProjectiles(snapshot.projectiles, dtMs);
    this.syncHazards(snapshot.hazards, dtMs, dtSec, snapshot.elapsedSec);
    this.hideUnusedWarningRings();
    this.syncFocusReticle(snapshot, dtSec);

    // 2. Consume frame-batched BattleEvents BEFORE recycling dead EnemyVisuals (pixel-accurate death handoff)
    this.consumeEvents(events);
    this.recycleUnseenEnemies(this.renderSeq);

    // 3. Flush matured 150ms DoT damage windows
    const duePopups = this.aggregator.flushDue(this.clockMs);
    for (let i = 0; i < duePopups.length; i++) {
      this.spawnDamageText(duePopups[i]!);
    }

    // 4. Advance transient VFX, skeletal death pool, flipbooks, shaders & physics pools (zero GC)
    this.deathAnimPool.update(dtMs, this.boundDeathParticleEmit);
    this.normalFlipbookPool.update(dtMs);
    this.addFlipbookPool.update(dtMs);
    this.updateDecals(dtMs);
    this.updateGroundLights(dtMs);
    this.updateShellCasings(dtMs, dtSec);
    this.updateEmpPillars(dtMs);
    this.updateArcs(dtMs);
    this.updateRings(dtMs);
    this.updateImpactGlows(dtMs);
    this.updateParticles(dtMs, dtSec);
    this.updateAmbientParticles(dtSec);
    this.updateDamageTexts(dtMs);
    this.updateOverlaysAndShake(dtMs);
    this.updateShaders(dtMs);

    // Explicitly render frame (caller drives RAF loop)
    this.app.render();
  }

  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    this.aggregator.clear();
    this.prevDryIcePositions.clear();
    this.seenDryIceIds.clear();
    this.prevEmpTelegraphs.clear();
    this.seenEmpTelegraphIds.clear();
    this.beamEndBurstTriggered.clear();
    this.seenBeamIds.clear();
    this.vehiclePhaseMap.clear();
    this.vehicleRetreatStartSecMap.clear();
    this.seenVehicleIds.clear();
    getAudioManager().updateBeamFocusHeat(0);
    this.app.canvas.removeEventListener('pointerdown', this.boundPointerDown);
    window.removeEventListener('resize', this.boundResize);
    this.resizeObserver?.disconnect();
    this.resizeObserver = null;

    // Detach GPU filters before destroying shader suite & scene hierarchy
    this.worldContainer.filters = null;
    this.additiveFxLayer.filters = null;
    this.tornadoLayer.filters = null;

    this.heroRig.destroy();
    this.corePetRig.destroy();
    this.bossRig.destroy();
    this.deathAnimPool.destroy();
    this.normalFlipbookPool.destroy();
    this.addFlipbookPool.destroy();
    this.shaderSuite.destroy();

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
        isLaser: false,
      });
    }

    // Pre-allocate shockwave rings & white-hot core flash (8-frame clouds & 4-frame ice bursts run in VfxFlipbookPool)
    const ringTex = this.tex('fx_ring_shockwave');
    const softGlowTex = this.tex('fx_glow_soft');
    for (let i = 0; i < RING_POOL_SIZE; i++) {
      const ring = new Sprite(ringTex);
      ring.anchor.set(0.5);
      ring.blendMode = 'add';
      ring.visible = false;

      const flash = new Sprite(softGlowTex);
      flash.anchor.set(0.5);
      flash.blendMode = 'add';
      flash.tint = 0xffffff;
      flash.visible = false;

      this.additiveFxLayer.addChild(ring, flash);
      this.ringPool.push({
        ring,
        flash,
        lifeMs: 0,
        maxLifeMs: 360,
        startScale: 0.25,
        endScale: 1.15,
        flashBaseScale: 1.0,
      });
    }

    // Pre-allocate EMP ground ionization spots & perspective ground shock rings (4-frame sky bolt runs in addFlipbookPool)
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

      this.empPillarPool.push({
        groundSpot,
        ringContainer,
        groundRing,
        lifeMs: 0,
        maxLifeMs: 260,
        targetX: 0,
        targetY: 0,
        ringTargetScale: 1,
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

    const bossRageGlow = new Sprite(this.tex('fx_glow_soft'));
    bossRageGlow.anchor.set(0.5, 0.65);
    bossRageGlow.blendMode = 'add';
    bossRageGlow.tint = 0xff3b30;
    bossRageGlow.alpha = 0;
    bossRageGlow.visible = false;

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
      bossRageGlow,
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
      bossRageGlow,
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

  // ==========================================================================
  // v0.3.1 Battlefield Range Guides & Capped Ground Warning Ring Pool (<= 24)
  // ==========================================================================

  private allocateWarningRing(
    x: number,
    y: number,
    scale: number,
    tint: number,
    alpha: number,
  ): void {
    if (this.warningRingUsed >= WARNING_RING_POOL_SIZE) return;
    const sp = this.warningRingPool[this.warningRingUsed++]!;
    sp.visible = true;
    sp.position.set(x, y);
    sp.tint = tint;
    sp.scale.set(scale, scale * 0.62); // Subtle road perspective ellipse
    sp.alpha = alpha;
  }

  private hideUnusedWarningRings(): void {
    for (let i = this.warningRingUsed; i < this.warningRingPool.length; i++) {
      this.warningRingPool[i]!.visible = false;
    }
  }

  private syncRangeGuides(snapshot: BattleSnapshot, dtMs: number): void {
    // 1. Main weapon firing threshold line (smoothly tracks effectiveGunTriggerY)
    const targetGunY = snapshot.effectiveGunTriggerY;
    if (this.renderSeq === 1) {
      this.displayedGunTriggerY = targetGunY;
      this.lastGunTriggerTargetY = targetGunY;
    } else if (Math.abs(targetGunY - this.lastGunTriggerTargetY) > 0.5) {
      this.lastGunTriggerTargetY = targetGunY;
      this.gunGuidePulseMs = 1200;
    }
    const lerpAlpha = dtMs > 0 ? Math.min(1, dtMs / 180) : 1;
    this.displayedGunTriggerY += (targetGunY - this.displayedGunTriggerY) * lerpAlpha;

    // Detect first enemy crossing effectiveGunTriggerY for subtle flash feedback
    let anyInGunRange = false;
    for (let i = 0; i < snapshot.enemies.length; i++) {
      if (snapshot.enemies[i]!.y >= targetGunY) {
        anyInGunRange = true;
        break;
      }
    }
    if (anyInGunRange && !this.hadEnemyInGunRange) {
      this.gunRangeEnemyFlashMs = 350;
    }
    this.hadEnemyInGunRange = anyInGunRange;

    if (this.gunGuidePulseMs > 0) {
      this.gunGuidePulseMs = Math.max(0, this.gunGuidePulseMs - dtMs);
    }
    if (this.gunRangeEnemyFlashMs > 0) {
      this.gunRangeEnemyFlashMs = Math.max(0, this.gunRangeEnemyFlashMs - dtMs);
    }

    let shoulderAlpha = 0.18;
    let dashAlpha = 0.14;
    if (this.gunGuidePulseMs > 0) {
      const p = this.gunGuidePulseMs / 1200;
      const pulse = 0.5 + 0.5 * Math.sin(p * Math.PI * 3);
      shoulderAlpha = 0.18 + 0.3 * p * (0.65 + 0.35 * pulse); // up to 0.48
      dashAlpha = 0.14 + 0.24 * p * (0.65 + 0.35 * pulse);
    } else if (this.gunRangeEnemyFlashMs > 0) {
      const f = this.gunRangeEnemyFlashMs / 350;
      shoulderAlpha = 0.18 + 0.14 * f; // up to 0.32
      dashAlpha = 0.14 + 0.12 * f;
    }

    const gy = this.displayedGunTriggerY;
    this.gunGuideLeftShoulder.y = gy;
    this.gunGuideLeftShoulder.alpha = shoulderAlpha;
    this.gunGuideRightShoulder.y = gy;
    this.gunGuideRightShoulder.alpha = shoulderAlpha;
    for (let i = 0; i < this.gunGuideDashes.length; i++) {
      const dash = this.gunGuideDashes[i]!;
      dash.y = gy;
      dash.alpha = dashAlpha;
    }

    // 2. Armored Car shoulder warning posts + 0.35s light sweep band
    const carY = snapshot.effectiveCarTriggerY;
    const showCarGuide = carY !== null;
    this.carLeftPostBg.visible = showCarGuide;
    this.carLeftPostStripe.visible = showCarGuide;
    this.carRightPostBg.visible = showCarGuide;
    this.carRightPostStripe.visible = showCarGuide;

    if (showCarGuide) {
      this.carLeftPostBg.y = carY;
      this.carLeftPostStripe.y = carY;
      this.carRightPostBg.y = carY;
      this.carRightPostStripe.y = carY;
    }

    if (this.carSweepMs > 0) {
      this.carSweepMs = Math.max(0, this.carSweepMs - dtMs);
      const active = showCarGuide && this.carSweepMs > 0;
      this.carSweepBand.visible = active;
      if (active && carY !== null) {
        const p = 1 - this.carSweepMs / 350; // 0 -> 1 over 0.35s
        const env = Math.sin(p * Math.PI);
        this.carSweepBand.position.set(LOGICAL_VIEWPORT.width * 0.5, carY);
        this.carSweepBand.width = LOGICAL_VIEWPORT.width * (0.25 + 0.75 * Math.min(1, p * 1.4));
        this.carSweepBand.height = 10 + 8 * env;
        this.carSweepBand.alpha = 0.45 * env;
      }
    } else {
      this.carSweepBand.visible = false;
    }
  }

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

  private syncMuzzleAndFireLights(): void {
    const weaponAim = this.heroRig.getWeaponAimRad();
    const muzzleVisible = this.muzzleFlashMs > 0;
    this.muzzleFlashSprite.visible = muzzleVisible;
    this.muzzleGlowSprite.visible = muzzleVisible;
    if (muzzleVisible) {
      const muzzle = this.heroRig.getMuzzleLogicalPos(this.tmpVec);
      const t = this.muzzleFlashMs / 60;
      this.muzzleFlashSprite.position.set(muzzle.x, muzzle.y);
      this.muzzleFlashSprite.rotation = weaponAim;
      this.muzzleFlashSprite.scale.set(0.58 + t * 0.34);
      this.muzzleFlashSprite.alpha = Math.min(1, t * 1.45);

      this.muzzleGlowSprite.position.set(muzzle.x, muzzle.y);
      this.muzzleGlowSprite.scale.set(0.45 + t * 0.42);
      this.muzzleGlowSprite.alpha = Math.min(0.85, t * 0.95);
    }

    const lt = this.heroFireLightMs / HERO_FIRE_LIGHT_MS;
    const lit = lt > 0;
    this.heroFireDeckLight.visible = lit;
    this.heroShoulderLight.visible = lit;
    if (lit) {
      const curve = lt * lt * 0.35 + lt * 0.65;
      this.heroFireDeckLight.position.set(
        HERO_X + Math.sin(weaponAim) * 14,
        HERO_Y + 24,
      );
      this.heroFireDeckLight.width = 180 + curve * 40;
      this.heroFireDeckLight.height = 80 + curve * 18;
      this.heroFireDeckLight.alpha = curve * 0.48;

      const pivotPos = this.heroRig.getBoneLogicalPos('weapon_pivot', this.tmpVec);
      if (pivotPos) {
        this.heroShoulderLight.position.set(pivotPos.x, pivotPos.y);
      } else {
        this.heroShoulderLight.position.set(HERO_X + 12, HERO_Y - 12);
      }
      this.heroShoulderLight.scale.set(0.54 + curve * 0.24);
      this.heroShoulderLight.alpha = curve * 0.42;
    }
  }

  private syncHeroAndCorePet(snapshot: BattleSnapshot, dtMs: number): void {
    // 1. Q-Chibi Vanguard Hero 3-bone skeletal rig sync (legs locked 0°, torso ±18°, weapon ±38° + -10px axial recoil)
    if (snapshot.turretSkinId !== this.currentGunSkin) {
      this.currentGunSkin = snapshot.turretSkinId;
      this.heroRig.setWeaponSkin(snapshot.turretSkinId);
    }
    this.heroRig.setAimAngle(snapshot.turretAngle);
    this.heroRig.update(dtMs);

    const gunBone = this.heroRig.getBone('gun');
    const recoilT = gunBone ? Math.max(0, Math.min(1, gunBone.currentPose.y / 10)) : 0;
    this.heroShadowSprite.position.set(HERO_X, HERO_Y + 42);
    this.heroShadowSprite.scale.set(1 + recoilT * 0.04, 1);

    // Advance gun barrel muzzle flash & dynamic gunfire lights synced to exact HeroRig muzzle bone
    if (this.muzzleFlashMs > 0) {
      this.muzzleFlashMs = Math.max(0, this.muzzleFlashMs - dtMs);
    }
    if (this.heroFireLightMs > 0) {
      this.heroFireLightMs = Math.max(0, this.heroFireLightMs - dtMs);
    }
    this.syncMuzzleAndFireLights();

    // 2. Floating Core Companion Pet skeletal rig sync (figure-8 float + spinning rings/bucklers + surge lunge)
    const coreId = snapshot.equippedCoreId;
    if (coreId !== this.currentCoreId) {
      this.currentCoreId = coreId;
      this.corePetRig.setCore(coreId);
      if (coreId) {
        const tint = CORE_PET_AURA_TINT[coreId];
        this.coreAuraSprite.tint = tint;
        this.coreGroundLightSprite.tint = tint;
        this.coreChargeRingSprite.tint = tint;
        this.coreChargeFlareSprite.tint = tint;
      }
    }

    const hasCore = coreId !== null;
    this.coreAuraSprite.visible = hasCore;
    this.coreShadowSprite.visible = hasCore;
    this.coreGroundLightSprite.visible = hasCore;
    if (!hasCore) {
      this.coreChargeRingSprite.visible = false;
      this.coreChargeFlareSprite.visible = false;
      return;
    }

    this.corePetRig.update(dtMs);
    const petPos = this.corePetRig.getLogicalPos(this.tmpVec);
    const petX = petPos.x;
    const petY = petPos.y;
    const surge = this.corePetRig.surgeFactor;
    const liftNorm = Math.max(-1, Math.min(1, (CORE_PET_Y - petY) / 14));
    const hoverPulse = Math.sin(this.clockMs * 0.0046);

    const auraScale = 0.68 + 0.08 * Math.sin(this.clockMs * 0.006) + surge * 0.65;
    this.coreAuraSprite.position.set(petX, petY + 2);
    this.coreAuraSprite.scale.set(auraScale);
    this.coreAuraSprite.alpha = Math.min(0.95, 0.36 + 0.12 * hoverPulse + surge * 0.56);

    // Shadow contracts subtly as pet rises/surges; persistent elemental ground light glows warmly on the deck
    const shadowScale = Math.max(0.74, 1 - liftNorm * 0.12 - surge * 0.08);
    this.coreShadowSprite.position.set(petX, CORE_PET_Y + 38);
    this.coreShadowSprite.scale.set(shadowScale);
    this.coreShadowSprite.alpha = Math.max(0.24, 0.48 - liftNorm * 0.08);

    this.coreGroundLightSprite.position.set(petX, CORE_PET_Y + 36);
    this.coreGroundLightSprite.width = (88 + surge * 44) * (1 - liftNorm * 0.05);
    this.coreGroundLightSprite.height = (36 + surge * 20) * (1 - liftNorm * 0.05);
    this.coreGroundLightSprite.alpha = Math.min(
      0.84,
      0.34 - liftNorm * 0.05 + surge * 0.42,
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

  private triggerCorePulse(
    strength: number,
    spawnSparkles: boolean,
    targetX?: number,
    targetY?: number,
  ): void {
    if (!this.currentCoreId) return;
    this.corePetRig.triggerSkillSurge(strength);
    const petPos = this.corePetRig.getLogicalPos(this.tmpVec);
    const petX = petPos.x;
    const petY = petPos.y;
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
    let bossFoundThisFrame = false;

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

      // Base tint modulation for freeze/slow
      if (e.freezeRemaining > 0) {
        vis.body.tint = 0xbae6fd;
      } else if (e.slowRemaining > 0) {
        vis.body.tint = 0xc7e2f5;
      } else {
        vis.body.tint = 0xffffff;
      }

      // Overlay BossRig stomp/hover/enrage crimson tremor/slam onto active Boss visual
      const bossKind = e.isBoss ? asBossId(e.kind) : null;
      if (bossKind) {
        bossFoundThisFrame = true;
        if (this.activeBossId !== e.id) {
          this.activeBossId = e.id;
          this.activeBossKind = bossKind;
          this.lastBossShieldHp = e.shieldHp;
          this.bossRig.reset(bossKind);
        } else {
          if (this.activeBossKind !== bossKind) {
            this.activeBossKind = bossKind;
            this.bossRig.setBoss(bossKind);
          }
          if (e.shieldHp > 0 && this.lastBossShieldHp <= 0) {
            this.bossRig.triggerSlam();
          }
          this.lastBossShieldHp = e.shieldHp;
        }
        this.lastBossX = e.x;
        this.lastBossY = e.y;
        this.bossRig.setHpRatio(e.hp / Math.max(1, e.maxHp));
        this.bossRig.update(dtMs);

        vis.bossRageGlow.position.set(0, -targetDiameter * 0.14);
        vis.bossRageGlow.scale.set((targetDiameter * 1.48) / 128);
        this.bossRig.applyToVisual(vis.body, sx, sy, 0, 0, vis.bossRageGlow);
        if (e.freezeRemaining > 0) {
          vis.body.tint = 0xbae6fd;
        }
      } else {
        vis.body.position.set(0, 0);
        vis.body.rotation = 0;
        vis.body.scale.set(sx, sy);
        vis.bossRageGlow.visible = false;
      }

      // 60ms Additive Hit Flash (zero filter / zero draw-call break; mirrors BossRig transform)
      if (vis.hitFlashMs > 0) {
        vis.hitFlashMs = Math.max(0, vis.hitFlashMs - dtMs);
        vis.hitFlash.visible = vis.hitFlashMs > 0;
        vis.hitFlash.texture = frameTex;
        vis.hitFlash.position.set(vis.body.x, vis.body.y);
        vis.hitFlash.rotation = vis.body.rotation;
        vis.hitFlash.scale.set(vis.body.scale.x, vis.body.scale.y);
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

    if (!bossFoundThisFrame && this.activeBossId !== null) {
      this.activeBossId = null;
      this.activeBossKind = null;
      this.lastBossShieldHp = 0;
    }
  }

  private recycleUnseenEnemies(seq: number): void {
    // Recycle enemies no longer present in snapshot (invoked right after consumeEvents so enemy_killed captures live visuals)
    for (const [id, vis] of this.activeEnemies) {
      if (vis.seenTick !== seq) {
        vis.container.visible = false;
        vis.shadow.visible = false;
        vis.bossRageGlow.visible = false;
        vis.body.position.set(0, 0);
        vis.body.rotation = 0;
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
    let projShadowIdx = 0;
    this.seenDryIceIds.clear();

    for (let i = 0; i < count; i++) {
      const p = projectiles[i]!;
      const sp = this.projectilePool[i]!;
      const tex = this.resolveProjectileTexture(p);
      sp.texture = tex;
      sp.visible = true;
      sp.tint = 0xffffff;

      const angle = Number.isFinite(p.angle) ? p.angle : Math.atan2(p.vy, p.vx);
      const hasParabolicArc = p.arcHeight !== undefined && p.arcHeight > 0;
      const parabolic = hasParabolicArc
        ? computeParabolicShellVisual(p.arcHeight ?? 0, p.flightProgress ?? 0)
        : null;
      const visualY = p.y + (parabolic ? parabolic.yOffset : 0);

      sp.position.set(p.x, visualY);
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
        sp.tint = 0xa7f3d0;
      } else if (p.kind === 'thermobaric') {
        const baseScale = p.radius <= 7 ? 0.68 : 0.84;
        const scaleMult = parabolic ? parabolic.scaleMult : 0.95;
        sp.scale.set(baseScale * scaleMult);
      } else if (p.kind === 'dry_ice') {
        this.seenDryIceIds.add(p.id);
        const existing = this.prevDryIcePositions.get(p.id);
        if (existing) {
          existing.x = p.x;
          existing.y = p.y;
        } else {
          this.prevDryIcePositions.set(p.id, { x: p.x, y: p.y });
        }
        if (p.boomerangHover) {
          // 0.12s apex hover: rapid spin + bright white flash before reversing!
          sp.rotation = this.clockMs * 0.036 + p.id;
          sp.blendMode = 'add';
          sp.tint = 0xffffff;
          const hoverPulse = 1.12 + 0.14 * Math.sin(this.clockMs * 0.05);
          sp.scale.set(0.84 * hoverPulse);
          if (emitTrails) {
            this.spawnHitSparks(p.x, p.y, 'ice', 2);
          }
        } else {
          sp.scale.set(0.84);
        }
      } else if (p.kind === 'enemy_volt') {
        const s = Math.max(0.56, (p.radius * 2.4) / 56);
        sp.scale.set(s);
      } else if (p.kind === 'enemy_spit') {
        const s = Math.max(0.56, (p.radius * 2.3) / 48);
        sp.scale.set(s);
      } else {
        // Drone / napalm / cryo bombs (apply parabolic scale when bomber lobs)
        const baseScale = 0.68;
        const scaleMult = parabolic ? parabolic.scaleMult : 1;
        sp.scale.set(baseScale * scaleMult);
      }

      // Ground separated shadow for parabolic airborne shells (thermobaric & heavy bomber bombs)
      if (parabolic) {
        if (projShadowIdx >= this.projectileShadowPool.length) {
          const sh = new Sprite(this.tex('shadow_ellipse'));
          sh.anchor.set(0.5);
          this.shadowLayer.addChild(sh);
          this.projectileShadowPool.push(sh);
        }
        const sh = this.projectileShadowPool[projShadowIdx++]!;
        sh.visible = true;
        sh.position.set(p.x, p.y + 4);
        const baseW = p.kind === 'thermobaric' ? 38 : 28;
        sh.width = baseW * parabolic.shadowScale;
        sh.height = baseW * 0.48 * parabolic.shadowScale;
        sh.alpha = parabolic.shadowAlpha;
      }

      // Contracting ground telegraph ring at (targetX, targetY) for thermobaric & drone bombs
      if (
        p.targetX !== undefined &&
        p.targetY !== undefined &&
        (p.kind === 'thermobaric' ||
          p.kind === 'drone_bomb' ||
          p.kind === 'napalm_bomb' ||
          p.kind === 'cryo_bomb')
      ) {
        const targetR = p.kind === 'thermobaric' ? (p.radius <= 7 ? 52 : 76) : p.radius >= 9 ? 78 : 48;
        const ringVis = computeWarningRingVisual(p.flightProgress ?? 0, targetR);
        const ringTint =
          p.kind === 'thermobaric'
            ? 0xef4444
            : p.kind === 'napalm_bomb'
              ? 0xf97316
              : p.kind === 'cryo_bomb'
                ? 0x38bdf8
                : 0xfbbf24;
        this.allocateWarningRing(p.targetX, p.targetY, ringVis.scale, ringTint, ringVis.alpha);
      }

      if (emitTrails) {
        this.emitProjectileTrail(p, angle, visualY);
      }
    }

    // Dry-ice endpoint vaporization mist ring when a tracked dry_ice projectile finishes flight
    for (const [id, pos] of this.prevDryIcePositions) {
      if (!this.seenDryIceIds.has(id)) {
        this.prevDryIcePositions.delete(id);
        if (emitTrails && pos.y >= 100 && pos.y <= 740) {
          this.spawnExplosionRing(pos.x, pos.y, 44, 'ice');
          this.spawnBurstParticles(pos.x, pos.y, 'ice', 6);
        }
      }
    }

    for (let i = count; i < this.projectilePool.length; i++) {
      this.projectilePool[i]!.visible = false;
    }
    for (let i = projShadowIdx; i < this.projectileShadowPool.length; i++) {
      this.projectileShadowPool[i]!.visible = false;
    }
  }

  private emitProjectileTrail(p: ProjectileSnapshot, angle: number, visualY = p.y): void {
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
        shard.sprite.position.set(p.x + backX * 26 + perpX * lat, visualY + backY * 26 + perpY * lat);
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
        mist.sprite.position.set(p.x + backX * 20, visualY + backY * 20);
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
          visualY + backY * nozzleDist + perpY * lat,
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
          visualY + backY * (nozzleDist + 8) + perpY * lat,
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
        mist.sprite.position.set(p.x + backX * 14, visualY + backY * 14);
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
            visualY + (this.rand() - 0.5) * 14,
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
        ghost.sprite.position.set(p.x + backX * 12, visualY + backY * 12);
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
          visualY + backY * 10 + perpY * side * spread,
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
        const isSmoke = k === 2;
        const isSpark = !isSmoke && k % 2 === 0;
        p.sprite.texture = this.tex(
          isSmoke ? 'fx_particle_smoke' : isSpark ? 'fx_particle_spark' : 'fx_particle_shard',
        );
        p.sprite.tint = isSmoke ? 0x94a3b8 : this.rand() > 0.4 ? 0x34d399 : 0xa7f3d0;
        p.sprite.blendMode = isSmoke ? 'normal' : 'add';
        p.baseAlpha = isSmoke ? 0.42 : 0.92;
        p.vRot = (this.rand() - 0.5) * 14;
        p.startScale = isSmoke ? 0.34 : isSpark ? 0.55 : 0.42;
        p.endScale = isSmoke ? 0.68 : 0.1;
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
    focusHeat: 0 | 1 | 2 | 3 = 0,
  ): void {
    const ux = dx / len;
    const uy = dy / len;
    const px = -uy;
    const py = ux;

    // Strict endpoint truncation: emit scorching contact sparks directly at beam endpoint (x2, y2)
    const endX = x1 + dx;
    const endY = y1 + dy;
    const tipCount = isOrbital ? 3 : 2 + (focusHeat >= 2 ? 1 : 0);
    for (let k = 0; k < tipCount; k++) {
      const p = this.acquireParticle();
      if (!p) break;
      const isMid = k === 0 && !isOrbital;
      const sx = isMid
        ? x1 + ux * len * (0.28 + this.rand() * 0.52) + px * (this.rand() - 0.5) * 10
        : endX + (this.rand() - 0.5) * 8;
      const sy = isMid
        ? y1 + uy * len * (0.28 + this.rand() * 0.52) + py * (this.rand() - 0.5) * 10
        : endY + (this.rand() - 0.5) * 8;

      const sprayAng = isMid
        ? Math.atan2(uy, ux) + (this.rand() > 0.5 ? 1 : -1) * (0.55 + this.rand() * 0.85)
        : this.rand() * Math.PI * 2;
      const speed = (isMid ? 85 : 120 + focusHeat * 22) + this.rand() * 140;

      p.sprite.texture = this.tex(this.rand() > 0.3 ? 'fx_particle_spark' : 'fx_particle_ember');
      p.sprite.tint = isOrbital
        ? this.rand() > 0.45
          ? 0xfef08a
          : 0xf472b6
        : focusHeat >= 2 || this.rand() > 0.4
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
      p.startScale = isMid ? 0.44 : 0.58 + focusHeat * 0.08;
      p.endScale = 0.08;
      p.lifeMs = 150 + this.rand() * 110;
      p.maxLifeMs = p.lifeMs;
      p.sprite.scale.set(p.startScale);
    }
  }

  private syncHazards(
    hazards: readonly HazardSnapshot[],
    dtMs: number,
    dtSec: number,
    simElapsedSec: number,
  ): void {
    let groundIdx = 0;
    let tornadoIdx = 0;
    let frostBeaconIdx = 0;
    let empTelegraphIdx = 0;
    let electricGridIdx = 0;
    let vehIdx = 0;
    let droneIdx = 0;
    let ballIdx = 0;
    let beamIdx = 0;
    let maxBeamFocusHeat: 0 | 1 | 2 | 3 = 0;

    this.seenEmpTelegraphIds.clear();
    this.seenBeamIds.clear();
    this.seenVehicleIds.clear();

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
          ? this.fireTornadoTextures
          : isIce
            ? this.blizzardVortexTextures
            : this.cycloneTextures;

        // Smooth 6-frame 3D helical funnel cycle at 16 fps + velocity-driven ±10° lean tilt (04 §1)
        const frameIdx = Math.floor(this.clockMs / TORNADO_FRAME_MS + h.id * 1.7) % frames.length;
        const breathe = Math.sin(this.clockMs * 0.013 + h.id * 1.3);
        const targetH = Math.max(156, h.radius * 2.18);
        const baseScale = targetH / 192;
        const leanRad = computeCycloneLeanRad(h.vx);
        const swayRad = Math.sin(this.clockMs * 0.0042 + h.id * 1.7) * 0.024;
        const totalRot = Math.max(-CYCLONE_MAX_LEAN_RAD, Math.min(CYCLONE_MAX_LEAN_RAD, leanRad + swayRad));

        tv.funnel.texture = frames[frameIdx]!;
        tv.funnel.visible = true;
        tv.funnel.position.set(h.x, h.y + 8);
        tv.funnel.zIndex = h.y;
        tv.funnel.rotation = totalRot;
        tv.funnel.scale.set(
          baseScale * (1 + 0.055 * breathe),
          baseScale * (1 - 0.032 * breathe),
        );
        tv.funnel.alpha = fadeAlpha * 0.98;

        // Ground dark shadow + perspective spinning vortex debris/smoke & elemental ring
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

        const speedMag = Math.hypot(h.vx ?? 0, h.vy ?? 0);
        const isOrbitHold = speedMag < 35;
        tv.ringContainer.visible = true;
        tv.ringContainer.position.set(h.x, h.y + 7);
        const ringScale = (h.radius * 1.85) / 192;
        tv.outerRing.tint = elemTint;
        tv.outerRing.scale.set(ringScale * (1 + 0.05 * breathe));
        tv.outerRing.alpha = fadeAlpha * 0.74;
        tv.outerRing.rotation += dtSec * (isOrbitHold ? 10.6 : 7.8);

        tv.innerDarkRing.tint = darkRingTint;
        tv.innerDarkRing.scale.set(ringScale * 0.76);
        tv.innerDarkRing.alpha = fadeAlpha * 0.6;
        tv.innerDarkRing.rotation -= dtSec * (isOrbitHold ? 8.4 : 6.0);

        // Spray spiraling debris & smoke particles climbing up around the funnel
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
        const boilPulse =
          h.kind === 'fire_zone' ? 1 + 0.045 * Math.sin(this.clockMs * 0.016 + h.id * 2.1) : 1;
        const diameter = Math.max(48, h.radius * 2.15) * boilPulse;
        sp.width = diameter;
        sp.height = diameter;
        sp.alpha = fadeAlpha * (h.kind === 'scorched_trail' ? 0.85 : 0.92);
        sp.rotation = (h.id * 1.37) % (Math.PI * 2);
        if (h.kind === 'fire_zone') {
          // Oil-sea boiling darkening orange-crimson tint progression (04 §1)
          const boilPhase = 0.5 + 0.5 * Math.sin(this.clockMs * 0.018 + h.id);
          sp.tint = lifeRatio > 0.5 ? (boilPhase > 0.5 ? 0xfb923c : 0xf97316) : 0xdc2626;
          if (dtMs > 0 && ((this.renderSeq + h.id) & 3) === 0) {
            const p = this.acquireParticle();
            if (p) {
              const ang = this.rand() * Math.PI * 2;
              const rad = this.rand() * h.radius * 0.72;
              p.sprite.texture = this.tex('fx_particle_ember');
              p.sprite.tint = this.rand() > 0.4 ? 0xf97316 : 0xfef08a;
              p.sprite.blendMode = 'add';
              p.sprite.position.set(h.x + Math.cos(ang) * rad, h.y + Math.sin(ang) * rad);
              p.sprite.visible = true;
              p.sprite.alpha = 0.88;
              p.baseAlpha = 0.88;
              p.vx = (this.rand() - 0.5) * 18;
              p.vy = -26 - this.rand() * 28;
              p.gravity = -16;
              p.drag = 0.94;
              p.vRot = (this.rand() - 0.5) * 4;
              p.startScale = 0.34;
              p.endScale = 0.08;
              p.lifeMs = 280 + this.rand() * 140;
              p.maxLifeMs = p.lifeMs;
              p.sprite.scale.set(p.startScale);
            }
          }
        } else {
          sp.tint = 0xffffff;
        }
      } else if (h.kind === 'frost_beacon') {
        if (frostBeaconIdx >= this.frostBeaconPool.length) {
          const mist = new Sprite(this.tex('haz_cryo_mist'));
          mist.anchor.set(0.5);
          mist.visible = false;
          this.groundHazardLayer.addChild(mist);

          const pulseRing = new Sprite(this.tex('fx_ring_shockwave'));
          pulseRing.anchor.set(0.5);
          pulseRing.blendMode = 'add';
          pulseRing.tint = 0x38bdf8;
          pulseRing.visible = false;
          this.groundHazardLayer.addChild(pulseRing);

          const crystal = new Sprite(this.tex('proj_dry_ice'));
          crystal.anchor.set(0.5, 0.72);
          crystal.blendMode = 'add';
          crystal.tint = 0x7dd3fc;
          crystal.visible = false;
          this.entityLayer.addChild(crystal);

          this.frostBeaconPool.push({ crystal, mist, pulseRing });
        }
        const fb = this.frostBeaconPool[frostBeaconIdx++]!;
        const elapsedSec = Math.max(0, h.durationSec - h.remainingSec);
        const pulseCycle = (elapsedSec % 0.9) / 0.9; // 0..1 every 0.9s beacon pulse
        const shimmer = 0.92 + 0.12 * Math.sin(this.clockMs * 0.016 + h.id);

        fb.mist.visible = true;
        fb.mist.position.set(h.x, h.y);
        fb.mist.width = h.radius * 1.95;
        fb.mist.height = h.radius * 1.95;
        fb.mist.rotation += dtSec * 0.55;
        fb.mist.alpha = fadeAlpha * 0.44;

        fb.pulseRing.visible = true;
        fb.pulseRing.position.set(h.x, h.y);
        const ringBase = (h.radius * 2.05) / 192;
        const ringEase = 1 - (1 - pulseCycle) * (1 - pulseCycle);
        fb.pulseRing.scale.set(ringBase * (0.24 + 0.82 * ringEase));
        fb.pulseRing.alpha = fadeAlpha * (1 - pulseCycle) * 0.85;

        fb.crystal.visible = true;
        fb.crystal.position.set(h.x, h.y + Math.sin(this.clockMs * 0.009 + h.id) * 2.5);
        fb.crystal.zIndex = h.y;
        fb.crystal.rotation = Math.PI; // Planted vertically tip-down into road
        fb.crystal.scale.set(0.58 * shimmer, 0.62 * shimmer);
        fb.crystal.alpha = fadeAlpha * 0.96;
      } else if (h.kind === 'emp_telegraph') {
        this.seenEmpTelegraphIds.add(h.id);
        const existing = this.prevEmpTelegraphs.get(h.id);
        if (existing) {
          existing.x = h.x;
          existing.y = h.y;
        } else {
          this.prevEmpTelegraphs.set(h.id, { x: h.x, y: h.y });
        }

        if (empTelegraphIdx >= this.empTelegraphPool.length) {
          const verticalArc = new Sprite(this.tex(ARC_FRAMES[0]));
          verticalArc.anchor.set(0, 0.5);
          verticalArc.blendMode = 'add';
          verticalArc.visible = false;

          const glow = new Sprite(this.tex('fx_glow_soft'));
          glow.anchor.set(0.5);
          glow.blendMode = 'add';
          glow.visible = false;

          this.additiveFxLayer.addChild(verticalArc, glow);
          this.empTelegraphPool.push({ verticalArc, glow });
        }
        const et = this.empTelegraphPool[empTelegraphIdx++]!;
        const progress = h.durationSec > 0 ? 1 - Math.max(0, h.remainingSec / h.durationSec) : 1;
        const frame = Math.floor(this.clockMs / 35 + h.id) % 3;
        const strobe = (Math.floor(this.clockMs / 28) & 1) === 0;

        et.verticalArc.texture = this.tex(ARC_FRAMES[frame]!);
        et.verticalArc.visible = true;
        et.verticalArc.position.set(h.x, 0);
        et.verticalArc.rotation = Math.PI * 0.5;
        et.verticalArc.width = Math.max(40, h.y);
        et.verticalArc.height = 14 + 10 * progress;
        et.verticalArc.tint = strobe ? 0xffffff : 0x93c5fd;
        et.verticalArc.alpha = 0.55 + 0.45 * progress;

        et.glow.visible = true;
        et.glow.position.set(h.x, h.y);
        et.glow.tint = strobe ? 0xffffff : 0x38bdf8;
        et.glow.scale.set(0.45 + 0.55 * progress, (0.45 + 0.55 * progress) * 0.52);
        et.glow.alpha = 0.48 + 0.45 * progress;

        // Contracting ground telegraph ring (strictly shares 12-slot warningRingPool <= 24 cap)
        const ringVis = computeWarningRingVisual(progress, h.radius || 55);
        this.allocateWarningRing(h.x, h.y, ringVis.scale, 0x38bdf8, ringVis.alpha);
      } else if (h.kind === 'electric_grid') {
        if (electricGridIdx >= this.electricGridPool.length) {
          const arcA = new Sprite(this.tex(ARC_FRAMES[0]));
          arcA.anchor.set(0, 0.5);
          arcA.blendMode = 'add';
          arcA.visible = false;

          const arcB = new Sprite(this.tex(ARC_FRAMES[1]));
          arcB.anchor.set(0, 0.5);
          arcB.blendMode = 'add';
          arcB.visible = false;

          const node1 = new Sprite(this.tex('fx_glow_soft'));
          node1.anchor.set(0.5);
          node1.blendMode = 'add';
          node1.visible = false;

          const node2 = new Sprite(this.tex('fx_glow_soft'));
          node2.anchor.set(0.5);
          node2.blendMode = 'add';
          node2.visible = false;

          this.additiveFxLayer.addChild(arcA, arcB, node1, node2);
          this.electricGridPool.push({ arcA, arcB, node1, node2 });
        }
        const eg = this.electricGridPool[electricGridIdx++]!;
        const x1 = h.x;
        const y1 = h.y;
        const x2 = h.x2 ?? h.x;
        const y2 = h.y2 ?? h.y;
        const dx = x2 - x1;
        const dy = y2 - y1;
        const dist = Math.max(16, Math.hypot(dx, dy));
        const rot = Math.atan2(dy, dx);
        const step = Math.floor(this.clockMs / 42 + h.id);
        const bandH = Math.max(22, (h.width ?? 24) * 1.15);

        eg.arcA.texture = this.tex(ARC_FRAMES[step % 3]!);
        eg.arcA.visible = true;
        eg.arcA.position.set(x1, y1);
        eg.arcA.rotation = rot;
        eg.arcA.width = dist;
        eg.arcA.height = bandH;
        eg.arcA.tint = 0x93c5fd;
        eg.arcA.alpha = fadeAlpha * 0.92;

        eg.arcB.texture = this.tex(ARC_FRAMES[(step + 1) % 3]!);
        eg.arcB.visible = true;
        eg.arcB.position.set(x1, y1);
        eg.arcB.rotation = rot;
        eg.arcB.width = dist;
        eg.arcB.height = bandH * 0.72;
        eg.arcB.scale.y = Math.abs(eg.arcB.scale.y) * (step % 2 === 0 ? 1 : -1);
        eg.arcB.tint = 0xffffff;
        eg.arcB.alpha = fadeAlpha * 0.78;

        const nodePulse = 0.42 + 0.14 * Math.sin(this.clockMs * 0.022 + h.id);
        eg.node1.visible = true;
        eg.node1.position.set(x1, y1);
        eg.node1.tint = 0x60a5fa;
        eg.node1.scale.set(nodePulse);
        eg.node1.alpha = fadeAlpha * 0.88;

        eg.node2.visible = true;
        eg.node2.position.set(x2, y2);
        eg.node2.tint = 0xc084fc;
        eg.node2.scale.set(nodePulse);
        eg.node2.alpha = fadeAlpha * 0.88;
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
        const vPhase: VehiclePhase = h.vehiclePhase ?? 'plowing';
        const pushed = h.pushedCount ?? 0;

        this.seenVehicleIds.add(h.id);
        const prevPhase = this.vehiclePhaseMap.get(h.id);
        if (prevPhase !== vPhase) {
          this.vehiclePhaseMap.set(h.id, vPhase);
          if (vPhase === 'roll_out') {
            // Wall gate alert flash + 4px micro screen-shake + 0.35s sweep band (01 §5, 04 §1)
            this.carSweepMs = 350;
            this.addShake(4);
            this.spawnGroundLight(h.x, WALL_Y, 'ordnance', 112, 0.78, 320);
            this.spawnImpactGlow(h.x, WALL_Y - 8, 'ordnance', 1.12, 260);
          } else if (vPhase === 'brake_slam') {
            // Lateral shockwave ring on brake slam
            const bumperY = h.y - (isTank ? 36 : 26);
            this.spawnExplosionRing(h.x, bumperY, isTank ? 74 : 54, 'ordnance');
            this.spawnBurstParticles(h.x, bumperY, 'ordnance', 10);
          } else if (vPhase === 'retreat') {
            this.vehicleRetreatStartSecMap.set(h.id, simElapsedSec);
          }
        }

        const plowVfx = computeCarPlowVfxParams(pushed);
        const vibX =
          vPhase === 'plowing'
            ? Math.sin(this.clockMs * 0.14 + h.id * 3.1) * plowVfx.vibrationPx
            : 0;
        const vehScale = isTank ? 0.78 : 0.68;
        let scaleX = vehScale;
        let scaleY = vehScale;
        let vehAlpha = 1;

        if (vPhase === 'brake_slam') {
          // Forward pitch squash on hard stop (scaleY: 0.92)
          scaleX = vehScale * 1.05;
          scaleY = vehScale * CAR_BRAKE_SLAM_SCALE_Y;
        } else if (vPhase === 'retreat') {
          let startSec = this.vehicleRetreatStartSecMap.get(h.id);
          if (startSec === undefined || simElapsedSec < startSec) {
            startSec = simElapsedSec;
            this.vehicleRetreatStartSecMap.set(h.id, startSec);
          }
          const retreatElapsedSec = Math.max(0, simElapsedSec - startSec);
          vehAlpha = Math.max(0, 1 - retreatElapsedSec / CAR_RETREAT_FADE_SEC);
        }

        pair.sprite.texture = this.tex(isTank ? 'veh_doomsday_tank' : 'veh_armored_car');
        pair.sprite.visible = true;
        pair.sprite.position.set(h.x + vibX, h.y);
        pair.sprite.zIndex = h.y;
        pair.sprite.scale.set(scaleX, scaleY);
        pair.sprite.alpha = vehAlpha;
        pair.sprite.rotation = (h.angle ?? -Math.PI / 2) + Math.PI / 2;

        pair.shadow.visible = true;
        pair.shadow.position.set(h.x, h.y + 12);
        pair.shadow.width = isTank ? 116 : 92;
        pair.shadow.height = isTank ? 58 : 46;
        pair.shadow.alpha = 0.62 * vehAlpha;

        if (dtMs > 0) {
          const wheelHalf = isTank ? 24 : 18;
          const rearY = h.y + (isTank ? 42 : 34);

          if (vPhase === 'retreat') {
            // White smoke fade-out exhaust during retreat
            if (((this.renderSeq + h.id) & 1) === 0) {
              for (const side of [-1, 1]) {
                const p = this.acquireParticle();
                if (!p) break;
                p.sprite.texture = this.tex('fx_particle_smoke');
                p.sprite.tint = 0xe2e8f0;
                p.sprite.blendMode = 'normal';
                p.sprite.position.set(h.x + side * wheelHalf, rearY);
                p.sprite.rotation = this.rand() * Math.PI * 2;
                p.sprite.visible = true;
                p.sprite.alpha = 0.54 * vehAlpha;
                p.baseAlpha = 0.54 * vehAlpha;
                p.vx = side * (12 + this.rand() * 14);
                p.vy = -12 + (this.rand() - 0.5) * 16;
                p.gravity = -14;
                p.drag = 0.93;
                p.vRot = (this.rand() - 0.5) * 3;
                p.startScale = 0.34;
                p.endScale = 0.78;
                p.lifeMs = 280 + this.rand() * 100;
                p.maxLifeMs = p.lifeMs;
                p.sprite.scale.set(p.startScale);
              }
            }
          } else if (vPhase === 'plowing' || vPhase === 'roll_out') {
            // Tread dust scaled by pushedCount
            const dustEveryFrame = pushed >= 3 || ((this.renderSeq + h.id) & 1) === 0;
            if (dustEveryFrame) {
              for (const side of [-1, 1]) {
                const p = this.acquireParticle();
                if (!p) break;
                p.sprite.texture = this.tex('fx_particle_smoke');
                p.sprite.tint = pushed > 0 ? 0xcbd5e1 : 0x94a3b8;
                p.sprite.blendMode = 'normal';
                p.sprite.position.set(h.x + side * wheelHalf, rearY);
                p.sprite.rotation = this.rand() * Math.PI * 2;
                p.sprite.visible = true;
                p.sprite.alpha = Math.min(0.62, 0.34 * plowVfx.dustScaleMult);
                p.baseAlpha = p.sprite.alpha;
                p.vx = side * (8 + this.rand() * 14) * plowVfx.dustScaleMult;
                p.vy = 28 + this.rand() * 24;
                p.gravity = 0;
                p.drag = 0.92;
                p.vRot = (this.rand() - 0.5) * 3.5;
                p.startScale = (isTank ? 0.28 : 0.22) * plowVfx.dustScaleMult;
                p.endScale = (isTank ? 0.62 : 0.48) * plowVfx.dustScaleMult;
                p.lifeMs = 240 + this.rand() * 90;
                p.maxLifeMs = p.lifeMs;
                p.sprite.scale.set(p.startScale);
              }
            }

            // Front impact sparks scaled by pushedCount
            if (vPhase === 'plowing' && plowVfx.sparkCount > 0) {
              const bumperY = h.y - (isTank ? 36 : 26);
              for (let s = 0; s < plowVfx.sparkCount; s++) {
                const p = this.acquireParticle();
                if (!p) break;
                const spreadX = (this.rand() - 0.5) * (isTank ? 72 : 46);
                const sprayAng = -Math.PI * 0.5 + (this.rand() - 0.5) * 2.1;
                const spd = 110 + this.rand() * 140;
                p.sprite.texture = this.tex('fx_particle_spark');
                p.sprite.tint = this.rand() > 0.35 ? 0xfbbf24 : 0xffffff;
                p.sprite.blendMode = 'add';
                p.sprite.position.set(h.x + spreadX, bumperY);
                p.sprite.rotation = sprayAng;
                p.sprite.visible = true;
                p.sprite.alpha = 0.96;
                p.baseAlpha = 0.96;
                p.vx = Math.cos(sprayAng) * spd;
                p.vy = Math.sin(sprayAng) * spd;
                p.gravity = 120;
                p.drag = 0.9;
                p.vRot = 0;
                p.startScale = 0.46 + this.rand() * 0.16;
                p.endScale = 0.08;
                p.lifeMs = 150 + this.rand() * 90;
                p.maxLifeMs = p.lifeMs;
                p.sprite.scale.set(p.startScale);
              }
            }
          }
        }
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
        const orient = computeDroneOrientation(h.vx, h.vy, h.angle);
        pair.sprite.texture = this.tex(DRONE_FRAMES[frame]!);
        pair.sprite.visible = true;
        const bob = Math.sin(this.clockMs * 0.01 + h.id) * 3.5;
        pair.sprite.position.set(h.x, h.y + bob);
        pair.sprite.scale.set(0.72 * orient.bankScaleX, 0.72);
        pair.sprite.rotation = orient.rotation;

        // High-altitude ground shadow offset +42px (04 §1)
        pair.shadow.visible = true;
        pair.shadow.position.set(h.x + 12, h.y + DRONE_SHADOW_OFFSET_Y);
        pair.shadow.width = 48;
        pair.shadow.height = 22;
        pair.shadow.alpha = 0.34;
      } else if (h.kind === 'ball_lightning' || h.kind === 'arc_orb') {
        if (ballIdx >= this.ballLightningPool.length) {
          const sp = new Sprite(this.tex('haz_ball_lightning'));
          sp.anchor.set(0.5);
          sp.blendMode = 'add';
          this.additiveFxLayer.addChild(sp);
          this.ballLightningPool.push(sp);
        }
        const sp = this.ballLightningPool[ballIdx++]!;
        const isArcOrb = h.kind === 'arc_orb';
        sp.visible = true;
        sp.position.set(h.x, h.y);
        const pulse = 0.92 + 0.16 * Math.sin(this.clockMs * 0.028 + h.id);
        const d = Math.max(isArcOrb ? 38 : 46, h.radius * 2.2) * pulse;
        sp.width = d;
        sp.height = d;
        sp.tint = isArcOrb ? 0xa78bfa : 0xffffff;
        sp.rotation += dtSec * (isArcOrb ? 10 : 6);
        sp.alpha = fadeAlpha;

        // Bouncing arc_orb trailing jittering arcs (arc_0..2 via arcPool)
        if (isArcOrb && dtMs > 0 && ((this.renderSeq + h.id) % 3) === 0) {
          const tx = h.x - (h.vx ?? 0) * 0.075 + (this.rand() - 0.5) * 14;
          const ty = h.y - (h.vy ?? 0) * 0.075 + (this.rand() - 0.5) * 14;
          this.spawnChainArc(tx, ty, h.x, h.y, 'electric');
        }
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
        b.capEnd.visible = true;

        const x1 = h.x;
        const y1 = isOrbital ? 0 : h.y;
        const x2 =
          h.x2 !== undefined
            ? h.x2
            : isOrbital
              ? h.x
              : h.x + Math.cos(h.angle ?? -Math.PI / 2) * 780;
        const y2 =
          h.y2 !== undefined
            ? h.y2
            : isOrbital
              ? h.y
              : Math.max(100, h.y + Math.sin(h.angle ?? -Math.PI / 2) * 780);

        const dx = x2 - x1;
        const dy = y2 - y1;
        const len = Math.max(16, Math.hypot(dx, dy));
        const rot = Math.atan2(dy, dx) + Math.PI / 2;
        const perpX = -dy / len;
        const perpY = dx / len;

        const elapsedSec = Math.max(0, h.durationSec - h.remainingSec);
        const isAcquiring = !isOrbital && elapsedSec < BEAM_ACQUIRE_VISUAL_SEC;
        const focusHeat: 0 | 1 | 2 | 3 = h.focusHeat ?? 0;
        if (!isOrbital) {
          this.seenBeamIds.add(h.id);
          if (focusHeat > maxBeamFocusHeat) {
            maxBeamFocusHeat = focusHeat;
          }
          // End meltdown shockwave ring when focused beam enters final end_burst window
          if (
            h.remainingSec <= BEAM_END_BURST_VISUAL_SEC &&
            focusHeat >= 1 &&
            !this.beamEndBurstTriggered.has(h.id)
          ) {
            this.beamEndBurstTriggered.add(h.id);
            this.spawnExplosionRing(x2, y2, 68, 'energy');
            this.spawnImpactGlow(x2, y2, 'energy', 1.25, 220);
          }
        }

        if (isAcquiring) {
          // 0.08s thin acquisition aim laser before full beam ignition (04 §1)
          const acqP = elapsedSec / BEAM_ACQUIRE_VISUAL_SEC;
          b.outerBeam.position.set(x1, y1);
          b.outerBeam.rotation = rot;
          b.outerBeam.width = 6 + 4 * acqP;
          b.outerBeam.height = len;
          b.outerBeam.alpha = 0.52 + 0.32 * acqP;
          b.outerBeam.tint = 0xf472b6;

          b.coreBeam.position.set(x1, y1);
          b.coreBeam.rotation = rot;
          b.coreBeam.width = 2.4;
          b.coreBeam.height = len;
          b.coreBeam.alpha = 0.85;
          b.coreBeam.tint = 0xffffff;

          b.startGlow.position.set(x1, y1);
          b.startGlow.width = 24;
          b.startGlow.height = 24;
          b.startGlow.alpha = 0.55;
          b.startGlow.tint = 0xf472b6;

          b.capStart.position.set(x1, y1);
          b.capStart.width = 16;
          b.capStart.height = 16;
          b.capStart.alpha = 0.75;
          b.capStart.tint = 0xffffff;

          b.startRayA.visible = false;
          b.startRayB.visible = false;

          b.capEnd.position.set(x2, y2);
          b.capEnd.width = 20;
          b.capEnd.height = 20;
          b.capEnd.alpha = 0.82;
          b.capEnd.tint = 0xffffff;
        } else {
          b.startRayA.visible = true;
          b.startRayB.visible = true;

          // Dual-core beam + focusHeat narrowing & incandescent white core (04 §1)
          const outerPulse = 0.88 + 0.2 * Math.sin(this.clockMs * 0.045 + h.id);
          const coreJitter = 0.76 + 0.44 * this.rand();
          const lateralJitter = (this.rand() - 0.5) * (focusHeat >= 2 ? 2.2 : 3.4);
          const baseW = h.width ?? (isOrbital ? 90 : 28);
          const focusVis = isOrbital
            ? { widthMult: 1, coreRatio: 0.5, outerTint: 0xf59e0b, coreAlpha: 0.92 }
            : computeBeamFocusVisual(baseW, focusHeat);
          const outerW = baseW * 1.85 * focusVis.widthMult * outerPulse;
          const coreW = baseW * focusVis.coreRatio * coreJitter;
          const tint = isOrbital ? 0xfef08a : focusHeat > 0 ? focusVis.outerTint : ELEMENT_TINT[h.element];

          b.outerBeam.position.set(x1, y1);
          b.outerBeam.rotation = rot;
          b.outerBeam.width = outerW;
          b.outerBeam.height = len;
          b.outerBeam.alpha = fadeAlpha * 0.86;
          b.outerBeam.tint = isOrbital ? 0xf59e0b : tint;

          b.coreBeam.position.set(x1 + perpX * lateralJitter, y1 + perpY * lateralJitter);
          b.coreBeam.rotation = rot;
          b.coreBeam.width = coreW;
          b.coreBeam.height = len;
          b.coreBeam.alpha = fadeAlpha * focusVis.coreAlpha;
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
          b.capEnd.width = outerW * (1.45 + focusHeat * 0.12) * starPulse;
          b.capEnd.height = outerW * (1.45 + focusHeat * 0.12) * starPulse;
          b.capEnd.alpha = fadeAlpha;
          b.capEnd.tint = focusHeat >= 2 ? 0xffffff : tint;

          // Contact scorching sparks strictly at beam endpoint (x2, y2)
          if (dtMs > 0) {
            this.emitBeamSparks(x1, y1, dx, dy, len, isOrbital, h.element, focusHeat);
          }
        }
      }
    }

    // Trigger heavy EMP pillar drop at exact moment each 0.18s emp_telegraph finishes!
    this.hasActiveEmpTelegraph = empTelegraphIdx > 0;
    for (const [id, pos] of this.prevEmpTelegraphs) {
      if (!this.seenEmpTelegraphIds.has(id)) {
        this.prevEmpTelegraphs.delete(id);
        this.spawnEmpPillar(pos.x, pos.y);
      }
    }

    // Cleanup ended beams & vehicles from phase trackers
    for (const id of this.beamEndBurstTriggered) {
      if (!this.seenBeamIds.has(id)) {
        this.beamEndBurstTriggered.delete(id);
      }
    }
    for (const id of this.vehiclePhaseMap.keys()) {
      if (!this.seenVehicleIds.has(id)) {
        this.vehiclePhaseMap.delete(id);
        this.vehicleRetreatStartSecMap.delete(id);
      }
    }

    // Modulate live beam_hum audio playback rate by current max focusHeat (0.94x -> 1.18x)
    getAudioManager().updateBeamFocusHeat(maxBeamFocusHeat);

    if (this.shaderSuite.energyFlow) {
      this.shaderSuite.energyFlow.enabled = tornadoIdx > 0;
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
    for (let i = frostBeaconIdx; i < this.frostBeaconPool.length; i++) {
      const fb = this.frostBeaconPool[i]!;
      fb.crystal.visible = false;
      fb.mist.visible = false;
      fb.pulseRing.visible = false;
    }
    for (let i = empTelegraphIdx; i < this.empTelegraphPool.length; i++) {
      const et = this.empTelegraphPool[i]!;
      et.verticalArc.visible = false;
      et.glow.visible = false;
    }
    for (let i = electricGridIdx; i < this.electricGridPool.length; i++) {
      const eg = this.electricGridPool[i]!;
      eg.arcA.visible = false;
      eg.arcB.visible = false;
      eg.node1.visible = false;
      eg.node2.visible = false;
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
    if (snapshot.focusOutOfGunRange) {
      // Out of main gun range: cyan-blue pulsing reticle indicating remote skills respond first (01 §3.3)
      this.focusReticleSprite.tint = 0x38bdf8;
      const blink = 0.56 + 0.28 * Math.sin(this.clockMs * 0.018);
      this.focusReticleSprite.alpha = Math.min(1, snapshot.focusRemainingSec * 2) * blink;
    } else {
      // Inside gun trigger zone: solid amber focus lock ring
      this.focusReticleSprite.tint = 0xf59e0b;
      this.focusReticleSprite.alpha = Math.min(1, snapshot.focusRemainingSec * 2);
    }
  }

  // ==========================================================================
  // Event Consumption (Gun, Skill, Hit, Kill, Explosion, Chain Arc, Wall, Pulse)
  // ==========================================================================

  private consumeEvents(events: readonly BattleEvent[]): void {
    for (let i = 0; i < events.length; i++) {
      const ev = events[i]!;
      switch (ev.type) {
        case 'gun_fire': {
          this.heroRig.triggerFire(Boolean(ev.barrage));
          this.heroRig.update(0);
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
          this.syncMuzzleAndFireLights();

          // Eject gleaming brass shell casing(s) from exact HeroRig breech anchor onto defense deck
          this.spawnShellCasing();
          if (ev.barrage || ev.skinId === 'twin_gatling') {
            this.spawnShellCasing();
          }
          break;
        }
        case 'skill_cast': {
          const tx = ev.targetX ?? ev.x;
          const ty = ev.targetY ?? ev.y;
          if (ev.skillId === 'emp_strike' && !this.hasActiveEmpTelegraph) {
            // Defer heavy sky pillar to telegraph expiry when emp_telegraph hazard is present
            this.spawnEmpPillar(tx, ty);
          }
          if (ev.skillId === 'armored_car' && this.carSweepMs <= 0) {
            this.carSweepMs = 350;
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
          if (
            this.activeBossId !== null &&
            ev.enemyId === this.activeBossId &&
            !ev.dot &&
            !ev.blocked &&
            !ev.immune &&
            (ev.crit || ev.execute || ev.source !== 'gun' || this.clockMs - this.lastBossHitRigMs >= 160)
          ) {
            this.lastBossHitRigMs = this.clockMs;
            this.bossRig.triggerHit();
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

          // Capture live EnemyVisual sprite texture/transform BEFORE recycleUnseenEnemies runs
          const vis = this.activeEnemies.get(ev.enemyId);
          const deathTex = vis
            ? vis.body.texture
            : this.tex(ev.kind === 'lava_orb' ? LAVA_ORB_FRAMES[0] : `${ev.kind}_0`);
          const deathX = vis ? vis.container.x + vis.body.x : ev.x;
          const deathY = vis ? vis.container.y + vis.body.y : ev.y;
          let deathScaleX: number;
          let deathScaleY: number;
          if (vis) {
            deathScaleX = vis.body.scale.x;
            deathScaleY = vis.body.scale.y;
          } else {
            const depthT = Math.max(0, Math.min(1, ev.y / WALL_Y));
            const fallbackScale = (ev.isBoss ? 0.95 : 0.62) * (0.84 + depthT * 0.2);
            deathScaleX = fallbackScale;
            deathScaleY = fallbackScale;
          }
          const dxFromHero = deathX - HERO_X;
          const knockbackDirX =
            Math.abs(dxFromHero) > 10
              ? Math.max(-1, Math.min(1, dxFromHero / 180))
              : undefined;

          this.deathAnimPool.spawn({
            texture: deathTex,
            x: deathX,
            y: deathY,
            scaleX: deathScaleX,
            scaleY: deathScaleY,
            element: ev.element,
            wasFrozen: ev.wasFrozen,
            isBoss: ev.isBoss,
            ...(knockbackDirX !== undefined ? { knockbackDirX } : {}),
          });

          if (ev.isBoss) {
            const bossElem: ElementType = ev.wasFrozen || ev.element === 'ice' ? 'ice' : 'fire';
            this.spawnDeathParticles(ev.x, ev.y, ev.element, ev.wasFrozen, true);
            this.spawnExplosionFlipbook(ev.x, ev.y, 130, bossElem, true);
            this.spawnExplosionRing(ev.x, ev.y, 130, bossElem);
            this.spawnImpactGlow(ev.x, ev.y, bossElem, 2.1, 360);
            this.spawnGroundDecal(
              ev.x,
              ev.y,
              118,
              bossElem === 'ice' ? 'frost' : 'scorch',
              true,
            );
            this.spawnGroundLight(ev.x, ev.y, bossElem, 220, 0.72, 460);
            this.triggerShockwave(ev.x, ev.y, 1.15);
            this.addShake(8);
          } else if (!ev.wasFrozen && (ev.element === 'physical' || ev.element === 'wind')) {
            this.spawnHitSparks(ev.x, ev.y, ev.element, 3);
          }
          break;
        }
        case 'explosion': {
          this.spawnExplosionFlipbook(ev.x, ev.y, ev.radius, ev.element, Boolean(ev.big));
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
          if (ev.big) {
            this.triggerShockwave(ev.x, ev.y, 0.65);
          }
          this.addShake(ev.big ? 7.5 : 4.5);
          break;
        }
        case 'chain_arc': {
          this.spawnChainArc(ev.x1, ev.y1, ev.x2, ev.y2, ev.element);
          this.spawnGroundLight(ev.x2, ev.y2, ev.element, 76, 0.3, 150);
          break;
        }
        case 'wall_hit': {
          if (
            this.activeBossId !== null &&
            (ev.damage >= 35 ||
              (Math.abs(ev.x - this.lastBossX) < 64 && this.lastBossY >= WALL_Y - 120))
          ) {
            this.bossRig.triggerSlam();
          }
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
          this.triggerShockwave(HERO_X, WALL_Y, 1.2);
          this.addShake(8);
          if (this.currentCoreId) {
            this.triggerCorePulse(1.0, true);
          }
          break;
        }
        case 'boss_spawn': {
          this.bossRig.reset(ev.bossId);
          this.bossRig.triggerSlam();
          this.activeBossKind = ev.bossId;
          const sx = this.activeBossId !== null ? this.lastBossX : LOGICAL_VIEWPORT.width * 0.5;
          const sy = this.activeBossId !== null ? this.lastBossY : 160;
          this.triggerShockwave(sx, sy, 0.95);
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

  private logicalToScreenNorm(lx: number, ly: number, out: MutableVec2): MutableVec2 {
    const screenW = Math.max(1, this.app.screen.width);
    const screenH = Math.max(1, this.app.screen.height);
    const sx = this.worldOffsetX + lx * this.worldScale;
    const sy = this.worldOffsetY + ly * this.worldScale;
    out.x = Math.max(0, Math.min(1, sx / screenW));
    out.y = Math.max(0, Math.min(1, sy / screenH));
    return out;
  }

  private triggerShockwave(lx: number, ly: number, strength: number): void {
    const sw = this.shaderSuite.shockwave;
    if (!sw || !this.shockwaveFilters) return;
    this.logicalToScreenNorm(lx, ly, this.tmpVec);
    sw.trigger(this.tmpVec.x, this.tmpVec.y, strength);
    if (this.worldContainer.filters !== this.shockwaveFilters) {
      this.worldContainer.filters = this.shockwaveFilters;
    }
  }

  private updateShaders(dtMs: number): void {
    this.shaderSuite.update(dtMs);
    const sw = this.shaderSuite.shockwave;
    if (sw) {
      if (sw.isActive) {
        if (this.worldContainer.filters !== this.shockwaveFilters) {
          this.worldContainer.filters = this.shockwaveFilters;
        }
      } else if (this.worldContainer.filters !== null) {
        this.worldContainer.filters = null;
      }
    }
  }

  private emitDeathPoolParticle(
    kind: DeathParticleKind,
    x: number,
    y: number,
    tint: number,
  ): void {
    const p = this.acquireParticle();
    if (!p) return;

    p.sprite.position.set(x, y);
    p.sprite.tint = tint;
    p.sprite.visible = true;
    p.sprite.alpha = 1;
    p.baseAlpha = 1;

    if (kind === 'ember') {
      p.sprite.texture = this.tex('fx_particle_ember');
      p.sprite.blendMode = 'add';
      p.vx = (this.rand() - 0.5) * 76;
      p.vy = -62 - this.rand() * 92;
      p.gravity = -38;
      p.drag = 0.95;
      p.vRot = (this.rand() - 0.5) * 6;
      p.startScale = 0.44 + this.rand() * 0.14;
      p.endScale = 0.08;
      p.lifeMs = 340 + this.rand() * 180;
    } else if (kind === 'shard') {
      const angle = this.rand() * Math.PI * 2;
      const speed = 105 + this.rand() * 140;
      p.sprite.texture = this.tex('fx_particle_shard');
      p.sprite.blendMode = 'add';
      p.vx = Math.cos(angle) * speed * 1.1;
      p.vy = Math.sin(angle) * speed - 38;
      p.gravity = 240;
      p.drag = 0.95;
      p.vRot = (this.rand() - 0.5) * 14;
      p.startScale = 0.52 + this.rand() * 0.16;
      p.endScale = 0.1;
      p.lifeMs = 330 + this.rand() * 180;
    } else if (kind === 'spark') {
      const angle = this.rand() * Math.PI * 2;
      const speed = 125 + this.rand() * 165;
      p.sprite.texture = this.tex('fx_particle_spark');
      p.sprite.blendMode = 'add';
      p.sprite.rotation = angle;
      p.vx = Math.cos(angle) * speed;
      p.vy = Math.sin(angle) * speed;
      p.gravity = 0;
      p.drag = 0.88;
      p.vRot = 0;
      p.startScale = 0.56 + this.rand() * 0.14;
      p.endScale = 0.1;
      p.lifeMs = 200 + this.rand() * 120;
    } else {
      p.sprite.texture = this.tex('fx_particle_smoke');
      p.sprite.blendMode = 'normal';
      p.baseAlpha = 0.58;
      p.sprite.alpha = 0.58;
      p.vx = (this.rand() - 0.5) * 52;
      p.vy = -24 - this.rand() * 38;
      p.gravity = -18;
      p.drag = 0.95;
      p.vRot = (this.rand() - 0.5) * 4;
      p.startScale = 0.36;
      p.endScale = 0.88;
      p.lifeMs = 360 + this.rand() * 180;
    }

    p.maxLifeMs = p.lifeMs;
    p.sprite.scale.set(p.startScale);
  }

  private spawnExplosionFlipbook(
    x: number,
    y: number,
    radius: number,
    element: ElementType,
    big: boolean,
  ): void {
    const isWarm =
      element === 'fire' || element === 'physical' || element === 'ordnance';
    if (isWarm) {
      const targetScale = Math.max(0.52, (radius * 2.35) / 160);
      this.normalFlipbookPool.spawn({
        textures: this.explosionTextures,
        x,
        y,
        scale: targetScale * 0.58,
        endScale: targetScale * 1.18,
        rotation: (this.rand() - 0.5) * 0.8,
        tint: 0xffffff,
        blendMode: 'normal',
        durationMs: big ? 420 : 340,
        pacing: 'burst_ease_out',
        fadeTailRatio: 0.28,
      });
    } else if (element === 'ice') {
      const targetScale = Math.max(0.5, (radius * 1.8) / 144);
      this.normalFlipbookPool.spawn({
        textures: this.iceBurstTextures,
        x,
        y,
        scale: targetScale * 0.48,
        endScale: targetScale * 1.08,
        rotation: this.rand() * Math.PI * 2,
        tint: 0xdbeafe,
        blendMode: 'normal',
        durationMs: big ? 340 : 280,
        pacing: 'burst_ease_out',
        fadeTailRatio: 0.3,
      });
    } else {
      const targetScale = Math.max(0.52, (radius * 2.25) / 160);
      this.addFlipbookPool.spawn({
        textures: this.explosionTextures,
        x,
        y,
        scale: targetScale * 0.55,
        endScale: targetScale * 1.15,
        rotation: (this.rand() - 0.5) * 0.9,
        tint: ELEMENT_TINT[element],
        blendMode: 'add',
        durationMs: big ? 390 : 320,
        pacing: 'burst_ease_out',
        fadeTailRatio: 0.28,
      });
    }
  }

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
    let slot = this.arcPool[0]!;
    let minLife = Number.POSITIVE_INFINITY;
    for (let i = 0; i < this.arcPool.length; i++) {
      const cand = this.arcPool[i]!;
      if (cand.lifeMs <= 0) {
        slot = cand;
        break;
      }
      if (cand.lifeMs < minLife) {
        minLife = cand.lifeMs;
        slot = cand;
      }
    }

    const dx = x2 - x1;
    const dy = y2 - y1;
    const dist = Math.max(12, Math.hypot(dx, dy));
    const isFineLaser = element === 'energy';
    slot.isLaser = isFineLaser;
    slot.frameIdx = Math.floor(this.rand() * 3) % 3;
    slot.sprite.texture = this.tex(isFineLaser ? 'pixel_white' : ARC_FRAMES[slot.frameIdx]!);
    slot.sprite.position.set(x1, y1);
    slot.sprite.rotation = Math.atan2(dy, dx);
    slot.sprite.width = dist;
    slot.sprite.height = isFineLaser ? 4.5 : Math.min(64, Math.max(32, dist * 0.34));
    slot.sprite.tint = isFineLaser ? 0xf9a8d4 : 0xffffff;
    slot.sprite.alpha = 1;
    slot.sprite.visible = true;
    slot.lifeMs = isFineLaser ? 125 : 170;
    slot.maxLifeMs = slot.lifeMs;
    slot.swapElapsedMs = 0;
  }

  private spawnEmpPillar(tx: number, ty: number): void {
    // 4-frame sky-falling lightning column rendered via addFlipbookPool (selective HDR bloom!)
    const pillarScale = Math.max(1.1, Math.min(2.2, (ty + 60) / 290));
    this.addFlipbookPool.spawn({
      textures: this.empPillarTextures,
      x: tx,
      y: ty,
      scale: pillarScale * 1.06,
      endScale: pillarScale * 0.94,
      anchorX: 0.5,
      anchorY: 0.91,
      rotation: (this.rand() - 0.5) * 0.06,
      tint: 0xffffff,
      blendMode: 'add',
      durationMs: 260,
      pacing: 'burst_ease_out',
      fadeTailRatio: 0.25,
    });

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

    slot.targetX = tx;
    slot.targetY = ty;
    slot.ringTargetScale = 0.95 + this.rand() * 0.2;
    slot.lifeMs = 260;
    slot.maxLifeMs = 260;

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

    const flashBaseScale = Math.max(0.55, (radius * 2.1) / 128);
    slot.flash.position.set(x, y);
    slot.flash.tint = 0xffffff;
    slot.flash.scale.set(flashBaseScale * 0.45);
    slot.flash.alpha = 0.96;
    slot.flash.visible = true;

    slot.startScale = targetScale * 0.25;
    slot.endScale = targetScale * 1.18;
    slot.flashBaseScale = flashBaseScale;
    slot.lifeMs = 360;
    slot.maxLifeMs = 360;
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

  private spawnShellCasing(): void {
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

    const ejectPos = this.heroRig.getShellEjectLogicalPos(this.tmpVec);
    const ex = ejectPos.x + (this.rand() - 0.5) * 4;
    const ey = ejectPos.y + (this.rand() - 0.5) * 4;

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
    const rawY = popup.y - 16 + (this.rand() - 0.5) * 10;
    slot.active = true;
    slot.x = popup.x + (this.rand() - 0.5) * 28;
    // Anti-occlusion clamp below top HUD (108px) or compact Boss bar (148px) (04 §1.2)
    slot.y = clampDamageTextSpawnY(rawY, this.isBossActive);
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
        e.groundSpot.visible = false;
        e.ringContainer.visible = false;
        continue;
      }
      const elapsed = e.maxLifeMs - e.lifeMs;
      const p = elapsed / e.maxLifeMs;
      const strobeHigh = (Math.floor(elapsed / 28) & 1) === 0;

      // Ground purple-blue ionized bright spot synced to 260ms 4-frame EMP pillar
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
      if (!a.isLaser) {
        a.swapElapsedMs += dtMs;
        if (a.swapElapsedMs >= 50) {
          a.swapElapsedMs = 0;
          a.frameIdx = (a.frameIdx + 1) % 3;
          a.sprite.texture = this.tex(ARC_FRAMES[a.frameIdx]!);
        }
      }
      a.sprite.alpha = Math.min(1, (a.lifeMs / a.maxLifeMs) * 1.4);
    }
  }

  private updateRings(dtMs: number): void {
    for (let i = 0; i < this.ringPool.length; i++) {
      const r = this.ringPool[i]!;
      if (r.lifeMs <= 0) continue;
      r.lifeMs -= dtMs;
      if (r.lifeMs <= 0) {
        r.ring.visible = false;
        r.flash.visible = false;
        continue;
      }
      const elapsed = r.maxLifeMs - r.lifeMs;

      // Shockwave ring expands swiftly over 360ms
      const ringP = Math.min(1, elapsed / 360);
      const ringEase = 1 - (1 - ringP) * (1 - ringP);
      r.ring.scale.set(r.startScale + (r.endScale - r.startScale) * ringEase);
      r.ring.alpha = Math.max(0, 1 - ringP);

      // Instant white-hot core flash (first 165ms) layered atop 8-frame flipbook explosion
      if (elapsed <= 90) {
        const u = elapsed / 90;
        r.flash.visible = true;
        r.flash.scale.set(r.flashBaseScale * (0.45 + 0.85 * Math.sin(u * Math.PI * 0.65)));
        r.flash.alpha = 0.96 * (1 - u * 0.22);
      } else if (elapsed <= 175) {
        const v = (elapsed - 90) / 85;
        r.flash.visible = true;
        r.flash.scale.set(r.flashBaseScale * (1.28 + v * 0.35));
        r.flash.alpha = Math.max(0, (1 - v) * 0.72);
      } else {
        r.flash.visible = false;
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
      d.text.position.set(d.x, clampDamageTextSpawnY(d.y - d.risePx * easeOut, this.isBossActive));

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
