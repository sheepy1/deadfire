import { Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { Viewer } from '@one2x/medeo-sdk';
import {
  BOARD_IDS,
  CORE_MAP,
  DATA_SCHEMA_VERSION,
  GUN_SKIN_MAP,
  STAGE_MAP,
  type BoardId,
} from '../data';
import { getAudioManager, type UiSoundKind } from '../audio';
import type { BattleMode, RunSummary } from '../engine/types';
import {
  deriveCombatStats,
  type BattleResultOutcomeData,
  type PlayerProfile,
} from '../meta';
import { getMedeoClient, type RunMatchHandle } from '../platform/medeoClient';
import type { MetaCommand, MetaDispatchResult } from '../platform/metaGateway';
import { LobbyShell } from './lobby';
import type { BattleResultPresentation } from './BattleView';

// Strict L0 lazy split: PixiJS v8 + BattleScene + BattleEngine live in an async chunk
const LazyBattleView = lazy(() => import('./BattleView'));

interface ActiveBattleRun {
  runKey: number;
  mode: BattleMode;
  stageId: number;
  seed: number;
}

export function App() {
  const client = getMedeoClient();
  const [viewer, setViewer] = useState<Viewer | null>(null);
  const [profile, setProfile] = useState<PlayerProfile | null>(null);
  const [externalPaused, setExternalPaused] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [activeRun, setActiveRun] = useState<ActiveBattleRun | null>(null);

  const subjectRef = useRef<string>('offline_guest');
  const profileRef = useRef<PlayerProfile | null>(null);
  profileRef.current = profile;
  const reqSeqRef = useRef(0);
  const activeRunKeyRef = useRef(0);
  const matchHandleByRunRef = useRef(new Map<number, Promise<RunMatchHandle>>());

  useEffect(() => {
    let mounted = true;

    if (client.signInFailure) {
      setNotice(`上次登录未成功（${client.signInFailure}），当前继续匿名游玩`);
    }

    const loadForSubject = async (subject: string, previousSubject: string | null) => {
      subjectRef.current = subject;
      if (previousSubject) {
        const migrated = await client.store.migrateAnonymous?.(previousSubject, subject);
        if (migrated && mounted && subjectRef.current === subject) {
          profileRef.current = migrated.profile;
          setProfile(migrated.profile);
          setNotice('已将匿名进度无损迁移到当前 Medeo 账号');
          void client.syncAchievements(migrated.profile.achievementsUnlocked);
          return;
        }
      }
      const loaded = await client.store.load(subject);
      if (mounted && subjectRef.current === subject) {
        profileRef.current = loaded.profile;
        setProfile(loaded.profile);
        if (loaded.profile.achievementsUnlocked.length > 0) {
          void client.syncAchievements(loaded.profile.achievementsUnlocked);
        }
      }
    };

    void client.boot().then((v) => {
      if (!mounted) return;
      setViewer(v);
      const subject = v?.subject ?? 'offline_guest';
      void loadForSubject(subject, v?.previous_subject ?? null);
      client.track('app_boot', { schema: DATA_SCHEMA_VERSION, embedded: client.embedded });
    });

    const offViewer = client.onViewerChange((next) => {
      if (!mounted) return;
      setViewer(next);
      void loadForSubject(next.subject, next.previous_subject);
    });
    const offPause = client.onPause(() => {
      if (!mounted) return;
      setExternalPaused(true);
      getAudioManager().setPaused(true);
    });
    const offResume = client.onResume(() => {
      if (!mounted) return;
      setExternalPaused(false);
      getAudioManager().setPaused(false);
    });
    const offReplaced = client.onSeatReplaced(() => {
      if (mounted) {
        setNotice('检测到本游戏已在你的另一个页面打开，当前页面已暂停联机排位');
      }
    });

    return () => {
      mounted = false;
      offViewer();
      offPause();
      offResume();
      offReplaced();
      for (const pendingHandle of matchHandleByRunRef.current.values()) {
        void pendingHandle.then((h) => h.close());
      }
      matchHandleByRunRef.current.clear();
    };
  }, [client]);

  // Idle silent warm-up of L1 battle chunk & atlas AFTER L0 lobby has painted
  useEffect(() => {
    if (!profile || activeRun) return;
    const timer = setTimeout(() => {
      void import('./BattleView');
      void import('../scene/BattleScene').then((mod) => mod.preloadBattleAssets(1)).catch(() => {});
    }, 1200);
    return () => clearTimeout(timer);
  }, [profile !== null, activeRun === null]);

  const handleDispatch = useCallback(
    async (cmd: MetaCommand): Promise<MetaDispatchResult> => {
      const current = profileRef.current;
      if (!current) {
        return { ok: false, profile: current as unknown as PlayerProfile, reason: 'not_loaded' };
      }
      const reqId = `df_${Date.now()}_${++reqSeqRef.current}`;
      const res = await client.metaGateway.dispatch(subjectRef.current, current, cmd, reqId);
      if (res.ok) {
        profileRef.current = res.profile;
        setProfile(res.profile);
        if (res.newAchievements && res.newAchievements.length > 0) {
          void client.syncAchievements([...res.newAchievements]);
        }
      }
      return res;
    },
    [client],
  );

  const handlePlayUiSound = useCallback((kind: UiSoundKind) => {
    const audio = getAudioManager();
    audio.unlock();
    audio.playUi(kind);
  }, []);

  const handleStartBattle = useCallback(
    (mode: BattleMode, stageId: number) => {
      // Synchronous click-handler AudioContext unlock for iOS / mobile Safari
      const audio = getAudioManager();
      audio.unlock();
      audio.playUi('click');
      audio.playBgm('battle');

      const runKey = ++reqSeqRef.current;
      activeRunKeyRef.current = runKey;
      const seed = ((Date.now() ^ Math.imul(runKey, 0x9e3779b1)) >>> 0) || 1337;
      setActiveRun({
        runKey,
        mode,
        stageId,
        seed,
      });

      client.track('battle_start', { mode, stageId });
      const handlePromise = client.beginRankedRun({ mode, stageId });
      matchHandleByRunRef.current.set(runKey, handlePromise);
      void handlePromise.then((handle) => {
        if (activeRunKeyRef.current !== runKey && !matchHandleByRunRef.current.has(runKey)) {
          void handle.close();
        }
      });
    },
    [client],
  );

  const handleRunComplete = useCallback(
    async (runKey: number, summary: RunSummary): Promise<BattleResultPresentation> => {
      // Detach this run's match handle synchronously before any await so quick Next Stage / Retry
      // can never collide with or prematurely close the new run's handle.
      const handlePromise = matchHandleByRunRef.current.get(runKey) ?? null;
      matchHandleByRunRef.current.delete(runKey);

      const before = profileRef.current;
      const prevStage = before?.stats.highestStageCleared ?? 0;
      const prevEndless = before?.stats.bestEndlessWave ?? 0;
      const prevDps = before?.stats.bestPeakDps ?? 0;

      const res = await handleDispatch({ type: 'apply_battle_result', summary });
      const data = res.data as BattleResultOutcomeData | undefined;

      client.track('battle_end', {
        mode: summary.mode,
        stageId: summary.stageId,
        victory: summary.victory,
        wavesCleared: summary.wavesCleared,
        kills: summary.kills,
        peakDps: summary.peakDps,
      });

      // Submit T1 leaderboard scores only when strictly beating personal best and >= 1
      const handle = handlePromise ? await handlePromise : null;
      if (handle) {
        try {
          if (summary.mode === 'campaign' && summary.victory && summary.stageId > prevStage) {
            await handle.submitScore(BOARD_IDS.CAMPAIGN_STAGE, summary.stageId, {
              previousBest: prevStage,
              meta: { stars: summary.stars },
            });
          }
          if (summary.mode === 'endless' && summary.wavesCleared > prevEndless) {
            await handle.submitScore(BOARD_IDS.ENDLESS_WAVE, summary.wavesCleared, {
              previousBest: prevEndless,
              meta: { kills: summary.kills },
            });
          }
          if (summary.peakDps > prevDps) {
            await handle.submitScore(BOARD_IDS.PEAK_DPS, summary.peakDps, {
              previousBest: prevDps,
              meta: { mode: summary.mode, stageId: summary.stageId },
            });
          }
        } finally {
          await handle.close();
        }
      }

      if (!data) {
        return { rewards: null };
      }

      return {
        rewards: {
          gold: data.gold,
          diamond: data.diamond,
          blueprints: data.blueprints,
          normalKeys: data.normalKeys,
          radiantKeys: data.radiantKeys,
          washStones: data.washStones,
          isFirstClear: data.isFirstClear,
          unlockedCoreName: data.unlockedCoreId ? CORE_MAP[data.unlockedCoreId]?.name : undefined,
          unlockedSkinName: data.unlockedSkinId ? GUN_SKIN_MAP[data.unlockedSkinId]?.name : undefined,
        },
        newRecords: data.newRecords,
      };
    },
    [client, handleDispatch],
  );

  const handleRetreat = useCallback(() => {
    const audio = getAudioManager();
    audio.unlock();
    audio.playUi('click');
    audio.playBgm('lobby');
    const prevRunKey = activeRunKeyRef.current;
    activeRunKeyRef.current = 0;
    const handlePromise = matchHandleByRunRef.current.get(prevRunKey);
    matchHandleByRunRef.current.delete(prevRunKey);
    if (handlePromise) {
      void handlePromise.then((h) => h.close());
    }
    setActiveRun(null);
  }, []);

  const handleRetry = useCallback(() => {
    if (!activeRun) return;
    handleStartBattle(activeRun.mode, activeRun.stageId);
  }, [activeRun, handleStartBattle]);

  const handleNextStage = useCallback(() => {
    if (!activeRun || activeRun.mode !== 'campaign') return;
    const nextId = Math.min(20, activeRun.stageId + 1);
    if (STAGE_MAP[nextId]) {
      handleStartBattle('campaign', nextId);
    }
  }, [activeRun, handleStartBattle]);

  const handleOpenBoards = useCallback(
    (boardId?: BoardId) => {
      handlePlayUiSound('click');
      void client.openBoards(boardId ?? BOARD_IDS.ENDLESS_WAVE);
    },
    [client, handlePlayUiSound],
  );

  const handleSignIn = useCallback(async () => {
    handlePlayUiSound('click');
    const res = await client.signIn();
    if (!res.ok) {
      setNotice(`登录未完成（${res.reason ?? 'unknown'}），当前继续匿名游玩`);
    }
  }, [client, handlePlayUiSound]);

  const handleSignOut = useCallback(() => {
    handlePlayUiSound('click');
    void client.signOut();
  }, [client, handlePlayUiSound]);

  const activeStats = useMemo(() => {
    if (!profile || !activeRun) return null;
    return deriveCombatStats(profile);
    // Freeze stats for the active runKey so mid-battle profile changes do not mutate stats
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeRun?.runKey]);

  return (
    <div className="stage-frame">
      {!profile ? (
        <div className="portrait-shell boot-shell">
          <div className="hero-block">
            <h1 className="hero-title">末日开火</h1>
            <p className="hero-sub">DEADFIRE · 正在装载防线数据…</p>
          </div>
        </div>
      ) : activeRun && activeStats ? (
        <Suspense
          fallback={
            <div className="portrait-shell portrait-battle">
              <div className="battle-loading-mask">
                <div className="battle-loading-spinner" />
                <span>加载战场渲染模块…</span>
              </div>
            </div>
          }
        >
          <LazyBattleView
            key={activeRun.runKey}
            mode={activeRun.mode}
            stageId={activeRun.stageId}
            seed={activeRun.seed}
            stats={activeStats}
            externalPaused={externalPaused}
            onRunComplete={(summary) => handleRunComplete(activeRun.runKey, summary)}
            onRetry={handleRetry}
            onNextStage={handleNextStage}
            onRetreat={handleRetreat}
            onOpenBoards={() =>
              handleOpenBoards(
                activeRun.mode === 'endless' ? BOARD_IDS.ENDLESS_WAVE : BOARD_IDS.CAMPAIGN_STAGE,
              )
            }
          />
        </Suspense>
      ) : (
        <LobbyShell
          profile={profile}
          viewer={viewer}
          isLocalFallback={client.isLocalFallback}
          notice={notice}
          onDispatch={handleDispatch}
          onStartBattle={handleStartBattle}
          onOpenBoards={handleOpenBoards}
          onSignIn={() => void handleSignIn()}
          onSignOut={handleSignOut}
          onPlayUiSound={handlePlayUiSound}
        />
      )}
    </div>
  );
}
