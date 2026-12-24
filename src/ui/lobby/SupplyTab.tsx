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
import {
  IconBlueprint,
  IconDiamond,
  IconFire,
  IconGem,
  IconGold,
  IconKey,
  IconSparkle,
  IconSupplyCrate,
} from './TacticalIcons';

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

      {/* Normal Tactical Supply Drop Pod */}
      <div className="df-card df-supply-pod df-supply-pod--normal">
        <div className="df-supply-pod-head">
          <div className="df-supply-pod-emblem df-supply-pod-emblem--normal">
            <IconSupplyCrate size={30} color="#7dd3fc" />
          </div>
          <div className="df-supply-pod-meta">
            <div className="df-card-header">
              <h3 className="df-section-title">{CHEST_CONFIGS.normal.name}</h3>
              <span className="df-pill df-inline-icon">
                <IconKey size={11} color="#cbd5e1" />
                <span>钥匙 {profile.currencies.normalKeys}</span>
              </span>
            </div>
            <div className="df-muted">
              绿 58% · 蓝 30% · 紫 10.5% · 橙 1.5% ｜ 十连必出紫及以上
            </div>
            <div className="df-supply-bonus-row">
              <span className="df-inline-icon">
                <IconBlueprint size={11} color="#93c5fd" />
                <span>图纸 ×{CHEST_CONFIGS.normal.bonusBlueprintsPerPull}</span>
              </span>
              <span className="df-inline-icon">
                <IconGold size={11} color="#fbbf24" />
                <span>金币 ×{CHEST_CONFIGS.normal.bonusGoldPerPull}</span>
              </span>
            </div>
          </div>
        </div>

        <div className="df-pull-grid">
          <button
            type="button"
            className="df-btn df-btn--cyan df-inline-icon"
            disabled={busy || invFullForSingle || profile.currencies.normalKeys < 1}
            onClick={() => void handleOpenChest('normal', 1, false)}
          >
            <IconKey size={13} color="#bae6fd" />
            <span>单抽 · 1 钥匙</span>
          </button>
          <button
            type="button"
            className="df-btn df-btn--gold df-inline-icon"
            disabled={busy || invFullForTen || profile.currencies.normalKeys < 10}
            onClick={() => void handleOpenChest('normal', 10, false)}
          >
            <IconKey size={13} color="#fef08a" />
            <span>十连 · 10 钥匙</span>
          </button>
        </div>
      </div>

      {/* Radiant Mythic Supply Drop Pod */}
      <div className="df-card df-supply-pod df-supply-pod--radiant df-chest-card--radiant">
        <div className="df-supply-pod-head">
          <div className="df-supply-pod-emblem df-supply-pod-emblem--radiant">
            <IconSupplyCrate size={30} color="#fde047" />
          </div>
          <div className="df-supply-pod-meta">
            <div className="df-card-header">
              <h3 className="df-section-title df-inline-icon" style={{ color: '#fef08a' }}>
                <IconSparkle size={15} color="#facc15" />
                <span>{CHEST_CONFIGS.radiant.name}</span>
              </h3>
              <span className="df-pill df-pill--t0 df-inline-icon">
                <IconKey size={11} color="#f472b6" />
                <span>璀璨 {profile.currencies.radiantKeys}</span>
              </span>
            </div>
            <div className="df-muted">
              蓝 42% · 紫 43% · 橙 12.5% · 红 2.5% ｜ 十连必出橙及以上
            </div>
            <div className="df-supply-bonus-row">
              <span className="df-inline-icon">
                <IconBlueprint size={11} color="#93c5fd" />
                <span>图纸 ×{CHEST_CONFIGS.radiant.bonusBlueprintsPerPull}</span>
              </span>
              <span className="df-inline-icon">
                <IconGold size={11} color="#fbbf24" />
                <span>金币 ×{CHEST_CONFIGS.radiant.bonusGoldPerPull}</span>
              </span>
            </div>
          </div>
        </div>

        {/* 40-pull Mythic Pity Bar */}
        <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
          <div className="df-card-header">
            <span className="df-muted">神话红宝石保底进度</span>
            <span style={{ fontSize: 11, fontWeight: 800, color: '#fda4af' }}>
              {radiantPity} / {RADIANT_MYTHIC_PITY}（再抽 {pityRemain} 次必出红）
            </span>
          </div>
          <div className="df-progress-track df-progress-track--luminous">
            <div className="df-progress-fill df-progress-fill--red" style={{ width: `${pityPct}%` }} />
          </div>
        </div>

        <div className="df-pull-grid">
          <button
            type="button"
            className="df-btn df-btn--purple df-inline-icon"
            disabled={busy || invFullForSingle || profile.currencies.radiantKeys < 1}
            onClick={() => void handleOpenChest('radiant', 1, false)}
          >
            <IconKey size={13} color="#f472b6" />
            <span>钥匙单抽 · 1</span>
          </button>
          <button
            type="button"
            className="df-btn df-btn--gold df-inline-icon"
            disabled={busy || invFullForTen || profile.currencies.radiantKeys < 10}
            onClick={() => void handleOpenChest('radiant', 10, false)}
          >
            <IconKey size={13} color="#facc15" />
            <span>钥匙十连 · 10</span>
          </button>
          <button
            type="button"
            className="df-btn df-btn--cyan df-inline-icon"
            disabled={
              busy || invFullForSingle || profile.currencies.diamond < RADIANT_DIAMOND_SINGLE
            }
            onClick={() => void handleOpenChest('radiant', 1, true)}
          >
            <IconDiamond size={13} color="#7dd3fc" />
            <span>钻石单抽 · {RADIANT_DIAMOND_SINGLE}</span>
          </button>
          <button
            type="button"
            className="df-btn df-btn--fire df-inline-icon"
            style={{ padding: '8px 10px', fontSize: 12 }}
            disabled={busy || invFullForTen || profile.currencies.diamond < RADIANT_DIAMOND_TEN}
            onClick={() => void handleOpenChest('radiant', 10, true)}
          >
            <IconDiamond size={13} color="#1a0b02" />
            <span>钻石十连 · {RADIANT_DIAMOND_TEN}</span>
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
              <h3 className="df-section-title df-inline-icon">
                {reveal.gotMythic ? (
                  <IconFire size={18} color="#f43f5e" />
                ) : (
                  <IconSparkle size={17} color="#facc15" />
                )}
                <span>
                  {reveal.gotMythic ? '红光爆出 · ' : ''}
                  {reveal.chestName}揭晓
                </span>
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
                <div className="df-chest-shake-orb">
                  <IconSupplyCrate size={48} color="#facc15" />
                </div>
                <div style={{ fontSize: 14, fontWeight: 900, color: '#fef08a', marginTop: 12 }}>
                  军需空投舱解锁中…
                </div>
              </div>
            ) : (
              <>
                <div className="df-supply-bonus-row">
                  <span className="df-muted">固定附赠：</span>
                  <span className="df-inline-icon" style={{ color: '#fbbf24', fontSize: 11, fontWeight: 800 }}>
                    <IconGold size={12} color="#fbbf24" />
                    <span>+{formatNumber(reveal.data.bonusGold)}</span>
                  </span>
                  <span className="df-inline-icon" style={{ color: '#93c5fd', fontSize: 11, fontWeight: 800 }}>
                    <IconBlueprint size={12} color="#93c5fd" />
                    <span>+{reveal.data.bonusBlueprints}</span>
                  </span>
                </div>

                <div className="df-reveal-grid">
                  {reveal.data.gems.map((gem, idx) => {
                    const rDef = GEM_RARITY_MAP[gem.rarity];
                    const t0 = isT0Affix(gem.affixId);
                    const cls =
                      gem.rarity === 'mythic'
                        ? 'df-reveal-item--mythic'
                        : gem.rarity === 'legendary'
                          ? 'df-reveal-item--legendary'
                          : gem.rarity === 'epic'
                            ? 'df-reveal-item--epic'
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
                        {t0 && <span className="df-t0-ribbon">★ 极品</span>}
                        <div className="df-gem-top-row">
                          <div
                            className="df-gem-totem"
                            style={{
                              borderColor: `${rDef.color}aa`,
                              boxShadow: `0 0 14px ${rDef.color}55`,
                            }}
                          >
                            <IconGem size={19} color={rDef.color} />
                          </div>
                          <div className="df-gem-meta">
                            <div className="df-gem-rarity-line" style={{ color: rDef.color }}>
                              {rDef.label} · {EQUIP_SLOT_MAP[gem.slot].name}
                            </div>
                            <div className="df-gem-affix-line">{getAffixLabel(gem.affixId)}</div>
                            <div className="df-gem-value-line">
                              {formatAffixValue(gem.affixId, gem.value)}
                            </div>
                          </div>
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
