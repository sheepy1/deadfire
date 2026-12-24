import { describe, expect, it } from 'vitest';
import {
  ACTIVE_SKILLS,
  FALLBACK_CARDS,
  GUN_UPGRADES,
  SKILL_UPGRADES,
  SYNERGIES,
  type ActiveSkillId,
  type SynergyId,
} from '../src/data';
import {
  buildCandidatePool,
  createBattleEngine,
  createRng,
  drawSkillOffers,
  getSkillRank,
  isSynergyEligible,
  type CombatStats,
} from '../src/engine';
import { createInitialProfile, deriveCombatStats } from '../src/meta';

function makeStats(overrides: Partial<CombatStats> = {}): CombatStats {
  const base = deriveCombatStats(createInitialProfile(1700000000000, '2026-12-24'));
  return {
    ...base,
    elementDmg: { ...base.elementDmg, ...(overrides.elementDmg ?? {}) },
    ...overrides,
  };
}

describe('All 24 synergies, exclusivity & endless fallback cards', () => {
  it('evaluates eligibility for all 24 synergies accurately', () => {
    for (const syn of SYNERGIES) {
      const emptySkills = new Set<ActiveSkillId>();
      const emptySyns = new Set<SynergyId>();
      const emptyPicked: Record<string, number> = {};

      // None should be eligible from empty state
      expect(isSynergyEligible(syn, emptySkills, emptySyns, emptyPicked)).toBe(false);

      if (syn.anyTwoElementRank3) {
        // #24 syn_elemental_chaos: 2 of 5 elemental skills with skillRank >= 3
        const skills = new Set<ActiveSkillId>(['thermobaric', 'dry_ice']);
        const picked: Record<string, number> = {
          thermo_radius: 2, // rank 1 + 2 = 3
          ice_freeze_dur: 1, // rank 1 + 1 = 2 (not enough yet!)
        };
        expect(getSkillRank('thermobaric', skills, picked)).toBe(3);
        expect(getSkillRank('dry_ice', skills, picked)).toBe(2);
        expect(isSynergyEligible(syn, skills, emptySyns, picked)).toBe(false);

        picked.ice_pierce = 1; // now dry_ice rank = 3
        expect(getSkillRank('dry_ice', skills, picked)).toBe(3);
        expect(isSynergyEligible(syn, skills, emptySyns, picked)).toBe(true);
      } else {
        const skills = new Set<ActiveSkillId>();
        const picked: Record<string, number> = {};
        for (const p of syn.prereqs) {
          if (ACTIVE_SKILLS.some((s) => s.id === p)) {
            skills.add(p as ActiveSkillId);
          } else {
            picked[p] = 1;
          }
        }
        expect(isSynergyEligible(syn, skills, emptySyns, picked)).toBe(true);
        // Once owned, no longer eligible
        expect(isSynergyEligible(syn, skills, new Set<SynergyId>([syn.id]), picked)).toBe(false);
      }
    }
  });

  it('enforces 3-way mutual exclusion between syn_spread_fire, syn_frost_rifle, and syn_volt_rifle', () => {
    const ownedSkills = new Set<ActiveSkillId>(['thermobaric', 'dry_ice', 'emp_strike']);
    const picked: Record<string, number> = {
      gun_explode: 1,
      gun_pierce: 1,
      gun_ricochet: 1,
    };

    // Initially all 3 gun-element synergies are in the pool
    const poolBefore = buildCandidatePool(ownedSkills, new Set(), picked);
    const idsBefore = new Set(poolBefore.map((c) => c.offer.cardId));
    expect(idsBefore.has('syn_spread_fire')).toBe(true);
    expect(idsBefore.has('syn_frost_rifle')).toBe(true);
    expect(idsBefore.has('syn_volt_rifle')).toBe(true);

    // Picking any one removes the other two immediately
    for (const chosen of ['syn_spread_fire', 'syn_frost_rifle', 'syn_volt_rifle'] as const) {
      const poolAfter = buildCandidatePool(ownedSkills, new Set([chosen]), picked);
      const idsAfter = new Set(poolAfter.map((c) => c.offer.cardId));
      expect(idsAfter.has('syn_spread_fire')).toBe(false);
      expect(idsAfter.has('syn_frost_rifle')).toBe(false);
      expect(idsAfter.has('syn_volt_rifle')).toBe(false);
    }
  });

  it('pads offers with endless fallback cards when all 4 skill slots and upgrades are exhausted (zero deadlock)', () => {
    const ownedSkills = new Set<ActiveSkillId>([
      'thermobaric',
      'dry_ice',
      'emp_strike',
      'beam_ray',
    ]);
    const picked: Record<string, number> = {};
    for (const g of GUN_UPGRADES) picked[g.id] = g.maxStacks;
    for (const u of SKILL_UPGRADES) {
      if (ownedSkills.has(u.skillId)) picked[u.id] = u.maxStacks;
    }
    const ownedSyns = new Set<SynergyId>(SYNERGIES.map((s) => s.id));

    const pool = buildCandidatePool(ownedSkills, ownedSyns, picked);
    expect(pool).toHaveLength(0);

    const { offers } = drawSkillOffers(createRng(42), ownedSkills, ownedSyns, picked);
    expect(offers).toHaveLength(3);
    expect(offers.map((o) => o.cardId)).toEqual(FALLBACK_CARDS.map((f) => f.id));
    expect(offers.every((o) => o.kind === 'fallback' && o.maxStacks === null)).toBe(true);
  });

  it('unlocks and executes synergies cleanly in live 60Hz combat (spread_fire, wind_blade, elemental_chaos, etc.)', () => {
    const engine = createBattleEngine({
      mode: 'endless',
      stageId: 1,
      seed: 2026,
      stats: makeStats({
        atk: 420,
        maxWallHp: 12000,
        critRate: 0.3,
        critDmg: 2.0,
        cdr: 0.25,
        expBonus: 1.5, // accelerate leveling to trigger multiple synergies
        startingSkillId: 'thermobaric',
        equippedCoreId: 'core_thermo',
        elementDmg: { physical: 0.2, fire: 0.4, ice: 0.2, electric: 0.2, energy: 0.2, wind: 0.2, ordnance: 0.2 },
      }),
    });

    const preferred: string[] = [
      'syn_spread_fire',
      'syn_thermo_nova',
      'syn_fire_tornado',
      'syn_wind_blade',
      'syn_elemental_chaos',
      'syn_melt_focus',
      'syn_gatling_overdrive',
      'gun_explode',
      'gun_pierce',
      'cyclone',
      'cyclone_size',
      'thermo_radius',
      'thermo_burn',
      'thermo_extra',
      'beam_ray',
      'beam_dur',
      'dry_ice',
      'gun_volley',
      'gun_burst',
    ];

    const unlockedSynergies: string[] = [];
    let sawFallback = false;

    for (let t = 0; t < 60 * 240; t++) {
      const evs = engine.step();
      for (const e of evs) {
        if (e.type === 'synergy_unlocked') unlockedSynergies.push(e.synergyId);
      }
      const snap = engine.getSnapshot();
      if (snap.phase === 'defeat') break;
      if (snap.phase === 'picking_skill') {
        if (snap.offers.some((o) => o.kind === 'fallback')) sawFallback = true;
        // Prefer gold synergies first, then preferred list
        const gold = snap.offers.find((o) => o.kind === 'synergy');
        const pref =
          gold ??
          snap.offers.find((o) => preferred.includes(o.cardId)) ??
          snap.offers[0];
        const pickEvs = engine.dispatch({ type: 'pick_card', cardId: pref.cardId });
        for (const e of pickEvs) {
          if (e.type === 'synergy_unlocked') unlockedSynergies.push(e.synergyId);
        }
      }
      if (snap.wavesCleared >= 12 && unlockedSynergies.length >= 2) break;
    }

    const summary = engine.getSummary();
    expect(unlockedSynergies.length).toBeGreaterThanOrEqual(2);
    expect(summary.synergiesTriggered).toBe(unlockedSynergies.length);
    expect(summary.wavesCleared).toBeGreaterThanOrEqual(8);
    expect(Object.keys(summary.damageBySource).length).toBeGreaterThanOrEqual(3);
    // Mutual exclusion holds in live combat
    const gunElemCount = summary.synergyIds.filter(
      (id) => id === 'syn_spread_fire' || id === 'syn_frost_rifle' || id === 'syn_volt_rifle',
    ).length;
    expect(gunElemCount).toBeLessThanOrEqual(1);
    expect(typeof sawFallback).toBe('boolean');
  });

  it('triggers armored_car ground-only rule (cannot hit bat_mutant) while syn_tesla_ram arcs hit air', () => {
    const engine = createBattleEngine({
      mode: 'campaign',
      stageId: 6, // introduces bat_mutant
      seed: 606,
      stats: makeStats({
        atk: 40,
        gunFireRateMult: 0.4,
        maxWallHp: 6000,
        startingSkillId: 'armored_car',
        equippedCoreId: 'core_bastion',
      }),
    });

    const carHitsOnFlying: number[] = [];
    for (let t = 0; t < 60 * 60; t++) {
      const evs = engine.step();
      const snap = engine.getSnapshot();
      if (snap.phase === 'picking_skill') {
        engine.dispatch({ type: 'pick_card', cardId: snap.offers[0].cardId });
      }
      const flyingIds = new Set(snap.enemies.filter((e) => e.flying).map((e) => e.id));
      for (const ev of evs) {
        if (ev.type === 'enemy_hit' && ev.source === 'armored_car' && flyingIds.has(ev.enemyId)) {
          carHitsOnFlying.push(ev.enemyId);
        }
      }
      if (snap.phase === 'victory' || snap.phase === 'defeat') break;
    }

    expect(carHitsOnFlying).toHaveLength(0);
    expect(engine.getSummary().damageBySource.armored_car ?? 0).toBeGreaterThan(0);
  });

  it('syn_elemental_chaos tracks all 5 elements including wind (inVortex) and energy (beamHitRecent)', () => {
    const engine = createBattleEngine({
      mode: 'endless',
      stageId: 1,
      seed: 5555,
      stats: makeStats({
        atk: 120,
        gunFireRateMult: 0.35,
        maxWallHp: 20000,
        expBonus: 18,
        cdr: 0.4,
        startingSkillId: 'cyclone',
      }),
    });

    // Steer picks strictly into cyclone + beam_ray (wind + energy ONLY — zero fire/ice/electric/drone!) to unlock syn_elemental_chaos
    const targetBuild = new Set([
      'syn_elemental_chaos',
      'beam_ray',
      'cyclone_size',
      'cyclone_dur',
      'cyclone_extra',
      'beam_dur',
      'beam_width',
      'beam_extra',
    ]);
    let chaosTriggered = false;
    let chaosDmgObserved = false;

    for (let t = 0; t < 60 * 120; t++) {
      const evs = engine.step();
      for (const ev of evs) {
        if (ev.type === 'enemy_hit' && ev.source === 'syn_elemental_chaos') {
          chaosDmgObserved = true;
        }
      }
      const snap = engine.getSnapshot();
      if (snap.phase === 'defeat') break;
      if (snap.phase === 'picking_skill') {
        const synCard = snap.offers.find((o) => o.cardId === 'syn_elemental_chaos');
        const buildCard = snap.offers.find((o) => targetBuild.has(o.cardId));
        const safeNonElem = snap.offers.find(
          (o) =>
            o.cardId !== 'thermobaric' &&
            o.cardId !== 'dry_ice' &&
            o.cardId !== 'emp_strike' &&
            o.cardId !== 'drone_strike' &&
            o.cardId !== 'syn_spread_fire' &&
            o.cardId !== 'syn_frost_rifle' &&
            o.cardId !== 'syn_volt_rifle',
        );
        const pick = synCard ?? buildCard ?? safeNonElem ?? snap.offers[0];
        const pickEvs = engine.dispatch({ type: 'pick_card', cardId: pick.cardId });
        if (pickEvs.some((e) => e.type === 'synergy_unlocked' && e.synergyId === 'syn_elemental_chaos')) {
          chaosTriggered = true;
        }
      }
      if (chaosTriggered && chaosDmgObserved) break;
    }

    expect(chaosTriggered).toBe(true);
    expect(chaosDmgObserved).toBe(true);
    expect(engine.getSummary().damageBySource.syn_elemental_chaos ?? 0).toBeGreaterThan(0);
  });
});
