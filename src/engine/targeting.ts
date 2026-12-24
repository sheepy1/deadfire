import { COMBAT_ZONES, type EnemyKindId, type TargetMode } from '../data';
import type { SpatialGrid } from './spatialGrid';

export interface TargetableEnemy {
  readonly id: number;
  readonly kind: EnemyKindId;
  readonly x: number;
  readonly y: number;
  readonly hp: number;
  readonly shieldHp: number;
  readonly flying: boolean;
  readonly isBoss: boolean;
  readonly isElite: boolean;
  readonly isRanged: boolean;
  readonly dead: boolean;
}

export interface TargetingRequest {
  readonly mode: TargetMode;
  readonly canHitAir: boolean;
  readonly effectiveTriggerY: number;
  /** Optional earlier triggerY for Bosses in breach_defense (default 380 -> clamped >= 260) */
  readonly effectiveBossTriggerY?: number;
  readonly focusTargetId: number | null;
  readonly focusActive: boolean;
  /** Enable regular lava_orb >= 480 auto-intercept (true for gun/drone/dry_ice/beam/emp) */
  readonly enableLavaOrbAutoIntercept?: boolean;
  /** Optional enemy ID to exclude (e.g. secondary sub-beam or secondary cyclone cluster) */
  readonly excludeEnemyId?: number;
}

export interface TargetSelection<T extends TargetableEnemy> {
  readonly target: T;
  readonly x: number;
  readonly y: number;
}

export interface ClippedSegment {
  readonly x1: number;
  readonly y1: number;
  readonly x2: number;
  readonly y2: number;
}

export interface ClippedBeamEndpoint {
  readonly x2: number;
  readonly y2: number;
  readonly dist: number;
}

const DENSEST_CLUSTER_RADIUS = 105;
const DENSEST_CLUSTER_RADIUS_SQ = DENSEST_CLUSTER_RADIUS * DENSEST_CLUSTER_RADIUS;
const FOCUS_DENSITY_BONUS = 550;

/**
 * Exact collinear clip of a 2D segment to y >= minY (default PROJECTILE_HIT_MIN_Y = 100).
 * Returns null if the entire segment lies above minY.
 */
export function clipSegmentToMinY(
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  minY: number = COMBAT_ZONES.PROJECTILE_HIT_MIN_Y,
): ClippedSegment | null {
  if (y1 < minY && y2 < minY) return null;
  if (y1 >= minY && y2 >= minY) {
    return { x1, y1, x2, y2 };
  }
  const dy = y2 - y1;
  if (Math.abs(dy) < 1e-9) return null;
  const t = (minY - y1) / dy;
  const ix = x1 + t * (x2 - x1);
  if (y1 >= minY) {
    return { x1, y1, x2: ix, y2: minY };
  }
  return { x1: ix, y1: minY, x2, y2 };
}

/**
 * Exact collinear parametric beam endpoint clipping (02 §3.4):
 * Guarantees y2 >= 100 (PROJECTILE_HIT_MIN_Y), x2 in [0, ARENA_WIDTH], and dist <= maxDist (780)
 * without ever bending the beam angle.
 */
export function computeClippedBeamEndpoint(
  originX: number,
  originY: number,
  theta: number,
  desiredDist: number,
  maxDist: number = COMBAT_ZONES.BEAM_MAX_DIST,
): ClippedBeamEndpoint {
  const sinT = Math.sin(theta);
  const cosT = Math.cos(theta);
  const yClipDist =
    sinT < -1e-4 ? (COMBAT_ZONES.PROJECTILE_HIT_MIN_Y - originY) / sinT : maxDist;
  const xClipDist =
    cosT < -1e-4
      ? (0 - originX) / cosT
      : cosT > 1e-4
        ? (COMBAT_ZONES.ARENA_WIDTH - originX) / cosT
        : maxDist;
  const clipDist = Math.max(0, Math.min(maxDist, yClipDist, xClipDist));
  const endDist = Math.max(0, Math.min(desiredDist, clipDist));
  return {
    x2: originX + cosT * endDist,
    y2: originY + sinT * endDist,
    dist: endDist,
  };
}

function isEnemyEligibleForRequest(e: TargetableEnemy, req: TargetingRequest): boolean {
  if (e.dead) return false;
  if (!req.canHitAir && e.flying) return false;
  if (req.excludeEnemyId !== undefined && e.id === req.excludeEnemyId) return false;
  const minY =
    req.mode === 'breach_defense' && e.isBoss && req.effectiveBossTriggerY !== undefined
      ? Math.max(COMBAT_ZONES.GLOBAL_MIN_TRIGGER_Y, req.effectiveBossTriggerY)
      : Math.max(COMBAT_ZONES.GLOBAL_MIN_TRIGGER_Y, req.effectiveTriggerY);
  return e.y >= minY;
}

/**
 * Unified 5-step targeting pre-filter pipeline supporting all 6 v0.3.1 TargetModes (01 §3.1):
 * 1. Legality & no-fire zone filtering (y >= max(110, effectiveTriggerY), air/ground check)
 * 2. Critical lava_orb override (y >= 540 overrides even non-orb manual focus for closest_wall & anti_air_priority)
 * 3. Manual focus target handling (direct return for point locks & breach_defense when legal; +550 boost for densest_cluster)
 * 4. Regular lava_orb auto-intercept (y >= 480 when canHitAir and no manual focus)
 * 5. Mode-specific scoring across all 6 modes (with zero-alloc SpatialGrid density scan for densest_cluster)
 */
export function selectTargetForMode<T extends TargetableEnemy>(
  enemies: readonly T[],
  grid: SpatialGrid,
  req: TargetingRequest,
): TargetSelection<T> | null {
  const n = enemies.length;
  if (n === 0) return null;

  let focusedEnemy: T | null = null;
  if (req.focusActive && req.focusTargetId !== null) {
    for (let i = 0; i < n; i++) {
      const e = enemies[i];
      if (!e.dead && e.id === req.focusTargetId) {
        if (isEnemyEligibleForRequest(e, req)) {
          focusedEnemy = e;
        }
        break;
      }
    }
  }

  // Step 2: Critical lava_orb >= 540 override (even over non-orb manual focus)
  if (
    req.canHitAir &&
    (req.mode === 'closest_wall' || req.mode === 'anti_air_priority')
  ) {
    const focusIsOrb = focusedEnemy !== null && focusedEnemy.kind === 'lava_orb';
    if (!focusIsOrb) {
      let bestCritOrb: T | null = null;
      for (let i = 0; i < n; i++) {
        const e = enemies[i];
        if (e.kind !== 'lava_orb' || e.y < COMBAT_ZONES.LAVA_ORB_CRITICAL_Y) continue;
        if (!isEnemyEligibleForRequest(e, req)) continue;
        if (!bestCritOrb || e.y > bestCritOrb.y) {
          bestCritOrb = e;
        }
      }
      if (bestCritOrb) {
        return { target: bestCritOrb, x: bestCritOrb.x, y: bestCritOrb.y };
      }
    }
  }

  // Step 3: Manual focus override (direct for point locks & legal breach_defense; +550 handled in densest_cluster)
  if (focusedEnemy !== null && req.mode !== 'densest_cluster') {
    return { target: focusedEnemy, x: focusedEnemy.x, y: focusedEnemy.y };
  }

  // Step 4: Regular lava_orb >= 480 auto-intercept (when no manual focus)
  if (
    req.canHitAir &&
    req.enableLavaOrbAutoIntercept !== false &&
    req.mode !== 'densest_cluster' &&
    req.mode !== 'breach_defense'
  ) {
    let bestOrb: T | null = null;
    for (let i = 0; i < n; i++) {
      const e = enemies[i];
      if (e.kind !== 'lava_orb' || e.y < COMBAT_ZONES.LAVA_ORB_INTERCEPT_Y) continue;
      if (!isEnemyEligibleForRequest(e, req)) continue;
      if (!bestOrb || e.y > bestOrb.y) {
        bestOrb = e;
      }
    }
    if (bestOrb) {
      return { target: bestOrb, x: bestOrb.x, y: bestOrb.y };
    }
  }

  // Step 5: Mode-specific scoring
  if (req.mode === 'densest_cluster') {
    let bestEnemy: T | null = null;
    let bestScore = -Infinity;
    let bestCx = 0;
    let bestCy = 0;

    for (let i = 0; i < n; i++) {
      const e = enemies[i];
      if (!isEnemyEligibleForRequest(e, req)) continue;

      let count = 0;
      let sumX = 0;
      let sumY = 0;
      grid.queryCircle(e.x, e.y, DENSEST_CLUSTER_RADIUS, (idx) => {
        const other = enemies[idx];
        if (!other || other.dead) return;
        if (!req.canHitAir && other.flying) return;
        if (other.y < COMBAT_ZONES.PROJECTILE_HIT_MIN_Y) return;
        const dx = other.x - e.x;
        const dy = other.y - e.y;
        if (dx * dx + dy * dy <= DENSEST_CLUSTER_RADIUS_SQ) {
          count += 1;
          sumX += other.x;
          sumY += other.y;
        }
      });

      const focusMatch = req.focusActive && req.focusTargetId === e.id;
      const score = count * 100 + e.y * 0.15 + (focusMatch ? FOCUS_DENSITY_BONUS : 0);
      if (score > bestScore) {
        bestScore = score;
        bestEnemy = e;
        if (count > 0) {
          bestCx = sumX / count;
          bestCy = sumY / count;
        } else {
          bestCx = e.x;
          bestCy = e.y;
        }
      }
    }

    return bestEnemy ? { target: bestEnemy, x: bestCx, y: bestCy } : null;
  }

  let best: T | null = null;
  let bestScore = -Infinity;

  for (let i = 0; i < n; i++) {
    const e = enemies[i];
    if (!isEnemyEligibleForRequest(e, req)) continue;

    let score: number;
    switch (req.mode) {
      case 'closest_wall':
        score = e.y;
        break;
      case 'farthest_threat':
        score =
          (e.isRanged ? 5000 : 0) +
          (e.kind === 'necro_summoner' ? 4000 : 0) +
          (e.flying ? 1500 : 0) +
          (COMBAT_ZONES.WALL_Y - e.y);
        break;
      case 'highest_hp':
        score = (e.isBoss ? 1e9 : 0) + (e.isElite ? 1e7 : 0) + e.hp + e.shieldHp;
        break;
      case 'anti_air_priority':
        score =
          (e.kind === 'lava_orb' ? 2e5 : 0) +
          (e.flying ? 1e5 : 0) +
          (e.isBoss || e.isElite ? 2e4 : 0) +
          e.hp * 0.01 +
          e.y;
        break;
      case 'breach_defense':
        score =
          e.y +
          (e.kind === 'bomber' ? 80 : 0) +
          (e.isBoss ? 60 : 0) +
          (e.kind === 'riot_shield' ? 25 : 0);
        break;
    }

    if (score > bestScore) {
      bestScore = score;
      best = e;
    }
  }

  return best ? { target: best, x: best.x, y: best.y } : null;
}
