import { createHash } from 'node:crypto';
import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  ALL_REQUIRED_ATLAS_FRAMES,
  ARC_FRAMES,
  BOSS_IDS,
  CORE_PET_IDS,
  DamageTextAggregator,
  GUN_SKIN_IDS,
  HERO_SKIN_FRAMES,
  L1_ATLAS_BUDGET_BYTES,
  MONSTER_IDS,
  PORTRAIT_IDS,
  WALL_STATE_FRAMES,
  formatDamageNumber,
  type EnemyHitEvent,
} from '../src/scene';
import { ASSET_VERSION } from '../src/scene/assetVersion';
import {
  ATLAS_FRAME_ALIASES,
  ATLAS_JSON_URL,
  ATLAS_WEBP_BUDGET_BYTES,
  BLIZZARD_VORTEX_FRAMES,
  CYCLONE_FRAMES,
  EMP_PILLAR_FRAMES,
  EXPLOSION_FLIPBOOK_FRAMES,
  FIRE_TORNADO_FRAMES,
  HERO_BANNER_URL,
  HERO_PART_FRAMES,
  ICE_BURST_FRAMES,
  PET_PART_FRAMES,
  SKILL_ICON_IDS,
  chapterBgUrl,
  portraitUrl,
  skillIconUrl,
} from '../src/scene/atlasManifest';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ASSETS_DIR = path.resolve(__dirname, '..', 'public', 'assets');

interface AtlasFrameEntry {
  frame: { x: number; y: number; w: number; h: number };
  sourceSize: { w: number; h: number };
  anchor?: { x: number; y: number };
}

interface AtlasJson {
  frames: Record<string, AtlasFrameEntry>;
  animations: Record<string, string[]>;
  meta: {
    image: string;
    format: string;
    size: { w: number; h: number };
    scale: number;
  };
}

function isValidWebpHeader(buf: Buffer): boolean {
  return (
    buf.length >= 16 &&
    buf.toString('ascii', 0, 4) === 'RIFF' &&
    buf.toString('ascii', 8, 12) === 'WEBP'
  );
}

describe('Battle Atlas & Chapter Backgrounds', () => {
  it('contains all required frames, multi-frame VFX flipbooks (8x exp, 6x tornadoes, 4x EMP, 4x ice burst), 3-part hero splits, pet rig parts, content-hash cache-busting, 72-92% occupancy, and non-overlapping rects', async () => {
    const raw = await readFile(path.join(ASSETS_DIR, 'battle-atlas.json'), 'utf8');
    const atlas = JSON.parse(raw) as AtlasJson;
    const atlasWebpBuf = await readFile(path.join(ASSETS_DIR, 'battle-atlas.webp'));
    const expectedHash = createHash('sha256').update(atlasWebpBuf).digest('hex').slice(0, 8);

    expect(ASSET_VERSION).toMatch(/^[0-9a-f]{8}$/);
    expect(ASSET_VERSION).toBe(expectedHash);
    expect(atlas.meta.image).toBe(`battle-atlas.webp?v=${ASSET_VERSION}`);
    expect(atlas.meta.size).toEqual({ w: 2048, h: 2048 });
    expect(ATLAS_JSON_URL).toBe(`/assets/battle-atlas.json?v=${ASSET_VERSION}`);
    expect(HERO_BANNER_URL).toBe(`/assets/hero-banner.webp?v=${ASSET_VERSION}`);
    expect(chapterBgUrl(1)).toBe(`/assets/bg-ch1.webp?v=${ASSET_VERSION}`);
    expect(portraitUrl('hero_standard_rifle')).toBe(
      `/assets/portraits/hero_standard_rifle.webp?v=${ASSET_VERSION}`,
    );
    expect(skillIconUrl('thermobaric')).toBe(
      `/assets/icons/skill_thermobaric.webp?v=${ASSET_VERSION}`,
    );

    // Check every required frame exists and fits inside 2048x2048
    for (const frameName of ALL_REQUIRED_ATLAS_FRAMES) {
      const entry = atlas.frames[frameName];
      expect(entry, `missing atlas frame: ${frameName}`).toBeDefined();
      expect(entry!.frame.x).toBeGreaterThanOrEqual(0);
      expect(entry!.frame.y).toBeGreaterThanOrEqual(0);
      expect(entry!.frame.w).toBeGreaterThan(0);
      expect(entry!.frame.h).toBeGreaterThan(0);
      expect(entry!.frame.x + entry!.frame.w).toBeLessThanOrEqual(2048);
      expect(entry!.frame.y + entry!.frame.h).toBeLessThanOrEqual(2048);
    }

    // Verify core roster & manifest sequence lengths
    expect(MONSTER_IDS).toHaveLength(10);
    expect(BOSS_IDS).toHaveLength(4);
    expect(GUN_SKIN_IDS).toHaveLength(4);
    expect(HERO_SKIN_FRAMES).toHaveLength(4);
    expect(CORE_PET_IDS).toHaveLength(4);
    expect(ARC_FRAMES).toHaveLength(3);
    expect(WALL_STATE_FRAMES).toHaveLength(3);

    expect(EXPLOSION_FLIPBOOK_FRAMES).toEqual([
      'fx_exp_0',
      'fx_exp_1',
      'fx_exp_2',
      'fx_exp_3',
      'fx_exp_4',
      'fx_exp_5',
      'fx_exp_6',
      'fx_exp_7',
    ]);
    expect(EMP_PILLAR_FRAMES).toEqual([
      'fx_emp_pillar_0',
      'fx_emp_pillar_1',
      'fx_emp_pillar_2',
      'fx_emp_pillar_3',
    ]);
    expect(ICE_BURST_FRAMES).toEqual([
      'fx_ice_burst_0',
      'fx_ice_burst_1',
      'fx_ice_burst_2',
      'fx_ice_burst_3',
    ]);
    expect(CYCLONE_FRAMES).toEqual([
      'haz_cyclone_0',
      'haz_cyclone_1',
      'haz_cyclone_2',
      'haz_cyclone_3',
      'haz_cyclone_4',
      'haz_cyclone_5',
    ]);
    expect(FIRE_TORNADO_FRAMES).toEqual([
      'haz_fire_tornado_0',
      'haz_fire_tornado_1',
      'haz_fire_tornado_2',
      'haz_fire_tornado_3',
      'haz_fire_tornado_4',
      'haz_fire_tornado_5',
    ]);
    expect(BLIZZARD_VORTEX_FRAMES).toEqual([
      'haz_blizzard_vortex_0',
      'haz_blizzard_vortex_1',
      'haz_blizzard_vortex_2',
      'haz_blizzard_vortex_3',
      'haz_blizzard_vortex_4',
      'haz_blizzard_vortex_5',
    ]);

    // Verify upgraded multi-frame VFX dimensions & anchors
    for (const name of EXPLOSION_FLIPBOOK_FRAMES) {
      expect(atlas.frames[name]?.sourceSize).toEqual({ w: 160, h: 160 });
      expect(atlas.frames[name]?.anchor).toEqual({ x: 0.5, y: 0.5 });
    }
    for (const name of [...CYCLONE_FRAMES, ...FIRE_TORNADO_FRAMES, ...BLIZZARD_VORTEX_FRAMES]) {
      expect(atlas.frames[name]?.sourceSize).toEqual({ w: 168, h: 192 });
      expect(atlas.frames[name]?.anchor).toEqual({ x: 0.5, y: 0.86 });
    }
    for (const name of EMP_PILLAR_FRAMES) {
      expect(atlas.frames[name]?.sourceSize).toEqual({ w: 112, h: 320 });
      expect(atlas.frames[name]?.anchor).toEqual({ x: 0.5, y: 0.91 });
    }
    for (const name of ICE_BURST_FRAMES) {
      expect(atlas.frames[name]?.sourceSize).toEqual({ w: 144, h: 144 });
      expect(atlas.frames[name]?.anchor).toEqual({ x: 0.5, y: 0.5 });
    }

    // Verify 4 skins x 3-part modular hero splits & pet rig ornaments
    for (const skin of GUN_SKIN_IDS) {
      const parts = HERO_PART_FRAMES[skin];
      expect(atlas.frames[parts.legs]?.sourceSize).toEqual({ w: 128, h: 80 });
      expect(atlas.frames[parts.legs]?.anchor).toEqual({ x: 0.5, y: 0.15 });
      expect(atlas.frames[parts.upper]?.sourceSize).toEqual({ w: 136, h: 124 });
      expect(atlas.frames[parts.upper]?.anchor).toEqual({ x: 0.5, y: 0.7 });
      expect(atlas.frames[parts.gun]?.sourceSize).toEqual({ w: 96, h: 132 });
      expect(atlas.frames[parts.gun]?.anchor).toEqual({ x: 0.42, y: 0.68 });
    }
    expect(atlas.frames[PET_PART_FRAMES.ring]?.sourceSize).toEqual({ w: 96, h: 96 });
    expect(atlas.frames[PET_PART_FRAMES.buckler]?.sourceSize).toEqual({ w: 40, h: 52 });

    // Verify legacy aliases share exact frame rects cleanly
    for (const [alias, target] of Object.entries(ATLAS_FRAME_ALIASES)) {
      expect(atlas.frames[alias], `missing legacy alias ${alias}`).toBeDefined();
      expect(atlas.frames[alias]!.frame).toEqual(atlas.frames[target]!.frame);
    }

    expect(atlas.frames['fx_glow_soft']).toBeDefined();
    expect(atlas.frames['fx_decal_scorch']).toBeDefined();
    expect(atlas.frames['fx_decal_frost']).toBeDefined();
    expect(atlas.frames['fx_shell_casing']).toBeDefined();
    expect(atlas.frames['proj_dry_ice']?.sourceSize).toEqual({ w: 56, h: 116 });
    expect(atlas.frames['proj_thermobaric']?.sourceSize).toEqual({ w: 56, h: 116 });
    for (const bullet of [
      'proj_bullet_physical',
      'proj_bullet_fire',
      'proj_bullet_ice',
      'proj_bullet_electric',
      'proj_bullet_gatling',
      'proj_bullet_pulse',
      'proj_bullet_frostfire',
      'proj_bullet_split',
    ]) {
      expect(atlas.frames[bullet]?.sourceSize).toEqual({ w: 22, h: 92 });
    }

    // Verify animations table for all 10 monsters, 4 bosses, and upgraded VFX flipbooks
    for (const id of [...MONSTER_IDS, ...BOSS_IDS]) {
      expect(atlas.animations[id], `missing animation group ${id}`).toEqual([
        `${id}_0`,
        `${id}_1`,
        `${id}_2`,
        `${id}_3`,
      ]);
    }
    expect(atlas.animations['lava_orb']).toEqual(['lava_orb_0', 'lava_orb_1']);
    expect(atlas.animations['arc']).toEqual(['arc_0', 'arc_1', 'arc_2']);
    expect(atlas.animations['fx_exp']).toEqual([...EXPLOSION_FLIPBOOK_FRAMES]);
    expect(atlas.animations['fx_emp_pillar']).toEqual([...EMP_PILLAR_FRAMES]);
    expect(atlas.animations['fx_ice_burst']).toEqual([...ICE_BURST_FRAMES]);
    expect(atlas.animations['haz_cyclone']).toEqual([...CYCLONE_FRAMES]);
    expect(atlas.animations['haz_fire_tornado']).toEqual([...FIRE_TORNADO_FRAMES]);
    expect(atlas.animations['haz_blizzard_vortex']).toEqual([...BLIZZARD_VORTEX_FRAMES]);

    // Verify no unique packed rects overlap & packing area stays within 72%..92%
    const aliasSet = new Set(Object.keys(ATLAS_FRAME_ALIASES));
    const uniqueRects = Object.entries(atlas.frames)
      .filter(([name]) => !aliasSet.has(name))
      .map(([name, e]) => ({ name, ...e.frame }));

    let totalArea = 0;
    for (let i = 0; i < uniqueRects.length; i++) {
      const a = uniqueRects[i]!;
      totalArea += a.w * a.h;
      for (let j = i + 1; j < uniqueRects.length; j++) {
        const b = uniqueRects[j]!;
        const overlap =
          a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;
        expect(overlap, `overlapping atlas frames: ${a.name} & ${b.name}`).toBe(false);
      }
    }
    const occupancy = totalArea / (2048 * 2048);
    expect(occupancy).toBeGreaterThanOrEqual(0.72);
    expect(occupancy).toBeLessThanOrEqual(0.92);
  });

  it('has valid WebP images for atlas, 4 chapters, hero-banner, 8 L2 portraits, and 8 L2 skill icons, respecting battle-atlas.webp <= 980 KB and L1 <= 1.35 MB', async () => {
    const webpFiles = [
      'battle-atlas.webp',
      'bg-ch1.webp',
      'bg-ch2.webp',
      'bg-ch3.webp',
      'bg-ch4.webp',
      'hero-banner.webp',
    ];
    for (const f of webpFiles) {
      const buf = await readFile(path.join(ASSETS_DIR, f));
      expect(isValidWebpHeader(buf), `${f} must have a valid RIFF/WEBP header`).toBe(true);
      expect(buf.byteLength).toBeGreaterThan(1024);
    }

    for (const id of PORTRAIT_IDS) {
      const buf = await readFile(path.join(ASSETS_DIR, 'portraits', `${id}.webp`));
      expect(isValidWebpHeader(buf), `portraits/${id}.webp must be valid WebP`).toBe(true);
      expect(buf.byteLength).toBeGreaterThan(1024);
    }

    expect(SKILL_ICON_IDS).toHaveLength(8);
    for (const id of SKILL_ICON_IDS) {
      const buf = await readFile(path.join(ASSETS_DIR, 'icons', `skill_${id}.webp`));
      expect(isValidWebpHeader(buf), `icons/skill_${id}.webp must be valid WebP`).toBe(true);
      expect(buf.byteLength).toBeGreaterThan(1024);
      expect(buf.byteLength).toBeLessThanOrEqual(20 * 1024);
    }

    const atlasWebpSize = (await stat(path.join(ASSETS_DIR, 'battle-atlas.webp'))).size;
    const atlasJsonSize = (await stat(path.join(ASSETS_DIR, 'battle-atlas.json'))).size;
    const bgCh1Size = (await stat(path.join(ASSETS_DIR, 'bg-ch1.webp'))).size;
    const l1Total = atlasWebpSize + atlasJsonSize + bgCh1Size;

    expect(atlasWebpSize).toBeLessThanOrEqual(ATLAS_WEBP_BUDGET_BYTES);
    expect(atlasWebpSize).toBeLessThanOrEqual(980 * 1024);
    expect(l1Total).toBeLessThanOrEqual(L1_ATLAS_BUDGET_BYTES);
    expect(l1Total).toBeLessThanOrEqual(Math.floor(1.35 * 1024 * 1024));
  });
});

describe('DamageTextAggregator (150ms DoT window)', () => {
  function hit(overrides: Partial<EnemyHitEvent> = {}): EnemyHitEvent {
    return {
      type: 'enemy_hit',
      enemyId: 1,
      x: 200,
      y: 350,
      amount: 120,
      element: 'physical',
      crit: false,
      source: 'gun',
      ...overrides,
    };
  }

  it('formats damage numbers cleanly across units', () => {
    expect(formatDamageNumber(42)).toBe('42');
    expect(formatDamageNumber(9999)).toBe('9999');
    expect(formatDamageNumber(12_500)).toBe('12.5K');
    expect(formatDamageNumber(20_000)).toBe('20K');
    expect(formatDamageNumber(1_250_000)).toBe('1.25M');
  });

  it('emits direct hits, crits, executes, teleports, blocks, and immunes immediately', () => {
    const agg = new DamageTextAggregator(150);

    const normal = agg.push(hit({ amount: 85 }), 100);
    expect(normal).toMatchObject({ kind: 'normal', text: '85', amount: 85, dot: false });

    const crit = agg.push(hit({ amount: 240, crit: true, element: 'fire' }), 110);
    expect(crit).toMatchObject({ kind: 'crit', text: '240!', crit: true });

    const exec = agg.push(hit({ amount: 5000, execute: true }), 120);
    expect(exec).toMatchObject({ kind: 'execute', text: '秒杀 5000' });

    const tele = agg.push(hit({ amount: 0, teleport: true }), 130);
    expect(tele).toMatchObject({ kind: 'teleport', text: '传送!' });

    const blocked = agg.push(hit({ amount: 0, blocked: true }), 140);
    expect(blocked).toMatchObject({ kind: 'blocked', text: '格挡' });

    const immune = agg.push(hit({ amount: 0, immune: true }), 150);
    expect(immune).toMatchObject({ kind: 'immune', text: '免疫' });

    expect(agg.pendingCount).toBe(0);
  });

  it('aggregates DoT hits by enemyId + element inside 150ms and flushes when due', () => {
    const agg = new DamageTextAggregator(150);

    expect(agg.push(hit({ enemyId: 7, element: 'fire', dot: true, amount: 50, y: 300 }), 1000)).toBeNull();
    expect(agg.push(hit({ enemyId: 7, element: 'fire', dot: true, amount: 60, y: 310 }), 1060)).toBeNull();
    expect(
      agg.push(hit({ enemyId: 7, element: 'fire', dot: true, amount: 70, y: 320, crit: true }), 1120),
    ).toBeNull();

    expect(agg.push(hit({ enemyId: 7, element: 'energy', dot: true, amount: 90 }), 1080)).toBeNull();
    expect(agg.push(hit({ enemyId: 8, element: 'fire', dot: true, amount: 40 }), 1100)).toBeNull();

    expect(agg.pendingCount).toBe(3);
    expect(agg.flushDue(1140)).toHaveLength(0);

    const due1 = agg.flushDue(1150);
    expect(due1).toHaveLength(1);
    expect(due1[0]).toMatchObject({
      enemyId: 7,
      element: 'fire',
      kind: 'crit',
      amount: 180,
      text: '180!',
      y: 320,
      hitCount: 3,
      dot: true,
    });
    expect(agg.pendingCount).toBe(2);

    const flushed7 = agg.flushEnemy(7);
    expect(flushed7).toHaveLength(1);
    expect(flushed7[0]).toMatchObject({ enemyId: 7, element: 'energy', kind: 'energy', amount: 90 });
    expect(agg.pendingCount).toBe(1);

    const rolled = agg.push(hit({ enemyId: 8, element: 'fire', dot: true, amount: 55 }), 1260);
    expect(rolled).toMatchObject({ enemyId: 8, element: 'fire', kind: 'fire', amount: 40 });
    expect(agg.pendingCount).toBe(1);

    const rest = agg.flushAll();
    expect(rest).toHaveLength(1);
    expect(rest[0]).toMatchObject({ enemyId: 8, amount: 55 });
  });
});
