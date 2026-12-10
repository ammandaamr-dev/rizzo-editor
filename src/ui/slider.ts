// Slider próprio: preenchimento a partir do zero (bipolar), duplo clique zera
// com animação curta, teclado (setas, Shift = passo maior), sem animar durante o arraste.

export interface SliderOpts {
  label: string;
  min: number;
  max: number;
  value: number;
  def?: number;
  step?: number;
  unit?: string;
  track?: string; // gradiente opcional do trilho
  format?: (v: number) => string;
  onInput: (v: number) => void;
  onCommit?: (v: number) => void;
}

export interface Slider {
  el: HTMLElement;
  set(v: number, animate?: boolean): void;
  get(): number;
}

const easeOut = (t: number) => 1 - Math.pow(1 - t, 3);

export function slider(o: SliderOpts): Slider {
  const def = o.def ?? (o.min < 0 ? 0 : o.min);
  const step = o.step ?? 1;
  let value = o.value;
  let anim = 0;

  const el = document.createElement('div');
  el.className = 'slider';
  el.innerHTML = `
    <div class="slider-head">
      <span class="slider-label"></span>
      <output class="slider-value"></output>
    </div>
    <div class="slider-track" role="slider" tabindex="0">
      <div class="slider-rail"></div>
      <div class="slider-fill"></div>
      <div class="slider-zero"></div>
      <div class="slider-thumb"></div>
    </div>`;
  const label = el.querySelector('.slider-label') as HTMLElement;
  const out = el.querySelector('.slider-value') as HTMLOutputElement;
  const track = el.querySelector('.slider-track') as HTMLElement;
  const rail = el.querySelector('.slider-rail') as HTMLElement;
  const fill = el.querySelector('.slider-fill') as HTMLElement;
  const zero = el.querySelector('.slider-zero') as HTMLElement;
  const thumb = el.querySelector('.slider-thumb') as HTMLElement;
  label.textContent = o.label;
  track.setAttribute('aria-label', o.label);
  track.setAttribute('aria-valuemin', String(o.min));
  track.setAttribute('aria-valuemax', String(o.max));
  if (o.track) {
    rail.style.background = o.track;
    el.classList.add('has-gradient');
  }
  const bipolar = o.min < 0 && o.max > 0;
  const pct = (v: number) => ((v - o.min) / (o.max - o.min)) * 100;
  if (bipolar) zero.style.left = `${pct(0)}%`;
  else zero.remove();

  const fmt = o.format ?? ((v: number) => {
    const r = Math.round(v);
    return (bipolar && r > 0 ? '+' : '') + r + (o.unit ?? '');
  });

  function paint() {
    const p = pct(value);
    const z = bipolar ? pct(0) : 0;
    fill.style.left = `${Math.min(p, z)}%`;
    fill.style.width = `${Math.abs(p - z)}%`;
    thumb.style.left = `${p}%`;
    out.textContent = fmt(value);
    el.classList.toggle('is-changed', Math.abs(value - def) > 1e-6);
    track.setAttribute('aria-valuenow', String(Math.round(value)));
    track.setAttribute('aria-valuetext', fmt(value));
  }

  function setValue(v: number, emit = true) {
    v = Math.min(o.max, Math.max(o.min, Math.round(v / step) * step));
    if (v === value) return;
    value = v;
    paint();
    if (emit) o.onInput(value);
  }

  function animateTo(target: number) {
    cancelAnimationFrame(anim);
    const from = value;
    const t0 = performance.now();
    const dur = 220;
    const tick = (now: number) => {
      const t = Math.min(1, (now - t0) / dur);
      value = from + (target - from) * easeOut(t);
      paint();
      o.onInput(value);
      if (t < 1) anim = requestAnimationFrame(tick);
      else {
        value = target;
        paint();
        o.onInput(value);
        o.onCommit?.(value);
      }
    };
    anim = requestAnimationFrame(tick);
  }

  const fromEvent = (e: PointerEvent) => {
    const r = track.getBoundingClientRect();
    const t = Math.min(1, Math.max(0, (e.clientX - r.left) / r.width));
    return o.min + t * (o.max - o.min);
  };

  track.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    cancelAnimationFrame(anim);
    track.setPointerCapture(e.pointerId);
    el.classList.add('is-dragging');
    // Clique no próprio thumb não "pula": arrasta relativo
    const r = thumb.getBoundingClientRect();
    const onThumb = e.clientX >= r.left - 4 && e.clientX <= r.right + 4;
    const startX = e.clientX;
    const startV = value;
    if (!onThumb) setValue(fromEvent(e));
    const move = (ev: PointerEvent) => {
      if (onThumb) {
        const w = track.getBoundingClientRect().width;
        const fine = ev.shiftKey ? 0.25 : 1;
        setValue(startV + ((ev.clientX - startX) / w) * (o.max - o.min) * fine);
      } else setValue(fromEvent(ev));
    };
    const up = () => {
      el.classList.remove('is-dragging');
      track.removeEventListener('pointermove', move);
      track.removeEventListener('pointerup', up);
      track.removeEventListener('pointercancel', up);
      o.onCommit?.(value);
    };
    track.addEventListener('pointermove', move);
    track.addEventListener('pointerup', up);
    track.addEventListener('pointercancel', up);
  });

  el.addEventListener('dblclick', () => animateTo(def));

  track.addEventListener('keydown', (e) => {
    const big = e.shiftKey ? 10 : 1;
    let handled = true;
    if (e.key === 'ArrowRight' || e.key === 'ArrowUp') setValue(value + step * big);
    else if (e.key === 'ArrowLeft' || e.key === 'ArrowDown') setValue(value - step * big);
    else if (e.key === 'Home') setValue(o.min);
    else if (e.key === 'End') setValue(o.max);
    else if (e.key === 'Backspace' || e.key === 'Delete') animateTo(def);
    else handled = false;
    if (handled) e.preventDefault();
  });
  track.addEventListener('keyup', (e) => {
    if (e.key.startsWith('Arrow') || e.key === 'Home' || e.key === 'End') o.onCommit?.(value);
  });

  paint();
  return {
    el,
    set(v: number, animate = false) {
      if (animate) {
        cancelAnimationFrame(anim);
        const from = value;
        const t0 = performance.now();
        const tick = (now: number) => {
          const t = Math.min(1, (now - t0) / 220);
          value = from + (v - from) * easeOut(t);
          paint();
          if (t < 1) anim = requestAnimationFrame(tick);
        };
        anim = requestAnimationFrame(tick);
      } else {
        value = v;
        paint();
      }
    },
    get: () => value,
  };
}
