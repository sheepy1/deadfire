import { BASE_STATS } from '../data';

export const SPATIAL_CELL_SIZE = 64;
export const SPATIAL_GRID_COLS = 9; // 9 * 64 = 576 >= 540
export const SPATIAL_GRID_ROWS = 16; // 16 * 64 = 1024 covers y in [-64, 960)
export const SPATIAL_GRID_CELLS = SPATIAL_GRID_COLS * SPATIAL_GRID_ROWS; // 144
export const SPATIAL_Y_OFFSET = 64; // Shifts spawn band [-50, 10] cleanly into row 0..1
export const DEFAULT_MAX_ENTITY_RADIUS = 52;

export interface SpatialEntityLike {
  readonly x: number;
  readonly y: number;
}

export interface SegmentCircleResult {
  readonly hit: boolean;
  readonly t: number;
  readonly distSq: number;
}

/**
 * Continuous swept segment-to-circle intersection test (squared distance, zero allocations).
 * Prevents high-speed projectile tunneling across 60Hz ticks.
 */
export function segmentCircleDistSq(
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  cx: number,
  cy: number,
): { t: number; distSq: number } {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const lenSq = dx * dx + dy * dy;
  let t = 0;
  if (lenSq > 1e-9) {
    t = ((cx - x1) * dx + (cy - y1) * dy) / lenSq;
    if (t < 0) t = 0;
    else if (t > 1) t = 1;
  }
  const px = x1 + t * dx;
  const py = y1 + t * dy;
  const ex = cx - px;
  const ey = cy - py;
  return { t, distSq: ex * ex + ey * ey };
}

export function segmentCircleHit(
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  cx: number,
  cy: number,
  radius: number,
): SegmentCircleResult {
  const { t, distSq } = segmentCircleDistSq(x1, y1, x2, y2, cx, cy);
  return {
    hit: distSq <= radius * radius,
    t,
    distSq,
  };
}

/**
 * 64x64 uniform spatial hash grid (9x16 = 144 cells) backed by pre-allocated Int16Array linked lists.
 * Rebuilt in O(N) every tick with zero heap allocation.
 */
export class SpatialGrid {
  readonly cellSize = SPATIAL_CELL_SIZE;
  readonly cols = SPATIAL_GRID_COLS;
  readonly rows = SPATIAL_GRID_ROWS;
  readonly cellCount = SPATIAL_GRID_CELLS;

  private readonly head: Int16Array;
  private next: Int16Array;
  private seenStamp: Int32Array;
  private currentStamp = 0;
  private capacity: number;
  private count = 0;

  constructor(initialCapacity = BASE_STATS.MAX_ACTIVE_ENEMIES + 64) {
    this.capacity = Math.max(64, initialCapacity);
    this.head = new Int16Array(SPATIAL_GRID_CELLS);
    this.head.fill(-1);
    this.next = new Int16Array(this.capacity);
    this.seenStamp = new Int32Array(this.capacity);
  }

  private ensureCapacity(size: number): void {
    if (size <= this.capacity) return;
    let nextCap = this.capacity;
    while (nextCap < size) nextCap *= 2;
    this.capacity = nextCap;
    this.next = new Int16Array(nextCap);
    this.seenStamp = new Int32Array(nextCap);
    this.currentStamp = 0;
  }

  private toCol(x: number): number {
    const c = (x / SPATIAL_CELL_SIZE) | 0;
    if (c < 0) return 0;
    if (c >= SPATIAL_GRID_COLS) return SPATIAL_GRID_COLS - 1;
    return c;
  }

  private toRow(y: number): number {
    const shifted = y + SPATIAL_Y_OFFSET;
    const r = shifted < 0 ? 0 : (shifted / SPATIAL_CELL_SIZE) | 0;
    if (r >= SPATIAL_GRID_ROWS) return SPATIAL_GRID_ROWS - 1;
    return r;
  }

  private nextStamp(): number {
    this.currentStamp += 1;
    if (this.currentStamp >= 0x7fffffff) {
      this.seenStamp.fill(0);
      this.currentStamp = 1;
    }
    return this.currentStamp;
  }

  /**
   * O(N) rebuild with zero heap allocation (as long as N <= capacity).
   */
  rebuild(entities: readonly SpatialEntityLike[], count = entities.length): void {
    this.ensureCapacity(count);
    this.head.fill(-1);
    this.count = count;
    for (let i = 0; i < count; i++) {
      const e = entities[i];
      const cell = this.toRow(e.y) * SPATIAL_GRID_COLS + this.toCol(e.x);
      this.next[i] = this.head[cell];
      this.head[cell] = i;
    }
  }

  get entityCount(): number {
    return this.count;
  }

  /**
   * Iterates all entity indices in cells overlapping the circle (expanded by maxEntityRadius).
   * Return false from callback to stop early. Zero heap allocations.
   */
  queryCircle(
    cx: number,
    cy: number,
    radius: number,
    onIndex: (index: number) => boolean | void,
    maxEntityRadius = DEFAULT_MAX_ENTITY_RADIUS,
  ): void {
    if (this.count === 0) return;
    const r = radius + maxEntityRadius;
    const minCol = this.toCol(cx - r);
    const maxCol = this.toCol(cx + r);
    const minRow = this.toRow(cy - r);
    const maxRow = this.toRow(cy + r);

    for (let row = minRow; row <= maxRow; row++) {
      const rowOffset = row * SPATIAL_GRID_COLS;
      for (let col = minCol; col <= maxCol; col++) {
        let idx = this.head[rowOffset + col];
        while (idx !== -1) {
          if (onIndex(idx) === false) return;
          idx = this.next[idx];
        }
      }
    }
  }

  /**
   * Convenience array-returning wrapper (for tests / non-hot callers).
   */
  queryCircleIndices(
    cx: number,
    cy: number,
    radius: number,
    maxEntityRadius = DEFAULT_MAX_ENTITY_RADIUS,
  ): number[] {
    const out: number[] = [];
    this.queryCircle(
      cx,
      cy,
      radius,
      (idx) => {
        out.push(idx);
      },
      maxEntityRadius,
    );
    return out;
  }

  /**
   * Iterates unique candidate entity indices in cells overlapping the segment AABB
   * expanded by padRadius + maxEntityRadius. Zero heap allocations.
   */
  querySegment(
    x1: number,
    y1: number,
    x2: number,
    y2: number,
    padRadius: number,
    onIndex: (index: number) => boolean | void,
    maxEntityRadius = DEFAULT_MAX_ENTITY_RADIUS,
  ): void {
    if (this.count === 0) return;
    const pad = padRadius + maxEntityRadius;
    const minX = (x1 < x2 ? x1 : x2) - pad;
    const maxX = (x1 > x2 ? x1 : x2) + pad;
    const minY = (y1 < y2 ? y1 : y2) - pad;
    const maxY = (y1 > y2 ? y1 : y2) + pad;

    const minCol = this.toCol(minX);
    const maxCol = this.toCol(maxX);
    const minRow = this.toRow(minY);
    const maxRow = this.toRow(maxY);
    const stamp = this.nextStamp();

    for (let row = minRow; row <= maxRow; row++) {
      const rowOffset = row * SPATIAL_GRID_COLS;
      for (let col = minCol; col <= maxCol; col++) {
        let idx = this.head[rowOffset + col];
        while (idx !== -1) {
          if (this.seenStamp[idx] !== stamp) {
            this.seenStamp[idx] = stamp;
            if (onIndex(idx) === false) return;
          }
          idx = this.next[idx];
        }
      }
    }
  }

  /**
   * Iterates up to `maxNeighbors` other entities in the same cell (and horizontal neighbors if needed)
   * for O(N) soft horizontal repulsion. Zero heap allocations.
   */
  forEachCellNeighbor(
    selfIndex: number,
    x: number,
    y: number,
    maxNeighbors: number,
    onNeighbor: (otherIndex: number) => boolean | void,
  ): void {
    if (this.count <= 1 || maxNeighbors <= 0) return;
    const col = this.toCol(x);
    const row = this.toRow(y);
    const rowOffset = row * SPATIAL_GRID_COLS;
    let visited = 0;

    // First check same cell
    let idx = this.head[rowOffset + col];
    while (idx !== -1) {
      if (idx !== selfIndex) {
        const accepted = onNeighbor(idx);
        if (accepted !== false) {
          visited += 1;
          if (visited >= maxNeighbors) return;
        }
      }
      idx = this.next[idx];
    }

    // Check left and right adjacent cells for boundary overlaps
    if (col > 0) {
      idx = this.head[rowOffset + col - 1];
      while (idx !== -1) {
        if (idx !== selfIndex) {
          const accepted = onNeighbor(idx);
          if (accepted !== false) {
            visited += 1;
            if (visited >= maxNeighbors) return;
          }
        }
        idx = this.next[idx];
      }
    }
    if (col + 1 < SPATIAL_GRID_COLS) {
      idx = this.head[rowOffset + col + 1];
      while (idx !== -1) {
        if (idx !== selfIndex) {
          const accepted = onNeighbor(idx);
          if (accepted !== false) {
            visited += 1;
            if (visited >= maxNeighbors) return;
          }
        }
        idx = this.next[idx];
      }
    }
  }
}
