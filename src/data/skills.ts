import type {
  ActiveSkillId,
  CardRarity,
  ElementType,
  FallbackCardId,
  GunUpgradeId,
  SkillBranchExclusiveGroup,
  SkillUpgradeId,
  SynergyId,
  TargetMode,
} from './types';
import { COMBAT_ZONES } from './zones';

export const BASE_STATS = {
  ATK: 40,
  WALL_HP: 1000,
  CRIT_RATE: 0.05,
  CRIT_DMG: 1.5,
  MAX_CRIT_RATE: 0.9,
  MAX_CDR: 0.6,
  MAX_VULN_MULT: 2.5,
  GUN_FIRE_RATE: 2.4,
  GUN_BULLET_SPEED: 780,
  GUN_BASE_MAX_HITS: 1,
  GUN_MIN_MULT: 0.4,
  SKILL_RANK_DAMAGE_STEP: 0.16,
  MAX_ACTIVE_SKILL_SLOTS: 4,
  FREE_REROLLS_PER_RUN: 2,
  CLOSE_RANGE_PX: 320,
  ARENA_WIDTH: 540,
  ARENA_HEIGHT: 960,
  SPAWN_MIN_X: 42,
  SPAWN_MAX_X: 498,
  SPAWN_MIN_Y: -50,
  SPAWN_MAX_Y: 10,
  WALL_Y: 770,
  TURRET_X: 270,
  TURRET_Y: 818,
  HUD_SAFE_Y: 850,
  MAX_ACTIVE_ENEMIES: 300,
  BOMBER_EXPLODE_DIST: 65,
  SPITTER_STOP_Y: 340,
  LAVA_ORB_AUTO_INTERCEPT_Y: 480,
  EMERGENCY_PULSE_KNOCKBACK: 260,
  EMERGENCY_PULSE_HEAL_RATIO: 0.5,
  EMERGENCY_PULSE_INVULN_SEC: 3.0,
  FOCUS_DURATION_SEC: 3.0,
  EXECUTE_MAX_ATK_MULT: 120,
  EXECUTE_PEAK_DPS_ATK_MULT: 2.0,
  BOSS_BURN_TICK_ATK_CAP: 0.45,
} as const;

export function expNeed(level: number): number {
  return Math.round(45 + 22 * level + 6 * level * level);
}

export const DRAW_WEIGHTS = {
  newActiveSkill: 1.4,
  skillUpgrade: 1.2,
  gunBlue: 1.0,
  gunPurple: 0.75,
  synergy: 2.8,
} as const;

export const DRAW_WEIGHTS_V2 = {
  newActiveSkill: 1.3,
  t2FirstStack: 1.55,
  t2UpgradeStack: 1.05,
  t3BranchCapstone: 2.8,
  gunBlue: 0.85,
  gunPurple: 0.65,
  synergy: 2.8,
  coreAffinityMult: COMBAT_ZONES.CORE_AFFINITY_WEIGHT_MULT,
} as const;

export interface GunUpgradeDef {
  id: GunUpgradeId;
  name: string;
  rarity: 'blue' | 'purple';
  maxStacks: number;
  description: string;
}

export const GUN_UPGRADES: readonly GunUpgradeDef[] = [
  {
    id: 'gun_dmg',
    name: '高能弹药',
    rarity: 'blue',
    maxStacks: 4,
    description: '主武器伤害 +45%',
  },
  {
    id: 'gun_volley',
    name: '齐射增幅',
    rarity: 'purple',
    maxStacks: 2,
    description: '主武器齐射弹道 +1（并排齐射火力，单发伤害 -10%）',
  },
  {
    id: 'gun_burst',
    name: '连发枪机',
    rarity: 'purple',
    maxStacks: 2,
    description: '每次开火额外连发 +1 枚子弹（单发伤害 -10%）',
  },
  {
    id: 'gun_pierce',
    name: '穿甲弹芯',
    rarity: 'blue',
    maxStacks: 2,
    description: '主武器穿透目标 +1（可直接击穿铁门盾卫格挡）',
  },
  {
    id: 'gun_split',
    name: '碎裂弹头',
    rarity: 'purple',
    maxStacks: 1,
    description: '命中后向两侧分裂 2 枚弹片（每枚造成 45% 主武器伤害）',
  },
  {
    id: 'gun_ricochet',
    name: '弹射跳弹',
    rarity: 'purple',
    maxStacks: 2,
    description: '命中后自动向附近敌人弹射 +1 次（70% 主武器伤害）',
  },
  {
    id: 'gun_explode',
    name: '爆裂弹头',
    rarity: 'purple',
    maxStacks: 1,
    description: '命中触发小范围爆炸（55% 主武器伤害，解锁「传火子弹」前置）',
  },
  {
    id: 'gun_crit',
    name: '精密瞄具',
    rarity: 'blue',
    maxStacks: 2,
    description: '主武器暴击率 +15%，暴击伤害 +30%',
  },
  {
    id: 'gun_range',
    name: '精密长管',
    rarity: 'blue',
    maxStacks: 2,
    description: '延伸步枪有效射程，僵尸还在更远处就会提前遭到拦截',
  },
];

export const GUN_UPGRADE_MAP: Readonly<Record<GunUpgradeId, GunUpgradeDef>> = Object.fromEntries(
  GUN_UPGRADES.map((u) => [u.id, u]),
) as Record<GunUpgradeId, GunUpgradeDef>;

export interface ActiveSkillDef {
  id: ActiveSkillId;
  tier: 1;
  rarity: 'blue';
  maxStacks: 1;
  name: string;
  element: ElementType;
  canHitAir: boolean;
  baseTriggerY: number;
  minTriggerY: number;
  targetMode: TargetMode;
  baseCooldownSec: number;
  baseMult: number;
  hitsPerCast: number;
  highFreqProcMult: number;
  description: string;
}

export const ACTIVE_SKILLS: readonly ActiveSkillDef[] = [
  {
    id: 'thermobaric',
    tier: 1,
    rarity: 'blue',
    maxStacks: 1,
    name: '温压弹',
    element: 'fire',
    canHitAir: true,
    baseTriggerY: 195,
    minTriggerY: COMBAT_ZONES.GLOBAL_MIN_TRIGGER_Y,
    targetMode: 'densest_cluster',
    baseCooldownSec: 4.0,
    baseMult: 1.62,
    hitsPerCast: 1,
    highFreqProcMult: 1.0,
    description: '向尸潮密集处高抛发射烈焰炮弹，落地引发爆轰、灼烧与击退',
  },
  {
    id: 'dry_ice',
    tier: 1,
    rarity: 'blue',
    maxStacks: 1,
    name: '干冰弹',
    element: 'ice',
    canHitAir: true,
    baseTriggerY: 245,
    minTriggerY: COMBAT_ZONES.GLOBAL_MIN_TRIGGER_Y,
    targetMode: 'closest_wall',
    baseCooldownSec: 3.15,
    baseMult: 1.32,
    hitsPerCast: 1,
    highFreqProcMult: 1.0,
    description: '射出中程穿透冰锥，大幅减速并概率冻结逼近的僵尸',
  },
  {
    id: 'emp_strike',
    tier: 1,
    rarity: 'blue',
    maxStacks: 1,
    name: '电磁穿刺',
    element: 'electric',
    canHitAir: true,
    baseTriggerY: 160,
    minTriggerY: COMBAT_ZONES.GLOBAL_MIN_TRIGGER_Y,
    targetMode: 'farthest_threat',
    baseCooldownSec: 4.24,
    baseMult: 1.82,
    hitsPerCast: 1,
    highFreqProcMult: 1.0,
    description: '全场远程点名落雷，专治后排与飞行怪物并附加麻痹感电',
  },
  {
    id: 'beam_ray',
    tier: 1,
    rarity: 'blue',
    maxStacks: 1,
    name: '高能射线',
    element: 'energy',
    canHitAir: true,
    baseTriggerY: 230,
    minTriggerY: COMBAT_ZONES.GLOBAL_MIN_TRIGGER_Y,
    targetMode: 'highest_hp',
    baseCooldownSec: 5.05,
    baseMult: 0.5,
    hitsPerCast: 7,
    highFreqProcMult: 0.25,
    description: '发射动态追踪激光束，紧盯高血目标连续灼烧',
  },
  {
    id: 'cyclone',
    tier: 1,
    rarity: 'blue',
    maxStacks: 1,
    name: '旋风加农',
    element: 'wind',
    canHitAir: true,
    baseTriggerY: 215,
    minTriggerY: 115,
    targetMode: 'densest_cluster',
    baseCooldownSec: 6.12,
    baseMult: 0.4,
    hitsPerCast: 9,
    highFreqProcMult: 0.25,
    description: '召唤主动追踪尸潮的游走龙卷风，将敌人旋入风眼切割',
  },
  {
    id: 'armored_car',
    tier: 1,
    rarity: 'blue',
    maxStacks: 1,
    name: '重装装甲车',
    element: 'physical',
    canHitAir: false,
    baseTriggerY: COMBAT_ZONES.CAR_BASE_TRIGGER_Y,
    minTriggerY: COMBAT_ZONES.CAR_MIN_TRIGGER_Y,
    targetMode: 'breach_defense',
    baseCooldownSec: 6.75,
    baseMult: 1.4,
    hitsPerCast: 4,
    highFreqProcMult: 1.0,
    description: '地面僵尸逼近中近防线时轰鸣出击，沉重顶推一路清街',
  },
  {
    id: 'drone_strike',
    tier: 1,
    rarity: 'blue',
    maxStacks: 1,
    name: '巡航无人机',
    element: 'ordnance',
    canHitAir: true,
    baseTriggerY: 170,
    minTriggerY: COMBAT_ZONES.GLOBAL_MIN_TRIGGER_Y,
    targetMode: 'anti_air_priority',
    baseCooldownSec: 5.88,
    baseMult: 0.87,
    hitsPerCast: 6,
    highFreqProcMult: 1.0,
    description: '派出无人机飞入战场绕敌盘旋，优先猎杀飞蝠、熔岩弹与精英',
  },
];

export const ACTIVE_SKILL_MAP: Readonly<Record<ActiveSkillId, ActiveSkillDef>> = Object.fromEntries(
  ACTIVE_SKILLS.map((s) => [s.id, s]),
) as Record<ActiveSkillId, ActiveSkillDef>;

export const ELEMENTAL_SKILL_IDS: readonly ActiveSkillId[] = [
  'thermobaric',
  'dry_ice',
  'emp_strike',
  'beam_ray',
  'cyclone',
];

export interface SkillUpgradeDef {
  id: SkillUpgradeId;
  skillId: ActiveSkillId;
  tier: 2 | 3;
  name: string;
  rarity: 'blue' | 'purple' | 'amber';
  maxStacks: number;
  prereqUpgradeId?: SkillUpgradeId;
  exclusiveGroup?: SkillBranchExclusiveGroup;
  description: string;
}

export const SKILL_UPGRADES: readonly SkillUpgradeDef[] = [
  // thermobaric (3 T2 + 2 T3)
  {
    id: 'thermo_radius',
    skillId: 'thermobaric',
    tier: 2,
    name: '冲击扩容',
    rarity: 'blue',
    maxStacks: 2,
    description: '爆炸范围显著扩大，击退力道更强',
  },
  {
    id: 'thermo_burn',
    skillId: 'thermobaric',
    tier: 2,
    name: '铝热残焰',
    rarity: 'purple',
    maxStacks: 2,
    description: '烈焰灼烧威力提升且持续更久',
  },
  {
    id: 'thermo_extra',
    skillId: 'thermobaric',
    tier: 2,
    name: '连发温压',
    rarity: 'purple',
    maxStacks: 2,
    description: '每次额外连射一枚温压弹，覆盖更大范围',
  },
  {
    id: 'thermo_branch_fuel',
    skillId: 'thermobaric',
    tier: 3,
    name: '封路油海',
    rarity: 'amber',
    maxStacks: 1,
    prereqUpgradeId: 'thermo_radius',
    exclusiveGroup: 'thermobaric_branch',
    description: '炮弹落地泼洒熊熊燃烧的油海，持续灼烧并拖慢经过的僵尸',
  },
  {
    id: 'thermo_branch_cluster',
    skillId: 'thermobaric',
    tier: 3,
    name: '子母爆弹',
    rarity: 'amber',
    maxStacks: 1,
    prereqUpgradeId: 'thermo_burn',
    exclusiveGroup: 'thermobaric_branch',
    description: '主弹爆开时向四周甩出三枚小燃弹，形成连环轰炸',
  },

  // dry_ice (3 T2 + 2 T3)
  {
    id: 'ice_pierce',
    skillId: 'dry_ice',
    tier: 2,
    name: '深寒贯穿',
    rarity: 'blue',
    maxStacks: 2,
    description: '冰锥可穿透更多敌人，冻结几率大幅提升',
  },
  {
    id: 'ice_freeze_dur',
    skillId: 'dry_ice',
    tier: 2,
    name: '脆裂深冻',
    rarity: 'purple',
    maxStacks: 2,
    description: '冻结更久，解冻瞬间炸出碎冰伤并令敌人变得更脆',
  },
  {
    id: 'ice_extra',
    skillId: 'dry_ice',
    tier: 2,
    name: '齐射冰锥',
    rarity: 'purple',
    maxStacks: 2,
    description: '每次同时平行射出更多冰锥，稳稳封锁宽阔路面',
  },
  {
    id: 'ice_branch_boomerang',
    skillId: 'dry_ice',
    tier: 3,
    name: '往复冰刃',
    rarity: 'amber',
    maxStacks: 1,
    prereqUpgradeId: 'ice_pierce',
    exclusiveGroup: 'dry_ice_branch',
    description: '冰锥抵达尽头或穿满后调头飞回，来回穿透整条路上的尸潮',
  },
  {
    id: 'ice_branch_beacon',
    skillId: 'dry_ice',
    tier: 3,
    name: '极寒信标',
    rarity: 'amber',
    maxStacks: 1,
    prereqUpgradeId: 'ice_freeze_dur',
    exclusiveGroup: 'dry_ice_branch',
    description: '命中时投下冰暴信标，周期性震荡冻住周围尸潮',
  },

  // emp_strike (3 T2 + 2 T3)
  {
    id: 'emp_chain',
    skillId: 'emp_strike',
    tier: 2,
    name: '连锁电弧',
    rarity: 'purple',
    maxStacks: 2,
    description: '落雷命中后在周围尸潮间连续跳跃传导',
  },
  {
    id: 'emp_shock',
    skillId: 'emp_strike',
    tier: 2,
    name: '神经麻痹',
    rarity: 'purple',
    maxStacks: 2,
    description: '麻痹打断更久，被感电的敌人承受显著额外伤害',
  },
  {
    id: 'emp_cd',
    skillId: 'emp_strike',
    tier: 2,
    name: '电容速充',
    rarity: 'blue',
    maxStacks: 2,
    description: '加快充能速度，更频繁地劈落高压天雷',
  },
  {
    id: 'emp_branch_orb',
    skillId: 'emp_strike',
    tier: 3,
    name: '跃迁电球',
    rarity: 'amber',
    maxStacks: 1,
    prereqUpgradeId: 'emp_chain',
    exclusiveGroup: 'emp_strike_branch',
    description: '劈落同时释放两颗游走电球，在怪群间高速弹跳拉起电弧',
  },
  {
    id: 'emp_branch_matrix',
    skillId: 'emp_strike',
    tier: 3,
    name: '高压电网',
    rarity: 'amber',
    maxStacks: 1,
    prereqUpgradeId: 'emp_shock',
    exclusiveGroup: 'emp_strike_branch',
    description: '落雷后拉起一段高压电网，持续灼烧并减速穿越的敌人',
  },

  // beam_ray (3 T2 + 2 T3)
  {
    id: 'beam_dur',
    skillId: 'beam_ray',
    tier: 2,
    name: '持续照射',
    rarity: 'purple',
    maxStacks: 2,
    description: '大幅延长激光照射时间，打出更多段连击',
  },
  {
    id: 'beam_width',
    skillId: 'beam_ray',
    tier: 2,
    name: '广域光束',
    rarity: 'blue',
    maxStacks: 2,
    description: '光束变得更粗更宽，并缩短再次发射间隔',
  },
  {
    id: 'beam_extra',
    skillId: 'beam_ray',
    tier: 2,
    name: '折射副束',
    rarity: 'purple',
    maxStacks: 2,
    description: '额外并发一道追踪副光束，同时烧灼多个目标',
  },
  {
    id: 'beam_branch_focus',
    skillId: 'beam_ray',
    tier: 3,
    name: '焦点熔毁',
    rarity: 'amber',
    maxStacks: 1,
    prereqUpgradeId: 'beam_dur',
    exclusiveGroup: 'beam_ray_branch',
    description: '锁定同一目标越烧越痛，蓄热后在焦点引发高能爆破',
  },
  {
    id: 'beam_branch_sweep',
    skillId: 'beam_ray',
    tier: 3,
    name: '棱镜扫射',
    rarity: 'amber',
    maxStacks: 1,
    prereqUpgradeId: 'beam_width',
    exclusiveGroup: 'beam_ray_branch',
    description: '光束转为扇面来回扫射，并在命中处自动折射分叉打击周边',
  },

  // cyclone (3 T2 + 2 T3)
  {
    id: 'cyclone_size',
    skillId: 'cyclone',
    tier: 2,
    name: '涡流扩张',
    rarity: 'blue',
    maxStacks: 2,
    description: '龙卷风体型扩大，吸扯聚怪力道大幅提升',
  },
  {
    id: 'cyclone_dur',
    skillId: 'cyclone',
    tier: 2,
    name: '持久气旋',
    rarity: 'purple',
    maxStacks: 2,
    description: '龙卷风在场上停留更久，连续卷杀多波敌人',
  },
  {
    id: 'cyclone_extra',
    skillId: 'cyclone',
    tier: 2,
    name: '双生龙卷',
    rarity: 'purple',
    maxStacks: 1,
    description: '每次同时派出两道龙卷风，分别追踪不同尸潮',
  },
  {
    id: 'cyclone_branch_vortex',
    skillId: 'cyclone',
    tier: 3,
    name: '暴风聚核',
    rarity: 'amber',
    maxStacks: 1,
    prereqUpgradeId: 'cyclone_size',
    exclusiveGroup: 'cyclone_branch',
    description: '卷旋引力极致增强，被困在风眼里的敌人变得更易受伤',
  },
  {
    id: 'cyclone_branch_blade',
    skillId: 'cyclone',
    tier: 3,
    name: '漫游风刃',
    rarity: 'amber',
    maxStacks: 1,
    prereqUpgradeId: 'cyclone_dur',
    exclusiveGroup: 'cyclone_branch',
    description: '龙卷风高速穿梭战场，并不断向四周甩出锋利风刃',
  },

  // armored_car (3 T2 + 2 T3)
  {
    id: 'car_fleet',
    skillId: 'armored_car',
    tier: 2,
    name: '钢铁车队',
    rarity: 'purple',
    maxStacks: 2,
    description: '每次出动更多并排战车，封锁整条公路',
  },
  {
    id: 'car_stun',
    skillId: 'armored_car',
    tier: 2,
    name: '震荡冲撞',
    rarity: 'purple',
    maxStacks: 1,
    description: '战车碾压将地面敌人撞得头晕眼花，短时间内无法前进',
  },
  {
    id: 'car_patrol',
    skillId: 'armored_car',
    tier: 2,
    name: '前线巡逻',
    rarity: 'blue',
    maxStacks: 2,
    description: '放宽出击警戒线，更早冲出去清扫远程毒液怪与中场尸潮',
  },
  {
    id: 'car_branch_dozer',
    skillId: 'armored_car',
    tier: 3,
    name: '钢铁推土墙',
    rarity: 'amber',
    maxStacks: 1,
    prereqUpgradeId: 'car_fleet',
    exclusiveGroup: 'armored_car_branch',
    description: '战车加装宽幅重铲，顶开大群僵尸不减速，终点重震眩晕',
  },
  {
    id: 'car_branch_gunner',
    skillId: 'armored_car',
    tier: 3,
    name: '武装突击车',
    rarity: 'amber',
    maxStacks: 1,
    prereqUpgradeId: 'car_stun',
    exclusiveGroup: 'armored_car_branch',
    description: '车顶架设双联机枪，边推土边扫射四周与空中的怪物',
  },

  // drone_strike (3 T2 + 2 T3)
  {
    id: 'drone_salvo',
    skillId: 'drone_strike',
    tier: 2,
    name: '集束扩装',
    rarity: 'purple',
    maxStacks: 2,
    description: '无人机携带更多弹药，在空中连续倾泻火力',
  },
  {
    id: 'drone_count',
    skillId: 'drone_strike',
    tier: 2,
    name: '僚机编队',
    rarity: 'purple',
    maxStacks: 2,
    description: '每次同时派出多架无人机交错盘旋，火力覆盖更稳',
  },
  {
    id: 'drone_cd',
    skillId: 'drone_strike',
    tier: 2,
    name: '快速整备',
    rarity: 'blue',
    maxStacks: 2,
    description: '缩短返航整备时间，让空中火力更早再次进场',
  },
  {
    id: 'drone_branch_bomber',
    skillId: 'drone_strike',
    tier: 3,
    name: '重型轰炸',
    rarity: 'amber',
    maxStacks: 1,
    prereqUpgradeId: 'drone_salvo',
    exclusiveGroup: 'drone_strike_branch',
    description: '改投重型范围爆弹，对密集的地面僵尸群造成毁灭轰炸',
  },
  {
    id: 'drone_branch_hunter',
    skillId: 'drone_strike',
    tier: 3,
    name: '制空蜂群',
    rarity: 'amber',
    maxStacks: 1,
    prereqUpgradeId: 'drone_count',
    exclusiveGroup: 'drone_strike_branch',
    description: '换装高速猎杀激光并增加备弹，专门追击飞行怪、熔岩弹与强力首领',
  },
];

export const SKILL_UPGRADE_MAP: Readonly<Record<SkillUpgradeId, SkillUpgradeDef>> = Object.fromEntries(
  SKILL_UPGRADES.map((u) => [u.id, u]),
) as Record<SkillUpgradeId, SkillUpgradeDef>;

export interface FallbackCardDef {
  id: FallbackCardId;
  name: string;
  rarity: CardRarity;
  description: string;
}

export const FALLBACK_CARDS: readonly FallbackCardDef[] = [
  {
    id: 'fallback_atk',
    name: '战地火力超频',
    rarity: 'green',
    description: '全场主武器与技能全局增伤 +8%（可无限叠加）',
  },
  {
    id: 'fallback_heal',
    name: '防线应急抢修',
    rarity: 'green',
    description: '立即回复城墙 20% 最大血量',
  },
  {
    id: 'fallback_crit',
    name: '暴伤增幅芯片',
    rarity: 'green',
    description: '全伤害暴击倍率 +18%（可无限叠加）',
  },
];

export const FALLBACK_CARD_MAP: Readonly<Record<FallbackCardId, FallbackCardDef>> = Object.fromEntries(
  FALLBACK_CARDS.map((c) => [c.id, c]),
) as Record<FallbackCardId, FallbackCardDef>;

export interface SynergyDef {
  id: SynergyId;
  name: string;
  element: ElementType;
  prereqs: readonly (ActiveSkillId | GunUpgradeId | SkillUpgradeId)[];
  /** Special rule for #24 syn_elemental_chaos: any 2 of 5 elemental skills with skillRank >= 3 */
  anyTwoElementRank3?: boolean;
  /** Mutually exclusive group (e.g. 'gun_element' for spread_fire / frost_rifle / volt_rifle) */
  exclusiveGroup?: 'gun_element';
  description: string;
}

export const SYNERGIES: readonly SynergyDef[] = [
  {
    id: 'syn_spread_fire',
    name: '传火子弹',
    element: 'fire',
    prereqs: ['gun_explode', 'thermobaric'],
    exclusiveGroup: 'gun_element',
    description: '主武器转为烈焰子弹，命中引发火爆并点燃目标，燃烧的僵尸会持续向周围传染火焰',
  },
  {
    id: 'syn_thermo_nova',
    name: '超新星爆燃',
    element: 'fire',
    prereqs: ['thermo_radius', 'thermo_burn'],
    description: '温压弹命中已点燃目标时引发超大范围热能核爆，造成 1.8 倍温压弹伤害',
  },
  {
    id: 'syn_frost_rifle',
    name: '急冻枪弹',
    element: 'ice',
    prereqs: ['gun_pierce', 'dry_ice'],
    exclusiveGroup: 'gun_element',
    description: '主武器转为寒冰子弹，命中大幅减速敌人并有 18% 概率直接冻结',
  },
  {
    id: 'syn_ice_shatter',
    name: '极寒冰爆',
    element: 'ice',
    prereqs: ['ice_pierce', 'ice_freeze_dur'],
    description: '干冰弹命中冻结目标时触发大范围冰晶碎裂，造成 1.6 倍伤害并减速周围尸潮',
  },
  {
    id: 'syn_volt_rifle',
    name: '电磁子弹',
    element: 'electric',
    prereqs: ['gun_ricochet', 'emp_strike'],
    exclusiveGroup: 'gun_element',
    description: '主武器转为雷电子弹，每次跳弹都会迸发范围电弧并附加感电易伤',
  },
  {
    id: 'syn_arc_storm',
    name: '跃迁电子风暴',
    element: 'electric',
    prereqs: ['emp_chain', 'emp_shock'],
    description: '电磁穿刺额外释放 4 枚游走球形闪电，持续电击并麻痹沿途僵尸',
  },
  {
    id: 'syn_melt_focus',
    name: '聚能炙烤',
    element: 'fire',
    prereqs: ['beam_ray', 'thermobaric'],
    description: '高能射线照射燃烧目标时伤害大幅提升至 1.8 倍，并每秒引爆一圈烈焰火环',
  },
  {
    id: 'syn_prism_beam',
    name: '冰晶折射阵列',
    element: 'ice',
    prereqs: ['beam_ray', 'dry_ice'],
    description: '高能射线命中冻结目标时，向周围 3 名敌人折射额外激光副束',
  },
  {
    id: 'syn_overcharge_beam',
    name: '超载离子炮',
    element: 'electric',
    prereqs: ['beam_dur', 'emp_strike'],
    description: '高能射线末端引爆强力电磁冲击，每段对精英与首领额外造成百分比真实伤害',
  },
  {
    id: 'syn_fire_tornado',
    name: '炼狱火龙卷',
    element: 'fire',
    prereqs: ['cyclone', 'thermobaric'],
    description: '旋风加农进化为炼狱火龙卷：伤害提升至 1.75 倍并持续点燃卷入的尸潮',
  },
  {
    id: 'syn_blizzard_vortex',
    name: '极地冰风暴',
    element: 'ice',
    prereqs: ['cyclone', 'dry_ice'],
    description: '旋风加农进化为极地暴风雪：持续叠加寒霜，叠满直接冻结风眼内全体敌人',
  },
  {
    id: 'syn_thunder_vortex',
    name: '雷暴气旋',
    element: 'electric',
    prereqs: ['cyclone', 'emp_strike'],
    description: '龙卷风运转期间不断向周围敌人劈落高压闪电，造成范围雷伤并附加感电',
  },
  {
    id: 'syn_scorched_convoy',
    name: '焦土重装车队',
    element: 'fire',
    prereqs: ['armored_car', 'thermobaric'],
    description: '装甲车驶过后留下熊熊焦土火带，持续灼烧并减速经过的地面僵尸',
  },
  {
    id: 'syn_cryo_plow',
    name: '极寒破冰铲',
    element: 'ice',
    prereqs: ['armored_car', 'dry_ice'],
    description: '装甲车撞击可冻结目标 1.5 秒；碾压已被冻结的敌人触发 2.2 倍碎冰重击',
  },
  {
    id: 'syn_tesla_ram',
    name: '特斯拉冲锋车',
    element: 'electric',
    prereqs: ['armored_car', 'emp_strike'],
    description: '装甲车行进时持续向两侧释放高压电弧（可打击空中目标）并附加感电',
  },
  {
    id: 'syn_napalm_drone',
    name: '凝固汽油轰炸',
    element: 'fire',
    prereqs: ['drone_strike', 'thermobaric'],
    description: '无人机改投凝固汽油弹，落地燃起大片持续 3.5 秒的烈焰火海',
  },
  {
    id: 'syn_cryo_drone',
    name: '寒霜支援群',
    element: 'ice',
    prereqs: ['drone_strike', 'dry_ice'],
    description: '无人机投掷大范围冷媒冰雾大幅减速敌人，并延长全场所有冻结时间',
  },
  {
    id: 'syn_emp_swarm',
    name: '电磁蜂群超载',
    element: 'electric',
    prereqs: ['drone_strike', 'emp_strike'],
    description: '无人机攻击感电目标射速翻倍，命中触发连锁电击，对精英与空军伤害 +65%',
  },
  {
    id: 'syn_gatling_overdrive',
    name: '风暴倾泻',
    element: 'physical',
    prereqs: ['gun_volley', 'gun_burst'],
    description: '主武器射速大幅提升 35%，每第 5 轮倾泻一排 5 发高穿透弹幕',
  },
  {
    id: 'syn_shrapnel_storm',
    name: '破片暴雨',
    element: 'physical',
    prereqs: ['gun_split', 'gun_explode'],
    description: '主武器分裂出的每枚小弹片命中后同样触发范围爆裂伤害',
  },
  {
    id: 'syn_orbital_laser',
    name: '轨道打击信标',
    element: 'energy',
    prereqs: ['beam_width', 'drone_strike'],
    description: '无人机每隔 6 秒锁定血量最高的敌人，呼叫天基巨型轨道光束轰击',
  },
  {
    id: 'syn_wind_blade',
    name: '真空风刃',
    element: 'wind',
    prereqs: ['cyclone_size', 'gun_pierce'],
    description: '主武器子弹穿过龙卷风时裂变为 3 道高速穿透风刃，伤害提升至 1.5 倍',
  },
  {
    id: 'syn_doomsday_convoy',
    name: '末日重坦连队',
    element: 'physical',
    prereqs: ['car_fleet', 'car_stun'],
    description: '每次出击额外追加 1 辆重型旗舰主战坦克，碾压伤害 1.5 倍并直接斩杀残血普通怪',
  },
  {
    id: 'syn_elemental_chaos',
    name: '混沌反应堆',
    element: 'energy',
    prereqs: [],
    anyTwoElementRank3: true,
    description: '敌人同时身中 2 种以上元素异常时，每秒引发元素坍缩爆炸（无视元素抗性）',
  },
];

export const SYNERGY_MAP: Readonly<Record<SynergyId, SynergyDef>> = Object.fromEntries(
  SYNERGIES.map((s) => [s.id, s]),
) as Record<SynergyId, SynergyDef>;
