import type { Pt } from './color/lut';
import { SUN_OFF, type Sun } from './color/sun';
import { DEFAULT_GEO, type Geo } from './geo';

export interface Adjust {
  exposure: number;
  contrast: number;
  highlights: number;
  shadows: number;
  whites: number;
  blacks: number;
  temperature: number;
  tint: number;
  vibrance: number;
  saturation: number;
  sharpen: number;
  fade: number;
  vignette: number;
  grain: number;
  grainSize: number; // 0..100
  grainRough: number; // 0..100
  grainColor: number; // 0..100
  soften: number; // desfoque suave geral
  glow: number; // brilho difuso (efeito sonho)
  motion: number; // desfoque de movimento
  motionAngle: number; // -90..90 graus
  motionBg: number; // 1 = só no fundo (pessoas pintadas ficam nítidas)
}

export type AdjustKey = keyof Adjust;

export interface Curves {
  m: Pt[];
  r: Pt[];
  g: Pt[];
  b: Pt[];
}

export type BlurShape = 'radial' | 'linear' | 'all';

export interface Blur {
  enabled: boolean;
  shape: BlurShape;
  amount: number; // 0..100
  cx: number; // 0..1
  cy: number;
  radius: number; // 0..100 (% da menor dimensão)
  feather: number; // 0..100
  angle: number; // graus
  invert: boolean;
  bokeh?: number; // 0..100 bolinhas de luz no fundo
}

export interface Auto {
  on: boolean;
  amount: number; // 0..100
  lo: [number, number, number];
  hi: [number, number, number];
}

export interface EditState {
  adjust: Adjust;
  curves: Curves;
  filter: string | null;
  intensity: number; // 0..100
  blur: Blur;
  auto: Auto;
  suns: Sun[]; // camadas de luz (até 4)
  sunSel: number; // camada sendo editada
  geo: Geo; // recorte, giro, espelho
}

export const DEFAULT_ADJUST: Adjust = {
  exposure: 0,
  contrast: 0,
  highlights: 0,
  shadows: 0,
  whites: 0,
  blacks: 0,
  temperature: 0,
  tint: 0,
  vibrance: 0,
  saturation: 0,
  sharpen: 0,
  fade: 0,
  vignette: 0,
  grain: 0,
  grainSize: 30,
  grainRough: 50,
  grainColor: 0,
  soften: 0,
  glow: 0,
  motion: 0,
  motionAngle: 0,
  motionBg: 0,
};

export const IDENTITY_CURVE: Pt[] = [
  [0, 0],
  [1, 1],
];

export function defaultState(): EditState {
  return {
    adjust: { ...DEFAULT_ADJUST },
    curves: { m: [...IDENTITY_CURVE], r: [...IDENTITY_CURVE], g: [...IDENTITY_CURVE], b: [...IDENTITY_CURVE] },
    filter: null,
    intensity: 100,
    blur: {
      enabled: false,
      shape: 'radial',
      amount: 55,
      cx: 0.5,
      cy: 0.5,
      radius: 22,
      feather: 30,
      angle: 0,
      invert: false,
      bokeh: 60,
    },
    auto: { on: false, amount: 100, lo: [0, 0, 0], hi: [1, 1, 1] },
    suns: [{ ...SUN_OFF }],
    sunSel: 0,
    geo: JSON.parse(JSON.stringify(DEFAULT_GEO)),
  };
}

export const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v));

/** Histórico de desfazer/refazer. Cada entrada guarda o estado e, se houver, a máscara do pincel. */
export interface Snapshot {
  state: EditState;
  mask: ImageData | null;
}

export class History {
  private stack: Snapshot[] = [];
  private index = -1;
  constructor(private limit = 60) {}
  push(s: Snapshot) {
    this.stack = this.stack.slice(0, this.index + 1);
    this.stack.push(s);
    if (this.stack.length > this.limit) this.stack.shift();
    this.index = this.stack.length - 1;
  }
  reset(s: Snapshot) {
    this.stack = [s];
    this.index = 0;
  }
  undo(): Snapshot | null {
    if (this.index <= 0) return null;
    return this.stack[--this.index];
  }
  redo(): Snapshot | null {
    if (this.index >= this.stack.length - 1) return null;
    return this.stack[++this.index];
  }
  get canUndo() {
    return this.index > 0;
  }
  get canRedo() {
    return this.index < this.stack.length - 1;
  }
}
