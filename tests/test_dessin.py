"""Tests des pages de sélection, de pinceau et de retouche, dans Chromium sans écran.

Linux :
  PYTHONPATH=<dossier des paquets Python> \
  PLAYWRIGHT_BROWSERS_PATH=<dossier des navigateurs Playwright> \
  python3 -B tests/test_dessin.py [dossier où écrire des captures de contrôle]
"""
import json
import sys
from pathlib import Path

from playwright.sync_api import sync_playwright

SRC = Path(__file__).resolve().parent.parent / "app" / "src"
SHOTS = Path(sys.argv[1]) if len(sys.argv) > 1 else None

# Faux window.api : enregistre les appels dans window.calls.
FAKE = """
(() => {
  const config = %s;
  window.calls = [];
  const log = (name, value) => window.calls.push([name, value]);
  window.api = {
    getSelectOptions: async () => config.options,
    getDisplays: async () => config.displays || [],
    selectDone: (region) => log('selectDone', region),
    getDrawRegion: async () => config.region,
    onBrush: (cb) => { window.sendBrush = cb; },
    onDrawCommand: (cb) => { window.sendCommand = cb; },
    setBrush: (brush) => log('setBrush', brush),
    drawCommand: (cmd) => log('drawCommand', cmd),
    getEditorImage: async () => {
      const { w, h } = config.image;
      const c = new OffscreenCanvas(w, h);
      const g = c.getContext('2d');
      g.fillStyle = '#1040a0'; g.fillRect(0, 0, w / 2, h);       // moitié droite transparente
      g.fillStyle = '#e0e0e0'; g.fillRect(w / 8, h / 8, w / 8, h / 8);
      return new Uint8Array(await (await c.convertToBlob({ type: 'image/png' })).arrayBuffer());
    },
    savePng: async (png) => { window.saved = png; log('savePng', png.length); return 'C:\\\\Captures\\\\capture.png'; },
    copyPng: async (png) => { window.saved = png; log('copyPng', png.length); },
    editorChanged: async () => { log('editorChanged'); },
  };
})();
"""

failures = []
count = 0


def check(label, condition, detail=""):
    global count
    count += 1
    if not condition:
        failures.append(label)
        print("ÉCHEC", label, detail)


def open_page(browser, path, config, width=1280, height=720, dpr=1, scheme="light"):
    context = browser.new_context(viewport={"width": width, "height": height}, device_scale_factor=dpr,
                                  color_scheme=scheme)
    page = context.new_page()
    page.errors = []
    page.on("pageerror", lambda e: page.errors.append(str(e)))
    page.on("console", lambda m: m.type in ("error", "warning") and "willReadFrequently" not in m.text  # relectures du test
            and page.errors.append(m.text))
    page.add_init_script(FAKE % json.dumps(config))
    page.goto((SRC / path).as_uri())
    return page


def wait(page, expression):
    """Comme wait_for_function, qui passe par eval : interdit par la CSP des pages."""
    for _ in range(1200):
        if page.evaluate(expression):
            return
        page.wait_for_timeout(50)
    raise TimeoutError(expression)


def close(page, label):
    check(label + " : aucune erreur dans la console", not page.errors, page.errors)
    page.context.close()


def shot(page, name):
    if SHOTS:
        page.screenshot(path=str(SHOTS / name))


def drag(page, *points):
    page.mouse.move(*points[0])
    page.mouse.down()
    for p in points[1:]:
        page.mouse.move(*p, steps=6)
    page.mouse.up()


def calls(page, name):
    return [v for n, v in page.evaluate("calls") if n == name]


def close_to(a, b, tolerance=1e-9):
    return abs(a - b) <= tolerance


# ---------- sélection ----------

def select_page(browser, shape, size=None, dpr=1.5, width=1280, height=720, displays=None):
    options = {"shape": shape, "displayId": "7"}
    if size:
        options["size"] = size
    if displays is None:
        displays = [{"id": "7", "bounds": {"x": 0, "y": 0, "width": width, "height": height}, "scaleFactor": dpr}]
    page = open_page(browser, "select/select.html", {"options": options, "displays": displays}, width, height, dpr)
    wait(page, "document.getElementById('hint').textContent !== ''")
    if SHOTS:  # faux bureau sous le voile, pour juger le rendu
        page.add_style_tag(content="html{background:linear-gradient(120deg,#dfe8f5,#7fa0c8,#f0e2c0)!important}")
    return page


def result(page):
    done = calls(page, "selectDone")
    check("une seule réponse de sélection", len(done) == 1, done)
    return done[0] if done else None


def pixels(region, w, h):
    b = region["bbox"]
    return [round(b["x"] * w, 6), round(b["y"] * h, 6), round(b["w"] * w, 6), round(b["h"] * h, 6)]


def test_select(browser):
    page = select_page(browser, "rect")
    page.keyboard.press("Enter")
    drag(page, (100, 100), (101, 101))
    page.keyboard.press("Enter")
    check("sélection : un clic ou Entrée sans zone ne valide rien", not calls(page, "selectDone"))
    shot(page, "select-vide.png")
    drag(page, (500, 400), (100, 100))  # à l'envers
    check("sélection : dimensions physiques affichées",
          page.inner_text("#size") == "600 × 450 px", page.inner_text("#size"))
    shot(page, "select-rect.png")
    page.keyboard.press("Enter")
    region = result(page)
    check("sélection rectangle en pixels physiques", pixels(region, 1920, 1080) == [150, 150, 600, 450], region)
    check("sélection rectangle : forme et écran",
          region["shape"] == "rect" and region["displayId"] == "7" and "points" not in region, region)
    close(page, "sélection rectangle")

    page = select_page(browser, "rect")
    drag(page, (0, 0), (1279.5, 719.5))
    shot(page, "select-plein.png")
    page.click("#ok")
    region = result(page)
    check("sélection jusqu'aux bords = écran entier",
          region["bbox"] == {"x": 0, "y": 0, "w": 1, "h": 1}, region)
    close(page, "sélection plein écran")

    page = select_page(browser, "rect")
    drag(page, (300, 5), (420, 40))  # petite zone tout en haut
    shot(page, "select-haut.png")
    boxes = page.evaluate("""[...['size','actions'].map(i => document.getElementById(i).getBoundingClientRect().toJSON()),
        { left: 300, top: 5, right: 420, bottom: 40 }]""")
    apart = lambda a, b: (a["right"] <= b["left"] or b["right"] <= a["left"]
                          or a["bottom"] <= b["top"] or b["bottom"] <= a["top"])
    check("sélection en haut : dimensions et boutons hors de la zone et sans recouvrement",
          all(apart(a, b) for i, a in enumerate(boxes) for b in boxes[i + 1:]), boxes)
    page.click("#cancel")
    check("bouton Annuler", result(page) is None)
    close(page, "sélection petite")

    page = select_page(browser, "free")
    drag(page, (200, 200), (600, 160), (700, 500), (420, 340), (240, 520))
    shot(page, "select-libre.png")
    page.keyboard.press("Enter")
    region = result(page)
    check("sélection libre : forme et points", region["shape"] == "free" and len(region["points"]) > 20)
    check("sélection libre : boîte englobante", pixels(region, 1920, 1080) == [300, 240, 750, 540], region["bbox"])
    b = region["bbox"]
    check("sélection libre : points normalisés dans la boîte",
          all(b["x"] - 1e-9 <= x <= b["x"] + b["w"] + 1e-9 and b["y"] - 1e-9 <= y <= b["y"] + b["h"] + 1e-9
              for x, y in region["points"]))
    close(page, "sélection libre")

    page = select_page(browser, "rect", {"w": 800, "h": 600})
    check("taille exacte : cadre présent d'emblée", page.inner_text("#size") == "800 × 600 px")
    shot(page, "select-taille.png")
    page.keyboard.press("Enter")
    region = result(page)
    check("taille exacte : centrée", pixels(region, 1920, 1080) == [560, 240, 800, 600], region)
    close(page, "taille exacte")

    page = select_page(browser, "rect", {"w": 800, "h": 600})
    drag(page, (640, 360), (740, 400))  # saisi à l'intérieur : déplacé de 150, 60 px physiques
    page.keyboard.press("ArrowRight")
    page.keyboard.press("Shift+ArrowUp")
    page.keyboard.press("Enter")
    region = result(page)
    check("taille exacte : glisser et flèches", pixels(region, 1920, 1080) == [711, 290, 800, 600], region)
    close(page, "taille exacte déplacée")

    page = select_page(browser, "rect", {"w": 800, "h": 600})
    drag(page, (20, 700))  # clic hors du cadre : il vient là, sans sortir de l'écran
    page.keyboard.press("Enter")
    check("taille exacte : reste dans l'écran", pixels(result(page), 1920, 1080) == [0, 480, 800, 600])
    close(page, "taille exacte bord")

    page = select_page(browser, "rect", {"w": 3840, "h": 2160})
    check("taille trop grande : signalée", "réduit" in page.inner_text("#hint"), page.inner_text("#hint"))
    shot(page, "select-trop-grand.png")
    page.keyboard.press("Enter")
    check("taille trop grande : écran entier", result(page)["bbox"] == {"x": 0, "y": 0, "w": 1, "h": 1})
    close(page, "taille trop grande")

    # 2560 × 1440 à 150 % : Windows annonce 1707 × 960 ; main.js retrouve 2560, la sélection aussi
    page = select_page(browser, "rect", {"w": 1920, "h": 1080}, width=1707, height=960)
    page.keyboard.press("Enter")
    region = result(page)
    check("échelle arrondie : taille exacte au pixel",
          [round(region["bbox"]["w"] * 2560, 6), round(region["bbox"]["h"] * 1440, 6)] == [1920, 1080], region)
    close(page, "échelle arrondie")

    page = select_page(browser, "free", dpr=1)
    drag(page, (100, 100), (400, 300), (700, 500))
    for end in ((613, 331), (871, 164), (240, 655)):  # beaucoup de petits pas, comme une vraie souris
        page.mouse.move(100, 100)
        page.mouse.down()
        page.mouse.move(*end, steps=150)
        page.mouse.up()
    page.keyboard.press("Enter")
    check("zone libre : un trait droit n'est pas une zone", not calls(page, "selectDone"))
    drag(page, (100, 100), (500, 500), (500, 100), (100, 500))  # en huit
    page.keyboard.press("Enter")
    check("zone libre en huit acceptée", result(page)["shape"] == "free")
    close(page, "zone libre dégénérée")

    for shape in ("rect", "free"):  # un second contact (paume, autre doigt) est ignoré
        page = select_page(browser, shape, dpr=1)
        page.evaluate("""() => {
            const send = (type, id, x, y) => veil.dispatchEvent(new PointerEvent(type,
                { pointerId: id, clientX: x, clientY: y, button: 0, bubbles: true }));
            veil.setPointerCapture = () => {};
            send('pointerdown', 1, 100, 100); send('pointermove', 1, 300, 100); send('pointermove', 1, 300, 250);
            send('pointerdown', 2, 900, 600); send('pointermove', 2, 1000, 700); send('pointerup', 2, 1000, 700);
            send('pointermove', 1, 300, 250); send('pointerup', 1, 300, 250);
        }""")
        check(f"second contact ignoré ({shape})", page.inner_text("#size") == "200 × 150 px", page.inner_text("#size"))
        close(page, "second contact")

    page = select_page(browser, "rect", dpr=1)
    drag(page, (5, 690), (90, 715))  # petite zone en bas à gauche
    boxes = page.evaluate("['size','actions'].map(i => document.getElementById(i).getBoundingClientRect().toJSON())")
    a, b = boxes
    check("sélection en bas à gauche : dimensions et boutons sans recouvrement",
          a["right"] <= b["left"] or b["right"] <= a["left"] or a["bottom"] <= b["top"] or b["bottom"] <= a["top"], boxes)
    close(page, "sélection en bas")

    for width, height, dpr in ((911, 512, 1.5), (720, 1280, 1.5)):  # écrans étroits
        page = select_page(browser, "rect", {"w": 3840, "h": 2160}, dpr=dpr, width=width, height=height)
        a, b = page.evaluate("['hint','size'].map(i => document.getElementById(i).getBoundingClientRect().toJSON())")
        check(f"consigne entière et dégagée en {width} px", a["left"] >= 0 and a["right"] <= width
              and (b["top"] >= a["bottom"] or b["right"] <= a["left"]), (a, b))
        shot(page, f"select-etroit-{width}.png")
        close(page, "consigne étroite")

    page = select_page(browser, "rect", dpr=1, displays=[])
    drag(page, (10, 20), (110, 70))
    page.keyboard.press("Escape")
    page.keyboard.press("Enter")
    check("Échap annule (réponse null, une seule)", result(page) is None)
    close(page, "annulation")


# ---------- calque en direct et barre d'outils ----------

def alpha(page, x, y):
    """Pixel du canvas au point (x, y) de la fenêtre, en CSS."""
    return page.evaluate("""([x, y]) => {
        const c = document.getElementById('canvas'), r = c.getBoundingClientRect();
        return Array.from(c.getContext('2d').getImageData(
            Math.floor((x - r.left) * c.width / r.width), Math.floor((y - r.top) * c.height / r.height), 1, 1).data);
    }""", [x, y])


def test_overlay(browser):
    region = {"displayId": "7", "shape": "rect", "bbox": {"x": 0.25, "y": 0.25, "w": 0.5, "h": 0.5}}
    page = open_page(browser, "draw/overlay.html", {"region": region}, 1280, 720, 1.5)
    wait(page, "document.getElementById('canvas').width > 0")
    size = page.evaluate("[canvas.width, canvas.height]")
    check("calque : canvas à la résolution physique de la zone", size == [960, 540], size)
    brush = lambda **k: page.evaluate("b => sendBrush(b)", {"color": "#00ff00", "width": 10, "mode": "draw", **k})

    drag(page, (400, 300), (800, 300))
    check("calque : mode pass au départ, rien n'est dessiné", alpha(page, 600, 300)[3] == 0)
    brush()
    drag(page, (400, 300), (1100, 300))  # sort de la zone
    check("calque : trait à la couleur choisie", alpha(page, 600, 300) == [0, 255, 0, 255], alpha(page, 600, 300))
    edge = [alpha(page, 600, 296)[3], alpha(page, 600, 304)[3], alpha(page, 600, 293)[3], alpha(page, 600, 307)[3]]
    check("calque : épaisseur de 10 px CSS", edge == [255, 255, 0, 0], edge)
    drag(page, (100, 100), (200, 650))
    check("calque : rien hors de la zone",
          page.evaluate("document.elementFromPoint(100, 100).id") != "canvas" and alpha(page, 600, 300)[3] == 255)
    drag(page, (600, 200), (600, 450))
    brush(mode="erase", width=30)
    drag(page, (500, 270), (500, 330))
    check("calque : gomme", alpha(page, 500, 300)[3] == 0 and alpha(page, 700, 300)[3] == 255)
    page.evaluate("sendCommand('undo')")
    check("calque : annuler la gomme", alpha(page, 500, 300) == [0, 255, 0, 255])
    page.evaluate("sendCommand('clear')")
    check("calque : tout effacer", alpha(page, 500, 300)[3] == 0 and alpha(page, 600, 400)[3] == 0)
    page.evaluate("sendCommand('undo')")
    check("calque : annuler « tout effacer »", alpha(page, 500, 300)[3] == 255 and alpha(page, 600, 400)[3] == 255)
    page.evaluate("sendCommand('undo')")
    check("calque : annuler le dernier trait", alpha(page, 600, 400)[3] == 0 and alpha(page, 500, 300)[3] == 255)
    brush(mode="pass")
    drag(page, (400, 400), (800, 400))
    check("calque : retour en mode pass", alpha(page, 600, 400)[3] == 0)
    page.set_viewport_size({"width": 1280, "height": 700})
    page.wait_for_timeout(100)
    check("calque : le dessin survit à un redimensionnement", page.evaluate("canvas.width") == 960)
    close(page, "calque")

    free = {"displayId": "7", "shape": "free", "bbox": {"x": 0.25, "y": 0.25, "w": 0.5, "h": 0.5},
            "points": [[0.25, 0.25], [0.75, 0.25], [0.25, 0.75]]}
    page = open_page(browser, "draw/overlay.html", {"region": free}, 1280, 720, 1.5)
    wait(page, "document.getElementById('canvas').width > 0")
    page.evaluate("sendBrush({color: '#ff3b30', width: 40, mode: 'draw'})")
    inside = page.evaluate("document.elementFromPoint(400, 250).id")
    outside = page.evaluate("document.elementFromPoint(900, 500).id")
    check("calque forme libre : dessin limité à la forme", inside == "canvas" and outside != "canvas", (inside, outside))
    drag(page, (330, 200), (950, 530))
    if SHOTS:
        page.add_style_tag(content="html{background:#9aa9bd!important}")
    shot(page, "calque-libre.png")
    close(page, "calque forme libre")


def test_toolbar(browser):
    page = open_page(browser, "draw/toolbar.html", {}, 760, 56, 1.5)
    first = {"color": "#ff3b30", "width": 5, "mode": "pass"}
    check("barre : état initial envoyé", calls(page, "setBrush") == [first], calls(page, "setBrush"))
    shot(page, "barre.png")
    last = lambda: calls(page, "setBrush")[-1]
    page.click("[data-mode=draw]")
    check("barre : activer le pinceau", last()["mode"] == "draw")
    page.click("[data-mode=draw]")
    check("barre : le désactiver", last()["mode"] == "pass")
    page.click("[data-mode=erase]")
    check("barre : gomme", last()["mode"] == "erase")
    page.click("[data-color='#34c759']")
    check("barre : une couleur repasse au pinceau", last() == {**first, "color": "#34c759", "mode": "draw"}, last())
    page.fill("#color", "#123456")
    check("barre : couleur libre", last()["color"] == "#123456")
    page.fill("#width", "22")
    check("barre : épaisseur", last()["width"] == 22 and page.inner_text("#width-value") == "22 px")
    shot(page, "barre-active.png")
    page.click("#undo")
    page.click("#clear")
    page.keyboard.press("Control+z")
    check("barre : annuler et tout effacer", calls(page, "drawCommand") == ["undo", "clear", "undo"])
    page.keyboard.press("Escape")
    check("barre : Échap rend la souris", last()["mode"] == "pass")
    for width in (760, 640, 620, 569, 480):  # main.js : min(760, écran) × 56
        page.set_viewport_size({"width": width, "height": 56})
        fits = page.evaluate("""[...document.querySelectorAll('button, #width, .custom-color')].every(e => {
            const r = e.getBoundingClientRect();
            return r.left >= 0 && r.top >= 0 && r.right <= innerWidth && r.bottom <= innerHeight; })""")
        check(f"barre : tout visible en {width}x56", fits)
        if width in (760, 569):
            shot(page, f"barre-{width}.png")
    close(page, "barre")


# ---------- éditeur ----------

# Pixels de l'image exportée aux coordonnées données (en pixels de l'image).
EXPORTED = """async (points) => {
  const bitmap = await createImageBitmap(new Blob([saved], { type: 'image/png' }), { colorSpaceConversion: 'none' });
  const c = new OffscreenCanvas(bitmap.width, bitmap.height);
  const g = c.getContext('2d', { willReadFrequently: true });
  g.drawImage(bitmap, 0, 0);
  return { size: [bitmap.width, bitmap.height], pixels: points.map(([x, y]) => Array.from(g.getImageData(x, y, 1, 1).data)) };
}"""

BLUE, GREY, CLEAR, RED = [16, 64, 160, 255], [224, 224, 224, 255], [0, 0, 0, 0], [255, 59, 48, 255]


def editor_page(browser, w, h, width=1100, height=720, dpr=1.5):
    page = open_page(browser, "editor/editor.html", {"image": {"w": w, "h": h}}, width, height, dpr)
    wait(page, "!document.getElementById('save').disabled")
    return page


def client(page, x, y):
    """Point de la fenêtre correspondant au pixel (x, y) de l'image."""
    r = page.evaluate("[canvas.getBoundingClientRect().toJSON(), canvas.width, canvas.height]")
    rect, w, h = r
    return (rect["left"] + x * rect["width"] / w, rect["top"] + y * rect["height"] / h)


def export(page, points, button="#save"):
    page.evaluate("window.saved = null")
    page.click(button)
    wait(page, "!!window.saved && !document.getElementById('save').disabled")
    return page.evaluate(EXPORTED, points)


def test_editor(browser):
    page = editor_page(browser, 1600, 900)
    check("éditeur : canvas à la résolution d'origine", page.evaluate("[canvas.width, canvas.height]") == [1600, 900])
    rect = page.evaluate("canvas.getBoundingClientRect().toJSON()")
    check("éditeur : proportions conservées", close_to(rect["width"] / rect["height"], 16 / 9, 0.01), rect)
    check("éditeur : au plus 1 pixel d'image par pixel d'écran", rect["width"] <= 1600 / 1.5 + 0.01)
    probes = [(400, 450), (400, 200), (300, 170), (1400, 450), (1200, 450)]
    out = export(page, probes)
    check("éditeur : export sans dessin identique", out["size"] == [1600, 900]
          and out["pixels"] == [BLUE, BLUE, GREY, CLEAR, CLEAR], out)

    page.click("#undo")
    page.click("#clear")
    check("éditeur : annuler ou effacer sans dessin ne signale aucun changement", not calls(page, "editorChanged"))
    drag(page, client(page, 100, 450), client(page, 1200, 450))
    check("éditeur : un dessin est signalé", len(calls(page, "editorChanged")) == 1)
    out = export(page, probes)
    check("éditeur : dessin au pixel et transparence conservée",
          out["size"] == [1600, 900] and out["pixels"] == [RED, BLUE, GREY, CLEAR, RED], out)
    scale = rect["width"] / 1600
    half = 5 / scale / 2  # 5 px à l'écran, convertis en pixels d'image
    out = export(page, [(400, round(450 - half + 1.5)), (400, round(450 + half - 2.5)),
                        (400, round(450 - half - 2)), (400, round(450 + half + 2))])
    check("éditeur : épaisseur mise à l'échelle de l'affichage",
          [p == RED for p in out["pixels"]] == [True, True, False, False], (scale, out["pixels"]))

    page.click("[data-mode=erase]")
    page.fill("#width", "40")
    drag(page, client(page, 400, 350), client(page, 400, 560))
    drag(page, client(page, 300, 130), client(page, 300, 220))  # gomme sur l'image seule
    drag(page, client(page, 1200, 350), client(page, 1200, 560))  # gomme sur la partie transparente
    out = export(page, probes)
    check("éditeur : la gomme n'efface que les dessins",
          out["pixels"] == [BLUE, BLUE, GREY, CLEAR, CLEAR], out)
    for _ in range(3):
        page.click("#undo")
    check("éditeur : annuler la gomme", export(page, probes)["pixels"] == [RED, BLUE, GREY, CLEAR, RED])
    page.click("#clear")
    page.click("#clear")
    check("éditeur : tout effacer", export(page, probes)["pixels"] == [BLUE, BLUE, GREY, CLEAR, CLEAR])
    page.keyboard.press("Control+z")
    check("éditeur : annuler « tout effacer »", export(page, probes)["pixels"] == [RED, BLUE, GREY, CLEAR, RED])

    out = export(page, probes, "#copy")
    check("éditeur : Copier à la résolution d'origine",
          out["size"] == [1600, 900] and len(calls(page, "copyPng")) == 1, out["size"])
    check("éditeur : message après copie", "Copié" in page.inner_text("#status"))
    page.evaluate("getSelection().selectAllChildren(document.getElementById('status'))")
    page.keyboard.press("Control+c")
    page.wait_for_timeout(200)
    check("éditeur : Ctrl+C sur du texte sélectionné ne copie pas l'image", len(calls(page, "copyPng")) == 1)
    drag(page, client(page, 60, 800), client(page, 90, 820))  # on reprend le dessin
    page.keyboard.press("Control+c")
    wait(page, "calls.filter(c => c[0] === 'copyPng').length === 2 && !document.getElementById('save').disabled")
    check("éditeur : Ctrl+C copie l'image", True)
    page.click("[data-mode=draw]")
    page.click("[data-color='#ffcc00']")
    page.fill("#width", "8")
    drag(page, client(page, 500, 700), client(page, 650, 600), client(page, 800, 720), client(page, 1000, 620))
    page.click("[data-color='#34c759']")
    page.mouse.click(*client(page, 700, 250))
    check("éditeur : un simple clic pose un point", export(page, [(700, 250)])["pixels"] == [[52, 199, 89, 255]])
    check("éditeur : message après enregistrement", "Enregistré" in page.inner_text("#status"))
    shot(page, "editeur.png")
    page.set_viewport_size({"width": 560, "height": 600})
    page.wait_for_timeout(200)
    r = page.evaluate("canvas.getBoundingClientRect().toJSON()")
    check("éditeur : image entière visible après réduction de la fenêtre", r["left"] >= 0 and r["right"] <= 560, r)
    shot(page, "editeur-etroit.png")
    check("éditeur : dessins gardés après redimensionnement", export(page, [(400, 450)])["pixels"] == [RED])
    close(page, "éditeur")

    # pendant « Préparation… », un trait ne serait pas dans l'image : dessin et annulation bloqués
    page = editor_page(browser, 1600, 900)
    drag(page, client(page, 100, 450), client(page, 1200, 450))
    page.evaluate("""() => {
        window.realSave = window.api.savePng;
        window.api.savePng = (png) => new Promise((done) => { window.finish = () => { window.saved = png; done(''); }; });
    }""")
    page.mouse.move(*client(page, 100, 600))
    page.mouse.down()
    page.mouse.move(*client(page, 300, 600))
    page.keyboard.press("Control+s")
    wait(page, "!!window.finish")
    page.mouse.move(*client(page, 700, 600))
    page.mouse.up()
    signalled = len(calls(page, "editorChanged"))
    drag(page, client(page, 100, 700), client(page, 1200, 700))
    page.click("#undo")
    page.click("#clear")
    page.keyboard.press("Control+z")
    check("éditeur occupé : rien n'est signalé", len(calls(page, "editorChanged")) == signalled)
    page.evaluate("finish()")
    wait(page, "!document.getElementById('save').disabled")
    page.evaluate("() => { window.api.savePng = window.realSave; }")
    out = export(page, [(400, 450), (200, 600), (600, 600), (400, 700)])
    check("éditeur occupé : ni trait, ni annulation, ni effacement",
          out["pixels"] == [RED, RED, BLUE, BLUE], out["pixels"])
    drag(page, client(page, 100, 700), client(page, 700, 700))
    check("éditeur : dessin de nouveau possible ensuite", export(page, [(400, 700)])["pixels"] == [RED]
          and len(calls(page, "editorChanged")) == signalled + 1)
    close(page, "éditeur occupé")

    page = editor_page(browser, 301, 117)
    r = page.evaluate("canvas.getBoundingClientRect().toJSON()")
    check("éditeur : petite image affichée à sa taille réelle", close_to(r["width"], 301 / 1.5, 0.05), r)
    check("éditeur : petite image exportée telle quelle", export(page, [(0, 0)])["size"] == [301, 117])
    shot(page, "editeur-petit.png")
    close(page, "éditeur petite image")

    page = editor_page(browser, 7680, 4320, 1600, 900, 1)
    start = page.evaluate("performance.now()")
    for i in range(20):
        drag(page, client(page, 200, 200 + i * 190), client(page, 7000, 300 + i * 180))
    drawn = page.evaluate("performance.now()") - start
    frame = page.evaluate("() => new Promise(r => requestAnimationFrame(a => requestAnimationFrame(b => r(b - a))))")
    start = page.evaluate("performance.now()")
    page.click("#undo")
    page.evaluate("canvas.getContext('2d').getImageData(0, 0, 1, 1)")
    undo = page.evaluate("performance.now()") - start
    start = page.evaluate("performance.now()")
    out = export(page, [(200, 200), (7679, 4319)])
    exported = page.evaluate("performance.now()") - start
    print(f"8K (rendu logiciel) : 20 traits {drawn:.0f} ms, image suivante {frame:.0f} ms, "
          f"annuler {undo:.0f} ms, export {exported:.0f} ms")
    check("éditeur 8K : export à la bonne taille", out["size"] == [7680, 4320] and out["pixels"] == [RED, CLEAR], out)
    shot(page, "editeur-8k.png")
    close(page, "éditeur 8K")


def test_long_history(browser):
    page = editor_page(browser, 7680, 4320, 1600, 900, 1)
    times = page.evaluate("""() => {
        const send = (type, x, y) => canvas.dispatchEvent(new PointerEvent(type,
            { pointerId: 1, clientX: x, clientY: y, button: 0 }));
        canvas.setPointerCapture = () => {};
        const r = canvas.getBoundingClientRect();
        for (let s = 0; s < 101; s++) {
            send('pointerdown', r.left + 10, r.top + 10 + s * 3);
            for (let i = 1; i < 1000; i++) send('pointermove', r.left + 10 + i, r.top + 10 + s * 3 + (i % 7));
            send('pointerup', r.left + 1010, r.top + 10 + s * 3);
        }
        const start = performance.now();
        document.getElementById('undo').click();
        canvas.getContext('2d').getImageData(0, 0, 1, 1);
        return performance.now() - start;
    }""")
    print(f"8K (rendu logiciel) : annuler avec 100 000 points en mémoire {times:.0f} ms")
    close(page, "long historique")


def test_themes(browser):
    select = {"options": {"shape": "rect", "displayId": "7"},
              "displays": [{"id": "7", "bounds": {"x": 0, "y": 0, "width": 960, "height": 540}, "scaleFactor": 1}]}
    pages = [("select/select.html", select, 960, 540, ".box.hint"),
             ("draw/toolbar.html", {}, 640, 56, "body"),
             ("editor/editor.html", {"image": {"w": 900, "h": 500}}, 1000, 640, ".bar")]
    for path, config, width, height, panel in pages:
        name = path.split("/")[1].split(".")[0]
        colors = []
        for scheme in ("light", "dark"):
            page = open_page(browser, path, config, width, height, 1.5, scheme)
            if name == "select":
                wait(page, "document.getElementById('hint').textContent !== ''")
                page.add_style_tag(content="html{background:linear-gradient(120deg,#dfe8f5,#7fa0c8,#f0e2c0)!important}")
                drag(page, (200, 150), (700, 400))
            if name == "editor":
                wait(page, "!document.getElementById('save').disabled")
                drag(page, client(page, 80, 300), client(page, 700, 350))
            if name == "toolbar":
                page.click("[data-mode=draw]")
            page.mouse.move(width - 2, height - 2)
            colors.append(page.evaluate("""s => { const c = getComputedStyle(document.querySelector(s));
                return [c.backgroundColor, c.color]; }""", panel))
            shot(page, f"theme-{name}-{'clair' if scheme == 'light' else 'sombre'}.png")
            close(page, f"thème {scheme} {name}")
        check(f"thème : {name} change entre clair et sombre",
              colors == [["rgb(249, 249, 249)" if name != "editor" else "rgb(251, 251, 251)", "rgb(26, 26, 26)"],
                         ["rgb(44, 44, 44)" if name != "editor" else "rgb(43, 43, 43)", "rgb(255, 255, 255)"]], colors)


with sync_playwright() as p:
    browser = p.chromium.launch(args=["--disable-audio-output", "--mute-audio"])
    for test in (test_select, test_overlay, test_toolbar, test_editor, test_long_history, test_themes):
        test(browser)
    browser.close()

print(f"{count - len(failures)}/{count} vérifications réussies")
sys.exit(1 if failures else 0)
