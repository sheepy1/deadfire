import { statSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { L1_SFX_IDS } from '../src/audio/AudioManager';
import {
  ATLAS_WEBP_BUDGET_BYTES,
  L1_ATLAS_BUDGET_BYTES,
} from '../src/scene/atlasManifest';
import {
  BattleScene,
  CAR_BRAKE_SLAM_SCALE_Y,
  CAR_GUIDE_SPRITE_COUNT,
  CAR_PLOW_VIBRATION_PX,
  CAR_RETREAT_FADE_SEC,
  CYCLONE_MAX_LEAN_RAD,
  DRONE_SHADOW_OFFSET_Y,
  GUN_GUIDE_SPRITE_COUNT,
  MAX_GUIDE_AND_WARNING_SPRITES,
  TOP_FOG_ALPHA_END,
  TOP_FOG_ALPHA_START,
  TOP_FOG_STRIP_COUNT,
  TOP_FOG_STRIP_HEIGHT,
  WARNING_RING_POOL_SIZE,
  computeBeamFocusVisual,
  computeCarPlowVfxParams,
  computeCycloneLeanRad,
  computeDroneOrientation,
  computeParabolicShellVisual,
  computeTopFogStripAlphas,
  computeWarningRingVisual,
} from '../src/scene/BattleScene';
import {
  DAMAGE_TEXT_BOSS_SAFE_MIN_Y,
  DAMAGE_TEXT_SAFE_MIN_Y,
  clampDamageTextSpawnY,
} from '../src/scene/damageAggregator';

const ROOT_DIR = resolve(__dirname, '..');

describe('Floating damage text anti-occlusion clamp (04 §1.2)', () => {
  it('clamps spawn Y below top HUD (108px) when no boss is active', () => {
    expect(DAMAGE_TEXT_SAFE_MIN_Y).toBe(108);
    expect(clampDamageTextSpawnY(40, false)).toBe(108);
    expect(clampDamageTextSpawnY(107.5, false)).toBe(108);
    expect(clampDamageTextSpawnY(108, false)).toBe(108);
    expect(clampDamageTextSpawnY(130, false)).toBe(130);
    expect(clampDamageTextSpawnY(420, false)).toBe(420);
  });

  it('clamps spawn Y below compact Boss bar (148px) when bossActive is true', () => {
    expect(DAMAGE_TEXT_BOSS_SAFE_MIN_Y).toBe(148);
    expect(clampDamageTextSpawnY(40, true)).toBe(148);
    expect(clampDamageTextSpawnY(108, true)).toBe(148);
    expect(clampDamageTextSpawnY(147.9, true)).toBe(148);
    expect(clampDamageTextSpawnY(148, true)).toBe(148);
    expect(clampDamageTextSpawnY(260, true)).toBe(260);
  });

  it('strictly preserves the 108 / 148 anti-occlusion floor throughout updateDamageTexts rise animation', () => {
    const updateDamageTexts = (
      BattleScene.prototype as unknown as {
        updateDamageTexts(this: { isBossActive: boolean; damageTexts: unknown[] }, dtMs: number): void;
      }
    ).updateDamageTexts;

    const runRiseCheck = (bossActive: boolean, startY: number, expectedFloor: number) => {
      let lastY = startY;
      const slot = {
        active: true,
        x: 270,
        y: startY,
        vx: 0,
        risePx: 54,
        lifeMs: 800,
        maxLifeMs: 800,
        baseScale: 1,
        popScale: 1.4,
        isPunchy: true,
        text: {
          visible: true,
          alpha: 1,
          position: {
            set: (_x: number, y: number) => {
              lastY = y;
            },
          },
          scale: {
            set: () => {},
          },
        },
      };
      const fakeScene = { isBossActive: bossActive, damageTexts: [slot] };

      for (let step = 0; step < 15; step++) {
        updateDamageTexts.call(fakeScene, 50);
        expect(lastY).toBeGreaterThanOrEqual(expectedFloor);
      }
      expect(lastY).toBe(expectedFloor);
    };

    runRiseCheck(false, DAMAGE_TEXT_SAFE_MIN_Y, DAMAGE_TEXT_SAFE_MIN_Y);
    runRiseCheck(false, DAMAGE_TEXT_SAFE_MIN_Y + 20, DAMAGE_TEXT_SAFE_MIN_Y);
    runRiseCheck(true, DAMAGE_TEXT_BOSS_SAFE_MIN_Y, DAMAGE_TEXT_BOSS_SAFE_MIN_Y);
    runRiseCheck(true, DAMAGE_TEXT_BOSS_SAFE_MIN_Y + 24, DAMAGE_TEXT_BOSS_SAFE_MIN_Y);
  });
});

describe('Range guide layer, top fog fade & concurrent sprite budget (01 §5, 04 §1 & §1.2)', () => {
  it('builds 10 batched 540x11 top fog strips spanning y in [0, 110] with quadratic ease-out alpha 0.65 -> 0.03', () => {
    expect(TOP_FOG_STRIP_COUNT).toBe(10);
    expect(TOP_FOG_STRIP_HEIGHT).toBe(11);
    expect(TOP_FOG_STRIP_COUNT * TOP_FOG_STRIP_HEIGHT).toBe(110);

    const alphas = computeTopFogStripAlphas();
    expect(alphas).toHaveLength(10);
    expect(alphas[0]).toBeCloseTo(TOP_FOG_ALPHA_START, 4);
    expect(alphas[alphas.length - 1]).toBeCloseTo(TOP_FOG_ALPHA_END, 4);

    // Strictly monotonically decreasing with quadratic ease-out concavity (larger drop at top, gentler near y=110)
    for (let i = 1; i < alphas.length; i++) {
      expect(alphas[i]!).toBeLessThan(alphas[i - 1]!);
    }
    const firstStepDrop = alphas[0]! - alphas[1]!;
    const lastStepDrop = alphas[alphas.length - 2]! - alphas[alphas.length - 1]!;
    expect(firstStepDrop).toBeGreaterThan(lastStepDrop * 3);
  });

  it('strictly caps concurrent range-guide and warning-ring sprites at <= 24', () => {
    const totalBudgetedSprites =
      GUN_GUIDE_SPRITE_COUNT + CAR_GUIDE_SPRITE_COUNT + WARNING_RING_POOL_SIZE;
    expect(MAX_GUIDE_AND_WARNING_SPRITES).toBe(24);
    expect(totalBudgetedSprites).toBeLessThanOrEqual(MAX_GUIDE_AND_WARNING_SPRITES);
    expect(WARNING_RING_POOL_SIZE).toBeGreaterThanOrEqual(8);
  });
});

describe('v0.3.1 zero-atlas-delta skill VFX helpers (04 §1)', () => {
  it('computes thermobaric parabolic loft offset, 0.95 -> 1.37 -> 0.95 scale curve, and ground shadow separation', () => {
    const launch = computeParabolicShellVisual(0, 0);
    expect(launch.yOffset).toBe(-0);
    expect(launch.scaleMult).toBeCloseTo(0.95, 3);
    expect(launch.shadowScale).toBe(1);

    const apex = computeParabolicShellVisual(95, 0.5);
    expect(apex.yOffset).toBe(-95);
    expect(apex.scaleMult).toBeCloseTo(1.37, 3);
    expect(apex.shadowScale).toBeLessThan(launch.shadowScale);
    expect(apex.shadowAlpha).toBeLessThan(launch.shadowAlpha);

    const impact = computeParabolicShellVisual(0, 1);
    expect(impact.yOffset).toBe(-0);
    expect(impact.scaleMult).toBeCloseTo(0.95, 3);
  });

  it('contracts ground warning ring radius and boosts alpha as flightProgress advances 0 -> 1', () => {
    const early = computeWarningRingVisual(0, 76);
    const mid = computeWarningRingVisual(0.5, 76);
    const late = computeWarningRingVisual(1, 76);

    expect(early.scale).toBeGreaterThan(mid.scale);
    expect(mid.scale).toBeGreaterThan(late.scale);
    expect(late.alpha).toBeGreaterThan(early.alpha);
  });

  it('narrows beam width and intensifies incandescent white core across focusHeat 0..3', () => {
    const h0 = computeBeamFocusVisual(26, 0);
    const h1 = computeBeamFocusVisual(26, 1);
    const h2 = computeBeamFocusVisual(26, 2);
    const h3 = computeBeamFocusVisual(26, 3);

    expect(h0.widthMult).toBeGreaterThan(h1.widthMult);
    expect(h1.widthMult).toBeGreaterThan(h2.widthMult);
    expect(h2.widthMult).toBeGreaterThan(h3.widthMult);

    expect(h0.coreRatio).toBeLessThan(h1.coreRatio);
    expect(h1.coreRatio).toBeLessThan(h2.coreRatio);
    expect(h2.coreRatio).toBeLessThan(h3.coreRatio);
    expect(h3.outerTint).toBe(0xffffff);
  });

  it('clamps roaming cyclone velocity-driven lean tilt strictly within ±10°', () => {
    const tenDegRad = (10 * Math.PI) / 180;
    expect(CYCLONE_MAX_LEAN_RAD).toBeCloseTo(tenDegRad, 6);
    expect(computeCycloneLeanRad(0)).toBe(0);
    expect(computeCycloneLeanRad(undefined)).toBe(0);
    expect(computeCycloneLeanRad(45)).toBeCloseTo(tenDegRad * 0.5, 3);
    expect(computeCycloneLeanRad(-45)).toBeCloseTo(-tenDegRad * 0.5, 3);
    expect(computeCycloneLeanRad(500)).toBeCloseTo(tenDegRad, 3);
    expect(computeCycloneLeanRad(-500)).toBeCloseTo(-tenDegRad, 3);
  });

  it('scales armored car plowing sparks, tread dust, and ±1.2px vibration with pushedCount', () => {
    expect(CAR_BRAKE_SLAM_SCALE_Y).toBe(0.92);
    expect(CAR_PLOW_VIBRATION_PX).toBe(1.2);
    expect(CAR_RETREAT_FADE_SEC).toBe(0.45);

    const idle = computeCarPlowVfxParams(0);
    const light = computeCarPlowVfxParams(2);
    const heavy = computeCarPlowVfxParams(8);

    expect(idle.sparkCount).toBe(0);
    expect(light.sparkCount).toBeGreaterThan(idle.sparkCount);
    expect(heavy.sparkCount).toBeGreaterThanOrEqual(light.sparkCount);
    expect(heavy.dustScaleMult).toBeGreaterThan(light.dustScaleMult);
    expect(light.vibrationPx).toBe(1.2);
    expect(heavy.vibrationPx).toBe(1.2);
  });

  it('orients drone fuselage along movement tangent with banking and +42px shadow offset', () => {
    expect(DRONE_SHADOW_OFFSET_Y).toBe(42);

    const north = computeDroneOrientation(0, -260, -Math.PI / 2);
    expect(north.rotation).toBeCloseTo(0, 4);
    expect(north.bankScaleX).toBe(1);

    const east = computeDroneOrientation(260, 0, 0);
    expect(east.rotation).toBeCloseTo(Math.PI / 2, 4);
    expect(east.bankScaleX).toBeLessThan(1);

    const west = computeDroneOrientation(-260, 0, Math.PI);
    expect(west.rotation).toBeCloseTo(-Math.PI / 2, 4);
    expect(west.bankScaleX).toBeCloseTo(east.bankScaleX, 4);
  });
});

describe('Combined L1 budget guardrail (atlas + audio <= 1.65 MB, 0 KB atlas delta)', () => {
  it('verifies battle-atlas.webp <= 980 KB, L1 atlas <= 1.35 MB, and total L1 incl. audio <= 1.65 MB', () => {
    const atlasWebp = statSync(resolve(ROOT_DIR, 'public/assets/battle-atlas.webp')).size;
    const atlasJson = statSync(resolve(ROOT_DIR, 'public/assets/battle-atlas.json')).size;
    const bgCh1 = statSync(resolve(ROOT_DIR, 'public/assets/bg-ch1.webp')).size;
    const l1AtlasTotal = atlasWebp + atlasJson + bgCh1;

    let l1AudioTotal = 0;
    for (const sfxId of L1_SFX_IDS) {
      l1AudioTotal += statSync(resolve(ROOT_DIR, `public/audio/${sfxId}.mp3`)).size;
    }

    expect(atlasWebp).toBeLessThanOrEqual(ATLAS_WEBP_BUDGET_BYTES);
    expect(atlasWebp).toBeLessThanOrEqual(980 * 1024);
    expect(l1AtlasTotal).toBeLessThanOrEqual(L1_ATLAS_BUDGET_BYTES);
    expect(l1AtlasTotal + l1AudioTotal).toBeLessThanOrEqual(Math.floor(1.65 * 1024 * 1024));
  });
});
