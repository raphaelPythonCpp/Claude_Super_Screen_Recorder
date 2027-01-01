'use strict';
// Banc d'essai commun à test_main.js et test_main_app.js : lance le test dans un Electron sans écran
// (ozone « headless »), avec de vraies fenêtres invisibles et un vrai ffmpeg, mais des sources
// factices : aucune capture d'écran, caméra ni micro réels, aucune boîte de dialogue.
// Rien n'est écrit hors d'un dossier temporaire.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Module = require('node:module');
const { execFileSync, spawnSync } = require('node:child_process');

const system = (name) => (fs.existsSync(`/usr/bin/${name}`) ? `/usr/bin/${name}` : name);

// Sous Node : relance le fichier de test dans Electron, puis vérifie qu'il ne reste aucun temporaire.
function launch(testFile) {
  if (!process.env.ELECTRON) {
    console.error(`Indiquer le programme Electron : ELECTRON=/chemin/electron node ${path.relative(process.cwd(), testFile)}`);
    process.exit(2);
  }
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ssr-main-'));
  const env = {
    ...process.env, SSR_ROOT: root, HOME: root, XDG_CONFIG_HOME: path.join(root, 'config'),
    XDG_CACHE_HOME: path.join(root, 'cache'),
    LANG: 'fr_FR.UTF-8', LANGUAGE: 'fr', // textes vérifiés en français
    FFMPEG: process.env.FFMPEG || system('ffmpeg'), FFPROBE: process.env.FFPROBE || system('ffprobe'),
  };
  delete env.DISPLAY;
  delete env.WAYLAND_DISPLAY;
  delete env.ELECTRON_RUN_AS_NODE;
  const run = spawnSync(process.env.ELECTRON, ['--ozone-platform=headless', '--ozone-override-screen-size=1920,1080',
    '--no-sandbox', '--disable-gpu', '--lang=fr', '--use-fake-device-for-media-stream',
    '--disable-audio-output', '--mute-audio', testFile], // aucun son sur les vrais haut-parleurs
  { env, stdio: 'inherit', timeout: 600000 });
  if (run.signal || run.status === null) console.log(`ÉCHEC Electron arrêté brutalement (${run.signal})`);
  const leftovers = path.join(root, 'temp', 'SuperScreenRecorder');
  const remaining = fs.existsSync(leftovers) ? fs.readdirSync(leftovers) : [];
  fs.rmSync(root, { recursive: true, force: true });
  if (remaining.length) console.log(`ÉCHEC temporaires restants après fermeture : ${remaining}`);
  else console.log('ok    aucun temporaire restant après fermeture');
  process.exit(run.status === 0 && !remaining.length ? 0 : 1);
}

// Dans Electron : prépare les dossiers, les faux objets système et le code testé.
// `prepare(appDir, sourceDir)` remplit le dossier de l'application à tester.
function setup(prepare) {
  // sinon Electron ouvre une boîte d'erreur et attend
  process.on('uncaughtException', (error) => {
    console.log(`ÉCHEC général : ${error.stack}`);
    process.exit(1);
  });
  const electron = require('electron');
  const root = process.env.SSR_ROOT;
  const { app, BrowserWindow, nativeImage } = electron;
  for (const name of ['userData', 'temp', 'videos', 'pictures']) {
    const dir = path.join(root, name);
    fs.mkdirSync(dir, { recursive: true });
    app.setPath(name, dir);
  }
  const appDir = path.join(root, 'app');
  prepare(appDir, path.join(__dirname, '..', 'app'));

  const fake = {
    displays: null, // null : l'écran de la session sans écran
    sources: [], // { display_id, width, height }
    thumbnailSizes: [],
    savePaths: [], // réponses successives de « Enregistrer sous » (null = annuler)
    saveDialogs: [],
    quitAnswers: [],
    messages: [],
    boxAnswers: [], // réponses successives des boîtes asynchrones (bouton choisi, 0 par défaut)
    boxes: [], // { parent, options, during } des boîtes asynchrones
    onBox: null, // appelée pendant qu'une boîte asynchrone est « ouverte »
    thumbnail: null, // async ({ width, height }) : image de l'« écran » (sinon une image unie)
    shortcuts: new Map(), // raccourcis globaux inscrits : accélérateur -> fonction
    shortcutTaken: false, // true : le système refuse le raccourci
    protected: new Map(), // id de fenêtre -> dernier setContentProtection
    onTop: new Map(), // id de fenêtre -> dernier setAlwaysOnTop : [oui ou non, niveau]
    shown: [],
    mouseIgnored: [],
  };
  const image = (width, height) => nativeImage.createFromBitmap(Buffer.alloc(width * height * 4, 200), { width, height });

  const overrides = {
    desktopCapturer: {
      getSources: async ({ thumbnailSize }) => {
        fake.thumbnailSizes.push(thumbnailSize);
        const shot = fake.thumbnail ? await fake.thumbnail(thumbnailSize) : null;
        return fake.sources.map((s, i) => {
          const fit = Math.min(thumbnailSize.width / s.width, thumbnailSize.height / s.height);
          return {
            id: `screen:${i}:0`,
            name: `Screen ${i + 1}`,
            display_id: s.display_id,
            thumbnail: shot ?? image(Math.round(s.width * fit), Math.round(s.height * fit)),
          };
        });
      },
    },
    dialog: {
      showSaveDialog: async (_window, options) => {
        fake.saveDialogs.push(options);
        const answer = fake.savePaths.shift() ?? null;
        return { canceled: answer === null, filePath: answer ?? '' };
      },
      showMessageBoxSync: (_window, options) => { fake.messages.push(options); return fake.quitAnswers.shift() ?? 0; },
      showMessageBox: async (first, second) => {
        // avec ou sans fenêtre parente
        const [parent, options] = second ? [first, second] : [null, first];
        fake.messages.push(options);
        const box = { parent, options, during: fake.onBox ? await fake.onBox(options) : undefined };
        fake.boxes.push(box);
        return { response: fake.boxAnswers.shift() ?? 0 };
      },
    },
    shell: { showItemInFolder: (file) => fake.shown.push(file) },
    // sans écran, aucun raccourci global réel : le test l'appuie en appelant la fonction inscrite
    globalShortcut: {
      register: (accelerator, callback) => {
        if (fake.shortcutTaken) return false;
        fake.shortcuts.set(accelerator, callback);
        return true;
      },
      unregister: (accelerator) => { fake.shortcuts.delete(accelerator); },
      unregisterAll: () => fake.shortcuts.clear(),
    },
  };

  let screenProxy = null;
  const fakeElectron = {};
  for (const key of Object.getOwnPropertyNames(electron)) {
    Object.defineProperty(fakeElectron, key, {
      enumerable: true,
      get() {
        if (key === 'screen') {
          const real = electron.screen;
          screenProxy ??= {
            getAllDisplays: () => fake.displays ?? real.getAllDisplays(),
            getPrimaryDisplay: () => fake.displays?.[0] ?? real.getPrimaryDisplay(),
            getDisplayNearestPoint: (p) => fake.displays?.[0] ?? real.getDisplayNearestPoint(p),
            getDisplayMatching: (r) => fake.displays?.[0] ?? real.getDisplayMatching(r),
            getCursorScreenPoint: () => ({ x: 0, y: 0 }),
            on: (...args) => real.on(...args),
          };
          return screenProxy;
        }
        return overrides[key] ?? electron[key];
      },
    });
  }
  const load = Module._load;
  Module._load = function patched(request, ...rest) {
    return request === 'electron' ? fakeElectron : load.call(this, request, ...rest);
  };

  const ignore = BrowserWindow.prototype.setIgnoreMouseEvents;
  BrowserWindow.prototype.setIgnoreMouseEvents = function spy(value, options) {
    fake.mouseIgnored.push(value);
    return ignore.call(this, value, options);
  };

  // sous Linux la protection est sans effet et illisible : on retient ce qui a été demandé
  const protect = BrowserWindow.prototype.setContentProtection;
  BrowserWindow.prototype.setContentProtection = function spy(value) {
    fake.protected.set(this.id, value);
    return protect.call(this, value);
  };

  // sans écran, isAlwaysOnTop() répond toujours faux
  const onTop = BrowserWindow.prototype.setAlwaysOnTop;
  BrowserWindow.prototype.setAlwaysOnTop = function spy(...args) {
    fake.onTop.set(this.id, args.slice(0, 2));
    return onTop.apply(this, args);
  };

  // Le gestionnaire de getDisplayMedia est observé ; la « capture d'écran » accordée est remplacée
  // par le contenu d'une page (rien du vrai écran).
  const media = { calls: [], grantFrame: null };
  app.whenReady().then(() => {
    const ses = electron.session.defaultSession;
    const set = ses.setDisplayMediaRequestHandler.bind(ses);
    ses.setDisplayMediaRequestHandler = (handler) => set((request, callback) => {
      handler(request, (streams) => {
        media.calls.push(streams);
        callback(streams && media.grantFrame ? { video: media.grantFrame } : streams);
      });
    });
  });

  const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const pages = (page) => BrowserWindow.getAllWindows()
    .filter((w) => !w.isDestroyed() && w.webContents.getURL().endsWith(page));
  const js = (win, code, gesture = true) => win.webContents.executeJavaScript(code, gesture);

  async function waitFor(check, label, timeout = 10000) {
    const end = Date.now() + timeout;
    for (;;) {
      const value = await check();
      if (value) return value;
      if (Date.now() > end) throw new Error(`Attente dépassée : ${label}`);
      await wait(30);
    }
  }
  const loaded = async (page, count = 1) => waitFor(() => {
    const list = pages(page);
    return list.length === count && list.every((w) => !w.webContents.isLoading()) && list;
  }, `${count} fenêtre(s) ${page}`);

  const probe = (file) => JSON.parse(execFileSync(process.env.FFPROBE, ['-v', 'error', '-count_frames',
    '-show_streams', '-show_format', '-of', 'json', file]));
  const sessionDirs = () => {
    const dir = path.join(root, 'temp', 'SuperScreenRecorder');
    return fs.existsSync(dir) ? fs.readdirSync(dir) : [];
  };

  const DISPLAY = (id, x, width, height, scaleFactor) => ({
    id, label: `Moniteur ${id}`, scaleFactor,
    bounds: { x, y: 0, width, height }, workArea: { x, y: 0, width, height: height - 40 },
    workAreaSize: { width, height: height - 40 },
  });

  function pixel(file, seconds, x, y) {
    const data = execFileSync(process.env.FFMPEG, ['-v', 'error', '-ss', String(seconds), '-i', file, '-frames:v', '1',
      '-vf', `crop=2:2:${x}:${y}:exact=1,scale=in_color_matrix=bt709,format=rgb24`, '-f', 'rawvideo', 'pipe:1']);
    return [data[0], data[1], data[2]];
  }
  const near = (got, want) => assert.ok(got.every((v, i) => Math.abs(v - want[i]) < 30), `pixel ${got} au lieu de ${want}`);

  let passed = 0;
  let failed = 0;
  async function test(name, body) {
    try {
      const note = await body();
      passed += 1;
      console.log(`ok    ${name}${note ? ` : ${note}` : ''}`);
    } catch (error) {
      failed += 1;
      console.log(`ÉCHEC ${name}\n      ${String(error.stack || error).split('\n').slice(0, 5).join('\n      ')}`);
    }
  }

  function run(tests) {
    app.whenReady().then(async () => {
      try {
        await tests();
      } catch (error) {
        failed += 1;
        console.log(`ÉCHEC général : ${error.stack}`);
      }
      console.log(`\n${passed} réussis, ${failed} en échec`);
      app.exit(failed ? 1 : 0);
    });
  }

  return {
    app, electron, fake, media, root, appDir, fakeImage: image, wait, pages, js, waitFor, loaded, probe,
    sessionDirs, pixel, near, DISPLAY, test, run, start: () => require(path.join(appDir, 'main.js')),
  };
}

module.exports = { launch, setup };
