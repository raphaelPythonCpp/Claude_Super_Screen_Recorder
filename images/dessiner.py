#!/usr/bin/env python3
"""Dessine les images du README : l'icône penchée de chaque côté du titre, la barre d'enregistrement à côté du texte de
présentation, les boutons en forme d'écran de moniteur, et les tableaux en couleurs (large et étroit pour le téléphone,
thème clair et sombre).

Les textes sont ci-dessous : les modifier ici puis relancer `python3 images/dessiner.py`. Le script met aussi à jour le
texte de remplacement (alt) des tableaux dans README.md. Textes des boutons et des tableaux convertis en tracés : même rendu partout.
Nécessite fontTools, Playwright (Chromium) et les polices Roboto et Noto Sans CJK.
"""
import base64
import re
from html import escape
from pathlib import Path

from fontTools.pens.svgPathPen import SVGPathPen
from fontTools.ttLib import TTCollection, TTFont
from playwright.sync_api import sync_playwright

ICI = Path(__file__).resolve().parent
RACINE = ICI.parent
README = RACINE / "README.md"
ROBOTO = "/usr/share/fonts/truetype/roboto/unhinted/RobotoTTF/Roboto-{}.ttf"
NOTO = "/usr/share/fonts/opentype/noto/NotoSansCJK-{}.ttc"

# ---------- textes ----------

LEGENDES = {"fr": "Image : l'application", "en": "Image: the app", "zh": "图片：应用本身"}

# titre et précision de chaque bouton
BOUTONS = {
    "fr": {"site": ("Voir le site", "en ligne"), "installateur": ("Installateur", "Windows · 134 Mo"), "zip": ("Sans installation", "zip · 187 Mo")},
    "en": {"site": ("View the website", "online"), "installateur": ("Installer", "Windows · 134 MB"), "zip": ("No install", "zip · 187 MB")},
    "zh": {"site": ("访问网站", "在线"), "installateur": ("安装程序", "Windows · 134 MB"), "zip": ("免安装版", "zip · 187 MB")},
}
COULEURS = {"site": "#d92b21", "installateur": "#0067c0", "zip": "#34343a"}  # couleur de l'écran de chaque bouton

DOSSIERS = ("app/", "tools/", "tests/", "images/", "ARCHITECTURE.md")

TABLEAUX = {
    "fr": {
        "versions": (("Version", "À télécharger", "Une fois en place", "Raccourcis"), (
            ("Installateur", "134 Mo", "438 Mo", "Bureau, menu Démarrer"), ("Zip", "187 Mo", "438 Mo", "aucun"))),
        "barre": (("Bouton", "Ce qu'il fait"), (
            ("Temps", "arrête la vidéo et l'enregistre"),
            ("Pause", "met en pause, puis reprend"),
            ("Micro", "active ou coupe le micro"),
            ("Son du PC", "active ou coupe le son de l'ordinateur"),
            ("Webcam", "affiche ou cache la webcam"),
            ("Pinceau", "dessine sur l'écran ; gomme : avec Ctrl, le trait entier"),
            ("Photo", "prend une capture pendant la vidéo"),
            ("Recommencer", "reprend la vidéo depuis le début"),
            ("Pivoter", "passe de l'horizontale à la verticale"),
            ("Masquer", "cache la barre ; Ctrl+Maj+F9 la rappelle"),
            ("Points", "on les tire pour déplacer la barre"))),
        "depot": (("Dossier", "Contenu"), tuple(zip(DOSSIERS, (
            "l'application (Electron)",
            "la construction de l'installateur et du zip, l'icône",
            "les essais",
            "les images du README et leur script",
            "le découpage du code")))),
    },
    "en": {
        "versions": (("Version", "Download", "On disk", "Shortcuts"), (
            ("Installer", "134 MB", "438 MB", "Desktop, Start menu"), ("Zip", "187 MB", "438 MB", "none"))),
        "barre": (("Button", "What it does"), (
            ("Time", "stops the video and saves it"),
            ("Pause", "pauses, then resumes"),
            ("Microphone", "turns the microphone on or off"),
            ("PC sound", "turns the computer's sound on or off"),
            ("Webcam", "shows or hides the webcam"),
            ("Brush", "draws on the screen; eraser: with Ctrl, the whole stroke"),
            ("Photo", "takes a screenshot during the video"),
            ("Restart", "starts the video again from the beginning"),
            ("Rotate", "switches between horizontal and vertical"),
            ("Hide", "hides the bar; Ctrl+Shift+F9 brings it back"),
            ("Dots", "drag them to move the bar"))),
        "depot": (("Folder", "Contents"), tuple(zip(DOSSIERS, (
            "the application (Electron)",
            "building the installer and the zip, the icon",
            "the tests",
            "the images of the README and their script",
            "how the code is split up")))),
    },
    "zh": {
        "versions": (("版本", "下载大小", "占用空间", "快捷方式"), (
            ("安装程序", "134 MB", "438 MB", "桌面和开始菜单"), ("Zip", "187 MB", "438 MB", "无"))),
        "barre": (("按钮", "作用"), (
            ("时间", "停止录制并保存视频"),
            ("暂停", "暂停，再按继续"),
            ("麦克风", "打开或关闭麦克风"),
            ("电脑声音", "打开或关闭电脑声音"),
            ("摄像头", "显示或隐藏摄像头画面"),
            ("画笔", "在屏幕上绘画；橡皮擦：按住 Ctrl 擦除整条线"),
            ("拍照", "录制时截一张图"),
            ("重新录制", "从头开始重新录制"),
            ("旋转", "在横向和纵向之间切换"),
            ("隐藏", "隐藏工具条；按 Ctrl+Shift+F9 重新显示"),
            ("圆点", "拖动圆点可移动工具条"))),
        "depot": (("文件夹", "内容"), tuple(zip(DOSSIERS, (
            "应用程序（Electron）",
            "安装程序和 zip 的构建脚本、图标",
            "测试",
            "README 中的图片及其生成脚本",
            "代码结构说明")))),
    },
}

# ---------- titre : l'icône penchée, « SUPER » à l'endroit des deux côtés ----------


def titre():
    icone = (RACINE / "tools" / "icone.svg").read_text(encoding="utf-8")
    dedans = icone[icone.index(">") + 1:icone.rindex("</svg>")]
    (ICI / "titre").mkdir(exist_ok=True)
    for nom, angle in (("gauche", -12), ("droite", 12)):
        (ICI / "titre" / f"{nom}.svg").write_text(
            '<svg xmlns="http://www.w3.org/2000/svg" width="116" height="140" viewBox="0 0 116 140">'
            f'<g transform="translate(58 70) rotate({angle}) scale(0.375) translate(-128 -128)">{dedans}</g></svg>\n',
            encoding="utf-8")
    (ICI / "titre" / "vide.svg").write_text('<svg xmlns="http://www.w3.org/2000/svg" width="1" height="1"/>\n', encoding="utf-8")


# ---------- présentation : la barre d'enregistrement verticale, avec le pinceau ouvert ----------

FAUSSE_API = """
(() => {
  let mesure = null;
  window.mesure = () => mesure;
  window.api = {
    getBarState: async () => ({ state: { elapsed: 65432, paused: false, busy: false, mic: true, system: false, cam: false,
      notice: '', canHide: true }, orientation: 'v' }),
    onBarState: () => {}, onBarOrientation: () => {}, onBarFlip: () => {}, onDrawLost: () => {}, onBrush: () => {},
    barCommand: async () => {}, barLayout: async (taille) => { mesure = taille; }, barRotate: async () => {},
    barDrag: async () => {}, barDrop: async () => {}, barHide: async () => {}, barDraw: async () => {},
    setBrush: () => {}, drawCommand: () => {},
  };
})();
"""


def presentation():
    with sync_playwright() as pw:
        navigateur = pw.chromium.launch()
        page = navigateur.new_page(viewport={"width": 700, "height": 900}, device_scale_factor=2)
        page.add_init_script(FAUSSE_API)
        page.goto((RACINE / "app" / "src" / "bar" / "bar.html").as_uri())
        page.wait_for_timeout(500)
        page.click("#draw")
        page.wait_for_timeout(500)
        page.set_viewport_size(page.evaluate("mesure()"))
        page.mouse.move(0, 0)
        page.evaluate("document.activeElement.blur()")
        page.wait_for_timeout(500)
        barre = base64.b64encode(page.screenshot(omit_background=True)).decode()
        taille = page.viewport_size
        vue = navigateur.new_page(viewport={"width": 400, "height": 900}, device_scale_factor=2)
        for langue, legende in LEGENDES.items():
            vue.set_content(
                f'<body style="margin:0;background:transparent"><div id="image" style="display:inline-block;text-align:center;'
                f'padding:0 14px 0 0;font:12px Roboto,\'Noto Sans CJK SC\',sans-serif;color:#8a8f98">'
                f'<img src="data:image/png;base64,{barre}" style="height:300px;display:block;margin:0 auto 6px">'
                f'<div style="white-space:nowrap">{escape(legende)}</div></div>')
            vue.wait_for_timeout(200)
            vue.locator("#image").screenshot(path=str(ICI / f"presentation-{langue}.png"), omit_background=True)
        navigateur.close()


# ---------- tableaux et boutons ----------

# fond, encre, bord, ombre : le noir de l'icône, le rouge du bouton d'enregistrement, le bleu de l'application
TUILES = (("#19191b", "#fff", "#5a5a62", "#000"), ("#d92b21", "#fff", "#ff7a70", "#8f0f09"),
          ("#0067c0", "#fff", "#5db0f5", "#003f77"))
GRIS = "#8a8f98"
THEMES = (("", "#1f2328"), ("-sombre", "#f0f6fc"))  # couleurs du texte de GitHub

_polices = {}


def police(texte, gras):
    chinois = any("\u3000" <= c <= "\u9fff" or "\uff00" <= c <= "\uffef" for c in texte)
    cle = (chinois, gras)
    if cle not in _polices:
        if chinois:
            f = next(f for f in TTCollection(NOTO.format("Bold" if gras else "Regular")).fonts
                     if f["name"].getDebugName(1).startswith("Noto Sans CJK SC"))
        else:
            f = TTFont(ROBOTO.format("Bold" if gras else "Medium"))
        _polices[cle] = (f.getGlyphSet(), f.getBestCmap(), f["head"].unitsPerEm)
    return (*_polices[cle], ("c" if chinois else "r") + ("g" if gras else "n"))


class Dessin:
    def __init__(self):
        self.defs, self.corps = {}, []

    def largeur(self, texte, taille, gras=False):
        glyphes, cmap, upem, _ = police(texte, gras)
        return sum(glyphes[cmap[ord(c)]].width for c in texte) * taille / upem

    def texte(self, texte, x, y, taille, encre, gras=False, centre=False):
        glyphes, cmap, upem, famille = police(texte, gras)
        if centre:
            x -= self.largeur(texte, taille, gras) / 2
        avance, usages = 0, []
        for c in texte:
            nom = cmap[ord(c)]
            stylo = SVGPathPen(glyphes)
            glyphes[nom].draw(stylo)
            if stylo.getCommands():
                ident = f"{famille}{ord(c):x}"
                self.defs[ident] = f'<path id="{ident}" d="{stylo.getCommands()}"/>'
                usages.append(f'<use href="#{ident}" x="{avance}"/>')
            avance += glyphes[nom].width
        k = taille / upem
        self.corps.append(f'<g fill="{encre}" transform="translate({x:.2f} {y:.2f}) scale({k:.5f} {-k:.5f})">{"".join(usages)}</g>')

    def couper(self, texte, taille, place):
        """Découpe en lignes : par mots, ou caractère par caractère en chinois (sans ponctuation en début de ligne)."""
        cjk = "\u3000-\u303f\u4e00-\u9fff\uff00-\uffef"
        lignes = [""]
        for m in re.findall(rf"[{cjk}]|[^\s{cjk}]+|\s+", texte):
            if lignes[-1] and m[0] not in "，。、；：？！）" and self.largeur((lignes[-1] + m).rstrip(), taille) > place:
                lignes.append("")
            if lignes[-1] or not m.isspace():
                lignes[-1] += m
        return [ligne.rstrip() for ligne in lignes]

    def rect(self, x, y, w, h, r, fond, opacite=1, plus=""):
        self.corps.append(f'<rect x="{x:.1f}" y="{y:.1f}" width="{w:.1f}" height="{h:.1f}" rx="{r}" fill="{fond}" fill-opacity="{opacite}"{plus}/>')

    def tuile(self, x, y, w, h, rang, nom, taille):
        fond, encre, bord, ombre = TUILES[rang % 3]
        self.rect(x, y + 3, w, h, 8, ombre)
        self.rect(x + 1.2, y + .2, w - 2.4, h - 2.4, 7, fond, 1, f' stroke="{bord}" stroke-width="2"')
        self.texte(nom, x + w / 2, y + (h - 2) / 2 + taille * .36, taille, encre, gras=True, centre=True)

    def svg(self, largeur, hauteur, alt):
        return (f'<svg xmlns="http://www.w3.org/2000/svg" width="{largeur}" height="{hauteur:.0f}" viewBox="0 0 {largeur} {hauteur:.0f}" '
                f'role="img" aria-label="{escape(alt)}"><defs>{"".join(self.defs.values())}</defs>{"".join(self.corps)}</svg>\n')


def deux_colonnes(d, entete, lignes, encre, W, c1, taille, alt):
    """Nom sur une tuile, texte à droite."""
    d.texte(entete[0], 14, 24, taille, encre, gras=True)
    d.texte(entete[1], c1, 24, taille, encre, gras=True)
    y = 40
    for rang, (nom, texte) in enumerate(lignes):
        morceaux = d.couper(texte, taille, W - c1 - 10)
        h = max(48, 24 + len(morceaux) * taille * 1.35)
        d.rect(0, y, W, h, 12, GRIS, .12)
        d.tuile(8, y + h / 2 - 18, c1 - 22, 34, rang, nom, taille)
        debut = y + h / 2 - (len(morceaux) - 1) * taille * .675 + taille * .36
        for i, morceau in enumerate(morceaux):
            d.texte(morceau, c1, debut + i * taille * 1.35, taille, encre)
        y += h + 6
    return d.svg(W, y - 3, alt)


def colonnes(d, entete, lignes, encre, alt):
    """Large : une tuile par version, puis une colonne par titre."""
    W, bords = 720, (0, 190, 330, 490, 720)
    milieux = [(a + b) / 2 for a, b in zip(bords, bords[1:])]
    for i, titre_ in enumerate(entete):
        d.texte(titre_, milieux[i], 24, 16, encre, gras=True, centre=True)
    y = 40
    for rang, ligne in enumerate(lignes):
        d.rect(0, y, W, 48, 12, GRIS, .12)
        d.tuile(10, y + 6, 170, 34, rang * 2, ligne[0], 16)
        for i, valeur in enumerate(ligne[1:], 1):
            d.texte(valeur, milieux[i], y + 30, 16, encre, centre=True)
        y += 54
    return d.svg(W, y - 3, alt)


def cartes(d, entete, lignes, encre, alt):
    """Étroit : la tuile, puis chaque valeur sur sa ligne."""
    y = 2
    for rang, ligne in enumerate(lignes):
        h = 58 + 24 * (len(entete) - 1)
        d.rect(0, y, 360, h, 12, GRIS, .12)
        d.tuile(10, y + 10, 150, 32, rang * 2, ligne[0], 15)
        for i, (titre_, valeur) in enumerate(zip(entete[1:], ligne[1:])):
            d.texte(titre_, 14, y + 68 + i * 24, 15, encre, gras=True)
            d.texte(valeur, 165, y + 68 + i * 24, 15, encre)
        y += h + 6
    return d.svg(360, y - 3, alt)


def figure(nom, cx, cy):
    """Le globe pour le site, la flèche de téléchargement pour les deux fichiers."""
    if nom == "site":
        return (f'<g fill="none" stroke="#fff" stroke-width="2.5"><circle cx="{cx}" cy="{cy}" r="13"/>'
                f'<ellipse cx="{cx}" cy="{cy}" rx="6" ry="13"/><path d="M{cx - 13} {cy}h26"/></g>')
    return (f'<path d="M{cx} {cy - 13}v18M{cx - 9} {cy - 4}l9 9 9-9M{cx - 11} {cy + 13}h22" fill="none" stroke="#fff" '
            'stroke-width="3.2" stroke-linecap="round" stroke-linejoin="round"/>')


def boutons():
    """Un écran de moniteur par bouton, à voyant rouge, la largeur ajustée au texte (dessin 2D, choisi sur planche)."""
    (ICI / "boutons").mkdir(exist_ok=True)
    for langue, tous in BOUTONS.items():
        for nom, (titre_, precision) in tous.items():
            d = Dessin()
            largeur = round(82 + max(d.largeur(titre_, 18, gras=True), d.largeur(precision, 12.5)))
            milieu = largeur / 2
            d.rect(.5, .5, largeur - 1, 65, 11, "#19191b", 1, ' stroke="#6b6b73"')
            d.rect(5, 5, largeur - 10, 51, 6, COULEURS[nom])
            d.corps.append(f'<circle cx="{milieu}" cy="61" r="2.2" fill="#d92b21"/><path d="M{milieu - 8} 66h16l3 5h-22z" fill="#6b6b73"/>')
            d.rect(milieu - 28, 70, 56, 3, 1.5, "#6b6b73")
            d.corps.append(figure(nom, 35, 30))
            d.texte(titre_, 62, 27, 18, "#fff", gras=True)
            d.texte(precision, 62, 46, 12.5, "#fff")
            (ICI / "boutons" / f"{nom}-{langue}.svg").write_text(d.svg(largeur, 73, f"{titre_}, {precision}"), encoding="utf-8")


def texte_alt(entete, lignes):
    return " | ".join(entete) + ". " + " ".join((" : " if len(ligne) == 2 else " | ").join(ligne) + "." for ligne in lignes)


def tableaux():
    readme = README.read_text(encoding="utf-8")
    dossier = ICI / "tableaux"
    dossier.mkdir(exist_ok=True)
    for langue, tous in TABLEAUX.items():
        for nom, (entete, lignes) in tous.items():
            alt = texte_alt(entete, lignes)
            for suffixe, encre in THEMES:
                large, etroit = Dessin(), Dessin()
                if nom == "versions":
                    a, b = colonnes(large, entete, lignes, encre, alt), cartes(etroit, entete, lignes, encre, alt)
                else:
                    c1 = 190 if nom == "depot" else 170
                    a = deux_colonnes(large, entete, lignes, encre, 720, c1, 16, alt)
                    b = deux_colonnes(etroit, entete, lignes, encre, 360, 158 if nom == "depot" else 124, 14, alt)
                (dossier / f"{nom}-{langue}{suffixe}.svg").write_text(a, encoding="utf-8")
                (dossier / f"{nom}-{langue}-etroit{suffixe}.svg").write_text(b, encoding="utf-8")
            readme = re.sub(rf'(<img src="images/tableaux/{nom}-{langue}\.svg" alt=")[^"]*(")', lambda m: m[1] + escape(alt) + m[2], readme)
    README.write_text(readme, encoding="utf-8")


if __name__ == "__main__":
    titre()
    presentation()
    boutons()
    tableaux()
    fichiers = [f for motif in ("titre/*.svg", "presentation-*.png", "boutons/*.svg", "tableaux/*.svg") for f in ICI.glob(motif)]
    print(f"{len(fichiers)} images, {sum(f.stat().st_size for f in fichiers) / 1000:.0f} Ko au total")
