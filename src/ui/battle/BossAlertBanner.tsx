import { IconWarning } from '../lobby/TacticalIcons';
import './battle.css';

export interface BossAlertBannerProps {
  bossName: string | null;
  bossDesc?: string;
}

export function BossAlertBanner({ bossName, bossDesc }: BossAlertBannerProps) {
  if (!bossName) return null;

  return (
    <div
      key={bossName}
      className="df-boss-alert-layer"
      role="status"
      aria-live="assertive"
      data-testid="boss-alert-banner"
    >
      <div className="df-boss-alert-stripe" />
      <div className="df-boss-alert-body">
        <div className="df-boss-alert-kicker">WARNING · HIGH-THREAT BOSS APPROACHING</div>
        <h3 className="df-boss-alert-title">
          <IconWarning size={22} color="#fecaca" />
          <span>{bossName} 降临</span>
        </h3>
        {bossDesc && <p className="df-boss-alert-desc">{bossDesc}</p>}
      </div>
      <div className="df-boss-alert-stripe" />
    </div>
  );
}
