import type { BossId, CoreId, GunSkinId, MonsterId } from './types';

export interface ChapterDef {
  id: 1 | 2 | 3 | 4;
  name: string;
  subtitle: string;
  bgAsset: string;
  accentColor: string;
  stageRange: readonly [number, number];
}

export const CHAPTERS: readonly ChapterDef[] = [
  {
    id: 1,
    name: '废土公路',
    subtitle: '第 1–5 关 · 铁锈荒野',
    bgAsset: '/assets/bg-ch1.webp',
    accentColor: '#f59e0b',
    stageRange: [1, 5],
  },
  {
    id: 2,
    name: '电力枢纽',
    subtitle: '第 6–10 关 · 高压裂谷',
    bgAsset: '/assets/bg-ch2.webp',
    accentColor: '#a855f7',
    stageRange: [6, 10],
  },
  {
    id: 3,
    name: '极寒冻库',
    subtitle: '第 11–15 关 · 永冻冰堡',
    bgAsset: '/assets/bg-ch3.webp',
    accentColor: '#38bdf8',
    stageRange: [11, 15],
  },
  {
    id: 4,
    name: '熔核实验室',
    subtitle: '第 16–20 关 · 焚火裂口',
    bgAsset: '/assets/bg-ch4.webp',
    accentColor: '#ef4444',
    stageRange: [16, 20],
  },
];

export interface StageMonsterWeight {
  id: MonsterId;
  weight: number;
}

export interface StageReward {
  diamond: number;
  radiantKeys: number;
  blueprints: number;
  gold: number;
}

export interface StageDef {
  id: number;
  chapterId: 1 | 2 | 3 | 4;
  name: string;
  stageHpBase: number;
  totalWaves: number;
  recommendedAtk: number;
  bossId: BossId | null;
  monsterPool: readonly StageMonsterWeight[];
  firstClearReward: StageReward;
  unlockCoreId?: CoreId;
  unlockSkinId?: GunSkinId;
  unlockEndless?: boolean;
  milestoneNote: string;
}

export const STAGES: readonly StageDef[] = [
  {
    id: 1,
    chapterId: 1,
    name: '荒野哨卡',
    stageHpBase: 53,
    totalWaves: 6,
    recommendedAtk: 40,
    bossId: null,
    monsterPool: [
      { id: 'walker', weight: 70 },
      { id: 'runner', weight: 30 },
    ],
    firstClearReward: { diamond: 120, radiantKeys: 2, blueprints: 13, gold: 600 },
    milestoneNote: '前哨遇袭：废土行尸与疾走猎犬来袭',
  },
  {
    id: 2,
    chapterId: 1,
    name: '断桥公路',
    stageHpBase: 74,
    totalWaves: 7,
    recommendedAtk: 48,
    bossId: null,
    monsterPool: [
      { id: 'walker', weight: 62 },
      { id: 'runner', weight: 38 },
    ],
    firstClearReward: { diamond: 120, radiantKeys: 1, blueprints: 16, gold: 750 },
    milestoneNote: '尸潮翻倍，体验技能升级',
  },
  {
    id: 3,
    chapterId: 1,
    name: '毒雾加油站',
    stageHpBase: 100,
    totalWaves: 8,
    recommendedAtk: 58,
    bossId: null,
    monsterPool: [
      { id: 'walker', weight: 46 },
      { id: 'runner', weight: 24 },
      { id: 'spitter', weight: 30 },
    ],
    firstClearReward: { diamond: 150, radiantKeys: 2, blueprints: 19, gold: 950 },
    unlockCoreId: 'core_thermo',
    milestoneNote: '首遇毒液喷吐者 · 解锁核心：温压烈焰核',
  },
  {
    id: 4,
    chapterId: 1,
    name: '废车路障',
    stageHpBase: 134,
    totalWaves: 8,
    recommendedAtk: 72,
    bossId: null,
    monsterPool: [
      { id: 'walker', weight: 38 },
      { id: 'runner', weight: 22 },
      { id: 'spitter', weight: 16 },
      { id: 'riot_shield', weight: 24 },
    ],
    firstClearReward: { diamond: 120, radiantKeys: 1, blueprints: 22, gold: 1200 },
    milestoneNote: '引入铁门盾卫（物抗与首次格挡）',
  },
  {
    id: 5,
    chapterId: 1,
    name: '收费站总攻',
    stageHpBase: 210,
    totalWaves: 10,
    recommendedAtk: 92,
    bossId: 'boss_bulldozer',
    monsterPool: [
      { id: 'walker', weight: 36 },
      { id: 'runner', weight: 22 },
      { id: 'spitter', weight: 16 },
      { id: 'riot_shield', weight: 20 },
      { id: 'necro_summoner', weight: 6 },
    ],
    firstClearReward: { diamond: 240, radiantKeys: 3, blueprints: 25, gold: 2000 },
    unlockSkinId: 'twin_gatling',
    unlockEndless: true,
    milestoneNote: 'Boss 钢铁推土巨兽 · 解锁无尽模式 + 双联加特林',
  },
  {
    id: 6,
    chapterId: 2,
    name: '变电站外围',
    stageHpBase: 345,
    totalWaves: 9,
    recommendedAtk: 115,
    bossId: null,
    monsterPool: [
      { id: 'walker', weight: 36 },
      { id: 'runner', weight: 22 },
      { id: 'bat_mutant', weight: 24 },
      { id: 'riot_shield', weight: 12 },
      { id: 'spitter', weight: 6 },
    ],
    firstClearReward: { diamond: 120, radiantKeys: 1, blueprints: 28, gold: 2200 },
    milestoneNote: '引入空中「翼膜飞蝠」',
  },
  {
    id: 7,
    chapterId: 2,
    name: '高压输电塔',
    stageHpBase: 465,
    totalWaves: 9,
    recommendedAtk: 140,
    bossId: null,
    monsterPool: [
      { id: 'walker', weight: 34 },
      { id: 'runner', weight: 22 },
      { id: 'bomber', weight: 20 },
      { id: 'bat_mutant', weight: 14 },
      { id: 'spitter', weight: 10 },
    ],
    firstClearReward: { diamond: 120, radiantKeys: 1, blueprints: 31, gold: 2600 },
    milestoneNote: '引入「辐射自爆体」（冻结杀不爆）',
  },
  {
    id: 8,
    chapterId: 2,
    name: '电弧中继站',
    stageHpBase: 610,
    totalWaves: 10,
    recommendedAtk: 168,
    bossId: null,
    monsterPool: [
      { id: 'walker', weight: 34 },
      { id: 'runner', weight: 22 },
      { id: 'bat_mutant', weight: 14 },
      { id: 'bomber', weight: 12 },
      { id: 'riot_shield', weight: 10 },
      { id: 'volt_stalker', weight: 8 },
    ],
    firstClearReward: { diamond: 150, radiantKeys: 2, blueprints: 34, gold: 3200 },
    unlockCoreId: 'core_cryo',
    milestoneNote: '引入雷免潜行者 · 解锁核心：极寒液氮核',
  },
  {
    id: 9,
    chapterId: 2,
    name: '磁暴裂谷',
    stageHpBase: 780,
    totalWaves: 10,
    recommendedAtk: 200,
    bossId: null,
    monsterPool: [
      { id: 'walker', weight: 30 },
      { id: 'runner', weight: 24 },
      { id: 'bat_mutant', weight: 18 },
      { id: 'bomber', weight: 14 },
      { id: 'spitter', weight: 6 },
      { id: 'volt_stalker', weight: 8 },
    ],
    firstClearReward: { diamond: 120, radiantKeys: 1, blueprints: 37, gold: 3600 },
    milestoneNote: '空陆混编 + 自爆高压',
  },
  {
    id: 10,
    chapterId: 2,
    name: '核心变压器',
    stageHpBase: 975,
    totalWaves: 12,
    recommendedAtk: 240,
    bossId: 'boss_volt_queen',
    monsterPool: [
      { id: 'walker', weight: 32 },
      { id: 'runner', weight: 22 },
      { id: 'bat_mutant', weight: 18 },
      { id: 'bomber', weight: 12 },
      { id: 'riot_shield', weight: 8 },
      { id: 'volt_stalker', weight: 8 },
    ],
    firstClearReward: { diamond: 260, radiantKeys: 3, blueprints: 40, gold: 4800 },
    unlockSkinId: 'pulse_carbine',
    milestoneNote: 'Boss 雷霆母巢 · 解锁脉冲电磁枪',
  },
  {
    id: 11,
    chapterId: 3,
    name: '永冻隧道口',
    stageHpBase: 1210,
    totalWaves: 10,
    recommendedAtk: 285,
    bossId: null,
    monsterPool: [
      { id: 'walker', weight: 34 },
      { id: 'runner', weight: 22 },
      { id: 'riot_shield', weight: 16 },
      { id: 'spitter', weight: 12 },
      { id: 'bat_mutant', weight: 8 },
      { id: 'frost_brute', weight: 8 },
    ],
    firstClearReward: { diamond: 120, radiantKeys: 1, blueprints: 43, gold: 5200 },
    milestoneNote: '引入冰免「冻原巨汉」',
  },
  {
    id: 12,
    chapterId: 3,
    name: '低温储藏区',
    stageHpBase: 1500,
    totalWaves: 10,
    recommendedAtk: 335,
    bossId: null,
    monsterPool: [
      { id: 'walker', weight: 32 },
      { id: 'runner', weight: 22 },
      { id: 'riot_shield', weight: 18 },
      { id: 'bomber', weight: 10 },
      { id: 'spitter', weight: 8 },
      { id: 'necro_summoner', weight: 10 },
    ],
    firstClearReward: { diamond: 120, radiantKeys: 1, blueprints: 46, gold: 5800 },
    milestoneNote: '盾卫 + 信号呼唤者组合',
  },
  {
    id: 13,
    chapterId: 3,
    name: '冰封风道',
    stageHpBase: 1840,
    totalWaves: 11,
    recommendedAtk: 390,
    bossId: null,
    monsterPool: [
      { id: 'walker', weight: 30 },
      { id: 'runner', weight: 24 },
      { id: 'bat_mutant', weight: 20 },
      { id: 'spitter', weight: 10 },
      { id: 'bomber', weight: 6 },
      { id: 'frost_brute', weight: 10 },
    ],
    firstClearReward: { diamond: 150, radiantKeys: 2, blueprints: 49, gold: 6600 },
    unlockCoreId: 'core_emp',
    milestoneNote: '冰免 + 飞蝠混编 · 解锁核心：雷霆脉冲核',
  },
  {
    id: 14,
    chapterId: 3,
    name: '液氮泵站',
    stageHpBase: 2230,
    totalWaves: 11,
    recommendedAtk: 455,
    bossId: null,
    monsterPool: [
      { id: 'walker', weight: 24 },
      { id: 'runner', weight: 32 },
      { id: 'spitter', weight: 18 },
      { id: 'bat_mutant', weight: 10 },
      { id: 'bomber', weight: 6 },
      { id: 'frost_brute', weight: 5 },
      { id: 'volt_stalker', weight: 5 },
    ],
    firstClearReward: { diamond: 120, radiantKeys: 1, blueprints: 52, gold: 7400 },
    milestoneNote: '全图高速突袭 + 远程齐射',
  },
  {
    id: 15,
    chapterId: 3,
    name: '寒霜主舱',
    stageHpBase: 2720,
    totalWaves: 12,
    recommendedAtk: 530,
    bossId: 'boss_cryo_titan',
    monsterPool: [
      { id: 'walker', weight: 30 },
      { id: 'runner', weight: 22 },
      { id: 'riot_shield', weight: 14 },
      { id: 'bat_mutant', weight: 12 },
      { id: 'spitter', weight: 10 },
      { id: 'frost_brute', weight: 6 },
      { id: 'necro_summoner', weight: 6 },
    ],
    firstClearReward: { diamond: 280, radiantKeys: 3, blueprints: 55, gold: 9000 },
    milestoneNote: 'Boss 极寒泰坦（火伤双倍破盾）',
  },
  {
    id: 16,
    chapterId: 4,
    name: '熔岩冷却廊',
    stageHpBase: 3260,
    totalWaves: 11,
    recommendedAtk: 615,
    bossId: null,
    monsterPool: [
      { id: 'walker', weight: 32 },
      { id: 'runner', weight: 22 },
      { id: 'bomber', weight: 14 },
      { id: 'riot_shield', weight: 12 },
      { id: 'spitter', weight: 10 },
      { id: 'pyro_hulk', weight: 10 },
    ],
    firstClearReward: { diamond: 120, radiantKeys: 1, blueprints: 58, gold: 9600 },
    milestoneNote: '引入火免「焦炎重装」',
  },
  {
    id: 17,
    chapterId: 4,
    name: '双极反应室',
    stageHpBase: 3900,
    totalWaves: 12,
    recommendedAtk: 710,
    bossId: null,
    monsterPool: [
      { id: 'walker', weight: 30 },
      { id: 'runner', weight: 24 },
      { id: 'bat_mutant', weight: 14 },
      { id: 'riot_shield', weight: 12 },
      { id: 'spitter', weight: 8 },
      { id: 'frost_brute', weight: 6 },
      { id: 'pyro_hulk', weight: 6 },
    ],
    firstClearReward: { diamond: 120, radiantKeys: 1, blueprints: 61, gold: 10800 },
    milestoneNote: '冰免 + 火免双抗性精英',
  },
  {
    id: 18,
    chapterId: 4,
    name: '信号塔禁区',
    stageHpBase: 4650,
    totalWaves: 12,
    recommendedAtk: 820,
    bossId: null,
    monsterPool: [
      { id: 'walker', weight: 28 },
      { id: 'runner', weight: 24 },
      { id: 'bomber', weight: 18 },
      { id: 'bat_mutant', weight: 10 },
      { id: 'spitter', weight: 8 },
      { id: 'necro_summoner', weight: 8 },
      { id: 'pyro_hulk', weight: 4 },
    ],
    firstClearReward: { diamond: 150, radiantKeys: 2, blueprints: 64, gold: 12000 },
    unlockCoreId: 'core_bastion',
    milestoneNote: '召唤师 + 自爆潮 · 解锁核心：堡垒护盾核',
  },
  {
    id: 19,
    chapterId: 4,
    name: '末日裂口前哨',
    stageHpBase: 5520,
    totalWaves: 12,
    recommendedAtk: 940,
    bossId: null,
    monsterPool: [
      { id: 'walker', weight: 24 },
      { id: 'runner', weight: 22 },
      { id: 'riot_shield', weight: 10 },
      { id: 'spitter', weight: 10 },
      { id: 'bomber', weight: 10 },
      { id: 'bat_mutant', weight: 12 },
      { id: 'frost_brute', weight: 3 },
      { id: 'pyro_hulk', weight: 3 },
      { id: 'volt_stalker', weight: 3 },
      { id: 'necro_summoner', weight: 3 },
    ],
    firstClearReward: { diamond: 120, radiantKeys: 2, blueprints: 67, gold: 13500 },
    milestoneNote: '全怪物谱系大混编',
  },
  {
    id: 20,
    chapterId: 4,
    name: '熔核终焉厅',
    stageHpBase: 6200,
    totalWaves: 14,
    recommendedAtk: 1100,
    bossId: 'boss_meltdown',
    monsterPool: [
      { id: 'walker', weight: 24 },
      { id: 'runner', weight: 22 },
      { id: 'riot_shield', weight: 10 },
      { id: 'spitter', weight: 10 },
      { id: 'bomber', weight: 12 },
      { id: 'bat_mutant', weight: 10 },
      { id: 'frost_brute', weight: 3 },
      { id: 'pyro_hulk', weight: 3 },
      { id: 'volt_stalker', weight: 3 },
      { id: 'necro_summoner', weight: 3 },
    ],
    firstClearReward: { diamond: 400, radiantKeys: 5, blueprints: 70, gold: 18000 },
    unlockSkinId: 'frostfire_twin',
    milestoneNote: '终极 Boss 熔核终结者 · 解锁冰火双子炮',
  },
];

export const STAGE_MAP: Readonly<Record<number, StageDef>> = Object.fromEntries(
  STAGES.map((s) => [s.id, s]),
) as Record<number, StageDef>;

export function waveCount(stage: number, waveIndex: number, totalWaves: number): number {
  return Math.round((10 + stage * 1.4) * (0.78 + (0.44 * waveIndex) / Math.max(1, totalWaves)));
}

export function regularStageDrop(stage: number): {
  gold: number;
  blueprints: number;
  normalKeys: number;
  washStoneChance: number;
} {
  return {
    gold: 220 + stage * 160,
    blueprints: 4 + Math.floor(stage * 0.8),
    normalKeys: 1,
    washStoneChance: 0.2,
  };
}

export function endlessHp(wave: number): number {
  return Math.round(
    110 * Math.pow(1.135, wave - 1) * (1 + Math.floor((wave - 1) / 10) * 0.25),
  );
}

export function endlessCount(wave: number): number {
  return Math.min(75, 14 + Math.floor(wave * 2.2));
}

export function endlessRunRewards(wavesCleared: number): {
  gold: number;
  blueprints: number;
  normalKeys: number;
  radiantKeys: number;
  washStones: number;
} {
  const milestones5 = Math.floor(wavesCleared / 5);
  const milestones10 = Math.floor(wavesCleared / 10);
  return {
    gold: wavesCleared * 85 + milestones5 * 350,
    blueprints: milestones5 * 6,
    normalKeys: milestones5,
    radiantKeys: milestones10,
    washStones: milestones10 * 2,
  };
}
