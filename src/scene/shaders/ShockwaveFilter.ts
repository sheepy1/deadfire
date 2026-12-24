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
 * Full-screen radial refraction shockwave + RGB chromatic dispersion fragment shader.
 * Written in PixiJS v8 WebGL2 / GLSL 300 es syntax (compatible with PixiJS GlProgram
 * preprocessor across Chrome Metal, Safari WebKit, and mobile WebGL2).
 */
export const SHOCKWAVE_FRAG = /* glsl */ `
in vec2 vTextureCoord;
out vec4 finalColor;

uniform sampler2D uTexture;
uniform vec4 uInputClamp;

uniform vec2 uCenter;
uniform float uRadius;
uniform float uWidth;
uniform float uAmplitude;
uniform float uChromatic;
uniform float uAspect;

void main()
{
    vec2 baseUv = clamp(vTextureCoord, uInputClamp.xy, uInputClamp.zw);
    if (uAmplitude <= 0.00005 && uChromatic <= 0.00005) {
        finalColor = texture(uTexture, baseUv);
        return;
    }

    vec2 uvScale = max(uInputClamp.xy + uInputClamp.zw, vec2(0.0001));
    vec2 normUv = vTextureCoord / uvScale;

    float safeAspect = max(uAspect, 0.001);
    vec2 diff = normUv - uCenter;
    diff.x *= safeAspect;

    float dist = length(diff);
    float safeWidth = max(uWidth, 0.004);
    float delta = dist - uRadius;

    // Smooth Gaussian shock ring envelope around uRadius
    float band = exp(-(delta * delta) / (2.0 * safeWidth * safeWidth));
    if (band <= 0.0005) {
        finalColor = texture(uTexture, baseUv);
        return;
    }

    // Sinusoidal radial compression + rarefaction ripple
    float wave = sin(clamp(delta / safeWidth, -3.14159265, 3.14159265) * 1.5707963) * band;
    vec2 dir = dist > 0.0001 ? (diff / dist) : vec2(0.0, 0.0);
    vec2 uvDir = vec2(dir.x / safeAspect, dir.y);

    vec2 dispUv = uvDir * (wave * uAmplitude) * uvScale;
    vec2 chromaUv = uvDir * (band * uChromatic) * uvScale;

    vec2 uvR = clamp(baseUv + dispUv + chromaUv, uInputClamp.xy, uInputClamp.zw);
    vec2 uvG = clamp(baseUv + dispUv, uInputClamp.xy, uInputClamp.zw);
    vec2 uvB = clamp(baseUv + dispUv - chromaUv, uInputClamp.xy, uInputClamp.zw);

    vec4 sampleR = texture(uTexture, uvR);
    vec4 sampleG = texture(uTexture, uvG);
    vec4 sampleB = texture(uTexture, uvB);

    // Subtle specular crest glint along the expanding shock front (premultiplied-alpha safe)
    float crest = exp(-(delta * delta) / max(0.00001, 0.22 * safeWidth * safeWidth));
    float sheen = crest * uAmplitude * 3.2;

    float alpha = sampleG.a;
    vec3 rgb = vec3(sampleR.r, sampleG.g, sampleB.b) + vec3(sheen * alpha);

    finalColor = vec4(rgb, alpha);
}
`;

export interface ShockwaveFilterOptions extends FilterOptions {
  /** Normalized shockwave epicenter [0..1, 0..1], default [0.5, 0.5] */
  center?: readonly [number, number];
  /** Initial ring radius in aspect-normalized screen height units, default 0 */
  radius?: number;
  /** Ring half-width in normalized units, default 0.075 */
  width?: number;
  /** Radial UV refraction amplitude, default 0 */
  amplitude?: number;
  /** RGB chromatic dispersion offset strength, default 0 */
  chromatic?: number;
  /** Viewport width / height aspect ratio, default 540 / 960 (0.5625) */
  aspect?: number;
  /** Automatically sync uAspect from filter input frame dimensions on apply(), default true */
  autoAspect?: boolean;
}

interface ShockwaveUniforms {
  uCenter: Float32Array;
  uRadius: number;
  uWidth: number;
  uAmplitude: number;
  uChromatic: number;
  uAspect: number;
}

export class ShockwaveFilter extends Filter {
  public autoAspect: boolean;

  constructor(options: ShockwaveFilterOptions = {}) {
    const {
      center = [0.5, 0.5],
      radius = 0,
      width = 0.075,
      amplitude = 0,
      chromatic = 0,
      aspect = 540 / 960,
      autoAspect = true,
      ...filterOptions
    } = options;

    const glProgram = GlProgram.from({
      vertex: defaultFilterVert,
      fragment: SHOCKWAVE_FRAG,
      name: 'deadfire-shockwave-filter',
    });

    const shockwaveUniforms = new UniformGroup({
      uCenter: { value: new Float32Array([center[0], center[1]]), type: 'vec2<f32>' },
      uRadius: { value: radius, type: 'f32' },
      uWidth: { value: width, type: 'f32' },
      uAmplitude: { value: amplitude, type: 'f32' },
      uChromatic: { value: chromatic, type: 'f32' },
      uAspect: { value: aspect, type: 'f32' },
    });

    super({
      resolution: 'inherit',
      padding: 0,
      antialias: 'off',
      ...filterOptions,
      glProgram,
      resources: {
        shockwaveUniforms,
      },
    });

    this.autoAspect = autoAspect;
  }

  private get _uniforms(): ShockwaveUniforms {
    return this.resources.shockwaveUniforms.uniforms as ShockwaveUniforms;
  }

  public override apply(
    filterManager: FilterSystem,
    input: Texture,
    output: RenderSurface,
    clearMode: boolean,
  ): void {
    if (this.autoAspect && input.frame.height > 0) {
      this._uniforms.uAspect = input.frame.width / input.frame.height;
    }
    filterManager.applyFilter(this, input, output, clearMode);
  }

  get center(): Float32Array {
    return this._uniforms.uCenter;
  }

  set center(value: readonly [number, number] | Float32Array) {
    this.setCenter(value[0] ?? 0.5, value[1] ?? 0.5);
  }

  public setCenter(normX: number, normY: number): void {
    const c = this._uniforms.uCenter;
    c[0] = Math.max(0, Math.min(1, normX));
    c[1] = Math.max(0, Math.min(1, normY));
  }

  get radius(): number {
    return this._uniforms.uRadius;
  }

  set radius(value: number) {
    this._uniforms.uRadius = Math.max(0, value);
  }

  get width(): number {
    return this._uniforms.uWidth;
  }

  set width(value: number) {
    this._uniforms.uWidth = Math.max(0.004, value);
  }

  get amplitude(): number {
    return this._uniforms.uAmplitude;
  }

  set amplitude(value: number) {
    this._uniforms.uAmplitude = Math.max(0, value);
  }

  get chromatic(): number {
    return this._uniforms.uChromatic;
  }

  set chromatic(value: number) {
    this._uniforms.uChromatic = Math.max(0, value);
  }

  get aspect(): number {
    return this._uniforms.uAspect;
  }

  set aspect(value: number) {
    this._uniforms.uAspect = Math.max(0.01, value);
  }
}

export interface ShockwaveControllerOptions {
  /** Reuse an existing ShockwaveFilter instance instead of creating a new one */
  filter?: ShockwaveFilter;
  /** Filter constructor options when creating a new filter */
  filterOptions?: ShockwaveFilterOptions;
  /** Active wave duration in ms before auto-disabling the filter (0ms idle GPU cost), default 380 */
  durationMs?: number;
  /** Maximum normalized shockwave expansion radius, default 0.82 */
  maxRadius?: number;
  /** Base refraction amplitude at strength = 1.0, default 0.032 */
  baseAmplitude?: number;
  /** Base RGB chromatic aberration offset at strength = 1.0, default 0.011 */
  baseChromatic?: number;
  /** Base wave band width, default 0.075 */
  baseWidth?: number;
}

/**
 * Lightweight zero-allocation shockwave pulse controller.
 * Keeps `filter.enabled = false` at all times except during the active 380ms shockwave window,
 * guaranteeing 0 ms idle GPU overhead.
 */
export class ShockwaveController {
  public readonly filter: ShockwaveFilter;
  public readonly durationMs: number;
  private readonly maxRadius: number;
  private readonly baseAmplitude: number;
  private readonly baseChromatic: number;
  private readonly baseWidth: number;

  private _active = false;
  private _elapsedMs = 0;
  private _strength = 1;

  constructor(options: ShockwaveControllerOptions = {}) {
    this.filter = options.filter ?? new ShockwaveFilter(options.filterOptions);
    this.durationMs = Math.max(60, options.durationMs ?? 380);
    this.maxRadius = options.maxRadius ?? 0.82;
    this.baseAmplitude = options.baseAmplitude ?? 0.032;
    this.baseChromatic = options.baseChromatic ?? 0.011;
    this.baseWidth = options.baseWidth ?? 0.075;

    this.reset();
  }

  /** Whether a shockwave pulse is currently active (filter enabled). */
  public get isActive(): boolean {
    return this._active;
  }

  /** Normalized playback progress [0..1] while active, 0 when idle. */
  public get progress(): number {
    if (!this._active) return 0;
    return Math.min(1, this._elapsedMs / this.durationMs);
  }

  /**
   * Trigger a radial shockwave at normalized viewport coordinates (normX, normY in [0..1]).
   * @param normX Normalized horizontal center (0 = left, 1 = right)
   * @param normY Normalized vertical center (0 = top, 1 = bottom)
   * @param strength Intensity multiplier (clamped to [0.2, 2.0], default 1.0)
   */
  public trigger(normX: number, normY: number, strength = 1): void {
    const safeStrength = Number.isFinite(strength) ? Math.max(0.2, Math.min(2.0, strength)) : 1;
    this._active = true;
    this._elapsedMs = 0;
    this._strength = safeStrength;

    this.filter.setCenter(normX, normY);
    this.filter.radius = 0.015;
    this.filter.width = this.baseWidth * 0.78;
    this.filter.amplitude = this.baseAmplitude * safeStrength;
    this.filter.chromatic = this.baseChromatic * safeStrength;
    this.filter.enabled = true;
  }

  /**
   * Advance the shockwave simulation by `dtMs` milliseconds.
   * Automatically disables `filter.enabled = false` once the 380ms window completes.
   * @returns Current `isActive` state after update.
   */
  public update(dtMs: number): boolean {
    if (!this._active) {
      if (this.filter.enabled) {
        this.filter.enabled = false;
      }
      return false;
    }

    const safeDt = Number.isFinite(dtMs) && dtMs > 0 ? dtMs : 0;
    this._elapsedMs += safeDt;

    const t = this._elapsedMs / this.durationMs;
    if (t >= 1) {
      this.reset();
      return false;
    }

    // Cubic ease-out radius expansion + quadratic amplitude/chromatic decay
    const inv = 1 - t;
    const easeOut = 1 - inv * inv * inv;
    const decay = inv * inv;

    this.filter.radius = 0.015 + easeOut * this.maxRadius;
    this.filter.width = this.baseWidth * (0.78 + 0.62 * t);
    this.filter.amplitude = this.baseAmplitude * this._strength * decay;
    this.filter.chromatic = this.baseChromatic * this._strength * decay;
    this.filter.enabled = true;
    return true;
  }

  /** Immediately stop any active wave and disable the filter (0 ms GPU cost). */
  public reset(): void {
    this._active = false;
    this._elapsedMs = 0;
    this._strength = 1;
    this.filter.radius = 0;
    this.filter.amplitude = 0;
    this.filter.chromatic = 0;
    this.filter.enabled = false;
  }
}
