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
import type { ElementType, EnemyKindId, GunSkinId } from '../data';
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
  DRONE_FRAMES,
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
const TURRET_X = 270;
const TURRET_Y = 818;
const DAMAGE_FONT_NAME = 'DeadfireDamageFont';
const DAMAGE_POOL_SIZE = 80;
const PARTICLE_POOL_SIZE = 220;
const ARC_POOL_SIZE = 48;
const RING_POOL_SIZE = 36;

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
      fontSize: 30,
      fontWeight: '900',
      fill: '#ffffff',
      stroke: { color: '#0b0f19', width: 5, join: 'round' },
      letterSpacing: 0.5,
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
  glow: Sprite;
  lifeMs: number;
  maxLifeMs: number;
  startScale: number;
  endScale: number;
  glowMaxScale: number;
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
}

interface ActiveBeamPair {
  beam: Sprite;
  capStart: Sprite;
  capEnd: Sprite;
}

function wrapAngleDiff(from: number, to: number): number {
  let diff = (to - from) % (Math.PI * 2);
  if (diff > Math.PI) diff -= Math.PI * 2;
  if (diff < -Math.PI) diff += Math.PI * 2;
  return diff;
}

// ============================================================================
// BattleScene — PixiJS v8 High-Performance Battlefield Renderer
// ============================================================================

export class BattleScene {
  private readonly app: Application;
  private readonly containerEl: HTMLElement;
  private readonly sheet: Spritesheet;
  private readonly onFocusPoint?: (x: number, y: number) => void;

  // Root world container for camera shake + logical 540×960 fit
  private readonly worldContainer = new Container();

  // Exact 10-layer scene hierarchy
  private readonly bgLayer = new Container();
  private readonly groundFxLayer = new Container();
  private readonly shadowLayer = new Container();
  private readonly entityLayer = new Container();
  private readonly airLayer = new Container();
  private readonly wallAndTurretLayer = new Container();
  private readonly projectileLayer = new Container();
  private readonly additiveFxLayer = new Container();
  private readonly damageTextLayer = new Container();
  private readonly overlayLayer = new Container();

  // Persistent scene objects
  private readonly bgSprite: Sprite;
  private readonly wallSprite: Sprite;
  private readonly wallFlashSprite: Sprite;
  private readonly wallShieldSprite: Sprite;
  private readonly turretBaseSprite: Sprite;
  private readonly gunBarrelSprite: Sprite;
  private readonly muzzleFlashSprite: Sprite;
  private readonly focusReticleSprite: Sprite;
  private readonly pulseWaveSprite: Sprite;
  private readonly pulseWashSprite: Sprite;
  private readonly redVignetteSprite: Sprite;

  // Object pools
  private readonly activeEnemies = new Map<number, EnemyVisual>();
  private readonly freeEnemies: EnemyVisual[] = [];
  private readonly projectilePool: Sprite[] = [];
  private readonly groundHazardPool: Sprite[] = [];
  private readonly vehiclePool: { sprite: Sprite; shadow: Sprite }[] = [];
  private readonly dronePool: { sprite: Sprite; shadow: Sprite }[] = [];
  private readonly ballLightningPool: Sprite[] = [];
  private readonly beamPool: ActiveBeamPair[] = [];
  private readonly arcPool: ActiveArc[] = [];
  private readonly ringPool: ActiveRing[] = [];
  private readonly particlePool: ActiveParticle[] = [];
  private readonly damageTexts: ActiveDamageText[] = [];
  private damageTextCursor = 0;

  // Dynamic state
  private readonly aggregator = new DamageTextAggregator(150);
  private clockMs = 0;
  private renderSeq = 0;
  private currentChapterId: 1 | 2 | 3 | 4;
  private currentGunSkin: GunSkinId = 'standard_rifle';
  private turretVisualAngle = -Math.PI / 2;
  private turretRecoil = 0;
  private muzzleFlashMs = 0;
  private muzzleFrame = 0;
  private wallHitFlashMs = 0;
  private redVignetteMs = 0;
  private pulseWaveMs = 0;
  private shakeIntensity = 0;
  private shakeTimeMs = 0;
  private observedMaxAnimPhase = 0;
  private worldScale = 1;
  private worldOffsetX = 0;
  private worldOffsetY = 0;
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

    // Assemble 10-layer scene graph
    this.entityLayer.sortableChildren = true;
    this.worldContainer.addChild(
      this.bgLayer,
      this.groundFxLayer,
      this.shadowLayer,
      this.entityLayer,
      this.airLayer,
      this.wallAndTurretLayer,
      this.projectileLayer,
      this.additiveFxLayer,
      this.damageTextLayer,
      this.overlayLayer,
    );
    this.app.stage.addChild(this.worldContainer);

    // 1. Background
    this.bgSprite = new Sprite(bgTexture);
    this.bgSprite.width = LOGICAL_VIEWPORT.width;
    this.bgSprite.height = LOGICAL_VIEWPORT.height;
    this.bgLayer.addChild(this.bgSprite);

    // 6. Wall & Pioneer Turret
    this.wallSprite = new Sprite(this.tex('wall_ok'));
    this.wallSprite.anchor.set(0.5, 0.22);
    this.wallSprite.position.set(LOGICAL_VIEWPORT.width / 2, WALL_Y);

    this.wallFlashSprite = new Sprite(this.tex('wall_ok'));
    this.wallFlashSprite.anchor.set(0.5, 0.22);
    this.wallFlashSprite.position.set(LOGICAL_VIEWPORT.width / 2, WALL_Y);
    this.wallFlashSprite.blendMode = 'add';
    this.wallFlashSprite.tint = 0xff3b30;
    this.wallFlashSprite.alpha = 0;
    this.wallFlashSprite.visible = false;

    this.wallShieldSprite = new Sprite(this.tex('pixel_white'));
    this.wallShieldSprite.width = LOGICAL_VIEWPORT.width;
    this.wallShieldSprite.height = 18;
    this.wallShieldSprite.position.set(0, WALL_Y - 14);
    this.wallShieldSprite.blendMode = 'add';
    this.wallShieldSprite.tint = 0x38bdf8;
    this.wallShieldSprite.alpha = 0;
    this.wallShieldSprite.visible = false;

    this.turretBaseSprite = new Sprite(this.tex('turret_base'));
    this.turretBaseSprite.anchor.set(0.5);
    this.turretBaseSprite.position.set(TURRET_X, TURRET_Y);
    this.turretBaseSprite.scale.set(0.76);

    this.gunBarrelSprite = new Sprite(this.tex('gun_standard_rifle'));
    this.gunBarrelSprite.anchor.set(0.5, 0.64);
    this.gunBarrelSprite.position.set(TURRET_X, TURRET_Y);
    this.gunBarrelSprite.scale.set(0.76);

    this.muzzleFlashSprite = new Sprite(this.tex(MUZZLE_FLASH_FRAMES[0]));
    this.muzzleFlashSprite.anchor.set(0.5, 0.78);
    this.muzzleFlashSprite.blendMode = 'add';
    this.muzzleFlashSprite.visible = false;

    this.wallAndTurretLayer.addChild(
      this.wallSprite,
      this.wallFlashSprite,
      this.wallShieldSprite,
      this.turretBaseSprite,
      this.gunBarrelSprite,
      this.muzzleFlashSprite,
    );

    // 10. Overlays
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
    this.pulseWashSprite.width = LOGICAL_VIEWPORT.width;
    this.pulseWashSprite.height = LOGICAL_VIEWPORT.height;
    this.pulseWashSprite.blendMode = 'add';
    this.pulseWashSprite.tint = 0x7dd3fc;
    this.pulseWashSprite.visible = false;

    this.redVignetteSprite = new Sprite(this.tex('pixel_white'));
    this.redVignetteSprite.width = LOGICAL_VIEWPORT.width;
    this.redVignetteSprite.height = LOGICAL_VIEWPORT.height;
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

    // Letterbox-safe uniform scale preserving exact 540×960 logical coordinates
    const sx = cw / LOGICAL_VIEWPORT.width;
    const sy = ch / LOGICAL_VIEWPORT.height;
    this.worldScale = Math.min(sx, sy);
    this.worldOffsetX = (cw - LOGICAL_VIEWPORT.width * this.worldScale) * 0.5;
    this.worldOffsetY = (ch - LOGICAL_VIEWPORT.height * this.worldScale) * 0.5;

    this.worldContainer.scale.set(this.worldScale);
    this.worldContainer.position.set(this.worldOffsetX, this.worldOffsetY);
  }

  render(snapshot: BattleSnapshot, events: readonly BattleEvent[], frameDtMs: number): void {
    if (this.destroyed) return;
    const dtMs = Math.max(0, Math.min(frameDtMs, 100));
    const dtSec = dtMs / 1000;
    this.clockMs += dtMs;
    this.renderSeq += 1;

    // 1. Sync wall, turret, entities, projectiles, hazards
    this.syncWall(snapshot, dtMs);
    this.syncTurret(snapshot, dtMs, dtSec);
    this.syncEnemies(snapshot.enemies, dtMs);
    this.syncProjectiles(snapshot.projectiles);
    this.syncHazards(snapshot.hazards, dtSec);
    this.syncFocusReticle(snapshot, dtSec);

    // 2. Consume frame-batched BattleEvents
    this.consumeEvents(events);

    // 3. Flush matured 150ms DoT damage windows
    const duePopups = this.aggregator.flushDue(this.clockMs);
    for (let i = 0; i < duePopups.length; i++) {
      this.spawnDamageText(duePopups[i]!);
    }

    // 4. Advance transient VFX pools (arcs, rings, particles, damage popups, shake, pulse)
    this.updateArcs(dtMs);
    this.updateRings(dtMs);
    this.updateParticles(dtMs, dtSec);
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
        risePx: 36,
        lifeMs: 0,
        maxLifeMs: 650,
        baseScale: 1,
        popScale: 1.2,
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

    // Pre-allocate shockwave & explosion glow rings
    const ringTex = this.tex('fx_ring_shockwave');
    const glowTex = this.tex('fx_explosion_glow');
    for (let i = 0; i < RING_POOL_SIZE; i++) {
      const ring = new Sprite(ringTex);
      ring.anchor.set(0.5);
      ring.blendMode = 'add';
      ring.visible = false;
      const glow = new Sprite(glowTex);
      glow.anchor.set(0.5);
      glow.blendMode = 'add';
      glow.visible = false;
      this.additiveFxLayer.addChild(glow, ring);
      this.ringPool.push({
        ring,
        glow,
        lifeMs: 0,
        maxLifeMs: 320,
        startScale: 0.2,
        endScale: 1.0,
        glowMaxScale: 1.0,
      });
    }

    // Pre-allocate 220 elemental particles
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
      });
    }

    // Warm enemy visual pool with 64 slots (grows on demand up to 300)
    for (let i = 0; i < 64; i++) {
      this.freeEnemies.push(this.createEnemyVisual());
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
    }

    if (this.wallHitFlashMs > 0) {
      this.wallHitFlashMs = Math.max(0, this.wallHitFlashMs - dtMs);
      this.wallFlashSprite.visible = this.wallHitFlashMs > 0;
      this.wallFlashSprite.alpha = (this.wallHitFlashMs / 140) * 0.75;
    }

    const shielded = snapshot.wallInvulnSec > 0 || snapshot.wallImmuneHitsLeft > 0;
    this.wallShieldSprite.visible = shielded;
    if (shielded) {
      this.wallShieldSprite.alpha = 0.45 + 0.25 * Math.sin(this.clockMs * 0.015);
    }
  }

  private syncTurret(snapshot: BattleSnapshot, dtMs: number, dtSec: number): void {
    if (snapshot.turretSkinId !== this.currentGunSkin) {
      this.currentGunSkin = snapshot.turretSkinId;
      this.gunBarrelSprite.texture = this.tex(`gun_${snapshot.turretSkinId}`);
    }

    // Smooth angular tracking
    const targetAngle = Number.isFinite(snapshot.turretAngle)
      ? snapshot.turretAngle
      : -Math.PI / 2;
    const diff = wrapAngleDiff(this.turretVisualAngle, targetAngle);
    this.turretVisualAngle += diff * Math.min(1, dtSec * 22);

    // Recoil kickback recovery
    this.turretRecoil = Math.max(0, this.turretRecoil - dtSec * 42);
    const rx = -Math.cos(this.turretVisualAngle) * this.turretRecoil;
    const ry = -Math.sin(this.turretVisualAngle) * this.turretRecoil;

    this.gunBarrelSprite.position.set(TURRET_X + rx, TURRET_Y + ry);
    // Gun barrel SVG points UP (-Y), while angle = -PI/2 points UP
    this.gunBarrelSprite.rotation = this.turretVisualAngle + Math.PI / 2;

    if (this.muzzleFlashMs > 0) {
      this.muzzleFlashMs = Math.max(0, this.muzzleFlashMs - dtMs);
      this.muzzleFlashSprite.visible = this.muzzleFlashMs > 0;
      if (this.muzzleFlashSprite.visible) {
        const muzzleDist = 56 - this.turretRecoil * 0.5;
        this.muzzleFlashSprite.position.set(
          TURRET_X + Math.cos(this.turretVisualAngle) * muzzleDist,
          TURRET_Y + Math.sin(this.turretVisualAngle) * muzzleDist,
        );
        this.muzzleFlashSprite.rotation = this.turretVisualAngle + Math.PI / 2;
        const t = this.muzzleFlashMs / 55;
        this.muzzleFlashSprite.scale.set(0.65 + t * 0.35);
        this.muzzleFlashSprite.alpha = Math.min(1, t * 1.4);
      }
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
    } else if (this.observedMaxAnimPhase <= 4.05) {
      frameIdx = Math.floor(p) % 4;
    } else {
      frameIdx = Math.floor(p * 4) % 4;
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

      // Base display size derived from entity radius & atlas frame dimensions
      const frameTex = this.resolveEnemyFrame(e.kind, e, vis);
      vis.body.texture = frameTex;
      const targetDiameter = e.isBoss
        ? e.radius * 2.55
        : e.isElite
          ? e.radius * 2.65
          : e.radius * 2.75;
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
        vis.hitFlash.alpha = (vis.hitFlashMs / 60) * 0.9;
      } else {
        vis.hitFlash.visible = false;
      }

      // Status Overlays (Ice Shell, Burn, Shock, Boss Shield)
      const overlayScale = (targetDiameter * 0.92) / 112;
      vis.iceOverlay.visible = e.freezeRemaining > 0;
      if (vis.iceOverlay.visible) {
        vis.iceOverlay.scale.set(overlayScale);
      }

      vis.burnOverlay.visible = e.burnRemaining > 0;
      if (vis.burnOverlay.visible) {
        const flicker = 0.88 + 0.16 * Math.sin(this.clockMs * 0.02 + e.id * 1.7);
        vis.burnOverlay.scale.set(overlayScale * flicker, overlayScale * (1.05 / flicker));
      }

      vis.shockOverlay.visible = e.shockRemaining > 0;
      if (vis.shockOverlay.visible) {
        vis.shockOverlay.scale.set(overlayScale * 1.05);
        vis.shockOverlay.rotation = this.clockMs * 0.008 + e.id;
      }

      vis.bossShieldOverlay.visible = e.shieldHp > 0;
      if (vis.bossShieldOverlay.visible) {
        const shScale = (targetDiameter * 1.24) / 208;
        vis.bossShieldOverlay.scale.set(shScale);
        vis.bossShieldOverlay.alpha = 0.65 + 0.2 * Math.sin(this.clockMs * 0.01);
      }

      // Ground Contact Shadow
      vis.shadow.visible = true;
      const shadowY = e.flying ? e.y + e.radius * 1.15 + 14 : e.y + e.radius * 0.55;
      vis.shadow.position.set(e.x, shadowY);
      const shadowW = e.radius * (e.flying ? 1.55 : 2.15) * perspScale;
      vis.shadow.width = shadowW;
      vis.shadow.height = shadowW * 0.46;
      vis.shadow.alpha = e.flying ? 0.36 : 0.65;

      // Compact HP & Shield Bar (shown when damaged or Boss/Elite)
      const showHp = e.hp < e.maxHp || e.isBoss || e.isElite || e.shieldHp > 0;
      vis.hpBg.visible = showHp;
      vis.hpFill.visible = showHp;
      vis.shieldFill.visible = showHp && e.shieldHp > 0 && e.maxShieldHp > 0;
      if (showHp) {
        const barW = e.isBoss ? 78 : e.isElite ? 44 : 28;
        const barH = e.isBoss ? 6 : 4;
        const barY = -targetDiameter * 0.72 - 6;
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

  private syncProjectiles(projectiles: readonly ProjectileSnapshot[]): void {
    const count = projectiles.length;
    while (this.projectilePool.length < count) {
      const sp = new Sprite(this.tex('proj_bullet_physical'));
      sp.anchor.set(0.5);
      sp.visible = false;
      this.projectileLayer.addChild(sp);
      this.projectilePool.push(sp);
    }

    for (let i = 0; i < count; i++) {
      const p = projectiles[i]!;
      const sp = this.projectilePool[i]!;
      const tex = this.resolveProjectileTexture(p);
      sp.texture = tex;
      sp.visible = true;
      sp.position.set(p.x, p.y);
      const angle = Number.isFinite(p.angle) ? p.angle : Math.atan2(p.vy, p.vx);
      sp.rotation = angle + Math.PI / 2;

      const scale =
        p.kind === 'wind_blade'
          ? Math.max(0.55, (p.radius * 2.2) / 76)
          : p.kind === 'thermobaric' || p.kind === 'dry_ice'
            ? 0.68
            : p.kind === 'enemy_spit' || p.kind === 'enemy_volt'
              ? Math.max(0.5, (p.radius * 2.2) / 44)
              : 0.56;
      sp.scale.set(scale);
    }

    for (let i = count; i < this.projectilePool.length; i++) {
      this.projectilePool[i]!.visible = false;
    }
  }

  private syncHazards(hazards: readonly HazardSnapshot[], dtSec: number): void {
    let groundIdx = 0;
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
        h.kind === 'blizzard_vortex' ||
        h.kind === 'fire_zone' ||
        h.kind === 'scorched_trail' ||
        h.kind === 'cryo_mist'
      ) {
        if (groundIdx >= this.groundHazardPool.length) {
          const sp = new Sprite(this.tex('haz_cyclone'));
          sp.anchor.set(0.5);
          this.groundFxLayer.addChild(sp);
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
        if (
          h.kind === 'cyclone' ||
          h.kind === 'fire_tornado' ||
          h.kind === 'blizzard_vortex'
        ) {
          sp.rotation += dtSec * 7.5;
        } else {
          sp.rotation = (h.id * 1.37) % (Math.PI * 2);
        }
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
        const vehScale = isTank ? 0.72 : 0.64;
        pair.sprite.scale.set(vehScale);
        pair.sprite.rotation = (h.angle ?? -Math.PI / 2) + Math.PI / 2;

        pair.shadow.visible = true;
        pair.shadow.position.set(h.x, h.y + 12);
        pair.shadow.width = isTank ? 110 : 88;
        pair.shadow.height = isTank ? 56 : 44;
        pair.shadow.alpha = 0.6;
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
        const frame = Math.floor(this.clockMs * 0.02) % 2;
        pair.sprite.texture = this.tex(DRONE_FRAMES[frame]!);
        pair.sprite.visible = true;
        const bob = Math.sin(this.clockMs * 0.01 + h.id) * 3.5;
        pair.sprite.position.set(h.x, h.y + bob);
        pair.sprite.scale.set(0.68);
        pair.sprite.rotation = Math.sin(this.clockMs * 0.005 + h.id) * 0.12;

        pair.shadow.visible = true;
        pair.shadow.position.set(h.x, h.y + 34);
        pair.shadow.width = 50;
        pair.shadow.height = 24;
        pair.shadow.alpha = 0.34;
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
          const beam = new Sprite(this.tex('beam_segment'));
          beam.anchor.set(0.5, 1);
          beam.blendMode = 'add';
          const capStart = new Sprite(this.tex('beam_cap'));
          capStart.anchor.set(0.5);
          capStart.blendMode = 'add';
          const capEnd = new Sprite(this.tex('beam_cap'));
          capEnd.anchor.set(0.5);
          capEnd.blendMode = 'add';
          this.additiveFxLayer.addChild(beam, capStart, capEnd);
          this.beamPool.push({ beam, capStart, capEnd });
        }
        const b = this.beamPool[beamIdx++]!;
        const isOrbital = h.kind === 'orbital_laser';
        b.beam.texture = this.tex(isOrbital ? 'beam_orbital' : 'beam_segment');
        b.beam.visible = true;
        b.capStart.visible = true;
        b.capEnd.visible = true;

        const x1 = isOrbital ? h.x : h.x;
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
        const flicker = 0.88 + 0.18 * Math.sin(this.clockMs * 0.045 + h.id);
        const beamW = (h.width ?? (isOrbital ? 90 : 28)) * 1.45 * flicker;

        b.beam.position.set(x1, y1);
        // Sprite points UP (-Y) from anchor (0.5, 1), so rotation aligns -Y to (dx, dy)
        b.beam.rotation = Math.atan2(dy, dx) + Math.PI / 2;
        b.beam.width = beamW;
        b.beam.height = len;
        b.beam.alpha = fadeAlpha * 0.95;

        const tint = isOrbital ? 0xfef08a : ELEMENT_TINT[h.element];
        b.beam.tint = isOrbital ? 0xffffff : tint;

        b.capStart.position.set(x1, y1);
        b.capStart.width = beamW * 1.1;
        b.capStart.height = beamW * 1.1;
        b.capStart.alpha = fadeAlpha * 0.85;
        b.capStart.tint = tint;

        b.capEnd.position.set(x2, y2);
        b.capEnd.width = beamW * 1.4;
        b.capEnd.height = beamW * 1.4;
        b.capEnd.alpha = fadeAlpha;
        b.capEnd.tint = tint;
      }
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
      b.beam.visible = false;
      b.capStart.visible = false;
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
  // Event Consumption (Gun, Hit, Kill, Explosion, Chain Arc, Wall, Pulse, Boss)
  // ==========================================================================

  private consumeEvents(events: readonly BattleEvent[]): void {
    for (let i = 0; i < events.length; i++) {
      const ev = events[i]!;
      switch (ev.type) {
        case 'gun_fire': {
          this.turretRecoil = ev.barrage ? 9 : 6;
          this.muzzleFlashMs = 55;
          this.muzzleFrame = (this.muzzleFrame + 1) % 2;
          this.muzzleFlashSprite.texture = this.tex(MUZZLE_FLASH_FRAMES[this.muzzleFrame]!);
          this.muzzleFlashSprite.tint =
            ev.element === 'physical' ? 0xffffff : ELEMENT_TINT[ev.element];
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
            this.spawnHitSparks(ev.x, ev.y, ev.element, ev.execute ? 6 : 3);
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
            this.addShake(8);
          }
          break;
        }
        case 'explosion': {
          this.spawnExplosionRing(ev.x, ev.y, ev.radius, ev.element);
          this.spawnBurstParticles(ev.x, ev.y, ev.element, ev.big ? 16 : 9);
          this.addShake(ev.big ? 7.5 : 4.5);
          break;
        }
        case 'chain_arc': {
          this.spawnChainArc(ev.x1, ev.y1, ev.x2, ev.y2, ev.element);
          break;
        }
        case 'wall_hit': {
          if (!ev.blocked) {
            this.wallHitFlashMs = 140;
            this.redVignetteMs = 220;
            this.addShake(ev.damage >= 50 ? 7 : 4);
          } else {
            this.spawnExplosionRing(ev.x, WALL_Y, 42, 'ice');
          }
          if (ev.reflected) {
            this.spawnChainArc(ev.x, WALL_Y, ev.x + (this.rand() - 0.5) * 40, WALL_Y - 48, 'electric');
          }
          break;
        }
        case 'emergency_pulse': {
          this.pulseWaveMs = 680;
          this.addShake(8);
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
    slot.sprite.height = Math.min(54, Math.max(26, dist * 0.28));
    slot.sprite.tint = element === 'energy' ? 0xf472b6 : 0xffffff;
    slot.sprite.alpha = 1;
    slot.sprite.visible = true;
    slot.lifeMs = 170;
    slot.maxLifeMs = 170;
    slot.swapElapsedMs = 0;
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
    const targetScale = Math.max(0.35, (radius * 2.1) / 192);
    slot.ring.position.set(x, y);
    slot.ring.tint = tint;
    slot.ring.scale.set(targetScale * 0.25);
    slot.ring.alpha = 0.95;
    slot.ring.visible = true;

    slot.glow.position.set(x, y);
    slot.glow.tint = tint;
    slot.glow.scale.set(targetScale * 0.4);
    slot.glow.alpha = 0.9;
    slot.glow.visible = true;

    slot.startScale = targetScale * 0.25;
    slot.endScale = targetScale * 1.08;
    slot.glowMaxScale = Math.max(0.45, (radius * 1.9) / 144);
    slot.lifeMs = 300;
    slot.maxLifeMs = 300;
  }

  private acquireParticle(): ActiveParticle | null {
    for (let i = 0; i < this.particlePool.length; i++) {
      if (this.particlePool[i]!.lifeMs <= 0) {
        return this.particlePool[i]!;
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
        // Ice shatter crystal fragments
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
        // Rising embers + drifting ash smoke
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
        // High-speed snapping electric/energy sparks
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
        // Physical / Wind / Ordnance splatter + dust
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
      const speed = 90 + this.rand() * 110;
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
      p.startScale = 0.45;
      p.endScale = 0.08;
      p.lifeMs = 180;
      p.maxLifeMs = 180;
      p.sprite.scale.set(0.45);
    }
  }

  private spawnBurstParticles(x: number, y: number, element: ElementType, count: number): void {
    this.spawnDeathParticles(x, y, element, element === 'ice', count >= 14);
  }

  private spawnDamageText(popup: DamagePopup): void {
    const slot = this.damageTexts[this.damageTextCursor]!;
    this.damageTextCursor = (this.damageTextCursor + 1) % DAMAGE_POOL_SIZE;

    const style = DAMAGE_STYLE_MAP[popup.kind];
    slot.active = true;
    slot.x = popup.x + (this.rand() - 0.5) * 26;
    slot.y = popup.y - 14 + (this.rand() - 0.5) * 10;
    slot.vx = (this.rand() - 0.5) * 24;
    slot.risePx = style.risePx;
    slot.lifeMs = style.lifeMs;
    slot.maxLifeMs = style.lifeMs;
    slot.baseScale = style.baseScale;
    slot.popScale = style.popScale;

    slot.text.text = popup.text;
    slot.text.tint = style.tint;
    slot.text.position.set(slot.x, slot.y);
    slot.text.scale.set(style.popScale);
    slot.text.alpha = 1;
    slot.text.visible = true;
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

  private updateRings(dtMs: number): void {
    for (let i = 0; i < this.ringPool.length; i++) {
      const r = this.ringPool[i]!;
      if (r.lifeMs <= 0) continue;
      r.lifeMs -= dtMs;
      if (r.lifeMs <= 0) {
        r.ring.visible = false;
        r.glow.visible = false;
        continue;
      }
      const progress = 1 - r.lifeMs / r.maxLifeMs;
      const easeOut = 1 - (1 - progress) * (1 - progress);
      r.ring.scale.set(r.startScale + (r.endScale - r.startScale) * easeOut);
      r.ring.alpha = Math.max(0, 1 - progress);
      r.glow.scale.set(r.glowMaxScale * (0.45 + 0.55 * easeOut));
      r.glow.alpha = Math.max(0, (1 - progress) * 0.85);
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
      p.vy += p.gravity * dtSec;
      p.vx *= dragStep;
      p.vy *= dragStep;
      p.sprite.x += p.vx * dtSec;
      p.sprite.y += p.vy * dtSec;
      p.sprite.rotation += p.vRot * dtSec;

      const progress = 1 - p.lifeMs / p.maxLifeMs;
      const scale = p.startScale + (p.endScale - p.startScale) * progress;
      p.sprite.scale.set(scale);
      p.sprite.alpha = Math.max(0, 1 - progress * progress);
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

      // Quick spring-pop during first 22% of lifetime
      const scale =
        p < 0.22
          ? d.popScale - ((d.popScale - d.baseScale) * p) / 0.22
          : d.baseScale;
      d.text.scale.set(scale);
      d.text.alpha = p > 0.68 ? Math.max(0, (1 - p) / 0.32) : 1;
    }
  }

  private updateOverlaysAndShake(dtMs: number): void {
    // Emergency Defense Pulse full-screen shockwave
    if (this.pulseWaveMs > 0) {
      this.pulseWaveMs = Math.max(0, this.pulseWaveMs - dtMs);
      const p = 1 - this.pulseWaveMs / 680;
      const ease = 1 - Math.pow(1 - p, 3);
      this.pulseWaveSprite.visible = this.pulseWaveMs > 0;
      this.pulseWaveSprite.position.set(TURRET_X, WALL_Y);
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

    // 4–8px World Container screen shake
    if (this.shakeTimeMs > 0) {
      this.shakeTimeMs = Math.max(0, this.shakeTimeMs - dtMs);
      const decay = this.shakeTimeMs / 180;
      const mag = this.shakeIntensity * decay;
      const sx = (this.rand() * 2 - 1) * mag * this.worldScale;
      const sy = (this.rand() * 2 - 1) * mag * this.worldScale;
      this.worldContainer.position.set(this.worldOffsetX + sx, this.worldOffsetY + sy);
      if (this.shakeTimeMs === 0) {
        this.shakeIntensity = 0;
        this.worldContainer.position.set(this.worldOffsetX, this.worldOffsetY);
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
