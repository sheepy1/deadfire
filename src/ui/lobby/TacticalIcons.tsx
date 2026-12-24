import type { CSSProperties } from 'react';
import type { ElementType, EquipSlot } from '../../data';

export interface TacticalIconProps {
  size?: number;
  color?: string;
  className?: string;
  style?: CSSProperties;
}

const baseSvgProps = (size: number, className?: string, style?: CSSProperties) => ({
  width: size,
  height: size,
  viewBox: '0 0 24 24',
  fill: 'none',
  xmlns: 'http://www.w3.org/2000/svg',
  className,
  style: { flexShrink: 0, display: 'inline-block', verticalAlign: 'middle', ...style } as CSSProperties,
  'aria-hidden': true as const,
});

/* ---------------- Navigation & Core System Icons ---------------- */

/** 出征准星 */
export function IconCrosshair({ size = 18, color = 'currentColor', className, style }: TacticalIconProps) {
  return (
    <svg {...baseSvgProps(size, className, style)}>
      <circle cx="12" cy="12" r="7" stroke={color} strokeWidth="2" />
      <circle cx="12" cy="12" r="2.2" fill={color} />
      <path d="M12 2v4M12 18v4M2 12h4M18 12h4" stroke={color} strokeWidth="2" strokeLinecap="square" />
    </svg>
  );
}

/** 装备战甲 */
export function IconArmor({ size = 18, color = 'currentColor', className, style }: TacticalIconProps) {
  return (
    <svg {...baseSvgProps(size, className, style)}>
      <path
        d="M5 4.5L9 3l3 2 3-2 4 1.5L21 9l-2.5 2-.5 8.5L12 22l-6-2.5L5.5 11 3 9l2-4.5Z"
        stroke={color}
        strokeWidth="1.9"
        strokeLinejoin="miter"
        fill={color}
        fillOpacity="0.14"
      />
      <path d="M9 10h6M10 14h4M12 5v14" stroke={color} strokeWidth="1.6" strokeLinecap="square" />
    </svg>
  );
}

/** 多面体宝石 */
export function IconGem({
  size = 18,
  color = '#38bdf8',
  className,
  style,
}: TacticalIconProps) {
  return (
    <svg {...baseSvgProps(size, className, style)}>
      <polygon
        points="12,2 20,7.5 17.5,19 12,22 6.5,19 4,7.5"
        fill={color}
        fillOpacity="0.24"
        stroke={color}
        strokeWidth="1.8"
        strokeLinejoin="miter"
      />
      <polygon
        points="12,5.5 16.5,9 14.5,16.5 12,18.2 9.5,16.5 7.5,9"
        fill={color}
        fillOpacity="0.45"
      />
      <path
        d="M12 2v3.5M20 7.5L16.5 9M4 7.5L7.5 9M12 18.2V22"
        stroke="#ffffff"
        strokeOpacity="0.55"
        strokeWidth="1.2"
      />
    </svg>
  );
}

/** 军需补给箱 */
export function IconSupplyCrate({ size = 18, color = 'currentColor', className, style }: TacticalIconProps) {
  return (
    <svg {...baseSvgProps(size, className, style)}>
      <path
        d="M3 8.5L5.5 4h13L21 8.5V19a1.5 1.5 0 0 1-1.5 1.5h-15A1.5 1.5 0 0 1 3 19V8.5Z"
        fill={color}
        fillOpacity="0.16"
        stroke={color}
        strokeWidth="1.8"
        strokeLinejoin="miter"
      />
      <path d="M3 9h18M9 4v5M15 4v5" stroke={color} strokeWidth="1.7" />
      <rect x="9.5" y="12" width="5" height="3.5" rx="0.6" fill={color} />
    </svg>
  );
}

/** 军械核心 */
export function IconCoreModule({ size = 18, color = 'currentColor', className, style }: TacticalIconProps) {
  return (
    <svg {...baseSvgProps(size, className, style)}>
      <polygon
        points="12,2.5 20,7 20,17 12,21.5 4,17 4,7"
        stroke={color}
        strokeWidth="1.8"
        fill={color}
        fillOpacity="0.14"
      />
      <circle cx="12" cy="12" r="3.4" fill={color} />
      <path d="M12 2.5v4M12 17.5v4M4 7l3.5 2M16.5 15L20 17M20 7l-3.5 2M7.5 15L4 17" stroke={color} strokeWidth="1.4" />
    </svg>
  );
}

/* ---------------- Currency & Combat Stat Icons ---------------- */

/** 总战力徽章 */
export function IconPower({ size = 16, color = '#facc15', className, style }: TacticalIconProps) {
  return (
    <svg {...baseSvgProps(size, className, style)}>
      <path
        d="M13.5 2L4.5 13h6l-1.5 9 9.5-11.5h-6L13.5 2Z"
        fill={color}
        stroke="#fef9c3"
        strokeWidth="1"
        strokeLinejoin="miter"
      />
    </svg>
  );
}

/** 攻击力图标 */
export function IconAttack({ size = 15, color = '#fb923c', className, style }: TacticalIconProps) {
  return (
    <svg {...baseSvgProps(size, className, style)}>
      <path
        d="M19.5 4.5l-2 6.5-4.5 4.5-3.5-3.5L14 7.5l5.5-3Z"
        fill={color}
        fillOpacity="0.3"
        stroke={color}
        strokeWidth="1.8"
      />
      <path d="M9.5 12l-5 5 2.5 2.5 5-5M6.5 15.5l2 2" stroke={color} strokeWidth="1.8" strokeLinecap="square" />
    </svg>
  );
}

/** 防线城墙 */
export function IconWall({ size = 16, color = '#38bdf8', className, style }: TacticalIconProps) {
  return (
    <svg {...baseSvgProps(size, className, style)}>
      <path
        d="M3 6h3v3h3V6h6v3h3V6h3v14H3V6Z"
        fill={color}
        fillOpacity="0.2"
        stroke={color}
        strokeWidth="1.8"
        strokeLinejoin="miter"
      />
      <path d="M3 13h18M9 13v7M15 13v7" stroke={color} strokeWidth="1.4" />
    </svg>
  );
}

/** 金币 */
export function IconGold({ size = 15, color = '#fbbf24', className, style }: TacticalIconProps) {
  return (
    <svg {...baseSvgProps(size, className, style)}>
      <polygon
        points="12,2.5 19.5,6.8 19.5,17.2 12,21.5 4.5,17.2 4.5,6.8"
        fill={color}
        fillOpacity="0.28"
        stroke={color}
        strokeWidth="1.9"
      />
      <polygon points="12,6.5 15.8,12 12,17.5 8.2,12" fill={color} />
    </svg>
  );
}

/** 钻石 */
export function IconDiamond({ size = 15, color = '#38bdf8', className, style }: TacticalIconProps) {
  return (
    <svg {...baseSvgProps(size, className, style)}>
      <polygon
        points="7,4 17,4 21,9.5 12,20.5 3,9.5"
        fill={color}
        fillOpacity="0.28"
        stroke={color}
        strokeWidth="1.8"
        strokeLinejoin="miter"
      />
      <path d="M3 9.5h18M7 4l2.5 5.5L12 20.5 14.5 9.5 17 4" stroke="#e0f2fe" strokeOpacity="0.7" strokeWidth="1.2" />
    </svg>
  );
}

/** 装备图纸 */
export function IconBlueprint({ size = 15, color = '#60a5fa', className, style }: TacticalIconProps) {
  return (
    <svg {...baseSvgProps(size, className, style)}>
      <path
        d="M4 5.5A1.5 1.5 0 0 1 5.5 4H18a2 2 0 0 1 2 2v12.5a1.5 1.5 0 0 1-1.5 1.5H6a2 2 0 0 1-2-2V5.5Z"
        fill={color}
        fillOpacity="0.22"
        stroke={color}
        strokeWidth="1.7"
      />
      <path d="M8 9h8M8 13h5M8 16.5h7M15.5 12.5l1.5 1.5" stroke="#dbeafe" strokeWidth="1.5" strokeLinecap="square" />
    </svg>
  );
}

/** 军需钥匙（普通 / 璀璨通过 color 区分） */
export function IconKey({ size = 15, color = '#cbd5e1', className, style }: TacticalIconProps) {
  return (
    <svg {...baseSvgProps(size, className, style)}>
      <polygon
        points="7.5,6.5 11.5,9 11.5,15 7.5,17.5 3.5,15 3.5,9"
        fill={color}
        fillOpacity="0.26"
        stroke={color}
        strokeWidth="1.8"
      />
      <path d="M11.5 12H21M17.5 12v3.5M20 12v2.5" stroke={color} strokeWidth="2" strokeLinecap="square" />
    </svg>
  );
}

/** 洗练石 */
export function IconWashStone({ size = 15, color = '#c084fc', className, style }: TacticalIconProps) {
  return (
    <svg {...baseSvgProps(size, className, style)}>
      <polygon
        points="12,2 19,9 16.5,21 7.5,21 5,9"
        fill={color}
        fillOpacity="0.26"
        stroke={color}
        strokeWidth="1.8"
      />
      <path d="M12 6.5L15 12l-3 5.5L9 12l3-5.5Z" fill="#f5d0fe" />
    </svg>
  );
}

/* ---------------- Action, Status & Badge Icons ---------------- */

/** 开火烈焰 */
export function IconFire({ size = 18, color = 'currentColor', className, style }: TacticalIconProps) {
  return (
    <svg {...baseSvgProps(size, className, style)}>
      <path
        d="M12.8 2.2c.4 3.4-1.8 5.2-1.8 7.3 0 1.3.9 2.2 2.1 2.2 1.6 0 2.5-1.5 2.7-3.4 2.3 1.7 3.7 4.4 3.7 7.1 0 3.7-3 6.6-7.5 6.6S4.5 19.2 4.5 15c0-4.2 3.1-7.4 5.5-9.8 1.2-1.2 2.1-2.1 2.8-3Z"
        fill={color}
      />
      <path
        d="M12 13.5c1.7 1.3 2.5 2.7 2.5 4.2 0 1.5-1.1 2.5-2.5 2.5s-2.5-1-2.5-2.5c0-1.5.8-2.9 2.5-4.2Z"
        fill="#fff7ed"
        fillOpacity="0.85"
      />
    </svg>
  );
}

/** 扫荡闪电 */
export function IconSweep({ size = 15, color = 'currentColor', className, style }: TacticalIconProps) {
  return (
    <svg {...baseSvgProps(size, className, style)}>
      <path d="M13 2L4.5 13h5.5L8.5 22 18.5 10.5H13L13 2Z" fill={color} />
    </svg>
  );
}

/** 无尽环 */
export function IconEndless({ size = 16, color = '#c084fc', className, style }: TacticalIconProps) {
  return (
    <svg {...baseSvgProps(size, className, style)}>
      <path
        d="M7.2 8.2C4.9 8.2 3 9.9 3 12s1.9 3.8 4.2 3.8c2.6 0 4.1-2.2 4.8-3.8.7-1.6 2.2-3.8 4.8-3.8 2.3 0 4.2 1.7 4.2 3.8s-1.9 3.8-4.2 3.8c-2.6 0-4.1-2.2-4.8-3.8-.7-1.6-2.2-3.8-4.8-3.8Z"
        stroke={color}
        strokeWidth="2.1"
        strokeLinejoin="round"
      />
    </svg>
  );
}

/** 排行榜奖杯 */
export function IconTrophy({ size = 16, color = '#facc15', className, style }: TacticalIconProps) {
  return (
    <svg {...baseSvgProps(size, className, style)}>
      <path
        d="M7 4h10v5.5a5 5 0 0 1-10 0V4Z"
        fill={color}
        fillOpacity="0.25"
        stroke={color}
        strokeWidth="1.8"
      />
      <path d="M7 5.5H4v2.5A3 3 0 0 0 7 11M17 5.5h3v2.5A3 3 0 0 1 17 11" stroke={color} strokeWidth="1.7" />
      <path d="M12 14.5V19M8.5 19h7v2h-7v-2Z" stroke={color} strokeWidth="1.8" fill={color} />
    </svg>
  );
}

/** 成就勋章 */
export function IconMedal({ size = 16, color = '#facc15', className, style }: TacticalIconProps) {
  return (
    <svg {...baseSvgProps(size, className, style)}>
      <path d="M8 3h8l-2 6H10L8 3Z" fill={color} fillOpacity="0.3" stroke={color} strokeWidth="1.6" />
      <circle cx="12" cy="15" r="5.5" fill={color} fillOpacity="0.22" stroke={color} strokeWidth="1.8" />
      <polygon points="12,11.6 13,13.8 15.4,14.1 13.6,15.7 14.1,18 12,16.8 9.9,18 10.4,15.7 8.6,14.1 11,13.8" fill={color} />
    </svg>
  );
}

/** 立体星级 */
export function IconStar({
  size = 14,
  filled = true,
  color = '#facc15',
  className,
  style,
}: TacticalIconProps & { filled?: boolean }) {
  return (
    <svg {...baseSvgProps(size, className, style)}>
      <polygon
        points="12,2.2 14.9,8.4 21.7,9.2 16.6,13.9 18,20.6 12,17.2 6,20.6 7.4,13.9 2.3,9.2 9.1,8.4"
        fill={filled ? color : 'rgba(71, 85, 105, 0.35)'}
        stroke={filled ? '#fef08a' : '#475569'}
        strokeWidth="1.3"
        strokeLinejoin="miter"
      />
    </svg>
  );
}

/** 工业锁头 */
export function IconLock({
  size = 13,
  locked = true,
  color = 'currentColor',
  className,
  style,
}: TacticalIconProps & { locked?: boolean }) {
  return (
    <svg {...baseSvgProps(size, className, style)}>
      {locked ? (
        <path d="M8 10V7.5a4 4 0 0 1 8 0V10" stroke={color} strokeWidth="2" />
      ) : (
        <path d="M8 10V7.5a4 4 0 0 1 7.6-1.7" stroke={color} strokeWidth="2" />
      )}
      <rect x="5" y="10" width="14" height="10" rx="2" fill={color} fillOpacity="0.22" stroke={color} strokeWidth="1.8" />
      <circle cx="12" cy="15" r="1.4" fill={color} />
    </svg>
  );
}

/** Boss 高危骷髅/危险徽 */
export function IconSkull({ size = 14, color = '#fca5a5', className, style }: TacticalIconProps) {
  return (
    <svg {...baseSvgProps(size, className, style)}>
      <path
        d="M5 10.5C5 6.4 8.1 3.5 12 3.5s7 2.9 7 7c0 2.5-1.2 4.4-2.8 5.4V19H7.8v-3.1C6.2 14.9 5 13 5 10.5Z"
        fill={color}
        fillOpacity="0.25"
        stroke={color}
        strokeWidth="1.7"
      />
      <circle cx="9.4" cy="10.8" r="1.4" fill={color} />
      <circle cx="14.6" cy="10.8" r="1.4" fill={color} />
      <path d="M10.5 16.5v2.5M13.5 16.5v2.5" stroke={color} strokeWidth="1.5" />
    </svg>
  );
}

/** 协同进化星芒 */
export function IconSparkle({ size = 16, color = '#facc15', className, style }: TacticalIconProps) {
  return (
    <svg {...baseSvgProps(size, className, style)}>
      <path
        d="M12 2L14.4 9.6L22 12L14.4 14.4L12 22L9.6 14.4L2 12L9.6 9.6L12 2Z"
        fill={color}
      />
    </svg>
  );
}

/** 先锋枪械 */
export function IconRifle({ size = 18, color = 'currentColor', className, style }: TacticalIconProps) {
  return (
    <svg {...baseSvgProps(size, className, style)}>
      <path
        d="M2.5 10h13l2-2h4v3h-3.5l-1.5 2H11l-1.5 4.5H7l1-4.5H5L3.5 15H2v-5h.5Z"
        fill={color}
        fillOpacity="0.25"
        stroke={color}
        strokeWidth="1.6"
        strokeLinejoin="miter"
      />
      <path d="M13 13l1.5 4h-2L11 13" stroke={color} strokeWidth="1.6" />
    </svg>
  );
}

/** 悬浮伴飞宠物无人机 */
export function IconDrone({ size = 18, color = 'currentColor', className, style }: TacticalIconProps) {
  return (
    <svg {...baseSvgProps(size, className, style)}>
      <polygon
        points="12,4 19,11 12,18 5,11"
        fill={color}
        fillOpacity="0.22"
        stroke={color}
        strokeWidth="1.8"
      />
      <circle cx="12" cy="11" r="2.6" fill={color} />
      <path d="M2 8l3 3M22 8l-3 3M9 20.5h6" stroke={color} strokeWidth="1.8" strokeLinecap="square" />
    </svg>
  );
}

/** 能量洗练锻造炉 */
export function IconForge({ size = 16, color = '#c084fc', className, style }: TacticalIconProps) {
  return (
    <svg {...baseSvgProps(size, className, style)}>
      <circle cx="12" cy="12" r="8.5" stroke={color} strokeWidth="1.7" strokeDasharray="4 2" />
      <polygon points="12,5.5 17,12 12,18.5 7,12" fill={color} fillOpacity="0.35" stroke="#f5d0fe" strokeWidth="1.4" />
      <circle cx="12" cy="12" r="1.8" fill="#fef08a" />
    </svg>
  );
}

/** 完成对勾 */
export function IconCheck({ size = 14, color = '#4ade80', className, style }: TacticalIconProps) {
  return (
    <svg {...baseSvgProps(size, className, style)}>
      <path d="M4.5 12.5l5 5 10-11" stroke={color} strokeWidth="2.4" strokeLinecap="square" />
    </svg>
  );
}

/** 高危警告三角 */
export function IconWarning({ size = 18, color = '#fca5a5', className, style }: TacticalIconProps) {
  return (
    <svg {...baseSvgProps(size, className, style)}>
      <polygon
        points="12,3 22,20 2,20"
        fill={color}
        fillOpacity="0.22"
        stroke={color}
        strokeWidth="1.9"
        strokeLinejoin="miter"
      />
      <path d="M12 9v5.2" stroke={color} strokeWidth="2.2" strokeLinecap="square" />
      <rect x="10.9" y="16.2" width="2.2" height="2.2" fill={color} />
    </svg>
  );
}

/* ---------------- Battle HUD Control & Status Icons ---------------- */

export function IconSoundOn({ size = 15, color = 'currentColor', className, style }: TacticalIconProps) {
  return (
    <svg {...baseSvgProps(size, className, style)}>
      <path d="M4 9.5h4l5-4v13l-5-4H4v-5Z" fill={color} />
      <path d="M16 8.5a5 5 0 0 1 0 7M18.5 6a8.5 8.5 0 0 1 0 12" stroke={color} strokeWidth="1.8" strokeLinecap="round" />
    </svg>
  );
}

export function IconSoundOff({ size = 15, color = 'currentColor', className, style }: TacticalIconProps) {
  return (
    <svg {...baseSvgProps(size, className, style)}>
      <path d="M4 9.5h4l5-4v13l-5-4H4v-5Z" fill={color} fillOpacity="0.55" />
      <path d="M16 9l5 6M21 9l-5 6" stroke={color} strokeWidth="2" strokeLinecap="square" />
    </svg>
  );
}

export function IconPause({ size = 14, color = 'currentColor', className, style }: TacticalIconProps) {
  return (
    <svg {...baseSvgProps(size, className, style)}>
      <rect x="5.5" y="4.5" width="4.2" height="15" rx="0.8" fill={color} />
      <rect x="14.3" y="4.5" width="4.2" height="15" rx="0.8" fill={color} />
    </svg>
  );
}

export function IconPlay({ size = 14, color = 'currentColor', className, style }: TacticalIconProps) {
  return (
    <svg {...baseSvgProps(size, className, style)}>
      <polygon points="6,4 20,12 6,20" fill={color} />
    </svg>
  );
}

export function IconShield({ size = 14, color = '#38bdf8', className, style }: TacticalIconProps) {
  return (
    <svg {...baseSvgProps(size, className, style)}>
      <path
        d="M12 2.5L20 5.5v6.2c0 4.6-3.2 8.2-8 9.8-4.8-1.6-8-5.2-8-9.8V5.5l8-3Z"
        fill={color}
        fillOpacity="0.28"
        stroke={color}
        strokeWidth="1.9"
      />
    </svg>
  );
}

export function IconRefresh({ size = 15, color = 'currentColor', className, style }: TacticalIconProps) {
  return (
    <svg {...baseSvgProps(size, className, style)}>
      <path
        d="M19.5 12A7.5 7.5 0 1 1 17 6.4"
        stroke={color}
        strokeWidth="2.1"
        strokeLinecap="square"
      />
      <polygon points="18,3 20.5,8.5 14.5,8" fill={color} />
    </svg>
  );
}

export function IconChevronUp({ size = 14, color = 'currentColor', className, style }: TacticalIconProps) {
  return (
    <svg {...baseSvgProps(size, className, style)}>
      <path d="M5 15l7-7 7 7" stroke={color} strokeWidth="2.4" strokeLinecap="square" />
      <path d="M8 19l4-4 4 4" stroke={color} strokeWidth="2" strokeOpacity="0.65" strokeLinecap="square" />
    </svg>
  );
}

/* ---------------- Equipment Slot Specific Icons ---------------- */

export function IconEquipSlot({
  slot,
  size = 20,
  color = '#93c5fd',
  className,
  style,
}: TacticalIconProps & { slot: EquipSlot }) {
  switch (slot) {
    case 'weapon':
      return <IconRifle size={size} color={color} className={className} style={style} />;
    case 'helmet':
      return (
        <svg {...baseSvgProps(size, className, style)}>
          <path
            d="M4.5 13a7.5 7.5 0 0 1 15 0v3.5l-3.5 2H8l-3.5-2V13Z"
            fill={color}
            fillOpacity="0.2"
            stroke={color}
            strokeWidth="1.8"
          />
          <path d="M6.5 12h11v3h-11v-3Z" fill={color} fillOpacity="0.55" />
        </svg>
      );
    case 'armor':
      return <IconArmor size={size} color={color} className={className} style={style} />;
    case 'bracer':
      return (
        <svg {...baseSvgProps(size, className, style)}>
          <path
            d="M6 5h12l-1.5 14h-9L6 5Z"
            fill={color}
            fillOpacity="0.22"
            stroke={color}
            strokeWidth="1.8"
          />
          <path d="M7.5 10h9M8 14h8" stroke={color} strokeWidth="1.8" />
        </svg>
      );
    case 'boots':
      return (
        <svg {...baseSvgProps(size, className, style)}>
          <path
            d="M7 4h6v9l5.5 2.5V19H5.5v-4.5L7 12V4Z"
            fill={color}
            fillOpacity="0.22"
            stroke={color}
            strokeWidth="1.8"
            strokeLinejoin="miter"
          />
          <path d="M5.5 16.5H18.5" stroke={color} strokeWidth="1.6" />
        </svg>
      );
    case 'greaves':
      return (
        <svg {...baseSvgProps(size, className, style)}>
          <path
            d="M5 4h5.5l.5 16H6L5 4ZM13.5 4H19l-1 16h-5l.5-16Z"
            fill={color}
            fillOpacity="0.22"
            stroke={color}
            strokeWidth="1.7"
          />
          <path d="M5.5 11h5M13.5 11h5" stroke={color} strokeWidth="1.5" />
        </svg>
      );
  }
}

/* ---------------- Elemental Tactical Icons (Shared Lobby & Battle) ---------------- */

export function IconElement({
  element,
  size = 16,
  color,
  className,
  style,
}: TacticalIconProps & { element: ElementType }) {
  switch (element) {
    case 'fire':
      return <IconFire size={size} color={color ?? '#ff6b2b'} className={className} style={style} />;
    case 'ice': {
      const c = color ?? '#38bdf8';
      return (
        <svg {...baseSvgProps(size, className, style)}>
          <path
            d="M12 2v20M3.3 7l17.4 10M20.7 7L3.3 17"
            stroke={c}
            strokeWidth="2"
            strokeLinecap="square"
          />
          <polygon points="12,8 15.5,10 15.5,14 12,16 8.5,14 8.5,10" fill={c} fillOpacity="0.35" stroke={c} strokeWidth="1.4" />
        </svg>
      );
    }
    case 'electric':
      return <IconSweep size={size} color={color ?? '#a855f7'} className={className} style={style} />;
    case 'energy':
      return <IconSparkle size={size} color={color ?? '#ec4899'} className={className} style={style} />;
    case 'wind': {
      const c = color ?? '#2dd4bf';
      return (
        <svg {...baseSvgProps(size, className, style)}>
          <path
            d="M3 9h11.5a2.5 2.5 0 1 0-2.2-3.6M2 13h16.5a2.5 2.5 0 1 1-2.1 3.8M5 17h7.5"
            stroke={c}
            strokeWidth="2"
            strokeLinecap="round"
          />
        </svg>
      );
    }
    case 'ordnance':
      return <IconCrosshair size={size} color={color ?? '#f59e0b'} className={className} style={style} />;
    case 'physical':
    default: {
      const c = color ?? '#cbd5e1';
      return (
        <svg {...baseSvgProps(size, className, style)}>
          <polygon points="12,3 20,12 12,21 4,12" fill={c} fillOpacity="0.24" stroke={c} strokeWidth="1.9" />
          <polygon points="12,8 15.5,12 12,16 8.5,12" fill={c} />
        </svg>
      );
    }
  }
}

/** 终极互斥分支岔路图标 */
export function IconBranchFork({ size = 14, color = '#fb923c', className, style }: TacticalIconProps) {
  return (
    <svg {...baseSvgProps(size, className, style)}>
      <path
        d="M12 20v-6.5L6.5 7.5M12 13.5l5.5-6"
        stroke={color}
        strokeWidth="2.1"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <polygon points="4.5,5.5 9.5,6 6,9.8" fill={color} />
      <polygon points="19.5,5.5 14.5,6 18,9.8" fill={color} />
      <circle cx="12" cy="19.5" r="2" fill={color} />
    </svg>
  );
}

/** 警戒射程雷达图标 */
export function IconRadarZone({ size = 14, color = '#fbbf24', className, style }: TacticalIconProps) {
  return (
    <svg {...baseSvgProps(size, className, style)}>
      <circle cx="12" cy="12" r="8.5" stroke={color} strokeWidth="1.6" strokeDasharray="3 2.2" />
      <circle cx="12" cy="12" r="4.5" stroke={color} strokeWidth="1.5" strokeOpacity="0.7" />
      <path d="M12 12L18 6.5" stroke={color} strokeWidth="2" strokeLinecap="round" />
      <circle cx="12" cy="12" r="1.9" fill={color} />
    </svg>
  );
}

/** 精密长管射程延伸图标 */
export function IconRangeScope({ size = 18, color = '#38bdf8', className, style }: TacticalIconProps) {
  return (
    <svg {...baseSvgProps(size, className, style)}>
      <path d="M3 12h12" stroke={color} strokeWidth="2.2" strokeLinecap="square" />
      <path d="M15 9.5h5v5h-5" stroke="#bae6fd" strokeWidth="1.7" fill={color} fillOpacity="0.22" />
      <path d="M6 6.5l3-2.5M6 17.5l3 2.5M17.5 4v3M17.5 17v3" stroke="#7dd3fc" strokeWidth="1.6" strokeLinecap="round" />
      <polygon points="22.5,12 19,9.5 19,14.5" fill="#e0f2fe" />
    </svg>
  );
}

/** Per-card expressive weapon/branch/affix glyph so every card & v0.3.1 branch has crisp vector art */
export function IconCardGlyph({
  cardId,
  size = 20,
  className,
  style,
}: TacticalIconProps & { cardId: string }) {
  switch (cardId) {
    case 'gun_dmg':
      return (
        <svg {...baseSvgProps(size, className, style)}>
          <path d="M12 2.5 16.5 9.5v9.5h-9V9.5L12 2.5Z" fill="#f59e0b" fillOpacity="0.3" stroke="#fbbf24" strokeWidth="1.8" />
          <path d="M12 6.5v8M9.5 11.5h5" stroke="#fef08a" strokeWidth="1.8" />
        </svg>
      );
    case 'gun_volley':
      return (
        <svg {...baseSvgProps(size, className, style)}>
          <path d="M12 3v18M6.5 5 4 19M17.5 5 20 19" stroke="#c084fc" strokeWidth="2.1" strokeLinecap="round" />
          <polygon points="12,2 14.5,6.5 9.5,6.5" fill="#e9d5ff" />
          <polygon points="6.8,3.5 8.8,7.5 4.5,7.2" fill="#c084fc" />
          <polygon points="17.2,3.5 19.5,7.2 15.2,7.5" fill="#c084fc" />
        </svg>
      );
    case 'gun_burst':
      return (
        <svg {...baseSvgProps(size, className, style)}>
          <path d="M4 17 11 5h3L7 17H4Zm7 0 7-12h3l-7 12h-3Z" fill="#fb923c" fillOpacity="0.35" stroke="#fdba74" strokeWidth="1.6" />
          <path d="M5 20h14" stroke="#f97316" strokeWidth="2" strokeLinecap="round" />
        </svg>
      );
    case 'gun_pierce':
      return (
        <svg {...baseSvgProps(size, className, style)}>
          <path d="M4 19 19 4" stroke="#38bdf8" strokeWidth="2.2" strokeLinecap="round" />
          <polygon points="20.5,2.5 18.5,9.5 13.5,4.5" fill="#bae6fd" />
          <path d="M8 9.5c2.2 2.2 4.3 4.3 6.5 6.5" stroke="#7dd3fc" strokeWidth="1.6" strokeDasharray="2 2" />
        </svg>
      );
    case 'gun_split':
      return (
        <svg {...baseSvgProps(size, className, style)}>
          <path d="M12 21v-8M12 13 5 5M12 13l7-8" stroke="#f472b6" strokeWidth="2.1" strokeLinecap="round" />
          <circle cx="12" cy="13" r="2.6" fill="#fbcfe8" />
          <polygon points="4.5,4.5 9,5.5 5.5,9" fill="#f472b6" />
          <polygon points="19.5,4.5 18.5,9 15,5.5" fill="#f472b6" />
        </svg>
      );
    case 'gun_ricochet':
      return (
        <svg {...baseSvgProps(size, className, style)}>
          <path d="M4 18 11 6l5 9 4-8" stroke="#a78bfa" strokeWidth="2.1" strokeLinecap="round" strokeLinejoin="round" />
          <circle cx="11" cy="6" r="2.2" fill="#ede9fe" />
          <circle cx="16" cy="15" r="2.2" fill="#ddd6fe" />
        </svg>
      );
    case 'gun_explode':
      return (
        <svg {...baseSvgProps(size, className, style)}>
          <polygon
            points="12,2 14.5,7.5 20.5,5.5 17.2,11 22,14.5 16,15.5 17,21.5 12,17.5 7,21.5 8,15.5 2,14.5 6.8,11 3.5,5.5 9.5,7.5"
            fill="#fb923c"
            fillOpacity="0.35"
            stroke="#fb923c"
            strokeWidth="1.6"
          />
          <circle cx="12" cy="12" r="2.8" fill="#fef08a" />
        </svg>
      );
    case 'gun_crit':
      return (
        <svg {...baseSvgProps(size, className, style)}>
          <circle cx="12" cy="12" r="7.5" stroke="#facc15" strokeWidth="1.9" />
          <path d="M12 2.5v4.5M12 17v4.5M2.5 12H7M17 12h4.5" stroke="#fef08a" strokeWidth="1.9" />
          <circle cx="12" cy="12" r="2.5" fill="#ef4444" />
        </svg>
      );
    case 'gun_range':
    case 'gun_range_pct':
      return <IconRangeScope size={size} color="#38bdf8" className={className} style={style} />;
    case 'trigger_zone_expand':
      return <IconRadarZone size={size} color="#38bdf8" className={className} style={style} />;
    case 'car_patrol':
      return (
        <svg {...baseSvgProps(size, className, style)}>
          <path d="M4 16.5h16M5.5 13h13l-1.5-4h-10l-1.5 4Z" fill="#38bdf8" fillOpacity="0.25" stroke="#7dd3fc" strokeWidth="1.7" strokeLinejoin="miter" />
          <path d="M7.5 6.5a6.5 6.5 0 0 1 9 0M9.5 4.2a9.2 9.2 0 0 1 5 0" stroke="#fbbf24" strokeWidth="1.6" strokeLinecap="round" />
          <circle cx="8" cy="18.5" r="1.8" fill="#bae6fd" />
          <circle cx="16" cy="18.5" r="1.8" fill="#bae6fd" />
        </svg>
      );
    /* -------- 14 T3 Ultimate Branch Exclusive Tactical Icons -------- */
    case 'thermo_branch_fuel':
      return (
        <svg {...baseSvgProps(size, className, style)}>
          <ellipse cx="12" cy="18.2" rx="8.5" ry="3.2" fill="#ea580c" fillOpacity="0.38" stroke="#fb923c" strokeWidth="1.6" />
          <path d="M12 3.2c.4 2.8-1.6 4.4-1.6 6.2 0 1.2.8 1.9 1.8 1.9 1.4 0 2.1-1.2 2.3-2.8 1.8 1.4 2.9 3.4 2.9 5.5 0 2.7-2.2 4.6-5.4 4.6s-5.4-1.9-5.4-4.6c0-3.2 2.3-5.8 5.4-10.8Z" fill="#ff6b2b" stroke="#fed7aa" strokeWidth="1.2" />
        </svg>
      );
    case 'thermo_branch_cluster':
      return (
        <svg {...baseSvgProps(size, className, style)}>
          <circle cx="12" cy="8.5" r="3.4" fill="#ff6b2b" fillOpacity="0.4" stroke="#fb923c" strokeWidth="1.8" />
          <circle cx="6.2" cy="17.2" r="2.6" fill="#f97316" fillOpacity="0.45" stroke="#fdba74" strokeWidth="1.5" />
          <circle cx="12" cy="18.6" r="2.6" fill="#f97316" fillOpacity="0.45" stroke="#fdba74" strokeWidth="1.5" />
          <circle cx="17.8" cy="17.2" r="2.6" fill="#f97316" fillOpacity="0.45" stroke="#fdba74" strokeWidth="1.5" />
          <path d="M10 11.5 7.5 14.8M12 12v4M14 11.5l2.5 3.3" stroke="#fef08a" strokeWidth="1.6" strokeLinecap="round" />
        </svg>
      );
    case 'ice_branch_boomerang':
      return (
        <svg {...baseSvgProps(size, className, style)}>
          <path d="M5 18.5C5.5 10.5 10.5 5.5 18.5 5c-2.5 4.2-3.5 7.5-1.2 11.8-4.3-2.3-7.6-1.3-12.3 1.7Z" fill="#38bdf8" fillOpacity="0.32" stroke="#7dd3fc" strokeWidth="1.8" strokeLinejoin="round" />
          <path d="M15.5 15.5l4 4M19.5 16v3.5H16" stroke="#e0f2fe" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      );
    case 'ice_branch_beacon':
      return (
        <svg {...baseSvgProps(size, className, style)}>
          <polygon points="12,3 15.5,11 12,17 8.5,11" fill="#38bdf8" fillOpacity="0.42" stroke="#bae6fd" strokeWidth="1.6" />
          <path d="M12 17v4M8 21h8" stroke="#7dd3fc" strokeWidth="1.8" strokeLinecap="round" />
          <path d="M5.5 9.5a7.5 7.5 0 0 0 0 5M18.5 9.5a7.5 7.5 0 0 1 0 5" stroke="#38bdf8" strokeWidth="1.6" strokeLinecap="round" />
        </svg>
      );
    case 'emp_branch_orb':
      return (
        <svg {...baseSvgProps(size, className, style)}>
          <circle cx="12" cy="12" r="5" fill="#a855f7" fillOpacity="0.38" stroke="#d8b4fe" strokeWidth="1.8" />
          <circle cx="12" cy="12" r="2.1" fill="#f3e8ff" />
          <path d="M4 7l3.5 2M20 7l-3.5 2M4 17l3.5-2M20 17l-3.5-2M12 2.5v3.5M12 18v3.5" stroke="#c084fc" strokeWidth="1.7" strokeLinecap="round" />
        </svg>
      );
    case 'emp_branch_matrix':
      return (
        <svg {...baseSvgProps(size, className, style)}>
          <rect x="4" y="4" width="3.2" height="16" rx="1" fill="#a855f7" fillOpacity="0.35" stroke="#d8b4fe" strokeWidth="1.5" />
          <rect x="16.8" y="4" width="3.2" height="16" rx="1" fill="#a855f7" fillOpacity="0.35" stroke="#d8b4fe" strokeWidth="1.5" />
          <path d="M7.2 8.5l2.8-1.5 4 3 2.8-1.5M7.2 15.5l2.8-1.5 4 3 2.8-1.5" stroke="#e9d5ff" strokeWidth="1.7" strokeLinejoin="round" />
        </svg>
      );
    case 'beam_branch_focus':
      return (
        <svg {...baseSvgProps(size, className, style)}>
          <path d="M4 5l6 6M20 5l-6 6M4 19l6-6M20 19l-6-6" stroke="#f472b6" strokeWidth="1.8" strokeLinecap="round" />
          <circle cx="12" cy="12" r="4.2" fill="#ec4899" fillOpacity="0.45" stroke="#fbcfe8" strokeWidth="1.7" />
          <circle cx="12" cy="12" r="1.8" fill="#ffffff" />
        </svg>
      );
    case 'beam_branch_sweep':
      return (
        <svg {...baseSvgProps(size, className, style)}>
          <polygon points="12,18 4,5 20,5" fill="#ec4899" fillOpacity="0.24" stroke="#f472b6" strokeWidth="1.6" />
          <path d="M12 18L7.5 5M12 18l4.5-13M12 18V4" stroke="#fbcfe8" strokeWidth="1.6" strokeLinecap="round" />
          <circle cx="12" cy="18.5" r="2.2" fill="#fdf2f8" />
        </svg>
      );
    case 'cyclone_branch_vortex':
      return (
        <svg {...baseSvgProps(size, className, style)}>
          <circle cx="12" cy="12" r="8.5" stroke="#2dd4bf" strokeWidth="1.8" strokeDasharray="6 3" />
          <circle cx="12" cy="12" r="4.8" stroke="#5eead4" strokeWidth="1.8" strokeDasharray="4 2.5" />
          <circle cx="12" cy="12" r="2.1" fill="#ccfbf1" />
        </svg>
      );
    case 'cyclone_branch_blade':
      return (
        <svg {...baseSvgProps(size, className, style)}>
          <path d="M12 3c4 1 6 4 5.5 7.5-2.2-1.8-4.5-2.2-7-1.2C10.5 6.8 11 4.6 12 3Z" fill="#2dd4bf" fillOpacity="0.42" stroke="#99f6e4" strokeWidth="1.4" />
          <path d="M21 12c-1 4-4 6-7.5 5.5 1.8-2.2 2.2-4.5 1.2-7 2.5 0 4.7.5 6.3 1.5Z" fill="#2dd4bf" fillOpacity="0.42" stroke="#99f6e4" strokeWidth="1.4" />
          <path d="M12 21c-4-1-6-4-5.5-7.5 2.2 1.8 4.5 2.2 7 1.2 0 2.5-.5 4.7-1.5 6.3Z" fill="#2dd4bf" fillOpacity="0.42" stroke="#99f6e4" strokeWidth="1.4" />
          <circle cx="12" cy="12" r="2" fill="#f0fdfa" />
        </svg>
      );
    case 'car_branch_dozer':
      return (
        <svg {...baseSvgProps(size, className, style)}>
          <path d="M3.5 7.5h17l-1.8 6.5H5.3L3.5 7.5Z" fill="#f59e0b" fillOpacity="0.35" stroke="#fbbf24" strokeWidth="1.8" strokeLinejoin="miter" />
          <path d="M6.5 14v5h11v-5M9 10.5h6" stroke="#fde68a" strokeWidth="1.7" />
          <path d="M4.5 5.2h15" stroke="#fb923c" strokeWidth="2.1" strokeLinecap="square" />
        </svg>
      );
    case 'car_branch_gunner':
      return (
        <svg {...baseSvgProps(size, className, style)}>
          <rect x="6" y="11" width="12" height="8" rx="1.5" fill="#cbd5e1" fillOpacity="0.28" stroke="#e2e8f0" strokeWidth="1.7" />
          <path d="M9.5 11V4.5M14.5 11V4.5" stroke="#fbbf24" strokeWidth="2.2" strokeLinecap="square" />
          <path d="M7 5.5l2.5-2.5M17 5.5L14.5 3" stroke="#fb923c" strokeWidth="1.5" strokeLinecap="round" />
        </svg>
      );
    case 'drone_branch_bomber':
      return (
        <svg {...baseSvgProps(size, className, style)}>
          <path d="M12 3.5l5 7.5-5 4.5-5-4.5 5-7.5Z" fill="#f59e0b" fillOpacity="0.38" stroke="#fbbf24" strokeWidth="1.7" />
          <circle cx="12" cy="18.2" r="3" stroke="#fb923c" strokeWidth="1.6" strokeDasharray="2.5 1.8" />
          <circle cx="12" cy="18.2" r="1.2" fill="#fef08a" />
        </svg>
      );
    case 'drone_branch_hunter':
      return (
        <svg {...baseSvgProps(size, className, style)}>
          <polygon points="12,3 20,16 12,13 4,16" fill="#f59e0b" fillOpacity="0.34" stroke="#fde047" strokeWidth="1.7" strokeLinejoin="miter" />
          <path d="M12 13v8M9 19l3 2.5 3-2.5" stroke="#fb923c" strokeWidth="1.7" strokeLinecap="round" />
        </svg>
      );
    case 'fallback_heal':
      return (
        <svg {...baseSvgProps(size, className, style)}>
          <path d="M9.5 4h5v5.5H20v5h-5.5V20h-5v-5.5H4v-5h5.5V4Z" fill="#4ade80" fillOpacity="0.35" stroke="#86efac" strokeWidth="1.7" />
        </svg>
      );
    case 'fallback_atk':
      return <IconFire size={size} color="#fb923c" className={className} style={style} />;
    case 'fallback_crit':
      return <IconSparkle size={size} color="#facc15" className={className} style={style} />;
    default:
      return null;
  }
}
