import type { AchievementId, CoreId, EquipSlot, GemRarity, GunSkinId } from '../data';
import type { RunSummary } from '../engine/types';
import {
  applyBattleResult,
  decomposeGems,
  equipCore,
  equipGem,
  equipSkin,
  openChest,
  resolveGemWash,
  startGemWash,
  sweepStage,
  synthesizeGems,
  toggleGemLock,
  upgradeEquipment,
  upgradeWall,
  type MetaActionOutcome,
  type MetaReducerContext,
  type PlayerProfile,
} from '../meta';
import type { ProfileStore } from './store';

/**
 * Command gateway seam between UI and progression rules:
 * - Phase 1 (LocalMetaGateway): executes pure src/meta reducers in-browser and persists via ProfileStore.
 * - Phase 2 (ServerMetaGateway): POSTs { cmd, requestId } to Node API which runs the exact same
 *   src/meta reducers inside a Neon PostgreSQL transaction with server-side authoritative RNG.
 */
export type MetaCommand =
  | { type: 'upgrade_equipment'; slot: EquipSlot }
  | { type: 'upgrade_wall' }
  | { type: 'equip_gem'; slot: EquipSlot; socketIndex: number; gemUid: string | null }
  | { type: 'toggle_gem_lock'; gemUid: string }
  | { type: 'synthesize_gems'; slot: EquipSlot; rarity: GemRarity }
  | { type: 'decompose_gems'; gemUids: string[] }
  | { type: 'start_gem_wash'; gemUid: string }
  | { type: 'resolve_gem_wash'; accept: boolean }
  | { type: 'open_chest'; chest: 'normal' | 'radiant'; count: 1 | 10; payWithDiamond?: boolean }
  | { type: 'equip_core'; coreId: string | null }
  | { type: 'equip_skin'; skinId: string }
  | { type: 'sweep_stage'; stageId: number }
  | { type: 'apply_battle_result'; summary: RunSummary };

export interface MetaDispatchResult {
  ok: boolean;
  profile: PlayerProfile;
  reason?: string;
  data?: unknown;
  newAchievements?: readonly AchievementId[];
}

export interface MetaGateway {
  dispatch(
    subjectKey: string,
    current: PlayerProfile,
    cmd: MetaCommand,
    requestId: string,
  ): Promise<MetaDispatchResult>;
}

function hashSeed(input: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0) || 0x9e3779b9;
}

export class LocalMetaGateway implements MetaGateway {
  constructor(private readonly store: ProfileStore) {}

  async dispatch(
    subjectKey: string,
    current: PlayerProfile,
    cmd: MetaCommand,
    requestId: string,
  ): Promise<MetaDispatchResult> {
    const nowMs = Date.now();
    const utcDate = new Date(nowMs).toISOString().slice(0, 10);
    const ctx: MetaReducerContext = {
      nowMs,
      utcDate,
      rngSeed: hashSeed(`${requestId}:${nowMs}:${subjectKey}:${cmd.type}`),
    };

    const outcome = this.execute(current, cmd, ctx);
    if (!outcome.ok) {
      return {
        ok: false,
        profile: outcome.profile,
        reason: outcome.reason,
      };
    }

    await this.store.save(subjectKey, outcome.profile);
    return {
      ok: true,
      profile: outcome.profile,
      data: outcome.data,
      newAchievements: outcome.newAchievements,
    };
  }

  private execute(
    current: PlayerProfile,
    cmd: MetaCommand,
    ctx: MetaReducerContext,
  ): MetaActionOutcome<unknown> {
    switch (cmd.type) {
      case 'upgrade_equipment':
        return upgradeEquipment(current, cmd.slot, ctx.nowMs);
      case 'upgrade_wall':
        return upgradeWall(current, ctx.nowMs);
      case 'equip_gem':
        return equipGem(current, cmd.slot, cmd.socketIndex, cmd.gemUid, ctx.nowMs);
      case 'toggle_gem_lock':
        return toggleGemLock(current, cmd.gemUid, ctx.nowMs);
      case 'synthesize_gems':
        return synthesizeGems(current, cmd.slot, cmd.rarity, ctx);
      case 'decompose_gems':
        return decomposeGems(current, cmd.gemUids, ctx.nowMs);
      case 'start_gem_wash':
        return startGemWash(current, cmd.gemUid, ctx);
      case 'resolve_gem_wash':
        return resolveGemWash(current, cmd.accept, ctx.nowMs);
      case 'open_chest':
        return openChest(current, cmd.chest, cmd.count, Boolean(cmd.payWithDiamond), ctx);
      case 'equip_core':
        return equipCore(current, cmd.coreId as CoreId | null, ctx.nowMs);
      case 'equip_skin':
        return equipSkin(current, cmd.skinId as GunSkinId, ctx.nowMs);
      case 'sweep_stage':
        return sweepStage(current, cmd.stageId, ctx);
      case 'apply_battle_result':
        return applyBattleResult(current, cmd.summary, ctx);
    }
  }
}
