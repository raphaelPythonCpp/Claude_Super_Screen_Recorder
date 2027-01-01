'use strict';
// Calque transparent filmé : le canvas couvre seulement la zone enregistrée.
(async () => {
  const canvas = document.getElementById('canvas');
  const brush = { ...window.Brush.defaults(), mode: 'pass' };
  let outline = null; // forme libre, en fractions du canvas
  const painter = window.Brush.attach(canvas, () => brush, () => outline);

  // abonnements avant toute attente, pour ne rien manquer
  window.api.onBrush((next) => {
    Object.assign(brush, next);
    canvas.classList.toggle('active', brush.mode !== 'pass');
  });
  window.api.onDrawCommand((cmd) => {
    if (cmd === 'undo') painter.undo();
    else if (cmd === 'clear') painter.clear();
  });

  const { bbox, shape, points } = await window.api.getDrawRegion();
  const percent = (v) => v * 100 + '%';
  Object.assign(canvas.style, {
    left: percent(bbox.x), top: percent(bbox.y), width: percent(bbox.w), height: percent(bbox.h),
  });
  if (shape === 'free' && points) {
    // clip-path limite à la fois l'affichage et la souris à la forme
    outline = points.map(([x, y]) => [(x - bbox.x) / bbox.w, (y - bbox.y) / bbox.h]);
    canvas.style.clipPath = `polygon(${outline.map(([x, y]) => `${percent(x)} ${percent(y)}`).join(', ')})`;
  }

  // La taille du dessin ne change plus après le premier trait (redimensionner l'effacerait).
  let used = false;
  function fit() {
    if (used) return;
    const rect = canvas.getBoundingClientRect();
    canvas.width = Math.round(rect.width * devicePixelRatio);
    canvas.height = Math.round(rect.height * devicePixelRatio);
  }
  fit();
  window.addEventListener('resize', fit);
  canvas.addEventListener('pointerdown', () => { if (brush.mode !== 'pass') used = true; });
})();
