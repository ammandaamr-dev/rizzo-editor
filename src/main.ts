import './style.css';
import { setupGate } from './gate';
import { createFolder, deleteFolder, deletePhoto, fmtBytes, getPhoto, isGrayscale, listFolders, makeThumb, makeZip, photosIn, putPhoto, savePhoto, storageInfo, toBlackWhite, type Folder, type SavedPhoto } from './folders';
import { LAYOUTS, SLIDE_H, SLIDE_W, layoutCells, renderSlide, type CarItem, type Cell, type Layout } from './carousel';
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
import { isRaw, isPhotoFile, developRaw } from './raw';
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
      const tw = 720;
      const t = document.createElement('canvas');
      const k = Math.min(1, tw / Math.max(view.width, view.height));
      t.width = Math.max(1, Math.round(view.width * k));
      t.height = Math.max(1, Math.round(view.height * k));
      t.getContext('2d')!.drawImage(view, 0, 0, t.width, t.height);
      t.toBlob((b) => (lastThumb = b), 'image/jpeg', 0.85);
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
  if (!currentId && !folderCtx) return;
  thumbWanted = true;
  requestRender();
  clearTimeout(saveTimer);
  saveTimer = window.setTimeout(saveNow, 1200);
}
async function saveNow() {
  clearTimeout(saveTimer);
  saveTimer = 0;
  if (folderCtx) {
    const ctx = folderCtx;
    try {
      if (!savedMask || savedMask.ver !== maskVer) savedMask = { ver: maskVer, s: await canvasBlob(maskS), b: await canvasBlob(maskB) };
      const ph = await getPhoto(ctx.photoId);
      if (ph) await putPhoto({ ...ph, state: clone(state), maskS: savedMask.s, maskB: savedMask.b, thumbEdited: lastThumb ?? ph.thumbEdited ?? null });
    } catch (err) {
      console.warn('Não foi possível guardar a edição na pasta', err);
    }
    return;
  }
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
$<HTMLInputElement>('popNewName').onkeydown = (e) => {
  if (e.key === 'Enter') $('popNewOk').click();
};
$('newFolderMain').onclick = () => openStepName();
$('homeNew').onclick = () => openStepName();
$('homeNewOk').onclick = async () => {
  const f = await newFolderFrom($<HTMLInputElement>('homeNewName'), $('homeNewRow'));
  if (!f) return;
  renderFolders();
  await openFolder(f, 'orig');
  toast('Agora adicione as fotos da cliente');
};
$<HTMLInputElement>('homeNewName').onkeydown = (e) => {
  if (e.key === 'Enter') $('homeNewOk').click();
};

const folderUrls: string[] = [];
async function renderFolders() {
  await refreshFolders();
  folderUrls.splice(0).forEach((u) => URL.revokeObjectURL(u));
  const grid = $('folderGrid');
  grid.replaceChildren();
  if (!folders.length) {
    const p = document.createElement('p');
    p.className = 'hint folder-empty';
    p.textContent = 'Crie uma pasta para cada cliente e adicione todas as fotos dela de uma vez. Depois é só abrir a pasta e editar uma por uma.';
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

// ———— Pasta aberta: galeria (originais / prontas), seleção e carrossel
let sheetFolder: Folder | null = null;
let sheetTab: 'orig' | 'done' | 'car' = 'orig';
let sheetPhotos: SavedPhoto[] = [];
let selecting = false;
const selected = new Set<string>();
let folderCtx: { folderId: string; photoId: string } | null = null;
const syncCopyTop = () => ($('copyEditTop').hidden = !folderCtx);
const sheetUrls: string[] = [];
const isOrig = (p: SavedPhoto) => p.kind === 'original';
const blobUrl = (b: Blob) => {
  const u = URL.createObjectURL(b);
  sheetUrls.push(u);
  return u;
};
const plural = (n: number, one: string, many: string) => (n === 1 ? `1 ${one}` : `${n} ${many}`);

async function openFolder(f: Folder, tab?: typeof sheetTab) {
  if (sheetFolder?.id !== f.id) resetCarousel();
  sheetFolder = f;
  if (tab) sheetTab = tab;
  selecting = false;
  selected.clear();
  await loadSheet();
  const sh = $('folderSheet');
  if (sh.hidden) {
    sh.hidden = false;
    sh.classList.remove('is-closing');
  }
}
async function loadSheet() {
  if (!sheetFolder) return;
  sheetPhotos = await photosIn(sheetFolder.id);
  sheetUrls.splice(0).forEach((u) => URL.revokeObjectURL(u));
  $('sheetTitle').textContent = sheetFolder.name;
  const size = sheetPhotos.reduce((a, p) => a + p.blob.size, 0);
  const no = sheetPhotos.filter(isOrig).length;
  const nd = sheetPhotos.length - no;
  $('sheetInfo').textContent = `${plural(no, 'foto para editar', 'fotos para editar')} · ${plural(nd, 'pronta', 'prontas')} · ${fmtBytes(size)}`;
  renderSheetTab();
}
let syncBar = () => {};
/** Marca/desmarca as fotos sem redesenhar a galeria (assim a tela não pula no celular). */
function syncSelection() {
  document.querySelectorAll<HTMLElement>('#sheetGrid .gal-card').forEach((c) => c.classList.toggle('is-sel', selected.has(c.dataset.id ?? '')));
  syncBar();
}
function renderSheetTab() {
  const origs = sheetPhotos.filter(isOrig);
  const done = sheetPhotos.filter((p) => !isOrig(p));
  const edited = origs.filter((p) => p.editedAt).length;
  const tabs: [typeof sheetTab, string][] = [
    ['orig', `Para editar (${edited}/${origs.length})`],
    ['done', `Prontas (${done.length})`],
    ['car', 'Carrossel'],
  ];
  const tb = $('sheetTabs');
  tb.replaceChildren();
  for (const [id, label] of tabs) {
    const b = document.createElement('button');
    b.textContent = label;
    b.classList.toggle('is-on', id === sheetTab);
    b.onclick = () => {
      sheetTab = id;
      selecting = false;
      selected.clear();
      renderSheetTab();
    };
    tb.append(b);
  }
  $('paneGallery').hidden = sheetTab === 'car';
  $('paneCar').hidden = sheetTab !== 'car';
  if (sheetTab === 'car') {
    renderCarousel();
    return;
  }
  const list = sheetTab === 'orig' ? origs : done;
  // barra de ações (refeita sozinha ao marcar uma foto, sem redesenhar a galeria)
  const bar = $('galleryBar');
  const renderBar = () => {
  bar.replaceChildren();
  bar.classList.toggle('is-floating', selecting || !!pasteJob);

  const btn = (cls: string, label: string, fn: () => void, disabled = false) => {
    const b = document.createElement('button');
    b.className = cls;
    b.textContent = label;
    b.disabled = disabled;
    b.onclick = fn;
    bar.append(b);
    return b;
  };
  if (pasteJob) {
    // enquanto cola: barra de progresso e botão de parar
    const job = pasteJob;
    const box = document.createElement('div');
    box.className = 'paste-progress';
    box.innerHTML = `<div class="paste-row"><strong>Colando a edição: ${job.n} de ${job.total}</strong><span>Não feche esta tela</span></div><div class="paste-track"><i style="width:${Math.round(((job.n - 1) / job.total) * 100)}%"></i></div>`;
    bar.append(box);
    btn('link-btn', job.stop ? 'Parando…' : 'Parar', () => ((job.stop = true), syncBar()), job.stop);
    return;
  }
  if (selecting && sheetTab === 'orig') {
    const one = selected.size === 1 ? list.find((p) => selected.has(p.id)) : undefined;
    btn('ghost-btn', 'Copiar edição', () => {
      if (one) copyEdit(one);
      else toast(selected.size ? 'Para copiar, deixe marcada só 1 foto (a que já está editada)' : 'Marque a foto já editada para copiar a edição dela');
    });
    btn('primary-btn', `Colar edição (${selected.size})`, pasteEdit, !selected.size);
    btn('ghost-btn', `Salvar (${selected.size})`, exportSelected, !list.some((p) => selected.has(p.id) && p.state));
    const tip = document.createElement('p');
    tip.className = 'hint bar-hint';
    tip.textContent = editClip
      ? `Edição copiada de "${editClip.from}". Marque as fotos que vão receber e toque em "Colar edição".`
      : 'Marque 1 foto editada e toque em "Copiar edição". Depois marque as outras e toque em "Colar". "Salvar" manda as marcadas para Prontas.';
    bar.append(tip);
  }
  if (selecting) {
    btn('ghost-btn danger-text', `Excluir (${selected.size})`, deleteSelected, !selected.size);
    btn('ghost-btn', selected.size === list.length ? 'Desmarcar todas' : 'Marcar todas', () => {
      if (selected.size === list.length) selected.clear();
      else list.forEach((p) => selected.add(p.id));
      syncSelection();
    });
    btn('link-btn', 'Cancelar', () => {
      selecting = false;
      selected.clear();
      renderSheetTab();
    });
  } else if (sheetTab === 'orig') {
    btn('primary-btn', '+ Adicionar fotos', () => $<HTMLInputElement>('folderFiles').click());
    if (list.length) btn('ghost-btn', 'Selecionar · copiar', () => ((selecting = true), renderSheetTab()));
  } else {
    if (isMobile() && 'canShare' in navigator) btn('primary-btn', 'Salvar no celular', () => shareFiles(done), !done.length);
    btn('ghost-btn', 'Baixar tudo em ZIP', () => zipFiles(done, sheetFolder!.name), !done.length);
    if (list.length) btn('ghost-btn', 'Selecionar', () => ((selecting = true), renderSheetTab()));
  }
  };
  renderBar();
  syncBar = renderBar;
  // galeria
  const grid = $('sheetGrid');
  grid.replaceChildren();
  grid.classList.add('masonry');
  grid.classList.toggle('is-selecting', selecting);
  for (const ph of list) {
    const card = document.createElement('button');
    card.type = 'button';
    card.className = 'gal-card' + (selected.has(ph.id) ? ' is-sel' : '');
    card.dataset.id = ph.id;
    const img = document.createElement('img');
    const tb2 = isOrig(ph) ? (ph.thumbEdited ?? ph.thumb) : ph.thumb;
    img.src = blobUrl(tb2 ?? ph.blob);
    img.alt = ph.name;
    img.loading = 'lazy';
    // miniaturas antigas eram pequenas (360 px) e ficavam borradas no mosaico grande: refaz
    if (tb2 && tb2 === ph.thumb) img.onload = () => Math.max(img.naturalWidth, img.naturalHeight) < 600 && sharpenThumb(ph, img);
    card.append(img);
    if (isOrig(ph)) {
      const badge = document.createElement('span');
      badge.className = 'gal-badge' + (ph.editedAt ? ' is-done' : ph.state ? ' is-wip' : '');
      badge.textContent = ph.editedAt ? 'Editada' : ph.state ? 'Em edição' : 'A editar';
      card.append(badge);
    } else if (ph.bw) {
      const badge = document.createElement('span');
      badge.className = 'gal-badge';
      badge.textContent = 'P&B';
      card.append(badge);
    }
    if (selecting) {
      const chk = document.createElement('span');
      chk.className = 'gal-check';
      chk.innerHTML = '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12l5 5 9-10"/></svg>';
      card.append(chk);
    }
    card.setAttribute('aria-label', selecting ? `Marcar ${ph.name}` : isOrig(ph) ? `Editar ${ph.name}` : ph.name);
    card.onclick = () => {
      if (selecting) {
        if (selected.has(ph.id)) selected.delete(ph.id);
        else selected.add(ph.id);
        card.classList.toggle('is-sel', selected.has(ph.id));
        renderBar();
      } else if (isOrig(ph)) editOriginal(ph);
      else {
        selecting = true;
        selected.add(ph.id);
        renderSheetTab();
      }
    };
    grid.append(card);
  }
  const empty = $('sheetEmpty');
  empty.hidden = list.length > 0;
  empty.textContent =
    sheetTab === 'orig'
      ? 'Adicione aqui as fotos da cliente que vocês vão editar. Depois é só tocar em cada uma para editar.'
      : 'Ainda não tem fotos prontas. Ao exportar, escolha esta pasta em "Guardar em pasta".';
  renderCarModels();
}

// ———— Modelos de carrossel embaixo da galeria, já com as fotos da pasta
const miniImgs = new Map<string, ImageBitmap>();
let miniFolder = '';
let miniGen = 0;
async function renderCarModels() {
  const wrap = $('carModels');
  const row = $('carModelsRow');
  const gen = ++miniGen;
  const photos = carCandidatesFor('all').slice(0, 8);
  wrap.hidden = selecting || !photos.length;
  if (wrap.hidden) return;
  if (miniFolder !== sheetFolder?.id) {
    miniImgs.forEach((b) => b.close());
    miniImgs.clear();
    miniFolder = sheetFolder?.id ?? '';
  }
  $('carModelsInfo').textContent = sheetPhotos.some((p) => !isOrig(p)) ? 'Feito com as fotos prontas' : 'Prévia com as fotos originais';
  row.replaceChildren();
  const cards = LAYOUTS.map((l) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'car-model';
    const strip = document.createElement('div');
    strip.className = 'car-model-strip';
    const name = document.createElement('strong');
    name.textContent = l.label;
    const hint = document.createElement('small');
    hint.textContent = l.hint;
    b.append(strip, name, hint);
    b.onclick = () => {
      carLayout = l.id;
      sheetTab = 'car';
      selecting = false;
      selected.clear();
      renderSheetTab();
      autoPick();
      $('folderSheet').querySelector('.sheet-body')?.scrollTo({ top: 0 });
    };
    row.append(b);
    return { l, strip };
  });
  for (const p of photos) {
    if (miniImgs.has(p.id)) continue;
    try {
      miniImgs.set(p.id, await createImageBitmap(p.thumb ?? p.blob, { imageOrientation: 'from-image' } as ImageBitmapOptions));
    } catch {
      /* foto que não abre: pula */
    }
    if (gen !== miniGen) return;
  }
  const items = photos.filter((p) => miniImgs.has(p.id)).map((p) => ({ id: p.id, ox: 0, oy: 0 }));
  const S = 0.108;
  for (const { l, strip } of cards) {
    const lay = layoutCells(items, l.id, 0, (id) => {
      const im = miniImgs.get(id)!;
      return im.width / im.height;
    });
    for (let i = 0; i < Math.min(3, lay.slides); i++) {
      const c = renderSlide(i, lay.cells, miniImgs, '#ffffff', S * Math.min(2, window.devicePixelRatio || 1));
      c.style.width = `${SLIDE_W * S}px`;
      c.style.height = `${SLIDE_H * S}px`;
      strip.append(c);
    }
  }
}

const thumbJobs = new Set<string>();
async function sharpenThumb(ph: SavedPhoto, img: HTMLImageElement) {
  if (thumbJobs.has(ph.id)) return;
  thumbJobs.add(ph.id);
  const t = await makeThumb(ph.blob, 720);
  if (!t) return;
  ph.thumb = t;
  const cur = await getPhoto(ph.id);
  if (cur) await putPhoto({ ...cur, thumb: t });
  img.onload = null;
  img.src = blobUrl(t);
}

// ———— Copiar e colar edições entre as fotos da pasta (como no Lightroom)
interface EditClip {
  state: EditState;
  from: string;
}
let editClip: EditClip | null = load<EditClip | null>('rizzo.clip', null);
const needsPeople = (st: EditState) =>
  (st.blur?.enabled && st.blur.shape === 'all') || (st.suns ?? []).some((l) => l.on && l.behind) || !!st.adjust?.motionBg;

function copyEdit(ph: SavedPhoto) {
  if (!ph.state) {
    toast('Essa foto ainda não tem edição para copiar');
    return;
  }
  editClip = { state: clone(ph.state as EditState), from: ph.name };
  save('rizzo.clip', editClip);
  toast('Edição copiada! Agora selecione as outras fotos e toque em "Colar edição"');
  selected.clear();
  syncSelection();
}

/** Desenha uma foto com uma edição, fora da tela (para miniatura ou para salvar pronta). */
async function renderPhoto(bmp: ImageBitmap, st: EditState, mS: Blob | null | undefined, mB: Blob | null | undefined, maxSide: number, wm: boolean) {
  const out = outSize(st.geo, bmp.width, bmp.height);
  let k = Math.min(1, maxSide / Math.max(out.w, out.h));
  let w = 0,
    h = 0;
  for (let t = 0; t < 6; t++) {
    w = Math.max(1, Math.floor(out.w * k));
    h = Math.max(1, Math.floor(out.h * k));
    if (canvasFits(w, h)) break;
    k *= 0.85;
  }
  const glc = document.createElement('canvas');
  const ex = new Renderer(glc, true);
  ex.setImage(renderGeo(bmp, bmp.width, bmp.height, st.geo, w, h), w, h);
  ex.setCurves(curveBytes(st.curves));
  ex.setLut(getLut(st.filter));
  // máscaras (pessoas / pincel) no tamanho que o editor usa
  const ms = Math.min(1, 1024 / Math.max(out.w, out.h));
  const mw = Math.max(1, Math.round(out.w * ms)), mh = Math.max(1, Math.round(out.h * ms));
  const cs: HTMLCanvasElement[] = [];
  for (const b of [mS, mB]) {
    const c = document.createElement('canvas');
    c.width = mw;
    c.height = mh;
    if (b) c.getContext('2d')!.drawImage(await createImageBitmap(b), 0, 0, mw, mh);
    cs.push(c);
  }
  ex.setMask(cs[0], cs[1]);
  ex.render(st);
  const c = wm ? await withWatermark(glc) : glc;
  const copy = document.createElement('canvas');
  copy.width = c.width;
  copy.height = c.height;
  copy.getContext('2d')!.drawImage(c, 0, 0);
  ex.dispose();
  return copy;
}
const jpeg = (c: HTMLCanvasElement, q: number) => new Promise<Blob>((r, j) => c.toBlob((b) => (b ? r(b) : j(new Error('falha'))), 'image/jpeg', q));

let pasteJob: { n: number; total: number; stop: boolean } | null = null;
/** Abre a foto já num tamanho menor (rápido e leve); se o navegador não souber, abre inteira. */
async function decodeSmall(blob: Blob, side = 1600) {
  try {
    return await createImageBitmap(blob, { imageOrientation: 'from-image', resizeWidth: side, resizeQuality: 'high' } as ImageBitmapOptions);
  } catch {
    return createImageBitmap(blob, { imageOrientation: 'from-image' } as ImageBitmapOptions);
  }
}
async function pasteEdit() {
  if (!editClip) {
    toast('Primeiro copie uma edição: abra a foto editada e clique em "Copiar edição" lá em cima, ou marque só ela aqui e clique em "Copiar edição".');
    return;
  }
  if (!selected.size || !sheetFolder || pasteJob) return;
  const list = sheetPhotos.filter((p) => isOrig(p) && selected.has(p.id));
  const clip = editClip.state;
  const job = (pasteJob = { n: 0, total: list.length, stop: false });
  syncBar();
  let ok = 0;
  for (const ph of list) {
    if (job.stop) break;
    job.n++;
    syncBar();
    try {
      // para colar não precisa da foto inteira: a miniatura e a busca de pessoas usam uma cópia menor
      const bmp = await decodeSmall(ph.blob);
      const base = (ph.state as EditState | undefined) ?? defaultState();
      // cor, luz, desfoque e sol vêm da cópia; recorte/giro de cada foto continua o dela
      const st: EditState = { ...clone(clip), geo: clone(base.geo ?? DEFAULT_GEO) };
      st.adjust = { ...DEFAULT_ADJUST, ...st.adjust };
      let mS = ph.maskS ?? null;
      let mB = ph.maskB ?? null;
      if (needsPeople(st) && !mS) {
        // acha as pessoas desta foto (cada foto tem as pessoas num lugar)
        const out = outSize(st.geo, bmp.width, bmp.height);
        const k = Math.min(1, 2048 / Math.max(out.w, out.h));
        const work = renderGeo(bmp, bmp.width, bmp.height, st.geo, Math.round(out.w * k), Math.round(out.h * k));
        const ms = Math.min(1, 1024 / Math.max(out.w, out.h));
        const m = await detectPeople(work as HTMLCanvasElement, Math.max(1, Math.round(out.w * ms)), Math.max(1, Math.round(out.h * ms)));
        mS = await jpegOrPng(m);
        mB = null;
      }
      const th = await renderPhoto(bmp, st, mS, mB, 720, false);
      bmp.close();
      const thumbEdited = await jpeg(th, 0.85);
      th.width = th.height = 0;
      const upd = { ...ph, state: st, maskS: mS, maskB: mB, thumbEdited };
      await putPhoto(upd);
      Object.assign(ph, upd);
      ok++;
      // mostra na hora a foto já com a edição
      const card = document.querySelector<HTMLElement>(`#sheetGrid .gal-card[data-id="${ph.id}"]`);
      if (card) {
        const img = card.querySelector('img');
        if (img) img.src = blobUrl(thumbEdited);
        const badge = card.querySelector('.gal-badge');
        if (badge && !ph.editedAt) (badge.className = 'gal-badge is-wip'), (badge.textContent = 'Em edição');
        card.classList.remove('is-sel');
        selected.delete(ph.id);
      }
    } catch (err) {
      console.error(err);
      toast(`Não consegui colar em ${ph.name}`);
    }
  }
  pasteJob = null;
  toast(job.stop ? `Parei: ${plural(ok, 'foto recebeu', 'fotos receberam')} a edição` : `${plural(ok, 'foto recebeu', 'fotos receberam')} a edição`);
  selecting = false;
  selected.clear();
  await loadSheet();
}
// máscara precisa de transparência: PNG
const jpegOrPng = (c: HTMLCanvasElement) => new Promise<Blob>((r, j) => c.toBlob((b) => (b ? r(b) : j(new Error('falha'))), 'image/png'));

/** Salva as fotos selecionadas (já editadas) como prontas, em tamanho grande, de uma vez. */
async function exportSelected() {
  if (!sheetFolder) return;
  const list = sheetPhotos.filter((p) => isOrig(p) && selected.has(p.id) && p.state);
  if (!list.length) {
    toast('Selecione fotos que já tenham edição');
    return;
  }
  const fid = sheetFolder.id;
  let n = 0;
  for (const ph of list) {
    toast(`Salvando ${++n} de ${list.length} em tamanho grande…`);
    try {
      const bmp = await createImageBitmap(ph.blob, { imageOrientation: 'from-image' } as ImageBitmapOptions);
      const st = ph.state as EditState;
      const big = await renderPhoto(bmp, st, ph.maskS, ph.maskB, 1e9, wmBox.checked);
      bmp.close();
      const blob = await jpeg(big, 0.97);
      big.width = big.height = 0;
      const name = `${ph.name.replace(/\.[^.]+$/, '') || 'foto'}-rizzo.jpg`;
      await savePhoto(fid, name, blob, await makeThumb(blob, 720), { kind: 'edited', bw: st.adjust.saturation <= -100 || undefined });
      await putPhoto({ ...ph, editedAt: Date.now() });
    } catch (err) {
      console.error(err);
      toast(`Não consegui salvar ${ph.name}`);
    }
  }
  toast(`${plural(list.length, 'foto pronta', 'fotos prontas')} na aba "Prontas"`);
  selecting = false;
  selected.clear();
  await loadSheet();
  renderFolders();
}

async function deleteSelected() {
  if (!selected.size) return;
  if (!confirm(`Excluir ${plural(selected.size, 'foto', 'fotos')} desta pasta? Não dá para desfazer.`)) return;
  for (const id of selected) await deletePhoto(id);
  carItems = carItems.filter((c) => !selected.has(c.id));
  toast(`${plural(selected.size, 'foto excluída', 'fotos excluídas')}`);
  selecting = false;
  selected.clear();
  await loadSheet();
  renderFolders();
}

$('folderFiles').onchange = async () => {
  const input = $<HTMLInputElement>('folderFiles');
  const files = [...(input.files ?? [])].filter(isPhotoFile);
  input.value = '';
  if (!sheetFolder || !files.length) return;
  const f = sheetFolder;
  let n = 0;
  for (const file0 of files) {
    n++;
    toast(isRaw(file0) ? `Revelando RAW ${n} de ${files.length}…` : `Adicionando ${n} de ${files.length}…`);
    try {
      const file = isRaw(file0) ? await developRaw(file0, canvasFits) : file0;
      await savePhoto(f.id, file.name, file, await makeThumb(file), { kind: 'original' });
    } catch (err) {
      console.warn(err);
    }
  }
  toast(`${plural(files.length, 'foto adicionada', 'fotos adicionadas')} à pasta`);
  sheetTab = 'orig';
  await loadSheet();
  renderFolders();
};

async function editOriginal(ph: SavedPhoto) {
  let bmp: ImageBitmap;
  try {
    bmp = await createImageBitmap(ph.blob, { imageOrientation: 'from-image' } as ImageBitmapOptions);
  } catch {
    toast('Não consegui abrir essa foto (HEIC só abre no Safari)');
    return;
  }
  if (saveTimer || thumbWanted) await saveNow();
  closeSheet();
  fileName = ph.name.replace(/\.[^.]+$/, '') || 'foto';
  setImage(bmp, bmp.width, bmp.height);
  currentId = null;
  if (ph.state) {
    restore({ state: ph.state as EditState, mask: null });
    for (const [c, b] of [[maskS, ph.maskS], [maskB, ph.maskB]] as const) {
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
  }
  folderCtx = { folderId: ph.folderId, photoId: ph.id };
  syncCopyTop();
  savedMask = null;
  lastThumb = ph.thumbEdited ?? null;
  localStorage.setItem('rizzo.lastFolder', ph.folderId);
  fillFolderSelect();
  const origs = sheetPhotos.filter(isOrig);
  const idx = origs.findIndex((p) => p.id === ph.id);
  toast(`Foto ${idx + 1} de ${origs.length} da pasta "${sheetFolder?.name ?? ''}"`);
}

async function shareFiles(list: SavedPhoto[] | File[]) {
  const files = list.map((p) => (p instanceof File ? p : new File([p.blob], p.name, { type: p.blob.type })));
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
}
/** Um ZIP só com centenas de fotos fica grande demais (o navegador trava e o formato ZIP para em 4 GB):
 *  divide em partes de até ~500 MB e baixa uma depois da outra. */
const ZIP_PART = 500_000_000;
async function zipFiles(list: { name: string; blob: Blob; created: number }[], name: string) {
  const groups: (typeof list)[] = [];
  let cur: typeof list = [];
  let size = 0;
  for (const p of list) {
    if (cur.length && (size + p.blob.size > ZIP_PART || cur.length >= 300)) {
      groups.push(cur);
      cur = [];
      size = 0;
    }
    cur.push(p);
    size += p.blob.size;
  }
  if (cur.length) groups.push(cur);
  try {
    for (const [gi, g] of groups.entries()) {
      const tag = groups.length > 1 ? ` (parte ${gi + 1} de ${groups.length})` : '';
      const zip = await makeZip(
        g.map((p) => ({ name: p.name, blob: p.blob, date: p.created })),
        (i) => i % 10 === 0 && toast(`Montando o ZIP${tag}: foto ${i + 1} de ${g.length}…`),
      );
      download(zip, `${safeName(name)}${groups.length > 1 ? ` - parte ${gi + 1} de ${groups.length}` : ''}.zip`);
      // dá tempo do navegador começar a baixar antes da próxima parte
      if (gi < groups.length - 1) await new Promise((r) => setTimeout(r, 2500));
    }
    toast(
      groups.length > 1
        ? `Pronto: ${plural(list.length, 'foto', 'fotos')} em ${groups.length} arquivos ZIP. Se o navegador perguntar, permita vários downloads.`
        : `ZIP pronto: ${plural(list.length, 'foto', 'fotos')}`,
    );
  } catch (err) {
    toast(`Erro ao montar o ZIP: ${(err as Error).message}`);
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
  setTimeout(() => URL.revokeObjectURL(a.href), 600000);
}
$('sheetDelete').onclick = async () => {
  if (!sheetFolder) return;
  if (!confirm(`Apagar a pasta "${sheetFolder.name}" e todas as fotos dela? Não dá para desfazer.`)) return;
  await deleteFolder(sheetFolder.id);
  if (localStorage.getItem('rizzo.lastFolder') === sheetFolder.id) localStorage.removeItem('rizzo.lastFolder');
  if (folderCtx?.folderId === sheetFolder.id) (folderCtx = null), syncCopyTop();
  closeSheet();
  renderFolders();
  toast('Pasta apagada');
};

// ———— Carrossel
let carItems: CarItem[] = [];
let carLayout: Layout = 'respiro';
let carStyle: 'color' | 'bw' | 'all' = 'all';
let carMargin = false;
const carImgs = new Map<string, HTMLCanvasElement>();
let carCells: Cell[] = [];
let carSlides = 1;
const PREV = 0.26; // escala da prévia
function resetCarousel() {
  carItems = [];
  carImgs.clear();
}
async function carImage(ph: SavedPhoto) {
  let c = carImgs.get(ph.id);
  if (c) return c;
  const bmp = await createImageBitmap(ph.blob, { imageOrientation: 'from-image' } as ImageBitmapOptions);
  const k = Math.min(1, 2200 / Math.max(bmp.width, bmp.height));
  c = document.createElement('canvas');
  c.width = Math.round(bmp.width * k);
  c.height = Math.round(bmp.height * k);
  const x = c.getContext('2d')!;
  x.imageSmoothingQuality = 'high';
  x.drawImage(bmp, 0, 0, c.width, c.height);
  bmp.close();
  carImgs.set(ph.id, c);
  return c;
}
function carCandidates() {
  return carCandidatesFor(carStyle);
}
function carCandidatesFor(style: typeof carStyle) {
  let done = sheetPhotos.filter((p) => !isOrig(p));
  // pasta sem fotos prontas ainda: usa as originais para dar a ideia
  if (!done.length) done = sheetPhotos.filter(isOrig);
  if (style === 'bw') return done.filter((p) => p.bw);
  if (style === 'color') return done.filter((p) => !p.bw);
  return done;
}
async function ensureBwFlags() {
  // descobre quais prontas já são preto e branco (só uma vez por foto)
  for (const p of sheetPhotos) {
    if (isOrig(p) || p.bw !== undefined) continue;
    p.bw = await isGrayscale(p.thumb ?? p.blob);
    await putPhoto(p);
  }
}
async function makeBwVersions(limit = 10) {
  if (!sheetFolder) return;
  const color = sheetPhotos.filter((p) => !isOrig(p) && !p.bw).slice(0, limit);
  if (!color.length) {
    toast('Ainda não tem fotos prontas para transformar em P&B');
    return;
  }
  let n = 0;
  for (const p of color) {
    toast(`Criando preto e branco ${++n} de ${color.length}…`);
    const bw = await toBlackWhite(p.blob);
    const name = p.name.replace(/(\.[^.]+)$/, '-pb.jpg').replace(/\.(png|webp)-pb\.jpg$/, '-pb.jpg');
    await savePhoto(sheetFolder.id, name.endsWith('.jpg') ? name : `${name}-pb.jpg`, bw, await makeThumb(bw), { kind: 'edited', bw: true });
  }
  toast(`${plural(color.length, 'foto em P&B guardada', 'fotos em P&B guardadas')} na pasta`);
  await loadSheet();
  renderFolders();
}
async function autoPick() {
  await ensureBwFlags();
  if (carStyle === 'bw' && !carCandidates().length) {
    await makeBwVersions();
    sheetTab = 'car';
  }
  const list = carCandidates();
  if (!list.length) {
    toast('Não tem fotos prontas nessa pasta ainda');
    return;
  }
  const max = carLayout === 'pano' ? 10 : 20;
  carItems = list.slice(0, max).map((p) => ({ id: p.id, ox: 0, oy: 0 }));
  if (carStyle === 'all') {
    // misto: intercala cor e P&B
    const c = list.filter((p) => !p.bw),
      b = list.filter((p) => p.bw);
    const mix: SavedPhoto[] = [];
    for (let i = 0; mix.length < Math.min(max, list.length); i++) {
      if (c[i]) mix.push(c[i]);
      if (b[i] && mix.length < max) mix.push(b[i]);
      if (!c[i] && !b[i]) break;
    }
    carItems = mix.map((p) => ({ id: p.id, ox: 0, oy: 0 }));
  }
  // modelos que abrem em P&B: põe uma foto P&B na frente (cria se não tiver)
  if (LAYOUTS.find((l) => l.id === carLayout)?.bwFirst && carStyle !== 'color') {
    let bw = sheetPhotos.find((p) => !isOrig(p) && p.bw && carItems.some((c) => c.id === p.id)) ?? sheetPhotos.find((p) => !isOrig(p) && p.bw);
    if (!bw && carStyle === 'all') {
      await makeBwVersions(1);
      bw = sheetPhotos.find((p) => !isOrig(p) && p.bw);
    }
    if (bw) carItems = [{ id: bw.id, ox: 0, oy: 0 }, ...carItems.filter((c) => c.id !== bw!.id)].slice(0, max);
  }
  renderCarousel();
}
async function renderCarousel() {
  await ensureBwFlags();
  // controles
  const chips = (el: string, opts: [string, string][], cur: string, set: (v: string) => void) => {
    const box = $(el);
    box.replaceChildren();
    for (const [id, label] of opts) {
      const b = document.createElement('button');
      b.textContent = label;
      b.classList.toggle('is-on', id === cur);
      b.onclick = () => {
        set(id);
        renderCarousel();
      };
      box.append(b);
    }
  };
  chips('carStyle', [['all', 'Misto'], ['color', 'Colorido'], ['bw', 'Preto e branco']], carStyle, (v) => (carStyle = v as typeof carStyle));
  chips('carLayout', LAYOUTS.map((l) => [l.id, l.label] as [string, string]), carLayout, (v) => (carLayout = v as Layout));
  const def = LAYOUTS.find((l) => l.id === carLayout);
  $('carLayoutHint').textContent = def?.hint ?? '';
  $('carMarginRow').hidden = !['one', 'two', 'mix', 'pano'].includes(carLayout);
  $<HTMLInputElement>('carMargin').checked = carMargin;

  // escolher fotos
  const cand = carCandidates();
  const pick = $('carPick');
  pick.replaceChildren();
  $('carBwMake').hidden = !(carStyle === 'bw' && !cand.length);
  for (const ph of cand) {
    const idx = carItems.findIndex((c) => c.id === ph.id);
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'gal-card' + (idx >= 0 ? ' is-sel' : '');
    const img = document.createElement('img');
    img.src = blobUrl(ph.thumb ?? ph.blob);
    img.alt = ph.name;
    b.append(img);
    if (idx >= 0) {
      const n = document.createElement('span');
      n.className = 'gal-num';
      n.textContent = String(idx + 1);
      b.append(n);
    }
    b.onclick = () => {
      if (idx >= 0) carItems.splice(idx, 1);
      else if (carItems.length < 20) carItems.push({ id: ph.id, ox: 0, oy: 0 });
      renderCarousel();
    };
    pick.append(b);
  }
  $('carPickEmpty').hidden = cand.length > 0;

  // ordem
  const order = $('carOrder');
  order.replaceChildren();
  carItems.forEach((it, i) => {
    const ph = sheetPhotos.find((p) => p.id === it.id);
    if (!ph) return;
    const el = document.createElement('div');
    el.className = 'car-chip';
    const img = document.createElement('img');
    img.src = blobUrl(ph.thumb ?? ph.blob);
    img.alt = '';
    const left = document.createElement('button');
    left.className = 'car-move';
    left.setAttribute('aria-label', 'Mover para trás');
    left.textContent = '‹';
    left.disabled = i === 0;
    left.onclick = () => {
      [carItems[i - 1], carItems[i]] = [carItems[i], carItems[i - 1]];
      renderCarousel();
    };
    const right = document.createElement('button');
    right.className = 'car-move';
    right.setAttribute('aria-label', 'Mover para frente');
    right.textContent = '›';
    right.disabled = i === carItems.length - 1;
    right.onclick = () => {
      [carItems[i + 1], carItems[i]] = [carItems[i], carItems[i + 1]];
      renderCarousel();
    };
    const num = document.createElement('span');
    num.textContent = String(i + 1);
    el.append(left, img, num, right);
    order.append(el);
  });
  $('carOrderWrap').hidden = !carItems.length;
  $<HTMLButtonElement>('carShare').disabled = !carItems.length;
  $<HTMLButtonElement>('carZip').disabled = !carItems.length;
  $<HTMLButtonElement>('carSave').disabled = !carItems.length;
  $('carShare').hidden = !(isMobile() && 'canShare' in navigator);
  await drawCarPreview();
}
async function drawCarPreview() {
  const prev = $('carPreview');
  for (const it of carItems) {
    const ph = sheetPhotos.find((p) => p.id === it.id);
    if (ph) await carImage(ph);
  }
  const lay = layoutCells(carItems, carLayout, carMargin ? 36 : 0, (id) => {
    const im = carImgs.get(id);
    return im ? im.width / im.height : 0.8;
  });
  carCells = lay.cells;
  carSlides = carItems.length ? lay.slides : 0;
  prev.replaceChildren();
  $('carCount').textContent = carSlides ? plural(carSlides, 'slide', 'slides') : '';
  for (let i = 0; i < carSlides; i++) {
    const c = renderSlide(i, carCells, carImgs, '#ffffff', PREV * (window.devicePixelRatio || 1));
    c.className = 'car-slide';
    c.dataset.slide = String(i);
    c.style.width = `${SLIDE_W * PREV}px`;
    c.style.height = `${SLIDE_H * PREV}px`;
    c.addEventListener('pointerdown', (e) => carDrag(e, i, c));
    prev.append(c);
  }
}
function redrawSlides() {
  $('carPreview')
    .querySelectorAll<HTMLCanvasElement>('canvas')
    .forEach((c) => {
      const i = Number(c.dataset.slide);
      const n = renderSlide(i, carCells, carImgs, '#ffffff', PREV * (window.devicePixelRatio || 1));
      c.getContext('2d')!.drawImage(n, 0, 0);
    });
}
// arrastar dentro do slide reposiciona a foto
function carDrag(e: PointerEvent, slide: number, canvas: HTMLCanvasElement) {
  if (!$<HTMLInputElement>('carPos').checked) return;
  const r = canvas.getBoundingClientRect();
  const k = SLIDE_W / r.width;
  const px = slide * SLIDE_W + (e.clientX - r.left) * k;
  const py = (e.clientY - r.top) * k;
  const cell = carCells.find((c) => px >= c.x && px <= c.x + c.w && py >= c.y && py <= c.y + c.h);
  if (!cell) return;
  const img = carImgs.get(cell.item.id);
  if (!img) return;
  e.preventDefault();
  canvas.setPointerCapture(e.pointerId);
  const s = Math.max(cell.w / img.width, cell.h / img.height);
  const ex = img.width * s - cell.w,
    ey = img.height * s - cell.h;
  const o0 = { x: cell.item.ox, y: cell.item.oy };
  const x0 = e.clientX,
    y0 = e.clientY;
  let raf2 = 0;
  const move = (ev: PointerEvent) => {
    const dx = (ev.clientX - x0) * k,
      dy = (ev.clientY - y0) * k;
    if (ex > 1) cell.item.ox = Math.max(-1, Math.min(1, o0.x - (2 * dx) / ex));
    if (ey > 1) cell.item.oy = Math.max(-1, Math.min(1, o0.y - (2 * dy) / ey));
    if (!raf2) raf2 = requestAnimationFrame(() => ((raf2 = 0), redrawSlides()));
  };
  const up = () => {
    canvas.removeEventListener('pointermove', move);
    canvas.removeEventListener('pointerup', up);
    canvas.removeEventListener('pointercancel', up);
  };
  canvas.addEventListener('pointermove', move);
  canvas.addEventListener('pointerup', up);
  canvas.addEventListener('pointercancel', up);
}
async function carFiles(): Promise<File[]> {
  const files: File[] = [];
  const base = safeName(sheetFolder?.name ?? 'carrossel');
  for (let i = 0; i < carSlides; i++) {
    const c = renderSlide(i, carCells, carImgs, '#ffffff', 1);
    const b: Blob = await new Promise((r, j) => c.toBlob((x) => (x ? r(x) : j(new Error('falha'))), 'image/jpeg', 0.92));
    files.push(new File([b], `${base}-carrossel-${String(i + 1).padStart(2, '0')}.jpg`, { type: 'image/jpeg' }));
  }
  return files;
}
$('carAuto').onclick = autoPick;
$<HTMLInputElement>('carPos').onchange = (e) => $('carPreview').classList.toggle('is-pos', (e.target as HTMLInputElement).checked);
$('carBwMake').onclick = async () => {
  await makeBwVersions();
  sheetTab = 'car';
  renderSheetTab();
};
$<HTMLInputElement>('carMargin').onchange = (e) => {
  carMargin = (e.target as HTMLInputElement).checked;
  drawCarPreview();
};
$('carClear').onclick = () => {
  carItems = [];
  renderCarousel();
};
$('carShare').onclick = async () => shareFiles(await carFiles());
$('carZip').onclick = async () => {
  const files = await carFiles();
  await zipFiles(files.map((f) => ({ name: f.name, blob: f, created: Date.now() })), `${sheetFolder?.name ?? 'carrossel'}-carrossel`);
};
$('carSave').onclick = async () => {
  if (!sheetFolder) return;
  const files = await carFiles();
  const fid = sheetFolder.id;
  const tmp = await createFolder(`${sheetFolder.name} · carrossel`);
  for (const f of files) await savePhoto(tmp.id, f.name, f, await makeThumb(f), { kind: 'edited' });
  void fid;
  toast(`Carrossel guardado na pasta "${tmp.name}"`);
  renderFolders();
};
async function goHome() {
  if (saveTimer || thumbWanted) await saveNow();
  folderCtx = null;
  syncCopyTop();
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
  if (!isPhotoFile(file)) {
    toast('Esse arquivo não é uma imagem');
    return;
  }
  if (isRaw(file)) {
    toast('Revelando o RAW… (alguns segundos)');
    try {
      file = await developRaw(file, canvasFits);
    } catch (err) {
      console.error(err);
      toast('Não consegui revelar esse RAW');
      return;
    }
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
  folderCtx = null;
  syncCopyTop();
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
  // prévia nítida mesmo com zoom (antes era 2048 px)
  const max = Math.min(isMobile() ? 2560 : 3072, renderer.maxTextureSize);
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
  const pad = isMobile() ? 4 : 40;
  resetZoom();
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
    // filtros que trazem ajustes junto (ex.: Natal liga a vinheta): desfaz os do anterior e aplica os do novo
    const prev = FILTERS.find((f) => f.id === state.filter)?.adjust;
    const next = FILTERS.find((f) => f.id === id)?.adjust;
    if (prev) for (const k of Object.keys(prev) as AdjustKey[]) (state.adjust as unknown as Record<string, number>)[k] = DEFAULT_ADJUST[k];
    if (next) Object.assign(state.adjust, next);
    if (prev || next) syncUI(true);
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
function adjustSlider(key: AdjustKey, label: string, parent: string, opts: Partial<{ min: number; max: number; track: string; format: (v: number) => string }> = {}) {
  const s = slider({
    label,
    min: opts.min ?? -100,
    max: opts.max ?? 100,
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
adjustSlider('soften', 'Suavizar (blur)', 'softFx', { min: 0 });
adjustSlider('glow', 'Brilho difuso', 'softFx', { min: 0 });
adjustSlider('motion', 'Movimento', 'motionFx', { min: 0 });
adjustSlider('motionAngle', 'Direção do movimento', 'motionFx', { min: -90, max: 90, format: (v) => `${v}°` });
$<HTMLInputElement>('motionBg').onchange = (e) => {
  if (!previewCanvas) return;
  state.adjust.motionBg = (e.target as HTMLInputElement).checked ? 1 : 0;
  if (state.adjust.motionBg && !state.adjust.motion) state.adjust.motion = 45;
  syncUI(true);
  commit();
  requestRender();
};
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
function blurSlider(key: 'amount' | 'radius' | 'feather' | 'angle' | 'bokeh', label: string, min: number, max: number, unit = '') {
  const s = slider({
    label,
    min,
    max,
    value: state.blur[key] ?? 60,
    def: defaultState().blur[key] ?? 60,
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
blurSlider('bokeh', 'Bolinhas de luz (bokeh)', 0, 100);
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
      } else if (btn.dataset.for === 'motion') {
        state.adjust.motionBg = 1;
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
  $<HTMLInputElement>('motionBg').checked = !!state.adjust.motionBg;
  $('motionBgBody').hidden = !state.adjust.motionBg;
  $('cropBody').hidden = !cropping;
  $('cropBtn').setAttribute('aria-pressed', String(!!cropping));
  $('ratioChips').querySelectorAll<HTMLElement>('button').forEach((b) => b.classList.toggle('is-on', b.dataset.ratio === state.geo.ratio));
  app.dataset.cropping = cropping ? 'on' : 'off';
  intensity.set(state.intensity, animate);
  autoAmount.set(state.auto.amount, animate);
  for (const k of ['amount', 'radius', 'feather', 'angle', 'bokeh'] as const) blurSliders[k].set(state.blur[k] ?? 60, animate);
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
  if (!b) return;
  // no celular: tocar na aba aberta recolhe o painel; outra aba abre de novo
  if (isMobile() && b.dataset.tab === tab) setPanelMin(app.dataset.panel !== 'min');
  else {
    setPanelMin(false);
    setTab(b.dataset.tab as typeof tab);
  }
});
function setPanelMin(min: boolean) {
  app.dataset.panel = min ? 'min' : 'full';
  $('panelGrip').setAttribute('aria-expanded', String(!min));
  $('panelGrip').setAttribute('aria-label', min ? 'Abrir o painel' : 'Recolher o painel e ver a foto maior');
}
$('panelGrip').onclick = () => setPanelMin(app.dataset.panel !== 'min');

// Zoom com dois dedos (celular). Toque duplo volta ao tamanho normal.
let zoom = { z: 1, x: 0, y: 0 };
let pinching = false;
function applyZoom() {
  frame.style.transform = zoom.z === 1 ? '' : `translate(${zoom.x}px, ${zoom.y}px) scale(${zoom.z})`;
}
function resetZoom() {
  zoom = { z: 1, x: 0, y: 0 };
  applyZoom();
}
{
  let start: { d: number; cx: number; cy: number; z: number; x: number; y: number } | null = null;
  let lastTap = 0;
  const mid = (t: TouchList) => ({ cx: (t[0].clientX + t[1].clientX) / 2, cy: (t[0].clientY + t[1].clientY) / 2, d: Math.hypot(t[0].clientX - t[1].clientX, t[0].clientY - t[1].clientY) });
  stage.addEventListener(
    'touchstart',
    (e) => {
      if (e.touches.length === 2 && previewCanvas) {
        pinching = true;
        const m = mid(e.touches);
        start = { ...m, z: zoom.z, x: zoom.x, y: zoom.y };
        e.preventDefault();
      }
    },
    { passive: false },
  );
  stage.addEventListener(
    'touchmove',
    (e) => {
      if (!start || e.touches.length !== 2) return;
      e.preventDefault();
      const m = mid(e.touches);
      const z = Math.min(5, Math.max(1, (start.z * m.d) / start.d));
      // mantém o ponto entre os dedos parado e acompanha o arraste
      const r = stage.getBoundingClientRect();
      const ox = start.cx - (r.left + r.width / 2),
        oy = start.cy - (r.top + r.height / 2);
      const k = z / start.z;
      zoom.z = z;
      zoom.x = ox - (ox - start.x) * k + (m.cx - start.cx);
      zoom.y = oy - (oy - start.y) * k + (m.cy - start.cy);
      if (z === 1) zoom.x = zoom.y = 0;
      applyZoom();
    },
    { passive: false },
  );
  const end = (e: TouchEvent) => {
    if (start && e.touches.length < 2) {
      start = null;
      setTimeout(() => (pinching = false), 60);
      if (zoom.z < 1.05) resetZoom();
    }
    if (e.touches.length === 0 && e.changedTouches.length === 1 && zoom.z > 1) {
      const now = Date.now();
      if (now - lastTap < 300) resetZoom();
      lastTap = now;
    }
  };
  stage.addEventListener('touchend', end);
  stage.addEventListener('touchcancel', end);
  // enquanto pinça, o primeiro dedo não pinta nem move o sol
  for (const ev of ['pointermove', 'pointerdown'] as const)
    overlay.addEventListener(
      ev,
      (e) => {
        if (pinching) e.stopImmediatePropagation();
      },
      { capture: true },
    );
}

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
$('open2').onclick = () => $<HTMLInputElement>('pickFiles').click();
// Escolher fotos na tela inicial: primeiro cria a pasta, depois as outras opções
let pending: File[] = [];
const stepUrls: string[] = [];
let keep: boolean[] = [];
let stepGen = 0;
function stepCount() {
  const n = keep.filter(Boolean).length;
  const off = pending.length - n;
  $('stepInfo').textContent =
    (n === 1 ? '1 foto selecionada' : `${n} fotos selecionadas`) + (off ? ` · ${off === 1 ? '1 tirada' : `${off} tiradas`}` : '');
  const btn = $<HTMLButtonElement>('stepCreate');
  btn.disabled = !n;
  btn.textContent = n ? `Criar pasta com ${n === 1 ? '1 foto' : `${n} fotos`}` : 'Escolha pelo menos 1 foto';
  $('stepSkip').hidden = n !== 1;
}
$<HTMLInputElement>('pickFiles').onchange = async () => {
  const input = $<HTMLInputElement>('pickFiles');
  pending = [...(input.files ?? [])].filter(isPhotoFile);
  input.value = '';
  if (!pending.length) return;
  keep = pending.map(() => true);
  stepUrls.splice(0).forEach((u) => URL.revokeObjectURL(u));
  const box = $('stepThumbs');
  box.replaceChildren();
  const imgs: HTMLImageElement[] = [];
  pending.forEach((f, i) => {
    const card = document.createElement('button');
    card.type = 'button';
    card.className = 'gal-card is-sel';
    const img = document.createElement('img');
    img.alt = f.name;
    imgs.push(img);
    const chk = document.createElement('span');
    chk.className = 'gal-check';
    chk.innerHTML = '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12l5 5 9-10"/></svg>';
    card.append(img, chk);
    card.setAttribute('aria-pressed', 'true');
    card.setAttribute('aria-label', `Foto ${i + 1}`);
    card.onclick = () => {
      keep[i] = !keep[i];
      card.classList.toggle('is-sel', keep[i]);
      card.setAttribute('aria-pressed', String(keep[i]));
      stepCount();
    };
    box.append(card);
  });
  stepCount();
  if (stepFolderName) showStepPane('photos');
  else openStepName(true);
  // miniaturas leves, uma de cada vez (não pesa a memória do celular)
  const gen = ++stepGen;
  for (let i = 0; i < pending.length; i++) {
    if (isRaw(pending[i])) {
      // RAW: a miniatura aparece depois de revelar; aqui só a etiqueta
      imgs[i].closest('.gal-card')?.classList.add('is-raw');
      continue;
    }
    const t = await makeThumb(pending[i], 480);
    if (gen !== stepGen) return;
    const u = URL.createObjectURL(t ?? pending[i]);
    stepUrls.push(u);
    imgs[i].src = u;
  }
};
let stepFolderName = '';
function showStepPane(which: 'name' | 'photos') {
  const sh = $('stepSheet');
  sh.hidden = false;
  sh.classList.remove('is-closing');
  sh.classList.toggle('is-center', which === 'name');
  $('stepNamePane').hidden = which !== 'name';
  $('stepPhotosPane').hidden = which !== 'photos';
  $('stepFolderTitle').textContent = stepFolderName;
  if (which === 'name') setTimeout(() => $<HTMLInputElement>('stepName').focus(), 60);
}
// keepPhotos: as fotos já foram escolhidas (veio de "Escolher fotos")
function openStepName(keepPhotos = false) {
  if (!keepPhotos) {
    pending = [];
    keep = [];
    stepGen++;
  }
  stepFolderName = '';
  $<HTMLInputElement>('stepName').value = '';
  $('stepNameSub').textContent = keepPhotos
    ? `${plural(pending.length, 'foto escolhida', 'fotos escolhidas')}. Qual o nome da pasta?`
    : 'Qual o nome da pasta? Depois você escolhe as fotos.';
  $('stepNext').textContent = keepPhotos ? 'Continuar' : 'Continuar e escolher fotos';
  showStepPane('name');
}
$('stepNext').onclick = () => {
  const inp = $<HTMLInputElement>('stepName');
  const name = inp.value.trim();
  if (!name) {
    inp.focus();
    inp.classList.add('shake');
    setTimeout(() => inp.classList.remove('shake'), 400);
    return;
  }
  stepFolderName = name;
  inp.blur();
  if (pending.length) showStepPane('photos');
  else $<HTMLInputElement>('pickFiles').click();
};
$('stepRename').onclick = () => {
  $<HTMLInputElement>('stepName').value = stepFolderName;
  $('stepNameSub').textContent = 'Qual o nome da pasta?';
  $('stepNext').textContent = 'Continuar';
  showStepPane('name');
};
function closeStep() {
  stepFolderName = '';
  const sh = $('stepSheet');
  if (sh.hidden) return;
  sh.classList.add('is-closing');
  setTimeout(() => {
    sh.hidden = true;
    sh.classList.remove('is-closing');
  }, 180);
}
$('stepClose').onclick = () => {
  pending = [];
  stepGen++;
  closeStep();
};
$('stepSkip').onclick = () => {
  const f = pending.find((_, i) => keep[i]);
  pending = [];
  closeStep();
  if (f) openFile(f);
};
$('stepCreate').onclick = async () => {
  const name = stepFolderName;
  if (!name) {
    showStepPane('name');
    return;
  }
  const btn = $<HTMLButtonElement>('stepCreate');
  btn.disabled = true;
  const files = pending.filter((_, i) => keep[i]);
  if (!files.length) return;
  pending = [];
  stepGen++;
  try {
    const folder = await createFolder(name);
    localStorage.setItem('rizzo.lastFolder', folder.id);
    let n = 0;
    for (const file0 of files) {
      btn.textContent = isRaw(file0) ? `Revelando RAW ${++n} de ${files.length}…` : `Guardando ${++n} de ${files.length}…`;
      try {
        const file = isRaw(file0) ? await developRaw(file0, canvasFits) : file0;
        await savePhoto(folder.id, file.name, file, await makeThumb(file), { kind: 'original' });
      } catch (err) {
        console.warn(err);
        toast(`Não consegui abrir ${file0.name}`);
      }
    }
    closeStep();
    await refreshFolders();
    renderFolders();
    await openFolder(folder, 'orig');
    toast(`Pasta "${folder.name}" criada com ${files.length === 1 ? '1 foto' : `${files.length} fotos`}`);
  } catch (err) {
    toast(`Não consegui criar a pasta: ${(err as Error).message}`);
  } finally {
    btn.disabled = false;
    btn.textContent = 'Criar pasta';
  }
};
$<HTMLInputElement>('stepName').onkeydown = (e) => {
  if (e.key === 'Enter') $('stepNext').click();
};
$('copyEditTop').onclick = async () => {
  if (saveTimer) await saveNow();
  editClip = { state: clone(state), from: fileName };
  save('rizzo.clip', editClip);
  toast('Edição copiada! Volte para a pasta, marque as fotos e clique em "Colar edição"');
};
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
let exportQ: 'small' | 'large' | 'max' = 'large';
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

// Logo Rizzo (marca d'água) no cantinho de baixo, à direita — mesmo tamanho das fotos dela:
// largura ≈ 12,3% do lado menor, margem ≈ 4,8% à direita e 4,1% embaixo
const wmBox = $<HTMLInputElement>('wmOn');
wmBox.checked = localStorage.getItem('rizzo.wm') !== '0';
app.dataset.wm = wmBox.checked ? 'on' : 'off';
wmBox.onchange = () => {
  localStorage.setItem('rizzo.wm', wmBox.checked ? '1' : '0');
  app.dataset.wm = wmBox.checked ? 'on' : 'off';
};
let wmImg: Promise<HTMLImageElement> | null = null;
function loadWm() {
  wmImg ??= new Promise((res, rej) => {
    const im = new Image();
    im.onload = () => res(im);
    im.onerror = () => rej(new Error('logo não carregou'));
    im.src = `${import.meta.env.BASE_URL}brand/rizzo-marca.png`;
  });
  return wmImg;
}
/** O navegador consegue um canvas desse tamanho? (no iPhone antigo ele falha calado e sai em branco) */
function canvasFits(w: number, h: number) {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  try {
    const x = c.getContext('2d');
    if (!x) return false;
    x.fillStyle = '#f00';
    x.fillRect(w - 1, h - 1, 1, 1);
    return x.getImageData(w - 1, h - 1, 1, 1).data[0] === 255;
  } catch {
    return false;
  } finally {
    c.width = c.height = 0;
  }
}
async function withWatermark(src: HTMLCanvasElement): Promise<HTMLCanvasElement> {
  const logo = await loadWm();
  const out = document.createElement('canvas');
  out.width = src.width;
  out.height = src.height;
  const x = out.getContext('2d')!;
  x.drawImage(src, 0, 0);
  const side = Math.min(out.width, out.height);
  const lw = side * 0.123;
  const lh = (lw * logo.height) / logo.width;
  x.imageSmoothingQuality = 'high';
  x.drawImage(logo, out.width - side * 0.048 - lw, out.height - side * 0.041 - lh, lw, lh);
  return out;
}

$('doExport').onclick = async () => {
  if (!original) return;
  const btn = $<HTMLButtonElement>('doExport');
  btn.disabled = true;
  btn.textContent = 'Processando…';
  await new Promise((r) => setTimeout(r, 30));
  try {
    const glc = document.createElement('canvas');
    const ex = new Renderer(glc, true);
    if (cropping) endCrop(true);
    const out = outSize(state.geo, origW, origH);
    // Grande = tamanho original. Só reduz se o aparelho não aguentar:
    // lado máximo da placa de vídeo e o limite de canvas do navegador
    // (iPhone com iOS 17 ou antes: 16,7 MP; iOS 18 em diante: 67 MP — testa na hora).
    const side = exportQ === 'small' ? 2048 : ex.maxTextureSize;
    let s = Math.min(1, side / Math.max(out.w, out.h));
    let w = 0,
      h = 0;
    for (let tries = 0; tries < 6; tries++) {
      w = Math.max(1, Math.floor(out.w * s));
      h = Math.max(1, Math.floor(out.h * s));
      if (!canvasFits(w, h)) {
        s *= 0.85;
        continue;
      }
      const src: TexImageSource = renderGeo(original, origW, origH, state.geo, w, h);
      ex.setImage(src, w, h);
      // o navegador pode encolher o desenho sem avisar se faltar memória: confere e tenta menor
      if (ex.gl.drawingBufferWidth === w && ex.gl.drawingBufferHeight === h) break;
      s *= 0.8;
    }
    ex.setCurves(curveBytes(state.curves));
    ex.setLut(getLut(state.filter));
    ex.setMask(maskS, maskB);
    ex.render(state);
    const c = wmBox.checked ? await withWatermark(glc) : glc;
    // Máxima: JPG 100% (sem perda visível, arquivo grande); se escolher PNG, sai sem nenhuma compressão
    const q = exportQ === 'small' ? 0.9 : exportQ === 'max' ? 1 : 0.97;
    const blob: Blob | null = await new Promise((r) => c.toBlob(r, fmt, q));
    const folderId = $<HTMLSelectElement>('folderSel').value;
    let thumb: Blob | null = null;
    if (folderId && folderId !== '__new') {
      const t = document.createElement('canvas');
      const k = 720 / Math.max(w, h);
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
      await savePhoto(folderId, name, blob, thumb, { kind: 'edited', bw: state.adjust.saturation <= -100 || undefined });
      closePop();
      if (folderCtx && folderCtx.folderId === folderId) {
        const ph = await getPhoto(folderCtx.photoId);
        if (ph) await putPhoto({ ...ph, editedAt: Date.now() });
        if (f) await openFolder(f, 'orig');
        toast('Guardada! Escolha a próxima foto.');
      } else toast(`Guardada na pasta "${f?.name ?? ''}"`);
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

// ———————————————————————————————— Sem zoom da página (iPhone ignora user-scalable=no)
for (const ev of ['gesturestart', 'gesturechange'] as const) document.addEventListener(ev, (e) => e.preventDefault(), { passive: false });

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
    closeStep();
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
  if (h) h.textContent = 'Escolha as fotos';
}
