import { pathToFileURL } from 'node:url';
import {
  ACTIVE_SKILLS,
  BASE_STATS,
  COMBAT_ZONES,
  EQUIP_SLOTS,
  GEM_AFFIX_MAP,
  SKILL_UPGRADES,
  SKILL_UPGRADE_MAP,
  STAGE_MAP,
  STAGES,
  computeCarTriggerY,
  equipUnlockedSockets,
  type ActiveSkillId,
  type CardId,
  type CoreId,
  type EquipSlot,
  type GemAffixId,
  type GunSkinId,
  type SkillUpgradeId,
} from '../data';
import {
  createBattleEngine,
  type BattleMode,
  type BattleSnapshot,
  type CombatStats,
  type EnemySnapshot,
  type RunSummary,
  type SkillOffer,
} from '../engine';
import {
  createInitialProfile,
  deriveCombatStats,
  type GemInstance,
  type PlayerProfile,
} from '../meta';

export type PowerTier = 'blank' | 'early' | 'mid' | 'endgame';
export type ArchetypeId = 'fire' | 'ice' | 'electric' | 'beam_drone' | 'gun_convoy';

const DT = 1 / 60;

export const ARCHETYPES: readonly ArchetypeId[] = [
  'fire',
  'ice',
  'electric',
  'beam_drone',
  'gun_convoy',
];

const ALL_CORES: readonly CoreId[] = [
  'core_thermo',
  'core_cryo',
  'core_emp',
  'core_bastion',
];

const ARCHETYPE_PREFS: Record<
  ArchetypeId,
  {
    core: CoreId;
    elemGem: GemAffixId;
    priorityCards: readonly CardId[];
  }
> = {
  fire: {
    core: 'core_thermo',
    elemGem: 'fire_dmg',
    priorityCards: [
      'syn_spread_fire',
      'syn_thermo_nova',
      'syn_fire_tornado',
      'syn_melt_focus',
      'syn_napalm_drone',
      'syn_elemental_chaos',
      'thermobaric',
      'thermo_branch_fuel',
      'thermo_branch_cluster',
      'thermo_radius',
      'thermo_burn',
      'thermo_extra',
      'gun_explode',
      'cyclone',
      'beam_ray',
      'drone_strike',
      'gun_dmg',
      'gun_volley',
      'gun_burst',
      'gun_crit',
    ],
  },
  ice: {
    core: 'core_cryo',
    elemGem: 'ice_dmg',
    priorityCards: [
      'syn_frost_rifle',
      'syn_ice_shatter',
      'syn_blizzard_vortex',
      'syn_cryo_drone',
      'syn_prism_beam',
      'syn_elemental_chaos',
      'dry_ice',
      'ice_branch_boomerang',
      'ice_branch_beacon',
      'ice_extra',
      'ice_pierce',
      'ice_freeze_dur',
      'gun_pierce',
      'cyclone',
      'drone_strike',
      'beam_ray',
      'gun_dmg',
      'gun_volley',
      'gun_crit',
    ],
  },
  electric: {
    core: 'core_emp',
    elemGem: 'elec_dmg',
    priorityCards: [
      'syn_volt_rifle',
      'syn_arc_storm',
      'syn_thunder_vortex',
      'syn_emp_swarm',
      'syn_overcharge_beam',
      'syn_elemental_chaos',
      'emp_strike',
      'emp_branch_orb',
      'emp_branch_matrix',
      'emp_chain',
      'emp_cd',
      'emp_shock',
      'gun_ricochet',
      'drone_strike',
      'cyclone',
      'beam_ray',
      'gun_dmg',
      'gun_crit',
    ],
  },
  beam_drone: {
    core: 'core_emp',
    elemGem: 'energy_dmg',
    priorityCards: [
      'syn_orbital_laser',
      'syn_overcharge_beam',
      'syn_emp_swarm',
      'syn_melt_focus',
      'syn_gatling_overdrive',
      'syn_elemental_chaos',
      'beam_ray',
      'drone_strike',
      'beam_branch_focus',
      'beam_branch_sweep',
      'beam_dur',
      'beam_width',
      'beam_extra',
      'drone_branch_hunter',
      'drone_branch_bomber',
      'drone_salvo',
      'drone_cd',
      'drone_count',
      'emp_strike',
      'gun_dmg',
      'gun_volley',
      'gun_burst',
      'gun_crit',
    ],
  },
  gun_convoy: {
    core: 'core_bastion',
    elemGem: 'ordnance_dmg',
    priorityCards: [
      'syn_gatling_overdrive',
      'syn_shrapnel_storm',
      'syn_wind_blade',
      'syn_doomsday_convoy',
      'syn_tesla_ram',
      'syn_scorched_convoy',
      'gun_volley',
      'gun_burst',
      'gun_dmg',
      'gun_pierce',
      'gun_split',
      'gun_explode',
      'gun_crit',
      'armored_car',
      'car_branch_dozer',
      'car_branch_gunner',
      'car_fleet',
      'car_patrol',
      'car_stun',
      'cyclone',
      'cyclone_branch_vortex',
      'cyclone_size',
      'cyclone_dur',
    ],
  },
};

export interface SkillBranchPair {
  skillId: ActiveSkillId;
  branchA: SkillUpgradeId;
  prereqA: SkillUpgradeId;
  branchB: SkillUpgradeId;
  prereqB: SkillUpgradeId;
  otherT2: SkillUpgradeId;
}

export const SKILL_BRANCH_PAIRS: readonly SkillBranchPair[] = ACTIVE_SKILLS.map((skill) => {
  const ups = SKILL_UPGRADES.filter((u) => u.skillId === skill.id);
  const t3s = ups.filter((u) => u.tier === 3);
  const t2s = ups.filter((u) => u.tier === 2);
  const branchA = t3s[0];
  const branchB = t3s[1];
  const prereqA = branchA.prereqUpgradeId!;
  const prereqB = branchB.prereqUpgradeId!;
  const otherT2 = t2s.find((u) => u.id !== prereqA && u.id !== prereqB)!.id;
  return {
    skillId: skill.id,
    branchA: branchA.id,
    prereqA,
    branchB: branchB.id,
    prereqB,
    otherT2,
  };
});

export function buildTierStats(
  tier: PowerTier,
  archetype: ArchetypeId,
  opts?: {
    neutralElement?: boolean;
    coreOverride?: CoreId | null;
    startingSkillOverride?: ActiveSkillId | null;
  },
): CombatStats {
  const profile: PlayerProfile = createInitialProfile(1700000000000, '2026-12-24');

  if (tier === 'blank') {
    const base = deriveCombatStats(profile);
    if (opts?.startingSkillOverride !== undefined) {
      return { ...base, startingSkillId: opts.startingSkillOverride };
    }
    return base;
  }

  let atkLv = 1;
  let defLv = 1;
  let wallLv = 1;
  let skin: GunSkinId = 'standard_rifle';
  let core: CoreId | null = null;
  const gems: GemInstance[] = [];

  const addGem = (
    slot: EquipSlot,
    rarity: GemInstance['rarity'],
    affixId: GemAffixId,
    value: number,
  ) => {
    const def = GEM_AFFIX_MAP[affixId];
    if (!def) {
      throw new Error(`Unknown gem affixId: ${String(affixId)}`);
    }
    if (!def.slots.includes(slot)) {
      throw new Error(
        `Illegal gem slot '${slot}' for affix '${affixId}' (allowed: ${def.slots.join(', ')})`,
      );
    }
    if (def.values[rarity] === undefined) {
      throw new Error(`Illegal gem rarity '${rarity}' for affix '${affixId}'`);
    }
    const uid = `sim_g_${gems.length}`;
    gems.push({ uid, slot, rarity, affixId, value, locked: true });
    const sockets = profile.equipment[slot].sockets;
    const emptyIdx = sockets.findIndex((s) => s === null);
    if (emptyIdx < 0) {
      throw new Error(`No open socket remaining in slot '${slot}' for affix '${affixId}'`);
    }
    sockets[emptyIdx] = uid;
  };

  const addElemGem = (rarity: GemInstance['rarity'], affixId: GemAffixId, value: number) => {
    const def = GEM_AFFIX_MAP[affixId];
    if (!def) {
      throw new Error(`Unknown elemental gem affixId: ${String(affixId)}`);
    }
    const legalSlot = def.slots.find((slot) =>
      profile.equipment[slot].sockets.some((s) => s === null),
    );
    if (!legalSlot) {
      throw new Error(`No legal slot with open socket for elemental affix '${affixId}'`);
    }
    addGem(legalSlot, rarity, affixId, value);
  };

  if (tier === 'early') {
    // Chapter 2 progression (~125 blueprints from Ch1 S1-5, ~113 ATK entering S6-10)
    atkLv = 3;
    defLv = 2;
    wallLv = 3;
    skin = 'standard_rifle';
    core = opts?.coreOverride !== undefined ? opts.coreOverride : 'core_thermo';
    addGem('weapon', 'common', 'atk_flat', 12);
    addGem('helmet', 'common', 'crit_rate', 2);
    addGem('armor', 'rare', 'wall_hp_flat', 320);
    addGem('bracer', 'common', 'atk_pct', 4);
    addGem('boots', 'common', 'cd_reduce', 2);
    addGem('greaves', 'common', 'boss_dmg', 8);
  } else if (tier === 'mid') {
    // Chapter 3-4 progression (~680 blueprints from S1-15, ~521 ATK matching S15 recommendedAtk=530)
    atkLv = 14;
    defLv = 12;
    wallLv = 14;
    skin = 'pulse_carbine';
    core = opts?.coreOverride !== undefined ? opts.coreOverride : ARCHETYPE_PREFS[archetype].core;
    addGem('weapon', 'rare', 'atk_flat', 24);
    addGem('weapon', 'rare', 'atk_pct', 7);
    addGem('helmet', 'rare', 'crit_rate', 4);
    addGem('helmet', 'rare', 'cd_reduce', 4);
    addGem('armor', 'epic', 'wall_hp_flat', 600);
    addGem('armor', 'rare', 'kill_heal_wall', 4);
    addGem('armor', 'rare', 'wave_heal_pct', 2);
    addGem('bracer', 'rare', 'atk_pct', 7);
    addGem('bracer', 'common', 'debuff_dmg', 6);
    addGem('boots', 'rare', 'cd_reduce', 4);
    addGem('boots', 'common', 'status_dur', 10);
    addGem('greaves', 'rare', 'boss_dmg', 14);
    addGem('greaves', 'common', 'close_range_dmg', 6);
    if (!opts?.neutralElement) {
      addElemGem('rare', ARCHETYPE_PREFS[archetype].elemGem, 11);
    }
  } else if (tier === 'endgame') {
    atkLv = 34;
    defLv = 26;
    wallLv = 26;
    skin = 'frostfire_twin';
    core = opts?.coreOverride !== undefined ? opts.coreOverride : ARCHETYPE_PREFS[archetype].core;
    addGem('weapon', 'mythic', 'gun_volley_plus', 1);
    addGem('weapon', 'mythic', 'atk_pct', 28);
    addGem('weapon', 'mythic', 'boss_dmg', 55);
    addGem('weapon', 'mythic', 'crit_dmg', 75);
    addGem('helmet', 'mythic', 'crit_rate', 14);
    addGem('helmet', 'mythic', 'cd_reduce', 13);
    addGem('helmet', 'mythic', 'crit_dmg', 75);
    addGem('helmet', 'mythic', 'atk_flat', 160);
    addGem('armor', 'mythic', 'wall_hp_flat', 2000);
    addGem('armor', 'mythic', 'wall_immune_hits', 6);
    addGem('armor', 'mythic', 'kill_heal_wall', 24);
    addGem('armor', 'mythic', 'wave_heal_pct', 8);
    addGem('bracer', 'mythic', 'atk_pct', 28);
    addGem('bracer', 'mythic', 'gun_pierce_plus', 2);
    addGem('bracer', 'mythic', 'crit_rate', 14);
    addGem('bracer', 'mythic', 'debuff_dmg', 42);
    addGem('boots', 'mythic', 'cd_reduce', 13);
    addGem('boots', 'mythic', 'status_dur', 65);
    addGem('boots', 'mythic', 'full_hp_dmg', 38);
    addGem('boots', 'mythic', 'teleport_chance', 5.0);
    addGem('greaves', 'mythic', 'boss_dmg', 55);
    addGem('greaves', 'mythic', 'close_range_dmg', 48);
    addGem('greaves', 'mythic', 'execute_chance', 3.5);
    if (!opts?.neutralElement) {
      addElemGem('mythic', ARCHETYPE_PREFS[archetype].elemGem, 42);
    }
  }

  for (const slot of EQUIP_SLOTS) {
    const isAtkSlot = slot === 'weapon' || slot === 'bracer' || slot === 'helmet';
    const lv = isAtkSlot ? atkLv : defLv;
    profile.equipment[slot].level = lv;
    const unlocked = equipUnlockedSockets(lv);
    const used = profile.equipment[slot].sockets.filter((s) => s !== null).length;
    if (used > unlocked) {
      throw new Error(
        `Tier '${tier}' socketed ${used} gems into '${slot}' (level ${lv} only unlocks ${unlocked})`,
      );
    }
  }
  profile.wallLevel = wallLv;
  profile.gems = gems;
  profile.equippedSkinId = skin;
  profile.unlockedSkins = ['standard_rifle', skin];
  if (core) {
    profile.equippedCoreId = core;
    profile.unlockedCores = [core];
  }

  const derived = deriveCombatStats(profile);
  if (opts?.startingSkillOverride !== undefined) {
    return { ...derived, startingSkillId: opts.startingSkillOverride };
  }
  return derived;
}

type OfferPicker = (
  offers: readonly SkillOffer[],
  snap: BattleSnapshot,
) => { offer: SkillOffer; wantsReroll: boolean };

function getStageImmuneElements(mode: BattleMode, stageId: number): ReadonlySet<string> {
  if (mode === 'endless') {
    return new Set(['fire', 'ice', 'electric']);
  }
  const st = STAGE_MAP[stageId];
  const immune = new Set<string>();
  if (!st) return immune;
  for (const m of st.monsterPool) {
    if (m.id === 'frost_brute') immune.add('ice');
    if (m.id === 'pyro_hulk') immune.add('fire');
    if (m.id === 'volt_stalker') immune.add('electric');
  }
  return immune;
}

function createArchetypePicker(
  archetype: ArchetypeId,
  mode: BattleMode = 'campaign',
  stageId = 1,
): OfferPicker {
  const prefs = ARCHETYPE_PREFS[archetype].priorityCards;
  const immuneElems = getStageImmuneElements(mode, stageId);
  const gunSynElem: Partial<Record<CardId, string>> = {
    syn_spread_fire: 'fire',
    syn_frost_rifle: 'ice',
    syn_volt_rifle: 'electric',
  };

  return (offers, snap) => {
    let bestOffer = offers[0];
    let bestScore = -1e9;
    for (let i = 0; i < offers.length; i++) {
      const o = offers[i];
      let score = 10;

      // Avoid converting main gun or drone to an element that a monster on this stage is 100% immune to
      // unless we already have a ranged off-element active skill to kill immune elites.
      const convElem =
        gunSynElem[o.cardId] ??
        (o.cardId === 'syn_cryo_drone'
          ? 'ice'
          : o.cardId === 'syn_napalm_drone'
            ? 'fire'
            : undefined);
      if (convElem && immuneElems.has(convElem)) {
        const hasRangedOffElementSkill = snap.activeSkills.some((s) => {
          if (s.skillId === 'armored_car') return false;
          if (convElem === 'ice')
            return s.skillId !== 'dry_ice' && s.skillId !== 'cyclone' && s.skillId !== 'drone_strike';
          if (convElem === 'fire')
            return s.skillId !== 'thermobaric' && s.skillId !== 'cyclone' && s.skillId !== 'drone_strike';
          if (convElem === 'electric') return s.skillId !== 'emp_strike';
          return true;
        });
        if (!hasRangedOffElementSkill) {
          score -= 10000;
        }
      }

      if (o.kind === 'synergy') score += 500;
      if (o.tier === 3) score += 260;
      const idx = prefs.indexOf(o.cardId);
      if (idx >= 0) {
        score += 300 - idx * 8;
      } else if (o.kind === 'fallback') {
        score += o.cardId === 'fallback_atk' ? 40 : o.cardId === 'fallback_crit' ? 35 : 20;
      }
      if (score > bestScore) {
        bestScore = score;
        bestOffer = o;
      }
    }
    return { offer: bestOffer, wantsReroll: bestScore < 100 };
  };
}

function createCasualCorePicker(): OfferPicker {
  // Mirrors 03 §4.2 casual player: always takes T3 or synergy when offered, otherwise first non-fallback
  return (offers, snap) => {
    for (const o of offers) {
      if (o.kind === 'synergy' || o.tier === 3) {
        return { offer: o, wantsReroll: false };
      }
    }
    // Deterministic pick by tick to simulate casual random selection
    const pick = offers[snap.tick % offers.length];
    return { offer: pick, wantsReroll: true };
  };
}

function createBranchLockedPicker(
  pair: SkillBranchPair,
  branch: 'A' | 'B',
  stageId: number,
): OfferPicker {
  const targetT3 = branch === 'A' ? pair.branchA : pair.branchB;
  const forbiddenT3 = branch === 'A' ? pair.branchB : pair.branchA;
  const targetPrereq = branch === 'A' ? pair.prereqA : pair.prereqB;
  const altPrereq = branch === 'A' ? pair.prereqB : pair.prereqA;
  const immuneElems = getStageImmuneElements('campaign', stageId);
  const gunSynElem: Partial<Record<CardId, string>> = {
    syn_spread_fire: 'fire',
    syn_frost_rifle: 'ice',
    syn_volt_rifle: 'electric',
  };

  const gunPriority: readonly CardId[] = [
    'gun_dmg',
    'gun_volley',
    'gun_burst',
    'gun_crit',
    'gun_pierce',
    'gun_ricochet',
    'gun_split',
    'gun_explode',
    'gun_range',
  ];

  return (offers, snap) => {
    const prereqReady = (snap.pickedCards[targetPrereq] ?? 0) > 0;
    const t3Owned = (snap.pickedCards[targetT3] ?? 0) > 0;
    let bestOffer = offers[0];
    let bestScore = -1e9;

    for (let i = 0; i < offers.length; i++) {
      const o = offers[i];
      let score = 0;
      const convElem = gunSynElem[o.cardId];
      if (o.cardId === forbiddenT3) {
        score = -10000;
      } else if (convElem && immuneElems.has(convElem)) {
        // Avoid converting the main gun to an element that an elite on this stage is 100% immune to
        const hasOffElementSkill = snap.activeSkills.some((s) => {
          if (s.skillId === 'armored_car') return false;
          if (convElem === 'ice') return s.skillId !== 'dry_ice' && s.skillId !== 'cyclone';
          if (convElem === 'fire') return s.skillId !== 'thermobaric' && s.skillId !== 'cyclone';
          if (convElem === 'electric') return s.skillId !== 'emp_strike';
          return true;
        });
        score = hasOffElementSkill ? 900 : -9000;
      } else if (o.cardId === targetT3) {
        score = 5000;
      } else if (o.cardId === targetPrereq) {
        score = o.currentStacks === 0 ? 4000 : 1800;
      } else if (o.cardId === pair.otherT2) {
        score = 1600;
      } else if (o.cardId === altPrereq) {
        // Keep altPrereq below gun upgrades & fallbacks until targetT3 is secured so forbiddenT3 never steals the Lv8 milestone slot
        score = t3Owned ? 1200 : 50;
      } else if (o.kind === 'active_skill') {
        // Avoid diluting the single-skill comparison with other active skills unless forced
        score = -200;
      } else if (o.kind === 'synergy') {
        score = 900;
      } else if (o.kind === 'gun_upgrade') {
        const gIdx = gunPriority.indexOf(o.cardId);
        score = 600 - (gIdx >= 0 ? gIdx * 20 : 200);
      } else if (o.kind === 'fallback') {
        score = o.cardId === 'fallback_atk' ? 300 : o.cardId === 'fallback_crit' ? 250 : 100;
      } else {
        score = 50;
      }
      if (score > bestScore) {
        bestScore = score;
        bestOffer = o;
      }
    }

    const prereqOffered = offers.some((o) => o.cardId === targetPrereq);
    const t3Offered = offers.some((o) => o.cardId === targetT3);
    // Reserve at least 1 of the 2 free rerolls strictly for rolling targetT3 once prereqReady is true
    const wantsReroll =
      (!prereqReady && !prereqOffered && snap.level >= 4 && snap.rerollsLeft >= 2) ||
      (prereqReady &&
        !t3Owned &&
        !t3Offered &&
        (snap.level >= 7 || (snap.level >= 5 && snap.rerollsLeft >= 2)));

    return { offer: bestOffer, wantsReroll };
  };
}

function createWhiteboardGunOnlyPicker(): OfferPicker {
  // Strictly avoid gun_range (-10000) even below active_skill (-5000) so effectiveGunTriggerY stays 260
  return (offers) => {
    let bestOffer = offers[0];
    let bestScore = -1e9;
    for (const o of offers) {
      let score = 0;
      if (o.cardId === 'gun_range') {
        score = -10000;
      } else if (o.kind === 'active_skill') {
        score = -5000;
      } else if (o.kind === 'gun_upgrade') {
        score = o.cardId === 'gun_dmg' ? 500 : o.cardId === 'gun_crit' ? 400 : 300;
      } else if (o.kind === 'fallback') {
        score = o.cardId === 'fallback_atk' ? 450 : 200;
      }
      if (score > bestScore) {
        bestScore = score;
        bestOffer = o;
      }
    }
    return { offer: bestOffer, wantsReroll: bestScore < 0 };
  };
}

export interface RunTelemetry {
  nonSummonedKillYSum: number;
  nonSummonedKillCount: number;
  totalKills: number;
  killsLt100: number;
  killsLt115: number;
  triggerChecks: number;
  triggerDisciplined: number;
  triggerViolations: string[];
  totalEffectiveDmg: number;
  midfieldEffectiveDmg: number;
  completedPlowSecs: number[];
  activePlowSecs: number[];
  carOwnedTicks: number;
  carStandbyTicks: number;
  firstGunShotSec: number | null;
  reachedLv10: boolean;
  formedBranchOrSynergyByLv10: boolean;
  formedT3ByLv10: boolean;
  formedSynergyByLv10: boolean;
  pickedT3Ids: SkillUpgradeId[];
  spittersEligible: number;
  spittersHit: number;
  lavaOrbsEligible: number;
  lavaOrbsHit: number;
}

export interface SimRunResult {
  summary: RunSummary;
  telemetry: RunTelemetry;
  ticks: number;
  timedOut: boolean;
}

function hasPickedAnyT3(pickedCards: Readonly<Record<string, number>>): boolean {
  for (const id of Object.keys(pickedCards)) {
    if ((pickedCards[id] ?? 0) > 0 && id in SKILL_UPGRADE_MAP) {
      if (SKILL_UPGRADE_MAP[id as SkillUpgradeId].tier === 3) {
        return true;
      }
    }
  }
  return false;
}

export function simulateRun(opts: {
  mode: BattleMode;
  stageId: number;
  seed: number;
  stats: CombatStats;
  picker: OfferPicker;
  maxTicks: number;
  stopAtEndlessWave?: number;
  stopAtFirstGunShot?: boolean;
  stopAtLevel?: number;
  assertGunTriggerY?: number;
}): SimRunResult {
  const engine = createBattleEngine({
    mode: opts.mode,
    stageId: opts.stageId,
    seed: opts.seed,
    stats: opts.stats,
  });

  const telemetry: RunTelemetry = {
    nonSummonedKillYSum: 0,
    nonSummonedKillCount: 0,
    totalKills: 0,
    killsLt100: 0,
    killsLt115: 0,
    triggerChecks: 0,
    triggerDisciplined: 0,
    triggerViolations: [],
    totalEffectiveDmg: 0,
    midfieldEffectiveDmg: 0,
    completedPlowSecs: [],
    activePlowSecs: [],
    carOwnedTicks: 0,
    carStandbyTicks: 0,
    firstGunShotSec: null,
    reachedLv10: false,
    formedBranchOrSynergyByLv10: false,
    formedT3ByLv10: false,
    formedSynergyByLv10: false,
    pickedT3Ids: [],
    spittersEligible: 0,
    spittersHit: 0,
    lavaOrbsEligible: 0,
    lavaOrbsHit: 0,
  };

  const summonedIds = new Set<number>();
  const carPlowMap = new Map<number, { plowTicks: number; completed: boolean }>();
  const spitterEligibleIds = new Set<number>();
  const spitterHitIds = new Set<number>();
  const lavaOrbEligibleIds = new Set<number>();
  const lavaOrbHitIds = new Set<number>();
  const enemyKindById = new Map<number, EnemySnapshot['kind']>();

  let prevSnap = engine.getSnapshot();
  let ticks = 0;
  let timedOut = false;

  const checkLv10Snapshot = (snap: BattleSnapshot) => {
    if (!telemetry.reachedLv10 && snap.level >= 10 && snap.pendingLevelUps === 0) {
      telemetry.reachedLv10 = true;
      telemetry.formedT3ByLv10 = hasPickedAnyT3(snap.pickedCards);
      telemetry.formedSynergyByLv10 = snap.synergiesTriggered.length >= 1;
      telemetry.formedBranchOrSynergyByLv10 =
        telemetry.formedT3ByLv10 || telemetry.formedSynergyByLv10;
    }
  };

  while (ticks < opts.maxTicks) {
    // Capture enemy HP+shield & pre-step enemy list before stepping
    const hpAvail = new Map<number, number>();
    for (let i = 0; i < prevSnap.enemies.length; i++) {
      const e = prevSnap.enemies[i];
      hpAvail.set(e.id, e.hp + e.shieldHp);
      enemyKindById.set(e.id, e.kind);
      if (e.isSummoned) summonedIds.add(e.id);
    }

    const events = engine.step();
    ticks += 1;
    const snap = engine.getSnapshot();

    if (
      opts.assertGunTriggerY !== undefined &&
      snap.effectiveGunTriggerY !== opts.assertGunTriggerY
    ) {
      throw new Error(
        `effectiveGunTriggerY drifted to ${snap.effectiveGunTriggerY} (expected ${opts.assertGunTriggerY}, stage=${opts.stageId}, seed=${opts.seed}, tick=${ticks})`,
      );
    }

    if (
      Number.isNaN(snap.wallHp) ||
      Number.isNaN(snap.peakDps) ||
      Number.isNaN(snap.elapsedSec)
    ) {
      throw new Error(
        `NaN detected in simulation (mode=${opts.mode}, stage=${opts.stageId}, seed=${opts.seed}, tick=${ticks})`,
      );
    }

    // Track enemy kinds, summoned IDs, and eligible ranged targets
    for (let i = 0; i < snap.enemies.length; i++) {
      const e = snap.enemies[i];
      enemyKindById.set(e.id, e.kind);
      if (e.isSummoned) summonedIds.add(e.id);
      if (e.kind === 'spitter' && e.y >= snap.effectiveGunTriggerY) {
        spitterEligibleIds.add(e.id);
      }
      if (e.kind === 'lava_orb' && e.y >= snap.effectiveGunTriggerY) {
        lavaOrbEligibleIds.add(e.id);
      }
    }

    // Build pre-step candidate list (on tick 1 vanguard spawns during step 1 before weapons fire)
    const preStepEnemies: readonly EnemySnapshot[] =
      ticks === 1
        ? [
            ...prevSnap.enemies,
            ...snap.enemies.map((e) => ({
              ...e,
              y: e.y - e.vy * DT,
            })),
          ]
        : prevSnap.enemies;

    // Process step events for telemetry
    for (let i = 0; i < events.length; i++) {
      const ev = events[i];

      if (ev.type === 'gun_fire') {
        const isMainTurret =
          ev.x === BASE_STATS.TURRET_X && ev.y === BASE_STATS.TURRET_Y;
        if (isMainTurret) {
          if (telemetry.firstGunShotSec === null) {
            telemetry.firstGunShotSec = ticks * DT;
          }
          telemetry.triggerChecks += 1;
          const gunMinY = prevSnap.effectiveGunTriggerY;
          const hasEligible = preStepEnemies.some((e) => e.y >= gunMinY);
          if (hasEligible) {
            telemetry.triggerDisciplined += 1;
          } else if (telemetry.triggerViolations.length < 5) {
            const maxY = preStepEnemies.reduce((m, e) => Math.max(m, e.y), -999);
            telemetry.triggerViolations.push(
              `gun_fire@t=${ticks}: maxEnemyY=${maxY.toFixed(1)} < effY=${gunMinY}`,
            );
          }
        }
      } else if (ev.type === 'skill_cast') {
        telemetry.triggerChecks += 1;
        const sk =
          prevSnap.activeSkills.find((s) => s.skillId === ev.skillId) ??
          snap.activeSkills.find((s) => s.skillId === ev.skillId);
        const effY = sk ? sk.effectiveTriggerY : COMBAT_ZONES.GLOBAL_MIN_TRIGGER_Y;
        const ty = ev.targetY ?? -999;

        let ok = false;
        if (ev.skillId === 'armored_car') {
          const bossEffY = computeCarTriggerY({
            isBoss: true,
            patrolStacks: prevSnap.pickedCards.car_patrol ?? 0,
            hasCoreBastion: prevSnap.equippedCoreId === 'core_bastion',
            skillTriggerExpandPx: opts.stats.skillTriggerExpandPx,
          });
          ok =
            ty >= effY ||
            (ty >= bossEffY && preStepEnemies.some((e) => e.isBoss && e.y >= bossEffY));
        } else if (
          ev.skillId === 'thermobaric' ||
          (ev.skillId === 'drone_strike' &&
            (prevSnap.pickedCards.drone_branch_bomber ?? 0) > 0)
        ) {
          // densest_cluster centroid around an eligible anchor enemy with y >= effY
          ok =
            ty >= COMBAT_ZONES.PROJECTILE_HIT_MIN_Y &&
            preStepEnemies.some((e) => e.y >= effY);
        } else {
          ok = ty >= effY;
        }

        if (ok) {
          telemetry.triggerDisciplined += 1;
        } else if (telemetry.triggerViolations.length < 5) {
          telemetry.triggerViolations.push(
            `skill_cast(${ev.skillId})@t=${ticks}: targetY=${ty.toFixed(1)} < effY=${effY}`,
          );
        }
      } else if (ev.type === 'enemy_hit') {
        if (ev.amount > 0 && !ev.blocked && !ev.immune) {
          const avail = hpAvail.get(ev.enemyId) ?? ev.amount;
          const eff = Math.min(avail, ev.amount);
          hpAvail.set(ev.enemyId, Math.max(0, avail - eff));
          telemetry.totalEffectiveDmg += eff;
          if (
            ev.y >= COMBAT_ZONES.SNIPER_ZONE_TOP_Y &&
            ev.y <= COMBAT_ZONES.DANGER_ZONE_TOP_Y
          ) {
            telemetry.midfieldEffectiveDmg += eff;
          }
          if (ev.source === 'gun') {
            const k = enemyKindById.get(ev.enemyId);
            if (k === 'spitter') spitterHitIds.add(ev.enemyId);
            if (k === 'lava_orb') lavaOrbHitIds.add(ev.enemyId);
          }
        }
      } else if (ev.type === 'enemy_killed') {
        telemetry.totalKills += 1;
        if (ev.y < COMBAT_ZONES.PROJECTILE_HIT_MIN_Y) telemetry.killsLt100 += 1;
        if (ev.y < 115) telemetry.killsLt115 += 1;
        if (!summonedIds.has(ev.enemyId) && ev.kind !== 'lava_orb') {
          telemetry.nonSummonedKillYSum += ev.y;
          telemetry.nonSummonedKillCount += 1;
        }
      }
    }

    // Track armored car plowing duration & standby idle ratio
    const carSkill = snap.activeSkills.find((s) => s.skillId === 'armored_car');
    if (carSkill && snap.phase === 'running') {
      telemetry.carOwnedTicks += 1;
      if (carSkill.standby) {
        telemetry.carStandbyTicks += 1;
      }
    }

    const activeCarIds = new Set<number>();
    for (let i = 0; i < snap.hazards.length; i++) {
      const h = snap.hazards[i];
      if (h.kind !== 'armored_car' && h.kind !== 'doomsday_tank') continue;
      activeCarIds.add(h.id);
      let entry = carPlowMap.get(h.id);
      if (!entry) {
        entry = { plowTicks: 0, completed: false };
        carPlowMap.set(h.id, entry);
      }
      if (h.vehiclePhase === 'plowing') {
        entry.plowTicks += 1;
      } else if (
        (h.vehiclePhase === 'brake_slam' || h.vehiclePhase === 'retreat') &&
        !entry.completed &&
        entry.plowTicks > 0
      ) {
        entry.completed = true;
        telemetry.completedPlowSecs.push(entry.plowTicks * DT);
      }
    }
    for (const [carId, entry] of carPlowMap.entries()) {
      if (!activeCarIds.has(carId)) {
        if (!entry.completed && entry.plowTicks > 0) {
          entry.completed = true;
          telemetry.completedPlowSecs.push(entry.plowTicks * DT);
        }
        carPlowMap.delete(carId);
      }
    }

    checkLv10Snapshot(snap);

    if (opts.stopAtFirstGunShot && telemetry.firstGunShotSec !== null) {
      prevSnap = snap;
      break;
    }

    if (snap.phase === 'victory' || snap.phase === 'defeat') {
      prevSnap = snap;
      break;
    }

    if (
      opts.mode === 'endless' &&
      opts.stopAtEndlessWave !== undefined &&
      snap.wavesCleared >= opts.stopAtEndlessWave
    ) {
      prevSnap = snap;
      break;
    }

    if (snap.phase === 'picking_skill') {
      if (snap.offers.length !== 3) {
        throw new Error(
          `Expected 3 skill offers, got ${snap.offers.length} (seed=${opts.seed}, tick=${ticks})`,
        );
      }
      let choice = opts.picker(snap.offers, snap);
      if (choice.wantsReroll && snap.rerollsLeft > 0) {
        engine.dispatch({ type: 'reroll_offers' });
        const afterReroll = engine.getSnapshot();
        choice = opts.picker(afterReroll.offers, afterReroll);
      }
      engine.dispatch({ type: 'pick_card', cardId: choice.offer.cardId });
      const afterPick = engine.getSnapshot();
      if (
        opts.assertGunTriggerY !== undefined &&
        afterPick.effectiveGunTriggerY !== opts.assertGunTriggerY
      ) {
        throw new Error(
          `effectiveGunTriggerY drifted to ${afterPick.effectiveGunTriggerY} after pick ${choice.offer.cardId} (expected ${opts.assertGunTriggerY})`,
        );
      }
      checkLv10Snapshot(afterPick);
      prevSnap = afterPick;
      if (
        opts.stopAtLevel !== undefined &&
        afterPick.level >= opts.stopAtLevel &&
        afterPick.pendingLevelUps === 0
      ) {
        break;
      }
    } else {
      prevSnap = snap;
    }
  }

  if (ticks >= opts.maxTicks) {
    timedOut = true;
  }

  for (const entry of carPlowMap.values()) {
    if (!entry.completed && entry.plowTicks > 0) {
      telemetry.activePlowSecs.push(entry.plowTicks * DT);
    }
  }

  const finalSnap = engine.getSnapshot();
  checkLv10Snapshot(finalSnap);
  for (const id of Object.keys(finalSnap.pickedCards)) {
    if ((finalSnap.pickedCards[id] ?? 0) > 0 && id in SKILL_UPGRADE_MAP) {
      if (SKILL_UPGRADE_MAP[id as SkillUpgradeId].tier === 3) {
        telemetry.pickedT3Ids.push(id as SkillUpgradeId);
      }
    }
  }
  telemetry.spittersEligible = spitterEligibleIds.size;
  telemetry.spittersHit = [...spitterEligibleIds].filter((id) => spitterHitIds.has(id)).length;
  telemetry.lavaOrbsEligible = lavaOrbEligibleIds.size;
  telemetry.lavaOrbsHit = [...lavaOrbEligibleIds].filter((id) => lavaOrbHitIds.has(id)).length;

  const summary = engine.getSummary();
  if (
    Number.isNaN(summary.peakDps) ||
    Number.isNaN(summary.wallHpRatio) ||
    Number.isNaN(summary.durationSec)
  ) {
    throw new Error(`NaN in RunSummary (mode=${opts.mode}, stage=${opts.stageId})`);
  }

  return { summary, telemetry, ticks, timedOut };
}

interface TelemetryAccumulator {
  nonSummonedKillYSum: number;
  nonSummonedKillCount: number;
  totalKills: number;
  killsLt100: number;
  killsLt115: number;
  triggerChecks: number;
  triggerDisciplined: number;
  triggerViolations: string[];
  totalEffectiveDmg: number;
  midfieldEffectiveDmg: number;
  completedPlowSecs: number[];
  activePlowSecs: number[];
  carOwnedTicks: number;
  carStandbyTicks: number;
}

function createAccumulator(): TelemetryAccumulator {
  return {
    nonSummonedKillYSum: 0,
    nonSummonedKillCount: 0,
    totalKills: 0,
    killsLt100: 0,
    killsLt115: 0,
    triggerChecks: 0,
    triggerDisciplined: 0,
    triggerViolations: [],
    totalEffectiveDmg: 0,
    midfieldEffectiveDmg: 0,
    completedPlowSecs: [],
    activePlowSecs: [],
    carOwnedTicks: 0,
    carStandbyTicks: 0,
  };
}

function mergeTelemetry(
  acc: TelemetryAccumulator,
  t: TelemetryAccumulator | RunTelemetry,
): void {
  acc.nonSummonedKillYSum += t.nonSummonedKillYSum;
  acc.nonSummonedKillCount += t.nonSummonedKillCount;
  acc.totalKills += t.totalKills;
  acc.killsLt100 += t.killsLt100;
  acc.killsLt115 += t.killsLt115;
  acc.triggerChecks += t.triggerChecks;
  acc.triggerDisciplined += t.triggerDisciplined;
  for (const v of t.triggerViolations) {
    if (acc.triggerViolations.length < 10) acc.triggerViolations.push(v);
  }
  acc.totalEffectiveDmg += t.totalEffectiveDmg;
  acc.midfieldEffectiveDmg += t.midfieldEffectiveDmg;
  acc.completedPlowSecs.push(...t.completedPlowSecs);
  acc.activePlowSecs.push(...t.activePlowSecs);
  acc.carOwnedTicks += t.carOwnedTicks;
  acc.carStandbyTicks += t.carStandbyTicks;
}

export interface GateCheckResult {
  id: number;
  name: string;
  valueStr: string;
  targetStr: string;
  passed: boolean;
  details?: string;
}

export interface ArchetypeBenchRow {
  archetype: ArchetypeId;
  avgClearDps: number;
  stage14Dps: number;
  stage19Dps: number;
  endless20Dps: number;
}

export interface T3PairBenchRow {
  skillId: ActiveSkillId;
  branchA: SkillUpgradeId;
  branchB: SkillUpgradeId;
  dpsA: number;
  dpsB: number;
  skillDpsA: number;
  skillDpsB: number;
  gapPct: number;
  t3PickRateA: number;
  t3PickRateB: number;
  passed: boolean;
}

export interface NineGateReport {
  gates: GateCheckResult[];
  allPassed: boolean;
  avgKillYMatched: number;
  avgKillYBlank: number;
  avgKillYEarly: number;
  avgKillYMidMatched: number;
  avgKillYEndgame: number | null;
  spawnKillLt100Pct: number;
  spawnKillLt115Pct: number;
  triggerDisciplinePct: number;
  midfieldDamageSharePct: number;
  armoredCarAvgPlowSec: number;
  armoredCarPlowSamples: number;
  armoredCarIdleRatioPct: number;
  stage1FirstShotAvgSec: number;
  stage1FirstShotMaxSec: number;
  branchBuildRatePct: number;
  branchBuildSamples: number;
  archetypeDpsCvPct: number;
  archetypeBench: ArchetypeBenchRow[];
  t3Pairs: T3PairBenchRow[];
  t3MaxGapPct: number;
  spitterCoveragePct: number;
  spitterEligibleCount: number;
  lavaOrbCoveragePct: number;
  lavaOrbEligibleCount: number;
}

function runStage1FirstShotBench(seedCount: number): { avgSec: number; maxSec: number } {
  const stats = buildTierStats('blank', 'fire');
  const picker = createArchetypePicker('fire');
  let sum = 0;
  let max = 0;
  for (let i = 0; i < seedCount; i++) {
    const res = simulateRun({
      mode: 'campaign',
      stageId: 1,
      seed: 91000 + i * 37,
      stats,
      picker,
      maxTicks: 60 * 15,
      stopAtFirstGunShot: true,
    });
    const sec = res.telemetry.firstGunShotSec ?? 99;
    sum += sec;
    if (sec > max) max = sec;
  }
  return { avgSec: sum / Math.max(1, seedCount), maxSec: max };
}

function runRangedCoverageBench(): {
  spitterCoveragePct: number;
  spitterEligibleCount: number;
  lavaOrbCoveragePct: number;
  lavaOrbEligibleCount: number;
} {
  // 1. Stage 3 pure white-board gun-only coverage of spitter@340
  const blankStats = buildTierStats('blank', 'fire');
  const gunOnlyPicker = createWhiteboardGunOnlyPicker();
  let spitterElig = 0;
  let spitterHit = 0;
  for (let i = 0; i < 3; i++) {
    const res = simulateRun({
      mode: 'campaign',
      stageId: 3,
      seed: 93000 + i * 19,
      stats: blankStats,
      picker: gunOnlyPicker,
      maxTicks: 60 * 300,
      assertGunTriggerY: COMBAT_ZONES.GUN_BASE_TRIGGER_Y,
    });
    spitterElig += res.telemetry.spittersEligible;
    spitterHit += res.telemetry.spittersHit;
  }

  // 2. Stage 20 white-board range (gunRangeBonusPct = 0, effectiveGunTriggerY = 260, no active skills)
  //    at Stage 20 recommendedAtk (1100) so boss_meltdown spawns lava_orbs and gun intercepts 100%
  const baseBlank = buildTierStats('blank', 'fire');
  const stage20WhiteboardRangeStats: CombatStats = {
    ...baseBlank,
    atk: STAGE_MAP[20].recommendedAtk,
    maxWallHp: 60000,
    critRate: 0.25,
    critDmg: 1.9,
    gunFireRateMult: 1.4,
    gunStartVolley: 1,
    gunStartMaxHits: 2,
    gunRangeBonusPct: 0,
    skillTriggerExpandPx: 0,
    startingSkillId: null,
    equippedCoreId: null,
  };
  let orbElig = 0;
  let orbHit = 0;
  for (let i = 0; i < 2; i++) {
    const res = simulateRun({
      mode: 'campaign',
      stageId: 20,
      seed: 94000 + i * 29,
      stats: stage20WhiteboardRangeStats,
      picker: gunOnlyPicker,
      maxTicks: 60 * 480,
      assertGunTriggerY: COMBAT_ZONES.GUN_BASE_TRIGGER_Y,
    });
    orbElig += res.telemetry.lavaOrbsEligible;
    orbHit += res.telemetry.lavaOrbsHit;
  }

  return {
    spitterCoveragePct: spitterElig > 0 ? (spitterHit / spitterElig) * 100 : 0,
    spitterEligibleCount: spitterElig,
    lavaOrbCoveragePct: orbElig > 0 ? (orbHit / orbElig) * 100 : 0,
    lavaOrbEligibleCount: orbElig,
  };
}

function runBranchBuildRateBench(runsPerCore: number): {
  ratePct: number;
  samples: number;
  t3RatePct: number;
  synRatePct: number;
} {
  let samples = 0;
  let formed = 0;
  let formedT3 = 0;
  let formedSyn = 0;
  const casualPicker = createCasualCorePicker();

  for (let ci = 0; ci < ALL_CORES.length; ci++) {
    const core = ALL_CORES[ci];
    const stats = buildTierStats('mid', 'fire', {
      neutralElement: true,
      coreOverride: core,
    });
    for (let r = 0; r < runsPerCore; r++) {
      const res = simulateRun({
        mode: 'endless',
        stageId: 1,
        seed: 71000 + ci * 1000 + r * 41,
        stats,
        picker: casualPicker,
        maxTicks: 60 * 480,
        stopAtLevel: 10,
      });
      if (res.telemetry.reachedLv10) {
        samples += 1;
        if (res.telemetry.formedBranchOrSynergyByLv10) formed += 1;
        if (res.telemetry.formedT3ByLv10) formedT3 += 1;
        if (res.telemetry.formedSynergyByLv10) formedSyn += 1;
      }
    }
  }

  return {
    ratePct: samples > 0 ? (formed / samples) * 100 : 0,
    samples,
    t3RatePct: samples > 0 ? (formedT3 / samples) * 100 : 0,
    synRatePct: samples > 0 ? (formedSyn / samples) * 100 : 0,
  };
}

function effectiveClearDps(res: SimRunResult): number {
  return res.telemetry.totalEffectiveDmg / Math.max(1, res.summary.durationSec);
}

function runArchetypeBenchmark(
  seedsPerScenario: number,
  globalAcc: TelemetryAccumulator,
): { cvPct: number; rows: ArchetypeBenchRow[] } {
  const rows: ArchetypeBenchRow[] = [];

  for (let ai = 0; ai < ARCHETYPES.length; ai++) {
    const arch = ARCHETYPES[ai];
    const stats = buildTierStats('mid', arch, { neutralElement: true });
    const picker14 = createArchetypePicker(arch, 'campaign', 14);
    const picker19 = createArchetypePicker(arch, 'campaign', 19);
    const pickerEnd = createArchetypePicker(arch, 'endless', 1);

    let s14Sum = 0;
    let s19Sum = 0;
    let endSum = 0;

    for (let s = 0; s < seedsPerScenario; s++) {
      const r14 = simulateRun({
        mode: 'campaign',
        stageId: 14,
        seed: 81000 + s * 97 + ai * 3,
        stats,
        picker: picker14,
        maxTicks: 60 * 480,
      });
      mergeTelemetry(globalAcc, r14.telemetry);
      s14Sum += effectiveClearDps(r14);

      const r19 = simulateRun({
        mode: 'campaign',
        stageId: 19,
        seed: 82000 + s * 97 + ai * 3,
        stats,
        picker: picker19,
        maxTicks: 60 * 480,
      });
      mergeTelemetry(globalAcc, r19.telemetry);
      s19Sum += effectiveClearDps(r19);

      const rEnd = simulateRun({
        mode: 'endless',
        stageId: 1,
        seed: 83000 + s * 97 + ai * 3,
        stats,
        picker: pickerEnd,
        maxTicks: 60 * 600,
        stopAtEndlessWave: 20,
      });
      mergeTelemetry(globalAcc, rEnd.telemetry);
      endSum += effectiveClearDps(rEnd);
    }

    const stage14Dps = s14Sum / seedsPerScenario;
    const stage19Dps = s19Sum / seedsPerScenario;
    const endless20Dps = endSum / seedsPerScenario;
    const avgClearDps = (stage14Dps + stage19Dps + endless20Dps) / 3;

    rows.push({
      archetype: arch,
      avgClearDps: Math.round(avgClearDps),
      stage14Dps: Math.round(stage14Dps),
      stage19Dps: Math.round(stage19Dps),
      endless20Dps: Math.round(endless20Dps),
    });
  }

  const means = rows.map((r) => r.avgClearDps);
  const grandMean = means.reduce((a, b) => a + b, 0) / Math.max(1, means.length);
  const variance =
    means.reduce((acc, v) => acc + (v - grandMean) * (v - grandMean), 0) /
    Math.max(1, means.length);
  const cvPct = (Math.sqrt(variance) / Math.max(1, grandMean)) * 100;

  return { cvPct, rows };
}

function runT3PairBenchmark(
  seedsPerPair: number,
  globalAcc: TelemetryAccumulator,
): { rows: T3PairBenchRow[]; maxGapPct: number } {
  const rows: T3PairBenchRow[] = [];

  for (let pi = 0; pi < SKILL_BRANCH_PAIRS.length; pi++) {
    const pair = SKILL_BRANCH_PAIRS[pi];
    // Identical neutral mid stats for A & B, starting directly with this skill unlocked (no core bias)
    const stats = buildTierStats('mid', 'fire', {
      neutralElement: true,
      coreOverride: null,
      startingSkillOverride: pair.skillId,
    });

    let dpsASum = 0;
    let dpsBSum = 0;
    let skillDpsASum = 0;
    let skillDpsBSum = 0;
    let pickedACount = 0;
    let pickedBCount = 0;
    let totalRuns = 0;

    // Evaluate on both Stage 14 (high-speed mixed) & Stage 19 (all-monster full roster)
    const benchStages = [14, 19] as const;
    for (const stageId of benchStages) {
      const pickerA = createBranchLockedPicker(pair, 'A', stageId);
      const pickerB = createBranchLockedPicker(pair, 'B', stageId);
      for (let s = 0; s < seedsPerPair; s++) {
        const seed = 86000 + pi * 500 + stageId * 17 + s * 43;

        const resA = simulateRun({
          mode: 'campaign',
          stageId,
          seed,
          stats,
          picker: pickerA,
          maxTicks: 60 * 480,
        });
        mergeTelemetry(globalAcc, resA.telemetry);
        dpsASum += effectiveClearDps(resA);
        skillDpsASum +=
          (resA.summary.damageBySource[pair.skillId] ?? 0) /
          Math.max(1, resA.summary.durationSec);
        if (resA.telemetry.pickedT3Ids.includes(pair.branchA)) pickedACount += 1;

        const resB = simulateRun({
          mode: 'campaign',
          stageId,
          seed,
          stats,
          picker: pickerB,
          maxTicks: 60 * 480,
        });
        mergeTelemetry(globalAcc, resB.telemetry);
        dpsBSum += effectiveClearDps(resB);
        skillDpsBSum +=
          (resB.summary.damageBySource[pair.skillId] ?? 0) /
          Math.max(1, resB.summary.durationSec);
        if (resB.telemetry.pickedT3Ids.includes(pair.branchB)) pickedBCount += 1;

        totalRuns += 1;
      }
    }

    const dpsA = dpsASum / Math.max(1, totalRuns);
    const dpsB = dpsBSum / Math.max(1, totalRuns);
    const skillDpsA = skillDpsASum / Math.max(1, totalRuns);
    const skillDpsB = skillDpsBSum / Math.max(1, totalRuns);
    const gapPct = (Math.abs(dpsA - dpsB) / Math.max(1, Math.max(dpsA, dpsB))) * 100;

    const t3PickRateA = Number(((pickedACount / Math.max(1, totalRuns)) * 100).toFixed(0));
    const t3PickRateB = Number(((pickedBCount / Math.max(1, totalRuns)) * 100).toFixed(0));

    rows.push({
      skillId: pair.skillId,
      branchA: pair.branchA,
      branchB: pair.branchB,
      dpsA: Math.round(dpsA),
      dpsB: Math.round(dpsB),
      skillDpsA: Math.round(skillDpsA),
      skillDpsB: Math.round(skillDpsB),
      gapPct: Number(gapPct.toFixed(1)),
      t3PickRateA,
      t3PickRateB,
      passed: gapPct <= 20 && t3PickRateA >= 80 && t3PickRateB >= 80,
    });
  }

  const maxGapPct = rows.reduce((m, r) => Math.max(m, r.gapPct), 0);
  return { rows, maxGapPct };
}

function buildNineGateReport(params: {
  blankAcc: TelemetryAccumulator;
  earlyAcc: TelemetryAccumulator;
  midMatchedAcc: TelemetryAccumulator;
  endgameAcc: TelemetryAccumulator | null;
  globalAcc: TelemetryAccumulator;
  allRunsAcc?: TelemetryAccumulator;
  firstShot: { avgSec: number; maxSec: number };
  branchBuild: { ratePct: number; samples: number; t3RatePct: number; synRatePct: number };
  archBench: { cvPct: number; rows: ArchetypeBenchRow[] };
  t3Bench: { rows: T3PairBenchRow[]; maxGapPct: number };
  rangedCov: {
    spitterCoveragePct: number;
    spitterEligibleCount: number;
    lavaOrbCoveragePct: number;
    lavaOrbEligibleCount: number;
  };
}): NineGateReport {
  const {
    blankAcc,
    earlyAcc,
    midMatchedAcc,
    endgameAcc,
    globalAcc,
    firstShot,
    branchBuild,
    archBench,
    t3Bench,
    rangedCov,
  } = params;
  const hardGuardAcc = params.allRunsAcc ?? globalAcc;

  const avgKillYBlank =
    blankAcc.nonSummonedKillCount > 0
      ? blankAcc.nonSummonedKillYSum / blankAcc.nonSummonedKillCount
      : 0;
  const avgKillYEarly =
    earlyAcc.nonSummonedKillCount > 0
      ? earlyAcc.nonSummonedKillYSum / earlyAcc.nonSummonedKillCount
      : 0;
  const avgKillYMidMatched =
    midMatchedAcc.nonSummonedKillCount > 0
      ? midMatchedAcc.nonSummonedKillYSum / midMatchedAcc.nonSummonedKillCount
      : 0;
  const matchedKillYSum =
    blankAcc.nonSummonedKillYSum +
    earlyAcc.nonSummonedKillYSum +
    midMatchedAcc.nonSummonedKillYSum;
  const matchedKillCount =
    blankAcc.nonSummonedKillCount +
    earlyAcc.nonSummonedKillCount +
    midMatchedAcc.nonSummonedKillCount;
  const avgKillYMatched = matchedKillCount > 0 ? matchedKillYSum / matchedKillCount : 0;
  const avgKillYEndgame =
    endgameAcc && endgameAcc.nonSummonedKillCount > 0
      ? endgameAcc.nonSummonedKillYSum / endgameAcc.nonSummonedKillCount
      : null;

  const spawnKillLt100Pct =
    hardGuardAcc.totalKills > 0 ? (hardGuardAcc.killsLt100 / hardGuardAcc.totalKills) * 100 : 0;
  const spawnKillLt115Pct =
    globalAcc.totalKills > 0 ? (globalAcc.killsLt115 / globalAcc.totalKills) * 100 : 0;

  const triggerDisciplinePct =
    hardGuardAcc.triggerChecks > 0
      ? (hardGuardAcc.triggerDisciplined / hardGuardAcc.triggerChecks) * 100
      : 100;

  const midfieldDamageSharePct =
    globalAcc.totalEffectiveDmg > 0
      ? (globalAcc.midfieldEffectiveDmg / globalAcc.totalEffectiveDmg) * 100
      : 0;

  const plowSamples =
    globalAcc.completedPlowSecs.length > 0
      ? globalAcc.completedPlowSecs
      : globalAcc.activePlowSecs;
  const armoredCarAvgPlowSec =
    plowSamples.length > 0
      ? plowSamples.reduce((a, b) => a + b, 0) / plowSamples.length
      : 0;
  const armoredCarIdleRatioPct =
    globalAcc.carOwnedTicks > 0
      ? (globalAcc.carStandbyTicks / globalAcc.carOwnedTicks) * 100
      : 0;

  const allT3Passed = t3Bench.rows.every((r) => r.passed);
  const rangedPassed =
    rangedCov.spitterEligibleCount > 0 &&
    rangedCov.lavaOrbEligibleCount > 0 &&
    rangedCov.spitterCoveragePct === 100 &&
    rangedCov.lavaOrbCoveragePct === 100;

  const cohortBreakdown = [
    `blank(S1-4)=${avgKillYBlank.toFixed(1)}[n=${blankAcc.nonSummonedKillCount}]`,
    `early(S6-10)=${avgKillYEarly.toFixed(1)}[n=${earlyAcc.nonSummonedKillCount}]`,
    `mid(S15-20)=${avgKillYMidMatched.toFixed(1)}[n=${midMatchedAcc.nonSummonedKillCount}]`,
    ...(avgKillYEndgame !== null ? [`endgame=${avgKillYEndgame.toFixed(1)}`] : []),
  ].join(', ');

  const gates: GateCheckResult[] = [
    {
      id: 1,
      name: 'avgKillY',
      valueStr: `${avgKillYMatched.toFixed(1)} px (${cohortBreakdown})`,
      targetStr: '300–520 px (kill-weighted matched)',
      passed:
        matchedKillCount > 0 && avgKillYMatched >= 300 && avgKillYMatched <= 520,
    },
    {
      id: 2,
      name: 'spawnKillRate',
      valueStr: `<100: ${spawnKillLt100Pct.toFixed(2)}% | <115: ${spawnKillLt115Pct.toFixed(2)}%`,
      targetStr: '<100 < 0.5% AND <115 < 5%',
      passed: spawnKillLt100Pct < 0.5 && spawnKillLt115Pct < 5,
    },
    {
      id: 3,
      name: 'triggerDisciplineRate',
      valueStr: `${triggerDisciplinePct.toFixed(2)}% (${hardGuardAcc.triggerDisciplined}/${hardGuardAcc.triggerChecks})`,
      targetStr: '=== 100%',
      passed:
        hardGuardAcc.triggerChecks > 0 &&
        hardGuardAcc.triggerDisciplined === hardGuardAcc.triggerChecks,
      details:
        hardGuardAcc.triggerViolations.length > 0
          ? hardGuardAcc.triggerViolations.join('; ')
          : undefined,
    },
    {
      id: 4,
      name: 'midfieldDamageShare',
      valueStr: `${midfieldDamageSharePct.toFixed(1)}%`,
      targetStr: '>= 65% (Z2–Z4 y∈[155,620])',
      passed: midfieldDamageSharePct >= 65,
    },
    {
      id: 5,
      name: 'armoredCarAvgPlowSec',
      valueStr: `${armoredCarAvgPlowSec.toFixed(2)}s (n=${plowSamples.length}, idleRatio=${armoredCarIdleRatioPct.toFixed(1)}%)`,
      targetStr: '>= 1.6s',
      passed: plowSamples.length > 0 && armoredCarAvgPlowSec >= 1.6,
    },
    {
      id: 6,
      name: 'stage1FirstShotSec',
      valueStr: `max ${firstShot.maxSec.toFixed(2)}s (avg ${firstShot.avgSec.toFixed(2)}s)`,
      targetStr: '<= 4.0s',
      passed: firstShot.maxSec <= 4.0,
    },
    {
      id: 7,
      name: 'branchBuildRate',
      valueStr: `${branchBuild.ratePct.toFixed(1)}% (n=${branchBuild.samples}, T3=${branchBuild.t3RatePct.toFixed(1)}%, syn=${branchBuild.synRatePct.toFixed(1)}%)`,
      targetStr: '>= 75% by Lv10 w/ core',
      passed: branchBuild.samples > 0 && branchBuild.ratePct >= 75,
    },
    {
      id: 8,
      name: 'archetypeDpsCv & T3-A/B',
      valueStr: `CV=${archBench.cvPct.toFixed(1)}% | max T3 gap=${t3Bench.maxGapPct.toFixed(1)}%`,
      targetStr: 'CV <= 15% AND all 7 T3 pairs <= 20% (pick >= 80%)',
      passed: archBench.cvPct <= 15 && allT3Passed,
    },
    {
      id: 9,
      name: 'rangedCoverageCheck',
      valueStr: `spitter@340: ${rangedCov.spitterCoveragePct.toFixed(0)}% (n=${rangedCov.spitterEligibleCount}) | lava_orb@480: ${rangedCov.lavaOrbCoveragePct.toFixed(0)}% (n=${rangedCov.lavaOrbEligibleCount})`,
      targetStr: '=== 100%',
      passed: rangedPassed,
    },
  ];

  return {
    gates,
    allPassed: gates.every((g) => g.passed),
    avgKillYMatched: Number(avgKillYMatched.toFixed(1)),
    avgKillYBlank: Number(avgKillYBlank.toFixed(1)),
    avgKillYEarly: Number(avgKillYEarly.toFixed(1)),
    avgKillYMidMatched: Number(avgKillYMidMatched.toFixed(1)),
    avgKillYEndgame: avgKillYEndgame !== null ? Number(avgKillYEndgame.toFixed(1)) : null,
    spawnKillLt100Pct: Number(spawnKillLt100Pct.toFixed(3)),
    spawnKillLt115Pct: Number(spawnKillLt115Pct.toFixed(2)),
    triggerDisciplinePct: Number(triggerDisciplinePct.toFixed(2)),
    midfieldDamageSharePct: Number(midfieldDamageSharePct.toFixed(1)),
    armoredCarAvgPlowSec: Number(armoredCarAvgPlowSec.toFixed(2)),
    armoredCarPlowSamples: plowSamples.length,
    armoredCarIdleRatioPct: Number(armoredCarIdleRatioPct.toFixed(1)),
    stage1FirstShotAvgSec: Number(firstShot.avgSec.toFixed(2)),
    stage1FirstShotMaxSec: Number(firstShot.maxSec.toFixed(2)),
    branchBuildRatePct: Number(branchBuild.ratePct.toFixed(1)),
    branchBuildSamples: branchBuild.samples,
    archetypeDpsCvPct: Number(archBench.cvPct.toFixed(1)),
    archetypeBench: archBench.rows,
    t3Pairs: t3Bench.rows,
    t3MaxGapPct: Number(t3Bench.maxGapPct.toFixed(1)),
    spitterCoveragePct: Number(rangedCov.spitterCoveragePct.toFixed(1)),
    spitterEligibleCount: rangedCov.spitterEligibleCount,
    lavaOrbCoveragePct: Number(rangedCov.lavaOrbCoveragePct.toFixed(1)),
    lavaOrbEligibleCount: rangedCov.lavaOrbEligibleCount,
  };
}

function printNineGateTables(report: NineGateReport): void {
  console.log('\n### 9 Quantitative Playability & Balance Gates (v0.3.1 / 04 §2)');
  console.log('| # | Gate | Measured | Target | Status |');
  console.log('| ---: | --- | --- | --- | :---: |');
  for (const g of report.gates) {
    console.log(
      `| ${g.id} | ${g.name} | ${g.valueStr} | ${g.targetStr} | ${g.passed ? 'PASS' : 'FAIL'} |`,
    );
    if (g.details) {
      console.log(`  -> Details: ${g.details}`);
    }
  }

  console.log('\n### Standardized High-Pressure Archetype Clear DPS Benchmark (mid · Stage 14/19 + Endless 20w)');
  console.log('| Archetype | Avg Clear DPS | Stage 14 DPS | Stage 19 DPS | Endless 20w DPS |');
  console.log('| --- | ---: | ---: | ---: | ---: |');
  for (const r of report.archetypeBench) {
    console.log(
      `| ${r.archetype} | ${r.avgClearDps} | ${r.stage14Dps} | ${r.stage19Dps} | ${r.endless20Dps} |`,
    );
  }
  console.log(`Cross-Archetype Effective Clear DPS CV: ${report.archetypeDpsCvPct}% (gate <= 15%)`);

  console.log('\n### Same-Skill Locked-Card T3-A vs T3-B Pair Benchmark (all 7 skills · Stage 14 & 19)');
  console.log('| Skill | T3-A | T3-B | Clear DPS A | Clear DPS B | Skill DPS A | Skill DPS B | Gap | T3 Pick A/B | Status |');
  console.log('| --- | --- | --- | ---: | ---: | ---: | ---: | ---: | :---: | :---: |');
  for (const r of report.t3Pairs) {
    console.log(
      `| ${r.skillId} | ${r.branchA} | ${r.branchB} | ${r.dpsA} | ${r.dpsB} | ${r.skillDpsA} | ${r.skillDpsB} | ${r.gapPct}% | ${r.t3PickRateA}%/${r.t3PickRateB}% | ${r.passed ? 'PASS' : 'FAIL'} |`,
    );
  }
}

export function runQuickSim(outputJson = false): NineGateReport {
  const startMs = Date.now();
  const cases: {
    label: string;
    mode: BattleMode;
    stageId: number;
    tier: PowerTier;
    archetype: ArchetypeId;
    seed: number;
    stopAtEndlessWave?: number;
  }[] = [
    { label: 'Stage 1 (blank / fire)', mode: 'campaign', stageId: 1, tier: 'blank', archetype: 'fire', seed: 1001 },
    { label: 'Stage 3 (blank / ice)', mode: 'campaign', stageId: 3, tier: 'blank', archetype: 'ice', seed: 1003 },
    { label: 'Stage 4 (blank / electric)', mode: 'campaign', stageId: 4, tier: 'blank', archetype: 'electric', seed: 1004 },
    { label: 'Stage 7 (early / fire)', mode: 'campaign', stageId: 7, tier: 'early', archetype: 'fire', seed: 1007 },
    { label: 'Stage 10 Boss (early / electric)', mode: 'campaign', stageId: 10, tier: 'early', archetype: 'electric', seed: 1010 },
    { label: 'Stage 15 Boss (mid / gun_convoy)', mode: 'campaign', stageId: 15, tier: 'mid', archetype: 'gun_convoy', seed: 1015 },
    { label: 'Stage 18 (mid / ice)', mode: 'campaign', stageId: 18, tier: 'mid', archetype: 'ice', seed: 1018 },
    { label: 'Stage 20 Boss (mid / beam_drone)', mode: 'campaign', stageId: 20, tier: 'mid', archetype: 'beam_drone', seed: 1020 },
    { label: 'Stage 20 Boss (endgame / beam_drone)', mode: 'campaign', stageId: 20, tier: 'endgame', archetype: 'beam_drone', seed: 1021 },
    { label: 'Endless 20w (endgame / gun_convoy)', mode: 'endless', stageId: 1, tier: 'endgame', archetype: 'gun_convoy', seed: 2020, stopAtEndlessWave: 20 },
  ];

  const globalAcc = createAccumulator();
  const allRunsAcc = createAccumulator();
  const blankAcc = createAccumulator();
  const earlyAcc = createAccumulator();
  const midMatchedAcc = createAccumulator();
  const endgameAcc = createAccumulator();

  if (!outputJson) {
    console.log('=== Deadfire Quick Balance Sim (--quick) ===');
    console.log('| Scenario | Outcome | Waves | Lv | Kills | Duration | Peak DPS | Synergies |');
    console.log('| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: |');
  }

  for (const c of cases) {
    const stats = buildTierStats(c.tier, c.archetype);
    const res = simulateRun({
      mode: c.mode,
      stageId: c.stageId,
      seed: c.seed,
      stats,
      picker: createArchetypePicker(c.archetype, c.mode, c.stageId),
      maxTicks: 60 * 480,
      stopAtEndlessWave: c.stopAtEndlessWave,
    });
    const s = res.summary;
    const totalDmg = Object.values(s.damageBySource).reduce((a, b) => a + b, 0);
    if (totalDmg <= 0 || s.kills <= 0) {
      throw new Error(`Zero effective damage or kills in ${c.label}`);
    }
    if (res.timedOut) {
      throw new Error(`Simulation deadlock/timeout in ${c.label}`);
    }

    mergeTelemetry(globalAcc, res.telemetry);
    if (c.mode === 'campaign' && c.tier === 'blank' && c.stageId >= 1 && c.stageId <= 4) {
      mergeTelemetry(blankAcc, res.telemetry);
    } else if (c.mode === 'campaign' && c.tier === 'early' && c.stageId >= 6 && c.stageId <= 10) {
      mergeTelemetry(earlyAcc, res.telemetry);
    } else if (c.mode === 'campaign' && c.tier === 'mid' && c.stageId >= 15 && c.stageId <= 20) {
      mergeTelemetry(midMatchedAcc, res.telemetry);
    } else if (c.mode === 'campaign' && c.tier === 'endgame') {
      mergeTelemetry(endgameAcc, res.telemetry);
    }

    if (!outputJson) {
      const outcome =
        c.mode === 'endless'
          ? s.wavesCleared >= (c.stopAtEndlessWave ?? 20)
            ? 'OK(20w+)'
            : `END(${s.wavesCleared}w)`
          : s.victory
            ? `WIN(${s.stars}*)`
            : 'LOSS';
      console.log(
        `| ${c.label} | ${outcome} | ${s.wavesCleared} | ${s.levelReached} | ${s.kills} | ${s.durationSec.toFixed(1)}s | ${s.peakDps} | ${s.synergiesTriggered} |`,
      );
    }
  }

  const firstShot = runStage1FirstShotBench(10);
  const rangedCov = runRangedCoverageBench();
  const branchBuild = runBranchBuildRateBench(4); // 4 cores x 4 = 16 quick samples
  const archBench = runArchetypeBenchmark(1, globalAcc);
  const t3Bench = runT3PairBenchmark(3, globalAcc);

  const report = buildNineGateReport({
    blankAcc,
    earlyAcc,
    midMatchedAcc,
    endgameAcc,
    globalAcc,
    firstShot,
    branchBuild,
    archBench,
    t3Bench,
    rangedCov,
  });

  const elapsedMs = Date.now() - startMs;
  if (outputJson) {
    console.log(JSON.stringify({ mode: 'quick', elapsedMs, report }, null, 2));
  } else {
    printNineGateTables(report);
    console.log(
      `\nQuick sim ${report.allPassed ? 'PASSED' : 'FAILED'} in ${elapsedMs} ms.`,
    );
  }
  return report;
}

export function runFullSim(outputJson = false): NineGateReport {
  const startMs = Date.now();
  const tiers: readonly PowerTier[] = ['blank', 'mid', 'endgame'];

  const globalAcc = createAccumulator();
  const allRunsAcc = createAccumulator();
  const blankAcc = createAccumulator();
  const earlyAcc = createAccumulator();
  const midMatchedAcc = createAccumulator();
  const endgameAcc = createAccumulator();

  const tierStageRows: {
    tier: PowerTier;
    stageId: number;
    winRate: number;
    avgDurSec: number;
    avgLevel: number;
    avgPeakDps: number;
  }[] = [];

  const archetypeWinMap: Record<ArchetypeId, { wins: number; total: number }> = {
    fire: { wins: 0, total: 0 },
    ice: { wins: 0, total: 0 },
    electric: { wins: 0, total: 0 },
    beam_drone: { wins: 0, total: 0 },
    gun_convoy: { wins: 0, total: 0 },
  };
  const archetypeEndlessWaves: Record<ArchetypeId, number[]> = {
    fire: [],
    ice: [],
    electric: [],
    beam_drone: [],
    gun_convoy: [],
  };

  // 1. Campaign matrix: 3 tiers x 20 stages x 5 archetypes = 300 runs
  for (const tier of tiers) {
    for (const st of STAGES) {
      let wins = 0;
      let durSum = 0;
      let lvSum = 0;
      let dpsSum = 0;

      for (let ai = 0; ai < ARCHETYPES.length; ai++) {
        const arch = ARCHETYPES[ai];
        const stats = buildTierStats(tier, arch);
        const seed = 10000 + st.id * 100 + ai * 7 + (tier === 'blank' ? 1 : tier === 'mid' ? 2 : 3);
        const res = simulateRun({
          mode: 'campaign',
          stageId: st.id,
          seed,
          stats,
          picker: createArchetypePicker(arch, 'campaign', st.id),
          maxTicks: 60 * 480,
        });
        if (res.timedOut) {
          throw new Error(`Timeout in full sim: tier=${tier} stage=${st.id} arch=${arch}`);
        }
        // Always enforce hard guardrails (<100 spawn-kill & 100% trigger discipline) across ALL 589 runs
        mergeTelemetry(allRunsAcc, res.telemetry);
        // Merge progression-appropriate battles into globalAcc (matching quick sim cohort scope:
        // exclude massively overgeared endgame vs S1-19 / mid vs S1-13 and blank instant-defeats on S5-20)
        if (tier === 'blank') {
          if (st.id >= 1 && st.id <= 4) {
            mergeTelemetry(blankAcc, res.telemetry);
            mergeTelemetry(globalAcc, res.telemetry);
          }
        } else if (tier === 'mid') {
          if (st.id >= 14 && st.id <= 20) {
            mergeTelemetry(globalAcc, res.telemetry);
          }
          if (st.id >= 15 && st.id <= 20) {
            mergeTelemetry(midMatchedAcc, res.telemetry);
          }
        } else {
          mergeTelemetry(endgameAcc, res.telemetry);
          if (st.id === 20) {
            mergeTelemetry(globalAcc, res.telemetry);
          }
        }

        const s = res.summary;
        if (s.victory) wins += 1;
        durSum += s.durationSec;
        lvSum += s.levelReached;
        dpsSum += s.peakDps;

        archetypeWinMap[arch].total += 1;
        if (s.victory) archetypeWinMap[arch].wins += 1;
      }

      tierStageRows.push({
        tier,
        stageId: st.id,
        winRate: wins / ARCHETYPES.length,
        avgDurSec: durSum / ARCHETYPES.length,
        avgLevel: lvSum / ARCHETYPES.length,
        avgPeakDps: Math.round(dpsSum / ARCHETYPES.length),
      });
    }
  }

  // 1b. Early-tier progression-matched Chapter 2 cohort (S6–S10 x 5 archetypes = 25 runs)
  const earlyStageRows: {
    stageId: number;
    winRate: number;
    avgDurSec: number;
  }[] = [];
  for (let stageId = 6; stageId <= 10; stageId++) {
    let wins = 0;
    let durSum = 0;
    for (let ai = 0; ai < ARCHETYPES.length; ai++) {
      const arch = ARCHETYPES[ai];
      const stats = buildTierStats('early', arch);
      const seed = 10000 + stageId * 100 + ai * 7 + 4;
      const res = simulateRun({
        mode: 'campaign',
        stageId,
        seed,
        stats,
        picker: createArchetypePicker(arch, 'campaign', stageId),
        maxTicks: 60 * 480,
      });
      if (res.timedOut) {
        throw new Error(`Timeout in full sim: tier=early stage=${stageId} arch=${arch}`);
      }
      mergeTelemetry(allRunsAcc, res.telemetry);
      mergeTelemetry(globalAcc, res.telemetry);
      mergeTelemetry(earlyAcc, res.telemetry);
      if (res.summary.victory) wins += 1;
      durSum += res.summary.durationSec;
    }
    earlyStageRows.push({
      stageId,
      winRate: wins / ARCHETYPES.length,
      avgDurSec: durSum / ARCHETYPES.length,
    });
  }

  // 2. Endless regression: 3 tiers x 5 archetypes x 2 seeds = 30 runs
  const endlessByTier: Record<PowerTier, { avgWave: number; maxWave: number; avgDps: number }> = {
    blank: { avgWave: 0, maxWave: 0, avgDps: 0 },
    early: { avgWave: 0, maxWave: 0, avgDps: 0 },
    mid: { avgWave: 0, maxWave: 0, avgDps: 0 },
    endgame: { avgWave: 0, maxWave: 0, avgDps: 0 },
  };

  for (const tier of tiers) {
    let wSum = 0;
    let wMax = 0;
    let dSum = 0;
    let runs = 0;
    for (let ai = 0; ai < ARCHETYPES.length; ai++) {
      const arch = ARCHETYPES[ai];
      const stats = buildTierStats(tier, arch);
      for (let sIdx = 0; sIdx < 2; sIdx++) {
        const res = simulateRun({
          mode: 'endless',
          stageId: 1,
          seed: 50000 + ai * 31 + sIdx * 13 + (tier === 'blank' ? 1 : tier === 'mid' ? 2 : 3),
          stats,
          picker: createArchetypePicker(arch, 'endless', 1),
          maxTicks: 60 * 900,
          stopAtEndlessWave: 45,
        });
        mergeTelemetry(allRunsAcc, res.telemetry);
        // Endless 45w endurance runs are checked by allRunsAcc (<100 & 100% trigger discipline);
        // progression-matched Endless 20w telemetry is already contributed by archBench into globalAcc
        if (tier === 'blank') {
          mergeTelemetry(globalAcc, res.telemetry);
        }
        const s = res.summary;
        wSum += s.wavesCleared;
        if (s.wavesCleared > wMax) wMax = s.wavesCleared;
        dSum += s.peakDps;
        runs += 1;
        if (tier === 'endgame') {
          archetypeEndlessWaves[arch].push(s.wavesCleared);
        }
      }
    }
    endlessByTier[tier] = {
      avgWave: Number((wSum / runs).toFixed(1)),
      maxWave: wMax,
      avgDps: Math.round(dSum / runs),
    };
  }

  // 3. Dedicated v0.3.1 quantitative gate benchmarks
  const firstShot = runStage1FirstShotBench(40);
  const rangedCov = runRangedCoverageBench();
  const branchBuild = runBranchBuildRateBench(15); // 4 cores x 15 = 60 runs
  const benchAcc = createAccumulator();
  const archBench = runArchetypeBenchmark(3, benchAcc); // 5 x 3 x 3 = 45 runs
  const t3Bench = runT3PairBenchmark(3, benchAcc); // 7 x 2 stages x 3 seeds x 2 branches = 84 runs
  mergeTelemetry(globalAcc, benchAcc);
  mergeTelemetry(allRunsAcc, benchAcc);

  const report = buildNineGateReport({
    blankAcc,
    earlyAcc,
    midMatchedAcc,
    endgameAcc,
    globalAcc,
    allRunsAcc,
    firstShot,
    branchBuild,
    archBench,
    t3Bench,
    rangedCov,
  });

  const elapsedMs = Date.now() - startMs;
  const totalBattles =
    tiers.length * STAGES.length * ARCHETYPES.length +
    earlyStageRows.length * ARCHETYPES.length +
    tiers.length * ARCHETYPES.length * 2 +
    40 +
    5 +
    60 +
    45 +
    84;

  if (outputJson) {
    console.log(
      JSON.stringify(
        {
          mode: 'full',
          elapsedMs,
          totalBattles,
          report,
          endlessByTier: {
            blank: endlessByTier.blank,
            mid: endlessByTier.mid,
            endgame: endlessByTier.endgame,
          },
          campaignAllStages: tierStageRows,
        },
        null,
        2,
      ),
    );
    return report;
  }

  console.log('=== Deadfire Full Balance Calibration & 9-Gate Suite (--full) ===');
  console.log('\n### 1. Campaign All-20-Stage Clear Times (3 Tiers × 5 Archetypes)');
  console.log('| Stage | blank WR / Dur | mid WR / Dur | endgame WR / Dur |');
  console.log('| ---: | :---: | :---: | :---: |');
  for (const st of STAGES) {
    const b = tierStageRows.find((r) => r.tier === 'blank' && r.stageId === st.id)!;
    const m = tierStageRows.find((r) => r.tier === 'mid' && r.stageId === st.id)!;
    const e = tierStageRows.find((r) => r.tier === 'endgame' && r.stageId === st.id)!;
    console.log(
      `| ${st.id} | ${(b.winRate * 100).toFixed(0)}% / ${b.avgDurSec.toFixed(1)}s | ${(m.winRate * 100).toFixed(0)}% / ${m.avgDurSec.toFixed(1)}s | ${(e.winRate * 100).toFixed(0)}% / ${e.avgDurSec.toFixed(1)}s |`,
    );
  }

  console.log('\n### 2. Tier Aggregate Campaign Pass Rate (All 20 Stages)');
  console.log('| Tier | Stages Cleared (>=60% WR) | Overall Win Rate | Endless Avg Wave | Endless Max Wave | Endless Avg Peak DPS |');
  console.log('| --- | ---: | ---: | ---: | ---: | ---: |');
  for (const tier of tiers) {
    const rows = tierStageRows.filter((r) => r.tier === tier);
    const cleared = rows.filter((r) => r.winRate >= 0.6).length;
    const avgWr = (rows.reduce((a, r) => a + r.winRate, 0) / rows.length) * 100;
    const end = endlessByTier[tier];
    console.log(
      `| ${tier} | ${cleared}/20 | ${avgWr.toFixed(1)}% | ${end.avgWave} | ${end.maxWave} | ${end.avgDps} |`,
    );
  }

  console.log('\n### 3. Archetype Campaign WR & Endgame Endless');
  console.log('| Archetype | Campaign WR (All Tiers) | Endgame Endless Avg Wave |');
  console.log('| --- | ---: | ---: |');
  for (const arch of ARCHETYPES) {
    const wr = ((archetypeWinMap[arch].wins / Math.max(1, archetypeWinMap[arch].total)) * 100).toFixed(1);
    const endW = (
      archetypeEndlessWaves[arch].reduce((a, b) => a + b, 0) /
      Math.max(1, archetypeEndlessWaves[arch].length)
    ).toFixed(1);
    console.log(`| ${arch} | ${wr}% | ${endW} |`);
  }

  printNineGateTables(report);

  console.log(
    `\nFull calibration ${report.allPassed ? 'PASSED' : 'FAILED'} | Total battles: ${totalBattles} | Elapsed: ${(elapsedMs / 1000).toFixed(2)}s`,
  );
  return report;
}

const isMain =
  typeof process !== 'undefined' &&
  typeof process.argv[1] === 'string' &&
  import.meta.url === pathToFileURL(process.argv[1]).href;

if (isMain) {
  const args = process.argv.slice(2);
  const outputJson = args.includes('--json');
  const report = args.includes('--full') ? runFullSim(outputJson) : runQuickSim(outputJson);
  if (!report.allPassed) {
    process.exit(1);
  }
}
