import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { Viewer } from '@one2x/medeo-sdk';
import type { BoardId } from '../../data';
import type { BattleMode } from '../../engine/types';
import { computeCombatPower, deriveCombatStats, type PlayerProfile } from '../../meta';
import type { MetaCommand, MetaDispatchResult } from '../../platform/metaGateway';
import { ArmoryTab } from './ArmoryTab';
import { CampaignTab } from './CampaignTab';
import { EquipmentTab } from './EquipmentTab';
import {
  computeTabRedDots,
  formatNumber,
  formatReason,
  type LobbyTabId,
  type UiSoundKind,
} from './format';
import { GemForgeTab } from './GemForgeTab';
import { SupplyTab } from './SupplyTab';
import './lobby.css';

export interface LobbyShellProps {
  profile: PlayerProfile;
  viewer: Viewer | null;
  isLocalFallback: boolean;
  notice: string | null;
  onDispatch: (cmd: MetaCommand) => Promise<MetaDispatchResult>;
  onStartBattle: (mode: BattleMode, stageId: number) => void;
  onOpenBoards: (boardId?: BoardId) => void;
  onSignIn: () => void;
  onSignOut: () => void;
  onPlayUiSound?: (kind: UiSoundKind) => void;
}

interface ToastState {
  text: string;
  tone: 'info' | 'ok' | 'warn';
}

const NAV_ITEMS: ReadonlyArray<{ id: LobbyTabId; label: string; icon: string }> = [
  { id: 'campaign', label: '出征', icon: '⚔️' },
  { id: 'equipment', label: '装备', icon: '🛡️' },
  { id: 'forge', label: '宝石', icon: '💎' },
  { id: 'supply', label: '军需', icon: '🎁' },
  { id: 'armory', label: '军械', icon: '⚙️' },
];

export function LobbyShell({
  profile,
  viewer,
  isLocalFallback,
  notice,
  onDispatch,
  onStartBattle,
  onOpenBoards,
  onSignIn,
  onSignOut,
  onPlayUiSound,
}: LobbyShellProps) {
  const [activeTab, setActiveTab] = useState<LobbyTabId>('campaign');
  const [busy, setBusy] = useState(false);
  const [toast, setToast] = useState<ToastState | null>(null);
  const toastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    };
  }, []);

  const showFeedback = useCallback((text: string, tone: 'info' | 'ok' | 'warn' = 'info') => {
    setToast({ text, tone });
    if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    toastTimerRef.current = setTimeout(() => {
      setToast(null);
    }, 3600);
  }, []);

  const guardedDispatch = useCallback(
    async (cmd: MetaCommand): Promise<MetaDispatchResult> => {
      setBusy(true);
      try {
        const res = await onDispatch(cmd);
        if (!res.ok) {
          showFeedback(formatReason(res.reason), 'warn');
        }
        return res;
      } finally {
        setBusy(false);
      }
    },
    [onDispatch, showFeedback],
  );

  const stats = useMemo(() => deriveCombatStats(profile), [profile]);
  const combatPower = useMemo(() => computeCombatPower(stats), [stats]);
  const redDots = useMemo(() => computeTabRedDots(profile), [profile]);

  const viewerDisplay =
    viewer?.kind === 'user'
      ? viewer.profile?.name ?? viewer.subject.slice(0, 10)
      : viewer
        ? `匿名 (${viewer.subject.slice(0, 6)})`
        : '离线访客';

  return (
    <div className="df-lobby-shell">
      {/* Persistent Top Combat Power & Currency Bar */}
      <header className="df-lobby-header">
        <div className="df-lobby-identity-row">
          <div className="df-brand-pill">
            <span className="df-brand-title">末日开火</span>
            {isLocalFallback && <span className="df-local-tag">本地模式</span>}
          </div>

          <div className="df-viewer-box">
            <span className="df-viewer-name" title={viewerDisplay}>
              {viewerDisplay}
            </span>
            {viewer?.kind === 'user' ? (
              <button
                type="button"
                className="df-mini-btn"
                onClick={() => {
                  onPlayUiSound?.('click');
                  onSignOut();
                }}
              >
                退出
              </button>
            ) : (
              <button
                type="button"
                className="df-mini-btn df-mini-btn--accent"
                onClick={() => {
                  onPlayUiSound?.('click');
                  onSignIn();
                }}
              >
                登录
              </button>
            )}
          </div>
        </div>

        <div className="df-power-strip">
          <div className="df-power-cell df-power-cell--cp">
            <span className="df-power-label">总战力</span>
            <span className="df-power-val">{formatNumber(combatPower)}</span>
          </div>
          <div className="df-power-cell">
            <span className="df-power-label">攻击 ATK</span>
            <span className="df-power-val">{formatNumber(stats.atk)}</span>
          </div>
          <div className="df-power-cell">
            <span className="df-power-label">城墙 HP</span>
            <span className="df-power-val">{formatNumber(stats.maxWallHp)}</span>
          </div>
        </div>

        <div className="df-currency-grid" aria-label="货币资源">
          <div className="df-curr-chip df-curr-chip--gold">
            <span className="df-curr-label">金币</span>
            <span className="df-curr-val">{formatNumber(profile.currencies.gold)}</span>
          </div>
          <div className="df-curr-chip df-curr-chip--diamond">
            <span className="df-curr-label">钻石</span>
            <span className="df-curr-val">{formatNumber(profile.currencies.diamond)}</span>
          </div>
          <div className="df-curr-chip df-curr-chip--bp">
            <span className="df-curr-label">图纸</span>
            <span className="df-curr-val">{formatNumber(profile.currencies.blueprints)}</span>
          </div>
          <div className="df-curr-chip df-curr-chip--nkey">
            <span className="df-curr-label">普通钥</span>
            <span className="df-curr-val">{formatNumber(profile.currencies.normalKeys)}</span>
          </div>
          <div className="df-curr-chip df-curr-chip--rkey">
            <span className="df-curr-label">璀璨钥</span>
            <span className="df-curr-val">{formatNumber(profile.currencies.radiantKeys)}</span>
          </div>
          <div className="df-curr-chip df-curr-chip--wash">
            <span className="df-curr-label">洗练石</span>
            <span className="df-curr-val">{formatNumber(profile.currencies.washStones)}</span>
          </div>
        </div>
      </header>

      {/* Pending Wash Reminder when browsing other tabs */}
      {profile.pendingWash && activeTab !== 'forge' && (
        <div className="df-notice-bar df-notice-bar--warn">
          <span>🔮 你有未确认的宝石洗练结果</span>
          <button
            type="button"
            className="df-mini-btn df-mini-btn--accent"
            onClick={() => {
              onPlayUiSound?.('click');
              setActiveTab('forge');
            }}
          >
            去确认
          </button>
        </div>
      )}

      {/* Feedback Toast or External Notice */}
      {(toast || notice) && (
        <div
          className={`df-notice-bar ${
            toast?.tone === 'warn'
              ? 'df-notice-bar--warn'
              : toast?.tone === 'ok'
                ? 'df-notice-bar--ok'
                : ''
          }`}
        >
          <span>{toast ? toast.text : notice}</span>
          {toast && (
            <button
              type="button"
              className="df-mini-btn"
              onClick={() => setToast(null)}
            >
              ×
            </button>
          )}
        </div>
      )}

      {/* Tab Content Viewport */}
      <main className="df-lobby-body">
        {activeTab === 'campaign' && (
          <CampaignTab
            profile={profile}
            playerAtk={stats.atk}
            busy={busy}
            onDispatch={guardedDispatch}
            onStartBattle={onStartBattle}
            onOpenBoards={onOpenBoards}
            onFeedback={showFeedback}
            onPlayUiSound={onPlayUiSound}
          />
        )}
        {activeTab === 'equipment' && (
          <EquipmentTab
            profile={profile}
            busy={busy}
            onDispatch={guardedDispatch}
            onFeedback={showFeedback}
            onPlayUiSound={onPlayUiSound}
          />
        )}
        {activeTab === 'forge' && (
          <GemForgeTab
            profile={profile}
            busy={busy}
            onDispatch={guardedDispatch}
            onFeedback={showFeedback}
            onPlayUiSound={onPlayUiSound}
          />
        )}
        {activeTab === 'supply' && (
          <SupplyTab
            profile={profile}
            busy={busy}
            onDispatch={guardedDispatch}
            onFeedback={showFeedback}
            onPlayUiSound={onPlayUiSound}
          />
        )}
        {activeTab === 'armory' && (
          <ArmoryTab
            profile={profile}
            totalWallHp={stats.maxWallHp}
            busy={busy}
            onDispatch={guardedDispatch}
            onOpenBoards={onOpenBoards}
            onFeedback={showFeedback}
            onPlayUiSound={onPlayUiSound}
          />
        )}
      </main>

      {/* Bottom 5-Tab Navigation */}
      <nav className="df-bottom-nav" aria-label="大厅主导航">
        {NAV_ITEMS.map((item) => {
          const active = activeTab === item.id;
          return (
            <button
              key={item.id}
              type="button"
              className={`df-nav-btn ${active ? 'df-nav-btn--active' : ''}`}
              aria-current={active ? 'page' : undefined}
              onClick={() => {
                onPlayUiSound?.('click');
                setActiveTab(item.id);
              }}
            >
              <span className="df-nav-icon" aria-hidden="true">
                {item.icon}
              </span>
              <span>{item.label}</span>
              {redDots[item.id] && <span className="df-red-dot" aria-label="有可操作项" />}
            </button>
          );
        })}
      </nav>
    </div>
  );
}
