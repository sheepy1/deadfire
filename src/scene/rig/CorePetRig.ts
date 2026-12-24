import type { Container, Texture } from 'pixi.js';
import type { CoreId } from '../../data';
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

export const CORE_PET_DEFAULT_POS: Readonly<Vec2> = Object.freeze({ x: 200, y: 804 });
export const CORE_PET_DEFAULT_SCALE = 0.5;
export const CORE_PET_SURGE_PEAK_SCALE = 1.32;
export const CORE_PET_SURGE_DURATION_MS = 420;
export const CORE_PET_SURGE_LUNGE_Y = -22;

export const CORE_PET_AURA_TINT: Readonly<Record<CoreId, number>> = Object.freeze({
  core_thermo: 0xf97316,
  core_cryo: 0x38bdf8,
  core_emp: 0xc084fc,
  core_bastion: 0xfacc15,
});

// Figure-8 (Lissajous lemniscate) hover path parameters in unscaled rig space
const FIGURE8_AMP_X = 11;
const FIGURE8_AMP_Y = 9.5;
const FIGURE8_OMEGA = 0.0023; // rad/ms (~2.73s full figure-8 loop)
const ORBIT_SPIN_SPEED = 0.0014; // rad/ms slow elemental ring rotation
const WING_BOB_AMP_Y = 7.5;
const WING_BOB_OMEGA = 0.0046;
const BODY_TILT_AMP = 0.075;
const BODY_TILT_OMEGA = 0.0031;

export interface CorePetRigOptions {
  readonly textures: TextureLookup;
  readonly coreId?: CoreId | null;
  readonly x?: number;
  readonly y?: number;
  readonly scale?: number;
}

const CORE_PET_BONES: readonly BoneDef[] = [
  { name: 'root', parent: null, basePose: DEFAULT_BONE_POSE, zIndex: 0 },
  {
    name: 'orbit_back',
    parent: 'root',
    basePose: { x: 0, y: 2, rotation: 0, scaleX: 1, scaleY: 1, alpha: 1 },
    zIndex: 10,
  },
  {
    name: 'body',
    parent: 'root',
    basePose: DEFAULT_BONE_POSE,
    zIndex: 20,
  },
  {
    name: 'wing_l',
    parent: 'root',
    basePose: { x: -58, y: 4, rotation: 0, scaleX: 1, scaleY: 1, alpha: 1 },
    zIndex: 25,
  },
  {
    name: 'wing_r',
    parent: 'root',
    basePose: { x: 58, y: 4, rotation: 0, scaleX: 1, scaleY: 1, alpha: 1 },
    zIndex: 26,
  },
];

const CORE_PET_SLOTS: readonly SlotDef[] = [
  {
    name: 'orbit_back',
    bone: 'orbit_back',
    attachmentKey: null,
    zIndex: 10,
    blendMode: 'add',
    alpha: 0.56,
    scaleX: 0.92,
    scaleY: 0.92,
  },
  {
    name: 'body',
    bone: 'body',
    attachmentKey: null,
    zIndex: 20,
  },
  {
    name: 'wing_l',
    bone: 'wing_l',
    attachmentKey: null,
    zIndex: 25,
  },
  {
    name: 'wing_r',
    bone: 'wing_r',
    attachmentKey: null,
    zIndex: 26,
  },
];

const CORE_PET_CLIPS: readonly AnimationClip[] = [
  {
    name: 'hover',
    durationMs: 2400,
    blendMode: 'replace',
    timelines: [
      {
        bone: 'body',
        keyframes: [
          { timeMs: 0, scaleX: 1, scaleY: 1, ease: 'easeInOut' },
          { timeMs: 1200, scaleX: 1.024, scaleY: 1.028, ease: 'easeInOut' },
          { timeMs: 2400, scaleX: 1, scaleY: 1 },
        ],
      },
      {
        bone: 'orbit_back',
        keyframes: [
          { timeMs: 0, scaleX: 0.96, scaleY: 0.96, alpha: 0.85, ease: 'easeInOut' },
          { timeMs: 1200, scaleX: 1.06, scaleY: 1.06, alpha: 1, ease: 'easeInOut' },
          { timeMs: 2400, scaleX: 0.96, scaleY: 0.96, alpha: 0.85 },
        ],
      },
    ],
  },
  {
    name: 'cast',
    durationMs: CORE_PET_SURGE_DURATION_MS,
    blendMode: 'additive',
    fadeOutMs: 0,
    timelines: [
      {
        bone: 'body',
        keyframes: [
          { timeMs: 0, y: 0, scaleX: 1, scaleY: 1, ease: 'easeOut' },
          {
            timeMs: 130,
            y: CORE_PET_SURGE_LUNGE_Y,
            scaleX: CORE_PET_SURGE_PEAK_SCALE,
            scaleY: CORE_PET_SURGE_PEAK_SCALE,
            ease: 'easeInOut',
          },
          { timeMs: CORE_PET_SURGE_DURATION_MS, y: 0, scaleX: 1, scaleY: 1 },
        ],
      },
      {
        bone: 'wing_l',
        keyframes: [
          { timeMs: 0, x: 0, y: 0, scaleX: 1, scaleY: 1, ease: 'easeOut' },
          { timeMs: 130, x: -14, y: -12, scaleX: 1.2, scaleY: 1.2, ease: 'easeInOut' },
          { timeMs: CORE_PET_SURGE_DURATION_MS, x: 0, y: 0, scaleX: 1, scaleY: 1 },
        ],
      },
      {
        bone: 'wing_r',
        keyframes: [
          { timeMs: 0, x: 0, y: 0, scaleX: 1, scaleY: 1, ease: 'easeOut' },
          { timeMs: 130, x: 14, y: -12, scaleX: 1.2, scaleY: 1.2, ease: 'easeInOut' },
          { timeMs: CORE_PET_SURGE_DURATION_MS, x: 0, y: 0, scaleX: 1, scaleY: 1 },
        ],
      },
      {
        bone: 'orbit_back',
        keyframes: [
          { timeMs: 0, scaleX: 1, scaleY: 1, ease: 'easeOut' },
          { timeMs: 130, scaleX: 1.35, scaleY: 1.35, ease: 'easeInOut' },
          { timeMs: CORE_PET_SURGE_DURATION_MS, scaleX: 1, scaleY: 1 },
        ],
      },
    ],
  },
];

function clamp(v: number, min: number, max: number): number {
  return v < min ? min : v > max ? max : v;
}

/**
 * Multi-part 2D skeletal rig for the 4 Core Companion Pets:
 * `core_thermo`, `core_cryo`, `core_emp`, and `core_bastion`.
 *
 * Hierarchy:
 *   root (figure-8 float path)
 *     -> orbit_back (slowly rotating elemental halo)
 *     -> body (breathing micro-tilt + 1.32× forward skill-cast surge)
 *     -> wing_l / wing_r (floating hexagonal bucklers `fx_pet_buckler` for `core_bastion`,
 *                         or pulsing elemental orbit rings `fx_pet_ring` for other cores)
 */
export class CorePetRig implements CharacterRigHandle {
  readonly id = 'core_pet';
  readonly backend = 'native' as const;
  readonly skeletalRig: SkeletalRig;

  private textures: TextureLookup;
  private currentCoreId: CoreId | null = null;
  private clockMs = 0;
  private orbitAngle = 0;

  // Surge telemetry envelope (0 -> 1 -> 0 over CORE_PET_SURGE_DURATION_MS)
  private surgeRemainingMs = 0;
  private surgeDurationMs = CORE_PET_SURGE_DURATION_MS;
  private surgeStrength = 1;
  private currentSurgeFactor = 0;

  constructor(options: CorePetRigOptions) {
    this.textures = options.textures;
    this.skeletalRig = new SkeletalRig({
      id: this.id,
      bones: CORE_PET_BONES,
      slots: CORE_PET_SLOTS,
      clips: CORE_PET_CLIPS,
      textures: options.textures,
    });

    this.skeletalRig.setPosition(
      options.x ?? CORE_PET_DEFAULT_POS.x,
      options.y ?? CORE_PET_DEFAULT_POS.y,
    );
    this.skeletalRig.setScale(options.scale ?? CORE_PET_DEFAULT_SCALE);
    this.skeletalRig.setAnimation(0, 'hover', true);

    this.setCore(options.coreId ?? null);
    this.skeletalRig.update(0);
  }

  get root(): Container {
    return this.skeletalRig.root;
  }

  get coreId(): CoreId | null {
    return this.currentCoreId;
  }

  /** Normalized skill surge pulse factor (0 at rest, peaks up to strength during surge). */
  get surgeFactor(): number {
    return this.currentSurgeFactor;
  }

  // ==========================================================================
  // Public Control API
  // ==========================================================================

  setCore(coreId: CoreId | null): void {
    this.currentCoreId = coreId;
    if (coreId === null) {
      this.root.visible = false;
      this.surgeRemainingMs = 0;
      this.currentSurgeFactor = 0;
      this.skeletalRig.clearTrack(1, 0);
      return;
    }

    this.root.visible = true;
    const tint = CORE_PET_AURA_TINT[coreId];

    // Main pet body
    const bodyTex = resolveTexture(this.textures, coreId);
    this.skeletalRig.setSlotTexture('body', bodyTex);
    this.skeletalRig.setSlotTint('body', 0xffffff);

    // Slow-spinning back elemental ring (graceful fallback if fx_pet_ring not yet in atlas)
    const orbitTex =
      resolveTexture(this.textures, 'fx_pet_ring') ??
      resolveTexture(this.textures, 'fx_ring_shockwave') ??
      resolveTexture(this.textures, 'fx_glow_soft');
    this.skeletalRig.setSlotTexture('orbit_back', orbitTex);
    this.skeletalRig.setSlotTint('orbit_back', tint);

    if (coreId === 'core_bastion') {
      // Twin floating hexagonal buckler shields flanking bastion core
      const bucklerTex =
        resolveTexture(this.textures, 'fx_pet_buckler') ??
        resolveTexture(this.textures, 'fx_boss_shield') ??
        resolveTexture(this.textures, 'fx_glow_soft');
      this.skeletalRig.setSlotTexture('wing_l', bucklerTex);
      this.skeletalRig.setSlotTexture('wing_r', bucklerTex);
      const wingLSlot = this.skeletalRig.getSlot('wing_l');
      const wingRSlot = this.skeletalRig.getSlot('wing_r');
      if (wingLSlot) {
        wingLSlot.sprite.blendMode = 'normal';
        wingLSlot.sprite.tint = 0xffffff;
        wingLSlot.sprite.alpha = 0.96;
        wingLSlot.sprite.scale.set(0.58, 0.58);
      }
      if (wingRSlot) {
        wingRSlot.sprite.blendMode = 'normal';
        wingRSlot.sprite.tint = 0xffffff;
        wingRSlot.sprite.alpha = 0.96;
        wingRSlot.sprite.scale.set(-0.58, 0.58);
      }
    } else {
      // Pulsing elemental mini-rings for thermo / cryo / emp cores
      const ringTex =
        resolveTexture(this.textures, 'fx_pet_ring') ??
        resolveTexture(this.textures, 'fx_ring_shockwave') ??
        resolveTexture(this.textures, 'fx_glow_soft');
      this.skeletalRig.setSlotTexture('wing_l', ringTex);
      this.skeletalRig.setSlotTexture('wing_r', ringTex);
      const wingLSlot = this.skeletalRig.getSlot('wing_l');
      const wingRSlot = this.skeletalRig.getSlot('wing_r');
      if (wingLSlot) {
        wingLSlot.sprite.blendMode = 'add';
        wingLSlot.sprite.tint = tint;
        wingLSlot.sprite.alpha = 0.72;
        wingLSlot.sprite.scale.set(0.36, 0.36);
      }
      if (wingRSlot) {
        wingRSlot.sprite.blendMode = 'add';
        wingRSlot.sprite.tint = tint;
        wingRSlot.sprite.alpha = 0.72;
        wingRSlot.sprite.scale.set(0.36, 0.36);
      }
    }
  }

  setTextures(textures: TextureLookup): void {
    this.textures = textures;
    if (this.currentCoreId !== null) {
      this.setCore(this.currentCoreId);
    }
  }

  /**
   * Triggers forward skill-cast lunge + 1.32× scale pulse on `body`
   * and outward flare on flanking wings/bucklers.
   */
  triggerSkillSurge(strength = 1): void {
    if (this.currentCoreId === null) return;
    const clampedStrength = clamp(Number.isFinite(strength) ? strength : 1, 0.2, 1.5);
    this.surgeStrength = Math.max(this.surgeStrength * this.currentSurgeFactor, clampedStrength);
    this.surgeDurationMs = CORE_PET_SURGE_DURATION_MS;
    this.surgeRemainingMs = CORE_PET_SURGE_DURATION_MS;
    this.skeletalRig.setTrackMaxWeight(1, this.surgeStrength);
    this.skeletalRig.setAnimation(1, 'cast', false, 0);
  }

  /**
   * Returns the live logical (540x960 battle-world) position of the companion pet's body
   * including its figure-8 hover displacement and forward skill-surge lunge.
   */
  getLogicalPos(out?: MutableVec2): Vec2 {
    const pos = this.skeletalRig.getBoneLogicalPos('body', out);
    if (pos) return pos;
    if (out) {
      out.x = this.root.x;
      out.y = this.root.y;
      return out;
    }
    return { x: this.root.x, y: this.root.y };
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
    if (this.currentCoreId === null) return;

    this.clockMs += stepMs;

    // 1. Track skill-surge envelope for procedural spin & telemetry
    if (this.surgeRemainingMs > 0) {
      this.surgeRemainingMs = Math.max(0, this.surgeRemainingMs - stepMs);
      if (this.surgeRemainingMs === 0) {
        this.currentSurgeFactor = 0;
        this.surgeStrength = 1;
      } else {
        const p = 1 - this.surgeRemainingMs / this.surgeDurationMs;
        // Smooth sine arch peaking ~1/3 into surge then decaying to 0
        const shaped =
          p < 0.31
            ? Math.sin((p / 0.31) * (Math.PI * 0.5))
            : Math.cos(((p - 0.31) / 0.69) * (Math.PI * 0.5));
        this.currentSurgeFactor = Math.max(0, shaped) * this.surgeStrength;
      }
    } else {
      this.currentSurgeFactor = 0;
      this.surgeStrength = 1;
    }

    // 2. Figure-8 (∞) floating path on `root` bone
    const phase = this.clockMs * FIGURE8_OMEGA;
    const fig8X = Math.sin(phase) * FIGURE8_AMP_X;
    const fig8Y = Math.sin(phase * 2) * FIGURE8_AMP_Y;
    this.skeletalRig.setBoneProceduralOffset('root', fig8X, fig8Y, 0, 1, 1, 1);

    // 3. Slowly rotating elemental back aura (accelerates briefly during skill surge)
    this.orbitAngle =
      (this.orbitAngle + stepMs * ORBIT_SPIN_SPEED * (1 + this.currentSurgeFactor * 2.2)) %
      (Math.PI * 2);
    this.skeletalRig.setBoneProceduralOffset(
      'orbit_back',
      0,
      0,
      this.orbitAngle,
      1,
      1,
      1,
    );

    // 4. Gentle breathing micro-tilt on `body`
    const bodyTilt = Math.sin(this.clockMs * BODY_TILT_OMEGA) * BODY_TILT_AMP;
    this.skeletalRig.setBoneProceduralOffset('body', 0, 0, bodyTilt, 1, 1, 1);

    // 5. Independent counter-phase wing / buckler motion
    const wingPhase = this.clockMs * WING_BOB_OMEGA;
    const isBastion = this.currentCoreId === 'core_bastion';
    if (isBastion) {
      const bobL = Math.sin(wingPhase) * WING_BOB_AMP_Y;
      const bobR = Math.sin(wingPhase + Math.PI * 0.85) * WING_BOB_AMP_Y;
      const tiltL = Math.cos(wingPhase) * 0.1;
      const tiltR = -Math.cos(wingPhase + Math.PI * 0.85) * 0.1;
      this.skeletalRig.setBoneProceduralOffset('wing_l', 0, bobL, tiltL, 1, 1, 1);
      this.skeletalRig.setBoneProceduralOffset('wing_r', 0, bobR, tiltR, 1, 1, 1);
    } else {
      const bobL = Math.sin(wingPhase) * (WING_BOB_AMP_Y * 0.7);
      const bobR = Math.cos(wingPhase) * (WING_BOB_AMP_Y * 0.7);
      const pulseL = 0.88 + 0.2 * (0.5 + 0.5 * Math.sin(wingPhase * 1.4));
      const pulseR = 0.88 + 0.2 * (0.5 + 0.5 * Math.cos(wingPhase * 1.4));
      this.skeletalRig.setBoneProceduralOffset(
        'wing_l',
        0,
        bobL,
        -this.orbitAngle * 1.35,
        pulseL,
        pulseL,
        1,
      );
      this.skeletalRig.setBoneProceduralOffset(
        'wing_r',
        0,
        bobR,
        this.orbitAngle * 1.35,
        pulseR,
        pulseR,
        1,
      );
    }

    this.skeletalRig.update(stepMs);
  }

  destroy(): void {
    this.skeletalRig.destroy();
  }
}
