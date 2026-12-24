import { describe, expect, it } from 'vitest';
import {
  COMBAT_ZONES,
  DRAW_WEIGHTS_V2,
  SKILL_UPGRADES,
  type ActiveSkillId,
  type CardId,
  type SynergyId,
} from '../src/data';
import {
  buildCandidatePool,
  createRng,
  drawSkillOffers,
  isExclusiveBranchLocked,
} from '../src/engine';

describe('v0.3.1 Upgrade Tree & Offers Engine (src/engine/offers.ts)', () => {
  it('enforces T1 -> T2 -> T3 prereqUpgradeId gating and populates tier, unlocksBranchLabel & exclusiveWithLabel', () => {
    const owned = new Set<ActiveSkillId>(['thermobaric']);
    const syns = new Set<SynergyId>();

    // With only T1 thermobaric, T2 cards appear and T3 cards MUST NOT appear
    const poolT1 = buildCandidatePool(owned, syns, { thermobaric: 1 });
    const idsT1 = new Set(poolT1.map((c) => c.offer.cardId));
    expect(idsT1.has('thermo_radius')).toBe(true);
    expect(idsT1.has('thermo_burn')).toBe(true);
    expect(idsT1.has('thermo_extra')).toBe(true);
    expect(idsT1.has('thermo_branch_fuel')).toBe(false);
    expect(idsT1.has('thermo_branch_cluster')).toBe(false);

    // T2 cards carry tier=2 and unlocksBranchLabel pointing to their downstream T3
    const radiusOffer = poolT1.find((c) => c.offer.cardId === 'thermo_radius')!.offer;
    expect(radiusOffer.tier).toBe(2);
    expect(radiusOffer.unlocksBranchLabel).toBe('封路油海');

    // Once thermo_radius >= 1, thermo_branch_fuel unlocks with tier=3 & exclusiveWithLabel='子母爆弹'
    const poolT2 = buildCandidatePool(owned, syns, { thermobaric: 1, thermo_radius: 1 });
    const fuelCand = poolT2.find((c) => c.offer.cardId === 'thermo_branch_fuel');
    expect(fuelCand).toBeDefined();
    expect(fuelCand!.offer.tier).toBe(3);
    expect(fuelCand!.offer.rarity).toBe('amber');
    expect(fuelCand!.offer.exclusiveWithLabel).toBe('子母爆弹');
    expect(fuelCand!.weight).toBeCloseTo(DRAW_WEIGHTS_V2.t3BranchCapstone, 6);
    expect(poolT2.some((c) => c.offer.cardId === 'thermo_branch_cluster')).toBe(false);
  });

  it('enforces T3 exclusiveGroup mutual exclusion across all 7 active skills and clears unlocksBranchLabel once locked', () => {
    const groups = new Set(
      SKILL_UPGRADES.filter((u) => u.tier === 3).map((u) => u.exclusiveGroup!),
    );
    expect(groups.size).toBe(7);

    for (const group of groups) {
      const pair = SKILL_UPGRADES.filter((u) => u.exclusiveGroup === group);
      expect(pair).toHaveLength(2);
      const [branchA, branchB] = pair;
      const skillId = branchA.skillId;
      const owned = new Set<ActiveSkillId>([skillId]);
      const prereqsPicked: Record<string, number> = {
        [skillId]: 1,
        [branchA.prereqUpgradeId!]: 1,
        [branchB.prereqUpgradeId!]: 1,
      };

      // Both branches available before choosing
      expect(isExclusiveBranchLocked(group, prereqsPicked)).toBe(false);
      const poolBefore = buildCandidatePool(owned, new Set(), prereqsPicked);
      expect(poolBefore.some((c) => c.offer.cardId === branchA.id)).toBe(true);
      expect(poolBefore.some((c) => c.offer.cardId === branchB.id)).toBe(true);

      // Picking branchA permanently removes BOTH branchA and branchB and clears sibling T2's unlocksBranchLabel
      const pickedA = { ...prereqsPicked, [branchA.id]: 1 };
      expect(isExclusiveBranchLocked(group, pickedA)).toBe(true);
      const poolAfterA = buildCandidatePool(owned, new Set(), pickedA);
      expect(poolAfterA.some((c) => c.offer.cardId === branchA.id)).toBe(false);
      expect(poolAfterA.some((c) => c.offer.cardId === branchB.id)).toBe(false);
      const siblingT2 = poolAfterA.find((c) => c.offer.cardId === branchB.prereqUpgradeId);
      expect(siblingT2?.offer.unlocksBranchLabel).toBeUndefined();
    }
  });

  it('applies CORE_AFFINITY_WEIGHT_MULT (1.45) to equipped core skill T2/T3 cards and exact DRAW_WEIGHTS_V2', () => {
    const owned = new Set<ActiveSkillId>(['thermobaric', 'dry_ice']);
    const picked: Record<string, number> = {
      thermobaric: 1,
      dry_ice: 1,
      thermo_radius: 1,
      ice_pierce: 1,
    };

    const pool = buildCandidatePool(owned, new Set(), picked, {
      equippedCoreId: 'core_thermo',
      effectiveGunTriggerY: 260,
    });

    const thermoT2First = pool.find((c) => c.offer.cardId === 'thermo_burn')!;
    const thermoT2Upgrade = pool.find((c) => c.offer.cardId === 'thermo_radius')!;
    const thermoT3 = pool.find((c) => c.offer.cardId === 'thermo_branch_fuel')!;
    const iceT2First = pool.find((c) => c.offer.cardId === 'ice_freeze_dur')!;
    const iceT3 = pool.find((c) => c.offer.cardId === 'ice_branch_boomerang')!;

    expect(thermoT2First.weight).toBeCloseTo(
      DRAW_WEIGHTS_V2.t2FirstStack * COMBAT_ZONES.CORE_AFFINITY_WEIGHT_MULT,
      6,
    );
    expect(thermoT2Upgrade.weight).toBeCloseTo(
      DRAW_WEIGHTS_V2.t2UpgradeStack * COMBAT_ZONES.CORE_AFFINITY_WEIGHT_MULT,
      6,
    );
    expect(thermoT3.weight).toBeCloseTo(
      DRAW_WEIGHTS_V2.t3BranchCapstone * COMBAT_ZONES.CORE_AFFINITY_WEIGHT_MULT,
      6,
    );
    // Non-core skill gets base weights without affinity mult
    expect(iceT2First.weight).toBeCloseTo(DRAW_WEIGHTS_V2.t2FirstStack, 6);
    expect(iceT3.weight).toBeCloseTo(DRAW_WEIGHTS_V2.t3BranchCapstone, 6);
  });

  it('removes gun_range from candidate pool once stacks >= 2 OR effectiveGunTriggerY <= 110', () => {
    const owned = new Set<ActiveSkillId>(['thermobaric']);
    const syns = new Set<SynergyId>();

    // At y = 260 and stacks = 0 -> gun_range present
    const poolNormal = buildCandidatePool(owned, syns, {}, { effectiveGunTriggerY: 260 });
    expect(poolNormal.some((c) => c.offer.cardId === 'gun_range')).toBe(true);

    // At y = 110 (cap hit via mythic gem + 1 stack) -> gun_range removed immediately
    const poolAtCap = buildCandidatePool(owned, syns, { gun_range: 1 }, { effectiveGunTriggerY: 110 });
    expect(poolAtCap.some((c) => c.offer.cardId === 'gun_range')).toBe(false);

    // At stacks = 2 -> gun_range removed even if effectiveGunTriggerY > 110
    const poolMaxStacks = buildCandidatePool(owned, syns, { gun_range: 2 }, { effectiveGunTriggerY: 138 });
    expect(poolMaxStacks.some((c) => c.offer.cardId === 'gun_range')).toBe(false);
  });

  it('enforces LV4/LV8 milestone guarantee (T3 -> T2 fallback) AND strict exclude-before-guarantee zero overlap on reroll', () => {
    const owned = new Set<ActiveSkillId>(['thermobaric']);
    const syns = new Set<SynergyId>();

    // Case A: T3 available -> LV4 & LV8 slot 1 MUST be T3 across 50 seeds
    const pickedWithT3 = { thermobaric: 1, thermo_radius: 1 };
    for (const milestoneLevel of [4, 8]) {
      for (let seed = 1; seed <= 50; seed++) {
        const { offers } = drawSkillOffers(createRng(seed), owned, syns, pickedWithT3, undefined, {
          offerLevel: milestoneLevel,
        });
        expect(offers).toHaveLength(3);
        expect(offers[0].kind).toBe('skill_upgrade');
        expect(offers[0].tier).toBe(3);
      }
    }

    // Case B: Only T2 available (no T3 unlocked yet) -> LV4 slot 1 MUST be T2 across 50 seeds
    const pickedOnlyT1 = { thermobaric: 1 };
    for (let seed = 1; seed <= 50; seed++) {
      const { offers } = drawSkillOffers(createRng(seed), owned, syns, pickedOnlyT1, undefined, {
        offerLevel: 4,
      });
      expect(offers).toHaveLength(3);
      expect(offers[0].kind).toBe('skill_upgrade');
      expect(offers[0].tier).toBe(2);
    }

    // Case C: Strict exclude-before-guarantee on reroll at LV4!
    // Suppose hand 1 drew the ONLY available T3 (thermo_branch_fuel) + 2 other cards.
    // On reroll, excludeIds contains thermo_branch_fuel -> rerolled hand MUST have ZERO overlap
    // with previous hand (and falls back cleanly to T2 for slot 1)!
    const prevHand = new Set<CardId>(['thermo_branch_fuel', 'gun_dmg', 'gun_crit']);
    for (let seed = 1; seed <= 30; seed++) {
      const { offers } = drawSkillOffers(createRng(seed), owned, syns, pickedWithT3, prevHand, {
        offerLevel: 4,
      });
      expect(offers).toHaveLength(3);
      for (const o of offers) {
        expect(prevHand.has(o.cardId)).toBe(false);
      }
      // Falls back smoothly to T2 since the only T3 was excluded!
      expect(offers[0].kind).toBe('skill_upgrade');
      expect(offers[0].tier).toBe(2);
    }
  });
});
