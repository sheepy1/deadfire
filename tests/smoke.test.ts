import { describe, expect, it } from 'vitest';
import { createRng, nextFloat, nextInt } from '../src/engine';
import {
  createInitialProfile,
  MAX_GEM_INVENTORY,
  mergeProfiles,
  type GemInstance,
  type PlayerProfile,
} from '../src/meta';
import { MenvSaveProfileStore, PROFILE_SAVE_KEY } from '../src/platform/store';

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

describe('M0 scaffold & blind-review regressions', () => {
  it('produces deterministic RNG streams from the same seed', () => {
    let a = createRng(20261224);
    let b = createRng(20261224);
    for (let i = 0; i < 20; i++) {
      const ra = nextFloat(a);
      const rb = nextFloat(b);
      expect(ra.value).toBe(rb.value);
      expect(ra.value).toBeGreaterThanOrEqual(0);
      expect(ra.value).toBeLessThan(1);
      a = ra.next;
      b = rb.next;
    }
    const ia = nextInt(a, 1, 10);
    const ib = nextInt(b, 1, 10);
    expect(ia.value).toBe(ib.value);
    expect(ia.value).toBeGreaterThanOrEqual(1);
    expect(ia.value).toBeLessThan(10);
  });

  it('keeps a maxed-out 240-gem profile safely under Menv 64 KiB single-key save limit', () => {
    const profile = createInitialProfile(1700000000000, '2026-12-24');
    const gems: GemInstance[] = [];
    for (let i = 0; i < MAX_GEM_INVENTORY; i++) {
      gems.push({
        uid: `gem_${i.toString().padStart(4, '0')}`,
        slot: 'weapon',
        rarity: 'mythic',
        affixId: 'gun_volley_plus',
        value: 1,
        locked: i < 30,
      });
    }
    profile.gems = gems;
    profile.pendingWash = { gemUid: 'gem_0000', affixId: 'crit_rate', value: 14 };
    const bytes = new TextEncoder().encode(JSON.stringify(profile)).byteLength;
    expect(bytes).toBeLessThan(32_768);
  });

  it('merges profiles monotonically without wiping equipment, gems, cores, or pendingWash', () => {
    const older = createInitialProfile(1000, '2026-12-24');
    older.equipment.weapon.level = 15;
    older.currencies.diamond = 1500;
    older.unlockedCores = ['core_thermo'];
    older.gems = [{ uid: 'g1', slot: 'weapon', rarity: 'mythic', affixId: 'crit_rate', value: 14, locked: true }];
    older.equipment.weapon.sockets[0] = 'g1';
    older.stats.highestStageCleared = 8;
    older.stats.stageStars = { '1': 3, '8': 2 };

    const newerEmpty = createInitialProfile(5000, '2026-12-24');
    newerEmpty.equipment.helmet.level = 4;
    newerEmpty.currencies.diamond = 300;
    newerEmpty.gems = [{ uid: 'g2', slot: 'helmet', rarity: 'epic', affixId: 'cd_reduce', value: 6, locked: false }];
    newerEmpty.stats.highestStageCleared = 2;

    const merged = mergeProfiles(newerEmpty, older, 'cross_subject');
    expect(merged.equipment.weapon.level).toBe(15);
    expect(merged.equipment.helmet.level).toBe(4);
    expect(merged.currencies.diamond).toBe(1800);
    expect(merged.unlockedCores).toContain('core_thermo');
    expect(merged.gems.map((g) => g.uid).sort()).toEqual(['g1', 'g2']);
    expect(merged.equipment.weapon.sockets[0]).toBe('g1');
    expect(merged.stats.highestStageCleared).toBe(8);
  });

  it('P0-1 regression: migrating anonymous progress into a brand-new account preserves all assets and runs once', async () => {
    const storage = installMemoryLocalStorage();
    const anon = createInitialProfile(1_700_000_000_000, '2026-12-24');
    anon.equipment.weapon.level = 18;
    anon.currencies.diamond = 2400;
    anon.gems = [{ uid: 'red_1', slot: 'weapon', rarity: 'mythic', affixId: 'gun_volley_plus', value: 1, locked: true }];
    anon.stats.highestStageCleared = 9;
    storage.set(`deadfire:v_anon:${PROFILE_SAVE_KEY}`, JSON.stringify(anon));

    const cloud = new Map<string, { value: PlayerProfile; version: number }>();
    const fakeProgress = {
      save: {
        get: async <T,>(key: string) => (cloud.get(key) as { value: T; version: number } | undefined) ?? null,
        put: async (key: string, value: PlayerProfile) => {
          const nextVer = (cloud.get(key)?.version ?? 0) + 1;
          cloud.set(key, { value, version: nextVer });
          return nextVer;
        },
        remove: async (key: string) => {
          cloud.delete(key);
        },
      },
    };

    const store = new MenvSaveProfileStore(fakeProgress as never);
    const migrated = await store.migrateAnonymous('v_anon', 'u_new_user');
    expect(migrated).not.toBeNull();
    expect(migrated!.profile.equipment.weapon.level).toBe(18);
    expect(migrated!.profile.currencies.diamond).toBe(2400);
    expect(migrated!.profile.gems).toHaveLength(1);
    expect(migrated!.profile.stats.highestStageCleared).toBe(9);

    // Second call (e.g. page reload while previous_subject still present) must be a no-op
    const secondAttempt = await store.migrateAnonymous('v_anon', 'u_new_user');
    expect(secondAttempt).toBeNull();
  });
});
