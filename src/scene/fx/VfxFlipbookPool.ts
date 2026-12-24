import { Container, Sprite, Texture } from 'pixi.js';

export type FlipbookBlendMode = 'normal' | 'add';
export type FlipbookPacing = 'linear' | 'burst_ease_out' | readonly number[];

export interface FlipbookSpawnOptions {
  textures: readonly Texture[];
  x: number;
  y: number;
  scale?: number;
  endScale?: number;
  rotation?: number;
  anchorX?: number;
  anchorY?: number;
  tint?: number;
  blendMode?: FlipbookBlendMode;
  durationMs: number;
  /** Optional normalized frame durations or 'burst_ease_out' */
  pacing?: FlipbookPacing;
  fadeTailRatio?: number;
}

export const FLIPBOOK_POOL_DEFAULT_SIZE = 48;
export const FLIPBOOK_DEFAULT_FADE_TAIL_RATIO = 0.28;

const MAX_PREALLOC_THRESHOLDS = 32;
const EMPTY_TEXTURES: readonly Texture[] = [];

interface FlipbookSlot {
  active: boolean;
  sprite: Sprite;
  textures: readonly Texture[];
  frameCount: number;
  lastFrameIdx: number;

  elapsedMs: number;
  durationMs: number;
  startScale: number;
  endScale: number;
  fadeTailRatio: number;

  useElasticScale: boolean;
  useThresholds: boolean;
  /** Pre-allocated cumulative normalized frame end-times in (0, 1]. */
  frameThresholds: Float32Array;
}

/**
 * Fills `outThresholds[0..frameCount-1]` with cumulative normalized time boundaries in `(0, 1]`
 * for the `burst_ease_out` curve:
 * - First ~37.5% of frames (e.g. 3 of 8) run at 1.0x weight (fast explosive burst, e.g. 26ms each on 338ms 8-frame explosion)
 * - Remaining frames run at smoothly rising 1.6x..2.4x weights (avg 2.0x, e.g. ~52ms avg billowing dissipation)
 */
export function fillBurstEaseOutThresholds(
  frameCount: number,
  outThresholds: Float32Array,
): void {
  if (frameCount <= 1) {
    if (frameCount === 1 && outThresholds.length > 0) {
      outThresholds[0] = 1;
    }
    return;
  }

  const limit = Math.min(frameCount, outThresholds.length);
  const burstCount = Math.max(1, Math.floor((limit * 3) / 8));
  const tailCount = limit - burstCount;

  let totalWeight = 0;
  for (let i = 0; i < limit; i++) {
    let w: number;
    if (i < burstCount) {
      w = 1.0;
    } else {
      const tailT = tailCount > 1 ? (i - burstCount) / (tailCount - 1) : 0.5;
      w = 1.6 + 0.8 * tailT;
    }
    totalWeight += w;
    outThresholds[i] = totalWeight;
  }

  const invTotal = totalWeight > 0 ? 1 / totalWeight : 1;
  for (let i = 0; i < limit - 1; i++) {
    outThresholds[i] = outThresholds[i]! * invTotal;
  }
  outThresholds[limit - 1] = 1;
}

function fillCustomThresholds(
  weights: readonly number[],
  frameCount: number,
  outThresholds: Float32Array,
): boolean {
  const limit = Math.min(frameCount, outThresholds.length);
  if (limit <= 1) {
    if (limit === 1 && outThresholds.length > 0) outThresholds[0] = 1;
    return true;
  }

  let total = 0;
  for (let i = 0; i < limit; i++) {
    const raw = i < weights.length ? weights[i]! : 1;
    const w = Number.isFinite(raw) && raw > 0 ? raw : 0;
    total += w;
    outThresholds[i] = total;
  }

  if (total <= 0) {
    return false;
  }

  const invTotal = 1 / total;
  for (let i = 0; i < limit - 1; i++) {
    outThresholds[i] = outThresholds[i]! * invTotal;
  }
  outThresholds[limit - 1] = 1;
  return true;
}

function resolveThresholdFrame(
  u: number,
  frameCount: number,
  thresholds: Float32Array,
): number {
  const limit = Math.min(frameCount, thresholds.length);
  for (let i = 0; i < limit - 1; i++) {
    if (u < thresholds[i]!) {
      return i;
    }
  }
  return limit - 1;
}

/**
 * Elastic ease-out scale curve: fast initial burst expansion with a gentle ~4% punch overshoot
 * before settling cleanly onto 1.0 at t = 1 (exact endpoints f(0) = 0, f(1) = 1).
 */
function easeOutElasticBurst(t: number): number {
  const k = t <= 0 ? 0 : t >= 1 ? 1 : t;
  const c1 = 0.85;
  const c3 = c1 + 1;
  const inv = k - 1;
  return 1 + c3 * inv * inv * inv + c1 * inv * inv;
}

function easeOutQuad(t: number): number {
  const k = t <= 0 ? 0 : t >= 1 ? 1 : t;
  return 1 - (1 - k) * (1 - k);
}

/**
 * Generic zero-GC pooled multi-frame Flipbook VFX player.
 * Drives 8-frame explosions (`fx_exp_0..7`), 4-frame EMP pillars (`fx_emp_pillar_0..3`),
 * 4-frame ice shatters (`fx_ice_burst_0..3`), and gracefully handles single-frame fallback textures.
 */
export class VfxFlipbookPool {
  readonly container: Container;

  private readonly slots: FlipbookSlot[];
  private nextCursor = 0;
  private _activeCount = 0;
  private destroyed = false;

  constructor(poolSize: number = FLIPBOOK_POOL_DEFAULT_SIZE) {
    const capacity = Math.max(
      1,
      Math.floor(Number.isFinite(poolSize) ? poolSize : FLIPBOOK_POOL_DEFAULT_SIZE),
    );
    this.container = new Container();
    this.container.label = 'VfxFlipbookPool';
    this.slots = new Array<FlipbookSlot>(capacity);

    for (let i = 0; i < capacity; i++) {
      const sprite = new Sprite(Texture.EMPTY);
      sprite.anchor.set(0.5);
      sprite.visible = false;
      this.container.addChild(sprite);

      this.slots[i] = {
        active: false,
        sprite,
        textures: EMPTY_TEXTURES,
        frameCount: 0,
        lastFrameIdx: -1,
        elapsedMs: 0,
        durationMs: 0,
        startScale: 1,
        endScale: 1,
        fadeTailRatio: FLIPBOOK_DEFAULT_FADE_TAIL_RATIO,
        useElasticScale: false,
        useThresholds: false,
        frameThresholds: new Float32Array(MAX_PREALLOC_THRESHOLDS),
      };
    }
  }

  get activeCount(): number {
    return this._activeCount;
  }

  get capacity(): number {
    return this.slots.length;
  }

  spawn(options: FlipbookSpawnOptions): void {
    if (this.destroyed) return;
    const textures = options.textures;
    if (!textures || textures.length === 0) return;
    if (!Number.isFinite(options.durationMs) || options.durationMs <= 0) return;

    const firstTex = textures[0];
    if (!firstTex) return;

    const slot = this.acquireSlot();
    const frameCount = textures.length;
    const startScale =
      options.scale !== undefined && Number.isFinite(options.scale) ? options.scale : 1;
    const endScale =
      options.endScale !== undefined && Number.isFinite(options.endScale)
        ? options.endScale
        : startScale;
    const fadeTailRatio =
      options.fadeTailRatio !== undefined && Number.isFinite(options.fadeTailRatio)
        ? Math.max(0, Math.min(1, options.fadeTailRatio))
        : FLIPBOOK_DEFAULT_FADE_TAIL_RATIO;

    slot.textures = textures;
    slot.frameCount = frameCount;
    slot.lastFrameIdx = 0;
    slot.elapsedMs = 0;
    slot.durationMs = options.durationMs;
    slot.startScale = startScale;
    slot.endScale = endScale;
    slot.fadeTailRatio = fadeTailRatio;

    const pacing = options.pacing ?? 'linear';
    if (frameCount <= 1) {
      slot.useThresholds = false;
      slot.useElasticScale = pacing === 'burst_ease_out';
    } else if (pacing === 'burst_ease_out') {
      if (frameCount <= slot.frameThresholds.length) {
        fillBurstEaseOutThresholds(frameCount, slot.frameThresholds);
        slot.useThresholds = true;
      } else {
        slot.useThresholds = false;
      }
      slot.useElasticScale = true;
    } else if (Array.isArray(pacing)) {
      slot.useThresholds =
        frameCount <= slot.frameThresholds.length &&
        fillCustomThresholds(pacing, frameCount, slot.frameThresholds);
      slot.useElasticScale = false;
    } else {
      slot.useThresholds = false;
      slot.useElasticScale = false;
    }

    const sprite = slot.sprite;
    sprite.texture = firstTex;
    sprite.position.set(options.x, options.y);
    sprite.scale.set(startScale);
    sprite.rotation =
      options.rotation !== undefined && Number.isFinite(options.rotation)
        ? options.rotation
        : 0;
    sprite.anchor.set(
      options.anchorX !== undefined && Number.isFinite(options.anchorX) ? options.anchorX : 0.5,
      options.anchorY !== undefined && Number.isFinite(options.anchorY) ? options.anchorY : 0.5,
    );
    sprite.tint = options.tint !== undefined ? options.tint : 0xffffff;
    sprite.blendMode = options.blendMode ?? 'normal';
    sprite.alpha = 1;
    sprite.visible = true;
  }

  update(dtMs: number): void {
    if (this.destroyed || this._activeCount === 0) return;
    if (!Number.isFinite(dtMs) || dtMs <= 0) return;

    const len = this.slots.length;
    for (let i = 0; i < len; i++) {
      const slot = this.slots[i]!;
      if (!slot.active) continue;

      slot.elapsedMs += dtMs;
      if (slot.elapsedMs >= slot.durationMs) {
        this.releaseSlot(slot);
        continue;
      }

      const u = slot.elapsedMs / slot.durationMs;

      // Resolve current flipbook frame (supports single-frame fallback, linear, burst_ease_out, and custom weights)
      if (slot.frameCount > 1) {
        let frameIdx: number;
        if (slot.useThresholds) {
          frameIdx = resolveThresholdFrame(u, slot.frameCount, slot.frameThresholds);
        } else if (slot.useElasticScale) {
          // Analytic burst_ease_out fallback for flipbooks with >32 frames
          const easedU = 1 - Math.pow(1 - u, 1.65);
          frameIdx = Math.min(slot.frameCount - 1, Math.floor(easedU * slot.frameCount));
        } else {
          frameIdx = Math.min(slot.frameCount - 1, Math.floor(u * slot.frameCount));
        }

        if (frameIdx !== slot.lastFrameIdx) {
          slot.lastFrameIdx = frameIdx;
          const nextTex = slot.textures[frameIdx] ?? slot.textures[0];
          if (nextTex) {
            slot.sprite.texture = nextTex;
          }
        }
      }

      // Scale progression
      if (slot.endScale !== slot.startScale) {
        const eased = slot.useElasticScale ? easeOutElasticBurst(u) : easeOutQuad(u);
        const curScale = slot.startScale + (slot.endScale - slot.startScale) * eased;
        slot.sprite.scale.set(curScale);
      }

      // Soft tail fade-out
      if (slot.fadeTailRatio > 0) {
        const fadeStart = 1 - slot.fadeTailRatio;
        if (u <= fadeStart) {
          slot.sprite.alpha = 1;
        } else {
          const fadeT = (u - fadeStart) / slot.fadeTailRatio;
          // Smoothstep fade-out for silky smoke/glow dissipation
          slot.sprite.alpha = 1 - fadeT * fadeT * (3 - 2 * fadeT);
        }
      } else {
        slot.sprite.alpha = 1;
      }
    }
  }

  clear(): void {
    const len = this.slots.length;
    for (let i = 0; i < len; i++) {
      const slot = this.slots[i]!;
      if (slot.active) {
        this.releaseSlot(slot);
      }
    }
    this.nextCursor = 0;
    this._activeCount = 0;
  }

  destroy(): void {
    if (this.destroyed) return;
    this.clear();
    this.destroyed = true;
    this.container.destroy({
      children: true,
      texture: false,
      textureSource: false,
    });
  }

  private acquireSlot(): FlipbookSlot {
    const len = this.slots.length;
    for (let offset = 0; offset < len; offset++) {
      const idx = (this.nextCursor + offset) % len;
      const candidate = this.slots[idx]!;
      if (!candidate.active) {
        candidate.active = true;
        this.nextCursor = (idx + 1) % len;
        this._activeCount++;
        return candidate;
      }
    }

    // Pool saturated: circular ring reuse without heap allocation
    const stolenIdx = this.nextCursor;
    this.nextCursor = (stolenIdx + 1) % len;
    const stolen = this.slots[stolenIdx]!;
    stolen.active = true;
    return stolen;
  }

  private releaseSlot(slot: FlipbookSlot): void {
    if (!slot.active) return;
    slot.active = false;
    slot.sprite.visible = false;
    slot.sprite.texture = Texture.EMPTY;
    slot.textures = EMPTY_TEXTURES;
    slot.frameCount = 0;
    slot.lastFrameIdx = -1;
    this._activeCount = Math.max(0, this._activeCount - 1);
  }
}
