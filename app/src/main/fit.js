// Zone libre : la vignette de la webcam doit rester dans le tracé, sinon le masque de la vidéo la coupe.
// Tout est en pixels d'écran ; `rect` = {x, y, width, height}, `polygon` = [[x, y], ...].
// Sert au processus principal (vignette) et à la fenêtre principale (aperçu).
'use strict';

(() => {
  const SIDES = 24; // côtés du contour d'une vignette ronde
  const MAX_EDGES = 400;
  const STEPS = 40; // positions essayées par direction

  // Un tracé à la souris a bien plus de points qu'il n'en faut ici.
  function simplify(polygon) {
    const step = Math.ceil(polygon.length / MAX_EDGES);
    return step > 1 ? polygon.filter((_, i) => i % step === 0) : polygon;
  }

  function outline({ x, y, width, height }, circle) {
    if (!circle) return [[x, y], [x + width, y], [x + width, y + height], [x, y + height]];
    return Array.from({ length: SIDES }, (_, i) => {
      const angle = 2 * Math.PI * i / SIDES;
      return [x + width / 2 * (1 + Math.cos(angle)), y + height / 2 * (1 + Math.sin(angle))];
    });
  }

  function inside([x, y], polygon) {
    let result = false;
    for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
      const [ax, ay] = polygon[i];
      const [bx, by] = polygon[j];
      if ((ay > y) !== (by > y) && x < ax + (y - ay) / (by - ay) * (bx - ax)) result = !result;
    }
    return result;
  }

  const side = (a, b, c) => Math.sign((b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]));
  const cross = (a, b, c, d) => side(a, b, c) * side(a, b, d) < 0 && side(c, d, a) * side(c, d, b) < 0;

  // Entièrement dans le tracé : contour à l'intérieur, et aucun côté du tracé ne le traverse.
  function fits(rect, circle, polygon) {
    const points = outline(rect, circle);
    return points.every((p) => inside(p, polygon)) && points.every((a, i) => {
      const b = points[(i + 1) % points.length];
      return polygon.every((c, j) => !cross(a, b, c, polygon[(j + 1) % polygon.length]));
    });
  }

  // La place la plus proche où la vignette, à cette taille, tient dans le tracé ; ou null.
  function nearest(rect, circle, polygon, zone) {
    if (fits(rect, circle, polygon)) return rect;
    const places = [];
    for (let i = 0; i <= STEPS; i++) {
      for (let j = 0; j <= STEPS; j++) {
        const x = zone.x + Math.max(0, zone.width - rect.width) * i / STEPS;
        const y = zone.y + Math.max(0, zone.height - rect.height) * j / STEPS;
        places.push({ x, y, far: (x - rect.x) ** 2 + (y - rect.y) ** 2 });
      }
    }
    places.sort((a, b) => a.far - b.far);
    for (const { x, y } of places) {
      const moved = { x, y, width: rect.width, height: rect.height };
      if (inside([x + rect.width / 2, y + rect.height / 2], polygon) && fits(moved, circle, polygon)) return moved;
    }
    return null;
  }

  // `mode` : 'drag' (glisse le long du bord), 'scale' (agrandir ne dépasse pas), 'set' (place de départ, au
  // besoin en plus petit).
  function fitBubble(target, { mode, previous, circle, polygon, zone }) {
    const shape = simplify(polygon);
    if (fits(target, circle, shape)) return target;
    if (mode !== 'set') {
      // tracé trop étroit dès le départ : rien ne tient, inutile de chercher à chaque mouvement
      if (!previous || !fits(previous, circle, shape)) return target;
      if (mode === 'scale') return nearest(target, circle, shape, zone) || previous;
      const slides = [{ ...target, y: previous.y }, { ...target, x: previous.x }];
      return slides.find((r) => fits(r, circle, shape)) || previous;
    }
    for (let k = 1; target.width * k >= 48 || k === 1; k *= 0.8) {
      const width = target.width * k;
      const height = target.height * k;
      const place = nearest({
        x: target.x + (target.width - width) / 2, y: target.y + (target.height - height) / 2, width, height,
      }, circle, shape, zone);
      if (place) return place;
    }
    return target; // tracé trop étroit : la vignette sera coupée
  }

  const Fit = { fitBubble, fits };
  if (typeof module === 'object') module.exports = Fit;
  else window.Fit = Fit;
})();
