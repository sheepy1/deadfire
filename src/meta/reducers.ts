import {
  BASE_STATS,
  CORE_MAP,
  EQUIP_SLOT_MAP,
  EQUIP_SLOTS,
  GEM_AFFIX_MAP,
  GUN_SKIN_MAP,
  wallHpBonus,
  wallReflectMultiplier,
  type AchievementId,
  type CoreId,
  type ElementType,
  type EquipSlot,
  type GemAffixId,
  type GemRarity,
  type GunSkinId,
} from '../data';
import type { CombatStats, RunSummary } from '../engine/types';
import type { GemInstance, PendingGemWash, PlayerProfile } from './types';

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

// --- Frozen Meta Reducer Signatures (implemented in Wave 2 C5-meta-and-lobby) ---

export function upgradeEquipment(
  profile: PlayerProfile,
  _slot: EquipSlot,
  _nowMs: number,
): MetaActionOutcome {
  return { ok: false, profile, reason: 'not_implemented' };
}

export function upgradeWall(profile: PlayerProfile, _nowMs: number): MetaActionOutcome {
  return { ok: false, profile, reason: 'not_implemented' };
}

export function equipGem(
  profile: PlayerProfile,
  _slot: EquipSlot,
  _socketIndex: number,
  _gemUid: string | null,
  _nowMs: number,
): MetaActionOutcome {
  return { ok: false, profile, reason: 'not_implemented' };
}

export function toggleGemLock(
  profile: PlayerProfile,
  _gemUid: string,
  _nowMs: number,
): MetaActionOutcome {
  return { ok: false, profile, reason: 'not_implemented' };
}

export function synthesizeGems(
  profile: PlayerProfile,
  _slot: EquipSlot,
  _rarity: GemRarity,
  _ctx: MetaReducerContext,
): MetaActionOutcome<SynthesizeOutcomeData> {
  return { ok: false, profile, reason: 'not_implemented' };
}

export function decomposeGems(
  profile: PlayerProfile,
  _gemUids: readonly string[],
  _nowMs: number,
): MetaActionOutcome<DecomposeOutcomeData> {
  return { ok: false, profile, reason: 'not_implemented' };
}

export function startGemWash(
  profile: PlayerProfile,
  _gemUid: string,
  _ctx: MetaReducerContext,
): MetaActionOutcome<StartWashOutcomeData> {
  return { ok: false, profile, reason: 'not_implemented' };
}

export function resolveGemWash(
  profile: PlayerProfile,
  _accept: boolean,
  _nowMs: number,
): MetaActionOutcome {
  return { ok: false, profile, reason: 'not_implemented' };
}

export function openChest(
  profile: PlayerProfile,
  _chest: 'normal' | 'radiant',
  _count: 1 | 10,
  _payWithDiamond: boolean,
  _ctx: MetaReducerContext,
): MetaActionOutcome<OpenChestOutcomeData> {
  return { ok: false, profile, reason: 'not_implemented' };
}

export function equipCore(
  profile: PlayerProfile,
  _coreId: CoreId | null,
  _nowMs: number,
): MetaActionOutcome {
  return { ok: false, profile, reason: 'not_implemented' };
}

export function equipSkin(
  profile: PlayerProfile,
  _skinId: GunSkinId,
  _nowMs: number,
): MetaActionOutcome {
  return { ok: false, profile, reason: 'not_implemented' };
}

export function sweepStage(
  profile: PlayerProfile,
  _stageId: number,
  _ctx: MetaReducerContext,
): MetaActionOutcome<SweepOutcomeData> {
  return { ok: false, profile, reason: 'not_implemented' };
}

export function applyBattleResult(
  profile: PlayerProfile,
  _summary: RunSummary,
  _ctx: MetaReducerContext,
): MetaActionOutcome<BattleResultOutcomeData> {
  return { ok: false, profile, reason: 'not_implemented' };
}

export function evaluateAchievements(
  _profile: PlayerProfile,
  _summary?: RunSummary,
): AchievementId[] {
  return [];
}
