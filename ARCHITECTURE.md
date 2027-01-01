# Architecture

Electron 45.8.2, cible Windows 10 (2004+) / 11 x64. Aucun module npm à l'exécution, aucun framework : HTML, CSS et
JavaScript classiques (scripts simples, pas de modules ES côté fenêtres). `contextIsolation` activé,
`nodeIntegration` désactivé, CSP limitée aux fichiers locaux. Un seul `preload.js` pour toutes les fenêtres.

## Fichiers (dans `app/`)

| Fichiers | Rôle |
|---|---|
| `main.js`, `preload.js`, `src/main/export.js`, `recordings.js`, `fit.js` | fenêtres, IPC, capture, enregistrement sur disque, ffmpeg |
| `src/ui/` (`index.html`, `ui.js`, `style.css`, `recorder.js`, `compose.js`) | fenêtre principale |
| `src/select/` (`select.html`, `select.js`) | choix de la zone à la souris |
| `src/draw/` (`overlay.html/.js`, `theme.css`) | calque du pinceau en direct pendant les vidéos |
| `src/bar/` (`bar.html/.js/.css`) | barre d'enregistrement |
| `src/cam/` (`cam.html/.js/.css`) | vignette de la webcam pendant les vidéos |
| `src/editor/` (`editor.html`, `editor.js`) | retouche d'une capture au pinceau |
| `src/common/brush.js` | pinceau partagé (`window.Brush`) |
| `src/common/i18n.js` | langues (`window.I18n` dans les pages, `require` dans `main.js`) |

## Types

- `Display` : `{id: string, label: string, bounds: {x,y,width,height}, scaleFactor: number, primary: boolean}`.
- `Region` : `{displayId: string, shape: 'rect'|'free', bbox: {x,y,w,h}, points?: [[x,y], ...]}`. **Toutes les
  coordonnées sont normalisées (0 à 1) par rapport à l'écran** (indépendant de la mise à l'échelle Windows).
  `points` seulement pour `free` ; `bbox` est alors la boîte englobante.
- `Brush` : `{color: '#rrggbb', width: number (px CSS), mode: 'draw'|'erase'|'pass'}` (`pass` : les clics
  traversent le calque).

## `window.api` (preload)

Fenêtre principale :
- `getDisplays(): Promise<Display[]>`
- `selectRegion({shape, size?: {w,h} en pixels physiques, displayId?}): Promise<Region|null>`
- `screenshot(displayId): Promise<Uint8Array>` : PNG de l'écran à sa résolution physique.
- `openEditor(png: Uint8Array): Promise<void>`
- `prepareCapture({displayId, systemAudio: boolean}): Promise<void>` : le prochain
  `navigator.mediaDevices.getDisplayMedia` rend cet écran (et le son du système en « loopback » si demandé).
- `recStart(): Promise<string>` (identifiant de session)
- `recWrite(id, 'screen'|'webcam', Uint8Array): Promise<void>` (ordre conservé)
- `recExport(id, job): Promise<{path}|null>` : ouvre « Enregistrer sous », encode en MP4 ; `null` si annulé.
  Si annulé, la session est conservée (on peut rappeler `recExport`).
- `recDiscard(id): Promise<void>`
- `onExportProgress(cb(ratio 0..1))`
- `showInFolder(path): Promise<void>`

`job` : `{durationMs (hors pauses), crop: {x,y,w,h} normalisé par rapport à la vidéo de l'écran,
maskPng?: Uint8Array (forme libre : blanc = gardé, noir = masqué ; mis à la taille de la zone recadrée),
webcam?: {x,y,w,h normalisés par rapport à la zone recadrée, shape: 'rect'|'circle', mirror: boolean,
offsetMs (départ webcam moins départ écran)}, hasAudio: boolean, speed: number (0.25 à 16),
height: number|null (null = natif ; sinon hauteur de sortie, proportions conservées), fps: 30|60}`.

Sélection (`select.html`, une fenêtre par écran) :
- `getSelectOptions(): Promise<{shape, size?, displayId}>` (`displayId` = écran de cette fenêtre)
- `selectDone(region|null)` (la première réponse ferme toutes les fenêtres ; Échap = `null`)

Pinceau en direct (`overlay.html` transparent sur l'écran choisi, filmé ; commandé depuis la barre) :
- `getDrawRegion(): Promise<Region>` (overlay : ne dessiner que dans la zone, et en montrer le contour sans le filmer
  n'est pas nécessaire)
- `setBrush(brush)` (barre), `onBrush(cb(brush))` (overlay) ; `mode: 'pass'` au départ.
- `drawCommand('undo'|'clear')` (barre), `onDrawCommand(cb(cmd))` (overlay)
- `onDrawLost(cb())` (barre) : le calque s'est fermé seul ; la barre replie le pinceau.

Éditeur :
- `getEditorImage(): Promise<Uint8Array>`
- `savePng(png): Promise<string|null>` (« Enregistrer sous »), `copyPng(png): Promise<void>`

`src/common/brush.js` : `window.Brush.attach(canvas, getBrush, getOutline?)` rend `{undo(), clear()}` ; dessine au pointeur,
gomme par `destination-out`, coordonnées en pixels du canvas (tient compte de l'échelle d'affichage). Gomme avec
Ctrl (lu dans les événements du pointeur, le calque n'ayant jamais le clavier) : les traits touchés là où on les
voit (ni au-delà de la zone, ni dans un trou déjà gommé) sont retirés en entier, et le geste s'annule d'un coup.

## Fonctionnement

- Vidéo : la fenêtre principale enregistre l'écran (avec le son mélangé par WebAudio ; la piste son existe toujours,
  pour pouvoir activer un son en route) avec un `MediaRecorder`, envoie les morceaux au processus principal, puis
  ffmpeg fait en une passe : recadrage, masque, qualité, vitesse (`setpts`, `atempo` enchaînés : voix naturelle),
  images par seconde constantes. La webcam est filmée à l'écran (vignette) : `export.js` sait encore incruster une
  piste webcam, qui n'est plus produite.
- Capture : `compose.js` fait recadrage, masque (transparent en PNG), image de la webcam et qualité, puis ouvre
  l'éditeur.
- Fenêtre principale et barre : `setContentProtection(true)` (absentes des captures).
- ffmpeg : `resources/ffmpeg.exe` dans la version construite, sinon variable `FFMPEG`, sinon `ffmpeg` du système.

## Thème (ajout du 29/12/2026)

`window.api.setTheme('system'|'light'|'dark'): Promise<void>` : le processus principal règle `nativeTheme.themeSource` ;
toutes les fenêtres suivent alors par `@media (prefers-color-scheme: dark)` en CSS (aucun autre mécanisme). La fenêtre
principale propose « Auto / Clair / Sombre », mémorise le choix et appelle `setTheme` au démarrage.

## Précisions du processus principal (29/12/2026)

Écarts et compléments par rapport à ce qui précède ; l'interface des fenêtres est inchangée.

- Fichiers en plus : `src/main/recordings.js` (sessions et morceaux sur disque) ; tests : `tests/test_export.mjs`
  (ffmpeg), `tests/test_main.js` et `tests/test_main_app.js` (Electron sans écran, banc commun
  `test_main_harness.js`). Lancement : voir l'en-tête de chaque fichier.
- `recExport` : après un export réussi, la session est supprimée (un `recDiscard` ensuite est sans effet). Après un
  échec ou une annulation, elle est gardée. `recDiscard` pendant un export l'interrompt (`recExport` rend `null`).
  Webcam ou son demandés mais vides : la vidéo est exportée sans, et le processus principal l'affiche.
- Sortie limitée aux tailles H.264 (8192 px de côté, niveau 6.2) : au-delà, réduction en gardant les proportions
  (par exemple un écran 21:9 en « 8K » donne 8192 × 3428).
- Webcam : remplit sa boîte en recadrant (sans déformation) ; `circle` est l'ellipse inscrite dans la boîte.
- `recDiscard` mis à part, les temporaires sont supprimés à la fermeture (avec confirmation si une vidéo n'est pas
  enregistrée) ; ceux laissés par un arrêt brutal, au démarrage suivant s'ils ont plus d'un jour.
- Le thème est aussi mémorisé par le processus principal (`userData/theme`) pour être appliqué avant la première
  fenêtre.
- `selectRegion` avec `displayId` : une seule fenêtre, sur cet écran. La fenêtre principale est masquée pendant le
  choix de la zone.
- Son du système (« loopback ») : Windows seulement.

## Corrections après vérification (29/12/2026)

Compléments à l'interface et au fonctionnement ci-dessus :

- `editorChanged(): Promise<void>` (éditeur) : le dessin a changé. Fermer la retouche demande confirmation tant que la
  capture n'a pas été enregistrée ou copiée depuis le dernier changement. `Brush.attach(...)` : `undo()` et `clear()`
  rendent `true` si le dessin a changé.
- `recExport` : si ffmpeg échoue, le processus principal propose d'enregistrer le fichier brut `.webm` (et celui de la
  webcam), puis rend l'erreur (suivie du chemin s'il a été enregistré). La session est gardée ; une fois le brut
  enregistré, quitter ne demande plus de confirmation.
- Page principale plantée : elle est rechargée (au plus une fois toutes les 10 s) et la vidéo en cours est proposée en
  fichier brut ; elle n'est supprimée que sur demande.
- Renommage du `.partiel` : nouveaux essais sur `EPERM`, `EBUSY`, `EACCES` ; « nom (2).mp4 » seulement si « nom.mp4 »
  existe (sinon c'est le `.partiel` qui est tenu : on insiste sur le nom choisi).
- Son du PC : `getDisplayMedia` sans écho, réduction de bruit ni gain automatique, en stéréo.
- Délais : capture de l'écran 15 s, démarrage de l'enregistreur 10 s (avec message ; contexte audio recréé ensuite).
  `Recorder.start` accepte `onAudioEnded()` (son du PC coupé en cours d'enregistrement).
- Export : recadrage, échelle, couleurs et masque sont appliqués **avant** `fps`/`tpad` (les images répétées pendant un
  écran immobile restent des références ; sinon la mémoire explose avec le ffmpeg 9.1 livré).
- Webcam à l'export : un **second ffmpeg** la prépare (taille, miroir, décalage, cadence constante) et envoie des images
  brutes `yuv420p` au premier par un tube. Ne pas remettre cette préparation dans le filtre principal : quand la webcam
  (ou la webcam et l'écran, mise en veille) reste sans image, la mémoire dépasse 4 Go. S'il échoue, l'export échoue avec
  « ffmpeg a échoué sur la webcam ».
- Webcam et micro muets : même délai de 15 s et message ; une réponse tardive est refermée. Désactiver le périphérique
  oublie la demande. Une capture n'attend pas les sons.
- Retouche : pendant la préparation, l'enregistrement ou la copie, dessin, annulation et effacement sont sans effet
  (`Brush.attach(...).end()` termine le trait en cours).
- Fermeture pendant un export : confirmation même si le fichier brut a déjà été enregistré. Page plantée pendant un
  export qui échoue ou dont la boîte « Enregistrer sous » est annulée : le processus principal propose le fichier brut.
- Zone très fine : côtés d'au moins 16 px à l'export vidéo, sans déformation ; largeur de capture limitée à 8192.

## Barre d'enregistrement (01/01/2027) — remplace la barre du pinceau (`src/draw/toolbar.*`)

Demande : la fenêtre principale se cache au démarrage d'une vidéo ; une barre absente de la vidéo commande
l'enregistrement. Planche `designs/planche_barre.png`, maquette 1 (style de la barre du pinceau, boutons de 34 px).
La page principale reste le cerveau (elle tient l'enregistreur) ; le processus principal relaie.

### Fenêtres (toutes `alwaysOnTop` niveau `screen-saver`, sans cadre)

- `bar` (`src/bar/bar.html/.js/.css`) : une seule fenêtre **opaque**, `setContentProtection(true)`, qui contient la
  barre ET ses extensions (pinceau, cercle chromatique) : tout se déplace ensemble. La page mesure son contenu et
  demande la taille de la fenêtre (`barLayout`). Déplacée par sa poignée (les points) seulement, par
  `bar.js` (`barDrag(dx, dy)` depuis le début du geste, puis `barDrop()`), à la souris ou au doigt. **Pas de
  `-webkit-app-region`** : sous Windows il avalait aussi les clics des boutons.
- `cam` (`src/cam/cam.html/.js/.css`) : vignette de la webcam, fenêtre **transparente et filmée** (sans protection),
  posée dans la zone enregistrée. La vidéo la montre telle qu'on la voit : plus de piste webcam séparée en mode vidéo.
- `overlay` : calque du pinceau, inchangé (filmé).

### La barre, dans l'ordre

poignée · **temps + rond rouge = bouton Arrêter** (aucun autre bouton d'arrêt) · pause/reprendre | micro ·
son du PC · webcam · pinceau | photo · recommencer · pivoter · masquer.
Horizontale ou verticale. Extension du pinceau (dessous si horizontale, à côté si verticale) : souris, pinceau,
gomme, couleurs **bleu, rouge, vert, blanc, noir** puis bouton **cercle chromatique**, épaisseur, annuler, tout
effacer. Boutons activables : état visible (micro, son, webcam, pinceau ; barré ou grisé si éteint).
Chaque bouton a un `title` et un `aria-label` en français.

### `window.api` ajouté

Fenêtre principale :
- `barOpen({region, state, cam}): Promise<void>` : masque la fenêtre principale, crée `bar` (et `cam` si
  `state.cam`). `cam` = `{rect: {x,y,w,h} normalisés par rapport à la zone, deviceId, shape: 'rect'|'circle',
  mirror}`.
- `barState(state): Promise<void>` ; `barClose(): Promise<void>` (détruit barre, vignette et calque, réaffiche la
  fenêtre principale).
- `onBarCommand(cb(command))` : `'stop'|'pause'|'mic'|'system'|'cam'|'restart'|'photo'` (`cam` : la page répond par
  `barState` et `camShow(cam|null)`).
- `camShow(cam|null): Promise<void>`, `onCamMoved(cb({x,y,w,h}))` (normalisés par rapport à la zone).
- `confirmRestart(): Promise<boolean>`, `savePhoto(png): Promise<string>` (dossier Images, sans boîte de dialogue).

Barre :
- `getBarState(): Promise<{state, orientation: 'h'|'v'}>` ; `onBarState(cb(state))` ;
  `onBarOrientation(cb('h'|'v'))`.
- `barDrag(dx, dy)` ; `barDrop()` ; `barCommand(command)` ; `barLayout({width, height})` (taille du contenu en px CSS) ; `barRotate()` ; `barHide()`
  (réafficher : Ctrl+Maj+F9).
- `barDraw(on): Promise<void>` crée ou détruit le calque ; `setBrush(brush)` ; `drawCommand('undo'|'clear')`.
- `state` = `{elapsed: ms hors pauses, paused, busy, mic, system, cam: booléens, canHide: booléen,
  notice: '' ou message court à montrer (erreur non bloquante ou « Photo enregistrée »)}`. Envoyé 5 fois par
  seconde et à chaque changement.

Vignette :
- `getCam(): Promise<{deviceId, shape, mirror}>` ; `onCam(cb(même objet))` ; seule la webcam (vidéo) lui est
  accordée.
- Zone libre : la vignette reste à l'intérieur du tracé (`src/main/fit.js`), sinon le masque de l'export la couperait.
- `onBarCommand` reçoit aussi, du processus principal, `'camLost'` (vignette plantée) et `'barLost'` (barre fermée).
- La piste son reçoit toujours une source muette : sans rien de branché, `MediaRecorder` n'écrit rien.
- `camDrag(dx, dy)` : déplacement en px écran depuis le dernier appel ; `camScale(factor)` : agrandit ou réduit
  autour du centre (molette, ou tirer le coin). Le processus principal la garde dans la zone enregistrée.
  Pas de `-webkit-app-region` (il avalerait la molette), aucun bouton ni contour au survol (il serait filmé).

### Orientation

À la fin d'un déplacement : barre à moins de 80 px d'un bord gauche ou droit → verticale ; d'un bord haut ou bas →
horizontale ; sinon inchangée. Le bouton « pivoter » force l'autre, jusqu'au prochain déplacement vers un bord.
La fenêtre reste entière dans la zone de travail de son écran.

Quand on la lâche (ou qu'on la pivote), le processus principal décide aussi le côté de l'extension : rangée principale
dans la moitié basse (verticale : droite) → extension et message avant elle, et ce bord reste en place quand la fenêtre
change de taille. Page : `onBarFlip(cb(booléen))`, `getBarState()` rend aussi `flip`.

### Pinceau partagé

`Brush.controls(brush, onChange, onLayout)` : pastilles `#colors`, bouton `#wheel-button`, panneau `#wheel` (créé par
`brush.js` : disque des teintes, blanc au centre ; `onLayout()` après ouverture ou fermeture). Plus d'`input
type="color"`. Même chose dans l'éditeur.

## Langues (01/01/2027)

Le code et les pages sont écrits en français. `src/common/i18n.js` contient les traductions (anglais, chinois) et, dans
chaque page, traduit à l'affichage tout texte ou attribut (`title`, `aria-label`, `placeholder`) qui y figure, même écrit
plus tard par un script. `{0}` reprend un morceau du texte, `{#0}` un nombre ; `data-i18n="selection"` distingue deux
sens d'un même mot. Aucun script ne doit décider quoi que ce soit d'après un texte affiché.

La langue vient de `window.api.savedLanguage` (le fichier ci-dessous), sinon de `localStorage` (`ssr.lang`), sinon du système ; les autres fenêtres la suivent par
l'événement `storage`. `window.api.setLanguage(lang)` la donne au processus principal, qui la garde dans
`userData/language` pour ses boîtes de dialogue et les noms de fichiers. Seules les langues `fr`, `en-GB`, `en-US`
(repli de Chromium), `zh-CN` et `zh-TW`
(sans elle, Taïwan et Hong Kong passeraient en anglais) d'Electron sont embarquées (`tools/construire.py`).

L'installateur propose les trois langues (anglais par défaut) et écrit le choix dans `userData/language`, que
`main.js` donne aux pages par un argument du préchargement (`--ssr-lang`).
