# Super Screen Recorder

Captures et vidéos d'écran sous Windows (Windows 10 2004 ou plus récent, 64 bits). Projet réalisé avec l'IA Claude
(Anthropic). **Pas encore essayé sur un vrai PC Windows.**

- Captures et vidéos de l'écran entier, d'un rectangle ou d'une forme dessinée à la souris, de 480p à 8K.
- Son du PC et micro au choix (aucun activé au départ).
- Webcam incrustée : taille, position, forme.
- Vitesse des vidéos réglable avant l'enregistrement, voix naturelle.
- Pinceau pour annoter, gomme, couleur et épaisseur.
- Thème Auto, Clair ou Sombre. Interface en français.

## Construire

Avec Python 3 (télécharge Electron et ffmpeg depuis leurs sources officielles, vérifiées par SHA-256) :

    python tools\construire.py

L'application portable est dans `dist\SuperScreenRecorder-Windows\` : lancer `Super Screen Recorder.exe`. Le
programme n'est pas signé : Windows peut afficher un avertissement au premier lancement.

## Composants

Electron (licence MIT) et FFmpeg, version « essentials » de [gyan.dev](https://www.gyan.dev/ffmpeg/builds/)
(licence GNU GPL v3, programme séparé appelé par l'application).

## Tests

Voir l'en-tête des fichiers de `tests/`.

## En ligne

https://super-screen-recorder.pages.dev (mot de passe visiteur : `superscreenrecorder_visiteur`).
