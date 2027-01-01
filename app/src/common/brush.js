'use strict';
// Pinceau partagé par le calque en direct, sa barre d'outils et l'éditeur.
window.Brush = (() => {
  const colors = ['#0a84ff', '#ff3b30', '#34c759', '#ffffff', '#000000'];
  const names = ['Bleu', 'Rouge', 'Vert', 'Blanc', 'Noir'];
  const defaults = () => ({ color: colors[1], width: 5, mode: 'draw' });

  // Cercle chromatique. Angle des teintes 0°, 60°, ... 360°, en degrés dans le sens inverse des aiguilles depuis la
  // droite : rouge à 3 h, jaune à 11 h, vert à 9 h, bleu à 6 h. Mêmes repères que --wheel dans theme.css.
  const angles = [0, 120, 180, 225, 270, 315, 360];

  // Point (x, y) du disque de rayon 1, y vers le haut : teinte selon l'angle, blanc au centre, pure au bord.
  function colorAt(x, y) {
    const angle = (Math.atan2(y, x) * 180 / Math.PI + 360) % 360;
    const i = angles.findIndex((end) => end > angle) - 1;
    const sixth = i + (angle - angles[i]) / (angles[i + 1] - angles[i]); // teinte / 60°
    const saturation = Math.min(1, Math.hypot(x, y));
    return '#' + [5, 3, 1].map((n) => {
      const k = (n + sixth) % 6;
      const channel = 255 * (1 - saturation * Math.max(0, Math.min(k, 4 - k, 1)));
      return Math.round(channel).toString(16).padStart(2, '0');
    }).join('');
  }

  // L'inverse : place d'une couleur sur le disque (sa luminosité est ignorée).
  function positionOf(color) {
    const [r, g, b] = [1, 3, 5].map((i) => parseInt(color.slice(i, i + 2), 16));
    const max = Math.max(r, g, b);
    const range = max - Math.min(r, g, b);
    if (!range) return [0, 0];
    const sixth = ((max === r ? (g - b) / range : max === g ? 2 + (b - r) / range : 4 + (r - g) / range) + 6) % 6;
    const i = Math.floor(sixth);
    const angle = (angles[i] + (sixth - i) * (angles[i + 1] - angles[i])) * Math.PI / 180;
    return [range / max * Math.cos(angle), range / max * Math.sin(angle)];
  }

  // Dessin au pointeur. Les traits sont gardés en coordonnées du canvas et rejoués pour
  // annuler : aucune copie d'image, même en 8K.
  function attach(canvas, getBrush) {
    const ctx = canvas.getContext('2d');
    const history = []; // traits, et { clear: true } pour « tout effacer »
    let stroke = null;
    let pointer = null;

    // Un seul point : une pastille ; sinon un chemin continu (bien plus rapide à rejouer
    // qu'un tracé par segment).
    function paint(s, points) {
      ctx.save();
      ctx.globalCompositeOperation = s.erase ? 'destination-out' : 'source-over';
      ctx.strokeStyle = ctx.fillStyle = s.erase ? '#000000' : s.color;
      ctx.beginPath();
      if (points.length === 1) {
        ctx.arc(points[0][0], points[0][1], s.width / 2, 0, 2 * Math.PI);
        ctx.fill();
      } else {
        ctx.lineWidth = s.width;
        ctx.lineCap = ctx.lineJoin = 'round';
        ctx.moveTo(points[0][0], points[0][1]);
        for (let i = 1; i < points.length; i++) ctx.lineTo(points[i][0], points[i][1]);
        ctx.stroke();
      }
      ctx.restore();
    }

    function redraw() {
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      let start = history.length;
      while (start > 0 && !history[start - 1].clear) start--;
      for (const s of history.slice(start)) paint(s, s.points);
    }

    function point(e, rect) {
      return [
        (e.clientX - rect.left) * canvas.width / rect.width,
        (e.clientY - rect.top) * canvas.height / rect.height,
      ];
    }

    function extend(e) {
      const rect = canvas.getBoundingClientRect();
      const p = point(e, rect);
      const last = stroke.points[stroke.points.length - 1];
      if (p[0] === last[0] && p[1] === last[1]) return;
      stroke.points.push(p);
      paint(stroke, [last, p]);
    }

    canvas.style.touchAction = 'none';
    canvas.addEventListener('pointerdown', (e) => {
      const brush = getBrush();
      if (e.button !== 0 || stroke || brush.mode === 'pass') return;
      e.preventDefault();
      const rect = canvas.getBoundingClientRect();
      pointer = e.pointerId;
      stroke = {
        erase: brush.mode === 'erase',
        color: brush.color,
        width: brush.width * canvas.width / rect.width,
        points: [point(e, rect)],
      };
      history.push(stroke);
      paint(stroke, stroke.points);
      canvas.setPointerCapture(pointer);
    });
    canvas.addEventListener('pointermove', (e) => {
      if (!stroke || e.pointerId !== pointer) return;
      const events = e.getCoalescedEvents ? e.getCoalescedEvents() : [];
      for (const ev of events.length ? events : [e]) extend(ev);
    });
    const end = (e) => {
      if (!stroke || e.pointerId !== pointer) return;
      if (e.type === 'pointerup') extend(e);
      stroke = null;
    };
    canvas.addEventListener('pointerup', end);
    canvas.addEventListener('pointercancel', end);
    canvas.addEventListener('lostpointercapture', end);

    // undo et clear rendent true si le dessin a changé
    return {
      end() { stroke = null; },
      undo() {
        stroke = null;
        if (!history.pop()) return false;
        redraw();
        return true;
      },
      clear() {
        stroke = null;
        if (!history.length || history[history.length - 1].clear) return false;
        history.push({ clear: true });
        redraw();
        return true;
      },
    };
  }

  // Le panneau #wheel, ouvert ou fermé par le bouton #wheel-button. On y choisit au clic, en glissant ou avec les
  // flèches (pick reçoit la couleur). onLayout() suit chaque ouverture ou fermeture. Il est ajouté après la barre
  // (role="toolbar") qui contient le bouton, pour se placer dessous ou à côté selon elle ; à défaut, après son groupe.
  function wheel(button, pick, onLayout) {
    const panel = document.createElement('div');
    const disc = document.createElement('div');
    const mark = document.createElement('span'); // place de la couleur actuelle
    let color;
    panel.id = 'wheel';
    panel.hidden = true;
    disc.className = 'wheel-disc';
    disc.tabIndex = 0;
    disc.setAttribute('role', 'application');
    disc.setAttribute('aria-label', 'Cercle chromatique : flèches pour choisir la couleur');
    mark.className = 'wheel-mark';
    disc.append(mark);
    panel.append(disc);
    (button.closest('[role="toolbar"]') || button.closest('.group') || button).after(panel);
    button.setAttribute('aria-expanded', 'false');

    function open(value) {
      if (value !== panel.hidden) return; // déjà dans cet état
      panel.hidden = !value;
      button.setAttribute('aria-expanded', value);
      onLayout();
    }
    button.addEventListener('click', (e) => {
      open(panel.hidden);
      if (!panel.hidden && !e.detail) disc.focus(); // ouvert au clavier
    });
    // en capture : tant que le panneau est ouvert, Échap ne fait que le fermer
    window.addEventListener('keydown', (e) => {
      if (e.key !== 'Escape' || panel.hidden) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      const inside = panel.contains(document.activeElement);
      open(false);
      if (inside) button.focus();
    }, true);

    function point(e) {
      const r = disc.getBoundingClientRect();
      pick(colorAt((e.clientX - r.left) / r.width * 2 - 1, 1 - (e.clientY - r.top) / r.height * 2));
    }
    disc.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      disc.setPointerCapture(e.pointerId);
      point(e);
    });
    disc.addEventListener('pointermove', (e) => { if (disc.hasPointerCapture(e.pointerId)) point(e); });
    disc.addEventListener('keydown', (e) => {
      const step = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, 1], ArrowDown: [0, -1] }[e.key];
      if (!step) return;
      e.preventDefault();
      const [x, y] = positionOf(color);
      pick(colorAt(x + step[0] * 0.08, y + step[1] * 0.08));
    });

    return {
      close() { open(false); },
      show(value) {
        color = value;
        const custom = !colors.includes(color);
        button.classList.toggle('chosen', custom);
        mark.hidden = !custom;
        const [x, y] = positionOf(color);
        mark.style.left = 50 + 50 * x + '%';
        mark.style.top = 50 - 50 * y + '%';
      },
    };
  }

  // Câble les boutons [data-mode], les couleurs, le cercle chromatique et l'épaisseur d'une page.
  // S'il existe un mode « pass », recliquer sur l'outil actif le désactive.
  function controls(brush, onChange, onLayout = () => {}) {
    const modes = [...document.querySelectorAll('[data-mode]')];
    const canPass = modes.some((b) => b.dataset.mode === 'pass');
    const swatches = document.getElementById('colors');
    const button = document.getElementById('wheel-button');
    const picker = button && wheel(button, (color) => set({ color, mode: 'draw' }), onLayout);
    const width = document.getElementById('width');
    const value = document.getElementById('width-value');

    function show() {
      for (const b of modes) b.setAttribute('aria-pressed', b.dataset.mode === brush.mode);
      for (const b of swatches.children) b.setAttribute('aria-pressed', b.dataset.color === brush.color);
      picker?.show(brush.color);
      width.value = brush.width;
      value.textContent = brush.width + ' px';
      width.style.setProperty('--fill', (brush.width - width.min) / (width.max - width.min) * 100 + '%');
    }
    function set(patch) {
      Object.assign(brush, patch);
      show();
      onChange(brush);
    }

    colors.forEach((color, i) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'swatch';
      b.dataset.color = color;
      b.title = names[i];
      b.setAttribute('aria-label', names[i]);
      b.style.background = color;
      b.addEventListener('click', () => {
        set({ color, mode: 'draw' });
        picker?.close();
      });
      swatches.append(b);
    });
    for (const b of modes) {
      b.addEventListener('click', () => {
        set({ mode: canPass && brush.mode === b.dataset.mode ? 'pass' : b.dataset.mode });
      });
    }
    width.addEventListener('input', () => set({ width: Number(width.value) }));
    show();
    return { set };
  }

  return { colors, defaults, attach, controls };
})();
