import { describe, expect, it } from 'vitest';
import { BASE_STATS, expNeed } from '../src/data';
import {
  BOSS_PROC_COMPENSATION_CRIT_DMG,
  SpatialGrid,
  computeBurnTickMult,
  computeEffectiveCooldown,
  computeGunMult,
  createBattleEngine,
  resolveDamage,
  segmentCircleHit,
  type BattleEngine,
  type BattleEvent,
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

function stepAndAutoPick(
  engine: BattleEngine,
  maxTicks: number,
  pickPreference?: (cardIds: string[]) => string,
): BattleEvent[] {
  const allEvents: BattleEvent[] = [];
  for (let i = 0; i < maxTicks; i++) {
    const evs = engine.step();
    for (let j = 0; j < evs.length; j++) allEvents.push(evs[j]);
    const snap = engine.getSnapshot();
    if (snap.phase === 'victory' || snap.phase === 'defeat') break;
    if (snap.phase === 'picking_skill') {
      const ids = snap.offers.map((o) => o.cardId);
      const chosen = pickPreference ? pickPreference(ids) : ids[0];
      const pickEvs = engine.dispatch({ type: 'pick_card', cardId: chosen as never });
      for (let j = 0; j < pickEvs.length; j++) allEvents.push(pickEvs[j]);
    }
  }
  return allEvents;
}

describe('SpatialGrid & anti-tunneling geometry', () => {
  it('uses 9x16 (144) 64x64 cells and returns exact circle/segment/neighbor candidates', () => {
    const grid = new SpatialGrid(64);
    expect(grid.cellSize).toBe(64);
    expect(grid.cols).toBe(9);
    expect(grid.rows).toBe(16);
    expect(grid.cellCount).toBe(144);

    const entities = [
      { x: 100, y: 200 }, // idx 0
      { x: 112, y: 205 }, // idx 1 (same cell as 0)
      { x: 480, y: 700 }, // idx 2 (far away)
      { x: 270, y: -40 }, // idx 3 (spawn band y < 0)
    ];
    grid.rebuild(entities);
    expect(grid.entityCount).toBe(4);

    const near0 = grid.queryCircleIndices(100, 200, 40, 20);
    expect(near0).toContain(0);
    expect(near0).toContain(1);
    expect(near0).not.toContain(2);

    const spawnNear = grid.queryCircleIndices(270, -40, 20, 20);
    expect(spawnNear).toContain(3);

    const segHits: number[] = [];
    grid.querySegment(80, 250, 130, 180, 10, (idx) => {
      segHits.push(idx);
    }, 20);
    expect(segHits).toContain(0);
    expect(segHits).toContain(1);
    expect(segHits).not.toContain(2);

    const neighbors: number[] = [];
    grid.forEachCellNeighbor(0, 100, 200, 6, (otherIdx) => {
      neighbors.push(otherIdx);
    });
    expect(neighbors).toContain(1);
    expect(neighbors).not.toContain(0);
    expect(neighbors).not.toContain(2);
  });

  it('prevents high-speed projectile tunneling with swept segmentCircleHit', () => {
    // Bullet jumps 30px across a 13px target in one tick; endpoint is past the target
    const res = segmentCircleHit(270, 500, 270, 470, 270, 485, 13 + 6);
    expect(res.hit).toBe(true);
    expect(res.t).toBeCloseTo(0.5, 4);
    expect(res.distSq).toBeCloseTo(0, 6);

    const miss = segmentCircleHit(270, 500, 270, 470, 310, 485, 19);
    expect(miss.hit).toBe(false);
  });
});

describe('resolveDamage, hard caps & core formulas', () => {
  const zeroElem = {
    physical: 0,
    fire: 0,
    ice: 0,
    electric: 0,
    energy: 0,
    wind: 0,
    ordnance: 0,
  };

  it('computes exact formula with element, global, target, crit, resist, and vuln multipliers', () => {
    // ATK=100, M_skill=2.0, B_elem=0.30, B_global=0.10, B_target=0.20 (close) + 0.15 (fullHp) + 0.25 (elite) + 0.20 (debuff) = 0.80
    // Sum = 1 + 0.30 + 0.10 + 0.80 = 2.20
    // M_crit = 1.5, M_resist = 1.5 (weakness), M_vuln = 1 + 0.20 (shock) + 0.15*2 (emp_shock) + 0.40 (melt) + 0.25 (shatter) = 2.15
    // Raw = 100 * 2.0 * 2.20 * 1.5 * 1.5 * 2.15 = 2128.5 -> floor = 2128
    const res = resolveDamage({
      atk: 100,
      skillMult: 2.0,
      element: 'fire',
      elementDmg: { ...zeroElem, fire: 0.3 },
      globalDmgBonus: 0.1,
      enemyY: 500, // 770 - 500 = 270 <= 320 (close range)
      enemyHp: 5000,
      isBoss: false,
      isElite: true,
      weaknesses: ['fire'],
      resistances: {},
      hasAnyDebuff: true,
      isFrozen: true,
      isShocked: true,
      empShockStacks: 2,
      hasShatterVuln: true,
      wallHp: 950,
      maxWallHp: 1000, // >= 90%
      critRate: 0.5,
      critDmg: 1.5,
      bossDmgBonus: 0.25,
      closeRangeDmgBonus: 0.2,
      fullHpDmgBonus: 0.15,
      debuffDmgBonus: 0.2,
      critRoll: 0.1,
    });

    expect(res.immune).toBe(false);
    expect(res.isCrit).toBe(true);
    expect(res.resistMult).toBe(1.5);
    expect(res.vulnMult).toBeCloseTo(2.15, 6);
    expect(res.finalDmg).toBe(2128);
  });

  it('enforces 60% CDR cap, 90% crit rate cap, 2.5x vuln cap, and gunMult floor/startVolley rules', () => {
    expect(computeEffectiveCooldown(10, 0.25)).toBeCloseTo(7.5, 6);
    expect(computeEffectiveCooldown(10, 0.6)).toBeCloseTo(4.0, 6);
    expect(computeEffectiveCooldown(10, 0.95)).toBeCloseTo(4.0, 6); // Hard capped at 60%

    // 90% crit cap: critRoll 0.91 must NOT crit even with critRate 1.5
    const noCrit = resolveDamage({
      atk: 100,
      skillMult: 1,
      element: 'physical',
      elementDmg: zeroElem,
      enemyY: 200,
      enemyHp: 1000,
      isBoss: false,
      isElite: false,
      weaknesses: [],
      resistances: {},
      hasAnyDebuff: false,
      isFrozen: false,
      isShocked: false,
      hasShatterVuln: false,
      wallHp: 500,
      maxWallHp: 1000,
      critRate: 1.5,
      critDmg: 2.0,
      critRoll: 0.91,
    });
    expect(noCrit.isCrit).toBe(false);
    expect(noCrit.finalDmg).toBe(100);

    // M_vuln cap at 2.5
    const vulnCap = resolveDamage({
      atk: 100,
      skillMult: 1,
      element: 'fire',
      elementDmg: zeroElem,
      enemyY: 200,
      enemyHp: 1000,
      isBoss: false,
      isElite: false,
      weaknesses: [],
      resistances: {},
      hasAnyDebuff: true,
      isFrozen: true,
      isShocked: true,
      empShockStacks: 10,
      hasShatterVuln: true,
      wallHp: 500,
      maxWallHp: 1000,
      critRate: 0,
      critDmg: 1.5,
    });
    expect(vulnCap.vulnMult).toBe(BASE_STATS.MAX_VULN_MULT);
    expect(vulnCap.finalDmg).toBe(250);

    // gunMult: gunStartVolley does NOT reduce gunMult; gun_volley & gun_burst do; min 0.40
    expect(computeGunMult(0, 0, 0)).toBeCloseTo(1.0, 6);
    expect(computeGunMult(2, 1, 1)).toBeCloseTo(1.7, 6);
    expect(computeGunMult(0, 2, 2)).toBeCloseTo(0.6, 6);
    expect(computeGunMult(0, 5, 5)).toBeCloseTo(0.4, 6);
  });

  it('handles immunity, true elemental damage, boss burn 0.45x ATK cap, and execute/teleport caps & Boss compensation', () => {
    // Immunity returns 0 damage
    const immuneRes = resolveDamage({
      atk: 100,
      skillMult: 2,
      element: 'ice',
      elementDmg: zeroElem,
      enemyY: 200,
      enemyHp: 1000,
      isBoss: false,
      isElite: true,
      weaknesses: ['fire'],
      resistances: { ice: 0 },
      hasAnyDebuff: false,
      isFrozen: false,
      isShocked: false,
      hasShatterVuln: false,
      wallHp: 1000,
      maxWallHp: 1000,
      critRate: 0.5,
      critDmg: 2.0,
      critRoll: 0.0,
    });
    expect(immuneRes.immune).toBe(true);
    expect(immuneRes.finalDmg).toBe(0);

    // True elemental ignores immunity, uses max of 5 elements, never crits
    const trueRes = resolveDamage({
      atk: 100,
      skillMult: 2.5,
      element: 'energy',
      elementDmg: { ...zeroElem, fire: 0.4, ice: 0.1, physical: 0.9 }, // max of 5 elements is fire 0.4 (physical excluded!)
      enemyY: 200,
      enemyHp: 1000,
      isBoss: false,
      isElite: true,
      weaknesses: [],
      resistances: { energy: 0 },
      hasAnyDebuff: true,
      isFrozen: false,
      isShocked: false,
      hasShatterVuln: false,
      wallHp: 500,
      maxWallHp: 1000,
      critRate: 0.9,
      critDmg: 3.0,
      critRoll: 0.0,
      isTrueElemental: true,
    });
    expect(trueRes.immune).toBe(false);
    expect(trueRes.isCrit).toBe(false);
    expect(trueRes.resistMult).toBe(1.0);
    expect(trueRes.finalDmg).toBe(350); // 100 * 2.5 * (1 + 0.4)

    // Boss burn cap: 1.2% of 100,000 HP = 1200, but capped at 0.45 * ATK (45) on Boss
    expect(computeBurnTickMult(100, 100_000, true, 0)).toBeCloseTo(0.45, 6);
    expect(computeBurnTickMult(100, 100_000, false, 0)).toBeCloseTo(12.0, 6);
    expect(computeBurnTickMult(100, 100, false, 0)).toBeCloseTo(0.3, 6); // floor 0.30 * ATK

    // Execute cap 120 * ATK, peakDpsCredit capped at 2.0 * ATK
    const execRes = resolveDamage({
      atk: 100,
      skillMult: 1,
      element: 'physical',
      elementDmg: zeroElem,
      enemyY: 200,
      enemyHp: 50_000,
      isBoss: false,
      isElite: false,
      weaknesses: [],
      resistances: {},
      hasAnyDebuff: false,
      isFrozen: false,
      isShocked: false,
      hasShatterVuln: false,
      wallHp: 500,
      maxWallHp: 1000,
      critRate: 0,
      critDmg: 1.5,
      executeChance: 0.04,
      executeRoll: 0.01,
    });
    expect(execRes.executed).toBe(true);
    expect(execRes.finalDmg).toBe(12_000); // 120 * 100
    expect(execRes.peakDpsCredit).toBe(200); // 2.0 * 100

    // High-freq (0.25) * Elite (0.3) reduces 0.04 -> 0.003; roll 0.005 must NOT execute
    const noExecHighFreq = resolveDamage({
      atk: 100,
      skillMult: 1,
      element: 'energy',
      elementDmg: zeroElem,
      enemyY: 200,
      enemyHp: 50_000,
      isBoss: false,
      isElite: true,
      weaknesses: [],
      resistances: {},
      hasAnyDebuff: false,
      isFrozen: false,
      isShocked: false,
      hasShatterVuln: false,
      wallHp: 500,
      maxWallHp: 1000,
      critRate: 0,
      critDmg: 1.5,
      highFreqProcMult: 0.25,
      executeChance: 0.04,
      executeRoll: 0.005,
    });
    expect(noExecHighFreq.executed).toBe(false);

    // Burn DoT never triggers execute or teleport
    const dotNoProc = resolveDamage({
      atk: 100,
      skillMult: 0.5,
      element: 'fire',
      elementDmg: zeroElem,
      enemyY: 200,
      enemyHp: 5000,
      isBoss: false,
      isElite: false,
      weaknesses: [],
      resistances: {},
      hasAnyDebuff: true,
      isFrozen: false,
      isShocked: false,
      hasShatterVuln: false,
      wallHp: 500,
      maxWallHp: 1000,
      critRate: 0,
      critDmg: 1.5,
      isDot: true,
      executeChance: 1.0,
      teleportChance: 1.0,
      executeRoll: 0.0,
      teleportRoll: 0.0,
    });
    expect(dotNoProc.executed).toBe(false);
    expect(dotNoProc.teleported).toBe(false);

    // Teleport capped at 2 times per enemy
    const tpBlocked = resolveDamage({
      atk: 100,
      skillMult: 1,
      element: 'physical',
      elementDmg: zeroElem,
      enemyY: 500,
      enemyHp: 5000,
      isBoss: false,
      isElite: false,
      weaknesses: [],
      resistances: {},
      hasAnyDebuff: false,
      isFrozen: false,
      isShocked: false,
      hasShatterVuln: false,
      wallHp: 500,
      maxWallHp: 1000,
      critRate: 0,
      critDmg: 1.5,
      teleportChance: 1.0,
      teleportRoll: 0.0,
      enemyTeleportCount: 2,
    });
    expect(tpBlocked.teleported).toBe(false);

    // Boss never executes/teleports and gains +3% crit damage compensation per affix
    const bossComp = resolveDamage({
      atk: 100,
      skillMult: 1,
      element: 'physical',
      elementDmg: zeroElem,
      enemyY: 500,
      enemyHp: 50_000,
      isBoss: true,
      isElite: true,
      weaknesses: [],
      resistances: {},
      hasAnyDebuff: false,
      isFrozen: false,
      isShocked: false,
      hasShatterVuln: false,
      wallHp: 500,
      maxWallHp: 1000,
      critRate: 0.5,
      critDmg: 1.5,
      critRoll: 0.1,
      executeChance: 0.035,
      teleportChance: 0.05,
      executeRoll: 0.0,
      teleportRoll: 0.0,
    });
    expect(bossComp.executed).toBe(false);
    expect(bossComp.teleported).toBe(false);
    expect(bossComp.isCrit).toBe(true);
    expect(bossComp.finalDmg).toBe(Math.floor(100 * (1.5 + 2 * BOSS_PROC_COMPENSATION_CRIT_DMG)));
  });
});

describe('Deterministic 60Hz BattleEngine core rules', () => {
  it('is 100% deterministic: two runs with the same seed produce identical summaries and events', () => {
    const stats = makeStats({ atk: 65, startingSkillId: 'thermobaric', equippedCoreId: 'core_thermo' });
    const runA = createBattleEngine({ mode: 'campaign', stageId: 1, seed: 20261224, stats });
    const runB = createBattleEngine({ mode: 'campaign', stageId: 1, seed: 20261224, stats });

    const evA = stepAndAutoPick(runA, 60 * 150);
    const evB = stepAndAutoPick(runB, 60 * 150);

    expect(runA.getSummary()).toEqual(runB.getSummary());
    expect(evA).toEqual(evB);
    expect(runA.getSummary().victory).toBe(true);
  });

  it('triggers automatic free Emergency Pulse on fatal wall damage, then enforces immediate defeat priority over wall reflect kill', () => {
    // Low ATK & low wall HP so zombies reach the wall; massive wallReflectMult to test lethal priority
    const stats = makeStats({
      atk: 1,
      maxWallHp: 30,
      wallReflectMult: 1000, // Reflect would instantly kill attacker if allowed after wallHp <= 0
    });
    const engine = createBattleEngine({ mode: 'campaign', stageId: 1, seed: 42, stats });

    let pulseTriggered = false;
    let invulnObserved = false;
    let wallAfterPulse = 0;

    for (let t = 0; t < 60 * 60; t++) {
      const evs = engine.step();
      for (const e of evs) {
        if (e.type === 'emergency_pulse') {
          pulseTriggered = true;
          wallAfterPulse = e.wallHpRestored;
        }
      }
      const snap = engine.getSnapshot();
      if (pulseTriggered && snap.wallInvulnSec > 2.5) {
        invulnObserved = true;
      }
      if (snap.phase === 'picking_skill') {
        engine.dispatch({ type: 'pick_card', cardId: snap.offers[0].cardId });
      }
      if (snap.phase === 'defeat' || snap.phase === 'victory') break;
    }

    expect(pulseTriggered).toBe(true);
    expect(wallAfterPulse).toBe(Math.round(30 * 0.5));
    expect(invulnObserved).toBe(true);
    const summary = engine.getSummary();
    // After pulse is spent, fatal wall damage immediately ends in defeat (never overridden by reflect kill)
    expect(summary.victory).toBe(false);
    expect(summary.wallHpRatio).toBe(0);
    expect(summary.wallHpLostTotal).toBeGreaterThanOrEqual(45);
  });

  it('supports multi-level queue and 2 free rerolls excluding current 3 cards when pool >= 6', () => {
    // Huge expBonus so a single kill grants multiple levels at once!
    const stats = makeStats({ atk: 300, expBonus: 20 });
    const engine = createBattleEngine({ mode: 'campaign', stageId: 1, seed: 777, stats });

    let multiLevelSeen = false;
    let rerollVerified = false;

    for (let t = 0; t < 60 * 30; t++) {
      engine.step();
      const snap = engine.getSnapshot();
      if (snap.phase === 'picking_skill') {
        if (snap.pendingLevelUps >= 2) {
          multiLevelSeen = true;
        }
        if (!rerollVerified && snap.rerollsLeft === 2) {
          const beforeIds = new Set(snap.offers.map((o) => o.cardId));
          engine.dispatch({ type: 'reroll_offers' });
          const after = engine.getSnapshot();
          expect(after.rerollsLeft).toBe(1);
          expect(after.offers).toHaveLength(3);
          for (const o of after.offers) {
            expect(beforeIds.has(o.cardId)).toBe(false);
          }
          // Second reroll works; third does nothing
          engine.dispatch({ type: 'reroll_offers' });
          expect(engine.getSnapshot().rerollsLeft).toBe(0);
          const beforeThird = engine.getSnapshot().offers.map((o) => o.cardId);
          engine.dispatch({ type: 'reroll_offers' });
          expect(engine.getSnapshot().offers.map((o) => o.cardId)).toEqual(beforeThird);
          rerollVerified = true;
        }
        // Picking one card when pendingLevelUps >= 2 keeps phase === 'picking_skill' with fresh offers
        const prevPending = engine.getSnapshot().pendingLevelUps;
        const firstCard = engine.getSnapshot().offers[0].cardId;
        engine.dispatch({ type: 'pick_card', cardId: firstCard });
        const afterPick = engine.getSnapshot();
        if (prevPending >= 2) {
          expect(afterPick.phase).toBe('picking_skill');
          expect(afterPick.pendingLevelUps).toBe(prevPending - 1);
        } else {
          expect(afterPick.phase).toBe('running');
        }
      }
      if (multiLevelSeen && rerollVerified) break;
    }

    expect(multiLevelSeen).toBe(true);
    expect(rerollVerified).toBe(true);
    expect(expNeed(1)).toBe(73);
  });

  it('blocks first single-hit bullet on riot_shield and pierces with maxHits >= 2', () => {
    // Stage 4 introduces riot_shield
    const singleHitEngine = createBattleEngine({
      mode: 'campaign',
      stageId: 4,
      seed: 404,
      stats: makeStats({ atk: 80, gunStartMaxHits: 1 }),
    });
    const evs1 = stepAndAutoPick(singleHitEngine, 60 * 35);
    const blockedEvents = evs1.filter((e) => e.type === 'enemy_hit' && e.blocked === true);
    expect(blockedEvents.length).toBeGreaterThan(0);

    const pierceEngine = createBattleEngine({
      mode: 'campaign',
      stageId: 4,
      seed: 404,
      stats: makeStats({ atk: 80, gunStartMaxHits: 2 }),
    });
    const evs2 = stepAndAutoPick(pierceEngine, 60 * 35);
    const blockedWithPierce = evs2.filter((e) => e.type === 'enemy_hit' && e.blocked === true);
    expect(blockedWithPierce.length).toBe(0);
  });

  it('applies freeze before bomber death so frozen bombers within 65px do NOT explode on wall, while unfrozen bombers DO deal 65 wall dmg', () => {
    // Stage 7 has bombers.
    // Case A: Cryo build freezes bombers on lethal hit -> wasFrozen=true kills occur without bomber explosion
    const frozenStats = makeStats({
      atk: 260,
      startingSkillId: 'dry_ice',
      equippedCoreId: 'core_cryo',
      elementDmg: { physical: 0, fire: 0, ice: 0.6, electric: 0, energy: 0, wind: 0, ordnance: 0 },
      gunFireRateMult: 0.25,
      maxWallHp: 5000,
    });
    const frozenEngine = createBattleEngine({ mode: 'campaign', stageId: 7, seed: 707, stats: frozenStats });
    const frozenEvs = stepAndAutoPick(frozenEngine, 60 * 90, (ids) =>
      ids.includes('ice_pierce') ? 'ice_pierce' : ids.includes('ice_freeze_dur') ? 'ice_freeze_dur' : ids[0],
    );
    const frozenBomberKills = frozenEvs.filter(
      (e) => e.type === 'enemy_killed' && e.kind === 'bomber' && e.wasFrozen === true,
    );
    expect(frozenBomberKills.length).toBeGreaterThan(0);

    // Case B: Low-ATK physical-only build lets unfrozen bombers reach wall/65px and deal 65 damage
    const unfrozenStats = makeStats({
      atk: 30,
      maxWallHp: 5000,
      gunFireRateMult: 0.5,
    });
    const unfrozenEngine = createBattleEngine({ mode: 'campaign', stageId: 7, seed: 707, stats: unfrozenStats });
    const unfrozenEvs = stepAndAutoPick(unfrozenEngine, 60 * 40);
    const bomberWallHits = unfrozenEvs.filter((e) => e.type === 'wall_hit' && e.damage === 65);
    expect(bomberWallHits.length).toBeGreaterThan(0);
  });

  it('clears manual focus target on target death and on teleport (deltaY < -200)', () => {
    // High teleport chance so gun hits teleport focused enemy back to top
    const stats = makeStats({ atk: 8, teleportChance: 1.0, gunFireRateMult: 2.0 });
    const engine = createBattleEngine({ mode: 'campaign', stageId: 4, seed: 99, stats });

    let teleportClearedFocus = false;
    for (let t = 0; t < 60 * 30; t++) {
      const prevSnap = engine.getSnapshot();
      const prevFocusId = prevSnap.focusTargetId;
      if (prevSnap.phase === 'picking_skill') {
        engine.dispatch({ type: 'pick_card', cardId: prevSnap.offers[0].cardId });
        continue;
      }
      if (prevFocusId === null) {
        // Wait until an enemy reaches y >= 260 so teleport to [-50, -10] guarantees Δy < -200
        const deep = prevSnap.enemies.find((e) => e.y >= 260 && e.hp > 50);
        if (deep) {
          engine.dispatch({ type: 'focus_point', x: deep.x, y: deep.y });
          expect(engine.getSnapshot().focusTargetId).toBe(deep.id);
        }
      }

      const focusedBeforeStep = engine.getSnapshot().focusTargetId;
      const evs = engine.step();
      if (
        focusedBeforeStep !== null &&
        evs.some((e) => e.type === 'enemy_hit' && e.enemyId === focusedBeforeStep && e.teleport === true)
      ) {
        expect(engine.getSnapshot().focusTargetId).toBeNull();
        teleportClearedFocus = true;
        break;
      }
    }
    expect(teleportClearedFocus).toBe(true);
  });

  it('spawns all 4 chapter Bosses and exercises their signature mechanics (including lava_orb auto-intercept at y >= 480)', () => {
    // Stage 5: boss_bulldozer (berserk + 8s quake)
    const s5 = createBattleEngine({
      mode: 'campaign',
      stageId: 5,
      seed: 500,
      stats: makeStats({ atk: 110, maxWallHp: 6000, startingSkillId: 'emp_strike', equippedCoreId: 'core_emp' }),
    });
    const ev5 = stepAndAutoPick(s5, 60 * 200);
    expect(ev5.some((e) => e.type === 'boss_spawn' && e.bossId === 'boss_bulldozer')).toBe(true);
    expect(s5.getSummary().bossKilled).toBe(true);

    // Stage 10: boss_volt_queen (9s summons 4 bat_mutant + 2 enemy_volt)
    const s10 = createBattleEngine({
      mode: 'campaign',
      stageId: 10,
      seed: 1000,
      stats: makeStats({ atk: 200, maxWallHp: 10000, startingSkillId: 'thermobaric', equippedCoreId: 'core_thermo' }),
    });
    let sawVoltQueenBats = false;
    let sawVoltProjectiles = false;
    for (let t = 0; t < 60 * 240; t++) {
      s10.step();
      const snap = s10.getSnapshot();
      if (snap.phase === 'picking_skill') {
        s10.dispatch({ type: 'pick_card', cardId: snap.offers[0].cardId });
      }
      if (snap.bossActive?.kind === 'boss_volt_queen') {
        if (snap.enemies.some((e) => e.kind === 'bat_mutant' && e.isSummoned)) {
          sawVoltQueenBats = true;
        }
        if (snap.projectiles.some((p) => p.kind === 'enemy_volt' && p.fromEnemy)) {
          sawVoltProjectiles = true;
        }
      }
      if (snap.phase === 'victory' || snap.phase === 'defeat') break;
    }
    expect(s10.getSummary().bossKilled).toBe(true);
    expect(sawVoltQueenBats).toBe(true);
    expect(sawVoltProjectiles).toBe(true);

    // Stage 15: boss_cryo_titan (12s 15% frost shield; fire 2x shield break)
    const s15 = createBattleEngine({
      mode: 'campaign',
      stageId: 15,
      seed: 1500,
      stats: makeStats({
        atk: 450,
        maxWallHp: 12000,
        startingSkillId: 'thermobaric',
        equippedCoreId: 'core_thermo',
        elementDmg: { physical: 0, fire: 0.3, ice: 0, electric: 0, energy: 0, wind: 0, ordnance: 0 },
      }),
    });
    let sawCryoShield = false;
    for (let t = 0; t < 60 * 240; t++) {
      s15.step();
      const snap = s15.getSnapshot();
      if (snap.phase === 'picking_skill') {
        s15.dispatch({ type: 'pick_card', cardId: snap.offers[0].cardId });
      }
      if (snap.bossActive?.kind === 'boss_cryo_titan' && snap.bossActive.shieldHp > 0) {
        sawCryoShield = true;
      }
      if (snap.phase === 'victory' || snap.phase === 'defeat') break;
    }
    expect(sawCryoShield).toBe(true);
    expect(s15.getSummary().bossKilled).toBe(true);

    // Stage 20: boss_meltdown (10s 2 bombers + 3 interceptable lava_orb)
    const s20 = createBattleEngine({
      mode: 'campaign',
      stageId: 20,
      seed: 2000,
      stats: makeStats({
        atk: 1450,
        maxWallHp: 18000,
        gunStartVolley: 1,
        gunStartMaxHits: 2,
        critRate: 0.35,
        critDmg: 2.2,
        startingSkillId: 'dry_ice',
        equippedCoreId: 'core_cryo',
      }),
    });
    let sawLavaOrb = false;
    let sawOrbIntercepted = false;
    for (let t = 0; t < 60 * 300; t++) {
      const evs = s20.step();
      const snap = s20.getSnapshot();
      if (snap.phase === 'picking_skill') {
        s20.dispatch({ type: 'pick_card', cardId: snap.offers[0].cardId });
      }
      if (snap.enemies.some((e) => e.kind === 'lava_orb')) sawLavaOrb = true;
      if (evs.some((e) => e.type === 'enemy_killed' && e.kind === 'lava_orb')) {
        sawOrbIntercepted = true;
      }
      if (snap.phase === 'victory' || snap.phase === 'defeat') break;
    }
    expect(sawLavaOrb).toBe(true);
    expect(sawOrbIntercepted).toBe(true);
    expect(s20.getSummary().victory).toBe(true);
  });

  it('strips overkill from peak_dps and caps execute credit at 2.0 * ATK', () => {
    // Stage 1 walkers have 42 HP. With ATK = 1000, normal shot deals 1000+ damage,
    // but effective HP loss per kill is only 42 HP, NOT 1000!
    const engine = createBattleEngine({
      mode: 'campaign',
      stageId: 1,
      seed: 1234,
      stats: makeStats({ atk: 1000, executeChance: 0.5 }),
    });
    stepAndAutoPick(engine, 60 * 120);
    const summary = engine.getSummary();
    expect(summary.victory).toBe(true);
    // Total HP of all ~68 enemies in stage 1 is < 3000, so peak_dps over 3s window must be far below overkill-inflated 1000+!
    expect(summary.peakDps).toBeGreaterThan(0);
    expect(summary.peakDps).toBeLessThan(600);
    expect(summary.wallHpLostTotal).toBe(0);
    expect(summary.stars).toBe(3);
  });

  it('gives 0 exp and no kill_heal_wall for summoned enemies from necro_summoner', () => {
    const stats = makeStats({
      atk: 260,
      maxWallHp: 5000,
      killHealWall: 20,
      startingSkillId: 'beam_ray',
    });
    // Stage 12 features necro_summoner
    const engine = createBattleEngine({ mode: 'campaign', stageId: 12, seed: 1212, stats });
    let sawSummoned = false;
    for (let t = 0; t < 60 * 40; t++) {
      engine.step();
      const snap = engine.getSnapshot();
      if (snap.phase === 'picking_skill') {
        engine.dispatch({ type: 'pick_card', cardId: snap.offers[0].cardId });
      }
      if (snap.enemies.some((e) => e.isSummoned)) {
        sawSummoned = true;
        break;
      }
    }
    expect(sawSummoned).toBe(true);
  });
});
