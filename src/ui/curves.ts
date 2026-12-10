// Editor de curvas: clique para adicionar ponto, arraste para mover,
// arraste para fora ou duplo clique para remover.
import { monotoneCurve, type Pt } from '../color/lut';
import type { Curves } from '../state';

type Ch = keyof Curves;

const COLORS: Record<Ch, string> = {
  m: 'oklch(0.95 0.005 80)',
  r: 'oklch(0.68 0.19 25)',
  g: 'oklch(0.75 0.17 145)',
  b: 'oklch(0.68 0.15 250)',
};

export interface CurveEditor {
  el: HTMLElement;
  setCurves(c: Curves): void;
  setHistogram(h: Uint32Array | null): void;
}

export function curveEditor(get: () => Curves, onChange: (c: Curves, commit: boolean) => void): CurveEditor {
  let ch: Ch = 'm';
  let hist: Uint32Array | null = null;
  const el = document.createElement('div');
  el.className = 'curves';
  el.innerHTML = `
    <div class="seg seg-sm curves-ch" role="tablist">
      <button data-ch="m" class="is-on" aria-label="Brilho">●</button>
      <button data-ch="r" aria-label="Vermelho">R</button>
      <button data-ch="g" aria-label="Verde">G</button>
      <button data-ch="b" aria-label="Azul">B</button>
      <span class="seg-pill"></span>
    </div>
    <div class="curves-box"><canvas></canvas></div>
    <button class="link-btn curves-reset">Redefinir curva</button>`;
  const canvas = el.querySelector('canvas')!;
  const box = el.querySelector('.curves-box') as HTMLElement;
  const ctx = canvas.getContext('2d')!;
  const seg = el.querySelector('.curves-ch') as HTMLElement;

  function moveSegPill() {
    const on = seg.querySelector('.is-on') as HTMLElement;
    const pill = seg.querySelector('.seg-pill') as HTMLElement;
    pill.style.transform = `translateX(${on.offsetLeft - 3}px)`;
    pill.style.width = `${on.offsetWidth}px`;
  }

  seg.addEventListener('click', (e) => {
    const b = (e.target as HTMLElement).closest('button');
    if (!b) return;
    seg.querySelectorAll('button').forEach((x) => x.classList.toggle('is-on', x === b));
    ch = b.dataset.ch as Ch;
    moveSegPill();
    draw();
  });

  el.querySelector('.curves-reset')!.addEventListener('click', () => {
    const c = structuredClone(get());
    c[ch] = [[0, 0], [1, 1]];
    onChange(c, true);
    draw();
  });

  let size = 0;
  function resize() {
    const w = box.clientWidth;
    if (!w) return;
    const dpr = window.devicePixelRatio || 1;
    size = w;
    canvas.width = w * dpr;
    canvas.height = w * dpr;
    canvas.style.height = `${w}px`;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    draw();
  }
  new ResizeObserver(() => {
    resize();
    moveSegPill();
  }).observe(box);

  function draw() {
    if (!size) return;
    const s = size;
    ctx.clearRect(0, 0, s, s);
    // grade
    ctx.strokeStyle = 'oklch(1 0 0 / 0.07)';
    ctx.lineWidth = 1;
    for (let i = 1; i < 4; i++) {
      const p = Math.round((s * i) / 4) + 0.5;
      ctx.beginPath();
      ctx.moveTo(p, 0);
      ctx.lineTo(p, s);
      ctx.moveTo(0, p);
      ctx.lineTo(s, p);
      ctx.stroke();
    }
    // histograma de fundo
    if (hist) {
      let max = 1;
      for (let i = 2; i < 254; i++) max = Math.max(max, hist[i]);
      ctx.fillStyle = 'oklch(1 0 0 / 0.06)';
      ctx.beginPath();
      ctx.moveTo(0, s);
      for (let i = 0; i < 256; i++) ctx.lineTo((i / 255) * s, s - Math.min(1, hist[i] / max) * s * 0.9);
      ctx.lineTo(s, s);
      ctx.fill();
    }
    // diagonal
    ctx.strokeStyle = 'oklch(1 0 0 / 0.12)';
    ctx.setLineDash([3, 4]);
    ctx.beginPath();
    ctx.moveTo(0, s);
    ctx.lineTo(s, 0);
    ctx.stroke();
    ctx.setLineDash([]);
    const c = get();
    // curvas de outros canais, apagadas
    (['m', 'r', 'g', 'b'] as Ch[]).forEach((k) => {
      if (k === ch) return;
      const pts = c[k];
      if (pts.length === 2 && pts[0][0] === 0 && pts[0][1] === 0 && pts[1][0] === 1 && pts[1][1] === 1) return;
      drawCurve(pts, COLORS[k], 0.3);
    });
    drawCurve(c[ch], COLORS[ch], 1);
    for (const [px, py] of c[ch]) {
      ctx.fillStyle = 'oklch(0.16 0.006 60)';
      ctx.strokeStyle = COLORS[ch];
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(px * s, (1 - py) * s, 5, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
    }
  }

  function drawCurve(pts: Pt[], col: string, alpha: number) {
    const f = monotoneCurve(pts);
    ctx.globalAlpha = alpha;
    ctx.strokeStyle = col;
    ctx.lineWidth = 2;
    ctx.beginPath();
    for (let i = 0; i <= size; i += 2) {
      const x = i / size;
      const y = Math.min(1, Math.max(0, f(x)));
      if (i === 0) ctx.moveTo(i, (1 - y) * size);
      else ctx.lineTo(i, (1 - y) * size);
    }
    ctx.stroke();
    ctx.globalAlpha = 1;
  }

  let drag = -1;
  const pos = (e: MouseEvent): Pt => {
    const r = canvas.getBoundingClientRect();
    return [Math.min(1, Math.max(0, (e.clientX - r.left) / r.width)), Math.min(1, Math.max(0, 1 - (e.clientY - r.top) / r.height))];
  };

  canvas.addEventListener('pointerdown', (e) => {
    const c = structuredClone(get());
    const pts = c[ch];
    const [x, y] = pos(e);
    let best = -1;
    let bd = 12 / size;
    pts.forEach(([px, py], i) => {
      const d = Math.hypot(px - x, py - y);
      if (d < bd) {
        bd = d;
        best = i;
      }
    });
    if (best < 0) {
      pts.push([x, y]);
      pts.sort((a, b) => a[0] - b[0]);
      best = pts.findIndex((p) => p[0] === x && p[1] === y);
      onChange(c, false);
    }
    drag = best;
    canvas.setPointerCapture(e.pointerId);
    draw();
  });

  canvas.addEventListener('pointermove', (e) => {
    if (drag < 0) return;
    const c = structuredClone(get());
    const pts = c[ch];
    let [x, y] = pos(e);
    const r = canvas.getBoundingClientRect();
    const outside = e.clientY < r.top - 24 || e.clientY > r.bottom + 24;
    const isEnd = drag === 0 || drag === pts.length - 1;
    // mantém a ordem em x
    const lo = drag > 0 ? pts[drag - 1][0] + 0.01 : 0;
    const hi = drag < pts.length - 1 ? pts[drag + 1][0] - 0.01 : 1;
    x = Math.min(hi, Math.max(lo, x));
    if (outside && !isEnd && pts.length > 2) {
      pts.splice(drag, 1);
      drag = -1;
    } else pts[drag] = [x, y];
    onChange(c, false);
    draw();
  });

  const end = () => {
    if (drag >= -1) onChange(get(), true);
    drag = -1;
  };
  canvas.addEventListener('pointerup', end);
  canvas.addEventListener('pointercancel', end);

  canvas.addEventListener('dblclick', (e) => {
    const c = structuredClone(get());
    const pts = c[ch];
    const [x, y] = pos(e);
    const i = pts.findIndex(([px, py]) => Math.hypot(px - x, py - y) < 14 / size);
    if (i > 0 && i < pts.length - 1) {
      pts.splice(i, 1);
      onChange(c, true);
      draw();
    }
  });

  return {
    el,
    setCurves: () => draw(),
    setHistogram(h) {
      hist = h;
      draw();
    },
  };
}

/** Compõe curvas (master + canal) em 256 x RGBA para a GPU. */
export function curveBytes(c: Curves): Uint8Array {
  const m = monotoneCurve(c.m);
  const f = [monotoneCurve(c.r), monotoneCurve(c.g), monotoneCurve(c.b)];
  const out = new Uint8Array(256 * 4);
  for (let i = 0; i < 256; i++) {
    const v = Math.min(1, Math.max(0, m(i / 255)));
    for (let k = 0; k < 3; k++) out[i * 4 + k] = Math.round(Math.min(1, Math.max(0, f[k](v))) * 255);
    out[i * 4 + 3] = 255;
  }
  return out;
}
