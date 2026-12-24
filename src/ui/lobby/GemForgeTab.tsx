import { useMemo, useState } from 'react';
import {
  EQUIP_SLOT_DEFS,
  EQUIP_SLOT_MAP,
  GEM_RARITIES,
  GEM_RARITY_DEFS,
  GEM_RARITY_MAP,
  WASH_PITY_THRESHOLD,
  type EquipSlot,
  type GemRarity,
} from '../../data';
import {
  MAX_GEM_INVENTORY,
  type DecomposeOutcomeData,
  type GemInstance,
  type PlayerProfile,
  type StartWashOutcomeData,
  type SynthesizeOutcomeData,
} from '../../meta';
import type { MetaCommand, MetaDispatchResult } from '../../platform/metaGateway';
import {
  formatAffixValue,
  formatNumber,
  getAffixLabel,
  getEquippedGemSet,
  getSynthesizableGroups,
  isT0Affix,
  type UiSoundKind,
} from './format';

export interface GemForgeTabProps {
  profile: PlayerProfile;
  busy: boolean;
  onDispatch: (cmd: MetaCommand) => Promise<MetaDispatchResult>;
  onFeedback: (msg: string, tone?: 'info' | 'ok' | 'warn') => void;
  onPlayUiSound?: (kind: UiSoundKind) => void;
}

export function GemForgeTab({
  profile,
  busy,
  onDispatch,
  onFeedback,
  onPlayUiSound,
}: GemForgeTabProps) {
  const [slotFilter, setSlotFilter] = useState<EquipSlot | 'all'>('all');
  const [rarityFilter, setRarityFilter] = useState<GemRarity | 'all'>('all');
  const [selectedWashUid, setSelectedWashUid] = useState<string | null>(null);
  const [lastTriggeredPity, setLastTriggeredPity] = useState(false);

  const equippedSet = useMemo(() => getEquippedGemSet(profile), [profile]);
  const pendingWash = profile.pendingWash;

  const gemByUid = useMemo(() => {
    const map = new Map<string, GemInstance>();
    for (const g of profile.gems) map.set(g.uid, g);
    return map;
  }, [profile.gems]);

  const pendingGem = pendingWash ? gemByUid.get(pendingWash.gemUid) ?? null : null;

  const synthGroups = useMemo(() => getSynthesizableGroups(profile), [profile]);

  const filteredGems = useMemo(() => {
    return profile.gems
      .filter((g) => {
        if (slotFilter !== 'all' && g.slot !== slotFilter) return false;
        if (rarityFilter !== 'all' && g.rarity !== rarityFilter) return false;
        return true;
      })
      .sort((a, b) => {
        const eqDiff = Number(equippedSet.has(b.uid)) - Number(equippedSet.has(a.uid));
        if (eqDiff !== 0) return eqDiff;
        const rankDiff = GEM_RARITY_MAP[b.rarity].rank - GEM_RARITY_MAP[a.rarity].rank;
        if (rankDiff !== 0) return rankDiff;
        const t0Diff = Number(isT0Affix(b.affixId)) - Number(isT0Affix(a.affixId));
        if (t0Diff !== 0) return t0Diff;
        return Number(b.locked) - Number(a.locked);
      });
  }, [profile.gems, slotFilter, rarityFilter, equippedSet]);

  const batchDecomposeInfo = useMemo(() => {
    const targets: readonly GemRarity[] = ['common', 'rare', 'epic'];
    const pendingUid = pendingWash?.gemUid ?? null;
    return targets.map((rarity) => {
      const uids = profile.gems
        .filter(
          (g) =>
            g.rarity === rarity &&
            !g.locked &&
            !equippedSet.has(g.uid) &&
            g.uid !== pendingUid,
        )
        .map((g) => g.uid);
      const def = GEM_RARITY_MAP[rarity];
      return {
        rarity,
        label: def.label,
        color: def.color,
        uids,
        gold: uids.length * def.decomposeGold,
        washStones: uids.length * def.decomposeWashStones,
      };
    });
  }, [profile.gems, equippedSet, pendingWash]);

  const activeWashGem = useMemo(() => {
    if (selectedWashUid) {
      const found = gemByUid.get(selectedWashUid);
      if (found && GEM_RARITY_MAP[found.rarity].washStoneCost > 0) return found;
    }
    return profile.gems.find((g) => GEM_RARITY_MAP[g.rarity].washStoneCost > 0) ?? null;
  }, [selectedWashUid, gemByUid, profile.gems]);

  const pendingWillUnequip = useMemo(() => {
    if (!pendingWash || !pendingGem) return false;
    const sockets = profile.equipment[pendingGem.slot].sockets;
    const idx = sockets.indexOf(pendingGem.uid);
    if (idx === -1) return false;
    return sockets.some((uid, i) => {
      if (i === idx || !uid) return false;
      const other = gemByUid.get(uid);
      return other?.affixId === pendingWash.affixId;
    });
  }, [pendingWash, pendingGem, profile.equipment, gemByUid]);

  const handleSynthesize = async (slot: EquipSlot, rarity: GemRarity) => {
    const res = await onDispatch({ type: 'synthesize_gems', slot, rarity });
    if (res.ok && res.data) {
      const data = res.data as SynthesizeOutcomeData;
      const nextRarity = GEM_RARITY_MAP[rarity].nextRarity;
      onPlayUiSound?.(nextRarity === 'mythic' ? 'chest_red' : 'upgrade');
      onFeedback(
        `合成成功：消耗 ${data.consumedCount} 颗，产出 ${data.created.length} 颗${nextRarity ? GEM_RARITY_MAP[nextRarity].label : ''}宝石`,
        'ok',
      );
    }
  };

  const handleDecompose = async (gemUids: string[]) => {
    if (gemUids.length === 0) return;
    const res = await onDispatch({ type: 'decompose_gems', gemUids });
    if (res.ok && res.data) {
      onPlayUiSound?.('click');
      const data = res.data as DecomposeOutcomeData;
      const parts: string[] = [];
      if (data.goldGained > 0) parts.push(`金币+${formatNumber(data.goldGained)}`);
      if (data.washStonesGained > 0) parts.push(`洗练石+${data.washStonesGained}`);
      onFeedback(`分解 ${data.decomposedCount} 颗宝石：${parts.join('、')}`, 'ok');
    }
  };

  const handleToggleLock = async (gemUid: string) => {
    const res = await onDispatch({ type: 'toggle_gem_lock', gemUid });
    if (res.ok) {
      onPlayUiSound?.('click');
    }
  };

  const handleStartWash = async () => {
    if (!activeWashGem) return;
    const res = await onDispatch({ type: 'start_gem_wash', gemUid: activeWashGem.uid });
    if (res.ok && res.data) {
      const data = res.data as StartWashOutcomeData;
      setLastTriggeredPity(data.triggeredPity);
      onPlayUiSound?.('wash');
      if (data.triggeredPity) {
        onFeedback('触发 40 点 T0 神级词条保底！请确认保留或替换', 'ok');
      }
    }
  };

  const handleResolveWash = async (accept: boolean) => {
    const res = await onDispatch({ type: 'resolve_gem_wash', accept });
    if (res.ok) {
      onPlayUiSound?.(accept ? 'upgrade' : 'click');
      setLastTriggeredPity(false);
      onFeedback(accept ? '已替换为新洗练词条' : '已保留原词条', 'ok');
    }
  };

  const pityPct = Math.min(
    100,
    Math.round((profile.stats.washPityPoints / WASH_PITY_THRESHOLD) * 100),
  );
  const nearCap = profile.gems.length > 230;

  return (
    <>
      {/* Inventory Header & Quick Synthesis / Batch Decompose */}
      <div className="df-card">
        <div className="df-card-header">
          <h3 className="df-section-title">宝石工坊</h3>
          <span
            className={`df-pill ${nearCap ? 'df-pill--boss' : ''}`}
            style={
              profile.gems.length > 200 && !nearCap
                ? { borderColor: '#fb923c', color: '#fed7aa' }
                : undefined
            }
          >
            背包 {profile.gems.length} / {MAX_GEM_INVENTORY}
          </span>
        </div>

        {nearCap && (
          <div className="df-muted" style={{ color: '#fca5a5' }}>
            背包超过 230 颗将暂停十连开箱，请先使用下方一键 5 合 1 或批量分解。
          </div>
        )}

        {/* 1-Click 5-to-1 Synthesis */}
        <div>
          <div className="df-muted" style={{ marginBottom: 5 }}>
            一键 5 合 1（仅消耗同部位同品质、未锁定且未镶嵌宝石）：
          </div>
          {synthGroups.length === 0 ? (
            <div className="df-muted">暂无可合成组（需任意同部位同品质未锁未镶宝石 ≥ 5 颗）</div>
          ) : (
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
              {synthGroups.map((g) => {
                const rDef = GEM_RARITY_MAP[g.rarity];
                const nextDef = rDef.nextRarity ? GEM_RARITY_MAP[rDef.nextRarity] : null;
                return (
                  <button
                    key={`${g.slot}:${g.rarity}`}
                    type="button"
                    className="df-btn df-btn--sm df-btn--gold"
                    disabled={busy}
                    onClick={() => void handleSynthesize(g.slot, g.rarity)}
                  >
                    {EQUIP_SLOT_MAP[g.slot].name}·{rDef.label}({g.eligibleCount}) →{' '}
                    {nextDef?.label}×{g.outputCount}
                  </button>
                );
              })}
            </div>
          )}
        </div>

        {/* Batch Decompose by Rarity */}
        <div>
          <div className="df-muted" style={{ marginBottom: 5 }}>
            按品质一键批量分解（自动跳过已锁/已镶/待洗练）：
          </div>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 6 }}>
            {batchDecomposeInfo.map((item) => (
              <button
                key={item.rarity}
                type="button"
                className="df-btn df-btn--sm"
                style={{ borderColor: item.uids.length > 0 ? item.color : undefined }}
                disabled={busy || item.uids.length === 0}
                onClick={() => void handleDecompose(item.uids)}
              >
                分解{item.label}({item.uids.length})
                <div style={{ fontSize: 9, opacity: 0.85 }}>
                  {item.gold > 0 ? `+${formatNumber(item.gold)}金` : `+${item.washStones}石`}
                </div>
              </button>
            ))}
          </div>
        </div>
      </div>

      {/* Conscientious Wash Bench */}
      <div className="df-card" style={{ borderColor: 'rgba(192, 132, 252, 0.5)' }}>
        <div className="df-card-header">
          <div>
            <h3 className="df-section-title">🔮 良心洗练台</h3>
            <div className="df-muted">仅橙/红洗练累加点数，满 40 点下一次橙/红必出 ★ T0 词条</div>
          </div>
          <span className="df-pill df-pill--t0">
            保底 {profile.stats.washPityPoints} / {WASH_PITY_THRESHOLD}
          </span>
        </div>

        <div className="df-progress-track" aria-label="T0洗练保底进度">
          <div className="df-progress-fill" style={{ width: `${pityPct}%` }} />
        </div>

        {activeWashGem ? (
          <div className="df-card-header" style={{ marginTop: 2 }}>
            <div>
              <div style={{ fontSize: 12, fontWeight: 800 }}>
                <span style={{ color: GEM_RARITY_MAP[activeWashGem.rarity].color }}>
                  [{GEM_RARITY_MAP[activeWashGem.rarity].label}]
                </span>{' '}
                {EQUIP_SLOT_MAP[activeWashGem.slot].name} · {getAffixLabel(activeWashGem.affixId)}{' '}
                <span style={{ color: '#facc15' }}>
                  {formatAffixValue(activeWashGem.affixId, activeWashGem.value)}
                </span>
              </div>
              <div className="df-muted">
                消耗 {GEM_RARITY_MAP[activeWashGem.rarity].washStoneCost} 洗练石 ·{' '}
                {GEM_RARITY_MAP[activeWashGem.rarity].countsTowardWashPity
                  ? `保底 +${GEM_RARITY_MAP[activeWashGem.rarity].washStoneCost} 点`
                  : '紫宝石不累加保底点数'}
              </div>
            </div>
            <button
              type="button"
              className="df-btn df-btn--sm df-btn--purple"
              disabled={
                busy ||
                pendingWash !== null ||
                profile.currencies.washStones < GEM_RARITY_MAP[activeWashGem.rarity].washStoneCost
              }
              onClick={() => void handleStartWash()}
            >
              洗练 ({GEM_RARITY_MAP[activeWashGem.rarity].washStoneCost}石)
            </button>
          </div>
        ) : (
          <div className="df-muted">拥有史诗 / 传说 / 神话宝石后可在此洗练词条</div>
        )}
      </div>

      {/* Filters */}
      <div className="df-filter-row" aria-label="部位筛选">
        <button
          type="button"
          className={`df-filter-chip ${slotFilter === 'all' ? 'df-filter-chip--active' : ''}`}
          onClick={() => setSlotFilter('all')}
        >
          全部部位
        </button>
        {EQUIP_SLOT_DEFS.map((s) => (
          <button
            key={s.slot}
            type="button"
            className={`df-filter-chip ${slotFilter === s.slot ? 'df-filter-chip--active' : ''}`}
            onClick={() => setSlotFilter(s.slot)}
          >
            {s.name}
          </button>
        ))}
      </div>

      <div className="df-filter-row" aria-label="品质筛选">
        <button
          type="button"
          className={`df-filter-chip ${rarityFilter === 'all' ? 'df-filter-chip--active' : ''}`}
          onClick={() => setRarityFilter('all')}
        >
          全部品质
        </button>
        {GEM_RARITIES.map((r) => {
          const def = GEM_RARITY_MAP[r];
          return (
            <button
              key={r}
              type="button"
              className={`df-filter-chip ${rarityFilter === r ? 'df-filter-chip--active' : ''}`}
              style={rarityFilter === r ? { borderColor: def.color, color: def.color } : undefined}
              onClick={() => setRarityFilter(r)}
            >
              {def.label}
            </button>
          );
        })}
      </div>

      {/* Gem Inventory Grid */}
      {filteredGems.length === 0 ? (
        <div className="df-card" style={{ textAlign: 'center', padding: 20 }}>
          <div className="df-muted">当前筛选条件下暂无宝石</div>
        </div>
      ) : (
        <div className="df-gem-grid">
          {filteredGems.map((gem) => {
            const rDef = GEM_RARITY_MAP[gem.rarity];
            const isEquipped = equippedSet.has(gem.uid);
            const isPending = pendingWash?.gemUid === gem.uid;
            const washable = rDef.washStoneCost > 0;
            const isSelected = activeWashGem?.uid === gem.uid;

            return (
              <div
                key={gem.uid}
                className={`df-gem-card ${isSelected ? 'df-gem-card--selected' : ''}`}
                style={{ borderColor: rDef.color }}
              >
                <div className="df-gem-head">
                  <span style={{ fontSize: 11, fontWeight: 800, color: rDef.color }}>
                    {rDef.label} · {EQUIP_SLOT_MAP[gem.slot].name}
                  </span>
                  <div style={{ display: 'flex', gap: 3 }}>
                    {isT0Affix(gem.affixId) && <span className="df-pill df-pill--t0">★T0</span>}
                    {isEquipped && <span className="df-pill df-pill--ok">已镶</span>}
                  </div>
                </div>

                <div style={{ fontSize: 12, fontWeight: 700 }}>
                  {getAffixLabel(gem.affixId)}{' '}
                  <span style={{ color: '#facc15' }}>
                    {formatAffixValue(gem.affixId, gem.value)}
                  </span>
                </div>

                <div className="df-gem-actions">
                  <button
                    type="button"
                    className="df-mini-btn"
                    disabled={busy}
                    onClick={() => void handleToggleLock(gem.uid)}
                  >
                    {gem.locked ? '🔒 已锁' : '🔓 锁定'}
                  </button>

                  {washable && (
                    <button
                      type="button"
                      className="df-mini-btn df-mini-btn--accent"
                      disabled={busy}
                      onClick={() => {
                        onPlayUiSound?.('click');
                        setSelectedWashUid(gem.uid);
                      }}
                    >
                      选洗练
                    </button>
                  )}

                  {!gem.locked && !isEquipped && !isPending && (
                    <button
                      type="button"
                      className="df-mini-btn"
                      disabled={busy}
                      onClick={() => void handleDecompose([gem.uid])}
                    >
                      分解
                    </button>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* Persistent Pending Wash Dual-Choice Modal (auto-restored from profile.pendingWash) */}
      {pendingWash && pendingGem && (
        <div className="df-modal-backdrop" role="dialog" aria-modal="true" aria-label="洗练结果确认">
          <div className="df-modal">
            <div className="df-card-header">
              <div>
                <h3 className="df-section-title">🔮 洗练词条双选确认</h3>
                <div className="df-muted">
                  已持久化落盘，刷新不会丢失本次结果{lastTriggeredPity ? '（已触发 40 点 T0 保底！）' : ''}
                </div>
              </div>
              <span
                className="df-pill"
                style={{
                  borderColor: GEM_RARITY_MAP[pendingGem.rarity].color,
                  color: GEM_RARITY_MAP[pendingGem.rarity].color,
                }}
              >
                {GEM_RARITY_MAP[pendingGem.rarity].label} · {EQUIP_SLOT_MAP[pendingGem.slot].name}
              </span>
            </div>

            <div className="df-wash-compare">
              <div className="df-wash-box">
                <span className="df-muted">当前旧词条</span>
                <div style={{ fontSize: 13, fontWeight: 800 }}>
                  {isT0Affix(pendingGem.affixId) ? '★ ' : ''}
                  {getAffixLabel(pendingGem.affixId)}
                </div>
                <div style={{ fontSize: 15, fontWeight: 900, color: '#e2e8f0' }}>
                  {formatAffixValue(pendingGem.affixId, pendingGem.value)}
                </div>
              </div>

              <div className="df-wash-box df-wash-box--new">
                <span style={{ fontSize: 11, color: '#e9d5ff', fontWeight: 700 }}>
                  洗练新词条 {isT0Affix(pendingWash.affixId) ? '· ★ T0 神级' : ''}
                </span>
                <div style={{ fontSize: 13, fontWeight: 800, color: '#fef08a' }}>
                  {getAffixLabel(pendingWash.affixId)}
                </div>
                <div style={{ fontSize: 15, fontWeight: 900, color: '#facc15' }}>
                  {formatAffixValue(pendingWash.affixId, pendingWash.value)}
                </div>
              </div>
            </div>

            {pendingWillUnequip && (
              <div className="df-muted" style={{ color: '#fed7aa' }}>
                提示：该部位另一孔位已有相同词条，选择「替换」后本宝石将自动安全卸下回背包。
              </div>
            )}

            <div className="df-pull-grid">
              <button
                type="button"
                className="df-btn"
                disabled={busy}
                onClick={() => void handleResolveWash(false)}
              >
                保留旧词条
              </button>
              <button
                type="button"
                className="df-btn df-btn--gold"
                disabled={busy}
                onClick={() => void handleResolveWash(true)}
              >
                替换新词条
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Compact Rarity Yield Legend */}
      <div className="df-muted" style={{ textAlign: 'center', fontSize: 10 }}>
        分解收益：
        {GEM_RARITY_DEFS.map((d) =>
          d.decomposeGold > 0 ? `${d.label}${d.decomposeGold}金` : `${d.label}${d.decomposeWashStones}石`,
        ).join(' / ')}
      </div>
    </>
  );
}
