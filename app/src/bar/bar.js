'use strict';
// Barre d'enregistrement (voir ARCHITECTURE.md) : la page principale enregistre, la barre lui envoie des
// commandes et affiche son état. La fenêtre a toujours la taille du contenu (barLayout).
(() => {
  const $ = (id) => document.getElementById(id);
  const api = window.api;
  const body = document.body;
  const panel = $('panel');
  const drawButton = $('draw');
  const commands = [...document.querySelectorAll('[data-command]')];
  const brush = { ...window.Brush.defaults(), mode: 'pass' };

  let size = '';
  let drawOn = false;
  let stateNotice = '';
  let drawError = '';

  const report = (error) => console.error(error.message);
  const call = (promise) => Promise.resolve(promise).catch(report);

  function layout() {
    const box = panel.getBoundingClientRect();
    const width = Math.ceil(box.width);
    const height = Math.ceil(box.height);
    if (size === `${width}x${height}`) return;
    size = `${width}x${height}`;
    call(api.barLayout({ width, height }));
  }

  const controls = window.Brush.controls(brush, (b) => call(api.setBrush({ ...b })), () => layout());

  function formatTime(ms) {
    const s = Math.floor(ms / 1000);
    const two = (n) => String(n).padStart(2, '0');
    return `${s >= 3600 ? `${Math.floor(s / 3600)}:` : ''}${two(Math.floor(s / 60) % 60)}:${two(s % 60)}`;
  }

  // Comparer au texte écrit, pas au texte affiché, qui peut être traduit.
  function setText(element, text) {
    if (element.dataset.source === text) return;
    element.dataset.source = text;
    element.textContent = text;
  }

  function showNotice() {
    const text = stateNotice || drawError;
    setText($('notice'), text);
    $('notice').hidden = !text;
  }

  const titles = {
    mic: ['Activer le micro', 'Couper le micro'],
    system: ['Activer le son du PC', 'Couper le son du PC'],
    cam: ['Allumer la webcam', 'Éteindre la webcam'],
  };

  function show(state) {
    setText($('time'), formatTime(state.elapsed));
    $('stop').classList.toggle('long', state.elapsed >= 3600000);
    body.classList.toggle('paused', state.paused);
    const pause = state.paused ? 'Reprendre' : 'Pause';
    $('pause').title = pause;
    $('pause').setAttribute('aria-label', pause);
    for (const [key, [off, on]] of Object.entries(titles)) {
      $(key).setAttribute('aria-pressed', Boolean(state[key]));
      $(key).title = state[key] ? on : off;
    }
    for (const button of commands) button.disabled = Boolean(state.busy);
    $('hide').disabled = !state.canHide;
    $('hide').title = state.canHide ? 'Masquer la barre (Ctrl+Maj+F9 pour la réafficher)'
      : 'Masquer indisponible (Ctrl+Maj+F9 ne pourrait pas la réafficher)';
    stateNotice = state.notice || '';
    showNotice();
  }

  function orient(orientation) {
    body.dataset.orientation = orientation;
    size = ''; // toujours redonner la taille après un changement de sens
    layout();
  }

  // Barre en bas (verticale : à droite) : l'extension et le message se placent avant la rangée principale.
  const side = (flip) => { body.dataset.flip = Boolean(flip); };

  // Le calque n'existe que pinceau déplié.
  async function setDraw(on) {
    drawOn = on;
    drawError = '';
    drawButton.setAttribute('aria-pressed', on);
    if (!on && !$('wheel').hidden) $('wheel-button').click(); // referme le cercle chromatique
    $('brush').hidden = !on;
    showNotice();
    if (on) controls.set({ mode: 'draw' });
    layout();
    try {
      await api.barDraw(on);
      if (on && drawOn) controls.set({}); // le calque vient d'être créé : lui donner le pinceau
    } catch (error) {
      report(error);
      if (!on || !drawOn) return;
      await setDraw(false);
      drawError = error.message;
      showNotice();
      layout();
      setTimeout(() => { drawError = ''; showNotice(); }, 6000);
    }
  }

  // Déplacement à la souris ou au doigt, par la poignée seulement (les points). Les positions sont prises sur
  // l'écran : la fenêtre bouge sous le pointeur.
  const grip = document.querySelector('.grip');
  let grab = null;
  grip.addEventListener('pointerdown', (e) => {
    if (e.button !== 0 || !e.isPrimary) return; // un second doigt ne reprend pas le geste
    e.preventDefault();
    grab = { id: e.pointerId, x: e.screenX, y: e.screenY, moved: false };
    grip.setPointerCapture(e.pointerId);
  });
  grip.addEventListener('pointermove', (e) => {
    if (grab?.id !== e.pointerId) return;
    const dx = Math.round(e.screenX - grab.x);
    const dy = Math.round(e.screenY - grab.y);
    if (!grab.moved && !dx && !dy) return;
    grab.moved = true;
    call(api.barDrag(dx, dy));
  });
  const release = (e) => {
    if (grab?.id !== e.pointerId) return;
    if (grab.moved) call(api.barDrop());
    grab = null;
  };
  grip.addEventListener('pointerup', release);
  grip.addEventListener('pointercancel', release);
  grip.addEventListener('lostpointercapture', release);

  for (const button of commands) {
    button.addEventListener('click', () => call(api.barCommand(button.dataset.command)));
  }
  drawButton.addEventListener('click', () => setDraw(!drawOn));
  $('rotate').addEventListener('click', () => call(api.barRotate()));
  $('hide').addEventListener('click', () => call(api.barHide()));

  const undo = () => call(api.drawCommand('undo'));
  $('undo').addEventListener('click', undo);
  $('clear').addEventListener('click', () => call(api.drawCommand('clear')));
  window.addEventListener('keydown', (e) => {
    if (!drawOn) return;
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') undo();
    else if (e.key === 'Escape') controls.set({ mode: 'pass' });
  });

  api.onBarState(show);
  api.onBarOrientation(orient);
  api.onBarFlip(side);
  api.onDrawLost(() => { if (drawOn) setDraw(false); });
  api.getBarState().then(({ state, orientation, flip }) => {
    side(flip);
    show(state);
    orient(orientation);
    // toute autre variation de taille (pinceau, cercle, message, durée)
    new ResizeObserver(layout).observe(panel);
  }, report);
})();
