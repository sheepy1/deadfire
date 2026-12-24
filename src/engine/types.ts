import type {
  ActiveSkillId,
  BossId,
  CardId,
  CardRarity,
  CoreId,
  ElementType,
  EnemyKindId,
  GunSkinId,
  SynergyId,
} from '../data';

export type BattleMode = 'campaign' | 'endless';

export type BattlePhase = 'running' | 'picking_skill' | 'victory' | 'defeat';

export interface CombatStats {
  atk: number;
  maxWallHp: number;
  /** Already clamped to <= 0.90 */
  critRate: number;
  /** Base 1.5 + bonuses */
  critDmg: number;
  /** Already clamped to <= 0.60 */
  cdr: number;
  gunFireRateMult: number;
  /** Starting extra volley projectiles (gems/skin); does NOT reduce gunMult */
  gunStartVolley: number;
  /** Starting maxHits (1 + gems/skin) */
  gunStartMaxHits: number;
  elementDmg: Readonly<Record<ElementType, number>>;
  bossDmgBonus: number;
  closeRangeDmgBonus: number;
  fullHpDmgBonus: number;
  debuffDmgBonus: number;
  wallImmuneHits: number;
  killHealWall: number;
  waveHealPct: number;
  statusDurBonus: number;
  executeChance: number;
  teleportChance: number;
  expBonus: number;
  /** Main gun range bonus percentage (from weapon-only gun_range_pct gem) */
  gunRangeBonusPct: number;
  /** Active skill trigger zone expansion in logical units (from boots-only trigger_zone_expand, <= 110) */
  skillTriggerExpandPx: number;
  /** Wall melee electric reflect multiplier of ATK */
  wallReflectMult: number;
  startingSkillId: ActiveSkillId | null;
  equippedSkinId: GunSkinId;
  equippedCoreId: CoreId | null;
}

export interface BattleConfig {
  mode: BattleMode;
  stageId: number;
  seed: number;
  stats: CombatStats;
}

export interface RunSummary {
  mode: BattleMode;
  stageId: number;
  victory: boolean;
  stars: number;
  wavesCleared: number;
  kills: number;
  peakDps: number;
  wallHpRatio: number;
  wallHpLostTotal: number;
  synergiesTriggered: number;
  synergyIds: readonly SynergyId[];
  bossKilled: boolean;
  levelReached: number;
  durationSec: number;
  damageBySource: Readonly<Record<string, number>>;
}

export interface SkillOffer {
  cardId: CardId;
  kind: 'active_skill' | 'skill_upgrade' | 'gun_upgrade' | 'synergy' | 'fallback';
  rarity: CardRarity;
  title: string;
  description: string;
  element?: ElementType;
  currentStacks: number;
  /** null means unlimited (fallback cards) */
  maxStacks: number | null;
  parentSkillId?: ActiveSkillId;
  prereqLabels?: readonly string[];
  tier?: 1 | 2 | 3;
  exclusiveWithLabel?: string;
  unlocksBranchLabel?: string;
}

export interface EnemySnapshot {
  id: number;
  kind: EnemyKindId;
  x: number;
  y: number;
  vx: number;
  vy: number;
  radius: number;
  hp: number;
  maxHp: number;
  shieldHp: number;
  maxShieldHp: number;
  flying: boolean;
  isBoss: boolean;
  isElite: boolean;
  isSummoned: boolean;
  burnRemaining: number;
  freezeRemaining: number;
  shockRemaining: number;
  slowRemaining: number;
  stunRemaining: number;
  animPhase: number;
}

export type ProjectileKind =
  | 'bullet'
  | 'bullet_split'
  | 'wind_blade'
  | 'thermobaric'
  | 'dry_ice'
  | 'drone_bomb'
  | 'napalm_bomb'
  | 'cryo_bomb'
  | 'enemy_spit'
  | 'enemy_volt';

export interface ProjectileSnapshot {
  id: number;
  kind: ProjectileKind;
  element: ElementType;
  x: number;
  y: number;
  vx: number;
  vy: number;
  angle: number;
  radius: number;
  fromEnemy: boolean;
  skinId?: GunSkinId;
  /** Parabolic loft height above ground for rendering offset & scale */
  arcHeight?: number;
  targetX?: number;
  targetY?: number;
  /** 0..1 flight progress driving ground telegraph ring contraction */
  flightProgress?: number;
  /** Dry-ice boomerang apex hover flash marker */
  boomerangHover?: boolean;
}

export type HazardKind =
  | 'cyclone'
  | 'fire_tornado'
  | 'blizzard_vortex'
  | 'fire_zone'
  | 'scorched_trail'
  | 'cryo_mist'
  | 'ball_lightning'
  | 'beam_ray'
  | 'orbital_laser'
  | 'armored_car'
  | 'doomsday_tank'
  | 'drone'
  | 'frost_beacon'
  | 'electric_grid'
  | 'emp_telegraph'
  | 'arc_orb';

export type VehiclePhase = 'roll_out' | 'plowing' | 'brake_slam' | 'retreat';

export interface HazardSnapshot {
  id: number;
  kind: HazardKind;
  element: ElementType;
  x: number;
  y: number;
  x2?: number;
  y2?: number;
  vx?: number;
  vy?: number;
  radius: number;
  width?: number;
  angle?: number;
  remainingSec: number;
  durationSec: number;
  /** Beam focus heating stage (0..3) */
  focusHeat?: 0 | 1 | 2 | 3;
  /** Armored car / flagship tank state machine phase */
  vehiclePhase?: VehiclePhase;
  /** Armored car pushed-unit weight driving spark & dust density */
  pushedCount?: number;
}

export interface ActiveSkillState {
  skillId: ActiveSkillId;
  rank: number;
  cooldownRemaining: number;
  cooldownTotal: number;
  /** True when off cooldown but waiting for an enemy to cross effectiveTriggerY (e.g. armored_car) */
  standby?: boolean;
  effectiveTriggerY: number;
}

export interface BossHudSnapshot {
  id: number;
  kind: BossId;
  name: string;
  hp: number;
  maxHp: number;
  shieldHp: number;
  maxShieldHp: number;
}

export interface BattleSnapshot {
  tick: number;
  elapsedSec: number;
  mode: BattleMode;
  stageId: number;
  phase: BattlePhase;
  wallHp: number;
  maxWallHp: number;
  wallImmuneHitsLeft: number;
  wallInvulnSec: number;
  pulseAvailable: boolean;
  wave: number;
  totalWaves: number;
  wavesCleared: number;
  level: number;
  exp: number;
  expToNext: number;
  pendingLevelUps: number;
  rerollsLeft: number;
  offers: readonly SkillOffer[];
  turretAngle: number;
  turretSkinId: GunSkinId;
  equippedCoreId: CoreId | null;
  focusTargetId: number | null;
  focusTargetX: number;
  focusTargetY: number;
  focusRemainingSec: number;
  focusOutOfGunRange?: boolean;
  effectiveGunTriggerY: number;
  effectiveCarTriggerY: number | null;
  activeSkills: readonly ActiveSkillState[];
  pickedCards: Readonly<Record<string, number>>;
  synergiesTriggered: readonly SynergyId[];
  enemies: readonly EnemySnapshot[];
  projectiles: readonly ProjectileSnapshot[];
  hazards: readonly HazardSnapshot[];
  kills: number;
  currentDps: number;
  peakDps: number;
  damageBySource: Readonly<Record<string, number>>;
  wallHpLostTotal: number;
  bossActive: BossHudSnapshot | null;
  summary: RunSummary | null;
}

export type BattleEvent =
  | {
      type: 'gun_fire';
      x: number;
      y: number;
      angle: number;
      element: ElementType;
      skinId: GunSkinId;
      barrage?: boolean;
    }
  | {
      type: 'skill_cast';
      skillId: ActiveSkillId;
      x: number;
      y: number;
      targetX?: number;
      targetY?: number;
      synergyVariant?: SynergyId;
    }
  | {
      type: 'enemy_hit';
      enemyId: number;
      x: number;
      y: number;
      amount: number;
      element: ElementType;
      crit: boolean;
      dot?: boolean;
      execute?: boolean;
      teleport?: boolean;
      blocked?: boolean;
      immune?: boolean;
      source: string;
    }
  | {
      type: 'enemy_killed';
      enemyId: number;
      kind: EnemyKindId;
      x: number;
      y: number;
      element: ElementType;
      wasFrozen: boolean;
      isBoss: boolean;
    }
  | {
      type: 'explosion';
      x: number;
      y: number;
      radius: number;
      element: ElementType;
      big?: boolean;
    }
  | {
      type: 'chain_arc';
      x1: number;
      y1: number;
      x2: number;
      y2: number;
      element: 'electric' | 'energy';
    }
  | {
      type: 'wall_hit';
      damage: number;
      blocked: boolean;
      reflected: boolean;
      x: number;
      wallHpRatio: number;
    }
  | { type: 'wall_heal'; amount: number }
  | { type: 'emergency_pulse'; wallHpRestored: number }
  | { type: 'boss_spawn'; bossId: BossId; name: string }
  | { type: 'wave_start'; wave: number; totalWaves: number; isBossWave: boolean }
  | { type: 'level_up'; level: number }
  | { type: 'synergy_unlocked'; synergyId: SynergyId; title: string }
  | { type: 'battle_end'; victory: boolean; summary: RunSummary };

export type BattleAction =
  | { type: 'pick_card'; cardId: CardId }
  | { type: 'reroll_offers' }
  | { type: 'focus_point'; x: number; y: number }
  | { type: 'clear_focus' };

export interface BattleEngine {
  readonly config: BattleConfig;
  step(): readonly BattleEvent[];
  dispatch(action: BattleAction): readonly BattleEvent[];
  getSnapshot(): BattleSnapshot;
  getSummary(): RunSummary;
}
