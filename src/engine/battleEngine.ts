import {
  ACTIVE_SKILL_MAP,
  BASE_STATS,
  BOSS_MAP,
  BOSS_ROTATION,
  MONSTER_MAP,
  SKILL_MECHANICS_REGISTRY,
  STAGE_MAP,
  SYNERGY_MAP,
  computeCarTriggerY,
  computeGunTriggerY,
  computeSkillTriggerY,
  endlessCount,
  endlessHp,
  expNeed,
  waveCount,
  type ActiveSkillId,
  type BossId,
  type CardId,
  type ElementType,
  type EnemyKindId,
  type MonsterId,
  type SynergyId,
} from '../data';
import {
  computeBurnTickMult,
  computeEffectiveCooldown,
  computeGunMult,
  resolveDamage,
} from './damage';
import { drawSkillOffers, getSkillRank } from './offers';
import { createRng, nextFloat, nextInt, type RngState } from './rng';
import { SpatialGrid, segmentCircleHit } from './spatialGrid';
import type {
  ActiveSkillState,
  BattleAction,
  BattleConfig,
  BattleEngine,
  BattleEvent,
  BattlePhase,
  BattleSnapshot,
  BossHudSnapshot,
  EnemySnapshot,
  HazardKind,
  HazardSnapshot,
  ProjectileKind,
  ProjectileSnapshot,
  RunSummary,
  SkillOffer,
} from './types';

const DT = 1 / 60;
const PEAK_DPS_WINDOW_TICKS = 180; // 3.0 seconds at 60Hz

const ENDLESS_BASE_POOL: readonly { id: MonsterId; weight: number }[] = [
  { id: 'walker', weight: 30 },
  { id: 'runner', weight: 22 },
  { id: 'riot_shield', weight: 12 },
  { id: 'spitter', weight: 10 },
  { id: 'bomber', weight: 12 },
  { id: 'bat_mutant', weight: 14 },
];

const ENDLESS_ELITES: readonly MonsterId[] = [
  'frost_brute',
  'pyro_hulk',
  'volt_stalker',
  'necro_summoner',
];

interface EnemyInternal {
  id: number;
  kind: EnemyKindId;
  name: string;
  waveNum: number;
  x: number;
  y: number;
  vx: number;
  vy: number;
  radius: number;
  hp: number;
  maxHp: number;
  shieldHp: number;
  maxShieldHp: number;
  shieldTimer: number;
  speed: number;
  wallDmg: number;
  attackIntervalS: number;
  attackTimer: number;
  expDrop: number;
  flying: boolean;
  isBoss: boolean;
  isElite: boolean;
  isSummoned: boolean;
  isRanged: boolean;
  weaknesses: readonly ElementType[];
  resistances: Readonly<Partial<Record<ElementType, number>>>;
  // Special flags
  shieldBlockReady: boolean;
  specialTimer: number;
  berserkTriggered: boolean;
  berserkRemaining: number;
  // Statuses
  burnRemaining: number;
  burnTickTimer: number;
  burnDmgMult: number;
  spreadFireTimer: number;
  freezeRemaining: number;
  shockRemaining: number;
  slowRemaining: number;
  slowFactor: number;
  stunRemaining: number;
  shatterVulnRemaining: number;
  knockbackImmuneRemaining: number;
  teleportCount: number;
  frostStacks: number;
  meltFocusRingCd: number;
  chaosTimer: number;
  animPhase: number;
  dead: boolean;
  selfDestructed: boolean;
}

interface ProjectileInternal {
  id: number;
  kind: ProjectileKind;
  element: ElementType;
  x: number;
  y: number;
  prevX: number;
  prevY: number;
  vx: number;
  vy: number;
  angle: number;
  radius: number;
  fromEnemy: boolean;
  // Player projectile fields
  source: string;
  mult: number;
  maxHits: number;
  hitsDone: number;
  hitIds: Set<number>;
  ricochetsLeft: number;
  canSplit: boolean;
  canExplode: boolean;
  explodeRadius: number;
  explodeMult: number;
  isGunBullet: boolean;
  gunCritRateBonus: number;
  gunCritDmgBonus: number;
  targetX?: number;
  targetY?: number;
  // Enemy projectile fields
  wallDmg: number;
  // Lifetime
  ttl: number;
  dead: boolean;
}

interface HazardInternal {
  id: number;
  kind: HazardKind;
  element: ElementType;
  x: number;
  y: number;
  x2?: number;
  y2?: number;
  vx: number;
  vy: number;
  radius: number;
  width: number;
  angle: number;
  remainingSec: number;
  durationSec: number;
  tickTimer: number;
  tickInterval: number;
  auxTimer: number;
  auxTimer2: number;
  mult: number;
  source: string;
  pullSpeed: number;
  shotsLeft: number;
  hitIds: Set<number>;
  isSubBeam?: boolean;
  trailSpawnY?: number;
  dead: boolean;
}

interface PendingSpawn {
  delaySec: number;
  kind: MonsterId;
  waveNum: number;
  hpBase: number;
}

interface QueuedBurstShot {
  delaySec: number;
  kind: 'gun' | 'thermo';
}

interface HitOptions {
  source: string;
  element: ElementType;
  skillMult: number;
  canCrit?: boolean;
  isTrueElemental?: boolean;
  isDot?: boolean;
  highFreqProcMult?: number;
  extraCritRate?: number;
  extraCritDmg?: number;
  extraTargetBonus?: number;
  isShockCritArc?: boolean;
  maxHits?: number;
  applyBurn?: { duration: number; dmgMult: number };
  applyFreezeDur?: number;
  applyShockDur?: number;
  applyStunDur?: number;
  applySlow?: { duration: number; factor: number };
  applyKnockbackPx?: number;
  forceExecute?: boolean;
}

function clamp(v: number, min: number, max: number): number {
  return v < min ? min : v > max ? max : v;
}

class DeterministicBattleEngine implements BattleEngine {
  readonly config: BattleConfig;

  private rng: RngState;
  private readonly grid = new SpatialGrid(BASE_STATS.MAX_ACTIVE_ENEMIES + 64);

  private tick = 0;
  private phase: BattlePhase = 'running';
  private nextEntityId = 1;

  // Wall state
  private wallHp: number;
  private readonly maxWallHp: number;
  private wallImmuneHitsLeft: number;
  private wallInvulnSec = 0;
  private pulseAvailable = true;
  private wallHpLostTotal = 0;
  private wallAttackHaltedThisTick = false;

  // Waves
  private wave = 0;
  private readonly totalWaves: number;
  private wavesCleared = 0;
  private currentWaveSpawnDone = true;
  private timeSinceWaveSpawnDone = 0;
  private timeSinceBoardClear = 0;
  private pendingSpawns: PendingSpawn[] = [];
  private pendingBossId: BossId | null = null;
  private pendingBossDelay = 0;
  private pendingBossHpBase = 0;
  private pendingBossWave = 0;
  private bossSpawnedForStage = false;
  private bossKilled = false;

  // Leveling & Cards
  private level = 1;
  private exp = 0;
  private expToNext = expNeed(1);
  private pendingLevelUps = 0;
  private rerollsLeft: number = BASE_STATS.FREE_REROLLS_PER_RUN;
  private offers: SkillOffer[] = [];
  private readonly ownedSkills = new Set<ActiveSkillId>();
  private readonly activeSkillOrder: ActiveSkillId[] = [];
  private readonly skillCooldowns = new Map<ActiveSkillId, number>();
  private readonly skillCooldownTotals = new Map<ActiveSkillId, number>();
  private readonly ownedSynergies = new Set<SynergyId>();
  private readonly synergiesOrder: SynergyId[] = [];
  private readonly pickedCards: Record<string, number> = {};
  private fallbackAtkBonus = 0;
  private fallbackCritBonus = 0;

  // Turret & Focus
  private turretAngle = -Math.PI / 2;
  private gunCooldown = 0;
  private gunCycleCount = 0;
  private queuedBursts: QueuedBurstShot[] = [];
  private orbitalLaserCd = 3.0;
  private focusTargetId: number | null = null;
  private focusTargetX: number = BASE_STATS.TURRET_X;
  private focusTargetY: number = BASE_STATS.WALL_Y / 2;
  private focusRemainingSec = 0;

  // Entities
  private enemies: EnemyInternal[] = [];
  private projectiles: ProjectileInternal[] = [];
  private hazards: HazardInternal[] = [];

  // Metrics & DPS ring buffer
  private kills = 0;
  private readonly dmgWindow = new Float64Array(PEAK_DPS_WINDOW_TICKS);
  private dmgWindowIdx = 0;
  private dmgWindowSum = 0;
  private tickEffectiveDmg = 0;
  private currentDps = 0;
  private peakDps = 0;
  private readonly damageBySource: Record<string, number> = {};

  // Events buffer for current step/dispatch
  private events: BattleEvent[] = [];
  private finalSummary: RunSummary | null = null;

  constructor(config: BattleConfig) {
    this.config = config;
    this.rng = createRng(config.seed);

    this.maxWallHp = Math.max(1, Math.round(config.stats.maxWallHp));
    this.wallHp = this.maxWallHp;
    this.wallImmuneHitsLeft = Math.max(0, Math.floor(config.stats.wallImmuneHits));

    if (config.mode === 'campaign') {
      const stage = STAGE_MAP[config.stageId] ?? STAGE_MAP[1];
      this.totalWaves = stage.totalWaves;
    } else {
      this.totalWaves = 0;
    }

    // Starting skill from equipped core (occupies slot 1 of 4)
    if (config.stats.startingSkillId) {
      this.unlockActiveSkill(config.stats.startingSkillId);
      this.pickedCards[config.stats.startingSkillId] = 1;
    }

    // Begin wave 1 immediately
    this.startNextWave();
  }

  private randFloat(): number {
    const r = nextFloat(this.rng);
    this.rng = r.next;
    return r.value;
  }

  private randInt(minInc: number, maxExc: number): number {
    const r = nextInt(this.rng, minInc, maxExc);
    this.rng = r.next;
    return r.value;
  }

  private stacks(cardId: CardId): number {
    return this.pickedCards[cardId] ?? 0;
  }

  private hasSyn(synId: SynergyId): boolean {
    return this.ownedSynergies.has(synId);
  }

  private getStatusDurScale(): number {
    return 1 + Math.max(0, this.config.stats.statusDurBonus);
  }

  private getFreezeBonusSec(): number {
    return this.hasSyn('syn_cryo_drone') ? 0.6 : 0;
  }

  private getGunElement(): ElementType {
    if (this.hasSyn('syn_spread_fire')) return 'fire';
    if (this.hasSyn('syn_frost_rifle')) return 'ice';
    if (this.hasSyn('syn_volt_rifle')) return 'electric';
    return 'physical';
  }

  private getSkillRankMult(skillId: ActiveSkillId): number {
    const rank = getSkillRank(skillId, this.ownedSkills, this.pickedCards);
    return 1 + BASE_STATS.SKILL_RANK_DAMAGE_STEP * Math.max(0, rank - 1);
  }

  private getSkillEffectiveTriggerY(skillId: ActiveSkillId): number {
    if (skillId === 'armored_car') {
      return computeCarTriggerY({
        patrolStacks: this.stacks('car_patrol'),
        hasCoreBastion: this.config.stats.equippedCoreId === 'core_bastion',
        skillTriggerExpandPx: this.config.stats.skillTriggerExpandPx,
      });
    }
    const spec = SKILL_MECHANICS_REGISTRY[skillId];
    return computeSkillTriggerY(
      spec.baseTriggerY,
      spec.supportsRangeExpand ? this.config.stats.skillTriggerExpandPx : 0,
      spec.minTriggerY,
    );
  }

  private getSkillCooldownTotal(skillId: ActiveSkillId): number {
    const def = ACTIVE_SKILL_MAP[skillId];
    let skillCdr = 0;
    if (skillId === 'emp_strike') skillCdr = 0.18 * this.stacks('emp_cd');
    else if (skillId === 'beam_ray') skillCdr = 0.12 * this.stacks('beam_width');
    else if (skillId === 'armored_car') skillCdr = 0.15 * this.stacks('car_patrol');
    else if (skillId === 'drone_strike') skillCdr = 0.16 * this.stacks('drone_cd');
    return computeEffectiveCooldown(def.baseCooldownSec, this.config.stats.cdr + skillCdr);
  }

  private unlockActiveSkill(skillId: ActiveSkillId): void {
    if (this.ownedSkills.has(skillId)) return;
    this.ownedSkills.add(skillId);
    this.activeSkillOrder.push(skillId);
    const total = this.getSkillCooldownTotal(skillId);
    this.skillCooldownTotals.set(skillId, total);
    this.skillCooldowns.set(skillId, 0); // Ready immediately for crisp feedback
  }

  private refreshAllSkillCooldownTotals(): void {
    for (let i = 0; i < this.activeSkillOrder.length; i++) {
      const id = this.activeSkillOrder[i];
      const total = this.getSkillCooldownTotal(id);
      this.skillCooldownTotals.set(id, total);
      const rem = this.skillCooldowns.get(id) ?? 0;
      if (rem > total) this.skillCooldowns.set(id, total);
    }
  }

  // ==================== WAVE & SPAWNING ====================

  private getStageHpBase(waveNum: number): number {
    if (this.config.mode === 'campaign') {
      const stage = STAGE_MAP[this.config.stageId] ?? STAGE_MAP[1];
      return stage.stageHpBase;
    }
    return endlessHp(waveNum);
  }

  private pickMonsterFromPool(pool: readonly { id: MonsterId; weight: number }[]): MonsterId {
    let sum = 0;
    for (let i = 0; i < pool.length; i++) sum += pool[i].weight;
    let r = this.randFloat() * sum;
    for (let i = 0; i < pool.length; i++) {
      r -= pool[i].weight;
      if (r <= 0) return pool[i].id;
    }
    return pool[pool.length - 1].id;
  }

  private startNextWave(): void {
    this.wave += 1;
    this.currentWaveSpawnDone = false;
    this.timeSinceWaveSpawnDone = 0;
    this.timeSinceBoardClear = 0;

    const w = this.wave;
    const hpBase = this.getStageHpBase(w);
    let isBossWave = false;

    if (this.config.mode === 'campaign') {
      const stage = STAGE_MAP[this.config.stageId] ?? STAGE_MAP[1];
      const count = waveCount(stage.id, w, stage.totalWaves);
      const spawnDur =
        9 + ((w - 1) / Math.max(1, stage.totalWaves - 1)) * 3; // 9–12s spread
      const stepDelay = count > 1 ? spawnDur / (count - 1) : 0;

      for (let i = 0; i < count; i++) {
        const kind = this.pickMonsterFromPool(stage.monsterPool);
        this.pendingSpawns.push({
          delaySec: i * stepDelay,
          kind,
          waveNum: w,
          hpBase,
        });
      }

      if (w === stage.totalWaves && stage.bossId) {
        isBossWave = true;
        this.pendingBossId = stage.bossId;
        this.pendingBossDelay = 2.5;
        this.pendingBossHpBase = hpBase;
        this.pendingBossWave = w;
      }
    } else {
      const count = endlessCount(w);
      const spawnDur = 9 + Math.min(3, w * 0.15);
      const stepDelay = count > 1 ? spawnDur / (count - 1) : 0;

      // Early waves 1-3 focus on core mobs; wave 4+ full base pool
      const pool =
        w <= 2
          ? ENDLESS_BASE_POOL.slice(0, 4)
          : ENDLESS_BASE_POOL;

      for (let i = 0; i < count; i++) {
        const kind = this.pickMonsterFromPool(pool);
        this.pendingSpawns.push({
          delaySec: i * stepDelay,
          kind,
          waveNum: w,
          hpBase,
        });
      }

      // Every 5 waves spawn 2-3 resistance elites
      if (w % 5 === 0) {
        const eliteCount = w >= 15 ? 3 : 2;
        for (let i = 0; i < eliteCount; i++) {
          const eKind = ENDLESS_ELITES[this.randInt(0, ENDLESS_ELITES.length)];
          this.pendingSpawns.push({
            delaySec: spawnDur * 0.5 + i * 1.2,
            kind: eKind,
            waveNum: w,
            hpBase,
          });
        }
      }

      // Every 10 waves spawn rotating Boss
      if (w % 10 === 0) {
        isBossWave = true;
        const rotIdx = (Math.floor(w / 10) - 1) % BOSS_ROTATION.length;
        this.pendingBossId = BOSS_ROTATION[rotIdx];
        this.pendingBossDelay = 2.5;
        this.pendingBossHpBase = hpBase;
        this.pendingBossWave = w;
      }
    }

    this.events.push({
      type: 'wave_start',
      wave: w,
      totalWaves: this.totalWaves,
      isBossWave,
    });
  }

  private spawnMonster(
    kind: MonsterId,
    hpBase: number,
    waveNum: number,
    opts?: { x?: number; y?: number; isSummoned?: boolean },
  ): EnemyInternal | null {
    if (this.enemies.length >= BASE_STATS.MAX_ACTIVE_ENEMIES) return null;
    const def = MONSTER_MAP[kind];
    const hp = Math.max(1, Math.round(hpBase * def.hpMult));
    const x =
      opts?.x !== undefined
        ? clamp(opts.x, BASE_STATS.SPAWN_MIN_X, BASE_STATS.SPAWN_MAX_X)
        : BASE_STATS.SPAWN_MIN_X +
          this.randFloat() * (BASE_STATS.SPAWN_MAX_X - BASE_STATS.SPAWN_MIN_X);
    const y =
      opts?.y !== undefined
        ? opts.y
        : BASE_STATS.SPAWN_MIN_Y +
          this.randFloat() * (BASE_STATS.SPAWN_MAX_Y - BASE_STATS.SPAWN_MIN_Y);

    const enemy: EnemyInternal = {
      id: this.nextEntityId++,
      kind: def.id,
      name: def.name,
      waveNum,
      x,
      y,
      vx: 0,
      vy: def.speed,
      radius: def.radius,
      hp,
      maxHp: hp,
      shieldHp: 0,
      maxShieldHp: 0,
      shieldTimer: 0,
      speed: def.speed,
      wallDmg: def.wallDmg,
      attackIntervalS: def.attackIntervalS,
      attackTimer: def.special === 'ranged_spit' ? 1.2 : 0.2,
      expDrop: opts?.isSummoned ? 0 : def.expDrop,
      flying: def.flying,
      isBoss: false,
      isElite: def.isElite,
      isSummoned: opts?.isSummoned === true,
      isRanged: def.special === 'ranged_spit',
      weaknesses: def.weaknesses,
      resistances: def.resistances,
      shieldBlockReady: def.special === 'shield_block_first',
      specialTimer: def.special === 'summoner' ? 7.0 : 0,
      berserkTriggered: false,
      berserkRemaining: 0,
      burnRemaining: 0,
      burnTickTimer: 0.5,
      burnDmgMult: 1,
      spreadFireTimer: 1.5,
      freezeRemaining: 0,
      shockRemaining: 0,
      slowRemaining: 0,
      slowFactor: 0,
      stunRemaining: 0,
      shatterVulnRemaining: 0,
      knockbackImmuneRemaining: 0,
      teleportCount: 0,
      frostStacks: 0,
      meltFocusRingCd: 0,
      chaosTimer: 0,
      animPhase: this.randFloat() * Math.PI * 2,
      dead: false,
      selfDestructed: false,
    };
    this.enemies.push(enemy);
    return enemy;
  }

  private spawnBoss(bossId: BossId, hpBase: number, waveNum: number): EnemyInternal | null {
    if (this.enemies.length >= BASE_STATS.MAX_ACTIVE_ENEMIES) return null;
    const def = BOSS_MAP[bossId];
    const hp = Math.max(1, Math.round(hpBase * def.hpMult));
    // First special fires promptly after arrival so Boss mechanics are visible, then repeats every full interval (8/9/12/10s)
    const initialSpecialTimer =
      bossId === 'boss_bulldozer'
        ? 4.0
        : bossId === 'boss_volt_queen'
          ? 4.5
          : bossId === 'boss_cryo_titan'
            ? 3.0
            : 5.0;

    const boss: EnemyInternal = {
      id: this.nextEntityId++,
      kind: def.id,
      name: def.name,
      waveNum,
      x: BASE_STATS.TURRET_X,
      y: -20,
      vx: 0,
      vy: def.speed,
      radius: def.radius,
      hp,
      maxHp: hp,
      shieldHp: 0,
      maxShieldHp: 0,
      shieldTimer: 0,
      speed: def.speed,
      wallDmg: def.wallDmg,
      attackIntervalS: def.attackIntervalS,
      attackTimer: 0.5,
      expDrop: def.expDrop,
      flying: false,
      isBoss: true,
      isElite: true,
      isSummoned: false,
      isRanged: false,
      weaknesses: def.weaknesses,
      resistances: def.resistances,
      shieldBlockReady: false,
      specialTimer: initialSpecialTimer,
      berserkTriggered: false,
      berserkRemaining: 0,
      burnRemaining: 0,
      burnTickTimer: 0.5,
      burnDmgMult: 1,
      spreadFireTimer: 1.5,
      freezeRemaining: 0,
      shockRemaining: 0,
      slowRemaining: 0,
      slowFactor: 0,
      stunRemaining: 0,
      shatterVulnRemaining: 0,
      knockbackImmuneRemaining: 0,
      teleportCount: 0,
      frostStacks: 0,
      meltFocusRingCd: 0,
      chaosTimer: 0,
      animPhase: 0,
      dead: false,
      selfDestructed: false,
    };
    this.enemies.push(boss);
    this.bossSpawnedForStage = true;
    this.events.push({ type: 'boss_spawn', bossId: def.id, name: def.name });
    return boss;
  }

  private spawnLavaOrb(x: number, y: number, hpBase: number, waveNum: number): void {
    if (this.enemies.length >= BASE_STATS.MAX_ACTIVE_ENEMIES) return;
    const hp = Math.max(1, Math.round(4 * hpBase));
    this.enemies.push({
      id: this.nextEntityId++,
      kind: 'lava_orb',
      name: '熔岩弹',
      waveNum,
      x: clamp(x, BASE_STATS.SPAWN_MIN_X, BASE_STATS.SPAWN_MAX_X),
      y,
      vx: 0,
      vy: 130,
      radius: 18,
      hp,
      maxHp: hp,
      shieldHp: 0,
      maxShieldHp: 0,
      shieldTimer: 0,
      speed: 130,
      wallDmg: 120,
      attackIntervalS: 0.1,
      attackTimer: 0,
      expDrop: 0,
      flying: true,
      isBoss: false,
      isElite: false,
      isSummoned: true,
      isRanged: false,
      weaknesses: ['ice', 'energy'],
      resistances: {},
      shieldBlockReady: false,
      specialTimer: 0,
      berserkTriggered: false,
      berserkRemaining: 0,
      burnRemaining: 0,
      burnTickTimer: 0.5,
      burnDmgMult: 1,
      spreadFireTimer: 1.5,
      freezeRemaining: 0,
      shockRemaining: 0,
      slowRemaining: 0,
      slowFactor: 0,
      stunRemaining: 0,
      shatterVulnRemaining: 0,
      knockbackImmuneRemaining: 0,
      teleportCount: 0,
      frostStacks: 0,
      meltFocusRingCd: 0,
      chaosTimer: 0,
      animPhase: 0,
      dead: false,
      selfDestructed: false,
    });
  }

  private updateWaveSpawner(): void {
    // Process pending spawns
    if (this.pendingSpawns.length > 0) {
      let writeIdx = 0;
      for (let i = 0; i < this.pendingSpawns.length; i++) {
        const s = this.pendingSpawns[i];
        s.delaySec -= DT;
        if (s.delaySec <= 0) {
          if (this.enemies.length < BASE_STATS.MAX_ACTIVE_ENEMIES) {
            this.spawnMonster(s.kind, s.hpBase, s.waveNum);
          } else {
            // Defer until below 300 cap
            s.delaySec = 0;
            this.pendingSpawns[writeIdx++] = s;
          }
        } else {
          this.pendingSpawns[writeIdx++] = s;
        }
      }
      this.pendingSpawns.length = writeIdx;
    }

    // Pending Boss spawn (after regular mobs finish spawning & elites cleared or delay elapsed)
    if (this.pendingBossId && this.pendingSpawns.length === 0) {
      let hasAliveElite = false;
      for (let i = 0; i < this.enemies.length; i++) {
        const e = this.enemies[i];
        if (!e.dead && e.isElite && !e.isBoss) {
          hasAliveElite = true;
          break;
        }
      }
      if (!hasAliveElite) {
        this.pendingBossDelay -= DT;
        if (this.pendingBossDelay <= 0) {
          const bId = this.pendingBossId;
          this.pendingBossId = null;
          this.spawnBoss(bId, this.pendingBossHpBase, this.pendingBossWave);
        }
      }
    }

    if (this.pendingSpawns.length === 0 && !this.pendingBossId) {
      this.currentWaveSpawnDone = true;
      this.timeSinceWaveSpawnDone += DT;
      if (this.enemies.length === 0) {
        this.timeSinceBoardClear += DT;
      } else {
        this.timeSinceBoardClear = 0;
      }

      const hasMoreWaves =
        this.config.mode === 'endless' || this.wave < this.totalWaves;
      if (
        hasMoreWaves &&
        (this.timeSinceWaveSpawnDone >= 6.0 ||
          (this.enemies.length === 0 && this.timeSinceBoardClear >= 1.5))
      ) {
        this.startNextWave();
      }
    }
  }

  // ==================== TARGETING ====================

  private findEnemyById(id: number | null): EnemyInternal | null {
    if (id === null) return null;
    for (let i = 0; i < this.enemies.length; i++) {
      const e = this.enemies[i];
      if (!e.dead && e.id === id) return e;
    }
    return null;
  }

  private selectTarget(
    canHitAir: boolean,
    preferMode: 'closest_wall' | 'drone_priority' | 'highest_hp' = 'closest_wall',
  ): EnemyInternal | null {
    // 1. Respect active manual focus target if alive & legal
    if (this.focusTargetId !== null && this.focusRemainingSec > 0) {
      const focused = this.findEnemyById(this.focusTargetId);
      if (focused && (canHitAir || !focused.flying) && focused.y >= -30) {
        return focused;
      }
    }

    // 2. Auto-intercept priority for lava_orb at y >= 480 (when canHitAir)
    if (canHitAir) {
      let bestOrb: EnemyInternal | null = null;
      for (let i = 0; i < this.enemies.length; i++) {
        const e = this.enemies[i];
        if (e.dead || e.kind !== 'lava_orb') continue;
        if (e.y >= BASE_STATS.LAVA_ORB_AUTO_INTERCEPT_Y) {
          if (!bestOrb || e.y > bestOrb.y) bestOrb = e;
        }
      }
      if (bestOrb) return bestOrb;
    }

    // 3. Mode-specific priority
    let best: EnemyInternal | null = null;
    let bestScore = -Infinity;
    for (let i = 0; i < this.enemies.length; i++) {
      const e = this.enemies[i];
      if (e.dead || e.y < -30) continue;
      if (!canHitAir && e.flying) continue;

      let score = e.y;
      if (preferMode === 'highest_hp') {
        score = e.hp + e.shieldHp;
      } else if (preferMode === 'drone_priority') {
        score =
          (e.flying ? 10000 : 0) +
          (e.isBoss || e.isElite ? 5000 : 0) +
          e.hp * 0.01 +
          e.y;
      }
      if (score > bestScore) {
        bestScore = score;
        best = e;
      }
    }
    return best;
  }

  private selectDensestCluster(canHitAir: boolean): { x: number; y: number } | null {
    let bestX: number = BASE_STATS.TURRET_X;
    let bestY = 300;
    let bestScore = -1;
    for (let i = 0; i < this.enemies.length; i++) {
      const e = this.enemies[i];
      if (e.dead || e.y < 10) continue;
      if (!canHitAir && e.flying) continue;
      let neighbors = 0;
      this.grid.queryCircle(e.x, e.y, 95, (idx) => {
        const other = this.enemies[idx];
        if (!other || other.dead) return;
        if (!canHitAir && other.flying) return;
        const dx = other.x - e.x;
        const dy = other.y - e.y;
        if (dx * dx + dy * dy <= 95 * 95) neighbors += 1;
      });
      const score = neighbors * 100 + e.y * 0.2;
      if (score > bestScore) {
        bestScore = score;
        bestX = e.x;
        bestY = e.y;
      }
    }
    return bestScore >= 0 ? { x: bestX, y: bestY } : null;
  }

  // ==================== STATUS & DAMAGE APPLICATION ====================

  private applyBurnStatus(enemy: EnemyInternal, durationSec: number, dmgMult: number): void {
    const dur = durationSec * this.getStatusDurScale();
    if (dur > enemy.burnRemaining) enemy.burnRemaining = dur;
    if (dmgMult > enemy.burnDmgMult) enemy.burnDmgMult = dmgMult;
  }

  private applyFreezeStatus(enemy: EnemyInternal, baseDurationSec: number): void {
    const durScale = this.getStatusDurScale();
    if (enemy.isBoss) {
      // Boss immune to root; converts to 30% slow for 2.5s
      const slowDur = 2.5 * durScale;
      if (slowDur > enemy.slowRemaining) enemy.slowRemaining = slowDur;
      if (0.3 > enemy.slowFactor) enemy.slowFactor = 0.3;
      return;
    }
    const dur = (baseDurationSec + this.getFreezeBonusSec()) * durScale;
    if (dur > enemy.freezeRemaining) enemy.freezeRemaining = dur;
  }

  private applyShockStatus(enemy: EnemyInternal, baseDurationSec: number): void {
    const dur = baseDurationSec * this.getStatusDurScale();
    if (dur > enemy.shockRemaining) enemy.shockRemaining = dur;
  }

  private applyStunStatus(enemy: EnemyInternal, baseDurationSec: number): void {
    if (enemy.isBoss) return; // Boss immune to stun/paralysis
    const dur = baseDurationSec * this.getStatusDurScale();
    if (dur > enemy.stunRemaining) enemy.stunRemaining = dur;
  }

  private applySlowStatus(enemy: EnemyInternal, baseDurationSec: number, factor: number): void {
    const dur = baseDurationSec * this.getStatusDurScale();
    if (dur > enemy.slowRemaining) enemy.slowRemaining = dur;
    if (factor > enemy.slowFactor) enemy.slowFactor = factor;
  }

  private applyKnockback(enemy: EnemyInternal, distPx: number): void {
    if (enemy.isBoss || distPx <= 0) return;
    if (enemy.knockbackImmuneRemaining > 0) return;
    enemy.y = Math.max(BASE_STATS.SPAWN_MIN_Y, enemy.y - distPx);
    enemy.knockbackImmuneRemaining = 0.4;
  }

  private spreadBurnAround(cx: number, cy: number, excludeId: number, dmgMult: number): void {
    const burnDur = 4.0 + 2.0 * this.stacks('thermo_burn');
    this.grid.queryCircle(cx, cy, 80, (idx) => {
      const other = this.enemies[idx];
      if (!other || other.dead || other.id === excludeId) return;
      const dx = other.x - cx;
      const dy = other.y - cy;
      if (dx * dx + dy * dy <= (80 + other.radius) * (80 + other.radius)) {
        this.applyBurnStatus(other, burnDur, dmgMult);
      }
    });
  }

  private triggerIceShatterOnExpiry(enemy: EnemyInternal): void {
    const durScale = this.getStatusDurScale();
    this.events.push({
      type: 'explosion',
      x: enemy.x,
      y: enemy.y,
      radius: 55,
      element: 'ice',
    });
    this.grid.queryCircle(enemy.x, enemy.y, 55, (idx) => {
      const other = this.enemies[idx];
      if (!other || other.dead) return;
      const dx = other.x - enemy.x;
      const dy = other.y - enemy.y;
      const rr = 55 + other.radius;
      if (dx * dx + dy * dy <= rr * rr) {
        other.shatterVulnRemaining = Math.max(other.shatterVulnRemaining, 3.0 * durScale);
        this.applyDamageToEnemy(other, {
          source: 'dry_ice_shatter',
          element: 'ice',
          skillMult: 0.9,
        });
      }
    });
  }

  private applyDamageToEnemy(enemy: EnemyInternal, opts: HitOptions): {
    finalDmg: number;
    isCrit: boolean;
    immune: boolean;
    blocked: boolean;
    killed: boolean;
  } {
    if (enemy.dead) {
      return { finalDmg: 0, isCrit: false, immune: false, blocked: false, killed: false };
    }

    // Riot shield blocks first maxHits === 1 projectile
    if (enemy.shieldBlockReady && opts.maxHits === 1) {
      enemy.shieldBlockReady = false;
      this.events.push({
        type: 'enemy_hit',
        enemyId: enemy.id,
        x: enemy.x,
        y: enemy.y,
        amount: 0,
        element: opts.element,
        crit: false,
        blocked: true,
        source: opts.source,
      });
      return { finalDmg: 0, isCrit: false, immune: false, blocked: true, killed: false };
    }

    const stats = this.config.stats;
    const hasAnyDebuff =
      enemy.burnRemaining > 0 ||
      enemy.freezeRemaining > 0 ||
      enemy.shockRemaining > 0 ||
      enemy.slowRemaining > 0 ||
      enemy.stunRemaining > 0;

    const critRoll = opts.canCrit === false || opts.isTrueElemental ? 1.0 : this.randFloat();
    const executeRoll =
      enemy.isBoss || opts.isDot || stats.executeChance <= 0 ? 1.0 : this.randFloat();
    const teleportRoll =
      enemy.isBoss || opts.isDot || stats.teleportChance <= 0 || enemy.teleportCount >= 2
        ? 1.0
        : this.randFloat();

    const res = resolveDamage({
      atk: stats.atk,
      skillMult: opts.skillMult,
      element: opts.element,
      elementDmg: stats.elementDmg,
      globalDmgBonus: this.fallbackAtkBonus,
      enemyY: enemy.y,
      enemyHp: enemy.hp,
      isBoss: enemy.isBoss,
      isElite: enemy.isElite,
      weaknesses: enemy.weaknesses,
      resistances: enemy.resistances,
      hasAnyDebuff,
      isFrozen: enemy.freezeRemaining > 0,
      isShocked: enemy.shockRemaining > 0,
      empShockStacks: this.stacks('emp_shock'),
      hasShatterVuln: enemy.shatterVulnRemaining > 0,
      wallHp: this.wallHp,
      maxWallHp: this.maxWallHp,
      critRate: stats.critRate + (opts.extraCritRate ?? 0),
      critDmg: stats.critDmg + this.fallbackCritBonus + (opts.extraCritDmg ?? 0),
      bossDmgBonus: stats.bossDmgBonus,
      closeRangeDmgBonus: stats.closeRangeDmgBonus,
      fullHpDmgBonus: stats.fullHpDmgBonus,
      debuffDmgBonus: stats.debuffDmgBonus,
      extraTargetBonus: opts.extraTargetBonus,
      canCrit: opts.canCrit,
      isTrueElemental: opts.isTrueElemental,
      isDot: opts.isDot,
      highFreqProcMult: opts.highFreqProcMult,
      executeChance: stats.executeChance,
      teleportChance: stats.teleportChance,
      enemyTeleportCount: enemy.teleportCount,
      critRoll,
      executeRoll,
      teleportRoll,
    });

    if (res.immune) {
      this.events.push({
        type: 'enemy_hit',
        enemyId: enemy.id,
        x: enemy.x,
        y: enemy.y,
        amount: 0,
        element: opts.element,
        crit: false,
        immune: true,
        source: opts.source,
      });
      return { finalDmg: 0, isCrit: false, immune: true, blocked: false, killed: false };
    }

    let finalDmg = res.finalDmg;
    let executed = res.executed;
    if (opts.forceExecute && !enemy.isBoss) {
      finalDmg = Math.max(finalDmg, Math.ceil(enemy.hp));
      executed = true;
    }

    const hpBefore = enemy.hp;
    const shieldBefore = enemy.shieldHp;

    // Apply damage against frost shield first (Fire deals 2x to Boss Cryo Titan shield)
    let remainingDmg = finalDmg;
    let actualShieldDealt = 0;
    if (enemy.shieldHp > 0) {
      const shieldMult = opts.element === 'fire' ? 2.0 : 1.0;
      const effectiveShieldDmg = remainingDmg * shieldMult;
      if (effectiveShieldDmg <= enemy.shieldHp) {
        actualShieldDealt = Math.floor(effectiveShieldDmg);
        enemy.shieldHp = Math.max(0, enemy.shieldHp - actualShieldDealt);
        remainingDmg = 0;
      } else {
        actualShieldDealt = enemy.shieldHp;
        const leftover = effectiveShieldDmg - enemy.shieldHp;
        enemy.shieldHp = 0;
        enemy.shieldTimer = 0;
        remainingDmg = Math.floor(leftover / shieldMult);
      }
    }

    const actualHpDealt = Math.min(hpBefore, Math.max(0, remainingDmg));
    enemy.hp = Math.max(0, enemy.hp - remainingDmg);

    // Peak DPS & damageBySource accounting (effective HP/shield loss only; execute capped at 2.0 * ATK)
    const totalEffective = actualShieldDealt + actualHpDealt;
    const peakCredit = executed
      ? Math.min(totalEffective, Math.floor(stats.atk * BASE_STATS.EXECUTE_PEAK_DPS_ATK_MULT))
      : totalEffective;
    this.tickEffectiveDmg += peakCredit;
    this.damageBySource[opts.source] = (this.damageBySource[opts.source] ?? 0) + totalEffective;

    // CRITICAL ORDERING: Apply hit freeze BEFORE death check so frozen bombers do NOT explode!
    if (opts.applyFreezeDur && opts.applyFreezeDur > 0) {
      this.applyFreezeStatus(enemy, opts.applyFreezeDur);
    }
    if (opts.applyBurn) {
      this.applyBurnStatus(enemy, opts.applyBurn.duration, opts.applyBurn.dmgMult);
    }
    if (opts.applyShockDur && opts.applyShockDur > 0) {
      this.applyShockStatus(enemy, opts.applyShockDur);
    }
    if (opts.applyStunDur && opts.applyStunDur > 0) {
      this.applyStunStatus(enemy, opts.applyStunDur);
    }
    if (opts.applySlow) {
      this.applySlowStatus(enemy, opts.applySlow.duration, opts.applySlow.factor);
    }

    // Teleport proc (only if enemy survives)
    let didTeleport = false;
    if (res.teleported && enemy.hp > 0) {
      didTeleport = true;
      const oldY = enemy.y;
      const newY = BASE_STATS.SPAWN_MIN_Y + this.randFloat() * 40;
      enemy.y = newY;
      enemy.teleportCount += 1;
      if (newY - oldY < -200 && this.focusTargetId === enemy.id) {
        this.focusTargetId = null;
        this.focusRemainingSec = 0;
      }
    } else if (opts.applyKnockbackPx && enemy.hp > 0) {
      this.applyKnockback(enemy, opts.applyKnockbackPx);
    }

    this.events.push({
      type: 'enemy_hit',
      enemyId: enemy.id,
      x: enemy.x,
      y: enemy.y,
      amount: finalDmg,
      element: opts.element,
      crit: res.isCrit,
      dot: opts.isDot,
      execute: executed || undefined,
      teleport: didTeleport || undefined,
      source: opts.source,
    });

    // Shock crit chain arc (90px, 35% electric damage to 1 nearby enemy)
    if (res.isCrit && enemy.shockRemaining > 0 && !opts.isDot && !opts.isShockCritArc) {
      let arcTarget: EnemyInternal | null = null;
      this.grid.queryCircle(enemy.x, enemy.y, 90, (idx) => {
        const other = this.enemies[idx];
        if (!other || other.dead || other.id === enemy.id) return;
        const dx = other.x - enemy.x;
        const dy = other.y - enemy.y;
        if (dx * dx + dy * dy <= (90 + other.radius) * (90 + other.radius)) {
          arcTarget = other;
          return false;
        }
      });
      if (arcTarget) {
        const targetRef: EnemyInternal = arcTarget;
        this.events.push({
          type: 'chain_arc',
          x1: enemy.x,
          y1: enemy.y,
          x2: targetRef.x,
          y2: targetRef.y,
          element: 'electric',
        });
        this.applyDamageToEnemy(targetRef, {
          source: 'shock_crit_arc',
          element: 'electric',
          skillMult: Math.max(0.05, (finalDmg * 0.35) / Math.max(1, stats.atk)),
          canCrit: false,
          isShockCritArc: true,
        });
      }
    }

    // Check death
    let killed = false;
    if (enemy.hp <= 0) {
      killed = true;
      this.handleEnemyDeath(enemy, opts.element);
    }

    return { finalDmg, isCrit: res.isCrit, immune: false, blocked: false, killed };
  }

  private handleEnemyDeath(enemy: EnemyInternal, killElement: ElementType): void {
    if (enemy.dead) return;
    enemy.dead = true;
    const wasFrozen = enemy.freezeRemaining > 0;

    if (this.focusTargetId === enemy.id) {
      this.focusTargetId = null;
      this.focusRemainingSec = 0;
    }

    // Spread fire on death if burning and syn_spread_fire owned
    if (enemy.burnRemaining > 0 && this.hasSyn('syn_spread_fire')) {
      this.spreadBurnAround(enemy.x, enemy.y, enemy.id, enemy.burnDmgMult);
    }

    // Bomber death explosion if within 65px of wall AND NOT frozen
    if (
      enemy.kind === 'bomber' &&
      !enemy.selfDestructed &&
      !wasFrozen &&
      BASE_STATS.WALL_Y - enemy.y <= BASE_STATS.BOMBER_EXPLODE_DIST
    ) {
      this.events.push({
        type: 'explosion',
        x: enemy.x,
        y: enemy.y,
        radius: BASE_STATS.BOMBER_EXPLODE_DIST,
        element: 'fire',
        big: true,
      });
      this.damageWall(enemy.wallDmg, null, enemy.x);
    }

    if (enemy.isBoss) {
      this.bossKilled = true;
    }

    this.events.push({
      type: 'enemy_killed',
      enemyId: enemy.id,
      kind: enemy.kind,
      x: enemy.x,
      y: enemy.y,
      element: killElement,
      wasFrozen,
      isBoss: enemy.isBoss,
    });

    if (enemy.selfDestructed) return;

    this.kills += 1;

    // Non-summoned kill rewards: kill_heal_wall & exp
    if (!enemy.isSummoned) {
      if (this.config.stats.killHealWall > 0 && this.wallHp > 0 && this.wallHp < this.maxWallHp) {
        const heal = Math.min(this.config.stats.killHealWall, this.maxWallHp - this.wallHp);
        this.wallHp += heal;
        this.events.push({ type: 'wall_heal', amount: heal });
      }

      if (enemy.expDrop > 0) {
        const gained = Math.round(enemy.expDrop * (1 + this.config.stats.expBonus));
        this.exp += gained;
        while (this.exp >= this.expToNext) {
          this.exp -= this.expToNext;
          this.level += 1;
          this.expToNext = expNeed(this.level);
          this.pendingLevelUps += 1;
          this.events.push({ type: 'level_up', level: this.level });
        }
      }
    }
  }

  // ==================== WALL DAMAGE & EMERGENCY PULSE ====================

  private damageWall(amount: number, meleeAttacker: EnemyInternal | null, hitX: number): void {
    if (this.phase !== 'running' || amount <= 0 || this.wallAttackHaltedThisTick) return;

    if (this.wallInvulnSec > 0) {
      this.events.push({
        type: 'wall_hit',
        damage: 0,
        blocked: true,
        reflected: false,
        x: hitX,
        wallHpRatio: this.wallHp / this.maxWallHp,
      });
      return;
    }

    if (this.wallImmuneHitsLeft > 0) {
      this.wallImmuneHitsLeft -= 1;
      this.events.push({
        type: 'wall_hit',
        damage: 0,
        blocked: true,
        reflected: false,
        x: hitX,
        wallHpRatio: this.wallHp / this.maxWallHp,
      });
      return;
    }

    const actualLost = Math.min(this.wallHp, amount);
    this.wallHp -= amount;
    this.wallHpLostTotal += actualLost;

    // Lethal check BEFORE reflect — guarantees wallHp <= 0 beats same-tick reflect kill!
    if (this.wallHp <= 0) {
      this.wallAttackHaltedThisTick = true;

      if (this.pulseAvailable) {
        this.pulseAvailable = false;
        const restored = Math.max(1, Math.round(this.maxWallHp * BASE_STATS.EMERGENCY_PULSE_HEAL_RATIO));
        this.wallHp = restored;
        this.wallInvulnSec = BASE_STATS.EMERGENCY_PULSE_INVULN_SEC;

        // Knock back all non-Boss enemies 260px (and minor interrupt on Boss)
        for (let i = 0; i < this.enemies.length; i++) {
          const e = this.enemies[i];
          if (e.dead) continue;
          if (e.isBoss) {
            e.y = Math.max(BASE_STATS.SPAWN_MIN_Y, e.y - 24);
            e.attackTimer = e.attackIntervalS;
          } else {
            const oldY = e.y;
            e.y = Math.max(BASE_STATS.SPAWN_MIN_Y, e.y - BASE_STATS.EMERGENCY_PULSE_KNOCKBACK);
            if (e.y - oldY < -200 && this.focusTargetId === e.id) {
              this.focusTargetId = null;
              this.focusRemainingSec = 0;
            }
          }
        }
        // Clear all enemy projectiles
        for (let i = 0; i < this.projectiles.length; i++) {
          if (this.projectiles[i].fromEnemy) {
            this.projectiles[i].dead = true;
          }
        }

        this.events.push({
          type: 'wall_hit',
          damage: actualLost,
          blocked: false,
          reflected: false,
          x: hitX,
          wallHpRatio: 0,
        });
        this.events.push({
          type: 'emergency_pulse',
          wallHpRestored: restored,
        });
        return;
      }

      // Defeat immediately
      this.wallHp = 0;
      this.events.push({
        type: 'wall_hit',
        damage: actualLost,
        blocked: false,
        reflected: false,
        x: hitX,
        wallHpRatio: 0,
      });
      this.finishBattle(false);
      return;
    }

    // Non-lethal melee reflect
    let reflected = false;
    if (meleeAttacker && !meleeAttacker.dead && !meleeAttacker.isRanged && this.config.stats.wallReflectMult > 0) {
      reflected = true;
      this.applyDamageToEnemy(meleeAttacker, {
        source: 'wall_reflect',
        element: 'electric',
        skillMult: this.config.stats.wallReflectMult,
        canCrit: false,
      });
    }

    this.events.push({
      type: 'wall_hit',
      damage: actualLost,
      blocked: false,
      reflected,
      x: hitX,
      wallHpRatio: this.wallHp / this.maxWallHp,
    });
  }

  // ==================== MAIN WEAPON & SKILLS ====================

  private computeAimPoint(
    originX: number,
    originY: number,
    target: EnemyInternal,
    projectileSpeed: number,
  ): { x: number; y: number; angle: number } {
    const tx = target.x;
    let ty = target.y;
    if (
      projectileSpeed > 0 &&
      target.vy > 0 &&
      target.freezeRemaining <= 0 &&
      target.stunRemaining <= 0
    ) {
      const stopY = target.isRanged
        ? BASE_STATS.SPITTER_STOP_Y
        : BASE_STATS.WALL_Y - target.radius;
      if (target.y < stopY) {
        const dx0 = tx - originX;
        const t0 = Math.hypot(dx0, target.y - originY) / projectileSpeed;
        const predY1 = Math.min(stopY, target.y + target.vy * t0);
        const t1 = Math.hypot(dx0, predY1 - originY) / projectileSpeed;
        ty = Math.min(stopY, target.y + target.vy * t1);
      }
    }
    return { x: tx, y: ty, angle: Math.atan2(ty - originY, tx - originX) };
  }

  private fireGunVolley(isBarrage: boolean): void {
    const target = this.selectTarget(true, 'closest_wall');
    if (!target) return;

    const aim = this.computeAimPoint(
      BASE_STATS.TURRET_X,
      BASE_STATS.TURRET_Y,
      target,
      BASE_STATS.GUN_BULLET_SPEED,
    );
    const baseAngle = aim.angle;
    this.turretAngle = baseAngle;

    const gunElement = this.getGunElement();
    const gunMult = computeGunMult(
      this.stacks('gun_dmg'),
      this.stacks('gun_volley'),
      this.stacks('gun_burst'),
    );
    const maxHits =
      this.config.stats.gunStartMaxHits +
      this.stacks('gun_pierce') +
      (isBarrage ? 2 : 0);

    const count = isBarrage
      ? 5
      : 1 + this.config.stats.gunStartVolley + this.stacks('gun_volley');
    const mult = isBarrage ? gunMult * 0.85 : gunMult;

    const gunCritRateBonus = this.stacks('gun_crit') * 0.15;
    const gunCritDmgBonus = this.stacks('gun_crit') * 0.3;
    const ricochetsLeft = this.stacks('gun_ricochet');
    const canSplit = this.stacks('gun_split') > 0;
    const canExplode = this.stacks('gun_explode') > 0 || this.hasSyn('syn_spread_fire');

    // Parallel-lane volley perpendicular to aim line so even counts (2, 4) never straddle and miss targets.
    // Barrage (odd count = 5) adds a subtle 1.0 deg outer sweep while keeping inner lanes locked on target.
    const perpX = -Math.sin(baseAngle);
    const perpY = Math.cos(baseAngle);
    const laneSpacing = isBarrage ? 10 : 14;
    const barrageSpreadRad = isBarrage ? (1.0 * Math.PI) / 180 : 0;

    for (let i = 0; i < count; i++) {
      const slot = i - (count - 1) / 2;
      const latOffset = slot * laneSpacing;
      const angle = baseAngle + slot * barrageSpreadRad;
      const sx = BASE_STATS.TURRET_X + perpX * latOffset;
      const sy = BASE_STATS.TURRET_Y + perpY * latOffset;
      this.projectiles.push({
        id: this.nextEntityId++,
        kind: 'bullet',
        element: gunElement,
        x: sx,
        y: sy,
        prevX: sx,
        prevY: sy,
        vx: Math.cos(angle) * BASE_STATS.GUN_BULLET_SPEED,
        vy: Math.sin(angle) * BASE_STATS.GUN_BULLET_SPEED,
        angle,
        radius: 6,
        fromEnemy: false,
        source: 'gun',
        mult,
        maxHits,
        hitsDone: 0,
        hitIds: new Set<number>(),
        ricochetsLeft,
        canSplit,
        canExplode,
        explodeRadius: 48,
        explodeMult: gunMult * 0.55,
        isGunBullet: true,
        gunCritRateBonus,
        gunCritDmgBonus,
        wallDmg: 0,
        ttl: 2.0,
        dead: false,
      });
    }

    this.events.push({
      type: 'gun_fire',
      x: BASE_STATS.TURRET_X,
      y: BASE_STATS.TURRET_Y,
      angle: baseAngle,
      element: gunElement,
      skinId: this.config.stats.equippedSkinId,
      barrage: isBarrage || undefined,
    });
  }

  private fireThermobaricRocket(): void {
    const target = this.selectTarget(true, 'closest_wall');
    if (!target) return;
    const speed = 520;
    const aim = this.computeAimPoint(BASE_STATS.TURRET_X, BASE_STATS.TURRET_Y, target, speed);
    const angle = aim.angle;
    const mult = 1.95 * this.getSkillRankMult('thermobaric');
    const explodeRadius = 75 * (1 + 0.35 * this.stacks('thermo_radius'));

    this.projectiles.push({
      id: this.nextEntityId++,
      kind: 'thermobaric',
      element: 'fire',
      x: BASE_STATS.TURRET_X,
      y: BASE_STATS.TURRET_Y,
      prevX: BASE_STATS.TURRET_X,
      prevY: BASE_STATS.TURRET_Y,
      vx: Math.cos(angle) * speed,
      vy: Math.sin(angle) * speed,
      angle,
      radius: 10,
      fromEnemy: false,
      source: 'thermobaric',
      mult,
      maxHits: 1,
      hitsDone: 0,
      hitIds: new Set<number>(),
      ricochetsLeft: 0,
      canSplit: false,
      canExplode: true,
      explodeRadius,
      explodeMult: mult,
      isGunBullet: false,
      gunCritRateBonus: 0,
      gunCritDmgBonus: 0,
      targetX: aim.x,
      targetY: aim.y,
      wallDmg: 0,
      ttl: 2.5,
      dead: false,
    });
  }

  private castSkill(skillId: ActiveSkillId): boolean {
    if (skillId === 'thermobaric') {
      const target = this.selectTarget(true, 'closest_wall');
      if (!target) return false;
      this.fireThermobaricRocket();
      const extra = this.stacks('thermo_extra');
      for (let i = 1; i <= extra; i++) {
        this.queuedBursts.push({ delaySec: i * 0.12, kind: 'thermo' });
      }
      this.events.push({
        type: 'skill_cast',
        skillId: 'thermobaric',
        x: BASE_STATS.TURRET_X,
        y: BASE_STATS.TURRET_Y,
        targetX: target.x,
        targetY: target.y,
        synergyVariant: this.hasSyn('syn_thermo_nova') ? 'syn_thermo_nova' : undefined,
      });
      return true;
    }

    if (skillId === 'dry_ice') {
      const target = this.selectTarget(true, 'closest_wall');
      if (!target) return false;
      const speed = 720;
      const aim = this.computeAimPoint(BASE_STATS.TURRET_X, BASE_STATS.TURRET_Y, target, speed);
      const baseAngle = aim.angle;
      const count = 1 + this.stacks('ice_extra');
      const mult = 1.45 * this.getSkillRankMult('dry_ice');
      const maxHits = 2 + 2 * this.stacks('ice_pierce');
      const perpX = -Math.sin(baseAngle);
      const perpY = Math.cos(baseAngle);
      const laneSpacing = 16;

      for (let i = 0; i < count; i++) {
        const latOffset = (i - (count - 1) / 2) * laneSpacing;
        const sx = BASE_STATS.TURRET_X + perpX * latOffset;
        const sy = BASE_STATS.TURRET_Y + perpY * latOffset;
        this.projectiles.push({
          id: this.nextEntityId++,
          kind: 'dry_ice',
          element: 'ice',
          x: sx,
          y: sy,
          prevX: sx,
          prevY: sy,
          vx: Math.cos(baseAngle) * speed,
          vy: Math.sin(baseAngle) * speed,
          angle: baseAngle,
          radius: 8,
          fromEnemy: false,
          source: 'dry_ice',
          mult,
          maxHits,
          hitsDone: 0,
          hitIds: new Set<number>(),
          ricochetsLeft: 0,
          canSplit: false,
          canExplode: false,
          explodeRadius: 0,
          explodeMult: 0,
          isGunBullet: false,
          gunCritRateBonus: 0,
          gunCritDmgBonus: 0,
          wallDmg: 0,
          ttl: 2.0,
          dead: false,
        });
      }

      this.events.push({
        type: 'skill_cast',
        skillId: 'dry_ice',
        x: BASE_STATS.TURRET_X,
        y: BASE_STATS.TURRET_Y,
        targetX: aim.x,
        targetY: aim.y,
        synergyVariant: this.hasSyn('syn_ice_shatter') ? 'syn_ice_shatter' : undefined,
      });
      return true;
    }

    if (skillId === 'emp_strike') {
      const target = this.selectTarget(true, 'closest_wall');
      if (!target) return false;
      const mult = 2.2 * this.getSkillRankMult('emp_strike');
      const stunDur = 0.45 + 0.25 * this.stacks('emp_shock');
      const shockDur = 4.0;

      this.events.push({
        type: 'skill_cast',
        skillId: 'emp_strike',
        x: target.x,
        y: target.y,
        targetX: target.x,
        targetY: target.y,
        synergyVariant: this.hasSyn('syn_arc_storm') ? 'syn_arc_storm' : undefined,
      });
      this.events.push({
        type: 'explosion',
        x: target.x,
        y: target.y,
        radius: 55,
        element: 'electric',
      });

      // Primary strike
      this.applyDamageToEnemy(target, {
        source: 'emp_strike',
        element: 'electric',
        skillMult: mult,
        applyStunDur: stunDur,
        applyShockDur: shockDur,
      });

      // 55px splash 50% damage
      this.grid.queryCircle(target.x, target.y, 55, (idx) => {
        const other = this.enemies[idx];
        if (!other || other.dead || other.id === target.id) return;
        const dx = other.x - target.x;
        const dy = other.y - target.y;
        const rr = 55 + other.radius;
        if (dx * dx + dy * dy <= rr * rr) {
          this.applyDamageToEnemy(other, {
            source: 'emp_strike',
            element: 'electric',
            skillMult: mult * 0.5,
            applyShockDur: shockDur,
          });
        }
      });

      // emp_chain bounces (+2 per stack, 0.65x per jump)
      const chainCount = 2 * this.stacks('emp_chain');
      if (chainCount > 0) {
        const visited = new Set<number>([target.id]);
        let curX = target.x;
        let curY = target.y;
        let curMult = mult;
        for (let c = 0; c < chainCount; c++) {
          let nextTarget: EnemyInternal | null = null;
          let bestDistSq = 160 * 160;
          this.grid.queryCircle(curX, curY, 160, (idx) => {
            const cand = this.enemies[idx];
            if (!cand || cand.dead || visited.has(cand.id)) return;
            const dx = cand.x - curX;
            const dy = cand.y - curY;
            const d2 = dx * dx + dy * dy;
            if (d2 < bestDistSq) {
              bestDistSq = d2;
              nextTarget = cand;
            }
          });
          if (!nextTarget) break;
          const nt: EnemyInternal = nextTarget;
          visited.add(nt.id);
          curMult *= 0.65;
          this.events.push({
            type: 'chain_arc',
            x1: curX,
            y1: curY,
            x2: nt.x,
            y2: nt.y,
            element: 'electric',
          });
          this.applyDamageToEnemy(nt, {
            source: 'emp_strike',
            element: 'electric',
            skillMult: curMult,
            applyShockDur: shockDur,
            applyStunDur: stunDur * 0.5,
          });
          curX = nt.x;
          curY = nt.y;
        }
      }

      // syn_arc_storm: 4 wandering ball lightnings (3.0s, 180 px/s, 0.4s tick, 36px, 0.45x ATK)
      if (this.hasSyn('syn_arc_storm')) {
        for (let i = 0; i < 4; i++) {
          const a = (i * Math.PI) / 2 + this.randFloat() * 0.6;
          this.hazards.push({
            id: this.nextEntityId++,
            kind: 'ball_lightning',
            element: 'electric',
            x: target.x,
            y: target.y,
            vx: Math.cos(a) * 180,
            vy: Math.sin(a) * 180,
            radius: 36,
            width: 0,
            angle: a,
            remainingSec: 3.0,
            durationSec: 3.0,
            tickTimer: 0.1,
            tickInterval: 0.4,
            auxTimer: 0,
            auxTimer2: 0,
            mult: 0.45,
            source: 'syn_arc_storm',
            pullSpeed: 0,
            shotsLeft: 0,
            hitIds: new Set<number>(),
            dead: false,
          });
        }
      }
      return true;
    }

    if (skillId === 'beam_ray') {
      const target = this.selectTarget(true, 'closest_wall');
      if (!target) return false;
      const dx = target.x - BASE_STATS.TURRET_X;
      const dy = target.y - BASE_STATS.TURRET_Y;
      const baseAngle = Math.atan2(dy, dx);
      const durationSec = 1.2 + 0.8 * this.stacks('beam_dur');
      const width = 28 * (1 + 0.45 * this.stacks('beam_width'));
      const mult = 0.6 * this.getSkillRankMult('beam_ray');
      const beamLen = 960;

      const spawnBeam = (angle: number, beamMult: number, beamWidth: number, isSub: boolean) => {
        const endX = BASE_STATS.TURRET_X + Math.cos(angle) * beamLen;
        const endY = BASE_STATS.TURRET_Y + Math.sin(angle) * beamLen;
        this.hazards.push({
          id: this.nextEntityId++,
          kind: 'beam_ray',
          element: 'energy',
          x: BASE_STATS.TURRET_X,
          y: BASE_STATS.TURRET_Y,
          x2: endX,
          y2: endY,
          vx: target.x,
          vy: target.y,
          radius: beamWidth / 2,
          width: beamWidth,
          angle,
          remainingSec: durationSec,
          durationSec,
          tickTimer: 0,
          tickInterval: 0.2,
          auxTimer: 0,
          auxTimer2: 0,
          mult: beamMult,
          source: 'beam_ray',
          pullSpeed: 0,
          shotsLeft: 0,
          hitIds: new Set<number>(),
          isSubBeam: isSub,
          dead: false,
        });
      };

      spawnBeam(baseAngle, mult, width, false);
      const extraBeams = this.stacks('beam_extra');
      for (let i = 1; i <= extraBeams; i++) {
        const sign = i % 2 === 1 ? 1 : -1;
        const offset = sign * Math.ceil(i / 2) * ((14 * Math.PI) / 180);
        spawnBeam(baseAngle + offset, mult * 0.6, width * 0.75, true);
      }

      this.events.push({
        type: 'skill_cast',
        skillId: 'beam_ray',
        x: BASE_STATS.TURRET_X,
        y: BASE_STATS.TURRET_Y,
        targetX: target.x,
        targetY: target.y,
        synergyVariant: this.hasSyn('syn_melt_focus')
          ? 'syn_melt_focus'
          : this.hasSyn('syn_prism_beam')
            ? 'syn_prism_beam'
            : this.hasSyn('syn_overcharge_beam')
              ? 'syn_overcharge_beam'
              : undefined,
      });
      return true;
    }

    if (skillId === 'cyclone') {
      const cluster = this.selectDensestCluster(true);
      if (!cluster) return false;
      const count = 1 + this.stacks('cyclone_extra');
      const radius = 92 * (1 + 0.35 * this.stacks('cyclone_size'));
      const pullSpeed = 45 * (1 + 0.35 * this.stacks('cyclone_size'));
      const durationSec = 3.2 + 1.6 * this.stacks('cyclone_dur');
      const baseMult = 0.48 * this.getSkillRankMult('cyclone');
      const isFire = this.hasSyn('syn_fire_tornado');
      const isBlizzard = this.hasSyn('syn_blizzard_vortex');
      const kind: HazardKind = isFire
        ? 'fire_tornado'
        : isBlizzard
          ? 'blizzard_vortex'
          : 'cyclone';
      const elem: ElementType = isFire ? 'fire' : isBlizzard ? 'ice' : 'wind';
      const mult = isFire ? baseMult * 1.75 : baseMult;

      for (let i = 0; i < count; i++) {
        const cx =
          i === 0
            ? cluster.x
            : clamp(
                cluster.x + (cluster.x < 270 ? 140 : -140),
                60,
                BASE_STATS.ARENA_WIDTH - 60,
              );
        const cy = clamp(cluster.y - i * 40, 80, BASE_STATS.WALL_Y - 80);
        this.hazards.push({
          id: this.nextEntityId++,
          kind,
          element: elem,
          x: cx,
          y: cy,
          vx: 0,
          vy: 0,
          radius,
          width: 0,
          angle: 0,
          remainingSec: durationSec,
          durationSec,
          tickTimer: 0,
          tickInterval: 0.4,
          auxTimer: 1.0, // blizzard frost stack timer
          auxTimer2: 0.8, // thunder vortex timer
          mult,
          source: 'cyclone',
          pullSpeed,
          shotsLeft: 0,
          hitIds: new Set<number>(),
          dead: false,
        });
      }

      this.events.push({
        type: 'skill_cast',
        skillId: 'cyclone',
        x: cluster.x,
        y: cluster.y,
        targetX: cluster.x,
        targetY: cluster.y,
        synergyVariant: isFire
          ? 'syn_fire_tornado'
          : isBlizzard
            ? 'syn_blizzard_vortex'
            : this.hasSyn('syn_thunder_vortex')
              ? 'syn_thunder_vortex'
              : undefined,
      });
      return true;
    }

    if (skillId === 'armored_car') {
      const target = this.selectTarget(false, 'closest_wall');
      if (!target) return false;
      const fleet = 1 + this.stacks('car_fleet');
      const mult = 1.65 * this.getSkillRankMult('armored_car');
      const baseX = target.x;

      for (let i = 0; i < fleet; i++) {
        const laneX = clamp(baseX + (i - (fleet - 1) / 2) * 76, 40, BASE_STATS.ARENA_WIDTH - 40);
        this.hazards.push({
          id: this.nextEntityId++,
          kind: 'armored_car',
          element: 'physical',
          x: laneX,
          y: BASE_STATS.WALL_Y,
          vx: 0,
          vy: -380,
          radius: 27,
          width: 54,
          angle: -Math.PI / 2,
          remainingSec: 2.5,
          durationSec: 2.5,
          tickTimer: 0,
          tickInterval: 0.35, // tesla ram interval
          auxTimer: 0,
          auxTimer2: 0,
          mult,
          source: 'armored_car',
          pullSpeed: 0,
          shotsLeft: 0,
          hitIds: new Set<number>(),
          trailSpawnY: BASE_STATS.WALL_Y,
          dead: false,
        });
      }

      // syn_doomsday_convoy: extra 96px flagship tank (1.5x dmg, executes non-boss normal <= 20% HP)
      if (this.hasSyn('syn_doomsday_convoy')) {
        this.hazards.push({
          id: this.nextEntityId++,
          kind: 'doomsday_tank',
          element: 'physical',
          x: clamp(baseX, 55, BASE_STATS.ARENA_WIDTH - 55),
          y: BASE_STATS.WALL_Y + 24,
          vx: 0,
          vy: -340,
          radius: 48,
          width: 96,
          angle: -Math.PI / 2,
          remainingSec: 2.8,
          durationSec: 2.8,
          tickTimer: 0,
          tickInterval: 0.35,
          auxTimer: 0,
          auxTimer2: 0,
          mult: mult * 1.5,
          source: 'syn_doomsday_convoy',
          pullSpeed: 0,
          shotsLeft: 0,
          hitIds: new Set<number>(),
          trailSpawnY: BASE_STATS.WALL_Y,
          dead: false,
        });
      }

      this.events.push({
        type: 'skill_cast',
        skillId: 'armored_car',
        x: baseX,
        y: BASE_STATS.WALL_Y,
        targetX: target.x,
        targetY: target.y,
        synergyVariant: this.hasSyn('syn_doomsday_convoy')
          ? 'syn_doomsday_convoy'
          : this.hasSyn('syn_scorched_convoy')
            ? 'syn_scorched_convoy'
            : this.hasSyn('syn_cryo_plow')
              ? 'syn_cryo_plow'
              : this.hasSyn('syn_tesla_ram')
                ? 'syn_tesla_ram'
                : undefined,
      });
      return true;
    }

    if (skillId === 'drone_strike') {
      const target = this.selectTarget(true, 'drone_priority');
      if (!target) return false;
      const droneCount = 1 + this.stacks('drone_count');
      const salvo = 4 + 3 * this.stacks('drone_salvo');
      const mult = 1.05 * this.getSkillRankMult('drone_strike');

      for (let i = 0; i < droneCount; i++) {
        const startX = clamp(150 + i * 120 + this.randFloat() * 40, 60, BASE_STATS.ARENA_WIDTH - 60);
        this.hazards.push({
          id: this.nextEntityId++,
          kind: 'drone',
          element: 'ordnance',
          x: startX,
          y: BASE_STATS.WALL_Y - 120 - i * 35,
          vx: 0,
          vy: 0,
          radius: 18,
          width: 0,
          angle: 0,
          remainingSec: 6.0,
          durationSec: 6.0,
          tickTimer: 0.1 + i * 0.08,
          tickInterval: 0.35,
          auxTimer: 0,
          auxTimer2: 0,
          mult,
          source: 'drone_strike',
          pullSpeed: 0,
          shotsLeft: salvo,
          hitIds: new Set<number>(),
          dead: false,
        });
      }

      this.events.push({
        type: 'skill_cast',
        skillId: 'drone_strike',
        x: BASE_STATS.TURRET_X,
        y: BASE_STATS.WALL_Y - 100,
        targetX: target.x,
        targetY: target.y,
        synergyVariant: this.hasSyn('syn_napalm_drone')
          ? 'syn_napalm_drone'
          : this.hasSyn('syn_cryo_drone')
            ? 'syn_cryo_drone'
            : this.hasSyn('syn_emp_swarm')
              ? 'syn_emp_swarm'
              : undefined,
      });
      return true;
    }

    return false;
  }

  private updateWeaponsAndSkills(): void {
    // 1. Queued burst shots (gun burst & thermobaric extra)
    if (this.queuedBursts.length > 0) {
      let w = 0;
      for (let i = 0; i < this.queuedBursts.length; i++) {
        const q = this.queuedBursts[i];
        q.delaySec -= DT;
        if (q.delaySec <= 0) {
          if (q.kind === 'gun') this.fireGunVolley(false);
          else this.fireThermobaricRocket();
        } else {
          this.queuedBursts[w++] = q;
        }
      }
      this.queuedBursts.length = w;
    }

    // 2. Main gun fire cycle
    this.gunCooldown -= DT;
    if (this.gunCooldown <= 0 && this.enemies.length > 0) {
      const target = this.selectTarget(true, 'closest_wall');
      if (target) {
        const fireRate =
          BASE_STATS.GUN_FIRE_RATE *
          this.config.stats.gunFireRateMult *
          (this.hasSyn('syn_gatling_overdrive') ? 1.35 : 1.0);
        this.gunCooldown = 1 / Math.max(0.2, fireRate);
        this.gunCycleCount += 1;

        const isBarrage =
          this.hasSyn('syn_gatling_overdrive') && this.gunCycleCount % 5 === 0;
        this.fireGunVolley(isBarrage);

        const burstExtra = this.stacks('gun_burst');
        for (let b = 1; b <= burstExtra; b++) {
          this.queuedBursts.push({ delaySec: b * 0.06, kind: 'gun' });
        }
      }
    }

    // 3. Active skills
    for (let i = 0; i < this.activeSkillOrder.length; i++) {
      const skillId = this.activeSkillOrder[i];
      let cd = (this.skillCooldowns.get(skillId) ?? 0) - DT;
      if (cd <= 0 && this.enemies.length > 0) {
        if (this.castSkill(skillId)) {
          cd = this.getSkillCooldownTotal(skillId);
        } else {
          cd = 0;
        }
      }
      this.skillCooldowns.set(skillId, Math.max(0, cd));
    }

    // 4. syn_orbital_laser (every 6.0s when owned)
    if (this.hasSyn('syn_orbital_laser') && this.ownedSkills.has('drone_strike')) {
      this.orbitalLaserCd -= DT;
      if (this.orbitalLaserCd <= 0 && this.enemies.length > 0) {
        const target = this.selectTarget(true, 'highest_hp');
        if (target) {
          this.orbitalLaserCd = 6.0;
          const beamX = target.x;
          this.hazards.push({
            id: this.nextEntityId++,
            kind: 'orbital_laser',
            element: 'energy',
            x: beamX,
            y: 0,
            x2: beamX,
            y2: BASE_STATS.WALL_Y,
            vx: 0,
            vy: 0,
            radius: 45,
            width: 90,
            angle: Math.PI / 2,
            remainingSec: 0.45,
            durationSec: 0.45,
            tickTimer: 99,
            tickInterval: 99,
            auxTimer: 0,
            auxTimer2: 0,
            mult: 4.5,
            source: 'syn_orbital_laser',
            pullSpeed: 0,
            shotsLeft: 0,
            hitIds: new Set<number>(),
            dead: false,
          });
          this.events.push({
            type: 'explosion',
            x: beamX,
            y: target.y,
            radius: 90,
            element: 'energy',
            big: true,
          });
          for (let j = 0; j < this.enemies.length; j++) {
            const e = this.enemies[j];
            if (e.dead) continue;
            if (Math.abs(e.x - beamX) <= 45 + e.radius) {
              this.applyDamageToEnemy(e, {
                source: 'syn_orbital_laser',
                element: 'energy',
                skillMult: 4.5,
              });
            }
          }
        }
      }
    }
  }

  // ==================== PROJECTILES ====================

  private triggerThermobaricExplosion(p: ProjectileInternal, primaryTarget: EnemyInternal | null): void {
    const burnDur = 4.0 + 2.0 * this.stacks('thermo_burn');
    const burnMult = 1 + 0.6 * this.stacks('thermo_burn');
    const knockback = 24 + 20 * this.stacks('thermo_radius');
    const wasPrimaryBurning = primaryTarget ? primaryTarget.burnRemaining > 0 : false;
    let anyBurningHit = wasPrimaryBurning;

    this.events.push({
      type: 'explosion',
      x: p.x,
      y: p.y,
      radius: p.explodeRadius,
      element: 'fire',
    });

    this.grid.queryCircle(p.x, p.y, p.explodeRadius, (idx) => {
      const e = this.enemies[idx];
      if (!e || e.dead) return;
      const dx = e.x - p.x;
      const dy = e.y - p.y;
      const rr = p.explodeRadius + e.radius;
      if (dx * dx + dy * dy <= rr * rr) {
        if (e.burnRemaining > 0) anyBurningHit = true;
        this.applyDamageToEnemy(e, {
          source: 'thermobaric',
          element: 'fire',
          skillMult: p.mult,
          applyBurn: { duration: burnDur, dmgMult: burnMult },
          applyKnockbackPx: knockback,
        });
      }
    });

    // syn_thermo_nova: hitting an already burning target triggers 115px 1.8x thermal supernova
    if (anyBurningHit && this.hasSyn('syn_thermo_nova')) {
      this.events.push({
        type: 'explosion',
        x: p.x,
        y: p.y,
        radius: 115,
        element: 'fire',
        big: true,
      });
      this.grid.queryCircle(p.x, p.y, 115, (idx) => {
        const e = this.enemies[idx];
        if (!e || e.dead) return;
        const dx = e.x - p.x;
        const dy = e.y - p.y;
        const rr = 115 + e.radius;
        if (dx * dx + dy * dy <= rr * rr) {
          this.applyDamageToEnemy(e, {
            source: 'syn_thermo_nova',
            element: 'fire',
            skillMult: p.mult * 1.8,
            applyBurn: { duration: burnDur, dmgMult: burnMult },
          });
        }
      });
    }
  }

  private detonateDroneBomb(p: ProjectileInternal): void {
    const isNapalm = p.kind === 'napalm_bomb';
    const isCryo = p.kind === 'cryo_bomb';
    const isEmpSwarm = this.hasSyn('syn_emp_swarm');
    const radius = isCryo ? 85 : 46;
    const elem: ElementType = isNapalm ? 'fire' : isCryo ? 'ice' : 'ordnance';

    this.events.push({
      type: 'explosion',
      x: p.x,
      y: p.y,
      radius,
      element: elem,
    });

    this.grid.queryCircle(p.x, p.y, radius, (idx) => {
      const e = this.enemies[idx];
      if (!e || e.dead) return;
      const dx = e.x - p.x;
      const dy = e.y - p.y;
      const rr = radius + e.radius;
      if (dx * dx + dy * dy <= rr * rr) {
        const extraTarget =
          isEmpSwarm && (e.isElite || e.isBoss || e.flying) ? 0.65 : 0;
        this.applyDamageToEnemy(e, {
          source: 'drone_strike',
          element: elem,
          skillMult: p.mult,
          extraTargetBonus: extraTarget,
          applySlow: isCryo ? { duration: 3.0, factor: 0.55 } : undefined,
        });
      }
    });

    if (isNapalm) {
      this.hazards.push({
        id: this.nextEntityId++,
        kind: 'fire_zone',
        element: 'fire',
        x: p.x,
        y: p.y,
        vx: 0,
        vy: 0,
        radius: 70,
        width: 0,
        angle: 0,
        remainingSec: 3.5,
        durationSec: 3.5,
        tickTimer: 0.1,
        tickInterval: 0.5,
        auxTimer: 0,
        auxTimer2: 0,
        mult: 0.55,
        source: 'syn_napalm_drone',
        pullSpeed: 0,
        shotsLeft: 0,
        hitIds: new Set<number>(),
        dead: false,
      });
    } else if (isCryo) {
      this.hazards.push({
        id: this.nextEntityId++,
        kind: 'cryo_mist',
        element: 'ice',
        x: p.x,
        y: p.y,
        vx: 0,
        vy: 0,
        radius: 85,
        width: 0,
        angle: 0,
        remainingSec: 3.0,
        durationSec: 3.0,
        tickTimer: 0.1,
        tickInterval: 0.5,
        auxTimer: 0,
        auxTimer2: 0,
        mult: 0,
        source: 'syn_cryo_drone',
        pullSpeed: 0,
        shotsLeft: 0,
        hitIds: new Set<number>(),
        dead: false,
      });
    }

    if (isEmpSwarm) {
      this.grid.queryCircle(p.x, p.y, 60, (idx) => {
        const e = this.enemies[idx];
        if (!e || e.dead) return;
        const dx = e.x - p.x;
        const dy = e.y - p.y;
        const rr = 60 + e.radius;
        if (dx * dx + dy * dy <= rr * rr) {
          this.events.push({
            type: 'chain_arc',
            x1: p.x,
            y1: p.y,
            x2: e.x,
            y2: e.y,
            element: 'electric',
          });
          this.applyDamageToEnemy(e, {
            source: 'syn_emp_swarm',
            element: 'electric',
            skillMult: 0.65,
            extraTargetBonus: e.isElite || e.isBoss || e.flying ? 0.65 : 0,
            applyShockDur: 4.0,
          });
        }
      });
    }
  }

  private updateProjectiles(): void {
    const hasWindBlade = this.hasSyn('syn_wind_blade');
    const newProjectiles: ProjectileInternal[] = [];

    for (let i = 0; i < this.projectiles.length; i++) {
      const p = this.projectiles[i];
      if (p.dead) continue;

      p.prevX = p.x;
      p.prevY = p.y;
      p.x += p.vx * DT;
      p.y += p.vy * DT;
      p.ttl -= DT;

      if (p.fromEnemy) {
        if (p.y >= BASE_STATS.WALL_Y) {
          p.dead = true;
          this.damageWall(p.wallDmg, null, p.x);
        } else if (p.ttl <= 0) {
          p.dead = true;
        }
        continue;
      }

      // Out of bounds / expired
      if (
        p.ttl <= 0 ||
        p.x < -60 ||
        p.x > BASE_STATS.ARENA_WIDTH + 60 ||
        p.y < -100 ||
        p.y > BASE_STATS.ARENA_HEIGHT + 40
      ) {
        p.dead = true;
        continue;
      }

      // Drone bombs detonate when reaching target position
      if (
        p.kind === 'drone_bomb' ||
        p.kind === 'napalm_bomb' ||
        p.kind === 'cryo_bomb'
      ) {
        if (p.targetX !== undefined && p.targetY !== undefined) {
          const dx = p.targetX - p.x;
          const dy = p.targetY - p.y;
          if (dx * dx + dy * dy <= 18 * 18) {
            p.dead = true;
            this.detonateDroneBomb(p);
          }
        }
        continue;
      }

      // syn_wind_blade: main gun bullet passing through a cyclone splits into 3 wind blades
      if (hasWindBlade && p.kind === 'bullet') {
        let converted = false;
        for (let h = 0; h < this.hazards.length; h++) {
          const hz = this.hazards[h];
          if (
            hz.dead ||
            (hz.kind !== 'cyclone' && hz.kind !== 'fire_tornado' && hz.kind !== 'blizzard_vortex')
          ) {
            continue;
          }
          const hit = segmentCircleHit(p.prevX, p.prevY, p.x, p.y, hz.x, hz.y, hz.radius);
          if (hit.hit) {
            converted = true;
            p.dead = true;
            const speed = 1050;
            for (let b = -1; b <= 1; b++) {
              const a = p.angle + b * 0.2;
              newProjectiles.push({
                id: this.nextEntityId++,
                kind: 'wind_blade',
                element: 'wind',
                x: p.x,
                y: p.y,
                prevX: p.x,
                prevY: p.y,
                vx: Math.cos(a) * speed,
                vy: Math.sin(a) * speed,
                angle: a,
                radius: 9,
                fromEnemy: false,
                source: 'syn_wind_blade',
                mult: p.mult * 1.5,
                maxHits: p.maxHits + 2,
                hitsDone: 0,
                hitIds: new Set<number>(p.hitIds),
                ricochetsLeft: 0,
                canSplit: false,
                canExplode: false,
                explodeRadius: 0,
                explodeMult: 0,
                isGunBullet: false,
                gunCritRateBonus: p.gunCritRateBonus,
                gunCritDmgBonus: p.gunCritDmgBonus,
                wallDmg: 0,
                ttl: 1.5,
                dead: false,
              });
            }
            break;
          }
        }
        if (converted) continue;
      }

      // Continuous Swept Segment-Circle collision via SpatialGrid
      let bestEnemy: EnemyInternal | null = null;
      let bestT = 2.0;

      this.grid.querySegment(p.prevX, p.prevY, p.x, p.y, p.radius, (idx) => {
        const e = this.enemies[idx];
        if (!e || e.dead || p.hitIds.has(e.id)) return;
        const hit = segmentCircleHit(
          p.prevX,
          p.prevY,
          p.x,
          p.y,
          e.x,
          e.y,
          p.radius + e.radius,
        );
        if (hit.hit && hit.t < bestT) {
          bestT = hit.t;
          bestEnemy = e;
        }
      });

      if (!bestEnemy) {
        // Thermobaric also detonates if it reaches its aimed target location
        if (p.kind === 'thermobaric' && p.targetX !== undefined && p.targetY !== undefined) {
          const dx = p.targetX - p.x;
          const dy = p.targetY - p.y;
          if (dx * dx + dy * dy <= 20 * 20) {
            p.dead = true;
            this.triggerThermobaricExplosion(p, null);
          }
        }
        continue;
      }

      const target: EnemyInternal = bestEnemy;
      p.hitIds.add(target.id);
      p.hitsDone += 1;

      // Resolve by projectile kind
      if (p.kind === 'thermobaric') {
        p.dead = true;
        this.triggerThermobaricExplosion(p, target);
        continue;
      }

      if (p.kind === 'dry_ice') {
        const wasFrozenBefore = target.freezeRemaining > 0;
        const freezeChance = Math.min(1.0, 0.35 + 0.25 * this.stacks('ice_pierce'));
        const freezeDur =
          this.randFloat() < freezeChance
            ? 1.8 + 1.0 * this.stacks('ice_freeze_dur')
            : 0;

        this.applyDamageToEnemy(target, {
          source: 'dry_ice',
          element: 'ice',
          skillMult: p.mult,
          maxHits: p.maxHits,
          applySlow: { duration: 3.0, factor: 0.4 },
          applyFreezeDur: freezeDur,
        });

        // syn_ice_shatter: hitting already frozen target triggers 85px 1.6x shatter + 2.5s slow
        if (wasFrozenBefore && this.hasSyn('syn_ice_shatter')) {
          this.events.push({
            type: 'explosion',
            x: target.x,
            y: target.y,
            radius: 85,
            element: 'ice',
            big: true,
          });
          this.grid.queryCircle(target.x, target.y, 85, (idx) => {
            const other = this.enemies[idx];
            if (!other || other.dead) return;
            const dx = other.x - target.x;
            const dy = other.y - target.y;
            const rr = 85 + other.radius;
            if (dx * dx + dy * dy <= rr * rr) {
              this.applyDamageToEnemy(other, {
                source: 'syn_ice_shatter',
                element: 'ice',
                skillMult: p.mult * 1.6,
                applySlow: { duration: 2.5, factor: 0.4 },
              });
            }
          });
        }

        if (p.hitsDone >= p.maxHits) p.dead = true;
        continue;
      }

      // Main gun bullet / split bullet / wind blade
      const burnDur = 4.0 + 2.0 * this.stacks('thermo_burn');
      const burnMult = 1 + 0.6 * this.stacks('thermo_burn');
      const isSpreadFire = p.isGunBullet && this.hasSyn('syn_spread_fire');
      const isFrostRifle = p.isGunBullet && this.hasSyn('syn_frost_rifle');
      const isVoltRifle = p.isGunBullet && this.hasSyn('syn_volt_rifle');

      const frostFreezeDur =
        isFrostRifle && this.randFloat() < 0.18 ? 1.0 : 0;

      const hitRes = this.applyDamageToEnemy(target, {
        source: p.source,
        element: p.element,
        skillMult: p.mult,
        extraCritRate: p.gunCritRateBonus,
        extraCritDmg: p.gunCritDmgBonus,
        maxHits: p.maxHits,
        applyBurn: isSpreadFire ? { duration: burnDur, dmgMult: burnMult } : undefined,
        applySlow: isFrostRifle ? { duration: 2.5, factor: 0.35 } : undefined,
        applyFreezeDur: frostFreezeDur,
      });

      // Shield block consumes single-hit bullet cleanly without splitting/ricocheting
      if (hitRes.blocked) {
        p.dead = true;
        continue;
      }

      // Gun explosion / shrapnel storm explosion
      if (p.canExplode && p.explodeRadius > 0) {
        this.events.push({
          type: 'explosion',
          x: target.x,
          y: target.y,
          radius: p.explodeRadius,
          element: p.element,
        });
        this.grid.queryCircle(target.x, target.y, p.explodeRadius, (idx) => {
          const other = this.enemies[idx];
          if (!other || other.dead || other.id === target.id) return;
          const dx = other.x - target.x;
          const dy = other.y - target.y;
          const rr = p.explodeRadius + other.radius;
          if (dx * dx + dy * dy <= rr * rr) {
            this.applyDamageToEnemy(other, {
              source: p.source,
              element: p.element,
              skillMult: p.explodeMult,
              extraCritRate: p.gunCritRateBonus,
              extraCritDmg: p.gunCritDmgBonus,
              applyBurn: isSpreadFire ? { duration: burnDur, dmgMult: burnMult } : undefined,
            });
          }
        });
      }

      // Gun split on first hit
      if (p.canSplit && p.hitsDone === 1) {
        p.canSplit = false;
        const shrapnel = this.hasSyn('syn_shrapnel_storm');
        const splitOffset = (35 * Math.PI) / 180;
        const gunMult = computeGunMult(
          this.stacks('gun_dmg'),
          this.stacks('gun_volley'),
          this.stacks('gun_burst'),
        );
        for (const sign of [-1, 1]) {
          const a = p.angle + sign * splitOffset;
          newProjectiles.push({
            id: this.nextEntityId++,
            kind: 'bullet_split',
            element: p.element,
            x: target.x,
            y: target.y,
            prevX: target.x,
            prevY: target.y,
            vx: Math.cos(a) * BASE_STATS.GUN_BULLET_SPEED * 0.9,
            vy: Math.sin(a) * BASE_STATS.GUN_BULLET_SPEED * 0.9,
            angle: a,
            radius: 4,
            fromEnemy: false,
            source: shrapnel ? 'syn_shrapnel_storm' : 'gun_split',
            mult: gunMult * 0.45,
            maxHits: 1,
            hitsDone: 0,
            hitIds: new Set<number>([target.id]),
            ricochetsLeft: 0,
            canSplit: false,
            canExplode: shrapnel,
            explodeRadius: shrapnel ? 38 : 0,
            explodeMult: shrapnel ? gunMult * 0.4 : 0,
            isGunBullet: false,
            gunCritRateBonus: p.gunCritRateBonus,
            gunCritDmgBonus: p.gunCritDmgBonus,
            wallDmg: 0,
            ttl: 0.7,
            dead: false,
          });
        }
      }

      // Gun ricochet (or pierce)
      if (p.hitsDone >= p.maxHits) {
        if (p.ricochetsLeft > 0) {
          let bounceTarget: EnemyInternal | null = null;
          const candidates: EnemyInternal[] = [];
          this.grid.queryCircle(target.x, target.y, 110, (idx) => {
            const other = this.enemies[idx];
            if (!other || other.dead || p.hitIds.has(other.id)) return;
            const dx = other.x - target.x;
            const dy = other.y - target.y;
            if (dx * dx + dy * dy <= (110 + other.radius) * (110 + other.radius)) {
              candidates.push(other);
            }
          });
          if (candidates.length > 0) {
            bounceTarget = candidates[this.randInt(0, candidates.length)];
          }

          if (bounceTarget) {
            p.ricochetsLeft -= 1;
            p.hitsDone = p.maxHits - 1; // allow next hit
            const gunMult = computeGunMult(
              this.stacks('gun_dmg'),
              this.stacks('gun_volley'),
              this.stacks('gun_burst'),
            );
            p.mult = gunMult * 0.7;
            const bAngle = Math.atan2(bounceTarget.y - target.y, bounceTarget.x - target.x);
            p.x = target.x;
            p.y = target.y;
            p.prevX = target.x;
            p.prevY = target.y;
            p.angle = bAngle;
            p.vx = Math.cos(bAngle) * BASE_STATS.GUN_BULLET_SPEED;
            p.vy = Math.sin(bAngle) * BASE_STATS.GUN_BULLET_SPEED;

            // syn_volt_rifle: every ricochet triggers 50px electric arc (0.45 * gunMult) + shock
            if (isVoltRifle) {
              this.events.push({
                type: 'chain_arc',
                x1: target.x,
                y1: target.y,
                x2: bounceTarget.x,
                y2: bounceTarget.y,
                element: 'electric',
              });
              this.grid.queryCircle(target.x, target.y, 50, (idx) => {
                const other = this.enemies[idx];
                if (!other || other.dead) return;
                const dx = other.x - target.x;
                const dy = other.y - target.y;
                if (dx * dx + dy * dy <= (50 + other.radius) * (50 + other.radius)) {
                  this.applyDamageToEnemy(other, {
                    source: 'syn_volt_rifle',
                    element: 'electric',
                    skillMult: gunMult * 0.45,
                    applyShockDur: 4.0,
                  });
                }
              });
            }
          } else {
            p.dead = true;
          }
        } else {
          p.dead = true;
        }
      }
    }

    // Compact projectiles and append newly spawned
    let w = 0;
    for (let i = 0; i < this.projectiles.length; i++) {
      if (!this.projectiles[i].dead) this.projectiles[w++] = this.projectiles[i];
    }
    this.projectiles.length = w;
    for (let i = 0; i < newProjectiles.length; i++) {
      this.projectiles.push(newProjectiles[i]);
    }
  }

  // ==================== HAZARDS ====================

  private updateHazards(): void {
    const newHazards: HazardInternal[] = [];

    for (let i = 0; i < this.hazards.length; i++) {
      const h = this.hazards[i];
      if (h.dead) continue;

      h.remainingSec -= DT;

      if (h.kind === 'beam_ray') {
        h.tickTimer -= DT;
        if (h.tickTimer <= 0) {
          h.tickTimer += h.tickInterval;
          const x1 = h.x;
          const y1 = h.y;
          const x2 = h.x2 ?? h.x;
          const y2 = h.y2 ?? 0;
          const halfW = h.width / 2;
          const hasMelt = this.hasSyn('syn_melt_focus');
          const hasPrism = this.hasSyn('syn_prism_beam');
          const hasOvercharge = this.hasSyn('syn_overcharge_beam');

          this.grid.querySegment(x1, y1, x2, y2, halfW, (idx) => {
            const e = this.enemies[idx];
            if (!e || e.dead) return;
            const hit = segmentCircleHit(x1, y1, x2, y2, e.x, e.y, halfW + e.radius);
            if (!hit.hit) return;

            const isBurning = e.burnRemaining > 0;
            const isFrozen = e.freezeRemaining > 0;
            const effMult = hasMelt && isBurning ? h.mult * 1.8 : h.mult;

            this.applyDamageToEnemy(e, {
              source: 'beam_ray',
              element: 'energy',
              skillMult: effMult,
              highFreqProcMult: 0.25,
            });

            // syn_overcharge_beam: per-tick 0.6% maxHp true dmg (capped at 0.35 * ATK) vs Elite/Boss
            if (hasOvercharge && !e.dead && (e.isElite || e.isBoss)) {
              const trueMult = Math.min(0.35, (e.maxHp * 0.006) / Math.max(1, this.config.stats.atk));
              this.applyDamageToEnemy(e, {
                source: 'syn_overcharge_beam',
                element: 'energy',
                skillMult: trueMult,
                isTrueElemental: true,
                canCrit: false,
                highFreqProcMult: 0.25,
              });
            }

            // syn_melt_focus: every 1.0s fire ring 60px (0.90x ATK fire)
            if (hasMelt && isBurning && e.meltFocusRingCd <= 0) {
              e.meltFocusRingCd = 1.0;
              this.events.push({
                type: 'explosion',
                x: e.x,
                y: e.y,
                radius: 60,
                element: 'fire',
              });
              this.grid.queryCircle(e.x, e.y, 60, (idx2) => {
                const other = this.enemies[idx2];
                if (!other || other.dead) return;
                const dx = other.x - e.x;
                const dy = other.y - e.y;
                if (dx * dx + dy * dy <= (60 + other.radius) * (60 + other.radius)) {
                  this.applyDamageToEnemy(other, {
                    source: 'syn_melt_focus',
                    element: 'fire',
                    skillMult: 0.9,
                  });
                }
              });
            }

            // syn_prism_beam: hitting frozen target refracts to up to 3 nearby enemies (50% dmg)
            if (hasPrism && isFrozen && !h.isSubBeam) {
              let refracted = 0;
              this.grid.queryCircle(e.x, e.y, 160, (idx2) => {
                if (refracted >= 3) return false;
                const other = this.enemies[idx2];
                if (!other || other.dead || other.id === e.id) return;
                const dx = other.x - e.x;
                const dy = other.y - e.y;
                if (dx * dx + dy * dy <= (160 + other.radius) * (160 + other.radius)) {
                  refracted += 1;
                  this.events.push({
                    type: 'chain_arc',
                    x1: e.x,
                    y1: e.y,
                    x2: other.x,
                    y2: other.y,
                    element: 'energy',
                  });
                  this.applyDamageToEnemy(other, {
                    source: 'syn_prism_beam',
                    element: 'energy',
                    skillMult: h.mult * 0.5,
                    highFreqProcMult: 0.25,
                  });
                }
              });
            }
          });
        }

        // End of beam: syn_overcharge_beam 65px electromagnetic burst (1.4x ATK electric + shock)
        if (h.remainingSec <= 0) {
          h.dead = true;
          if (this.hasSyn('syn_overcharge_beam') && !h.isSubBeam) {
            const ex = h.vx; // stored target X
            const ey = h.vy; // stored target Y
            this.events.push({
              type: 'explosion',
              x: ex,
              y: ey,
              radius: 65,
              element: 'electric',
              big: true,
            });
            this.grid.queryCircle(ex, ey, 65, (idx) => {
              const e = this.enemies[idx];
              if (!e || e.dead) return;
              const dx = e.x - ex;
              const dy = e.y - ey;
              if (dx * dx + dy * dy <= (65 + e.radius) * (65 + e.radius)) {
                this.applyDamageToEnemy(e, {
                  source: 'syn_overcharge_beam',
                  element: 'electric',
                  skillMult: 1.4,
                  applyShockDur: 4.0,
                });
              }
            });
          }
        }
        continue;
      }

      if (h.kind === 'cyclone' || h.kind === 'fire_tornado' || h.kind === 'blizzard_vortex') {
        // Continuous pull towards vortex center
        this.grid.queryCircle(h.x, h.y, h.radius, (idx) => {
          const e = this.enemies[idx];
          if (!e || e.dead) return;
          const dx = h.x - e.x;
          const dy = h.y - e.y;
          const distSq = dx * dx + dy * dy;
          if (distSq > h.radius * h.radius) return;
          if (e.isBoss) {
            this.applySlowStatus(e, 0.3, 0.2);
          } else if (distSq > 16) {
            const dist = Math.sqrt(distSq);
            const pullMult = e.isElite ? 0.4 : 1.0;
            const step = Math.min(dist, h.pullSpeed * pullMult * DT);
            e.x = clamp(e.x + (dx / dist) * step, e.radius + 8, BASE_STATS.ARENA_WIDTH - e.radius - 8);
            e.y = clamp(e.y + (dy / dist) * step, BASE_STATS.SPAWN_MIN_Y, BASE_STATS.WALL_Y - e.radius);
          }
        });

        // Damage tick (0.4s)
        h.tickTimer -= DT;
        if (h.tickTimer <= 0) {
          h.tickTimer += h.tickInterval;
          const isFire = this.hasSyn('syn_fire_tornado');
          const burnDur = 4.0 + 2.0 * this.stacks('thermo_burn');
          const burnMult = 1 + 0.6 * this.stacks('thermo_burn');
          this.grid.queryCircle(h.x, h.y, h.radius, (idx) => {
            const e = this.enemies[idx];
            if (!e || e.dead) return;
            const dx = e.x - h.x;
            const dy = e.y - h.y;
            const rr = h.radius + e.radius;
            if (dx * dx + dy * dy <= rr * rr) {
              this.applyDamageToEnemy(e, {
                source: 'cyclone',
                element: h.element,
                skillMult: h.mult,
                highFreqProcMult: 0.25,
                applyBurn: isFire ? { duration: burnDur, dmgMult: burnMult } : undefined,
              });
            }
          });
        }

        // syn_blizzard_vortex: every 1.0s add frost stack; at 2 stacks freeze 1.8s
        if (this.hasSyn('syn_blizzard_vortex')) {
          h.auxTimer -= DT;
          if (h.auxTimer <= 0) {
            h.auxTimer += 1.0;
            this.grid.queryCircle(h.x, h.y, h.radius, (idx) => {
              const e = this.enemies[idx];
              if (!e || e.dead) return;
              const dx = e.x - h.x;
              const dy = e.y - h.y;
              if (dx * dx + dy * dy <= (h.radius + e.radius) * (h.radius + e.radius)) {
                e.frostStacks += 1;
                if (e.frostStacks >= 2) {
                  e.frostStacks = 0;
                  this.applyFreezeStatus(e, 1.8);
                }
              }
            });
          }
        }

        // syn_thunder_vortex: every 0.8s strike up to 2 random enemies within 130px (1.1x ATK + 40px splash + shock)
        if (this.hasSyn('syn_thunder_vortex')) {
          h.auxTimer2 -= DT;
          if (h.auxTimer2 <= 0) {
            h.auxTimer2 += 0.8;
            const cands: EnemyInternal[] = [];
            this.grid.queryCircle(h.x, h.y, 130, (idx) => {
              const e = this.enemies[idx];
              if (!e || e.dead) return;
              const dx = e.x - h.x;
              const dy = e.y - h.y;
              if (dx * dx + dy * dy <= (130 + e.radius) * (130 + e.radius)) {
                cands.push(e);
              }
            });
            for (let s = 0; s < 2 && cands.length > 0; s++) {
              const pick = this.randInt(0, cands.length);
              const t = cands.splice(pick, 1)[0];
              this.events.push({
                type: 'chain_arc',
                x1: h.x,
                y1: h.y,
                x2: t.x,
                y2: t.y,
                element: 'electric',
              });
              this.grid.queryCircle(t.x, t.y, 40, (idx) => {
                const other = this.enemies[idx];
                if (!other || other.dead) return;
                const dx = other.x - t.x;
                const dy = other.y - t.y;
                if (dx * dx + dy * dy <= (40 + other.radius) * (40 + other.radius)) {
                  this.applyDamageToEnemy(other, {
                    source: 'syn_thunder_vortex',
                    element: 'electric',
                    skillMult: other.id === t.id ? 1.1 : 0.55,
                    applyShockDur: 4.0,
                  });
                }
              });
            }
          }
        }

        if (h.remainingSec <= 0) h.dead = true;
        continue;
      }

      if (h.kind === 'armored_car' || h.kind === 'doomsday_tank') {
        const prevY = h.y;
        h.y += h.vy * DT;
        const halfW = h.width / 2;
        const kb = 110;
        const hasStun = this.stacks('car_stun') > 0;
        const hasCryoPlow = this.hasSyn('syn_cryo_plow');
        const isTank = h.kind === 'doomsday_tank';

        // Hit ground enemies only!
        this.grid.querySegment(h.x, prevY, h.x, h.y, halfW, (idx) => {
          const e = this.enemies[idx];
          if (!e || e.dead || e.flying || h.hitIds.has(e.id)) return;
          if (Math.abs(e.x - h.x) <= halfW + e.radius && e.y >= h.y - 28 && e.y <= prevY + 28) {
            h.hitIds.add(e.id);
            const wasFrozen = e.freezeRemaining > 0;
            const dmgMult = hasCryoPlow && wasFrozen ? h.mult * 2.2 : h.mult;
            const tankExecute = isTank && !e.isBoss && !e.isElite && e.hp / e.maxHp <= 0.2;
            this.applyDamageToEnemy(e, {
              source: h.source,
              element: 'physical',
              skillMult: dmgMult,
              applyKnockbackPx: kb,
              applyStunDur: hasStun ? 1.2 : 0,
              applyFreezeDur: hasCryoPlow && !wasFrozen ? 1.5 : 0,
              forceExecute: tankExecute,
            });
          }
        });

        // syn_scorched_convoy: leave scorched fire trail behind car
        if (this.hasSyn('syn_scorched_convoy') && h.trailSpawnY !== undefined) {
          if (h.trailSpawnY - h.y >= 64) {
            h.trailSpawnY = h.y;
            newHazards.push({
              id: this.nextEntityId++,
              kind: 'scorched_trail',
              element: 'fire',
              x: h.x,
              y: h.y,
              vx: 0,
              vy: 0,
              radius: 28,
              width: 55,
              angle: 0,
              remainingSec: 4.5,
              durationSec: 4.5,
              tickTimer: 0.1,
              tickInterval: 0.5,
              auxTimer: 0,
              auxTimer2: 0,
              mult: 0.55,
              source: 'syn_scorched_convoy',
              pullSpeed: 0,
              shotsLeft: 0,
              hitIds: new Set<number>(),
              dead: false,
            });
          }
        }

        // syn_tesla_ram: every 0.35s fire 2 side electric arcs within 90px (INCLUDING flying!)
        if (this.hasSyn('syn_tesla_ram')) {
          h.tickTimer -= DT;
          if (h.tickTimer <= 0) {
            h.tickTimer += 0.35;
            let arcs = 0;
            this.grid.queryCircle(h.x, h.y, 90, (idx) => {
              if (arcs >= 2) return false;
              const e = this.enemies[idx];
              if (!e || e.dead) return;
              const dx = e.x - h.x;
              const dy = e.y - h.y;
              if (dx * dx + dy * dy <= (90 + e.radius) * (90 + e.radius)) {
                arcs += 1;
                this.events.push({
                  type: 'chain_arc',
                  x1: h.x,
                  y1: h.y,
                  x2: e.x,
                  y2: e.y,
                  element: 'electric',
                });
                this.applyDamageToEnemy(e, {
                  source: 'syn_tesla_ram',
                  element: 'electric',
                  skillMult: 0.75,
                  applyShockDur: 4.0,
                });
              }
            });
          }
        }

        if (h.y < -60 || h.remainingSec <= 0) h.dead = true;
        continue;
      }

      if (h.kind === 'ball_lightning') {
        h.x += h.vx * DT;
        h.y += h.vy * DT;
        if (h.x < 24 || h.x > BASE_STATS.ARENA_WIDTH - 24) {
          h.vx = -h.vx;
          h.x = clamp(h.x, 24, BASE_STATS.ARENA_WIDTH - 24);
        }
        if (h.y < 24 || h.y > BASE_STATS.WALL_Y - 24) {
          h.vy = -h.vy;
          h.y = clamp(h.y, 24, BASE_STATS.WALL_Y - 24);
        }
        h.tickTimer -= DT;
        if (h.tickTimer <= 0) {
          h.tickTimer += h.tickInterval;
          this.grid.queryCircle(h.x, h.y, h.radius, (idx) => {
            const e = this.enemies[idx];
            if (!e || e.dead) return;
            const dx = e.x - h.x;
            const dy = e.y - h.y;
            if (dx * dx + dy * dy <= (h.radius + e.radius) * (h.radius + e.radius)) {
              this.applyDamageToEnemy(e, {
                source: 'syn_arc_storm',
                element: 'electric',
                skillMult: h.mult,
                applyStunDur: 0.2,
                applyShockDur: 2.0,
              });
            }
          });
        }
        if (h.remainingSec <= 0) h.dead = true;
        continue;
      }

      if (h.kind === 'fire_zone' || h.kind === 'scorched_trail') {
        h.tickTimer -= DT;
        if (h.tickTimer <= 0) {
          h.tickTimer += h.tickInterval;
          const isTrail = h.kind === 'scorched_trail';
          const burnDur = 4.0 + 2.0 * this.stacks('thermo_burn');
          const burnMult = 1 + 0.6 * this.stacks('thermo_burn');
          this.grid.queryCircle(h.x, h.y, h.radius, (idx) => {
            const e = this.enemies[idx];
            if (!e || e.dead) return;
            if (isTrail && e.flying) return;
            const dx = e.x - h.x;
            const dy = e.y - h.y;
            if (dx * dx + dy * dy <= (h.radius + e.radius) * (h.radius + e.radius)) {
              this.applyDamageToEnemy(e, {
                source: h.source,
                element: 'fire',
                skillMult: h.mult,
                applyBurn: { duration: burnDur, dmgMult: burnMult },
                applySlow: isTrail ? { duration: 1.0, factor: 0.25 } : undefined,
              });
            }
          });
        }
        if (h.remainingSec <= 0) h.dead = true;
        continue;
      }

      if (h.kind === 'cryo_mist') {
        h.tickTimer -= DT;
        if (h.tickTimer <= 0) {
          h.tickTimer += h.tickInterval;
          this.grid.queryCircle(h.x, h.y, h.radius, (idx) => {
            const e = this.enemies[idx];
            if (!e || e.dead) return;
            const dx = e.x - h.x;
            const dy = e.y - h.y;
            if (dx * dx + dy * dy <= (h.radius + e.radius) * (h.radius + e.radius)) {
              this.applySlowStatus(e, 3.0, 0.55);
            }
          });
        }
        if (h.remainingSec <= 0) h.dead = true;
        continue;
      }

      if (h.kind === 'drone') {
        h.angle += DT * 2.5;
        h.x = clamp(h.x + Math.cos(h.angle) * 45 * DT, 40, BASE_STATS.ARENA_WIDTH - 40);
        h.tickTimer -= DT;
        if (h.tickTimer <= 0 && h.shotsLeft > 0) {
          const target = this.selectTarget(true, 'drone_priority');
          if (target) {
            h.shotsLeft -= 1;
            const shockedFaster = this.hasSyn('syn_emp_swarm') && target.shockRemaining > 0;
            h.tickTimer = shockedFaster ? h.tickInterval * 0.5 : h.tickInterval;
            const hasNapalm = this.hasSyn('syn_napalm_drone');
            const hasCryo = this.hasSyn('syn_cryo_drone');
            const bombKind: ProjectileKind =
              hasNapalm && hasCryo
                ? h.shotsLeft % 2 === 0
                  ? 'napalm_bomb'
                  : 'cryo_bomb'
                : hasNapalm
                  ? 'napalm_bomb'
                  : hasCryo
                    ? 'cryo_bomb'
                    : 'drone_bomb';
            const bombElem: ElementType =
              bombKind === 'napalm_bomb'
                ? 'fire'
                : bombKind === 'cryo_bomb'
                  ? 'ice'
                  : 'ordnance';
            const a = Math.atan2(target.y - h.y, target.x - h.x);
            const speed = 560;
            this.projectiles.push({
              id: this.nextEntityId++,
              kind: bombKind,
              element: bombElem,
              x: h.x,
              y: h.y,
              prevX: h.x,
              prevY: h.y,
              vx: Math.cos(a) * speed,
              vy: Math.sin(a) * speed,
              angle: a,
              radius: 7,
              fromEnemy: false,
              source: 'drone_strike',
              mult: h.mult,
              maxHits: 1,
              hitsDone: 0,
              hitIds: new Set<number>(),
              ricochetsLeft: 0,
              canSplit: false,
              canExplode: true,
              explodeRadius: bombKind === 'cryo_bomb' ? 85 : 46,
              explodeMult: h.mult,
              isGunBullet: false,
              gunCritRateBonus: 0,
              gunCritDmgBonus: 0,
              targetX: target.x,
              targetY: target.y,
              wallDmg: 0,
              ttl: 2.0,
              dead: false,
            });
          } else {
            h.tickTimer = 0.2;
          }
        }
        if (h.shotsLeft <= 0 || h.remainingSec <= 0) h.dead = true;
        continue;
      }

      if (h.kind === 'orbital_laser') {
        if (h.remainingSec <= 0) h.dead = true;
      }
    }

    let w = 0;
    for (let i = 0; i < this.hazards.length; i++) {
      if (!this.hazards[i].dead) this.hazards[w++] = this.hazards[i];
    }
    this.hazards.length = w;
    for (let i = 0; i < newHazards.length; i++) {
      this.hazards.push(newHazards[i]);
    }
  }

  // ==================== ENEMIES & STATUSES ====================

  private updateEnemyStatuses(): void {
    const hasSpreadFire = this.hasSyn('syn_spread_fire');
    const hasChaos = this.hasSyn('syn_elemental_chaos');
    const hasIceShatterUpgrade = this.stacks('ice_freeze_dur') > 0;
    const thermoBurnStacks = this.stacks('thermo_burn');

    for (let i = 0; i < this.enemies.length; i++) {
      const e = this.enemies[i];
      if (e.dead) continue;

      if (e.knockbackImmuneRemaining > 0) e.knockbackImmuneRemaining = Math.max(0, e.knockbackImmuneRemaining - DT);
      if (e.shatterVulnRemaining > 0) e.shatterVulnRemaining = Math.max(0, e.shatterVulnRemaining - DT);
      if (e.meltFocusRingCd > 0) e.meltFocusRingCd = Math.max(0, e.meltFocusRingCd - DT);
      if (e.shockRemaining > 0) e.shockRemaining = Math.max(0, e.shockRemaining - DT);
      if (e.stunRemaining > 0) e.stunRemaining = Math.max(0, e.stunRemaining - DT);
      if (e.slowRemaining > 0) {
        e.slowRemaining = Math.max(0, e.slowRemaining - DT);
        if (e.slowRemaining <= 0) e.slowFactor = 0;
      }
      if (e.berserkRemaining > 0) e.berserkRemaining = Math.max(0, e.berserkRemaining - DT);

      // Freeze expiry -> ice_freeze_dur shatter burst
      if (e.freezeRemaining > 0) {
        e.freezeRemaining -= DT;
        if (e.freezeRemaining <= 0) {
          e.freezeRemaining = 0;
          if (hasIceShatterUpgrade) {
            this.triggerIceShatterOnExpiry(e);
            if (e.dead) continue;
          }
        }
      }

      // Burn DoT (every 0.5s; Boss pct term capped at 0.45 * ATK)
      if (e.burnRemaining > 0) {
        e.burnRemaining = Math.max(0, e.burnRemaining - DT);
        e.burnTickTimer -= DT;
        if (e.burnTickTimer <= 0) {
          e.burnTickTimer += 0.5;
          const mult = computeBurnTickMult(
            this.config.stats.atk,
            e.maxHp,
            e.isBoss,
            thermoBurnStacks,
          );
          this.applyDamageToEnemy(e, {
            source: 'burn',
            element: 'fire',
            skillMult: mult,
            canCrit: false,
            isDot: true,
          });
          if (e.dead) continue;
        }
        if (hasSpreadFire) {
          e.spreadFireTimer -= DT;
          if (e.spreadFireTimer <= 0) {
            e.spreadFireTimer += 1.5;
            this.spreadBurnAround(e.x, e.y, e.id, e.burnDmgMult);
          }
        }
      }

      // syn_elemental_chaos (#24): >= 2 of {burn, freeze, shock} -> every 1.0s 65px 2.5x true elemental collapse
      if (hasChaos) {
        const statusCount =
          (e.burnRemaining > 0 ? 1 : 0) +
          (e.freezeRemaining > 0 ? 1 : 0) +
          (e.shockRemaining > 0 ? 1 : 0);
        if (statusCount >= 2) {
          e.chaosTimer -= DT;
          if (e.chaosTimer <= 0) {
            e.chaosTimer = 1.0;
            this.events.push({
              type: 'explosion',
              x: e.x,
              y: e.y,
              radius: 65,
              element: 'energy',
              big: true,
            });
            this.grid.queryCircle(e.x, e.y, 65, (idx) => {
              const other = this.enemies[idx];
              if (!other || other.dead) return;
              const dx = other.x - e.x;
              const dy = other.y - e.y;
              if (dx * dx + dy * dy <= (65 + other.radius) * (65 + other.radius)) {
                this.applyDamageToEnemy(other, {
                  source: 'syn_elemental_chaos',
                  element: 'energy',
                  skillMult: 2.5,
                  isTrueElemental: true,
                  canCrit: false,
                });
              }
            });
          }
        } else {
          e.chaosTimer = 0;
        }
      }
    }
  }

  private updateEnemiesMovementAndAttacks(): void {
    const initialCount = this.enemies.length;

    for (let i = 0; i < initialCount; i++) {
      if (this.phase !== 'running') break;
      const e = this.enemies[i];
      if (e.dead) continue;

      e.animPhase += DT * 6;

      // Boss Cryo Titan frost shield duration check
      if (e.kind === 'boss_cryo_titan' && e.shieldTimer > 0) {
        e.shieldTimer -= DT;
        if (e.shieldTimer <= 0 && e.shieldHp > 0) {
          // Shield unbroken -> heals 5% MaxHP
          e.shieldHp = 0;
          e.hp = Math.min(e.maxHp, e.hp + Math.round(e.maxHp * 0.05));
        }
      }

      // Boss Bulldozer 50% berserk trigger
      if (e.kind === 'boss_bulldozer' && !e.berserkTriggered && e.hp <= e.maxHp * 0.5) {
        e.berserkTriggered = true;
        e.berserkRemaining = 4.0;
      }

      const immobilized = e.freezeRemaining > 0 || e.stunRemaining > 0;
      if (immobilized) {
        e.vx = 0;
        e.vy = 0;
        continue;
      }

      // Movement speed
      const slowScale = e.slowRemaining > 0 ? Math.max(0.2, 1 - e.slowFactor) : 1.0;
      const berserkScale = e.berserkRemaining > 0 ? 1.4 : 1.0;
      const effSpeed = e.speed * slowScale * berserkScale;

      // Soft horizontal repulsion separation (up to 6 same-layer neighbors; ground & flying separate)
      let repelVx = 0;
      if (!e.isBoss && e.kind !== 'lava_orb') {
        this.grid.forEachCellNeighbor(i, e.x, e.y, 6, (otherIdx) => {
          const other = this.enemies[otherIdx];
          if (!other || other.dead || other.flying !== e.flying) return false;
          const dx = e.x - other.x;
          const dy = e.y - other.y;
          const minDist = (e.radius + other.radius) * 0.85;
          const d2 = dx * dx + dy * dy;
          if (d2 < minDist * minDist) {
            const sign = dx === 0 ? (e.id < other.id ? -1 : 1) : dx > 0 ? 1 : -1;
            const overlap = minDist - Math.sqrt(d2);
            repelVx += sign * Math.min(48, overlap * 3.0);
          }
          return true;
        });
      }

      const stopY = e.isRanged ? BASE_STATS.SPITTER_STOP_Y : BASE_STATS.WALL_Y - e.radius;
      if (e.y < stopY) {
        e.vy = effSpeed;
        e.y = Math.min(stopY, e.y + effSpeed * DT);
      } else {
        e.vy = 0;
      }

      if (repelVx !== 0) {
        e.vx = repelVx;
        e.x = clamp(
          e.x + repelVx * DT,
          e.radius + 8,
          BASE_STATS.ARENA_WIDTH - e.radius - 8,
        );
      } else {
        e.vx = 0;
      }

      // Special abilities (Summoner & 4 Bosses)
      if (e.kind === 'necro_summoner' && e.y >= 20) {
        e.specialTimer -= DT;
        if (e.specialTimer <= 0) {
          e.specialTimer = 7.0;
          const hpBase = this.getStageHpBase(e.waveNum);
          for (let s = -1; s <= 1; s++) {
            this.spawnMonster('walker', hpBase, e.waveNum, {
              x: e.x + s * 28,
              y: e.y + 12,
              isSummoned: true,
            });
          }
        }
      } else if (e.kind === 'boss_bulldozer') {
        e.specialTimer -= DT;
        if (e.specialTimer <= 0) {
          e.specialTimer = 8.0;
          this.events.push({
            type: 'explosion',
            x: e.x,
            y: BASE_STATS.WALL_Y,
            radius: 90,
            element: 'physical',
            big: true,
          });
          this.damageWall(40, null, e.x);
          if (this.phase !== 'running') break;
        }
      } else if (e.kind === 'boss_volt_queen') {
        e.specialTimer -= DT;
        if (e.specialTimer <= 0) {
          e.specialTimer = 9.0;
          const hpBase = this.getStageHpBase(e.waveNum);
          for (let b = 0; b < 4; b++) {
            this.spawnMonster('bat_mutant', hpBase, e.waveNum, {
              x: e.x + (b - 1.5) * 38,
              y: e.y + 16,
              isSummoned: true,
            });
          }
          for (const ox of [-32, 32]) {
            this.projectiles.push({
              id: this.nextEntityId++,
              kind: 'enemy_volt',
              element: 'electric',
              x: clamp(e.x + ox, 24, BASE_STATS.ARENA_WIDTH - 24),
              y: e.y + e.radius,
              prevX: e.x + ox,
              prevY: e.y + e.radius,
              vx: 0,
              vy: 220,
              angle: Math.PI / 2,
              radius: 8,
              fromEnemy: true,
              source: 'boss_volt_queen',
              mult: 0,
              maxHits: 1,
              hitsDone: 0,
              hitIds: new Set<number>(),
              ricochetsLeft: 0,
              canSplit: false,
              canExplode: false,
              explodeRadius: 0,
              explodeMult: 0,
              isGunBullet: false,
              gunCritRateBonus: 0,
              gunCritDmgBonus: 0,
              wallDmg: 35,
              ttl: 6.0,
              dead: false,
            });
          }
        }
      } else if (e.kind === 'boss_cryo_titan') {
        e.specialTimer -= DT;
        if (e.specialTimer <= 0) {
          e.specialTimer = 12.0;
          e.shieldHp = Math.max(1, Math.round(e.maxHp * 0.15));
          e.maxShieldHp = e.shieldHp;
          e.shieldTimer = 4.0;
        }
      } else if (e.kind === 'boss_meltdown') {
        e.specialTimer -= DT;
        if (e.specialTimer <= 0) {
          e.specialTimer = 10.0;
          const hpBase = this.getStageHpBase(e.waveNum);
          for (const ox of [-40, 40]) {
            this.spawnMonster('bomber', hpBase, e.waveNum, {
              x: e.x + ox,
              y: e.y + 20,
              isSummoned: true,
            });
          }
          for (const ox of [-55, 0, 55]) {
            this.spawnLavaOrb(e.x + ox, e.y + 24, hpBase, e.waveNum);
          }
        }
      }

      // Attacks when at stopY
      if (e.y >= stopY - 0.5) {
        if (e.kind === 'lava_orb' || e.kind === 'bomber') {
          // Detonates immediately upon touching wall
          e.selfDestructed = true;
          this.events.push({
            type: 'explosion',
            x: e.x,
            y: BASE_STATS.WALL_Y,
            radius: 65,
            element: 'fire',
            big: true,
          });
          this.handleEnemyDeath(e, 'fire');
          this.damageWall(e.wallDmg, null, e.x);
          if (this.phase !== 'running') break;
          continue;
        }

        e.attackTimer -= DT;
        if (e.attackTimer <= 0) {
          e.attackTimer = e.attackIntervalS;
          if (e.isRanged) {
            // Spitter toxic spit
            this.projectiles.push({
              id: this.nextEntityId++,
              kind: 'enemy_spit',
              element: 'physical',
              x: e.x,
              y: e.y + e.radius,
              prevX: e.x,
              prevY: e.y + e.radius,
              vx: 0,
              vy: 240,
              angle: Math.PI / 2,
              radius: 6,
              fromEnemy: true,
              source: 'spitter',
              mult: 0,
              maxHits: 1,
              hitsDone: 0,
              hitIds: new Set<number>(),
              ricochetsLeft: 0,
              canSplit: false,
              canExplode: false,
              explodeRadius: 0,
              explodeMult: 0,
              isGunBullet: false,
              gunCritRateBonus: 0,
              gunCritDmgBonus: 0,
              wallDmg: e.wallDmg,
              ttl: 5.0,
              dead: false,
            });
          } else {
            this.damageWall(e.wallDmg, e, e.x);
            if (this.phase !== 'running') break;
          }
        }
      }
    }
  }

  private compactDeadEnemies(): void {
    let w = 0;
    for (let i = 0; i < this.enemies.length; i++) {
      if (!this.enemies[i].dead) this.enemies[w++] = this.enemies[i];
    }
    this.enemies.length = w;
  }

  private updateWavesClearedAndVictory(): void {
    if (this.phase !== 'running') return;

    // A wave w is cleared when wave w has finished spawning and 0 enemies with waveNum <= w remain alive
    let minAliveWave = Infinity;
    for (let i = 0; i < this.enemies.length; i++) {
      if (this.enemies[i].waveNum < minAliveWave) {
        minAliveWave = this.enemies[i].waveNum;
      }
    }

    const maxSpawnedWave = this.currentWaveSpawnDone ? this.wave : this.wave - 1;
    while (this.wavesCleared < maxSpawnedWave && this.wavesCleared + 1 < minAliveWave) {
      this.wavesCleared += 1;
      if (this.config.stats.waveHealPct > 0 && this.wallHp > 0 && this.wallHp < this.maxWallHp) {
        const heal = Math.min(
          Math.round(this.maxWallHp * this.config.stats.waveHealPct),
          this.maxWallHp - this.wallHp,
        );
        if (heal > 0) {
          this.wallHp += heal;
          this.events.push({ type: 'wall_heal', amount: heal });
        }
      }
    }

    // Campaign victory: all waves spawned (including boss), 0 enemies remaining, wallHp > 0
    if (
      this.config.mode === 'campaign' &&
      this.wave >= this.totalWaves &&
      this.currentWaveSpawnDone &&
      this.pendingSpawns.length === 0 &&
      !this.pendingBossId &&
      this.enemies.length === 0 &&
      this.wallHp > 0
    ) {
      this.wavesCleared = this.totalWaves;
      this.finishBattle(true);
    }
  }

  private updatePeakDpsWindow(): void {
    this.dmgWindowSum -= this.dmgWindow[this.dmgWindowIdx];
    this.dmgWindow[this.dmgWindowIdx] = this.tickEffectiveDmg;
    this.dmgWindowSum += this.tickEffectiveDmg;
    this.dmgWindowIdx = (this.dmgWindowIdx + 1) % PEAK_DPS_WINDOW_TICKS;
    this.currentDps = Math.floor(this.dmgWindowSum / 3);
    if (this.currentDps > this.peakDps) {
      this.peakDps = this.currentDps;
    }
  }

  private buildSummary(victory: boolean): RunSummary {
    const wallHpRatio = this.maxWallHp > 0 ? this.wallHp / this.maxWallHp : 0;
    let stars = 0;
    if (victory && this.wallHp > 0) {
      if (this.wallHp >= this.maxWallHp) stars = 3;
      else if (wallHpRatio >= 0.6) stars = 2;
      else stars = 1;
    }
    return {
      mode: this.config.mode,
      stageId: this.config.stageId,
      victory,
      stars,
      wavesCleared: this.wavesCleared,
      kills: this.kills,
      peakDps: this.peakDps,
      wallHpRatio,
      wallHpLostTotal: this.wallHpLostTotal,
      synergiesTriggered: this.synergiesOrder.length,
      synergyIds: [...this.synergiesOrder],
      bossKilled: this.bossKilled || (this.bossSpawnedForStage && victory),
      levelReached: this.level,
      durationSec: Number((this.tick * DT).toFixed(2)),
      damageBySource: { ...this.damageBySource },
    };
  }

  private finishBattle(victory: boolean): void {
    if (this.phase === 'victory' || this.phase === 'defeat') return;
    this.phase = victory ? 'victory' : 'defeat';
    this.offers = [];
    const summary = this.buildSummary(victory);
    this.finalSummary = summary;
    this.events.push({ type: 'battle_end', victory, summary });
  }

  private openSkillPickIfNeeded(): void {
    if (this.phase !== 'running' || this.pendingLevelUps <= 0) return;
    this.phase = 'picking_skill';
    const drawn = drawSkillOffers(
      this.rng,
      this.ownedSkills,
      this.ownedSynergies,
      this.pickedCards,
    );
    this.rng = drawn.rng;
    this.offers = drawn.offers;
  }

  // ==================== PUBLIC ENGINE INTERFACE ====================

  step(): readonly BattleEvent[] {
    this.events = [];
    if (this.phase !== 'running') {
      return this.events;
    }

    this.tick += 1;
    this.tickEffectiveDmg = 0;
    this.wallAttackHaltedThisTick = false;

    if (this.wallInvulnSec > 0) {
      this.wallInvulnSec = Math.max(0, this.wallInvulnSec - DT);
    }

    // Update focus timer
    if (this.focusTargetId !== null) {
      this.focusRemainingSec -= DT;
      const focused = this.findEnemyById(this.focusTargetId);
      if (!focused || this.focusRemainingSec <= 0) {
        this.focusTargetId = null;
        this.focusRemainingSec = 0;
      } else {
        this.focusTargetX = focused.x;
        this.focusTargetY = focused.y;
      }
    }

    // 1. Spawn waves & bosses
    this.updateWaveSpawner();

    // 2. Rebuild spatial grid before status/weapons/collisions
    this.grid.rebuild(this.enemies);

    // 3. Status DoTs, freeze shatter expiry, elemental chaos
    this.updateEnemyStatuses();
    if (this.phase !== 'running') {
      this.updatePeakDpsWindow();
      return this.events;
    }

    // 4. Weapons & active skills
    this.updateWeaponsAndSkills();

    // 5. Projectiles & hazards
    this.updateProjectiles();
    if (this.phase !== 'running') {
      this.updatePeakDpsWindow();
      return this.events;
    }
    this.updateHazards();
    if (this.phase !== 'running') {
      this.updatePeakDpsWindow();
      return this.events;
    }

    // 6. Rebuild grid before enemy repulsion & movement
    this.compactDeadEnemies();
    this.grid.rebuild(this.enemies);

    // 7. Enemy movement, repulsion, boss specials, attacks
    this.updateEnemiesMovementAndAttacks();
    this.compactDeadEnemies();

    // 8. Update peak_dps ring buffer
    this.updatePeakDpsWindow();

    // 9. Wave clears, victory check, level-up offer queue
    this.updateWavesClearedAndVictory();
    if (this.phase === 'running') {
      this.openSkillPickIfNeeded();
    }

    return this.events;
  }

  dispatch(action: BattleAction): readonly BattleEvent[] {
    this.events = [];

    if (action.type === 'clear_focus') {
      this.focusTargetId = null;
      this.focusRemainingSec = 0;
      return this.events;
    }

    if (action.type === 'focus_point') {
      let best: EnemyInternal | null = null;
      let bestDistSq = 96 * 96;
      for (let i = 0; i < this.enemies.length; i++) {
        const e = this.enemies[i];
        if (e.dead) continue;
        const dx = e.x - action.x;
        const dy = e.y - action.y;
        const d2 = dx * dx + dy * dy;
        if (d2 < bestDistSq) {
          bestDistSq = d2;
          best = e;
        }
      }
      if (best) {
        this.focusTargetId = best.id;
        this.focusTargetX = best.x;
        this.focusTargetY = best.y;
        this.focusRemainingSec = BASE_STATS.FOCUS_DURATION_SEC;
      }
      return this.events;
    }

    if (this.phase !== 'picking_skill') {
      return this.events;
    }

    if (action.type === 'reroll_offers') {
      if (this.rerollsLeft <= 0) return this.events;
      this.rerollsLeft -= 1;
      const exclude = new Set<CardId>(this.offers.map((o) => o.cardId));
      const drawn = drawSkillOffers(
        this.rng,
        this.ownedSkills,
        this.ownedSynergies,
        this.pickedCards,
        exclude,
      );
      this.rng = drawn.rng;
      this.offers = drawn.offers;
      return this.events;
    }

    if (action.type === 'pick_card') {
      const offer = this.offers.find((o) => o.cardId === action.cardId);
      if (!offer) return this.events;

      this.pickedCards[action.cardId] = (this.pickedCards[action.cardId] ?? 0) + 1;

      if (offer.kind === 'active_skill') {
        this.unlockActiveSkill(action.cardId as ActiveSkillId);
      } else if (offer.kind === 'skill_upgrade') {
        this.refreshAllSkillCooldownTotals();
      } else if (offer.kind === 'synergy') {
        const synId = action.cardId as SynergyId;
        if (!this.ownedSynergies.has(synId)) {
          this.ownedSynergies.add(synId);
          this.synergiesOrder.push(synId);
          const def = SYNERGY_MAP[synId];
          this.events.push({
            type: 'synergy_unlocked',
            synergyId: synId,
            title: def.name,
          });
        }
      } else if (offer.kind === 'fallback') {
        if (action.cardId === 'fallback_atk') {
          this.fallbackAtkBonus += 0.08;
        } else if (action.cardId === 'fallback_crit') {
          this.fallbackCritBonus += 0.18;
        } else if (action.cardId === 'fallback_heal') {
          const heal = Math.min(
            Math.round(this.maxWallHp * 0.2),
            this.maxWallHp - this.wallHp,
          );
          if (heal > 0) {
            this.wallHp += heal;
            this.events.push({ type: 'wall_heal', amount: heal });
          }
        }
      }

      this.pendingLevelUps = Math.max(0, this.pendingLevelUps - 1);
      if (this.pendingLevelUps > 0) {
        const drawn = drawSkillOffers(
          this.rng,
          this.ownedSkills,
          this.ownedSynergies,
          this.pickedCards,
        );
        this.rng = drawn.rng;
        this.offers = drawn.offers;
      } else {
        this.offers = [];
        this.phase = 'running';
      }
      return this.events;
    }

    return this.events;
  }

  getSummary(): RunSummary {
    return this.finalSummary ?? this.buildSummary(this.phase === 'victory');
  }

  getSnapshot(): BattleSnapshot {
    const effectiveGunTriggerY = computeGunTriggerY(
      this.stacks('gun_range'),
      this.config.stats.gunRangeBonusPct,
    );
    const effectiveCarTriggerY = this.ownedSkills.has('armored_car')
      ? this.getSkillEffectiveTriggerY('armored_car')
      : null;

    const activeSkills: ActiveSkillState[] = this.activeSkillOrder.map((skillId) => ({
      skillId,
      rank: getSkillRank(skillId, this.ownedSkills, this.pickedCards),
      cooldownRemaining: this.skillCooldowns.get(skillId) ?? 0,
      cooldownTotal: this.skillCooldownTotals.get(skillId) ?? this.getSkillCooldownTotal(skillId),
      effectiveTriggerY: this.getSkillEffectiveTriggerY(skillId),
    }));

    let bossActive: BossHudSnapshot | null = null;
    const enemiesSnap: EnemySnapshot[] = new Array(this.enemies.length);
    for (let i = 0; i < this.enemies.length; i++) {
      const e = this.enemies[i];
      enemiesSnap[i] = {
        id: e.id,
        kind: e.kind,
        x: e.x,
        y: e.y,
        vx: e.vx,
        vy: e.vy,
        radius: e.radius,
        hp: e.hp,
        maxHp: e.maxHp,
        shieldHp: e.shieldHp,
        maxShieldHp: e.maxShieldHp,
        flying: e.flying,
        isBoss: e.isBoss,
        isElite: e.isElite,
        isSummoned: e.isSummoned,
        burnRemaining: e.burnRemaining,
        freezeRemaining: e.freezeRemaining,
        shockRemaining: e.shockRemaining,
        slowRemaining: e.slowRemaining,
        stunRemaining: e.stunRemaining,
        animPhase: e.animPhase,
      };
      if (e.isBoss && !e.dead) {
        bossActive = {
          id: e.id,
          kind: e.kind as BossId,
          name: e.name,
          hp: e.hp,
          maxHp: e.maxHp,
          shieldHp: e.shieldHp,
          maxShieldHp: e.maxShieldHp,
        };
      }
    }

    const projectilesSnap: ProjectileSnapshot[] = new Array(this.projectiles.length);
    for (let i = 0; i < this.projectiles.length; i++) {
      const p = this.projectiles[i];
      projectilesSnap[i] = {
        id: p.id,
        kind: p.kind,
        element: p.element,
        x: p.x,
        y: p.y,
        vx: p.vx,
        vy: p.vy,
        angle: p.angle,
        radius: p.radius,
        fromEnemy: p.fromEnemy,
        skinId: p.isGunBullet ? this.config.stats.equippedSkinId : undefined,
      };
    }

    const hazardsSnap: HazardSnapshot[] = new Array(this.hazards.length);
    for (let i = 0; i < this.hazards.length; i++) {
      const h = this.hazards[i];
      hazardsSnap[i] = {
        id: h.id,
        kind: h.kind,
        element: h.element,
        x: h.x,
        y: h.y,
        x2: h.x2,
        y2: h.y2,
        radius: h.radius,
        width: h.width > 0 ? h.width : undefined,
        angle: h.angle,
        remainingSec: h.remainingSec,
        durationSec: h.durationSec,
      };
    }

    return {
      tick: this.tick,
      elapsedSec: Number((this.tick * DT).toFixed(2)),
      mode: this.config.mode,
      stageId: this.config.stageId,
      phase: this.phase,
      wallHp: this.wallHp,
      maxWallHp: this.maxWallHp,
      wallImmuneHitsLeft: this.wallImmuneHitsLeft,
      wallInvulnSec: this.wallInvulnSec,
      pulseAvailable: this.pulseAvailable,
      wave: this.wave,
      totalWaves: this.totalWaves,
      wavesCleared: this.wavesCleared,
      level: this.level,
      exp: this.exp,
      expToNext: this.expToNext,
      pendingLevelUps: this.pendingLevelUps,
      rerollsLeft: this.rerollsLeft,
      offers: this.offers,
      turretAngle: this.turretAngle,
      turretSkinId: this.config.stats.equippedSkinId,
      equippedCoreId: this.config.stats.equippedCoreId,
      focusTargetId: this.focusTargetId,
      focusTargetX: this.focusTargetX,
      focusTargetY: this.focusTargetY,
      focusRemainingSec: this.focusRemainingSec,
      effectiveGunTriggerY,
      effectiveCarTriggerY,
      activeSkills,
      pickedCards: { ...this.pickedCards },
      synergiesTriggered: [...this.synergiesOrder],
      enemies: enemiesSnap,
      projectiles: projectilesSnap,
      hazards: hazardsSnap,
      kills: this.kills,
      currentDps: this.currentDps,
      peakDps: this.peakDps,
      damageBySource: { ...this.damageBySource },
      wallHpLostTotal: this.wallHpLostTotal,
      bossActive,
      summary: this.finalSummary,
    };
  }
}

export function createBattleEngine(config: BattleConfig): BattleEngine {
  return new DeterministicBattleEngine(config);
}
