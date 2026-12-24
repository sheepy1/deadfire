export {
  DEFAULT_BONE_POSE,
  SpineAdapterRegistry,
  resolveTexture,
  spineAdapterRegistry,
  type AnimationClip,
  type AnimationTrack,
  type AnimationTrackView,
  type BoneDef,
  type BoneKeyframe,
  type BonePose,
  type BoneTimeline,
  type CharacterRigHandle,
  type ClipBlendMode,
  type EaseCurve,
  type ExternalSpineAdapter,
  type HeroLoadout,
  type MutableVec2,
  type PartialBonePose,
  type RigBlendMode,
  type SlotDef,
  type SpineAssetDescriptor,
  type TextureLookup,
  type TrackIndex,
  type Vec2,
} from './types';

export {
  SkeletalRig,
  type BoneRuntimeView,
  type SkeletalRigConfig,
  type SlotRuntimeView,
} from './SkeletalRig';

export {
  HERO_DEFAULT_POS,
  HERO_DEFAULT_SCALE,
  HERO_MAX_TORSO_AIM_RAD,
  HERO_MAX_WEAPON_AIM_RAD,
  HERO_RECOIL_KICK_MS,
  HERO_RECOIL_PX,
  HERO_RECOIL_RECOVER_MS,
  HERO_RECOIL_TOTAL_MS,
  HeroRig,
  MERCENARY_SLOT_OFFSET,
  type HeroRigOptions,
} from './HeroRig';

export {
  CORE_PET_AURA_TINT,
  CORE_PET_DEFAULT_POS,
  CORE_PET_DEFAULT_SCALE,
  CORE_PET_SURGE_DURATION_MS,
  CORE_PET_SURGE_LUNGE_Y,
  CORE_PET_SURGE_PEAK_SCALE,
  CorePetRig,
  type CorePetRigOptions,
} from './CorePetRig';

export {
  BOSS_ENRAGE_HP_THRESHOLD,
  BOSS_SLAM_DURATION_MS,
  BOSS_SLAM_STRIKE_MS,
  BOSS_SLAM_TELEGRAPH_MS,
  BossRig,
  type BossMotionPhase,
  type BossMotionState,
  type BossRigOptions,
} from './BossRig';
