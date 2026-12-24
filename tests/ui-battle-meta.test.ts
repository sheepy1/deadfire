import React, { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';

// vitest.config.ts runs without @vitejs/plugin-react, so esbuild emits classic React.createElement for .tsx imports
(globalThis as unknown as { React: typeof React }).React = React;
import {
  ACTIVE_SKILLS,
  ACTIVE_SKILL_MAP,
  CORES,
  FALLBACK_CARDS,
  GUN_UPGRADES,
  SKILL_UPGRADES,
  SKILL_UPGRADE_MAP,
  SYNERGIES,
  type SkillUpgradeId,
} from '../src/data';
import type { BattleSnapshot, SkillOffer } from '../src/engine/types';
import { createInitialProfile } from '../src/meta';
import { BattleHud } from '../src/ui/battle/BattleHud';
import {
  ELEMENT_VISUALS,
  RARITY_LABELS,
  TIER_BADGE_LABELS,
  getExclusiveWithLabel,
  getTierBadgeLabel,
  getUnlocksBranchLabel,
  isKnownCardId,
  isSynergyOffer,
  isUltimateBranchOffer,
  resolveCardInfo,
  resolveDamageSource,
  resolveOfferTier,
} from '../src/ui/battle/battleMeta';
import {
  SkillPickerModal,
  resolveCardSkillIcon,
  resolveOfferSkillIcon,
} from '../src/ui/battle/SkillPickerModal';
import { ArmoryTab } from '../src/ui/lobby/ArmoryTab';
import { IconCardGlyph } from '../src/ui/lobby/TacticalIcons';

const FORBIDDEN_PLAYER_JARGON_RE = /px|ATK|CDR|MaxHP|DPS|gunMult|T0|落盘|triggerY/i;

function stripHtml(html: string): string {
  return html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
}

function makeBaseSnapshot(overrides?: Partial<BattleSnapshot>): BattleSnapshot {
  return {
    tick: 120,
    elapsedSec: 20,
    mode: 'campaign',
    stageId: 1,
    phase: 'running',
    wallHp: 1000,
    maxWallHp: 1000,
    wallImmuneHitsLeft: 0,
    wallInvulnSec: 0,
    pulseAvailable: true,
    wave: 2,
    totalWaves: 10,
    wavesCleared: 1,
    level: 4,
    exp: 50,
    expToNext: 120,
    pendingLevelUps: 0,
    rerollsLeft: 2,
    offers: [],
    turretAngle: -Math.PI / 2,
    turretSkinId: 'standard_rifle',
    equippedCoreId: 'core_bastion',
    focusTargetId: null,
    focusTargetX: 270,
    focusTargetY: 300,
    focusRemainingSec: 0,
    focusOutOfGunRange: false,
    effectiveGunTriggerY: 260,
    effectiveCarTriggerY: 420,
    activeSkills: [
      {
        skillId: 'armored_car',
        rank: 2,
        cooldownRemaining: 0,
        cooldownTotal: 5.8,
        standby: true,
        effectiveTriggerY: 420,
      },
      {
        skillId: 'thermobaric',
        rank: 1,
        cooldownRemaining: 1.5,
        cooldownTotal: 3.4,
        standby: false,
        effectiveTriggerY: 165,
      },
    ],
    pickedCards: {
      armored_car: 1,
      car_patrol: 1,
      car_branch_dozer: 1,
      gun_range: 1,
    },
    synergiesTriggered: [],
    enemies: [],
    projectiles: [],
    hazards: [],
    kills: 42,
    currentDps: 215,
    peakDps: 420,
    damageBySource: { gun: 1200, armored_car: 800 },
    wallHpLostTotal: 0,
    bossActive: null,
    summary: null,
    ...overrides,
  };
}

describe('M7-B battleMeta, skill tree UI, icons, and ArmoryTab', () => {
  it('resolves all 42 skill tree cards (7 T1 blue + 21 T2 + 14 T3 amber), 9 gun cards, 24 synergies, and 3 fallbacks', () => {
    for (const active of ACTIVE_SKILLS) {
      expect(isKnownCardId(active.id)).toBe(true);
      const info = resolveCardInfo(active.id);
      expect(info.name).toBe(active.name);
      expect(info.rarity).toBe('blue');
      expect(info.tier).toBe(1);
      expect(info.element).toBe(active.element);
      expect(resolveCardSkillIcon(active.id)).toBe(active.id);
    }

    const t2Cards = SKILL_UPGRADES.filter((u) => u.tier === 2);
    const t3Cards = SKILL_UPGRADES.filter((u) => u.tier === 3);
    expect(t2Cards).toHaveLength(21);
    expect(t3Cards).toHaveLength(14);

    for (const up of SKILL_UPGRADES) {
      expect(isKnownCardId(up.id)).toBe(true);
      const info = resolveCardInfo(up.id);
      expect(info.name).toBe(up.name);
      expect(info.rarity).toBe(up.rarity);
      expect(info.tier).toBe(up.tier);
      expect(resolveCardSkillIcon(up.id)).toBe(up.skillId);
      // Defensive damage source attribution maps back to parent active skill name
      const dmgSrc = resolveDamageSource(up.id);
      expect(dmgSrc.label).toBe(ACTIVE_SKILL_MAP[up.skillId].name);
    }

    for (const gun of GUN_UPGRADES) {
      expect(isKnownCardId(gun.id)).toBe(true);
      const info = resolveCardInfo(gun.id);
      expect(info.name).toBe(gun.name);
      expect(info.rarity).toBe(gun.rarity);
      expect(resolveCardSkillIcon(gun.id)).toBe('gun');
    }

    for (const syn of SYNERGIES) {
      expect(isKnownCardId(syn.id)).toBe(true);
      const info = resolveCardInfo(syn.id);
      expect(info.name).toBe(syn.name);
      expect(info.rarity).toBe('gold');
      expect(resolveCardSkillIcon(syn.id)).not.toBeNull();
    }

    for (const fb of FALLBACK_CARDS) {
      expect(isKnownCardId(fb.id)).toBe(true);
      const info = resolveCardInfo(fb.id);
      expect(info.name).toBe(fb.name);
      expect(info.rarity).toBe(fb.rarity);
    }
  });

  it('derives T2 unlocksBranchLabel and T3 exclusiveWithLabel symmetrically with offer-field priority', () => {
    let prereqCount = 0;
    for (const up of SKILL_UPGRADES.filter((u) => u.tier === 2)) {
      const unlocks = getUnlocksBranchLabel(up.id);
      const expected = SKILL_UPGRADES.find((b) => b.tier === 3 && b.prereqUpgradeId === up.id);
      if (expected) {
        prereqCount += 1;
        expect(unlocks).toBe(expected.name);
        expect(getTierBadgeLabel(2, true)).toBe('进阶前置');
      } else {
        expect(unlocks).toBeUndefined();
        expect(getTierBadgeLabel(2, false)).toBe('进阶改造');
      }
    }
    expect(prereqCount).toBe(14);
    expect(getUnlocksBranchLabel('thermo_radius', '自定义分支')).toBe('自定义分支');
    expect(getUnlocksBranchLabel('thermo_radius', '')).toBeUndefined();
    expect(getUnlocksBranchLabel('thermo_radius', '   ')).toBeUndefined();
    expect(getUnlocksBranchLabel('thermo_radius', undefined, 2)).toBeUndefined();
    expect(getUnlocksBranchLabel('thermo_radius', '', 2)).toBeUndefined();
    expect(getUnlocksBranchLabel('thermo_radius', '封路油海', 2)).toBe('封路油海');
    expect(getUnlocksBranchLabel('thermo_radius', undefined, undefined)).toBe('封路油海');

    const t3List = SKILL_UPGRADES.filter((u) => u.tier === 3);
    for (const branch of t3List) {
      const siblingLabel = getExclusiveWithLabel(branch.id);
      expect(siblingLabel).toBeTruthy();
      const sibling = t3List.find(
        (other) => other.exclusiveGroup === branch.exclusiveGroup && other.id !== branch.id,
      );
      expect(sibling).toBeDefined();
      expect(siblingLabel).toBe(sibling!.name);
      // Symmetry check
      expect(getExclusiveWithLabel(sibling!.id)).toBe(branch.name);
    }
    expect(getExclusiveWithLabel('thermo_branch_fuel', '覆盖互斥名')).toBe('覆盖互斥名');
  });

  it('strictly separates golden synergies (kind === synergy) from amber T3 ultimate branches', () => {
    const t3Offer: SkillOffer = {
      cardId: 'thermo_branch_fuel',
      kind: 'skill_upgrade',
      rarity: 'amber',
      title: '封路油海',
      description: SKILL_UPGRADE_MAP.thermo_branch_fuel.description,
      element: 'fire',
      currentStacks: 0,
      maxStacks: 1,
      parentSkillId: 'thermobaric',
    };

    const synOffer: SkillOffer = {
      cardId: 'syn_thermo_nova',
      kind: 'synergy',
      rarity: 'gold',
      title: '超新星爆燃',
      description: SYNERGIES.find((s) => s.id === 'syn_thermo_nova')!.description,
      element: 'fire',
      currentStacks: 0,
      maxStacks: 1,
      prereqLabels: ['冲击扩容', '铝热残焰'],
    };

    const rogueGoldNonSynergy: SkillOffer = {
      cardId: 'thermo_radius',
      kind: 'skill_upgrade',
      rarity: 'gold',
      title: '冲击扩容',
      description: SKILL_UPGRADE_MAP.thermo_radius.description,
      element: 'fire',
      currentStacks: 0,
      maxStacks: 2,
      parentSkillId: 'thermobaric',
    };

    expect(isSynergyOffer(synOffer)).toBe(true);
    expect(isUltimateBranchOffer(synOffer)).toBe(false);

    expect(isSynergyOffer(t3Offer)).toBe(false);
    expect(isUltimateBranchOffer(t3Offer)).toBe(true);
    expect(resolveOfferTier(t3Offer)).toBe(3);
    expect(resolveOfferSkillIcon(t3Offer)).toBe('thermobaric');

    // Even if a non-synergy offer had rarity 'gold', kind !== 'synergy' must NOT classify as synergy
    expect(isSynergyOffer(rogueGoldNonSynergy)).toBe(false);
  });

  it('provides SVG tactical icons for gun_range, car_patrol, all 14 T3 branches, and 2 new gem affixes', () => {
    const t3Ids: SkillUpgradeId[] = SKILL_UPGRADES.filter((u) => u.tier === 3).map((u) => u.id);
    const requiredGlyphIds = [
      'gun_range',
      'car_patrol',
      'gun_range_pct',
      'trigger_zone_expand',
      ...t3Ids,
    ];

    for (const id of requiredGlyphIds) {
      const node = IconCardGlyph({ cardId: id, size: 22 });
      expect(node, `Missing IconCardGlyph for ${id}`).not.toBeNull();
      const markup = renderToStaticMarkup(createElement('div', null, node));
      expect(markup).toContain('<svg');
    }
  });

  it('renders SkillPickerModal with distinct T3 amber warning bar, T2 unlocks preview, and gold synergy separation', () => {
    const offers: SkillOffer[] = [
      {
        cardId: 'thermo_branch_fuel',
        kind: 'skill_upgrade',
        rarity: 'amber',
        title: '封路油海',
        description: SKILL_UPGRADE_MAP.thermo_branch_fuel.description,
        element: 'fire',
        currentStacks: 0,
        maxStacks: 1,
        parentSkillId: 'thermobaric',
      },
      {
        cardId: 'car_fleet',
        kind: 'skill_upgrade',
        rarity: 'purple',
        title: '钢铁车队',
        description: SKILL_UPGRADE_MAP.car_fleet.description,
        element: 'physical',
        currentStacks: 0,
        maxStacks: 2,
        parentSkillId: 'armored_car',
      },
      {
        cardId: 'syn_thermo_nova',
        kind: 'synergy',
        rarity: 'gold',
        title: '超新星爆燃',
        description: SYNERGIES.find((s) => s.id === 'syn_thermo_nova')!.description,
        element: 'fire',
        currentStacks: 0,
        maxStacks: 1,
        prereqLabels: ['冲击扩容', '铝热残焰'],
      },
    ];

    const html = renderToStaticMarkup(
      createElement(SkillPickerModal, {
        offers,
        level: 4,
        pendingLevelUps: 1,
        rerollsLeft: 2,
        onPick: () => {},
        onReroll: () => {},
      }),
    );

    expect(html).toContain('df-branch-corner-ribbon');
    expect(html).toContain('终极分支');
    expect(html).toContain('抉择分支 · 选后本局不再出现「子母爆弹」');
    expect(html).toContain('可解锁分支：钢铁推土墙');
    expect(html).toContain('df-synergy-corner-ribbon');
    expect(html).toContain('双前置激活链');

    const plainText = stripHtml(html);
    expect(FORBIDDEN_PLAYER_JARGON_RE.test(plainText)).toBe(false);

    // Hard negative assertion: T3 amber card alone NEVER triggers golden synergy ribbon or chain
    const t3OnlyHtml = renderToStaticMarkup(
      createElement(SkillPickerModal, {
        offers: [offers[0]],
        level: 4,
        pendingLevelUps: 1,
        rerollsLeft: 2,
        onPick: () => {},
        onReroll: () => {},
      }),
    );
    expect(t3OnlyHtml).toContain('df-branch-corner-ribbon');
    expect(t3OnlyHtml).toContain('终极分支');
    expect(t3OnlyHtml).not.toContain('df-synergy-corner-ribbon');
    expect(t3OnlyHtml).not.toContain('协同进化');
    expect(t3OnlyHtml).not.toContain('双前置激活链');

    // Hard negative assertion: non-synergy card with gold rarity NEVER triggers synergy styling
    const rogueGoldHtml = renderToStaticMarkup(
      createElement(SkillPickerModal, {
        offers: [
          {
            cardId: 'gun_range',
            kind: 'gun_upgrade',
            rarity: 'gold',
            title: '精密长管',
            description: '延伸步枪有效射程',
            element: 'physical',
            currentStacks: 0,
            maxStacks: 2,
          },
        ],
        level: 4,
        pendingLevelUps: 1,
        rerollsLeft: 2,
        onPick: () => {},
        onReroll: () => {},
      }),
    );
    expect(rogueGoldHtml).not.toContain('df-synergy-corner-ribbon');
    expect(rogueGoldHtml).not.toContain('协同进化');
    expect(rogueGoldHtml).not.toContain('df-offer-trim rarity-gold is-synergy');
    expect(html).toContain('df-offer-trim rarity-gold is-synergy');
  });

  it('respects v2 T2 unlocksBranchLabel suppression while preserving legacy static fallback', () => {
    const baseT2Offer: SkillOffer = {
      cardId: 'thermo_radius',
      kind: 'skill_upgrade',
      rarity: 'blue',
      title: '冲击扩容',
      description: SKILL_UPGRADE_MAP.thermo_radius.description,
      element: 'fire',
      currentStacks: 1,
      maxStacks: 2,
      parentSkillId: 'thermobaric',
    };

    // v2 T2 offer with downstream suppressed (unlocksBranchLabel: undefined)
    const v2SuppressedUndefinedHtml = renderToStaticMarkup(
      createElement(SkillPickerModal, {
        offers: [{ ...baseT2Offer, tier: 2, unlocksBranchLabel: undefined }],
        level: 6,
        pendingLevelUps: 1,
        rerollsLeft: 2,
        onPick: () => {},
        onReroll: () => {},
      }),
    );
    expect(v2SuppressedUndefinedHtml).toContain('进阶改造');
    expect(v2SuppressedUndefinedHtml).not.toContain('进阶前置');
    expect(v2SuppressedUndefinedHtml).not.toContain('可解锁分支：');

    // v2 T2 offer with explicit empty string (unlocksBranchLabel: '')
    const v2SuppressedEmptyHtml = renderToStaticMarkup(
      createElement(SkillPickerModal, {
        offers: [{ ...baseT2Offer, tier: 2, unlocksBranchLabel: '' }],
        level: 6,
        pendingLevelUps: 1,
        rerollsLeft: 2,
        onPick: () => {},
        onReroll: () => {},
      }),
    );
    expect(v2SuppressedEmptyHtml).toContain('进阶改造');
    expect(v2SuppressedEmptyHtml).not.toContain('进阶前置');
    expect(v2SuppressedEmptyHtml).not.toContain('可解锁分支：');

    // v2 T2 offer with active downstream T3 preview
    const v2ActiveBranchHtml = renderToStaticMarkup(
      createElement(SkillPickerModal, {
        offers: [{ ...baseT2Offer, tier: 2, unlocksBranchLabel: '封路油海' }],
        level: 4,
        pendingLevelUps: 1,
        rerollsLeft: 2,
        onPick: () => {},
        onReroll: () => {},
      }),
    );
    expect(v2ActiveBranchHtml).toContain('进阶前置');
    expect(v2ActiveBranchHtml).toContain('可解锁分支：封路油海');
    expect(v2ActiveBranchHtml).not.toContain('进阶改造');

    // Legacy offer (tier: undefined, unlocksBranchLabel: undefined) uses static fallback cleanly
    const legacyHtml = renderToStaticMarkup(
      createElement(SkillPickerModal, {
        offers: [{ ...baseT2Offer, tier: undefined, unlocksBranchLabel: undefined }],
        level: 4,
        pendingLevelUps: 1,
        rerollsLeft: 2,
        onPick: () => {},
        onReroll: () => {},
      }),
    );
    expect(legacyHtml).toContain('进阶前置');
    expect(legacyHtml).toContain('可解锁分支：封路油海');
  });

  it('renders BattleHud standby slot, compact single-line Boss shield bar, pause picked amber chips, and out-of-range focus hint with zero jargon', () => {
    const snapshot = makeBaseSnapshot({
      focusTargetId: 99,
      focusRemainingSec: 2.4,
      focusOutOfGunRange: true,
      bossActive: {
        id: 77,
        kind: 'boss_cryo_titan',
        name: '极寒巨像',
        hp: 42000,
        maxHp: 80000,
        shieldHp: 12000,
        maxShieldHp: 20000,
      },
    });

    const html = renderToStaticMarkup(
      createElement(BattleHud, {
        snapshot,
        speed: 1,
        paused: true,
        muted: false,
        onToggleSpeed: () => {},
        onTogglePause: () => {},
        onToggleMute: () => {},
        onRestart: () => {},
        onRetreat: () => {},
      }),
    );

    expect(html).toContain('is-standby');
    expect(html).toContain('警戒待命');
    expect(html).toContain('df-boss-bar-wrap has-shield');
    expect(html).toContain('data-testid="hud-boss-shield"');
    expect(html).toContain('极寒巨像');
    expect(html).toContain('data-testid="hud-focus-range-hint"');
    expect(html).toContain('目标尚在步枪射程外 · 远程技能可先手锁定');
    expect(html).toContain('df-picked-chip rarity-amber');
    expect(html).toContain('钢铁推土墙');
    expect(html).toContain('精密长管');

    const plainText = stripHtml(html);
    expect(FORBIDDEN_PLAYER_JARGON_RE.test(plainText)).toBe(false);
  });

  it('renders ArmoryTab reading all 4 core affinity descriptions and skills directly from CORES with zero jargon', () => {
    const profile = createInitialProfile(1700000000000, '2026-12-24');
    const html = renderToStaticMarkup(
      createElement(ArmoryTab, {
        profile,
        totalWallHp: 1000,
        busy: false,
        onDispatch: async () => ({ ok: true, profile }),
        onOpenBoards: () => {},
        onFeedback: () => {},
      }),
    );

    for (const core of CORES) {
      expect(html).toContain(core.name);
      expect(html).toContain(core.description);
      const skill = ACTIVE_SKILL_MAP[core.startingSkillId];
      expect(html).toContain(`亲和 · ${skill.name}`);
    }

    const plainText = stripHtml(html);
    expect(FORBIDDEN_PLAYER_JARGON_RE.test(plainText)).toBe(false);
  });

  it('contains zero developer jargon across UI badge label maps', () => {
    const labels = [
      ...Object.values(RARITY_LABELS),
      ...Object.values(TIER_BADGE_LABELS),
      ...Object.values(ELEMENT_VISUALS).map((e) => e.label),
      getTierBadgeLabel(1),
      getTierBadgeLabel(2, true),
      getTierBadgeLabel(2, false),
      getTierBadgeLabel(3),
    ];
    for (const label of labels) {
      expect(FORBIDDEN_PLAYER_JARGON_RE.test(label)).toBe(false);
    }
  });
});
