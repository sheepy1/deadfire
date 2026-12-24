import {
  EQUIP_SLOTS,
  type AchievementId,
  type ActiveSkillId,
  type CoreId,
  type ElementType,
  type EquipSlot,
  type GemAffixId,
  type GemRarity,
  type GunSkinId,
} from './types';
import { COMBAT_ZONES } from './zones';

export const MAX_EQUIP_LEVEL = 50;
export const MAX_WALL_LEVEL = 30;
export const WASH_PITY_THRESHOLD = 40;
export const RADIANT_DIAMOND_SINGLE = 100;
export const RADIANT_DIAMOND_TEN = 900;
export const RADIANT_MYTHIC_PITY = 40;

export interface EquipSlotDef {
  slot: EquipSlot;
  name: string;
  atkPerLevel: number;
  wallHpPerLevel: number;
}

export const EQUIP_SLOT_DEFS: readonly EquipSlotDef[] = [
  { slot: 'weapon', name: '突击步枪', atkPerLevel: 12, wallHpPerLevel: 0 },
  { slot: 'helmet', name: '战术头盔', atkPerLevel: 6, wallHpPerLevel: 0 },
  { slot: 'armor', name: '复合战甲', atkPerLevel: 0, wallHpPerLevel: 110 },
  { slot: 'bracer', name: '动力护臂', atkPerLevel: 8, wallHpPerLevel: 0 },
  { slot: 'boots', name: '推进战靴', atkPerLevel: 0, wallHpPerLevel: 80 },
  { slot: 'greaves', name: '外骨护腿', atkPerLevel: 5, wallHpPerLevel: 55 },
];

export const EQUIP_SLOT_MAP: Readonly<Record<EquipSlot, EquipSlotDef>> = Object.fromEntries(
  EQUIP_SLOT_DEFS.map((d) => [d.slot, d]),
) as Record<EquipSlot, EquipSlotDef>;

export function equipUpgradeCost(currentLevel: number): { gold: number; blueprints: number } {
  return {
    gold: Math.round(120 * Math.pow(1.16, currentLevel - 1)),
    blueprints: 2 + Math.floor(currentLevel * 0.6),
  };
}

export function equipUnlockedSockets(level: number): number {
  if (level >= 30) return 5;
  if (level >= 15) return 4;
  if (level >= 5) return 3;
  return 2;
}

export function wallUpgradeCost(currentLevel: number): number {
  return Math.round(150 * Math.pow(1.18, currentLevel - 1));
}

export function wallHpBonus(wallLevel: number): number {
  return 120 * Math.max(0, wallLevel - 1);
}

export function wallReflectMultiplier(wallLevel: number): number {
  return 0.35 * (1 + Math.max(0, wallLevel - 1) * 0.15);
}

export interface GemRarityDef {
  rarity: GemRarity;
  label: string;
  rank: number;
  color: string;
  decomposeGold: number;
  decomposeWashStones: number;
  washStoneCost: number;
  countsTowardWashPity: boolean;
  nextRarity: GemRarity | null;
}

export const GEM_RARITY_DEFS: readonly GemRarityDef[] = [
  {
    rarity: 'common',
    label: '精良',
    rank: 1,
    color: '#4ade80',
    decomposeGold: 20,
    decomposeWashStones: 0,
    washStoneCost: 0,
    countsTowardWashPity: false,
    nextRarity: 'rare',
  },
  {
    rarity: 'rare',
    label: '稀有',
    rank: 2,
    color: '#38bdf8',
    decomposeGold: 50,
    decomposeWashStones: 0,
    washStoneCost: 0,
    countsTowardWashPity: false,
    nextRarity: 'epic',
  },
  {
    rarity: 'epic',
    label: '史诗',
    rank: 3,
    color: '#c084fc',
    decomposeGold: 0,
    decomposeWashStones: 1,
    washStoneCost: 1,
    countsTowardWashPity: false,
    nextRarity: 'legendary',
  },
  {
    rarity: 'legendary',
    label: '传说',
    rank: 4,
    color: '#fb923c',
    decomposeGold: 0,
    decomposeWashStones: 3,
    washStoneCost: 2,
    countsTowardWashPity: true,
    nextRarity: 'mythic',
  },
  {
    rarity: 'mythic',
    label: '神话',
    rank: 5,
    color: '#f43f5e',
    decomposeGold: 0,
    decomposeWashStones: 8,
    washStoneCost: 3,
    countsTowardWashPity: true,
    nextRarity: null,
  },
];

export const GEM_RARITY_MAP: Readonly<Record<GemRarity, GemRarityDef>> = Object.fromEntries(
  GEM_RARITY_DEFS.map((r) => [r.rarity, r]),
) as Record<GemRarity, GemRarityDef>;

export interface GemAffixDef {
  id: GemAffixId;
  label: string;
  slots: readonly EquipSlot[];
  isT0: boolean;
  unit: 'flat' | 'percent';
  values: Readonly<Partial<Record<GemRarity, number>>>;
  description: string;
}

export const GEM_AFFIXES: readonly GemAffixDef[] = [
  {
    id: 'atk_flat',
    label: '固定攻击',
    slots: EQUIP_SLOTS,
    isT0: false,
    unit: 'flat',
    values: { common: 12, rare: 24, epic: 45, legendary: 85, mythic: 160 },
    description: '攻击力固定加成',
  },
  {
    id: 'atk_pct',
    label: '攻击增幅',
    slots: ['weapon', 'bracer'],
    isT0: false,
    unit: 'percent',
    values: { common: 4, rare: 7, epic: 12, legendary: 18, mythic: 28 },
    description: '总攻击力百分比提升',
  },
  {
    id: 'crit_rate',
    label: '暴击几率',
    slots: ['helmet', 'bracer'],
    isT0: true,
    unit: 'percent',
    values: { common: 2, rare: 4, epic: 6, legendary: 9, mythic: 14 },
    description: '暴击率提升（全局硬上限 90%）',
  },
  {
    id: 'crit_dmg',
    label: '暴击伤害',
    slots: ['weapon', 'helmet'],
    isT0: false,
    unit: 'percent',
    values: { common: 10, rare: 18, epic: 30, legendary: 48, mythic: 75 },
    description: '暴击伤害倍率提升',
  },
  {
    id: 'gun_volley_plus',
    label: '初始齐射',
    slots: ['weapon'],
    isT0: true,
    unit: 'flat',
    values: { legendary: 1, mythic: 1 },
    description: '主武器开局齐射 +1（不减单发倍率）',
  },
  {
    id: 'gun_pierce_plus',
    label: '初始穿透',
    slots: ['weapon', 'bracer'],
    isT0: true,
    unit: 'flat',
    values: { epic: 1, legendary: 1, mythic: 2 },
    description: '主武器开局穿透次数提升',
  },
  {
    id: 'cd_reduce',
    label: '冷却缩减',
    slots: ['helmet', 'boots'],
    isT0: true,
    unit: 'percent',
    values: { common: 2, rare: 4, epic: 6, legendary: 9, mythic: 13 },
    description: '全主动技能冷却缩减（全局硬上限 60%）',
  },
  {
    id: 'fire_dmg',
    label: '烈焰增伤',
    slots: ['weapon', 'greaves'],
    isT0: false,
    unit: 'percent',
    values: { common: 6, rare: 11, epic: 18, legendary: 28, mythic: 42 },
    description: '火元素伤害加成',
  },
  {
    id: 'ice_dmg',
    label: '极寒增伤',
    slots: ['weapon', 'greaves'],
    isT0: false,
    unit: 'percent',
    values: { common: 6, rare: 11, epic: 18, legendary: 28, mythic: 42 },
    description: '冰元素伤害加成',
  },
  {
    id: 'elec_dmg',
    label: '雷霆增伤',
    slots: ['weapon', 'bracer'],
    isT0: false,
    unit: 'percent',
    values: { common: 6, rare: 11, epic: 18, legendary: 28, mythic: 42 },
    description: '电元素伤害加成',
  },
  {
    id: 'energy_dmg',
    label: '高能增伤',
    slots: ['weapon', 'helmet'],
    isT0: false,
    unit: 'percent',
    values: { common: 6, rare: 11, epic: 18, legendary: 28, mythic: 42 },
    description: '能量元素伤害加成',
  },
  {
    id: 'wind_dmg',
    label: '疾风增伤',
    slots: ['boots', 'greaves'],
    isT0: false,
    unit: 'percent',
    values: { common: 6, rare: 11, epic: 18, legendary: 28, mythic: 42 },
    description: '风元素伤害加成',
  },
  {
    id: 'ordnance_dmg',
    label: '军械增伤',
    slots: ['bracer', 'helmet'],
    isT0: false,
    unit: 'percent',
    values: { common: 6, rare: 11, epic: 18, legendary: 28, mythic: 42 },
    description: '物理与军械双系伤害加成',
  },
  {
    id: 'boss_dmg',
    label: '首领克星',
    slots: ['weapon', 'greaves'],
    isT0: true,
    unit: 'percent',
    values: { common: 8, rare: 14, epic: 22, legendary: 35, mythic: 55 },
    description: '对精英与首领伤害加成',
  },
  {
    id: 'close_range_dmg',
    label: '近防压制',
    slots: ['armor', 'greaves'],
    isT0: false,
    unit: 'percent',
    values: { common: 6, rare: 12, epic: 20, legendary: 32, mythic: 48 },
    description: '对逼近城墙的近处敌人伤害提升',
  },
  {
    id: 'full_hp_dmg',
    label: '满血激发',
    slots: ['armor', 'boots'],
    isT0: false,
    unit: 'percent',
    values: { common: 5, rare: 9, epic: 15, legendary: 24, mythic: 38 },
    description: '防线血量 ≥90% 时全伤害提升',
  },
  {
    id: 'wall_hp_flat',
    label: '城墙加固',
    slots: ['armor', 'boots'],
    isT0: false,
    unit: 'flat',
    values: { common: 150, rare: 320, epic: 600, legendary: 1100, mythic: 2000 },
    description: '防线最大血量加成',
  },
  {
    id: 'wall_immune_hits',
    label: '护盾免疫',
    slots: ['armor', 'bracer'],
    isT0: true,
    unit: 'flat',
    values: { rare: 1, epic: 2, legendary: 4, mythic: 6 },
    description: '每局防线免疫前 N 次伤害',
  },
  {
    id: 'kill_heal_wall',
    label: '击杀修墙',
    slots: ['armor', 'boots'],
    isT0: true,
    unit: 'flat',
    values: { common: 2, rare: 4, epic: 8, legendary: 14, mythic: 24 },
    description: '击杀非召唤怪物回复防线血量',
  },
  {
    id: 'wave_heal_pct',
    label: '波次维修',
    slots: ['armor'],
    isT0: false,
    unit: 'percent',
    values: { common: 1, rare: 2, epic: 3.5, legendary: 5.5, mythic: 8 },
    description: '每波结束回复防线最大血量百分比',
  },
  {
    id: 'status_dur',
    label: '异常延展',
    slots: ['helmet', 'boots'],
    isT0: true,
    unit: 'percent',
    values: { common: 10, rare: 18, epic: 30, legendary: 45, mythic: 65 },
    description: '全部异常状态时长延长',
  },
  {
    id: 'debuff_dmg',
    label: '异常追击',
    slots: ['bracer', 'greaves'],
    isT0: false,
    unit: 'percent',
    values: { common: 6, rare: 11, epic: 18, legendary: 28, mythic: 42 },
    description: '对处于异常状态的目标增伤',
  },
  {
    id: 'execute_chance',
    label: '绝命秒杀',
    slots: ['greaves'],
    isT0: true,
    unit: 'percent',
    values: { epic: 0.8, legendary: 1.8, mythic: 3.5 },
    description: '命中非首领敌人时有概率直接秒杀',
  },
  {
    id: 'teleport_chance',
    label: '空间传送',
    slots: ['boots'],
    isT0: true,
    unit: 'percent',
    values: { epic: 1.5, legendary: 3.0, mythic: 5.0 },
    description: '命中非首领敌人时有概率将其传送回战场顶端',
  },
  {
    id: 'exp_bonus',
    label: '战术经验',
    slots: ['helmet'],
    isT0: false,
    unit: 'percent',
    values: { common: 6, rare: 12, epic: 20, legendary: 30, mythic: 45 },
    description: '局内经验获取速率提升',
  },
  {
    id: 'gun_range_pct',
    label: '步枪射程',
    slots: ['weapon'],
    isT0: false,
    unit: 'percent',
    values: { common: 6, rare: 10, epic: 14, legendary: 19, mythic: 25 },
    description: '步枪射程延伸',
  },
  {
    id: 'trigger_zone_expand',
    label: '警戒拓展',
    slots: ['boots'],
    isT0: false,
    unit: 'flat',
    values: { common: 20, rare: 35, epic: 55, legendary: 80, mythic: 110 },
    description: '技能警戒与出击距离向外拓展',
  },
];

export const GEM_AFFIX_MAP: Readonly<Record<GemAffixId, GemAffixDef>> = Object.fromEntries(
  GEM_AFFIXES.map((a) => [a.id, a]),
) as Record<GemAffixId, GemAffixDef>;

export function getEligibleAffixes(
  slot: EquipSlot,
  rarity: GemRarity,
  options?: { onlyT0?: boolean; excludeAffixId?: string },
): readonly GemAffixDef[] {
  return GEM_AFFIXES.filter((a) => {
    if (!a.slots.includes(slot)) return false;
    if (a.values[rarity] === undefined) return false;
    if (options?.onlyT0 && !a.isT0) return false;
    if (options?.excludeAffixId && a.id === options.excludeAffixId) return false;
    return true;
  });
}

export interface ChestConfig {
  id: 'normal' | 'radiant';
  name: string;
  rates: Readonly<Record<GemRarity, number>>;
  bonusBlueprintsPerPull: number;
  bonusGoldPerPull: number;
  tenPullMinRarity: GemRarity;
  mythicPityPulls: number | null;
}

export const CHEST_CONFIGS: Readonly<Record<'normal' | 'radiant', ChestConfig>> = {
  normal: {
    id: 'normal',
    name: '普通军需箱',
    rates: { common: 0.58, rare: 0.3, epic: 0.105, legendary: 0.015, mythic: 0 },
    bonusBlueprintsPerPull: 2,
    bonusGoldPerPull: 120,
    tenPullMinRarity: 'epic',
    mythicPityPulls: null,
  },
  radiant: {
    id: 'radiant',
    name: '璀璨军需箱',
    rates: { common: 0, rare: 0.42, epic: 0.43, legendary: 0.125, mythic: 0.025 },
    bonusBlueprintsPerPull: 5,
    bonusGoldPerPull: 300,
    tenPullMinRarity: 'legendary',
    mythicPityPulls: RADIANT_MYTHIC_PITY,
  },
};

export interface CoreDef {
  id: CoreId;
  name: string;
  unlockStage: number;
  startingSkillId: ActiveSkillId;
  /** Draw weight multiplier for this core's skill T2/T3 cards (1.45 per 03 §5.2) */
  affinityWeightMult: number;
  elementBonus?: { element: ElementType; pct: number };
  wallHpPctBonus?: number;
  /** core_thermo: parabolic flight duration multiplier (0.85) */
  thermoFlightTimeMult?: number;
  /** core_cryo: extra dry_ice max range (+60) */
  dryIceRangeBonusPx?: number;
  /** core_emp: reduced emp_strike telegraph duration (0.12s) */
  empTelegraphSec?: number;
  /** core_bastion: earlier armored_car alert line (+40) */
  carTriggerBonusPx?: number;
  /** core_bastion: extra armored_car plowing damage (+15%) */
  carPlowDmgBonusPct?: number;
  accentColor: string;
  description: string;
}

export const CORES: readonly CoreDef[] = [
  {
    id: 'core_thermo',
    name: '温压烈焰核',
    unlockStage: 3,
    startingSkillId: 'thermobaric',
    affinityWeightMult: COMBAT_ZONES.CORE_AFFINITY_WEIGHT_MULT,
    elementBonus: { element: 'fire', pct: 0.12 },
    thermoFlightTimeMult: 0.85,
    accentColor: '#ff6b2b',
    description: '开局自带温压弹，火系伤害提升，更易抽到温压强化且落弹更快',
  },
  {
    id: 'core_cryo',
    name: '极寒液氮核',
    unlockStage: 8,
    startingSkillId: 'dry_ice',
    affinityWeightMult: COMBAT_ZONES.CORE_AFFINITY_WEIGHT_MULT,
    elementBonus: { element: 'ice', pct: 0.12 },
    dryIceRangeBonusPx: 60,
    accentColor: '#38bdf8',
    description: '开局自带干冰弹，冰系伤害提升，更易抽到干冰强化且冰锥飞得更远',
  },
  {
    id: 'core_emp',
    name: '雷霆脉冲核',
    unlockStage: 13,
    startingSkillId: 'emp_strike',
    affinityWeightMult: COMBAT_ZONES.CORE_AFFINITY_WEIGHT_MULT,
    elementBonus: { element: 'electric', pct: 0.12 },
    empTelegraphSec: 0.12,
    accentColor: '#a855f7',
    description: '开局自带电磁穿刺，电系伤害提升，更易抽到电磁强化且落雷更快',
  },
  {
    id: 'core_bastion',
    name: '堡垒护盾核',
    unlockStage: 18,
    startingSkillId: 'armored_car',
    affinityWeightMult: COMBAT_ZONES.CORE_AFFINITY_WEIGHT_MULT,
    wallHpPctBonus: 0.2,
    carTriggerBonusPx: COMBAT_ZONES.CORE_BASTION_TRIGGER_BONUS_PX,
    carPlowDmgBonusPct: 0.15,
    accentColor: '#facc15',
    description: '开局自带重装装甲车，防线血量提升，更易抽到战车强化且更早出击威力更强',
  },
];

export const CORE_MAP: Readonly<Record<CoreId, CoreDef>> = Object.fromEntries(
  CORES.map((c) => [c.id, c]),
) as Record<CoreId, CoreDef>;

export interface GunSkinDef {
  id: GunSkinId;
  name: string;
  unlockStage: number;
  fireRateBonusPct: number;
  pierceBonus: number;
  volleyBonus: number;
  critRateBonus: number;
  critDmgBonus: number;
  accentColor: string;
  description: string;
}

export const GUN_SKINS: readonly GunSkinDef[] = [
  {
    id: 'standard_rifle',
    name: '先锋突击步枪',
    unlockStage: 0,
    fireRateBonusPct: 0,
    pierceBonus: 0,
    volleyBonus: 0,
    critRateBonus: 0,
    critDmgBonus: 0,
    accentColor: '#94a3b8',
    description: '标准战术步枪弹道',
  },
  {
    id: 'twin_gatling',
    name: '双联加特林',
    unlockStage: 5,
    fireRateBonusPct: 0.12,
    pierceBonus: 0,
    volleyBonus: 0,
    critRateBonus: 0,
    critDmgBonus: 0,
    accentColor: '#facc15',
    description: '射速 +12%，金色流光弹道',
  },
  {
    id: 'pulse_carbine',
    name: '脉冲电磁枪',
    unlockStage: 10,
    fireRateBonusPct: 0,
    pierceBonus: 1,
    volleyBonus: 0,
    critRateBonus: 0.06,
    critDmgBonus: 0,
    accentColor: '#38bdf8',
    description: '主武器穿透 +1，暴击率 +6%，青蓝脉冲弹道',
  },
  {
    id: 'frostfire_twin',
    name: '冰火双子炮',
    unlockStage: 20,
    fireRateBonusPct: 0,
    pierceBonus: 0,
    volleyBonus: 1,
    critRateBonus: 0,
    critDmgBonus: 0.25,
    accentColor: '#f97316',
    description: '主武器齐射 +1（不减伤），暴击伤害 +25%，红蓝双色弹道',
  },
];

export const GUN_SKIN_MAP: Readonly<Record<GunSkinId, GunSkinDef>> = Object.fromEntries(
  GUN_SKINS.map((s) => [s.id, s]),
) as Record<GunSkinId, GunSkinDef>;

export interface AchievementDef {
  id: AchievementId;
  name: string;
  points: number;
  description: string;
}

export const ACHIEVEMENTS: readonly AchievementDef[] = [
  { id: 'first_clear', name: '首战告捷', points: 10, description: '首次通关主线第 1 关' },
  { id: 'stage_5_clear', name: '突破防线', points: 20, description: '通关主线第 5 关并击败推土巨兽' },
  { id: 'stage_10_clear', name: '废土指挥官', points: 40, description: '通关主线第 10 关并击败雷霆母巢' },
  { id: 'stage_20_clear', name: '末日终结者', points: 100, description: '通关全部 20 关主线防线' },
  { id: 'perfect_defense', name: '铜墙铁壁', points: 30, description: '单局主线零失血完美通关' },
  { id: 'kill_1000', name: '割草达人', points: 20, description: '累计消灭 1,000 只僵尸' },
  { id: 'kill_10000', name: '尸潮清道夫', points: 50, description: '累计消灭 10,000 只僵尸' },
  { id: 'synergy_first', name: '元素共振', points: 20, description: '单局内首次触发金色协同进化' },
  { id: 'synergy_3_in_run', name: '究极流派', points: 40, description: '单局内同时集齐 3 条以上金色协同' },
  { id: 'red_gem_obtained', name: '红光出货', points: 50, description: '获得任意 1 颗神话（红色）宝石' },
  { id: 'endless_wave_20', name: '无尽生还者', points: 40, description: '无尽尸潮守卫突破第 20 波' },
  { id: 'endless_wave_50', name: '防线传说', points: 100, description: '无尽尸潮守卫突破第 50 波' },
];

export const ACHIEVEMENT_MAP: Readonly<Record<AchievementId, AchievementDef>> = Object.fromEntries(
  ACHIEVEMENTS.map((a) => [a.id, a]),
) as Record<AchievementId, AchievementDef>;
