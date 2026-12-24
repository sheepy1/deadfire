import {
  ACTIVE_SKILL_MAP,
  BASE_STATS,
  BOSS_MAP,
  BOSS_ROTATION,
  COMBAT_ZONES,
  CORE_MAP,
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
  computeSkillRankMult,
  resolveDamage,
} from './damage';
import { drawSkillOffers, getSkillRank } from './offers';
import { createRng, nextFloat, nextInt, type RngState } from './rng';
import { SpatialGrid, segmentCircleHit } from './spatialGrid';
import {
  clipSegmentToMinY,
  computeClippedBeamEndpoint,
  selectTargetForMode,
  type TargetSelection,
} from './targeting';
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
  VehiclePhase,
} from './types';

const DT = 1 / 60;
const PEAK_DPS_WINDOW_TICKS = 180; // 3.0 seconds at 60Hz
const DEG_TO_RAD = Math.PI / 180;

const BEAM_ACQUIRE_SEC = 0.08;
const BEAM_END_BURST_SEC = 0.1;
const BEAM_TRACK_ANGULAR_SPEED = 72 * DEG_TO_RAD;
const BEAM_REACQUIRE_ANGULAR_SPEED = 140 * DEG_TO_RAD;
const BEAM_SWEEP_HALF_ANGLE = 36 * DEG_TO_RAD;
const BEAM_SWEEP_ANGULAR_SPEED = 55 * DEG_TO_RAD;
const BEAM_FOCUS_MULTS: readonly [number, number, number, number] = [1.0, 1.35, 1.75, 2.2];

const CYCLONE_SPINUP_SEC = 0.25;
const CYCLONE_DISSIPATE_SEC = 0.25;
const CYCLONE_ORBIT_ANGULAR_SPEED = 1.83;

const CAR_ROLL_OUT_SEC = 0.25;
const CAR_MAX_PLOW_SEC = 4.2;
const CAR_BRAKE_SLAM_SEC = 0.3;
const CAR_RETREAT_SEC = 0.45;
const CAR_PLOW_HIT_THROTTLE_SEC = 0.55;
const CAR_MAX_PLOW_HITS_PER_CONVOY = 4;

const DRONE_LAUNCH_SEC = 0.35;
const DRONE_MAX_CRUISE_SEC = 6.5;
const DRONE_RECALL_SEC = 0.45;
const DRONE_ORBIT_RADIUS = 72;
const DRONE_ORBIT_ANGULAR_SPEED = 115 * DEG_TO_RAD;

const DRY_ICE_BASE_RANGE_PX = 590;
const DRY_ICE_SPEED_PX_S = 680;
const DRY_ICE_BOOMERANG_HOVER_SEC = 0.12;
const DRY_ICE_TURNAROUND_MIN_Y = 115;

const ARC_ORB_SPEED_PX_S = 280;
const ARC_ORB_SEARCH_RADIUS = 220;
const ARC_ORB_PATH_RADIUS = 38;
const ARC_ORB_PATH_TICK_SEC = 0.25;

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
  // v0.3.1 elemental & physics states (zero per-frame alloc)
  inVortexRemaining: number;
  vortexVulnRemaining: number;
  beamHitRecentRemaining: number;
  oilSeaHitCdRemaining: number;
  plowHitCdRemaining: number;
  plowConvoyIds: Int32Array;
  plowConvoyHits: Uint8Array;
  plowConvoyCursor: number;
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
  // Parabolic / lobbing kinematics
  isParabolic?: boolean;
  startX?: number;
  startY?: number;
  flightElapsed?: number;
  flightDuration?: number;
  peakArcHeight?: number;
  arcHeight?: number;
  flightProgress?: number;
  isClusterSub?: boolean;
  knockbackPx?: number;
  // Range & boomerang kinematics
  traveledPx?: number;
  maxRangePx?: number;
  boomerangState?: 'outbound' | 'hover' | 'return';
  boomerangHoverTimer?: number;
  boomerangHover?: boolean;
  isLeadIce?: boolean;
  beaconSpawned?: boolean;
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
  // v0.3.1 skill state machine fields
  rankMult?: number;
  // Beam ray
  beamPhase?: 'acquiring' | 'tracking' | 'end_burst';
  phaseTimer?: number;
  targetEnemyId?: number;
  isReacquiring?: boolean;
  baseAngle?: number;
  sweepDir?: 1 | -1;
  isSweeping?: boolean;
  hasFocusBranch?: boolean;
  focusEnemyId?: number;
  focusElapsedSec?: number;
  focusHeat?: 0 | 1 | 2 | 3;
  focusNukeTriggered?: boolean;
  lastFocusX?: number;
  lastFocusY?: number;
  // Cyclone
  cyclonePhase?: 'spinup' | 'hunting' | 'vortex_hold' | 'dissipate';
  ticksLeft?: number;
  retargetTimer?: number;
  targetX?: number;
  targetY?: number;
  orbitAngularSpeed?: number;
  hasVortexBranch?: boolean;
  hasBladeBranch?: boolean;
  bladeTimer?: number;
  // Armored car / doomsday tank
  convoyId?: number;
  vehiclePhase?: VehiclePhase;
  plowElapsed?: number;
  pushedCount?: number;
  gunnerTimer?: number;
  hasDozer?: boolean;
  hasGunner?: boolean;
  bumperHalfH?: number;
  // EMP telegraph & arc orb
  stunDur?: number;
  bouncesLeft?: number;
  lastHitEnemyId?: number;
  waypointX?: number;
  waypointY?: number;
  hasWaypoint?: boolean;
  pathMult?: number;
  // Frost beacon & fuel oil sea
  pulsesLeft?: number;
  isFuelOilSea?: boolean;
  // Drone
  dronePhase?: 'launch' | 'cruise' | 'recall';
  orbitAngle?: number;
  orbitCenterX?: number;
  orbitCenterY?: number;
  shotsFired?: number;
  isBomber?: boolean;
  isHunter?: boolean;
  dead: boolean;
}

interface PendingSpawn {
  delaySec: number;
  kind: MonsterId;
  waveNum: number;
  hpBase: number;
  spawnY?: number;
}

interface QueuedBurstShot {
  delaySec: number;
  kind: 'gun' | 'thermo';
  offsetSign?: number;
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
  ignoreKnockbackImmunity?: boolean;
  forceExecute?: boolean;
}

function clamp(v: number, min: number, max: number): number {
  return v < min ? min : v > max ? max : v;
}

function normalizeAngleDelta(delta: number): number {
  let d = delta;
  while (d > Math.PI) d -= Math.PI * 2;
  while (d < -Math.PI) d += Math.PI * 2;
  return d;
}

const CONVOY_PLOW_COUNT_MASK = 0x0f;
const CONVOY_BRAKE_SLAM_BIT = 0x10;

function getEnemyConvoyHits(e: EnemyInternal, convoyId: number): number {
  for (let k = 0; k < 4; k++) {
    if (e.plowConvoyIds[k] === convoyId) return e.plowConvoyHits[k] & CONVOY_PLOW_COUNT_MASK;
  }
  return 0;
}

function incrementEnemyConvoyHits(e: EnemyInternal, convoyId: number): number {
  for (let k = 0; k < 4; k++) {
    if (e.plowConvoyIds[k] === convoyId) {
      const cur = e.plowConvoyHits[k];
      const count = Math.min(CONVOY_PLOW_COUNT_MASK, (cur & CONVOY_PLOW_COUNT_MASK) + 1);
      e.plowConvoyHits[k] = (cur & ~CONVOY_PLOW_COUNT_MASK) | count;
      return count;
    }
  }
  const slot = e.plowConvoyCursor & 3;
  e.plowConvoyIds[slot] = convoyId;
  e.plowConvoyHits[slot] = 1;
  e.plowConvoyCursor = (slot + 1) & 3;
  return 1;
}

function tryClaimEnemyConvoyBrakeSlam(e: EnemyInternal, convoyId: number): boolean {
  for (let k = 0; k < 4; k++) {
    if (e.plowConvoyIds[k] === convoyId) {
      if ((e.plowConvoyHits[k] & CONVOY_BRAKE_SLAM_BIT) !== 0) return false;
      e.plowConvoyHits[k] |= CONVOY_BRAKE_SLAM_BIT;
      return true;
    }
  }
  const slot = e.plowConvoyCursor & 3;
  e.plowConvoyIds[slot] = convoyId;
  e.plowConvoyHits[slot] = CONVOY_BRAKE_SLAM_BIT;
  e.plowConvoyCursor = (slot + 1) & 3;
  return true;
}

class DeterministicBattleEngine implements BattleEngine {
  readonly config: BattleConfig;

  private rng: RngState;
  private readonly grid = new SpatialGrid(BASE_STATS.MAX_ACTIVE_ENEMIES + 64);

  private tick = 0;
  private phase: BattlePhase = 'running';
  private nextEntityId = 1;
  private nextConvoyId = 1;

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
  private readonly skillStandby = new Map<ActiveSkillId, boolean>();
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

  private getEquippedCore() {
    const coreId = this.config.stats.equippedCoreId;
    return coreId ? CORE_MAP[coreId] : undefined;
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

  private getEffectiveGunTriggerY(): number {
    return computeGunTriggerY(this.stacks('gun_range'), this.config.stats.gunRangeBonusPct);
  }

  private getSkillRankMult(skillId: ActiveSkillId): number {
    const rank = getSkillRank(skillId, this.ownedSkills, this.pickedCards);
    return computeSkillRankMult(rank);
  }

  private getCarTriggerY(isBoss: boolean): number {
    return computeCarTriggerY({
      isBoss,
      patrolStacks: this.stacks('car_patrol'),
      hasCoreBastion: this.config.stats.equippedCoreId === 'core_bastion',
      skillTriggerExpandPx: this.config.stats.skillTriggerExpandPx,
    });
  }

  private getSkillEffectiveTriggerY(skillId: ActiveSkillId): number {
    if (skillId === 'armored_car') {
      return this.getCarTriggerY(false);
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
    this.skillStandby.set(skillId, skillId === 'armored_car');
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

  private pickVanguardKind(pool: readonly { id: MonsterId; weight: number }[]): MonsterId {
    const filtered: { id: MonsterId; weight: number }[] = [];
    for (let i = 0; i < pool.length; i++) {
      const entry = pool[i];
      if (entry.id === 'walker' || entry.id === 'runner') {
        filtered.push(entry);
      }
    }
    if (filtered.length === 0) return 'walker';
    return this.pickMonsterFromPool(filtered);
  }

  private startNextWave(): void {
    this.wave += 1;
    this.currentWaveSpawnDone = false;
    this.timeSinceWaveSpawnDone = 0;
    this.timeSinceBoardClear = 0;

    const w = this.wave;
    const hpBase = this.getStageHpBase(w);
    let isBossWave = false;
    const vanguardCount = w === 1 ? COMBAT_ZONES.ENTRANCE_STRIDE.vanguardCount : 0;

    if (this.config.mode === 'campaign') {
      const stage = STAGE_MAP[this.config.stageId] ?? STAGE_MAP[1];
      const count = waveCount(stage.id, w, stage.totalWaves);
      const spawnDur = 9 + ((w - 1) / Math.max(1, stage.totalWaves - 1)) * 3; // 9-12s spread
      const stepDelay = count > 1 ? spawnDur / (count - 1) : 0;

      for (let i = 0; i < count; i++) {
        if (i < vanguardCount) {
          const kind = this.pickVanguardKind(stage.monsterPool);
          const spawnY =
            COMBAT_ZONES.ENTRANCE_STRIDE.vanguardMinY +
            this.randFloat() *
              (COMBAT_ZONES.ENTRANCE_STRIDE.vanguardMaxY -
                COMBAT_ZONES.ENTRANCE_STRIDE.vanguardMinY);
          this.pendingSpawns.push({
            delaySec: 0,
            kind,
            waveNum: w,
            hpBase,
            spawnY,
          });
        } else {
          const kind = this.pickMonsterFromPool(stage.monsterPool);
          const delaySec = vanguardCount > 0 ? (i - 1) * stepDelay : i * stepDelay;
          this.pendingSpawns.push({
            delaySec,
            kind,
            waveNum: w,
            hpBase,
          });
        }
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
      const pool = w <= 2 ? ENDLESS_BASE_POOL.slice(0, 4) : ENDLESS_BASE_POOL;

      for (let i = 0; i < count; i++) {
        if (i < vanguardCount) {
          const kind = this.pickVanguardKind(pool);
          const spawnY =
            COMBAT_ZONES.ENTRANCE_STRIDE.vanguardMinY +
            this.randFloat() *
              (COMBAT_ZONES.ENTRANCE_STRIDE.vanguardMaxY -
                COMBAT_ZONES.ENTRANCE_STRIDE.vanguardMinY);
          this.pendingSpawns.push({
            delaySec: 0,
            kind,
            waveNum: w,
            hpBase,
            spawnY,
          });
        } else {
          const kind = this.pickMonsterFromPool(pool);
          const delaySec = vanguardCount > 0 ? (i - 1) * stepDelay : i * stepDelay;
          this.pendingSpawns.push({
            delaySec,
            kind,
            waveNum: w,
            hpBase,
          });
        }
      }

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

  private createEnemyBase(
    partial: Omit<
      EnemyInternal,
      | 'inVortexRemaining'
      | 'vortexVulnRemaining'
      | 'beamHitRecentRemaining'
      | 'oilSeaHitCdRemaining'
      | 'plowHitCdRemaining'
      | 'plowConvoyIds'
      | 'plowConvoyHits'
      | 'plowConvoyCursor'
    >,
  ): EnemyInternal {
    return {
      ...partial,
      inVortexRemaining: 0,
      vortexVulnRemaining: 0,
      beamHitRecentRemaining: 0,
      oilSeaHitCdRemaining: 0,
      plowHitCdRemaining: 0,
      plowConvoyIds: new Int32Array(4),
      plowConvoyHits: new Uint8Array(4),
      plowConvoyCursor: 0,
    };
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

    const enemy = this.createEnemyBase({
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
    });
    this.enemies.push(enemy);
    return enemy;
  }

  private spawnBoss(bossId: BossId, hpBase: number, waveNum: number): EnemyInternal | null {
    if (this.enemies.length >= BASE_STATS.MAX_ACTIVE_ENEMIES) return null;
    const def = BOSS_MAP[bossId];
    const hp = Math.max(1, Math.round(hpBase * def.hpMult));
    const initialSpecialTimer =
      bossId === 'boss_bulldozer'
        ? 4.0
        : bossId === 'boss_volt_queen'
          ? 4.5
          : bossId === 'boss_cryo_titan'
            ? 3.0
            : 5.0;

    const boss = this.createEnemyBase({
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
    });
    this.enemies.push(boss);
    this.bossSpawnedForStage = true;
    this.events.push({ type: 'boss_spawn', bossId: def.id, name: def.name });
    return boss;
  }

  private spawnLavaOrb(x: number, y: number, hpBase: number, waveNum: number): void {
    if (this.enemies.length >= BASE_STATS.MAX_ACTIVE_ENEMIES) return;
    const hp = Math.max(1, Math.round(4 * hpBase));
    this.enemies.push(
      this.createEnemyBase({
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
      }),
    );
  }

  private updateWaveSpawner(): void {
    if (this.pendingSpawns.length > 0) {
      let writeIdx = 0;
      for (let i = 0; i < this.pendingSpawns.length; i++) {
        const s = this.pendingSpawns[i];
        s.delaySec -= DT;
        if (s.delaySec <= 0) {
          if (this.enemies.length < BASE_STATS.MAX_ACTIVE_ENEMIES) {
            this.spawnMonster(
              s.kind,
              s.hpBase,
              s.waveNum,
              s.spawnY !== undefined ? { y: s.spawnY } : undefined,
            );
          } else {
            s.delaySec = 0;
            this.pendingSpawns[writeIdx++] = s;
          }
        } else {
          this.pendingSpawns[writeIdx++] = s;
        }
      }
      this.pendingSpawns.length = writeIdx;
    }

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

      const hasMoreWaves = this.config.mode === 'endless' || this.wave < this.totalWaves;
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

  private selectGunTarget(): EnemyInternal | null {
    const sel = selectTargetForMode(this.enemies, this.grid, {
      mode: 'closest_wall',
      canHitAir: true,
      effectiveTriggerY: this.getEffectiveGunTriggerY(),
      focusTargetId: this.focusTargetId,
      focusActive: this.focusTargetId !== null && this.focusRemainingSec > 0,
      enableLavaOrbAutoIntercept: true,
    });
    return sel ? sel.target : null;
  }

  private selectForSkill(
    skillId: ActiveSkillId,
    overrides?: {
      mode?: 'closest_wall' | 'farthest_threat' | 'densest_cluster' | 'highest_hp' | 'anti_air_priority' | 'breach_defense';
      canHitAir?: boolean;
      effectiveTriggerY?: number;
      excludeEnemyId?: number;
    },
  ): TargetSelection<EnemyInternal> | null {
    const spec = SKILL_MECHANICS_REGISTRY[skillId];
    const mode = overrides?.mode ?? spec.targetMode;
    const canHitAir = overrides?.canHitAir ?? spec.canHitAir;
    const effectiveTriggerY = overrides?.effectiveTriggerY ?? this.getSkillEffectiveTriggerY(skillId);
    const effectiveBossTriggerY =
      skillId === 'armored_car' ? this.getCarTriggerY(true) : undefined;
    return selectTargetForMode(this.enemies, this.grid, {
      mode,
      canHitAir,
      effectiveTriggerY,
      effectiveBossTriggerY,
      focusTargetId: this.focusTargetId,
      focusActive: this.focusTargetId !== null && this.focusRemainingSec > 0,
      enableLavaOrbAutoIntercept: canHitAir && mode !== 'densest_cluster' && mode !== 'breach_defense',
      excludeEnemyId: overrides?.excludeEnemyId,
    });
  }

  // ==================== STATUS & DAMAGE APPLICATION ====================

  private applyBurnStatus(enemy: EnemyInternal, durationSec: number, dmgMult: number): void {
    if (enemy.resistances.fire === 0) return;
    const dur = durationSec * this.getStatusDurScale();
    if (dur > enemy.burnRemaining) enemy.burnRemaining = dur;
    if (dmgMult > enemy.burnDmgMult) enemy.burnDmgMult = dmgMult;
  }

  private applyFreezeStatus(enemy: EnemyInternal, baseDurationSec: number): void {
    if (enemy.resistances.ice === 0) return;
    const durScale = this.getStatusDurScale();
    if (enemy.isBoss) {
      const slowDur = 2.5 * durScale;
      if (slowDur > enemy.slowRemaining) enemy.slowRemaining = slowDur;
      if (0.3 > enemy.slowFactor) enemy.slowFactor = 0.3;
      return;
    }
    const dur = (baseDurationSec + this.getFreezeBonusSec()) * durScale;
    if (dur > enemy.freezeRemaining) enemy.freezeRemaining = dur;
  }

  private applyShockStatus(enemy: EnemyInternal, baseDurationSec: number): void {
    if (enemy.resistances.electric === 0) return;
    const dur = baseDurationSec * this.getStatusDurScale();
    if (dur > enemy.shockRemaining) enemy.shockRemaining = dur;
  }

  private applyStunStatus(enemy: EnemyInternal, baseDurationSec: number): void {
    if (enemy.isBoss) return;
    const dur = baseDurationSec * this.getStatusDurScale();
    if (dur > enemy.stunRemaining) enemy.stunRemaining = dur;
  }

  private applySlowStatus(enemy: EnemyInternal, baseDurationSec: number, factor: number): void {
    const dur = baseDurationSec * this.getStatusDurScale();
    if (dur > enemy.slowRemaining) enemy.slowRemaining = dur;
    if (factor > enemy.slowFactor) enemy.slowFactor = factor;
  }

  /**
   * InstantKnockback model (01 §4.1):
   * - Clamps resulting y >= KNOCKBACK_MIN_Y (105) so regular knockback never hides mobs in Z0 HUD
   * - Elites take 0.5x knockback distance; Bosses are immune to regular knockback
   * - Grants 0.40s knockback immunity window unless ignoreImmunity is true
   */
  private applyKnockback(enemy: EnemyInternal, distPx: number, ignoreImmunity = false): void {
    if (enemy.isBoss || distPx <= 0) return;
    if (!ignoreImmunity && enemy.knockbackImmuneRemaining > 0) return;
    const eliteScale = enemy.isElite ? 0.5 : 1.0;
    const actualDist = distPx * eliteScale;
    const minClampY = Math.min(enemy.y, COMBAT_ZONES.KNOCKBACK_MIN_Y);
    enemy.y = Math.max(minClampY, enemy.y - actualDist);
    if (!ignoreImmunity) {
      enemy.knockbackImmuneRemaining = 0.4;
    }
  }

  private spreadBurnAround(cx: number, cy: number, excludeId: number, dmgMult: number): void {
    const burnDur = 4.0 + 2.0 * this.stacks('thermo_burn');
    this.grid.queryCircle(cx, cy, 80, (idx) => {
      const other = this.enemies[idx];
      if (!other || other.dead || other.id === excludeId) return;
      if (other.y < COMBAT_ZONES.PROJECTILE_HIT_MIN_Y) return;
      const dx = other.x - cx;
      const dy = other.y - cy;
      if (dx * dx + dy * dy <= (80 + other.radius) * (80 + other.radius)) {
        this.applyBurnStatus(other, burnDur, dmgMult);
      }
    });
  }

  private triggerIceShatterOnExpiry(enemy: EnemyInternal): void {
    if (enemy.y < COMBAT_ZONES.PROJECTILE_HIT_MIN_Y) return;
    const durScale = this.getStatusDurScale();
    const shatterMult = 0.9 * this.getSkillRankMult('dry_ice');
    this.events.push({
      type: 'explosion',
      x: enemy.x,
      y: enemy.y,
      radius: 55,
      element: 'ice',
    });
    this.grid.queryCircle(enemy.x, enemy.y, 55, (idx) => {
      const other = this.enemies[idx];
      if (!other || other.dead || other.y < COMBAT_ZONES.PROJECTILE_HIT_MIN_Y) return;
      const dx = other.x - enemy.x;
      const dy = other.y - enemy.y;
      const rr = 55 + other.radius;
      if (dx * dx + dy * dy <= rr * rr) {
        other.shatterVulnRemaining = Math.max(other.shatterVulnRemaining, 3.0 * durScale);
        this.applyDamageToEnemy(other, {
          source: 'dry_ice',
          element: 'ice',
          skillMult: shatterMult,
        });
      }
    });
  }

  private applyDamageToEnemy(
    enemy: EnemyInternal,
    opts: HitOptions,
  ): {
    finalDmg: number;
    isCrit: boolean;
    immune: boolean;
    blocked: boolean;
    killed: boolean;
  } {
    // Hard unified no-fire guardrail (01 §2.2): reject ALL damage while enemy.y < 100 (including Bosses)
    if (enemy.dead || enemy.y < COMBAT_ZONES.PROJECTILE_HIT_MIN_Y) {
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
      enemy.stunRemaining > 0 ||
      enemy.inVortexRemaining > 0 ||
      enemy.beamHitRecentRemaining > 0;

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
      hasVortexVuln: enemy.vortexVulnRemaining > 0,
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

    // Capture pre-teleport/knockback impact coordinates for enemy_hit event
    const impactX = enemy.x;
    const impactY = enemy.y;

    // Teleport proc (only if enemy survives)
    let didTeleport = false;
    if (res.teleported && enemy.hp > 0) {
      didTeleport = true;
      const oldY = enemy.y;
      const newY = BASE_STATS.SPAWN_MIN_Y + this.randFloat() * 40;
      enemy.y = newY;
      enemy.teleportCount += 1;
      if (
        (newY - oldY < -200 || newY < COMBAT_ZONES.PROJECTILE_HIT_MIN_Y) &&
        this.focusTargetId === enemy.id
      ) {
        this.focusTargetId = null;
        this.focusRemainingSec = 0;
      }
    } else if (opts.applyKnockbackPx && enemy.hp > 0) {
      this.applyKnockback(enemy, opts.applyKnockbackPx, opts.ignoreKnockbackImmunity === true);
    }

    this.events.push({
      type: 'enemy_hit',
      enemyId: enemy.id,
      x: impactX,
      y: impactY,
      amount: finalDmg,
      element: opts.element,
      crit: res.isCrit,
      dot: opts.isDot,
      execute: executed || undefined,
      teleport: didTeleport || undefined,
      source: opts.source,
    });

    // Shock crit chain arc (90px, 35% electric damage to 1 nearby enemy with y >= 100)
    if (res.isCrit && enemy.shockRemaining > 0 && !opts.isDot && !opts.isShockCritArc) {
      let arcTarget: EnemyInternal | null = null;
      this.grid.queryCircle(enemy.x, enemy.y, 90, (idx) => {
        const other = this.enemies[idx];
        if (!other || other.dead || other.id === enemy.id) return;
        if (other.y < COMBAT_ZONES.PROJECTILE_HIT_MIN_Y) return;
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

    // Lethal check BEFORE reflect - guarantees wallHp <= 0 beats same-tick reflect kill!
    if (this.wallHp <= 0) {
      this.wallAttackHaltedThisTick = true;

      if (this.pulseAvailable) {
        this.pulseAvailable = false;
        const restored = Math.max(
          1,
          Math.round(this.maxWallHp * BASE_STATS.EMERGENCY_PULSE_HEAL_RATIO),
        );
        this.wallHp = restored;
        this.wallInvulnSec = BASE_STATS.EMERGENCY_PULSE_INVULN_SEC;

        // Knock back enemies clamped to >= KNOCKBACK_MIN_Y (105) per 01 §4.1 (without pulling Z0 mobs forward)
        for (let i = 0; i < this.enemies.length; i++) {
          const e = this.enemies[i];
          if (e.dead) continue;
          const minY = Math.min(e.y, COMBAT_ZONES.KNOCKBACK_MIN_Y);
          if (e.isBoss) {
            e.y = Math.max(minY, e.y - 24);
            e.attackTimer = e.attackIntervalS;
          } else {
            const oldY = e.y;
            e.y = Math.max(minY, e.y - BASE_STATS.EMERGENCY_PULSE_KNOCKBACK);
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
    if (
      meleeAttacker &&
      !meleeAttacker.dead &&
      !meleeAttacker.isRanged &&
      this.config.stats.wallReflectMult > 0
    ) {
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
    const target = this.selectGunTarget();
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
      this.config.stats.gunStartMaxHits + this.stacks('gun_pierce') + (isBarrage ? 2 : 0);

    const count = isBarrage
      ? 5
      : 1 + this.config.stats.gunStartVolley + this.stacks('gun_volley');
    const mult = isBarrage ? gunMult * 0.85 : gunMult;

    const gunCritRateBonus = this.stacks('gun_crit') * 0.15;
    const gunCritDmgBonus = this.stacks('gun_crit') * 0.3;
    const ricochetsLeft = this.stacks('gun_ricochet');
    const canSplit = this.stacks('gun_split') > 0;
    const canExplode = this.stacks('gun_explode') > 0 || this.hasSyn('syn_spread_fire');

    const perpX = -Math.sin(baseAngle);
    const perpY = Math.cos(baseAngle);
    const laneSpacing = isBarrage ? 10 : 14;
    const barrageSpreadRad = isBarrage ? 1.0 * DEG_TO_RAD : 0;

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

  private fireThermobaricShell(offsetSign = 0): { targetX: number; targetY: number } | null {
    const sel = this.selectForSkill('thermobaric');
    if (!sel) return null;

    const core = this.getEquippedCore();
    const flightMult = core?.thermoFlightTimeMult ?? 1.0;
    const rawDist = Math.hypot(sel.x - BASE_STATS.TURRET_X, sel.y - BASE_STATS.TURRET_Y);
    const flightDuration = clamp(0.42 + rawDist / 1450, 0.45, 0.8) * flightMult;

    // Predictive lead along target motion (0.35 * vy * tFlight) + optional thermo_extra offset
    const leadY =
      sel.target.vy > 0 && sel.target.freezeRemaining <= 0 && sel.target.stunRemaining <= 0
        ? 0.35 * sel.target.vy * flightDuration
        : 0;
    const targetX = clamp(sel.x + offsetSign * 38, 45, 495);
    const targetY = clamp(sel.y + leadY, 200, 740);

    const mult = ACTIVE_SKILL_MAP.thermobaric.baseMult * this.getSkillRankMult('thermobaric');
    const explodeRadius = 75 * (1 + 0.3 * this.stacks('thermo_radius'));
    const knockbackPx = 34 + 20 * this.stacks('thermo_radius');
    const angle = Math.atan2(targetY - BASE_STATS.TURRET_Y, targetX - BASE_STATS.TURRET_X);

    this.projectiles.push({
      id: this.nextEntityId++,
      kind: 'thermobaric',
      element: 'fire',
      x: BASE_STATS.TURRET_X,
      y: BASE_STATS.TURRET_Y,
      prevX: BASE_STATS.TURRET_X,
      prevY: BASE_STATS.TURRET_Y,
      vx: (targetX - BASE_STATS.TURRET_X) / flightDuration,
      vy: (targetY - BASE_STATS.TURRET_Y) / flightDuration,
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
      targetX,
      targetY,
      isParabolic: true,
      startX: BASE_STATS.TURRET_X,
      startY: BASE_STATS.TURRET_Y,
      flightElapsed: 0,
      flightDuration,
      peakArcHeight: 95,
      arcHeight: 0,
      flightProgress: 0,
      isClusterSub: false,
      knockbackPx,
      wallDmg: 0,
      ttl: flightDuration + 0.5,
      dead: false,
    });

    return { targetX, targetY };
  }

  private enforceMaxActiveOrbs(pendingOrbs: HazardInternal[]): void {
    let count = 0;
    for (let i = 0; i < this.hazards.length; i++) {
      const hz = this.hazards[i];
      if (!hz.dead && hz.kind === 'arc_orb') count += 1;
    }
    for (let i = 0; i < pendingOrbs.length; i++) {
      const hz = pendingOrbs[i];
      if (!hz.dead && hz.kind === 'arc_orb') count += 1;
    }

    while (count >= COMBAT_ZONES.MAX_ACTIVE_ORBS) {
      let evicted = false;
      for (let i = 0; i < this.hazards.length; i++) {
        const hz = this.hazards[i];
        if (!hz.dead && hz.kind === 'arc_orb') {
          hz.dead = true;
          count -= 1;
          evicted = true;
          break;
        }
      }
      if (!evicted) {
        for (let i = 0; i < pendingOrbs.length; i++) {
          const hz = pendingOrbs[i];
          if (!hz.dead && hz.kind === 'arc_orb') {
            hz.dead = true;
            count -= 1;
            evicted = true;
            break;
          }
        }
      }
      if (!evicted) break;
    }
  }

  private executeEmpBoltStrike(h: HazardInternal, newHazards: HazardInternal[]): void {
    const rankMult = h.rankMult ?? this.getSkillRankMult('emp_strike');
    const mult = h.mult;
    const stunDur = h.stunDur ?? 0.5 + 0.25 * this.stacks('emp_shock');
    const shockDur = 4.0;
    const strikeX = h.x;
    const strikeY = Math.max(COMBAT_ZONES.PROJECTILE_HIT_MIN_Y, h.y);

    this.events.push({
      type: 'explosion',
      x: strikeX,
      y: strikeY,
      radius: 55,
      element: 'electric',
    });

    // Primary target if still alive and within legal zone & splash radius
    const primary = this.findEnemyById(h.targetEnemyId ?? null);
    let primaryId = -1;
    if (
      primary &&
      primary.y >= COMBAT_ZONES.PROJECTILE_HIT_MIN_Y &&
      Math.hypot(primary.x - strikeX, primary.y - strikeY) <= 55 + primary.radius
    ) {
      primaryId = primary.id;
      this.applyDamageToEnemy(primary, {
        source: 'emp_strike',
        element: 'electric',
        skillMult: mult,
        applyStunDur: stunDur,
        applyShockDur: shockDur,
      });
    }

    // 55px splash 50% damage (skip y < 100)
    this.grid.queryCircle(strikeX, strikeY, 55, (idx) => {
      const other = this.enemies[idx];
      if (!other || other.dead || other.id === primaryId) return;
      if (other.y < COMBAT_ZONES.PROJECTILE_HIT_MIN_Y) return;
      const dx = other.x - strikeX;
      const dy = other.y - strikeY;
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

    // emp_chain bounces (+2 per stack, 0.65x per jump, filtering y >= 100)
    const chainCount = 2 * this.stacks('emp_chain');
    if (chainCount > 0) {
      const visited = new Set<number>();
      if (primaryId !== -1) visited.add(primaryId);
      let curX = strikeX;
      let curY = strikeY;
      let curMult = mult;
      for (let c = 0; c < chainCount; c++) {
        let nextTarget: EnemyInternal | null = null;
        let bestDistSq = 160 * 160;
        this.grid.queryCircle(curX, curY, 160, (idx) => {
          const cand = this.enemies[idx];
          if (!cand || cand.dead || visited.has(cand.id)) return;
          if (cand.y < COMBAT_ZONES.PROJECTILE_HIT_MIN_Y) return;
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

    // T3-A emp_branch_orb: spawn 2 bouncing arc_orb hazards (global hard cap MAX_ACTIVE_ORBS = 10)
    if (this.stacks('emp_branch_orb') > 0) {
      for (let k = 0; k < 2; k++) {
        this.enforceMaxActiveOrbs(newHazards);
        const angle = k * Math.PI + this.randFloat() * 0.6;
        newHazards.push({
          id: this.nextEntityId++,
          kind: 'arc_orb',
          element: 'electric',
          x: clamp(strikeX, 30, BASE_STATS.ARENA_WIDTH - 30),
          y: clamp(strikeY, COMBAT_ZONES.SNIPER_ZONE_TOP_Y, 730),
          vx: Math.cos(angle) * ARC_ORB_SPEED_PX_S,
          vy: Math.sin(angle) * ARC_ORB_SPEED_PX_S,
          radius: 18,
          width: 0,
          angle,
          remainingSec: 3.2,
          durationSec: 3.2,
          tickTimer: ARC_ORB_PATH_TICK_SEC,
          tickInterval: ARC_ORB_PATH_TICK_SEC,
          auxTimer: 0,
          auxTimer2: 0,
          mult: 0.65 * rankMult,
          pathMult: 0.28 * rankMult,
          source: 'emp_strike',
          pullSpeed: 0,
          shotsLeft: 0,
          bouncesLeft: 6,
          lastHitEnemyId: primaryId,
          hitIds: new Set<number>(),
          dead: false,
        });
      }
    }

    // T3-B emp_branch_matrix: 2.8s high-voltage electric_grid between pillars
    if (this.stacks('emp_branch_matrix') > 0) {
      let anchor2: EnemyInternal | null = null;
      let bestDistSq = 180 * 180;
      this.grid.queryCircle(strikeX, strikeY, 180, (idx) => {
        const cand = this.enemies[idx];
        if (!cand || cand.dead || cand.id === primaryId) return;
        if (cand.y < COMBAT_ZONES.GLOBAL_MIN_TRIGGER_Y) return;
        const dx = cand.x - strikeX;
        const dy = cand.y - strikeY;
        const d2 = dx * dx + dy * dy;
        if (d2 < bestDistSq) {
          bestDistSq = d2;
          anchor2 = cand;
        }
      });

      let gx1 = strikeX;
      let gy1 = clamp(strikeY, COMBAT_ZONES.SNIPER_ZONE_TOP_Y, 730);
      let gx2: number;
      let gy2: number;
      if (anchor2) {
        const a2: EnemyInternal = anchor2;
        gx2 = a2.x;
        gy2 = clamp(a2.y, COMBAT_ZONES.SNIPER_ZONE_TOP_Y, 730);
      } else {
        gx1 = clamp(strikeX - 75, 25, BASE_STATS.ARENA_WIDTH - 25);
        gx2 = clamp(strikeX + 75, 25, BASE_STATS.ARENA_WIDTH - 25);
        gy2 = gy1;
      }

      newHazards.push({
        id: this.nextEntityId++,
        kind: 'electric_grid',
        element: 'electric',
        x: gx1,
        y: gy1,
        x2: gx2,
        y2: gy2,
        vx: 0,
        vy: 0,
        radius: 12,
        width: 24,
        angle: Math.atan2(gy2 - gy1, gx2 - gx1),
        remainingSec: 2.8,
        durationSec: 2.8,
        tickTimer: 0.05,
        tickInterval: 0.35,
        auxTimer: 0,
        auxTimer2: 0,
        mult: 0.55 * rankMult,
        source: 'emp_strike',
        pullSpeed: 0,
        shotsLeft: 0,
        hitIds: new Set<number>(),
        dead: false,
      });
    }

    // syn_arc_storm: 4 wandering ball lightnings
    if (this.hasSyn('syn_arc_storm')) {
      for (let i = 0; i < 4; i++) {
        const a = (i * Math.PI) / 2 + this.randFloat() * 0.6;
        newHazards.push({
          id: this.nextEntityId++,
          kind: 'ball_lightning',
          element: 'electric',
          x: clamp(strikeX, 24, BASE_STATS.ARENA_WIDTH - 24),
          y: clamp(strikeY, COMBAT_ZONES.SNIPER_ZONE_TOP_Y, BASE_STATS.WALL_Y - 24),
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
  }

  private castSkill(skillId: ActiveSkillId): boolean {
    if (skillId === 'thermobaric') {
      const fired = this.fireThermobaricShell(0);
      if (!fired) return false;
      const extra = this.stacks('thermo_extra');
      for (let i = 1; i <= extra; i++) {
        const sign = i % 2 === 1 ? 1 : -1;
        this.queuedBursts.push({ delaySec: i * 0.18, kind: 'thermo', offsetSign: sign });
      }
      this.events.push({
        type: 'skill_cast',
        skillId: 'thermobaric',
        x: BASE_STATS.TURRET_X,
        y: BASE_STATS.TURRET_Y,
        targetX: fired.targetX,
        targetY: fired.targetY,
        synergyVariant: this.hasSyn('syn_thermo_nova') ? 'syn_thermo_nova' : undefined,
      });
      return true;
    }

    if (skillId === 'dry_ice') {
      const sel = this.selectForSkill('dry_ice');
      if (!sel) return false;
      const aim = this.computeAimPoint(
        BASE_STATS.TURRET_X,
        BASE_STATS.TURRET_Y,
        sel.target,
        DRY_ICE_SPEED_PX_S,
      );
      const baseAngle = aim.angle;
      const count = 1 + this.stacks('ice_extra');
      const mult = ACTIVE_SKILL_MAP.dry_ice.baseMult * this.getSkillRankMult('dry_ice');
      const maxHits = 3 + 2 * this.stacks('ice_pierce');
      const core = this.getEquippedCore();
      const maxRangePx = DRY_ICE_BASE_RANGE_PX + (core?.dryIceRangeBonusPx ?? 0);
      const hasBoomerang = this.stacks('ice_branch_boomerang') > 0;
      const perpX = -Math.sin(baseAngle);
      const perpY = Math.cos(baseAngle);
      const laneSpacing = 20;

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
          vx: Math.cos(baseAngle) * DRY_ICE_SPEED_PX_S,
          vy: Math.sin(baseAngle) * DRY_ICE_SPEED_PX_S,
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
          traveledPx: 0,
          maxRangePx,
          boomerangState: hasBoomerang ? 'outbound' : undefined,
          boomerangHoverTimer: 0,
          boomerangHover: false,
          isLeadIce: i === 0,
          beaconSpawned: false,
          wallDmg: 0,
          ttl: hasBoomerang ? 4.0 : 2.0,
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
      const sel = this.selectForSkill('emp_strike');
      if (!sel) return false;
      const target = sel.target;
      const rankMult = this.getSkillRankMult('emp_strike');
      const mult = ACTIVE_SKILL_MAP.emp_strike.baseMult * rankMult;
      const stunDur = 0.5 + 0.25 * this.stacks('emp_shock');
      const core = this.getEquippedCore();
      const telegraphSec = core?.empTelegraphSec ?? 0.18;

      this.hazards.push({
        id: this.nextEntityId++,
        kind: 'emp_telegraph',
        element: 'electric',
        x: target.x,
        y: target.y,
        vx: 0,
        vy: 0,
        radius: 55,
        width: 0,
        angle: 0,
        remainingSec: telegraphSec,
        durationSec: telegraphSec,
        tickTimer: 99,
        tickInterval: 99,
        auxTimer: 0,
        auxTimer2: 0,
        mult,
        rankMult,
        stunDur,
        targetEnemyId: target.id,
        source: 'emp_strike',
        pullSpeed: 0,
        shotsLeft: 0,
        hitIds: new Set<number>(),
        dead: false,
      });

      this.events.push({
        type: 'skill_cast',
        skillId: 'emp_strike',
        x: target.x,
        y: target.y,
        targetX: target.x,
        targetY: target.y,
        synergyVariant: this.hasSyn('syn_arc_storm') ? 'syn_arc_storm' : undefined,
      });
      return true;
    }

    if (skillId === 'beam_ray') {
      const sel = this.selectForSkill('beam_ray');
      if (!sel) return false;
      const target = sel.target;
      const rankMult = this.getSkillRankMult('beam_ray');
      const mult = ACTIVE_SKILL_MAP.beam_ray.baseMult * rankMult;
      const trackDurationSec = 1.4 + 0.8 * this.stacks('beam_dur');
      const totalDurationSec = BEAM_ACQUIRE_SEC + trackDurationSec + BEAM_END_BURST_SEC;
      const width = 26 * (1 + 0.4 * this.stacks('beam_width'));
      const hasPenetration = this.stacks('beam_width') > 0;
      const hasFocusBranch = this.stacks('beam_branch_focus') > 0;
      const hasSweepBranch = this.stacks('beam_branch_sweep') > 0;

      const spawnBeam = (beamTarget: EnemyInternal, beamMult: number, beamWidth: number, isSub: boolean) => {
        const dx = beamTarget.x - BASE_STATS.TURRET_X;
        const dy = beamTarget.y - BASE_STATS.TURRET_Y;
        const initAngle = Math.atan2(dy, dx);
        const distToTarget = Math.hypot(dx, dy);
        const desiredDist = hasSweepBranch
          ? COMBAT_ZONES.BEAM_MAX_DIST
          : distToTarget + (hasPenetration ? 140 : 40);
        const clipped = computeClippedBeamEndpoint(
          BASE_STATS.TURRET_X,
          BASE_STATS.TURRET_Y,
          initAngle,
          desiredDist,
        );

        this.hazards.push({
          id: this.nextEntityId++,
          kind: 'beam_ray',
          element: 'energy',
          x: BASE_STATS.TURRET_X,
          y: BASE_STATS.TURRET_Y,
          x2: clipped.x2,
          y2: clipped.y2,
          vx: beamTarget.x,
          vy: beamTarget.y,
          radius: beamWidth / 2,
          width: beamWidth,
          angle: initAngle,
          baseAngle: initAngle,
          sweepDir: isSub ? -1 : 1,
          isSweeping: hasSweepBranch,
          remainingSec: totalDurationSec,
          durationSec: totalDurationSec,
          beamPhase: 'acquiring',
          phaseTimer: BEAM_ACQUIRE_SEC,
          tickTimer: 0,
          tickInterval: 0.2,
          auxTimer: trackDurationSec, // tracking phase duration
          auxTimer2: 0,
          mult: beamMult,
          rankMult,
          source: 'beam_ray',
          pullSpeed: 0,
          shotsLeft: 0,
          hitIds: new Set<number>(),
          isSubBeam: isSub,
          targetEnemyId: beamTarget.id,
          isReacquiring: false,
          hasFocusBranch: hasFocusBranch && !isSub,
          focusEnemyId: beamTarget.id,
          focusElapsedSec: 0,
          focusHeat: 0,
          focusNukeTriggered: false,
          lastFocusX: beamTarget.x,
          lastFocusY: beamTarget.y,
          dead: false,
        });
      };

      spawnBeam(target, mult, width, false);
      const extraBeams = this.stacks('beam_extra');
      let lastExclude = target.id;
      for (let i = 1; i <= extraBeams; i++) {
        const subSel = this.selectForSkill('beam_ray', { excludeEnemyId: lastExclude }) ?? sel;
        lastExclude = subSel.target.id;
        spawnBeam(subSel.target, mult * 0.55, width * 0.7, true);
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
      const sel = this.selectForSkill('cyclone');
      if (!sel) return false;
      const effectiveTriggerY = this.getSkillEffectiveTriggerY('cyclone');
      const minSpawnY = Math.max(220, effectiveTriggerY + 15);

      const count = 1 + this.stacks('cyclone_extra');
      const hasVortexBranch = this.stacks('cyclone_branch_vortex') > 0;
      const hasBladeBranch = this.stacks('cyclone_branch_blade') > 0;
      const radius =
        88 * (1 + 0.32 * this.stacks('cyclone_size')) * (hasVortexBranch ? 1.25 : 1.0);
      const pullSpeed = 48 * (1 + 0.35 * this.stacks('cyclone_size'));
      const orbitAngularSpeed = CYCLONE_ORBIT_ANGULAR_SPEED * (hasVortexBranch ? 1.3 : 1.0);
      const activeDur = 3.6 + 1.6 * this.stacks('cyclone_dur');
      const totalTicks = Math.round(activeDur / 0.4); // exact 9 ticks base + 4 per cyclone_dur
      const totalDur = CYCLONE_SPINUP_SEC + activeDur + CYCLONE_DISSIPATE_SEC;
      const rankMult = this.getSkillRankMult('cyclone');
      const baseMult = ACTIVE_SKILL_MAP.cyclone.baseMult * rankMult;

      const isFire = this.hasSyn('syn_fire_tornado');
      const isBlizzard = this.hasSyn('syn_blizzard_vortex');
      const kind: HazardKind = isFire
        ? 'fire_tornado'
        : isBlizzard
          ? 'blizzard_vortex'
          : 'cyclone';
      const elem: ElementType = isFire ? 'fire' : isBlizzard ? 'ice' : 'wind';
      const mult = isFire ? baseMult * 1.75 : baseMult;

      const primaryX = clamp(sel.x, 70, 470);
      const primaryY = clamp(sel.y, minSpawnY, 620);

      for (let i = 0; i < count; i++) {
        let cx = primaryX;
        let cy = primaryY;
        if (i > 0) {
          const secondSel = this.selectForSkill('cyclone', { excludeEnemyId: sel.target.id });
          if (secondSel && Math.hypot(secondSel.x - primaryX, secondSel.y - primaryY) >= 85) {
            cx = clamp(secondSel.x, 70, 470);
            cy = clamp(secondSel.y, minSpawnY, 620);
          } else {
            const offset = primaryX < 270 ? 115 : -115;
            cx = clamp(primaryX + offset, 70, 470);
            cy = primaryY;
          }
        }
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
          remainingSec: totalDur,
          durationSec: totalDur,
          cyclonePhase: 'spinup',
          phaseTimer: CYCLONE_SPINUP_SEC,
          ticksLeft: totalTicks,
          retargetTimer: 0,
          targetX: cx,
          targetY: cy,
          tickTimer: 0,
          tickInterval: 0.4,
          auxTimer: 1.0, // blizzard frost stack timer
          auxTimer2: 0.8, // thunder vortex timer
          mult,
          rankMult,
          source: 'cyclone',
          pullSpeed,
          orbitAngularSpeed,
          hasVortexBranch,
          hasBladeBranch,
          bladeTimer: 0.65,
          shotsLeft: 0,
          hitIds: new Set<number>(),
          dead: false,
        });
      }

      this.events.push({
        type: 'skill_cast',
        skillId: 'cyclone',
        x: primaryX,
        y: primaryY,
        targetX: primaryX,
        targetY: primaryY,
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
      const sel = this.selectForSkill('armored_car');
      if (!sel) return false;
      const target = sel.target;
      const fleet = 1 + this.stacks('car_fleet');
      const hasDozer = this.stacks('car_branch_dozer') > 0;
      const hasGunner = this.stacks('car_branch_gunner') > 0;
      const core = this.getEquippedCore();
      const bastionDmgBonus = core?.carPlowDmgBonusPct ?? 0;
      const rankMult = this.getSkillRankMult('armored_car');
      const mult =
        ACTIVE_SKILL_MAP.armored_car.baseMult *
        rankMult *
        (1 + bastionDmgBonus) *
        (hasDozer ? 1.25 : 1.0);
      const carWidth = hasDozer ? Math.round(54 * 1.35) : 54;
      const halfW = carWidth / 2;
      const convoyId = this.nextConvoyId++;
      const baseX = target.x;
      const maxDur = CAR_ROLL_OUT_SEC + CAR_MAX_PLOW_SEC + CAR_BRAKE_SLAM_SEC + CAR_RETREAT_SEC;

      for (let i = 0; i < fleet; i++) {
        const laneX = clamp(
          baseX + (i - (fleet - 1) / 2) * 78,
          Math.max(40, halfW + 8),
          BASE_STATS.ARENA_WIDTH - Math.max(40, halfW + 8),
        );
        this.hazards.push({
          id: this.nextEntityId++,
          kind: 'armored_car',
          element: 'physical',
          x: laneX,
          y: 788,
          vx: 0,
          vy: 0,
          radius: halfW,
          width: carWidth,
          bumperHalfH: 26,
          angle: -Math.PI / 2,
          remainingSec: maxDur,
          durationSec: maxDur,
          convoyId,
          vehiclePhase: 'roll_out',
          phaseTimer: CAR_ROLL_OUT_SEC,
          plowElapsed: 0,
          pushedCount: 0,
          gunnerTimer: 0.28,
          hasDozer,
          hasGunner,
          tickTimer: 0,
          tickInterval: 0.35, // tesla ram interval
          auxTimer: 0,
          auxTimer2: 0,
          mult,
          rankMult,
          source: 'armored_car',
          pullSpeed: 0,
          shotsLeft: 0,
          hitIds: new Set<number>(),
          trailSpawnY: BASE_STATS.WALL_Y,
          dead: false,
        });
      }

      // syn_doomsday_convoy: extra 96px flagship tank sharing same convoyId
      if (this.hasSyn('syn_doomsday_convoy')) {
        this.hazards.push({
          id: this.nextEntityId++,
          kind: 'doomsday_tank',
          element: 'physical',
          x: clamp(baseX, 56, BASE_STATS.ARENA_WIDTH - 56),
          y: 804,
          vx: 0,
          vy: 0,
          radius: 48,
          width: 96,
          bumperHalfH: 38,
          angle: -Math.PI / 2,
          remainingSec: maxDur,
          durationSec: maxDur,
          convoyId,
          vehiclePhase: 'roll_out',
          phaseTimer: CAR_ROLL_OUT_SEC,
          plowElapsed: 0,
          pushedCount: 0,
          gunnerTimer: 0.28,
          hasDozer,
          hasGunner,
          tickTimer: 0,
          tickInterval: 0.35,
          auxTimer: 0,
          auxTimer2: 0,
          mult: mult * 1.5,
          rankMult,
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
      const isBomber = this.stacks('drone_branch_bomber') > 0;
      const isHunter = this.stacks('drone_branch_hunter') > 0;
      const sel = this.selectForSkill('drone_strike', {
        mode: isBomber ? 'densest_cluster' : 'anti_air_priority',
        canHitAir: true,
      });
      if (!sel) return false;
      const droneCount = 1 + this.stacks('drone_count');
      const salvo = isHunter
        ? 9 + 4 * this.stacks('drone_salvo')
        : 6 + 3 * this.stacks('drone_salvo');
      const rankMult = this.getSkillRankMult('drone_strike');
      const mult = ACTIVE_SKILL_MAP.drone_strike.baseMult * rankMult;
      const attackInterval = isHunter ? 0.24 : 0.42;
      const totalDur = DRONE_LAUNCH_SEC + DRONE_MAX_CRUISE_SEC + DRONE_RECALL_SEC;

      for (let i = 0; i < droneCount; i++) {
        const sideOffset = (i - (droneCount - 1) / 2) * 50;
        const startX = clamp(BASE_STATS.TURRET_X + sideOffset, 60, BASE_STATS.ARENA_WIDTH - 60);
        const startY = 780;
        const orbitCenterX = clamp(sel.x, 60, 480);
        const orbitCenterY = clamp(sel.y, 200, 560);
        const orbitAngle = (i * Math.PI * 2) / Math.max(1, droneCount);

        this.hazards.push({
          id: this.nextEntityId++,
          kind: 'drone',
          element: 'ordnance',
          x: startX,
          y: startY,
          vx: 0,
          vy: -320,
          radius: 18,
          width: 0,
          angle: -Math.PI / 2,
          remainingSec: totalDur,
          durationSec: totalDur,
          dronePhase: 'launch',
          phaseTimer: DRONE_LAUNCH_SEC,
          orbitAngle,
          orbitCenterX,
          orbitCenterY,
          tickTimer: 0.1 + i * 0.08,
          tickInterval: attackInterval,
          auxTimer: DRONE_MAX_CRUISE_SEC,
          auxTimer2: 0,
          mult,
          rankMult,
          source: 'drone_strike',
          pullSpeed: 0,
          shotsLeft: salvo,
          shotsFired: 0,
          isBomber,
          isHunter,
          hitIds: new Set<number>(),
          dead: false,
        });
      }

      this.events.push({
        type: 'skill_cast',
        skillId: 'drone_strike',
        x: BASE_STATS.TURRET_X,
        y: 780,
        targetX: sel.x,
        targetY: sel.y,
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
          else this.fireThermobaricShell(q.offsetSign ?? 0);
        } else {
          this.queuedBursts[w++] = q;
        }
      }
      this.queuedBursts.length = w;
    }

    // 2. Main gun fire cycle (respects effectiveGunTriggerY)
    this.gunCooldown -= DT;
    if (this.gunCooldown <= 0 && this.enemies.length > 0) {
      const target = this.selectGunTarget();
      if (target) {
        const fireRate =
          BASE_STATS.GUN_FIRE_RATE *
          this.config.stats.gunFireRateMult *
          (this.hasSyn('syn_gatling_overdrive') ? 1.35 : 1.0);
        this.gunCooldown = 1 / Math.max(0.2, fireRate);
        this.gunCycleCount += 1;

        const isBarrage = this.hasSyn('syn_gatling_overdrive') && this.gunCycleCount % 5 === 0;
        this.fireGunVolley(isBarrage);

        const burstExtra = this.stacks('gun_burst');
        for (let b = 1; b <= burstExtra; b++) {
          this.queuedBursts.push({ delaySec: b * 0.06, kind: 'gun' });
        }
      }
    }

    // 3. Active skills (tracks standby state when off-CD and waiting for trigger zone)
    for (let i = 0; i < this.activeSkillOrder.length; i++) {
      const skillId = this.activeSkillOrder[i];
      let cd = (this.skillCooldowns.get(skillId) ?? 0) - DT;
      if (cd <= 0) {
        if (this.enemies.length > 0 && this.castSkill(skillId)) {
          cd = this.getSkillCooldownTotal(skillId);
          this.skillStandby.set(skillId, false);
        } else {
          cd = 0;
          this.skillStandby.set(skillId, true);
        }
      } else {
        this.skillStandby.set(skillId, false);
      }
      this.skillCooldowns.set(skillId, Math.max(0, cd));
    }

    // 4. syn_orbital_laser (every 6.0s when owned; filters y >= 100)
    if (this.hasSyn('syn_orbital_laser') && this.ownedSkills.has('drone_strike')) {
      this.orbitalLaserCd -= DT;
      if (this.orbitalLaserCd <= 0 && this.enemies.length > 0) {
        const sel = selectTargetForMode(this.enemies, this.grid, {
          mode: 'highest_hp',
          canHitAir: true,
          effectiveTriggerY: this.getSkillEffectiveTriggerY('beam_ray'),
          focusTargetId: this.focusTargetId,
          focusActive: this.focusTargetId !== null && this.focusRemainingSec > 0,
        });
        if (sel) {
          this.orbitalLaserCd = 6.0;
          const beamX = sel.target.x;
          this.hazards.push({
            id: this.nextEntityId++,
            kind: 'orbital_laser',
            element: 'energy',
            x: beamX,
            y: COMBAT_ZONES.PROJECTILE_HIT_MIN_Y,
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
            y: sel.target.y,
            radius: 90,
            element: 'energy',
            big: true,
          });
          for (let j = 0; j < this.enemies.length; j++) {
            const e = this.enemies[j];
            if (e.dead || e.y < COMBAT_ZONES.PROJECTILE_HIT_MIN_Y) continue;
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

  private triggerThermobaricExplosion(
    p: ProjectileInternal,
    newProjectiles: ProjectileInternal[],
  ): void {
    const burnDur = 4.0 + 2.0 * this.stacks('thermo_burn');
    const burnMult = 1 + 0.6 * this.stacks('thermo_burn');
    const knockback = p.knockbackPx ?? 34 + 20 * this.stacks('thermo_radius');
    const detX = p.x;
    const detY = p.y;
    let anyBurningHit = false;

    this.events.push({
      type: 'explosion',
      x: detX,
      y: detY,
      radius: p.explodeRadius,
      element: 'fire',
    });

    this.grid.queryCircle(detX, detY, p.explodeRadius, (idx) => {
      const e = this.enemies[idx];
      if (!e || e.dead || e.y < COMBAT_ZONES.PROJECTILE_HIT_MIN_Y) return;
      const dx = e.x - detX;
      const dy = e.y - detY;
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

    // Main shell only: T3 branches (fuel oil sea / cluster bombs)
    if (!p.isClusterSub) {
      // T3-A thermo_branch_fuel: 72px, 4.0s oil sea (0.62 * rankMult / 0.5s + burn + 20% slow, same-source 0.5s throttle)
      if (this.stacks('thermo_branch_fuel') > 0) {
        this.hazards.push({
          id: this.nextEntityId++,
          kind: 'fire_zone',
          element: 'fire',
          x: detX,
          y: detY,
          vx: 0,
          vy: 0,
          radius: 72,
          width: 0,
          angle: 0,
          remainingSec: 4.0,
          durationSec: 4.0,
          tickTimer: 0.05,
          tickInterval: 0.5,
          auxTimer: 0,
          auxTimer2: 0,
          mult: 0.62 * this.getSkillRankMult('thermobaric'),
          source: 'thermobaric',
          isFuelOilSea: true,
          pullSpeed: 0,
          shotsLeft: 0,
          hitIds: new Set<number>(),
          dead: false,
        });
      }

      // T3-B thermo_branch_cluster: 3 cluster bomblets (75-105px out, clamped, 0.34s flight, 0.55x mult, 52px, 20px kb)
      if (this.stacks('thermo_branch_cluster') > 0) {
        const baseA = this.randFloat() * Math.PI * 2;
        for (let k = 0; k < 3; k++) {
          const a = baseA + (k * Math.PI * 2) / 3;
          const dist = 75 + this.randFloat() * 30;
          const tx = clamp(detX + Math.cos(a) * dist, 45, 495);
          const ty = clamp(detY + Math.sin(a) * dist, 195, 740);
          const tFlight = 0.34;
          newProjectiles.push({
            id: this.nextEntityId++,
            kind: 'thermobaric',
            element: 'fire',
            x: detX,
            y: detY,
            prevX: detX,
            prevY: detY,
            vx: (tx - detX) / tFlight,
            vy: (ty - detY) / tFlight,
            angle: Math.atan2(ty - detY, tx - detX),
            radius: 7,
            fromEnemy: false,
            source: 'thermobaric',
            mult: p.mult * 0.55,
            maxHits: 1,
            hitsDone: 0,
            hitIds: new Set<number>(),
            ricochetsLeft: 0,
            canSplit: false,
            canExplode: true,
            explodeRadius: 52,
            explodeMult: p.mult * 0.55,
            isGunBullet: false,
            gunCritRateBonus: 0,
            gunCritDmgBonus: 0,
            targetX: tx,
            targetY: ty,
            isParabolic: true,
            startX: detX,
            startY: detY,
            flightElapsed: 0,
            flightDuration: tFlight,
            peakArcHeight: 48,
            arcHeight: 0,
            flightProgress: 0,
            isClusterSub: true,
            knockbackPx: 20,
            wallDmg: 0,
            ttl: tFlight + 0.3,
            dead: false,
          });
        }
      }
    }

    // syn_thermo_nova: hitting an already burning target triggers 115px 1.8x thermal supernova
    if (anyBurningHit && this.hasSyn('syn_thermo_nova')) {
      this.events.push({
        type: 'explosion',
        x: detX,
        y: detY,
        radius: 115,
        element: 'fire',
        big: true,
      });
      this.grid.queryCircle(detX, detY, 115, (idx) => {
        const e = this.enemies[idx];
        if (!e || e.dead || e.y < COMBAT_ZONES.PROJECTILE_HIT_MIN_Y) return;
        const dx = e.x - detX;
        const dy = e.y - detY;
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

  private spawnFrostBeacon(x: number, y: number): void {
    const bx = clamp(x, 45, 495);
    const by = clamp(y, 200, 720);
    this.hazards.push({
      id: this.nextEntityId++,
      kind: 'frost_beacon',
      element: 'ice',
      x: bx,
      y: by,
      vx: 0,
      vy: 0,
      radius: 82,
      width: 0,
      angle: 0,
      remainingSec: 3.65,
      durationSec: 3.65,
      tickTimer: 0.9,
      tickInterval: 0.9,
      auxTimer: 0,
      auxTimer2: 0,
      mult: 0.75 * this.getSkillRankMult('dry_ice'),
      source: 'dry_ice',
      pullSpeed: 0,
      shotsLeft: 0,
      pulsesLeft: 4,
      hitIds: new Set<number>(),
      dead: false,
    });
  }

  private spawnDroneSynergyZone(x: number, y: number, isNapalm: boolean, isCryo: boolean): void {
    const zx = clamp(x, 45, 495);
    const zy = clamp(y, 120, 730);
    if (isNapalm) {
      this.hazards.push({
        id: this.nextEntityId++,
        kind: 'fire_zone',
        element: 'fire',
        x: zx,
        y: zy,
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
        x: zx,
        y: zy,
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
  }

  private detonateDroneBomb(p: ProjectileInternal): void {
    const isNapalm = p.kind === 'napalm_bomb';
    const isCryo = p.kind === 'cryo_bomb';
    const isEmpSwarm = this.hasSyn('syn_emp_swarm');
    const radius = p.explodeRadius > 0 ? p.explodeRadius : isCryo ? 85 : 48;
    const elem: ElementType = isNapalm ? 'fire' : isCryo ? 'ice' : 'ordnance';

    this.events.push({
      type: 'explosion',
      x: p.x,
      y: p.y,
      radius,
      element: elem,
      big: radius >= 80 || undefined,
    });

    this.grid.queryCircle(p.x, p.y, radius, (idx) => {
      const e = this.enemies[idx];
      if (!e || e.dead || e.y < COMBAT_ZONES.PROJECTILE_HIT_MIN_Y) return;
      const dx = e.x - p.x;
      const dy = e.y - p.y;
      const rr = radius + e.radius;
      if (dx * dx + dy * dy <= rr * rr) {
        const extraTarget = isEmpSwarm && (e.isElite || e.isBoss || e.flying) ? 0.65 : 0;
        this.applyDamageToEnemy(e, {
          source: 'drone_strike',
          element: elem,
          skillMult: p.mult,
          extraTargetBonus: extraTarget,
          applySlow: isCryo ? { duration: 3.0, factor: 0.55 } : undefined,
        });
      }
    });

    if (isNapalm || isCryo) {
      this.spawnDroneSynergyZone(p.x, p.y, isNapalm, isCryo);
    }

    if (isEmpSwarm) {
      this.grid.queryCircle(p.x, p.y, 60, (idx) => {
        const e = this.enemies[idx];
        if (!e || e.dead || e.y < COMBAT_ZONES.PROJECTILE_HIT_MIN_Y) return;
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

  private transitionDryIceToHover(p: ProjectileInternal): void {
    p.y = Math.max(DRY_ICE_TURNAROUND_MIN_Y, p.y);
    p.boomerangState = 'hover';
    p.boomerangHoverTimer = DRY_ICE_BOOMERANG_HOVER_SEC;
    p.boomerangHover = true;
    p.vx = 0;
    p.vy = 0;
  }

  private updateProjectiles(): void {
    const hasWindBlade = this.hasSyn('syn_wind_blade');
    const newProjectiles: ProjectileInternal[] = [];

    for (let i = 0; i < this.projectiles.length; i++) {
      const p = this.projectiles[i];
      if (p.dead) continue;

      p.prevX = p.x;
      p.prevY = p.y;
      p.ttl -= DT;

      // Enemy projectiles
      if (p.fromEnemy) {
        p.x += p.vx * DT;
        p.y += p.vy * DT;
        if (p.y >= BASE_STATS.WALL_Y) {
          p.dead = true;
          this.damageWall(p.wallDmg, null, p.x);
        } else if (p.ttl <= 0) {
          p.dead = true;
        }
        continue;
      }

      // Parabolic lobbed projectiles (thermobaric & heavy bomber bombs): skip mid-flight collisions!
      if (p.isParabolic && p.startX !== undefined && p.startY !== undefined && p.targetX !== undefined && p.targetY !== undefined && p.flightDuration !== undefined) {
        p.flightElapsed = (p.flightElapsed ?? 0) + DT;
        const u = clamp(p.flightElapsed / p.flightDuration, 0, 1);
        p.x = p.startX + (p.targetX - p.startX) * u;
        p.y = p.startY + (p.targetY - p.startY) * u;
        p.arcHeight = 4 * (p.peakArcHeight ?? 95) * u * (1 - u);
        p.flightProgress = u;
        if (u >= 1) {
          p.dead = true;
          if (p.kind === 'thermobaric') {
            this.triggerThermobaricExplosion(p, newProjectiles);
          } else {
            this.detonateDroneBomb(p);
          }
        }
        continue;
      }

      // Dry-ice boomerang hover phase
      if (p.kind === 'dry_ice' && p.boomerangState === 'hover') {
        p.boomerangHoverTimer = (p.boomerangHoverTimer ?? 0) - DT;
        if (p.boomerangHoverTimer <= 0) {
          p.boomerangState = 'return';
          p.boomerangHover = false;
          p.hitIds.clear();
          p.hitsDone = 0;
          const retAngle = Math.atan2(760 - p.y, BASE_STATS.TURRET_X - p.x);
          p.angle = retAngle;
          p.vx = Math.cos(retAngle) * DRY_ICE_SPEED_PX_S;
          p.vy = Math.sin(retAngle) * DRY_ICE_SPEED_PX_S;
        }
        continue;
      }

      p.x += p.vx * DT;
      p.y += p.vy * DT;
      const stepDist = Math.hypot(p.x - p.prevX, p.y - p.prevY);
      if (p.traveledPx !== undefined) {
        p.traveledPx += stepDist;
      }

      // Standard non-parabolic drone bombs detonate on reaching target position
      if (p.kind === 'drone_bomb' || p.kind === 'napalm_bomb' || p.kind === 'cryo_bomb') {
        if (p.targetX !== undefined && p.targetY !== undefined) {
          if (p.startX !== undefined && p.startY !== undefined) {
            const totalD = Math.max(1, Math.hypot(p.targetX - p.startX, p.targetY - p.startY));
            const curD = Math.hypot(p.x - p.startX, p.y - p.startY);
            p.flightProgress = clamp(curD / totalD, 0, 1);
          }
          const dx = p.targetX - p.x;
          const dy = p.targetY - p.y;
          if (dx * dx + dy * dy <= 18 * 18 || p.ttl <= 0) {
            p.dead = true;
            this.detonateDroneBomb(p);
          }
        } else if (p.ttl <= 0) {
          p.dead = true;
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

      // Collinear segment clip to y >= 100 BEFORE swept segmentCircleHit (01 §2.2 #3)
      const clipped = clipSegmentToMinY(
        p.prevX,
        p.prevY,
        p.x,
        p.y,
        COMBAT_ZONES.PROJECTILE_HIT_MIN_Y,
      );

      let bestEnemy: EnemyInternal | null = null;
      let bestT = 2.0;

      if (clipped) {
        this.grid.querySegment(clipped.x1, clipped.y1, clipped.x2, clipped.y2, p.radius, (idx) => {
          const e = this.enemies[idx];
          if (!e || e.dead || p.hitIds.has(e.id)) return;
          if (e.y < COMBAT_ZONES.PROJECTILE_HIT_MIN_Y) return;
          const hit = segmentCircleHit(
            clipped.x1,
            clipped.y1,
            clipped.x2,
            clipped.y2,
            e.x,
            e.y,
            p.radius + e.radius,
          );
          if (hit.hit && hit.t < bestT) {
            bestT = hit.t;
            bestEnemy = e;
          }
        });
      }

      if (bestEnemy) {
        const target: EnemyInternal = bestEnemy;
        p.hitIds.add(target.id);
        p.hitsDone += 1;

        if (p.kind === 'dry_ice') {
          const wasFrozenBefore = target.freezeRemaining > 0;
          const freezeChance = Math.min(1.0, 0.35 + 0.22 * this.stacks('ice_pierce'));
          const freezeDur =
            this.randFloat() < freezeChance ? 1.8 + 1.0 * this.stacks('ice_freeze_dur') : 0;

          this.applyDamageToEnemy(target, {
            source: 'dry_ice',
            element: 'ice',
            skillMult: p.mult,
            maxHits: p.maxHits,
            applySlow: { duration: 3.0, factor: 0.4 },
            applyFreezeDur: freezeDur,
            applyKnockbackPx: 10,
          });

          // T3-B ice_branch_beacon: deploy frost beacon on lead icicle's first hit
          if (p.isLeadIce && !p.beaconSpawned && this.stacks('ice_branch_beacon') > 0) {
            p.beaconSpawned = true;
            this.spawnFrostBeacon(target.x, target.y);
          }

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
              if (!other || other.dead || other.y < COMBAT_ZONES.PROJECTILE_HIT_MIN_Y) return;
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

          if (p.hitsDone >= p.maxHits) {
            if (p.boomerangState === 'outbound') {
              this.transitionDryIceToHover(p);
              continue;
            }
            p.dead = true;
            continue;
          }
        } else {
          // Main gun bullet / split bullet / wind blade
          const burnDur = 4.0 + 2.0 * this.stacks('thermo_burn');
          const burnMult = 1 + 0.6 * this.stacks('thermo_burn');
          const isSpreadFire = p.isGunBullet && this.hasSyn('syn_spread_fire');
          const isFrostRifle = p.isGunBullet && this.hasSyn('syn_frost_rifle');
          const isVoltRifle = p.isGunBullet && this.hasSyn('syn_volt_rifle');
          const frostFreezeDur = isFrostRifle && this.randFloat() < 0.18 ? 1.0 : 0;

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

          if (hitRes.blocked) {
            p.dead = true;
            continue;
          }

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
              if (other.y < COMBAT_ZONES.PROJECTILE_HIT_MIN_Y) return;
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

          if (p.canSplit && p.hitsDone === 1) {
            p.canSplit = false;
            const shrapnel = this.hasSyn('syn_shrapnel_storm');
            const splitOffset = 35 * DEG_TO_RAD;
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
                source: shrapnel ? 'syn_shrapnel_storm' : 'gun',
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

          if (p.hitsDone >= p.maxHits) {
            if (p.ricochetsLeft > 0) {
              let bounceTarget: EnemyInternal | null = null;
              const candidates: EnemyInternal[] = [];
              this.grid.queryCircle(target.x, target.y, 110, (idx) => {
                const other = this.enemies[idx];
                if (!other || other.dead || p.hitIds.has(other.id)) return;
                if (other.y < COMBAT_ZONES.PROJECTILE_HIT_MIN_Y) return;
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
                p.hitsDone = p.maxHits - 1;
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
                    if (!other || other.dead || other.y < COMBAT_ZONES.PROJECTILE_HIT_MIN_Y) return;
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
                continue;
              }
            } else {
              p.dead = true;
              continue;
            }
          }
        }
      }

      // Post-collision range, boomerang turnaround, and out-of-bounds cleanup (01 §2.2 #3)
      if (p.kind === 'dry_ice') {
        const hitMaxRange =
          p.maxRangePx !== undefined && (p.traveledPx ?? 0) >= p.maxRangePx;
        if (p.boomerangState === 'outbound') {
          if (hitMaxRange || p.y <= DRY_ICE_TURNAROUND_MIN_Y) {
            p.y = Math.max(DRY_ICE_TURNAROUND_MIN_Y, p.y);
            this.transitionDryIceToHover(p);
            continue;
          }
        } else if (p.boomerangState === 'return') {
          if (p.y >= 750 || p.ttl <= 0) {
            p.dead = true;
            continue;
          }
        } else {
          if (hitMaxRange || p.y < COMBAT_ZONES.PROJECTILE_HIT_MIN_Y) {
            if (p.isLeadIce && !p.beaconSpawned && this.stacks('ice_branch_beacon') > 0) {
              p.beaconSpawned = true;
              this.spawnFrostBeacon(p.x, Math.max(125, p.y));
            }
            p.dead = true;
            continue;
          }
        }
      } else if (p.maxRangePx !== undefined && (p.traveledPx ?? 0) >= p.maxRangePx) {
        p.dead = true;
        continue;
      }

      // Destroy projectiles that crossed into Z0 (y < 100) or left arena AFTER collision check
      if (
        p.ttl <= 0 ||
        p.y < COMBAT_ZONES.PROJECTILE_HIT_MIN_Y ||
        p.x < -60 ||
        p.x > BASE_STATS.ARENA_WIDTH + 60 ||
        p.y > BASE_STATS.ARENA_HEIGHT + 40
      ) {
        p.dead = true;
      }
    }

    let w = 0;
    for (let i = 0; i < this.projectiles.length; i++) {
      if (!this.projectiles[i].dead) this.projectiles[w++] = this.projectiles[i];
    }
    this.projectiles.length = w;
    for (let i = 0; i < newProjectiles.length; i++) {
      this.projectiles.push(newProjectiles[i]);
    }
  }

  // ==================== HAZARDS & SKILL STATE MACHINES ====================

  private triggerBeamFocusMeltdownNuke(h: HazardInternal): void {
    if (h.focusNukeTriggered || !h.hasFocusBranch || h.isSubBeam) return;
    if ((h.focusHeat ?? 0) < 1) return; // Must have reached >= 2nd tier (0.4s continuous focus)
    h.focusNukeTriggered = true;
    const nx = h.lastFocusX ?? h.x2 ?? h.x;
    const ny = Math.max(COMBAT_ZONES.PROJECTILE_HIT_MIN_Y, h.lastFocusY ?? h.y2 ?? 300);
    const nukeMult = 2.2 * (h.rankMult ?? this.getSkillRankMult('beam_ray'));

    this.events.push({
      type: 'explosion',
      x: nx,
      y: ny,
      radius: 72,
      element: 'energy',
      big: true,
    });
    this.grid.queryCircle(nx, ny, 72, (idx) => {
      const e = this.enemies[idx];
      if (!e || e.dead || e.y < COMBAT_ZONES.PROJECTILE_HIT_MIN_Y) return;
      const dx = e.x - nx;
      const dy = e.y - ny;
      const rr = 72 + e.radius;
      if (dx * dx + dy * dy <= rr * rr) {
        this.applyDamageToEnemy(e, {
          source: 'beam_ray',
          element: 'energy',
          skillMult: nukeMult,
        });
      }
    });
  }

  private findNearestLegalBeamTarget(excludeId?: number): EnemyInternal | null {
    const minBeamY = Math.max(
      COMBAT_ZONES.SNIPER_ZONE_TOP_Y,
      this.getSkillEffectiveTriggerY('beam_ray') - 60,
    );
    let best: EnemyInternal | null = null;
    let bestDistSq = Infinity;
    for (let i = 0; i < this.enemies.length; i++) {
      const e = this.enemies[i];
      if (e.dead || e.y < minBeamY) continue;
      if (excludeId !== undefined && e.id === excludeId) continue;
      const dx = e.x - BASE_STATS.TURRET_X;
      const dy = e.y - BASE_STATS.TURRET_Y;
      const d2 = dx * dx + dy * dy;
      if (d2 < bestDistSq) {
        bestDistSq = d2;
        best = e;
      }
    }
    return best;
  }

  private updateCycloneTarget(h: HazardInternal): void {
    const holdThreshold = h.hasVortexBranch ? 2 : 4;
    let nearCount = 0;
    let nearEliteBoss = false;

    this.grid.queryCircle(h.x, h.y, 65, (idx) => {
      const e = this.enemies[idx];
      if (!e || e.dead || e.y < COMBAT_ZONES.PROJECTILE_HIT_MIN_Y) return;
      const dx = e.x - h.x;
      const dy = e.y - h.y;
      const d2 = dx * dx + dy * dy;
      if (d2 <= 65 * 65) {
        nearCount += 1;
        if ((e.isElite || e.isBoss) && d2 <= 55 * 55) {
          nearEliteBoss = true;
        }
      }
    });

    if (h.cyclonePhase === 'hunting') {
      if (nearCount >= holdThreshold || nearEliteBoss) {
        h.cyclonePhase = 'vortex_hold';
      }
    } else if (h.cyclonePhase === 'vortex_hold') {
      const releaseThreshold = h.hasVortexBranch ? 1 : 2;
      if (nearCount <= releaseThreshold && !nearEliteBoss) {
        h.cyclonePhase = 'hunting';
      }
    }

    // Search densest local cluster within 280px, fallback to full legal midfield [150, 660]
    let bestX = h.x;
    let bestY = h.y;
    let bestScore = -1;

    const evaluateCandidate = (e: EnemyInternal) => {
      if (e.dead || e.y < 220 || e.y > 660) return;
      let count = 0;
      this.grid.queryCircle(e.x, e.y, 90, (idx2) => {
        const other = this.enemies[idx2];
        if (!other || other.dead || other.y < COMBAT_ZONES.PROJECTILE_HIT_MIN_Y) return;
        const dx = other.x - e.x;
        const dy = other.y - e.y;
        if (dx * dx + dy * dy <= 90 * 90) count += 1;
      });
      const dist = Math.hypot(e.x - h.x, e.y - h.y);
      const score = count * 100 - dist * 0.12 + e.y * 0.08;
      if (score > bestScore) {
        bestScore = score;
        bestX = e.x;
        bestY = e.y;
      }
    };

    this.grid.queryCircle(h.x, h.y, 280, (idx) => {
      const e = this.enemies[idx];
      if (!e || e.dead) return;
      const dx = e.x - h.x;
      const dy = e.y - h.y;
      if (dx * dx + dy * dy <= 280 * 280) {
        evaluateCandidate(e);
      }
    });

    if (bestScore < 0) {
      for (let i = 0; i < this.enemies.length; i++) {
        evaluateCandidate(this.enemies[i]);
      }
    }

    h.targetX = clamp(bestX, 58, 482);
    h.targetY = clamp(bestY, 220, 660);
  }

  private fireCarGunnerShots(h: HazardInternal): void {
    const rankMult = h.rankMult ?? this.getSkillRankMult('armored_car');
    const shotMult = 0.55 * rankMult;
    const gunElem = this.getGunElement();
    let fired = 0;

    // Prioritize closest enemies (including air & lava_orb!) within 165px with y >= 100
    let firstTarget: EnemyInternal | null = null;
    for (let s = 0; s < 2; s++) {
      let best: EnemyInternal | null = null;
      let bestD2 = Infinity;
      const excludeId = s === 1 && firstTarget ? firstTarget.id : -1;
      this.grid.queryCircle(h.x, h.y, 165, (idx) => {
        const e = this.enemies[idx];
        if (!e || e.dead || e.id === excludeId) return;
        if (e.y < COMBAT_ZONES.PROJECTILE_HIT_MIN_Y) return;
        const dx = e.x - h.x;
        const dy = e.y - h.y;
        const d2 = dx * dx + dy * dy;
        const rr = 165 + e.radius;
        if (d2 <= rr * rr && d2 < bestD2) {
          bestD2 = d2;
          best = e;
        }
      });
      if (
        !best &&
        s === 1 &&
        firstTarget &&
        !firstTarget.dead &&
        firstTarget.y >= COMBAT_ZONES.PROJECTILE_HIT_MIN_Y
      ) {
        const dx = firstTarget.x - h.x;
        const dy = firstTarget.y - h.y;
        const rr = 165 + firstTarget.radius;
        if (dx * dx + dy * dy <= rr * rr) {
          best = firstTarget;
        }
      }
      if (!best) break;
      const target: EnemyInternal = best;
      if (s === 0) firstTarget = target;
      fired += 1;
      this.applyDamageToEnemy(target, {
        source: 'armored_car',
        element: gunElem,
        skillMult: shotMult,
      });
    }
    if (fired > 0) {
      this.events.push({
        type: 'gun_fire',
        x: h.x,
        y: h.y,
        angle: -Math.PI / 2,
        element: gunElem,
        skinId: this.config.stats.equippedSkinId,
      });
    }
  }

  private updateHazards(): void {
    const newHazards: HazardInternal[] = [];

    for (let i = 0; i < this.hazards.length; i++) {
      const h = this.hazards[i];
      if (h.dead) continue;

      h.remainingSec -= DT;

      // ---- EMP TELEGRAPH ----
      if (h.kind === 'emp_telegraph') {
        const tracked = this.findEnemyById(h.targetEnemyId ?? null);
        if (tracked && tracked.y >= COMBAT_ZONES.PROJECTILE_HIT_MIN_Y) {
          h.x = tracked.x;
          h.y = tracked.y;
        }
        // If target died or moved to y < 100, coordinates remain frozen at last legal position!
        if (h.remainingSec <= 0) {
          h.dead = true;
          this.executeEmpBoltStrike(h, newHazards);
        }
        continue;
      }

      // ---- ARC ORB (emp_branch_orb) ----
      if (h.kind === 'arc_orb') {
        const bouncesLeft = h.bouncesLeft ?? 0;
        if (h.remainingSec <= 0 || bouncesLeft <= 0) {
          h.dead = true;
          continue;
        }

        // Single-target waypoint travel (Boss bounce degradation)
        if (h.hasWaypoint && h.waypointX !== undefined && h.waypointY !== undefined) {
          const dx = h.waypointX - h.x;
          const dy = h.waypointY - h.y;
          const dist = Math.hypot(dx, dy);
          if (dist <= 16) {
            h.hasWaypoint = false;
            h.lastHitEnemyId = -1; // Ready to bounce right back onto the single Boss!
          } else {
            h.vx = (dx / dist) * ARC_ORB_SPEED_PX_S;
            h.vy = (dy / dist) * ARC_ORB_SPEED_PX_S;
          }
        } else {
          // Seek nearest enemy in 220px (y in [155, 730]) excluding lastHitEnemyId
          let nextTarget: EnemyInternal | null = null;
          let bestD2 = ARC_ORB_SEARCH_RADIUS * ARC_ORB_SEARCH_RADIUS;
          this.grid.queryCircle(h.x, h.y, ARC_ORB_SEARCH_RADIUS, (idx) => {
            const e = this.enemies[idx];
            if (!e || e.dead || e.id === h.lastHitEnemyId) return;
            if (e.y < COMBAT_ZONES.SNIPER_ZONE_TOP_Y || e.y > 730) return;
            const dx = e.x - h.x;
            const dy = e.y - h.y;
            const d2 = dx * dx + dy * dy;
            if (d2 < bestD2) {
              bestD2 = d2;
              nextTarget = e;
            }
          });

          if (nextTarget) {
            const nt: EnemyInternal = nextTarget;
            const dx = nt.x - h.x;
            const dy = nt.y - h.y;
            const dist = Math.hypot(dx, dy);
            if (dist <= 22 + nt.radius) {
              // Bounce hit! Emit chain_arc ONLY on bounce hit
              this.events.push({
                type: 'chain_arc',
                x1: h.x,
                y1: h.y,
                x2: nt.x,
                y2: nt.y,
                element: 'electric',
              });
              this.applyDamageToEnemy(nt, {
                source: 'emp_strike',
                element: 'electric',
                skillMult: h.mult,
                applyStunDur: 0.25,
                applyShockDur: 4.0,
              });
              h.bouncesLeft = bouncesLeft - 1;
              h.lastHitEnemyId = nt.id;
              if (h.bouncesLeft <= 0) {
                h.dead = true;
                continue;
              }
            } else {
              h.vx = (dx / dist) * ARC_ORB_SPEED_PX_S;
              h.vy = (dy / dist) * ARC_ORB_SPEED_PX_S;
            }
          } else {
            // Single-target Boss bounce degradation: bounce 90px tangentially off lastHitEnemy
            const solo = this.findEnemyById(h.lastHitEnemyId ?? null);
            if (solo && solo.y >= COMBAT_ZONES.SNIPER_ZONE_TOP_Y && solo.y <= 730) {
              const tangAngle = Math.atan2(h.vy, h.vx) + Math.PI * 0.55;
              h.waypointX = clamp(solo.x + Math.cos(tangAngle) * 90, 35, BASE_STATS.ARENA_WIDTH - 35);
              h.waypointY = clamp(
                solo.y + Math.sin(tangAngle) * 90,
                COMBAT_ZONES.SNIPER_ZONE_TOP_Y,
                730,
              );
              h.hasWaypoint = true;
            }
          }
        }

        h.x = clamp(h.x + h.vx * DT, 24, BASE_STATS.ARENA_WIDTH - 24);
        h.y = clamp(h.y + h.vy * DT, COMBAT_ZONES.SNIPER_ZONE_TOP_Y, 730);
        if (h.x <= 24 || h.x >= BASE_STATS.ARENA_WIDTH - 24) h.vx = -h.vx;
        if (h.y <= COMBAT_ZONES.SNIPER_ZONE_TOP_Y || h.y >= 730) h.vy = -h.vy;
        h.angle = Math.atan2(h.vy, h.vx);

        // Path burn every 0.25s (38px, 0.28 * rankMult)
        h.tickTimer -= DT;
        if (h.tickTimer <= 0) {
          h.tickTimer += h.tickInterval;
          const pMult = h.pathMult ?? h.mult * 0.43;
          this.grid.queryCircle(h.x, h.y, ARC_ORB_PATH_RADIUS, (idx) => {
            const e = this.enemies[idx];
            if (!e || e.dead || e.y < COMBAT_ZONES.PROJECTILE_HIT_MIN_Y) return;
            const dx = e.x - h.x;
            const dy = e.y - h.y;
            const rr = ARC_ORB_PATH_RADIUS + e.radius;
            if (dx * dx + dy * dy <= rr * rr) {
              this.applyDamageToEnemy(e, {
                source: 'emp_strike',
                element: 'electric',
                skillMult: pMult,
                highFreqProcMult: 0.5,
              });
            }
          });
        }
        continue;
      }

      // ---- ELECTRIC GRID (emp_branch_matrix) ----
      if (h.kind === 'electric_grid') {
        h.tickTimer -= DT;
        if (h.tickTimer <= 0) {
          h.tickTimer += h.tickInterval;
          const gx1 = h.x;
          const gy1 = h.y;
          const gx2 = h.x2 ?? h.x;
          const gy2 = h.y2 ?? h.y;
          const halfW = h.width / 2;
          this.grid.querySegment(gx1, gy1, gx2, gy2, halfW, (idx) => {
            const e = this.enemies[idx];
            if (!e || e.dead || e.y < COMBAT_ZONES.PROJECTILE_HIT_MIN_Y) return;
            const hit = segmentCircleHit(gx1, gy1, gx2, gy2, e.x, e.y, halfW + e.radius);
            if (!hit.hit) return;
            this.applyDamageToEnemy(e, {
              source: 'emp_strike',
              element: 'electric',
              skillMult: h.mult,
              applySlow: { duration: 0.6, factor: 0.3 },
              applyShockDur: 4.0,
            });
          });
        }
        if (h.remainingSec <= 0) h.dead = true;
        continue;
      }

      // ---- FROST BEACON (ice_branch_beacon) ----
      if (h.kind === 'frost_beacon') {
        h.tickTimer -= DT;
        if (h.tickTimer <= 0 && (h.pulsesLeft ?? 0) > 0) {
          h.tickTimer += h.tickInterval;
          h.pulsesLeft = (h.pulsesLeft ?? 1) - 1;
          const isFinalPulse = h.pulsesLeft === 0;
          this.events.push({
            type: 'explosion',
            x: h.x,
            y: h.y,
            radius: h.radius,
            element: 'ice',
            big: isFinalPulse || undefined,
          });
          this.grid.queryCircle(h.x, h.y, h.radius, (idx) => {
            const e = this.enemies[idx];
            if (!e || e.dead || e.y < COMBAT_ZONES.PROJECTILE_HIT_MIN_Y) return;
            const dx = e.x - h.x;
            const dy = e.y - h.y;
            const rr = h.radius + e.radius;
            if (dx * dx + dy * dy <= rr * rr) {
              const freezeDur = this.randFloat() < 0.55 ? 1.2 : 0;
              this.applyDamageToEnemy(e, {
                source: 'dry_ice',
                element: 'ice',
                skillMult: h.mult,
                applySlow: { duration: 2.0, factor: 0.4 },
                applyFreezeDur: freezeDur,
              });
            }
          });
          if (isFinalPulse) {
            h.dead = true;
            continue;
          }
        }
        if (h.remainingSec <= 0) h.dead = true;
        continue;
      }

      // ---- BEAM RAY (3-state dynamic tracking + collinear clip + focus / sweep branches) ----
      if (h.kind === 'beam_ray') {
        const beamPhase = h.beamPhase ?? 'tracking';
        h.phaseTimer = (h.phaseTimer ?? 0) - DT;

        if (beamPhase === 'acquiring') {
          if (h.phaseTimer <= 0) {
            h.beamPhase = 'tracking';
            h.phaseTimer = h.auxTimer > 0 ? h.auxTimer : 1.4;
            h.tickTimer = 0;
          }
          continue;
        }

        if (beamPhase === 'end_burst') {
          if (h.phaseTimer <= 0 || h.remainingSec <= 0) {
            h.dead = true;
          }
          continue;
        }

        // Tracking / sweeping phase
        const hasPenetration = this.stacks('beam_width') > 0;
        if (h.isSweeping) {
          const baseA = h.baseAngle ?? -Math.PI / 2;
          let dir: 1 | -1 = h.sweepDir ?? 1;
          let nextA = h.angle + dir * BEAM_SWEEP_ANGULAR_SPEED * DT;
          const offset = normalizeAngleDelta(nextA - baseA);
          if (offset >= BEAM_SWEEP_HALF_ANGLE) {
            nextA = baseA + BEAM_SWEEP_HALF_ANGLE;
            dir = -1;
          } else if (offset <= -BEAM_SWEEP_HALF_ANGLE) {
            nextA = baseA - BEAM_SWEEP_HALF_ANGLE;
            dir = 1;
          }
          h.angle = nextA;
          h.sweepDir = dir;
          const clipped = computeClippedBeamEndpoint(
            h.x,
            h.y,
            h.angle,
            COMBAT_ZONES.BEAM_MAX_DIST,
          );
          h.x2 = clipped.x2;
          h.y2 = clipped.y2;
          h.vx = clipped.x2;
          h.vy = clipped.y2;
        } else {
          let target = this.findEnemyById(h.targetEnemyId ?? null);
          if (!target || target.y < COMBAT_ZONES.GLOBAL_MIN_TRIGGER_Y) {
            // If previous focused target died (from another source) after >= 0.4s focus, trigger single meltdown nuke!
            if (h.hasFocusBranch && !h.focusNukeTriggered && (h.focusHeat ?? 0) >= 1) {
              this.triggerBeamFocusMeltdownNuke(h);
            }
            target = this.findNearestLegalBeamTarget();
            if (target) {
              h.targetEnemyId = target.id;
              h.isReacquiring = true;
              if (h.hasFocusBranch && h.focusEnemyId !== target.id) {
                h.focusEnemyId = target.id;
                h.focusElapsedSec = 0;
                h.focusHeat = 0;
              }
            } else {
              h.targetEnemyId = undefined;
              h.isReacquiring = false;
            }
          }

          let desiredDist: number = Math.max(
            260,
            BASE_STATS.TURRET_Y - this.getSkillEffectiveTriggerY('beam_ray'),
          );
          if (target) {
            const dx = target.x - h.x;
            const dy = target.y - h.y;
            const targetAngle = Math.atan2(dy, dx);
            const maxStep =
              (h.isReacquiring ? BEAM_REACQUIRE_ANGULAR_SPEED : BEAM_TRACK_ANGULAR_SPEED) * DT;
            const delta = normalizeAngleDelta(targetAngle - h.angle);
            h.angle += clamp(delta, -maxStep, maxStep);
            if (h.isReacquiring && Math.abs(delta) <= maxStep) {
              h.isReacquiring = false;
            }
            desiredDist = Math.hypot(dx, dy) + (hasPenetration ? 140 : 40);
            h.vx = target.x;
            h.vy = target.y;
            if (h.hasFocusBranch && target.id === h.focusEnemyId) {
              h.lastFocusX = target.x;
              h.lastFocusY = target.y;
            }
          }
          const clipped = computeClippedBeamEndpoint(h.x, h.y, h.angle, desiredDist);
          h.x2 = clipped.x2;
          h.y2 = clipped.y2;
        }

        // Damage ticks (every 0.2s)
        h.tickTimer -= DT;
        if (h.tickTimer <= 0) {
          h.tickTimer += h.tickInterval;
          const x1 = h.x;
          const y1 = h.y;
          const x2 = h.x2 ?? h.x;
          const y2 = h.y2 ?? COMBAT_ZONES.PROJECTILE_HIT_MIN_Y;
          const halfW = h.width / 2;
          const hasMelt = this.hasSyn('syn_melt_focus');
          const hasPrism = this.hasSyn('syn_prism_beam');
          const hasOvercharge = this.hasSyn('syn_overcharge_beam');

          this.grid.querySegment(x1, y1, x2, y2, halfW, (idx) => {
            const e = this.enemies[idx];
            if (!e || e.dead || e.y < COMBAT_ZONES.PROJECTILE_HIT_MIN_Y) return;
            const hit = segmentCircleHit(x1, y1, x2, y2, e.x, e.y, halfW + e.radius);
            if (!hit.hit) return;

            const isBurning = e.burnRemaining > 0;
            const isFrozen = e.freezeRemaining > 0;

            let focusScale = 1.0;
            if (h.hasFocusBranch && !h.isSubBeam && e.id === h.focusEnemyId) {
              h.focusElapsedSec = (h.focusElapsedSec ?? 0) + h.tickInterval;
              const elapsed = h.focusElapsedSec;
              const stage: 0 | 1 | 2 | 3 =
                elapsed >= 1.2 ? 3 : elapsed >= 0.8 ? 2 : elapsed >= 0.4 ? 1 : 0;
              h.focusHeat = stage;
              h.lastFocusX = e.x;
              h.lastFocusY = e.y;
              focusScale = BEAM_FOCUS_MULTS[stage];
            }

            const meltScale = hasMelt && isBurning ? 1.8 : 1.0;
            const combinedScale = Math.min(3.2, focusScale * meltScale);
            const effMult = h.mult * combinedScale;

            // Mark energy state for syn_elemental_chaos (0.6s)
            e.beamHitRecentRemaining = 0.6;

            const hitRes = this.applyDamageToEnemy(e, {
              source: 'beam_ray',
              element: 'energy',
              skillMult: effMult,
              highFreqProcMult: 0.25,
            });

            // Single focus meltdown nuke when focused target is killed after >= 0.4s focus
            if (
              hitRes.killed &&
              h.hasFocusBranch &&
              !h.isSubBeam &&
              e.id === h.focusEnemyId &&
              (h.focusHeat ?? 0) >= 1
            ) {
              this.triggerBeamFocusMeltdownNuke(h);
            }

            // T3-B beam_branch_sweep: refract to up to 2 nearby enemies within 140px (45% single tick)
            if (h.isSweeping) {
              let sweepRefract = 0;
              this.grid.queryCircle(e.x, e.y, 140, (idx2) => {
                if (sweepRefract >= 2) return false;
                const other = this.enemies[idx2];
                if (!other || other.dead || other.id === e.id) return;
                if (other.y < COMBAT_ZONES.PROJECTILE_HIT_MIN_Y) return;
                const dx = other.x - e.x;
                const dy = other.y - e.y;
                if (dx * dx + dy * dy <= (140 + other.radius) * (140 + other.radius)) {
                  sweepRefract += 1;
                  other.beamHitRecentRemaining = 0.6;
                  this.events.push({
                    type: 'chain_arc',
                    x1: e.x,
                    y1: e.y,
                    x2: other.x,
                    y2: other.y,
                    element: 'energy',
                  });
                  this.applyDamageToEnemy(other, {
                    source: 'beam_ray',
                    element: 'energy',
                    skillMult: h.mult * 0.45,
                    highFreqProcMult: 0.25,
                  });
                }
              });
            }

            // syn_overcharge_beam: per-tick 0.6% maxHp true dmg (capped at 0.35 * ATK) vs Elite/Boss
            if (hasOvercharge && !e.dead && (e.isElite || e.isBoss)) {
              const trueMult = Math.min(
                0.35,
                (e.maxHp * 0.006) / Math.max(1, this.config.stats.atk),
              );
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
                if (!other || other.dead || other.y < COMBAT_ZONES.PROJECTILE_HIT_MIN_Y) return;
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
                if (other.y < COMBAT_ZONES.PROJECTILE_HIT_MIN_Y) return;
                const dx = other.x - e.x;
                const dy = other.y - e.y;
                if (dx * dx + dy * dy <= (160 + other.radius) * (160 + other.radius)) {
                  refracted += 1;
                  other.beamHitRecentRemaining = 0.6;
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

        // Transition tracking -> end_burst
        if (h.phaseTimer <= 0) {
          h.beamPhase = 'end_burst';
          h.phaseTimer = BEAM_END_BURST_SEC;

          if (h.hasFocusBranch && !h.isSubBeam) {
            this.triggerBeamFocusMeltdownNuke(h);
          }

          if (this.hasSyn('syn_overcharge_beam') && !h.isSubBeam) {
            const ex = h.x2 ?? h.vx;
            const ey = Math.max(COMBAT_ZONES.PROJECTILE_HIT_MIN_Y, h.y2 ?? h.vy);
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
              if (!e || e.dead || e.y < COMBAT_ZONES.PROJECTILE_HIT_MIN_Y) return;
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

      // ---- CYCLONE (4-state roaming + OrbitalVortex zero-NaN pull + T3 branches) ----
      if (h.kind === 'cyclone' || h.kind === 'fire_tornado' || h.kind === 'blizzard_vortex') {
        const cPhase = h.cyclonePhase ?? 'hunting';

        if (cPhase === 'spinup') {
          h.phaseTimer = (h.phaseTimer ?? 0) - DT;
          if (h.phaseTimer <= 0) {
            h.cyclonePhase = 'hunting';
            h.retargetTimer = 0;
            h.tickTimer = 0;
          }
          continue;
        }

        if (cPhase === 'dissipate') {
          h.phaseTimer = (h.phaseTimer ?? 0) - DT;
          h.vx *= 0.9;
          h.vy *= 0.9;
          if (h.phaseTimer <= 0 || h.remainingSec <= 0) {
            h.dead = true;
          }
          continue;
        }

        // Active hunting / vortex_hold phase
        h.retargetTimer = (h.retargetTimer ?? 0) - DT;
        if (h.retargetTimer <= 0) {
          h.retargetTimer = 0.25;
          this.updateCycloneTarget(h);
        }

        // Smooth inertia roaming
        const tx = h.targetX ?? h.x;
        const ty = h.targetY ?? h.y;
        const tdx = tx - h.x;
        const tdy = ty - h.y;
        const tDist = Math.hypot(tdx, tdy);
        const targetSpeed =
          h.cyclonePhase === 'vortex_hold'
            ? COMBAT_ZONES.CYCLONE_HOLD_SPEED_PX_S
            : h.hasBladeBranch
              ? 102
              : COMBAT_ZONES.CYCLONE_HUNT_SPEED_PX_S;
        const desiredVx = tDist > 4 ? (tdx / tDist) * targetSpeed : 0;
        const desiredVy = tDist > 4 ? (tdy / tDist) * targetSpeed : 0;
        const inertiaAlpha = Math.min(1, DT / 0.2);
        h.vx += (desiredVx - h.vx) * inertiaAlpha;
        h.vy += (desiredVy - h.vy) * inertiaAlpha;
        h.x = clamp(h.x + h.vx * DT, 58, 482);
        h.y = clamp(h.y + h.vy * DT, 220, 660);

        // OrbitalVortex zero-NaN equilibrium-ring pull via SpatialGrid (01 §4.3)
        const orbitR = clamp(h.radius * 0.28, 20, 42);
        const orbitAngSpeed = h.orbitAngularSpeed ?? CYCLONE_ORBIT_ANGULAR_SPEED;
        this.grid.queryCircle(h.x, h.y, h.radius, (idx) => {
          const e = this.enemies[idx];
          if (!e || e.dead || e.y < COMBAT_ZONES.PROJECTILE_HIT_MIN_Y) return;
          const dx = e.x - h.x;
          const dy = e.y - h.y;
          const distSq = dx * dx + dy * dy;
          if (distSq > h.radius * h.radius) return;

          // Mark wind state for syn_elemental_chaos & vortex vuln for cyclone_branch_vortex
          e.inVortexRemaining = 0.35;
          if (h.hasVortexBranch) {
            e.vortexVulnRemaining = 0.35;
          }

          if (e.isBoss) {
            this.applySlowStatus(e, 0.35, 0.25);
            return;
          }
          // lava_orb is immune to vortex displacement (still takes cyclone damage on tick)
          if (e.kind === 'lava_orb') return;

          const dist = Math.sqrt(distSq);
          const ux = dist < 1e-3 ? Math.cos(e.animPhase) : dx / dist;
          const uy = dist < 1e-3 ? Math.sin(e.animPhase) : dy / dist;
          const eliteScale = e.isElite ? 0.45 : 1.0;
          const vRadial =
            dist > orbitR
              ? h.pullSpeed * eliteScale
              : -0.35 * h.pullSpeed * (1 - dist / orbitR) * eliteScale;
          const spinSign = e.id % 2 === 0 ? -1 : 1;
          const vTangential = spinSign * orbitAngSpeed * clamp(dist, orbitR, h.radius) * eliteScale;

          const stepX = clamp((-ux * vRadial - uy * vTangential) * DT, -14, 14);
          const stepY = clamp((-uy * vRadial + ux * vTangential) * DT, -14, 14);
          const nextX = e.x + stepX;
          const nextY = e.y + stepY;

          e.x = clamp(nextX, e.radius + 10, BASE_STATS.ARENA_WIDTH - e.radius - 10);
          const minY = Math.min(e.y, 120);
          const maxY = Math.max(e.y, Math.min(725, COMBAT_ZONES.WALL_Y - e.radius));
          e.y = clamp(nextY, minY, maxY);
        });

        // Exact damage ticks (0.4s interval, 9 ticks base + 4 per cyclone_dur)
        h.tickTimer -= DT;
        if (h.tickTimer <= 0 && (h.ticksLeft ?? 0) > 0) {
          h.tickTimer += h.tickInterval;
          h.ticksLeft = (h.ticksLeft ?? 1) - 1;
          const isFire = this.hasSyn('syn_fire_tornado');
          const burnDur = 4.0 + 2.0 * this.stacks('thermo_burn');
          const burnMult = 1 + 0.6 * this.stacks('thermo_burn');
          this.grid.queryCircle(h.x, h.y, h.radius, (idx) => {
            const e = this.enemies[idx];
            if (!e || e.dead || e.y < COMBAT_ZONES.PROJECTILE_HIT_MIN_Y) return;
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

        // T3-B cyclone_branch_blade: emit 6 piercing wind blades every 0.65s
        if (h.hasBladeBranch) {
          h.bladeTimer = (h.bladeTimer ?? 0.65) - DT;
          if (h.bladeTimer <= 0) {
            h.bladeTimer += 0.65;
            const bladeMult = 0.55 * (h.rankMult ?? this.getSkillRankMult('cyclone'));
            const baseA = this.randFloat() * Math.PI * 2;
            for (let b = 0; b < 6; b++) {
              const a = baseA + (b * Math.PI * 2) / 6;
              this.projectiles.push({
                id: this.nextEntityId++,
                kind: 'wind_blade',
                element: 'wind',
                x: h.x,
                y: h.y,
                prevX: h.x,
                prevY: h.y,
                vx: Math.cos(a) * 640,
                vy: Math.sin(a) * 640,
                angle: a,
                radius: 8,
                fromEnemy: false,
                source: 'cyclone',
                mult: bladeMult,
                maxHits: 2,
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
                traveledPx: 0,
                maxRangePx: 220,
                wallDmg: 0,
                ttl: 0.5,
                dead: false,
              });
            }
          }
        }

        // syn_blizzard_vortex: every 1.0s add frost stack; at 2 stacks freeze 1.8s
        if (this.hasSyn('syn_blizzard_vortex')) {
          h.auxTimer -= DT;
          if (h.auxTimer <= 0) {
            h.auxTimer += 1.0;
            this.grid.queryCircle(h.x, h.y, h.radius, (idx) => {
              const e = this.enemies[idx];
              if (!e || e.dead || e.y < COMBAT_ZONES.PROJECTILE_HIT_MIN_Y) return;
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

        // syn_thunder_vortex: every 0.8s strike up to 2 random enemies within 130px
        if (this.hasSyn('syn_thunder_vortex')) {
          h.auxTimer2 -= DT;
          if (h.auxTimer2 <= 0) {
            h.auxTimer2 += 0.8;
            const cands: EnemyInternal[] = [];
            this.grid.queryCircle(h.x, h.y, 130, (idx) => {
              const e = this.enemies[idx];
              if (!e || e.dead || e.y < COMBAT_ZONES.PROJECTILE_HIT_MIN_Y) return;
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
                if (!other || other.dead || other.y < COMBAT_ZONES.PROJECTILE_HIT_MIN_Y) return;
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

        if (h.remainingSec <= CYCLONE_DISSIPATE_SEC) {
          h.cyclonePhase = 'dissipate';
          h.phaseTimer = CYCLONE_DISSIPATE_SEC;
        }
        continue;
      }

      // ---- ARMORED CAR & DOOMSDAY TANK (4-phase HeavyPlowing) ----
      if (h.kind === 'armored_car' || h.kind === 'doomsday_tank') {
        const vPhase = h.vehiclePhase ?? 'plowing';
        const halfW = h.width / 2;
        const bumperHalfH = h.bumperHalfH ?? (h.kind === 'doomsday_tank' ? 38 : 26);
        const hasStun = this.stacks('car_stun') > 0;
        const hasCryoPlow = this.hasSyn('syn_cryo_plow');
        const isTank = h.kind === 'doomsday_tank';
        const hasDozer = h.hasDozer === true;
        const hasGunner = h.hasGunner === true;
        const convoyId = h.convoyId ?? h.id;

        if (vPhase === 'roll_out') {
          h.phaseTimer = (h.phaseTimer ?? CAR_ROLL_OUT_SEC) - DT;
          const progress = clamp(1 - h.phaseTimer / CAR_ROLL_OUT_SEC, 0, 1);
          const speed = COMBAT_ZONES.CAR_PLOW_SPEED_PX_S * progress;
          h.vy = -speed;
          h.y += h.vy * DT;
          if (h.phaseTimer <= 0) {
            h.vehiclePhase = 'plowing';
            h.plowElapsed = 0;
          }
          continue;
        }

        if (vPhase === 'plowing') {
          h.plowElapsed = (h.plowElapsed ?? 0) + DT;
          let pushedUnits = 0;
          const queryR = Math.max(halfW, bumperHalfH) + 24;

          this.grid.queryCircle(h.x, h.y, queryR, (idx) => {
            const e = this.enemies[idx];
            if (!e || e.dead || e.flying || e.y < COMBAT_ZONES.PROJECTILE_HIT_MIN_Y) return;
            if (Math.abs(e.x - h.x) > halfW + e.radius) return;
            if (
              e.y < h.y - bumperHalfH - 10 - e.radius ||
              e.y > h.y + bumperHalfH * 0.4 + e.radius
            ) {
              return;
            }

            pushedUnits += e.isBoss ? 4 : e.isElite ? 2.5 : 1;

            if (e.isBoss) {
              this.applySlowStatus(e, 0.6, 0.5);
            } else {
              // Continuous plowing glued to front bumper (clamped >= 115, zero clipping)
              const targetY = Math.max(115, h.y - bumperHalfH - e.radius * 0.35);
              if (e.y > targetY) {
                e.y = targetY;
              }
              // Deterministic lateral slide for elites (01 §4.2)
              if (e.isElite) {
                const sideSign =
                  Math.abs(e.x - h.x) < 1 ? (e.id % 2 === 0 ? 1 : -1) : Math.sign(e.x - h.x);
                e.x = clamp(
                  e.x + sideSign * 55 * DT,
                  e.radius + 10,
                  BASE_STATS.ARENA_WIDTH - e.radius - 10,
                );
              }
            }

            // Cross-convoy shared 0.55s hit throttle + max 4 plow hits per convoyId
            if (
              e.plowHitCdRemaining <= 0 &&
              getEnemyConvoyHits(e, convoyId) < CAR_MAX_PLOW_HITS_PER_CONVOY
            ) {
              e.plowHitCdRemaining = CAR_PLOW_HIT_THROTTLE_SEC;
              incrementEnemyConvoyHits(e, convoyId);
              const wasFrozen = e.freezeRemaining > 0;
              const dmgMult = hasCryoPlow && wasFrozen ? h.mult * 2.2 : h.mult;
              const tankExecute = isTank && !e.isBoss && !e.isElite && e.hp / e.maxHp <= 0.2;
              this.applyDamageToEnemy(e, {
                source: h.source,
                element: 'physical',
                skillMult: dmgMult,
                applyStunDur: hasStun ? 0.9 : 0,
                applyFreezeDur: hasCryoPlow && !wasFrozen ? 1.5 : 0,
                forceExecute: tankExecute,
              });
            }
          });

          const dragPerUnit = hasDozer ? 0.02 : 0.04;
          const speedScale = Math.max(0.65, 1 - dragPerUnit * pushedUnits);
          const effectiveSpeed = COMBAT_ZONES.CAR_PLOW_SPEED_PX_S * speedScale;
          h.pushedCount = pushedUnits;
          h.vy = -effectiveSpeed;
          h.y += h.vy * DT;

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

          // syn_tesla_ram: every 0.35s fire 2 side electric arcs within 90px (including air!)
          if (this.hasSyn('syn_tesla_ram')) {
            h.tickTimer -= DT;
            if (h.tickTimer <= 0) {
              h.tickTimer += 0.35;
              let arcs = 0;
              this.grid.queryCircle(h.x, h.y, 90, (idx) => {
                if (arcs >= 2) return false;
                const e = this.enemies[idx];
                if (!e || e.dead || e.y < COMBAT_ZONES.PROJECTILE_HIT_MIN_Y) return;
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

          // T3-B car_branch_gunner: twin turret fires 2 shots every 0.28s (can hit air!)
          if (hasGunner) {
            h.gunnerTimer = (h.gunnerTimer ?? 0.28) - DT;
            if (h.gunnerTimer <= 0) {
              h.gunnerTimer += 0.28;
              this.fireCarGunnerShots(h);
            }
          }

          // Transition to brake_slam at y <= 180 or max plow time 4.2s
          if (h.y <= COMBAT_ZONES.CAR_BRAKE_Y || h.plowElapsed >= CAR_MAX_PLOW_SEC) {
            if (h.y < COMBAT_ZONES.CAR_BRAKE_Y) h.y = COMBAT_ZONES.CAR_BRAKE_Y;
            h.vy = 0;
            h.vehiclePhase = 'brake_slam';
            h.phaseTimer = CAR_BRAKE_SLAM_SEC;

            // Brake slam shockwave (+1 final slam hit beyond the 4 plow hits!)
            const slamY = h.y - bumperHalfH;
            const brakeRadius = halfW * 1.8 * (hasDozer ? 2 : 1);
            const brakeStun = hasDozer ? 1.6 : 0.8;
            this.events.push({
              type: 'explosion',
              x: h.x,
              y: slamY,
              radius: brakeRadius,
              element: 'physical',
              big: hasDozer || undefined,
            });
            this.grid.queryCircle(h.x, slamY, brakeRadius, (idx) => {
              const e = this.enemies[idx];
              if (!e || e.dead || e.flying || e.y < COMBAT_ZONES.PROJECTILE_HIT_MIN_Y) return;
              const dx = e.x - h.x;
              const dy = e.y - slamY;
              const rr = brakeRadius + e.radius;
              if (dx * dx + dy * dy <= rr * rr) {
                if (!tryClaimEnemyConvoyBrakeSlam(e, convoyId)) return;
                this.applyDamageToEnemy(e, {
                  source: h.source,
                  element: 'physical',
                  skillMult: h.mult * 1.1,
                  applyKnockbackPx: 45,
                  ignoreKnockbackImmunity: true,
                  applyStunDur: brakeStun,
                });
              }
            });
          }
          continue;
        }

        if (vPhase === 'brake_slam') {
          h.vy = 0;
          if (hasGunner) {
            h.gunnerTimer = (h.gunnerTimer ?? 0.28) - DT;
            if (h.gunnerTimer <= 0) {
              h.gunnerTimer += 0.28;
              this.fireCarGunnerShots(h);
            }
          }
          h.phaseTimer = (h.phaseTimer ?? CAR_BRAKE_SLAM_SEC) - DT;
          if (h.phaseTimer <= 0) {
            h.vehiclePhase = 'retreat';
            h.phaseTimer = CAR_RETREAT_SEC;
          }
          continue;
        }

        // retreat phase: pull back 18px over 0.45s and fade out
        h.vy = 18 / CAR_RETREAT_SEC;
        h.y += h.vy * DT;
        h.pushedCount = 0;
        h.phaseTimer = (h.phaseTimer ?? CAR_RETREAT_SEC) - DT;
        if (h.phaseTimer <= 0) {
          h.dead = true;
        }
        continue;
      }

      // ---- BALL LIGHTNING (syn_arc_storm) ----
      if (h.kind === 'ball_lightning') {
        h.x += h.vx * DT;
        h.y += h.vy * DT;
        if (h.x < 24 || h.x > BASE_STATS.ARENA_WIDTH - 24) {
          h.vx = -h.vx;
          h.x = clamp(h.x, 24, BASE_STATS.ARENA_WIDTH - 24);
        }
        if (h.y < COMBAT_ZONES.SNIPER_ZONE_TOP_Y || h.y > BASE_STATS.WALL_Y - 24) {
          h.vy = -h.vy;
          h.y = clamp(h.y, COMBAT_ZONES.SNIPER_ZONE_TOP_Y, BASE_STATS.WALL_Y - 24);
        }
        h.tickTimer -= DT;
        if (h.tickTimer <= 0) {
          h.tickTimer += h.tickInterval;
          this.grid.queryCircle(h.x, h.y, h.radius, (idx) => {
            const e = this.enemies[idx];
            if (!e || e.dead || e.y < COMBAT_ZONES.PROJECTILE_HIT_MIN_Y) return;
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

      // ---- FIRE ZONE & SCORCHED TRAIL (includes thermo_branch_fuel 0.5s same-source throttle) ----
      if (h.kind === 'fire_zone' || h.kind === 'scorched_trail') {
        h.tickTimer -= DT;
        if (h.tickTimer <= 0) {
          h.tickTimer += h.tickInterval;
          const isTrail = h.kind === 'scorched_trail';
          const isOilSea = h.isFuelOilSea === true;
          const burnDur = 4.0 + 2.0 * this.stacks('thermo_burn');
          const burnMult = 1 + 0.6 * this.stacks('thermo_burn');
          this.grid.queryCircle(h.x, h.y, h.radius, (idx) => {
            const e = this.enemies[idx];
            if (!e || e.dead || e.y < COMBAT_ZONES.PROJECTILE_HIT_MIN_Y) return;
            if (isTrail && e.flying) return;
            const dx = e.x - h.x;
            const dy = e.y - h.y;
            if (dx * dx + dy * dy <= (h.radius + e.radius) * (h.radius + e.radius)) {
              if (isOilSea) {
                if (e.oilSeaHitCdRemaining > 0) return;
                // Guard against IEEE-754 dual-timer beat on single oil sea while enforcing <= 1 hit per 0.5s across overlapping zones
                e.oilSeaHitCdRemaining = 0.5 - DT;
              }
              this.applyDamageToEnemy(e, {
                source: h.source,
                element: 'fire',
                skillMult: h.mult,
                applyBurn: { duration: burnDur, dmgMult: burnMult },
                applySlow: isTrail
                  ? { duration: 1.0, factor: 0.25 }
                  : isOilSea
                    ? { duration: 0.8, factor: 0.2 }
                    : undefined,
              });
            }
          });
        }
        if (h.remainingSec <= 0) h.dead = true;
        continue;
      }

      // ---- CRYO MIST ----
      if (h.kind === 'cryo_mist') {
        h.tickTimer -= DT;
        if (h.tickTimer <= 0) {
          h.tickTimer += h.tickInterval;
          this.grid.queryCircle(h.x, h.y, h.radius, (idx) => {
            const e = this.enemies[idx];
            if (!e || e.dead || e.y < COMBAT_ZONES.PROJECTILE_HIT_MIN_Y) return;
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

      // ---- DRONE (4-state active roaming hunter / bomber) ----
      if (h.kind === 'drone') {
        const dPhase = h.dronePhase ?? 'cruise';
        const isHunter = h.isHunter === true;
        const isBomber = h.isBomber === true;
        const flySpeed = isHunter ? 420 : dPhase === 'launch' ? 320 : 260;

        if (dPhase === 'recall') {
          h.vx *= 0.92;
          h.vy = 180;
          h.x = clamp(h.x + h.vx * DT, 30, BASE_STATS.ARENA_WIDTH - 30);
          h.y += h.vy * DT;
          h.angle = Math.atan2(h.vy, h.vx);
          h.phaseTimer = (h.phaseTimer ?? DRONE_RECALL_SEC) - DT;
          if (h.phaseTimer <= 0 || h.y > BASE_STATS.WALL_Y + 40) {
            h.dead = true;
          }
          continue;
        }

        // Acquire current target to orbit & attack
        const sel = this.selectForSkill('drone_strike', {
          mode: isBomber ? 'densest_cluster' : 'anti_air_priority',
          canHitAir: true,
        });
        if (sel) {
          h.orbitCenterX = clamp(sel.x, 60, 480);
          h.orbitCenterY = clamp(sel.y, 200, 560);
        }

        const ocx = h.orbitCenterX ?? BASE_STATS.TURRET_X;
        const ocy = h.orbitCenterY ?? 340;
        const nextOrbitAngle = (h.orbitAngle ?? 0) + DRONE_ORBIT_ANGULAR_SPEED * DT;
        h.orbitAngle = nextOrbitAngle;

        const desiredX = clamp(
          ocx + Math.cos(nextOrbitAngle) * DRONE_ORBIT_RADIUS,
          40,
          BASE_STATS.ARENA_WIDTH - 40,
        );
        const desiredY = clamp(ocy + Math.sin(nextOrbitAngle) * DRONE_ORBIT_RADIUS, 175, 600);
        const dx = desiredX - h.x;
        const dy = desiredY - h.y;
        const dist = Math.hypot(dx, dy);

        if (dist > 4) {
          const step = Math.min(dist, flySpeed * DT);
          const nx = (dx / dist) * (step / DT);
          const ny = (dy / dist) * (step / DT);
          h.vx = nx;
          h.vy = ny;
          h.x += nx * DT;
          h.y += ny * DT;
          h.angle = Math.atan2(ny, nx);
        }

        if (dPhase === 'launch') {
          h.phaseTimer = (h.phaseTimer ?? DRONE_LAUNCH_SEC) - DT;
          if (h.phaseTimer <= 0 || dist <= DRONE_ORBIT_RADIUS + 12) {
            h.dronePhase = 'cruise';
          }
          continue;
        }

        // Cruise & strafe strike
        h.auxTimer -= DT;
        h.tickTimer -= DT;
        if (h.tickTimer <= 0 && h.shotsLeft > 0) {
          if (sel) {
            const target = sel.target;
            h.shotsLeft -= 1;
            h.shotsFired = (h.shotsFired ?? 0) + 1;
            const shockedFaster = this.hasSyn('syn_emp_swarm') && target.shockRemaining > 0;
            h.tickTimer = shockedFaster ? h.tickInterval * 0.5 : h.tickInterval;

            const hasNapalm = this.hasSyn('syn_napalm_drone');
            const hasCryo = this.hasSyn('syn_cryo_drone');

            if (isHunter) {
              // Instant laser pulse: 14px wide, extends +90px past target, maxHits = 3, +45% vs air/orb/boss
              const a = Math.atan2(target.y - h.y, target.x - h.x);
              const targetDist = Math.hypot(target.x - h.x, target.y - h.y);
              const clipped = computeClippedBeamEndpoint(h.x, h.y, a, targetDist + 90);
              this.events.push({
                type: 'chain_arc',
                x1: h.x,
                y1: h.y,
                x2: clipped.x2,
                y2: clipped.y2,
                element: 'energy',
              });

              let hits = 0;
              this.grid.querySegment(h.x, h.y, clipped.x2, clipped.y2, 7, (idx) => {
                if (hits >= 3) return false;
                const e = this.enemies[idx];
                if (!e || e.dead || e.y < COMBAT_ZONES.PROJECTILE_HIT_MIN_Y) return;
                const hit = segmentCircleHit(
                  h.x,
                  h.y,
                  clipped.x2,
                  clipped.y2,
                  e.x,
                  e.y,
                  7 + e.radius,
                );
                if (!hit.hit) return;
                hits += 1;
                const hunterBonus =
                  e.flying || e.kind === 'lava_orb' || e.isBoss ? 0.45 : 0;
                const empBonus =
                  this.hasSyn('syn_emp_swarm') && (e.isElite || e.isBoss || e.flying)
                    ? 0.65
                    : 0;
                this.applyDamageToEnemy(e, {
                  source: 'drone_strike',
                  element: 'ordnance',
                  skillMult: h.mult,
                  extraTargetBonus: hunterBonus + empBonus,
                });
              });

              // Hunter + napalm/cryo synergy: only every 3rd shot spawns zone (02 §3.7)
              if ((hasNapalm || hasCryo) && h.shotsFired % 3 === 0) {
                const dropNapalm =
                  hasNapalm && hasCryo ? (h.shotsFired / 3) % 2 === 1 : hasNapalm;
                const dropCryo = hasCryo && !dropNapalm;
                this.spawnDroneSynergyZone(target.x, target.y, dropNapalm, dropCryo);
              }

              if (this.hasSyn('syn_emp_swarm')) {
                this.grid.queryCircle(target.x, target.y, 60, (idx) => {
                  const e = this.enemies[idx];
                  if (!e || e.dead || e.y < COMBAT_ZONES.PROJECTILE_HIT_MIN_Y) return;
                  const edx = e.x - target.x;
                  const edy = e.y - target.y;
                  if (edx * edx + edy * edy <= (60 + e.radius) * (60 + e.radius)) {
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
            } else {
              // Standard / Heavy Bomber projectile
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
              const tx = clamp(sel.x, 45, 495);
              const ty = clamp(sel.y, 120, 735);
              const a = Math.atan2(ty - h.y, tx - h.x);
              const speed = 560;
              const explodeRadius = isBomber ? 80 : bombKind === 'cryo_bomb' ? 85 : 48;
              const flightDur = isBomber
                ? clamp(Math.hypot(tx - h.x, ty - h.y) / 480, 0.25, 0.55)
                : undefined;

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
                radius: isBomber ? 9 : 7,
                fromEnemy: false,
                source: 'drone_strike',
                mult: h.mult,
                maxHits: 1,
                hitsDone: 0,
                hitIds: new Set<number>(),
                ricochetsLeft: 0,
                canSplit: false,
                canExplode: true,
                explodeRadius,
                explodeMult: h.mult,
                isGunBullet: false,
                gunCritRateBonus: 0,
                gunCritDmgBonus: 0,
                targetX: tx,
                targetY: ty,
                startX: h.x,
                startY: h.y,
                isParabolic: isBomber,
                flightElapsed: 0,
                flightDuration: flightDur,
                peakArcHeight: isBomber ? 36 : undefined,
                arcHeight: isBomber ? 0 : undefined,
                flightProgress: 0,
                wallDmg: 0,
                ttl: 2.0,
                dead: false,
              });
            }
          } else {
            h.tickTimer = 0.2;
          }
        }

        if (h.shotsLeft <= 0 || h.auxTimer <= 0) {
          h.dronePhase = 'recall';
          h.phaseTimer = DRONE_RECALL_SEC;
        }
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
      if (!newHazards[i].dead) this.hazards.push(newHazards[i]);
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

      if (e.knockbackImmuneRemaining > 0)
        e.knockbackImmuneRemaining = Math.max(0, e.knockbackImmuneRemaining - DT);
      if (e.shatterVulnRemaining > 0)
        e.shatterVulnRemaining = Math.max(0, e.shatterVulnRemaining - DT);
      if (e.meltFocusRingCd > 0) e.meltFocusRingCd = Math.max(0, e.meltFocusRingCd - DT);
      if (e.shockRemaining > 0) e.shockRemaining = Math.max(0, e.shockRemaining - DT);
      if (e.stunRemaining > 0) e.stunRemaining = Math.max(0, e.stunRemaining - DT);
      if (e.slowRemaining > 0) {
        e.slowRemaining = Math.max(0, e.slowRemaining - DT);
        if (e.slowRemaining <= 0) e.slowFactor = 0;
      }
      if (e.berserkRemaining > 0) e.berserkRemaining = Math.max(0, e.berserkRemaining - DT);
      if (e.inVortexRemaining > 0) e.inVortexRemaining = Math.max(0, e.inVortexRemaining - DT);
      if (e.vortexVulnRemaining > 0)
        e.vortexVulnRemaining = Math.max(0, e.vortexVulnRemaining - DT);
      if (e.beamHitRecentRemaining > 0)
        e.beamHitRecentRemaining = Math.max(0, e.beamHitRecentRemaining - DT);
      if (e.oilSeaHitCdRemaining > 0)
        e.oilSeaHitCdRemaining = Math.max(0, e.oilSeaHitCdRemaining - DT);
      if (e.plowHitCdRemaining > 0) e.plowHitCdRemaining = Math.max(0, e.plowHitCdRemaining - DT);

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

      // Burn DoT (PAUSED while enemy.y < 100 per 01 §2.2!)
      if (e.burnRemaining > 0 && e.y >= COMBAT_ZONES.PROJECTILE_HIT_MIN_Y) {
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

      // syn_elemental_chaos (#24): 5-element status tracking {burn, freeze, shock, inVortex, beamHitRecent}
      if (hasChaos && e.y >= COMBAT_ZONES.PROJECTILE_HIT_MIN_Y) {
        const statusCount =
          (e.burnRemaining > 0 ? 1 : 0) +
          (e.freezeRemaining > 0 ? 1 : 0) +
          (e.shockRemaining > 0 ? 1 : 0) +
          (e.inVortexRemaining > 0 ? 1 : 0) +
          (e.beamHitRecentRemaining > 0 ? 1 : 0);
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
              if (!other || other.dead || other.y < COMBAT_ZONES.PROJECTILE_HIT_MIN_Y) return;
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

      // Movement speed with ENTRANCE_STRIDE (01 §2.3) while y < 140 and not slowed/frozen/stunned
      const slowScale = e.slowRemaining > 0 ? Math.max(0.2, 1 - e.slowFactor) : 1.0;
      const berserkScale = e.berserkRemaining > 0 ? 1.4 : 1.0;
      const entranceScale =
        e.y < COMBAT_ZONES.ENTRANCE_STRIDE_END_Y && e.slowRemaining <= 0
          ? e.isBoss
            ? COMBAT_ZONES.ENTRANCE_STRIDE.bossSpeedMult
            : COMBAT_ZONES.ENTRANCE_STRIDE.normalSpeedMult
          : 1.0;
      const effSpeed = e.speed * slowScale * berserkScale * entranceScale;

      // Soft horizontal repulsion separation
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
        e.x = clamp(e.x + repelVx * DT, e.radius + 8, BASE_STATS.ARENA_WIDTH - e.radius - 8);
      } else {
        e.vx = 0;
      }

      // Special abilities (Summoner & 4 Bosses) ONLY tick down when y >= 140 (01 §2.2 #2)
      if (e.y >= COMBAT_ZONES.ENTRANCE_STRIDE_END_Y) {
        if (e.kind === 'necro_summoner') {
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
      }

      // Attacks when at stopY
      if (e.y >= stopY - 0.5) {
        if (e.kind === 'lava_orb' || e.kind === 'bomber') {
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

  private drawOffersForCurrentLevel(excludeIds?: ReadonlySet<CardId>): void {
    const offerLevel = this.level - this.pendingLevelUps + 1;
    const drawn = drawSkillOffers(
      this.rng,
      this.ownedSkills,
      this.ownedSynergies,
      this.pickedCards,
      excludeIds,
      {
        offerLevel,
        equippedCoreId: this.config.stats.equippedCoreId,
        effectiveGunTriggerY: this.getEffectiveGunTriggerY(),
      },
    );
    this.rng = drawn.rng;
    this.offers = drawn.offers;
  }

  private openSkillPickIfNeeded(): void {
    if (this.phase !== 'running' || this.pendingLevelUps <= 0) return;
    this.phase = 'picking_skill';
    this.drawOffersForCurrentLevel();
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

    // Update focus timer (auto-clear if dead or moved into Z0 y < 100)
    if (this.focusTargetId !== null) {
      this.focusRemainingSec -= DT;
      const focused = this.findEnemyById(this.focusTargetId);
      if (
        !focused ||
        focused.y < COMBAT_ZONES.PROJECTILE_HIT_MIN_Y ||
        this.focusRemainingSec <= 0
      ) {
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
      // Ignore taps in Z0 HUD occlusion band or outside battlefield (01 §3.3)
      if (
        action.x < 0 ||
        action.x > BASE_STATS.ARENA_WIDTH ||
        action.y < COMBAT_ZONES.PROJECTILE_HIT_MIN_Y ||
        action.y > BASE_STATS.WALL_Y
      ) {
        return this.events;
      }

      let best: EnemyInternal | null = null;
      let bestDistSq = 96 * 96;
      for (let i = 0; i < this.enemies.length; i++) {
        const e = this.enemies[i];
        if (e.dead || e.y < COMBAT_ZONES.PROJECTILE_HIT_MIN_Y) continue;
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
      this.drawOffersForCurrentLevel(exclude);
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
          const heal = Math.min(Math.round(this.maxWallHp * 0.2), this.maxWallHp - this.wallHp);
          if (heal > 0) {
            this.wallHp += heal;
            this.events.push({ type: 'wall_heal', amount: heal });
          }
        }
      }

      this.pendingLevelUps = Math.max(0, this.pendingLevelUps - 1);
      if (this.pendingLevelUps > 0) {
        this.drawOffersForCurrentLevel();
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
    const effectiveGunTriggerY = this.getEffectiveGunTriggerY();
    const effectiveCarTriggerY = this.ownedSkills.has('armored_car')
      ? this.getSkillEffectiveTriggerY('armored_car')
      : null;
    const focusOutOfGunRange =
      this.focusTargetId !== null &&
      this.focusRemainingSec > 0 &&
      this.focusTargetY < effectiveGunTriggerY;

    const activeSkills: ActiveSkillState[] = this.activeSkillOrder.map((skillId) => {
      const cdRem = this.skillCooldowns.get(skillId) ?? 0;
      return {
        skillId,
        rank: getSkillRank(skillId, this.ownedSkills, this.pickedCards),
        cooldownRemaining: cdRem,
        cooldownTotal: this.skillCooldownTotals.get(skillId) ?? this.getSkillCooldownTotal(skillId),
        standby: cdRem <= 0 && (this.skillStandby.get(skillId) ?? false),
        effectiveTriggerY: this.getSkillEffectiveTriggerY(skillId),
      };
    });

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
        ...(p.arcHeight !== undefined ? { arcHeight: p.arcHeight } : {}),
        ...(p.targetX !== undefined ? { targetX: p.targetX } : {}),
        ...(p.targetY !== undefined ? { targetY: p.targetY } : {}),
        ...(p.flightProgress !== undefined ? { flightProgress: p.flightProgress } : {}),
        ...(p.boomerangHover ? { boomerangHover: true } : {}),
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
        vx: h.vx,
        vy: h.vy,
        radius: h.radius,
        width: h.width > 0 ? h.width : undefined,
        angle: h.angle,
        remainingSec: h.remainingSec,
        durationSec: h.durationSec,
        ...(h.focusHeat !== undefined ? { focusHeat: h.focusHeat } : {}),
        ...(h.vehiclePhase !== undefined ? { vehiclePhase: h.vehiclePhase } : {}),
        ...(h.pushedCount !== undefined ? { pushedCount: h.pushedCount } : {}),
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
      focusOutOfGunRange,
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
