import { useCallback, useEffect, useRef, useState, type CSSProperties } from 'react';
import {
  CHEST_CONFIGS,
  EQUIP_SLOT_MAP,
  GEM_RARITY_MAP,
  RADIANT_DIAMOND_SINGLE,
  RADIANT_DIAMOND_TEN,
  RADIANT_MYTHIC_PITY,
  type GemRarity,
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

type RevealPhase = 'charging' | 'cascading' | 'done';

interface RevealState {
  chestName: string;
  phase: RevealPhase;
  skipped: boolean;
  data: OpenChestOutcomeData;
  highestRarity: GemRarity;
  mythicCount: number;
  legendaryCount: number;
  epicCount: number;
}

const CHARGE_DURATION_MS = 380;
const CARD_STAGGER_MS = 45;
const CARD_ANIM_SETTLE_MS = 420;

function getChargeCaption(rarity: GemRarity): string {
  switch (rarity) {
    case 'mythic':
      return '绯红鎏金感应 · 神话降临！';
    case 'legendary':
      return '炽橙光柱突破 · 传说出货！';
    case 'epic':
      return '炫紫星芒爆发 · 史诗觉醒！';
    case 'rare':
      return '蓝光脉冲解锁 · 补给空投抵达…';
    default:
      return '军需空投舱极速解锁中…';
  }
}

export function SupplyTab({
  profile,
  busy,
  onDispatch,
  onFeedback,
  onPlayUiSound,
}: SupplyTabProps) {
  const [reveal, setReveal] = useState<RevealState | null>(null);
  const chargeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const doneTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const clearRevealTimers = useCallback(() => {
    if (chargeTimerRef.current) {
      clearTimeout(chargeTimerRef.current);
      chargeTimerRef.current = null;
    }
    if (doneTimerRef.current) {
      clearTimeout(doneTimerRef.current);
      doneTimerRef.current = null;
    }
  }, []);

  useEffect(() => {
    return () => {
      clearRevealTimers();
    };
  }, [clearRevealTimers]);

  const handleSkipReveal = useCallback(() => {
    clearRevealTimers();
    setReveal((prev) => (prev ? { ...prev, phase: 'done', skipped: true } : null));
  }, [clearRevealTimers]);

  const handleCloseReveal = useCallback(() => {
    clearRevealTimers();
    setReveal(null);
  }, [clearRevealTimers]);

  const invFullForSingle = profile.gems.length + 1 > MAX_GEM_INVENTORY;
  const invFullForTen = profile.gems.length > 230 || profile.gems.length + 10 > MAX_GEM_INVENTORY;
  const radiantPity = profile.stats.radiantPityCounter;
  const pityRemain = Math.max(1, RADIANT_MYTHIC_PITY - radiantPity);
  const pityPct = Math.min(100, Math.round((radiantPity / RADIANT_MYTHIC_PITY) * 100));
  const radiantPityHot = radiantPity >= 30;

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
    let highestRarity: GemRarity = 'common';
    let mythicCount = 0;
    let legendaryCount = 0;
    let epicCount = 0;

    for (const gem of data.gems) {
      if (GEM_RARITY_MAP[gem.rarity].rank > GEM_RARITY_MAP[highestRarity].rank) {
        highestRarity = gem.rarity;
      }
      if (gem.rarity === 'mythic') mythicCount += 1;
      else if (gem.rarity === 'legendary') legendaryCount += 1;
      else if (gem.rarity === 'epic') epicCount += 1;
    }

    onPlayUiSound?.(
      mythicCount > 0 ? 'chest_red' : legendaryCount > 0 ? 'chest_gold' : 'chest_open',
    );

    clearRevealTimers();
    setReveal({
      chestName: CHEST_CONFIGS[chest].name,
      phase: 'charging',
      skipped: false,
      data,
      highestRarity,
      mythicCount,
      legendaryCount,
      epicCount,
    });

    chargeTimerRef.current = setTimeout(() => {
      chargeTimerRef.current = null;
      setReveal((prev) => (prev && prev.phase === 'charging' ? { ...prev, phase: 'cascading' } : prev));
      const cascadeDuration =
        Math.max(0, data.gems.length - 1) * CARD_STAGGER_MS + CARD_ANIM_SETTLE_MS;
      doneTimerRef.current = setTimeout(() => {
        doneTimerRef.current = null;
        setReveal((prev) => (prev && prev.phase === 'cascading' ? { ...prev, phase: 'done' } : prev));
      }, cascadeDuration);
    }, CHARGE_DURATION_MS);

    if (mythicCount > 0) {
      onFeedback(`神话降临！恭喜获得 ${mythicCount} 颗红色神话宝石！`, 'ok');
    } else if (legendaryCount > 0) {
      onFeedback(`传说出货！恭喜获得 ${legendaryCount} 颗橙色传说宝石！`, 'ok');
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
            <span
              className={radiantPityHot ? 'df-pity-hot-text' : undefined}
              style={{ fontSize: 11, fontWeight: 800, color: radiantPityHot ? '#fde047' : '#fda4af' }}
            >
              {radiantPity} / {RADIANT_MYTHIC_PITY}（再抽 {pityRemain} 次必出红）
            </span>
          </div>
          <div
            className={`df-progress-track df-progress-track--luminous ${
              radiantPityHot ? 'df-progress-track--pity-hot' : ''
            }`}
          >
            <div
              className={`df-progress-fill ${
                radiantPityHot ? 'df-progress-fill--pity-hot' : 'df-progress-fill--red'
              }`}
              style={{ width: `${pityPct}%` }}
            />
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

      {/* Commercial Reveal Modal */}
      {reveal && (
        <div
          className={`df-modal-backdrop df-modal-backdrop--${reveal.highestRarity}`}
          role="dialog"
          aria-modal="true"
          aria-label="军需开箱揭晓"
          onClick={() => {
            if (reveal.phase !== 'done') {
              handleSkipReveal();
            } else {
              handleCloseReveal();
            }
          }}
        >
          <div
            className={`df-modal df-modal--reveal df-modal--reveal-${reveal.highestRarity}`}
            onClick={(e) => {
              e.stopPropagation();
              if (reveal.phase !== 'done') {
                handleSkipReveal();
              }
            }}
          >
            {/* Impact Flash when transitioning from 380ms charge beam into reveal */}
            {reveal.phase !== 'charging' && !reveal.skipped && (
              <div
                className={`df-reveal-impact-flash df-reveal-impact-flash--${reveal.highestRarity}`}
                aria-hidden="true"
              />
            )}

            <div className="df-card-header df-reveal-header">
              <h3 className="df-section-title df-inline-icon">
                {reveal.highestRarity === 'mythic' ? (
                  <IconFire size={18} color="#f43f5e" />
                ) : reveal.highestRarity === 'legendary' ? (
                  <IconSparkle size={17} color="#fb923c" />
                ) : (
                  <IconSparkle size={17} color="#c084fc" />
                )}
                <span>{reveal.chestName}揭晓</span>
              </h3>
              {reveal.phase !== 'done' ? (
                <button
                  type="button"
                  className="df-mini-btn df-mini-btn--skip"
                  onClick={(e) => {
                    e.stopPropagation();
                    handleSkipReveal();
                  }}
                >
                  {reveal.phase === 'charging' ? '跳过动画' : '立即展开'}
                </button>
              ) : (
                <button
                  type="button"
                  className="df-mini-btn"
                  onClick={(e) => {
                    e.stopPropagation();
                    handleCloseReveal();
                  }}
                >
                  收下
                </button>
              )}
            </div>

            {reveal.phase === 'charging' ? (
              <div
                className={`df-chest-stage df-chest-stage--${reveal.highestRarity}`}
                style={{ '--df-beam-color': GEM_RARITY_MAP[reveal.highestRarity].color } as CSSProperties}
              >
                <div className="df-beam-backdrop" aria-hidden="true" />
                {reveal.highestRarity === 'mythic' && (
                  <div className="df-beam-rays df-beam-rays--mythic" aria-hidden="true" />
                )}
                {reveal.highestRarity === 'legendary' && (
                  <>
                    <div className="df-beam-pillar" aria-hidden="true" />
                    <div className="df-beam-rays df-beam-rays--legendary" aria-hidden="true" />
                  </>
                )}
                {reveal.highestRarity === 'epic' && (
                  <div className="df-beam-starburst" aria-hidden="true" />
                )}
                {(reveal.highestRarity === 'rare' || reveal.highestRarity === 'common') && (
                  <div className="df-beam-rays df-beam-rays--tactical" aria-hidden="true" />
                )}
                <div className="df-beam-shockwave" aria-hidden="true" />
                <div className="df-beam-shockwave df-beam-shockwave--delay" aria-hidden="true" />
                <div className="df-beam-flash" aria-hidden="true" />

                <div className={`df-chest-shake-orb df-chest-shake-orb--${reveal.highestRarity}`}>
                  <IconSupplyCrate
                    size={50}
                    color={
                      reveal.highestRarity === 'mythic'
                        ? '#fef08a'
                        : GEM_RARITY_MAP[reveal.highestRarity].color
                    }
                  />
                </div>

                <div className={`df-charge-caption df-charge-caption--${reveal.highestRarity}`}>
                  {getChargeCaption(reveal.highestRarity)}
                </div>
                <div className="df-skip-hint">点击弹窗任意区域可立即展开</div>
              </div>
            ) : (
              <>
                {/* Top Radiant Banner for Mythic / Legendary / Epic pulls */}
                {reveal.highestRarity === 'mythic' && (
                  <div className="df-reveal-banner df-reveal-banner--mythic">
                    <div className="df-reveal-banner-title df-inline-icon">
                      <IconFire size={16} color="#fef08a" />
                      <span>神话降临</span>
                      <IconSparkle size={14} color="#fde047" />
                    </div>
                    <div className="df-reveal-banner-sub">
                      神话红宝石 ×{reveal.mythicCount}
                      {reveal.legendaryCount > 0 ? ` · 传说 ×${reveal.legendaryCount}` : ''}
                    </div>
                  </div>
                )}

                {reveal.highestRarity === 'legendary' && (
                  <div className="df-reveal-banner df-reveal-banner--legendary">
                    <div className="df-reveal-banner-title df-inline-icon">
                      <IconSparkle size={15} color="#fef08a" />
                      <span>传说出货</span>
                      <IconSparkle size={15} color="#fef08a" />
                    </div>
                    <div className="df-reveal-banner-sub">
                      传说橙宝石 ×{reveal.legendaryCount}
                    </div>
                  </div>
                )}

                {reveal.highestRarity === 'epic' && (
                  <div className="df-reveal-banner df-reveal-banner--epic">
                    <div className="df-reveal-banner-title df-inline-icon">
                      <IconSparkle size={14} color="#e9d5ff" />
                      <span>史诗觉醒</span>
                    </div>
                    <div className="df-reveal-banner-sub">史诗紫宝石 ×{reveal.epicCount}</div>
                  </div>
                )}

                {/* Prominent Bonus Gold & Blueprints Loot Strip */}
                <div className="df-reveal-loot-strip" aria-label="附赠战利品">
                  <span className="df-reveal-loot-label">军需附赠</span>
                  <div className="df-reveal-loot-chips">
                    <span className="df-loot-chip df-loot-chip--gold df-inline-icon">
                      <IconGold size={13} color="#fbbf24" />
                      <span>金币 +{formatNumber(reveal.data.bonusGold)}</span>
                    </span>
                    <span className="df-loot-chip df-loot-chip--bp df-inline-icon">
                      <IconBlueprint size={13} color="#93c5fd" />
                      <span>图纸 +{formatNumber(reveal.data.bonusBlueprints)}</span>
                    </span>
                  </div>
                </div>

                {/* Staggered Cascade Flip-In Gem Grid (45ms per card) */}
                <div
                  className={`df-reveal-grid ${
                    reveal.data.gems.length === 1 ? 'df-reveal-grid--single' : ''
                  } ${reveal.skipped ? 'df-reveal-grid--instant' : ''}`}
                >
                  {reveal.data.gems.map((gem, idx) => {
                    const rDef = GEM_RARITY_MAP[gem.rarity];
                    const isPrime = isT0Affix(gem.affixId);
                    const isGilded = gem.rarity === 'mythic' || gem.rarity === 'legendary';
                    const cls =
                      gem.rarity === 'mythic'
                        ? 'df-reveal-item--mythic df-reveal-item--gilded'
                        : gem.rarity === 'legendary'
                          ? 'df-reveal-item--legendary df-reveal-item--gilded'
                          : gem.rarity === 'epic'
                            ? 'df-reveal-item--epic'
                            : '';

                    return (
                      <div
                        key={gem.uid}
                        className={`df-reveal-item ${cls}`}
                        style={
                          {
                            '--df-rarity-color': rDef.color,
                            borderColor: isGilded ? 'transparent' : rDef.color,
                            animationDelay: reveal.skipped ? '0ms' : `${idx * CARD_STAGGER_MS}ms`,
                          } as CSSProperties
                        }
                      >
                        <div className="df-reveal-card-inner">
                          {isPrime && <span className="df-t0-ribbon">★ 极品</span>}
                          <div className="df-gem-top-row">
                            <div
                              className={`df-gem-totem ${
                                isGilded ? 'df-gem-totem--radiant' : ''
                              }`}
                              style={{
                                borderColor: `${rDef.color}cc`,
                                boxShadow: `0 0 ${isGilded ? 18 : 12}px ${rDef.color}66`,
                              }}
                            >
                              <IconGem size={20} color={rDef.color} />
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
                      </div>
                    );
                  })}
                </div>

                {reveal.phase === 'cascading' && (
                  <div className="df-skip-hint">点击弹窗区域可立即展开全部</div>
                )}

                <button
                  type="button"
                  className={`df-btn ${
                    reveal.highestRarity === 'mythic' ? 'df-btn--fire df-btn--reveal-confirm' : 'df-btn--gold'
                  }`}
                  onClick={(e) => {
                    e.stopPropagation();
                    handleCloseReveal();
                  }}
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
