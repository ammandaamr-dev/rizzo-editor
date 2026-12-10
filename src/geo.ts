// Recorte, giro, endireitar e espelho. Tudo é uma matriz 2D aplicada à foto
// original (sem perder qualidade): a foto de trabalho é refeita a partir dela.

export interface Crop {
  x: number;
  y: number;
  w: number;
  h: number;
}
export interface Geo {
  rot: 0 | 90 | 180 | 270; // giro em graus (horário)
  flipH: boolean;
  flipV: boolean;
  angle: number; // endireitar, -45..45 graus
  crop: Crop; // 0..1 no quadro já girado
  ratio: string; // 'free' | '1:1' | '4:5' ...
}

export const DEFAULT_GEO: Geo = { rot: 0, flipH: false, flipV: false, angle: 0, crop: { x: 0, y: 0, w: 1, h: 1 }, ratio: 'free' };

export const isIdentity = (g: Geo) =>
  g.rot === 0 && !g.flipH && !g.flipV && g.angle === 0 && g.crop.x === 0 && g.crop.y === 0 && g.crop.w === 1 && g.crop.h === 1;

export const sameGeo = (a: Geo, b: Geo) => JSON.stringify({ ...a, ratio: 0 }) === JSON.stringify({ ...b, ratio: 0 });

/** Tamanho do quadro girado (antes do recorte). */
export function frameSize(g: Geo, W: number, H: number) {
  return g.rot % 180 ? { w: H, h: W } : { w: W, h: H };
}

/** Tamanho final (depois do recorte) em pixels da foto original. */
export function outSize(g: Geo, W: number, H: number) {
  const f = frameSize(g, W, H);
  return { w: Math.max(1, Math.round(f.w * g.crop.w)), h: Math.max(1, Math.round(f.h * g.crop.h)) };
}

/** Matriz que leva pixels da foto original para pixels de uma saída com largura outW. */
export function geoMatrix(g: Geo, W: number, H: number, outW: number, outH: number): DOMMatrix {
  const f = frameSize(g, W, H);
  const kx = outW / (f.w * g.crop.w);
  const ky = outH / (f.h * g.crop.h);
  const a = (g.angle * Math.PI) / 180;
  // ao endireitar, amplia o suficiente para não aparecer canto vazio
  const ca = Math.abs(Math.cos(a)),
    sa = Math.abs(Math.sin(a));
  const cover = Math.max((f.w * ca + f.h * sa) / f.w, (f.w * sa + f.h * ca) / f.h);
  return new DOMMatrix()
    .scale(kx, ky)
    .translate(-g.crop.x * f.w, -g.crop.y * f.h)
    .translate(f.w / 2, f.h / 2)
    .rotate(g.angle)
    .scale(cover * (g.flipH ? -1 : 1), cover * (g.flipV ? -1 : 1))
    .rotate(g.rot)
    .translate(-W / 2, -H / 2);
}

/** Desenha a foto original transformada num canvas do tamanho pedido. */
export function renderGeo(src: CanvasImageSource, W: number, H: number, g: Geo, outW: number, outH: number) {
  const c = document.createElement('canvas');
  c.width = outW;
  c.height = outH;
  const ctx = c.getContext('2d')!;
  ctx.imageSmoothingQuality = 'high';
  ctx.setTransform(geoMatrix(g, W, H, outW, outH));
  ctx.drawImage(src, 0, 0, W, H);
  return c;
}

// Pontos normalizados (sol, centro do desfoque) acompanham giro e espelho.
export function rotPoint(x: number, y: number): [number, number] {
  return [1 - y, x];
}
export function rotCrop(c: Crop): Crop {
  return { x: 1 - (c.y + c.h), y: c.x, w: c.h, h: c.w };
}

export const RATIOS: { id: string; label: string; r: number | null }[] = [
  { id: 'free', label: 'Livre', r: null },
  { id: 'orig', label: 'Original', r: 0 },
  { id: '1:1', label: '1:1', r: 1 },
  { id: '4:5', label: '4:5', r: 4 / 5 },
  { id: '9:16', label: '9:16', r: 9 / 16 },
  { id: '3:2', label: '3:2', r: 3 / 2 },
  { id: '16:9', label: '16:9', r: 16 / 9 },
];

/** Maior recorte centrado com a proporção pedida (r = largura/altura em pixels). */
export function fitRatio(r: number, fw: number, fh: number, around?: Crop): Crop {
  let w = 1,
    h = (fw / r) / fh;
  if (h > 1) {
    h = 1;
    w = (fh * r) / fw;
  }
  const cx = around ? around.x + around.w / 2 : 0.5;
  const cy = around ? around.y + around.h / 2 : 0.5;
  return { x: Math.min(1 - w, Math.max(0, cx - w / 2)), y: Math.min(1 - h, Math.max(0, cy - h / 2)), w, h };
}
