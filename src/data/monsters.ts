import type { BossId, ElementType, MonsterId } from './types';

export interface MonsterDef {
  id: MonsterId;
  name: string;
  hpMult: number;
  speed: number;
  radius: number;
  wallDmg: number;
  attackIntervalS: number;
  expDrop: number;
  flying: boolean;
  isElite: boolean;
  weaknesses: readonly ElementType[];
  resistances: Readonly<Partial<Record<ElementType, number>>>;
  special?: 'shield_block_first' | 'ranged_spit' | 'bomber' | 'summoner';
}

export const MONSTERS: readonly MonsterDef[] = [
  {
    id: 'walker',
    name: '废土行尸',
    hpMult: 1.0,
    speed: 34,
    radius: 15,
    wallDmg: 12,
    attackIntervalS: 1.2,
    expDrop: 16,
    flying: false,
    isElite: false,
    weaknesses: ['fire'],
    resistances: {},
  },
  {
    id: 'runner',
    name: '疾走猎犬',
    hpMult: 0.65,
    speed: 72,
    radius: 13,
    wallDmg: 14,
    attackIntervalS: 0.9,
    expDrop: 18,
    flying: false,
    isElite: false,
    weaknesses: ['ice', 'wind'],
    resistances: {},
  },
  {
    id: 'riot_shield',
    name: '铁门盾卫',
    hpMult: 2.6,
    speed: 24,
    radius: 22,
    wallDmg: 22,
    attackIntervalS: 1.4,
    expDrop: 34,
    flying: false,
    isElite: false,
    weaknesses: ['electric', 'energy'],
    resistances: { physical: 0.5 },
    special: 'shield_block_first',
  },
  {
    id: 'spitter',
    name: '毒液喷吐者',
    hpMult: 1.1,
    speed: 32,
    radius: 16,
    wallDmg: 16,
    attackIntervalS: 2.2,
    expDrop: 24,
    flying: false,
    isElite: false,
    weaknesses: ['fire', 'physical'],
    resistances: {},
    special: 'ranged_spit',
  },
  {
    id: 'bomber',
    name: '辐射自爆体',
    hpMult: 1.4,
    speed: 46,
    radius: 18,
    wallDmg: 65,
    attackIntervalS: 0.1,
    expDrop: 28,
    flying: false,
    isElite: false,
    weaknesses: ['ice'],
    resistances: { fire: 0.5 },
    special: 'bomber',
  },
  {
    id: 'bat_mutant',
    name: '翼膜飞蝠',
    hpMult: 0.9,
    speed: 54,
    radius: 15,
    wallDmg: 15,
    attackIntervalS: 1.1,
    expDrop: 22,
    flying: true,
    isElite: false,
    weaknesses: ['electric', 'wind'],
    resistances: {},
  },
  {
    id: 'frost_brute',
    name: '冻原巨汉',
    hpMult: 4.8,
    speed: 22,
    radius: 26,
    wallDmg: 32,
    attackIntervalS: 1.5,
    expDrop: 65,
    flying: false,
    isElite: true,
    weaknesses: ['fire'],
    resistances: { ice: 0 },
  },
  {
    id: 'pyro_hulk',
    name: '焦炎重装',
    hpMult: 4.8,
    speed: 25,
    radius: 26,
    wallDmg: 34,
    attackIntervalS: 1.5,
    expDrop: 65,
    flying: false,
    isElite: true,
    weaknesses: ['ice', 'energy'],
    resistances: { fire: 0 },
  },
  {
    id: 'volt_stalker',
    name: '电弧潜行者',
    hpMult: 3.8,
    speed: 52,
    radius: 21,
    wallDmg: 28,
    attackIntervalS: 1.1,
    expDrop: 65,
    flying: false,
    isElite: true,
    weaknesses: ['physical', 'fire'],
    resistances: { electric: 0 },
  },
  {
    id: 'necro_summoner',
    name: '信号呼唤者',
    hpMult: 4.2,
    speed: 26,
    radius: 22,
    wallDmg: 18,
    attackIntervalS: 1.6,
    expDrop: 70,
    flying: false,
    isElite: true,
    weaknesses: ['energy', 'ordnance'],
    resistances: { wind: 0.5 },
    special: 'summoner',
  },
];

export const MONSTER_MAP: Readonly<Record<MonsterId, MonsterDef>> = Object.fromEntries(
  MONSTERS.map((m) => [m.id, m]),
) as Record<MonsterId, MonsterDef>;

export interface BossDef {
  id: BossId;
  name: string;
  stageId: number;
  hpMult: number;
  speed: number;
  radius: number;
  wallDmg: number;
  attackIntervalS: number;
  expDrop: number;
  weaknesses: readonly ElementType[];
  resistances: Readonly<Partial<Record<ElementType, number>>>;
  description: string;
}

export const BOSSES: readonly BossDef[] = [
  {
    id: 'boss_bulldozer',
    name: '钢铁推土巨兽',
    stageId: 5,
    hpMult: 32,
    speed: 20,
    radius: 44,
    wallDmg: 55,
    attackIntervalS: 1.6,
    expDrop: 220,
    weaknesses: ['electric', 'energy'],
    resistances: { physical: 0.7 },
    description: '半血触发狂暴冲锋，每隔 8 秒重踏震地冲击城墙',
  },
  {
    id: 'boss_volt_queen',
    name: '雷霆母巢',
    stageId: 10,
    hpMult: 44,
    speed: 18,
    radius: 46,
    wallDmg: 68,
    attackIntervalS: 1.8,
    expDrop: 280,
    weaknesses: ['fire', 'ice'],
    resistances: { electric: 0.5 },
    description: '每隔 9 秒召唤翼膜飞蝠并齐射高压感电弹袭击防线',
  },
  {
    id: 'boss_cryo_titan',
    name: '极寒泰坦',
    stageId: 15,
    hpMult: 56,
    speed: 17,
    radius: 48,
    wallDmg: 82,
    attackIntervalS: 1.7,
    expDrop: 340,
    weaknesses: ['fire', 'energy'],
    resistances: { ice: 0 },
    description: '每隔 12 秒展开厚重寒霜护盾（火伤双倍破盾），未击破会回复生命',
  },
  {
    id: 'boss_meltdown',
    name: '熔核终结者',
    stageId: 20,
    hpMult: 72,
    speed: 18,
    radius: 50,
    wallDmg: 95,
    attackIntervalS: 1.6,
    expDrop: 420,
    weaknesses: ['ice', 'energy'],
    resistances: { fire: 0.5 },
    description: '每隔 10 秒召唤自爆体并齐射 3 枚高危熔岩弹（可集火击毁拦截）',
  },
];

export const BOSS_MAP: Readonly<Record<BossId, BossDef>> = Object.fromEntries(
  BOSSES.map((b) => [b.id, b]),
) as Record<BossId, BossDef>;

export const BOSS_ROTATION: readonly BossId[] = [
  'boss_bulldozer',
  'boss_volt_queen',
  'boss_cryo_titan',
  'boss_meltdown',
];
