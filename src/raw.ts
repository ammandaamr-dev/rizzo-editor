// Arquivos RAW (Sony .ARW e outros): revelados no próprio aparelho com o LibRaw
// (programa de código aberto, matemática de revelação — sem IA, nada é enviado).
// Depois de revelado, vira um JPG de qualidade máxima e entra no app como qualquer foto.

const RAW_EXT = /\.(arw|srf|sr2|dng|nef|nrw|cr2|cr3|crw|raf|orf|rw2|pef|srw|3fr|iiq|x3f|erf|mrw|kdc|dcr)$/i;

export const isRaw = (f: { name?: string; type?: string }) =>
  RAW_EXT.test(f.name ?? '') || /image\/x-(sony|canon|nikon|adobe-dng|fuji|olympus|panasonic|pentax)|image\/(dng|x-raw)/i.test(f.type ?? '');

/** É foto que o app aceita? (JPG/PNG/HEIC/WebP… ou RAW) */
export const isPhotoFile = (f: File) => f.type.startsWith('image/') || /\.(heic|heif)$/i.test(f.name) || isRaw(f);

/** Revela o RAW e devolve os pixels em tamanho cheio. */
export async function rawToImageData(blob: Blob): Promise<ImageData> {
  const { default: LibRaw } = await import('libraw-wasm-nothread');
  const raw = new LibRaw();
  try {
    await raw.open(new Uint8Array(await blob.arrayBuffer()), {
      useCameraWb: true, // balanço de branco da câmera
      outputColor: 1, // sRGB
      outputBps: 8,
      userQual: 3, // AHD: melhor qualidade de interpolação
      highlight: 0,
      noAutoBright: false,
    } as never);
    const img = (await raw.imageData()) as unknown as { width: number; height: number; colors: number; data: Uint8Array };
    if (!img) throw new Error('não consegui revelar esse RAW');
    const { width: w, height: h, colors } = img;
    const src = img.data;
    const out = new ImageData(w, h);
    const d = out.data;
    for (let i = 0, j = 0; i < w * h; i++, j += colors) {
      d[i * 4] = src[j];
      d[i * 4 + 1] = src[j + (colors > 1 ? 1 : 0)];
      d[i * 4 + 2] = src[j + (colors > 2 ? 2 : 0)];
      d[i * 4 + 3] = 255;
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
