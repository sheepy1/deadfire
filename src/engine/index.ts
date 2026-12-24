export { createRng, nextFloat, nextInt } from './rng';
export type { RngState } from './rng';
export {
  SpatialGrid,
  SPATIAL_CELL_SIZE,
  SPATIAL_GRID_COLS,
  SPATIAL_GRID_ROWS,
  SPATIAL_GRID_CELLS,
  segmentCircleDistSq,
  segmentCircleHit,
} from './spatialGrid';
export type { SegmentCircleResult, SpatialEntityLike } from './spatialGrid';
export {
  resolveDamage,
  computeEffectiveCooldown,
  computeGunMult,
  computeBurnTickMult,
  BOSS_PROC_COMPENSATION_CRIT_DMG,
} from './damage';
export type { DamageContext, DamageResult } from './damage';
export {
  buildCandidatePool,
  drawSkillOffers,
  getSkillRank,
  hasOwnedGunElementSynergy,
  isSynergyEligible,
} from './offers';
export { createBattleEngine } from './battleEngine';
export * from './types';

export const ENGINE_FIXED_DT_MS = 1000 / 60;
export const ENGINE_VERSION = '0.2.0';
