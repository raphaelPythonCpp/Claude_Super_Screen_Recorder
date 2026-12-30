'use strict';
// Encodage MP4 d'un enregistrement avec ffmpeg, en une passe. Sans dépendance à Electron.
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');

// Limites H.264 (niveau 6.2) : au-delà, la sortie est réduite en gardant les proportions.
const MAX_SIDE = 8192;
const MAX_MACROBLOCKS = 139264;
const MIN_SIDE = 16;
const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

function ffmpegPath(resourcesPath = process.resourcesPath, env = process.env) {
  if (resourcesPath) {
    const bundled = path.join(resourcesPath, 'ffmpeg.exe');
    if (fs.existsSync(bundled)) return bundled;
  }
  return env.FFMPEG || 'ffmpeg';
}

const isPng = (data) => data instanceof Uint8Array && data.byteLength > 8
  && Buffer.from(data.buffer, data.byteOffset, 8).equals(PNG_SIGNATURE);

const clamp = (value, min, max) => Math.min(max, Math.max(min, value));
const even = (value) => 2 * Math.round(value / 2);

function number(value, name, min, max) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max) {
    throw new Error(`Paramètre d'export invalide : ${name}`);
  }
  return value;
}

// Zone normalisée (0 à 1) ; les petits dépassements d'arrondi sont ramenés dans les bornes.
function box(value, name) {
  if (!value || typeof value !== 'object') throw new Error(`Paramètre d'export invalide : ${name}`);
  const w = clamp(number(value.w, `${name}.w`, 0, 1.001), 0, 1);
  const h = clamp(number(value.h, `${name}.h`, 0, 1.001), 0, 1);
  if (w <= 0 || h <= 0) throw new Error(`Paramètre d'export invalide : ${name} est vide`);
  return {
    x: clamp(number(value.x, `${name}.x`, -1, 2), 0, 1 - w),
    y: clamp(number(value.y, `${name}.y`, -1, 2), 0, 1 - h),
    w,
    h,
  };
}

function validateJob(job) {
  if (!job || typeof job !== 'object') throw new Error("Paramètres d'export absents");
  const valid = {
    durationMs: number(job.durationMs, 'durationMs', 1, 7 * 24 * 3600 * 1000),
    crop: box(job.crop, 'crop'),
    maskPng: null,
    webcam: null,
    hasAudio: job.hasAudio === true,
    speed: number(job.speed, 'speed', 0.25, 16),
    height: null,
    fps: job.fps,
  };
  if (valid.fps !== 30 && valid.fps !== 60) throw new Error("Paramètre d'export invalide : fps");
  if (job.height !== null && job.height !== undefined) {
    valid.height = Math.round(number(job.height, 'height', MIN_SIDE, MAX_SIDE));
  }
  if (job.maskPng !== null && job.maskPng !== undefined) {
    if (!isPng(job.maskPng) || job.maskPng.byteLength > 64 * 1024 * 1024) {
      throw new Error("Paramètre d'export invalide : maskPng");
    }
    valid.maskPng = job.maskPng;
  }
  if (job.webcam) {
    const cam = job.webcam;
    if (cam.shape !== 'rect' && cam.shape !== 'circle') {
      throw new Error("Paramètre d'export invalide : webcam.shape");
    }
    valid.webcam = {
      ...box(cam, 'webcam'),
      shape: cam.shape,
      mirror: cam.mirror === true,
      offsetMs: number(cam.offsetMs, 'webcam.offsetMs', -3600000, 3600000),
    };
  }
  return valid;
}

// Dimensions de la première image et présence du son, lues dans la sortie de « ffmpeg -i ».
function probe(ffmpeg, file, signal) {
  return new Promise((resolve, reject) => {
    const child = spawn(ffmpeg, ['-hide_banner', '-nostdin', '-i', file], {
      windowsHide: true, signal, stdio: ['ignore', 'ignore', 'pipe'],
    });
    let text = '';
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', (data) => { if (text.length < 200000) text += data; });
    child.on('error', (error) => reject(startError(error, ffmpeg)));
    child.on('close', () => {
      const video = /Stream #\d+:\d+[^\n]*?: Video:[^\n]*?\s(\d{1,5})x(\d{1,5})(?=[\s,[])/.exec(text);
      resolve({
        width: video ? Number(video[1]) : 0,
        height: video ? Number(video[2]) : 0,
        hasAudio: /Stream #\d+:\d+[^\n]*?: Audio:/.test(text),
      });
    });
  });
}

function startError(error, ffmpeg) {
  if (error.code === 'ENOENT') return new Error(`ffmpeg introuvable (${ffmpeg})`);
  return error;
}

// Recadrage, taille de sortie et position de la webcam, en pixels entiers et pairs.
function planExport(job, screen) {
  const cropSide = (start, size, total) => {
    const max = 2 * Math.floor(total / 2);
    const length = clamp(2 * Math.ceil(Math.round(size * total) / 2), Math.min(MIN_SIDE, max), max);
    const offset = 2 * Math.floor(clamp(Math.round(start * total), 0, total - length) / 2);
    return [offset, length];
  };
  const [x, w] = cropSide(job.crop.x, job.crop.w, screen.width);
  const [y, h] = cropSide(job.crop.y, job.crop.h, screen.height);

  let outH = job.height === null ? h : even(job.height);
  let outW = job.height === null ? w : even(w * outH / h);
  // zone très fine : agrandir les deux côtés jusqu'au minimum, sans la déformer
  if (outW < MIN_SIDE) { outW = MIN_SIDE; outH = even(MIN_SIDE * h / w); }
  if (outH < MIN_SIDE) { outH = MIN_SIDE; outW = even(MIN_SIDE * w / h); }
  const fit = Math.min(1, MAX_SIDE / outW, MAX_SIDE / outH,
    Math.sqrt(MAX_MACROBLOCKS * 256 / (outW * outH)));
  if (fit < 1) {
    outW = 2 * Math.floor(outW * fit / 2);
    outH = 2 * Math.floor(outH * fit / 2);
    while (Math.ceil(outW / 16) * Math.ceil(outH / 16) > MAX_MACROBLOCKS) {
      if (outW >= outH) outW -= 2; else outH -= 2;
    }
  }
  outW = Math.max(MIN_SIDE, outW);
  outH = Math.max(MIN_SIDE, outH);

  let webcam = null;
  if (job.webcam) {
    const bw = clamp(even(job.webcam.w * outW), 2, outW);
    const bh = clamp(even(job.webcam.h * outH), 2, outH);
    webcam = {
      w: bw,
      h: bh,
      x: clamp(even(job.webcam.x * outW), 0, outW - bw),
      y: clamp(even(job.webcam.y * outH), 0, outH - bh),
    };
  }

  const frames = Math.max(1, Math.round(job.durationMs / 1000 / job.speed * job.fps));
  return { crop: { x, y, w, h }, width: outW, height: outH, webcam, frames, seconds: frames / job.fps };
}

// atempo garde la hauteur de la voix ; au-delà de 0,5 à 2 il faut l'enchaîner.
function atempoChain(speed) {
  const chain = [];
  let rest = speed;
  while (rest > 2) { chain.push(2); rest /= 2; }
  while (rest < 0.5) { chain.push(0.5); rest /= 0.5; }
  if (Math.abs(rest - 1) > 1e-9) chain.push(rest);
  return chain.map((tempo) => `atempo=${tempo}`);
}

// PNG en niveaux de gris : ellipse blanche (bord adouci) sur noir, pour la webcam ronde.
function ellipsePng(width, height) {
  const a = width / 2;
  const b = height / 2;
  const rows = Buffer.alloc((width + 1) * height); // un octet de filtre (0) devant chaque ligne
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const r = Math.hypot((x + 0.5 - a) / a, (y + 0.5 - b) / b);
      rows[y * (width + 1) + 1 + x] = Math.round(255 * clamp(0.5 - (r - 1) * Math.min(a, b), 0, 1));
    }
  }
  const chunk = (type, data) => {
    const out = Buffer.alloc(data.length + 12);
    out.writeUInt32BE(data.length, 0);
    out.write(type, 4, 'ascii');
    data.copy(out, 8);
    out.writeUInt32BE(zlib.crc32(out.subarray(4, 8 + data.length)), 8 + data.length);
    return out;
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8; // profondeur ; les autres champs à 0 = niveaux de gris
  return Buffer.concat([PNG_SIGNATURE, chunk('IHDR', header), chunk('IDAT', zlib.deflateSync(rows)),
    chunk('IEND', Buffer.alloc(0))]);
}

const seconds = (value) => value.toFixed(6);
const COLOR = 'out_color_matrix=bt709:out_range=tv';

// Images par seconde constantes, à partir de 0, à la vitesse demandée.
const retime = (job, shift = '') => [
  'settb=AVTB',
  `setpts=(PTS${shift})/${job.speed}`,
  `fps=fps=${job.fps}:start_time=0`,
];

// La webcam passe d'abord par son propre ffmpeg : mise à sa taille et à cadence constante, sur exactement la
// durée de la vidéo, puis envoyée par un tube (images brutes, sans perte). Sinon, quand la webcam s'est figée,
// les images répétées arrivent d'un bloc à l'incrustation, qui en garde autant de copies en mémoire.
function webcamArgs({ job, plan, info, file }) {
  const { webcam } = plan;
  const offset = job.webcam.offsetMs / 1000;
  return [
    '-hide_banner', '-nostdin', '-loglevel', 'error',
    '-reinit_filter', '0', '-i', file,
    '-filter_complex', `[0:v:0]${[
      `scale=${info.webcam.width}:${info.webcam.height}`,
      `scale=${webcam.w}:${webcam.h}:force_original_aspect_ratio=increase:${COLOR}`,
      `crop=${webcam.w}:${webcam.h}`,
      ...(job.webcam.mirror ? ['hflip'] : []),
      'format=yuv420p',
      ...retime(job, `-STARTPTS+(${seconds(offset)})/TB`),
      // exactement le nombre d'images de la vidéo : la dernière est répétée si la webcam s'arrête avant
      `tpad=stop_mode=clone:stop_duration=${seconds(plan.seconds)}`,
      `trim=end_frame=${plan.frames}`,
    ].join(',')}[cam]`,
    '-map', '[cam]', '-an', '-fps_mode', 'passthrough', '-f', 'rawvideo', '-pix_fmt', 'yuv420p', 'pipe:1',
  ];
}

// Arguments de ffmpeg. `files` : { screen, webcam?, mask?, circle? } ; `info` : résultat de probe.
function buildArgs({ job, plan, info, files, output }) {
  const { speed, fps } = job;
  const { crop, width, height, webcam } = plan;

  const inputs = [];
  let count = 0;
  // reinit_filter 0 : un changement de résolution en cours de route ne relance pas le graphe.
  const addInput = (file, options = []) => {
    inputs.push(...options, '-i', file);
    return count++;
  };
  const screen = addInput(files.screen, ['-reinit_filter', '0']);

  const graph = [];
  // Tout le traitement de l'écran (et le masque) AVANT fps : les images répétées restent de simples
  // références ; après, chaque répétition pendant un écran immobile coûtait une image entière en mémoire.
  let last = 'prepared';
  graph.push(`[${screen}:v:0]${[
    `scale=${info.screen.width}:${info.screen.height}`,
    `crop=${crop.w}:${crop.h}:${crop.x}:${crop.y}:exact=1`,
    `scale=${width}:${height}:flags=bicubic:${COLOR}`,
    'format=yuv420p',
  ].join(',')}[${last}]`);

  if (files.mask) {
    const mask = addInput(files.mask);
    graph.push(`color=c=black:s=${width}x${height}:r=${fps}:d=${seconds(1 / fps)},format=rgb24[black]`);
    graph.push(`[${mask}:v:0]scale=${width}:${height},format=gray,negate[outside]`);
    graph.push('[black][outside]alphamerge[cover]');
    graph.push(`[${last}][cover]overlay=0:0:format=yuv420[masked]`);
    last = 'masked';
  }

  graph.push(`[${last}]${[
    'format=yuv420p',
    ...retime(job),
    // l'écran immobile n'envoie pas d'images : la dernière est répétée jusqu'à la fin
    `tpad=stop_mode=clone:stop_duration=${seconds(plan.seconds)}`,
    `trim=end_frame=${plan.frames}`,
  ].join(',')}[base]`);
  last = 'base';

  if (files.webcam && webcam) {
    // images déjà prêtes, lues dans le tube (voir webcamArgs)
    const cam = addInput('pipe:0', ['-f', 'rawvideo', '-pix_fmt', 'yuv420p', '-video_size', `${webcam.w}x${webcam.h}`,
      '-framerate', String(fps)]);
    // des images brutes n'ont plus leurs réglages de couleur : les redonner, sinon ffmpeg les convertit
    graph.push(`[${cam}:v:0]setparams=range=tv:colorspace=bt709[cam]`);
    let layer = 'cam';
    if (files.circle) {
      const circle = addInput(files.circle);
      graph.push(`[${circle}:v:0]format=gray[round]`);
      graph.push('[cam][round]alphamerge[camround]');
      layer = 'camround';
    }
    graph.push(`[${last}][${layer}]overlay=${webcam.x}:${webcam.y}:format=yuv420:eof_action=repeat[withcam]`);
    last = 'withcam';
  }

  graph.push(`[${last}]format=yuv420p,setparams=range=tv:colorspace=bt709:color_primaries=bt709:`
    + 'color_trc=bt709[vout]');

  const audio = job.hasAudio && info.screen.hasAudio;
  if (audio) {
    const source = job.durationMs / 1000;
    graph.push(`[${screen}:a:0]${[
      'aresample=48000:async=1:first_pts=0',
      `apad=whole_dur=${seconds(source)}`,
      `atrim=end=${seconds(source)}`,
      'asetpts=N/SR/TB',
      ...atempoChain(speed),
      `apad=whole_dur=${seconds(plan.seconds)}`,
      `atrim=end=${seconds(plan.seconds)}`,
    ].join(',')}[aout]`);
  }

  // x264 garde une image par thread : on borne la mémoire. Au-delà de la 4K, des threads par tranches
  // la divisent par deux (mesuré en 8K à 60 images/s : 2,5 Go au lieu de 5).
  const pixels = width * height;
  let threads = [];
  if (pixels > 4096 * 2304) threads = ['-threads', '8', '-x264-params', 'sliced-threads=1:rc-lookahead=4'];
  else if (pixels > 2560 * 1440) threads = ['-threads', '12'];
  return [
    '-hide_banner', '-nostdin', '-loglevel', 'error', '-nostats', '-progress', 'pipe:1', '-y',
    ...inputs,
    '-filter_complex', graph.join(';'),
    '-map', '[vout]',
    ...(audio ? ['-map', '[aout]', '-c:a', 'aac', '-b:a', '192k', '-ar', '48000'] : ['-an']),
    '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '20', '-pix_fmt', 'yuv420p',
    ...threads,
    '-color_range', 'tv', '-colorspace', 'bt709', '-color_primaries', 'bt709', '-color_trc', 'bt709',
    '-max_muxing_queue_size', '100000',
    '-movflags', '+faststart',
    '-f', 'mp4', output,
  ];
}

// `feeder` : arguments d'un second ffmpeg dont la sortie alimente l'entrée standard du premier.
function run(ffmpeg, args, { total, onProgress, signal, feeder }) {
  return new Promise((resolve, reject) => {
    const start = (argv, input) => spawn(ffmpeg, argv, { windowsHide: true, stdio: [input, 'pipe', 'pipe'] });
    const child = start(args, feeder ? 'pipe' : 'ignore');
    const source = feeder ? start(feeder, 'ignore') : null;
    let errors = '';
    let pending = '';
    let aborted = false;
    let failure = null;
    let sourceErrors = '';
    let sourceFailed = false;
    let stopped = false;
    const stopSource = () => {
      if (!source || stopped) return;
      stopped = true;
      source.kill('SIGKILL');
      source.stdout.destroy();
    };
    const abort = () => { aborted = true; child.kill('SIGKILL'); stopSource(); };
    if (source) {
      child.stdin.on('error', () => {}); // le premier a fini de lire avant la fin du tube
      source.stdout.pipe(child.stdin);
      source.stderr.setEncoding('utf8');
      source.stderr.on('data', (data) => { sourceErrors = (sourceErrors + data).slice(-2000); });
      source.on('error', (error) => { failure = startError(error, ffmpeg); child.kill('SIGKILL'); });
      // arrêt anormal de lui-même : la vidéo aurait une webcam figée à partir de là
      source.on('exit', (code) => { if (!stopped && code !== 0) sourceFailed = true; });
    }
    if (signal) {
      if (signal.aborted) abort();
      else signal.addEventListener('abort', abort, { once: true });
    }
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', (data) => { errors = (errors + data).slice(-4000); });
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (data) => {
      const lines = (pending + data).split('\n');
      pending = lines.pop();
      for (const line of lines) {
        const match = /^out_time_us=(\d+)/.exec(line);
        if (match && onProgress) onProgress(clamp(Number(match[1]) / 1e6 / total, 0, 0.99));
      }
    });
    child.on('error', (error) => { failure = startError(error, ffmpeg); });
    child.on('close', (code) => {
      stopSource();
      signal?.removeEventListener('abort', abort);
      if (aborted) reject(Object.assign(new Error('Export interrompu'), { name: 'AbortError' }));
      else if (failure) reject(failure);
      else if (sourceFailed) reject(new Error(`ffmpeg a échoué sur la webcam : ${sourceErrors.trim() || 'sans message'}`));
      else if (code !== 0) reject(new Error(`ffmpeg a échoué (${code}) : ${errors.trim() || 'sans message'}`));
      else resolve();
    });
  });
}

// Encode `screen` (et `webcam`) vers `output`. Les fichiers auxiliaires vont dans `workDir`.
// En cas d'échec ou d'annulation, `output` est supprimé ; les enregistrements sont intacts.
async function exportVideo({ ffmpeg = ffmpegPath(), screen, webcam, job, output, workDir, onProgress, signal }) {
  const valid = validateJob(job);
  const warnings = [];
  const info = { screen: await probe(ffmpeg, screen, signal), webcam: null };
  if (!info.screen.width || !info.screen.height) {
    throw new Error("L'enregistrement de l'écran est vide ou illisible");
  }
  if (valid.hasAudio && !info.screen.hasAudio) warnings.push("Aucun son n'a été enregistré.");

  if (valid.webcam) {
    if (webcam && fs.existsSync(webcam)) info.webcam = await probe(ffmpeg, webcam, signal);
    if (!info.webcam?.width) {
      warnings.push("Aucune image de webcam n'a été enregistrée.");
      valid.webcam = null;
    }
  }

  const plan = planExport(valid, info.screen);
  const files = { screen, webcam: valid.webcam ? webcam : null, mask: null, circle: null };
  if (valid.maskPng) {
    files.mask = path.join(workDir, 'mask.png');
    await fs.promises.writeFile(files.mask, valid.maskPng);
  }
  if (valid.webcam?.shape === 'circle') {
    files.circle = path.join(workDir, 'circle.png');
    await fs.promises.writeFile(files.circle, ellipsePng(plan.webcam.w, plan.webcam.h));
  }

  try {
    const feeder = files.webcam ? webcamArgs({ job: valid, plan, info, file: files.webcam }) : null;
    await run(ffmpeg, buildArgs({ job: valid, plan, info, files, output }),
      { total: plan.seconds, onProgress, signal, feeder });
  } catch (error) {
    await fs.promises.rm(output, { force: true, maxRetries: 5, retryDelay: 100 }).catch(() => {});
    throw error;
  }
  return { width: plan.width, height: plan.height, seconds: plan.seconds, warnings };
}

module.exports = {
  atempoChain, buildArgs, ellipsePng, exportVideo, ffmpegPath, isPng, planExport, probe, validateJob,
};
