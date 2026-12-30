'use strict';
// Pinceau partagé par le calque en direct, sa barre d'outils et l'éditeur.
window.Brush = (() => {
  const colors = ['#ff3b30', '#ffcc00', '#34c759', '#0a84ff', '#ffffff', '#000000'];
  const defaults = () => ({ color: colors[0], width: 5, mode: 'draw' });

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

  // Câble les boutons [data-mode], les couleurs et l'épaisseur d'une page.
  // S'il existe un mode « pass », recliquer sur l'outil actif le désactive.
  function controls(brush, onChange) {
    const modes = [...document.querySelectorAll('[data-mode]')];
    const canPass = modes.some((b) => b.dataset.mode === 'pass');
    const swatches = document.getElementById('colors');
    const custom = document.getElementById('color');
    const width = document.getElementById('width');
    const value = document.getElementById('width-value');

    function show() {
      for (const b of modes) b.setAttribute('aria-pressed', b.dataset.mode === brush.mode);
      for (const b of swatches.children) b.setAttribute('aria-pressed', b.dataset.color === brush.color);
      custom.value = brush.color;
      custom.parentElement.classList.toggle('chosen', !colors.includes(brush.color));
      custom.parentElement.style.background = colors.includes(brush.color) ? '' : brush.color;
      width.value = brush.width;
      value.textContent = brush.width + ' px';
      width.style.setProperty('--fill', (brush.width - width.min) / (width.max - width.min) * 100 + '%');
    }
    function set(patch) {
      Object.assign(brush, patch);
      show();
      onChange(brush);
    }

    for (const color of colors) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'swatch';
      b.dataset.color = color;
      b.title = 'Couleur ' + color;
      b.style.background = color;
      b.addEventListener('click', () => set({ color, mode: 'draw' }));
      swatches.append(b);
    }
    for (const b of modes) {
      b.addEventListener('click', () => {
        set({ mode: canPass && brush.mode === b.dataset.mode ? 'pass' : b.dataset.mode });
      });
    }
    custom.addEventListener('input', () => set({ color: custom.value, mode: 'draw' }));
    width.addEventListener('input', () => set({ width: Number(width.value) }));
    show();
    return { set };
  }

  return { colors, defaults, attach, controls };
})();
