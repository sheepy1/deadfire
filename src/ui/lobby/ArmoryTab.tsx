import {
  ACHIEVEMENTS,
  ACTIVE_SKILL_MAP,
  BOARD_IDS,
  CORES,
  GUN_SKINS,
  MAX_WALL_LEVEL,
  wallHpBonus,
  wallReflectMultiplier,
  wallUpgradeCost,
  type BoardId,
  type CoreId,
  type GunSkinId,
} from '../../data';
import type { PlayerProfile } from '../../meta';
import type { MetaCommand, MetaDispatchResult } from '../../platform/metaGateway';
import { portraitUrl, skillIconUrl } from '../../scene/atlasManifest';
import { formatNumber, type UiSoundKind } from './format';
import {
  IconCheck,
  IconDrone,
  IconElement,
  IconGold,
  IconLock,
  IconMedal,
  IconRifle,
  IconSweep,
  IconTrophy,
  IconWall,
} from './TacticalIcons';

export interface ArmoryTabProps {
  profile: PlayerProfile;
  totalWallHp: number;
  busy: boolean;
  onDispatch: (cmd: MetaCommand) => Promise<MetaDispatchResult>;
  onOpenBoards: (boardId?: BoardId) => void;
  onFeedback: (msg: string, tone?: 'info' | 'ok' | 'warn') => void;
  onPlayUiSound?: (kind: UiSoundKind) => void;
}

export function ArmoryTab({
  profile,
  totalWallHp,
  busy,
  onDispatch,
  onOpenBoards,
  onFeedback,
  onPlayUiSound,
}: ArmoryTabProps) {
  const isWallMax = profile.wallLevel >= MAX_WALL_LEVEL;
  const wallCost = wallUpgradeCost(profile.wallLevel);
  const canUpgradeWall = !isWallMax && profile.currencies.gold >= wallCost;
  const curWallBonus = wallHpBonus(profile.wallLevel);
  const maxWallBonus = wallHpBonus(MAX_WALL_LEVEL);
  const curReflectPct = Math.round(wallReflectMultiplier(profile.wallLevel) * 100);
  const maxReflectPct = Math.round(wallReflectMultiplier(MAX_WALL_LEVEL) * 100);
  const nextReflectPct = Math.round(
    wallReflectMultiplier(Math.min(MAX_WALL_LEVEL, profile.wallLevel + 1)) * 100,
  );
  const wallArmorPct = Math.min(
    100,
    Math.max(8, Math.round((curWallBonus / Math.max(1, maxWallBonus)) * 100)),
  );
  const reflectBarPct = Math.min(
    100,
    Math.max(8, Math.round((curReflectPct / Math.max(1, maxReflectPct)) * 100)),
  );

  const unlockedSet = new Set(profile.achievementsUnlocked);
  const totalPoints = ACHIEVEMENTS.reduce((sum, a) => sum + a.points, 0);
  const earnedPoints = ACHIEVEMENTS.reduce(
    (sum, a) => sum + (unlockedSet.has(a.id) ? a.points : 0),
    0,
  );

  const handleUpgradeWall = async () => {
    const res = await onDispatch({ type: 'upgrade_wall' });
    if (res.ok) {
      onPlayUiSound?.('upgrade');
      onFeedback(`防线工事升级至 Lv.${res.profile.wallLevel}`, 'ok');
    }
  };

  const handleEquipCore = async (coreId: CoreId | null) => {
    const res = await onDispatch({ type: 'equip_core', coreId });
    if (res.ok) {
      onPlayUiSound?.('click');
      onFeedback(coreId ? '核心伴飞宠物已出战' : '已卸下核心伴飞宠物', 'ok');
    }
  };

  const handleEquipSkin = async (skinId: GunSkinId) => {
    const res = await onDispatch({ type: 'equip_skin', skinId });
    if (res.ok) {
      onPlayUiSound?.('click');
      onFeedback('先锋官外观与枪械已切换', 'ok');
    }
  };

  return (
    <>
      {/* Wall Fortification with Visual Armor & Electric Grid Bars */}
      <div className="df-card df-fort-card">
        <div className="df-card-header">
          <div>
            <h3 className="df-section-title df-inline-icon">
              <IconWall size={16} color="#38bdf8" />
              <span>防线工事</span>
              <span style={{ color: '#facc15', fontSize: 12 }}>
                Lv.{profile.wallLevel}/{MAX_WALL_LEVEL}
              </span>
            </h3>
            <div className="df-muted">
              总城墙耐久 {formatNumber(totalWallHp)}（工事强化 +{formatNumber(curWallBonus)}）
            </div>
          </div>

          <button
            type="button"
            className={`df-btn df-btn--sm df-inline-icon ${canUpgradeWall ? 'df-btn--gold' : ''}`}
            disabled={!canUpgradeWall || busy}
            onClick={() => void handleUpgradeWall()}
          >
            {isWallMax ? (
              '已满级'
            ) : (
              <>
                <span>升级</span>
                <IconGold size={11} color="#fbbf24" />
                <span>{formatNumber(wallCost)}</span>
              </>
            )}
          </button>
        </div>

        <div className="df-fort-bars">
          <div className="df-fort-bar-item">
            <div className="df-fort-bar-meta">
              <span className="df-inline-icon">
                <IconWall size={11} color="#38bdf8" />
                <span>复合护甲耐久</span>
              </span>
              <span className="df-fort-bar-val">
                +{formatNumber(curWallBonus)}
                {!isWallMax && <span className="df-stat-delta"> (+120)</span>}
              </span>
            </div>
            <div className="df-progress-track">
              <div
                className="df-progress-fill df-progress-fill--cyan"
                style={{ width: `${wallArmorPct}%` }}
              />
            </div>
          </div>

          <div className="df-fort-bar-item">
            <div className="df-fort-bar-meta">
              <span className="df-inline-icon">
                <IconSweep size={11} color="#c084fc" />
                <span>近战高压电网反伤</span>
              </span>
              <span className="df-fort-bar-val">
                {curReflectPct}% 攻击力
                {!isWallMax && <span className="df-stat-delta"> → {nextReflectPct}%</span>}
              </span>
            </div>
            <div className="df-progress-track">
              <div
                className="df-progress-fill df-progress-fill--forge"
                style={{ width: `${reflectBarPct}%` }}
              />
            </div>
          </div>
        </div>
      </div>

      {/* 4 Floating Core Companion Pets */}
      <div className="df-card">
        <div className="df-card-header">
          <h3 className="df-section-title df-inline-icon">
            <IconDrone size={16} color="#38bdf8" />
            <span>核心伴飞宠物（{profile.unlockedCores.length}/4）</span>
          </h3>
          <span className="df-pill df-pill--unlock">伴飞宠物 · 开局技能与流派亲和</span>
        </div>

        <div className="df-armory-grid">
          {CORES.map((core) => {
            const unlocked = profile.unlockedCores.includes(core.id);
            const equipped = profile.equippedCoreId === core.id;
            const affinitySkill = ACTIVE_SKILL_MAP[core.startingSkillId];
            const affinityIconSrc = skillIconUrl(core.startingSkillId);
            return (
              <div
                key={core.id}
                className={`df-armory-item df-showcase-card ${equipped ? 'df-armory-item--equipped' : ''} ${!unlocked ? 'df-showcase-card--locked' : ''}`}
                style={
                  unlocked && !equipped
                    ? { borderColor: `${core.accentColor}99` }
                    : undefined
                }
                data-testid={`armory-core-${core.id}`}
              >
                <div
                  className="df-portrait-stage df-portrait-stage--pet"
                  style={{
                    background: `radial-gradient(circle at 50% 62%, ${core.accentColor}30 0%, rgba(11, 16, 26, 0.92) 74%)`,
                  }}
                >
                  <div className="df-portrait-fallback-icon">
                    <IconDrone size={30} color={core.accentColor} />
                  </div>
                  <img
                    src={portraitUrl(core.id)}
                    alt={core.name}
                    className="df-portrait-img df-pet-float"
                    onError={(e) => {
                      e.currentTarget.style.display = 'none';
                    }}
                  />
                  {equipped && <span className="df-showcase-equipped-tag">出战中</span>}
                  {!unlocked && (
                    <span className="df-showcase-lock-badge">
                      <IconLock size={11} color="#cbd5e1" />
                    </span>
                  )}
                </div>

                <div className="df-showcase-body">
                  <div style={{ fontSize: 12.5, fontWeight: 900, color: core.accentColor }}>
                    {core.name}
                  </div>
                  {affinitySkill && (
                    <div
                      style={{
                        marginTop: 4,
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: 4,
                        padding: '1.5px 6px 1.5px 3px',
                        borderRadius: 999,
                        background: `${core.accentColor}1c`,
                        border: `1px solid ${core.accentColor}66`,
                        color: '#f8fafc',
                        fontSize: 10,
                        fontWeight: 800,
                        lineHeight: 1.25,
                      }}
                      data-testid={`armory-core-skill-${core.id}`}
                    >
                      <img
                        src={affinityIconSrc}
                        alt=""
                        style={{
                          width: 14,
                          height: 14,
                          borderRadius: 999,
                          objectFit: 'cover',
                          flexShrink: 0,
                        }}
                        onError={(e) => {
                          e.currentTarget.style.display = 'none';
                        }}
                      />
                      <IconElement
                        element={affinitySkill.element}
                        size={10}
                        color={core.accentColor}
                      />
                      <span>亲和 · {affinitySkill.name}</span>
                    </div>
                  )}
                  <div className="df-muted" style={{ marginTop: 4, lineHeight: 1.38 }}>
                    {core.description}
                  </div>
                </div>

                {unlocked ? (
                  <button
                    type="button"
                    className={`df-btn df-btn--sm ${equipped ? 'df-btn--danger' : 'df-btn--cyan'}`}
                    disabled={busy}
                    onClick={() => void handleEquipCore(equipped ? null : core.id)}
                  >
                    {equipped ? '卸下伴飞' : '装配出战'}
                  </button>
                ) : (
                  <span className="df-pill df-inline-icon">
                    <IconLock size={10} color="#94a3b8" />
                    <span>通第 {core.unlockStage} 关解锁</span>
                  </span>
                )}
              </div>
            );
          })}
        </div>
      </div>

      {/* 4 Vanguard Hero Skins & Weapons */}
      <div className="df-card">
        <div className="df-card-header">
          <h3 className="df-section-title df-inline-icon">
            <IconRifle size={16} color="#fb923c" />
            <span>先锋官外观与枪械（{profile.unlockedSkins.length}/4）</span>
          </h3>
          <span className="df-pill df-pill--t0">真人外观 &amp; 武器</span>
        </div>

        <div className="df-armory-grid">
          {GUN_SKINS.map((skin) => {
            const unlocked = profile.unlockedSkins.includes(skin.id);
            const equipped = profile.equippedSkinId === skin.id;
            return (
              <div
                key={skin.id}
                className={`df-armory-item df-showcase-card ${equipped ? 'df-armory-item--equipped' : ''} ${!unlocked ? 'df-showcase-card--locked' : ''}`}
                style={
                  unlocked && !equipped
                    ? { borderColor: `${skin.accentColor}99` }
                    : undefined
                }
              >
                <div
                  className="df-portrait-stage df-portrait-stage--hero"
                  style={{
                    background: `radial-gradient(circle at 50% 72%, ${skin.accentColor}2e 0%, rgba(11, 16, 26, 0.94) 76%)`,
                  }}
                >
                  <div className="df-portrait-fallback-icon">
                    <IconRifle size={30} color={skin.accentColor} />
                  </div>
                  <img
                    src={portraitUrl(`hero_${skin.id}`)}
                    alt={skin.name}
                    className="df-portrait-img df-hero-portrait"
                    onError={(e) => {
                      e.currentTarget.style.display = 'none';
                    }}
                  />
                  {equipped && <span className="df-showcase-equipped-tag">已装备</span>}
                  {!unlocked && (
                    <span className="df-showcase-lock-badge">
                      <IconLock size={11} color="#cbd5e1" />
                    </span>
                  )}
                </div>

                <div className="df-showcase-body">
                  <div style={{ fontSize: 12.5, fontWeight: 900, color: skin.accentColor }}>
                    {skin.name}
                  </div>
                  <div className="df-muted" style={{ marginTop: 2, lineHeight: 1.35 }}>
                    {skin.description}
                  </div>
                </div>

                {unlocked ? (
                  <button
                    type="button"
                    className={`df-btn df-btn--sm ${equipped ? '' : 'df-btn--gold'}`}
                    disabled={busy || equipped}
                    onClick={() => void handleEquipSkin(skin.id)}
                  >
                    {equipped ? '当前装配' : '切换外观'}
                  </button>
                ) : (
                  <span className="df-pill df-inline-icon">
                    <IconLock size={10} color="#94a3b8" />
                    <span>通第 {skin.unlockStage} 关解锁</span>
                  </span>
                )}
              </div>
            );
          })}
        </div>
      </div>

      {/* Global Leaderboards Shortcut */}
      <div className="df-card">
        <div className="df-card-header">
          <div>
            <h3 className="df-section-title df-inline-icon">
              <IconTrophy size={16} color="#facc15" />
              <span>全服排行榜</span>
            </h3>
            <div className="df-muted">
              主线第 {profile.stats.highestStageCleared} 关 · 无尽 {profile.stats.bestEndlessWave}{' '}
              波 · 巅峰秒伤 {formatNumber(profile.stats.bestPeakDps)}
            </div>
          </div>
          <button
            type="button"
            className="df-btn df-btn--sm df-btn--gold"
            onClick={() => {
              onPlayUiSound?.('click');
              onOpenBoards();
            }}
          >
            查看全服榜
          </button>
        </div>

        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 6 }}>
          <button
            type="button"
            className="df-btn df-btn--sm"
            onClick={() => {
              onPlayUiSound?.('click');
              onOpenBoards(BOARD_IDS.ENDLESS_WAVE);
            }}
          >
            无尽波次榜
          </button>
          <button
            type="button"
            className="df-btn df-btn--sm"
            onClick={() => {
              onPlayUiSound?.('click');
              onOpenBoards(BOARD_IDS.CAMPAIGN_STAGE);
            }}
          >
            主线进度榜
          </button>
          <button
            type="button"
            className="df-btn df-btn--sm"
            onClick={() => {
              onPlayUiSound?.('click');
              onOpenBoards(BOARD_IDS.PEAK_DPS);
            }}
          >
            巅峰秒伤榜
          </button>
        </div>
      </div>

      {/* 12 Achievements Overview */}
      <div className="df-card">
        <div className="df-card-header">
          <h3 className="df-section-title df-inline-icon">
            <IconMedal size={16} color="#facc15" />
            <span>
              战场成就（{unlockedSet.size}/{ACHIEVEMENTS.length}）
            </span>
          </h3>
          <span className="df-pill df-pill--t0">
            {earnedPoints} / {totalPoints} 点
          </span>
        </div>

        <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
          {ACHIEVEMENTS.map((ach) => {
            const done = unlockedSet.has(ach.id);
            return (
              <div
                key={ach.id}
                className={`df-ach-row ${done ? 'df-ach-row--done' : ''}`}
              >
                <div className="df-ach-left">
                  <span className={`df-ach-check ${done ? 'is-done' : ''}`}>
                    {done && <IconCheck size={11} color="#052e16" />}
                  </span>
                  <div>
                    <div style={{ fontSize: 12, fontWeight: 800 }}>{ach.name}</div>
                    <div className="df-muted">{ach.description}</div>
                  </div>
                </div>
                <span className={`df-pill ${done ? 'df-pill--ok' : ''}`}>+{ach.points}</span>
              </div>
            );
          })}
        </div>
      </div>
    </>
  );
}
