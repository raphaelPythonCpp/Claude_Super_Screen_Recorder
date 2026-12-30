'use strict';
// Parcours de l'application complète (vraies pages) dans un Electron sans écran : capture, choix de
// zone, vidéo avec webcam, micro et pinceau, export MP4. L'« écran » filmé est une page colorée, la
// caméra et le micro sont ceux, factices, de Chromium (voir test_main_harness.js).
//     ELECTRON=/chemin/vers/electron node tests/test_main_app.js
// SSR_SHOTS=dossier : y enregistre des images des fenêtres de l'application (invisibles).
const harness = require('./test_main_harness.js');

if (!process.versions.electron) harness.launch(__filename);

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const {
  app, electron, fake, media, root, wait, pages, js, waitFor, loaded, probe, sessionDirs, pixel, near, test, run, start,
} = harness.setup((appDir, source) => fs.cpSync(source, appDir, { recursive: true }));
const { BrowserWindow } = electron;

const problems = [];
app.on('browser-window-created', (_event, win) => {
  const where = () => (win.isDestroyed() ? '?' : win.webContents.getURL().split('/src/')[1]);
  win.webContents.on('console-message', (message) => {
    if (message.level === 'error' || message.level === 'warning') problems.push(`${where()} : ${message.message}`);
  });
  win.webContents.on('preload-error', (_e, file, error) => problems.push(`${file} : ${error.message}`));
  win.webContents.on('render-process-gone', (_e, details) => problems.push(`${where()} : ${details.reason}`));
});
start();

// « Écran » factice : quatre quarts de couleur, avec un petit carré qui bouge pour produire des images.
const SCREEN = `<body style="margin:0;overflow:hidden;background:conic-gradient(#00f 0 25%,#fff 0 50%,#0f0 0 75%,#f00 0)">
<div id="d" style="position:fixed;left:48%;top:48%;width:20px;height:20px;background:#000"></div>
<script>let n = 0; setInterval(() => { d.style.marginLeft = (n = (n + 4) % 40) + 'px'; }, 40);</script>`;

const click = (win, selector) => js(win, `document.querySelector(${JSON.stringify(selector)}).click()`);
const value = (win, expression) => js(win, expression);
const shot = async (win, name) => {
  if (!process.env.SSR_SHOTS) return;
  await wait(250);
  fs.writeFileSync(path.join(process.env.SSR_SHOTS, `${name}.png`), (await win.webContents.capturePage()).toPNG());
};
const mouse = async (win, points) => {
  const send = (type, [x, y], modifiers = []) => win.webContents.sendInputEvent(
    { type, x, y, button: 'left', clickCount: 1, modifiers });
  send('mouseMove', points[0]);
  send('mouseDown', points[0]);
  for (const point of points.slice(1)) {
    await wait(20);
    send('mouseMove', point, ['leftButtonDown']); // sinon Chromium croit le bouton relâché
  }
  await wait(40);
  send('mouseUp', points.at(-1));
  await wait(100);
};
const key = (win, keyCode) => {
  win.webContents.sendInputEvent({ type: 'keyDown', keyCode });
  win.webContents.sendInputEvent({ type: 'keyUp', keyCode });
};

async function chooseRegion(main, points) {
  await click(main, '#pick');
  const [select] = await loaded('select/select.html');
  await waitFor(() => select.isVisible(), 'voile affiché');
  await wait(300);
  await mouse(select, points);
  key(select, 'Enter');
  await waitFor(() => pages('select/select.html').length === 0 && main.isVisible(), 'voile fermé');
  await wait(400);
  return value(main, `document.querySelector('#regionText').textContent`);
}

async function startRecording(main) {
  const clicked = Date.now();
  await click(main, '#go');
  try {
    await waitFor(() => value(main, `!document.querySelector('#recording').hidden`), 'enregistrement', 30000);
  } catch (error) {
    const state = await value(main, `JSON.stringify({
      erreur: document.querySelector('#error').hidden ? null : document.querySelector('#errorText').textContent,
      zone: document.querySelector('#regionText').textContent,
      vues: [...document.querySelectorAll('main')].filter((m) => !m.hidden).map((m) => m.id),
    })`);
    throw new Error(`${error.message} ${state} fenêtres : ${BrowserWindow.getAllWindows().length}`);
  }
  console.log(`      enregistrement démarré en ${Date.now() - clicked} ms`);
}

// Le bouton principal est entièrement visible et rien ne dépasse en largeur.
const layout = (main) => value(main, `(() => {
  const go = document.querySelector('#go').getBoundingClientRect();
  const content = document.querySelector('.content');
  return {
    size: [innerWidth, innerHeight],
    goVisible: go.width > 0 && go.bottom <= innerHeight && go.right <= innerWidth,
    scrollX: document.documentElement.scrollWidth - innerWidth,
    scrollY: content.scrollHeight - content.clientHeight,
  };
})()`);

async function tests() {
  const screenWindow = new BrowserWindow({ width: 1280, height: 720, frame: false, show: false });
  await screenWindow.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(SCREEN)}`);
  screenWindow.showInactive();
  media.grantFrame = screenWindow.webContents.mainFrame;
  const display = electron.screen.getPrimaryDisplay();
  fake.sources = [{ display_id: String(display.id), width: 1920, height: 1080 }];

  const [main] = await loaded('ui/index.html');
  await waitFor(() => main.isVisible(), 'fenêtre principale');
  await wait(800);

  await test('fenêtre principale : taille, bouton visible en 860×590 et au minimum 760×480', async () => {
    assert.deepEqual(main.getContentSize(), [860, 590]);
    assert.deepEqual(main.getMinimumSize(), [760, 480]);
    const notes = [];
    for (const mode of ['capture', 'video']) {
      await click(main, `#mode [data-value=${mode}]`);
      for (const size of [[860, 590], [760, 480]]) {
        main.setContentSize(...size);
        await wait(300);
        const state = await layout(main);
        assert.ok(state.goVisible && state.scrollX <= 0, `${mode} ${JSON.stringify(state)}`);
        notes.push(`${mode} ${size.join('×')} défilement ${state.scrollY} px`);
        await shot(main, `principale-${mode}-${size[0]}`);
      }
      main.setContentSize(860, 590);
    }
    return notes.join(' ; ');
  });

  await test('thème sombre et clair depuis la fenêtre', async () => {
    await click(main, '#theme [data-value=dark]');
    await waitFor(() => main.getBackgroundColor().toLowerCase() === '#202020', 'fond sombre');
    await shot(main, 'principale-sombre');
    await click(main, '#theme [data-value=light]');
    await waitFor(() => main.getBackgroundColor().toLowerCase() === '#f3f3f3', 'fond clair');
  });

  await test('capture plein écran : éditeur à 1920×1080, enregistrement, copie', async () => {
    await click(main, '#mode [data-value=capture]');
    await click(main, '#shape [data-value=full]');
    await click(main, '#go');
    const [editor] = await loaded('editor/editor.html');
    await waitFor(() => value(editor, `!document.querySelector('#save').disabled`), 'image chargée');
    assert.match(await value(editor, `document.querySelector('#dimensions').textContent`), /1920 × 1080/);
    await shot(editor, 'editeur');
    const target = path.join(root, 'pictures', 'capture.png');
    fake.savePaths.push(target);
    await click(editor, '#save');
    await waitFor(() => fs.existsSync(target) && fs.statSync(target).size > 0, 'PNG écrit');
    await click(editor, '#copy');
    await waitFor(() => value(editor, `document.querySelector('#status').textContent.startsWith('Copié')`), 'copie');
    editor.close();
    await wait(200);
  });

  await test('zone rectangle tracée à la souris', async () => {
    await click(main, '#shape [data-value=rect]');
    const text = await chooseRegion(main, [[200, 150], [500, 300], [800, 550]]);
    assert.match(text, /600 × 400 px/);
    await click(main, '#mode [data-value=capture]');
    await click(main, '#go');
    const [editor] = await loaded('editor/editor.html');
    await waitFor(() => value(editor, `!document.querySelector('#save').disabled`), 'image chargée');
    assert.match(await value(editor, `document.querySelector('#dimensions').textContent`), /600 × 400/);
    fake.quitAnswers.push(1); // fermer sans la garder
    editor.close();
    await waitFor(() => editor.isDestroyed(), 'éditeur fermé');
    assert.match(fake.messages.at(-1).message, /ni enregistrée ni copiée/);
    fake.messages.length = 0;
    return text;
  });

  await test('zone de taille imposée', async () => {
    await js(main, `for (const [id, v] of [['sizeW', 640], ['sizeH', 480]]) {
      const field = document.getElementById(id); field.value = v; field.dispatchEvent(new Event('change'));
    }`);
    const text = await chooseRegion(main, [[960, 540]]);
    assert.match(text, /640 × 480/);
    await js(main, `for (const id of ['sizeW', 'sizeH']) {
      const field = document.getElementById(id); field.value = ''; field.dispatchEvent(new Event('change'));
    }`);
    return text;
  });

  await test('son du PC hors Windows : message clair, interrupteur remis', async () => {
    await click(main, '#mode [data-value=video]');
    await click(main, '#systemOn');
    await waitFor(() => value(main, `!document.querySelector('#error').hidden`), 'message');
    assert.equal(await value(main, `document.querySelector('#systemOn').checked`), false);
    const message = await value(main, `document.querySelector('#errorText').textContent`);
    await click(main, '#errorClose');
    return message;
  });

  const openSwitch = async (id) => {
    if (!(await value(main, `document.getElementById('${id}').checked`))) await click(main, `#${id}`);
    await wait(700);
  };
  const resultText = () => value(main, `document.querySelector('#resultText').textContent`);

  await test('vidéo : webcam, micro, pinceau, pause, vitesse 2, MP4 puis « Nouvelle vidéo »', async () => {
    await click(main, '#shape [data-value=full]');
    await openSwitch('camOn');
    await openSwitch('micOn');
    await click(main, '#speedPresets [data-value="2"]');
    await shot(main, 'principale-video-reglee');
    await startRecording(main);
    await wait(1200);
    await shot(main, 'principale-enregistrement');

    await click(main, '#brush');
    const [overlay] = await loaded('draw/overlay.html');
    const [toolbar] = await loaded('draw/toolbar.html');
    await waitFor(() => overlay.isVisible() && toolbar.isVisible(), 'pinceau');
    await wait(300);
    const fit = await value(toolbar, `({ w: document.body.scrollWidth - innerWidth, h: document.body.scrollHeight - innerHeight,
      centers: [...document.querySelectorAll('.group')].map((g) => g.getBoundingClientRect())
        .map((r) => r.top + r.height / 2) })`);
    await shot(toolbar, 'barre-outils');
    await click(toolbar, '[data-mode=draw]');
    await wait(150);
    await mouse(overlay, [[100, 100], [300, 200], [500, 250]]);
    const drawn = await value(overlay, `(() => { const c = document.querySelector('canvas');
      return c.getContext('2d').getImageData(0, 0, c.width, c.height).data.some((v, i) => i % 4 === 3 && v > 0); })()`);
    assert.ok(drawn, 'aucun trait dessiné sur le calque');

    await click(main, '#pause');
    await wait(500);
    await click(main, '#pause');
    await wait(1000);
    const target = path.join(root, 'videos', 'demo.mp4');
    fake.savePaths.push(target);
    await click(main, '#stop');
    await waitFor(async () => (await resultText()) === 'Vidéo enregistrée', 'export', 60000);
    await shot(main, 'principale-resultat');
    assert.equal(pages('draw/overlay.html').length + pages('draw/toolbar.html').length, 0);
    const info = probe(target);
    const video = info.streams.find((s) => s.codec_type === 'video');
    const audio = info.streams.find((s) => s.codec_type === 'audio');
    assert.equal(video.codec_name, 'h264');
    assert.ok(audio, 'pas de son');
    assert.ok(Math.abs(Number(audio.duration) - Number(video.duration)) < 0.1);
    assert.ok(Number(video.duration) > 0.8 && Number(video.duration) < 2.5, video.duration);
    assert.equal(sessionDirs().length, 0);
    await click(main, '#openFolder');
    await click(main, '#again');
    await wait(400);
    assert.equal(fake.shown.at(-1), target);
    assert.equal(await value(main, `document.querySelector('#setup').hidden`), false);
    assert.equal(fake.messages.length, 0, JSON.stringify(fake.messages));
    const oneLine = Math.max(...fit.centers) - Math.min(...fit.centers) < 8;
    assert.ok(fit.w <= 0 && fit.h <= 0 && oneLine, `barre d'outils rognée ${JSON.stringify(fit)}`);
    return `${video.width}x${video.height}, ${video.duration} s, barre d'outils sur une ligne`;
  });

  await test('vidéo en zone libre, webcam ronde, 720p : masque noir hors de la forme ; annuler puis enregistrer', async () => {
    await click(main, '#shape [data-value=free]');
    const loop = [[300, 200], [900, 200], [600, 450], [300, 700], [300, 450], [300, 210]];
    await chooseRegion(main, loop);
    await openSwitch('camOn');
    await click(main, '#camShape [data-value=circle]');
    await click(main, '#quality [data-value="720"]');
    await click(main, '#speedPresets [data-value="1"]');
    await startRecording(main);
    await wait(1500);
    fake.savePaths.push(null);
    await click(main, '#stop');
    await waitFor(async () => (await resultText()).includes('pas encore enregistrée'), 'annulation', 30000);
    assert.equal(sessionDirs().length, 1);
    const target = path.join(root, 'videos', 'libre.mp4');
    fake.savePaths.push(target);
    await click(main, '#retry');
    await waitFor(async () => (await resultText()) === 'Vidéo enregistrée', 'export', 60000);
    const video = probe(target).streams.find((s) => s.codec_type === 'video');
    assert.equal(video.height, 720);
    // coin bas droit de la zone : hors du triangle tracé
    near(pixel(target, 0.5, video.width - 30, 680), [0, 0, 0]);
    await click(main, '#again');
    await wait(300);
    assert.equal(sessionDirs().length, 0);
    return `${video.width}x${video.height}`;
  });

  await test('aucune erreur dans les consoles des pages', async () => {
    assert.deepEqual(problems, []);
  });
}

run(tests);
