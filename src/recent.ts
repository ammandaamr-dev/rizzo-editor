// Galeria de recentes: guarda no próprio aparelho (IndexedDB) a foto original,
// todos os ajustes e as máscaras do pincel. Nada sai do aparelho.
// Cada foto fica guardada por 5 dias desde a última edição.
import type { EditState } from './state';

export const KEEP_DAYS = 5;
const KEEP_MS = KEEP_DAYS * 24 * 60 * 60 * 1000;

export interface RecentEntry {
  id: string;
  name: string;
  created: number;
  updated: number;
  image: Blob;
  thumb: Blob | null;
  state: EditState;
  maskS: Blob | null;
  maskB: Blob | null;
}

let dbp: Promise<IDBDatabase> | null = null;
function db(): Promise<IDBDatabase> {
  dbp ??= new Promise((resolve, reject) => {
    const req = indexedDB.open('rizzo', 2);
    req.onupgradeneeded = () => {
      const d = req.result;
      if (!d.objectStoreNames.contains('recent')) d.createObjectStore('recent', { keyPath: 'id' });
      if (!d.objectStoreNames.contains('folders')) d.createObjectStore('folders', { keyPath: 'id' });
      if (!d.objectStoreNames.contains('saved')) d.createObjectStore('saved', { keyPath: 'id' }).createIndex('folder', 'folderId');
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  return dbp;
}

export async function txs<T>(store: string, mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T> | void): Promise<T | undefined> {
  const d = await db();
  return new Promise((resolve, reject) => {
    const t = d.transaction(store, mode);
    const r = fn(t.objectStore(store));
    t.oncomplete = () => resolve(r ? r.result : undefined);
    t.onerror = () => reject(t.error);
    t.onabort = () => reject(t.error);
  });
}
const tx = <T>(mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T> | void) => txs<T>('recent', mode, fn);

export const putRecent = (e: RecentEntry) => tx('readwrite', (s) => void s.put(e));
export const getRecent = (id: string) => tx<RecentEntry>('readonly', (s) => s.get(id));
export const deleteRecent = (id: string) => tx('readwrite', (s) => void s.delete(id));

/** Lista as fotos (mais recentes primeiro) e apaga as que passaram de 5 dias. */
export async function listRecent(): Promise<RecentEntry[]> {
  const all = ((await tx<RecentEntry[]>('readonly', (s) => s.getAll())) ?? []) as RecentEntry[];
  const now = Date.now();
  const keep: RecentEntry[] = [];
  for (const e of all) {
    if (now - e.updated > KEEP_MS) await deleteRecent(e.id);
    else keep.push(e);
  }
  return keep.sort((a, b) => b.updated - a.updated);
}

export function daysLeft(e: RecentEntry) {
  return Math.max(1, Math.ceil((e.updated + KEEP_MS - Date.now()) / (24 * 60 * 60 * 1000)));
}

export const newId = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
