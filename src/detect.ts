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

/**
 * Devolve um canvas do tamanho pedido com a pessoa no canal alfa (0 = fundo, 255 = pessoa).
 * O modelo classifica fundo, cabelo, pele, rosto, roupa e acessórios; somamos tudo que não é fundo.
 */
export async function detectPeople(src: HTMLCanvasElement, outW: number, outH: number): Promise<HTMLCanvasElement> {
  const seg = await load();
  // roda numa cópia de até 1024 px: rápido e com borda boa
  const s = Math.min(1, 1024 / Math.max(src.width, src.height));
  const inp = document.createElement('canvas');
  inp.width = Math.round(src.width * s);
  inp.height = Math.round(src.height * s);
  inp.getContext('2d')!.drawImage(src, 0, 0, inp.width, inp.height);

  const res = seg.segment(inp);
  const masks = res.confidenceMasks!;
  const bg = masks[0];
  const w = bg.width, h = bg.height;
  const data = bg.getAsFloat32Array();
  const img = new ImageData(w, h);
  for (let i = 0; i < data.length; i++) {
    const p = 1 - data[i];
    // limiar suave: tira ruído e deixa a borda macia
    const t = Math.min(1, Math.max(0, (p - 0.25) / 0.5));
    img.data[i * 4] = img.data[i * 4 + 1] = img.data[i * 4 + 2] = 255;
    img.data[i * 4 + 3] = Math.round(t * t * (3 - 2 * t) * 255);
  }
  res.close();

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
