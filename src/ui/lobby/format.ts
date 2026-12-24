import {
  EQUIP_SLOTS,
  GEM_AFFIX_MAP,
  GEM_RARITY_MAP,
  MAX_EQUIP_LEVEL,
  MAX_WALL_LEVEL,
  equipUnlockedSockets,
  equipUpgradeCost,
  wallUpgradeCost,
  type EquipSlot,
  type GemAffixId,
  type GemRarity,
} from '../../data';
import { DAILY_FREE_SWEEP_LIMIT, type GemInstance, type PlayerProfile } from '../../meta';

export type LobbyTabId = 'campaign' | 'equipment' | 'forge' | 'supply' | 'armory';

export type UiSoundKind =
  | 'click'
  | 'upgrade'
  | 'chest_open'
  | 'chest_gold'
  | 'chest_red'
  | 'wash';

export function todayUtcDate(): string {
  return new Date().toISOString().slice(0, 10);
}

export function getDailySweepsLeft(profile: PlayerProfile, utcDate = todayUtcDate()): number {
  const used =
    profile.stats.dailySweepUtcDate === utcDate ? profile.stats.dailySweepsUsed : 0;
  return Math.max(0, DAILY_FREE_SWEEP_LIMIT - used);
}

export function formatNumber(n: number): string {
  if (!Number.isFinite(n)) return '0';
  if (Math.abs(n) >= 100_000) {
    return `${(n / 10_000).toFixed(1)}万`;
  }
  return Math.round(n).toLocaleString('zh-CN');
}

export function formatAffixValue(affixId: string, value: number): string {
  const def = GEM_AFFIX_MAP[affixId as GemAffixId];
  if (!def) return `+${value}`;
  if (def.unit === 'percent') {
    const clean = Number.isInteger(value) ? String(value) : value.toFixed(1);
    return `+${clean}%`;
  }
  return `+${value}`;
}

export function getAffixLabel(affixId: string): string {
  return GEM_AFFIX_MAP[affixId as GemAffixId]?.label ?? affixId;
}

export function isT0Affix(affixId: string): boolean {
  return Boolean(GEM_AFFIX_MAP[affixId as GemAffixId]?.isT0);
}

export function getEquippedGemSet(profile: PlayerProfile): Set<string> {
  const set = new Set<string>();
  for (const slot of EQUIP_SLOTS) {
    for (const uid of profile.equipment[slot].sockets) {
      if (uid) set.add(uid);
    }
  }
  return set;
}

export function getSynthesizableGroups(
  profile: PlayerProfile,
): Array<{ slot: EquipSlot; rarity: GemRarity; eligibleCount: number; outputCount: number }> {
  const equipped = getEquippedGemSet(profile);
  const pendingUid = profile.pendingWash?.gemUid ?? null;
  const counts = new Map<string, { slot: EquipSlot; rarity: GemRarity; count: number }>();

  for (const gem of profile.gems) {
    if (gem.locked || equipped.has(gem.uid) || gem.uid === pendingUid) continue;
    const def = GEM_RARITY_MAP[gem.rarity];
    if (!def?.nextRarity) continue;
    const key = `${gem.slot}:${gem.rarity}`;
    const entry = counts.get(key);
    if (entry) {
      entry.count += 1;
    } else {
      counts.set(key, { slot: gem.slot, rarity: gem.rarity, count: 1 });
    }
  }

  const groups: Array<{
    slot: EquipSlot;
    rarity: GemRarity;
    eligibleCount: number;
    outputCount: number;
  }> = [];

  for (const item of counts.values()) {
    if (item.count >= 5) {
      groups.push({
        slot: item.slot,
        rarity: item.rarity,
        eligibleCount: item.count,
        outputCount: Math.floor(item.count / 5),
      });
    }
  }

  groups.sort(
    (a, b) => GEM_RARITY_MAP[b.rarity].rank - GEM_RARITY_MAP[a.rarity].rank,
  );
  return groups;
}

export function computeTabRedDots(profile: PlayerProfile): Record<LobbyTabId, boolean> {
  const sweepsLeft = getDailySweepsLeft(profile);
  const hasClearedAnyStage = Object.values(profile.stats.stageStars).some((s) => s >= 1);
  const campaignDot = hasClearedAnyStage && sweepsLeft > 0;

  let equipmentDot = false;
  const equipped = getEquippedGemSet(profile);
  const gemByUid = new Map<string, GemInstance>();
  for (const g of profile.gems) gemByUid.set(g.uid, g);

  for (const slot of EQUIP_SLOTS) {
    const eq = profile.equipment[slot];
    if (eq.level < MAX_EQUIP_LEVEL) {
      const cost = equipUpgradeCost(eq.level);
      if (profile.currencies.gold >= cost.gold && profile.currencies.blueprints >= cost.blueprints) {
        equipmentDot = true;
        break;
      }
    }
    const unlocked = equipUnlockedSockets(eq.level);
    const hasEmptySocket = eq.sockets.slice(0, unlocked).some((u) => u === null);
    if (hasEmptySocket) {
      const usedAffixes = new Set<string>();
      for (const uid of eq.sockets) {
        if (!uid) continue;
        const g = gemByUid.get(uid);
        if (g) usedAffixes.add(g.affixId);
      }
      const hasCandidate = profile.gems.some(
        (g) => g.slot === slot && !equipped.has(g.uid) && !usedAffixes.has(g.affixId),
      );
      if (hasCandidate) {
        equipmentDot = true;
        break;
      }
    }
  }

  const forgeDot =
    profile.pendingWash !== null ||
    profile.gems.length > 230 ||
    getSynthesizableGroups(profile).length > 0;

  const supplyDot =
    profile.currencies.normalKeys >= 1 || profile.currencies.radiantKeys >= 1;

  const armoryDot =
    profile.wallLevel < MAX_WALL_LEVEL &&
    profile.currencies.gold >= wallUpgradeCost(profile.wallLevel);

  return {
    campaign: campaignDot,
    equipment: equipmentDot,
    forge: forgeDot,
    supply: supplyDot,
    armory: armoryDot,
  };
}

const REASON_MESSAGES: Record<string, string> = {
  max_level: '已达到最高等级',
  insufficient_gold: '金币不足',
  insufficient_blueprints: '装备图纸不足',
  insufficient_diamond: '钻石不足',
  insufficient_normal_keys: '普通军需钥匙不足',
  insufficient_radiant_keys: '璀璨军需钥匙不足',
  insufficient_wash_stones: '洗练石不足',
  socket_locked: '该宝石孔位尚未解锁',
  duplicate_affix_in_slot: '同一装备部位不可镶嵌相同词条宝石',
  gem_not_found: '未找到目标宝石',
  slot_mismatch: '宝石部位不匹配',
  max_rarity: '神话宝石已是最高品质',
  insufficient_gems: '同部位同品质未锁未镶宝石不足 5 颗',
  no_eligible_gems: '没有可分解的未锁未镶宝石',
  pending_wash_exists: '当前有待确认的洗练结果，请先选择保留或替换',
  no_pending_wash: '当前没有待确认的洗练结果',
  rarity_not_washable: '仅史诗 / 传说 / 神话宝石支持洗练',
  gem_inventory_full: '宝石背包已近上限（240），请先合成或分解',
  stage_not_cleared: '需先通关该关卡才可扫荡',
  daily_sweep_limit_reached: '今日免费扫荡次数已用完（每日 UTC 零点重置）',
  core_not_unlocked: '该核心幻形尚未解锁',
  skin_not_unlocked: '该枪械皮肤尚未解锁',
};

export function formatReason(reason?: string): string {
  if (!reason) return '操作失败';
  return REASON_MESSAGES[reason] ?? `操作未完成（${reason}）`;
}
