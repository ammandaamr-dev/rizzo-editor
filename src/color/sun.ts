// Luzes de sol: tudo matemática, sem IA. O app "lê" a foto pela luminância
// (luz cai mais nas áreas claras) e pelos contornos (diferença entre o pixel e
// a vizinhança), para colocar brilho nas bordas viradas para o sol.

export interface Sun {
  on: boolean;
  preset: string | null;
  x: number; // posição do sol (0..1, pode sair um pouco da foto)
  y: number;
  amount: number; // 0..100 intensidade geral
  warmth: number; // 0..100 (luz branca → laranja)
  rose: number; // 0..100 puxa para rosa
  spread: number; // 0..100 tamanho da luz
  glow: number; // brilho
  rays: number; // raios
  wash: number; // luz lateral (ilumina o lado do sol)
  rim: number; // brilho nos contornos
  shadow: number; // sombras quentes do lado oposto
  haze: number; // névoa dourada
  flare: number; // reflexo de lente
  streak: number; // risco de lente (cinema)
  behind: boolean; // luz atrás das pessoas pintadas
}

export const SUN_OFF: Sun = {
  on: false,
  preset: null,
  x: 0.15,
  y: 0.12,
  amount: 75,
  warmth: 60,
  rose: 0,
  spread: 50,
  glow: 50,
  rays: 0,
  wash: 50,
  rim: 40,
  shadow: 30,
  haze: 20,
  flare: 0,
  streak: 0,
  behind: false,
};

type P = Partial<Sun> & { name: string; hint: string };

export const SUN_PRESETS: Record<string, P> = {
  hora_dourada: { name: 'Hora dourada', hint: 'Luz quente lateral, como o sol de fim de tarde', x: 0.05, y: 0.15, warmth: 68, spread: 58, glow: 45, wash: 60, rim: 45, shadow: 40, haze: 12 },
  fim_de_tarde: { name: 'Fim de tarde', hint: 'Sol baixo e alaranjado vindo da lateral', x: 1.08, y: 0.35, warmth: 78, spread: 55, glow: 45, wash: 75, rim: 50, shadow: 45, haze: 20 },
  contraluz: { name: 'Contraluz', hint: 'Sol atrás da pessoa, contornos brilhando', x: 0.5, y: -0.05, warmth: 60, spread: 45, glow: 55, wash: 20, rim: 85, shadow: 20, haze: 40, flare: 25 },
  raio_janela: { name: 'Raio de janela', hint: 'Feixes de luz entrando pela janela', x: -0.05, y: 0.1, warmth: 58, spread: 60, glow: 30, rays: 75, wash: 50, rim: 35, shadow: 35, haze: 20 },
  manha: { name: 'Sol da manhã', hint: 'Luz clara e levemente amarela', x: 0.9, y: 0.05, warmth: 30, spread: 65, glow: 45, wash: 45, rim: 30, shadow: 15, haze: 25 },
  por_do_sol: { name: 'Pôr do sol', hint: 'Laranja intenso e baixo', x: 0.85, y: 0.55, warmth: 92, spread: 60, glow: 60, wash: 55, rim: 45, shadow: 40, haze: 35 },
  cortina: { name: 'Luz de cortina', hint: 'Luz suave filtrada, raios delicados', x: 1.0, y: 0.05, warmth: 55, spread: 70, glow: 40, rays: 40, wash: 40, rim: 25, shadow: 20, haze: 35 },
  brilho_suave: { name: 'Brilho suave', hint: 'Só um brilho quente, bem natural', x: 0.25, y: 0.05, warmth: 50, spread: 75, glow: 45, wash: 25, rim: 15, shadow: 10, haze: 15 },
  flare_dourado: { name: 'Flare dourado', hint: 'Reflexo de lente no canto', x: 0.92, y: 0.1, warmth: 65, spread: 40, glow: 55, wash: 35, rim: 35, shadow: 20, haze: 25, flare: 80 },
  feixe_lateral: { name: 'Feixe lateral', hint: 'Um lado iluminado, o outro em sombra', x: -0.1, y: 0.4, warmth: 55, spread: 50, glow: 25, wash: 90, rim: 55, shadow: 65, haze: 10 },
  mel: { name: 'Mel', hint: 'Banho dourado em toda a foto', x: 0.5, y: 0.1, warmth: 70, spread: 100, glow: 35, wash: 30, rim: 20, shadow: 15, haze: 55 },
  verao: { name: 'Verão', hint: 'Dia ensolarado e luminoso', x: 0.75, y: -0.05, warmth: 35, spread: 70, glow: 55, wash: 50, rim: 35, shadow: 25, haze: 20 },
  abraco: { name: 'Abraço de luz', hint: 'Luz por trás envolvendo a cena', x: 0.15, y: -0.05, warmth: 65, spread: 65, glow: 60, wash: 35, rim: 70, shadow: 25, haze: 40, flare: 10 },
  rosado: { name: 'Entardecer rosado', hint: 'Sol baixo puxando para o rosa', x: 1.05, y: 0.25, warmth: 70, rose: 55, spread: 60, glow: 50, wash: 55, rim: 40, shadow: 30, haze: 30 },
  arvores: { name: 'Entre árvores', hint: 'Muitos raios cruzando a cena', x: 0.7, y: -0.08, warmth: 52, spread: 70, glow: 35, rays: 95, wash: 30, rim: 30, shadow: 30, haze: 30 },
  a_pino: { name: 'Sol a pino', hint: 'Luz de cima, sombras marcadas', x: 0.5, y: -0.15, warmth: 25, spread: 55, glow: 40, wash: 60, rim: 30, shadow: 55, haze: 5 },
  neblina: { name: 'Neblina dourada', hint: 'Ar quente e enevoado', x: 0.2, y: 0.1, warmth: 65, spread: 90, glow: 55, rays: 20, wash: 25, rim: 20, shadow: 10, haze: 85 },
  vazamento: { name: 'Vazamento de luz', hint: 'Luz laranja entrando pela borda, estilo filme', x: -0.12, y: 0.6, warmth: 90, rose: 25, spread: 55, glow: 85, wash: 20, rim: 10, shadow: 10, haze: 30 },
  cinema: { name: 'Cinema dourado', hint: 'Reflexo horizontal de lente de cinema', x: 0.85, y: 0.2, warmth: 60, spread: 45, glow: 50, wash: 30, rim: 35, shadow: 30, haze: 20, flare: 40, streak: 80 },
  cabelo: { name: 'Sol no cabelo', hint: 'Destaca os contornos e fios de cabelo', x: 0.95, y: 0.0, warmth: 65, spread: 45, glow: 30, wash: 30, rim: 100, shadow: 25, haze: 20 },
  ultima_luz: { name: 'Última luz', hint: 'Feixe estreito, resto no escuro', x: 0.95, y: 0.45, warmth: 85, spread: 35, glow: 50, wash: 60, rim: 50, shadow: 75, haze: 15 },
  janela_tarde: { name: 'Janela da tarde', hint: 'Raios de janela com luz alaranjada', x: 1.05, y: 0.15, warmth: 75, spread: 60, glow: 35, rays: 65, wash: 60, rim: 45, shadow: 40, haze: 25 },
  pessego: { name: 'Pêssego', hint: 'Brilho quente puxado para o rosado', x: 0.3, y: 0.0, warmth: 55, rose: 40, spread: 70, glow: 50, wash: 30, rim: 30, shadow: 15, haze: 40 },
  ambar_estudio: { name: 'Âmbar de estúdio', hint: 'Luz quente de lado, pele iluminada', x: 0.02, y: 0.3, warmth: 60, spread: 50, glow: 35, wash: 70, rim: 60, shadow: 45, haze: 15, flare: 10 },
};

export function applyPreset(id: string): Sun {
  const p = SUN_PRESETS[id];
  const { name: _n, hint: _h, ...rest } = p;
  return { ...SUN_OFF, rays: 0, flare: 0, streak: 0, rose: 0, ...rest, on: true, preset: id, amount: 75 };
}

/** Cor da luz a partir do "calor" (temperatura de cor aproximada) e do rosa. */
export function sunColor(warmth: number, rose: number): [number, number, number] {
  // de ~6500K (branco) a ~1900K (laranja vela), aproximação de Tanner Helland
  const k = (6500 - (warmth / 100) * 4600) / 100;
  let r = 255,
    g: number,
    b: number;
  g = 99.47 * Math.log(k) - 161.12;
  b = k <= 19 ? 0 : 138.52 * Math.log(k - 10) - 305.04;
  const c = (v: number) => Math.min(1, Math.max(0, v / 255));
  let rgb: [number, number, number] = [c(r), c(g), c(b)];
  const t = rose / 100;
  rgb = [rgb[0], rgb[1] * (1 - 0.25 * t), Math.min(1, rgb[2] + 0.35 * t)];
  return rgb;
}

export function cssColor(warmth: number, rose: number, a = 1) {
  const [r, g, b] = sunColor(warmth, rose);
  return `rgba(${Math.round(r * 255)},${Math.round(g * 255)},${Math.round(b * 255)},${a})`;
}
