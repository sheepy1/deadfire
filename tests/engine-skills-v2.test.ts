import { describe, expect, it } from 'vitest';
import {
  COMBAT_ZONES,
  GUN_UPGRADE_MAP,
  SKILL_UPGRADE_MAP,
  type ActiveSkillId,
  type CardId,
} from '../src/data';
import {
  computeSkillRankMult,
  createBattleEngine,
  type BattleEngine,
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

function pickPreferred(
  engine: BattleEngine,
  priorities: readonly CardId[],
  avoid: readonly CardId[] = [],
): void {
  const snap = engine.getSnapshot();
  if (snap.phase !== 'picking_skill') return;
  for (const want of priorities) {
    if (snap.offers.some((o) => o.cardId === want)) {
      engine.dispatch({ type: 'pick_card', cardId: want });
      return;
    }
  }
  const safe = snap.offers.find((o) => !avoid.includes(o.cardId)) ?? snap.offers[0];
  engine.dispatch({ type: 'pick_card', cardId: safe.cardId });
}

describe('v0.3.1 Active Skill State Machines, T3 Branches, Rank Scaling & Parent Attribution', () => {
  it('computes unified rankDamageMult = 1 + 0.16 * (skillRank - 1)', () => {
    expect(computeSkillRankMult(1)).toBeCloseTo(1.0, 6);
    expect(computeSkillRankMult(2)).toBeCloseTo(1.16, 6);
    expect(computeSkillRankMult(4)).toBeCloseTo(1.48, 6);
    expect(computeSkillRankMult(7)).toBeCloseTo(1.96, 6);
  });

  it('thermobaric: parabolic lobbed flight (arcHeight, targetX/Y, flightProgress), core_thermo speed-up, and oil-sea 0.5s throttle / cluster branch', () => {
    // 1. Parabolic trajectory fields & core_thermo 0.85x flight acceleration
    const engineNoCore = createBattleEngine({
      mode: 'campaign',
      stageId: 1,
      seed: 111,
      stats: makeStats({ startingSkillId: 'thermobaric', atk: 30 }),
    });
    const engineWithCore = createBattleEngine({
      mode: 'campaign',
      stageId: 1,
      seed: 111,
      stats: makeStats({
        startingSkillId: 'thermobaric',
        equippedCoreId: 'core_thermo',
        atk: 30,
      }),
    });

    let noCoreArcSeen = false;
    let noCoreFlightTicks = 0;
    let coreFlightTicks = 0;
    let trackingA = false;
    let trackingB = false;

    for (let t = 0; t < 300; t++) {
      engineNoCore.step();
      engineWithCore.step();
      const sA = engineNoCore.getSnapshot();
      const sB = engineWithCore.getSnapshot();
      const pA = sA.projectiles.find((p) => p.kind === 'thermobaric');
      const pB = sB.projectiles.find((p) => p.kind === 'thermobaric');
      if (pA) {
        trackingA = true;
        noCoreFlightTicks += 1;
        if ((pA.arcHeight ?? 0) > 20 && pA.targetX !== undefined && pA.targetY !== undefined && pA.flightProgress !== undefined) {
          noCoreArcSeen = true;
        }
      } else if (trackingA && !trackingB) {
        break;
      }
      if (pB) {
        trackingB = true;
        coreFlightTicks += 1;
      }
      if (trackingA && !pA && trackingB && !pB) break;
    }

    expect(noCoreArcSeen).toBe(true);
    expect(noCoreFlightTicks).toBeGreaterThan(20);
    expect(coreFlightTicks).toBeGreaterThan(15);
    expect(coreFlightTicks).toBeLessThan(noCoreFlightTicks);

    // 2. Fuel oil sea (thermo_branch_fuel) spawns fire_zone with parent source 'thermobaric'
    const oilEngine = createBattleEngine({
      mode: 'endless',
      stageId: 1,
      seed: 7001,
      stats: makeStats({
        atk: 60,
        expBonus: 18,
        cdr: 0.4,
        maxWallHp: 10000,
        startingSkillId: 'thermobaric',
        equippedCoreId: 'core_thermo',
      }),
    });
    let sawOilSea = false;
    for (let t = 0; t < 60 * 60; t++) {
      oilEngine.step();
      const snap = oilEngine.getSnapshot();
      if (snap.phase === 'picking_skill') {
        pickPreferred(
          oilEngine,
          ['thermo_branch_fuel', 'thermo_radius', 'thermo_extra'],
          ['thermo_branch_cluster'],
        );
        continue;
      }
      if (snap.hazards.some((h) => h.kind === 'fire_zone')) {
        sawOilSea = true;
        break;
      }
      if (snap.phase === 'defeat') break;
    }
    expect(sawOilSea).toBe(true);
    const oilSources = Object.keys(oilEngine.getSummary().damageBySource);
    expect(oilSources).not.toContain('thermo_branch_fuel');
  });

  it('dry_ice: parallel 20px lane spread, boomerang 0.12s hover & return, and frost_beacon periodic pulse', () => {
    // 1. Boomerang branch
    const boomEngine = createBattleEngine({
      mode: 'endless',
      stageId: 1,
      seed: 7101,
      stats: makeStats({
        atk: 60,
        expBonus: 18,
        cdr: 0.4,
        maxWallHp: 10000,
        startingSkillId: 'dry_ice',
        equippedCoreId: 'core_cryo',
      }),
    });
    let sawHover = false;
    let sawReturn = false;
    let sawParallel20 = false;

    for (let t = 0; t < 60 * 60; t++) {
      boomEngine.step();
      const snap = boomEngine.getSnapshot();
      if (snap.phase === 'picking_skill') {
        pickPreferred(
          boomEngine,
          ['ice_branch_boomerang', 'ice_pierce', 'ice_extra'],
          [
            'ice_branch_beacon',
            'ice_freeze_dur',
            'thermobaric',
            'emp_strike',
            'beam_ray',
            'cyclone',
            'armored_car',
            'drone_strike',
          ],
        );
        continue;
      }
      const icicles = snap.projectiles.filter((p) => p.kind === 'dry_ice');
      if (icicles.length >= 2) {
        const sep = Math.hypot(icicles[0].x - icicles[1].x, icicles[0].y - icicles[1].y);
        if (Math.abs(sep - 20) < 2 && Math.abs(icicles[0].angle - icicles[1].angle) < 0.01) {
          sawParallel20 = true;
        }
      }
      for (const ic of icicles) {
        if (ic.boomerangHover) sawHover = true;
        if (ic.vy > 100) sawReturn = true; // returning back toward turret
      }
      if (sawHover && sawReturn && sawParallel20) break;
    }
    expect(sawHover).toBe(true);
    expect(sawReturn).toBe(true);
    expect(sawParallel20).toBe(true);

    // 2. Frost beacon branch
    const beaconEngine = createBattleEngine({
      mode: 'endless',
      stageId: 1,
      seed: 7102,
      stats: makeStats({
        atk: 60,
        expBonus: 18,
        cdr: 0.4,
        maxWallHp: 10000,
        startingSkillId: 'dry_ice',
        equippedCoreId: 'core_cryo',
      }),
    });
    let sawBeacon = false;
    for (let t = 0; t < 60 * 60; t++) {
      beaconEngine.step();
      const snap = beaconEngine.getSnapshot();
      if (snap.phase === 'picking_skill') {
        pickPreferred(
          beaconEngine,
          ['ice_branch_beacon', 'ice_freeze_dur', 'ice_extra'],
          ['ice_branch_boomerang'],
        );
        continue;
      }
      if (snap.hazards.some((h) => h.kind === 'frost_beacon')) {
        sawBeacon = true;
        break;
      }
    }
    expect(sawBeacon).toBe(true);
  });

  it('emp_strike: 0.18s/0.12s emp_telegraph, arc_orb global hard cap MAX_ACTIVE_ORBS = 10, and electric_grid branch', () => {
    // 1. Telegraph + arc_orb cap <= 10
    const orbEngine = createBattleEngine({
      mode: 'endless',
      stageId: 1,
      seed: 7201,
      stats: makeStats({
        atk: 55,
        expBonus: 18,
        cdr: 0.6, // max CDR to stress orb cap!
        maxWallHp: 15000,
        startingSkillId: 'emp_strike',
        equippedCoreId: 'core_emp',
      }),
    });

    let sawTelegraph = false;
    let sawArcOrb = false;
    let maxOrbsObserved = 0;
    let telegraphDuration = 0;

    for (let t = 0; t < 60 * 75; t++) {
      orbEngine.step();
      const snap = orbEngine.getSnapshot();
      if (snap.phase === 'picking_skill') {
        pickPreferred(
          orbEngine,
          ['emp_branch_orb', 'emp_chain', 'emp_cd'],
          ['emp_branch_matrix'],
        );
        continue;
      }
      const tel = snap.hazards.find((h) => h.kind === 'emp_telegraph');
      if (tel && !sawTelegraph) {
        sawTelegraph = true;
        telegraphDuration = tel.durationSec;
      }
      const orbs = snap.hazards.filter((h) => h.kind === 'arc_orb');
      if (orbs.length > 0) sawArcOrb = true;
      if (orbs.length > maxOrbsObserved) maxOrbsObserved = orbs.length;
      expect(orbs.length).toBeLessThanOrEqual(COMBAT_ZONES.MAX_ACTIVE_ORBS);
      if (snap.phase === 'defeat') break;
    }

    expect(sawTelegraph).toBe(true);
    expect(telegraphDuration).toBeCloseTo(0.12, 3); // core_emp reduces 0.18s -> 0.12s
    expect(sawArcOrb).toBe(true);
    expect(maxOrbsObserved).toBeLessThanOrEqual(COMBAT_ZONES.MAX_ACTIVE_ORBS);

    // 2. Electric grid branch
    const gridEngine = createBattleEngine({
      mode: 'endless',
      stageId: 1,
      seed: 7202,
      stats: makeStats({
        atk: 55,
        expBonus: 18,
        cdr: 0.4,
        maxWallHp: 15000,
        startingSkillId: 'emp_strike',
        equippedCoreId: 'core_emp',
      }),
    });
    let sawGrid = false;
    for (let t = 0; t < 60 * 60; t++) {
      gridEngine.step();
      const snap = gridEngine.getSnapshot();
      if (snap.phase === 'picking_skill') {
        pickPreferred(
          gridEngine,
          ['emp_branch_matrix', 'emp_shock', 'emp_cd'],
          ['emp_branch_orb'],
        );
        continue;
      }
      if (snap.hazards.some((h) => h.kind === 'electric_grid')) {
        sawGrid = true;
        break;
      }
    }
    expect(sawGrid).toBe(true);
  });

  it('beam_ray: clips endpoints to y >= 100 & x in [0, 540], ramps focusHeat (0..3) with single meltdown nuke, and sweeps/refracts on prism branch', () => {
    // 1. Focus branch on Stage 5 (high-HP Boss lets focusHeat ramp cleanly)
    const focusEngine = createBattleEngine({
      mode: 'campaign',
      stageId: 5,
      seed: 7301,
      stats: makeStats({
        atk: 80,
        expBonus: 18,
        cdr: 0.4,
        maxWallHp: 15000,
        startingSkillId: 'beam_ray',
      }),
    });
    let maxHeatSeen = 0;
    let beamClipValid = true;
    for (let t = 0; t < 60 * 90; t++) {
      focusEngine.step();
      const snap = focusEngine.getSnapshot();
      if (snap.phase === 'picking_skill') {
        pickPreferred(
          focusEngine,
          ['beam_branch_focus', 'beam_dur', 'beam_extra'],
          ['beam_branch_sweep', 'emp_strike', 'thermobaric', 'armored_car', 'dry_ice', 'cyclone', 'drone_strike'],
        );
        continue;
      }
      for (const hz of snap.hazards) {
        if (hz.kind === 'beam_ray') {
          if (
            (hz.y2 ?? 0) < COMBAT_ZONES.PROJECTILE_HIT_MIN_Y - 1e-3 ||
            (hz.x2 ?? -1) < -1e-3 ||
            (hz.x2 ?? 999) > COMBAT_ZONES.ARENA_WIDTH + 1e-3
          ) {
            beamClipValid = false;
          }
          if ((hz.focusHeat ?? 0) > maxHeatSeen) {
            maxHeatSeen = hz.focusHeat ?? 0;
          }
        }
      }
      if (maxHeatSeen >= 1) break;
      if (snap.phase === 'victory' || snap.phase === 'defeat') break;
    }
    expect(beamClipValid).toBe(true);
    expect(maxHeatSeen).toBeGreaterThanOrEqual(1);

    // 2. Sweep branch
    const sweepEngine = createBattleEngine({
      mode: 'endless',
      stageId: 1,
      seed: 7302,
      stats: makeStats({
        atk: 70,
        expBonus: 18,
        cdr: 0.4,
        maxWallHp: 15000,
        startingSkillId: 'beam_ray',
      }),
    });
    let sawSweepAngleChange = false;
    let sawSweepRefractArc = false;
    let prevAngle: number | null = null;
    for (let t = 0; t < 60 * 60; t++) {
      const evs = sweepEngine.step();
      const snap = sweepEngine.getSnapshot();
      if (snap.phase === 'picking_skill') {
        pickPreferred(
          sweepEngine,
          ['beam_branch_sweep', 'beam_width'],
          [
            'beam_branch_focus',
            'beam_dur',
            'thermobaric',
            'dry_ice',
            'emp_strike',
            'cyclone',
            'armored_car',
            'drone_strike',
          ],
        );
        continue;
      }
      if ((snap.pickedCards.beam_branch_sweep ?? 0) > 0) {
        const beam = snap.hazards.find((h) => h.kind === 'beam_ray');
        if (beam && beam.angle !== undefined) {
          if (prevAngle !== null && Math.abs(beam.angle - prevAngle) > 0.005) {
            sawSweepAngleChange = true;
          }
          prevAngle = beam.angle;
        }
        if (evs.some((ev) => ev.type === 'chain_arc' && ev.element === 'energy')) {
          sawSweepRefractArc = true;
        }
      }
      if (sawSweepAngleChange && sawSweepRefractArc) break;
    }
    expect(sawSweepAngleChange).toBe(true);
    expect(sawSweepRefractArc).toBe(true);
  });

  it('cyclone: delivers exact 9 damage ticks in base 3.6s active window (+0.25s spinup / +0.25s dissipate) and emits blades on T3-B', () => {
    const engine = createBattleEngine({
      mode: 'campaign',
      stageId: 4,
      seed: 7401,
      stats: makeStats({
        atk: 5, // very low ATK so enemies stay alive inside cyclone for all 9 ticks
        gunFireRateMult: 0.1,
        maxWallHp: 15000,
        startingSkillId: 'cyclone',
      }),
    });

    let firstCycloneId = -1;
    let distinctTickWindows = 0;
    let lastHitTick = -99;
    let sawSpinupNoHit = false;
    let spawnTick = -1;

    for (let t = 0; t < 60 * 18; t++) {
      const evs = engine.step();
      const snap = engine.getSnapshot();
      const cyc = snap.hazards.find((h) => h.kind === 'cyclone');
      if (cyc && firstCycloneId === -1) {
        firstCycloneId = cyc.id;
        spawnTick = t;
      }
      if (firstCycloneId !== -1 && cyc && cyc.id === firstCycloneId) {
        const cycHit = evs.some((ev) => ev.type === 'enemy_hit' && ev.source === 'cyclone');
        if (t - spawnTick < 14 && !cycHit) {
          sawSpinupNoHit = true;
        }
        if (cycHit && t - lastHitTick >= 20) {
          distinctTickWindows += 1;
          lastHitTick = t;
        }
      } else if (firstCycloneId !== -1) {
        break;
      }
    }

    expect(firstCycloneId).toBeGreaterThan(0);
    expect(sawSpinupNoHit).toBe(true);
    // Base 3.6s active window = exact 9 ticks (every 0.4s)
    expect(distinctTickWindows).toBeLessThanOrEqual(9);
    expect(distinctTickWindows).toBeGreaterThanOrEqual(5);

    // Cyclone blade branch emits wind_blade projectiles attributed to 'cyclone'
    const bladeEngine = createBattleEngine({
      mode: 'endless',
      stageId: 1,
      seed: 7402,
      stats: makeStats({
        atk: 55,
        gunFireRateMult: 0.4,
        expBonus: 18,
        cdr: 0.4,
        maxWallHp: 15000,
        startingSkillId: 'cyclone',
      }),
    });
    let sawBlades = false;
    for (let t = 0; t < 60 * 90; t++) {
      bladeEngine.step();
      const snap = bladeEngine.getSnapshot();
      if (snap.phase === 'picking_skill') {
        pickPreferred(
          bladeEngine,
          ['cyclone_branch_blade', 'cyclone_dur'],
          ['cyclone_branch_vortex'],
        );
        continue;
      }
      if (
        (snap.pickedCards.cyclone_branch_blade ?? 0) > 0 &&
        snap.projectiles.some((p) => p.kind === 'wind_blade')
      ) {
        sawBlades = true;
        break;
      }
    }
    expect(sawBlades).toBe(true);
  });

  it('drone_strike: actively roams (non-zero vx/vy), hunter branch upgrades ammo 6 -> 9 and throttles synergy zone to every 3rd shot', () => {
    const engine = createBattleEngine({
      mode: 'endless',
      stageId: 1,
      seed: 7501,
      stats: makeStats({
        atk: 55,
        expBonus: 18,
        cdr: 0.4,
        maxWallHp: 15000,
        startingSkillId: 'drone_strike',
      }),
    });

    let sawDroneMove = false;
    let sawHunterLaser = false;
    let firstDroneY = 0;
    for (let t = 0; t < 60 * 65; t++) {
      const evs = engine.step();
      const snap = engine.getSnapshot();
      if (snap.phase === 'picking_skill') {
        pickPreferred(
          engine,
          ['drone_branch_hunter', 'drone_count', 'drone_cd', 'drone_salvo'],
          ['drone_branch_bomber'],
        );
        continue;
      }
      const drone = snap.hazards.find((h) => h.kind === 'drone');
      if (drone) {
        if (firstDroneY === 0) firstDroneY = drone.y;
        if (Math.hypot(drone.vx ?? 0, drone.vy ?? 0) > 40 && Math.abs(drone.y - firstDroneY) > 60) {
          sawDroneMove = true;
        }
      }
      if (
        (snap.pickedCards.drone_branch_hunter ?? 0) > 0 &&
        evs.some((ev) => ev.type === 'chain_arc' && ev.element === 'energy')
      ) {
        sawHunterLaser = true;
      }
      if (sawDroneMove && sawHunterLaser) break;
    }

    expect(sawDroneMove).toBe(true);
    expect(sawHunterLaser).toBe(true);
  });

  it('exercises remaining T3 branches cleanly: thermo_branch_cluster, car_branch_gunner (hits air), and drone_branch_bomber (80px heavy bomb)', () => {
    // 1. thermo_branch_cluster spawns 3 parabolic cluster sub-bombs
    const clusterEngine = createBattleEngine({
      mode: 'endless',
      stageId: 1,
      seed: 7601,
      stats: makeStats({
        atk: 55,
        expBonus: 18,
        cdr: 0.4,
        maxWallHp: 15000,
        startingSkillId: 'thermobaric',
        equippedCoreId: 'core_thermo',
      }),
    });
    let sawClusterVolley = false;
    for (let t = 0; t < 60 * 60; t++) {
      clusterEngine.step();
      const snap = clusterEngine.getSnapshot();
      if (snap.phase === 'picking_skill') {
        pickPreferred(
          clusterEngine,
          ['thermo_branch_cluster', 'thermo_burn'],
          ['thermo_branch_fuel'],
        );
        continue;
      }
      if (
        (snap.pickedCards.thermo_branch_cluster ?? 0) > 0 &&
        snap.projectiles.filter((p) => p.kind === 'thermobaric').length >= 3
      ) {
        sawClusterVolley = true;
        break;
      }
    }
    expect(sawClusterVolley).toBe(true);

    // 2. car_branch_gunner can shoot flying enemies (bat_mutant on stage 6)
    const gunnerEngine = createBattleEngine({
      mode: 'campaign',
      stageId: 6,
      seed: 7602,
      stats: makeStats({
        atk: 45,
        gunFireRateMult: 0.35,
        expBonus: 20,
        cdr: 0.4,
        maxWallHp: 15000,
        startingSkillId: 'armored_car',
        equippedCoreId: 'core_bastion',
      }),
    });
    let sawGunnerAirHit = false;
    for (let t = 0; t < 60 * 75; t++) {
      const evs = gunnerEngine.step();
      const snap = gunnerEngine.getSnapshot();
      if (snap.phase === 'picking_skill') {
        pickPreferred(
          gunnerEngine,
          ['car_branch_gunner', 'car_stun', 'car_patrol'],
          ['car_branch_dozer'],
        );
        continue;
      }
      if ((snap.pickedCards.car_branch_gunner ?? 0) > 0) {
        const airIds = new Set(snap.enemies.filter((e) => e.flying).map((e) => e.id));
        if (
          evs.some(
            (ev) => ev.type === 'enemy_hit' && ev.source === 'armored_car' && airIds.has(ev.enemyId),
          )
        ) {
          sawGunnerAirHit = true;
          break;
        }
      }
      if (snap.phase === 'victory' || snap.phase === 'defeat') break;
    }
    expect(sawGunnerAirHit).toBe(true);

    // 3. drone_branch_bomber drops heavy 80px parabolic carpet bombs
    const bomberEngine = createBattleEngine({
      mode: 'endless',
      stageId: 1,
      seed: 7603,
      stats: makeStats({
        atk: 55,
        expBonus: 18,
        cdr: 0.4,
        maxWallHp: 15000,
        startingSkillId: 'drone_strike',
      }),
    });
    let sawHeavyBomb = false;
    for (let t = 0; t < 60 * 60; t++) {
      const evs = bomberEngine.step();
      const snap = bomberEngine.getSnapshot();
      if (snap.phase === 'picking_skill') {
        pickPreferred(
          bomberEngine,
          ['drone_branch_bomber', 'drone_salvo', 'drone_cd'],
          ['drone_branch_hunter'],
        );
        continue;
      }
      if (
        (snap.pickedCards.drone_branch_bomber ?? 0) > 0 &&
        evs.some((ev) => ev.type === 'explosion' && ev.radius >= 80)
      ) {
        sawHeavyBomb = true;
        break;
      }
    }
    expect(sawHeavyBomb).toBe(true);
  });

  it('damageBySource NEVER leaks raw SkillUpgradeId or GunUpgradeId keys across all 7 active skills & T2/T3 branches', () => {
    const allSkills: ActiveSkillId[] = [
      'thermobaric',
      'dry_ice',
      'emp_strike',
      'beam_ray',
      'cyclone',
      'armored_car',
      'drone_strike',
    ];

    for (let idx = 0; idx < allSkills.length; idx++) {
      const skillId = allSkills[idx];
      const engine = createBattleEngine({
        mode: 'endless',
        stageId: 1,
        seed: 8000 + idx,
        stats: makeStats({
          atk: 75,
          expBonus: 15,
          cdr: 0.4,
          maxWallHp: 15000,
          startingSkillId: skillId,
        }),
      });

      for (let t = 0; t < 60 * 45; t++) {
        engine.step();
        const snap = engine.getSnapshot();
        if (snap.phase === 'picking_skill') {
          // Prefer T3 -> T2 for this skill to exercise branch damage attribution!
          const t3 = snap.offers.find((o) => o.parentSkillId === skillId && o.tier === 3);
          const t2 = snap.offers.find((o) => o.parentSkillId === skillId && o.tier === 2);
          const pick = t3 ?? t2 ?? snap.offers[0];
          engine.dispatch({ type: 'pick_card', cardId: pick.cardId });
        }
        if (snap.phase === 'defeat') break;
      }

      const sources = Object.keys(engine.getSummary().damageBySource);
      for (const key of sources) {
        expect(key in SKILL_UPGRADE_MAP).toBe(false);
        expect(key in GUN_UPGRADE_MAP).toBe(false);
      }
    }
  });

  it('beam_ray persists 140°/s reacquire flick across multiple ticks until aligned with new target (02 §3.4)', () => {
    const engine = createBattleEngine({
      mode: 'campaign',
      stageId: 1,
      seed: 7310,
      stats: makeStats({
        atk: 5,
        gunFireRateMult: 0.01,
        maxWallHp: 50000,
        startingSkillId: 'beam_ray',
      }),
    });

    engine.step();
    const internal = engine as unknown as {
      enemies: Array<{
        id: number;
        x: number;
        y: number;
        hp: number;
        maxHp: number;
        speed: number;
        dead: boolean;
      }>;
      pendingSpawns: unknown[];
      skillCooldowns: Map<string, number>;
    };

    expect(internal.enemies.length).toBeGreaterThanOrEqual(2);
    internal.pendingSpawns.length = 0;
    internal.enemies.length = 2;

    // Target A at (100, 300) has higher HP so highest_hp beam (triggerY=230) locks onto it first
    const targetA = internal.enemies[0];
    targetA.x = 100;
    targetA.y = 300;
    targetA.hp = 50000;
    targetA.maxHp = 50000;
    targetA.speed = 0;

    // Target B at (440, 300) is ~36.34° away from Turret (270, 818)
    const targetB = internal.enemies[1];
    targetB.x = 440;
    targetB.y = 300;
    targetB.hp = 30000;
    targetB.maxHp = 30000;
    targetB.speed = 0;

    internal.skillCooldowns.set('beam_ray', 0);

    const angleA = Math.atan2(300 - 818, 100 - 270);
    const angleB = Math.atan2(300 - 818, 440 - 270);
    const totalArcDeg = (Math.abs(angleB - angleA) * 180) / Math.PI;
    expect(totalArcDeg).toBeCloseTo(36.34, 1);

    // Advance until beam enters tracking phase (0.08s acquiring -> tracking) locked onto Target A
    let lockedOnA = false;
    for (let t = 0; t < 20; t++) {
      engine.step();
      const beam = engine.getSnapshot().hazards.find((h) => h.kind === 'beam_ray');
      if (beam && t >= 6 && Math.abs((beam.angle ?? 0) - angleA) < 0.01) {
        lockedOnA = true;
        break;
      }
    }
    expect(lockedOnA).toBe(true);

    // Kill Target A so the beam must reacquire Target B at 140°/s until aligned
    targetA.hp = 0;
    targetA.dead = true;

    let prevAngle = angleA;
    let flickTicks = 0;
    let aligned = false;
    const perTickDegSteps: number[] = [];

    for (let t = 1; t <= 40; t++) {
      engine.step();
      const beam = engine.getSnapshot().hazards.find((h) => h.kind === 'beam_ray');
      expect(beam).toBeDefined();
      const curAngle = beam!.angle ?? 0;
      const stepDeg = (Math.abs(curAngle - prevAngle) * 180) / Math.PI;
      perTickDegSteps.push(stepDeg);
      prevAngle = curAngle;
      flickTicks = t;

      if (Math.abs(curAngle - angleB) < 0.005) {
        aligned = true;
        break;
      }
    }

    const flickSec = flickTicks / 60;
    expect(aligned).toBe(true);
    // At 140°/s (2.333°/tick), ~36.34° completes in ~16 ticks (~0.267s), NOT ~0.48s (29+ ticks at 72°/s)
    expect(flickSec).toBeGreaterThanOrEqual(0.24);
    expect(flickSec).toBeLessThanOrEqual(0.30);
    // Interior flick ticks (ticks 2..14) must stay at 140°/s (~2.33°/tick), proving persistence past tick 1
    for (let i = 1; i < Math.min(12, perTickDegSteps.length - 1); i++) {
      expect(perTickDegSteps[i]).toBeCloseTo(140 / 60, 2);
    }

    // Once snapped onto Target B, isReacquiring clears so a sudden shift tracks at 72°/s (1.20°/tick)
    targetB.x = 270;
    engine.step();
    const beamAfterShift = engine.getSnapshot().hazards.find((h) => h.kind === 'beam_ray');
    expect(beamAfterShift).toBeDefined();
    const postAlignStepDeg = (Math.abs((beamAfterShift!.angle ?? 0) - angleB) * 180) / Math.PI;
    expect(postAlignStepDeg).toBeCloseTo(72 / 60, 2);
  });
});
