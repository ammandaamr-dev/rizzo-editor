// Tela de login com senha única. O código guarda só uma "impressão digital"
// (PBKDF2-SHA256 com sal) da senha, nunca a senha em si.
import { GATE } from './gate.config';

const KEY = 'rizzo.auth';

async function derive(password: string): Promise<string> {
  const enc = new TextEncoder();
  const base = await crypto.subtle.importKey('raw', enc.encode(password.normalize('NFC')), 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits(
    { name: 'PBKDF2', hash: 'SHA-256', salt: enc.encode(GATE.salt), iterations: GATE.iterations },
    base,
    256,
  );
  return Array.from(new Uint8Array(bits), (b) => b.toString(16).padStart(2, '0')).join('');
}

export function setupGate() {
  const gate = document.getElementById('gate')!;
  if (!GATE.hash) {
    gate.remove();
    return;
  }
  try {
    if (localStorage.getItem(KEY) === GATE.hash) {
      gate.remove();
      return;
    }
  } catch {
    /* sem armazenamento: pede a senha sempre */
  }
  document.body.classList.add('is-locked');
  const form = gate.querySelector('form')!;
  const input = gate.querySelector('input[type="password"]') as HTMLInputElement;
  const msg = gate.querySelector('.gate-msg') as HTMLElement;
  const btn = gate.querySelector('button')!;
  setTimeout(() => input.focus(), 300);
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (!input.value) return;
    btn.disabled = true;
    btn.textContent = 'Verificando…';
    const h = await derive(input.value);
    if (h === GATE.hash) {
      try {
        localStorage.setItem(KEY, h);
      } catch {
        /* ok */
      }
      gate.classList.add('is-leaving');
      document.body.classList.remove('is-locked');
      setTimeout(() => gate.remove(), 420);
    } else {
      msg.textContent = 'Senha incorreta';
      form.classList.remove('shake');
      void form.offsetWidth;
      form.classList.add('shake');
      input.select();
      btn.disabled = false;
      btn.textContent = 'Entrar';
    }
  });
}
