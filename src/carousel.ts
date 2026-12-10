// Carrossel do Instagram (4:5, 1080 × 1350 por slide). Só desenho em canvas.

export const SLIDE_W = 1080;
export const SLIDE_H = 1350;

export type Layout = 'one' | 'two' | 'mix' | 'pano';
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
}

export const LAYOUTS: { id: Layout; label: string }[] = [
  { id: 'one', label: '1 por slide' },
  { id: 'two', label: '2 por slide' },
  { id: 'mix', label: 'Mosaico' },
  { id: 'pano', label: 'Panorâmico' },
];

/** Divide as fotos em células dentro dos slides. Coordenadas no "rolo" contínuo (slide i começa em i*SLIDE_W). */
export function layoutCells(items: CarItem[], layout: Layout, gap: number): { cells: Cell[]; slides: number } {
  const cells: Cell[] = [];
  let slide = 0;
  const W = SLIDE_W,
    H = SLIDE_H;
  const put = (item: CarItem, x: number, y: number, w: number, h: number, sl = slide) =>
    cells.push({ item, x: sl * W + x, y, w, h, slide: sl });
  let i = 0;
  if (layout === 'one') {
    for (const it of items) {
      put(it, gap, gap, W - gap * 2, H - gap * 2);
      slide++;
    }
  } else if (layout === 'two') {
    while (i < items.length) {
      const pair = items.slice(i, i + 2);
      if (pair.length === 1) put(pair[0], gap, gap, W - gap * 2, H - gap * 2);
      else {
        const g = Math.max(gap, 16);
        const cw = (W - gap * 2 - g) / 2;
        put(pair[0], gap, gap, cw, H - gap * 2);
        put(pair[1], gap + cw + g, gap, cw, H - gap * 2);
      }
      i += 2;
      slide++;
    }
  } else if (layout === 'mix') {
    // padrão: 1 grande, 2 empilhadas, 1 grande, 3 (uma grande + duas pequenas)...
    const pattern = [1, 2, 1, 3];
    let k = 0;
    const g = Math.max(gap, 16);
    while (i < items.length) {
      let n = Math.min(pattern[k % pattern.length], items.length - i);
      const set = items.slice(i, i + n);
      if (n === 1) put(set[0], gap, gap, W - gap * 2, H - gap * 2);
      else if (n === 2) {
        const ch = (H - gap * 2 - g) / 2;
        put(set[0], gap, gap, W - gap * 2, ch);
        put(set[1], gap, gap + ch + g, W - gap * 2, ch);
      } else {
        const bw = (W - gap * 2 - g) * 0.6;
        const sw = W - gap * 2 - g - bw;
        const sh = (H - gap * 2 - g) / 2;
        put(set[0], gap, gap, bw, H - gap * 2);
        put(set[1], gap + bw + g, gap, sw, sh);
        put(set[2], gap + bw + g, gap + sh + g, sw, sh);
      }
      i += n;
      k++;
      slide++;
      n = 0;
    }
  } else {
    // panorâmico: cada foto atravessa 2 slides (efeito de continuidade ao deslizar)
    for (const it of items) {
      put(it, gap, gap, W * 2 - gap * 2, H - gap * 2);
      slide += 2;
    }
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
  for (const cell of cells) {
    if (cell.x + cell.w <= off || cell.x >= off + SLIDE_W) continue;
    const img = images.get(cell.item.id);
    if (img) drawCover(x, img, cell, off);
  }
  return c;
}
