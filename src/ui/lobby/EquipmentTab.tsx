import { useMemo, useState } from 'react';
import {
  EQUIP_SLOT_DEFS,
  EQUIP_SLOT_MAP,
  GEM_RARITY_MAP,
  MAX_EQUIP_LEVEL,
  equipUnlockedSockets,
  equipUpgradeCost,
  type EquipSlot,
} from '../../data';
import type { GemInstance, PlayerProfile } from '../../meta';
import type { MetaCommand, MetaDispatchResult } from '../../platform/metaGateway';
import {
  formatAffixValue,
  formatNumber,
  getAffixLabel,
  getEquippedGemSet,
  isT0Affix,
  type UiSoundKind,
} from './format';

export interface EquipmentTabProps {
  profile: PlayerProfile;
  busy: boolean;
  onDispatch: (cmd: MetaCommand) => Promise<MetaDispatchResult>;
  onFeedback: (msg: string, tone?: 'info' | 'ok' | 'warn') => void;
  onPlayUiSound?: (kind: UiSoundKind) => void;
}

const SOCKET_UNLOCK_LEVELS = [1, 1, 5, 15, 30] as const;

export function EquipmentTab({
  profile,
  busy,
  onDispatch,
  onFeedback,
  onPlayUiSound,
}: EquipmentTabProps) {
  const [picker, setPicker] = useState<{ slot: EquipSlot; socketIndex: number } | null>(null);

  const gemByUid = useMemo(() => {
    const map = new Map<string, GemInstance>();
    for (const g of profile.gems) map.set(g.uid, g);
    return map;
  }, [profile.gems]);

  const equippedSet = useMemo(() => getEquippedGemSet(profile), [profile]);

  const handleUpgrade = async (slot: EquipSlot) => {
    const res = await onDispatch({ type: 'upgrade_equipment', slot });
    if (res.ok) {
      onPlayUiSound?.('upgrade');
      const nextLv = res.profile.equipment[slot].level;
      onFeedback(`${EQUIP_SLOT_MAP[slot].name}强化至 Lv.${nextLv}`, 'ok');
    }
  };

  const handleEquipGem = async (gemUid: string | null) => {
    if (!picker) return;
    const res = await onDispatch({
      type: 'equip_gem',
      slot: picker.slot,
      socketIndex: picker.socketIndex,
      gemUid,
    });
    if (res.ok) {
      onPlayUiSound?.('click');
      onFeedback(gemUid ? '宝石镶嵌成功' : '已卸下宝石', 'ok');
      setPicker(null);
    }
  };

  const pickerCandidates = useMemo(() => {
    if (!picker) return [];
    const slotEq = profile.equipment[picker.slot];
    const currentUid = slotEq.sockets[picker.socketIndex];
    const otherAffixes = new Set<string>();
    slotEq.sockets.forEach((uid, idx) => {
      if (idx === picker.socketIndex || !uid) return;
      const g = gemByUid.get(uid);
      if (g) otherAffixes.add(g.affixId);
    });

    return profile.gems
      .filter((g) => g.slot === picker.slot)
      .map((gem) => {
        const isCurrent = gem.uid === currentUid;
        const equippedIdx = slotEq.sockets.indexOf(gem.uid);
        const equippedElsewhere = equippedIdx !== -1 && equippedIdx !== picker.socketIndex;
        const duplicateAffix = !isCurrent && !equippedElsewhere && otherAffixes.has(gem.affixId);
        return { gem, isCurrent, equippedElsewhere, duplicateAffix };
      })
      .sort((a, b) => {
        if (a.isCurrent !== b.isCurrent) return a.isCurrent ? -1 : 1;
        if (a.duplicateAffix !== b.duplicateAffix) return a.duplicateAffix ? 1 : -1;
        const rankDiff =
          GEM_RARITY_MAP[b.gem.rarity].rank - GEM_RARITY_MAP[a.gem.rarity].rank;
        if (rankDiff !== 0) return rankDiff;
        const t0Diff = Number(isT0Affix(b.gem.affixId)) - Number(isT0Affix(a.gem.affixId));
        if (t0Diff !== 0) return t0Diff;
        return Number(equippedSet.has(a.gem.uid)) - Number(equippedSet.has(b.gem.uid));
      });
  }, [picker, profile.equipment, profile.gems, gemByUid, equippedSet]);

  const activeCurrentGem =
    picker && profile.equipment[picker.slot].sockets[picker.socketIndex]
      ? gemByUid.get(profile.equipment[picker.slot].sockets[picker.socketIndex]!) ?? null
      : null;

  return (
    <>
      {EQUIP_SLOT_DEFS.map((slotDef) => {
        const eq = profile.equipment[slotDef.slot];
        const lvDelta = Math.max(0, eq.level - 1);
        const isMax = eq.level >= MAX_EQUIP_LEVEL;
        const cost = equipUpgradeCost(eq.level);
        const canAfford =
          !isMax &&
          profile.currencies.gold >= cost.gold &&
          profile.currencies.blueprints >= cost.blueprints;
        const unlockedSockets = equipUnlockedSockets(eq.level);

        return (
          <div key={slotDef.slot} className="df-card df-equip-card">
            <div className="df-equip-head">
              <div>
                <h3 className="df-section-title">
                  {slotDef.name}{' '}
                  <span style={{ color: '#facc15', fontSize: 12 }}>
                    Lv.{eq.level}/{MAX_EQUIP_LEVEL}
                  </span>
                </h3>
                <div className="df-equip-stats">
                  {slotDef.atkPerLevel > 0 && (
                    <span>
                      攻击 +{slotDef.atkPerLevel * lvDelta}
                      {!isMax && (
                        <span style={{ color: '#4ade80' }}> (+{slotDef.atkPerLevel})</span>
                      )}
                    </span>
                  )}
                  {slotDef.wallHpPerLevel > 0 && (
                    <span>
                      城墙血 +{slotDef.wallHpPerLevel * lvDelta}
                      {!isMax && (
                        <span style={{ color: '#4ade80' }}> (+{slotDef.wallHpPerLevel})</span>
                      )}
                    </span>
                  )}
                </div>
              </div>

              <button
                type="button"
                className={`df-btn df-btn--sm ${canAfford ? 'df-btn--gold' : ''}`}
                disabled={!canAfford || busy}
                onClick={() => void handleUpgrade(slotDef.slot)}
              >
                {isMax
                  ? '已满级'
                  : `强化 · ${formatNumber(cost.gold)}金 ${cost.blueprints}图`}
              </button>
            </div>

            {/* 5 Gem Sockets */}
            <div className="df-socket-row">
              {eq.sockets.map((uid, idx) => {
                const unlocked = idx < unlockedSockets;
                const gem = uid ? gemByUid.get(uid) : null;
                const rarityDef = gem ? GEM_RARITY_MAP[gem.rarity] : null;
                const t0 = gem ? isT0Affix(gem.affixId) : false;

                if (!unlocked) {
                  return (
                    <button
                      key={idx}
                      type="button"
                      disabled
                      className="df-socket-btn df-socket-btn--locked"
                      title={`Lv.${SOCKET_UNLOCK_LEVELS[idx]} 解锁`}
                    >
                      <span>🔒</span>
                      <span className="df-socket-affix">Lv.{SOCKET_UNLOCK_LEVELS[idx]}</span>
                    </button>
                  );
                }

                return (
                  <button
                    key={idx}
                    type="button"
                    className={`df-socket-btn ${gem ? 'df-socket-btn--filled' : ''}`}
                    style={rarityDef ? { borderColor: rarityDef.color } : undefined}
                    onClick={() => {
                      onPlayUiSound?.('click');
                      setPicker({ slot: slotDef.slot, socketIndex: idx });
                    }}
                  >
                    {gem && rarityDef ? (
                      <>
                        <span className="df-socket-affix" style={{ color: rarityDef.color }}>
                          {t0 ? '★' : ''}
                          {getAffixLabel(gem.affixId)}
                        </span>
                        <span className="df-socket-val">
                          {formatAffixValue(gem.affixId, gem.value)}
                        </span>
                      </>
                    ) : (
                      <>
                        <span style={{ fontSize: 14 }}>+</span>
                        <span className="df-socket-affix">孔位 {idx + 1}</span>
                      </>
                    )}
                  </button>
                );
              })}
            </div>
          </div>
        );
      })}

      {/* Gem Picker Modal */}
      {picker && (
        <div
          className="df-modal-backdrop"
          role="dialog"
          aria-modal="true"
          aria-label="选择镶嵌宝石"
          onClick={() => setPicker(null)}
        >
          <div className="df-modal" onClick={(e) => e.stopPropagation()}>
            <div className="df-card-header">
              <div>
                <h3 className="df-section-title">
                  {EQUIP_SLOT_MAP[picker.slot].name} · 孔位 {picker.socketIndex + 1}
                </h3>
                <div className="df-muted">同部位 5 孔不可重复镶嵌相同词条</div>
              </div>
              <button
                type="button"
                className="df-mini-btn"
                onClick={() => setPicker(null)}
              >
                关闭
              </button>
            </div>

            {activeCurrentGem && (
              <div className="df-card" style={{ padding: 8 }}>
                <div className="df-card-header">
                  <div>
                    <span
                      style={{
                        color: GEM_RARITY_MAP[activeCurrentGem.rarity].color,
                        fontWeight: 800,
                        fontSize: 12,
                      }}
                    >
                      当前：[{GEM_RARITY_MAP[activeCurrentGem.rarity].label}]{' '}
                      {getAffixLabel(activeCurrentGem.affixId)}{' '}
                      {formatAffixValue(activeCurrentGem.affixId, activeCurrentGem.value)}
                    </span>
                  </div>
                  <button
                    type="button"
                    className="df-btn df-btn--sm df-btn--danger"
                    disabled={busy}
                    onClick={() => void handleEquipGem(null)}
                  >
                    卸下
                  </button>
                </div>
              </div>
            )}

            {pickerCandidates.length === 0 ? (
              <div className="df-muted" style={{ textAlign: 'center', padding: '18px 0' }}>
                暂无可用于「{EQUIP_SLOT_MAP[picker.slot].name}」的宝石，可前往军需开箱获取
              </div>
            ) : (
              <div className="df-gem-grid">
                {pickerCandidates.map(({ gem, isCurrent, equippedElsewhere, duplicateAffix }) => {
                  const rarityDef = GEM_RARITY_MAP[gem.rarity];
                  const t0 = isT0Affix(gem.affixId);
                  return (
                    <div
                      key={gem.uid}
                      className="df-gem-card"
                      style={{
                        borderColor: rarityDef.color,
                        opacity: duplicateAffix ? 0.52 : 1,
                      }}
                    >
                      <div className="df-gem-head">
                        <span
                          style={{
                            fontSize: 11,
                            fontWeight: 800,
                            color: rarityDef.color,
                          }}
                        >
                          {rarityDef.label}
                        </span>
                        <div style={{ display: 'flex', gap: 3 }}>
                          {t0 && <span className="df-pill df-pill--t0">★ T0</span>}
                          {gem.locked && <span className="df-pill">🔒</span>}
                        </div>
                      </div>
                      <div style={{ fontSize: 12, fontWeight: 700 }}>
                        {getAffixLabel(gem.affixId)}{' '}
                        <span style={{ color: '#facc15' }}>
                          {formatAffixValue(gem.affixId, gem.value)}
                        </span>
                      </div>
                      <button
                        type="button"
                        className={`df-btn df-btn--sm ${isCurrent ? '' : 'df-btn--cyan'}`}
                        disabled={busy || isCurrent || duplicateAffix}
                        onClick={() => void handleEquipGem(gem.uid)}
                      >
                        {isCurrent
                          ? '当前已镶'
                          : duplicateAffix
                            ? '同词条已镶嵌'
                            : equippedElsewhere
                              ? '移动至此孔'
                              : '镶嵌'}
                      </button>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      )}
    </>
  );
}
