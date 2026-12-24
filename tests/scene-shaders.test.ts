import { RendererType, type FilterSystem, type RenderSurface, type Texture } from 'pixi.js';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  ENERGY_FLOW_FRAG,
  EnergyFlowFilter,
  SELECTIVE_BLOOM_FRAG,
  SHOCKWAVE_FRAG,
  SelectiveBloomFilter,
  ShockwaveController,
  ShockwaveFilter,
  createBattleShaderSuite,
} from '../src/scene/shaders';

function installMockWebGlDocument(): () => void {
  const originalDocument = (globalThis as { document?: unknown }).document;
  (globalThis as { document?: unknown }).document = {
    createElement: (tag: string) => {
      if (tag !== 'canvas') return {};
      return {
        getContext: () => ({
          FRAGMENT_SHADER: 0x8b30,
          HIGH_FLOAT: 0x8df2,
          isContextLost: () => false,
          getShaderPrecisionFormat: () => ({ precision: 23, rangeMin: 127, rangeMax: 127 }),
        }),
      };
    },
  };
  return () => {
    if (originalDocument === undefined) {
      delete (globalThis as { document?: unknown }).document;
    } else {
      (globalThis as { document?: unknown }).document = originalDocument;
    }
  };
}

describe('Deadfire Custom PixiJS v8 WebGL2 GLSL Shader Suite', () => {
  let restoreDocument: (() => void) | null = null;

  afterEach(() => {
    restoreDocument?.();
    restoreDocument = null;
  });

  it('uses strict PixiJS v8 WebGL2 / GLSL 300 es syntax across all fragment shaders with matching uniforms', () => {
    const shaders = [
      {
        name: 'ShockwaveFilter',
        src: SHOCKWAVE_FRAG,
        uniforms: [
          'uniform vec2 uCenter;',
          'uniform float uRadius;',
          'uniform float uWidth;',
          'uniform float uAmplitude;',
          'uniform float uChromatic;',
          'uniform float uAspect;',
        ],
      },
      {
        name: 'SelectiveBloomFilter',
        src: SELECTIVE_BLOOM_FRAG,
        uniforms: [
          'uniform float uThreshold;',
          'uniform float uIntensity;',
          'uniform float uSpread;',
          'uniform vec2 uTexelSize;',
        ],
      },
      {
        name: 'EnergyFlowFilter',
        src: ENERGY_FLOW_FRAG,
        uniforms: [
          'uniform float uTime;',
          'uniform float uAmplitude;',
          'uniform float uFrequency;',
        ],
      },
    ];

    for (const s of shaders) {
      expect(s.src, `${s.name} must declare in vec2 vTextureCoord`).toContain('in vec2 vTextureCoord;');
      expect(s.src, `${s.name} must declare out vec4 finalColor`).toContain('out vec4 finalColor;');
      expect(s.src, `${s.name} must declare uniform sampler2D uTexture`).toContain(
        'uniform sampler2D uTexture;',
      );
      expect(s.src, `${s.name} must use GLSL 300 es texture()`).toContain('texture(uTexture,');
      expect(s.src, `${s.name} must clamp UV to uInputClamp`).toContain('uInputClamp');

      // Ensure zero deprecated PixiJS v7 / WebGL1-only tokens
      expect(s.src).not.toMatch(/\bgl_FragColor\b/);
      expect(s.src).not.toMatch(/\bvarying\b/);
      expect(s.src).not.toMatch(/\btexture2D\b/);
      expect(s.src).not.toMatch(/\buSampler\b/);

      // Ensure no helper function parameters use `in`/`out` qualifiers (breaks PixiJS WebGL1 define pass)
      expect(s.src).not.toMatch(/\(\s*(?:in|out)\s+(?:vec[234]|float)/);

      for (const u of s.uniforms) {
        expect(s.src, `${s.name} missing uniform ${u}`).toContain(u);
      }
    }

    // SelectiveBloomFilter uses 13-tap kernel: 1 base texture sample + 12 sampleBright offset taps
    const brightTapCalls = SELECTIVE_BLOOM_FRAG.match(/sampleBright\(/g) ?? [];
    // 1 definition + 12 calls = 13 occurrences (plus base sample = 13 total taps)
    expect(brightTapCalls.length).toBe(13);
  });

  it('degrades gracefully without throwing in headless Node or non-WebGL renderers', () => {
    // 1. Non-WebGL renderer (e.g. WebGPU) always returns a safe no-op suite
    const webgpuSuite = createBattleShaderSuite({ renderer: { type: RendererType.WEBGPU } });
    expect(webgpuSuite.supported).toBe(false);
    expect(webgpuSuite.shockwave).toBeNull();
    expect(webgpuSuite.bloom).toBeNull();
    expect(webgpuSuite.energyFlow).toBeNull();
    expect(() => webgpuSuite.update(16)).not.toThrow();
    expect(() => webgpuSuite.destroy()).not.toThrow();

    // 2. Headless Node environment without document / WebGL context catches cleanly
    const hadDocument = typeof (globalThis as { document?: unknown }).document !== 'undefined';
    if (!hadDocument) {
      const headlessSuite = createBattleShaderSuite();
      expect(headlessSuite.supported).toBe(false);
      expect(headlessSuite.shockwave).toBeNull();
      expect(headlessSuite.bloom).toBeNull();
      expect(headlessSuite.energyFlow).toBeNull();
      expect(() => headlessSuite.update(16)).not.toThrow();
      expect(() => headlessSuite.destroy()).not.toThrow();
    }
  });

  it('instantiates ShockwaveFilter + ShockwaveController with 0ms idle overhead and 380ms active window', () => {
    restoreDocument = installMockWebGlDocument();

    const ctrl = new ShockwaveController();
    const filter = ctrl.filter;

    expect(filter).toBeInstanceOf(ShockwaveFilter);
    expect(filter.compatibleRenderers).toBe(RendererType.WEBGL);
    expect(ctrl.durationMs).toBe(380);

    // Idle at construction: disabled -> 0 ms GPU cost
    expect(ctrl.isActive).toBe(false);
    expect(ctrl.progress).toBe(0);
    expect(filter.enabled).toBe(false);
    expect(filter.amplitude).toBe(0);
    expect(filter.chromatic).toBe(0);
    expect(ctrl.update(16)).toBe(false);
    expect(filter.enabled).toBe(false);

    // Trigger shockwave with out-of-range coordinates (should clamp cleanly to [0..1])
    ctrl.trigger(0.35, 0.72, 1.4);
    expect(ctrl.isActive).toBe(true);
    expect(filter.enabled).toBe(true);
    expect(filter.center[0]).toBeCloseTo(0.35, 5);
    expect(filter.center[1]).toBeCloseTo(0.72, 5);
    expect(filter.amplitude).toBeGreaterThan(0);
    expect(filter.chromatic).toBeGreaterThan(0);

    const startRadius = filter.radius;
    const startAmp = filter.amplitude;

    // Advance halfway (190ms): radius expands, amplitude & chromatic decay smoothly
    expect(ctrl.update(190)).toBe(true);
    expect(ctrl.isActive).toBe(true);
    expect(ctrl.progress).toBeCloseTo(0.5, 4);
    expect(filter.enabled).toBe(true);
    expect(filter.radius).toBeGreaterThan(startRadius);
    expect(filter.amplitude).toBeGreaterThan(0);
    expect(filter.amplitude).toBeLessThan(startAmp);

    // Verify apply() auto-updates uAspect from input frame dimensions
    const applyFilter = vi.fn();
    const fakeManager = { applyFilter } as unknown as FilterSystem;
    const fakeInput = { frame: { width: 540, height: 960 } } as unknown as Texture;
    filter.apply(fakeManager, fakeInput, {} as RenderSurface, false);
    expect(filter.aspect).toBeCloseTo(540 / 960, 5);
    expect(applyFilter).toHaveBeenCalledTimes(1);

    // Advance past 380ms total -> auto-disables cleanly
    expect(ctrl.update(200)).toBe(false);
    expect(ctrl.isActive).toBe(false);
    expect(ctrl.progress).toBe(0);
    expect(filter.enabled).toBe(false);
    expect(filter.amplitude).toBe(0);
    expect(filter.chromatic).toBe(0);
    expect(filter.radius).toBe(0);

    // Immediate reset mid-wave disables immediately
    ctrl.trigger(1.5, -0.2, 1.0);
    expect(filter.center[0]).toBe(1);
    expect(filter.center[1]).toBe(0);
    ctrl.reset();
    expect(ctrl.isActive).toBe(false);
    expect(filter.enabled).toBe(false);
  });

  it('instantiates SelectiveBloomFilter (resolution 0.5) and EnergyFlowFilter with uniform syncing', () => {
    restoreDocument = installMockWebGlDocument();

    const bloom = new SelectiveBloomFilter();
    expect(bloom.resolution).toBe(0.5);
    expect(bloom.compatibleRenderers).toBe(RendererType.WEBGL);
    expect(bloom.threshold).toBeCloseTo(0.36, 4);
    expect(bloom.intensity).toBeCloseTo(0.95, 4);
    expect(bloom.spread).toBeCloseTo(2.6, 4);

    bloom.threshold = 0.45;
    bloom.intensity = 1.2;
    bloom.spread = 3.0;
    expect(bloom.threshold).toBeCloseTo(0.45, 4);
    expect(bloom.intensity).toBeCloseTo(1.2, 4);
    expect(bloom.spread).toBeCloseTo(3.0, 4);

    const applyFilter = vi.fn();
    const fakeManager = { applyFilter } as unknown as FilterSystem;
    const fakeInput = { source: { width: 270, height: 480 } } as unknown as Texture;
    bloom.apply(fakeManager, fakeInput, {} as RenderSurface, false);
    expect(bloom.texelSize[0]).toBeCloseTo(1 / 270, 6);
    expect(bloom.texelSize[1]).toBeCloseTo(1 / 480, 6);
    expect(applyFilter).toHaveBeenCalledTimes(1);

    const flow = new EnergyFlowFilter();
    expect(flow.compatibleRenderers).toBe(RendererType.WEBGL);
    expect(flow.time).toBe(0);
    expect(flow.amplitude).toBeGreaterThan(0);
    expect(flow.frequency).toBeGreaterThan(0);

    flow.advance(250);
    expect(flow.time).toBeCloseTo(0.25, 5);
    // Verify wrap-around preserves mobile mediump float precision over long sessions
    flow.time = 1002.5;
    expect(flow.time).toBeCloseTo(2.5, 5);
    flow.amplitude = 0.008;
    flow.frequency = 22;
    expect(flow.amplitude).toBeCloseTo(0.008, 6);
    expect(flow.frequency).toBe(22);

    // Full suite creation under WebGL renderer
    const suite = createBattleShaderSuite({
      renderer: { type: RendererType.WEBGL },
      aspect: 540 / 960,
    });
    expect(suite.supported).toBe(true);
    expect(suite.shockwave).toBeInstanceOf(ShockwaveController);
    expect(suite.bloom).toBeInstanceOf(SelectiveBloomFilter);
    expect(suite.energyFlow).toBeInstanceOf(EnergyFlowFilter);
    expect(suite.shockwave!.isActive).toBe(false);

    suite.shockwave!.trigger(0.5, 0.4, 1.0);
    suite.update(100);
    expect(suite.shockwave!.isActive).toBe(true);
    expect(suite.energyFlow!.time).toBeCloseTo(0.1, 5);

    expect(() => suite.destroy()).not.toThrow();
  });
});
