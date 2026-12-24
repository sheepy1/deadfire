import type { Container, Texture } from 'pixi.js';
import type { CoreId, GunSkinId } from '../../data';

/**
 * 2D logical/world vector.
 */
export interface Vec2 {
  readonly x: number;
  readonly y: number;
}

/**
 * Mutable 2D vector used for zero-allocation out-parameters in hot loops.
 */
export interface MutableVec2 {
  x: number;
  y: number;
}

/**
 * Standard 2D skeletal bone local transform pose.
 */
export interface BonePose {
  x: number;
  y: number;
  rotation: number;
  scaleX: number;
  scaleY: number;
  alpha: number;
}

export type PartialBonePose = Partial<BonePose>;

export const DEFAULT_BONE_POSE: Readonly<BonePose> = Object.freeze({
  x: 0,
  y: 0,
  rotation: 0,
  scaleX: 1,
  scaleY: 1,
  alpha: 1,
});

/**
 * Static definition of a single bone in a 2D hierarchical rig.
 */
export interface BoneDef {
  readonly name: string;
  /** Parent bone name, or null if directly attached to the rig root container. */
  readonly parent: string | null;
  readonly basePose: Readonly<BonePose>;
  /** Optional explicit container zIndex for deterministic draw ordering among sibling bones/slots. */
  readonly zIndex?: number;
  /** If true, rotation is strictly locked to lockedRotation (default basePose.rotation). */
  readonly lockRotation?: boolean;
}

export type RigBlendMode = 'normal' | 'add' | 'multiply' | 'screen';

/**
 * Visual attachment slot mounted onto a bone.
 */
export interface SlotDef {
  readonly name: string;
  readonly bone: string;
  /** Texture key resolved via TextureLookup; null starts empty/hidden. */
  readonly attachmentKey: string | null;
  readonly zIndex: number;
  readonly blendMode?: RigBlendMode;
  readonly tint?: number;
  readonly anchor?: Vec2;
  readonly offsetX?: number;
  readonly offsetY?: number;
  readonly scaleX?: number;
  readonly scaleY?: number;
  readonly alpha?: number;
  readonly visible?: boolean;
}

export type EaseCurve = 'linear' | 'easeIn' | 'easeOut' | 'easeInOut' | 'step';

/**
 * Single bone keyframe inside an AnimationClip timeline.
 * Translation/rotation are relative offsets from basePose (default 0);
 * scale/alpha are multipliers relative to basePose (default 1).
 */
export interface BoneKeyframe {
  readonly timeMs: number;
  readonly x?: number;
  readonly y?: number;
  readonly rotation?: number;
  readonly scaleX?: number;
  readonly scaleY?: number;
  readonly alpha?: number;
  /** Easing curve from this keyframe toward the next keyframe (default 'linear'). */
  readonly ease?: EaseCurve;
}

export interface BoneTimeline {
  readonly bone: string;
  readonly keyframes: readonly BoneKeyframe[];
}

export type ClipBlendMode = 'replace' | 'additive';

export interface AnimationClip {
  readonly name: string;
  readonly durationMs: number;
  /**
   * 'replace': base track evaluation (default for track 0).
   * 'additive': layered delta on top of lower tracks (default for track 1).
   */
  readonly blendMode?: ClipBlendMode;
  /**
   * Smooth ease-out mix-out duration (ms) after a non-looping track 1 clip ends.
   * Defaults to 60ms if omitted and no mixDurationMs is supplied to setAnimation.
   */
  readonly fadeOutMs?: number;
  readonly timelines: readonly BoneTimeline[];
}

export type TrackIndex = 0 | 1;

/**
 * Runtime state snapshot for one animation track (track 0 = base loop, track 1 = overlay burst).
 */
export interface AnimationTrack {
  readonly track: TrackIndex;
  clipName: string | null;
  active: boolean;
  loop: boolean;
  timeMs: number;
  durationMs: number;
  weight: number;
  mixDurationMs: number;
  mixElapsedMs: number;
  fadeOutMs: number;
  fadingOut: boolean;
}

export type AnimationTrackView = Readonly<AnimationTrack>;

/**
 * Character cosmetic / companion loadout descriptor for runtime swapping
 * (outfits, gun skins, core companion pet, and future mercenary slots).
 */
export interface HeroLoadout {
  readonly outfitId: string;
  readonly weaponSkinId: GunSkinId;
  readonly corePetId: CoreId | null;
  readonly mercenaryIds?: readonly string[];
}

/**
 * Flexible texture lookup accepting either a Pixi Spritesheet.textures dictionary
 * or a custom resolver callback.
 */
export type TextureLookup =
  | Readonly<Record<string, Texture | undefined>>
  | ((key: string) => Texture | null | undefined);

export function resolveTexture(lookup: TextureLookup, key: string | null): Texture | null {
  if (!key) return null;
  if (typeof lookup === 'function') {
    return lookup(key) ?? null;
  }
  return lookup[key] ?? null;
}

// ============================================================================
// Pluggable External Spine 4.3 Adapter Seam (100% MIT Zero-Dependency Stub)
// ============================================================================

/**
 * Backend-agnostic runtime character rig control interface.
 * Both native MIT SkeletalRig wrappers and any future licensed Spine 4.3 adapter
 * implement this contract so BattleScene never couples to a specific rig backend.
 */
export interface CharacterRigHandle {
  readonly id: string;
  readonly backend: 'native' | 'spine';
  readonly root: Container;
  setAnimation(
    track: TrackIndex,
    clipName: string,
    loop: boolean,
    mixDurationMs?: number,
  ): void;
  setBoneAimOffset?(
    boneName: string,
    targetRad: number,
    minRad: number,
    maxRad: number,
    lerpFactor: number,
  ): void;
  setSlotTexture?(slotName: string, texture: Texture | null): void;
  setSkin?(skinName: string): void;
  getBoneLogicalPos?(boneName: string, out?: MutableVec2): Vec2 | null;
  update(dtMs: number): void;
  destroy(): void;
}

/**
 * Asset descriptor passed to an ExternalSpineAdapter when instantiating
 * licensed Spine (.skel / .atlas) characters at runtime.
 */
export interface SpineAssetDescriptor {
  readonly characterId: string;
  readonly spineVersion?: string;
  readonly skeletonUrl: string;
  readonly atlasUrl: string;
  readonly initialSkin?: string;
  readonly scale?: number;
}

/**
 * External Spine runtime adapter contract (e.g., Spine 4.3 + PixiJS v8 bridge).
 * Registered optionally at app startup if a commercial Spine Pro license is acquired.
 */
export interface ExternalSpineAdapter {
  readonly name: string;
  readonly runtimeVersion: string;
  supports(characterId: string, descriptor?: SpineAssetDescriptor): boolean;
  createRig(
    descriptor: SpineAssetDescriptor,
    options?: { readonly parent?: Container },
  ): CharacterRigHandle;
}

/**
 * Pluggable registry for external Spine adapters.
 * Ships empty by default so the runtime remains 100% MIT and zero-dependency.
 */
export class SpineAdapterRegistry {
  private readonly adapters: ExternalSpineAdapter[] = [];

  register(adapter: ExternalSpineAdapter): void {
    const existingIdx = this.adapters.findIndex((a) => a.name === adapter.name);
    if (existingIdx >= 0) {
      this.adapters[existingIdx] = adapter;
    } else {
      this.adapters.push(adapter);
    }
  }

  unregister(name: string): boolean {
    const idx = this.adapters.findIndex((a) => a.name === name);
    if (idx < 0) return false;
    this.adapters.splice(idx, 1);
    return true;
  }

  get(name: string): ExternalSpineAdapter | undefined {
    return this.adapters.find((a) => a.name === name);
  }

  list(): readonly ExternalSpineAdapter[] {
    return this.adapters;
  }

  resolve(
    characterId: string,
    descriptor?: SpineAssetDescriptor,
  ): ExternalSpineAdapter | null {
    for (let i = this.adapters.length - 1; i >= 0; i--) {
      const adapter = this.adapters[i]!;
      if (adapter.supports(characterId, descriptor)) {
        return adapter;
      }
    }
    return null;
  }

  tryCreateRig(
    descriptor: SpineAssetDescriptor,
    options?: { readonly parent?: Container },
  ): CharacterRigHandle | null {
    const adapter = this.resolve(descriptor.characterId, descriptor);
    if (!adapter) return null;
    return adapter.createRig(descriptor, options);
  }

  clear(): void {
    this.adapters.length = 0;
  }
}

/**
 * Default global Spine adapter registry singleton.
 */
export const spineAdapterRegistry = new SpineAdapterRegistry();
