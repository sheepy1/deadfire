import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
const ROOT_DIR = resolve(__dirname, '..');
const OUTPUT_DIR = join(ROOT_DIR, 'public', 'audio');
const MANIFEST_PATH = join(ROOT_DIR, 'scripts', 'data', 'audio-sources.json');

const FFMPEG_BIN = existsSync('/opt/homebrew/bin/ffmpeg') ? '/opt/homebrew/bin/ffmpeg' : 'ffmpeg';

const SAMPLE_RATE = 44100;
const L1_SFX_MAX_TOTAL_BYTES = 200 * 1024;
const L2_BGM_MAX_SINGLE_BYTES = 180 * 1024;

type LoudnessTier = -14 | -11 | -18;

interface TrackSpec {
  id: string;
  tier: 'L1' | 'L2';
  category: 'sfx' | 'bgm';
  targetLufs: LoudnessTier;
  bitrateKbps: number;
  channels: 1 | 2;
  durationSec: number;
  description: string;
  synthesize: (sr: number) => Float32Array;
}

interface AudioSourceEntry {
  id: string;
  file: string;
  tier: 'L1' | 'L2';
  category: 'sfx' | 'bgm';
  source: 'procedural-deadfire-v1';
  license: string;
  targetLufs: LoudnessTier;
  truePeakDbtp: number;
  lra: number;
  durationSec: number;
  bytes: number;
  description: string;
}

// Deterministic PRNG (Mulberry32) so synthesized audio is 100% reproducible
function createNoiseRng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return (((t ^ (t >>> 14)) >>> 0) / 4294967296) * 2 - 1;
  };
}

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

function softClip(x: number, drive = 1.4): number {
  return Math.tanh(x * drive) / Math.tanh(drive);
}

function expEnv(t: number, attack: number, decay: number): number {
  if (t < 0) return 0;
  if (t < attack) return attack > 0 ? t / attack : 1;
  return Math.exp(-(t - attack) / Math.max(0.001, decay));
}

function smoothFadeEdges(buf: Float32Array, sr: number, fadeInSec = 0.004, fadeOutSec = 0.012): Float32Array {
  const inSamples = Math.min(buf.length, Math.floor(fadeInSec * sr));
  const outSamples = Math.min(buf.length, Math.floor(fadeOutSec * sr));
  for (let i = 0; i < inSamples; i++) {
    const g = 0.5 - 0.5 * Math.cos((Math.PI * i) / inSamples);
    buf[i] *= g;
  }
  for (let i = 0; i < outSamples; i++) {
    const idx = buf.length - 1 - i;
    const g = 0.5 - 0.5 * Math.cos((Math.PI * i) / outSamples);
    buf[idx] *= g;
  }
  return buf;
}

function normalizePeak(buf: Float32Array, peak = 0.9): Float32Array {
  let maxAbs = 0;
  for (let i = 0; i < buf.length; i++) {
    const a = Math.abs(buf[i]);
    if (a > maxAbs) maxAbs = a;
  }
  if (maxAbs > 1e-6) {
    const scale = peak / maxAbs;
    for (let i = 0; i < buf.length; i++) {
      buf[i] *= scale;
    }
  }
  return buf;
}

// Simple 1-pole low-pass and band-pass helpers for sculpting noise without harshness
function lowPass(input: Float32Array, sr: number, cutoffHz: number): Float32Array {
  const out = new Float32Array(input.length);
  const rc = 1 / (2 * Math.PI * cutoffHz);
  const dt = 1 / sr;
  const alpha = dt / (rc + dt);
  let y = 0;
  for (let i = 0; i < input.length; i++) {
    y += alpha * (input[i] - y);
    out[i] = y;
  }
  return out;
}

function highPass(input: Float32Array, sr: number, cutoffHz: number): Float32Array {
  const out = new Float32Array(input.length);
  const rc = 1 / (2 * Math.PI * cutoffHz);
  const dt = 1 / sr;
  const alpha = rc / (rc + dt);
  let y = 0;
  let prevX = 0;
  for (let i = 0; i < input.length; i++) {
    y = alpha * (y + input[i] - prevX);
    prevX = input[i];
    out[i] = y;
  }
  return out;
}

function midiToHz(midi: number): number {
  return 440 * Math.pow(2, (midi - 69) / 12);
}

// Write mono 16-bit PCM WAV
function writeMonoWav(filePath: string, samples: Float32Array, sr: number): void {
  const numSamples = samples.length;
  const dataBytes = numSamples * 2;
  const buffer = Buffer.alloc(44 + dataBytes);

  buffer.write('RIFF', 0);
  buffer.writeUInt32LE(36 + dataBytes, 4);
  buffer.write('WAVE', 8);
  buffer.write('fmt ', 12);
  buffer.writeUInt32LE(16, 16); // PCM chunk size
  buffer.writeUInt16LE(1, 20); // PCM format
  buffer.writeUInt16LE(1, 22); // Mono
  buffer.writeUInt32LE(sr, 24);
  buffer.writeUInt32LE(sr * 2, 28); // Byte rate
  buffer.writeUInt16LE(2, 32); // Block align
  buffer.writeUInt16LE(16, 34); // Bits per sample
  buffer.write('data', 36);
  buffer.writeUInt32LE(dataBytes, 40);

  for (let i = 0; i < numSamples; i++) {
    const s = clamp(samples[i], -1, 1);
    buffer.writeInt16LE(Math.round(s * 32767), 44 + i * 2);
  }
  writeFileSync(filePath, buffer);
}

// ---------- L1 SFX SYNTHESIZERS ----------

function synthGunFire(sr: number): Float32Array {
  const dur = 0.13;
  const n = Math.floor(sr * dur);
  const out = new Float32Array(n);
  const rng = createNoiseRng(101);
  const rawNoise = new Float32Array(n);
  for (let i = 0; i < n; i++) rawNoise[i] = rng();
  const crispNoise = highPass(lowPass(rawNoise, sr, 4200), sr, 750);

  let phase = 0;
  for (let i = 0; i < n; i++) {
    const t = i / sr;
    // Punchy kinetic pitch sweep 290Hz -> 62Hz
    const freq = 62 + 230 * Math.exp(-t / 0.018);
    phase += (2 * Math.PI * freq) / sr;
    const body = Math.sin(phase) * expEnv(t, 0.001, 0.028) * 0.85;
    // Warm sci-fi overtone click
    const click = Math.sin(2 * Math.PI * 1180 * t) * expEnv(t, 0.0005, 0.009) * 0.35;
    // Filtered breech snap
    const snap = crispNoise[i] * expEnv(t, 0.001, 0.022) * 0.65;
    out[i] = softClip(body + click + snap, 1.8);
  }
  return normalizePeak(smoothFadeEdges(out, sr, 0.001, 0.015), 0.92);
}

function synthHitSoft(sr: number): Float32Array {
  const dur = 0.09;
  const n = Math.floor(sr * dur);
  const out = new Float32Array(n);
  const rng = createNoiseRng(102);
  const rawNoise = new Float32Array(n);
  for (let i = 0; i < n; i++) rawNoise[i] = rng();
  const mutedNoise = lowPass(rawNoise, sr, 1800);

  let phase = 0;
  for (let i = 0; i < n; i++) {
    const t = i / sr;
    const freq = 85 + 150 * Math.exp(-t / 0.014);
    phase += (2 * Math.PI * freq) / sr;
    const thud = Math.sin(phase) * expEnv(t, 0.001, 0.022) * 0.9;
    const grit = mutedNoise[i] * expEnv(t, 0.001, 0.018) * 0.45;
    out[i] = softClip(thud + grit, 1.3);
  }
  return normalizePeak(smoothFadeEdges(out, sr, 0.001, 0.012), 0.9);
}

function synthHitCrit(sr: number): Float32Array {
  const dur = 0.19;
  const n = Math.floor(sr * dur);
  const out = new Float32Array(n);
  const rng = createNoiseRng(103);
  const rawNoise = new Float32Array(n);
  for (let i = 0; i < n; i++) rawNoise[i] = rng();
  const snapNoise = highPass(lowPass(rawNoise, sr, 5500), sr, 1200);

  let phase = 0;
  for (let i = 0; i < n; i++) {
    const t = i / sr;
    const punchFreq = 95 + 260 * Math.exp(-t / 0.015);
    phase += (2 * Math.PI * punchFreq) / sr;
    const punch = Math.sin(phase) * expEnv(t, 0.001, 0.03) * 0.7;
    // Bright harmonic fifth chime (A5=880Hz + E6=1318.5Hz + A6=1760Hz)
    const chime =
      (Math.sin(2 * Math.PI * 880 * t) * 0.45 +
        Math.sin(2 * Math.PI * 1318.5 * t) * 0.35 +
        Math.sin(2 * Math.PI * 1760 * t) * 0.2) *
      expEnv(t, 0.002, 0.065);
    const snap = snapNoise[i] * expEnv(t, 0.001, 0.016) * 0.35;
    out[i] = softClip(punch + chime + snap, 1.5);
  }
  return normalizePeak(smoothFadeEdges(out, sr, 0.001, 0.02), 0.92);
}

function synthFireBoom(sr: number): Float32Array {
  const dur = 0.52;
  const n = Math.floor(sr * dur);
  const out = new Float32Array(n);
  const rng = createNoiseRng(104);
  const rawNoise = new Float32Array(n);
  for (let i = 0; i < n; i++) rawNoise[i] = rng();
  const roarNoise = lowPass(rawNoise, sr, 920);
  const crackleNoise = highPass(lowPass(rawNoise, sr, 4200), sr, 1400);

  let phase = 0;
  for (let i = 0; i < n; i++) {
    const t = i / sr;
    const subFreq = 34 + 98 * Math.exp(-t / 0.055);
    phase += (2 * Math.PI * subFreq) / sr;
    const sub = Math.sin(phase) * expEnv(t, 0.002, 0.14) * 0.95;
    const roar = roarNoise[i] * expEnv(t, 0.004, 0.17) * 1.1;
    const ember = crackleNoise[i] * expEnv(t, 0.002, 0.065) * 0.35;
    out[i] = softClip(sub + roar + ember, 2.0);
  }
  return normalizePeak(smoothFadeEdges(out, sr, 0.002, 0.045), 0.94);
}

function synthIceCrack(sr: number): Float32Array {
  const dur = 0.3;
  const n = Math.floor(sr * dur);
  const out = new Float32Array(n);
  const rng = createNoiseRng(105);
  const rawNoise = new Float32Array(n);
  for (let i = 0; i < n; i++) rawNoise[i] = rng();
  const frostNoise = highPass(lowPass(rawNoise, sr, 6500), sr, 2400);

  const partials = [1480, 2217, 2960, 3520, 4435];
  for (let i = 0; i < n; i++) {
    const t = i / sr;
    let crystal = 0;
    for (let k = 0; k < partials.length; k++) {
      const f = partials[k] * (1 + 0.02 * Math.exp(-t / 0.015));
      const delay = k * 0.008;
      if (t >= delay) {
        const env = expEnv(t - delay, 0.001, 0.055 + k * 0.012);
        crystal += Math.sin(2 * Math.PI * f * (t - delay)) * env * (0.3 / (1 + k * 0.25));
      }
    }
    const shatter = frostNoise[i] * expEnv(t, 0.001, 0.045) * 0.5;
    out[i] = softClip(crystal + shatter, 1.35);
  }
  return normalizePeak(smoothFadeEdges(out, sr, 0.001, 0.03), 0.9);
}

function synthEmpZap(sr: number): Float32Array {
  const dur = 0.26;
  const n = Math.floor(sr * dur);
  const out = new Float32Array(n);
  const rng = createNoiseRng(106);
  const rawNoise = new Float32Array(n);
  for (let i = 0; i < n; i++) rawNoise[i] = rng();
  const arcNoise = highPass(lowPass(rawNoise, sr, 5200), sr, 1600);

  let phase = 0;
  for (let i = 0; i < n; i++) {
    const t = i / sr;
    // Rapid FM electric discharge
    const mod = Math.sin(2 * Math.PI * 190 * t) * 420;
    const carrierHz = 180 + 960 * Math.exp(-t / 0.045) + mod;
    phase += (2 * Math.PI * carrierHz) / sr;
    const zap = Math.sin(phase) * expEnv(t, 0.002, 0.075) * 0.72;
    const subPulse = Math.sin(2 * Math.PI * 90 * t) * expEnv(t, 0.002, 0.05) * 0.45;
    const crackle = arcNoise[i] * (0.4 + 0.6 * Math.abs(Math.sin(2 * Math.PI * 55 * t))) * expEnv(t, 0.001, 0.08) * 0.5;
    out[i] = softClip(zap + subPulse + crackle, 1.7);
  }
  return normalizePeak(smoothFadeEdges(out, sr, 0.002, 0.025), 0.92);
}

function synthBeamHum(sr: number): Float32Array {
  const dur = 0.38;
  const n = Math.floor(sr * dur);
  const out = new Float32Array(n);
  let p1 = 0;
  let p2 = 0;
  for (let i = 0; i < n; i++) {
    const t = i / sr;
    const env = Math.sin(Math.PI * clamp(t / dur, 0, 1)) ** 0.65;
    const vibrato = 1 + 0.015 * Math.sin(2 * Math.PI * 22 * t);
    const fBase = (220 + 60 * Math.exp(-t / 0.08)) * vibrato;
    p1 += (2 * Math.PI * fBase) / sr;
    p2 += (2 * Math.PI * fBase * 1.502) / sr;
    const core = Math.sin(p1) * 0.5 + Math.sin(p1 * 2) * 0.28 + Math.sin(p2) * 0.25 + Math.sin(p1 * 4) * 0.12;
    out[i] = softClip(core * env, 1.4);
  }
  return normalizePeak(smoothFadeEdges(out, sr, 0.01, 0.03), 0.9);
}

function synthCycloneWhoosh(sr: number): Float32Array {
  const dur = 0.44;
  const n = Math.floor(sr * dur);
  const out = new Float32Array(n);
  const rng = createNoiseRng(108);
  const rawNoise = new Float32Array(n);
  for (let i = 0; i < n; i++) rawNoise[i] = rng();
  // Two filtered bands crossfaded to create sweeping vortex feel
  const lowWind = lowPass(rawNoise, sr, 420);
  const midWind = highPass(lowPass(rawNoise, sr, 1800), sr, 450);

  let phase = 0;
  for (let i = 0; i < n; i++) {
    const t = i / sr;
    const u = t / dur;
    const bell = Math.sin(Math.PI * u) ** 0.9;
    const swirl = 0.5 + 0.5 * Math.sin(2 * Math.PI * 4.5 * t);
    const windFreq = 120 + 180 * Math.sin(Math.PI * u);
    phase += (2 * Math.PI * windFreq) / sr;
    const whistle = Math.sin(phase) * 0.22 * bell;
    out[i] = softClip((lowWind[i] * (0.9 - 0.3 * swirl) + midWind[i] * (0.35 + 0.55 * swirl) + whistle) * bell, 1.3);
  }
  return normalizePeak(smoothFadeEdges(out, sr, 0.015, 0.04), 0.9);
}

function synthWallHit(sr: number): Float32Array {
  const dur = 0.24;
  const n = Math.floor(sr * dur);
  const out = new Float32Array(n);
  const rng = createNoiseRng(109);
  const rawNoise = new Float32Array(n);
  for (let i = 0; i < n; i++) rawNoise[i] = rng();
  const impactNoise = lowPass(rawNoise, sr, 1400);

  let phase = 0;
  for (let i = 0; i < n; i++) {
    const t = i / sr;
    const bassFreq = 48 + 110 * Math.exp(-t / 0.025);
    phase += (2 * Math.PI * bassFreq) / sr;
    const thump = Math.sin(phase) * expEnv(t, 0.001, 0.075) * 0.9;
    // Metallic armor clang partials
    const clang =
      (Math.sin(2 * Math.PI * 310 * t) * 0.4 +
        Math.sin(2 * Math.PI * 523 * t) * 0.3 +
        Math.sin(2 * Math.PI * 837 * t) * 0.2) *
      expEnv(t, 0.001, 0.05);
    const debris = impactNoise[i] * expEnv(t, 0.001, 0.04) * 0.5;
    out[i] = softClip(thump + clang + debris, 1.7);
  }
  return normalizePeak(smoothFadeEdges(out, sr, 0.001, 0.025), 0.92);
}

function synthEmergencyPulse(sr: number): Float32Array {
  const dur = 0.78;
  const n = Math.floor(sr * dur);
  const out = new Float32Array(n);
  const rng = createNoiseRng(110);
  const rawNoise = new Float32Array(n);
  for (let i = 0; i < n; i++) rawNoise[i] = rng();
  const shockNoise = lowPass(rawNoise, sr, 2000);

  let chargePhase = 0;
  let subPhase = 0;
  for (let i = 0; i < n; i++) {
    const t = i / sr;
    let sig = 0;
    // Phase 1: 0..0.14s fast power charge
    if (t < 0.14) {
      const f = 220 + (t / 0.14) * 780;
      chargePhase += (2 * Math.PI * f) / sr;
      sig += Math.sin(chargePhase) * (t / 0.14) * 0.6;
    }
    // Phase 2: 0.12s..0.78s massive shockwave boom + shield harmonic chord
    if (t >= 0.12) {
      const td = t - 0.12;
      const subF = 38 + 140 * Math.exp(-td / 0.09);
      subPhase += (2 * Math.PI * subF) / sr;
      const sub = Math.sin(subPhase) * expEnv(td, 0.003, 0.24) * 0.95;
      const noise = shockNoise[i] * expEnv(td, 0.004, 0.2) * 0.75;
      // Protective major triad shimmer (D4, A4, F#5)
      const chord =
        (Math.sin(2 * Math.PI * 293.66 * td) * 0.32 +
          Math.sin(2 * Math.PI * 440.0 * td) * 0.28 +
          Math.sin(2 * Math.PI * 739.99 * td) * 0.22) *
        expEnv(td, 0.015, 0.28);
      sig += sub + noise + chord;
    }
    out[i] = softClip(sig, 1.85);
  }
  return normalizePeak(smoothFadeEdges(out, sr, 0.003, 0.06), 0.94);
}

function synthLevelUp(sr: number): Float32Array {
  const dur = 0.56;
  const n = Math.floor(sr * dur);
  const out = new Float32Array(n);
  // Crisp uplifting sci-fi arpeggio: C5, E5, G5, C6
  const notes = [
    { start: 0.0, hz: 523.25, decay: 0.18 },
    { start: 0.07, hz: 659.25, decay: 0.2 },
    { start: 0.14, hz: 783.99, decay: 0.24 },
    { start: 0.21, hz: 1046.5, decay: 0.3 },
  ];
  for (let i = 0; i < n; i++) {
    const t = i / sr;
    let sig = 0;
    for (const note of notes) {
      if (t >= note.start) {
        const td = t - note.start;
        const env = expEnv(td, 0.006, note.decay);
        sig +=
          (Math.sin(2 * Math.PI * note.hz * td) * 0.6 +
            Math.sin(2 * Math.PI * note.hz * 2 * td) * 0.22 +
            Math.sin(2 * Math.PI * note.hz * 0.5 * td) * 0.18) *
          env *
          0.42;
      }
    }
    out[i] = softClip(sig, 1.3);
  }
  return normalizePeak(smoothFadeEdges(out, sr, 0.003, 0.05), 0.92);
}

function synthSynergyBurst(sr: number): Float32Array {
  const dur = 0.82;
  const n = Math.floor(sr * dur);
  const out = new Float32Array(n);
  // Heroic golden power chord (D4-A4-D5-F#5-A5-E6) + rising harmonic swell
  const notes = [
    { start: 0.0, hz: 293.66, decay: 0.45, gain: 0.35 },
    { start: 0.04, hz: 440.0, decay: 0.48, gain: 0.32 },
    { start: 0.08, hz: 587.33, decay: 0.5, gain: 0.32 },
    { start: 0.13, hz: 739.99, decay: 0.52, gain: 0.28 },
    { start: 0.18, hz: 880.0, decay: 0.54, gain: 0.26 },
    { start: 0.24, hz: 1318.5, decay: 0.5, gain: 0.22 },
  ];
  let bassPhase = 0;
  for (let i = 0; i < n; i++) {
    const t = i / sr;
    const bassF = 73.42 + 40 * Math.exp(-t / 0.04);
    bassPhase += (2 * Math.PI * bassF) / sr;
    let sig = Math.sin(bassPhase) * expEnv(t, 0.005, 0.22) * 0.55;
    for (const note of notes) {
      if (t >= note.start) {
        const td = t - note.start;
        const env = expEnv(td, 0.01, note.decay);
        const shimmer = 1 + 0.008 * Math.sin(2 * Math.PI * 9 * td);
        sig +=
          (Math.sin(2 * Math.PI * note.hz * shimmer * td) * 0.65 +
            Math.sin(2 * Math.PI * note.hz * 2 * td) * 0.25 +
            Math.sin(2 * Math.PI * note.hz * 3 * td) * 0.1) *
          env *
          note.gain;
      }
    }
    out[i] = softClip(sig, 1.45);
  }
  return normalizePeak(smoothFadeEdges(out, sr, 0.004, 0.07), 0.93);
}

function synthBossAlarm(sr: number): Float32Array {
  const dur = 0.96;
  const n = Math.floor(sr * dur);
  const out = new Float32Array(n);
  // Two urgent industrial bunker klaxon pulses
  let p = 0;
  for (let i = 0; i < n; i++) {
    const t = i / sr;
    const pulseIdx = t < 0.48 ? 0 : 1;
    const tp = t - pulseIdx * 0.48;
    const gate = tp < 0.36 ? Math.sin((Math.PI * tp) / 0.36) ** 0.4 : 0;
    const freq = 310 + 210 * Math.sin(Math.PI * clamp(tp / 0.36, 0, 1));
    p += (2 * Math.PI * freq) / sr;
    // Softened sawtooth via limited harmonics (warm, authoritative, never piercing)
    const horn =
      Math.sin(p) * 0.55 +
      Math.sin(p * 2) * 0.28 +
      Math.sin(p * 3) * 0.16 +
      Math.sin(p * 4) * 0.08;
    const sub = Math.sin(2 * Math.PI * 65 * t) * gate * 0.38;
    out[i] = softClip((horn * 0.72 + sub) * gate, 1.6);
  }
  return normalizePeak(smoothFadeEdges(out, sr, 0.005, 0.05), 0.92);
}

function synthUiClick(sr: number): Float32Array {
  const dur = 0.065;
  const n = Math.floor(sr * dur);
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const t = i / sr;
    const env = expEnv(t, 0.001, 0.014);
    const tone = Math.sin(2 * Math.PI * 980 * t) * 0.65 + Math.sin(2 * Math.PI * 1960 * t) * 0.25;
    out[i] = softClip(tone * env, 1.15);
  }
  return normalizePeak(smoothFadeEdges(out, sr, 0.001, 0.01), 0.88);
}

function synthChestOpen(sr: number): Float32Array {
  const dur = 0.44;
  const n = Math.floor(sr * dur);
  const out = new Float32Array(n);
  // Mechanical latch click at 0s, warm rising triad at 0.06s
  const notes = [
    { start: 0.06, hz: 440.0, decay: 0.22 },
    { start: 0.12, hz: 554.37, decay: 0.24 },
    { start: 0.18, hz: 659.25, decay: 0.28 },
  ];
  for (let i = 0; i < n; i++) {
    const t = i / sr;
    let sig = Math.sin(2 * Math.PI * 240 * t) * expEnv(t, 0.001, 0.018) * 0.6;
    sig += Math.sin(2 * Math.PI * 1350 * t) * expEnv(t, 0.001, 0.012) * 0.35;
    for (const note of notes) {
      if (t >= note.start) {
        const td = t - note.start;
        sig +=
          (Math.sin(2 * Math.PI * note.hz * td) * 0.65 +
            Math.sin(2 * Math.PI * note.hz * 2 * td) * 0.25) *
          expEnv(td, 0.005, note.decay) *
          0.4;
      }
    }
    out[i] = softClip(sig, 1.3);
  }
  return normalizePeak(smoothFadeEdges(out, sr, 0.002, 0.04), 0.9);
}

function synthChestMythic(sr: number): Float32Array {
  const dur = 0.96;
  const n = Math.floor(sr * dur);
  const out = new Float32Array(n);
  // Triumphant mythic jackpot fanfare: G4 -> B4 -> D5 -> G5 + bell sparkles + bass drop
  const chord = [
    { start: 0.0, hz: 392.0, decay: 0.55, gain: 0.34 },
    { start: 0.08, hz: 493.88, decay: 0.55, gain: 0.32 },
    { start: 0.16, hz: 587.33, decay: 0.58, gain: 0.32 },
    { start: 0.24, hz: 783.99, decay: 0.64, gain: 0.36 },
    { start: 0.3, hz: 1174.66, decay: 0.58, gain: 0.24 },
    { start: 0.36, hz: 1567.98, decay: 0.52, gain: 0.2 },
  ];
  let bassPhase = 0;
  for (let i = 0; i < n; i++) {
    const t = i / sr;
    const bf = 98 + 60 * Math.exp(-t / 0.05);
    bassPhase += (2 * Math.PI * bf) / sr;
    let sig = Math.sin(bassPhase) * expEnv(t, 0.005, 0.3) * 0.55;
    for (const note of chord) {
      if (t >= note.start) {
        const td = t - note.start;
        sig +=
          (Math.sin(2 * Math.PI * note.hz * td) * 0.62 +
            Math.sin(2 * Math.PI * note.hz * 2 * td) * 0.24 +
            Math.sin(2 * Math.PI * note.hz * 3 * td) * 0.1) *
          expEnv(td, 0.008, note.decay) *
          note.gain;
      }
    }
    out[i] = softClip(sig, 1.45);
  }
  return normalizePeak(smoothFadeEdges(out, sr, 0.004, 0.08), 0.94);
}

// ---------- L2 SEAMLESS LOOP BGM SYNTHESIZERS ----------

function synthBgmLobby(sr: number): Float32Array {
  // 12.0s exact seamless loop (4 bars at 80 BPM, 3.0s per bar)
  const dur = 12.0;
  const n = Math.floor(sr * dur);
  const out = new Float32Array(n);
  // Chord progression: Dm -> Bb -> F -> C
  const barRoots = [38, 34, 41, 36]; // D2, Bb1, F2, C2
  const padChords = [
    [50, 53, 57, 62], // Dm
    [46, 50, 53, 58], // Bb
    [48, 53, 57, 60], // F
    [48, 52, 55, 60], // C
  ];
  const arpNotes = [62, 65, 69, 65, 62, 69, 72, 69]; // D minor dreamy pulse

  const stepSec = 0.375; // 8th note at 80 BPM
  const totalSteps = Math.round(dur / stepSec);

  // Synthesize with wrap-around accumulation so tail blends seamlessly into sample 0
  for (let bar = 0; bar < 4; bar++) {
    const barStart = bar * 3.0;
    const rootHz = midiToHz(barRoots[bar]);
    const chordHz = padChords[bar].map(midiToHz);
    const barSamples = Math.floor(3.4 * sr); // slight overlap wrapped around
    for (let j = 0; j < barSamples; j++) {
      const tl = j / sr;
      const env = Math.sin(Math.PI * clamp(tl / 3.4, 0, 1)) ** 0.85;
      const idx = (Math.floor(barStart * sr) + j) % n;
      // Warm analog sub drone
      const sub = (Math.sin(2 * Math.PI * rootHz * tl) * 0.42 + Math.sin(2 * Math.PI * rootHz * 2 * tl) * 0.14) * env;
      // Lush atmospheric pad
      let pad = 0;
      for (let c = 0; c < chordHz.length; c++) {
        const detune = 1 + (c % 2 === 0 ? 0.002 : -0.002);
        pad += Math.sin(2 * Math.PI * chordHz[c] * detune * tl) * 0.11;
      }
      out[idx] += (sub + pad * env) * 0.65;
    }
  }

  // Subtle dark ambient synth pulse
  for (let s = 0; s < totalSteps; s++) {
    const stepStart = s * stepSec;
    const hz = midiToHz(arpNotes[s % arpNotes.length]);
    const noteSamples = Math.floor(0.45 * sr);
    for (let j = 0; j < noteSamples; j++) {
      const td = j / sr;
      const idx = (Math.floor(stepStart * sr) + j) % n;
      const env = expEnv(td, 0.012, 0.16);
      const tone = Math.sin(2 * Math.PI * hz * td) * 0.18 + Math.sin(2 * Math.PI * hz * 2 * td) * 0.05;
      out[idx] += tone * env;
    }
  }

  // Gentle industrial heartbeat pulse on beat 1 & 3
  const beatSec = 0.75;
  const totalBeats = Math.round(dur / beatSec);
  for (let b = 0; b < totalBeats; b++) {
    if (b % 2 !== 0) continue;
    const startIdx = Math.floor(b * beatSec * sr);
    const kickLen = Math.floor(0.22 * sr);
    let kp = 0;
    for (let j = 0; j < kickLen; j++) {
      const td = j / sr;
      const f = 46 + 74 * Math.exp(-td / 0.03);
      kp += (2 * Math.PI * f) / sr;
      out[(startIdx + j) % n] += Math.sin(kp) * expEnv(td, 0.003, 0.085) * 0.34;
    }
  }

  for (let i = 0; i < n; i++) out[i] = softClip(out[i], 1.25);
  return normalizePeak(out, 0.88);
}

function synthBgmBattle(sr: number): Float32Array {
  // 12.8s exact seamless loop (8 bars at 150 BPM: 1 beat = 0.4s, 1 bar = 1.6s, 8 bars = 12.8s)
  const dur = 12.8;
  const n = Math.floor(sr * dur);
  const out = new Float32Array(n);
  const rng = createNoiseRng(202);
  const beatSec = 0.4;
  const sixteenthSec = beatSec / 4; // 0.1s
  const totalSixteenths = Math.round(dur / sixteenthSec); // 128

  // 8-bar cyberpunk industrial D minor / Phrygian progression
  const barBassMidi = [38, 38, 39, 36, 38, 38, 41, 40]; // D2, D2, Eb2, C2, D2, D2, F2, E2
  const leadRiff = [62, 65, 69, 62, 70, 69, 65, 64, 62, 65, 69, 74, 72, 69, 65, 64];

  // Pre-build short filtered noise bursts for snare & hi-hat
  const hatNoise = highPass(
    Float32Array.from({ length: Math.floor(0.06 * sr) }, () => rng()),
    sr,
    5800,
  );
  const snareNoise = highPass(
    lowPass(
      Float32Array.from({ length: Math.floor(0.15 * sr) }, () => rng()),
      sr,
      4600,
    ),
    sr,
    900,
  );

  for (let step = 0; step < totalSixteenths; step++) {
    const startIdx = Math.floor(step * sixteenthSec * sr);
    const bar = Math.floor(step / 16);
    const stepInBar = step % 16;

    // 1. Driving four-on-the-floor + syncopated industrial kick
    if (stepInBar === 0 || stepInBar === 4 || stepInBar === 8 || stepInBar === 12 || stepInBar === 14) {
      const kLen = Math.floor(0.16 * sr);
      let kp = 0;
      const accent = stepInBar === 14 ? 0.65 : 1.0;
      for (let j = 0; j < kLen; j++) {
        const td = j / sr;
        const f = 48 + 135 * Math.exp(-td / 0.022);
        kp += (2 * Math.PI * f) / sr;
        out[(startIdx + j) % n] += Math.sin(kp) * expEnv(td, 0.001, 0.055) * 0.68 * accent;
      }
    }

    // 2. Punchy industrial snare on beats 2 & 4 (step 4 & 12)
    if (stepInBar === 4 || stepInBar === 12) {
      for (let j = 0; j < snareNoise.length; j++) {
        const td = j / sr;
        const body = Math.sin(2 * Math.PI * (190 - 60 * td) * td) * expEnv(td, 0.001, 0.04) * 0.32;
        const wire = snareNoise[j] * expEnv(td, 0.001, 0.06) * 0.48;
        out[(startIdx + j) % n] += body + wire;
      }
    }

    // 3. Crisp 16th hi-hat groove
    const hatGain = stepInBar % 4 === 2 ? 0.24 : stepInBar % 2 === 1 ? 0.14 : 0.09;
    for (let j = 0; j < hatNoise.length; j++) {
      const td = j / sr;
      out[(startIdx + j) % n] += hatNoise[j] * expEnv(td, 0.0005, 0.018) * hatGain;
    }

    // 4. Driving gritty 16th cyberpunk bassline (octave jump on offbeats)
    const bassMidi = barBassMidi[bar] + (stepInBar % 4 === 2 ? 12 : 0);
    const bassHz = midiToHz(bassMidi);
    const bLen = Math.floor(0.12 * sr);
    for (let j = 0; j < bLen; j++) {
      const td = j / sr;
      const env = expEnv(td, 0.002, 0.055);
      // Warm saw-like bass with controlled upper harmonics
      const wave =
        Math.sin(2 * Math.PI * bassHz * td) * 0.55 +
        Math.sin(2 * Math.PI * bassHz * 2 * td) * 0.28 +
        Math.sin(2 * Math.PI * bassHz * 3 * td) * 0.14;
      out[(startIdx + j) % n] += wave * env * 0.42;
    }

    // 5. Urgent staccato synth lead arpeggio on 8th notes (bars 3..8 build tension)
    if (step % 2 === 0 && (bar >= 2 || stepInBar < 8)) {
      const noteMidi = leadRiff[(step / 2) % leadRiff.length] + (bar >= 6 ? 12 : 0);
      const leadHz = midiToHz(noteMidi);
      const lLen = Math.floor(0.18 * sr);
      const leadGain = bar >= 4 ? 0.22 : 0.16;
      for (let j = 0; j < lLen; j++) {
        const td = j / sr;
        const env = expEnv(td, 0.004, 0.07);
        const tone =
          Math.sin(2 * Math.PI * leadHz * td) * 0.65 +
          Math.sin(2 * Math.PI * leadHz * 2 * td) * 0.24 +
          Math.sin(2 * Math.PI * leadHz * 3 * td) * 0.08;
        out[(startIdx + j) % n] += tone * env * leadGain;
      }
    }
  }

  for (let i = 0; i < n; i++) out[i] = softClip(out[i], 1.45);
  return normalizePeak(out, 0.9);
}

const TRACKS: readonly TrackSpec[] = [
  // L1 SFX (-14 LUFS gun/hit/UI & elemental cast/defense)
  {
    id: 'gun_fire',
    tier: 'L1',
    category: 'sfx',
    targetLufs: -14,
    bitrateKbps: 96,
    channels: 1,
    durationSec: 0.13,
    description: '先锋步枪动能脉冲射击',
    synthesize: synthGunFire,
  },
  {
    id: 'hit_soft',
    tier: 'L1',
    category: 'sfx',
    targetLufs: -14,
    bitrateKbps: 96,
    channels: 1,
    durationSec: 0.09,
    description: '常规弹道命中反馈',
    synthesize: synthHitSoft,
  },
  {
    id: 'hit_crit',
    tier: 'L1',
    category: 'sfx',
    targetLufs: -14,
    bitrateKbps: 96,
    channels: 1,
    durationSec: 0.19,
    description: '暴击/秒杀高光清脆和音',
    synthesize: synthHitCrit,
  },
  {
    id: 'fire_boom',
    tier: 'L1',
    category: 'sfx',
    targetLufs: -11,
    bitrateKbps: 96,
    channels: 1,
    durationSec: 0.52,
    description: '温压弹与爆裂低频冲击爆炸',
    synthesize: synthFireBoom,
  },
  {
    id: 'ice_crack',
    tier: 'L1',
    category: 'sfx',
    targetLufs: -14,
    bitrateKbps: 96,
    channels: 1,
    durationSec: 0.3,
    description: '干冰弹贯穿与冰晶碎裂',
    synthesize: synthIceCrack,
  },
  {
    id: 'emp_zap',
    tier: 'L1',
    category: 'sfx',
    targetLufs: -14,
    bitrateKbps: 96,
    channels: 1,
    durationSec: 0.26,
    description: '电磁穿刺与高压连锁电弧',
    synthesize: synthEmpZap,
  },
  {
    id: 'beam_hum',
    tier: 'L1',
    category: 'sfx',
    targetLufs: -14,
    bitrateKbps: 96,
    channels: 1,
    durationSec: 0.38,
    description: '高能射线聚焦激光嗡鸣',
    synthesize: synthBeamHum,
  },
  {
    id: 'cyclone_whoosh',
    tier: 'L1',
    category: 'sfx',
    targetLufs: -14,
    bitrateKbps: 96,
    channels: 1,
    durationSec: 0.44,
    description: '旋风加农气旋涡流呼啸',
    synthesize: synthCycloneWhoosh,
  },
  {
    id: 'wall_hit',
    tier: 'L1',
    category: 'sfx',
    targetLufs: -14,
    bitrateKbps: 96,
    channels: 1,
    durationSec: 0.24,
    description: '防线城墙受击装甲闷响',
    synthesize: synthWallHit,
  },
  {
    id: 'emergency_pulse',
    tier: 'L1',
    category: 'sfx',
    targetLufs: -11,
    bitrateKbps: 96,
    channels: 1,
    durationSec: 0.78,
    description: '紧急防线脉冲蓄能与全图击退冲击波',
    synthesize: synthEmergencyPulse,
  },
  {
    id: 'level_up',
    tier: 'L1',
    category: 'sfx',
    targetLufs: -11,
    bitrateKbps: 96,
    channels: 1,
    durationSec: 0.56,
    description: '局内升级三选一清脆琶音',
    synthesize: synthLevelUp,
  },
  {
    id: 'synergy_burst',
    tier: 'L1',
    category: 'sfx',
    targetLufs: -11,
    bitrateKbps: 96,
    channels: 1,
    durationSec: 0.82,
    description: '金色元素协同进化强力和弦',
    synthesize: synthSynergyBurst,
  },
  {
    id: 'boss_alarm',
    tier: 'L1',
    category: 'sfx',
    targetLufs: -11,
    bitrateKbps: 96,
    channels: 1,
    durationSec: 0.96,
    description: '章节 Boss 降临双脉冲防空警报',
    synthesize: synthBossAlarm,
  },
  {
    id: 'ui_click',
    tier: 'L1',
    category: 'sfx',
    targetLufs: -14,
    bitrateKbps: 96,
    channels: 1,
    durationSec: 0.065,
    description: '战术界面轻量点击音效',
    synthesize: synthUiClick,
  },
  {
    id: 'chest_open',
    tier: 'L1',
    category: 'sfx',
    targetLufs: -14,
    bitrateKbps: 96,
    channels: 1,
    durationSec: 0.44,
    description: '军需补给箱开启机械锁与和弦',
    synthesize: synthChestOpen,
  },
  {
    id: 'chest_mythic',
    tier: 'L1',
    category: 'sfx',
    targetLufs: -11,
    bitrateKbps: 96,
    channels: 1,
    durationSec: 0.96,
    description: '红光神话出货/胜局高光凯旋号角',
    synthesize: synthChestMythic,
  },

  // L2 Seamless Loop BGMs (-18 LUFS)
  {
    id: 'bgm_lobby',
    tier: 'L2',
    category: 'bgm',
    targetLufs: -18,
    bitrateKbps: 80,
    channels: 1,
    durationSec: 12.0,
    description: '末日基地深沉电子氛围循环 BGM（12.0s 无缝循环）',
    synthesize: synthBgmLobby,
  },
  {
    id: 'bgm_battle',
    tier: 'L2',
    category: 'bgm',
    targetLufs: -18,
    bitrateKbps: 80,
    channels: 1,
    durationSec: 12.8,
    description: '尸潮激战工业合成节拍循环 BGM（12.8s 无缝循环）',
    synthesize: synthBgmBattle,
  },
];

function encodeWithLoudnorm(
  wavPath: string,
  mp3Path: string,
  targetLufs: LoudnessTier,
  bitrateKbps: number,
  channels: 1 | 2,
): void {
  // Single-pass EBU R128 loudness normalization + compact MP3 encoding
  const filter = `loudnorm=I=${targetLufs}:TP=-1.0:LRA=7,alimiter=limit=0.85:attack=1:release=25:level=disabled`;
  execFileSync(
    FFMPEG_BIN,
    [
      '-y',
      '-hide_banner',
      '-loglevel',
      'error',
      '-i',
      wavPath,
      '-af',
      filter,
      '-ar',
      String(SAMPLE_RATE),
      '-ac',
      String(channels),
      '-c:a',
      'libmp3lame',
      '-b:a',
      `${bitrateKbps}k`,
      '-write_xing',
      '0',
      mp3Path,
    ],
    { stdio: 'inherit' },
  );
}

function main(): void {
  mkdirSync(OUTPUT_DIR, { recursive: true });
  mkdirSync(dirname(MANIFEST_PATH), { recursive: true });

  const scratchDir = join(tmpdir(), `deadfire-audio-build-${process.pid}`);
  mkdirSync(scratchDir, { recursive: true });

  const entries: AudioSourceEntry[] = [];
  let l1TotalBytes = 0;

  try {
    console.log(`[build-audio] Using ffmpeg: ${FFMPEG_BIN}`);
    for (const track of TRACKS) {
      const wavPath = join(scratchDir, `${track.id}.wav`);
      const mp3Path = join(OUTPUT_DIR, `${track.id}.mp3`);

      const pcm = track.synthesize(SAMPLE_RATE);
      writeMonoWav(wavPath, pcm, SAMPLE_RATE);
      encodeWithLoudnorm(wavPath, mp3Path, track.targetLufs, track.bitrateKbps, track.channels);

      const bytes = statSync(mp3Path).size;
      if (track.tier === 'L1') {
        l1TotalBytes += bytes;
      } else if (bytes > L2_BGM_MAX_SINGLE_BYTES) {
        throw new Error(
          `L2 BGM "${track.id}.mp3" exceeds ${L2_BGM_MAX_SINGLE_BYTES} bytes (got ${bytes} bytes)`,
        );
      }

      entries.push({
        id: track.id,
        file: `public/audio/${track.id}.mp3`,
        tier: track.tier,
        category: track.category,
        source: 'procedural-deadfire-v1',
        license: 'Original / Proprietary (Deadfire)',
        targetLufs: track.targetLufs,
        truePeakDbtp: -1.0,
        lra: 7,
        durationSec: track.durationSec,
        bytes,
        description: track.description,
      });
    }
  } finally {
    rmSync(scratchDir, { recursive: true, force: true });
  }

  if (l1TotalBytes > L1_SFX_MAX_TOTAL_BYTES) {
    throw new Error(
      `L1 SFX total size ${l1TotalBytes} bytes exceeds budget ${L1_SFX_MAX_TOTAL_BYTES} bytes!`,
    );
  }

  const manifest = {
    schemaVersion: 1,
    generator: 'scripts/build-audio.ts',
    source: 'procedural-deadfire-v1',
    license: 'Original / Proprietary (Deadfire)',
    loudnessStandards: {
      gunHitUi: { targetLufs: -14, truePeakDbtp: -1.0, lra: 7 },
      explosionSpecial: { targetLufs: -11, truePeakDbtp: -1.0, lra: 7 },
      bgmLoop: { targetLufs: -18, truePeakDbtp: -1.0, lra: 7 },
    },
    budgets: {
      l1SfxMaxBytes: L1_SFX_MAX_TOTAL_BYTES,
      l1SfxActualBytes: l1TotalBytes,
      l2BgmMaxSingleBytes: L2_BGM_MAX_SINGLE_BYTES,
    },
    tracks: entries,
  };

  writeFileSync(MANIFEST_PATH, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');

  console.log('\n[build-audio] Generated audio assets:');
  for (const e of entries) {
    console.log(
      `  [${e.tier}] ${e.id.padEnd(16)} ${String(e.targetLufs).padStart(3)} LUFS  ${(e.bytes / 1024).toFixed(1).padStart(6)} KB  (${e.durationSec.toFixed(2)}s)`,
    );
  }
  const l2TotalBytes = entries
    .filter((e) => e.tier === 'L2')
    .reduce((acc, e) => acc + e.bytes, 0);
  console.log(
    `\n[build-audio] L1 SFX total: ${(l1TotalBytes / 1024).toFixed(1)} KB / ${(L1_SFX_MAX_TOTAL_BYTES / 1024).toFixed(0)} KB budget`,
  );
  console.log(`[build-audio] L2 BGM total: ${(l2TotalBytes / 1024).toFixed(1)} KB (each <= 180 KB)`);
  console.log(`[build-audio] Wrote manifest: ${MANIFEST_PATH}`);
}

main();
