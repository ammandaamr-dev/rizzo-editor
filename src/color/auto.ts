// "Automático" sem IA: estatística pura do histograma.
// - Níveis: pontos de preto/branco nos percentis 0,5% / 99,5%
// - Balanço de branco: mistura dos pontos por canal com os de luminância
//   (corrige dominantes de cor sem exagerar)

export interface AutoResult {
  lo: [number, number, number];
  hi: [number, number, number];
}

function percentile(hist: Uint32Array, total: number, p: number) {
  const target = total * p;
  let acc = 0;
  for (let i = 0; i < 256; i++) {
    acc += hist[i];
    if (acc >= target) return i / 255;
  }
  return 1;
}

export function analyze(data: Uint8ClampedArray): AutoResult {
  const hr = new Uint32Array(256), hg = new Uint32Array(256), hb = new Uint32Array(256), hl = new Uint32Array(256);
  let n = 0;
  for (let i = 0; i < data.length; i += 4) {
    const r = data[i], g = data[i + 1], b = data[i + 2];
    hr[r]++;
    hg[g]++;
    hb[b]++;
    hl[Math.round(0.2126 * r + 0.7152 * g + 0.0722 * b)]++;
    n++;
  }
  const lo = 0.005, hi = 0.995;
  const lumLo = percentile(hl, n, lo);
  const lumHi = percentile(hl, n, hi);
  const ch = [hr, hg, hb].map((h) => [percentile(h, n, lo), percentile(h, n, hi)]);
  // Mistura 55% por canal (corrige cor) + 45% luminância (preserva o clima)
  const mix = (a: number, b: number) => a * 0.55 + b * 0.45;
  const outLo = ch.map(([l]) => Math.min(0.25, mix(l, lumLo))) as [number, number, number];
  const outHi = ch.map(([, h]) => Math.max(0.6, mix(h, lumHi))) as [number, number, number];
  return { lo: outLo, hi: outHi };
}

/** Lê pixels de uma imagem reduzida para análise. */
export function sampleImage(img: CanvasImageSource, w: number, h: number, max = 256): ImageData {
  const s = Math.min(1, max / Math.max(w, h));
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.round(w * s));
  c.height = Math.max(1, Math.round(h * s));
  const ctx = c.getContext('2d', { willReadFrequently: true })!;
  ctx.drawImage(img, 0, 0, c.width, c.height);
  return ctx.getImageData(0, 0, c.width, c.height);
}
