import { useMemo, useState } from 'react';
import {
  BOARD_IDS,
  BOSS_MAP,
  CHAPTERS,
  CORE_MAP,
  GUN_SKIN_MAP,
  STAGES,
  type BoardId,
  type CoreId,
  type GunSkinId,
} from '../../data';
import type { BattleMode } from '../../engine/types';
import { DAILY_FREE_SWEEP_LIMIT, type PlayerProfile, type SweepOutcomeData } from '../../meta';
import type { MetaCommand, MetaDispatchResult } from '../../platform/metaGateway';
import { HERO_BANNER_URL, portraitUrl } from '../../scene/atlasManifest';
import { formatNumber, getDailySweepsLeft, type UiSoundKind } from './format';
import {
  IconCoreModule,
  IconDrone,
  IconEndless,
  IconFire,
  IconLock,
  IconRifle,
  IconSkull,
  IconStar,
  IconSweep,
  IconTrophy,
} from './TacticalIcons';

export interface CampaignTabProps {
  profile: PlayerProfile;
  playerAtk: number;
  busy: boolean;
  onDispatch: (cmd: MetaCommand) => Promise<MetaDispatchResult>;
  onStartBattle: (mode: BattleMode, stageId: number) => void;
  onOpenBoards: (boardId?: BoardId) => void;
  onFeedback: (msg: string, tone?: 'info' | 'ok' | 'warn') => void;
  onPlayUiSound?: (kind: UiSoundKind) => void;
}

export function CampaignTab({
  profile,
  playerAtk,
  busy,
  onDispatch,
  onStartBattle,
  onOpenBoards,
  onFeedback,
  onPlayUiSound,
}: CampaignTabProps) {
  const frontierStage = Math.min(20, profile.stats.highestStageCleared + 1);
  const initialChapter = (Math.ceil(frontierStage / 5) as 1 | 2 | 3 | 4) || 1;

  const [chapterId, setChapterId] = useState<1 | 2 | 3 | 4>(initialChapter);
  const [selectedStageId, setSelectedStageId] = useState<number>(frontierStage);

  const chapterDef = useMemo(
    () => CHAPTERS.find((c) => c.id === chapterId) ?? CHAPTERS[0],
    [chapterId],
  );

  const chapterStages = useMemo(
    () => STAGES.filter((s) => s.chapterId === chapterId),
    [chapterId],
  );

  const selectedStage = useMemo(
    () => STAGES.find((s) => s.id === selectedStageId) ?? chapterStages[0] ?? STAGES[0],
    [selectedStageId, chapterStages],
  );

  const chapterClearedCount = useMemo(() => {
    const [start, end] = chapterDef.stageRange;
    let count = 0;
    for (let id = start; id <= end; id++) {
      if ((profile.stats.stageStars[String(id)] ?? 0) >= 1) count++;
    }
    return count;
  }, [chapterDef, profile.stats.stageStars]);

  const equippedSkin =
    GUN_SKIN_MAP[profile.equippedSkinId as GunSkinId] ?? GUN_SKIN_MAP.standard_rifle;
  const equippedCore = profile.equippedCoreId
    ? (CORE_MAP[profile.equippedCoreId as CoreId] ?? null)
    : null;
  const selectedBoss = selectedStage.bossId ? BOSS_MAP[selectedStage.bossId] : null;

  const sweepsLeft = getDailySweepsLeft(profile);
  const endlessUnlocked = profile.stats.highestStageCleared >= 5;
  const selectedUnlocked = selectedStage.id <= profile.stats.highestStageCleared + 1;
  const selectedCleared = (profile.stats.stageStars[String(selectedStage.id)] ?? 0) >= 1;

  const handleSelectChapter = (nextChapter: 1 | 2 | 3 | 4) => {
    onPlayUiSound?.('click');
    setChapterId(nextChapter);
    const firstInChapter = STAGES.find((s) => s.chapterId === nextChapter);
    if (firstInChapter) {
      const bestUnlocked = STAGES.filter(
        (s) => s.chapterId === nextChapter && s.id <= profile.stats.highestStageCleared + 1,
      ).at(-1);
      setSelectedStageId(bestUnlocked?.id ?? firstInChapter.id);
    }
  };

  const handleSweep = async () => {
    onPlayUiSound?.('click');
    const res = await onDispatch({ type: 'sweep_stage', stageId: selectedStage.id });
    if (res.ok && res.data) {
      const data = res.data as SweepOutcomeData;
      const washText = data.washStones > 0 ? ` + 洗练石×${data.washStones}` : '';
      onFeedback(
        `扫荡第 ${selectedStage.id} 关完成：金币+${formatNumber(data.gold)}、图纸+${data.blueprints}、普通钥匙+${data.normalKeys}${washText}（今日剩余 ${data.sweepsLeft}/${DAILY_FREE_SWEEP_LIMIT}）`,
        'ok',
      );
    }
  };

  const handleStartCampaign = () => {
    if (!selectedUnlocked) return;
    onPlayUiSound?.('click');
    onStartBattle('campaign', selectedStage.id);
  };

  const handleStartEndless = () => {
    if (!endlessUnlocked) return;
    onPlayUiSound?.('click');
    onStartBattle('endless', 0);
  };

  return (
    <>
      {/* Immersive Hero Stage Showcase Banner */}
      <section className="df-hero-stage" aria-label="当前出征战场预览">
        <img
          src={HERO_BANNER_URL}
          alt="末日开火先锋官出征"
          className="df-hero-stage-img"
          onError={(e) => {
            e.currentTarget.style.display = 'none';
          }}
        />
        <div className="df-hero-stage-scanlines" aria-hidden="true" />
        <div className="df-hero-stage-vignette" aria-hidden="true" />

        {/* Top Row: Chapter Tactical Badge & Free-play Tag */}
        <div className="df-hero-stage-top">
          <span
            className="df-hero-chapter-badge"
            style={{ borderColor: chapterDef.accentColor }}
          >
            <span
              className="df-hero-chapter-dot"
              style={{ background: chapterDef.accentColor }}
            />
            <span>
              CH.0{chapterDef.id} · {chapterDef.name}
            </span>
            <span className="df-hero-chapter-prog">{chapterClearedCount}/5</span>
          </span>
          <span className="df-pill df-pill--ok">0 体力畅玩</span>
        </div>

        {/* Bottom Row: Selected Mission Info + Equipped Vanguard & Core Pet Mini-Badges */}
        <div className="df-hero-stage-bottom">
          <div className="df-hero-mission-info">
            <div className="df-hero-mission-kicker">
              <span>OPERATION STAGE {String(selectedStage.id).padStart(2, '0')}</span>
              {selectedBoss && (
                <span className="df-pill df-pill--boss">
                  <IconSkull size={10} color="#fca5a5" />
                  <span>{selectedBoss.name}</span>
                </span>
              )}
            </div>
            <h2 className="df-hero-mission-title">
              第 {selectedStage.id} 关 · {selectedStage.name}
            </h2>
            <div className="df-hero-mission-note">{selectedStage.milestoneNote}</div>
          </div>

          {/* Right Loadout Mini-Badges: Hero + Companion Core Pet */}
          <div className="df-hero-loadout-stack">
            <div
              className="df-loadout-mini"
              style={{ borderColor: equippedSkin.accentColor }}
              title={`当前先锋官武器：${equippedSkin.name}`}
            >
              <div className="df-loadout-mini-avatar">
                <IconRifle size={14} color={equippedSkin.accentColor} />
                <img
                  src={portraitUrl(`hero_${equippedSkin.id}`)}
                  alt={equippedSkin.name}
                  className="df-loadout-mini-img"
                  onError={(e) => {
                    e.currentTarget.style.display = 'none';
                  }}
                />
              </div>
              <div className="df-loadout-mini-text">
                <span className="df-loadout-mini-role">先锋官</span>
                <span className="df-loadout-mini-name">{equippedSkin.name}</span>
              </div>
            </div>

            <div
              className="df-loadout-mini"
              style={{ borderColor: equippedCore ? equippedCore.accentColor : '#334155' }}
              title={
                equippedCore
                  ? `当前核心伴飞宠物：${equippedCore.name}`
                  : '未装配核心伴飞宠物'
              }
            >
              <div className="df-loadout-mini-avatar">
                <IconDrone size={14} color={equippedCore?.accentColor ?? '#64748b'} />
                {equippedCore && (
                  <img
                    src={portraitUrl(equippedCore.id)}
                    alt={equippedCore.name}
                    className="df-loadout-mini-img"
                    onError={(e) => {
                      e.currentTarget.style.display = 'none';
                    }}
                  />
                )}
              </div>
              <div className="df-loadout-mini-text">
                <span className="df-loadout-mini-role">伴飞核心</span>
                <span className="df-loadout-mini-name">
                  {equippedCore ? equippedCore.name : '未装配'}
                </span>
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* Primary Heavy 3D Action Deck: Fire Now + Free Sweep */}
      <div className="df-campaign-cta">
        <button
          type="button"
          className="df-btn df-btn--fire df-btn--fire-hero"
          disabled={!selectedUnlocked || busy}
          onClick={handleStartCampaign}
        >
          {selectedUnlocked ? (
            <span className="df-inline-icon">
              <IconFire size={19} color="#1a0b02" />
              <span>立即开火</span>
            </span>
          ) : (
            <span className="df-inline-icon">
              <IconLock size={14} color="#fde68a" />
              <span>需先通第 {selectedStage.id - 1} 关</span>
            </span>
          )}
        </button>

        <button
          type="button"
          className="df-btn df-btn--cyan df-btn--sweep"
          disabled={!selectedCleared || sweepsLeft <= 0 || busy}
          onClick={() => void handleSweep()}
        >
          <span className="df-inline-icon">
            <IconSweep size={14} color="#7dd3fc" />
            <span>免费扫荡</span>
          </span>
          <span className="df-sweep-count">
            {sweepsLeft}/{DAILY_FREE_SWEEP_LIMIT}
          </span>
        </button>
      </div>

      {/* 4 Chapter Selector */}
      <div className="df-chapter-tabs" role="tablist" aria-label="主线章节">
        {CHAPTERS.map((ch) => {
          const [start, end] = ch.stageRange;
          let clearedCount = 0;
          for (let id = start; id <= end; id++) {
            if ((profile.stats.stageStars[String(id)] ?? 0) >= 1) clearedCount++;
          }
          const active = ch.id === chapterId;
          return (
            <button
              key={ch.id}
              type="button"
              role="tab"
              aria-selected={active}
              className={`df-chapter-btn ${active ? 'df-chapter-btn--active' : ''}`}
              style={
                active
                  ? {
                      borderColor: ch.accentColor,
                      boxShadow: `inset 0 2px 0 ${ch.accentColor}, 0 4px 14px rgba(0,0,0,0.35)`,
                    }
                  : undefined
              }
              onClick={() => handleSelectChapter(ch.id)}
            >
              <span className="df-chapter-name">{ch.name}</span>
              <span className="df-chapter-prog">
                {start}-{end}关 · {clearedCount}/5
              </span>
            </button>
          );
        })}
      </div>

      {/* 5 Stage Cards for Selected Chapter */}
      <div className="df-stage-list">
        {chapterStages.map((st) => {
          const stars = profile.stats.stageStars[String(st.id)] ?? 0;
          const unlocked = st.id <= profile.stats.highestStageCleared + 1;
          const selected = st.id === selectedStage.id;
          const boss = st.bossId ? BOSS_MAP[st.bossId] : null;
          const atkClass =
            playerAtk >= st.recommendedAtk
              ? 'df-atk-ok'
              : playerAtk >= st.recommendedAtk * 0.78
                ? 'df-atk-warn'
                : 'df-atk-low';

          return (
            <button
              key={st.id}
              type="button"
              className={`df-stage-card ${selected ? 'df-stage-card--selected' : ''} ${!unlocked ? 'df-stage-card--locked' : ''}`}
              onClick={() => {
                onPlayUiSound?.('click');
                setSelectedStageId(st.id);
              }}
            >
              <div className="df-stage-top">
                <div className="df-stage-title">
                  <span className="df-stage-num">{String(st.id).padStart(2, '0')}</span>
                  <span>{st.name}</span>
                  {boss && (
                    <span className="df-pill df-pill--boss">
                      <IconSkull size={10} color="#fca5a5" />
                      <span>{boss.name}</span>
                    </span>
                  )}
                </div>
                {unlocked ? (
                  <span className="df-stars" aria-label={`${stars}星`}>
                    {[1, 2, 3].map((n) => (
                      <IconStar key={n} size={13} filled={n <= stars} />
                    ))}
                  </span>
                ) : (
                  <span className="df-pill">
                    <IconLock size={10} color="#94a3b8" />
                    <span>未解锁</span>
                  </span>
                )}
              </div>

              <div className="df-stage-meta">
                <span>
                  {st.totalWaves} 波 · 推荐攻击{' '}
                  <span className={atkClass}>{st.recommendedAtk}</span>
                </span>
                <span>
                  {stars > 0
                    ? '已首通'
                    : `首通 ${st.firstClearReward.diamond}钻 / ${st.firstClearReward.blueprints}图 / ${st.firstClearReward.radiantKeys}璀璨`}
                </span>
              </div>

              {(st.unlockCoreId || st.unlockSkinId || st.unlockEndless) && (
                <div className="df-unlock-pills">
                  {st.unlockCoreId && (
                    <span className="df-pill df-pill--unlock">
                      <IconCoreModule size={10} color="#7dd3fc" />
                      <span>核心解锁：{CORE_MAP[st.unlockCoreId].name}</span>
                    </span>
                  )}
                  {st.unlockSkinId && (
                    <span className="df-pill df-pill--t0">
                      <IconRifle size={10} color="#fef08a" />
                      <span>枪皮解锁：{GUN_SKIN_MAP[st.unlockSkinId].name}</span>
                    </span>
                  )}
                  {st.unlockEndless && (
                    <span className="df-pill df-pill--ok">
                      <IconEndless size={10} color="#86efac" />
                      <span>解锁无尽尸潮模式</span>
                    </span>
                  )}
                </div>
              )}
            </button>
          );
        })}
      </div>

      {/* Endless Mode Heavy Banner */}
      <div className="df-card df-endless-card">
        <div className="df-card-header">
          <div>
            <h3 className="df-section-title df-inline-icon">
              <IconEndless size={16} color="#c084fc" />
              <span>无尽尸潮冲榜</span>
            </h3>
            <div className="df-muted">
              历史最高：{profile.stats.bestEndlessWave} 波 · 每 5 波掉钥匙/图纸，每 10 波掉洗练石/璀璨钥匙
            </div>
          </div>
          <button
            type="button"
            className="df-mini-btn df-inline-icon"
            onClick={() => {
              onPlayUiSound?.('click');
              onOpenBoards(BOARD_IDS.ENDLESS_WAVE);
            }}
          >
            <IconTrophy size={11} color="#facc15" />
            <span>无尽榜</span>
          </button>
        </div>
        <button
          type="button"
          className="df-btn df-btn--purple"
          disabled={!endlessUnlocked || busy}
          onClick={handleStartEndless}
        >
          {endlessUnlocked ? (
            <span className="df-inline-icon">
              <IconEndless size={15} color="#f3e8ff" />
              <span>挑战无尽尸潮（不限次数）</span>
            </span>
          ) : (
            <span className="df-inline-icon">
              <IconLock size={12} color="#cbd5e1" />
              <span>通关主线第 5 关解锁</span>
            </span>
          )}
        </button>
      </div>
    </>
  );
}
