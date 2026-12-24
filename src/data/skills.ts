import type {
  ActiveSkillId,
  CardRarity,
  ElementType,
  FallbackCardId,
  GunUpgradeId,
  SkillUpgradeId,
  SynergyId,
} from './types';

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
    description: '主武器基础倍率 +45%',
  },
  {
    id: 'gun_volley',
    name: '齐射增幅',
    rarity: 'purple',
    maxStacks: 2,
    description: '齐射弹道 +1（±6° 扇形，单发倍率 -10%）',
  },
  {
    id: 'gun_burst',
    name: '连发枪机',
    rarity: 'purple',
    maxStacks: 2,
    description: '每次射击连发 +1（间隔 0.06s，单发倍率 -10%）',
  },
  {
    id: 'gun_pierce',
    name: '穿甲弹芯',
    rarity: 'blue',
    maxStacks: 2,
    description: '主武器穿透 +1（可击穿铁门盾卫格挡）',
  },
  {
    id: 'gun_split',
    name: '碎裂弹头',
    rarity: 'purple',
    maxStacks: 1,
    description: '命中后分裂 2 枚小弹片（各 45% 倍率，±35°）',
  },
  {
    id: 'gun_ricochet',
    name: '弹射跳弹',
    rarity: 'purple',
    maxStacks: 2,
    description: '命中后向 110px 内敌人弹射 +1 次（70% 倍率）',
  },
  {
    id: 'gun_explode',
    name: '爆裂弹头',
    rarity: 'purple',
    maxStacks: 1,
    description: '命中触发 48px 范围爆炸（55% 倍率，传火前置）',
  },
  {
    id: 'gun_crit',
    name: '精密瞄具',
    rarity: 'blue',
    maxStacks: 2,
    description: '主武器暴击率 +15%，暴击伤害 +30%',
  },
];

export const GUN_UPGRADE_MAP: Readonly<Record<GunUpgradeId, GunUpgradeDef>> = Object.fromEntries(
  GUN_UPGRADES.map((u) => [u.id, u]),
) as Record<GunUpgradeId, GunUpgradeDef>;

export interface ActiveSkillDef {
  id: ActiveSkillId;
  name: string;
  element: ElementType;
  canHitAir: boolean;
  baseCooldownSec: number;
  baseMult: number;
  hitsPerCast: number;
  highFreqProcMult: number;
  description: string;
}

export const ACTIVE_SKILLS: readonly ActiveSkillDef[] = [
  {
    id: 'thermobaric',
    name: '温压弹',
    element: 'fire',
    canHitAir: true,
    baseCooldownSec: 3.2,
    baseMult: 1.85,
    hitsPerCast: 1,
    highFreqProcMult: 1.0,
    description: '75px 烈焰爆炸并附加 4s 点燃与 24px 击退',
  },
  {
    id: 'dry_ice',
    name: '干冰弹',
    element: 'ice',
    canHitAir: true,
    baseCooldownSec: 2.8,
    baseMult: 1.35,
    hitsPerCast: 1,
    highFreqProcMult: 1.0,
    description: '贯穿冰锥（2 穿透），减速 40% 且 35% 冻结 1.8s',
  },
  {
    id: 'emp_strike',
    name: '电磁穿刺',
    element: 'electric',
    canHitAir: true,
    baseCooldownSec: 3.5,
    baseMult: 2.1,
    hitsPerCast: 1,
    highFreqProcMult: 1.0,
    description: '瞬发雷柱直击，麻痹 0.45s、感电 4s 并溅射 55px',
  },
  {
    id: 'beam_ray',
    name: '高能射线',
    element: 'energy',
    canHitAir: true,
    baseCooldownSec: 4.2,
    baseMult: 0.62,
    hitsPerCast: 6,
    highFreqProcMult: 0.25,
    description: '持续 1.2s 穿透激光束（6 段），宽 28px',
  },
  {
    id: 'cyclone',
    name: '旋风加农',
    element: 'wind',
    canHitAir: true,
    baseCooldownSec: 5.0,
    baseMult: 0.45,
    hitsPerCast: 8,
    highFreqProcMult: 0.25,
    description: '持续 3.2s 龙卷风（92px），每 0.4s 伤害并向风心牵引',
  },
  {
    id: 'armored_car',
    name: '重装装甲车',
    element: 'physical',
    canHitAir: false,
    baseCooldownSec: 5.5,
    baseMult: 2.4,
    hitsPerCast: 1,
    highFreqProcMult: 1.0,
    description: '宽 54px 战车碾压地面敌人并造成 110px 强击退',
  },
  {
    id: 'drone_strike',
    name: '巡航无人机',
    element: 'ordnance',
    canHitAir: true,
    baseCooldownSec: 4.8,
    baseMult: 1.15,
    hitsPerCast: 4,
    highFreqProcMult: 1.0,
    description: '无人机投掷 4 枚 46px 集束弹，优先打击精英与空军',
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
  name: string;
  rarity: 'blue' | 'purple';
  maxStacks: number;
  description: string;
}

export const SKILL_UPGRADES: readonly SkillUpgradeDef[] = [
  // thermobaric
  { id: 'thermo_dmg', skillId: 'thermobaric', name: '高爆装药', rarity: 'blue', maxStacks: 3, description: '温压弹伤害倍率 +55%' },
  { id: 'thermo_radius', skillId: 'thermobaric', name: '冲击扩容', rarity: 'blue', maxStacks: 2, description: '爆炸半径 +35%，击退 +20px' },
  { id: 'thermo_burn', skillId: 'thermobaric', name: '铝热残焰', rarity: 'purple', maxStacks: 2, description: '点燃伤害 +60%，持续 +2s' },
  { id: 'thermo_extra', skillId: 'thermobaric', name: '连发温压', rarity: 'purple', maxStacks: 2, description: '额外连发 +1 枚温压弹' },
  // dry_ice
  { id: 'ice_dmg', skillId: 'dry_ice', name: '极寒凝芯', rarity: 'blue', maxStacks: 3, description: '干冰弹伤害倍率 +50%' },
  { id: 'ice_extra', skillId: 'dry_ice', name: '齐射冰锥', rarity: 'purple', maxStacks: 2, description: '齐射冰锥数量 +1' },
  { id: 'ice_pierce', skillId: 'dry_ice', name: '深寒贯穿', rarity: 'blue', maxStacks: 2, description: '穿透 +2，冻结概率 +25%' },
  { id: 'ice_freeze_dur', skillId: 'dry_ice', name: '脆裂深冻', rarity: 'purple', maxStacks: 2, description: '冻结 +1.0s，结束触发 0.9×ATK 冰碎与 25% 易伤' },
  // emp_strike
  { id: 'emp_dmg', skillId: 'emp_strike', name: '高压过载', rarity: 'blue', maxStacks: 3, description: '电磁穿刺伤害倍率 +55%' },
  { id: 'emp_chain', skillId: 'emp_strike', name: '连锁电弧', rarity: 'purple', maxStacks: 2, description: '额外弹射 +2 名目标（每跳 65% 伤害）' },
  { id: 'emp_cd', skillId: 'emp_strike', name: '电容速充', rarity: 'blue', maxStacks: 2, description: '电磁穿刺冷却 -20%（受 60% 总 CDR 限制）' },
  { id: 'emp_shock', skillId: 'emp_strike', name: '神经麻痹', rarity: 'purple', maxStacks: 2, description: '感电易伤额外 +15%，麻痹 +0.25s' },
  // beam_ray
  { id: 'beam_dmg', skillId: 'beam_ray', name: '聚焦增幅', rarity: 'blue', maxStacks: 3, description: '高能射线伤害倍率 +55%' },
  { id: 'beam_dur', skillId: 'beam_ray', name: '持续照射', rarity: 'purple', maxStacks: 2, description: '照射延长 +0.8s（+4 段伤害）' },
  { id: 'beam_width', skillId: 'beam_ray', name: '广域光束', rarity: 'blue', maxStacks: 2, description: '光束宽度 +45%，冷却 -15%' },
  { id: 'beam_extra', skillId: 'beam_ray', name: '折射副束', rarity: 'purple', maxStacks: 2, description: '并发折射子光束 +1 道（60% 伤害）' },
  // cyclone
  { id: 'cyclone_dmg', skillId: 'cyclone', name: '风刃切割', rarity: 'blue', maxStacks: 3, description: '旋风加农伤害倍率 +50%' },
  { id: 'cyclone_size', skillId: 'cyclone', name: '涡流扩张', rarity: 'blue', maxStacks: 2, description: '风眼半径 +35%，牵引力 +35%' },
  { id: 'cyclone_dur', skillId: 'cyclone', name: '持久气旋', rarity: 'purple', maxStacks: 2, description: '持续延长 +1.6s（+4 段伤害）' },
  { id: 'cyclone_extra', skillId: 'cyclone', name: '双生龙卷', rarity: 'purple', maxStacks: 1, description: '同时释放 +1 道龙卷风' },
  // armored_car
  { id: 'car_dmg', skillId: 'armored_car', name: '重型撞角', rarity: 'blue', maxStacks: 3, description: '装甲车碾压伤害倍率 +60%' },
  { id: 'car_fleet', skillId: 'armored_car', name: '钢铁车队', rarity: 'purple', maxStacks: 2, description: '并排出击装甲车 +1 辆' },
  { id: 'car_cd', skillId: 'armored_car', name: '涡轮增压', rarity: 'blue', maxStacks: 2, description: '装甲车冷却 -20%，击退距离 +35%' },
  { id: 'car_stun', skillId: 'armored_car', name: '震荡冲撞', rarity: 'purple', maxStacks: 1, description: '撞击非 Boss 附加 1.2s 眩晕' },
  // drone_strike
  { id: 'drone_dmg', skillId: 'drone_strike', name: '高能弹头', rarity: 'blue', maxStacks: 3, description: '巡航无人机伤害倍率 +50%' },
  { id: 'drone_salvo', skillId: 'drone_strike', name: '集束扩装', rarity: 'purple', maxStacks: 2, description: '单轮集束弹投掷 +3 发' },
  { id: 'drone_cd', skillId: 'drone_strike', name: '快速整备', rarity: 'blue', maxStacks: 2, description: '巡航无人机冷却 -18%' },
  { id: 'drone_count', skillId: 'drone_strike', name: '僚机编队', rarity: 'purple', maxStacks: 2, description: '出击无人机编队 +1 架' },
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
    description: '主武器转为火属性，命中 48px 火爆并点燃，燃烧怪每 1.5s 或死亡向 80px 传火',
  },
  {
    id: 'syn_thermo_nova',
    name: '超新星爆燃',
    element: 'fire',
    prereqs: ['thermo_radius', 'thermo_burn'],
    description: '温压弹命中已点燃目标引发 115px 热能核爆（1.8× 温压弹伤害）',
  },
  {
    id: 'syn_frost_rifle',
    name: '急冻枪弹',
    element: 'ice',
    prereqs: ['gun_pierce', 'dry_ice'],
    exclusiveGroup: 'gun_element',
    description: '主武器转为冰属性，命中减速 35%（2.5s）并 18% 冻结 1.0s',
  },
  {
    id: 'syn_ice_shatter',
    name: '极寒冰爆',
    element: 'ice',
    prereqs: ['ice_pierce', 'ice_freeze_dur'],
    description: '干冰弹命中冻结目标触发 85px 冰晶碎裂（1.6× 干冰弹伤害 + 周围减速）',
  },
  {
    id: 'syn_volt_rifle',
    name: '电磁子弹',
    element: 'electric',
    prereqs: ['gun_ricochet', 'emp_strike'],
    exclusiveGroup: 'gun_element',
    description: '主武器转为雷属性，每次弹射触发 50px 雷弧（0.45×gunMult）并挂感电',
  },
  {
    id: 'syn_arc_storm',
    name: '跃迁电子风暴',
    element: 'electric',
    prereqs: ['emp_chain', 'emp_shock'],
    description: '电磁穿刺额外释放 4 枚游走球形闪电（3.0s，每 0.4s 造成 0.45×ATK 雷伤并短麻痹）',
  },
  {
    id: 'syn_melt_focus',
    name: '聚能炙烤',
    element: 'fire',
    prereqs: ['beam_ray', 'thermobaric'],
    description: '高能射线照射燃烧目标倍率 ×1.8，每 1.0s 引爆 60px 火圈（0.9×ATK）',
  },
  {
    id: 'syn_prism_beam',
    name: '冰晶折射阵列',
    element: 'ice',
    prereqs: ['beam_ray', 'dry_ice'],
    description: '高能射线命中冻结目标向附近 3 名敌人折射副光束（50% 段伤）',
  },
  {
    id: 'syn_overcharge_beam',
    name: '超载离子炮',
    element: 'electric',
    prereqs: ['beam_dur', 'emp_strike'],
    description: '高能射线末端引爆 65px 电磁场（1.4×ATK），每段对精英/Boss 附带 0.6% MaxHP 真伤（上限 0.35×ATK）',
  },
  {
    id: 'syn_fire_tornado',
    name: '炼狱火龙卷',
    element: 'fire',
    prereqs: ['cyclone', 'thermobaric'],
    description: '旋风加农转为火龙卷：每段倍率 ×1.75 且范围内敌人持续点燃',
  },
  {
    id: 'syn_blizzard_vortex',
    name: '极地冰风暴',
    element: 'ice',
    prereqs: ['cyclone', 'dry_ice'],
    description: '旋风加农转为暴风雪：每 1.0s 叠霜冻，满 2 层冻结全涡心目标 1.8s',
  },
  {
    id: 'syn_thunder_vortex',
    name: '雷暴气旋',
    element: 'electric',
    prereqs: ['cyclone', 'emp_strike'],
    description: '旋风加农每 0.8s 向 130px 内随机 2 敌劈落闪电（1.1×ATK 雷伤，40px 溅射感电）',
  },
  {
    id: 'syn_scorched_convoy',
    name: '焦土重装车队',
    element: 'fire',
    prereqs: ['armored_car', 'thermobaric'],
    description: '装甲车留下 4.5s 焦土火带，每 0.5s 造成 0.55×ATK 火伤、点燃与 25% 减速',
  },
  {
    id: 'syn_cryo_plow',
    name: '极寒破冰铲',
    element: 'ice',
    prereqs: ['armored_car', 'dry_ice'],
    description: '装甲车撞击冻结非 Boss 1.5s；撞击已冻结目标触发 2.2× 碎冰重击',
  },
  {
    id: 'syn_tesla_ram',
    name: '特斯拉冲锋车',
    element: 'electric',
    prereqs: ['armored_car', 'emp_strike'],
    description: '装甲车每 0.35s 向侧翼 90px（含空中）发 2 道高压电弧（0.75×ATK 雷伤感电）',
  },
  {
    id: 'syn_napalm_drone',
    name: '凝固汽油轰炸',
    element: 'fire',
    prereqs: ['drone_strike', 'thermobaric'],
    description: '无人机投掷凝固汽油弹，形成 70px 持续 3.5s 火海（每 0.5s 0.55×ATK 火伤点燃）',
  },
  {
    id: 'syn_cryo_drone',
    name: '寒霜支援群',
    element: 'ice',
    prereqs: ['drone_strike', 'dry_ice'],
    description: '无人机投掷 85px 冷媒雾弹（55% 减速 3s），且全图冻结时长 +0.6s',
  },
  {
    id: 'syn_emp_swarm',
    name: '电磁蜂群超载',
    element: 'electric',
    prereqs: ['drone_strike', 'emp_strike'],
    description: '攻击感电目标冷却减半，命中触发 60px 链式电击（0.65×ATK），对精英与空军 +65%',
  },
  {
    id: 'syn_gatling_overdrive',
    name: '风暴倾泻',
    element: 'physical',
    prereqs: ['gun_volley', 'gun_burst'],
    description: '主武器射速 +35%，每第 5 轮发射 5 发贯穿弹幕（穿透 +2，0.85×gunMult）',
  },
  {
    id: 'syn_shrapnel_storm',
    name: '破片暴雨',
    element: 'physical',
    prereqs: ['gun_split', 'gun_explode'],
    description: '主武器分裂弹片命中同样触发 38px 爆裂（0.40×gunMult 范围伤）',
  },
  {
    id: 'syn_orbital_laser',
    name: '轨道打击信标',
    element: 'energy',
    prereqs: ['beam_width', 'drone_strike'],
    description: '无人机每 6.0s 锁定最高血目标呼叫 90px 垂直轨道宽光束（4.5×ATK 能量伤）',
  },
  {
    id: 'syn_wind_blade',
    name: '真空风刃',
    element: 'wind',
    prereqs: ['cyclone_size', 'gun_pierce'],
    description: '主武器子弹穿过旋风区域裂变为 3 道高速风刃（穿透 +2，倍率 ×1.5）',
  },
  {
    id: 'syn_doomsday_convoy',
    name: '末日重坦连队',
    element: 'physical',
    prereqs: ['car_fleet', 'car_stun'],
    description: '每次召唤装甲车追加 1 辆 96px 旗舰重坦（1.5× 车伤，斩杀 ≤20% 血非 Boss 普通怪）',
  },
  {
    id: 'syn_elemental_chaos',
    name: '混沌反应堆',
    element: 'energy',
    prereqs: [],
    anyTwoElementRank3: true,
    description: '目标同时带 ≥2 种元素异常时，每 1.0s 触发 65px 元素坍缩（2.5×ATK 真元素伤，无视抗性）',
  },
];

export const SYNERGY_MAP: Readonly<Record<SynergyId, SynergyDef>> = Object.fromEntries(
  SYNERGIES.map((s) => [s.id, s]),
) as Record<SynergyId, SynergyDef>;
