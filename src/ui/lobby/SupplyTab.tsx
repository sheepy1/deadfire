import { useEffect, useRef, useState } from 'react';
import {
  CHEST_CONFIGS,
  EQUIP_SLOT_MAP,
  GEM_RARITY_MAP,
  RADIANT_DIAMOND_SINGLE,
  RADIANT_DIAMOND_TEN,
  RADIANT_MYTHIC_PITY,
} from '../../data';
import {
  MAX_GEM_INVENTORY,
  type OpenChestOutcomeData,
  type PlayerProfile,
} from '../../meta';
import type { MetaCommand, MetaDispatchResult } from '../../platform/metaGateway';
import { formatAffixValue, formatNumber, getAffixLabel, isT0Affix, type UiSoundKind } from './format';

export interface SupplyTabProps {
  profile: PlayerProfile;
  busy: boolean;
  onDispatch: (cmd: MetaCommand) => Promise<MetaDispatchResult>;
  onFeedback: (msg: string, tone?: 'info' | 'ok' | 'warn') => void;
  onPlayUiSound?: (kind: UiSoundKind) => void;
}

interface RevealState {
  chestName: string;
  shaking: boolean;
  data: OpenChestOutcomeData;
  gotMythic: boolean;
}

export function SupplyTab({
  profile,
  busy,
  onDispatch,
  onFeedback,
  onPlayUiSound,
}: SupplyTabProps) {
  const [reveal, setReveal] = useState<RevealState | null>(null);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (timerRef.current) clearTimeout(timerRef.current);
    };
  }, []);

  const invFullForSingle = profile.gems.length + 1 > MAX_GEM_INVENTORY;
  const invFullForTen = profile.gems.length > 230 || profile.gems.length + 10 > MAX_GEM_INVENTORY;
  const radiantPity = profile.stats.radiantPityCounter;
  const pityRemain = Math.max(1, RADIANT_MYTHIC_PITY - radiantPity);
  const pityPct = Math.min(100, Math.round((radiantPity / RADIANT_MYTHIC_PITY) * 100));

  const handleOpenChest = async (
    chest: 'normal' | 'radiant',
    count: 1 | 10,
    payWithDiamond: boolean,
  ) => {
    const res = await onDispatch({
      type: 'open_chest',
      chest,
      count,
      payWithDiamond,
    });
    if (!res.ok || !res.data) return;

    const data = res.data as OpenChestOutcomeData;
    const gotMythic = data.gems.some((g) => g.rarity === 'mythic');
    const gotLegendary = data.gems.some((g) => g.rarity === 'legendary');

    onPlayUiSound?.(gotMythic ? 'chest_red' : gotLegendary ? 'chest_gold' : 'chest_open');

    if (timerRef.current) clearTimeout(timerRef.current);
    setReveal({
      chestName: CHEST_CONFIGS[chest].name,
      shaking: count === 10,
      data,
      gotMythic,
    });

    if (count === 10) {
      timerRef.current = setTimeout(() => {
        setReveal((prev) => (prev ? { ...prev, shaking: false } : null));
      }, 280);
    }

    if (gotMythic) {
      onFeedback('红光出货！恭喜获得神话（红色）宝石！', 'ok');
    }
  };

  return (
    <>
      {invFullForTen && (
        <div className="df-card" style={{ borderColor: 'rgba(244, 63, 94, 0.55)' }}>
          <div style={{ fontSize: 12, fontWeight: 700, color: '#fda4af' }}>
            宝石背包当前 {profile.gems.length} / {MAX_GEM_INVENTORY}，超过 230 颗禁止十连开箱，请先前往「宝石」页一键合成或分解。
          </div>
        </div>
      )}

      {/* Normal Chest */}
      <div className="df-card">
        <div className="df-card-header">
          <div>
            <h3 className="df-section-title">📦 {CHEST_CONFIGS.normal.name}</h3>
            <div className="df-muted">
              绿 58% · 蓝 30% · 紫 10.5% · 橙 1.5% ｜ 十连必出紫及以上
            </div>
          </div>
          <span className="df-pill">钥匙 {profile.currencies.normalKeys}</span>
        </div>

        <div className="df-muted">
          每抽固定附赠：图纸 ×{CHEST_CONFIGS.normal.bonusBlueprintsPerPull} + 金币 ×
          {CHEST_CONFIGS.normal.bonusGoldPerPull}
        </div>

        <div className="df-pull-grid">
          <button
            type="button"
            className="df-btn df-btn--cyan"
            disabled={busy || invFullForSingle || profile.currencies.normalKeys < 1}
            onClick={() => void handleOpenChest('normal', 1, false)}
          >
            单抽 · 1 钥匙
          </button>
          <button
            type="button"
            className="df-btn df-btn--gold"
            disabled={busy || invFullForTen || profile.currencies.normalKeys < 10}
            onClick={() => void handleOpenChest('normal', 10, false)}
          >
            十连 · 10 钥匙
          </button>
        </div>
      </div>

      {/* Radiant Chest */}
      <div className="df-card df-chest-card--radiant">
        <div className="df-card-header">
          <div>
            <h3 className="df-section-title">✨ {CHEST_CONFIGS.radiant.name}</h3>
            <div className="df-muted">
              蓝 42% · 紫 43% · 橙 12.5% · 红 2.5% ｜ 十连必出橙及以上
            </div>
          </div>
          <span className="df-pill df-pill--t0">璀璨钥匙 {profile.currencies.radiantKeys}</span>
        </div>

        <div className="df-muted">
          每抽固定附赠：图纸 ×{CHEST_CONFIGS.radiant.bonusBlueprintsPerPull} + 金币 ×
          {CHEST_CONFIGS.radiant.bonusGoldPerPull}
        </div>

        {/* 40-pull Mythic Pity Bar */}
        <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
          <div className="df-card-header">
            <span className="df-muted">神话红宝石保底进度</span>
            <span style={{ fontSize: 11, fontWeight: 800, color: '#fda4af' }}>
              {radiantPity} / {RADIANT_MYTHIC_PITY}（再抽 {pityRemain} 次必出红）
            </span>
          </div>
          <div className="df-progress-track">
            <div className="df-progress-fill df-progress-fill--red" style={{ width: `${pityPct}%` }} />
          </div>
        </div>

        <div className="df-pull-grid">
          <button
            type="button"
            className="df-btn df-btn--purple"
            disabled={busy || invFullForSingle || profile.currencies.radiantKeys < 1}
            onClick={() => void handleOpenChest('radiant', 1, false)}
          >
            钥匙单抽 · 1 璀璨
          </button>
          <button
            type="button"
            className="df-btn df-btn--gold"
            disabled={busy || invFullForTen || profile.currencies.radiantKeys < 10}
            onClick={() => void handleOpenChest('radiant', 10, false)}
          >
            钥匙十连 · 10 璀璨
          </button>
          <button
            type="button"
            className="df-btn df-btn--cyan"
            disabled={
              busy || invFullForSingle || profile.currencies.diamond < RADIANT_DIAMOND_SINGLE
            }
            onClick={() => void handleOpenChest('radiant', 1, true)}
          >
            钻石单抽 · {RADIANT_DIAMOND_SINGLE} 钻
          </button>
          <button
            type="button"
            className="df-btn df-btn--fire"
            style={{ padding: '8px 10px', fontSize: 12 }}
            disabled={busy || invFullForTen || profile.currencies.diamond < RADIANT_DIAMOND_TEN}
            onClick={() => void handleOpenChest('radiant', 10, true)}
          >
            钻石十连 · {RADIANT_DIAMOND_TEN} 钻
          </button>
        </div>
      </div>

      {/* Reveal Modal */}
      {reveal && (
        <div
          className="df-modal-backdrop"
          role="dialog"
          aria-modal="true"
          aria-label="军需开箱揭晓"
          onClick={() => !reveal.shaking && setReveal(null)}
        >
          <div className="df-modal" onClick={(e) => e.stopPropagation()}>
            <div className="df-card-header">
              <h3 className="df-section-title">
                {reveal.gotMythic ? '🔥 红光爆出 · ' : '🎉 '}
                {reveal.chestName}揭晓
              </h3>
              {!reveal.shaking && (
                <button
                  type="button"
                  className="df-mini-btn"
                  onClick={() => setReveal(null)}
                >
                  收下
                </button>
              )}
            </div>

            {reveal.shaking ? (
              <div className="df-chest-shaking">
                <div style={{ fontSize: 44 }}>🎁</div>
                <div style={{ fontSize: 14, fontWeight: 800, color: '#facc15', marginTop: 8 }}>
                  军需补给空投开启中…
                </div>
              </div>
            ) : (
              <>
                <div className="df-muted">
                  固定附赠：金币 +{formatNumber(reveal.data.bonusGold)} · 图纸 +
                  {reveal.data.bonusBlueprints}
                </div>

                <div className="df-reveal-grid">
                  {reveal.data.gems.map((gem, idx) => {
                    const rDef = GEM_RARITY_MAP[gem.rarity];
                    const cls =
                      gem.rarity === 'mythic'
                        ? 'df-reveal-item--mythic'
                        : gem.rarity === 'legendary'
                          ? 'df-reveal-item--legendary'
                          : '';
                    return (
                      <div
                        key={gem.uid}
                        className={`df-reveal-item ${cls}`}
                        style={{
                          borderColor: rDef.color,
                          animationDelay: `${idx * 45}ms`,
                        }}
                      >
                        <div className="df-gem-head">
                          <span style={{ fontSize: 11, fontWeight: 800, color: rDef.color }}>
                            {rDef.label} · {EQUIP_SLOT_MAP[gem.slot].name}
                          </span>
                          {isT0Affix(gem.affixId) && (
                            <span className="df-pill df-pill--t0">★T0</span>
                          )}
                        </div>
                        <div style={{ fontSize: 12, fontWeight: 700, marginTop: 4 }}>
                          {getAffixLabel(gem.affixId)}{' '}
                          <span style={{ color: '#facc15' }}>
                            {formatAffixValue(gem.affixId, gem.value)}
                          </span>
                        </div>
                      </div>
                    );
                  })}
                </div>

                <button
                  type="button"
                  className="df-btn df-btn--gold"
                  onClick={() => setReveal(null)}
                >
                  确认收入背包
                </button>
              </>
            )}
          </div>
        </div>
      )}
    </>
  );
}
