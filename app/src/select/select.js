'use strict';
// Choix d'une zone sur un écran. Tout est calculé en pixels physiques, puis rendu en 0-1.
(async () => {
  const api = window.api;
  const $ = (id) => document.getElementById(id);
  const veil = $('veil');

  let options = null;
  let screen = null;    // taille physique de l'écran { w, h }
  let selection = null; // { x, y, w, h, points? } en pixels physiques
  let drag = null;
  let finished = false;
  let reduced = false;

  function finish(region) {
    if (finished) return;
    finished = true;
    api.selectDone(region);
  }

  function validate() {
    if (!selection || drag) return;
    const s = selection;
    const region = {
      displayId: options.displayId,
      shape: options.size ? 'rect' : options.shape,
      bbox: { x: s.x / screen.w, y: s.y / screen.h, w: s.w / screen.w, h: s.h / screen.h },
    };
    if (s.points) region.points = s.points.map(([x, y]) => [x / screen.w, y / screen.h]);
    finish(region);
  }

  window.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') { finish(null); return; }
    if (e.key === 'Enter' && e.target.tagName !== 'BUTTON') validate();
    const step = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[e.key];
    if (step && options && options.size && selection) {
      e.preventDefault();
      const n = e.shiftKey ? 10 : 1;
      place(selection.x + step[0] * n, selection.y + step[1] * n);
      render();
    }
  });
  window.addEventListener('contextmenu', (e) => e.preventDefault());
  $('ok').addEventListener('click', validate);
  $('cancel').addEventListener('click', () => finish(null));

  const clamp = (v, min, max) => Math.min(max, Math.max(min, v));

  function pointer(e) {
    const to = (v, css, phys) => {
      const p = clamp(Math.round(v / css * phys), 0, phys);
      return p >= phys - 1 ? phys : p; // le dernier pixel doit atteindre le bord
    };
    return [to(e.clientX, innerWidth, screen.w), to(e.clientY, innerHeight, screen.h)];
  }

  // Cadre de taille imposée : reste entièrement dans l'écran.
  function place(x, y) {
    selection.x = clamp(Math.round(x), 0, screen.w - selection.w);
    selection.y = clamp(Math.round(y), 0, screen.h - selection.h);
  }

  function bounds(points) {
    const xs = points.map((p) => p[0]);
    const ys = points.map((p) => p[1]);
    const x = xs.reduce((a, b) => Math.min(a, b));
    const y = ys.reduce((a, b) => Math.min(a, b));
    return { x, y, w: xs.reduce((a, b) => Math.max(a, b)) - x, h: ys.reduce((a, b) => Math.max(a, b)) - y };
  }

  veil.addEventListener('pointerdown', (e) => {
    if (e.button !== 0 || !screen || drag) return; // un seul contact à la fois
    e.preventDefault();
    veil.setPointerCapture(e.pointerId);
    const p = pointer(e);
    if (options.size) {
      const s = selection;
      const inside = p[0] >= s.x && p[0] <= s.x + s.w && p[1] >= s.y && p[1] <= s.y + s.h;
      drag = { id: e.pointerId, dx: inside ? p[0] - s.x : s.w / 2, dy: inside ? p[1] - s.y : s.h / 2 };
      place(p[0] - drag.dx, p[1] - drag.dy);
    } else {
      drag = { id: e.pointerId, start: p, points: [p] };
      selection = null;
    }
    render();
  });

  veil.addEventListener('pointermove', (e) => {
    if (!drag || e.pointerId !== drag.id) return;
    const p = pointer(e);
    if (options.size) {
      place(p[0] - drag.dx, p[1] - drag.dy);
    } else if (options.shape === 'free') {
      const last = drag.points[drag.points.length - 1];
      if (Math.hypot(p[0] - last[0], p[1] - last[1]) < 2) return;
      drag.points.push(p);
      selection = { ...bounds(drag.points), points: drag.points };
    } else {
      selection = bounds([drag.start, p]);
    }
    render();
  });

  // Zone libre réduite à un trait : tous les points à 2 px au plus de la droite joignant les deux
  // plus éloignés (un critère d'aire se laisserait tromper par l'arrondi aux pixels).
  function flat(points) {
    const distance = (p, q) => Math.hypot(p[0] - q[0], p[1] - q[1]);
    const farthest = (o) => points.reduce((best, p) => (distance(p, o) > distance(best, o) ? p : best));
    const a = farthest(points[0]);
    const b = farthest(a);
    const length = distance(a, b);
    return points.every((p) => Math.abs((b[0] - a[0]) * (p[1] - a[1]) - (b[1] - a[1]) * (p[0] - a[0])) <= 2 * length);
  }

  const release = (e) => {
    if (!drag || e.pointerId !== drag.id) return;
    drag = null;
    // un simple clic ou un trait ne font pas une zone
    if (selection && (selection.w < 4 || selection.h < 4 || (selection.points && flat(selection.points)))) {
      selection = null;
    }
    render();
  };
  veil.addEventListener('pointerup', release);
  veil.addEventListener('pointercancel', release);
  veil.addEventListener('lostpointercapture', release);

  function render() {
    const kx = innerWidth / screen.w;
    const ky = innerHeight / screen.h;
    let d = '';
    let outline = '';
    if (selection && selection.points) {
      outline = 'M' + selection.points.map(([x, y]) => `${x * kx} ${y * ky}`).join('L');
      d = outline + 'Z';
      if (!drag) outline = d;
    } else if (selection) {
      const { x, y, w, h } = selection;
      d = outline = `M${x * kx} ${y * ky}H${(x + w) * kx}V${(y + h) * ky}H${x * kx}Z`;
    }
    $('cut').setAttribute('d', d);
    $('line').setAttribute('d', outline);

    const hint = $('hint');
    const size = $('size');
    const actions = $('actions');
    hint.hidden = !!drag;
    size.hidden = !selection;
    actions.hidden = !selection || !!drag;
    if (!selection) return;

    size.textContent = `${selection.w} × ${selection.h} px`;
    const left = selection.x * kx;
    const top = selection.y * ky;
    const right = (selection.x + selection.w) * kx;
    const bottom = (selection.y + selection.h) * ky;
    const move = (el, x, y) => {
      el.style.left = clamp(x, 4, innerWidth - el.offsetWidth - 4) + 'px';
      el.style.top = clamp(y, 4, innerHeight - el.offsetHeight - 4) + 'px';
    };
    const fits = (y, el) => y >= 4 && y + el.offsetHeight <= innerHeight - 4;
    const overlap = (a, b) => a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;
    const box = (el) => el.getBoundingClientRect();

    // boutons sous la zone à droite, dimensions au-dessus à gauche ; à l'intérieur faute de place
    if (!actions.hidden) {
      const below = bottom + 6;
      move(actions, right - actions.offsetWidth, fits(below, actions) ? below : bottom - actions.offsetHeight - 6);
    }
    const above = top - size.offsetHeight - 6;
    const under = bottom + 6;
    move(size, left, fits(above, size) ? above : fits(under, size) ? under : top + 6);
    if (!actions.hidden && overlap(box(size), box(actions))) {
      const a = box(actions);
      move(size, left, fits(a.bottom + 4, size) ? a.bottom + 4 : a.top - size.offsetHeight - 4);
    }

    // La consigne s'efface si quelque chose passe dessous. Cadre réduit : elle le signale et reste,
    // ce sont les dimensions qui descendent.
    if (hint.hidden) return;
    const h = box(hint);
    if (reduced) {
      if (overlap(h, box(size))) move(size, left, h.bottom + 4);
    } else if (overlap(h, { left, top, right, bottom }) || overlap(h, box(size))
      || (!actions.hidden && overlap(h, box(actions)))) {
      hint.hidden = true;
    }
  }

  options = await api.getSelectOptions();

  // Même calcul que physicalSize de main.js : la taille de la capture en dépend au pixel près
  // (dimensions logiques arrondies, on revient à la dimension paire la plus proche).
  async function measure() {
    let width = innerWidth;
    let height = innerHeight;
    let scale = devicePixelRatio;
    try {
      const display = (await api.getDisplays()).find((d) => String(d.id) === String(options.displayId));
      if (display) ({ bounds: { width, height }, scaleFactor: scale } = display);
    } catch { /* taille déduite de la fenêtre */ }
    const side = (value) => (scale === 1 ? value : 2 * Math.round(value * scale / 2));
    return { w: side(width), h: side(height) };
  }
  screen = await measure();

  const size = options.size;
  if (size) {
    selection = { x: 0, y: 0, w: Math.min(size.w, screen.w), h: Math.min(size.h, screen.h) };
    reduced = selection.w < size.w || selection.h < size.h;
    place((screen.w - selection.w) / 2, (screen.h - selection.h) / 2);
    document.body.classList.add('fixed');
  }
  const action = size
    ? `Placez le cadre de ${selection.w} × ${selection.h} px (souris ou flèches)`
      + (reduced ? `, réduit à la taille de l’écran (${size.w} × ${size.h} demandé)` : '')
    : options.shape === 'free' ? 'Dessinez la zone à main levée' : 'Tracez un rectangle';
  $('hint').textContent = `${action} · Entrée : valider · Échap : annuler`;
  render();
  window.addEventListener('resize', render);
})();
