import { Container, Sprite, Texture } from 'pixi.js';
import {
  type AnimationClip,
  type AnimationTrack,
  type AnimationTrackView,
  type BoneDef,
  type BoneKeyframe,
  type BonePose,
  type CharacterRigHandle,
  type ClipBlendMode,
  type EaseCurve,
  type MutableVec2,
  type SlotDef,
  type TextureLookup,
  type TrackIndex,
  type Vec2,
  resolveTexture,
} from './types';

export interface SkeletalRigConfig {
  readonly id?: string;
  readonly bones: readonly BoneDef[];
  readonly slots: readonly SlotDef[];
  readonly clips?: readonly AnimationClip[];
  readonly textures?: TextureLookup;
}

export interface BoneRuntimeView {
  readonly name: string;
  readonly parentName: string | null;
  readonly container: Container;
  readonly basePose: Readonly<BonePose>;
  readonly currentPose: Readonly<BonePose>;
  readonly aimCurrentRad: number;
  readonly aimTargetRad: number;
  readonly worldTx: number;
  readonly worldTy: number;
  readonly worldRotation: number;
}

export interface SlotRuntimeView {
  readonly name: string;
  readonly boneName: string;
  readonly sprite: Sprite;
  readonly zIndex: number;
  readonly hasTexture: boolean;
}

interface CompiledTimeline {
  readonly boneIndex: number;
  readonly keyframes: readonly BoneKeyframe[];
}

interface CompiledClip {
  readonly name: string;
  readonly durationMs: number;
  readonly blendMode: ClipBlendMode | undefined;
  readonly fadeOutMs: number | undefined;
  readonly timelines: readonly CompiledTimeline[];
}

interface BoneRuntime {
  readonly name: string;
  readonly parentName: string | null;
  readonly parentIndex: number;
  readonly container: Container;
  readonly basePose: BonePose;
  readonly currentPose: BonePose;
  // Lock rotation support (e.g. HeroRig legs strictly locked to 0)
  lockRotation: boolean;
  lockedRotation: number;
  // Procedural IK aim tracking state
  aimEnabled: boolean;
  aimTargetRad: number;
  aimCurrentRad: number;
  aimMinRad: number;
  aimMaxRad: number;
  aimLerpFactor: number;
  // Additive procedural offsets (zero-GC layer for micro-jitter / hover / recoil)
  procX: number;
  procY: number;
  procRot: number;
  procScaleX: number;
  procScaleY: number;
  procAlpha: number;
  // Scratch buffers for track evaluation (zero per-frame heap allocation)
  t0x: number;
  t0y: number;
  t0rot: number;
  t0sx: number;
  t0sy: number;
  t0a: number;
  t0PrevX: number;
  t0PrevY: number;
  t0PrevRot: number;
  t0PrevSx: number;
  t0PrevSy: number;
  t0PrevA: number;
  t1x: number;
  t1y: number;
  t1rot: number;
  t1sx: number;
  t1sy: number;
  t1a: number;
  t1Touched: boolean;
  // Cached logical affine matrix in rig.root parent space
  worldA: number;
  worldB: number;
  worldC: number;
  worldD: number;
  worldTx: number;
  worldTy: number;
  worldRotation: number;
}

interface SlotRuntime {
  readonly name: string;
  readonly boneName: string;
  readonly boneIndex: number;
  readonly sprite: Sprite;
  readonly zIndex: number;
  hasTexture: boolean;
  userVisible: boolean;
}

interface InternalTrackState extends AnimationTrack {
  clip: CompiledClip | null;
  prevClip: CompiledClip | null;
  prevTimeMs: number;
  prevLoop: boolean;
  maxWeight: number;
}

const DEFAULT_TRACK1_FADEOUT_MS = 60;
const FRAME_MS_60FPS = 1000 / 60;

function clamp(v: number, min: number, max: number): number {
  return v < min ? min : v > max ? max : v;
}

function applyEase(u: number, ease: EaseCurve): number {
  const t = clamp(u, 0, 1);
  switch (ease) {
    case 'linear':
      return t;
    case 'easeIn':
      return t * t;
    case 'easeOut':
      return 1 - (1 - t) * (1 - t);
    case 'easeInOut':
      return t < 0.5 ? 2 * t * t : 1 - 2 * (1 - t) * (1 - t);
    case 'step':
      return t >= 1 ? 1 : 0;
  }
}

function sortBonesTopologically(defs: readonly BoneDef[]): BoneDef[] {
  const byName = new Map<string, BoneDef>();
  for (let i = 0; i < defs.length; i++) {
    const def = defs[i]!;
    if (byName.has(def.name)) {
      throw new Error(`SkeletalRig: duplicate bone name "${def.name}"`);
    }
    byName.set(def.name, def);
  }

  const visited = new Map<string, 1 | 2>(); // 1 = visiting, 2 = done
  const ordered: BoneDef[] = [];

  const visit = (def: BoneDef): void => {
    const state = visited.get(def.name);
    if (state === 2) return;
    if (state === 1) {
      throw new Error(`SkeletalRig: cyclic bone hierarchy involving "${def.name}"`);
    }
    visited.set(def.name, 1);
    if (def.parent !== null) {
      const parentDef = byName.get(def.parent);
      if (!parentDef) {
        throw new Error(
          `SkeletalRig: bone "${def.name}" references unknown parent "${def.parent}"`,
        );
      }
      visit(parentDef);
    }
    visited.set(def.name, 2);
    ordered.push(def);
  };

  for (let i = 0; i < defs.length; i++) {
    visit(defs[i]!);
  }
  return ordered;
}

/**
 * Lightweight, commercially compliant (MIT) hierarchical 2D skeletal rig built on PixiJS v8.
 *
 * Design highlights:
 * - True PixiJS Container -> Child Bone Container -> Slot Sprite tree.
 * - Zero heap allocations inside `update(dtMs)`.
 * - Dual-track animation mixer (track 0 base loop with cross-fade + track 1 transient overlay with smooth ease-out mix-out).
 * - Procedural bone aim IK with clamping and frame-rate-independent damping.
 * - Instant runtime slot texture swapping for skins/equipment/outfits.
 */
export class SkeletalRig implements CharacterRigHandle {
  readonly id: string;
  readonly backend = 'native' as const;
  readonly root: Container;

  private readonly bones: BoneRuntime[] = [];
  private readonly boneIndexByName = new Map<string, number>();
  private readonly slots: SlotRuntime[] = [];
  private readonly slotIndexByName = new Map<string, number>();
  private readonly clips = new Map<string, CompiledClip>();

  private readonly track0: InternalTrackState;
  private readonly track1: InternalTrackState;

  // Cached root transform values to lazily refresh logical matrices if caller mutates root directly
  private lastRootX = Number.NaN;
  private lastRootY = Number.NaN;
  private lastRootRot = Number.NaN;
  private lastRootSx = Number.NaN;
  private lastRootSy = Number.NaN;
  private destroyed = false;

  constructor(config: SkeletalRigConfig) {
    this.id = config.id ?? 'skeletal_rig';
    this.root = new Container();
    this.root.sortableChildren = true;

    const orderedDefs = sortBonesTopologically(config.bones);

    // Compute default bone container zIndex from minimum slot zIndex in each bone's subtree
    const boneMinZ = new Map<string, number>();
    for (let i = 0; i < config.slots.length; i++) {
      const s = config.slots[i]!;
      const cur = boneMinZ.get(s.bone);
      if (cur === undefined || s.zIndex < cur) {
        boneMinZ.set(s.bone, s.zIndex);
      }
    }
    // Propagate child subtree zIndex upward only if parent has no slot and no explicit zIndex
    for (let i = orderedDefs.length - 1; i >= 0; i--) {
      const def = orderedDefs[i]!;
      if (def.zIndex !== undefined) {
        boneMinZ.set(def.name, def.zIndex);
      }
      const myZ = boneMinZ.get(def.name);
      if (myZ !== undefined && def.parent !== null && !boneMinZ.has(def.parent)) {
        boneMinZ.set(def.parent, myZ);
      }
    }

    // Build bone hierarchy
    for (let i = 0; i < orderedDefs.length; i++) {
      const def = orderedDefs[i]!;
      const parentIndex = def.parent !== null ? (this.boneIndexByName.get(def.parent) ?? -1) : -1;
      const container = new Container();
      container.sortableChildren = true;
      container.zIndex = def.zIndex ?? boneMinZ.get(def.name) ?? i;

      if (parentIndex >= 0) {
        this.bones[parentIndex]!.container.addChild(container);
      } else {
        this.root.addChild(container);
      }

      const bp = def.basePose;
      const bone: BoneRuntime = {
        name: def.name,
        parentName: def.parent,
        parentIndex,
        container,
        basePose: {
          x: bp.x,
          y: bp.y,
          rotation: bp.rotation,
          scaleX: bp.scaleX,
          scaleY: bp.scaleY,
          alpha: bp.alpha,
        },
        currentPose: {
          x: bp.x,
          y: bp.y,
          rotation: bp.rotation,
          scaleX: bp.scaleX,
          scaleY: bp.scaleY,
          alpha: bp.alpha,
        },
        lockRotation: Boolean(def.lockRotation),
        lockedRotation: bp.rotation,
        aimEnabled: false,
        aimTargetRad: 0,
        aimCurrentRad: 0,
        aimMinRad: -Math.PI,
        aimMaxRad: Math.PI,
        aimLerpFactor: 1,
        procX: 0,
        procY: 0,
        procRot: 0,
        procScaleX: 1,
        procScaleY: 1,
        procAlpha: 1,
        t0x: 0,
        t0y: 0,
        t0rot: 0,
        t0sx: 1,
        t0sy: 1,
        t0a: 1,
        t0PrevX: 0,
        t0PrevY: 0,
        t0PrevRot: 0,
        t0PrevSx: 1,
        t0PrevSy: 1,
        t0PrevA: 1,
        t1x: 0,
        t1y: 0,
        t1rot: 0,
        t1sx: 1,
        t1sy: 1,
        t1a: 1,
        t1Touched: false,
        worldA: 1,
        worldB: 0,
        worldC: 0,
        worldD: 1,
        worldTx: 0,
        worldTy: 0,
        worldRotation: 0,
      };
      this.boneIndexByName.set(def.name, i);
      this.bones.push(bone);
    }

    // Build visual attachment slots
    const textures = config.textures;
    for (let i = 0; i < config.slots.length; i++) {
      const def = config.slots[i]!;
      const boneIndex = this.boneIndexByName.get(def.bone);
      if (boneIndex === undefined) {
        throw new Error(`SkeletalRig: slot "${def.name}" references unknown bone "${def.bone}"`);
      }
      if (this.slotIndexByName.has(def.name)) {
        throw new Error(`SkeletalRig: duplicate slot name "${def.name}"`);
      }

      const resolvedTex = textures ? resolveTexture(textures, def.attachmentKey) : null;
      const sprite = new Sprite(resolvedTex ?? Texture.EMPTY);
      sprite.zIndex = def.zIndex;
      if (def.anchor) {
        sprite.anchor.set(def.anchor.x, def.anchor.y);
      } else {
        sprite.anchor.set(0.5);
      }
      if (def.blendMode) {
        sprite.blendMode = def.blendMode;
      }
      if (def.tint !== undefined) {
        sprite.tint = def.tint;
      }
      if (def.offsetX !== undefined || def.offsetY !== undefined) {
        sprite.position.set(def.offsetX ?? 0, def.offsetY ?? 0);
      }
      if (def.scaleX !== undefined || def.scaleY !== undefined) {
        sprite.scale.set(def.scaleX ?? 1, def.scaleY ?? def.scaleX ?? 1);
      }
      if (def.alpha !== undefined) {
        sprite.alpha = def.alpha;
      }

      const userVisible = def.visible ?? true;
      const hasTexture = resolvedTex !== null;
      sprite.visible = userVisible && hasTexture;

      this.bones[boneIndex]!.container.addChild(sprite);
      const slotRuntime: SlotRuntime = {
        name: def.name,
        boneName: def.bone,
        boneIndex,
        sprite,
        zIndex: def.zIndex,
        hasTexture,
        userVisible,
      };
      this.slotIndexByName.set(def.name, i);
      this.slots.push(slotRuntime);
    }

    this.track0 = {
      track: 0,
      clipName: null,
      active: false,
      loop: true,
      timeMs: 0,
      durationMs: 0,
      weight: 0,
      mixDurationMs: 0,
      mixElapsedMs: 0,
      fadeOutMs: 0,
      fadingOut: false,
      clip: null,
      prevClip: null,
      prevTimeMs: 0,
      prevLoop: true,
      maxWeight: 1,
    };

    this.track1 = {
      track: 1,
      clipName: null,
      active: false,
      loop: false,
      timeMs: 0,
      durationMs: 0,
      weight: 0,
      mixDurationMs: 0,
      mixElapsedMs: 0,
      fadeOutMs: 0,
      fadingOut: false,
      clip: null,
      prevClip: null,
      prevTimeMs: 0,
      prevLoop: false,
      maxWeight: 1,
    };

    if (config.clips) {
      for (let i = 0; i < config.clips.length; i++) {
        this.registerClip(config.clips[i]!);
      }
    }

    // Apply initial base poses and world matrices immediately at t = 0
    this.composeAndApplyPoses();
  }

  // ==========================================================================
  // Clip & Track Control
  // ==========================================================================

  registerClip(clip: AnimationClip): void {
    const compiledTimelines: CompiledTimeline[] = [];
    for (let i = 0; i < clip.timelines.length; i++) {
      const tl = clip.timelines[i]!;
      const boneIndex = this.boneIndexByName.get(tl.bone);
      if (boneIndex === undefined) continue;
      // Ensure keyframes are ordered by timeMs
      const keyframes =
        tl.keyframes.length > 1
          ? [...tl.keyframes].sort((a, b) => a.timeMs - b.timeMs)
          : tl.keyframes;
      compiledTimelines.push({ boneIndex, keyframes });
    }
    this.clips.set(clip.name, {
      name: clip.name,
      durationMs: Math.max(0, clip.durationMs),
      blendMode: clip.blendMode,
      fadeOutMs: clip.fadeOutMs,
      timelines: compiledTimelines,
    });
  }

  hasClip(clipName: string): boolean {
    return this.clips.has(clipName);
  }

  setAnimation(
    track: TrackIndex,
    clipName: string,
    loop: boolean,
    mixDurationMs?: number,
  ): void {
    if (this.destroyed) return;
    const clip = this.clips.get(clipName);
    if (!clip) {
      throw new Error(`SkeletalRig("${this.id}"): unknown animation clip "${clipName}"`);
    }

    if (track === 0) {
      const t0 = this.track0;
      const mixMs = Math.max(0, mixDurationMs ?? 0);
      if (t0.active && t0.clip && mixMs > 0 && t0.clip.name !== clip.name) {
        t0.prevClip = t0.clip;
        t0.prevTimeMs = t0.timeMs;
        t0.prevLoop = t0.loop;
        t0.mixDurationMs = mixMs;
        t0.mixElapsedMs = 0;
      } else {
        t0.prevClip = null;
        t0.mixDurationMs = 0;
        t0.mixElapsedMs = 0;
      }
      t0.clip = clip;
      t0.clipName = clip.name;
      t0.active = true;
      t0.loop = loop;
      t0.timeMs = 0;
      t0.durationMs = clip.durationMs;
      t0.weight = 1;
      t0.fadeOutMs = 0;
      t0.fadingOut = false;
    } else {
      const t1 = this.track1;
      const fadeOutMs = Math.max(
        0,
        mixDurationMs !== undefined
          ? mixDurationMs
          : clip.fadeOutMs !== undefined
            ? clip.fadeOutMs
            : DEFAULT_TRACK1_FADEOUT_MS,
      );
      t1.prevClip = null;
      t1.clip = clip;
      t1.clipName = clip.name;
      t1.active = true;
      t1.loop = loop;
      t1.timeMs = 0;
      t1.durationMs = clip.durationMs;
      t1.weight = t1.maxWeight;
      t1.mixDurationMs = fadeOutMs;
      t1.mixElapsedMs = 0;
      t1.fadeOutMs = fadeOutMs;
      t1.fadingOut = false;
    }
  }

  /**
   * Scales a track's peak blend weight (default 1.0), useful for variable-strength
   * Track 1 overlays (e.g. weaker vs stronger companion skill surge).
   */
  setTrackMaxWeight(track: TrackIndex, maxWeight: number): void {
    const tr = track === 0 ? this.track0 : this.track1;
    const clamped = clamp(Number.isFinite(maxWeight) ? maxWeight : 1, 0, 2);
    tr.maxWeight = clamped;
    if (tr.active && !tr.fadingOut) {
      tr.weight = clamped;
    }
  }

  clearTrack(track: TrackIndex, fadeOutMs = 0): void {
    const tr = track === 0 ? this.track0 : this.track1;
    if (!tr.active) return;
    if (track === 1 && fadeOutMs > 0) {
      tr.loop = false;
      tr.fadeOutMs = fadeOutMs;
      tr.timeMs = tr.durationMs;
      tr.fadingOut = true;
      return;
    }
    tr.active = false;
    tr.clip = null;
    tr.prevClip = null;
    tr.clipName = null;
    tr.timeMs = 0;
    tr.durationMs = 0;
    tr.weight = 0;
    tr.fadingOut = false;
  }

  getTrackState(track: TrackIndex): AnimationTrackView {
    return track === 0 ? this.track0 : this.track1;
  }

  // ==========================================================================
  // Procedural Bone IK Aiming & Direct Controls
  // ==========================================================================

  setBoneAimOffset(
    boneName: string,
    targetRad: number,
    minRad: number,
    maxRad: number,
    lerpFactor: number,
  ): void {
    const idx = this.boneIndexByName.get(boneName);
    if (idx === undefined) return;
    const bone = this.bones[idx]!;
    if (bone.lockRotation) return;

    const lo = Math.min(minRad, maxRad);
    const hi = Math.max(minRad, maxRad);
    const finiteTarget = Number.isFinite(targetRad) ? targetRad : 0;
    const clampedTarget = clamp(finiteTarget, lo, hi);
    const clampedLerp = clamp(Number.isFinite(lerpFactor) ? lerpFactor : 1, 0, 1);

    bone.aimEnabled = true;
    bone.aimMinRad = lo;
    bone.aimMaxRad = hi;
    bone.aimTargetRad = clampedTarget;
    bone.aimLerpFactor = clampedLerp;

    if (clampedLerp >= 1) {
      bone.aimCurrentRad = clampedTarget;
    } else {
      bone.aimCurrentRad = clamp(bone.aimCurrentRad, lo, hi);
    }
  }

  clearBoneAimOffset(boneName: string): void {
    const idx = this.boneIndexByName.get(boneName);
    if (idx === undefined) return;
    const bone = this.bones[idx]!;
    bone.aimEnabled = false;
    bone.aimTargetRad = 0;
    bone.aimCurrentRad = 0;
  }

  setBoneLockRotation(boneName: string, locked: boolean, lockedRotation?: number): void {
    const idx = this.boneIndexByName.get(boneName);
    if (idx === undefined) return;
    const bone = this.bones[idx]!;
    bone.lockRotation = locked;
    if (lockedRotation !== undefined) {
      bone.lockedRotation = lockedRotation;
    }
    if (locked) {
      bone.aimEnabled = false;
      bone.aimTargetRad = 0;
      bone.aimCurrentRad = 0;
    }
  }

  /**
   * Zero-allocation procedural offset applied additively (x, y, rotation)
   * and multiplicatively (scaleX, scaleY, alpha) on top of track animation.
   */
  setBoneProceduralOffset(
    boneName: string,
    x: number,
    y: number,
    rotation: number,
    scaleX = 1,
    scaleY = 1,
    alpha = 1,
  ): void {
    const idx = this.boneIndexByName.get(boneName);
    if (idx === undefined) return;
    const bone = this.bones[idx]!;
    bone.procX = x;
    bone.procY = y;
    bone.procRot = bone.lockRotation ? 0 : rotation;
    bone.procScaleX = scaleX;
    bone.procScaleY = scaleY;
    bone.procAlpha = alpha;
  }

  setBoneBasePosition(boneName: string, x: number, y: number): void {
    const idx = this.boneIndexByName.get(boneName);
    if (idx === undefined) return;
    const bone = this.bones[idx]!;
    bone.basePose.x = x;
    bone.basePose.y = y;
  }

  // ==========================================================================
  // Runtime Slot Swapping & Styling
  // ==========================================================================

  setSlotTexture(slotName: string, texture: Texture | null): void {
    if (this.destroyed) return;
    const idx = this.slotIndexByName.get(slotName);
    if (idx === undefined) return;
    const slot = this.slots[idx]!;
    if (texture === null) {
      slot.hasTexture = false;
      slot.sprite.texture = Texture.EMPTY;
      slot.sprite.visible = false;
    } else {
      slot.hasTexture = true;
      slot.sprite.texture = texture;
      slot.sprite.visible = slot.userVisible;
    }
  }

  setSlotVisible(slotName: string, visible: boolean): void {
    const idx = this.slotIndexByName.get(slotName);
    if (idx === undefined) return;
    const slot = this.slots[idx]!;
    slot.userVisible = visible;
    slot.sprite.visible = visible && slot.hasTexture;
  }

  setSlotTint(slotName: string, tint: number): void {
    const idx = this.slotIndexByName.get(slotName);
    if (idx === undefined) return;
    this.slots[idx]!.sprite.tint = tint;
  }

  setSlotAlpha(slotName: string, alpha: number): void {
    const idx = this.slotIndexByName.get(slotName);
    if (idx === undefined) return;
    this.slots[idx]!.sprite.alpha = alpha;
  }

  setSlotOffset(slotName: string, x: number, y: number): void {
    const idx = this.slotIndexByName.get(slotName);
    if (idx === undefined) return;
    this.slots[idx]!.sprite.position.set(x, y);
  }

  setSlotScale(slotName: string, scaleX: number, scaleY?: number): void {
    const idx = this.slotIndexByName.get(slotName);
    if (idx === undefined) return;
    this.slots[idx]!.sprite.scale.set(scaleX, scaleY ?? scaleX);
  }

  setSlotAnchor(slotName: string, anchorX: number, anchorY?: number): void {
    const idx = this.slotIndexByName.get(slotName);
    if (idx === undefined) return;
    this.slots[idx]!.sprite.anchor.set(anchorX, anchorY ?? anchorX);
  }

  setPosition(x: number, y: number): void {
    this.root.position.set(x, y);
  }

  setScale(scaleX: number, scaleY?: number): void {
    this.root.scale.set(scaleX, scaleY ?? scaleX);
  }

  // ==========================================================================
  // Bone & Slot Queries
  // ==========================================================================

  getBone(boneName: string): BoneRuntimeView | undefined {
    const idx = this.boneIndexByName.get(boneName);
    if (idx === undefined) return undefined;
    this.ensureMatricesCurrent();
    return this.bones[idx];
  }

  getSlot(slotName: string): SlotRuntimeView | undefined {
    const idx = this.slotIndexByName.get(slotName);
    return idx !== undefined ? this.slots[idx] : undefined;
  }

  /**
   * Returns a bone's accumulated position in `this.root`'s parent coordinate space
   * (e.g. BattleScene logical 540x960 space). Pass `out` to avoid allocating a result object.
   */
  getBoneLogicalPos(boneName: string, out?: MutableVec2): Vec2 | null {
    const idx = this.boneIndexByName.get(boneName);
    if (idx === undefined) return null;
    this.ensureMatricesCurrent();
    const bone = this.bones[idx]!;
    if (out) {
      out.x = bone.worldTx;
      out.y = bone.worldTy;
      return out;
    }
    return { x: bone.worldTx, y: bone.worldTy };
  }

  getBoneLogicalRotation(boneName: string): number {
    const idx = this.boneIndexByName.get(boneName);
    if (idx === undefined) return 0;
    this.ensureMatricesCurrent();
    return this.bones[idx]!.worldRotation;
  }

  // ==========================================================================
  // Frame Update (Strictly Zero Per-Frame Heap Allocation)
  // ==========================================================================

  update(dtMs: number): void {
    if (this.destroyed) return;
    const stepMs = Number.isFinite(dtMs) && dtMs > 0 ? dtMs : 0;

    // 1. Advance track 0 (base loop + optional cross-fade)
    this.advanceTrack0(stepMs);

    // 2. Advance track 1 (transient overlay + smooth ease-out mix-out)
    this.advanceTrack1(stepMs);

    // 3. Advance procedural bone aim damping
    const frames = stepMs / FRAME_MS_60FPS;
    const boneCount = this.bones.length;
    for (let i = 0; i < boneCount; i++) {
      const bone = this.bones[i]!;
      if (!bone.aimEnabled || bone.lockRotation) continue;
      if (bone.aimLerpFactor >= 1) {
        bone.aimCurrentRad = bone.aimTargetRad;
      } else if (bone.aimLerpFactor > 0 && stepMs > 0) {
        const alpha = 1 - Math.pow(1 - bone.aimLerpFactor, frames);
        bone.aimCurrentRad += (bone.aimTargetRad - bone.aimCurrentRad) * alpha;
      }
      bone.aimCurrentRad = clamp(bone.aimCurrentRad, bone.aimMinRad, bone.aimMaxRad);
    }

    // 4. Evaluate tracks, compose poses, push to Pixi Containers & topological matrices
    this.composeAndApplyPoses();
  }

  /**
   * Destroys own Pixi Containers & Sprites while preserving shared atlas textures.
   */
  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    this.track0.active = false;
    this.track0.clip = null;
    this.track0.prevClip = null;
    this.track1.active = false;
    this.track1.clip = null;
    this.track1.prevClip = null;
    this.root.destroy({
      children: true,
      texture: false,
      textureSource: false,
    });
  }

  // ==========================================================================
  // Internal Zero-GC Evaluation Pipeline
  // ==========================================================================

  private advanceTrack0(dtMs: number): void {
    const t0 = this.track0;
    if (!t0.active || !t0.clip) return;

    const dur = t0.durationMs;
    if (dur > 0) {
      t0.timeMs += dtMs;
      if (t0.loop) {
        t0.timeMs = t0.timeMs % dur;
      } else if (t0.timeMs > dur) {
        t0.timeMs = dur;
      }
    }

    if (t0.prevClip) {
      t0.mixElapsedMs += dtMs;
      if (t0.mixElapsedMs >= t0.mixDurationMs) {
        t0.prevClip = null;
        t0.mixElapsedMs = t0.mixDurationMs;
      } else if (t0.prevClip.durationMs > 0) {
        t0.prevTimeMs += dtMs;
        if (t0.prevLoop) {
          t0.prevTimeMs = t0.prevTimeMs % t0.prevClip.durationMs;
        } else if (t0.prevTimeMs > t0.prevClip.durationMs) {
          t0.prevTimeMs = t0.prevClip.durationMs;
        }
      }
    }
  }

  private advanceTrack1(dtMs: number): void {
    const t1 = this.track1;
    if (!t1.active || !t1.clip) return;

    const dur = t1.durationMs;
    t1.timeMs += dtMs;

    if (t1.loop) {
      if (dur > 0) {
        t1.timeMs = t1.timeMs % dur;
      }
      t1.weight = t1.maxWeight;
      t1.fadingOut = false;
      return;
    }

    if (t1.timeMs < dur) {
      t1.weight = t1.maxWeight;
      t1.fadingOut = false;
      return;
    }

    // Past clip duration: smooth ease-out mix-out over fadeOutMs
    const overMs = t1.timeMs - dur;
    if (t1.fadeOutMs > 0 && overMs < t1.fadeOutMs) {
      t1.fadingOut = true;
      const u = overMs / t1.fadeOutMs;
      const inv = 1 - u;
      t1.weight = inv * inv * t1.maxWeight; // Quadratic ease-out from maxWeight -> 0
    } else {
      t1.active = false;
      t1.clip = null;
      t1.clipName = null;
      t1.weight = 0;
      t1.fadingOut = false;
      t1.timeMs = dur;
    }
  }

  private resetScratchBuffers(): void {
    const count = this.bones.length;
    for (let i = 0; i < count; i++) {
      const b = this.bones[i]!;
      b.t0x = 0;
      b.t0y = 0;
      b.t0rot = 0;
      b.t0sx = 1;
      b.t0sy = 1;
      b.t0a = 1;
      b.t0PrevX = 0;
      b.t0PrevY = 0;
      b.t0PrevRot = 0;
      b.t0PrevSx = 1;
      b.t0PrevSy = 1;
      b.t0PrevA = 1;
      b.t1x = 0;
      b.t1y = 0;
      b.t1rot = 0;
      b.t1sx = 1;
      b.t1sy = 1;
      b.t1a = 1;
      b.t1Touched = false;
    }
  }

  private sampleClipInto(
    clip: CompiledClip,
    sampleTimeMs: number,
    target: 't0' | 't0Prev' | 't1',
  ): void {
    const timelines = clip.timelines;
    const tlCount = timelines.length;
    const t = clamp(sampleTimeMs, 0, clip.durationMs);

    for (let i = 0; i < tlCount; i++) {
      const tl = timelines[i]!;
      const kfs = tl.keyframes;
      const kfCount = kfs.length;
      if (kfCount === 0) continue;

      let x: number;
      let y: number;
      let rot: number;
      let sx: number;
      let sy: number;
      let alpha: number;

      if (kfCount === 1 || t <= kfs[0]!.timeMs) {
        const kf = kfs[0]!;
        x = kf.x ?? 0;
        y = kf.y ?? 0;
        rot = kf.rotation ?? 0;
        sx = kf.scaleX ?? 1;
        sy = kf.scaleY ?? 1;
        alpha = kf.alpha ?? 1;
      } else if (t >= kfs[kfCount - 1]!.timeMs) {
        const kf = kfs[kfCount - 1]!;
        x = kf.x ?? 0;
        y = kf.y ?? 0;
        rot = kf.rotation ?? 0;
        sx = kf.scaleX ?? 1;
        sy = kf.scaleY ?? 1;
        alpha = kf.alpha ?? 1;
      } else {
        // Locate enclosing keyframe pair (typically 2-8 keyframes per timeline)
        let segIdx = 0;
        for (let k = 0; k < kfCount - 1; k++) {
          if (t >= kfs[k]!.timeMs && t <= kfs[k + 1]!.timeMs) {
            segIdx = k;
            break;
          }
        }
        const a = kfs[segIdx]!;
        const b = kfs[segIdx + 1]!;
        const span = b.timeMs - a.timeMs;
        const rawU = span > 0 ? (t - a.timeMs) / span : 1;
        const e = applyEase(rawU, a.ease ?? 'linear');

        const ax = a.x ?? 0;
        const ay = a.y ?? 0;
        const ar = a.rotation ?? 0;
        const asx = a.scaleX ?? 1;
        const asy = a.scaleY ?? 1;
        const aa = a.alpha ?? 1;

        x = ax + ((b.x ?? 0) - ax) * e;
        y = ay + ((b.y ?? 0) - ay) * e;
        rot = ar + ((b.rotation ?? 0) - ar) * e;
        sx = asx + ((b.scaleX ?? 1) - asx) * e;
        sy = asy + ((b.scaleY ?? 1) - asy) * e;
        alpha = aa + ((b.alpha ?? 1) - aa) * e;
      }

      const bone = this.bones[tl.boneIndex]!;
      if (target === 't0') {
        bone.t0x = x;
        bone.t0y = y;
        bone.t0rot = rot;
        bone.t0sx = sx;
        bone.t0sy = sy;
        bone.t0a = alpha;
      } else if (target === 't0Prev') {
        bone.t0PrevX = x;
        bone.t0PrevY = y;
        bone.t0PrevRot = rot;
        bone.t0PrevSx = sx;
        bone.t0PrevSy = sy;
        bone.t0PrevA = alpha;
      } else {
        bone.t1x = x;
        bone.t1y = y;
        bone.t1rot = rot;
        bone.t1sx = sx;
        bone.t1sy = sy;
        bone.t1a = alpha;
        bone.t1Touched = true;
      }
    }
  }

  private composeAndApplyPoses(): void {
    this.resetScratchBuffers();

    const t0 = this.track0;
    let hasT0CrossFade = false;
    let t0MixT = 1;
    if (t0.active && t0.clip) {
      this.sampleClipInto(t0.clip, t0.timeMs, 't0');
      if (t0.prevClip && t0.mixDurationMs > 0) {
        hasT0CrossFade = true;
        t0MixT = applyEase(t0.mixElapsedMs / t0.mixDurationMs, 'easeOut');
        this.sampleClipInto(t0.prevClip, t0.prevTimeMs, 't0Prev');
      }
    }

    const t1 = this.track1;
    const hasT1 = t1.active && t1.clip !== null && t1.weight > 0;
    const t1Weight = hasT1 ? t1.weight : 0;
    const t1IsReplace = hasT1 && t1.clip!.blendMode === 'replace';
    if (hasT1) {
      const sampleT = Math.min(t1.timeMs, t1.durationMs);
      this.sampleClipInto(t1.clip!, sampleT, 't1');
    }

    const boneCount = this.bones.length;
    for (let i = 0; i < boneCount; i++) {
      const b = this.bones[i]!;

      // Track 0 contribution
      let a0x = b.t0x;
      let a0y = b.t0y;
      let a0rot = b.t0rot;
      let a0sx = b.t0sx;
      let a0sy = b.t0sy;
      let a0a = b.t0a;

      if (hasT0CrossFade) {
        const inv = 1 - t0MixT;
        a0x = b.t0PrevX * inv + a0x * t0MixT;
        a0y = b.t0PrevY * inv + a0y * t0MixT;
        a0rot = b.t0PrevRot * inv + a0rot * t0MixT;
        a0sx = b.t0PrevSx * inv + a0sx * t0MixT;
        a0sy = b.t0PrevSy * inv + a0sy * t0MixT;
        a0a = b.t0PrevA * inv + a0a * t0MixT;
      }

      let x = b.basePose.x + a0x;
      let y = b.basePose.y + a0y;
      let rot = b.basePose.rotation + a0rot;
      let sx = b.basePose.scaleX * a0sx;
      let sy = b.basePose.scaleY * a0sy;
      let alpha = b.basePose.alpha * a0a;

      // Track 1 overlay contribution
      if (hasT1 && b.t1Touched) {
        if (t1IsReplace) {
          const inv = 1 - t1Weight;
          x = x * inv + (b.basePose.x + b.t1x) * t1Weight;
          y = y * inv + (b.basePose.y + b.t1y) * t1Weight;
          rot = rot * inv + (b.basePose.rotation + b.t1rot) * t1Weight;
          sx = sx * inv + b.basePose.scaleX * b.t1sx * t1Weight;
          sy = sy * inv + b.basePose.scaleY * b.t1sy * t1Weight;
          alpha = alpha * inv + b.basePose.alpha * b.t1a * t1Weight;
        } else {
          // Additive blend (default for Track 1)
          x += b.t1x * t1Weight;
          y += b.t1y * t1Weight;
          rot += b.t1rot * t1Weight;
          sx *= 1 + (b.t1sx - 1) * t1Weight;
          sy *= 1 + (b.t1sy - 1) * t1Weight;
          alpha *= 1 + (b.t1a - 1) * t1Weight;
        }
      }

      // Procedural IK aim + additive micro-motion layer
      x += b.procX;
      y += b.procY;
      sx *= b.procScaleX;
      sy *= b.procScaleY;
      alpha = clamp(alpha * b.procAlpha, 0, 1);

      if (b.lockRotation) {
        rot = b.lockedRotation;
      } else {
        rot += (b.aimEnabled ? b.aimCurrentRad : 0) + b.procRot;
      }

      // Commit pose to runtime & Pixi Container
      const cp = b.currentPose;
      cp.x = x;
      cp.y = y;
      cp.rotation = rot;
      cp.scaleX = sx;
      cp.scaleY = sy;
      cp.alpha = alpha;

      b.container.position.set(x, y);
      b.container.rotation = rot;
      b.container.scale.set(sx, sy);
      b.container.alpha = alpha;
    }

    this.syncBoneMatrices();
  }

  private ensureMatricesCurrent(): void {
    const r = this.root;
    if (
      r.x !== this.lastRootX ||
      r.y !== this.lastRootY ||
      r.rotation !== this.lastRootRot ||
      r.scale.x !== this.lastRootSx ||
      r.scale.y !== this.lastRootSy
    ) {
      this.syncBoneMatrices();
    }
  }

  private syncBoneMatrices(): void {
    const r = this.root;
    const rx = r.x;
    const ry = r.y;
    const rRot = r.rotation;
    const rsx = r.scale.x;
    const rsy = r.scale.y;

    this.lastRootX = rx;
    this.lastRootY = ry;
    this.lastRootRot = rRot;
    this.lastRootSx = rsx;
    this.lastRootSy = rsy;

    const rCos = Math.cos(rRot);
    const rSin = Math.sin(rRot);
    const rootA = rCos * rsx;
    const rootB = rSin * rsx;
    const rootC = -rSin * rsy;
    const rootD = rCos * rsy;

    const count = this.bones.length;
    for (let i = 0; i < count; i++) {
      const b = this.bones[i]!;
      const cp = b.currentPose;
      const cos = Math.cos(cp.rotation);
      const sin = Math.sin(cp.rotation);
      const la = cos * cp.scaleX;
      const lb = sin * cp.scaleX;
      const lc = -sin * cp.scaleY;
      const ld = cos * cp.scaleY;

      let pa: number;
      let pb: number;
      let pc: number;
      let pd: number;
      let ptx: number;
      let pty: number;
      let pRot: number;

      if (b.parentIndex >= 0) {
        const p = this.bones[b.parentIndex]!;
        pa = p.worldA;
        pb = p.worldB;
        pc = p.worldC;
        pd = p.worldD;
        ptx = p.worldTx;
        pty = p.worldTy;
        pRot = p.worldRotation;
      } else {
        pa = rootA;
        pb = rootB;
        pc = rootC;
        pd = rootD;
        ptx = rx;
        pty = ry;
        pRot = rRot;
      }

      b.worldA = pa * la + pc * lb;
      b.worldB = pb * la + pd * lb;
      b.worldC = pa * lc + pc * ld;
      b.worldD = pb * lc + pd * ld;
      b.worldTx = pa * cp.x + pc * cp.y + ptx;
      b.worldTy = pb * cp.x + pd * cp.y + pty;
      b.worldRotation = pRot + cp.rotation;
    }
  }
}
