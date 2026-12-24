import {
  Filter,
  GlProgram,
  UniformGroup,
  defaultFilterVert,
  type FilterOptions,
  type FilterSystem,
  type RenderSurface,
  type Texture,
} from 'pixi.js';

/**
 * Single-pass 13-tap selective HDR neon bloom fragment shader.
 * Designed specifically for `additiveFxLayer` (lasers, EMP lightning pillars, fireballs,
 * tracer needles, core halos) at `resolution: 0.5` so bright emissive VFX gain silky bloom
 * while zombies and crisp damage popups on separate layers remain razor-sharp.
 */
export const SELECTIVE_BLOOM_FRAG = /* glsl */ `
in vec2 vTextureCoord;
out vec4 finalColor;

uniform sampler2D uTexture;
uniform vec4 uInputClamp;

uniform float uThreshold;
uniform float uIntensity;
uniform float uSpread;
uniform vec2 uTexelSize;

vec3 extractBright(vec4 sampleColor)
{
    // Max-channel energy preserves vivid saturated neon cyan / violet / orange hues
    float peak = max(sampleColor.r, max(sampleColor.g, sampleColor.b));
    float knee = 0.18;
    float soft = clamp((peak - uThreshold + knee) / (2.0 * knee), 0.0, 1.0);
    float contrib = max(peak - uThreshold, 0.0) + soft * soft * knee;
    float weight = contrib / max(peak, 0.0001);
    return sampleColor.rgb * weight;
}

vec3 sampleBright(vec2 uv)
{
    return extractBright(texture(uTexture, clamp(uv, uInputClamp.xy, uInputClamp.zw)));
}

void main()
{
    vec2 baseUv = clamp(vTextureCoord, uInputClamp.xy, uInputClamp.zw);
    vec4 base = texture(uTexture, baseUv);

    if (uIntensity <= 0.0001) {
        finalColor = base;
        return;
    }

    vec2 step1 = uTexelSize * uSpread;
    vec2 stepDiag = step1 * 1.41421356;
    vec2 step2 = step1 * 2.55;

    // 13-tap optimized cross + diagonal bright-pass kernel (weights sum to 1.00)
    vec3 bloom = extractBright(base) * 0.16;

    // Inner cardinal cross (4 taps x 0.10 = 0.40)
    bloom += sampleBright(baseUv + vec2(step1.x, 0.0)) * 0.10;
    bloom += sampleBright(baseUv - vec2(step1.x, 0.0)) * 0.10;
    bloom += sampleBright(baseUv + vec2(0.0, step1.y)) * 0.10;
    bloom += sampleBright(baseUv - vec2(0.0, step1.y)) * 0.10;

    // Mid diagonal diamond (4 taps x 0.065 = 0.26)
    bloom += sampleBright(baseUv + vec2(stepDiag.x, stepDiag.y)) * 0.065;
    bloom += sampleBright(baseUv + vec2(-stepDiag.x, stepDiag.y)) * 0.065;
    bloom += sampleBright(baseUv + vec2(stepDiag.x, -stepDiag.y)) * 0.065;
    bloom += sampleBright(baseUv + vec2(-stepDiag.x, -stepDiag.y)) * 0.065;

    // Outer wide cardinal bloom halo (4 taps x 0.045 = 0.18)
    bloom += sampleBright(baseUv + vec2(step2.x, 0.0)) * 0.045;
    bloom += sampleBright(baseUv - vec2(step2.x, 0.0)) * 0.045;
    bloom += sampleBright(baseUv + vec2(0.0, step2.y)) * 0.045;
    bloom += sampleBright(baseUv - vec2(0.0, step2.y)) * 0.045;

    // Premultiplied-alpha emissive bloom: adding RGB while preserving base.a lets
    // transparent halo pixels composite purely additively onto the battlefield with zero dark fringe.
    vec3 outRgb = base.rgb + bloom * uIntensity;
    finalColor = vec4(outRgb, base.a);
}
`;

export interface SelectiveBloomFilterOptions extends FilterOptions {
  /** Bright-pass luminance threshold [0..1], default 0.36 */
  threshold?: number;
  /** Bloom additive gain intensity, default 0.95 */
  intensity?: number;
  /** Kernel sampling spread multiplier in texels, default 2.6 */
  spread?: number;
  /** Initial texel size [1/w, 1/h], auto-updated on apply() when autoTexelSize is true */
  texelSize?: readonly [number, number];
  /** Automatically update uTexelSize from input texture resolution on apply(), default true */
  autoTexelSize?: boolean;
}

interface BloomUniforms {
  uThreshold: number;
  uIntensity: number;
  uSpread: number;
  uTexelSize: Float32Array;
}

export class SelectiveBloomFilter extends Filter {
  public autoTexelSize: boolean;

  constructor(options: SelectiveBloomFilterOptions = {}) {
    const {
      threshold = 0.36,
      intensity = 0.95,
      spread = 2.6,
      texelSize = [1 / 540, 1 / 960],
      autoTexelSize = true,
      resolution = 0.5,
      padding = 0,
      antialias = 'off',
      ...filterOptions
    } = options;

    const glProgram = GlProgram.from({
      vertex: defaultFilterVert,
      fragment: SELECTIVE_BLOOM_FRAG,
      name: 'deadfire-selective-bloom-filter',
    });

    const bloomUniforms = new UniformGroup({
      uThreshold: { value: threshold, type: 'f32' },
      uIntensity: { value: intensity, type: 'f32' },
      uSpread: { value: spread, type: 'f32' },
      uTexelSize: { value: new Float32Array([texelSize[0], texelSize[1]]), type: 'vec2<f32>' },
    });

    super({
      resolution,
      padding,
      antialias,
      ...filterOptions,
      glProgram,
      resources: {
        bloomUniforms,
      },
    });

    this.autoTexelSize = autoTexelSize;
  }

  private get _uniforms(): BloomUniforms {
    return this.resources.bloomUniforms.uniforms as BloomUniforms;
  }

  public override apply(
    filterManager: FilterSystem,
    input: Texture,
    output: RenderSurface,
    clearMode: boolean,
  ): void {
    if (this.autoTexelSize) {
      const w = Math.max(1, input.source.width);
      const h = Math.max(1, input.source.height);
      const t = this._uniforms.uTexelSize;
      t[0] = 1 / w;
      t[1] = 1 / h;
    }
    filterManager.applyFilter(this, input, output, clearMode);
  }

  get threshold(): number {
    return this._uniforms.uThreshold;
  }

  set threshold(value: number) {
    this._uniforms.uThreshold = Math.max(0, Math.min(1, value));
  }

  get intensity(): number {
    return this._uniforms.uIntensity;
  }

  set intensity(value: number) {
    this._uniforms.uIntensity = Math.max(0, value);
  }

  get spread(): number {
    return this._uniforms.uSpread;
  }

  set spread(value: number) {
    this._uniforms.uSpread = Math.max(0.25, value);
  }

  get texelSize(): Float32Array {
    return this._uniforms.uTexelSize;
  }

  set texelSize(value: readonly [number, number] | Float32Array) {
    this.setTexelSize(value[0] ?? 1 / 540, value[1] ?? 1 / 960);
  }

  public setTexelSize(x: number, y: number): void {
    const t = this._uniforms.uTexelSize;
    t[0] = Math.max(1e-6, x);
    t[1] = Math.max(1e-6, y);
  }
}
