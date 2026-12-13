// Detecção de pessoas. Esta é a ÚNICA parte do app que usa um modelo de IA, e só
// para descobrir onde estão as pessoas (uma máscara). Ele roda no próprio aparelho:
// a foto não é enviada para lugar nenhum. Toda a edição continua sendo matemática de cor.
import type { ImageSegmenter } from '@mediapipe/tasks-vision';

let segmenter: Promise<ImageSegmenter> | null = null;

function load(): Promise<ImageSegmenter> {
  if (!segmenter) {
    segmenter = (async () => {
      const { ImageSegmenter } = await import('@mediapipe/tasks-vision');
      const base = new URL('./mediapipe/', document.baseURI).href;
      return ImageSegmenter.createFromOptions(
        { wasmLoaderPath: base + 'vision_wasm_internal.js', wasmBinaryPath: base + 'vision_wasm_internal.wasm' },
        {
          baseOptions: { modelAssetPath: base + 'selfie_multiclass_256x256.tflite', delegate: 'CPU' },
          runningMode: 'IMAGE',
          outputCategoryMask: false,
          outputConfidenceMasks: true,
        },
      );
    })();
    segmenter.catch(() => (segmenter = null));
  }
  return segmenter;
}

export const detectorLoaded = () => !!segmenter;

/** Probabilidade de "pessoa" (0..1) para cada pixel do canvas, no tamanho do canvas. */
function personProb(seg: ImageSegmenter, c: HTMLCanvasElement): Float32Array {
  const res = seg.segment(c);
  const bg = res.confidenceMasks![0];
  const w = bg.width, h = bg.height;
  const data = bg.getAsFloat32Array();
  const img = new ImageData(w, h);
  for (let i = 0; i < data.length; i++) {
    img.data[i * 4 + 3] = 255;
    img.data[i * 4] = Math.round((1 - data[i]) * 255);
  }
  res.close();
  const small = document.createElement('canvas');
  small.width = w;
  small.height = h;
  small.getContext('2d')!.putImageData(img, 0, 0);
  const big = document.createElement('canvas');
  big.width = c.width;
  big.height = c.height;
  const x = big.getContext('2d')!;
  x.imageSmoothingQuality = 'high';
  x.drawImage(small, 0, 0, c.width, c.height);
  const d = x.getImageData(0, 0, c.width, c.height).data;
  const out = new Float32Array(c.width * c.height);
  for (let i = 0; i < out.length; i++) out[i] = d[i * 4] / 255;
  return out;
}

/** Média em caixa (2r+1)² com imagem integral. */
function box(src: Float32Array, w: number, h: number, r: number): Float32Array {
  const W = w + 1;
  const S = new Float64Array(W * (h + 1));
  for (let y = 0; y < h; y++) {
    let row = 0;
    for (let x = 0; x < w; x++) {
      row += src[y * w + x];
      S[(y + 1) * W + x + 1] = S[y * W + x + 1] + row;
    }
  }
  const out = new Float32Array(w * h);
  for (let y = 0; y < h; y++) {
    const y0 = Math.max(0, y - r), y1 = Math.min(h, y + r + 1);
    for (let x = 0; x < w; x++) {
      const x0 = Math.max(0, x - r), x1 = Math.min(w, x + r + 1);
      const sum = S[y1 * W + x1] - S[y0 * W + x1] - S[y1 * W + x0] + S[y0 * W + x0];
      out[y * w + x] = sum / ((y1 - y0) * (x1 - x0));
    }
  }
  return out;
}

/** Filtro guiado (He et al.): encosta a borda da máscara nas bordas reais da foto (cabelo, ombro). */
function guided(I: Float32Array, p: Float32Array, w: number, h: number, r: number, eps: number): Float32Array {
  const n = w * h;
  const Ip = new Float32Array(n), II = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    Ip[i] = I[i] * p[i];
    II[i] = I[i] * I[i];
  }
  const mI = box(I, w, h, r), mp = box(p, w, h, r), mIp = box(Ip, w, h, r), mII = box(II, w, h, r);
  const A = new Float32Array(n), B = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const v = mII[i] - mI[i] * mI[i];
    const cv = mIp[i] - mI[i] * mp[i];
    A[i] = cv / (v + eps);
    B[i] = mp[i] - A[i] * mI[i];
  }
  const mA = box(A, w, h, r), mB = box(B, w, h, r);
  const q = new Float32Array(n);
  for (let i = 0; i < n; i++) q[i] = Math.min(1, Math.max(0, mA[i] * I[i] + mB[i]));
  return q;
}

/**
 * Devolve um canvas do tamanho pedido com a pessoa no canal alfa (0 = fundo, 255 = pessoa).
 * O modelo enxerga só 256 px; por isso, depois de achar as pessoas na foto inteira, ele olha
 * de novo em pedaços aproximados (bem mais detalhe) e no fim a borda é alinhada à foto.
 */
export async function detectPeople(src: HTMLCanvasElement, outW: number, outH: number): Promise<HTMLCanvasElement> {
  const seg = await load();
  const s = Math.min(1, 1024 / Math.max(src.width, src.height));
  const W = Math.round(src.width * s), H = Math.round(src.height * s);
  const inp = document.createElement('canvas');
  inp.width = W;
  inp.height = H;
  const ictx = inp.getContext('2d', { willReadFrequently: true })!;
  ictx.drawImage(src, 0, 0, W, H);

  // 1) foto inteira
  const coarse = personProb(seg, inp);
  let x0 = W, y0 = H, x1 = -1, y1 = -1;
  for (let y = 0; y < H; y++)
    for (let x = 0; x < W; x++)
      if (coarse[y * W + x] > 0.4) {
        if (x < x0) x0 = x;
        if (x > x1) x1 = x;
        if (y < y0) y0 = y;
        if (y > y1) y1 = y;
      }
  let prob = coarse;
  if (x1 > x0 && y1 > y0) {
    // 2) pedaços aproximados sobre a área das pessoas, com sobreposição e borda macia
    const pad = 0.08 * Math.max(W, H);
    x0 = Math.max(0, x0 - pad);
    y0 = Math.max(0, y0 - pad);
    x1 = Math.min(W, x1 + pad);
    y1 = Math.min(H, y1 + pad);
    const bw = x1 - x0, bh = y1 - y0;
    const tile = Math.max(160, Math.min(bw, bh) / 1.4);
    const nx = Math.max(1, Math.ceil((bw - tile) / (tile * 0.6)) + 1);
    const ny = Math.max(1, Math.ceil((bh - tile) / (tile * 0.6)) + 1);
    const acc = new Float32Array(W * H), wsum = new Float32Array(W * H);
    const tc = document.createElement('canvas');
    for (let j = 0; j < ny; j++)
      for (let i = 0; i < nx; i++) {
        const tx = Math.round(nx === 1 ? x0 + (bw - Math.min(tile, bw)) / 2 : x0 + ((bw - tile) * i) / (nx - 1));
        const ty = Math.round(ny === 1 ? y0 + (bh - Math.min(tile, bh)) / 2 : y0 + ((bh - tile) * j) / (ny - 1));
        const tw = Math.round(Math.min(tile, W - tx)), th = Math.round(Math.min(tile, H - ty));
        if (tw < 32 || th < 32) continue;
        // pega o pedaço da foto em resolução cheia (mais detalhe que a cópia de 1024)
        const k = Math.min(768 / Math.max(tw, th), 1 / s);
        tc.width = Math.round(tw * k);
        tc.height = Math.round(th * k);
        tc.getContext('2d')!.drawImage(src, tx / s, ty / s, tw / s, th / s, 0, 0, tc.width, tc.height);
        const pr = personProb(seg, tc);
        for (let y = 0; y < th; y++)
          for (let x = 0; x < tw; x++) {
            const u = x / tw, v = y / th;
            const wt = Math.max(0.02, Math.min(u, 1 - u, v, 1 - v) * 4) ** 2; // menos peso perto da borda do pedaço
            const sx = Math.min(tc.width - 1, Math.round(u * tc.width)), sy = Math.min(tc.height - 1, Math.round(v * tc.height));
            const id = (ty + y) * W + tx + x;
            acc[id] += pr[sy * tc.width + sx] * Math.min(1, wt);
            wsum[id] += Math.min(1, wt);
          }
      }
    prob = new Float32Array(W * H);
    for (let i = 0; i < prob.length; i++) prob[i] = wsum[i] > 0.05 ? acc[i] / wsum[i] : coarse[i] * 0.5;
  }

  // 3) borda alinhada à foto (filtro guiado com a luminância)
  const px = ictx.getImageData(0, 0, W, H).data;
  const gray = new Float32Array(W * H);
  for (let i = 0; i < gray.length; i++) gray[i] = (0.299 * px[i * 4] + 0.587 * px[i * 4 + 1] + 0.114 * px[i * 4 + 2]) / 255;
  const ref = guided(gray, prob, W, H, Math.max(2, Math.round(W / 160)), 0.0015);

  const img = new ImageData(W, H);
  for (let i = 0; i < ref.length; i++) {
    const t = Math.min(1, Math.max(0, (ref[i] - 0.3) / 0.4));
    img.data[i * 4] = img.data[i * 4 + 1] = img.data[i * 4 + 2] = 255;
    img.data[i * 4 + 3] = Math.round(t * t * (3 - 2 * t) * 255);
  }
  const small = document.createElement('canvas');
  small.width = W;
  small.height = H;
  small.getContext('2d')!.putImageData(img, 0, 0);
  const out = document.createElement('canvas');
  out.width = outW;
  out.height = outH;
  const ctx = out.getContext('2d')!;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(small, 0, 0, outW, outH);
  return out;
}
