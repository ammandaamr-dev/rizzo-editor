// Filtros: cada um é uma "receita" de cor (curvas, matiz, tonalização) que vira
// uma LUT 3D. Nomes e looks originais, inspirados em estilos populares de edição.
import type { Recipe } from './lut';
import type { Adjust } from '../state';

export interface FilterDef {
  id: string;
  name: string;
  group: string;
  /** Inspiração, mostrada como dica */
  hint: string;
  recipe: Recipe;
  /** Ajustes que o filtro liga junto (ex.: vinheta). Voltam ao normal ao trocar de filtro. */
  adjust?: Partial<Adjust>;
}

export const GROUPS = ['Rizzo', 'Natural', 'Filme', 'Moody', 'Cinema', 'Vintage', 'P&B'] as const;

export const FILTERS: FilterDef[] = [
  // ——— Natal: tirado da edição da Amanda (IMG_5306 x original IMG_5307) ———
  {
    id: 'natal',
    name: 'Natal',
    group: 'Rizzo',
    hint: 'Luzes douradas, pele quente, mais contraste e cantos escuros',
    recipe: {
      curves: {
        r: [[0, 0], [0.15, 0.19], [0.35, 0.455], [0.6, 0.765], [0.85, 0.94], [1, 0.975]],
        g: [[0, 0], [0.15, 0.15], [0.35, 0.39], [0.6, 0.69], [0.85, 0.83], [1, 0.95]],
        b: [[0, 0], [0.15, 0.145], [0.35, 0.38], [0.6, 0.69], [0.85, 0.785], [1, 0.92]],
      },
      sat: 1.145,
    },
    adjust: { vignette: -52 },
  },
  // ——— Lago: preset do Lightroom da Amanda ("Lago versão atualizada.xmp"), traduzido ———
  // Lightroom → app: exposição +0.28 EV, contraste +28, realces -10, sombras +8, brancos +16,
  // pretos -4, temp +6 / matiz +11, vibração +7, saturação +6, nitidez 19, granulado 11 (tam. 49,
  // aspereza 51), brilho 3, vinheta -63 (ponto médio 38). HSL e color grading vão na LUT.
  {
    id: 'lago',
    name: 'Lago',
    group: 'Rizzo',
    hint: 'Seu preset do Lightroom: luminoso, contraste suave, laranjas e amarelos contidos, cantos escuros',
    recipe: {
      // sombras +5 do color grading
      curves: { m: [[0, 0.012], [0.25, 0.262], [1, 1]] },
      hsl: [
        { hue: 0, shift: 0.3, sat: 1.04 },
        { hue: 30, shift: -2.4, sat: 0.93, lum: 0.94 },
        { hue: 60, shift: -3, sat: 0.91, lum: 0.88 },
        { hue: 120, shift: 1.8, sat: 1.01, lum: 1.08 },
      ],
      // tonalização dividida (16°/2, 15°/1) + meios-tons 23°/4: um toque quente bem leve
      split: { shadows: [16, 0.05], highlights: [19, 0.04] },
    },
    adjust: {
      exposure: 14,
      contrast: 16,
      highlights: -9,
      shadows: 8,
      whites: 12,
      blacks: -4,
      temperature: 4,
      tint: 6,
      vibrance: 7,
      saturation: 6,
      sharpen: 12,
      grain: 10,
      grainSize: 45,
      grainRough: 51,
      glow: 3,
      vignette: -48,
    },
  },
  // ——— Natural / limpo ———
  {
    id: 'brisa',
    name: 'Brisa',
    group: 'Natural',
    hint: 'Claro e arejado, sombras abertas',
    recipe: {
      curves: { m: [[0, 0.06], [0.3, 0.36], [0.7, 0.78], [1, 0.98]] },
      temp: -0.08,
      sat: 0.92,
      hsl: [{ hue: 30, sat: 0.85, lum: 1.1 }, { hue: 120, sat: 0.8, shift: 12 }],
    },
  },
  {
    id: 'linho',
    name: 'Linho',
    group: 'Natural',
    hint: 'Pastel quente e suave',
    recipe: {
      curves: { m: [[0, 0.08], [0.5, 0.54], [1, 0.95]], b: [[0, 0.06], [1, 0.94]] },
      temp: 0.1,
      sat: 0.82,
      fade: 0.25,
      fadeTint: [0.62, 0.55, 0.5],
    },
  },
  {
    id: 'porcelana',
    name: 'Porcelana',
    group: 'Natural',
    hint: 'Pele luminosa, tons rosados',
    recipe: {
      curves: { m: [[0, 0.04], [0.45, 0.52], [1, 1]] },
      tint: -0.15,
      sat: 0.9,
      hsl: [{ hue: 20, sat: 0.75, lum: 1.15 }, { hue: 0, shift: 6 }],
      split: { highlights: [345, 0.18] },
    },
  },
  {
    id: 'vivo',
    name: 'Vivo',
    group: 'Natural',
    hint: 'Cores vibrantes e contraste nítido',
    recipe: { contrast: 0.35, vib: 0.6, sat: 1.08, hsl: [{ hue: 210, sat: 1.2, lum: 0.92 }] },
  },
  // ——— Filme ———
  {
    id: 'ambar400',
    name: 'Âmbar 400',
    group: 'Filme',
    hint: 'Negativo quente de retrato, pele macia',
    recipe: {
      curves: {
        m: [[0, 0.05], [0.25, 0.25], [0.75, 0.78], [1, 0.96]],
        r: [[0, 0.02], [0.5, 0.53], [1, 1]],
        b: [[0, 0.07], [0.5, 0.47], [1, 0.9]],
      },
      sat: 0.88,
      hsl: [{ hue: 120, shift: -18, sat: 0.7 }, { hue: 25, sat: 0.9, lum: 1.05 }],
    },
  },
  {
    id: 'praia200',
    name: 'Praia 200',
    group: 'Filme',
    hint: 'Filme dourado de verão, amarelos ricos',
    recipe: {
      contrast: 0.2,
      curves: { r: [[0, 0.03], [0.5, 0.55], [1, 1]], g: [[0, 0.02], [0.5, 0.52], [1, 0.98]], b: [[0, 0.02], [0.5, 0.42], [1, 0.86]] },
      sat: 1.05,
      hsl: [{ hue: 55, sat: 1.2, shift: -6 }, { hue: 210, sat: 0.85 }],
    },
  },
  {
    id: 'verde16',
    name: 'Verde 16',
    group: 'Filme',
    hint: 'Sombras esverdeadas de filme cinematográfico',
    recipe: {
      curves: { m: [[0, 0.06], [0.5, 0.5], [1, 0.97]], g: [[0, 0.06], [0.5, 0.52], [1, 1]] },
      split: { shadows: [165, 0.35], highlights: [45, 0.15] },
      sat: 0.85,
      hsl: [{ hue: 0, sat: 0.85 }, { hue: 210, shift: -10 }],
    },
  },
  {
    id: 'expirado',
    name: 'Expirado',
    group: 'Filme',
    hint: 'Filme vencido: cores cruzadas e esmaecidas',
    recipe: {
      curves: { r: [[0, 0.1], [0.5, 0.56], [1, 0.95]], g: [[0, 0.03], [0.5, 0.48], [1, 0.97]], b: [[0, 0.16], [0.5, 0.5], [1, 0.82]] },
      contrast: 0.15,
      sat: 0.85,
      fade: 0.3,
      fadeTint: [0.7, 0.5, 0.6],
    },
  },
  // ——— Moody ———
  {
    id: 'musgo',
    name: 'Musgo',
    group: 'Moody',
    hint: 'Verdes oliva, sombras profundas',
    recipe: {
      curves: { m: [[0, 0.05], [0.3, 0.24], [0.7, 0.7], [1, 0.92]] },
      hsl: [{ hue: 110, shift: -30, sat: 0.6, lum: 0.85 }, { hue: 60, shift: -15, sat: 0.7 }, { hue: 210, sat: 0.6 }],
      sat: 0.85,
      split: { shadows: [190, 0.2], highlights: [40, 0.18] },
    },
  },
  {
    id: 'cafe',
    name: 'Café',
    group: 'Moody',
    hint: 'Marrons quentes e aconchegantes',
    recipe: {
      curves: { m: [[0, 0.04], [0.35, 0.3], [0.75, 0.74], [1, 0.93]], b: [[0, 0.02], [1, 0.82]] },
      temp: 0.18,
      sat: 0.75,
      hsl: [{ hue: 30, sat: 1.1, lum: 0.9 }, { hue: 120, shift: -40, sat: 0.4 }, { hue: 210, sat: 0.4 }],
      fade: 0.15,
      fadeTint: [0.6, 0.45, 0.35],
    },
  },
  {
    id: 'neblina',
    name: 'Neblina',
    group: 'Moody',
    hint: 'Matte frio, contraste baixo',
    recipe: {
      curves: { m: [[0, 0.12], [0.5, 0.48], [1, 0.9]] },
      temp: -0.15,
      sat: 0.7,
      fade: 0.35,
      fadeTint: [0.45, 0.52, 0.6],
    },
  },
  {
    id: 'noturno',
    name: 'Noturno',
    group: 'Moody',
    hint: 'Azul profundo e escuro',
    recipe: {
      contrast: 0.25,
      curves: { m: [[0, 0.02], [0.5, 0.42], [1, 0.9]] },
      split: { shadows: [215, 0.45], highlights: [190, 0.12] },
      sat: 0.8,
      hsl: [{ hue: 30, sat: 0.7 }],
    },
  },
  // ——— Cinema ———
  {
    id: 'contraluz',
    name: 'Contraluz',
    group: 'Cinema',
    hint: 'Pele laranja contra sombras azul-petróleo',
    recipe: {
      contrast: 0.3,
      split: { shadows: [190, 0.55], highlights: [30, 0.35], balance: 0.05 },
      hsl: [{ hue: 210, shift: -15, sat: 1.1 }, { hue: 120, shift: 45, sat: 0.6 }, { hue: 30, sat: 1.1 }],
      sat: 0.95,
    },
  },
  {
    id: 'deserto',
    name: 'Deserto',
    group: 'Cinema',
    hint: 'Laranja poeirento e dessaturado',
    recipe: {
      curves: { m: [[0, 0.06], [0.5, 0.52], [1, 0.95]] },
      temp: 0.3,
      sat: 0.65,
      hsl: [{ hue: 30, sat: 1.3, shift: 4 }, { hue: 210, sat: 0.35, shift: 30 }],
      split: { shadows: [25, 0.25] },
    },
  },
  {
    id: 'neon',
    name: 'Neon',
    group: 'Cinema',
    hint: 'Noite urbana em magenta e ciano',
    recipe: {
      contrast: 0.3,
      split: { shadows: [255, 0.5], highlights: [320, 0.35] },
      hsl: [{ hue: 30, shift: -35, sat: 1.2 }, { hue: 120, shift: 60 }, { hue: 210, sat: 1.3 }],
      vib: 0.4,
    },
  },
  {
    id: 'matine',
    name: 'Matinê',
    group: 'Cinema',
    hint: 'Cor de cinema clássico, densa',
    recipe: {
      contrast: 0.4,
      curves: { r: [[0, 0], [0.5, 0.52], [1, 1]], b: [[0, 0.04], [0.5, 0.46], [1, 0.95]] },
      sat: 1.15,
      hsl: [{ hue: 0, sat: 1.2, lum: 0.92 }, { hue: 210, sat: 1.15, lum: 0.9 }],
    },
  },
  // ——— Vintage ———
  {
    id: 'instantanea',
    name: 'Instantânea',
    group: 'Vintage',
    hint: 'Foto instantânea: pretos lavados, luz quente',
    recipe: {
      curves: { r: [[0, 0.1], [0.5, 0.55], [1, 0.97]], g: [[0, 0.08], [0.5, 0.52], [1, 0.95]], b: [[0, 0.14], [0.5, 0.47], [1, 0.82]] },
      sat: 0.8,
      split: { shadows: [160, 0.2] },
      fade: 0.2,
    },
  },
  {
    id: 'anos70',
    name: 'Anos 70',
    group: 'Vintage',
    hint: 'Amarelado de álbum antigo',
    recipe: {
      curves: { m: [[0, 0.08], [0.5, 0.52], [1, 0.92]], b: [[0, 0.02], [1, 0.75]] },
      temp: 0.25,
      sat: 0.75,
      hsl: [{ hue: 210, shift: -30, sat: 0.5 }, { hue: 0, shift: 12 }],
      fade: 0.25,
      fadeTint: [0.7, 0.6, 0.4],
    },
  },
  {
    id: 'dourado',
    name: 'Dourado',
    group: 'Vintage',
    hint: 'Hora dourada, brilho de fim de tarde',
    recipe: {
      temp: 0.22,
      curves: { m: [[0, 0.03], [0.5, 0.55], [1, 1]] },
      split: { highlights: [42, 0.4], shadows: [20, 0.15] },
      vib: 0.3,
    },
  },
  {
    id: 'rose',
    name: 'Rosé',
    group: 'Vintage',
    hint: 'Pastel rosado, sonhador',
    recipe: {
      curves: { m: [[0, 0.1], [0.5, 0.55], [1, 0.97]] },
      tint: -0.25,
      sat: 0.8,
      split: { highlights: [340, 0.3], shadows: [280, 0.15] },
      fade: 0.15,
      fadeTint: [0.65, 0.5, 0.58],
    },
  },
  // ——— Preto e branco ———
  {
    id: 'grafite',
    name: 'Grafite',
    group: 'P&B',
    hint: 'P&B neutro e equilibrado',
    recipe: { mono: [0.3, 0.55, 0.15], contrast: 0.2 },
  },
  {
    id: 'noir',
    name: 'Noir',
    group: 'P&B',
    hint: 'P&B de alto contraste, céu escuro',
    recipe: { mono: [0.45, 0.5, 0.05], contrast: 0.7, curves: { m: [[0, 0], [0.25, 0.15], [0.75, 0.85], [1, 1]] } },
  },
  {
    id: 'prata',
    name: 'Prata',
    group: 'P&B',
    hint: 'P&B suave e esmaecido',
    recipe: { mono: [0.3, 0.6, 0.1], fade: 0.4, curves: { m: [[0, 0], [0.5, 0.55], [1, 0.96]] } },
  },
  {
    id: 'sepia',
    name: 'Sépia',
    group: 'P&B',
    hint: 'Monocromático em tom de chá',
    recipe: {
      mono: [0.3, 0.59, 0.11],
      split: { shadows: [25, 0.45], highlights: [40, 0.35] },
      fade: 0.15,
      fadeTint: [0.6, 0.5, 0.4],
    },
  },
];
