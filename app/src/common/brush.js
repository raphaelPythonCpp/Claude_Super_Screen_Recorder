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

  // Distance d'un point au segment [a, b].
  function distance(p, a, b) {
    const dx = b[0] - a[0];
    const dy = b[1] - a[1];
    const t = dx || dy ? Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / (dx * dx + dy * dy))) : 0;
    return Math.hypot(p[0] - a[0] - t * dx, p[1] - a[1] - t * dy);
  }

  const side = (a, b, p) => Math.sign((b[0] - a[0]) * (p[1] - a[1]) - (b[1] - a[1]) * (p[0] - a[0]));

  // Les segments [a, b] et [c, d] passent-ils à moins de « max » l'un de l'autre ?
  const near = (a, b, c, d, max) => (side(a, b, c) * side(a, b, d) < 0 && side(c, d, a) * side(c, d, b) < 0)
    || distance(c, a, b) < max || distance(d, a, b) < max || distance(a, c, d) < max || distance(b, c, d) < max;

  // Boîte [x0, y0, x1, y1] de points, élargie de « margin ».
  function boxOf(points, margin) {
    let [x0, y0] = points[0];
    let [x1, y1] = points[0];
    for (const [x, y] of points) {
      x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y);
    }
    return [x0 - margin, y0 - margin, x1 + margin, y1 + margin];
  }

  const overlap = (a, b) => [Math.max(a[0], b[0]), Math.max(a[1], b[1]), Math.min(a[2], b[2]), Math.min(a[3], b[3])];
  const empty = (box) => box[0] >= box[2] || box[1] >= box[3];

  // Dessin au pointeur. Les traits sont gardés en coordonnées du canvas et rejoués pour
  // annuler : aucune copie d'image, même en 8K.
  // Gomme avec Ctrl : tout trait touché disparaît en entier. Ctrl est lu dans les événements du pointeur (le calque
  // n'a jamais le clavier), à chaque pas : on peut l'enfoncer ou le lâcher pendant le geste.
  // getOutline() : la forme libre qui découpe le canvas, en fractions de sa taille, ou rien.
  function attach(canvas, getBrush, getOutline = () => null) {
    const ctx = canvas.getContext('2d');
    // traits, { removed: [traits] } (gomme avec Ctrl) et { clear: true } pour « tout effacer » ;
    // « joined » : s'annule avec l'entrée précédente (même geste)
    const history = [];
    let gesture = null;
    let probes = null; // deux petits canvas de travail de la gomme avec Ctrl

    // Un seul point : une pastille ; sinon un chemin continu (bien plus rapide à rejouer
    // qu'un tracé par segment).
    function paint(s, points, g = ctx, operation = s.erase ? 'destination-out' : 'source-over') {
      g.save();
      g.globalCompositeOperation = operation;
      g.strokeStyle = g.fillStyle = s.erase ? '#000000' : s.color;
      g.beginPath();
      if (points.length === 1) {
        g.arc(points[0][0], points[0][1], s.width / 2, 0, 2 * Math.PI);
        g.fill();
      } else {
        g.lineWidth = s.width;
        g.lineCap = g.lineJoin = 'round';
        g.moveTo(points[0][0], points[0][1]);
        for (let i = 1; i < points.length; i++) g.lineTo(points[i][0], points[i][1]);
        g.stroke();
      }
      g.restore();
    }

    function redraw() {
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      let start = history.length;
      while (start > 0 && !history[start - 1].clear) start--;
      for (const s of history.slice(start)) if (s.points && !s.hidden) paint(s, s.points);
    }

    function point(e, rect) {
      return [
        (e.clientX - rect.left) * canvas.width / rect.width,
        (e.clientY - rect.top) * canvas.height / rect.height,
      ];
    }

    function push(entry) {
      entry.joined = gesture.started;
      gesture.started = true;
      history.push(entry);
    }

    // La gomme passe-t-elle, de a à b, sur le tracé de s ? « box » est sa boîte.
    function crosses(s, a, b, box) {
      s.box ||= boxOf(s.points, s.width / 2); // un trait terminé ne change plus
      if (empty(overlap(s.box, box))) return false;
      const half = s.width / 2;
      const max = gesture.width / 2 + half;
      const { points } = s;
      for (let i = Math.min(1, points.length - 1); i < points.length; i++) {
        const c = points[Math.max(0, i - 1)];
        const d = points[i];
        // d'abord, vite : ce segment est-il seulement dans les parages ?
        if (Math.min(c[0], d[0]) - half > box[2] || Math.max(c[0], d[0]) + half < box[0]
          || Math.min(c[1], d[1]) - half > box[3] || Math.max(c[1], d[1]) + half < box[1]) continue;
        if (near(a, b, c, d, max)) return true;
      }
      return false;
    }

    // Les pixels de « box » après draw(g), à l'échelle « scale » (celle de l'écran : inutile d'examiner plus fin).
    function pixels(g, box, scale, draw) {
      const x = Math.floor(box[0] * scale);
      const y = Math.floor(box[1] * scale);
      g.canvas.width = Math.ceil(box[2] * scale) - x; // redimensionner vide le canvas, sans transformation ni découpe
      g.canvas.height = Math.ceil(box[3] * scale) - y;
      g.setTransform(scale, 0, 0, scale, -x, -y);
      draw(g);
      return g.getImageData(0, 0, g.canvas.width, g.canvas.height).data;
    }

    // Gomme de a à b (un court morceau) : retire en entier les traits dont elle touche ce qu'on voit. Ne comptent
    // donc ni ce qui dépasse de la zone, ni les trous laissés par les coups de gomme à la zone donnés après un trait.
    function removePiece(a, b) {
      const whole = boxOf([a, b], gesture.width / 2);
      const box = overlap(whole, [0, 0, canvas.width, canvas.height]);
      if (empty(box)) return false;
      const outline = getOutline();
      // la gomme déborde peut-être de ce qu'on voit (bord de la zone, forme libre) : il faudra regarder les pixels
      const clipped = outline || box.some((edge, i) => edge !== whole[i]);
      const erasers = []; // ceux passés ici, du plus récent au plus ancien
      let mask = null; // pixels de ce que la gomme couvre de visible, moins ces coups de gomme
      let rest = []; // ceux qui comptent
      let counted = -1; // nombre de coups de gomme dont « mask » tient compte
      let removed = false;
      for (let i = history.length - 1; i >= 0 && !history[i].clear; i--) {
        const s = history[i];
        if (!s.points || s.hidden || !crosses(s, a, b, box)) continue;
        if (s.erase) {
          erasers.push(s);
          continue;
        }
        if (clipped || erasers.length) {
          probes ||= [0, 1].map(() => document.createElement('canvas').getContext('2d', { willReadFrequently: true }));
          if (counted !== erasers.length) {
            counted = erasers.length;
            mask = pixels(probes[0], box, gesture.scale, (g) => {
              if (outline) {
                g.beginPath();
                for (const [x, y] of outline) g.lineTo(x * canvas.width, y * canvas.height);
                g.clip();
              }
              paint({ color: '#000000', width: gesture.width }, a === b ? [a] : [a, b], g);
              for (const eraser of erasers) paint(eraser, eraser.points, g);
            });
            rest = [];
            for (let k = 3; k < mask.length; k += 4) if (mask[k] > 64) rest.push(k);
          }
          if (!rest.length) break; // plus rien de visible sous la gomme : les traits plus anciens non plus
          const ink = pixels(probes[1], box, gesture.scale, (g) => paint(s, s.points, g));
          // plus d'un quart d'opacité à l'écran : les franges de lissage d'un trait déjà gommé ne comptent pas
          if (!rest.some((k) => ink[k] * mask[k] > 64 * 255)) continue;
        }
        if (!gesture.removal) push(gesture.removal = { removed: [] });
        gesture.removal.removed.push(s);
        s.hidden = removed = true;
      }
      return removed;
    }

    // Par petits morceaux : les surfaces examinées au pixel restent petites, même après un grand pas.
    function remove(a, b) {
      const size = Math.max(gesture.width, 32);
      const count = Math.max(1, Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / size));
      const at = (k) => [a[0] + (b[0] - a[0]) * k / count, a[1] + (b[1] - a[1]) * k / count];
      let removed = false;
      for (let k = 0; k < count; k++) {
        const from = at(k);
        removed = removePiece(from, a === b ? from : at(k + 1)) || removed;
      }
      return removed;
    }

    // Un pas du geste, jusqu'au point de l'événement (au premier contact : sur place). Rend true s'il faut redessiner.
    function step(e, ctrl) {
      const from = gesture.last;
      const to = point(e, canvas.getBoundingClientRect());
      if (from && to[0] === from[0] && to[1] === from[1]) return false;
      gesture.last = to;
      if (gesture.erase && ctrl) {
        gesture.stroke = null;
        return remove(from || to, to);
      }
      let s = gesture.stroke;
      if (!s) {
        const { erase, color, width } = gesture;
        s = gesture.stroke = { erase, color, width, points: [from || to] };
        push(s);
        if (!from) {
          paint(s, s.points);
          return false;
        }
      }
      s.points.push(to);
      paint(s, [from, to]);
      return false;
    }

    canvas.style.touchAction = 'none';
    canvas.addEventListener('pointerdown', (e) => {
      const brush = getBrush();
      if (e.button !== 0 || gesture || brush.mode === 'pass') return;
      e.preventDefault();
      const rect = canvas.getBoundingClientRect();
      gesture = {
        pointer: e.pointerId,
        erase: brush.mode === 'erase',
        color: brush.color,
        width: brush.width * canvas.width / rect.width,
        scale: Math.min(1, rect.width * devicePixelRatio / canvas.width), // pixels d'écran par pixel du canvas
      };
      if (step(e, e.ctrlKey)) redraw();
      canvas.setPointerCapture(e.pointerId);
    });
    canvas.addEventListener('pointermove', (e) => {
      if (!gesture || e.pointerId !== gesture.pointer) return;
      const events = e.getCoalescedEvents ? e.getCoalescedEvents() : [];
      let removed = false;
      for (const ev of events.length ? events : [e]) removed = step(ev, e.ctrlKey) || removed;
      if (removed) redraw();
    });
    const end = (e) => {
      if (!gesture || e.pointerId !== gesture.pointer) return;
      if (e.type === 'pointerup' && step(e, e.ctrlKey)) redraw();
      gesture = null;
    };
    canvas.addEventListener('pointerup', end);
    canvas.addEventListener('pointercancel', end);
    canvas.addEventListener('lostpointercapture', end);

    // undo et clear rendent true si le dessin a changé
    return {
      end() { gesture = null; },
      undo() {
        gesture = null;
        if (!history.length) return false;
        let entry;
        do {
          entry = history.pop();
          for (const s of entry.removed || []) s.hidden = false;
        } while (entry.joined);
        redraw();
        return true;
      },
      clear() {
        gesture = null;
        // rien à effacer depuis le dernier « tout effacer » (les traits retirés avec Ctrl ne comptent plus)
        let i = history.length - 1;
        while (i >= 0 && !history[i].clear && !(history[i].points && !history[i].erase && !history[i].hidden)) i--;
        if (i < 0 || history[i].clear) return false;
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
