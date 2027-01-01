// Fenêtre principale : réglages, aperçu de la zone avec la webcam, capture, enregistrement et export.
(() => {
  'use strict';

  const $ = (id) => document.getElementById(id);
  const api = window.api;
  const STORE = 'ssr.settings';
  const clamp = (v, min, max) => Math.min(max, Math.max(min, v));
  const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  // Les valeurs d'apparence utilisées par le script viennent des variables de style.css.
  const cssVar = (name) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();

  // ---------- Réglages mémorisés (jamais l'activation des sons) ----------

  const DEFAULTS = {
    mode: 'capture', displayId: null, shape: 'full', sizeW: null, sizeH: null,
    quality: 0, fps: 30, speed: 1, systemVolume: 100, micVolume: 100, micId: '', theme: 'system',
    cam: { enabled: false, deviceId: '', shape: 'rect', mirror: false, size: 0.22, fx: 0.97, fy: 0.96 },
  };

  function loadSettings() {
    let saved = null;
    try { saved = JSON.parse(localStorage.getItem(STORE)); } catch { /* réglages illisibles : par défaut */ }
    return { ...DEFAULTS, ...saved, cam: { ...DEFAULTS.cam, ...(saved && saved.cam) } };
  }

  const settings = loadSettings();
  const save = () => localStorage.setItem(STORE, JSON.stringify(settings));

  const state = {
    displays: [],
    region: null,          // zone rectangle ou libre choisie
    busy: false,
    systemOn: false,
    micOn: false,
    monitor: null,         // écoute du son du PC avant l'enregistrement (niveau)
    micStream: null,
    camStream: null,
    shot: null,            // image de l'écran pour l'aperçu
    session: null,         // enregistrement en cours
    last: null,            // {id, job} à exporter
  };
  const THEME_NAMES = { system: 'Auto', light: 'Clair', dark: 'Sombre' };
  const LANG_NAMES = { fr: 'FR', en: 'EN', zh: '中' };
  const SPEEDS = [0.5, 1, 2, 4];
  let customSpeed = !SPEEDS.includes(settings.speed);

  // Demandes en cours, et numéro de la dernière (les réponses dépassées sont abandonnées).
  const pending = { cam: null, mic: null, system: null, shot: 0 };
  const seq = { cam: 0, mic: 0, system: 0 };

  const camVideo = $('camVideo');
  const camBox = $('camBox');

  // ---------- Erreurs ----------

  function showError(message, kind = '') {
    $('error').dataset.kind = kind;
    $('errorText').textContent = message;
    $('error').hidden = false;
    if (state.session) note(message); // la fenêtre est masquée : le message passe par la barre
  }
  const hideError = () => { $('error').hidden = true; };

  const errorText = (e) => String((e && e.message) || e)
    .replace(/^Error invoking remote method '[^']*': (\w*Error: )?/, '');

  const DEVICES = {
    webcam: {
      absent: 'Aucune webcam détectée.',
      busy: 'La webcam est déjà utilisée par une autre application.',
      denied: 'Accès à la webcam refusé (Paramètres Windows > Confidentialité > Caméra).',
      silent: 'La webcam ne répond pas. Réessayez, ou relancez l’application.',
      other: 'Webcam indisponible',
    },
    mic: {
      absent: 'Aucun micro détecté.',
      busy: 'Le micro est déjà utilisé par une autre application.',
      denied: 'Accès au micro refusé (Paramètres Windows > Confidentialité > Microphone).',
      silent: 'Le micro ne répond pas. Réessayez, ou relancez l’application.',
      other: 'Micro indisponible',
    },
  };

  function deviceError(e, kind) {
    const text = DEVICES[kind];
    if (e.name === 'TimeoutError') return text.silent;
    if (e.name === 'NotFoundError' || e.name === 'OverconstrainedError') return text.absent;
    if (e.name === 'NotReadableError' || e.name === 'AbortError') return text.busy;
    if (e.name === 'NotAllowedError' || e.name === 'SecurityError') return text.denied;
    return `${text.other} : ${errorText(e)}`;
  }

  // ---------- Écrans et zone ----------

  const currentDisplay = () => state.displays.find((d) => d.id === settings.displayId)
    || state.displays.find((d) => d.primary) || state.displays[0];

  // Même calcul que main.js : à une échelle autre que 100 %, la dimension paire la plus proche.
  function physicalSize({ bounds, scaleFactor }) {
    const side = (value) => (scaleFactor === 1 ? value : 2 * Math.round(value * scaleFactor / 2));
    return { w: side(bounds.width), h: side(bounds.height) };
  }

  const fullRegion = (d) => ({ displayId: d.id, shape: 'rect', bbox: { x: 0, y: 0, w: 1, h: 1 } });

  function currentRegion() {
    const d = currentDisplay();
    if (!d) return null;
    return settings.shape === 'full' ? fullRegion(d) : state.region;
  }

  // Taille en pixels de la zone filmée (null tant qu'elle n'est pas choisie).
  function regionSize(region) {
    if (!region) return null;
    const d = state.displays.find((x) => x.id === region.displayId) || currentDisplay();
    const { w, h } = physicalSize(d);
    return Compose.cropPixels(region.bbox, w, h);
  }

  async function refreshDisplays() {
    const displays = await api.getDisplays();
    if (JSON.stringify(displays) === JSON.stringify(state.displays)) return;
    state.displays = displays;
    const select = $('display');
    select.replaceChildren(...displays.map((d, i) => {
      const { w, h } = physicalSize(d);
      return new Option(`${d.label || `Écran ${i + 1}`} — ${w} × ${h}${d.primary ? ' (principal)' : ''}`, d.id);
    }));
    const current = currentDisplay();
    if (current) settings.displayId = current.id;
    if (state.region && !displays.some((d) => d.id === state.region.displayId)) state.region = null;
    state.shot = null;
    render();
  }

  function requestedSize() {
    const { sizeW, sizeH } = settings;
    if (settings.shape !== 'rect' || (!sizeW && !sizeH)) return undefined;
    if (!sizeW || !sizeH) throw new Error('Indiquez la largeur et la hauteur, ou laissez les deux vides.');
    // pas de réduction ici : la fenêtre de sélection réduit à l'écran et le signale
    return { w: Math.min(sizeW, 100000), h: Math.min(sizeH, 100000) };
  }

  async function pickRegion() {
    const size = requestedSize();
    const region = await api.selectRegion({
      shape: settings.shape,
      ...(size && { size }),
      displayId: currentDisplay().id,
    });
    if (!region) return null;
    state.region = region;
    if (region.displayId !== settings.displayId) {
      settings.displayId = region.displayId;
      state.shot = null;
      save();
    }
    render();
    await wait(200); // le temps que les fenêtres de sélection disparaissent de l'écran
    refreshPreview();
    return region;
  }

  // ---------- Affichage ----------

  function press(id, value) {
    for (const b of $(id).children) b.setAttribute('aria-pressed', String(b.dataset.value === String(value)));
  }

  function render() {
    const video = settings.mode === 'video';
    document.body.dataset.mode = settings.mode;
    press('mode', settings.mode);
    press('shape', settings.shape);
    press('quality', settings.quality);
    press('camShape', settings.cam.shape);
    press('fps', settings.fps);
    press('speedPresets', customSpeed ? 'other' : settings.speed);
    press('theme', settings.theme);
    press('lang', I18n.lang());
    $('themeText').textContent = THEME_NAMES[settings.theme];
    $('langText').textContent = LANG_NAMES[I18n.lang()];
    $('title').textContent = video ? 'Vidéo' : 'Capture';

    $('displayRow').hidden = state.displays.length < 2;
    if (currentDisplay()) $('display').value = currentDisplay().id;

    // Ligne « Taille » : largeur et hauteur demandées (rectangle), sinon la taille de la zone.
    const { shape } = settings;
    const size = regionSize(currentRegion());
    const rect = shape === 'rect';
    $('sizeFields').hidden = !rect;
    // en rectangle, la taille de la zone choisie est écrite, sauf si c'est exactement celle demandée
    const asRequested = size && size.w === settings.sizeW && size.h === settings.sizeH;
    $('regionText').hidden = rect && (!size || asRequested);
    $('regionText').textContent = size ? `${size.w} × ${size.h} px` : 'Aucune zone choisie';
    $('sizeW').value = settings.sizeW || '';
    $('sizeH').value = settings.sizeH || '';
    $('sizeW').placeholder = 'libre';
    $('sizeH').placeholder = 'libre';
    $('pick').hidden = shape === 'full';
    $('pick').textContent = size ? 'Modifier' : 'Choisir';
    $('pick').disabled = state.busy;

    const enlarged = size && settings.quality > size.h;
    const taken = video ? 'filmé' : 'capturé';
    $('qualityNote').textContent = enlarged ? `agrandie (${size.h}p ${taken}s)` : '';
    $('qualityNote').title = enlarged ? `La zone ${taken}e fait ${size.w} × ${size.h} px : l’image sera agrandie.` : '';

    for (const kind of ['system', 'mic']) {
      const on = state[`${kind}On`];
      $(`${kind}On`).checked = on;
      $(`${kind}State`).textContent = on ? 'Activé' : 'Désactivé';
      $(`${kind}Controls`).hidden = !on;
      $(`${kind}Volume`).value = settings[`${kind}Volume`];
      $(`${kind}VolumeText`).textContent = `${settings[`${kind}Volume`]} %`;
    }
    $('micDevice').hidden = !state.micOn;

    const camOn = settings.cam.enabled;
    const camShown = camOn && !!state.camStream;
    $('camOn').checked = camOn;
    $('camState').textContent = camOn ? 'Activée' : 'Désactivée';
    $('camDevice').hidden = !camOn;
    $('camMirror').checked = settings.cam.mirror;
    $('camPanel').hidden = !camShown;
    $('camBox').hidden = !camShown;

    $('speed').hidden = !customSpeed;
    $('speed').value = settings.speed;

    $('go').textContent = video ? 'Démarrer' : 'Capturer';
    $('go').disabled = state.busy || !state.displays.length;
    drawPreview();
  }

  // Le menu reste en place ; l'aperçu n'est dessiné que sur la page des réglages.
  function showView(name) {
    for (const id of ['setup', 'recording', 'result']) $(id).hidden = id !== name;
    $('previewBlock').hidden = name !== 'setup';
    for (const button of $('mode').children) button.disabled = name !== 'setup';
    $(name).parentElement.scrollTop = 0;
  }

  // ---------- Périphériques ----------

  function fillDevices(select, devices, selected, fallback) {
    const list = devices.filter((d) => d.deviceId && d.deviceId !== 'communications' && d.deviceId !== 'default');
    const options = list.map((d, i) => new Option(d.label || `${fallback} ${i + 1}`, d.deviceId));
    options.unshift(new Option(`${fallback} par défaut`, ''));
    select.replaceChildren(...options);
    select.value = list.some((d) => d.deviceId === selected) ? selected : '';
  }

  async function refreshDevices() {
    const devices = await navigator.mediaDevices.enumerateDevices();
    fillDevices($('camDevice'), devices.filter((d) => d.kind === 'videoinput'), settings.cam.deviceId, 'Caméra');
    fillDevices($('micDevice'), devices.filter((d) => d.kind === 'audioinput'), settings.micId, 'Micro');
  }

  // Même délai que pour l'écran : sans lui, un périphérique muet laisserait le bouton principal gris.
  const answered = (promise, late) => Recorder.within(promise, Recorder.CAPTURE_TIMEOUT, 'sans réponse', late);

  // Ouvre le périphérique choisi ; s'il n'existe plus, celui par défaut.
  async function openDevice(kind, deviceId, extra) {
    const get = (id) => answered(navigator.mediaDevices.getUserMedia({
      [kind]: { ...extra, ...(id && { deviceId: { exact: id } }) },
    }), stopStream);
    try {
      return await get(deviceId);
    } catch (e) {
      if (deviceId && (e.name === 'OverconstrainedError' || e.name === 'NotFoundError')) return get('');
      throw e;
    }
  }

  const stopStream = (stream) => stream && stream.getTracks().forEach((t) => t.stop());

  function setMic(on) {
    const n = ++seq.mic;
    pending.mic = null; // une demande précédente, même sans réponse, ne compte plus
    stopStream(state.micStream);
    state.micStream = null;
    Recorder.setSource('mic', null);
    state.micOn = on;
    render();
    updateMeters();
    if (!on) return;
    pending.mic = (async () => {
      try {
        const stream = await openDevice('audio', settings.micId);
        if (n !== seq.mic) return stopStream(stream);
        state.micStream = stream;
        Recorder.setSource('mic', stream);
        stream.getAudioTracks()[0].onended = () => {
          setMic(false);
          showError(state.session ? 'Micro déconnecté : la suite de la vidéo sera sans micro.' : 'Micro déconnecté.');
        };
        await refreshDevices();
      } catch (e) {
        if (n !== seq.mic) return;
        state.micOn = false;
        showError(deviceError(e, 'mic'));
      }
      render();
      updateMeters();
    })();
  }

  function closeMonitor() {
    seq.system++;
    pending.system = null;
    stopStream(state.monitor);
    state.monitor = null;
    Recorder.setSource('system', null);
  }

  // Écoute le son du PC pour afficher son niveau avant l'enregistrement.
  function openMonitor() {
    closeMonitor();
    const n = seq.system;
    pending.system = (async () => {
      try {
        const stream = await Recorder.getDisplay({ displayId: currentDisplay().id, systemAudio: true, fps: 1 });
        stream.getVideoTracks().forEach((t) => t.stop());
        if (n !== seq.system) return stopStream(stream);
        if (!stream.getAudioTracks().length) throw new Error('aucune piste audio');
        state.monitor = stream;
        Recorder.setSource('system', new MediaStream(stream.getAudioTracks()));
      } catch (e) {
        if (n !== seq.system) return;
        state.systemOn = false;
        // capture bloquée : garder ce message, ne pas le remplacer par « son indisponible »
        showError(e.name === 'TimeoutError' ? e.message : `Le son du PC n’est pas disponible (${errorText(e)}).`);
      }
      render();
      updateMeters();
    })();
  }

  function setSystem(on) {
    state.systemOn = on;
    if (on) openMonitor();
    else closeMonitor();
    render();
    updateMeters();
  }

  function releaseCamera() {
    camVideo.srcObject = null;
    stopStream(state.camStream);
    state.camStream = null;
  }

  function setCamera() {
    const n = ++seq.cam;
    pending.cam = null;
    releaseCamera();
    render();
    if (!settings.cam.enabled) return;
    pending.cam = (async () => {
      try {
        const stream = await openDevice('video', settings.cam.deviceId,
          { width: { ideal: 1280 }, height: { ideal: 720 }, frameRate: { ideal: 30 } });
        if (n !== seq.cam) return stopStream(stream);
        state.camStream = stream;
        // Toujours branchée à la vidéo de l'aperçu, même masquée : un flux que personne ne lit bloque les images de
        // la vignette, qui ouvre la même caméra.
        camVideo.srcObject = stream;
        stream.getVideoTracks()[0].onended = () => {
          showError('Webcam déconnectée.');
          if (state.session) return loseCamera();
          settings.cam.enabled = false;
          releaseCamera();
          render();
        };
        if (state.session) camVideo.play().catch(() => {});
        else await answered(camVideo.play()); // ouverte mais sans image
        await refreshDevices();
      } catch (e) {
        if (n !== seq.cam) return;
        releaseCamera();
        settings.cam.enabled = false;
        showError(deviceError(e, 'webcam'));
      }
      render();
    })();
  }

  // ---------- Aperçu de la zone et de la webcam ----------

  const previewShown = () => !$('setup').hidden;
  // Partie de l'écran montrée par l'aperçu, et place de la zone dedans (0 à 1 de l'aperçu).
  let view = { x: 0, y: 0, s: 1 };
  let zone = { x: 0, y: 0, w: 1, h: 1 };

  // Tout l'écran ; pour une petite zone, on s'en approche pour pouvoir placer la webcam.
  function setPreviewZone(bbox) {
    const s = clamp(Math.max(bbox.w, bbox.h) * 1.25, 0.1, 1);
    view = {
      s,
      x: clamp(bbox.x + bbox.w / 2 - s / 2, 0, 1 - s),
      y: clamp(bbox.y + bbox.h / 2 - s / 2, 0, 1 - s),
    };
    zone = { x: (bbox.x - view.x) / s, y: (bbox.y - view.y) / s, w: bbox.w / s, h: bbox.h / s };
  }

  // Nouvelle image de l'écran (seulement quand l'aperçu est visible).
  async function refreshPreview() {
    if (!previewShown() || !currentDisplay()) return;
    const n = ++pending.shot;
    const displayId = currentDisplay().id;
    try {
      const png = await api.screenshot(displayId);
      const bitmap = await createImageBitmap(new Blob([png], { type: 'image/png' }));
      if (n !== pending.shot) return;
      if (state.shot) state.shot.bitmap.close();
      state.shot = { displayId, bitmap };
      drawPreview();
    } catch (e) {
      console.warn('Aperçu indisponible', e);
    }
  }

  // Zone de référence de la webcam : la zone choisie, ou tout l'écran en attendant.
  const previewRegion = () => currentRegion() || fullRegion(currentDisplay());

  const camAspect = () => (camVideo.videoWidth ? camVideo.videoWidth / camVideo.videoHeight : 16 / 9);

  const place = (element, r) => {
    element.style.left = `${r.x * 100}%`;
    element.style.top = `${r.y * 100}%`;
    element.style.width = `${r.w * 100}%`;
    element.style.height = `${r.h * 100}%`;
  };

  function drawPreview() {
    if (!previewShown() || !currentDisplay()) return;
    const region = previewRegion();
    const screen = physicalSize(currentDisplay());
    const box = $('preview');
    const maxHeight = parseFloat(cssVar('--preview-max-height'));
    const w = Math.round(Math.min(box.parentElement.clientWidth, 360, maxHeight * screen.w / screen.h));
    const h = Math.round(w * screen.h / screen.w);
    box.style.width = `${w}px`;
    box.style.height = `${h}px`;
    setPreviewZone(region.bbox);

    const canvas = $('previewScreen');
    canvas.width = Math.round(w * devicePixelRatio);
    canvas.height = Math.round(h * devicePixelRatio);
    const ctx = canvas.getContext('2d');
    if (state.shot && state.shot.displayId === region.displayId) {
      const { bitmap } = state.shot;
      ctx.drawImage(bitmap, view.x * bitmap.width, view.y * bitmap.height,
        view.s * bitmap.width, view.s * bitmap.height, 0, 0, canvas.width, canvas.height);
    }

    const chosen = currentRegion();
    const free = Compose.isFree(region);
    const full = settings.shape === 'full';
    const frame = $('zoneFrame');
    frame.hidden = free || !chosen;
    frame.classList.toggle('full', full);
    // « écran entier » : le cadre est légèrement en retrait pour rester visible
    place(frame, full ? { x: 0, y: 0, w: (w - 8) / w, h: (h - 8) / h } : zone);
    if (!full && chosen) {
      // Assombrit ce qui est hors de la zone.
      const zx = zone.x * canvas.width;
      const zy = zone.y * canvas.height;
      const zw = zone.w * canvas.width;
      const zh = zone.h * canvas.height;
      const outline = () => {
        if (!free) {
          ctx.beginPath();
          return ctx.rect(zx, zy, zw, zh);
        }
        ctx.save();
        ctx.translate(zx, zy);
        Compose.freePath(ctx, region, zw, zh);
        ctx.restore();
      };
      outline();
      ctx.rect(0, 0, canvas.width, canvas.height);
      ctx.fillStyle = cssVar('--preview-shade');
      ctx.fill('evenodd');
      if (free) {
        outline();
        ctx.setLineDash([4 * devicePixelRatio, 3 * devicePixelRatio]);
        ctx.lineWidth = 2 * devicePixelRatio;
        ctx.strokeStyle = cssVar('--zone-line');
        ctx.stroke();
      }
    }
    placeCamera();
  }

  const camRect = () => {
    const size = regionSize(previewRegion());
    return Compose.webcamRect(settings.cam, size.w, size.h, camAspect());
  };

  // Vidéo d'une zone libre : à l'écran, la vignette reste dans le tracé ; l'aperçu la montre au même endroit.
  function inShape(r) {
    const region = previewRegion();
    if (settings.mode !== 'video' || region.shape !== 'free') return r;
    const size = regionSize(region);
    const { x, y, w, h } = region.bbox;
    const fitted = Fit.fitBubble({ x: r.x * size.w, y: r.y * size.h, width: r.w * size.w, height: r.h * size.h }, {
      mode: 'set',
      circle: settings.cam.shape === 'circle',
      polygon: region.points.map(([px, py]) => [(px - x) / w * size.w, (py - y) / h * size.h]),
      zone: { x: 0, y: 0, width: size.w, height: size.h },
    });
    return { x: fitted.x / size.w, y: fitted.y / size.h, w: fitted.width / size.w, h: fitted.height / size.h };
  }

  function placeCamera() {
    if (!currentDisplay()) return;
    const r = inShape(camRect()); // par rapport à la zone
    place(camBox, {
      x: zone.x + r.x * zone.w, y: zone.y + r.y * zone.h, w: r.w * zone.w, h: r.h * zone.h,
    });
    camBox.classList.toggle('mirror', settings.cam.mirror);
    camBox.classList.toggle('circle', settings.cam.shape === 'circle');
  }

  // Applique une taille et un coin haut gauche (normalisés par rapport à la zone).
  function moveCamera(size, x, y) {
    const cam = settings.cam;
    cam.size = clamp(size, 0.05, 1);
    const r = camRect();
    if (r.w < 1) cam.fx = clamp(x / (1 - r.w), 0, 1);
    if (r.h < 1) cam.fy = clamp(y / (1 - r.h), 0, 1);
    placeCamera();
  }

  camBox.addEventListener('pointerdown', (down) => {
    if (down.button !== 0) return;
    down.preventDefault();
    const resize = down.target.id === 'camHandle';
    const start = inShape(camRect()); // là où la vignette est montrée
    const preview = $('preview').getBoundingClientRect();
    // taille de la zone à l'écran : les déplacements lui sont rapportés
    const bounds = { width: preview.width * zone.w, height: preview.height * zone.h };
    camBox.setPointerCapture(down.pointerId);

    const move = (e) => {
      const dx = (e.clientX - down.clientX) / bounds.width;
      const dy = (e.clientY - down.clientY) / bounds.height;
      if (!resize) return moveCamera(settings.cam.size, start.x + dx, start.y + dy);
      // Le coin haut gauche reste fixe ; la taille suit le plus grand déplacement.
      const ratio = start.w / start.h;
      const wide = Math.abs(dx * bounds.width) >= Math.abs(dy * bounds.height);
      const width = wide ? start.w + dx : (start.h + dy) * ratio;
      moveCamera(Math.min(width, 1 - start.x, (1 - start.y) * ratio), start.x, start.y);
    };
    const end = () => {
      camBox.removeEventListener('pointermove', move);
      camBox.removeEventListener('pointerup', end);
      camBox.removeEventListener('pointercancel', end);
      save();
    };
    camBox.addEventListener('pointermove', move);
    camBox.addEventListener('pointerup', end);
    camBox.addEventListener('pointercancel', end);
  });

  // La molette agrandit ou réduit la webcam autour de son centre.
  camBox.addEventListener('wheel', (e) => {
    e.preventDefault();
    const r = inShape(camRect());
    const size = clamp(r.w * (e.deltaY < 0 ? 1.08 : 1 / 1.08), 0.05, 1);
    const k = size / r.w;
    moveCamera(size, r.x + r.w * (1 - k) / 2, r.y + r.h * (1 - k) / 2);
    save();
  }, { passive: false });

  camVideo.addEventListener('resize', () => previewShown() && placeCamera());

  // ---------- Niveaux sonores ----------

  let meterTimer = null;

  function drawMeters() {
    if (document.hidden) return;
    const prefix = state.session ? 'rec' : '';
    for (const kind of ['system', 'mic']) {
      const id = prefix ? `rec${kind === 'mic' ? 'Mic' : 'System'}Meter` : `${kind}Meter`;
      $(id).style.setProperty('--level', Recorder.level(kind).toFixed(3));
    }
  }

  function updateMeters() {
    const needed = state.systemOn || state.micOn;
    if (needed && !meterTimer) meterTimer = setInterval(drawMeters, 100);
    if (!needed && meterTimer) {
      clearInterval(meterTimer);
      meterTimer = null;
    }
  }

  // ---------- Capture ----------

  async function takeCapture(region) {
    const png = await api.screenshot(region.displayId);
    const out = await Compose.capture({
      png,
      region,
      quality: settings.quality,
      webcam: settings.cam.enabled ? { ...settings.cam, video: camVideo } : null,
    });
    await api.openEditor(out);
  }

  // ---------- Vidéo ----------

  let clock = null;

  const formatTime = (ms) => {
    const s = Math.floor(ms / 1000);
    const two = (n) => String(n).padStart(2, '0');
    return `${s >= 3600 ? `${Math.floor(s / 3600)}:` : ''}${two(Math.floor(s / 60) % 60)}:${two(s % 60)}`;
  };

  function drawClock() {
    const text = formatTime(state.session.rec.elapsed());
    if ($('time').textContent !== text) $('time').textContent = text;
  }

  function drawPause() {
    const { paused } = state.session.rec;
    $('recSystem').hidden = !state.systemOn;
    $('recMic').hidden = !state.micOn;
    $('pause').textContent = paused ? 'Reprendre' : 'Pause';
    $('dot').classList.toggle('paused', paused);
  }

  // ---------- Barre d'enregistrement ----------

  let notice = { text: '', until: 0 };
  let barSent = 0;

  function note(text) {
    notice = { text, until: performance.now() + 5000 };
    syncBar();
  }

  const barState = () => ({
    elapsed: state.session.rec.elapsed(),
    paused: state.session.rec.paused,
    busy: stopping,
    mic: state.micOn,
    system: state.systemOn,
    cam: settings.cam.enabled && !!state.camStream,
    notice: performance.now() < notice.until ? notice.text : '',
  });

  function syncBar() {
    if (!state.session) return;
    barSent = performance.now();
    api.barState(barState()).catch(() => {});
  }

  // Place et réglages de la vignette, d'après ceux choisis dans l'aperçu.
  function camOptions(region) {
    if (!settings.cam.enabled || !state.camStream) return null;
    const size = regionSize(region);
    const { width, height } = state.camStream.getVideoTracks()[0].getSettings();
    return {
      rect: Compose.webcamRect(settings.cam, size.w, size.h, width && height ? width / height : 16 / 9),
      deviceId: settings.cam.deviceId || '',
      shape: settings.cam.shape,
      mirror: settings.cam.mirror,
    };
  }

  async function toggleCam() {
    settings.cam.enabled = !(settings.cam.enabled && state.camStream);
    save();
    setCamera();
    await pending.cam;
    if (state.session && !stopping) await api.camShow(camOptions(state.session.region));
    syncBar();
  }

  // La webcam a disparu pendant la vidéo : plus de vignette, et le bouton de la barre s'éteint.
  function loseCamera() {
    releaseCamera();
    api.camShow(null).catch(() => {});
    syncBar();
  }

  function togglePause() {
    const { rec } = state.session;
    if (rec.paused) rec.resume();
    else rec.pause();
    drawPause();
    drawClock();
    syncBar();
  }

  // Jette la vidéo en cours et en commence une autre, avec les mêmes réglages.
  async function restartRecording() {
    const session = state.session;
    const wasPaused = session.rec.paused;
    if (!wasPaused) togglePause();
    const yes = await api.confirmRestart();
    if (state.session !== session || stopping) return; // arrêtée pendant la question
    if (!yes) {
      if (!wasPaused && session.rec.paused) togglePause();
      return;
    }
    stopping = true;
    syncBar();
    clearInterval(clock);
    try {
      await session.rec.stop();
      await api.recDiscard(session.rec.id);
      state.session = null;
      stopping = false;
      await startRecording(session.region);
    } catch (e) {
      state.session = null;
      stopping = false;
      showError(`Impossible de recommencer : ${errorText(e)}`);
      await endBar();
      showSetup();
    }
  }

  // Image de la zone, sans arrêter la vidéo ; la barre n'y est pas.
  async function takePhoto() {
    const { region } = state.session;
    const png = await api.screenshot(region.displayId);
    await api.savePhoto(await Compose.capture({ png, region, quality: 0, webcam: null }));
    note('Photo enregistrée dans Images › Super Screen Recorder');
  }

  async function barCommand(command) {
    if (!state.session || stopping) return;
    if (command === 'camLost') return loseCamera();
    if (command === 'barLost') return showError('La barre d’enregistrement s’est fermée : arrêtez la vidéo ici.');
    try {
      if (command === 'stop') await stopRecording();
      else if (command === 'pause') togglePause();
      else if (command === 'mic') { setMic(!state.micOn); syncBar(); await pending.mic; syncBar(); }
      else if (command === 'system') { setSystem(!state.systemOn); syncBar(); await pending.system; syncBar(); }
      else if (command === 'cam') await toggleCam();
      else if (command === 'restart') await restartRecording();
      else if (command === 'photo') await takePhoto();
    } catch (e) {
      showError(errorText(e));
    }
  }

  // La barre disparaît et la fenêtre principale revient.
  const endBar = () => api.barClose().catch((e) => showError(errorText(e)));

  // ---------- Enregistrement ----------

  async function startRecording(region) {
    const { systemOn } = state;
    if (systemOn) closeMonitor();
    let rec;
    let broken = false; // erreur arrivée avant la fin du démarrage
    const interrupt = (message) => {
      showError(message);
      broken = true;
      stopRecording();
    };
    try {
      rec = await Recorder.start({
        displayId: region.displayId,
        fps: settings.fps,
        systemAudio: systemOn,
        onError: (_kind, e) => interrupt(`Enregistrement interrompu : ${errorText(e)}`),
        onEnded: () => interrupt('La capture de l’écran s’est arrêtée.'),
        onAudioEnded: () => showError('Le son du PC s’est coupé : la suite de la vidéo sera sans ce son.'),
      });
    } catch (e) {
      if (systemOn) openMonitor();
      throw e;
    }
    state.session = { rec, region, quality: settings.quality, fps: settings.fps, speed: settings.speed };
    notice = { text: '', until: 0 };

    $('time').textContent = '00:00';
    $('pause').disabled = $('stop').disabled = false;
    drawPause();
    showView('recording');
    clock = setInterval(() => {
      drawClock();
      drawPause(); // les sons peuvent être activés ou coupés en route
      if (performance.now() - barSent >= 180) syncBar();
    }, 200);
    if (broken) return stopRecording();
    try {
      await api.barOpen({ region, state: barState(), cam: camOptions(region) });
    } catch (e) {
      showError(errorText(e)); // la fenêtre principale reste là, avec Pause et Arrêter
    }
  }

  async function buildJob({ rec, region, quality, fps, speed }, durationMs) {
    const crop = Compose.cropPixels(region.bbox, rec.width, rec.height);
    const height = Compose.outputHeight(quality, crop.w, crop.h);
    const job = {
      durationMs,
      crop: { ...region.bbox },
      hasAudio: rec.hasAudio,
      speed,
      height: height && Math.max(16, height), // plus petite taille acceptée à l'export
      fps,
    };
    if (Compose.isFree(region)) job.maskPng = await Compose.maskPng(region, crop.w, crop.h);
    return job;
  }

  let stopping = false;

  async function stopRecording() {
    const session = state.session;
    if (!session || stopping) return;
    stopping = true;
    $('pause').disabled = $('stop').disabled = true;
    syncBar();
    clearInterval(clock);
    try {
      const durationMs = await session.rec.stop();
      state.last = { id: session.rec.id, job: await buildJob(session, durationMs) };
    } catch (e) {
      showError(`Arrêt impossible : ${errorText(e)}`);
    }
    state.session = null;
    stopping = false;
    await endBar(); // après l'arrêt : les dessins et la vignette sont filmés jusqu'au bout
    if (state.camStream) {
      if (state.camStream.getVideoTracks()[0].readyState === 'ended') {
        setCamera(); // débranchée pendant l'enregistrement : on la rouvre, ou on la désactive
      } else {
        camVideo.srcObject = state.camStream;
        camVideo.play().catch(() => {});
      }
    } else if (settings.cam.enabled) {
      setCamera(); // perdue pendant la vidéo : on la rouvre, ou on la désactive
    }
    if (state.systemOn) openMonitor();
    if (state.last) await exportLast();
    else showSetup();
  }

  // ---------- Export ----------

  let exporting = false;

  function showResult(kind, text, path = '') {
    $('resultText').textContent = text;
    $('resultPath').textContent = path;
    $('progress').hidden = kind !== 'export';
    $('doneButtons').hidden = kind !== 'done';
    $('keptButtons').hidden = kind !== 'kept';
    $('discard').textContent = 'Supprimer';
    delete $('discard').dataset.confirm;
    showView('result');
  }

  async function exportLast() {
    const { id, job } = state.last;
    hideErrorIfExportError();
    $('progress').value = 0;
    showResult('export', 'Enregistrement de la vidéo…');
    exporting = true;
    try {
      const result = await api.recExport(id, job);
      if (result) {
        state.last = { ...state.last, path: result.path };
        showResult('done', 'Vidéo enregistrée', result.path);
      } else {
        showResult('kept', 'La vidéo n’est pas encore enregistrée.');
      }
    } catch (e) {
      showError(`Export impossible : ${errorText(e)}`, 'export');
      showResult('kept', 'La vidéo n’est pas encore enregistrée.');
    } finally {
      exporting = false;
    }
  }

  function hideErrorIfExportError() {
    if ($('error').dataset.kind === 'export') hideError();
  }

  function showSetup() {
    state.last = null;
    showView('setup');
    render();
    refreshPreview();
  }

  // ---------- Commandes ----------

  async function go() {
    if (state.busy || state.session) return;
    state.busy = true;
    hideError();
    render();
    try {
      // une capture n'a pas besoin des sons ; on attend aussi les demandes refaites entre-temps
      // (interrupteur éteint puis rallumé, autre périphérique choisi)
      const wanted = () => (settings.mode === 'video' ? [pending.cam, pending.mic, pending.system] : [pending.cam]);
      let asked;
      do {
        asked = wanted();
        await Promise.all(asked);
      } while (wanted().some((p, i) => p !== asked[i]));
      if (!$('error').hidden) return; // une source demandée vient d'échouer
      const region = currentRegion() || await pickRegion();
      if (!region) return;
      if (settings.mode === 'capture') await takeCapture(region);
      else await startRecording(region);
    } catch (e) {
      showError(errorText(e));
    } finally {
      state.busy = false;
      render();
    }
  }

  // Le processus principal règle nativeTheme ; le CSS suit prefers-color-scheme.
  function applyTheme() {
    api.setTheme(settings.theme).catch((e) => showError(`Thème non appliqué : ${errorText(e)}`));
  }

  // Un changement de zone, de forme ou d'écran oublie la zone choisie.
  function change(key, value, forgetRegion) {
    settings[key] = value;
    if (forgetRegion) state.region = null;
    save();
    render();
  }

  function onSegment(id, handler) {
    $(id).addEventListener('click', (e) => {
      const button = e.target.closest('button');
      if (button) handler(button.dataset.value);
    });
  }

  onSegment('mode', (v) => change('mode', v));
  onSegment('shape', (v) => {
    if (v !== settings.shape) change('shape', v, true);
  });
  onSegment('fps', (v) => change('fps', Number(v)));
  onSegment('quality', (v) => change('quality', Number(v)));
  onSegment('speedPresets', (v) => {
    customSpeed = v === 'other';
    if (!customSpeed) return change('speed', Number(v));
    render();
    $('speed').select();
  });
  onSegment('theme', (v) => {
    change('theme', v);
    applyTheme();
    closeMenus();
  });
  onSegment('lang', (v) => {
    I18n.set(v);
    closeMenus();
    render();
  });
  // le processus principal écrit ses boîtes de dialogue dans la même langue
  const sendLanguage = (lang) => api.setLanguage(lang).catch((e) => showError(errorText(e)));
  I18n.onChange(sendLanguage);
  sendLanguage(I18n.lang());

  // ---------- Menus en haut à droite ----------

  const MENUS = [['langButton', 'lang'], ['themeButton', 'theme']];
  function closeMenus(except) {
    for (const [button, menu] of MENUS) {
      if (menu === except) continue;
      if ($(menu).contains(document.activeElement)) $(button).focus();
      $(menu).hidden = true;
      $(button).setAttribute('aria-expanded', 'false');
    }
  }
  for (const [button, menu] of MENUS) {
    $(button).addEventListener('click', () => {
      closeMenus(menu);
      $(menu).hidden = !$(menu).hidden;
      $(button).setAttribute('aria-expanded', String(!$(menu).hidden));
    });
    // le focus quitte le bouton et son menu (Tab) : fermer
    $(button).parentElement.addEventListener('focusout', (e) => {
      if (e.relatedTarget && !e.currentTarget.contains(e.relatedTarget)) closeMenus();
    });
  }
  document.addEventListener('pointerdown', (e) => { if (!e.target.closest('.tool')) closeMenus(); });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeMenus(); });
  onSegment('camShape', (v) => {
    settings.cam.shape = v;
    save();
    render();
  });

  $('display').addEventListener('change', (e) => {
    change('displayId', e.target.value, true);
    state.shot = null;
    refreshPreview();
  });
  for (const id of ['sizeW', 'sizeH']) {
    $(id).addEventListener('change', (e) => {
      const n = Math.round(Number(e.target.value));
      change(id, n > 0 ? Math.max(16, n) : null, true);
    });
  }
  $('pick').addEventListener('click', async () => {
    if (state.busy) return;
    state.busy = true;
    hideError();
    render();
    try {
      await pickRegion();
    } catch (e) {
      showError(errorText(e));
    } finally {
      state.busy = false;
      render();
    }
  });
  $('speed').addEventListener('change', (e) => {
    const n = Number(e.target.value);
    change('speed', n > 0 ? clamp(n, 0.25, 16) : 1);
  });

  $('systemOn').addEventListener('change', (e) => { hideError(); setSystem(e.target.checked); });
  $('micOn').addEventListener('change', (e) => { hideError(); setMic(e.target.checked); });
  $('micDevice').addEventListener('change', (e) => {
    settings.micId = e.target.value;
    save();
    if (state.micOn) setMic(true);
  });
  for (const kind of ['system', 'mic']) {
    $(`${kind}Volume`).addEventListener('input', (e) => {
      settings[`${kind}Volume`] = Number(e.target.value);
      $(`${kind}VolumeText`).textContent = `${e.target.value} %`;
      Recorder.setVolume(kind, e.target.value / 100);
    });
    $(`${kind}Volume`).addEventListener('change', save);
  }

  $('camOn').addEventListener('change', (e) => {
    hideError();
    settings.cam.enabled = e.target.checked;
    save();
    setCamera();
  });
  $('camDevice').addEventListener('change', (e) => {
    settings.cam.deviceId = e.target.value;
    save();
    if (settings.cam.enabled) setCamera();
  });
  $('camMirror').addEventListener('change', (e) => {
    settings.cam.mirror = e.target.checked;
    save();
    placeCamera();
  });

  $('go').addEventListener('click', go);
  $('pause').addEventListener('click', togglePause);
  $('stop').addEventListener('click', stopRecording);

  $('openFolder').addEventListener('click', () => api.showInFolder(state.last.path)
    .catch((e) => showError(errorText(e))));
  $('again').addEventListener('click', () => {
    api.recDiscard(state.last.id).catch(() => {}); // fichiers temporaires de la session exportée
    hideError();
    showSetup();
  });
  $('retry').addEventListener('click', exportLast);
  $('discard').addEventListener('click', async () => {
    const button = $('discard');
    if (!button.dataset.confirm) {
      button.dataset.confirm = 'asked';
      button.textContent = 'Confirmer la suppression';
      return;
    }
    try { await api.recDiscard(state.last.id); } catch (e) { showError(errorText(e)); }
    showSetup();
  });

  $('errorClose').addEventListener('click', hideError);

  window.addEventListener('focus', async () => {
    if (state.session || state.busy || $('setup').hidden) return;
    await refreshDisplays();
    refreshPreview();
  });
  window.addEventListener('resize', drawPreview);
  // l'aperçu est dessiné avec des couleurs du CSS : il suit le changement de thème
  matchMedia('(prefers-color-scheme: dark)').addEventListener('change', drawPreview);
  navigator.mediaDevices.addEventListener('devicechange', refreshDevices);

  api.onBarCommand(barCommand);
  // la vignette a été déplacée ou redimensionnée : l'aperçu la retrouvera là
  api.onCamMoved(({ x, y, w, h }) => {
    settings.cam.size = w;
    settings.cam.fx = w < 1 ? x / (1 - w) : 0;
    settings.cam.fy = h < 1 ? y / (1 - h) : 0;
    save();
  });

  api.onExportProgress((ratio) => {
    if (!exporting) return;
    $('progress').value = ratio;
    $('resultText').textContent = `Export… ${Math.round(ratio * 100)} %`;
  });

  Recorder.setVolume('system', settings.systemVolume / 100);
  Recorder.setVolume('mic', settings.micVolume / 100);

  applyTheme();

  (async () => {
    render();
    try {
      await refreshDisplays();
      await refreshDevices();
    } catch (e) {
      showError(errorText(e));
    }
    setCamera();
    refreshPreview();
  })();
})();
