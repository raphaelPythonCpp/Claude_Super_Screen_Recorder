"""Tests des pages de sélection, de pinceau, de la barre d'enregistrement et de retouche, dans Chromium sans écran.

Linux :
  PYTHONPATH=<dossier des paquets Python> \
  PLAYWRIGHT_BROWSERS_PATH=<dossier des navigateurs Playwright> \
  python3 -B tests/test_dessin.py [dossier où écrire des captures de contrôle]
"""
import json
import math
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
    // barre d'enregistrement
    getBarState: async () => config.bar,
    onBarState: (cb) => { window.sendState = cb; },
    onBarOrientation: (cb) => { window.sendOrientation = cb; },
    onBarFlip: (cb) => { window.sendFlip = cb; },
    onDrawLost: (cb) => { window.sendDrawLost = cb; },
    barCommand: async (command) => log('barCommand', command),
    barLayout: async (size) => log('barLayout', size),
    barRotate: async () => log('barRotate'),
    barDrag: async (dx, dy) => log('barDrag', [dx, dy]),
    barDrop: async () => log('barDrop'),
    barHide: async () => log('barHide'),
    barDraw: async (on) => {
      log('barDraw', on);
      if (on && window.drawFails) throw new Error('Pinceau indisponible : test');
    },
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
                                  color_scheme=scheme, locale="fr-FR")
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


BAR_STATE = {"elapsed": 65432, "paused": False, "busy": False, "mic": False, "system": True, "cam": False,
             "notice": "", "canHide": True}

# Contrôles visibles de la barre : hors de la fenêtre, ou qui se chevauchent, ou recouverts par autre chose.
BAR_LAYOUT = """() => {
  const all = [...document.querySelectorAll('button, input, .wheel-disc, #notice, .grip')]
    .filter((e) => e.offsetParent && e.getClientRects().length);
  const name = (e) => e.id || e.dataset.mode || e.dataset.color || e.className;
  const boxes = all.map((e) => [name(e), e.getBoundingClientRect(), e]);
  const out = boxes.filter(([, r]) => r.left < 0 || r.top < 0 || r.right > innerWidth + .01 || r.bottom > innerHeight + .01)
    .map(([n, r]) => `${n} dépasse ${Math.round(r.right)}×${Math.round(r.bottom)} > ${innerWidth}×${innerHeight}`);
  for (let i = 0; i < boxes.length; i++) {
    const [n, a, e] = boxes[i];
    for (const [m, b] of boxes.slice(i + 1)) {
      if (Math.min(a.right, b.right) - Math.max(a.left, b.left) > .5
          && Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > .5) out.push(`${n} chevauche ${m}`);
    }
    if (e.tagName === 'BUTTON' && !e.disabled) {
      const hit = document.elementFromPoint(a.left + a.width / 2, a.top + a.height / 2);
      if (!e.contains(hit)) out.push(`${n} recouvert`);
    }
  }
  return out;
}"""


def bar_fit(page, label, name=None):
    """Donne à la page la taille qu'elle a demandée, comme main.js, puis vérifie la disposition."""
    page.wait_for_timeout(120)
    size = calls(page, "barLayout")[-1]
    page.set_viewport_size(size)
    page.wait_for_timeout(120)
    check(f"barre : {label} : taille stable", calls(page, "barLayout")[-1] == size, (size, calls(page, "barLayout")[-1]))
    bad = page.evaluate(BAR_LAYOUT)
    check(f"barre : {label} : tout visible, sans chevauchement", not bad, (size, bad))
    if name:
        shot(page, name)
    return size


def test_bar(browser):
    for orientation in ("h", "v"):
        page = open_page(browser, "bar/bar.html", {"bar": {"state": BAR_STATE, "orientation": orientation}}, 900, 900,
                         1.5)
        wait(page, "window.calls.some((c) => c[0] === 'barLayout')")
        send = lambda **k: page.evaluate("s => sendState(s)", {**BAR_STATE, **k})
        pressed = lambda: [page.get_attribute(f"#{n}", "aria-pressed") for n in ("mic", "system", "cam")]
        time = lambda: page.inner_text("#time")
        check(f"barre {orientation} : temps et sources de départ", time() == "01:05"
              and pressed() == ["false", "true", "false"], (time(), pressed()))
        unnamed = page.evaluate("""[...document.querySelectorAll('button, input')]
            .filter((e) => !e.title || !(e.getAttribute('aria-label') || e.title)).map((e) => e.id || e.dataset.mode)""")
        check(f"barre {orientation} : chaque bouton a un titre et un nom", not unnamed, unnamed)
        check(f"barre {orientation} : aucun bouton d'arrêt en plus du temps", page.evaluate(
            "[...document.querySelectorAll('button')].filter((b) => /arrêt/i.test(b.title)).map((b) => b.id)") == ["stop"])
        check(f"barre {orientation} : le pinceau est replié, sans calque", not page.is_visible("#brush")
              and not calls(page, "barDraw"))
        closed = bar_fit(page, f"{orientation} fermée", f"bar-{orientation}.png")
        check(f"barre {orientation} : forme", (closed["width"] > 4 * closed["height"]) if orientation == "h"
              else (closed["height"] > 4 * closed["width"]), closed)
        for button in ("stop", "pause", "mic", "system", "cam", "photo", "restart"):
            page.click(f"#{button}")
        check(f"barre {orientation} : chaque bouton envoie sa commande", calls(page, "barCommand")
              == ["stop", "pause", "mic", "system", "cam", "photo", "restart"], calls(page, "barCommand"))
        # déplacement : par la poignée seulement ; aucune zone app-region (sous Windows, elle
        # avalait les clics des boutons, ce qu'aucun clic de test ne montre)
        check(f"barre {orientation} : aucune zone app-region", page.evaluate(
            "[...document.querySelectorAll('*')].every((e) => getComputedStyle(e).webkitAppRegion !== 'drag')")
            and not any("app-region:" in f.read_text(encoding="utf-8") for f in (SRC / "bar" / "bar.css", SRC / "draw" / "theme.css")))

        def glisser(selecteur, dx, dy):
            box = page.locator(selecteur).first.bounding_box()
            x, y = box["x"] + box["width"] / 2, box["y"] + box["height"] / 2
            page.mouse.move(x, y)
            page.mouse.down()
            page.mouse.move(x + dx, y + dy, steps=3)
            page.mouse.up()

        glisser(".grip", 40, 25)
        drags = calls(page, "barDrag")
        check(f"barre {orientation} : la poignée déplace puis lâche", drags and drags[-1] == [40, 25]
              and len(calls(page, "barDrop")) == 1, (drags, len(calls(page, "barDrop"))))
        glisser("#pause", 30, 30)
        glisser(".sep", 30, 30)  # le fond de la barre ne la déplace pas
        page.click(".grip")  # un simple clic ne déplace rien
        check(f"barre {orientation} : ni un bouton, ni le fond, ni un simple clic ne déplacent", len(calls(page, "barDrag")) == len(drags)
              and len(calls(page, "barDrop")) == 1, calls(page, "barDrag"))
        page.click("#rotate")
        page.click("#hide")
        check(f"barre {orientation} : pivoter et masquer", len(calls(page, "barRotate")) == 1
              and len(calls(page, "barHide")) == 1)

        send(mic=True, system=False, cam=True, paused=True, elapsed=3723000)
        check(f"barre {orientation} : état affiché", pressed() == ["true", "false", "true"] and time() == "1:02:03"
              and page.get_attribute("#pause", "title") == "Reprendre"
              and page.evaluate("document.body.classList.contains('paused')"), (time(), pressed()))
        bar_fit(page, f"{orientation} plus d'une heure", f"bar-{orientation}-1h.png")
        send(busy=True)
        enabled = page.evaluate("[...document.querySelectorAll('[data-command]')].filter((b) => !b.disabled).length")
        check(f"barre {orientation} : occupée, les commandes sont grisées", enabled == 0, enabled)
        send(canHide=False)
        check(f"barre {orientation} : masquer grisé sans raccourci", page.is_disabled("#hide")
              and "indisponible" in page.get_attribute("#hide", "title"))
        send(notice="Photo enregistrée dans Images › Super Screen Recorder")
        check(f"barre {orientation} : message affiché", page.is_visible("#notice")
              and page.inner_text("#notice").startswith("Photo"))
        bar_fit(page, f"{orientation} avec message", f"bar-{orientation}-message.png")
        send()
        check(f"barre {orientation} : message retiré", not page.is_visible("#notice"))
        check(f"barre {orientation} : taille d'origine après le message",
              bar_fit(page, f"{orientation} message retiré") == closed)

        # pinceau
        page.set_viewport_size({"width": 900, "height": 900})
        page.click("#draw")
        wait(page, "window.calls.some((c) => c[0] === 'setBrush' && c[1].mode === 'draw')")
        page.wait_for_timeout(100)
        last = lambda: calls(page, "setBrush")[-1]
        first = {"color": "#ff3b30", "width": 5, "mode": "draw"}
        check(f"barre {orientation} : pinceau déplié : calque créé, pinceau donné après", page.is_visible("#brush")
              and calls(page, "barDraw") == [True] and last() == first
              and page.get_attribute("#draw", "aria-pressed") == "true", (calls(page, "barDraw"), last()))
        opened = bar_fit(page, f"{orientation} pinceau", f"bar-{orientation}-pinceau.png")
        across = "height" if orientation == "h" else "width"
        check(f"barre {orientation} : l'extension est {'dessous' if orientation == 'h' else 'à côté'}",
              opened[across] > 1.6 * closed[across], (closed, opened))
        page.click("[data-mode=draw]")
        check(f"barre {orientation} : recliquer rend la souris", last()["mode"] == "pass")
        page.click("[data-mode=erase]")
        check(f"barre {orientation} : gomme", last()["mode"] == "erase")
        order = page.evaluate("""[...document.querySelectorAll('#brush .swatch, #wheel-button')]
            .map((b) => b.title)""")
        check(f"barre {orientation} : bleu, rouge, vert, blanc, noir puis cercle", order
              == ["Bleu", "Rouge", "Vert", "Blanc", "Noir", "Cercle chromatique"], order)
        page.click("[data-color='#34c759']")
        check(f"barre {orientation} : une couleur repasse au pinceau", last() == {**first, "color": "#34c759"}, last())
        page.evaluate("""() => { const e = document.getElementById('width'); e.value = 22;
            e.dispatchEvent(new Event('input', { bubbles: true })); }""")
        check(f"barre {orientation} : épaisseur", last()["width"] == 22)
        page.click("#undo")
        page.click("#clear")
        page.keyboard.press("Control+z")
        check(f"barre {orientation} : annuler, tout effacer, Ctrl+Z",
              calls(page, "drawCommand") == ["undo", "clear", "undo"], calls(page, "drawCommand"))
        page.set_viewport_size({"width": 900, "height": 900})
        page.click("#wheel-button")
        page.wait_for_timeout(100)
        wheel = bar_fit(page, f"{orientation} cercle ouvert", f"bar-{orientation}-cercle.png")
        check(f"barre {orientation} : le cercle agrandit la barre", page.is_visible(".wheel-disc")
              and wheel[across] > opened[across], (opened, wheel))
        r = page.evaluate("document.querySelector('.wheel-disc').getBoundingClientRect().toJSON()")
        page.mouse.click(r["x"] + r["width"] - 2, r["y"] + r["height"] / 2)
        red = last()
        page.mouse.click(r["x"] + r["width"] / 2, r["y"] + r["height"] - 2)
        check(f"barre {orientation} : couleur prise sur le cercle", red["color"].startswith("#ff") and
              red["color"] != "#34c759" and last()["color"].endswith("ff") and last()["mode"] == "draw",
              (red, last()))
        page.keyboard.press("Escape")
        check(f"barre {orientation} : Échap ferme d'abord le cercle", not page.is_visible("#wheel")
              and last()["mode"] == "draw", last())
        page.keyboard.press("Escape")
        check(f"barre {orientation} : puis rend la souris", last()["mode"] == "pass")
        check(f"barre {orientation} : refermé, même taille qu'avant",
              bar_fit(page, f"{orientation} cercle refermé") == opened)
        page.set_viewport_size({"width": 900, "height": 900})
        page.click("#wheel-button")
        page.click("#draw")
        page.wait_for_timeout(100)
        check(f"barre {orientation} : replier ferme le cercle et le calque", not page.is_visible("#brush")
              and not page.is_visible("#wheel") and calls(page, "barDraw") == [True, False]
              and page.get_attribute("#draw", "aria-pressed") == "false", calls(page, "barDraw"))
        check(f"barre {orientation} : taille d'origine", bar_fit(page, f"{orientation} replié") == closed)
        page.keyboard.press("Control+z")
        check(f"barre {orientation} : Ctrl+Z sans pinceau : rien", len(calls(page, "drawCommand")) == 3)

        # calque perdu, calque impossible
        page.click("#draw")
        page.wait_for_timeout(100)
        page.evaluate("sendDrawLost()")
        page.wait_for_timeout(100)
        check(f"barre {orientation} : calque perdu : extension repliée", not page.is_visible("#brush")
              and page.get_attribute("#draw", "aria-pressed") == "false", calls(page, "barDraw"))
        page.evaluate("window.drawFails = true")
        page.set_viewport_size({"width": 900, "height": 900})
        page.click("#draw")
        page.wait_for_timeout(200)
        check(f"barre {orientation} : calque impossible : replié avec le message", not page.is_visible("#brush")
              and "indisponible" in page.inner_text("#notice"), page.inner_text("body"))
        page.errors[:] = [e for e in page.errors if "indisponible : test" not in e]  # signalée exprès
        page.wait_for_timeout(6500)
        check(f"barre {orientation} : le message disparaît", not page.is_visible("#notice"))
        page.evaluate("o => sendOrientation(o)", "v" if orientation == "h" else "h")
        turned = bar_fit(page, f"{orientation} pivotée")
        check(f"barre {orientation} : pivotée à la demande", (turned["height"] > turned["width"]) ==
              (orientation == "h"), turned)
        close(page, f"barre {orientation}")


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
    page.click("[data-color='#0a84ff']")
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


def wheel_point(page, angle, radius):
    """Point de la fenêtre sur le cercle chromatique : angle en degrés, sens inverse des aiguilles depuis la droite ;
    rayon 1 = le bord."""
    r = page.evaluate("document.querySelector('.wheel-disc').getBoundingClientRect().toJSON()")
    half = r["width"] / 2
    return (r["left"] + half * (1 + radius * math.cos(math.radians(angle))),
            r["top"] + half * (1 - radius * math.sin(math.radians(angle))))


def test_wheel(browser):
    page = editor_page(browser, 1600, 900)
    swatches = page.evaluate("[...document.querySelectorAll('.swatch')].map(b => [b.title, b.dataset.color])")
    check("couleurs : bleu, rouge, vert, blanc, noir", swatches == [
        ["Bleu", "#0a84ff"], ["Rouge", "#ff3b30"], ["Vert", "#34c759"], ["Blanc", "#ffffff"], ["Noir", "#000000"]],
        swatches)
    chosen = lambda: page.evaluate("""[...[...document.querySelectorAll('.swatch[aria-pressed=true]')]
        .map(b => b.title), ...(document.querySelector('#wheel-button.chosen') ? ['cercle'] : [])]""")
    state = lambda: (page.is_visible("#wheel"), page.get_attribute("#wheel-button", "aria-expanded"))
    check("rouge par défaut", chosen() == ["Rouge"], chosen())
    check("cercle : fermé au départ", state() == (False, "false"), state())
    page.click("#wheel-button")
    check("cercle : le bouton l'ouvre", state() == (True, "true"), state())
    page.click("#wheel-button")
    check("cercle : le bouton le referme", state() == (False, "false"), state())
    page.click("#wheel-button")

    # (angle, rayon, couleur attendue) ; au-delà du bord on glisse hors du disque : la teinte est pure
    cases = [(0, 2, "ff0000"), (60, 2, "ff8000"), (120, 2, "ffff00"), (180, 2, "00ff00"), (225, 2, "00ffff"),
             (270, 2, "0000ff"), (315, 2, "ff00ff"), (0, 0.5, "ff8080"), (0, 0, "ffffff")]
    probes = [(100 + 170 * i, 800) for i in range(len(cases))]
    for (angle, radius, _), probe in zip(cases, probes):
        if radius > 1:
            drag(page, wheel_point(page, angle, 0.5), wheel_point(page, angle, radius))
        else:
            page.mouse.click(*wheel_point(page, angle, radius))
        page.mouse.click(*client(page, *probe))  # un point de cette couleur
    check("cercle : reste ouvert après un choix", page.is_visible("#wheel"))
    for (angle, radius, expected), pixel in zip(cases, export(page, probes)["pixels"]):
        wanted = [int(expected[i:i + 2], 16) for i in (0, 2, 4)] + [255]
        check(f"cercle : #{expected} à {angle}° (rayon {radius})",
              all(abs(a - b) <= 4 for a, b in zip(pixel, wanted)), pixel)

    page.mouse.click(*wheel_point(page, 150, 0.8))
    check("cercle : signalé comme choisi, avec un repère", chosen() == ["cercle"] and page.is_visible(".wheel-mark"),
          chosen())
    shot(page, "editeur-cercle.png")
    page.click("[data-color='#34c759']")
    check("une pastille referme le cercle", state() == (False, "false") and chosen() == ["Vert"], (state(), chosen()))

    page.focus("#wheel-button")
    page.keyboard.press("Enter")
    focused = lambda: page.evaluate("document.activeElement.id || document.activeElement.className")
    check("clavier : ouvrir place le focus sur le cercle", focused() == "wheel-disc", focused())
    for _ in range(60):
        page.keyboard.press("ArrowDown")
    page.keyboard.press("Escape")
    check("clavier : Échap referme et rend le focus au bouton",
          state() == (False, "false") and focused() == "wheel-button", (state(), focused()))
    page.mouse.click(*client(page, 800, 650))
    pixel = export(page, [(800, 650)])["pixels"][0]
    check("clavier : les flèches choisissent la couleur (vers le bas : bleu)",
          pixel[0] <= 20 and pixel[1] <= 20 and pixel[2] == 255, pixel)
    close(page, "cercle chromatique")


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


# ---------- gomme avec Ctrl : le trait entier ----------

def ctrl_drag(page, *points):
    page.keyboard.down("Control")
    drag(page, *points)
    page.keyboard.up("Control")


def test_eraser_ctrl_overlay(browser):
    region = {"displayId": "7", "shape": "rect", "bbox": {"x": 0.25, "y": 0.25, "w": 0.5, "h": 0.5}}  # 320..960 × 180..540
    page = open_page(browser, "draw/overlay.html", {"region": region}, 1280, 720, 1.5)
    wait(page, "document.getElementById('canvas').width > 0")
    brush = lambda **k: page.evaluate("b => sendBrush(b)", {"color": "#00ff00", "width": 10, "mode": "draw", **k})
    undo = lambda: page.evaluate("sendCommand('undo')")
    seen = lambda *points: [int(alpha(page, x, y)[3] > 0) for x, y in points]
    ys = (250, 320, 390)
    ends = [(x, y) for y in ys for x in (370, 890)]
    brush()
    for y in ys:
        drag(page, (360, y), (900, y))
    brush(mode="erase", width=30)

    ctrl_drag(page, (500, 230), (500, 270))
    check("Ctrl : le trait touché disparaît en entier, les autres restent", seen(*ends) == [0, 0, 1, 1, 1, 1], seen(*ends))
    undo()
    check("Ctrl : annuler rend le trait", seen(*ends, (500, 250)) == [1] * 7, seen(*ends))
    ctrl_drag(page, (500, 230), (500, 410))
    check("Ctrl : plusieurs traits d'un même geste", seen(*ends) == [0] * 6, seen(*ends))
    undo()
    check("Ctrl : une seule annulation rend tout le geste", seen(*ends) == [1] * 6, seen(*ends))

    drag(page, (500, 230), (500, 270))
    gap = [(370, 250), (500, 250), (890, 250)]
    check("sans Ctrl : la zone seule est effacée, comme avant", seen(*gap) == [1, 0, 1], seen(*gap))
    page.keyboard.down("Control")
    page.mouse.click(500, 250)  # dans le trou : rien de visible sous la gomme
    page.keyboard.up("Control")
    check("Ctrl dans un trou déjà gommé : le trait reste", seen(*gap) == [1, 0, 1], seen(*gap))
    page.keyboard.down("Control")
    page.mouse.click(522, 250)  # un simple clic sur un morceau restant
    page.keyboard.up("Control")
    check("Ctrl sur un morceau : tout le trait, autres morceaux compris", seen(*gap) == [0, 0, 0], seen(*gap))
    undo()
    check("annuler : les morceaux reviennent, le trou reste", seen(*gap) == [1, 0, 1], seen(*gap))
    undo()
    check("le clic Ctrl sans effet n'a pas compté dans l'annulation", seen(*gap) == [1, 1, 1], seen(*gap))

    # Ctrl enfoncé puis lâché pendant le geste
    page.mouse.move(400, 230)
    page.mouse.down()
    page.mouse.move(400, 285, steps=6)
    page.keyboard.down("Control")
    page.mouse.move(600, 285, steps=6)
    page.mouse.move(600, 340, steps=6)
    page.keyboard.up("Control")
    page.mouse.move(700, 340, steps=6)
    page.mouse.move(700, 410, steps=6)
    page.mouse.up()
    mixed = [(370, 250), (400, 250), (890, 250), (370, 320), (890, 320), (370, 390), (700, 390), (890, 390)]
    check("Ctrl en cours de geste : zone, puis trait entier, puis zone", seen(*mixed) == [1, 0, 1, 0, 0, 1, 0, 1],
          seen(*mixed))
    undo()
    check("un geste mêlé s'annule d'un coup", seen(*mixed) == [1] * 8, seen(*mixed))

    brush(color="#0000ff")
    ctrl_drag(page, (360, 460), (900, 460))
    check("Ctrl avec le pinceau : il dessine comme avant", alpha(page, 600, 460) == [0, 0, 255, 255],
          alpha(page, 600, 460))
    brush(mode="pass")
    ctrl_drag(page, (600, 230), (600, 480))
    check("Ctrl en mode souris : rien", seen((370, 250), (370, 320), (600, 460)) == [1, 1, 1])

    # un point posé (un seul clic) s'efface aussi ; deux traits superposés partent ensemble
    page.evaluate("sendCommand('clear')")
    brush(width=20)
    page.mouse.click(500, 500)
    brush(color="#ff0000")
    drag(page, (360, 300), (900, 300))
    brush(color="#0000ff")
    drag(page, (360, 300), (900, 300))
    brush(mode="erase", width=10)
    ctrl_drag(page, (512, 520), (512, 480))
    check("Ctrl : un point effacé", seen((500, 500), (370, 300)) == [0, 1])
    ctrl_drag(page, (600, 280), (600, 320))
    check("Ctrl : deux traits superposés partent tous les deux", alpha(page, 370, 300)[3] == 0, alpha(page, 370, 300))
    undo()
    check("et reviennent dans le même ordre", alpha(page, 370, 300) == [0, 0, 255, 255], alpha(page, 370, 300))

    # « tout effacer » : Ctrl ne touche pas ce qui est avant
    page.evaluate("sendCommand('clear')")
    brush()
    drag(page, (360, 420), (900, 420))
    brush(mode="erase", width=30)
    ctrl_drag(page, (600, 200), (600, 450))
    undo()
    check("après « tout effacer » : Ctrl ne retire que ce qu'on voit", seen((370, 420), (370, 300)) == [1, 0])
    undo()
    undo()
    check("et les traits d'avant reviennent", seen((370, 300), (500, 500), (370, 420)) == [1, 0, 0])

    # ce qui dépasse de la zone est invisible : le toucher n'efface rien
    page.evaluate("sendCommand('clear')")
    brush()
    drag(page, (400, 300), (1100, 300))
    brush(mode="erase", width=30)
    ctrl_drag(page, (600, 450), (1030, 450), (1030, 250))
    check("Ctrl hors de la zone : le trait qui en sort reste", seen((600, 300)) == [1])
    ctrl_drag(page, (900, 280), (900, 320))
    check("Ctrl dans la zone : il part", seen((600, 300)) == [0])

    # « tout effacer » quand Ctrl a déjà tout retiré : il n'ajoute rien, un seul « annuler » rend le trait
    page.evaluate("sendCommand('clear')")
    brush()
    drag(page, (400, 300), (900, 300))
    brush(mode="erase", width=30)
    ctrl_drag(page, (600, 280), (600, 320))
    page.evaluate("sendCommand('clear')")
    undo()
    check("« tout effacer » sur un écran vidé par Ctrl : un seul « annuler » suffit", seen((600, 300)) == [1])
    close(page, "gomme Ctrl, calque")


# Envoie un geste d'un seul bloc : [type, x, y, Ctrl]. Permet les grands pas, sans points intermédiaires.
GESTURE = """(steps) => {
  canvas.setPointerCapture = () => {};  // pointeur inventé : la vraie capture le refuserait
  for (const [type, x, y, ctrlKey] of steps) {
    canvas.dispatchEvent(new PointerEvent(type, { pointerId: 9, clientX: x, clientY: y, button: 0, ctrlKey }));
  }
  delete canvas.setPointerCapture;
}"""


def test_eraser_ctrl_edges(browser):
    """Ne compte que ce qu'on voit ; grands pas ; coups de gomme à la zone accumulés."""
    region = {"displayId": "7", "shape": "rect", "bbox": {"x": 0.25, "y": 0.25, "w": 0.5, "h": 0.5}}  # 320..960 × 180..540
    page = open_page(browser, "draw/overlay.html", {"region": region}, 1280, 720, 1.5)
    wait(page, "document.getElementById('canvas').width > 0")
    brush = lambda **k: page.evaluate("b => sendBrush(b)", {"color": "#00ff00", "width": 10, "mode": "draw", **k})
    undo = lambda: page.evaluate("sendCommand('undo')")
    wipe = lambda: page.evaluate("sendCommand('clear')")
    green = lambda x, y: alpha(page, x, y) == [0, 255, 0, 255]
    jump = lambda a, b: page.evaluate(GESTURE, [["pointerdown", *a, True], ["pointermove", *b, True],
                                                ["pointerup", *b, True]])

    brush()
    drag(page, (500, 300), (985, 300), (985, 520))  # la fin dépasse de la zone
    brush(mode="erase", width=60)
    jump((955, 430), (955, 480))
    check("Ctrl au bord : la gomme qui ne touche que la partie invisible ne retire rien", green(600, 300))
    jump((955, 280), (955, 320))
    check("Ctrl au bord : sur la partie visible, le trait part", alpha(page, 600, 300)[3] == 0)

    wipe()
    brush()
    drag(page, (500, 250), (1100, 250), (1100, 500))
    brush(mode="erase", width=30)
    jump((900, 430), (1200, 430))
    check("Ctrl : un grand pas qui sort de la zone ne retire rien d'invisible", green(600, 250))
    jump((250, 250), (1150, 250))
    check("Ctrl : un grand pas qui traverse la zone, bouts dehors, retire", alpha(page, 600, 250)[3] == 0)

    wipe()
    brush(width=2)
    drag(page, (400, 300), (900, 300))
    brush(mode="erase", width=10)
    jump((600, 216), (600, 408))
    check("Ctrl : un grand pas en travers d'un trait fin le retire", alpha(page, 500, 300)[3] == 0)
    undo()
    page.evaluate(GESTURE, [["pointerdown", 600, 216, True], ["pointerup", 600, 408, True]])
    check("Ctrl : retrait au lâcher seulement, l'image est à jour", alpha(page, 500, 300)[3] == 0)

    # coups de gomme accumulés : B (bleu) redessiné par-dessus le trou fait dans A (vert)
    wipe()
    brush()
    drag(page, (360, 300), (900, 300))
    brush(mode="erase", width=40)
    drag(page, (500, 270), (500, 330))
    brush(color="#0000ff")
    drag(page, (360, 300), (900, 300))
    brush(mode="erase", width=10)
    drag(page, (488, 270), (488, 330))
    brush(mode="erase", width=30)
    jump((500, 300), (500, 300))
    check("Ctrl : le trait du dessus part, celui qui est troué à cet endroit reste", green(370, 300),
          alpha(page, 370, 300))

    wipe()
    brush()
    drag(page, (360, 300), (900, 300))
    brush(mode="erase", width=10)
    drag(page, (360, 300), (900, 300))  # repassé exactement : il ne reste qu'une frange de lissage
    brush(mode="erase", width=30)
    jump((600, 270), (600, 330))
    undo()
    check("Ctrl sur un trait entièrement gommé : rien n'est retiré", green(600, 300))

    wipe()
    brush()
    drag(page, (360, 400), (900, 400))
    wipe()
    brush(mode="erase", width=30)
    jump((600, 370), (600, 430))
    undo()
    check("après « tout effacer » : Ctrl n'ajoute rien à annuler pour les traits d'avant", green(600, 400))
    close(page, "gomme Ctrl, bords")

    # forme libre en U : le creux (300..700 × 60..420) est invisible
    shape = [[0.1, 0.1], [0.3, 0.1], [0.3, 0.7], [0.7, 0.7], [0.7, 0.1], [0.9, 0.1], [0.9, 0.9], [0.1, 0.9]]
    region = {"displayId": "7", "shape": "free", "bbox": {"x": 0.1, "y": 0.1, "w": 0.8, "h": 0.8}, "points": shape}
    page = open_page(browser, "draw/overlay.html", {"region": region}, 1000, 600)
    wait(page, "document.getElementById('canvas').width > 0")
    brush()
    drag(page, (200, 500), (500, 500), (500, 200))  # monte dans le creux
    brush(mode="erase", width=30)
    page.evaluate(GESTURE, [["pointerdown", 200, 200, True], ["pointermove", 800, 200, True],
                            ["pointerup", 800, 200, True]])
    check("Ctrl en forme libre : ce qui est dans le creux ne compte pas", green(300, 500))
    page.evaluate(GESTURE, [["pointerdown", 500, 470, True], ["pointermove", 500, 530, True],
                            ["pointerup", 500, 530, True]])
    check("Ctrl en forme libre : dans la forme, le trait part", alpha(page, 300, 500)[3] == 0)
    close(page, "gomme Ctrl, forme libre")


def test_eraser_ctrl_inputs(browser):
    """Ctrl lu dans les événements du pointeur seuls (le calque n'a jamais le clavier) : souris, stylet, doigt."""
    region = {"displayId": "7", "shape": "rect", "bbox": {"x": 0, "y": 0, "w": 1, "h": 1}}
    page = open_page(browser, "draw/overlay.html", {"region": region}, 1000, 600)
    wait(page, "document.getElementById('canvas').width > 0")
    brush = lambda **k: page.evaluate("b => sendBrush(b)", {"color": "#00ff00", "width": 10, "mode": "draw", **k})
    brush()
    for y in (100, 200, 300, 400):
        drag(page, (100, y), (900, y))
    brush(mode="erase", width=30)
    page.evaluate("""() => { window.keys = 0; window.kinds = new Set();
        addEventListener('keydown', () => { keys++; });
        canvas.addEventListener('pointerdown', (e) => kinds.add(e.pointerType + (e.ctrlKey ? '+ctrl' : ''))); }""")
    cdp = page.context.new_cdp_session(page)
    left = lambda: [int(alpha(page, 150, y)[3] > 0) for y in (100, 200, 300, 400)]

    def pointer(kind, y, modifiers):
        for name, dy, buttons in (("mousePressed", -30, 1), ("mouseMoved", 30, 1), ("mouseReleased", 30, 0)):
            cdp.send("Input.dispatchMouseEvent", {"type": name, "x": 500, "y": y + dy, "button": "left",
                                                  "buttons": buttons, "modifiers": modifiers, "pointerType": kind})

    def finger(y, modifiers):
        for name, dy in (("touchStart", -30), ("touchMove", 0), ("touchMove", 30), ("touchEnd", None)):
            cdp.send("Input.dispatchTouchEvent", {"type": name, "modifiers": modifiers,
                                                  "touchPoints": [] if dy is None else [{"x": 500, "y": y + dy}]})
        page.wait_for_timeout(100)

    pointer("mouse", 100, 2)  # 2 = Ctrl
    check("Ctrl sans aucune touche reçue par la page : souris", left() == [0, 1, 1, 1], left())
    pointer("pen", 200, 2)
    check("Ctrl : stylet", left() == [0, 0, 1, 1], left())
    finger(300, 2)
    check("Ctrl : doigt", left() == [0, 0, 0, 1], left())
    finger(400, 0)
    check("doigt sans Ctrl : la zone seule", left() == [0, 0, 0, 1] and alpha(page, 500, 400)[3] == 0, left())
    got = page.evaluate("[[...kinds].sort(), keys]")
    check("les trois sortes de pointeur, sans touche", got == [["mouse+ctrl", "pen+ctrl", "touch", "touch+ctrl"], 0], got)
    close(page, "gomme Ctrl, pointeurs")


def test_eraser_ctrl_editor(browser):
    page = editor_page(browser, 1600, 900)
    probes = [(400, 450), (1200, 450), (400, 700), (300, 170)]
    drag(page, client(page, 100, 450), client(page, 1300, 450))
    drag(page, client(page, 100, 700), client(page, 1300, 700))
    page.click("[data-mode=erase]")
    check("retouche : l'infobulle de la gomme nomme Ctrl",
          "Ctrl" in page.get_attribute("[data-mode=erase]", "title"))
    page.fill("#width", "30")
    signalled = len(calls(page, "editorChanged"))
    cross = lambda: ctrl_drag(page, client(page, 700, 380), client(page, 700, 520))
    cross()
    gone, back = [BLUE, CLEAR, RED, GREY], [RED, RED, RED, GREY]
    out = export(page, probes)["pixels"]
    check("retouche : Ctrl retire le trait entier, l'image reste", out == gone, out)
    check("retouche : le retrait est signalé comme un changement", len(calls(page, "editorChanged")) == signalled + 1)
    page.click("#undo")
    check("retouche : Annuler rend le trait", export(page, probes)["pixels"] == back)
    cross()
    page.keyboard.press("Control+z")
    check("retouche : Ctrl+Z rend le trait", export(page, probes)["pixels"] == back)
    page.mouse.move(*client(page, 700, 380))
    page.keyboard.down("Control")
    page.mouse.down()
    page.mouse.move(*client(page, 700, 520), steps=6)
    page.keyboard.press("z")  # Ctrl+Z bouton de souris encore enfoncé
    page.mouse.move(*client(page, 700, 760), steps=12)
    page.mouse.up()
    page.keyboard.up("Control")
    check("retouche : Ctrl+Z pendant le geste rend le trait et arrête le geste",
          export(page, probes)["pixels"] == back)
    close(page, "gomme Ctrl, retouche")


def test_eraser_ctrl_speed(browser):
    page = editor_page(browser, 7680, 4320, 1600, 900, 1)
    page.evaluate("""() => {
        window.send = (type, x, y, ctrlKey) => {
            const r = canvas.getBoundingClientRect();
            canvas.dispatchEvent(new PointerEvent(type,
                { pointerId: 1, clientX: r.left + x, clientY: r.top + y, button: 0, ctrlKey }));
        };
        canvas.setPointerCapture = () => {};
        const w = canvas.getBoundingClientRect().width;
        for (let s = 0; s < 500; s++) {  // 500 traits de 200 points
            const y = 20 + s % 100 * 4, x = 10 + Math.floor(s / 100) * (w - 20) / 5;
            send('pointerdown', x, y);
            for (let i = 1; i < 200; i++) send('pointermove', x + i * (w - 20) / 1100, y + (i % 7));
            send('pointerup', x + 199 * (w - 20) / 1100, y);
        }
    }""")
    # un geste de la gomme : durée moyenne et maximale d'un déplacement, image comprise
    sweep = """([ctrl, points]) => {
        const times = [];
        send('pointerdown', ...points[0], ctrl);
        for (const p of points.slice(1)) {
            const start = performance.now();
            send('pointermove', ...p, ctrl);
            canvas.getContext('2d').getImageData(0, 0, 1, 1);
            times.push(performance.now() - start);
        }
        send('pointerup', ...points[points.length - 1], ctrl);
        return [times.reduce((a, b) => a + b, 0) / times.length, Math.max(...times)];
    }"""
    page.click("[data-mode=erase]")
    page.fill("#width", "20")
    height = page.evaluate("canvas.getBoundingClientRect().height")
    empty = page.evaluate(sweep, [True, [[20 + i * 15, height - 30] for i in range(60)]])
    down = [[300, 5 + i * 8] for i in range(55)]
    removing = page.evaluate(sweep, [True, down])
    ink = "([x, y]) => { const k = canvas.width / canvas.getBoundingClientRect().width; " \
          "return canvas.getContext('2d').getImageData(x * k, y * k, 1, 1).data[3]; }"
    check("vitesse : le geste a bien retiré des traits", page.evaluate(ink, [300, 21]) == 0)
    page.click("#undo")
    check("vitesse : et l'annulation les rend", page.evaluate(ink, [300, 21]) > 0)
    page.evaluate(sweep, [False, down])  # coup de gomme à la zone : le test au pixel sert ensuite
    erased = page.evaluate(sweep, [True, down])
    fast = page.evaluate(sweep, [True, [[5, 5], [page.evaluate("canvas.getBoundingClientRect().width") - 5, height - 5]]])
    print("8K, 500 traits, 100 000 points (rendu logiciel), ms par déplacement, moyenne / max : "
          f"gomme Ctrl dans le vide {empty[0]:.1f} / {empty[1]:.1f}, en retirant des traits {removing[0]:.0f} / "
          f"{removing[1]:.0f}, dans une zone déjà gommée {erased[0]:.1f} / {erased[1]:.1f}, "
          f"d'un coin à l'autre en un seul pas {fast[1]:.0f}")

    # le plus lent : 100 traits entièrement gommés à la zone, la gomme avec Ctrl à cheval sur le bord du trou
    page.click("#clear")
    page.click("[data-mode=draw]")
    page.fill("#width", "5")
    page.evaluate("""() => { for (let s = 0; s < 100; s++) {
        send('pointerdown', 100, 100 + s % 10); for (let i = 1; i < 200; i++) send('pointermove', 100 + i * 4, 100 + s % 10);
        send('pointerup', 896, 100 + s % 10); } }""")
    page.click("[data-mode=erase]")
    page.fill("#width", "40")
    page.evaluate(sweep, [False, [[80, 104], [920, 104]]])
    page.fill("#width", "20")
    edge = page.evaluate(sweep, [True, [[200 + i * 10, 116] for i in range(50)]])
    print(f"8K : le long d'une zone gommée sur 100 traits, ms par déplacement, moyenne / max : "
          f"{edge[0]:.1f} / {edge[1]:.1f}")
    close(page, "gomme Ctrl, vitesse")


def test_themes(browser):
    select = {"options": {"shape": "rect", "displayId": "7"},
              "displays": [{"id": "7", "bounds": {"x": 0, "y": 0, "width": 960, "height": 540}, "scaleFactor": 1}]}
    pages = [("select/select.html", select, 960, 540, ".box.hint"),
             ("bar/bar.html", {"bar": {"state": BAR_STATE, "orientation": "h"}}, 640, 120, "body"),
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
            if name == "bar":
                page.click("#draw")
            page.mouse.move(width - 2, height - 2)
            colors.append(page.evaluate("""s => { const c = getComputedStyle(document.querySelector(s));
                return [c.backgroundColor, c.color]; }""", panel))
            shot(page, f"theme-{name}-{'clair' if scheme == 'light' else 'sombre'}.png")
            close(page, f"thème {scheme} {name}")
        check(f"thème : {name} change entre clair et sombre",
              colors == [["rgb(249, 249, 249)" if name != "editor" else "rgb(251, 251, 251)", "rgb(26, 26, 26)"],
                         ["rgb(44, 44, 44)" if name != "editor" else "rgb(43, 43, 43)", "rgb(255, 255, 255)"]], colors)


# Textes et attributs affichés restés en français : traduisibles mais non traduits, ou accentués.
FRENCH_LEFT = """() => {
  const out = [], walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  const seen = (s, context) => {
    const t = s.trim();
    if (t && (window.I18n.translate(t, window.I18n.lang(), context) !== t || /[éèêàçùîô]/i.test(t))) out.push(t);
  };
  while (walker.nextNode()) {
    const parent = walker.currentNode.parentElement;
    if (parent.tagName !== 'SCRIPT') seen(walker.currentNode.nodeValue, parent.dataset.i18n);
  }
  for (const e of document.querySelectorAll('[title],[aria-label],[placeholder]'))
    for (const a of ['title', 'aria-label', 'placeholder']) if (e.hasAttribute(a)) seen(e.getAttribute(a));
  seen(document.title);
  return [...new Set(out)];
}"""


def test_languages(browser):
    for code, cancel, save, pause in (("en", "Cancel", "Save", "Resume"), ("zh", "取消", "保存", "继续")):
        page = select_page(browser, "rect")
        page.evaluate("c => I18n.set(c)", code)
        drag(page, (100, 100), (600, 500))
        left = page.evaluate(FRENCH_LEFT)
        check(f"{code} : choix de zone sans français", not left, left)
        check(f"{code} : bouton Annuler de la sélection", page.inner_text("#cancel").startswith(cancel),
              page.inner_text("#cancel"))
        shot(page, f"langue-select-{code}.png")
        close(page, f"langue {code} sélection")

        page = open_page(browser, "bar/bar.html", {"bar": {"state": BAR_STATE, "orientation": "h"}}, 900, 900, 1.5)
        wait(page, "window.calls.some((c) => c[0] === 'barLayout')")
        page.evaluate("s => sendState(s)", {**BAR_STATE, "paused": True})
        page.evaluate("c => I18n.set(c)", code)
        page.click("#draw")
        bar_fit(page, f"{code} pinceau ouvert", f"langue-bar-{code}.png")
        left = page.evaluate(FRENCH_LEFT)
        check(f"{code} : barre sans français", not left, left)
        check(f"{code} : titre du bouton de reprise", page.get_attribute("#pause", "title") == pause,
              page.get_attribute("#pause", "title"))
        close(page, f"langue {code} barre")

        page = editor_page(browser, 900, 500, 900, 600)
        page.evaluate("c => I18n.set(c)", code)
        drag(page, client(page, 80, 300), client(page, 700, 350))
        left = page.evaluate(FRENCH_LEFT)
        check(f"{code} : retouche sans français", not left, left)
        check(f"{code} : bouton Enregistrer", page.inner_text("#save") == save, page.inner_text("#save"))
        fits = page.evaluate("[...document.querySelectorAll('.bar button')].every((b) => { const r = b.getBoundingClientRect(); return !r.width || (r.left >= 0 && r.right <= innerWidth); })")
        check(f"{code} : barre de la retouche entière", fits)
        shot(page, f"langue-editor-{code}.png")
        close(page, f"langue {code} retouche")


with sync_playwright() as p:
    browser = p.chromium.launch(args=["--disable-audio-output", "--mute-audio"])
    for test in (test_select, test_overlay, test_bar, test_editor, test_wheel, test_long_history, test_eraser_ctrl_overlay,
                 test_eraser_ctrl_edges,
                 test_eraser_ctrl_inputs, test_eraser_ctrl_editor, test_eraser_ctrl_speed, test_themes, test_languages):
        test(browser)
    browser.close()

print(f"{count - len(failures)}/{count} vérifications réussies")
sys.exit(1 if failures else 0)
