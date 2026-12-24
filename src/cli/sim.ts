import {
  EQUIP_SLOTS,
  STAGES,
  type CardId,
  type CoreId,
  type EquipSlot,
  type GunSkinId,
} from '../data';
import {
  createBattleEngine,
  type BattleMode,
  type CombatStats,
  type RunSummary,
  type SkillOffer,
} from '../engine';
import {
  createInitialProfile,
  deriveCombatStats,
  type GemInstance,
  type PlayerProfile,
} from '../meta';

type PowerTier = 'blank' | 'early' | 'mid' | 'endgame';
type ArchetypeId = 'fire' | 'ice' | 'electric' | 'beam_drone' | 'gun_convoy';

const ARCHETYPES: readonly ArchetypeId[] = [
  'fire',
  'ice',
  'electric',
  'beam_drone',
  'gun_convoy',
];

const ARCHETYPE_PREFS: Record<
  ArchetypeId,
  {
    core: CoreId;
    priorityCards: readonly CardId[];
  }
> = {
  fire: {
    core: 'core_thermo',
    priorityCards: [
      'syn_spread_fire',
      'syn_thermo_nova',
      'syn_fire_tornado',
      'syn_melt_focus',
      'syn_napalm_drone',
      'syn_elemental_chaos',
      'thermobaric',
      'thermo_branch_fuel',
      'thermo_branch_cluster',
      'thermo_radius',
      'thermo_burn',
      'thermo_extra',
      'gun_explode',
      'cyclone',
      'beam_ray',
      'drone_strike',
      'gun_dmg',
      'gun_volley',
      'gun_burst',
      'gun_crit',
    ],
  },
  ice: {
    core: 'core_cryo',
    priorityCards: [
      'syn_frost_rifle',
      'syn_ice_shatter',
      'syn_blizzard_vortex',
      'syn_cryo_drone',
      'syn_prism_beam',
      'syn_elemental_chaos',
      'dry_ice',
      'ice_branch_boomerang',
      'ice_branch_beacon',
      'ice_extra',
      'ice_pierce',
      'ice_freeze_dur',
      'gun_pierce',
      'cyclone',
      'drone_strike',
      'beam_ray',
      'gun_dmg',
      'gun_volley',
      'gun_crit',
    ],
  },
  electric: {
    core: 'core_emp',
    priorityCards: [
      'syn_volt_rifle',
      'syn_arc_storm',
      'syn_thunder_vortex',
      'syn_emp_swarm',
      'syn_overcharge_beam',
      'syn_elemental_chaos',
      'emp_strike',
      'emp_branch_orb',
      'emp_branch_matrix',
      'emp_chain',
      'emp_cd',
      'emp_shock',
      'gun_ricochet',
      'drone_strike',
      'cyclone',
      'beam_ray',
      'gun_dmg',
      'gun_crit',
    ],
  },
  beam_drone: {
    core: 'core_emp',
    priorityCards: [
      'syn_orbital_laser',
      'syn_overcharge_beam',
      'syn_emp_swarm',
      'syn_melt_focus',
      'syn_gatling_overdrive',
      'syn_elemental_chaos',
      'beam_ray',
      'drone_strike',
      'beam_branch_focus',
      'beam_branch_sweep',
      'beam_dur',
      'beam_width',
      'beam_extra',
      'drone_branch_hunter',
      'drone_branch_bomber',
      'drone_salvo',
      'drone_cd',
      'drone_count',
      'emp_strike',
      'gun_dmg',
      'gun_volley',
      'gun_burst',
      'gun_crit',
    ],
  },
  gun_convoy: {
    core: 'core_bastion',
    priorityCards: [
      'syn_gatling_overdrive',
      'syn_shrapnel_storm',
      'syn_wind_blade',
      'syn_doomsday_convoy',
      'syn_tesla_ram',
      'syn_scorched_convoy',
      'gun_volley',
      'gun_burst',
      'gun_dmg',
      'gun_pierce',
      'gun_split',
      'gun_explode',
      'gun_crit',
      'armored_car',
      'car_branch_dozer',
      'car_branch_gunner',
      'car_fleet',
      'car_patrol',
      'car_stun',
      'cyclone',
      'cyclone_branch_vortex',
      'cyclone_size',
      'cyclone_dur',
    ],
  },
};

function buildTierStats(tier: PowerTier, archetype: ArchetypeId): CombatStats {
  const profile: PlayerProfile = createInitialProfile(1700000000000, '2026-12-24');

  if (tier === 'blank') {
    return deriveCombatStats(profile);
  }

  let atkLv = 1;
  let defLv = 1;
  let wallLv = 1;
  let skin: GunSkinId = 'standard_rifle';
  let core: CoreId | null = null;
  const gems: GemInstance[] = [];

  const addGem = (slot: EquipSlot, rarity: GemInstance['rarity'], affixId: GemInstance['affixId'], value: number) => {
    const uid = `sim_g_${gems.length}`;
    gems.push({ uid, slot, rarity, affixId, value, locked: true });
    const sockets = profile.equipment[slot].sockets;
    const emptyIdx = sockets.findIndex((s) => s === null);
    if (emptyIdx >= 0) sockets[emptyIdx] = uid;
  };

  if (tier === 'early') {
    // Around stage 5 progression
    atkLv = 5;
    defLv = 4;
    wallLv = 5;
    skin = 'standard_rifle';
    core = 'core_thermo';
    addGem('weapon', 'epic', 'atk_flat', 45);
    addGem('helmet', 'epic', 'crit_rate', 6);
    addGem('armor', 'epic', 'wall_hp_flat', 600);
    addGem('bracer', 'epic', 'atk_pct', 12);
    addGem('boots', 'epic', 'cd_reduce', 6);
    addGem('greaves', 'epic', 'boss_dmg', 22);
  } else if (tier === 'mid') {
    // Around stage 10–15 progression
    atkLv = 16;
    defLv = 12;
    wallLv = 14;
    skin = 'pulse_carbine';
    core = ARCHETYPE_PREFS[archetype].core;
    addGem('weapon', 'legendary', 'atk_flat', 85);
    addGem('weapon', 'legendary', 'atk_pct', 18);
    addGem('weapon', 'legendary', 'boss_dmg', 35);
    addGem('helmet', 'legendary', 'crit_rate', 9);
    addGem('helmet', 'legendary', 'cd_reduce', 9);
    addGem('helmet', 'legendary', 'crit_dmg', 48);
    addGem('armor', 'legendary', 'wall_hp_flat', 1100);
    addGem('armor', 'legendary', 'kill_heal_wall', 14);
    addGem('armor', 'legendary', 'wave_heal_pct', 5.5);
    addGem('bracer', 'legendary', 'atk_pct', 18);
    addGem('bracer', 'legendary', 'gun_pierce_plus', 1);
    addGem('bracer', 'legendary', 'debuff_dmg', 28);
    addGem('boots', 'legendary', 'cd_reduce', 9);
    addGem('boots', 'legendary', 'status_dur', 45);
    addGem('boots', 'legendary', 'teleport_chance', 3.0);
    addGem('greaves', 'legendary', 'close_range_dmg', 32);
    addGem('greaves', 'legendary', 'execute_chance', 1.8);
    addGem('greaves', 'legendary', 'fire_dmg', 28);
  } else if (tier === 'endgame') {
    // Stage 20 & Endless endgame build
    atkLv = 34;
    defLv = 26;
    wallLv = 26;
    skin = 'frostfire_twin';
    core = ARCHETYPE_PREFS[archetype].core;
    addGem('weapon', 'mythic', 'gun_volley_plus', 1);
    addGem('weapon', 'mythic', 'atk_pct', 28);
    addGem('weapon', 'mythic', 'boss_dmg', 55);
    addGem('weapon', 'mythic', 'crit_dmg', 75);
    addGem('weapon', 'mythic', 'atk_flat', 160);
    addGem('helmet', 'mythic', 'crit_rate', 14);
    addGem('helmet', 'mythic', 'cd_reduce', 13);
    addGem('helmet', 'mythic', 'crit_dmg', 75);
    addGem('helmet', 'mythic', 'energy_dmg', 42);
    addGem('armor', 'mythic', 'wall_hp_flat', 2000);
    addGem('armor', 'mythic', 'wall_immune_hits', 6);
    addGem('armor', 'mythic', 'kill_heal_wall', 24);
    addGem('armor', 'mythic', 'wave_heal_pct', 8);
    addGem('bracer', 'mythic', 'atk_pct', 28);
    addGem('bracer', 'mythic', 'gun_pierce_plus', 2);
    addGem('bracer', 'mythic', 'crit_rate', 14);
    addGem('bracer', 'mythic', 'debuff_dmg', 42);
    addGem('boots', 'mythic', 'cd_reduce', 13);
    addGem('boots', 'mythic', 'status_dur', 65);
    addGem('boots', 'mythic', 'full_hp_dmg', 38);
    addGem('boots', 'mythic', 'teleport_chance', 5.0);
    addGem('greaves', 'mythic', 'boss_dmg', 55);
    addGem('greaves', 'mythic', 'close_range_dmg', 48);
    addGem('greaves', 'mythic', 'execute_chance', 3.5);
    addGem('greaves', 'mythic', 'fire_dmg', 42);
  }

  for (const slot of EQUIP_SLOTS) {
    const isAtkSlot = slot === 'weapon' || slot === 'bracer' || slot === 'helmet';
    profile.equipment[slot].level = isAtkSlot ? atkLv : defLv;
  }
  profile.wallLevel = wallLv;
  profile.gems = gems;
  profile.equippedSkinId = skin;
  profile.unlockedSkins = ['standard_rifle', skin];
  if (core) {
    profile.equippedCoreId = core;
    profile.unlockedCores = [core];
  }

  return deriveCombatStats(profile);
}

function chooseBestOffer(offers: readonly SkillOffer[], archetype: ArchetypeId): {
  offer: SkillOffer;
  score: number;
} {
  const prefs = ARCHETYPE_PREFS[archetype].priorityCards;
  let bestOffer = offers[0];
  let bestScore = -1;

  for (let i = 0; i < offers.length; i++) {
    const o = offers[i];
    let score = 10;
    if (o.kind === 'synergy') score += 500;
    const idx = prefs.indexOf(o.cardId);
    if (idx >= 0) {
      score += 300 - idx * 8;
    } else if (o.kind === 'fallback') {
      score += o.cardId === 'fallback_atk' ? 40 : o.cardId === 'fallback_crit' ? 35 : 20;
    }
    if (score > bestScore) {
      bestScore = score;
      bestOffer = o;
    }
  }
  return { offer: bestOffer, score: bestScore };
}

interface SimRunResult {
  summary: RunSummary;
  ticks: number;
  timedOut: boolean;
}

function simulateRun(opts: {
  mode: BattleMode;
  stageId: number;
  seed: number;
  stats: CombatStats;
  archetype: ArchetypeId;
  maxTicks: number;
  stopAtEndlessWave?: number;
}): SimRunResult {
  const engine = createBattleEngine({
    mode: opts.mode,
    stageId: opts.stageId,
    seed: opts.seed,
    stats: opts.stats,
  });

  let ticks = 0;
  let timedOut = false;

  while (ticks < opts.maxTicks) {
    engine.step();
    ticks += 1;

    // Periodic sanity check & phase check
    const snap = engine.getSnapshot();
    if (
      Number.isNaN(snap.wallHp) ||
      Number.isNaN(snap.peakDps) ||
      Number.isNaN(snap.elapsedSec)
    ) {
      throw new Error(
        `NaN detected in simulation (mode=${opts.mode}, stage=${opts.stageId}, seed=${opts.seed}, tick=${ticks})`,
      );
    }

    if (snap.phase === 'victory' || snap.phase === 'defeat') {
      break;
    }

    if (
      opts.mode === 'endless' &&
      opts.stopAtEndlessWave !== undefined &&
      snap.wavesCleared >= opts.stopAtEndlessWave
    ) {
      break;
    }

    if (snap.phase === 'picking_skill') {
      if (snap.offers.length !== 3) {
        throw new Error(
          `Expected 3 skill offers, got ${snap.offers.length} (seed=${opts.seed}, tick=${ticks})`,
        );
      }
      let choice = chooseBestOffer(snap.offers, opts.archetype);
      if (choice.score < 100 && snap.rerollsLeft > 0) {
        engine.dispatch({ type: 'reroll_offers' });
        const afterReroll = engine.getSnapshot();
        choice = chooseBestOffer(afterReroll.offers, opts.archetype);
      }
      engine.dispatch({ type: 'pick_card', cardId: choice.offer.cardId });
    }
  }

  if (ticks >= opts.maxTicks) {
    timedOut = true;
  }

  const summary = engine.getSummary();
  if (
    Number.isNaN(summary.peakDps) ||
    Number.isNaN(summary.wallHpRatio) ||
    Number.isNaN(summary.durationSec)
  ) {
    throw new Error(`NaN in RunSummary (mode=${opts.mode}, stage=${opts.stageId})`);
  }

  return { summary, ticks, timedOut };
}

function runQuickSim(): void {
  const startMs = Date.now();
  const cases: {
    label: string;
    mode: BattleMode;
    stageId: number;
    tier: PowerTier;
    archetype: ArchetypeId;
    seed: number;
    stopAtEndlessWave?: number;
  }[] = [
    { label: 'Stage 1 (blank / fire)', mode: 'campaign', stageId: 1, tier: 'blank', archetype: 'fire', seed: 1001 },
    { label: 'Stage 5 Boss (early / electric)', mode: 'campaign', stageId: 5, tier: 'early', archetype: 'electric', seed: 1005 },
    { label: 'Stage 10 Boss (mid / ice)', mode: 'campaign', stageId: 10, tier: 'mid', archetype: 'ice', seed: 1010 },
    { label: 'Stage 15 Boss (mid / fire)', mode: 'campaign', stageId: 15, tier: 'mid', archetype: 'fire', seed: 1015 },
    { label: 'Stage 20 Boss (endgame / beam_drone)', mode: 'campaign', stageId: 20, tier: 'endgame', archetype: 'beam_drone', seed: 1020 },
    { label: 'Endless 20w (endgame / gun_convoy)', mode: 'endless', stageId: 1, tier: 'endgame', archetype: 'gun_convoy', seed: 2020, stopAtEndlessWave: 20 },
  ];

  console.log('=== Deadfire Quick Balance Sim (--quick) ===');
  console.log('| Scenario | Outcome | Waves | Lv | Kills | Duration | Peak DPS | Synergies |');
  console.log('| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: |');

  for (const c of cases) {
    const stats = buildTierStats(c.tier, c.archetype);
    const res = simulateRun({
      mode: c.mode,
      stageId: c.stageId,
      seed: c.seed,
      stats,
      archetype: c.archetype,
      maxTicks: 60 * 480,
      stopAtEndlessWave: c.stopAtEndlessWave,
    });
    const s = res.summary;
    const totalDmg = Object.values(s.damageBySource).reduce((a, b) => a + b, 0);
    if (totalDmg <= 0 || s.kills <= 0) {
      throw new Error(`Zero effective damage or kills in ${c.label}`);
    }
    if (res.timedOut) {
      throw new Error(`Simulation deadlock/timeout in ${c.label}`);
    }
    const outcome =
      c.mode === 'endless'
        ? s.wavesCleared >= (c.stopAtEndlessWave ?? 20)
          ? 'OK(20w+)'
          : `END(${s.wavesCleared}w)`
        : s.victory
          ? `WIN(${s.stars}*)`
          : 'LOSS';

    console.log(
      `| ${c.label} | ${outcome} | ${s.wavesCleared} | ${s.levelReached} | ${s.kills} | ${s.durationSec.toFixed(1)}s | ${s.peakDps} | ${s.synergiesTriggered} |`,
    );
  }

  const elapsedMs = Date.now() - startMs;
  console.log(`\nQuick sim PASSED in ${elapsedMs} ms (budget < 3000 ms).`);
}

function runFullSim(outputJson: boolean): void {
  const startMs = Date.now();
  const tiers: readonly PowerTier[] = ['blank', 'mid', 'endgame'];

  const tierStageRows: {
    tier: PowerTier;
    stageId: number;
    winRate: number;
    avgDurSec: number;
    avgLevel: number;
    avgPeakDps: number;
  }[] = [];

  const archetypeDpsMap: Record<ArchetypeId, number[]> = {
    fire: [],
    ice: [],
    electric: [],
    beam_drone: [],
    gun_convoy: [],
  };
  const archetypeWinMap: Record<ArchetypeId, { wins: number; total: number }> = {
    fire: { wins: 0, total: 0 },
    ice: { wins: 0, total: 0 },
    electric: { wins: 0, total: 0 },
    beam_drone: { wins: 0, total: 0 },
    gun_convoy: { wins: 0, total: 0 },
  };
  const archetypeEndlessWaves: Record<ArchetypeId, number[]> = {
    fire: [],
    ice: [],
    electric: [],
    beam_drone: [],
    gun_convoy: [],
  };

  // 1. Campaign matrix: 3 tiers x 20 stages x 5 archetypes
  for (const tier of tiers) {
    for (const st of STAGES) {
      let wins = 0;
      let durSum = 0;
      let lvSum = 0;
      let dpsSum = 0;

      for (let ai = 0; ai < ARCHETYPES.length; ai++) {
        const arch = ARCHETYPES[ai];
        const stats = buildTierStats(tier, arch);
        const seed = 10000 + st.id * 100 + ai * 7 + (tier === 'blank' ? 1 : tier === 'mid' ? 2 : 3);
        const res = simulateRun({
          mode: 'campaign',
          stageId: st.id,
          seed,
          stats,
          archetype: arch,
          maxTicks: 60 * 480,
        });
        if (res.timedOut) {
          throw new Error(`Timeout in full sim: tier=${tier} stage=${st.id} arch=${arch}`);
        }
        const s = res.summary;
        if (s.victory) wins += 1;
        durSum += s.durationSec;
        lvSum += s.levelReached;
        dpsSum += s.peakDps;

        archetypeWinMap[arch].total += 1;
        if (s.victory) archetypeWinMap[arch].wins += 1;
        if (tier === 'endgame') {
          archetypeDpsMap[arch].push(s.peakDps);
        }
      }

      tierStageRows.push({
        tier,
        stageId: st.id,
        winRate: wins / ARCHETYPES.length,
        avgDurSec: durSum / ARCHETYPES.length,
        avgLevel: lvSum / ARCHETYPES.length,
        avgPeakDps: Math.round(dpsSum / ARCHETYPES.length),
      });
    }
  }

  // 2. Endless regression: 3 tiers x 5 archetypes x 2 seeds (capped at 45 waves to keep runtime tight)
  const endlessByTier: Record<PowerTier, { avgWave: number; maxWave: number; avgDps: number }> = {
    blank: { avgWave: 0, maxWave: 0, avgDps: 0 },
    early: { avgWave: 0, maxWave: 0, avgDps: 0 },
    mid: { avgWave: 0, maxWave: 0, avgDps: 0 },
    endgame: { avgWave: 0, maxWave: 0, avgDps: 0 },
  };

  for (const tier of tiers) {
    let wSum = 0;
    let wMax = 0;
    let dSum = 0;
    let runs = 0;
    for (let ai = 0; ai < ARCHETYPES.length; ai++) {
      const arch = ARCHETYPES[ai];
      const stats = buildTierStats(tier, arch);
      for (let sIdx = 0; sIdx < 2; sIdx++) {
        const res = simulateRun({
          mode: 'endless',
          stageId: 1,
          seed: 50000 + ai * 31 + sIdx * 13 + (tier === 'blank' ? 1 : tier === 'mid' ? 2 : 3),
          stats,
          archetype: arch,
          maxTicks: 60 * 900,
          stopAtEndlessWave: 45,
        });
        const s = res.summary;
        wSum += s.wavesCleared;
        if (s.wavesCleared > wMax) wMax = s.wavesCleared;
        dSum += s.peakDps;
        runs += 1;
        if (tier === 'endgame') {
          archetypeEndlessWaves[arch].push(s.wavesCleared);
        }
      }
    }
    endlessByTier[tier] = {
      avgWave: Number((wSum / runs).toFixed(1)),
      maxWave: wMax,
      avgDps: Math.round(dSum / runs),
    };
  }

  // 3. Archetype stats & DPS variance
  const archetypeSummary = ARCHETYPES.map((arch) => {
    const dpsList = archetypeDpsMap[arch];
    const meanDps = dpsList.reduce((a, b) => a + b, 0) / Math.max(1, dpsList.length);
    const variance =
      dpsList.reduce((acc, v) => acc + (v - meanDps) * (v - meanDps), 0) /
      Math.max(1, dpsList.length);
    const stdDev = Math.sqrt(variance);
    const endWaves = archetypeEndlessWaves[arch];
    const avgEndless = endWaves.reduce((a, b) => a + b, 0) / Math.max(1, endWaves.length);
    return {
      archetype: arch,
      campaignWinRate: Number(
        ((archetypeWinMap[arch].wins / Math.max(1, archetypeWinMap[arch].total)) * 100).toFixed(1),
      ),
      endgameAvgPeakDps: Math.round(meanDps),
      endgameDpsStdDev: Math.round(stdDev),
      endgameAvgEndlessWave: Number(avgEndless.toFixed(1)),
    };
  });

  // Cross-archetype DPS CV%
  const archMeans = archetypeSummary.map((a) => a.endgameAvgPeakDps);
  const grandMean = archMeans.reduce((a, b) => a + b, 0) / archMeans.length;
  const crossVar =
    archMeans.reduce((acc, v) => acc + (v - grandMean) * (v - grandMean), 0) / archMeans.length;
  const crossCvPct = Number(((Math.sqrt(crossVar) / Math.max(1, grandMean)) * 100).toFixed(1));

  const elapsedMs = Date.now() - startMs;

  if (outputJson) {
    console.log(
      JSON.stringify(
        {
          elapsedMs,
          totalRuns: tiers.length * STAGES.length * ARCHETYPES.length + tiers.length * ARCHETYPES.length * 2,
          crossArchetypeDpsCvPct: crossCvPct,
          endlessByTier: {
            blank: endlessByTier.blank,
            mid: endlessByTier.mid,
            endgame: endlessByTier.endgame,
          },
          archetypeSummary,
          campaignMilestones: tierStageRows.filter((r) => [1, 5, 10, 15, 20].includes(r.stageId)),
        },
        null,
        2,
      ),
    );
    return;
  }

  console.log('=== Deadfire Full Balance Regression (--full) ===');
  console.log('\n### 1. Campaign Milestones (3 Tiers × 5 Archetypes)');
  console.log('| Tier | Stage | Win Rate | Avg Duration | Avg Level | Avg Peak DPS |');
  console.log('| --- | ---: | ---: | ---: | ---: | ---: |');
  for (const r of tierStageRows) {
    if (![1, 3, 5, 8, 10, 13, 15, 18, 20].includes(r.stageId)) continue;
    console.log(
      `| ${r.tier} | ${r.stageId} | ${(r.winRate * 100).toFixed(0)}% | ${r.avgDurSec.toFixed(1)}s | ${r.avgLevel.toFixed(1)} | ${r.avgPeakDps} |`,
    );
  }

  console.log('\n### 2. Tier Aggregate Campaign Pass Rate (All 20 Stages)');
  console.log('| Tier | Stages Cleared (>=60% WR) | Overall Win Rate | Endless Avg Wave | Endless Max Wave | Endless Avg Peak DPS |');
  console.log('| --- | ---: | ---: | ---: | ---: | ---: |');
  for (const tier of tiers) {
    const rows = tierStageRows.filter((r) => r.tier === tier);
    const cleared = rows.filter((r) => r.winRate >= 0.6).length;
    const avgWr = (rows.reduce((a, r) => a + r.winRate, 0) / rows.length) * 100;
    const end = endlessByTier[tier];
    console.log(
      `| ${tier} | ${cleared}/20 | ${avgWr.toFixed(1)}% | ${end.avgWave} | ${end.maxWave} | ${end.avgDps} |`,
    );
  }

  console.log('\n### 3. 5 Build Archetypes Comparison (Endgame DPS & Endless)');
  console.log('| Archetype | Campaign WR (All Tiers) | Endgame Avg Peak DPS | DPS StdDev | Endgame Endless Avg Wave |');
  console.log('| --- | ---: | ---: | ---: | ---: |');
  for (const a of archetypeSummary) {
    console.log(
      `| ${a.archetype} | ${a.campaignWinRate}% | ${a.endgameAvgPeakDps} | ${a.endgameDpsStdDev} | ${a.endgameAvgEndlessWave} |`,
    );
  }
  console.log(
    `\nCross-archetype Endgame DPS CV: ${crossCvPct}% | Total battles: ${tiers.length * STAGES.length * ARCHETYPES.length + tiers.length * ARCHETYPES.length * 2} | Elapsed: ${(elapsedMs / 1000).toFixed(2)}s`,
  );
}

const args = process.argv.slice(2);
if (args.includes('--full')) {
  runFullSim(args.includes('--json'));
} else {
  runQuickSim();
}
