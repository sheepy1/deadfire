import { Container, Rectangle, Sprite, Texture } from 'pixi.js';
import { describe, expect, it } from 'vitest';
import {
  DEATH_ELECTRIC_DURATION_MS,
  DEATH_ELECTRIC_STROBE_MS,
  DEATH_FIRE_DURATION_MS,
  DEATH_ICE_CRACK_MS,
  DEATH_ICE_DURATION_MS,
  DEATH_PHYSICAL_DURATION_MS,
  DEATH_PHYSICAL_FADE_START_MS,
  DEATH_POOL_DEFAULT_SIZE,
  DeathAnimPool,
  VfxFlipbookPool,
  fillBurstEaseOutThresholds,
  resolveDeathAnimMode,
  type DeathParticleKind,
} from '../src/scene/fx';

function makeMockTexture(w = 128, h = 128): Texture {
  return new Texture({
    source: Texture.WHITE.source,
    frame: new Rectangle(0, 0, w, h),
  });
}

function makeSequenceTextures(count: number, w = 128, h = 128): Texture[] {
  return Array.from({ length: count }, (_, i) => makeMockTexture(w + i, h));
}

interface EmittedParticle {
  kind: DeathParticleKind;
  x: number;
  y: number;
  tint: number;
}

function getSlotRoot(pool: DeathAnimPool, index = 0): Container {
  return pool.container.children[index] as Container;
}

function getSlotBody(pool: DeathAnimPool, index = 0): Sprite {
  const root = getSlotRoot(pool, index);
  return root.children[0] as Sprite;
}

function getSlotFlash(pool: DeathAnimPool, index = 0): Sprite {
  const root = getSlotRoot(pool, index);
  return root.children[1] as Sprite;
}

describe('DeathAnimPool — 4 elemental disintegration lifecycles, callbacks & ring pooling', () => {
  it('classifies elements & frozen flag into the 4 death animation modes with frozen priority', () => {
    expect(resolveDeathAnimMode('fire', true)).toBe('ice_shatter');
    expect(resolveDeathAnimMode('physical', true)).toBe('ice_shatter');
    expect(resolveDeathAnimMode('ice', false)).toBe('ice_shatter');

    expect(resolveDeathAnimMode('fire', false)).toBe('fire');
    expect(resolveDeathAnimMode('ordnance', false)).toBe('fire');

    expect(resolveDeathAnimMode('electric', false)).toBe('electric');
    expect(resolveDeathAnimMode('energy', false)).toBe('electric');

    expect(resolveDeathAnimMode('physical', false)).toBe('physical');
    expect(resolveDeathAnimMode('wind', false)).toBe('physical');
  });

  it('plays fire/explosive death: white-orange flash -> upward hop -> Y-axis charred stretch + rising embers -> recycles at 300ms', () => {
    const tex = makeMockTexture(96, 96);
    const pool = new DeathAnimPool();
    expect(pool.capacity).toBe(DEATH_POOL_DEFAULT_SIZE);

    pool.spawn({
      texture: tex,
      x: 220,
      y: 420,
      scaleX: 1,
      scaleY: 1,
      element: 'fire',
      wasFrozen: false,
      isBoss: false,
    });

    expect(pool.activeCount).toBe(1);
    const root = getSlotRoot(pool, 0);
    const body = getSlotBody(pool, 0);
    const flash = getSlotFlash(pool, 0);
    expect(root.visible).toBe(true);
    expect(flash.visible).toBe(true);
    expect(flash.blendMode).toBe('add');
    expect(body.tint).toBe(0xfff7ed);

    const emitted: EmittedParticle[] = [];
    const onEmit = (kind: DeathParticleKind, x: number, y: number, tint: number) => {
      emitted.push({ kind, x, y, tint });
    };

    // Advance into mid-vaporization (180ms of 300ms)
    for (let step = 0; step < 10; step++) {
      pool.update(18, onEmit);
    }

    expect(pool.activeCount).toBe(1);
    // Vaporizing upward: y rose above origin (smaller Y), Y stretched taller, X narrowed
    expect(root.y).toBeLessThan(420);
    expect(root.scale.y).toBeGreaterThan(1.3);
    expect(root.scale.x).toBeLessThan(0.95);
    expect(body.alpha).toBeGreaterThan(0);
    expect(body.alpha).toBeLessThan(1);

    // Rising embers + charred smoke requested via callback
    const embers = emitted.filter((p) => p.kind === 'ember');
    expect(embers.length).toBeGreaterThanOrEqual(6);

    // Advance past 300ms -> recycles cleanly
    pool.update(DEATH_FIRE_DURATION_MS - 180 + 5, onEmit);
    expect(pool.activeCount).toBe(0);
    expect(root.visible).toBe(false);

    pool.destroy();
    expect(tex.destroyed).toBe(false);
  });

  it('plays frozen shatter death: crystal-blue 60ms micro-tremor -> sudden expansion & translucent burst of 12-16 ice shards', () => {
    const tex = makeMockTexture(96, 96);
    const pool = new DeathAnimPool();

    pool.spawn({
      texture: tex,
      x: 260,
      y: 380,
      scaleX: 1,
      scaleY: 1,
      element: 'physical',
      wasFrozen: true,
      isBoss: false,
    });

    const root = getSlotRoot(pool, 0);
    const body = getSlotBody(pool, 0);
    const emitted: EmittedParticle[] = [];
    const onEmit = (kind: DeathParticleKind, x: number, y: number, tint: number) => {
      emitted.push({ kind, x, y, tint });
    };

    // During 60ms cracking phase: micro-tremor displaces X, no shards emitted yet, still solid
    const xSamples: number[] = [];
    for (let t = 0; t < 4; t++) {
      pool.update(12, onEmit); // 12, 24, 36, 48ms (< 60ms)
      xSamples.push(root.x);
    }
    expect(xSamples.some((x) => Math.abs(x - 260) >= 3)).toBe(true);
    expect(body.alpha).toBe(1);
    expect(emitted.filter((p) => p.kind === 'shard').length).toBe(0);

    // Cross 60ms crack threshold -> shatter bursts 12..16 shards & expands translucently
    pool.update(DEATH_ICE_CRACK_MS - 48 + 15, onEmit); // 75ms
    const shards = emitted.filter((p) => p.kind === 'shard');
    expect(shards.length).toBeGreaterThanOrEqual(12);
    expect(shards.length).toBeLessThanOrEqual(16);
    expect(root.scale.x).toBeGreaterThan(1.1);
    expect(root.scale.y).toBeGreaterThan(1.1);
    expect(body.alpha).toBeLessThan(0.85);

    // Further updates do NOT re-fire the one-shot shard burst
    const shardCountAtBurst = shards.length;
    pool.update(40, onEmit);
    expect(emitted.filter((p) => p.kind === 'shard').length).toBe(shardCountAtBurst);

    // Finish lifecycle
    pool.update(DEATH_ICE_DURATION_MS, onEmit);
    expect(pool.activeCount).toBe(0);
    expect(root.visible).toBe(false);

    // Verify every frozen kill across a pack emits strictly 12..16 shards
    for (let i = 0; i < 12; i++) {
      let packShards = 0;
      pool.spawn({
        texture: tex,
        x: 100 + i * 20,
        y: 350,
        scaleX: -1, // flipped sprite preserves negative sign
        scaleY: 1,
        element: 'ice',
        wasFrozen: true,
        isBoss: false,
      });
      pool.update(DEATH_ICE_DURATION_MS + 10, (kind) => {
        if (kind === 'shard') packShards++;
      });
      expect(packShards).toBeGreaterThanOrEqual(12);
      expect(packShards).toBeLessThanOrEqual(16);
      expect(pool.activeCount).toBe(0);
    }

    pool.destroy();
  });

  it('plays electric death: 220ms high-voltage violet-white strobe & lateral jitter -> vaporization & arc spark burst', () => {
    const tex = makeMockTexture(96, 96);
    const pool = new DeathAnimPool();

    pool.spawn({
      texture: tex,
      x: 300,
      y: 460,
      scaleX: 1,
      scaleY: 1,
      element: 'electric',
      wasFrozen: false,
      isBoss: false,
    });

    const root = getSlotRoot(pool, 0);
    const body = getSlotBody(pool, 0);
    const emitted: EmittedParticle[] = [];
    const onEmit = (kind: DeathParticleKind, x: number, y: number, tint: number) => {
      emitted.push({ kind, x, y, tint });
    };

    const seenTints = new Set<number>();
    const lateralOffsets: number[] = [];

    // Sample throughout the 220ms electrocution strobe phase
    for (let i = 0; i < 10; i++) {
      pool.update(20, onEmit); // up to 200ms
      seenTints.add(body.tint);
      lateralOffsets.push(root.x - 300);
    }

    // Both blinding white and high-voltage violet strobe frames occurred
    expect(seenTints.has(0xffffff)).toBe(true);
    expect(seenTints.has(0xc084fc)).toBe(true);
    // Violent left & right horizontal jitter occurred
    expect(lateralOffsets.some((dx) => dx > 4)).toBe(true);
    expect(lateralOffsets.some((dx) => dx < -4)).toBe(true);

    const sparksBeforeVaporize = emitted.filter((p) => p.kind === 'spark').length;

    // Cross 220ms -> instant vaporization + arc spark discharge
    pool.update(DEATH_ELECTRIC_STROBE_MS - 200 + 20, onEmit); // 240ms
    const sparksAfterVaporize = emitted.filter((p) => p.kind === 'spark').length;
    expect(sparksAfterVaporize - sparksBeforeVaporize).toBeGreaterThanOrEqual(8);
    // Vaporizing silhouette pinches X and stretches Y while fading
    expect(root.scale.x).toBeLessThan(0.95);
    expect(root.scale.y).toBeGreaterThan(1.08);
    expect(body.alpha).toBeLessThan(0.8);

    // Complete vaporization
    pool.update(DEATH_ELECTRIC_DURATION_MS, onEmit);
    expect(pool.activeCount).toBe(0);
    expect(root.visible).toBe(false);

    pool.destroy();
  });

  it('plays physical death: parabolic knockback tumble, ground bounce squash, dust puff, and fade only after 280ms', () => {
    const tex = makeMockTexture(96, 96);
    const pool = new DeathAnimPool();

    pool.spawn({
      texture: tex,
      x: 270,
      y: 500,
      scaleX: 1,
      scaleY: 1,
      element: 'physical',
      wasFrozen: false,
      isBoss: false,
      knockbackDirX: 0.75,
    });

    const root = getSlotRoot(pool, 0);
    const body = getSlotBody(pool, 0);
    const emitted: EmittedParticle[] = [];
    const onEmit = (kind: DeathParticleKind, x: number, y: number, tint: number) => {
      emitted.push({ kind, x, y, tint });
    };

    let sawMidairLift = false;
    let sawBounceSquash = false;
    let minY = 500;

    // Step through 0 -> 280ms (tumble flight + ground bounce, still fully opaque)
    for (let t = 16; t <= DEATH_PHYSICAL_FADE_START_MS; t += 16) {
      pool.update(16, onEmit);
      if (root.y < minY) minY = root.y;
      if (t >= 80 && t <= 144 && root.y < 478) {
        sawMidairLift = true;
      }
      if (root.scale.x > 1.08 && root.scale.y < 0.92) {
        sawBounceSquash = true;
      }
      // Must stay opaque before 280ms fade threshold
      expect(body.alpha).toBe(1);
    }

    // Knocked backward (-Y) and to the right (+X) with clockwise tumble rotation
    expect(sawMidairLift).toBe(true);
    expect(minY).toBeLessThan(475);
    expect(root.x).toBeGreaterThan(275);
    expect(root.rotation).toBeGreaterThan(0.8);
    expect(sawBounceSquash).toBe(true);
    // Ground impact triggered dust smoke callback
    expect(emitted.some((p) => p.kind === 'smoke')).toBe(true);

    // After 280ms -> smoothly fades out
    pool.update(70, onEmit); // ~342ms
    expect(pool.activeCount).toBe(1);
    expect(body.alpha).toBeGreaterThan(0);
    expect(body.alpha).toBeLessThan(0.95);

    // Finishes and recycles by DEATH_PHYSICAL_DURATION_MS
    pool.update(DEATH_PHYSICAL_DURATION_MS, onEmit);
    expect(pool.activeCount).toBe(0);
    expect(root.visible).toBe(false);

    pool.destroy();
  });

  it('handles full pool saturation via circular ring reuse without throwing or exceeding capacity', () => {
    const tex = makeMockTexture(64, 64);
    const pool = new DeathAnimPool(32);

    // Spawn 50 deaths back-to-back into a 32-slot pool
    expect(() => {
      for (let i = 0; i < 50; i++) {
        pool.spawn({
          texture: tex,
          x: 40 + i * 8,
          y: 300 + (i % 5) * 20,
          scaleX: 1,
          scaleY: 1,
          element: i % 4 === 0 ? 'fire' : i % 4 === 1 ? 'electric' : 'physical',
          wasFrozen: i % 4 === 2,
          isBoss: i === 49,
        });
      }
    }).not.toThrow();

    expect(pool.activeCount).toBe(32);
    expect(pool.container.children.length).toBe(32);

    // Ring wrap overwrote slot 0 with spawn #32 (x = 40 + 32*8 = 296)
    expect(getSlotRoot(pool, 0).x).toBe(296);

    // Advance enough time to clear all normal & boss deaths cleanly
    for (let i = 0; i < 40; i++) {
      pool.update(20);
    }
    expect(pool.activeCount).toBe(0);

    // Reusing after clear() works cleanly
    pool.spawn({
      texture: tex,
      x: 100,
      y: 200,
      scaleX: 1,
      scaleY: 1,
      element: 'fire',
      wasFrozen: false,
      isBoss: false,
    });
    expect(pool.activeCount).toBe(1);
    pool.clear();
    expect(pool.activeCount).toBe(0);

    pool.destroy();
    // Safe no-op calls after destroy
    expect(() => {
      pool.spawn({
        texture: tex,
        x: 0,
        y: 0,
        scaleX: 1,
        scaleY: 1,
        element: 'fire',
        wasFrozen: false,
        isBoss: false,
      });
      pool.update(16);
      pool.destroy();
    }).not.toThrow();
    expect(tex.destroyed).toBe(false);
  });
});

describe('VfxFlipbookPool — nonlinear burst_ease_out pacing, single-frame fallback & auto-recycle', () => {
  it('advances 8-frame explosion with burst_ease_out faster in early frames (26ms burst) and slower in tail frames (~52ms avg)', () => {
    const thresholds = new Float32Array(8);
    fillBurstEaseOutThresholds(8, thresholds);

    // On a 338ms explosion: first 3 frames are 26ms each (78ms total), last 5 frames average 52ms (260ms total)
    const durationMs = 338;
    const frameDurations: number[] = [];
    for (let i = 0; i < 8; i++) {
      const prev = i === 0 ? 0 : thresholds[i - 1]!;
      frameDurations.push((thresholds[i]! - prev) * durationMs);
    }
    expect(frameDurations[0]).toBeCloseTo(26, 1);
    expect(frameDurations[1]).toBeCloseTo(26, 1);
    expect(frameDurations[2]).toBeCloseTo(26, 1);
    const tailAvg =
      (frameDurations[3]! +
        frameDurations[4]! +
        frameDurations[5]! +
        frameDurations[6]! +
        frameDurations[7]!) /
      5;
    expect(tailAvg).toBeCloseTo(52, 1);
    expect(frameDurations[7]!).toBeGreaterThan(frameDurations[3]!);

    // Compare live frame progression against linear pacing on the exact same 8 textures
    const frames = makeSequenceTextures(8);
    const pool = new VfxFlipbookPool(8);

    pool.spawn({
      textures: frames,
      x: 200,
      y: 350,
      scale: 0.35,
      endScale: 1.25,
      blendMode: 'add',
      durationMs,
      pacing: 'burst_ease_out',
      fadeTailRatio: 0.3,
    });
    pool.spawn({
      textures: frames,
      x: 320,
      y: 350,
      scale: 0.35,
      endScale: 1.25,
      blendMode: 'normal',
      durationMs,
      pacing: 'linear',
      fadeTailRatio: 0.3,
    });

    expect(pool.activeCount).toBe(2);
    const burstSprite = pool.container.children[0] as Sprite;
    const linearSprite = pool.container.children[1] as Sprite;

    expect(burstSprite.texture).toBe(frames[0]);
    expect(burstSprite.scale.x).toBeCloseTo(0.35, 5);
    expect(burstSprite.blendMode).toBe('add');
    expect(linearSprite.blendMode).toBe('normal');

    // At t = 85ms (~25% of 338ms): burst_ease_out already burned through frames 0,1,2 -> frame 3,
    // while linear is still on frame 2 (floor(0.251 * 8) = 2)
    pool.update(85);
    expect(frames.indexOf(burstSprite.texture)).toBe(3);
    expect(frames.indexOf(linearSprite.texture)).toBe(2);
    // Elastic burst scale expands rapidly early on
    expect(burstSprite.scale.x).toBeGreaterThan(0.8);
    expect(burstSprite.alpha).toBe(1);

    // At t = 175ms (~51.8% of 338ms): burst_ease_out is ahead of linear (frame 5 vs frame 4)
    pool.update(90);
    expect(frames.indexOf(burstSprite.texture)).toBeGreaterThan(
      frames.indexOf(linearSprite.texture),
    );

    // At t = 300ms (~88.8% of 338ms, inside last 30% fadeTailRatio): final frame + soft tail fade
    pool.update(125);
    expect(burstSprite.texture).toBe(frames[7]);
    expect(burstSprite.alpha).toBeGreaterThan(0);
    expect(burstSprite.alpha).toBeLessThan(0.5);

    // Finish past 338ms -> automatically recycled to activeCount === 0
    pool.update(50);
    expect(pool.activeCount).toBe(0);
    expect(burstSprite.visible).toBe(false);
    expect(linearSprite.visible).toBe(false);

    pool.destroy();
    for (const tex of frames) {
      expect(tex.destroyed).toBe(false);
    }
  });

  it('supports 4-frame EMP pillars / ice bursts, custom anchor/tint/rotation, custom weight pacing, and single-frame fallback', () => {
    const empFrames = makeSequenceTextures(4);
    const fallbackTex = makeMockTexture(128, 128);
    const pool = new VfxFlipbookPool(4);

    // 4-frame EMP pillar anchored at bottom (0.5, 0.91)
    pool.spawn({
      textures: empFrames,
      x: 270,
      y: 520,
      scale: 0.8,
      endScale: 1.1,
      anchorX: 0.5,
      anchorY: 0.91,
      rotation: 0.12,
      tint: 0xc084fc,
      blendMode: 'add',
      durationMs: 280,
      pacing: 'burst_ease_out',
      fadeTailRatio: 0.25,
    });

    // Graceful single-frame fallback texture
    pool.spawn({
      textures: [fallbackTex],
      x: 150,
      y: 400,
      scale: 0.5,
      endScale: 1.4,
      durationMs: 200,
      fadeTailRatio: 0.4,
    });

    // Empty textures or non-positive duration safely ignored
    pool.spawn({ textures: [], x: 0, y: 0, durationMs: 200 });
    pool.spawn({ textures: empFrames, x: 0, y: 0, durationMs: 0 });
    expect(pool.activeCount).toBe(2);

    const empSprite = pool.container.children[0] as Sprite;
    const singleSprite = pool.container.children[1] as Sprite;
    expect(empSprite.anchor.x).toBeCloseTo(0.5, 5);
    expect(empSprite.anchor.y).toBeCloseTo(0.91, 5);
    expect(empSprite.rotation).toBeCloseTo(0.12, 5);
    expect(empSprite.tint).toBe(0xc084fc);

    // Advance 150ms -> single-frame fallback still displays fallbackTex, scaled up & fading out
    pool.update(150);
    expect(singleSprite.texture).toBe(fallbackTex);
    expect(singleSprite.scale.x).toBeGreaterThan(1.1);
    expect(singleSprite.alpha).toBeLessThan(0.8);
    expect(empFrames.indexOf(empSprite.texture)).toBeGreaterThanOrEqual(2);

    // Advance 60ms (210ms total): single-frame finished, EMP pillar still active
    pool.update(60);
    expect(pool.activeCount).toBe(1);
    expect(singleSprite.visible).toBe(false);
    expect(empSprite.visible).toBe(true);

    // Advance 100ms (310ms total): all recycled
    pool.update(100);
    expect(pool.activeCount).toBe(0);

    // Custom frame weights pacing (next ring slot is index 2)
    const customSprite = pool.container.children[2] as Sprite;
    pool.spawn({
      textures: empFrames,
      x: 100,
      y: 100,
      durationMs: 100,
      pacing: [1, 1, 2, 6],
    });
    pool.update(15); // 15% -> frame 1 (frame 0 ends at 10%)
    expect(empFrames.indexOf(customSprite.texture)).toBe(1);
    pool.update(35); // 50% -> frame 3 (frames 0..2 end at 40%)
    expect(empFrames.indexOf(customSprite.texture)).toBe(3);

    pool.clear();
    expect(pool.activeCount).toBe(0);
    pool.destroy();
    // Safe no-op calls after destroy
    expect(() => {
      pool.spawn({ textures: empFrames, x: 0, y: 0, durationMs: 100 });
      pool.update(16);
      pool.destroy();
    }).not.toThrow();
    expect(fallbackTex.destroyed).toBe(false);
  });

  it('recycles saturated flipbook pool via circular ring buffer without throwing', () => {
    const frames = makeSequenceTextures(4);
    const pool = new VfxFlipbookPool(6);

    expect(() => {
      for (let i = 0; i < 15; i++) {
        pool.spawn({
          textures: frames,
          x: i * 10,
          y: 200,
          durationMs: 240,
          pacing: 'burst_ease_out',
        });
      }
    }).not.toThrow();

    expect(pool.activeCount).toBe(6);
    expect(pool.container.children.length).toBe(6);

    // Step until all slots auto-recycle to 0
    for (let i = 0; i < 16; i++) {
      pool.update(20);
    }
    expect(pool.activeCount).toBe(0);

    pool.destroy();
  });
});
