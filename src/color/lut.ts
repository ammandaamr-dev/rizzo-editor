// LUTs 3D: geração a partir de "receitas" de cor, leitura de arquivos .cube
// e aplicação em CPU (para as miniaturas). Tudo matemática de cor, sem IA.

export type Pt = [number, number];

export interface Recipe {
  /** Curvas: m = master, r/g/b por canal. Pontos [entrada, saída] em 0..1 */
  curves?: { m?: Pt[]; r?: Pt[]; g?: Pt[]; b?: Pt[] };
  /** Temperatura/tonalidade (-1..1) */
  temp?: number;
  tint?: number;
  /** Contraste em S (-1..1) */
  contrast?: number;
  /** Multiplicador de saturação (0 = P&B, 1 = neutro) */
  sat?: number;
  /** Vibração: satura mais o que está pouco saturado (-1..1) */
  vib?: number;
  /** Ajustes por faixa de matiz: centro em graus, deslocamento em graus, multiplicadores */
  hsl?: { hue: number; width?: number; shift?: number; sat?: number; lum?: number }[];
  /** Tonalização dividida: matiz em graus e intensidade 0..1 */
  split?: { shadows?: [number, number]; highlights?: [number, number]; balance?: number };
  /** Preto e branco com pesos de canal */
  mono?: [number, number, number];
  /** Esmaecido: levanta os pretos (0..1) */
  fade?: number;
  /** Cor de lavagem nos pretos levantados */
  fadeTint?: [number, number, number];
}

export interface Lut {
  size: number;
  /** RGB float32, ordem: r varia mais rápido, depois g, depois b (padrão .cube) */
  data: Float32Array;
}

const clamp01 = (x: number) => (x < 0 ? 0 : x > 1 ? 1 : x);
const luma = (r: number, g: number, b: number) => 0.2126 * r + 0.7152 * g + 0.0722 * b;

/** Interpolação cúbica monotônica (Fritsch–Carlson) — a mesma usada no editor de curvas. */
export function monotoneCurve(points: Pt[]): (x: number) => number {
  const pts = [...points].sort((a, b) => a[0] - b[0]);
  if (pts.length === 0) return (x) => x;
  if (pts.length === 1) return () => pts[0][1];
  const n = pts.length;
  const xs = pts.map((p) => p[0]);
  const ys = pts.map((p) => p[1]);
  const d: number[] = [];
  const m: number[] = new Array(n).fill(0);
  for (let i = 0; i < n - 1; i++) d.push((ys[i + 1] - ys[i]) / Math.max(1e-6, xs[i + 1] - xs[i]));
  m[0] = d[0];
  m[n - 1] = d[n - 2];
  for (let i = 1; i < n - 1; i++) m[i] = d[i - 1] * d[i] <= 0 ? 0 : (d[i - 1] + d[i]) / 2;
  for (let i = 0; i < n - 1; i++) {
    if (d[i] === 0) {
      m[i] = 0;
      m[i + 1] = 0;
      continue;
    }
    const a = m[i] / d[i];
    const b = m[i + 1] / d[i];
    const s = a * a + b * b;
    if (s > 9) {
      const t = 3 / Math.sqrt(s);
      m[i] = t * a * d[i];
      m[i + 1] = t * b * d[i];
    }
  }
  return (x: number) => {
    if (x <= xs[0]) return ys[0];
    if (x >= xs[n - 1]) return ys[n - 1];
    let i = 0;
    while (i < n - 2 && x > xs[i + 1]) i++;
    const h = xs[i + 1] - xs[i];
    const t = (x - xs[i]) / h;
    const t2 = t * t;
    const t3 = t2 * t;
    return (
      (2 * t3 - 3 * t2 + 1) * ys[i] +
      (t3 - 2 * t2 + t) * h * m[i] +
      (-2 * t3 + 3 * t2) * ys[i + 1] +
      (t3 - t2) * h * m[i + 1]
    );
  };
}

export function rgbToHsl(r: number, g: number, b: number): [number, number, number] {
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const l = (max + min) / 2;
  if (max === min) return [0, 0, l];
  const d = max - min;
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  let h: number;
  if (max === r) h = (g - b) / d + (g < b ? 6 : 0);
  else if (max === g) h = (b - r) / d + 2;
  else h = (r - g) / d + 4;
  return [h * 60, s, l];
}

export function hslToRgb(h: number, s: number, l: number): [number, number, number] {
  h = ((h % 360) + 360) % 360;
  if (s === 0) return [l, l, l];
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
  const p = 2 * l - q;
  const f = (t: number) => {
    t = ((t % 1) + 1) % 1;
    if (t < 1 / 6) return p + (q - p) * 6 * t;
    if (t < 1 / 2) return q;
    if (t < 2 / 3) return p + (q - p) * (2 / 3 - t) * 6;
    return p;
  };
  const hh = h / 360;
  return [f(hh + 1 / 3), f(hh), f(hh - 1 / 3)];
}

/** Cor pura (saturada, luminância média) de um matiz, para tonalizações. */
function hueColor(h: number): [number, number, number] {
  return hslToRgb(h, 1, 0.5);
}

function hueDist(a: number, b: number) {
  const d = Math.abs((((a - b) % 360) + 360) % 360);
  return d > 180 ? 360 - d : d;
}

/** Compila uma receita numa função rgb -> rgb. */
export function compileRecipe(rc: Recipe): (rgb: [number, number, number]) => [number, number, number] {
  const cm = rc.curves?.m ? monotoneCurve(rc.curves.m) : null;
  const cr = rc.curves?.r ? monotoneCurve(rc.curves.r) : null;
  const cg = rc.curves?.g ? monotoneCurve(rc.curves.g) : null;
  const cb = rc.curves?.b ? monotoneCurve(rc.curves.b) : null;
  const sh = rc.split?.shadows ? hueColor(rc.split.shadows[0]) : null;
  const hi = rc.split?.highlights ? hueColor(rc.split.highlights[0]) : null;
  const balance = rc.split?.balance ?? 0;
  const temp = rc.temp ?? 0;
  const tint = rc.tint ?? 0;
  const k = rc.contrast ?? 0;

  return ([r, g, b]) => {
    // Balanço de branco simples (ganhos por canal)
    if (temp || tint) {
      r *= 1 + 0.18 * temp;
      b *= 1 - 0.18 * temp;
      g *= 1 - 0.12 * tint;
    }
    // Contraste em S: mistura com smoothstep centrado
    if (k) {
      const s = (x: number) => {
        x = clamp01(x);
        const sm = x * x * (3 - 2 * x);
        return k > 0 ? x + (sm - x) * k : x + (x - sm) * -k * 0.8;
      };
      r = s(r);
      g = s(g);
      b = s(b);
    }
    if (cm) {
      r = cm(clamp01(r));
      g = cm(clamp01(g));
      b = cm(clamp01(b));
    }
    if (cr) r = cr(clamp01(r));
    if (cg) g = cg(clamp01(g));
    if (cb) b = cb(clamp01(b));

    // Ajustes por faixa de matiz
    if (rc.hsl && rc.hsl.length) {
      let [h, s, l] = rgbToHsl(clamp01(r), clamp01(g), clamp01(b));
      let dh = 0;
      let ms = 1;
      let ml = 0;
      for (const band of rc.hsl) {
        const w = band.width ?? 40;
        const dist = hueDist(h, band.hue);
        if (dist >= w) continue;
        const t = 0.5 + 0.5 * Math.cos((dist / w) * Math.PI); // janela suave
        const wt = t * Math.min(1, s * 3); // pouco efeito em cinzas
        dh += (band.shift ?? 0) * wt;
        ms *= 1 + ((band.sat ?? 1) - 1) * wt;
        ml += ((band.lum ?? 1) - 1) * wt * 0.5;
      }
      h += dh;
      s = clamp01(s * ms);
      l = clamp01(l * (1 + ml));
      [r, g, b] = hslToRgb(h, s, l);
    }

    // Saturação e vibração
    const sat = rc.sat ?? 1;
    const vib = rc.vib ?? 0;
    if (sat !== 1 || vib) {
      const L = luma(r, g, b);
      const mx = Math.max(r, g, b);
      const mn = Math.min(r, g, b);
      const cur = mx - mn;
      const f = sat * (1 + vib * (1 - clamp01(cur * 1.6)));
      r = L + (r - L) * f;
      g = L + (g - L) * f;
      b = L + (b - L) * f;
    }

    if (rc.mono) {
      const [wr, wg, wb] = rc.mono;
      const L = r * wr + g * wg + b * wb;
      r = g = b = L;
    }

    // Tonalização dividida (sombras / altas-luzes)
    if (sh || hi) {
      const L = clamp01(luma(r, g, b));
      const ws = clamp01(1 - L * 1.6 + balance) ** 1.5;
      const wh = clamp01(L * 1.6 - 0.6 + balance) ** 1.5;
      if (sh) {
        const a = rc.split!.shadows![1] * ws;
        r += (sh[0] - 0.5) * a * 0.5;
        g += (sh[1] - 0.5) * a * 0.5;
        b += (sh[2] - 0.5) * a * 0.5;
      }
      if (hi) {
        const a = rc.split!.highlights![1] * wh;
        r += (hi[0] - 0.5) * a * 0.5;
        g += (hi[1] - 0.5) * a * 0.5;
        b += (hi[2] - 0.5) * a * 0.5;
      }
    }

    if (rc.fade) {
      const f = rc.fade;
      const t = rc.fadeTint ?? [0.5, 0.5, 0.5];
      r = r * (1 - f * 0.22) + f * 0.22 * t[0] * 0.75;
      g = g * (1 - f * 0.22) + f * 0.22 * t[1] * 0.75;
      b = b * (1 - f * 0.22) + f * 0.22 * t[2] * 0.75;
    }

    return [clamp01(r), clamp01(g), clamp01(b)];
  };
}

export function buildLut(rc: Recipe, size = 33): Lut {
  const fn = compileRecipe(rc);
  const data = new Float32Array(size * size * size * 3);
  let i = 0;
  const inv = 1 / (size - 1);
  for (let bi = 0; bi < size; bi++)
    for (let gi = 0; gi < size; gi++)
      for (let ri = 0; ri < size; ri++) {
        const o = fn([ri * inv, gi * inv, bi * inv]);
        data[i++] = o[0];
        data[i++] = o[1];
        data[i++] = o[2];
      }
  return { size, data };
}

export function identityLut(size = 2): Lut {
  return buildLut({}, size);
}

/** Lê um arquivo .cube (Adobe/Resolve). Só LUT 3D. */
export function parseCube(text: string): Lut {
  let size = 0;
  let domainMin = [0, 0, 0];
  let domainMax = [1, 1, 1];
  const values: number[] = [];
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const parts = line.split(/\s+/);
    const key = parts[0].toUpperCase();
    if (key === 'LUT_3D_SIZE') size = parseInt(parts[1], 10);
    else if (key === 'LUT_1D_SIZE') throw new Error('LUTs 1D não são suportadas, use uma LUT 3D.');
    else if (key === 'DOMAIN_MIN') domainMin = parts.slice(1, 4).map(Number);
    else if (key === 'DOMAIN_MAX') domainMax = parts.slice(1, 4).map(Number);
    else if (/^[-+\d.]/.test(parts[0]) && parts.length >= 3) {
      values.push(Number(parts[0]), Number(parts[1]), Number(parts[2]));
    }
  }
  if (!size || size < 2 || size > 128) throw new Error('Arquivo .cube sem LUT_3D_SIZE válido.');
  if (values.length < size * size * size * 3) throw new Error('Arquivo .cube incompleto.');
  const data = new Float32Array(size * size * size * 3);
  for (let i = 0; i < data.length; i++) {
    const c = i % 3;
    data[i] = clamp01((values[i] - domainMin[c]) / (domainMax[c] - domainMin[c] || 1));
  }
  return { size, data };
}

/** Amostragem trilinear em CPU (miniaturas). */
export function sampleLut(lut: Lut, r: number, g: number, b: number): [number, number, number] {
  const n = lut.size - 1;
  const fr = clamp01(r) * n;
  const fg = clamp01(g) * n;
  const fb = clamp01(b) * n;
  const r0 = Math.floor(fr), g0 = Math.floor(fg), b0 = Math.floor(fb);
  const r1 = Math.min(r0 + 1, n), g1 = Math.min(g0 + 1, n), b1 = Math.min(b0 + 1, n);
  const dr = fr - r0, dg = fg - g0, db = fb - b0;
  const S = lut.size;
  const d = lut.data;
  const idx = (ri: number, gi: number, bi: number) => (ri + gi * S + bi * S * S) * 3;
  const out: [number, number, number] = [0, 0, 0];
  for (let c = 0; c < 3; c++) {
    const c000 = d[idx(r0, g0, b0) + c], c100 = d[idx(r1, g0, b0) + c];
    const c010 = d[idx(r0, g1, b0) + c], c110 = d[idx(r1, g1, b0) + c];
    const c001 = d[idx(r0, g0, b1) + c], c101 = d[idx(r1, g0, b1) + c];
    const c011 = d[idx(r0, g1, b1) + c], c111 = d[idx(r1, g1, b1) + c];
    const c00 = c000 + (c100 - c000) * dr, c10 = c010 + (c110 - c010) * dr;
    const c01 = c001 + (c101 - c001) * dr, c11 = c011 + (c111 - c011) * dr;
    const c0 = c00 + (c10 - c00) * dg, c1 = c01 + (c11 - c01) * dg;
    out[c] = c0 + (c1 - c0) * db;
  }
  return out;
}
