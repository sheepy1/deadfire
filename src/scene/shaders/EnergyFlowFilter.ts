import {
  Filter,
  GlProgram,
  UniformGroup,
  defaultFilterVert,
  type FilterOptions,
} from 'pixi.js';

/**
 * Real-time GPU fluid heat-haze / swirling plasma micro-distortion fragment shader.
 * Ideal for `tornadoLayer` and high-energy beams, imparting organic rising thermal
 * refraction and subtle traveling energy shimmer to hand-painted vortex funnels.
 */
export const ENERGY_FLOW_FRAG = /* glsl */ `
in vec2 vTextureCoord;
out vec4 finalColor;

uniform sampler2D uTexture;
uniform vec4 uInputClamp;

uniform float uTime;
uniform float uAmplitude;
uniform float uFrequency;

void main()
{
    vec2 baseUv = clamp(vTextureCoord, uInputClamp.xy, uInputClamp.zw);
    if (uAmplitude <= 0.00001) {
        finalColor = texture(uTexture, baseUv);
        return;
    }

    vec2 uvScale = max(uInputClamp.xy + uInputClamp.zw, vec2(0.0001));
    vec2 normUv = vTextureCoord / uvScale;

    // Dual-octave rising helical heat-haze + lateral airflow shear
    float phasePrimary = normUv.y * uFrequency - uTime * 5.2;
    float crossMod = cos(normUv.x * (uFrequency * 0.55) + uTime * 2.4);
    float waveX = sin(phasePrimary + crossMod * 1.15)
                + 0.42 * sin(normUv.y * (uFrequency * 2.15) - uTime * 8.6 + normUv.x * 6.5);
    float waveY = cos(normUv.x * (uFrequency * 0.85) - uTime * 4.1
                + sin(normUv.y * (uFrequency * 0.68) - uTime * 3.4));

    vec2 offsetUv = vec2(waveX * uAmplitude, waveY * uAmplitude * 0.55) * uvScale;
    vec2 warpedUv = clamp(baseUv + offsetUv, uInputClamp.xy, uInputClamp.zw);
    vec4 color = texture(uTexture, warpedUv);

    // Subtle traveling energy sheen along swirling crests (preserves premultiplied alpha)
    float shimmer = 1.0 + 0.075 * clamp(waveX, -1.0, 1.0) * clamp(uAmplitude * 160.0, 0.0, 1.0);
    color.rgb *= shimmer;

    finalColor = color;
}
`;

export interface EnergyFlowFilterOptions extends FilterOptions {
  /** Initial animation time in seconds, default 0 */
  time?: number;
  /** UV refraction amplitude in normalized filter units, default 0.0042 */
  amplitude?: number;
  /** Spatial ripple wave frequency, default 18.0 */
  frequency?: number;
}

interface EnergyFlowUniforms {
  uTime: number;
  uAmplitude: number;
  uFrequency: number;
}

const TIME_WRAP_SECONDS = 1000;

export class EnergyFlowFilter extends Filter {
  constructor(options: EnergyFlowFilterOptions = {}) {
    const {
      time = 0,
      amplitude = 0.0042,
      frequency = 18.0,
      padding = 8,
      resolution = 'inherit',
      antialias = 'off',
      ...filterOptions
    } = options;

    const glProgram = GlProgram.from({
      vertex: defaultFilterVert,
      fragment: ENERGY_FLOW_FRAG,
      name: 'deadfire-energy-flow-filter',
    });

    const energyFlowUniforms = new UniformGroup({
      uTime: { value: time, type: 'f32' },
      uAmplitude: { value: amplitude, type: 'f32' },
      uFrequency: { value: frequency, type: 'f32' },
    });

    super({
      padding,
      resolution,
      antialias,
      ...filterOptions,
      glProgram,
      resources: {
        energyFlowUniforms,
      },
    });
  }

  private get _uniforms(): EnergyFlowUniforms {
    return this.resources.energyFlowUniforms.uniforms as EnergyFlowUniforms;
  }

  get time(): number {
    return this._uniforms.uTime;
  }

  set time(value: number) {
    const safe = Number.isFinite(value) ? value : 0;
    this._uniforms.uTime = ((safe % TIME_WRAP_SECONDS) + TIME_WRAP_SECONDS) % TIME_WRAP_SECONDS;
  }

  get amplitude(): number {
    return this._uniforms.uAmplitude;
  }

  set amplitude(value: number) {
    this._uniforms.uAmplitude = Math.max(0, value);
  }

  get frequency(): number {
    return this._uniforms.uFrequency;
  }

  set frequency(value: number) {
    this._uniforms.uFrequency = Math.max(0.5, value);
  }

  /** Advance internal wave phase by `dtMs` milliseconds with mobile-safe float wrap. */
  public advance(dtMs: number): void {
    if (!Number.isFinite(dtMs) || dtMs <= 0) return;
    this.time = this._uniforms.uTime + dtMs * 0.001;
  }
}
