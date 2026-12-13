// Shaders GLSL (WebGL2). Todo o processamento é matemática de cor e convolução,
// rodando na GPU — nenhum modelo de IA.

export const VERT = /* glsl */ `#version 300 es
in vec2 aPos;
out vec2 vUv;
void main() {
  vUv = aPos * 0.5 + 0.5;
  gl_Position = vec4(aPos, 0.0, 1.0);
}`;

export const COPY = /* glsl */ `#version 300 es
precision highp float;
in vec2 vUv;
out vec4 o;
uniform sampler2D uTex;
uniform vec2 uTexel; // texel da origem, para média 2x2 ao reduzir
void main() {
  vec3 c = texture(uTex, vUv + vec2(-0.5, -0.5) * uTexel).rgb
         + texture(uTex, vUv + vec2( 0.5, -0.5) * uTexel).rgb
         + texture(uTex, vUv + vec2(-0.5,  0.5) * uTexel).rgb
         + texture(uTex, vUv + vec2( 0.5,  0.5) * uTexel).rgb;
  o = vec4(c * 0.25, 1.0);
}`;

export const GRADE = /* glsl */ `#version 300 es
precision highp float;
precision highp sampler3D;
in vec2 vUv;
out vec4 o;
uniform sampler2D uSrc;
uniform sampler2D uCurve;
uniform sampler3D uLut;
uniform vec2 uTexel;
uniform float uExposure, uContrast, uHighlights, uShadows, uWhites, uBlacks;
uniform float uTemp, uTint, uVibrance, uSaturation, uSharpen, uFade;
uniform float uLutAmt, uLutSize;
uniform vec3 uLo, uHi;
uniform float uAuto;

const vec3 LUMA = vec3(0.2126, 0.7152, 0.0722);

vec3 curve(vec3 c) {
  vec3 x = clamp(c, 0.0, 1.0) * (255.0 / 256.0) + 0.5 / 256.0;
  return vec3(texture(uCurve, vec2(x.r, 0.5)).r,
              texture(uCurve, vec2(x.g, 0.5)).g,
              texture(uCurve, vec2(x.b, 0.5)).b);
}

void main() {
  vec3 c = texture(uSrc, vUv).rgb;

  // Nitidez (máscara de nitidez com vizinhos em cruz)
  if (uSharpen > 0.0) {
    vec3 n = texture(uSrc, vUv + vec2(uTexel.x, 0.0)).rgb + texture(uSrc, vUv - vec2(uTexel.x, 0.0)).rgb
           + texture(uSrc, vUv + vec2(0.0, uTexel.y)).rgb + texture(uSrc, vUv - vec2(0.0, uTexel.y)).rgb;
    c += (c - n * 0.25) * uSharpen * 1.6;
  }

  // Auto: níveis por histograma (pontos de preto/branco por canal)
  c = mix(c, (c - uLo) / max(uHi - uLo, vec3(0.05)), uAuto);

  // Balanço de branco e exposição em espaço linear
  vec3 lin = pow(max(c, 0.0), vec3(2.2));
  vec3 gains = vec3(1.0 + 0.32 * uTemp, 1.0 - 0.22 * uTint, 1.0 - 0.32 * uTemp);
  gains /= dot(gains, LUMA);
  lin *= gains * exp2(uExposure * 2.0);
  c = pow(lin, vec3(1.0 / 2.2));

  // Brancos / pretos (pontos de entrada)
  float bp = -uBlacks * 0.12;
  float wp = 1.0 - uWhites * 0.2;
  c = (c - bp) / (wp - bp);

  // Altas-luzes / sombras
  float L = dot(clamp(c, 0.0, 1.0), LUMA);
  float ws = 1.0 - smoothstep(0.0, 0.6, L);
  float wh = smoothstep(0.4, 1.0, L);
  c += uShadows * 0.28 * ws * (uShadows > 0.0 ? (1.0 - L) : 1.0) + uHighlights * 0.28 * wh;

  // Contraste em S
  vec3 cc = clamp(c, 0.0, 1.0);
  if (uContrast >= 0.0) c = mix(c, cc * cc * (3.0 - 2.0 * cc), uContrast);
  else c = mix(c, vec3(0.5) + (c - 0.5) * 0.45, -uContrast);

  // Curvas
  c = curve(c);

  // Vibração e saturação
  L = dot(c, LUMA);
  float sat = max(c.r, max(c.g, c.b)) - min(c.r, min(c.g, c.b));
  float f = (1.0 + uSaturation) * (1.0 + uVibrance * (1.0 - clamp(sat * 1.6, 0.0, 1.0)));
  c = mix(vec3(L), c, f);

  // Filtro (LUT 3D)
  if (uLutAmt > 0.0) {
    vec3 coord = clamp(c, 0.0, 1.0) * ((uLutSize - 1.0) / uLutSize) + 0.5 / uLutSize;
    c = mix(c, texture(uLut, coord).rgb, uLutAmt);
  }

  // Esmaecido
  c = mix(c, c * 0.8 + 0.1, uFade);

  o = vec4(clamp(c, 0.0, 1.0), 1.0);
}`;

export const BLUR = /* glsl */ `#version 300 es
precision highp float;
in vec2 vUv;
out vec4 o;
uniform sampler2D uTex;
uniform vec2 uDir;   // passo de 1 texel na direção
uniform float uSigma;
void main() {
  if (uSigma < 0.3) { o = texture(uTex, vUv); return; }
  float twoS2 = 2.0 * uSigma * uSigma;
  int r = int(min(ceil(uSigma * 3.0), 40.0));
  vec3 acc = vec3(0.0);
  float wsum = 0.0;
  for (int i = -40; i <= 40; i++) {
    if (i < -r || i > r) continue;
    float fi = float(i);
    float w = exp(-fi * fi / twoS2);
    acc += texture(uTex, vUv + uDir * fi).rgb * w;
    wsum += w;
  }
  o = vec4(acc / wsum, 1.0);
}`;

export const COMPOSITE = /* glsl */ `#version 300 es
precision highp float;
in vec2 vUv;
out vec4 o;
uniform sampler2D uSharp, uMid, uFull, uMaskS, uMaskB, uGlowTex;
uniform float uSoften, uGlow, uMotion, uMotionBg;
uniform vec2 uMotionDir;
uniform bool uBlurOn, uInvert, uHasMask;
uniform int uShape; // 0 radial, 1 linear, 2 tudo
uniform vec2 uCenter;
uniform vec2 uSize; // dimensões em pixels
uniform float uRadius, uFeather, uAngle;
uniform float uVignette, uGrain, uGrainScale, uGrainRough, uGrainColor, uShowMask;
// Camadas de luz (até 4). Cada camada é um "sol" com sua posição, cor e efeitos.
uniform int uSunN;
uniform float uShowPeople;
uniform float uBehindA[4];
uniform vec2 uSunPosA[4];
uniform vec3 uSunColA[4];
uniform float uSunAmtA[4], uSpreadA[4], uGlowA[4], uRaysA[4], uWashA[4], uRimA[4], uShadowA[4], uHazeA[4], uFlareA[4], uStreakA[4];

const vec3 LUMA = vec3(0.2126, 0.7152, 0.0722);

float hash(vec2 p) {
  p = fract(p * vec2(443.897, 441.423));
  p += dot(p, p.yx + 19.19);
  return fract((p.x + p.y) * p.x);
}

float noise1(float x) {
  float i = floor(x), f = fract(x);
  float a = fract(sin(i * 127.1) * 43758.5453);
  float b = fract(sin((i + 1.0) * 127.1) * 43758.5453);
  return mix(a, b, f * f * (3.0 - 2.0 * f));
}

// Luz do sol: brilho, raios, luz lateral, contornos, sombras quentes, névoa e reflexos.
// A foto é "lida" pela luminância e pelos contornos (pixel vs. vizinhança).
vec3 sunLight(vec3 c, vec2 p, int k) {
  bool uBehind = uBehindA[k] > 0.5;
  vec2 uSunPos = uSunPosA[k];
  vec3 uSunCol = uSunColA[k];
  float uSunAmt = uSunAmtA[k], uSpread = uSpreadA[k], uGlow = uGlowA[k], uRays = uRaysA[k], uWash = uWashA[k];
  float uRim = uRimA[k], uShadow = uShadowA[k], uHaze = uHazeA[k], uFlare = uFlareA[k], uStreak = uStreakA[k];
  vec2 asp = uSize / min(uSize.x, uSize.y);
  vec2 d = (p - uSunPos) * asp;
  float r = length(d);
  float L = dot(c, LUMA);
  float spread = mix(0.25, 1.6, uSpread);

  // contorno: quanto o pixel é mais claro que a vizinhança (fios de cabelo, bordas)
  vec2 tx = 2.5 / uSize;
  float nb = 0.0;
  for (int i = 0; i < 8; i++) {
    float a = float(i) * 0.785398;
    nb += dot(texture(uSharp, vUv + vec2(cos(a), sin(a)) * tx).rgb, LUMA);
  }
  float edge = smoothstep(0.01, 0.12, L - nb / 8.0);

  // direção da luz: do sol para o centro da foto
  vec2 dir = normalize((vec2(0.5) - uSunPos) * asp + 1e-4);
  float along = dot(d, dir);
  float wash = clamp(1.0 - along / (0.6 + spread), 0.0, 1.0);
  wash *= wash;
  float lit = smoothstep(0.08, 0.85, L); // luz "pousa" nas áreas claras

  float glow = exp(-r * r / (spread * spread * 0.35));
  float core = exp(-r / (spread * 0.12));
  float near = exp(-r / (spread * 0.9));

  float ang = atan(d.y, d.x);
  float n = noise1(ang * 9.0 + 3.1) * 0.65 + noise1(ang * 23.0 + 11.7) * 0.35;
  float rays = pow(smoothstep(0.3, 1.0, n), 1.6) * exp(-r / (spread * 1.3)) * smoothstep(0.0, 0.1, r);

  // reflexos de lente ao longo da linha sol → centro
  vec2 axis = vec2(0.5) - uSunPos;
  float ghosts = 0.0;
  for (int i = 0; i < 4; i++) {
    float k = float(i) == 0.0 ? 0.55 : float(i) == 1.0 ? 0.9 : float(i) == 2.0 ? 1.35 : 1.7;
    float rad = float(i) == 1.0 ? 0.09 : 0.045 + 0.02 * float(i);
    float g = length((p - (uSunPos + axis * k)) * asp);
    ghosts += smoothstep(rad, rad * 0.6, g) * (float(i) == 1.0 ? 0.35 : 0.6);
  }
  float streak = exp(-abs(d.y) * 70.0) * exp(-abs(d.x) * 1.6);

  // sombras quentes do lado oposto ao sol
  float away = 1.0 - wash;
  float sh = uShadow * away * (1.0 - lit * 0.4);
  c *= 1.0 - sh * 0.5;
  c = mix(c, c * vec3(1.0, 0.82, 0.66), sh * 0.45);

  // banho de cor da luz (dourado) em toda a cena, mais forte do lado do sol
  vec3 wc = uSunCol / max(dot(uSunCol, LUMA), 0.05);
  c = mix(c, c * mix(vec3(1.0), wc, 0.6), clamp(uSunAmt * 0.5 * (0.35 + 0.65 * wash), 0.0, 1.0));
  // tingimento quente onde a luz bate
  c = mix(c, c * (uSunCol * 0.45 + 0.75), uWash * wash * 0.55 * uSunAmt);

  vec3 light = uSunCol * (
      uGlow * (glow * 0.75 + core * 0.55)
    + uRays * rays * 0.75
    + uWash * wash * lit * 0.45
    + uRim * edge * near * 1.6
    + uFlare * (core * 0.8 + ghosts * 0.22)
    + uStreak * streak * 0.9
    + uGlow * pow(lit, 2.0) * (glow * 0.6 + wash * 0.25)); // altas-luzes "florescem" perto do sol
  light += uSunCol * uHaze * 0.26 * (0.25 + 0.75 * glow) * (1.0 - L * 0.6);

  // Luz atrás das pessoas: onde a pessoa foi pintada a luz é bloqueada,
  // e a borda de dentro da pintura ganha um contorno de luz (luz "abraçando").
  if (uBehind && uHasMask) {
    float m = texture(uMaskS, vUv).a;
    float ring = 0.0;
    for (int i = 0; i < 8; i++) {
      float a = float(i) * 0.785398;
      ring += texture(uMaskS, vUv + vec2(cos(a), sin(a)) * 0.028 / asp).a;
    }
    // direção da borda: só o lado da pessoa virado para o sol recebe o contorno
    vec2 e = 0.01 / asp;
    vec2 g = vec2(texture(uMaskS, vUv + vec2(e.x, 0.0)).a - texture(uMaskS, vUv - vec2(e.x, 0.0)).a,
                  texture(uMaskS, vUv - vec2(0.0, e.y)).a - texture(uMaskS, vUv + vec2(0.0, e.y)).a);
    float facing = length(g) > 0.02 ? smoothstep(-0.3, 0.7, dot(normalize(-g * vec2(1.0, 1.0)), normalize(-d + 1e-5))) : 0.5;
    float wrapL = m * clamp(1.0 - ring / 8.0, 0.0, 1.0);
    // reflexos de lente continuam por cima (acontecem na lente, não na cena)
    vec3 lens = uSunCol * (uFlare * ghosts * 0.22 + uStreak * streak * 0.9);
    light = (light - lens) * (1.0 - m * 0.88) + lens;
    float wrapAmt = smoothstep(0.0, 0.55, wrapL) * facing * near * (0.3 + 0.7 * uRim) * (0.45 + 0.55 * lit);
    light += uSunCol * wrapAmt * 0.75;
  }
  light *= uSunAmt;
  c = 1.0 - (1.0 - c) * (1.0 - clamp(light, 0.0, 1.0)); // modo "tela": soma luz sem estourar
  // devolve um pouco de contraste para a luz não "lavar" a foto
  vec3 cc = clamp(c, 0.0, 1.0);
  return mix(c, cc * cc * (3.0 - 2.0 * cc), clamp(0.18 * uSunAmt, 0.0, 0.3));
}

float blurMask(vec2 p) {
  float m = 1.0;
  if (uShape != 2) {
    vec2 d = (p - uCenter) * uSize / min(uSize.x, uSize.y);
    float dist;
    if (uShape == 0) dist = length(d);
    else dist = abs(dot(d, vec2(-sin(uAngle), cos(uAngle))));
    m = smoothstep(uRadius, uRadius + uFeather, dist);
  }
  if (uInvert) m = 1.0 - m;
  if (uHasMask) {
    m = clamp(m - texture(uMaskS, vUv).a + texture(uMaskB, vUv).a, 0.0, 1.0);
  }
  return m;
}

void main() {
  vec2 p = vec2(vUv.x, 1.0 - vUv.y); // origem no topo-esquerdo
  vec3 c = texture(uSharp, vUv).rgb;
  float m = 0.0;
  if (uBlurOn) {
    m = blurMask(p);
    // uFull = desfoque de lente (bokeh) já com o tamanho certo em cada ponto
    c = mix(c, texture(uFull, vUv).rgb, smoothstep(0.0, 0.45, m));
  }

  // Desfoque de movimento: média ao longo de uma direção (como câmera ou objeto em movimento)
  if (uMotion > 0.0) {
    vec3 acc = vec3(0.0);
    float wsum = 0.0;
    for (int i = 0; i < 32; i++) {
      float t = float(i) / 31.0 - 0.5;
      float w = 1.0 - abs(t) * 0.8;
      acc += texture(uSharp, vUv + uMotionDir * t).rgb * w;
      wsum += w;
    }
    float mw = 1.0;
    if (uMotionBg > 0.5 && uHasMask) mw = 1.0 - texture(uMaskS, vUv).a;
    c = mix(c, acc / wsum, mw * smoothstep(0.0, 0.15, uMotion));
  }
  // Suavizar e brilho difuso (efeito sonho / Orton)
  if (uSoften > 0.0 || uGlow > 0.0) {
    vec3 gb = texture(uGlowTex, vUv).rgb;
    c = mix(c, gb, uSoften * 0.85);
    vec3 hl = gb * smoothstep(0.15, 0.9, dot(gb, LUMA));
    c = 1.0 - (1.0 - c) * (1.0 - hl * uGlow * 1.25);
  }

  for (int k = 0; k < 4; k++) {
    if (k >= uSunN) break;
    c = sunLight(c, p, k);
  }

  // Vinheta
  if (uVignette != 0.0) {
    vec2 q = (vUv - 0.5) * 2.0;
    float v = smoothstep(0.35, 1.45, length(q));
    if (uVignette < 0.0) c *= 1.0 + uVignette * v * 0.9;
    else c = mix(c, vec3(1.0), uVignette * v * 0.7);
  }

  // Granulação (ruído de filme, mais forte nos meios-tons)
  if (uGrain > 0.0) {
    // grão "macio" (interpolado) misturado com grão "áspero" (pixel a pixel)
    vec2 q = gl_FragCoord.xy / uGrainScale;
    vec2 i = floor(q), f = fract(q);
    f = f * f * (3.0 - 2.0 * f);
    vec3 soft, rough;
    for (int ch = 0; ch < 3; ch++) {
      float o = float(ch) * 31.7;
      float a = hash(i + o), b = hash(i + vec2(1.0, 0.0) + o), cc = hash(i + vec2(0.0, 1.0) + o), d = hash(i + vec2(1.0) + o);
      soft[ch] = (mix(mix(a, b, f.x), mix(cc, d, f.x), f.y) - 0.5) * 2.2;
      rough[ch] = hash(i + o) + hash(i + o + 17.31) - 1.0;
    }
    vec3 n3 = mix(soft, rough, uGrainRough);
    vec3 n = mix(vec3(n3.r), n3, uGrainColor * 0.6);
    float L = dot(c, LUMA);
    c += n * uGrain * 0.16 * (1.0 - pow(abs(L - 0.5) * 2.0, 2.0) * 0.6);
  }

  if (uShowPeople > 0.0 && uHasMask) {
    c = mix(c, vec3(0.35, 0.75, 1.0), texture(uMaskS, vUv).a * 0.45 * uShowPeople);
  }

  if (uShowMask > 0.0 && uBlurOn) {
    c = mix(c, vec3(0.98, 0.42, 0.28), m * 0.5 * uShowMask);
  }

  // dithering: tira as "faixas" em céu, água e degradês (meio degrau de 8 bits, invisível)
  c += (hash(gl_FragCoord.xy) + hash(gl_FragCoord.xy + 31.7) - 1.0) / 255.0;
  o = vec4(clamp(c, 0.0, 1.0), 1.0);
}`;


// ——— Desfoque de lente (bokeh) ———
// 1) COC: guarda no alfa quanto cada ponto deve desfocar (0 = nítido, 1 = máximo)
export const COC = /* glsl */ `#version 300 es
precision highp float;
in vec2 vUv;
out vec4 o;
uniform sampler2D uTex, uMaskS, uMaskB;
uniform bool uInvert, uHasMask;
uniform int uShape;
uniform vec2 uCenter, uSize;
uniform float uRadius, uFeather, uAngle;
float blurMask(vec2 p) {
  float m = 1.0;
  if (uShape != 2) {
    vec2 d = (p - uCenter) * uSize / min(uSize.x, uSize.y);
    float dist = uShape == 0 ? length(d) : abs(dot(d, vec2(-sin(uAngle), cos(uAngle))));
    m = smoothstep(uRadius, uRadius + uFeather, dist);
  }
  if (uInvert) m = 1.0 - m;
  if (uHasMask) m = clamp(m - texture(uMaskS, vUv).a + texture(uMaskB, vUv).a, 0.0, 1.0);
  return m;
}
void main() {
  o = vec4(texture(uTex, vUv).rgb, blurMask(vec2(vUv.x, 1.0 - vUv.y)));
}`;

// 2) BOKEH: disco de lente com raio variável. Só usa vizinhos que também estão desfocados
//    (a pessoa nítida não "vaza" para o fundo, sem auréola) e realça as luzes como bolinhas.
export const BOKEH = /* glsl */ `#version 300 es
precision highp float;
in vec2 vUv;
out vec4 o;
uniform sampler2D uTex; // rgb + quanto desfocar (alfa)
uniform vec2 uTexel;
uniform float uR;  // raio máximo em texels deste nível
uniform float uHi; // força das bolinhas de luz 0..1
float hash(vec2 p) { return fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453); }
void main() {
  vec4 cc = texture(uTex, vUv);
  float cocC = cc.a * uR;
  vec3 acc = pow(cc.rgb, vec3(2.2));
  float ws = 1.0;
  float rot = hash(gl_FragCoord.xy) * 6.2831853;
  const int N = 128;
  for (int i = 0; i < N; i++) {
    float fi = float(i) + 0.5;
    float r = sqrt(fi / float(N)) * uR;
    if (r > cocC + 1.0) break;
    float a = fi * 2.39996323 + rot;
    vec4 s = texture(uTex, vUv + vec2(cos(a), sin(a)) * r * uTexel);
    float w = clamp(min(s.a * uR, cocC) - r + 1.0, 0.0, 1.0);
    vec3 sl = pow(s.rgb, vec3(2.2));
    float L = dot(sl, vec3(0.2126, 0.7152, 0.0722));
    w *= 1.0 + uHi * 14.0 * smoothstep(0.25, 0.9, L);
    acc += sl * w;
    ws += w;
  }
  o = vec4(pow(acc / ws, vec3(1.0 / 2.2)), cc.a);
}`;
