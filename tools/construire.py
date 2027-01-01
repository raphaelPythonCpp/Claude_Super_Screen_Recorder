#!/usr/bin/env python3
"""Construit dist/SuperScreenRecorder-Windows/ (version portable, Windows x64).

    python3 tools/construire.py      (Windows : python tools\\construire.py)

Si Electron et ffmpeg sont déjà en place, seul app/ est recopié (sans réseau).
Sinon, ils sont téléchargés depuis les sources officielles et vérifiés par SHA-256.

    --complet        tout reconstruire
    --paquets        produire aussi dans dist/ les deux fichiers à télécharger : le zip portable et
                     l'installateur (demande NSIS 3 : https://nsis.sourceforge.io)
    --makensis PROG  programme de NSIS, s'il n'est pas dans le PATH
    --cache DOSSIER  où garder les téléchargements (par défaut : dossier de cache de l'utilisateur)

Aucun fichier téléchargé n'est exécuté.
"""
import argparse
import hashlib
import http.client
import json
import mmap
import os
import shutil
import struct
import subprocess
import sys
import tempfile
import urllib.request
import zipfile
from pathlib import Path

PROJET = Path(__file__).resolve().parents[1]
APP = PROJET / "app"
SORTIE = PROJET / "dist" / "SuperScreenRecorder-Windows"
RESSOURCES = SORTIE / "resources"
EXE = SORTIE / "Super Screen Recorder.exe"
FFMPEG_EXE = RESSOURCES / "ffmpeg.exe"
TEMOIN = SORTIE / "construction.json"  # écrit en dernier : construction complète

VERSION_ELECTRON = "45.8.2"
# SHA-256 publié dans SHASUMS256.txt de la même release GitHub.
ELECTRON = {
    "fichier": f"electron-v{VERSION_ELECTRON}-win32-x64.zip",
    "url": "https://github.com/electron/electron/releases/download/"
           f"v{VERSION_ELECTRON}/electron-v{VERSION_ELECTRON}-win32-x64.zip",
    "sha256": "995589212d0daceb6e37e828dcc565765c343aba9bf2b7acbc4f912c8b1be3b3",
}
# Distribution gyan.dev (liée depuis ffmpeg.org/download.html), GPL v3, avec libx264.
# SHA-256 publié sur gyan.dev (fichier .sha256) et sur la release GitHub GyanD/codexffmpeg.
VERSION_FFMPEG = "9.1"
FFMPEG = {
    "fichier": f"ffmpeg-{VERSION_FFMPEG}-essentials_build.zip",
    "url": "https://github.com/GyanD/codexffmpeg/releases/download/"
           f"{VERSION_FFMPEG}/ffmpeg-{VERSION_FFMPEG}-essentials_build.zip",
    "sha256": "b9bbbb3acece000cbeec994f856649354e52c773807841e78908374b24d658fd",
}
ICONE = PROJET / "tools" / "icone.ico"  # dessins : icone.svg, icone_petite.svg (16 à 32 px)
# Langues de l'application (français, anglais, chinois simplifié) ; en-US est la langue de repli de Chromium et, sans
# zh-TW, un Windows de Taïwan, Hong Kong ou Macao passerait en anglais au lieu du chinois.
LANGUES = {"fr.pak", "en-GB.pak", "en-US.pak", "zh-CN.pak", "zh-TW.pak"}
IGNORES = shutil.ignore_patterns("__pycache__", ".DS_Store", "Thumbs.db", "desktop.ini")

LICENCES = f"""Composants inclus
=================

Electron {VERSION_ELECTRON} (licence MIT) : voir LICENSE et LICENSES.chromium.html.
https://github.com/electron/electron

FFmpeg {VERSION_FFMPEG}, version "essentials" de gyan.dev (licence GNU GPL v3) : resources\\ffmpeg.exe,
programme séparé appelé par l'application.
Texte de la licence : resources\\ffmpeg-LICENSE.txt
Détail de la version et code source : resources\\ffmpeg-README.txt
https://ffmpeg.org  -  https://www.gyan.dev/ffmpeg/builds/
"""


def arret(message):
    sys.exit("ERREUR : " + message)


def cache_par_defaut():
    if os.name == "nt":
        base = os.environ.get("LOCALAPPDATA") or Path.home() / "AppData" / "Local"
    else:
        base = os.environ.get("XDG_CACHE_HOME") or Path.home() / ".cache"
    return Path(base) / "super-screen-recorder"


def sha256(chemin):
    h = hashlib.sha256()
    with open(chemin, "rb") as f:
        for bloc in iter(lambda: f.read(1 << 20), b""):
            h.update(bloc)
    return h.hexdigest()


def obtenir(source, cache):
    """Rend le fichier du cache, téléchargé si besoin, après vérification de sa somme."""
    chemin = cache / source["fichier"]
    if chemin.is_file():
        if sha256(chemin) == source["sha256"]:
            print(f"  {chemin.name} : déjà en cache, somme vérifiée")
            return chemin
        chemin.unlink()
    cache.mkdir(parents=True, exist_ok=True)
    partiel = chemin.with_name(chemin.name + ".part")
    print(f"  Téléchargement de {source['url']}", flush=True)
    try:
        with urllib.request.urlopen(source["url"], timeout=60) as rep, open(partiel, "wb") as f:
            shutil.copyfileobj(rep, f, 1 << 20)
        obtenu = sha256(partiel)
        if obtenu != source["sha256"]:
            arret(f"somme SHA-256 incorrecte pour {chemin.name}\n"
                  f"  attendue : {source['sha256']}\n  obtenue  : {obtenu}")
        partiel.replace(chemin)
    except (OSError, http.client.HTTPException) as e:
        arret(f"téléchargement impossible : {e}")
    finally:
        partiel.unlink(missing_ok=True)
    print(f"  {chemin.name} : somme SHA-256 vérifiée")
    return chemin


def verifier_pe_x64(chemin):
    with open(chemin, "rb") as f:
        entete = f.read(64)
        if len(entete) < 64 or entete[:2] != b"MZ":
            arret(f"{chemin.name} n'est pas un exécutable Windows")
        f.seek(struct.unpack_from("<I", entete, 60)[0])
        pe = f.read(26)
    if (len(pe) < 26 or pe[:4] != b"PE\0\0" or struct.unpack_from("<H", pe, 4)[0] != 0x8664
            or struct.unpack_from("<H", pe, 24)[0] != 0x20B):
        arret(f"{chemin.name} n'est pas un exécutable PE x64")


def poser_icone(exe):
    """Remplace les images de l'icône d'Electron par les nôtres, sur place (aucune autre partie ne bouge).

    Chaque image prend la place de celle de même largeur ; elle doit y tenir, le reste est mis à zéro.
    """
    ico = ICONE.read_bytes()
    images = {}
    for i in range(struct.unpack_from("<H", ico, 4)[0]):
        largeur, taille, debut = struct.unpack_from("<B7xII", ico, 6 + 16 * i)
        images[largeur or 256] = ico[debut:debut + taille]

    with open(exe, "r+b") as f, mmap.mmap(f.fileno(), 0) as m:
        pe = struct.unpack_from("<I", m, 60)[0]
        nb, taille_opt = struct.unpack_from("<H", m, pe + 6)[0], struct.unpack_from("<H", m, pe + 20)[0]
        opt = pe + 24
        sections = [struct.unpack_from("<IIII", m, opt + taille_opt + 40 * i + 8) for i in range(nb)]

        def position(rva):
            for virtuelle, adresse, brute, debut in sections:
                if adresse <= rva < adresse + max(virtuelle, brute):
                    return debut + rva - adresse
            arret(f"{exe.name} : ressources illisibles")

        racine = position(struct.unpack_from("<I", m, opt + 128)[0])  # répertoire des ressources (PE32+)

        def entrees(table):
            nommees, numerotees = struct.unpack_from("<HH", m, table + 12)
            for i in range(nommees + numerotees):
                ident, fils = struct.unpack_from("<II", m, table + 16 + 8 * i)
                yield ident, racine + (fils & 0x7FFFFFFF)

        def donnees(noeud, niveaux):  # (place, taille) des données sous un nœud
            for _, fils in entrees(noeud):
                if niveaux > 1:
                    yield from donnees(fils, niveaux - 1)
                else:
                    rva, taille = struct.unpack_from("<II", m, fils)
                    yield position(rva), taille

        types = dict(entrees(racine))
        if 3 not in types or 14 not in types:  # RT_ICON, RT_GROUP_ICON
            arret(f"{exe.name} n'a pas d'icône à remplacer")
        icones = {ident: next(donnees(noeud, 1)) for ident, noeud in entrees(types[3])}
        posees = 0
        for groupe, taille_groupe in donnees(types[14], 2):
            for i in range(struct.unpack_from("<H", m, groupe + 4)[0]):
                largeur, ident = struct.unpack_from("<B11xH", m, groupe + 6 + 14 * i)
                image = images.get(largeur or 256)
                debut, place = icones[ident]
                if image is None or len(image) > place:
                    arret(f"icône de {largeur or 256} px absente de {ICONE.name} ou trop grosse pour {exe.name}")
                m[debut:debut + place] = image.ljust(place, b"\0")
                posees += 1
    return posees


def supprimer(dossier):
    if dossier.exists():
        try:
            shutil.rmtree(dossier)
        except OSError as e:
            arret(f"impossible de supprimer {dossier} ({e}).\n"
                  "Fermez Super Screen Recorder puis recommencez.")


def deja_construit():
    try:
        t = json.loads(TEMOIN.read_text(encoding="utf-8"))
        return (t["electron"] == ELECTRON["sha256"] and t["ffmpeg"] == FFMPEG["sha256"]
                and t["tailles"] == [EXE.stat().st_size, FFMPEG_EXE.stat().st_size])
    except (OSError, ValueError, KeyError):
        return False


def assembler(cache):
    zip_electron = obtenir(ELECTRON, cache)
    zip_ffmpeg = obtenir(FFMPEG, cache)
    # D'abord le témoin : une suppression interrompue ne doit pas passer pour une construction complète.
    TEMOIN.unlink(missing_ok=True)
    supprimer(SORTIE)
    SORTIE.mkdir(parents=True)

    print("Extraction d'Electron...", flush=True)
    with zipfile.ZipFile(zip_electron) as z:
        z.extractall(SORTIE)
    (SORTIE / "electron.exe").rename(EXE)
    (RESSOURCES / "default_app.asar").unlink(missing_ok=True)

    print("Extraction de ffmpeg...", flush=True)
    racine = f"ffmpeg-{VERSION_FFMPEG}-essentials_build/"
    with zipfile.ZipFile(zip_ffmpeg) as z:
        for membre, cible in (("bin/ffmpeg.exe", FFMPEG_EXE),
                              ("LICENSE", RESSOURCES / "ffmpeg-LICENSE.txt"),
                              ("README.txt", RESSOURCES / "ffmpeg-README.txt")):
            with z.open(racine + membre) as src, open(cible, "wb") as dst:
                shutil.copyfileobj(src, dst, 1 << 20)
    (SORTIE / "LICENCES.txt").write_bytes(LICENCES.replace("\n", "\r\n").encode("utf-8-sig"))

    for exe in (EXE, FFMPEG_EXE):
        verifier_pe_x64(exe)
    # La ligne de configuration de ffmpeg est inscrite dans l'exécutable (l'encodeur AAC est natif).
    with open(FFMPEG_EXE, "rb") as f, mmap.mmap(f.fileno(), 0, access=mmap.ACCESS_READ) as m:
        if m.find(b"--enable-libx264") < 0:
            arret("ce ffmpeg.exe n'a pas libx264")


def elaguer_langues():
    """Retire les autres langues d'Electron (environ 48 Mo)."""
    dossier = SORTIE / "locales"
    manquantes = LANGUES - {p.name for p in dossier.iterdir()}
    if manquantes:
        arret(f"langues absentes d'Electron : {', '.join(sorted(manquantes))}")
    for fichier in dossier.iterdir():
        if fichier.name not in LANGUES:
            fichier.unlink()


def copier_app():
    cible = RESSOURCES / "app"
    supprimer(cible)
    # copyfile : contenu seul, sans les droits ni les dates (la clé est en exFAT).
    fichiers = []
    for dossier, sous, noms in os.walk(APP):
        exclus = IGNORES(dossier, sous + noms)
        sous[:] = [d for d in sous if d not in exclus]
        relatif = Path(dossier).relative_to(APP)
        (cible / relatif).mkdir(parents=True, exist_ok=True)
        for nom in noms:
            if nom not in exclus:
                shutil.copyfile(Path(dossier) / nom, cible / relatif / nom)
                fichiers.append(relatif / nom)
    return fichiers


def paquets(makensis, version):
    """Zip portable et installateur Windows, faits à partir de SORTIE."""
    base = PROJET / "dist" / f"SuperScreenRecorder-{version}"
    fichiers = sorted(p.relative_to(SORTIE) for p in SORTIE.rglob("*") if p.is_file())

    archive = Path(f"{base}-Windows.zip")
    print("Zip portable...", flush=True)
    with zipfile.ZipFile(archive, "w", zipfile.ZIP_DEFLATED, compresslevel=9) as z:
        for f in fichiers:
            z.write(SORTIE / f, (Path(SORTIE.name) / f).as_posix())

    installateur = base.parent / "SuperScreenRecorder-Installateur.exe"  # nom de l'application + « Installateur »
    print("Installateur...", flush=True)
    dossiers = sorted({d for f in fichiers for d in f.parents}, key=lambda d: (len(d.parts), d.as_posix()))

    def nsis(chemin):
        return str(chemin).replace("$", "$$")

    def cible(dossier):
        return "\\".join(["$INSTDIR", *map(nsis, dossier.parts)])

    pose, retrait = [], []
    for dossier in dossiers:
        pose.append(f'SetOutPath "{cible(dossier)}"')
        pose += [f'File "{SORTIE / f}"' for f in fichiers if f.parent == dossier]
    retrait += [f'Delete "{cible(f.parent)}\\{nsis(f.name)}"' for f in fichiers]
    retrait += [f'RMDir "{cible(d)}"' for d in reversed(dossiers) if d.parts]
    liste = "\n".join(["!ifdef INSTALLER", *pose, "!endif", "!ifdef RETIRER", *retrait, "!endif", ""])
    taille = sum((SORTIE / f).stat().st_size for f in fichiers) // 1024

    with tempfile.TemporaryDirectory() as tmp:
        chemin_liste = Path(tmp) / "liste.nsh"
        chemin_liste.write_text(liste, encoding="utf-8-sig")
        commande = [makensis, "-V2", "-INPUTCHARSET", "UTF8", f"-DVERSION={version}",
                    f"-DSORTIE={installateur}", f"-DLISTE={chemin_liste}", f"-DTAILLE_KO={taille}",
                    str(PROJET / "tools" / "installateur.nsi")]
        if subprocess.run(commande).returncode != 0:
            arret("NSIS a échoué")

    for p in (archive, installateur):
        print(f"  {p.name} : {p.stat().st_size / 1e6:.1f} Mo  SHA-256 {sha256(p)}")


def main():
    for flux in (sys.stdout, sys.stderr):
        if hasattr(flux, "reconfigure"):  # absent dans IDLE
            flux.reconfigure(errors="replace")
    analyse = argparse.ArgumentParser(description="Construit la version Windows portable.")
    analyse.add_argument("--complet", action="store_true", help="tout reconstruire")
    analyse.add_argument("--cache", type=Path, default=cache_par_defaut(),
                         help="dossier des téléchargements (défaut : %(default)s)")
    analyse.add_argument("--paquets", action="store_true", help="produire le zip et l'installateur")
    analyse.add_argument("--makensis", default=shutil.which("makensis"), help="programme de NSIS")
    options = analyse.parse_args()
    if options.paquets and not options.makensis:
        arret("makensis (NSIS 3) introuvable : installez NSIS ou indiquez --makensis")

    if not (APP / "package.json").is_file():
        arret(f"{APP / 'package.json'} est absent")

    if options.complet or not deja_construit():
        assembler(options.cache.resolve())
        complet = True
    else:
        print("Electron et ffmpeg déjà en place : copie de app/ seulement.")
        complet = False
    elaguer_langues()

    fichiers = copier_app()
    print(f"Icône : {poser_icone(EXE)} tailles posées dans {EXE.name}")
    if complet:
        TEMOIN.write_text(json.dumps({
            "electron": ELECTRON["sha256"], "ffmpeg": FFMPEG["sha256"],
            "tailles": [EXE.stat().st_size, FFMPEG_EXE.stat().st_size],
        }, indent=2) + "\n", encoding="utf-8")

    total = sum(p.stat().st_size for p in SORTIE.rglob("*") if p.is_file())
    print(f"\n{len(fichiers)} fichier(s) de app/ copiés.")
    for p in (EXE, FFMPEG_EXE):
        print(f"  {p.relative_to(SORTIE).as_posix()} : {p.stat().st_size / 1e6:.1f} Mo")
    print(f"  Total : {total / 1e6:.1f} Mo")
    print(f"Dossier : {SORTIE}")

    paquet = json.loads((APP / "package.json").read_text(encoding="utf-8"))
    principal = paquet.get("main", "index.js")
    if options.paquets:
        paquets(options.makensis, paquet["version"])
    if not (APP / principal).is_file():
        print(f"ATTENTION : app/{principal} n'existe pas encore : l'application ne démarrera pas. "
              "Relancez cette commande quand app/ est terminé.")


if __name__ == "__main__":
    main()
