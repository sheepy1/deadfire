import type { EquipSlot, GemRarity } from '../data';
import type { PlayerProfile } from '../meta';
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
  | { type: 'open_chest'; chest: 'normal' | 'radiant'; count: 1 | 10 }
  | { type: 'equip_core'; coreId: string | null }
  | { type: 'equip_skin'; skinId: string }
  | { type: 'sweep_stage'; stageId: number };

export interface MetaDispatchResult {
  ok: boolean;
  profile: PlayerProfile;
  reason?: string;
}

export interface MetaGateway {
  dispatch(subjectKey: string, current: PlayerProfile, cmd: MetaCommand, requestId: string): Promise<MetaDispatchResult>;
}

export class LocalMetaGateway implements MetaGateway {
  constructor(private readonly store: ProfileStore) {}

  async dispatch(
    subjectKey: string,
    current: PlayerProfile,
    _cmd: MetaCommand,
    _requestId: string,
  ): Promise<MetaDispatchResult> {
    // M3 wires concrete pure reducers from src/meta here before persisting via ProfileStore.
    await this.store.save(subjectKey, current);
    return { ok: false, profile: current, reason: 'not_implemented_in_m0' };
  }
}
