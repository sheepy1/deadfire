import { Container, Sprite, Texture } from 'pixi.js';
import type { ElementType } from '../../data';

export type DeathParticleKind = 'ember' | 'shard' | 'spark' | 'smoke';

export type DeathEmitParticleCallback = (
  kind: DeathParticleKind,
  x: number,
  y: number,
  tint: number,
) => void;

export type DeathAnimMode = 'fire' | 'ice_shatter' | 'electric' | 'physical';

export interface DeathSpawnParams {
  texture: Texture;
  x: number;
  y: number;
  scaleX: number;
  scaleY: number;
  element: ElementType;
  wasFrozen: boolean;
  isBoss: boolean;
  /** Optional lateral knockback direction in [-1, 1] for physical tumble deaths. */
  knockbackDirX?: number;
}

export const DEATH_POOL_DEFAULT_SIZE = 32;

export const DEATH_FIRE_DURATION_MS = 300;
export const DEATH_FIRE_BOSS_DURATION_MS = 420;

export const DEATH_ICE_CRACK_MS = 60;
export const DEATH_ICE_BOSS_CRACK_MS = 80;
export const DEATH_ICE_DURATION_MS = 160;
export const DEATH_ICE_BOSS_DURATION_MS = 220;

export const DEATH_ELECTRIC_STROBE_MS = 220;
export const DEATH_ELECTRIC_BOSS_STROBE_MS = 260;
export const DEATH_ELECTRIC_DURATION_MS = 270;
export const DEATH_ELECTRIC_BOSS_DURATION_MS = 340;

export const DEATH_PHYSICAL_FADE_START_MS = 280;
export const DEATH_PHYSICAL_BOSS_FADE_START_MS = 340;
export const DEATH_PHYSICAL_DURATION_MS = 420;
export const DEATH_PHYSICAL_BOSS_DURATION_MS = 520;

/** Matches BattleScene enemy body sprite anchor (0.5, 0.72) for seamless corpse handoff. */
const ENEMY_BODY_ANCHOR_X = 0.5;
const ENEMY_BODY_ANCHOR_Y = 0.72;

const MAX_PHYSICS_SUBSTEP_MS = 20;

const FIRE_EMBER_TINTS = [0xfef08a, 0xf97316, 0xfb923c] as const;
const ICE_SHARD_TINTS = [0xe0f2fe, 0x7dd3fc, 0x38bdf8] as const;
const ELECTRIC_SPARK_TINTS = [0xffffff, 0xc084fc, 0x38bdf8] as const;
const ENERGY_SPARK_TINTS = [0xffffff, 0xf472b6, 0xf9a8d4] as const;

interface DeathSlot {
  active: boolean;
  root: Container;
  body: Sprite;
  flashOverlay: Sprite;

  mode: DeathAnimMode;
  element: ElementType;
  isBoss: boolean;

  elapsedMs: number;
  durationMs: number;
  phaseSplitMs: number;

  originX: number;
  originY: number;
  baseScaleX: number;
  baseScaleY: number;

  // Deterministic per-spawn motion parameters
  phaseSeed: number;
  parity: number;
  tiltSign: number;
  driftX: number;

  // Physical parabolic tumble & bounce state
  groundX: number;
  groundY: number;
  vx: number;
  vy: number;
  hopZ: number;
  vz: number;
  gravityZ: number;
  rotation: number;
  vRot: number;
  maxRotAbs: number;
  bounceCount: number;
  squashMs: number;
  squashMaxMs: number;
  squashPeak: number;

  // Particle callback cadence state
  burstEmitted: boolean;
  shatterShardCount: number;
  emitAccumMs: number;
  emitCount: number;
}

/**
 * Classifies an enemy kill into one of the four distinct disintegration animations.
 * Priority: frozen/ice shatter > fire/explosive charring > electric/energy vaporization > physical tumble.
 */
export function resolveDeathAnimMode(
  element: ElementType,
  wasFrozen: boolean,
): DeathAnimMode {
  if (wasFrozen || element === 'ice') {
    return 'ice_shatter';
  }
  if (element === 'fire' || element === 'ordnance') {
    return 'fire';
  }
  if (element === 'electric' || element === 'energy') {
    return 'electric';
  }
  return 'physical';
}

function easeOutQuad(t: number): number {
  const k = t <= 0 ? 0 : t >= 1 ? 1 : t;
  return 1 - (1 - k) * (1 - k);
}

function easeInQuad(t: number): number {
  const k = t <= 0 ? 0 : t >= 1 ? 1 : t;
  return k * k;
}

function easeOutCubic(t: number): number {
  const k = t <= 0 ? 0 : t >= 1 ? 1 : t;
  const inv = 1 - k;
  return 1 - inv * inv * inv;
}

function lerpRgb(c0: number, c1: number, t: number): number {
  const k = t <= 0 ? 0 : t >= 1 ? 1 : t;
  const r0 = (c0 >> 16) & 0xff;
  const g0 = (c0 >> 8) & 0xff;
  const b0 = c0 & 0xff;
  const r1 = (c1 >> 16) & 0xff;
  const g1 = (c1 >> 8) & 0xff;
  const b1 = c1 & 0xff;
  const r = (r0 + (r1 - r0) * k + 0.5) | 0;
  const g = (g0 + (g1 - g0) * k + 0.5) | 0;
  const b = (b0 + (b1 - b0) * k + 0.5) | 0;
  return (r << 16) | (g << 8) | b;
}

/**
 * Zero-GC 32-slot object pool playing 4 distinct elemental enemy death disintegration animations:
 * - `fire` / `ordnance`: white-orange scorch flash -> micro hop -> Y-axis charred vapor stretch + rising embers
 * - `wasFrozen` / `ice`: crystal-blue flash -> 60ms micro-tremor crack -> explosive shatter + 12-16 flying ice shards
 * - `electric` / `energy`: 220ms high-voltage violet-white strobe & lateral spasm -> instant vaporization + arc sparks
 * - `physical` / `wind`: knockback tumble arc with gravity, spin, ground bounce squash, and fade-out after 280ms
 */
export class DeathAnimPool {
  readonly container: Container;

  private readonly slots: DeathSlot[];
  private nextCursor = 0;
  private _activeCount = 0;
  private destroyed = false;
  private rngState = 0x5f3759df;

  constructor(poolSize: number = DEATH_POOL_DEFAULT_SIZE) {
    const capacity = Math.max(1, Math.floor(Number.isFinite(poolSize) ? poolSize : DEATH_POOL_DEFAULT_SIZE));
    this.container = new Container();
    this.container.label = 'DeathAnimPool';
    this.slots = new Array<DeathSlot>(capacity);

    for (let i = 0; i < capacity; i++) {
      const root = new Container();
      root.visible = false;

      const body = new Sprite(Texture.EMPTY);
      body.anchor.set(ENEMY_BODY_ANCHOR_X, ENEMY_BODY_ANCHOR_Y);

      const flashOverlay = new Sprite(Texture.EMPTY);
      flashOverlay.anchor.set(ENEMY_BODY_ANCHOR_X, ENEMY_BODY_ANCHOR_Y);
      flashOverlay.blendMode = 'add';
      flashOverlay.visible = false;

      root.addChild(body, flashOverlay);
      this.container.addChild(root);

      this.slots[i] = {
        active: false,
        root,
        body,
        flashOverlay,
        mode: 'physical',
        element: 'physical',
        isBoss: false,
        elapsedMs: 0,
        durationMs: DEATH_PHYSICAL_DURATION_MS,
        phaseSplitMs: DEATH_PHYSICAL_FADE_START_MS,
        originX: 0,
        originY: 0,
        baseScaleX: 1,
        baseScaleY: 1,
        phaseSeed: 0,
        parity: 0,
        tiltSign: 1,
        driftX: 0,
        groundX: 0,
        groundY: 0,
        vx: 0,
        vy: 0,
        hopZ: 0,
        vz: 0,
        gravityZ: 2600,
        rotation: 0,
        vRot: 0,
        maxRotAbs: 1.8,
        bounceCount: 0,
        squashMs: 0,
        squashMaxMs: 1,
        squashPeak: 0,
        burstEmitted: false,
        shatterShardCount: 14,
        emitAccumMs: 0,
        emitCount: 0,
      };
    }
  }

  get activeCount(): number {
    return this._activeCount;
  }

  get capacity(): number {
    return this.slots.length;
  }

  spawn(params: DeathSpawnParams): void {
    if (this.destroyed || !params.texture) return;

    const slot = this.acquireSlot();
    const mode = resolveDeathAnimMode(params.element, params.wasFrozen);
    const isBoss = params.isBoss;

    slot.mode = mode;
    slot.element = params.element;
    slot.isBoss = isBoss;
    slot.elapsedMs = 0;
    slot.originX = params.x;
    slot.originY = params.y;
    slot.baseScaleX = params.scaleX;
    slot.baseScaleY = params.scaleY;

    slot.phaseSeed = this.nextFloat() * Math.PI * 2;
    slot.parity = this.nextUint32() & 1;
    slot.tiltSign = slot.parity === 0 ? 1 : -1;
    slot.driftX = (this.nextFloat() - 0.5) * (isBoss ? 22 : 16);

    slot.groundX = params.x;
    slot.groundY = params.y;
    slot.hopZ = 0;
    slot.rotation = 0;
    slot.bounceCount = 0;
    slot.squashMs = 0;
    slot.squashMaxMs = 1;
    slot.squashPeak = 0;

    slot.burstEmitted = false;
    slot.emitAccumMs = 0;
    slot.emitCount = 0;
    slot.shatterShardCount = 12 + (this.nextUint32() % 5); // strictly 12..16 for normal enemies

    slot.body.texture = params.texture;
    slot.body.alpha = 1;
    slot.flashOverlay.texture = params.texture;
    slot.root.position.set(params.x, params.y);
    slot.root.rotation = 0;
    slot.root.scale.set(params.scaleX, params.scaleY);
    slot.root.visible = true;

    switch (mode) {
      case 'fire': {
        slot.durationMs = isBoss ? DEATH_FIRE_BOSS_DURATION_MS : DEATH_FIRE_DURATION_MS;
        slot.phaseSplitMs = isBoss ? 95 : 70;
        slot.body.tint = 0xfff7ed;
        slot.flashOverlay.visible = true;
        slot.flashOverlay.tint = 0xffedd5;
        slot.flashOverlay.alpha = 0.95;
        break;
      }
      case 'ice_shatter': {
        slot.phaseSplitMs = isBoss ? DEATH_ICE_BOSS_CRACK_MS : DEATH_ICE_CRACK_MS;
        slot.durationMs = isBoss ? DEATH_ICE_BOSS_DURATION_MS : DEATH_ICE_DURATION_MS;
        slot.body.tint = 0x7dd3fc;
        slot.flashOverlay.visible = true;
        slot.flashOverlay.tint = 0xe0f2fe;
        slot.flashOverlay.alpha = 0.95;
        break;
      }
      case 'electric': {
        slot.phaseSplitMs = isBoss ? DEATH_ELECTRIC_BOSS_STROBE_MS : DEATH_ELECTRIC_STROBE_MS;
        slot.durationMs = isBoss ? DEATH_ELECTRIC_BOSS_DURATION_MS : DEATH_ELECTRIC_DURATION_MS;
        slot.body.tint = 0xffffff;
        slot.flashOverlay.visible = true;
        slot.flashOverlay.tint = params.element === 'energy' ? 0xf5d0fe : 0xf5f3ff;
        slot.flashOverlay.alpha = 0.96;
        break;
      }
      case 'physical': {
        slot.phaseSplitMs = isBoss
          ? DEATH_PHYSICAL_BOSS_FADE_START_MS
          : DEATH_PHYSICAL_FADE_START_MS;
        slot.durationMs = isBoss ? DEATH_PHYSICAL_BOSS_DURATION_MS : DEATH_PHYSICAL_DURATION_MS;

        let dirX: number;
        if (
          params.knockbackDirX !== undefined &&
          Number.isFinite(params.knockbackDirX) &&
          Math.abs(params.knockbackDirX) > 1e-3
        ) {
          dirX = Math.max(-1, Math.min(1, params.knockbackDirX));
        } else {
          dirX = slot.tiltSign * (0.38 + this.nextFloat() * 0.56);
        }

        const speedScale = isBoss ? 0.68 : 1.0;
        slot.vx = dirX * (82 + this.nextFloat() * 48) * speedScale;
        slot.vy = -(110 + this.nextFloat() * 58) * speedScale;
        slot.vz = (275 + this.nextFloat() * 45) * (isBoss ? 0.78 : 1.0);
        slot.gravityZ = isBoss ? 2250 : 2600;
        const rotSign = dirX >= 0 ? 1 : -1;
        slot.vRot = rotSign * (7.4 + this.nextFloat() * 3.0) * (isBoss ? 0.62 : 1.0);
        slot.maxRotAbs = 1.48 + this.nextFloat() * 0.62;

        slot.body.tint = 0xffffff;
        slot.flashOverlay.visible = true;
        slot.flashOverlay.tint = 0xfef08a;
        slot.flashOverlay.alpha = 0.65;
        break;
      }
    }
  }

  update(dtMs: number, onEmitParticle?: DeathEmitParticleCallback): void {
    if (this.destroyed || this._activeCount === 0) return;
    if (!Number.isFinite(dtMs) || dtMs <= 0) return;

    const len = this.slots.length;
    for (let i = 0; i < len; i++) {
      const slot = this.slots[i]!;
      if (!slot.active) continue;

      slot.elapsedMs += dtMs;

      switch (slot.mode) {
        case 'fire':
          this.updateFireSlot(slot, dtMs, onEmitParticle);
          break;
        case 'ice_shatter':
          this.updateIceShatterSlot(slot, onEmitParticle);
          break;
        case 'electric':
          this.updateElectricSlot(slot, dtMs, onEmitParticle);
          break;
        case 'physical':
          this.updatePhysicalSlot(slot, dtMs, onEmitParticle);
          break;
      }

      if (slot.elapsedMs >= slot.durationMs) {
        this.releaseSlot(slot);
      }
    }
  }

  clear(): void {
    const len = this.slots.length;
    for (let i = 0; i < len; i++) {
      const slot = this.slots[i]!;
      if (slot.active) {
        this.releaseSlot(slot);
      }
    }
    this.nextCursor = 0;
    this._activeCount = 0;
  }

  destroy(): void {
    if (this.destroyed) return;
    this.clear();
    this.destroyed = true;
    this.container.destroy({
      children: true,
      texture: false,
      textureSource: false,
    });
  }

  // ==========================================================================
  // Per-Mode Zero-GC Animation Evaluators
  // ==========================================================================

  private updateFireSlot(
    slot: DeathSlot,
    dtMs: number,
    onEmitParticle?: DeathEmitParticleCallback,
  ): void {
    const u = Math.min(1, slot.elapsedMs / slot.durationMs);
    const hopT = Math.min(1, slot.elapsedMs / slot.phaseSplitMs);

    // Micro backward-upward hop followed by rising thermal plume
    const hopY = -Math.sin(hopT * Math.PI * 0.65) * (slot.isBoss ? 22 : 14);
    const riseY = -easeInQuad(u) * (slot.isBoss ? 54 : 38);
    const shimmerX =
      Math.sin(slot.elapsedMs * 0.036 + slot.phaseSeed) * (2.4 + 3.2 * u);

    const curX = slot.originX + slot.driftX * u + shimmerX;
    const curY = slot.originY + hopY + riseY;

    // Stretch vertically & narrow horizontally as charred ash vaporizes upward
    let sx: number;
    let sy: number;
    if (u < 0.2) {
      const p = u / 0.2;
      sx = 1 + 0.08 * p;
      sy = 0.95 + 0.12 * p;
    } else {
      const p = easeOutQuad((u - 0.2) / 0.8);
      sx = 1.08 - 0.66 * p;
      sy = 1.07 + 0.83 * p;
    }

    slot.root.position.set(curX, curY);
    slot.root.rotation = slot.tiltSign * 0.14 * easeOutQuad(u);
    slot.root.scale.set(slot.baseScaleX * sx, slot.baseScaleY * sy);

    // Charring color ramp: blinding white-gold -> vivid orange -> ember red -> charcoal ash
    if (u < 0.22) {
      slot.body.tint = lerpRgb(0xfff7ed, 0xf97316, u / 0.22);
    } else if (u < 0.6) {
      slot.body.tint = lerpRgb(0xf97316, 0x7c2d12, (u - 0.22) / 0.38);
    } else {
      slot.body.tint = lerpRgb(0x7c2d12, 0x1c1917, (u - 0.6) / 0.4);
    }

    if (u < 0.55) {
      const ft = u / 0.55;
      slot.flashOverlay.visible = true;
      slot.flashOverlay.tint = lerpRgb(0xffedd5, 0xf97316, ft);
      slot.flashOverlay.alpha = 0.95 * (1 - ft) * (1 - ft);
    } else {
      slot.flashOverlay.visible = false;
    }

    if (u < 0.24) {
      slot.body.alpha = 1;
    } else {
      const fadeT = (u - 0.24) / 0.76;
      slot.body.alpha = 1 - fadeT * fadeT;
    }

    if (!onEmitParticle) return;

    const spreadX = slot.isBoss ? 28 : 16;
    const bodySpanY = slot.isBoss ? 48 : 28;

    // Initial ignition spark burst on the first update step
    if (!slot.burstEmitted) {
      slot.burstEmitted = true;
      const initCount = slot.isBoss ? 4 : 2;
      for (let k = 0; k < initCount; k++) {
        const px = curX + (this.nextFloat() - 0.5) * spreadX;
        const py = curY - this.nextFloat() * bodySpanY;
        const tint = FIRE_EMBER_TINTS[(slot.emitCount++) % FIRE_EMBER_TINTS.length]!;
        onEmitParticle('ember', px, py, tint);
      }
    }

    // Continuous rising ember & charred ash smoke requests across the vaporization lifespan
    const intervalMs = slot.isBoss ? 16 : 28;
    slot.emitAccumMs += dtMs;
    let emittedThisStep = 0;
    while (slot.emitAccumMs >= intervalMs && emittedThisStep < 4) {
      slot.emitAccumMs -= intervalMs;
      emittedThisStep++;
      slot.emitCount++;

      const px = curX + (this.nextFloat() - 0.5) * spreadX * (1.1 - 0.5 * u);
      const py = curY - this.nextFloat() * bodySpanY * sy;
      const emberTint = FIRE_EMBER_TINTS[slot.emitCount % FIRE_EMBER_TINTS.length]!;
      onEmitParticle('ember', px, py, emberTint);

      if (slot.emitCount % 3 === 0) {
        onEmitParticle('smoke', px, py - 6, 0x44403c);
      }
    }
  }

  private updateIceShatterSlot(
    slot: DeathSlot,
    onEmitParticle?: DeathEmitParticleCallback,
  ): void {
    const crackMs = slot.phaseSplitMs;

    if (slot.elapsedMs < crackMs) {
      const p = slot.elapsedMs / crackMs;
      const amp = (slot.isBoss ? 5.5 : 3.5) + p * (slot.isBoss ? 4.5 : 3.0);
      const sign = Math.sin(slot.elapsedMs * 0.42 + slot.phaseSeed) >= 0 ? 1 : -1;
      const jitterY = Math.cos(slot.elapsedMs * 0.55 + slot.phaseSeed) * 1.6;
      const pressureScale = 0.98 + 0.08 * p;

      slot.root.position.set(slot.originX + sign * amp, slot.originY + jitterY);
      slot.root.rotation = sign * 0.04 * (0.5 + p);
      slot.root.scale.set(
        slot.baseScaleX * pressureScale,
        slot.baseScaleY * pressureScale,
      );

      slot.body.tint = lerpRgb(0x7dd3fc, 0xe0f2fe, p);
      slot.body.alpha = 1;
      slot.flashOverlay.visible = true;
      slot.flashOverlay.tint = 0xe0f2fe;
      slot.flashOverlay.alpha = 0.72 + 0.26 * Math.abs(Math.sin(slot.elapsedMs * 0.28));
      return;
    }

    // Crossed crack threshold: fire one-shot 12-16 flying ice crystal shard burst
    if (!slot.burstEmitted) {
      slot.burstEmitted = true;
      if (onEmitParticle) {
        const shardCount = slot.isBoss ? 22 : slot.shatterShardCount;
        const radius = slot.isBoss ? 34 : 18;
        const centerY = slot.originY - (slot.isBoss ? 26 : 16);

        for (let k = 0; k < shardCount; k++) {
          const angle = (k / shardCount) * Math.PI * 2 + (this.nextFloat() - 0.5) * 0.35;
          const dist = radius * (0.35 + this.nextFloat() * 0.85);
          const px = slot.originX + Math.cos(angle) * dist;
          const py = centerY + Math.sin(angle) * dist;
          const tint = ICE_SHARD_TINTS[k % ICE_SHARD_TINTS.length]!;
          onEmitParticle('shard', px, py, tint);
        }

        // Subtle cold sublimation mist at shatter core
        onEmitParticle('smoke', slot.originX - 5, centerY, 0xbae6fd);
        onEmitParticle('smoke', slot.originX + 5, centerY - 4, 0xe0f2fe);
      }
    }

    // Sudden outward crystal expansion & translucent shatter fade
    const shatterSpan = Math.max(1, slot.durationMs - crackMs);
    const p = Math.min(1, (slot.elapsedMs - crackMs) / shatterSpan);
    const expand = 1.06 + 0.54 * easeOutCubic(p);

    slot.root.position.set(slot.originX, slot.originY - 6 * p);
    slot.root.rotation = 0;
    slot.root.scale.set(slot.baseScaleX * expand, slot.baseScaleY * expand);

    slot.body.tint = 0xbae6fd;
    slot.body.alpha = (1 - p) * (1 - p) * 0.85;

    if (p < 0.65) {
      slot.flashOverlay.visible = true;
      slot.flashOverlay.tint = 0xffffff;
      slot.flashOverlay.alpha = 1 - p / 0.65;
    } else {
      slot.flashOverlay.visible = false;
    }
  }

  private updateElectricSlot(
    slot: DeathSlot,
    dtMs: number,
    onEmitParticle?: DeathEmitParticleCallback,
  ): void {
    const strobeMs = slot.phaseSplitMs;
    const isEnergy = slot.element === 'energy';
    const sparkPalette = isEnergy ? ENERGY_SPARK_TINTS : ELECTRIC_SPARK_TINTS;

    if (slot.elapsedMs < strobeMs) {
      const p = slot.elapsedMs / strobeMs;
      const strobeStep = Math.floor(slot.elapsedMs / 24);
      const isWhiteFrame = (strobeStep & 1) === 0;
      const jitterDir = ((Math.floor(slot.elapsedMs / 16) + slot.parity) & 1) === 0 ? 1 : -1;
      const jitterMag = (slot.isBoss ? 8.5 : 6.0) + p * 3.5;

      const curX = slot.originX + jitterDir * jitterMag;
      const curY = slot.originY + ((strobeStep & 2) !== 0 ? -1.5 : 1.5);

      slot.root.position.set(curX, curY);
      slot.root.rotation = jitterDir * (0.05 + 0.04 * p);
      slot.root.scale.set(
        slot.baseScaleX * (isWhiteFrame ? 1.06 : 0.94),
        slot.baseScaleY * (isWhiteFrame ? 0.95 : 1.06),
      );

      slot.body.alpha = 1;
      slot.flashOverlay.visible = true;
      if (isWhiteFrame) {
        slot.body.tint = 0xffffff;
        slot.flashOverlay.tint = 0xffffff;
        slot.flashOverlay.alpha = 0.96;
      } else {
        slot.body.tint = isEnergy ? 0xf472b6 : 0xc084fc;
        slot.flashOverlay.tint = isEnergy ? 0xf9a8d4 : 0xa855f7;
        slot.flashOverlay.alpha = 0.72;
      }

      if (onEmitParticle) {
        const intervalMs = slot.isBoss ? 28 : 44;
        slot.emitAccumMs += dtMs;
        let emitted = 0;
        while (slot.emitAccumMs >= intervalMs && emitted < 3) {
          slot.emitAccumMs -= intervalMs;
          emitted++;
          const idx = slot.emitCount++;
          const px = curX + (this.nextFloat() - 0.5) * (slot.isBoss ? 34 : 20);
          const py = curY - this.nextFloat() * (slot.isBoss ? 44 : 26);
          onEmitParticle('spark', px, py, sparkPalette[idx % sparkPalette.length]!);
        }
      }
      return;
    }

    // Instant vaporization + high-voltage arc burst
    if (!slot.burstEmitted) {
      slot.burstEmitted = true;
      if (onEmitParticle) {
        const sparkCount = slot.isBoss ? 18 : 10;
        const radius = slot.isBoss ? 36 : 20;
        const centerY = slot.originY - (slot.isBoss ? 26 : 16);

        for (let k = 0; k < sparkCount; k++) {
          const angle = (k / sparkCount) * Math.PI * 2 + (this.nextFloat() - 0.5) * 0.4;
          const dist = radius * (0.3 + this.nextFloat() * 0.9);
          const px = slot.originX + Math.cos(angle) * dist;
          const py = centerY + Math.sin(angle) * dist;
          onEmitParticle('spark', px, py, sparkPalette[k % sparkPalette.length]!);
        }

        const smokeCount = slot.isBoss ? 3 : 1;
        for (let s = 0; s < smokeCount; s++) {
          onEmitParticle(
            'smoke',
            slot.originX + (this.nextFloat() - 0.5) * 14,
            centerY,
            isEnergy ? 0x86198f : 0x6b21a8,
          );
        }
      }
    }

    const vapSpan = Math.max(1, slot.durationMs - strobeMs);
    const p = Math.min(1, (slot.elapsedMs - strobeMs) / vapSpan);
    const eased = easeOutQuad(p);
    const sx = 1.08 * (1 - 0.78 * eased);
    const sy = 1.05 + 0.45 * eased;

    slot.root.position.set(slot.originX, slot.originY - 10 * p);
    slot.root.rotation = 0;
    slot.root.scale.set(slot.baseScaleX * sx, slot.baseScaleY * sy);

    slot.body.tint = 0xffffff;
    slot.body.alpha = (1 - p) * (1 - p);
    slot.flashOverlay.visible = true;
    slot.flashOverlay.tint = isEnergy ? 0xf9a8d4 : 0xe9d5ff;
    slot.flashOverlay.alpha = 1 - p;
  }

  private updatePhysicalSlot(
    slot: DeathSlot,
    dtMs: number,
    onEmitParticle?: DeathEmitParticleCallback,
  ): void {
    // Sub-step parabolic physics so gravity & ground bounce stay consistent at any dtMs
    let remainingMs = dtMs;
    while (remainingMs > 0) {
      const stepMs = remainingMs > MAX_PHYSICS_SUBSTEP_MS ? MAX_PHYSICS_SUBSTEP_MS : remainingMs;
      remainingMs -= stepMs;
      const stepSec = stepMs * 0.001;

      slot.groundX += slot.vx * stepSec;
      slot.groundY += slot.vy * stepSec;

      if (slot.hopZ > 0 || slot.vz > 0) {
        slot.vz -= slot.gravityZ * stepSec;
        slot.hopZ += slot.vz * stepSec;

        // Gentle air drag
        const airDrag = Math.pow(0.985, stepMs / 16.6667);
        slot.vx *= airDrag;
        slot.vy *= airDrag;

        if (slot.hopZ <= 0) {
          slot.hopZ = 0;
          if (slot.vz < -45) {
            // Ground impact rebound & squash
            slot.vz = -slot.vz * 0.34;
            slot.vx *= 0.48;
            slot.vy *= 0.48;
            slot.vRot *= 0.35;
            slot.bounceCount++;

            slot.squashMs = slot.bounceCount === 1 ? 95 : 55;
            slot.squashMaxMs = slot.squashMs;
            slot.squashPeak = slot.bounceCount === 1 ? 0.28 : 0.14;

            if (slot.bounceCount === 1 && !slot.burstEmitted) {
              slot.burstEmitted = true;
              if (onEmitParticle) {
                const dustCount = slot.isBoss ? 5 : 2;
                for (let k = 0; k < dustCount; k++) {
                  const px = slot.groundX + (this.nextFloat() - 0.5) * (slot.isBoss ? 32 : 16);
                  const py = slot.groundY + (this.nextFloat() - 0.5) * 6;
                  onEmitParticle('smoke', px, py, k % 2 === 0 ? 0x78716c : 0xa8a29e);
                }
              }
            }
          } else {
            slot.vz = 0;
          }
        }
      } else {
        // Ground friction slide deceleration
        const groundDrag = Math.pow(0.84, stepMs / 16.6667);
        slot.vx *= groundDrag;
        slot.vy *= groundDrag;
      }

      // Knockback flip rotation capped to fallen angle
      if (slot.vRot !== 0) {
        slot.rotation += slot.vRot * stepSec;
        if (Math.abs(slot.rotation) >= slot.maxRotAbs) {
          slot.rotation = slot.rotation > 0 ? slot.maxRotAbs : -slot.maxRotAbs;
          slot.vRot = 0;
        }
      }

      if (slot.squashMs > 0) {
        slot.squashMs = Math.max(0, slot.squashMs - stepMs);
      }
    }

    // Apply squash-and-stretch transform
    let sx = 1;
    let sy = 1;
    if (slot.squashMs > 0) {
      const sq = Math.sin((slot.squashMs / slot.squashMaxMs) * Math.PI) * slot.squashPeak;
      sx = 1 + sq;
      sy = 1 - sq * 0.95;
    } else if (slot.hopZ > 4) {
      sx = 0.96;
      sy = 1.05;
    } else if (slot.bounceCount > 0) {
      sx = 1.04;
      sy = 0.92;
    }

    slot.root.position.set(slot.groundX, slot.groundY - slot.hopZ);
    slot.root.rotation = slot.rotation;
    slot.root.scale.set(slot.baseScaleX * sx, slot.baseScaleY * sy);

    // Brief hit impact flash on the first 45ms
    if (slot.elapsedMs < 45) {
      slot.flashOverlay.visible = true;
      slot.flashOverlay.tint = 0xfef08a;
      slot.flashOverlay.alpha = 0.65 * (1 - slot.elapsedMs / 45);
    } else {
      slot.flashOverlay.visible = false;
    }

    const fadeStartMs = slot.phaseSplitMs;
    slot.body.tint = lerpRgb(0xffffff, 0x9ca3af, Math.min(1, slot.elapsedMs / fadeStartMs));

    if (slot.elapsedMs <= fadeStartMs) {
      slot.body.alpha = 1;
    } else {
      const fadeSpan = Math.max(1, slot.durationMs - fadeStartMs);
      const fadeT = Math.min(1, (slot.elapsedMs - fadeStartMs) / fadeSpan);
      slot.body.alpha = 1 - fadeT * fadeT;
    }
  }

  // ==========================================================================
  // Pool Slot Management & Deterministic Zero-GC PRNG
  // ==========================================================================

  private acquireSlot(): DeathSlot {
    const len = this.slots.length;
    for (let offset = 0; offset < len; offset++) {
      const idx = (this.nextCursor + offset) % len;
      const candidate = this.slots[idx]!;
      if (!candidate.active) {
        candidate.active = true;
        this.nextCursor = (idx + 1) % len;
        this._activeCount++;
        return candidate;
      }
    }

    // Pool full: circular ring-buffer steal at nextCursor without allocating
    const stolenIdx = this.nextCursor;
    this.nextCursor = (stolenIdx + 1) % len;
    const stolen = this.slots[stolenIdx]!;
    stolen.active = true;
    return stolen;
  }

  private releaseSlot(slot: DeathSlot): void {
    if (!slot.active) return;
    slot.active = false;
    slot.root.visible = false;
    slot.body.texture = Texture.EMPTY;
    slot.flashOverlay.texture = Texture.EMPTY;
    slot.flashOverlay.visible = false;
    this._activeCount = Math.max(0, this._activeCount - 1);
  }

  private nextUint32(): number {
    let x = this.rngState | 0;
    x ^= x << 13;
    x ^= x >>> 17;
    x ^= x << 5;
    this.rngState = x;
    return x >>> 0;
  }

  private nextFloat(): number {
    return this.nextUint32() / 0x100000000;
  }
}
