import { useMemo, useState } from 'react';
import {
  BOARD_IDS,
  BOSS_MAP,
  CHAPTERS,
  CORE_MAP,
  GUN_SKIN_MAP,
  STAGES,
  type BoardId,
} from '../../data';
import type { BattleMode } from '../../engine/types';
import { DAILY_FREE_SWEEP_LIMIT, type PlayerProfile, type SweepOutcomeData } from '../../meta';
import type { MetaCommand, MetaDispatchResult } from '../../platform/metaGateway';
import { formatNumber, getDailySweepsLeft, type UiSoundKind } from './format';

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

  const chapterStages = useMemo(
    () => STAGES.filter((s) => s.chapterId === chapterId),
    [chapterId],
  );

  const selectedStage = useMemo(
    () => STAGES.find((s) => s.id === selectedStageId) ?? chapterStages[0] ?? STAGES[0],
    [selectedStageId, chapterStages],
  );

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
              style={active ? { borderColor: ch.accentColor } : undefined}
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
                  <span>
                    第 {st.id} 关 · {st.name}
                  </span>
                  {boss && <span className="df-pill df-pill--boss">BOSS · {boss.name}</span>}
                </div>
                {unlocked ? (
                  <span className="df-stars" aria-label={`${stars}星`}>
                    {[1, 2, 3].map((n) => (
                      <span key={n} className={n <= stars ? '' : 'df-stars-empty'}>
                        ★
                      </span>
                    ))}
                  </span>
                ) : (
                  <span className="df-pill">🔒 未解锁</span>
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
                <div style={{ display: 'flex', gap: 5, flexWrap: 'wrap' }}>
                  {st.unlockCoreId && (
                    <span className="df-pill df-pill--unlock">
                      核心解锁：{CORE_MAP[st.unlockCoreId].name}
                    </span>
                  )}
                  {st.unlockSkinId && (
                    <span className="df-pill df-pill--t0">
                      枪皮解锁：{GUN_SKIN_MAP[st.unlockSkinId].name}
                    </span>
                  )}
                  {st.unlockEndless && (
                    <span className="df-pill df-pill--ok">解锁无尽尸潮模式</span>
                  )}
                </div>
              )}
            </button>
          );
        })}
      </div>

      {/* Selected Stage Launch & Free Daily Sweep */}
      <div className="df-card">
        <div className="df-card-header">
          <div>
            <h3 className="df-section-title">
              当前目标：第 {selectedStage.id} 关 · {selectedStage.name}
            </h3>
            <div className="df-muted">{selectedStage.milestoneNote}</div>
          </div>
          <span className="df-pill df-pill--ok">0 体力畅玩</span>
        </div>

        <div className="df-campaign-cta">
          <button
            type="button"
            className="df-btn df-btn--fire"
            disabled={!selectedUnlocked || busy}
            onClick={handleStartCampaign}
          >
            {selectedUnlocked ? '🔥 立即开火' : `需先通第 ${selectedStage.id - 1} 关`}
          </button>

          <button
            type="button"
            className="df-btn df-btn--cyan"
            disabled={!selectedCleared || sweepsLeft <= 0 || busy}
            onClick={() => void handleSweep()}
          >
            免费扫荡 ({sweepsLeft}/{DAILY_FREE_SWEEP_LIMIT})
          </button>
        </div>
      </div>

      {/* Endless Mode Banner */}
      <div className="df-card df-endless-card">
        <div className="df-card-header">
          <div>
            <h3 className="df-section-title">♾️ 无尽尸潮冲榜</h3>
            <div className="df-muted">
              历史最高：{profile.stats.bestEndlessWave} 波 · 每 5 波掉钥匙/图纸，每 10 波掉洗练石/璀璨钥匙
            </div>
          </div>
          <button
            type="button"
            className="df-mini-btn"
            onClick={() => {
              onPlayUiSound?.('click');
              onOpenBoards(BOARD_IDS.ENDLESS_WAVE);
            }}
          >
            无尽榜
          </button>
        </div>
        <button
          type="button"
          className="df-btn df-btn--purple"
          disabled={!endlessUnlocked || busy}
          onClick={handleStartEndless}
        >
          {endlessUnlocked ? '挑战无尽尸潮（不限次数）' : '🔒 通关主线第 5 关解锁'}
        </button>
      </div>
    </>
  );
}
