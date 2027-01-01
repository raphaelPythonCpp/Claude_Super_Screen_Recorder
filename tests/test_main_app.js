'use strict';
// Parcours de l'application complète (vraies pages) dans un Electron sans écran : capture, choix de
// zone, vidéo avec barre d'enregistrement, vignette de la webcam, sons activés en route et pinceau,
// export MP4. L'« écran » filmé est une page colorée ; la caméra (moitié magenta, moitié cyan) et le
// micro (440 Hz) sont ceux, factices, de Chromium (voir test_main_harness.js).
// La page filmée ne voit pas les autres fenêtres : le banc y recopie en continu l'image réelle du
// calque et de la vignette, à leur place réelle, sauf les fenêtres protégées (comme Windows le fait).
//     ELECTRON=/chemin/vers/electron node tests/test_main_app.js
// SSR_SHOTS=dossier : y enregistre des images des fenêtres de l'application (invisibles).
const harness = require('./test_main_harness.js');

if (!process.versions.electron) harness.launch(__filename);

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const {
  app, electron, fake, media, root, wait, pages, js, waitFor, loaded, probe, sessionDirs, pixel, near, test, run, start,
} = harness.setup((appDir, source) => fs.cpSync(source, appDir, { recursive: true }));
const { BrowserWindow } = electron;

// Caméra : gauche magenta, droite cyan. Micro : 440 Hz continu. (avant que l'application soit prête)
const CAMERA = path.join(root, 'camera.y4m');
const MICRO = path.join(root, 'micro.wav');
execFileSync(process.env.FFMPEG, ['-v', 'error', '-f', 'lavfi', '-i', 'color=c=0xff00ff:s=320x360:r=30:d=1',
  '-f', 'lavfi', '-i', 'color=c=0x00ffff:s=320x360:r=30:d=1', '-filter_complex', 'hstack', '-pix_fmt', 'yuv420p', CAMERA]);
execFileSync(process.env.FFMPEG, ['-v', 'error', '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000:duration=4',
  '-ac', '1', '-c:a', 'pcm_s16le', MICRO]);
app.commandLine.appendSwitch('use-file-for-fake-video-capture', CAMERA);
app.commandLine.appendSwitch('use-file-for-fake-audio-capture', MICRO);

const problems = [];
app.on('browser-window-created', (_event, win) => {
  let page = '?';
  const where = () => {
    if (!win.isDestroyed()) page = win.webContents.getURL().split('/src/')[1] ?? page;
    return page;
  };
  win.webContents.on('console-message', (message) => {
    if (message.level === 'error' || message.level === 'warning') problems.push(`${where()} : ${message.message}`);
  });
  win.webContents.on('preload-error', (_e, file, error) => problems.push(`${file} : ${error.message}`));
  win.webContents.on('render-process-gone', (_e, details) => {
    if (!win.expectedCrash) problems.push(`${where()} : ${details.reason}`);
  });
});
start();

// « Écran » factice : quatre quarts de couleur (haut : rouge, bleu ; bas : vert, blanc), un petit carré qui
// bouge pour produire des images, et par-dessus les fenêtres filmées de l'application.
const SCREEN = `<body style="margin:0;overflow:hidden;background:conic-gradient(#00f 0 25%,#fff 0 50%,#0f0 0 75%,#f00 0)">
<div id="d" style="position:fixed;left:48%;top:48%;width:20px;height:20px;background:#000"></div><div id="layers"></div>
<script>let n = 0; setInterval(() => { d.style.marginLeft = (n = (n + 4) % 40) + 'px'; }, 40);
window.setLayers = async (list) => {
  const images = await Promise.all(list.map(async (l) => {
    const image = new Image();
    image.src = l.url;
    await image.decode();
    Object.assign(image.style, { position: 'fixed', left: l.x + 'px', top: l.y + 'px', width: l.width + 'px', height: l.height + 'px' });
    return image;
  }));
  layers.replaceChildren(...images);
};</script>`;

let screenWindow = null;
let composing = true;
// De bas en haut, comme raise() : calque, vignette, barre (et fenêtre principale).
async function composeOnce() {
  const layers = [];
  for (const page of ['draw/overlay.html', 'cam/cam.html', 'bar/bar.html', 'ui/index.html']) {
    for (const win of pages(page)) {
      try {
        if (!win.isVisible() || fake.protected.get(win.id)) continue;
        const image = await win.webContents.capturePage();
        if (!image.isEmpty()) layers.push({ url: image.toDataURL(), ...win.getBounds() });
      } catch { /* fenêtre fermée entre-temps */ }
    }
  }
  await js(screenWindow, `setLayers(${JSON.stringify(layers)})`);
}
async function compositor() {
  let had = false;
  while (composing) {
    const any = pages('draw/overlay.html').length + pages('cam/cam.html').length > 0;
    if (any || had) await composeOnce().catch((e) => console.log(`      composition : ${e.message}`));
    had = any;
    await wait(60);
  }
}

const click = (win, selector) => js(win, `document.querySelector(${JSON.stringify(selector)}).click()`);
const value = (win, expression) => js(win, expression);
const shot = async (win, name) => {
  if (!process.env.SSR_SHOTS) return;
  await wait(250);
  fs.writeFileSync(path.join(process.env.SSR_SHOTS, `${name}.png`), (await win.webContents.capturePage()).toPNG());
};
// Événements de souris ; `origin` : place de la fenêtre à l'écran, pour screenX et screenY.
const send = (win, type, [x, y], extra = {}) => {
  const b = win.getBounds();
  win.webContents.sendInputEvent({
    type, x: Math.round(x), y: Math.round(y), globalX: Math.round(b.x + x), globalY: Math.round(b.y + y),
    button: 'left', clickCount: 1, ...extra,
  });
};
const mouse = async (win, points, modifiers = []) => {
  send(win, 'mouseMove', points[0], { modifiers });
  send(win, 'mouseDown', points[0], { modifiers });
  for (const point of points.slice(1)) {
    await wait(20);
    // sans « leftButtonDown », Chromium croit le bouton relâché
    send(win, 'mouseMove', point, { modifiers: ['leftButtonDown', ...modifiers] });
  }
  await wait(40);
  send(win, 'mouseUp', points.at(-1), { modifiers });
  await wait(100);
};
const key = (win, keyCode, modifiers = []) => {
  win.webContents.sendInputEvent({ type: 'keyDown', keyCode, modifiers });
  win.webContents.sendInputEvent({ type: 'keyUp', keyCode, modifiers });
};
const centre = (win, selector) => value(win, `(() => {
  const r = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect();
  return [r.left + r.width / 2, r.top + r.height / 2];
})()`);
// Vrai clic : échoue si un autre élément recouvre le bouton.
const press = async (win, selector) => {
  const point = await centre(win, selector);
  const hit = await value(win, `document.querySelector(${JSON.stringify(selector)})
    .contains(document.elementFromPoint(${point[0]}, ${point[1]}))`);
  assert.ok(hit, `${selector} recouvert ou hors de la fenêtre`);
  send(win, 'mouseMove', point);
  send(win, 'mouseDown', point);
  send(win, 'mouseUp', point);
  await wait(80);
};
// Tire la vignette à la souris jusqu'à ce que le pointeur soit en `to` (écran) : la fenêtre bouge sous lui.
const pull = async (win, from, to, steps = 12) => {
  const b0 = win.getBounds();
  const startAt = [b0.x + from[0], b0.y + from[1]];
  send(win, 'mouseMove', from);
  send(win, 'mouseDown', from);
  for (let i = 1; i <= steps; i++) {
    await wait(30);
    const at = [startAt[0] + (to[0] - startAt[0]) * i / steps, startAt[1] + (to[1] - startAt[1]) * i / steps];
    const b = win.getBounds();
    send(win, 'mouseMove', [at[0] - b.x, at[1] - b.y], { modifiers: ['leftButtonDown'] });
  }
  await wait(80);
  const b = win.getBounds();
  send(win, 'mouseUp', [to[0] - b.x, to[1] - b.y]);
  await wait(150);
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

const mainState = (main) => value(main, `JSON.stringify({
  erreur: document.querySelector('#error').hidden ? null : document.querySelector('#errorText').textContent,
  zone: document.querySelector('#regionText').textContent,
  vues: [...document.querySelectorAll('main')].filter((m) => !m.hidden).map((m) => m.id),
})`);

// La vignette reçoit vraiment la caméra : image décodée, images qui continuent d'arriver, pixels de la caméra.
async function bubbleLive(label) {
  const [bubble] = await loaded('cam/cam.html');
  await waitFor(() => bubble.isVisible(), `vignette affichée (${label})`);
  await waitFor(() => value(bubble, `document.querySelector('video').videoWidth > 0`), `image de la vignette (${label})`);
  assert.equal(await value(bubble, `new Promise((r) => {
    document.querySelector('video').requestVideoFrameCallback(() => r(true));
    setTimeout(() => r(false), 3000);
  })`), true, `${label} : plus d'images dans la vignette`);
  await wait(200);
  const image = await bubble.webContents.capturePage();
  const { width, height } = image.getSize();
  const data = image.toBitmap(); // BGRA
  const at = (fx) => {
    const i = 4 * (Math.round(height / 2) * width + Math.round(width * fx));
    return [data[i + 2], data[i + 1], data[i]];
  };
  assert.ok(filmsCamera(at(0.25)) && filmsCamera(at(0.75)), `${label} : vignette vide ${at(0.25)} / ${at(0.75)}`);
  return bubble;
}

// Recharge la fenêtre principale avec ces réglages, caméra prête.
async function settle(main, settings) {
  // après un test en échec : abandonner l'enregistrement resté en route
  for (const bar of pages('bar/bar.html')) {
    bar.close();
    await waitFor(() => main.isVisible(), 'fenêtre principale');
  }
  await js(main, `localStorage.setItem('ssr.settings', ${JSON.stringify(JSON.stringify(settings))})`);
  main.webContents.reload();
  await waitFor(() => !main.webContents.isLoading(), 'rechargement');
  await waitFor(() => value(main, `!!document.querySelector('#go') && !document.querySelector('#go').disabled`), 'prête');
  if (settings.cam.enabled) {
    await waitFor(() => value(main, `document.querySelector('#camVideo').videoWidth > 0`), 'webcam');
  }
  await wait(300);
}
const CAM = { enabled: true, deviceId: '', shape: 'rect', mirror: false, size: 0.22, fx: 0.97, fy: 0.96 };
const VIDEO = { mode: 'video', shape: 'full', quality: 0, fps: 30, speed: 1, cam: CAM };

// Démarre la vidéo ; rend la barre et la vignette une fois affichées et renseignées.
async function startRecording(main, cam = true) {
  const clicked = Date.now();
  await click(main, '#go');
  try {
    await waitFor(() => pages('bar/bar.html').some((w) => w.isVisible()) && !main.isVisible(), 'barre', 30000);
  } catch (error) {
    throw new Error(`${error.message} ${await mainState(main)}`);
  }
  const [bar] = await loaded('bar/bar.html');
  await value(bar, `window.last = null; window.api.onBarState((s) => { window.last = s; }); 0`);
  await waitFor(() => value(bar, 'window.last !== null'), 'état reçu par la barre');
  const bubble = cam ? await bubbleLive('au départ') : null;
  console.log(`      enregistrement démarré en ${Date.now() - clicked} ms`);
  return { bar, bubble };
}
const barNow = (bar) => value(bar, 'window.last');
const seconds = async (bar) => (await barNow(bar)).elapsed / 1000;
const until = (bar, condition, label, timeout = 10000) => waitFor(() => value(bar,
  `(() => { const s = window.last; return Boolean(${condition}); })()`), label, timeout);

const resultText = (main) => value(main, `document.querySelector('#resultText').textContent`);
const appWindows = () => ['bar/bar.html', 'cam/cam.html', 'draw/overlay.html'].map((p) => pages(p).length).join();

// Bouton Arrêter de la barre (le temps), puis export vers `name`.
async function stopAndExport(main, bar, name) {
  const target = path.join(root, 'videos', name);
  fake.savePaths.push(target);
  await press(bar, '#stop');
  await waitFor(async () => (await resultText(main)) === 'Vidéo enregistrée', 'export', 120000);
  await waitFor(() => main.isVisible(), 'fenêtre principale de retour');
  assert.equal(appWindows(), '0,0,0', 'barre, vignette ou calque restés');
  const info = probe(target);
  const video = info.streams.find((s) => s.codec_type === 'video');
  const audio = info.streams.find((s) => s.codec_type === 'audio');
  return { target, video, audio, duration: Number(video.duration) };
}
const again = async (main) => {
  await click(main, '#again');
  await wait(300);
};

const magenta = ([r, g, b]) => r > 170 && g < 90 && b > 170;
const cyan = ([r, g, b]) => r < 90 && g > 170 && b > 170;
const filmsCamera = (p) => magenta(p) || cyan(p);
const RED = [255, 0, 0];
const BLUE = [0, 0, 255];
const GREEN = [0, 255, 0];
const WHITE = [255, 255, 255];
const color = (got, want, label) => assert.ok(got.every((v, i) => Math.abs(v - want[i]) < 45),
  `${label} : pixel ${got} au lieu de ${want}`);

// Puissance (amplitude 0 à 1) d'une fréquence dans le son, entre deux instants.
function toneReader(file) {
  const rate = 16000;
  const raw = execFileSync(process.env.FFMPEG, ['-v', 'error', '-i', file, '-map', '0:a', '-ac', '1', '-ar', String(rate),
    '-f', 's16le', 'pipe:1'], { maxBuffer: 1 << 28 });
  return (hz, from, to) => {
    const a = Math.max(0, Math.round(from * rate));
    const b = Math.min(raw.length / 2, Math.round(to * rate));
    const k = 2 * Math.cos(2 * Math.PI * hz / rate);
    let s1 = 0;
    let s2 = 0;
    for (let i = a; i < b; i++) {
      const s = raw.readInt16LE(2 * i) / 32768 + k * s1 - s2;
      s2 = s1;
      s1 = s;
    }
    return b > a ? 2 * Math.sqrt(Math.max(0, s1 * s1 + s2 * s2 - k * s1 * s2)) / (b - a) : 0;
  };
}

// Le bouton principal est entièrement visible, rien ne dépasse en largeur et la mention du bas ne cache rien.
const layout = (main) => value(main, `(() => {
  const go = document.querySelector('#go').getBoundingClientRect();
  const content = document.querySelector('.content');
  const credit = document.querySelector('#setup .credit').getBoundingClientRect();
  const at = content.scrollTop;
  content.scrollTop = content.scrollHeight;
  const foot = document.querySelector('#setup .foot').getBoundingClientRect();
  const last = [...document.querySelectorAll('#setup .set')].filter((e) => e.offsetParent).at(-1).getBoundingClientRect();
  const hidden = last.bottom - foot.top;
  content.scrollTop = at;
  return {
    size: [innerWidth, innerHeight],
    goVisible: go.width > 0 && go.top >= 0 && go.bottom <= innerHeight && go.right <= innerWidth,
    scrollX: document.documentElement.scrollWidth - innerWidth,
    scrollY: content.scrollHeight - content.clientHeight,
    credit: credit.width > 0 && credit.height > 0 && credit.bottom <= innerHeight && credit.left >= 0,
    overlap: credit.right > go.left + 1 && credit.bottom > go.top && credit.top < go.bottom,
    creditHeight: Math.round(credit.height),
    hidden,
  };
})()`);

// La barre : fenêtre à la taille du contenu, dans l'écran, boutons entiers, sans chevauchement ni recouvrement.
async function barFits(bar, label) {
  await wait(300);
  const page = await value(bar, `(() => {
    const all = [...document.querySelectorAll('button, input, .wheel-disc, #notice, .grip')]
      .filter((e) => e.offsetParent && e.getClientRects().length);
    const name = (e) => e.id || e.dataset.mode || e.dataset.color || e.className;
    const out = [];
    all.forEach((e, i) => {
      const a = e.getBoundingClientRect();
      if (a.left < 0 || a.top < 0 || a.right > innerWidth + .01 || a.bottom > innerHeight + .01) {
        out.push(name(e) + ' dépasse');
      }
      for (const other of all.slice(i + 1)) {
        const b = other.getBoundingClientRect();
        if (Math.min(a.right, b.right) - Math.max(a.left, b.left) > .5
            && Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > .5) out.push(name(e) + ' chevauche ' + name(other));
      }
    });
    const panel = document.querySelector('#panel').getBoundingClientRect();
    return { out, panel: [Math.ceil(panel.width), Math.ceil(panel.height)], window: [innerWidth, innerHeight] };
  })()`);
  const b = bar.getContentBounds();
  assert.deepEqual(page.out, [], `${label} ${JSON.stringify(page)}`);
  assert.deepEqual([b.width, b.height], page.panel, `${label} : fenêtre ${b.width}×${b.height}, contenu ${page.panel}`);
  const area = electron.screen.getDisplayMatching(b).workArea;
  assert.ok(b.x >= area.x && b.y >= area.y && b.x + b.width <= area.x + area.width && b.y + b.height <= area.y + area.height,
    `${label} : hors de l'écran ${JSON.stringify(b)}`);
  return b;
}

// point dans un polygone (règle pair-impair)
const within = ([x, y], polygon) => polygon.reduce((odd, [ax, ay], i) => {
  const [bx, by] = polygon[(i + 1) % polygon.length];
  return (ay > y) !== (by > y) && x < ax + (y - ay) / (by - ay) * (bx - ax) ? !odd : odd;
}, false);

// Recopie du son du PC (Windows seulement en vrai) : à la demande, un son de 2000 Hz joint à l'image.
const FAKE_LOOPBACK = `(() => {
  const real = navigator.mediaDevices.getDisplayMedia.bind(navigator.mediaDevices);
  navigator.mediaDevices.getDisplayMedia = async (constraints) => {
    const stream = await real({ video: constraints.video });
    if (constraints.audio) {
      const context = new AudioContext();
      const oscillator = context.createOscillator();
      oscillator.frequency.value = 2000;
      const out = context.createMediaStreamDestination();
      oscillator.connect(out);
      oscillator.start();
      stream.addTrack(out.stream.getAudioTracks()[0]);
    }
    return stream;
  };
})()`;

async function tests() {
  screenWindow = new BrowserWindow({ width: 1920, height: 1080, x: 0, y: 0, frame: false, show: false });
  await screenWindow.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(SCREEN)}`);
  screenWindow.showInactive();
  media.grantFrame = screenWindow.webContents.mainFrame;
  const display = electron.screen.getPrimaryDisplay();
  fake.sources = [{ display_id: String(display.id), width: 1920, height: 1080 }];
  // les photos et les captures voient le même « écran » que la vidéo
  fake.thumbnail = async ({ width, height }) => {
    await composeOnce();
    await wait(150);
    const image = await screenWindow.webContents.capturePage();
    const size = image.getSize();
    const k = Math.min(width / size.width, height / size.height);
    return k === 1 ? image : image.resize({ width: Math.round(size.width * k), height: Math.round(size.height * k) });
  };
  const composed = compositor();

  const [main] = await loaded('ui/index.html');
  await waitFor(() => main.isVisible(), 'fenêtre principale');
  await wait(800);

  await test('fenêtre principale : bouton visible et mention en bas sans rien cacher, en 860×590 et 760×480', async () => {
    assert.deepEqual(main.getContentSize(), [860, 590]);
    assert.deepEqual(main.getMinimumSize(), [760, 480]);
    assert.equal(fake.protected.get(main.id), true);
    const notes = [];
    for (const mode of ['capture', 'video']) {
      await click(main, `#mode [data-value=${mode}]`);
      for (const size of [[860, 590], [760, 480]]) {
        main.setContentSize(...size);
        await wait(300);
        const state = await layout(main);
        await shot(main, `principale-${mode}-${size[0]}`);
        assert.ok(state.goVisible && state.scrollX <= 0, `${mode} ${JSON.stringify(state)}`);
        assert.ok(state.credit && !state.overlap && state.hidden <= 1, `mention ${mode} ${JSON.stringify(state)}`);
        notes.push(`${mode} ${size.join('×')} défilement ${state.scrollY} px, mention ${state.creditHeight} px`);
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

  await test('capture plein écran : éditeur à 1920×1080, cercle chromatique, enregistrement, copie', async () => {
    await click(main, '#mode [data-value=capture]');
    await click(main, '#shape [data-value=full]');
    await click(main, '#go');
    const [editor] = await loaded('editor/editor.html');
    await waitFor(() => value(editor, `!document.querySelector('#save').disabled`), 'image chargée');
    assert.match(await value(editor, `document.querySelector('#dimensions').textContent`), /1920 × 1080/);
    await shot(editor, 'editeur');
    await press(editor, '#wheel-button');
    assert.equal(await value(editor, `document.querySelector('#wheel').hidden`), false);
    await shot(editor, 'editeur-cercle');
    await press(editor, '#wheel-button');
    const target = path.join(root, 'pictures', 'capture.png');
    fake.savePaths.push(target);
    await click(editor, '#save');
    await waitFor(() => fs.existsSync(target) && fs.statSync(target).size > 0, 'PNG écrit');
    await click(editor, '#copy');
    await waitFor(() => value(editor, `document.querySelector('#status').textContent.startsWith('Copié')`), 'copie');
    editor.close();
    await wait(200);
  });

  await test('capture avec webcam : toujours incrustée dans l’image (pas de vignette)', async () => {
    await settle(main, { ...VIDEO, mode: 'capture' });
    await click(main, '#go');
    const [editor] = await loaded('editor/editor.html');
    await waitFor(() => value(editor, `!document.querySelector('#save').disabled`), 'image chargée');
    assert.equal(appWindows(), '0,0,0');
    const target = path.join(root, 'pictures', 'capture-webcam.png');
    fake.savePaths.push(target);
    await click(editor, '#save');
    await waitFor(() => fs.existsSync(target) && fs.statSync(target).size > 0, 'PNG écrit');
    assert.ok(magenta(pixel(target, 0, 1500, 900)), `gauche ${pixel(target, 0, 1500, 900)}`);
    assert.ok(cyan(pixel(target, 0, 1830, 900)), `droite ${pixel(target, 0, 1830, 900)}`);
    color(pixel(target, 0, 300, 300), RED, 'écran');
    editor.close();
    await wait(200);
  });

  await test('zone rectangle tracée à la souris', async () => {
    await settle(main, { ...VIDEO, mode: 'capture', cam: { ...CAM, enabled: false } });
    await click(main, '#shape [data-value=rect]');
    const text = await chooseRegion(main, [[200, 150], [500, 300], [800, 550]]);
    assert.match(text, /600 × 400 px/);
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

  // ---------- la vidéo principale : chaque bouton de la barre ----------

  await test('vidéo : barre et vignette, puis chaque bouton ; le MP4 montre et fait entendre ce qui a été fait', async () => {
    await settle(main, VIDEO);
    const { bar, bubble } = await startRecording(main);
    const notes = [];
    const mark = {};
    const step = async (name, ms = 1500) => {
      await wait(500);
      mark[name] = await seconds(bar); // à cet instant, le changement est filmé depuis un moment
      await wait(ms - 500);
    };
    const pressed = (id) => value(bar, `document.querySelector('#${id}').getAttribute('aria-pressed')`);

    // départ
    assert.equal(main.isVisible(), false);
    assert.equal(fake.protected.get(bar.id), true);
    assert.notEqual(fake.protected.get(bubble.id), true);
    assert.deepEqual([await pressed('mic'), await pressed('system'), await pressed('cam')], ['false', 'false', 'true']);
    let b = await barFits(bar, 'barre horizontale');
    assert.ok(Math.abs(b.x + b.width / 2 - 960) <= 1 && b.y <= 10 && b.width > 5 * b.height, JSON.stringify(b));
    const placed = bubble.getBounds();
    assert.ok(Math.abs(placed.x - 0.97 * (1 - 0.22) * 1920) <= 2 && Math.abs(placed.width - 0.22 * 1920) <= 2
      && Math.abs(placed.y - 0.96 * (1 - 0.22) * 1080) <= 2, `vignette ${JSON.stringify(placed)}`);
    await shot(bar, 'bar-horizontale');
    await shot(bubble, 'vignette');
    await step('depart', 1800);
    notes.push(`barre ${b.width}×${b.height}, vignette ${placed.width}×${placed.height}`);

    // photo, sans arrêter la vidéo
    const photos = path.join(root, 'pictures', 'Super Screen Recorder');
    await press(bar, '#photo');
    await until(bar, `s.notice.startsWith('Photo enregistrée')`, 'message de la photo', 20000);
    await barFits(bar, 'barre avec message');
    await shot(bar, 'bar-horizontale-message');
    assert.equal((await barNow(bar)).paused, false);
    const [photo] = fs.readdirSync(photos);
    const still = path.join(photos, photo);
    assert.deepEqual(probe(still).streams.map((s) => [s.width, s.height])[0], [1920, 1080]);
    assert.ok(magenta(pixel(still, 0, placed.x + 40, placed.y + 100)), 'vignette absente de la photo');
    color(pixel(still, 0, 300, 300), RED, 'photo, écran');
    color(pixel(still, 0, b.x + 60, b.y + 20), RED, 'photo, à la place de la barre');

    // micro allumé en route puis coupé
    await press(bar, '#mic');
    await until(bar, 's.mic', 'micro allumé');
    assert.equal(await pressed('mic'), 'true');
    mark.micOn = await seconds(bar);
    await wait(2000);
    await shot(bar, 'bar-horizontale-micro');
    mark.micOff = await seconds(bar);
    await press(bar, '#mic');
    await until(bar, '!s.mic', 'micro coupé');
    await wait(1200);

    // son du PC : indisponible ici (Linux), puis simulé
    await press(bar, '#system');
    await until(bar, `s.notice.includes('son du PC') && !s.system`, 'message du son du PC', 20000);
    await js(main, FAKE_LOOPBACK);
    await press(bar, '#system');
    await until(bar, 's.system', 'son du PC allumé');
    await wait(400);
    assert.equal((await barNow(bar)).system, true, 'son du PC retombé');
    mark.systemOn = await seconds(bar);
    await wait(1800);
    mark.systemOff = await seconds(bar);
    await press(bar, '#system');
    await until(bar, '!s.system', 'son du PC coupé');
    await wait(1200);
    mark.quiet = await seconds(bar);

    // pause et reprise
    await press(bar, '#pause');
    await until(bar, 's.paused', 'pause');
    const frozen = await seconds(bar);
    await wait(2000);
    assert.equal(await seconds(bar), frozen, 'la durée avance en pause');
    assert.equal(await value(bar, `document.querySelector('#pause').title`), 'Reprendre');
    await shot(bar, 'bar-horizontale-pause');
    await press(bar, '#pause');
    await until(bar, '!s.paused', 'reprise');

    // vignette tirée à la souris vers le haut à gauche, puis bien au-delà
    await pull(bubble, [100, 100], [500, 400]);
    let v = bubble.getBounds();
    assert.ok(Math.abs(v.x - 400) <= 3 && Math.abs(v.y - 300) <= 3, `vignette tirée : ${JSON.stringify(v)}`);
    await step('deplacee');
    await pull(bubble, [100, 100], [-600, -600]);
    v = bubble.getBounds();
    assert.deepEqual([v.x, v.y], [0, 0], 'vignette hors de la zone');
    // molette : agrandie ; puis ramenée ; coin tiré
    send(bubble, 'mouseWheel', [100, 100], { deltaY: 120, canScroll: true });
    await waitFor(() => bubble.getBounds().width > v.width, 'molette agrandit');
    const grown = bubble.getBounds();
    send(bubble, 'mouseWheel', [100, 100], { deltaY: -120, canScroll: true });
    await waitFor(() => bubble.getBounds().width < grown.width, 'molette réduit');
    const before = bubble.getBounds();
    await pull(bubble, [before.width - 12, before.height - 12], [before.x + before.width + 150, before.y + before.height + 85]);
    const after = bubble.getBounds();
    assert.ok(after.width > before.width * 1.3 && after.x >= 0 && after.y >= 0, `coin : ${JSON.stringify(after)}`);
    assert.ok(Math.abs(after.width / after.height - 16 / 9) < 0.05, 'proportions de la vignette');
    await wait(300);
    const saved = await value(main, `JSON.parse(localStorage.getItem('ssr.settings')).cam`);
    assert.ok(Math.abs(saved.size - after.width / 1920) < 0.002, `taille mémorisée ${saved.size}`);
    await step('agrandie');
    notes.push(`vignette tirée au coin : ${before.width} -> ${after.width} px`);

    // webcam éteinte puis rallumée, à la même place
    const kept = bubble.getBounds();
    await press(bar, '#cam');
    await until(bar, '!s.cam', 'webcam éteinte');
    await waitFor(() => pages('cam/cam.html').length === 0, 'vignette fermée');
    await step('eteinte');
    await press(bar, '#cam');
    await until(bar, 's.cam', 'webcam rallumée', 20000);
    const back = await bubbleLive('rallumée');
    const r = back.getBounds();
    assert.ok(Math.abs(r.x - kept.x) <= 2 && Math.abs(r.y - kept.y) <= 2 && Math.abs(r.width - kept.width) <= 2,
      `rallumée ailleurs ${JSON.stringify(r)} / ${JSON.stringify(kept)}`);
    await step('rallumee');

    // pinceau
    await press(bar, '#draw');
    const [overlay] = await loaded('draw/overlay.html');
    await waitFor(() => overlay.isVisible(), 'calque');
    await wait(400);
    assert.notEqual(fake.protected.get(overlay.id), true);
    const opened = await barFits(bar, 'barre et pinceau');
    assert.ok(opened.height > 1.6 * b.height, 'extension sous la barre');
    await shot(bar, 'bar-horizontale-pinceau');
    assert.equal(fake.mouseIgnored.at(-1), false, 'calque traversé alors que le pinceau est actif');
    await js(bar, `const e = document.querySelector('#width'); e.value = 30; e.dispatchEvent(new Event('input'));`);
    await wait(150);
    const line = (y) => mouse(overlay, [[1050, y], [1250, y], [1400, y]]);
    await line(620); // rouge (couleur de départ)
    await press(bar, '[data-color="#0a84ff"]');
    await wait(120);
    await line(700);
    await press(bar, '#wheel-button');
    await wait(300);
    await barFits(bar, 'barre, pinceau et cercle');
    await shot(bar, 'bar-horizontale-cercle');
    const disc = await value(bar, `(() => { const r = document.querySelector('.wheel-disc').getBoundingClientRect();
      return [r.left, r.top, r.width]; })()`);
    const radius = disc[2] / 2;
    const angle = 315 * Math.PI / 180; // magenta
    await mouse(bar, [[disc[0] + radius * (1 + 0.97 * Math.cos(angle)), disc[1] + radius * (1 - 0.97 * Math.sin(angle))]]);
    await wait(150);
    await line(780);
    await press(bar, '[data-color="#34c759"]'); // referme le cercle
    assert.equal(await value(bar, `document.querySelector('#wheel').hidden`), true);
    await line(860);
    await step('dessins');
    await press(bar, '#undo');
    await step('annule');
    await press(bar, '[data-mode="erase"]');
    await wait(120);
    await mouse(overlay, [[1200, 590], [1200, 650]]); // efface un morceau du trait rouge
    await step('gomme');
    // avec Ctrl (lu dans la souris : le calque n'a pas le clavier), le trait entier ; puis annuler le rend
    const inked = () => value(overlay, `(() => { const c = document.querySelector('#canvas'), r = c.getBoundingClientRect();
      const g = new OffscreenCanvas(1, 1).getContext('2d', { willReadFrequently: true }); // relu sur une copie
      return [620, 700].map((y) => {
        g.clearRect(0, 0, 1, 1);
        g.drawImage(c, Math.floor((1100 - r.left) * c.width / r.width), Math.floor((y - r.top) * c.height / r.height), 1, 1, 0, 0, 1, 1);
        return Number(g.getImageData(0, 0, 1, 1).data[3] > 0);
      }); })()`);
    assert.equal(overlay.isFocusable(), false);
    await mouse(overlay, [[1300, 590], [1300, 650]], ['control']);
    assert.deepEqual(await inked(), [0, 1], 'Ctrl : trait rouge entier effacé, bleu intact');
    await press(bar, '#undo');
    await wait(150);
    assert.deepEqual(await inked(), [1, 1], 'annuler rend le trait');
    await press(bar, '#clear');
    await step('efface');
    await press(bar, '#undo');
    key(bar, 'Escape');
    await waitFor(() => fake.mouseIgnored.at(-1) === true, 'Échap rend la souris');
    await step('retabli');
    await press(bar, '#draw');
    await waitFor(() => pages('draw/overlay.html').length === 0, 'calque fermé');
    await step('replie');
    assert.deepEqual(await barFits(bar, 'barre repliée'), b);

    // pivoter : verticale, avec ses extensions
    await press(bar, '#rotate');
    await wait(400);
    const tall = await barFits(bar, 'barre verticale');
    assert.ok(tall.height > 5 * tall.width, JSON.stringify(tall));
    await shot(bar, 'bar-verticale');
    await press(bar, '#draw');
    await loaded('draw/overlay.html');
    await wait(400);
    const wide = await barFits(bar, 'verticale, pinceau');
    assert.ok(wide.width > 1.6 * tall.width, 'extension à côté');
    await shot(bar, 'bar-verticale-pinceau');
    await press(bar, '#wheel-button');
    await wait(400);
    await barFits(bar, 'verticale, cercle');
    await shot(bar, 'bar-verticale-cercle');
    await press(bar, '#draw');
    await waitFor(() => pages('draw/overlay.html').length === 0, 'calque fermé');
    // contre chaque bord (Electron n'émet « moved » que sous Windows et macOS)
    const drop = async (x, y) => {
      bar.setPosition(x, y);
      bar.emit('moved');
      await wait(400);
      return barFits(bar, `posée en ${x},${y}`);
    };
    let at = await drop(1915, 500);
    assert.ok(at.height > at.width && at.x + at.width === 1920, JSON.stringify(at));
    await press(bar, '#draw');
    await loaded('draw/overlay.html');
    await wait(400);
    at = await barFits(bar, 'verticale à droite, pinceau');
    assert.equal(at.x + at.width, 1920, 'le bord droit doit rester en place');
    await press(bar, '#draw');
    at = await drop(700, 1075);
    assert.ok(at.width > at.height && at.y + at.height === 1080, JSON.stringify(at));
    await press(bar, '#draw');
    await loaded('draw/overlay.html');
    await wait(400);
    at = await barFits(bar, 'horizontale en bas, pinceau');
    assert.equal(at.y + at.height, 1080, 'le bord bas doit rester en place');
    await shot(bar, 'bar-en-bas-pinceau');
    await press(bar, '#draw');
    await drop(700, 8);
    b = await barFits(bar, 'revenue en haut');

    // sombre
    electron.nativeTheme.themeSource = 'dark';
    await press(bar, '#draw');
    await press(bar, '#wheel-button');
    await wait(400);
    await barFits(bar, 'sombre');
    await shot(bar, 'bar-horizontale-cercle-sombre');
    await press(bar, '#draw');
    await press(bar, '#rotate');
    await wait(300);
    await shot(bar, 'bar-verticale-sombre');
    await press(bar, '#rotate');
    electron.nativeTheme.themeSource = 'light';

    // masquer puis Ctrl+Maj+F9
    await press(bar, '#hide');
    await waitFor(() => !bar.isVisible(), 'barre masquée');
    assert.equal(main.isVisible(), false);
    fake.shortcuts.get('Control+Shift+F9')();
    await waitFor(() => bar.isVisible(), 'barre revenue');
    await wait(400);

    if (process.env.SSR_SHOTS) {
      await press(bar, '#draw');
      const [o] = await loaded('draw/overlay.html');
      await wait(500);
      await mouse(o, [[700, 700], [900, 800], [1100, 760]]);
      await wait(500);
      await shot(screenWindow, 'ecran-filme');
      await press(bar, '#draw');
    }
    await wait(500);
    const elapsed = await seconds(bar);
    const out = await stopAndExport(main, bar, 'demo.mp4');
    assert.equal(out.video.codec_name, 'h264');
    assert.deepEqual([out.video.width, out.video.height], [1920, 1080]);
    assert.ok(out.audio, 'pas de son');
    assert.ok(Math.abs(Number(out.audio.duration) - out.duration) < 0.1);
    assert.ok(Math.abs(out.duration - elapsed) < 1, `durée ${out.duration} s, compteur ${elapsed} s`);
    assert.equal(sessionDirs().length, 0);
    assert.equal(fake.messages.length, 0, JSON.stringify(fake.messages));

    // le son : 440 Hz = micro, 2000 Hz = son du PC
    const tone = toneReader(out.target);
    const heard = (from, to) => [tone(440, from, to), tone(2000, from, to)].map((x) => +x.toFixed(4));
    const spans = {
      'avant le micro': [heard(0.2, mark.micOn - 0.4), false, false],
      'micro': [heard(mark.micOn + 0.5, mark.micOff - 0.2), true, false],
      'entre les deux': [heard(mark.micOff + 0.5, mark.systemOn - 0.8), false, false],
      'son du PC': [heard(mark.systemOn + 0.2, mark.systemOff - 0.2), false, true],
      'après': [heard(mark.systemOff + 0.5, mark.quiet), false, false],
    };
    for (const [name, [[mic, pc], wantMic, wantPc]] of Object.entries(spans)) {
      assert.ok(wantMic ? mic > 0.02 : mic < 0.002, `${name} : micro ${mic}`);
      assert.ok(wantPc ? pc > 0.02 : pc < 0.002, `${name} : son du PC ${pc}`);
    }

    // les images
    const at2 = (name, x, y) => pixel(out.target, mark[name], x, y);
    assert.ok(magenta(at2('depart', placed.x + 60, placed.y + 100)), `vignette au départ ${at2('depart', placed.x + 60, placed.y + 100)}`);
    assert.ok(cyan(at2('depart', placed.x + placed.width - 60, placed.y + 100)), 'vignette, moitié droite');
    color(at2('depart', b.x + 60, b.y + 20), RED, 'la barre est filmée');
    color(at2('depart', 300, 300), RED, 'écran');
    assert.ok(magenta(at2('deplacee', 460, 400)), `vignette déplacée ${at2('deplacee', 460, 400)}`);
    color(at2('deplacee', placed.x + 60, placed.y + 100), WHITE, 'ancienne place de la vignette');
    assert.ok(filmsCamera(at2('agrandie', after.width - 30, 20)), 'vignette agrandie');
    color(at2('eteinte', 100, 100), RED, 'webcam éteinte');
    assert.ok(magenta(at2('rallumee', 100, 100)), `vignette rallumée ${at2('rallumee', 100, 100)}`);
    const strokes = [[620, [255, 59, 48], 'rouge'], [700, [10, 132, 255], 'bleu']];
    for (const [y, rgb, name] of strokes) color(at2('dessins', 1100, y), rgb, `trait ${name}`);
    assert.ok(magenta(at2('dessins', 1100, 780)), `trait pris sur le cercle ${at2('dessins', 1100, 780)}`);
    color(at2('dessins', 1100, 860), [52, 199, 89], 'trait vert');
    color(at2('annule', 1100, 860), WHITE, 'annulation');
    color(at2('annule', 1100, 620), [255, 59, 48], 'les autres traits restent');
    color(at2('gomme', 1200, 620), WHITE, 'gomme');
    color(at2('gomme', 1100, 620), [255, 59, 48], 'gomme : le reste du trait');
    color(at2('efface', 1100, 700), WHITE, 'tout effacé');
    color(at2('retabli', 1100, 700), [10, 132, 255], 'annuler « tout effacer »');
    color(at2('replie', 1100, 700), WHITE, 'calque fermé');
    await again(main);
    notes.push(`MP4 ${out.duration} s`);
    return notes.join(' ; ');
  });

  // ---------- recommencer ----------

  await test('vidéo : recommencer (non puis oui) ; la question est posée en pause, les dessins sont effacés', async () => {
    await settle(main, VIDEO);
    const { bar, bubble } = await startRecording(main);
    await press(bar, '#draw');
    const [overlay] = await loaded('draw/overlay.html');
    await waitFor(() => overlay.isVisible(), 'calque');
    await wait(400);
    await js(bar, `const e = document.querySelector('#width'); e.value = 30; e.dispatchEvent(new Event('input'));`);
    await wait(150);
    await mouse(overlay, [[1050, 620], [1400, 620]]);
    await wait(1500);
    // pinceau actif, le calque a un voile d'opacité 1/255 : seuls les traits comptent
    const drawn = async () => (await overlay.webContents.capturePage()).toBitmap().some((v, i) => i % 4 === 3 && v > 32);
    assert.ok(await drawn(), 'aucun trait');
    const [first] = sessionDirs();
    fake.onBox = async () => {
      await wait(300);
      return (await barNow(bar)).paused;
    };
    try {
      const asked = fake.boxes.length;
      fake.boxAnswers.push(0);
      await press(bar, '#restart');
      await waitFor(() => fake.boxes.length === asked + 1, 'question');
      assert.equal(fake.boxes.at(-1).parent?.id, bar.id);
      assert.equal(fake.boxes.at(-1).during, true, 'la vidéo tourne pendant la question');
      await until(bar, '!s.paused', 'reprise après « Continuer »');
      assert.deepEqual(sessionDirs(), [first]);
      assert.ok(await drawn(), 'dessins perdus alors qu’on continue');
      await wait(1000);
      const before = await seconds(bar);
      fake.boxAnswers.push(1);
      await press(bar, '#restart');
      await waitFor(() => fake.boxes.length === asked + 2, 'question');
      await until(bar, `!s.busy && !s.paused && s.elapsed < ${before * 1000 - 500}`, 'nouvelle vidéo', 30000);
    } finally {
      fake.onBox = null;
    }
    assert.equal(sessionDirs().length, 1);
    assert.notEqual(sessionDirs()[0], first, 'ancienne vidéo gardée');
    assert.deepEqual([pages('bar/bar.html')[0]?.id, pages('cam/cam.html')[0]?.id, pages('draw/overlay.html')[0]?.id],
      [bar.id, bubble.id, overlay.id], 'fenêtres recréées');
    await waitFor(async () => !(await drawn()), 'dessins effacés');
    await bubbleLive('après « Recommencer »');
    assert.equal(main.isVisible(), false);
    assert.equal(bar.isVisible(), true);
    await wait(1500);
    const lastBox = bubble.getBounds();
    const out = await stopAndExport(main, bar, 'recommencee.mp4');
    assert.ok(out.duration > 1 && out.duration < 4, `durée ${out.duration}`);
    color(pixel(out.target, out.duration - 0.5, 1100, 620), WHITE, 'ancien dessin');
    for (const t of [0.3, out.duration - 0.5]) {
      assert.ok(magenta(pixel(out.target, t, lastBox.x + 60, lastBox.y + 100)), `vignette à ${t} s après « Recommencer »`);
      assert.ok(cyan(pixel(out.target, t, lastBox.x + lastBox.width - 60, lastBox.y + 100)), `vignette, moitié droite à ${t} s`);
    }
    assert.equal(out.audio, undefined, 'aucun son n’a été activé : pas de piste');
    fake.messages.length = 0;
    await again(main);
    return `${out.duration} s après « Recommencer »`;
  });

  await test('webcam éteinte au départ, allumée en route depuis la barre (puis après « Recommencer ») : filmée', async () => {
    await settle(main, { ...VIDEO, cam: { ...CAM, enabled: false } });
    const { bar } = await startRecording(main, false);
    assert.equal(pages('cam/cam.html').length, 0);
    await wait(1200);
    const off = await seconds(bar) - 0.3;
    await press(bar, '#cam');
    await until(bar, 's.cam', 'webcam allumée', 20000);
    const bubble = await bubbleLive('allumée en route');
    await wait(1800);
    const on = await seconds(bar) - 0.4;
    const box = bubble.getBounds();
    const out = await stopAndExport(main, bar, 'webcam-en-route.mp4');
    color(pixel(out.target, off, box.x + 60, box.y + 100), WHITE, 'avant la webcam');
    assert.ok(magenta(pixel(out.target, on, box.x + 60, box.y + 100)), `gauche ${pixel(out.target, on, box.x + 60, box.y + 100)}`);
    assert.ok(cyan(pixel(out.target, on, box.x + box.width - 60, box.y + 100)), 'droite');
    await again(main);

    // allumée en route puis « Recommencer » : la nouvelle vidéo la montre dès le début
    const second = await startRecording(main); // réglage mémorisé : webcam allumée
    await press(second.bar, '#cam');
    await until(second.bar, '!s.cam', 'webcam éteinte');
    await wait(500);
    await press(second.bar, '#cam');
    await until(second.bar, 's.cam', 'webcam rallumée', 20000);
    await bubbleLive('rallumée avant « Recommencer »');
    await wait(1000);
    const before = await seconds(second.bar);
    fake.boxAnswers.push(1);
    await press(second.bar, '#restart');
    await until(second.bar, `!s.busy && !s.paused && s.elapsed < ${before * 1000 - 500}`, 'nouvelle vidéo', 30000);
    const again2 = await bubbleLive('après « Recommencer »');
    await wait(1500);
    const place = again2.getBounds();
    const next = await stopAndExport(main, second.bar, 'webcam-recommencee.mp4');
    assert.ok(magenta(pixel(next.target, 0.4, place.x + 60, place.y + 100)), 'début de la nouvelle vidéo');
    assert.ok(cyan(pixel(next.target, next.duration - 0.4, place.x + place.width - 60, place.y + 100)), 'fin');
    fake.messages.length = 0;
    await again(main);
  });

  // ---------- sans son ----------

  await test('vidéo sans aucun son au départ, puis seule source coupée en route : l’écriture continue', async () => {
    await settle(main, { ...VIDEO, cam: { ...CAM, enabled: false } });
    const size = () => {
      const [dir] = sessionDirs();
      return fs.statSync(path.join(root, 'temp', 'SuperScreenRecorder', dir, 'screen.webm')).size;
    };
    const notes = [];
    let { bar } = await startRecording(main, false);
    await wait(2500);
    const first = size();
    await wait(3000);
    assert.ok(first > 0 && size() > first, `sans aucun son : ${first} puis ${size()} octets`);
    let elapsed = await seconds(bar);
    let out = await stopAndExport(main, bar, 'muette.mp4');
    assert.equal(out.audio, undefined);
    assert.ok(Math.abs(out.duration - elapsed) < 1, `durée ${out.duration} / ${elapsed}`);
    notes.push(`muette ${out.duration} s`);
    await again(main);

    await click(main, '#micOn');
    await wait(800);
    ({ bar } = await startRecording(main, false));
    await wait(1800);
    const off = await seconds(bar);
    await press(bar, '#mic');
    await until(bar, '!s.mic', 'micro coupé');
    await wait(1500);
    const middle = size();
    await wait(2500);
    assert.ok(size() > middle, `micro coupé : ${middle} puis ${size()} octets`);
    elapsed = await seconds(bar);
    out = await stopAndExport(main, bar, 'micro-coupe.mp4');
    assert.ok(out.audio, 'pas de son');
    assert.ok(Math.abs(out.duration - elapsed) < 1, `durée ${out.duration} / ${elapsed}`);
    assert.ok(Math.abs(Number(out.audio.duration) - out.duration) < 0.1);
    const tone = toneReader(out.target);
    assert.ok(tone(440, 0.3, off - 0.3) > 0.01 && tone(440, off + 0.5, out.duration) < 0.002,
      `avant ${tone(440, 0.3, off - 0.3)}, après ${tone(440, off + 0.5, out.duration)}`);
    notes.push(`micro coupé en route ${out.duration} s`);
    await again(main);
    return notes.join(' ; ');
  });

  // ---------- barre, vignette ou webcam perdues ----------

  await test('barre fermée pendant la vidéo : fenêtre principale de retour avec le message, vidéo exportable', async () => {
    await settle(main, VIDEO);
    const { bar } = await startRecording(main);
    await press(bar, '#draw');
    await loaded('draw/overlay.html');
    await wait(800);
    bar.close();
    await waitFor(() => main.isVisible(), 'fenêtre principale de retour');
    assert.equal(appWindows(), '0,0,0');
    assert.equal(fake.shortcuts.size, 0);
    await waitFor(() => value(main, `!document.querySelector('#error').hidden`), 'message');
    const message = await value(main, `document.querySelector('#errorText').textContent`);
    assert.match(message, /barre/);
    await shot(main, 'principale-barre-perdue');
    await wait(1000);
    const target = path.join(root, 'videos', 'sans-barre.mp4');
    fake.savePaths.push(target);
    await click(main, '#stop');
    await waitFor(async () => (await resultText(main)) === 'Vidéo enregistrée', 'export', 60000);
    assert.ok(Number(probe(target).streams[0].duration) > 1.5);
    await click(main, '#errorClose');
    await again(main);
    return message;
  });

  await test('vignette plantée ou fermée : le bouton webcam s’éteint, un clic la rallume', async () => {
    await settle(main, VIDEO);
    let { bar, bubble } = await startRecording(main);
    for (const how of ['plantée', 'fermée']) {
      if (how === 'plantée') {
        bubble.expectedCrash = true;
        bubble.webContents.forcefullyCrashRenderer();
      } else bubble.close();
      await until(bar, '!s.cam', `bouton éteint (vignette ${how})`, 20000);
      await waitFor(() => pages('cam/cam.html').length === 0, 'vignette détruite');
      assert.equal(await value(bar, `document.querySelector('#cam').getAttribute('aria-pressed')`), 'false');
      await press(bar, '#cam');
      await until(bar, 's.cam', `rallumée après ${how}`, 20000);
      bubble = await bubbleLive(`après vignette ${how}`);
    }
    await wait(500);
    await stopAndExport(main, bar, 'vignette.mp4');
    await again(main);
  });

  await test('webcam débranchée pendant la vidéo : vignette retirée, bouton éteint, rouverte ensuite', async () => {
    await settle(main, VIDEO);
    // retenir le flux de la webcam de la fenêtre principale, pour simuler son débranchement
    await js(main, `const real = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
      navigator.mediaDevices.getUserMedia = async (c) => { const s = await real(c); if (c.video) window.lastCam = s; return s; };
      document.querySelector('#camOn').click(); 0`);
    await wait(500);
    await click(main, '#camOn');
    await waitFor(() => value(main, `!!window.lastCam && document.querySelector('#camVideo').videoWidth > 0`), 'webcam');
    const { bar } = await startRecording(main);
    await wait(800);
    await js(main, `const t = lastCam.getVideoTracks()[0]; window.lost = lastCam; t.stop(); t.dispatchEvent(new Event('ended'));`);
    await until(bar, `!s.cam && s.notice === 'Webcam déconnectée.'`, 'bouton éteint et message');
    await waitFor(() => pages('cam/cam.html').length === 0, 'vignette retirée');
    await wait(800);
    await stopAndExport(main, bar, 'debranchee.mp4');
    await waitFor(() => value(main, `window.lastCam !== window.lost && lastCam.getVideoTracks()[0].readyState === 'live'`),
      'webcam rouverte');
    assert.equal(await value(main, `document.querySelector('#camOn').checked`), true);
    await again(main);
    await click(main, '#errorClose');
    const next = await startRecording(main);
    await wait(500);
    await stopAndExport(main, next.bar, 'ensuite.mp4');
    await again(main);
  });

  // ---------- zone libre ----------

  await test('zone libre, webcam ronde, 720p : vignette entière dans le tracé, masque noir ; annuler puis enregistrer', async () => {
    await settle(main, { ...VIDEO, quality: 720, cam: { ...CAM, shape: 'circle' } });
    await click(main, '#shape [data-value=free]');
    const lasso = [[300, 200], [900, 200], [600, 450], [300, 700], [300, 450], [300, 210]];
    const zone = await chooseRegion(main, lasso);
    assert.match(zone, /600 × 500/);
    const { bar, bubble } = await startRecording(main);
    const check = (label) => {
      const b = bubble.getBounds();
      for (let i = 0; i < 16; i++) {
        const a = 2 * Math.PI * i / 16;
        const p = [b.x + b.width / 2 + (b.width / 2 - 3) * Math.cos(a), b.y + b.height / 2 + (b.height / 2 - 3) * Math.sin(a)];
        assert.ok(within(p, lasso), `${label} : ${JSON.stringify(b)} sort du tracé`);
      }
      return b;
    };
    const places = [];
    const look = async (label) => {
      await wait(600);
      places.push({ label, box: check(label), t: await seconds(bar) });
      await wait(600);
    };
    await wait(600);
    await look('départ');
    await pull(bubble, [20, 20], [1500, 900]);
    await look('tirée en bas à droite');
    await pull(bubble, [20, 20], [310, 900]);
    await look('tirée en bas à gauche');
    for (let i = 0; i < 12; i++) send(bubble, 'mouseWheel', [20, 20], { deltaY: 120, canScroll: true });
    await look('agrandie');
    fake.savePaths.push(null);
    await press(bar, '#stop');
    await waitFor(async () => (await resultText(main)).includes('pas encore enregistrée'), 'annulation', 30000);
    assert.equal(sessionDirs().length, 1);
    const target = path.join(root, 'videos', 'libre.mp4');
    fake.savePaths.push(target);
    await click(main, '#retry');
    await waitFor(async () => (await resultText(main)) === 'Vidéo enregistrée', 'export', 60000);
    const video = probe(target).streams.find((s) => s.codec_type === 'video');
    assert.deepEqual([video.width, video.height], [864, 720]);
    // coin bas droit de la zone : hors du tracé
    near(pixel(target, 0.5, video.width - 30, 680), [0, 0, 0]);
    // la vignette est entière dans le MP4 : tout son tour (à 90 % du rayon) montre la caméra
    for (const { label, box, t } of places) {
      let hidden = 0;
      for (let i = 0; i < 8; i++) {
        const a = 2 * Math.PI * i / 8 + 0.2;
        const x = box.x + box.width / 2 * (1 + 0.9 * Math.cos(a));
        const y = box.y + box.height / 2 * (1 + 0.9 * Math.sin(a));
        if (!filmsCamera(pixel(target, t, Math.round((x - 300) * 1.44), Math.round((y - 200) * 1.44)))) hidden += 1;
      }
      assert.equal(hidden, 0, `${label} : ${hidden} points de la vignette absents de la vidéo`);
    }
    await again(main);
    assert.equal(sessionDirs().length, 0);
    return places.map((p) => `${p.label} ${p.box.width} px`).join(', ');
  });

  composing = false;
  await composed;

  await test('aucune erreur dans les consoles des pages', async () => {
    assert.deepEqual(problems, []);
  });
}

run(tests);
