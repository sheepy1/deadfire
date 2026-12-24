import { describe, expect, it } from 'vitest';
import { createBattleEngine, type CombatStats } from '../src/engine';
import { createInitialProfile, deriveCombatStats, mergeProfiles, type PlayerProfile } from '../src/meta';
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

  it('Volley aiming: 2-bullet parallel volley shares identical angle and BOTH bullets hit a distant single enemy', () => {
    const base: CombatStats = deriveCombatStats(createInitialProfile(1700000000000, '2026-12-24'));
    const engine = createBattleEngine({
      mode: 'campaign',
      stageId: 2,
      seed: 101,
      stats: { ...base, atk: 5, gunStartVolley: 1 }, // low ATK so target survives first bullet to receive second bullet too
    });

    // Step until the first enemy enters long-range viewport and first 2-bullet volley fires
    let firedVolley = false;
    let firstEnemyId = -1;
    let hitsOnFirstEnemy = 0;

    for (let t = 0; t < 180; t++) {
      const evs = engine.step();
      const snap = engine.getSnapshot();
      if (!firedVolley && snap.projectiles.length >= 2) {
        const bullets = snap.projectiles.filter((p) => p.kind === 'bullet');
        if (bullets.length === 2) {
          firedVolley = true;
          // Both bullets must fly strictly parallel (identical angle, separated laterally)
          expect(bullets[0].angle).toBeCloseTo(bullets[1].angle, 6);
          const sep = Math.hypot(bullets[0].x - bullets[1].x, bullets[0].y - bullets[1].y);
          expect(sep).toBeCloseTo(14, 1);
          firstEnemyId = snap.enemies[0]?.id ?? -1;
        }
      }
      if (firstEnemyId !== -1) {
        for (const ev of evs) {
          if (ev.type === 'enemy_hit' && ev.source === 'gun' && ev.enemyId === firstEnemyId) {
            hitsOnFirstEnemy += 1;
          }
        }
        if (hitsOnFirstEnemy >= 2) break;
      }
    }

    expect(firedVolley).toBe(true);
    expect(firstEnemyId).toBeGreaterThan(0);
    // Previously ±3 deg fan missed both bullets at long range (0 hits); parallel volley lands both!
    expect(hitsOnFirstEnemy).toBeGreaterThanOrEqual(2);
  });

  it('Armored car: moves straight upward with strictly constant X and zero lateral drift', () => {
    const base: CombatStats = deriveCombatStats(createInitialProfile(1700000000000, '2026-12-24'));
    const engine = createBattleEngine({
      mode: 'campaign',
      stageId: 1,
      seed: 202,
      stats: { ...base, startingSkillId: 'armored_car' },
    });

    let trackedCarId = -1;
    let initialX = 0;
    let prevY = Infinity;
    let samples = 0;

    for (let t = 0; t < 240; t++) {
      engine.step();
      const snap = engine.getSnapshot();
      const car = snap.hazards.find((h) => h.kind === 'armored_car');
      if (car) {
        if (trackedCarId === -1) {
          trackedCarId = car.id;
          initialX = car.x;
        }
        if (car.id === trackedCarId) {
          expect(car.x).toBe(initialX);
          expect(car.y).toBeLessThan(prevY);
          expect(car.angle).toBeCloseTo(-Math.PI / 2, 6);
          prevY = car.y;
          samples += 1;
        }
      } else if (trackedCarId !== -1) {
        break;
      }
    }

    expect(trackedCarId).toBeGreaterThan(0);
    expect(samples).toBeGreaterThanOrEqual(30);
  });
});
