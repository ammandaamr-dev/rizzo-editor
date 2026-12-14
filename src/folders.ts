// Pastas de fotos prontas: ficam guardadas no aparelho até a pessoa apagar.
import { txs } from './recent';

export interface Folder {
  id: string;
  name: string;
  created: number;
}
export interface SavedPhoto {
  id: string;
  folderId: string;
  name: string; // nome do arquivo, com extensão
  created: number;
  blob: Blob;
  thumb: Blob | null;
  kind?: 'original' | 'edited'; // original = foto da cliente para editar
  bw?: boolean; // foto em preto e branco
  // só para originais: edição guardada e se já foi exportada
  state?: unknown;
  maskS?: Blob | null;
  maskB?: Blob | null;
  editedAt?: number;
  thumbEdited?: Blob | null;
}

const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8);

export async function listFolders(): Promise<Folder[]> {
  const all = ((await txs<Folder[]>('folders', 'readonly', (s) => s.getAll())) ?? []) as Folder[];
  return all.sort((a, b) => a.name.localeCompare(b.name, 'pt-BR'));
}
export async function createFolder(name: string): Promise<Folder> {
  const f = { id: uid(), name: name.trim() || 'Nova pasta', created: Date.now() };
  await txs('folders', 'readwrite', (s) => void s.put(f));
  // pede ao navegador para não limpar esses dados sozinho
  try {
    await navigator.storage?.persist?.();
  } catch {
    /* sem suporte */
  }
  return f;
}
export async function renameFolder(f: Folder, name: string) {
  await txs('folders', 'readwrite', (s) => void s.put({ ...f, name: name.trim() || f.name }));
}
export async function photosIn(folderId: string): Promise<SavedPhoto[]> {
  const all = ((await txs<SavedPhoto[]>('saved', 'readonly', (s) => s.index('folder').getAll(folderId))) ?? []) as SavedPhoto[];
  return all.sort((a, b) => b.created - a.created);
}
export const putPhoto = (p: SavedPhoto) => txs('saved', 'readwrite', (s) => void s.put(p));
export const getPhoto = (id: string) => txs<SavedPhoto>('saved', 'readonly', (s) => s.get(id));
export async function savePhoto(folderId: string, name: string, blob: Blob, thumb: Blob | null, extra: Partial<SavedPhoto> = {}) {
  // evita nomes repetidos dentro da pasta
  const used = new Set((await photosIn(folderId)).filter((p) => (p.kind ?? 'edited') === (extra.kind ?? 'edited')).map((p) => p.name));
  let n = name;
  const dot = name.lastIndexOf('.');
  for (let i = 2; used.has(n); i++) n = `${name.slice(0, dot)}-${i}${name.slice(dot)}`;
  const p: SavedPhoto = { id: uid(), folderId, name: n, created: Date.now(), blob, thumb, ...extra };
  await txs('saved', 'readwrite', (s) => void s.put(p));
  return p;
}
export const deletePhoto = (id: string) => txs('saved', 'readwrite', (s) => void s.delete(id));
export async function deleteFolder(id: string) {
  for (const p of await photosIn(id)) await deletePhoto(p.id);
  await txs('folders', 'readwrite', (s) => void s.delete(id));
}

export async function storageInfo() {
  try {
    const e = await navigator.storage?.estimate?.();
    const persisted = (await navigator.storage?.persisted?.()) ?? false;
    return { used: e?.usage ?? 0, quota: e?.quota ?? 0, persisted };
  } catch {
    return { used: 0, quota: 0, persisted: false };
  }
}
export function fmtBytes(b: number) {
  if (b < 1024 * 1024) return `${Math.max(1, Math.round(b / 1024))} KB`;
  if (b < 1024 * 1024 * 1024) return `${(b / 1024 / 1024).toFixed(b < 10 * 1024 * 1024 ? 1 : 0).replace('.', ',')} MB`;
  return `${(b / 1024 / 1024 / 1024).toFixed(1).replace('.', ',')} GB`;
}

// ——— ZIP simples (sem compressão: JPG já é comprimido)
const CRC = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();
function crc32(d: Uint8Array) {
  let c = 0xffffffff;
  for (let i = 0; i < d.length; i++) c = CRC[(c ^ d[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
export async function makeZip(files: { name: string; blob: Blob; date: number }[], onFile?: (i: number) => void): Promise<Blob> {
  const parts: BlobPart[] = [];
  const central: Uint8Array<ArrayBuffer>[] = [];
  let offset = 0;
  const enc = new TextEncoder();
  const used = new Set<string>();
  for (const [fi, f] of files.entries()) {
    onFile?.(fi);
    // nomes repetidos viram "foto (2).jpg" para uma não apagar a outra ao extrair
    let nm = f.name;
    for (let k = 2; used.has(nm.toLowerCase()); k++) nm = f.name.replace(/(\.[^.]*)?$/, ` (${k})$1`);
    used.add(nm.toLowerCase());
    // lê só para calcular o CRC; no ZIP entra o próprio arquivo (não fica tudo na memória)
    const crc = crc32(new Uint8Array(await f.blob.arrayBuffer()));
    const data = { length: f.blob.size };
    const name = enc.encode(nm) as Uint8Array<ArrayBuffer>;
    const d = new Date(f.date);
    const time = (d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1);
    const date = ((d.getFullYear() - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate();
    const lh = new DataView(new ArrayBuffer(30));
    lh.setUint32(0, 0x04034b50, true);
    lh.setUint16(4, 20, true);
    lh.setUint16(6, 0x0800, true); // nomes em UTF-8
    lh.setUint16(8, 0, true);
    lh.setUint16(10, time, true);
    lh.setUint16(12, date, true);
    lh.setUint32(14, crc, true);
    lh.setUint32(18, data.length, true);
    lh.setUint32(22, data.length, true);
    lh.setUint16(26, name.length, true);
    parts.push(lh.buffer, name, f.blob);
    const ch = new DataView(new ArrayBuffer(46));
    ch.setUint32(0, 0x02014b50, true);
    ch.setUint16(4, 20, true);
    ch.setUint16(6, 20, true);
    ch.setUint16(8, 0x0800, true);
    ch.setUint16(12, time, true);
    ch.setUint16(14, date, true);
    ch.setUint32(16, crc, true);
    ch.setUint32(20, data.length, true);
    ch.setUint32(24, data.length, true);
    ch.setUint16(28, name.length, true);
    ch.setUint32(42, offset, true);
    const c = new Uint8Array(46 + name.length);
    c.set(new Uint8Array(ch.buffer), 0);
    c.set(name, 46);
    central.push(c);
    offset += 30 + name.length + data.length;
  }
  const size = central.reduce((a, c) => a + c.length, 0);
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true);
  end.setUint16(8, files.length, true);
  end.setUint16(10, files.length, true);
  end.setUint32(12, size, true);
  end.setUint32(16, offset, true);
  return new Blob([...parts, ...central, end.buffer], { type: 'application/zip' });
}

/** Miniatura pequena de uma imagem (para a galeria). */
export async function makeThumb(blob: Blob, size = 720): Promise<Blob | null> {
  try {
    const bmp = await createImageBitmap(blob, { imageOrientation: 'from-image' } as ImageBitmapOptions);
    const k = Math.min(1, size / Math.max(bmp.width, bmp.height));
    const c = document.createElement('canvas');
    c.width = Math.max(1, Math.round(bmp.width * k));
    c.height = Math.max(1, Math.round(bmp.height * k));
    c.getContext('2d')!.drawImage(bmp, 0, 0, c.width, c.height);
    bmp.close();
    return await new Promise((r) => c.toBlob(r, 'image/jpeg', 0.8));
  } catch {
    return null;
  }
}

/** A foto é preto e branco? (olha a diferença entre os canais na miniatura) */
export async function isGrayscale(blob: Blob): Promise<boolean> {
  try {
    const bmp = await createImageBitmap(blob);
    const c = document.createElement('canvas');
    c.width = 64;
    c.height = 64;
    const x = c.getContext('2d', { willReadFrequently: true })!;
    x.drawImage(bmp, 0, 0, 64, 64);
    bmp.close();
    const d = x.getImageData(0, 0, 64, 64).data;
    let sum = 0;
    for (let i = 0; i < d.length; i += 4) sum += Math.max(d[i], d[i + 1], d[i + 2]) - Math.min(d[i], d[i + 1], d[i + 2]);
    return sum / (d.length / 4) < 6;
  } catch {
    return false;
  }
}

/** Versão preto e branco (luminância com um leve contraste de filme). */
export async function toBlackWhite(blob: Blob): Promise<Blob> {
  const bmp = await createImageBitmap(blob);
  const c = document.createElement('canvas');
  c.width = bmp.width;
  c.height = bmp.height;
  const x = c.getContext('2d', { willReadFrequently: true })!;
  x.drawImage(bmp, 0, 0);
  bmp.close();
  const img = x.getImageData(0, 0, c.width, c.height);
  const d = img.data;
  const lut = new Uint8ClampedArray(256);
  for (let i = 0; i < 256; i++) {
    const v = i / 255;
    const s = v * v * (3 - 2 * v); // curva S suave
    lut[i] = Math.round((v * 0.55 + s * 0.45) * 255);
  }
  for (let i = 0; i < d.length; i += 4) {
    const l = lut[Math.round(d[i] * 0.2126 + d[i + 1] * 0.7152 + d[i + 2] * 0.0722)];
    d[i] = d[i + 1] = d[i + 2] = l;
  }
  x.putImageData(img, 0, 0);
  return await new Promise((r, j) => c.toBlob((b) => (b ? r(b) : j(new Error('falha'))), 'image/jpeg', 0.95));
}
