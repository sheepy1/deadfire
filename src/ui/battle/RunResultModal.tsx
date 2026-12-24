import { useMemo } from 'react';
import { STAGE_MAP } from '../../data';
import type { RunSummary } from '../../engine/types';
import { formatCompact, formatDuration, resolveDamageSource } from './battleMeta';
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

export function RunResultModal({
  summary,
  rewards,
  newRecords,
  onRetry,
  onNextStage,
  onLobby,
  onOpenBoards,
}: RunResultModalProps) {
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
    const list: Array<{ label: string; value: number; color: string }> = [
      { label: '金币', value: rewards.gold, color: '#facc15' },
      { label: '钻石', value: rewards.diamond, color: '#38bdf8' },
      { label: '装备图纸', value: rewards.blueprints, color: '#fb923c' },
      { label: '普通钥匙', value: rewards.normalKeys, color: '#cbd5e1' },
      { label: '璀璨钥匙', value: rewards.radiantKeys, color: '#f43f5e' },
      { label: '洗练石', value: rewards.washStones, color: '#c084fc' },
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
      <div className="df-modal-panel">
        <header className="df-result-header">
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
                    ★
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
                🏆 新纪录 · 通关第 {newRecords.campaignStage} 关
              </span>
            )}
            {newRecords.endlessWave !== undefined && (
              <span className="df-record-badge">
                🏆 新纪录 · 无尽第 {newRecords.endlessWave} 波
              </span>
            )}
            {newRecords.peakDps !== undefined && (
              <span className="df-record-badge">
                🔥 峰值 DPS 新高 {formatCompact(newRecords.peakDps)}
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
            <div className="df-stat-box-label">峰值 DPS</div>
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

        {/* Rewards & Unlocks */}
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
                    <span className="df-reward-chip-label">{item.label}</span>
                    <span className="df-reward-chip-val" style={{ color: item.color }}>
                      +{formatCompact(item.value)}
                    </span>
                  </div>
                ))}
              </div>
            )}

            {rewards.unlockedCoreName && (
              <div className="df-unlock-banner" data-testid="result-unlock-core">
                <span>✦</span>
                <span>新解锁核心幻形：{rewards.unlockedCoreName}</span>
              </div>
            )}

            {rewards.unlockedSkinName && (
              <div className="df-unlock-banner" data-testid="result-unlock-skin">
                <span>⌖</span>
                <span>新解锁枪械皮肤：{rewards.unlockedSkinName}</span>
              </div>
            )}
          </section>
        )}

        {/* Damage Breakdown Bar Chart */}
        {damageRows.length > 0 && (
          <section className="df-dmg-box" data-testid="result-damage-chart">
            <h3 className="df-dmg-title">
              <span>伤害来源构成</span>
              <span style={{ color: '#94a3b8', fontWeight: 600 }}>
                协同 {summary.synergiesTriggered} 条
              </span>
            </h3>
            <div className="df-dmg-list">
              {damageRows.map((row) => (
                <div key={row.key} className="df-dmg-row">
                  <div className="df-dmg-row-meta">
                    <span className="df-dmg-source-name">
                      <span style={{ color: row.color }}>{row.glyph}</span>
                      <span>{row.label}</span>
                    </span>
                    <span className="df-dmg-source-val">
                      {formatCompact(row.dmg)} ({row.pct.toFixed(1)}%)
                    </span>
                  </div>
                  <div className="df-dmg-bar-track">
                    <div
                      className="df-dmg-bar-fill"
                      style={{
                        width: `${Math.max(2, row.pct)}%`,
                        background: row.color,
                      }}
                    />
                  </div>
                </div>
              ))}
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
