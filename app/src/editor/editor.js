'use strict';
// L'image reste intacte ; les dessins sont sur un calque à sa résolution, réunis à l'export.
(async () => {
  const $ = (id) => document.getElementById(id);
  const image = $('image');
  const canvas = $('canvas');
  const status = $('status');
  const brush = window.Brush.defaults();
  // Pendant qu'une image se prépare ou s'enregistre, le dessin est bloqué : un trait ajouté alors n'y serait pas,
  // et serait perdu à la fermeture sans qu'on le demande.
  let busy = true;
  const painter = window.Brush.attach(canvas, () => (busy ? { ...brush, mode: 'pass' } : brush));
  window.Brush.controls(brush, () => {});
  // tout changement du dessin rend la capture « non gardée » (confirmation à la fermeture)
  const changed = () => { window.api.editorChanged(); };
  canvas.addEventListener('pointerdown', (e) => { if (!busy && e.button === 0) changed(); });
  const undo = () => { if (!busy && painter.undo()) changed(); };
  $('undo').addEventListener('click', undo);
  $('clear').addEventListener('click', () => { if (!busy && painter.clear()) changed(); });

  function setBusy(value) {
    busy = value;
    if (value) painter.end(); // trait en cours
    $('copy').disabled = $('save').disabled = value;
  }

  async function compose() {
    const out = new OffscreenCanvas(canvas.width, canvas.height);
    const ctx = out.getContext('2d');
    ctx.drawImage(image, 0, 0);
    ctx.drawImage(canvas, 0, 0);
    const blob = await out.convertToBlob({ type: 'image/png' });
    return new Uint8Array(await blob.arrayBuffer());
  }

  async function output(send) {
    if (busy) return;
    setBusy(true);
    status.textContent = 'Préparation…';
    try {
      status.textContent = await send(await compose());
    } catch (error) {
      status.textContent = 'Échec : ' + error.message;
    }
    setBusy(false);
  }
  const copy = () => output(async (png) => {
    await window.api.copyPng(png);
    return 'Copié dans le presse-papiers';
  });
  const save = () => output(async (png) => {
    const path = await window.api.savePng(png);
    return path ? 'Enregistré : ' + path : '';
  });
  $('copy').addEventListener('click', copy);
  $('save').addEventListener('click', save);

  // un clic ailleurs abandonne le texte sélectionné (le pinceau et les boutons le gardaient)
  window.addEventListener('pointerdown', (e) => {
    if (e.target !== status) getSelection().removeAllRanges();
  }, true);

  window.addEventListener('keydown', (e) => {
    if (!(e.ctrlKey || e.metaKey)) return;
    const action = { z: undo, s: save, c: copy }[e.key.toLowerCase()];
    // Ctrl+C sur du texte sélectionné (le chemin enregistré) reste une copie de texte
    if (!action || (action === copy && String(getSelection()))) return;
    e.preventDefault();
    action();
  });

  // Image entière visible, au plus un pixel d'image par pixel d'écran.
  function fit() {
    if (!canvas.width || !image.naturalWidth) return;
    const area = $('area');
    const style = getComputedStyle(area);
    const width = area.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
    const height = area.clientHeight - parseFloat(style.paddingTop) - parseFloat(style.paddingBottom);
    const scale = Math.max(0, Math.min(1 / devicePixelRatio, width / image.naturalWidth, height / image.naturalHeight));
    $('stage').style.width = image.naturalWidth * scale + 'px';
    $('stage').style.height = image.naturalHeight * scale + 'px';
  }

  try {
    const bytes = await window.api.getEditorImage();
    image.src = URL.createObjectURL(new Blob([bytes], { type: 'image/png' }));
    await image.decode();
    canvas.width = image.naturalWidth;
    canvas.height = image.naturalHeight;
    $('dimensions').textContent = `${canvas.width} × ${canvas.height} px`;
    fit();
    new ResizeObserver(fit).observe($('area'));
    setBusy(false);
  } catch (error) {
    status.textContent = 'Image illisible : ' + error.message;
  }
})();
