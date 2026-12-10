// Seleção inteligente SEM IA (no estilo do clássico "GrabCut"):
// a pessoa desenha um retângulo em volta das pessoas. O que está fora do retângulo
// ensina ao app as cores do fundo; o miolo do retângulo ensina as cores das pessoas.
// Cada pixel é comparado com os dois grupos de cor (estatística), o processo se repete
// algumas vezes para refinar, e no fim um filtro guiado pela própria foto gruda a borda
// nos contornos reais. Nenhum modelo treinado, só matemática.

type Clusters = { mean: Float32Array; inv: Float32Array; logdet: Float32Array; w: Float32Array; k: number };

function kmeans(px: Float32Array, idx: Uint32Array, k: number): Clusters {
  const n = idx.length;
  const mean = new Float32Array(k * 3);
  // início espalhado pelo brilho
  const sorted = Array.from(idx).sort((a, b) => px[a * 3] + px[a * 3 + 1] + px[a * 3 + 2] - (px[b * 3] + px[b * 3 + 1] + px[b * 3 + 2]));
  for (let c = 0; c < k; c++) {
    const j = sorted[Math.min(n - 1, Math.floor(((c + 0.5) / k) * n))];
    mean.set(px.subarray(j * 3, j * 3 + 3), c * 3);
  }
  const lab = new Uint8Array(n);
  for (let it = 0; it < 8; it++) {
    const sum = new Float64Array(k * 3);
    const cnt = new Float64Array(k);
    for (let i = 0; i < n; i++) {
      const o = idx[i] * 3;
      let best = 0, bd = Infinity;
      for (let c = 0; c < k; c++) {
        const dr = px[o] - mean[c * 3], dg = px[o + 1] - mean[c * 3 + 1], db = px[o + 2] - mean[c * 3 + 2];
        const d = dr * dr + dg * dg + db * db;
        if (d < bd) { bd = d; best = c; }
      }
      lab[i] = best;
      sum[best * 3] += px[o]; sum[best * 3 + 1] += px[o + 1]; sum[best * 3 + 2] += px[o + 2];
      cnt[best]++;
    }
    for (let c = 0; c < k; c++) if (cnt[c]) for (let j = 0; j < 3; j++) mean[c * 3 + j] = sum[c * 3 + j] / cnt[c];
  }
  // variância por canal (gaussiana diagonal) e peso de cada grupo
  const vr = new Float64Array(k * 3);
  const cnt = new Float64Array(k);
  for (let i = 0; i < n; i++) {
    const o = idx[i] * 3, c = lab[i];
    for (let j = 0; j < 3; j++) { const d = px[o + j] - mean[c * 3 + j]; vr[c * 3 + j] += d * d; }
    cnt[c]++;
  }
  const inv = new Float32Array(k * 3), logdet = new Float32Array(k), w = new Float32Array(k);
  for (let c = 0; c < k; c++) {
    let ld = 0;
    for (let j = 0; j < 3; j++) {
      const v = (cnt[c] ? vr[c * 3 + j] / cnt[c] : 0.01) + 0.0004;
      inv[c * 3 + j] = 1 / v;
      ld += Math.log(v);
    }
    logdet[c] = ld;
    w[c] = Math.max(1e-4, cnt[c] / n);
  }
  return { mean, inv, logdet, w, k };
}

/** -log da verossimilhança da cor no modelo (menor = combina mais). */
function cost(m: Clusters, r: number, g: number, b: number) {
  let best = Infinity;
  for (let c = 0; c < m.k; c++) {
    const dr = r - m.mean[c * 3], dg = g - m.mean[c * 3 + 1], db = b - m.mean[c * 3 + 2];
    const d = 0.5 * (dr * dr * m.inv[c * 3] + dg * dg * m.inv[c * 3 + 1] + db * db * m.inv[c * 3 + 2]) + 0.5 * m.logdet[c] - Math.log(m.w[c]);
    if (d < best) best = d;
  }
  return best;
}

function boxBlur(src: Float32Array, w: number, h: number, r: number): Float32Array {
  const tmp = new Float32Array(w * h), out = new Float32Array(w * h);
  for (let y = 0; y < h; y++) {
    let acc = 0;
    for (let x = -r; x <= r; x++) acc += src[y * w + Math.min(w - 1, Math.max(0, x))];
    for (let x = 0; x < w; x++) {
      tmp[y * w + x] = acc / (2 * r + 1);
      acc += src[y * w + Math.min(w - 1, x + r + 1)] - src[y * w + Math.max(0, x - r)];
    }
  }
  for (let x = 0; x < w; x++) {
    let acc = 0;
    for (let y = -r; y <= r; y++) acc += tmp[Math.min(h - 1, Math.max(0, y)) * w + x];
    for (let y = 0; y < h; y++) {
      out[y * w + x] = acc / (2 * r + 1);
      acc += tmp[Math.min(h - 1, y + r + 1) * w + x] - tmp[Math.max(0, y - r) * w + x];
    }
  }
  return out;
}

/** Filtro guiado (He et al.): suaviza a máscara mas respeita as bordas da foto. */
function guided(I: Float32Array, p: Float32Array, w: number, h: number, r: number, eps: number) {
  const mI = boxBlur(I, w, h, r), mp = boxBlur(p, w, h, r);
  const Ip = new Float32Array(w * h), II = new Float32Array(w * h);
  for (let i = 0; i < w * h; i++) { Ip[i] = I[i] * p[i]; II[i] = I[i] * I[i]; }
  const mIp = boxBlur(Ip, w, h, r), mII = boxBlur(II, w, h, r);
  const a = new Float32Array(w * h), b = new Float32Array(w * h);
  for (let i = 0; i < w * h; i++) {
    const cov = mIp[i] - mI[i] * mp[i], vr = mII[i] - mI[i] * mI[i];
    a[i] = cov / (vr + eps);
    b[i] = mp[i] - a[i] * mI[i];
  }
  const ma = boxBlur(a, w, h, r), mb = boxBlur(b, w, h, r);
  const q = new Float32Array(w * h);
  for (let i = 0; i < w * h; i++) q[i] = ma[i] * I[i] + mb[i];
  return q;
}

/** rect em 0..1 (x0,y0,x1,y1). Devolve canvas outW×outH com a seleção no canal alfa. */
export function smartSelect(src: HTMLCanvasElement, rect: [number, number, number, number], outW: number, outH: number): HTMLCanvasElement {
  const S = Math.min(1, 400 / Math.max(src.width, src.height));
  const w = Math.max(8, Math.round(src.width * S)), h = Math.max(8, Math.round(src.height * S));
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  const x = c.getContext('2d', { willReadFrequently: true })!;
  x.drawImage(src, 0, 0, w, h);
  const d = x.getImageData(0, 0, w, h).data;
  const n = w * h;
  const px = new Float32Array(n * 3), lum = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    px[i * 3] = d[i * 4] / 255; px[i * 3 + 1] = d[i * 4 + 1] / 255; px[i * 3 + 2] = d[i * 4 + 2] / 255;
    lum[i] = 0.299 * px[i * 3] + 0.587 * px[i * 3 + 1] + 0.114 * px[i * 3 + 2];
  }
  const [rx0, ry0, rx1, ry1] = [Math.floor(rect[0] * w), Math.floor(rect[1] * h), Math.ceil(rect[2] * w), Math.ceil(rect[3] * h)];
  const inside = (xx: number, yy: number) => xx >= rx0 && xx < rx1 && yy >= ry0 && yy < ry1;

  // amostras iniciais: fundo = fora do retângulo; pessoas = miolo do retângulo
  const bg: number[] = [], fg: number[] = [];
  const cx = (rx0 + rx1) / 2, cy = (ry0 + ry1) / 2, hw = (rx1 - rx0) / 2, hh = (ry1 - ry0) / 2;
  for (let yy = 0; yy < h; yy++)
    for (let xx = 0; xx < w; xx++) {
      const i = yy * w + xx;
      if (!inside(xx, yy)) bg.push(i);
      else if (((xx - cx) / hw) ** 2 + ((yy - cy) / hh) ** 2 < 0.35) fg.push(i);
    }
  // se o retângulo pega a foto inteira, usa a borda da foto como fundo
  if (bg.length < n * 0.03) {
    bg.length = 0;
    const m = Math.max(2, Math.round(Math.min(w, h) * 0.04));
    for (let yy = 0; yy < h; yy++) for (let xx = 0; xx < w; xx++) if (xx < m || yy < m || xx >= w - m) bg.push(yy * w + xx);
  }

  let prob: Float32Array = new Float32Array(n);
  let bgM = kmeans(px, Uint32Array.from(bg), 5);
  let fgM = kmeans(px, Uint32Array.from(fg), 5);
  for (let it = 0; it < 3; it++) {
    for (let i = 0; i < n; i++) {
      const xx = i % w, yy = (i / w) | 0;
      if (!inside(xx, yy)) { prob[i] = 0; continue; }
      const r = px[i * 3], g = px[i * 3 + 1], b = px[i * 3 + 2];
      const df = cost(fgM, r, g, b), db = cost(bgM, r, g, b);
      prob[i] = 1 / (1 + Math.exp(Math.max(-30, Math.min(30, df - db))));
    }
    // suavização espacial (pixels vizinhos tendem a ser do mesmo lado)
    prob = boxBlur(prob, w, h, 2);
    if (it < 2) {
      const nf: number[] = [], nb = [...bg];
      for (let i = 0; i < n; i++) {
        const xx = i % w, yy = (i / w) | 0;
        if (!inside(xx, yy)) continue;
        if (prob[i] > 0.6) nf.push(i);
        else if (prob[i] < 0.3) nb.push(i);
      }
      if (nf.length > 50) fgM = kmeans(px, Uint32Array.from(nf), 5);
      bgM = kmeans(px, Uint32Array.from(nb), 5);
    }
  }

  // fica só com as regiões ligadas ao miolo do retângulo (tira manchas soltas no fundo)
  const keep = new Uint8Array(n);
  const stack: number[] = [];
  for (const i of fg) if (prob[i] > 0.5 && !keep[i]) { keep[i] = 1; stack.push(i); }
  while (stack.length) {
    const i = stack.pop()!;
    const xx = i % w, yy = (i / w) | 0;
    for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const nx = xx + dx, ny = yy + dy;
      if (nx < 0 || ny < 0 || nx >= w || ny >= h) continue;
      const j = ny * w + nx;
      if (!keep[j] && prob[j] > 0.4) { keep[j] = 1; stack.push(j); }
    }
  }
  for (let i = 0; i < n; i++) if (!keep[i]) prob[i] *= 0.15;

  // borda grudada no contorno real da foto
  const q = guided(lum, prob, w, h, 4, 0.004);

  const img = new ImageData(w, h);
  for (let i = 0; i < n; i++) {
    const t = Math.min(1, Math.max(0, (q[i] - 0.3) / 0.4));
    img.data[i * 4] = img.data[i * 4 + 1] = img.data[i * 4 + 2] = 255;
    img.data[i * 4 + 3] = Math.round(t * t * (3 - 2 * t) * 255);
  }
  const small = document.createElement('canvas');
  small.width = w;
  small.height = h;
  small.getContext('2d')!.putImageData(img, 0, 0);
  const out = document.createElement('canvas');
  out.width = outW;
  out.height = outH;
  const ctx = out.getContext('2d')!;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(small, 0, 0, outW, outH);
  return out;
}
