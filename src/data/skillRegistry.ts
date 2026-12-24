import type {
  ActiveSkillId,
  ElementType,
  ReservedV04SkillId,
  SkillPhysicsModel,
  TargetMode,
} from './types';
import { COMBAT_ZONES } from './zones';

/**
 * Unified skill mechanics contract (02 §4).
 * Covers all 7 active v0.3.1 skills and 3 reserved v0.4 expansion slots.
 */
export interface SkillMechanicsSpec {
  readonly id: ActiveSkillId | ReservedV04SkillId;
  readonly element: ElementType;
  readonly canHitAir: boolean;
  readonly baseTriggerY: number;
  readonly minTriggerY: number;
  readonly targetMode: TargetMode;
  readonly baseCooldownSec: number;
  readonly baseMult: number;
  readonly highFreqProcMult: number;
  readonly physicsModel: SkillPhysicsModel;
  readonly supportsRangeExpand: boolean;
  readonly status: 'active_v03' | 'reserved_v04';
}

export interface ActiveSkillMechanicsSpec extends SkillMechanicsSpec {
  readonly id: ActiveSkillId;
  readonly status: 'active_v03';
}

export interface ReservedV04SkillSpec extends SkillMechanicsSpec {
  readonly id: ReservedV04SkillId;
  readonly status: 'reserved_v04';
  readonly name: string;
  readonly description: string;
  readonly v03PreviewUpgradeId:
    | 'thermo_branch_fuel'
    | 'ice_branch_beacon'
    | 'emp_branch_orb';
}

export const SKILL_MECHANICS_REGISTRY: Readonly<Record<ActiveSkillId, ActiveSkillMechanicsSpec>> = {
  thermobaric: {
    id: 'thermobaric',
    element: 'fire',
    canHitAir: true,
    baseTriggerY: 195,
    minTriggerY: COMBAT_ZONES.GLOBAL_MIN_TRIGGER_Y,
    targetMode: 'densest_cluster',
    baseCooldownSec: 4.0,
    baseMult: 1.62,
    highFreqProcMult: 1.0,
    physicsModel: 'projectile',
    supportsRangeExpand: true,
    status: 'active_v03',
  },
  dry_ice: {
    id: 'dry_ice',
    element: 'ice',
    canHitAir: true,
    baseTriggerY: 245,
    minTriggerY: COMBAT_ZONES.GLOBAL_MIN_TRIGGER_Y,
    targetMode: 'closest_wall',
    baseCooldownSec: 3.15,
    baseMult: 1.32,
    highFreqProcMult: 1.0,
    physicsModel: 'projectile',
    supportsRangeExpand: true,
    status: 'active_v03',
  },
  emp_strike: {
    id: 'emp_strike',
    element: 'electric',
    canHitAir: true,
    baseTriggerY: 160,
    minTriggerY: COMBAT_ZONES.GLOBAL_MIN_TRIGGER_Y,
    targetMode: 'farthest_threat',
    baseCooldownSec: 4.24,
    baseMult: 1.82,
    highFreqProcMult: 1.0,
    physicsModel: 'instant_strike',
    supportsRangeExpand: true,
    status: 'active_v03',
  },
  beam_ray: {
    id: 'beam_ray',
    element: 'energy',
    canHitAir: true,
    baseTriggerY: 230,
    minTriggerY: COMBAT_ZONES.GLOBAL_MIN_TRIGGER_Y,
    targetMode: 'highest_hp',
    baseCooldownSec: 5.05,
    baseMult: 0.5,
    highFreqProcMult: 0.25,
    physicsModel: 'beam_track',
    supportsRangeExpand: true,
    status: 'active_v03',
  },
  cyclone: {
    id: 'cyclone',
    element: 'wind',
    canHitAir: true,
    baseTriggerY: 215,
    minTriggerY: 115,
    targetMode: 'densest_cluster',
    baseCooldownSec: 6.12,
    baseMult: 0.4,
    highFreqProcMult: 0.25,
    physicsModel: 'orbital_vortex',
    supportsRangeExpand: true,
    status: 'active_v03',
  },
  armored_car: {
    id: 'armored_car',
    element: 'physical',
    canHitAir: false,
    baseTriggerY: COMBAT_ZONES.CAR_BASE_TRIGGER_Y,
    minTriggerY: COMBAT_ZONES.CAR_MIN_TRIGGER_Y,
    targetMode: 'breach_defense',
    baseCooldownSec: 6.75,
    baseMult: 1.4,
    highFreqProcMult: 1.0,
    physicsModel: 'heavy_plow',
    supportsRangeExpand: true,
    status: 'active_v03',
  },
  drone_strike: {
    id: 'drone_strike',
    element: 'ordnance',
    canHitAir: true,
    baseTriggerY: 170,
    minTriggerY: COMBAT_ZONES.GLOBAL_MIN_TRIGGER_Y,
    targetMode: 'anti_air_priority',
    baseCooldownSec: 5.88,
    baseMult: 0.87,
    highFreqProcMult: 1.0,
    physicsModel: 'orbit_drone',
    supportsRangeExpand: true,
    status: 'active_v03',
  },
};

export const RESERVED_V04_SKILLS: readonly ReservedV04SkillSpec[] = [
  {
    id: 'fuel_bomb',
    name: '燃油弹',
    element: 'fire',
    canHitAir: false,
    baseTriggerY: 340,
    minTriggerY: 180,
    targetMode: 'densest_cluster',
    baseCooldownSec: 4.5,
    baseMult: 0.72,
    highFreqProcMult: 0.25,
    physicsModel: 'ground_zone',
    supportsRangeExpand: true,
    status: 'reserved_v04',
    v03PreviewUpgradeId: 'thermo_branch_fuel',
    description: '高抛燃油桶在公路近中段泼洒封路火海，持续灼烧并拖慢经过的僵尸',
  },
  {
    id: 'frost_beacon',
    name: '冰暴发生器',
    element: 'ice',
    canHitAir: true,
    baseTriggerY: 220,
    minTriggerY: COMBAT_ZONES.GLOBAL_MIN_TRIGGER_Y,
    targetMode: 'densest_cluster',
    baseCooldownSec: 4.8,
    baseMult: 0.8,
    highFreqProcMult: 0.5,
    physicsModel: 'ground_zone',
    supportsRangeExpand: true,
    status: 'reserved_v04',
    v03PreviewUpgradeId: 'ice_branch_beacon',
    description: '向战场中段空投脉冲击冻信标，周期震荡深冻周围尸潮',
  },
  {
    id: 'arc_orb',
    name: '跃迁电子',
    element: 'electric',
    canHitAir: true,
    baseTriggerY: 130,
    minTriggerY: COMBAT_ZONES.GLOBAL_MIN_TRIGGER_Y,
    targetMode: 'farthest_threat',
    baseCooldownSec: 4.2,
    baseMult: 0.75,
    highFreqProcMult: 0.5,
    physicsModel: 'bounce_orb',
    supportsRangeExpand: true,
    status: 'reserved_v04',
    v03PreviewUpgradeId: 'emp_branch_orb',
    description: '释放高速跨屏弹跳电球，在敌群之间连续拉起高压电弧',
  },
];

export const RESERVED_V04_SKILL_MAP: Readonly<Record<ReservedV04SkillId, ReservedV04SkillSpec>> =
  Object.fromEntries(RESERVED_V04_SKILLS.map((s) => [s.id, s])) as Record<
    ReservedV04SkillId,
    ReservedV04SkillSpec
  >;

export const ALL_SKILL_MECHANICS_SPECS: readonly SkillMechanicsSpec[] = [
  ...Object.values(SKILL_MECHANICS_REGISTRY),
  ...RESERVED_V04_SKILLS,
];
