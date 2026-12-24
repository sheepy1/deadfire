import type { CardId } from '../../data';
import type { SkillOffer } from '../../engine/types';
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
      <div className="df-modal-panel">
        <div className="df-picker-head">
          <span className="df-picker-level-pill">
            <span>⬆ 等级提升 LV.{level}</span>
            {pendingLevelUps > 1 && <span>· 待选 ×{pendingLevelUps}</span>}
          </span>
          <h2 className="df-picker-title">选择战术强化</h2>
          <p className="df-picker-sub">点击任意卡牌立即装配并继续战斗</p>
        </div>

        <div className="df-picker-cards">
          {offers.map((offer) => {
            const isSynergy = offer.kind === 'synergy' || offer.rarity === 'gold';
            const elemVis = offer.element ? ELEMENT_VISUALS[offer.element] : null;
            const stackText =
              offer.maxStacks === null
                ? `${offer.currentStacks} / ∞`
                : `${offer.currentStacks}/${offer.maxStacks}`;

            return (
              <button
                key={offer.cardId}
                type="button"
                className={`df-offer-card rarity-${offer.rarity}`}
                onClick={() => onPick(offer.cardId)}
                data-testid={`offer-card-${offer.cardId}`}
              >
                {isSynergy && (
                  <span className="df-synergy-corner-ribbon">★ 协同进化</span>
                )}

                <div className="df-offer-top">
                  <div className="df-offer-title-row">
                    <span
                      className="df-offer-icon"
                      style={
                        elemVis
                          ? {
                              background: elemVis.bg,
                              border: `1px solid ${elemVis.border}`,
                              color: elemVis.color,
                            }
                          : {
                              background: 'rgba(148, 163, 184, 0.16)',
                              border: '1px solid rgba(148, 163, 184, 0.45)',
                              color: '#e2e8f0',
                            }
                      }
                    >
                      {isSynergy ? '✦' : (elemVis?.glyph ?? '◈')}
                    </span>
                    <span className="df-offer-name">{offer.title}</span>
                  </div>
                </div>

                <div className="df-offer-meta-row">
                  <span
                    className="df-tag-pill"
                    style={{
                      background: isSynergy
                        ? 'rgba(250, 204, 21, 0.2)'
                        : 'rgba(51, 65, 85, 0.65)',
                      borderColor: isSynergy
                        ? 'rgba(250, 204, 21, 0.7)'
                        : 'rgba(100, 116, 139, 0.45)',
                      color: isSynergy ? '#fef08a' : '#e2e8f0',
                    }}
                  >
                    {KIND_LABELS[offer.kind] ?? RARITY_LABELS[offer.rarity]}
                  </span>

                  {elemVis && (
                    <span
                      className="df-tag-pill"
                      style={{
                        background: elemVis.bg,
                        borderColor: elemVis.border,
                        color: elemVis.color,
                      }}
                    >
                      {elemVis.glyph} {elemVis.label}
                    </span>
                  )}

                  <span className="df-stack-pill">层数 {stackText}</span>
                </div>

                <p className="df-offer-desc">{offer.description}</p>

                {offer.prereqLabels && offer.prereqLabels.length > 0 && (
                  <div className="df-offer-prereqs">
                    <span>前置达成：</span>
                    {offer.prereqLabels.map((label) => (
                      <span key={label} className="df-stack-pill">
                        {label}
                      </span>
                    ))}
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
          {rerollsLeft > 0
            ? `↻ 免费换一批（剩余 ${rerollsLeft} 次）`
            : '本局免费刷新次数已用完'}
        </button>
      </div>
    </div>
  );
}
