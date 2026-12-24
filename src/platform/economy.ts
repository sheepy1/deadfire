import type { Currencies } from '../meta';

export type EconomySkuId =
  | 'supply_bundle_small'
  | 'radiant_key_10x'
  | 'wash_stone_pack'
  | 'monthly_pass';

export interface EconomyCatalogItem {
  skuId: EconomySkuId;
  title: string;
  description: string;
  mode: 'free_reward' | 'medeo_credits';
  /** Phase 2: Credits price when mode === 'medeo_credits' */
  creditsPrice?: number;
  grant: Partial<Currencies>;
}

export interface PurchaseResult {
  ok: boolean;
  grant?: Partial<Currencies>;
  reason?: string;
}

/**
 * Economy seam:
 * - Phase 1: FreeEconomyProvider (all chests/keys/diamonds earned via gameplay, 0 paywalls / 0 ads)
 * - Phase 2: MedeoCreditsEconomyProvider (connects to Market SKU / owns / buy via Medeo Credits)
 */
export interface EconomyProvider {
  readonly mode: 'free' | 'credits';
  listCatalog(): Promise<EconomyCatalogItem[]>;
  listOwnedEntitlements(): Promise<EconomySkuId[]>;
  purchase(skuId: EconomySkuId, idempotencyKey: string): Promise<PurchaseResult>;
}

export class FreeEconomyProvider implements EconomyProvider {
  readonly mode = 'free' as const;

  async listCatalog(): Promise<EconomyCatalogItem[]> {
    return [
      {
        skuId: 'radiant_key_10x',
        title: '战备补给（免费）',
        description: '一期无广爽玩版：全部补给钥匙、图纸与钻石均由关卡首通、无尽波次与成就免费产出。',
        mode: 'free_reward',
        grant: {},
      },
    ];
  }

  async listOwnedEntitlements(): Promise<EconomySkuId[]> {
    return [];
  }

  async purchase(_skuId: EconomySkuId, _idempotencyKey: string): Promise<PurchaseResult> {
    return { ok: false, reason: 'Phase 1 为爽玩无广版，未开启付费内购；所有养成资源均可通过玩法免费获取。' };
  }
}
