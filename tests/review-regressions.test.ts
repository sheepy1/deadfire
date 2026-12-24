import { describe, expect, it } from 'vitest';
import { createInitialProfile, mergeProfiles, type PlayerProfile } from '../src/meta';
import { MenvSaveProfileStore } from '../src/platform/store';
import { DamageTextAggregator } from '../src/scene/damageAggregator';
import { resolveDamageSource } from '../src/ui/battle/battleMeta';

function installMemoryLocalStorage() {
  const map = new Map<string, string>();
  const storage = {
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => {
      map.set(k, v);
    },
    removeItem: (k: string) => {
      map.delete(k);
    },
    clear: () => map.clear(),
  };
  (globalThis as unknown as { window?: unknown }).window = { localStorage: storage };
  return map;
}

describe('Whole-repo review regression suite (P0/P1/P2 fixes)', () => {
  it('P0-1: non-immediate save resolves immediately without hanging when followed by flush()', async () => {
    installMemoryLocalStorage();
    let putCount = 0;
    const fakeProgress = {
      save: {
        get: async () => null,
        put: async (_key: string, _value: PlayerProfile) => {
          putCount += 1;
          return putCount;
        },
        remove: async () => {},
      },
    };
    const store = new MenvSaveProfileStore(fakeProgress as never);
    const p1 = createInitialProfile(1000, '2026-12-24');
    const p2 = { ...p1, currencies: { ...p1.currencies, gold: 9999 } };

    // Must resolve immediately without waiting 400ms or hanging when flush() cancels debounce timer
    const v1 = await store.save('sub_1', p1);
    expect(v1).toBeUndefined();
    const v2 = await store.save('sub_1', p2);
    expect(v2).toBeUndefined();

    await store.flush();
    expect(putCount).toBe(1);
  });

  it('P1-2: DamageTextAggregator aggregates high-frequency beam_ray ticks within 150ms', () => {
    const agg = new DamageTextAggregator(150);
    const first = agg.push(
      {
        type: 'enemy_hit',
        enemyId: 42,
        x: 200,
        y: 300,
        amount: 120,
        element: 'energy',
        crit: false,
        source: 'beam_ray',
      },
      100,
    );
    expect(first).toBeNull();
    expect(agg.pendingCount).toBe(1);

    const second = agg.push(
      {
        type: 'enemy_hit',
        enemyId: 42,
        x: 200,
        y: 300,
        amount: 180,
        element: 'energy',
        crit: true,
        source: 'beam_ray',
      },
      200,
    );
    expect(second).toBeNull();

    const flushed = agg.flushDue(260);
    expect(flushed).toHaveLength(1);
    expect(flushed[0].amount).toBe(300);
    expect(flushed[0].crit).toBe(true);
    expect(flushed[0].hitCount).toBe(2);
  });

  it('P2-1: resolveDamageSource maps dry_ice_shatter, shock_crit_arc, and gun_split to Chinese labels', () => {
    expect(resolveDamageSource('dry_ice_shatter').label).toBe('极寒冰碎');
    expect(resolveDamageSource('shock_crit_arc').label).toBe('感电弹射');
    expect(resolveDamageSource('gun_split').label).toBe('碎裂弹头');
  });

  it('P2-2: mergeProfiles strips duplicate affixId sockets in the same equipment slot', () => {
    const older = createInitialProfile(1000, '2026-12-24');
    older.gems = [
      { uid: 'g1', slot: 'weapon', rarity: 'mythic', affixId: 'boss_dmg', value: 55, locked: false },
      { uid: 'g2', slot: 'weapon', rarity: 'legendary', affixId: 'fire_dmg', value: 28, locked: false },
    ];
    older.equipment.weapon.sockets = ['g1', 'g2', null, null, null];

    // Newer profile washed g2 into boss_dmg and auto-unequipped it (1 socket filled < 2 filled in older)
    const newer = createInitialProfile(2000, '2026-12-24');
    newer.gems = [
      { uid: 'g1', slot: 'weapon', rarity: 'mythic', affixId: 'boss_dmg', value: 55, locked: false },
      { uid: 'g2', slot: 'weapon', rarity: 'legendary', affixId: 'boss_dmg', value: 35, locked: false },
    ];
    newer.equipment.weapon.sockets = ['g1', null, null, null, null];

    const merged = mergeProfiles(newer, older, 'same_account');
    const filled = merged.equipment.weapon.sockets.filter(Boolean);
    expect(filled).toEqual(['g1']);
  });
});
