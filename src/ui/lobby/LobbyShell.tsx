import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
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
import {
  IconArmor,
  IconAttack,
  IconBlueprint,
  IconCoreModule,
  IconCrosshair,
  IconDiamond,
  IconForge,
  IconGem,
  IconGold,
  IconKey,
  IconPower,
  IconSupplyCrate,
  IconWall,
  IconWashStone,
} from './TacticalIcons';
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

const NAV_ITEMS: ReadonlyArray<{ id: LobbyTabId; label: string; renderIcon: (active: boolean) => ReactNode }> = [
  { id: 'campaign', label: '出征', renderIcon: () => <IconCrosshair size={18} /> },
  { id: 'equipment', label: '装备', renderIcon: () => <IconArmor size={18} /> },
  {
    id: 'forge',
    label: '宝石',
    renderIcon: (active) => <IconGem size={18} color={active ? '#fb923c' : '#8b9db6'} />,
  },
  { id: 'supply', label: '军需', renderIcon: () => <IconSupplyCrate size={18} /> },
  { id: 'armory', label: '军械', renderIcon: () => <IconCoreModule size={18} /> },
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
            <span className="df-brand-emblem">
              <IconCrosshair size={14} color="#ff8b3d" />
            </span>
            <span className="df-brand-title">末日开火</span>
            <span className="df-brand-code">DEADFIRE</span>
            {isLocalFallback && <span className="df-local-tag">本地</span>}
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

        {/* Gilded Combat Power & Metallic Stat Capsules */}
        <div className="df-power-strip">
          <div className="df-power-cell df-power-cell--cp">
            <span className="df-power-label">
              <IconPower size={13} color="#facc15" />
              <span>战力</span>
            </span>
            <span className="df-power-val">{formatNumber(combatPower)}</span>
          </div>
          <div className="df-power-cell">
            <span className="df-power-label">
              <IconAttack size={12} color="#fb923c" />
              <span>攻击</span>
            </span>
            <span className="df-power-val">{formatNumber(stats.atk)}</span>
          </div>
          <div className="df-power-cell">
            <span className="df-power-label">
              <IconWall size={12} color="#38bdf8" />
              <span>城墙</span>
            </span>
            <span className="df-power-val">{formatNumber(stats.maxWallHp)}</span>
          </div>
        </div>

        {/* Compact Dark-Metal 6-Currency Capsule Strip with Custom Vector Icons */}
        <div className="df-currency-grid" aria-label="货币资源">
          <div className="df-curr-chip df-curr-chip--gold" title="金币">
            <IconGold size={13} color="#fbbf24" />
            <span className="df-curr-val">{formatNumber(profile.currencies.gold)}</span>
          </div>
          <div className="df-curr-chip df-curr-chip--diamond" title="钻石">
            <IconDiamond size={13} color="#38bdf8" />
            <span className="df-curr-val">{formatNumber(profile.currencies.diamond)}</span>
          </div>
          <div className="df-curr-chip df-curr-chip--bp" title="装备图纸">
            <IconBlueprint size={13} color="#60a5fa" />
            <span className="df-curr-val">{formatNumber(profile.currencies.blueprints)}</span>
          </div>
          <div className="df-curr-chip df-curr-chip--nkey" title="普通军需钥匙">
            <IconKey size={13} color="#cbd5e1" />
            <span className="df-curr-val">{formatNumber(profile.currencies.normalKeys)}</span>
          </div>
          <div className="df-curr-chip df-curr-chip--rkey" title="璀璨军需钥匙">
            <IconKey size={13} color="#f472b6" />
            <span className="df-curr-val">{formatNumber(profile.currencies.radiantKeys)}</span>
          </div>
          <div className="df-curr-chip df-curr-chip--wash" title="洗练石">
            <IconWashStone size={13} color="#c084fc" />
            <span className="df-curr-val">{formatNumber(profile.currencies.washStones)}</span>
          </div>
        </div>
      </header>

      {/* Pending Wash Reminder when browsing other tabs */}
      {profile.pendingWash && activeTab !== 'forge' && (
        <div className="df-notice-bar df-notice-bar--warn">
          <span className="df-inline-icon">
            <IconForge size={14} color="#facc15" />
            <span>你有未确认的宝石洗练结果</span>
          </span>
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

      {/* Bottom 5-Tab Heavy Tactical Navigation */}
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
                {item.renderIcon(active)}
              </span>
              <span className="df-nav-label">{item.label}</span>
              {redDots[item.id] && <span className="df-red-dot" aria-label="有可操作项" />}
            </button>
          );
        })}
      </nav>
    </div>
  );
}
