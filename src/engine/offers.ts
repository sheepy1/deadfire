import {
  ACTIVE_SKILL_MAP,
  ACTIVE_SKILLS,
  BASE_STATS,
  COMBAT_ZONES,
  CORE_MAP,
  DRAW_WEIGHTS_V2,
  ELEMENTAL_SKILL_IDS,
  FALLBACK_CARDS,
  GUN_UPGRADE_MAP,
  GUN_UPGRADES,
  SKILL_UPGRADE_MAP,
  SKILL_UPGRADES,
  SYNERGIES,
  type ActiveSkillId,
  type CardId,
  type CoreId,
  type GunUpgradeId,
  type SkillBranchExclusiveGroup,
  type SkillUpgradeDef,
  type SkillUpgradeId,
  type SynergyDef,
  type SynergyId,
} from '../data';
import { nextFloat, type RngState } from './rng';
import type { SkillOffer } from './types';

export interface WeightedCandidate {
  offer: SkillOffer;
  weight: number;
}

export interface OfferPoolOptions {
  /** Equipped core for 1.45x affinity weight on matching skill's T2/T3 cards */
  equippedCoreId?: CoreId | null;
  /** Current effective gun trigger Y; if <= 110 (GLOBAL_MIN_TRIGGER_Y), gun_range is removed from pool */
  effectiveGunTriggerY?: number;
}

export interface DrawOffersOptions extends OfferPoolOptions {
  /** True offer level = engine.level - engine.pendingLevelUps + 1 (activates LV4/LV8 milestone guarantee) */
  offerLevel?: number;
}

/**
 * skillRank(skillId) = 1 (T1 unlocked) + sum(picked stacks of its T2/T3 upgrades), or 0 if not unlocked.
 */
export function getSkillRank(
  skillId: ActiveSkillId,
  ownedSkills: ReadonlySet<ActiveSkillId>,
  pickedCards: Readonly<Record<string, number>>,
): number {
  if (!ownedSkills.has(skillId)) return 0;
  let rank = 1;
  for (let i = 0; i < SKILL_UPGRADES.length; i++) {
    const u = SKILL_UPGRADES[i];
    if (u.skillId === skillId) {
      rank += pickedCards[u.id] ?? 0;
    }
  }
  return rank;
}

export function hasOwnedGunElementSynergy(ownedSynergies: ReadonlySet<SynergyId>): boolean {
  return (
    ownedSynergies.has('syn_spread_fire') ||
    ownedSynergies.has('syn_frost_rifle') ||
    ownedSynergies.has('syn_volt_rifle')
  );
}

/**
 * Returns true if any card in the given T3 exclusiveGroup has already been picked.
 */
export function isExclusiveBranchLocked(
  group: SkillBranchExclusiveGroup,
  pickedCards: Readonly<Record<string, number>>,
): boolean {
  for (let i = 0; i < SKILL_UPGRADES.length; i++) {
    const u = SKILL_UPGRADES[i];
    if (u.exclusiveGroup === group && (pickedCards[u.id] ?? 0) >= 1) {
      return true;
    }
  }
  return false;
}

function findExclusiveSiblingLabel(upgrade: SkillUpgradeDef): string | undefined {
  if (!upgrade.exclusiveGroup) return undefined;
  for (let i = 0; i < SKILL_UPGRADES.length; i++) {
    const other = SKILL_UPGRADES[i];
    if (other.exclusiveGroup === upgrade.exclusiveGroup && other.id !== upgrade.id) {
      return other.name;
    }
  }
  return undefined;
}

function findUnlocksBranchLabel(
  upgrade: SkillUpgradeDef,
  pickedCards: Readonly<Record<string, number>>,
): string | undefined {
  if (upgrade.tier !== 2) return undefined;
  for (let i = 0; i < SKILL_UPGRADES.length; i++) {
    const t3 = SKILL_UPGRADES[i];
    if (t3.tier === 3 && t3.prereqUpgradeId === upgrade.id) {
      if ((pickedCards[t3.id] ?? 0) >= 1) return undefined;
      if (t3.exclusiveGroup && isExclusiveBranchLocked(t3.exclusiveGroup, pickedCards)) {
        return undefined;
      }
      return t3.name;
    }
  }
  return undefined;
}

export function isSynergyEligible(
  syn: SynergyDef,
  ownedSkills: ReadonlySet<ActiveSkillId>,
  ownedSynergies: ReadonlySet<SynergyId>,
  pickedCards: Readonly<Record<string, number>>,
): boolean {
  if (ownedSynergies.has(syn.id)) return false;

  // Mutual exclusion for #1/#3/#5 gun element conversions
  if (syn.exclusiveGroup === 'gun_element' && hasOwnedGunElementSynergy(ownedSynergies)) {
    return false;
  }

  // #24 syn_elemental_chaos: any 2 of 5 elemental skills with skillRank >= 3
  if (syn.anyTwoElementRank3) {
    let qualified = 0;
    for (let i = 0; i < ELEMENTAL_SKILL_IDS.length; i++) {
      if (getSkillRank(ELEMENTAL_SKILL_IDS[i], ownedSkills, pickedCards) >= 3) {
        qualified += 1;
        if (qualified >= 2) return true;
      }
    }
    return false;
  }

  for (let i = 0; i < syn.prereqs.length; i++) {
    const p = syn.prereqs[i];
    if (p in ACTIVE_SKILL_MAP) {
      if (!ownedSkills.has(p as ActiveSkillId)) return false;
    } else if ((pickedCards[p] ?? 0) < 1) {
      return false;
    }
  }
  return true;
}

function prereqLabel(id: ActiveSkillId | GunUpgradeId | SkillUpgradeId): string {
  if (id in ACTIVE_SKILL_MAP) return ACTIVE_SKILL_MAP[id as ActiveSkillId].name;
  if (id in GUN_UPGRADE_MAP) return GUN_UPGRADE_MAP[id as GunUpgradeId].name;
  if (id in SKILL_UPGRADE_MAP) return SKILL_UPGRADE_MAP[id as SkillUpgradeId].name;
  return id;
}

export function buildCandidatePool(
  ownedSkills: ReadonlySet<ActiveSkillId>,
  ownedSynergies: ReadonlySet<SynergyId>,
  pickedCards: Readonly<Record<string, number>>,
  options?: OfferPoolOptions,
): WeightedCandidate[] {
  const pool: WeightedCandidate[] = [];
  const coreDef = options?.equippedCoreId ? CORE_MAP[options.equippedCoreId] : undefined;
  const affinitySkillId = coreDef?.startingSkillId ?? null;
  const affinityMult = coreDef?.affinityWeightMult ?? DRAW_WEIGHTS_V2.coreAffinityMult;
  const gunRangeAtCap =
    options?.effectiveGunTriggerY !== undefined &&
    options.effectiveGunTriggerY <= COMBAT_ZONES.GLOBAL_MIN_TRIGGER_Y;

  // 1. Unlocked slots < 4 => offer unowned T1 active skills
  if (ownedSkills.size < BASE_STATS.MAX_ACTIVE_SKILL_SLOTS) {
    for (let i = 0; i < ACTIVE_SKILLS.length; i++) {
      const s = ACTIVE_SKILLS[i];
      if (ownedSkills.has(s.id)) continue;
      pool.push({
        weight: DRAW_WEIGHTS_V2.newActiveSkill,
        offer: {
          cardId: s.id,
          kind: 'active_skill',
          rarity: 'blue',
          title: s.name,
          description: s.description,
          element: s.element,
          currentStacks: 0,
          maxStacks: 1,
          tier: 1,
        },
      });
    }
  }

  // 2. T2 & T3 skill upgrades for owned active skills (respecting prereqUpgradeId & exclusiveGroup)
  for (let i = 0; i < SKILL_UPGRADES.length; i++) {
    const u = SKILL_UPGRADES[i];
    if (!ownedSkills.has(u.skillId)) continue;
    const stacks = pickedCards[u.id] ?? 0;
    if (stacks >= u.maxStacks) continue;

    // Enforce T2 -> T3 prerequisite
    if (u.prereqUpgradeId && (pickedCards[u.prereqUpgradeId] ?? 0) < 1) {
      continue;
    }

    // Enforce T3 mutual exclusion group
    if (u.exclusiveGroup && isExclusiveBranchLocked(u.exclusiveGroup, pickedCards)) {
      continue;
    }

    let weight =
      u.tier === 3
        ? DRAW_WEIGHTS_V2.t3BranchCapstone
        : stacks === 0
          ? DRAW_WEIGHTS_V2.t2FirstStack
          : DRAW_WEIGHTS_V2.t2UpgradeStack;

    if (affinitySkillId === u.skillId) {
      weight *= affinityMult;
    }

    const parent = ACTIVE_SKILL_MAP[u.skillId];
    const exclusiveWithLabel = u.tier === 3 ? findExclusiveSiblingLabel(u) : undefined;
    const unlocksBranchLabel = u.tier === 2 ? findUnlocksBranchLabel(u, pickedCards) : undefined;

    pool.push({
      weight,
      offer: {
        cardId: u.id,
        kind: 'skill_upgrade',
        rarity: u.rarity,
        title: u.name,
        description: u.description,
        element: parent.element,
        currentStacks: stacks,
        maxStacks: u.maxStacks,
        parentSkillId: u.skillId,
        tier: u.tier,
        ...(exclusiveWithLabel ? { exclusiveWithLabel } : {}),
        ...(unlocksBranchLabel ? { unlocksBranchLabel } : {}),
      },
    });
  }

  // 3. Gun upgrades (remove gun_range once effectiveGunTriggerY hits cap <= 110 or stacks >= 2)
  for (let i = 0; i < GUN_UPGRADES.length; i++) {
    const g = GUN_UPGRADES[i];
    const stacks = pickedCards[g.id] ?? 0;
    if (stacks >= g.maxStacks) continue;
    if (g.id === 'gun_range' && (stacks >= 2 || gunRangeAtCap)) continue;
    pool.push({
      weight: g.rarity === 'blue' ? DRAW_WEIGHTS_V2.gunBlue : DRAW_WEIGHTS_V2.gunPurple,
      offer: {
        cardId: g.id,
        kind: 'gun_upgrade',
        rarity: g.rarity,
        title: g.name,
        description: g.description,
        element: 'physical',
        currentStacks: stacks,
        maxStacks: g.maxStacks,
      },
    });
  }

  // 4. Eligible gold synergies
  for (let i = 0; i < SYNERGIES.length; i++) {
    const syn = SYNERGIES[i];
    if (!isSynergyEligible(syn, ownedSkills, ownedSynergies, pickedCards)) continue;
    pool.push({
      weight: DRAW_WEIGHTS_V2.synergy,
      offer: {
        cardId: syn.id,
        kind: 'synergy',
        rarity: 'gold',
        title: syn.name,
        description: syn.description,
        element: syn.element,
        currentStacks: 0,
        maxStacks: 1,
        prereqLabels: syn.anyTwoElementRank3
          ? ['任意 2 系元素技能 ≥ 3 阶']
          : syn.prereqs.map(prereqLabel),
      },
    });
  }

  return pool;
}

function sampleWeightedIndex(candidates: readonly WeightedCandidate[], rng: RngState): {
  index: number;
  rng: RngState;
} {
  let totalWeight = 0;
  for (let i = 0; i < candidates.length; i++) {
    totalWeight += candidates[i].weight;
  }
  const r = nextFloat(rng);
  let pickTarget = r.value * totalWeight;
  let pickedIdx = candidates.length - 1;
  for (let i = 0; i < candidates.length; i++) {
    pickTarget -= candidates[i].weight;
    if (pickTarget <= 0) {
      pickedIdx = i;
      break;
    }
  }
  return { index: pickedIdx, rng: r.next };
}

/**
 * Draws 3 distinct offers using deterministic weighted sampling without replacement.
 * - Strict exclude-before-guarantee: filters excludeIds FIRST (when fullPool.length >= 6) so
 *   rerolls maintain strict zero-intersection with the previous hand.
 * - LV4 / LV8 milestone guarantee (03 §4.1): when offerLevel === 4 || offerLevel === 8 and
 *   ownedSkills.size >= 1, slot 1 prefers T3 -> T2 -> regular fallback inside workingPool.
 * - Pads with endless fallback cards if regular pool has < 3 cards so picking never deadlocks.
 */
export function drawSkillOffers(
  rng: RngState,
  ownedSkills: ReadonlySet<ActiveSkillId>,
  ownedSynergies: ReadonlySet<SynergyId>,
  pickedCards: Readonly<Record<string, number>>,
  excludeIds?: ReadonlySet<CardId>,
  options?: DrawOffersOptions,
): { offers: SkillOffer[]; rng: RngState } {
  const fullPool = buildCandidatePool(ownedSkills, ownedSynergies, pickedCards, options);

  // Strict exclude FIRST before milestone guarantee
  let workingPool: WeightedCandidate[];
  if (excludeIds && excludeIds.size > 0 && fullPool.length >= 6) {
    const filtered = fullPool.filter((c) => !excludeIds.has(c.offer.cardId));
    workingPool = filtered.length >= 3 ? filtered : [...fullPool];
  } else {
    workingPool = [...fullPool];
  }

  const offers: SkillOffer[] = [];
  let curRng = rng;

  // LV4 / LV8 milestone guarantee (slot 1 from workingPool: T3 -> T2 -> fallback)
  const offerLevel = options?.offerLevel;
  const isMilestoneLevel = offerLevel === 4 || offerLevel === 8;
  if (isMilestoneLevel && ownedSkills.size >= 1 && workingPool.length > 0) {
    let guaranteedSubset = workingPool.filter(
      (c) => c.offer.kind === 'skill_upgrade' && c.offer.tier === 3,
    );
    if (guaranteedSubset.length === 0) {
      guaranteedSubset = workingPool.filter(
        (c) => c.offer.kind === 'skill_upgrade' && c.offer.tier === 2,
      );
    }
    if (guaranteedSubset.length > 0) {
      const picked = sampleWeightedIndex(guaranteedSubset, curRng);
      curRng = picked.rng;
      const chosen = guaranteedSubset[picked.index];
      offers.push(chosen.offer);
      const removeIdx = workingPool.indexOf(chosen);
      if (removeIdx !== -1) {
        workingPool.splice(removeIdx, 1);
      }
    }
  }

  while (offers.length < 3 && workingPool.length > 0) {
    const picked = sampleWeightedIndex(workingPool, curRng);
    curRng = picked.rng;
    offers.push(workingPool[picked.index].offer);
    workingPool.splice(picked.index, 1);
  }

  // Pad with endless fallback cards if regular pool is exhausted (< 3 cards)
  if (offers.length < 3) {
    const used = new Set<CardId>(offers.map((o) => o.cardId));
    for (let i = 0; i < FALLBACK_CARDS.length && offers.length < 3; i++) {
      const fb = FALLBACK_CARDS[i];
      if (used.has(fb.id)) continue;
      offers.push({
        cardId: fb.id,
        kind: 'fallback',
        rarity: fb.rarity,
        title: fb.name,
        description: fb.description,
        currentStacks: pickedCards[fb.id] ?? 0,
        maxStacks: null,
      });
    }
  }

  return { offers, rng: curRng };
}
