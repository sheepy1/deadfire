import type { Container, Texture } from 'pixi.js';
import type { CoreId, GunSkinId } from '../../data';
import { SkeletalRig, type BoneRuntimeView, type SlotRuntimeView } from './SkeletalRig';
import {
  type AnimationClip,
  type BoneDef,
  type CharacterRigHandle,
  type HeroLoadout,
  type MutableVec2,
  type SlotDef,
  type TextureLookup,
  type TrackIndex,
  type Vec2,
  DEFAULT_BONE_POSE,
  resolveTexture,
} from './types';

export const HERO_DEFAULT_POS: Readonly<Vec2> = Object.freeze({ x: 270, y: 810 });
export const HERO_DEFAULT_SCALE = 0.64;

/** Maximum natural upper-torso yaw when tracking targets (±18°). */
export const HERO_MAX_TORSO_AIM_RAD = (18 * Math.PI) / 180;
/** Maximum independent weapon aim envelope from straight-up -π/2 (±38°). */
export const HERO_MAX_WEAPON_AIM_RAD = (38 * Math.PI) / 180;

/** Crisp linear axial recoil along the gun barrel (-10px backward along firing axis). */
export const HERO_RECOIL_PX = 10;
/** Rapid backward kick phase duration (ms). */
export const HERO_RECOIL_KICK_MS = 25;
/** Elastic recovery phase duration (ms). */
export const HERO_RECOIL_RECOVER_MS = 110;
export const HERO_RECOIL_TOTAL_MS = HERO_RECOIL_KICK_MS + HERO_RECOIL_RECOVER_MS;

/**
 * Reserved mercenary deployment offset on the hero's right flank,
 * symmetrical with the left-flank Core Companion Pet.
 */
export const MERCENARY_SLOT_OFFSET: Readonly<Vec2> = Object.freeze({ x: 82, y: -4 });

const TORSO_AIM_RATIO = 0.45;
const TORSO_AIM_LERP = 0.22;
const WEAPON_AIM_LERP = 0.44;
const TWIN_JITTER_DURATION_MS = 95;
const TWIN_JITTER_AMP_X = 3.2;
const TWIN_JITTER_AMP_ROT = 0.045;
const TWIN_MUZZLE_LATERAL_PX = 5;

const HERO_BONE_HIPS_Y = 14;
const HERO_WEAPON_PIVOT_X = 22;
const HERO_WEAPON_PIVOT_Y = -16;

/**
 * Per-skin muzzle tip offset relative to `gun` bone (in unscaled 180x180 hero rig space).
 * At default scale 0.64 and aimOffset = 0, aligns with BattleScene's logical muzzle offsets.
 */
const SKIN_MUZZLE_LOCAL_OFFSET: Readonly<Record<GunSkinId, Vec2>> = {
  standard_rifle: { x: 3, y: -72 },
  twin_gatling: { x: 6, y: -75 },
  pulse_carbine: { x: 4.5, y: -72 },
  frostfire_twin: { x: 4.5, y: -72 },
};

const SKIN_SHELL_EJECT_OFFSET: Readonly<Record<GunSkinId, Vec2>> = {
  standard_rifle: { x: 6, y: -4 },
  twin_gatling: { x: 8, y: -6 },
  pulse_carbine: { x: 6, y: -4 },
  frostfire_twin: { x: 7, y: -5 },
};

export interface HeroRigOptions {
  readonly textures: TextureLookup;
  readonly skinId?: GunSkinId;
  readonly outfitId?: string;
  readonly corePetId?: CoreId | null;
  readonly x?: number;
  readonly y?: number;
  readonly scale?: number;
}

const HERO_BONES: readonly BoneDef[] = [
  { name: 'root', parent: null, basePose: DEFAULT_BONE_POSE, zIndex: 0 },
  {
    name: 'hips',
    parent: 'root',
    basePose: { x: 0, y: HERO_BONE_HIPS_Y, rotation: 0, scaleX: 1, scaleY: 1, alpha: 1 },
    zIndex: 10,
    lockRotation: true,
  },
  {
    name: 'legs',
    parent: 'hips',
    basePose: DEFAULT_BONE_POSE,
    zIndex: 10,
    lockRotation: true,
  },
  {
    name: 'torso',
    parent: 'legs',
    basePose: { x: 0, y: -HERO_BONE_HIPS_Y, rotation: 0, scaleX: 1, scaleY: 1, alpha: 1 },
    zIndex: 20,
  },
  {
    name: 'weapon_pivot',
    parent: 'torso',
    basePose: {
      x: HERO_WEAPON_PIVOT_X,
      y: HERO_WEAPON_PIVOT_Y,
      rotation: 0,
      scaleX: 1,
      scaleY: 1,
      alpha: 1,
    },
    zIndex: 30,
  },
  {
    name: 'gun',
    parent: 'weapon_pivot',
    basePose: DEFAULT_BONE_POSE,
    zIndex: 30,
  },
  {
    name: 'muzzle',
    parent: 'gun',
    basePose: { x: 3, y: -72, rotation: 0, scaleX: 1, scaleY: 1, alpha: 1 },
    zIndex: 40,
  },
  {
    name: 'shell_eject',
    parent: 'gun',
    basePose: { x: 6, y: -4, rotation: 0, scaleX: 1, scaleY: 1, alpha: 1 },
    zIndex: 40,
  },
];

const HERO_SLOTS: readonly SlotDef[] = [
  {
    name: 'legs',
    bone: 'legs',
    attachmentKey: null,
    zIndex: 10,
    anchor: { x: 0.5, y: 0.56 },
    offsetX: 0,
    offsetY: -HERO_BONE_HIPS_Y,
  },
  {
    name: 'fallback_full',
    bone: 'torso',
    attachmentKey: null,
    zIndex: 15,
    anchor: { x: 0.5, y: 0.56 },
    offsetX: 0,
    offsetY: 0,
  },
  {
    name: 'torso',
    bone: 'torso',
    attachmentKey: null,
    zIndex: 20,
    anchor: { x: 0.5, y: 0.56 },
    offsetX: 0,
    offsetY: 0,
  },
  {
    name: 'gun',
    bone: 'gun',
    attachmentKey: null,
    zIndex: 30,
    anchor: { x: 0.5, y: 0.78 },
    offsetX: 0,
    offsetY: 0,
  },
];

const HERO_CLIPS: readonly AnimationClip[] = [
  {
    name: 'idle',
    durationMs: 2200,
    blendMode: 'replace',
    timelines: [
      {
        bone: 'torso',
        keyframes: [
          { timeMs: 0, y: 0, scaleX: 1, scaleY: 1, ease: 'easeInOut' },
          { timeMs: 1100, y: -1.8, scaleX: 0.992, scaleY: 1.022, ease: 'easeInOut' },
          { timeMs: 2200, y: 0, scaleX: 1, scaleY: 1 },
        ],
      },
      {
        bone: 'weapon_pivot',
        keyframes: [
          { timeMs: 0, y: 0, ease: 'easeInOut' },
          { timeMs: 1100, y: -0.9, ease: 'easeInOut' },
          { timeMs: 2200, y: 0 },
        ],
      },
    ],
  },
  {
    // Linear -10px axial recoil along barrel (local +Y = backward along upward barrel):
    // 25ms sharp kickback -> 110ms elastic settle (135ms total).
    name: 'fire',
    durationMs: HERO_RECOIL_TOTAL_MS,
    blendMode: 'additive',
    fadeOutMs: 0,
    timelines: [
      {
        bone: 'gun',
        keyframes: [
          { timeMs: 0, y: 0, ease: 'easeOut' },
          { timeMs: HERO_RECOIL_KICK_MS, y: HERO_RECOIL_PX, ease: 'easeOut' },
          { timeMs: HERO_RECOIL_KICK_MS + 72, y: -1.3, ease: 'easeInOut' },
          { timeMs: HERO_RECOIL_TOTAL_MS, y: 0 },
        ],
      },
      {
        bone: 'torso',
        keyframes: [
          { timeMs: 0, y: 0, scaleX: 1, scaleY: 1, ease: 'easeOut' },
          { timeMs: HERO_RECOIL_KICK_MS, y: 3.2, scaleX: 1.036, scaleY: 0.96, ease: 'easeOut' },
          { timeMs: HERO_RECOIL_TOTAL_MS, y: 0, scaleX: 1, scaleY: 1 },
        ],
      },
    ],
  },
  {
    // Heavy barrage recoil variant (punchier shoulder impact, same 25ms + 110ms cadence)
    name: 'fire_barrage',
    durationMs: HERO_RECOIL_TOTAL_MS,
    blendMode: 'additive',
    fadeOutMs: 0,
    timelines: [
      {
        bone: 'gun',
        keyframes: [
          { timeMs: 0, y: 0, ease: 'easeOut' },
          { timeMs: HERO_RECOIL_KICK_MS, y: HERO_RECOIL_PX * 1.15, ease: 'easeOut' },
          { timeMs: HERO_RECOIL_KICK_MS + 72, y: -1.8, ease: 'easeInOut' },
          { timeMs: HERO_RECOIL_TOTAL_MS, y: 0 },
        ],
      },
      {
        bone: 'torso',
        keyframes: [
          { timeMs: 0, y: 0, scaleX: 1, scaleY: 1, ease: 'easeOut' },
          { timeMs: HERO_RECOIL_KICK_MS, y: 4.5, scaleX: 1.05, scaleY: 0.942, ease: 'easeOut' },
          { timeMs: HERO_RECOIL_TOTAL_MS, y: 0, scaleX: 1, scaleY: 1 },
        ],
      },
    ],
  },
];

function wrapAngleDiff(from: number, to: number): number {
  let diff = (to - from) % (Math.PI * 2);
  if (diff > Math.PI) diff -= Math.PI * 2;
  if (diff < -Math.PI) diff += Math.PI * 2;
  return diff;
}

function clamp(v: number, min: number, max: number): number {
  return v < min ? min : v > max ? max : v;
}

function getCustomDefaultAnchor(tex: Texture): Vec2 | null {
  const anchor = tex.defaultAnchor;
  if (anchor && (anchor.x !== 0 || anchor.y !== 0)) {
    return anchor;
  }
  return null;
}

/**
 * Q-Chibi Vanguard Hero multi-part 2D skeletal rig.
 *
 * Hierarchy:
 *   root -> hips -> legs (locked rotation = 0) -> torso (breath + ±18° yaw + shoulder recoil)
 *        -> weapon_pivot (independent ±38° aim tracking) -> gun (-10px axial recoil + Frostfire Twin jitter)
 *        -> muzzle / shell_eject (exact logical coordinate anchors)
 *
 * Automatically mounts split atlas parts (`hero_<skin>_legs`, `hero_<skin>_upper`, `hero_<skin>_gun`)
 * when all 3 exist, or seamlessly falls back to full-body `hero_<skin>` with zero white blocks.
 */
export class HeroRig implements CharacterRigHandle {
  readonly id = 'hero';
  readonly backend = 'native' as const;
  readonly skeletalRig: SkeletalRig;

  private textures: TextureLookup;
  private currentSkinId: GunSkinId;
  private currentOutfitId: string;
  private currentCorePetId: CoreId | null;
  private currentMercenaryIds: readonly string[] | undefined;
  private multiPartActive = false;

  // Aim state
  private targetTotalAimRad = 0;
  private targetTorsoAimRad = 0;

  // Frostfire Twin alternating barrel jitter state (zero-GC)
  private twinBarrelSign: 1 | -1 = 1;
  private twinJitterRemainingMs = 0;

  constructor(options: HeroRigOptions) {
    this.textures = options.textures;
    this.currentSkinId = options.skinId ?? 'standard_rifle';
    this.currentOutfitId = options.outfitId ?? 'vanguard_default';
    this.currentCorePetId = options.corePetId ?? null;

    this.skeletalRig = new SkeletalRig({
      id: this.id,
      bones: HERO_BONES,
      slots: HERO_SLOTS,
      clips: HERO_CLIPS,
      textures: options.textures,
    });

    const x = options.x ?? HERO_DEFAULT_POS.x;
    const y = options.y ?? HERO_DEFAULT_POS.y;
    const scale = options.scale ?? HERO_DEFAULT_SCALE;
    this.skeletalRig.setPosition(x, y);
    this.skeletalRig.setScale(scale);
    this.skeletalRig.setAnimation(0, 'idle', true);

    this.applyWeaponSkinTextures(this.currentSkinId);
    this.skeletalRig.update(0);
  }

  get root(): Container {
    return this.skeletalRig.root;
  }

  get weaponSkinId(): GunSkinId {
    return this.currentSkinId;
  }

  get isMultiPart(): boolean {
    return this.multiPartActive;
  }

  get loadout(): HeroLoadout {
    return {
      outfitId: this.currentOutfitId,
      weaponSkinId: this.currentSkinId,
      corePetId: this.currentCorePetId,
      ...(this.currentMercenaryIds ? { mercenaryIds: this.currentMercenaryIds } : {}),
    };
  }

  // ==========================================================================
  // Public Control API
  // ==========================================================================

  setWeaponSkin(skinId: GunSkinId): void {
    const changed = this.currentSkinId !== skinId;
    this.currentSkinId = skinId;
    if (changed && skinId !== 'frostfire_twin') {
      this.twinJitterRemainingMs = 0;
      this.skeletalRig.setBoneProceduralOffset('gun', 0, 0, 0, 1, 1, 1);
    }
    this.applyWeaponSkinTextures(skinId);
    this.syncWeaponAttachments();
    this.skeletalRig.update(0);
  }

  applyLoadout(loadout: HeroLoadout): void {
    this.currentOutfitId = loadout.outfitId;
    this.currentCorePetId = loadout.corePetId;
    this.currentMercenaryIds = loadout.mercenaryIds;
    this.setWeaponSkin(loadout.weaponSkinId);
  }

  setTextures(textures: TextureLookup): void {
    this.textures = textures;
    this.applyWeaponSkinTextures(this.currentSkinId);
  }

  setSkin(skinName: string): void {
    if (
      skinName === 'standard_rifle' ||
      skinName === 'twin_gatling' ||
      skinName === 'pulse_carbine' ||
      skinName === 'frostfire_twin'
    ) {
      this.setWeaponSkin(skinName);
    }
  }

  /**
   * Aim hero toward a battlefield world angle (radians; -π/2 = straight up toward enemies).
   * - `legs` stays locked at 0 rad.
   * - `torso` subtly turns within ±18°.
   * - `weapon_pivot` tracks target independently with total angle clamped strictly to ±38°.
   */
  setAimAngle(worldAngleRad: number, immediate = false): void {
    const finiteAngle = Number.isFinite(worldAngleRad) ? worldAngleRad : -Math.PI / 2;
    const aimOffset = wrapAngleDiff(-Math.PI / 2, finiteAngle);

    this.targetTotalAimRad = clamp(
      aimOffset,
      -HERO_MAX_WEAPON_AIM_RAD,
      HERO_MAX_WEAPON_AIM_RAD,
    );
    this.targetTorsoAimRad = clamp(
      aimOffset * TORSO_AIM_RATIO,
      -HERO_MAX_TORSO_AIM_RAD,
      HERO_MAX_TORSO_AIM_RAD,
    );

    const torsoLerp = immediate ? 1 : TORSO_AIM_LERP;
    const weaponLerp = immediate ? 1 : WEAPON_AIM_LERP;

    this.skeletalRig.setBoneAimOffset(
      'torso',
      this.targetTorsoAimRad,
      -HERO_MAX_TORSO_AIM_RAD,
      HERO_MAX_TORSO_AIM_RAD,
      torsoLerp,
    );

    const torsoCur = this.skeletalRig.getBone('torso')!.aimCurrentRad;
    const weaponTargetLocal = this.targetTotalAimRad - torsoCur;
    const weaponMinLocal = -HERO_MAX_WEAPON_AIM_RAD - torsoCur;
    const weaponMaxLocal = HERO_MAX_WEAPON_AIM_RAD - torsoCur;

    this.skeletalRig.setBoneAimOffset(
      'weapon_pivot',
      weaponTargetLocal,
      weaponMinLocal,
      weaponMaxLocal,
      weaponLerp,
    );

    if (immediate) {
      this.skeletalRig.update(0);
    }
  }

  /**
   * Trigger crisp axial gun recoil (-10px over 25ms, elastic return over 110ms)
   * and torso shoulder kickback on Track 1. Frostfire Twin alternates left/right barrel micro-jitter.
   */
  triggerFire(barrage = false): void {
    this.skeletalRig.setAnimation(1, barrage ? 'fire_barrage' : 'fire', false, 0);

    if (this.currentSkinId === 'frostfire_twin') {
      this.twinBarrelSign = this.twinBarrelSign === 1 ? -1 : 1;
      this.twinJitterRemainingMs = TWIN_JITTER_DURATION_MS;
      this.syncWeaponAttachments();
    }
  }

  /**
   * Real-time logical (540x960 battle-world) muzzle tip coordinate for muzzle flash & bullet spawn.
   * Pass a reusable `out` object to avoid allocations inside render loops.
   */
  getMuzzleLogicalPos(out?: MutableVec2): Vec2 {
    const pos = this.skeletalRig.getBoneLogicalPos('muzzle', out);
    if (pos) return pos;
    if (out) {
      out.x = this.root.x;
      out.y = this.root.y;
      return out;
    }
    return { x: this.root.x, y: this.root.y };
  }

  /**
   * Alias of `getMuzzleLogicalPos()` representing battle-world coordinates inside `worldContainer`.
   */
  getMuzzleWorldPos(out?: MutableVec2): Vec2 {
    return this.getMuzzleLogicalPos(out);
  }

  /**
   * Real-time logical (540x960 battle-world) right-side breech position for brass shell ejection.
   */
  getShellEjectLogicalPos(out?: MutableVec2): Vec2 {
    const pos = this.skeletalRig.getBoneLogicalPos('shell_eject', out);
    if (pos) return pos;
    if (out) {
      out.x = this.root.x;
      out.y = this.root.y;
      return out;
    }
    return { x: this.root.x, y: this.root.y };
  }

  /** Current accumulated weapon aim offset from straight-up (-π/2), clamped within ±38°. */
  getWeaponAimRad(): number {
    return this.skeletalRig.getBoneLogicalRotation('weapon_pivot') - this.root.rotation;
  }

  /** Current upper torso aim offset, clamped within ±18°. */
  getTorsoAimRad(): number {
    return this.skeletalRig.getBone('torso')?.currentPose.rotation ?? 0;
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

  setBoneAimOffset(
    boneName: string,
    targetRad: number,
    minRad: number,
    maxRad: number,
    lerpFactor: number,
  ): void {
    this.skeletalRig.setBoneAimOffset(boneName, targetRad, minRad, maxRad, lerpFactor);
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

    // Keep weapon_pivot coupled to torso's post-step damped angle so cumulative aim never overshoots ±38°
    const torsoBone = this.skeletalRig.getBone('torso');
    if (torsoBone) {
      const torsoCur = torsoBone.aimCurrentRad;
      const frames = stepMs / (1000 / 60);
      const alphaTorso = stepMs > 0 ? 1 - Math.pow(1 - TORSO_AIM_LERP, frames) : 0;
      const torsoNext = clamp(
        torsoCur + (this.targetTorsoAimRad - torsoCur) * alphaTorso,
        -HERO_MAX_TORSO_AIM_RAD,
        HERO_MAX_TORSO_AIM_RAD,
      );
      const weaponTargetLocal = this.targetTotalAimRad - torsoNext;
      const weaponMinLocal = -HERO_MAX_WEAPON_AIM_RAD - torsoNext;
      const weaponMaxLocal = HERO_MAX_WEAPON_AIM_RAD - torsoNext;
      this.skeletalRig.setBoneAimOffset(
        'weapon_pivot',
        weaponTargetLocal,
        weaponMinLocal,
        weaponMaxLocal,
        WEAPON_AIM_LERP,
      );
    }

    // Frostfire Twin alternating left/right micro-jitter decay (zero heap allocation)
    if (this.twinJitterRemainingMs > 0) {
      this.twinJitterRemainingMs = Math.max(0, this.twinJitterRemainingMs - stepMs);
      const t = this.twinJitterRemainingMs / TWIN_JITTER_DURATION_MS;
      const damp = t * t;
      const flutter = Math.sin((1 - t) * Math.PI * 2.5);
      const jitterX = this.twinBarrelSign * TWIN_JITTER_AMP_X * damp * (0.65 + 0.35 * flutter);
      const jitterRot = this.twinBarrelSign * TWIN_JITTER_AMP_ROT * damp;
      this.skeletalRig.setBoneProceduralOffset('gun', jitterX, 0, jitterRot, 1, 1, 1);
    } else if (this.currentSkinId === 'frostfire_twin') {
      this.skeletalRig.setBoneProceduralOffset('gun', 0, 0, 0, 1, 1, 1);
    }

    this.skeletalRig.update(stepMs);
  }

  destroy(): void {
    this.skeletalRig.destroy();
  }

  // ==========================================================================
  // Internal Multi-Part / Full-Sprite Resolution
  // ==========================================================================

  private applyWeaponSkinTextures(skinId: GunSkinId): void {
    const legsTex = resolveTexture(this.textures, `hero_${skinId}_legs`);
    const upperTex = resolveTexture(this.textures, `hero_${skinId}_upper`);
    const gunTex = resolveTexture(this.textures, `hero_${skinId}_gun`);

    if (legsTex && upperTex && gunTex) {
      this.multiPartActive = true;
      this.skeletalRig.setSlotTexture('fallback_full', null);

      const legsAnchor = getCustomDefaultAnchor(legsTex);
      this.skeletalRig.setSlotTexture('legs', legsTex);
      if (legsAnchor) {
        this.skeletalRig.setSlotAnchor('legs', legsAnchor.x, legsAnchor.y);
        this.skeletalRig.setSlotOffset('legs', 0, 0);
      } else if (legsTex.height >= 160) {
        this.skeletalRig.setSlotAnchor('legs', 0.5, 0.56);
        this.skeletalRig.setSlotOffset('legs', 0, -HERO_BONE_HIPS_Y);
      } else {
        this.skeletalRig.setSlotAnchor('legs', 0.5, 0.15);
        this.skeletalRig.setSlotOffset('legs', 0, 4);
      }

      const upperAnchor = getCustomDefaultAnchor(upperTex);
      this.skeletalRig.setSlotTexture('torso', upperTex);
      if (upperAnchor) {
        this.skeletalRig.setSlotAnchor('torso', upperAnchor.x, upperAnchor.y);
        this.skeletalRig.setSlotOffset('torso', 0, 0);
      } else if (upperTex.height >= 160) {
        this.skeletalRig.setSlotAnchor('torso', 0.5, 0.56);
        this.skeletalRig.setSlotOffset('torso', 0, 0);
      } else {
        this.skeletalRig.setSlotAnchor('torso', 0.5, 0.65);
        this.skeletalRig.setSlotOffset('torso', 0, 2);
      }

      const gunAnchor = getCustomDefaultAnchor(gunTex);
      this.skeletalRig.setSlotTexture('gun', gunTex);
      if (gunAnchor) {
        this.skeletalRig.setSlotAnchor('gun', gunAnchor.x, gunAnchor.y);
        this.skeletalRig.setSlotOffset('gun', 0, 0);
      } else if (gunTex.height >= 160) {
        this.skeletalRig.setSlotAnchor('gun', 0.5, 0.56);
        this.skeletalRig.setSlotOffset('gun', -HERO_WEAPON_PIVOT_X, -HERO_WEAPON_PIVOT_Y);
      } else {
        this.skeletalRig.setSlotAnchor('gun', 0.5, 0.78);
        this.skeletalRig.setSlotOffset('gun', 0, 0);
      }
      return;
    }

    // Graceful fallback: missing any split part -> render full-body hero_<skin> (never white box)
    this.multiPartActive = false;
    this.skeletalRig.setSlotTexture('legs', null);
    this.skeletalRig.setSlotTexture('torso', null);
    this.skeletalRig.setSlotTexture('gun', null);

    const fullTex =
      resolveTexture(this.textures, `hero_${skinId}`) ??
      resolveTexture(this.textures, 'hero_standard_rifle');
    this.skeletalRig.setSlotTexture('fallback_full', fullTex);
    const fullAnchor = fullTex ? getCustomDefaultAnchor(fullTex) : null;
    if (fullAnchor) {
      this.skeletalRig.setSlotAnchor('fallback_full', fullAnchor.x, fullAnchor.y);
    } else {
      this.skeletalRig.setSlotAnchor('fallback_full', 0.5, 0.56);
    }
    this.skeletalRig.setSlotOffset('fallback_full', 0, 0);
  }

  private syncWeaponAttachments(): void {
    const muzzle = SKIN_MUZZLE_LOCAL_OFFSET[this.currentSkinId];
    const lateral =
      this.currentSkinId === 'frostfire_twin'
        ? this.twinBarrelSign * TWIN_MUZZLE_LATERAL_PX
        : 0;
    this.skeletalRig.setBoneBasePosition('muzzle', muzzle.x + lateral, muzzle.y);

    const shell = SKIN_SHELL_EJECT_OFFSET[this.currentSkinId];
    this.skeletalRig.setBoneBasePosition('shell_eject', shell.x, shell.y);
  }
}
