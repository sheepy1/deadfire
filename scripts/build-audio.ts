import { execFileSync, spawnSync } from 'node:child_process';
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
const L1_SFX_TARGET_MAX_BYTES = 180 * 1024;
const L1_SFX_HARD_MAX_BYTES = 200 * 1024;
const L2_BGM_MAX_SINGLE_BYTES = 180 * 1024;
const SOURCE_TAG = 'procedural-deadfire-v2' as const;

type LoudnessTier = -14 | -11 | -18;

interface StereoBuffer {
  left: Float32Array;
  right: Float32Array;
}

type SynthOutput = Float32Array | StereoBuffer;

interface TrackSpec {
  id: string;
  tier: 'L1' | 'L2';
  category: 'sfx' | 'bgm';
  targetLufs: LoudnessTier;
  bitrateKbps: number;
  channels: 1 | 2;
  durationSec: number;
  description: string;
  synthesize: (sr: number) => SynthOutput;
}

interface AudioSourceEntry {
  id: string;
  file: string;
  tier: 'L1' | 'L2';
  category: 'sfx' | 'bgm';
  source: typeof SOURCE_TAG;
  license: string;
  targetLufs: LoudnessTier;
  measuredLufs: number | null;
  truePeakDbtp: number;
  measuredTruePeakDbtp: number;
  lra: number;
  bitrateKbps: number;
  channels: 1 | 2;
  durationSec: number;
  bytes: number;
  description: string;
}

interface LoudnormStats {
  inputI: number;
  inputTp: number;
  inputLra: number;
  inputThresh: number;
  targetOffset: number;
}

// ============================================================================
// CORE DETERMINISTIC DSP PRIMITIVES
// ============================================================================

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

function isStereo(buf: SynthOutput): buf is StereoBuffer {
  return !(buf instanceof Float32Array);
}

function softClip(x: number, drive = 1.4): number {
  return Math.tanh(x * drive) / Math.tanh(drive);
}

/**
 * Asymmetric warm tube/tape saturation: enriches 2nd + 3rd harmonics so
 * 45-120 Hz bass punch remains audible & visceral on small speakers too.
 */
function warmSaturate(x: number, drive = 1.6, bias = 0.08): number {
  const shifted = x * drive + bias;
  const zeroVal = Math.tanh(bias);
  return (Math.tanh(shifted) - zeroVal) / Math.tanh(drive);
}

function expEnv(t: number, attack: number, decay: number): number {
  if (t < 0) return 0;
  if (t < attack) return attack > 0 ? t / attack : 1;
  return Math.exp(-(t - attack) / Math.max(0.0005, decay));
}

function midiToHz(midi: number): number {
  return 440 * Math.pow(2, (midi - 69) / 12);
}

/** Alias-free PolyBLEP correction for sharp oscillator transitions */
function polyBlep(t: number, dt: number): number {
  if (t < dt) {
    const u = t / dt;
    return u + u - u * u - 1;
  }
  if (t > 1 - dt) {
    const u = (t - 1) / dt;
    return u * u + u + u + 1;
  }
  return 0;
}

function polyBlepSaw(phase01: number, dt: number): number {
  const p = phase01 - Math.floor(phase01);
  return 2 * p - 1 - polyBlep(p, dt);
}

function polyBlepPulse(phase01: number, dt: number, pw = 0.5): number {
  const p = phase01 - Math.floor(phase01);
  let val = p < pw ? 1 : -1;
  val += polyBlep(p, dt);
  val -= polyBlep((p + 1 - pw) % 1, dt);
  return val;
}

/** Generate white noise array */
function makeWhiteNoise(n: number, seed: number): Float32Array {
  const rng = createNoiseRng(seed);
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) out[i] = rng();
  return out;
}

/** Paul Kellet's refined 1/f pink noise for natural explosions, fire, and wind */
function makePinkNoise(n: number, seed: number): Float32Array {
  const rng = createNoiseRng(seed);
  const out = new Float32Array(n);
  let b0 = 0;
  let b1 = 0;
  let b2 = 0;
  let b3 = 0;
  let b4 = 0;
  let b5 = 0;
  let b6 = 0;
  for (let i = 0; i < n; i++) {
    const w = rng();
    b0 = 0.99886 * b0 + w * 0.0555179;
    b1 = 0.99332 * b1 + w * 0.0750759;
    b2 = 0.96900 * b2 + w * 0.1538520;
    b3 = 0.86650 * b3 + w * 0.3104856;
    b4 = 0.55000 * b4 + w * 0.5329522;
    b5 = -0.7616 * b5 - w * 0.0168980;
    out[i] = (b0 + b1 + b2 + b3 + b4 + b5 + b6 + w * 0.5362) * 0.18;
    b6 = w * 0.115926;
  }
  return out;
}

/** Deep brown/red noise for rolling thunder & subterranean rumble */
function makeBrownNoise(n: number, seed: number): Float32Array {
  const rng = createNoiseRng(seed);
  const out = new Float32Array(n);
  let acc = 0;
  for (let i = 0; i < n; i++) {
    acc = clamp(acc * 0.985 + rng() * 0.14, -1, 1);
    out[i] = acc;
  }
  return biquadHighPass(out, SAMPLE_RATE, 32, 0.707);
}

// ---------- 2ND-ORDER BIQUAD FILTERS (RBJ COOKBOOK) ----------

interface BiquadCoeffs {
  b0: number;
  b1: number;
  b2: number;
  a1: number;
  a2: number;
}

function runBiquad(input: Float32Array, c: BiquadCoeffs): Float32Array {
  const out = new Float32Array(input.length);
  let z1 = 0;
  let z2 = 0;
  const { b0, b1, b2, a1, a2 } = c;
  for (let i = 0; i < input.length; i++) {
    const x = input[i];
    const y = b0 * x + z1;
    z1 = b1 * x - a1 * y + z2;
    z2 = b2 * x - a2 * y;
    out[i] = y;
  }
  return out;
}

function biquadLowPass(input: Float32Array, sr: number, freq: number, q = 0.707): Float32Array {
  const fc = clamp(freq, 20, sr * 0.45);
  const w0 = (2 * Math.PI * fc) / sr;
  const cosW0 = Math.cos(w0);
  const alpha = Math.sin(w0) / (2 * clamp(q, 0.3, 12));
  const a0 = 1 + alpha;
  return runBiquad(input, {
    b0: (1 - cosW0) / (2 * a0),
    b1: (1 - cosW0) / a0,
    b2: (1 - cosW0) / (2 * a0),
    a1: (-2 * cosW0) / a0,
    a2: (1 - alpha) / a0,
  });
}

function biquadHighPass(input: Float32Array, sr: number, freq: number, q = 0.707): Float32Array {
  const fc = clamp(freq, 20, sr * 0.45);
  const w0 = (2 * Math.PI * fc) / sr;
  const cosW0 = Math.cos(w0);
  const alpha = Math.sin(w0) / (2 * clamp(q, 0.3, 12));
  const a0 = 1 + alpha;
  return runBiquad(input, {
    b0: (1 + cosW0) / (2 * a0),
    b1: -(1 + cosW0) / a0,
    b2: (1 + cosW0) / (2 * a0),
    a1: (-2 * cosW0) / a0,
    a2: (1 - alpha) / a0,
  });
}

function biquadBandPass(input: Float32Array, sr: number, freq: number, q = 1.0): Float32Array {
  const fc = clamp(freq, 20, sr * 0.45);
  const w0 = (2 * Math.PI * fc) / sr;
  const cosW0 = Math.cos(w0);
  const alpha = Math.sin(w0) / (2 * clamp(q, 0.3, 18));
  const a0 = 1 + alpha;
  return runBiquad(input, {
    b0: alpha / a0,
    b1: 0,
    b2: -alpha / a0,
    a1: (-2 * cosW0) / a0,
    a2: (1 - alpha) / a0,
  });
}

function biquadPeakingEQ(
  input: Float32Array,
  sr: number,
  freq: number,
  q: number,
  gainDb: number,
): Float32Array {
  const fc = clamp(freq, 20, sr * 0.45);
  const w0 = (2 * Math.PI * fc) / sr;
  const cosW0 = Math.cos(w0);
  const alpha = Math.sin(w0) / (2 * clamp(q, 0.3, 12));
  const A = Math.pow(10, gainDb / 40);
  const a0 = 1 + alpha / A;
  return runBiquad(input, {
    b0: (1 + alpha * A) / a0,
    b1: (-2 * cosW0) / a0,
    b2: (1 - alpha * A) / a0,
    a1: (-2 * cosW0) / a0,
    a2: (1 - alpha / A) / a0,
  });
}

/** Cytomic TPT State-Variable Filter supporting rapid sample-accurate sweeps */
function svfSweep(
  input: Float32Array,
  sr: number,
  mode: 'lp' | 'bp' | 'hp',
  freqFn: (t: number) => number,
  q = 1.5,
): Float32Array {
  const out = new Float32Array(input.length);
  const k = 1 / clamp(q, 0.5, 12);
  let ic1 = 0;
  let ic2 = 0;
  for (let i = 0; i < input.length; i++) {
    const t = i / sr;
    const fc = clamp(freqFn(t), 25, sr * 0.42);
    const g = Math.tan((Math.PI * fc) / sr);
    const a1 = 1 / (1 + g * (g + k));
    const a2 = g * a1;
    const a3 = g * a2;
    const x = input[i];
    const v3 = x - ic2;
    const v1 = a1 * ic1 + a2 * v3;
    const v2 = ic2 + a2 * ic1 + a3 * v3;
    ic1 = 2 * v1 - ic1;
    ic2 = 2 * v2 - ic2;
    out[i] = mode === 'lp' ? v2 : mode === 'bp' ? v1 : x - k * v1 - v2;
  }
  return out;
}

// ---------- SPACE, REVERB & DELAY HELPERS ----------

/** Subtle damped early reflections for crisp tactile space on gunshot/impacts */
function applyMonoEarlyReflections(
  input: Float32Array,
  sr: number,
  wet = 0.14,
  tapsMs: readonly number[] = [11.5, 21.3, 33.7],
): Float32Array {
  const out = new Float32Array(input.length);
  const damped = biquadLowPass(input, sr, 2600, 0.707);
  for (let i = 0; i < input.length; i++) out[i] = input[i];
  for (let k = 0; k < tapsMs.length; k++) {
    const delay = Math.floor((tapsMs[k] / 1000) * sr);
    const gain = (wet / tapsMs.length) * Math.pow(0.76, k) * (k % 2 === 0 ? 1 : -1);
    for (let i = delay; i < input.length; i++) {
      out[i] += damped[i - delay] * gain;
    }
  }
  return out;
}

/** Compact Schroeder stereo reverb with damped comb banks + allpass diffusion */
function applyStereoReverb(
  buf: StereoBuffer,
  sr: number,
  wet = 0.24,
  decay = 0.62,
  dampHz = 5200,
): StereoBuffer {
  const n = buf.left.length;
  const combTimesL = [0.0297, 0.0371, 0.0411, 0.0437];
  const combTimesR = [0.0313, 0.0389, 0.0427, 0.0453];
  const apTimes = [0.0051, 0.0117];

  const runChannel = (src: Float32Array, times: number[]): Float32Array => {
    const acc = new Float32Array(n);
    const dampAlpha = clamp((2 * Math.PI * dampHz) / sr, 0.05, 0.92);
    for (const dt of times) {
      const d = Math.max(16, Math.floor(dt * sr));
      const ring = new Float32Array(d);
      let idx = 0;
      let lp = 0;
      for (let i = 0; i < n; i++) {
        const delayed = ring[idx];
        lp += dampAlpha * (delayed - lp);
        ring[idx] = src[i] + lp * decay;
        acc[i] += delayed * 0.25;
        idx = (idx + 1) % d;
      }
    }
    let sig = acc;
    for (const at of apTimes) {
      const d = Math.max(8, Math.floor(at * sr));
      const ring = new Float32Array(d);
      const next = new Float32Array(n);
      let idx = 0;
      const g = 0.5;
      for (let i = 0; i < n; i++) {
        const bufOut = ring[idx];
        const inp = sig[i];
        next[i] = -g * inp + bufOut;
        ring[idx] = inp + g * bufOut;
        idx = (idx + 1) % d;
      }
      sig = next;
    }
    return sig;
  };

  const revL = runChannel(buf.left, combTimesL);
  const revR = runChannel(buf.right, combTimesR);
  const left = new Float32Array(n);
  const right = new Float32Array(n);
  const dry = 1 - wet * 0.35;
  for (let i = 0; i < n; i++) {
    left[i] = buf.left[i] * dry + (revL[i] * 0.78 + revR[i] * 0.22) * wet;
    right[i] = buf.right[i] * dry + (revR[i] * 0.78 + revL[i] * 0.22) * wet;
  }
  return { left, right };
}

/** Modulo-wrapped ping-pong stereo delay for seamless BGM loops (zero boundary click) */
function addWrappedPingPongDelay(
  sendL: Float32Array,
  sendR: Float32Array,
  dest: StereoBuffer,
  delaySamples: number,
  feedback: number,
  wet: number,
  taps = 5,
): void {
  const n = dest.left.length;
  let g = wet;
  for (let tap = 1; tap <= taps; tap++) {
    const offset = (tap * delaySamples) % n;
    const swap = tap % 2 === 1;
    const srcA = swap ? sendR : sendL;
    const srcB = swap ? sendL : sendR;
    for (let i = 0; i < n; i++) {
      const dstIdx = (i + offset) % n;
      dest.left[dstIdx] += srcA[i] * g;
      dest.right[dstIdx] += srcB[i] * g;
    }
    g *= feedback;
  }
}

/** Feed-forward studio bus compressor for tight commercial arcade punch & controlled crest factor */
function compressMono(
  input: Float32Array,
  sr: number,
  thresholdDb = -10,
  ratio = 3.5,
  attackMs = 2,
  releaseMs = 50,
): Float32Array {
  const out = new Float32Array(input.length);
  const atkCoef = Math.exp(-1 / Math.max(1, (attackMs / 1000) * sr));
  const relCoef = Math.exp(-1 / Math.max(1, (releaseMs / 1000) * sr));
  let env = 0;
  for (let i = 0; i < input.length; i++) {
    const absX = Math.abs(input[i]);
    env = absX > env ? atkCoef * env + (1 - atkCoef) * absX : relCoef * env + (1 - relCoef) * absX;
    const envDb = 20 * Math.log10(Math.max(env, 1e-6));
    const gainDb = envDb > thresholdDb ? (thresholdDb - envDb) * (1 - 1 / ratio) : 0;
    out[i] = input[i] * Math.pow(10, gainDb / 20);
  }
  return out;
}

/** Stereo-linked bus compressor (preserves exact stereo imaging while tightening punch) */
function compressStereo(
  buf: StereoBuffer,
  sr: number,
  thresholdDb = -10,
  ratio = 3.0,
  attackMs = 2,
  releaseMs = 55,
): StereoBuffer {
  const n = buf.left.length;
  const left = new Float32Array(n);
  const right = new Float32Array(n);
  const atkCoef = Math.exp(-1 / Math.max(1, (attackMs / 1000) * sr));
  const relCoef = Math.exp(-1 / Math.max(1, (releaseMs / 1000) * sr));
  let env = 0;
  for (let i = 0; i < n; i++) {
    const peak = Math.max(Math.abs(buf.left[i]), Math.abs(buf.right[i]));
    env = peak > env ? atkCoef * env + (1 - atkCoef) * peak : relCoef * env + (1 - relCoef) * peak;
    const envDb = 20 * Math.log10(Math.max(env, 1e-6));
    const gain = envDb > thresholdDb ? Math.pow(10, ((thresholdDb - envDb) * (1 - 1 / ratio)) / 20) : 1;
    left[i] = buf.left[i] * gain;
    right[i] = buf.right[i] * gain;
  }
  return { left, right };
}

function smoothFadeEdgesMono(
  buf: Float32Array,
  sr: number,
  fadeInSec = 0.002,
  fadeOutSec = 0.015,
): Float32Array {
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

function smoothFadeEdgesStereo(
  buf: StereoBuffer,
  sr: number,
  fadeInSec = 0.002,
  fadeOutSec = 0.02,
): StereoBuffer {
  smoothFadeEdgesMono(buf.left, sr, fadeInSec, fadeOutSec);
  smoothFadeEdgesMono(buf.right, sr, fadeInSec, fadeOutSec);
  return buf;
}

function removeDcMono(buf: Float32Array): Float32Array {
  let mean = 0;
  for (let i = 0; i < buf.length; i++) mean += buf[i];
  mean /= Math.max(1, buf.length);
  for (let i = 0; i < buf.length; i++) buf[i] -= mean;
  return buf;
}

function normalizePeakMono(buf: Float32Array, peak = 0.92): Float32Array {
  removeDcMono(buf);
  let maxAbs = 0;
  for (let i = 0; i < buf.length; i++) {
    const a = Math.abs(buf[i]);
    if (a > maxAbs) maxAbs = a;
  }
  if (maxAbs > 1e-6) {
    const scale = peak / maxAbs;
    for (let i = 0; i < buf.length; i++) buf[i] *= scale;
  }
  return buf;
}

function normalizePeakStereo(buf: StereoBuffer, peak = 0.92): StereoBuffer {
  removeDcMono(buf.left);
  removeDcMono(buf.right);
  let maxAbs = 0;
  for (let i = 0; i < buf.left.length; i++) {
    const a = Math.abs(buf.left[i]);
    const b = Math.abs(buf.right[i]);
    if (a > maxAbs) maxAbs = a;
    if (b > maxAbs) maxAbs = b;
  }
  if (maxAbs > 1e-6) {
    const scale = peak / maxAbs;
    for (let i = 0; i < buf.left.length; i++) {
      buf.left[i] *= scale;
      buf.right[i] *= scale;
    }
  }
  return buf;
}

/** Add a mono sample value to stereo buffer with constant-power panning (-1..+1) */
function panGains(pan: number): [number, number] {
  const p = clamp(pan, -1, 1);
  const angle = ((p + 1) * Math.PI) / 4;
  return [Math.cos(angle), Math.sin(angle)];
}

/** Write 16-bit PCM WAV (mono or stereo) */
function writeWav(filePath: string, data: SynthOutput, sr: number): void {
  const stereo = isStereo(data);
  const channels = stereo ? 2 : 1;
  const numFrames = stereo ? data.left.length : data.length;
  const dataBytes = numFrames * channels * 2;
  const buffer = Buffer.alloc(44 + dataBytes);

  buffer.write('RIFF', 0);
  buffer.writeUInt32LE(36 + dataBytes, 4);
  buffer.write('WAVE', 8);
  buffer.write('fmt ', 12);
  buffer.writeUInt32LE(16, 16);
  buffer.writeUInt16LE(1, 20); // PCM
  buffer.writeUInt16LE(channels, 22);
  buffer.writeUInt32LE(sr, 24);
  buffer.writeUInt32LE(sr * channels * 2, 28);
  buffer.writeUInt16LE(channels * 2, 32);
  buffer.writeUInt16LE(16, 34);
  buffer.write('data', 36);
  buffer.writeUInt32LE(dataBytes, 40);

  if (stereo) {
    for (let i = 0; i < numFrames; i++) {
      const l = clamp(data.left[i], -1, 1);
      const r = clamp(data.right[i], -1, 1);
      buffer.writeInt16LE(Math.round(l * 32767), 44 + i * 4);
      buffer.writeInt16LE(Math.round(r * 32767), 44 + i * 4 + 2);
    }
  } else {
    for (let i = 0; i < numFrames; i++) {
      const s = clamp(data[i], -1, 1);
      buffer.writeInt16LE(Math.round(s * 32767), 44 + i * 2);
    }
  }
  writeFileSync(filePath, buffer);
}

// ============================================================================
// L1 COMMERCIAL-GRADE ARCADE COMBAT SFX SYNTHESIZERS (16 TRACKS)
// ============================================================================

/**
 * 1. gun_fire (0.15s, -14 LUFS)
 * - Transient mechanical metal bolt click (2.5-5 kHz crisp impact, zero electronic beep)
 * - Tight 120 Hz muzzle chest punch with warm 2nd/3rd harmonic saturation
 * - Supersonic gunpowder crack + damped early-reflection battlefield body
 */
function synthGunFire(sr: number): Float32Array {
  const dur = 0.15;
  const n = Math.floor(sr * dur);
  const out = new Float32Array(n);

  const white = makeWhiteNoise(n, 1011);
  const pink = makePinkNoise(n, 1012);

  // Layer A: Crisp mechanical bolt click band (2.5 - 5.2 kHz)
  const boltNoise = biquadBandPass(white, sr, 3750, 1.35);
  // Layer B: Supersonic muzzle crack (1.2 - 6.5 kHz)
  const crackNoise = biquadHighPass(biquadLowPass(white, sr, 6800, 0.75), sr, 1200, 0.75);
  // Layer C: Gas blast body (240 - 1500 Hz)
  const blastBody = biquadHighPass(biquadLowPass(pink, sr, 1550, 0.8), sr, 210, 0.707);

  let punchPhase = 0;
  for (let i = 0; i < n; i++) {
    const t = i / sr;

    // 1. Mechanical metal bolt transient (2.5-5 kHz inharmonic micro-click, 4.5ms decay — no tonal beep!)
    const boltEnv = expEnv(t, 0.00015, 0.0042);
    const metalModes =
      (Math.sin(2 * Math.PI * 2840 * t + 0.4) * 0.44 +
        Math.sin(2 * Math.PI * 3790 * t + 1.7) * 0.42 +
        Math.sin(2 * Math.PI * 4820 * t + 2.5) * 0.34) *
      expEnv(t, 0.0001, 0.003);
    const boltSnap = (boltNoise[i] * 1.32 * boltEnv + metalModes * 0.56) * 0.94;

    // Secondary mechanical chamber latch micro-click at 3.8 ms & cycling reset at 44 ms
    const latch2 =
      t >= 0.0038 ? boltNoise[i] * expEnv(t - 0.0038, 0.0002, 0.0034) * 0.48 : 0;
    const cycleTick =
      t >= 0.044 ? boltNoise[i] * expEnv(t - 0.044, 0.0003, 0.0048) * 0.19 : 0;

    // 2. Tight 120 Hz kinetic muzzle punch (fast transient from 215 Hz settling cleanly at ~118 Hz -> 68 Hz)
    const punchHz = 68 + 54 * Math.exp(-t / 0.028) + 95 * Math.exp(-t / 0.0045);
    punchPhase += (2 * Math.PI * punchHz) / sr;
    const punchEnv = expEnv(t, 0.0005, 0.026);
    const punchBody =
      (Math.sin(punchPhase) * 0.96 + Math.sin(punchPhase * 2) * 0.26) * punchEnv * 1.08;

    // 3. Gunpowder crack + low-mid pressurized blast
    const crack = crackNoise[i] * expEnv(t, 0.0003, 0.013) * 0.8;
    const gas = blastBody[i] * expEnv(t, 0.0015, 0.036) * 0.96;

    out[i] = warmSaturate(boltSnap + latch2 + cycleTick + punchBody + crack + gas, 1.9, 0.06);
  }

  let shaped = applyMonoEarlyReflections(out, sr, 0.13, [12.5, 22.8, 34.2]);
  shaped = biquadPeakingEQ(shaped, sr, 120, 1.3, 3.6);
  shaped = biquadPeakingEQ(shaped, sr, 3850, 1.2, 3.0);
  shaped = biquadHighPass(shaped, sr, 42, 0.707);
  shaped = compressMono(shaped, sr, -9, 2.8, 1.5, 32);
  return normalizePeakMono(smoothFadeEdgesMono(shaped, sr, 0.0006, 0.018), 0.94);
}

/**
 * 2. hit_soft (0.10s, -14 LUFS)
 * - Tight visceral ballistic flesh/armor impact: crisp slap + meaty punch
 */
function synthHitSoft(sr: number): Float32Array {
  const dur = 0.1;
  const n = Math.floor(sr * dur);
  const out = new Float32Array(n);

  const white = makeWhiteNoise(n, 1021);
  const pink = makePinkNoise(n, 1022);
  const slapNoise = biquadBandPass(white, sr, 2650, 1.15);
  const meatNoise = biquadHighPass(biquadLowPass(pink, sr, 1500, 0.8), sr, 240, 0.707);

  let phase = 0;
  for (let i = 0; i < n; i++) {
    const t = i / sr;
    const freq = 66 + 135 * Math.exp(-t / 0.011);
    phase += (2 * Math.PI * freq) / sr;
    const thud = Math.sin(phase) * expEnv(t, 0.0006, 0.021) * 0.96;
    const slap = slapNoise[i] * expEnv(t, 0.0003, 0.0065) * 0.52;
    const crunch = meatNoise[i] * expEnv(t, 0.0008, 0.02) * 0.72;
    out[i] = warmSaturate(thud + slap + crunch, 1.55, 0.05);
  }

  const clean = biquadHighPass(out, sr, 45, 0.707);
  return normalizePeakMono(smoothFadeEdgesMono(clean, sr, 0.0006, 0.014), 0.92);
}

/**
 * 3. hit_crit (0.23s, -14 LUFS)
 * - High-crisp armor-piercing metallic crack + kinetic impact + bright high-shimmer chord
 */
function synthHitCrit(sr: number): Float32Array {
  const dur = 0.23;
  const n = Math.floor(sr * dur);
  const out = new Float32Array(n);

  const white = makeWhiteNoise(n, 1031);
  const pierceNoise = biquadBandPass(white, sr, 4400, 1.4);
  const steelSpark = biquadHighPass(white, sr, 5800, 0.8);

  let punchPhase = 0;
  for (let i = 0; i < n; i++) {
    const t = i / sr;

    // 1. Heavy kinetic armor-break punch
    const punchHz = 74 + 190 * Math.exp(-t / 0.012);
    punchPhase += (2 * Math.PI * punchHz) / sr;
    const punch = (Math.sin(punchPhase) * 0.85 + Math.sin(punchPhase * 2) * 0.2) * expEnv(t, 0.0004, 0.028);

    // 2. Crisp steel armor-piercing transient crack (2.5-6.5 kHz inharmonic ring)
    const metalCrack =
      (Math.sin(2 * Math.PI * 2620 * t) * 0.4 +
        Math.sin(2 * Math.PI * 3890 * t + 0.9) * 0.38 +
        Math.sin(2 * Math.PI * 5380 * t + 1.8) * 0.3) *
      expEnv(t, 0.0002, 0.021);
    const pierceBurst =
      pierceNoise[i] * expEnv(t, 0.0002, 0.013) * 1.12 +
      steelSpark[i] * expEnv(t, 0.0002, 0.02) * 0.44;

    // 3. Crystalline high-register crit shimmer chord (E6 + B6 + E7 + faint G#6 major sheen)
    const ct = Math.max(0, t - 0.005);
    const chimeActive = t >= 0.005 ? 1 : 0;
    const fm = Math.sin(2 * Math.PI * 2637 * ct) * 0.38 * Math.exp(-ct / 0.018);
    const shimmer =
      chimeActive *
      (Math.sin(2 * Math.PI * 1318.51 * ct + fm) * 0.42 +
        Math.sin(2 * Math.PI * 1661.22 * ct) * 0.17 +
        Math.sin(2 * Math.PI * 1975.53 * ct) * 0.34 +
        Math.sin(2 * Math.PI * 2637.02 * ct) * 0.26) *
      expEnv(ct, 0.0012, 0.078);

    out[i] = warmSaturate(punch * 0.86 + metalCrack * 0.8 + pierceBurst * 0.78 + shimmer * 0.65, 1.55, 0.04);
  }

  let shaped = applyMonoEarlyReflections(out, sr, 0.16, [13.2, 24.7]);
  shaped = biquadPeakingEQ(shaped, sr, 4100, 1.3, 3.2);
  shaped = biquadHighPass(shaped, sr, 48, 0.707);
  shaped = compressMono(shaped, sr, -9, 2.8, 1.5, 40);
  return normalizePeakMono(smoothFadeEdgesMono(shaped, sr, 0.0006, 0.024), 0.94);
}

/**
 * 4. fire_boom (0.64s, -11 LUFS)
 * - Heavy 45-85 Hz chest-shaking sub impact + rolling thunder rumble tail + thermobaric fire roar
 */
function synthFireBoom(sr: number): Float32Array {
  const dur = 0.64;
  const n = Math.floor(sr * dur);
  const out = new Float32Array(n);

  const white = makeWhiteNoise(n, 1041);
  const pink = makePinkNoise(n, 1042);
  const brown = makeBrownNoise(n, 1043);
  const sparkRng = createNoiseRng(1044);

  const detCrack = biquadBandPass(white, sr, 2400, 0.85);
  const fireRoar = biquadHighPass(biquadLowPass(pink, sr, 1050, 0.75), sr, 140, 0.707);
  const deepThunder = biquadLowPass(brown, sr, 240, 0.85);
  const emberNoise = biquadHighPass(biquadLowPass(white, sr, 6200, 0.8), sr, 2100, 0.8);

  // Sparse burning debris pop envelope
  const sparkEnv = new Float32Array(n);
  for (let k = 0; k < 24; k++) {
    const start = Math.floor((0.02 + Math.abs(sparkRng()) * 0.42) * sr);
    const len = Math.floor(0.012 * sr);
    const amp = 0.25 + 0.55 * Math.abs(sparkRng());
    for (let j = 0; j < len && start + j < n; j++) {
      sparkEnv[start + j] += expEnv(j / sr, 0.0004, 0.003) * amp;
    }
  }

  let subPhase = 0;
  let slamPhase = 0;
  for (let i = 0; i < n; i++) {
    const t = i / sr;

    // 1. Instant detonation shock crack + sharp mid-bass slam
    const slamHz = 82 + 150 * Math.exp(-t / 0.012);
    slamPhase += (2 * Math.PI * slamHz) / sr;
    const slam = Math.sin(slamPhase) * expEnv(t, 0.0005, 0.032) * 0.72;
    const crack = detCrack[i] * expEnv(t, 0.0004, 0.02) * 0.85;

    // 2. Massive 45-85 Hz chest-thumping sub core (lingers right inside 48-78 Hz!)
    const subHz = 46 + 38 * Math.exp(-t / 0.11) + 18 * Math.exp(-t / 0.025);
    subPhase += (2 * Math.PI * subHz) / sr;
    const subEnv = expEnv(t, 0.002, 0.235);
    const subCore =
      (Math.sin(subPhase) * 1.28 + Math.sin(subPhase * 2) * 0.36 + Math.sin(subPhase * 3) * 0.14) *
      subEnv;

    // 3. Rolling thunder rumble tail with multi-rate turbulent flutter
    const turbulence =
      0.66 +
      0.2 * Math.sin(2 * Math.PI * 6.8 * t + 0.3) +
      0.16 * Math.sin(2 * Math.PI * 13.4 * t + 1.4) +
      0.12 * Math.sin(2 * Math.PI * 21.1 * t);
    const thunder = deepThunder[i] * expEnv(t, 0.008, 0.29) * turbulence * 1.65;
    const roar = fireRoar[i] * expEnv(t, 0.005, 0.22) * (0.78 + 0.22 * turbulence) * 1.18;

    // 4. Shrapnel & fiery ember crackles
    const embers = emberNoise[i] * sparkEnv[i] * expEnv(t, 0.01, 0.26) * 0.52;

    out[i] = warmSaturate(slam + crack + subCore + thunder + roar + embers, 2.2, 0.08);
  }

  let shaped = biquadPeakingEQ(out, sr, 62, 1.1, 4.8);
  shaped = biquadPeakingEQ(shaped, sr, 280, 1.2, -2.0); // remove boxiness
  shaped = biquadHighPass(shaped, sr, 34, 0.707);
  shaped = compressMono(shaped, sr, -12, 4.5, 1.2, 55);
  for (let i = 0; i < shaped.length; i++) shaped[i] = softClip(shaped[i] * 1.28, 1.5);
  return normalizePeakMono(smoothFadeEdgesMono(shaped, sr, 0.0015, 0.055), 0.95);
}

/**
 * 5. ice_crack (0.38s, -14 LUFS, Stereo)
 * - Multi-grain staggered glass/crystal shatter cluster (3-8 kHz micro-impacts) + cryo frost mist
 */
function synthIceCrack(sr: number): StereoBuffer {
  const dur = 0.38;
  const n = Math.floor(sr * dur);
  const left = new Float32Array(n);
  const right = new Float32Array(n);

  const whiteL = makeWhiteNoise(n, 1051);
  const whiteR = makeWhiteNoise(n, 1052);
  const shardNoiseL = biquadHighPass(biquadLowPass(whiteL, sr, 8400, 0.8), sr, 3100, 0.9);
  const shardNoiseR = biquadHighPass(biquadLowPass(whiteR, sr, 8400, 0.8), sr, 3100, 0.9);
  const fractureCrack = biquadBandPass(whiteL, sr, 1850, 1.1);
  const frostMistL = biquadHighPass(biquadLowPass(whiteL, sr, 9500, 0.75), sr, 4200, 0.8);
  const frostMistR = biquadHighPass(biquadLowPass(whiteR, sr, 9500, 0.75), sr, 4200, 0.8);

  // Layer 1: Initial frozen block fracture + centered core thump
  let thumpPhase = 0;
  for (let i = 0; i < n; i++) {
    const t = i / sr;
    const f = 74 + 125 * Math.exp(-t / 0.012);
    thumpPhase += (2 * Math.PI * f) / sr;
    const thump = Math.sin(thumpPhase) * expEnv(t, 0.0005, 0.022) * 0.46;
    const crack = fractureCrack[i] * expEnv(t, 0.0004, 0.018) * 0.62;
    const core = thump + crack;
    left[i] += core;
    right[i] += core;

    // Layer 3: Sub-zero cryo mist exhale
    const mistEnv = expEnv(t, 0.008, 0.115) * 0.28;
    left[i] += frostMistL[i] * mistEnv;
    right[i] += frostMistR[i] * mistEnv;
  }

  // Layer 2: 16 staggered crisp glass/crystal micro-shatter grains across 3.0 - 8.0 kHz
  const rng = createNoiseRng(1059);
  const grainCount = 16;
  for (let g = 0; g < grainCount; g++) {
    const delaySec = g < 4 ? g * 0.0045 : 0.016 + Math.pow((g - 3) / (grainCount - 3), 1.35) * 0.21;
    const startIdx = Math.floor(delaySec * sr);
    const decay = 0.016 + Math.abs(rng()) * 0.044;
    const grainLen = Math.min(n - startIdx, Math.floor(decay * 5 * sr));
    const pan = (g % 2 === 0 ? 1 : -1) * (0.2 + 0.65 * Math.abs(rng()));
    const [gl, gr] = panGains(pan);

    // Clustered glassy inharmonic modes in 3.0 - 7.9 kHz
    const f1 = 3050 + Math.abs(rng()) * 2100;
    const f2 = clamp(f1 * (1.28 + Math.abs(rng()) * 0.26), 3600, 7600);
    const f3 = clamp(f1 * (1.58 + Math.abs(rng()) * 0.3), 4500, 8100);
    const p1 = rng() * Math.PI;
    const p2 = rng() * Math.PI;
    const p3 = rng() * Math.PI;
    const gain = (g < 5 ? 0.34 : 0.22) * (0.75 + 0.35 * Math.abs(rng()));

    for (let j = 0; j < grainLen; j++) {
      const tg = j / sr;
      const env = expEnv(tg, 0.0003, decay);
      const microClick = expEnv(tg, 0.0002, 0.0035);
      const glass =
        (Math.sin(2 * Math.PI * f1 * tg + p1) * 0.46 +
          Math.sin(2 * Math.PI * f2 * tg + p2) * 0.34 +
          Math.sin(2 * Math.PI * f3 * tg + p3) * 0.22) *
        env;
      const idx = startIdx + j;
      const burstL = shardNoiseL[idx] * microClick * 0.55;
      const burstR = shardNoiseR[idx] * microClick * 0.55;
      left[idx] += (glass + burstL) * gain * gl;
      right[idx] += (glass + burstR) * gain * gr;
    }
  }

  for (let i = 0; i < n; i++) {
    left[i] = softClip(left[i], 1.35);
    right[i] = softClip(right[i], 1.35);
  }

  const wet = applyStereoReverb({ left, right }, sr, 0.2, 0.48, 7400);
  wet.left = biquadPeakingEQ(wet.left, sr, 5400, 1.0, 3.2);
  wet.right = biquadPeakingEQ(wet.right, sr, 5400, 1.0, 3.2);
  const glued = compressStereo(wet, sr, -11, 2.6, 1.5, 45);
  return normalizePeakStereo(smoothFadeEdgesStereo(glued, sr, 0.0008, 0.035), 0.93);
}

/**
 * 6. emp_zap (0.32s, -14 LUFS)
 * - Realistic high-voltage arc crackle (short gated noise-impulse modulation)
 * - Down-sweeping gritty plasma sub-bass + transformer buzz
 */
function synthEmpZap(sr: number): Float32Array {
  const dur = 0.32;
  const n = Math.floor(sr * dur);
  const out = new Float32Array(n);

  const white = makeWhiteNoise(n, 1061);
  const arcHigh = biquadHighPass(biquadLowPass(white, sr, 8200, 0.8), sr, 2100, 0.85);
  const arcRes = biquadBandPass(white, sr, 3900, 2.2);

  // Build irregular high-voltage discharge pulse gate (short stochastic spark bursts)
  const rng = createNoiseRng(1062);
  const arcGate = new Float32Array(n);
  const arcTimes = [0.0, 0.009, 0.021, 0.038, 0.056, 0.079, 0.104, 0.132, 0.165, 0.202, 0.242];
  for (let k = 0; k < arcTimes.length; k++) {
    const start = Math.floor(arcTimes[k] * sr);
    const width = 0.004 + Math.abs(rng()) * 0.009;
    const len = Math.min(n - start, Math.floor(width * 3.5 * sr));
    const amp = (1 - k / (arcTimes.length + 2)) * (0.65 + 0.45 * Math.abs(rng()));
    for (let j = 0; j < len; j++) {
      const td = j / sr;
      // Sharp impulse spike at start of each spark + crackling pulse body
      const spike = j < 18 ? (1 - j / 18) * 1.4 : 0;
      arcGate[start + j] += (expEnv(td, 0.0002, width) + spike) * amp;
    }
  }

  let plasmaPhase = 0;
  let carrierPhase = 0;
  let buzzPhase = 0;
  for (let i = 0; i < n; i++) {
    const t = i / sr;

    // 1. High-voltage crackle bursts (short noise pulse modulation)
    const crackle = (arcHigh[i] * 0.72 + arcRes[i] * 0.65) * arcGate[i] * 0.92;

    // 2. Down-sweeping plasma sub-bass (320 Hz -> 52 Hz with aggressive odd-harmonic grit)
    const plasmaHz = 52 + 270 * Math.exp(-t / 0.042);
    plasmaPhase += (2 * Math.PI * plasmaHz) / sr;
    const plasmaSub =
      Math.tanh(Math.sin(plasmaPhase) * 2.2 + Math.sin(plasmaPhase * 3) * 0.45) *
      expEnv(t, 0.001, 0.115) *
      0.85;

    // 3. FM electric whip + jagged 120 Hz mains transformer hum
    const fmMod = Math.sin(2 * Math.PI * 240 * t) * (360 * Math.exp(-t / 0.06));
    const whipHz = 140 + 880 * Math.exp(-t / 0.032) + fmMod;
    carrierPhase += (2 * Math.PI * clamp(whipHz, 60, 4000)) / sr;
    const whip = Math.sin(carrierPhase) * expEnv(t, 0.0008, 0.055) * 0.42;

    buzzPhase += 120 / sr;
    const buzz =
      polyBlepSaw(buzzPhase, 120 / sr) *
      (0.35 + 0.65 * clamp(arcGate[i], 0, 1)) *
      expEnv(t, 0.002, 0.12) *
      0.24;

    out[i] = warmSaturate(crackle + plasmaSub + whip + buzz, 1.75, 0.05);
  }

  let shaped = biquadPeakingEQ(out, sr, 92, 1.2, 3.0);
  shaped = biquadPeakingEQ(shaped, sr, 3800, 1.3, 3.0);
  shaped = biquadHighPass(shaped, sr, 38, 0.707);
  shaped = compressMono(shaped, sr, -11, 3.4, 1.2, 42);
  return normalizePeakMono(smoothFadeEdgesMono(shaped, sr, 0.001, 0.028), 0.94);
}

/**
 * 7. beam_hum (0.42s, -14 LUFS)
 * - Sci-fi high-energy focused particle beam: capacitor ignition + detuned reactor hum + plasma sizzle
 */
function synthBeamHum(sr: number): Float32Array {
  const dur = 0.42;
  const n = Math.floor(sr * dur);
  const out = new Float32Array(n);

  const white = makeWhiteNoise(n, 1071);
  const ionNoise = svfSweep(
    white,
    sr,
    'bp',
    (t) => 1800 + 2600 * Math.sin(Math.PI * clamp(t / dur, 0, 1)),
    2.4,
  );

  let pSub = 0;
  let pA = 0;
  let pB = 0;
  let pChirp = 0;
  for (let i = 0; i < n; i++) {
    const t = i / sr;
    const u = clamp(t / dur, 0, 1);
    const bodyEnv = Math.sin(Math.PI * u) ** 0.55;
    const vibrato = 1 + 0.012 * Math.sin(2 * Math.PI * 26 * t);
    const pulseMod = 0.84 + 0.16 * Math.sin(2 * Math.PI * 38 * t);

    // Capacitor ignition focus chirp (0..45 ms)
    const chirpHz = 540 + 980 * Math.min(1, t / 0.032);
    pChirp += (2 * Math.PI * chirpHz) / sr;
    const ignition = Math.sin(pChirp) * expEnv(t, 0.001, 0.022) * 0.42;

    // Thick detuned reactor beam core
    const fBase = (108 + 24 * Math.exp(-t / 0.06)) * vibrato;
    pSub += (2 * Math.PI * fBase) / sr;
    pA += (fBase * 2) / sr;
    pB += (fBase * 2.011) / sr;

    const sawCore =
      (polyBlepSaw(pA, (fBase * 2) / sr) * 0.34 + polyBlepSaw(pB, (fBase * 2.011) / sr) * 0.34) *
      0.55;
    const harmonics =
      Math.sin(pSub) * 0.62 +
      Math.sin(pSub * 3) * 0.22 +
      Math.sin(pSub * 4) * 0.14;
    const ion = ionNoise[i] * 0.42;

    out[i] = warmSaturate((harmonics + sawCore + ion) * bodyEnv * pulseMod + ignition, 1.5, 0.04);
  }

  let shaped = biquadLowPass(out, sr, 5800, 0.75);
  shaped = biquadPeakingEQ(shaped, sr, 115, 1.3, 2.5);
  shaped = biquadHighPass(shaped, sr, 42, 0.707);
  return normalizePeakMono(smoothFadeEdgesMono(shaped, sr, 0.008, 0.035), 0.91);
}

/**
 * 8. cyclone_whoosh (0.48s, -14 LUFS, Stereo)
 * - True time-varying SVF resonant bandpass vortex sweep + swirling stereo Doppler motion
 */
function synthCycloneWhoosh(sr: number): StereoBuffer {
  const dur = 0.48;
  const n = Math.floor(sr * dur);
  const pinkL = makePinkNoise(n, 1081);
  const pinkR = makePinkNoise(n, 1082);
  const brown = makeBrownNoise(n, 1083);

  const vortexL = svfSweep(
    pinkL,
    sr,
    'bp',
    (t) => {
      const u = clamp(t / dur, 0, 1);
      return 240 + 1320 * Math.sin(Math.PI * u) ** 1.15 + 220 * Math.sin(2 * Math.PI * 5.5 * t);
    },
    2.6,
  );
  const vortexR = svfSweep(
    pinkR,
    sr,
    'bp',
    (t) => {
      const u = clamp(t / dur, 0, 1);
      return 260 + 1300 * Math.sin(Math.PI * u) ** 1.15 + 220 * Math.sin(2 * Math.PI * 5.5 * t + 1.4);
    },
    2.6,
  );
  const lowPressure = biquadLowPass(brown, sr, 240, 0.85);

  const left = new Float32Array(n);
  const right = new Float32Array(n);
  let whistlePhase = 0;
  for (let i = 0; i < n; i++) {
    const t = i / sr;
    const u = clamp(t / dur, 0, 1);
    const bell = Math.sin(Math.PI * u) ** 0.82;
    const rot = Math.sin(2 * Math.PI * 4.8 * t);
    const [pl, pr] = panGains(rot * 0.72);

    const wHz = 360 + 380 * Math.sin(Math.PI * u) + 55 * rot;
    whistlePhase += (2 * Math.PI * wHz) / sr;
    const whistle = Math.sin(whistlePhase) * 0.14 * bell;
    const pressure = lowPressure[i] * (0.72 + 0.28 * Math.abs(rot)) * bell * 0.92;

    left[i] = softClip(pressure + (vortexL[i] * 1.45 + whistle) * bell * pl, 1.35);
    right[i] = softClip(pressure + (vortexR[i] * 1.45 + whistle) * bell * pr, 1.35);
  }

  return normalizePeakStereo(smoothFadeEdgesStereo({ left, right }, sr, 0.015, 0.048), 0.91);
}

/**
 * 9. wall_hit (0.28s, -14 LUFS)
 * - Heavy fortified steel bulkhead impact + concrete debris crunch
 */
function synthWallHit(sr: number): Float32Array {
  const dur = 0.28;
  const n = Math.floor(sr * dur);
  const out = new Float32Array(n);

  const pink = makePinkNoise(n, 1091);
  const debrisNoise = biquadHighPass(biquadLowPass(pink, sr, 2200, 0.8), sr, 260, 0.75);

  let phase = 0;
  for (let i = 0; i < n; i++) {
    const t = i / sr;
    // Deep structural bulkhead shock (130 -> 44 Hz)
    const bassHz = 44 + 88 * Math.exp(-t / 0.022);
    phase += (2 * Math.PI * bassHz) / sr;
    const thump = (Math.sin(phase) * 0.95 + Math.sin(phase * 2) * 0.22) * expEnv(t, 0.0008, 0.082);

    // Fortified steel plate inharmonic modes
    const clang =
      (Math.sin(2 * Math.PI * 268 * t) * 0.42 +
        Math.sin(2 * Math.PI * 447 * t + 0.6) * 0.34 +
        Math.sin(2 * Math.PI * 712 * t + 1.3) * 0.24 +
        Math.sin(2 * Math.PI * 1125 * t + 2.1) * 0.14) *
      expEnv(t, 0.0006, 0.056);

    const debris = debrisNoise[i] * expEnv(t, 0.001, 0.052) * 0.68;
    out[i] = warmSaturate(thump + clang + debris, 1.8, 0.06);
  }

  let shaped = biquadPeakingEQ(out, sr, 65, 1.2, 3.0);
  shaped = biquadHighPass(shaped, sr, 35, 0.707);
  return normalizePeakMono(smoothFadeEdgesMono(shaped, sr, 0.001, 0.03), 0.93);
}

/**
 * 10. emergency_pulse (0.88s, -11 LUFS, Stereo)
 * - Phase 1 (0..0.21s): Sci-fi sub-bass & turbine power charge + brief vacuum drop
 * - Phase 2 (0.21..0.88s): Full-screen EMP shockwave blast (45-80 Hz sub drop + stereo arc ring + shield triad)
 */
function synthEmergencyPulse(sr: number): StereoBuffer {
  const dur = 0.88;
  const n = Math.floor(sr * dur);
  const left = new Float32Array(n);
  const right = new Float32Array(n);

  const whiteL = makeWhiteNoise(n, 1101);
  const whiteR = makeWhiteNoise(n, 1102);
  const brown = makeBrownNoise(n, 1103);

  const riserNoiseL = svfSweep(whiteL, sr, 'bp', (t) => 380 + 4400 * clamp(t / 0.2, 0, 1) ** 1.6, 2.0);
  const riserNoiseR = svfSweep(whiteR, sr, 'bp', (t) => 420 + 4300 * clamp(t / 0.2, 0, 1) ** 1.6, 2.0);
  const shockLow = biquadLowPass(brown, sr, 340, 0.8);
  const arcL = biquadHighPass(biquadLowPass(whiteL, sr, 7200, 0.8), sr, 1900, 0.85);
  const arcR = biquadHighPass(biquadLowPass(whiteR, sr, 7200, 0.8), sr, 1900, 0.85);

  let chargeSubP = 0;
  let chargeTurbP = 0;
  let dropSubP = 0;
  const dropTime = 0.21;

  for (let i = 0; i < n; i++) {
    const t = i / sr;
    let l = 0;
    let r = 0;

    // Phase 1: Sci-fi sub-bass charge-up (0 .. 0.195s) + 15ms vacuum suck-in before detonation!
    if (t < 0.196) {
      const u = t / 0.196;
      const env = Math.pow(u, 1.35) * (t > 0.184 ? (0.196 - t) / 0.012 : 1);
      const subF = 48 + 125 * u * u;
      const turbF = 240 + 1360 * Math.pow(u, 1.85);
      chargeSubP += (2 * Math.PI * subF) / sr;
      chargeTurbP += turbF / sr;
      const subUp = Math.sin(chargeSubP) * 0.52;
      const turb = (polyBlepSaw(chargeTurbP, turbF / sr) * 0.35 + Math.sin(2 * Math.PI * chargeTurbP) * 0.45) * 0.45;
      l += (subUp + turb + riserNoiseL[i] * 0.48) * env;
      r += (subUp + turb + riserNoiseR[i] * 0.48) * env;
    }

    // Phase 2: Full-screen EMP shockwave release (0.21 .. 0.88s)
    if (t >= dropTime) {
      const td = t - dropTime;
      // Massive centered 45-80 Hz sub-bass drop
      const subF = 42 + 125 * Math.exp(-td / 0.085);
      dropSubP += (2 * Math.PI * subF) / sr;
      const subDrop =
        (Math.sin(dropSubP) * 1.15 + Math.sin(dropSubP * 2) * 0.26) * expEnv(td, 0.002, 0.27);
      const rumble = shockLow[i] * expEnv(td, 0.004, 0.24) * 0.95;

      // Wide stereo EMP electric ring-wave crackle
      const arcModL = 0.35 + 0.65 * Math.abs(Math.sin(2 * Math.PI * 46 * td));
      const arcModR = 0.35 + 0.65 * Math.abs(Math.sin(2 * Math.PI * 53 * td + 1.1));
      const empL = arcL[i] * arcModL * expEnv(td, 0.001, 0.165) * 0.72;
      const empR = arcR[i] * arcModR * expEnv(td, 0.001, 0.165) * 0.72;

      // Protective shield restoring chord (D4 - A4 - E5 - F#5 - A5)
      const shieldEnv = expEnv(td, 0.018, 0.34);
      const chordL =
        (Math.sin(2 * Math.PI * 293.66 * td) * 0.26 +
          Math.sin(2 * Math.PI * 440.0 * td * 1.003) * 0.22 +
          Math.sin(2 * Math.PI * 659.25 * td * 0.997) * 0.18 +
          Math.sin(2 * Math.PI * 739.99 * td * 1.004) * 0.2 +
          Math.sin(2 * Math.PI * 880.0 * td) * 0.15) *
        shieldEnv;
      const chordR =
        (Math.sin(2 * Math.PI * 293.66 * td) * 0.26 +
          Math.sin(2 * Math.PI * 440.0 * td * 0.997) * 0.22 +
          Math.sin(2 * Math.PI * 659.25 * td * 1.003) * 0.18 +
          Math.sin(2 * Math.PI * 739.99 * td * 0.996) * 0.2 +
          Math.sin(2 * Math.PI * 880.0 * td) * 0.15) *
        shieldEnv;

      l += subDrop + rumble + empL + chordL;
      r += subDrop + rumble + empR + chordR;
    }

    left[i] = warmSaturate(l, 1.75, 0.05);
    right[i] = warmSaturate(r, 1.75, 0.05);
  }

  const wet = applyStereoReverb({ left, right }, sr, 0.18, 0.56, 5600);
  wet.left = biquadHighPass(biquadPeakingEQ(wet.left, sr, 60, 1.15, 3.6), sr, 32, 0.707);
  wet.right = biquadHighPass(biquadPeakingEQ(wet.right, sr, 60, 1.15, 3.6), sr, 32, 0.707);
  const glued = compressStereo(wet, sr, -11, 3.4, 1.5, 55);
  return normalizePeakStereo(smoothFadeEdgesStereo(glued, sr, 0.002, 0.065), 0.95);
}

/** Helper to render commercial-grade bright bell-brass hybrid celebratory note into stereo buffer */
function addCelebratoryNote(
  buf: StereoBuffer,
  sr: number,
  startSec: number,
  hz: number,
  decaySec: number,
  gain: number,
  pan: number,
  brassMix = 0.28,
): void {
  const n = buf.left.length;
  const startIdx = Math.floor(startSec * sr);
  if (startIdx >= n) return;
  const len = Math.min(n - startIdx, Math.floor((decaySec * 5 + 0.05) * sr));
  const [gl, gr] = panGains(pan);
  const dt1 = (hz * 1.0035) / sr;
  const dt2 = (hz * 0.9965) / sr;
  let p1 = 0;
  let p2 = 0;

  for (let j = 0; j < len; j++) {
    const td = j / sr;
    const env = expEnv(td, 0.004, decaySec);
    // Glassy FM bell attack transient for crystalline commercial mobile sparkle
    const fmIndex = 1.45 * Math.exp(-td / 0.026);
    const bell =
      Math.sin(2 * Math.PI * hz * td + fmIndex * Math.sin(2 * Math.PI * hz * 2.0 * td)) * 0.58 +
      Math.sin(2 * Math.PI * hz * 2.0 * td) * 0.22 * Math.exp(-td / (decaySec * 0.65)) +
      Math.sin(2 * Math.PI * hz * 3.0 * td) * 0.11 * Math.exp(-td / (decaySec * 0.45));

    // Warm detuned brass-pad fullness (filtered harmonic pair)
    p1 += dt1;
    p2 += dt2;
    const brassL = (polyBlepSaw(p1, dt1) * 0.5 + Math.sin(2 * Math.PI * hz * 0.5 * td) * 0.4) * brassMix;
    const brassR = (polyBlepSaw(p2, dt2) * 0.5 + Math.sin(2 * Math.PI * hz * 0.5 * td) * 0.4) * brassMix;

    const idx = startIdx + j;
    buf.left[idx] += (bell + brassL) * env * gain * gl;
    buf.right[idx] += (bell + brassR) * env * gain * gr;
  }
}

/** Add shimmering high-register diamond sparkles for level-up / golden / mythic tails */
function addSparkleCascade(
  buf: StereoBuffer,
  sr: number,
  sparkles: readonly { start: number; hz: number; decay: number; gain: number; pan: number }[],
): void {
  const n = buf.left.length;
  for (const sp of sparkles) {
    const startIdx = Math.floor(sp.start * sr);
    if (startIdx >= n) continue;
    const len = Math.min(n - startIdx, Math.floor(sp.decay * 5 * sr));
    const [gl, gr] = panGains(sp.pan);
    for (let j = 0; j < len; j++) {
      const td = j / sr;
      const env = expEnv(td, 0.001, sp.decay);
      const trem = 0.8 + 0.2 * Math.sin(2 * Math.PI * 16 * td);
      const tone =
        (Math.sin(2 * Math.PI * sp.hz * td) * 0.72 +
          Math.sin(2 * Math.PI * sp.hz * 1.5 * td) * 0.28) *
        env *
        trem *
        sp.gain;
      buf.left[startIdx + j] += tone * gl;
      buf.right[startIdx + j] += tone * gr;
    }
  }
}

/**
 * 11. level_up (0.68s, -11 LUFS, Stereo)
 * - Rich commercial mobile major-9th arpeggio + warm chord foundation + sparkling high-harmonic tail
 */
function synthLevelUp(sr: number): StereoBuffer {
  const dur = 0.68;
  const n = Math.floor(sr * dur);
  const buf: StereoBuffer = { left: new Float32Array(n), right: new Float32Array(n) };

  // Warm punchy bass lift (C3 = 130.81 Hz) + airy chime burst
  const white = makeWhiteNoise(n, 1111);
  const air = biquadHighPass(biquadLowPass(white, sr, 8800, 0.8), sr, 3600, 0.8);
  let bassP = 0;
  for (let i = 0; i < n; i++) {
    const t = i / sr;
    const f = 130.81 + 45 * Math.exp(-t / 0.025);
    bassP += (2 * Math.PI * f) / sr;
    const bass = Math.sin(bassP) * expEnv(t, 0.002, 0.16) * 0.38;
    const shimmerAir = air[i] * expEnv(t, 0.015, 0.14) * 0.09;
    buf.left[i] += bass + shimmerAir;
    buf.right[i] += bass - shimmerAir;
  }

  // Lush ascending Cmaj9 arpeggio (C5 - E5 - G5 - B5 - C6 - E6)
  const notes = [
    { start: 0.0, hz: 523.25, decay: 0.26, gain: 0.36, pan: -0.45 },
    { start: 0.052, hz: 659.25, decay: 0.28, gain: 0.35, pan: 0.35 },
    { start: 0.104, hz: 783.99, decay: 0.3, gain: 0.36, pan: -0.25 },
    { start: 0.156, hz: 987.77, decay: 0.32, gain: 0.3, pan: 0.45 },
    { start: 0.205, hz: 1046.5, decay: 0.38, gain: 0.4, pan: 0.0 },
    { start: 0.255, hz: 1318.51, decay: 0.36, gain: 0.28, pan: 0.22 },
  ];
  for (const nt of notes) {
    addCelebratoryNote(buf, sr, nt.start, nt.hz, nt.decay, nt.gain, nt.pan, 0.22);
  }

  // Sparkling high overtone shimmer tail
  addSparkleCascade(buf, sr, [
    { start: 0.22, hz: 2093.0, decay: 0.16, gain: 0.15, pan: -0.65 },
    { start: 0.27, hz: 2637.02, decay: 0.17, gain: 0.14, pan: 0.65 },
    { start: 0.33, hz: 3135.96, decay: 0.16, gain: 0.12, pan: -0.5 },
    { start: 0.39, hz: 4186.01, decay: 0.15, gain: 0.1, pan: 0.55 },
  ]);

  // Smooth highs of brass component before reverb
  buf.left = biquadLowPass(buf.left, sr, 9500, 0.707);
  buf.right = biquadLowPass(buf.right, sr, 9500, 0.707);
  const wet = applyStereoReverb(buf, sr, 0.26, 0.58, 7200);
  for (let i = 0; i < n; i++) {
    wet.left[i] = softClip(wet.left[i], 1.35);
    wet.right[i] = softClip(wet.right[i], 1.35);
  }
  const glued = compressStereo(wet, sr, -11, 2.8, 2.0, 55);
  return normalizePeakStereo(smoothFadeEdgesStereo(glued, sr, 0.002, 0.055), 0.94);
}

/**
 * 12. synergy_burst (0.94s, -11 LUFS, Stereo)
 * - Golden evolution burst: heroic D-Major-9 brass-bell chord + sub-drop + golden glitter cascade
 */
function synthSynergyBurst(sr: number): StereoBuffer {
  const dur = 0.94;
  const n = Math.floor(sr * dur);
  const buf: StereoBuffer = { left: new Float32Array(n), right: new Float32Array(n) };

  const whiteL = makeWhiteNoise(n, 1121);
  const whiteR = makeWhiteNoise(n, 1122);
  const haloL = biquadHighPass(biquadLowPass(whiteL, sr, 9200, 0.75), sr, 2800, 0.8);
  const haloR = biquadHighPass(biquadLowPass(whiteR, sr, 9200, 0.75), sr, 2800, 0.8);

  // Golden impact bass drop at t=0.045s (D2 = 73.42 Hz) + bright halo burst
  let bassP = 0;
  for (let i = 0; i < n; i++) {
    const t = i / sr;
    if (t < 0.055) {
      // Quick dramatic swell-in
      const u = t / 0.055;
      buf.left[i] += haloL[i] * u * u * 0.35;
      buf.right[i] += haloR[i] * u * u * 0.35;
    }
    if (t >= 0.045) {
      const td = t - 0.045;
      const bf = 73.42 + 65 * Math.exp(-td / 0.038);
      bassP += (2 * Math.PI * bf) / sr;
      const sub = (Math.sin(bassP) * 0.78 + Math.sin(bassP * 2) * 0.22) * expEnv(td, 0.003, 0.26);
      const flashL = haloL[i] * expEnv(td, 0.002, 0.14) * 0.26;
      const flashR = haloR[i] * expEnv(td, 0.002, 0.14) * 0.26;
      buf.left[i] += sub + flashL;
      buf.right[i] += sub + flashR;
    }
  }

  // Heroic rolled D-Major-9 power fanfare (D4 - A4 - D5 - F#5 - A5 - C#6 - E6 - F#6)
  const chord = [
    { start: 0.045, hz: 293.66, decay: 0.48, gain: 0.34, pan: 0.0 },
    { start: 0.075, hz: 440.0, decay: 0.5, gain: 0.32, pan: -0.42 },
    { start: 0.105, hz: 587.33, decay: 0.52, gain: 0.34, pan: 0.42 },
    { start: 0.14, hz: 739.99, decay: 0.54, gain: 0.32, pan: -0.25 },
    { start: 0.175, hz: 880.0, decay: 0.56, gain: 0.31, pan: 0.28 },
    { start: 0.215, hz: 1108.73, decay: 0.5, gain: 0.22, pan: -0.55 },
    { start: 0.25, hz: 1318.51, decay: 0.52, gain: 0.25, pan: 0.55 },
    { start: 0.29, hz: 1479.98, decay: 0.48, gain: 0.21, pan: 0.0 },
  ];
  for (const nt of chord) {
    addCelebratoryNote(buf, sr, nt.start, nt.hz, nt.decay, nt.gain, nt.pan, 0.3);
  }

  // Shimmering high-harmonic golden glitter cascade
  addSparkleCascade(buf, sr, [
    { start: 0.24, hz: 2349.32, decay: 0.2, gain: 0.16, pan: -0.7 },
    { start: 0.3, hz: 2959.96, decay: 0.2, gain: 0.15, pan: 0.7 },
    { start: 0.36, hz: 3520.0, decay: 0.2, gain: 0.14, pan: -0.45 },
    { start: 0.43, hz: 4698.64, decay: 0.19, gain: 0.11, pan: 0.55 },
    { start: 0.5, hz: 5919.91, decay: 0.18, gain: 0.09, pan: -0.3 },
  ]);

  buf.left = biquadLowPass(buf.left, sr, 10200, 0.707);
  buf.right = biquadLowPass(buf.right, sr, 10200, 0.707);
  const wet = applyStereoReverb(buf, sr, 0.28, 0.62, 7400);
  for (let i = 0; i < n; i++) {
    wet.left[i] = warmSaturate(wet.left[i], 1.45, 0.03);
    wet.right[i] = warmSaturate(wet.right[i], 1.45, 0.03);
  }
  return normalizePeakStereo(smoothFadeEdgesStereo(wet, sr, 0.003, 0.08), 0.94);
}

/**
 * 13. boss_alarm (1.04s, -11 LUFS)
 * - Cinematic industrial dread: twin bunker klaxon horns with sweeping resonant filter + 55 Hz war-horn sub + metallic echo
 */
function synthBossAlarm(sr: number): Float32Array {
  const dur = 1.04;
  const n = Math.floor(sr * dur);
  const rawHorn = new Float32Array(n);
  const subLayer = new Float32Array(n);

  let p1 = 0;
  let p2 = 0;
  let pSub = 0;

  for (let i = 0; i < n; i++) {
    const t = i / sr;
    const pulseIdx = t < 0.5 ? 0 : 1;
    const tp = t - pulseIdx * 0.5;
    const activeDur = 0.39;
    const gate = tp < activeDur ? Math.sin((Math.PI * tp) / activeDur) ** 0.38 : 0;

    // Menacing pitch bend up then heavy drop
    const contour = Math.sin(Math.PI * clamp(tp / activeDur, 0, 1));
    const freq = (pulseIdx === 0 ? 275 : 292) + 215 * contour;
    const dt1 = freq / sr;
    const dt2 = (freq * 1.008) / sr;
    p1 += dt1;
    p2 += dt2;

    const horn =
      (polyBlepSaw(p1, dt1) * 0.52 +
        polyBlepSaw(p2, dt2) * 0.48 +
        Math.sin(2 * Math.PI * p1 * 0.5) * 0.35) *
      gate;
    rawHorn[i] = horn;

    // Deep 55 Hz ominous industrial war-horn sub pulse
    const subHz = 55 + 14 * contour;
    pSub += (2 * Math.PI * subHz) / sr;
    subLayer[i] = (Math.sin(pSub) * 0.85 + Math.sin(pSub * 2) * 0.25) * gate * 0.72;
  }

  // Sweep resonant low-pass filter on horn so it snarls like brassy steel without digital harshness
  const filteredHorn = svfSweep(
    rawHorn,
    sr,
    'lp',
    (t) => {
      const tp = t < 0.5 ? t : t - 0.5;
      const contour = Math.sin(Math.PI * clamp(tp / 0.39, 0, 1));
      return 520 + 2150 * contour;
    },
    1.85,
  );

  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    out[i] = warmSaturate(filteredHorn[i] * 0.85 + subLayer[i], 1.7, 0.05);
  }

  // Industrial bunker metallic slapback echo
  let echoed = applyMonoEarlyReflections(out, sr, 0.34, [38.0, 79.0, 126.0]);
  echoed = biquadPeakingEQ(echoed, sr, 60, 1.2, 3.4);
  echoed = biquadHighPass(echoed, sr, 36, 0.707);
  echoed = compressMono(echoed, sr, -12, 4.0, 1.5, 55);
  return normalizePeakMono(smoothFadeEdgesMono(echoed, sr, 0.004, 0.065), 0.95);
}

/**
 * 14. ui_click (0.07s, -14 LUFS)
 * - Premium machined tactical micro-switch click (crisp high-mid snap + damped tactile body)
 */
function synthUiClick(sr: number): Float32Array {
  const dur = 0.07;
  const n = Math.floor(sr * dur);
  const out = new Float32Array(n);
  const white = makeWhiteNoise(n, 1141);
  const tickNoise = biquadBandPass(white, sr, 3400, 1.8);

  let phase = 0;
  for (let i = 0; i < n; i++) {
    const t = i / sr;
    const f = 260 + 380 * Math.exp(-t / 0.005);
    phase += (2 * Math.PI * f) / sr;
    const body = Math.sin(phase) * expEnv(t, 0.0004, 0.009) * 0.78;
    const tick = tickNoise[i] * expEnv(t, 0.0002, 0.0038) * 0.95;
    out[i] = softClip(body + tick, 1.25);
  }
  return normalizePeakMono(smoothFadeEdgesMono(biquadHighPass(out, sr, 80, 0.707), sr, 0.0005, 0.012), 0.9);
}

/**
 * 15. chest_open (0.48s, -14 LUFS)
 * - Mechanical vault latch clack + pressurized hiss + warm ascending A-Major chime reward
 */
function synthChestOpen(sr: number): Float32Array {
  const dur = 0.48;
  const n = Math.floor(sr * dur);
  const buf: StereoBuffer = { left: new Float32Array(n), right: new Float32Array(n) };
  const white = makeWhiteNoise(n, 1151);
  const latchNoise = biquadBandPass(white, sr, 2900, 1.5);
  const hissNoise = biquadHighPass(biquadLowPass(white, sr, 7200, 0.8), sr, 2400, 0.8);

  let pLatch = 0;
  for (let i = 0; i < n; i++) {
    const t = i / sr;
    const lf = 110 + 170 * Math.exp(-t / 0.008);
    pLatch += (2 * Math.PI * lf) / sr;
    const latch =
      Math.sin(pLatch) * expEnv(t, 0.0005, 0.016) * 0.62 +
      latchNoise[i] * expEnv(t, 0.0003, 0.007) * 0.72;
    const hiss = t >= 0.025 ? hissNoise[i] * expEnv(t - 0.025, 0.004, 0.055) * 0.22 : 0;
    buf.left[i] += latch + hiss;
    buf.right[i] += latch + hiss;
  }

  // Bright ascending A-major chime triad + octave sparkle
  addCelebratoryNote(buf, sr, 0.06, 440.0, 0.24, 0.42, 0, 0.16);
  addCelebratoryNote(buf, sr, 0.115, 554.37, 0.26, 0.4, 0, 0.16);
  addCelebratoryNote(buf, sr, 0.17, 659.25, 0.28, 0.42, 0, 0.18);
  addCelebratoryNote(buf, sr, 0.225, 880.0, 0.3, 0.34, 0, 0.14);
  addSparkleCascade(buf, sr, [
    { start: 0.24, hz: 1760.0, decay: 0.14, gain: 0.14, pan: 0 },
    { start: 0.29, hz: 2637.02, decay: 0.13, gain: 0.11, pan: 0 },
  ]);

  const wet = applyStereoReverb(buf, sr, 0.18, 0.48, 6500);
  const mono = new Float32Array(n);
  for (let i = 0; i < n; i++) mono[i] = softClip((wet.left[i] + wet.right[i]) * 0.5, 1.35);
  return normalizePeakMono(smoothFadeEdgesMono(mono, sr, 0.0015, 0.042), 0.92);
}

/**
 * 16. chest_mythic (1.08s, -11 LUFS, Stereo)
 * - Commercial gacha mythic jackpot reveal: latch snap + rising glissando + bass boom + lush G-Maj9/Lydian fanfare + diamond glitter tail!
 */
function synthChestMythic(sr: number): StereoBuffer {
  const dur = 1.08;
  const n = Math.floor(sr * dur);
  const buf: StereoBuffer = { left: new Float32Array(n), right: new Float32Array(n) };

  const whiteL = makeWhiteNoise(n, 1161);
  const whiteR = makeWhiteNoise(n, 1162);
  const latchNoise = biquadBandPass(whiteL, sr, 3200, 1.6);
  const starburstL = biquadHighPass(biquadLowPass(whiteL, sr, 9800, 0.75), sr, 2600, 0.8);
  const starburstR = biquadHighPass(biquadLowPass(whiteR, sr, 9800, 0.75), sr, 2600, 0.8);

  const revealTime = 0.11;
  let bassP = 0;

  for (let i = 0; i < n; i++) {
    const t = i / sr;
    // Heavy vault lock snap at t=0 + rising sparkle sweep into t=0.11s
    const snap = latchNoise[i] * expEnv(t, 0.0003, 0.008) * 0.58;
    buf.left[i] += snap;
    buf.right[i] += snap;

    if (t < revealTime) {
      const u = t / revealTime;
      buf.left[i] += starburstL[i] * u * u * 0.34;
      buf.right[i] += starburstR[i] * u * u * 0.34;
    }

    // Monumental G-Major jackpot reveal drop (G2=98 Hz -> G1=49 Hz) + bright starburst air flash
    if (t >= revealTime) {
      const td = t - revealTime;
      const bf = 49 + 64 * Math.exp(-td / 0.065);
      bassP += (2 * Math.PI * bf) / sr;
      const sub =
        (Math.sin(bassP) * 0.88 + Math.sin(bassP * 2) * 0.34) * expEnv(td, 0.003, 0.36);
      const flashL = starburstL[i] * expEnv(td, 0.002, 0.18) * 0.28;
      const flashR = starburstR[i] * expEnv(td, 0.002, 0.18) * 0.28;
      buf.left[i] += sub + flashL;
      buf.right[i] += sub + flashR;
    }
  }

  // Rapid ascending harp-bell pre-glissando (0.015 .. 0.10s)
  addSparkleCascade(buf, sr, [
    { start: 0.015, hz: 783.99, decay: 0.08, gain: 0.16, pan: -0.6 },
    { start: 0.038, hz: 987.77, decay: 0.09, gain: 0.17, pan: -0.2 },
    { start: 0.062, hz: 1174.66, decay: 0.1, gain: 0.18, pan: 0.2 },
    { start: 0.086, hz: 1479.98, decay: 0.12, gain: 0.19, pan: 0.6 },
  ]);

  // Triumphant wide-stereo G-Major-9 / Lydian mythic fanfare chord
  const fanfare = [
    { start: 0.11, hz: 392.0, decay: 0.64, gain: 0.35, pan: 0.0 }, // G4
    { start: 0.145, hz: 493.88, decay: 0.64, gain: 0.32, pan: -0.45 }, // B4
    { start: 0.18, hz: 587.33, decay: 0.66, gain: 0.34, pan: 0.45 }, // D5
    { start: 0.215, hz: 739.99, decay: 0.62, gain: 0.26, pan: -0.3 }, // F#5 (maj7 sheen)
    { start: 0.245, hz: 783.99, decay: 0.7, gain: 0.38, pan: 0.0 }, // G5
    { start: 0.285, hz: 880.0, decay: 0.6, gain: 0.22, pan: 0.35 }, // A5 (maj9)
    { start: 0.315, hz: 987.77, decay: 0.62, gain: 0.28, pan: -0.5 }, // B5
    { start: 0.35, hz: 1174.66, decay: 0.6, gain: 0.26, pan: 0.5 }, // D6
    { start: 0.39, hz: 1567.98, decay: 0.56, gain: 0.24, pan: 0.0 }, // G6
  ];
  for (const nt of fanfare) {
    addCelebratoryNote(buf, sr, nt.start, nt.hz, nt.decay, nt.gain, nt.pan, 0.32);
  }

  // Sparkling diamond jackpot glitter tail (twinkling left <-> right)
  addSparkleCascade(buf, sr, [
    { start: 0.26, hz: 2349.32, decay: 0.22, gain: 0.15, pan: -0.75 },
    { start: 0.32, hz: 3135.96, decay: 0.24, gain: 0.16, pan: 0.75 },
    { start: 0.38, hz: 3951.07, decay: 0.22, gain: 0.14, pan: -0.55 },
    { start: 0.44, hz: 4698.64, decay: 0.22, gain: 0.13, pan: 0.6 },
    { start: 0.51, hz: 5587.65, decay: 0.2, gain: 0.1, pan: -0.4 },
    { start: 0.58, hz: 6271.93, decay: 0.2, gain: 0.09, pan: 0.45 },
    { start: 0.66, hz: 3135.96, decay: 0.22, gain: 0.1, pan: -0.6 },
    { start: 0.74, hz: 4698.64, decay: 0.2, gain: 0.08, pan: 0.55 },
  ]);

  buf.left = biquadLowPass(buf.left, sr, 10800, 0.707);
  buf.right = biquadLowPass(buf.right, sr, 10800, 0.707);
  const wet = applyStereoReverb(buf, sr, 0.3, 0.64, 7800);
  for (let i = 0; i < n; i++) {
    wet.left[i] = warmSaturate(wet.left[i], 1.45, 0.03);
    wet.right[i] = warmSaturate(wet.right[i], 1.45, 0.03);
  }
  const glued = compressStereo(wet, sr, -11, 2.8, 2.0, 60);
  return normalizePeakStereo(smoothFadeEdgesStereo(glued, sr, 0.002, 0.09), 0.95);
}

// ============================================================================
// L2 SEAMLESS STEREO LOOP BGM SYNTHESIZERS (2 TRACKS)
// ============================================================================

/**
 * 17. bgm_lobby (12.0s exact seamless stereo loop, 4 bars @ 80 BPM, -18 LUFS)
 * - Post-apocalyptic bunker ambience: deep analog sub + wide evolving filter-swept pads
 * - Crystalline dotted-8th stereo ping-pong arpeggio + tactical heartbeat kick + brushed percussion
 */
function synthBgmLobby(sr: number): StereoBuffer {
  const dur = 12.0;
  const n = Math.floor(sr * dur);
  const out: StereoBuffer = { left: new Float32Array(n), right: new Float32Array(n) };
  const padRawL = new Float32Array(n);
  const padRawR = new Float32Array(n);
  const arpSendL = new Float32Array(n);
  const arpSendR = new Float32Array(n);

  const barRoots = [38, 34, 41, 36]; // D2, Bb1, F2, C2
  const padChords = [
    [50, 57, 60, 65], // Dm7
    [46, 53, 57, 62], // Bbmaj7
    [48, 53, 57, 60], // F
    [48, 55, 59, 64], // Cmaj7
  ];
  const arpPattern = [62, 69, 65, 72, 69, 65, 64, 69];

  // 1. Wide stereo analog pads & warm centered sub drone (wrap-around seamless!)
  for (let bar = 0; bar < 4; bar++) {
    const barStart = bar * 3.0;
    const rootHz = midiToHz(barRoots[bar]);
    const chordHz = padChords[bar].map(midiToHz);
    const barSamples = Math.floor(3.45 * sr);

    const phasesL = new Float64Array(chordHz.length);
    const phasesR = new Float64Array(chordHz.length);
    for (let j = 0; j < barSamples; j++) {
      const tl = j / sr;
      const env = Math.sin(Math.PI * clamp(tl / 3.45, 0, 1)) ** 0.82;
      const idx = (Math.floor(barStart * sr) + j) % n;

      // Centered clean sub bass
      const sub =
        (Math.sin(2 * Math.PI * rootHz * tl) * 0.44 +
          Math.sin(2 * Math.PI * rootHz * 2 * tl) * 0.12) *
        env *
        0.65;
      out.left[idx] += sub;
      out.right[idx] += sub;

      // Wide detuned stereo saw/sine hybrid pad
      let pL = 0;
      let pR = 0;
      for (let c = 0; c < chordHz.length; c++) {
        const dtL = (chordHz[c] * (1 + (c % 2 === 0 ? 0.0032 : -0.0026))) / sr;
        const dtR = (chordHz[c] * (1 + (c % 2 === 0 ? -0.0029 : 0.0034))) / sr;
        phasesL[c] += dtL;
        phasesR[c] += dtR;
        pL += (polyBlepSaw(phasesL[c], dtL) * 0.35 + Math.sin(2 * Math.PI * phasesL[c]) * 0.65) * 0.12;
        pR += (polyBlepSaw(phasesR[c], dtR) * 0.35 + Math.sin(2 * Math.PI * phasesR[c]) * 0.65) * 0.12;
      }
      padRawL[idx] += pL * env;
      padRawR[idx] += pR * env;
    }
  }

  // Filter-sweep the wide stereo pads with exact loop-periodic LFO (period = 12s -> 1 cycle)
  const padFiltL = svfSweep(
    padRawL,
    sr,
    'lp',
    (t) => 780 + 520 * Math.sin((2 * Math.PI * t) / dur),
    1.1,
  );
  const padFiltR = svfSweep(
    padRawR,
    sr,
    'lp',
    (t) => 780 + 520 * Math.sin((2 * Math.PI * t) / dur + 0.35),
    1.1,
  );
  for (let i = 0; i < n; i++) {
    out.left[i] += padFiltL[i] * 0.72;
    out.right[i] += padFiltR[i] * 0.72;
  }

  // 2. Expressive stereo crystalline dark-ambient arpeggio + wrapped dotted-8th ping-pong delay
  const stepSec = 0.375; // 8th note @ 80 BPM
  const totalSteps = Math.round(dur / stepSec); // 32
  for (let s = 0; s < totalSteps; s++) {
    const stepStart = s * stepSec;
    const bar = Math.floor(s / 8);
    const shift = bar === 1 ? -2 : bar === 3 ? -2 : 0;
    const hz = midiToHz(arpPattern[s % arpPattern.length] + shift);
    const noteSamples = Math.floor(0.42 * sr);
    const pan = s % 2 === 0 ? -0.38 : 0.38;
    const [gl, gr] = panGains(pan);

    for (let j = 0; j < noteSamples; j++) {
      const td = j / sr;
      const idx = (Math.floor(stepStart * sr) + j) % n;
      const env = expEnv(td, 0.008, 0.16);
      const fm = Math.sin(2 * Math.PI * hz * 2 * td) * 0.35 * Math.exp(-td / 0.04);
      const tone = (Math.sin(2 * Math.PI * hz * td + fm) * 0.17 + Math.sin(2 * Math.PI * hz * 2 * td) * 0.04) * env;
      out.left[idx] += tone * gl;
      out.right[idx] += tone * gr;
      arpSendL[idx] += tone * gl;
      arpSendR[idx] += tone * gr;
    }
  }
  addWrappedPingPongDelay(arpSendL, arpSendR, out, Math.floor(0.5625 * sr), 0.45, 0.32, 4);

  // 3. Tactical heartbeat kick + subtle brushed high-hat groove
  const beatSec = 0.75; // 80 BPM
  const totalBeats = Math.round(dur / beatSec); // 16
  const hatNoise = biquadHighPass(makeWhiteNoise(Math.floor(0.05 * sr), 2011), sr, 6400, 0.8);

  for (let b = 0; b < totalBeats; b++) {
    const startIdx = Math.floor(b * beatSec * sr);
    if (b % 2 === 0) {
      const kickLen = Math.floor(0.24 * sr);
      let kp = 0;
      for (let j = 0; j < kickLen; j++) {
        const td = j / sr;
        const f = 44 + 86 * Math.exp(-td / 0.026);
        kp += (2 * Math.PI * f) / sr;
        const k = Math.sin(kp) * expEnv(td, 0.002, 0.088) * 0.38;
        out.left[(startIdx + j) % n] += k;
        out.right[(startIdx + j) % n] += k;
      }
    } else {
      // Soft atmospheric offbeat pulse tick
      const [hl, hr] = panGains(b % 4 === 1 ? -0.35 : 0.35);
      for (let j = 0; j < hatNoise.length; j++) {
        const td = j / sr;
        const h = hatNoise[j] * expEnv(td, 0.001, 0.016) * 0.09;
        out.left[(startIdx + j) % n] += h * hl;
        out.right[(startIdx + j) % n] += h * hr;
      }
    }
  }

  for (let i = 0; i < n; i++) {
    out.left[i] = softClip(out.left[i], 1.25);
    out.right[i] = softClip(out.right[i], 1.25);
  }
  return normalizePeakStereo(out, 0.9);
}

/**
 * 18. bgm_battle (12.8s exact seamless stereo loop, 8 bars @ 150 BPM, -18 LUFS)
 * Multi-layered commercial arcade combat soundtrack:
 * - Centered sub-heavy industrial kick (with transient click) + snare/stereo metal clap + fill on bar 8
 * - Stereo panned 16th hi-hats + offbeat open hats
 * - Sidechain-ducked centered sub-bass + wide stereo resonant-SVF acid/cyberpunk mid-bass
 * - Wide stereo dark-brass power-chord stabs on bar changes
 * - Two-phase dynamic lead melody (Bars 1-4 tight ostinato -> Bars 5-8 soaring octave climax)
 * - Modulo-wrapped dotted-8th stereo ping-pong delay (100% seamless loop boundary!)
 */
function synthBgmBattle(sr: number): StereoBuffer {
  const dur = 12.8;
  const n = Math.floor(sr * dur);
  const out: StereoBuffer = { left: new Float32Array(n), right: new Float32Array(n) };
  const midBassRawL = new Float32Array(n);
  const midBassRawR = new Float32Array(n);
  const leadSendL = new Float32Array(n);
  const leadSendR = new Float32Array(n);

  const beatSec = 0.4; // 150 BPM
  const sixteenthSec = beatSec / 4; // 0.1s exact
  const totalSixteenths = 128; // 8 bars * 16 steps = 12.8s

  // 8-bar apocalyptic D Phrygian / minor progression
  const barBassMidi = [38, 38, 39, 36, 38, 38, 41, 40]; // D2, D2, Eb2, C2, D2, D2, F2, E2
  const barStabChords = [
    [50, 57, 62], // D5 power
    [50, 57, 65], // Dm
    [51, 58, 63], // Eb5
    [48, 55, 60], // C5
    [50, 57, 62], // D5
    [50, 57, 65], // Dm
    [53, 60, 65], // F5
    [52, 59, 64], // E5 tension into loop restart!
  ];

  // Section A (bars 1-4): tense driving dark ostinato
  const riffA = [62, 65, 69, 62, 70, 69, 65, 64, 62, 65, 69, 74, 72, 69, 65, 64];
  // Section B (bars 5-8): soaring heroic arcade climax lead
  const riffB = [74, 77, 81, 74, 82, 81, 77, 76, 74, 77, 81, 86, 84, 81, 79, 76];

  // Pre-build percussion noise sources
  const hatClosed = biquadHighPass(makeWhiteNoise(Math.floor(0.045 * sr), 2021), sr, 6600, 0.8);
  const hatOpen = biquadHighPass(makeWhiteNoise(Math.floor(0.13 * sr), 2022), sr, 5800, 0.75);
  const snareWire = biquadHighPass(biquadLowPass(makeWhiteNoise(Math.floor(0.16 * sr), 2023), sr, 5800, 0.8), sr, 1100, 0.8);
  const clapL = biquadBandPass(makeWhiteNoise(Math.floor(0.12 * sr), 2024), sr, 1950, 1.1);
  const clapR = biquadBandPass(makeWhiteNoise(Math.floor(0.12 * sr), 2025), sr, 2150, 1.1);
  const kickClick = biquadBandPass(makeWhiteNoise(Math.floor(0.012 * sr), 2026), sr, 3200, 1.3);

  // Sidechain envelope curve (ducks bass/stabs briefly whenever kick hits)
  const sidechain = new Float32Array(n).fill(1);
  const markSidechain = (startIdx: number) => {
    const duckLen = Math.floor(0.11 * sr);
    for (let j = 0; j < duckLen; j++) {
      const idx = (startIdx + j) % n;
      const recovery = j / duckLen;
      const duckGain = 0.28 + 0.72 * Math.pow(recovery, 0.65);
      if (duckGain < sidechain[idx]) sidechain[idx] = duckGain;
    }
  };

  for (let step = 0; step < totalSixteenths; step++) {
    const startIdx = Math.floor(step * sixteenthSec * sr);
    const bar = Math.floor(step / 16);
    const stepInBar = step % 16;

    // 1. Punchy Industrial Kick (Center): four-on-the-floor + syncopated drive + bar 4/8 fills
    const isKick =
      stepInBar === 0 ||
      stepInBar === 4 ||
      stepInBar === 8 ||
      stepInBar === 12 ||
      stepInBar === 14 ||
      ((bar === 3 || bar === 7) && stepInBar === 15);
    if (isKick) {
      markSidechain(startIdx);
      const kLen = Math.floor(0.17 * sr);
      let kp = 0;
      const accent = stepInBar === 14 || stepInBar === 15 ? 0.72 : 1.0;
      for (let j = 0; j < kLen; j++) {
        const td = j / sr;
        const f = 45 + 148 * Math.exp(-td / 0.018);
        kp += (2 * Math.PI * f) / sr;
        const body = Math.sin(kp) * expEnv(td, 0.0008, 0.058) * 0.72;
        const beater = j < kickClick.length ? kickClick[j] * expEnv(td, 0.0002, 0.003) * 0.34 : 0;
        const sample = (body + beater) * accent;
        out.left[(startIdx + j) % n] += sample;
        out.right[(startIdx + j) % n] += sample;
      }
    }

    // 2. Layered Industrial Snare + Wide Stereo Metallic Clap (beats 2 & 4 + Bar 8 turnaround roll)
    const isMainSnare = stepInBar === 4 || stepInBar === 12;
    const isTurnaroundFill = bar === 7 && (stepInBar === 13 || stepInBar === 14 || stepInBar === 15);
    if (isMainSnare || isTurnaroundFill) {
      const gain = isMainSnare ? 1.0 : 0.45 + (stepInBar - 12) * 0.16;
      for (let j = 0; j < snareWire.length; j++) {
        const td = j / sr;
        const body = Math.sin(2 * Math.PI * (192 - 75 * td) * td) * expEnv(td, 0.0006, 0.036) * 0.34;
        const wire = snareWire[j] * expEnv(td, 0.0008, 0.062) * 0.46;
        const cL = j < clapL.length ? clapL[j] * expEnv(td, 0.001, 0.042) * 0.28 : 0;
        const cR = j < clapR.length ? clapR[j] * expEnv(td, 0.0025, 0.046) * 0.28 : 0;
        const idx = (startIdx + j) % n;
        out.left[idx] += (body + wire + cL) * gain;
        out.right[idx] += (body + wire + cR) * gain;
      }
    }

    // 3. Stereo 16th Percussion Groove (closed hat L-biased, offbeat open hat R-biased)
    if (stepInBar % 4 === 2) {
      // Energetic offbeat open hi-hat
      const [ol, or] = panGains(0.32);
      const gain = bar >= 4 ? 0.22 : 0.16;
      for (let j = 0; j < hatOpen.length; j++) {
        const td = j / sr;
        const h = hatOpen[j] * expEnv(td, 0.0005, 0.046) * gain;
        const idx = (startIdx + j) % n;
        out.left[idx] += h * ol;
        out.right[idx] += h * or;
      }
    } else {
      const [cl, cr] = panGains(-0.28);
      const gain = stepInBar % 2 === 1 ? 0.14 : 0.08;
      for (let j = 0; j < hatClosed.length; j++) {
        const td = j / sr;
        const h = hatClosed[j] * expEnv(td, 0.0004, 0.015) * gain;
        const idx = (startIdx + j) % n;
        out.left[idx] += h * cl;
        out.right[idx] += h * cr;
      }
    }

    // 4. Dual-Layer Cyberpunk Bassline (Centered Sub + Wide Stereo Gritty Saw Mid-Bass)
    const octaveLift = stepInBar % 4 === 2 ? 12 : stepInBar === 15 ? 7 : 0;
    const subHz = midiToHz(barBassMidi[bar]);
    const midHz = midiToHz(barBassMidi[bar] + octaveLift);
    const bLen = Math.floor(0.115 * sr);
    let pMidL = 0;
    let pMidR = 0;
    const dtL = (midHz * 1.0045) / sr;
    const dtR = (midHz * 0.9955) / sr;
    for (let j = 0; j < bLen; j++) {
      const td = j / sr;
      const env = expEnv(td, 0.002, 0.056);
      const idx = (startIdx + j) % n;
      // Centered clean tight sub
      const sub = Math.sin(2 * Math.PI * subHz * td) * env * 0.34;
      out.left[idx] += sub * sidechain[idx];
      out.right[idx] += sub * sidechain[idx];

      // Raw detuned saw sent to time-varying resonant SVF below
      pMidL += dtL;
      pMidR += dtR;
      midBassRawL[idx] += (polyBlepSaw(pMidL, dtL) * 0.65 + polyBlepPulse(pMidL * 0.5, dtL * 0.5, 0.35) * 0.35) * env * 0.34;
      midBassRawR[idx] += (polyBlepSaw(pMidR, dtR) * 0.65 + polyBlepPulse(pMidR * 0.5, dtR * 0.5, 0.35) * 0.35) * env * 0.34;
    }

    // 5. Wide Stereo Dark-Brass Power-Chord Stabs (bar downbeat + syncopated beat 3.5 + climax rhythm chugs)
    if (stepInBar === 0 || (bar % 2 === 1 && stepInBar === 10) || (bar >= 4 && stepInBar === 6)) {
      const chord = barStabChords[bar];
      const stabLen = Math.floor((stepInBar === 0 ? 0.58 : 0.3) * sr);
      const stabGain = bar >= 4 ? 0.215 : 0.165;
      const pL = new Float64Array(chord.length);
      const pR = new Float64Array(chord.length);
      for (let j = 0; j < stabLen; j++) {
        const td = j / sr;
        const env = expEnv(td, 0.006, stepInBar === 0 ? 0.26 : 0.13);
        let sL = 0;
        let sR = 0;
        for (let c = 0; c < chord.length; c++) {
          const hz = midiToHz(chord[c]);
          const dL = (hz * (1 + 0.0045 * (c % 2 === 0 ? 1 : -1))) / sr;
          const dR = (hz * (1 - 0.0045 * (c % 2 === 0 ? 1 : -1))) / sr;
          pL[c] += dL;
          pR[c] += dR;
          sL += polyBlepSaw(pL[c], dL) * 0.48 + Math.sin(2 * Math.PI * pL[c]) * 0.35;
          sR += polyBlepSaw(pR[c], dR) * 0.48 + Math.sin(2 * Math.PI * pR[c]) * 0.35;
        }
        const idx = (startIdx + j) % n;
        const duck = 0.55 + 0.45 * sidechain[idx];
        out.left[idx] += sL * env * stabGain * duck;
        out.right[idx] += sR * env * stabGain * duck;
        leadSendL[idx] += sL * env * stabGain * 0.35;
        leadSendR[idx] += sR * env * stabGain * 0.35;
      }
    }

    // 5b. Section B (bars 5-8) gritty stereo distorted industrial palm-mute chugs on syncopated 16ths
    if (bar >= 4 && (stepInBar === 0 || stepInBar === 3 || stepInBar === 6 || stepInBar === 8 || stepInBar === 11)) {
      const chugHz = midiToHz(barBassMidi[bar] + 12);
      const cLen = Math.floor(0.085 * sr);
      let cp1 = 0;
      let cp2 = 0;
      const d1 = chugHz / sr;
      const d2 = (chugHz * 1.498) / sr; // power fifth
      for (let j = 0; j < cLen; j++) {
        const td = j / sr;
        const env = expEnv(td, 0.0015, 0.032);
        cp1 += d1;
        cp2 += d2;
        const raw = polyBlepSaw(cp1, d1) * 0.6 + polyBlepSaw(cp2, d2) * 0.45;
        const grit = Math.tanh(raw * 3.2) * env * 0.14;
        const idx = (startIdx + j) % n;
        out.left[idx] += grit * 0.9;
        out.right[idx] += grit * 1.05;
      }
    }

    // 6. Dynamic Two-Section Arcade Lead Riff (8th notes) + Soaring Bar 5-8 Climax Counter-Harmony
    if (step % 2 === 0) {
      const riffIdx = (step / 2) % 16;
      const isClimax = bar >= 4;
      const noteMidi = isClimax ? riffB[riffIdx] : riffA[riffIdx];
      const leadHz = midiToHz(noteMidi);
      const lLen = Math.floor(0.18 * sr);
      const leadGain = isClimax ? 0.195 : bar >= 2 ? 0.16 : 0.125;
      const pan = riffIdx % 2 === 0 ? -0.25 : 0.25;
      const [gl, gr] = panGains(pan);
      let lp1 = 0;
      let lp2 = 0;
      const d1 = (leadHz * 1.003) / sr;
      const d2 = (leadHz * 0.997) / sr;

      for (let j = 0; j < lLen; j++) {
        const td = j / sr;
        const env = expEnv(td, 0.003, 0.072);
        lp1 += d1;
        lp2 += d2;
        const superSaw =
          (polyBlepSaw(lp1, d1) * 0.44 +
            polyBlepSaw(lp2, d2) * 0.44 +
            polyBlepPulse(lp1, d1, 0.28) * 0.22) *
          0.62;
        // Subtle 5th counter-harmonic shimmer during climax bars 5-8
        const fifth = isClimax ? Math.sin(2 * Math.PI * leadHz * 0.5 * td) * 0.28 : 0;
        const tone = (superSaw + fifth) * env * leadGain;
        const idx = (startIdx + j) % n;
        out.left[idx] += tone * gl;
        out.right[idx] += tone * gr;
        leadSendL[idx] += tone * gl * 0.65;
        leadSendR[idx] += tone * gr * 0.65;
      }
    }
  }

  // Sweep resonant SVF filter on gritty acid mid-bass (16th-note rhythmic pump + climax opening in bars 5-8!)
  const midBassL = svfSweep(
    midBassRawL,
    sr,
    'lp',
    (t) => {
      const stepPhase = (t % sixteenthSec) / sixteenthSec;
      const sectionOpen = t >= 6.4 ? 1.45 : 1.0;
      return (310 + 1180 * Math.exp(-stepPhase / 0.32)) * sectionOpen;
    },
    2.1,
  );
  const midBassR = svfSweep(
    midBassRawR,
    sr,
    'lp',
    (t) => {
      const stepPhase = (t % sixteenthSec) / sixteenthSec;
      const sectionOpen = t >= 6.4 ? 1.45 : 1.0;
      return (330 + 1140 * Math.exp(-stepPhase / 0.32)) * sectionOpen;
    },
    2.1,
  );
  for (let i = 0; i < n; i++) {
    out.left[i] += midBassL[i] * sidechain[i] * 0.9;
    out.right[i] += midBassR[i] * sidechain[i] * 0.9;
  }

  // Sweeping noise riser in final 1.2s of bar 8 leading seamlessly back into bar 1 impact!
  const riserWhite = makeWhiteNoise(Math.floor(1.2 * sr), 2029);
  const riserFilt = svfSweep(riserWhite, sr, 'bp', (t) => 500 + 4800 * Math.pow(t / 1.2, 2.0), 2.2);
  const riserStart = n - riserFilt.length;
  for (let j = 0; j < riserFilt.length; j++) {
    const u = j / riserFilt.length;
    const env = u * u * (u > 0.96 ? (1 - u) / 0.04 : 1) * 0.22;
    out.left[riserStart + j] += riserFilt[j] * env;
    out.right[riserStart + j] -= riserFilt[j] * env;
  }

  // Band-limit lead delay send + wrap-around dotted-8th stereo ping-pong delay (0.3s @ 150 BPM)
  const delayL = biquadLowPass(biquadHighPass(leadSendL, sr, 420, 0.707), sr, 4800, 0.707);
  const delayR = biquadLowPass(biquadHighPass(leadSendR, sr, 420, 0.707), sr, 4800, 0.707);
  addWrappedPingPongDelay(delayL, delayR, out, Math.floor(0.3 * sr), 0.42, 0.26, 4);

  // Final glue saturation + sub-clarity EQ (keeping loop boundary 100% seamless)
  for (let i = 0; i < n; i++) {
    out.left[i] = warmSaturate(out.left[i], 1.45, 0.03);
    out.right[i] = warmSaturate(out.right[i], 1.45, 0.03);
  }
  return normalizePeakStereo(out, 0.92);
}

// ============================================================================
// TRACK MANIFEST TABLE (16 L1 SFX + 2 L2 STEREO BGM)
// ============================================================================

const TRACKS: readonly TrackSpec[] = [
  // L1 SFX (-14 LUFS gun/hit/UI & elemental cast/defense)
  {
    id: 'gun_fire',
    tier: 'L1',
    category: 'sfx',
    targetLufs: -14,
    bitrateKbps: 128,
    channels: 1,
    durationSec: 0.15,
    description: '先锋步枪高质感射击（2.5-5kHz金属枪栓咔嗒 + 120Hz紧致枪口低频拳感）',
    synthesize: synthGunFire,
  },
  {
    id: 'hit_soft',
    tier: 'L1',
    category: 'sfx',
    targetLufs: -14,
    bitrateKbps: 128,
    channels: 1,
    durationSec: 0.1,
    description: '常规弹道实感命中反馈',
    synthesize: synthHitSoft,
  },
  {
    id: 'hit_crit',
    tier: 'L1',
    category: 'sfx',
    targetLufs: -14,
    bitrateKbps: 128,
    channels: 1,
    durationSec: 0.23,
    description: '暴击/秒杀金属穿甲脆响 + 高音和弦闪光',
    synthesize: synthHitCrit,
  },
  {
    id: 'fire_boom',
    tier: 'L1',
    category: 'sfx',
    targetLufs: -11,
    bitrateKbps: 160,
    channels: 1,
    durationSec: 0.64,
    description: '温压弹 45-85Hz 震撼次低音胸腔冲击 + 滚雷轰鸣尾音',
    synthesize: synthFireBoom,
  },
  {
    id: 'ice_crack',
    tier: 'L1',
    category: 'sfx',
    targetLufs: -14,
    bitrateKbps: 128,
    channels: 2,
    durationSec: 0.38,
    description: '干冰弹多颗粒 3-8kHz 晶冰错峰碎裂泛音簇（立体声）',
    synthesize: synthIceCrack,
  },
  {
    id: 'emp_zap',
    tier: 'L1',
    category: 'sfx',
    targetLufs: -14,
    bitrateKbps: 128,
    channels: 1,
    durationSec: 0.32,
    description: '高压电弧短脉冲噼啪爆裂 + 下扫等离子低音',
    synthesize: synthEmpZap,
  },
  {
    id: 'beam_hum',
    tier: 'L1',
    category: 'sfx',
    targetLufs: -14,
    bitrateKbps: 128,
    channels: 1,
    durationSec: 0.42,
    description: '高能粒子射线聚焦充能与等离子嗡鸣',
    synthesize: synthBeamHum,
  },
  {
    id: 'cyclone_whoosh',
    tier: 'L1',
    category: 'sfx',
    targetLufs: -14,
    bitrateKbps: 128,
    channels: 2,
    durationSec: 0.48,
    description: '旋风加农 SVF 共振涡流立体声呼啸',
    synthesize: synthCycloneWhoosh,
  },
  {
    id: 'wall_hit',
    tier: 'L1',
    category: 'sfx',
    targetLufs: -14,
    bitrateKbps: 128,
    channels: 1,
    durationSec: 0.28,
    description: '防线城墙重装钢板受击闷响',
    synthesize: synthWallHit,
  },
  {
    id: 'emergency_pulse',
    tier: 'L1',
    category: 'sfx',
    targetLufs: -11,
    bitrateKbps: 160,
    channels: 2,
    durationSec: 0.88,
    description: '科技次低音蓄能上扫 + 全屏电磁冲击波释放（立体声）',
    synthesize: synthEmergencyPulse,
  },
  {
    id: 'level_up',
    tier: 'L1',
    category: 'sfx',
    targetLufs: -11,
    bitrateKbps: 160,
    channels: 2,
    durationSec: 0.68,
    description: '局内升级丰满大调九和弦琶音 + 高音闪烁尾音（立体声）',
    synthesize: synthLevelUp,
  },
  {
    id: 'synergy_burst',
    tier: 'L1',
    category: 'sfx',
    targetLufs: -11,
    bitrateKbps: 160,
    channels: 2,
    durationSec: 0.94,
    description: '金色元素协同进化强力铜管钟声和弦 + 爆光闪烁泛音（立体声）',
    synthesize: synthSynergyBurst,
  },
  {
    id: 'boss_alarm',
    tier: 'L1',
    category: 'sfx',
    targetLufs: -11,
    bitrateKbps: 128,
    channels: 1,
    durationSec: 1.04,
    description: '章节 Boss 降临双脉冲防空号角警报 + 55Hz 压迫低音',
    synthesize: synthBossAlarm,
  },
  {
    id: 'ui_click',
    tier: 'L1',
    category: 'sfx',
    targetLufs: -14,
    bitrateKbps: 128,
    channels: 1,
    durationSec: 0.07,
    description: '战术界面机械微动清脆点击',
    synthesize: synthUiClick,
  },
  {
    id: 'chest_open',
    tier: 'L1',
    category: 'sfx',
    targetLufs: -14,
    bitrateKbps: 128,
    channels: 1,
    durationSec: 0.48,
    description: '军需补给箱机械锁开启与明快和弦',
    synthesize: synthChestOpen,
  },
  {
    id: 'chest_mythic',
    tier: 'L1',
    category: 'sfx',
    targetLufs: -11,
    bitrateKbps: 160,
    channels: 2,
    durationSec: 1.08,
    description: '红光神话出货/金卡爆光凯旋大调琶音和弦 + 钻石闪烁泛音尾音（立体声）',
    synthesize: synthChestMythic,
  },

  // L2 Seamless Stereo Loop BGMs (-18 LUFS)
  {
    id: 'bgm_lobby',
    tier: 'L2',
    category: 'bgm',
    targetLufs: -18,
    bitrateKbps: 96,
    channels: 2,
    durationSec: 12.0,
    description: '末日基地深沉立体声电子氛围循环 BGM（12.0s 无缝循环）',
    synthesize: synthBgmLobby,
  },
  {
    id: 'bgm_battle',
    tier: 'L2',
    category: 'bgm',
    targetLufs: -18,
    bitrateKbps: 96,
    channels: 2,
    durationSec: 12.8,
    description: '尸潮激战多层次立体声工业电音循环 BGM（12.8s 无缝循环）',
    synthesize: synthBgmBattle,
  },
];

// ============================================================================
// TWO-PASS EBU R128 LOUDNORM MASTERING & TRUE-PEAK VERIFICATION
// ============================================================================

function parseLoudnormJson(stderr: string): LoudnormStats {
  const match = stderr.match(/\{[\s\S]*?"input_i"[\s\S]*?\}/);
  if (!match) {
    throw new Error(`Failed to parse ffmpeg loudnorm JSON output:\n${stderr}`);
  }
  const parsed = JSON.parse(match[0]) as Record<string, string>;
  return {
    inputI: Number(parsed.input_i),
    inputTp: Number(parsed.input_tp),
    inputLra: Number(parsed.input_lra),
    inputThresh: Number(parsed.input_thresh),
    targetOffset: Number(parsed.target_offset),
  };
}

function runFfmpegCaptureStderr(args: string[]): string {
  try {
    return execFileSync(FFMPEG_BIN, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  } catch (err) {
    const e = err as { stderr?: string; message?: string };
    throw new Error(`ffmpeg failed: ${e.stderr ?? e.message ?? String(err)}`);
  }
}

function measureFileLoudness(
  filePath: string,
  targetLufs: LoudnessTier,
  loopShortTrack = false,
): LoudnormStats {
  const filter = loopShortTrack
    ? `aloop=loop=30:size=262144,atrim=0:3.0,loudnorm=I=${targetLufs}:TP=-1.4:LRA=7:print_format=json`
    : `loudnorm=I=${targetLufs}:TP=-1.4:LRA=7:print_format=json`;
  const proc = spawnSync(
    FFMPEG_BIN,
    ['-hide_banner', '-i', filePath, '-af', filter, '-f', 'null', '-'],
    { encoding: 'utf8' },
  );
  if (proc.status !== 0) {
    throw new Error(`ffmpeg loudnorm measure failed (${filePath}): ${proc.stderr}`);
  }
  return parseLoudnormJson(proc.stderr);
}

function encodeWithLoudnorm(
  wavPath: string,
  mp3Path: string,
  targetLufs: LoudnessTier,
  bitrateKbps: number,
  channels: 1 | 2,
): { measuredLufs: number | null; measuredTruePeakDbtp: number } {
  // Pass 1: Measure source loudness. For ultra-short SFX (<0.45s), EBU R128 gating returns -inf,
  // so measure a seamlessly tiled 3.0s cadence to calibrate continuous combat loudness cleanly.
  const directMeasure = measureFileLoudness(wavPath, targetLufs, false);
  const measure = Number.isFinite(directMeasure.inputI)
    ? directMeasure
    : measureFileLoudness(wavPath, targetLufs, true);

  // Pass 2: Linear two-pass EBU R128 loudnorm + safety limiter (-1.5 dBFS headroom for MP3 MDCT overshoot)
  const measuredI = Number.isFinite(measure.inputI) ? measure.inputI.toFixed(2) : String(targetLufs);
  const measuredTp = Number.isFinite(directMeasure.inputTp)
    ? directMeasure.inputTp.toFixed(2)
    : Number.isFinite(measure.inputTp)
      ? measure.inputTp.toFixed(2)
      : '-1.50';
  const measuredLra = Number.isFinite(measure.inputLra) ? measure.inputLra.toFixed(2) : '3.00';
  const measuredThresh = Number.isFinite(measure.inputThresh) ? measure.inputThresh.toFixed(2) : '-24.00';
  const offset = Number.isFinite(measure.targetOffset) ? measure.targetOffset.toFixed(2) : '0.00';

  // Target TP=-1.4 inside loudnorm + alimiter=0.86 (-1.31 dBFS) guarantees post-MP3 true peak <= -1.0 dBTP
  const filter = [
    `loudnorm=I=${targetLufs}:TP=-1.4:LRA=7:measured_I=${measuredI}:measured_TP=${measuredTp}:measured_LRA=${measuredLra}:measured_thresh=${measuredThresh}:offset=${offset}:linear=true`,
    'alimiter=limit=0.86:attack=0.5:release=18:level=disabled',
  ].join(',');

  runFfmpegCaptureStderr([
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
    '-compression_level',
    '2',
    '-write_xing',
    '0',
    mp3Path,
  ]);

  // Post-encode verification directly on the final MP3 file
  const verified = measureFileLoudness(mp3Path, targetLufs, false);
  const verifiedTp = Number.isFinite(verified.inputTp) ? Number(verified.inputTp.toFixed(2)) : -1.0;
  if (verifiedTp > -1.0) {
    throw new Error(
      `Track ${mp3Path} exceeded true-peak redline (-1.0 dBTP): measured ${verifiedTp} dBTP`,
    );
  }
  const verifiedLufs = Number.isFinite(verified.inputI) ? Number(verified.inputI.toFixed(2)) : null;
  return { measuredLufs: verifiedLufs, measuredTruePeakDbtp: verifiedTp };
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
      writeWav(wavPath, pcm, SAMPLE_RATE);
      const { measuredLufs, measuredTruePeakDbtp } = encodeWithLoudnorm(
        wavPath,
        mp3Path,
        track.targetLufs,
        track.bitrateKbps,
        track.channels,
      );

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
        source: SOURCE_TAG,
        license: 'Original / Proprietary (Deadfire)',
        targetLufs: track.targetLufs,
        measuredLufs,
        truePeakDbtp: -1.0,
        measuredTruePeakDbtp,
        lra: 7,
        bitrateKbps: track.bitrateKbps,
        channels: track.channels,
        durationSec: track.durationSec,
        bytes,
        description: track.description,
      });
    }
  } finally {
    rmSync(scratchDir, { recursive: true, force: true });
  }

  if (l1TotalBytes > L1_SFX_TARGET_MAX_BYTES) {
    throw new Error(
      `L1 SFX total size ${l1TotalBytes} bytes (${(l1TotalBytes / 1024).toFixed(1)} KB) exceeds 180 KB target budget (${L1_SFX_TARGET_MAX_BYTES} bytes)!`,
    );
  }
  if (l1TotalBytes > L1_SFX_HARD_MAX_BYTES) {
    throw new Error(
      `L1 SFX total size ${l1TotalBytes} bytes exceeds 200 KB hard redline (${L1_SFX_HARD_MAX_BYTES} bytes)!`,
    );
  }

  const manifest = {
    schemaVersion: 2,
    generator: 'scripts/build-audio.ts',
    source: SOURCE_TAG,
    license: 'Original / Proprietary (Deadfire)',
    loudnessStandards: {
      gunHitUi: { targetLufs: -14, truePeakDbtp: -1.0, lra: 7 },
      explosionSpecial: { targetLufs: -11, truePeakDbtp: -1.0, lra: 7 },
      bgmLoop: { targetLufs: -18, truePeakDbtp: -1.0, lra: 7 },
    },
    budgets: {
      l1SfxTargetMaxBytes: L1_SFX_TARGET_MAX_BYTES,
      l1SfxMaxBytes: L1_SFX_HARD_MAX_BYTES,
      l1SfxActualBytes: l1TotalBytes,
      l2BgmMaxSingleBytes: L2_BGM_MAX_SINGLE_BYTES,
    },
    tracks: entries,
  };

  writeFileSync(MANIFEST_PATH, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');

  console.log('\n[build-audio] Generated audio assets (v2 commercial DSP):');
  for (const e of entries) {
    const chLabel = e.channels === 2 ? 'ST' : 'MO';
    const lufsLabel = e.measuredLufs !== null ? `${e.measuredLufs.toFixed(1).padStart(5)}` : 'short';
    console.log(
      `  [${e.tier}] ${e.id.padEnd(16)} ${String(e.targetLufs).padStart(3)} LUFS (meas ${lufsLabel}, TP ${e.measuredTruePeakDbtp.toFixed(2).padStart(5)} dBTP)  ${String(e.bitrateKbps).padStart(3)}k ${chLabel}  ${String(e.bytes).padStart(7)} B (${(e.bytes / 1024).toFixed(1).padStart(5)} KB)  ${e.durationSec.toFixed(2)}s`,
    );
  }
  const l2TotalBytes = entries
    .filter((e) => e.tier === 'L2')
    .reduce((acc, e) => acc + e.bytes, 0);
  console.log(
    `\n[build-audio] L1 SFX total: ${l1TotalBytes} B (${(l1TotalBytes / 1024).toFixed(2)} KB) / ${(L1_SFX_TARGET_MAX_BYTES / 1024).toFixed(0)} KB target (${(L1_SFX_HARD_MAX_BYTES / 1024).toFixed(0)} KB hard limit)`,
  );
  console.log(
    `[build-audio] L2 BGM total: ${l2TotalBytes} B (${(l2TotalBytes / 1024).toFixed(2)} KB) (each <= 180 KB)`,
  );
  console.log(`[build-audio] Wrote manifest: ${MANIFEST_PATH}`);
}

main();
