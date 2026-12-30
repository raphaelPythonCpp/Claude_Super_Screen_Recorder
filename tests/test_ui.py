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
    if (constraints.audio) {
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
    const error = (config.mediaErrors || {})[kind];
    if (error) throw new DOMException('refus', error);
    if (kind === 'video' && config.fakeCam) {
      t.camStream = canvasStream(640, 360, [[255,0,255], [0,255,255]]);
      return t.camStream;
    }
    const stream = await realGum(constraints);
    if (kind === 'video') t.camStream = stream;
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
    onDrawClosed: (cb) => { t.drawClosed = cb; },
    showDrawOverlay: async (region) => log('showDrawOverlay', region),
    hideDrawOverlay: async () => log('hideDrawOverlay', null),
    showInFolder: async (path) => log('showInFolder', path),
    setTheme: async (theme) => log('setTheme', theme),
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
    check("écran préparé avec le son du PC",
          app.calls("prepareCapture")[-1] == {"displayId": "1", "systemAudio": True}, app.calls("prepareCapture"))
    check("aperçu coupé pendant l'enregistrement", app.js("document.querySelector('#camVideo').srcObject") is None)
    app.click("#pause")
    paused = app.text("#time")
    app.shot("pause")
    app.wait(2000)
    check("durée figée en pause", app.text("#time") == paused and app.text("#pause") == "Reprendre", paused)
    app.click("#pause")
    app.click("#brush")
    app.wait(1500)
    check("pinceau affiché sur la zone", app.calls("showDrawOverlay") ==
          [{"displayId": "1", "shape": "rect", **REGION}], app.calls("showDrawOverlay"))
    app.js("__t.drawClosed()")
    check("pinceau fermé seul : bouton relâché", not app.page.is_checked("#brush")
          and not app.calls("hideDrawOverlay"))
    app.click("#brush")
    check("pinceau rouvert", app.page.is_checked("#brush") and len(app.calls("showDrawOverlay")) == 2)
    app.layout("enregistrement")
    app.shot("enregistrement")
    app.click("#stop")
    app.until("document.querySelector('#resultText').textContent.startsWith('Export…')")
    app.shot("export")
    app.page.wait_for_selector("#doneButtons:not([hidden])")
    app.layout("terminé")
    app.shot("termine")
    check("pinceau fermé à l'arrêt", len(app.calls("hideDrawOverlay")) == 1)

    sent = app.calls("recExport")[-1]
    job = sent["job"]
    check("job : champs du contrat",
          sorted(job) == sorted(["durationMs", "crop", "hasAudio", "speed", "height", "fps", "webcam"]), job)
    check("job : durée hors pauses", 3000 <= job["durationMs"] <= 4600, job["durationMs"])
    check("job : recadrage", job["crop"] == REGION["bbox"], job["crop"])
    check("job : son, vitesse, qualité, images/s",
          job["hasAudio"] is True and job["speed"] == 2 and job["height"] == 480 and job["fps"] == 60, job)
    webcam = job["webcam"]
    check("job : champs webcam",
          sorted(webcam) == sorted(["x", "y", "w", "h", "shape", "mirror", "offsetMs"]), webcam)
    check("job : webcam ronde en bas à gauche",
          webcam["shape"] == "circle" and webcam["mirror"] is True and webcam["x"] == 0
          and abs(webcam["w"] - 0.2) < 1e-9 and abs(webcam["w"] * 960 - webcam["h"] * 540) < 1e-6
          and abs(webcam["y"] + webcam["h"] - 1) < 1e-9, webcam)
    check("job : décalage webcam quasi nul", abs(webcam["offsetMs"]) <= 20, webcam["offsetMs"])

    if FFPROBE:
        for kind in ("screen", "webcam"):
            streams, duration, gap = probe(app.recorded(sent["id"], kind))
            video = streams["video"]
            print(f"  {kind} : {video['codec_name']} {video['width']}×{video['height']}, "
                  f"{duration:.2f} s (job {job['durationMs'] / 1000:.2f} s), plus grand trou {gap:.2f} s")
            check(f"{kind} : codec peu coûteux", video["codec_name"] in ("h264", "vp8"), video)
            check(f"{kind} : durée sans la pause",
                  abs(duration - job["durationMs"] / 1000) < 0.2 and gap < 0.5, (duration, gap))
            check(f"{kind} : piste audio", ("audio" in streams) == (kind == "screen"), streams.keys())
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
    if FFPROBE:
        streams, _, _ = probe(app.recorded(sent["id"], "screen"))
        check("aucune piste audio", "audio" not in streams, streams.keys())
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

    app = App(browser, {"mode": "video", "cam": {"enabled": True}}, fakeCam=True)
    app.camera_ready()
    app.record(seconds=1)
    app.js("() => { const t = __t.camStream.getVideoTracks()[0]; t.stop(); t.dispatchEvent(new Event('ended')); }")
    app.wait(800)
    check("webcam perdue : l'écran continue", app.visible("#recording") and "Webcam" in app.text("#errorText"))
    app.shot("enregistrement_erreur")
    app.stop()
    app.wait(300)
    check("webcam rouverte après l'arrêt", app.js("__t.camStream.getVideoTracks()[0].readyState") == "live"
          and len([c for c in app.calls("getUserMedia") if "video" in c]) == 2)
    app.close("webcam perdue")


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
    app.click(THEMES % "dark")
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
    app.click("#brush")
    app.shot("sombre_enregistrement")
    app.stop()
    app.shot("sombre_termine")
    app.click("#again")
    app.page.reload()
    app.camera_ready()
    check("choix du thème repris au démarrage", app.calls("setTheme") == ["dark"]
          and app.page.get_attribute(THEMES % "dark", "aria-pressed") == "true", app.calls("setTheme"))
    app.click(THEMES % "light")
    app.click(THEMES % "system")
    check("clair puis auto", app.calls("setTheme")[-2:] == ["light", "system"])
    app.close("thème")

    for mode in ("capture", "video"):
        app = App(browser, {"mode": mode, "theme": "dark"}, scheme="dark")
        app.wait(300)
        app.shot(f"sombre_{mode}")
        app.close(f"sombre {mode}")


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


def main():
    with sync_playwright() as p:
        # sortie audio factice : la vraie reste muette, et pouvait figer les enregistrements
        browser = p.chromium.launch(args=["--disable-audio-output", "--mute-audio", "--use-fake-device-for-media-stream",
                                          "--use-fake-ui-for-media-stream", "--autoplay-policy=no-user-gesture-required"])
        for test in (test_startup, test_sizes_reported, test_capture, test_webcam, test_video, test_export, test_errors, test_theme,
                     test_sizes, test_fixes):
            print(test.__name__, flush=True)
            test(browser)
        browser.close()
    print(f"{count - len(failures)}/{count} vérifications réussies")
    sys.exit(1 if failures else 0)


if __name__ == "__main__":
    main()
