import type { ElementType } from '../data';
import type { BattleEvent } from '../engine/types';

export type EnemyHitEvent = Extract<BattleEvent, { type: 'enemy_hit' }>;

export type DamagePopupKind =
  | 'normal'
  | 'crit'
  | 'fire'
  | 'ice'
  | 'electric'
  | 'energy'
  | 'wind'
  | 'ordnance'
  | 'execute'
  | 'teleport'
  | 'blocked'
  | 'immune';

export interface DamagePopup {
  enemyId: number;
  x: number;
  y: number;
  amount: number;
  text: string;
  kind: DamagePopupKind;
  element: ElementType;
  crit: boolean;
  dot: boolean;
  hitCount: number;
}

export interface DamageStyleSpec {
  tint: number;
  baseScale: number;
  popScale: number;
  risePx: number;
  lifeMs: number;
}

export const DAMAGE_STYLE_MAP: Readonly<Record<DamagePopupKind, DamageStyleSpec>> = {
  normal: { tint: 0xf8fafc, baseScale: 0.84, popScale: 1.08, risePx: 34, lifeMs: 620 },
  crit: { tint: 0xfde047, baseScale: 1.08, popScale: 1.48, risePx: 46, lifeMs: 760 },
  fire: { tint: 0xfb923c, baseScale: 0.9, popScale: 1.18, risePx: 38, lifeMs: 660 },
  ice: { tint: 0x38bdf8, baseScale: 0.9, popScale: 1.16, risePx: 36, lifeMs: 660 },
  electric: { tint: 0xc084fc, baseScale: 0.92, popScale: 1.2, risePx: 40, lifeMs: 660 },
  energy: { tint: 0xf472b6, baseScale: 0.92, popScale: 1.2, risePx: 38, lifeMs: 660 },
  wind: { tint: 0x34d399, baseScale: 0.88, popScale: 1.14, risePx: 38, lifeMs: 640 },
  ordnance: { tint: 0xfbbf24, baseScale: 0.94, popScale: 1.24, risePx: 42, lifeMs: 680 },
  execute: { tint: 0xef4444, baseScale: 1.15, popScale: 1.56, risePx: 54, lifeMs: 840 },
  teleport: { tint: 0xa78bfa, baseScale: 0.96, popScale: 1.28, risePx: 48, lifeMs: 740 },
  blocked: { tint: 0x94a3b8, baseScale: 0.82, popScale: 1.04, risePx: 30, lifeMs: 560 },
  immune: { tint: 0x94a3b8, baseScale: 0.82, popScale: 1.04, risePx: 30, lifeMs: 560 },
};

export function formatDamageNumber(amount: number): string {
  const rounded = Math.max(0, Math.round(amount));
  if (rounded >= 1_000_000) {
    return `${(rounded / 1_000_000).toFixed(2).replace(/\.?0+$/, '')}M`;
  }
  if (rounded >= 10_000) {
    return `${(rounded / 1_000).toFixed(1).replace(/\.0$/, '')}K`;
  }
  return String(rounded);
}

function resolveKind(event: {
  element: ElementType;
  crit: boolean;
  execute?: boolean;
  teleport?: boolean;
  blocked?: boolean;
  immune?: boolean;
}): DamagePopupKind {
  if (event.execute) return 'execute';
  if (event.teleport) return 'teleport';
  if (event.immune) return 'immune';
  if (event.blocked) return 'blocked';
  if (event.crit) return 'crit';
  if (event.element === 'physical') return 'normal';
  return event.element;
}

function buildPopupText(kind: DamagePopupKind, amount: number): string {
  switch (kind) {
    case 'execute':
      return amount > 0 ? `秒杀 ${formatDamageNumber(amount)}` : '秒杀!';
    case 'teleport':
      return '传送!';
    case 'blocked':
      return '格挡';
    case 'immune':
      return '免疫';
    case 'crit':
      return `${formatDamageNumber(amount)}!`;
    default:
      return formatDamageNumber(amount);
  }
}

interface PendingBucket {
  key: string;
  enemyId: number;
  element: ElementType;
  amount: number;
  x: number;
  y: number;
  crit: boolean;
  firstMs: number;
  lastMs: number;
  hitCount: number;
}

const HIGH_FREQ_DAMAGE_SOURCES = new Set<string>([
  'burn',
  'beam_ray',
  'syn_overcharge_beam',
  'syn_prism_beam',
  'cyclone',
  'syn_fire_tornado',
  'syn_blizzard_vortex',
  'syn_napalm_drone',
  'syn_scorched_convoy',
  'syn_arc_storm',
]);

/**
 * Pure 150ms sliding-window aggregator for high-frequency DoT and multi-tick beam/hazard popups.
 * Groups `event.dot === true` and high-frequency sources (beam_ray, cyclone, fire zones, etc.)
 * by `(enemyId, element)` within `windowMs`, while emitting direct bursts, executes, teleports,
 * blocks, and immunes immediately.
 */
export class DamageTextAggregator {
  readonly windowMs: number;
  private readonly buckets = new Map<string, PendingBucket>();

  constructor(windowMs = 150) {
    this.windowMs = Math.max(1, windowMs);
  }

  get pendingCount(): number {
    return this.buckets.size;
  }

  push(event: EnemyHitEvent, nowMs: number): DamagePopup | null {
    // Special combat callouts always display immediately
    if (event.execute || event.teleport || event.blocked || event.immune) {
      const kind = resolveKind(event);
      return {
        enemyId: event.enemyId,
        x: event.x,
        y: event.y,
        amount: event.amount,
        text: buildPopupText(kind, event.amount),
        kind,
        element: event.element,
        crit: event.crit,
        dot: Boolean(event.dot),
        hitCount: 1,
      };
    }

    const shouldAggregate = Boolean(event.dot) || HIGH_FREQ_DAMAGE_SOURCES.has(event.source);
    if (!shouldAggregate) {
      const kind = resolveKind(event);
      return {
        enemyId: event.enemyId,
        x: event.x,
        y: event.y,
        amount: event.amount,
        text: buildPopupText(kind, event.amount),
        kind,
        element: event.element,
        crit: event.crit,
        dot: false,
        hitCount: 1,
      };
    }

    const key = `${event.enemyId}:${event.element}`;
    const existing = this.buckets.get(key);
    if (!existing) {
      this.buckets.set(key, {
        key,
        enemyId: event.enemyId,
        element: event.element,
        amount: event.amount,
        x: event.x,
        y: event.y,
        crit: event.crit,
        firstMs: nowMs,
        lastMs: nowMs,
        hitCount: 1,
      });
      return null;
    }

    if (nowMs - existing.firstMs < this.windowMs) {
      existing.amount += event.amount;
      existing.x = event.x;
      existing.y = event.y;
      existing.crit = existing.crit || event.crit;
      existing.lastMs = nowMs;
      existing.hitCount += 1;
      return null;
    }

    // Previous 150ms window matured — emit it and start a fresh window with current hit
    const emitted = this.bucketToPopup(existing);
    this.buckets.set(key, {
      key,
      enemyId: event.enemyId,
      element: event.element,
      amount: event.amount,
      x: event.x,
      y: event.y,
      crit: event.crit,
      firstMs: nowMs,
      lastMs: nowMs,
      hitCount: 1,
    });
    return emitted;
  }

  flushDue(nowMs: number): DamagePopup[] {
    const out: DamagePopup[] = [];
    for (const [key, bucket] of this.buckets) {
      if (nowMs - bucket.firstMs >= this.windowMs) {
        out.push(this.bucketToPopup(bucket));
        this.buckets.delete(key);
      }
    }
    return out;
  }

  flushEnemy(enemyId: number): DamagePopup[] {
    const out: DamagePopup[] = [];
    const prefix = `${enemyId}:`;
    for (const [key, bucket] of this.buckets) {
      if (key.startsWith(prefix)) {
        out.push(this.bucketToPopup(bucket));
        this.buckets.delete(key);
      }
    }
    return out;
  }

  flushAll(): DamagePopup[] {
    const out: DamagePopup[] = [];
    for (const bucket of this.buckets.values()) {
      out.push(this.bucketToPopup(bucket));
    }
    this.buckets.clear();
    return out;
  }

  clear(): void {
    this.buckets.clear();
  }

  private bucketToPopup(bucket: PendingBucket): DamagePopup {
    const kind = resolveKind({ element: bucket.element, crit: bucket.crit });
    return {
      enemyId: bucket.enemyId,
      x: bucket.x,
      y: bucket.y,
      amount: bucket.amount,
      text: buildPopupText(kind, bucket.amount),
      kind,
      element: bucket.element,
      crit: bucket.crit,
      dot: true,
      hitCount: bucket.hitCount,
    };
  }
}
