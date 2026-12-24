import { execFile } from 'node:child_process';
import { mkdir, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { deflateSync, inflateSync } from 'node:zlib';

const execFileAsync = promisify(execFile);

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, '..');
const OUT_DIR = path.join(ROOT_DIR, 'public', 'assets');

const ATLAS_SIZE = 2048;
const PACK_PADDING = 2;
const L1_BUDGET_BYTES = Math.floor(1.4 * 1024 * 1024); // 1.4 MB hard ceiling

interface SpriteSpec {
  name: string;
  w: number;
  h: number;
  svg: string;
  anchor?: { x: number; y: number };
}

interface DecodedImage {
  w: number;
  h: number;
  data: Uint8Array;
}

interface PackedRect {
  spec: SpriteSpec;
  x: number;
  y: number;
  w: number;
  h: number;
}

// ============================================================================
// Pure Node PNG Decoder / Encoder (8-bit RGBA, zero native deps)
// ============================================================================

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(buf: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c = CRC_TABLE[(c ^ buf[i]!) & 0xff]! ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function paethPredictor(a: number, b: number, c: number): number {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  if (pb <= pc) return b;
  return c;
}

function decodePngRgba(png: Buffer): DecodedImage {
  if (
    png.length < 33 ||
    png[0] !== 0x89 ||
    png[1] !== 0x50 ||
    png[2] !== 0x4e ||
    png[3] !== 0x47
  ) {
    throw new Error('Invalid PNG header');
  }
  let offset = 8;
  let w = 0;
  let h = 0;
  let bitDepth = 0;
  let colorType = 0;
  const idatChunks: Buffer[] = [];

  while (offset + 8 <= png.length) {
    const len = png.readUInt32BE(offset);
    const type = png.toString('ascii', offset + 4, offset + 8);
    const dataStart = offset + 8;
    const dataEnd = dataStart + len;
    if (type === 'IHDR') {
      w = png.readUInt32BE(dataStart);
      h = png.readUInt32BE(dataStart + 4);
      bitDepth = png[dataStart + 8]!;
      colorType = png[dataStart + 9]!;
    } else if (type === 'IDAT') {
      idatChunks.push(png.subarray(dataStart, dataEnd));
    } else if (type === 'IEND') {
      break;
    }
    offset = dataEnd + 4;
  }

  if (bitDepth !== 8 || (colorType !== 6 && colorType !== 2)) {
    throw new Error(`Unsupported PNG format: depth=${bitDepth}, colorType=${colorType}`);
  }
  const bpp = colorType === 6 ? 4 : 3;
  const stride = w * bpp;
  const raw = inflateSync(Buffer.concat(idatChunks));
  const out = new Uint8Array(w * h * 4);
  const prevRow = new Uint8Array(stride);
  const curRow = new Uint8Array(stride);

  for (let y = 0; y < h; y++) {
    const rowStart = y * (stride + 1);
    const filter = raw[rowStart]!;
    for (let i = 0; i < stride; i++) {
      const x = raw[rowStart + 1 + i]!;
      const a = i >= bpp ? curRow[i - bpp]! : 0;
      const b = prevRow[i]!;
      const c = i >= bpp ? prevRow[i - bpp]! : 0;
      let val: number;
      switch (filter) {
        case 0:
          val = x;
          break;
        case 1:
          val = (x + a) & 0xff;
          break;
        case 2:
          val = (x + b) & 0xff;
          break;
        case 3:
          val = (x + ((a + b) >>> 1)) & 0xff;
          break;
        case 4:
          val = (x + paethPredictor(a, b, c)) & 0xff;
          break;
        default:
          throw new Error(`Unknown PNG filter ${filter}`);
      }
      curRow[i] = val;
    }
    const dstOffset = y * w * 4;
    if (bpp === 4) {
      out.set(curRow, dstOffset);
    } else {
      for (let px = 0; px < w; px++) {
        out[dstOffset + px * 4] = curRow[px * 3]!;
        out[dstOffset + px * 4 + 1] = curRow[px * 3 + 1]!;
        out[dstOffset + px * 4 + 2] = curRow[px * 3 + 2]!;
        out[dstOffset + px * 4 + 3] = 255;
      }
    }
    prevRow.set(curRow);
  }
  return { w, h, data: out };
}

function makePngChunk(type: string, data: Buffer): Buffer {
  const chunk = Buffer.allocUnsafe(12 + data.length);
  chunk.writeUInt32BE(data.length, 0);
  chunk.write(type, 4, 4, 'ascii');
  data.copy(chunk, 8);
  const crc = crc32(chunk.subarray(4, 8 + data.length));
  chunk.writeUInt32BE(crc, 8 + data.length);
  return chunk;
}

function encodePngRgba(w: number, h: number, rgba: Uint8Array): Buffer {
  const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const stride = w * 4;
  const raw = Buffer.allocUnsafe(h * (stride + 1));
  for (let y = 0; y < h; y++) {
    const dst = y * (stride + 1);
    raw[dst] = 1; // Sub filter for good compression speed/ratio
    const src = y * stride;
    for (let i = 0; i < stride; i++) {
      const cur = rgba[src + i]!;
      const left = i >= 4 ? rgba[src + i - 4]! : 0;
      raw[dst + 1 + i] = (cur - left) & 0xff;
    }
  }
  const compressed = deflateSync(raw, { level: 6 });
  return Buffer.concat([
    sig,
    makePngChunk('IHDR', ihdr),
    makePngChunk('IDAT', compressed),
    makePngChunk('IEND', Buffer.alloc(0)),
  ]);
}

// ============================================================================
// rsvg-convert & cwebp Runners
// ============================================================================

async function renderSvgToPng(svg: string, w: number, h: number): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const child = execFile(
      '/opt/homebrew/bin/rsvg-convert',
      ['-w', String(w), '-h', String(h), '-f', 'png'],
      { encoding: 'buffer', maxBuffer: 32 * 1024 * 1024 },
      (err, stdout, stderr) => {
        if (err) {
          reject(new Error(`rsvg-convert failed: ${err.message}\n${stderr?.toString() ?? ''}`));
          return;
        }
        resolve(stdout);
      },
    );
    child.stdin?.end(svg, 'utf8');
  });
}

async function encodeWebpFromPngBuffer(
  pngBuffer: Buffer,
  outPath: string,
  quality = 86,
  alphaQuality = 94,
): Promise<void> {
  const tmpPng = `${outPath}.tmp.png`;
  await writeFile(tmpPng, pngBuffer);
  try {
    await execFileAsync('/opt/homebrew/bin/cwebp', [
      '-quiet',
      '-q',
      String(quality),
      '-alpha_q',
      String(alphaQuality),
      '-m',
      '6',
      tmpPng,
      '-o',
      outPath,
    ]);
  } finally {
    const { unlink } = await import('node:fs/promises');
    await unlink(tmpPng).catch(() => {});
  }
}

async function runPool<T, R>(
  items: readonly T[],
  concurrency: number,
  fn: (item: T) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let idx = 0;
  async function worker() {
    while (idx < items.length) {
      const i = idx++;
      results[i] = await fn(items[i]!);
    }
  }
  await Promise.all(Array.from({ length: Math.min(concurrency, items.length) }, () => worker()));
  return results;
}

// ============================================================================
// SVG Shared Helpers (Thick ink outline, dual cel-shading, glowing cores)
// ============================================================================

const INK = '#131722';

function svgWrap(w: number, h: number, body: string, defs = ''): string {
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}">
  <defs>${defs}</defs>
  ${body}
</svg>`;
}

// ============================================================================
// 1. 10 Monsters × 4 Animated Frames (Original Q-Chibi Sci-Fi Wasteland)
// ============================================================================

function makeWalkerFrame(f: number): SpriteSpec {
  const legL = [4, -4, -3, 5][f]!;
  const legR = [-4, 5, 4, -3][f]!;
  const bob = [0, -3, 0, -2][f]!;
  const armL = [-10, 6, 12, -4][f]!;
  const armR = [10, -6, -10, 6][f]!;
  const tilt = [-3, 2, 3, -2][f]!;
  const eyeGlow = [0.85, 1.0, 0.9, 0.78][f]!;

  const defs = `
    <linearGradient id="wSkin" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0%" stop-color="#8eb87a"/><stop offset="65%" stop-color="#628955"/><stop offset="100%" stop-color="#43613b"/>
    </linearGradient>
    <linearGradient id="wSuit" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0%" stop-color="#8b5a3c"/><stop offset="100%" stop-color="#523322"/>
    </linearGradient>
    <radialGradient id="wEye" cx="50%" cy="50%" r="50%">
      <stop offset="0%" stop-color="#fff9c4"/><stop offset="55%" stop-color="#facc15"/><stop offset="100%" stop-color="#ca8a04" stop-opacity="0"/>
    </radialGradient>`;

  const body = `
  <g transform="translate(48, ${50 + bob}) rotate(${tilt})">
    <!-- Legs -->
    <g transform="translate(-11, ${20 + legL})">
      <rect x="-7" y="0" width="14" height="17" rx="6" fill="#3a3330" stroke="${INK}" stroke-width="3.2"/>
      <rect x="-8" y="10" width="16" height="8" rx="4" fill="#262220" stroke="${INK}" stroke-width="3"/>
    </g>
    <g transform="translate(11, ${20 + legR})">
      <rect x="-7" y="0" width="14" height="17" rx="6" fill="#3a3330" stroke="${INK}" stroke-width="3.2"/>
      <rect x="-8" y="10" width="16" height="8" rx="4" fill="#262220" stroke="${INK}" stroke-width="3"/>
    </g>
    <!-- Back reaching arms -->
    <g transform="translate(-22, 4) rotate(${armL})">
      <rect x="-8" y="-5" width="14" height="24" rx="6" fill="url(#wSkin)" stroke="${INK}" stroke-width="3.2"/>
      <path d="M-8,12 L6,12 L6,18 Q0,22 -8,18 Z" fill="#4f7245" stroke="${INK}" stroke-width="2.6"/>
    </g>
    <g transform="translate(22, 4) rotate(${armR})">
      <rect x="-6" y="-5" width="14" height="24" rx="6" fill="url(#wSkin)" stroke="${INK}" stroke-width="3.2"/>
      <path d="M-6,12 L8,12 L8,18 Q0,22 -6,18 Z" fill="#4f7245" stroke="${INK}" stroke-width="2.6"/>
    </g>
    <!-- Tattered Rust Jumpsuit Torso -->
    <rect x="-18" y="-2" width="36" height="28" rx="11" fill="url(#wSuit)" stroke="${INK}" stroke-width="3.5"/>
    <path d="M-16,12 Q0,18 16,12 L15,24 Q0,27 -15,24 Z" fill="#3d2417" opacity="0.55"/>
    <!-- Hazard chest strap -->
    <path d="M-15,0 L12,24" stroke="#d97706" stroke-width="4.5" stroke-linecap="round"/>
    <path d="M-15,0 L12,24" stroke="${INK}" stroke-width="1.5" stroke-dasharray="4 4"/>
    <!-- Big Q-Chibi Head -->
    <rect x="-24" y="-36" width="48" height="39" rx="17" fill="url(#wSkin)" stroke="${INK}" stroke-width="3.6"/>
    <!-- Cel shadow under chin -->
    <path d="M-21,-8 Q0,4 21,-8 L19,-1 Q0,6 -19,-1 Z" fill="#344e2e" opacity="0.5"/>
    <!-- Rim light -->
    <path d="M-16,-31 Q0,-35 16,-30" fill="none" stroke="#c5e8b0" stroke-width="3" stroke-linecap="round" opacity="0.7"/>
    <!-- Cracked Scrap Helmet -->
    <path d="M-25,-20 C-25,-42 25,-42 25,-20 L21,-17 Q0,-23 -21,-17 Z" fill="#64748b" stroke="${INK}" stroke-width="3.4"/>
    <path d="M-18,-31 Q-4,-37 12,-33" fill="none" stroke="#cbd5e1" stroke-width="2.8" stroke-linecap="round" opacity="0.65"/>
    <path d="M4,-37 L8,-26 L14,-29" fill="none" stroke="${INK}" stroke-width="2.4" stroke-linejoin="round"/>
    <!-- Glowing toxic eyes -->
    <circle cx="-10" cy="-13" r="9" fill="url(#wEye)" opacity="${eyeGlow}"/>
    <circle cx="10" cy="-13" r="9" fill="url(#wEye)" opacity="${eyeGlow}"/>
    <ellipse cx="-10" cy="-13" rx="4.5" ry="5" fill="#fef08a" stroke="${INK}" stroke-width="2.2"/>
    <ellipse cx="10" cy="-13" rx="4.5" ry="5" fill="#fef08a" stroke="${INK}" stroke-width="2.2"/>
    <circle cx="-9" cy="-13" r="1.6" fill="${INK}"/>
    <circle cx="11" cy="-13" r="1.6" fill="${INK}"/>
    <!-- Snarl mouth -->
    <path d="M-9,-3 Q0,-6 9,-3 Q6,2 -6,2 Z" fill="#2b171b" stroke="${INK}" stroke-width="2.2"/>
    <rect x="-5" y="-4" width="3.5" height="3" fill="#e5e7eb"/>
    <rect x="2" y="-4" width="3.5" height="3" fill="#e5e7eb"/>
  </g>`;
  return { name: `walker_${f}`, w: 96, h: 96, svg: svgWrap(96, 96, body, defs) };
}

function makeRunnerFrame(f: number): SpriteSpec {
  // 4-frame bounding leap cycle
  const yOff = [2, -6, -9, 3][f]!;
  const stretchY = [0.94, 1.08, 1.04, 0.92][f]!;
  const stretchX = [1.06, 0.94, 0.96, 1.08][f]!;
  const pawFront = [-4, 10, 14, -2][f]!;
  const pawBack = [8, -8, -10, 6][f]!;

  const defs = `
    <linearGradient id="rHide" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0%" stop-color="#9b3d4a"/><stop offset="60%" stop-color="#6b2330"/><stop offset="100%" stop-color="#41121c"/>
    </linearGradient>
    <radialGradient id="rEye" cx="50%" cy="50%" r="50%">
      <stop offset="0%" stop-color="#fff"/><stop offset="45%" stop-color="#ff2e4d"/><stop offset="100%" stop-color="#ff2e4d" stop-opacity="0"/>
    </radialGradient>`;

  const body = `
  <g transform="translate(48, ${50 + yOff}) scale(${stretchX}, ${stretchY})">
    <!-- Rear paws -->
    <ellipse cx="-18" cy="${18 + pawBack}" rx="8" ry="12" fill="#4d1924" stroke="${INK}" stroke-width="3.2"/>
    <ellipse cx="18" cy="${18 + pawBack}" rx="8" ry="12" fill="#4d1924" stroke="${INK}" stroke-width="3.2"/>
    <!-- Hunched feral torso + dorsal bone spikes -->
    <ellipse cx="0" cy="4" rx="22" ry="20" fill="url(#rHide)" stroke="${INK}" stroke-width="3.5"/>
    <polygon points="0,-24 -7,-12 7,-12" fill="#e2d9c8" stroke="${INK}" stroke-width="2.6"/>
    <polygon points="-13,-18 -18,-6 -6,-8" fill="#d4c7b0" stroke="${INK}" stroke-width="2.4"/>
    <polygon points="13,-18 18,-6 6,-8" fill="#d4c7b0" stroke="${INK}" stroke-width="2.4"/>
    <!-- Front clawed paws -->
    <g transform="translate(-16, ${20 + pawFront})">
      <ellipse cx="0" cy="0" rx="8" ry="11" fill="#822f3c" stroke="${INK}" stroke-width="3.2"/>
      <path d="M-5,8 L-6,14 M0,9 L0,15 M5,8 L6,14" stroke="#f1f5f9" stroke-width="2.4" stroke-linecap="round"/>
    </g>
    <g transform="translate(16, ${20 + pawFront})">
      <ellipse cx="0" cy="0" rx="8" ry="11" fill="#822f3c" stroke="${INK}" stroke-width="3.2"/>
      <path d="M-5,8 L-6,14 M0,9 L0,15 M5,8 L6,14" stroke="#f1f5f9" stroke-width="2.4" stroke-linecap="round"/>
    </g>
    <!-- Feral Hound Head (forward-facing prowling) -->
    <path d="M-23,-14 L-28,-32 L-11,-22 L11,-22 L28,-32 L23,-14 C25,4 14,15 0,15 C-14,15 -25,4 -23,-14 Z" fill="url(#rHide)" stroke="${INK}" stroke-width="3.5" stroke-linejoin="round"/>
    <path d="M-15,-16 Q0,-22 15,-16" fill="none" stroke="#d97280" stroke-width="2.6" stroke-linecap="round" opacity="0.65"/>
    <!-- Cyber muzzle band -->
    <path d="M-14,0 L14,0 L10,12 Q0,16 -10,12 Z" fill="#2d1118" stroke="${INK}" stroke-width="2.6"/>
    <polygon points="-8,2 -5,9 -2,2" fill="#f8fafc"/>
    <polygon points="8,2 5,9 2,2" fill="#f8fafc"/>
    <!-- Glowing predator eyes -->
    <circle cx="-10" cy="-6" r="8" fill="url(#rEye)"/>
    <circle cx="10" cy="-6" r="8" fill="url(#rEye)"/>
    <polygon points="-16,-9 -5,-5 -13,-2" fill="#ff5470" stroke="${INK}" stroke-width="1.8"/>
    <polygon points="16,-9 5,-5 13,-2" fill="#ff5470" stroke="${INK}" stroke-width="1.8"/>
  </g>`;
  return { name: `runner_${f}`, w: 96, h: 96, svg: svgWrap(96, 96, body, defs) };
}

function makeRiotShieldFrame(f: number): SpriteSpec {
  const stompY = [0, -3, 1, -2][f]!;
  const legL = [4, -3, -2, 3][f]!;
  const legR = [-3, 4, 3, -2][f]!;
  const shieldY = [0, -2, 2, -1][f]!;

  const defs = `
    <linearGradient id="rsSteel" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="#94a3b8"/><stop offset="45%" stop-color="#64748b"/><stop offset="100%" stop-color="#334155"/>
    </linearGradient>
    <linearGradient id="rsArmor" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0%" stop-color="#475569"/><stop offset="100%" stop-color="#1e293b"/>
    </linearGradient>`;

  const body = `
  <g transform="translate(56, ${56 + stompY})">
    <!-- Heavy boots -->
    <rect x="-24" y="${24 + legL}" width="18" height="20" rx="6" fill="#1e293b" stroke="${INK}" stroke-width="3.5"/>
    <rect x="6" y="${24 + legR}" width="18" height="20" rx="6" fill="#1e293b" stroke="${INK}" stroke-width="3.5"/>
    <!-- Hulking Armored Body -->
    <rect x="-32" y="-12" width="64" height="40" rx="14" fill="url(#rsArmor)" stroke="${INK}" stroke-width="3.8"/>
    <!-- Shoulder Pauldrons -->
    <ellipse cx="-30" cy="-6" rx="12" ry="15" fill="#64748b" stroke="${INK}" stroke-width="3.5"/>
    <ellipse cx="30" cy="-6" rx="12" ry="15" fill="#64748b" stroke="${INK}" stroke-width="3.5"/>
    <!-- Riot Helmet Head -->
    <rect x="-22" y="-42" width="44" height="36" rx="14" fill="url(#rsArmor)" stroke="${INK}" stroke-width="3.6"/>
    <rect x="-18" y="-30" width="36" height="14" rx="5" fill="#0f172a" stroke="${INK}" stroke-width="2.6"/>
    <rect x="-12" y="-26" width="9" height="6" rx="2" fill="#f59e0b"/>
    <rect x="3" y="-26" width="9" height="6" rx="2" fill="#f59e0b"/>
    <path d="M-16,-38 Q0,-43 16,-38" fill="none" stroke="#94a3b8" stroke-width="3" stroke-linecap="round"/>
    <!-- Massive Riveted Blast Door Shield in Front -->
    <g transform="translate(0, ${8 + shieldY})">
      <rect x="-36" y="-22" width="72" height="50" rx="10" fill="url(#rsSteel)" stroke="${INK}" stroke-width="4"/>
      <!-- Bevel & Inner Panel -->
      <rect x="-29" y="-15" width="58" height="36" rx="6" fill="#475569" stroke="${INK}" stroke-width="2.4"/>
      <!-- Hazard Chevron Strip -->
      <clipPath id="hzClip${f}"><rect x="-29" y="7" width="58" height="13" rx="3"/></clipPath>
      <g clip-path="url(#hzClip${f})">
        <rect x="-32" y="6" width="64" height="16" fill="#eab308"/>
        <path d="M-34,22 L-18,6 L-8,6 L-24,22 Z M-12,22 L4,6 L14,6 L-2,22 Z M10,22 L26,6 L36,6 L20,22 Z" fill="#18181b"/>
      </g>
      <!-- Cracked Viewport Slot -->
      <rect x="-18" y="-10" width="36" height="11" rx="3" fill="#0f172a" stroke="${INK}" stroke-width="2.4"/>
      <path d="M-14,-7 L-4,-2 M8,-8 L14,-3" stroke="#38bdf8" stroke-width="2" opacity="0.7"/>
      <!-- Steel Rivets -->
      <circle cx="-30" cy="-16" r="2.5" fill="#cbd5e1" stroke="${INK}" stroke-width="1.4"/>
      <circle cx="30" cy="-16" r="2.5" fill="#cbd5e1" stroke="${INK}" stroke-width="1.4"/>
      <circle cx="-30" cy="22" r="2.5" fill="#cbd5e1" stroke="${INK}" stroke-width="1.4"/>
      <circle cx="30" cy="22" r="2.5" fill="#cbd5e1" stroke="${INK}" stroke-width="1.4"/>
      <!-- Rim glint -->
      <path d="M-30,-19 L28,-19" stroke="#e2e8f0" stroke-width="2.4" stroke-linecap="round" opacity="0.7"/>
    </g>
  </g>`;
  return { name: `riot_shield_${f}`, w: 112, h: 112, svg: svgWrap(112, 112, body, defs) };
}

function makeSpitterFrame(f: number): SpriteSpec {
  const sacScale = [0.95, 1.07, 1.13, 1.0][f]!;
  const bob = [0, -2, -4, 1][f]!;
  const jawOpen = [2, 5, 9, 4][f]!;
  const legL = [3, -3, 2, -2][f]!;
  const legR = [-3, 3, -2, 2][f]!;

  const defs = `
    <radialGradient id="spSac" cx="40%" cy="35%" r="60%">
      <stop offset="0%" stop-color="#d9f99d"/><stop offset="50%" stop-color="#84cc16"/><stop offset="100%" stop-color="#3f6212"/>
    </radialGradient>
    <linearGradient id="spBody" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0%" stop-color="#4d6b53"/><stop offset="100%" stop-color="#273c2e"/>
    </linearGradient>`;

  const body = `
  <g transform="translate(48, ${50 + bob})">
    <!-- Pulsing Dorsal Acid Sacs -->
    <g transform="scale(${sacScale})">
      <circle cx="-18" cy="-16" r="14" fill="url(#spSac)" stroke="${INK}" stroke-width="3.2"/>
      <circle cx="18" cy="-16" r="14" fill="url(#spSac)" stroke="${INK}" stroke-width="3.2"/>
      <circle cx="0" cy="-24" r="13" fill="url(#spSac)" stroke="${INK}" stroke-width="3.2"/>
      <circle cx="-21" cy="-20" r="3.5" fill="#ecfccb" opacity="0.8"/>
      <circle cx="15" cy="-20" r="3.5" fill="#ecfccb" opacity="0.8"/>
    </g>
    <!-- Legs -->
    <rect x="-15" y="${18 + legL}" width="12" height="17" rx="5" fill="#233529" stroke="${INK}" stroke-width="3"/>
    <rect x="3" y="${18 + legR}" width="12" height="17" rx="5" fill="#233529" stroke="${INK}" stroke-width="3"/>
    <!-- Hunched Torso -->
    <ellipse cx="0" cy="8" rx="21" ry="18" fill="url(#spBody)" stroke="${INK}" stroke-width="3.4"/>
    <!-- Biohazard Bib -->
    <ellipse cx="0" cy="11" rx="11" ry="8" fill="#84cc16" opacity="0.55"/>
    <!-- Head with Gas Mask Snout -->
    <ellipse cx="0" cy="-12" rx="20" ry="18" fill="url(#spBody)" stroke="${INK}" stroke-width="3.5"/>
    <!-- Glowing green visor eyes -->
    <circle cx="-9" cy="-15" r="6" fill="#a3e635" stroke="${INK}" stroke-width="2.4"/>
    <circle cx="9" cy="-15" r="6" fill="#a3e635" stroke="${INK}" stroke-width="2.4"/>
    <circle cx="-10" cy="-16" r="2" fill="#f7fee7"/>
    <circle cx="8" cy="-16" r="2" fill="#f7fee7"/>
    <!-- Spitting Acid Maw -->
    <ellipse cx="0" cy="${-1 + jawOpen * 0.35}" rx="10" ry="${5 + jawOpen * 0.55}" fill="#1a2e05" stroke="${INK}" stroke-width="2.8"/>
    <circle cx="0" cy="${1 + jawOpen * 0.45}" r="${3.5 + jawOpen * 0.3}" fill="#bef264"/>
    ${f === 2 ? `<circle cx="0" cy="16" r="4" fill="#a3e635" stroke="${INK}" stroke-width="1.8"/>` : ''}
  </g>`;
  return { name: `spitter_${f}`, w: 96, h: 96, svg: svgWrap(96, 96, body, defs) };
}

function makeBomberFrame(f: number): SpriteSpec {
  const pulse = [0.95, 1.06, 1.14, 1.02][f]!;
  const coreColor = ['#fb923c', '#f97316', '#fef08a', '#ef4444'][f]!;
  const legL = [5, -5, 5, -4][f]!;
  const legR = [-5, 5, -5, 4][f]!;
  const tilt = [-4, 4, -3, 3][f]!;

  const defs = `
    <radialGradient id="bmGlow" cx="50%" cy="50%" r="50%">
      <stop offset="0%" stop-color="#fef08a"/><stop offset="45%" stop-color="${coreColor}"/><stop offset="100%" stop-color="#dc2626" stop-opacity="0"/>
    </radialGradient>
    <linearGradient id="bmDrum" x1="0" y1="0" x2="1" y2="0">
      <stop offset="0%" stop-color="#991b1b"/><stop offset="50%" stop-color="#ef4444"/><stop offset="100%" stop-color="#7f1d1d"/>
    </linearGradient>`;

  const body = `
  <g transform="translate(52, 54) rotate(${tilt})">
    <!-- Unstable Radiation Aura -->
    <circle cx="0" cy="4" r="${38 * pulse}" fill="url(#bmGlow)" opacity="0.55"/>
    <!-- Frantic Running Legs -->
    <rect x="-17" y="${22 + legL}" width="13" height="19" rx="6" fill="#27272a" stroke="${INK}" stroke-width="3.2"/>
    <rect x="4" y="${22 + legR}" width="13" height="19" rx="6" fill="#27272a" stroke="${INK}" stroke-width="3.2"/>
    <!-- Head peeking above reactor barrel -->
    <ellipse cx="0" cy="-26" rx="18" ry="15" fill="#7c5b48" stroke="${INK}" stroke-width="3.4"/>
    <circle cx="-7" cy="-27" r="4.5" fill="#fef08a" stroke="${INK}" stroke-width="2"/>
    <circle cx="7" cy="-27" r="4.5" fill="#fef08a" stroke="${INK}" stroke-width="2"/>
    <!-- Huge Volatile Reactor Barrel strapped to body -->
    <g transform="scale(${pulse})">
      <rect x="-25" y="-14" width="50" height="42" rx="14" fill="url(#bmDrum)" stroke="${INK}" stroke-width="3.8"/>
      <!-- Metal bands -->
      <rect x="-26" y="-6" width="52" height="6" rx="2" fill="#3f3f46" stroke="${INK}" stroke-width="2.2"/>
      <rect x="-26" y="16" width="52" height="6" rx="2" fill="#3f3f46" stroke="${INK}" stroke-width="2.2"/>
      <!-- Glowing volatile core window -->
      <circle cx="0" cy="8" r="11" fill="${coreColor}" stroke="${INK}" stroke-width="2.8"/>
      <path d="M0,1 L6,12 L-6,12 Z" fill="${INK}"/>
      <circle cx="0" cy="9" r="2.2" fill="#fef08a"/>
    </g>
    <!-- Clenched arms hugging barrel -->
    <ellipse cx="-26" cy="4" rx="8" ry="13" fill="#6b4e3d" stroke="${INK}" stroke-width="3.2"/>
    <ellipse cx="26" cy="4" rx="8" ry="13" fill="#6b4e3d" stroke="${INK}" stroke-width="3.2"/>
  </g>`;
  return { name: `bomber_${f}`, w: 104, h: 104, svg: svgWrap(104, 104, body, defs) };
}

function makeBatMutantFrame(f: number): SpriteSpec {
  // Dramatic 4-frame wingbeat: upstroke -> level -> downstroke -> tuck
  const wingAngles = [-34, -4, 34, 12][f]!;
  const bodyY = [4, -1, -6, 1][f]!;

  const defs = `
    <linearGradient id="btWing" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0%" stop-color="#9333ea"/><stop offset="55%" stop-color="#581c87"/><stop offset="100%" stop-color="#2e1065"/>
    </linearGradient>
    <linearGradient id="btBody" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0%" stop-color="#4c1d95"/><stop offset="100%" stop-color="#1e1b4b"/>
    </linearGradient>`;

  const body = `
  <g transform="translate(56, ${48 + bodyY})">
    <!-- Left Wing -->
    <g transform="translate(-10, -2) rotate(${wingAngles})">
      <path d="M0,0 C-14,-20 -34,-20 -44,-4 C-36,4 -32,12 -24,10 C-18,16 -10,16 0,8 Z" fill="url(#btWing)" stroke="${INK}" stroke-width="3.2" stroke-linejoin="round"/>
      <path d="M-2,0 L-38,-5 M-4,2 L-24,10 M-3,4 L-12,13" stroke="#d8b4fe" stroke-width="1.8" opacity="0.55"/>
    </g>
    <!-- Right Wing -->
    <g transform="translate(10, -2) scale(-1, 1) rotate(${wingAngles})">
      <path d="M0,0 C-14,-20 -34,-20 -44,-4 C-36,4 -32,12 -24,10 C-18,16 -10,16 0,8 Z" fill="url(#btWing)" stroke="${INK}" stroke-width="3.2" stroke-linejoin="round"/>
      <path d="M-2,0 L-38,-5 M-4,2 L-24,10 M-3,4 L-12,13" stroke="#d8b4fe" stroke-width="1.8" opacity="0.55"/>
    </g>
    <!-- Body & Sonar Ears -->
    <path d="M-15,-14 L-19,-32 L-5,-20 L5,-20 L19,-32 L15,-14 C20,4 13,20 0,22 C-13,20 -20,4 -15,-14 Z" fill="url(#btBody)" stroke="${INK}" stroke-width="3.4" stroke-linejoin="round"/>
    <!-- Inner Pink-Violet Ears -->
    <polygon points="-14,-18 -16,-27 -8,-20" fill="#ec4899"/>
    <polygon points="14,-18 16,-27 8,-20" fill="#ec4899"/>
    <!-- Glowing Crimson Sonar Eyes -->
    <circle cx="-7" cy="-6" r="4.5" fill="#fb7185" stroke="${INK}" stroke-width="2"/>
    <circle cx="7" cy="-6" r="4.5" fill="#fb7185" stroke="${INK}" stroke-width="2"/>
    <circle cx="-7" cy="-6" r="1.6" fill="#fff"/>
    <circle cx="7" cy="-6" r="1.6" fill="#fff"/>
    <!-- Fangs -->
    <polygon points="-5,4 -3,10 -1,4" fill="#f8fafc"/>
    <polygon points="5,4 3,10 1,4" fill="#f8fafc"/>
  </g>`;
  return { name: `bat_mutant_${f}`, w: 112, h: 96, svg: svgWrap(112, 96, body, defs) };
}

function makeFrostBruteFrame(f: number): SpriteSpec {
  const stomp = [0, -4, 1, -3][f]!;
  const legL = [5, -4, -3, 4][f]!;
  const legR = [-4, 5, 4, -3][f]!;
  const glow = [0.75, 1.0, 0.88, 0.72][f]!;
  const fistL = [-6, 6, 8, -4][f]!;
  const fistR = [6, -6, -8, 4][f]!;

  const defs = `
    <linearGradient id="fbIce" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="#e0f2fe"/><stop offset="40%" stop-color="#38bdf8"/><stop offset="100%" stop-color="#0369a1"/>
    </linearGradient>
    <linearGradient id="fbBody" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0%" stop-color="#334155"/><stop offset="100%" stop-color="#0f172a"/>
    </linearGradient>`;

  const body = `
  <g transform="translate(64, ${66 + stomp})">
    <!-- Glacial Legs -->
    <rect x="-28" y="${26 + legL}" width="21" height="24" rx="7" fill="url(#fbBody)" stroke="${INK}" stroke-width="3.8"/>
    <rect x="7" y="${26 + legR}" width="21" height="24" rx="7" fill="url(#fbBody)" stroke="${INK}" stroke-width="3.8"/>
    <!-- Massive Arms -->
    <g transform="translate(-40, ${4 + fistL})">
      <rect x="-12" y="-12" width="24" height="36" rx="10" fill="url(#fbIce)" stroke="${INK}" stroke-width="3.8"/>
      <polygon points="-14,-10 -20,-24 -2,-14" fill="#bae6fd" stroke="${INK}" stroke-width="2.8"/>
    </g>
    <g transform="translate(40, ${4 + fistR})">
      <rect x="-12" y="-12" width="24" height="36" rx="10" fill="url(#fbIce)" stroke="${INK}" stroke-width="3.8"/>
      <polygon points="14,-10 20,-24 2,-14" fill="#bae6fd" stroke="${INK}" stroke-width="2.8"/>
    </g>
    <!-- Armored Glacier Torso -->
    <rect x="-34" y="-18" width="68" height="48" rx="16" fill="url(#fbBody)" stroke="${INK}" stroke-width="4"/>
    <!-- Ice Shoulder Spikes -->
    <polygon points="-32,-16 -46,-36 -16,-24" fill="url(#fbIce)" stroke="${INK}" stroke-width="3.2"/>
    <polygon points="32,-16 46,-36 16,-24" fill="url(#fbIce)" stroke="${INK}" stroke-width="3.2"/>
    <!-- Glowing Cryo Core -->
    <polygon points="0,-6 14,8 0,22 -14,8" fill="#7dd3fc" stroke="${INK}" stroke-width="3" opacity="${glow}"/>
    <polygon points="0,0 7,8 0,16 -7,8" fill="#ffffff"/>
    <!-- Crowned Ice Head -->
    <rect x="-22" y="-48" width="44" height="36" rx="14" fill="url(#fbIce)" stroke="${INK}" stroke-width="3.8"/>
    <polygon points="-12,-48 -18,-60 -4,-50" fill="#e0f2fe" stroke="${INK}" stroke-width="2.6"/>
    <polygon points="0,-49 0,-63 8,-50" fill="#bae6fd" stroke="${INK}" stroke-width="2.6"/>
    <polygon points="12,-48 18,-60 4,-50" fill="#e0f2fe" stroke="${INK}" stroke-width="2.6"/>
    <!-- Glowing Visor -->
    <rect x="-15" y="-34" width="30" height="10" rx="4" fill="#082f49" stroke="${INK}" stroke-width="2.2"/>
    <rect x="-11" y="-31" width="9" height="4.5" rx="2" fill="#38bdf8"/>
    <rect x="2" y="-31" width="9" height="4.5" rx="2" fill="#38bdf8"/>
  </g>`;
  return { name: `frost_brute_${f}`, w: 128, h: 128, svg: svgWrap(128, 128, body, defs) };
}

function makePyroHulkFrame(f: number): SpriteSpec {
  const stomp = [0, -4, 1, -3][f]!;
  const legL = [5, -4, -3, 4][f]!;
  const legR = [-4, 5, 4, -3][f]!;
  const lavaBright = ['#fb923c', '#fef08a', '#f97316', '#fde047'][f]!;
  const smokeY = [-4, -10, -16, -8][f]!;

  const defs = `
    <linearGradient id="phObs" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0%" stop-color="#44403c"/><stop offset="100%" stop-color="#1c1917"/>
    </linearGradient>
    <radialGradient id="phCore" cx="50%" cy="50%" r="50%">
      <stop offset="0%" stop-color="#ffffff"/><stop offset="45%" stop-color="${lavaBright}"/><stop offset="100%" stop-color="#dc2626"/>
    </radialGradient>`;

  const body = `
  <g transform="translate(64, ${66 + stomp})">
    <!-- Chimney Exhausts + Ember Puffs -->
    <rect x="-34" y="-44" width="12" height="22" rx="3" fill="#292524" stroke="${INK}" stroke-width="3"/>
    <rect x="22" y="-44" width="12" height="22" rx="3" fill="#292524" stroke="${INK}" stroke-width="3"/>
    <circle cx="-28" cy="${-48 + smokeY * 0.4}" r="7" fill="${lavaBright}" opacity="0.75"/>
    <circle cx="28" cy="${-48 + smokeY * 0.5}" r="7" fill="#fb923c" opacity="0.75"/>
    <!-- Legs -->
    <rect x="-28" y="${26 + legL}" width="21" height="24" rx="7" fill="url(#phObs)" stroke="${INK}" stroke-width="3.8"/>
    <rect x="7" y="${26 + legR}" width="21" height="24" rx="7" fill="url(#phObs)" stroke="${INK}" stroke-width="3.8"/>
    <!-- Magma Fists -->
    <rect x="-50" y="-4" width="22" height="36" rx="10" fill="url(#phObs)" stroke="${INK}" stroke-width="3.8"/>
    <path d="M-45,14 L-34,20 L-42,27" fill="none" stroke="${lavaBright}" stroke-width="3.5" stroke-linecap="round"/>
    <rect x="28" y="-4" width="22" height="36" rx="10" fill="url(#phObs)" stroke="${INK}" stroke-width="3.8"/>
    <path d="M45,14 L34,20 L42,27" fill="none" stroke="${lavaBright}" stroke-width="3.5" stroke-linecap="round"/>
    <!-- Charred Furnace Torso -->
    <rect x="-34" y="-18" width="68" height="48" rx="16" fill="url(#phObs)" stroke="${INK}" stroke-width="4"/>
    <!-- Glowing Furnace Grille -->
    <rect x="-20" y="-4" width="40" height="26" rx="8" fill="url(#phCore)" stroke="${INK}" stroke-width="3"/>
    <line x1="-10" y1="-4" x2="-10" y2="22" stroke="${INK}" stroke-width="3.5"/>
    <line x1="0" y1="-4" x2="0" y2="22" stroke="${INK}" stroke-width="3.5"/>
    <line x1="10" y1="-4" x2="10" y2="22" stroke="${INK}" stroke-width="3.5"/>
    <!-- Horned Furnace Helm -->
    <rect x="-22" y="-46" width="44" height="34" rx="13" fill="url(#phObs)" stroke="${INK}" stroke-width="3.8"/>
    <path d="M-20,-34 L-33,-44 L-16,-44 Z" fill="#f97316" stroke="${INK}" stroke-width="2.6"/>
    <path d="M20,-34 L33,-44 L16,-44 Z" fill="#f97316" stroke="${INK}" stroke-width="2.6"/>
    <polygon points="-14,-31 -4,-28 -12,-24" fill="#fef08a"/>
    <polygon points="14,-31 4,-28 12,-24" fill="#fef08a"/>
  </g>`;
  return { name: `pyro_hulk_${f}`, w: 128, h: 128, svg: svgWrap(128, 128, body, defs) };
}

function makeVoltStalkerFrame(f: number): SpriteSpec {
  const dashY = [0, -5, 2, -4][f]!;
  const lean = [-7, 5, -5, 7][f]!;
  const arcPaths = [
    'M-30,-22 L-16,-34 L0,-24 L16,-36 L30,-22',
    'M-32,-20 L-12,-40 L4,-22 L18,-38 L32,-18',
    'M-28,-24 L-18,-30 L-2,-42 L14,-28 L30,-24',
    'M-30,-18 L-10,-36 L6,-30 L20,-42 L30,-20',
  ][f]!;

  const defs = `
    <linearGradient id="vsSuit" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0%" stop-color="#4c1d95"/><stop offset="100%" stop-color="#1e1b4b"/>
    </linearGradient>`;

  const body = `
  <g transform="translate(56, ${58 + dashY}) rotate(${lean})">
    <!-- Crackling Tesla Arc Between Shoulder Coils -->
    <path d="${arcPaths}" fill="none" stroke="#c084fc" stroke-width="6" stroke-linecap="round" stroke-linejoin="round" opacity="0.55"/>
    <path d="${arcPaths}" fill="none" stroke="#e0f2fe" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"/>
    <!-- Twin Shoulder Tesla Coils -->
    <rect x="-35" y="-22" width="12" height="22" rx="4" fill="#6d28d9" stroke="${INK}" stroke-width="3"/>
    <circle cx="-29" cy="-24" r="6" fill="#38bdf8" stroke="${INK}" stroke-width="2.4"/>
    <rect x="23" y="-22" width="12" height="22" rx="4" fill="#6d28d9" stroke="${INK}" stroke-width="3"/>
    <circle cx="29" cy="-24" r="6" fill="#38bdf8" stroke="${INK}" stroke-width="2.4"/>
    <!-- Nimble Legs -->
    <rect x="-18" y="${18 + (f % 2 === 0 ? 5 : -5)}" width="13" height="22" rx="6" fill="#1e1b4b" stroke="${INK}" stroke-width="3.2"/>
    <rect x="5" y="${18 + (f % 2 === 0 ? -5 : 5)}" width="13" height="22" rx="6" fill="#1e1b4b" stroke="${INK}" stroke-width="3.2"/>
    <!-- Sleek Cyber Assassin Torso -->
    <path d="M-24,-10 L24,-10 L18,22 L-18,22 Z" fill="url(#vsSuit)" stroke="${INK}" stroke-width="3.6" stroke-linejoin="round"/>
    <path d="M-4,-6 L4,2 L-2,2 L5,16 L-5,6 L1,6 Z" fill="#38bdf8"/>
    <!-- Sharp Visor Helmet -->
    <path d="M-21,-14 C-22,-42 22,-42 21,-14 L15,-4 L-15,-4 Z" fill="url(#vsSuit)" stroke="${INK}" stroke-width="3.6"/>
    <polygon points="-16,-18 16,-18 12,-10 -12,-10" fill="#06b6d4" stroke="${INK}" stroke-width="2.2"/>
    <line x1="-10" y1="-14" x2="10" y2="-14" stroke="#ffffff" stroke-width="2.5" stroke-linecap="round"/>
  </g>`;
  return { name: `volt_stalker_${f}`, w: 112, h: 112, svg: svgWrap(112, 112, body, defs) };
}

function makeNecroSummonerFrame(f: number): SpriteSpec {
  const hoverY = [0, -4, -6, -2][f]!;
  const ringR = [12, 19, 26, 32][f]!;
  const ringAlpha = [0.95, 0.72, 0.45, 0.2][f]!;
  const haloRot = [-8, 0, 8, 0][f]!;

  const defs = `
    <linearGradient id="nsRobe" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0%" stop-color="#115e59"/><stop offset="100%" stop-color="#042f2e"/>
    </linearGradient>`;

  const body = `
  <g transform="translate(56, ${58 + hoverY})">
    <!-- Cracked Radar Halo behind head -->
    <g transform="translate(0, -24) rotate(${haloRot})">
      <circle cx="0" cy="0" r="26" fill="none" stroke="#14b8a6" stroke-width="4" stroke-dasharray="18 7" opacity="0.8"/>
      <circle cx="0" cy="0" r="20" fill="none" stroke="#5eead4" stroke-width="2" opacity="0.5"/>
    </g>
    <!-- Hovering Cyber Cloak -->
    <path d="M-22,-8 L22,-8 L30,36 L14,28 L0,38 L-14,28 L-30,36 Z" fill="url(#nsRobe)" stroke="${INK}" stroke-width="3.6" stroke-linejoin="round"/>
    <!-- Glowing Rune Sash -->
    <rect x="-7" y="-2" width="14" height="32" rx="4" fill="#0f766e" stroke="${INK}" stroke-width="2.4"/>
    <circle cx="0" cy="8" r="4" fill="#2dd4bf"/>
    <circle cx="0" cy="20" r="3" fill="#2dd4bf"/>
    <!-- Hooded Skull/Sensor Head -->
    <path d="M-22,-10 C-22,-40 0,-46 0,-46 C0,-46 22,-40 22,-10 L16,0 L-16,0 Z" fill="url(#nsRobe)" stroke="${INK}" stroke-width="3.6"/>
    <ellipse cx="0" cy="-16" rx="14" ry="12" fill="#021917" stroke="${INK}" stroke-width="2.4"/>
    <!-- Triple Sensor Eyes -->
    <circle cx="-6" cy="-16" r="3.2" fill="#5eead4"/>
    <circle cx="6" cy="-16" r="3.2" fill="#5eead4"/>
    <circle cx="0" cy="-22" r="2.6" fill="#a7f3d0"/>
    <!-- Signal Staff + Expanding Broadcast Wave -->
    <g transform="translate(30, 0)">
      <rect x="-3" y="-26" width="6" height="58" rx="3" fill="#475569" stroke="${INK}" stroke-width="2.6"/>
      <circle cx="0" cy="-30" r="8" fill="#2dd4bf" stroke="${INK}" stroke-width="2.6"/>
      <circle cx="0" cy="-30" r="${ringR * 0.65}" fill="none" stroke="#5eead4" stroke-width="2.8" opacity="${ringAlpha}"/>
    </g>
  </g>`;
  return { name: `necro_summoner_${f}`, w: 112, h: 112, svg: svgWrap(112, 112, body, defs) };
}

// ============================================================================
// 2. 4 Chapter Bosses × 4 Frames + Lava Orb × 2 Frames (Inside L1 Single Atlas!)
// ============================================================================

function makeBossBulldozerFrame(f: number): SpriteSpec {
  const rumbleY = [0, -4, 2, -2][f]!;
  const bladeY = [0, 3, -3, 1][f]!;
  const treadShift = (f * 6) % 12;
  const exhaustGlow = [0.65, 1.0, 0.85, 0.55][f]!;

  const defs = `
    <linearGradient id="bdYellow" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0%" stop-color="#facc15"/><stop offset="55%" stop-color="#d97706"/><stop offset="100%" stop-color="#92400e"/>
    </linearGradient>
    <linearGradient id="bdSteel" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0%" stop-color="#94a3b8"/><stop offset="50%" stop-color="#475569"/><stop offset="100%" stop-color="#1e293b"/>
    </linearGradient>`;

  const body = `
  <g transform="translate(104, ${114 + rumbleY}) scale(0.92)">
    <!-- Twin Exhaust Smokestacks + Fire Bursts -->
    <rect x="-66" y="-86" width="18" height="44" rx="5" fill="#334155" stroke="${INK}" stroke-width="4.5"/>
    <rect x="48" y="-86" width="18" height="44" rx="5" fill="#334155" stroke="${INK}" stroke-width="4.5"/>
    <ellipse cx="-57" cy="${-92 - f * 2}" rx="12" ry="9" fill="#fb923c" opacity="${exhaustGlow}"/>
    <ellipse cx="57" cy="${-92 - ((f + 2) % 4) * 2}" rx="12" ry="9" fill="#f97316" opacity="${exhaustGlow}"/>
    <!-- Heavy Armored Treads -->
    <rect x="-86" y="-26" width="32" height="92" rx="10" fill="#1e293b" stroke="${INK}" stroke-width="5"/>
    <rect x="54" y="-26" width="32" height="92" rx="10" fill="#1e293b" stroke="${INK}" stroke-width="5"/>
    ${Array.from({ length: 6 }, (_, i) => {
      const ty = -18 + i * 14 + (treadShift % 14) - 4;
      return `<rect x="-83" y="${ty}" width="26" height="5" rx="2" fill="#475569"/><rect x="57" y="${ty}" width="26" height="5" rx="2" fill="#475569"/>`;
    }).join('')}
    <!-- Main Armored Chassis -->
    <rect x="-62" y="-58" width="124" height="104" rx="22" fill="url(#bdYellow)" stroke="${INK}" stroke-width="5"/>
    <path d="M-54,-48 Q0,-56 54,-48" fill="none" stroke="#fef08a" stroke-width="4" stroke-linecap="round" opacity="0.65"/>
    <!-- Central Armored Cab / Skull Visor -->
    <rect x="-40" y="-44" width="80" height="54" rx="14" fill="url(#bdSteel)" stroke="${INK}" stroke-width="4.5"/>
    <!-- Furnace Slit Eyes -->
    <rect x="-30" y="-26" width="60" height="18" rx="6" fill="#090d16" stroke="${INK}" stroke-width="3"/>
    <polygon points="-24,-22 -4,-17 -22,-12" fill="#ef4444"/>
    <polygon points="24,-22 4,-17 22,-12" fill="#ef4444"/>
    <circle cx="-14" cy="-17" r="3" fill="#fef08a"/>
    <circle cx="14" cy="-17" r="3" fill="#fef08a"/>
    <!-- Massive Spiked Bulldozer Plow Blade -->
    <g transform="translate(0, ${38 + bladeY})">
      <path d="M-92,-12 L92,-12 L84,34 L-84,34 Z" fill="url(#bdSteel)" stroke="${INK}" stroke-width="5" stroke-linejoin="round"/>
      <!-- Hazard Stripes on Blade -->
      <clipPath id="bdHz${f}"><path d="M-84,-6 L84,-6 L79,14 L-79,14 Z"/></clipPath>
      <g clip-path="url(#bdHz${f})">
        <rect x="-90" y="-8" width="180" height="24" fill="#eab308"/>
        <path d="M-86,16 L-62,-8 L-44,-8 L-68,16 Z M-46,16 L-22,-8 L-4,-8 L-28,16 Z M-6,16 L18,-8 L36,-8 L12,16 Z M34,16 L58,-8 L76,-8 L52,16 Z" fill="#18181b"/>
      </g>
      <!-- Ramming Teeth -->
      <polygon points="-76,34 -64,52 -52,34" fill="#cbd5e1" stroke="${INK}" stroke-width="3.5"/>
      <polygon points="-36,34 -24,54 -12,34" fill="#cbd5e1" stroke="${INK}" stroke-width="3.5"/>
      <polygon points="12,34 24,54 36,34" fill="#cbd5e1" stroke="${INK}" stroke-width="3.5"/>
      <polygon points="52,34 64,52 76,34" fill="#cbd5e1" stroke="${INK}" stroke-width="3.5"/>
    </g>
  </g>`;
  return { name: `boss_bulldozer_${f}`, w: 208, h: 208, svg: svgWrap(208, 208, body, defs) };
}

function makeBossVoltQueenFrame(f: number): SpriteSpec {
  const hover = [0, -5, -2, 4][f]!;
  const wingSpread = [1.0, 1.08, 0.96, 1.04][f]!;
  const corePulse = [1.0, 1.15, 0.95, 1.1][f]!;
  const boltShift = [0, 8, -8, 5][f]!;

  const defs = `
    <radialGradient id="vqCore" cx="50%" cy="50%" r="50%">
      <stop offset="0%" stop-color="#ffffff"/><stop offset="40%" stop-color="#38bdf8"/><stop offset="80%" stop-color="#9333ea"/><stop offset="100%" stop-color="#581c87" stop-opacity="0"/>
    </radialGradient>
    <linearGradient id="vqCarapace" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0%" stop-color="#6d28d9"/><stop offset="60%" stop-color="#3b0764"/><stop offset="100%" stop-color="#1e1b4b"/>
    </linearGradient>`;

  const body = `
  <g transform="translate(104, ${104 + hover})">
    <!-- Crackling Energy Wings -->
    <g transform="scale(${wingSpread}, 1)">
      <path d="M-24,-10 C-64,-58 -94,-30 -88,8 C-76,22 -52,20 -26,12 Z" fill="#a855f7" fill-opacity="0.45" stroke="#c084fc" stroke-width="3.5"/>
      <path d="M24,-10 C64,-58 94,-30 88,8 C76,22 52,20 26,12 Z" fill="#a855f7" fill-opacity="0.45" stroke="#c084fc" stroke-width="3.5"/>
      <path d="M-26,6 C-62,24 -78,52 -58,64 C-42,58 -30,42 -20,24 Z" fill="#38bdf8" fill-opacity="0.4" stroke="#7dd3fc" stroke-width="3"/>
      <path d="M26,6 C62,24 78,52 58,64 C42,58 30,42 20,24 Z" fill="#38bdf8" fill-opacity="0.4" stroke="#7dd3fc" stroke-width="3"/>
    </g>
    <!-- 4 Tesla Spire Pylons -->
    <g stroke="${INK}" stroke-width="4">
      <rect x="-70" y="-66" width="16" height="44" rx="5" fill="#4c1d95" transform="rotate(-18 -62 -44)"/>
      <circle cx="-68" cy="-68" r="10" fill="#38bdf8"/>
      <rect x="54" y="-66" width="16" height="44" rx="5" fill="#4c1d95" transform="rotate(18 62 -44)"/>
      <circle cx="68" cy="-68" r="10" fill="#38bdf8"/>
    </g>
    <!-- Arc Crown between spires -->
    <path d="M-64,-68 L${-28 + boltShift},-82 L${boltShift * -0.5},-66 L${28 - boltShift},-84 L64,-68" fill="none" stroke="#c084fc" stroke-width="7" stroke-linecap="round" opacity="0.65"/>
    <path d="M-64,-68 L${-28 + boltShift},-82 L${boltShift * -0.5},-66 L${28 - boltShift},-84 L64,-68" fill="none" stroke="#ffffff" stroke-width="3" stroke-linecap="round"/>
    <!-- Hive Abdomen + Storm Core -->
    <ellipse cx="0" cy="24" rx="44" ry="50" fill="url(#vqCarapace)" stroke="${INK}" stroke-width="5"/>
    <circle cx="0" cy="28" r="${30 * corePulse}" fill="url(#vqCore)"/>
    <circle cx="0" cy="28" r="14" fill="#e0f2fe" stroke="${INK}" stroke-width="3"/>
    <!-- Regal Insectoid Head -->
    <path d="M-38,-22 C-40,-66 40,-66 38,-22 L24,6 L-24,6 Z" fill="url(#vqCarapace)" stroke="${INK}" stroke-width="5"/>
    <!-- Crown Crest -->
    <polygon points="0,-78 -14,-50 14,-50" fill="#38bdf8" stroke="${INK}" stroke-width="3.5"/>
    <!-- Compound Glowing Eyes (4 eyes) -->
    <ellipse cx="-16" cy="-24" rx="8" ry="11" fill="#38bdf8" stroke="${INK}" stroke-width="2.8"/>
    <ellipse cx="16" cy="-24" rx="8" ry="11" fill="#38bdf8" stroke="${INK}" stroke-width="2.8"/>
    <circle cx="-16" cy="-26" r="3" fill="#ffffff"/>
    <circle cx="16" cy="-26" r="3" fill="#ffffff"/>
    <circle cx="-8" cy="-10" r="3.5" fill="#e879f9"/>
    <circle cx="8" cy="-10" r="3.5" fill="#e879f9"/>
  </g>`;
  return { name: `boss_volt_queen_${f}`, w: 208, h: 208, svg: svgWrap(208, 208, body, defs) };
}

function makeBossCryoTitanFrame(f: number): SpriteSpec {
  const stomp = [0, -5, 2, -3][f]!;
  const hammerL = [-8, 10, 6, -6][f]!;
  const hammerR = [8, -10, -6, 6][f]!;
  const coreAlpha = [0.85, 1.0, 0.9, 0.78][f]!;

  const defs = `
    <linearGradient id="ctGlacier" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="#f0f9ff"/><stop offset="40%" stop-color="#38bdf8"/><stop offset="100%" stop-color="#0369a1"/>
    </linearGradient>
    <linearGradient id="ctSteel" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0%" stop-color="#475569"/><stop offset="100%" stop-color="#0f172a"/>
    </linearGradient>`;

  const body = `
  <g transform="translate(104, ${114 + stomp}) scale(0.93)">
    <!-- Liquid Nitrogen Shoulder Tanks -->
    <rect x="-78" y="-74" width="26" height="58" rx="12" fill="url(#ctGlacier)" stroke="${INK}" stroke-width="4.5"/>
    <rect x="52" y="-74" width="26" height="58" rx="12" fill="url(#ctGlacier)" stroke="${INK}" stroke-width="4.5"/>
    <rect x="-72" y="-56" width="14" height="30" rx="5" fill="#e0f2fe" opacity="0.7"/>
    <rect x="58" y="-56" width="14" height="30" rx="5" fill="#e0f2fe" opacity="0.7"/>
    <!-- Pillar Legs -->
    <rect x="-46" y="${42 + (f % 2 === 0 ? 4 : -4)}" width="34" height="38" rx="10" fill="url(#ctSteel)" stroke="${INK}" stroke-width="5"/>
    <rect x="12" y="${42 + (f % 2 === 0 ? -4 : 4)}" width="34" height="38" rx="10" fill="url(#ctSteel)" stroke="${INK}" stroke-width="5"/>
    <!-- Gigantic Frost-Hammer Gauntlets -->
    <g transform="translate(-74, ${10 + hammerL})">
      <rect x="-22" y="-22" width="44" height="58" rx="14" fill="url(#ctGlacier)" stroke="${INK}" stroke-width="4.8"/>
      <polygon points="-22,30 -10,50 0,34 12,50 22,30" fill="#e0f2fe" stroke="${INK}" stroke-width="3.2"/>
    </g>
    <g transform="translate(74, ${10 + hammerR})">
      <rect x="-22" y="-22" width="44" height="58" rx="14" fill="url(#ctGlacier)" stroke="${INK}" stroke-width="4.8"/>
      <polygon points="-22,30 -10,50 0,34 12,50 22,30" fill="#e0f2fe" stroke="${INK}" stroke-width="3.2"/>
    </g>
    <!-- Colossus Torso -->
    <rect x="-56" y="-34" width="112" height="84" rx="22" fill="url(#ctSteel)" stroke="${INK}" stroke-width="5"/>
    <!-- Glacial Chest Plate -->
    <polygon points="0,-24 40,6 26,40 -26,40 -40,6" fill="url(#ctGlacier)" stroke="${INK}" stroke-width="4"/>
    <polygon points="0,-10 18,10 0,30 -18,10" fill="#ffffff" opacity="${coreAlpha}"/>
    <!-- Crowned Ice Titan Head -->
    <rect x="-32" y="-76" width="64" height="48" rx="16" fill="url(#ctSteel)" stroke="${INK}" stroke-width="4.8"/>
    <polygon points="-26,-74 -36,-96 -10,-78" fill="#bae6fd" stroke="${INK}" stroke-width="3.5"/>
    <polygon points="0,-78 -10,-100 10,-100" fill="#f0f9ff" stroke="${INK}" stroke-width="3.5"/>
    <polygon points="26,-74 36,-96 10,-78" fill="#bae6fd" stroke="${INK}" stroke-width="3.5"/>
    <!-- Glowing Visor -->
    <rect x="-22" y="-56" width="44" height="14" rx="5" fill="#082f49" stroke="${INK}" stroke-width="2.8"/>
    <rect x="-17" y="-52" width="34" height="6" rx="3" fill="#7dd3fc"/>
  </g>`;
  return { name: `boss_cryo_titan_${f}`, w: 208, h: 208, svg: svgWrap(208, 208, body, defs) };
}

function makeBossMeltdownFrame(f: number): SpriteSpec {
  const stomp = [0, -5, 2, -4][f]!;
  const coreScale = [0.96, 1.12, 1.04, 0.92][f]!;
  const cannonRecoilL = [0, -6, 0, 2][f]!;
  const cannonRecoilR = [2, 0, -6, 0][f]!;
  const glowColor = ['#f97316', '#fef08a', '#ef4444', '#fb923c'][f]!;

  const defs = `
    <linearGradient id="mdArmor" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0%" stop-color="#3f3f46"/><stop offset="55%" stop-color="#18181b"/><stop offset="100%" stop-color="#09090b"/>
    </linearGradient>
    <radialGradient id="mdCore" cx="50%" cy="50%" r="50%">
      <stop offset="0%" stop-color="#ffffff"/><stop offset="35%" stop-color="#fef08a"/><stop offset="70%" stop-color="${glowColor}"/><stop offset="100%" stop-color="#b91c1c"/>
    </radialGradient>`;

  const body = `
  <g transform="translate(112, ${114 + stomp})">
    <!-- Radiant Meltdown Halo -->
    <circle cx="0" cy="4" r="${82 * coreScale}" fill="url(#mdCore)" opacity="0.28"/>
    <!-- Twin Shoulder Lava Cannons -->
    <g transform="translate(-76, ${-46 + cannonRecoilL})">
      <rect x="-18" y="-34" width="36" height="68" rx="10" fill="url(#mdArmor)" stroke="${INK}" stroke-width="5"/>
      <ellipse cx="0" cy="34" rx="14" ry="8" fill="#fef08a" stroke="${INK}" stroke-width="3.5"/>
      <rect x="-10" y="-20" width="20" height="8" rx="2" fill="#f97316"/>
    </g>
    <g transform="translate(76, ${-46 + cannonRecoilR})">
      <rect x="-18" y="-34" width="36" height="68" rx="10" fill="url(#mdArmor)" stroke="${INK}" stroke-width="5"/>
      <ellipse cx="0" cy="34" rx="14" ry="8" fill="#fef08a" stroke="${INK}" stroke-width="3.5"/>
      <rect x="-10" y="-20" width="20" height="8" rx="2" fill="#f97316"/>
    </g>
    <!-- Heavy War Legs -->
    <rect x="-52" y="${46 + (f % 2 === 0 ? 5 : -5)}" width="36" height="44" rx="12" fill="url(#mdArmor)" stroke="${INK}" stroke-width="5"/>
    <rect x="16" y="${46 + (f % 2 === 0 ? -5 : 5)}" width="36" height="44" rx="12" fill="url(#mdArmor)" stroke="${INK}" stroke-width="5"/>
    <!-- Massive Obsidian Reactor Chassis -->
    <rect x="-64" y="-36" width="128" height="92" rx="26" fill="url(#mdArmor)" stroke="${INK}" stroke-width="5.5"/>
    <!-- Glowing Magma Cracks -->
    <path d="M-56,-14 L-36,4 L-50,24 M56,-14 L36,4 L50,24" fill="none" stroke="#f97316" stroke-width="4" stroke-linecap="round"/>
    <!-- Exposed Meltdown Reactor Core Cage -->
    <g transform="scale(${coreScale})">
      <circle cx="0" cy="12" r="34" fill="url(#mdCore)" stroke="${INK}" stroke-width="4.5"/>
      <path d="M-32,2 L32,2 M-32,22 L32,22 M-12,-20 L-12,44 M12,-20 L12,44" stroke="${INK}" stroke-width="4.5"/>
      <circle cx="0" cy="12" r="12" fill="#ffffff" opacity="0.9"/>
    </g>
    <!-- Horned Demon-Mech Head -->
    <rect x="-34" y="-82" width="68" height="52" rx="18" fill="url(#mdArmor)" stroke="${INK}" stroke-width="5"/>
    <path d="M-30,-66 L-64,-96 L-22,-84 Z" fill="#ef4444" stroke="${INK}" stroke-width="4" stroke-linejoin="round"/>
    <path d="M30,-66 L64,-96 L22,-84 Z" fill="#ef4444" stroke="${INK}" stroke-width="4" stroke-linejoin="round"/>
    <!-- Blazing Triple-Slit Eyes -->
    <polygon points="-24,-60 -4,-52 -22,-46" fill="#fef08a"/>
    <polygon points="24,-60 4,-52 22,-46" fill="#fef08a"/>
    <polygon points="0,-72 -6,-58 6,-58" fill="#fb923c"/>
  </g>`;
  return { name: `boss_meltdown_${f}`, w: 224, h: 224, svg: svgWrap(224, 224, body, defs) };
}

function makeLavaOrbFrame(f: number): SpriteSpec {
  const rot = f * 35;
  const defs = `
    <radialGradient id="loCore" cx="45%" cy="45%" r="55%">
      <stop offset="0%" stop-color="#ffffff"/><stop offset="40%" stop-color="#fef08a"/><stop offset="72%" stop-color="#f97316"/><stop offset="100%" stop-color="#dc2626" stop-opacity="0"/>
    </radialGradient>`;
  const body = `
  <g transform="translate(40, 40) rotate(${rot})">
    <circle cx="0" cy="0" r="36" fill="url(#loCore)"/>
    <path d="M-24,-10 L-14,-24 L6,-26 L24,-14 L26,8 L12,24 L-12,24 L-26,10 Z" fill="#451a03" stroke="${INK}" stroke-width="3.5" stroke-linejoin="round"/>
    <path d="M-16,-14 L0,-4 L16,-12 M-18,8 L0,-4 L14,14 M0,-4 L-2,18" fill="none" stroke="#fef08a" stroke-width="4" stroke-linecap="round"/>
    <circle cx="0" cy="-2" r="7" fill="#ffffff"/>
  </g>`;
  return { name: `lava_orb_${f}`, w: 80, h: 80, svg: svgWrap(80, 80, body, defs) };
}

// ============================================================================
// 3. Pioneer Turret Base, 4 Gun Skins & Muzzle Flashes (pointing UP -Y)
// ============================================================================

function makeTurretBase(): SpriteSpec {
  const defs = `
    <linearGradient id="tbMetal" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0%" stop-color="#64748b"/><stop offset="50%" stop-color="#334155"/><stop offset="100%" stop-color="#0f172a"/>
    </linearGradient>`;
  const body = `
  <g transform="translate(72, 72)">
    <!-- Outer Armored Octagon Pedestal -->
    <polygon points="-44,-54 44,-54 62,-26 62,26 44,54 -44,54 -62,26 -62,-26" fill="url(#tbMetal)" stroke="${INK}" stroke-width="4.5" stroke-linejoin="round"/>
    <!-- Caution Ring -->
    <circle cx="0" cy="0" r="46" fill="#1e293b" stroke="#f59e0b" stroke-width="5" stroke-dasharray="14 8"/>
    <circle cx="0" cy="0" r="36" fill="#334155" stroke="${INK}" stroke-width="4"/>
    <!-- Rivets -->
    <circle cx="-46" cy="-34" r="4" fill="#94a3b8" stroke="${INK}" stroke-width="2"/>
    <circle cx="46" cy="-34" r="4" fill="#94a3b8" stroke="${INK}" stroke-width="2"/>
    <circle cx="-46" cy="34" r="4" fill="#94a3b8" stroke="${INK}" stroke-width="2"/>
    <circle cx="46" cy="34" r="4" fill="#94a3b8" stroke="${INK}" stroke-width="2"/>
    <!-- Central Turret Mount Ring -->
    <circle cx="0" cy="0" r="22" fill="#0f172a" stroke="#38bdf8" stroke-width="3"/>
    <circle cx="0" cy="0" r="10" fill="#38bdf8" opacity="0.6"/>
  </g>`;
  return { name: 'turret_base', w: 144, h: 144, svg: svgWrap(144, 144, body, defs) };
}

function makeGunSkin(
  skin: 'standard_rifle' | 'twin_gatling' | 'pulse_carbine' | 'frostfire_twin',
): SpriteSpec {
  // All gun barrels are centered horizontally and point UP (-Y), pivot around (w/2, h*0.64)
  if (skin === 'standard_rifle') {
    const defs = `
      <linearGradient id="gStd" x1="0" y1="0" x2="1" y2="0">
        <stop offset="0%" stop-color="#475569"/><stop offset="50%" stop-color="#94a3b8"/><stop offset="100%" stop-color="#334155"/>
      </linearGradient>`;
    const body = `
    <g transform="translate(56, 92)">
      <!-- Operator Shoulders & Helmet -->
      <rect x="-32" y="-8" width="64" height="36" rx="14" fill="#334155" stroke="${INK}" stroke-width="4"/>
      <circle cx="0" cy="14" r="22" fill="#475569" stroke="${INK}" stroke-width="4"/>
      <path d="M-15,6 Q0,-2 15,6 L13,16 Q0,20 -13,16 Z" fill="#38bdf8" stroke="${INK}" stroke-width="2.6"/>
      <!-- Assault Rifle Barrel -->
      <rect x="-12" y="-76" width="24" height="68" rx="6" fill="url(#gStd)" stroke="${INK}" stroke-width="4"/>
      <rect x="-7" y="-86" width="14" height="16" rx="3" fill="#1e293b" stroke="${INK}" stroke-width="3.2"/>
      <!-- Tactical Rail & Amber Optic -->
      <rect x="-6" y="-56" width="12" height="30" rx="3" fill="#1e293b"/>
      <circle cx="0" cy="-42" r="4.5" fill="#f59e0b"/>
      <rect x="-16" y="-26" width="32" height="22" rx="6" fill="#64748b" stroke="${INK}" stroke-width="3.6"/>
    </g>`;
    return {
      name: `gun_${skin}`,
      w: 112,
      h: 144,
      svg: svgWrap(112, 144, body, defs),
      anchor: { x: 0.5, y: 0.64 },
    };
  }

  if (skin === 'twin_gatling') {
    const defs = `
      <linearGradient id="gGold" x1="0" y1="0" x2="1" y2="0">
        <stop offset="0%" stop-color="#b45309"/><stop offset="50%" stop-color="#fde047"/><stop offset="100%" stop-color="#92400e"/>
      </linearGradient>`;
    const body = `
    <g transform="translate(64, 92)">
      <!-- Twin Gold Rotary Barrels -->
      <rect x="-30" y="-84" width="20" height="72" rx="5" fill="url(#gGold)" stroke="${INK}" stroke-width="3.8"/>
      <rect x="10" y="-84" width="20" height="72" rx="5" fill="url(#gGold)" stroke="${INK}" stroke-width="3.8"/>
      <line x1="-20" y1="-82" x2="-20" y2="-16" stroke="${INK}" stroke-width="2.6"/>
      <line x1="20" y1="-82" x2="20" y2="-16" stroke="${INK}" stroke-width="2.6"/>
      <!-- Cooling Rings -->
      <rect x="-33" y="-68" width="26" height="8" rx="2" fill="#451a03" stroke="${INK}" stroke-width="2.4"/>
      <rect x="7" y="-68" width="26" height="8" rx="2" fill="#451a03" stroke="${INK}" stroke-width="2.4"/>
      <rect x="-33" y="-44" width="26" height="8" rx="2" fill="#451a03" stroke="${INK}" stroke-width="2.4"/>
      <rect x="7" y="-44" width="26" height="8" rx="2" fill="#451a03" stroke="${INK}" stroke-width="2.4"/>
      <!-- Golden Turret Receiver & Operator -->
      <rect x="-38" y="-22" width="76" height="46" rx="14" fill="url(#gGold)" stroke="${INK}" stroke-width="4.2"/>
      <circle cx="0" cy="12" r="22" fill="#1e293b" stroke="${INK}" stroke-width="4"/>
      <path d="M-15,4 Q0,-4 15,4 L13,14 Q0,18 -13,14 Z" fill="#facc15" stroke="${INK}" stroke-width="2.6"/>
    </g>`;
    return {
      name: `gun_${skin}`,
      w: 128,
      h: 144,
      svg: svgWrap(128, 144, body, defs),
      anchor: { x: 0.5, y: 0.64 },
    };
  }

  if (skin === 'pulse_carbine') {
    const defs = `
      <linearGradient id="gPulse" x1="0" y1="0" x2="1" y2="0">
        <stop offset="0%" stop-color="#0369a1"/><stop offset="50%" stop-color="#38bdf8"/><stop offset="100%" stop-color="#0c4a6e"/>
      </linearGradient>`;
    const body = `
    <g transform="translate(60, 92)">
      <!-- Glowing Electromagnetic Core Channel -->
      <rect x="-7" y="-84" width="14" height="72" rx="4" fill="#e0f2fe"/>
      <!-- Twin Rail Forks -->
      <rect x="-22" y="-86" width="13" height="76" rx="4" fill="url(#gPulse)" stroke="${INK}" stroke-width="3.6"/>
      <rect x="9" y="-86" width="13" height="76" rx="4" fill="url(#gPulse)" stroke="${INK}" stroke-width="3.6"/>
      <!-- Induction Coils -->
      <rect x="-25" y="-66" width="50" height="7" rx="3" fill="#7dd3fc" stroke="${INK}" stroke-width="2.4"/>
      <rect x="-25" y="-44" width="50" height="7" rx="3" fill="#7dd3fc" stroke="${INK}" stroke-width="2.4"/>
      <!-- Sleek Housing + Cyber Visor -->
      <polygon points="-34,-18 34,-18 40,22 -40,22" fill="#0f172a" stroke="${INK}" stroke-width="4.2" stroke-linejoin="round"/>
      <circle cx="0" cy="12" r="21" fill="url(#gPulse)" stroke="${INK}" stroke-width="3.8"/>
      <path d="M-15,5 L15,5 L11,15 L-11,15 Z" fill="#e0f2fe" stroke="${INK}" stroke-width="2.4"/>
    </g>`;
    return {
      name: `gun_${skin}`,
      w: 120,
      h: 144,
      svg: svgWrap(120, 144, body, defs),
      anchor: { x: 0.5, y: 0.64 },
    };
  }

  // frostfire_twin
  const defs = `
    <linearGradient id="gCryo" x1="0" y1="0" x2="1" y2="0">
      <stop offset="0%" stop-color="#0284c7"/><stop offset="50%" stop-color="#7dd3fc"/><stop offset="100%" stop-color="#0369a1"/>
    </linearGradient>
    <linearGradient id="gPyro" x1="0" y1="0" x2="1" y2="0">
      <stop offset="0%" stop-color="#c2410c"/><stop offset="50%" stop-color="#fb923c"/><stop offset="100%" stop-color="#9a3412"/>
    </linearGradient>`;
  const body = `
  <g transform="translate(68, 92)">
    <!-- Left Cryo Barrel -->
    <rect x="-34" y="-86" width="24" height="74" rx="7" fill="url(#gCryo)" stroke="${INK}" stroke-width="4"/>
    <rect x="-28" y="-76" width="12" height="50" rx="4" fill="#e0f2fe" opacity="0.8"/>
    <!-- Right Pyro Barrel -->
    <rect x="10" y="-86" width="24" height="74" rx="7" fill="url(#gPyro)" stroke="${INK}" stroke-width="4"/>
    <rect x="16" y="-76" width="12" height="50" rx="4" fill="#fef08a" opacity="0.85"/>
    <!-- Dual Reactor Chassis -->
    <rect x="-42" y="-22" width="84" height="48" rx="16" fill="#1e293b" stroke="${INK}" stroke-width="4.4"/>
    <path d="M-36,-16 L0,-16 L0,20 L-36,20 Z" fill="#0284c7" opacity="0.5"/>
    <path d="M0,-16 L36,-16 L36,20 L0,20 Z" fill="#ea580c" opacity="0.5"/>
    <!-- Twin Core Operator Helmet -->
    <circle cx="0" cy="12" r="22" fill="#0f172a" stroke="${INK}" stroke-width="4"/>
    <path d="M-15,4 L0,4 L0,16 L-13,14 Z" fill="#38bdf8"/>
    <path d="M0,4 L15,4 L13,14 L0,16 Z" fill="#fb923c"/>
  </g>`;
  return {
    name: `gun_${skin}`,
    w: 136,
    h: 144,
    svg: svgWrap(136, 144, body, defs),
    anchor: { x: 0.5, y: 0.64 },
  };
}

function makeMuzzleFlash(f: number): SpriteSpec {
  const scale = f === 0 ? 1.0 : 0.85;
  const rot = f === 0 ? 0 : 22;
  const defs = `
    <radialGradient id="mfG${f}" cx="50%" cy="75%" r="60%">
      <stop offset="0%" stop-color="#ffffff"/><stop offset="40%" stop-color="#fef08a"/><stop offset="78%" stop-color="#f97316"/><stop offset="100%" stop-color="#f97316" stop-opacity="0"/>
    </radialGradient>`;
  const body = `
  <g transform="translate(40, 72) scale(${scale}) rotate(${rot})">
    <ellipse cx="0" cy="-24" rx="28" ry="42" fill="url(#mfG${f})"/>
    <polygon points="0,-68 10,-22 32,-34 14,-8 28,4 0,-8 -28,4 -14,-8 -32,-34 -10,-22" fill="#fffbeb" opacity="0.95"/>
  </g>`;
  return {
    name: `muzzle_flash_${f}`,
    w: 80,
    h: 96,
    svg: svgWrap(80, 96, body, defs),
    anchor: { x: 0.5, y: 0.78 },
  };
}

// ============================================================================
// 4. Wall 3 States (544 × 112) — Bastion Wall with High-Voltage Fence & Rivets
// ============================================================================

function makeWallState(state: 'ok' | 'damaged' | 'critical'): SpriteSpec {
  const wireColor = state === 'ok' ? '#38bdf8' : state === 'damaged' ? '#f59e0b' : '#ef4444';
  const lampColor = state === 'ok' ? '#22d3ee' : state === 'damaged' ? '#f59e0b' : '#ff2e4d';

  const defs = `
    <linearGradient id="wlTop_${state}" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0%" stop-color="#64748b"/><stop offset="100%" stop-color="#334155"/>
    </linearGradient>
    <linearGradient id="wlFace_${state}" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0%" stop-color="#334155"/><stop offset="100%" stop-color="#1e293b"/>
    </linearGradient>`;

  const panels = Array.from({ length: 6 }, (_, i) => {
    const px = 14 + i * 86;
    return `
      <rect x="${px}" y="38" width="76" height="58" rx="6" fill="url(#wlFace_${state})" stroke="${INK}" stroke-width="3.2"/>
      <circle cx="${px + 10}" cy="48" r="3" fill="#94a3b8" stroke="${INK}" stroke-width="1.4"/>
      <circle cx="${px + 66}" cy="48" r="3" fill="#94a3b8" stroke="${INK}" stroke-width="1.4"/>
      <circle cx="${px + 10}" cy="86" r="3" fill="#94a3b8" stroke="${INK}" stroke-width="1.4"/>
      <circle cx="${px + 66}" cy="86" r="3" fill="#94a3b8" stroke="${INK}" stroke-width="1.4"/>
      <rect x="${px + 24}" y="52" width="28" height="8" rx="3" fill="${lampColor}" opacity="${state === 'ok' ? 0.85 : 0.95}"/>`;
  }).join('');

  const cracks =
    state === 'ok'
      ? ''
      : state === 'damaged'
        ? `
      <path d="M96,34 L112,58 L104,76 L124,94 M310,32 L294,54 L308,74 M440,36 L454,60 L446,84" fill="none" stroke="${INK}" stroke-width="4" stroke-linecap="round"/>
      <ellipse cx="110" cy="54" rx="22" ry="12" fill="#0f172a" opacity="0.45"/>
      <ellipse cx="448" cy="58" rx="18" ry="11" fill="#0f172a" opacity="0.45"/>`
        : `
      <path d="M84,26 L108,58 L96,86 L124,104 M218,28 L234,64 L214,98 M332,26 L312,62 L338,96 M436,28 L458,66 L442,100" fill="none" stroke="${INK}" stroke-width="5" stroke-linecap="round"/>
      <path d="M84,26 L108,58 L96,86 M332,26 L312,62 L338,96" fill="none" stroke="#ef4444" stroke-width="2.2" opacity="0.85"/>
      <ellipse cx="106" cy="60" rx="32" ry="18" fill="#09090b" opacity="0.6"/>
      <ellipse cx="322" cy="62" rx="36" ry="20" fill="#09090b" opacity="0.6"/>
      <ellipse cx="446" cy="64" rx="28" ry="16" fill="#09090b" opacity="0.55"/>`;

  const wirePath =
    state === 'critical'
      ? 'M8,16 L112,12 L148,22 M198,20 L312,14 L350,24 M398,18 L536,14'
      : 'M8,15 L536,15';

  const body = `
  <g>
    <!-- High-Voltage Electric Fence Posts -->
    ${Array.from({ length: 7 }, (_, i) => {
      const x = 12 + i * 86;
      return `<rect x="${x - 5}" y="4" width="10" height="28" rx="3" fill="#475569" stroke="${INK}" stroke-width="2.8"/>
              <circle cx="${x}" cy="10" r="4.5" fill="${wireColor}"/>`;
    }).join('')}
    <!-- High-Voltage Wire Glow -->
    <path d="${wirePath}" fill="none" stroke="${wireColor}" stroke-width="7" opacity="0.45" stroke-linecap="round"/>
    <path d="${wirePath}" fill="none" stroke="#ffffff" stroke-width="2.4" stroke-linecap="round"/>
    <!-- Main Reinforced Wall Slab -->
    <rect x="4" y="24" width="536" height="84" rx="8" fill="url(#wlTop_${state})" stroke="${INK}" stroke-width="4.5"/>
    <!-- Caution Stripe Bar -->
    <clipPath id="wlHz_${state}"><rect x="8" y="27" width="528" height="10" rx="2"/></clipPath>
    <g clip-path="url(#wlHz_${state})">
      <rect x="8" y="27" width="528" height="10" fill="#eab308"/>
      ${Array.from({ length: 24 }, (_, i) => `<polygon points="${i * 24},37 ${i * 24 + 12},27 ${i * 24 + 22},27 ${i * 24 + 10},37" fill="#18181b"/>`).join('')}
    </g>
    <!-- Armored Wall Panels -->
    ${panels}
    ${cracks}
  </g>`;
  return { name: `wall_${state}`, w: 544, h: 112, svg: svgWrap(544, 112, body, defs) };
}

// ============================================================================
// 5. Projectiles (pointing UP -Y) + 3 Electric Arcs (horizontal X)
// ============================================================================

function makeProjectiles(): SpriteSpec[] {
  const list: SpriteSpec[] = [];

  const bulletSpec = (
    name: string,
    w: number,
    h: number,
    outer: string,
    inner: string,
    tail: string,
  ): SpriteSpec => ({
    name,
    w,
    h,
    svg: svgWrap(
      w,
      h,
      `<ellipse cx="${w / 2}" cy="${h * 0.52}" rx="${w * 0.34}" ry="${h * 0.44}" fill="${tail}" opacity="0.45"/>
       <path d="M${w / 2},4 C${w * 0.8},14 ${w * 0.78},${h * 0.6} ${w / 2},${h - 4} C${w * 0.22},${h * 0.6} ${w * 0.2},14 ${w / 2},4 Z" fill="${outer}" stroke="${INK}" stroke-width="2.2"/>
       <ellipse cx="${w / 2}" cy="${h * 0.34}" rx="${w * 0.16}" ry="${h * 0.22}" fill="${inner}"/>`,
    ),
  });

  list.push(
    bulletSpec('proj_bullet_physical', 32, 64, '#f59e0b', '#fef9c3', '#fbbf24'),
    bulletSpec('proj_bullet_fire', 36, 68, '#f97316', '#fef08a', '#ef4444'),
    bulletSpec('proj_bullet_ice', 36, 68, '#38bdf8', '#f0f9ff', '#0284c7'),
    bulletSpec('proj_bullet_electric', 36, 68, '#a855f7', '#f5d0fe', '#38bdf8'),
    bulletSpec('proj_bullet_gatling', 32, 68, '#facc15', '#ffffff', '#f59e0b'),
    bulletSpec('proj_bullet_pulse', 36, 72, '#06b6d4', '#ffffff', '#38bdf8'),
    bulletSpec('proj_bullet_split', 28, 44, '#fbbf24', '#ffffff', '#f97316'),
  );

  // Frostfire dual-helix bullet
  list.push({
    name: 'proj_bullet_frostfire',
    w: 40,
    h: 72,
    svg: svgWrap(
      40,
      72,
      `<path d="M16,6 C8,24 10,48 16,66 L20,66 L20,6 Z" fill="#38bdf8" stroke="${INK}" stroke-width="2"/>
       <path d="M24,6 C32,24 30,48 24,66 L20,66 L20,6 Z" fill="#f97316" stroke="${INK}" stroke-width="2"/>
       <ellipse cx="20" cy="24" rx="5" ry="14" fill="#ffffff"/>`,
    ),
  });

  // Wind blade (crescent pointing UP)
  list.push({
    name: 'proj_wind_blade',
    w: 76,
    h: 44,
    svg: svgWrap(
      76,
      44,
      `<path d="M6,34 C16,6 60,6 70,34 C56,22 20,22 6,34 Z" fill="#34d399" stroke="${INK}" stroke-width="3" stroke-linejoin="round"/>
       <path d="M14,27 C24,11 52,11 62,27 C48,20 28,20 14,27 Z" fill="#d1fae5"/>`,
    ),
  });

  // Thermobaric Rocket
  list.push({
    name: 'proj_thermobaric',
    w: 56,
    h: 76,
    svg: svgWrap(
      56,
      76,
      `<ellipse cx="28" cy="60" rx="14" ry="14" fill="#f97316" opacity="0.7"/>
       <ellipse cx="28" cy="58" rx="8" ry="10" fill="#fef08a"/>
       <polygon points="10,44 20,30 20,50" fill="#dc2626" stroke="${INK}" stroke-width="2.6"/>
       <polygon points="46,44 36,30 36,50" fill="#dc2626" stroke="${INK}" stroke-width="2.6"/>
       <path d="M28,4 C39,14 40,34 38,52 L18,52 C16,34 17,14 28,4 Z" fill="#ea580c" stroke="${INK}" stroke-width="3.2"/>
       <rect x="19" y="24" width="18" height="9" fill="#facc15" stroke="${INK}" stroke-width="2"/>
       <ellipse cx="28" cy="18" rx="4" ry="6" fill="#ffedd5" opacity="0.8"/>`,
    ),
  });

  // Dry Ice Lance
  list.push({
    name: 'proj_dry_ice',
    w: 52,
    h: 72,
    svg: svgWrap(
      52,
      72,
      `<polygon points="26,3 42,28 34,64 26,56 18,64 10,28" fill="#38bdf8" stroke="${INK}" stroke-width="3.2" stroke-linejoin="round"/>
       <polygon points="26,8 35,28 26,50 17,28" fill="#e0f2fe"/>
       <line x1="26" y1="8" x2="26" y2="52" stroke="#ffffff" stroke-width="2.5"/>`,
    ),
  });

  // Drone Bombs (standard, napalm, cryo)
  const makeBomb = (name: string, bodyColor: string, bandColor: string, glow: string): SpriteSpec => ({
    name,
    w: 48,
    h: 60,
    svg: svgWrap(
      48,
      60,
      `<circle cx="24" cy="34" r="20" fill="${glow}" opacity="0.4"/>
       <polygon points="12,14 24,4 36,14" fill="#475569" stroke="${INK}" stroke-width="2.6"/>
       <ellipse cx="24" cy="34" rx="14" ry="19" fill="${bodyColor}" stroke="${INK}" stroke-width="3.2"/>
       <rect x="11" y="28" width="26" height="8" rx="2" fill="${bandColor}" stroke="${INK}" stroke-width="2"/>
       <circle cx="24" cy="44" r="4" fill="#ffffff" opacity="0.8"/>`,
    ),
  });
  list.push(
    makeBomb('proj_drone_bomb', '#64748b', '#facc15', '#fbbf24'),
    makeBomb('proj_napalm_bomb', '#dc2626', '#fef08a', '#f97316'),
    makeBomb('proj_cryo_bomb', '#0284c7', '#e0f2fe', '#38bdf8'),
  );

  // Enemy Spit & Boss Volt Orb
  list.push({
    name: 'proj_enemy_spit',
    w: 44,
    h: 44,
    svg: svgWrap(
      44,
      44,
      `<circle cx="22" cy="22" r="18" fill="#84cc16" opacity="0.4"/>
       <circle cx="22" cy="22" r="13" fill="#65a30d" stroke="${INK}" stroke-width="3"/>
       <circle cx="18" cy="18" r="4.5" fill="#d9f99d"/>
       <circle cx="27" cy="26" r="2.5" fill="#bef264"/>`,
    ),
  });
  list.push({
    name: 'proj_enemy_volt',
    w: 48,
    h: 48,
    svg: svgWrap(
      48,
      48,
      `<circle cx="24" cy="24" r="21" fill="#a855f7" opacity="0.5"/>
       <circle cx="24" cy="24" r="14" fill="#e879f9" stroke="${INK}" stroke-width="3"/>
       <path d="M10,24 L18,16 L24,26 L32,14 L38,24" fill="none" stroke="#ffffff" stroke-width="3" stroke-linecap="round"/>`,
    ),
  });

  // 3 Distinct Jagged Electric Arcs (256 × 64, horizontal left->right for zero-Graphics batched stretching!)
  const arcPaths = [
    {
      main: 'M4,32 L34,20 L60,42 L94,16 L128,44 L162,18 L194,40 L226,22 L252,32',
      branch1: 'M60,42 L78,56',
      branch2: 'M162,18 L184,6',
    },
    {
      main: 'M4,32 L28,44 L66,14 L102,46 L140,18 L174,46 L210,16 L236,38 L252,32',
      branch1: 'M102,46 L122,58',
      branch2: 'M140,18 L156,6',
    },
    {
      main: 'M4,32 L40,26 L72,46 L108,12 L138,38 L176,14 L208,44 L234,24 L252,32',
      branch1: 'M72,46 L56,58',
      branch2: 'M176,14 L198,8',
    },
  ];
  arcPaths.forEach((ap, i) => {
    list.push({
      name: `arc_${i}`,
      w: 256,
      h: 64,
      svg: svgWrap(
        256,
        64,
        `<path d="${ap.main}" fill="none" stroke="#a855f7" stroke-width="14" stroke-linecap="round" stroke-linejoin="round" opacity="0.45"/>
         <path d="${ap.main}" fill="none" stroke="#38bdf8" stroke-width="8" stroke-linecap="round" stroke-linejoin="round" opacity="0.8"/>
         <path d="${ap.branch1} ${ap.branch2}" fill="none" stroke="#38bdf8" stroke-width="5" stroke-linecap="round" opacity="0.7"/>
         <path d="${ap.main}" fill="none" stroke="#ffffff" stroke-width="3.5" stroke-linecap="round" stroke-linejoin="round"/>
         <path d="${ap.branch1} ${ap.branch2}" fill="none" stroke="#ffffff" stroke-width="2" stroke-linecap="round"/>`,
      ),
      anchor: { x: 0, y: 0.5 },
    });
  });

  return list;
}

// ============================================================================
// 6. Hazards, Vehicles, Lasers, Drones, Overlays & Particles
// ============================================================================

function makeHazardsAndFx(): SpriteSpec[] {
  const list: SpriteSpec[] = [];

  // Cyclones (3 variants)
  const makeVortex = (name: string, outer: string, mid: string, core: string): SpriteSpec => ({
    name,
    w: 144,
    h: 144,
    svg: svgWrap(
      144,
      144,
      `<g transform="translate(72, 72)">
         <circle cx="0" cy="0" r="64" fill="${outer}" opacity="0.22"/>
         <path d="M-52,-12 C-42,-54 32,-62 56,-20 C68,2 50,48 16,56" fill="none" stroke="${outer}" stroke-width="11" stroke-linecap="round" opacity="0.85"/>
         <path d="M52,12 C42,54 -32,62 -56,20 C-68,-2 -50,-48 -16,-56" fill="none" stroke="${mid}" stroke-width="9" stroke-linecap="round" opacity="0.9"/>
         <path d="M-32,-8 C-24,-34 20,-38 34,-12 C42,4 28,30 8,34" fill="none" stroke="${core}" stroke-width="6" stroke-linecap="round"/>
         <circle cx="0" cy="0" r="14" fill="${core}" opacity="0.85"/>
       </g>`,
    ),
  });
  list.push(
    makeVortex('haz_cyclone', '#10b981', '#34d399', '#d1fae5'),
    makeVortex('haz_fire_tornado', '#dc2626', '#f97316', '#fef08a'),
    makeVortex('haz_blizzard_vortex', '#0284c7', '#38bdf8', '#f0f9ff'),
  );

  // Ground zones (fire_zone, scorched_trail, cryo_mist)
  list.push({
    name: 'haz_fire_zone',
    w: 160,
    h: 160,
    svg: svgWrap(
      160,
      160,
      `<defs><radialGradient id="fzG" cx="50%" cy="50%" r="50%"><stop offset="0%" stop-color="#fef08a" stop-opacity="0.9"/><stop offset="50%" stop-color="#f97316" stop-opacity="0.72"/><stop offset="100%" stop-color="#b91c1c" stop-opacity="0"/></radialGradient></defs>
       <circle cx="80" cy="80" r="76" fill="url(#fzG)"/>
       <path d="M40,94 Q48,60 62,80 Q74,40 88,78 Q106,54 118,92 Q96,116 62,114 Z" fill="#fb923c" opacity="0.75"/>
       <path d="M54,96 Q68,66 80,86 Q94,62 104,96 Z" fill="#fef08a" opacity="0.85"/>`,
    ),
  });
  list.push({
    name: 'haz_scorched_trail',
    w: 144,
    h: 144,
    svg: svgWrap(
      144,
      144,
      `<defs><radialGradient id="stG" cx="50%" cy="50%" r="50%"><stop offset="0%" stop-color="#f97316" stop-opacity="0.75"/><stop offset="55%" stop-color="#451a03" stop-opacity="0.7"/><stop offset="100%" stop-color="#1c1917" stop-opacity="0"/></radialGradient></defs>
       <ellipse cx="72" cy="72" rx="64" ry="66" fill="url(#stG)"/>
       <path d="M46,24 L46,120 M98,24 L98,120" stroke="#fb923c" stroke-width="8" stroke-dasharray="12 10" stroke-linecap="round" opacity="0.7"/>`,
    ),
  });
  list.push({
    name: 'haz_cryo_mist',
    w: 160,
    h: 160,
    svg: svgWrap(
      160,
      160,
      `<defs><radialGradient id="cmG" cx="50%" cy="50%" r="50%"><stop offset="0%" stop-color="#e0f2fe" stop-opacity="0.85"/><stop offset="55%" stop-color="#38bdf8" stop-opacity="0.55"/><stop offset="100%" stop-color="#0369a1" stop-opacity="0"/></radialGradient></defs>
       <circle cx="80" cy="80" r="76" fill="url(#cmG)"/>
       <path d="M80,22 L80,138 M22,80 L138,80 M38,38 L122,122 M122,38 L38,122" stroke="#e0f2fe" stroke-width="3.5" stroke-linecap="round" opacity="0.65"/>`,
    ),
  });

  // Ball Lightning
  list.push({
    name: 'haz_ball_lightning',
    w: 112,
    h: 112,
    svg: svgWrap(
      112,
      112,
      `<defs><radialGradient id="blG" cx="50%" cy="50%" r="50%"><stop offset="0%" stop-color="#ffffff"/><stop offset="35%" stop-color="#38bdf8"/><stop offset="72%" stop-color="#a855f7" stop-opacity="0.75"/><stop offset="100%" stop-color="#581c87" stop-opacity="0"/></radialGradient></defs>
       <circle cx="56" cy="56" r="52" fill="url(#blG)"/>
       <circle cx="56" cy="56" r="22" fill="#e0f2fe" opacity="0.95"/>
       <path d="M18,48 L36,36 L48,54 L66,34 L82,52 L96,42 M26,74 L44,62 L62,78 L86,66" fill="none" stroke="#ffffff" stroke-width="3.2" stroke-linecap="round"/>`,
    ),
  });

  // Laser Beam Segments (vertical: width = thickness, height = stretchable length)
  list.push({
    name: 'beam_segment',
    w: 64,
    h: 128,
    svg: svgWrap(
      64,
      128,
      `<defs><linearGradient id="bmSeg" x1="0" y1="0" x2="1" y2="0">
         <stop offset="0%" stop-color="#ec4899" stop-opacity="0"/>
         <stop offset="22%" stop-color="#f472b6" stop-opacity="0.85"/>
         <stop offset="50%" stop-color="#ffffff" stop-opacity="1"/>
         <stop offset="78%" stop-color="#f472b6" stop-opacity="0.85"/>
         <stop offset="100%" stop-color="#ec4899" stop-opacity="0"/>
       </linearGradient></defs>
       <rect x="0" y="0" width="64" height="128" fill="url(#bmSeg)"/>`,
    ),
  });
  list.push({
    name: 'beam_orbital',
    w: 96,
    h: 128,
    svg: svgWrap(
      96,
      128,
      `<defs><linearGradient id="bmOrb" x1="0" y1="0" x2="1" y2="0">
         <stop offset="0%" stop-color="#a855f7" stop-opacity="0"/>
         <stop offset="18%" stop-color="#ec4899" stop-opacity="0.8"/>
         <stop offset="38%" stop-color="#fef08a" stop-opacity="0.95"/>
         <stop offset="50%" stop-color="#ffffff" stop-opacity="1"/>
         <stop offset="62%" stop-color="#fef08a" stop-opacity="0.95"/>
         <stop offset="82%" stop-color="#ec4899" stop-opacity="0.8"/>
         <stop offset="100%" stop-color="#a855f7" stop-opacity="0"/>
       </linearGradient></defs>
       <rect x="0" y="0" width="96" height="128" fill="url(#bmOrb)"/>`,
    ),
  });
  list.push({
    name: 'beam_cap',
    w: 96,
    h: 96,
    svg: svgWrap(
      96,
      96,
      `<defs><radialGradient id="bmCap" cx="50%" cy="50%" r="50%">
         <stop offset="0%" stop-color="#ffffff"/><stop offset="40%" stop-color="#f472b6"/><stop offset="100%" stop-color="#ec4899" stop-opacity="0"/>
       </radialGradient></defs>
       <circle cx="48" cy="48" r="46" fill="url(#bmCap)"/>`,
    ),
  });

  // Armored Car (pointing UP -Y)
  list.push({
    name: 'veh_armored_car',
    w: 112,
    h: 160,
    svg: svgWrap(
      112,
      160,
      `<defs><linearGradient id="acHull" x1="0" y1="0" x2="1" y2="0"><stop offset="0%" stop-color="#475569"/><stop offset="50%" stop-color="#94a3b8"/><stop offset="100%" stop-color="#334155"/></linearGradient></defs>
       <g transform="translate(56, 84)">
         <!-- 6 Rugged Tires -->
         <rect x="-46" y="-44" width="16" height="24" rx="5" fill="#18181b" stroke="${INK}" stroke-width="3"/>
         <rect x="30" y="-44" width="16" height="24" rx="5" fill="#18181b" stroke="${INK}" stroke-width="3"/>
         <rect x="-46" y="-8" width="16" height="24" rx="5" fill="#18181b" stroke="${INK}" stroke-width="3"/>
         <rect x="30" y="-8" width="16" height="24" rx="5" fill="#18181b" stroke="${INK}" stroke-width="3"/>
         <rect x="-46" y="28" width="16" height="24" rx="5" fill="#18181b" stroke="${INK}" stroke-width="3"/>
         <rect x="30" y="28" width="16" height="24" rx="5" fill="#18181b" stroke="${INK}" stroke-width="3"/>
         <!-- Armored Body -->
         <rect x="-34" y="-54" width="68" height="114" rx="14" fill="url(#acHull)" stroke="${INK}" stroke-width="4.2"/>
         <!-- Ramming Plow Front -->
         <polygon points="-44,-46 0,-74 44,-46 36,-32 -36,-32" fill="#f59e0b" stroke="${INK}" stroke-width="4" stroke-linejoin="round"/>
         <!-- Armored Windshield -->
         <polygon points="-24,-22 24,-22 20,-4 -20,-4" fill="#0f172a" stroke="${INK}" stroke-width="2.6"/>
         <line x1="-16" y1="-16" x2="16" y2="-16" stroke="#38bdf8" stroke-width="3" opacity="0.8"/>
         <!-- Roof Turret -->
         <circle cx="0" cy="20" r="18" fill="#334155" stroke="${INK}" stroke-width="3.6"/>
         <rect x="-5" y="-4" width="10" height="24" rx="3" fill="#1e293b" stroke="${INK}" stroke-width="2.6"/>
       </g>`,
    ),
  });

  // Doomsday Flagship Tank (pointing UP -Y)
  list.push({
    name: 'veh_doomsday_tank',
    w: 136,
    h: 192,
    svg: svgWrap(
      136,
      192,
      `<defs><linearGradient id="dtHull" x1="0" y1="0" x2="1" y2="0"><stop offset="0%" stop-color="#b45309"/><stop offset="50%" stop-color="#f59e0b"/><stop offset="100%" stop-color="#78350f"/></linearGradient></defs>
       <g transform="translate(68, 102)">
         <!-- Heavy Tank Treads -->
         <rect x="-56" y="-62" width="24" height="132" rx="8" fill="#18181b" stroke="${INK}" stroke-width="4"/>
         <rect x="32" y="-62" width="24" height="132" rx="8" fill="#18181b" stroke="${INK}" stroke-width="4"/>
         <!-- Tank Hull -->
         <rect x="-40" y="-68" width="80" height="140" rx="14" fill="url(#dtHull)" stroke="${INK}" stroke-width="4.5"/>
         <!-- Spiked Siege Ram -->
         <polygon points="-50,-64 0,-92 50,-64 40,-48 -40,-48" fill="#dc2626" stroke="${INK}" stroke-width="4"/>
         <!-- Dual Heavy Cannons -->
         <rect x="-18" y="-88" width="12" height="72" rx="4" fill="#334155" stroke="${INK}" stroke-width="3.5"/>
         <rect x="6" y="-88" width="12" height="72" rx="4" fill="#334155" stroke="${INK}" stroke-width="3.5"/>
         <!-- Turret Dome & Reactor -->
         <rect x="-28" y="-14" width="56" height="58" rx="16" fill="#1e293b" stroke="${INK}" stroke-width="4.2"/>
         <circle cx="0" cy="14" r="14" fill="#fef08a" stroke="${INK}" stroke-width="3"/>
         <circle cx="0" cy="14" r="7" fill="#ef4444"/>
       </g>`,
    ),
  });

  // Cruise Drone × 2 rotor frames
  for (let f = 0; f < 2; f++) {
    const rotA = f === 0 ? 15 : 60;
    list.push({
      name: `veh_drone_${f}`,
      w: 96,
      h: 80,
      svg: svgWrap(
        96,
        80,
        `<g transform="translate(48, 40)">
           <!-- X-Frame Arms -->
           <line x1="-30" y1="-22" x2="30" y2="22" stroke="${INK}" stroke-width="8" stroke-linecap="round"/>
           <line x1="30" y1="-22" x2="-30" y2="22" stroke="${INK}" stroke-width="8" stroke-linecap="round"/>
           <line x1="-30" y1="-22" x2="30" y2="22" stroke="#64748b" stroke-width="4" stroke-linecap="round"/>
           <line x1="30" y1="-22" x2="-30" y2="22" stroke="#64748b" stroke-width="4" stroke-linecap="round"/>
           <!-- 4 Spinning Rotors -->
           ${[
             [-30, -22],
             [30, -22],
             [-30, 22],
             [30, 22],
           ]
             .map(
               ([rx, ry]) => `
             <g transform="translate(${rx}, ${ry}) rotate(${rotA})">
               <circle cx="0" cy="0" r="14" fill="#38bdf8" opacity="0.26" stroke="#7dd3fc" stroke-width="2"/>
               <line x1="-12" y1="0" x2="12" y2="0" stroke="#e2e8f0" stroke-width="3" stroke-linecap="round"/>
               <line x1="0" y1="-12" x2="0" y2="12" stroke="#e2e8f0" stroke-width="3" stroke-linecap="round"/>
               <circle cx="0" cy="0" r="3.5" fill="${INK}"/>
             </g>`,
             )
             .join('')}
           <!-- Central Drone Pod -->
           <polygon points="0,-18 20,-4 14,18 -14,18 -20,-4" fill="#334155" stroke="${INK}" stroke-width="3.5" stroke-linejoin="round"/>
           <circle cx="0" cy="-2" r="7" fill="#38bdf8" stroke="${INK}" stroke-width="2.2"/>
           <circle cx="0" cy="-2" r="2.8" fill="#ffffff"/>
         </g>`,
      ),
    });
  }

  // Status Overlays: Ice Shell, Burn, Shock, Boss Shield
  list.push({
    name: 'fx_ice_shell',
    w: 112,
    h: 112,
    svg: svgWrap(
      112,
      112,
      `<polygon points="56,6 92,26 102,74 78,104 34,104 10,74 20,26" fill="#38bdf8" fill-opacity="0.38" stroke="#bae6fd" stroke-width="4" stroke-linejoin="round"/>
       <polygon points="56,14 82,34 72,88 32,76 26,34" fill="#e0f2fe" fill-opacity="0.28"/>
       <path d="M56,8 L48,54 L88,70 M48,54 L16,72" fill="none" stroke="#ffffff" stroke-width="2.6" opacity="0.8"/>`,
    ),
  });
  list.push({
    name: 'fx_burn',
    w: 96,
    h: 96,
    svg: svgWrap(
      96,
      96,
      `<path d="M22,82 C12,56 26,34 38,48 C40,22 56,10 62,36 C74,24 84,48 76,82 C62,90 34,90 22,82 Z" fill="#f97316" fill-opacity="0.72"/>
       <path d="M32,82 C28,62 40,46 48,56 C52,36 64,44 66,82 Z" fill="#fef08a" fill-opacity="0.88"/>`,
    ),
  });
  list.push({
    name: 'fx_shock',
    w: 112,
    h: 112,
    svg: svgWrap(
      112,
      112,
      `<circle cx="56" cy="56" r="44" fill="none" stroke="#a855f7" stroke-width="6" stroke-dasharray="14 10" opacity="0.75"/>
       <path d="M16,44 L34,26 L44,40 M96,68 L78,86 L68,72 M42,16 L58,28 L70,16 M42,96 L58,84 L70,96" fill="none" stroke="#e0f2fe" stroke-width="3.5" stroke-linecap="round"/>`,
    ),
  });
  list.push({
    name: 'fx_boss_shield',
    w: 208,
    h: 208,
    svg: svgWrap(
      208,
      208,
      `<defs><radialGradient id="bsG" cx="50%" cy="50%" r="50%"><stop offset="55%" stop-color="#38bdf8" stop-opacity="0.06"/><stop offset="85%" stop-color="#38bdf8" stop-opacity="0.38"/><stop offset="100%" stop-color="#e0f2fe" stop-opacity="0.88"/></radialGradient></defs>
       <circle cx="104" cy="104" r="96" fill="url(#bsG)" stroke="#bae6fd" stroke-width="5"/>
       <polygon points="104,16 180,60 180,148 104,192 28,148 28,60" fill="none" stroke="#e0f2fe" stroke-width="3" opacity="0.65"/>`,
    ),
  });

  // Ground Shadow Ellipse
  list.push({
    name: 'shadow_ellipse',
    w: 96,
    h: 48,
    svg: svgWrap(
      96,
      48,
      `<defs><radialGradient id="shG" cx="50%" cy="50%" r="50%"><stop offset="0%" stop-color="#04070d" stop-opacity="0.68"/><stop offset="68%" stop-color="#04070d" stop-opacity="0.35"/><stop offset="100%" stop-color="#04070d" stop-opacity="0"/></radialGradient></defs>
       <ellipse cx="48" cy="24" rx="44" ry="20" fill="url(#shG)"/>`,
    ),
  });

  // Click-to-Focus Tactical Reticle
  list.push({
    name: 'focus_reticle',
    w: 112,
    h: 112,
    svg: svgWrap(
      112,
      112,
      `<g transform="translate(56, 56)">
         <circle cx="0" cy="0" r="34" fill="none" stroke="#ef4444" stroke-width="4" stroke-dasharray="14 8"/>
         <circle cx="0" cy="0" r="20" fill="none" stroke="#fef08a" stroke-width="2.5" opacity="0.9"/>
         <path d="M-48,0 L-26,0 M26,0 L48,0 M0,-48 L0,-26 M0,26 L0,48" stroke="#ef4444" stroke-width="5" stroke-linecap="round"/>
         <circle cx="0" cy="0" r="5" fill="#fef08a"/>
       </g>`,
    ),
  });

  // Shockwave Ring & Explosion Glow
  list.push({
    name: 'fx_ring_shockwave',
    w: 192,
    h: 192,
    svg: svgWrap(
      192,
      192,
      `<defs><radialGradient id="swG" cx="50%" cy="50%" r="50%">
         <stop offset="62%" stop-color="#ffffff" stop-opacity="0"/>
         <stop offset="82%" stop-color="#ffffff" stop-opacity="0.72"/>
         <stop offset="92%" stop-color="#ffffff" stop-opacity="1"/>
         <stop offset="100%" stop-color="#ffffff" stop-opacity="0"/>
       </radialGradient></defs>
       <circle cx="96" cy="96" r="92" fill="url(#swG)"/>`,
    ),
  });
  list.push({
    name: 'fx_explosion_glow',
    w: 144,
    h: 144,
    svg: svgWrap(
      144,
      144,
      `<defs><radialGradient id="egG" cx="50%" cy="50%" r="50%">
         <stop offset="0%" stop-color="#ffffff"/><stop offset="35%" stop-color="#fef08a"/><stop offset="70%" stop-color="#f97316" stop-opacity="0.6"/><stop offset="100%" stop-color="#ef4444" stop-opacity="0"/>
       </radialGradient></defs>
       <circle cx="72" cy="72" r="68" fill="url(#egG)"/>
       <polygon points="72,10 84,54 130,44 92,72 126,104 82,90 72,134 62,90 18,104 52,72 14,44 60,54" fill="#ffffff" opacity="0.6"/>`,
    ),
  });

  // Particles + 16×16 white pixel for zero-drawcall-break HP bars
  list.push(
    {
      name: 'fx_particle_ember',
      w: 32,
      h: 32,
      svg: svgWrap(
        32,
        32,
        `<polygon points="16,2 28,16 16,30 4,16" fill="#ffffff"/><circle cx="16" cy="16" r="6" fill="#fef08a"/>`,
      ),
    },
    {
      name: 'fx_particle_shard',
      w: 32,
      h: 32,
      svg: svgWrap(
        32,
        32,
        `<polygon points="16,2 28,14 20,30 6,22 8,8" fill="#ffffff" stroke="#e0f2fe" stroke-width="2"/>`,
      ),
    },
    {
      name: 'fx_particle_spark',
      w: 40,
      h: 20,
      svg: svgWrap(
        40,
        20,
        `<ellipse cx="20" cy="10" rx="18" ry="5" fill="#ffffff" opacity="0.95"/>`,
      ),
    },
    {
      name: 'fx_particle_smoke',
      w: 48,
      h: 48,
      svg: svgWrap(
        48,
        48,
        `<circle cx="20" cy="24" r="14" fill="#cbd5e1" opacity="0.75"/>
         <circle cx="30" cy="22" r="12" fill="#e2e8f0" opacity="0.7"/>
         <circle cx="24" cy="30" r="11" fill="#94a3b8" opacity="0.65"/>`,
      ),
    },
    {
      name: 'pixel_white',
      w: 16,
      h: 16,
      svg: svgWrap(16, 16, `<rect x="0" y="0" width="16" height="16" fill="#ffffff"/>`),
    },
  );

  return list;
}

// ============================================================================
// 7. 4 Chapter Vertical Backgrounds (540 × 960, Low-Sat Wasteland Perspective)
// ============================================================================

function makeChapterBackgroundSvg(chapter: 1 | 2 | 3 | 4): string {
  const palettes = {
    1: {
      skyTop: '#241c1a',
      skyBot: '#3c2b22',
      soilL: '#3a2c24',
      soilR: '#2c211b',
      roadTop: '#2b2d34',
      roadBot: '#1d2027',
      stripe: '#8a6b38',
      rail: '#5b463a',
      glow: '#d97706',
      crack: '#14161c',
    },
    2: {
      skyTop: '#131629',
      skyBot: '#211f3c',
      soilL: '#1d2238',
      soilR: '#161a2c',
      roadTop: '#24293d',
      roadBot: '#161926',
      stripe: '#6b4ca3',
      rail: '#3f4763',
      glow: '#8b5cf6',
      crack: '#0d101a',
    },
    3: {
      skyTop: '#112233',
      skyBot: '#1d374d',
      soilL: '#1e3547',
      soilR: '#162838',
      roadTop: '#263847',
      roadBot: '#16232e',
      stripe: '#4f8db3',
      rail: '#476880',
      glow: '#38bdf8',
      crack: '#0e1821',
    },
    4: {
      skyTop: '#241114',
      skyBot: '#3b1919',
      soilL: '#2e1616',
      soilR: '#200f11',
      roadTop: '#262226',
      roadBot: '#171418',
      stripe: '#993b2e',
      rail: '#4c2c2b',
      glow: '#ef4444',
      crack: '#120d10',
    },
  }[chapter];

  const chapterProps =
    chapter === 1
      ? `
      <!-- Ch1 Wasteland Highway: Rusted Car Wreck, Broken Barrier, Tire Skids & Canyon Rocks -->
      <path d="M165,80 Q158,280 142,560 M372,110 Q384,330 398,620" fill="none" stroke="#12141a" stroke-width="10" opacity="0.32" stroke-linecap="round"/>
      <!-- Left Rusted Pickup Wreck on Shoulder -->
      <g transform="translate(28, 255) rotate(-14)">
        <rect x="-18" y="-34" width="36" height="68" rx="7" fill="#5c3a28" stroke="#181210" stroke-width="3"/>
        <rect x="-13" y="-16" width="26" height="20" rx="4" fill="#221c1d" stroke="#181210" stroke-width="2"/>
        <rect x="-14" y="10" width="28" height="18" rx="3" fill="#462b1e"/>
        <line x1="-10" y1="-28" x2="10" y2="-28" stroke="#8a6b38" stroke-width="3"/>
      </g>
      <!-- Right Concrete Jersey Barriers & Highway Sign -->
      <g transform="translate(508, 200) rotate(8)">
        <rect x="-18" y="-38" width="34" height="76" rx="5" fill="#4f4842" stroke="#161414" stroke-width="3"/>
        <rect x="-14" y="-26" width="26" height="10" fill="#a16207" opacity="0.8"/>
        <rect x="-14" y="14" width="26" height="10" fill="#a16207" opacity="0.8"/>
      </g>
      <!-- Scattered Wasteland Boulders & Sand Drifts -->
      <polygon points="8,495 54,475 62,538 14,552" fill="#4a372a" stroke="#1a1412" stroke-width="2.5"/>
      <polygon points="18,498 46,486 44,512" fill="#634a39" opacity="0.5"/>
      <polygon points="484,520 534,502 536,568 486,574" fill="#3f2e24" stroke="#1a1412" stroke-width="2.5"/>
      <!-- Asphalt Potholes & Debris -->
      <ellipse cx="210" cy="390" rx="22" ry="10" fill="#14161c" opacity="0.55"/>
      <ellipse cx="342" cy="545" rx="28" ry="12" fill="#14161c" opacity="0.5"/>
      <!-- Warning Chevron near Wall Approach -->
      <path d="M120,715 L155,715 M215,715 L325,715 M385,715 L420,715" stroke="#a16207" stroke-width="5" opacity="0.42" stroke-linecap="round"/>`
      : chapter === 2
        ? `
      <!-- Ch2 Power Hub: High-Voltage Transformer Pylons, Conduit Trenches & Arcing Insulators -->
      <g>
        <rect x="6" y="110" width="52" height="118" rx="6" fill="#232a42" stroke="#0d101c" stroke-width="3"/>
        <circle cx="32" cy="142" r="14" fill="#312e81" stroke="#0d101c" stroke-width="2.5"/>
        <circle cx="32" cy="142" r="6" fill="#a855f7" opacity="0.75"/>
        <circle cx="32" cy="192" r="14" fill="#312e81" stroke="#0d101c" stroke-width="2.5"/>
        <circle cx="32" cy="192" r="6" fill="#38bdf8" opacity="0.7"/>
        <rect x="482" y="110" width="52" height="118" rx="6" fill="#232a42" stroke="#0d101c" stroke-width="3"/>
        <circle cx="508" cy="142" r="14" fill="#312e81" stroke="#0d101c" stroke-width="2.5"/>
        <circle cx="508" cy="142" r="6" fill="#a855f7" opacity="0.75"/>
        <circle cx="508" cy="192" r="14" fill="#312e81" stroke="#0d101c" stroke-width="2.5"/>
        <circle cx="508" cy="192" r="6" fill="#38bdf8" opacity="0.7"/>
      </g>
      <!-- Insulated Heavy Power Cables sweeping into Road Deck -->
      <path d="M0,330 C32,334 52,360 66,400 M0,352 C28,358 46,384 58,424" fill="none" stroke="#4c1d95" stroke-width="7" opacity="0.7"/>
      <path d="M540,330 C508,334 488,360 474,400 M540,352 C512,358 494,384 482,424" fill="none" stroke="#4c1d95" stroke-width="7" opacity="0.7"/>
      <!-- Recessed Floor Power Grates -->
      <rect x="196" y="275" width="148" height="36" rx="4" fill="#121626" stroke="#312e81" stroke-width="2" opacity="0.7"/>
      <path d="M210,275 L210,311 M240,275 L240,311 M270,275 L270,311 M300,275 L300,311 M330,275 L330,311" stroke="#38bdf8" stroke-width="1.5" opacity="0.3"/>
      <rect x="172" y="535" width="196" height="42" rx="4" fill="#121626" stroke="#312e81" stroke-width="2" opacity="0.7"/>
      <path d="M196,535 L196,577 M233,535 L233,577 M270,535 L270,577 M307,535 L307,577 M344,535 L344,577" stroke="#a855f7" stroke-width="1.5" opacity="0.32"/>
      <!-- Lower Capacitor Banks -->
      <rect x="8" y="510" width="42" height="104" rx="6" fill="#1e243a" stroke="#0c101c" stroke-width="3"/>
      <rect x="490" y="510" width="42" height="104" rx="6" fill="#1e243a" stroke="#0c101c" stroke-width="3"/>
      <line x1="16" y1="534" x2="42" y2="534" stroke="#7c3aed" stroke-width="4" opacity="0.6"/>
      <line x1="498" y1="534" x2="524" y2="534" stroke="#7c3aed" stroke-width="4" opacity="0.6"/>`
        : chapter === 3
          ? `
      <!-- Ch3 Cryo Vault: Liquid-Nitrogen Conduits, Glacial Spires, Frost Crevasses -->
      <rect x="8" y="30" width="26" height="720" rx="10" fill="#2c4e66" stroke="#0e1c28" stroke-width="3"/>
      <rect x="14" y="30" width="6" height="720" rx="3" fill="#7dd3fc" opacity="0.22"/>
      <rect x="506" y="30" width="26" height="720" rx="10" fill="#2c4e66" stroke="#0e1c28" stroke-width="3"/>
      <rect x="512" y="30" width="6" height="720" rx="3" fill="#7dd3fc" opacity="0.22"/>
      <!-- Pipe Flange Clamps -->
      ${[120, 260, 410, 560, 690]
        .map(
          (y) =>
            `<rect x="4" y="${y}" width="34" height="14" rx="3" fill="#1e3547" stroke="#0c1722" stroke-width="2"/>
             <rect x="502" y="${y}" width="34" height="14" rx="3" fill="#1e3547" stroke="#0c1722" stroke-width="2"/>`,
        )
        .join('')}
      <!-- Frosted Ice Crystal Clusters encroaching on Shoulder -->
      <polygon points="32,165 76,142 64,218 28,210" fill="#38bdf8" opacity="0.24" stroke="#7dd3fc" stroke-width="1.5"/>
      <polygon points="508,295 462,272 478,354 514,340" fill="#38bdf8" opacity="0.24" stroke="#7dd3fc" stroke-width="1.5"/>
      <polygon points="24,480 72,464 56,544 18,530" fill="#7dd3fc" opacity="0.2" stroke="#bae6fd" stroke-width="1.5"/>
      <polygon points="512,560 472,542 486,612 518,602" fill="#7dd3fc" opacity="0.2"/>
      <!-- Subtle Frozen Ice Cracks across Highway -->
      <path d="M168,210 L214,244 L242,232 M368,420 L318,456 L336,488 M194,610 L248,632 L236,668" fill="none" stroke="#7dd3fc" stroke-width="2" opacity="0.24" stroke-linecap="round"/>`
          : `
      <!-- Ch4 Meltdown Lab: Glowing Magma Cooling Trenches, Containment Bulkheads & Hex Grates -->
      <polygon points="0,0 64,0 36,770 0,770" fill="#7f1d1d" opacity="0.65"/>
      <polygon points="540,0 476,0 504,770 540,770" fill="#7f1d1d" opacity="0.65"/>
      <path d="M24,0 L10,770 M516,0 L530,770" stroke="#f97316" stroke-width="10" opacity="0.58"/>
      <path d="M24,0 L10,770 M516,0 L530,770" stroke="#fef08a" stroke-width="3" opacity="0.55"/>
      <!-- Structural Steel Bridges spanning the Lava Channels -->
      ${[140, 320, 500, 660]
        .map(
          (y) =>
            `<rect x="0" y="${y}" width="64" height="22" rx="3" fill="#272025" stroke="#110c0f" stroke-width="2.5"/>
             <rect x="476" y="${y}" width="64" height="22" rx="3" fill="#272025" stroke="#110c0f" stroke-width="2.5"/>
             <rect x="8" y="${y + 7}" width="44" height="6" fill="#dc2626" opacity="0.45"/>
             <rect x="488" y="${y + 7}" width="44" height="6" fill="#dc2626" opacity="0.45"/>`,
        )
        .join('')}
      <!-- Central Containment Reactor Ventilation Grates -->
      <polygon points="222,196 318,196 330,248 210,248" fill="#181216" stroke="#7f1d1d" stroke-width="2" opacity="0.72"/>
      <polygon points="196,460 344,460 358,520 182,520" fill="#181216" stroke="#7f1d1d" stroke-width="2" opacity="0.72"/>
      <line x1="214" y1="490" x2="326" y2="490" stroke="#f97316" stroke-width="3" opacity="0.28"/>`;

  return svgWrap(
    540,
    960,
    `<defs>
       <linearGradient id="bgSky" x1="0" y1="0" x2="0" y2="1">
         <stop offset="0%" stop-color="${palettes.skyTop}"/><stop offset="100%" stop-color="${palettes.skyBot}"/>
       </linearGradient>
       <linearGradient id="bgRoad" x1="0" y1="0" x2="0" y2="1">
         <stop offset="0%" stop-color="${palettes.roadTop}"/><stop offset="100%" stop-color="${palettes.roadBot}"/>
       </linearGradient>
       <radialGradient id="bgGlow" cx="50%" cy="6%" r="55%">
         <stop offset="0%" stop-color="${palettes.glow}" stop-opacity="0.24"/>
         <stop offset="100%" stop-color="${palettes.glow}" stop-opacity="0"/>
       </radialGradient>
       <linearGradient id="bgVig" x1="0" y1="0" x2="1" y2="0">
         <stop offset="0%" stop-color="#05070c" stop-opacity="0.48"/>
         <stop offset="16%" stop-color="#05070c" stop-opacity="0"/>
         <stop offset="84%" stop-color="#05070c" stop-opacity="0"/>
         <stop offset="100%" stop-color="#05070c" stop-opacity="0.48"/>
       </linearGradient>
     </defs>
     <!-- Base Terrain -->
     <rect x="0" y="0" width="540" height="960" fill="url(#bgSky)"/>
     <polygon points="0,0 118,0 52,780 0,780" fill="${palettes.soilL}"/>
     <polygon points="540,0 422,0 488,780 540,780" fill="${palettes.soilR}"/>
     <!-- Converging Perspective Combat Highway / Corridor -->
     <polygon points="104,0 436,0 502,780 38,780" fill="url(#bgRoad)"/>
     <!-- Subtle Horizon Atmosphere Glow -->
     <rect x="0" y="0" width="540" height="420" fill="url(#bgGlow)"/>
     <!-- Perspective Lane Dividers -->
     <line x1="270" y1="12" x2="270" y2="768" stroke="${palettes.stripe}" stroke-width="5" stroke-dasharray="30 28" opacity="0.48"/>
     <line x1="186" y1="0" x2="152" y2="770" stroke="${palettes.stripe}" stroke-width="2.5" opacity="0.26"/>
     <line x1="354" y1="0" x2="388" y2="770" stroke="${palettes.stripe}" stroke-width="2.5" opacity="0.26"/>
     <!-- Horizontal Depth Cross-Joints (strong depth perspective cue) -->
     ${[70, 155, 255, 370, 500, 645]
       .map((y) => {
         const t = y / 780;
         const xl = 104 - 66 * t;
         const xr = 436 + 66 * t;
         return `<line x1="${xl.toFixed(1)}" y1="${y}" x2="${xr.toFixed(1)}" y2="${y}" stroke="${palettes.crack}" stroke-width="2" opacity="0.5"/>`;
       })
       .join('')}
     <!-- Guardrails on Road Shoulders -->
     <line x1="104" y1="0" x2="38" y2="780" stroke="${palettes.rail}" stroke-width="10"/>
     <line x1="436" y1="0" x2="502" y2="780" stroke="${palettes.rail}" stroke-width="10"/>
     <line x1="104" y1="0" x2="38" y2="780" stroke="${palettes.stripe}" stroke-width="2.5" stroke-dasharray="16 24" opacity="0.5"/>
     <line x1="436" y1="0" x2="502" y2="780" stroke="${palettes.stripe}" stroke-width="2.5" stroke-dasharray="16 24" opacity="0.5"/>
     <!-- Subtle Asphalt Cracks -->
     <path d="M180,190 L204,218 L194,244 M350,320 L328,352 L344,380 M220,510 L248,534 L236,566 M370,610 L348,642" fill="none" stroke="${palettes.crack}" stroke-width="2.5" stroke-linecap="round" opacity="0.65"/>
     ${chapterProps}
     <!-- Bottom Fortress Deck (y = 770..960) -->
     <rect x="0" y="770" width="540" height="190" fill="#131823"/>
     <path d="M0,840 L540,840 M0,900 L540,900 M135,770 L135,960 M270,770 L270,960 M405,770 L405,960" stroke="#1e293b" stroke-width="2" opacity="0.7"/>
     <!-- Side Vignette to Focus Center Combat -->
     <rect x="0" y="0" width="540" height="960" fill="url(#bgVig)"/>`,
  );
}

// ============================================================================
// Shelf Bin Packer (2048 × 2048)
// ============================================================================

function packSpecs(specs: readonly SpriteSpec[], atlasSize: number, pad: number): PackedRect[] {
  const sorted = [...specs].sort((a, b) => b.h - a.h || b.w - a.w);
  const packed: PackedRect[] = [];
  let cursorX = pad;
  let cursorY = pad;
  let shelfH = 0;

  for (const spec of sorted) {
    if (cursorX + spec.w + pad > atlasSize) {
      cursorX = pad;
      cursorY += shelfH + pad;
      shelfH = 0;
    }
    if (cursorY + spec.h + pad > atlasSize) {
      throw new Error(
        `Atlas overflow (${atlasSize}x${atlasSize}) while packing "${spec.name}" (${spec.w}x${spec.h})`,
      );
    }
    packed.push({ spec, x: cursorX, y: cursorY, w: spec.w, h: spec.h });
    cursorX += spec.w + pad;
    if (spec.h > shelfH) shelfH = spec.h;
  }
  return packed;
}

// ============================================================================
// Main Build Pipeline
// ============================================================================

async function main() {
  const startMs = Date.now();
  await mkdir(OUT_DIR, { recursive: true });

  const specs: SpriteSpec[] = [];

  // 10 Monsters × 4 frames
  for (let f = 0; f < 4; f++) {
    specs.push(
      makeWalkerFrame(f),
      makeRunnerFrame(f),
      makeRiotShieldFrame(f),
      makeSpitterFrame(f),
      makeBomberFrame(f),
      makeBatMutantFrame(f),
      makeFrostBruteFrame(f),
      makePyroHulkFrame(f),
      makeVoltStalkerFrame(f),
      makeNecroSummonerFrame(f),
    );
  }

  // 4 Bosses × 4 frames + 2 Lava Orbs
  for (let f = 0; f < 4; f++) {
    specs.push(
      makeBossBulldozerFrame(f),
      makeBossVoltQueenFrame(f),
      makeBossCryoTitanFrame(f),
      makeBossMeltdownFrame(f),
    );
  }
  specs.push(makeLavaOrbFrame(0), makeLavaOrbFrame(1));

  // Turret base + 4 gun skins + 2 muzzle flashes
  specs.push(
    makeTurretBase(),
    makeGunSkin('standard_rifle'),
    makeGunSkin('twin_gatling'),
    makeGunSkin('pulse_carbine'),
    makeGunSkin('frostfire_twin'),
    makeMuzzleFlash(0),
    makeMuzzleFlash(1),
  );

  // Wall 3 states
  specs.push(makeWallState('ok'), makeWallState('damaged'), makeWallState('critical'));

  // Projectiles + 3 electric arcs
  specs.push(...makeProjectiles());

  // Hazards, vehicles, beams, drones, overlays, particles
  specs.push(...makeHazardsAndFx());

  const packed = packSpecs(specs, ATLAS_SIZE, PACK_PADDING);

  // Render all sprites in parallel via rsvg-convert
  console.log(`Rendering ${packed.length} vector sprites into ${ATLAS_SIZE}x${ATLAS_SIZE} atlas...`);
  const decodedList = await runPool(packed, 10, async (rect) => {
    const pngBuf = await renderSvgToPng(rect.spec.svg, rect.w, rect.h);
    return { rect, img: decodePngRgba(pngBuf) };
  });

  // Composite onto 2048×2048 RGBA buffer
  const atlasRgba = new Uint8Array(ATLAS_SIZE * ATLAS_SIZE * 4);
  let usedArea = 0;
  for (const { rect, img } of decodedList) {
    usedArea += rect.w * rect.h;
    for (let y = 0; y < img.h; y++) {
      const srcOff = y * img.w * 4;
      const dstOff = ((rect.y + y) * ATLAS_SIZE + rect.x) * 4;
      atlasRgba.set(img.data.subarray(srcOff, srcOff + img.w * 4), dstOff);
    }
  }

  const atlasPng = encodePngRgba(ATLAS_SIZE, ATLAS_SIZE, atlasRgba);
  const atlasWebpPath = path.join(OUT_DIR, 'battle-atlas.webp');
  await encodeWebpFromPngBuffer(atlasPng, atlasWebpPath, 86, 94);

  // Build PixiJS v8 Spritesheet JSON
  const frames: Record<
    string,
    {
      frame: { x: number; y: number; w: number; h: number };
      rotated: boolean;
      trimmed: boolean;
      spriteSourceSize: { x: number; y: number; w: number; h: number };
      sourceSize: { w: number; h: number };
      anchor?: { x: number; y: number };
    }
  > = {};

  for (const rect of packed) {
    frames[rect.spec.name] = {
      frame: { x: rect.x, y: rect.y, w: rect.w, h: rect.h },
      rotated: false,
      trimmed: false,
      spriteSourceSize: { x: 0, y: 0, w: rect.w, h: rect.h },
      sourceSize: { w: rect.w, h: rect.h },
      ...(rect.spec.anchor ? { anchor: rect.spec.anchor } : {}),
    };
  }

  const animGroups = [
    'walker',
    'runner',
    'riot_shield',
    'spitter',
    'bomber',
    'bat_mutant',
    'frost_brute',
    'pyro_hulk',
    'volt_stalker',
    'necro_summoner',
    'boss_bulldozer',
    'boss_volt_queen',
    'boss_cryo_titan',
    'boss_meltdown',
  ];
  const animations: Record<string, string[]> = {};
  for (const group of animGroups) {
    animations[group] = [0, 1, 2, 3].map((i) => `${group}_${i}`);
  }
  animations['lava_orb'] = ['lava_orb_0', 'lava_orb_1'];
  animations['veh_drone'] = ['veh_drone_0', 'veh_drone_1'];
  animations['muzzle_flash'] = ['muzzle_flash_0', 'muzzle_flash_1'];
  animations['arc'] = ['arc_0', 'arc_1', 'arc_2'];

  const atlasJson = {
    frames,
    animations,
    meta: {
      app: 'deadfire-build-atlas',
      version: '1.0.0',
      image: 'battle-atlas.webp',
      format: 'RGBA8888',
      size: { w: ATLAS_SIZE, h: ATLAS_SIZE },
      scale: 1,
    },
  };
  const atlasJsonPath = path.join(OUT_DIR, 'battle-atlas.json');
  await writeFile(atlasJsonPath, JSON.stringify(atlasJson, null, 2), 'utf8');

  // Render 4 Chapter Backgrounds (540×960 WebP)
  const chapters: readonly (1 | 2 | 3 | 4)[] = [1, 2, 3, 4];
  await runPool(chapters, 4, async (ch) => {
    const svg = makeChapterBackgroundSvg(ch);
    const pngBuf = await renderSvgToPng(svg, 540, 960);
    await encodeWebpFromPngBuffer(pngBuf, path.join(OUT_DIR, `bg-ch${ch}.webp`), 82, 90);
  });

  // Verify Sizes & Budget
  const files = [
    'battle-atlas.webp',
    'battle-atlas.json',
    'bg-ch1.webp',
    'bg-ch2.webp',
    'bg-ch3.webp',
    'bg-ch4.webp',
  ];
  const sizes: Record<string, number> = {};
  for (const f of files) {
    const s = await stat(path.join(OUT_DIR, f));
    sizes[f] = s.size;
  }

  const l1Bytes =
    sizes['battle-atlas.webp']! + sizes['battle-atlas.json']! + sizes['bg-ch1.webp']!;
  const occupancyPct = ((usedArea / (ATLAS_SIZE * ATLAS_SIZE)) * 100).toFixed(1);

  console.log('\n=== Deadfire Atlas Build Summary ===');
  console.log(`Frames packed: ${packed.length} (${occupancyPct}% area of ${ATLAS_SIZE}x${ATLAS_SIZE})`);
  for (const f of files) {
    console.log(`  ${f.padEnd(20)} ${(sizes[f]! / 1024).toFixed(1).padStart(7)} KB (${sizes[f]} B)`);
  }
  console.log(
    `  L1 core subtotal:    ${(l1Bytes / 1024).toFixed(1).padStart(7)} KB / ${(L1_BUDGET_BYTES / 1024).toFixed(1)} KB budget`,
  );
  console.log(`Done in ${Date.now() - startMs} ms.`);

  if (l1Bytes > L1_BUDGET_BYTES) {
    throw new Error(`L1 asset budget exceeded: ${l1Bytes} B > ${L1_BUDGET_BYTES} B`);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
