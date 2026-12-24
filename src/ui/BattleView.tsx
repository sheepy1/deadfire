import { useCallback, useEffect, useRef, useState } from 'react';
import { getAudioManager } from '../audio';
import { BOSS_MAP, STAGE_MAP, type CardId } from '../data';
import {
  ENGINE_FIXED_DT_MS,
  createBattleEngine,
  type BattleEngine,
  type BattleEvent,
  type BattleMode,
  type BattleSnapshot,
  type CombatStats,
  type RunSummary,
} from '../engine';
import type { BattleScene } from '../scene/BattleScene';
import {
  BattleHud,
  BossAlertBanner,
  RunResultModal,
  SkillPickerModal,
  type RunResultNewRecords,
  type RunResultRewards,
} from './battle';

const MAX_STEPS_PER_FRAME = 4;
const HUD_SYNC_INTERVAL_MS = 66;
const BOSS_BANNER_DURATION_MS = 2600;

export interface BattleResultPresentation {
  rewards: RunResultRewards | null;
  newRecords?: RunResultNewRecords;
}

export interface BattleViewProps {
  mode: BattleMode;
  stageId: number;
  seed: number;
  stats: CombatStats;
  externalPaused: boolean;
  onRunComplete: (summary: RunSummary) => Promise<BattleResultPresentation>;
  onRetry: () => void;
  onNextStage?: () => void;
  onRetreat: () => void;
  onOpenBoards: () => void;
}

function resolveChapterId(mode: BattleMode, stageId: number): 1 | 2 | 3 | 4 {
  if (mode === 'endless') return 1;
  return STAGE_MAP[stageId]?.chapterId ?? 1;
}

export function BattleView({
  mode,
  stageId,
  seed,
  stats,
  externalPaused,
  onRunComplete,
  onRetry,
  onNextStage,
  onRetreat,
  onOpenBoards,
}: BattleViewProps) {
  const canvasHostRef = useRef<HTMLDivElement | null>(null);
  const engineRef = useRef<BattleEngine | null>(null);
  const sceneRef = useRef<BattleScene | null>(null);
  const pendingEventsRef = useRef<BattleEvent[]>([]);
  const completedRef = useRef(false);
  const bossBannerTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const [snapshot, setSnapshot] = useState<BattleSnapshot>(() => {
    const initial = createBattleEngine({ mode, stageId, seed, stats });
    engineRef.current = initial;
    return initial.getSnapshot();
  });
  const [sceneReady, setSceneReady] = useState(false);
  const [sceneError, setSceneError] = useState<string | null>(null);
  const [speed, setSpeed] = useState<1 | 2>(1);
  const [localPaused, setLocalPaused] = useState(false);
  const [muted, setMuted] = useState(() => getAudioManager().isMuted());
  const [bossBanner, setBossBanner] = useState<{ name: string; desc?: string } | null>(null);
  const [resultPresentation, setResultPresentation] = useState<BattleResultPresentation | null>(
    null,
  );

  const speedRef = useRef<1 | 2>(speed);
  speedRef.current = speed;
  const effectivePausedRef = useRef(false);
  effectivePausedRef.current = localPaused || externalPaused;
  const onRunCompleteRef = useRef(onRunComplete);
  onRunCompleteRef.current = onRunComplete;

  const triggerBossBanner = useCallback((name: string, desc?: string) => {
    setBossBanner({ name, desc });
    if (bossBannerTimerRef.current) clearTimeout(bossBannerTimerRef.current);
    bossBannerTimerRef.current = setTimeout(() => {
      setBossBanner(null);
      bossBannerTimerRef.current = null;
    }, BOSS_BANNER_DURATION_MS);
  }, []);

  useEffect(() => {
    const audio = getAudioManager();
    audio.setPaused(localPaused || externalPaused);
  }, [localPaused, externalPaused]);

  useEffect(() => {
    let cancelled = false;
    let rafId = 0;

    // Ensure fresh engine instance for this run key
    if (!engineRef.current || engineRef.current.config.seed !== seed) {
      engineRef.current = createBattleEngine({ mode, stageId, seed, stats });
      setSnapshot(engineRef.current.getSnapshot());
    }
    completedRef.current = false;
    pendingEventsRef.current = [];

    const host = canvasHostRef.current;
    if (!host) return;

    const chapterId = resolveChapterId(mode, stageId);
    const audio = getAudioManager();

    void import('../scene/BattleScene')
      .then(async ({ BattleScene: BattleSceneClass }) => {
        if (cancelled || !canvasHostRef.current) return;
        const scene = await BattleSceneClass.create({
          container: canvasHostRef.current,
          chapterId,
          onFocusPoint: (x, y) => {
            const eng = engineRef.current;
            if (!eng || effectivePausedRef.current) return;
            const snap = eng.getSnapshot();
            if (snap.phase !== 'running') return;
            const evs = eng.dispatch({ type: 'focus_point', x, y });
            if (evs.length > 0) pendingEventsRef.current.push(...evs);
          },
        });
        if (cancelled) {
          scene.destroy();
          return;
        }
        sceneRef.current = scene;
        setSceneReady(true);

        // Initial frame render
        const initSnap = engineRef.current!.getSnapshot();
        scene.render(initSnap, [], 16.67);

        let lastTime = performance.now();
        let accumulatorMs = 0;
        let lastHudSync = lastTime;
        let lastPhase = initSnap.phase;
        let lastLevel = initSnap.level;
        let lastWave = initSnap.wave;
        let lastBossId = initSnap.bossActive?.id ?? null;
        let lastSkillCount = initSnap.activeSkills.length;

        // Lightweight read-only telemetry for runtime FPS verification
        let fpsFrames = 0;
        let fpsWindowStart = lastTime;
        let pausedRenderedOnce = false;

        const loop = (now: number) => {
          if (cancelled) return;
          rafId = requestAnimationFrame(loop);

          const rawDt = Math.max(0, Math.min(100, now - lastTime));
          lastTime = now;

          const eng = engineRef.current;
          const activeScene = sceneRef.current;
          if (!eng || !activeScene) return;

          const frameEvents: BattleEvent[] =
            pendingEventsRef.current.length > 0 ? pendingEventsRef.current.splice(0) : [];

          let snap = eng.getSnapshot();
          const isPausedNow = effectivePausedRef.current;

          if (!isPausedNow && snap.phase === 'running') {
            pausedRenderedOnce = false;
            accumulatorMs += rawDt * speedRef.current;
            let steps = 0;
            while (accumulatorMs >= ENGINE_FIXED_DT_MS && steps < MAX_STEPS_PER_FRAME) {
              const stepEvents = eng.step();
              if (stepEvents.length > 0) {
                for (let i = 0; i < stepEvents.length; i++) {
                  frameEvents.push(stepEvents[i]);
                }
              }
              accumulatorMs -= ENGINE_FIXED_DT_MS;
              steps++;
              snap = eng.getSnapshot();
              if (snap.phase !== 'running') {
                accumulatorMs = 0;
                break;
              }
            }
            if (steps === MAX_STEPS_PER_FRAME && accumulatorMs > ENGINE_FIXED_DT_MS * 2) {
              accumulatorMs = 0;
            }
          } else {
            accumulatorMs = 0;
          }

          // Skip redundant WebGL redraws while fully paused with no pending events
          if (isPausedNow && frameEvents.length === 0 && pausedRenderedOnce) {
            return;
          }

          // Consume merged frame events once at end of render frame (2x-speed safe)
          activeScene.render(snap, frameEvents, isPausedNow ? 0 : rawDt);
          if (isPausedNow) {
            pausedRenderedOnce = true;
          }
          if (frameEvents.length > 0) {
            audio.consumeEvents(frameEvents);
            for (const ev of frameEvents) {
              if (ev.type === 'boss_spawn') {
                const def = BOSS_MAP[ev.bossId];
                triggerBossBanner(ev.name, def?.description);
              }
            }
          }

          // Endless chapter theme rotation every 10 waves (visual flair)
          if (mode === 'endless' && snap.wave !== lastWave) {
            const chapterCycle = ((((Math.floor((snap.wave - 1) / 10)) % 4) + 1) as
              | 1
              | 2
              | 3
              | 4);
            void activeScene.setChapter(chapterCycle);
          }

          const currentBossId = snap.bossActive?.id ?? null;
          const urgentChange =
            snap.phase !== lastPhase ||
            snap.level !== lastLevel ||
            snap.wave !== lastWave ||
            currentBossId !== lastBossId ||
            snap.activeSkills.length !== lastSkillCount;

          if (urgentChange || now - lastHudSync >= HUD_SYNC_INTERVAL_MS) {
            lastHudSync = now;
            lastPhase = snap.phase;
            lastLevel = snap.level;
            lastWave = snap.wave;
            lastBossId = currentBossId;
            lastSkillCount = snap.activeSkills.length;
            setSnapshot(snap);
          }

          if (
            !completedRef.current &&
            (snap.phase === 'victory' || snap.phase === 'defeat') &&
            snap.summary
          ) {
            completedRef.current = true;
            setSnapshot(snap);
            void onRunCompleteRef.current(snap.summary).then((presentation) => {
              if (!cancelled) {
                setResultPresentation(presentation);
              }
            });
          }

          // Passive read-only FPS telemetry
          fpsFrames++;
          if (now - fpsWindowStart >= 500) {
            const fps = Math.round((fpsFrames * 1000) / (now - fpsWindowStart));
            (window as unknown as Record<string, unknown>).__DEADFIRE_METRICS__ = {
              fps,
              enemies: snap.enemies.length,
              projectiles: snap.projectiles.length,
              hazards: snap.hazards.length,
              wave: snap.wave,
              speed: speedRef.current,
              phase: snap.phase,
            };
            fpsFrames = 0;
            fpsWindowStart = now;
          }
        };

        rafId = requestAnimationFrame(loop);
      })
      .catch((err) => {
        if (!cancelled) {
          setSceneError(err instanceof Error ? err.message : '战场渲染初始化失败');
        }
      });

    return () => {
      cancelled = true;
      if (rafId) cancelAnimationFrame(rafId);
      if (bossBannerTimerRef.current) {
        clearTimeout(bossBannerTimerRef.current);
        bossBannerTimerRef.current = null;
      }
      if (sceneRef.current) {
        sceneRef.current.destroy();
        sceneRef.current = null;
      }
    };
  }, [mode, stageId, seed, stats, triggerBossBanner]);

  const handlePickCard = useCallback((cardId: CardId) => {
    const eng = engineRef.current;
    if (!eng) return;
    getAudioManager().unlock();
    getAudioManager().playUi('click');
    const evs = eng.dispatch({ type: 'pick_card', cardId });
    if (evs.length > 0) pendingEventsRef.current.push(...evs);
    setSnapshot(eng.getSnapshot());
  }, []);

  const handleReroll = useCallback(() => {
    const eng = engineRef.current;
    if (!eng) return;
    getAudioManager().unlock();
    getAudioManager().playUi('click');
    const evs = eng.dispatch({ type: 'reroll_offers' });
    if (evs.length > 0) pendingEventsRef.current.push(...evs);
    setSnapshot(eng.getSnapshot());
  }, []);

  const handleToggleSpeed = useCallback(() => {
    getAudioManager().unlock();
    getAudioManager().playUi('click');
    setSpeed((prev) => (prev === 1 ? 2 : 1));
  }, []);

  const handleTogglePause = useCallback(() => {
    getAudioManager().unlock();
    getAudioManager().playUi('click');
    setLocalPaused((prev) => !prev);
  }, []);

  const handleToggleMute = useCallback(() => {
    const audio = getAudioManager();
    audio.unlock();
    const next = !audio.isMuted();
    audio.setMuted(next);
    setMuted(next);
  }, []);

  const isEnded = (snapshot.phase === 'victory' || snapshot.phase === 'defeat') && snapshot.summary;

  return (
    <div className="portrait-shell portrait-battle" data-testid="battle-view">
      <div ref={canvasHostRef} className="battle-canvas-host" data-testid="battle-canvas-host" />

      {!sceneReady && !sceneError && (
        <div className="battle-loading-mask" data-testid="battle-loading">
          <div className="battle-loading-spinner" />
          <span>防线部署中…</span>
        </div>
      )}

      {sceneError && (
        <div className="battle-loading-mask">
          <span style={{ color: '#f87171' }}>战场加载失败：{sceneError}</span>
          <button className="btn btn-secondary" style={{ width: 'auto', marginTop: 12 }} onClick={onRetreat}>
            返回大厅
          </button>
        </div>
      )}

      <BattleHud
        snapshot={snapshot}
        speed={speed}
        paused={localPaused || externalPaused}
        muted={muted}
        onToggleSpeed={handleToggleSpeed}
        onTogglePause={handleTogglePause}
        onToggleMute={handleToggleMute}
        onRestart={onRetry}
        onRetreat={onRetreat}
      />

      <BossAlertBanner bossName={bossBanner?.name ?? null} bossDesc={bossBanner?.desc} />

      {snapshot.phase === 'picking_skill' && (
        <SkillPickerModal
          offers={snapshot.offers}
          level={snapshot.level}
          pendingLevelUps={snapshot.pendingLevelUps}
          rerollsLeft={snapshot.rerollsLeft}
          onPick={handlePickCard}
          onReroll={handleReroll}
        />
      )}

      {isEnded && snapshot.summary && (
        <RunResultModal
          summary={snapshot.summary}
          rewards={resultPresentation?.rewards ?? null}
          newRecords={resultPresentation?.newRecords}
          onRetry={onRetry}
          onNextStage={
            snapshot.mode === 'campaign' && snapshot.summary.victory && snapshot.stageId < 20
              ? onNextStage
              : undefined
          }
          onLobby={onRetreat}
          onOpenBoards={onOpenBoards}
        />
      )}
    </div>
  );
}

export default BattleView;
