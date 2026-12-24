import { existsSync, readFileSync, statSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import {
  AudioManager,
  BEAM_HEAT_PULSE_FADE_MS,
  BEAM_HEAT_RATE_TABLE,
  CAR_ENGINE_PITCH_RATE,
  EMP_TELEGRAPH_PITCH_RATE,
  L1_SFX_IDS,
  MAX_SAME_SFX_PER_FRAME,
  PITCH_JITTER_MAX,
  PITCH_JITTER_MIN,
  computeBeamFocusHeatRate,
  getAudioManager,
  selectThrottledSounds,
  type SfxId,
} from '../src/audio/AudioManager';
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

describe('v0.3.1 audio pitch/volume envelopes & focusHeat modulation (04 §1.1)', () => {
  it('pitches armored car rollout and brake-slam down to ~0.62x wall_hit with prolonged decay envelope', () => {
    const rolloutEvents: BattleEvent[] = [
      {
        type: 'skill_cast',
        skillId: 'armored_car',
        x: 270,
        y: 770,
        targetX: 270,
        targetY: 500,
      },
      {
        type: 'explosion',
        x: 270,
        y: 180,
        radius: 50,
        element: 'physical',
      },
    ];

    const cmds = selectThrottledSounds(rolloutEvents, () => 0.5);
    expect(cmds).toHaveLength(2);
    expect(cmds[0]).toMatchObject({
      sfx: 'wall_hit',
      rate: CAR_ENGINE_PITCH_RATE,
    });
    expect(cmds[0]!.fadeOutMs).toBeGreaterThanOrEqual(300);
    expect(cmds[1]).toMatchObject({
      sfx: 'wall_hit',
      rate: CAR_ENGINE_PITCH_RATE,
    });
    expect(cmds[1]!.fadeOutMs).toBeGreaterThanOrEqual(300);
  });

  it('smoothly ramps beam_hum playback rate from 0.94x to 1.18x across focusHeat 0..3', () => {
    expect(BEAM_HEAT_RATE_TABLE).toEqual([0.94, 1.02, 1.1, 1.18]);
    expect(computeBeamFocusHeatRate(0)).toBe(0.94);
    expect(computeBeamFocusHeatRate(1)).toBe(1.02);
    expect(computeBeamFocusHeatRate(2)).toBe(1.1);
    expect(computeBeamFocusHeatRate(3)).toBe(1.18);

    const beamEvent: BattleEvent[] = [
      {
        type: 'skill_cast',
        skillId: 'beam_ray',
        x: 270,
        y: 818,
        targetX: 270,
        targetY: 320,
      },
    ];

    const r0 = selectThrottledSounds(beamEvent, () => 0.5, { beamFocusHeat: 0 })[0]!;
    const r1 = selectThrottledSounds(beamEvent, () => 0.5, { beamFocusHeat: 1 })[0]!;
    const r2 = selectThrottledSounds(beamEvent, () => 0.5, { beamFocusHeat: 2 })[0]!;
    const r3 = selectThrottledSounds(beamEvent, () => 0.5, { beamFocusHeat: 3 })[0]!;

    expect(r0).toMatchObject({ sfx: 'beam_hum', rate: 0.94 });
    expect(r1).toMatchObject({ sfx: 'beam_hum', rate: 1.02 });
    expect(r2).toMatchObject({ sfx: 'beam_hum', rate: 1.1 });
    expect(r3).toMatchObject({ sfx: 'beam_hum', rate: 1.18 });

    const mgr = new AudioManager();
    expect(mgr.getBeamFocusHeat()).toBe(0);
    mgr.updateBeamFocusHeat(3);
    expect(mgr.getBeamFocusHeat()).toBe(3);
    mgr.updateBeamFocusHeat(0);
    expect(mgr.getBeamFocusHeat()).toBe(0);
  });

  it('uses a softer, shorter high-pitched emp_zap for EMP telegraph distinct from full strike', () => {
    const events: BattleEvent[] = [
      {
        type: 'skill_cast',
        skillId: 'emp_strike',
        x: 240,
        y: 260,
        targetX: 240,
        targetY: 260,
      },
      {
        type: 'explosion',
        x: 240,
        y: 260,
        radius: 55,
        element: 'electric',
      },
    ];

    const cmds = selectThrottledSounds(events, () => 0.5);
    expect(cmds).toHaveLength(2);
    const [telegraph, strike] = cmds;
    expect(telegraph!.sfx).toBe('emp_zap');
    expect(telegraph!.rate).toBe(EMP_TELEGRAPH_PITCH_RATE);
    expect(telegraph!.volume).toBeLessThan(strike!.volume);
    expect(telegraph!.fadeOutMs).toBeLessThanOrEqual(160);
    expect(strike!.sfx).toBe('emp_zap');
    expect(strike!.rate).toBe(1.0);
  });

  it('preserves max 3 same-kind SFX per frame across mixed envelope and normal events', () => {
    const events: BattleEvent[] = [
      { type: 'skill_cast', skillId: 'armored_car', x: 200, y: 770 },
      { type: 'explosion', x: 200, y: 180, radius: 60, element: 'physical' },
      { type: 'wall_hit', damage: 40, blocked: false, reflected: false, x: 200, wallHpRatio: 0.8 },
      { type: 'wall_hit', damage: 40, blocked: false, reflected: false, x: 210, wallHpRatio: 0.78 },
      { type: 'skill_cast', skillId: 'emp_strike', x: 250, y: 240 },
      { type: 'chain_arc', x1: 250, y1: 240, x2: 300, y2: 260, element: 'electric' },
      { type: 'explosion', x: 250, y: 240, radius: 55, element: 'electric' },
      { type: 'chain_arc', x1: 300, y1: 260, x2: 350, y2: 280, element: 'electric' },
    ];

    const cmds = selectThrottledSounds(events, () => 0.5);
    const counts = new Map<string, number>();
    for (const c of cmds) {
      counts.set(c.sfx, (counts.get(c.sfx) ?? 0) + 1);
    }

    expect(counts.get('wall_hit')).toBe(MAX_SAME_SFX_PER_FRAME);
    expect(counts.get('emp_zap')).toBe(MAX_SAME_SFX_PER_FRAME);
  });

  it('re-triggers/modulates beam_hum across 0 -> 1 -> 2 -> 3 at rates 1.02, 1.10, 1.18 when prior one-shot stops, and respects mute/pause/non-increasing heat', () => {
    interface FakeBeamHowl {
      play: () => number;
      playing: (id?: number) => boolean;
      rate: (rate: number, id?: number) => void;
      volume: (vol: number, id?: number) => void;
      fade: (from: number, to: number, durMs: number, id?: number) => void;
    }

    let nextSoundId = 1;
    const playingIds = new Set<number>();
    const playIds: number[] = [];
    const rateCalls: Array<{ rate: number; id: number | undefined }> = [];
    const volumeCalls: Array<{ volume: number; id: number | undefined }> = [];
    const fadeCalls: Array<{ from: number; to: number; durMs: number; id: number | undefined }> = [];

    const fakeBeamHowl: FakeBeamHowl = {
      play: () => {
        const id = nextSoundId++;
        playingIds.add(id);
        playIds.push(id);
        return id;
      },
      playing: (id?: number) => (id !== undefined ? playingIds.has(id) : playingIds.size > 0),
      rate: (rate: number, id?: number) => {
        rateCalls.push({ rate, id });
      },
      volume: (volume: number, id?: number) => {
        volumeCalls.push({ volume, id });
      },
      fade: (from: number, to: number, durMs: number, id?: number) => {
        fadeCalls.push({ from, to, durMs, id });
      },
    };

    vi.stubGlobal('window', { Audio: function FakeAudio() {} });
    const mgr = new AudioManager();
    try {
      const sfxPool = (mgr as unknown as { sfxPool: Map<SfxId, FakeBeamHowl> }).sfxPool;
      sfxPool.set('beam_hum', fakeBeamHowl);

      // Initial beam_ray cast starts sound #1 at 0.94x
      mgr.consumeEvents([
        { type: 'skill_cast', skillId: 'beam_ray', x: 270, y: 818, targetX: 270, targetY: 320 },
      ]);
      expect(playIds).toEqual([1]);
      expect(rateCalls[0]).toEqual({ rate: 0.94, id: 1 });

      // Stage 0 -> 1 while initial one-shot is still playing: modulates in-place to 1.02x
      mgr.updateBeamFocusHeat(1);
      expect(playIds).toEqual([1]);
      expect(rateCalls[1]).toEqual({ rate: 1.02, id: 1 });

      // Simulate 0.42s one-shot finishing before stage 2 (t = 0.68s)
      playingIds.delete(1);
      mgr.updateBeamFocusHeat(2);
      expect(playIds).toEqual([1, 2]);
      expect(rateCalls[2]).toEqual({ rate: 1.1, id: 2 });
      expect(fadeCalls).toHaveLength(1);
      expect(fadeCalls[0]).toMatchObject({ durMs: BEAM_HEAT_PULSE_FADE_MS, id: 2 });

      // Simulate stage 2 one-shot finishing before stage 3 (t = 1.08s)
      playingIds.delete(2);
      mgr.updateBeamFocusHeat(3);
      expect(playIds).toEqual([1, 2, 3]);
      expect(rateCalls[3]).toEqual({ rate: 1.18, id: 3 });
      expect(fadeCalls).toHaveLength(2);
      expect(fadeCalls[1]).toMatchObject({ durMs: BEAM_HEAT_PULSE_FADE_MS, id: 3 });
      // Subtle upward volume scaling across heat stages
      expect(volumeCalls[2]!.volume).toBeGreaterThan(volumeCalls[1]!.volume);

      // Non-increasing heat (3 -> 3, 3 -> 2, 2 -> 0) after prior one-shot finished must NOT play
      playingIds.delete(3);
      const playsBeforeNonInc = playIds.length;
      const ratesBeforeNonInc = rateCalls.length;
      mgr.updateBeamFocusHeat(3);
      mgr.updateBeamFocusHeat(2);
      mgr.updateBeamFocusHeat(0);
      expect(playIds).toHaveLength(playsBeforeNonInc);
      expect(rateCalls).toHaveLength(ratesBeforeNonInc);

      // Stage 0 -> 1 when activeBeamSoundId is null (prior one-shot gone): triggers 1.02x pulse
      mgr.updateBeamFocusHeat(1);
      expect(playIds).toHaveLength(playsBeforeNonInc + 1);
      expect(rateCalls[rateCalls.length - 1]).toEqual({ rate: 1.02, id: 4 });
      playingIds.delete(4);
      mgr.updateBeamFocusHeat(0);

      // Muted: upward transitions 0 -> 1 -> 2 -> 3 must NOT play or modulate
      mgr.setMuted(true);
      const playsWhileMuted = playIds.length;
      const ratesWhileMuted = rateCalls.length;
      mgr.updateBeamFocusHeat(1);
      mgr.updateBeamFocusHeat(2);
      mgr.updateBeamFocusHeat(3);
      expect(playIds).toHaveLength(playsWhileMuted);
      expect(rateCalls).toHaveLength(ratesWhileMuted);
      mgr.updateBeamFocusHeat(0);
      mgr.setMuted(false);

      // Paused: upward transitions 0 -> 1 -> 2 -> 3 must NOT play or modulate
      mgr.setPaused(true);
      const playsWhilePaused = playIds.length;
      const ratesWhilePaused = rateCalls.length;
      mgr.updateBeamFocusHeat(1);
      mgr.updateBeamFocusHeat(2);
      mgr.updateBeamFocusHeat(3);
      expect(playIds).toHaveLength(playsWhilePaused);
      expect(rateCalls).toHaveLength(ratesWhilePaused);
      mgr.setPaused(false);
    } finally {
      mgr.setMuted(false);
      mgr.setPaused(false);
      vi.unstubAllGlobals();
    }
  });
});
