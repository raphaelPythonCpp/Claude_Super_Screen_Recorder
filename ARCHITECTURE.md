# Architecture

Electron 45.8.2, cible Windows 10 (2004+) / 11 x64. Aucun module npm à l'exécution, aucun framework : HTML, CSS et
JavaScript classiques (scripts simples, pas de modules ES côté fenêtres). `contextIsolation` activé,
`nodeIntegration` désactivé, CSP limitée aux fichiers locaux. Un seul `preload.js` pour toutes les fenêtres.

## Fichiers (dans `app/`)

| Fichiers | Rôle |
|---|---|
| `main.js`, `preload.js`, `src/main/export.js` | fenêtres, IPC, capture, enregistrement sur disque, ffmpeg |
| `src/ui/` (`index.html`, `ui.js`, `style.css`, `recorder.js`, `compose.js`) | fenêtre principale |
| `src/select/` (`select.html`, `select.js`) | choix de la zone à la souris |
| `src/draw/` (`overlay.html/.js`, `toolbar.html/.js`) | pinceau en direct pendant les vidéos |
| `src/editor/` (`editor.html`, `editor.js`) | retouche d'une capture au pinceau |
| `src/common/brush.js` | pinceau partagé (`window.Brush`) |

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
- `showDrawOverlay(region): Promise<void>`, `hideDrawOverlay(): Promise<void>`
- `onDrawClosed(cb())` : le pinceau s'est fermé sans `hideDrawOverlay` (fenêtre fermée seule, écran débranché)
- `showInFolder(path): Promise<void>`

`job` : `{durationMs (hors pauses), crop: {x,y,w,h} normalisé par rapport à la vidéo de l'écran,
maskPng?: Uint8Array (forme libre : blanc = gardé, noir = masqué ; mis à la taille de la zone recadrée),
webcam?: {x,y,w,h normalisés par rapport à la zone recadrée, shape: 'rect'|'circle', mirror: boolean,
offsetMs (départ webcam moins départ écran)}, hasAudio: boolean, speed: number (0.25 à 16),
height: number|null (null = natif ; sinon hauteur de sortie, proportions conservées), fps: 30|60}`.

Sélection (`select.html`, une fenêtre par écran) :
- `getSelectOptions(): Promise<{shape, size?, displayId}>` (`displayId` = écran de cette fenêtre)
- `selectDone(region|null)` (la première réponse ferme toutes les fenêtres ; Échap = `null`)

Pinceau en direct (`overlay.html` transparent sur l'écran choisi, filmé ; `toolbar.html` petite fenêtre non filmée) :
- `getDrawRegion(): Promise<Region>` (overlay : ne dessiner que dans la zone, et en montrer le contour sans le filmer
  n'est pas nécessaire)
- `setBrush(brush)` (toolbar), `onBrush(cb(brush))` (overlay) ; `mode: 'pass'` au départ.
- `drawCommand('undo'|'clear')` (toolbar), `onDrawCommand(cb(cmd))` (overlay)

Éditeur :
- `getEditorImage(): Promise<Uint8Array>`
- `savePng(png): Promise<string|null>` (« Enregistrer sous »), `copyPng(png): Promise<void>`

`src/common/brush.js` : `window.Brush.attach(canvas, getBrush)` rend `{undo(), clear()}` ; dessine au pointeur,
gomme par `destination-out`, coordonnées en pixels du canvas (tient compte de l'échelle d'affichage).

## Fonctionnement

- Vidéo : la fenêtre principale enregistre l'écran (avec le son mélangé par WebAudio) et la webcam avec deux
  `MediaRecorder`, envoie les morceaux au processus principal, puis ffmpeg fait en une passe : recadrage, masque,
  webcam, qualité, vitesse (`setpts`, `atempo` enchaînés : voix naturelle), images par seconde constantes.
- Capture : `compose.js` fait recadrage, masque (transparent en PNG), image de la webcam et qualité, puis ouvre
  l'éditeur.
- Fenêtres principale et barre d'outils : `setContentProtection(true)` (absentes des captures).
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
