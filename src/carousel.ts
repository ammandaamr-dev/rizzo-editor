// Carrossel do Instagram (4:5, 1080 × 1350 por slide). Só desenho em canvas.

export const SLIDE_W = 1080;
export const SLIDE_H = 1350;

export type Layout = 'respiro' | 'diptico' | 'tiras' | 'album' | 'mural' | 'one' | 'two' | 'mix' | 'pano';
export interface CarItem {
  id: string;
  ox: number; // reposicionar: -1..1 (esquerda..direita)
  oy: number; // -1..1 (cima..baixo)
}
export interface Cell {
  item: CarItem;
  x: number;
  y: number;
  w: number;
  h: number;
  slide: number;
  z: number;
}

type Kind = 'full' | 'frame' | 'dip' | 'strips4' | 'stack2' | 'wide' | 'border' | 'mural' | 'pair' | 'vstack' | 'trio' | 'pano';
const NEED: Record<Kind, number> = { full: 1, frame: 1, dip: 2, strips4: 4, stack2: 2, wide: 1, border: 1, mural: 3, pair: 2, vstack: 2, trio: 3, pano: 1 };

export const LAYOUTS: { id: Layout; label: string; hint: string; bwFirst?: boolean; pattern: Kind[] }[] = [
  { id: 'respiro', label: 'Respiro', hint: 'Foto inteira alternando com foto pequena no centro, com bastante branco em volta. Abre em P&B.', bwFirst: true, pattern: ['full', 'frame', 'frame', 'full', 'frame'] },
  { id: 'diptico', label: 'Díptico', hint: 'Foto inteira alternando com duas verticais lado a lado no fundo branco.', pattern: ['full', 'dip'] },
  { id: 'tiras', label: 'Tiras de filme', hint: 'Close inteiro e um slide com quatro faixas horizontais, como fotogramas.', pattern: ['full', 'strips4', 'full', 'full'] },
  { id: 'album', label: 'Álbum de família', hint: 'Abre em P&B e mistura foto inteira, duas fotos empilhadas, foto larga e foto com bordinha branca.', bwFirst: true, pattern: ['full', 'stack2', 'wide', 'full', 'border', 'full'] },
  { id: 'mural', label: 'Mural de viagem', hint: 'Colagem: uma foto de fundo e outras por cima, passando de um slide para o outro.', pattern: ['mural'] },
  { id: 'one', label: 'Clássico', hint: 'Uma foto inteira por slide.', pattern: ['full'] },
  { id: 'two', label: 'Lado a lado', hint: 'Duas fotos altas por slide.', pattern: ['pair'] },
  { id: 'mix', label: 'Mosaico', hint: 'Mistura de 1, 2 e 3 fotos por slide.', pattern: ['full', 'vstack', 'full', 'trio'] },
  { id: 'pano', label: 'Panorâmico', hint: 'Cada foto atravessa dois slides.', pattern: ['pano'] },
];

/** Divide as fotos em células dentro dos slides. Coordenadas no "rolo" contínuo (slide i começa em i*SLIDE_W). */
export function layoutCells(items: CarItem[], layout: Layout, gap: number, aspect: (id: string) => number = () => 0.8): { cells: Cell[]; slides: number } {
  const def = LAYOUTS.find((l) => l.id === layout) ?? LAYOUTS[0];
  const cells: Cell[] = [];
  const W = SLIDE_W,
    H = SLIDE_H;
  let slide = 0;
  const put = (item: CarItem, x: number, y: number, w: number, h: number, z = 0) => cells.push({ item, x: slide * W + x, y, w, h, slide, z });
  let i = 0,
    k = 0,
    frames = 0;
  while (i < items.length) {
    let kind = def.pattern[k % def.pattern.length];
    const left = items.length - i;
    if (NEED[kind] > left) kind = kind === 'mural' && left >= 1 ? 'full' : left >= 2 && (kind === 'strips4' || kind === 'trio') ? 'pair' : 'full';
    if (kind === 'dip' && left < 2) kind = 'full';
    const set = items.slice(i, i + NEED[kind]);
    const g = Math.max(gap, 16);
    switch (kind) {
      case 'full':
        put(set[0], gap, gap, W - gap * 2, H - gap * 2);
        break;
      case 'frame': {
        // foto inteira (sem corte) no centro, com margem branca larga
        const a = aspect(set[0].id);
        let w: number, h: number;
        if (a >= 1) {
          w = W * (frames % 2 ? 0.76 : 0.88);
          h = w / a;
        } else {
          h = H * (frames % 2 ? 0.62 : 0.7);
          w = h * a;
          if (w > W * 0.72) (w = W * 0.72), (h = w / a);
        }
        frames++;
        put(set[0], (W - w) / 2, (H - h) / 2, w, h);
        break;
      }
      case 'dip': {
        const m = W * 0.045,
          d = 8;
        const cw = (W - m * 2 - d) / 2,
          ch = cw * 1.5;
        put(set[0], m, (H - ch) / 2, cw, ch);
        put(set[1], m + cw + d, (H - ch) / 2, cw, ch);
        break;
      }
      case 'strips4': {
        const d = 6,
          bh = (H - d * 3) / 4;
        set.forEach((it, n) => put(it, 0, n * (bh + d), W, bh));
        break;
      }
      case 'stack2': {
        const w = W * 0.92,
          h = H * 0.42,
          d = H * 0.035;
        const y0 = (H - h * 2 - d) / 2;
        put(set[0], (W - w) / 2, y0, w, h);
        put(set[1], (W - w) / 2, y0 + h + d, w, h);
        break;
      }
      case 'wide': {
        const w = W * 0.94,
          h = w / 1.45;
        put(set[0], (W - w) / 2, (H - h) / 2, w, h);
        break;
      }
      case 'border': {
        const m = W * 0.04;
        put(set[0], m, m, W - m * 2, H - m * 2);
        break;
      }
      case 'mural': {
        // fundo + duas fotos por cima; a segunda atravessa para o próximo slide
        put(set[0], 0, 0, W, H, 0);
        const v = slide % 2;
        put(set[1], v ? W * 0.3 : W * 0.08, v ? H * 0.3 : H * 0.1, W * 0.5, W * 0.5 * 1.3, 1);
        const last = i + 3 >= items.length;
        put(set[2], last ? W * 0.4 : W * 0.72, v ? H * 0.08 : H * 0.52, W * 0.55, W * 0.55 * 0.82, 2);
        break;
      }
      case 'pair': {
        const cw = (W - gap * 2 - g) / 2;
        put(set[0], gap, gap, cw, H - gap * 2);
        put(set[1], gap + cw + g, gap, cw, H - gap * 2);
        break;
      }
      case 'vstack': {
        const ch = (H - gap * 2 - g) / 2;
        put(set[0], gap, gap, W - gap * 2, ch);
        put(set[1], gap, gap + ch + g, W - gap * 2, ch);
        break;
      }
      case 'trio': {
        const bw = (W - gap * 2 - g) * 0.6,
          sw = W - gap * 2 - g - bw,
          sh = (H - gap * 2 - g) / 2;
        put(set[0], gap, gap, bw, H - gap * 2);
        put(set[1], gap + bw + g, gap, sw, sh);
        put(set[2], gap + bw + g, gap + sh + g, sw, sh);
        break;
      }
      case 'pano':
        put(set[0], gap, gap, W * 2 - gap * 2, H - gap * 2);
        slide++;
        break;
    }
    i += set.length;
    k++;
    slide++;
  }
  return { cells, slides: Math.max(1, slide) };
}

/** Desenha a foto cobrindo a célula, com o deslocamento escolhido. */
export function drawCover(ctx: CanvasRenderingContext2D, img: CanvasImageSource & { width: number; height: number }, c: Cell, offX = 0) {
  const s = Math.max(c.w / img.width, c.h / img.height);
  const dw = img.width * s,
    dh = img.height * s;
  const ex = dw - c.w,
    ey = dh - c.h;
  const dx = c.x - offX - ex / 2 - (c.item.ox * ex) / 2;
  const dy = c.y - ey / 2 - (c.item.oy * ey) / 2;
  ctx.save();
  ctx.beginPath();
  ctx.rect(c.x - offX, c.y, c.w, c.h);
  ctx.clip();
  ctx.drawImage(img, dx, dy, dw, dh);
  ctx.restore();
}

/** Renderiza um slide inteiro. */
export function renderSlide(
  slide: number,
  cells: Cell[],
  images: Map<string, CanvasImageSource & { width: number; height: number }>,
  bg: string,
  scale = 1,
): HTMLCanvasElement {
  const c = document.createElement('canvas');
  c.width = Math.round(SLIDE_W * scale);
  c.height = Math.round(SLIDE_H * scale);
  const x = c.getContext('2d')!;
  x.imageSmoothingQuality = 'high';
  x.scale(scale, scale);
  x.fillStyle = bg;
  x.fillRect(0, 0, SLIDE_W, SLIDE_H);
  const off = slide * SLIDE_W;
  for (const cell of [...cells].sort((a, b) => a.z - b.z)) {
    if (cell.x + cell.w <= off || cell.x >= off + SLIDE_W) continue;
    const img = images.get(cell.item.id);
    if (img) drawCover(x, img, cell, off);
  }
  return c;
}
