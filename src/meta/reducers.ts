import {
  BASE_STATS,
  CHEST_CONFIGS,
  COMBAT_ZONES,
  CORE_MAP,
  EQUIP_SLOT_MAP,
  EQUIP_SLOTS,
  GEM_AFFIX_MAP,
  GEM_RARITIES,
  GEM_RARITY_MAP,
  GUN_SKIN_MAP,
  MAX_EQUIP_LEVEL,
  MAX_WALL_LEVEL,
  RADIANT_DIAMOND_SINGLE,
  RADIANT_DIAMOND_TEN,
  STAGE_MAP,
  WASH_PITY_THRESHOLD,
  endlessRunRewards,
  equipUnlockedSockets,
  equipUpgradeCost,
  getEligibleAffixes,
  regularStageDrop,
  wallHpBonus,
  wallReflectMultiplier,
  wallUpgradeCost,
  type AchievementId,
  type CoreId,
  type ElementType,
  type EquipSlot,
  type GemAffixId,
  type GemRarity,
  type GunSkinId,
} from '../data';
import { createRng, nextFloat, nextInt, type RngState } from '../engine/rng';
import type { CombatStats, RunSummary } from '../engine/types';
import {
  DAILY_FREE_SWEEP_LIMIT,
  MAX_GEM_INVENTORY,
  type GemInstance,
  type PendingGemWash,
  type PlayerProfile,
} from './types';

export interface MetaReducerContext {
  nowMs: number;
  utcDate: string;
  rngSeed: number;
}

export interface MetaActionOutcome<TData = undefined> {
  ok: boolean;
  profile: PlayerProfile;
  reason?: string;
  data?: TData;
  newAchievements?: readonly AchievementId[];
}

export interface SynthesizeOutcomeData {
  created: GemInstance[];
  consumedCount: number;
}

export interface DecomposeOutcomeData {
  goldGained: number;
  washStonesGained: number;
  decomposedCount: number;
}

export interface StartWashOutcomeData {
  pending: PendingGemWash;
  triggeredPity: boolean;
}

export interface OpenChestOutcomeData {
  gems: GemInstance[];
  bonusGold: number;
  bonusBlueprints: number;
}

export interface SweepOutcomeData {
  gold: number;
  blueprints: number;
  normalKeys: number;
  washStones: number;
  sweepsLeft: number;
}

export interface BattleResultOutcomeData {
  gold: number;
  diamond: number;
  blueprints: number;
  normalKeys: number;
  radiantKeys: number;
  washStones: number;
  isFirstClear: boolean;
  unlockedCoreId: CoreId | null;
  unlockedSkinId: GunSkinId | null;
  newRecords: {
    campaignStage?: number;
    endlessWave?: number;
    peakDps?: number;
  };
}

/**
 * Pure derivation of CombatStats from a PlayerProfile.
 * Enforces all spec v0.2.0 rules:
 * - Level-1 profile yields exact 40 ATK / 1000 WallHP / 5% crit / 150% critDmg
 * - `ordnance_dmg` boosts both `physical` and `ordnance`
 * - Hard caps: critRate <= 0.90, cdr <= 0.60
 */
export function deriveCombatStats(profile: PlayerProfile): CombatStats {
  let equipAtk = 0;
  let equipWallHp = 0;

  const gemByUid = new Map<string, GemInstance>();
  for (const gem of profile.gems) {
    gemByUid.set(gem.uid, gem);
  }

  let gemAtkFlat = 0;
  let gemAtkPct = 0;
  let critRate = BASE_STATS.CRIT_RATE;
  let critDmg = BASE_STATS.CRIT_DMG;
  let cdr = 0;
  let gunStartVolley = 0;
  let gunStartMaxHits: number = BASE_STATS.GUN_BASE_MAX_HITS;
  let bossDmgBonus = 0;
  let closeRangeDmgBonus = 0;
  let fullHpDmgBonus = 0;
  let debuffDmgBonus = 0;
  let gemWallHpFlat = 0;
  let wallImmuneHits = 0;
  let killHealWall = 0;
  let waveHealPct = 0;
  let statusDurBonus = 0;
  let executeChance = 0;
  let teleportChance = 0;
  let expBonus = 0;
  let gunRangeBonusPct = 0;
  let skillTriggerExpandPx = 0;

  const elementDmg: Record<ElementType, number> = {
    physical: 0,
    fire: 0,
    ice: 0,
    electric: 0,
    energy: 0,
    wind: 0,
    ordnance: 0,
  };

  for (const slot of EQUIP_SLOTS) {
    const eq = profile.equipment[slot];
    const slotDef = EQUIP_SLOT_MAP[slot];
    const lvDelta = Math.max(0, eq.level - 1);
    equipAtk += slotDef.atkPerLevel * lvDelta;
    equipWallHp += slotDef.wallHpPerLevel * lvDelta;

    const seenAffixesInSlot = new Set<string>();
    for (const uid of eq.sockets) {
      if (!uid) continue;
      const gem = gemByUid.get(uid);
      if (!gem || gem.slot !== slot) continue;
      if (seenAffixesInSlot.has(gem.affixId)) continue;
      seenAffixesInSlot.add(gem.affixId);

      const affixDef = GEM_AFFIX_MAP[gem.affixId as GemAffixId];
      if (!affixDef) continue;
      const v = gem.value;

      switch (affixDef.id) {
        case 'atk_flat':
          gemAtkFlat += v;
          break;
        case 'atk_pct':
          gemAtkPct += v / 100;
          break;
        case 'crit_rate':
          critRate += v / 100;
          break;
        case 'crit_dmg':
          critDmg += v / 100;
          break;
        case 'gun_volley_plus':
          gunStartVolley += v;
          break;
        case 'gun_pierce_plus':
          gunStartMaxHits += v;
          break;
        case 'cd_reduce':
          cdr += v / 100;
          break;
        case 'fire_dmg':
          elementDmg.fire += v / 100;
          break;
        case 'ice_dmg':
          elementDmg.ice += v / 100;
          break;
        case 'elec_dmg':
          elementDmg.electric += v / 100;
          break;
        case 'energy_dmg':
          elementDmg.energy += v / 100;
          break;
        case 'wind_dmg':
          elementDmg.wind += v / 100;
          break;
        case 'ordnance_dmg':
          elementDmg.physical += v / 100;
          elementDmg.ordnance += v / 100;
          break;
        case 'boss_dmg':
          bossDmgBonus += v / 100;
          break;
        case 'close_range_dmg':
          closeRangeDmgBonus += v / 100;
          break;
        case 'full_hp_dmg':
          fullHpDmgBonus += v / 100;
          break;
        case 'wall_hp_flat':
          gemWallHpFlat += v;
          break;
        case 'wall_immune_hits':
          wallImmuneHits += v;
          break;
        case 'kill_heal_wall':
          killHealWall += v;
          break;
        case 'wave_heal_pct':
          waveHealPct += v / 100;
          break;
        case 'status_dur':
          statusDurBonus += v / 100;
          break;
        case 'debuff_dmg':
          debuffDmgBonus += v / 100;
          break;
        case 'execute_chance':
          executeChance += v / 100;
          break;
        case 'teleport_chance':
          teleportChance += v / 100;
          break;
        case 'exp_bonus':
          expBonus += v / 100;
          break;
        case 'gun_range_pct':
          gunRangeBonusPct += v / 100;
          break;
        case 'trigger_zone_expand':
          skillTriggerExpandPx += v;
          break;
      }
    }
  }

  const equippedCoreId =
    profile.equippedCoreId && profile.unlockedCores.includes(profile.equippedCoreId)
      ? (profile.equippedCoreId as CoreId)
      : null;
  const coreDef = equippedCoreId ? CORE_MAP[equippedCoreId] : null;
  if (coreDef?.elementBonus) {
    elementDmg[coreDef.elementBonus.element] += coreDef.elementBonus.pct;
  }

  const equippedSkinId: GunSkinId =
    profile.unlockedSkins.includes(profile.equippedSkinId) &&
    profile.equippedSkinId in GUN_SKIN_MAP
      ? (profile.equippedSkinId as GunSkinId)
      : 'standard_rifle';
  const skinDef = GUN_SKIN_MAP[equippedSkinId];
  const gunFireRateMult = 1 + skinDef.fireRateBonusPct;
  gunStartMaxHits += skinDef.pierceBonus;
  gunStartVolley += skinDef.volleyBonus;
  critRate += skinDef.critRateBonus;
  critDmg += skinDef.critDmgBonus;

  const atk = Math.round((BASE_STATS.ATK + equipAtk + gemAtkFlat) * (1 + gemAtkPct));
  const rawWallHp = BASE_STATS.WALL_HP + equipWallHp + wallHpBonus(profile.wallLevel) + gemWallHpFlat;
  const maxWallHp = Math.round(rawWallHp * (1 + (coreDef?.wallHpPctBonus ?? 0)));

  return {
    atk,
    maxWallHp,
    critRate: Math.min(BASE_STATS.MAX_CRIT_RATE, Math.max(0, critRate)),
    critDmg,
    cdr: Math.min(BASE_STATS.MAX_CDR, Math.max(0, cdr)),
    gunFireRateMult,
    gunStartVolley,
    gunStartMaxHits,
    elementDmg,
    bossDmgBonus,
    closeRangeDmgBonus,
    fullHpDmgBonus,
    debuffDmgBonus,
    wallImmuneHits,
    killHealWall,
    waveHealPct,
    statusDurBonus,
    executeChance,
    teleportChance,
    expBonus,
    gunRangeBonusPct: Math.max(0, gunRangeBonusPct),
    skillTriggerExpandPx: Math.min(
      COMBAT_ZONES.MAX_SKILL_TRIGGER_EXPAND_PX,
      Math.max(0, skillTriggerExpandPx),
    ),
    wallReflectMult: wallReflectMultiplier(profile.wallLevel),
    startingSkillId: coreDef?.startingSkillId ?? null,
    equippedSkinId,
    equippedCoreId,
  };
}

export function computeCombatPower(stats: CombatStats): number {
  const maxElem = Math.max(
    stats.elementDmg.fire,
    stats.elementDmg.ice,
    stats.elementDmg.electric,
    stats.elementDmg.energy,
    stats.elementDmg.wind,
    stats.elementDmg.physical,
  );
  const offense =
    stats.atk *
    stats.gunFireRateMult *
    (1 + stats.gunStartVolley * 0.45 + (stats.gunStartMaxHits - 1) * 0.18) *
    (1 + stats.critRate * (stats.critDmg - 1)) *
    (1 + maxElem + stats.cdr * 0.8 + stats.bossDmgBonus * 0.35);
  const defense = stats.maxWallHp * 0.12 + stats.wallImmuneHits * 45 + stats.killHealWall * 12;
  return Math.round(offense * 2.5 + defense);
}

// --- Pure internal helpers ---

function collectEquippedGemUids(profile: PlayerProfile): Set<string> {
  const equipped = new Set<string>();
  for (const slot of EQUIP_SLOTS) {
    const sockets = profile.equipment[slot].sockets;
    for (const uid of sockets) {
      if (uid) equipped.add(uid);
    }
  }
  return equipped;
}

function generateGemUid(
  nowMs: number,
  rng: RngState,
  usedUids: Set<string>,
): { uid: string; nextRng: RngState } {
  let cursor = rng;
  const tsPart = (Math.floor(nowMs) >>> 0).toString(36);
  for (let attempt = 0; attempt < 64; attempt++) {
    const r = nextInt(cursor, 0, 0x100000);
    cursor = r.next;
    const candidate = `g_${tsPart}_${r.value.toString(36)}`;
    if (!usedUids.has(candidate)) {
      usedUids.add(candidate);
      return { uid: candidate, nextRng: cursor };
    }
  }
  let suffix = usedUids.size;
  while (usedUids.has(`g_${tsPart}_${suffix.toString(36)}`)) {
    suffix++;
  }
  const fallback = `g_${tsPart}_${suffix.toString(36)}`;
  usedUids.add(fallback);
  return { uid: fallback, nextRng: cursor };
}

function rollEligibleAffix(
  slot: EquipSlot,
  rarity: GemRarity,
  rng: RngState,
  options?: { onlyT0?: boolean; excludeAffixId?: string },
): { affixId: GemAffixId; value: number; nextRng: RngState } {
  let pool = getEligibleAffixes(slot, rarity, options);
  if (pool.length === 0 && options?.onlyT0 && options?.excludeAffixId) {
    pool = getEligibleAffixes(slot, rarity, { onlyT0: true });
  }
  if (pool.length === 0 && options?.excludeAffixId) {
    pool = getEligibleAffixes(slot, rarity);
  }
  const picked = nextInt(rng, 0, pool.length);
  const affix = pool[picked.value];
  const value = affix.values[rarity] ?? 0;
  return { affixId: affix.id, value, nextRng: picked.next };
}

function rollChestRarity(
  rates: Readonly<Record<GemRarity, number>>,
  rng: RngState,
): { rarity: GemRarity; nextRng: RngState } {
  const { value: roll, next } = nextFloat(rng);
  let cumulative = 0;
  let lastNonZero: GemRarity = 'common';
  for (const rarity of GEM_RARITIES) {
    const weight = rates[rarity];
    if (weight <= 0) continue;
    lastNonZero = rarity;
    cumulative += weight;
    if (roll < cumulative) {
      return { rarity, nextRng: next };
    }
  }
  return { rarity: lastNonZero, nextRng: next };
}

function mergeAchievementsIntoProfile(
  profile: PlayerProfile,
  newAchievements: readonly AchievementId[],
): PlayerProfile {
  if (newAchievements.length === 0) return profile;
  return {
    ...profile,
    achievementsUnlocked: [...profile.achievementsUnlocked, ...newAchievements],
  };
}

// --- Meta Reducers ---

export function upgradeEquipment(
  profile: PlayerProfile,
  slot: EquipSlot,
  nowMs: number,
): MetaActionOutcome {
  const currentEq = profile.equipment[slot];
  if (!currentEq) {
    return { ok: false, profile, reason: 'invalid_slot' };
  }
  if (currentEq.level >= MAX_EQUIP_LEVEL) {
    return { ok: false, profile, reason: 'max_level' };
  }
  const cost = equipUpgradeCost(currentEq.level);
  if (profile.currencies.gold < cost.gold) {
    return { ok: false, profile, reason: 'insufficient_gold' };
  }
  if (profile.currencies.blueprints < cost.blueprints) {
    return { ok: false, profile, reason: 'insufficient_blueprints' };
  }

  const nextProfile: PlayerProfile = {
    ...profile,
    updatedAt: nowMs,
    currencies: {
      ...profile.currencies,
      gold: profile.currencies.gold - cost.gold,
      blueprints: profile.currencies.blueprints - cost.blueprints,
    },
    equipment: {
      ...profile.equipment,
      [slot]: {
        ...currentEq,
        level: currentEq.level + 1,
        sockets: [...currentEq.sockets],
      },
    },
  };
  return { ok: true, profile: nextProfile };
}

export function upgradeWall(profile: PlayerProfile, nowMs: number): MetaActionOutcome {
  if (profile.wallLevel >= MAX_WALL_LEVEL) {
    return { ok: false, profile, reason: 'max_level' };
  }
  const cost = wallUpgradeCost(profile.wallLevel);
  if (profile.currencies.gold < cost) {
    return { ok: false, profile, reason: 'insufficient_gold' };
  }

  const nextProfile: PlayerProfile = {
    ...profile,
    updatedAt: nowMs,
    wallLevel: profile.wallLevel + 1,
    currencies: {
      ...profile.currencies,
      gold: profile.currencies.gold - cost,
    },
  };
  return { ok: true, profile: nextProfile };
}

export function equipGem(
  profile: PlayerProfile,
  slot: EquipSlot,
  socketIndex: number,
  gemUid: string | null,
  nowMs: number,
): MetaActionOutcome {
  const currentEq = profile.equipment[slot];
  if (!currentEq) {
    return { ok: false, profile, reason: 'invalid_slot' };
  }
  if (!Number.isInteger(socketIndex) || socketIndex < 0 || socketIndex >= 5) {
    return { ok: false, profile, reason: 'invalid_socket' };
  }
  const unlockedCount = equipUnlockedSockets(currentEq.level);
  if (socketIndex >= unlockedCount) {
    return { ok: false, profile, reason: 'socket_locked' };
  }

  const nextSockets = [...currentEq.sockets];

  if (gemUid === null) {
    nextSockets[socketIndex] = null;
    const nextProfile: PlayerProfile = {
      ...profile,
      updatedAt: nowMs,
      equipment: {
        ...profile.equipment,
        [slot]: {
          ...currentEq,
          sockets: nextSockets,
        },
      },
    };
    return { ok: true, profile: nextProfile };
  }

  const targetGem = profile.gems.find((g) => g.uid === gemUid);
  if (!targetGem) {
    return { ok: false, profile, reason: 'gem_not_found' };
  }
  if (targetGem.slot !== slot) {
    return { ok: false, profile, reason: 'slot_mismatch' };
  }

  const existingIndex = nextSockets.indexOf(gemUid);
  if (existingIndex === socketIndex) {
    return {
      ok: true,
      profile: {
        ...profile,
        updatedAt: nowMs,
        equipment: {
          ...profile.equipment,
          [slot]: {
            ...currentEq,
            sockets: nextSockets,
          },
        },
      },
    };
  }

  const gemByUid = new Map<string, GemInstance>();
  for (const g of profile.gems) {
    gemByUid.set(g.uid, g);
  }

  for (let i = 0; i < nextSockets.length; i++) {
    if (i === socketIndex || i === existingIndex) continue;
    const otherUid = nextSockets[i];
    if (!otherUid) continue;
    const otherGem = gemByUid.get(otherUid);
    if (otherGem && otherGem.affixId === targetGem.affixId) {
      return { ok: false, profile, reason: 'duplicate_affix_in_slot' };
    }
  }

  if (existingIndex !== -1) {
    nextSockets[existingIndex] = null;
  }
  nextSockets[socketIndex] = gemUid;

  const nextProfile: PlayerProfile = {
    ...profile,
    updatedAt: nowMs,
    equipment: {
      ...profile.equipment,
      [slot]: {
        ...currentEq,
        sockets: nextSockets,
      },
    },
  };
  return { ok: true, profile: nextProfile };
}

export function toggleGemLock(
  profile: PlayerProfile,
  gemUid: string,
  nowMs: number,
): MetaActionOutcome {
  const idx = profile.gems.findIndex((g) => g.uid === gemUid);
  if (idx === -1) {
    return { ok: false, profile, reason: 'gem_not_found' };
  }
  const nextGems = profile.gems.map((g, i) => (i === idx ? { ...g, locked: !g.locked } : g));
  return {
    ok: true,
    profile: {
      ...profile,
      updatedAt: nowMs,
      gems: nextGems,
    },
  };
}

export function synthesizeGems(
  profile: PlayerProfile,
  slot: EquipSlot,
  rarity: GemRarity,
  ctx: MetaReducerContext,
): MetaActionOutcome<SynthesizeOutcomeData> {
  const rarityDef = GEM_RARITY_MAP[rarity];
  if (!rarityDef || !rarityDef.nextRarity) {
    return { ok: false, profile, reason: 'max_rarity' };
  }
  if (!(slot in profile.equipment)) {
    return { ok: false, profile, reason: 'invalid_slot' };
  }

  const equipped = collectEquippedGemUids(profile);
  const pendingUid = profile.pendingWash?.gemUid ?? null;
  const eligible = profile.gems.filter(
    (g) =>
      g.slot === slot &&
      g.rarity === rarity &&
      !g.locked &&
      !equipped.has(g.uid) &&
      g.uid !== pendingUid,
  );

  const batchCount = Math.floor(eligible.length / 5);
  if (batchCount < 1) {
    return { ok: false, profile, reason: 'insufficient_gems' };
  }

  const consumedCount = batchCount * 5;
  const consumedUids = new Set(eligible.slice(0, consumedCount).map((g) => g.uid));
  const remainingGems = profile.gems.filter((g) => !consumedUids.has(g.uid));

  const nextRarity = rarityDef.nextRarity;
  let rng = createRng(ctx.rngSeed);
  const usedUids = new Set(profile.gems.map((g) => g.uid));
  const created: GemInstance[] = [];

  for (let i = 0; i < batchCount; i++) {
    const idRes = generateGemUid(ctx.nowMs, rng, usedUids);
    rng = idRes.nextRng;
    const affixRes = rollEligibleAffix(slot, nextRarity, rng);
    rng = affixRes.nextRng;
    created.push({
      uid: idRes.uid,
      slot,
      rarity: nextRarity,
      affixId: affixRes.affixId,
      value: affixRes.value,
      locked: false,
    });
  }

  const candidateProfile: PlayerProfile = {
    ...profile,
    updatedAt: ctx.nowMs,
    gems: [...remainingGems, ...created],
  };

  const newAchievements = evaluateAchievements(candidateProfile);
  const finalProfile = mergeAchievementsIntoProfile(candidateProfile, newAchievements);

  return {
    ok: true,
    profile: finalProfile,
    data: { created, consumedCount },
    newAchievements,
  };
}

export function decomposeGems(
  profile: PlayerProfile,
  gemUids: readonly string[],
  nowMs: number,
): MetaActionOutcome<DecomposeOutcomeData> {
  if (gemUids.length === 0) {
    return { ok: false, profile, reason: 'no_eligible_gems' };
  }

  const targetSet = new Set(gemUids);
  const equipped = collectEquippedGemUids(profile);
  const pendingUid = profile.pendingWash?.gemUid ?? null;

  const decomposedUids = new Set<string>();
  let goldGained = 0;
  let washStonesGained = 0;

  for (const gem of profile.gems) {
    if (!targetSet.has(gem.uid)) continue;
    if (gem.locked || equipped.has(gem.uid) || gem.uid === pendingUid) continue;
    const rarityDef = GEM_RARITY_MAP[gem.rarity];
    if (!rarityDef) continue;
    decomposedUids.add(gem.uid);
    goldGained += rarityDef.decomposeGold;
    washStonesGained += rarityDef.decomposeWashStones;
  }

  if (decomposedUids.size === 0) {
    return { ok: false, profile, reason: 'no_eligible_gems' };
  }

  const nextProfile: PlayerProfile = {
    ...profile,
    updatedAt: nowMs,
    currencies: {
      ...profile.currencies,
      gold: profile.currencies.gold + goldGained,
      washStones: profile.currencies.washStones + washStonesGained,
    },
    gems: profile.gems.filter((g) => !decomposedUids.has(g.uid)),
  };

  return {
    ok: true,
    profile: nextProfile,
    data: {
      goldGained,
      washStonesGained,
      decomposedCount: decomposedUids.size,
    },
  };
}

export function startGemWash(
  profile: PlayerProfile,
  gemUid: string,
  ctx: MetaReducerContext,
): MetaActionOutcome<StartWashOutcomeData> {
  if (profile.pendingWash !== null) {
    return { ok: false, profile, reason: 'pending_wash_exists' };
  }

  const gem = profile.gems.find((g) => g.uid === gemUid);
  if (!gem) {
    return { ok: false, profile, reason: 'gem_not_found' };
  }

  const rarityDef = GEM_RARITY_MAP[gem.rarity];
  if (!rarityDef || rarityDef.washStoneCost <= 0) {
    return { ok: false, profile, reason: 'rarity_not_washable' };
  }

  if (profile.currencies.washStones < rarityDef.washStoneCost) {
    return { ok: false, profile, reason: 'insufficient_wash_stones' };
  }

  let nextWashPityPoints = profile.stats.washPityPoints;
  let triggeredPity = false;

  if (rarityDef.countsTowardWashPity) {
    nextWashPityPoints += rarityDef.washStoneCost;
    if (nextWashPityPoints >= WASH_PITY_THRESHOLD) {
      triggeredPity = true;
      nextWashPityPoints = 0;
    }
  }

  const rng = createRng(ctx.rngSeed);
  const rolled = rollEligibleAffix(gem.slot, gem.rarity, rng, {
    onlyT0: triggeredPity,
    excludeAffixId: gem.affixId,
  });

  const pending: PendingGemWash = {
    gemUid: gem.uid,
    affixId: rolled.affixId,
    value: rolled.value,
  };

  const nextProfile: PlayerProfile = {
    ...profile,
    updatedAt: ctx.nowMs,
    currencies: {
      ...profile.currencies,
      washStones: profile.currencies.washStones - rarityDef.washStoneCost,
    },
    pendingWash: pending,
    stats: {
      ...profile.stats,
      washPityPoints: nextWashPityPoints,
    },
  };

  return {
    ok: true,
    profile: nextProfile,
    data: { pending, triggeredPity },
  };
}

export function resolveGemWash(
  profile: PlayerProfile,
  accept: boolean,
  nowMs: number,
): MetaActionOutcome {
  const pending = profile.pendingWash;
  if (!pending) {
    return { ok: false, profile, reason: 'no_pending_wash' };
  }

  if (!accept) {
    return {
      ok: true,
      profile: {
        ...profile,
        updatedAt: nowMs,
        pendingWash: null,
      },
    };
  }

  const targetIndex = profile.gems.findIndex((g) => g.uid === pending.gemUid);
  if (targetIndex === -1) {
    return {
      ok: false,
      profile: {
        ...profile,
        updatedAt: nowMs,
        pendingWash: null,
      },
      reason: 'gem_not_found',
    };
  }

  const targetGem = profile.gems[targetIndex];
  const updatedGem: GemInstance = {
    ...targetGem,
    affixId: pending.affixId,
    value: pending.value,
  };
  const nextGems = profile.gems.map((g, i) => (i === targetIndex ? updatedGem : g));

  let nextEquipment = profile.equipment;
  const slotEq = profile.equipment[targetGem.slot];
  const equippedIdx = slotEq.sockets.indexOf(targetGem.uid);

  if (equippedIdx !== -1) {
    const gemByUid = new Map<string, GemInstance>();
    for (const g of nextGems) {
      gemByUid.set(g.uid, g);
    }
    let hasDuplicate = false;
    for (let i = 0; i < slotEq.sockets.length; i++) {
      if (i === equippedIdx) continue;
      const otherUid = slotEq.sockets[i];
      if (!otherUid) continue;
      const otherGem = gemByUid.get(otherUid);
      if (otherGem && otherGem.affixId === updatedGem.affixId) {
        hasDuplicate = true;
        break;
      }
    }
    if (hasDuplicate) {
      const nextSockets = [...slotEq.sockets];
      nextSockets[equippedIdx] = null;
      nextEquipment = {
        ...profile.equipment,
        [targetGem.slot]: {
          ...slotEq,
          sockets: nextSockets,
        },
      };
    }
  }

  return {
    ok: true,
    profile: {
      ...profile,
      updatedAt: nowMs,
      gems: nextGems,
      equipment: nextEquipment,
      pendingWash: null,
    },
  };
}

export function openChest(
  profile: PlayerProfile,
  chest: 'normal' | 'radiant',
  count: 1 | 10,
  payWithDiamond: boolean,
  ctx: MetaReducerContext,
): MetaActionOutcome<OpenChestOutcomeData> {
  const config = CHEST_CONFIGS[chest];
  if (!config) {
    return { ok: false, profile, reason: 'invalid_chest' };
  }
  if (count !== 1 && count !== 10) {
    return { ok: false, profile, reason: 'invalid_count' };
  }

  if (
    (count === 10 && profile.gems.length > 230) ||
    profile.gems.length + count > MAX_GEM_INVENTORY
  ) {
    return { ok: false, profile, reason: 'gem_inventory_full' };
  }

  const nextCurrencies = { ...profile.currencies };

  if (chest === 'normal') {
    if (nextCurrencies.normalKeys < count) {
      return { ok: false, profile, reason: 'insufficient_normal_keys' };
    }
    nextCurrencies.normalKeys -= count;
  } else {
    if (payWithDiamond) {
      const diamondCost = count === 10 ? RADIANT_DIAMOND_TEN : RADIANT_DIAMOND_SINGLE;
      if (nextCurrencies.diamond < diamondCost) {
        return { ok: false, profile, reason: 'insufficient_diamond' };
      }
      nextCurrencies.diamond -= diamondCost;
    } else {
      if (nextCurrencies.radiantKeys < count) {
        return { ok: false, profile, reason: 'insufficient_radiant_keys' };
      }
      nextCurrencies.radiantKeys -= count;
    }
  }

  let rng = createRng(ctx.rngSeed);
  let radiantPity = profile.stats.radiantPityCounter;
  const pulledRarities: GemRarity[] = [];

  for (let i = 0; i < count; i++) {
    let rarity: GemRarity;
    if (chest === 'radiant') {
      radiantPity += 1;
      if (config.mythicPityPulls !== null && radiantPity >= config.mythicPityPulls) {
        rarity = 'mythic';
        radiantPity = 0;
      } else {
        const res = rollChestRarity(config.rates, rng);
        rarity = res.rarity;
        rng = res.nextRng;
        if (rarity === 'mythic') {
          radiantPity = 0;
        }
      }
    } else {
      const res = rollChestRarity(config.rates, rng);
      rarity = res.rarity;
      rng = res.nextRng;
    }
    pulledRarities.push(rarity);
  }

  if (count === 10) {
    const minRank = GEM_RARITY_MAP[config.tenPullMinRarity].rank;
    const hitGuarantee = pulledRarities.some((r) => GEM_RARITY_MAP[r].rank >= minRank);
    if (!hitGuarantee) {
      pulledRarities[9] = config.tenPullMinRarity;
    }
  }

  const usedUids = new Set(profile.gems.map((g) => g.uid));
  const createdGems: GemInstance[] = [];

  for (const rarity of pulledRarities) {
    const slotPick = nextInt(rng, 0, EQUIP_SLOTS.length);
    rng = slotPick.next;
    const slot = EQUIP_SLOTS[slotPick.value];

    const idRes = generateGemUid(ctx.nowMs, rng, usedUids);
    rng = idRes.nextRng;

    const affixRes = rollEligibleAffix(slot, rarity, rng);
    rng = affixRes.nextRng;

    createdGems.push({
      uid: idRes.uid,
      slot,
      rarity,
      affixId: affixRes.affixId,
      value: affixRes.value,
      locked: false,
    });
  }

  const bonusGold = config.bonusGoldPerPull * count;
  const bonusBlueprints = config.bonusBlueprintsPerPull * count;
  nextCurrencies.gold += bonusGold;
  nextCurrencies.blueprints += bonusBlueprints;

  const candidateProfile: PlayerProfile = {
    ...profile,
    updatedAt: ctx.nowMs,
    currencies: nextCurrencies,
    gems: [...profile.gems, ...createdGems],
    stats: {
      ...profile.stats,
      radiantPityCounter: radiantPity,
    },
  };

  const newAchievements = evaluateAchievements(candidateProfile);
  const finalProfile = mergeAchievementsIntoProfile(candidateProfile, newAchievements);

  return {
    ok: true,
    profile: finalProfile,
    data: {
      gems: createdGems,
      bonusGold,
      bonusBlueprints,
    },
    newAchievements,
  };
}

export function equipCore(
  profile: PlayerProfile,
  coreId: CoreId | null,
  nowMs: number,
): MetaActionOutcome {
  if (coreId === null) {
    return {
      ok: true,
      profile: {
        ...profile,
        updatedAt: nowMs,
        equippedCoreId: null,
      },
    };
  }
  if (!(coreId in CORE_MAP)) {
    return { ok: false, profile, reason: 'invalid_core' };
  }
  if (!profile.unlockedCores.includes(coreId)) {
    return { ok: false, profile, reason: 'core_not_unlocked' };
  }
  return {
    ok: true,
    profile: {
      ...profile,
      updatedAt: nowMs,
      equippedCoreId: coreId,
    },
  };
}

export function equipSkin(
  profile: PlayerProfile,
  skinId: GunSkinId,
  nowMs: number,
): MetaActionOutcome {
  if (!(skinId in GUN_SKIN_MAP)) {
    return { ok: false, profile, reason: 'invalid_skin' };
  }
  if (!profile.unlockedSkins.includes(skinId)) {
    return { ok: false, profile, reason: 'skin_not_unlocked' };
  }
  return {
    ok: true,
    profile: {
      ...profile,
      updatedAt: nowMs,
      equippedSkinId: skinId,
    },
  };
}

export function sweepStage(
  profile: PlayerProfile,
  stageId: number,
  ctx: MetaReducerContext,
): MetaActionOutcome<SweepOutcomeData> {
  if (!(stageId in STAGE_MAP)) {
    return { ok: false, profile, reason: 'invalid_stage' };
  }
  const stars = profile.stats.stageStars[String(stageId)] ?? 0;
  if (stars < 1) {
    return { ok: false, profile, reason: 'stage_not_cleared' };
  }

  const usedToday =
    profile.stats.dailySweepUtcDate === ctx.utcDate ? profile.stats.dailySweepsUsed : 0;
  if (usedToday >= DAILY_FREE_SWEEP_LIMIT) {
    return { ok: false, profile, reason: 'daily_sweep_limit_reached' };
  }

  const drop = regularStageDrop(stageId);
  const rng = createRng(ctx.rngSeed);
  const { value: roll } = nextFloat(rng);
  const washStones = roll < drop.washStoneChance ? 1 : 0;
  const nextUsed = usedToday + 1;

  const nextProfile: PlayerProfile = {
    ...profile,
    updatedAt: ctx.nowMs,
    currencies: {
      ...profile.currencies,
      gold: profile.currencies.gold + drop.gold,
      blueprints: profile.currencies.blueprints + drop.blueprints,
      normalKeys: profile.currencies.normalKeys + drop.normalKeys,
      washStones: profile.currencies.washStones + washStones,
    },
    stats: {
      ...profile.stats,
      dailySweepUtcDate: ctx.utcDate,
      dailySweepsUsed: nextUsed,
    },
  };

  return {
    ok: true,
    profile: nextProfile,
    data: {
      gold: drop.gold,
      blueprints: drop.blueprints,
      normalKeys: drop.normalKeys,
      washStones,
      sweepsLeft: DAILY_FREE_SWEEP_LIMIT - nextUsed,
    },
  };
}

export function applyBattleResult(
  profile: PlayerProfile,
  summary: RunSummary,
  ctx: MetaReducerContext,
): MetaActionOutcome<BattleResultOutcomeData> {
  const safeKills = Math.max(0, Math.floor(summary.kills));
  const safePeakDps = Math.max(0, Math.floor(summary.peakDps));

  const nextTotalRuns = profile.stats.totalRuns + 1;
  const nextTotalKills = profile.stats.totalKills + safeKills;
  const nextBestPeakDps = Math.max(profile.stats.bestPeakDps, safePeakDps);

  const newRecords: BattleResultOutcomeData['newRecords'] = {};
  if (safePeakDps > profile.stats.bestPeakDps && safePeakDps >= 1) {
    newRecords.peakDps = safePeakDps;
  }

  let gold = 0;
  let diamond = 0;
  let blueprints = 0;
  let normalKeys = 0;
  let radiantKeys = 0;
  let washStones = 0;
  let isFirstClear = false;
  let unlockedCoreId: CoreId | null = null;
  let unlockedSkinId: GunSkinId | null = null;

  let highestStageCleared = profile.stats.highestStageCleared;
  let bestEndlessWave = profile.stats.bestEndlessWave;
  const nextStageStars: Record<string, number> = { ...profile.stats.stageStars };
  const nextUnlockedCores = [...profile.unlockedCores];
  const nextUnlockedSkins = [...profile.unlockedSkins];

  let rng = createRng(ctx.rngSeed);

  if (summary.mode === 'campaign') {
    const stageDef = STAGE_MAP[summary.stageId];
    if (summary.victory && stageDef) {
      const stageKey = String(summary.stageId);
      const prevStars = nextStageStars[stageKey] ?? 0;
      isFirstClear = prevStars === 0 && summary.stageId > profile.stats.highestStageCleared;

      const earnedStars = Math.max(1, Math.min(3, Math.floor(summary.stars)));
      nextStageStars[stageKey] = Math.max(prevStars, earnedStars);

      if (summary.stageId > highestStageCleared) {
        highestStageCleared = summary.stageId;
        newRecords.campaignStage = highestStageCleared;
      }

      const drop = regularStageDrop(summary.stageId);
      gold += drop.gold;
      blueprints += drop.blueprints;
      normalKeys += drop.normalKeys;
      const roll = nextFloat(rng);
      rng = roll.next;
      if (roll.value < drop.washStoneChance) {
        washStones += 1;
      }

      if (isFirstClear) {
        gold += stageDef.firstClearReward.gold;
        diamond += stageDef.firstClearReward.diamond;
        blueprints += stageDef.firstClearReward.blueprints;
        radiantKeys += stageDef.firstClearReward.radiantKeys;
      }

      if (stageDef.unlockCoreId && !nextUnlockedCores.includes(stageDef.unlockCoreId)) {
        nextUnlockedCores.push(stageDef.unlockCoreId);
        unlockedCoreId = stageDef.unlockCoreId;
      }
      if (stageDef.unlockSkinId && !nextUnlockedSkins.includes(stageDef.unlockSkinId)) {
        nextUnlockedSkins.push(stageDef.unlockSkinId);
        unlockedSkinId = stageDef.unlockSkinId;
      }
    }
  } else if (summary.mode === 'endless') {
    const waves = Math.max(0, Math.floor(summary.wavesCleared));
    if (waves > bestEndlessWave) {
      bestEndlessWave = waves;
      if (waves >= 1) {
        newRecords.endlessWave = waves;
      }
    }
    const rewards = endlessRunRewards(waves);
    gold += rewards.gold;
    blueprints += rewards.blueprints;
    normalKeys += rewards.normalKeys;
    radiantKeys += rewards.radiantKeys;
    washStones += rewards.washStones;
  }

  const candidateProfile: PlayerProfile = {
    ...profile,
    updatedAt: ctx.nowMs,
    currencies: {
      gold: profile.currencies.gold + gold,
      diamond: profile.currencies.diamond + diamond,
      normalKeys: profile.currencies.normalKeys + normalKeys,
      radiantKeys: profile.currencies.radiantKeys + radiantKeys,
      washStones: profile.currencies.washStones + washStones,
      blueprints: profile.currencies.blueprints + blueprints,
    },
    unlockedCores: nextUnlockedCores,
    unlockedSkins: nextUnlockedSkins,
    stats: {
      ...profile.stats,
      highestStageCleared,
      stageStars: nextStageStars,
      bestEndlessWave,
      bestPeakDps: nextBestPeakDps,
      totalKills: nextTotalKills,
      totalRuns: nextTotalRuns,
    },
  };

  const newAchievements = evaluateAchievements(candidateProfile, summary);
  const finalProfile = mergeAchievementsIntoProfile(candidateProfile, newAchievements);

  return {
    ok: true,
    profile: finalProfile,
    data: {
      gold,
      diamond,
      blueprints,
      normalKeys,
      radiantKeys,
      washStones,
      isFirstClear,
      unlockedCoreId,
      unlockedSkinId,
      newRecords,
    },
    newAchievements,
  };
}

export function evaluateAchievements(
  profile: PlayerProfile,
  summary?: RunSummary,
): AchievementId[] {
  const already = new Set(profile.achievementsUnlocked);
  const unlocked: AchievementId[] = [];

  const grant = (id: AchievementId, condition: boolean) => {
    if (condition && !already.has(id)) {
      already.add(id);
      unlocked.push(id);
    }
  };

  const highestStage = profile.stats.highestStageCleared;
  const totalKills = profile.stats.totalKills;
  const bestEndless = Math.max(
    profile.stats.bestEndlessWave,
    summary?.mode === 'endless' ? summary.wavesCleared : 0,
  );
  const synCount = summary
    ? Math.max(summary.synergiesTriggered, summary.synergyIds.length)
    : 0;

  grant('first_clear', highestStage >= 1);
  grant('stage_5_clear', highestStage >= 5);
  grant('stage_10_clear', highestStage >= 10);
  grant('stage_20_clear', highestStage >= 20);
  grant(
    'perfect_defense',
    Boolean(
      summary &&
        summary.mode === 'campaign' &&
        summary.victory &&
        summary.wallHpLostTotal === 0,
    ),
  );
  grant('kill_1000', totalKills >= 1000);
  grant('kill_10000', totalKills >= 10000);
  grant('synergy_first', synCount >= 1);
  grant('synergy_3_in_run', synCount >= 3);
  grant('red_gem_obtained', profile.gems.some((g) => g.rarity === 'mythic'));
  grant('endless_wave_20', bestEndless >= 20);
  grant('endless_wave_50', bestEndless >= 50);

  return unlocked;
}
