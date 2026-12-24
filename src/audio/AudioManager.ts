import { Howl, Howler } from 'howler';
import type { BattleEvent } from '../engine/types';

export type SfxId =
  | 'gun_fire'
  | 'hit_soft'
  | 'hit_crit'
  | 'fire_boom'
  | 'ice_crack'
  | 'emp_zap'
  | 'beam_hum'
  | 'cyclone_whoosh'
  | 'wall_hit'
  | 'emergency_pulse'
  | 'level_up'
  | 'synergy_burst'
  | 'boss_alarm'
  | 'ui_click'
  | 'chest_open'
  | 'chest_mythic';

export type BgmTrack = 'lobby' | 'battle';

export type UiSoundKind =
  | 'click'
  | 'upgrade'
  | 'chest_open'
  | 'chest_gold'
  | 'chest_red'
  | 'wash';

export interface ThrottledSoundCommand {
  sfx: SfxId;
  rate: number;
  volume: number;
  /** Optional smooth fade-out tail envelope in milliseconds (zero new MP3s). */
  fadeOutMs?: number;
}

export interface AudioEnvelopeContext {
  /** Active beam focus heating stage (0..3), smoothly pushes beam_hum rate 0.94x -> 1.18x */
  beamFocusHeat?: 0 | 1 | 2 | 3;
}

export const MAX_SAME_SFX_PER_FRAME = 3;
export const PITCH_JITTER_MIN = 0.94;
export const PITCH_JITTER_MAX = 1.06;

/** v0.3.1 zero-new-MP3 audio envelope constants (04 §1.1) */
export const CAR_ENGINE_PITCH_RATE = 0.62;
export const EMP_TELEGRAPH_PITCH_RATE = 1.22;
export const BEAM_HEAT_RATE_TABLE = [0.94, 1.02, 1.1, 1.18] as const;
export const BEAM_HEAT_PULSE_FADE_MS = 260;

export function computeBeamFocusHeatRate(focusHeat: 0 | 1 | 2 | 3): number {
  if (focusHeat <= 0) return BEAM_HEAT_RATE_TABLE[0];
  if (focusHeat === 1) return BEAM_HEAT_RATE_TABLE[1];
  if (focusHeat === 2) return BEAM_HEAT_RATE_TABLE[2];
  return BEAM_HEAT_RATE_TABLE[3];
}

const MUTE_STORAGE_KEY = 'deadfire:audio_muted';

export const L1_SFX_IDS: readonly SfxId[] = [
  'gun_fire',
  'hit_soft',
  'hit_crit',
  'fire_boom',
  'ice_crack',
  'emp_zap',
  'beam_hum',
  'cyclone_whoosh',
  'wall_hit',
  'emergency_pulse',
  'level_up',
  'synergy_burst',
  'boss_alarm',
  'ui_click',
  'chest_open',
  'chest_mythic',
];

const SFX_PATHS: Readonly<Record<SfxId, string>> = {
  gun_fire: '/audio/gun_fire.mp3',
  hit_soft: '/audio/hit_soft.mp3',
  hit_crit: '/audio/hit_crit.mp3',
  fire_boom: '/audio/fire_boom.mp3',
  ice_crack: '/audio/ice_crack.mp3',
  emp_zap: '/audio/emp_zap.mp3',
  beam_hum: '/audio/beam_hum.mp3',
  cyclone_whoosh: '/audio/cyclone_whoosh.mp3',
  wall_hit: '/audio/wall_hit.mp3',
  emergency_pulse: '/audio/emergency_pulse.mp3',
  level_up: '/audio/level_up.mp3',
  synergy_burst: '/audio/synergy_burst.mp3',
  boss_alarm: '/audio/boss_alarm.mp3',
  ui_click: '/audio/ui_click.mp3',
  chest_open: '/audio/chest_open.mp3',
  chest_mythic: '/audio/chest_mythic.mp3',
};

const BGM_PATHS: Readonly<Record<BgmTrack, string>> = {
  lobby: '/audio/bgm_lobby.mp3',
  battle: '/audio/bgm_battle.mp3',
};

const BGM_VOLUME = 0.36;
const BGM_DUCK_VOLUME = 0.17;
const BGM_DUCK_HOLD_MS = 620;
const BGM_DUCK_ATTACK_MS = 60;
const BGM_DUCK_RELEASE_MS = 520;

const HIGH_CONCURRENCY_SFX = new Set<SfxId>([
  'gun_fire',
  'hit_soft',
  'hit_crit',
  'fire_boom',
  'ice_crack',
  'emp_zap',
]);

const CLIMAX_DUCK_SFX = new Set<SfxId>([
  'emergency_pulse',
  'synergy_burst',
  'boss_alarm',
  'chest_mythic',
]);

interface MappedSfx {
  sfx: SfxId;
  volume: number;
  /** Optional custom center pitch rate (multiplied by ±6% jitter unless exactRate is true). */
  rateBase?: number;
  /** When true, use rateBase verbatim without ±6% jitter (e.g. monotonic beam focus heat ramp). */
  exactRate?: boolean;
  /** Optional fade-out envelope duration in milliseconds. */
  fadeOutMs?: number;
}

function mapEventToSfx(ev: BattleEvent, context?: AudioEnvelopeContext): MappedSfx | null {
  switch (ev.type) {
    case 'gun_fire':
      return { sfx: 'gun_fire', volume: ev.barrage ? 0.58 : 0.44 };

    case 'skill_cast':
      switch (ev.skillId) {
        case 'thermobaric':
          return { sfx: 'fire_boom', volume: 0.62 };
        case 'dry_ice':
          return { sfx: 'ice_crack', volume: 0.68 };
        case 'emp_strike':
          // 0.18s telegraph warning arc: lighter, shorter high-pitched zap before heavy bolt drop
          return {
            sfx: 'emp_zap',
            volume: 0.44,
            rateBase: EMP_TELEGRAPH_PITCH_RATE,
            fadeOutMs: 140,
          };
        case 'beam_ray':
          // Beam hum smoothly ramps 0.94x -> 1.18x across focusHeat 0..3
          return {
            sfx: 'beam_hum',
            volume: 0.68,
            rateBase: computeBeamFocusHeatRate(context?.beamFocusHeat ?? 0),
            exactRate: true,
          };
        case 'cyclone':
          return { sfx: 'cyclone_whoosh', volume: 0.66 };
        case 'armored_car':
          // Armored car rollout low growl: wall_hit pitched down to ~0.62x with prolonged envelope
          return {
            sfx: 'wall_hit',
            volume: 0.72,
            rateBase: CAR_ENGINE_PITCH_RATE,
            fadeOutMs: 420,
          };
        case 'drone_strike':
          return { sfx: 'gun_fire', volume: 0.52 };
        default:
          return null;
      }

    case 'enemy_hit':
      if (ev.immune) return null;
      if (ev.execute || ev.crit) {
        return { sfx: 'hit_crit', volume: ev.execute ? 0.84 : 0.64 };
      }
      if (ev.dot) return null;
      return { sfx: 'hit_soft', volume: ev.blocked ? 0.25 : 0.36 };

    case 'enemy_killed':
      if (ev.isBoss) return { sfx: 'fire_boom', volume: 0.95 };
      if (ev.wasFrozen) return { sfx: 'ice_crack', volume: 0.72 };
      return null;

    case 'explosion':
      if (ev.element === 'ice') return { sfx: 'ice_crack', volume: ev.big ? 0.86 : 0.7 };
      if (ev.element === 'electric') return { sfx: 'emp_zap', volume: ev.big ? 0.86 : 0.7 };
      // Heavy mechanical brake_slam / bulldozer impact uses low-pitched wall_hit envelope (~0.62x)
      if (ev.element === 'physical' && (ev.big || ev.radius > 48)) {
        return {
          sfx: 'wall_hit',
          volume: ev.big ? 0.88 : 0.78,
          rateBase: CAR_ENGINE_PITCH_RATE,
          fadeOutMs: 380,
        };
      }
      return { sfx: 'fire_boom', volume: ev.big ? 0.94 : 0.74 };

    case 'chain_arc':
      return { sfx: 'emp_zap', volume: 0.5 };

    case 'wall_hit':
      return { sfx: 'wall_hit', volume: ev.blocked ? 0.42 : 0.82 };

    case 'emergency_pulse':
      return { sfx: 'emergency_pulse', volume: 0.96 };

    case 'boss_spawn':
      return { sfx: 'boss_alarm', volume: 0.94 };

    case 'level_up':
      return { sfx: 'level_up', volume: 0.86 };

    case 'synergy_unlocked':
      return { sfx: 'synergy_burst', volume: 0.94 };

    case 'battle_end':
      return ev.victory
        ? { sfx: 'chest_mythic', volume: 0.84 }
        : { sfx: 'wall_hit', volume: 0.86 };

    case 'wall_heal':
    case 'wave_start':
      return null;
  }
}

function clampUnit(value: number): number {
  if (!Number.isFinite(value)) return 0.5;
  if (value <= 0) return 0;
  if (value >= 1) return 1;
  return value;
}

/**
 * Pure per-frame audio throttler.
 * Consumes merged BattleEvent[] at the end of a render frame:
 * - Limits each SfxId to at most 3 plays in the same frame (anti-clipping at 2x speed / heavy AoE)
 * - Applies ±6% pitch jitter (rate in [0.94, 1.06])
 */
export function selectThrottledSounds(
  events: readonly BattleEvent[],
  rng: () => number = Math.random,
  context?: AudioEnvelopeContext,
): ThrottledSoundCommand[] {
  if (events.length === 0) return [];
  const counts: Partial<Record<SfxId, number>> = {};
  const result: ThrottledSoundCommand[] = [];
  const span = PITCH_JITTER_MAX - PITCH_JITTER_MIN;

  for (let i = 0; i < events.length; i++) {
    const mapped = mapEventToSfx(events[i], context);
    if (!mapped) continue;

    const used = counts[mapped.sfx] ?? 0;
    if (used >= MAX_SAME_SFX_PER_FRAME) continue;
    counts[mapped.sfx] = used + 1;

    const r = clampUnit(rng());
    const jitter = PITCH_JITTER_MIN + r * span;
    const rawRate = mapped.exactRate
      ? (mapped.rateBase ?? 1.0)
      : mapped.rateBase !== undefined
        ? mapped.rateBase * jitter
        : jitter;
    const rate = Number(rawRate.toFixed(4));
    // Slight volume attenuation for 2nd/3rd concurrent voice of the same SFX to avoid harsh stacking
    const stackAttenuation = used === 0 ? 1 : used === 1 ? 0.85 : 0.72;
    const volume = Number((mapped.volume * stackAttenuation).toFixed(3));

    const cmd: ThrottledSoundCommand = { sfx: mapped.sfx, rate, volume };
    if (mapped.fadeOutMs !== undefined) {
      cmd.fadeOutMs = mapped.fadeOutMs;
    }
    result.push(cmd);
  }

  return result;
}

function hasBrowserAudio(): boolean {
  return (
    typeof window !== 'undefined' &&
    (typeof window.AudioContext !== 'undefined' ||
      typeof (window as unknown as { webkitAudioContext?: unknown }).webkitAudioContext !==
        'undefined' ||
      typeof window.Audio !== 'undefined')
  );
}

function readStoredMute(): boolean {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return false;
    return window.localStorage.getItem(MUTE_STORAGE_KEY) === '1';
  } catch {
    return false;
  }
}

function writeStoredMute(muted: boolean): void {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return;
    window.localStorage.setItem(MUTE_STORAGE_KEY, muted ? '1' : '0');
  } catch {
    // Ignore storage quota or sandbox restrictions
  }
}

const UI_SOUND_MAP: Readonly<Record<UiSoundKind, { sfx: SfxId; volume: number; rate: number }>> = {
  click: { sfx: 'ui_click', volume: 0.7, rate: 1.0 },
  upgrade: { sfx: 'level_up', volume: 0.82, rate: 1.02 },
  chest_open: { sfx: 'chest_open', volume: 0.85, rate: 1.0 },
  chest_gold: { sfx: 'synergy_burst', volume: 0.9, rate: 1.0 },
  chest_red: { sfx: 'chest_mythic', volume: 0.96, rate: 1.0 },
  wash: { sfx: 'ice_crack', volume: 0.75, rate: 1.04 },
};

export class AudioManager {
  private readonly sfxPool = new Map<SfxId, Howl>();
  private readonly bgmPool = new Map<BgmTrack, Howl>();
  private activeBgm: BgmTrack | null = null;
  private desiredBgm: BgmTrack | null = null;
  private duckTimer: ReturnType<typeof setTimeout> | null = null;
  private paused = false;
  private muted = false;
  private unlocked = false;
  private currentBeamFocusHeat: 0 | 1 | 2 | 3 = 0;
  private activeBeamSoundId: number | null = null;

  constructor() {
    this.muted = readStoredMute();
    this.applyGlobalMute(this.muted);
  }

  /**
   * Call synchronously inside a user click/tap handler (e.g. "立即开火")
   * to unlock iOS/Safari WebAudio context immediately.
   */
  unlock(): void {
    this.unlocked = true;
    if (!hasBrowserAudio()) return;

    try {
      const ctx = Howler.ctx;
      if (ctx && ctx.state === 'suspended') {
        void ctx.resume().catch(() => {});
      }
    } catch {
      // Silent fallback in headless/restricted environments
    }

    // Lazily pre-warm L1 SFX bank
    for (const id of L1_SFX_IDS) {
      this.getOrCreateSfx(id);
    }

    // Start pending BGM if requested before user gesture unlock
    if (this.desiredBgm && !this.paused && !this.muted) {
      this.startBgmTrack(this.desiredBgm);
    }
  }

  /**
   * Smoothly modulates active beam_hum playback rate (0.94x -> 1.18x) by beam focusHeat stage (0..3).
   * Because beam_hum.mp3 is a short (~0.42s) one-shot, upward heat transitions after the prior
   * one-shot finishes trigger a subtle, faded one-shot pulse at the new stage rate (zero loop risk).
   */
  updateBeamFocusHeat(heat: 0 | 1 | 2 | 3): void {
    const prevHeat = this.currentBeamFocusHeat;
    if (prevHeat === heat) return;
    this.currentBeamFocusHeat = heat;
    if (heat <= 0) {
      this.activeBeamSoundId = null;
      return;
    }
    if (this.paused || this.muted || !hasBrowserAudio()) return;

    const rate = computeBeamFocusHeatRate(heat);
    const beamHowl = this.sfxPool.get('beam_hum');
    try {
      if (
        this.activeBeamSoundId !== null &&
        beamHowl &&
        beamHowl.playing(this.activeBeamSoundId)
      ) {
        beamHowl.rate(rate, this.activeBeamSoundId);
        return;
      }
      this.activeBeamSoundId = null;
    } catch {
      this.activeBeamSoundId = null;
    }

    if (heat > prevHeat) {
      const pulseVolume = Number((0.46 + heat * 0.06).toFixed(3));
      this.playSfx('beam_hum', pulseVolume, rate, BEAM_HEAT_PULSE_FADE_MS);
    }
  }

  getBeamFocusHeat(): 0 | 1 | 2 | 3 {
    return this.currentBeamFocusHeat;
  }

  consumeEvents(events: readonly BattleEvent[], context?: AudioEnvelopeContext): void {
    if (this.paused || this.muted || events.length === 0) return;
    if (!hasBrowserAudio()) return;

    const resolvedContext: AudioEnvelopeContext = {
      beamFocusHeat: context?.beamFocusHeat ?? this.currentBeamFocusHeat,
    };
    const commands = selectThrottledSounds(events, Math.random, resolvedContext);
    for (let i = 0; i < commands.length; i++) {
      const cmd = commands[i];
      this.playSfx(cmd.sfx, cmd.volume, cmd.rate, cmd.fadeOutMs);
    }
  }

  playUi(kind: UiSoundKind): void {
    if (this.muted || !hasBrowserAudio()) return;
    const spec = UI_SOUND_MAP[kind];
    if (!spec) return;
    this.playSfx(spec.sfx, spec.volume, spec.rate);
  }

  playBgm(track: BgmTrack | null): void {
    this.desiredBgm = track;
    if (!hasBrowserAudio()) {
      this.activeBgm = track;
      return;
    }

    if (track === null) {
      this.stopAllBgm();
      this.activeBgm = null;
      return;
    }

    if (this.activeBgm === track) {
      const existing = this.bgmPool.get(track);
      if (existing && !this.paused && !this.muted && !existing.playing()) {
        try {
          existing.play();
        } catch {
          // Ignore playback error
        }
      }
      return;
    }

    this.stopAllBgm();
    this.activeBgm = track;

    if (!this.paused && !this.muted) {
      this.startBgmTrack(track);
    }
  }

  setPaused(paused: boolean): void {
    if (this.paused === paused) return;
    this.paused = paused;
    if (!hasBrowserAudio()) return;

    if (paused) {
      this.clearDuckTimer();
      for (const howl of this.bgmPool.values()) {
        try {
          if (howl.playing()) howl.pause();
        } catch {
          // Ignore
        }
      }
    } else if (!this.muted && this.desiredBgm) {
      this.startBgmTrack(this.desiredBgm);
    }
  }

  setMuted(muted: boolean): void {
    this.muted = muted;
    writeStoredMute(muted);
    this.applyGlobalMute(muted);

    if (!hasBrowserAudio()) return;

    if (muted) {
      this.clearDuckTimer();
      for (const howl of this.bgmPool.values()) {
        try {
          if (howl.playing()) howl.pause();
        } catch {
          // Ignore
        }
      }
    } else if (!this.paused && this.desiredBgm && this.unlocked) {
      this.startBgmTrack(this.desiredBgm);
    }
  }

  isMuted(): boolean {
    return this.muted;
  }

  private applyGlobalMute(muted: boolean): void {
    if (!hasBrowserAudio()) return;
    try {
      Howler.mute(muted);
    } catch {
      // Ignore in non-browser/test environments
    }
  }

  private getOrCreateSfx(id: SfxId): Howl | null {
    const cached = this.sfxPool.get(id);
    if (cached) return cached;
    if (!hasBrowserAudio()) return null;

    try {
      const howl = new Howl({
        src: [SFX_PATHS[id]],
        preload: true,
        pool: HIGH_CONCURRENCY_SFX.has(id) ? 10 : 6,
      });
      this.sfxPool.set(id, howl);
      return howl;
    } catch {
      return null;
    }
  }

  private getOrCreateBgm(track: BgmTrack): Howl | null {
    const cached = this.bgmPool.get(track);
    if (cached) return cached;
    if (!hasBrowserAudio()) return null;

    try {
      const howl = new Howl({
        src: [BGM_PATHS[track]],
        loop: true,
        volume: BGM_VOLUME,
        preload: true,
      });
      this.bgmPool.set(track, howl);
      return howl;
    } catch {
      return null;
    }
  }

  private playSfx(id: SfxId, volume: number, rate: number, fadeOutMs?: number): void {
    const howl = this.getOrCreateSfx(id);
    if (!howl) return;

    try {
      const soundId = howl.play();
      howl.volume(volume, soundId);
      howl.rate(rate, soundId);
      if (id === 'beam_hum') {
        this.activeBeamSoundId = soundId;
      }
      if (fadeOutMs !== undefined && fadeOutMs > 0 && typeof howl.fade === 'function') {
        howl.fade(volume, 0.01, fadeOutMs, soundId);
      }
      if (CLIMAX_DUCK_SFX.has(id)) {
        this.duckActiveBgm();
      }
    } catch {
      // Ignore audio failures silently
    }
  }

  private duckActiveBgm(): void {
    if (!this.activeBgm || this.paused || this.muted) return;
    const bgm = this.bgmPool.get(this.activeBgm);
    if (!bgm) return;

    try {
      if (!bgm.playing()) return;
      const currentVol = typeof bgm.volume() === 'number' ? (bgm.volume() as number) : BGM_VOLUME;
      if (typeof bgm.fade === 'function') {
        bgm.fade(currentVol, BGM_DUCK_VOLUME, BGM_DUCK_ATTACK_MS);
      } else {
        bgm.volume(BGM_DUCK_VOLUME);
      }
      this.clearDuckTimer();
      const targetTrack = this.activeBgm;
      this.duckTimer = setTimeout(() => {
        this.duckTimer = null;
        if (this.paused || this.muted || this.activeBgm !== targetTrack) return;
        const activeHowl = this.bgmPool.get(targetTrack);
        if (!activeHowl) return;
        try {
          if (activeHowl.playing()) {
            if (typeof activeHowl.fade === 'function') {
              activeHowl.fade(BGM_DUCK_VOLUME, BGM_VOLUME, BGM_DUCK_RELEASE_MS);
            } else {
              activeHowl.volume(BGM_VOLUME);
            }
          }
        } catch {
          // Ignore fade restore failures
        }
      }, BGM_DUCK_HOLD_MS);
    } catch {
      // Ignore duck failures silently
    }
  }

  private clearDuckTimer(): void {
    if (this.duckTimer !== null) {
      clearTimeout(this.duckTimer);
      this.duckTimer = null;
    }
  }

  private startBgmTrack(track: BgmTrack): void {
    const howl = this.getOrCreateBgm(track);
    if (!howl) return;
    try {
      if (!howl.playing()) {
        howl.volume(BGM_VOLUME);
        howl.play();
      }
    } catch {
      // Ignore
    }
  }

  private stopAllBgm(): void {
    this.clearDuckTimer();
    for (const howl of this.bgmPool.values()) {
      try {
        howl.stop();
      } catch {
        // Ignore
      }
    }
  }
}

let sharedAudioManager: AudioManager | null = null;

export function getAudioManager(): AudioManager {
  if (!sharedAudioManager) {
    sharedAudioManager = new AudioManager();
  }
  return sharedAudioManager;
}
