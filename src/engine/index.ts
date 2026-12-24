export { createRng, nextFloat, nextInt } from './rng';
export type { RngState } from './rng';

export const ENGINE_FIXED_DT_MS = 1000 / 60;
export const ENGINE_VERSION = '0.1.0';

export type BattleMode = 'campaign' | 'endless';

export interface RunSummary {
  mode: BattleMode;
  stageId: number;
  victory: boolean;
  wavesCleared: number;
  kills: number;
  peakDps: number;
  wallHpRatio: number;
  synergiesTriggered: number;
  durationSec: number;
}
