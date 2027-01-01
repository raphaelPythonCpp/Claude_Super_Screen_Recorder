"""Tests de la fenêtre principale, dans Chromium sans écran : faux window.api, écran, webcam et micro factices.

Aucun écran, webcam ni micro réels ne sont utilisés. ffprobe (facultatif) vérifie les vidéos enregistrées.

Linux :
  PYTHONPATH=<dossier des paquets Python> \
  PLAYWRIGHT_BROWSERS_PATH=<dossier des navigateurs Playwright> \
  python3 -B tests/test_ui.py [dossier où écrire des captures de contrôle]
"""
import base64
import json
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

from playwright.sync_api import sync_playwright

PAGE = (Path(__file__).resolve().parent.parent / "app" / "src" / "ui" / "index.html").as_uri()
SHOTS = Path(sys.argv[1]) if len(sys.argv) > 1 else None
FFPROBE = shutil.which("ffprobe")
FFMPEG = shutil.which("ffmpeg")

DISPLAY = {"id": "1", "label": "Écran intégré", "bounds": {"x": 0, "y": 0, "width": 1536, "height": 864},
           "scaleFactor": 1.25, "primary": True}  # 1920 × 1080 pixels physiques
SECOND = {"id": "2", "label": "Moniteur", "bounds": {"x": 1536, "y": 0, "width": 2560, "height": 1440},
          "scaleFactor": 1, "primary": False}

RED, GREEN, BLUE, YELLOW = (200, 0, 0), (0, 160, 0), (0, 0, 200), (220, 220, 0)
MAGENTA, CYAN = (255, 0, 255), (0, 255, 255)

# Faux window.api. L'écran est fait de quatre quarts de couleur ; la webcam factice (fakeCam) est
# magenta à gauche et cyan à droite.
FAKE = """
(() => {
  const config = %s;
  const t = window.__t = { config, calls: [], sessions: {}, prepared: null, editor: null, n: 0 };
  const log = (name, value) => t.calls.push([name, value]);
  const media = navigator.mediaDevices;
  const realGum = media.getUserMedia.bind(media);

  function paint(g, w, h, colors) {
    const cols = colors.length === 4 ? 2 : colors.length;
    const rows = colors.length === 4 ? 2 : 1;
    colors.forEach((c, i) => {
      g.fillStyle = `rgb(${c})`;
      g.fillRect((i %% cols) * w / cols, Math.floor(i / cols) * h / rows, w / cols, h / rows);
    });
  }
  const SCREEN = [[200,0,0], [0,160,0], [0,0,200], [220,220,0]];

  function canvasStream(w, h, colors) {
    const c = document.createElement('canvas');
    c.width = w; c.height = h;
    const g = c.getContext('2d');
    let n = 0;
    const draw = () => {
      paint(g, w, h, colors);
      g.fillStyle = '#fff';
      g.fillRect((n++ * 8) %% 200, 0, 8, 8);
    };
    draw();
    const timer = setInterval(draw, 33);
    const stream = c.captureStream(30);
    stream.getVideoTracks()[0].addEventListener('ended', () => clearInterval(timer));
    return stream;
  }

  media.getDisplayMedia = async (constraints) => {
    const p = t.prepared;
    log('getDisplayMedia', { constraints, prepared: p });
    if (!p) throw new Error('prepareCapture non appelé');
    t.prepared = null;
    if (config.displayError) throw new DOMException('refus', 'NotAllowedError');
    const stream = canvasStream(1920, 1080, SCREEN);
    t.screenTrack = stream.getVideoTracks()[0];
    if (config.hangCapture) return new Promise(() => {});
    if (constraints.audio && !t.noSystem) {
      const audio = new AudioContext();
      const oscillator = audio.createOscillator();
      const out = audio.createMediaStreamDestination();
      oscillator.connect(out);
      oscillator.start();
      t.systemTrack = out.stream.getAudioTracks()[0];
      stream.addTrack(t.systemTrack);
    }
    return stream;
  };

  media.getUserMedia = async (constraints) => {
    const kind = constraints.video ? 'video' : 'audio';
    log('getUserMedia', constraints);
    if ((t.hang || {})[kind]) {
      // périphérique muet ; __t.late() le fait répondre après coup
      return new Promise((done) => {
        t.late = async () => { t.lateStream = await realGum(constraints); done(t.lateStream); };
      });
    }
    const error = (t.mediaErrors || config.mediaErrors || {})[kind];
    if (error) throw new DOMException('refus', error);
    if (kind === 'video' && config.fakeCam) {
      t.camStream = canvasStream(640, 360, [[255,0,255], [0,255,255]]);
      return t.camStream;
    }
    const stream = await realGum(constraints);
    if (kind === 'video') t.camStream = stream;
    else t.micStream = stream;
    return stream;
  };

  window.api = {
    getDisplays: async () => config.displays,
    selectRegion: async (options) => {
      log('selectRegion', options);
      const region = (config.regions || {})[options.shape];
      return region ? { displayId: options.displayId, shape: options.shape, ...region } : null;
    },
    screenshot: async (displayId) => {
      log('screenshot', displayId);
      const c = new OffscreenCanvas(1920, 1080);
      paint(c.getContext('2d'), 1920, 1080, SCREEN);
      return new Uint8Array(await (await c.convertToBlob({ type: 'image/png' })).arrayBuffer());
    },
    openEditor: async (png) => { t.editor = png; log('openEditor', png.length); },
    prepareCapture: async (options) => { log('prepareCapture', options); t.prepared = options; },
    recStart: async () => {
      if (t.startError) throw new Error("Error invoking remote method 'recStart': Error: disque plein");
      const id = `session${++t.n}`;
      t.sessions[id] = { screen: [], webcam: [] };
      log('recStart', id);
      return id;
    },
    recWrite: async (id, kind, data) => {
      if (config.writeError) throw new Error("Error invoking remote method 'recWrite': Error: disque plein");
      if (!(data instanceof Uint8Array)) throw new Error('recWrite : Uint8Array attendu');
      t.sessions[id][kind].push(data);
    },
    recExport: async (id, job) => {
      log('recExport', { id, job: job.maskPng ? { ...job, maskPng: job.maskPng.length } : job });
      t.job = job;
      const result = (config.exports || []).shift() || 'ok';
      t.progress(0.42);
      await new Promise((r) => setTimeout(r, 400));
      if (result === 'error') throw new Error("Error invoking remote method 'recExport': Error: ffmpeg a échoué");
      return result === 'ok' ? { path: 'C:\\\\Users\\\\moi\\\\Videos\\\\Enregistrement.mp4' } : null;
    },
    recDiscard: async (id) => log('recDiscard', id),
    onExportProgress: (cb) => { t.progress = cb; },
    // barre d'enregistrement : la page principale la commande et reçoit ses boutons (__t.command)
    barOpen: async (options) => {
      log('barOpen', options);
      if (config.barError) throw new Error("Error invoking remote method 'barOpen': Error: Barre indisponible : test");
      t.states = [options.state];
    },
    barState: async (state) => { (t.states = t.states || []).push(state); },
    barClose: async () => log('barClose', null),
    onBarCommand: (cb) => { t.command = cb; },
    camShow: async (cam) => log('camShow', cam),
    onCamMoved: (cb) => { t.camMoved = cb; },
    confirmRestart: async () => {
      log('confirmRestart', null);
      return new Promise((done) => { t.answer = done; });
    },
    savePhoto: async (png) => {
      if (t.photoError) throw new Error("Error invoking remote method 'savePhoto': Error: dossier protégé");
      t.photo = png;
      log('savePhoto', png.length);
      return 'C:\\\\Users\\\\moi\\\\Pictures\\\\Capture.png';
    },
    showInFolder: async (path) => log('showInFolder', path),
    setTheme: async (theme) => log('setTheme', theme),
    setLanguage: async (lang) => log('setLanguage', lang),
  };
})();
"""

LEVEL = "parseFloat(document.querySelector('#%s').style.getPropertyValue('--level')) > %s"

failures = []
count = 0


def check(label, condition, detail=""):
    global count
    count += 1
    if not condition:
        failures.append(label)
        print("ÉCHEC", label, detail)


# le flux de la webcam est branché à la vidéo de la fenêtre principale, qui le lit
CAM_READ = """(() => { const v = document.querySelector('#camVideo');
  return !!v.srcObject && v.srcObject.getVideoTracks()[0].readyState === 'live' && !v.paused; })()"""

class App:
    def __init__(self, browser, settings=None, scheme="light", size=(860, 540), **config):
        config.setdefault("displays", [DISPLAY])
        self.context = browser.new_context(viewport={"width": size[0], "height": size[1]}, color_scheme=scheme,
                                           permissions=["camera", "microphone"], locale="fr-FR")
        self.page = p = self.context.new_page()
        self.errors = []
        p.on("pageerror", lambda e: self.errors.append(str(e)))
        p.on("console", lambda m: m.type == "error" and self.errors.append(m.text))
        p.add_init_script(FAKE % json.dumps(config))
        if settings is not None:
            p.add_init_script("if (!localStorage.seeded) { localStorage.seeded = 1; "
                              f"localStorage.setItem('ssr.settings', JSON.stringify({json.dumps(settings)})); }}")
        p.goto(PAGE)
        self.until("!!document.querySelector('#go') && !document.querySelector('#go').disabled")

    def click(self, selector):
        self.page.click(selector)

    def theme(self, value):
        self.page.click("#themeButton")
        self.page.click(THEMES % value)

    def language(self, value):
        self.page.click("#langButton")
        self.page.click(f"#lang [data-value='{value}']")

    def seg(self, name, value):
        self.page.click(f"#{name} [data-value='{value}']")

    def js(self, expression, arg=None):
        return self.page.evaluate(expression, arg)

    def calls(self, name):
        return [v for n, v in self.js("__t.calls") if n == name]

    def visible(self, selector):
        return self.page.is_visible(selector)

    def text(self, selector):
        return self.page.text_content(selector)

    def wait(self, ms):
        self.page.wait_for_timeout(ms)

    def until(self, expression, timeout=20000):
        """wait_for_function évalue du texte, ce que la CSP de la page interdit : on interroge en boucle."""
        for _ in range(timeout // 50):
            if self.js(expression):
                return
            self.wait(50)
        raise TimeoutError(expression)

    def shot(self, name):
        if SHOTS:
            SHOTS.mkdir(parents=True, exist_ok=True)
            self.page.screenshot(path=str(SHOTS / f"ui_{name}.png"), full_page=True)

    def layout(self, label):
        """Rien ne dépasse : ni la fenêtre en largeur, ni le contenu d'une ligne."""
        bad = self.js("""() => {
            const out = [];
            if (document.documentElement.scrollWidth > innerWidth) out.push('fenêtre');
            for (const row of document.querySelectorAll('.set, .nav, .content')) {
              if (row.offsetParent && row.scrollWidth > row.clientWidth + 1)
                out.push(`${row.className} ${row.textContent.trim().slice(0, 30)} ${row.scrollWidth}>${row.clientWidth}`);
            }
            // un élément aligné à droite peut déborder à gauche, ce que scrollWidth ne voit pas
            for (const box of document.querySelectorAll('.set-controls')) {
              if (!box.offsetParent) continue;
              const b = box.getBoundingClientRect();
              for (const child of box.children) {
                const c = child.getBoundingClientRect();
                if (c.width && (c.left < b.left - 1 || c.right > b.right + 1 || c.height > 48))
                  out.push(`${child.id || child.className} dépasse (${Math.round(c.left - b.left)}, ${Math.round(c.height)} px)`);
              }
            }
            return out;
        }""")
        check(f"{label} : rien ne déborde", not bad, bad)
        hidden = self.js("""() => {
            const credit = document.querySelector('.view:not([hidden]) .credit');
            if (!credit || !credit.offsetParent || innerWidth < 600) return [];
            const out = [], content = document.querySelector('.content'), at = content.scrollTop;
            const go = document.querySelector('#go').getBoundingClientRect();
            const c = credit.getBoundingClientRect();
            if (go.bottom > innerHeight + 1 || go.right > innerWidth + 1 || go.top < 0) out.push('bouton hors fenêtre');
            if (c.right > go.left + 1 && c.bottom > go.top && c.top < go.bottom) out.push('mention sur le bouton');
            if (c.bottom > innerHeight + 1 || c.left < 0) out.push('mention hors fenêtre');
            content.scrollTop = content.scrollHeight;   // en bas, le pied ne doit plus rien recouvrir
            const foot = credit.parentElement.getBoundingClientRect();
            const rows = [...document.querySelectorAll('.view:not([hidden]) .set')].filter((e) => e.offsetParent);
            const last = rows.at(-1).getBoundingClientRect();
            if (last.bottom > foot.top + 1) out.push(`dernière ligne sous le pied ${last.bottom} > ${foot.top}`);
            content.scrollTop = at;
            return out;
        }""")
        check(f"{label} : la mention ne cache aucune commande", not hidden, hidden)

    def command(self, name):
        """Un bouton de la barre : le processus principal le relaie à la page (sans attendre la suite)."""
        self.js("(name) => { __t.command(name); }", name)

    def state(self):
        return self.js("__t.states.at(-1)")

    def bar_until(self, condition, timeout=8000):
        """Attend un état envoyé à la barre ; `s` le désigne dans la condition."""
        self.until(f"(() => {{ const s = __t.states.at(-1); return {condition}; }})()", timeout)

    def settings(self):
        return self.js("JSON.parse(localStorage.getItem('ssr.settings'))")

    def camera_ready(self):
        self.until(
            "document.querySelector('#camVideo').videoWidth > 0 && !document.querySelector('#camPanel').hidden")
        self.wait(400)

    def capture(self, points):
        """Clique sur le bouton principal et rend (largeur, hauteur, pixels demandés) de l'image ouverte."""
        self.js("__t.editor = null")
        self.click("#go")
        self.until("!!__t.editor")
        return self.pixels("__t.editor", points)

    def pixels(self, expression, points):
        return self.js("""async (points) => {
            const image = await createImageBitmap(new Blob([%s], { type: 'image/png' }));
            const c = new OffscreenCanvas(image.width, image.height);
            const g = c.getContext('2d');
            g.drawImage(image, 0, 0);
            return [image.width, image.height,
              points.map(([x, y]) => [...g.getImageData(Math.floor(x * (image.width - 1)),
                                                       Math.floor(y * (image.height - 1)), 1, 1).data])];
        }""" % expression, points)

    def record(self, seconds=1.5):
        self.click("#go")
        self.page.wait_for_selector("#recording:not([hidden])", timeout=20000)
        self.wait(seconds * 1000)

    def stop(self, expected="#doneButtons"):
        self.click("#stop")
        self.page.wait_for_selector(f"{expected}:not([hidden])", timeout=20000)

    def recorded(self, session, kind):
        data = self.js("""async ([id, kind]) => {
            const blob = new Blob(__t.sessions[id][kind]);
            return await new Promise((done) => {
              const reader = new FileReader();
              reader.onload = () => done(reader.result.split(',')[1] || '');
              reader.readAsDataURL(blob);
            });
        }""", [session, kind])
        return base64.b64decode(data)

    def close(self, label):
        check(f"{label} : aucune erreur JavaScript ni CSP", not self.errors, self.errors)
        self.context.close()


def probe(data):
    """Codecs, dimensions, durée et plus grand trou entre deux images d'une vidéo."""
    with tempfile.TemporaryDirectory() as folder:
        path = Path(folder) / "video.webm"
        path.write_bytes(data)
        out = subprocess.run([FFPROBE, "-v", "error", "-show_entries",
                              "stream=codec_name,codec_type,width,height:packet=pts_time,codec_type",
                              "-of", "json", str(path)], capture_output=True, text=True, check=True).stdout
    info = json.loads(out)
    times = [float(p["pts_time"]) for p in info["packets"] if p.get("codec_type") == "video"]
    streams = {s["codec_type"]: s for s in info["streams"]}
    gap = max((b - a for a, b in zip(times, times[1:])), default=0)
    return streams, times[-1] - times[0], gap


def near(pixel, color, tolerance=12):
    return all(abs(a - b) <= tolerance for a, b in zip(pixel, color)) and pixel[3] == 255


def test_startup(browser):
    app = App(browser)
    check("sons décochés au démarrage", not app.page.is_checked("#systemOn") and not app.page.is_checked("#micOn"))
    check("webcam décochée au premier démarrage", not app.page.is_checked("#camOn"))
    check("aucun périphérique ouvert", not app.calls("getUserMedia") and not app.calls("prepareCapture"))
    check("un seul écran : choix masqué", not app.visible("#display"))
    check("mode capture", app.text("#go") == "Capturer" and not app.visible("#systemOn")
          and app.text("#title") == "Capture")
    check("thème auto appliqué au démarrage", app.calls("setTheme") == ["system"], app.calls("setTheme"))
    app.wait(300)
    check("aperçu de l'écran dès l'ouverture", app.visible("#preview") and len(app.calls("screenshot")) == 1)
    app.layout("capture")
    app.shot("capture")
    app.seg("mode", "video")
    check("mode vidéo", app.text("#go") == "Démarrer" and app.visible("#systemOn") and app.visible("#speedPresets")
          and app.visible("#fps") and not app.visible("#speed"))
    app.layout("vidéo")
    app.shot("video")
    app.close("démarrage")

    app = App(browser, displays=[DISPLAY, SECOND])
    check("deux écrans : choix affiché", app.visible("#display"))
    app.page.select_option("#display", "2")
    app.seg("shape", "rect")
    app.page.fill("#sizeW", "800")
    app.page.fill("#sizeH", "5000")
    app.click("#pick")
    app.wait(100)
    options = app.calls("selectRegion")[-1]
    check("écran et taille exacte transmis tels quels (la sélection réduit et le signale)",
          options == {"shape": "rect", "size": {"w": 800, "h": 5000}, "displayId": "2"}, options)
    app.page.fill("#sizeH", "")
    app.click("#pick")
    app.wait(100)
    check("largeur seule refusée", app.visible("#error") and "largeur et la hauteur" in app.text("#errorText"))
    app.shot("erreur_taille")
    app.close("écrans")


REGION = {"bbox": {"x": 0.25, "y": 0.25, "w": 0.5, "h": 0.5}}
TRIANGLE = {"bbox": {"x": 0.25, "y": 0.25, "w": 0.5, "h": 0.5}, "points": [[0.25, 0.25], [0.75, 0.25], [0.25, 0.75]]}
QUARTERS = [[0.1, 0.1], [0.9, 0.1], [0.1, 0.9], [0.9, 0.9]]


def test_sizes_reported(browser):
    # Écran à 150 % dont la taille logique est arrondie : 1707 × 960 vaut 2560 × 1440, comme dans main.js.
    scaled = {**DISPLAY, "bounds": {"x": 0, "y": 0, "width": 1707, "height": 960}, "scaleFactor": 1.5}
    app = App(browser, displays=[scaled], regions={"rect": {"bbox": {"x": 0, "y": 0, "w": 0.3125, "h": 1}}})
    check("taille physique comme main.js", app.text("#regionText") == "2560 × 1440 px", app.text("#regionText"))
    app.seg("shape", "rect")
    app.page.fill("#sizeW", "800")
    app.page.fill("#sizeH", "5000")
    app.click("#pick")
    app.wait(400)
    check("taille réduite par la sélection : la taille réelle est écrite",
          app.visible("#regionText") and app.text("#regionText") == "800 × 1440 px", app.text("#regionText"))
    app.layout("taille réduite")
    app.shot("taille_reduite")
    app.page.fill("#sizeH", "1440")
    app.click("#pick")
    app.wait(400)
    check("taille exacte obtenue : pas de répétition", not app.visible("#regionText"))
    app.close("tailles")


def test_capture(browser):
    app = App(browser, regions={"rect": REGION, "free": TRIANGLE})
    w, h, px = app.capture(QUARTERS)
    check("capture plein écran native", (w, h) == (1920, 1080), (w, h))
    check("couleurs plein écran", all(near(p, c) for p, c in zip(px, [RED, GREEN, BLUE, YELLOW])), px)

    app.seg("shape", "rect")
    check("aucune zone encore", app.page.get_attribute("#sizeW", "placeholder") == "libre"
          and app.text("#pick") == "Choisir")
    w, h, px = app.capture(QUARTERS)
    check("zone demandée au clic sur Capturer", len(app.calls("selectRegion")) == 1)
    check("capture recadrée", (w, h) == (960, 540), (w, h))
    check("couleurs de la zone", all(near(p, c) for p, c in zip(px, [RED, GREEN, BLUE, YELLOW])), px)
    shown = [app.page.get_attribute(f"#size{a}", "placeholder") for a in "WH"]
    check("taille de zone affichée", app.visible("#regionText") and app.text("#regionText") == "960 × 540 px"
          and shown == ["libre", "libre"] and app.text("#pick") == "Modifier", (app.text("#regionText"), shown))
    check("pas de note en natif", app.text("#qualityNote") == "")
    app.seg("quality", "1080")
    check("note d'agrandissement", app.visible("#qualityNote") and "540p capturés" in app.text("#qualityNote"),
          app.text("#qualityNote"))
    app.layout("note de qualité")
    app.shot("note_qualite")
    w, h, _ = app.capture([])
    check("qualité 1080p", (w, h) == (1920, 1080), (w, h))
    app.seg("quality", "480")
    w, h, _ = app.capture([])
    check("qualité 480p, proportions", (w, h) == (853, 480), (w, h))
    check("zone réutilisée", len(app.calls("selectRegion")) == 1)

    app.seg("quality", "0")
    app.seg("shape", "free")
    check("changer de forme oublie la zone", "Aucune zone" in app.text("#regionText"))
    w, h, px = app.capture([[0.1, 0.1], [0.9, 0.9], [0.8, 0.05], [0.95, 0.6]])
    check("forme libre : dimensions", (w, h) == (960, 540), (w, h))
    check("forme libre : dedans gardé", near(px[0], RED) and near(px[2], GREEN), px)
    check("forme libre : dehors transparent", px[1][3] == 0 and px[3][3] == 0, px)
    app.close("capture")

    app = App(browser)
    app.seg("shape", "rect")
    app.wait(300)
    shots = len(app.calls("screenshot"))
    app.click("#go")
    app.wait(500)
    check("sélection annulée : rien", len(app.calls("screenshot")) == shots and not app.calls("openEditor")
          and not app.visible("#error") and app.page.is_enabled("#go"))
    app.close("annulation")


def drag(app, start, end):
    app.page.mouse.move(*start)
    app.page.mouse.down()
    app.page.mouse.move(*end, steps=5)
    app.page.mouse.up()


def test_webcam(browser):
    cam = {"enabled": True, "deviceId": "disparue", "shape": "rect", "mirror": False, "size": 0.25, "fx": 1, "fy": 1}
    app = App(browser, {"cam": cam}, fakeCam=True, regions={"free": TRIANGLE})
    app.camera_ready()
    # Zone 1920 × 1080, webcam 16/9 : quart de la largeur et de la hauteur, en bas à droite.
    points = [[0.76, 0.9], [0.99, 0.9], [0.7, 0.9], [0.9, 0.7]]
    _, _, px = app.capture(points)
    check("webcam incrustée", near(px[0], MAGENTA) and near(px[1], CYAN), px)
    check("hors webcam : l'écran", near(px[2], YELLOW) and near(px[3], YELLOW), px)
    app.click("#camMirror")
    _, _, px = app.capture(points)
    check("miroir", near(px[0], CYAN) and near(px[1], MAGENTA), px)
    app.click("#camMirror")

    # Rond : carré de 480 px (1440..1920, 600..1080), coins transparents à la webcam.
    app.seg("camShape", "circle")
    _, _, px = app.capture([[0.755, 0.565], [0.995, 0.995], [0.82, 0.78], [0.93, 0.78]])
    check("rond : coins = écran", near(px[0], YELLOW) and near(px[1], YELLOW), px)
    check("rond : centre = webcam", near(px[2], MAGENTA) and near(px[3], CYAN), px)
    app.shot("webcam_rond")
    app.seg("camShape", "rect")

    # Déplacement à la souris jusqu'en haut à gauche, puis redimensionnement.
    app.page.locator("#preview").scroll_into_view_if_needed()
    preview = app.page.locator("#preview").bounding_box()
    box = app.page.locator("#camBox").bounding_box()
    check("aperçu : webcam en bas à droite",
          abs(box["x"] + box["width"] - preview["x"] - preview["width"]) < 2
          and abs(box["y"] + box["height"] - preview["y"] - preview["height"]) < 2, (preview, box))
    drag(app, (box["x"] + box["width"] / 2, box["y"] + box["height"] / 2), (preview["x"] - 50, preview["y"] - 50))
    saved = app.settings()["cam"]
    check("webcam déplacée et mémorisée", saved["fx"] == 0 and saved["fy"] == 0, saved)
    handle = app.page.locator("#camHandle").bounding_box()
    drag(app, (handle["x"] + 5, handle["y"] + 5),
         (preview["x"] + preview["width"] / 2, preview["y"] + preview["height"] / 3))
    saved = app.settings()["cam"]
    check("webcam redimensionnée (coin fixe)", abs(saved["size"] - 0.5) < 0.03 and saved["fx"] == 0
          and saved["fy"] == 0, saved)
    _, _, px = app.capture([[0.02, 0.02], [0.45, 0.45], [0.6, 0.2], [0.2, 0.6]])
    check("image conforme à l'aperçu", near(px[0], MAGENTA) and near(px[1], CYAN) and near(px[2], GREEN)
          and near(px[3], BLUE), px)
    app.page.locator("#camBox").hover()
    app.page.mouse.wheel(0, 300)
    app.wait(200)
    check("molette", app.settings()["cam"]["size"] < saved["size"], app.settings()["cam"])

    app.seg("shape", "free")
    app.click("#pick")
    app.wait(600)
    app.shot("libre_webcam")
    app.close("webcam")

    app = App(browser, {"cam": {**cam, "deviceId": ""}})  # caméra factice de Chromium
    app.camera_ready()
    check("caméra listée avec son nom", app.page.locator("#camDevice option").count() >= 2)
    app.shot("webcam_apercu")
    app.click("#camOn")
    app.wait(200)
    check("webcam coupée : panneau masqué et caméra libérée", not app.visible("#camPanel")
          and app.js("__t.camStream.getVideoTracks()[0].readyState") == "ended")
    app.close("webcam factice")


def test_video(browser):
    app = App(browser, {"mode": "video", "fps": 30, "speed": 1,
                        "cam": {"enabled": True, "shape": "circle", "mirror": True, "size": 0.2, "fx": 0, "fy": 1}},
              fakeCam=True, regions={"rect": REGION})
    app.camera_ready()
    app.click("#systemOn")
    app.click("#micOn")
    app.until(LEVEL % ("systemMeter", 0.3), 5000)
    app.until(LEVEL % ("micMeter", 0.05), 8000)
    check("réglages du son visibles", app.visible("#systemControls") and app.visible("#micControls")
          and app.visible("#micDevice") and app.text("#micState") == "Activé")
    app.seg("speedPresets", "other")
    app.page.fill("#speed", "40")
    app.page.press("#speed", "Tab")
    check("vitesse bornée à 16", app.page.input_value("#speed") == "16")
    app.seg("speedPresets", "2")
    app.layout("autre vitesse")
    app.seg("fps", "60")
    app.seg("quality", "480")
    app.seg("shape", "rect")
    app.click("#pick")
    app.wait(500)
    app.layout("tout activé")
    app.shot("video_complete")
    app.record(seconds=1.5)
    opened = app.calls("barOpen")
    check("barre ouverte une fois, sur la zone", len(opened) == 1
          and opened[0]["region"] == {"displayId": "1", "shape": "rect", **REGION}, opened)
    first = opened[0]["state"]
    check("barre : état de départ", sorted(first) == sorted(["elapsed", "paused", "busy", "mic", "system", "cam",
                                                             "notice"])
          and first["paused"] is False and first["busy"] is False and first["mic"] is True and first["system"] is True
          and first["cam"] is True and first["notice"] == "" and 0 <= first["elapsed"] < 1000, first)
    cam = opened[0]["cam"]
    check("vignette : réglages de l'aperçu", sorted(cam) == sorted(["rect", "deviceId", "shape", "mirror"])
          and cam["shape"] == "circle" and cam["mirror"] is True and cam["deviceId"] == "", cam)
    r = cam["rect"]
    check("vignette : ronde en bas à gauche de la zone", r["x"] == 0 and abs(r["w"] - 0.2) < 1e-9
          and abs(r["w"] * 960 - r["h"] * 540) < 1e-6 and abs(r["y"] + r["h"] - 1) < 1e-9, r)
    count_before = app.js("__t.states.length")
    app.wait(2000)
    rate = (app.js("__t.states.length") - count_before) / 2
    check("état envoyé à la barre environ 5 fois par seconde", 3.5 <= rate <= 6.5, rate)
    check("écran préparé avec le son du PC",
          app.calls("prepareCapture")[-1] == {"displayId": "1", "systemAudio": True}, app.calls("prepareCapture"))
    check("webcam toujours branchée pendant l'enregistrement (sinon la vignette reste vide)", app.js(CAM_READ))
    app.click("#pause")
    paused = app.text("#time")
    app.shot("pause")
    app.wait(2000)
    check("durée figée en pause", app.text("#time") == paused and app.text("#pause") == "Reprendre", paused)
    app.click("#pause")
    app.wait(1500)
    check("barre : pas d'interrupteur de pinceau dans la fenêtre principale", app.page.locator("#brush").count() == 0)
    app.layout("enregistrement")
    app.shot("enregistrement")
    app.click("#stop")
    app.until("document.querySelector('#resultText').textContent.startsWith('Export…')")
    app.shot("export")
    app.page.wait_for_selector("#doneButtons:not([hidden])")
    app.layout("terminé")
    app.shot("termine")
    check("barre fermée à l'arrêt", len(app.calls("barClose")) == 1)
    check("barre : occupée pendant l'arrêt", app.state()["busy"] is True, app.state())

    sent = app.calls("recExport")[-1]
    job = sent["job"]
    check("job : champs du contrat",
          sorted(job) == sorted(["durationMs", "crop", "hasAudio", "speed", "height", "fps"]), job)
    check("job : durée hors pauses", 4900 <= job["durationMs"] <= 7000, job["durationMs"])
    check("job : recadrage", job["crop"] == REGION["bbox"], job["crop"])
    check("job : son, vitesse, qualité, images/s",
          job["hasAudio"] is True and job["speed"] == 2 and job["height"] == 480 and job["fps"] == 60, job)

    if FFPROBE:
        check("aucune piste de webcam à part (la vignette est filmée)", app.recorded(sent["id"], "webcam") == b"")
        for kind in ("screen",):
            streams, duration, gap = probe(app.recorded(sent["id"], kind))
            video = streams["video"]
            print(f"  {kind} : {video['codec_name']} {video['width']}×{video['height']}, "
                  f"{duration:.2f} s (job {job['durationMs'] / 1000:.2f} s), plus grand trou {gap:.2f} s")
            check(f"{kind} : codec peu coûteux", video["codec_name"] in ("h264", "vp8"), video)
            check(f"{kind} : durée sans la pause",
                  abs(duration - job["durationMs"] / 1000) < 0.2 and gap < 0.5, (duration, gap))
            check(f"{kind} : piste audio", "audio" in streams, streams.keys())
    check("son du PC de nouveau écouté", len(app.calls("prepareCapture")) == 3, app.calls("prepareCapture"))

    app.click("#openFolder")
    check("ouvrir le dossier", app.calls("showInFolder") == [r"C:\Users\moi\Videos\Enregistrement.mp4"])
    app.click("#again")
    check("nouvelle vidéo", app.visible("#go") and app.calls("recDiscard") == [sent["id"]])
    check("aperçu rétabli", app.js("!!document.querySelector('#camVideo').srcObject"))

    app.page.reload()
    app.camera_ready()
    check("rechargement : sons toujours désactivés",
          not app.page.is_checked("#systemOn") and not app.page.is_checked("#micOn"))
    check("rechargement : réglages conservés",
          app.page.input_value("#speed") == "2"
          and app.page.get_attribute("#quality [data-value='480']", "aria-pressed") == "true"
          and app.page.is_checked("#camMirror")
          and app.page.get_attribute("#fps [data-value='60']", "aria-pressed") == "true",
          app.settings())
    saved = app.settings()
    check("aucune activation de son mémorisée", "systemOn" not in saved and "micOn" not in saved, saved)
    app.close("vidéo")


def test_export(browser):
    app = App(browser, {"mode": "video", "shape": "free"}, regions={"free": TRIANGLE},
              exports=["cancel", "error", "ok"])
    app.record()
    app.stop("#keptButtons")
    app.shot("non_exporte")
    sent = app.calls("recExport")[-1]
    job = sent["job"]
    check("sans son ni webcam", job["hasAudio"] is False and "webcam" not in job and job["height"] is None
          and job["speed"] == 1 and job["fps"] == 30, job)
    check("masque envoyé", job.get("maskPng", 0) > 100, job)
    w, h, px = app.pixels("__t.job.maskPng", [[0.1, 0.1], [0.9, 0.9], [0.9, 0.05], [0.05, 0.9]])
    check("masque : taille de la zone", (w, h) == (960, 540), (w, h))
    check("masque : blanc dedans, noir dehors",
          [p[0] for p in px] == [255, 0, 255, 255] and all(p[3] == 255 for p in px), px)
    if FFPROBE and FFMPEG:
        data = app.recorded(sent["id"], "screen")
        streams, _, _ = probe(data)
        check("piste son présente (pour activer un son en route) mais muette",
              "audio" in streams and peak(data, 0, 10) == 0, (streams.keys(), peak(data, 0, 10)))
    check("session conservée après annulation", not app.calls("recDiscard"))
    app.click("#retry")
    app.page.wait_for_selector("#error:not([hidden])")
    check("erreur d'export lisible", app.text("#errorText") == "Export impossible : ffmpeg a échoué",
          app.text("#errorText"))
    app.shot("erreur_export")
    app.click("#retry")
    app.page.wait_for_selector("#doneButtons:not([hidden])")
    check("réessai : même session", [c["id"] for c in app.calls("recExport")] == [sent["id"]] * 3)
    check("erreur effacée", not app.visible("#error"))
    app.close("export")

    app = App(browser, {"mode": "video"}, exports=["cancel"])
    app.record(seconds=0.8)
    app.stop("#keptButtons")
    app.click("#discard")
    check("suppression à confirmer", not app.calls("recDiscard") and "Confirmer" in app.text("#discard"))
    app.click("#discard")
    app.page.wait_for_selector("#setup:not([hidden])")
    check("session supprimée", len(app.calls("recDiscard")) == 1)
    app.close("suppression")


def test_errors(browser):
    for name, expected in (("NotFoundError", "Aucune webcam"), ("NotReadableError", "déjà utilisée"),
                           ("NotAllowedError", "refusé")):
        app = App(browser, mediaErrors={"video": name})
        app.click("#camOn")
        app.page.wait_for_selector("#error:not([hidden])")
        check(f"webcam {name}", expected in app.text("#errorText") and not app.page.is_checked("#camOn"),
              app.text("#errorText"))
        if name == "NotReadableError":
            app.shot("erreur_webcam")
        app.close(f"webcam {name}")

    app = App(browser, {"mode": "video"}, mediaErrors={"audio": "NotAllowedError"})
    app.click("#micOn")
    app.page.wait_for_selector("#error:not([hidden])")
    check("micro refusé", "micro refusé" in app.text("#errorText") and not app.page.is_checked("#micOn"))
    app.close("micro")

    app = App(browser, {"mode": "video"}, displayError=True)
    app.click("#go")
    app.page.wait_for_selector("#error:not([hidden])")
    check("capture d'écran refusée : erreur, réglages toujours là", app.visible("#go") and not app.calls("recStart"))
    app.click("#systemOn")
    app.wait(300)
    check("son du PC indisponible", "son du PC" in app.text("#errorText") and not app.page.is_checked("#systemOn"),
          app.text("#errorText"))
    app.close("écran refusé")

    app = App(browser, {"mode": "video"}, writeError=True)
    app.click("#go")
    app.page.wait_for_selector("#result:not([hidden])", timeout=20000)
    check("écriture impossible : arrêt et message", app.text("#errorText") == "Enregistrement interrompu : disque plein",
          app.text("#errorText"))
    app.close("écriture")

    app = App(browser, {"mode": "video"})
    app.record(seconds=1)
    app.js("() => { __t.screenTrack.stop(); __t.screenTrack.dispatchEvent(new Event('ended')); }")
    app.page.wait_for_selector("#doneButtons:not([hidden])", timeout=20000)
    check("écran perdu : enregistrement exporté", "arrêtée" in app.text("#errorText") and len(app.calls("recExport")) == 1)
    app.close("écran perdu")

    lose = "() => { const t = __t.camStream.getVideoTracks()[0]; t.stop(); t.dispatchEvent(new Event('ended')); }"
    videos = lambda: len([c for c in app.calls("getUserMedia") if "video" in c])
    app = App(browser, {"mode": "video", "cam": {"enabled": True}}, fakeCam=True)
    app.camera_ready()
    app.record(seconds=1)
    app.js(lose)
    app.wait(800)
    check("webcam perdue : l'écran continue", app.visible("#recording") and "Webcam" in app.text("#errorText"))
    check("webcam perdue : vignette retirée et message sur la barre", app.calls("camShow") == [None]
          and app.state()["notice"] == "Webcam déconnectée.", (app.calls("camShow"), app.state()))
    check("webcam perdue : la barre la montre éteinte", app.state()["cam"] is False, app.state())
    app.shot("enregistrement_erreur")
    app.stop()
    app.wait(1000)
    check("webcam rouverte après l'arrêt", app.js("__t.camStream.getVideoTracks()[0].readyState") == "live"
          and videos() == 2, (videos(), app.js("__t.camStream.getVideoTracks()[0].readyState")))
    app.click("#again")
    app.wait(1000)
    check("webcam perdue puis « Nouvelle vidéo » : interrupteur et aperçu d'accord",
          app.page.is_checked("#camOn") == app.visible("#camPanel"),
          {"interrupteur": app.page.is_checked("#camOn"), "aperçu": app.visible("#camPanel")})
    app.record(seconds=0.8)
    check("webcam perdue : la vidéo suivante a de nouveau la vignette (interrupteur « Activée »)",
          app.calls("barOpen")[-1]["cam"] is not None, app.calls("barOpen")[-1]["cam"])
    app.stop()
    app.close("webcam perdue")

    app = App(browser, {"mode": "video", "cam": {"enabled": True}}, fakeCam=True)
    app.camera_ready()
    app.record(seconds=1)
    app.js(lose)
    app.wait(500)
    app.command("cam")
    app.wait(1200)
    check("webcam perdue : un seul clic sur « webcam » la rallume", app.calls("camShow")[-1] is not None
          and app.state()["cam"] is True and videos() == 2, (app.calls("camShow"), app.state()))
    app.stop()
    app.close("webcam rallumée")

    # la vignette plante ou est fermée : « camLost » venu du processus principal
    app = App(browser, {"mode": "video", "cam": {"enabled": True}}, fakeCam=True)
    app.camera_ready()
    app.record(seconds=1)
    app.command("camLost")
    app.wait(500)
    check("vignette perdue : bouton éteint, caméra libérée", app.state()["cam"] is False
          and app.js("__t.camStream.getVideoTracks()[0].readyState") == "ended", app.state())
    app.command("barLost")
    app.wait(300)
    check("barre perdue : message dans la fenêtre principale, la vidéo continue", app.visible("#recording")
          and "barre" in app.text("#errorText") and app.visible("#stop"), app.text("#errorText"))
    app.stop()
    app.wait(800)
    app.click("#again")
    app.record(seconds=0.8)
    check("vignette perdue : la vidéo suivante a de nouveau la vignette",
          app.calls("barOpen")[-1]["cam"] is not None, app.calls("barOpen")[-1]["cam"])
    app.stop()
    app.close("vignette perdue")


THEMES = "#theme [data-value='%s']"
ALL_ON = {"mode": "video", "shape": "rect", "sizeW": 1280, "sizeH": 720, "quality": 1080,
          "cam": {"enabled": True, "shape": "circle", "mirror": True, "size": 0.25, "fx": 0.95, "fy": 0.92}}
ZONE = {"bbox": {"x": 1 / 6, "y": 1 / 6, "w": 2 / 3, "h": 2 / 3}}
BACKGROUND = "getComputedStyle(document.body).backgroundColor"
# Couleur d'un point de l'aperçu hors de la zone (assombri).
SHADE = "[...document.querySelector('#previewScreen').getContext('2d').getImageData(3, 3, 1, 1).data]"


def test_theme(browser):
    app = App(browser, ALL_ON, regions={"rect": ZONE}, fakeCam=True)
    app.camera_ready()
    app.click("#pick")
    app.wait(700)
    app.shot("maquette_clair")  # même état que designs/design_8.png
    app.layout("état de la maquette")
    check("thème clair : fond", app.js(BACKGROUND) == "rgb(243, 243, 243)", app.js(BACKGROUND))
    light = app.js(SHADE)
    app.theme("dark")
    check("sombre demandé et mémorisé", app.calls("setTheme") == ["system", "dark"]
          and app.settings()["theme"] == "dark", app.calls("setTheme"))
    app.page.emulate_media(color_scheme="dark")  # ce que fait nativeTheme dans Electron
    app.wait(400)
    check("thème sombre : fond", app.js(BACKGROUND) == "rgb(32, 32, 32)", app.js(BACKGROUND))
    check("aperçu redessiné avec les couleurs sombres", app.js(SHADE)[0] < light[0], (light, app.js(SHADE)))
    app.shot("maquette_sombre")
    app.click("#systemOn")
    app.click("#micOn")
    app.wait(600)
    app.layout("sombre, tout activé")
    app.shot("sombre_complet")
    app.record(seconds=0.8)
    app.shot("sombre_enregistrement")
    app.stop()
    app.shot("sombre_termine")
    app.click("#again")
    app.page.reload()
    app.camera_ready()
    check("choix du thème repris au démarrage", app.calls("setTheme") == ["dark"]
          and app.page.get_attribute(THEMES % "dark", "aria-pressed") == "true", app.calls("setTheme"))
    app.theme("light")
    app.theme("system")
    check("clair puis auto", app.calls("setTheme")[-2:] == ["light", "system"])
    app.close("thème")

    for mode in ("capture", "video"):
        app = App(browser, {"mode": mode, "theme": "dark"}, scheme="dark")
        app.wait(300)
        app.shot(f"sombre_{mode}")
        app.close(f"sombre {mode}")


# Textes et attributs affichés qui restent en français : connus du dictionnaire mais non traduits, ou accentués.
FRENCH_LEFT = """() => {
  const out = [], walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  const seen = (s) => {
    const t = s.replace('Écran intégré', 'X').trim(); // nom d'écran donné par le système
    if (!t || t === 'Français') return;
    const other = window.I18n.translate(t, window.I18n.lang());
    if (other !== t || /[éèêàçùîô]/i.test(t.replace(/Raphaël|Français/g, ''))) out.push(t);
  };
  while (walker.nextNode()) if (walker.currentNode.parentElement.tagName !== 'SCRIPT') seen(walker.currentNode.nodeValue);
  for (const e of document.querySelectorAll('[title],[aria-label],[placeholder]'))
    for (const a of ['title', 'aria-label', 'placeholder']) if (e.hasAttribute(a)) seen(e.getAttribute(a));
  seen(document.title);
  return [...new Set(out)];
}"""


def test_language(browser):
    app = App(browser, ALL_ON, size=(860, 590), displays=[DISPLAY, SECOND], regions={"rect": ZONE}, fakeCam=True,
              exports=["cancel"])
    app.camera_ready()
    check("langue du système au départ : français", app.text("#langText") == "FR"
          and app.js("document.documentElement.lang") == "fr" and app.calls("setLanguage") == ["fr"],
          app.calls("setLanguage"))
    app.click("#langButton")
    check("menu des langues ouvert, celle en cours marquée", app.page.is_visible("#lang")
          and app.page.get_attribute("#lang [data-value='fr']", "aria-pressed") == "true")
    app.click("#themeButton")
    check("un seul menu ouvert à la fois", app.page.is_visible("#theme") and not app.page.is_visible("#lang"))
    app.page.keyboard.press("Escape")
    check("Échap ferme le menu", not app.page.is_visible("#theme"))
    app.click("#langButton")
    app.click("#title")
    check("un clic ailleurs ferme le menu", not app.page.is_visible("#lang"))
    app.click("#systemOn")
    app.click("#micOn")
    app.wait(600)
    for code, short, title, go, page_lang in (("en", "EN", "Video", "Start", "en-GB"),
                                              ("zh", "中", "录像", "开始", "zh-CN"),
                                              ("fr", "FR", "Vidéo", "Démarrer", "fr"),
                                              ("en", "EN", "Video", "Start", "en-GB")):
        app.language(code)
        app.wait(300)
        check(f"{code} : titre, bouton et langue de la page", app.text("#langText") == short
              and app.text("#title") == title and app.text("#go") == go
              and app.js("document.documentElement.lang") == page_lang and app.calls("setLanguage")[-1] == code,
              (app.text("#title"), app.text("#go"), app.calls("setLanguage")))
        if code != "fr":
            left = app.js(FRENCH_LEFT)
            check(f"{code} : plus aucun texte en français (réglages)", not left, left)
        app.layout(f"{code}, 860 × 590")
        app.shot(f"langue_{code}")
        app.page.set_viewport_size({"width": 760, "height": 500})
        app.wait(200)
        app.layout(f"{code}, 760 × 500")
        app.shot(f"langue_{code}_760")
        app.page.set_viewport_size({"width": 860, "height": 590})
    app.record(seconds=0.8)
    app.stop("#keptButtons")
    left = app.js(FRENCH_LEFT)
    check("anglais : vidéo non enregistrée sans français", not left, left)
    app.click("#discard")
    check("anglais : la suppression demande confirmation", app.text("#discard") == "Confirm deletion"
          and not app.calls("recDiscard"), app.text("#discard"))
    app.click("#discard")
    app.wait(300)
    check("anglais : la confirmation supprime", len(app.calls("recDiscard")) == 1 and app.visible("#setup"))
    app.page.reload()
    app.camera_ready()
    check("langue reprise au démarrage", app.text("#langText") == "EN" and app.calls("setLanguage") == ["en"],
          app.calls("setLanguage"))
    app.close("langues")


def test_sizes(browser):
    """Fenêtre plus étroite ou plus petite que prévu, et le cas le plus chargé à la taille normale."""
    for size in ((490, 800), (760, 500)):
        app = App(browser, ALL_ON, size=size, displays=[DISPLAY, SECOND], regions={"rect": ZONE}, fakeCam=True)
        app.camera_ready()
        app.click("#systemOn")
        app.click("#micOn")
        app.wait(600)
        app.layout(f"fenêtre {size[0]} × {size[1]}")
        app.shot(f"fenetre_{size[0]}")
        check(f"{size} : bouton principal atteignable", app.page.locator("#go").is_visible())
        app.click("#go")
        app.page.wait_for_selector("#recording:not([hidden])")
        app.layout(f"enregistrement {size[0]}")
        app.stop()
        app.close(f"fenêtre {size[0]}")


def test_fixes(browser):
    app = App(browser, {"mode": "video"})
    app.click("#systemOn")
    app.click("#micOn")
    app.wait(600)
    check("son du PC écouté sans traitement de la voix, en stéréo",
          app.calls("getDisplayMedia")[-1]["constraints"]["audio"] == {"echoCancellation": False,
              "noiseSuppression": False, "autoGainControl": False, "channelCount": 2},
          app.calls("getDisplayMedia")[-1]["constraints"]["audio"])
    app.click("#go")
    app.page.wait_for_selector("#recording:not([hidden])")
    app.js("__t.systemTrack.dispatchEvent(new Event('ended'))")
    check("son du PC coupé pendant l'enregistrement : averti",
          app.visible("#error") and "son du PC s’est coupé" in app.text("#errorText"), app.text("#errorText"))
    app.stop()

    app.click("#again")
    app.js("() => { window.realStart = MediaRecorder.prototype.start; MediaRecorder.prototype.start = () => {}; }")
    app.click("#go")
    app.page.wait_for_selector("#error:not([hidden])", timeout=30000)
    check("enregistreur qui ne démarre jamais : message et bouton de nouveau actif",
          "n’a pas démarré" in app.text("#errorText") and not app.page.is_disabled("#go")
          and app.calls("recDiscard")[-1] == app.js("`session${__t.n}`"), app.text("#errorText"))
    app.js("() => { MediaRecorder.prototype.start = window.realStart; }")
    app.click("#errorClose")
    app.click("#go")
    app.page.wait_for_selector("#recording:not([hidden])")
    app.wait(500)
    check("nouvel essai : l'enregistrement démarre, avec le niveau du micro",
          app.js(LEVEL % ("recMicMeter", 0)) or app.js(LEVEL % ("recSystemMeter", 0)))
    app.stop()
    app.close("corrections")

    app = App(browser, {"mode": "video"}, hangCapture=True)
    app.click("#go")
    app.page.wait_for_selector("#error:not([hidden])", timeout=30000)
    check("capture qui ne répond pas : message", "ne répond pas" in app.text("#errorText")
          and not app.page.is_disabled("#go"), app.text("#errorText"))
    app.close("capture bloquée")

    app = App(browser, {"mode": "video"}, regions={"rect": {"bbox": {"x": 0, "y": 0, "w": 1, "h": 0.25}}})
    app.seg("shape", "rect")
    app.click("#pick")
    app.seg("quality", "1080")
    check("note en mode vidéo", "270p filmés" in app.text("#qualityNote"), app.text("#qualityNote"))
    check("zone très fine : la largeur reste limitée à 8192", app.js("Compose.outputHeight(1080, 3840, 6)") == 12)
    app.close("libellés")

    thin = {"rect": {"bbox": {"x": 0, "y": 0.5, "w": 1, "h": 2 / 1080}}}
    app = App(browser, {"mode": "capture"}, regions=thin)
    app.seg("shape", "rect")
    app.click("#pick")
    app.seg("quality", "1080")
    app.click("#go")
    app.wait(1500)
    width = app.js("__t.editor ? new DataView(__t.editor.buffer, __t.editor.byteOffset).getUint32(16) : 0")
    check("capture d'une zone très fine : image produite", 0 < width <= 8192 and not app.visible("#error"),
          (width, app.text("#errorText")))
    app.seg("mode", "video")
    app.record(seconds=0.8)
    app.stop()
    check("vidéo d'une zone très fine : hauteur acceptée à l'export",
          app.calls("recExport")[-1]["job"]["height"] == 16, app.calls("recExport")[-1]["job"]["height"])
    app.close("zone très fine")

    app = App(browser, {"mode": "video"})
    app.js("() => { Recorder.CAPTURE_TIMEOUT = 2000; __t.hang = { video: true, audio: true }; }")
    app.click("#camOn")
    app.click("#go")
    app.page.wait_for_selector("#error:not([hidden])", timeout=10000)
    check("webcam muette : message, bouton de nouveau actif",
          "La webcam ne répond pas" in app.text("#errorText") and not app.page.is_disabled("#go")
          and not app.page.is_checked("#camOn") and not app.calls("recStart"), app.text("#errorText"))
    app.js("() => __t.late()")
    app.wait(500)
    check("webcam arrivée trop tard : refermée",
          app.js("__t.lateStream.getTracks().every((t) => t.readyState === 'ended')"))
    app.click("#errorClose")
    app.click("#micOn")
    app.page.wait_for_selector("#error:not([hidden])", timeout=10000)
    check("micro muet : message", "Le micro ne répond pas" in app.text("#errorText")
          and not app.page.is_checked("#micOn"), app.text("#errorText"))
    app.click("#errorClose")
    for box in ("#camOn", "#camOn", "#micOn", "#micOn"):
        app.click(box)
    app.click("#go")
    app.page.wait_for_selector("#recording:not([hidden])", timeout=1500)  # bien avant le délai
    check("périphériques muets désactivés : « Démarrer » n'attend plus", not app.visible("#error"))
    app.stop()
    app.click("#again")
    app.click("#micOn")
    app.seg("mode", "capture")
    app.click("#go")
    app.wait(1000)
    check("capture : le micro muet n'est pas attendu", len(app.calls("openEditor")) == 1)
    app.close("périphériques muets")

    app = App(browser, {"mode": "video"}, hangCapture=True)
    app.click("#systemOn")
    app.page.wait_for_selector("#error:not([hidden])", timeout=30000)
    app.wait(500)
    check("capture bloquée avec le son du PC : le message reste juste", "ne répond pas" in app.text("#errorText")
          and not app.page.is_checked("#systemOn"), app.text("#errorText"))
    app.close("son du PC bloqué")


def peak(data, start, end):
    """Amplitude maximale (16 bits) du son entre deux instants, en secondes."""
    with tempfile.TemporaryDirectory() as folder:
        path = Path(folder) / "video.webm"
        path.write_bytes(data)
        raw = subprocess.run([FFMPEG, "-v", "error", "-i", str(path), "-map", "0:a", "-ac", "1", "-ar", "8000",
                              "-af", "aresample=async=1:first_pts=0", "-f", "s16le", "pipe:1"],
                             capture_output=True, check=True).stdout
    samples = memoryview(raw).cast("h")[int(start * 8000):int(end * 8000)]
    return max((abs(v) for v in samples), default=0)


def test_bar_sound(browser):
    """Micro et son du PC activés puis coupés pendant la vidéo : présents dans le fichier aux bons moments."""
    app = App(browser, {"mode": "video"})
    app.record(seconds=1.5)
    mark = {}

    def toggle(command, key, value, then, name):
        app.command(command)
        app.bar_until(f"s.{key} === {'true' if value else 'false'}")
        mark[name] = app.state()["elapsed"] / 1000
        app.wait(then)

    toggle("mic", "mic", True, 2500, "mic_on")
    check("micro allumé en route : interrupteur et niveau", app.js("__t.command && true")
          and not app.page.locator("#recMic").is_hidden())
    toggle("mic", "mic", False, 1500, "mic_off")
    check("micro coupé en route : libéré", app.js("__t.micStream.getTracks().every((t) => t.readyState === 'ended')"))
    toggle("system", "system", True, 2000, "system_on")
    check("son du PC demandé en cours de route",
          app.calls("prepareCapture")[-1] == {"displayId": "1", "systemAudio": True}, app.calls("prepareCapture"))
    toggle("system", "system", False, 1500, "system_off")
    app.command("stop")
    app.page.wait_for_selector("#doneButtons:not([hidden])", timeout=20000)
    sent = app.calls("recExport")[-1]
    job = sent["job"]
    check("job : son activé en route", job["hasAudio"] is True, job)
    if FFPROBE and FFMPEG:
        data = app.recorded(sent["id"], "screen")
        spans = {
            "silence au départ": (0.1, mark["mic_on"] - 0.4, False),
            "micro": (mark["mic_on"] + 0.2, mark["mic_off"] - 0.2, True),
            "silence entre les deux": (mark["mic_off"] + 0.4, mark["system_on"] - 0.5, False),
            "son du PC": (mark["system_on"] + 0.2, mark["system_off"] - 0.2, True),
            "silence à la fin": (mark["system_off"] + 0.4, job["durationMs"] / 1000, False),
        }
        levels = {name: peak(data, a, b) for name, (a, b, _) in spans.items()}
        print("  son (amplitude max) :", levels, {k: round(v, 2) for k, v in mark.items()})
        for name, (_, _, loud) in spans.items():
            check(f"fichier : {name}", (levels[name] > 500) if loud else (levels[name] < 100), (levels[name], mark))
    app.close("sons en route")


def test_bar_silent(browser):
    """Micro et son du PC éteints dès le départ, puis seule source coupée en route : l'écriture continue."""
    size = "__t.sessions['session%d'].screen.reduce((n, c) => n + c.length, 0)"
    app = App(browser, {"mode": "video"})
    app.record(seconds=2.5)
    first = app.js(size % 1)
    app.wait(3000)
    check("sans aucun son : les morceaux continuent d'arriver sur le disque", 0 < first < app.js(size % 1),
          (first, app.js(size % 1)))
    app.command("stop")
    app.page.wait_for_selector("#doneButtons:not([hidden])", timeout=20000)
    job = app.calls("recExport")[-1]["job"]
    if FFPROBE and FFMPEG:
        data = app.recorded("session1", "screen")
        streams, duration, gap = probe(data)
        check("sans aucun son : vidéo entière, piste muette, hasAudio faux", job["hasAudio"] is False
              and abs(duration - job["durationMs"] / 1000) < 0.25 and gap < 0.5 and peak(data, 0, 60) == 0,
              (job, duration, gap))
    app.click("#again")

    for source, key in (("mic", "mic"), ("system", "system")):
        app.click(f"#{source}On")
        app.wait(800)
        app.record(seconds=1.5)
        session = app.js("__t.n")
        app.command(source)
        app.bar_until(f"!s.{key}")
        off = app.state()["elapsed"] / 1000
        app.wait(1500)
        before = app.js(size % session)
        app.wait(2500)
        check(f"seule source ({source}) coupée en route : les morceaux continuent d'arriver",
              before < app.js(size % session), (before, app.js(size % session)))
        app.command("stop")
        app.page.wait_for_selector("#doneButtons:not([hidden])", timeout=20000)
        job = app.calls("recExport")[-1]["job"]
        if FFPROBE and FFMPEG:
            data = app.recorded(f"session{session}", "screen")
            streams, duration, gap = probe(data)
            after = peak(data, off + 0.5, job["durationMs"] / 1000)
            check(f"seule source ({source}) coupée : vidéo entière, son avant, silence après",
                  job["hasAudio"] is True and abs(duration - job["durationMs"] / 1000) < 0.25 and gap < 0.5
                  and peak(data, 0, off - 0.3) > 500 and after < 100,
                  (job["durationMs"], duration, gap, peak(data, 0, off - 0.3), after))
        app.click("#again")
    app.close("sans son")


def test_bar_commands(browser):
    cam = {"enabled": True, "shape": "rect", "mirror": False, "size": 0.25, "fx": 1, "fy": 1}
    app = App(browser, {"mode": "video", "shape": "rect", "quality": 480, "cam": cam}, fakeCam=True,
              regions={"rect": REGION})
    app.camera_ready()
    app.command("stop")
    app.command("photo")
    app.command("cam")
    app.wait(300)
    check("sans vidéo, les commandes de la barre sont sans effet", not app.calls("savePhoto")
          and not app.calls("recExport") and app.settings()["cam"]["enabled"] is True)
    app.record(seconds=1)

    # pause
    app.command("pause")
    app.bar_until("s.paused")
    frozen = app.state()["elapsed"]
    app.wait(1200)
    check("pause : durée figée, fenêtre principale d'accord", app.state()["elapsed"] == frozen
          and app.text("#pause") == "Reprendre", (frozen, app.state()))
    app.command("pause")
    app.bar_until("!s.paused")
    app.wait(400)
    check("reprise : la durée repart", app.state()["elapsed"] > frozen and app.text("#pause") == "Pause")

    # webcam éteinte puis rallumée
    app.command("cam")
    app.bar_until("!s.cam")
    app.wait(300)
    check("webcam éteinte : vignette fermée, caméra libérée, réglage mémorisé", app.calls("camShow") == [None]
          and app.js("__t.camStream.getVideoTracks()[0].readyState") == "ended"
          and app.settings()["cam"]["enabled"] is False, (app.calls("camShow"), app.settings()["cam"]))
    app.js("() => { __t.camMoved({ x: 0.1, y: 0.2, w: 0.3, h: 0.3 }); }")
    saved = app.settings()["cam"]
    check("vignette déplacée : place et taille mémorisées", abs(saved["size"] - 0.3) < 1e-9
          and abs(saved["fx"] - 0.1 / 0.7) < 1e-9 and abs(saved["fy"] - 0.2 / 0.7) < 1e-9, saved)
    app.command("cam")
    app.bar_until("s.cam")
    app.wait(500)
    shown = app.calls("camShow")[-1]
    check("webcam rallumée en route : son flux est lu par la fenêtre principale", app.js(CAM_READ))
    check("webcam rallumée : à la place où elle avait été laissée", shown is not None
          and all(abs(shown["rect"][k] - v) < 1e-6 for k, v in (("x", 0.1), ("y", 0.2), ("w", 0.3))), shown)
    app.js("() => { __t.camMoved({ x: 0, y: 0, w: 1, h: 1 }); }")
    saved = app.settings()["cam"]
    check("vignette pleine zone : pas de division par zéro", saved["fx"] == 0 and saved["fy"] == 0, saved)
    app.js("() => { __t.camMoved({ x: 0.1, y: 0.2, w: 0.3, h: 0.3 }); }")

    # photo sans arrêter la vidéo
    shots = len(app.calls("screenshot"))
    app.command("photo")
    app.until("!!__t.photo")
    app.bar_until("s.notice.startsWith('Photo enregistrée')")
    noticed = app.state()["elapsed"]
    w, h, px = app.pixels("__t.photo", QUARTERS + [[0.2, 0.25]])
    check("photo : la zone, à sa taille réelle", (w, h) == (960, 540) and len(app.calls("screenshot")) == shots + 1,
          (w, h))
    check("photo : l'écran tel quel (la vignette y est déjà, pas de webcam ajoutée)",
          all(near(p, c) for p, c in zip(px, [RED, GREEN, BLUE, YELLOW, RED])), px)
    check("photo : la vidéo continue", app.state()["paused"] is False and app.visible("#recording")
          and len(app.calls("recExport")) == 0)
    app.bar_until("s.notice === ''", 9000)
    shown_for = (app.state()["elapsed"] - noticed) / 1000
    check("message « Photo enregistrée » : environ 5 s", 4 <= shown_for <= 6.5, shown_for)
    app.js("() => { __t.photoError = true; }")
    app.command("photo")
    app.bar_until("s.notice.includes('dossier protégé')")
    check("photo impossible : message sur la barre, vidéo intacte", app.visible("#recording")
          and app.state()["paused"] is False, app.state())

    # recommencer : non
    app.command("restart")
    app.until("!!__t.answer")
    check("recommencer : vidéo en pause pendant la question", app.text("#pause") == "Reprendre")
    app.js("() => { __t.answer(false); __t.answer = null; }")
    app.bar_until("!s.paused")
    check("recommencer refusé : la vidéo reprend", app.js("__t.n") == 1 and not app.calls("recDiscard"))
    app.command("pause")
    app.bar_until("s.paused")
    app.command("restart")
    app.until("!!__t.answer")
    app.js("() => { __t.answer(false); __t.answer = null; }")
    app.wait(500)
    check("recommencer refusé en pause : reste en pause", app.state()["paused"] is True, app.state())

    # recommencer : oui
    before = app.state()["elapsed"]
    app.command("restart")
    app.until("!!__t.answer")
    app.js("() => { __t.answer(true); __t.answer = null; }")
    app.until("__t.calls.filter((c) => c[0] === 'barOpen').length === 2")
    again = app.calls("barOpen")[-1]
    check("recommencer : première vidéo supprimée, nouvelle commencée", app.calls("recDiscard") == ["session1"]
          and app.js("__t.n") == 2, (app.calls("recDiscard"), app.js("__t.n")))
    check("recommencer : barre gardée, temps à zéro, sans pause, webcam au même endroit",
          not app.calls("barClose") and again["state"]["elapsed"] < 500 < before and again["state"]["paused"] is False
          and again["state"]["busy"] is False and again["state"]["notice"] == ""
          and abs(again["cam"]["rect"]["x"] - 0.1) < 1e-6 and app.text("#time") == "00:00"
          and app.text("#pause") == "Pause", (again, before))
    app.wait(1200)

    # arrêt demandé deux fois
    app.command("stop")
    app.command("stop")
    app.page.wait_for_selector("#doneButtons:not([hidden])", timeout=20000)
    exports = app.calls("recExport")
    check("arrêt par la barre : un seul export, de la nouvelle vidéo", len(exports) == 1 and exports[0]["id"] == "session2"
          and len(app.calls("barClose")) == 1 and exports[0]["job"]["durationMs"] < 3000, exports)
    check("après l'arrêt : aperçu de la webcam rétabli",
          app.click("#again") is None and app.js("!!document.querySelector('#camVideo').srcObject"))
    app.close("boutons de la barre")


def test_bar_errors(browser):
    app = App(browser, {"mode": "video"})
    app.record(seconds=0.8)
    app.js("() => { __t.recTrack = __t.screenTrack; __t.noSystem = true; }")
    app.command("system")
    app.bar_until("s.notice.includes('son du PC')")
    check("son du PC indisponible en route : message, bouton éteint, vidéo intacte", app.state()["system"] is False
          and app.state()["paused"] is False and app.visible("#recording"), app.state())
    app.js("() => { __t.mediaErrors = { audio: 'NotFoundError', video: 'NotReadableError' }; }")
    app.command("mic")
    app.bar_until("s.notice.includes('Aucun micro')")
    check("micro absent en route : message, bouton éteint", app.state()["mic"] is False, app.state())
    app.command("cam")
    app.bar_until("s.notice.includes('déjà utilisée')")
    app.wait(300)
    check("webcam occupée en route : message, bouton éteint, pas de vignette", app.state()["cam"] is False
          and all(c is None for c in app.calls("camShow")), (app.state(), app.calls("camShow")))
    app.js("() => { __t.mediaErrors = {}; }")
    app.command("mic")
    app.bar_until("s.mic")
    app.wait(500)
    app.js("() => { const t = __t.micStream.getAudioTracks()[0]; t.stop(); t.dispatchEvent(new Event('ended')); }")
    app.bar_until("!s.mic")
    check("micro débranché : bouton éteint et message", "Micro déconnecté" in app.state()["notice"], app.state())

    # la capture de l'écran s'arrête pendant la question « Recommencer ? »
    app.command("restart")
    app.until("!!__t.answer")
    app.js("() => { __t.recTrack.stop(); __t.recTrack.dispatchEvent(new Event('ended')); }")
    app.page.wait_for_selector("#doneButtons:not([hidden])", timeout=20000)
    app.js("() => { __t.answer(true); }")
    app.wait(800)
    check("arrêtée pendant la question : exportée, pas recommencée", app.js("__t.n") == 1
          and not app.calls("recDiscard") and app.visible("#doneButtons"), app.calls("recDiscard"))
    app.close("erreurs en route")

    app = App(browser, {"mode": "video"})
    app.record(seconds=0.8)
    app.js("() => { __t.startError = true; }")
    app.command("restart")
    app.until("!!__t.answer")
    app.js("() => { __t.answer(true); }")
    app.page.wait_for_selector("#setup:not([hidden])", timeout=20000)
    check("recommencer impossible : message, barre fermée, réglages de retour",
          "Impossible de recommencer" in app.text("#errorText") and len(app.calls("barClose")) == 1
          and not app.page.is_disabled("#go"), (app.text("#errorText"), app.calls("barClose")))
    app.close("recommencer impossible")

    app = App(browser, {"mode": "video"}, barError=True)
    app.record(seconds=0.8)
    check("barre impossible à ouvrir : message, Pause et Arrêter restent dans la fenêtre",
          "Barre indisponible" in app.text("#errorText") and app.visible("#stop") and app.visible("#pause"),
          app.text("#errorText"))
    app.stop()
    app.close("barre indisponible")


def main():
    with sync_playwright() as p:
        # sortie audio factice : la vraie reste muette, et pouvait figer les enregistrements
        browser = p.chromium.launch(args=["--disable-audio-output", "--mute-audio", "--use-fake-device-for-media-stream",
                                          "--use-fake-ui-for-media-stream", "--autoplay-policy=no-user-gesture-required"])
        for test in (test_startup, test_sizes_reported, test_capture, test_webcam, test_video, test_export, test_errors, test_theme,
                     test_language, test_sizes, test_fixes, test_bar_sound, test_bar_silent, test_bar_commands, test_bar_errors):
            print(test.__name__, flush=True)
            test(browser)
        browser.close()
    print(f"{count - len(failures)}/{count} vérifications réussies")
    sys.exit(1 if failures else 0)


if __name__ == "__main__":
    main()
