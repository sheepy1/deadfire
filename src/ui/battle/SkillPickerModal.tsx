import type { CardId } from '../../data';
import type { SkillOffer } from '../../engine/types';
import {
  IconCardGlyph,
  IconChevronUp,
  IconElement,
  IconRefresh,
  IconSparkle,
} from '../lobby/TacticalIcons';
import { ELEMENT_VISUALS, RARITY_LABELS } from './battleMeta';
import './battle.css';

export interface SkillPickerModalProps {
  offers: readonly SkillOffer[];
  level: number;
  pendingLevelUps: number;
  rerollsLeft: number;
  onPick: (cardId: CardId) => void;
  onReroll: () => void;
}

const KIND_LABELS: Readonly<Record<SkillOffer['kind'], string>> = {
  active_skill: '新主动技能',
  skill_upgrade: '技能强化',
  gun_upgrade: '主武器改装',
  synergy: '协同进化',
  fallback: '战地补给',
};

export function SkillPickerModal({
  offers,
  level,
  pendingLevelUps,
  rerollsLeft,
  onPick,
  onReroll,
}: SkillPickerModalProps) {
  if (offers.length === 0) return null;

  return (
    <div
      className="df-modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label="升级三选一"
      data-testid="skill-picker-modal"
    >
      <div className="df-modal-panel df-picker-panel">
        <div className="df-picker-head">
          <span className="df-picker-level-pill">
            <IconChevronUp size={13} color="#fef08a" />
            <span>等级提升 LV.{level}</span>
            {pendingLevelUps > 1 && <span>· 待选 ×{pendingLevelUps}</span>}
          </span>
          <h2 className="df-picker-title">选择战术强化</h2>
          <p className="df-picker-sub">点击任意卡牌立即装配并继续战斗</p>
        </div>

        <div className="df-picker-cards">
          {offers.map((offer, idx) => {
            const isSynergy = offer.kind === 'synergy' || offer.rarity === 'gold';
            const elemVis = offer.element ? ELEMENT_VISUALS[offer.element] : null;
            const customGlyph = !isSynergy ? IconCardGlyph({ cardId: offer.cardId, size: 20 }) : null;
            const accentColor =
              offer.kind === 'gun_upgrade'
                ? offer.rarity === 'purple'
                  ? '#c084fc'
                  : '#38bdf8'
                : offer.kind === 'fallback'
                  ? '#4ade80'
                  : elemVis?.color ?? '#e2e8f0';
            const stackText =
              offer.maxStacks === null
                ? `${offer.currentStacks} / ∞`
                : `${offer.currentStacks}/${offer.maxStacks}`;

            return (
              <button
                key={offer.cardId}
                type="button"
                className={`df-offer-card rarity-${offer.rarity}`}
                style={{ animationDelay: `${idx * 55}ms` }}
                onClick={() => onPick(offer.cardId)}
                data-testid={`offer-card-${offer.cardId}`}
              >
                {/* Top Quality Metallic Trim Strip */}
                <span className={`df-offer-trim rarity-${offer.rarity}`} aria-hidden="true" />

                {isSynergy && (
                  <span className="df-synergy-corner-ribbon">
                    <IconSparkle size={10} color="#1c1002" />
                    <span>协同进化</span>
                  </span>
                )}

                <div className="df-offer-top">
                  <div className="df-offer-title-row">
                    <span
                      className={`df-offer-icon ${isSynergy ? 'is-synergy' : ''}`}
                      style={
                        isSynergy
                          ? {
                              background: 'radial-gradient(circle, rgba(250, 204, 21, 0.35), rgba(180, 83, 9, 0.25))',
                              border: '1.5px solid #facc15',
                              boxShadow: '0 0 16px rgba(250, 204, 21, 0.5)',
                            }
                          : customGlyph
                            ? {
                                background: `radial-gradient(circle, ${accentColor}30, rgba(11, 17, 29, 0.92))`,
                                border: `1.5px solid ${accentColor}99`,
                                boxShadow: `0 0 12px ${accentColor}38`,
                              }
                            : elemVis
                              ? {
                                  background: `radial-gradient(circle, ${elemVis.bg}, rgba(11, 17, 29, 0.92))`,
                                  border: `1.5px solid ${elemVis.border}`,
                                  boxShadow: `0 0 12px ${elemVis.color}38`,
                                }
                              : {
                                  background: 'rgba(148, 163, 184, 0.16)',
                                  border: '1.5px solid rgba(148, 163, 184, 0.45)',
                                }
                      }
                    >
                      {isSynergy ? (
                        <IconSparkle size={20} color="#fde047" />
                      ) : customGlyph ? (
                        customGlyph
                      ) : offer.element ? (
                        <IconElement element={offer.element} size={20} color={elemVis?.color} />
                      ) : (
                        <IconElement element="physical" size={18} color="#e2e8f0" />
                      )}
                    </span>

                    <div className="df-offer-title-block">
                      <span className="df-offer-name">{offer.title}</span>
                      <div className="df-offer-meta-row">
                        <span
                          className="df-tag-pill"
                          style={{
                            background: isSynergy
                              ? 'rgba(250, 204, 21, 0.22)'
                              : 'rgba(51, 65, 85, 0.65)',
                            borderColor: isSynergy
                              ? 'rgba(250, 204, 21, 0.72)'
                              : 'rgba(100, 116, 139, 0.45)',
                            color: isSynergy ? '#fef08a' : '#e2e8f0',
                          }}
                        >
                          {KIND_LABELS[offer.kind] ?? RARITY_LABELS[offer.rarity]}
                        </span>

                        {elemVis && offer.element && (
                          <span
                            className="df-tag-pill"
                            style={{
                              background: elemVis.bg,
                              borderColor: elemVis.border,
                              color: elemVis.color,
                            }}
                          >
                            <IconElement element={offer.element} size={10} color={elemVis.color} />
                            <span>{elemVis.label}</span>
                          </span>
                        )}

                        <span className="df-stack-pill">层数 {stackText}</span>
                      </div>
                    </div>
                  </div>
                </div>

                <p className="df-offer-desc">{offer.description}</p>

                {offer.prereqLabels && offer.prereqLabels.length > 0 && (
                  <div className="df-offer-prereqs">
                    <span className="df-prereq-kicker">双前置激活链</span>
                    <div className="df-prereq-chain">
                      {offer.prereqLabels.map((label, i) => (
                        <span key={label} className="df-prereq-chain-group">
                          {i > 0 && <span className="df-prereq-plus">+</span>}
                          <span className="df-prereq-node">{label}</span>
                        </span>
                      ))}
                      <span className="df-prereq-arrow">→ 进化</span>
                    </div>
                  </div>
                )}
              </button>
            );
          })}
        </div>

        <button
          type="button"
          className="df-picker-reroll-btn"
          disabled={rerollsLeft <= 0}
          onClick={onReroll}
          data-testid="offer-reroll-btn"
        >
          {rerollsLeft > 0 ? (
            <span className="df-btn-inline">
              <IconRefresh size={14} color="#7dd3fc" />
              <span>免费换一批（剩余 {rerollsLeft} 次）</span>
            </span>
          ) : (
            '本局免费刷新次数已用完'
          )}
        </button>
      </div>
    </div>
  );
}
