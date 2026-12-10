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
export async function savePhoto(folderId: string, name: string, blob: Blob, thumb: Blob | null) {
  // evita nomes repetidos dentro da pasta
  const used = new Set((await photosIn(folderId)).map((p) => p.name));
  let n = name;
  const dot = name.lastIndexOf('.');
  for (let i = 2; used.has(n); i++) n = `${name.slice(0, dot)}-${i}${name.slice(dot)}`;
  const p: SavedPhoto = { id: uid(), folderId, name: n, created: Date.now(), blob, thumb };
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
export async function makeZip(files: { name: string; blob: Blob; date: number }[]): Promise<Blob> {
  const parts: BlobPart[] = [];
  const central: Uint8Array<ArrayBuffer>[] = [];
  let offset = 0;
  const enc = new TextEncoder();
  for (const f of files) {
    const data = new Uint8Array(await f.blob.arrayBuffer());
    const name = enc.encode(f.name) as Uint8Array<ArrayBuffer>;
    const crc = crc32(data);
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
    parts.push(lh.buffer, name, data);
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
