import { RendererType } from 'pixi.js';
import {
  ENERGY_FLOW_FRAG,
  EnergyFlowFilter,
  type EnergyFlowFilterOptions,
} from './EnergyFlowFilter';
import {
  SELECTIVE_BLOOM_FRAG,
  SelectiveBloomFilter,
  type SelectiveBloomFilterOptions,
} from './SelectiveBloomFilter';
import {
  SHOCKWAVE_FRAG,
  ShockwaveController,
  ShockwaveFilter,
  type ShockwaveControllerOptions,
  type ShockwaveFilterOptions,
} from './ShockwaveFilter';

export {
  ENERGY_FLOW_FRAG,
  EnergyFlowFilter,
  SELECTIVE_BLOOM_FRAG,
  SelectiveBloomFilter,
  SHOCKWAVE_FRAG,
  ShockwaveController,
  ShockwaveFilter,
  type EnergyFlowFilterOptions,
  type SelectiveBloomFilterOptions,
  type ShockwaveControllerOptions,
  type ShockwaveFilterOptions,
};

export interface BattleShaderSuiteOptions {
  /** Optional PixiJS renderer handle used to probe WebGL capability safely */
  renderer?: { type?: number } | null;
  /** Viewport aspect ratio (width / height) for shockwave circularity, default 540 / 960 */
  aspect?: number;
  /** Toggle individual filters (all enabled by default) */
  enableShockwave?: boolean;
  enableBloom?: boolean;
  enableEnergyFlow?: boolean;
  shockwaveOptions?: ShockwaveControllerOptions;
  bloomOptions?: SelectiveBloomFilterOptions;
  energyFlowOptions?: EnergyFlowFilterOptions;
}

export interface BattleShaderSuite {
  /** True when at least one WebGL GLSL filter was successfully initialized */
  readonly supported: boolean;
  readonly shockwave: ShockwaveController | null;
  readonly bloom: SelectiveBloomFilter | null;
  readonly energyFlow: EnergyFlowFilter | null;
  /** Advance continuous shaders (shockwave pulse + energy flow wave) in one call */
  update(dtMs: number): void;
  /** Safely destroy allocated filter resources */
  destroy(): void;
}

function isWebGlEnvironmentAvailable(renderer?: { type?: number } | null): boolean {
  if (renderer && renderer.type !== undefined) {
    if ((renderer.type & RendererType.WEBGL) === 0) {
      return false;
    }
  }
  const hasDom = typeof globalThis.document !== 'undefined';
  const hasOffscreenCanvas = typeof globalThis.OffscreenCanvas !== 'undefined';
  return hasDom || hasOffscreenCanvas;
}

/**
 * Safely probes WebGL support and constructs the Deadfire custom GLSL battle shader suite.
 * Never throws in non-WebGL renderers (WebGPU/Canvas) or headless Node/Vitest environments —
 * gracefully returns a no-op suite with `supported: false` and `null` filter slots.
 */
export function createBattleShaderSuite(options: BattleShaderSuiteOptions = {}): BattleShaderSuite {
  const noopSuite: BattleShaderSuite = {
    supported: false,
    shockwave: null,
    bloom: null,
    energyFlow: null,
    update: () => {},
    destroy: () => {},
  };

  if (!isWebGlEnvironmentAvailable(options.renderer)) {
    return noopSuite;
  }

  let shockwave: ShockwaveController | null = null;
  let bloom: SelectiveBloomFilter | null = null;
  let energyFlow: EnergyFlowFilter | null = null;

  if (options.enableShockwave !== false) {
    try {
      shockwave = new ShockwaveController({
        ...options.shockwaveOptions,
        filterOptions: {
          aspect: options.aspect ?? 540 / 960,
          ...options.shockwaveOptions?.filterOptions,
        },
      });
    } catch {
      shockwave = null;
    }
  }

  if (options.enableBloom !== false) {
    try {
      bloom = new SelectiveBloomFilter(options.bloomOptions);
    } catch {
      bloom = null;
    }
  }

  if (options.enableEnergyFlow !== false) {
    try {
      energyFlow = new EnergyFlowFilter(options.energyFlowOptions);
    } catch {
      energyFlow = null;
    }
  }

  const supported = shockwave !== null || bloom !== null || energyFlow !== null;
  if (!supported) {
    return noopSuite;
  }

  return {
    supported,
    shockwave,
    bloom,
    energyFlow,
    update(dtMs: number): void {
      shockwave?.update(dtMs);
      if (energyFlow?.enabled) {
        energyFlow.advance(dtMs);
      }
    },
    destroy(): void {
      try {
        shockwave?.reset();
        shockwave?.filter.destroy(false);
      } catch {
        // Ignore teardown errors on lost WebGL contexts
      }
      try {
        bloom?.destroy(false);
      } catch {
        // Ignore teardown errors on lost WebGL contexts
      }
      try {
        energyFlow?.destroy(false);
      } catch {
        // Ignore teardown errors on lost WebGL contexts
      }
    },
  };
}
