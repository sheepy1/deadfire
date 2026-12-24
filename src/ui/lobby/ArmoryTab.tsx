import {
  ACHIEVEMENTS,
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
import { formatNumber, type UiSoundKind } from './format';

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
  const curReflectPct = Math.round(wallReflectMultiplier(profile.wallLevel) * 100);
  const nextReflectPct = Math.round(
    wallReflectMultiplier(Math.min(MAX_WALL_LEVEL, profile.wallLevel + 1)) * 100,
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
      onFeedback(coreId ? '核心幻形已装配' : '已卸下核心幻形', 'ok');
    }
  };

  const handleEquipSkin = async (skinId: GunSkinId) => {
    const res = await onDispatch({ type: 'equip_skin', skinId });
    if (res.ok) {
      onPlayUiSound?.('click');
      onFeedback('枪械皮肤已切换', 'ok');
    }
  };

  return (
    <>
      {/* Wall Fortification Upgrade */}
      <div className="df-card">
        <div className="df-card-header">
          <div>
            <h3 className="df-section-title">
              🛡️ 防线工事{' '}
              <span style={{ color: '#facc15', fontSize: 12 }}>
                Lv.{profile.wallLevel}/{MAX_WALL_LEVEL}
              </span>
            </h3>
            <div className="df-muted">
              总城墙血量 {formatNumber(totalWallHp)}（工事加成 +{formatNumber(curWallBonus)}
              {!isWallMax ? ' → +120' : ''}）
            </div>
            <div className="df-muted">
              近战电网反伤：{curReflectPct}% ATK 雷伤
              {!isWallMax ? ` → ${nextReflectPct}%` : '（已满级）'}
            </div>
          </div>

          <button
            type="button"
            className={`df-btn df-btn--sm ${canUpgradeWall ? 'df-btn--gold' : ''}`}
            disabled={!canUpgradeWall || busy}
            onClick={() => void handleUpgradeWall()}
          >
            {isWallMax ? '已满级' : `升级 · ${formatNumber(wallCost)}金`}
          </button>
        </div>
      </div>

      {/* 4 Cores */}
      <div className="df-card">
        <div className="df-card-header">
          <h3 className="df-section-title">⚛️ 核心幻形（{profile.unlockedCores.length}/4）</h3>
          <span className="df-muted">开局自带 1 级专属主动技能</span>
        </div>

        <div className="df-armory-grid">
          {CORES.map((core) => {
            const unlocked = profile.unlockedCores.includes(core.id);
            const equipped = profile.equippedCoreId === core.id;
            return (
              <div
                key={core.id}
                className={`df-armory-item ${equipped ? 'df-armory-item--equipped' : ''}`}
                style={unlocked && !equipped ? { borderColor: core.accentColor } : undefined}
              >
                <div>
                  <div style={{ fontSize: 12, fontWeight: 800, color: core.accentColor }}>
                    {core.name}
                  </div>
                  <div className="df-muted" style={{ marginTop: 3 }}>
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
                    {equipped ? '卸下核心' : '装配核心'}
                  </button>
                ) : (
                  <span className="df-pill">🔒 通关第 {core.unlockStage} 关解锁</span>
                )}
              </div>
            );
          })}
        </div>
      </div>

      {/* 4 Gun Skins */}
      <div className="df-card">
        <div className="df-card-header">
          <h3 className="df-section-title">🔫 枪械皮肤（{profile.unlockedSkins.length}/4）</h3>
          <span className="df-muted">永久加成主武器性能</span>
        </div>

        <div className="df-armory-grid">
          {GUN_SKINS.map((skin) => {
            const unlocked = profile.unlockedSkins.includes(skin.id);
            const equipped = profile.equippedSkinId === skin.id;
            return (
              <div
                key={skin.id}
                className={`df-armory-item ${equipped ? 'df-armory-item--equipped' : ''}`}
                style={unlocked && !equipped ? { borderColor: skin.accentColor } : undefined}
              >
                <div>
                  <div style={{ fontSize: 12, fontWeight: 800, color: skin.accentColor }}>
                    {skin.name}
                  </div>
                  <div className="df-muted" style={{ marginTop: 3 }}>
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
                    {equipped ? '已装备' : '切换枪皮'}
                  </button>
                ) : (
                  <span className="df-pill">🔒 通关第 {skin.unlockStage} 关解锁</span>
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
            <h3 className="df-section-title">🏆 全服排行榜</h3>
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
            查看全服排行榜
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
          <h3 className="df-section-title">
            🎖️ 战场成就（{unlockedSet.size}/{ACHIEVEMENTS.length}）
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
                <div>
                  <div style={{ fontSize: 12, fontWeight: 800 }}>
                    {done ? '✅ ' : '⬜ '}
                    {ach.name}
                  </div>
                  <div className="df-muted">{ach.description}</div>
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
