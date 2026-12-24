import type { EquipSlot, GemRarity } from '../data';

export const PROFILE_SCHEMA_VERSION = 1;
export const MAX_GEM_INVENTORY = 240;
export const DAILY_FREE_SWEEP_LIMIT = 5;

export interface Currencies {
  /** 金币：装备升级、防线强化 */
  gold: number;
  /** 钻石：一期全免费产出；二期与 Credits 付费货币物理隔离或经服务端校验 */
  diamond: number;
  /** 普通军需钥匙 */
  normalKeys: number;
  /** 璀璨军需钥匙（保底橙/红宝石） */
  radiantKeys: number;
  /** 宝石洗练石 */
  washStones: number;
  /** 通用装备图纸 */
  blueprints: number;
}

export interface GemInstance {
  uid: string;
  slot: EquipSlot;
  rarity: GemRarity;
  affixId: string;
  value: number;
  locked: boolean;
}

export interface PendingGemWash {
  gemUid: string;
  affixId: string;
  value: number;
}

export interface EquipState {
  level: number;
  /** 最多 5 个宝石孔，存 GemInstance.uid 或 null；同部位内 affixId 必须唯一 */
  sockets: (string | null)[];
}

export interface ProgressStats {
  highestStageCleared: number;
  stageStars: Record<string, number>;
  bestEndlessWave: number;
  bestPeakDps: number;
  totalKills: number;
  totalRuns: number;
  radiantPityCounter: number;
  /** 仅橙/红洗练按消耗洗练石累计点数（满 40 点必出该部位 T0 词条，杜绝低阶垫刀） */
  washPityPoints: number;
  /** UTC 日期字符串 YYYY-MM-DD，用于重置每日免费一键扫荡 */
  dailySweepUtcDate: string;
  dailySweepsUsed: number;
}

export interface PlayerProfile {
  schemaVersion: number;
  updatedAt: number;
  currencies: Currencies;
  equipment: Record<EquipSlot, EquipState>;
  gems: GemInstance[];
  /** 双选洗练待确认态持久化，防止 F5 白嫖重随或重载吞保底 */
  pendingWash: PendingGemWash | null;
  unlockedCores: string[];
  equippedCoreId: string | null;
  unlockedSkins: string[];
  equippedSkinId: string;
  wallLevel: number;
  /** 本地已达成成就列表，用于弱网/离线后联网幂等补发 */
  achievementsUnlocked: string[];
  stats: ProgressStats;
}
