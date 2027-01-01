'use strict';
// Teste app/main.js et app/preload.js dans un Electron sans écran, avec des pages vides et un vrai
// MediaRecorder (voir test_main_harness.js : sources factices).
//     ELECTRON=/chemin/vers/electron node tests/test_main.js
// (FFMPEG=... et FFPROBE=... pour choisir les programmes).
const harness = require('./test_main_harness.js');

if (!process.versions.electron) harness.launch(__filename);

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const STUBS = ['ui/index.html', 'select/select.html', 'draw/overlay.html', 'bar/bar.html', 'cam/cam.html',
  'editor/editor.html'];
const {
  app, electron, fake, media, root, fakeImage, wait, pages, js, waitFor, loaded, probe, sessionDirs, pixel, near,
  DISPLAY, test, run, start,
} = harness.setup((appDir, source) => {
  // copie du code testé avec des pages vides (les vraies pages sont testées par test_main_app.js)
  for (const file of ['main.js', 'preload.js', 'src/main/export.js', 'src/main/recordings.js', 'src/main/fit.js', 'src/common/i18n.js']) {
    fs.mkdirSync(path.dirname(path.join(appDir, file)), { recursive: true });
    fs.copyFileSync(path.join(source, file), path.join(appDir, file));
  }
  for (const page of STUBS) {
    fs.mkdirSync(path.dirname(path.join(appDir, 'src', page)), { recursive: true });
    fs.writeFileSync(path.join(appDir, 'src', page), `<!doctype html><meta charset="utf-8"><title>${page}</title><body>`);
  }
});
const { BrowserWindow, nativeImage } = electron;

// thème mémorisé lors d'un lancement précédent
fs.writeFileSync(path.join(root, 'userData', 'theme'), 'dark');
start();

// Enregistre dans la page deux canvas animés (écran, webcam) et un son de synthèse avec un vrai
// MediaRecorder, comme le fait la fenêtre principale.
const RECORD = `async ({ mime, seconds, resize, pauseMs = 0 }) => {
  const id = await api.recStart();
  const make = (w, h) => { const c = document.createElement('canvas'); c.width = w; c.height = h; return c; };
  const screen = make(640, 360);
  const cam = make(320, 240);
  const paint = (c, color) => { const g = c.getContext('2d'); g.fillStyle = color; g.fillRect(0, 0, c.width, c.height); };
  paint(screen, '#ff0000');
  paint(cam, '#00ff00');
  const audio = new AudioContext({ sampleRate: 48000 });
  const tone = audio.createOscillator();
  tone.frequency.value = 440;
  const out = audio.createMediaStreamDestination();
  tone.connect(out);
  tone.start();
  const stream = screen.captureStream(30);
  stream.addTrack(out.stream.getAudioTracks()[0]);
  const writes = [];
  const track = (source, kind, type) => {
    const recorder = new MediaRecorder(source, { mimeType: type });
    let queue = Promise.resolve();
    recorder.ondataavailable = (e) => {
      if (!e.data.size) return;
      queue = queue.then(async () => api.recWrite(id, kind, new Uint8Array(await e.data.arrayBuffer())));
    };
    const stopped = new Promise((r) => { recorder.onstop = r; });
    recorder.start(200);
    return { recorder, stop: async () => { recorder.stop(); await stopped; await queue; } };
  };
  const tracks = [track(stream, 'screen', mime), track(cam.captureStream(30), 'webcam', mime.replace(',opus', ''))];
  // l'écran change un moment puis reste immobile (cadence variable), la webcam bouge tout le temps
  const started = performance.now();
  let n = 0;
  const timer = setInterval(() => {
    n += 1;
    const t = (performance.now() - started) / 1000;
    if (t < 0.7) paint(screen, n % 2 ? '#ff0000' : '#fe0000');
    paint(cam, n % 2 ? '#00ff00' : '#00fe00');
    if (resize && t > 0.3 && screen.width === 640) { screen.width = 800; screen.height = 450; paint(screen, '#ff0000'); }
  }, 40);
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  let active = 0;
  await sleep(seconds * 500);
  if (pauseMs) {
    active += performance.now() - started;
    tracks.forEach((t) => t.recorder.pause());
    await sleep(pauseMs);
    tracks.forEach((t) => t.recorder.resume());
  }
  const resumed = performance.now();
  await sleep(seconds * 500);
  const durationMs = Math.round(pauseMs ? active + performance.now() - resumed : performance.now() - started);
  clearInterval(timer);
  await Promise.all(tracks.map((t) => t.stop()));
  await audio.close();
  return { id, durationMs };
}`;

const jobFor = (durationMs, patch = {}) => ({
  durationMs, crop: { x: 0, y: 0, w: 1, h: 1 }, hasAudio: true, speed: 1, height: null, fps: 30, ...patch,
});

// ---------- tests ----------

async function tests() {
  const [main] = await loaded('ui/index.html');

  await test('window.api expose toute l’interface, rien de Node dans la page', async () => {
    const names = await js(main, 'Object.keys(window.api).sort()');
    const expected = ['getDisplays', 'selectRegion', 'screenshot', 'openEditor', 'prepareCapture', 'recStart',
      'recWrite', 'recExport', 'recDiscard', 'onExportProgress', 'showInFolder', 'setTheme', 'setLanguage', 'savedLanguage',
      'barOpen', 'barState', 'barClose', 'onBarCommand', 'camShow', 'onCamMoved', 'confirmRestart', 'savePhoto',
      'getBarState', 'onBarState', 'onBarOrientation', 'onBarFlip', 'onDrawLost', 'barCommand', 'barLayout', 'barRotate', 'barHide',
      'barDraw', 'barDrag', 'barDrop',
      'getCam', 'onCam', 'camDrag', 'camScale',
      'getSelectOptions', 'selectDone', 'getDrawRegion', 'setBrush', 'onBrush', 'drawCommand', 'onDrawCommand',
      'getEditorImage', 'editorChanged', 'savePng', 'copyPng'].sort();
    assert.deepEqual(names, expected);
    assert.equal(await js(main, '[typeof require, typeof process, typeof module].join()'), 'undefined,undefined,undefined');
  });

  await test('appels réservés aux autres fenêtres refusés', async () => {
    for (const call of ['api.setBrush({color:"#000000",width:2,mode:"draw"})', 'api.getSelectOptions()',
      'api.selectDone(null)', 'api.getEditorImage()', 'api.getDrawRegion()', 'api.drawCommand("undo")',
      'api.getBarState()', 'api.barCommand("stop")', 'api.barLayout({width:100,height:40})', 'api.barRotate()',
      'api.barHide()', 'api.barDraw(true)', 'api.barDrag(1,1)', 'api.barDrop()', 'api.getCam()', 'api.camDrag(1,1)', 'api.camScale(1.1)']) {
      await assert.rejects(js(main, call), /Appel refusé/, call);
    }
  });

  await test('thème : mémorisé appliqué au démarrage, changement validé, fonds des fenêtres accordés', async () => {
    const { nativeTheme } = electron;
    const dark = `matchMedia('(prefers-color-scheme: dark)').matches`;
    assert.equal(nativeTheme.themeSource, 'dark');
    assert.equal(await js(main, dark), true);
    assert.equal(main.getBackgroundColor().toLowerCase(), '#202020');
    await js(main, `api.setTheme('light')`);
    await waitFor(async () => !(await js(main, dark)), 'page claire');
    await waitFor(() => main.getBackgroundColor().toLowerCase() === '#f3f3f3', 'fond clair');
    assert.equal(fs.readFileSync(path.join(root, 'userData', 'theme'), 'utf8'), 'light');
    await js(main, `api.setTheme('system')`);
    assert.equal(nativeTheme.themeSource, 'system');
    await assert.rejects(js(main, `api.setTheme('rose')`), /Thème inconnu/);
    // la langue choisie dans la fenêtre vaut pour les boîtes de dialogue et les noms de fichiers
    await js(main, `api.setLanguage('en')`);
    assert.equal(fs.readFileSync(path.join(app.getPath('userData'), 'language'), 'utf8'), 'en');
    await assert.rejects(js(main, `api.setLanguage('de')`), /Valeur invalide/);
    await js(main, `api.setLanguage('fr')`);
  });

  await test('getDisplays', async () => {
    const list = await js(main, 'api.getDisplays()');
    assert.ok(list.length >= 1 && list[0].primary && typeof list[0].id === 'string' && list[0].scaleFactor > 0);
    assert.ok(list[0].label.startsWith('Écran 1'));
    return JSON.stringify(list[0]);
  });

  fake.displays = [DISPLAY(111, 0, 1536, 864, 1.25), DISPLAY(222, 1536, 1097, 617, 1.75)];
  const shot = async (id) => js(main, `api.screenshot('${id}').then(async (png) => {
    const image = await createImageBitmap(new Blob([png], { type: 'image/png' }));
    return [image.width, image.height, png.constructor.name];
  })`);

  await test('capture d’écran à la résolution physique (échelles 125 % et 175 %)', async () => {
    fake.sources = [{ display_id: '222', width: 1920, height: 1080 }, { display_id: '111', width: 1920, height: 1080 }];
    assert.deepEqual(await shot('111'), [1920, 1080, 'Uint8Array']);
    assert.deepEqual(fake.thumbnailSizes.at(-1), { width: 1920, height: 1080 });
    assert.deepEqual((await shot('222')).slice(0, 2), [1920, 1080]);
    await assert.rejects(shot('999'), /Écran introuvable/);
  });

  await test('display_id vide ou faux : repli sur le format puis sur le rang', async () => {
    const calls = async () => {
      await js(main, `api.prepareCapture({ displayId: '222', systemAudio: false })`);
      const before = media.calls.length;
      await js(main, `navigator.mediaDevices.getDisplayMedia({ video: true }).then((s) => s.getTracks().forEach((t) => t.stop()), () => {})`);
      assert.equal(media.calls.length, before + 1);
      return media.calls.at(-1).video.id;
    };
    media.grantFrame = main.webContents.mainFrame;
    fake.sources = [{ display_id: '', width: 1920, height: 1080 }, { display_id: '', width: 1920, height: 1080 }];
    assert.equal(await calls(), 'screen:1:0'); // même format : le 2e écran prend la 2e source
    fake.sources = [{ display_id: '', width: 1080, height: 1920 }, { display_id: '', width: 1920, height: 1080 }];
    assert.equal(await calls(), 'screen:1:0'); // formats différents : celle en paysage
    fake.sources = [{ display_id: '222', width: 1920, height: 1080 }, { display_id: '', width: 1920, height: 1080 }];
    assert.equal(await calls(), 'screen:0:0'); // identifiant exact prioritaire
    fake.sources = [];
    await assert.rejects(js(main, `api.prepareCapture({ displayId: '222', systemAudio: false })`), /impossible/);
  });

  await test('getDisplayMedia : refusé sans prepareCapture, une seule fois après, sans « loopback » hors Windows', async () => {
    fake.sources = [{ display_id: '111', width: 1920, height: 1080 }, { display_id: '222', width: 1920, height: 1080 }];
    media.grantFrame = main.webContents.mainFrame;
    const get = (audio) => js(main, `navigator.mediaDevices.getDisplayMedia({ video: true, audio: ${audio} })
      .then((s) => { const r = s.getVideoTracks().length; s.getTracks().forEach((t) => t.stop()); return r; }, (e) => e.name)`);
    assert.notEqual(await get(false), 1);
    assert.equal(media.calls.at(-1), null);
    await js(main, `api.prepareCapture({ displayId: '111', systemAudio: true })`);
    assert.equal(await get(true), 1);
    assert.equal(media.calls.at(-1).video.id, 'screen:0:0');
    assert.equal('audio' in media.calls.at(-1), false);
    assert.notEqual(await get(false), 1);
  });

  await test('getDisplayMedia : « loopback » demandé sous Windows seulement si voulu', async () => {
    Object.defineProperty(process, 'platform', { value: 'win32' });
    try {
      for (const [systemAudio, audio, expected] of [[true, true, 'loopback'], [false, true, undefined],
        [true, false, undefined]]) {
        await js(main, `api.prepareCapture({ displayId: '111', systemAudio: ${systemAudio} })`);
        await js(main, `navigator.mediaDevices.getDisplayMedia({ video: true, audio: ${audio} })
          .then((s) => s.getTracks().forEach((t) => t.stop()), () => {})`);
        assert.equal(media.calls.at(-1).audio, expected);
      }
    } finally {
      Object.defineProperty(process, 'platform', { value: 'linux' });
    }
  });

  await test('getDisplayMedia après un délai sans geste de l’utilisateur', async () => {
    media.grantFrame = main.webContents.mainFrame;
    await wait(5500); // au-delà de l’activation transitoire d’un clic
    const result = await js(main, `api.prepareCapture({ displayId: '111', systemAudio: false })
      .then(() => navigator.mediaDevices.getDisplayMedia({ video: true }))
      .then((s) => { s.getTracks().forEach((t) => t.stop()); return 'accordé'; }, (e) => e.name)`, false);
    return result;
  });

  await test('caméra et micro (factices) : autorisés à la fenêtre principale seulement', async () => {
    const ask = `navigator.mediaDevices.getUserMedia({ audio: true, video: true })
      .then((s) => { s.getTracks().forEach((t) => t.stop()); return 'ok'; }, (e) => e.name)`;
    assert.equal(await js(main, ask), 'ok');
    const labels = await js(main, `navigator.mediaDevices.enumerateDevices().then((d) => d.map((x) => x.label))`);
    assert.ok(labels.some(Boolean), 'libellés des périphériques masqués');
    await js(main, `api.openEditor(Uint8Array.from(atob('${fakeImage(4, 4).toPNG().toString('base64')}'), (c) => c.charCodeAt(0)))`);
    const [editor] = await loaded('editor/editor.html');
    assert.equal(await js(editor, ask), 'NotAllowedError');
    fake.quitAnswers.push(1); // jamais enregistrée : confirmation
    editor.close();
    await wait(100);
  });

  // ----- choix de la zone -----

  const select = (options) => js(main, `window.pending = api.selectRegion(${JSON.stringify(options)}); 0`);
  const result = () => js(main, 'window.pending');

  await test('choix de la zone : une fenêtre par écran, la première réponse les ferme toutes', async () => {
    await select({ shape: 'rect', size: { w: 800, h: 600 } });
    const windows = await loaded('select/select.html', 2);
    await waitFor(() => windows.every((w) => w.isVisible()), 'voiles affichés');
    assert.equal(main.isVisible(), false);
    const options = await Promise.all(windows.map((w) => js(w, 'api.getSelectOptions()')));
    assert.deepEqual(options.map((o) => o.displayId).sort(), ['111', '222']);
    assert.deepEqual(options[0].size, { w: 800, h: 600 });
    assert.equal(options[0].shape, 'rect');
    assert.ok((await js(windows[0], 'api.getDisplays()')).length === 2);
    const second = windows[options.findIndex((o) => o.displayId === '222')];
    js(second, `api.selectDone({ displayId: 'menteur', shape: 'rect', bbox: { x: 0.25, y: 0.5, w: 0.9, h: 0.25 } })`).catch(() => {});
    assert.deepEqual(await result(), { displayId: '222', shape: 'rect', bbox: { x: 0.25, y: 0.5, w: 0.75, h: 0.25 } });
    assert.equal(pages('select/select.html').length, 0);
    assert.equal(main.isVisible(), true);
  });

  await test('choix de la zone : un seul écran demandé, forme libre', async () => {
    await select({ shape: 'free', displayId: '111' });
    const [only] = await loaded('select/select.html');
    js(only, `api.selectDone({ shape: 'free', displayId: '111', bbox: { x: 0, y: 0, w: 0.5, h: 0.5 },
      points: [[0, 0], [0.5, 0], [0.2, 0.5]] })`).catch(() => {});
    const region = await result();
    assert.equal(region.shape, 'free');
    assert.equal(region.points.length, 3);
  });

  await test('choix de la zone : Échap, fermeture, annulation, nouvelle demande, réponse invalide', async () => {
    await select({ shape: 'rect' });
    let windows = await loaded('select/select.html', 2);
    windows[0].webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Escape' });
    assert.equal(await result(), null);
    await select({ shape: 'rect' });
    windows = await loaded('select/select.html', 2);
    windows[1].close();
    assert.equal(await result(), null);
    await select({ shape: 'rect' });
    windows = await loaded('select/select.html', 2);
    js(windows[0], 'api.selectDone(null)').catch(() => {});
    assert.equal(await result(), null);
    await js(main, `window.first = api.selectRegion({ shape: 'rect' }); window.pending = api.selectRegion({ shape: 'free' }); 0`);
    assert.equal(await js(main, 'window.first'), null);
    windows = await loaded('select/select.html', 2);
    js(windows[0], `api.selectDone({ shape: 'rect', bbox: { x: 0, y: 0, w: 0, h: 0 } })`).catch(() => {});
    assert.equal(await result(), null);
    assert.equal(pages('select/select.html').length, 0);
    await assert.rejects(js(main, `api.selectRegion({ shape: 'rond' })`), /Forme invalide/);
  });

  // ----- barre d'enregistrement et vignette -----

  const screenRect = (id) => fake.displays.find((d) => d.id === id).bounds;
  const REGION = { displayId: '111', shape: 'rect', bbox: { x: 0.1, y: 0.1, w: 0.5, h: 0.5 } };
  // zone en coordonnées d'écran
  const zoneOf = (region) => {
    const b = screenRect(Number(region.displayId));
    const { x, y, w, h } = region.bbox;
    return { x: b.x + x * b.width, y: b.y + y * b.height, width: w * b.width, height: h * b.height };
  };
  const inside = (win, region, label) => {
    const b = win.getBounds();
    const z = zoneOf(region);
    assert.ok(b.x >= z.x - 1 && b.y >= z.y - 1 && b.x + b.width <= z.x + z.width + 1
      && b.y + b.height <= z.y + z.height + 1, `${label} : vignette ${JSON.stringify(b)} hors de ${JSON.stringify(z)}`);
  };
  const STATE = { elapsed: 1234, paused: false, busy: false, mic: false, system: false, cam: true, notice: '' };
  const CAM = { rect: { x: 0.7, y: 0.7, w: 0.2, h: 0.2 }, deviceId: '', shape: 'rect', mirror: false };
  const openBar = (region = REGION, cam = CAM, state = STATE) => js(main,
    `api.barOpen(${JSON.stringify({ region, state, cam })})`);
  const listen = (win, code) => js(win, code);
  const windowsOf = () => ['bar/bar.html', 'cam/cam.html', 'draw/overlay.html'].map((p) => pages(p).length).join();
  const parts = async (cam = true) => {
    const [bar] = await loaded('bar/bar.html');
    const camWin = cam ? (await loaded('cam/cam.html'))[0] : null;
    if (camWin) await waitFor(() => camWin.isVisible(), 'vignette affichée');
    return [bar, camWin];
  };
  // ouvre la barre et lui donne sa taille, comme le fait la vraie page
  const openSized = async (region, cam = CAM, size = { width: 400, height: 48 }) => {
    await openBar(region, cam);
    const [bar, camWin] = await parts(Boolean(cam));
    await js(bar, `api.barLayout(${JSON.stringify(size)})`);
    await waitFor(() => bar.isVisible(), 'barre affichée');
    return [bar, camWin];
  };
  const closeBarNow = async () => {
    await js(main, 'api.barClose()');
    await waitFor(() => windowsOf() === '0,0,0', 'tout fermé');
  };

  await test('barre : ouverture (fenêtre principale masquée, barre hors capture, vignette filmée)', async () => {
    assert.equal(main.isVisible(), true);
    await openBar();
    const [bar, cam] = await parts();
    assert.equal(main.isVisible(), false);
    assert.equal(fake.protected.get(bar.id), true, 'barre sans protection de contenu');
    assert.notEqual(fake.protected.get(cam.id), true, 'vignette protégée : elle ne serait pas filmée');
    assert.deepEqual(fake.onTop.get(bar.id), [true, 'screen-saver']);
    assert.deepEqual(fake.onTop.get(cam.id), [true, 'screen-saver']);
    assert.equal(cam.isFocusable(), false);
    assert.deepEqual(await js(bar, 'api.getBarState()'), { state: { ...STATE, canHide: true }, orientation: 'h', flip: false });
    assert.deepEqual([...fake.shortcuts.keys()], ['Control+Shift+F9']);
    assert.deepEqual(await js(cam, 'api.getCam()'), { deviceId: '', shape: 'rect', mirror: false });
    // sans barLayout de la page : affichée quand même
    await waitFor(() => bar.isVisible(), 'barre affichée sans barLayout', 4000);
    inside(cam, REGION, 'ouverture');
    const z = zoneOf(REGION);
    const b = cam.getBounds();
    assert.ok(Math.abs(b.x - (z.x + 0.7 * z.width)) <= 1 && Math.abs(b.y - (z.y + 0.7 * z.height)) <= 1
      && Math.abs(b.width - 0.2 * z.width) <= 1 && Math.abs(b.height - 0.2 * z.height) <= 1, JSON.stringify(b));
    await closeBarNow();
  });

  await test('barre : chaque commande est relayée à la page principale ; état nettoyé et relayé', async () => {
    const [bar] = await openSized(REGION);
    await listen(main, 'window.cmds = []; window.offCmd = api.onBarCommand((c) => cmds.push(c)); 0');
    const commands = ['stop', 'pause', 'mic', 'system', 'cam', 'restart', 'photo'];
    for (const c of commands) await js(bar, `api.barCommand('${c}')`);
    await waitFor(async () => (await js(main, 'cmds.length')) === commands.length, 'commandes reçues');
    assert.deepEqual(await js(main, 'cmds'), commands);
    await assert.rejects(js(bar, `api.barCommand('quit')`), /inconnue/);
    await js(main, 'offCmd()');

    await listen(bar, 'window.states = []; api.onBarState((s) => states.push(s)); 0');
    await js(main, `api.barState(${JSON.stringify({ ...STATE, elapsed: -5, paused: 'oui', busy: 1, mic: true,
      notice: 'x'.repeat(500), autre: 1 })})`);
    await waitFor(async () => (await js(bar, 'states.length')) === 1, 'état reçu');
    const [state] = await js(bar, 'states');
    assert.deepEqual(state, { elapsed: 0, paused: false, busy: false, mic: true, system: false, cam: true,
      notice: 'x'.repeat(300), canHide: true });
    await assert.rejects(js(main, `api.barState({ elapsed: 'a' })`), /invalide/);
    await assert.rejects(js(main, `api.barState(null)`), /invalide/);
    await closeBarNow();
    await js(main, `api.barState(${JSON.stringify(STATE)})`); // sans barre : sans effet
  });

  await test('barre glissée : elle suit le geste, garde la taille demandée en route et repart après un geste perdu', async () => {
    await openBar();
    const [bar] = await parts();
    await js(bar, 'api.barLayout({ width: 400, height: 46 })');
    const a = bar.getBounds();
    await js(bar, 'api.barDrag(30, 200)');
    assert.deepEqual(bar.getBounds(), { ...a, x: a.x + 30, y: a.y + 200 });
    await js(bar, 'api.barLayout({ width: 400, height: 92 })'); // un message apparaît pendant le geste
    await js(bar, 'api.barDrag(30, 200)');
    assert.deepEqual(bar.getBounds(), { x: a.x + 30, y: a.y + 200, width: 400, height: 92 });
    await js(bar, 'api.barDrop()');
    // sans lâcher : masquer la barre abandonne le geste, le suivant repart de la place actuelle
    await js(bar, 'api.barDrag(10, 10)');
    const b = bar.getBounds();
    await js(main, 'api.barClose()');
    await openBar();
    const [next] = await parts();
    const c = next.getBounds();
    await js(next, 'api.barDrag(5, 5)');
    assert.deepEqual(next.getBounds(), { ...c, x: c.x + 5, y: c.y + 5 }, JSON.stringify(b));
    await js(next, 'api.barDrop()');
    await js(main, 'api.barClose()');
  });

  await test('barre : taille demandée par la page, centrée en haut, bord le plus proche gardé, dans l’écran', async () => {
    await openBar();
    const [bar] = await parts();
    await js(bar, 'api.barLayout({ width: 400.4, height: 47.6 })');
    const area = fake.displays[0].workArea;
    assert.deepEqual(bar.getContentBounds(), { x: Math.round((area.width - 401) / 2), y: area.y + 8, width: 401, height: 48 });
    assert.equal(bar.isVisible(), true);
    bar.setBounds({ x: area.width - 401 - 10, y: area.height - 46 - 10, width: 401, height: 46 });
    bar.emit('moved'); // le côté de la rangée se décide quand on lâche la barre
    await wait(80);
    await js(bar, 'api.barLayout({ width: 300, height: 200 })');
    assert.deepEqual(bar.getContentBounds(), { x: area.width - 10 - 300, y: area.height - 10 - 200, width: 300, height: 200 });
    // trop grand pour la place : ramené dans la zone de travail
    bar.setBounds({ x: 5, y: 600, width: 300, height: 200 });
    await js(bar, 'api.barLayout({ width: 50, height: 500 })');
    const b = bar.getContentBounds();
    assert.ok(b.x >= 0 && b.y >= 0 && b.y + b.height <= area.height && b.x + b.width <= area.width, JSON.stringify(b));
    for (const bad of ['{ width: NaN, height: 40 }', '{ width: "9", height: 40 }', 'null']) {
      await assert.rejects(js(bar, `api.barLayout(${bad})`), /invalide/, bad);
    }
    await closeBarNow();
  });

  await test('barre : orientation après déplacement près d’un bord, et bouton « pivoter »', async () => {
    const [bar] = await openSized(REGION);
    await listen(bar, 'window.turns = []; api.onBarOrientation((o) => turns.push(o)); 0');
    const area = fake.displays[0].workArea;
    const moveTo = async (x, y, width = 48, height = 48) => {
      bar.setBounds({ x, y, width, height });
      bar.emit('moved'); // Electron ne l'émet que sous Windows et macOS
      await wait(80);
      return (await js(bar, 'api.getBarState()')).orientation;
    };
    const midY = Math.round(area.height / 2);
    const midX = Math.round(area.width / 2);
    assert.equal(await moveTo(0, midY), 'v', 'bord gauche');
    assert.equal(await moveTo(midX, 5), 'h', 'bord haut');
    assert.equal(await moveTo(midX, midY), 'h', 'milieu : inchangée');
    assert.equal(await moveTo(area.width - 48 - 79, midY), 'v', 'à 79 px du bord droit');
    assert.equal(await moveTo(midX, midY), 'v', 'milieu : inchangée');
    assert.equal(await moveTo(midX, area.height - 48), 'h', 'bord bas');
    assert.equal(await moveTo(81, midY), 'h', 'à 81 px : inchangée');
    assert.equal(await moveTo(3, 40), 'v', 'coin : le bord le plus proche');
    assert.equal(await moveTo(40, 3), 'h', 'coin : le bord le plus proche');
    await js(bar, 'api.barRotate()');
    assert.equal((await js(bar, 'api.getBarState()')).orientation, 'v');
    assert.equal(await moveTo(midX, midY), 'v', 'rotation gardée loin des bords');
    await js(bar, 'api.barRotate()');
    assert.equal((await js(bar, 'api.getBarState()')).orientation, 'h');
    const turns = await js(bar, 'turns');
    assert.deepEqual(turns, ['v', 'h', 'v', 'h', 'v', 'h', 'v', 'h']);
    await closeBarNow();
    return turns.join(' ');
  });

  await test('barre : lâchée en bas ou à droite, la rangée principale reste en place quand le panneau grandit', async () => {
    const [bar] = await openSized(REGION, CAM, { width: 465, height: 46 });
    await listen(bar, 'window.flips = []; api.onBarFlip((f) => flips.push(f)); 0');
    const area = fake.displays[0].workArea;
    const drop = async (x, y) => {
      bar.setBounds({ ...bar.getBounds(), x, y });
      bar.emit('moved');
      await wait(80);
    };
    const layout = async (width, height) => {
      await js(bar, `api.barLayout({ width: ${width}, height: ${height} })`);
      return bar.getBounds();
    };
    const mid = Math.round(area.height / 2);
    // juste sous le milieu, panneau replié : la rangée (en haut de la fenêtre) ne doit pas bouger
    await drop(700, mid + 10);
    assert.equal((await js(bar, 'api.getBarState()')).flip, true);
    let b = await layout(465, 92);
    assert.equal(b.y + b.height, mid + 10 + 46, 'pinceau ouvert : la rangée, en bas, n’a pas bougé');
    b = await layout(465, 46);
    assert.equal(b.y, mid + 10, 'pinceau refermé');
    // en haut avec le panneau ouvert, puis lâchée en bas : la fenêtre se recale autour de la rangée lâchée
    await drop(700, 300);
    assert.equal((await js(bar, 'api.getBarState()')).flip, false);
    await layout(465, 236);
    await drop(700, area.height - 260);
    b = bar.getBounds();
    assert.equal(b.y + b.height, area.height - 260 + 46, 'rangée restée où elle a été lâchée');
    assert.equal((await js(bar, 'api.getBarState()')).flip, true);
    // remontée en haut : la rangée (en bas de la fenêtre) repasse en haut, au même endroit
    await drop(700, 100);
    b = bar.getBounds();
    assert.equal(b.y, 100 + 236 - 46);
    assert.equal((await js(bar, 'api.getBarState()')).flip, false);
    assert.deepEqual(await js(bar, 'flips'), [true, false, true, false]);
    await closeBarNow();
  });

  await test('barre : déplacée hors de l’écran, elle y est ramenée', async () => {
    const [bar] = await openSized(REGION, CAM, { width: 400, height: 48 });
    const area = fake.displays[0].workArea;
    for (const [x, y] of [[-200, 300], [area.width - 100, 300], [500, -30], [500, area.height - 10], [-50, -50],
      [area.width, area.height]]) {
      bar.setBounds({ x, y, width: 400, height: 48 });
      bar.emit('moved');
      await wait(80);
      const b = bar.getBounds();
      assert.ok(b.x >= 0 && b.y >= 0 && b.x + b.width <= area.width && b.y + b.height <= area.height,
        `déposée en ${x},${y} : ${JSON.stringify(b)}`);
    }
    await closeBarNow();
  });

  // point dans un polygone (règle pair-impair), indépendant de fit.js
  const within = ([x, y], polygon) => polygon.reduce((odd, [ax, ay], i) => {
    const [bx, by] = polygon[(i + 1) % polygon.length];
    return (ay > y) !== (by > y) && x < ax + (y - ay) / (by - ay) * (bx - ax) ? !odd : odd;
  }, false);
  // vignette entièrement dans le tracé, à la tolérance d'arrondi près
  const inLasso = (win, region, circle, label) => {
    const screen = screenRect(Number(region.displayId));
    const polygon = region.points.map(([x, y]) => [screen.x + x * screen.width, screen.y + y * screen.height]);
    const b = win.getBounds();
    const t = 2;
    const points = [];
    for (let i = 0; i < 48; i++) {
      if (circle) {
        const a = 2 * Math.PI * i / 48;
        points.push([b.x + b.width / 2 + (b.width / 2 - t) * Math.cos(a),
          b.y + b.height / 2 + (b.height / 2 - t) * Math.sin(a)]);
      } else {
        const k = (i % 12) / 12;
        points.push([[b.x + t + k * (b.width - 2 * t), b.y + t], [b.x + b.width - t, b.y + t + k * (b.height - 2 * t)],
          [b.x + b.width - t - k * (b.width - 2 * t), b.y + b.height - t],
          [b.x + t, b.y + b.height - t - k * (b.height - 2 * t)]][Math.floor(i / 12)]);
      }
    }
    const out = points.filter((point) => !within(point, polygon));
    assert.equal(out.length, 0, `${label} : vignette ${JSON.stringify(b)} coupée par le tracé en ${out.length} points`);
  };
  const lasso = (points, displayId = '111') => {
    const xs = points.map((p) => p[0]);
    const ys = points.map((p) => p[1]);
    const x = Math.min(...xs);
    const y = Math.min(...ys);
    return { displayId, shape: 'free', points, bbox: { x, y, w: Math.max(...xs) - x, h: Math.max(...ys) - y } };
  };
  const LASSOS = {
    triangle: lasso([[0.1, 0.1], [0.9, 0.1], [0.1, 0.9]]),
    'ovale (400 points)': lasso(Array.from({ length: 400 }, (_, i) => [0.5 + 0.4 * Math.cos(i * Math.PI / 200),
      0.5 + 0.35 * Math.sin(i * Math.PI / 200)])),
    'en L': lasso([[0.1, 0.1], [0.45, 0.1], [0.45, 0.55], [0.9, 0.55], [0.9, 0.9], [0.1, 0.9]]),
    'souris très dense (5000 points) sur le 2e écran': lasso(Array.from({ length: 5000 }, (_, i) =>
      [0.5 + 0.45 * Math.cos(i * Math.PI / 2500), 0.5 + 0.45 * Math.sin(i * Math.PI / 2500)]), '222'),
  };

  await test('zone libre : la vignette reste dans le tracé (départ, glisser, agrandir)', async () => {
    const timing = [];
    for (const [name, region] of Object.entries(LASSOS)) {
      for (const shape of ['rect', 'circle']) {
        const label = `${name}, ${shape}`;
        // départ demandé dans le coin bas droit de la boîte, le plus souvent hors du tracé
        const [, cam] = await openSized(region, { ...CAM, shape, rect: { x: 0.78, y: 0.78, w: 0.22, h: 0.22 } });
        await wait(150);
        inside(cam, region, label);
        inLasso(cam, region, shape === 'circle', `${label}, départ`);
        const started = Date.now();
        const steps = [[40, 0], [0, 40], [-40, 0], [0, -40], [30, 30], [-30, -30], [30, -30], [-30, 30]];
        for (const [dx, dy] of steps) {
          for (let i = 0; i < 25; i++) await js(cam, `api.camDrag(${dx}, ${dy})`);
          inLasso(cam, region, shape === 'circle', `${label}, glissée de ${dx},${dy}`);
        }
        const before = cam.getBounds();
        for (let i = 0; i < 40; i++) await js(cam, 'api.camScale(1.08)');
        inLasso(cam, region, shape === 'circle', `${label}, agrandie`);
        assert.ok(cam.getBounds().width >= before.width, `${label} : rétrécie en l’agrandissant`);
        for (let i = 0; i < 40; i++) await js(cam, 'api.camScale(0.9)');
        inLasso(cam, region, shape === 'circle', `${label}, réduite`);
        await js(cam, 'api.camDrag(100000, 100000)'); // grand saut : jamais dehors
        inLasso(cam, region, shape === 'circle', `${label}, grand saut`);
        timing.push((Date.now() - started) / 280);
        await closeBarNow();
      }
    }
    return `au plus ${Math.max(...timing).toFixed(1)} ms par déplacement`;
  });

  await test('zone libre : un glissement le long d’un bord oblique continue d’avancer', async () => {
    const region = LASSOS.triangle;
    const [, cam] = await openSized(region, { ...CAM, rect: { x: 0, y: 0, w: 0.2, h: 0.2 } });
    for (let i = 0; i < 100; i++) await js(cam, 'api.camDrag(10, 0)');
    const right = cam.getBounds();
    for (let i = 0; i < 100; i++) await js(cam, 'api.camDrag(0, 10)');
    inLasso(cam, region, false, 'contre le bord oblique');
    for (let i = 0; i < 100; i++) await js(cam, 'api.camDrag(-10, 10)');
    const left = cam.getBounds();
    inLasso(cam, region, false, 'en bas à gauche');
    assert.ok(left.y > right.y + 100 && left.x < right.x - 100, `${JSON.stringify(right)} puis ${JSON.stringify(left)}`);
    await closeBarNow();
  });

  await test('vignette perdue : « camLost » ; barre perdue : « barLost » ; rien quand on la demande', async () => {
    await listen(main, 'window.lostCmds = []; window.offLost = api.onBarCommand((c) => lostCmds.push(c)); 0');
    const got = async (expected, label) => {
      await waitFor(async () => (await js(main, 'lostCmds.length')) >= expected.length, label, 15000);
      await wait(200);
      assert.deepEqual(await js(main, 'lostCmds'), expected, label);
    };
    let [, cam] = await openSized(REGION);
    await js(main, 'api.camShow(null)');
    await openBar(REGION);
    await openBar(REGION, null);
    await openBar(REGION);
    await closeBarNow();
    await got([], 'fermetures demandées');
    [, cam] = await openSized(REGION);
    cam.close();
    await got(['camLost'], 'vignette fermée');
    await js(main, `api.camShow(${JSON.stringify(CAM)})`);
    [cam] = await loaded('cam/cam.html');
    await waitFor(() => cam.isVisible(), 'vignette');
    cam.webContents.forcefullyCrashRenderer();
    await got(['camLost', 'camLost'], 'vignette plantée');
    await waitFor(() => pages('cam/cam.html').length === 0, 'vignette détruite');
    const [bar] = await loaded('bar/bar.html');
    bar.close();
    await got(['camLost', 'camLost', 'barLost'], 'barre fermée');
    await js(main, 'offLost()');
  });

  await test('barre : masquer, Ctrl+Maj+F9, relance de l’application ; raccourci refusé', async () => {
    const [bar] = await openSized(REGION);
    await js(bar, 'api.barHide()');
    assert.equal(bar.isVisible(), false);
    assert.equal(main.isVisible(), false);
    await js(bar, 'api.barLayout({ width: 200, height: 48 })'); // la page se redimensionne : reste masquée
    assert.equal(bar.isVisible(), false);
    // moveTop réafficherait la barre sous Windows : jamais sur une fenêtre masquée
    const raised = [];
    const moveTop = BrowserWindow.prototype.moveTop;
    BrowserWindow.prototype.moveTop = function spy() { raised.push(this.id); return moveTop.call(this); };
    try {
      await js(bar, 'api.barDraw(true)');
      await js(bar, `api.setBrush({ color: '#ff3b30', width: 5, mode: 'draw' })`);
      await js(bar, 'api.barDraw(false)');
      assert.ok(!raised.includes(bar.id), `barre masquée remontée : ${raised}`);
      assert.equal(bar.isVisible(), false);
    } finally {
      BrowserWindow.prototype.moveTop = moveTop;
    }
    fake.shortcuts.get('Control+Shift+F9')();
    assert.equal(bar.isVisible(), true);
    fake.shortcuts.get('Control+Shift+F9')();
    assert.equal(bar.isVisible(), false);
    app.emit('second-instance', {}, [], '');
    assert.equal(bar.isVisible(), true, 'relancer l’application ramène la barre');
    assert.equal(main.isVisible(), false);
    await closeBarNow();
    assert.equal(fake.shortcuts.size, 0, 'raccourci resté inscrit');
    fake.shortcutTaken = true;
    try {
      const [other] = await openSized(REGION);
      assert.equal((await js(other, 'api.getBarState()')).state.canHide, false);
      await js(other, 'api.barHide()');
      assert.equal(other.isVisible(), true, 'masquée sans moyen de la réafficher');
      await closeBarNow();
    } finally {
      fake.shortcutTaken = false;
    }
  });

  await test('vignette : glisser, molette et coin : toujours entière dans la zone, proportions gardées', async () => {
    for (const region of [REGION, { displayId: '222', shape: 'rect', bbox: { x: 0.6, y: 0.5, w: 0.4, h: 0.5 } }]) {
      const [, cam] = await openSized(region);
      const z = zoneOf(region);
      await listen(main, 'window.moved = []; window.offMoved = api.onCamMoved((r) => moved.push(r)); 0');
      const checked = async (code, label) => {
        const n = await js(main, 'moved.length');
        await js(cam, code);
        await waitFor(async () => (await js(main, 'moved.length')) > n, `camMoved ${label}`);
        inside(cam, region, label);
        const r = await js(main, 'moved.at(-1)');
        const b = cam.getBounds();
        assert.ok(Math.abs(r.x * z.width + z.x - b.x) <= 1 && Math.abs(r.y * z.height + z.y - b.y) <= 1
          && Math.abs(r.w * z.width - b.width) <= 1 && Math.abs(r.h * z.height - b.height) <= 1,
        `${label} : camMoved ${JSON.stringify(r)} / ${JSON.stringify(b)}`);
        assert.ok(r.x >= -1e-9 && r.y >= -1e-9 && r.x + r.w <= 1 + 1e-9 && r.y + r.h <= 1 + 1e-9, JSON.stringify(r));
        return b;
      };
      const ratio = (b) => b.width / b.height;
      const start = cam.getBounds();
      let b = await checked('api.camDrag(100000, 100000)', 'bas droite');
      assert.ok(Math.abs(b.x + b.width - (z.x + z.width)) <= 1 && Math.abs(b.y + b.height - (z.y + z.height)) <= 1);
      b = await checked('api.camDrag(-100000, -100000)', 'haut gauche');
      assert.ok(Math.abs(b.x - z.x) <= 1 && Math.abs(b.y - z.y) <= 1);
      for (let i = 0; i < 10; i++) await js(cam, 'api.camDrag(0.4, 0.4)'); // pas d'arrondi accumulé
      assert.ok(Math.abs(cam.getBounds().x - b.x - 4) <= 1, `dérive : ${cam.getBounds().x - b.x}`);
      for (let i = 0; i < 12; i++) b = await checked('api.camScale(100)', 'agrandie');
      assert.ok(Math.abs(b.width - z.width) <= 1 || Math.abs(b.height - z.height) <= 1, JSON.stringify(b));
      assert.ok(Math.abs(ratio(b) - ratio(start)) < 0.05, `proportions ${ratio(b)} / ${ratio(start)}`);
      for (let i = 0; i < 14; i++) b = await checked('api.camScale(0.01)', 'réduite');
      assert.equal(b.width, 48, `largeur minimale : ${b.width}`);
      for (const bad of ['api.camDrag(NaN, 0)', 'api.camDrag("1", 0)', 'api.camScale(Infinity)', 'api.camScale()']) {
        await assert.rejects(js(cam, bad), /invalide/, bad);
      }
      await js(main, 'offMoved()');
      await closeBarNow();
    }
    // rectangle hors zone ou plus grand : ramené dedans
    const [, cam] = await openSized(REGION, { ...CAM, rect: { x: 5, y: -3, w: 9, h: 0.5 }, shape: 'circle', mirror: true });
    inside(cam, REGION, 'rectangle invalide ramené');
    assert.deepEqual(await js(cam, 'api.getCam()'), { deviceId: '', shape: 'circle', mirror: true });
    await assert.rejects(js(main, `api.camShow({ rect: { x: 'a', y: 0, w: 1, h: 1 } })`), /invalide/);
    await closeBarNow();
  });

  await test('vignette : camShow change, ferme et recrée ; zone minuscule', async () => {
    const [, cam] = await openSized(REGION);
    await listen(cam, 'window.got = []; api.onCam((c) => got.push(c)); 0');
    await js(main, `api.camShow(${JSON.stringify({ ...CAM, shape: 'circle', deviceId: 'abc' })})`);
    await waitFor(async () => (await js(cam, 'got.length')) === 1, 'réglages reçus');
    assert.deepEqual(await js(cam, 'got[0]'), { deviceId: 'abc', shape: 'circle', mirror: false });
    await js(main, 'api.camShow(null)');
    await waitFor(() => pages('cam/cam.html').length === 0, 'vignette fermée');
    assert.equal(pages('bar/bar.html').length, 1);
    await js(main, `api.camShow(${JSON.stringify(CAM)})`);
    const [again] = await loaded('cam/cam.html');
    await waitFor(() => again.isVisible(), 'vignette recréée');
    inside(again, REGION, 'recréée');
    await closeBarNow();
    const tiny = { displayId: '111', shape: 'rect', bbox: { x: 0.5, y: 0.5, w: 0.02, h: 0.02 } };
    const [, small] = await openSized(tiny);
    inside(small, tiny, 'zone minuscule');
    await js(small, 'api.camDrag(500, 500)');
    inside(small, tiny, 'zone minuscule déplacée');
    await closeBarNow();
  });

  await test('pinceau : calque sous la vignette et la barre, réglages et commandes venant de la barre', async () => {
    const [bar, cam] = await openSized(REGION);
    const order = [];
    const moveTop = BrowserWindow.prototype.moveTop;
    BrowserWindow.prototype.moveTop = function spy() { order.push(this.id); return moveTop.call(this); };
    try {
      await js(bar, 'api.barDraw(true)');
      const [overlay] = await loaded('draw/overlay.html');
      await waitFor(() => overlay.isVisible(), 'calque affiché');
      assert.deepEqual(order.slice(-2), [cam.id, bar.id], 'vignette puis barre remontées au-dessus du calque');
      assert.notEqual(fake.protected.get(overlay.id), true, 'calque protégé : les dessins ne seraient pas filmés');
      assert.equal(overlay.isFocusable(), false);
      assert.equal(fake.mouseIgnored.at(-1), true);
      assert.deepEqual(await js(overlay, 'api.getDrawRegion()'), REGION);
      await js(overlay, `window.got = []; api.onBrush((b) => got.push(b)); api.onDrawCommand((c) => got.push(c)); 0`);
      await js(bar, `api.setBrush({ color: '#0a84ff', width: 12, mode: 'draw' })`);
      assert.equal(fake.mouseIgnored.at(-1), false);
      await js(bar, `api.drawCommand('undo')`);
      await js(bar, `api.setBrush({ color: '#123456', width: 12, mode: 'pass' })`);
      assert.equal(fake.mouseIgnored.at(-1), true);
      await js(bar, `api.drawCommand('clear')`);
      await wait(100);
      assert.deepEqual((await js(overlay, 'window.got')).map((g) => g.mode ?? g), ['draw', 'undo', 'pass', 'clear']);
      await assert.rejects(js(bar, `api.setBrush({ color: 'red', width: 1, mode: 'draw' })`), /invalide/);
      await assert.rejects(js(bar, `api.drawCommand('exit')`), /inconnue/);
      // la vignette recréée pendant que le calque est ouvert reste au-dessus
      await js(main, 'api.camShow(null)');
      order.length = 0;
      await js(main, `api.camShow(${JSON.stringify(CAM)})`);
      const [fresh] = await loaded('cam/cam.html');
      await waitFor(() => fresh.isVisible(), 'vignette');
      assert.deepEqual(order.slice(-2), [fresh.id, bar.id]);
      await js(bar, 'api.barDraw(false)');
      await waitFor(() => pages('draw/overlay.html').length === 0, 'calque fermé');
      // activé deux fois : un seul calque ; désactivé avant la fin du chargement : aucune erreur
      assert.equal(await js(bar, `Promise.all([api.barDraw(true), api.barDraw(true)]).then(() => 'ok', (e) => e.message)`), 'ok');
      await waitFor(() => pages('draw/overlay.html').length === 1, 'un calque');
      await js(bar, 'api.barDraw(false)');
      assert.equal(await js(bar, `Promise.all([api.barDraw(true), api.barDraw(false)]).then(() => 'ok', (e) => e.message)`), 'ok');
      await waitFor(() => pages('draw/overlay.html').length === 0, 'aucun calque');
    } finally {
      BrowserWindow.prototype.moveTop = moveTop;
    }
    await closeBarNow();
  });

  await test('calque fermé ou planté tout seul : la barre est prévenue (drawLost), et seulement alors', async () => {
    const [bar] = await openSized(REGION);
    await js(bar, 'window.lost = 0; api.onDrawLost(() => { lost += 1; }); 0');
    const count = async (expected, label) => {
      await waitFor(async () => (await js(bar, 'lost')) >= expected, label, 15000);
      await wait(200);
      assert.equal(await js(bar, 'lost'), expected, label);
    };
    const show = async () => {
      await js(bar, 'api.barDraw(true)');
      return (await loaded('draw/overlay.html'))[0];
    };
    await show();
    await show(); // remplacé par un neuf
    await js(bar, 'api.barDraw(false)');
    await count(0, 'fermeture demandée');
    (await show()).close();
    await count(1, 'calque fermé');
    (await show()).webContents.forcefullyCrashRenderer();
    await count(2, 'calque planté');
    await waitFor(() => pages('draw/overlay.html').length === 0, 'calque détruit');
    await show();
    await closeBarNow(); // la barre part avec le calque : rien à signaler
  });

  await test('barClose : tout est fermé, fenêtre principale réaffichée ; sans effet la seconde fois', async () => {
    const [bar] = await openSized(REGION);
    await js(bar, 'api.barDraw(true)');
    await loaded('draw/overlay.html');
    main.minimize();
    await js(main, 'api.barClose()');
    await waitFor(() => windowsOf() === '0,0,0', 'tout fermé');
    assert.equal(main.isVisible(), true);
    assert.equal(main.isMinimized(), false);
    assert.equal(fake.shortcuts.size, 0);
    await js(main, 'api.barClose()');
  });

  await test('barre fermée ou plantée : fenêtre principale réaffichée ; calque fermé seul : la barre reste', async () => {
    for (const how of ['close', 'crash']) {
      const [bar] = await openSized(REGION);
      await js(bar, 'api.barDraw(true)');
      await loaded('draw/overlay.html');
      assert.equal(main.isVisible(), false);
      if (how === 'close') bar.close(); else bar.webContents.forcefullyCrashRenderer();
      await waitFor(() => windowsOf() === '0,0,0', `tout fermé (${how})`, 15000);
      await waitFor(() => main.isVisible(), `fenêtre principale (${how})`);
      assert.equal(fake.shortcuts.size, 0);
    }
    const [bar, cam] = await openSized(REGION);
    await js(bar, 'api.barDraw(true)');
    (await loaded('draw/overlay.html'))[0].close();
    await waitFor(() => pages('draw/overlay.html').length === 0, 'calque fermé');
    cam.close();
    await waitFor(() => pages('cam/cam.html').length === 0, 'vignette fermée');
    await wait(200);
    assert.equal(windowsOf(), '1,0,0');
    assert.equal(main.isVisible(), false);
    await js(bar, 'api.barDraw(true)');
    await waitFor(() => pages('draw/overlay.html').length === 1, 'calque recréé');
    await closeBarNow();
  });

  await test('écran de la zone débranché : barre et vignette fermées, fenêtre principale réaffichée', async () => {
    await openSized({ ...REGION, displayId: '222' });
    const [first, second] = fake.displays;
    fake.displays = [first];
    electron.screen.emit('display-removed', {}, second);
    await waitFor(() => windowsOf() === '0,0,0', 'tout fermé');
    await waitFor(() => main.isVisible(), 'fenêtre principale');
    fake.displays = [first, second];
    // un autre écran débranché ne gêne pas
    await openSized(REGION);
    fake.displays = [first];
    electron.screen.emit('display-removed', {}, second);
    await wait(200);
    assert.equal(windowsOf(), '1,1,0');
    fake.displays = [first, second];
    await closeBarNow();
  });

  await test('recommencer (barOpen à nouveau) : même barre, dessins effacés, vignette replacée', async () => {
    const [bar] = await openSized(REGION);
    await js(bar, 'api.barDraw(true)');
    const [overlay] = await loaded('draw/overlay.html');
    await waitFor(() => overlay.isVisible(), 'calque');
    await js(overlay, `window.got = []; api.onDrawCommand((c) => got.push(c)); 0`);
    await js(bar, `window.states = []; api.onBarState((s) => states.push(s)); 0`);
    bar.setBounds({ x: 40, y: 500, width: 400, height: 48 });
    await openBar(REGION, { ...CAM, rect: { x: 0, y: 0, w: 0.2, h: 0.2 } }, { ...STATE, elapsed: 0 });
    await waitFor(async () => (await js(overlay, 'got.length')) === 1, 'effacement');
    assert.deepEqual(await js(overlay, 'got'), ['clear']);
    await waitFor(async () => (await js(bar, 'states.length')) >= 1, 'état');
    assert.equal(await js(bar, 'states.at(-1).elapsed'), 0);
    assert.equal(bar.isDestroyed(), false);
    assert.equal(pages('bar/bar.html')[0].id, bar.id);
    assert.deepEqual(bar.getBounds(), { x: 40, y: 500, width: 400, height: 48 }, 'barre déplacée');
    const [cam] = await loaded('cam/cam.html');
    const z = zoneOf(REGION);
    assert.ok(Math.abs(cam.getBounds().x - z.x) <= 1 && Math.abs(cam.getBounds().y - z.y) <= 1);
    assert.equal(main.isVisible(), false);
    await openBar(REGION, null, { ...STATE, cam: false });
    await waitFor(() => pages('cam/cam.html').length === 0, 'vignette retirée');
    await openBar({ ...REGION, displayId: '222' });
    await waitFor(() => bar.isDestroyed(), 'nouvelle barre sur l’autre écran');
    const [other] = await parts();
    await waitFor(() => other.isVisible(), 'affichée', 4000);
    assert.ok(other.getBounds().x >= 1536, JSON.stringify(other.getBounds()));
    assert.equal(pages('draw/overlay.html').length, 0);
    await closeBarNow();
  });

  await test('demande de recommencer : boîte modale sur la barre, réponse rendue', async () => {
    const [bar] = await openSized(REGION);
    const ask = async (response) => {
      fake.boxAnswers.push(response);
      return js(main, 'api.confirmRestart()');
    };
    assert.equal(await ask(0), false);
    assert.equal(fake.boxes.at(-1).parent?.id, bar.id);
    assert.match(fake.boxes.at(-1).options.message, /Recommencer/);
    assert.equal(fake.boxes.at(-1).options.cancelId, 0);
    assert.equal(await ask(1), true);
    await js(bar, 'api.barHide()');
    assert.equal(await ask(1), true);
    assert.equal(fake.boxes.at(-1).parent, null);
    await closeBarNow();
    fake.messages.length = 0;
  });

  await test('photo : enregistrée dans Images sans boîte de dialogue, noms distincts', async () => {
    const png = fakeImage(64, 48).toPNG();
    const bytes = `Uint8Array.from(atob('${png.toString('base64')}'), (c) => c.charCodeAt(0))`;
    const dialogs = fake.saveDialogs.length;
    const files = [];
    for (let i = 0; i < 3; i++) files.push(await js(main, `api.savePhoto(${bytes})`));
    assert.equal(new Set(files).size, 3, files.join());
    for (const file of files) {
      assert.equal(path.dirname(file), path.join(root, 'pictures', 'Super Screen Recorder'));
      assert.match(path.basename(file), /^Capture \d{4}-\d\d-\d\d \d\d-\d\d-\d\d( \(\d\))?\.png$/);
      assert.equal(fs.statSync(file).size, png.length);
    }
    assert.equal(fake.saveDialogs.length, dialogs);
    const shown = fake.shown.length;
    await js(main, `api.showInFolder(${JSON.stringify(files[0])})`);
    assert.equal(fake.shown.length, shown + 1);
    await assert.rejects(js(main, 'api.savePhoto(new Uint8Array(50))'), /invalide/);
    return files.map((f) => path.basename(f)).join(', ');
  });

  await test('droits : la vignette a la caméra seule ; barre et calque, rien ; appels croisés refusés', async () => {
    const [bar, cam] = await openSized(REGION);
    await js(bar, 'api.barDraw(true)');
    const [overlay] = await loaded('draw/overlay.html');
    const ask = (constraints) => `navigator.mediaDevices.getUserMedia(${constraints})
      .then((s) => { s.getTracks().forEach((t) => t.stop()); return 'ok'; }, (e) => e.name)`;
    assert.equal(await js(cam, ask('{ video: true }')), 'ok', 'caméra de la vignette');
    assert.equal(await js(cam, ask('{ audio: true }')), 'NotAllowedError', 'micro pour la vignette');
    assert.equal(await js(cam, ask('{ audio: true, video: true }')), 'NotAllowedError');
    for (const win of [bar, overlay]) {
      assert.equal(await js(win, ask('{ video: true }')), 'NotAllowedError');
      assert.equal(await js(win, ask('{ audio: true }')), 'NotAllowedError');
    }
    await js(main, `api.prepareCapture({ displayId: '111', systemAudio: false })`);
    for (const win of [cam, bar]) {
      assert.notEqual(await js(win, `navigator.mediaDevices.getDisplayMedia({ video: true })
        .then((s) => { s.getTracks().forEach((t) => t.stop()); return 'ok'; }, (e) => e.name)`), 'ok', 'écran accordé');
    }
    const refused = {
      cam: [cam, ['api.barCommand("stop")', 'api.barOpen({})', 'api.barClose()', 'api.savePhoto(new Uint8Array(1))',
        'api.screenshot("111")', 'api.recStart()', 'api.barDraw(true)', 'api.setBrush({})', 'api.getBarState()']],
      bar: [bar, ['api.barOpen({})', 'api.barClose()', 'api.camShow(null)', 'api.confirmRestart()', 'api.recStart()',
        'api.screenshot("111")', 'api.savePhoto(new Uint8Array(1))', 'api.camDrag(1, 1)', 'api.barState({})']],
      overlay: [overlay, ['api.barCommand("stop")', 'api.camScale(2)', 'api.barDraw(false)', 'api.setBrush({})']],
    };
    for (const [name, [win, calls]] of Object.entries(refused)) {
      for (const call of calls) await assert.rejects(js(win, call), /Appel refusé/, `${name} ${call}`);
    }
    await closeBarNow();
  });

  // ----- éditeur et images -----

  await test('éditeur : image transmise, enregistrement, copie, dossier', async () => {
    const png = fakeImage(3000, 1600).toPNG();
    const bytes = `Uint8Array.from(atob('${png.toString('base64')}'), (c) => c.charCodeAt(0))`;
    await js(main, `api.openEditor(${bytes})`);
    const [editor] = await loaded('editor/editor.html');
    await waitFor(() => editor.isVisible(), 'éditeur affiché');
    assert.equal(await js(editor, 'api.getEditorImage().then((b) => b.length)'), png.length);
    const target = path.join(root, 'pictures', 'image é.png');
    fake.savePaths.push(null, target);
    assert.equal(await js(editor, `api.savePng(${bytes})`), null);
    assert.equal(await js(editor, `api.savePng(${bytes})`), target);
    assert.equal(fs.statSync(target).size, png.length);
    assert.ok(path.basename(fake.saveDialogs.at(-1).defaultPath).startsWith('Capture '));
    await js(editor, `api.copyPng(${bytes})`);
    const [item] = await electron.clipboard.read();
    const copied = nativeImage.createFromBuffer(Buffer.from(await (await item.getType('image/png')).arrayBuffer())).getSize();
    assert.deepEqual(copied, { width: 3000, height: 1600 });
    const shown = fake.shown.length;
    await js(editor, `api.showInFolder(${JSON.stringify(target)})`);
    assert.deepEqual(fake.shown.slice(shown), [target]);
    await assert.rejects(js(editor, `api.showInFolder('/etc/passwd')`), /inconnu/);
    await assert.rejects(js(editor, `api.savePng(new Uint8Array(50))`), /invalide/);
    await assert.rejects(js(main, `api.openEditor('texte')`), /invalide/);
    editor.close();
    await wait(100);
    return `presse-papiers ${copied.width}x${copied.height}`;
  });

  await test('fermeture de la retouche : confirmation tant que la capture n’est ni enregistrée ni copiée', async () => {
    const png = fakeImage(40, 30).toPNG();
    const bytes = `Uint8Array.from(atob('${png.toString('base64')}'), (c) => c.charCodeAt(0))`;
    await js(main, `api.openEditor(${bytes})`);
    const [editor] = await loaded('editor/editor.html');
    const asked = fake.messages.length;
    fake.quitAnswers.push(0); // « Revenir »
    editor.close();
    await wait(200);
    assert.equal(editor.isDestroyed(), false);
    assert.match(fake.messages.at(-1).message, /ni enregistrée ni copiée/);
    fake.savePaths.push(null); // « Enregistrer sous » annulé : toujours à confirmer
    await js(editor, `api.savePng(${bytes})`);
    fake.quitAnswers.push(0);
    editor.close();
    await wait(200);
    assert.equal(fake.messages.length, asked + 2);
    await js(editor, `api.copyPng(${bytes})`);
    await js(editor, 'api.editorChanged()'); // un dessin après la copie
    fake.quitAnswers.push(0);
    editor.close();
    await wait(200);
    assert.equal(fake.messages.length, asked + 3);
    fake.savePaths.push(path.join(root, 'pictures', 'gardee.png'));
    await js(editor, `api.savePng(${bytes})`);
    editor.close();
    await waitFor(() => editor.isDestroyed(), 'fermée sans question');
    assert.equal(fake.messages.length, asked + 3);
  });

  // ----- vidéo -----

  const record = (options) => js(main, `(${RECORD})(${JSON.stringify(options)})`);
  const exportVideo = (id, job) => js(main, `(async () => {
    const ratios = [];
    const stop = api.onExportProgress((r) => ratios.push(r));
    const result = await api.recExport('${id}', ${JSON.stringify(job)});
    stop();
    return { result, ratios };
  })()`);
  const types = await js(main, `['video/webm;codecs=vp8,opus', 'video/webm;codecs=h264,opus', 'video/webm;codecs=vp9,opus']
    .filter((t) => MediaRecorder.isTypeSupported(t))`);
  console.log(`      MediaRecorder : ${types.join(' ; ')}`);

  await test('recWrite : ordre conservé sans attendre, entrées vérifiées', async () => {
    const id = await js(main, 'api.recStart()');
    await js(main, `Promise.all(Array.from({ length: 300 }, (_, i) => api.recWrite('${id}', 'screen',
      new Uint8Array([i % 256, Math.floor(i / 256)]))))`);
    const dir = path.join(root, 'temp', 'SuperScreenRecorder', sessionDirs().at(-1));
    const data = fs.readFileSync(path.join(dir, 'screen.webm'));
    assert.equal(data.length, 600);
    for (let i = 0; i < 300; i += 1) assert.equal(data[2 * i] + 256 * data[2 * i + 1], i);
    await assert.rejects(js(main, `api.recWrite('${id}', '../x', new Uint8Array(1))`), /Piste inconnue/);
    await assert.rejects(js(main, `api.recWrite('${id}', 'screen', 'abc')`), /Morceau invalide/);
    await assert.rejects(js(main, `api.recWrite('../../x', 'screen', new Uint8Array(1))`), /inconnu/);
    await js(main, `api.recDiscard('${id}')`);
    await js(main, `api.recDiscard('${id}')`); // sans effet la seconde fois
    assert.equal(sessionDirs().length, 0);
    await assert.rejects(js(main, `api.recWrite('${id}', 'screen', new Uint8Array(1))`), /inconnu/);
  });

  for (const [index, mime] of types.entries()) {
    await test(`MediaRecorder ${mime} : annulation sans perte, puis MP4 (vitesse 2, webcam)`, async () => {
      const { id, durationMs } = await record({ mime, seconds: 2 });
      const job = jobFor(durationMs, {
        speed: 2, webcam: { x: 0.75, y: 0.75, w: 0.25, h: 0.25, shape: 'rect', mirror: false, offsetMs: 0 },
      });
      fake.savePaths.push(null);
      assert.equal((await exportVideo(id, job)).result, null);
      assert.equal(sessionDirs().length, 1);
      const target = path.join(root, 'videos', `essai ${index} é`); // sans extension : ajoutée
      fake.savePaths.push(target);
      const { result: done, ratios } = await exportVideo(id, job);
      assert.deepEqual(done, { path: `${target}.mp4` });
      const info = probe(done.path);
      const video = info.streams.find((s) => s.codec_type === 'video');
      const audio = info.streams.find((s) => s.codec_type === 'audio');
      assert.deepEqual([video.width, video.height], [640, 360]);
      assert.equal(Number(video.nb_read_frames), Math.round(durationMs / 2000 * 30));
      assert.ok(Math.abs(Number(audio.duration) - durationMs / 2000) < 0.07);
      near(pixel(done.path, durationMs / 2000 - 0.1, 100, 100), [255, 0, 0]);
      near(pixel(done.path, durationMs / 2000 - 0.1, 560, 315), [0, 255, 0]);
      assert.equal(ratios[0], 0);
      assert.equal(ratios.at(-1), 1);
      assert.equal(sessionDirs().length, 0);
      assert.ok(!fs.existsSync(`${done.path}.partiel`));
      return `${durationMs} ms enregistrées, ${video.nb_read_frames} images, son ${audio.duration} s`;
    });
  }

  await test('MediaRecorder avec pause : la pause ne compte pas', async () => {
    const { id, durationMs } = await record({ mime: types[0], seconds: 2, pauseMs: 1500 });
    const target = path.join(root, 'videos', 'pause.mp4');
    fake.savePaths.push(target);
    await exportVideo(id, jobFor(durationMs));
    const raw = execFileSync(process.env.FFMPEG, ['-v', 'error', '-i', target, '-map', '0:a', '-ac', '1', '-f', 's16le', 'pipe:1'],
      { maxBuffer: 1 << 28 });
    const samples = new Int16Array(raw.buffer, raw.byteOffset, raw.length / 2);
    let silent = 0;
    let longest = 0;
    for (const v of samples) {
      silent = Math.abs(v) < 200 ? silent + 1 : 0;
      longest = Math.max(longest, silent);
    }
    assert.ok(longest / 48000 < 0.3, `silence de ${longest / 48000} s`);
    return `${durationMs} ms, plus long silence ${(longest / 48).toFixed(0)} ms`;
  });

  await test('MediaRecorder avec changement de résolution en cours de route', async () => {
    const { id, durationMs } = await record({ mime: types[0], seconds: 1, resize: true });
    const target = path.join(root, 'videos', 'resize.mp4');
    fake.savePaths.push(target);
    await exportVideo(id, jobFor(durationMs, { hasAudio: false }));
    const video = probe(target).streams[0];
    assert.equal(Number(video.nb_read_frames), Math.round(durationMs / 1000 * 30));
    near(pixel(target, durationMs / 1000 - 0.1, video.width - 10, video.height - 10), [255, 0, 0]);
    return `sortie ${video.width}x${video.height}`;
  });

  await test('export en échec : enregistrement conservé ; export annulé par recDiscard', async () => {
    const { id } = await record({ mime: types[0], seconds: 1 });
    fake.savePaths.push(path.join(root, 'videos', 'absent', 'x.mp4'));
    await assert.rejects(exportVideo(id, jobFor(1000)), /ffmpeg a échoué/);
    assert.equal(sessionDirs().length, 1);
    await assert.rejects(exportVideo(id, jobFor(1000, { speed: 99 })), /invalide/);
    const target = path.join(root, 'videos', 'annule.mp4');
    fake.savePaths.push(target);
    await js(main, `window.exporting = api.recExport('${id}', ${JSON.stringify(jobFor(600000, { height: 1080 }))}); 0`);
    await waitFor(() => fs.existsSync(`${target}.partiel`), 'début de l’encodage', 20000);
    await assert.rejects(exportVideo(id, jobFor(1000)), /déjà en cours/);
    await js(main, `api.recDiscard('${id}')`);
    assert.equal(await js(main, 'window.exporting'), null);
    assert.ok(!fs.existsSync(target) && !fs.existsSync(`${target}.partiel`));
    assert.equal(sessionDirs().length, 0);
  });

  await test('export en échec : le fichier brut peut être enregistré', async () => {
    const { id } = await record({ mime: types[0], seconds: 1 });
    const raw = path.join(root, 'videos', 'secours.webm');
    fake.savePaths.push(path.join(root, 'videos', 'absent', 'x.mp4'), raw);
    await assert.rejects(exportVideo(id, jobFor(1000)), /ffmpeg a échoué[\s\S]*fichier brut enregistré/);
    assert.match(fake.messages.at(-1).message, /pas pu être exportée/);
    assert.ok(fs.statSync(raw).size > 1000);
    assert.equal(probe(raw).streams[0].codec_type !== undefined, true);
    assert.equal(sessionDirs().length, 1); // toujours là pour un nouvel essai
    await js(main, `api.recDiscard('${id}')`);
  });

  await test('fichier occupé au moment du renommage (antivirus, lecteur) : nouveaux essais, puis autre nom', async () => {
    const { rename } = fs.promises;
    const busy = () => Object.assign(new Error('occupé'), { code: 'EBUSY' });
    try {
      let left = 2;
      fs.promises.rename = async (from, to) => { if (left-- > 0) throw busy(); return rename(from, to); };
      let { id } = await record({ mime: types[0], seconds: 1 });
      const target = path.join(root, 'videos', 'occupe.mp4');
      fake.savePaths.push(target);
      assert.equal((await exportVideo(id, jobFor(1000))).result.path, target);
      ({ id } = await record({ mime: types[0], seconds: 1 }));
      fs.promises.rename = async (from, to) => { if (to === target) throw busy(); return rename(from, to); };
      fake.savePaths.push(target);
      assert.equal((await exportVideo(id, jobFor(1000))).result.path, path.join(root, 'videos', 'occupe (2).mp4'));
      // .partiel tenu plus longtemps (antivirus) alors que le nom est libre : on le garde
      ({ id } = await record({ mime: types[0], seconds: 1 }));
      let held = 7;
      fs.promises.rename = async (from, to) => { if (held-- > 0) throw busy(); return rename(from, to); };
      const free = path.join(root, 'videos', 'libre.mp4');
      fake.savePaths.push(free);
      assert.equal((await exportVideo(id, jobFor(1000))).result.path, free);
    } finally {
      fs.promises.rename = rename;
    }
    assert.equal(sessionDirs().length, 0);
  });

  await test('fermeture pendant un nouvel export après le fichier brut : la question est posée', async () => {
    const { id } = await record({ mime: types[0], seconds: 1 });
    fake.savePaths.push(path.join(root, 'videos', 'absent', 'x.mp4'), path.join(root, 'videos', 'brut.webm'));
    await assert.rejects(exportVideo(id, jobFor(1000)), /fichier brut enregistré/);
    const target = path.join(root, 'videos', 'apres-brut.mp4');
    fake.savePaths.push(target);
    await js(main, `api.recExport('${id}', ${JSON.stringify(jobFor(600000, { height: 1080 }))}).catch(() => {}); 0`);
    await waitFor(() => fs.existsSync(`${target}.partiel`), 'début de l’encodage', 20000);
    const asked = fake.messages.length;
    fake.quitAnswers.push(0);
    main.close();
    await wait(200);
    assert.equal(main.isDestroyed(), false);
    assert.equal(fake.messages.length, asked + 1);
    assert.match(fake.messages.at(-1).message, /export est en cours/);
    assert.match(fake.messages.at(-1).detail, /l’interrompt/);
    await js(main, `api.recDiscard('${id}')`);
    await waitFor(() => !fs.existsSync(`${target}.partiel`), 'encodage arrêté');
  });

  await test('page principale plantée : barre fermée, page rechargée, vidéo en cours proposée en fichier brut', async () => {
    await record({ mime: types[0], seconds: 1 });
    const [bar] = await openSized(REGION); // comme pendant une vidéo : barre, vignette, calque
    await js(bar, 'api.barDraw(true)');
    await loaded('draw/overlay.html');
    assert.equal(main.isVisible(), false);
    const raw = path.join(root, 'videos', 'apres-plantage.webm');
    const dialogs = fake.saveDialogs.length;
    fake.savePaths.push(null, raw); // un premier « Annuler » ne doit rien faire perdre
    main.webContents.forcefullyCrashRenderer();
    await waitFor(() => fs.existsSync(raw), 'fichier brut');
    assert.equal(windowsOf(), '0,0,0', 'barre, vignette ou calque restés après le plantage');
    assert.equal(main.isVisible(), true, 'fenêtre principale restée masquée');
    await waitFor(() => sessionDirs().length === 0, 'session supprimée après enregistrement');
    assert.equal(fake.saveDialogs.length, dialogs + 2);
    await waitFor(async () => !main.webContents.isLoading()
      && (await js(main, 'typeof window.api').catch(() => '')) === 'object', 'page rechargée');
    assert.ok(fs.statSync(raw).size > 1000);
  });

  await test('page plantée pendant un export qui échoue : le fichier brut reste proposé', async () => {
    await wait(10500); // deux plantages en moins de 10 s : la page ne serait pas rechargée
    const { id } = await record({ mime: types[0], seconds: 1 });
    const target = path.join(root, 'videos', 'orphelin.mp4');
    const raw = path.join(root, 'videos', 'orphelin.webm');
    const { rename } = fs.promises;
    // le renommage final échoue toujours : environ 13 s d'essais, puis l'export échoue
    fs.promises.rename = async (from, to) => {
      if (from.endsWith('.partiel')) throw Object.assign(new Error('occupé'), { code: 'EBUSY' });
      return rename(from, to);
    };
    try {
      fake.savePaths.push(target, raw);
      await js(main, `api.recExport('${id}', ${JSON.stringify(jobFor(1000))}).catch(() => {}); 0`);
      await waitFor(() => fs.existsSync(`${target}.partiel`), 'début de l’encodage', 20000);
      main.webContents.forcefullyCrashRenderer();
      await waitFor(() => fs.existsSync(raw), 'fichier brut', 40000);
      await waitFor(() => sessionDirs().length === 0, 'session supprimée après enregistrement');
    } finally {
      fs.promises.rename = rename;
    }
    await waitFor(async () => !main.webContents.isLoading()
      && (await js(main, 'typeof window.api').catch(() => '')) === 'object', 'page rechargée');
    assert.ok(fs.statSync(raw).size > 1000);
  });

  // ----- fermeture (en dernier : l'application quitte) -----

  await test('fermeture pendant un export : confirmation, puis arrêt propre', async () => {
    const { id } = await record({ mime: types[0], seconds: 1 });
    const target = path.join(root, 'videos', 'fermeture.mp4');
    fake.savePaths.push(target);
    await js(main, `api.recExport('${id}', ${JSON.stringify(jobFor(600000, { height: 1080 }))}).catch(() => {}); 0`);
    await waitFor(() => fs.existsSync(`${target}.partiel`), 'début de l’encodage', 20000);
    fake.quitAnswers.push(0, 1);
    main.close();
    await wait(200);
    assert.equal(main.isDestroyed(), false);
    assert.match(fake.messages.at(-1).message, /export est en cours/);
    app.once('window-all-closed', () => {});
    app.once('will-quit', (event) => event.preventDefault()); // le temps de vérifier
    main.close();
    await waitFor(() => main.isDestroyed(), 'fenêtre fermée');
    await wait(500);
    assert.ok(!fs.existsSync(target) && !fs.existsSync(`${target}.partiel`), 'fichier partiel restant');
    assert.equal(sessionDirs().length, 0);
  });
}

run(tests);
