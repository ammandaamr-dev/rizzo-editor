// Arquivos RAW (Sony .ARW e outros): revelados no próprio aparelho com o LibRaw
// (programa de código aberto, matemática de revelação — sem IA, nada é enviado).
// Depois de revelado, vira um JPG de qualidade máxima e entra no app como qualquer foto.

const RAW_EXT = /\.(arw|srf|sr2|dng|nef|nrw|cr2|cr3|crw|raf|orf|rw2|pef|srw|3fr|iiq|x3f|erf|mrw|kdc|dcr)$/i;

export const isRaw = (f: { name?: string; type?: string }) =>
  RAW_EXT.test(f.name ?? '') || /image\/x-(sony|canon|nikon|adobe-dng|fuji|olympus|panasonic|pentax)|image\/(dng|x-raw)/i.test(f.type ?? '');

/** É foto que o app aceita? (JPG/PNG/HEIC/WebP… ou RAW) */
export const isPhotoFile = (f: File) => f.type.startsWith('image/') || /\.(heic|heif)$/i.test(f.name) || isRaw(f);

/** Procura a maior prévia JPG que a câmera grava dentro do RAW (é o "jeito da câmera" de revelar). */
async function cameraPreview(bytes: Uint8Array): Promise<ImageData | null> {
  let best: [number, number] | null = null;
  for (let i = 0; i < bytes.length - 3; i++) {
    if (bytes[i] !== 0xff || bytes[i + 1] !== 0xd8 || bytes[i + 2] !== 0xff) continue;
    let j = i + 3;
    while (j < bytes.length - 1 && !(bytes[j] === 0xff && bytes[j + 1] === 0xd9)) j++;
    if (!best || j - i > best[1] - best[0]) best = [i, j + 2];
    i += 2;
  }
  if (!best || best[1] - best[0] < 60000) return null;
  try {
    const bmp = await createImageBitmap(new Blob([bytes.slice(best[0], best[1])], { type: 'image/jpeg' }));
    if (Math.max(bmp.width, bmp.height) < 600) return bmp.close(), null;
    const k = Math.min(1, 1200 / Math.max(bmp.width, bmp.height));
    const c = document.createElement('canvas');
    c.width = Math.round(bmp.width * k);
    c.height = Math.round(bmp.height * k);
    const x = c.getContext('2d')!;
    x.drawImage(bmp, 0, 0, c.width, c.height);
    bmp.close();
    return x.getImageData(0, 0, c.width, c.height);
  } catch {
    return null;
  }
}

const BINS = 4096;

/**
 * Curvas por canal que deixam a revelação com o brilho e as cores da prévia da câmera
 * (casamento de histogramas). Sem prévia: só clareia o meio-tom até um nível agradável.
 */
function cameraCurves(src: Uint16Array | Uint8Array, max: number, n: number, colors: number, ref: ImageData | null): Float32Array[] {
  const step = Math.max(1, Math.floor(n / 600000));
  const sh = BINS / (max + 1);
  const curves: Float32Array[] = [];
  for (let c = 0; c < 3; c++) {
    const cc = Math.min(c, colors - 1);
    const h = new Float64Array(BINS);
    let tot = 0;
    for (let i = 0; i < n; i += step) h[Math.min(BINS - 1, (src[i * colors + cc] * sh) | 0)]++, tot++;
    const lut = new Float32Array(BINS);
    if (ref) {
      const r = new Float64Array(256);
      const d = ref.data;
      for (let i = 0; i < d.length; i += 4) r[d[i + c]]++;
      const rt = d.length / 4;
      const rc = new Float64Array(256);
      let a = 0;
      for (let v = 0; v < 256; v++) rc[v] = a += r[v] / rt;
      let acc = 0,
        v = 0;
      for (let b = 0; b < BINS; b++) {
        const q = (acc + h[b] / 2) / tot;
        acc += h[b];
        while (v < 255 && rc[v] < q) v++;
        const lo = v > 0 ? rc[v - 1] : 0;
        const f = rc[v] > lo ? (q - lo) / (rc[v] - lo) : 1;
        lut[b] = Math.max(0, v - 1 + f);
      }
      // suaviza e garante que nunca desce
      const sm = new Float32Array(BINS);
      const R = 24;
      for (let b = 0; b < BINS; b++) {
        let s = 0,
          w = 0;
        for (let k = Math.max(0, b - R); k <= Math.min(BINS - 1, b + R); k++) (s += lut[k]), w++;
        sm[b] = s / w;
      }
      for (let b = 1; b < BINS; b++) sm[b] = Math.max(sm[b], sm[b - 1]);
      sm[0] = Math.min(sm[0], 2);
      curves.push(sm);
    } else {
      for (let b = 0; b < BINS; b++) lut[b] = (b / (BINS - 1)) * 255;
      curves.push(lut);
    }
  }
  if (!ref) {
    // sem prévia: leva a mediana do brilho para ~0,42 com ombro suave nas luzes
    const hs = new Float64Array(BINS);
    let tot = 0;
    for (let i = 0; i < n; i += step) {
      const j = i * colors;
      const y = colors > 2 ? 0.2126 * src[j] + 0.7152 * src[j + 1] + 0.0722 * src[j + 2] : src[j];
      hs[Math.min(BINS - 1, (y * sh) | 0)]++;
      tot++;
    }
    let acc = 0,
      med = BINS / 2;
    for (let b = 0; b < BINS; b++) if ((acc += hs[b]) >= tot / 2) { med = b; break; }
    const g = Math.min(2.5, Math.max(1, (0.42 * BINS) / Math.max(1, med)));
    if (g > 1.02)
      for (const lut of curves)
        for (let b = 0; b < BINS; b++) {
          const x = (b / (BINS - 1)) * g;
          lut[b] = 255 * (x <= 0.8 ? x : 0.8 + 0.2 * (1 - Math.exp(-(x - 0.8) / 0.2)));
        }
  }
  return curves;
}

/** Revela o RAW e devolve os pixels em tamanho cheio, com o brilho e as cores da câmera. */
export async function rawToImageData(blob: Blob): Promise<ImageData> {
  const { default: LibRaw } = await import('libraw-wasm-nothread');
  const bytes = new Uint8Array(await blob.arrayBuffer());
  const refP = cameraPreview(bytes);
  const raw = new LibRaw();
  try {
    await raw.open(bytes.slice(), {
      useCameraWb: true, // balanço de branco da câmera
      outputColor: 1, // sRGB
      outputBps: 16, // 16 bits: dá para clarear sem criar faixas
      userQual: 3, // AHD: melhor qualidade de interpolação
      highlight: 0,
      noAutoBright: false,
    } as never);
    const img = (await raw.imageData()) as unknown as { width: number; height: number; colors: number; bits?: number; data: Uint8Array | Uint16Array };
    if (!img) throw new Error('não consegui revelar esse RAW');
    const { width: w, height: h, colors } = img;
    const n = w * h;
    let src: Uint8Array | Uint16Array = img.data;
    if (!(src instanceof Uint16Array) && src.byteLength >= n * colors * 2)
      src = new Uint16Array(src.buffer, src.byteOffset, n * colors);
    const max = src instanceof Uint16Array ? 65535 : 255;
    const curves = cameraCurves(src, max, n, colors, await refP);
    const sh = BINS / (max + 1);
    const out = new ImageData(w, h);
    const d = out.data;
    const [cr, cg, cb] = curves;
    const g1 = colors > 1 ? 1 : 0,
      g2 = colors > 2 ? 2 : 0;
    for (let i = 0, j = 0; i < n; i++, j += colors) {
      const o = i * 4;
      d[o] = cr[Math.min(BINS - 1, (src[j] * sh) | 0)] + 0.5;
      d[o + 1] = cg[Math.min(BINS - 1, (src[j + g1] * sh) | 0)] + 0.5;
      d[o + 2] = cb[Math.min(BINS - 1, (src[j + g2] * sh) | 0)] + 0.5;
      d[o + 3] = 255;
    }
    return out;
  } finally {
    raw.dispose();
  }
}

/** Revela o RAW e transforma num JPG 98% no tamanho original (o maior que o aparelho aguentar). */
export async function developRaw(file: File, fits: (w: number, h: number) => boolean): Promise<File> {
  const id = await rawToImageData(file);
  const bmp = await createImageBitmap(id);
  let k = 1;
  let w = bmp.width,
    h = bmp.height;
  for (let t = 0; t < 6 && !fits(w, h); t++) {
    k *= 0.85;
    w = Math.round(bmp.width * k);
    h = Math.round(bmp.height * k);
  }
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  const x = c.getContext('2d')!;
  x.imageSmoothingQuality = 'high';
  x.drawImage(bmp, 0, 0, w, h);
  bmp.close();
  const jpg: Blob = await new Promise((r, j) => c.toBlob((b) => (b ? r(b) : j(new Error('falha ao revelar'))), 'image/jpeg', 0.98));
  c.width = c.height = 0;
  return new File([jpg], file.name.replace(/\.[^.]+$/, '') + '.jpg', { type: 'image/jpeg' });
}
