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

const STUBS = ['ui/index.html', 'select/select.html', 'draw/overlay.html', 'draw/toolbar.html', 'editor/editor.html'];
const {
  app, electron, fake, media, root, fakeImage, wait, pages, js, waitFor, loaded, probe, sessionDirs, pixel, near,
  DISPLAY, test, run, start,
} = harness.setup((appDir, source) => {
  // copie du code testé avec des pages vides (les vraies pages sont testées par test_main_app.js)
  for (const file of ['main.js', 'preload.js', 'src/main/export.js', 'src/main/recordings.js']) {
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
      'recWrite', 'recExport', 'recDiscard', 'onExportProgress', 'showDrawOverlay', 'hideDrawOverlay', 'showInFolder',
      'getSelectOptions', 'selectDone', 'getDrawRegion', 'setBrush', 'onBrush', 'drawCommand', 'onDrawCommand',
      'getEditorImage', 'editorChanged', 'savePng', 'copyPng', 'setTheme', 'onDrawClosed'].sort();
    assert.deepEqual(names, expected);
    assert.equal(await js(main, '[typeof require, typeof process, typeof module].join()'), 'undefined,undefined,undefined');
  });

  await test('appels réservés aux autres fenêtres refusés', async () => {
    for (const call of ['api.setBrush({color:"#000000",width:2,mode:"draw"})', 'api.getSelectOptions()',
      'api.selectDone(null)', 'api.getEditorImage()', 'api.getDrawRegion()', 'api.drawCommand("undo")']) {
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

  // ----- pinceau -----

  await test('pinceau : calque et barre d’outils, réglages et commandes relayés, fermeture', async () => {
    const region = { displayId: '111', shape: 'rect', bbox: { x: 0.1, y: 0.1, w: 0.5, h: 0.5 } };
    await js(main, `api.showDrawOverlay(${JSON.stringify(region)})`);
    const [overlay] = await loaded('draw/overlay.html');
    const [toolbar] = await loaded('draw/toolbar.html');
    await waitFor(() => overlay.isVisible() && toolbar.isVisible(), 'pinceau affiché');
    assert.equal(toolbar.getParentWindow()?.id, overlay.id);
    assert.equal(overlay.isFocusable(), false);
    assert.equal(fake.mouseIgnored.at(-1), true);
    assert.deepEqual(await js(overlay, 'api.getDrawRegion()'), region);
    await js(overlay, `window.got = []; api.onBrush((b) => got.push(b)); api.onDrawCommand((c) => got.push(c)); 0`);
    await js(toolbar, `api.setBrush({ color: '#00FF00', width: 12, mode: 'draw' })`);
    assert.equal(fake.mouseIgnored.at(-1), false);
    await js(toolbar, `api.drawCommand('undo')`);
    await js(toolbar, `api.setBrush({ color: '#00ff00', width: 12, mode: 'pass' })`);
    assert.equal(fake.mouseIgnored.at(-1), true);
    await js(toolbar, `api.drawCommand('clear')`);
    await wait(100);
    const got = await js(overlay, 'window.got');
    assert.deepEqual(got.map((g) => g.mode ?? g), ['draw', 'undo', 'pass', 'clear']);
    await assert.rejects(js(toolbar, `api.setBrush({ color: 'red', width: 1, mode: 'draw' })`), /invalide/);
    await assert.rejects(js(toolbar, `api.drawCommand('exit')`), /inconnue/);
    await js(main, 'api.hideDrawOverlay()');
    assert.equal(pages('draw/overlay.html').length + pages('draw/toolbar.html').length, 0);
    await js(main, `api.showDrawOverlay(${JSON.stringify(region)})`);
    (await loaded('draw/toolbar.html'))[0].close();
    await waitFor(() => pages('draw/overlay.html').length === 0, 'calque fermé avec la barre');
  });

  await test('pinceau désactivé avant la fin de son chargement : aucune erreur', async () => {
    const region = { displayId: '111', shape: 'rect', bbox: { x: 0, y: 0, w: 1, h: 1 } };
    assert.equal(await js(main, `Promise.all([api.showDrawOverlay(${JSON.stringify(region)}), api.hideDrawOverlay()])
      .then(() => 'ok', (e) => e.message)`), 'ok');
    assert.equal(pages('draw/overlay.html').length + pages('draw/toolbar.html').length, 0);
  });

  await test('pinceau fermé tout seul : la fenêtre principale est prévenue, et seulement dans ce cas', async () => {
    const region = { displayId: '111', shape: 'rect', bbox: { x: 0, y: 0, w: 1, h: 1 } };
    await js(main, 'window.closedCount = 0; window.off = api.onDrawClosed(() => { closedCount += 1; }); 0');
    const show = async () => {
      await js(main, `api.showDrawOverlay(${JSON.stringify(region)})`);
      return [(await loaded('draw/overlay.html'))[0], (await loaded('draw/toolbar.html'))[0]];
    };
    const count = async (expected, label) => {
      // attendre l'événement (lent si la machine est chargée), puis vérifier qu'il n'en vient pas d'autre
      await waitFor(async () => await js(main, 'closedCount') >= expected, label);
      await wait(200);
      assert.equal(await js(main, 'closedCount'), expected, label);
      assert.equal(pages('draw/overlay.html').length, pages('draw/toolbar.html').length, label);
    };
    await show();
    await show(); // remplace le précédent
    await js(main, 'api.hideDrawOverlay()');
    await count(0, 'fermeture demandée');
    let [overlay, toolbar] = await show();
    toolbar.close();
    await count(1, 'barre fermée');
    [overlay, toolbar] = await show();
    overlay.close();
    await count(2, 'calque fermé');
    [overlay] = await show();
    overlay.webContents.forcefullyCrashRenderer();
    await count(3, 'page plantée');
    await show();
    const [, other] = fake.displays;
    fake.displays = [other];
    electron.screen.emit('display-removed', {}, {});
    await count(4, 'écran débranché');
    assert.equal(pages('draw/overlay.html').length, 0);
    fake.displays = [DISPLAY(111, 0, 1536, 864, 1.25), other];
    await js(main, 'off()');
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
    await js(editor, `api.showInFolder(${JSON.stringify(target)})`);
    assert.deepEqual(fake.shown, [target]);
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

  await test('page principale plantée : rechargée, la vidéo en cours est proposée en fichier brut', async () => {
    await record({ mime: types[0], seconds: 1 });
    const raw = path.join(root, 'videos', 'apres-plantage.webm');
    const dialogs = fake.saveDialogs.length;
    fake.savePaths.push(null, raw); // un premier « Annuler » ne doit rien faire perdre
    main.webContents.forcefullyCrashRenderer();
    await waitFor(() => fs.existsSync(raw), 'fichier brut');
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
