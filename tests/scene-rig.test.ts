import { Container, Rectangle, Sprite, Texture } from 'pixi.js';
import { describe, expect, it } from 'vitest';
import type { BossId, CoreId, GunSkinId } from '../src/data';
import {
  BOSS_SLAM_DURATION_MS,
  BOSS_SLAM_STRIKE_MS,
  BOSS_SLAM_TELEGRAPH_MS,
  BossRig,
  CORE_PET_DEFAULT_POS,
  CORE_PET_SURGE_DURATION_MS,
  CORE_PET_SURGE_PEAK_SCALE,
  CorePetRig,
  DEFAULT_BONE_POSE,
  HERO_DEFAULT_POS,
  HERO_DEFAULT_SCALE,
  HERO_MAX_TORSO_AIM_RAD,
  HERO_MAX_WEAPON_AIM_RAD,
  HERO_RECOIL_KICK_MS,
  HERO_RECOIL_PX,
  HERO_RECOIL_TOTAL_MS,
  HeroRig,
  MERCENARY_SLOT_OFFSET,
  SkeletalRig,
  SpineAdapterRegistry,
  type AnimationClip,
  type CharacterRigHandle,
  type ExternalSpineAdapter,
  type SpineAssetDescriptor,
} from '../src/scene/rig';

function makeMockTexture(w = 128, h = 128): Texture {
  return new Texture({
    source: Texture.WHITE.source,
    frame: new Rectangle(0, 0, w, h),
  });
}

function createFullHeroTextures(): Record<string, Texture> {
  const skins: GunSkinId[] = [
    'standard_rifle',
    'twin_gatling',
    'pulse_carbine',
    'frostfire_twin',
  ];
  const map: Record<string, Texture> = {};
  for (const s of skins) {
    map[`hero_${s}`] = makeMockTexture(180, 180);
    map[`hero_${s}_legs`] = makeMockTexture(120, 72);
    map[`hero_${s}_upper`] = makeMockTexture(148, 112);
    map[`hero_${s}_gun`] = makeMockTexture(76, 118);
  }
  return map;
}

function createCorePetTextures(includeSplitFx = true): Record<string, Texture> {
  const map: Record<string, Texture> = {
    core_thermo: makeMockTexture(132, 132),
    core_cryo: makeMockTexture(132, 132),
    core_emp: makeMockTexture(132, 132),
    core_bastion: makeMockTexture(132, 132),
    fx_ring_shockwave: makeMockTexture(192, 192),
    fx_boss_shield: makeMockTexture(192, 192),
    fx_glow_soft: makeMockTexture(128, 128),
  };
  if (includeSplitFx) {
    map['fx_pet_ring'] = makeMockTexture(96, 96);
    map['fx_pet_buckler'] = makeMockTexture(64, 72);
  }
  return map;
}

describe('SkeletalRig — hierarchy, dual-track mixing, IK aim & lifecycle', () => {
  it('propagates parent-child transforms accurately (even with unsorted BoneDef order) and preserves shared textures on destroy()', () => {
    const sharedTex = makeMockTexture(64, 64);
    const rig = new SkeletalRig({
      id: 'hierarchy_test',
      // Deliberately provide child before parent to verify topological sorting
      bones: [
        { name: 'tip', parent: 'arm', basePose: { x: 0, y: -40, rotation: 0, scaleX: 1, scaleY: 1, alpha: 1 } },
        { name: 'arm', parent: 'root', basePose: { x: 10, y: -20, rotation: 0, scaleX: 1, scaleY: 1, alpha: 1 } },
        { name: 'root', parent: null, basePose: DEFAULT_BONE_POSE },
      ],
      slots: [
        { name: 'arm_slot', bone: 'arm', attachmentKey: 'arm_tex', zIndex: 10 },
      ],
      textures: { arm_tex: sharedTex },
    });

    rig.setPosition(100, 200);
    rig.setScale(0.5);
    rig.update(0);

    // At 0 rotation: arm = (100 + 5, 200 - 10) = (105, 190), tip = (105, 170)
    const tipRest = rig.getBoneLogicalPos('tip')!;
    expect(tipRest.x).toBeCloseTo(105, 5);
    expect(tipRest.y).toBeCloseTo(170, 5);

    // Rotate arm +90° (clockwise in Y-down canvas): local (0, -40) -> (+40, 0), scaled by 0.5 -> (+20, 0)
    rig.setBoneAimOffset('arm', Math.PI / 2, -Math.PI, Math.PI, 1);
    rig.update(16);

    const out = { x: 0, y: 0 };
    const tipRotated = rig.getBoneLogicalPos('tip', out)!;
    expect(tipRotated).toBe(out);
    expect(tipRotated.x).toBeCloseTo(125, 4);
    expect(tipRotated.y).toBeCloseTo(190, 4);
    expect(rig.getBoneLogicalRotation('tip')).toBeCloseTo(Math.PI / 2, 5);

    // Verify PixiJS scene graph mirrors hierarchy: root -> rootBone -> armBone -> tipBone
    const armBone = rig.getBone('arm')!;
    const tipBone = rig.getBone('tip')!;
    expect(tipBone.container.parent).toBe(armBone.container);

    // Destroying rig frees its own containers without destroying shared atlas textures
    rig.destroy();
    expect(sharedTex.destroyed).toBe(false);
  });

  it('blends track 0 looping clip with track 1 additive one-shot clip and smoothly eases out track 1 upon completion', () => {
    const idleClip: AnimationClip = {
      name: 'idle',
      durationMs: 1000,
      blendMode: 'replace',
      timelines: [
        {
          bone: 'body',
          keyframes: [
            { timeMs: 0, y: 0 },
            { timeMs: 500, y: -10 },
            { timeMs: 1000, y: 0 },
          ],
        },
      ],
    };

    const fireClip: AnimationClip = {
      name: 'fire',
      durationMs: 100,
      blendMode: 'additive',
      fadeOutMs: 80,
      timelines: [
        {
          bone: 'body',
          keyframes: [
            { timeMs: 0, y: 20, scaleX: 1.2 },
            { timeMs: 100, y: 20, scaleX: 1.2 },
          ],
        },
      ],
    };

    const rig = new SkeletalRig({
      id: 'mixer_test',
      bones: [
        { name: 'root', parent: null, basePose: DEFAULT_BONE_POSE },
        { name: 'body', parent: 'root', basePose: DEFAULT_BONE_POSE },
      ],
      slots: [],
      clips: [idleClip, fireClip],
    });

    rig.setAnimation(0, 'idle', true);
    rig.update(250); // idle y = -5
    expect(rig.getBone('body')!.currentPose.y).toBeCloseTo(-5, 3);

    // Trigger track 1 additive overlay with 80ms smooth ease-out mix-out
    rig.setAnimation(1, 'fire', false, 80);
    rig.update(50); // t0 = 300ms (idle y = -6), t1 = 50ms (weight = 1, +20)
    expect(rig.getTrackState(1).active).toBe(true);
    expect(rig.getTrackState(1).weight).toBeCloseTo(1, 5);
    expect(rig.getBone('body')!.currentPose.y).toBeCloseTo(14, 3);
    expect(rig.getBone('body')!.currentPose.scaleX).toBeCloseTo(1.2, 4);

    // Advance past clip end (100ms) into half of 80ms fade-out (total t1 = 140ms, u = 0.5 -> weight = 0.25)
    rig.update(90); // t0 = 390ms (idle y = -7.8), t1 = 140ms (over = 40ms)
    const fadingTrack = rig.getTrackState(1);
    expect(fadingTrack.active).toBe(true);
    expect(fadingTrack.fadingOut).toBe(true);
    expect(fadingTrack.weight).toBeCloseTo(0.25, 4);
    expect(rig.getBone('body')!.currentPose.y).toBeCloseTo(-7.8 + 20 * 0.25, 3);

    // Advance past end of fade-out (t1 >= 180ms): track 1 cleanly auto-deactivates, track 0 continues uninterrupted
    rig.update(60); // t0 = 450ms (idle y = -9)
    const finishedTrack = rig.getTrackState(1);
    expect(finishedTrack.active).toBe(false);
    expect(finishedTrack.weight).toBe(0);
    expect(finishedTrack.clipName).toBeNull();
    expect(rig.getTrackState(0).active).toBe(true);
    expect(rig.getBone('body')!.currentPose.y).toBeCloseTo(-9, 3);
    expect(rig.getBone('body')!.currentPose.scaleX).toBeCloseTo(1, 5);
  });

  it('supports smooth track 0 cross-fade and throws on cyclic bone graphs', () => {
    const rig = new SkeletalRig({
      id: 'xfade_test',
      bones: [{ name: 'body', parent: null, basePose: DEFAULT_BONE_POSE }],
      slots: [],
      clips: [
        {
          name: 'a',
          durationMs: 200,
          timelines: [{ bone: 'body', keyframes: [{ timeMs: 0, x: 0 }, { timeMs: 200, x: 0 }] }],
        },
        {
          name: 'b',
          durationMs: 200,
          timelines: [{ bone: 'body', keyframes: [{ timeMs: 0, x: 100 }, { timeMs: 200, x: 100 }] }],
        },
      ],
    });

    rig.setAnimation(0, 'a', true);
    rig.update(16);
    expect(rig.getBone('body')!.currentPose.x).toBeCloseTo(0, 4);

    rig.setAnimation(0, 'b', true, 100);
    rig.update(50); // easeOut(0.5) = 0.75
    expect(rig.getBone('body')!.currentPose.x).toBeCloseTo(75, 2);

    rig.update(60); // cross-fade complete
    expect(rig.getBone('body')!.currentPose.x).toBeCloseTo(100, 3);

    expect(
      () =>
        new SkeletalRig({
          bones: [
            { name: 'a', parent: 'b', basePose: DEFAULT_BONE_POSE },
            { name: 'b', parent: 'a', basePose: DEFAULT_BONE_POSE },
          ],
          slots: [],
        }),
    ).toThrow(/cyclic/i);
  });
});

describe('HeroRig — grounded legs, ±38° weapon tracking, linear recoil & hot skin swap', () => {
  it('keeps legs.rotation strictly 0 across all aim angles while clamping torso (±18°) and weapon_pivot (±38°)', () => {
    const hero = new HeroRig({
      textures: createFullHeroTextures(),
      skinId: 'standard_rifle',
    });

    expect(MERCENARY_SLOT_OFFSET).toEqual({ x: 82, y: -4 });
    expect(hero.root.x).toBe(HERO_DEFAULT_POS.x);
    expect(hero.root.y).toBe(HERO_DEFAULT_POS.y);
    expect(hero.root.scale.x).toBeCloseTo(HERO_DEFAULT_SCALE, 5);
    expect(hero.isMultiPart).toBe(true);

    // Extreme right aim (+80° off straight-up -π/2)
    hero.setAimAngle(-Math.PI / 2 + (80 * Math.PI) / 180);
    for (let i = 0; i < 60; i++) {
      hero.update(16);
      expect(hero.getBone('legs')!.currentPose.rotation).toBe(0);
      expect(hero.getBone('legs')!.container.rotation).toBe(0);
      expect(Math.abs(hero.getWeaponAimRad())).toBeLessThanOrEqual(HERO_MAX_WEAPON_AIM_RAD + 1e-6);
      expect(Math.abs(hero.getTorsoAimRad())).toBeLessThanOrEqual(HERO_MAX_TORSO_AIM_RAD + 1e-6);
    }

    expect(hero.getTorsoAimRad()).toBeCloseTo(HERO_MAX_TORSO_AIM_RAD, 3);
    expect(hero.getWeaponAimRad()).toBeCloseTo(HERO_MAX_WEAPON_AIM_RAD, 3);

    // Extreme left aim (-85° off straight-up -π/2)
    hero.setAimAngle(-Math.PI / 2 - (85 * Math.PI) / 180);
    for (let i = 0; i < 60; i++) {
      hero.update(16);
      expect(hero.getBone('legs')!.currentPose.rotation).toBe(0);
      expect(Math.abs(hero.getWeaponAimRad())).toBeLessThanOrEqual(HERO_MAX_WEAPON_AIM_RAD + 1e-6);
    }

    expect(hero.getTorsoAimRad()).toBeCloseTo(-HERO_MAX_TORSO_AIM_RAD, 3);
    expect(hero.getWeaponAimRad()).toBeCloseTo(-HERO_MAX_WEAPON_AIM_RAD, 3);

    // Moderate right aim (+20°): total weapon aims exact +20°, torso turns +9°
    const deg20 = (20 * Math.PI) / 180;
    hero.setAimAngle(-Math.PI / 2 + deg20, true);
    expect(hero.getBone('legs')!.currentPose.rotation).toBe(0);
    expect(hero.getTorsoAimRad()).toBeCloseTo(deg20 * 0.45, 4);
    expect(hero.getWeaponAimRad()).toBeCloseTo(deg20, 4);

    hero.destroy();
  });

  it('rotates muzzle & shell-eject logical coordinates in real time with aim angle and kicks -10px along barrel axis on fire', () => {
    const hero = new HeroRig({
      textures: createFullHeroTextures(),
      skinId: 'standard_rifle',
    });

    // Straight up aim (-π/2)
    hero.setAimAngle(-Math.PI / 2, true);
    const muzzleCenter = hero.getMuzzleLogicalPos();
    const muzzleWorld = hero.getMuzzleWorldPos();
    expect(muzzleWorld).toEqual(muzzleCenter);
    expect(muzzleCenter.y).toBeLessThan(HERO_DEFAULT_POS.y - 45);

    const shellCenter = hero.getShellEjectLogicalPos();
    expect(shellCenter.x).toBeGreaterThan(HERO_DEFAULT_POS.x + 10);

    // Aim right (+30°): muzzle moves significantly right (+X) and barrel vector rotates +30°
    const deg30 = (30 * Math.PI) / 180;
    hero.setAimAngle(-Math.PI / 2 + deg30, true);
    const muzzleRight = hero.getMuzzleLogicalPos();
    const pivotRight = hero.getBoneLogicalPos('weapon_pivot')!;
    expect(muzzleRight.x).toBeGreaterThan(muzzleCenter.x + 22);
    // Vector from weapon_pivot to muzzle aligns with target direction (-π/2 + 30°, within tiny +3px barrel offset)
    const barrelAngleRight = Math.atan2(
      muzzleRight.y - pivotRight.y,
      muzzleRight.x - pivotRight.x,
    );
    expect(barrelAngleRight).toBeCloseTo(-Math.PI / 2 + deg30, 1);

    // Aim left (-30°): muzzle moves significantly left (-X)
    hero.setAimAngle(-Math.PI / 2 - deg30, true);
    const muzzleLeft = hero.getMuzzleLogicalPos();
    expect(muzzleLeft.x).toBeLessThan(muzzleCenter.x - 22);

    // Reset to straight up and trigger fire: crisp 25ms kick (-10px along barrel -> gun local +10 Y) + 110ms elastic settle
    hero.setAimAngle(-Math.PI / 2, true);
    const preFireMuzzle = hero.getMuzzleLogicalPos();
    hero.triggerFire(false);
    hero.update(HERO_RECOIL_KICK_MS);

    const gunBoneAtPeak = hero.getBone('gun')!;
    expect(gunBoneAtPeak.currentPose.y).toBeCloseTo(HERO_RECOIL_PX, 3);
    expect(hero.getBone('legs')!.currentPose.rotation).toBe(0);

    // Muzzle moves downward (backward along upward barrel) during kickback
    const peakRecoilMuzzle = hero.getMuzzleLogicalPos();
    expect(peakRecoilMuzzle.y).toBeGreaterThan(preFireMuzzle.y + 5);

    // After 110ms recovery (total 135ms), recoil settles and track 1 deactivates
    hero.update(HERO_RECOIL_TOTAL_MS - HERO_RECOIL_KICK_MS + 5);
    expect(hero.skeletalRig.getTrackState(1).active).toBe(false);
    expect(hero.getBone('gun')!.currentPose.y).toBeCloseTo(0, 3);

    // Barrage fire variant kicks slightly harder while still keeping legs locked at 0
    hero.triggerFire(true);
    hero.update(HERO_RECOIL_KICK_MS);
    expect(hero.getBone('gun')!.currentPose.y).toBeCloseTo(HERO_RECOIL_PX * 1.15, 3);
    expect(hero.getBone('legs')!.currentPose.rotation).toBe(0);

    hero.destroy();
  });

  it('supports runtime setWeaponSkin hot-swap, Frostfire Twin alternating jitter, and graceful full-sprite fallback when any split part is missing', () => {
    const fullTextures = createFullHeroTextures();
    const hero = new HeroRig({
      textures: fullTextures,
      skinId: 'standard_rifle',
    });

    expect(hero.isMultiPart).toBe(true);
    expect(hero.getSlot('gun')!.sprite.texture).toBe(fullTextures['hero_standard_rifle_gun']);
    expect(hero.getSlot('fallback_full')!.sprite.visible).toBe(false);

    // Hot-swap to frostfire_twin
    hero.setWeaponSkin('frostfire_twin');
    expect(hero.weaponSkinId).toBe('frostfire_twin');
    expect(hero.isMultiPart).toBe(true);
    expect(hero.getSlot('legs')!.sprite.texture).toBe(fullTextures['hero_frostfire_twin_legs']);
    expect(hero.getSlot('torso')!.sprite.texture).toBe(fullTextures['hero_frostfire_twin_upper']);
    expect(hero.getSlot('gun')!.sprite.texture).toBe(fullTextures['hero_frostfire_twin_gun']);

    // Consecutive shots on frostfire_twin alternate left/right lateral recoil jitter
    hero.setAimAngle(-Math.PI / 2, true);
    hero.triggerFire();
    hero.update(16);
    const shot1GunX = hero.getBone('gun')!.currentPose.x;
    const shot1MuzzleX = hero.getMuzzleLogicalPos().x;

    hero.triggerFire();
    hero.update(16);
    const shot2GunX = hero.getBone('gun')!.currentPose.x;
    const shot2MuzzleX = hero.getMuzzleLogicalPos().x;
    expect(Math.sign(shot1GunX)).toBe(-Math.sign(shot2GunX));
    expect(shot1GunX).not.toBe(0);
    expect(shot1MuzzleX).not.toBeCloseTo(shot2MuzzleX, 1);

    // Apply full HeroLoadout (outfit + weapon skin + core pet + mercenary slot)
    hero.applyLoadout({
      outfitId: 'vanguard_arctic',
      weaponSkinId: 'pulse_carbine',
      corePetId: 'core_cryo',
      mercenaryIds: ['merc_medic'],
    });
    expect(hero.loadout).toEqual({
      outfitId: 'vanguard_arctic',
      weaponSkinId: 'pulse_carbine',
      corePetId: 'core_cryo',
      mercenaryIds: ['merc_medic'],
    });
    expect(hero.getSlot('gun')!.sprite.texture).toBe(fullTextures['hero_pulse_carbine_gun']);

    // Partial atlas (missing hero_twin_gatling_gun) must gracefully fall back to full hero_twin_gatling sprite
    const partialTextures: Record<string, Texture> = {
      hero_twin_gatling: makeMockTexture(180, 180),
      hero_twin_gatling_legs: makeMockTexture(120, 72),
      hero_twin_gatling_upper: makeMockTexture(148, 112),
      // intentionally omit hero_twin_gatling_gun
    };
    const fallbackHero = new HeroRig({
      textures: partialTextures,
      skinId: 'twin_gatling',
    });
    expect(fallbackHero.isMultiPart).toBe(false);
    expect(fallbackHero.getSlot('fallback_full')!.sprite.visible).toBe(true);
    expect(fallbackHero.getSlot('fallback_full')!.sprite.texture).toBe(
      partialTextures['hero_twin_gatling'],
    );
    expect(fallbackHero.getSlot('legs')!.sprite.visible).toBe(false);
    expect(fallbackHero.getSlot('gun')!.sprite.visible).toBe(false);

    hero.destroy();
    fallbackHero.destroy();
  });
});

describe('CorePetRig — figure-8 float, 4-core attachments & skill surge pulse decay', () => {
  it('mounts fx_pet_buckler on core_bastion and fx_pet_ring on elemental cores, tracing figure-8 hover over time', () => {
    const textures = createCorePetTextures(true);
    const pet = new CorePetRig({
      textures,
      coreId: 'core_bastion',
    });

    expect(pet.root.visible).toBe(true);
    expect(pet.getSlot('body')!.sprite.texture).toBe(textures['core_bastion']);
    expect(pet.getSlot('wing_l')!.sprite.texture).toBe(textures['fx_pet_buckler']);
    expect(pet.getSlot('wing_r')!.sprite.texture).toBe(textures['fx_pet_buckler']);

    // Switch to elemental core -> switches wings to fx_pet_ring
    const elementalCores: CoreId[] = ['core_thermo', 'core_cryo', 'core_emp'];
    for (const id of elementalCores) {
      pet.setCore(id);
      expect(pet.getSlot('body')!.sprite.texture).toBe(textures[id]);
      expect(pet.getSlot('wing_l')!.sprite.texture).toBe(textures['fx_pet_ring']);
      expect(pet.getSlot('wing_r')!.sprite.texture).toBe(textures['fx_pet_ring']);
    }

    // Verify figure-8 motion across samples (both X and Y displace around default position, orbit rotates)
    let minX = Number.POSITIVE_INFINITY;
    let maxX = Number.NEGATIVE_INFINITY;
    let minY = Number.POSITIVE_INFINITY;
    let maxY = Number.NEGATIVE_INFINITY;
    const startOrbitRot = pet.getBone('orbit_back')!.currentPose.rotation;

    for (let i = 0; i < 120; i++) {
      pet.update(25);
      const pos = pet.getLogicalPos();
      if (pos.x < minX) minX = pos.x;
      if (pos.x > maxX) maxX = pos.x;
      if (pos.y < minY) minY = pos.y;
      if (pos.y > maxY) maxY = pos.y;
    }

    expect(maxX - minX).toBeGreaterThan(8);
    expect(maxY - minY).toBeGreaterThan(7);
    expect((minX + maxX) * 0.5).toBeCloseTo(CORE_PET_DEFAULT_POS.x, 0);
    expect((minY + maxY) * 0.5).toBeCloseTo(CORE_PET_DEFAULT_POS.y, 0);
    expect(pet.getBone('orbit_back')!.currentPose.rotation).not.toBeCloseTo(startOrbitRot, 2);

    // Unequipping core hides pet cleanly
    pet.setCore(null);
    expect(pet.root.visible).toBe(false);
    expect(pet.coreId).toBeNull();

    pet.destroy();
  });

  it('pulses body forward with ~1.32x scale peak on triggerSkillSurge() and decays smoothly to rest', () => {
    const pet = new CorePetRig({
      textures: createCorePetTextures(false), // also exercises fallback FX resolution
      coreId: 'core_thermo',
    });

    const restPos = pet.getLogicalPos();
    pet.triggerSkillSurge(1);

    // Advance to peak surge (~130ms)
    pet.update(130);
    const bodyAtPeak = pet.getBone('body')!;
    const surgePos = pet.getLogicalPos();

    expect(pet.surgeFactor).toBeGreaterThan(0.9);
    expect(bodyAtPeak.currentPose.scaleX).toBeGreaterThanOrEqual(CORE_PET_SURGE_PEAK_SCALE - 0.04);
    expect(bodyAtPeak.currentPose.scaleY).toBeGreaterThanOrEqual(CORE_PET_SURGE_PEAK_SCALE - 0.04);
    // Forward lunge shifts Y upward (negative Y toward battlefield)
    expect(surgePos.y).toBeLessThan(restPos.y - 6);

    // Advance past total surge duration -> cleanly decays back to rest
    pet.update(CORE_PET_SURGE_DURATION_MS);
    const bodyAfter = pet.getBone('body')!;
    expect(pet.surgeFactor).toBe(0);
    expect(pet.skeletalRig.getTrackState(1).active).toBe(false);
    expect(bodyAfter.currentPose.scaleX).toBeLessThan(1.05);
    expect(bodyAfter.currentPose.scaleY).toBeLessThan(1.05);

    pet.destroy();
  });
});

describe('BossRig — stomp rhythm, half-HP enrage crimson tremor & telegraph-slam-rebound', () => {
  it('supports all 4 bosses, ramps crimson rage below 50% HP, and runs telegraph -> slam -> rebound with zero motion object reallocation', () => {
    const bossIds: BossId[] = [
      'boss_bulldozer',
      'boss_volt_queen',
      'boss_cryo_titan',
      'boss_meltdown',
    ];
    const rig = new BossRig({ bossId: bossIds[0] });
    const motionRef = rig.getMotion();

    // Calm full HP
    rig.setHpRatio(0.9);
    rig.update(120);
    expect(rig.getMotion()).toBe(motionRef); // pre-allocated single object
    expect(motionRef.isEnraged).toBe(false);
    expect(motionRef.enrageGlowAlpha).toBe(0);
    expect(motionRef.tint).toBe(0xffffff);

    // Drop below 50% HP -> enraged tremor + crimson glow
    rig.setHpRatio(0.42);
    for (let i = 0; i < 20; i++) {
      rig.update(16);
    }
    expect(motionRef.isEnraged).toBe(true);
    expect(motionRef.enrageBlend).toBeGreaterThan(0.95);
    expect(motionRef.enrageGlowAlpha).toBeGreaterThan(0.2);
    expect(motionRef.tint).not.toBe(0xffffff);

    // Verify applyToVisual helper works cleanly on a Pixi Sprite
    const mockBody = new Sprite(Texture.WHITE);
    const mockGlow = new Sprite(Texture.WHITE);
    rig.applyToVisual(mockBody, 1, 1, 270, 300, mockGlow);
    expect(mockGlow.visible).toBe(true);
    expect(mockGlow.alpha).toBeCloseTo(motionRef.enrageGlowAlpha, 5);

    // Reset to calm state and verify hit flinch & slam phases: telegraph crouch -> slam strike -> rebound -> idle
    rig.reset('boss_bulldozer');
    expect(rig.getMotion().isEnraged).toBe(false);

    rig.triggerHit();
    rig.update(45);
    expect(rig.skeletalRig.getTrackState(1).clipName).toBe('hit');
    expect(rig.getMotion().scaleX).toBeGreaterThan(1.05);

    rig.triggerSlam();
    // triggerHit must not interrupt an active slam attack
    rig.triggerHit();
    expect(rig.skeletalRig.getTrackState(1).clipName).toBe('slam');

    rig.update(BOSS_SLAM_TELEGRAPH_MS - 10);
    expect(rig.getMotion().isSlamming).toBe(true);
    expect(rig.getMotion().phase).toBe('telegraph');
    expect(rig.getMotion().scaleY).toBeLessThan(0.9); // visibly crouched down

    rig.update(BOSS_SLAM_STRIKE_MS - (BOSS_SLAM_TELEGRAPH_MS - 10) - 5);
    expect(rig.getMotion().phase).toBe('slam');

    rig.update(80);
    expect(rig.getMotion().phase).toBe('rebound');

    rig.update(BOSS_SLAM_DURATION_MS);
    expect(rig.getMotion().isSlamming).toBe(false);
    expect(rig.getMotion().phase).toBe('idle');

    // Cycle remaining boss archetypes cleanly
    for (const id of bossIds) {
      rig.reset(id);
      rig.update(200);
      expect(rig.bossId).toBe(id);
    }

    rig.destroy();
  });
});

describe('SpineAdapterRegistry — pluggable Spine 4.3 seam (zero runtime dependency)', () => {
  it('returns null by default and cleanly delegates to a registered external Spine 4.3 adapter', () => {
    const registry = new SpineAdapterRegistry();
    const desc: SpineAssetDescriptor = {
      characterId: 'hero',
      spineVersion: '4.3',
      skeletonUrl: '/assets/spine/hero.skel',
      atlasUrl: '/assets/spine/hero.atlas',
      initialSkin: 'standard_rifle',
    };

    expect(registry.list()).toHaveLength(0);
    expect(registry.resolve('hero', desc)).toBeNull();
    expect(registry.tryCreateRig(desc)).toBeNull();

    const mockAdapter: ExternalSpineAdapter = {
      name: 'pixi-spine-4.3',
      runtimeVersion: '4.3',
      supports: (characterId) => characterId === 'hero',
      createRig: (d): CharacterRigHandle => {
        const root = new Container();
        return {
          id: d.characterId,
          backend: 'spine',
          root,
          setAnimation: () => {},
          update: () => {},
          destroy: () => root.destroy({ children: true }),
        };
      },
    };

    registry.register(mockAdapter);
    expect(registry.list()).toHaveLength(1);
    expect(registry.get('pixi-spine-4.3')).toBe(mockAdapter);

    const handle = registry.tryCreateRig(desc);
    expect(handle).not.toBeNull();
    expect(handle!.backend).toBe('spine');
    expect(handle!.id).toBe('hero');
    handle!.destroy();

    expect(registry.unregister('pixi-spine-4.3')).toBe(true);
    expect(registry.tryCreateRig(desc)).toBeNull();
  });
});
