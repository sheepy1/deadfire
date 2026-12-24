import { useEffect, useState } from 'react';
import type { Viewer } from '@one2x/medeo-sdk';
import { BOARD_IDS } from '../data';
import { ENGINE_VERSION } from '../engine';
import type { LoadedProfile } from '../platform/store';
import { getMedeoClient } from '../platform/medeoClient';

export function App() {
  const [viewer, setViewer] = useState<Viewer | null>(null);
  const [profileState, setProfileState] = useState<LoadedProfile | null>(null);
  const [paused, setPaused] = useState(false);
  const [notice, setNotice] = useState<string>('M0 规格（v0.2.0）与平台脚手架已就绪');

  useEffect(() => {
    const client = getMedeoClient();
    let mounted = true;

    if (client.signInFailure) {
      setNotice(`上次登录未成功（${client.signInFailure}），当前继续匿名游玩`);
    }

    const loadForSubject = async (subject: string, previousSubject: string | null) => {
      if (previousSubject) {
        const migrated = await client.store.migrateAnonymous?.(previousSubject, subject);
        if (migrated && mounted) {
          setProfileState(migrated);
          setNotice('已将匿名进度无损迁移到当前 Medeo 账号');
          void client.syncAchievements(migrated.profile.achievementsUnlocked);
          return;
        }
      }
      const loaded = await client.store.load(subject);
      if (mounted) {
        setProfileState(loaded);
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
      client.track('app_boot', { engine: ENGINE_VERSION, embedded: client.embedded });
    });

    const offViewer = client.onViewerChange((next) => {
      if (!mounted) return;
      setViewer(next);
      void loadForSubject(next.subject, next.previous_subject);
    });
    const offPause = client.onPause(() => mounted && setPaused(true));
    const offResume = client.onResume(() => mounted && setPaused(false));
    const offReplaced = client.onSeatReplaced(() => {
      if (mounted) setNotice('检测到本游戏已在你的另一个页面打开，当前页面已暂停联机排位');
    });

    return () => {
      mounted = false;
      offViewer();
      offPause();
      offResume();
      offReplaced();
    };
  }, []);

  const client = getMedeoClient();

  const handleSignIn = async () => {
    const res = await client.signIn();
    if (!res.ok) {
      setNotice(`登录未完成（${res.reason ?? 'unknown'}），当前继续匿名游玩`);
    }
  };

  const handleBoards = () => {
    void client.openBoards(BOARD_IDS.ENDLESS_WAVE);
  };

  return (
    <div className="stage-frame">
      <div className="portrait-shell">
        <header className="top-bar">
          <span className="badge">M0 · v0.2.0</span>
          <span className="status-label">
            {viewer?.kind === 'user'
              ? viewer.profile?.name ?? viewer.subject
              : viewer
                ? `匿名先锋官 (${viewer.subject.slice(0, 8)})`
                : '离线预览'}
          </span>
        </header>

        <main className="hero-block">
          <h1 className="hero-title">末日开火</h1>
          <p className="hero-sub">DEADFIRE · BASTION SURVIVOR</p>

          <section className="status-card" style={{ marginTop: 28, textAlign: 'left' }}>
            <div className="status-row">
              <span className="status-label">运行形态</span>
              <span className="status-value">
                {client.isLocalFallback ? '本地静态预览' : client.embedded ? 'Medeo 外壳嵌入' : 'Medeo 独立页'}
              </span>
            </div>
            <div className="status-row">
              <span className="status-label">云存档来源</span>
              <span className="status-value">{profileState?.source ?? '加载中…'}</span>
            </div>
            <div className="status-row">
              <span className="status-label">最高通关 / 无尽</span>
              <span className="status-value">
                第 {profileState?.profile.stats.highestStageCleared ?? 0} 关 /{' '}
                {profileState?.profile.stats.bestEndlessWave ?? 0} 波
              </span>
            </div>
            <div className="status-row">
              <span className="status-label">外壳暂停状态</span>
              <span className="status-value">{paused ? '已暂停（盖层打开）' : '活跃'}</span>
            </div>
            <div className="status-row">
              <span className="status-label">状态说明</span>
              <span className="status-value">{notice}</span>
            </div>
          </section>
        </main>

        <footer className="actions">
          <button
            className="btn btn-primary"
            onClick={() => setNotice('M1 战斗引擎与 M2 战场纵切片将在规格拍板后开工')}
          >
            准备就绪 · 等待规格确认
          </button>
          <div className="btn-row">
            <button className="btn btn-secondary" onClick={handleBoards}>
              查看排行榜
            </button>
            {viewer?.kind === 'user' ? (
              <button className="btn btn-secondary" onClick={() => void client.signOut()}>
                退出账号
              </button>
            ) : (
              <button className="btn btn-secondary" onClick={() => void handleSignIn()}>
                Medeo 登录
              </button>
            )}
          </div>
        </footer>
      </div>
    </div>
  );
}
