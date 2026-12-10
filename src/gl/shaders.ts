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
uniform sampler2D uSharp, uMid, uFull, uMaskS, uMaskB;
uniform bool uBlurOn, uInvert, uHasMask;
uniform int uShape; // 0 radial, 1 linear, 2 tudo
uniform vec2 uCenter;
uniform vec2 uSize; // dimensões em pixels
uniform float uRadius, uFeather, uAngle;
uniform float uVignette, uGrain, uGrainScale, uShowMask;

const vec3 LUMA = vec3(0.2126, 0.7152, 0.0722);

float hash(vec2 p) {
  p = fract(p * vec2(443.897, 441.423));
  p += dot(p, p.yx + 19.19);
  return fract((p.x + p.y) * p.x);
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
    vec3 mid = texture(uMid, vUv).rgb;
    vec3 full = texture(uFull, vUv).rgb;
    c = m < 0.5 ? mix(c, mid, m * 2.0) : mix(mid, full, m * 2.0 - 1.0);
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
    vec2 g = floor(gl_FragCoord.xy / uGrainScale);
    float n = (hash(g) + hash(g + 17.31) - 1.0);
    float L = dot(c, LUMA);
    c += n * uGrain * 0.16 * (1.0 - pow(abs(L - 0.5) * 2.0, 2.0) * 0.6);
  }

  if (uShowMask > 0.0 && uBlurOn) {
    c = mix(c, vec3(0.98, 0.42, 0.28), m * 0.5 * uShowMask);
  }

  o = vec4(clamp(c, 0.0, 1.0), 1.0);
}`;
