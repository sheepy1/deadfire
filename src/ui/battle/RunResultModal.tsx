import { useMemo, useState, type ReactNode } from 'react';
import {
  ACTIVE_SKILL_MAP,
  GUN_UPGRADE_MAP,
  STAGE_MAP,
  SYNERGY_MAP,
  type ActiveSkillId,
  type SynergyId,
} from '../../data';
import type { RunSummary } from '../../engine/types';
import { skillIconUrl, type SkillIconId } from '../../scene/atlasManifest';
import {
  IconBlueprint,
  IconCoreModule,
  IconCrosshair,
  IconDiamond,
  IconElement,
  IconFire,
  IconGold,
  IconKey,
  IconRifle,
  IconSparkle,
  IconStar,
  IconSweep,
  IconTrophy,
  IconWashStone,
} from '../lobby/TacticalIcons';
import { formatCompact, formatDuration, resolveDamageSource } from './battleMeta';
import { SYNERGY_ICON_MAP } from './SkillPickerModal';
import './battle.css';

export interface RunResultRewards {
  gold: number;
  diamond: number;
  blueprints: number;
  normalKeys: number;
  radiantKeys: number;
  washStones: number;
  isFirstClear?: boolean;
  unlockedCoreName?: string;
  unlockedSkinName?: string;
}

export interface RunResultNewRecords {
  campaignStage?: number;
  endlessWave?: number;
  peakDps?: number;
}

export interface RunResultModalProps {
  summary: RunSummary;
  rewards?: RunResultRewards | null;
  newRecords?: RunResultNewRecords;
  onRetry: () => void;
  onNextStage?: () => void;
  onLobby: () => void;
  onOpenBoards: () => void;
}

function resolveDamageSourceSkillIcon(sourceKey: string): SkillIconId | null {
  if (
    sourceKey === 'gun' ||
    sourceKey === 'main_gun' ||
    sourceKey === 'rifle' ||
    sourceKey in GUN_UPGRADE_MAP
  ) {
    return 'gun';
  }
  if (sourceKey in ACTIVE_SKILL_MAP) {
    return sourceKey as SkillIconId;
  }
  const synIcon = SYNERGY_ICON_MAP[sourceKey as SynergyId];
  if (synIcon) {
    return synIcon;
  }
  if (sourceKey === 'elemental_chaos') {
    return 'beam_ray';
  }
  return null;
}

function renderDamageSourceIcon(sourceKey: string, color: string): ReactNode {
  if (sourceKey === 'gun' || sourceKey === 'main_gun' || sourceKey === 'rifle') {
    return <IconRifle size={13} color={color} />;
  }
  if (sourceKey === 'wall_reflect' || sourceKey === 'reflect') {
    return <IconSweep size={13} color={color} />;
  }
  if (sourceKey === 'burn') {
    return <IconElement element="fire" size={13} color={color} />;
  }
  if (sourceKey === 'ice_shatter' || sourceKey === 'dry_ice_shatter') {
    return <IconElement element="ice" size={13} color={color} />;
  }
  if (sourceKey === 'shock_arc' || sourceKey === 'shock_crit_arc') {
    return <IconElement element="electric" size={13} color={color} />;
  }
  if (sourceKey === 'elemental_chaos' || sourceKey === 'syn_elemental_chaos') {
    return <IconSparkle size={13} color={color} />;
  }
  const active = ACTIVE_SKILL_MAP[sourceKey as ActiveSkillId];
  if (active) {
    return <IconElement element={active.element} size={13} color={color} />;
  }
  const syn = SYNERGY_MAP[sourceKey as SynergyId];
  if (syn) {
    return <IconSparkle size={13} color="#facc15" />;
  }
  return <IconCrosshair size={13} color={color} />;
}

export function RunResultModal({
  summary,
  rewards,
  newRecords,
  onRetry,
  onNextStage,
  onLobby,
  onOpenBoards,
}: RunResultModalProps) {
  const [failedSrcs, setFailedSrcs] = useState<Record<string, true>>({});
  const markFailed = (src: string) => {
    setFailedSrcs((prev) => (prev[src] ? prev : { ...prev, [src]: true }));
  };

  const stageDef = STAGE_MAP[summary.stageId];
  const isEndless = summary.mode === 'endless';
  const showVictoryTone = summary.victory || (isEndless && summary.wavesCleared > 0);

  const damageRows = useMemo(() => {
    const entries = Object.entries(summary.damageBySource)
      .filter(([, dmg]) => dmg > 0)
      .sort((a, b) => b[1] - a[1]);
    const total = entries.reduce((acc, [, v]) => acc + v, 0);
    return entries.slice(0, 7).map(([key, dmg]) => ({
      ...resolveDamageSource(key),
      dmg,
      pct: total > 0 ? (dmg / total) * 100 : 0,
    }));
  }, [summary.damageBySource]);

  const rewardItems = useMemo(() => {
    if (!rewards) return [];
    const list: Array<{ label: string; value: number; color: string; icon: ReactNode }> = [
      { label: '金币', value: rewards.gold, color: '#facc15', icon: <IconGold size={16} color="#fbbf24" /> },
      { label: '钻石', value: rewards.diamond, color: '#38bdf8', icon: <IconDiamond size={16} color="#38bdf8" /> },
      { label: '装备图纸', value: rewards.blueprints, color: '#93c5fd', icon: <IconBlueprint size={16} color="#60a5fa" /> },
      { label: '普通钥匙', value: rewards.normalKeys, color: '#e2e8f0', icon: <IconKey size={16} color="#cbd5e1" /> },
      { label: '璀璨钥匙', value: rewards.radiantKeys, color: '#f472b6', icon: <IconKey size={16} color="#f472b6" /> },
      { label: '洗练石', value: rewards.washStones, color: '#c084fc', icon: <IconWashStone size={16} color="#c084fc" /> },
    ];
    return list.filter((item) => item.value > 0);
  }, [rewards]);

  const hasRecords = Boolean(
    newRecords &&
      (newRecords.campaignStage !== undefined ||
        newRecords.endlessWave !== undefined ||
        newRecords.peakDps !== undefined),
  );

  return (
    <div
      className="df-modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label="战斗结算"
      data-testid="run-result-modal"
    >
      <div className="df-modal-panel df-result-panel">
        <header className={`df-result-header ${showVictoryTone ? 'is-victory' : 'is-defeat'}`}>
          <div className="df-result-kicker">
            {showVictoryTone ? 'OPERATION COMPLETE' : 'DEFENSE BREACHED'}
          </div>
          <h2 className={`df-result-title ${showVictoryTone ? 'is-victory' : 'is-defeat'}`}>
            {isEndless
              ? '尸潮防线结算'
              : summary.victory
                ? '防线守卫胜利'
                : '防线失守'}
          </h2>
          <p className="df-result-sub">
            {isEndless
              ? `无尽尸潮 · 成功守住 ${summary.wavesCleared} 波`
              : `第 ${summary.stageId} 关${stageDef ? ` · ${stageDef.name}` : ''} · 推进 ${summary.wavesCleared} 波`}
          </p>

          {!isEndless && (
            <div className="df-stars-row" aria-label={`获得 ${summary.stars} 星`}>
              {[1, 2, 3].map((idx) => {
                const lit = summary.victory && summary.stars >= idx;
                return (
                  <span
                    key={idx}
                    className={`df-star-item ${lit ? 'is-lit' : ''}`}
                    style={lit ? { animationDelay: `${(idx - 1) * 0.14}s` } : undefined}
                  >
                    <IconStar size={idx === 2 ? 36 : 30} filled={lit} />
                  </span>
                );
              })}
            </div>
          )}
        </header>

        {/* New Records Badges */}
        {hasRecords && newRecords && (
          <div className="df-records-row" data-testid="result-new-records">
            {newRecords.campaignStage !== undefined && (
              <span className="df-record-badge">
                <IconTrophy size={12} color="#facc15" />
                <span>新纪录 · 通关第 {newRecords.campaignStage} 关</span>
              </span>
            )}
            {newRecords.endlessWave !== undefined && (
              <span className="df-record-badge">
                <IconTrophy size={12} color="#facc15" />
                <span>新纪录 · 无尽第 {newRecords.endlessWave} 波</span>
              </span>
            )}
            {newRecords.peakDps !== undefined && (
              <span className="df-record-badge">
                <IconFire size={12} color="#fb923c" />
                <span>峰值秒伤新高 {formatCompact(newRecords.peakDps)}</span>
              </span>
            )}
          </div>
        )}

        {/* Key Run Metrics */}
        <div className="df-pause-stats">
          <div className="df-stat-box">
            <div className="df-stat-box-label">消灭僵尸</div>
            <div className="df-stat-box-val">{formatCompact(summary.kills)}</div>
          </div>
          <div className="df-stat-box">
            <div className="df-stat-box-label">峰值秒伤</div>
            <div className="df-stat-box-val" style={{ color: '#fb923c' }}>
              {formatCompact(summary.peakDps)}
            </div>
          </div>
          <div className="df-stat-box">
            <div className="df-stat-box-label">用时 / 等级</div>
            <div className="df-stat-box-val">
              {formatDuration(summary.durationSec)} · L{summary.levelReached}
            </div>
          </div>
        </div>

        {/* Iconified Rewards & Unlocks */}
        {rewards && (rewardItems.length > 0 || rewards.unlockedCoreName || rewards.unlockedSkinName) && (
          <section className="df-rewards-box" data-testid="result-rewards">
            <div className="df-rewards-head">
              <span>战利品补给</span>
              {rewards.isFirstClear && (
                <span className="df-first-clear-pill">首通豪华奖励</span>
              )}
            </div>

            {rewardItems.length > 0 && (
              <div className="df-rewards-grid">
                {rewardItems.map((item) => (
                  <div key={item.label} className="df-reward-chip">
                    <span className="df-reward-chip-icon">{item.icon}</span>
                    <span className="df-reward-chip-val" style={{ color: item.color }}>
                      +{formatCompact(item.value)}
                    </span>
                    <span className="df-reward-chip-label">{item.label}</span>
                  </div>
                ))}
              </div>
            )}

            {rewards.unlockedCoreName && (
              <div className="df-unlock-banner" data-testid="result-unlock-core">
                <IconCoreModule size={15} color="#fde047" />
                <span>新解锁核心伴飞宠物：{rewards.unlockedCoreName}</span>
              </div>
            )}

            {rewards.unlockedSkinName && (
              <div className="df-unlock-banner" data-testid="result-unlock-skin">
                <IconRifle size={15} color="#fde047" />
                <span>新解锁先锋官武器：{rewards.unlockedSkinName}</span>
              </div>
            )}
          </section>
        )}

        {/* Sharper Damage Breakdown Bar Chart */}
        {damageRows.length > 0 && (
          <section className="df-dmg-box" data-testid="result-damage-chart">
            <h3 className="df-dmg-title">
              <span>伤害来源构成</span>
              <span style={{ color: '#fde047', fontWeight: 800 }}>
                协同 {summary.synergiesTriggered} 条
              </span>
            </h3>
            <div className="df-dmg-list">
              {damageRows.map((row) => {
                const iconId = resolveDamageSourceSkillIcon(row.key);
                const iconSrc = iconId ? skillIconUrl(iconId) : null;
                const showArt = Boolean(iconSrc && !failedSrcs[iconSrc]);
                const isSynergy = row.key in SYNERGY_MAP || row.key === 'elemental_chaos';

                return (
                  <div key={row.key} className="df-dmg-row">
                    <span
                      className={`df-dmg-icon-frame ${isSynergy ? 'is-synergy' : ''} ${showArt ? 'has-art' : 'is-vector'}`}
                      style={{
                        borderColor: isSynergy ? '#facc15' : `${row.color}88`,
                        background: showArt ? '#090f1c' : `${row.color}1c`,
                      }}
                    >
                      {showArt && iconSrc ? (
                        <img
                          src={iconSrc}
                          alt={row.label}
                          className="df-dmg-icon-img"
                          onError={() => markFailed(iconSrc)}
                        />
                      ) : (
                        renderDamageSourceIcon(row.key, row.color)
                      )}
                      {isSynergy && showArt && (
                        <span className="df-dmg-icon-star" aria-hidden="true">
                          <IconSparkle size={7} color="#1c1002" />
                        </span>
                      )}
                    </span>

                    <div className="df-dmg-row-body">
                      <div className="df-dmg-row-meta">
                        <span className="df-dmg-source-name">
                          <span>{row.label}</span>
                        </span>
                        <span className="df-dmg-source-val">
                          {formatCompact(row.dmg)}{' '}
                          <span style={{ color: row.color }}>({row.pct.toFixed(1)}%)</span>
                        </span>
                      </div>
                      <div className="df-dmg-bar-track">
                        <div
                          className="df-dmg-bar-fill"
                          style={{
                            width: `${Math.max(3, row.pct)}%`,
                            background: `linear-gradient(90deg, ${row.color}aa 0%, ${row.color} 100%)`,
                            boxShadow: `0 0 8px ${row.color}66`,
                          }}
                        />
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          </section>
        )}

        {/* Action Buttons */}
        <div className="df-modal-actions">
          {summary.victory && onNextStage ? (
            <>
              <button
                type="button"
                className="df-modal-btn is-primary"
                onClick={onNextStage}
                data-testid="result-next-btn"
              >
                挑战下一关
              </button>
              <div className="df-modal-btn-row">
                <button
                  type="button"
                  className="df-modal-btn is-secondary"
                  onClick={onLobby}
                  data-testid="result-lobby-btn"
                >
                  返回大厅
                </button>
                <button
                  type="button"
                  className="df-modal-btn is-secondary"
                  onClick={onOpenBoards}
                  data-testid="result-boards-btn"
                >
                  查看全服榜
                </button>
              </div>
              <button
                type="button"
                className="df-modal-btn is-secondary"
                onClick={onRetry}
                data-testid="result-retry-btn"
              >
                重玩本关
              </button>
            </>
          ) : (
            <>
              <button
                type="button"
                className="df-modal-btn is-primary"
                onClick={onRetry}
                data-testid="result-retry-btn"
              >
                再来一局
              </button>
              <div className="df-modal-btn-row">
                <button
                  type="button"
                  className="df-modal-btn is-secondary"
                  onClick={onLobby}
                  data-testid="result-lobby-btn"
                >
                  返回大厅
                </button>
                <button
                  type="button"
                  className="df-modal-btn is-secondary"
                  onClick={onOpenBoards}
                  data-testid="result-boards-btn"
                >
                  查看全服榜
                </button>
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
