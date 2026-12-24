import { EQUIP_SLOTS, equipUnlockedSockets, type EquipSlot, type GemRarity } from '../data';
import {
  DAILY_FREE_SWEEP_LIMIT,
  MAX_GEM_INVENTORY,
  PROFILE_SCHEMA_VERSION,
  type Currencies,
  type EquipState,
  type GemInstance,
  type PlayerProfile,
} from './types';

export type {
  Currencies,
  EquipState,
  GemInstance,
  PendingGemWash,
  PlayerProfile,
  ProgressStats,
} from './types';
export { DAILY_FREE_SWEEP_LIMIT, MAX_GEM_INVENTORY, PROFILE_SCHEMA_VERSION } from './types';
export * from './reducers';

const RARITY_RANK: Record<GemRarity, number> = {
  common: 1,
  rare: 2,
  epic: 3,
  legendary: 4,
  mythic: 5,
};

function createInitialEquipment(): Record<EquipSlot, EquipState> {
  const result = {} as Record<EquipSlot, EquipState>;
  for (const slot of EQUIP_SLOTS) {
    result[slot] = { level: 1, sockets: [null, null, null, null, null] };
  }
  return result;
}

/**
 * Pure factory (caller supplies explicit timestamp so src/meta stays free of clock side effects).
 */
export function createInitialProfile(nowMs: number, utcDate = '1970-01-01'): PlayerProfile {
  return {
    schemaVersion: PROFILE_SCHEMA_VERSION,
    updatedAt: nowMs,
    currencies: {
      gold: 500,
      diamond: 300,
      normalKeys: 3,
      radiantKeys: 1,
      washStones: 5,
      blueprints: 10,
    },
    equipment: createInitialEquipment(),
    gems: [],
    pendingWash: null,
    unlockedCores: [],
    equippedCoreId: null,
    unlockedSkins: ['standard_rifle'],
    equippedSkinId: 'standard_rifle',
    wallLevel: 1,
    achievementsUnlocked: [],
    stats: {
      highestStageCleared: 0,
      stageStars: {},
      bestEndlessWave: 0,
      bestPeakDps: 0,
      totalKills: 0,
      totalRuns: 0,
      radiantPityCounter: 0,
      washPityPoints: 0,
      dailySweepUtcDate: utcDate,
      dailySweepsUsed: 0,
    },
  };
}

function mergeCurrencies(primary: Currencies, secondary: Currencies, mode: 'same_account' | 'cross_subject'): Currencies {
  if (mode === 'cross_subject') {
    return {
      gold: primary.gold + secondary.gold,
      diamond: primary.diamond + secondary.diamond,
      normalKeys: primary.normalKeys + secondary.normalKeys,
      radiantKeys: primary.radiantKeys + secondary.radiantKeys,
      washStones: primary.washStones + secondary.washStones,
      blueprints: primary.blueprints + secondary.blueprints,
    };
  }
  return {
    gold: Math.max(primary.gold, secondary.gold),
    diamond: Math.max(primary.diamond, secondary.diamond),
    normalKeys: Math.max(primary.normalKeys, secondary.normalKeys),
    radiantKeys: Math.max(primary.radiantKeys, secondary.radiantKeys),
    washStones: Math.max(primary.washStones, secondary.washStones),
    blueprints: Math.max(primary.blueprints, secondary.blueprints),
  };
}

function mergeGems(primary: GemInstance[], secondary: GemInstance[], equippedUids: Set<string>): GemInstance[] {
  const byUid = new Map<string, GemInstance>();
  for (const gem of primary) {
    byUid.set(gem.uid, gem);
  }
  for (const gem of secondary) {
    if (!byUid.has(gem.uid)) {
      byUid.set(gem.uid, gem);
    }
  }
  const merged = Array.from(byUid.values());
  if (merged.length <= MAX_GEM_INVENTORY) {
    return merged;
  }
  // Keep equipped & locked gems first, then highest rarity
  merged.sort((x, y) => {
    const xKeep = (equippedUids.has(x.uid) ? 2 : 0) + (x.locked ? 1 : 0);
    const yKeep = (equippedUids.has(y.uid) ? 2 : 0) + (y.locked ? 1 : 0);
    if (xKeep !== yKeep) return yKeep - xKeep;
    return RARITY_RANK[y.rarity] - RARITY_RANK[x.rarity];
  });
  return merged.slice(0, MAX_GEM_INVENTORY);
}

/**
 * Monotonic asset-union resolver:
 * - Never discards higher equipment levels, unlocked cores/skins, gems, or stage progress.
 * - `same_account`: concurrent write conflict on the same subject (takes max currencies to prevent double-spend duplication).
 * - `cross_subject`: merging a pre-login anonymous profile into an existing signed-in account.
 */
export function mergeProfiles(
  a: PlayerProfile,
  b: PlayerProfile,
  mode: 'same_account' | 'cross_subject' = 'same_account',
): PlayerProfile {
  const newer = a.updatedAt >= b.updatedAt ? a : b;
  const older = newer === a ? b : a;

  const equipment = {} as Record<EquipSlot, EquipState>;
  const equippedUids = new Set<string>();
  for (const slot of EQUIP_SLOTS) {
    const nSlot = newer.equipment[slot];
    const oSlot = older.equipment[slot];
    const nFilled = nSlot.sockets.filter(Boolean).length;
    const oFilled = oSlot.sockets.filter(Boolean).length;
    const chosenSockets = nFilled >= oFilled ? [...nSlot.sockets] : [...oSlot.sockets];
    for (const uid of chosenSockets) {
      if (uid) equippedUids.add(uid);
    }
    equipment[slot] = {
      level: Math.max(nSlot.level, oSlot.level),
      sockets: chosenSockets,
    };
  }

  const mergedStars: Record<string, number> = { ...older.stats.stageStars };
  for (const [stage, stars] of Object.entries(newer.stats.stageStars)) {
    mergedStars[stage] = Math.max(mergedStars[stage] ?? 0, stars);
  }

  const sameSweepDay = newer.stats.dailySweepUtcDate === older.stats.dailySweepUtcDate;
  const latestSweepDate =
    newer.stats.dailySweepUtcDate >= older.stats.dailySweepUtcDate
      ? newer.stats.dailySweepUtcDate
      : older.stats.dailySweepUtcDate;
  const dailySweepsUsed = sameSweepDay
    ? Math.max(newer.stats.dailySweepsUsed, older.stats.dailySweepsUsed)
    : latestSweepDate === newer.stats.dailySweepUtcDate
      ? newer.stats.dailySweepsUsed
      : older.stats.dailySweepsUsed;

  const gems = mergeGems(newer.gems, older.gems, equippedUids);
  const gemByUid = new Map(gems.map((g) => [g.uid, g]));
  for (const slot of EQUIP_SLOTS) {
    const unlockedCount = equipUnlockedSockets(equipment[slot].level);
    const seenAffixes = new Set<string>();
    equipment[slot].sockets = equipment[slot].sockets.map((uid, idx) => {
      if (!uid || idx >= unlockedCount) return null;
      const gem = gemByUid.get(uid);
      if (!gem || gem.slot !== slot) return null;
      if (seenAffixes.has(gem.affixId)) return null;
      seenAffixes.add(gem.affixId);
      return uid;
    });
  }

  const validGemUids = new Set(gemByUid.keys());

  const unlockedCores = Array.from(new Set([...newer.unlockedCores, ...older.unlockedCores]));
  const unlockedSkins = Array.from(new Set([...newer.unlockedSkins, ...older.unlockedSkins]));
  const achievementsUnlocked = Array.from(new Set([...newer.achievementsUnlocked, ...older.achievementsUnlocked]));

  const pendingWash =
    newer.pendingWash && validGemUids.has(newer.pendingWash.gemUid)
      ? newer.pendingWash
      : older.pendingWash && validGemUids.has(older.pendingWash.gemUid)
        ? older.pendingWash
        : null;

  return {
    schemaVersion: PROFILE_SCHEMA_VERSION,
    updatedAt: Math.max(a.updatedAt, b.updatedAt),
    currencies: mergeCurrencies(newer.currencies, older.currencies, mode),
    equipment,
    gems,
    pendingWash,
    unlockedCores,
    equippedCoreId: newer.equippedCoreId ?? older.equippedCoreId,
    unlockedSkins,
    equippedSkinId: newer.equippedSkinId || older.equippedSkinId || 'standard_rifle',
    wallLevel: Math.max(a.wallLevel, b.wallLevel),
    achievementsUnlocked,
    stats: {
      highestStageCleared: Math.max(a.stats.highestStageCleared, b.stats.highestStageCleared),
      stageStars: mergedStars,
      bestEndlessWave: Math.max(a.stats.bestEndlessWave, b.stats.bestEndlessWave),
      bestPeakDps: Math.max(a.stats.bestPeakDps, b.stats.bestPeakDps),
      totalKills: Math.max(a.stats.totalKills, b.stats.totalKills),
      totalRuns: Math.max(a.stats.totalRuns, b.stats.totalRuns),
      radiantPityCounter: Math.max(a.stats.radiantPityCounter, b.stats.radiantPityCounter),
      washPityPoints: Math.max(a.stats.washPityPoints, b.stats.washPityPoints),
      dailySweepUtcDate: latestSweepDate,
      dailySweepsUsed,
    },
  };
}
