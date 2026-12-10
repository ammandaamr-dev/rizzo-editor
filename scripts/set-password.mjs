// Uso: node scripts/set-password.mjs "sua senha"
// Gera src/gate.config.ts com sal aleatório + PBKDF2-SHA256. A senha não é gravada.
import { webcrypto as crypto } from 'node:crypto';
import { writeFileSync } from 'node:fs';
const pw = process.argv[2];
if (!pw) { console.error('Informe a senha entre aspas.'); process.exit(1); }
const salt = Buffer.from(crypto.getRandomValues(new Uint8Array(16))).toString('hex');
const iterations = 310000;
const enc = new TextEncoder();
const base = await crypto.subtle.importKey('raw', enc.encode(pw.normalize('NFC')), 'PBKDF2', false, ['deriveBits']);
const bits = await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt: enc.encode(salt), iterations }, base, 256);
const hash = Buffer.from(bits).toString('hex');
writeFileSync(new URL('../src/gate.config.ts', import.meta.url), `// Gerado por scripts/set-password.mjs — não contém a senha, só a impressão digital dela.\nexport const GATE = { salt: '${salt}', iterations: ${iterations}, hash: '${hash}' };\n`);
console.log('Senha configurada.');
