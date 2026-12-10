import './style.css';
import { setupGate } from './gate';
import { createFolder, deleteFolder, deletePhoto, fmtBytes, listFolders, makeZip, photosIn, savePhoto, storageInfo, type Folder } from './folders';
import { DEFAULT_GEO, RATIOS, fitRatio, frameSize, geoMatrix, outSize, renderGeo, rotCrop, rotPoint, sameGeo, type Crop, type Geo } from './geo';
import { putRecent, getRecent, deleteRecent, listRecent, daysLeft, newId, type RecentEntry } from './recent';
setupGate();
import { Renderer } from './gl/renderer';
import { FILTERS, GROUPS, type FilterDef } from './color/filters';
import { buildLut, parseCube, sampleLut, type Lut } from './color/lut';
import { analyze, sampleImage } from './color/auto';
import { slider, type Slider } from './ui/slider';
import { curveEditor, curveBytes } from './ui/curves';
import { makeSample } from './sample';
import { smartSelect } from './select';
import { detectPeople, detectorLoaded } from './detect';
import { SUN_PRESETS, applyPreset, cssColor, type Sun } from './color/sun';
import {
  History,
  clone,
  defaultState,
  DEFAULT_ADJUST,
  type AdjustKey,
  type BlurShape,
  type EditState,
} from './state';

// ———————————————————————————————— DOM
const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const app = document.querySelector('.app') as HTMLElement;
const view = $<HTMLCanvasElement>('view');
const frame = $('frame');
const overlay = $('overlay') as unknown as SVGSVGElement;
const stage = $('stage');
const toastEl = $('toast');

// ———————————————————————————————— Estado
let state: EditState = defaultState();
const sun = () => state.suns[state.sunSel];
const history = new History();
let renderer: Renderer;
try {
  renderer = new Renderer(view);
} catch (e) {
  document.body.innerHTML = `<p style="padding:40px;font-family:system-ui;color:#eee">${(e as Error).message}</p>`;
  throw e;
}

let original: ImageBitmap | HTMLCanvasElement | null = null;
let origW = 0;
let origH = 0;
let fileName = 'foto';
let previewCanvas: HTMLCanvasElement | null = null;
let autoStats: { lo: [number, number, number]; hi: [number, number, number] } | null = null;
let comparing = false;
let tab: 'filters' | 'adjust' | 'sun' | 'blur' = 'filters';
let tool: 'move' | 'sharp' | 'blur' = 'move';
let sunTool: 'move' | 'sharp' | 'erase' = 'move';
let brushSize = 90;
let brushHard = 40;
let showMaskPinned = false;
let maskAlpha = 0;
let maskTarget = 0;
let disp = { w: 1, h: 1 };

// Máscaras do pincel
const maskS = document.createElement('canvas');
const maskB = document.createElement('canvas');
let maskVer = 0;
let maskDirty = false;
let lastMaskSnap: { ver: number; s: ImageData; b: ImageData } | null = null;

// Filtros extras (LUT importada, presets salvos)
interface CustomLut {
  id: string;
  name: string;
  size: number;
  data: number[];
}
interface Preset {
  id: string;
  name: string;
  data: Pick<EditState, 'adjust' | 'curves' | 'filter' | 'intensity'>;
}
const lutCache = new Map<string, Lut>();
let customLuts: CustomLut[] = load('rizzo.luts', []);
let presets: Preset[] = load('rizzo.presets', []);

function load<T>(k: string, d: T): T {
  try {
    return JSON.parse(localStorage.getItem(k) || '') ?? d;
  } catch {
    return d;
  }
}
function save(k: string, v: unknown) {
  try {
    localStorage.setItem(k, JSON.stringify(v));
    return true;
  } catch {
    toast('Sem espaço para salvar no navegador');
    return false;
  }
}

function getLut(id: string | null): Lut | null {
  if (!id) return null;
  if (lutCache.has(id)) return lutCache.get(id)!;
  const f = FILTERS.find((x) => x.id === id);
  let lut: Lut | null = null;
  if (f) lut = buildLut(f.recipe);
  const c = customLuts.find((x) => x.id === id);
  if (c) lut = { size: c.size, data: new Float32Array(c.data) };
  if (lut) lutCache.set(id, lut);
  return lut;
}

const isMobile = () => window.matchMedia('(max-width: 820px), (pointer: coarse)').matches;

// ———————————————————————————————— Render
let raf = 0;
function requestRender() {
  if (raf || !previewCanvas) return;
  raf = requestAnimationFrame(() => {
    raf = 0;
    renderer.render(state, {
      original: comparing,
      showMask: tab === 'blur' ? maskAlpha : 0,
      showPeople: tab === 'sun' ? maskAlpha : 0,
    });
    scheduleHistogram();
    if (thumbWanted) {
      thumbWanted = false;
      const tw = 360;
      const t = document.createElement('canvas');
      const k = Math.min(1, tw / Math.max(view.width, view.height));
      t.width = Math.max(1, Math.round(view.width * k));
      t.height = Math.max(1, Math.round(view.height * k));
      t.getContext('2d')!.drawImage(view, 0, 0, t.width, t.height);
      t.toBlob((b) => (lastThumb = b), 'image/jpeg', 0.8);
    }
  });
}

// ———————————————————————————————— Galeria de recentes (fica só no aparelho)
let currentId: string | null = null;
let currentCreated = 0;
let currentImage: Blob | null = null;
let thumbWanted = false;
let lastThumb: Blob | null = null;
let saveTimer = 0;
let savedMask: { ver: number; s: Blob | null; b: Blob | null } | null = null;
const canvasBlob = (c: HTMLCanvasElement, type = 'image/png', q?: number) =>
  new Promise<Blob | null>((r) => c.toBlob(r, type, q));

function startRecent(image: Blob) {
  currentId = newId();
  currentCreated = Date.now();
  currentImage = image;
  lastThumb = null;
  savedMask = null;
  scheduleSave();
}
function scheduleSave() {
  if (!currentId) return;
  thumbWanted = true;
  requestRender();
  clearTimeout(saveTimer);
  saveTimer = window.setTimeout(saveNow, 1200);
}
async function saveNow() {
  clearTimeout(saveTimer);
  saveTimer = 0;
  if (!currentId || !currentImage) return;
  try {
    if (!savedMask || savedMask.ver !== maskVer) {
      const ver = maskVer;
      savedMask = { ver, s: await canvasBlob(maskS), b: await canvasBlob(maskB) };
    }
    await putRecent({
      id: currentId,
      name: fileName,
      created: currentCreated,
      updated: Date.now(),
      image: currentImage,
      thumb: lastThumb,
      state: clone(state),
      maskS: savedMask.s,
      maskB: savedMask.b,
    });
  } catch (err) {
    console.warn('Não foi possível guardar nos recentes', err);
  }
}

const thumbUrls: string[] = [];
async function renderRecent() {
  void renderFolders();
  const box = $('recent');
  const grid = $('recentGrid');
  let list: RecentEntry[] = [];
  try {
    list = await listRecent();
  } catch {
    list = [];
  }
  thumbUrls.splice(0).forEach((u) => URL.revokeObjectURL(u));
  grid.replaceChildren();
  box.hidden = !list.length;
  for (const e of list) {
    const card = document.createElement('div');
    card.className = 'recent-card';
    const open = document.createElement('button');
    open.className = 'recent-open';
    open.type = 'button';
    open.setAttribute('aria-label', `Continuar editando ${e.name}`);
    const img = document.createElement('img');
    const url = URL.createObjectURL(e.thumb ?? e.image);
    thumbUrls.push(url);
    img.src = url;
    img.alt = '';
    const meta = document.createElement('span');
    meta.className = 'recent-meta';
    const nm = document.createElement('span');
    nm.className = 'recent-name';
    nm.textContent = e.name;
    const left = document.createElement('small');
    const d = daysLeft(e);
    left.textContent = d === 1 ? 'Apaga em 1 dia' : `Apaga em ${d} dias`;
    meta.append(nm, left);
    open.append(img, meta);
    open.onclick = () => openRecent(e.id);
    const del = document.createElement('button');
    del.className = 'recent-del';
    del.type = 'button';
    del.setAttribute('aria-label', `Tirar ${e.name} da galeria`);
    del.innerHTML = '<svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M6 6l12 12M18 6L6 18"/></svg>';
    del.onclick = async () => {
      await deleteRecent(e.id);
      if (currentId === e.id) currentId = null;
      renderRecent();
    };
    card.append(open, del);
    grid.append(card);
  }
}

async function openRecent(id: string) {
  const e = await getRecent(id);
  if (!e) {
    toast('Essa foto não está mais na galeria');
    renderRecent();
    return;
  }
  try {
    const bmp = await createImageBitmap(e.image, { imageOrientation: 'from-image' } as ImageBitmapOptions);
    fileName = e.name;
    setImage(bmp, bmp.width, bmp.height);
    restore({ state: e.state, mask: null });
    for (const [c, b] of [[maskS, e.maskS], [maskB, e.maskB]] as const) {
      if (!b) continue;
      const m = await createImageBitmap(b);
      const ctx = c.getContext('2d')!;
      ctx.clearRect(0, 0, c.width, c.height);
      ctx.drawImage(m, 0, 0, c.width, c.height);
    }
    maskVer++;
    renderer.setMask(maskS, maskB);
    renderer.setLut(getLut(state.filter));
    history.reset(snapshot());
    updateHistoryButtons();
    currentId = e.id;
    currentCreated = e.created;
    currentImage = e.image;
    lastThumb = e.thumb;
    savedMask = null;
    scheduleSave();
  } catch {
    toast('Não consegui abrir essa foto');
  }
}

// ———————————————————————————————— Pastas
let folders: Folder[] = [];
const isIOS = () => /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
async function refreshFolders() {
  try {
    folders = await listFolders();
  } catch {
    folders = [];
  }
  fillFolderSelect();
}
function fillFolderSelect() {
  const sel = $<HTMLSelectElement>('folderSel');
  const last = localStorage.getItem('rizzo.lastFolder') ?? '';
  sel.replaceChildren();
  const opt = (v: string, t: string) => {
    const o = document.createElement('option');
    o.value = v;
    o.textContent = t;
    sel.append(o);
  };
  opt('', 'Não guardar (só baixar)');
  for (const f of folders) opt(f.id, `📁 ${f.name}`);
  opt('__new', '+ Nova pasta…');
  sel.value = folders.some((f) => f.id === last) ? last : '';
  updateExportLabel();
}
function updateExportLabel() {
  const v = $<HTMLSelectElement>('folderSel').value;
  $('doExport').textContent = v && v !== '__new' ? 'Salvar na pasta' : 'Baixar';
}
$<HTMLSelectElement>('folderSel').onchange = () => {
  const sel = $<HTMLSelectElement>('folderSel');
  if (sel.value === '__new') {
    $('popNewRow').hidden = false;
    $<HTMLInputElement>('popNewName').focus();
  } else {
    $('popNewRow').hidden = true;
    localStorage.setItem('rizzo.lastFolder', sel.value);
  }
  updateExportLabel();
};
async function newFolderFrom(input: HTMLInputElement, row: HTMLElement) {
  const name = input.value.trim();
  if (!name) {
    input.focus();
    return null;
  }
  const f = await createFolder(name);
  input.value = '';
  row.hidden = true;
  localStorage.setItem('rizzo.lastFolder', f.id);
  await refreshFolders();
  toast(`Pasta "${f.name}" criada`);
  return f;
}
$('popNewOk').onclick = () => newFolderFrom($<HTMLInputElement>('popNewName'), $('popNewRow'));
$<HTMLInputElement>('popNewName').onkeydown = (e) => e.key === 'Enter' && $('popNewOk').click();
$('homeNew').onclick = () => {
  $('homeNewRow').hidden = false;
  $<HTMLInputElement>('homeNewName').focus();
};
$('homeNewOk').onclick = async () => {
  if (await newFolderFrom($<HTMLInputElement>('homeNewName'), $('homeNewRow'))) renderFolders();
};
$<HTMLInputElement>('homeNewName').onkeydown = (e) => e.key === 'Enter' && $('homeNewOk').click();

const folderUrls: string[] = [];
async function renderFolders() {
  await refreshFolders();
  folderUrls.splice(0).forEach((u) => URL.revokeObjectURL(u));
  const grid = $('folderGrid');
  grid.replaceChildren();
  if (!folders.length) {
    const p = document.createElement('p');
    p.className = 'hint folder-empty';
    p.textContent = 'Crie uma pasta para cada ensaio ou cliente. Na hora de exportar, escolha a pasta e as fotos ficam guardadas aqui.';
    grid.append(p);
  }
  for (const f of folders) {
    const photos = await photosIn(f.id);
    const b = document.createElement('button');
    b.className = 'folder-card';
    b.type = 'button';
    const cover = document.createElement('div');
    cover.className = 'folder-cover';
    for (const ph of photos.slice(0, 3)) {
      const img = document.createElement('img');
      const u = URL.createObjectURL(ph.thumb ?? ph.blob);
      folderUrls.push(u);
      img.src = u;
      img.alt = '';
      cover.append(img);
    }
    if (!photos.length) cover.innerHTML = '<svg viewBox="0 0 24 24" width="28" height="28" fill="none" stroke="currentColor" stroke-width="1.5"><path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/></svg>';
    const meta = document.createElement('span');
    meta.className = 'recent-meta';
    const nm = document.createElement('span');
    nm.className = 'recent-name';
    nm.textContent = f.name;
    const cnt = document.createElement('small');
    cnt.textContent = photos.length === 1 ? '1 foto' : `${photos.length} fotos`;
    meta.append(nm, cnt);
    b.append(cover, meta);
    b.onclick = () => openFolder(f);
    grid.append(b);
  }
  const info = await storageInfo();
  const note = $('storageNote');
  note.textContent = folders.length
    ? `As fotos das pastas ficam neste aparelho até você apagar (usando ${fmtBytes(info.used)}).` +
      (isIOS() && !info.persisted ? ' No iPhone, adicione o app à Tela de Início para o sistema não limpar as fotos.' : '')
    : '';
}

let sheetFolder: Folder | null = null;
const sheetUrls: string[] = [];
async function openFolder(f: Folder) {
  sheetFolder = f;
  const photos = await photosIn(f.id);
  sheetUrls.splice(0).forEach((u) => URL.revokeObjectURL(u));
  $('sheetTitle').textContent = f.name;
  const size = photos.reduce((a, p) => a + p.blob.size, 0);
  $('sheetInfo').textContent = `${photos.length === 1 ? '1 foto' : `${photos.length} fotos`} · ${fmtBytes(size)}`;
  const grid = $('sheetGrid');
  grid.replaceChildren();
  $('sheetEmpty').hidden = photos.length > 0;
  $<HTMLButtonElement>('sheetShare').disabled = !photos.length;
  $<HTMLButtonElement>('sheetZip').disabled = !photos.length;
  $('sheetShare').hidden = !(isMobile() && 'canShare' in navigator);
  for (const ph of photos) {
    const card = document.createElement('div');
    card.className = 'recent-card';
    const img = document.createElement('img');
    const u = URL.createObjectURL(ph.thumb ?? ph.blob);
    sheetUrls.push(u);
    img.src = u;
    img.alt = ph.name;
    const del = document.createElement('button');
    del.className = 'recent-del';
    del.setAttribute('aria-label', `Apagar ${ph.name}`);
    del.innerHTML = '<svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M6 6l12 12M18 6L6 18"/></svg>';
    del.onclick = async () => {
      if (!confirm(`Apagar "${ph.name}" desta pasta?`)) return;
      await deletePhoto(ph.id);
      openFolder(f);
      renderFolders();
    };
    card.append(img, del);
    grid.append(card);
  }
  const sh = $('folderSheet');
  if (sh.hidden) {
    sh.hidden = false;
    sh.classList.remove('is-closing');
  }
}
function closeSheet() {
  const sh = $('folderSheet');
  if (sh.hidden) return;
  sh.classList.add('is-closing');
  setTimeout(() => {
    sh.hidden = true;
    sh.classList.remove('is-closing');
  }, 180);
}
$('sheetClose').onclick = closeSheet;
$('folderSheet').addEventListener('pointerdown', (e) => e.target === e.currentTarget && closeSheet());
const safeName = (n: string) => n.replace(/[\\/:*?"<>|]+/g, '-').trim() || 'pasta';
function download(blob: Blob, name: string) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 8000);
}
$('sheetZip').onclick = async () => {
  if (!sheetFolder) return;
  const btn = $<HTMLButtonElement>('sheetZip');
  btn.disabled = true;
  const label = btn.textContent;
  btn.textContent = 'Montando ZIP…';
  try {
    const photos = await photosIn(sheetFolder.id);
    const zip = await makeZip(photos.map((p) => ({ name: p.name, blob: p.blob, date: p.created })));
    download(zip, `${safeName(sheetFolder.name)}.zip`);
    toast(`ZIP pronto: ${photos.length} fotos`);
  } catch (err) {
    toast(`Erro ao montar o ZIP: ${(err as Error).message}`);
  } finally {
    btn.disabled = false;
    btn.textContent = label;
  }
};
$('sheetShare').onclick = async () => {
  if (!sheetFolder) return;
  const photos = await photosIn(sheetFolder.id);
  const files = photos.map((p) => new File([p.blob], p.name, { type: p.blob.type }));
  try {
    if (navigator.canShare?.({ files })) {
      await navigator.share({ files });
      toast('Escolha "Salvar imagens" para ir para as fotos do celular');
      return;
    }
  } catch (err) {
    if ((err as Error).name === 'AbortError') return;
  }
  toast('Este celular não deixa mandar tudo de uma vez. Use o ZIP.');
};
$('sheetDelete').onclick = async () => {
  if (!sheetFolder) return;
  if (!confirm(`Apagar a pasta "${sheetFolder.name}" e todas as fotos dela? Não dá para desfazer.`)) return;
  await deleteFolder(sheetFolder.id);
  if (localStorage.getItem('rizzo.lastFolder') === sheetFolder.id) localStorage.removeItem('rizzo.lastFolder');
  closeSheet();
  renderFolders();
  toast('Pasta apagada');
};

async function goHome() {
  if (saveTimer || thumbWanted) await saveNow();
  previewCanvas = null;
  original = null;
  currentId = null;
  closePop();
  app.dataset.state = 'empty';
  $('viewport').hidden = true;
  $('empty').hidden = false;
  for (const id of ['compare', 'auto', 'sunBtn', 'reset', 'export', 'undo', 'redo']) $<HTMLButtonElement>(id).disabled = true;
  renderRecent();
}
window.addEventListener('pagehide', () => void saveNow());
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'hidden' && saveTimer) void saveNow();
});
renderRecent();

// Animação da sobreposição da máscara (aparece ao mexer no desfoque)
let maskRaf = 0;
function setMaskTarget(v: number) {
  maskTarget = showMaskPinned ? 1 : v;
  if (maskRaf) return;
  let last = performance.now();
  const step = (now: number) => {
    const dt = Math.min(64, now - last);
    last = now;
    const k = 1 - Math.exp(-dt / 70);
    maskAlpha += (maskTarget - maskAlpha) * k;
    if (Math.abs(maskTarget - maskAlpha) < 0.01) {
      maskAlpha = maskTarget;
      maskRaf = 0;
    } else maskRaf = requestAnimationFrame(step);
    requestRender();
  };
  maskRaf = requestAnimationFrame(step);
}

let histTimer = 0;
function scheduleHistogram() {
  clearTimeout(histTimer);
  histTimer = window.setTimeout(drawHistogram, 90);
}
const histCanvas = $<HTMLCanvasElement>('histo');
function drawHistogram() {
  if (!previewCanvas) return;
  const h = renderer.histogram(comparing ? { ...defaultState() } : state);
  requestRender(); // o histograma usa o mesmo pipeline; redesenha a tela
  const dpr = window.devicePixelRatio || 1;
  const W = histCanvas.clientWidth, H = histCanvas.clientHeight;
  histCanvas.width = W * dpr;
  histCanvas.height = H * dpr;
  const x = histCanvas.getContext('2d')!;
  x.scale(dpr, dpr);
  x.clearRect(0, 0, W, H);
  let max = 1;
  for (const ch of [h.r, h.g, h.b]) for (let i = 3; i < 253; i++) max = Math.max(max, ch[i]);
  x.globalCompositeOperation = 'lighter';
  const cols = ['oklch(0.62 0.2 25 / 0.75)', 'oklch(0.7 0.17 145 / 0.7)', 'oklch(0.6 0.16 255 / 0.8)'];
  [h.r, h.g, h.b].forEach((ch, k) => {
    x.fillStyle = cols[k];
    x.beginPath();
    x.moveTo(0, H);
    for (let i = 0; i < 256; i++) {
      const v = (ch[Math.max(0, i - 1)] + ch[i] * 2 + ch[Math.min(255, i + 1)]) / 4;
      x.lineTo((i / 255) * W, H - Math.min(1, Math.sqrt(v / max)) * (H - 6));
    }
    x.lineTo(W, H);
    x.fill();
  });
  curves.setHistogram(h.l);
}

// ———————————————————————————————— Histórico
function snapshot() {
  if (!lastMaskSnap || lastMaskSnap.ver !== maskVer) {
    lastMaskSnap = {
      ver: maskVer,
      s: maskS.getContext('2d')!.getImageData(0, 0, maskS.width, maskS.height),
      b: maskB.getContext('2d')!.getImageData(0, 0, maskB.width, maskB.height),
    };
  }
  return { state: clone(state), mask: lastMaskSnap as unknown as ImageData };
}
function commit() {
  history.push(snapshot());
  updateHistoryButtons();
  scheduleSave();
}
function restore(s: { state: EditState; mask: ImageData | null }) {
  const prevFilter = state.filter;
  state = clone(s.state);
  const legacy = (state as unknown as { sun?: Sun }).sun;
  if (!state.suns) state.suns = [legacy ?? { ...defaultState().suns[0] }];
  state.sunSel = Math.min(state.sunSel ?? 0, state.suns.length - 1);
  state.adjust = { ...DEFAULT_ADJUST, ...state.adjust };
  state.geo ??= clone(DEFAULT_GEO);
  cropping = null;
  applyGeo();
  const m = s.mask as unknown as { ver: number; s: ImageData; b: ImageData } | null;
  if (m) {
    maskS.width = m.s.width;
    maskS.height = m.s.height;
    maskB.width = m.b.width;
    maskB.height = m.b.height;
    maskS.getContext('2d')!.putImageData(m.s, 0, 0);
    maskB.getContext('2d')!.putImageData(m.b, 0, 0);
    maskVer = m.ver;
    lastMaskSnap = m;
    renderer.setMask(maskS, maskB);
  }
  if (prevFilter !== state.filter) renderer.setLut(getLut(state.filter));
  renderer.setCurves(curveBytes(state.curves));
  syncUI(true);
  requestRender();
  updateHistoryButtons();
}
function updateHistoryButtons() {
  $<HTMLButtonElement>('undo').disabled = !history.canUndo;
  $<HTMLButtonElement>('redo').disabled = !history.canRedo;
}

// ———————————————————————————————— Abrir imagem
async function openFile(file: File) {
  if (!file.type.startsWith('image/')) {
    toast('Esse arquivo não é uma imagem');
    return;
  }
  try {
    const bmp = await createImageBitmap(file, { imageOrientation: 'from-image' } as ImageBitmapOptions);
    fileName = file.name.replace(/\.[^.]+$/, '') || 'foto';
    setImage(bmp, bmp.width, bmp.height);
    startRecent(file);
  } catch {
    toast('Não consegui abrir essa imagem (HEIC não é suportado pelo navegador)');
  }
}

function setImage(src: ImageBitmap | HTMLCanvasElement, w: number, h: number) {
  original = src;
  origW = w;
  origH = h;
  state = defaultState();
  cropping = null;
  builtGeo = null;
  for (const c of [maskS, maskB]) c.getContext('2d')!.clearRect(0, 0, c.width, c.height);
  applyGeo();
  renderer.setLut(null);
  renderer.setCurves(curveBytes(state.curves));
  history.reset(snapshot());
  updateHistoryButtons();

  app.dataset.state = 'ready';
  $('empty').hidden = true;
  $('viewport').hidden = false;
  frame.style.animation = 'none';
  void frame.offsetWidth;
  frame.style.animation = '';
  for (const id of ['compare', 'auto', 'sunBtn', 'reset', 'export']) $<HTMLButtonElement>(id).disabled = false;
  fit();
  buildThumbBase();
  buildSunGrid();
  syncUI();
  requestRender();
}

// ———————————————————————————————— Recorte, giro, espelho
let builtGeo: Geo | null = null;
let cropping: Crop | null = null; // recorte em edição (a foto aparece inteira)
const FULL: Crop = { x: 0, y: 0, w: 1, h: 1 };
const viewGeo = (): Geo => (cropping ? { ...state.geo, crop: FULL } : state.geo);

/** Refaz a foto de trabalho a partir da original com o recorte/giro atual. Máscaras acompanham. */
function applyGeo() {
  if (!original) return;
  const g = clone(viewGeo());
  if (builtGeo && previewCanvas && sameGeo(g, builtGeo)) return;
  const out = outSize(g, origW, origH);
  const max = Math.min(2048, renderer.maxTextureSize);
  const s = Math.min(1, max / Math.max(out.w, out.h));
  previewCanvas = renderGeo(original, origW, origH, g, Math.max(1, Math.round(out.w * s)), Math.max(1, Math.round(out.h * s)));
  renderer.setImage(previewCanvas, previewCanvas.width, previewCanvas.height);

  // máscaras do pincel: leva o que já foi pintado para o novo enquadramento
  const ms = Math.min(1, 1024 / Math.max(out.w, out.h));
  const mw = Math.max(1, Math.round(out.w * ms)), mh = Math.max(1, Math.round(out.h * ms));
  for (const c of [maskS, maskB]) {
    let old: HTMLCanvasElement | null = null;
    if (builtGeo) {
      old = document.createElement('canvas');
      old.width = c.width;
      old.height = c.height;
      old.getContext('2d')!.drawImage(c, 0, 0);
    }
    c.width = mw;
    c.height = mh;
    const ctx = c.getContext('2d')!;
    ctx.clearRect(0, 0, mw, mh);
    if (old && builtGeo) {
      const t = geoMatrix(g, origW, origH, mw, mh).multiply(geoMatrix(builtGeo, origW, origH, old.width, old.height).inverse());
      ctx.setTransform(t);
      ctx.drawImage(old, 0, 0);
      ctx.setTransform(1, 0, 0, 1, 0, 0);
    }
  }
  maskVer++;
  renderer.setMask(maskS, maskB);
  builtGeo = g;
  autoStats = analyze(sampleImage(previewCanvas, previewCanvas.width, previewCanvas.height).data);
  fit();
  requestRender();
}
function geoCommitted() {
  buildThumbBase();
  buildSunGrid();
  syncUI();
  commit();
}
function mapPoints(f: (x: number, y: number) => [number, number], ang: (a: number) => number) {
  for (const l of state.suns) [l.x, l.y] = f(l.x, l.y);
  [state.blur.cx, state.blur.cy] = f(state.blur.cx, state.blur.cy);
  let a = ang(state.blur.angle);
  while (a > 90) a -= 180;
  while (a < -90) a += 180;
  state.blur.angle = a;
}
function rotateGeo() {
  if (!previewCanvas) return;
  const g = state.geo;
  g.rot = ((g.rot + 90) % 360) as Geo['rot'];
  g.crop = rotCrop(g.crop);
  if (cropping) cropping = rotCrop(cropping);
  mapPoints(rotPoint, (a) => a + 90);
  applyGeo();
  geoCommitted();
}
function flipGeo(h: boolean) {
  if (!previewCanvas) return;
  const g = state.geo;
  if (h) g.flipH = !g.flipH;
  else g.flipV = !g.flipV;
  g.angle = -g.angle;
  const fc = (c: Crop): Crop => (h ? { ...c, x: 1 - c.x - c.w } : { ...c, y: 1 - c.y - c.h });
  g.crop = fc(g.crop);
  if (cropping) cropping = fc(cropping);
  mapPoints((x, y) => (h ? [1 - x, y] : [x, 1 - y]), (a) => -a);
  applyGeo();
  geoCommitted();
}
function startCrop() {
  if (!previewCanvas || cropping) return;
  cropping = { ...state.geo.crop };
  // sol e desfoque ficam no lugar certo enquanto a foto aparece inteira
  const c = cropping;
  mapPoints((x, y) => [c.x + x * c.w, c.y + y * c.h], (a) => a);
  applyGeo();
  syncUI();
}
function endCrop(apply: boolean) {
  if (!cropping) return;
  const c = apply ? cropping : state.geo.crop;
  const old = state.geo.crop;
  if (apply) state.geo.crop = { ...cropping };
  cropping = null;
  void old;
  mapPoints((x, y) => [(x - c.x) / c.w, (y - c.y) / c.h], (a) => a);
  applyGeo();
  if (apply) geoCommitted();
  else syncUI();
}
function setRatio(id: string) {
  if (!previewCanvas) return;
  state.geo.ratio = id;
  if (!cropping) startCrop();
  const r = RATIOS.find((x) => x.id === id);
  if (r && r.r !== null) {
    const f = frameSize(state.geo, origW, origH);
    const want = r.r === 0 ? (state.geo.rot % 180 ? origH / origW : origW / origH) : r.r;
    cropping = fitRatio(want, f.w, f.h, cropping!);
  }
  syncUI();
}
function ratioValue(): number | null {
  const r = RATIOS.find((x) => x.id === state.geo.ratio);
  if (!r || r.r === null) return null;
  return r.r === 0 ? (state.geo.rot % 180 ? origH / origW : origW / origH) : r.r;
}

function fit() {
  if (!previewCanvas) return;
  const r = stage.getBoundingClientRect();
  const pad = isMobile() ? 12 : 40;
  const s = Math.min((r.width - pad * 2) / previewCanvas.width, (r.height - pad * 2) / previewCanvas.height);
  disp = { w: Math.max(1, Math.floor(previewCanvas.width * s)), h: Math.max(1, Math.floor(previewCanvas.height * s)) };
  frame.style.width = `${disp.w}px`;
  frame.style.height = `${disp.h}px`;
  overlay.setAttribute('viewBox', `0 0 ${disp.w} ${disp.h}`);
  drawOverlay();
}
new ResizeObserver(fit).observe(stage);

// ———————————————————————————————— Miniaturas dos filtros
let thumbBase: ImageData | null = null;
const thumbCanvases = new Map<string, HTMLCanvasElement>();
let thumbQueue: string[] = [];

function buildThumbBase() {
  if (!previewCanvas) return;
  const S = 120;
  const c = document.createElement('canvas');
  c.width = c.height = S;
  const x = c.getContext('2d', { willReadFrequently: true })!;
  const w = previewCanvas.width, h = previewCanvas.height;
  const side = Math.min(w, h);
  x.drawImage(previewCanvas, (w - side) / 2, (h - side) / 2, side, side, 0, 0, S, S);
  thumbBase = x.getImageData(0, 0, S, S);
  thumbQueue = [...thumbCanvases.keys()];
  pumpThumbs();
}

function pumpThumbs() {
  if (!thumbBase || !thumbQueue.length) return;
  const t0 = performance.now();
  while (thumbQueue.length && performance.now() - t0 < 12) {
    const id = thumbQueue.shift()!;
    renderThumb(id);
  }
  if (thumbQueue.length) requestAnimationFrame(pumpThumbs);
}

function renderThumb(id: string) {
  const c = thumbCanvases.get(id);
  if (!c || !thumbBase) return;
  c.width = c.height = thumbBase.width;
  const preset = presets.find((p) => p.id === id);
  const lut = getLut(preset ? preset.data.filter : id === 'none' ? null : id);
  const amt = preset ? preset.data.intensity / 100 : 1;
  const src = thumbBase.data;
  const out = new ImageData(thumbBase.width, thumbBase.height);
  const d = out.data;
  for (let i = 0; i < src.length; i += 4) {
    let r = src[i] / 255, g = src[i + 1] / 255, b = src[i + 2] / 255;
    if (lut) {
      const o = sampleLut(lut, r, g, b);
      r += (o[0] - r) * amt;
      g += (o[1] - g) * amt;
      b += (o[2] - b) * amt;
    }
    d[i] = r * 255;
    d[i + 1] = g * 255;
    d[i + 2] = b * 255;
    d[i + 3] = 255;
  }
  c.getContext('2d')!.putImageData(out, 0, 0);
}

// ———————————————————————————————— Favoritos (guardados no aparelho)
const favFilters = new Set<string>(load<string[]>('rizzo.favFilters', []));
const favSuns = new Set<string>(load<string[]>('rizzo.favSuns', []));
const HEART = '<svg viewBox="0 0 24 24" width="14" height="14"><path d="M12 20.5s-7.5-4.6-9.3-9.2C1.4 8 3.6 4.5 7.1 4.5c2 0 3.7 1.1 4.9 2.8 1.2-1.7 2.9-2.8 4.9-2.8 3.5 0 5.7 3.5 4.4 6.8-1.8 4.6-9.3 9.2-9.3 9.2z"/></svg>';
function favButton(on: boolean, name: string, toggle: () => void) {
  const f = document.createElement('span');
  f.className = 'fav' + (on ? ' is-on' : '');
  f.setAttribute('role', 'button');
  f.tabIndex = 0;
  f.setAttribute('aria-pressed', String(on));
  f.setAttribute('aria-label', on ? `Tirar ${name} dos favoritos` : `Favoritar ${name}`);
  f.innerHTML = HEART;
  const go = (e: Event) => {
    e.stopPropagation();
    e.preventDefault();
    toggle();
  };
  f.addEventListener('click', go);
  f.addEventListener('keydown', (e) => (e.key === 'Enter' || e.key === ' ') && go(e));
  return f;
}

// ———————————————————————————————— Painel: filtros
const groupsEl = $('groups');
const gridEl = $('filterGrid');
let activeGroup = 'Todos';

interface Tile {
  id: string;
  name: string;
  hint: string;
  group: string;
  kind: 'filter' | 'preset' | 'none';
}

function allTiles(): Tile[] {
  const t: Tile[] = [{ id: 'none', name: 'Original', hint: 'Sem filtro', group: '*', kind: 'none' }];
  FILTERS.forEach((f: FilterDef) => t.push({ id: f.id, name: f.name, hint: f.hint, group: f.group, kind: 'filter' }));
  customLuts.forEach((c) => t.push({ id: c.id, name: c.name, hint: 'LUT importada', group: 'Meus', kind: 'filter' }));
  presets.forEach((p) => t.push({ id: p.id, name: p.name, hint: 'Seu filtro salvo', group: 'Meus', kind: 'preset' }));
  return t;
}

function buildGroups() {
  if (activeGroup === 'Favoritos' && !favFilters.size) activeGroup = 'Todos';
  const gs = ['Todos', ...(favFilters.size ? ['Favoritos'] : []), ...GROUPS, ...(customLuts.length || presets.length ? ['Meus'] : [])];
  groupsEl.innerHTML = '';
  for (const g of gs) {
    const b = document.createElement('button');
    if (g === 'Favoritos') b.innerHTML = `<span class="fav-ico">${HEART}</span>Favoritos`;
    else b.textContent = g;
    b.classList.toggle('is-on', g === activeGroup);
    b.onclick = () => {
      activeGroup = g;
      buildGroups();
      buildGrid(true);
    };
    groupsEl.append(b);
  }
}

function buildGrid(animate = false) {
  gridEl.innerHTML = '';
  let tiles = allTiles().filter((t) =>
    activeGroup === 'Favoritos' ? favFilters.has(t.id) : activeGroup === 'Todos' || t.group === activeGroup || t.group === '*',
  );
  // favoritos aparecem primeiro
  tiles = [...tiles.filter((t) => t.kind === 'none'), ...tiles.filter((t) => t.kind !== 'none' && favFilters.has(t.id)), ...tiles.filter((t) => t.kind !== 'none' && !favFilters.has(t.id))];
  tiles.forEach((t, i) => {
    const b = document.createElement('button');
    b.className = 'filter';
    b.dataset.id = t.id;
    b.title = t.hint;
    if (animate) {
      b.classList.add('enter');
      b.style.animationDelay = `${Math.min(i, 12) * 18}ms`;
    }
    let c = thumbCanvases.get(t.id);
    if (!c) {
      c = document.createElement('canvas');
      thumbCanvases.set(t.id, c);
      thumbQueue.push(t.id);
    }
    const th = document.createElement('div');
    th.className = 'thumb';
    th.append(c);
    const name = document.createElement('span');
    name.className = 'name';
    name.textContent = t.name;
    b.append(th, name);
    if (t.kind !== 'none')
      th.append(
        favButton(favFilters.has(t.id), t.name, () => {
          if (favFilters.has(t.id)) favFilters.delete(t.id);
          else favFilters.add(t.id);
          save('rizzo.favFilters', [...favFilters]);
          buildGroups();
          buildGrid();
        }),
      );
    b.onclick = () => pickTile(t);
    if (t.kind === 'preset') {
      b.oncontextmenu = (e) => {
        e.preventDefault();
        if (confirm(`Apagar o filtro "${t.name}"?`)) {
          presets = presets.filter((p) => p.id !== t.id);
          save('rizzo.presets', presets);
          buildGroups();
          buildGrid();
        }
      };
    }
    gridEl.append(b);
  });
  markActiveTile();
  pumpThumbs();
}

function markActiveTile() {
  gridEl.querySelectorAll<HTMLElement>('.filter').forEach((el) => {
    el.classList.toggle('is-on', (state.filter ?? 'none') === el.dataset.id);
  });
}

function pickTile(t: Tile) {
  if (!previewCanvas) return;
  if (t.kind === 'preset') {
    const p = presets.find((x) => x.id === t.id)!;
    state.adjust = { ...DEFAULT_ADJUST, ...clone(p.data.adjust) };
    state.curves = clone(p.data.curves);
    state.filter = p.data.filter;
    state.intensity = p.data.intensity;
    renderer.setCurves(curveBytes(state.curves));
    renderer.setLut(getLut(state.filter));
    syncUI(true);
    toast(`Filtro "${p.name}" aplicado`);
  } else {
    const id = t.kind === 'none' ? null : t.id;
    if (state.filter === id) return;
    state.filter = id;
    renderer.setLut(getLut(id));
    markActiveTile();
  }
  commit();
  requestRender();
}

const intensity = slider({
  label: 'Intensidade do filtro',
  min: 0,
  max: 100,
  value: 100,
  def: 100,
  unit: '%',
  onInput: (v) => {
    state.intensity = v;
    requestRender();
  },
  onCommit: commit,
});
$('intensity').append(intensity.el);

$('savePreset').onclick = () => {
  if (!previewCanvas) return;
  const name = prompt('Nome do seu filtro:', `Meu filtro ${presets.length + 1}`)?.trim();
  if (!name) return;
  presets.push({
    id: `p_${Date.now().toString(36)}`,
    name,
    data: clone({ adjust: state.adjust, curves: state.curves, filter: state.filter, intensity: state.intensity }),
  });
  if (save('rizzo.presets', presets)) {
    activeGroup = 'Meus';
    buildGroups();
    buildGrid(true);
    toast('Filtro salvo em "Meus"');
  }
};

$('importLut').onclick = () => $('cubeFile').click();
$<HTMLInputElement>('cubeFile').onchange = async (e) => {
  const input = e.target as HTMLInputElement;
  const f = input.files?.[0];
  input.value = '';
  if (!f) return;
  try {
    const lut = parseCube(await f.text());
    const id = `cube_${Date.now().toString(36)}`;
    const entry: CustomLut = { id, name: f.name.replace(/\.cube$/i, ''), size: lut.size, data: Array.from(lut.data, (v) => Math.round(v * 1e4) / 1e4) };
    customLuts.push(entry);
    lutCache.set(id, lut);
    if (!save('rizzo.luts', customLuts)) customLuts.pop();
    activeGroup = 'Meus';
    buildGroups();
    buildGrid(true);
    pickTile({ id, name: entry.name, hint: '', group: 'Meus', kind: 'filter' });
    toast(`LUT "${entry.name}" importada`);
  } catch (err) {
    toast((err as Error).message);
  }
};

// ———————————————————————————————— Painel: ajustes
const sliders = new Map<AdjustKey, Slider>();
function adjustSlider(key: AdjustKey, label: string, parent: string, opts: Partial<{ min: number; track: string; format: (v: number) => string }> = {}) {
  const s = slider({
    label,
    min: opts.min ?? -100,
    max: 100,
    value: state.adjust[key],
    def: 0,
    track: opts.track,
    format: opts.format,
    onInput: (v) => {
      state.adjust[key] = v;
      requestRender();
    },
    onCommit: commit,
  });
  sliders.set(key, s);
  $(parent).append(s.el);
}
adjustSlider('exposure', 'Exposição', 'light', { format: (v) => `${v > 0 ? '+' : ''}${(v / 50).toFixed(2)} EV` });
adjustSlider('contrast', 'Contraste', 'light');
adjustSlider('highlights', 'Altas-luzes', 'light');
adjustSlider('shadows', 'Sombras', 'light');
adjustSlider('whites', 'Brancos', 'light');
adjustSlider('blacks', 'Pretos', 'light');
adjustSlider('temperature', 'Temperatura', 'color', {
  track: 'linear-gradient(90deg, oklch(0.62 0.13 250), oklch(0.5 0.01 80), oklch(0.8 0.14 85))',
});
adjustSlider('tint', 'Tonalidade', 'color', {
  track: 'linear-gradient(90deg, oklch(0.65 0.15 145), oklch(0.5 0.01 80), oklch(0.65 0.17 340))',
});
adjustSlider('vibrance', 'Vibração', 'color');
adjustSlider('saturation', 'Saturação', 'color');
adjustSlider('sharpen', 'Nitidez', 'effects', { min: 0 });
adjustSlider('fade', 'Esmaecer', 'effects', { min: 0 });
adjustSlider('vignette', 'Vinheta', 'effects');
adjustSlider('grain', 'Quantidade', 'grain', { min: 0 });
adjustSlider('grainSize', 'Tamanho do grão', 'grain', { min: 0 });
adjustSlider('grainRough', 'Aspereza', 'grain', { min: 0 });
adjustSlider('grainColor', 'Grão colorido', 'grain', { min: 0 });
const GRAIN_STYLES: { name: string; v: [number, number, number, number] }[] = [
  { name: 'Nenhum', v: [0, 30, 50, 0] },
  { name: 'Fino 100', v: [18, 12, 30, 0] },
  { name: 'Filme 400', v: [35, 35, 55, 15] },
  { name: 'Filme 800', v: [50, 50, 65, 25] },
  { name: 'Alta 3200', v: [72, 70, 85, 35] },
  { name: 'Polaroid', v: [28, 45, 25, 45] },
  { name: 'P&B forte', v: [65, 55, 90, 0] },
];
for (const g of GRAIN_STYLES) {
  const b = document.createElement('button');
  b.textContent = g.name;
  b.onclick = () => {
    if (!previewCanvas) return;
    [state.adjust.grain, state.adjust.grainSize, state.adjust.grainRough, state.adjust.grainColor] = g.v;
    syncUI(true);
    commit();
    requestRender();
  };
  $('grainStyles').append(b);
}

// Recorte e posição
const straight = slider({
  label: 'Endireitar',
  min: -45,
  max: 45,
  value: 0,
  def: 0,
  unit: '°',
  onInput: (v) => {
    if (!previewCanvas) return;
    state.geo.angle = v;
    applyGeo();
  },
  onCommit: () => previewCanvas && geoCommitted(),
});
$('straight').append(straight.el);
$('rotBtn').onclick = rotateGeo;
$('flipHBtn').onclick = () => flipGeo(true);
$('flipVBtn').onclick = () => flipGeo(false);
$('cropBtn').onclick = () => (cropping ? endCrop(true) : startCrop());
$('cropDone').onclick = () => endCrop(true);
$('cropCancel').onclick = () => endCrop(false);
for (const r of RATIOS) {
  const b = document.createElement('button');
  b.textContent = r.label;
  b.dataset.ratio = r.id;
  b.onclick = () => setRatio(r.id);
  $('ratioChips').append(b);
}

// Auto
const autoBox = $('autoBox');
autoBox.innerHTML = `
  <label class="switch-row" style="margin-top:0">
    <span><strong>Auto-ajuste</strong><small>Níveis e balanço de branco pelo histograma</small></span>
    <input type="checkbox" class="switch" id="autoSwitch" />
  </label>`;
const autoAmount = slider({
  label: 'Força do auto',
  min: 0,
  max: 100,
  value: 100,
  def: 100,
  unit: '%',
  onInput: (v) => {
    state.auto.amount = v;
    requestRender();
  },
  onCommit: commit,
});
autoBox.append(autoAmount.el);
function setAuto(on: boolean) {
  if (!previewCanvas || !autoStats) return;
  state.auto.on = on;
  state.auto.lo = autoStats.lo;
  state.auto.hi = autoStats.hi;
  syncUI();
  commit();
  requestRender();
  if (on) toast('Auto-ajuste aplicado');
}
$<HTMLInputElement>('autoSwitch').onchange = (e) => setAuto((e.target as HTMLInputElement).checked);
$('auto').onclick = () => setAuto(!state.auto.on);

// Curvas
const curves = curveEditor(
  () => state.curves,
  (c, isCommit) => {
    state.curves = c;
    renderer.setCurves(curveBytes(c));
    requestRender();
    if (isCommit) commit();
  },
);
$('curves').append(curves.el);

// ———————————————————————————————— Painel: desfoque
const blurSliders: Record<string, Slider> = {};
function blurSlider(key: 'amount' | 'radius' | 'feather' | 'angle', label: string, min: number, max: number, unit = '') {
  const s = slider({
    label,
    min,
    max,
    value: state.blur[key],
    def: defaultState().blur[key],
    unit,
    onInput: (v) => {
      state.blur[key] = v;
      setMaskTarget(0.85);
      drawOverlay();
      requestRender();
    },
    onCommit: () => {
      setMaskTarget(0);
      commit();
    },
  });
  blurSliders[key] = s;
  $('blurSliders').append(s.el);
}
blurSlider('amount', 'Intensidade do desfoque', 0, 100);
blurSlider('radius', 'Tamanho da área nítida', 0, 100);
blurSlider('feather', 'Suavidade da transição', 0, 100);
blurSlider('angle', 'Ângulo da faixa', -90, 90, '°');

const brushSizeSlider = slider({
  label: 'Tamanho do pincel',
  min: 10,
  max: 400,
  value: brushSize,
  def: 90,
  unit: ' px',
  onInput: (v) => {
    brushSize = v;
    sunBrushSlider?.set(v);
    drawOverlay();
  },
});
const brushHardSlider = slider({
  label: 'Dureza da borda',
  min: 0,
  max: 100,
  value: brushHard,
  def: 40,
  unit: '%',
  onInput: (v) => {
    brushHard = v;
    drawOverlay();
  },
});
$('brushSliders').append(brushSizeSlider.el, brushHardSlider.el);

const HINTS: Record<BlurShape, string> = {
  radial: 'Arraste o círculo na foto para posicionar o foco. A bolinha da borda muda o tamanho.',
  linear: 'Efeito miniatura (tilt-shift): uma faixa nítida com desfoque acima e abaixo. Gire pela bolinha.',
  all: 'Desfoca a foto inteira. Use "Manter nítido" e pinte por cima da pessoa ou do objeto.',
};

$<HTMLInputElement>('blurOn').onchange = (e) => {
  state.blur.enabled = (e.target as HTMLInputElement).checked;
  syncUI();
  commit();
  if (state.blur.enabled) {
    setMaskTarget(0.85);
    setTimeout(() => setMaskTarget(0), 650);
  }
  requestRender();
};
$<HTMLInputElement>('blurInvert').onchange = (e) => {
  state.blur.invert = (e.target as HTMLInputElement).checked;
  commit();
  requestRender();
};
$<HTMLInputElement>('showMask').onchange = (e) => {
  showMaskPinned = (e.target as HTMLInputElement).checked;
  setMaskTarget(showMaskPinned ? 1 : 0);
};
$('clearMask').onclick = () => {
  for (const c of [maskS, maskB]) c.getContext('2d')!.clearRect(0, 0, c.width, c.height);
  maskVer++;
  renderer.setMask(maskS, maskB);
  commit();
  requestRender();
  toast('Pincel limpo');
};

function setupSeg(el: HTMLElement, attr: string, onPick: (v: string) => void) {
  el.addEventListener('click', (e) => {
    const b = (e.target as HTMLElement).closest('button');
    if (!b || !el.contains(b)) return;
    onPick(b.getAttribute(attr)!);
  });
}
function paintSeg(el: HTMLElement, attr: string, value: string) {
  let on: HTMLElement | null = null;
  el.querySelectorAll<HTMLElement>('button').forEach((b) => {
    const is = b.getAttribute(attr) === value;
    b.classList.toggle('is-on', is);
    if (is) on = b;
  });
  const pill = el.querySelector('.seg-pill') as HTMLElement;
  if (on && pill) {
    const o = on as HTMLElement;
    pill.style.width = `${o.offsetWidth}px`;
    pill.style.transform = `translateX(${o.offsetLeft - 3}px)`;
  }
}

setupSeg($('shapeSeg'), 'data-shape', (v) => {
  state.blur.shape = v as BlurShape;
  tool = v === 'all' ? 'sharp' : 'move';
  syncUI();
  commit();
  setMaskTarget(0.85);
  setTimeout(() => setMaskTarget(0), 650);
  requestRender();
});
setupSeg($('toolSeg'), 'data-tool', (v) => {
  tool = v as typeof tool;
  syncUI();
});

// ———————————————————————————————— Painel: sol
const sunGrid = $('sunGrid');
function buildSunGrid() {
  sunGrid.innerHTML = '';
  const entries = Object.entries(SUN_PRESETS);
  const ordered = [...entries.filter(([id]) => favSuns.has(id)), ...entries.filter(([id]) => !favSuns.has(id))];
  for (const [id, p] of ordered) {
    const b = document.createElement('button');
    b.className = 'filter sun-tile';
    b.dataset.id = id;
    b.title = p.hint;
    const th = document.createElement('div');
    th.className = 'thumb';
    const c = document.createElement('canvas');
    if (thumbBase) {
      c.width = c.height = thumbBase.width;
      c.getContext('2d')!.putImageData(thumbBase, 0, 0);
    }
    const g = document.createElement('span');
    g.className = 'glow';
    const x = Math.round((p.x ?? 0.2) * 100), y = Math.round((p.y ?? 0.1) * 100);
    const w = p.warmth ?? 60, ro = p.rose ?? 0;
    const sz = 30 + (p.spread ?? 50) * 0.9;
    g.style.background = `radial-gradient(circle at ${x}% ${y}%, ${cssColor(w, ro, 0.95)} 0%, ${cssColor(w, ro, 0.45)} ${sz * 0.35}%, transparent ${sz}%)`;
    th.append(
      c,
      g,
      favButton(favSuns.has(id), p.name, () => {
        if (favSuns.has(id)) favSuns.delete(id);
        else favSuns.add(id);
        save('rizzo.favSuns', [...favSuns]);
        buildSunGrid();
      }),
    );
    const name = document.createElement('span');
    name.className = 'name';
    name.textContent = p.name;
    b.append(th, name);
    b.onclick = () => pickSun(id);
    sunGrid.append(b);
  }
  markSun();
}
function markSun() {
  sunGrid.querySelectorAll<HTMLElement>('.sun-tile').forEach((el) =>
    el.classList.toggle('is-on', sun().on && sun().preset === el.dataset.id),
  );
}
function pickSun(id: string) {
  if (!previewCanvas) return;
  if (sun().on && sun().preset === id) return;
  state.suns[state.sunSel] = { ...applyPreset(id), behind: sun().behind };
  syncUI(true);
  commit();
  requestRender();
}
const sunSliders: Partial<Record<keyof Sun, Slider>> = {};
function sunSlider(key: keyof Sun, label: string, parent: string, track?: string) {
  const s = slider({
    label,
    min: 0,
    max: 100,
    value: sun()[key] as number,
    def: 0,
    track,
    onInput: (v) => {
      (sun()[key] as number) = v;
      requestRender();
    },
    onCommit: commit,
  });
  sunSliders[key] = s;
  $(parent).append(s.el);
}
sunSlider('amount', 'Intensidade', 'sunMain');
sunSlider('warmth', 'Calor da luz', 'sunMain', `linear-gradient(90deg, ${cssColor(0, 0)}, ${cssColor(50, 0)}, ${cssColor(100, 0)})`);
sunSlider('rose', 'Tom rosado', 'sunMain');
sunSlider('spread', 'Tamanho da luz', 'sunMain');
sunSlider('glow', 'Brilho do sol', 'sunFx');
sunSlider('wash', 'Luz lateral', 'sunFx');
sunSlider('rim', 'Brilho nos contornos', 'sunFx');
sunSlider('shadow', 'Sombras quentes', 'sunFx');
sunSlider('rays', 'Raios de luz', 'sunFx');
sunSlider('haze', 'Névoa dourada', 'sunFx');
sunSlider('flare', 'Reflexo de lente', 'sunFx');
sunSlider('streak', 'Risco de cinema', 'sunFx');

// ——— Camadas de luz ———
const MAX_LAYERS = 4;
const SPOTS: [number, number][] = [[0.15, 0.12], [0.85, 0.15], [0.5, -0.05], [0.88, 0.85], [0.1, 0.8]];
function renderLayers() {
  const box = $('sunLayers');
  box.replaceChildren();
  state.suns.forEach((l, i) => {
    const chip = document.createElement('div');
    chip.className = 'layer-chip' + (i === state.sunSel ? ' is-sel' : '') + (l.on ? '' : ' is-off');
    const pick = document.createElement('button');
    pick.className = 'layer-pick';
    pick.type = 'button';
    const dot = document.createElement('span');
    dot.className = 'layer-dot';
    dot.style.background = cssColor(l.warmth, l.rose);
    pick.append(dot, document.createTextNode(`Luz ${i + 1}`));
    pick.title = l.preset && SUN_PRESETS[l.preset] ? SUN_PRESETS[l.preset].name : '';
    pick.onclick = () => selectLayer(i);
    const eye = document.createElement('button');
    eye.className = 'layer-icon';
    eye.type = 'button';
    eye.setAttribute('aria-label', l.on ? `Esconder luz ${i + 1}` : `Mostrar luz ${i + 1}`);
    eye.innerHTML = l.on
      ? '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12z"/><circle cx="12" cy="12" r="3"/></svg>'
      : '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M3 3l18 18M10.6 5.1A10 10 0 0 1 12 5c6.4 0 10 7 10 7a17 17 0 0 1-3.2 4M6.6 6.6C3.8 8.4 2 12 2 12s3.6 7 10 7a9.6 9.6 0 0 0 5.4-1.6"/></svg>';
    eye.onclick = () => {
      if (!previewCanvas) return;
      state.sunSel = i;
      if (!l.on && !l.preset) state.suns[i] = { ...applyPreset('hora_dourada'), x: l.x, y: l.y, behind: l.behind };
      state.suns[i].on = !l.on;
      syncUI(true);
      commit();
      requestRender();
    };
    chip.append(pick, eye);
    if (state.suns.length > 1) {
      const del = document.createElement('button');
      del.className = 'layer-icon';
      del.type = 'button';
      del.setAttribute('aria-label', `Remover luz ${i + 1}`);
      del.innerHTML = '<svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M6 6l12 12M18 6L6 18"/></svg>';
      del.onclick = () => {
        state.suns.splice(i, 1);
        state.sunSel = Math.min(state.sunSel >= i && state.sunSel > 0 ? state.sunSel - 1 : state.sunSel, state.suns.length - 1);
        syncUI(true);
        commit();
        requestRender();
      };
      chip.append(del);
    }
    box.append(chip);
  });
  if (state.suns.length < MAX_LAYERS) {
    const add = document.createElement('button');
    add.className = 'layer-add';
    add.type = 'button';
    add.textContent = '+ Adicionar luz';
    add.onclick = addLayer;
    box.append(add);
  }
}
function selectLayer(i: number) {
  if (i === state.sunSel) return;
  state.sunSel = i;
  syncUI(true);
}
function addLayer() {
  if (!previewCanvas || state.suns.length >= MAX_LAYERS) return;
  const used = state.suns.map((l) => [l.x, l.y]);
  const spot = SPOTS.find(([x, y]) => used.every(([ux, uy]) => Math.hypot(ux - x, uy - y) > 0.25)) ?? [0.5, 0.5];
  const base = applyPreset(state.suns.length % 2 ? 'contraluz' : 'brilho_suave');
  state.suns.push({ ...base, on: true, x: spot[0], y: spot[1], amount: Math.round(base.amount * 0.7), behind: sun().behind });
  state.sunSel = state.suns.length - 1;
  syncUI(true);
  commit();
  requestRender();
  toast(`Luz ${state.suns.length} adicionada. Arraste na foto para posicionar.`);
}

function setSunOn(on: boolean) {
  if (!previewCanvas) return;
  if (on && !sun().preset) state.suns[state.sunSel] = applyPreset('hora_dourada');
  sun().on = on;
  syncUI();
  commit();
  requestRender();
}
$<HTMLInputElement>('sunOn').onchange = (e) => setSunOn((e.target as HTMLInputElement).checked);
$('sunBtn').onclick = () => {
  if (!state.suns.some((l) => l.on)) setSunOn(true);
  setTab('sun');
};
$<HTMLInputElement>('sunBehind').onchange = (e) => {
  sun().behind = (e.target as HTMLInputElement).checked;
  if (sun().behind) sunTool = 'sharp';
  syncUI();
  requestAnimationFrame(() => paintSeg($('sunToolSeg'), 'data-tool', sunTool));
  commit();
  requestRender();
  if (sun().behind) toast('Agora pinte por cima das pessoas');
};
setupSeg($('sunToolSeg'), 'data-tool', (v) => {
  sunTool = v as typeof sunTool;
  syncUI();
});
const sunBrushSlider = slider({
  label: 'Tamanho do pincel',
  min: 10,
  max: 400,
  value: brushSize,
  def: 90,
  unit: ' px',
  onInput: (v) => {
    brushSize = v;
    brushSizeSlider.set(v);
    drawOverlay();
  },
});
$('sunBrush').append(sunBrushSlider.el);
$('clearPeople').onclick = () => {
  maskS.getContext('2d')!.clearRect(0, 0, maskS.width, maskS.height);
  maskVer++;
  renderer.setMask(maskS, maskB);
  commit();
  requestRender();
  toast('Pintura das pessoas apagada');
};
// Seleção inteligente sem IA: desenhe um retângulo em volta das pessoas
let selectFor: 'sun' | 'blur' | null = null;
let selRect: { x0: number; y0: number; x1: number; y1: number } | null = null;
document.querySelectorAll<HTMLButtonElement>('.detect-btn').forEach((btn) => {
  btn.onclick = () => {
    if (!previewCanvas) return;
    selectFor = btn.dataset.for as 'sun' | 'blur';
    if (selectFor === 'blur' && !state.blur.enabled) {
      state.blur.enabled = true;
      syncUI();
    }
    app.classList.add('is-selecting');
    drawOverlay();
    toast('Arraste um retângulo em volta das pessoas');
  };
});
function finishSelect(r: { x0: number; y0: number; x1: number; y1: number }) {
  const which = selectFor!;
  selectFor = null;
  selRect = null;
  app.classList.remove('is-selecting');
  const rect: [number, number, number, number] = [
    Math.max(0, Math.min(r.x0, r.x1) / disp.w),
    Math.max(0, Math.min(r.y0, r.y1) / disp.h),
    Math.min(1, Math.max(r.x0, r.x1) / disp.w),
    Math.min(1, Math.max(r.y0, r.y1) / disp.h),
  ];
  drawOverlay();
  if (rect[2] - rect[0] < 0.03 || rect[3] - rect[1] < 0.03) {
    toast('Retângulo muito pequeno, tente de novo');
    return;
  }
  toast('Separando as pessoas do fundo…');
  setTimeout(() => {
    const m = smartSelect(previewCanvas!, rect, maskS.width, maskS.height);
    const sc = maskS.getContext('2d')!;
    sc.globalCompositeOperation = 'source-over';
    sc.clearRect(0, 0, maskS.width, maskS.height);
    sc.drawImage(m, 0, 0);
    const bc = maskB.getContext('2d')!;
    bc.globalCompositeOperation = 'destination-out';
    bc.drawImage(m, 0, 0);
    bc.globalCompositeOperation = 'source-over';
    maskVer++;
    renderer.setMask(maskS, maskB);
    if (which === 'sun') {
      sun().behind = true;
      sunTool = 'sharp';
    } else {
      state.blur.enabled = true;
      state.blur.shape = 'all';
      tool = 'sharp';
    }
    syncUI();
    requestAnimationFrame(syncSegs);
    commit();
    setMaskTarget(0.9);
    setTimeout(() => setMaskTarget(0), 1200);
    toast('Pronto! Ajuste com o pincel se precisar.');
  }, 30);
}
document.querySelectorAll<HTMLButtonElement>('.auto-btn').forEach((btn) => {
  btn.onclick = async () => {
    if (!previewCanvas) return;
    const label = btn.textContent;
    btn.classList.add('is-busy');
    btn.textContent = detectorLoaded() ? 'Detectando…' : 'Preparando o detector (só na 1ª vez)…';
    try {
      const m = await detectPeople(previewCanvas, maskS.width, maskS.height);
      const sc = maskS.getContext('2d')!;
      sc.globalCompositeOperation = 'source-over';
      sc.clearRect(0, 0, maskS.width, maskS.height);
      sc.drawImage(m, 0, 0);
      const bc = maskB.getContext('2d')!;
      bc.globalCompositeOperation = 'destination-out';
      bc.drawImage(m, 0, 0);
      bc.globalCompositeOperation = 'source-over';
      maskVer++;
      renderer.setMask(maskS, maskB);
      if (btn.dataset.for === 'sun') {
        sun().behind = true;
        sunTool = 'move';
      } else {
        state.blur.enabled = true;
        state.blur.shape = 'all';
        tool = 'sharp';
      }
      syncUI();
      requestAnimationFrame(syncSegs);
      commit();
      setMaskTarget(0.9);
      setTimeout(() => setMaskTarget(0), 900);
      toast('Pessoas detectadas. Use o pincel para ajustar.');
    } catch (err) {
      console.error(err);
      toast('Não consegui carregar o detector. Use o pincel.');
    } finally {
      btn.classList.remove('is-busy');
      btn.textContent = label;
    }
  };
});
$('sunReset').onclick = () => {
  const cur = sun();
  if (!cur.preset) return;
  state.suns[state.sunSel] = { ...applyPreset(cur.preset), x: cur.x, y: cur.y, behind: cur.behind };
  syncUI(true);
  commit();
  requestRender();
};

// ———————————————————————————————— Sobreposição (alças e pincel)
const NS = 'http://www.w3.org/2000/svg';
let cursorPos: { x: number; y: number } | null = null;

function svg(tag: string, attrs: Record<string, string | number>) {
  const e = document.createElementNS(NS, tag);
  for (const k in attrs) e.setAttribute(k, String(attrs[k]));
  return e;
}

function geom() {
  const u = Math.min(disp.w, disp.h);
  const b = state.blur;
  return {
    u,
    cx: b.cx * disp.w,
    cy: b.cy * disp.h,
    r: (b.radius / 100) * 0.8 * u,
    f: ((b.feather / 100) * 0.6 + 0.01) * u,
    a: (b.angle * Math.PI) / 180,
  };
}

function drawOverlay() {
  overlay.innerHTML = '';
  if (!previewCanvas) return;
  if (cropping) {
    const c = cropping;
    const x = c.x * disp.w, y = c.y * disp.h, w = c.w * disp.w, h = c.h * disp.h;
    const g = svg('g', { class: 'crop-ui' });
    g.append(
      svg('path', { class: 'crop-shade', 'fill-rule': 'evenodd', d: `M0 0H${disp.w}V${disp.h}H0Z M${x} ${y}V${y + h}H${x + w}V${y}Z` }),
      svg('rect', { class: 'crop-rect', x, y, width: w, height: h, 'data-h': 'crop-move' }),
    );
    for (const k of [1, 2]) {
      g.append(svg('line', { class: 'crop-third', x1: x + (w * k) / 3, y1: y, x2: x + (w * k) / 3, y2: y + h }));
      g.append(svg('line', { class: 'crop-third', x1: x, y1: y + (h * k) / 3, x2: x + w, y2: y + (h * k) / 3 }));
    }
    for (const [id, cx, cy] of [['nw', x, y], ['ne', x + w, y], ['sw', x, y + h], ['se', x + w, y + h]] as const) {
      g.append(svg('circle', { class: 'crop-handle', 'data-h': `crop-${id}`, cx, cy, r: 9 }));
    }
    overlay.append(g);
    overlay.style.cursor = 'move';
    overlay.style.pointerEvents = 'auto';
    return;
  }
  const g = svg('g', { class: 'shapes' });
  const { cx, cy, r, f, a, u } = geom();
  const shape = state.blur.shape;
  if (shape === 'radial') {
    g.append(
      svg('circle', { class: 'ring-soft', cx, cy, r: r + f }),
      svg('circle', { class: 'ring', cx, cy, r: Math.max(1, r) }),
      svg('circle', { class: 'handle', 'data-h': 'center', cx, cy, r: 6 }),
      svg('circle', { class: 'handle', 'data-h': 'radius', cx: cx + Math.max(r, 8), cy, r: 6 }),
    );
  } else if (shape === 'linear') {
    const dx = Math.cos(a), dy = Math.sin(a);
    const nx = -Math.sin(a), ny = Math.cos(a);
    const L = Math.hypot(disp.w, disp.h);
    const line = (off: number, cls: string) =>
      svg('line', {
        class: cls,
        x1: cx + nx * off - dx * L,
        y1: cy + ny * off - dy * L,
        x2: cx + nx * off + dx * L,
        y2: cy + ny * off + dy * L,
      });
    g.append(line(r, 'ring'), line(-r, 'ring'), line(r + f, 'ring-soft'), line(-r - f, 'ring-soft'));
    g.append(
      svg('circle', { class: 'handle', 'data-h': 'center', cx, cy, r: 6 }),
      svg('circle', { class: 'handle', 'data-h': 'radius', cx: cx + nx * Math.max(r, 8), cy: cy + ny * Math.max(r, 8), r: 6 }),
      svg('circle', { class: 'handle', 'data-h': 'angle', cx: cx + dx * u * 0.32, cy: cy + dy * u * 0.32, r: 6 }),
    );
  }
  overlay.append(g);
  state.suns.forEach((l, li) => {
    if (!l.on) return;
    const sel = li === state.sunSel;
    if (!sel && tab !== 'sun') return;
    const sg = svg('g', { class: sel ? 'sun-ui' : 'sun-ui is-dim' });
    const sx = Math.min(disp.w - 14, Math.max(14, l.x * disp.w));
    const sy = Math.min(disp.h - 14, Math.max(14, l.y * disp.h));
    sg.append(svg('line', { class: 'sun-line', x1: sx, y1: sy, x2: disp.w / 2, y2: disp.h / 2 }));
    for (let i = 0; i < 8; i++) {
      const a = (i * Math.PI) / 4;
      sg.append(svg('line', { class: 'sun-ray', x1: sx + Math.cos(a) * 13, y1: sy + Math.sin(a) * 13, x2: sx + Math.cos(a) * 18, y2: sy + Math.sin(a) * 18 }));
    }
    sg.append(svg('circle', { class: 'sun-core', cx: sx, cy: sy, r: 8 }));
    if (state.suns.length > 1) {
      const t = svg('text', { class: 'sun-num', x: sx, y: sy + 30, 'text-anchor': 'middle' });
      t.textContent = String(li + 1);
      sg.append(t);
    }
    overlay.append(sg);
  });
  if (cursorPos && brushActive()) {
    const rr = brushSize / 2;
    overlay.append(
      svg('circle', { class: 'brush', cx: cursorPos.x, cy: cursorPos.y, r: rr }),
      svg('circle', { class: 'brush-in', cx: cursorPos.x, cy: cursorPos.y, r: rr * (brushHard / 100) }),
    );
  }
  const sunMode = tab === 'sun' && state.suns.some((l) => l.on);
  const blurMode = tab === 'blur' && state.blur.enabled;
  overlay.style.cursor = selectFor ? 'crosshair' : brushActive() ? 'none' : sunMode ? 'crosshair' : blurMode ? 'move' : 'default';
  overlay.style.pointerEvents = selectFor || sunMode || blurMode ? 'auto' : 'none';
  if (selRect) {
    overlay.append(
      svg('rect', {
        class: 'sel-rect',
        x: Math.min(selRect.x0, selRect.x1),
        y: Math.min(selRect.y0, selRect.y1),
        width: Math.abs(selRect.x1 - selRect.x0),
        height: Math.abs(selRect.y1 - selRect.y0),
      }),
    );
  }
}

function brushActive() {
  if (tab === 'blur') return state.blur.enabled && tool !== 'move';
  if (tab === 'sun') return sun().on && sun().behind && sunTool !== 'move';
  return false;
}

function localPos(e: PointerEvent) {
  const r = overlay.getBoundingClientRect();
  return { x: ((e.clientX - r.left) / r.width) * disp.w, y: ((e.clientY - r.top) / r.height) * disp.h };
}

function dab(x: number, y: number) {
  const s = maskS.width / disp.w;
  const rad = (brushSize / 2) * s;
  const px = x * s, py = y * s;
  const mode = tab === 'sun' ? sunTool : tool;
  if (mode === 'erase') {
    const ec = maskS.getContext('2d')!;
    ec.globalCompositeOperation = 'destination-out';
    const gr = ec.createRadialGradient(px, py, rad * (brushHard / 100) * 0.98, px, py, rad);
    gr.addColorStop(0, 'rgba(0,0,0,0.6)');
    gr.addColorStop(1, 'rgba(0,0,0,0)');
    ec.fillStyle = gr;
    ec.beginPath();
    ec.arc(px, py, rad, 0, Math.PI * 2);
    ec.fill();
    ec.globalCompositeOperation = 'source-over';
    maskDirty = true;
    return;
  }
  const paint = mode === 'sharp' ? maskS : maskB;
  const erase = mode === 'sharp' ? maskB : maskS;
  const mk = (ctx: CanvasRenderingContext2D) => {
    const gr = ctx.createRadialGradient(px, py, rad * (brushHard / 100) * 0.98, px, py, rad);
    gr.addColorStop(0, 'rgba(255,255,255,0.55)');
    gr.addColorStop(1, 'rgba(255,255,255,0)');
    ctx.fillStyle = gr;
    ctx.beginPath();
    ctx.arc(px, py, rad, 0, Math.PI * 2);
    ctx.fill();
  };
  const pc = paint.getContext('2d')!;
  pc.globalCompositeOperation = 'source-over';
  mk(pc);
  const ec = erase.getContext('2d')!;
  ec.globalCompositeOperation = 'destination-out';
  mk(ec);
  ec.globalCompositeOperation = 'source-over';
  maskDirty = true;
}

let maskUploadRaf = 0;
function flushMask() {
  if (maskUploadRaf) return;
  maskUploadRaf = requestAnimationFrame(() => {
    maskUploadRaf = 0;
    if (!maskDirty) return;
    maskDirty = false;
    renderer.setMask(maskS, maskB);
    requestRender();
  });
}

overlay.addEventListener('pointerdown', (e) => {
  if (e.button !== 0 || !previewCanvas) return;
  overlay.setPointerCapture(e.pointerId);
  const start = localPos(e);
  const handle = (e.target as Element).getAttribute?.('data-h');
  const g0 = geom();
  const b0 = { ...state.blur };

  if (cropping) {
    const c0 = { ...cropping };
    const f = frameSize(state.geo, origW, origH);
    const ratio = ratioValue(); // largura/altura em pixels
    const MIN = 0.06;
    const move = (ev: PointerEvent) => {
      const pt = localPos(ev);
      const nx = Math.min(1, Math.max(0, pt.x / disp.w)), ny = Math.min(1, Math.max(0, pt.y / disp.h));
      if (!handle || handle === 'crop-move') {
        const dx = (pt.x - start.x) / disp.w, dy = (pt.y - start.y) / disp.h;
        cropping = { ...c0, x: Math.min(1 - c0.w, Math.max(0, c0.x + dx)), y: Math.min(1 - c0.h, Math.max(0, c0.y + dy)) };
      } else {
        const corner = handle.slice(5);
        const ax = corner.includes('w') ? c0.x + c0.w : c0.x; // canto fixo
        const ay = corner.includes('n') ? c0.y + c0.h : c0.y;
        let w = Math.max(MIN, Math.abs(nx - ax));
        let h = Math.max(MIN, Math.abs(ny - ay));
        const maxW = corner.includes('w') ? ax : 1 - ax;
        const maxH = corner.includes('n') ? ay : 1 - ay;
        if (ratio) {
          // mantém a proporção: h (normalizado) = w * fw / (ratio * fh)
          const k = f.w / (ratio * f.h);
          if (w * k > h) h = w * k;
          else w = h / k;
          if (w > maxW) (w = maxW), (h = w * k);
          if (h > maxH) (h = maxH), (w = h / k);
        } else {
          w = Math.min(w, maxW);
          h = Math.min(h, maxH);
        }
        cropping = { x: corner.includes('w') ? ax - w : ax, y: corner.includes('n') ? ay - h : ay, w, h };
      }
      drawOverlay();
    };
    const up = () => {
      overlay.removeEventListener('pointermove', move);
      overlay.removeEventListener('pointerup', up);
      overlay.removeEventListener('pointercancel', up);
    };
    overlay.addEventListener('pointermove', move);
    overlay.addEventListener('pointerup', up);
    overlay.addEventListener('pointercancel', up);
    return;
  }

  if (selectFor) {
    selRect = { x0: start.x, y0: start.y, x1: start.x, y1: start.y };
    const move = (ev: PointerEvent) => {
      const pt = localPos(ev);
      selRect!.x1 = pt.x;
      selRect!.y1 = pt.y;
      drawOverlay();
    };
    const up = () => {
      overlay.removeEventListener('pointermove', move);
      overlay.removeEventListener('pointerup', up);
      overlay.removeEventListener('pointercancel', up);
      if (selRect) finishSelect(selRect);
    };
    overlay.addEventListener('pointermove', move);
    overlay.addEventListener('pointerup', up);
    overlay.addEventListener('pointercancel', up);
    return;
  }

  if (tab === 'sun' && sunTool === 'move') {
    // tocar perto de outra luz seleciona essa luz
    let best = -1;
    let bestD = 26;
    state.suns.forEach((l, i) => {
      if (!l.on) return;
      const sx = Math.min(disp.w - 14, Math.max(14, l.x * disp.w));
      const sy = Math.min(disp.h - 14, Math.max(14, l.y * disp.h));
      const d = Math.hypot(sx - start.x, sy - start.y);
      if (d < bestD) (best = i), (bestD = d);
    });
    if (best >= 0 && best !== state.sunSel) {
      state.sunSel = best;
      syncUI(true);
    }
    if (!sun().on) return;
    // toque/arraste define de onde vem o sol (pode ficar um pouco fora da foto)
    const place = (pt: { x: number; y: number }) => {
      sun().x = Math.min(1.25, Math.max(-0.25, pt.x / disp.w));
      sun().y = Math.min(1.25, Math.max(-0.25, pt.y / disp.h));
      drawOverlay();
      requestRender();
    };
    place(start);
    const move = (ev: PointerEvent) => place(localPos(ev));
    const up = () => {
      overlay.removeEventListener('pointermove', move);
      overlay.removeEventListener('pointerup', up);
      overlay.removeEventListener('pointercancel', up);
      commit();
    };
    overlay.addEventListener('pointermove', move);
    overlay.addEventListener('pointerup', up);
    overlay.addEventListener('pointercancel', up);
    return;
  }

  if (tab === 'blur' && tool === 'move') {
    setMaskTarget(0.85);
    const move = (ev: PointerEvent) => {
      const p = localPos(ev);
      if (handle === 'radius') {
        let d: number;
        if (state.blur.shape === 'linear') d = Math.abs((p.x - g0.cx) * -Math.sin(g0.a) + (p.y - g0.cy) * Math.cos(g0.a));
        else d = Math.hypot(p.x - g0.cx, p.y - g0.cy);
        state.blur.radius = Math.round(Math.min(100, Math.max(0, (d / (0.8 * g0.u)) * 100)));
        blurSliders.radius.set(state.blur.radius);
      } else if (handle === 'angle') {
        let ang = (Math.atan2(p.y - g0.cy, p.x - g0.cx) * 180) / Math.PI;
        if (ang > 90) ang -= 180;
        if (ang < -90) ang += 180;
        if (!ev.shiftKey) ang = Math.abs(ang) < 4 ? 0 : ang; // ímã no horizontal
        state.blur.angle = Math.round(ang);
        blurSliders.angle.set(state.blur.angle);
      } else {
        state.blur.cx = Math.min(1, Math.max(0, b0.cx + (p.x - start.x) / disp.w));
        state.blur.cy = Math.min(1, Math.max(0, b0.cy + (p.y - start.y) / disp.h));
      }
      drawOverlay();
      requestRender();
    };
    const up = () => {
      overlay.removeEventListener('pointermove', move);
      overlay.removeEventListener('pointerup', up);
      overlay.removeEventListener('pointercancel', up);
      setMaskTarget(0);
      commit();
    };
    overlay.addEventListener('pointermove', move);
    overlay.addEventListener('pointerup', up);
    overlay.addEventListener('pointercancel', up);
    return;
  }

  // Pincel
  setMaskTarget(0.7);
  let last = start;
  dab(start.x, start.y);
  flushMask();
  const move = (ev: PointerEvent) => {
    const p = localPos(ev);
    const dist = Math.hypot(p.x - last.x, p.y - last.y);
    const spacing = Math.max(1.5, brushSize * 0.12);
    const n = Math.floor(dist / spacing);
    for (let i = 1; i <= n; i++) {
      const t = (i * spacing) / dist;
      dab(last.x + (p.x - last.x) * t, last.y + (p.y - last.y) * t);
    }
    if (n) last = { x: last.x + ((p.x - last.x) * n * spacing) / dist, y: last.y + ((p.y - last.y) * n * spacing) / dist };
    flushMask();
  };
  const up = () => {
    overlay.removeEventListener('pointermove', move);
    overlay.removeEventListener('pointerup', up);
    overlay.removeEventListener('pointercancel', up);
    maskVer++;
    setMaskTarget(0);
    commit();
  };
  overlay.addEventListener('pointermove', move);
  overlay.addEventListener('pointerup', up);
  overlay.addEventListener('pointercancel', up);
});
overlay.addEventListener('pointermove', (e) => {
  cursorPos = localPos(e);
  if (brushActive()) drawOverlay();
});
overlay.addEventListener('pointerleave', () => {
  cursorPos = null;
  drawOverlay();
});

// ———————————————————————————————— Sincronizar UI com o estado
function syncUI(animate = false) {
  for (const [k, s] of sliders) s.set(state.adjust[k], animate);
  straight.set(state.geo.angle, animate);
  $('cropBody').hidden = !cropping;
  $('cropBtn').setAttribute('aria-pressed', String(!!cropping));
  $('ratioChips').querySelectorAll<HTMLElement>('button').forEach((b) => b.classList.toggle('is-on', b.dataset.ratio === state.geo.ratio));
  app.dataset.cropping = cropping ? 'on' : 'off';
  intensity.set(state.intensity, animate);
  autoAmount.set(state.auto.amount, animate);
  for (const k of ['amount', 'radius', 'feather', 'angle'] as const) blurSliders[k].set(state.blur[k], animate);
  $<HTMLInputElement>('autoSwitch').checked = state.auto.on;
  $('auto').setAttribute('aria-pressed', String(state.auto.on));
  $<HTMLInputElement>('blurOn').checked = state.blur.enabled;
  $<HTMLInputElement>('blurInvert').checked = state.blur.invert;
  app.dataset.blur = state.blur.enabled ? 'on' : 'off';
  paintSeg($('shapeSeg'), 'data-shape', state.blur.shape);
  paintSeg($('toolSeg'), 'data-tool', tool);
  $('shapeHint').textContent = HINTS[state.blur.shape];
  blurSliders.angle.el.style.display = state.blur.shape === 'linear' ? '' : 'none';
  const shaped = state.blur.shape !== 'all';
  blurSliders.radius.el.style.display = shaped ? '' : 'none';
  blurSliders.feather.el.style.display = shaped ? '' : 'none';
  ($('blurInvert').parentElement as HTMLElement).style.display = shaped ? '' : 'none';
  markActiveTile();
  for (const k in sunSliders) sunSliders[k as keyof Sun]!.set(sun()[k as keyof Sun] as number, animate);
  $<HTMLInputElement>('sunOn').checked = sun().on;
  $<HTMLInputElement>('sunBehind').checked = sun().behind;
  app.dataset.behind = sun().behind ? 'on' : 'off';
  paintSeg($('sunToolSeg'), 'data-tool', sunTool);
  const anyOn = state.suns.some((l) => l.on);
  $('sunBtn').setAttribute('aria-pressed', String(anyOn));
  app.dataset.sun = anyOn ? 'on' : 'off';
  app.dataset.sunsel = sun().on ? 'on' : 'off';
  renderLayers();
  markSun();
  curves.setCurves(state.curves);
  drawOverlay();
}

// ———————————————————————————————— Abas
const tabsEl = document.querySelector('.tabs') as HTMLElement;
function setTab(t: typeof tab) {
  if (t !== 'adjust' && cropping) endCrop(true);
  tab = t;
  app.dataset.tab = t;
  tabsEl.querySelectorAll<HTMLElement>('button').forEach((b) => {
    const on = b.dataset.tab === t;
    b.classList.toggle('is-on', on);
    b.setAttribute('aria-selected', String(on));
    if (on) {
      const ink = tabsEl.querySelector('.tabs-ink') as HTMLElement;
      const w = b.offsetWidth * 0.42;
      ink.style.width = `${w}px`;
      ink.style.transform = `translateX(${b.offsetLeft + (b.offsetWidth - w) / 2}px)`;
    }
  });
  document.querySelectorAll<HTMLElement>('.pane').forEach((p) => p.classList.toggle('is-on', p.dataset.pane === t));
  // as pílulas dos segmentados só medem certo quando visíveis
  requestAnimationFrame(() => syncSegs());
  drawOverlay();
}
function syncSegs() {
  paintSeg($('sunToolSeg'), 'data-tool', sunTool);
  paintSeg($('shapeSeg'), 'data-shape', state.blur.shape);
  paintSeg($('toolSeg'), 'data-tool', tool);
}
tabsEl.addEventListener('click', (e) => {
  const b = (e.target as HTMLElement).closest('button');
  if (b) setTab(b.dataset.tab as typeof tab);
});

// ———————————————————————————————— Barra superior
$('undo').onclick = () => {
  const s = history.undo();
  if (s) restore(s);
};
$('redo').onclick = () => {
  const s = history.redo();
  if (s) restore(s);
};
$('reset').onclick = () => {
  if (!previewCanvas) return;
  state = defaultState();
  cropping = null;
  for (const c of [maskS, maskB]) c.getContext('2d')!.clearRect(0, 0, c.width, c.height);
  applyGeo();
  buildThumbBase();
  buildSunGrid();
  maskVer++;
  renderer.setMask(maskS, maskB);
  renderer.setLut(null);
  renderer.setCurves(curveBytes(state.curves));
  syncUI(true);
  commit();
  requestRender();
  toast('Edições removidas (Ctrl+Z desfaz)');
};
function setCompare(on: boolean) {
  if (!previewCanvas || comparing === on) return;
  comparing = on;
  app.classList.toggle('is-comparing', on);
  requestRender();
}
const cmp = $('compare');
cmp.addEventListener('pointerdown', () => setCompare(true));
for (const ev of ['pointerup', 'pointerleave', 'pointercancel']) cmp.addEventListener(ev, () => setCompare(false));

const fileInput = $<HTMLInputElement>('file');
$('open2').onclick = () => fileInput.click();
$('open').onclick = () => (previewCanvas ? goHome() : fileInput.click());
fileInput.onchange = () => {
  const f = fileInput.files?.[0];
  fileInput.value = '';
  if (f) openFile(f);
};
$('sample').onclick = () => {
  const c = makeSample();
  fileName = 'exemplo';
  setImage(c, c.width, c.height);
  canvasBlob(c, 'image/jpeg', 0.92).then((b) => b && startRecent(b));
};

// Arrastar e soltar
let dragDepth = 0;
window.addEventListener('dragenter', (e) => {
  if (!e.dataTransfer?.types.includes('Files')) return;
  dragDepth++;
  app.classList.add('is-dropping');
});
window.addEventListener('dragleave', () => {
  dragDepth = Math.max(0, dragDepth - 1);
  if (!dragDepth) app.classList.remove('is-dropping');
});
window.addEventListener('dragover', (e) => e.preventDefault());
window.addEventListener('drop', (e) => {
  e.preventDefault();
  dragDepth = 0;
  app.classList.remove('is-dropping');
  const f = e.dataTransfer?.files?.[0];
  if (!f) return;
  if (/\.cube$/i.test(f.name)) {
    const dt = new DataTransfer();
    dt.items.add(f);
    const ci = $<HTMLInputElement>('cubeFile');
    ci.files = dt.files;
    ci.dispatchEvent(new Event('change'));
  } else openFile(f);
});

// ———————————————————————————————— Exportar
const pop = $('exportPop');
let fmt = 'image/jpeg';
let exportQ: 'small' | 'large' = 'large';
setupSeg($('fmtSeg'), 'data-fmt', (v) => {
  fmt = v;
  paintSeg($('fmtSeg'), 'data-fmt', v);
});
$('sizeSeg').addEventListener('click', (e) => {
  const b = (e.target as HTMLElement).closest('button');
  if (!b) return;
  exportQ = b.dataset.size as typeof exportQ;
  $('sizeSeg').querySelectorAll('button').forEach((x) => x.classList.toggle('is-on', x === b));
});

function openPop() {
  const r = $('export').getBoundingClientRect();
  pop.hidden = false;
  pop.classList.remove('is-closing');
  pop.style.top = `${r.bottom + 8}px`;
  pop.style.right = `${window.innerWidth - r.right}px`;
  requestAnimationFrame(() => {
    paintSeg($('fmtSeg'), 'data-fmt', fmt);
  });
}
function closePop() {
  if (pop.hidden) return;
  pop.classList.add('is-closing');
  setTimeout(() => {
    pop.hidden = true;
    pop.classList.remove('is-closing');
  }, 140);
}
$('export').onclick = (e) => {
  e.stopPropagation();
  if (pop.hidden) openPop();
  else closePop();
};
document.addEventListener('pointerdown', (e) => {
  if (!pop.hidden && !pop.contains(e.target as Node) && !(e.target as Element).closest('#export')) closePop();
});

$('doExport').onclick = async () => {
  if (!original) return;
  const btn = $<HTMLButtonElement>('doExport');
  btn.disabled = true;
  btn.textContent = 'Processando…';
  await new Promise((r) => setTimeout(r, 30));
  try {
    const c = document.createElement('canvas');
    const ex = new Renderer(c, true);
    // no celular a memória é menor: limita a 4096 px para não travar
    const lim = Math.min(ex.maxTextureSize, isMobile() ? 4096 : 8192, exportQ === 'small' ? 2048 : Infinity);
    if (cropping) endCrop(true);
    const out = outSize(state.geo, origW, origH);
    const s = Math.min(1, lim / Math.max(out.w, out.h));
    const w = Math.max(1, Math.round(out.w * s)), h = Math.max(1, Math.round(out.h * s));
    const src: TexImageSource = renderGeo(original, origW, origH, state.geo, w, h);
    ex.setImage(src, w, h);
    ex.setCurves(curveBytes(state.curves));
    ex.setLut(getLut(state.filter));
    ex.setMask(maskS, maskB);
    ex.render(state);
    const blob: Blob | null = await new Promise((r) => c.toBlob(r, fmt, exportQ === 'small' ? 0.82 : 0.97));
    const folderId = $<HTMLSelectElement>('folderSel').value;
    let thumb: Blob | null = null;
    if (folderId && folderId !== '__new') {
      const t = document.createElement('canvas');
      const k = 360 / Math.max(w, h);
      t.width = Math.max(1, Math.round(w * k));
      t.height = Math.max(1, Math.round(h * k));
      t.getContext('2d')!.drawImage(c, 0, 0, t.width, t.height);
      thumb = await new Promise((r) => t.toBlob(r, 'image/jpeg', 0.8));
    }
    ex.dispose();
    if (!blob) throw new Error('falha ao gerar o arquivo');
    const ext = fmt === 'image/png' ? 'png' : fmt === 'image/webp' ? 'webp' : 'jpg';
    const name = `${fileName}-rizzo.${ext}`;
    if (folderId === '__new') {
      toast('Digite o nome da nova pasta e toque em Criar');
      return;
    }
    if (folderId) {
      const f = folders.find((x) => x.id === folderId);
      await savePhoto(folderId, name, blob, thumb);
      closePop();
      toast(`Guardada na pasta "${f?.name ?? ''}"`);
      return;
    }
    // No celular: abre o menu de compartilhar, que tem "Salvar imagem" (vai para a galeria)
    if (isMobile() && navigator.canShare) {
      const file = new File([blob], name, { type: blob.type });
      if (navigator.canShare({ files: [file] })) {
        try {
          await navigator.share({ files: [file] });
          closePop();
          toast('Pronto! Escolha "Salvar imagem" para ir para a galeria');
          return;
        } catch (err) {
          if ((err as Error).name === 'AbortError') return;
        }
      }
    }
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = name;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 4000);
    closePop();
    toast(`Exportado: ${w}×${h} px`);
  } catch (err) {
    toast(`Erro ao exportar: ${(err as Error).message}`);
  } finally {
    btn.disabled = false;
    updateExportLabel();
  }
};

// ———————————————————————————————— Toast
let toastTimer = 0;
function toast(msg: string) {
  toastEl.textContent = msg;
  toastEl.classList.add('is-on');
  clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => toastEl.classList.remove('is-on'), 2200);
}

// ———————————————————————————————— Atalhos
window.addEventListener('keydown', (e) => {
  const t = e.target as HTMLElement;
  if (t.tagName === 'INPUT' && (t as HTMLInputElement).type !== 'checkbox') return;
  const mod = e.metaKey || e.ctrlKey;
  if (mod && e.key.toLowerCase() === 'z') {
    e.preventDefault();
    $(e.shiftKey ? 'redo' : 'undo').click();
  } else if (mod && e.key.toLowerCase() === 'y') {
    e.preventDefault();
    $('redo').click();
  } else if (mod && e.key.toLowerCase() === 'o') {
    e.preventDefault();
    fileInput.click();
  } else if (mod && (e.key.toLowerCase() === 's' || e.key.toLowerCase() === 'e')) {
    e.preventDefault();
    if (previewCanvas) openPop();
  } else if (mod) return;
  else if (e.key === '\\') setCompare(true);
  else if (e.key === 'Escape') {
    closePop();
    closeSheet();
  }
  else if (t.getAttribute('role') === 'slider') return;
  else if (e.key === '1') setTab('filters');
  else if (e.key === '2') setTab('adjust');
  else if (e.key === '3') setTab('sun');
  else if (e.key === '4') setTab('blur');
  else if (e.key.toLowerCase() === 's' && previewCanvas) $('sunBtn').click();
  else if (e.key.toLowerCase() === 'a' && previewCanvas) setAuto(!state.auto.on);
  else if (e.key === '[' || e.key === ']') {
    brushSize = Math.min(400, Math.max(10, brushSize + (e.key === ']' ? 10 : -10)));
    brushSizeSlider.set(brushSize);
    drawOverlay();
  }
});
window.addEventListener('keyup', (e) => {
  if (e.key === '\\') setCompare(false);
});

// ———————————————————————————————— Início
// App instalável e offline (só na versão publicada)
if (import.meta.env.PROD && 'serviceWorker' in navigator) {
  window.addEventListener('load', () => navigator.serviceWorker.register('./sw.js').catch(() => {}));
}
buildGroups();
buildGrid();
setTab('filters');
syncUI();
// usado pelos testes automatizados
(window as unknown as { rizzo: unknown }).rizzo = { get state() { return state; }, loadSample: () => $('sample').click() };
if (isMobile()) {
  const h = document.querySelector('.drop h1');
  if (h) h.textContent = 'Escolha uma foto';
}
