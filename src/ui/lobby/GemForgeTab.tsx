import { useMemo, useState, type CSSProperties } from 'react';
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
import {
  IconForge,
  IconGem,
  IconGold,
  IconLock,
  IconSparkle,
  IconWashStone,
} from './TacticalIcons';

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
        onFeedback('触发 40 点极品词条保底！请确认保留或替换', 'ok');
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

  const washPity = profile.stats.washPityPoints;
  const pityPct = Math.min(
    100,
    Math.round((washPity / WASH_PITY_THRESHOLD) * 100),
  );
  const pityHot = washPity >= 30;
  const pityReady = washPity >= WASH_PITY_THRESHOLD;
  const pityRemain = Math.max(0, WASH_PITY_THRESHOLD - washPity);
  const nearCap = profile.gems.length > 230;
  const activeWashDef = activeWashGem ? GEM_RARITY_MAP[activeWashGem.rarity] : null;
  const activeWashIsPrime = activeWashGem ? isT0Affix(activeWashGem.affixId) : false;
  const oldWashIsPrime = pendingGem ? isT0Affix(pendingGem.affixId) : false;
  const newWashIsPrime = pendingWash ? isT0Affix(pendingWash.affixId) : false;
  const pendingRarityDef = pendingGem ? GEM_RARITY_MAP[pendingGem.rarity] : null;

  return (
    <>
      {/* Inventory Header & Quick Synthesis / Batch Decompose */}
      <div className="df-card">
        <div className="df-card-header">
          <h3 className="df-section-title df-inline-icon">
            <IconGem size={16} color="#38bdf8" />
            <span>宝石工坊</span>
          </h3>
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
                className="df-btn df-btn--sm df-decompose-btn"
                style={{ borderColor: item.uids.length > 0 ? item.color : undefined }}
                disabled={busy || item.uids.length === 0}
                onClick={() => void handleDecompose(item.uids)}
              >
                <span>
                  分解{item.label}({item.uids.length})
                </span>
                <span className="df-decompose-yield">
                  {item.gold > 0 ? (
                    <>
                      <IconGold size={9} color="#fbbf24" />
                      <span>+{formatNumber(item.gold)}</span>
                    </>
                  ) : (
                    <>
                      <IconWashStone size={9} color="#c084fc" />
                      <span>+{item.washStones}</span>
                    </>
                  )}
                </span>
              </button>
            ))}
          </div>
        </div>
      </div>

      {/* Energy Forge Chamber: Conscientious Wash Bench with Central Rotating Rune Array */}
      <div
        className={`df-card df-forge-chamber ${pityHot ? 'df-forge-chamber--pity-hot' : ''}`}
        style={{ '--df-forge-color': activeWashDef?.color ?? '#c084fc' } as CSSProperties}
      >
        <div className="df-card-header">
          <div>
            <h3 className="df-section-title df-inline-icon">
              <IconForge size={17} color={pityHot ? '#facc15' : '#c084fc'} />
              <span>能量洗练锻造台</span>
            </h3>
            <div className="df-muted">仅橙/红宝石洗练累计进度，满 40 点下一次必出 ★ 极品词条</div>
          </div>
          <span className={`df-pill df-pill--t0 ${pityHot ? 'df-pill--pity-hot' : ''}`}>
            {pityReady
              ? '保底满格 · 必出极品'
              : `保底 ${washPity}/${WASH_PITY_THRESHOLD}`}
          </span>
        </div>

        <div className="df-forge-pity-block">
          <div
            className={`df-progress-track df-progress-track--luminous ${
              pityHot ? 'df-progress-track--pity-hot' : ''
            }`}
            aria-label="极品词条保底进度"
          >
            <div
              className={`df-progress-fill ${
                pityHot ? 'df-progress-fill--pity-hot' : 'df-progress-fill--forge'
              }`}
              style={{ width: `${pityPct}%` }}
            />
          </div>
          {pityHot && (
            <div className="df-pity-alert-row">
              <IconSparkle size={12} color="#fde047" />
              <span>
                {pityReady
                  ? '极品保底已蓄满！下一次洗练必定产出 ★ 极品词条'
                  : `极品保底即将满格！再累计 ${pityRemain} 点下一次必出 ★ 极品`}
              </span>
            </div>
          )}
        </div>

        {activeWashGem && activeWashDef ? (
          <div className="df-forge-altar">
            {/* Central Gem Pedestal with Dual Counter-Rotating Energy Array */}
            <div className={`df-forge-pedestal-stage ${pityHot ? 'df-forge-pedestal-stage--hot' : ''}`}>
              <div className="df-forge-array-glow" aria-hidden="true" />
              <svg
                className="df-forge-array-outer"
                viewBox="0 0 120 120"
                fill="none"
                aria-hidden="true"
              >
                <circle
                  cx="60"
                  cy="60"
                  r="54"
                  stroke="currentColor"
                  strokeOpacity="0.48"
                  strokeWidth="1.25"
                  strokeDasharray="10 5 3 5"
                />
                <polygon
                  points="60,8 97,23 112,60 97,97 60,112 23,97 8,60 23,23"
                  stroke="currentColor"
                  strokeOpacity="0.3"
                  strokeWidth="1"
                />
                <path
                  d="M60 2v8M60 110v8M2 60h8M110 60h8M19 19l5.5 5.5M95.5 95.5L101 101M101 19l-5.5 5.5M24.5 95.5L19 101"
                  stroke="currentColor"
                  strokeOpacity="0.86"
                  strokeWidth="1.65"
                  strokeLinecap="round"
                />
              </svg>
              <svg
                className="df-forge-array-inner"
                viewBox="0 0 120 120"
                fill="none"
                aria-hidden="true"
              >
                <circle
                  cx="60"
                  cy="60"
                  r="41"
                  stroke="currentColor"
                  strokeOpacity="0.62"
                  strokeWidth="1.35"
                  strokeDasharray="6 6"
                />
                <polygon
                  points="60,22 93,41 93,79 60,98 27,79 27,41"
                  stroke="currentColor"
                  strokeOpacity="0.4"
                  strokeWidth="1.15"
                />
              </svg>

              <div
                className="df-forge-pedestal df-forge-pedestal--active"
                style={{
                  borderColor: activeWashDef.color,
                  boxShadow: `0 0 24px ${activeWashDef.color}70, inset 0 0 16px ${activeWashDef.color}40`,
                }}
              >
                <IconGem size={28} color={activeWashDef.color} />
                {activeWashIsPrime && (
                  <span className="df-forge-pedestal-star" title="当前为极品词条">
                    <IconSparkle size={11} color="#fef08a" />
                  </span>
                )}
              </div>
            </div>

            <div className="df-forge-altar-info">
              <div className="df-forge-slot-title">
                <span style={{ color: activeWashDef.color }}>[{activeWashDef.label}]</span>{' '}
                {EQUIP_SLOT_MAP[activeWashGem.slot].name} ·{' '}
                {activeWashIsPrime ? '★ ' : ''}
                {getAffixLabel(activeWashGem.affixId)}{' '}
                <span style={{ color: '#facc15' }}>
                  {formatAffixValue(activeWashGem.affixId, activeWashGem.value)}
                </span>
              </div>
              <div className="df-muted">
                消耗 {activeWashDef.washStoneCost} 洗练石 ·{' '}
                {activeWashDef.countsTowardWashPity
                  ? `本次保底 +${activeWashDef.washStoneCost} 点`
                  : '紫宝石不累加保底点数'}
              </div>
              <button
                type="button"
                className={`df-btn df-btn--sm df-inline-icon df-forge-wash-btn ${
                  pityReady ? 'df-btn--gold' : 'df-btn--purple'
                }`}
                disabled={
                  busy ||
                  pendingWash !== null ||
                  profile.currencies.washStones < activeWashDef.washStoneCost
                }
                onClick={() => void handleStartWash()}
              >
                <IconWashStone size={13} color={pityReady ? '#fef08a' : '#f5d0fe'} />
                <span>
                  {pityReady ? '触发保底必出极品 · 立即洗练' : '开始洗练'}（消耗 {activeWashDef.washStoneCost} 石）
                </span>
              </button>
            </div>
          </div>
        ) : (
          <div className="df-forge-empty">
            <div className="df-forge-pedestal-stage df-forge-pedestal-stage--dormant">
              <svg
                className="df-forge-array-outer"
                viewBox="0 0 120 120"
                fill="none"
                aria-hidden="true"
              >
                <circle
                  cx="60"
                  cy="60"
                  r="52"
                  stroke="currentColor"
                  strokeOpacity="0.32"
                  strokeWidth="1.2"
                  strokeDasharray="8 6"
                />
              </svg>
              <div className="df-forge-pedestal df-forge-pedestal--dormant">
                <IconGem size={22} color="#64748b" />
              </div>
            </div>
            <div>拥有史诗 / 传说 / 神话宝石后可置入锻造台洗练词条</div>
          </div>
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
            const t0 = isT0Affix(gem.affixId);

            return (
              <div
                key={gem.uid}
                className={`df-gem-card ${isSelected ? 'df-gem-card--selected' : ''}`}
                style={{
                  borderColor: rDef.color,
                  boxShadow: isSelected
                    ? undefined
                    : `inset 0 0 18px ${rDef.color}1a`,
                }}
              >
                {t0 && <span className="df-t0-ribbon">★ 极品</span>}

                <div className="df-gem-top-row">
                  <div
                    className="df-gem-totem"
                    style={{
                      borderColor: `${rDef.color}99`,
                      boxShadow: `0 0 12px ${rDef.color}44`,
                    }}
                  >
                    <IconGem size={20} color={rDef.color} />
                  </div>
                  <div className="df-gem-meta">
                    <div className="df-gem-rarity-line" style={{ color: rDef.color }}>
                      <span>
                        {rDef.label} · {EQUIP_SLOT_MAP[gem.slot].name}
                      </span>
                      {isEquipped && <span className="df-pill df-pill--ok">已镶</span>}
                    </div>
                    <div className="df-gem-affix-line">{getAffixLabel(gem.affixId)}</div>
                    <div className="df-gem-value-line">
                      {formatAffixValue(gem.affixId, gem.value)}
                    </div>
                  </div>
                </div>

                <div className="df-gem-actions">
                  <button
                    type="button"
                    className="df-mini-btn df-inline-icon"
                    disabled={busy}
                    onClick={() => void handleToggleLock(gem.uid)}
                  >
                    <IconLock size={10} locked={gem.locked} color={gem.locked ? '#facc15' : '#94a3b8'} />
                    <span>{gem.locked ? '已锁' : '锁定'}</span>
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

      {/* Persistent Pending Wash Dual-Choice Modal */}
      {pendingWash && pendingGem && pendingRarityDef && (
        <div
          className={`df-modal-backdrop ${newWashIsPrime ? 'df-modal-backdrop--wash-prime' : ''}`}
          role="dialog"
          aria-modal="true"
          aria-label="洗练结果确认"
        >
          <div className={`df-modal df-modal--wash ${newWashIsPrime ? 'df-modal--wash-prime' : ''}`}>
            {(newWashIsPrime || lastTriggeredPity) && (
              <div className="df-wash-prime-banner">
                <IconSparkle size={14} color="#fef08a" />
                <span>
                  {lastTriggeredPity
                    ? '极品保底触发 · ★ 极品词条降临！'
                    : '璀璨出货 · ★ 极品词条降临！'}
                </span>
                <IconSparkle size={14} color="#fef08a" />
              </div>
            )}

            <div className="df-card-header">
              <div>
                <h3 className="df-section-title df-inline-icon">
                  <IconForge size={17} color={newWashIsPrime ? '#facc15' : '#c084fc'} />
                  <span>洗练词条双选确认</span>
                </h3>
                <div className="df-muted">
                  结果已自动保存，退出重进仍可继续选择
                </div>
              </div>
              <span
                className="df-pill df-inline-icon"
                style={{
                  borderColor: pendingRarityDef.color,
                  color: pendingRarityDef.color,
                }}
              >
                <IconGem size={11} color={pendingRarityDef.color} />
                <span>
                  {pendingRarityDef.label} · {EQUIP_SLOT_MAP[pendingGem.slot].name}
                </span>
              </span>
            </div>

            {/* Left vs Right Highlight Comparison with Glowing Arrow */}
            <div className="df-wash-compare">
              <div className="df-wash-box df-wash-box--old">
                <div className="df-wash-box-inner">
                  <div className="df-wash-tag-row">
                    <span className="df-wash-tag df-wash-tag--old">当前旧词条</span>
                    {oldWashIsPrime && <span className="df-wash-old-prime">★ 极品</span>}
                  </div>
                  <div className="df-wash-affix df-wash-affix--old">
                    {getAffixLabel(pendingGem.affixId)}
                  </div>
                  <div className="df-wash-val df-wash-val--old">
                    {formatAffixValue(pendingGem.affixId, pendingGem.value)}
                  </div>
                </div>
              </div>

              <div
                className={`df-wash-arrow ${newWashIsPrime ? 'df-wash-arrow--prime' : ''}`}
                aria-hidden="true"
              >
                <span className="df-wash-arrow-core">
                  <svg width="18" height="18" viewBox="0 0 24 24" fill="none">
                    <path
                      d="M5 7l5 5-5 5M12 7l5 5-5 5"
                      stroke="currentColor"
                      strokeWidth="2.6"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    />
                  </svg>
                </span>
              </div>

              <div
                key={`${pendingWash.gemUid}:${pendingWash.affixId}:${pendingWash.value}`}
                className={`df-wash-box df-wash-box--new ${
                  newWashIsPrime ? 'df-wash-box--prime' : ''
                }`}
              >
                {newWashIsPrime && <div className="df-wash-prime-burst" aria-hidden="true" />}
                <div className="df-wash-box-inner">
                  {newWashIsPrime && <span className="df-t0-ribbon">★ 极品</span>}
                  <div className="df-wash-tag-row">
                    <span
                      className={`df-wash-tag df-inline-icon ${
                        newWashIsPrime ? 'df-wash-tag--prime' : 'df-wash-tag--new'
                      }`}
                    >
                      {newWashIsPrime && <IconSparkle size={11} color="#fef08a" />}
                      <span>洗练新词条</span>
                    </span>
                  </div>
                  <div className={`df-wash-affix ${newWashIsPrime ? 'df-wash-affix--prime' : 'df-wash-affix--new'}`}>
                    {getAffixLabel(pendingWash.affixId)}
                  </div>
                  <div className={`df-wash-val ${newWashIsPrime ? 'df-wash-val--prime' : 'df-wash-val--new'}`}>
                    {formatAffixValue(pendingWash.affixId, pendingWash.value)}
                  </div>
                </div>
              </div>
            </div>

            {pendingWillUnequip && (
              <div className="df-wash-warn-note">
                提示：该部位另一孔位已有相同词条，选择「替换新词条」后本宝石将自动安全卸下回背包。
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
                className={`df-btn ${newWashIsPrime ? 'df-btn--fire df-btn--prime-accept' : 'df-btn--gold'}`}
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
