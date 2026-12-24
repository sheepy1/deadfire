/**
 * Single source of truth for Deadfire v0.3.1 battlefield depth zones,
 * kinematics constants, and pure range/triggerY calculation helpers.
 *
 * Pure TypeScript only — zero DOM/Node/clock/RNG dependencies.
 */

export const ENTRANCE_STRIDE = {
  /** Monster entrance fast-stride stops once enemy.y >= 140 */
  endY: 140,
  /** Normal & elite entrance speed multiplier while y < 140 */
  normalSpeedMult: 1.45,
  /** Chapter boss entrance speed multiplier while y < 140 */
  bossSpeedMult: 1.8,
  /** Stage Wave 1 vanguard monster count spawned directly in visible upper lane */
  vanguardCount: 2,
  /** Wave 1 vanguard spawn Y lower bound (clears top HUD) */
  vanguardMinY: 120,
  /** Wave 1 vanguard spawn Y upper bound */
  vanguardMaxY: 134,
} as const;

export const COMBAT_ZONES = {
  // Core logical arena coordinates (spec.md / 01 §2)
  ARENA_WIDTH: 540,
  ARENA_HEIGHT: 960,
  WALL_Y: 770,
  TURRET_X: 270,
  TURRET_Y: 818,

  // Six-band battlefield depth boundaries (01 §2.1)
  /** Z0 bottom edge: actual top HUD + exp bar occlusion boundary */
  HUD_SAFE_TOP_Y: 95,
  /** Hard lower-Y clip for projectile hits, beam endpoints, and damage resolution */
  PROJECTILE_HIT_MIN_Y: 100,
  /** Hard lower-Y clamp for regular knockback (never push mobs back into Z0 HUD) */
  KNOCKBACK_MIN_Y: 105,
  /** Global furthest Y allowed for any weapon/skill target lock even after range expansion */
  GLOBAL_MIN_TRIGGER_Y: 110,
  /** Entrance stride end line; Boss/summoner special timers also start at y >= 140 */
  ENTRANCE_STRIDE_END_Y: 140,
  /** Z2 long-range sniper band top edge */
  SNIPER_ZONE_TOP_Y: 155,
  /** Z3 main gun base firing line (510 px from wall) */
  GUN_BASE_TRIGGER_Y: 260,
  /** Main gun base range distance from WALL_Y (770 - 260) */
  GUN_BASE_RANGE_PX: 510,
  /** Main gun max total bonus range (260 - 110) */
  GUN_MAX_BONUS_RANGE_PX: 150,
  /** Per-stack range extension percentage for gun_range card (+12% per stack) */
  GUN_RANGE_CARD_PCT_PER_STACK: 0.12,
  /** Spitter stop/fire line (inside Z3; zero dead-zone coverage) */
  SPITTER_STOP_Y: 340,
  /** Armored car furthest allowed triggerY even with car_patrol + boots gem + bastion core */
  CAR_MIN_TRIGGER_Y: 260,
  /** Armored car Boss early-alert trigger line */
  CAR_BOSS_TRIGGER_Y: 380,
  /** Close-range gem distance from wall (WALL_Y - 320 = 450) */
  CLOSE_RANGE_PX: 320,
  /** Close-range gem threshold Y coordinate */
  CLOSE_RANGE_Y: 450,
  /** Z4 armored car base ground alert line (340 px from wall; rolled back 460->430 per 04 §4 idleRatio > 60%) */
  CAR_BASE_TRIGGER_Y: 430,
  /** car_patrol trigger relaxation per stack (+120 px -> 1 stack covers spitter@340) */
  CAR_PATROL_BONUS_PX: 120,
  /** core_bastion passive armored car alert line bonus (+40 px -> 390) */
  CORE_BASTION_TRIGGER_BONUS_PX: 40,
  /** Stage 20 lava_orb auto top-priority intercept line (alias for 01 §2.1) */
  LAVA_ORB_INTERCEPT_Y: 480,
  /** Stage 20 lava_orb auto top-priority intercept line (alias for README §5) */
  LAVA_ORB_AUTO_INTERCEPT_Y: 480,
  /** Lava orb critical override line (overrides non-orb manual focus) */
  LAVA_ORB_CRITICAL_Y: 540,
  /** Z5 wall-critical danger zone top edge */
  DANGER_ZONE_TOP_Y: 620,
  /** Bomber death wall-explosion line (WALL_Y - 65) */
  BOMBER_EXPLODE_Y: 705,

  // Skill kinematics & build constants (README §5 / 02 §3)
  CAR_PLOW_SPEED_PX_S: 190,
  CAR_PLOW_MIN_SPEED_PX_S: 123.5,
  CAR_BRAKE_Y: 180,
  CYCLONE_HUNT_SPEED_PX_S: 68,
  CYCLONE_HOLD_SPEED_PX_S: 24,
  BEAM_MAX_DIST: 780,
  MAX_ACTIVE_SKILL_SLOTS: 4,
  CORE_AFFINITY_WEIGHT_MULT: 1.45,
  MAX_SKILL_TRIGGER_EXPAND_PX: 110,
  MAX_ACTIVE_ORBS: 10,

  ENTRANCE_STRIDE,
} as const;

/**
 * Unified pure triggerY calculation (01 §3.2).
 * Clamps result to >= minAllowedY (defaults to GLOBAL_MIN_TRIGGER_Y = 110).
 */
export function computeEffectiveTriggerY(
  baseTriggerY: number,
  bonusRangePx: number,
  minAllowedY: number = COMBAT_ZONES.GLOBAL_MIN_TRIGGER_Y,
): number {
  return Math.max(minAllowedY, Math.round(baseTriggerY - Math.max(0, bonusRangePx)));
}

/**
 * Main gun total range bonus in logical units (01 §3.2):
 * gunRangeBonusPx = min(150, round(510 * (gunRangeCardPct + gemGunRangePct)))
 */
export function computeGunRangeBonusPx(
  gunRangeCardStacks: number,
  gemGunRangeBonusPct: number,
): number {
  const cardPct = Math.max(0, gunRangeCardStacks) * COMBAT_ZONES.GUN_RANGE_CARD_PCT_PER_STACK;
  const gemPct = Math.max(0, gemGunRangeBonusPct);
  return Math.min(
    COMBAT_ZONES.GUN_MAX_BONUS_RANGE_PX,
    Math.round(COMBAT_ZONES.GUN_BASE_RANGE_PX * (cardPct + gemPct)),
  );
}

/**
 * Main gun effective trigger Y coordinate (base 260, hard floor 110).
 */
export function computeGunTriggerY(
  gunRangeCardStacks: number,
  gemGunRangeBonusPct: number,
): number {
  const bonusPx = computeGunRangeBonusPx(gunRangeCardStacks, gemGunRangeBonusPct);
  return computeEffectiveTriggerY(
    COMBAT_ZONES.GUN_BASE_TRIGGER_Y,
    bonusPx,
    COMBAT_ZONES.GLOBAL_MIN_TRIGGER_Y,
  );
}

/**
 * Generic active skill effective trigger Y coordinate (01 §3.2).
 * Clamps boots gem trigger_zone_expand to <= 110 and final Y to >= minAllowedY.
 */
export function computeSkillTriggerY(
  baseTriggerY: number,
  skillTriggerExpandPx: number,
  minAllowedY: number = COMBAT_ZONES.GLOBAL_MIN_TRIGGER_Y,
  extraBonusPx = 0,
): number {
  const clampedGemExpand = Math.min(
    COMBAT_ZONES.MAX_SKILL_TRIGGER_EXPAND_PX,
    Math.max(0, skillTriggerExpandPx),
  );
  const totalBonus = clampedGemExpand + Math.max(0, extraBonusPx);
  return computeEffectiveTriggerY(baseTriggerY, totalBonus, minAllowedY);
}

export interface CarTriggerOptions {
  isBoss?: boolean;
  patrolStacks?: number;
  hasCoreBastion?: boolean;
  skillTriggerExpandPx?: number;
}

/**
 * Armored car effective alert trigger Y coordinate (01 §3.2 / 02 §3.6 / 04 §4).
 * - Base ground: 430; Base Boss: 380
 * - car_patrol: +120 per stack; core_bastion: +40; boots gem: <= 110
 * - Hard floor: CAR_MIN_TRIGGER_Y = 260
 */
export function computeCarTriggerY(options: CarTriggerOptions = {}): number {
  const baseTriggerY = options.isBoss
    ? COMBAT_ZONES.CAR_BOSS_TRIGGER_Y
    : COMBAT_ZONES.CAR_BASE_TRIGGER_Y;
  const extraBonusPx =
    Math.max(0, options.patrolStacks ?? 0) * COMBAT_ZONES.CAR_PATROL_BONUS_PX +
    (options.hasCoreBastion ? COMBAT_ZONES.CORE_BASTION_TRIGGER_BONUS_PX : 0);
  return computeSkillTriggerY(
    baseTriggerY,
    options.skillTriggerExpandPx ?? 0,
    COMBAT_ZONES.CAR_MIN_TRIGGER_Y,
    extraBonusPx,
  );
}
