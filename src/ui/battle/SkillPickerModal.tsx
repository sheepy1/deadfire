import { useState } from 'react';
import {
  ACTIVE_SKILL_MAP,
  GUN_UPGRADE_MAP,
  SKILL_UPGRADE_MAP,
  SYNERGY_MAP,
  type CardId,
  type SkillUpgradeId,
  type SynergyId,
} from '../../data';
import type { SkillOffer } from '../../engine/types';
import { skillIconUrl, type SkillIconId } from '../../scene/atlasManifest';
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

/** Representative full-color skill icon mapping for all 24 synergies (compile-time exhaustive). */
export const SYNERGY_ICON_MAP: Readonly<Record<SynergyId, SkillIconId>> = {
  syn_spread_fire: 'thermobaric',
  syn_thermo_nova: 'thermobaric',
  syn_frost_rifle: 'dry_ice',
  syn_ice_shatter: 'dry_ice',
  syn_volt_rifle: 'emp_strike',
  syn_arc_storm: 'emp_strike',
  syn_melt_focus: 'beam_ray',
  syn_prism_beam: 'beam_ray',
  syn_overcharge_beam: 'beam_ray',
  syn_fire_tornado: 'cyclone',
  syn_blizzard_vortex: 'cyclone',
  syn_thunder_vortex: 'cyclone',
  syn_scorched_convoy: 'armored_car',
  syn_cryo_plow: 'armored_car',
  syn_tesla_ram: 'armored_car',
  syn_napalm_drone: 'drone_strike',
  syn_cryo_drone: 'drone_strike',
  syn_emp_swarm: 'drone_strike',
  syn_gatling_overdrive: 'gun',
  syn_shrapnel_storm: 'gun',
  syn_orbital_laser: 'beam_ray',
  syn_wind_blade: 'cyclone',
  syn_doomsday_convoy: 'armored_car',
  syn_elemental_chaos: 'beam_ray',
};

export function resolveSynergySkillIcon(synergyId: SynergyId): SkillIconId {
  const mapped = SYNERGY_ICON_MAP[synergyId];
  if (mapped) return mapped;
  const def = SYNERGY_MAP[synergyId];
  if (def) {
    for (const prereq of def.prereqs) {
      if (prereq in ACTIVE_SKILL_MAP) return prereq as SkillIconId;
      const skillUp = SKILL_UPGRADE_MAP[prereq as SkillUpgradeId];
      if (skillUp) return skillUp.skillId;
    }
    if (def.prereqs.some((prereq) => prereq in GUN_UPGRADE_MAP)) {
      return 'gun';
    }
  }
  return 'beam_ray';
}

export function resolveCardSkillIcon(cardId: string): SkillIconId | null {
  if (cardId in ACTIVE_SKILL_MAP) {
    return cardId as SkillIconId;
  }
  const skillUp = SKILL_UPGRADE_MAP[cardId as SkillUpgradeId];
  if (skillUp) {
    return skillUp.skillId;
  }
  if (cardId in GUN_UPGRADE_MAP) {
    return 'gun';
  }
  if (cardId in SYNERGY_MAP) {
    return resolveSynergySkillIcon(cardId as SynergyId);
  }
  return null;
}

export function resolveOfferSkillIcon(offer: SkillOffer): SkillIconId | null {
  switch (offer.kind) {
    case 'active_skill':
      return offer.cardId in ACTIVE_SKILL_MAP ? (offer.cardId as SkillIconId) : null;
    case 'skill_upgrade':
      if (offer.parentSkillId) return offer.parentSkillId;
      return SKILL_UPGRADE_MAP[offer.cardId as SkillUpgradeId]?.skillId ?? null;
    case 'gun_upgrade':
      return 'gun';
    case 'synergy':
      return resolveSynergySkillIcon(offer.cardId as SynergyId);
    case 'fallback':
    default:
      return null;
  }
}

export function SkillPickerModal({
  offers,
  level,
  pendingLevelUps,
  rerollsLeft,
  onPick,
  onReroll,
}: SkillPickerModalProps) {
  const [failedSrcs, setFailedSrcs] = useState<Record<string, true>>({});

  if (offers.length === 0) return null;

  const markFailed = (src: string) => {
    setFailedSrcs((prev) => (prev[src] ? prev : { ...prev, [src]: true }));
  };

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
            const skillIconId = resolveOfferSkillIcon(offer);
            const iconSrc = skillIconId ? skillIconUrl(skillIconId) : null;
            const showArt = Boolean(iconSrc && !failedSrcs[iconSrc]);
            const customGlyph = !isSynergy ? IconCardGlyph({ cardId: offer.cardId, size: 26 }) : null;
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
                      className={`df-offer-icon rarity-${offer.rarity} ${isSynergy ? 'is-synergy' : ''} ${showArt ? 'has-art' : ''}`}
                    >
                      <span
                        className="df-offer-icon-inner"
                        style={
                          !showArt
                            ? {
                                background: isSynergy
                                  ? 'radial-gradient(circle, rgba(250, 204, 21, 0.35), rgba(120, 53, 15, 0.72))'
                                  : `radial-gradient(circle, ${accentColor}34, rgba(11, 17, 29, 0.96))`,
                              }
                            : undefined
                        }
                      >
                        {showArt && iconSrc ? (
                          <img
                            src={iconSrc}
                            alt={offer.title}
                            className="df-offer-icon-img"
                            onError={() => markFailed(iconSrc)}
                          />
                        ) : isSynergy ? (
                          <IconSparkle size={26} color="#fde047" />
                        ) : customGlyph ? (
                          customGlyph
                        ) : offer.element ? (
                          <IconElement element={offer.element} size={26} color={elemVis?.color} />
                        ) : (
                          <IconElement element="physical" size={24} color="#e2e8f0" />
                        )}
                      </span>
                      {isSynergy && (
                        <span className="df-offer-icon-star" aria-hidden="true">
                          <IconSparkle size={11} color="#1c1002" />
                        </span>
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
