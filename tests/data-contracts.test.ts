import { describe, expect, it } from 'vitest';
import {
  ACHIEVEMENTS,
  ACTIVE_SKILLS,
  ACTIVE_SKILL_MAP,
  BASE_STATS,
  BOSSES,
  BOSS_MAP,
  CHAPTERS,
  CHEST_CONFIGS,
  COMBAT_ZONES,
  CORES,
  CORE_MAP,
  DRAW_WEIGHTS_V2,
  ENTRANCE_STRIDE,
  EQUIP_SLOTS,
  FALLBACK_CARDS,
  GEM_AFFIXES,
  GEM_AFFIX_MAP,
  GEM_RARITIES,
  GUN_SKINS,
  GUN_UPGRADES,
  GUN_UPGRADE_MAP,
  MONSTERS,
  MONSTER_MAP,
  RESERVED_V04_SKILLS,
  RESERVED_V04_SKILL_MAP,
  SKILL_MECHANICS_REGISTRY,
  SKILL_UPGRADES,
  SKILL_UPGRADE_MAP,
  STAGES,
  SYNERGIES,
  computeCarTriggerY,
  computeEffectiveTriggerY,
  computeGunRangeBonusPx,
  computeGunTriggerY,
  computeSkillTriggerY,
  equipUnlockedSockets,
  expNeed,
  getEligibleAffixes,
  waveCount,
} from '../src/data';
import { createInitialProfile, deriveCombatStats, computeCombatPower } from '../src/meta';

const FORBIDDEN_PLAYER_JARGON_RE = /px|ATK|CDR|MaxHP|DPS|gunMult|T0|落盘|triggerY/i;

describe('M6-A static data integrity & v0.3.1 contract validation', () => {
  it('matches all v0.3.1 cardinalities (42 tree cards = 7 T1 + 21 T2 + 14 T3, 9 gun, 24 synergies, 27 gem affixes)', () => {
    expect(ACTIVE_SKILLS).toHaveLength(7);
    expect(SKILL_UPGRADES).toHaveLength(35);
    expect(ACTIVE_SKILLS.length + SKILL_UPGRADES.length).toBe(42);
    expect(GUN_UPGRADES).toHaveLength(9);
    expect(FALLBACK_CARDS).toHaveLength(3);
    expect(SYNERGIES).toHaveLength(24);
    expect(MONSTERS).toHaveLength(10);
    expect(BOSSES).toHaveLength(4);
    expect(CHAPTERS).toHaveLength(4);
    expect(STAGES).toHaveLength(20);
    expect(EQUIP_SLOTS).toHaveLength(6);
    expect(GEM_AFFIXES).toHaveLength(27);
    expect(CORES).toHaveLength(4);
    expect(GUN_SKINS).toHaveLength(4);
    expect(ACHIEVEMENTS).toHaveLength(12);
    expect(RESERVED_V04_SKILLS).toHaveLength(3);
  });

  it('enforces COMBAT_ZONES monotonic depth invariants and pure triggerY range formulas', () => {
    expect(COMBAT_ZONES.ARENA_WIDTH).toBe(540);
    expect(COMBAT_ZONES.ARENA_HEIGHT).toBe(960);
    expect(COMBAT_ZONES.WALL_Y).toBe(770);
    expect(COMBAT_ZONES.TURRET_X).toBe(270);
    expect(COMBAT_ZONES.TURRET_Y).toBe(818);
    expect(COMBAT_ZONES.HUD_SAFE_TOP_Y).toBe(95);
    expect(COMBAT_ZONES.PROJECTILE_HIT_MIN_Y).toBe(100);
    expect(COMBAT_ZONES.KNOCKBACK_MIN_Y).toBe(105);
    expect(COMBAT_ZONES.GLOBAL_MIN_TRIGGER_Y).toBe(110);
    expect(COMBAT_ZONES.ENTRANCE_STRIDE_END_Y).toBe(140);
    expect(COMBAT_ZONES.SNIPER_ZONE_TOP_Y).toBe(155);
    expect(COMBAT_ZONES.GUN_BASE_TRIGGER_Y).toBe(260);
    expect(COMBAT_ZONES.SPITTER_STOP_Y).toBe(340);
    expect(COMBAT_ZONES.CAR_BOSS_TRIGGER_Y).toBe(380);
    expect(COMBAT_ZONES.CLOSE_RANGE_PX).toBe(320);
    expect(COMBAT_ZONES.CLOSE_RANGE_Y).toBe(450);
    expect(COMBAT_ZONES.CAR_BASE_TRIGGER_Y).toBe(430);
    expect(COMBAT_ZONES.LAVA_ORB_INTERCEPT_Y).toBe(480);
    expect(COMBAT_ZONES.LAVA_ORB_AUTO_INTERCEPT_Y).toBe(480);
    expect(COMBAT_ZONES.LAVA_ORB_CRITICAL_Y).toBe(540);
    expect(COMBAT_ZONES.DANGER_ZONE_TOP_Y).toBe(620);
    expect(COMBAT_ZONES.BOMBER_EXPLODE_Y).toBe(705);
    expect(COMBAT_ZONES.CAR_PLOW_SPEED_PX_S).toBe(190);
    expect(COMBAT_ZONES.CAR_PLOW_MIN_SPEED_PX_S).toBe(123.5);
    expect(COMBAT_ZONES.CAR_BRAKE_Y).toBe(180);
    expect(COMBAT_ZONES.CYCLONE_HUNT_SPEED_PX_S).toBe(68);
    expect(COMBAT_ZONES.CYCLONE_HOLD_SPEED_PX_S).toBe(24);
    expect(COMBAT_ZONES.BEAM_MAX_DIST).toBe(780);
    expect(COMBAT_ZONES.CORE_AFFINITY_WEIGHT_MULT).toBe(1.45);
    expect(ENTRANCE_STRIDE.normalSpeedMult).toBe(1.45);
    expect(ENTRANCE_STRIDE.bossSpeedMult).toBe(1.8);
    expect(ENTRANCE_STRIDE.endY).toBe(140);
    expect(ENTRANCE_STRIDE.vanguardCount).toBe(2);
    expect(ENTRANCE_STRIDE.vanguardMinY).toBe(120);
    expect(ENTRANCE_STRIDE.vanguardMaxY).toBe(134);

    // Monotonic depth ordering from top HUD to turret
    // Note: CAR_BASE_TRIGGER_Y (430, rolled back from 460 per 04 §4 idleRatio > 60%) sits between CAR_BOSS_TRIGGER_Y (380) and CLOSE_RANGE_Y (450)
    const orderedYs = [
      COMBAT_ZONES.HUD_SAFE_TOP_Y,
      COMBAT_ZONES.PROJECTILE_HIT_MIN_Y,
      COMBAT_ZONES.KNOCKBACK_MIN_Y,
      COMBAT_ZONES.GLOBAL_MIN_TRIGGER_Y,
      COMBAT_ZONES.ENTRANCE_STRIDE_END_Y,
      COMBAT_ZONES.SNIPER_ZONE_TOP_Y,
      COMBAT_ZONES.GUN_BASE_TRIGGER_Y,
      COMBAT_ZONES.SPITTER_STOP_Y,
      COMBAT_ZONES.CAR_BOSS_TRIGGER_Y,
      COMBAT_ZONES.CAR_BASE_TRIGGER_Y,
      COMBAT_ZONES.CLOSE_RANGE_Y,
      COMBAT_ZONES.LAVA_ORB_AUTO_INTERCEPT_Y,
      COMBAT_ZONES.LAVA_ORB_CRITICAL_Y,
      COMBAT_ZONES.DANGER_ZONE_TOP_Y,
      COMBAT_ZONES.BOMBER_EXPLODE_Y,
      COMBAT_ZONES.WALL_Y,
      COMBAT_ZONES.TURRET_Y,
      COMBAT_ZONES.ARENA_HEIGHT,
    ];
    for (let i = 1; i < orderedYs.length; i++) {
      expect(orderedYs[i]).toBeGreaterThan(orderedYs[i - 1]);
    }

    // Pure triggerY formula checks (01 §3.2)
    expect(computeEffectiveTriggerY(260, 0)).toBe(260);
    expect(computeEffectiveTriggerY(260, 500)).toBe(110);
    expect(computeEffectiveTriggerY(260, -50)).toBe(260);

    expect(computeGunRangeBonusPx(0, 0)).toBe(0);
    expect(computeGunRangeBonusPx(1, 0)).toBe(61);
    expect(computeGunRangeBonusPx(2, 0)).toBe(122);
    expect(computeGunRangeBonusPx(0, 0.25)).toBe(128);
    expect(computeGunRangeBonusPx(2, 0.25)).toBe(150);

    expect(computeGunTriggerY(0, 0)).toBe(260);
    expect(computeGunTriggerY(1, 0)).toBe(199);
    expect(computeGunTriggerY(2, 0)).toBe(138);
    expect(computeGunTriggerY(0, 0.25)).toBe(132);
    expect(computeGunTriggerY(1, 0.25)).toBe(110);

    // Skill trigger expansion clamped at <= 110 and minAllowedY
    expect(computeSkillTriggerY(220, 110, 110)).toBe(110);
    expect(computeSkillTriggerY(220, 999, 110)).toBe(110);
    expect(computeSkillTriggerY(195, 110, 115)).toBe(115);

    // Armored car trigger line: base 430 (04 §4 rollback) / boss 380 / bastion -40 / patrol -120/stack / floor 260
    expect(computeCarTriggerY()).toBe(430);
    expect(computeCarTriggerY({ isBoss: true })).toBe(380);
    expect(computeCarTriggerY({ hasCoreBastion: true })).toBe(390);
    expect(computeCarTriggerY({ patrolStacks: 1 })).toBe(310); // covers spitter@340
    expect(computeCarTriggerY({ patrolStacks: 2 })).toBe(260); // clamped at 260
    expect(computeCarTriggerY({ isBoss: true, patrolStacks: 1 })).toBe(260);
    expect(
      computeCarTriggerY({
        patrolStacks: 2,
        hasCoreBastion: true,
        skillTriggerExpandPx: 110,
      }),
    ).toBe(260);
  });

  it('validates SKILL_MECHANICS_REGISTRY and RESERVED_V04_SKILLS against 02 §3–4', () => {
    for (const skill of ACTIVE_SKILLS) {
      const spec = SKILL_MECHANICS_REGISTRY[skill.id];
      expect(spec).toBeDefined();
      expect(spec.status).toBe('active_v03');
      expect(spec.element).toBe(skill.element);
      expect(spec.canHitAir).toBe(skill.canHitAir);
      expect(spec.baseTriggerY).toBe(skill.baseTriggerY);
      expect(spec.minTriggerY).toBe(skill.minTriggerY);
      expect(spec.targetMode).toBe(skill.targetMode);
      expect(spec.baseCooldownSec).toBe(skill.baseCooldownSec);
      expect(spec.baseMult).toBe(skill.baseMult);
      expect(spec.highFreqProcMult).toBe(skill.highFreqProcMult);
      expect(spec.minTriggerY).toBeGreaterThanOrEqual(COMBAT_ZONES.GLOBAL_MIN_TRIGGER_Y);
      expect(spec.minTriggerY).toBeLessThanOrEqual(spec.baseTriggerY);

      // Every air-capable active skill covers spitter@340 and lava_orb@480 with zero dead zone
      if (spec.canHitAir) {
        expect(spec.baseTriggerY).toBeLessThanOrEqual(COMBAT_ZONES.SPITTER_STOP_Y);
        expect(spec.baseTriggerY).toBeLessThanOrEqual(COMBAT_ZONES.LAVA_ORB_AUTO_INTERCEPT_Y);
      }
    }

    // Stratified Z2 depth ladder: all 6 non-car active skills sit strictly in [SNIPER_ZONE_TOP_Y, GUN_BASE_TRIGGER_Y)
    const nonCarSkills = ACTIVE_SKILLS.filter((s) => s.id !== 'armored_car');
    expect(nonCarSkills).toHaveLength(6);
    for (const s of nonCarSkills) {
      expect(s.baseTriggerY).toBeGreaterThanOrEqual(COMBAT_ZONES.SNIPER_ZONE_TOP_Y);
      expect(s.baseTriggerY).toBeLessThan(COMBAT_ZONES.GUN_BASE_TRIGGER_Y);
    }
    const skillDepthLadder = [
      ACTIVE_SKILL_MAP.emp_strike.baseTriggerY,
      ACTIVE_SKILL_MAP.drone_strike.baseTriggerY,
      ACTIVE_SKILL_MAP.thermobaric.baseTriggerY,
      ACTIVE_SKILL_MAP.cyclone.baseTriggerY,
      ACTIVE_SKILL_MAP.beam_ray.baseTriggerY,
      ACTIVE_SKILL_MAP.dry_ice.baseTriggerY,
      COMBAT_ZONES.GUN_BASE_TRIGGER_Y,
      COMBAT_ZONES.CAR_BOSS_TRIGGER_Y,
      COMBAT_ZONES.CAR_BASE_TRIGGER_Y,
    ];
    for (let i = 1; i < skillDepthLadder.length; i++) {
      expect(skillDepthLadder[i]).toBeGreaterThan(skillDepthLadder[i - 1]);
    }

    // Reserved v0.4 skills
    expect(RESERVED_V04_SKILLS.map((s) => s.id)).toEqual([
      'fuel_bomb',
      'frost_beacon',
      'arc_orb',
    ]);
    for (const res of RESERVED_V04_SKILLS) {
      expect(res.status).toBe('reserved_v04');
      expect(RESERVED_V04_SKILL_MAP[res.id]).toBe(res);
      expect(res.minTriggerY).toBeGreaterThanOrEqual(COMBAT_ZONES.GLOBAL_MIN_TRIGGER_Y);
      expect(res.minTriggerY).toBeLessThanOrEqual(res.baseTriggerY);
      expect(SKILL_UPGRADE_MAP[res.v03PreviewUpgradeId]).toBeDefined();
      expect(SKILL_UPGRADE_MAP[res.v03PreviewUpgradeId].tier).toBe(3);
    }
  });

  it('validates 42-card skill tree (1 T1 + 3 T2 + 2 amber exclusive T3 per skill) and 9 gun upgrades', () => {
    // 8 deprecated pure-damage/legacy IDs must be completely gone
    const deprecatedIds = [
      'thermo_dmg',
      'ice_dmg',
      'emp_dmg',
      'beam_dmg',
      'cyclone_dmg',
      'car_dmg',
      'car_cd',
      'drone_dmg',
    ];
    for (const id of deprecatedIds) {
      expect(id in SKILL_UPGRADE_MAP).toBe(false);
    }

    // #9 gun_range present with exact spec properties (03 §3.1)
    expect(GUN_UPGRADE_MAP.gun_range).toBeDefined();
    expect(GUN_UPGRADE_MAP.gun_range.rarity).toBe('blue');
    expect(GUN_UPGRADE_MAP.gun_range.maxStacks).toBe(2);

    // Every active skill has 1 T1 + 3 T2 + 2 mutually exclusive amber T3
    for (const skill of ACTIVE_SKILLS) {
      expect(skill.tier).toBe(1);
      expect(skill.rarity).toBe('blue');
      expect(skill.maxStacks).toBe(1);

      const ups = SKILL_UPGRADES.filter((u) => u.skillId === skill.id);
      expect(ups).toHaveLength(5);

      const t2 = ups.filter((u) => u.tier === 2);
      const t3 = ups.filter((u) => u.tier === 3);
      expect(t2).toHaveLength(3);
      expect(t3).toHaveLength(2);

      for (const node of t2) {
        expect(['blue', 'purple']).toContain(node.rarity);
        expect(node.prereqUpgradeId).toBeUndefined();
        expect(node.exclusiveGroup).toBeUndefined();
        expect(node.maxStacks).toBeGreaterThanOrEqual(1);
      }

      const expectedGroup = `${skill.id}_branch`;
      const t3Prereqs = new Set<string>();
      for (const branch of t3) {
        expect(branch.rarity).toBe('amber');
        expect(branch.maxStacks).toBe(1);
        expect(branch.exclusiveGroup).toBe(expectedGroup);
        expect(branch.prereqUpgradeId).toBeDefined();
        const prereq = SKILL_UPGRADE_MAP[branch.prereqUpgradeId!];
        expect(prereq).toBeDefined();
        expect(prereq.skillId).toBe(skill.id);
        expect(prereq.tier).toBe(2);
        t3Prereqs.add(branch.prereqUpgradeId!);
      }
      // Two T3 branches must hang off two distinct T2 prerequisites
      expect(t3Prereqs.size).toBe(2);
    }

    expect(DRAW_WEIGHTS_V2.coreAffinityMult).toBe(COMBAT_ZONES.CORE_AFFINITY_WEIGHT_MULT);
    expect(BASE_STATS.SKILL_RANK_DAMAGE_STEP).toBe(0.16);
  });

  it('validates all 24 golden synergies have zero broken links and zero T3/exclusive deadlocks', () => {
    const gunElemSyns = SYNERGIES.filter((s) => s.exclusiveGroup === 'gun_element');
    expect(gunElemSyns.map((s) => s.id).sort()).toEqual([
      'syn_frost_rifle',
      'syn_spread_fire',
      'syn_volt_rifle',
    ]);

    for (const syn of SYNERGIES) {
      if (syn.anyTwoElementRank3) {
        expect(syn.id).toBe('syn_elemental_chaos');
        expect(syn.prereqs).toHaveLength(0);
        continue;
      }
      expect(syn.prereqs).toHaveLength(2);
      const seenExclusiveGroups = new Set<string>();
      for (const p of syn.prereqs) {
        const valid =
          p in ACTIVE_SKILL_MAP || p in GUN_UPGRADE_MAP || p in SKILL_UPGRADE_MAP;
        expect(valid).toBe(true);

        if (p in SKILL_UPGRADE_MAP) {
          const up = SKILL_UPGRADE_MAP[p as keyof typeof SKILL_UPGRADE_MAP];
          // Zero-deadlock invariant (03 §3.2): no golden synergy may depend on a T3 or exclusive branch
          expect(up.tier).toBe(2);
          expect(up.exclusiveGroup).toBeUndefined();
          if (up.exclusiveGroup) {
            expect(seenExclusiveGroups.has(up.exclusiveGroup)).toBe(false);
            seenExclusiveGroups.add(up.exclusiveGroup);
          }
        }
      }
    }
  });

  it('validates 27 gem affixes (including 2 single-slot non-T0 affixes) and 4 core affinities', () => {
    const gunRangeAffix = GEM_AFFIX_MAP.gun_range_pct;
    expect(gunRangeAffix).toBeDefined();
    expect(gunRangeAffix.slots).toEqual(['weapon']);
    expect(gunRangeAffix.isT0).toBe(false);
    expect(gunRangeAffix.unit).toBe('percent');
    expect(gunRangeAffix.values).toEqual({
      common: 6,
      rare: 10,
      epic: 14,
      legendary: 19,
      mythic: 25,
    });

    const triggerExpandAffix = GEM_AFFIX_MAP.trigger_zone_expand;
    expect(triggerExpandAffix).toBeDefined();
    expect(triggerExpandAffix.slots).toEqual(['boots']);
    expect(triggerExpandAffix.isT0).toBe(false);
    expect(triggerExpandAffix.unit).toBe('flat');
    expect(triggerExpandAffix.values).toEqual({
      common: 20,
      rare: 35,
      epic: 55,
      legendary: 80,
      mythic: 110,
    });

    for (const core of CORES) {
      expect(core.affinityWeightMult).toBe(COMBAT_ZONES.CORE_AFFINITY_WEIGHT_MULT);
      expect(ACTIVE_SKILL_MAP[core.startingSkillId]).toBeDefined();
    }
    expect(CORE_MAP.core_thermo.thermoFlightTimeMult).toBe(0.85);
    expect(CORE_MAP.core_cryo.dryIceRangeBonusPx).toBe(60);
    expect(CORE_MAP.core_emp.empTelegraphSec).toBe(0.12);
    expect(CORE_MAP.core_bastion.carTriggerBonusPx).toBe(40);
    expect(CORE_MAP.core_bastion.carPlowDmgBonusPct).toBe(0.15);
  });

  it('contains ZERO developer jargon in all player-facing Chinese names and descriptions', () => {
    const playerTexts: Array<{ source: string; text: string }> = [
      ...ACTIVE_SKILLS.flatMap((s) => [
        { source: `ACTIVE_SKILLS.${s.id}.name`, text: s.name },
        { source: `ACTIVE_SKILLS.${s.id}.description`, text: s.description },
      ]),
      ...SKILL_UPGRADES.flatMap((u) => [
        { source: `SKILL_UPGRADES.${u.id}.name`, text: u.name },
        { source: `SKILL_UPGRADES.${u.id}.description`, text: u.description },
      ]),
      ...GUN_UPGRADES.flatMap((g) => [
        { source: `GUN_UPGRADES.${g.id}.name`, text: g.name },
        { source: `GUN_UPGRADES.${g.id}.description`, text: g.description },
      ]),
      ...FALLBACK_CARDS.flatMap((f) => [
        { source: `FALLBACK_CARDS.${f.id}.name`, text: f.name },
        { source: `FALLBACK_CARDS.${f.id}.description`, text: f.description },
      ]),
      ...SYNERGIES.flatMap((s) => [
        { source: `SYNERGIES.${s.id}.name`, text: s.name },
        { source: `SYNERGIES.${s.id}.description`, text: s.description },
      ]),
      ...CORES.flatMap((c) => [
        { source: `CORES.${c.id}.name`, text: c.name },
        { source: `CORES.${c.id}.description`, text: c.description },
      ]),
      ...GUN_SKINS.flatMap((s) => [
        { source: `GUN_SKINS.${s.id}.name`, text: s.name },
        { source: `GUN_SKINS.${s.id}.description`, text: s.description },
      ]),
      ...GEM_AFFIXES.flatMap((a) => [
        { source: `GEM_AFFIXES.${a.id}.label`, text: a.label },
        { source: `GEM_AFFIXES.${a.id}.description`, text: a.description },
      ]),
      ...ACHIEVEMENTS.flatMap((a) => [
        { source: `ACHIEVEMENTS.${a.id}.name`, text: a.name },
        { source: `ACHIEVEMENTS.${a.id}.description`, text: a.description },
      ]),
      ...RESERVED_V04_SKILLS.flatMap((r) => [
        { source: `RESERVED_V04_SKILLS.${r.id}.name`, text: r.name },
        { source: `RESERVED_V04_SKILLS.${r.id}.description`, text: r.description },
      ]),
    ];

    const violations = playerTexts.filter((entry) => FORBIDDEN_PLAYER_JARGON_RE.test(entry.text));
    expect(violations).toEqual([]);
  });

  it('matches balance-v1 expNeed milestones and stage references', () => {
    let sumTo9 = 0;
    for (let lv = 1; lv <= 8; lv++) sumTo9 += expNeed(lv);
    expect(sumTo9).toBe(2376);

    let sumTo12 = 0;
    for (let lv = 1; lv <= 11; lv++) sumTo12 += expNeed(lv);
    expect(sumTo12).toBe(4983);

    let totalFirstClearBp = 0;
    for (let i = 0; i < STAGES.length; i++) {
      const st = STAGES[i];
      expect(st.id).toBe(i + 1);
      totalFirstClearBp += st.firstClearReward.blueprints;
      if (st.bossId) {
        expect(BOSS_MAP[st.bossId]).toBeDefined();
      }
      for (const entry of st.monsterPool) {
        expect(MONSTER_MAP[entry.id]).toBeDefined();
        expect(entry.weight).toBeGreaterThan(0);
      }
      expect(waveCount(st.id, 1, st.totalWaves)).toBeGreaterThan(0);
    }
    expect(totalFirstClearBp).toBe(830);
  });

  it('has valid chest probabilities summing to 1 and T0 affixes available per slot at legendary/mythic', () => {
    for (const chest of Object.values(CHEST_CONFIGS)) {
      const total = GEM_RARITIES.reduce((acc, r) => acc + chest.rates[r], 0);
      expect(total).toBeCloseTo(1.0, 6);
    }

    for (const slot of EQUIP_SLOTS) {
      for (const rarity of ['legendary', 'mythic'] as const) {
        const t0Pool = getEligibleAffixes(slot, rarity, { onlyT0: true });
        expect(t0Pool.length).toBeGreaterThanOrEqual(2);
      }
    }

    expect(equipUnlockedSockets(1)).toBe(2);
    expect(equipUnlockedSockets(5)).toBe(3);
    expect(equipUnlockedSockets(15)).toBe(4);
    expect(equipUnlockedSockets(30)).toBe(5);
  });

  it('derives exact level-1 baseline stats and enforces caps, per-slot uniqueness, and v0.3.1 range gems', () => {
    const fresh = createInitialProfile(1700000000000, '2026-12-24');
    const baseStats = deriveCombatStats(fresh);
    expect(baseStats.atk).toBe(BASE_STATS.ATK);
    expect(baseStats.maxWallHp).toBe(BASE_STATS.WALL_HP);
    expect(baseStats.critRate).toBeCloseTo(0.05, 6);
    expect(baseStats.critDmg).toBeCloseTo(1.5, 6);
    expect(baseStats.cdr).toBe(0);
    expect(baseStats.gunStartMaxHits).toBe(1);
    expect(baseStats.gunStartVolley).toBe(0);
    expect(baseStats.gunRangeBonusPct).toBe(0);
    expect(baseStats.skillTriggerExpandPx).toBe(0);
    expect(baseStats.startingSkillId).toBeNull();
    expect(computeCombatPower(baseStats)).toBeGreaterThan(0);

    // Duplicate affix in same slot must be ignored, while ordnance_dmg applies to both physical & ordnance
    fresh.gems = [
      { uid: 'g1', slot: 'helmet', rarity: 'mythic', affixId: 'ordnance_dmg', value: 42, locked: false },
      { uid: 'g2', slot: 'helmet', rarity: 'mythic', affixId: 'ordnance_dmg', value: 42, locked: false },
      { uid: 'g3', slot: 'helmet', rarity: 'mythic', affixId: 'cd_reduce', value: 90, locked: false },
      { uid: 'g4', slot: 'helmet', rarity: 'mythic', affixId: 'crit_rate', value: 120, locked: false },
      { uid: 'g5', slot: 'weapon', rarity: 'mythic', affixId: 'gun_range_pct', value: 25, locked: false },
      { uid: 'g6', slot: 'boots', rarity: 'mythic', affixId: 'trigger_zone_expand', value: 110, locked: false },
    ];
    fresh.equipment.helmet.sockets = ['g1', 'g2', 'g3', 'g4', null];
    fresh.equipment.weapon.sockets = ['g5', null, null, null, null];
    fresh.equipment.boots.sockets = ['g6', null, null, null, null];
    const capped = deriveCombatStats(fresh);
    expect(capped.elementDmg.physical).toBeCloseTo(0.42, 6);
    expect(capped.elementDmg.ordnance).toBeCloseTo(0.42, 6);
    expect(capped.cdr).toBe(BASE_STATS.MAX_CDR);
    expect(capped.critRate).toBe(BASE_STATS.MAX_CRIT_RATE);
    expect(capped.gunRangeBonusPct).toBeCloseTo(0.25, 6);
    expect(capped.skillTriggerExpandPx).toBe(110);
  });
});
