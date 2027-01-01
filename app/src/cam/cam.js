'use strict';
// Vignette de la webcam (voir ARCHITECTURE.md) : la vidéo la montre telle qu'on la voit. Glisser la
// déplace ; la molette ou le coin bas droit changent sa taille.
(() => {
  const api = window.api;
  const body = document.body;
  const video = document.getElementById('video');
  const failed = document.getElementById('failed');

  let deviceId; // demandé ; undefined tant que rien ne l'est
  let request = 0; // seule la dernière demande compte
  let drag = null;

  const report = (error) => console.error(error.message);
  const call = (promise) => Promise.resolve(promise).catch(report);
  const stop = (stream) => stream?.getTracks().forEach((t) => t.stop());

  async function capture(id) {
    const size = { width: { ideal: 1280 }, height: { ideal: 720 }, frameRate: { ideal: 30 } };
    const get = (extra) => navigator.mediaDevices.getUserMedia({ video: { ...size, ...extra } });
    try {
      return await get(id && { deviceId: { exact: id } });
    } catch (e) {
      // webcam choisie disparue : celle par défaut
      if (id && (e.name === 'OverconstrainedError' || e.name === 'NotFoundError')) return get();
      throw e;
    }
  }

  function fail(error) {
    if (error) report(error);
    stop(video.srcObject);
    video.srcObject = null;
    failed.hidden = false;
  }

  async function open(id) {
    deviceId = id;
    const n = ++request;
    stop(video.srcObject);
    video.srcObject = null;
    failed.hidden = true;
    try {
      const stream = await capture(id);
      if (n !== request) return stop(stream);
      video.srcObject = stream;
      stream.getVideoTracks()[0].onended = () => { if (n === request) fail(); };
    } catch (error) {
      if (n === request) fail(error);
    }
  }

  function apply(cam) {
    body.classList.toggle('circle', cam.shape === 'circle');
    body.classList.toggle('mirror', Boolean(cam.mirror));
    if (cam.deviceId !== deviceId || !failed.hidden) open(cam.deviceId);
  }

  // Les positions sont prises sur l'écran : la fenêtre bouge sous le pointeur.
  const point = (e) => ({ x: Math.round(e.screenX), y: Math.round(e.screenY) });

  body.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    e.preventDefault();
    drag = { ...point(e) };
    if (e.target.id === 'corner') {
      // le centre reste fixe : la taille suit la distance du pointeur au centre
      const cx = window.screenX + window.innerWidth / 2;
      const cy = window.screenY + window.innerHeight / 2;
      drag.distance = (p) => Math.max(10, Math.hypot(p.x - cx, p.y - cy));
      drag.last = drag.distance(drag);
    }
    body.setPointerCapture(e.pointerId);
  });

  body.addEventListener('pointermove', (e) => {
    if (!drag) return;
    const p = point(e);
    if (drag.distance) {
      const d = drag.distance(p);
      if (d !== drag.last) call(api.camScale(d / drag.last));
      drag.last = d;
    } else if (p.x !== drag.x || p.y !== drag.y) {
      call(api.camDrag(p.x - drag.x, p.y - drag.y));
      Object.assign(drag, p);
    }
  });

  const end = () => { drag = null; };
  body.addEventListener('pointerup', end);
  body.addEventListener('pointercancel', end);
  body.addEventListener('lostpointercapture', end);

  window.addEventListener('wheel', (e) => {
    e.preventDefault();
    if (e.deltaY) call(api.camScale(e.deltaY < 0 ? 1.08 : 1 / 1.08));
  }, { passive: false });

  api.onCam(apply);
  api.getCam().then(apply, fail);
})();
