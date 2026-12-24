import { describe, expect, it } from 'vitest';
import { COMBAT_ZONES, MONSTER_MAP, BOSS_MAP } from '../src/data';
import {
  SpatialGrid,
  clipSegmentToMinY,
  computeClippedBeamEndpoint,
  createBattleEngine,
  selectTargetForMode,
  type CombatStats,
  type TargetableEnemy,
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

function makeEnemy(partial: Partial<TargetableEnemy> & { id: number; x: number; y: number }): TargetableEnemy {
  return {
    kind: 'walker',
    hp: 100,
    shieldHp: 0,
    flying: false,
    isBoss: false,
    isElite: false,
    isRanged: false,
    dead: false,
    ...partial,
  };
}

describe('Combat zones, hard y < 100 no-fire guardrail, ENTRANCE_STRIDE & Wave 1 Vanguard', () => {
  it('spawns Wave 1 first 2 vanguard enemies restricted to {walker, runner} at y in [120, 134] and fires first shot <= 4.0s across 20 seeds', () => {
    for (let seed = 1; seed <= 20; seed++) {
      const engine = createBattleEngine({
        mode: 'campaign',
        stageId: 1,
        seed: seed * 97,
        stats: makeStats(),
      });
      engine.step(); // tick 1 spawns vanguard
      const snap1 = engine.getSnapshot();
      expect(snap1.enemies.length).toBeGreaterThanOrEqual(2);
      for (let i = 0; i < 2; i++) {
        const e = snap1.enemies[i];
        expect(['walker', 'runner']).toContain(e.kind);
        expect(e.y).toBeGreaterThanOrEqual(COMBAT_ZONES.ENTRANCE_STRIDE.vanguardMinY);
        expect(e.y).toBeLessThanOrEqual(COMBAT_ZONES.ENTRANCE_STRIDE.vanguardMaxY + 2);
      }

      let firstShotTick = -1;
      for (let t = 2; t <= 240; t++) {
        const evs = engine.step();
        if (evs.some((ev) => ev.type === 'gun_fire')) {
          firstShotTick = t;
          break;
        }
      }
      expect(firstShotTick).toBeGreaterThan(0);
      expect(firstShotTick / 60).toBeLessThanOrEqual(4.0);
    }
  });

  it('applies ENTRANCE_STRIDE 1.45x normal speed while y < 140 and reverts to 1.0x once y >= 140', () => {
    const engine = createBattleEngine({
      mode: 'campaign',
      stageId: 1,
      seed: 1001,
      stats: makeStats({ atk: 1 }),
    });
    engine.step(); // spawns 2 vanguard at y in [120, 134]
    const snap1 = engine.getSnapshot();
    const vanguard = snap1.enemies.find((e) => e.y < 140)!;
    expect(vanguard).toBeDefined();
    const baseSpeed = MONSTER_MAP[vanguard.kind as keyof typeof MONSTER_MAP].speed;

    // While y < 140, vy should be baseSpeed * 1.45
    engine.step();
    const snap2 = engine.getSnapshot();
    const e2 = snap2.enemies.find((e) => e.id === vanguard.id)!;
    if (e2.y < 140) {
      expect(e2.vy).toBeCloseTo(baseSpeed * 1.45, 2);
    }

    // Advance until y >= 140
    let crossed = false;
    for (let t = 0; t < 60; t++) {
      engine.step();
      const s = engine.getSnapshot();
      const cur = s.enemies.find((e) => e.id === vanguard.id);
      if (cur && cur.y >= 140) {
        // Next tick after crossing 140 must run at 1.0x speed
        engine.step();
        const after = engine.getSnapshot().enemies.find((e) => e.id === vanguard.id)!;
        expect(after.vy).toBeCloseTo(baseSpeed, 2);
        crossed = true;
        break;
      }
    }
    expect(crossed).toBe(true);
  });

  it('applies ENTRANCE_STRIDE 1.80x speed to Boss while y < 140 and gates Boss specialTimer until y >= 140', () => {
    const engine = createBattleEngine({
      mode: 'campaign',
      stageId: 5, // boss_bulldozer (specialTimer starts at 4.0s, speed 24)
      seed: 505,
      stats: makeStats({
        atk: 180,
        maxWallHp: 10000,
        startingSkillId: 'thermobaric',
        equippedCoreId: 'core_thermo',
      }),
    });

    let bossFastSpeedSeen = false;
    let bossNormalSpeedSeen = false;
    let bossSpecialWhileAbove140 = false;
    let bossHitWhileAbove100 = false;

    for (let t = 0; t < 60 * 220; t++) {
      const evs = engine.step();
      const snap = engine.getSnapshot();
      if (snap.phase === 'picking_skill') {
        // Avoid slowing/freezing skills so Boss speed cleanly transitions 1.80x -> 1.0x at y=140
        const nonSlow = snap.offers.find(
          (o) =>
            o.cardId !== 'dry_ice' &&
            o.cardId !== 'cyclone' &&
            o.cardId !== 'thermo_branch_fuel' &&
            o.cardId !== 'emp_branch_matrix' &&
            o.cardId !== 'armored_car' &&
            o.cardId !== 'syn_frost_rifle' &&
            o.cardId !== 'syn_cryo_drone',
        );
        engine.dispatch({ type: 'pick_card', cardId: (nonSlow ?? snap.offers[0]).cardId });
        continue;
      }
      const boss = snap.enemies.find((e) => e.isBoss);
      if (boss) {
        const baseBossSpeed = BOSS_MAP.boss_bulldozer.speed;
        if (boss.y < 130 && boss.slowRemaining <= 0 && boss.freezeRemaining <= 0) {
          if (Math.abs(boss.vy - baseBossSpeed * 1.8) < 1) {
            bossFastSpeedSeen = true;
          }
        }
        if (boss.y >= 150 && boss.slowRemaining <= 0 && boss.hp > boss.maxHp * 0.5) {
          if (Math.abs(boss.vy - baseBossSpeed) < 1) {
            bossNormalSpeedSeen = true;
          }
        }
        if (boss.y < 140) {
          // boss_bulldozer special emits physical explosion at y=WALL_Y (770)
          if (evs.some((ev) => ev.type === 'explosion' && ev.element === 'physical' && ev.big)) {
            bossSpecialWhileAbove140 = true;
          }
        }
        if (boss.y < 100) {
          if (evs.some((ev) => ev.type === 'enemy_hit' && ev.enemyId === boss.id)) {
            bossHitWhileAbove100 = true;
          }
        }
      }
      if (bossFastSpeedSeen && bossNormalSpeedSeen) break;
      if (snap.phase === 'victory' || snap.phase === 'defeat') break;
    }

    expect(bossFastSpeedSeen).toBe(true);
    expect(bossNormalSpeedSeen).toBe(true);
    expect(bossSpecialWhileAbove140).toBe(false);
    expect(bossHitWhileAbove100).toBe(false);
  });

  it('strictly enforces hard no-fire guardrail y < 100: zero enemy_hit events occur at y < 100 across full combat', () => {
    const engine = createBattleEngine({
      mode: 'campaign',
      stageId: 3,
      seed: 303,
      stats: makeStats({
        atk: 120,
        gunRangeBonusPct: 0.25,
        skillTriggerExpandPx: 110,
        startingSkillId: 'emp_strike',
        equippedCoreId: 'core_emp',
      }),
    });

    const illegalHits: { y: number; source: string }[] = [];
    for (let t = 0; t < 60 * 60; t++) {
      const evs = engine.step();
      const snap = engine.getSnapshot();
      if (snap.phase === 'picking_skill') {
        // Avoid slowing/freezing skills so Boss speed cleanly transitions 1.80x -> 1.0x at y=140
        const nonSlow = snap.offers.find(
          (o) =>
            o.cardId !== 'dry_ice' &&
            o.cardId !== 'cyclone' &&
            o.cardId !== 'thermo_branch_fuel' &&
            o.cardId !== 'emp_branch_matrix' &&
            o.cardId !== 'armored_car' &&
            o.cardId !== 'syn_frost_rifle' &&
            o.cardId !== 'syn_cryo_drone',
        );
        engine.dispatch({ type: 'pick_card', cardId: (nonSlow ?? snap.offers[0]).cardId });
        continue;
      }
      for (const ev of evs) {
        if (ev.type === 'enemy_hit' && ev.y < COMBAT_ZONES.PROJECTILE_HIT_MIN_Y) {
          illegalHits.push({ y: ev.y, source: ev.source });
        }
      }
      if (snap.phase === 'victory' || snap.phase === 'defeat') break;
    }

    expect(illegalHits).toEqual([]);
  });

  it('clips projectile segments to y >= 100 and beams collinearly to y >= 100 & x in [0, 540] & dist <= 780', () => {
    // Segment entirely above 100 -> null
    expect(clipSegmentToMinY(270, 80, 270, 50, 100)).toBeNull();
    // Segment crossing from y=120 to y=80 -> clipped at y=100, x=280
    const clipped = clipSegmentToMinY(270, 120, 290, 80, 100);
    expect(clipped).not.toBeNull();
    expect(clipped!.y1).toBe(120);
    expect(clipped!.y2).toBe(100);
    expect(clipped!.x2).toBeCloseTo(280, 6);

    // Beam straight up from turret (270, 818) -> clipped at y=100 (dist=718 <= 780)
    const up = computeClippedBeamEndpoint(270, 818, -Math.PI / 2, 960);
    expect(up.x2).toBeCloseTo(270, 4);
    expect(up.y2).toBeCloseTo(100, 4);
    expect(up.dist).toBeLessThanOrEqual(COMBAT_ZONES.BEAM_MAX_DIST);

    // Beam angled sharply left -> clipped to x >= 0 and strictly collinear
    const leftAngle = -Math.PI * 0.78;
    const left = computeClippedBeamEndpoint(270, 818, leftAngle, 960);
    expect(left.x2).toBeGreaterThanOrEqual(-1e-6);
    expect(left.y2).toBeGreaterThanOrEqual(COMBAT_ZONES.PROJECTILE_HIT_MIN_Y - 1e-6);
    expect(left.dist).toBeLessThanOrEqual(COMBAT_ZONES.BEAM_MAX_DIST + 1e-6);
    const actualAngle = Math.atan2(left.y2 - 818, left.x2 - 270);
    expect(actualAngle).toBeCloseTo(leftAngle, 6);
  });
});

describe('All 6 TargetModes, manual focus (+550 & breach safety) & lava_orb >= 540 critical override', () => {
  function runMode(enemies: TargetableEnemy[], req: Parameters<typeof selectTargetForMode>[2]) {
    const grid = new SpatialGrid(64);
    grid.rebuild(enemies);
    return selectTargetForMode(enemies, grid, req);
  }

  it('implements all 6 targeting modes cleanly with no hardcoded 175 cutoff on densest_cluster', () => {
    const enemies: TargetableEnemy[] = [
      makeEnemy({ id: 1, x: 100, y: 120 }), // inside Z1 (y=120 >= 110; below old 175 cutoff!)
      makeEnemy({ id: 2, x: 110, y: 125 }),
      makeEnemy({ id: 3, x: 105, y: 130 }),
      makeEnemy({ id: 4, x: 400, y: 340, kind: 'spitter', isRanged: true, hp: 180 }),
      makeEnemy({ id: 5, x: 270, y: 500, kind: 'bat_mutant', flying: true, hp: 140 }),
      makeEnemy({ id: 6, x: 250, y: 490, kind: 'bomber', hp: 200 }),
      makeEnemy({ id: 7, x: 300, y: 300, kind: 'boss_bulldozer', isBoss: true, isElite: true, hp: 8000 }),
    ];

    // 1. closest_wall (gun y >= 260) -> picks bat_mutant at y=500
    expect(
      runMode(enemies, {
        mode: 'closest_wall',
        canHitAir: true,
        effectiveTriggerY: 260,
        focusTargetId: null,
        focusActive: false,
      })?.target.id,
    ).toBe(5);

    // 2. farthest_threat (emp y >= 115) -> prioritizes ranged spitter (id 4)
    expect(
      runMode(enemies, {
        mode: 'farthest_threat',
        canHitAir: true,
        effectiveTriggerY: 115,
        focusTargetId: null,
        focusActive: false,
      })?.target.id,
    ).toBe(4);

    // 3. densest_cluster with expanded triggerY=115 -> finds 3-enemy cluster at y~125 (NO 175 cutoff!)
    const dense = runMode(enemies, {
      mode: 'densest_cluster',
      canHitAir: true,
      effectiveTriggerY: 115,
      focusTargetId: null,
      focusActive: false,
    });
    expect(dense).not.toBeNull();
    expect([1, 2, 3]).toContain(dense!.target.id);
    expect(dense!.y).toBeLessThan(140);

    // 4. highest_hp (beam y >= 200) -> picks Boss (id 7)
    expect(
      runMode(enemies, {
        mode: 'highest_hp',
        canHitAir: true,
        effectiveTriggerY: 200,
        focusTargetId: null,
        focusActive: false,
      })?.target.id,
    ).toBe(7);

    // 5. anti_air_priority (drone y >= 120) -> picks flying bat_mutant (id 5)
    expect(
      runMode(enemies, {
        mode: 'anti_air_priority',
        canHitAir: true,
        effectiveTriggerY: 120,
        focusTargetId: null,
        focusActive: false,
      })?.target.id,
    ).toBe(5);

    // 6. breach_defense (armored_car ground y >= 460, Boss y >= 380) -> ignores flying id 5 & boss@300, picks bomber@490
    expect(
      runMode(enemies, {
        mode: 'breach_defense',
        canHitAir: false,
        effectiveTriggerY: 460,
        effectiveBossTriggerY: 380,
        focusTargetId: null,
        focusActive: false,
      })?.target.id,
    ).toBe(6);
  });

  it('applies +550 manual focus weight to densest_cluster, prevents false breach_defense launch, and enforces lava_orb >= 540 critical override', () => {
    // 5 enemies tightly clustered at x=120, y=300 vs 1 focused enemy at x=420, y=300
    const clusterVsFocus: TargetableEnemy[] = [
      makeEnemy({ id: 1, x: 120, y: 300 }),
      makeEnemy({ id: 2, x: 124, y: 302 }),
      makeEnemy({ id: 3, x: 118, y: 298 }),
      makeEnemy({ id: 4, x: 122, y: 304 }),
      makeEnemy({ id: 5, x: 116, y: 296 }),
      makeEnemy({ id: 99, x: 420, y: 300 }),
    ];
    // Focused enemy gets +550 + 100 (self) = 650 > 5*100 = 500
    const selCluster = runMode(clusterVsFocus, {
      mode: 'densest_cluster',
      canHitAir: true,
      effectiveTriggerY: 165,
      focusTargetId: 99,
      focusActive: true,
    });
    expect(selCluster?.target.id).toBe(99);

    // Focusing a backline mob (y=300 < 460) MUST NOT trigger armored car breach_defense!
    const selCar = runMode(clusterVsFocus, {
      mode: 'breach_defense',
      canHitAir: false,
      effectiveTriggerY: 460,
      effectiveBossTriggerY: 380,
      focusTargetId: 99,
      focusActive: true,
    });
    expect(selCar).toBeNull();

    // Critical lava_orb >= 540 overrides non-orb manual focus on closest_wall & anti_air_priority
    const bossAndOrb: TargetableEnemy[] = [
      makeEnemy({ id: 10, x: 270, y: 400, kind: 'boss_meltdown', isBoss: true, hp: 20000 }),
      makeEnemy({ id: 20, x: 220, y: 545, kind: 'lava_orb', flying: true, hp: 400 }),
    ];
    expect(
      runMode(bossAndOrb, {
        mode: 'closest_wall',
        canHitAir: true,
        effectiveTriggerY: 260,
        focusTargetId: 10, // focused on Boss!
        focusActive: true,
      })?.target.id,
    ).toBe(20);

    // Regular lava_orb at y=490 (< 540) yields to manual focus on Boss, but auto-intercepts when unfocused
    const bossAndMidOrb: TargetableEnemy[] = [
      makeEnemy({ id: 10, x: 270, y: 400, kind: 'boss_meltdown', isBoss: true, hp: 20000 }),
      makeEnemy({ id: 20, x: 220, y: 490, kind: 'lava_orb', flying: true, hp: 400 }),
    ];
    expect(
      runMode(bossAndMidOrb, {
        mode: 'closest_wall',
        canHitAir: true,
        effectiveTriggerY: 260,
        focusTargetId: 10,
        focusActive: true,
      })?.target.id,
    ).toBe(10);
    expect(
      runMode(bossAndMidOrb, {
        mode: 'closest_wall',
        canHitAir: true,
        effectiveTriggerY: 260,
        focusTargetId: null,
        focusActive: false,
      })?.target.id,
    ).toBe(20);
  });

  it('populates BattleSnapshot effectiveGunTriggerY, effectiveCarTriggerY, and focusOutOfGunRange accurately', () => {
    const engine = createBattleEngine({
      mode: 'campaign',
      stageId: 1,
      seed: 123,
      stats: makeStats({
        startingSkillId: 'armored_car',
        equippedCoreId: 'core_bastion',
        gunRangeBonusPct: 0.1, // 510 * 0.1 = 51 -> 260 - 51 = 209
        skillTriggerExpandPx: 40, // car: 430 - 40(bastion) - 40(gem) = 350
      }),
    });
    engine.step();
    const snap = engine.getSnapshot();
    expect(snap.effectiveGunTriggerY).toBe(209);
    expect(snap.effectiveCarTriggerY).toBe(350);

    // Focus vanguard enemy at y in [120, 134] (< effectiveGunTriggerY = 209)
    const vanguard = snap.enemies[0];
    engine.dispatch({ type: 'focus_point', x: vanguard.x, y: vanguard.y });
    const focusedSnap = engine.getSnapshot();
    expect(focusedSnap.focusTargetId).toBe(vanguard.id);
    expect(focusedSnap.focusOutOfGunRange).toBe(true);

    // Tapping in Z0 HUD (y = 50 < 100) is ignored
    engine.dispatch({ type: 'clear_focus' });
    engine.dispatch({ type: 'focus_point', x: vanguard.x, y: 50 });
    expect(engine.getSnapshot().focusTargetId).toBeNull();
  });
});

describe('Three Spatial Physics Models: InstantKnockback, HeavyPlowing & OrbitalVortex', () => {
  it('InstantKnockback & Emergency Pulse clamp resulting y >= 105 (never pushing enemies back into Z0 HUD)', () => {
    const engine = createBattleEngine({
      mode: 'campaign',
      stageId: 1,
      seed: 42,
      stats: makeStats({
        atk: 1,
        maxWallHp: 20,
        startingSkillId: 'thermobaric',
        equippedCoreId: 'core_thermo',
      }),
    });

    let pulseSeen = false;
    for (let t = 0; t < 60 * 40; t++) {
      const evs = engine.step();
      const snap = engine.getSnapshot();
      if (evs.some((e) => e.type === 'emergency_pulse')) {
        pulseSeen = true;
        // Every enemy that was previously below y >= 105 must remain >= 105 after Emergency Pulse!
        for (const e of snap.enemies) {
          if (e.y >= 90) {
            expect(e.y).toBeGreaterThanOrEqual(COMBAT_ZONES.KNOCKBACK_MIN_Y);
          }
        }
        break;
      }
      if (snap.phase === 'picking_skill') {
        engine.dispatch({ type: 'pick_card', cardId: snap.offers[0].cardId });
      }
      if (snap.phase === 'defeat') break;
    }
    expect(pulseSeen).toBe(true);
  });

  it('HeavyPlowing enforces 190 px/s speed, shared 0.55s hit throttle, max 4 plow hits + 1 brake slam per convoy pass', () => {
    const engine = createBattleEngine({
      mode: 'campaign',
      stageId: 4, // tankier zombies so they survive multiple plow hits
      seed: 444,
      stats: makeStats({
        atk: 10, // low ATK so enemies survive the full plow pass!
        maxWallHp: 10000,
        gunFireRateMult: 0.2,
        startingSkillId: 'armored_car',
      }),
    });

    const carHitsPerEnemy = new Map<number, number[]>(); // enemyId -> tick numbers of hits
    let maxSpeedSeen = 0;
    let carFinished = false;
    let trackedCarId = -1;

    for (let t = 0; t < 60 * 25; t++) {
      const evs = engine.step();
      const snap = engine.getSnapshot();
      if (snap.phase === 'picking_skill') {
        // Avoid slowing/freezing skills so Boss speed cleanly transitions 1.80x -> 1.0x at y=140
        const nonSlow = snap.offers.find(
          (o) =>
            o.cardId !== 'dry_ice' &&
            o.cardId !== 'cyclone' &&
            o.cardId !== 'thermo_branch_fuel' &&
            o.cardId !== 'emp_branch_matrix' &&
            o.cardId !== 'armored_car' &&
            o.cardId !== 'syn_frost_rifle' &&
            o.cardId !== 'syn_cryo_drone',
        );
        engine.dispatch({ type: 'pick_card', cardId: (nonSlow ?? snap.offers[0]).cardId });
        continue;
      }
      const car = snap.hazards.find((h) => h.kind === 'armored_car');
      if (car && trackedCarId === -1) trackedCarId = car.id;
      if (car && car.id === trackedCarId && car.vehiclePhase === 'plowing') {
        maxSpeedSeen = Math.max(maxSpeedSeen, Math.abs(car.vy ?? 0));
      }
      for (const ev of evs) {
        if (ev.type === 'enemy_hit' && ev.source === 'armored_car') {
          const list = carHitsPerEnemy.get(ev.enemyId) ?? [];
          list.push(t);
          carHitsPerEnemy.set(ev.enemyId, list);
        }
      }
      if (trackedCarId !== -1 && !car) {
        carFinished = true;
        break;
      }
    }

    expect(carFinished).toBe(true);
    expect(maxSpeedSeen).toBeGreaterThanOrEqual(COMBAT_ZONES.CAR_PLOW_MIN_SPEED_PX_S - 1);
    expect(maxSpeedSeen).toBeLessThanOrEqual(COMBAT_ZONES.CAR_PLOW_SPEED_PX_S + 0.5);
    expect(carHitsPerEnemy.size).toBeGreaterThan(0);

    for (const [, hitTicks] of carHitsPerEnemy) {
      // Max 4 plow hits + 1 brake slam = <= 5 hits total per single convoy pass!
      expect(hitTicks.length).toBeLessThanOrEqual(5);
      // Consecutive plow hits must respect >= 0.55s (33 ticks) throttle (except possibly final brake slam)
      if (hitTicks.length >= 2) {
        for (let k = 1; k < Math.min(hitTicks.length, 4); k++) {
          expect(hitTicks[k] - hitTicks[k - 1]).toBeGreaterThanOrEqual(32);
        }
      }
    }
  });

  it('OrbitalVortex produces zero NaN coordinates, keeps enemies within screen bounds, and moves cyclone smoothly', () => {
    const engine = createBattleEngine({
      mode: 'campaign',
      stageId: 4,
      seed: 888,
      stats: makeStats({
        atk: 15,
        maxWallHp: 10000,
        startingSkillId: 'cyclone',
      }),
    });

    let cycloneSawMovement = false;
    let firstX = -1;
    let firstY = -1;

    for (let t = 0; t < 60 * 15; t++) {
      engine.step();
      const snap = engine.getSnapshot();
      if (snap.phase === 'picking_skill') {
        // Avoid slowing/freezing skills so Boss speed cleanly transitions 1.80x -> 1.0x at y=140
        const nonSlow = snap.offers.find(
          (o) =>
            o.cardId !== 'dry_ice' &&
            o.cardId !== 'cyclone' &&
            o.cardId !== 'thermo_branch_fuel' &&
            o.cardId !== 'emp_branch_matrix' &&
            o.cardId !== 'armored_car' &&
            o.cardId !== 'syn_frost_rifle' &&
            o.cardId !== 'syn_cryo_drone',
        );
        engine.dispatch({ type: 'pick_card', cardId: (nonSlow ?? snap.offers[0]).cardId });
        continue;
      }
      for (const e of snap.enemies) {
        expect(Number.isNaN(e.x)).toBe(false);
        expect(Number.isNaN(e.y)).toBe(false);
        expect(e.x).toBeGreaterThanOrEqual(e.radius + 7);
        expect(e.x).toBeLessThanOrEqual(COMBAT_ZONES.ARENA_WIDTH - e.radius - 7);
      }
      const cyc = snap.hazards.find((h) => h.kind === 'cyclone');
      if (cyc) {
        if (firstX === -1) {
          firstX = cyc.x;
          firstY = cyc.y;
        } else if (Math.hypot(cyc.x - firstX, cyc.y - firstY) > 10) {
          cycloneSawMovement = true;
        }
        expect(Number.isNaN(cyc.vx ?? 0)).toBe(false);
        expect(Number.isNaN(cyc.vy ?? 0)).toBe(false);
        expect(cyc.y).toBeGreaterThanOrEqual(150);
        expect(cyc.y).toBeLessThanOrEqual(660);
      }
    }

    expect(cycloneSawMovement).toBe(true);
  });

  it('deduplicates brake_slam per convoyId across overlapping car_fleet + car_branch_dozer + syn_doomsday_convoy while preserving max 4 plow hits (01 §4.2)', () => {
    const engine = createBattleEngine({
      mode: 'campaign',
      stageId: 4,
      seed: 901,
      stats: makeStats({
        atk: 10,
        gunFireRateMult: 0.01,
        maxWallHp: 50000,
        startingSkillId: 'armored_car',
      }),
    });

    // Spawn initial vanguard enemies, then configure a deterministic 3-vehicle convoy (2 dozer cars + 1 doomsday tank)
    engine.step();
    const internal = engine as unknown as {
      enemies: Array<{
        id: number;
        x: number;
        y: number;
        radius: number;
        hp: number;
        maxHp: number;
        speed: number;
        flying: boolean;
        isBoss: boolean;
        isElite: boolean;
        dead: boolean;
      }>;
      pendingSpawns: unknown[];
      pickedCards: Record<string, number>;
      ownedSynergies: Set<string>;
      skillCooldowns: Map<string, number>;
    };

    expect(internal.enemies.length).toBeGreaterThanOrEqual(2);
    internal.pendingSpawns.length = 0;
    internal.pickedCards.car_fleet = 1;
    internal.pickedCards.car_branch_dozer = 1;
    internal.ownedSynergies.add('syn_doomsday_convoy');

    // Enemy 0: ground zombie at y=650 — gets plowed all the way to y=180 (hitting 4 plow cap) + overlapping brake_slam
    const plowedMob = internal.enemies[0];
    plowedMob.x = 270;
    plowedMob.y = 650;
    plowedMob.radius = 16;
    plowedMob.hp = 100000;
    plowedMob.maxHp = 100000;
    plowedMob.speed = 0;
    plowedMob.flying = false;
    plowedMob.isBoss = false;
    plowedMob.isElite = false;

    // Enemy 1: stationary Boss at (270, 108) — outside plow bumper (y_edge >= 120) yet strictly inside ALL 3 overlapping brake_slam circles!
    const slamBoss = internal.enemies[1];
    slamBoss.x = 270;
    slamBoss.y = 108;
    slamBoss.radius = 12;
    slamBoss.hp = 100000;
    slamBoss.maxHp = 100000;
    slamBoss.speed = 0;
    slamBoss.flying = false;
    slamBoss.isBoss = true;
    slamBoss.isElite = true;

    // Remove any extra enemies if present and make armored_car ready immediately
    internal.enemies.length = 2;
    internal.skillCooldowns.set('armored_car', 0);

    let maxVehiclesConcurrent = 0;
    let brakeSlamExplosions = 0;
    let mobPlowHits = 0;
    let mobBrakeSlamHits = 0;
    let bossHits = 0;
    let convoyActive = false;

    for (let t = 0; t < 60 * 10; t++) {
      const evs = engine.step();
      const snap = engine.getSnapshot();
      const vehicles = snap.hazards.filter(
        (h) => h.kind === 'armored_car' || h.kind === 'doomsday_tank',
      );
      if (vehicles.length > 0) convoyActive = true;
      if (vehicles.length > maxVehiclesConcurrent) maxVehiclesConcurrent = vehicles.length;

      const physicalBoomThisTick = evs.filter(
        (ev) => ev.type === 'explosion' && ev.element === 'physical',
      ).length;
      brakeSlamExplosions += physicalBoomThisTick;

      for (const ev of evs) {
        if (
          ev.type === 'enemy_hit' &&
          (ev.source === 'armored_car' || ev.source === 'syn_doomsday_convoy')
        ) {
          if (ev.enemyId === slamBoss.id) {
            bossHits += 1;
          } else if (ev.enemyId === plowedMob.id) {
            if (physicalBoomThisTick > 0) mobBrakeSlamHits += 1;
            else mobPlowHits += 1;
          }
        }
      }

      // Stop right after the first convoy fully retreats (before a second convoy spawns)
      if (convoyActive && vehicles.length === 0) break;
    }

    // All 3 vehicles (2 dozer cars + 1 doomsday tank) launched together and fired 3 overlapping brake_slam shockwaves
    expect(maxVehiclesConcurrent).toBe(3);
    expect(brakeSlamExplosions).toBe(3);

    // Boss inside all 3 overlapping brake_slam shockwaves takes EXACTLY 1 brake_slam hit for the convoy
    expect(bossHits).toBe(1);

    // Plowed mob takes max 4 plow hits + exactly 1 brake_slam hit = 5 total hits (never 6 or 7)
    expect(mobPlowHits).toBe(4);
    expect(mobBrakeSlamHits).toBe(1);
  });

  it('prevents element-immune monsters (frost_brute, pyro_hulk, volt_stalker) from being frozen, burned, or shocked (eliminating frost_brute perma-freeze soft-lock)', () => {
    const engine = createBattleEngine({
      mode: 'campaign',
      stageId: 13,
      seed: 1313,
      stats: makeStats({
        atk: 100,
        gunFireRateMult: 0.01,
        maxWallHp: 50000,
        startingSkillId: 'dry_ice',
      }),
    });

    engine.step();
    const internal = engine as unknown as {
      enemies: Array<{
        id: number;
        kind: string;
        x: number;
        y: number;
        hp: number;
        maxHp: number;
        speed: number;
        resistances: Record<string, number>;
        freezeRemaining: number;
        burnRemaining: number;
        shockRemaining: number;
        frostStacks: number;
        dead: boolean;
      }>;
      pendingSpawns: unknown[];
      ownedSkills: Set<string>;
      activeSkillOrder: string[];
      ownedSynergies: Set<string>;
      pickedCards: Record<string, number>;
      skillCooldowns: Map<string, number>;
      applyFreezeStatus: (enemy: unknown, dur: number) => void;
      applyBurnStatus: (enemy: unknown, dur: number, dmgMult: number) => void;
      applyShockStatus: (enemy: unknown, dur: number) => void;
    };

    expect(internal.enemies.length).toBeGreaterThanOrEqual(2);
    internal.pendingSpawns.length = 0;

    // Configure enemy 0 as ice-immune frost_brute right inside dry_ice + blizzard_vortex zone (y=340)
    const frostBrute = internal.enemies[0];
    frostBrute.kind = 'frost_brute';
    frostBrute.x = 270;
    frostBrute.y = 340;
    frostBrute.hp = 50000;
    frostBrute.maxHp = 50000;
    frostBrute.speed = 22;
    frostBrute.resistances = { ice: 0 };
    frostBrute.freezeRemaining = 0;

    // Configure enemy 1 as fire+electric-immune probe for direct burn/shock immunity verification
    const elemProbe = internal.enemies[1];
    elemProbe.kind = 'pyro_hulk';
    elemProbe.x = 120;
    elemProbe.y = 360;
    elemProbe.hp = 50000;
    elemProbe.maxHp = 50000;
    elemProbe.resistances = { fire: 0, electric: 0 };
    elemProbe.burnRemaining = 0;
    elemProbe.shockRemaining = 0;
    internal.enemies.length = 2;

    // Direct status immunity checks
    internal.applyFreezeStatus(frostBrute, 3.0);
    expect(frostBrute.freezeRemaining).toBe(0);
    internal.applyBurnStatus(elemProbe, 4.0, 1.0);
    expect(elemProbe.burnRemaining).toBe(0);
    internal.applyShockStatus(elemProbe, 4.0);
    expect(elemProbe.shockRemaining).toBe(0);

    // Live combat with dry_ice + cyclone + syn_blizzard_vortex: frost_brute must NEVER freeze and must keep advancing!
    internal.ownedSkills.add('cyclone');
    internal.activeSkillOrder.push('cyclone');
    internal.ownedSynergies.add('syn_blizzard_vortex');
    internal.pickedCards.dry_ice = 1;
    internal.pickedCards.cyclone = 1;
    internal.skillCooldowns.set('dry_ice', 0);
    internal.skillCooldowns.set('cyclone', 0);

    const startY = frostBrute.y;
    let sawBlizzardOrIce = false;
    for (let t = 0; t < 60 * 5; t++) {
      engine.step();
      const snap = engine.getSnapshot();
      if (
        snap.projectiles.some((p) => p.kind === 'dry_ice') ||
        snap.hazards.some((h) => h.kind === 'blizzard_vortex')
      ) {
        sawBlizzardOrIce = true;
      }
      const fb = snap.enemies.find((e) => e.id === frostBrute.id);
      expect(fb).toBeDefined();
      expect(fb!.freezeRemaining).toBe(0);
    }

    expect(sawBlizzardOrIce).toBe(true);
    // frost_brute kept moving down toward the wall instead of perma-freezing
    expect(frostBrute.y).toBeGreaterThan(startY + 40);
  });
});
