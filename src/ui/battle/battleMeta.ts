import {
  ACTIVE_SKILL_MAP,
  FALLBACK_CARD_MAP,
  GUN_UPGRADE_MAP,
  SKILL_UPGRADES,
  SKILL_UPGRADE_MAP,
  SYNERGY_MAP,
  type ActiveSkillId,
  type CardId,
  type CardRarity,
  type ElementType,
  type FallbackCardId,
  type GunUpgradeId,
  type SkillUpgradeDef,
  type SkillUpgradeId,
  type SynergyId,
} from '../../data';
import type { SkillOffer } from '../../engine/types';

export interface ElementVisual {
  label: string;
  color: string;
  bg: string;
  border: string;
  glyph: string;
}

export const ELEMENT_VISUALS: Readonly<Record<ElementType, ElementVisual>> = {
  fire: {
    label: '烈焰',
    color: '#ff6b2b',
    bg: 'rgba(255, 107, 43, 0.16)',
    border: 'rgba(255, 107, 43, 0.5)',
    glyph: '🔥',
  },
  ice: {
    label: '极寒',
    color: '#38bdf8',
    bg: 'rgba(56, 189, 248, 0.16)',
    border: 'rgba(56, 189, 248, 0.5)',
    glyph: '❄',
  },
  electric: {
    label: '雷霆',
    color: '#a855f7',
    bg: 'rgba(168, 85, 247, 0.16)',
    border: 'rgba(168, 85, 247, 0.5)',
    glyph: '⚡',
  },
  energy: {
    label: '高能',
    color: '#ec4899',
    bg: 'rgba(236, 72, 153, 0.16)',
    border: 'rgba(236, 72, 153, 0.5)',
    glyph: '✦',
  },
  wind: {
    label: '疾风',
    color: '#2dd4bf',
    bg: 'rgba(45, 212, 191, 0.16)',
    border: 'rgba(45, 212, 191, 0.5)',
    glyph: '🌀',
  },
  physical: {
    label: '物理',
    color: '#cbd5e1',
    bg: 'rgba(203, 213, 225, 0.14)',
    border: 'rgba(203, 213, 225, 0.42)',
    glyph: '◈',
  },
  ordnance: {
    label: '军械',
    color: '#f59e0b',
    bg: 'rgba(245, 158, 11, 0.16)',
    border: 'rgba(245, 158, 11, 0.5)',
    glyph: '❖',
  },
};

export const RARITY_LABELS: Readonly<Record<CardRarity, string>> = {
  green: '战术补给',
  blue: '精良强化',
  purple: '史诗强化',
  amber: '终极分支',
  gold: '协同进化',
};

export const TIER_BADGE_LABELS: Readonly<Record<1 | 2 | 3, string>> = {
  1: '基础技能',
  2: '进阶改造',
  3: '终极分支',
};

/** Precomputed lookup: T2 prerequisite cardId -> downstream T3 ultimate branch def */
const PREREQ_TO_BRANCH_MAP: Readonly<Record<string, SkillUpgradeDef>> = (() => {
  const map: Record<string, SkillUpgradeDef> = {};
  for (let i = 0; i < SKILL_UPGRADES.length; i++) {
    const up = SKILL_UPGRADES[i];
    if (up.tier === 3 && up.prereqUpgradeId) {
      map[up.prereqUpgradeId] = up;
    }
  }
  return map;
})();

/** Precomputed lookup: T3 branch cardId -> mutually exclusive sibling branch Chinese name */
const EXCLUSIVE_SIBLING_MAP: Readonly<Record<string, string>> = (() => {
  const byGroup = new Map<string, SkillUpgradeDef[]>();
  for (let i = 0; i < SKILL_UPGRADES.length; i++) {
    const up = SKILL_UPGRADES[i];
    if (!up.exclusiveGroup) continue;
    const list = byGroup.get(up.exclusiveGroup);
    if (list) {
      list.push(up);
    } else {
      byGroup.set(up.exclusiveGroup, [up]);
    }
  }
  const map: Record<string, string> = {};
  for (const siblings of byGroup.values()) {
    for (let i = 0; i < siblings.length; i++) {
      const current = siblings[i];
      const others = siblings
        .filter((s) => s.id !== current.id)
        .map((s) => s.name);
      if (others.length > 0) {
        map[current.id] = others.join(' / ');
      }
    }
  }
  return map;
})();

export function resolveOfferTier(
  offer: Pick<SkillOffer, 'cardId' | 'kind' | 'tier'>,
): 1 | 2 | 3 | undefined {
  if (offer.tier === 1 || offer.tier === 2 || offer.tier === 3) {
    return offer.tier;
  }
  if (offer.kind === 'active_skill' || offer.cardId in ACTIVE_SKILL_MAP) {
    return 1;
  }
  const up = SKILL_UPGRADE_MAP[offer.cardId as SkillUpgradeId];
  if (up) {
    return up.tier;
  }
  return undefined;
}

export function getUnlocksBranchLabel(
  cardId: string,
  offerLabel?: string,
  offerTier?: 1 | 2 | 3,
): string | undefined {
  if (offerLabel !== undefined) {
    const trimmed = offerLabel.trim();
    return trimmed.length > 0 ? trimmed : undefined;
  }
  if (offerTier !== undefined) {
    return undefined;
  }
  return PREREQ_TO_BRANCH_MAP[cardId]?.name;
}

export function getExclusiveWithLabel(
  cardId: string,
  offerLabel?: string,
): string | undefined {
  if (offerLabel && offerLabel.trim().length > 0) {
    return offerLabel.trim();
  }
  return EXCLUSIVE_SIBLING_MAP[cardId];
}

export function getTierBadgeLabel(
  tier: 1 | 2 | 3,
  hasDownstreamBranch = false,
): string {
  if (tier === 2 && hasDownstreamBranch) {
    return '进阶前置';
  }
  return TIER_BADGE_LABELS[tier];
}

export function isSynergyOffer(offer: Pick<SkillOffer, 'kind'>): boolean {
  return offer.kind === 'synergy';
}

export function isUltimateBranchOffer(
  offer: Pick<SkillOffer, 'cardId' | 'kind' | 'rarity' | 'tier'>,
): boolean {
  if (offer.kind === 'synergy') return false;
  return offer.rarity === 'amber' || resolveOfferTier(offer) === 3;
}

export function formatCompact(value: number): string {
  const n = Math.max(0, Math.round(value));
  if (n >= 100_000_000) return `${(n / 100_000_000).toFixed(2)}亿`;
  if (n >= 10_000) return `${(n / 10_000).toFixed(1)}万`;
  return n.toLocaleString('en-US');
}

export function formatDuration(seconds: number): string {
  const total = Math.max(0, Math.floor(seconds));
  const mins = Math.floor(total / 60);
  const secs = total % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

export interface CardSummaryInfo {
  id: string;
  name: string;
  rarity: CardRarity;
  element?: ElementType;
  tier?: 1 | 2 | 3;
  categoryLabel: string;
  sortOrder: number;
}

export function resolveCardInfo(cardId: string): CardSummaryInfo {
  const syn = SYNERGY_MAP[cardId as SynergyId];
  if (syn) {
    return {
      id: cardId,
      name: syn.name,
      rarity: 'gold',
      element: syn.element,
      categoryLabel: '协同',
      sortOrder: 0,
    };
  }
  const active = ACTIVE_SKILL_MAP[cardId as ActiveSkillId];
  if (active) {
    return {
      id: cardId,
      name: active.name,
      rarity: active.rarity,
      element: active.element,
      tier: active.tier,
      categoryLabel: '技能',
      sortOrder: 2,
    };
  }
  const gun = GUN_UPGRADE_MAP[cardId as GunUpgradeId];
  if (gun) {
    return {
      id: cardId,
      name: gun.name,
      rarity: gun.rarity,
      element: 'physical',
      categoryLabel: '步枪',
      sortOrder: 3,
    };
  }
  const skillUp = SKILL_UPGRADE_MAP[cardId as SkillUpgradeId];
  if (skillUp) {
    const parent = ACTIVE_SKILL_MAP[skillUp.skillId];
    return {
      id: cardId,
      name: skillUp.name,
      rarity: skillUp.rarity,
      element: parent?.element,
      tier: skillUp.tier,
      categoryLabel:
        skillUp.tier === 3
          ? `${parent?.name ?? '技能'}·终极分支`
          : (parent?.name ?? '强化'),
      sortOrder: skillUp.tier === 3 ? 1 : 4,
    };
  }
  const fb = FALLBACK_CARD_MAP[cardId as FallbackCardId];
  if (fb) {
    return {
      id: cardId,
      name: fb.name,
      rarity: fb.rarity,
      categoryLabel: '补给',
      sortOrder: 5,
    };
  }
  return {
    id: cardId,
    name: cardId,
    rarity: 'blue',
    categoryLabel: '强化',
    sortOrder: 6,
  };
}

export interface DamageSourceInfo {
  key: string;
  label: string;
  color: string;
  glyph: string;
}

export function resolveDamageSource(sourceKey: string): DamageSourceInfo {
  if (sourceKey === 'gun' || sourceKey === 'main_gun' || sourceKey === 'rifle') {
    return { key: sourceKey, label: '先锋步枪', color: '#f8fafc', glyph: '⌖' };
  }
  if (sourceKey === 'wall_reflect' || sourceKey === 'reflect') {
    return { key: sourceKey, label: '防线电网反伤', color: '#a855f7', glyph: '⚡' };
  }
  if (sourceKey === 'burn') {
    return { key: sourceKey, label: '烈焰点燃', color: '#ff6b2b', glyph: '🔥' };
  }
  if (sourceKey === 'ice_shatter' || sourceKey === 'dry_ice_shatter') {
    return { key: sourceKey, label: '极寒冰碎', color: '#38bdf8', glyph: '❄' };
  }
  if (sourceKey === 'shock_arc' || sourceKey === 'shock_crit_arc') {
    return { key: sourceKey, label: '感电弹射', color: '#a855f7', glyph: '⚡' };
  }
  if (sourceKey === 'elemental_chaos' || sourceKey === 'syn_elemental_chaos') {
    return { key: sourceKey, label: '混沌元素坍缩', color: '#ec4899', glyph: '✦' };
  }

  const active = ACTIVE_SKILL_MAP[sourceKey as ActiveSkillId];
  if (active) {
    const vis = ELEMENT_VISUALS[active.element];
    return { key: sourceKey, label: active.name, color: vis.color, glyph: vis.glyph };
  }

  const skillUp = SKILL_UPGRADE_MAP[sourceKey as SkillUpgradeId];
  if (skillUp) {
    const parent = ACTIVE_SKILL_MAP[skillUp.skillId];
    if (parent) {
      const vis = ELEMENT_VISUALS[parent.element];
      return { key: sourceKey, label: parent.name, color: vis.color, glyph: vis.glyph };
    }
  }

  const syn = SYNERGY_MAP[sourceKey as SynergyId];
  if (syn) {
    const vis = ELEMENT_VISUALS[syn.element];
    return { key: sourceKey, label: syn.name, color: '#facc15', glyph: vis.glyph };
  }

  const gunUp = GUN_UPGRADE_MAP[sourceKey as GunUpgradeId];
  if (gunUp) {
    return { key: sourceKey, label: gunUp.name, color: '#e2e8f0', glyph: '⌖' };
  }

  return { key: sourceKey, label: sourceKey, color: '#94a3b8', glyph: '◈' };
}

export function isKnownCardId(id: string): id is CardId {
  return (
    id in ACTIVE_SKILL_MAP ||
    id in GUN_UPGRADE_MAP ||
    id in SKILL_UPGRADE_MAP ||
    id in SYNERGY_MAP ||
    id in FALLBACK_CARD_MAP
  );
}
