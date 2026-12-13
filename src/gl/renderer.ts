import { VERT, COPY, GRADE, BLUR, COMPOSITE, COC, BOKEH } from './shaders';
import type { Lut } from '../color/lut';
import type { EditState } from '../state';
import { sunColor } from '../color/sun';

interface Target {
  tex: WebGLTexture;
  fbo: WebGLFramebuffer;
  w: number;
  h: number;
}

type Prog = { p: WebGLProgram; u: Record<string, WebGLUniformLocation | null> };

export interface RenderOpts {
  showMask?: number;
  showPeople?: number;
  original?: boolean;
}

/** Pipeline: fonte → cor (grade) → desfoque (2 níveis) → composição (máscara, vinheta, grão). */
export class Renderer {
  readonly gl: WebGL2RenderingContext;
  private progs: Record<'copy' | 'grade' | 'blur' | 'comp' | 'coc' | 'bokeh', Prog>;
  private src: WebGLTexture;
  private curveTex: WebGLTexture;
  private lutTex: WebGLTexture;
  private maskS: WebGLTexture;
  private maskB: WebGLTexture;
  private lutSize = 2;
  private hasLut = false;
  private hasMask = false;
  private targets = new Map<string, Target>();
  private vao: WebGLVertexArrayObject;
  w = 1;
  h = 1;
  private gradeKey = '';
  private blurKey = '';
  private glowKey = '';
  /** Versões que entram nas chaves de cache */
  private curveVer = 0;
  private lutVer = 0;
  private srcVer = 0;

  constructor(readonly canvas: HTMLCanvasElement, preserve = false) {
    const gl = canvas.getContext('webgl2', {
      antialias: false,
      premultipliedAlpha: false,
      preserveDrawingBuffer: preserve,
    });
    if (!gl) throw new Error('Seu navegador não suporta WebGL2.');
    this.gl = gl;
    const mk = (fs: string) => this.program(VERT, fs);
    this.progs = { copy: mk(COPY), grade: mk(GRADE), blur: mk(BLUR), comp: mk(COMPOSITE), coc: mk(COC), bokeh: mk(BOKEH) };

    this.vao = gl.createVertexArray()!;
    gl.bindVertexArray(this.vao);
    const buf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
    for (const pr of Object.values(this.progs)) {
      const loc = gl.getAttribLocation(pr.p, 'aPos');
      if (loc >= 0) {
        gl.enableVertexAttribArray(loc);
        gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);
      }
    }

    this.src = this.tex2d();
    this.curveTex = this.tex2d();
    this.maskS = this.tex2d();
    this.maskB = this.tex2d();
    this.lutTex = gl.createTexture()!;
    this.setCurves(identityCurveBytes());
    this.setLut(null);
  }

  private program(vs: string, fs: string): Prog {
    const gl = this.gl;
    const compile = (type: number, s: string) => {
      const sh = gl.createShader(type)!;
      gl.shaderSource(sh, s);
      gl.compileShader(sh);
      if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(sh) || 'shader');
      return sh;
    };
    const p = gl.createProgram()!;
    gl.attachShader(p, compile(gl.VERTEX_SHADER, vs));
    gl.attachShader(p, compile(gl.FRAGMENT_SHADER, fs));
    gl.bindAttribLocation(p, 0, 'aPos');
    gl.linkProgram(p);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p) || 'link');
    const u: Prog['u'] = {};
    const n = gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS);
    for (let i = 0; i < n; i++) {
      const info = gl.getActiveUniform(p, i)!;
      u[info.name] = gl.getUniformLocation(p, info.name);
    }
    return { p, u };
  }

  private tex2d() {
    const gl = this.gl;
    const t = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_2D, t);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array([0, 0, 0, 0]));
    return t;
  }

  private target(name: string, w: number, h: number): Target {
    const gl = this.gl;
    w = Math.max(1, Math.round(w));
    h = Math.max(1, Math.round(h));
    const t = this.targets.get(name);
    if (t && t.w === w && t.h === h) return t;
    if (t) {
      gl.deleteTexture(t.tex);
      gl.deleteFramebuffer(t.fbo);
    }
    const tex = this.tex2d();
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    const fbo = gl.createFramebuffer()!;
    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
    const nt = { tex, fbo, w, h };
    this.targets.set(name, nt);
    return nt;
  }

  get maxTextureSize(): number {
    return this.gl.getParameter(this.gl.MAX_TEXTURE_SIZE);
  }

  setImage(img: TexImageSource, w: number, h: number) {
    const gl = this.gl;
    this.w = w;
    this.h = h;
    this.canvas.width = w;
    this.canvas.height = h;
    // ImageBitmap ignora UNPACK_FLIP_Y (a foto sairia de cabeça para baixo): passa por um canvas
    if (typeof ImageBitmap !== 'undefined' && img instanceof ImageBitmap) {
      const c = document.createElement('canvas');
      c.width = w;
      c.height = h;
      c.getContext('2d')!.drawImage(img, 0, 0, w, h);
      img = c;
    }
    gl.bindTexture(gl.TEXTURE_2D, this.src);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, img);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    this.srcVer++;
  }

  /** 256 x RGBA: R/G/B já com a curva master composta. */
  setCurves(bytes: Uint8Array) {
    const gl = this.gl;
    gl.bindTexture(gl.TEXTURE_2D, this.curveTex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, 256, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, bytes);
    this.curveVer++;
  }

  setLut(lut: Lut | null) {
    const gl = this.gl;
    gl.bindTexture(gl.TEXTURE_3D, this.lutTex);
    gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    for (const p of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T, gl.TEXTURE_WRAP_R])
      gl.texParameteri(gl.TEXTURE_3D, p, gl.CLAMP_TO_EDGE);
    const l = lut ?? { size: 2, data: new Float32Array(2 * 2 * 2 * 3) };
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    gl.texImage3D(gl.TEXTURE_3D, 0, gl.RGB16F, l.size, l.size, l.size, 0, gl.RGB, gl.FLOAT, l.data);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 4);
    this.lutSize = l.size;
    this.hasLut = !!lut;
    this.lutVer++;
  }

  /** Máscaras do pincel (canal alfa): áreas forçadas nítidas e forçadas desfocadas. */
  setMask(sharp: HTMLCanvasElement | null, blur: HTMLCanvasElement | null) {
    const gl = this.gl;
    this.hasMask = !!(sharp && blur);
    this.maskVer++;
    if (!sharp || !blur) return;
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
    for (const [t, c] of [[this.maskS, sharp], [this.maskB, blur]] as const) {
      gl.bindTexture(gl.TEXTURE_2D, t);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, c);
    }
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
  }

  private draw(prog: Prog, out: Target | null, setup: (u: Prog['u']) => void) {
    const gl = this.gl;
    gl.useProgram(prog.p);
    gl.bindFramebuffer(gl.FRAMEBUFFER, out ? out.fbo : null);
    gl.viewport(0, 0, out ? out.w : this.canvas.width, out ? out.h : this.canvas.height);
    setup(prog.u);
    gl.bindVertexArray(this.vao);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }

  private bind(unit: number, tex: WebGLTexture, loc: WebGLUniformLocation | null, three = false) {
    const gl = this.gl;
    gl.activeTexture(gl.TEXTURE0 + unit);
    gl.bindTexture(three ? gl.TEXTURE_3D : gl.TEXTURE_2D, tex);
    gl.uniform1i(loc, unit);
  }

  private gaussian(input: Target, sigmaFull: number, name: string): Target {
    // Reduz a imagem até o sigma ficar ≤ 8 px no nível, depois aplica gaussiana separável.
    let level = 0;
    while (sigmaFull / 2 ** level > 8 && level < 4) level++;
    let cur = input;
    for (let l = 1; l <= level; l++) {
      const t = this.target(`down${l}`, this.w / 2 ** l, this.h / 2 ** l);
      if (!this.downDone.has(l)) {
        const prev = cur;
        this.draw(this.progs.copy, t, (u) => {
          this.bind(0, prev.tex, u.uTex);
          this.gl.uniform2f(u.uTexel, 1 / prev.w, 1 / prev.h);
        });
        this.downDone.add(l);
      }
      cur = t;
    }
    const sigma = sigmaFull / 2 ** level;
    const tmp = this.target(`${name}tmp`, cur.w, cur.h);
    const out = this.target(name, cur.w, cur.h);
    const from = cur;
    this.draw(this.progs.blur, tmp, (u) => {
      this.bind(0, from.tex, u.uTex);
      this.gl.uniform2f(u.uDir, 1 / from.w, 0);
      this.gl.uniform1f(u.uSigma, sigma);
    });
    this.draw(this.progs.blur, out, (u) => {
      this.bind(0, tmp.tex, u.uTex);
      this.gl.uniform2f(u.uDir, 0, 1 / tmp.h);
      this.gl.uniform1f(u.uSigma, sigma);
    });
    return out;
  }
  private downDone = new Set<number>();
  private maskVer = 0;

  /** Imagem reduzida 2^level vezes (reaproveita os níveis já feitos). */
  private down(input: Target, level: number): Target {
    let cur = input;
    for (let l = 1; l <= level; l++) {
      const t = this.target(`down${l}`, this.w / 2 ** l, this.h / 2 ** l);
      if (!this.downDone.has(l)) {
        const prev = cur;
        this.draw(this.progs.copy, t, (u) => {
          this.bind(0, prev.tex, u.uTex);
          this.gl.uniform2f(u.uTexel, 1 / prev.w, 1 / prev.h);
        });
        this.downDone.add(l);
      }
      cur = t;
    }
    return cur;
  }

  /** Desfoque de lente: raio máximo rFull (px da imagem cheia), varia ponto a ponto pela máscara. */
  private lensBlur(grade: Target, rFull: number, s: EditState): Target {
    const gl = this.gl;
    const b = s.blur;
    let level = 0;
    while (rFull / 2 ** level > 24 && level < 4) level++;
    const src = this.down(grade, level);
    const r = rFull / 2 ** level;
    const coc = this.target('coc', src.w, src.h);
    this.draw(this.progs.coc, coc, (u) => {
      this.bind(0, src.tex, u.uTex);
      this.bind(3, this.maskS, u.uMaskS);
      this.bind(4, this.maskB, u.uMaskB);
      gl.uniform1i(u.uInvert, b.invert ? 1 : 0);
      gl.uniform1i(u.uHasMask, this.hasMask ? 1 : 0);
      gl.uniform1i(u.uShape, b.shape === 'radial' ? 0 : b.shape === 'linear' ? 1 : 2);
      gl.uniform2f(u.uCenter, b.cx, b.cy);
      gl.uniform2f(u.uSize, this.w, this.h);
      gl.uniform1f(u.uRadius, (b.radius / 100) * 0.8);
      gl.uniform1f(u.uFeather, (b.feather / 100) * 0.6 + 0.01);
      gl.uniform1f(u.uAngle, (b.angle * Math.PI) / 180);
    });
    const bok = this.target('bokeh', src.w, src.h);
    this.draw(this.progs.bokeh, bok, (u) => {
      this.bind(0, coc.tex, u.uTex);
      gl.uniform2f(u.uTexel, 1 / coc.w, 1 / coc.h);
      gl.uniform1f(u.uR, r);
      gl.uniform1f(u.uHi, (b.bokeh ?? 60) / 100);
    });
    // passada leve para tirar o "chuvisco" da amostragem
    const tmp = this.target('bokehtmp', src.w, src.h);
    const out = this.target('full', src.w, src.h);
    this.draw(this.progs.blur, tmp, (u) => {
      this.bind(0, bok.tex, u.uTex);
      gl.uniform2f(u.uDir, 1 / bok.w, 0);
      gl.uniform1f(u.uSigma, 0.9);
    });
    this.draw(this.progs.blur, out, (u) => {
      this.bind(0, tmp.tex, u.uTex);
      gl.uniform2f(u.uDir, 0, 1 / tmp.h);
      gl.uniform1f(u.uSigma, 0.9);
    });
    return out;
  }

  render(s: EditState, opts: RenderOpts = {}, out: Target | null = null) {
    const gl = this.gl;
    const a = s.adjust;
    const grade = this.target('grade', this.w, this.h);

    if (opts.original) {
      this.draw(this.progs.copy, out, (u) => {
        this.bind(0, this.src, u.uTex);
        gl.uniform2f(u.uTexel, 0, 0);
      });
      return;
    }

    const gk = JSON.stringify([a, s.filter, s.intensity, s.auto, this.curveVer, this.lutVer, this.srcVer, this.w]);
    if (gk !== this.gradeKey) {
      this.gradeKey = gk;
      this.blurKey = '';
      this.glowKey = '';
      this.downDone.clear();
      this.draw(this.progs.grade, grade, (u) => {
        this.bind(0, this.src, u.uSrc);
        this.bind(1, this.curveTex, u.uCurve);
        this.bind(2, this.lutTex, u.uLut, true);
        gl.uniform2f(u.uTexel, 1 / this.w, 1 / this.h);
        gl.uniform1f(u.uExposure, a.exposure / 100);
        gl.uniform1f(u.uContrast, a.contrast / 100);
        gl.uniform1f(u.uHighlights, a.highlights / 100);
        gl.uniform1f(u.uShadows, a.shadows / 100);
        gl.uniform1f(u.uWhites, a.whites / 100);
        gl.uniform1f(u.uBlacks, a.blacks / 100);
        gl.uniform1f(u.uTemp, a.temperature / 100);
        gl.uniform1f(u.uTint, a.tint / 100);
        gl.uniform1f(u.uVibrance, a.vibrance / 100);
        gl.uniform1f(u.uSaturation, a.saturation / 100);
        gl.uniform1f(u.uSharpen, a.sharpen / 100);
        gl.uniform1f(u.uFade, a.fade / 100);
        gl.uniform1f(u.uLutAmt, this.hasLut && s.filter ? s.intensity / 100 : 0);
        gl.uniform1f(u.uLutSize, this.lutSize);
        gl.uniform3fv(u.uLo, s.auto.lo);
        gl.uniform3fv(u.uHi, s.auto.hi);
        gl.uniform1f(u.uAuto, s.auto.on ? s.auto.amount / 100 : 0);
      });
    }

    const b = s.blur;
    const maxDim = Math.max(this.w, this.h);
    const sigma = (b.amount / 100) ** 1.3 * 0.035 * maxDim;
    let mid = grade;
    let full = grade;
    if (b.enabled && sigma > 0.3) {
      const bk = JSON.stringify([sigma.toFixed(3), b.shape, b.cx, b.cy, b.radius, b.feather, b.angle, b.invert, b.bokeh, this.maskVer]);
      if (bk !== this.blurKey) {
        this.blurKey = bk;
        this.lensBlur(grade, sigma * 1.8, s);
      }
      full = this.targets.get('full')!;
      mid = full;
    }

    let glowT = grade;
    if (a.soften > 0 || a.glow > 0) {
      const gs = 0.012 * maxDim;
      const gk2 = gs.toFixed(3);
      if (gk2 !== this.glowKey || !this.targets.get('glow')) {
        this.glowKey = gk2;
        this.gaussian(grade, gs, 'glow');
      }
      glowT = this.targets.get('glow')!;
    }

    this.draw(this.progs.comp, out, (u) => {
      this.bind(0, grade.tex, u.uSharp);
      this.bind(5, glowT.tex, u.uGlowTex);
      gl.uniform1f(u.uSoften, (a.soften ?? 0) / 100);
      gl.uniform1f(u.uGlow, (a.glow ?? 0) / 100);
      const mv = (a.motion ?? 0) / 100;
      gl.uniform1f(u.uMotion, mv);
      gl.uniform1f(u.uMotionBg, a.motionBg ?? 0);
      const ang = ((a.motionAngle ?? 0) * Math.PI) / 180;
      const len = mv * 0.09; // comprimento do rastro (fração da imagem)
      const asp = this.w / this.h;
      gl.uniform2f(u.uMotionDir, Math.cos(ang) * len, -Math.sin(ang) * len * asp);
      this.bind(1, mid.tex, u.uMid);
      this.bind(2, full.tex, u.uFull);
      this.bind(3, this.maskS, u.uMaskS);
      this.bind(4, this.maskB, u.uMaskB);
      gl.uniform1i(u.uBlurOn, b.enabled && sigma > 0.3 ? 1 : 0);
      gl.uniform1i(u.uInvert, b.invert ? 1 : 0);
      gl.uniform1i(u.uHasMask, this.hasMask ? 1 : 0);
      gl.uniform1i(u.uShape, b.shape === 'radial' ? 0 : b.shape === 'linear' ? 1 : 2);
      gl.uniform2f(u.uCenter, b.cx, b.cy);
      gl.uniform2f(u.uSize, this.w, this.h);
      gl.uniform1f(u.uRadius, (b.radius / 100) * 0.8);
      gl.uniform1f(u.uFeather, (b.feather / 100) * 0.6 + 0.01);
      gl.uniform1f(u.uAngle, (b.angle * Math.PI) / 180);
      gl.uniform1f(u.uVignette, a.vignette / 100);
      gl.uniform1f(u.uGrain, a.grain / 100);
      gl.uniform1f(u.uGrainScale, Math.max(1, maxDim / 1400) * (0.4 + (a.grainSize ?? 30) * 0.02));
      gl.uniform1f(u.uGrainRough, (a.grainRough ?? 50) / 100);
      gl.uniform1f(u.uGrainColor, (a.grainColor ?? 0) / 100);
      gl.uniform1f(u.uShowMask, opts.showMask ?? 0);
      gl.uniform1f(u.uShowPeople, opts.showPeople ?? 0);
      const on = (s.suns ?? []).filter((l) => l.on).slice(0, 4);
      gl.uniform1i(u.uSunN, on.length);
      const arr = (f: (l: (typeof on)[number]) => number) => {
        const a = new Float32Array(4);
        on.forEach((l, i) => (a[i] = f(l)));
        return a;
      };
      if (on.length) {
        const pos = new Float32Array(8);
        const col = new Float32Array(12);
        on.forEach((l, i) => {
          pos.set([l.x, l.y], i * 2);
          col.set(sunColor(l.warmth, l.rose), i * 3);
        });
        gl.uniform2fv(u['uSunPosA[0]'], pos);
        gl.uniform3fv(u['uSunColA[0]'], col);
        gl.uniform1fv(u['uBehindA[0]'], arr((l) => (l.behind ? 1 : 0)));
        gl.uniform1fv(u['uSunAmtA[0]'], arr((l) => (l.amount / 100) * 1.3));
        for (const [name, key] of [
          ['uSpreadA', 'spread'], ['uGlowA', 'glow'], ['uRaysA', 'rays'], ['uWashA', 'wash'], ['uRimA', 'rim'],
          ['uShadowA', 'shadow'], ['uHazeA', 'haze'], ['uFlareA', 'flare'], ['uStreakA', 'streak'],
        ] as const) {
          gl.uniform1fv(u[name + '[0]'], arr((l) => (l[key] as number) / 100));
        }
      }
    });
  }

  /** Histograma do resultado (lido de uma versão reduzida). */
  histogram(s: EditState): { r: Uint32Array; g: Uint32Array; b: Uint32Array; l: Uint32Array } {
    const gl = this.gl;
    const sw = 200;
    const sh = Math.max(1, Math.round((this.h / this.w) * sw));
    const t = this.target('hist', sw, sh);
    this.render(s, {}, t);
    const px = new Uint8Array(sw * sh * 4);
    gl.bindFramebuffer(gl.FRAMEBUFFER, t.fbo);
    gl.readPixels(0, 0, sw, sh, gl.RGBA, gl.UNSIGNED_BYTE, px);
    const r = new Uint32Array(256), g = new Uint32Array(256), b = new Uint32Array(256), l = new Uint32Array(256);
    for (let i = 0; i < px.length; i += 4) {
      r[px[i]]++;
      g[px[i + 1]]++;
      b[px[i + 2]]++;
      l[Math.round(0.2126 * px[i] + 0.7152 * px[i + 1] + 0.0722 * px[i + 2])]++;
    }
    return { r, g, b, l };
  }

  dispose() {
    this.gl.getExtension('WEBGL_lose_context')?.loseContext();
  }
}

export function identityCurveBytes() {
  const b = new Uint8Array(256 * 4);
  for (let i = 0; i < 256; i++) b.set([i, i, i, 255], i * 4);
  return b;
}
