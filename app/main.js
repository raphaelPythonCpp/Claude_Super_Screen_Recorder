'use strict';
// Processus principal : fenêtres, appels des fenêtres (IPC), capture d'écran, enregistrements.
// L'interface est décrite dans ARCHITECTURE.md ; l'encodage est dans src/main/export.js.
const fs = require('node:fs');
const path = require('node:path');
const electron = require('electron');
const exporter = require('./src/main/export.js');
const { createStore } = require('./src/main/recordings.js');
const { fitBubble } = require('./src/main/fit.js');
const i18n = require('./src/common/i18n.js');

// electron.screen, .session et .desktopCapturer ne sont lus qu'une fois l'application prête.
const { app, BrowserWindow, dialog, globalShortcut, ipcMain, Menu, nativeTheme, shell } = electron;

const TITLE = 'Super Screen Recorder';
const MAX_PNG = 512 * 1024 * 1024;
const MAX_POINTS = 200000;
const DEFAULT_BRUSH = { color: '#ff3b30', width: 5, mode: 'pass' };
const THEMES = ['system', 'light', 'dark'];
const COMMANDS = ['stop', 'pause', 'mic', 'system', 'cam', 'restart', 'photo'];
const SHOW_BAR = 'Control+Shift+F9';
const EDGE = 80; // px : à moins de cette distance d'un bord, la barre s'oriente comme lui
// Fond des fenêtres avant l'affichage de la page, [clair, sombre] : pas d'éclair blanc en sombre.
const BACKGROUNDS = {
  main: ['#f3f3f3', '#202020'],
  editor: ['#f3f3f3', '#202020'],
  bar: ['#f9f9f9', '#2c2c2c'],
};
const VEIL = { // fenêtre transparente sans cadre couvrant un écran
  frame: false, transparent: true, backgroundColor: '#00000000', resizable: false, movable: false,
  minimizable: false, maximizable: false, fullscreenable: false, skipTaskbar: true, hasShadow: false,
  thickFrame: false, enableLargerThanScreen: true, alwaysOnTop: true,
};

const windows = new Map(); // id de webContents -> { kind, win, loaded, ... }
const exportsRunning = new Map(); // id de session -> { controller, part }
const savedPaths = new Set(); // seuls fichiers que showInFolder accepte
let store = null;
let mainWindow = null;
let selection = null; // { resolve, windows, restoreMain }
let draw = null; // { region, brush, overlay }
let recording = null; // barre d'enregistrement : { region, state, orientation, bar, cam, ... }
let pendingCapture = null; // { owner, source, systemAudio }

// ---------- fenêtres ----------

const background = (kind) => BACKGROUNDS[kind][nativeTheme.shouldUseDarkColors ? 1 : 0];

function createWindow(kind, options, page) {
  const win = new BrowserWindow({
    title: TITLE,
    show: false,
    ...(BACKGROUNDS[kind] && { backgroundColor: background(kind) }),
    ...options,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      // la langue enregistrée (ici ou par l'installateur), lue par les pages dès leur ouverture
      additionalArguments: [`--ssr-lang=${savedLanguage() || ''}`],
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: false,
      // la fenêtre principale enregistre même réduite ou masquée
      backgroundThrottling: kind !== 'main',
    },
  });
  const key = win.webContents.id;
  const info = { kind, win };
  windows.set(key, info);
  win.on('closed', () => windows.delete(key));
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', (event) => event.preventDefault());
  info.loaded = win.loadFile(path.join(__dirname, 'src', page));
  info.loaded.catch((error) => console.error(`${page} : ${error.message}`));
  return info;
}

const alive = (win) => Boolean(win) && !win.isDestroyed();

function createMainWindow() {
  const area = electron.screen.getPrimaryDisplay().workAreaSize;
  // tailles du contenu (la barre de titre s'ajoute) ; il n'y a pas de barre de menu
  const height = Math.min(590, area.height - 40);
  const info = createWindow('main', {
    width: Math.min(860, area.width),
    height,
    minWidth: Math.min(760, area.width),
    minHeight: Math.min(480, height),
    useContentSize: true,
  }, 'ui/index.html');
  mainWindow = info.win;
  mainWindow.setContentProtection(true); // absente des captures et des vidéos
  mainWindow.once('ready-to-show', () => mainWindow.show());
  mainWindow.on('close', confirmClose);
  info.win.webContents.on('render-process-gone', (_event, details) => {
    // hors de l'événement : recharger pendant celui-ci n'est pas sûr
    if (details.reason !== 'clean-exit') setImmediate(() => recoverMain(info.win));
  });
  mainWindow.on('closed', () => {
    mainWindow = null;
    release();
  });
}

function confirmClose(event) {
  const exporting = [...exportsRunning.values()].some((running) => running.part);
  const unsaved = store.unsaved(); // faux si le fichier brut a déjà été enregistré
  if (!unsaved && !exporting) return;
  const choice = dialog.showMessageBoxSync(mainWindow, localised({
    type: 'warning',
    title: TITLE,
    message: exporting ? 'Un export est en cours.' : "Une vidéo n'est pas encore enregistrée.",
    detail: unsaved ? 'Quitter maintenant la supprime définitivement.' : 'Quitter maintenant l’interrompt.',
    buttons: [exporting ? "Continuer l'export" : 'Revenir', unsaved ? 'Quitter et supprimer la vidéo' : 'Quitter'],
    defaultId: 0,
    cancelId: 0,
    noLink: true,
  }));
  if (choice !== 1) event.preventDefault();
}

let lastCrash = 0;

// La page principale a planté : elle est rechargée, et la vidéo qu'elle avait en cours (déjà sur
// le disque) est proposée en fichier brut. Elle n'est supprimée que sur demande.
async function recoverMain(win) {
  if (!alive(win)) return;
  closeSelection(null);
  closeBar();
  showMain();
  pendingCapture = null;
  const again = Date.now() - lastCrash < 10000; // pas de rechargement en boucle
  lastCrash = Date.now();
  if (!again) win.webContents.reload();
  // un export en cours continue dans le processus principal ; s'il n'aboutit pas, recExport reprend la main
  for (const session of store.all()) if (exportsRunning.has(session.id)) session.orphan = true;
  for (const session of store.all().filter((s) => !exportsRunning.has(s.id) && !s.rawSaved)) {
    await store.flush(session.id);
    if (session.bytes.screen > 0) await offerOrphan(win, session);
  }
}

// Vidéo que la page ne peut plus reprendre : fichier brut, ou suppression demandée.
async function offerOrphan(win, session) {
  while (alive(win)) {
    const { response } = await dialog.showMessageBox(win, localised({
      type: 'warning',
      title: TITLE,
      message: 'L’application a rencontré un problème. La vidéo en cours est conservée.',
      detail: 'Vous pouvez l’enregistrer en fichier brut (.webm) : tout l’écran, sans recadrage ni vitesse.',
      buttons: ['Enregistrer le fichier brut…', 'Supprimer la vidéo'],
      defaultId: 0,
      cancelId: 0,
      noLink: true,
    }));
    if (response === 1 || await saveRaw(win, session)) {
      await store.remove(session.id);
      return;
    }
  }
}

// Arrête tout et supprime les temporaires (fermeture de la fenêtre principale ou de l'application).
function release() {
  closeSelection(null);
  closeBar();
  pendingCapture = null;
  for (const running of exportsRunning.values()) {
    running.controller.abort();
    if (running.part) {
      // recursive : sans lui, Node ignore les nouveaux essais (ffmpeg tient encore le fichier un instant)
      try {
        fs.rmSync(running.part, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
      } catch { /* occupé */ }
    }
  }
  store?.removeAllSync();
}

// ---------- thème ----------

// Toutes les fenêtres suivent par « prefers-color-scheme ». Le choix est aussi gardé ici pour être
// appliqué avant la création de la première fenêtre.
const themeFile = () => path.join(app.getPath('userData'), 'theme');

function setTheme(theme) {
  if (!THEMES.includes(theme)) throw new Error('Thème inconnu');
  nativeTheme.themeSource = theme;
  try { fs.writeFileSync(themeFile(), theme); } catch (error) { console.error(error.message); }
}

function loadTheme() {
  let theme = null;
  try { theme = fs.readFileSync(themeFile(), 'utf8'); } catch { /* pas encore choisi : auto */ }
  if (THEMES.includes(theme)) nativeTheme.themeSource = theme;
}

// Langue des boîtes de dialogue et des noms de fichiers : celle choisie dans la fenêtre, sinon celle du système.
const languageFile = () => path.join(app.getPath('userData'), 'language');
let language = 'fr';
const tr = (text) => i18n.translate(text, language);

// Options d'une boîte de dialogue, traduites.
function localised(options) {
  const out = { ...options, message: tr(options.message) };
  if (options.detail) out.detail = tr(options.detail);
  if (options.buttons) out.buttons = options.buttons.map(tr);
  return out;
}

function savedLanguage() {
  try { return fs.readFileSync(languageFile(), 'utf8'); } catch { return null; /* pas encore choisie : système */ }
}

function loadLanguage() {
  const saved = savedLanguage();
  language = i18n.pick(saved, app.getPreferredSystemLanguages()[0] || app.getLocale());
}

function setLanguage(next) {
  if (!i18n.LANGS.includes(next)) throw new Error('Valeur invalide');
  language = next;
  try { fs.writeFileSync(languageFile(), next); } catch (error) { console.error(error.message); }
}

function paintBackgrounds() {
  for (const { kind, win } of windows.values()) {
    if (BACKGROUNDS[kind] && alive(win)) win.setBackgroundColor(background(kind));
  }
}

// ---------- écrans ----------

function listDisplays() {
  const primary = electron.screen.getPrimaryDisplay().id;
  return electron.screen.getAllDisplays().map((display, index) => ({
    id: String(display.id),
    label: display.label ? `Écran ${index + 1} (${display.label})` : `Écran ${index + 1}`,
    bounds: { ...display.bounds },
    scaleFactor: display.scaleFactor,
    primary: display.id === primary,
  }));
}

function findDisplay(id) {
  const display = electron.screen.getAllDisplays().find((d) => String(d.id) === id);
  if (!display) throw new Error('Écran introuvable');
  return display;
}

// Les dimensions en pixels logiques sont arrondies : à une échelle autre que 100 %, on revient à
// la dimension paire la plus proche (les écrans ont des dimensions paires).
function physicalSize({ bounds, scaleFactor }) {
  const side = (value) => (scaleFactor === 1 ? value : 2 * Math.round(value * scaleFactor / 2));
  return { width: side(bounds.width), height: side(bounds.height) };
}

// Source de capture d'un écran. Sous Windows, display_id est parfois vide ou différent de l'id de
// l'écran : on se rabat alors sur le format de l'image, puis sur le rang parmi les écrans restants.
async function findSource(display, thumbnailSize) {
  const sources = await electron.desktopCapturer.getSources({ types: ['screen'], thumbnailSize });
  const exact = sources.find((s) => s.display_id === String(display.id));
  if (exact) return exact;
  const displays = electron.screen.getAllDisplays();
  const freeDisplays = displays.filter((d) => !sources.some((s) => s.display_id === String(d.id)));
  const freeSources = sources.filter((s) => !displays.some((d) => String(d.id) === s.display_id));
  const ratio = display.bounds.width / display.bounds.height;
  const sameShape = freeSources.filter((s) => {
    const { width, height } = s.thumbnail.getSize();
    return height > 0 && Math.abs(width / height / ratio - 1) < 0.02;
  });
  if (sameShape.length === 1) return sameShape[0];
  if (freeSources.length === freeDisplays.length) {
    const source = freeSources[freeDisplays.findIndex((d) => d.id === display.id)];
    if (source) return source;
  }
  throw new Error('Capture de cet écran impossible');
}

async function screenshot(displayId) {
  const display = findDisplay(displayId);
  const { thumbnail } = await findSource(display, physicalSize(display));
  if (thumbnail.isEmpty()) throw new Error('La capture a rendu une image vide');
  return thumbnail.toPNG();
}

// ---------- choix de la zone ----------

const unit = (value) => {
  if (typeof value !== 'number' || !Number.isFinite(value)) throw new Error('Zone invalide');
  return Math.min(1, Math.max(0, value));
};

// Copie vérifiée d'une Region (coordonnées normalisées).
function cleanRegion(region) {
  if (!region || typeof region !== 'object' || !region.bbox || typeof region.displayId !== 'string'
    || (region.shape !== 'rect' && region.shape !== 'free')) throw new Error('Zone invalide');
  const x = unit(region.bbox.x);
  const y = unit(region.bbox.y);
  const w = Math.min(unit(region.bbox.w), 1 - x);
  const h = Math.min(unit(region.bbox.h), 1 - y);
  if (w <= 0 || h <= 0) throw new Error('Zone vide');
  const clean = { displayId: region.displayId, shape: region.shape, bbox: { x, y, w, h } };
  if (region.shape === 'free') {
    const { points } = region;
    if (!Array.isArray(points) || points.length < 3 || points.length > MAX_POINTS
      || !points.every(Array.isArray)) throw new Error('Zone invalide');
    clean.points = points.map((p) => [unit(p[0]), unit(p[1])]);
  }
  return clean;
}

function cleanSelectOptions(options) {
  if (!options || (options.shape !== 'rect' && options.shape !== 'free')) throw new Error('Forme invalide');
  const clean = { shape: options.shape };
  if (options.size) {
    const { w, h } = options.size;
    if (![w, h].every((v) => Number.isInteger(v) && v >= 1 && v <= 100000)) throw new Error('Taille invalide');
    clean.size = { w, h };
  }
  return clean;
}

// Une fenêtre par écran ; la première réponse les ferme toutes.
function selectRegion(options) {
  const clean = cleanSelectOptions(options);
  closeSelection(null);
  const displays = options.displayId === undefined || options.displayId === null
    ? electron.screen.getAllDisplays() : [findDisplay(options.displayId)];
  const cursor = electron.screen.getDisplayNearestPoint(electron.screen.getCursorScreenPoint()).id;

  return new Promise((resolve) => {
    const current = { resolve, windows: [], restoreMain: alive(mainWindow) && mainWindow.isVisible() };
    selection = current;
    if (current.restoreMain) mainWindow.hide(); // pour voir ce qu'elle cache
    const abandon = () => { if (selection === current) closeSelection(null); };

    for (const display of displays) {
      const info = createWindow('select', { ...VEIL, ...display.bounds }, 'select/select.html');
      const { win } = info;
      info.options = { ...clean, displayId: String(display.id) };
      current.windows.push(win);
      win.setAlwaysOnTop(true, 'screen-saver');
      win.once('ready-to-show', () => {
        if (selection !== current) return;
        win.setBounds(display.bounds); // Windows se trompe parfois quand les écrans ont des échelles différentes
        win.show();
        if (display.id === cursor || displays.length === 1) win.focus();
      });
      win.webContents.on('before-input-event', (_event, input) => {
        if (input.type === 'keyDown' && input.key === 'Escape') abandon();
      });
      // une page en panne ne doit pas laisser un voile sur l'écran
      win.webContents.on('render-process-gone', abandon);
      win.on('closed', abandon);
      info.loaded.catch(abandon);
    }
  });
}

function closeSelection(region) {
  const current = selection;
  if (!current) return;
  selection = null;
  for (const win of current.windows) if (alive(win)) win.destroy();
  if (current.restoreMain && alive(mainWindow)) mainWindow.show();
  // le temps que Windows efface le voile, avant une éventuelle capture
  setTimeout(() => current.resolve(region), 200);
}

function selectDone(info, region) {
  if (!selection || !selection.windows.includes(info.win)) return;
  let clean = null;
  if (region) {
    try {
      clean = cleanRegion({ ...region, displayId: info.options.displayId });
    } catch (error) {
      console.error(error.message);
    }
  }
  closeSelection(clean);
}

// ---------- pinceau en direct ----------

async function showDrawOverlay(region) {
  const clean = cleanRegion(region);
  const display = findDisplay(clean.displayId);
  closeDraw();
  const current = { region: clean, brush: { ...DEFAULT_BRUSH } };
  draw = current;

  // calque filmé : il ne prend pas le clavier à l'application montrée
  const overlay = createWindow('overlay', { ...VEIL, ...display.bounds, focusable: false }, 'draw/overlay.html');
  current.overlay = overlay.win;
  overlay.win.setAlwaysOnTop(true, 'screen-saver');
  overlay.win.setIgnoreMouseEvents(true, { forward: true });

  // différé : détruire une fenêtre pendant son événement de fermeture fait planter Electron
  const lost = () => setImmediate(() => {
    if (draw !== current) return;
    closeDraw();
    sendToBar('drawLost'); // la barre replie le pinceau
  });
  overlay.win.on('closed', lost);
  overlay.win.webContents.on('render-process-gone', lost);
  try {
    await overlay.loaded;
  } catch (error) {
    if (draw !== current) return; // désactivé avant la fin du chargement
    closeDraw();
    throw new Error(`Pinceau indisponible : ${error.message}`);
  }
  if (draw !== current) return;
  overlay.win.setBounds(display.bounds); // Windows se trompe parfois entre des écrans d'échelles différentes
  overlay.win.showInactive();
  overlay.win.webContents.send('brush', current.brush);
  raise(); // la vignette et la barre restent au-dessus
}

function closeDraw() {
  const current = draw;
  if (!current) return;
  draw = null;
  if (alive(current.overlay)) current.overlay.destroy();
}

function setBrush(brush) {
  if (!draw) return;
  if (!brush || !/^#[0-9a-f]{6}$/i.test(brush.color) || !['draw', 'erase', 'pass'].includes(brush.mode)
    || typeof brush.width !== 'number' || !(brush.width > 0 && brush.width <= 500)) {
    throw new Error('Pinceau invalide');
  }
  draw.brush = { color: brush.color, width: brush.width, mode: brush.mode };
  if (!alive(draw.overlay)) return;
  draw.overlay.setIgnoreMouseEvents(brush.mode === 'pass', { forward: true });
  draw.overlay.webContents.send('brush', draw.brush);
  raise();
}

function drawCommand(command) {
  if (command !== 'undo' && command !== 'clear') throw new Error('Commande inconnue');
  if (draw && alive(draw.overlay)) draw.overlay.webContents.send('drawCommand', command);
}

// ---------- barre d'enregistrement et vignette de la webcam ----------

// De bas en haut : calque du pinceau, vignette, barre.
function raise() {
  if (!recording) return;
  // moveTop réaffiche une fenêtre masquée sous Windows : seulement les visibles
  for (const win of [recording.cam, recording.bar]) if (alive(win) && win.isVisible()) win.moveTop();
}

const finite = (value) => {
  if (typeof value !== 'number' || !Number.isFinite(value)) throw new Error('Valeur invalide');
  return value;
};
const between = (value, min, max) => Math.min(max, Math.max(min, value));

function cleanState(state) {
  if (!state || typeof state !== 'object') throw new Error('État invalide');
  return {
    elapsed: Math.max(0, finite(state.elapsed)),
    paused: state.paused === true,
    busy: state.busy === true,
    mic: state.mic === true,
    system: state.system === true,
    cam: state.cam === true,
    notice: typeof state.notice === 'string' ? state.notice.slice(0, 300) : '',
  };
}

const barState = () => ({ ...recording.state, canHide: recording.canHide });

function sendToBar(channel, value) {
  if (recording && alive(recording.bar)) recording.bar.webContents.send(channel, value);
}

function showMain() {
  if (!alive(mainWindow)) return;
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.focus();
}

function setHidden(hidden) {
  if (!recording || !alive(recording.bar)) return;
  if (hidden) barDrop(); // le relâchement n'arrivera pas
  recording.hidden = hidden;
  if (hidden) recording.bar.hide();
  else if (recording.sized) {
    recording.bar.showInactive();
    raise();
  }
}

// La barre est la seule fenêtre visible : si elle disparaît, la fenêtre principale revient (Pause, Arrêter).
function barLost(current) {
  setImmediate(() => {
    if (recording !== current) return;
    closeBar();
    showMain();
    if (alive(mainWindow)) mainWindow.webContents.send('barCommand', 'barLost');
  });
}

async function barOpen({ region, state, cam } = {}) {
  const clean = cleanRegion(region);
  const display = findDisplay(clean.displayId);
  // « Recommencer » : la barre reste à sa place, les dessins sont effacés
  if (recording && alive(recording.bar) && recording.region.displayId === clean.displayId) {
    recording.region = clean;
    barDrop(); // geste en cours abandonné
    recording.state = cleanState(state);
    sendToBar('barState', barState());
    if (draw && alive(draw.overlay)) draw.overlay.webContents.send('drawCommand', 'clear');
    camShow(cam);
    if (alive(mainWindow)) mainWindow.hide();
    return;
  }
  closeBar();
  const current = { region: clean, state: cleanState(state), orientation: 'h', flip: false, hidden: false, sized: false };
  recording = current;
  const area = display.workArea;
  const info = createWindow('bar', {
    x: Math.round(area.x + (area.width - 520) / 2),
    y: area.y + 8,
    width: 520,
    height: 48,
    useContentSize: true,
    frame: false,
    resizable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    skipTaskbar: true, // un bouton dans la barre des tâches serait filmé
    alwaysOnTop: true,
    thickFrame: false, // sinon Windows impose une largeur minimale à la barre verticale
  }, 'bar/bar.html');
  current.bar = info.win;
  info.win.setContentProtection(true); // absente des vidéos et des photos
  info.win.setAlwaysOnTop(true, 'screen-saver');
  info.win.on('closed', () => barLost(current));
  info.win.webContents.on('render-process-gone', () => barLost(current));
  info.win.on('moved', () => barMoved());
  current.canHide = globalShortcut.register(SHOW_BAR, () => setHidden(!current.hidden));
  try {
    await info.loaded;
  } catch (error) {
    if (recording !== current) return;
    closeBar();
    throw new Error(`Barre indisponible : ${error.message}`);
  }
  if (recording !== current) return;
  camShow(cam);
  // au cas où la page ne donnerait pas sa taille
  setTimeout(() => { if (recording === current && !current.sized) showBar(); }, 1500);
  if (alive(mainWindow)) mainWindow.hide();
}

function showBar() {
  recording.sized = true;
  if (!recording.hidden && alive(recording.bar) && !recording.bar.isVisible()) recording.bar.showInactive();
  raise();
}

function closeBar() {
  const current = recording;
  if (!current) return;
  recording = null;
  globalShortcut.unregister(SHOW_BAR);
  closeDraw();
  for (const win of [current.cam, current.bar]) if (alive(win)) win.destroy();
}

// Taille demandée par la page ; le côté le plus proche d'un bord reste en place.
function barLayout(size) {
  if (!recording || !alive(recording.bar)) return;
  const { bar } = recording;
  const width = between(Math.ceil(finite(size?.width)), 24, 4000);
  const height = between(Math.ceil(finite(size?.height)), 24, 4000);
  const old = bar.getContentBounds();
  const area = electron.screen.getDisplayMatching(old).workArea;
  let { x, y } = old;
  if (recording.sized) {
    // dans le sens de l'extension, le côté de la rangée principale ; dans l'autre, le bord le plus proche
    const { orientation, flip } = recording;
    const right = orientation === 'v' ? flip : area.x + area.width - (old.x + old.width) < old.x - area.x;
    const bottom = orientation === 'h' ? flip : area.y + area.height - (old.y + old.height) < old.y - area.y;
    if (right) x = old.x + old.width - width;
    if (bottom) y = old.y + old.height - height;
  } else {
    x = Math.round(area.x + (area.width - width) / 2);
  }
  x = Math.round(between(x, area.x, Math.max(area.x, area.x + area.width - width)));
  y = Math.round(between(y, area.y, Math.max(area.y, area.y + area.height - height)));
  // pendant un glisser : la suite du geste repart de la nouvelle place et de la nouvelle taille
  if (recording.grabbed) {
    recording.grabbed.x += x - old.x;
    recording.grabbed.y += y - old.y;
  }
  recording.size = { width, height };
  bar.setResizable(true); // certains systèmes refusent sinon de changer la taille
  bar.setContentBounds({ x, y, width, height });
  bar.setResizable(false);
  showBar();
}

// Barre glissée : dx et dy partent du début du geste ; la taille reste celle demandée par la page (la relire à chaque
// fois la ferait grossir sur certains écrans).
function barDrag(dx, dy) {
  if (!recording || !alive(recording.bar)) return;
  recording.grabbed ??= recording.bar.getBounds();
  const from = recording.grabbed;
  recording.bar.setBounds({ ...from, ...recording.size, x: Math.round(from.x + finite(dx)), y: Math.round(from.y + finite(dy)) });
}

function barDrop() {
  if (!recording?.grabbed) return;
  recording.grabbed = null;
  barMoved();
}

// La « rangée principale » (le temps et les boutons) : son épaisseur, en large ou en haut.
const ROW = { h: 46, v: 52 };

// Vrai si la rangée principale est dans la moitié basse de l'écran (barre verticale : droite). La fenêtre garde alors
// ce bord, et l'extension et le message passent avant la rangée, qui ne bouge pas.
function farSide(b, orientation, flip) {
  const area = electron.screen.getDisplayMatching(b).workArea;
  const [at, length] = orientation === 'h' ? ['y', 'height'] : ['x', 'width'];
  const row = flip ? b[at] + b[length] - ROW[orientation] / 2 : b[at] + ROW[orientation] / 2;
  return row > area[at] + area[length] / 2;
}

function setFlip(flip) {
  if (recording.flip === flip) return;
  recording.flip = flip;
  sendToBar('barFlip', flip);
}

function setOrientation(orientation) {
  if (!recording || recording.orientation === orientation || !alive(recording.bar)) return;
  const b = recording.bar.getBounds();
  const area = electron.screen.getDisplayMatching(b).workArea;
  recording.orientation = orientation;
  setFlip(orientation === 'h' ? b.y + b.height / 2 > area.y + area.height / 2
    : b.x + b.width / 2 > area.x + area.width / 2);
  sendToBar('barOrientation', orientation);
}

// Après un déplacement : verticale près d'un côté, horizontale près du haut ou du bas.
function barMoved() {
  if (!recording || recording.grabbed || !alive(recording.bar)) return;
  const b = recording.bar.getBounds();
  const area = electron.screen.getDisplayMatching(b).workArea;
  const side = Math.min(b.x - area.x, area.x + area.width - (b.x + b.width));
  const level = Math.min(b.y - area.y, area.y + area.height - (b.y + b.height));
  let { x, y } = b;
  const before = recording.orientation;
  if (side < EDGE && side < level) setOrientation('v');
  else if (level < EDGE) setOrientation('h');
  if (recording.orientation === before) {
    const flip = farSide(b, before, recording.flip);
    if (flip !== recording.flip) {
      // l'extension change de côté : la rangée principale reste là où on l'a lâchée
      if (before === 'h') y = flip ? b.y + ROW.h - b.height : b.y + b.height - ROW.h;
      else x = flip ? b.x + ROW.v - b.width : b.x + b.width - ROW.v;
      setFlip(flip);
    }
  }
  // la barre reste entière sur son écran
  x = Math.round(between(x, area.x, Math.max(area.x, area.x + area.width - b.width)));
  y = Math.round(between(y, area.y, Math.max(area.y, area.y + area.height - b.height)));
  if (x !== b.x || y !== b.y) recording.bar.setPosition(x, y);
}

// Zone enregistrée, en coordonnées de l'écran.
function regionRect() {
  const { bounds } = findDisplay(recording.region.displayId);
  const { bbox } = recording.region;
  return {
    x: bounds.x + bbox.x * bounds.width,
    y: bounds.y + bbox.y * bounds.height,
    width: bbox.w * bounds.width,
    height: bbox.h * bounds.height,
  };
}

// La vignette reste entière dans la zone (dans le tracé d'une zone libre). `rect` est gardé sans arrondi, pour ne
// pas dériver. `mode` : 'set', 'drag' ou 'scale' (voir fit.js).
function placeCam(rect, mode = 'set') {
  const zone = regionRect();
  const ratio = rect.width / rect.height;
  let width = between(rect.width, Math.min(48, zone.width), zone.width);
  let height = width / ratio;
  if (height > zone.height) {
    height = zone.height;
    width = height * ratio;
  }
  let place = {
    x: between(rect.x, zone.x, zone.x + zone.width - width),
    y: between(rect.y, zone.y, zone.y + zone.height - height),
    width,
    height,
  };
  const { points, displayId } = recording.region;
  if (points) {
    const { bounds } = findDisplay(displayId);
    place = fitBubble(place, {
      mode,
      previous: recording.camRect,
      circle: recording.camOptions.shape === 'circle',
      polygon: points.map(([x, y]) => [bounds.x + x * bounds.width, bounds.y + y * bounds.height]),
      zone,
    });
  }
  recording.camRect = place;
  const r = place;
  if (!alive(recording.cam)) return;
  recording.cam.setBounds({
    x: Math.round(r.x), y: Math.round(r.y), width: Math.round(r.width), height: Math.round(r.height),
  });
}

function camMoved() {
  const zone = regionRect();
  const r = recording.camRect;
  if (!alive(mainWindow)) return;
  mainWindow.webContents.send('camMoved', {
    x: (r.x - zone.x) / zone.width,
    y: (r.y - zone.y) / zone.height,
    w: r.width / zone.width,
    h: r.height / zone.height,
  });
}

function camShow(cam) {
  if (!recording) return;
  if (!cam) {
    const win = recording.cam;
    recording.cam = null;
    if (alive(win)) win.destroy();
    return;
  }
  const { rect, deviceId, shape, mirror } = cam;
  const zone = regionRect();
  const wanted = {
    x: zone.x + unit(rect?.x) * zone.width,
    y: zone.y + unit(rect?.y) * zone.height,
    width: Math.max(1, unit(rect?.w) * zone.width),
    height: Math.max(1, unit(rect?.h) * zone.height),
  };
  const options = {
    deviceId: typeof deviceId === 'string' ? deviceId : '',
    shape: shape === 'circle' ? 'circle' : 'rect',
    mirror: mirror === true,
  };
  recording.camOptions = options;
  if (alive(recording.cam)) {
    placeCam(wanted);
    recording.cam.webContents.send('cam', options);
    return;
  }
  // transparente (pour le rond) et sans protection : elle doit être filmée
  const info = createWindow('cam', {
    ...VEIL, movable: true, focusable: false, x: 0, y: 0, width: 160, height: 90,
  }, 'cam/cam.html');
  const { win } = info;
  recording.cam = win;
  win.setAlwaysOnTop(true, 'screen-saver');
  placeCam(wanted);
  const current = recording;
  const lost = () => setImmediate(() => {
    if (recording !== current || current.cam !== win) return;
    camShow(null);
    if (alive(mainWindow)) mainWindow.webContents.send('barCommand', 'camLost'); // le bouton s'éteint
  });
  win.on('closed', lost);
  win.webContents.on('render-process-gone', lost);
  info.loaded.then(() => {
    if (recording !== current || current.cam !== win) return;
    placeCam(current.camRect); // seconde pose : Windows se trompe parfois de taille à la première
    win.showInactive();
    raise();
  }, lost);
}

function camDrag(dx, dy) {
  if (!recording?.camRect || !alive(recording.cam)) return;
  const r = recording.camRect;
  placeCam({ ...r, x: r.x + finite(dx), y: r.y + finite(dy) }, 'drag');
  camMoved();
}

function camScale(factor) {
  if (!recording?.camRect || !alive(recording.cam)) return;
  const r = recording.camRect;
  const k = between(finite(factor), 0.5, 2);
  const grown = { x: r.x - r.width * (k - 1) / 2, y: r.y - r.height * (k - 1) / 2, width: r.width * k, height: r.height * k };
  placeCam(grown, 'scale');
  camMoved();
}

async function confirmRestart() {
  const parent = recording && alive(recording.bar) && recording.bar.isVisible() ? recording.bar : null;
  const options = localised({
    type: 'warning',
    title: TITLE,
    message: 'Recommencer la vidéo ?',
    detail: 'La vidéo en cours sera supprimée définitivement.',
    buttons: ['Continuer la vidéo', 'Supprimer et recommencer'],
    defaultId: 0,
    cancelId: 0,
    noLink: true,
  });
  const { response } = await (parent ? dialog.showMessageBox(parent, options) : dialog.showMessageBox(options));
  return response === 1;
}

// Photo prise pendant une vidéo : enregistrée sans boîte de dialogue (elle serait filmée).
async function savePhoto(png) {
  const data = pngBuffer(png);
  const directory = path.join(app.getPath('pictures'), TITLE);
  await fs.promises.mkdir(directory, { recursive: true });
  const two = (n) => String(n).padStart(2, '0');
  const d = new Date();
  const name = `${tr('Capture')} ${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())} `
    + `${two(d.getHours())}-${two(d.getMinutes())}-${two(d.getSeconds())}`;
  for (let n = 1; ; n++) {
    const file = path.join(directory, n === 1 ? `${name}.png` : `${name} (${n}).png`);
    try {
      await fs.promises.writeFile(file, data, { flag: 'wx' });
      savedPaths.add(path.resolve(file));
      return file;
    } catch (error) {
      if (error.code !== 'EEXIST' || n >= 100) throw error;
    }
  }
}

// ---------- images et fichiers ----------

function pngBuffer(png) {
  if (!exporter.isPng(png) || png.byteLength > MAX_PNG || png.byteLength < 24) throw new Error('Image PNG invalide');
  return Buffer.from(png.buffer, png.byteOffset, png.byteLength);
}

async function openEditor(png) {
  const image = Buffer.from(pngBuffer(png));
  const near = alive(mainWindow) ? electron.screen.getDisplayMatching(mainWindow.getBounds())
    : electron.screen.getPrimaryDisplay();
  const area = near.workArea;
  // largeur et hauteur de l'image : en-tête IHDR
  const fit = (pixels, margin, min, max) => Math.min(max, Math.max(min, Math.round(pixels / near.scaleFactor) + margin));
  const width = fit(image.readUInt32BE(16), 40, Math.min(900, area.width), Math.round(area.width * 0.9));
  const height = fit(image.readUInt32BE(20), 110, Math.min(600, area.height), Math.round(area.height * 0.9));
  const info = createWindow('editor', {
    width,
    height,
    x: Math.round(area.x + (area.width - width) / 2),
    y: Math.round(area.y + (area.height - height) / 2),
    minWidth: Math.min(640, area.width),
    minHeight: Math.min(400, area.height),
  }, 'editor/editor.html');
  info.win.setContentProtection(true); // absente de la capture suivante
  info.image = image;
  info.kept = false; // enregistrée ou copiée depuis le dernier dessin
  info.changes = 0;
  info.win.once('ready-to-show', () => info.win.show());
  info.win.on('close', (event) => {
    if (info.kept) return;
    const choice = dialog.showMessageBoxSync(info.win, localised({
      type: 'warning',
      title: TITLE,
      message: 'Cette capture n’est ni enregistrée ni copiée.',
      detail: 'La fermer maintenant la perd définitivement.',
      buttons: ['Revenir', 'Fermer sans la garder'],
      defaultId: 0,
      cancelId: 0,
      noLink: true,
    }));
    if (choice !== 1) event.preventDefault();
  });
  try {
    await info.loaded;
  } catch (error) {
    if (alive(info.win)) info.win.destroy(); // une fenêtre invisible empêcherait de quitter
    throw new Error(`Éditeur indisponible : ${error.message}`);
  }
}

function stamp(date = new Date()) {
  const two = (value) => String(value).padStart(2, '0');
  return `${date.getFullYear()}-${two(date.getMonth() + 1)}-${two(date.getDate())} `
    + `${two(date.getHours())}-${two(date.getMinutes())}-${two(date.getSeconds())}`;
}

async function askSavePath(win, folder, name, extension, label) {
  let directory;
  try {
    directory = app.getPath(folder);
  } catch {
    directory = app.getPath('home');
  }
  const { canceled, filePath } = await dialog.showSaveDialog(win, {
    title: tr('Enregistrer sous'),
    defaultPath: path.join(directory, `${tr(name)} ${stamp()}.${extension}`),
    filters: [{ name: tr(label), extensions: [extension] }],
    properties: ['showOverwriteConfirmation', 'createDirectory'],
  });
  if (canceled || !filePath) return null;
  return filePath.toLowerCase().endsWith(`.${extension}`) ? filePath : `${filePath}.${extension}`;
}

function editorChanged(info) {
  info.changes += 1;
  info.kept = false;
}

async function savePng(info, png) {
  const data = pngBuffer(png);
  const { changes } = info;
  const target = await askSavePath(info.win, 'pictures', 'Capture', 'png', 'Image PNG');
  if (!target) return null;
  await fs.promises.writeFile(target, data);
  savedPaths.add(path.resolve(target));
  info.kept = changes === info.changes;
  return target;
}

async function copyPng(info, png) {
  const data = new Blob([pngBuffer(png)], { type: 'image/png' });
  const { changes } = info;
  await electron.clipboard.write([new electron.ClipboardItem({ 'image/png': data })]);
  info.kept = changes === info.changes;
}

function showInFolder(file) {
  if (typeof file !== 'string' || !savedPaths.has(path.resolve(file))) throw new Error('Fichier inconnu');
  shell.showItemInFolder(path.resolve(file));
}

// ---------- vidéo ----------

async function prepareCapture(info, options) {
  const display = findDisplay(options?.displayId);
  const source = await findSource(display, { width: 160, height: 160 });
  pendingCapture = { owner: info.win.webContents.id, source, systemAudio: options.systemAudio === true };
}

// Fichier tenu un instant par un antivirus, un lecteur vidéo, une synchronisation…
const BUSY = new Set(['EPERM', 'EBUSY', 'EACCES']);

async function renameWhenFree(from, to, delays) {
  for (let attempt = 0; ; attempt += 1) {
    try {
      await fs.promises.rename(from, to);
      return;
    } catch (error) {
      if (!BUSY.has(error.code) || attempt >= delays.length) throw error;
      await new Promise((resolve) => setTimeout(resolve, delays[attempt]));
    }
  }
}

// « nom.ext », ou « nom (2).ext »… : le premier qui n'existe pas.
function freeName(file, first = 2) {
  const { dir, name, ext } = path.parse(file);
  let candidate;
  for (let n = first; ; n += 1) {
    candidate = path.join(dir, `${name} (${n})${ext}`);
    if (!fs.existsSync(candidate)) return candidate;
  }
}

// Remplace la cible ; si elle reste occupée (lecteur vidéo), écrit à côté sans rien écraser.
async function moveIntoPlace(part, target) {
  try {
    await renameWhenFree(part, target, [100, 200, 400, 800]);
    return target;
  } catch { /* occupé */ }
  // Si la cible n'existe pas, c'est le .partiel qui est tenu (antivirus) : on insiste sur le nom choisi.
  const other = fs.existsSync(target) ? freeName(target) : target;
  try {
    await renameWhenFree(part, other, [200, 400, 800, 1600, 3200, 3200]);
    return other;
  } catch (error) {
    throw new Error(`Vidéo encodée mais non renommée, elle est ici : ${part} (${error.message})`);
  }
}

// Copie de l'enregistrement tel quel (issue de secours). Rend le chemin, ou null si annulé ou raté.
async function saveRaw(win, session) {
  const target = await askSavePath(win, 'videos', 'Vidéo brute', 'webm', 'Vidéo WebM');
  if (!target) return null;
  try {
    await fs.promises.copyFile(session.files.screen, target);
    savedPaths.add(path.resolve(target));
    if (session.bytes.webcam > 0) {
      let camera = `${target.slice(0, -'.webm'.length)} (webcam).webm`;
      if (fs.existsSync(camera)) camera = freeName(camera);
      await fs.promises.copyFile(session.files.webcam, camera);
    }
  } catch (error) {
    await dialog.showMessageBox(win, localised({
      type: 'error', title: TITLE, message: 'Le fichier brut n’a pas pu être enregistré.', detail: error.message,
    }));
    return null;
  }
  session.rawSaved = true;
  return target;
}

async function offerRaw(win, session) {
  if (!alive(win) || !(session.bytes.screen > 0)) return null;
  const { response } = await dialog.showMessageBox(win, localised({
    type: 'error',
    title: TITLE,
    message: 'La vidéo n’a pas pu être exportée en MP4.',
    detail: 'Elle est conservée. Vous pouvez aussi l’enregistrer en fichier brut (.webm) : tout l’écran, '
      + 'sans recadrage ni vitesse.',
    buttons: ['Enregistrer le fichier brut…', 'Plus tard'],
    defaultId: 0,
    cancelId: 1,
    noLink: true,
  }));
  return response === 0 ? saveRaw(win, session) : null;
}

async function recExport(info, id, job) {
  const session = store.get(id);
  if (exportsRunning.has(id)) throw new Error('Un export est déjà en cours');
  const valid = exporter.validateJob(job);
  const running = { controller: new AbortController(), part: null };
  exportsRunning.set(id, running);
  const { signal } = running.controller;
  const contents = info.win.webContents;
  const progress = (ratio) => { if (!contents.isDestroyed()) contents.send('exportProgress', ratio); };
  try {
    await store.flush(id);
    if (!session.bytes.screen) throw new Error("L'enregistrement est vide");
    const target = await askSavePath(info.win, 'videos', 'Vidéo', 'mp4', 'Vidéo MP4');
    if (!target || signal.aborted) {
      if (session.orphan && !signal.aborted) await offerOrphan(info.win, session);
      return null; // la session est gardée
    }
    running.part = `${target}.partiel`;
    progress(0);
    let warnings;
    try {
      ({ warnings } = await exporter.exportVideo({
        ffmpeg: exporter.ffmpegPath(),
        screen: session.files.screen,
        webcam: session.files.webcam,
        job: valid,
        output: running.part,
        workDir: session.dir,
        signal,
        onProgress: progress,
      }));
    } catch (error) {
      if (error.name === 'AbortError') throw error;
      running.part = null; // déjà supprimé : ce n'est plus un export en cours
      const raw = session.orphan ? null : await offerRaw(info.win, session);
      if (raw) error.message += ` — fichier brut enregistré : ${raw}`;
      throw error;
    }
    const saved = await moveIntoPlace(running.part, target);
    savedPaths.add(path.resolve(saved));
    progress(1);
    await store.remove(id);
    if (warnings.length && alive(info.win)) {
      dialog.showMessageBox(info.win, localised({
        type: 'warning', title: TITLE, message: 'La vidéo est enregistrée, mais :', detail: warnings.join('\n'),
      }));
    }
    return { path: saved };
  } catch (error) {
    if (error.name === 'AbortError') return null;
    // page plantée pendant l'export : elle n'a plus de bouton pour le relancer
    if (session.orphan && !session.rawSaved && session.bytes.screen > 0) await offerOrphan(info.win, session);
    throw error;
  } finally {
    exportsRunning.delete(id);
  }
}

async function recDiscard(id) {
  exportsRunning.get(id)?.controller.abort();
  await store.remove(id);
}

// ---------- appels des fenêtres ----------

// Chaque appel n'est accepté que de la page principale des fenêtres indiquées.
function handle(channel, kinds, action) {
  ipcMain.handle(channel, (event, ...args) => {
    const info = windows.get(event.sender.id);
    if (!info || !kinds.includes(info.kind) || event.senderFrame !== event.sender.mainFrame) {
      throw new Error(`Appel refusé : ${channel}`);
    }
    return action(info, ...args);
  });
}

function registerHandlers() {
  const main = ['main'];
  handle('getDisplays', ['main', 'select'], () => listDisplays());
  handle('setTheme', main, (_info, theme) => setTheme(theme));
  handle('setLanguage', main, (_info, next) => setLanguage(next));
  handle('selectRegion', main, (_info, options) => selectRegion(options));
  handle('screenshot', main, (_info, displayId) => screenshot(displayId));
  handle('openEditor', main, (_info, png) => openEditor(png));
  handle('prepareCapture', main, prepareCapture);
  handle('recStart', main, () => store.start());
  handle('recWrite', main, (_info, id, track, bytes) => store.write(id, track, bytes));
  handle('recExport', main, recExport);
  handle('recDiscard', main, (_info, id) => recDiscard(id));
  handle('barOpen', main, (_info, options) => barOpen(options));
  handle('barState', main, (_info, state) => {
    if (!recording) return;
    recording.state = cleanState(state);
    sendToBar('barState', barState());
  });
  handle('barClose', main, () => {
    closeBar();
    showMain();
  });
  handle('camShow', main, (_info, cam) => camShow(cam));
  handle('confirmRestart', main, () => confirmRestart());
  handle('savePhoto', main, (_info, png) => savePhoto(png));

  const bar = ['bar'];
  handle('getBarState', bar, () => (recording
    ? { state: barState(), orientation: recording.orientation, flip: recording.flip } : null));
  handle('barCommand', bar, (_info, command) => {
    if (!COMMANDS.includes(command)) throw new Error('Commande inconnue');
    if (alive(mainWindow)) mainWindow.webContents.send('barCommand', command);
  });
  handle('barLayout', bar, (_info, size) => barLayout(size));
  handle('barDrag', bar, (_info, dx, dy) => barDrag(dx, dy));
  handle('barDrop', bar, () => barDrop());
  handle('barRotate', bar, () => setOrientation(recording?.orientation === 'h' ? 'v' : 'h'));
  handle('barHide', bar, () => { if (recording?.canHide) setHidden(true); });
  handle('barDraw', bar, async (_info, on) => {
    if (!recording) return;
    if (on) await showDrawOverlay(recording.region);
    else closeDraw();
  });

  handle('getCam', ['cam'], () => recording?.camOptions ?? null);
  handle('camDrag', ['cam'], (_info, dx, dy) => camDrag(dx, dy));
  handle('camScale', ['cam'], (_info, factor) => camScale(factor));
  handle('showInFolder', ['main', 'editor'], (_info, file) => showInFolder(file));

  handle('getSelectOptions', ['select'], (info) => info.options);
  handle('selectDone', ['select'], selectDone);

  handle('getDrawRegion', ['overlay'], () => draw?.region ?? null);
  handle('setBrush', bar, (_info, brush) => setBrush(brush));
  handle('drawCommand', bar, (_info, command) => drawCommand(command));

  handle('getEditorImage', ['editor'], (info) => info.image);
  handle('editorChanged', ['editor'], editorChanged);
  handle('savePng', ['editor', 'main'], savePng);
  handle('copyPng', ['editor', 'main'], copyPng);
}

// La fenêtre principale accède à la caméra, au micro et à la capture d'écran ; la vignette, à la caméra seule.
function setPermissions() {
  const ses = electron.session.defaultSession;
  const allowed = (contents, permission, media) => {
    const kind = contents && windows.get(contents.id)?.kind;
    if (kind === 'main') return permission === 'media' || permission === 'display-capture';
    return kind === 'cam' && permission === 'media' && !media.includes('audio');
  };
  ses.setPermissionRequestHandler((contents, permission, callback, details) => {
    callback(allowed(contents, permission, details?.mediaTypes ?? []));
  });
  ses.setPermissionCheckHandler((contents, permission, _origin, details) => (
    allowed(contents, permission, [details?.mediaType])
  ));

  // getDisplayMedia ne rend que l'écran annoncé juste avant par prepareCapture.
  ses.setDisplayMediaRequestHandler((request, callback) => {
    const pending = pendingCapture;
    const caller = request.frame ? electron.webContents.fromFrame(request.frame) : null;
    if (!pending || !caller || caller.id !== pending.owner || !request.videoRequested) {
      callback(null); // refusé
      return;
    }
    pendingCapture = null;
    const streams = { video: pending.source };
    // « loopback » (son du système) n'existe que sous Windows ; le son local reste audible
    if (pending.systemAudio && request.audioRequested && process.platform === 'win32') streams.audio = 'loopback';
    callback(streams);
  });
}

function start() {
  Menu.setApplicationMenu(null); // pas de raccourci de rechargement pendant un enregistrement
  store = createStore(path.join(app.getPath('temp'), 'SuperScreenRecorder'));
  store.removeStale();
  registerHandlers();
  setPermissions();
  loadTheme();
  loadLanguage();
  nativeTheme.on('updated', paintBackgrounds);
  electron.screen.on('display-removed', () => {
    closeSelection(null);
    const id = recording?.region.displayId;
    if (id && !electron.screen.getAllDisplays().some((d) => String(d.id) === id)) {
      closeBar();
      showMain();
    }
  });
  createMainWindow();
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (!store) return;
    if (recording) setHidden(false); // relancer l'application ramène la barre masquée
    else if (!mainWindow) createMainWindow();
    else showMain();
  });
  app.on('window-all-closed', () => app.quit());
  app.on('will-quit', release);
  app.whenReady().then(start);
}
