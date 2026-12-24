import { useMemo } from 'react';
import {
  ACTIVE_SKILL_MAP,
  BASE_STATS,
  STAGE_MAP,
  SYNERGY_MAP,
  type ActiveSkillId,
  type SynergyId,
} from '../../data';
import type { ActiveSkillState, BattleSnapshot } from '../../engine/types';
import {
  ELEMENT_VISUALS,
  formatCompact,
  formatDuration,
  resolveCardInfo,
} from './battleMeta';
import './battle.css';

export interface BattleHudProps {
  snapshot: BattleSnapshot;
  speed: 1 | 2;
  paused: boolean;
  muted: boolean;
  onToggleSpeed: () => void;
  onTogglePause: () => void;
  onToggleMute: () => void;
  onRestart: () => void;
  onRetreat: () => void;
}

function clampPct(ratio: number): number {
  if (!Number.isFinite(ratio)) return 0;
  return Math.max(0, Math.min(100, ratio * 100));
}

export function BattleHud({
  snapshot,
  speed,
  paused,
  muted,
  onToggleSpeed,
  onTogglePause,
  onToggleMute,
  onRestart,
  onRetreat,
}: BattleHudProps) {
  const stageDef = STAGE_MAP[snapshot.stageId];
  const wallRatio = snapshot.maxWallHp > 0 ? snapshot.wallHp / snapshot.maxWallHp : 0;
  const wallPct = clampPct(wallRatio);
  const wallToneClass = wallRatio > 0.6 ? 'is-high' : wallRatio > 0.3 ? 'is-mid' : 'is-low';

  const expPct = clampPct(snapshot.expToNext > 0 ? snapshot.exp / snapshot.expToNext : 0);

  const skillSlots = useMemo(() => {
    const slots: Array<ActiveSkillState | null> = [];
    for (let i = 0; i < BASE_STATS.MAX_ACTIVE_SKILL_SLOTS; i++) {
      slots.push(snapshot.activeSkills[i] ?? null);
    }
    return slots;
  }, [snapshot.activeSkills]);

  const pickedList = useMemo(() => {
    return Object.entries(snapshot.pickedCards)
      .filter(([, count]) => count > 0)
      .map(([cardId, count]) => ({
        ...resolveCardInfo(cardId),
        count,
      }))
      .sort((a, b) => a.sortOrder - b.sortOrder || b.count - a.count);
  }, [snapshot.pickedCards]);

  const boss = snapshot.bossActive;
  const bossHpPct = boss && boss.maxHp > 0 ? clampPct(boss.hp / boss.maxHp) : 0;
  const bossShieldPct =
    boss && boss.maxShieldHp > 0 ? clampPct(boss.shieldHp / boss.maxShieldHp) : 0;

  return (
    <div className="df-battle-overlay" data-testid="battle-hud">
      {/* Top Compact Status Stack */}
      <div className="df-hud-top-stack">
        <div className="df-hud-top-bar">
          <div className="df-hud-stage-block">
            <div className="df-hud-stage-title">
              <span
                className={`df-hud-mode-pill ${snapshot.mode === 'endless' ? 'is-endless' : ''}`}
              >
                {snapshot.mode === 'endless'
                  ? '无尽尸潮'
                  : `第 ${snapshot.stageId} 关`}
              </span>
              <span>
                {snapshot.mode === 'endless'
                  ? `第 ${snapshot.wave} 波`
                  : `波次 ${snapshot.wave}/${snapshot.totalWaves}${stageDef ? ` · ${stageDef.name}` : ''}`}
              </span>
            </div>
            <div className="df-hud-dps-row">
              <span>
                DPS <strong className="df-hud-dps-val">{formatCompact(snapshot.currentDps)}</strong>
              </span>
              <span>
                峰值 <strong className="df-hud-peak-val">{formatCompact(snapshot.peakDps)}</strong>
              </span>
              <span>击杀 {formatCompact(snapshot.kills)}</span>
            </div>
          </div>

          <div className="df-hud-controls">
            <button
              type="button"
              className={`df-hud-ctrl-btn ${speed === 2 ? 'is-speed-2x' : ''}`}
              onClick={onToggleSpeed}
              aria-label={`战斗倍速 ${speed} 倍`}
              data-testid="hud-speed-btn"
            >
              {speed}×
            </button>
            <button
              type="button"
              className={`df-hud-ctrl-btn ${muted ? 'is-muted' : ''}`}
              onClick={onToggleMute}
              aria-label={muted ? '取消静音' : '静音'}
              data-testid="hud-mute-btn"
            >
              {muted ? '🔇' : '🔊'}
            </button>
            <button
              type="button"
              className="df-hud-ctrl-btn"
              onClick={onTogglePause}
              aria-label={paused ? '继续战斗' : '暂停战斗'}
              data-testid="hud-pause-btn"
            >
              {paused ? '▶' : '⏸'}
            </button>
          </div>
        </div>

        {/* EXP Bar */}
        <div className="df-hud-exp-row">
          <span className="df-hud-lv-badge">LV.{snapshot.level}</span>
          <div className="df-hud-exp-track" aria-label="局内经验进度">
            <div className="df-hud-exp-fill" style={{ width: `${expPct}%` }} />
          </div>
          {snapshot.pendingLevelUps > 0 && (
            <span className="df-hud-pending-lv">升级 ×{snapshot.pendingLevelUps}</span>
          )}
        </div>

        {/* Boss HP & Frost Shield Bar */}
        {boss && (
          <div className="df-boss-bar-wrap" data-testid="hud-boss-bar">
            <div className="df-boss-bar-head">
              <span className="df-boss-name">
                <span className="df-boss-tag">BOSS</span>
                {boss.name}
              </span>
              <span className="df-boss-hp-text">
                {formatCompact(boss.hp)} / {formatCompact(boss.maxHp)}
              </span>
            </div>
            <div className="df-boss-hp-track">
              <div className="df-boss-hp-fill" style={{ width: `${bossHpPct}%` }} />
            </div>
            {boss.shieldHp > 0 && boss.maxShieldHp > 0 && (
              <div className="df-boss-shield-row" data-testid="hud-boss-shield">
                <span className="df-boss-shield-label">
                  ❄ 寒霜护盾 {formatCompact(boss.shieldHp)}
                </span>
                <div className="df-boss-shield-track">
                  <div
                    className="df-boss-shield-fill"
                    style={{ width: `${bossShieldPct}%` }}
                  />
                </div>
              </div>
            )}
          </div>
        )}
      </div>

      {/* Bottom Safe Zone (y >= 850) */}
      <div className="df-hud-bottom-safe">
        {/* Activated Golden Synergies Strip */}
        {snapshot.synergiesTriggered.length > 0 && (
          <div className="df-synergy-strip" data-testid="hud-synergy-strip">
            {snapshot.synergiesTriggered.map((synId: SynergyId) => {
              const syn = SYNERGY_MAP[synId];
              const vis = syn ? ELEMENT_VISUALS[syn.element] : ELEMENT_VISUALS.energy;
              return (
                <span key={synId} className="df-synergy-chip" title={syn?.description}>
                  <span>{vis.glyph}</span>
                  <span>{syn?.name ?? synId}</span>
                </span>
              );
            })}
          </div>
        )}

        {/* Wall HP + Shields + Emergency Pulse */}
        <div className="df-wall-row">
          <div
            className={`df-wall-bar-outer ${wallRatio <= 0.3 ? 'is-danger' : ''}`}
            data-testid="hud-wall-hp"
          >
            <div
              className={`df-wall-bar-fill ${wallToneClass}`}
              style={{ width: `${wallPct}%` }}
            />
            <div className="df-wall-bar-label">
              <span>防线城墙</span>
              <span>
                {Math.max(0, Math.ceil(snapshot.wallHp))} / {Math.ceil(snapshot.maxWallHp)}
              </span>
            </div>
          </div>

          <div className="df-wall-badges">
            {snapshot.wallImmuneHitsLeft > 0 && (
              <span
                className="df-wall-badge is-immune"
                title={`免疫前 ${snapshot.wallImmuneHitsLeft} 次城墙伤害`}
                data-testid="hud-immune-badge"
              >
                🛡×{snapshot.wallImmuneHitsLeft}
              </span>
            )}
            {snapshot.wallInvulnSec > 0 && (
              <span className="df-wall-badge is-invuln">
                无敌 {snapshot.wallInvulnSec.toFixed(1)}s
              </span>
            )}
            <span
              className={`df-wall-badge ${
                snapshot.pulseAvailable ? 'is-pulse-ready' : 'is-pulse-used'
              }`}
              title={
                snapshot.pulseAvailable
                  ? '紧急防线脉冲待命：城墙归零时自动击退尸潮并回血 50%'
                  : '紧急防线脉冲本局已触发'
              }
              data-testid="hud-pulse-badge"
            >
              {snapshot.pulseAvailable ? '⚡脉冲待命' : '脉冲已用'}
            </span>
          </div>
        </div>

        {/* 4 Active Skill Slots */}
        <div className="df-skill-slots" data-testid="hud-skill-slots">
          {skillSlots.map((slot, idx) => {
            if (!slot) {
              return (
                <div key={`empty-${idx}`} className="df-skill-slot is-empty">
                  槽位 {idx + 1}
                </div>
              );
            }
            const def = ACTIVE_SKILL_MAP[slot.skillId as ActiveSkillId];
            const vis = def ? ELEMENT_VISUALS[def.element] : ELEMENT_VISUALS.physical;
            const cdRatio =
              slot.cooldownTotal > 0
                ? Math.max(0, Math.min(1, slot.cooldownRemaining / slot.cooldownTotal))
                : 0;
            const onCd = slot.cooldownRemaining > 0.05;

            return (
              <div
                key={slot.skillId}
                className={`df-skill-slot ${!onCd ? 'is-ready' : ''}`}
                style={{
                  borderColor: onCd ? 'rgba(71, 85, 105, 0.55)' : vis.border,
                  background: onCd
                    ? 'rgba(15, 23, 38, 0.9)'
                    : `linear-gradient(180deg, ${vis.bg} 0%, rgba(15, 23, 38, 0.92) 100%)`,
                }}
              >
                <span className="df-skill-slot-rank">{slot.rank}阶</span>
                <span className="df-skill-slot-glyph" style={{ color: vis.color }}>
                  {vis.glyph}
                </span>
                <span className="df-skill-slot-name">{def?.name ?? slot.skillId}</span>
                {onCd && (
                  <>
                    <div
                      className="df-skill-slot-cd-mask"
                      style={{ height: `${cdRatio * 100}%` }}
                    />
                    <div className="df-skill-slot-cd-sec">
                      {slot.cooldownRemaining.toFixed(1)}s
                    </div>
                  </>
                )}
              </div>
            );
          })}
        </div>
      </div>

      {/* Pause Modal */}
      {paused && (
        <div className="df-modal-backdrop" role="dialog" aria-modal="true" data-testid="pause-modal">
          <div className="df-modal-panel">
            <h2 className="df-pause-title">战斗暂停</h2>

            <div className="df-pause-stats">
              <div className="df-stat-box">
                <div className="df-stat-box-label">战斗时长</div>
                <div className="df-stat-box-val">{formatDuration(snapshot.elapsedSec)}</div>
              </div>
              <div className="df-stat-box">
                <div className="df-stat-box-label">峰值 DPS</div>
                <div className="df-stat-box-val">{formatCompact(snapshot.peakDps)}</div>
              </div>
              <div className="df-stat-box">
                <div className="df-stat-box-label">城墙耐久</div>
                <div className="df-stat-box-val">{Math.round(wallPct)}%</div>
              </div>
            </div>

            <div>
              <p className="df-picked-section-title">
                本局已选强化（{pickedList.length} 项）
              </p>
              <div className="df-picked-grid">
                {pickedList.length === 0 ? (
                  <span style={{ fontSize: 11.5, color: '#64748b' }}>
                    尚未选择局内升级卡牌
                  </span>
                ) : (
                  pickedList.map((card) => (
                    <span key={card.id} className={`df-picked-chip rarity-${card.rarity}`}>
                      <span>{card.name}</span>
                      {card.count > 1 && <strong>×{card.count}</strong>}
                    </span>
                  ))
                )}
              </div>
            </div>

            <div className="df-modal-actions">
              <button
                type="button"
                className="df-modal-btn is-primary"
                onClick={onTogglePause}
                data-testid="pause-resume-btn"
              >
                继续战斗
              </button>
              <div className="df-modal-btn-row">
                <button
                  type="button"
                  className="df-modal-btn is-secondary"
                  onClick={onRestart}
                  data-testid="pause-restart-btn"
                >
                  重新开局
                </button>
                <button
                  type="button"
                  className="df-modal-btn is-danger"
                  onClick={onRetreat}
                  data-testid="pause-retreat-btn"
                >
                  撤回大厅
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
