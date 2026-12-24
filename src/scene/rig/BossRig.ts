import type { Container, Sprite, Texture } from 'pixi.js';
import type { BossId } from '../../data';
import { SkeletalRig, type BoneRuntimeView, type SlotRuntimeView } from './SkeletalRig';
import {
  type AnimationClip,
  type BoneDef,
  type CharacterRigHandle,
  type MutableVec2,
  type SlotDef,
  type TextureLookup,
  type TrackIndex,
  type Vec2,
  DEFAULT_BONE_POSE,
  resolveTexture,
} from './types';

export const BOSS_ENRAGE_HP_THRESHOLD = 0.5;
export const BOSS_SLAM_TELEGRAPH_MS = 200;
export const BOSS_SLAM_STRIKE_MS = 320;
export const BOSS_SLAM_DURATION_MS = 520;

export type BossMotionPhase = 'idle' | 'telegraph' | 'slam' | 'rebound';

/**
 * Zero-allocation output motion state evaluated each frame by `BossRig`.
 * Can either drive `BossRig`'s own Pixi `root` container OR be overlaid onto
 * `BattleScene`'s pooled `EnemyVisual` sprites directly.
 */
export interface BossMotionState {
  offsetX: number;
  offsetY: number;
  rotation: number;
  scaleX: number;
  scaleY: number;
  /** Blended body tint (0xffffff calm -> crimson rage tint at <= 50% HP). */
  tint: number;
  /** Additive crimson rage glow alpha (0 calm, pulsing 0.28..0.72 when enraged). */
  enrageGlowAlpha: number;
  /** Smooth 0..1 enrage blend factor. */
  enrageBlend: number;
  isEnraged: boolean;
  isSlamming: boolean;
  phase: BossMotionPhase;
}

export interface BossRigOptions {
  readonly bossId?: BossId;
  readonly textures?: TextureLookup;
  readonly enrageThreshold?: number;
}

interface BossArchetypeProfile {
  readonly baseClip: string;
  readonly tempoMult: number;
  readonly rageJitterAmp: number;
  readonly rageTint: number;
}

const BOSS_PROFILES: Readonly<Record<BossId, BossArchetypeProfile>> = {
  boss_bulldozer: {
    baseClip: 'stomp_heavy',
    tempoMult: 1.0,
    rageJitterAmp: 3.2,
    rageTint: 0xff6b57,
  },
  boss_volt_queen: {
    baseClip: 'hover_queen',
    tempoMult: 1.18,
    rageJitterAmp: 2.6,
    rageTint: 0xf472b6,
  },
  boss_cryo_titan: {
    baseClip: 'stomp_heavy',
    tempoMult: 0.86,
    rageJitterAmp: 2.9,
    rageTint: 0xff7b72,
  },
  boss_meltdown: {
    baseClip: 'throb_meltdown',
    tempoMult: 1.08,
    rageJitterAmp: 3.8,
    rageTint: 0xff453a,
  },
};

const BOSS_BONES: readonly BoneDef[] = [
  { name: 'root', parent: null, basePose: DEFAULT_BONE_POSE, zIndex: 0 },
  { name: 'base', parent: 'root', basePose: DEFAULT_BONE_POSE, zIndex: 10 },
  { name: 'body', parent: 'base', basePose: DEFAULT_BONE_POSE, zIndex: 20 },
  { name: 'aura', parent: 'root', basePose: DEFAULT_BONE_POSE, zIndex: 5 },
  { name: 'enrage_glow', parent: 'body', basePose: DEFAULT_BONE_POSE, zIndex: 30 },
];

const BOSS_SLOTS: readonly SlotDef[] = [
  {
    name: 'aura',
    bone: 'aura',
    attachmentKey: 'fx_glow_soft',
    zIndex: 5,
    blendMode: 'add',
    tint: 0xdc2626,
    alpha: 0,
  },
  {
    name: 'body',
    bone: 'body',
    attachmentKey: null,
    zIndex: 20,
    anchor: { x: 0.5, y: 0.72 },
  },
  {
    name: 'enrage_glow',
    bone: 'enrage_glow',
    attachmentKey: 'fx_glow_soft',
    zIndex: 30,
    blendMode: 'add',
    tint: 0xff3b30,
    alpha: 0,
  },
];

const BOSS_CLIPS: readonly AnimationClip[] = [
  {
    // Heavy armored stomp + towering breath cadence
    name: 'stomp_heavy',
    durationMs: 1200,
    blendMode: 'replace',
    timelines: [
      {
        bone: 'body',
        keyframes: [
          { timeMs: 0, y: 0, rotation: -0.025, scaleX: 1.04, scaleY: 0.96, ease: 'easeOut' },
          { timeMs: 280, y: -5.5, rotation: 0.012, scaleX: 0.97, scaleY: 1.045, ease: 'easeIn' },
          { timeMs: 600, y: 1.5, rotation: 0.028, scaleX: 1.055, scaleY: 0.945, ease: 'easeOut' },
          { timeMs: 880, y: -5.0, rotation: -0.012, scaleX: 0.975, scaleY: 1.04, ease: 'easeIn' },
          { timeMs: 1200, y: 0, rotation: -0.025, scaleX: 1.04, scaleY: 0.96 },
        ],
      },
    ],
  },
  {
    // Electromagnetic buoyant hover for Volt Queen
    name: 'hover_queen',
    durationMs: 1040,
    blendMode: 'replace',
    timelines: [
      {
        bone: 'body',
        keyframes: [
          { timeMs: 0, y: -2, rotation: -0.032, scaleX: 1.01, scaleY: 0.99, ease: 'easeInOut' },
          { timeMs: 520, y: -9, rotation: 0.032, scaleX: 0.98, scaleY: 1.035, ease: 'easeInOut' },
          { timeMs: 1040, y: -2, rotation: -0.032, scaleX: 1.01, scaleY: 0.99 },
        ],
      },
    ],
  },
  {
    // Magma core expansion & heavy dread throb for Meltdown
    name: 'throb_meltdown',
    durationMs: 1120,
    blendMode: 'replace',
    timelines: [
      {
        bone: 'body',
        keyframes: [
          { timeMs: 0, y: 0, rotation: -0.018, scaleX: 1.05, scaleY: 0.95, ease: 'easeOut' },
          { timeMs: 420, y: -4.5, rotation: 0.018, scaleX: 1.06, scaleY: 1.06, ease: 'easeInOut' },
          { timeMs: 780, y: 2.0, rotation: 0.022, scaleX: 1.08, scaleY: 0.93, ease: 'easeOut' },
          { timeMs: 1120, y: 0, rotation: -0.018, scaleX: 1.05, scaleY: 0.95 },
        ],
      },
    ],
  },
  {
    // Boss attack animation: telegraph crouch (0..200ms) -> slam impact (200..320ms) -> elastic rebound (320..520ms)
    name: 'slam',
    durationMs: BOSS_SLAM_DURATION_MS,
    blendMode: 'additive',
    fadeOutMs: 70,
    timelines: [
      {
        bone: 'body',
        keyframes: [
          { timeMs: 0, y: 0, rotation: 0, scaleX: 1, scaleY: 1, ease: 'easeInOut' },
          { timeMs: BOSS_SLAM_TELEGRAPH_MS, y: 10, rotation: -0.075, scaleX: 1.16, scaleY: 0.80, ease: 'easeOut' },
          { timeMs: 255, y: -14, rotation: 0.045, scaleX: 0.88, scaleY: 1.18, ease: 'easeIn' },
          { timeMs: BOSS_SLAM_STRIKE_MS, y: 14, rotation: 0.06, scaleX: 1.24, scaleY: 0.76, ease: 'easeOut' },
          { timeMs: 425, y: -3.2, rotation: -0.015, scaleX: 0.96, scaleY: 1.05, ease: 'easeInOut' },
          { timeMs: BOSS_SLAM_DURATION_MS, y: 0, rotation: 0, scaleX: 1, scaleY: 1 },
        ],
      },
    ],
  },
  {
    // Crisp impact flinch on Track 1 when struck by heavy skills
    name: 'hit',
    durationMs: 140,
    blendMode: 'additive',
    fadeOutMs: 40,
    timelines: [
      {
        bone: 'body',
        keyframes: [
          { timeMs: 0, y: 0, scaleX: 1, scaleY: 1, ease: 'easeOut' },
          { timeMs: 45, y: -3.5, scaleX: 1.09, scaleY: 0.91, ease: 'easeInOut' },
          { timeMs: 140, y: 0, scaleX: 1, scaleY: 1 },
        ],
      },
    ],
  },
];

function clamp(v: number, min: number, max: number): number {
  return v < min ? min : v > max ? max : v;
}

function lerpRgb(fromRgb: number, toRgb: number, t: number): number {
  const k = clamp(t, 0, 1);
  const r1 = (fromRgb >>> 16) & 0xff;
  const g1 = (fromRgb >>> 8) & 0xff;
  const b1 = fromRgb & 0xff;
  const r2 = (toRgb >>> 16) & 0xff;
  const g2 = (toRgb >>> 8) & 0xff;
  const b2 = toRgb & 0xff;
  const r = Math.round(r1 + (r2 - r1) * k);
  const g = Math.round(g1 + (g2 - g1) * k);
  const b = Math.round(b1 + (b2 - b1) * k);
  return (r << 16) | (g << 8) | b;
}

/**
 * Multi-layer skeletal performance controller for all 4 Deadfire Bosses.
 *
 * Capabilities (zero per-frame heap allocation):
 * - Breathing heavy stomp / hover / magma-throb base cycle (Track 0).
 * - Automatic half-HP (`<= 50%`) enraged micro-tremor & pulsing crimson glow.
 * - Telegraph crouch -> high-impact slam -> elastic rebound attack cycle (Track 1).
 * - Usable both as a standalone `CharacterRigHandle` AND as a zero-GC motion overlay on `BattleScene`'s `EnemyVisual`.
 */
export class BossRig implements CharacterRigHandle {
  readonly id = 'boss_rig';
  readonly backend = 'native' as const;
  readonly skeletalRig: SkeletalRig;

  private textures: TextureLookup | undefined;
  private currentBossId: BossId;
  private enrageThreshold: number;
  private clockMs = 0;
  private hpRatio = 1;
  private manualEnraged: boolean | null = null;
  private enrageBlend = 0;

  // Pre-allocated zero-GC motion output struct
  private readonly motion: BossMotionState = {
    offsetX: 0,
    offsetY: 0,
    rotation: 0,
    scaleX: 1,
    scaleY: 1,
    tint: 0xffffff,
    enrageGlowAlpha: 0,
    enrageBlend: 0,
    isEnraged: false,
    isSlamming: false,
    phase: 'idle',
  };

  constructor(options: BossRigOptions = {}) {
    this.textures = options.textures;
    this.currentBossId = options.bossId ?? 'boss_bulldozer';
    this.enrageThreshold = options.enrageThreshold ?? BOSS_ENRAGE_HP_THRESHOLD;

    this.skeletalRig = new SkeletalRig({
      id: this.id,
      bones: BOSS_BONES,
      slots: BOSS_SLOTS,
      clips: BOSS_CLIPS,
      textures: options.textures,
    });

    this.setBoss(this.currentBossId);
    this.skeletalRig.update(0);
    this.syncMotionState();
  }

  get root(): Container {
    return this.skeletalRig.root;
  }

  get bossId(): BossId {
    return this.currentBossId;
  }

  get isEnraged(): boolean {
    return this.motion.isEnraged;
  }

  get isSlamming(): boolean {
    return this.motion.isSlamming;
  }

  // ==========================================================================
  // Public Control API
  // ==========================================================================

  setBoss(bossId: BossId): void {
    this.currentBossId = bossId;
    const profile = BOSS_PROFILES[bossId];
    this.skeletalRig.setAnimation(0, profile.baseClip, true, 120);
    if (this.textures) {
      const tex = resolveTexture(this.textures, `${bossId}_0`);
      if (tex) {
        this.skeletalRig.setSlotTexture('body', tex);
      }
    }
  }

  setFrameTexture(texture: Texture | null): void {
    this.skeletalRig.setSlotTexture('body', texture);
  }

  setHpRatio(hpRatio: number): void {
    this.hpRatio = clamp(Number.isFinite(hpRatio) ? hpRatio : 1, 0, 1);
  }

  setEnraged(enraged: boolean | null): void {
    this.manualEnraged = enraged;
  }

  /**
   * Triggers telegraph crouch -> slam smash -> elastic rebound on Track 1.
   */
  triggerSlam(): void {
    this.skeletalRig.setAnimation(1, 'slam', false, 70);
    this.syncMotionState();
  }

  /**
   * Triggers a crisp hit flinch on Track 1 unless a slam attack is currently active.
   */
  triggerHit(): void {
    if (this.motion.isSlamming) return;
    this.skeletalRig.setAnimation(1, 'hit', false, 40);
  }

  /**
   * Resets dynamic state cleanly so a single BossRig instance can be reused across waves.
   */
  reset(bossId?: BossId): void {
    this.clockMs = 0;
    this.hpRatio = 1;
    this.manualEnraged = null;
    this.enrageBlend = 0;
    this.skeletalRig.clearTrack(1, 0);
    this.skeletalRig.setBoneProceduralOffset('base', 0, 0, 0, 1, 1, 1);
    if (bossId) {
      this.setBoss(bossId);
    } else {
      this.skeletalRig.setAnimation(0, BOSS_PROFILES[this.currentBossId].baseClip, true, 0);
    }
    this.skeletalRig.update(0);
    this.syncMotionState();
  }

  getMotion(): Readonly<BossMotionState> {
    return this.motion;
  }

  /**
   * Convenience zero-GC overlay helper for applying Boss skeletal motion directly onto
   * an existing `BattleScene` EnemyVisual sprite pair.
   */
  applyToVisual(
    bodySprite: Sprite,
    baseScaleX: number,
    baseScaleY: number,
    baseX = 0,
    baseY = 0,
    glowSprite?: Sprite,
  ): void {
    const m = this.motion;
    bodySprite.position.set(baseX + m.offsetX, baseY + m.offsetY);
    bodySprite.rotation = m.rotation;
    bodySprite.scale.set(baseScaleX * m.scaleX, baseScaleY * m.scaleY);
    if (m.enrageBlend > 0.01) {
      bodySprite.tint = m.tint;
    }
    if (glowSprite) {
      glowSprite.visible = m.enrageGlowAlpha > 0.01;
      glowSprite.alpha = m.enrageGlowAlpha;
      glowSprite.tint = BOSS_PROFILES[this.currentBossId].rageTint;
    }
  }

  getBone(boneName: string): BoneRuntimeView | undefined {
    return this.skeletalRig.getBone(boneName);
  }

  getSlot(slotName: string): SlotRuntimeView | undefined {
    return this.skeletalRig.getSlot(slotName);
  }

  getBoneLogicalPos(boneName: string, out?: MutableVec2): Vec2 | null {
    return this.skeletalRig.getBoneLogicalPos(boneName, out);
  }

  setAnimation(
    track: TrackIndex,
    clipName: string,
    loop: boolean,
    mixDurationMs?: number,
  ): void {
    this.skeletalRig.setAnimation(track, clipName, loop, mixDurationMs);
  }

  setSlotTexture(slotName: string, texture: Texture | null): void {
    this.skeletalRig.setSlotTexture(slotName, texture);
  }

  setPosition(x: number, y: number): void {
    this.skeletalRig.setPosition(x, y);
  }

  setScale(scaleX: number, scaleY?: number): void {
    this.skeletalRig.setScale(scaleX, scaleY);
  }

  update(dtMs: number): void {
    const stepMs = Number.isFinite(dtMs) && dtMs > 0 ? dtMs : 0;
    const profile = BOSS_PROFILES[this.currentBossId];
    const enraged =
      this.manualEnraged !== null ? this.manualEnraged : this.hpRatio <= this.enrageThreshold;

    // Smoothly ramp enrage intensity over ~240ms
    const targetEnrage = enraged ? 1 : 0;
    if (stepMs > 0) {
      const rampDelta = stepMs / 240;
      if (this.enrageBlend < targetEnrage) {
        this.enrageBlend = Math.min(targetEnrage, this.enrageBlend + rampDelta);
      } else if (this.enrageBlend > targetEnrage) {
        this.enrageBlend = Math.max(targetEnrage, this.enrageBlend - rampDelta);
      }
    } else {
      this.enrageBlend = targetEnrage;
    }

    // Advance internal clock; enraged state accelerates stomp cadence by +28%
    const tempo = profile.tempoMult * (1 + this.enrageBlend * 0.28);
    this.clockMs += stepMs;

    // Deterministic high-frequency rage micro-tremor (zero allocation, zero RNG jitter)
    if (this.enrageBlend > 0.001) {
      const amp = profile.rageJitterAmp * this.enrageBlend;
      const jx = Math.sin(this.clockMs * 0.078) * amp + Math.cos(this.clockMs * 0.131) * (amp * 0.45);
      const jy = Math.cos(this.clockMs * 0.094) * (amp * 0.65);
      this.skeletalRig.setBoneProceduralOffset('base', jx, jy, 0, 1, 1, 1);
    } else {
      this.skeletalRig.setBoneProceduralOffset('base', 0, 0, 0, 1, 1, 1);
    }

    this.skeletalRig.update(stepMs * tempo);
    this.syncMotionState();
  }

  destroy(): void {
    this.skeletalRig.destroy();
  }

  // ==========================================================================
  // Internal Motion Projection
  // ==========================================================================

  private syncMotionState(): void {
    const profile = BOSS_PROFILES[this.currentBossId];
    const baseBone = this.skeletalRig.getBone('base');
    const bodyBone = this.skeletalRig.getBone('body');
    const enraged =
      this.manualEnraged !== null ? this.manualEnraged : this.hpRatio <= this.enrageThreshold;

    const pulse = 0.5 + 0.5 * Math.sin(this.clockMs * 0.015);
    const glowAlpha = this.enrageBlend > 0.001 ? this.enrageBlend * (0.28 + 0.44 * pulse) : 0;
    const tintMix = this.enrageBlend * (0.35 + 0.35 * pulse);
    const tint = this.enrageBlend > 0.001 ? lerpRgb(0xffffff, profile.rageTint, tintMix) : 0xffffff;

    const track1 = this.skeletalRig.getTrackState(1);
    let phase: BossMotionPhase = 'idle';
    let isSlamming = false;
    if (track1.active && track1.clipName === 'slam') {
      isSlamming = true;
      if (track1.timeMs < BOSS_SLAM_TELEGRAPH_MS) {
        phase = 'telegraph';
      } else if (track1.timeMs < BOSS_SLAM_STRIKE_MS) {
        phase = 'slam';
      } else {
        phase = 'rebound';
      }
    }

    const m = this.motion;
    m.offsetX = (baseBone?.currentPose.x ?? 0) + (bodyBone?.currentPose.x ?? 0);
    m.offsetY = (baseBone?.currentPose.y ?? 0) + (bodyBone?.currentPose.y ?? 0);
    m.rotation = (baseBone?.currentPose.rotation ?? 0) + (bodyBone?.currentPose.rotation ?? 0);
    m.scaleX = (baseBone?.currentPose.scaleX ?? 1) * (bodyBone?.currentPose.scaleX ?? 1);
    m.scaleY = (baseBone?.currentPose.scaleY ?? 1) * (bodyBone?.currentPose.scaleY ?? 1);
    m.tint = tint;
    m.enrageGlowAlpha = glowAlpha;
    m.enrageBlend = this.enrageBlend;
    m.isEnraged = enraged;
    m.isSlamming = isSlamming;
    m.phase = phase;

    // Mirror rage visuals onto standalone rig slots
    this.skeletalRig.setSlotTint('body', tint);
    this.skeletalRig.setSlotTint('enrage_glow', profile.rageTint);
    this.skeletalRig.setSlotAlpha('enrage_glow', glowAlpha);
    this.skeletalRig.setSlotTint('aura', profile.rageTint);
    this.skeletalRig.setSlotAlpha('aura', glowAlpha * 0.65);
  }
}
