import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, readFile, stat, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { deflateSync, inflateSync } from 'node:zlib';

const execFileAsync = promisify(execFile);

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, '..');
const SRC_DIR = path.join(ROOT_DIR, 'assets-src');
const OUT_DIR = path.join(ROOT_DIR, 'public', 'assets');
const PORTRAITS_DIR = path.join(OUT_DIR, 'portraits');
const ICONS_DIR = path.join(OUT_DIR, 'icons');
const ASSET_VERSION_PATH = path.join(ROOT_DIR, 'src', 'scene', 'assetVersion.ts');

const FFMPEG = '/opt/homebrew/bin/ffmpeg';
const FFPROBE = '/opt/homebrew/bin/ffprobe';
const CWEBP = '/opt/homebrew/bin/cwebp';
const RSVG = '/opt/homebrew/bin/rsvg-convert';

const ATLAS_SIZE = 2048;
const PACK_PADDING = 2;
const ATLAS_WEBP_BUDGET_BYTES = 980 * 1024; // 980 KB hard ceiling for battle-atlas.webp
const L1_BUDGET_BYTES = Math.floor(1.35 * 1024 * 1024); // 1.35 MB hard ceiling

interface RgbaImage {
  w: number;
  h: number;
  data: Uint8Array;
}

interface AtlasEntrySpec {
  name: string;
  w: number;
  h: number;
  anchor?: { x: number; y: number };
  image?: RgbaImage;
  svg?: string;
}

interface PackedRect {
  spec: AtlasEntrySpec;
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

function decodePngRgba(png: Buffer): RgbaImage {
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
  ihdr[8] = 8;
  ihdr[9] = 6;
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const stride = w * 4;
  const raw = Buffer.allocUnsafe(h * (stride + 1));
  for (let y = 0; y < h; y++) {
    const dst = y * (stride + 1);
    raw[dst] = 1;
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
// External Tool Runners (ffprobe / ffmpeg / rsvg-convert / cwebp)
// ============================================================================

async function probeImageSize(filePath: string): Promise<{ w: number; h: number }> {
  const { stdout } = await execFileAsync(FFPROBE, [
    '-v',
    'error',
    '-select_streams',
    'v:0',
    '-show_entries',
    'stream=width,height',
    '-of',
    'csv=s=x:p=0',
    filePath,
  ]);
  const [ws, hs] = stdout.trim().split('x');
  const w = Number(ws);
  const h = Number(hs);
  if (!Number.isFinite(w) || !Number.isFinite(h) || w <= 0 || h <= 0) {
    throw new Error(`ffprobe returned invalid size for ${filePath}: ${stdout}`);
  }
  return { w, h };
}

async function decodeImageViaFfmpeg(filePath: string): Promise<RgbaImage> {
  const { w, h } = await probeImageSize(filePath);
  const { stdout } = await execFileAsync(
    FFMPEG,
    ['-v', 'error', '-i', filePath, '-f', 'rawvideo', '-pix_fmt', 'rgba', 'pipe:1'],
    { encoding: 'buffer', maxBuffer: 64 * 1024 * 1024 },
  );
  const expected = w * h * 4;
  if (stdout.length < expected) {
    throw new Error(`ffmpeg decode truncated for ${filePath}: got ${stdout.length}, expected ${expected}`);
  }
  return { w, h, data: new Uint8Array(stdout.buffer, stdout.byteOffset, expected) };
}

async function scaleJpgToWebp(
  srcPath: string,
  outPath: string,
  w: number,
  h: number,
  quality = 82,
): Promise<void> {
  const tmpPng = `${outPath}.tmp.png`;
  try {
    await execFileAsync(FFMPEG, [
      '-v',
      'error',
      '-y',
      '-i',
      srcPath,
      '-vf',
      `scale=${w}:${h}:force_original_aspect_ratio=increase:flags=lanczos,crop=${w}:${h}`,
      '-frames:v',
      '1',
      tmpPng,
    ]);
    await execFileAsync(CWEBP, ['-quiet', '-q', String(quality), '-m', '6', tmpPng, '-o', outPath]);
  } finally {
    await unlink(tmpPng).catch(() => {});
  }
}

async function renderSvgToPng(svg: string, w: number, h: number): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const child = execFile(
      RSVG,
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
  quality = 84,
  alphaQuality = 95,
  extraArgs: readonly string[] = [],
): Promise<void> {
  const tmpPng = `${outPath}.tmp.png`;
  await writeFile(tmpPng, pngBuffer);
  try {
    await execFileAsync(CWEBP, [
      '-quiet',
      '-q',
      String(quality),
      '-alpha_q',
      String(alphaQuality),
      '-m',
      '6',
      ...extraArgs,
      tmpPng,
      '-o',
      outPath,
    ]);
  } finally {
    await unlink(tmpPng).catch(() => {});
  }
}

async function encodeWebpFromRgba(
  img: RgbaImage,
  outPath: string,
  quality = 84,
  alphaQuality = 95,
): Promise<void> {
  const png = encodePngRgba(img.w, img.h, img.data);
  await encodeWebpFromPngBuffer(png, outPath, quality, alphaQuality);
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
// Pure-White Flood-Fill Cutout + Anti-Fringe White Un-Premultiply
// ============================================================================

function clampByte(v: number): number {
  return v <= 0 ? 0 : v >= 255 ? 255 : Math.round(v);
}

function cropSubImage(src: RgbaImage, x0: number, y0: number, cw: number, ch: number): RgbaImage {
  const out = new Uint8Array(cw * ch * 4);
  for (let y = 0; y < ch; y++) {
    const srcOff = ((y0 + y) * src.w + x0) * 4;
    const dstOff = y * cw * 4;
    out.set(src.data.subarray(srcOff, srcOff + cw * 4), dstOff);
  }
  return { w: cw, h: ch, data: out };
}

interface CutoutOptions {
  /** Also remove large enclosed ultra-pure-white background pockets (e.g. arm-staff gaps) */
  removeEnclosedPureWhite?: boolean;
  /** Keep full horizontal width when cropping (for edge-to-edge walls) */
  keepFullWidth?: boolean;
  /** Extra padding in pixels around tight bbox (default 2) */
  pad?: number;
}

function floodFillCutoutWhiteBg(cell: RgbaImage, opts: CutoutOptions = {}): RgbaImage {
  const { w, h } = cell;
  const data = new Uint8Array(cell.data);
  const total = w * h;
  const bgMask = new Uint8Array(total);
  const queue = new Int32Array(total);
  let head = 0;
  let tail = 0;

  const isWhiteBg = (idx: number): boolean => {
    const o = idx * 4;
    const r = data[o]!;
    const g = data[o + 1]!;
    const b = data[o + 2]!;
    const maxC = r > g ? (r > b ? r : b) : g > b ? g : b;
    const minC = r < g ? (r < b ? r : b) : g < b ? g : b;
    return minC > 230 && maxC - minC < 26;
  };

  const enqueueIfBg = (x: number, y: number) => {
    const idx = y * w + x;
    if (bgMask[idx] === 0 && isWhiteBg(idx)) {
      bgMask[idx] = 1;
      queue[tail++] = idx;
    }
  };

  // Seed BFS from all 4 cell borders
  for (let x = 0; x < w; x++) {
    enqueueIfBg(x, 0);
    enqueueIfBg(x, h - 1);
  }
  for (let y = 1; y < h - 1; y++) {
    enqueueIfBg(0, y);
    enqueueIfBg(w - 1, y);
  }

  while (head < tail) {
    const idx = queue[head++]!;
    const x = idx % w;
    const y = (idx - x) / w;
    if (x > 0) enqueueIfBg(x - 1, y);
    if (x + 1 < w) enqueueIfBg(x + 1, y);
    if (y > 0) enqueueIfBg(x, y - 1);
    if (y + 1 < h) enqueueIfBg(x, y + 1);
  }

  // Optional pass: remove large enclosed ultra-pure-white holes (gaps between limbs/wings/weapons)
  if (opts.removeEnclosedPureWhite) {
    const visited = new Uint8Array(total);
    const comp = new Int32Array(total);
    const isUltraWhite = (idx: number): boolean => {
      const o = idx * 4;
      const r = data[o]!;
      const g = data[o + 1]!;
      const b = data[o + 2]!;
      const maxC = r > g ? (r > b ? r : b) : g > b ? g : b;
      const minC = r < g ? (r < b ? r : b) : g < b ? g : b;
      return minC >= 242 && maxC - minC <= 14;
    };

    for (let start = 0; start < total; start++) {
      if (bgMask[start] !== 0 || visited[start] !== 0 || !isUltraWhite(start)) continue;
      let chHead = 0;
      let chTail = 0;
      visited[start] = 1;
      comp[chTail++] = start;
      while (chHead < chTail) {
        const idx = comp[chHead++]!;
        const x = idx % w;
        const y = (idx - x) / w;
        const neighbors = [
          x > 0 ? idx - 1 : -1,
          x + 1 < w ? idx + 1 : -1,
          y > 0 ? idx - w : -1,
          y + 1 < h ? idx + w : -1,
        ];
        for (const n of neighbors) {
          if (n >= 0 && bgMask[n] === 0 && visited[n] === 0 && isUltraWhite(n)) {
            visited[n] = 1;
            comp[chTail++] = n;
          }
        }
      }
      // Clear enclosed background holes (>= 45 px² at 512² scale)
      if (chTail >= 45) {
        for (let k = 0; k < chTail; k++) {
          bgMask[comp[k]!] = 1;
        }
      }
    }
  }

  // Expand bgMask by 1 pixel for very bright near-white JPEG fringe directly touching bg
  const fringeExpand: number[] = [];
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const idx = y * w + x;
      if (bgMask[idx] !== 0) continue;
      let touchesBg = false;
      for (let dy = -1; dy <= 1 && !touchesBg; dy++) {
        const ny = y + dy;
        if (ny < 0 || ny >= h) continue;
        for (let dx = -1; dx <= 1; dx++) {
          const nx = x + dx;
          if (nx < 0 || nx >= w) continue;
          if (bgMask[ny * w + nx] === 1) {
            touchesBg = true;
            break;
          }
        }
      }
      if (!touchesBg) continue;
      const o = idx * 4;
      const r = data[o]!;
      const g = data[o + 1]!;
      const b = data[o + 2]!;
      const maxC = Math.max(r, g, b);
      const minC = Math.min(r, g, b);
      if (minC > 222 && maxC - minC < 26) {
        fringeExpand.push(idx);
      }
    }
  }
  for (const idx of fringeExpand) {
    bgMask[idx] = 1;
  }

  // Zero out background pixels
  for (let i = 0; i < total; i++) {
    if (bgMask[i] === 1) {
      const o = i * 4;
      data[o] = 0;
      data[o + 1] = 0;
      data[o + 2] = 0;
      data[o + 3] = 0;
    }
  }

  // Compute distance bands (Ring 1 & Ring 2) from transparent background
  const ring = new Uint8Array(total);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const idx = y * w + x;
      if (bgMask[idx] === 1) continue;
      let near = false;
      for (let dy = -1; dy <= 1 && !near; dy++) {
        const ny = y + dy;
        if (ny < 0 || ny >= h) continue;
        for (let dx = -1; dx <= 1; dx++) {
          const nx = x + dx;
          if (nx < 0 || nx >= w) continue;
          if (bgMask[ny * w + nx] === 1) {
            near = true;
            break;
          }
        }
      }
      if (near) ring[idx] = 1;
    }
  }
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const idx = y * w + x;
      if (bgMask[idx] === 1 || ring[idx] === 1) continue;
      let near1 = false;
      for (let dy = -1; dy <= 1 && !near1; dy++) {
        const ny = y + dy;
        if (ny < 0 || ny >= h) continue;
        for (let dx = -1; dx <= 1; dx++) {
          const nx = x + dx;
          if (nx < 0 || nx >= w) continue;
          if (ring[ny * w + nx] === 1) {
            near1 = true;
            break;
          }
        }
      }
      if (near1) ring[idx] = 2;
    }
  }

  // Anti-fringe edge feathering + un-premultiply against white (255,255,255)
  for (let i = 0; i < total; i++) {
    const rBand = ring[i]!;
    if (rBand === 0) continue;
    const o = i * 4;
    const r = data[o]!;
    const g = data[o + 1]!;
    const b = data[o + 2]!;
    const minC = Math.min(r, g, b);
    const maxC = Math.max(r, g, b);
    const sat = maxC - minC;

    if (rBand === 1) {
      if (minC > 125) {
        // Estimate alpha cleanly from distance to white; preserves colored glow & ink edges
        const soft = Math.max(0, Math.min(1, (248 - minC) / (248 - 110)));
        const a = sat < 24 ? soft * soft : soft;
        if (a < 0.06) {
          data[o] = 0;
          data[o + 1] = 0;
          data[o + 2] = 0;
          data[o + 3] = 0;
        } else {
          data[o] = clampByte((r - (1 - a) * 255) / a);
          data[o + 1] = clampByte((g - (1 - a) * 255) / a);
          data[o + 2] = clampByte((b - (1 - a) * 255) / a);
          data[o + 3] = clampByte(a * 255);
        }
      }
    } else if (rBand === 2) {
      if (minC > 190 && sat < 36) {
        const a = Math.max(0.18, Math.min(1, (252 - minC) / (252 - 175)));
        data[o] = clampByte((r - (1 - a) * 255) / a);
        data[o + 1] = clampByte((g - (1 - a) * 255) / a);
        data[o + 2] = clampByte((b - (1 - a) * 255) / a);
        data[o + 3] = clampByte(a * 255);
      }
    }
  }

  // Tight bounding box crop (ignoring faint JPEG specks with alpha < 22)
  let minX = w;
  let minY = h;
  let maxX = -1;
  let maxY = -1;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const a = data[(y * w + x) * 4 + 3]!;
      if (a >= 22) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }
  if (maxX < minX || maxY < minY) {
    return { w: 4, h: 4, data: new Uint8Array(64) };
  }

  if (opts.keepFullWidth) {
    minX = 0;
    maxX = w - 1;
  }

  const pad = opts.pad ?? 2;
  const cw = maxX - minX + 1;
  const ch = maxY - minY + 1;
  const outW = cw + pad * 2;
  const outH = ch + pad * 2;
  const out = new Uint8Array(outW * outH * 4);
  for (let y = 0; y < ch; y++) {
    const srcOff = ((minY + y) * w + minX) * 4;
    const dstOff = ((y + pad) * outW + pad) * 4;
    out.set(data.subarray(srcOff, srcOff + cw * 4), dstOff);
  }
  return { w: outW, h: outH, data: out };
}

// ============================================================================
// Dark-Navy Skill Icon Extractor (4×2 Projection Detection + Corner Cutout)
// & Pure-Black Hand-Painted VFX Extractor (Luma-to-Alpha + Saturation Recovery)
// ============================================================================

function findProjectionRuns(counts: Int32Array, minCount: number): Array<[number, number]> {
  const runs: Array<[number, number]> = [];
  let start = -1;
  for (let i = 0; i < counts.length; i++) {
    if (counts[i]! >= minCount && start < 0) {
      start = i;
    } else if (counts[i]! < minCount && start >= 0) {
      runs.push([start, i - 1]);
      start = -1;
    }
  }
  if (start >= 0) runs.push([start, counts.length - 1]);
  return runs;
}

function cutoutDarkNavyIconCell(cell: RgbaImage, bgR: number, bgG: number, bgB: number): RgbaImage {
  const { w, h } = cell;
  const data = new Uint8Array(cell.data);
  const total = w * h;
  const bgMask = new Uint8Array(total);
  const queue = new Int32Array(total);
  let head = 0;
  let tail = 0;

  const bgDist = (idx: number): number => {
    const o = idx * 4;
    return (
      Math.abs(data[o]! - bgR) +
      Math.abs(data[o + 1]! - bgG) +
      Math.abs(data[o + 2]! - bgB)
    );
  };

  const enqueueIfBg = (x: number, y: number) => {
    const idx = y * w + x;
    if (bgMask[idx] === 0 && bgDist(idx) <= 46) {
      bgMask[idx] = 1;
      queue[tail++] = idx;
    }
  };

  // Flood-fill dark navy backdrop from all 4 borders (clears outer margin & 4 chamfer corners)
  for (let x = 0; x < w; x++) {
    enqueueIfBg(x, 0);
    enqueueIfBg(x, h - 1);
  }
  for (let y = 1; y < h - 1; y++) {
    enqueueIfBg(0, y);
    enqueueIfBg(w - 1, y);
  }

  while (head < tail) {
    const idx = queue[head++]!;
    const x = idx % w;
    const y = (idx - x) / w;
    if (x > 0) enqueueIfBg(x - 1, y);
    if (x + 1 < w) enqueueIfBg(x + 1, y);
    if (y > 0) enqueueIfBg(x, y - 1);
    if (y + 1 < h) enqueueIfBg(x, y + 1);
  }

  // Zero background pixels
  for (let i = 0; i < total; i++) {
    if (bgMask[i] === 1) {
      const o = i * 4;
      data[o] = 0;
      data[o + 1] = 0;
      data[o + 2] = 0;
      data[o + 3] = 0;
    }
  }

  // Softly un-premultiply Ring 1 edge pixels touching dark navy background
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const idx = y * w + x;
      if (bgMask[idx] === 1) continue;
      let touchesBg = false;
      for (let dy = -1; dy <= 1 && !touchesBg; dy++) {
        const ny = y + dy;
        if (ny < 0 || ny >= h) continue;
        for (let dx = -1; dx <= 1; dx++) {
          const nx = x + dx;
          if (nx < 0 || nx >= w) continue;
          if (bgMask[ny * w + nx] === 1) {
            touchesBg = true;
            break;
          }
        }
      }
      if (!touchesBg) continue;
      const dist = bgDist(idx);
      if (dist < 110) {
        const a = Math.max(0, Math.min(1, (dist - 32) / (110 - 32)));
        const o = idx * 4;
        if (a < 0.08) {
          data[o] = 0;
          data[o + 1] = 0;
          data[o + 2] = 0;
          data[o + 3] = 0;
        } else {
          data[o] = clampByte((data[o]! - (1 - a) * bgR) / a);
          data[o + 1] = clampByte((data[o + 1]! - (1 - a) * bgG) / a);
          data[o + 2] = clampByte((data[o + 2]! - (1 - a) * bgB) / a);
          data[o + 3] = clampByte(a * 255);
        }
      }
    }
  }

  // Tight bounding box crop around non-transparent pixels
  let minX = w;
  let minY = h;
  let maxX = -1;
  let maxY = -1;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (data[(y * w + x) * 4 + 3]! >= 24) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }
  if (maxX < minX || maxY < minY) {
    return { w: 4, h: 4, data: new Uint8Array(64) };
  }
  return cropSubImage({ w, h, data }, minX, minY, maxX - minX + 1, maxY - minY + 1);
}

function extractSkillIconsFromSheet(
  sheet: RgbaImage,
  ids: readonly string[],
  outSize = 128,
): Array<{ id: string; img: RgbaImage }> {
  // Sample dark navy backdrop color from top-left corner average
  let bgR = 0;
  let bgG = 0;
  let bgB = 0;
  let samples = 0;
  for (let y = 2; y < 12; y++) {
    for (let x = 2; x < 12; x++) {
      const o = (y * sheet.w + x) * 4;
      bgR += sheet.data[o]!;
      bgG += sheet.data[o + 1]!;
      bgB += sheet.data[o + 2]!;
      samples++;
    }
  }
  bgR = Math.round(bgR / samples);
  bgG = Math.round(bgG / samples);
  bgB = Math.round(bgB / samples);

  const colCount = new Int32Array(sheet.w);
  const rowCount = new Int32Array(sheet.h);
  for (let y = 0; y < sheet.h; y++) {
    for (let x = 0; x < sheet.w; x++) {
      const o = (y * sheet.w + x) * 4;
      const dist =
        Math.abs(sheet.data[o]! - bgR) +
        Math.abs(sheet.data[o + 1]! - bgG) +
        Math.abs(sheet.data[o + 2]! - bgB);
      if (dist > 44) {
        colCount[x] = colCount[x]! + 1;
        rowCount[y] = rowCount[y]! + 1;
      }
    }
  }

  const xRuns = findProjectionRuns(colCount, 24);
  const yRuns = findProjectionRuns(rowCount, 24);
  if (xRuns.length !== 4 || yRuns.length !== 2) {
    throw new Error(
      `Expected 4x2 skill icons in sheet-skill-icons.jpg, detected ${xRuns.length}x${yRuns.length}`,
    );
  }

  const results: Array<{ id: string; img: RgbaImage }> = [];
  for (let r = 0; r < 2; r++) {
    const [ry0, ry1] = yRuns[r]!;
    for (let c = 0; c < 4; c++) {
      const [rx0, rx1] = xRuns[c]!;
      const pad = 6;
      const cx0 = Math.max(0, rx0 - pad);
      const cy0 = Math.max(0, ry0 - pad);
      const cx1 = Math.min(sheet.w - 1, rx1 + pad);
      const cy1 = Math.min(sheet.h - 1, ry1 + pad);
      const cell = cropSubImage(sheet, cx0, cy0, cx1 - cx0 + 1, cy1 - cy0 + 1);
      const tight = cutoutDarkNavyIconCell(cell, bgR, bgG, bgB);
      const scaled = renderWarpedSprite(tight, outSize, outSize, {
        fitScale: 0.98,
        pivotY: 0.5,
      });
      results.push({ id: ids[r * 4 + c]!, img: scaled });
    }
  }
  return results;
}

function extractBlackBgVfx(cell: RgbaImage, pad = 4): RgbaImage {
  const { w, h } = cell;
  const out = new Uint8Array(w * h * 4);
  const borderFadePx = 10;

  let minX = w;
  let minY = h;
  let maxX = -1;
  let maxY = -1;

  for (let y = 0; y < h; y++) {
    const edgeY = Math.min(smoothstep(0, borderFadePx, y), smoothstep(0, borderFadePx, h - 1 - y));
    for (let x = 0; x < w; x++) {
      const edgeX = Math.min(
        smoothstep(0, borderFadePx, x),
        smoothstep(0, borderFadePx, w - 1 - x),
      );
      const o = (y * w + x) * 4;
      const r = cell.data[o]!;
      const g = cell.data[o + 1]!;
      const b = cell.data[o + 2]!;
      const luma = r > g ? (r > b ? r : b) : g > b ? g : b;
      const alpha = smoothstep(14, 155, luma) * edgeX * edgeY;

      if (alpha <= 0.005) {
        out[o] = 0;
        out[o + 1] = 0;
        out[o + 2] = 0;
        out[o + 3] = 0;
        continue;
      }

      // Recover full-saturation luminous true color without clipping soft outer glows to white
      const denom = Math.max(alpha, luma / 255);
      out[o] = clampByte(r / denom);
      out[o + 1] = clampByte(g / denom);
      out[o + 2] = clampByte(b / denom);
      const aByte = clampByte(alpha * 255);
      out[o + 3] = aByte;

      if (aByte >= 14) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }

  if (maxX < minX || maxY < minY) {
    return { w: 4, h: 4, data: new Uint8Array(64) };
  }

  const cw = maxX - minX + 1;
  const ch = maxY - minY + 1;
  const outW = cw + pad * 2;
  const outH = ch + pad * 2;
  const cropped = new Uint8Array(outW * outH * 4);
  for (let y = 0; y < ch; y++) {
    const srcOff = ((minY + y) * w + minX) * 4;
    const dstOff = ((y + pad) * outW + pad) * 4;
    cropped.set(out.subarray(srcOff, srcOff + cw * 4), dstOff);
  }
  return { w: outW, h: outH, data: cropped };
}

function renderTornadoFrame(
  cutout: RgbaImage,
  outW: number,
  outH: number,
  frameIdx: number,
  totalFrames: number,
  element: 'wind' | 'fire' | 'ice',
): RgbaImage {
  // Align funnel ground tip horizontally to center so cyclic rotation stays rock-solid pinned
  let tipSumX = 0;
  let tipSumW = 0;
  const tipStartY = Math.floor(cutout.h * 0.84);
  for (let y = tipStartY; y < cutout.h; y++) {
    for (let x = 0; x < cutout.w; x++) {
      const a = cutout.data[(y * cutout.w + x) * 4 + 3]!;
      if (a >= 18) {
        tipSumX += x * a;
        tipSumW += a;
      }
    }
  }
  const srcTipX = tipSumW > 0 ? tipSumX / tipSumW : cutout.w * 0.5;
  const srcCenterX = cutout.w * 0.5 + (srcTipX - cutout.w * 0.5) * 0.72;

  const phase = (frameIdx % totalFrames) / totalFrames; // [0..1) seamless loop
  const tau = phase * Math.PI * 2;
  const fitMargin = 0.91;
  const scale = Math.min((outW * fitMargin) / cutout.w, (outH * fitMargin) / cutout.h);
  // Pin bottom of funnel cleanly at y = 0.965 * outH (anchor y = 0.86 sits on lower tip zone)
  const dstBottomY = outH * 0.965;
  const dstCenterX = outW * 0.5;

  const out = new Uint8Array(outW * outH * 4);
  const offsets = [-0.25, 0.25];
  const sample: [number, number, number, number] = [0, 0, 0, 0];

  for (let y = 0; y < outH; y++) {
    const normY = (y + 0.5) / outH;
    // Ground tip stays anchored while upper funnel body rides a smooth traveling helical wave
    const tipPin = smoothstep(0.95, 0.1, normY);
    const upperSwayPin = smoothstep(0.58, 0.05, normY);
    const waveShiftPx =
      Math.sin(normY * 10.0 - tau) * (outW * 0.036) * tipPin +
      Math.sin(tau + 0.5) * (outW * 0.022) * upperSwayPin;
    const vertRipplePx = Math.cos(normY * 9.0 - tau) * (outH * 0.011) * tipPin;
    const widthMod = 1 + 0.034 * Math.cos(normY * 8.0 - tau) * tipPin;

    for (let x = 0; x < outW; x++) {
      const normX = (x + 0.5 - dstCenterX) / (outW * 0.5);
      let accR = 0;
      let accG = 0;
      let accB = 0;
      let accA = 0;

      for (let oy = 0; oy < 2; oy++) {
        for (let ox = 0; ox < 2; ox++) {
          const px = x + 0.5 + offsets[ox]! - waveShiftPx;
          const py = y + 0.5 + offsets[oy]! - vertRipplePx;
          const sx = srcCenterX + (px - dstCenterX) / (scale * widthMod);
          const sy = cutout.h + (py - dstBottomY) / scale;
          sampleBilinearPremul(cutout, sx, sy, sample);
          const a = sample[3] / 255;
          accR += sample[0] * a;
          accG += sample[1] * a;
          accB += sample[2] * a;
          accA += a;
        }
      }

      const avgA = accA * 0.25;
      const o = (y * outW + x) * 4;
      if (avgA <= 0.008) {
        out[o] = 0;
        out[o + 1] = 0;
        out[o + 2] = 0;
        out[o + 3] = 0;
      } else {
        // Traveling helical specular wind-ribbon sweep climbing up the funnel across the 6 frames
        const helixBand = 0.5 + 0.5 * Math.sin(normY * 13.5 - normX * 3.8 - tau);
        const sheen = 1 + 0.13 * Math.pow(helixBand, 2.4) * tipPin;
        out[o] = clampByte((accR / accA) * sheen);
        out[o + 1] = clampByte((accG / accA) * sheen);
        out[o + 2] = clampByte((accB / accA) * sheen);
        out[o + 3] = clampByte(avgA * 255);
      }
    }
  }

  // Overlay subtle orbiting elemental streaks/sparks/crystals advancing seamlessly over 6 frames
  const fx = new HdrCanvas(outW, outH);
  const particleCol: Rgb =
    element === 'fire'
      ? [1.0, 0.56, 0.1]
      : element === 'ice'
        ? [0.42, 0.88, 1.0]
        : [0.45, 0.98, 0.78];
  const coreCol: Rgb =
    element === 'fire'
      ? [1.0, 0.96, 0.68]
      : element === 'ice'
        ? [0.95, 0.99, 1.0]
        : [0.9, 1.0, 0.95];

  const orbits = [
    { yFrac: 0.2, rx: 0.37, ry: 0.055, offset: 0.0 },
    { yFrac: 0.34, rx: 0.31, ry: 0.048, offset: 1.95 },
    { yFrac: 0.48, rx: 0.25, ry: 0.04, offset: 3.85 },
    { yFrac: 0.63, rx: 0.18, ry: 0.032, offset: 5.15 },
    { yFrac: 0.27, rx: 0.35, ry: 0.05, offset: 3.1 },
    { yFrac: 0.56, rx: 0.21, ry: 0.035, offset: 0.9 },
  ];
  for (let i = 0; i < orbits.length; i++) {
    const ob = orbits[i]!;
    const ang = tau + ob.offset;
    // Only highlight particles passing across the front half of the 3/4 funnel
    const front = Math.sin(ang);
    if (front < -0.15) continue;
    const vis = smoothstep(-0.15, 0.4, front);
    const px = dstCenterX + Math.cos(ang) * outW * ob.rx;
    const py = outH * ob.yFrac + Math.sin(ang) * outH * ob.ry;
    const tx = -Math.sin(ang) * (7 + i * 0.8);
    const ty = Math.cos(ang) * 2.2 - 1.5;
    if (element === 'ice' && i % 2 === 0) {
      fx.splatStarGlint(px, py, 5.0, coreCol, 0.95 * vis, ang);
    } else {
      fx.drawGlowSegment(
        px - tx * 0.55,
        py - ty * 0.55,
        px + tx * 0.55,
        py + ty * 0.55,
        0.75,
        2.3,
        coreCol,
        particleCol,
        0.88 * vis,
        0.35,
      );
    }
  }
  const fxImg = fx.toRgbaImage(0.28);

  // Additive blend orbital highlights safely onto the tornado frame
  for (let i = 0; i < outW * outH; i++) {
    const o = i * 4;
    const fa = fxImg.data[o + 3]! / 255;
    if (fa <= 0.01) continue;
    const ba = out[o + 3]! / 255;
    const newA = Math.min(1, ba + fa * (1 - ba));
    if (newA <= 0.004) continue;
    const pr = (out[o]! * ba + fxImg.data[o]! * fa) / newA;
    const pg = (out[o + 1]! * ba + fxImg.data[o + 1]! * fa) / newA;
    const pb = (out[o + 2]! * ba + fxImg.data[o + 2]! * fa) / newA;
    out[o] = clampByte(pr);
    out[o + 1] = clampByte(pg);
    out[o + 2] = clampByte(pb);
    out[o + 3] = clampByte(newA * 255);
  }

  return { w: outW, h: outH, data: out };
}

function renderExplosionFlipbookFrame(
  cutout: RgbaImage,
  size: number,
  frameIdx: number,
): RgbaImage {
  const half = size * 0.5;
  const c = new HdrCanvas(size, size);
  const rng = makeRng(4409 + frameIdx * 1301);
  const sample: [number, number, number, number] = [0, 0, 0, 0];
  const offsets = [-0.25, 0.25];

  // Frame parameters along physical detonation curve:
  // 0: ignition flash -> 1: plasma burst -> 2-3: full peak thick-brush fireball -> 4-5: rolling flame cloud -> 6-7: dispersing embers
  const frameCfg = [
    { scale: 0.42, rotDeg: -16, radialPush: 0.0, hollow: 0.0, erode: 0.0, alphaMul: 0.92, hotBoost: 1.55, coolShift: 0.0 },
    { scale: 0.70, rotDeg: -9, radialPush: 0.04, hollow: 0.0, erode: 0.0, alphaMul: 0.98, hotBoost: 1.32, coolShift: 0.0 },
    { scale: 0.94, rotDeg: -2, radialPush: 0.0, hollow: 0.0, erode: 0.0, alphaMul: 1.0, hotBoost: 1.12, coolShift: 0.0 },
    { scale: 1.00, rotDeg: 11, radialPush: 0.05, hollow: 0.0, erode: 0.03, alphaMul: 1.0, hotBoost: 1.06, coolShift: 0.04 },
    { scale: 1.06, rotDeg: 20, radialPush: 0.14, hollow: 0.28, erode: 0.18, alphaMul: 0.95, hotBoost: 0.96, coolShift: 0.18 },
    { scale: 1.11, rotDeg: 29, radialPush: 0.22, hollow: 0.46, erode: 0.36, alphaMul: 0.86, hotBoost: 0.88, coolShift: 0.32 },
    { scale: 1.15, rotDeg: 37, radialPush: 0.27, hollow: 0.52, erode: 0.56, alphaMul: 0.72, hotBoost: 0.80, coolShift: 0.42 },
    { scale: 1.18, rotDeg: 45, radialPush: 0.32, hollow: 0.56, erode: 0.74, alphaMul: 0.50, hotBoost: 0.72, coolShift: 0.50 },
  ][frameIdx]!;

  const baseScale = Math.min((size * 0.94) / cutout.w, (size * 0.94) / cutout.h) * frameCfg.scale;
  const rotRad = (frameCfg.rotDeg * Math.PI) / 180;
  const cosR = Math.cos(-rotRad);
  const sinR = Math.sin(-rotRad);
  const srcCx = cutout.w * 0.5;
  const srcCy = cutout.h * 0.5;

  // 1. Sample and dynamically morph the hand-painted thick-brush explosion cloud
  for (let y = 0; y < size; y++) {
    const ny = (y + 0.5 - half) / half;
    for (let x = 0; x < size; x++) {
      const nx = (x + 0.5 - half) / half;
      const r = Math.hypot(nx, ny);
      if (r >= 0.99) continue;

      const borderFade = smoothstep(0.99, 0.84, r);
      const pushFactor =
        frameCfg.radialPush > 0
          ? 1 - frameCfg.radialPush * smoothstep(0.1, 0.88, r) * (1 - r * 0.35)
          : 1;

      let accR = 0;
      let accG = 0;
      let accB = 0;
      let accA = 0;
      for (let oy = 0; oy < 2; oy++) {
        for (let ox = 0; ox < 2; ox++) {
          const dx = (x + 0.5 + offsets[ox]! - half) * pushFactor;
          const dy = (y + 0.5 + offsets[oy]! - half) * pushFactor;
          const rx = (dx * cosR - dy * sinR) / baseScale;
          const ry = (dx * sinR + dy * cosR) / baseScale;
          sampleBilinearPremul(cutout, srcCx + rx, srcCy + ry, sample);
          const a = sample[3] / 255;
          accR += sample[0] * a;
          accG += sample[1] * a;
          accB += sample[2] * a;
          accA += a;
        }
      }

      let avgA = (accA * 0.25) * frameCfg.alphaMul * borderFade;
      if (avgA <= 0.008) continue;

      let sr = (accR / accA) / 255;
      let sg = (accG / accA) / 255;
      let sb = (accB / accA) / 255;

      // Organic billowing center opening for Frames 4-7 (heavily domain-warped so it NEVER looks like a geometric donut!)
      if (frameCfg.hollow > 0) {
        const billowWarp = warpedFbm2D(
          nx * 2.4 + frameIdx * 0.85,
          ny * 2.4 - frameIdx * 0.62,
          7301 + frameIdx * 37,
          1.15,
          4,
        );
        const effR = r + (billowWarp - 0.5) * 0.46;
        const cavityR = 0.14 + frameCfg.hollow * 0.46;
        const cavityMask = smoothstep(cavityR - 0.16, cavityR + 0.26, effR);
        // Fiery molten-orange inner flame lip (rich warm red-orange, zero olive/greenish cast!)
        const innerLip =
          Math.exp(-Math.pow((effR - cavityR) / 0.14, 2)) * (1 - frameCfg.erode * 0.55) * avgA;
        if (innerLip > 0.02) {
          c.addLight(x, y, 1.0, 0.44, 0.06, innerLip * 0.9);
        }
        avgA *= Math.max(0.14 * (1 - frameCfg.hollow * 0.7), cavityMask);
      }

      // Organic FBM wisp erosion for Frames 4-7 so cloud breaks into rolling fiery chunks & embers
      if (frameCfg.erode > 0) {
        const wisp = warpedFbm2D(
          nx * 2.8 + frameIdx * 0.65,
          ny * 2.8 - frameIdx * 0.48,
          8111 + frameIdx * 53,
          1.1,
          4,
        );
        const keep = smoothstep(frameCfg.erode * 0.72 - 0.12, frameCfg.erode * 0.72 + 0.28, wisp);
        avgA *= keep;
      }

      if (avgA <= 0.01) continue;

      // Thermal shift: blazing hot white-gold on frames 0-3, rich fiery crimson-orange embers on frames 4-7
      if (frameCfg.hotBoost > 1.0) {
        const lift = frameCfg.hotBoost - 1.0;
        sr = Math.min(1, sr * (1 + lift * 0.6) + lift * 0.35);
        sg = Math.min(1, sg * (1 + lift * 0.55) + lift * 0.28);
        sb = Math.min(1, sb * (1 + lift * 0.45) + lift * 0.18);
      } else if (frameCfg.coolShift > 0) {
        // Shift cooling cloud toward deep fiery crimson-amber (preserve red, trim green faster than red!)
        const cs = frameCfg.coolShift;
        sr = Math.min(1, sr * (1 - cs * 0.18) + cs * 0.08);
        sg = sg * (1 - cs * 0.54);
        sb = sb * (1 - cs * 0.72);
      }

      // Preserve rich painterly body in base layer + hot radiant punch in emit layer
      c.overBase(x, y, sr, sg, sb, avgA * 0.92);
      const emitStrength = Math.max(0, sr - 0.32) * avgA * (frameIdx <= 3 ? 0.55 : 0.42);
      if (emitStrength > 0.01) {
        c.addLight(x, y, sr, sg * 0.82, sb * 0.65, emitStrength);
      }
    }
  }

  // 2. Frame-specific commercial VFX accents (ignition flash, blast rays, thermal spikes, flying embers)
  if (frameIdx === 0) {
    // Blinding ignition flash + tight compression ring + initial starburst spikes
    c.splatGlow(half, half, size * 0.34, [1.0, 0.72, 0.16], 1.45, 2.0);
    c.splatGlow(half, half, size * 0.18, [1.0, 0.99, 0.92], 2.6, 1.7);
    c.splatStarGlint(half, half, size * 0.42, [1.0, 0.97, 0.84], 2.2, 0.12);
    c.splatStarGlint(half, half, size * 0.32, [1.0, 0.84, 0.35], 1.5, Math.PI * 0.25 + 0.12);
    for (let k = 0; k < 8; k++) {
      const a = (k / 8) * Math.PI * 2 + (rng() - 0.5) * 0.3;
      const len = half * (0.36 + rng() * 0.28);
      c.drawGlowSegment(
        half + Math.cos(a) * 6,
        half + Math.sin(a) * 6,
        half + Math.cos(a) * len,
        half + Math.sin(a) * len,
        1.1,
        3.2,
        [1, 0.99, 0.9],
        [1, 0.58, 0.08],
        1.45,
        0.15,
      );
    }
  } else if (frameIdx === 1) {
    // Rapid incandescent orange-gold plasma burst + razor kinetic spikes
    c.splatGlow(half, half, size * 0.26, [1.0, 0.96, 0.78], 1.85, 1.9);
    for (let k = 0; k < 12; k++) {
      const a = (k / 12) * Math.PI * 2 + (rng() - 0.5) * 0.24;
      const r0 = half * (0.28 + rng() * 0.16);
      const r1 = half * (0.64 + rng() * 0.24);
      c.drawGlowSegment(
        half + Math.cos(a) * r0,
        half + Math.sin(a) * r0,
        half + Math.cos(a) * r1,
        half + Math.sin(a) * r1,
        1.0,
        3.0,
        [1, 0.98, 0.85],
        [1, 0.5, 0.06],
        1.35,
        0.12,
      );
    }
  } else if (frameIdx === 2 || frameIdx === 3) {
    // Peak fireball white-hot heart + dynamic thermal rim darts
    c.splatGlow(half, half, size * (frameIdx === 2 ? 0.22 : 0.18), [1.0, 0.95, 0.74], frameIdx === 2 ? 1.45 : 1.05, 2.0);
    for (let k = 0; k < 10; k++) {
      const a = rng() * Math.PI * 2;
      const r0 = half * (0.56 + rng() * 0.14);
      const r1 = half * (0.78 + rng() * 0.16);
      c.drawGlowSegment(
        half + Math.cos(a) * r0,
        half + Math.sin(a) * r0,
        half + Math.cos(a) * r1,
        half + Math.sin(a) * r1,
        0.8,
        2.4,
        [1, 0.96, 0.78],
        [1, 0.44, 0.05],
        1.1,
        0.15,
      );
    }
  } else {
    // Frames 4-7: Flying glowing molten sparks & drifting orange-gold embers
    const sparkCount = frameIdx <= 5 ? 16 : 20;
    for (let k = 0; k < sparkCount; k++) {
      const a = rng() * Math.PI * 2;
      const rad = half * (0.34 + rng() * 0.56);
      const px = half + Math.cos(a) * rad;
      const py = half + Math.sin(a) * rad;
      const fade = frameIdx === 7 ? 0.72 : 1.0;
      if (k % 3 === 0) {
        const len = 4 + rng() * 7;
        c.drawGlowSegment(
          px,
          py,
          px + Math.cos(a) * len,
          py + Math.sin(a) * len,
          0.65,
          2.0,
          [1, 0.95, 0.7],
          [1, 0.42, 0.05],
          (0.85 + rng() * 0.5) * fade,
          0.2,
        );
      } else {
        c.splatGlow(
          px,
          py,
          1.8 + rng() * 2.8,
          k % 2 === 0 ? [1.0, 0.88, 0.34] : [1.0, 0.46, 0.06],
          (0.95 + rng() * 0.65) * fade,
          2.0,
        );
      }
    }
  }

  return c.toRgbaImage(0.32);
}

interface HeroPartSplitConfig {
  waistV: number;
  xSplit: (v: number) => number;
  gunMaxV: number;
  /** Optional custom legs clip (e.g. removes twin_gatling hanging right ammo-belt loop from legs) */
  legsExtraMask?: (u: number, v: number) => number;
  /** Optional custom upper shoulder bonus (e.g. keeps frostfire_twin ice pauldron cleanly on upper) */
  upperShoulderExtra?: (v: number) => number;
  /** Optional custom gun shoulder clip (e.g. avoids duplicating frostfire_twin ice pauldron on gun) */
  gunExtraMask?: (u: number, v: number) => number;
}

const HERO_SPLIT_CONFIGS: Record<string, HeroPartSplitConfig> = {
  hero_standard_rifle: {
    waistV: 0.655,
    xSplit: (v) => (v < 0.44 ? 0.615 : 0.615 + smoothstep(0.44, 0.64, v) * 0.08),
    gunMaxV: 0.66,
  },
  hero_twin_gatling: {
    waistV: 0.655,
    xSplit: (v) => (v < 0.44 ? 0.565 : 0.565 + smoothstep(0.44, 0.64, v) * 0.145),
    gunMaxV: 0.725,
    // Keep hanging right ammo-belt loop off legs so it swings purely with the gatling
    legsExtraMask: (u, v) => Math.max(smoothstep(0.62, 0.52, u), smoothstep(0.75, 0.81, v)),
  },
  hero_pulse_carbine: {
    waistV: 0.655,
    xSplit: (v) => (v < 0.45 ? 0.625 : 0.625 + smoothstep(0.45, 0.64, v) * 0.085),
    gunMaxV: 0.655,
  },
  hero_frostfire_twin: {
    waistV: 0.66,
    xSplit: (v) =>
      v < 0.25 ? 0.56 : v < 0.44 ? 0.618 : 0.618 + smoothstep(0.44, 0.62, v) * 0.18,
    gunMaxV: 0.635,
    // Keep the glowing right ice shoulder pauldron cleanly on upper and clip it from gun bottom
    upperShoulderExtra: (v) => smoothstep(0.42, 0.5, v) * 0.085,
    gunExtraMask: (u, v) => {
      if (v < 0.44) return 1;
      // Softly feather out the lower-inner ice pauldron pocket (u < 0.80, v > 0.48) on gun
      const pauldronDist = Math.hypot((u - 0.72) / 0.14, (v - 0.55) / 0.1);
      return smoothstep(0.72, 1.18, pauldronDist);
    },
  },
};

function renderAnchoredHeroPart(
  src: RgbaImage,
  outW: number,
  outH: number,
  scale: number,
  srcRefX: number,
  srcRefY: number,
  dstRefX: number,
  dstRefY: number,
): RgbaImage {
  const out = new Uint8Array(outW * outH * 4);
  const offsets = [-0.25, 0.25];
  const sample: [number, number, number, number] = [0, 0, 0, 0];

  for (let y = 0; y < outH; y++) {
    for (let x = 0; x < outW; x++) {
      let accR = 0;
      let accG = 0;
      let accB = 0;
      let accA = 0;
      for (let oy = 0; oy < 2; oy++) {
        for (let ox = 0; ox < 2; ox++) {
          const sx = srcRefX + (x + 0.5 + offsets[ox]! - dstRefX) / scale;
          const sy = srcRefY + (y + 0.5 + offsets[oy]! - dstRefY) / scale;
          sampleBilinearPremul(src, sx, sy, sample);
          const a = sample[3] / 255;
          accR += sample[0] * a;
          accG += sample[1] * a;
          accB += sample[2] * a;
          accA += a;
        }
      }
      const avgA = accA * 0.25;
      const o = (y * outW + x) * 4;
      if (avgA <= 0.01) {
        out[o] = 0;
        out[o + 1] = 0;
        out[o + 2] = 0;
        out[o + 3] = 0;
      } else {
        out[o] = clampByte(accR / accA);
        out[o + 1] = clampByte(accG / accA);
        out[o + 2] = clampByte(accB / accA);
        out[o + 3] = clampByte(avgA * 255);
      }
    }
  }
  return { w: outW, h: outH, data: out };
}

function splitHeroParts(heroName: string, cutout: RgbaImage): AtlasEntrySpec[] {
  const cfg = HERO_SPLIT_CONFIGS[heroName]!;
  // Exact same scale as full 180×180 hero_<skin> so parts align pixel-for-pixel at neutral pose
  const scale = Math.min((180 * 0.92) / cutout.w, (180 * 0.92) / cutout.h);

  const maskCutout = (maskFn: (u: number, v: number) => number): RgbaImage => {
    const out = new Uint8Array(cutout.data);
    for (let y = 0; y < cutout.h; y++) {
      const v = (y + 0.5) / cutout.h;
      for (let x = 0; x < cutout.w; x++) {
        const u = (x + 0.5) / cutout.w;
        const m = Math.max(0, Math.min(1, maskFn(u, v)));
        const o = (y * cutout.w + x) * 4;
        out[o + 3] = clampByte(out[o + 3]! * m);
      }
    }
    return { w: cutout.w, h: cutout.h, data: out };
  };

  const legsCut = maskCutout((u, v) => {
    const base = smoothstep(cfg.waistV - 0.045, cfg.waistV + 0.015, v);
    const extra = cfg.legsExtraMask ? Math.min(1, cfg.legsExtraMask(u, v)) : 1;
    return base * extra;
  });

  const upperCut = maskCutout((u, v) => {
    const waistMask = smoothstep(cfg.waistV + 0.035, cfg.waistV - 0.015, v);
    const sx = cfg.xSplit(v);
    const shoulderBonus = cfg.upperShoulderExtra
      ? cfg.upperShoulderExtra(v)
      : smoothstep(0.42, 0.52, v) * 0.04;
    const feather = v < 0.44 ? 0.018 : 0.038;
    const bodySide =
      v > cfg.gunMaxV + 0.02
        ? 1
        : smoothstep(sx + shoulderBonus + feather, sx + shoulderBonus - feather, u);
    return waistMask * bodySide;
  });

  const gunCut = maskCutout((u, v) => {
    const bottomMask = smoothstep(cfg.gunMaxV + 0.025, cfg.gunMaxV - 0.03, v);
    const sx = cfg.xSplit(v);
    const feather = v < 0.44 ? 0.016 : 0.042;
    const gunSide = smoothstep(sx - feather, sx + feather, u);
    const extra = cfg.gunExtraMask ? cfg.gunExtraMask(u, v) : 1;
    return bottomMask * gunSide * extra;
  });

  // Exact alignment to HeroRig's 180×180 canonical bone hierarchy:
  //   root = hero_<skin> anchor (0.5, 0.56) -> pixel (90.0, 100.8) in 180×180 space
  //   legs bone = root + (0, +14)           -> pixel (90.0, 114.8)
  //   torso bone = root + (0, 0)            -> pixel (90.0, 100.8)
  //   gun bone = torso + (+22, -16)         -> pixel (112.0, 84.8)
  const srcXFor180 = (px180: number) => cutout.w * 0.5 + (px180 - 90) / scale;
  const srcYFor180 = (py180: number) => cutout.h * 0.5 + (py180 - 90) / scale;

  return [
    {
      name: `${heroName}_legs`,
      w: 128,
      h: 80,
      image: renderAnchoredHeroPart(
        legsCut,
        128,
        80,
        scale,
        srcXFor180(90.0),
        srcYFor180(114.8),
        128 * 0.5,
        80 * 0.15,
      ),
      anchor: { x: 0.5, y: 0.15 },
    },
    {
      name: `${heroName}_upper`,
      w: 136,
      h: 124,
      image: renderAnchoredHeroPart(
        upperCut,
        136,
        124,
        scale,
        srcXFor180(90.0),
        srcYFor180(100.8),
        136 * 0.5,
        124 * 0.7,
      ),
      anchor: { x: 0.5, y: 0.7 },
    },
    {
      name: `${heroName}_gun`,
      w: 96,
      h: 132,
      image: renderAnchoredHeroPart(
        gunCut,
        96,
        132,
        scale,
        srcXFor180(112.0),
        srcYFor180(84.8),
        96 * 0.42,
        132 * 0.68,
      ),
      anchor: { x: 0.42, y: 0.68 },
    },
  ];
}

// ============================================================================
// High-Quality Supersampled Bilinear Resampling & Procedural Motion Frames
// ============================================================================

function sampleBilinearPremul(
  src: RgbaImage,
  sx: number,
  sy: number,
  outRgba: [number, number, number, number],
): void {
  if (sx < -0.5 || sy < -0.5 || sx > src.w - 0.5 || sy > src.h - 0.5) {
    outRgba[0] = 0;
    outRgba[1] = 0;
    outRgba[2] = 0;
    outRgba[3] = 0;
    return;
  }
  const cx = Math.max(0, Math.min(src.w - 1, sx));
  const cy = Math.max(0, Math.min(src.h - 1, sy));
  const x0 = Math.floor(cx);
  const y0 = Math.floor(cy);
  const x1 = Math.min(src.w - 1, x0 + 1);
  const y1 = Math.min(src.h - 1, y0 + 1);
  const fx = cx - x0;
  const fy = cy - y0;

  const w00 = (1 - fx) * (1 - fy);
  const w10 = fx * (1 - fy);
  const w01 = (1 - fx) * fy;
  const w11 = fx * fy;

  const d = src.data;
  const i00 = (y0 * src.w + x0) * 4;
  const i10 = (y0 * src.w + x1) * 4;
  const i01 = (y1 * src.w + x0) * 4;
  const i11 = (y1 * src.w + x1) * 4;

  const a00 = d[i00 + 3]! / 255;
  const a10 = d[i10 + 3]! / 255;
  const a01 = d[i01 + 3]! / 255;
  const a11 = d[i11 + 3]! / 255;

  const a = a00 * w00 + a10 * w10 + a01 * w01 + a11 * w11;
  if (a <= 1e-4) {
    outRgba[0] = 0;
    outRgba[1] = 0;
    outRgba[2] = 0;
    outRgba[3] = 0;
    return;
  }
  const pr = d[i00]! * a00 * w00 + d[i10]! * a10 * w10 + d[i01]! * a01 * w01 + d[i11]! * a11 * w11;
  const pg =
    d[i00 + 1]! * a00 * w00 +
    d[i10 + 1]! * a10 * w10 +
    d[i01 + 1]! * a01 * w01 +
    d[i11 + 1]! * a11 * w11;
  const pb =
    d[i00 + 2]! * a00 * w00 +
    d[i10 + 2]! * a10 * w10 +
    d[i01 + 2]! * a01 * w01 +
    d[i11 + 2]! * a11 * w11;

  outRgba[0] = pr / a;
  outRgba[1] = pg / a;
  outRgba[2] = pb / a;
  outRgba[3] = a * 255;
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = Math.max(0, Math.min(1, (x - edge0) / (edge1 - edge0)));
  return t * t * (3 - 2 * t);
}

interface WarpParams {
  tiltDeg?: number;
  scaleX?: number;
  scaleY?: number;
  bobY?: number;
  pivotY?: number;
  strideShear?: number;
  wingFlap?: number;
  wingSpan?: number;
  warmPulse?: number;
  droneRotorPhase?: number;
  fitScale?: number;
}

function renderWarpedSprite(
  src: RgbaImage,
  outW: number,
  outH: number,
  params: WarpParams = {},
): RgbaImage {
  const out = new Uint8Array(outW * outH * 4);
  const fitMargin = params.fitScale ?? 0.88;
  const baseScale = Math.min((outW * fitMargin) / src.w, (outH * fitMargin) / src.h);

  const tiltRad = ((params.tiltDeg ?? 0) * Math.PI) / 180;
  const cosA = Math.cos(-tiltRad);
  const sinA = Math.sin(-tiltRad);
  const sxFactor = params.scaleX ?? 1;
  const syFactor = params.scaleY ?? 1;
  const bobPx = (params.bobY ?? 0) * outH;
  const pivotY = params.pivotY ?? 0.82;
  const strideShear = params.strideShear ?? 0;
  const wingFlap = params.wingFlap ?? 0;
  const wingSpan = params.wingSpan ?? 1;
  const warmPulse = params.warmPulse ?? 0;
  const droneRotorPhase = params.droneRotorPhase;

  const dstPivotX = outW * 0.5;
  const dstPivotY = outH * pivotY + bobPx;
  const srcPivotX = src.w * 0.5;
  const srcPivotY = src.h * pivotY;

  // 2×2 supersampling for crisp, alias-free downscaling
  const offsets = [-0.25, 0.25];
  const sample: [number, number, number, number] = [0, 0, 0, 0];

  for (let y = 0; y < outH; y++) {
    for (let x = 0; x < outW; x++) {
      let accR = 0;
      let accG = 0;
      let accB = 0;
      let accA = 0;

      for (let oy = 0; oy < 2; oy++) {
        for (let ox = 0; ox < 2; ox++) {
          const px = x + 0.5 + offsets[ox]!;
          const py = y + 0.5 + offsets[oy]!;

          let dx = (px - dstPivotX) / baseScale;
          let dy = (py - dstPivotY) / baseScale;

          // Inverse non-uniform squash/stretch
          dx /= sxFactor;
          dy /= syFactor;

          // Inverse torso tilt around pivot
          let rx = dx * cosA - dy * sinA;
          let ry = dx * sinA + dy * cosA;

          // Subtle lower-body alternating gait shear
          if (strideShear !== 0) {
            const normY = (ry + srcPivotY) / src.h;
            const legFactor = smoothstep(0.58, 0.96, normY);
            rx -= strideShear * legFactor * src.w * (normY > 0.78 ? 1 : 0.6);
          }

          // Wingbeat deformation for winged enemies (smoothly affects outer wings only)
          if (wingFlap !== 0) {
            const normX = Math.abs(rx) / (src.w * 0.5);
            const wingW = smoothstep(0.2, 0.55, normX);
            if (wingW > 0) {
              rx /= 1 + (wingSpan - 1) * wingW;
              ry -= wingFlap * wingW * src.h * normX;
            }
          }

          const srcX = srcPivotX + rx;
          const srcY = srcPivotY + ry;
          sampleBilinearPremul(src, srcX, srcY, sample);
          const a = sample[3] / 255;
          accR += sample[0] * a;
          accG += sample[1] * a;
          accB += sample[2] * a;
          accA += a;
        }
      }

      const avgA = accA * 0.25;
      const o = (y * outW + x) * 4;
      if (avgA <= 0.01) {
        out[o] = 0;
        out[o + 1] = 0;
        out[o + 2] = 0;
        out[o + 3] = 0;
        continue;
      }

      let r = accR / accA;
      let g = accG / accA;
      let b = accB / accA;

      // Volatile core glow pulse (enhances warm orange/yellow glowing regions)
      if (warmPulse > 0) {
        if (r > 155 && r > b * 1.35 && g > 55) {
          const heat = Math.min(1, (r - b) / 160);
          r = Math.min(255, r + 52 * warmPulse * heat);
          g = Math.min(255, g + 68 * warmPulse * heat);
          b = Math.min(255, b + 36 * warmPulse * heat);
        }
      }

      // Drone rotor spinning highlight shimmer across the 4 corner rotor discs
      if (droneRotorPhase !== undefined) {
        const nx = (x + 0.5) / outW - 0.5;
        const ny = (y + 0.5) / outH - 0.5;
        if (Math.abs(nx) > 0.14 && Math.abs(ny) > 0.1) {
          const cx = nx < 0 ? -0.3 : 0.3;
          const cy = ny < 0 ? -0.25 : 0.25;
          const rdx = nx - cx;
          const rdy = ny - cy;
          const rDist = Math.hypot(rdx, rdy);
          if (rDist < 0.22 && b > r * 0.92 && g > 120) {
            const ang = Math.atan2(rdy, rdx) + droneRotorPhase;
            const blade = Math.pow(Math.max(0, Math.cos(ang * 2)), 4);
            r = Math.min(255, r + 48 * blade);
            g = Math.min(255, g + 72 * blade);
            b = Math.min(255, b + 85 * blade);
          }
        }
      }

      out[o] = clampByte(r);
      out[o + 1] = clampByte(g);
      out[o + 2] = clampByte(b);
      out[o + 3] = clampByte(avgA * 255);
    }
  }
  return { w: outW, h: outH, data: out };
}

function resizeExactStretch(src: RgbaImage, outW: number, outH: number): RgbaImage {
  const out = new Uint8Array(outW * outH * 4);
  const sample: [number, number, number, number] = [0, 0, 0, 0];
  const offsets = [-0.25, 0.25];
  for (let y = 0; y < outH; y++) {
    for (let x = 0; x < outW; x++) {
      let accR = 0;
      let accG = 0;
      let accB = 0;
      let accA = 0;
      for (let oy = 0; oy < 2; oy++) {
        for (let ox = 0; ox < 2; ox++) {
          const sx = ((x + 0.5 + offsets[ox]!) / outW) * src.w - 0.5;
          const sy = ((y + 0.5 + offsets[oy]!) / outH) * src.h - 0.5;
          sampleBilinearPremul(src, sx, sy, sample);
          const a = sample[3] / 255;
          accR += sample[0] * a;
          accG += sample[1] * a;
          accB += sample[2] * a;
          accA += a;
        }
      }
      const o = (y * outW + x) * 4;
      const avgA = accA * 0.25;
      if (avgA <= 0.01) {
        out[o + 3] = 0;
      } else {
        out[o] = clampByte(accR / accA);
        out[o + 1] = clampByte(accG / accA);
        out[o + 2] = clampByte(accB / accA);
        out[o + 3] = clampByte(avgA * 255);
      }
    }
  }
  return { w: outW, h: outH, data: out };
}

function compositeOverlayMasked(base: RgbaImage, overlay: RgbaImage): RgbaImage {
  const out = new Uint8Array(base.data);
  const len = base.w * base.h;
  for (let i = 0; i < len; i++) {
    const o = i * 4;
    const baseA = out[o + 3]! / 255;
    if (baseA <= 0.05) continue;
    const ovA = (overlay.data[o + 3]! / 255) * baseA;
    if (ovA <= 0.005) continue;
    const inv = 1 - ovA;
    out[o] = clampByte(out[o]! * inv + overlay.data[o]! * ovA);
    out[o + 1] = clampByte(out[o + 1]! * inv + overlay.data[o + 1]! * ovA);
    out[o + 2] = clampByte(out[o + 2]! * inv + overlay.data[o + 2]! * ovA);
  }
  return { w: base.w, h: base.h, data: out };
}

// ============================================================================
// Animation Archetype Frame Builders
// ============================================================================

type AnimArchetype = 'walker' | 'heavy' | 'runner' | 'flyer' | 'bomber' | 'boss_heavy' | 'boss_flyer' | 'boss_melt';

function generate4AnimFrames(
  name: string,
  cutout: RgbaImage,
  outW: number,
  outH: number,
  archetype: AnimArchetype,
): AtlasEntrySpec[] {
  const configs: WarpParams[] = (() => {
    switch (archetype) {
      case 'walker':
        return [
          { tiltDeg: -4.5, scaleX: 1.03, scaleY: 0.97, bobY: 0.018, strideShear: -0.028 },
          { tiltDeg: 0.6, scaleX: 0.97, scaleY: 1.035, bobY: -0.022, strideShear: 0.006 },
          { tiltDeg: 4.5, scaleX: 1.03, scaleY: 0.97, bobY: 0.018, strideShear: 0.028 },
          { tiltDeg: -0.6, scaleX: 0.98, scaleY: 1.025, bobY: -0.016, strideShear: -0.006 },
        ];
      case 'heavy':
        return [
          { tiltDeg: -3.2, scaleX: 1.035, scaleY: 0.965, bobY: 0.02, strideShear: -0.02 },
          { tiltDeg: 0, scaleX: 0.975, scaleY: 1.03, bobY: -0.018, strideShear: 0 },
          { tiltDeg: 3.2, scaleX: 1.035, scaleY: 0.965, bobY: 0.02, strideShear: 0.02 },
          { tiltDeg: 0, scaleX: 0.985, scaleY: 1.02, bobY: -0.014, strideShear: 0 },
        ];
      case 'runner':
        return [
          { tiltDeg: -4.8, scaleX: 1.07, scaleY: 0.92, bobY: 0.028, pivotY: 0.72 },
          { tiltDeg: 2.8, scaleX: 0.94, scaleY: 1.075, bobY: -0.048, pivotY: 0.72 },
          { tiltDeg: 4.5, scaleX: 0.96, scaleY: 1.04, bobY: -0.032, pivotY: 0.72 },
          { tiltDeg: -2.2, scaleX: 1.05, scaleY: 0.94, bobY: 0.018, pivotY: 0.72 },
        ];
      case 'flyer':
        return [
          { tiltDeg: -2.0, bobY: 0.028, pivotY: 0.55, wingFlap: -0.17, wingSpan: 0.93 },
          { tiltDeg: 0, bobY: -0.005, pivotY: 0.55, wingFlap: -0.02, wingSpan: 1.03 },
          { tiltDeg: 2.0, bobY: -0.036, pivotY: 0.55, wingFlap: 0.18, wingSpan: 1.04 },
          { tiltDeg: 0, bobY: 0.006, pivotY: 0.55, wingFlap: 0.04, wingSpan: 0.96 },
        ];
      case 'bomber':
        return [
          { tiltDeg: -4.2, scaleX: 1.03, scaleY: 0.97, bobY: 0.018, warmPulse: 0.05 },
          { tiltDeg: 1.0, scaleX: 0.97, scaleY: 1.035, bobY: -0.02, warmPulse: 0.55 },
          { tiltDeg: 4.2, scaleX: 1.04, scaleY: 0.965, bobY: 0.016, warmPulse: 1.0 },
          { tiltDeg: -1.0, scaleX: 0.98, scaleY: 1.025, bobY: -0.014, warmPulse: 0.42 },
        ];
      case 'boss_heavy':
        return [
          { tiltDeg: -2.8, scaleX: 1.03, scaleY: 0.97, bobY: 0.018, fitScale: 0.9 },
          { tiltDeg: 0.4, scaleX: 0.98, scaleY: 1.025, bobY: -0.018, fitScale: 0.9 },
          { tiltDeg: 2.8, scaleX: 1.03, scaleY: 0.97, bobY: 0.018, fitScale: 0.9 },
          { tiltDeg: -0.4, scaleX: 0.985, scaleY: 1.018, bobY: -0.012, fitScale: 0.9 },
        ];
      case 'boss_flyer':
        return [
          { tiltDeg: -2.2, bobY: 0.025, pivotY: 0.54, wingFlap: -0.15, wingSpan: 0.94, fitScale: 0.9 },
          { tiltDeg: 0, bobY: -0.005, pivotY: 0.54, wingFlap: -0.02, wingSpan: 1.02, fitScale: 0.9 },
          { tiltDeg: 2.2, bobY: -0.032, pivotY: 0.54, wingFlap: 0.16, wingSpan: 1.04, fitScale: 0.9 },
          { tiltDeg: 0, bobY: 0.006, pivotY: 0.54, wingFlap: 0.04, wingSpan: 0.97, fitScale: 0.9 },
        ];
      case 'boss_melt':
        return [
          { tiltDeg: -2.6, scaleX: 1.028, scaleY: 0.972, bobY: 0.016, warmPulse: 0.1, fitScale: 0.9 },
          { tiltDeg: 0.5, scaleX: 0.98, scaleY: 1.026, bobY: -0.016, warmPulse: 0.6, fitScale: 0.9 },
          { tiltDeg: 2.6, scaleX: 1.035, scaleY: 0.968, bobY: 0.015, warmPulse: 1.0, fitScale: 0.9 },
          { tiltDeg: -0.5, scaleX: 0.985, scaleY: 1.02, bobY: -0.012, warmPulse: 0.45, fitScale: 0.9 },
        ];
    }
  })();

  return configs.map((cfg, i) => ({
    name: `${name}_${i}`,
    w: outW,
    h: outH,
    image: renderWarpedSprite(cutout, outW, outH, cfg),
  }));
}

// ============================================================================
// Pixel-Level Volumetric Light-Painting Engine (2D FBM / Fluid Vortex / Fractal)
// ============================================================================

type Rgb = readonly [number, number, number];

class HdrCanvas {
  readonly w: number;
  readonly h: number;
  // Base premultiplied color + opacity (for opaque/smoky/dark depth layers)
  readonly baseR: Float32Array;
  readonly baseG: Float32Array;
  readonly baseB: Float32Array;
  readonly baseA: Float32Array;
  // Linear HDR emissive light accumulation (for glowing plasma/fire/arcs/sparks)
  readonly emitR: Float32Array;
  readonly emitG: Float32Array;
  readonly emitB: Float32Array;

  constructor(w: number, h: number) {
    this.w = w;
    this.h = h;
    const n = w * h;
    this.baseR = new Float32Array(n);
    this.baseG = new Float32Array(n);
    this.baseB = new Float32Array(n);
    this.baseA = new Float32Array(n);
    this.emitR = new Float32Array(n);
    this.emitG = new Float32Array(n);
    this.emitB = new Float32Array(n);
  }

  /** Standard Porter-Duff "over" onto the dark/opaque base layer */
  overBase(x: number, y: number, r: number, g: number, b: number, a: number): void {
    if (a <= 0 || x < 0 || y < 0 || x >= this.w || y >= this.h) return;
    const ca = a > 1 ? 1 : a;
    const i = y * this.w + x;
    const inv = 1 - ca;
    this.baseR[i] = r * ca + this.baseR[i]! * inv;
    this.baseG[i] = g * ca + this.baseG[i]! * inv;
    this.baseB[i] = b * ca + this.baseB[i]! * inv;
    this.baseA[i] = ca + this.baseA[i]! * inv;
  }

  /** Accumulate linear radiant light energy */
  addLight(x: number, y: number, r: number, g: number, b: number, intensity = 1): void {
    if (intensity <= 0 || x < 0 || y < 0 || x >= this.w || y >= this.h) return;
    const i = y * this.w + x;
    this.emitR[i] = this.emitR[i]! + r * intensity;
    this.emitG[i] = this.emitG[i]! + g * intensity;
    this.emitB[i] = this.emitB[i]! + b * intensity;
  }

  /** Soft radial HDR glow splat */
  splatGlow(
    cx: number,
    cy: number,
    radius: number,
    col: Rgb,
    intensity: number,
    falloffPow = 2.2,
  ): void {
    if (radius <= 0.5 || intensity <= 0) return;
    const x0 = Math.max(0, Math.floor(cx - radius));
    const x1 = Math.min(this.w - 1, Math.ceil(cx + radius));
    const y0 = Math.max(0, Math.floor(cy - radius));
    const y1 = Math.min(this.h - 1, Math.ceil(cy + radius));
    const invR = 1 / radius;
    for (let y = y0; y <= y1; y++) {
      const dy = (y + 0.5 - cy) * invR;
      const dy2 = dy * dy;
      for (let x = x0; x <= x1; x++) {
        const dx = (x + 0.5 - cx) * invR;
        const d2 = dx * dx + dy2;
        if (d2 >= 1) continue;
        const w = Math.pow(1 - Math.sqrt(d2), falloffPow) * intensity;
        const i = y * this.w + x;
        this.emitR[i] = this.emitR[i]! + col[0] * w;
        this.emitG[i] = this.emitG[i]! + col[1] * w;
        this.emitB[i] = this.emitB[i]! + col[2] * w;
      }
    }
  }

  /** Crisp 4-point optical star sparkle */
  splatStarGlint(
    cx: number,
    cy: number,
    size: number,
    col: Rgb,
    intensity: number,
    angle = 0,
  ): void {
    const x0 = Math.max(0, Math.floor(cx - size));
    const x1 = Math.min(this.w - 1, Math.ceil(cx + size));
    const y0 = Math.max(0, Math.floor(cy - size));
    const y1 = Math.min(this.h - 1, Math.ceil(cy + size));
    const ca = Math.cos(-angle);
    const sa = Math.sin(-angle);
    for (let y = y0; y <= y1; y++) {
      const dy = y + 0.5 - cy;
      for (let x = x0; x <= x1; x++) {
        const dx = x + 0.5 - cx;
        const rx = Math.abs(dx * ca - dy * sa);
        const ry = Math.abs(dx * sa + dy * ca);
        const dist = Math.hypot(dx, dy);
        if (dist > size) continue;
        const env = Math.pow(Math.max(0, 1 - dist / size), 1.6);
        const rayH = Math.exp(-ry * 1.15) * Math.exp(-(rx / (size * 0.42)));
        const rayV = Math.exp(-rx * 1.15) * Math.exp(-(ry / (size * 0.42)));
        const core = Math.exp(-(dist * dist) / (size * size * 0.045));
        const val = (rayH + rayV + core * 1.35) * env * intensity;
        if (val > 0.002) {
          const i = y * this.w + x;
          this.emitR[i] = this.emitR[i]! + col[0] * val;
          this.emitG[i] = this.emitG[i]! + col[1] * val;
          this.emitB[i] = this.emitB[i]! + col[2] * val;
        }
      }
    }
  }

  /** Exact SDF glowing tapered segment (for fractal arcs, razor streaks, crystal ridges) */
  drawGlowSegment(
    x1: number,
    y1: number,
    x2: number,
    y2: number,
    coreRadius: number,
    glowRadius: number,
    coreCol: Rgb,
    glowCol: Rgb,
    intensity: number,
    taperEnd = 1.0,
    noiseSeed = 0,
  ): void {
    const pad = Math.ceil(glowRadius * 2.8 + 2);
    const minX = Math.max(0, Math.floor(Math.min(x1, x2) - pad));
    const maxX = Math.min(this.w - 1, Math.ceil(Math.max(x1, x2) + pad));
    const minY = Math.max(0, Math.floor(Math.min(y1, y2) - pad));
    const maxY = Math.min(this.h - 1, Math.ceil(Math.max(y1, y2) + pad));
    const vx = x2 - x1;
    const vy = y2 - y1;
    const lenSq = Math.max(1e-4, vx * vx + vy * vy);

    for (let y = minY; y <= maxY; y++) {
      const py = y + 0.5;
      for (let x = minX; x <= maxX; x++) {
        const px = x + 0.5;
        let t = ((px - x1) * vx + (py - y1) * vy) / lenSq;
        if (t < 0) t = 0;
        else if (t > 1) t = 1;
        const projX = x1 + vx * t;
        const projY = y1 + vy * t;
        const d = Math.hypot(px - projX, py - projY);
        const taper = 1 + (taperEnd - 1) * t;
        const cr = Math.max(0.45, coreRadius * taper);
        const gr = Math.max(1.2, glowRadius * taper);
        if (d > gr * 2.9) continue;

        const coreVal = Math.exp(-(d * d) / (2 * cr * cr));
        let glowVal = Math.exp(-(d * d) / (2 * gr * gr));
        if (noiseSeed !== 0 && glowVal > 0.01) {
          const crackle = 0.72 + 0.56 * noise2D(px * 0.14, py * 0.14, noiseSeed);
          glowVal *= crackle;
        }
        const i = y * this.w + x;
        const ci = coreVal * intensity * 1.45;
        const gi = glowVal * intensity * 0.58;
        this.emitR[i] = this.emitR[i]! + coreCol[0] * ci + glowCol[0] * gi;
        this.emitG[i] = this.emitG[i]! + coreCol[1] * ci + glowCol[1] * gi;
        this.emitB[i] = this.emitB[i]! + coreCol[2] * ci + glowCol[2] * gi;
      }
    }
  }

  /** Export to straight RGBA8888 with filmic white-hot highlight rolloff & zero dark fringes */
  toRgbaImage(hotBoostScale = 0.3): RgbaImage {
    const out = new Uint8Array(this.w * this.h * 4);
    const n = this.w * this.h;
    for (let i = 0; i < n; i++) {
      const er = this.emitR[i]!;
      const eg = this.emitG[i]!;
      const eb = this.emitB[i]!;
      const peak = er > eg ? (er > eb ? er : eb) : eg > eb ? eg : eb;
      const hot = peak > 1.05 ? (peak - 1.05) * hotBoostScale : 0;

      const tr = er > 1e-4 || hot > 0 ? 1 - Math.exp(-(er + hot)) : 0;
      const tg = eg > 1e-4 || hot > 0 ? 1 - Math.exp(-(eg + hot)) : 0;
      const tb = eb > 1e-4 || hot > 0 ? 1 - Math.exp(-(eb + hot)) : 0;
      const tMax = tr > tg ? (tr > tb ? tr : tb) : tg > tb ? tg : tb;

      const pa = this.baseA[i]!;
      const pr = Math.min(1, this.baseR[i]! + tr);
      const pg = Math.min(1, this.baseG[i]! + tg);
      const pb = Math.min(1, this.baseB[i]! + tb);

      const alpha = Math.min(1, Math.max(pa, tMax));
      const o = i * 4;
      if (alpha <= 0.004) {
        out[o] = 0;
        out[o + 1] = 0;
        out[o + 2] = 0;
        out[o + 3] = 0;
      } else {
        out[o] = clampByte((pr / alpha) * 255);
        out[o + 1] = clampByte((pg / alpha) * 255);
        out[o + 2] = clampByte((pb / alpha) * 255);
        out[o + 3] = clampByte(alpha * 255);
      }
    }
    return { w: this.w, h: this.h, data: out };
  }
}

// Deterministic seeded PRNG (xorshift32)
function makeRng(seed: number): () => number {
  let s = seed >>> 0 || 1;
  return () => {
    s ^= s << 13;
    s ^= s >>> 17;
    s ^= s << 5;
    s >>>= 0;
    return (s & 0xffffff) / 0x1000000;
  };
}

function hash2D(ix: number, iy: number, seed: number): number {
  let h = Math.imul(ix, 374761393) + Math.imul(iy, 668265263) + Math.imul(seed, 1442695041);
  h = (h ^ (h >>> 13)) >>> 0;
  h = Math.imul(h, 1274126177) >>> 0;
  return ((h ^ (h >>> 16)) >>> 0) / 4294967295;
}

function noise2D(x: number, y: number, seed: number): number {
  const ix = Math.floor(x);
  const iy = Math.floor(y);
  const fx = x - ix;
  const fy = y - iy;
  const ux = fx * fx * fx * (fx * (fx * 6 - 15) + 10);
  const uy = fy * fy * fy * (fy * (fy * 6 - 15) + 10);
  const n00 = hash2D(ix, iy, seed);
  const n10 = hash2D(ix + 1, iy, seed);
  const n01 = hash2D(ix, iy + 1, seed);
  const n11 = hash2D(ix + 1, iy + 1, seed);
  const nx0 = n00 + (n10 - n00) * ux;
  const nx1 = n01 + (n11 - n01) * ux;
  return nx0 + (nx1 - nx0) * uy;
}

function fbm2D(x: number, y: number, seed: number, octaves = 4): number {
  let sum = 0;
  let amp = 0.5;
  let freq = 1;
  let norm = 0;
  for (let o = 0; o < octaves; o++) {
    sum += amp * noise2D(x * freq, y * freq, seed + o * 1013);
    norm += amp;
    freq *= 2.04;
    amp *= 0.52;
  }
  return sum / norm;
}

function ridgedFbm2D(x: number, y: number, seed: number, octaves = 4): number {
  let sum = 0;
  let amp = 0.52;
  let freq = 1;
  let norm = 0;
  for (let o = 0; o < octaves; o++) {
    const n = noise2D(x * freq, y * freq, seed + o * 1619);
    const ridge = 1 - Math.abs(n * 2 - 1);
    sum += amp * ridge * ridge;
    norm += amp;
    freq *= 2.08;
    amp *= 0.5;
  }
  return sum / norm;
}

function warpedFbm2D(x: number, y: number, seed: number, warp = 1.15, octaves = 4): number {
  const qx = fbm2D(x + 1.7, y + 9.2, seed + 17, 3) - 0.5;
  const qy = fbm2D(x + 8.3, y + 2.8, seed + 53, 3) - 0.5;
  return fbm2D(x + qx * warp * 2, y + qy * warp * 2, seed + 97, octaves);
}

function lerpRgb(a: Rgb, b: Rgb, t: number): Rgb {
  const c = t <= 0 ? 0 : t >= 1 ? 1 : t;
  return [a[0] + (b[0] - a[0]) * c, a[1] + (b[1] - a[1]) * c, a[2] + (b[2] - a[2]) * c];
}

function evalColorRamp(stops: ReadonlyArray<{ t: number; c: Rgb }>, t: number): Rgb {
  if (t <= stops[0]!.t) return stops[0]!.c;
  for (let i = 1; i < stops.length; i++) {
    const prev = stops[i - 1]!;
    const cur = stops[i]!;
    if (t <= cur.t) {
      const f = (t - prev.t) / Math.max(1e-5, cur.t - prev.t);
      return lerpRgb(prev.c, cur.c, f);
    }
  }
  return stops[stops.length - 1]!.c;
}

function distToSegment(
  px: number,
  py: number,
  x1: number,
  y1: number,
  x2: number,
  y2: number,
): { dist: number; t: number } {
  const vx = x2 - x1;
  const vy = y2 - y1;
  const lenSq = Math.max(1e-5, vx * vx + vy * vy);
  let t = ((px - x1) * vx + (py - y1) * vy) / lenSq;
  if (t < 0) t = 0;
  else if (t > 1) t = 1;
  return { dist: Math.hypot(px - (x1 + vx * t), py - (y1 + vy * t)), t };
}

/** Recursive midpoint-displacement fractal lightning polyline */
function generateFractalPolyline(
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  depth: number,
  roughness: number,
  rng: () => number,
): Array<{ x: number; y: number }> {
  let pts: Array<{ x: number; y: number }> = [
    { x: x1, y: y1 },
    { x: x2, y: y2 },
  ];
  let disp = roughness;
  for (let d = 0; d < depth; d++) {
    const next: Array<{ x: number; y: number }> = [pts[0]!];
    for (let i = 0; i < pts.length - 1; i++) {
      const a = pts[i]!;
      const b = pts[i + 1]!;
      const dx = b.x - a.x;
      const dy = b.y - a.y;
      const len = Math.hypot(dx, dy);
      const nx = len > 1e-4 ? -dy / len : 0;
      const ny = len > 1e-4 ? dx / len : 1;
      const offset = (rng() * 2 - 1) * disp * len;
      next.push({ x: (a.x + b.x) * 0.5 + nx * offset, y: (a.y + b.y) * 0.5 + ny * offset });
      next.push(b);
    }
    pts = next;
    disp *= 0.62;
  }
  return pts;
}

// ----------------------------------------------------------------------------
// 1. Volumetric Fluid Vortex Tornadoes (Multi-arm log spiral + warped FBM + eye)
// ----------------------------------------------------------------------------
function renderFluidVortex(
  size: number,
  seed: number,
  palette: {
    smoke: Rgb;
    outer: Rgb;
    mid: Rgb;
    bright: Rgb;
    core: Rgb;
    particle: Rgb;
    arms: number;
    twist: number;
    iceSparkle?: boolean;
  },
): RgbaImage {
  const c = new HdrCanvas(size, size);
  const half = size * 0.5;
  const rng = makeRng(seed * 7919 + 31);

  for (let y = 0; y < size; y++) {
    const ny = (y + 0.5 - half) / half;
    for (let x = 0; x < size; x++) {
      const nx = (x + 0.5 - half) / half;
      const r = Math.hypot(nx, ny);
      if (r >= 0.99) continue;

      const theta = Math.atan2(ny, nx);
      const logR = Math.log(Math.max(0.055, r));

      // Swirl coordinates into rotating domain for organic fluid advection
      const swirlAngle = theta + palette.twist * logR;
      const sx = Math.cos(swirlAngle) * r * 3.4;
      const sy = Math.sin(swirlAngle) * r * 3.4;

      const turb = warpedFbm2D(sx + 2.1, sy - 1.4, seed + 11, 0.95, 4);
      const fine = ridgedFbm2D(sx * 1.55 - 3.2, sy * 1.55 + 1.8, seed + 41, 3);

      // Multi-arm spiral density ribbons
      const armPhase = palette.arms * swirlAngle + (turb - 0.5) * 3.2;
      const broadArm = Math.pow(0.5 + 0.5 * Math.cos(armPhase), 1.45);
      const razorArm = Math.pow(
        0.5 + 0.5 * Math.cos(palette.arms * (theta + (palette.twist + 1.35) * logR) + (fine - 0.5) * 2.2),
        4.6,
      );

      // Radial silhouette envelope (smooth feather to 0 at edge, hollow-bright eye at center)
      const outerFade = smoothstep(0.97, 0.34, r);
      const edgeNoiseFade = smoothstep(0.96, 0.52, r + (turb - 0.5) * 0.22);
      const innerClear = 0.35 + 0.65 * smoothstep(0.04, 0.26, r);

      const cloudDensity =
        (broadArm * 0.68 + turb * 0.48 + fine * 0.28) * outerFade * edgeNoiseFade * innerClear;

      // Subtle dark/saturated turbulent backing so vortex pops on bright & dark terrain alike
      if (cloudDensity > 0.04) {
        const backAlpha = Math.min(0.66, cloudDensity * 0.72 * smoothstep(0.95, 0.22, r));
        c.overBase(x, y, palette.smoke[0], palette.smoke[1], palette.smoke[2], backAlpha);
      }

      // Luminous fluid body color ramp
      const heat = Math.min(1, cloudDensity * 0.78 + razorArm * 0.45 * outerFade + (1 - r) * 0.28);
      const col = evalColorRamp(
        [
          { t: 0.0, c: palette.outer },
          { t: 0.38, c: palette.mid },
          { t: 0.74, c: palette.bright },
          { t: 1.0, c: palette.core },
        ],
        heat,
      );
      const bodyLight =
        (cloudDensity * 0.92 + razorArm * 0.85 * outerFade * smoothstep(0.08, 0.25, r)) *
        smoothstep(0.98, 0.55, r);
      c.addLight(x, y, col[0], col[1], col[2], bodyLight * 1.15);

      // White-hot incandescent vortex eye ring + pinpoint center glow
      const eyeRing = Math.exp(-Math.pow((r - 0.145) / 0.072, 2)) * (0.75 + 0.45 * fine);
      const eyeCore = Math.exp(-Math.pow(r / 0.105, 2));
      const eyeEnergy = eyeRing * 1.15 + eyeCore * 1.9;
      if (eyeEnergy > 0.01) {
        const eyeCol = lerpRgb(palette.bright, palette.core, Math.min(1, eyeCore * 1.1 + 0.3));
        c.addLight(x, y, eyeCol[0], eyeCol[1], eyeCol[2], eyeEnergy);
      }
    }
  }

  // Orbiting debris / spark / ice-crystal streaks flying along spiral tangents
  const particleCount = palette.iceSparkle ? 34 : 40;
  for (let i = 0; i < particleCount; i++) {
    const r = 0.24 + rng() * 0.64;
    const ang = rng() * Math.PI * 2;
    const px = half + Math.cos(ang) * r * half;
    const py = half + Math.sin(ang) * r * half;
    const tang = ang + Math.PI * 0.5 + 0.28; // inward/outward spiral tangent
    const len = (3.5 + rng() * 8.5) * (size / 160);
    if (palette.iceSparkle && i % 3 === 0) {
      c.splatStarGlint(px, py, 3.8 + rng() * 5.2, palette.core, 0.95 + rng() * 0.6, ang);
    } else {
      c.drawGlowSegment(
        px - Math.cos(tang) * len * 0.5,
        py - Math.sin(tang) * len * 0.5,
        px + Math.cos(tang) * len * 0.5,
        py + Math.sin(tang) * len * 0.5,
        0.75,
        2.1,
        palette.core,
        palette.particle,
        0.75 + rng() * 0.75,
        0.35,
      );
    }
  }

  return c.toRgbaImage(0.32);
}

// ----------------------------------------------------------------------------
// 2. High-Energy Plasma Fireball Explosion (FBM billowing cloud + platinum core)
// ----------------------------------------------------------------------------
function renderExplosionFireball(size: number, seed: number): RgbaImage {
  const c = new HdrCanvas(size, size);
  const half = size * 0.5;
  const rng = makeRng(seed * 3571);

  for (let y = 0; y < size; y++) {
    const ny = (y + 0.5 - half) / half;
    for (let x = 0; x < size; x++) {
      const nx = (x + 0.5 - half) / half;
      const r = Math.hypot(nx, ny);
      if (r >= 0.99) continue;

      const ang = Math.atan2(ny, nx);
      const billow = warpedFbm2D(nx * 2.8 + 4.1, ny * 2.8 - 2.3, seed + 13, 1.1, 4);
      const ridge = ridgedFbm2D(nx * 3.8 - 1.5, ny * 3.8 + 2.7, seed + 59, 4);
      const radialRay = Math.pow(
        0.5 + 0.5 * Math.cos(ang * 9 + (billow - 0.5) * 3.2),
        2.4,
      );

      // Distorted turbulent radius
      const rWarp = r - (billow - 0.5) * 0.28 - (ridge - 0.5) * 0.14 - radialRay * 0.06;
      const mask = smoothstep(0.95, 0.42, r) * smoothstep(0.88, 0.2, rWarp);

      if (mask > 0.02) {
        // Charred crimson-soot turbulent rim for explosive contrast
        const smokeMask = smoothstep(0.94, 0.35, rWarp) * smoothstep(0.22, 0.65, r) * (0.45 + 0.55 * billow);
        c.overBase(x, y, 0.14, 0.04, 0.02, smokeMask * 0.48);

        // Blackbody plasma thermal energy
        const heat = Math.max(
          0,
          (1 - rWarp * 1.08) * 0.85 + ridge * 0.42 * smoothstep(0.9, 0.15, r) + radialRay * 0.16 * (1 - r),
        );
        const col = evalColorRamp(
          [
            { t: 0.0, c: [0.55, 0.06, 0.02] },
            { t: 0.32, c: [0.95, 0.25, 0.03] },
            { t: 0.62, c: [1.0, 0.62, 0.08] },
            { t: 0.84, c: [1.0, 0.92, 0.45] },
            { t: 1.0, c: [1.0, 0.99, 0.92] },
          ],
          Math.min(1, heat),
        );
        c.addLight(x, y, col[0], col[1], col[2], mask * (0.85 + heat * 1.45));
      }

      // Platinum white-hot detonation core
      const core = Math.exp(-Math.pow(r / 0.23, 2)) * (0.85 + 0.3 * ridge);
      if (core > 0.01) {
        c.addLight(x, y, 1.0, 0.97, 0.86, core * 2.2);
      }
    }
  }

  // Flying radial sparks & molten embers (organic asymmetrical burst, NOT uniform sunburst!)
  for (let i = 0; i < 18; i++) {
    const ang = rng() * Math.PI * 2;
    const r0 = (0.34 + rng() * 0.34) * half;
    const len = (0.06 + rng() * 0.14) * half;
    const x1 = half + Math.cos(ang) * r0;
    const y1 = half + Math.sin(ang) * r0;
    const x2 = half + Math.cos(ang) * Math.min(half * 0.92, r0 + len);
    const y2 = half + Math.sin(ang) * Math.min(half * 0.92, r0 + len);
    c.drawGlowSegment(x1, y1, x2, y2, 0.65, 2.0, [1, 0.96, 0.82], [1, 0.42, 0.04], 0.75 + rng() * 0.65, 0.2);
  }
  for (let i = 0; i < 16; i++) {
    const ang = rng() * Math.PI * 2;
    const rad = (0.45 + rng() * 0.42) * half;
    c.splatGlow(half + Math.cos(ang) * rad, half + Math.sin(ang) * rad, 2.0 + rng() * 2.8, [1, 0.78, 0.24], 0.95 + rng() * 0.65, 2.0);
  }

  return c.toRgbaImage(0.36);
}

// ----------------------------------------------------------------------------
// 3. Ground Fire Zone & Scorched Molten Tire Trail (FBM magma cracks + flames)
// ----------------------------------------------------------------------------
function renderFireZone(size: number, seed: number): RgbaImage {
  const c = new HdrCanvas(size, size);
  const half = size * 0.5;
  const rng = makeRng(seed * 2711);

  for (let y = 0; y < size; y++) {
    const ny = (y + 0.5 - half) / half;
    for (let x = 0; x < size; x++) {
      const nx = (x + 0.5 - half) / half;
      const r = Math.hypot(nx, ny);
      if (r >= 0.99) continue;

      const warped = warpedFbm2D(nx * 3.1 + 1.4, ny * 3.1 + 0.8, seed + 7, 1.05, 4);
      const cracks = ridgedFbm2D(nx * 4.4 - 2.2, ny * 4.4 + 3.1, seed + 31, 4);
      const edgeMask = smoothstep(0.95, 0.32, r + (warped - 0.5) * 0.24);
      if (edgeMask <= 0.01) continue;

      // Dark charred scorch bed beneath the roaring ground fire
      c.overBase(x, y, 0.09, 0.03, 0.015, edgeMask * 0.68);

      // Glowing lava fissures + billowing flame tongues
      const flame = Math.pow(Math.max(0, warped * 0.72 + cracks * 0.55 - 0.22), 1.35) * edgeMask;
      const magmaCrack = Math.pow(cracks, 3.6) * edgeMask;
      const energy = flame * 1.5 + magmaCrack * 1.8 + Math.exp(-(r * r) / 0.28) * 0.45 * warped;
      const col = evalColorRamp(
        [
          { t: 0.0, c: [0.65, 0.08, 0.02] },
          { t: 0.35, c: [0.98, 0.32, 0.04] },
          { t: 0.7, c: [1.0, 0.72, 0.12] },
          { t: 1.0, c: [1.0, 0.97, 0.75] },
        ],
        Math.min(1, energy * 0.72),
      );
      c.addLight(x, y, col[0], col[1], col[2], energy * 1.15);
    }
  }

  for (let i = 0; i < 30; i++) {
    const rad = Math.sqrt(rng()) * half * 0.82;
    const ang = rng() * Math.PI * 2;
    c.splatGlow(
      half + Math.cos(ang) * rad,
      half + Math.sin(ang) * rad,
      2.2 + rng() * 3.4,
      i % 2 === 0 ? [1, 0.92, 0.55] : [1, 0.52, 0.08],
      1.1 + rng() * 0.8,
      2.0,
    );
  }
  return c.toRgbaImage(0.32);
}

function renderScorchedTrail(size: number, seed: number): RgbaImage {
  const c = new HdrCanvas(size, size);
  const half = size * 0.5;
  const rng = makeRng(seed * 4111);

  for (let y = 0; y < size; y++) {
    const ny = (y + 0.5 - half) / half;
    const vFade = smoothstep(0.98, 0.45, Math.abs(ny));
    for (let x = 0; x < size; x++) {
      const nx = (x + 0.5 - half) / half;
      const hFade = smoothstep(0.96, 0.45, Math.abs(nx));
      const rFade = vFade * hFade;
      if (rFade <= 0.005) continue;

      // Dual parallel heavy tire tracks at nx = ±0.34
      const dTrack = Math.min(Math.abs(nx + 0.34), Math.abs(nx - 0.34));
      const warp = fbm2D(nx * 4.5, ny * 4.5, seed + 19, 3) - 0.5;
      const ridge = ridgedFbm2D(nx * 5.2, ny * 6.0, seed + 61, 3);
      const tread = 0.65 + 0.35 * Math.cos(ny * 26 + Math.sign(nx) * 0.6);

      const trackMask = smoothstep(0.32, 0.04, dTrack + warp * 0.14) * rFade;
      const centerScorch = smoothstep(0.75, 0.15, Math.hypot(nx, ny * 0.85) + warp * 0.18) * rFade;

      if (centerScorch > 0.02) {
        c.overBase(x, y, 0.06, 0.04, 0.03, Math.min(0.8, centerScorch * 0.45 + trackMask * 0.58));
      }
      if (trackMask > 0.02) {
        const ember = trackMask * (0.45 + 0.75 * Math.pow(ridge, 2.2)) * tread;
        const col = evalColorRamp(
          [
            { t: 0.0, c: [0.65, 0.12, 0.02] },
            { t: 0.55, c: [0.98, 0.42, 0.05] },
            { t: 1.0, c: [1.0, 0.88, 0.35] },
          ],
          Math.min(1, ember * 1.15),
        );
        c.addLight(x, y, col[0], col[1], col[2], ember * 1.25);
      }
    }
  }

  for (let i = 0; i < 20; i++) {
    const lane = i % 2 === 0 ? -0.34 : 0.34;
    const px = half + (lane + (rng() - 0.5) * 0.22) * half;
    const py = half + (rng() * 1.4 - 0.7) * half;
    c.splatGlow(px, py, 2 + rng() * 3, [1, 0.76, 0.2], 0.95 + rng() * 0.6, 2.0);
  }
  return c.toRgbaImage(0.3);
}

// ----------------------------------------------------------------------------
// 4. Real Midpoint-Displacement Fractal Branching Electric Arcs (256×72)
// ----------------------------------------------------------------------------
function renderFractalArc(w: number, h: number, seed: number): RgbaImage {
  const c = new HdrCanvas(w, h);
  const rng = makeRng(seed * 92821 + 17);
  const midY = h * 0.5;

  // Main bolt: 5 subdivision levels = 32 jagged fractal segments
  const mainPts = generateFractalPolyline(10, midY, w - 10, midY, 5, 0.44, rng);
  // Keep endpoints anchored cleanly & clamp vertical excursion inside frame
  for (let i = 0; i < mainPts.length; i++) {
    const t = i / (mainPts.length - 1);
    const edgeTaper = Math.sin(t * Math.PI);
    mainPts[i]!.y = midY + (mainPts[i]!.y - midY) * (0.18 + 0.82 * edgeTaper);
    mainPts[i]!.y = Math.max(10, Math.min(h - 10, mainPts[i]!.y));
  }

  // Render crisp violet-indigo plasma halo + bright electric cyan sheath + razor white core
  for (let i = 0; i < mainPts.length - 1; i++) {
    const a = mainPts[i]!;
    const b = mainPts[i + 1]!;
    c.drawGlowSegment(a.x, a.y, b.x, b.y, 1.5, 7.2, [0.42, 0.72, 1.0], [0.56, 0.22, 0.98], 0.68, 1.0, seed + 5);
    c.drawGlowSegment(a.x, a.y, b.x, b.y, 0.95, 2.7, [1.0, 1.0, 1.0], [0.28, 0.84, 1.0], 1.95, 1.0, 0);
  }

  // Spawn 3 unmistakable sharp secondary fractal forks (+ 1 fine sub-twig)
  const forkT = [0.22 + rng() * 0.07, 0.47 + rng() * 0.08, 0.72 + rng() * 0.07];
  for (let f = 0; f < forkT.length; f++) {
    const idx = Math.min(mainPts.length - 3, Math.max(3, Math.floor(forkT[f]! * mainPts.length)));
    const root = mainPts[idx]!;
    const dirY = (f % 2 === 0 ? 1 : -1) * (root.y > midY ? -1 : 1);
    const endX = Math.max(18, Math.min(w - 18, root.x + (32 + rng() * 38) * (f === 2 ? -0.75 : 1)));
    const endY = Math.max(7, Math.min(h - 7, root.y + dirY * (20 + rng() * 14)));
    const branchPts = generateFractalPolyline(root.x, root.y, endX, endY, 3, 0.42, rng);
    for (let i = 0; i < branchPts.length - 1; i++) {
      const bt = i / (branchPts.length - 1);
      const fade = 1 - bt * 0.74;
      const a = branchPts[i]!;
      const b = branchPts[i + 1]!;
      c.drawGlowSegment(a.x, a.y, b.x, b.y, 0.85 * fade, 4.2 * fade, [1.0, 1.0, 1.0], [0.44, 0.56, 1.0], 1.35 * fade, 0.72);
    }
    c.splatGlow(root.x, root.y, 6.5, [0.85, 0.96, 1.0], 1.25, 2.0);

    // Fine sub-twig on middle fork
    if (f === 1 && branchPts.length > 4) {
      const subRoot = branchPts[3]!;
      const subEndX = Math.max(16, Math.min(w - 16, subRoot.x + 18 + rng() * 16));
      const subEndY = Math.max(6, Math.min(h - 6, subRoot.y - dirY * (10 + rng() * 8)));
      const twigPts = generateFractalPolyline(subRoot.x, subRoot.y, subEndX, subEndY, 2, 0.36, rng);
      for (let i = 0; i < twigPts.length - 1; i++) {
        const a = twigPts[i]!;
        const b = twigPts[i + 1]!;
        c.drawGlowSegment(a.x, a.y, b.x, b.y, 0.6, 2.5, [1.0, 1.0, 1.0], [0.35, 0.8, 1.0], 0.95, 0.55);
      }
    }
  }

  // Endpoint discharge sparks
  c.splatGlow(11, midY, 7.0, [0.82, 0.95, 1.0], 1.3, 2.0);
  c.splatGlow(w - 11, midY, 7.0, [0.82, 0.95, 1.0], 1.3, 2.0);

  // Smooth horizontal & vertical border feather so stretched arcs NEVER show box edge lines
  for (let y = 0; y < h; y++) {
    const vy = smoothstep(0, 5, y) * smoothstep(h - 1, h - 6, y);
    for (let x = 0; x < w; x++) {
      const vx = smoothstep(0, 9, x) * smoothstep(w - 1, w - 10, x);
      const m = vx * vy;
      if (m < 0.999) {
        const i = y * w + x;
        c.emitR[i] = c.emitR[i]! * m;
        c.emitG[i] = c.emitG[i]! * m;
        c.emitB[i] = c.emitB[i]! * m;
      }
    }
  }

  return c.toRgbaImage(0.38);
}

// ----------------------------------------------------------------------------
// 4B. 4-Frame Sky-Falling Vertical EMP Lightning Pillar (112×320, 4 distinct topologies + decay)
// ----------------------------------------------------------------------------
function renderEmpPillarFrame(w: number, h: number, frameIdx: number): RgbaImage {
  const seeds = [887, 1153, 1499, 1877];
  const seed = seeds[frameIdx % seeds.length]!;
  const c = new HdrCanvas(w, h);
  const rng = makeRng(seed * 7919 + 43 + frameIdx * 317);
  const cx = w * 0.5;
  const impactY = Math.round(h * 0.906); // anchor { x: 0.5, y: 0.91 }

  // Electric current intensity & bolt width envelope across the 4-frame discharge lifecycle
  const intensityScale = [1.14, 1.0, 0.82, 0.58][frameIdx]!;
  const widthScale = [1.12, 0.98, 0.8, 0.6][frameIdx]!;
  const ringExpand = [0.88, 1.0, 1.06, 1.12][frameIdx]!;

  // 1. Subtle vertical ionized ozone shimmer hugging the bolt axis
  for (let y = 0; y < h; y++) {
    const v = (y + 0.5) / impactY;
    const topFade = smoothstep(0.0, 0.08, v);
    const botFade = smoothstep(1.08, 0.9, v);
    const vEnv = topFade * botFade;
    if (vEnv <= 0.002) continue;
    const colW = w * (0.09 + 0.042 * Math.min(1, v)) * widthScale;
    for (let x = 0; x < w; x++) {
      const dx = x + 0.5 - cx;
      const edgeX = smoothstep(w * 0.5, w * 0.28, Math.abs(dx));
      if (edgeX <= 0.002) continue;
      const plasma = 0.65 + 0.7 * ridgedFbm2D(x * 0.1 + 1.3 + frameIdx * 2.1, y * 0.055, seed + 19, 3);
      const sheath = Math.exp(-(dx * dx) / (2 * colW * colW)) * vEnv * plasma * edgeX;
      if (sheath > 0.006) {
        c.addLight(x, y, 0.48, 0.16, 1.0, sheath * 0.3 * intensityScale);
        c.addLight(x, y, 0.18, 0.72, 1.0, sheath * 0.18 * intensityScale);
      }
    }
  }

  // 2. Four distinct macro zigzag lightning trunk geometries
  const macroTemplates: ReadonlyArray<ReadonlyArray<readonly [number, number]>> = [
    [[2, 0.02], [-15, 0.23], [18, 0.44], [-14, 0.66], [9, 0.84], [0, 1.0]],
    [[-3, 0.02], [17, 0.21], [-16, 0.46], [15, 0.68], [-8, 0.85], [0, 1.0]],
    [[5, 0.02], [-11, 0.19], [14, 0.38], [-19, 0.58], [13, 0.78], [0, 1.0]],
    [[-4, 0.02], [12, 0.26], [-13, 0.5], [10, 0.72], [-6, 0.87], [0, 1.0]],
  ];
  const macroPts = macroTemplates[frameIdx % macroTemplates.length]!.map(([dx, fy]) => ({
    x: cx + dx,
    y: fy <= 0.03 ? 6 : Math.round(impactY * fy),
  }));

  const mainPts: Array<{ x: number; y: number }> = [macroPts[0]!];
  for (let s = 0; s < macroPts.length - 1; s++) {
    const seg = generateFractalPolyline(
      macroPts[s]!.x,
      macroPts[s]!.y,
      macroPts[s + 1]!.x,
      macroPts[s + 1]!.y,
      4,
      0.28 + frameIdx * 0.02,
      rng,
    );
    for (let k = 1; k < seg.length; k++) {
      const pt = seg[k]!;
      pt.x = Math.max(16, Math.min(w - 16, pt.x));
      mainPts.push(pt);
    }
  }
  mainPts[mainPts.length - 1]!.x = cx;
  mainPts[mainPts.length - 1]!.y = impactY;

  for (let i = 0; i < mainPts.length - 1; i++) {
    const a = mainPts[i]!;
    const b = mainPts[i + 1]!;
    c.drawGlowSegment(
      a.x,
      a.y,
      b.x,
      b.y,
      2.1 * widthScale,
      9.2 * widthScale,
      [0.58, 0.34, 1.0],
      [0.56, 0.16, 1.0],
      0.78 * intensityScale,
      1.0,
      seed + 7,
    );
    c.drawGlowSegment(
      a.x,
      a.y,
      b.x,
      b.y,
      1.55 * widthScale,
      4.2 * widthScale,
      [0.8, 0.96, 1.0],
      [0.22, 0.8, 1.0],
      1.45 * intensityScale,
      1.0,
      0,
    );
    c.drawGlowSegment(
      a.x,
      a.y,
      b.x,
      b.y,
      1.1 * widthScale,
      2.0 * widthScale,
      [1.0, 1.0, 1.0],
      [0.76, 0.95, 1.0],
      2.65 * intensityScale,
      1.0,
      0,
    );
  }

  // Secondary crackling plasma braid on active frames 0..2
  if (frameIdx <= 2) {
    const sign = frameIdx % 2 === 0 ? -1 : 1;
    const braidPts = generateFractalPolyline(cx + sign * 8, 14, cx - sign * 2, impactY - 6, 5, 0.36, rng);
    for (let i = 0; i < braidPts.length; i++) {
      const t = i / (braidPts.length - 1);
      braidPts[i]!.x = cx + (braidPts[i]!.x - cx) * (0.25 + 0.75 * Math.sin(t * Math.PI));
      braidPts[i]!.x = Math.max(16, Math.min(w - 16, braidPts[i]!.x));
    }
    for (let i = 0; i < braidPts.length - 1; i++) {
      const a = braidPts[i]!;
      const b = braidPts[i + 1]!;
      c.drawGlowSegment(a.x, a.y, b.x, b.y, 0.8 * widthScale, 3.0 * widthScale, [0.96, 0.98, 1.0], [0.46, 0.62, 1.0], 1.15 * intensityScale, 1.0);
    }
  }

  // 3. Unique branching fractal fork layouts per frame
  const branchSets = [
    [
      { frac: 0.22, endX: 10, endY: Math.round(h * 0.4) },
      { frac: 0.45, endX: w - 10, endY: Math.round(h * 0.63) },
      { frac: 0.67, endX: 12, endY: Math.round(h * 0.79) },
    ],
    [
      { frac: 0.2, endX: w - 11, endY: Math.round(h * 0.38) },
      { frac: 0.48, endX: 10, endY: Math.round(h * 0.65) },
      { frac: 0.71, endX: w - 12, endY: Math.round(h * 0.81) },
    ],
    [
      { frac: 0.28, endX: 11, endY: Math.round(h * 0.48) },
      { frac: 0.52, endX: w - 10, endY: Math.round(h * 0.7) },
      { frac: 0.64, endX: 14, endY: Math.round(h * 0.8) },
    ],
    [
      { frac: 0.34, endX: w - 16, endY: Math.round(h * 0.56) },
      { frac: 0.62, endX: 16, endY: Math.round(h * 0.76) },
    ],
  ];
  const branchSpecs = branchSets[frameIdx % branchSets.length]!;
  for (let bIdx = 0; bIdx < branchSpecs.length; bIdx++) {
    const spec = branchSpecs[bIdx]!;
    const rootIdx = Math.min(mainPts.length - 4, Math.max(3, Math.floor(spec.frac * mainPts.length)));
    const root = mainPts[rootIdx]!;
    const pts = generateFractalPolyline(root.x, root.y, spec.endX, spec.endY, 4, 0.34, rng);
    for (let i = 0; i < pts.length - 1; i++) {
      const bt = i / (pts.length - 1);
      const fade = (1 - bt * 0.7) * intensityScale;
      const a = pts[i]!;
      const b = pts[i + 1]!;
      c.drawGlowSegment(
        a.x,
        a.y,
        b.x,
        b.y,
        0.92 * widthScale * (1 - bt * 0.55),
        3.8 * widthScale * (1 - bt * 0.55),
        [1.0, 1.0, 1.0],
        bIdx === 1 ? [0.24, 0.82, 1.0] : [0.64, 0.3, 1.0],
        1.6 * fade,
        0.62,
      );
    }
    c.splatGlow(root.x, root.y, 7.5 * widthScale, [0.92, 0.97, 1.0], 1.3 * intensityScale, 2.1);

    if (bIdx === 1 && frameIdx <= 2 && pts.length > 6) {
      const subRoot = pts[5]!;
      const dirX = spec.endX > cx ? 1 : -1;
      const twigPts = generateFractalPolyline(
        subRoot.x,
        subRoot.y,
        Math.max(12, Math.min(w - 12, subRoot.x + dirX * 16)),
        Math.min(impactY - 8, subRoot.y + 38),
        2,
        0.34,
        rng,
      );
      for (let i = 0; i < twigPts.length - 1; i++) {
        c.drawGlowSegment(
          twigPts[i]!.x,
          twigPts[i]!.y,
          twigPts[i + 1]!.x,
          twigPts[i + 1]!.y,
          0.62 * widthScale,
          2.3 * widthScale,
          [1, 1, 1],
          [0.36, 0.82, 1],
          1.1 * intensityScale,
          0.45,
        );
      }
    }
  }

  // 4. Perspective ground shock ring + crawling ground discharges
  const rx = Math.min(w * 0.45, w * 0.41 * ringExpand);
  const ry = Math.min(19.5, 16.5 * ringExpand);
  for (let y = Math.max(0, impactY - 30); y < h; y++) {
    const ny = (y + 0.5 - impactY) / ry;
    for (let x = 0; x < w; x++) {
      const nx = (x + 0.5 - cx) / rx;
      const r = Math.hypot(nx, ny);
      if (r > 1.3) continue;
      const ang = Math.atan2(ny, nx);
      const crackle = ridgedFbm2D(Math.cos(ang) * 4.2 + 1.4 + frameIdx, Math.sin(ang) * 4.2 - 0.7, seed + 83, 3);
      const outerRing = Math.exp(-Math.pow((r - 0.94) / 0.11, 2)) * (0.76 + 0.65 * crackle);
      const innerRing = Math.exp(-Math.pow((r - 0.55) / 0.1, 2)) * (0.65 + 0.55 * crackle) * (frameIdx < 3 ? 1 : 0.45);
      const pool = Math.exp(-Math.pow(r / 0.62, 2)) * intensityScale;

      c.addLight(x, y, 0.58, 0.2, 1.0, (outerRing * 1.1 + pool * 0.65) * intensityScale);
      c.addLight(x, y, 0.24, 0.84, 1.0, (outerRing * 1.05 + innerRing * 1.4 + pool * 0.6) * intensityScale);
      c.addLight(x, y, 1.0, 1.0, 1.0, (outerRing * 0.45 + innerRing * 1.3 + Math.exp(-Math.pow(r / 0.28, 2)) * 2.2) * intensityScale);
    }
  }

  // Crawling ground arcs radiating along the shock ring
  const groundAngles = [
    0.18 + frameIdx * 0.22,
    0.92 + frameIdx * 0.19,
    2.22 + frameIdx * 0.25,
    Math.PI - 0.2 + frameIdx * 0.15,
    Math.PI + 0.62 + frameIdx * 0.2,
  ];
  for (let gi = 0; gi < (frameIdx === 3 ? 3 : 5); gi++) {
    const ga = groundAngles[gi]!;
    const gx = cx + Math.cos(ga) * rx * 0.95;
    const gy = impactY + Math.sin(ga) * ry * 0.9;
    const gPts = generateFractalPolyline(cx, impactY, gx, gy, 3, 0.32, rng);
    for (let i = 0; i < gPts.length - 1; i++) {
      const fade = (1 - (i / gPts.length) * 0.48) * intensityScale;
      c.drawGlowSegment(gPts[i]!.x, gPts[i]!.y, gPts[i + 1]!.x, gPts[i + 1]!.y, 0.88 * fade, 3.0 * fade, [1, 1, 1], [0.35, 0.82, 1], 1.5 * fade, 0.55);
    }
  }

  c.splatStarGlint(cx, impactY, 22 * widthScale, [0.96, 0.99, 1.0], 2.2 * intensityScale, frameIdx * 0.2);
  c.splatGlow(cx, impactY, 16 * widthScale, [0.76, 0.9, 1.0], 1.7 * intensityScale, 2.2);

  for (let y = 0; y < h; y++) {
    const vy = smoothstep(0, 6, y) * smoothstep(h - 1, h - 7, y);
    for (let x = 0; x < w; x++) {
      const vx = smoothstep(0, 6, x) * smoothstep(w - 1, w - 7, x);
      const m = vx * vy;
      if (m < 0.999) {
        const i = y * w + x;
        c.emitR[i] = c.emitR[i]! * m;
        c.emitG[i] = c.emitG[i]! * m;
        c.emitB[i] = c.emitB[i]! * m;
      }
    }
  }
  return c.toRgbaImage(0.36);
}

// ----------------------------------------------------------------------------
// 4C. 4-Frame Crystalline Ice Shatter Burst (144×144: erupt -> bloom -> crack -> shatter)
// ----------------------------------------------------------------------------
function drawFacetedIcePrism(
  c: HdrCanvas,
  baseX: number,
  baseY: number,
  ang: number,
  len: number,
  halfW: number,
  opacity: number,
): void {
  const ca = Math.cos(ang);
  const sa = Math.sin(ang);
  const px = -sa;
  const py = ca;
  const tipX = baseX + ca * len;
  const tipY = baseY + sa * len;

  const minX = Math.max(0, Math.floor(Math.min(tipX, baseX) - halfW - 3));
  const maxX = Math.min(c.w - 1, Math.ceil(Math.max(tipX, baseX) + halfW + 3));
  const minY = Math.max(0, Math.floor(Math.min(tipY, baseY) - halfW - 3));
  const maxY = Math.min(c.h - 1, Math.ceil(Math.max(tipY, baseY) + halfW + 3));

  for (let y = minY; y <= maxY; y++) {
    for (let x = minX; x <= maxX; x++) {
      const dx = x + 0.5 - baseX;
      const dy = y + 0.5 - baseY;
      const u = (dx * ca + dy * sa) / Math.max(1, len);
      const v = (dx * px + dy * py) / Math.max(1, halfW);
      if (u < -0.15 || u > 1.04) continue;
      const maxV = u < 0.24 ? smoothstep(-0.15, 0.24, u) : Math.max(0, 1 - (u - 0.24) / 0.76);
      const absV = Math.abs(v);
      const edgeDist = (maxV - absV) * halfW;
      if (edgeDist <= -0.8) continue;
      const cov = smoothstep(-0.8, 0.9, edgeDist) * opacity;
      const isLit = v < 0;
      const col: Rgb = isLit ? [0.62, 0.92, 1.0] : [0.08, 0.52, 0.88];
      c.overBase(x, y, col[0], col[1], col[2], cov * 0.88);
      const ridge = Math.exp(-Math.pow((absV * halfW) / 1.35, 2)) * cov * (0.55 + 0.55 * u);
      const rim = Math.exp(-Math.pow(Math.max(0, edgeDist) / 1.5, 2)) * cov;
      c.addLight(x, y, 0.88, 0.98, 1.0, ridge * 1.15 + rim * 0.9 + (isLit ? cov * 0.22 : 0));
    }
  }
}

function renderIceBurstFrame(size: number, frameIdx: number): RgbaImage {
  const c = new HdrCanvas(size, size);
  const half = size * 0.5;
  const rng = makeRng(6217 + frameIdx * 1049);

  // Soft arctic frost vapor & pressure shock ring tailored per stage
  for (let y = 0; y < size; y++) {
    const ny = (y + 0.5 - half) / half;
    for (let x = 0; x < size; x++) {
      const nx = (x + 0.5 - half) / half;
      const r = Math.hypot(nx, ny);
      if (r >= 0.98) continue;

      const vapor = warpedFbm2D(nx * 3.4 + frameIdx * 0.8, ny * 3.4 - frameIdx * 0.5, 6287 + frameIdx * 23, 0.95, 3);
      if (frameIdx === 0) {
        // Sudden compression frost ring + blinding core flash
        const ring = Math.exp(-Math.pow((r - 0.44) / 0.08, 2));
        const core = Math.exp(-Math.pow(r / 0.26, 2));
        c.addLight(x, y, 0.35, 0.88, 1.0, ring * 1.25 + core * 0.8);
        c.addLight(x, y, 0.95, 0.99, 1.0, core * 2.1 + ring * 0.55);
      } else if (frameIdx === 1) {
        // Lush frozen aura halo behind full ice blossom
        const halo = Math.exp(-Math.pow(r / 0.62, 2)) * (0.65 + 0.55 * vapor) * smoothstep(0.96, 0.58, r);
        c.overBase(x, y, 0.08, 0.46, 0.82, halo * 0.42);
        c.addLight(x, y, 0.42, 0.88, 1.0, halo * 0.85);
        c.addLight(x, y, 0.96, 0.99, 1.0, Math.exp(-Math.pow(r / 0.22, 2)) * 1.65);
      } else if (frameIdx === 2) {
        // Expanding frost shockwave ring + misty fracture veil
        const ring = Math.exp(-Math.pow((r - 0.72) / 0.1, 2)) * (0.7 + 0.5 * vapor);
        const mist = smoothstep(0.95, 0.3, r) * vapor * 0.52;
        c.overBase(x, y, 0.14, 0.56, 0.88, mist * 0.36);
        c.addLight(x, y, 0.45, 0.9, 1.0, ring * 1.15 + mist * 0.45);
      } else {
        // Dissipating outer cold vapor wisps
        const wisp = smoothstep(0.97, 0.45, r) * smoothstep(0.18, 0.56, r) * Math.pow(vapor, 1.5);
        c.overBase(x, y, 0.22, 0.64, 0.92, wisp * 0.28);
        c.addLight(x, y, 0.55, 0.92, 1.0, wisp * 0.42);
      }
    }
  }

  if (frameIdx === 0) {
    // Frame 0: 7 sharp crystal needles erupting outward from blinding epicenter
    for (let k = 0; k < 7; k++) {
      const a = (k / 7) * Math.PI * 2 + 0.18 + (rng() - 0.5) * 0.2;
      const len = half * (0.34 + (k % 2 === 0 ? 0.18 : 0.08));
      drawFacetedIcePrism(c, half + Math.cos(a) * 5, half + Math.sin(a) * 5, a, len, 5.8 + (k % 2) * 2.2, 0.96);
    }
    c.splatStarGlint(half, half, size * 0.34, [0.96, 0.99, 1.0], 2.2, 0.3);
  } else if (frameIdx === 1) {
    // Frame 1: Full dramatic 10-spike polyhedral glacial ice blossom
    for (let k = 0; k < 10; k++) {
      const a = (k / 10) * Math.PI * 2 + 0.12 + (rng() - 0.5) * 0.12;
      const major = k % 2 === 0;
      const len = half * (major ? 0.78 : 0.54);
      const hw = major ? 10.5 : 7.2;
      drawFacetedIcePrism(c, half + Math.cos(a) * 4, half + Math.sin(a) * 4, a, len, hw, 0.98);
      if (major) {
        c.splatStarGlint(
          half + Math.cos(a) * (len + 4),
          half + Math.sin(a) * (len + 4),
          8.5,
          [0.95, 0.99, 1.0],
          1.35,
          a,
        );
      }
    }
    c.splatStarGlint(half, half, size * 0.28, [0.98, 1.0, 1.0], 1.9, 0);
  } else if (frameIdx === 2) {
    // Frame 2: Cracked / fractured blossom splitting apart with blazing cyan fault cracks
    for (let k = 0; k < 9; k++) {
      const a = (k / 9) * Math.PI * 2 + 0.24 + (rng() - 0.5) * 0.14;
      const gap = half * (0.24 + rng() * 0.12);
      const len = half * (0.44 + (k % 2) * 0.14);
      const hw = 7.2 + (k % 2) * 2.6;
      const bx = half + Math.cos(a) * gap;
      const by = half + Math.sin(a) * gap;
      drawFacetedIcePrism(c, bx, by, a + (rng() - 0.5) * 0.22, len, hw, 0.92);
      // Glowing fracture crack from center out to detached crystal
      const crackPts = generateFractalPolyline(half, half, bx + Math.cos(a) * 14, by + Math.sin(a) * 14, 2, 0.3, rng);
      for (let i = 0; i < crackPts.length - 1; i++) {
        c.drawGlowSegment(crackPts[i]!.x, crackPts[i]!.y, crackPts[i + 1]!.x, crackPts[i + 1]!.y, 0.85, 2.8, [1, 1, 1], [0.35, 0.86, 1], 1.35);
      }
    }
    for (let i = 0; i < 8; i++) {
      const a = rng() * Math.PI * 2;
      const rad = half * (0.55 + rng() * 0.34);
      c.splatStarGlint(half + Math.cos(a) * rad, half + Math.sin(a) * rad, 6.0, [0.92, 0.99, 1.0], 1.15, rng() * Math.PI);
    }
  } else {
    // Frame 3: 14 flying faceted ice crystal shards dispersing near perimeter + diamond glints
    for (let k = 0; k < 14; k++) {
      const a = (k / 14) * Math.PI * 2 + (rng() - 0.5) * 0.28;
      const rad = half * (0.48 + rng() * 0.32);
      const len = 10 + rng() * 14;
      const hw = 3.2 + rng() * 3.4;
      const spin = a + (rng() - 0.5) * 1.1;
      const bx = half + Math.cos(a) * rad;
      const by = half + Math.sin(a) * rad;
      drawFacetedIcePrism(c, bx, by, spin, len, hw, 0.78);
      if (k % 2 === 0) {
        c.splatStarGlint(bx + Math.cos(spin) * len * 0.6, by + Math.sin(spin) * len * 0.6, 5.2, [0.94, 0.99, 1.0], 1.1, spin);
      }
    }
  }

  return c.toRgbaImage(0.32);
}

// ----------------------------------------------------------------------------
// 4D. Core Companion Pet Rig Parts: Perspective Energy Ring (96×96) & Golden Hex Buckler (40×52)
// ----------------------------------------------------------------------------
function renderPetRing(size: number): RgbaImage {
  const c = new HdrCanvas(size, size);
  const half = size * 0.5;
  const rx = half * 0.86;
  const ry = half * 0.44; // 3/4 perspective orbital tilt

  for (let y = 0; y < size; y++) {
    const dy = (y + 0.5 - half) / ry;
    for (let x = 0; x < size; x++) {
      const dx = (x + 0.5 - half) / rx;
      const r = Math.hypot(dx, dy);
      if (r < 0.42 || r > 1.24) continue;

      const ang = Math.atan2(dy, dx);
      // Perspective front-depth boost (bottom arc slightly brighter & thicker than back arc)
      const depth = 0.76 + 0.28 * Math.sin(ang);
      const outerRail = Math.exp(-Math.pow((r - 0.96) / 0.068, 2));
      const innerRail = Math.exp(-Math.pow((r - 0.78) / 0.048, 2));
      const segTicks =
        Math.exp(-Math.pow((r - 0.87) / 0.075, 2)) *
        smoothstep(0.15, 0.65, Math.cos(ang * 12));
      const softHalo = Math.exp(-Math.pow((r - 0.92) / 0.16, 2)) * 0.48;

      const energy = (outerRail * 1.45 + innerRail * 0.82 + segTicks * 0.62 + softHalo) * depth;
      if (energy > 0.008) {
        // Neutral luminous cyan-white base so CorePetRig can tint cleanly per element (fire/ice/emp/gold)
        c.addLight(x, y, 0.78, 0.95, 1.0, energy * 0.95);
        c.addLight(x, y, 1.0, 1.0, 1.0, (outerRail * 1.1 + innerRail * 0.45) * depth);
      }
    }
  }

  // 4 glowing orbital rune nodes spaced cleanly around the ring
  for (let k = 0; k < 4; k++) {
    const a = (k / 4) * Math.PI * 2 + Math.PI * 0.25;
    const nx = half + Math.cos(a) * rx * 0.96;
    const ny = half + Math.sin(a) * ry * 0.96;
    c.splatStarGlint(nx, ny, 7.5, [1.0, 1.0, 1.0], 1.55, a * 0.5);
    c.splatGlow(nx, ny, 6.0, [0.85, 0.97, 1.0], 1.25, 2.0);
  }
  return c.toRgbaImage(0.32);
}

function renderPetBuckler(w: number, h: number): RgbaImage {
  const c = new HdrCanvas(w, h);
  const cx = w * 0.5;
  const cy = h * 0.5;
  const rx = w * 0.41;
  const ry = h * 0.43;
  const sqrt3Half = Math.sqrt(3) * 0.5;

  // Elongated vertical hexagonal Aegis energy shield SDF
  for (let y = 0; y < h; y++) {
    const ny = (y + 0.5 - cy) / ry;
    for (let x = 0; x < w; x++) {
      const nx = (x + 0.5 - cx) / rx;
      const ax = Math.abs(nx);
      const ay = Math.abs(ny);
      // Pointy-top hexagon SDF (exact flat sides on left/right, peaked crown & base)
      const hexDist = Math.max(ax, ax * 0.5 + ay * sqrt3Half);
      if (hexDist > 1.22) continue;

      // Outer golden holographic halo
      const halo = Math.exp(-Math.pow((hexDist - 0.94) / 0.14, 2)) * 0.72;
      if (halo > 0.01) {
        c.addLight(x, y, 1.0, 0.72, 0.16, halo);
      }

      if (hexDist <= 1.03) {
        const cov = smoothstep(1.03, 0.93, hexDist);
        const isRim = hexDist > 0.8;
        const innerPattern =
          hexDist <= 0.8
            ? 0.5 + 0.5 * Math.cos((nx * 5.0 + ny * 3.5) * Math.PI) * Math.cos((nx * 5.0 - ny * 3.5) * Math.PI)
            : 0;
        const spec = Math.exp(-Math.pow(Math.hypot(nx + 0.32, ny + 0.36) / 0.48, 2));

        if (isRim) {
          // Beveled gilded gold metallic frame
          const rimLit = 0.55 + 0.45 * (-nx * 0.45 - ny * 0.55 + 0.5);
          c.overBase(x, y, 0.95 * rimLit, 0.72 * rimLit, 0.18 * rimLit, cov * 0.96);
          const rimCrest = Math.exp(-Math.pow((hexDist - 0.91) / 0.055, 2)) * cov;
          c.addLight(x, y, 1.0, 0.94, 0.55, rimCrest * 1.45 + spec * cov * 0.55);
        } else {
          // Translucent amber-gold hexagonal energy field with central crest & bevel highlight
          const fresnel = Math.pow(hexDist / 0.8, 2.0);
          const centerCrest = Math.exp(-Math.pow(Math.hypot(nx, ny) / 0.28, 2));
          c.overBase(x, y, 0.52, 0.3, 0.04, cov * (0.42 + 0.34 * fresnel));
          c.addLight(x, y, 1.0, 0.76, 0.18, cov * (0.55 + 0.75 * fresnel + innerPattern * 0.25));
          c.addLight(x, y, 1.0, 0.97, 0.72, cov * (spec * 0.85 + centerCrest * 1.15));
        }
      }
    }
  }

  c.splatStarGlint(cx, cy, 8.5, [1.0, 0.98, 0.8], 1.25, 0);
  return c.toRgbaImage(0.32);
}

// ----------------------------------------------------------------------------
// 5. Crystalline Translucent Ice Cage (fx_ice_shell) & Cryo Mist (haz_cryo_mist)
// ----------------------------------------------------------------------------
function renderIceShell(size: number, seed: number): RgbaImage {
  const c = new HdrCanvas(size, size);
  const half = size * 0.5;
  const rng = makeRng(seed * 5107);

  // Subtle translucent frost rim aura with CLEAR hollow center so frozen zombie stays sharp!
  for (let y = 0; y < size; y++) {
    const ny = (y + 0.5 - half) / half;
    for (let x = 0; x < size; x++) {
      const nx = (x + 0.5 - half) / half;
      const r = Math.hypot(nx, ny);
      if (r >= 0.98) continue;
      const frost = ridgedFbm2D(nx * 4.5, ny * 4.5, seed + 17, 3);
      // Center cavity stays very clear (~0.08..0.14), building up toward rim (r=0.45..0.85)
      const cavityRing = smoothstep(0.18, 0.56, r) * smoothstep(0.95, 0.52, r);
      const centerTint = smoothstep(0.65, 0.0, r) * 0.08;
      const rimFrost = cavityRing * (0.34 + 0.45 * frost);
      if (rimFrost + centerTint > 0.01) {
        c.overBase(x, y, 0.14, 0.58, 0.88, Math.min(0.42, rimFrost * 0.52 + centerTint));
        c.addLight(x, y, 0.55, 0.88, 1.0, rimFrost * 0.62 + Math.pow(frost, 3.8) * cavityRing * 0.55);
      }
    }
  }

  // Draw 10 organic asymmetrical beveled ice crystal spikes forming a crystalline ice prison
  const spikes: Array<{ ang: number; baseR: number; tipR: number; halfW: number }> = [
    { ang: -Math.PI * 0.56, baseR: 0.48, tipR: 0.93, halfW: 0.14 },
    { ang: -Math.PI * 0.31, baseR: 0.50, tipR: 0.84, halfW: 0.12 },
    { ang: -Math.PI * 0.78, baseR: 0.48, tipR: 0.85, halfW: 0.13 },
    { ang: -Math.PI * 0.08, baseR: 0.46, tipR: 0.92, halfW: 0.16 },
    { ang: Math.PI * 1.06, baseR: 0.46, tipR: 0.91, halfW: 0.15 },
    { ang: Math.PI * 0.17, baseR: 0.40, tipR: 0.95, halfW: 0.20 },
    { ang: Math.PI * 0.81, baseR: 0.40, tipR: 0.95, halfW: 0.19 },
    { ang: Math.PI * 0.38, baseR: 0.38, tipR: 0.94, halfW: 0.22 },
    { ang: Math.PI * 0.62, baseR: 0.38, tipR: 0.93, halfW: 0.21 },
    { ang: Math.PI * 0.5, baseR: 0.42, tipR: 0.88, halfW: 0.24 },
  ];

  for (const sp of spikes) {
    const ca = Math.cos(sp.ang);
    const sa = Math.sin(sp.ang);
    const px = -sa;
    const py = ca;
    const tipX = half + ca * sp.tipR * half;
    const tipY = half + sa * sp.tipR * half;
    const baseX = half + ca * sp.baseR * half;
    const baseY = half + sa * sp.baseR * half;
    const len = (sp.tipR - sp.baseR) * half;
    const hw = sp.halfW * half;

    // Bounding box rasterization of diamond crystal prism with 2 lit/shadow facets
    const minX = Math.max(0, Math.floor(Math.min(tipX, baseX) - hw - 4));
    const maxX = Math.min(size - 1, Math.ceil(Math.max(tipX, baseX) + hw + 4));
    const minY = Math.max(0, Math.floor(Math.min(tipY, baseY) - hw - 4));
    const maxY = Math.min(size - 1, Math.ceil(Math.max(tipY, baseY) + hw + 4));

    for (let y = minY; y <= maxY; y++) {
      for (let x = minX; x <= maxX; x++) {
        const dx = x + 0.5 - baseX;
        const dy = y + 0.5 - baseY;
        const u = (dx * ca + dy * sa) / len; // 0 at base, 1 at sharp tip
        const v = (dx * px + dy * py) / hw;  // -1..1 across crystal width
        if (u < -0.18 || u > 1.04) continue;
        // Faceted spear profile: widens to 1.0 at u=0.22, tapers cleanly to 0 at u=1
        const maxV = u < 0.22 ? smoothstep(-0.18, 0.22, u) : Math.max(0, 1 - (u - 0.22) / 0.78);
        const absV = Math.abs(v);
        const edgeDist = (maxV - absV) * hw;
        if (edgeDist <= -0.8) continue;
        const cov = smoothstep(-0.8, 0.9, edgeDist);

        // Dual bevel facet shading (left facet icy sky bright, right facet deep glacier blue)
        const isLit = v < 0;
        const facetBase: Rgb = isLit ? [0.48, 0.85, 0.99] : [0.06, 0.44, 0.78];
        const alpha = cov * (0.42 + 0.34 * smoothstep(0.0, 0.5, u));
        c.overBase(x, y, facetBase[0], facetBase[1], facetBase[2], alpha);

        // Specular spine ridge + crisp crystal rim highlight
        const ridge = Math.exp(-Math.pow(absV * hw / 1.4, 2)) * cov * (0.55 + 0.55 * u);
        const rim = Math.exp(-Math.pow(Math.max(0, edgeDist) / 1.6, 2)) * cov * 0.95;
        c.addLight(x, y, 0.82, 0.96, 1.0, ridge * 0.9 + rim * 0.75 + (isLit ? 0.16 * cov : 0));
      }
    }

    // Optical crystal star glint near sharp tip
    if (rng() > 0.25) {
      c.splatStarGlint(tipX, tipY, 4.5 + rng() * 4.5, [0.9, 0.98, 1.0], 0.9 + rng() * 0.5, sp.ang);
    }
  }

  // Delicate frost crack lines across outer shell (leaving center crisp)
  for (let k = 0; k < 5; k++) {
    const a1 = (k / 5) * Math.PI * 2 + 0.3;
    const a2 = a1 + 0.85;
    c.drawGlowSegment(
      half + Math.cos(a1) * half * 0.45,
      half + Math.sin(a1) * half * 0.45,
      half + Math.cos(a2) * half * 0.58,
      half + Math.sin(a2) * half * 0.58,
      0.55,
      1.8,
      [0.95, 0.99, 1.0],
      [0.35, 0.82, 1.0],
      0.55,
    );
  }

  return c.toRgbaImage(0.28);
}

function renderCryoMist(size: number, seed: number): RgbaImage {
  const c = new HdrCanvas(size, size);
  const half = size * 0.5;
  const rng = makeRng(seed * 6131);

  for (let y = 0; y < size; y++) {
    const ny = (y + 0.5 - half) / half;
    for (let x = 0; x < size; x++) {
      const nx = (x + 0.5 - half) / half;
      const r = Math.hypot(nx, ny);
      if (r >= 0.99) continue;

      const swirl = Math.atan2(ny, nx) + r * 1.4;
      const sx = Math.cos(swirl) * r * 2.8;
      const sy = Math.sin(swirl) * r * 2.8;
      const vapor = warpedFbm2D(sx + 3.2, sy - 1.9, seed + 23, 1.15, 4);
      const crystalWeb = ridgedFbm2D(nx * 5.0, ny * 5.0, seed + 67, 3);
      const env = smoothstep(0.96, 0.25, r + (vapor - 0.5) * 0.22);
      if (env <= 0.01) continue;

      // Soft arctic vapor veil
      c.overBase(x, y, 0.08, 0.42, 0.72, env * vapor * 0.42);
      const mistLight = env * (vapor * 0.68 + Math.pow(crystalWeb, 3.5) * 0.55);
      const col = lerpRgb([0.22, 0.72, 0.98], [0.88, 0.97, 1.0], Math.min(1, vapor * 0.8 + (1 - r) * 0.35));
      c.addLight(x, y, col[0], col[1], col[2], mistLight);
    }
  }

  // Twinkling frost crystals & star glints suspended in the cold vapor
  for (let i = 0; i < 24; i++) {
    const rad = Math.sqrt(rng()) * half * 0.8;
    const ang = rng() * Math.PI * 2;
    c.splatStarGlint(
      half + Math.cos(ang) * rad,
      half + Math.sin(ang) * rad,
      3.5 + rng() * 5.5,
      [0.88, 0.97, 1.0],
      0.85 + rng() * 0.65,
      rng() * Math.PI,
    );
  }
  return c.toRgbaImage(0.28);
}

// ----------------------------------------------------------------------------
// 6. High-Velocity Razor Tracer Needles (22×92) & Sculpted Warheads (56×116)
// ----------------------------------------------------------------------------
function renderTracerNeedle(
  w: number,
  h: number,
  outer: Rgb,
  mid: Rgb,
  core: Rgb,
  opts: { pulseRing?: boolean; dualHelix?: boolean; compact?: boolean; seed?: number } = {},
): RgbaImage {
  const c = new HdrCanvas(w, h);
  const cx = w * 0.5;
  const seed = opts.seed ?? 101;
  const startV = opts.compact ? 0.14 : 0.035;
  const peakV = opts.compact ? 0.24 : 0.115;
  const endV = opts.compact ? 0.88 : 0.97;

  for (let y = 0; y < h; y++) {
    // v = 0 at leading razor tip, 1 at trailing hypersonic tail
    const v = (y + 0.5) / h;
    if (v < startV || v > endV) continue;
    const u = (v - startV) / (endV - startV);
    const headFade = smoothstep(startV, peakV, v);
    const tailFade = Math.pow(Math.max(0, 1 - Math.max(0, v - peakV) / (endV - peakV)), 1.55);
    const axial = headFade * tailFade;
    if (axial <= 0.002) continue;

    // Razor-sharp hypersonic needle silhouette: fine tip -> tight blinding spine -> sleek vanishing tail
    const spearEnv =
      v < peakV + 0.04
        ? smoothstep(startV, peakV + 0.04, v)
        : Math.max(0.18, 1 - ((v - (peakV + 0.04)) / (endV - peakV)) * 0.86);
    const scaleX = w / 22;
    const coreHalfW = (1.15 * spearEnv + 0.26) * scaleX;
    const sheathHalfW = (2.55 * spearEnv + 0.65) * scaleX;
    const haloHalfW = (5.2 * spearEnv + 1.2) * scaleX;

    for (let x = 0; x < w; x++) {
      const dx = x + 0.5 - cx;
      const adx = Math.abs(dx);
      const edgeFade = smoothstep(w * 0.5, w * 0.34, adx);
      if (edgeFade <= 0.002) continue;

      if (opts.dualHelix) {
        // Tightly braided Frost (cyan) + Fire (orange) twin plasma strands around razor white needle
        const phase = u * Math.PI * 3.6;
        const amp = (w * 0.22) * smoothstep(0.05, 0.22, u) * smoothstep(0.98, 0.35, u);
        const iceX = -Math.sin(phase) * amp;
        const fireX = Math.sin(phase) * amp;
        const dIce = Math.abs(dx - iceX);
        const dFire = Math.abs(dx - fireX);

        const iceBeam = Math.exp(-(dIce * dIce) / (2 * 1.75 * 1.75)) * axial * edgeFade;
        const fireBeam = Math.exp(-(dFire * dFire) / (2 * 1.75 * 1.75)) * axial * edgeFade;
        const iceHalo = Math.exp(-(dIce * dIce) / (2 * 4.4 * 4.4)) * axial * 0.48 * edgeFade;
        const fireHalo = Math.exp(-(dFire * dFire) / (2 * 4.4 * 4.4)) * axial * 0.48 * edgeFade;
        const centerNeedle =
          Math.exp(-(adx * adx) / (2 * 1.15 * 1.15)) * Math.pow(axial, 0.72) * 2.1 * edgeFade;

        c.addLight(x, y, 0.18, 0.82, 1.0, iceBeam * 1.65 + iceHalo);
        c.addLight(x, y, 1.0, 0.44, 0.06, fireBeam * 1.65 + fireHalo);
        c.addLight(x, y, 1.0, 1.0, 1.0, centerNeedle + (iceBeam + fireBeam) * 0.42);
        continue;
      }

      const wakeNoise = u > 0.16 ? 0.84 + 0.32 * noise2D(x * 0.26, y * 0.18, seed) : 1.0;
      const coreVal =
        Math.exp(-(adx * adx) / (2 * coreHalfW * coreHalfW)) * Math.pow(axial, 0.7) * edgeFade;
      const sheathVal =
        Math.exp(-(adx * adx) / (2 * sheathHalfW * sheathHalfW)) * axial * wakeNoise * edgeFade;
      const haloVal =
        Math.exp(-(adx * adx) / (2 * haloHalfW * haloHalfW)) * axial * 0.48 * edgeFade;

      c.addLight(x, y, outer[0], outer[1], outer[2], haloVal * 1.18);
      c.addLight(x, y, mid[0], mid[1], mid[2], sheathVal * 1.32);
      c.addLight(x, y, core[0], core[1], core[2], coreVal * 2.55);

      if (opts.pulseRing) {
        // Sharp supersonic Mach chevron shockwave collar behind pulse needle tip
        const shockDist = Math.abs(u - 0.17 - adx * 0.009);
        const collar =
          Math.exp(-Math.pow(shockDist / 0.024, 2)) *
          Math.exp(-(adx * adx) / (2 * 5.2 * 5.2)) *
          edgeFade;
        if (collar > 0.02) {
          c.addLight(x, y, 0.58, 0.98, 1.0, collar * 1.35);
        }
      }
    }
  }

  // Intense pinpoint needle-tip sparkle
  c.splatGlow(cx, h * (peakV - 0.015), w * 0.34, core, 1.75, 2.1);
  return c.toRgbaImage(0.38);
}

function renderThermobaricWarhead(w: number, h: number, seed: number): RgbaImage {
  const c = new HdrCanvas(w, h);
  const cx = w * 0.5;
  const rng = makeRng(seed * 3137);

  for (let y = 0; y < h; y++) {
    const v = (y + 0.5) / h;
    for (let x = 0; x < w; x++) {
      const dx = (x + 0.5 - cx) / (w * 0.5); // -1..1
      const adx = Math.abs(dx);

      // 1. Blazing incandescent rocket exhaust cone trailing behind thruster nozzle (v = 0.42..0.98)
      if (v > 0.36) {
        const pv = (v - 0.36) / 0.62;
        const turb = warpedFbm2D(dx * 3.4 + 1.1, v * 5.8, seed + 19, 0.9, 4);
        const ridge = ridgedFbm2D(dx * 4.8, v * 6.5, seed + 47, 3);
        const plumeW = 0.24 + 0.44 * smoothstep(0.0, 0.28, pv) * smoothstep(1.0, 0.18, pv);
        const pFade = smoothstep(0.0, 0.14, pv) * Math.pow(Math.max(0, 1 - pv), 1.3);
        const radial = Math.exp(-Math.pow(adx / Math.max(0.07, plumeW + (turb - 0.5) * 0.2), 2));
        const flame = radial * pFade * (0.68 + 0.78 * turb + 0.3 * ridge);
        if (flame > 0.008) {
          const fCol = evalColorRamp(
            [
              { t: 0.0, c: [0.85, 0.1, 0.02] },
              { t: 0.38, c: [1.0, 0.42, 0.04] },
              { t: 0.74, c: [1.0, 0.86, 0.26] },
              { t: 1.0, c: [1.0, 0.99, 0.92] },
            ],
            Math.min(1, flame * 0.95),
          );
          c.addLight(x, y, fCol[0], fCol[1], fCol[2], flame * 1.65);
        }
        // White-hot supersonic Mach diamond core right at exhaust nozzle (pv = 0.1..0.44)
        const mach =
          Math.exp(-Math.pow(adx / (0.14 * (1 - pv * 0.75) + 0.03), 2)) *
          smoothstep(0.06, 0.16, pv) *
          smoothstep(0.55, 0.18, pv);
        if (mach > 0.01) {
          c.addLight(x, y, 1.0, 0.98, 0.88, mach * 2.1);
        }
      }

      // 2. Swept rear stabilizer fins (v = 0.38..0.52)
      if (v >= 0.37 && v <= 0.53) {
        const fv = (v - 0.37) / 0.16;
        const finOuter = 0.32 + Math.sin(fv * Math.PI * 0.78) * 0.34;
        if (adx > 0.24 && adx < finOuter) {
          const finEdge = Math.min((finOuter - adx) * (w * 0.5), (0.53 - v) * h);
          const cov = smoothstep(0, 1.4, finEdge);
          const lit = dx < 0 ? 0.58 : 0.34;
          c.overBase(x, y, lit * 0.72, lit * 0.44, lit * 0.36, cov * 0.95);
          c.addLight(x, y, 1.0, 0.45, 0.08, cov * 0.35);
        }
      }

      // 3. Superheated plasma bow-shock & heavy armored thermobaric warhead (v = 0.03..0.50)
      if (v >= 0.02 && v <= 0.54) {
        const wv = (v - 0.05) / 0.43; // 0 at nosecone tip, 1 at thruster nozzle
        const bowW = 0.1 + Math.sqrt(Math.max(0, wv)) * 0.62;
        const bowArc =
          Math.exp(-Math.pow((adx - bowW * 0.74) / 0.16, 2)) *
          smoothstep(0.02, 0.12, v) *
          smoothstep(0.42, 0.18, v);
        const bowGlow =
          Math.exp(-Math.pow(adx / bowW, 2)) *
          smoothstep(0.02, 0.1, v) *
          smoothstep(0.54, 0.34, v);
        c.addLight(x, y, 1.0, 0.42, 0.05, bowGlow * 0.95 + bowArc * 0.75);
        c.addLight(x, y, 1.0, 0.88, 0.42, bowArc * 0.65);

        if (wv >= 0 && wv <= 1.02) {
          const bodyHalfW =
            wv < 0.38
              ? Math.pow(wv / 0.38, 0.66) * 0.35
              : wv < 0.82
                ? 0.35 - ((wv - 0.38) / 0.44) * 0.05
                : 0.3 * (1 - ((wv - 0.82) / 0.2) * 0.28);
          const edge = (bodyHalfW - adx) * (w * 0.5);
          if (edge > -0.8) {
            const cov = smoothstep(-0.8, 0.9, edge);
            const cyl = Math.sqrt(Math.max(0, 1 - Math.pow(dx / Math.max(0.05, bodyHalfW), 2)));
            const isFuelBand = wv > 0.44 && wv < 0.62;
            const isNose = wv < 0.24;
            const isDarkCollar = (wv >= 0.36 && wv <= 0.44) || (wv >= 0.78 && wv <= 0.88);

            // Heavy metallic orange-crimson shell + pressurized magma core band
            let br = 0.86 * (0.35 + 0.65 * cyl);
            let bg = 0.28 * (0.28 + 0.72 * cyl);
            let bb = 0.07 * cyl;
            if (isDarkCollar) {
              br = 0.24 * (0.4 + 0.6 * cyl);
              bg = 0.22 * (0.4 + 0.6 * cyl);
              bb = 0.24 * (0.4 + 0.6 * cyl);
            } else if (isFuelBand) {
              br = 1.0;
              bg = 0.68 * (0.5 + 0.5 * cyl);
              bb = 0.16 * cyl;
            }
            const spec = Math.pow(Math.max(0, -dx * 0.42 + cyl * 0.9), 8) * 0.55;
            c.overBase(x, y, Math.min(1, br + spec), Math.min(1, bg + spec * 0.85), Math.min(1, bb + spec * 0.6), cov * 0.96);

            if (isFuelBand) {
              c.addLight(x, y, 1.0, 0.86, 0.28, cov * cyl * 1.45);
            }
            if (isNose) {
              const tipHeat = Math.exp(-Math.pow(wv / 0.24, 2)) * cyl * cov;
              c.addLight(x, y, 1.0, 0.96, 0.72, tipHeat * 2.2);
            }
            const rimGlow = Math.exp(-Math.pow(Math.max(0, edge) / 2.0, 2)) * cov;
            c.addLight(x, y, 1.0, 0.68, 0.2, rimGlow * 0.65);
          }
        }
      }
    }
  }

  // Hot fiery sparks & exhaust embers
  for (let i = 0; i < 14; i++) {
    const sx = cx + (rng() - 0.5) * w * 0.54;
    const sy = h * (0.48 + rng() * 0.45);
    c.splatGlow(sx, sy, 2.0 + rng() * 2.6, i % 2 === 0 ? [1, 0.92, 0.45] : [1, 0.48, 0.08], 1.25, 2.0);
  }
  c.splatStarGlint(cx, h * 0.085, 11, [1.0, 0.97, 0.84], 1.7, 0);
  return c.toRgbaImage(0.36);
}

function renderDryIceLance(w: number, h: number, seed: number): RgbaImage {
  const c = new HdrCanvas(w, h);
  const cx = w * 0.5;
  const rng = makeRng(seed * 5903);

  for (let y = 0; y < h; y++) {
    const v = (y + 0.5) / h;
    for (let x = 0; x < w; x++) {
      const dx = (x + 0.5 - cx) / (w * 0.5);
      const adx = Math.abs(dx);

      // 1. Shimmering frost-vapor slipstream wake (v = 0.28..0.97)
      if (v > 0.24) {
        const mist = warpedFbm2D(dx * 3.2, v * 5.2, seed + 13, 0.9, 3);
        const wakeEnv = smoothstep(0.24, 0.44, v) * Math.pow(Math.max(0, 1 - (v - 0.24) / 0.74), 1.38);
        const rad = Math.exp(-Math.pow(adx / (0.26 + 0.3 * mist), 2));
        c.addLight(x, y, 0.24, 0.82, 1.0, rad * wakeEnv * (0.55 + 0.7 * mist));
      }

      // 2. Swept-back crystalline twin frost wings (v = 0.30..0.60)
      if (v >= 0.28 && v <= 0.62) {
        const wingStart = 0.28 + adx * 0.24;
        const wingEnd = 0.42 + adx * 0.22;
        if (adx > 0.22 && adx < 0.86 && v >= wingStart && v <= wingEnd) {
          const wDepth = (v - wingStart) / Math.max(0.02, wingEnd - wingStart);
          const wingEnv = smoothstep(0.86, 0.62, adx) * Math.sin(wDepth * Math.PI);
          const wingCov = smoothstep(0.02, 0.25, wingEnv);
          const isLitWing = dx < 0;
          const wCol: Rgb = isLitWing ? [0.72, 0.95, 1.0] : [0.1, 0.56, 0.92];
          c.overBase(x, y, wCol[0], wCol[1], wCol[2], wingCov * 0.88);
          const leadEdge = Math.exp(-Math.pow((v - wingStart) / 0.022, 2)) * wingCov;
          c.addLight(x, y, 0.92, 0.99, 1.0, leadEdge * 1.45 + (isLitWing ? wingCov * 0.32 : 0.14));
        }
      }

      // 3. Large sculpted multi-faceted sapphire-cyan crystal ice lance (v = 0.03..0.72)
      if (v >= 0.02 && v <= 0.75) {
        const u = (v - 0.04) / 0.66;
        const aura =
          Math.exp(-Math.pow(adx / 0.5, 2)) *
          smoothstep(0.02, 0.14, v) *
          smoothstep(0.75, 0.46, v);
        c.addLight(x, y, 0.16, 0.74, 1.0, aura * 0.72);

        if (u >= 0 && u <= 1.02) {
          // Bold faceted hexagonal-diamond crystal spear silhouette
          let maxW =
            u < 0.34
              ? Math.pow(u / 0.34, 0.88) * 0.44
              : 0.44 * (1 - (u - 0.34) / 0.66);
          if (u > 0.5 && u < 0.74) {
            maxW += Math.sin(((u - 0.5) / 0.24) * Math.PI) * 0.11;
          }
          const edge = (maxW - adx) * (w * 0.5);
          if (edge > -0.9) {
            const cov = smoothstep(-0.9, 0.9, edge);
            // 4-facet polyhedral bevel shading: outer-left highlight, inner-left bright cyan, inner-right glacial blue, outer-right deep sapphire
            const relX = dx / Math.max(0.04, maxW); // -1..1
            let facetCol: Rgb;
            if (relX < -0.45) facetCol = [0.84, 0.97, 1.0];
            else if (relX < 0) facetCol = [0.46, 0.88, 1.0];
            else if (relX < 0.48) facetCol = [0.14, 0.64, 0.95];
            else facetCol = [0.05, 0.34, 0.74];

            // Diagonal facet cut across mid-crystal (u ≈ 0.34)
            const crossRidge = Math.exp(-Math.pow((u - 0.34 + adx * 0.12) / 0.028, 2));
            const centerSpine = Math.exp(-Math.pow(adx / 0.048, 2));
            const bevelSeam = Math.exp(-Math.pow((Math.abs(relX) - 0.46) / 0.08, 2)) * 0.65;
            const rim = Math.exp(-Math.pow(Math.max(0, edge) / 1.6, 2));

            c.overBase(x, y, facetCol[0], facetCol[1], facetCol[2], cov * 0.94);
            c.addLight(
              x,
              y,
              0.92,
              0.99,
              1.0,
              cov * (centerSpine * 1.65 * (1.2 - u * 0.4) + crossRidge * 0.9 + bevelSeam * 0.6 + rim * 1.1),
            );
          }
        }
      }
    }
  }

  // Optical crystal star glints on spear tip, wingtips, and icy trail
  c.splatStarGlint(cx, h * 0.08, 11.5, [0.96, 0.99, 1.0], 1.85, 0);
  c.splatStarGlint(w * 0.16, h * 0.49, 6.5, [0.85, 0.97, 1.0], 1.25, 0.4);
  c.splatStarGlint(w * 0.84, h * 0.49, 6.5, [0.85, 0.97, 1.0], 1.25, -0.4);
  for (let i = 0; i < 10; i++) {
    c.splatStarGlint(
      cx + (rng() - 0.5) * w * 0.56,
      h * (0.48 + rng() * 0.46),
      3.0 + rng() * 4.2,
      [0.82, 0.97, 1.0],
      1.05,
      rng() * Math.PI,
    );
  }
  return c.toRgbaImage(0.34);
}

function renderWindBlade(w: number, h: number, seed: number): RgbaImage {
  const c = new HdrCanvas(w, h);
  const cx = w * 0.5;

  for (let y = 0; y < h; y++) {
    const v = (y + 0.5) / h; // 0 = front/top, 1 = back/bottom
    for (let x = 0; x < w; x++) {
      const nx = (x + 0.5 - cx) / (w * 0.48); // -1..1
      const anx = Math.abs(nx);
      if (anx > 1.04) continue;

      // Swept crescent curve: leading arc bows up at center, wingtips sweep backward
      const leadY = 0.14 + 0.56 * Math.pow(anx, 1.85);
      const depth = v - leadY;
      const tipFade = smoothstep(0.98, 0.68, anx) * smoothstep(0.96, 0.72, v);
      if (tipFade <= 0.005) continue;

      const turb = fbm2D(nx * 4.2 + 2.0, v * 5.0, seed + 11, 3);
      // Razor-sharp blinding leading edge
      const bladeThickness = 0.16 * (1 - anx * 0.55) + 0.03;
      if (depth > -0.1 && depth < 0.78) {
        const frontHalo = Math.exp(-Math.pow(depth / 0.075, 2)) * tipFade;
        const body =
          depth >= 0
            ? Math.exp(-Math.pow(depth / (bladeThickness * 1.45), 1.6)) * tipFade * (0.78 + 0.4 * turb)
            : Math.exp(-Math.pow(depth / 0.05, 2)) * tipFade * 0.65;
        // Turbulent emerald slipstream behind concave edge
        const wake =
          depth > 0.04
            ? Math.exp(-Math.pow((depth - 0.04) / 0.36, 1.35)) * tipFade * (0.4 + 0.85 * turb) * smoothstep(0.98, 0.62, v)
            : 0;

        c.addLight(x, y, 0.04, 0.76, 0.52, wake * 0.95 + body * 0.65);
        c.addLight(x, y, 0.32, 0.98, 0.78, body * 1.15);
        c.addLight(x, y, 0.94, 1.0, 0.98, frontHalo * 1.85);
      }
    }
  }

  // Wingtip air-shear streaks (kept softly inside vertical bounds)
  c.drawGlowSegment(w * 0.1, h * 0.64, w * 0.07, h * 0.86, 0.75, 2.2, [0.85, 1, 0.95], [0.1, 0.85, 0.58], 1.0, 0.15);
  c.drawGlowSegment(w * 0.9, h * 0.64, w * 0.93, h * 0.86, 0.75, 2.2, [0.85, 1, 0.95], [0.1, 0.85, 0.58], 1.0, 0.15);
  return c.toRgbaImage(0.32);
}

// ----------------------------------------------------------------------------
// 7. Volumetric Muzzle Flashes, Shockwave Ring, Ball Lightning, Status & Beams
// ----------------------------------------------------------------------------
function renderMuzzleFlash(w: number, h: number, variant: number): RgbaImage {
  const c = new HdrCanvas(w, h);
  const cx = w * 0.5;
  const cy = h * 0.78; // anchor matches {x: 0.5, y: 0.78}
  const rng = makeRng(variant === 0 ? 1117 : 2239);
  const tilt = variant === 0 ? -0.05 : 0.08;

  // Main supersonic forward plasma lance + 2 compensator side jets
  const jets = [
    { ang: -Math.PI * 0.5 + tilt, len: h * 0.72, coreW: 4.8, glowW: 13.5, pow: 1.85 },
    { ang: -Math.PI * 0.5 + tilt - 0.66, len: h * (variant === 0 ? 0.36 : 0.42), coreW: 2.6, glowW: 8.5, pow: 1.25 },
    { ang: -Math.PI * 0.5 + tilt + 0.64, len: h * (variant === 0 ? 0.42 : 0.34), coreW: 2.6, glowW: 8.5, pow: 1.25 },
    { ang: -Math.PI * 0.5 + tilt - 1.18, len: h * 0.22, coreW: 1.8, glowW: 5.5, pow: 0.85 },
    { ang: -Math.PI * 0.5 + tilt + 1.16, len: h * 0.22, coreW: 1.8, glowW: 5.5, pow: 0.85 },
  ];

  // Broad warm volumetric flash bloom
  c.splatGlow(cx, cy - h * 0.16, w * 0.46, [1.0, 0.54, 0.12], 0.95, 2.2);

  for (const j of jets) {
    const ex = cx + Math.cos(j.ang) * j.len;
    const ey = cy + Math.sin(j.ang) * j.len;
    c.drawGlowSegment(cx, cy, ex, ey, j.coreW, j.glowW, [1.0, 0.99, 0.9], [1.0, 0.58, 0.12], j.pow, 0.12, 300 + variant * 17);
  }
  c.splatGlow(cx, cy - 6, 15, [1.0, 1.0, 0.94], 2.2, 1.8);

  // Hot micro-sparks spraying from barrel
  for (let i = 0; i < 8; i++) {
    const a = -Math.PI * 0.5 + (rng() - 0.5) * 1.4;
    const r0 = 12 + rng() * 18;
    const r1 = r0 + 8 + rng() * 16;
    c.drawGlowSegment(
      cx + Math.cos(a) * r0,
      cy + Math.sin(a) * r0,
      cx + Math.cos(a) * r1,
      cy + Math.sin(a) * r1,
      0.7,
      1.9,
      [1, 1, 0.9],
      [1, 0.65, 0.15],
      1.1,
      0.2,
    );
  }
  return c.toRgbaImage(0.36);
}

function renderShockwaveRing(size: number, seed: number): RgbaImage {
  const c = new HdrCanvas(size, size);
  const half = size * 0.5;
  for (let y = 0; y < size; y++) {
    const ny = (y + 0.5 - half) / half;
    for (let x = 0; x < size; x++) {
      const nx = (x + 0.5 - half) / half;
      const r = Math.hypot(nx, ny);
      if (r >= 0.99 || r < 0.32) continue;
      const ang = Math.atan2(ny, nx);
      const turb = fbm2D(Math.cos(ang) * 3.5 + 2, Math.sin(ang) * 3.5 - 1, seed, 3);
      const ridge = ridgedFbm2D(nx * 5.0, ny * 5.0, seed + 29, 3);

      // Sharp leading white-hot compression front at r ≈ 0.87 + turbulent inner trailing wake
      const dFront = r - (0.86 + (turb - 0.5) * 0.035);
      const front = Math.exp(-Math.pow(dFront / (dFront > 0 ? 0.038 : 0.062), 2));
      const trail =
        r < 0.86
          ? smoothstep(0.46, 0.84, r) * smoothstep(0.92, 0.78, r) * (0.35 + 0.7 * ridge) * 0.68
          : 0;
      const val = front * 1.75 + trail;
      if (val > 0.004) {
        c.addLight(x, y, 1.0, 1.0, 1.0, val);
      }
    }
  }
  return c.toRgbaImage(0.3);
}

function renderBallLightning(size: number, seed: number): RgbaImage {
  const c = new HdrCanvas(size, size);
  const half = size * 0.5;
  const rng = makeRng(seed * 7331);

  for (let y = 0; y < size; y++) {
    const ny = (y + 0.5 - half) / half;
    for (let x = 0; x < size; x++) {
      const nx = (x + 0.5 - half) / half;
      const r = Math.hypot(nx, ny);
      if (r >= 0.99) continue;
      const plasma = warpedFbm2D(nx * 3.5, ny * 3.5, seed + 5, 1.1, 4);
      const outer = Math.exp(-Math.pow(r / 0.58, 2)) * (0.65 + 0.55 * plasma) * smoothstep(0.98, 0.65, r);
      const inner = Math.exp(-Math.pow(r / 0.28, 2));
      c.addLight(x, y, 0.62, 0.25, 1.0, outer * 0.95);
      c.addLight(x, y, 0.25, 0.82, 1.0, outer * 0.65 + inner * 1.1);
      c.addLight(x, y, 1.0, 1.0, 1.0, Math.exp(-Math.pow(r / 0.16, 2)) * 2.2);
    }
  }

  // 6 fractal plasma arcs crackling outward inside sphere
  for (let k = 0; k < 6; k++) {
    const a = (k / 6) * Math.PI * 2 + rng() * 0.35;
    const endR = half * (0.66 + rng() * 0.24);
    const pts = generateFractalPolyline(half, half, half + Math.cos(a) * endR, half + Math.sin(a) * endR, 3, 0.42, rng);
    for (let i = 0; i < pts.length - 1; i++) {
      const fade = 1 - (i / pts.length) * 0.55;
      c.drawGlowSegment(pts[i]!.x, pts[i]!.y, pts[i + 1]!.x, pts[i + 1]!.y, 1.0 * fade, 4.2 * fade, [1, 1, 1], [0.45, 0.78, 1], 1.45 * fade, 0.7);
    }
  }
  return c.toRgbaImage(0.36);
}

function renderBurnOverlay(size: number, seed: number): RgbaImage {
  const c = new HdrCanvas(size, size);
  const half = size * 0.5;
  const rng = makeRng(seed * 2089);

  for (let y = 0; y < size; y++) {
    const ny = (y + 0.5) / size; // 0 top, 1 bottom
    for (let x = 0; x < size; x++) {
      const nx = (x + 0.5 - half) / half; // -1..1
      const flameWidth = 0.28 + 0.48 * smoothstep(0.08, 0.85, ny);
      const warp = warpedFbm2D(nx * 2.8, ny * 3.6 - 1.5, seed, 1.0, 4);
      const ridge = ridgedFbm2D(nx * 4.2, ny * 4.2, seed + 37, 3);
      const envX = Math.exp(-Math.pow(nx / Math.max(0.12, flameWidth + (warp - 0.5) * 0.28), 2));
      const envY = smoothstep(0.06, 0.44, ny + (warp - 0.5) * 0.3) * smoothstep(0.95, 0.72, ny);
      const density = envX * envY * (0.48 + 0.85 * warp + 0.38 * ridge);
      if (density <= 0.03) continue;
      const col = evalColorRamp(
        [
          { t: 0.0, c: [0.85, 0.14, 0.02] },
          { t: 0.45, c: [1.0, 0.46, 0.05] },
          { t: 0.82, c: [1.0, 0.88, 0.32] },
          { t: 1.0, c: [1.0, 0.99, 0.88] },
        ],
        Math.min(1, density * 0.72),
      );
      c.addLight(x, y, col[0], col[1], col[2], density * 1.15);
    }
  }
  for (let i = 0; i < 10; i++) {
    c.splatGlow(half + (rng() - 0.5) * size * 0.55, size * (0.12 + rng() * 0.55), 2.5 + rng() * 2.5, [1, 0.85, 0.3], 1.2, 2.0);
  }
  return c.toRgbaImage(0.32);
}

function renderShockOverlay(size: number, seed: number): RgbaImage {
  const c = new HdrCanvas(size, size);
  const half = size * 0.5;
  const rng = makeRng(seed * 8191);

  // 4 mini fractal lightning arcs orbiting around the shocked zombie (hollow center)
  for (let k = 0; k < 4; k++) {
    const a1 = (k / 4) * Math.PI * 2 + 0.15;
    const a2 = a1 + Math.PI * 0.42;
    const r1 = half * (0.64 + rng() * 0.16);
    const r2 = half * (0.66 + rng() * 0.16);
    const pts = generateFractalPolyline(
      half + Math.cos(a1) * r1,
      half + Math.sin(a1) * r1,
      half + Math.cos(a2) * r2,
      half + Math.sin(a2) * r2,
      3,
      0.42,
      rng,
    );
    for (let i = 0; i < pts.length - 1; i++) {
      c.drawGlowSegment(pts[i]!.x, pts[i]!.y, pts[i + 1]!.x, pts[i + 1]!.y, 0.95, 4.4, [1, 1, 1], [0.62, 0.36, 1.0], 1.45);
    }
    c.splatStarGlint(pts[2]!.x, pts[2]!.y, 5.5, [0.82, 0.95, 1.0], 1.0, a1);
  }
  return c.toRgbaImage(0.34);
}

function renderBossShield(size: number): RgbaImage {
  const c = new HdrCanvas(size, size);
  const half = size * 0.5;
  const hexScale = 10.5;
  const sqrt3 = Math.sqrt(3);

  for (let y = 0; y < size; y++) {
    const ny = (y + 0.5 - half) / half;
    for (let x = 0; x < size; x++) {
      const nx = (x + 0.5 - half) / half;
      const r = Math.hypot(nx, ny);
      if (r >= 0.98) continue;

      // Spherical Fresnel energy rim: crystal-clear center, intense holographic rim
      const sphereR = Math.min(1, r / 0.91);
      const fresnel = Math.pow(sphereR, 3.2) * smoothstep(0.97, 0.89, r);
      const outerBloom = Math.exp(-Math.pow((r - 0.9) / 0.045, 2));

      // Procedural hexagonal grid mapped onto curved sphere surface
      const z = Math.sqrt(Math.max(0.05, 1 - sphereR * sphereR));
      const sx = (nx / (0.65 + 0.35 * z)) * hexScale;
      const sy = (ny / (0.65 + 0.35 * z)) * hexScale;
      const q = (2 / 3) * sx;
      const rr = (-1 / 3) * sx + (sqrt3 / 3) * sy;
      const s = -q - rr;
      let rq = Math.round(q);
      let rrr = Math.round(rr);
      let rs = Math.round(s);
      const dq = Math.abs(rq - q);
      const dr = Math.abs(rrr - rr);
      const ds = Math.abs(rs - s);
      if (dq > dr && dq > ds) rq = -rrr - rs;
      else if (dr > ds) rrr = -rq - rs;
      const hcx = 1.5 * rq;
      const hcy = sqrt3 * (rrr + rq * 0.5);
      const hx = Math.abs(sx - hcx);
      const hy = Math.abs(sy - hcy);
      const hexDist = Math.max(hx, hx * 0.5 + hy * (sqrt3 * 0.5));
      const hexLine = smoothstep(0.76, 0.87, hexDist) * (0.14 + 0.86 * fresnel);

      // Subtle top-left specular crescent highlight
      const spec = Math.exp(-Math.pow(Math.hypot(nx + 0.42, ny + 0.45) / 0.34, 2)) * 0.55 * smoothstep(0.95, 0.72, r);
      const val = fresnel * 0.82 + outerBloom * 1.35 + hexLine * 0.55 + spec;
      if (val > 0.005) {
        c.addLight(x, y, 0.25, 0.82, 1.0, fresnel * 0.85 + hexLine * 0.65);
        c.addLight(x, y, 0.86, 0.97, 1.0, outerBloom * 1.45 + spec * 0.9);
      }
    }
  }
  return c.toRgbaImage(0.32);
}

function renderSoftGlow(size: number): RgbaImage {
  const c = new HdrCanvas(size, size);
  const half = size * 0.5;
  for (let y = 0; y < size; y++) {
    const ny = (y + 0.5 - half) / half;
    for (let x = 0; x < size; x++) {
      const nx = (x + 0.5 - half) / half;
      const r = Math.hypot(nx, ny);
      if (r >= 0.99) continue;
      // Silky Gaussian + smooth radial cutoff (zero banding, zero edge clipping)
      const g = Math.exp(-r * r * 4.4) * smoothstep(0.98, 0.55, r);
      const outA = Math.min(1, g);
      c.overBase(x, y, 1, 1, 1, outA);
    }
  }
  return c.toRgbaImage(0);
}

function renderShadowEllipse(w: number, h: number): RgbaImage {
  const c = new HdrCanvas(w, h);
  const rx = w * 0.48;
  const ry = h * 0.46;
  const cx = w * 0.5;
  const cy = h * 0.5;
  for (let y = 0; y < h; y++) {
    const ny = (y + 0.5 - cy) / ry;
    for (let x = 0; x < w; x++) {
      const nx = (x + 0.5 - cx) / rx;
      const r = Math.hypot(nx, ny);
      if (r >= 1) continue;
      const a = 0.76 * Math.exp(-r * r * 2.35) * smoothstep(1.0, 0.58, r);
      c.overBase(x, y, 0.015, 0.025, 0.05, a);
    }
  }
  return c.toRgbaImage(0);
}

function renderEnergyBeam(w: number, h: number, orbital: boolean, seed: number): RgbaImage {
  const c = new HdrCanvas(w, h);
  const cx = w * 0.5;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const nx = Math.abs(x + 0.5 - cx) / (w * 0.5);
      if (nx >= 0.99) continue;
      const turb = 0.84 + 0.32 * ridgedFbm2D(nx * 4.5, y * 0.06, seed, 3);
      const edgeFade = smoothstep(0.99, 0.75, nx);
      const outer = Math.exp(-Math.pow(nx / 0.52, 2)) * edgeFade * turb;
      const mid = Math.exp(-Math.pow(nx / 0.28, 2)) * edgeFade;
      const core = Math.exp(-Math.pow(nx / 0.12, 2)) * edgeFade;
      if (orbital) {
        c.addLight(x, y, 0.72, 0.25, 0.96, outer * 0.9);
        c.addLight(x, y, 1.0, 0.78, 0.32, mid * 1.25);
        c.addLight(x, y, 1.0, 1.0, 1.0, core * 2.2);
      } else {
        c.addLight(x, y, 0.95, 0.32, 0.68, outer * 1.05);
        c.addLight(x, y, 1.0, 0.68, 0.88, mid * 1.15);
        c.addLight(x, y, 1.0, 1.0, 1.0, core * 2.2);
      }
    }
  }
  return c.toRgbaImage(0.34);
}

function renderBeamCap(size: number, seed: number): RgbaImage {
  const c = new HdrCanvas(size, size);
  const half = size * 0.5;
  for (let y = 0; y < size; y++) {
    const ny = (y + 0.5 - half) / half;
    for (let x = 0; x < size; x++) {
      const nx = (x + 0.5 - half) / half;
      const r = Math.hypot(nx, ny);
      if (r >= 0.98) continue;
      const turb = 0.8 + 0.35 * fbm2D(nx * 4.0, ny * 4.0, seed, 3);
      const outer = Math.exp(-Math.pow(r / 0.54, 2)) * smoothstep(0.98, 0.62, r) * turb;
      const core = Math.exp(-Math.pow(r / 0.22, 2));
      c.addLight(x, y, 0.98, 0.42, 0.74, outer * 1.15);
      c.addLight(x, y, 1.0, 1.0, 1.0, core * 2.2);
    }
  }
  return c.toRgbaImage(0.35);
}

function renderOrdnanceBomb(
  w: number,
  h: number,
  bodyCol: Rgb,
  bandCol: Rgb,
  glowCol: Rgb,
): RgbaImage {
  const c = new HdrCanvas(w, h);
  const cx = w * 0.5;
  const cy = h * 0.56;
  c.splatGlow(cx, cy, w * 0.48, glowCol, 0.72, 2.2);

  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const px = x + 0.5;
      const py = y + 0.5;
      // Tail stabilizer fins at top (bomb drops downward or faces velocity)
      if (py >= 5 && py <= 18) {
        const finW = 3 + ((py - 5) / 13) * 10;
        if (Math.abs(px - cx) <= finW) {
          const sh = 0.55 + 0.45 * (1 - Math.abs(px - cx) / finW);
          c.overBase(x, y, 0.28 * sh, 0.34 * sh, 0.42 * sh, 0.96);
        }
      }
      // Shaded ovoid bomb casing
      const ex = (px - cx) / 12.5;
      const ey = (py - cy) / 18.5;
      const er = Math.hypot(ex, ey);
      if (er <= 1.06) {
        const cov = smoothstep(1.06, 0.92, er);
        const nz = Math.sqrt(Math.max(0, 1 - Math.min(1, er * er)));
        const diff = 0.36 + 0.64 * Math.max(0, -ex * 0.42 - ey * 0.32 + nz * 0.85);
        const spec = Math.pow(Math.max(0, -ex * 0.5 - ey * 0.4 + nz * 0.78), 10);
        const isBand = Math.abs(py - (cy - 2)) < 3.6;
        const base = isBand ? bandCol : bodyCol;
        c.overBase(x, y, base[0] * diff + spec * 0.5, base[1] * diff + spec * 0.5, base[2] * diff + spec * 0.5, cov);
        if (isBand) {
          c.addLight(x, y, glowCol[0], glowCol[1], glowCol[2], cov * nz * 0.75);
        }
      }
    }
  }
  c.splatGlow(cx, cy + 12, 5.5, [1, 0.98, 0.9], 1.1, 2.0);
  return c.toRgbaImage(0.3);
}

function renderEnemySpit(size: number, seed: number): RgbaImage {
  const c = new HdrCanvas(size, size);
  const half = size * 0.5;
  for (let y = 0; y < size; y++) {
    const ny = (y + 0.5 - half) / half;
    for (let x = 0; x < size; x++) {
      const nx = (x + 0.5 - half) / half;
      const r = Math.hypot(nx, ny);
      if (r >= 0.98) continue;
      const blob = fbm2D(nx * 3.5 + 1.2, ny * 3.5 - 0.8, seed, 3);
      const rEff = r + (blob - 0.5) * 0.16;
      const halo = Math.exp(-Math.pow(r / 0.56, 2)) * smoothstep(0.96, 0.6, r);
      c.addLight(x, y, 0.45, 0.86, 0.1, halo * 0.78);
      if (rEff < 0.58) {
        const cov = smoothstep(0.58, 0.46, rEff);
        const inner = Math.exp(-Math.pow(r / 0.32, 2));
        c.overBase(x, y, 0.25, 0.58, 0.06, cov * 0.92);
        c.addLight(x, y, 0.78, 1.0, 0.35, cov * (0.35 + inner * 1.1));
      }
    }
  }
  c.splatGlow(half - 4, half - 4, 5.5, [0.95, 1.0, 0.78], 1.15, 2.0);
  return c.toRgbaImage(0.28);
}

function renderEnemyVolt(size: number, seed: number): RgbaImage {
  const c = new HdrCanvas(size, size);
  const half = size * 0.5;
  const rng = makeRng(seed * 4871);
  for (let y = 0; y < size; y++) {
    const ny = (y + 0.5 - half) / half;
    for (let x = 0; x < size; x++) {
      const nx = (x + 0.5 - half) / half;
      const r = Math.hypot(nx, ny);
      if (r >= 0.98) continue;
      const halo = Math.exp(-Math.pow(r / 0.52, 2)) * smoothstep(0.96, 0.6, r);
      const core = Math.exp(-Math.pow(r / 0.22, 2));
      c.addLight(x, y, 0.72, 0.2, 0.98, halo * 1.15);
      c.addLight(x, y, 1.0, 0.82, 1.0, core * 2.0);
    }
  }
  for (let k = 0; k < 4; k++) {
    const a = (k / 4) * Math.PI * 2 + 0.4;
    const pts = generateFractalPolyline(half, half, half + Math.cos(a) * half * 0.78, half + Math.sin(a) * half * 0.78, 2, 0.4, rng);
    for (let i = 0; i < pts.length - 1; i++) {
      c.drawGlowSegment(pts[i]!.x, pts[i]!.y, pts[i + 1]!.x, pts[i + 1]!.y, 0.8, 3.0, [1, 1, 1], [0.85, 0.4, 1], 1.35, 0.6);
    }
  }
  return c.toRgbaImage(0.34);
}

function renderParticlesAndBasics(): AtlasEntrySpec[] {
  // Glowing molten ember particle
  const ember = new HdrCanvas(32, 32);
  ember.splatGlow(16, 16, 14, [1.0, 0.92, 0.72], 1.15, 2.4);
  ember.splatGlow(16, 16, 6.5, [1.0, 1.0, 1.0], 1.8, 1.8);

  // Faceted crystalline shard particle (white-tinted so Pixi tint works cleanly!)
  const shard = new HdrCanvas(32, 32);
  for (let y = 0; y < 32; y++) {
    for (let x = 0; x < 32; x++) {
      const nx = (x + 0.5 - 16) / 13;
      const ny = (y + 0.5 - 16) / 14;
      const d = Math.abs(nx) * 1.25 + Math.abs(ny + nx * 0.18);
      if (d <= 1.06) {
        const cov = smoothstep(1.06, 0.88, d);
        const lit = nx < 0 ? 1.0 : 0.72;
        shard.overBase(x, y, lit, lit, 1.0, cov * 0.92);
        const ridge = Math.exp(-Math.pow(nx / 0.16, 2)) * cov;
        shard.addLight(x, y, 1, 1, 1, ridge * 0.95);
      }
    }
  }

  // Sharp luminous tapered spark streak
  const spark = new HdrCanvas(48, 16);
  spark.drawGlowSegment(5, 8, 43, 8, 1.4, 4.2, [1, 1, 1], [1, 0.96, 0.9], 1.7, 0.3);

  // Billowing FBM volumetric smoke puff
  const smoke = new HdrCanvas(64, 64);
  for (let y = 0; y < 64; y++) {
    const ny = (y + 0.5 - 32) / 30;
    for (let x = 0; x < 64; x++) {
      const nx = (x + 0.5 - 32) / 30;
      const r = Math.hypot(nx, ny);
      if (r >= 0.98) continue;
      const puff = warpedFbm2D(nx * 2.5 + 3.1, ny * 2.5 - 1.4, 709, 0.85, 4);
      const a = smoothstep(0.96, 0.25, r + (puff - 0.5) * 0.34) * (0.42 + 0.52 * puff) * 0.78;
      const shade = 0.72 + 0.24 * puff - ny * 0.1;
      smoke.overBase(x, y, shade, shade, shade + 0.03, a);
    }
  }

  // Solid 16×16 white pixel
  const pw = new Uint8Array(16 * 16 * 4);
  pw.fill(255);

  return [
    { name: 'fx_particle_ember', w: 32, h: 32, image: ember.toRgbaImage(0.3) },
    { name: 'fx_particle_shard', w: 32, h: 32, image: shard.toRgbaImage(0.25) },
    { name: 'fx_particle_spark', w: 48, h: 16, image: spark.toRgbaImage(0.32) },
    { name: 'fx_particle_smoke', w: 64, h: 64, image: smoke.toRgbaImage(0) },
    { name: 'pixel_white', w: 16, h: 16, image: { w: 16, h: 16, data: pw } },
  ];
}

// ----------------------------------------------------------------------------
// 8. NEW 2.5D Battlefield Detail Textures: Scorch Decal, Frost Decal, Shell Casing
// ----------------------------------------------------------------------------
function renderDecalScorch(size: number, seed: number): RgbaImage {
  const c = new HdrCanvas(size, size);
  const half = size * 0.5;
  const rng = makeRng(seed * 6421);

  // Irregular FBM-warped charred soot blast mark with radial scorch rays
  for (let y = 0; y < size; y++) {
    const ny = (y + 0.5 - half) / half;
    for (let x = 0; x < size; x++) {
      const nx = (x + 0.5 - half) / half;
      const r = Math.hypot(nx, ny);
      if (r >= 0.98) continue;

      const ang = Math.atan2(ny, nx);
      const blastRay = Math.pow(0.5 + 0.5 * Math.cos(ang * 11 + noise2D(nx * 3, ny * 3, seed) * 2.5), 2.0);
      const sootFbm = warpedFbm2D(nx * 3.4 + 2.2, ny * 3.4 - 1.8, seed + 17, 0.95, 4);
      const pit = Math.exp(-Math.pow(r / 0.36, 2));
      const stain = smoothstep(0.94, 0.2, r + (sootFbm - 0.5) * 0.28 - blastRay * 0.14);

      const alpha = Math.min(0.88, pit * 0.72 + stain * (0.48 + 0.34 * sootFbm));
      if (alpha > 0.01) {
        const charcoal = 0.04 + 0.05 * sootFbm * (1 - pit * 0.7);
        c.overBase(x, y, charcoal * 1.15, charcoal * 0.98, charcoal * 0.88, alpha);
      }

      // Faint cooling ember glow deep inside the center crater fissures
      if (r < 0.42) {
        const crack = ridgedFbm2D(nx * 6.0, ny * 6.0, seed + 71, 3);
        const ember = Math.pow(crack, 5.2) * Math.exp(-Math.pow(r / 0.28, 2));
        if (ember > 0.04) {
          c.addLight(x, y, 0.98, 0.34, 0.04, ember * 1.15);
        }
      }
    }
  }

  // 7 jagged charred asphalt fracture lines radiating from blast crater
  for (let k = 0; k < 7; k++) {
    const a = (k / 7) * Math.PI * 2 + (rng() - 0.5) * 0.35;
    const endR = half * (0.58 + rng() * 0.32);
    const pts = generateFractalPolyline(half, half, half + Math.cos(a) * endR, half + Math.sin(a) * endR, 3, 0.26, rng);
    for (let i = 0; i < pts.length - 1; i++) {
      const a0 = pts[i]!;
      const b0 = pts[i + 1]!;
      const fade = 1 - i / pts.length;
      const minX = Math.max(0, Math.floor(Math.min(a0.x, b0.x) - 3));
      const maxX = Math.min(size - 1, Math.ceil(Math.max(a0.x, b0.x) + 3));
      const minY = Math.max(0, Math.floor(Math.min(a0.y, b0.y) - 3));
      const maxY = Math.min(size - 1, Math.ceil(Math.max(a0.y, b0.y) + 3));
      for (let py = minY; py <= maxY; py++) {
        for (let px = minX; px <= maxX; px++) {
          const { dist } = distToSegment(px + 0.5, py + 0.5, a0.x, a0.y, b0.x, b0.y);
          const crackW = 1.6 * fade + 0.5;
          if (dist < crackW + 1.2) {
            const cov = smoothstep(crackW + 1.2, crackW * 0.2, dist) * fade * 0.92;
            c.overBase(px, py, 0.02, 0.02, 0.025, cov);
          }
        }
      }
    }
  }
  return c.toRgbaImage(0.24);
}

function renderDecalFrost(size: number, seed: number): RgbaImage {
  const c = new HdrCanvas(size, size);
  const half = size * 0.5;
  const rng = makeRng(seed * 7703);

  // Translucent hoarfrost crystal bed on asphalt
  for (let y = 0; y < size; y++) {
    const ny = (y + 0.5 - half) / half;
    for (let x = 0; x < size; x++) {
      const nx = (x + 0.5 - half) / half;
      const r = Math.hypot(nx, ny);
      if (r >= 0.98) continue;

      const frost = warpedFbm2D(nx * 3.8 + 1.5, ny * 3.8 - 2.1, seed + 13, 0.9, 4);
      const crystal = ridgedFbm2D(nx * 5.6, ny * 5.6, seed + 47, 3);
      const mask = smoothstep(0.94, 0.24, r + (frost - 0.5) * 0.26);
      if (mask <= 0.01) continue;

      const iceAlpha = mask * (0.26 + 0.36 * frost) * (0.65 + 0.35 * Math.exp(-r * r * 1.4));
      c.overBase(x, y, 0.32, 0.72, 0.95, iceAlpha);
      c.addLight(x, y, 0.62, 0.92, 1.0, mask * Math.pow(crystal, 3.0) * 0.65);
    }
  }

  // 8 branching white-cyan crystalline ice fracture cracks radiating from freeze center
  for (let k = 0; k < 8; k++) {
    const a = (k / 8) * Math.PI * 2 + (rng() - 0.5) * 0.28;
    const endR = half * (0.62 + rng() * 0.28);
    const pts = generateFractalPolyline(half, half, half + Math.cos(a) * endR, half + Math.sin(a) * endR, 3, 0.25, rng);
    for (let i = 0; i < pts.length - 1; i++) {
      const fade = 1 - (i / pts.length) * 0.65;
      c.drawGlowSegment(
        pts[i]!.x,
        pts[i]!.y,
        pts[i + 1]!.x,
        pts[i + 1]!.y,
        0.75 * fade,
        2.4 * fade,
        [0.95, 0.99, 1.0],
        [0.32, 0.8, 1.0],
        0.95 * fade,
        0.75,
      );
    }
    // Delicate side frost fork
    if (pts.length > 4) {
      const root = pts[3]!;
      const fa = a + (k % 2 === 0 ? 0.55 : -0.55);
      c.drawGlowSegment(
        root.x,
        root.y,
        root.x + Math.cos(fa) * 14,
        root.y + Math.sin(fa) * 14,
        0.55,
        1.8,
        [0.9, 0.98, 1.0],
        [0.38, 0.82, 1.0],
        0.72,
        0.4,
      );
    }
  }

  for (let i = 0; i < 12; i++) {
    const rad = Math.sqrt(rng()) * half * 0.72;
    const ang = rng() * Math.PI * 2;
    c.splatStarGlint(half + Math.cos(ang) * rad, half + Math.sin(ang) * rad, 3.5 + rng() * 3.5, [0.92, 0.99, 1.0], 0.85, rng() * Math.PI);
  }
  return c.toRgbaImage(0.28);
}

function renderShellCasing(w: number, h: number): RgbaImage {
  const c = new HdrCanvas(w, h);
  const cy = h * 0.5;
  for (let y = 0; y < h; y++) {
    const py = y + 0.5;
    for (let x = 0; x < w; x++) {
      const px = x + 0.5;
      // Cartridge spans x = 3..21: extractor rim at 3..5.5, neck groove 5.5..7, brass cylinder 7..20.5
      if (px < 2.2 || px > w - 2.2) continue;
      const isRim = px < 5.6;
      const isGroove = px >= 5.6 && px < 7.0;
      const isNeck = px > w - 5.2;
      const halfThick = isRim ? 3.5 : isGroove ? 2.5 : isNeck ? 2.75 : 3.25;
      const dy = (py - cy) / halfThick;
      const ady = Math.abs(dy);
      if (ady > 1.18) continue;

      const edgeX = Math.min(px - 2.2, w - 2.2 - px);
      const cov = smoothstep(1.18, 0.85, ady) * smoothstep(0, 1.1, edgeX);
      // Cylindrical metallic brass gradient: dark bronze underside -> rich gold -> razor white-gold highlight band
      const spec = Math.exp(-Math.pow((dy + 0.36) / 0.24, 2));
      const midGold = Math.exp(-Math.pow((dy + 0.05) / 0.65, 2));
      const shadowMul = isGroove ? 0.55 : isNeck ? 0.82 : 1.0;

      const r = Math.min(1, (0.34 + 0.58 * midGold + 0.45 * spec) * shadowMul);
      const g = Math.min(1, (0.2 + 0.48 * midGold + 0.45 * spec) * shadowMul);
      const b = Math.min(1, (0.04 + 0.1 * midGold + 0.36 * spec) * shadowMul);
      c.overBase(x, y, r, g, b, cov);
      if (spec > 0.35) {
        c.addLight(x, y, 1.0, 0.96, 0.72, spec * cov * 0.55);
      }
    }
  }
  return c.toRgbaImage(0.2);
}

// ============================================================================
// High-Craft Light-Painted VFX Sprites (Volumetric Pixel FBM + Fractal Engine)
// ============================================================================

const INK = '#131722';

function svgWrap(w: number, h: number, body: string, defs = ''): string {
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}">
  <defs>${defs}</defs>
  ${body}
</svg>`;
}

function makeWallDamageOverlaySvg(state: 'damaged' | 'critical'): string {
  if (state === 'damaged') {
    return svgWrap(
      540,
      118,
      `<!-- Soft-feathered scorch craters, cracked armor seams & amber fence sparks -->
       <ellipse cx="116" cy="64" rx="44" ry="24" fill="url(#wdSc)"/>
       <ellipse cx="382" cy="70" rx="38" ry="20" fill="url(#wdSc)"/>
       <ellipse cx="256" cy="54" rx="28" ry="16" fill="url(#wdSc)" opacity="0.7"/>
       <path d="M98,42 L114,62 L106,82 L126,98 M114,62 L134,58" fill="none" stroke="#090b10" stroke-width="3.6" stroke-linecap="round" stroke-linejoin="round"/>
       <path d="M368,48 L384,70 L374,94 M384,70 L404,76" fill="none" stroke="#090b10" stroke-width="3.4" stroke-linecap="round"/>
       <path d="M248,38 L260,56 L252,74" fill="none" stroke="#090b10" stroke-width="2.8" stroke-linecap="round"/>
       <!-- Hot sparks & amber warning tint on fence nodes -->
       <path d="M114,62 L128,48 M116,66 L132,74 M384,68 L398,54" stroke="#fb923c" stroke-width="2.2" stroke-linecap="round" opacity="0.9"/>
       <circle cx="116" cy="62" r="7" fill="url(#wdSp)"/>
       <circle cx="384" cy="70" r="6" fill="url(#wdSp)"/>
       <rect x="0" y="34" width="540" height="20" fill="#f59e0b" opacity="0.14"/>`,
      `<radialGradient id="wdSc" cx="50%" cy="50%" r="50%"><stop offset="0%" stop-color="#05070c" stop-opacity="0.72"/><stop offset="55%" stop-color="#090b10" stop-opacity="0.4"/><stop offset="100%" stop-color="#090b10" stop-opacity="0"/></radialGradient>
       <radialGradient id="wdSp" cx="50%" cy="50%" r="50%"><stop offset="0%" stop-color="#fef08a"/><stop offset="50%" stop-color="#fb923c" stop-opacity="0.8"/><stop offset="100%" stop-color="#f97316" stop-opacity="0"/></radialGradient>`,
    );
  }
  return svgWrap(
    540,
    118,
    `<!-- Severe structural breaches, glowing red fissures & emergency alert wash -->
     <rect x="0" y="0" width="540" height="118" fill="#dc2626" opacity="0.16"/>
     <ellipse cx="102" cy="68" rx="54" ry="28" fill="url(#wcSc)"/>
     <ellipse cx="268" cy="64" rx="58" ry="30" fill="url(#wcSc)"/>
     <ellipse cx="428" cy="70" rx="50" ry="26" fill="url(#wcSc)"/>
     <!-- Deep jagged fractures -->
     <path d="M74,34 L100,66 L86,96 L116,110 M100,66 L132,56 M240,32 L268,62 L250,98 M268,62 L302,72 M404,36 L428,68 L414,102 M428,68 L458,60" fill="none" stroke="#050608" stroke-width="4.8" stroke-linecap="round" stroke-linejoin="round"/>
     <!-- Molten/red alarm cracks -->
     <path d="M82,42 L100,66 L90,90 M248,40 L268,62 L256,88 M410,44 L428,68 L418,92" fill="none" stroke="#ef4444" stroke-width="2.4" stroke-linecap="round" opacity="0.92"/>
     <path d="M98,66 L118,52 M268,62 L286,48 M428,68 L444,54" stroke="#fef08a" stroke-width="2" stroke-linecap="round" opacity="0.9"/>
     <!-- Red alert fence glow -->
     <rect x="0" y="34" width="540" height="22" fill="#ef4444" opacity="0.28"/>`,
    `<radialGradient id="wcSc" cx="50%" cy="50%" r="50%"><stop offset="0%" stop-color="#040508" stop-opacity="0.88"/><stop offset="52%" stop-color="#070709" stop-opacity="0.52"/><stop offset="100%" stop-color="#070709" stop-opacity="0"/></radialGradient>`,
  );
}

function makeMuzzleFlash(f: number): AtlasEntrySpec {
  return {
    name: `muzzle_flash_${f}`,
    w: 96,
    h: 112,
    image: renderMuzzleFlash(96, 112, f),
    anchor: { x: 0.5, y: 0.78 },
  };
}

function makeCompatTurretStubs(): AtlasEntrySpec[] {
  // Compact compatibility frames required by atlasManifest (BattleScene renders hand-drawn hero_* sprites)
  const makeStub = (name: string, accent: string): AtlasEntrySpec => ({
    name,
    w: 64,
    h: 64,
    svg: svgWrap(
      64,
      64,
      `<circle cx="32" cy="34" r="22" fill="#334155" stroke="${INK}" stroke-width="3"/>
       <rect x="26" y="6" width="12" height="32" rx="4" fill="${accent}" stroke="${INK}" stroke-width="2.5"/>`,
    ),
  });
  return [
    {
      name: 'turret_base',
      w: 64,
      h: 64,
      svg: svgWrap(
        64,
        64,
        `<circle cx="32" cy="32" r="26" fill="#1e293b" stroke="${INK}" stroke-width="3"/>
         <circle cx="32" cy="32" r="14" fill="#475569" stroke="${INK}" stroke-width="2"/>`,
      ),
    },
    makeStub('gun_standard_rifle', '#f59e0b'),
    makeStub('gun_twin_gatling', '#facc15'),
    makeStub('gun_pulse_carbine', '#38bdf8'),
    makeStub('gun_frostfire_twin', '#fb923c'),
  ];
}

function makeProjectilesAndVfx(vfxSheet: RgbaImage): AtlasEntrySpec[] {
  const list: AtlasEntrySpec[] = [];

  // 1. Razor-sharp high-velocity glowing tracer needles (22×92, ZERO oval jellybeans!)
  list.push(
    {
      name: 'proj_bullet_physical',
      w: 22,
      h: 92,
      image: renderTracerNeedle(22, 92, [0.94, 0.36, 0.04], [1.0, 0.78, 0.16], [1.0, 0.99, 0.92], { seed: 101 }),
    },
    {
      name: 'proj_bullet_fire',
      w: 22,
      h: 92,
      image: renderTracerNeedle(22, 92, [0.92, 0.14, 0.03], [1.0, 0.46, 0.06], [1.0, 0.97, 0.76], { seed: 103 }),
    },
    {
      name: 'proj_bullet_ice',
      w: 22,
      h: 92,
      image: renderTracerNeedle(22, 92, [0.02, 0.5, 0.9], [0.24, 0.82, 1.0], [0.96, 0.99, 1.0], { seed: 107 }),
    },
    {
      name: 'proj_bullet_electric',
      w: 22,
      h: 92,
      image: renderTracerNeedle(22, 92, [0.54, 0.16, 0.92], [0.78, 0.5, 1.0], [0.98, 0.95, 1.0], { seed: 109 }),
    },
    {
      name: 'proj_bullet_gatling',
      w: 22,
      h: 92,
      image: renderTracerNeedle(22, 92, [0.9, 0.48, 0.03], [1.0, 0.85, 0.12], [1.0, 1.0, 0.95], { seed: 113 }),
    },
    {
      name: 'proj_bullet_pulse',
      w: 22,
      h: 92,
      image: renderTracerNeedle(22, 92, [0.02, 0.54, 0.9], [0.18, 0.88, 0.98], [0.97, 1.0, 1.0], { pulseRing: true, seed: 127 }),
    },
    {
      name: 'proj_bullet_frostfire',
      w: 22,
      h: 92,
      image: renderTracerNeedle(22, 92, [0.2, 0.72, 1.0], [1.0, 0.5, 0.1], [1.0, 1.0, 1.0], { dualHelix: true, seed: 131 }),
    },
    {
      name: 'proj_bullet_split',
      w: 22,
      h: 92,
      image: renderTracerNeedle(22, 92, [0.94, 0.36, 0.04], [1.0, 0.76, 0.18], [1.0, 1.0, 0.95], { compact: true, seed: 137 }),
    },
  );

  // 2. High-speed luminous wind blade, glowing thermobaric warhead (56×116), sculpted dry-ice lance (56×116)
  list.push(
    { name: 'proj_wind_blade', w: 104, h: 56, image: renderWindBlade(104, 56, 211) },
    { name: 'proj_thermobaric', w: 56, h: 116, image: renderThermobaricWarhead(56, 116, 223) },
    { name: 'proj_dry_ice', w: 56, h: 116, image: renderDryIceLance(56, 116, 227) },
  );

  // 3. Drone bombs & enemy projectiles (volumetric shaded + glowing)
  list.push(
    { name: 'proj_drone_bomb', w: 48, h: 64, image: renderOrdnanceBomb(48, 64, [0.42, 0.48, 0.56], [0.98, 0.8, 0.12], [1.0, 0.72, 0.14]) },
    { name: 'proj_napalm_bomb', w: 48, h: 64, image: renderOrdnanceBomb(48, 64, [0.76, 0.16, 0.12], [1.0, 0.92, 0.42], [1.0, 0.46, 0.08]) },
    { name: 'proj_cryo_bomb', w: 48, h: 64, image: renderOrdnanceBomb(48, 64, [0.08, 0.52, 0.82], [0.88, 0.97, 1.0], [0.24, 0.78, 1.0]) },
    { name: 'proj_enemy_spit', w: 48, h: 48, image: renderEnemySpit(48, 251) },
    { name: 'proj_enemy_volt', w: 56, h: 56, image: renderEnemyVolt(56, 257) },
  );

  // 4. 3 Fractal Branching Electric Arcs (256 × 72) + 4-Frame Sky EMP Lightning Pillar (112 × 320)
  list.push(
    { name: 'arc_0', w: 256, h: 72, image: renderFractalArc(256, 72, 307), anchor: { x: 0, y: 0.5 } },
    { name: 'arc_1', w: 256, h: 72, image: renderFractalArc(256, 72, 419), anchor: { x: 0, y: 0.5 } },
    { name: 'arc_2', w: 256, h: 72, image: renderFractalArc(256, 72, 541), anchor: { x: 0, y: 0.5 } },
    ...([0, 1, 2, 3] as const).map((f) => ({
      name: `fx_emp_pillar_${f}`,
      w: 112,
      h: 320,
      image: renderEmpPillarFrame(112, 320, f),
      anchor: { x: 0.5, y: 0.91 },
    })),
  );

  // 5. Hand-Painted 3/4 Perspective Upright Tornado Funnels (168×192 × 6 seamless helical frames each)
  const windCutout = extractBlackBgVfx(sliceGrid(vfxSheet, 2, 2, 0, 0));
  const fireCutout = extractBlackBgVfx(sliceGrid(vfxSheet, 2, 2, 1, 0));
  const iceCutout = extractBlackBgVfx(sliceGrid(vfxSheet, 2, 2, 0, 1));
  const explosionCutout = extractBlackBgVfx(sliceGrid(vfxSheet, 2, 2, 1, 1));

  for (let f = 0; f < 6; f++) {
    list.push(
      {
        name: `haz_cyclone_${f}`,
        w: 168,
        h: 192,
        image: renderTornadoFrame(windCutout, 168, 192, f, 6, 'wind'),
        anchor: { x: 0.5, y: 0.86 },
      },
      {
        name: `haz_fire_tornado_${f}`,
        w: 168,
        h: 192,
        image: renderTornadoFrame(fireCutout, 168, 192, f, 6, 'fire'),
        anchor: { x: 0.5, y: 0.86 },
      },
      {
        name: `haz_blizzard_vortex_${f}`,
        w: 168,
        h: 192,
        image: renderTornadoFrame(iceCutout, 168, 192, f, 6, 'ice'),
        anchor: { x: 0.5, y: 0.86 },
      },
    );
  }

  // 6. Ground Fire Sea, Scorched Molten Tracks, Cryo Mist, Fractal Ball Lightning
  list.push(
    { name: 'haz_fire_zone', w: 144, h: 144, image: renderFireZone(144, 701) },
    { name: 'haz_scorched_trail', w: 136, h: 136, image: renderScorchedTrail(136, 719) },
    { name: 'haz_cryo_mist', w: 144, h: 144, image: renderCryoMist(144, 733) },
    { name: 'haz_ball_lightning', w: 120, h: 120, image: renderBallLightning(120, 751) },
  );

  // 7. Volumetric Energy Beams
  list.push(
    { name: 'beam_segment', w: 64, h: 128, image: renderEnergyBeam(64, 128, false, 811) },
    { name: 'beam_orbital', w: 96, h: 128, image: renderEnergyBeam(96, 128, true, 823) },
    { name: 'beam_cap', w: 96, h: 96, image: renderBeamCap(96, 829) },
  );

  // 8. Volumetric Status Overlays (Translucent Ice Cage, Flames, Fractal Shock, Fresnel Hex Shield)
  list.push(
    { name: 'fx_ice_shell', w: 128, h: 128, image: renderIceShell(128, 907) },
    { name: 'fx_burn', w: 96, h: 96, image: renderBurnOverlay(96, 919) },
    { name: 'fx_shock', w: 112, h: 112, image: renderShockOverlay(112, 929) },
    { name: 'fx_boss_shield', w: 168, h: 168, image: renderBossShield(168) },
  );

  // 9. Silky Gaussian Soft Glow, Ground Shadow, Tactical Focus Reticle
  list.push(
    { name: 'fx_glow_soft', w: 96, h: 96, image: renderSoftGlow(96) },
    { name: 'shadow_ellipse', w: 96, h: 48, image: renderShadowEllipse(96, 48) },
    {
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
    },
  );

  // 10. Volumetric Shockwave Ring, 8-Frame Fire Explosion Flipbook & 4-Frame Ice Burst
  // (Legacy `fx_explosion_glow` aliases peak frame `fx_exp_2` at zero extra atlas bytes)
  list.push(
    { name: 'fx_ring_shockwave', w: 176, h: 176, image: renderShockwaveRing(176, 953) },
    ...([0, 1, 2, 3, 4, 5, 6, 7] as const).map((f) => ({
      name: `fx_exp_${f}`,
      w: 160,
      h: 160,
      image: renderExplosionFlipbookFrame(explosionCutout, 160, f),
      anchor: { x: 0.5, y: 0.5 },
    })),
    ...([0, 1, 2, 3] as const).map((f) => ({
      name: `fx_ice_burst_${f}`,
      w: 144,
      h: 144,
      image: renderIceBurstFrame(144, f),
      anchor: { x: 0.5, y: 0.5 },
    })),
  );

  // 10B. Core Companion Pet Rig Ornaments (Perspective Elemental Ring + Floating Golden Hex Buckler)
  list.push(
    { name: 'fx_pet_ring', w: 96, h: 96, image: renderPetRing(96), anchor: { x: 0.5, y: 0.5 } },
    { name: 'fx_pet_buckler', w: 40, h: 52, image: renderPetBuckler(40, 52), anchor: { x: 0.5, y: 0.5 } },
  );

  // 11. NEW 2.5D Battlefield Detail Decals & Spent Brass Shell Casing
  list.push(
    { name: 'fx_decal_scorch', w: 128, h: 128, image: renderDecalScorch(128, 1009) },
    { name: 'fx_decal_frost', w: 128, h: 128, image: renderDecalFrost(128, 1019) },
    { name: 'fx_shell_casing', w: 24, h: 12, image: renderShellCasing(24, 12) },
  );

  // 12. Volumetric Particles + pixel_white
  list.push(...renderParticlesAndBasics());

  return list;
}

// ============================================================================
// MaxRects Best-Short-Side-Fit (BSSF) 2D Bin Packer (2048 × 2048)
// ============================================================================

interface FreeRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

function packSpecs(specs: readonly AtlasEntrySpec[], atlasSize: number, pad: number): PackedRect[] {
  // Sort by max side descending, then area descending for optimal BSSF packing density
  const sorted = [...specs].sort(
    (a, b) => Math.max(b.w, b.h) - Math.max(a.w, a.h) || b.w * b.h - a.w * a.h,
  );
  const packed: PackedRect[] = [];
  let freeRects: FreeRect[] = [{ x: pad, y: pad, w: atlasSize - pad, h: atlasSize - pad }];

  for (const spec of sorted) {
    const reqW = spec.w + pad;
    const reqH = spec.h + pad;

    let bestIndex = -1;
    let bestShortSide = Infinity;
    let bestLongSide = Infinity;
    let bestY = Infinity;

    for (let i = 0; i < freeRects.length; i++) {
      const fr = freeRects[i]!;
      if (fr.w < reqW || fr.h < reqH) continue;
      const leftoverH = fr.w - reqW;
      const leftoverV = fr.h - reqH;
      const shortSide = Math.min(leftoverH, leftoverV);
      const longSide = Math.max(leftoverH, leftoverV);
      if (
        shortSide < bestShortSide ||
        (shortSide === bestShortSide &&
          (longSide < bestLongSide || (longSide === bestLongSide && fr.y < bestY)))
      ) {
        bestShortSide = shortSide;
        bestLongSide = longSide;
        bestY = fr.y;
        bestIndex = i;
      }
    }

    if (bestIndex < 0) {
      throw new Error(
        `Atlas overflow (${atlasSize}x${atlasSize}) while packing "${spec.name}" (${spec.w}x${spec.h})`,
      );
    }

    const chosen = freeRects[bestIndex]!;
    const placed: FreeRect = { x: chosen.x, y: chosen.y, w: reqW, h: reqH };
    packed.push({ spec, x: placed.x, y: placed.y, w: spec.w, h: spec.h });

    // Split all free rects intersected by the placed rect
    const nextFree: FreeRect[] = [];
    for (const fr of freeRects) {
      const intersects =
        placed.x < fr.x + fr.w &&
        placed.x + placed.w > fr.x &&
        placed.y < fr.y + fr.h &&
        placed.y + placed.h > fr.y;
      if (!intersects) {
        nextFree.push(fr);
        continue;
      }
      if (placed.x > fr.x) {
        nextFree.push({ x: fr.x, y: fr.y, w: placed.x - fr.x, h: fr.h });
      }
      if (placed.x + placed.w < fr.x + fr.w) {
        nextFree.push({
          x: placed.x + placed.w,
          y: fr.y,
          w: fr.x + fr.w - (placed.x + placed.w),
          h: fr.h,
        });
      }
      if (placed.y > fr.y) {
        nextFree.push({ x: fr.x, y: fr.y, w: fr.w, h: placed.y - fr.y });
      }
      if (placed.y + placed.h < fr.y + fr.h) {
        nextFree.push({
          x: fr.x,
          y: placed.y + placed.h,
          w: fr.w,
          h: fr.y + fr.h - (placed.y + placed.h),
        });
      }
    }

    // Prune any free rect strictly contained inside another free rect
    const pruned: FreeRect[] = [];
    for (let i = 0; i < nextFree.length; i++) {
      const a = nextFree[i]!;
      let contained = false;
      for (let j = 0; j < nextFree.length; j++) {
        if (i === j) continue;
        const b = nextFree[j]!;
        if (a.x >= b.x && a.y >= b.y && a.x + a.w <= b.x + b.w && a.y + a.h <= b.y + b.h) {
          contained = true;
          break;
        }
      }
      if (!contained) pruned.push(a);
    }
    freeRects = pruned;
  }

  return packed;
}

function sliceGrid(sheet: RgbaImage, cols: number, rows: number, col: number, row: number): RgbaImage {
  const cw = Math.floor(sheet.w / cols);
  const ch = Math.floor(sheet.h / rows);
  return cropSubImage(sheet, col * cw, row * ch, cw, ch);
}

// ============================================================================
// Main Build Pipeline
// ============================================================================

async function main() {
  const startMs = Date.now();
  await mkdir(OUT_DIR, { recursive: true });
  await mkdir(PORTRAITS_DIR, { recursive: true });
  await mkdir(ICONS_DIR, { recursive: true });

  console.log('1. Converting 4 chapter backgrounds + hero banner to WebP...');
  const bgJobs: Array<() => Promise<void>> = [
    () =>
      scaleJpgToWebp(
        path.join(SRC_DIR, 'hero-banner.jpg'),
        path.join(OUT_DIR, 'hero-banner.webp'),
        860,
        484,
        82,
      ),
    ...([1, 2, 3, 4] as const).map(
      (ch) => () =>
        scaleJpgToWebp(
          path.join(SRC_DIR, `bg-ch${ch}.jpg`),
          path.join(OUT_DIR, `bg-ch${ch}.webp`),
          540,
          960,
          82,
        ),
    ),
  ];
  await runPool(bgJobs, 5, (fn) => fn());

  console.log('2. Decoding hand-drawn sprite sheets, VFX sheet & skill icons via ffmpeg...');
  const [
    zombies1Sheet,
    zombies2Sheet,
    bossesSheet,
    heroesSheet,
    coresSheet,
    vehiclesSheet,
    wallSheet,
    vfxSheet,
    skillIconsSheet,
  ] = await Promise.all([
    decodeImageViaFfmpeg(path.join(SRC_DIR, 'sheet-zombies-1.jpg')),
    decodeImageViaFfmpeg(path.join(SRC_DIR, 'sheet-zombies-2.jpg')),
    decodeImageViaFfmpeg(path.join(SRC_DIR, 'sheet-bosses.jpg')),
    decodeImageViaFfmpeg(path.join(SRC_DIR, 'sheet-heroes.jpg')),
    decodeImageViaFfmpeg(path.join(SRC_DIR, 'sheet-cores.jpg')),
    decodeImageViaFfmpeg(path.join(SRC_DIR, 'sheet-vehicles.jpg')),
    decodeImageViaFfmpeg(path.join(SRC_DIR, 'wall-bastion.jpg')),
    decodeImageViaFfmpeg(path.join(SRC_DIR, 'vfx-tornadoes-explosion.jpg')),
    decodeImageViaFfmpeg(path.join(SRC_DIR, 'sheet-skill-icons.jpg')),
  ]);

  const SKILL_ICON_ORDER = [
    'thermobaric',
    'dry_ice',
    'emp_strike',
    'beam_ray',
    'cyclone',
    'armored_car',
    'drone_strike',
    'gun',
  ] as const;

  console.log('2b. Extracting & exporting 8 full-color skill icons (128×128 WebP)...');
  const skillIcons = extractSkillIconsFromSheet(skillIconsSheet, SKILL_ICON_ORDER, 128);
  await runPool(skillIcons, 4, async (ic) => {
    await encodeWebpFromRgba(ic.img, path.join(ICONS_DIR, `skill_${ic.id}.webp`), 86, 95);
  });

  const specs: AtlasEntrySpec[] = [];

  console.log('3. Running white-bg flood-fill cutout & generating 4-frame animations...');
  // Sheet 1: 3×2 Zombies
  const z1Layout: Array<{
    name: string;
    col: number;
    row: number;
    w: number;
    h: number;
    arch: AnimArchetype;
    enclosed?: boolean;
  }> = [
    { name: 'walker', col: 0, row: 0, w: 104, h: 104, arch: 'walker' },
    { name: 'runner', col: 1, row: 0, w: 108, h: 100, arch: 'runner' },
    { name: 'riot_shield', col: 2, row: 0, w: 116, h: 116, arch: 'heavy' },
    { name: 'spitter', col: 0, row: 1, w: 104, h: 104, arch: 'walker' },
    { name: 'bomber', col: 1, row: 1, w: 108, h: 108, arch: 'bomber' },
    { name: 'bat_mutant', col: 2, row: 1, w: 120, h: 96, arch: 'flyer' },
  ];
  for (const item of z1Layout) {
    const cutout = floodFillCutoutWhiteBg(sliceGrid(zombies1Sheet, 3, 2, item.col, item.row), {
      removeEnclosedPureWhite: item.enclosed,
    });
    specs.push(...generate4AnimFrames(item.name, cutout, item.w, item.h, item.arch));
  }

  // Sheet 2: 2×2 Elites
  const z2Layout: Array<{
    name: string;
    col: number;
    row: number;
    w: number;
    h: number;
    arch: AnimArchetype;
    enclosed?: boolean;
  }> = [
    { name: 'frost_brute', col: 0, row: 0, w: 132, h: 132, arch: 'heavy' },
    { name: 'pyro_hulk', col: 1, row: 0, w: 132, h: 132, arch: 'bomber' },
    { name: 'volt_stalker', col: 0, row: 1, w: 116, h: 116, arch: 'walker' },
    { name: 'necro_summoner', col: 1, row: 1, w: 120, h: 120, arch: 'walker', enclosed: true },
  ];
  for (const item of z2Layout) {
    const cutout = floodFillCutoutWhiteBg(sliceGrid(zombies2Sheet, 2, 2, item.col, item.row), {
      removeEnclosedPureWhite: item.enclosed,
    });
    specs.push(...generate4AnimFrames(item.name, cutout, item.w, item.h, item.arch));
  }

  // Sheet 3: 2×2 Bosses
  const bossLayout: Array<{
    name: string;
    col: number;
    row: number;
    w: number;
    h: number;
    arch: AnimArchetype;
    enclosed?: boolean;
  }> = [
    { name: 'boss_bulldozer', col: 0, row: 0, w: 176, h: 176, arch: 'boss_heavy', enclosed: true },
    { name: 'boss_volt_queen', col: 1, row: 0, w: 184, h: 172, arch: 'boss_flyer', enclosed: true },
    { name: 'boss_cryo_titan', col: 0, row: 1, w: 176, h: 176, arch: 'boss_heavy' },
    { name: 'boss_meltdown', col: 1, row: 1, w: 176, h: 176, arch: 'boss_melt' },
  ];
  for (const item of bossLayout) {
    const cutout = floodFillCutoutWhiteBg(sliceGrid(bossesSheet, 2, 2, item.col, item.row), {
      removeEnclosedPureWhite: item.enclosed,
    });
    specs.push(...generate4AnimFrames(item.name, cutout, item.w, item.h, item.arch));
  }

  // Sheet 4: 2×2 Heroes (full sprite + 3-part anatomical split legs/upper/gun + L2 180×180 WebP portraits)
  const heroLayout: Array<{ name: string; col: number; row: number }> = [
    { name: 'hero_standard_rifle', col: 0, row: 0 },
    { name: 'hero_twin_gatling', col: 1, row: 0 },
    { name: 'hero_pulse_carbine', col: 0, row: 1 },
    { name: 'hero_frostfire_twin', col: 1, row: 1 },
  ];
  const portraitTasks: Array<{ id: string; img: RgbaImage }> = [];
  for (const item of heroLayout) {
    // Enable removeEnclosedPureWhite on all 4 heroes to eliminate inner collar/arm/ammo-belt white pockets
    const cutout = floodFillCutoutWhiteBg(sliceGrid(heroesSheet, 2, 2, item.col, item.row), {
      removeEnclosedPureWhite: true,
    });
    const atlasImg = renderWarpedSprite(cutout, 160, 160, { fitScale: 0.92, pivotY: 0.5 });
    const portraitImg = renderWarpedSprite(cutout, 180, 180, { fitScale: 0.92, pivotY: 0.5 });
    specs.push({ name: item.name, w: 160, h: 160, image: atlasImg, anchor: { x: 0.5, y: 0.56 } });
    specs.push(...splitHeroParts(item.name, cutout));
    portraitTasks.push({ id: item.name, img: portraitImg });
  }

  // Sheet 5: 2×2 Core Companion Pets (+ L2 180×180 WebP portraits)
  const coreLayout: Array<{ name: string; col: number; row: number; enclosed?: boolean }> = [
    { name: 'core_thermo', col: 0, row: 0 },
    { name: 'core_cryo', col: 1, row: 0, enclosed: true },
    { name: 'core_emp', col: 0, row: 1, enclosed: true },
    { name: 'core_bastion', col: 1, row: 1 },
  ];
  for (const item of coreLayout) {
    const cutout = floodFillCutoutWhiteBg(sliceGrid(coresSheet, 2, 2, item.col, item.row), {
      removeEnclosedPureWhite: item.enclosed,
    });
    const atlasImg = renderWarpedSprite(cutout, 132, 132, { fitScale: 0.92, pivotY: 0.5 });
    const portraitImg = renderWarpedSprite(cutout, 180, 180, { fitScale: 0.9, pivotY: 0.5 });
    specs.push({ name: item.name, w: 132, h: 132, image: atlasImg });
    portraitTasks.push({ id: item.name, img: portraitImg });
  }

  console.log('4. Exporting 8 L2 portraits (180×180 transparent WebP)...');
  await runPool(portraitTasks, 4, async (p) => {
    await encodeWebpFromRgba(p.img, path.join(PORTRAITS_DIR, `${p.id}.webp`), 84, 95);
  });

  // Sheet 6: 2×2 Vehicles + Lava Orb
  const carCut = floodFillCutoutWhiteBg(sliceGrid(vehiclesSheet, 2, 2, 0, 0));
  const tankCut = floodFillCutoutWhiteBg(sliceGrid(vehiclesSheet, 2, 2, 1, 0));
  const droneCut = floodFillCutoutWhiteBg(sliceGrid(vehiclesSheet, 2, 2, 0, 1));
  const lavaCut = floodFillCutoutWhiteBg(sliceGrid(vehiclesSheet, 2, 2, 1, 1));

  specs.push(
    {
      name: 'veh_armored_car',
      w: 120,
      h: 160,
      image: renderWarpedSprite(carCut, 120, 160, { fitScale: 0.94, pivotY: 0.5 }),
    },
    {
      name: 'veh_doomsday_tank',
      w: 136,
      h: 156,
      image: renderWarpedSprite(tankCut, 136, 156, { fitScale: 0.94, pivotY: 0.5 }),
    },
    {
      name: 'veh_drone_0',
      w: 112,
      h: 96,
      image: renderWarpedSprite(droneCut, 112, 96, {
        fitScale: 0.92,
        pivotY: 0.5,
        tiltDeg: -1.2,
        droneRotorPhase: 0,
      }),
    },
    {
      name: 'veh_drone_1',
      w: 112,
      h: 96,
      image: renderWarpedSprite(droneCut, 112, 96, {
        fitScale: 0.92,
        pivotY: 0.5,
        tiltDeg: 1.2,
        droneRotorPhase: Math.PI / 4,
      }),
    },
    {
      name: 'lava_orb_0',
      w: 96,
      h: 96,
      image: renderWarpedSprite(lavaCut, 96, 96, {
        fitScale: 0.9,
        pivotY: 0.5,
        scaleX: 0.97,
        scaleY: 0.97,
        warmPulse: 0.15,
      }),
    },
    {
      name: 'lava_orb_1',
      w: 96,
      h: 96,
      image: renderWarpedSprite(lavaCut, 96, 96, {
        fitScale: 0.9,
        pivotY: 0.5,
        tiltDeg: 6,
        scaleX: 1.04,
        scaleY: 1.04,
        warmPulse: 0.95,
      }),
    },
  );

  // Wall 3 states from hand-drawn wall-bastion.jpg (540 × 118)
  console.log('5. Building 3-state Bastion Wall (540×118) + light-painted VFX...');
  const wallCut = floodFillCutoutWhiteBg(wallSheet, { keepFullWidth: true, pad: 0 });
  const wallOk = resizeExactStretch(wallCut, 540, 118);
  const [dmgOverlayPng, critOverlayPng] = await Promise.all([
    renderSvgToPng(makeWallDamageOverlaySvg('damaged'), 540, 118),
    renderSvgToPng(makeWallDamageOverlaySvg('critical'), 540, 118),
  ]);
  const wallDamaged = compositeOverlayMasked(wallOk, decodePngRgba(dmgOverlayPng));
  const wallCritical = compositeOverlayMasked(wallOk, decodePngRgba(critOverlayPng));

  specs.push(
    { name: 'wall_ok', w: 540, h: 118, image: wallOk },
    { name: 'wall_damaged', w: 540, h: 118, image: wallDamaged },
    { name: 'wall_critical', w: 540, h: 118, image: wallCritical },
  );

  // Compatibility stubs + Muzzle Flashes + VFX/Projectiles/Hazards
  specs.push(
    ...makeCompatTurretStubs(),
    makeMuzzleFlash(0),
    makeMuzzleFlash(1),
    ...makeProjectilesAndVfx(vfxSheet),
  );

  // Pack all frames into 2048×2048
  const packed = packSpecs(specs, ATLAS_SIZE, PACK_PADDING);

  // Render SVG-based VFX sprites in parallel
  const svgEntries = packed.filter((p) => p.spec.svg !== undefined);
  const renderedSvgMap = new Map<string, RgbaImage>();
  await runPool(svgEntries, 10, async (rect) => {
    const pngBuf = await renderSvgToPng(rect.spec.svg!, rect.w, rect.h);
    renderedSvgMap.set(rect.spec.name, decodePngRgba(pngBuf));
  });

  // Composite onto 2048×2048 RGBA buffer
  console.log(`6. Compositing ${packed.length} frames into ${ATLAS_SIZE}×${ATLAS_SIZE} atlas...`);
  const atlasRgba = new Uint8Array(ATLAS_SIZE * ATLAS_SIZE * 4);
  let usedArea = 0;
  for (const rect of packed) {
    const img = rect.spec.image ?? renderedSvgMap.get(rect.spec.name);
    if (!img) {
      throw new Error(`Missing raster image for frame "${rect.spec.name}"`);
    }
    usedArea += rect.w * rect.h;
    for (let y = 0; y < img.h; y++) {
      const srcOff = y * img.w * 4;
      const dstOff = ((rect.y + y) * ATLAS_SIZE + rect.x) * 4;
      atlasRgba.set(img.data.subarray(srcOff, srcOff + img.w * 4), dstOff);
    }
  }

  const atlasPng = encodePngRgba(ATLAS_SIZE, ATLAS_SIZE, atlasRgba);
  const atlasWebpPath = path.join(OUT_DIR, 'battle-atlas.webp');
  // Strict commercial WebP budget encoding: -q 80 -alpha_q 92 keeps battle-atlas.webp <= 980 KB
  await encodeWebpFromPngBuffer(atlasPng, atlasWebpPath, 80, 92, [
    '-af',
    '-pass',
    '10',
    '-sns',
    '90',
    '-alpha_filter',
    'best',
    '-mt',
  ]);

  // Compute content-addressed cache-busting SHA-256 prefix (8 hex chars)
  const atlasWebpBuf = await readFile(atlasWebpPath);
  const versionHash = createHash('sha256').update(atlasWebpBuf).digest('hex').slice(0, 8);
  await writeFile(
    ASSET_VERSION_PATH,
    `/** Auto-updated by scripts/build-atlas.ts on every rebuild to bust browser/CDN caches. */\nexport const ASSET_VERSION = '${versionHash}';\n`,
    'utf8',
  );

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

  // Zero-pixel-cost backwards-compatible frame aliases pointing directly to upgraded flipbook frames
  const FRAME_ALIASES: ReadonlyArray<readonly [string, string]> = [
    ['haz_cyclone', 'haz_cyclone_0'],
    ['haz_fire_tornado', 'haz_fire_tornado_0'],
    ['haz_blizzard_vortex', 'haz_blizzard_vortex_0'],
    ['fx_emp_pillar', 'fx_emp_pillar_0'],
    ['fx_explosion_glow', 'fx_exp_2'],
  ];
  for (const [alias, target] of FRAME_ALIASES) {
    const srcEntry = frames[target];
    if (!srcEntry) {
      throw new Error(`Missing alias target frame "${target}" for "${alias}"`);
    }
    frames[alias] = {
      frame: { ...srcEntry.frame },
      rotated: srcEntry.rotated,
      trimmed: srcEntry.trimmed,
      spriteSourceSize: { ...srcEntry.spriteSourceSize },
      sourceSize: { ...srcEntry.sourceSize },
      ...(srcEntry.anchor ? { anchor: { ...srcEntry.anchor } } : {}),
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
  animations['haz_cyclone'] = [0, 1, 2, 3, 4, 5].map((i) => `haz_cyclone_${i}`);
  animations['haz_fire_tornado'] = [0, 1, 2, 3, 4, 5].map((i) => `haz_fire_tornado_${i}`);
  animations['haz_blizzard_vortex'] = [0, 1, 2, 3, 4, 5].map((i) => `haz_blizzard_vortex_${i}`);
  animations['fx_exp'] = [0, 1, 2, 3, 4, 5, 6, 7].map((i) => `fx_exp_${i}`);
  animations['fx_emp_pillar'] = [0, 1, 2, 3].map((i) => `fx_emp_pillar_${i}`);
  animations['fx_ice_burst'] = [0, 1, 2, 3].map((i) => `fx_ice_burst_${i}`);

  const atlasJson = {
    frames,
    animations,
    meta: {
      app: 'deadfire-build-atlas',
      version: '3.0.0',
      image: `battle-atlas.webp?v=${versionHash}`,
      format: 'RGBA8888',
      size: { w: ATLAS_SIZE, h: ATLAS_SIZE },
      scale: 1,
    },
  };
  const atlasJsonPath = path.join(OUT_DIR, 'battle-atlas.json');
  await writeFile(atlasJsonPath, JSON.stringify(atlasJson, null, 2), 'utf8');

  // Verify Sizes & Budget
  const files = [
    'battle-atlas.webp',
    'battle-atlas.json',
    'bg-ch1.webp',
    'bg-ch2.webp',
    'bg-ch3.webp',
    'bg-ch4.webp',
    'hero-banner.webp',
  ];
  const sizes: Record<string, number> = {};
  for (const f of files) {
    const s = await stat(path.join(OUT_DIR, f));
    sizes[f] = s.size;
  }

  const l1Bytes =
    sizes['battle-atlas.webp']! + sizes['battle-atlas.json']! + sizes['bg-ch1.webp']!;
  const occupancyPct = ((usedArea / (ATLAS_SIZE * ATLAS_SIZE)) * 100).toFixed(1);

  console.log('\n=== Deadfire Hand-Drawn Atlas Build Summary ===');
  console.log(`ASSET_VERSION: ${versionHash}`);
  console.log(`Frames packed: ${packed.length} (${occupancyPct}% area of ${ATLAS_SIZE}x${ATLAS_SIZE})`);
  for (const f of files) {
    console.log(`  ${f.padEnd(24)} ${(sizes[f]! / 1024).toFixed(1).padStart(7)} KB (${sizes[f]} B)`);
  }
  console.log('  Portraits (L2):');
  for (const p of portraitTasks) {
    const ps = await stat(path.join(PORTRAITS_DIR, `${p.id}.webp`));
    console.log(`    ${`${p.id}.webp`.padEnd(26)} ${(ps.size / 1024).toFixed(1).padStart(6)} KB`);
  }
  console.log('  Skill Icons (L2, 128×128):');
  for (const ic of skillIcons) {
    const is = await stat(path.join(ICONS_DIR, `skill_${ic.id}.webp`));
    console.log(`    ${`skill_${ic.id}.webp`.padEnd(26)} ${(is.size / 1024).toFixed(1).padStart(6)} KB`);
  }
  console.log(
    `  L1 core subtotal:        ${(l1Bytes / 1024).toFixed(1).padStart(7)} KB / ${(L1_BUDGET_BYTES / 1024).toFixed(1)} KB budget`,
  );
  console.log(`Done in ${Date.now() - startMs} ms.`);

  if (sizes['battle-atlas.webp']! > ATLAS_WEBP_BUDGET_BYTES) {
    throw new Error(
      `battle-atlas.webp budget exceeded: ${sizes['battle-atlas.webp']} B > ${ATLAS_WEBP_BUDGET_BYTES} B`,
    );
  }
  if (l1Bytes > L1_BUDGET_BYTES) {
    throw new Error(`L1 asset budget exceeded: ${l1Bytes} B > ${L1_BUDGET_BYTES} B`);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
