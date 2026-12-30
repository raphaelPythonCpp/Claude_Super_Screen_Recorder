// Géométrie de la zone et de la webcam, image d'une capture, masque d'une forme libre.
(() => {
  'use strict';

  const MAX_WIDTH = 8192;
  const clamp = (v, min, max) => Math.min(max, Math.max(min, v));

  // Zone en pixels d'une source de taille W × H.
  function cropPixels(bbox, W, H) {
    const x = clamp(Math.round(bbox.x * W), 0, W - 1);
    const y = clamp(Math.round(bbox.y * H), 0, H - 1);
    return {
      x,
      y,
      w: clamp(Math.round(bbox.w * W), 1, W - x),
      h: clamp(Math.round(bbox.h * H), 1, H - y),
    };
  }

  // Hauteur de sortie (0 = native) ; réduite si la largeur dépasserait ce que les encodeurs acceptent.
  function outputHeight(quality, cropW, cropH) {
    if (!quality) return null;
    return Math.max(2, Math.min(quality, Math.floor(MAX_WIDTH * cropH / cropW)));
  }

  // Place de la webcam, normalisée par rapport à la zone : size = largeur, fx/fy = part de la place libre.
  function webcamRect(cam, cropW, cropH, camAspect) {
    const aspect = cam.shape === 'circle' ? 1 : camAspect;
    let w = clamp(cam.size, 0.05, 1);
    let h = w * cropW / aspect / cropH;
    if (h > 1) {
      h = 1;
      w = cropH * aspect / cropW;
    }
    return { x: clamp(cam.fx, 0, 1) * (1 - w), y: clamp(cam.fy, 0, 1) * (1 - h), w, h };
  }

  // Contour d'une forme libre dans une image de la zone de taille w × h.
  function freePath(ctx, region, w, h) {
    const { bbox, points } = region;
    ctx.beginPath();
    for (const [px, py] of points) ctx.lineTo((px - bbox.x) / bbox.w * w, (py - bbox.y) / bbox.h * h);
    ctx.closePath();
  }

  const isFree = (region) => region.shape === 'free' && region.points && region.points.length > 2;

  // Remplit le rectangle avec la webcam (recadrage centré), avec miroir et forme ronde.
  function drawWebcam(ctx, source, sw, sh, rect, shape, mirror) {
    const { x, y, w, h } = rect;
    let cw = sw;
    let ch = sw * h / w;
    if (ch > sh) {
      ch = sh;
      cw = sh * w / h;
    }
    ctx.save();
    if (shape === 'circle') {
      ctx.beginPath();
      ctx.ellipse(x + w / 2, y + h / 2, w / 2, h / 2, 0, 0, 2 * Math.PI);
      ctx.clip();
    }
    ctx.translate(mirror ? x + w : x, y);
    if (mirror) ctx.scale(-1, 1);
    ctx.drawImage(source, (sw - cw) / 2, (sh - ch) / 2, cw, ch, 0, 0, w, h);
    ctx.restore();
  }

  async function toPng(canvas) {
    const blob = await canvas.convertToBlob({ type: 'image/png' });
    return new Uint8Array(await blob.arrayBuffer());
  }

  // Masque d'une forme libre : blanc = gardé, noir = masqué.
  async function maskPng(region, w, h) {
    const canvas = new OffscreenCanvas(w, h);
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#000';
    ctx.fillRect(0, 0, w, h);
    ctx.fillStyle = '#fff';
    freePath(ctx, region, w, h);
    ctx.fill();
    return toPng(canvas);
  }

  // Capture finale : recadrage, masque transparent, webcam et qualité, en un seul rééchantillonnage.
  // webcam : {video, shape, mirror, size, fx, fy} ou null.
  async function capture({ png, region, quality, webcam }) {
    const image = await createImageBitmap(new Blob([png], { type: 'image/png' }));
    const crop = cropPixels(region.bbox, image.width, image.height);
    const height = outputHeight(quality, crop.w, crop.h);
    const outH = height || crop.h;
    const outW = height ? Math.max(1, Math.round(crop.w * height / crop.h)) : crop.w;

    const canvas = new OffscreenCanvas(outW, outH);
    const ctx = canvas.getContext('2d');
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(image, crop.x, crop.y, crop.w, crop.h, 0, 0, outW, outH);
    image.close();

    if (isFree(region)) {
      ctx.globalCompositeOperation = 'destination-in';
      freePath(ctx, region, outW, outH);
      ctx.fill();
      ctx.globalCompositeOperation = 'source-over';
    }

    if (webcam) {
      const { video } = webcam;
      const r = webcamRect(webcam, crop.w, crop.h, video.videoWidth / video.videoHeight);
      drawWebcam(ctx, video, video.videoWidth, video.videoHeight,
        { x: r.x * outW, y: r.y * outH, w: r.w * outW, h: r.h * outH }, webcam.shape, webcam.mirror);
    }
    return toPng(canvas);
  }

  window.Compose = { cropPixels, outputHeight, webcamRect, freePath, isFree, maskPng, capture };
})();
