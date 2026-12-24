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
  CORES,
  EQUIP_SLOTS,
  FALLBACK_CARDS,
  GEM_AFFIXES,
  GEM_RARITIES,
  GUN_SKINS,
  GUN_UPGRADES,
  GUN_UPGRADE_MAP,
  MONSTERS,
  MONSTER_MAP,
  SKILL_UPGRADES,
  SKILL_UPGRADE_MAP,
  STAGES,
  SYNERGIES,
  equipUnlockedSockets,
  expNeed,
  getEligibleAffixes,
  waveCount,
} from '../src/data';
import { createInitialProfile, deriveCombatStats, computeCombatPower } from '../src/meta';

describe('C1 static data integrity & contract validation', () => {
  it('matches all spec v0.2.0 cardinalities', () => {
    expect(ACTIVE_SKILLS).toHaveLength(7);
    expect(SKILL_UPGRADES).toHaveLength(28);
    expect(GUN_UPGRADES).toHaveLength(8);
    expect(FALLBACK_CARDS).toHaveLength(3);
    expect(SYNERGIES).toHaveLength(24);
    expect(MONSTERS).toHaveLength(10);
    expect(BOSSES).toHaveLength(4);
    expect(CHAPTERS).toHaveLength(4);
    expect(STAGES).toHaveLength(20);
    expect(EQUIP_SLOTS).toHaveLength(6);
    expect(GEM_AFFIXES).toHaveLength(25);
    expect(CORES).toHaveLength(4);
    expect(GUN_SKINS).toHaveLength(4);
    expect(ACHIEVEMENTS).toHaveLength(12);
  });

  it('has valid synergy prerequisites, 3 mutually exclusive gun element synergies, and 4 upgrades per skill', () => {
    const countBySkill = new Map<string, number>();
    for (const u of SKILL_UPGRADES) {
      expect(ACTIVE_SKILL_MAP[u.skillId]).toBeDefined();
      countBySkill.set(u.skillId, (countBySkill.get(u.skillId) ?? 0) + 1);
    }
    for (const s of ACTIVE_SKILLS) {
      expect(countBySkill.get(s.id)).toBe(4);
    }

    const gunElemSyns = SYNERGIES.filter((s) => s.exclusiveGroup === 'gun_element');
    expect(gunElemSyns.map((s) => s.id).sort()).toEqual([
      'syn_frost_rifle',
      'syn_spread_fire',
      'syn_volt_rifle',
    ]);

    for (const syn of SYNERGIES) {
      if (syn.anyTwoElementRank3) {
        expect(syn.id).toBe('syn_elemental_chaos');
        continue;
      }
      expect(syn.prereqs.length).toBe(2);
      for (const p of syn.prereqs) {
        const valid =
          p in ACTIVE_SKILL_MAP || p in GUN_UPGRADE_MAP || p in SKILL_UPGRADE_MAP;
        expect(valid).toBe(true);
      }
    }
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

  it('derives exact level-1 baseline stats and enforces crit/CDR caps and per-slot affix uniqueness', () => {
    const fresh = createInitialProfile(1700000000000, '2026-12-24');
    const baseStats = deriveCombatStats(fresh);
    expect(baseStats.atk).toBe(BASE_STATS.ATK);
    expect(baseStats.maxWallHp).toBe(BASE_STATS.WALL_HP);
    expect(baseStats.critRate).toBeCloseTo(0.05, 6);
    expect(baseStats.critDmg).toBeCloseTo(1.5, 6);
    expect(baseStats.cdr).toBe(0);
    expect(baseStats.gunStartMaxHits).toBe(1);
    expect(baseStats.gunStartVolley).toBe(0);
    expect(baseStats.startingSkillId).toBeNull();
    expect(computeCombatPower(baseStats)).toBeGreaterThan(0);

    // Duplicate affix in same slot must be ignored, while ordnance_dmg applies to both physical & ordnance
    fresh.gems = [
      { uid: 'g1', slot: 'helmet', rarity: 'mythic', affixId: 'ordnance_dmg', value: 42, locked: false },
      { uid: 'g2', slot: 'helmet', rarity: 'mythic', affixId: 'ordnance_dmg', value: 42, locked: false },
      { uid: 'g3', slot: 'helmet', rarity: 'mythic', affixId: 'cd_reduce', value: 90, locked: false },
      { uid: 'g4', slot: 'helmet', rarity: 'mythic', affixId: 'crit_rate', value: 120, locked: false },
    ];
    fresh.equipment.helmet.sockets = ['g1', 'g2', 'g3', 'g4', null];
    const capped = deriveCombatStats(fresh);
    expect(capped.elementDmg.physical).toBeCloseTo(0.42, 6);
    expect(capped.elementDmg.ordnance).toBeCloseTo(0.42, 6);
    expect(capped.cdr).toBe(BASE_STATS.MAX_CDR);
    expect(capped.critRate).toBe(BASE_STATS.MAX_CRIT_RATE);
  });
});
