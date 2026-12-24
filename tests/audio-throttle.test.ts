import { existsSync, readFileSync, statSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  AudioManager,
  L1_SFX_IDS,
  MAX_SAME_SFX_PER_FRAME,
  PITCH_JITTER_MAX,
  PITCH_JITTER_MIN,
  getAudioManager,
  selectThrottledSounds,
} from '../src/audio';
import type { BattleEvent } from '../src/engine/types';

const ROOT_DIR = resolve(__dirname, '..');
const MANIFEST_PATH = resolve(ROOT_DIR, 'scripts/data/audio-sources.json');

interface AudioManifestTrack {
  id: string;
  file: string;
  tier: 'L1' | 'L2';
  category: 'sfx' | 'bgm';
  source: string;
  license: string;
  targetLufs: number;
  measuredLufs?: number | null;
  truePeakDbtp: number;
  measuredTruePeakDbtp?: number;
  lra: number;
  bitrateKbps?: number;
  channels?: 1 | 2;
  durationSec: number;
  bytes: number;
}

interface AudioManifest {
  source: string;
  budgets?: {
    l1SfxTargetMaxBytes?: number;
    l1SfxMaxBytes: number;
    l1SfxActualBytes: number;
    l2BgmMaxSingleBytes: number;
  };
  tracks: AudioManifestTrack[];
}

describe('Audio assets manifest & budget contracts', () => {
  it('registers all 16 L1 SFX and 2 L2 BGM tracks with provenance and loudness metadata', () => {
    expect(existsSync(MANIFEST_PATH)).toBe(true);
    const manifest = JSON.parse(readFileSync(MANIFEST_PATH, 'utf8')) as AudioManifest;
    expect(manifest.source).toBe('procedural-deadfire-v2');

    const byId = new Map(manifest.tracks.map((t) => [t.id, t]));
    for (const sfxId of L1_SFX_IDS) {
      const entry = byId.get(sfxId);
      expect(entry, `Missing L1 SFX manifest entry: ${sfxId}`).toBeDefined();
      expect(entry!.tier).toBe('L1');
      expect(entry!.category).toBe('sfx');
      expect(entry!.source).toBe('procedural-deadfire-v2');
      expect(entry!.license.length).toBeGreaterThan(0);
      expect([-14, -11]).toContain(entry!.targetLufs);
      expect(entry!.truePeakDbtp).toBeLessThanOrEqual(-1.0);
      if (typeof entry!.measuredTruePeakDbtp === 'number') {
        expect(entry!.measuredTruePeakDbtp).toBeLessThanOrEqual(-1.0);
      }
    }

    for (const bgmId of ['bgm_lobby', 'bgm_battle']) {
      const entry = byId.get(bgmId);
      expect(entry, `Missing L2 BGM manifest entry: ${bgmId}`).toBeDefined();
      expect(entry!.tier).toBe('L2');
      expect(entry!.category).toBe('bgm');
      expect(entry!.targetLufs).toBe(-18);
      expect(entry!.truePeakDbtp).toBeLessThanOrEqual(-1.0);
      if (typeof entry!.measuredTruePeakDbtp === 'number') {
        expect(entry!.measuredTruePeakDbtp).toBeLessThanOrEqual(-1.0);
      }
      expect(entry!.durationSec).toBeGreaterThanOrEqual(10);
      expect(entry!.durationSec).toBeLessThanOrEqual(16);
    }
  });

  it('keeps all L1 SFX files present on disk with total size <= 180 KB target (hard <= 200 KB) and each BGM <= 180 KB', () => {
    const manifest = JSON.parse(readFileSync(MANIFEST_PATH, 'utf8')) as AudioManifest;
    let l1TotalBytes = 0;

    for (const track of manifest.tracks) {
      const absPath = resolve(ROOT_DIR, track.file);
      expect(existsSync(absPath), `Missing audio file: ${track.file}`).toBe(true);
      const actualBytes = statSync(absPath).size;
      expect(actualBytes).toBeGreaterThan(0);
      expect(actualBytes).toBe(track.bytes);

      if (track.tier === 'L1') {
        l1TotalBytes += actualBytes;
      } else {
        expect(actualBytes).toBeLessThanOrEqual(180 * 1024);
      }
    }

    expect(l1TotalBytes).toBeLessThanOrEqual(180 * 1024);
    expect(l1TotalBytes).toBeLessThanOrEqual(200 * 1024);
    if (manifest.budgets) {
      expect(manifest.budgets.l1SfxActualBytes).toBe(l1TotalBytes);
    }
  });
});

describe('selectThrottledSounds per-frame concurrency & pitch jitter', () => {
  it('caps identical SFX to at most 3 plays per rendered frame', () => {
    const events: BattleEvent[] = [];
    for (let i = 0; i < 20; i++) {
      events.push({
        type: 'gun_fire',
        x: 270,
        y: 818,
        angle: -Math.PI / 2,
        element: 'physical',
        skinId: 'standard_rifle',
      });
    }
    for (let i = 0; i < 15; i++) {
      events.push({
        type: 'enemy_hit',
        enemyId: i + 1,
        x: 200,
        y: 400,
        amount: 50,
        element: 'physical',
        crit: false,
        source: 'gun',
      });
    }
    for (let i = 0; i < 10; i++) {
      events.push({
        type: 'explosion',
        x: 240,
        y: 350,
        radius: 75,
        element: 'fire',
      });
    }

    const cmds = selectThrottledSounds(events, () => 0.5);
    const counts = new Map<string, number>();
    for (const cmd of cmds) {
      counts.set(cmd.sfx, (counts.get(cmd.sfx) ?? 0) + 1);
    }

    expect(counts.get('gun_fire')).toBe(MAX_SAME_SFX_PER_FRAME);
    expect(counts.get('hit_soft')).toBe(MAX_SAME_SFX_PER_FRAME);
    expect(counts.get('fire_boom')).toBe(MAX_SAME_SFX_PER_FRAME);
    expect(cmds).toHaveLength(9);
  });

  it('enforces ±6% pitch jitter boundaries (0.94..1.06)', () => {
    const singleEvent: BattleEvent[] = [
      {
        type: 'gun_fire',
        x: 270,
        y: 818,
        angle: 0,
        element: 'fire',
        skinId: 'twin_gatling',
      },
    ];

    const atMin = selectThrottledSounds(singleEvent, () => 0);
    const atMid = selectThrottledSounds(singleEvent, () => 0.5);
    const atMax = selectThrottledSounds(singleEvent, () => 1);
    const outOfRangeLow = selectThrottledSounds(singleEvent, () => -5);
    const outOfRangeHigh = selectThrottledSounds(singleEvent, () => 99);

    expect(atMin[0].rate).toBe(PITCH_JITTER_MIN);
    expect(atMid[0].rate).toBe(1.0);
    expect(atMax[0].rate).toBe(PITCH_JITTER_MAX);
    expect(outOfRangeLow[0].rate).toBe(0.94);
    expect(outOfRangeHigh[0].rate).toBe(1.06);

    // Verify pseudo-random sweep stays strictly within [0.94, 1.06]
    let seed = 1337;
    const rng = () => {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      return seed / 4294967296;
    };
    for (let i = 0; i < 100; i++) {
      const [cmd] = selectThrottledSounds(singleEvent, rng);
      expect(cmd.rate).toBeGreaterThanOrEqual(0.94);
      expect(cmd.rate).toBeLessThanOrEqual(1.06);
    }
  });

  it('maps distinct combat events cleanly and suppresses noisy DoT/immune ticks', () => {
    const events: BattleEvent[] = [
      {
        type: 'enemy_hit',
        enemyId: 1,
        x: 100,
        y: 200,
        amount: 20,
        element: 'fire',
        crit: false,
        dot: true,
        source: 'burn',
      },
      {
        type: 'enemy_hit',
        enemyId: 2,
        x: 120,
        y: 220,
        amount: 0,
        element: 'ice',
        crit: false,
        immune: true,
        source: 'dry_ice',
      },
      {
        type: 'enemy_hit',
        enemyId: 3,
        x: 140,
        y: 240,
        amount: 420,
        element: 'electric',
        crit: true,
        source: 'emp_strike',
      },
      {
        type: 'enemy_killed',
        enemyId: 4,
        kind: 'walker',
        x: 150,
        y: 250,
        element: 'ice',
        wasFrozen: true,
        isBoss: false,
      },
      { type: 'boss_spawn', bossId: 'boss_bulldozer', name: '钢铁推土巨兽' },
      { type: 'synergy_unlocked', synergyId: 'syn_spread_fire', title: '传火子弹' },
      { type: 'emergency_pulse', wallHpRestored: 500 },
      { type: 'level_up', level: 4 },
    ];

    const cmds = selectThrottledSounds(events, () => 0.5);
    expect(cmds.map((c) => c.sfx)).toEqual([
      'hit_crit',
      'ice_crack',
      'boss_alarm',
      'synergy_burst',
      'emergency_pulse',
      'level_up',
    ]);
  });
});

describe('AudioManager headless/test fallback safety', () => {
  it('operates cleanly without browser audio hardware and tracks mute state', () => {
    const mgr = new AudioManager();
    expect(mgr.isMuted()).toBe(false);

    expect(() => {
      mgr.unlock();
      mgr.playBgm('lobby');
      mgr.playBgm('battle');
      mgr.playUi('click');
      mgr.playUi('upgrade');
      mgr.playUi('chest_open');
      mgr.playUi('chest_gold');
      mgr.playUi('chest_red');
      mgr.playUi('wash');
      mgr.consumeEvents([
        { type: 'level_up', level: 2 },
        { type: 'boss_spawn', bossId: 'boss_meltdown', name: '熔核终结者' },
      ]);
      mgr.setPaused(true);
      mgr.setPaused(false);
      mgr.setMuted(true);
      expect(mgr.isMuted()).toBe(true);
      mgr.setMuted(false);
      expect(mgr.isMuted()).toBe(false);
      mgr.playBgm(null);
    }).not.toThrow();

    expect(getAudioManager()).toBeInstanceOf(AudioManager);
  });
});
