import {
  ACTIVE_SKILL_MAP,
  ACTIVE_SKILLS,
  BASE_STATS,
  DRAW_WEIGHTS,
  ELEMENTAL_SKILL_IDS,
  FALLBACK_CARDS,
  GUN_UPGRADE_MAP,
  GUN_UPGRADES,
  SKILL_UPGRADE_MAP,
  SKILL_UPGRADES,
  SYNERGIES,
  type ActiveSkillId,
  type CardId,
  type GunUpgradeId,
  type SkillUpgradeId,
  type SynergyDef,
  type SynergyId,
} from '../data';
import { nextFloat, type RngState } from './rng';
import type { SkillOffer } from './types';

interface WeightedCandidate {
  offer: SkillOffer;
  weight: number;
}

/**
 * skillRank(skillId) = 1 (unlocked) + sum(picked stacks of its 4 sub-upgrades), or 0 if not unlocked.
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
): WeightedCandidate[] {
  const pool: WeightedCandidate[] = [];

  // 1. Unlocked slots < 4 => offer unowned active skills
  if (ownedSkills.size < BASE_STATS.MAX_ACTIVE_SKILL_SLOTS) {
    for (let i = 0; i < ACTIVE_SKILLS.length; i++) {
      const s = ACTIVE_SKILLS[i];
      if (ownedSkills.has(s.id)) continue;
      pool.push({
        weight: DRAW_WEIGHTS.newActiveSkill,
        offer: {
          cardId: s.id,
          kind: 'active_skill',
          rarity: 'blue',
          title: s.name,
          description: s.description,
          element: s.element,
          currentStacks: 0,
          maxStacks: 1,
        },
      });
    }
  }

  // 2. Sub-upgrades for owned active skills
  for (let i = 0; i < SKILL_UPGRADES.length; i++) {
    const u = SKILL_UPGRADES[i];
    if (!ownedSkills.has(u.skillId)) continue;
    const stacks = pickedCards[u.id] ?? 0;
    if (stacks >= u.maxStacks) continue;
    const parent = ACTIVE_SKILL_MAP[u.skillId];
    pool.push({
      weight: DRAW_WEIGHTS.skillUpgrade,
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
      },
    });
  }

  // 3. Gun upgrades (always available if below maxStacks)
  for (let i = 0; i < GUN_UPGRADES.length; i++) {
    const g = GUN_UPGRADES[i];
    const stacks = pickedCards[g.id] ?? 0;
    if (stacks >= g.maxStacks) continue;
    pool.push({
      weight: g.rarity === 'blue' ? DRAW_WEIGHTS.gunBlue : DRAW_WEIGHTS.gunPurple,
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
      weight: DRAW_WEIGHTS.synergy,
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

/**
 * Draws 3 distinct offers using deterministic weighted sampling without replacement.
 * - If `excludeIds` is provided (reroll) and pool.length >= 6, excludes those cards first.
 * - If fewer than 3 regular cards exist, pads with endless fallback cards so picking never deadlocks.
 */
export function drawSkillOffers(
  rng: RngState,
  ownedSkills: ReadonlySet<ActiveSkillId>,
  ownedSynergies: ReadonlySet<SynergyId>,
  pickedCards: Readonly<Record<string, number>>,
  excludeIds?: ReadonlySet<CardId>,
): { offers: SkillOffer[]; rng: RngState } {
  const fullPool = buildCandidatePool(ownedSkills, ownedSynergies, pickedCards);

  let workingPool = fullPool;
  if (excludeIds && excludeIds.size > 0 && fullPool.length >= 6) {
    const filtered = fullPool.filter((c) => !excludeIds.has(c.offer.cardId));
    if (filtered.length >= 3) {
      workingPool = filtered;
    }
  } else {
    workingPool = [...fullPool];
  }

  const offers: SkillOffer[] = [];
  let curRng = rng;

  while (offers.length < 3 && workingPool.length > 0) {
    let totalWeight = 0;
    for (let i = 0; i < workingPool.length; i++) {
      totalWeight += workingPool[i].weight;
    }
    const r = nextFloat(curRng);
    curRng = r.next;
    let pickTarget = r.value * totalWeight;
    let pickedIdx = workingPool.length - 1;
    for (let i = 0; i < workingPool.length; i++) {
      pickTarget -= workingPool[i].weight;
      if (pickTarget <= 0) {
        pickedIdx = i;
        break;
      }
    }
    offers.push(workingPool[pickedIdx].offer);
    workingPool.splice(pickedIdx, 1);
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
