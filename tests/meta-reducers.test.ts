import { describe, expect, it, vi } from 'vitest';
import {
  CHEST_CONFIGS,
  COMBAT_ZONES,
  DATA_SCHEMA_VERSION,
  GEM_AFFIX_MAP,
  GEM_RARITY_MAP,
  MAX_EQUIP_LEVEL,
  MAX_WALL_LEVEL,
  RADIANT_DIAMOND_SINGLE,
  RADIANT_DIAMOND_TEN,
  RADIANT_MYTHIC_PITY,
  STAGE_MAP,
  WASH_PITY_THRESHOLD,
  endlessRunRewards,
  equipUnlockedSockets,
  equipUpgradeCost,
  getEligibleAffixes,
  regularStageDrop,
  wallUpgradeCost,
  type AchievementId,
  type GemAffixId,
} from '../src/data';
import type { RunSummary } from '../src/engine/types';
import {
  DAILY_FREE_SWEEP_LIMIT,
  MAX_GEM_INVENTORY,
  applyBattleResult,
  createInitialProfile,
  decomposeGems,
  deriveCombatStats,
  equipCore,
  equipGem,
  equipSkin,
  evaluateAchievements,
  openChest,
  resolveGemWash,
  startGemWash,
  sweepStage,
  synthesizeGems,
  toggleGemLock,
  upgradeEquipment,
  upgradeWall,
  type GemInstance,
  type MetaReducerContext,
  type PlayerProfile,
} from '../src/meta';
import { LocalMetaGateway } from '../src/platform/metaGateway';
import type { LoadedProfile, ProfileStore } from '../src/platform/store';

function makeCtx(overrides?: Partial<MetaReducerContext>): MetaReducerContext {
  return {
    nowMs: 1_760_000_000_000,
    utcDate: '2026-12-24',
    rngSeed: 123456,
    ...overrides,
  };
}

function makeSummary(overrides?: Partial<RunSummary>): RunSummary {
  return {
    mode: 'campaign',
    stageId: 1,
    victory: true,
    stars: 3,
    wavesCleared: 6,
    kills: 68,
    peakDps: 420,
    wallHpRatio: 1,
    wallHpLostTotal: 0,
    synergiesTriggered: 0,
    synergyIds: [],
    bossKilled: false,
    levelReached: 7,
    durationSec: 110,
    damageBySource: { gun: 12000 },
    ...overrides,
  };
}

function makeGem(overrides?: Partial<GemInstance>): GemInstance {
  return {
    uid: 'gem_1',
    slot: 'weapon',
    rarity: 'epic',
    affixId: 'atk_flat',
    value: 45,
    locked: false,
    ...overrides,
  };
}

describe('C5 meta reducers: equipment, wall, and gem sockets', () => {
  it('upgrades equipment immutably, enforces costs and level-50 cap, and unlocks sockets at 1/5/15/30', () => {
    const base = createInitialProfile(1000, '2026-12-24');
    const costLv1 = equipUpgradeCost(1);
    const res = upgradeEquipment(base, 'weapon', 2000);

    expect(res.ok).toBe(true);
    expect(base.equipment.weapon.level).toBe(1); // original untouched
    expect(res.profile.equipment.weapon.level).toBe(2);
    expect(res.profile.updatedAt).toBe(2000);
    expect(res.profile.currencies.gold).toBe(base.currencies.gold - costLv1.gold);
    expect(res.profile.currencies.blueprints).toBe(base.currencies.blueprints - costLv1.blueprints);

    // Insufficient blueprints
    const lowBp: PlayerProfile = {
      ...res.profile,
      currencies: { ...res.profile.currencies, gold: 999_999, blueprints: 0 },
    };
    expect(upgradeEquipment(lowBp, 'weapon', 3000)).toMatchObject({
      ok: false,
      reason: 'insufficient_blueprints',
    });

    // Insufficient gold
    const lowGold: PlayerProfile = {
      ...res.profile,
      currencies: { ...res.profile.currencies, gold: 0, blueprints: 999 },
    };
    expect(upgradeEquipment(lowGold, 'weapon', 3000)).toMatchObject({
      ok: false,
      reason: 'insufficient_gold',
    });

    // Max level 50 cap
    const maxed: PlayerProfile = {
      ...base,
      currencies: { ...base.currencies, gold: 999_999, blueprints: 999_999 },
      equipment: {
        ...base.equipment,
        weapon: { ...base.equipment.weapon, level: MAX_EQUIP_LEVEL },
      },
    };
    expect(upgradeEquipment(maxed, 'weapon', 4000)).toMatchObject({
      ok: false,
      reason: 'max_level',
    });
    expect(equipUnlockedSockets(1)).toBe(2);
    expect(equipUnlockedSockets(5)).toBe(3);
    expect(equipUnlockedSockets(15)).toBe(4);
    expect(equipUnlockedSockets(30)).toBe(5);
  });

  it('upgrades wall fortification up to level 30 and rejects insufficient gold', () => {
    const base = createInitialProfile(1000, '2026-12-24');
    const cost1 = wallUpgradeCost(1);
    const up = upgradeWall(base, 2500);
    expect(up.ok).toBe(true);
    expect(up.profile.wallLevel).toBe(2);
    expect(up.profile.currencies.gold).toBe(base.currencies.gold - cost1);
    expect(deriveCombatStats(up.profile).maxWallHp).toBe(1120);

    const broke: PlayerProfile = {
      ...up.profile,
      currencies: { ...up.profile.currencies, gold: 0 },
    };
    expect(upgradeWall(broke, 3000)).toMatchObject({ ok: false, reason: 'insufficient_gold' });

    const maxed: PlayerProfile = {
      ...base,
      wallLevel: MAX_WALL_LEVEL,
      currencies: { ...base.currencies, gold: 9_999_999 },
    };
    expect(upgradeWall(maxed, 4000)).toMatchObject({ ok: false, reason: 'max_level' });
  });

  it('enforces socket unlock levels, slot matching, per-slot unique affixId, and moving gems between sockets', () => {
    const base = createInitialProfile(1000, '2026-12-24');
    const g1 = makeGem({ uid: 'w1', slot: 'weapon', affixId: 'atk_flat', value: 45 });
    const g2 = makeGem({ uid: 'w2', slot: 'weapon', affixId: 'atk_flat', value: 85, rarity: 'legendary' });
    const g3 = makeGem({ uid: 'w3', slot: 'weapon', affixId: 'fire_dmg', value: 18 });
    const h1 = makeGem({ uid: 'h1', slot: 'helmet', affixId: 'atk_flat', value: 45 });
    const p: PlayerProfile = { ...base, gems: [g1, g2, g3, h1] };

    // Socket 2 locked at level 1
    expect(equipGem(p, 'weapon', 2, 'w1', 1100)).toMatchObject({
      ok: false,
      reason: 'socket_locked',
    });

    // Wrong slot rejected
    expect(equipGem(p, 'weapon', 0, 'h1', 1100)).toMatchObject({
      ok: false,
      reason: 'slot_mismatch',
    });

    // Equip w1 in socket 0
    const r1 = equipGem(p, 'weapon', 0, 'w1', 1200);
    expect(r1.ok).toBe(true);
    expect(r1.profile.equipment.weapon.sockets[0]).toBe('w1');

    // Duplicate affixId in another socket of the SAME slot MUST fail
    const dup = equipGem(r1.profile, 'weapon', 1, 'w2', 1300);
    expect(dup.ok).toBe(false);
    expect(dup.reason).toBe('duplicate_affix_in_slot');

    // Replacing the SAME socket 0 with w2 (same affixId) is allowed because socket 0 is being replaced
    const replaceSame = equipGem(r1.profile, 'weapon', 0, 'w2', 1350);
    expect(replaceSame.ok).toBe(true);
    expect(replaceSame.profile.equipment.weapon.sockets[0]).toBe('w2');

    // Same affixId in a DIFFERENT slot (helmet) is allowed
    const otherSlot = equipGem(replaceSame.profile, 'helmet', 0, 'h1', 1400);
    expect(otherSlot.ok).toBe(true);
    expect(otherSlot.profile.equipment.helmet.sockets[0]).toBe('h1');

    // Moving w2 from socket 0 to socket 1 clears socket 0 and places w2 in socket 1
    const moved = equipGem(otherSlot.profile, 'weapon', 1, 'w2', 1500);
    expect(moved.ok).toBe(true);
    expect(moved.profile.equipment.weapon.sockets[0]).toBeNull();
    expect(moved.profile.equipment.weapon.sockets[1]).toBe('w2');

    // Equipping distinct affix w3 into socket 0 succeeds
    const r3 = equipGem(moved.profile, 'weapon', 0, 'w3', 1600);
    expect(r3.ok).toBe(true);
    expect(r3.profile.equipment.weapon.sockets.slice(0, 2)).toEqual(['w3', 'w2']);

    // Unequip socket 0
    const un = equipGem(r3.profile, 'weapon', 0, null, 1700);
    expect(un.ok).toBe(true);
    expect(un.profile.equipment.weapon.sockets[0]).toBeNull();
  });

  it('toggles gem lock immutably', () => {
    const base = createInitialProfile(1000, '2026-12-24');
    const p: PlayerProfile = { ...base, gems: [makeGem({ uid: 'g1', locked: false })] };
    const r1 = toggleGemLock(p, 'g1', 1200);
    expect(r1.ok).toBe(true);
    expect(r1.profile.gems[0].locked).toBe(true);
    expect(p.gems[0].locked).toBe(false);

    const r2 = toggleGemLock(r1.profile, 'g1', 1300);
    expect(r2.profile.gems[0].locked).toBe(false);

    expect(toggleGemLock(p, 'missing', 1400)).toMatchObject({ ok: false, reason: 'gem_not_found' });
  });
});

describe('C5 meta reducers: synthesis, decomposition, and conscientious wash', () => {
  it('batch-synthesizes 5-to-1 excluding locked/equipped gems and unlocks red_gem_obtained on mythic', () => {
    const base = createInitialProfile(1000, '2026-12-24');
    const gems: GemInstance[] = [];
    // 11 free legendary weapon gems + 1 locked + 1 equipped = 13 total, 11 eligible -> consumes 10, produces 2 mythic, keeps 1 free + 1 locked + 1 equipped = 5 total
    for (let i = 0; i < 11; i++) {
      gems.push(makeGem({ uid: `leg_${i}`, slot: 'weapon', rarity: 'legendary', affixId: 'atk_flat', value: 85 }));
    }
    gems.push(makeGem({ uid: 'leg_locked', slot: 'weapon', rarity: 'legendary', locked: true }));
    gems.push(makeGem({ uid: 'leg_eq', slot: 'weapon', rarity: 'legendary' }));

    const p: PlayerProfile = {
      ...base,
      gems,
      equipment: {
        ...base.equipment,
        weapon: { level: 1, sockets: ['leg_eq', null, null, null, null] },
      },
    };

    const res = synthesizeGems(p, 'weapon', 'legendary', makeCtx());
    expect(res.ok).toBe(true);
    expect(res.data?.consumedCount).toBe(10);
    expect(res.data?.created).toHaveLength(2);
    for (const created of res.data!.created) {
      expect(created.slot).toBe('weapon');
      expect(created.rarity).toBe('mythic');
      expect(GEM_AFFIX_MAP[created.affixId as GemAffixId].slots).toContain('weapon');
      expect(created.value).toBe(GEM_AFFIX_MAP[created.affixId as GemAffixId].values.mythic);
    }
    expect(res.profile.gems).toHaveLength(5);
    expect(res.profile.gems.some((g) => g.uid === 'leg_locked')).toBe(true);
    expect(res.profile.gems.some((g) => g.uid === 'leg_eq')).toBe(true);
    expect(res.newAchievements).toContain('red_gem_obtained');
    expect(res.profile.achievementsUnlocked).toContain('red_gem_obtained');

    // Mythic cannot synthesize further
    expect(synthesizeGems(res.profile, 'weapon', 'mythic', makeCtx())).toMatchObject({
      ok: false,
      reason: 'max_rarity',
    });

    // Only 1 free legendary left -> insufficient_gems
    expect(synthesizeGems(res.profile, 'weapon', 'legendary', makeCtx())).toMatchObject({
      ok: false,
      reason: 'insufficient_gems',
    });
  });

  it('decomposes all 5 rarity tiers accurately while skipping locked, equipped, and pendingWash gems', () => {
    const base = createInitialProfile(1000, '2026-12-24');
    const gems: GemInstance[] = [
      makeGem({ uid: 'c1', rarity: 'common' }),
      makeGem({ uid: 'r1', rarity: 'rare' }),
      makeGem({ uid: 'e1', rarity: 'epic' }),
      makeGem({ uid: 'l1', rarity: 'legendary' }),
      makeGem({ uid: 'm1', rarity: 'mythic' }),
      makeGem({ uid: 'locked1', rarity: 'mythic', locked: true }),
      makeGem({ uid: 'eq1', rarity: 'epic' }),
      makeGem({ uid: 'wash1', rarity: 'legendary' }),
    ];

    const p: PlayerProfile = {
      ...base,
      gems,
      pendingWash: { gemUid: 'wash1', affixId: 'fire_dmg', value: 28 },
      equipment: {
        ...base.equipment,
        weapon: { level: 1, sockets: ['eq1', null, null, null, null] },
      },
    };

    const res = decomposeGems(
      p,
      ['c1', 'r1', 'e1', 'l1', 'm1', 'locked1', 'eq1', 'wash1'],
      2000,
    );
    expect(res.ok).toBe(true);
    expect(res.data).toEqual({
      goldGained: 20 + 50,
      washStonesGained: 1 + 3 + 8,
      decomposedCount: 5,
    });
    expect(res.profile.currencies.gold).toBe(base.currencies.gold + 70);
    expect(res.profile.currencies.washStones).toBe(base.currencies.washStones + 12);
    expect(res.profile.gems.map((g) => g.uid).sort()).toEqual(['eq1', 'locked1', 'wash1']);

    // Trying to decompose only protected gems fails
    expect(decomposeGems(res.profile, ['locked1', 'eq1', 'wash1'], 2100)).toMatchObject({
      ok: false,
      reason: 'no_eligible_gems',
    });
  });

  it('persists pendingWash, excludes current affix, enforces anti-padding 40-point T0 pity, and safely unequips on conflict', () => {
    const base = createInitialProfile(1000, '2026-12-24');
    const commonGem = makeGem({ uid: 'c1', rarity: 'common' });
    const epicGem = makeGem({ uid: 'e1', slot: 'weapon', rarity: 'epic', affixId: 'atk_flat', value: 45 });
    const legGem = makeGem({ uid: 'l1', slot: 'weapon', rarity: 'legendary', affixId: 'atk_flat', value: 85 });

    let profile: PlayerProfile = {
      ...base,
      currencies: { ...base.currencies, washStones: 100 },
      gems: [commonGem, epicGem, legGem],
    };

    // Common cannot wash
    expect(startGemWash(profile, 'c1', makeCtx())).toMatchObject({
      ok: false,
      reason: 'rarity_not_washable',
    });

    // Epic wash costs 1 stone, does NOT add washPityPoints, excludes current affix
    const epicStart = startGemWash(profile, 'e1', makeCtx({ rngSeed: 101 }));
    expect(epicStart.ok).toBe(true);
    expect(epicStart.profile.currencies.washStones).toBe(99);
    expect(epicStart.profile.stats.washPityPoints).toBe(0);
    expect(epicStart.data?.triggeredPity).toBe(false);
    expect(epicStart.data?.pending.affixId).not.toBe('atk_flat');

    // Cannot start a second wash while pendingWash exists
    expect(startGemWash(epicStart.profile, 'l1', makeCtx({ rngSeed: 102 }))).toMatchObject({
      ok: false,
      reason: 'pending_wash_exists',
    });

    // Rejecting pending wash preserves original affix
    const rejected = resolveGemWash(epicStart.profile, false, 2000);
    expect(rejected.ok).toBe(true);
    expect(rejected.profile.pendingWash).toBeNull();
    expect(rejected.profile.gems.find((g) => g.uid === 'e1')?.affixId).toBe('atk_flat');

    // Pump legendary washes (+2 points each) up to 38 points -> 20th wash hits 40 and guarantees T0 != current affix
    profile = rejected.profile;
    for (let i = 0; i < 19; i++) {
      const s = startGemWash(profile, 'l1', makeCtx({ rngSeed: 500 + i }));
      expect(s.ok).toBe(true);
      expect(s.data?.triggeredPity).toBe(false);
      expect(s.profile.stats.washPityPoints).toBe((i + 1) * 2);
      expect(s.data?.pending.affixId).not.toBe(
        profile.gems.find((g) => g.uid === 'l1')!.affixId,
      );
      const r = resolveGemWash(s.profile, false, 3000 + i);
      profile = r.profile;
    }

    expect(profile.stats.washPityPoints).toBe(38);
    expect(WASH_PITY_THRESHOLD).toBe(40);

    // 20th legendary wash: 38 + 2 = 40 -> triggers T0 pity and resets washPityPoints to 0
    const pityRes = startGemWash(profile, 'l1', makeCtx({ rngSeed: 999 }));
    expect(pityRes.ok).toBe(true);
    expect(pityRes.data?.triggeredPity).toBe(true);
    expect(pityRes.profile.stats.washPityPoints).toBe(0);
    const rolledAffixId = pityRes.data!.pending.affixId as GemAffixId;
    expect(rolledAffixId).not.toBe('atk_flat');
    expect(GEM_AFFIX_MAP[rolledAffixId].isT0).toBe(true);

    // Anti-padding check: even at washPityPoints = 39, washing an epic gem MUST NOT trigger pity or add points
    const nearPityWithEpic: PlayerProfile = {
      ...base,
      currencies: { ...base.currencies, washStones: 20 },
      gems: [
        makeGem({ uid: 'e_pad', slot: 'weapon', rarity: 'epic', affixId: 'atk_flat', value: 45 }),
        makeGem({ uid: 'm_t0', slot: 'weapon', rarity: 'mythic', affixId: 'boss_dmg', value: 55 }),
      ],
      stats: { ...base.stats, washPityPoints: 39 },
    };
    const epicPadRes = startGemWash(nearPityWithEpic, 'e_pad', makeCtx({ rngSeed: 321 }));
    expect(epicPadRes.ok).toBe(true);
    expect(epicPadRes.data?.triggeredPity).toBe(false);
    expect(epicPadRes.profile.stats.washPityPoints).toBe(39);

    // Mythic wash (+3) from 39 -> 42 >= 40 triggers T0 pity AND excludes its existing T0 affix ('boss_dmg')
    const afterReject = resolveGemWash(epicPadRes.profile, false, 4000).profile;
    const mythicPityRes = startGemWash(afterReject, 'm_t0', makeCtx({ rngSeed: 654 }));
    expect(mythicPityRes.ok).toBe(true);
    expect(mythicPityRes.data?.triggeredPity).toBe(true);
    expect(mythicPityRes.profile.stats.washPityPoints).toBe(0);
    expect(mythicPityRes.profile.currencies.washStones).toBe(afterReject.currencies.washStones - 3);
    const mythicAffix = mythicPityRes.data!.pending.affixId as GemAffixId;
    expect(mythicAffix).not.toBe('boss_dmg');
    expect(GEM_AFFIX_MAP[mythicAffix].isT0).toBe(true);

    // Auto-unequip safety when accepting a pendingWash that conflicts with another socketed gem in same slot
    const conflictTarget = makeGem({
      uid: 'w_conflict',
      slot: 'weapon',
      rarity: 'legendary',
      affixId: 'fire_dmg',
      value: 28,
    });
    const otherEquipped = makeGem({
      uid: 'w_other',
      slot: 'weapon',
      rarity: 'legendary',
      affixId: 'boss_dmg',
      value: 35,
    });
    const withConflict: PlayerProfile = {
      ...base,
      gems: [conflictTarget, otherEquipped],
      equipment: {
        ...base.equipment,
        weapon: { level: 1, sockets: ['w_conflict', 'w_other', null, null, null] },
      },
      pendingWash: { gemUid: 'w_conflict', affixId: 'boss_dmg', value: 35 },
    };

    const resolved = resolveGemWash(withConflict, true, 5000);
    expect(resolved.ok).toBe(true);
    expect(resolved.profile.pendingWash).toBeNull();
    expect(resolved.profile.gems.find((g) => g.uid === 'w_conflict')?.affixId).toBe('boss_dmg');
    // w_conflict was safely unequipped from socket 0 to maintain unique-affix invariant
    expect(resolved.profile.equipment.weapon.sockets[0]).toBeNull();
    expect(resolved.profile.equipment.weapon.sockets[1]).toBe('w_other');
  });
});

describe('C5 meta reducers: supply chests, pity, bonuses, and 240 inventory cap', () => {
  it('blocks chest pulls at the 240 gem inventory cap (>230 blocks 10-pull)', () => {
    const base = createInitialProfile(1000, '2026-12-24');
    const gems231: GemInstance[] = Array.from({ length: 231 }, (_, i) =>
      makeGem({ uid: `g_${i}` }),
    );
    const p231: PlayerProfile = {
      ...base,
      currencies: { ...base.currencies, normalKeys: 20, radiantKeys: 20, diamond: 5000 },
      gems: gems231,
    };

    expect(openChest(p231, 'normal', 10, false, makeCtx())).toMatchObject({
      ok: false,
      reason: 'gem_inventory_full',
    });
    expect(openChest(p231, 'radiant', 10, true, makeCtx())).toMatchObject({
      ok: false,
      reason: 'gem_inventory_full',
    });
    // Single pull at 231 is still allowed
    expect(openChest(p231, 'normal', 1, false, makeCtx()).ok).toBe(true);

    // At 240, even single pull is blocked
    const gems240: GemInstance[] = Array.from({ length: MAX_GEM_INVENTORY }, (_, i) =>
      makeGem({ uid: `g_${i}` }),
    );
    expect(
      openChest({ ...p231, gems: gems240 }, 'normal', 1, false, makeCtx()),
    ).toMatchObject({ ok: false, reason: 'gem_inventory_full' });
  });

  it('enforces normal 10-pull epic guarantee, radiant 10-pull legendary guarantee, diamond pricing, bonus materials, and 40-pull mythic pity', () => {
    const base = createInitialProfile(1000, '2026-12-24');
    const rich: PlayerProfile = {
      ...base,
      currencies: {
        ...base.currencies,
        normalKeys: 20,
        radiantKeys: 50,
        diamond: 2000,
      },
    };

    // Normal 10-pull: always >= 1 epic+ and fixed 1200 gold + 20 blueprints
    for (let seed = 1; seed <= 15; seed++) {
      const res = openChest(rich, 'normal', 10, false, makeCtx({ rngSeed: seed }));
      expect(res.ok).toBe(true);
      expect(res.data?.gems).toHaveLength(10);
      expect(res.data?.bonusGold).toBe(CHEST_CONFIGS.normal.bonusGoldPerPull * 10);
      expect(res.data?.bonusBlueprints).toBe(CHEST_CONFIGS.normal.bonusBlueprintsPerPull * 10);
      const hasEpicPlus = res.data!.gems.some(
        (g) => GEM_RARITY_MAP[g.rarity].rank >= GEM_RARITY_MAP.epic.rank,
      );
      expect(hasEpicPlus).toBe(true);
    }

    // Radiant diamond single (100) and ten-pull (900)
    const d1 = openChest(rich, 'radiant', 1, true, makeCtx({ rngSeed: 77 }));
    expect(d1.ok).toBe(true);
    expect(d1.profile.currencies.diamond).toBe(rich.currencies.diamond - RADIANT_DIAMOND_SINGLE);
    expect(d1.profile.currencies.radiantKeys).toBe(rich.currencies.radiantKeys); // keys untouched

    const d10 = openChest(d1.profile, 'radiant', 10, true, makeCtx({ rngSeed: 88 }));
    expect(d10.ok).toBe(true);
    expect(d10.profile.currencies.diamond).toBe(
      d1.profile.currencies.diamond - RADIANT_DIAMOND_TEN,
    );
    expect(d10.data?.bonusGold).toBe(CHEST_CONFIGS.radiant.bonusGoldPerPull * 10);
    expect(d10.data?.bonusBlueprints).toBe(CHEST_CONFIGS.radiant.bonusBlueprintsPerPull * 10);
    expect(
      d10.data!.gems.some(
        (g) => GEM_RARITY_MAP[g.rarity].rank >= GEM_RARITY_MAP.legendary.rank,
      ),
    ).toBe(true);

    // 40-pull mythic hard pity test: set counter to 39, next radiant single MUST be mythic and reset counter to 0
    const pityReady: PlayerProfile = {
      ...rich,
      stats: { ...rich.stats, radiantPityCounter: RADIANT_MYTHIC_PITY - 1 },
    };
    const pityPull = openChest(pityReady, 'radiant', 1, false, makeCtx({ rngSeed: 42 }));
    expect(pityPull.ok).toBe(true);
    expect(pityPull.data?.gems[0].rarity).toBe('mythic');
    expect(pityPull.profile.stats.radiantPityCounter).toBe(0);
    expect(pityPull.newAchievements).toContain('red_gem_obtained');
    expect(pityPull.profile.achievementsUnlocked).toContain('red_gem_obtained');

    // Early natural mythic before pull 40 resets radiantPityCounter to 0
    let naturalHit = false;
    for (let seed = 1; seed <= 500; seed++) {
      const probe = openChest(
        { ...rich, stats: { ...rich.stats, radiantPityCounter: 10 } },
        'radiant',
        1,
        false,
        makeCtx({ rngSeed: seed }),
      );
      if (probe.ok && probe.data?.gems[0].rarity === 'mythic') {
        expect(probe.profile.stats.radiantPityCounter).toBe(0);
        naturalHit = true;
        break;
      }
    }
    expect(naturalHit).toBe(true);
  });
});

describe('C5 meta reducers: sweeps, cores/skins, battle results, and all 12 achievements', () => {
  it('enforces 5 daily UTC sweeps with cross-day reset and regular stage drops', () => {
    const base = createInitialProfile(1000, '2026-12-24');

    // Uncleared stage rejected
    expect(sweepStage(base, 1, makeCtx())).toMatchObject({
      ok: false,
      reason: 'stage_not_cleared',
    });

    let p: PlayerProfile = {
      ...base,
      stats: { ...base.stats, highestStageCleared: 3, stageStars: { '1': 3, '2': 2, '3': 1 } },
    };
    const drop3 = regularStageDrop(3);

    let washDrops = 0;
    for (let i = 0; i < DAILY_FREE_SWEEP_LIMIT; i++) {
      const r = sweepStage(p, 3, makeCtx({ utcDate: '2026-12-24', rngSeed: 100 + i }));
      expect(r.ok).toBe(true);
      expect(r.data?.gold).toBe(drop3.gold);
      expect(r.data?.blueprints).toBe(drop3.blueprints);
      expect(r.data?.normalKeys).toBe(drop3.normalKeys);
      expect(r.data?.sweepsLeft).toBe(DAILY_FREE_SWEEP_LIMIT - (i + 1));
      washDrops += r.data!.washStones;
      p = r.profile;
    }

    // 6th sweep same day fails
    expect(sweepStage(p, 3, makeCtx({ utcDate: '2026-12-24' }))).toMatchObject({
      ok: false,
      reason: 'daily_sweep_limit_reached',
    });

    // Next UTC day resets cleanly
    const nextDay = sweepStage(p, 3, makeCtx({ utcDate: '2026-12-25', rngSeed: 999 }));
    expect(nextDay.ok).toBe(true);
    expect(nextDay.data?.sweepsLeft).toBe(DAILY_FREE_SWEEP_LIMIT - 1);
    expect(nextDay.profile.stats.dailySweepsUsed).toBe(1);
    expect(washDrops).toBeGreaterThanOrEqual(0);
  });

  it('applies campaign first clear (unlocking core/skin), repeat clear, endless rewards, and equips cores/skins', () => {
    let p = createInitialProfile(1000, '2026-12-24');

    // Cannot equip locked core or skin
    expect(equipCore(p, 'core_thermo', 1100)).toMatchObject({
      ok: false,
      reason: 'core_not_unlocked',
    });
    expect(equipSkin(p, 'twin_gatling', 1100)).toMatchObject({
      ok: false,
      reason: 'skin_not_unlocked',
    });

    // Campaign defeat increments totalRuns/totalKills/bestPeakDps without awarding clear rewards
    const defeatRes = applyBattleResult(
      p,
      makeSummary({ stageId: 1, victory: false, stars: 0, kills: 35, peakDps: 310 }),
      makeCtx(),
    );
    expect(defeatRes.ok).toBe(true);
    expect(defeatRes.profile.stats.totalRuns).toBe(1);
    expect(defeatRes.profile.stats.totalKills).toBe(35);
    expect(defeatRes.profile.stats.bestPeakDps).toBe(310);
    expect(defeatRes.profile.stats.highestStageCleared).toBe(0);
    expect(defeatRes.data?.gold).toBe(0);
    expect(defeatRes.data?.isFirstClear).toBe(false);

    // First clear stage 3 -> unlocks core_thermo + firstClearReward + regularStageDrop
    const st3 = STAGE_MAP[3];
    const drop3 = regularStageDrop(3);
    const res3 = applyBattleResult(
      p,
      makeSummary({ stageId: 3, stars: 2, wallHpLostTotal: 50, wallHpRatio: 0.9 }),
      makeCtx(),
    );
    expect(res3.ok).toBe(true);
    expect(res3.data?.isFirstClear).toBe(true);
    expect(res3.data?.unlockedCoreId).toBe('core_thermo');
    expect(res3.data?.gold).toBe(st3.firstClearReward.gold + drop3.gold);
    expect(res3.data?.diamond).toBe(st3.firstClearReward.diamond);
    expect(res3.data?.blueprints).toBe(st3.firstClearReward.blueprints + drop3.blueprints);
    expect(res3.data?.radiantKeys).toBe(st3.firstClearReward.radiantKeys);
    expect(res3.data?.newRecords.campaignStage).toBe(3);
    expect(res3.profile.unlockedCores).toContain('core_thermo');

    // Equip unlocked core_thermo & unequip
    const eqCore = equipCore(res3.profile, 'core_thermo', 2000);
    expect(eqCore.ok).toBe(true);
    expect(deriveCombatStats(eqCore.profile).startingSkillId).toBe('thermobaric');
    expect(equipCore(eqCore.profile, null, 2100).profile.equippedCoreId).toBeNull();

    // Repeat clear stage 3 with 3 stars -> NO firstClearReward, stars upgraded to 3
    const repeat3 = applyBattleResult(
      eqCore.profile,
      makeSummary({ stageId: 3, stars: 3, wallHpLostTotal: 0 }),
      makeCtx({ rngSeed: 456 }),
    );
    expect(repeat3.data?.isFirstClear).toBe(false);
    expect(repeat3.data?.diamond).toBe(0);
    expect(repeat3.data?.radiantKeys).toBe(0);
    expect(repeat3.data?.gold).toBe(drop3.gold);
    expect(repeat3.profile.stats.stageStars['3']).toBe(3);

    // Clear stage 5 -> unlocks twin_gatling skin
    const res5 = applyBattleResult(
      repeat3.profile,
      makeSummary({ stageId: 5, stars: 3, bossKilled: true }),
      makeCtx(),
    );
    expect(res5.data?.unlockedSkinId).toBe('twin_gatling');
    const eqSkin = equipSkin(res5.profile, 'twin_gatling', 3000);
    expect(eqSkin.ok).toBe(true);
    expect(deriveCombatStats(eqSkin.profile).gunFireRateMult).toBeCloseTo(1.12, 6);

    // Endless mode 22 waves -> updates bestEndlessWave + grants endlessRunRewards(22)
    const expectedEndless = endlessRunRewards(22);
    const endlessRes = applyBattleResult(
      eqSkin.profile,
      makeSummary({
        mode: 'endless',
        stageId: 0,
        victory: false,
        wavesCleared: 22,
        kills: 800,
        peakDps: 2500,
        wallHpLostTotal: 1000,
      }),
      makeCtx(),
    );
    expect(endlessRes.ok).toBe(true);
    expect(endlessRes.profile.stats.bestEndlessWave).toBe(22);
    expect(endlessRes.data?.newRecords.endlessWave).toBe(22);
    expect(endlessRes.data?.newRecords.peakDps).toBe(2500);
    expect(endlessRes.data?.gold).toBe(expectedEndless.gold);
    expect(endlessRes.data?.blueprints).toBe(expectedEndless.blueprints);
    expect(endlessRes.data?.normalKeys).toBe(expectedEndless.normalKeys);
    expect(endlessRes.data?.radiantKeys).toBe(expectedEndless.radiantKeys);
    expect(endlessRes.data?.washStones).toBe(expectedEndless.washStones);
    expect(endlessRes.newAchievements).toContain('endless_wave_20');
  });

  it('evaluates all 12 achievements accurately, distinguishing healed-to-full vs zero-damage for perfect_defense', () => {
    const base = createInitialProfile(1000, '2026-12-24');

    // 3 stars (wallHpRatio === 1) BUT wallHpLostTotal > 0 (healed back to full) -> MUST NOT unlock perfect_defense
    const healedSummary = makeSummary({
      mode: 'campaign',
      stageId: 1,
      victory: true,
      stars: 3,
      wallHpRatio: 1,
      wallHpLostTotal: 25,
    });
    const rHealed = applyBattleResult(base, healedSummary, makeCtx());
    expect(rHealed.newAchievements).toContain('first_clear');
    expect(rHealed.newAchievements).not.toContain('perfect_defense');

    // Endless mode with wallHpLostTotal === 0 -> MUST NOT unlock perfect_defense (campaign only)
    const endlessZeroDmg = makeSummary({
      mode: 'endless',
      victory: false,
      wallHpLostTotal: 0,
      wavesCleared: 1,
    });
    expect(evaluateAchievements(base, endlessZeroDmg)).not.toContain('perfect_defense');

    // True zero-damage campaign victory unlocks perfect_defense
    const truePerfect = makeSummary({
      mode: 'campaign',
      stageId: 20,
      victory: true,
      stars: 3,
      wallHpRatio: 1,
      wallHpLostTotal: 0,
      synergiesTriggered: 3,
      synergyIds: ['syn_spread_fire', 'syn_thermo_nova', 'syn_fire_tornado'],
    });
    const maxedProfile: PlayerProfile = {
      ...base,
      gems: [makeGem({ uid: 'red_1', rarity: 'mythic' })],
      stats: {
        ...base.stats,
        highestStageCleared: 20,
        totalKills: 10_000,
        bestEndlessWave: 50,
      },
    };

    const all12 = evaluateAchievements(maxedProfile, truePerfect);
    const expectedAll: AchievementId[] = [
      'first_clear',
      'stage_5_clear',
      'stage_10_clear',
      'stage_20_clear',
      'perfect_defense',
      'kill_1000',
      'kill_10000',
      'synergy_first',
      'synergy_3_in_run',
      'red_gem_obtained',
      'endless_wave_20',
      'endless_wave_50',
    ];
    expect(all12.sort()).toEqual([...expectedAll].sort());

    // Already unlocked achievements are not re-emitted
    const alreadyDone: PlayerProfile = {
      ...maxedProfile,
      achievementsUnlocked: all12,
    };
    expect(evaluateAchievements(alreadyDone, truePerfect)).toEqual([]);
  });
});

describe('C5 LocalMetaGateway end-to-end dispatch', () => {
  it('executes commands via pure reducers, persists via ProfileStore on success, and skips save on failure', async () => {
    let savedProfile: PlayerProfile | null = null;
    const saveMock = vi.fn(async (_subjectKey: string, profile: PlayerProfile) => {
      savedProfile = profile;
      return 1;
    });
    const store: ProfileStore = {
      load: async (): Promise<LoadedProfile> => ({
        profile: createInitialProfile(1000, '2026-12-24'),
        source: 'fresh',
      }),
      save: saveMock,
      flush: async () => undefined,
    };

    const gateway = new LocalMetaGateway(store);
    let current = createInitialProfile(1000, '2026-12-24');

    // 1. Upgrade equipment
    const r1 = await gateway.dispatch('subj_1', current, { type: 'upgrade_equipment', slot: 'weapon' }, 'req_1');
    expect(r1.ok).toBe(true);
    expect(r1.profile.equipment.weapon.level).toBe(2);
    expect(saveMock).toHaveBeenCalledTimes(1);
    current = r1.profile;

    // 2. Open radiant chest with diamond (100)
    const r2 = await gateway.dispatch(
      'subj_1',
      current,
      { type: 'open_chest', chest: 'radiant', count: 1, payWithDiamond: true },
      'req_2',
    );
    expect(r2.ok).toBe(true);
    expect(r2.profile.gems).toHaveLength(1);
    expect(r2.profile.currencies.diamond).toBe(current.currencies.diamond - RADIANT_DIAMOND_SINGLE);
    expect(saveMock).toHaveBeenCalledTimes(2);
    current = r2.profile;

    // 3. Apply battle result (stage 1 victory) -> awards rewards + unlocks first_clear & perfect_defense
    const r3 = await gateway.dispatch(
      'subj_1',
      current,
      { type: 'apply_battle_result', summary: makeSummary({ stageId: 1, victory: true, wallHpLostTotal: 0 }) },
      'req_3',
    );
    expect(r3.ok).toBe(true);
    expect(r3.profile.stats.highestStageCleared).toBe(1);
    expect(r3.newAchievements).toContain('first_clear');
    expect(r3.newAchievements).toContain('perfect_defense');
    expect(saveMock).toHaveBeenCalledTimes(3);
    current = r3.profile;

    // 4. Sweep cleared stage 1
    const r4 = await gateway.dispatch('subj_1', current, { type: 'sweep_stage', stageId: 1 }, 'req_4');
    expect(r4.ok).toBe(true);
    expect(r4.profile.stats.dailySweepsUsed).toBe(1);
    expect(saveMock).toHaveBeenCalledTimes(4);
    current = r4.profile;

    // 5. Failed command (equip locked core) -> does NOT call store.save
    const r5 = await gateway.dispatch('subj_1', current, { type: 'equip_core', coreId: 'core_thermo' }, 'req_5');
    expect(r5.ok).toBe(false);
    expect(r5.reason).toBe('core_not_unlocked');
    expect(saveMock).toHaveBeenCalledTimes(4);
    expect(savedProfile).toEqual(current);
  });
});

describe('M6-A v0.3.1 single-slot range gem affixes & deriveCombatStats', () => {
  it('enforces single-slot eligibility, non-T0 wash pity exclusion, and schemaVersion: 1 compatibility', () => {
    const fresh = createInitialProfile(1000, '2026-12-24');
    expect(fresh.schemaVersion).toBe(DATA_SCHEMA_VERSION);
    expect(fresh.schemaVersion).toBe(1);

    // gun_range_pct is strictly weapon-only & non-T0
    expect(getEligibleAffixes('weapon', 'mythic').some((a) => a.id === 'gun_range_pct')).toBe(true);
    expect(
      getEligibleAffixes('weapon', 'mythic', { onlyT0: true }).some((a) => a.id === 'gun_range_pct'),
    ).toBe(false);
    expect(getEligibleAffixes('boots', 'mythic').some((a) => a.id === 'gun_range_pct')).toBe(false);
    expect(getEligibleAffixes('helmet', 'mythic').some((a) => a.id === 'gun_range_pct')).toBe(false);

    // trigger_zone_expand is strictly boots-only & non-T0
    expect(getEligibleAffixes('boots', 'mythic').some((a) => a.id === 'trigger_zone_expand')).toBe(
      true,
    );
    expect(
      getEligibleAffixes('boots', 'mythic', { onlyT0: true }).some(
        (a) => a.id === 'trigger_zone_expand',
      ),
    ).toBe(false);
    expect(getEligibleAffixes('weapon', 'mythic').some((a) => a.id === 'trigger_zone_expand')).toBe(
      false,
    );
    expect(
      getEligibleAffixes('greaves', 'mythic').some((a) => a.id === 'trigger_zone_expand'),
    ).toBe(false);
  });

  it('derives gunRangeBonusPct and skillTriggerExpandPx (clamped <= 110) and enforces slot/duplicate rules', () => {
    const base = createInitialProfile(1000, '2026-12-24');
    const gunRangeGem = makeGem({
      uid: 'gr_1',
      slot: 'weapon',
      rarity: 'legendary',
      affixId: 'gun_range_pct',
      value: 19,
    });
    const gunRangeDup = makeGem({
      uid: 'gr_2',
      slot: 'weapon',
      rarity: 'mythic',
      affixId: 'gun_range_pct',
      value: 25,
    });
    const bootsExpandGem = makeGem({
      uid: 'tz_1',
      slot: 'boots',
      rarity: 'mythic',
      affixId: 'trigger_zone_expand',
      value: 110,
    });
    const overCappedBootsGem = makeGem({
      uid: 'tz_over',
      slot: 'boots',
      rarity: 'mythic',
      affixId: 'trigger_zone_expand',
      value: 250,
    });

    const p: PlayerProfile = {
      ...base,
      gems: [gunRangeGem, gunRangeDup, bootsExpandGem, overCappedBootsGem],
    };

    // Wrong slot equip is rejected
    expect(equipGem(p, 'boots', 0, 'gr_1', 1100)).toMatchObject({
      ok: false,
      reason: 'slot_mismatch',
    });
    expect(equipGem(p, 'weapon', 0, 'tz_1', 1100)).toMatchObject({
      ok: false,
      reason: 'slot_mismatch',
    });

    const r1 = equipGem(p, 'weapon', 0, 'gr_1', 1200);
    expect(r1.ok).toBe(true);
    // Duplicate gun_range_pct in another weapon socket rejected
    expect(equipGem(r1.profile, 'weapon', 1, 'gr_2', 1250)).toMatchObject({
      ok: false,
      reason: 'duplicate_affix_in_slot',
    });

    const r2 = equipGem(r1.profile, 'boots', 0, 'tz_1', 1300);
    expect(r2.ok).toBe(true);

    const stats = deriveCombatStats(r2.profile);
    expect(stats.gunRangeBonusPct).toBeCloseTo(0.19, 6);
    expect(stats.skillTriggerExpandPx).toBe(110);

    // Defensive cap: even if corrupted/synthetic gem value > 110, deriveCombatStats clamps <= 110
    const r3 = equipGem(r2.profile, 'boots', 0, 'tz_over', 1400);
    expect(r3.ok).toBe(true);
    expect(deriveCombatStats(r3.profile).skillTriggerExpandPx).toBe(
      COMBAT_ZONES.MAX_SKILL_TRIGGER_EXPAND_PX,
    );
  });
});
