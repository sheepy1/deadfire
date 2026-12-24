export interface RngState {
  seed: number;
  state: number;
}

export function createRng(seed: number): RngState {
  const normalized = (seed >>> 0) || 0x9e3779b9;
  return { seed: normalized, state: normalized };
}

/**
 * Deterministic Mulberry32 step. Returns a float in [0, 1) and the next pure JSON state.
 */
export function nextFloat(rng: RngState): { value: number; next: RngState } {
  let t = (rng.state + 0x6d2b79f5) | 0;
  const nextState = t >>> 0;
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  const value = ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  return { value, next: { seed: rng.seed, state: nextState } };
}

export function nextInt(rng: RngState, minInclusive: number, maxExclusive: number): { value: number; next: RngState } {
  if (maxExclusive <= minInclusive) {
    return { value: minInclusive, next: rng };
  }
  const { value, next } = nextFloat(rng);
  return {
    value: minInclusive + Math.floor(value * (maxExclusive - minInclusive)),
    next,
  };
}
