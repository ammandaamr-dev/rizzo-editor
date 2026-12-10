// Foto de exemplo gerada por código (paisagem com uma flor em primeiro plano),
// para testar filtros e desfoque sem precisar abrir um arquivo.

function rand(seed: number) {
  return () => {
    seed = (seed * 16807) % 2147483647;
    return (seed - 1) / 2147483646;
  };
}

export function makeSample(W = 1800, H = 1200): HTMLCanvasElement {
  const c = document.createElement('canvas');
  c.width = W;
  c.height = H;
  const x = c.getContext('2d')!;
  const r = rand(7);

  // Céu de fim de tarde
  const sky = x.createLinearGradient(0, 0, 0, H * 0.7);
  sky.addColorStop(0, '#2f5d8a');
  sky.addColorStop(0.45, '#8fb3c9');
  sky.addColorStop(0.8, '#f2c49b');
  sky.addColorStop(1, '#f6a46c');
  x.fillStyle = sky;
  x.fillRect(0, 0, W, H);

  // Sol
  const sun = x.createRadialGradient(W * 0.72, H * 0.5, 0, W * 0.72, H * 0.5, H * 0.4);
  sun.addColorStop(0, 'rgba(255,246,220,1)');
  sun.addColorStop(0.08, 'rgba(255,230,180,0.95)');
  sun.addColorStop(0.3, 'rgba(255,190,120,0.35)');
  sun.addColorStop(1, 'rgba(255,170,100,0)');
  x.fillStyle = sun;
  x.fillRect(0, 0, W, H);

  // Nuvens suaves
  for (let i = 0; i < 18; i++) {
    const cx = r() * W, cy = r() * H * 0.35, rw = 120 + r() * 260;
    const g = x.createRadialGradient(cx, cy, 0, cx, cy, rw);
    g.addColorStop(0, 'rgba(255,240,235,0.35)');
    g.addColorStop(1, 'rgba(255,240,235,0)');
    x.fillStyle = g;
    x.beginPath();
    x.ellipse(cx, cy, rw, rw * 0.35, 0, 0, Math.PI * 2);
    x.fill();
  }

  // Montanhas em camadas
  const layers = [
    { y: 0.58, amp: 0.1, col: '#7f8fa6' },
    { y: 0.64, amp: 0.08, col: '#5d6f7c' },
    { y: 0.7, amp: 0.06, col: '#3f5a4c' },
  ];
  for (const L of layers) {
    x.fillStyle = L.col;
    x.beginPath();
    x.moveTo(0, H);
    const ph = r() * 10;
    for (let px = 0; px <= W; px += 6) {
      const t = px / W;
      const yy =
        H * L.y -
        H * L.amp * (0.6 * Math.sin(t * 6 + ph) + 0.3 * Math.sin(t * 17 + ph * 2) + 0.12 * Math.sin(t * 43 + ph));
      x.lineTo(px, yy);
    }
    x.lineTo(W, H);
    x.fill();
  }

  // Campo
  const field = x.createLinearGradient(0, H * 0.72, 0, H);
  field.addColorStop(0, '#4f7a3a');
  field.addColorStop(1, '#2b4a22');
  x.fillStyle = field;
  x.fillRect(0, H * 0.74, W, H * 0.26);

  // Árvores ao longe
  for (let i = 0; i < 40; i++) {
    const tx = r() * W, ty = H * (0.7 + r() * 0.06), s = 14 + r() * 26;
    x.fillStyle = `hsl(${120 + r() * 30}, 30%, ${18 + r() * 12}%)`;
    x.beginPath();
    x.ellipse(tx, ty, s * 0.6, s, 0, 0, Math.PI * 2);
    x.fill();
  }

  // Capim (textura fina, bom para ver o desfoque)
  for (let i = 0; i < 5000; i++) {
    const gx = r() * W, gy = H * 0.74 + r() * H * 0.26, len = 8 + r() * 26 * (gy / H);
    x.strokeStyle = `hsla(${80 + r() * 50}, ${40 + r() * 30}%, ${25 + r() * 35}%, 0.8)`;
    x.lineWidth = 1 + r() * 1.5;
    x.beginPath();
    x.moveTo(gx, gy);
    x.quadraticCurveTo(gx + (r() - 0.5) * 10, gy - len * 0.6, gx + (r() - 0.5) * 16, gy - len);
    x.stroke();
  }

  // Luzinhas (viram bokeh quando desfocadas)
  for (let i = 0; i < 26; i++) {
    const bx = r() * W, by = H * (0.62 + r() * 0.12);
    const g = x.createRadialGradient(bx, by, 0, bx, by, 6);
    g.addColorStop(0, 'rgba(255,240,200,1)');
    g.addColorStop(1, 'rgba(255,220,160,0)');
    x.fillStyle = g;
    x.fillRect(bx - 6, by - 6, 12, 12);
  }

  // Flor em primeiro plano (o "assunto")
  const fx = W * 0.42, fy = H * 0.52;
  x.strokeStyle = '#2f5a2a';
  x.lineWidth = 12;
  x.beginPath();
  x.moveTo(fx, fy);
  x.bezierCurveTo(fx + 20, fy + 200, fx - 30, fy + 380, fx + 10, H + 20);
  x.stroke();
  x.fillStyle = '#3f7a35';
  x.beginPath();
  x.ellipse(fx + 70, fy + 300, 90, 28, -0.5, 0, Math.PI * 2);
  x.fill();
  for (let i = 0; i < 14; i++) {
    const a = (i / 14) * Math.PI * 2;
    x.save();
    x.translate(fx, fy);
    x.rotate(a);
    const pg = x.createLinearGradient(0, 0, 150, 0);
    pg.addColorStop(0, '#f4d35e');
    pg.addColorStop(1, '#f7a541');
    x.fillStyle = pg;
    x.beginPath();
    x.ellipse(85, 0, 80, 26, 0, 0, Math.PI * 2);
    x.fill();
    x.strokeStyle = 'rgba(160,90,20,0.35)';
    x.lineWidth = 2;
    x.beginPath();
    x.moveTo(20, 0);
    x.lineTo(150, 0);
    x.stroke();
    x.restore();
  }
  const core = x.createRadialGradient(fx - 10, fy - 10, 4, fx, fy, 55);
  core.addColorStop(0, '#7a4a20');
  core.addColorStop(1, '#3b2210');
  x.fillStyle = core;
  x.beginPath();
  x.arc(fx, fy, 52, 0, Math.PI * 2);
  x.fill();
  for (let i = 0; i < 160; i++) {
    const a = i * 2.39996, d = Math.sqrt(i) * 3.9;
    x.fillStyle = i % 2 ? '#a0682c' : '#5a3417';
    x.beginPath();
    x.arc(fx + Math.cos(a) * d, fy + Math.sin(a) * d, 2.4, 0, Math.PI * 2);
    x.fill();
  }
  return c;
}
