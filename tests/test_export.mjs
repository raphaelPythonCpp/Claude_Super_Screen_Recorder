// Teste app/src/main/export.js avec un vrai ffmpeg (libx264, libvpx, libopus) sur des vidéos fabriquées.
//     node tests/test_export.mjs          (FFMPEG=... et FFPROBE=... pour choisir les programmes)
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';

const require = createRequire(import.meta.url);
const exporter = require('../app/src/main/export.js');
const { exportVideo, planExport, validateJob, atempoChain } = exporter;

const pick = (env, fallback) => process.env[env] || (fs.existsSync(`/usr/bin/${fallback}`) ? `/usr/bin/${fallback}` : fallback);
const FFMPEG = pick('FFMPEG', 'ffmpeg');
const FFPROBE = pick('FFPROBE', 'ffprobe');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ssr-test-'));
const file = (name) => path.join(dir, name);
const ff = (args, options = {}) => execFileSync(FFMPEG, ['-hide_banner', '-nostdin', '-loglevel', 'error', ...args],
  { maxBuffer: 1 << 30, ...options });

let passed = 0;
let failed = 0;
async function test(name, body) {
  const started = Date.now();
  try {
    const note = await body();
    passed += 1;
    console.log(`ok    ${name} (${Date.now() - started} ms)${note ? ` : ${note}` : ''}`);
  } catch (error) {
    failed += 1;
    console.log(`ÉCHEC ${name}\n      ${error.stack.split('\n').slice(0, 6).join('\n      ')}`);
  }
}

// ---------- fabrication des enregistrements ----------

// WebM écrit dans un tube, comme MediaRecorder : ni durée ni index.
function webm(name, args) {
  fs.writeFileSync(file(name), ff([...args, '-f', 'webm', 'pipe:1']));
  return file(name);
}
const VP8 = ['-c:v', 'libvpx', '-b:v', '2M', '-deadline', 'realtime', '-cpu-used', '8', '-pix_fmt', 'yuv420p'];
const OPUS = ['-c:a', 'libopus', '-b:a', '128k', '-ac', '2'];
const sine = (seconds) => ['-f', 'lavfi', '-i', `sine=frequency=440:sample_rate=48000:duration=${seconds}`];

// Écran 640x360 : rouge, vert, bleu, blanc par quarts ; carré central noir puis jaune à `change` s.
function quadrants(seconds, { rate = 30, change = 2, width = 640, height = 360 } = {}) {
  const w = width / 2;
  const h = height / 2;
  return ['-f', 'lavfi', '-i', `color=c=black:s=${width}x${height}:r=${rate}:d=${seconds},format=rgb24,`
    + `drawbox=0:0:${w}:${h}:red:fill,drawbox=${w}:0:${w}:${h}:0x00ff00:fill,`
    + `drawbox=0:${h}:${w}:${h}:blue:fill,drawbox=${w}:${h}:${w}:${h}:white:fill,`
    + `drawbox=${w - 20}:${h - 20}:40:40:black:fill,`
    + `drawbox=${w - 20}:${h - 20}:40:40:yellow:fill:enable='gte(t,${change})'`];
}

// Cadence très variable : images serrées, trous, puis plus rien après 2,6 s (écran immobile).
const VFR = "select='lt(t,0.5)+between(t,1,1.2)+gte(t,2)*lt(t,2.05)+between(t,2.5,2.6)'";
const screen = webm('screen.webm', [...quadrants(2.7), ...sine(4), '-vf', VFR, '-fps_mode', 'vfr',
  ...VP8, ...OPUS]);

// Webcam 320x240 : moitié gauche cyan, moitié droite magenta ; jaune pendant la 1re seconde.
function webcamSource(seconds) {
  return ['-f', 'lavfi', '-i', `color=c=magenta:s=320x240:r=30:d=${seconds},format=rgb24,`
    + 'drawbox=0:0:160:240:cyan:fill,drawbox=0:0:320:240:yellow:fill:enable=\'lt(t,1)\''];
}
const webcam = webm('webcam.webm', [...webcamSource(4), ...VP8]);

// Masque : blanc sur la moitié gauche.
ff(['-f', 'lavfi', '-i', 'color=c=black:s=300x200,format=rgb24,drawbox=0:0:150:200:white:fill',
  '-frames:v', '1', file('mask.png')]);
const maskPng = new Uint8Array(fs.readFileSync(file('mask.png')));

// ---------- mesures ----------

function info(name) {
  const out = JSON.parse(execFileSync(FFPROBE, ['-v', 'error', '-count_frames', '-show_streams',
    '-show_format', '-of', 'json', name]));
  const video = out.streams.find((s) => s.codec_type === 'video');
  const audio = out.streams.find((s) => s.codec_type === 'audio');
  return {
    video, audio,
    width: video.width, height: video.height, frames: Number(video.nb_read_frames),
    videoDuration: Number(video.duration), audioDuration: audio ? Number(audio.duration) : null,
    fps: video.r_frame_rate, duration: Number(out.format.duration),
  };
}

function frame(name, index) {
  const { width, height } = info(name);
  const data = ff(['-i', name, '-vf', `select=eq(n\\,${index}),scale=in_color_matrix=bt709:in_range=tv,format=rgb24`,
    '-frames:v', '1', '-f', 'rawvideo', 'pipe:1']);
  assert.equal(data.length, width * height * 3, `image ${index} absente`);
  const at = (x, y) => {
    const i = (Math.floor(y) * width + Math.floor(x)) * 3;
    return [data[i], data[i + 1], data[i + 2]];
  };
  return { width, height, at };
}

const COLORS = {
  red: [255, 0, 0], green: [0, 255, 0], blue: [0, 0, 255], white: [255, 255, 255], black: [0, 0, 0],
  yellow: [255, 255, 0], cyan: [0, 255, 255], magenta: [255, 0, 255],
};
function color(image, x, y, expected, tolerance = 14) {
  const got = image.at(x, y);
  assert.ok(got.every((v, i) => Math.abs(v - COLORS[expected][i]) <= tolerance),
    `pixel (${x}, ${y}) : ${got} au lieu de ${expected}`);
}

// Fréquence dominante par passages à zéro (sinusoïde), hors bords.
function pitch(name) {
  const raw = ff(['-i', name, '-map', '0:a', '-ac', '1', '-ar', '48000', '-f', 'f32le', 'pipe:1']);
  const samples = new Float32Array(raw.buffer, raw.byteOffset, raw.length / 4);
  const from = Math.floor(samples.length * 0.1);
  const to = Math.floor(samples.length * 0.8);
  const crossings = [];
  for (let i = from + 1; i < to; i += 1) {
    if (samples[i - 1] < 0 && samples[i] >= 0) crossings.push(i - samples[i] / (samples[i] - samples[i - 1]));
  }
  return (crossings.length - 1) * 48000 / (crossings.at(-1) - crossings[0]);
}

const job = (patch = {}) => ({
  durationMs: 4000, crop: { x: 0, y: 0, w: 1, h: 1 }, hasAudio: false, speed: 1, height: null, fps: 30, ...patch,
});
let serial = 0;
async function encode(patch, sources = {}) {
  serial += 1;
  const output = file(`out${serial}.mp4`);
  const progress = [];
  const result = await exportVideo({ ffmpeg: FFMPEG, screen: sources.screen ?? screen, webcam: sources.webcam,
    job: job(patch), output, workDir: dir, onProgress: (r) => progress.push(r) });
  return { output, result, progress, info: info(output) };
}

// ---------- tests ----------

await test("l'enregistrement fabriqué n'a pas de durée et une cadence variable", () => {
  const out = JSON.parse(execFileSync(FFPROBE, ['-v', 'error', '-show_streams', '-show_format', '-of', 'json', screen]));
  assert.equal(out.format.duration, undefined);
  const times = String(execFileSync(FFPROBE, ['-v', 'error', '-select_streams', 'v', '-show_entries',
    'frame=pts_time', '-of', 'csv=p=0', screen])).trim().split('\n').map(Number);
  const gaps = times.slice(1).map((t, i) => t - times[i]);
  assert.ok(Math.max(...gaps) > 0.4 && Math.min(...gaps) < 0.05);
  return `${times.length} images, dernière à ${times.at(-1)} s, trou maximal ${Math.max(...gaps).toFixed(2)} s`;
});

await test('natif, vitesse 1 : dimensions, durée, images constantes, couleurs, son', async () => {
  const { output, info: i, progress } = await encode({ hasAudio: true });
  assert.deepEqual([i.width, i.height], [640, 360]);
  assert.equal(i.frames, 120);
  assert.equal(i.fps, '30/1');
  assert.ok(Math.abs(i.videoDuration - 4) < 0.001, `vidéo ${i.videoDuration}`);
  assert.ok(Math.abs(i.audioDuration - 4) < 0.05, `son ${i.audioDuration}`);
  assert.equal(i.video.codec_name, 'h264');
  assert.equal(i.video.pix_fmt, 'yuv420p');
  assert.equal(i.video.color_space, 'bt709');
  assert.equal(i.audio.codec_name, 'aac');
  const first = frame(output, 0);
  color(first, 100, 60, 'red'); color(first, 500, 60, 'green'); color(first, 100, 300, 'blue');
  color(first, 500, 300, 'white'); color(first, 320, 180, 'black');
  color(frame(output, 45), 320, 180, 'black');
  color(frame(output, 75), 320, 180, 'yellow');
  color(frame(output, 119), 320, 180, 'yellow'); // dernière image répétée jusqu'à la fin
  const hz = pitch(output);
  assert.ok(Math.abs(hz - 440) < 2, `hauteur ${hz}`);
  assert.ok(progress.every((r) => r >= 0 && r <= 0.99));
  return `640x360, 120 images, vidéo ${i.videoDuration} s, son ${i.audioDuration} s à ${hz.toFixed(1)} Hz`;
});

for (const speed of [0.25, 0.5, 1.5, 2, 3, 4, 8, 16]) {
  await test(`vitesse ${speed} : durée et hauteur de la voix`, async () => {
    const { output, info: i } = await encode({ speed, hasAudio: true });
    const expected = Math.round(4 / speed * 30);
    assert.equal(i.frames, expected);
    assert.ok(Math.abs(i.videoDuration - expected / 30) < 0.001);
    assert.ok(Math.abs(i.audioDuration - expected / 30) < 0.06, `son ${i.audioDuration}`);
    const hz = pitch(output);
    assert.ok(Math.abs(hz - 440) < 440 * 0.02, `hauteur ${hz}`);
    // le carré change à 2 s de la source, donc à 2/vitesse s en sortie
    const change = Math.round(2 / speed * 30);
    if (change >= 3) color(frame(output, change - 3), 320, 180, 'black');
    color(frame(output, Math.min(expected - 1, change + 3)), 320, 180, 'yellow');
    return `${i.videoDuration.toFixed(3)} s, son ${i.audioDuration.toFixed(3)} s à ${hz.toFixed(1)} Hz`;
  });
}

await test('chaîne atempo de 0,25 à 16', () => {
  assert.deepEqual(atempoChain(1), []);
  for (const speed of [0.25, 0.3, 0.5, 0.75, 2, 2.5, 5, 10, 16]) {
    const factors = atempoChain(speed).map((f) => Number(f.split('=')[1]));
    assert.ok(factors.every((f) => f >= 0.5 && f <= 2), `${speed} : ${factors}`);
    assert.ok(Math.abs(factors.reduce((a, b) => a * b, 1) - speed) < 1e-9);
  }
});

await test('60 images par seconde', async () => {
  const { info: i } = await encode({ fps: 60 });
  assert.equal(i.frames, 240);
  assert.equal(i.fps, '60/1');
});

await test('sans son demandé : aucune piste audio', async () => {
  const { info: i } = await encode({});
  assert.equal(i.audio, undefined);
});

await test('recadrage aux dimensions impaires : sortie paire, bonne partie', async () => {
  // 0.5..0.5+201/640 en largeur, 101 px de haut : quart vert
  const { output, info: i } = await encode({ crop: { x: 321 / 640, y: 3 / 360, w: 201 / 640, h: 101 / 360 } });
  assert.deepEqual([i.width, i.height], [202, 102]);
  const image = frame(output, 0);
  color(image, 5, 5, 'green'); color(image, 196, 96, 'green');
  return `${i.width}x${i.height}`;
});

for (const [height, width] of [[480, 854], [720, 1280], [1080, 1920], [1440, 2560], [2160, 3840], [4320, 7680]]) {
  await test(`qualité ${height}p`, async () => {
    const { info: i } = await encode({ height, durationMs: 1000 });
    assert.deepEqual([i.width, i.height], [width, height]);
    return `${i.width}x${i.height}, niveau H.264 ${i.video.level / 10}, profil ${i.video.profile}`;
  });
}

await test('8K à 60 images/s, son, webcam et masque', async () => {
  const { info: i } = await encode({ height: 4320, fps: 60, durationMs: 1000, hasAudio: true, maskPng,
    webcam: { x: 0.7, y: 0.7, w: 0.2, h: 0.3, shape: 'circle', mirror: true, offsetMs: 0 } }, { webcam });
  assert.deepEqual([i.width, i.height, i.frames], [7680, 4320, 60]);
  return `niveau H.264 ${i.video.level / 10}`;
});

await test('limites H.264 : zone très allongée réduite en gardant les proportions', () => {
  const plan = planExport(validateJob(job({ height: 4320, crop: { x: 0, y: 0, w: 1, h: 0.1 } })),
    { width: 3840, height: 2160 });
  assert.ok(plan.width <= 8192 && plan.width % 2 === 0 && plan.height % 2 === 0);
  assert.ok(Math.abs(plan.width / plan.height - 3840 / 216) < 0.1);
  const wide = planExport(validateJob(job({ height: 4320 })), { width: 3440, height: 1440 });
  assert.ok(Math.ceil(wide.width / 16) * Math.ceil(wide.height / 16) <= 139264 && wide.width <= 8192);
  return `${plan.width}x${plan.height} ; 21:9 en 8K : ${wide.width}x${wide.height}`;
});

await test('masque : noir hors de la forme, image intacte dedans, mis à la taille de la zone', async () => {
  const { output, info: i } = await encode({ maskPng, height: 720 });
  assert.deepEqual([i.width, i.height], [1280, 720]);
  for (const n of [0, 119]) {
    const image = frame(output, n);
    color(image, 200, 120, 'red', 8); color(image, 200, 600, 'blue', 8);
    color(image, 960, 120, 'black', 3); color(image, 960, 600, 'black', 3);
    color(image, 634, 120, 'red', 14); color(image, 646, 120, 'black', 14);
  }
});

const cam = (patch) => ({ x: 0.5, y: 0.5, w: 0.25, h: 0.25, shape: 'rect', mirror: false, offsetMs: 0, ...patch });
// boîte webcam en sortie 640x360 : x 320..480, y 180..270
const CAM = { left: 340, right: 460, middle: 225 };

await test('webcam rectangulaire : position, taille, recadrage sans déformation', async () => {
  const { output } = await encode({ webcam: cam({ x: 0.1, y: 0.6 }) }, { webcam });
  const image = frame(output, 60);
  // boîte : x 64..224, y 216..306
  color(image, 70, 222, 'cyan'); color(image, 218, 300, 'magenta');
  color(image, 138, 260, 'cyan'); color(image, 150, 260, 'magenta');
  color(image, 60, 260, 'blue'); color(image, 228, 260, 'blue'); color(image, 140, 210, 'blue');
  color(image, 140, 310, 'blue');
});

await test('webcam en miroir', async () => {
  const { output } = await encode({ webcam: cam({ mirror: true }) }, { webcam });
  const image = frame(output, 60);
  color(image, CAM.left, CAM.middle, 'magenta'); color(image, CAM.right, CAM.middle, 'cyan');
});

await test('webcam ronde : coins montrant l’écran, centre montrant la webcam', async () => {
  const { output } = await encode({ webcam: cam({ x: 0.1, y: 0.6, w: 90 / 640, h: 90 / 360, shape: 'circle' }) },
    { webcam });
  const image = frame(output, 60);
  // boîte 90x90 en (64, 216)
  color(image, 68, 220, 'blue'); color(image, 150, 220, 'blue'); color(image, 68, 302, 'blue');
  color(image, 150, 302, 'blue');
  color(image, 90, 261, 'cyan'); color(image, 130, 261, 'magenta');
});

// La webcam est jaune pendant sa 1re seconde.
await test('webcam démarrée 500 ms après l’écran', async () => {
  const { output } = await encode({ webcam: cam({ offsetMs: 500 }) }, { webcam });
  color(frame(output, 0), CAM.left, CAM.middle, 'yellow');
  color(frame(output, 42), CAM.left, CAM.middle, 'yellow'); // 1,4 s
  color(frame(output, 48), CAM.left, CAM.middle, 'cyan'); // 1,6 s
});

await test('webcam démarrée 500 ms avant l’écran', async () => {
  const { output } = await encode({ webcam: cam({ offsetMs: -500 }) }, { webcam });
  color(frame(output, 0), CAM.left, CAM.middle, 'yellow');
  color(frame(output, 12), CAM.left, CAM.middle, 'yellow'); // 0,4 s
  color(frame(output, 18), CAM.left, CAM.middle, 'cyan'); // 0,6 s
  color(frame(output, 119), CAM.left, CAM.middle, 'cyan'); // webcam finie : dernière image gardée
});

await test('webcam et vitesse 2 avec décalage', async () => {
  const { output, info: i } = await encode({ speed: 2, webcam: cam({ offsetMs: 500 }) }, { webcam });
  assert.equal(i.frames, 60);
  color(frame(output, 20), CAM.left, CAM.middle, 'yellow'); // 1,33 s de la source
  color(frame(output, 25), CAM.left, CAM.middle, 'cyan'); // 1,67 s
});

await test('webcam plus longue que l’enregistrement : la durée ne change pas', async () => {
  const { info: i } = await encode({ durationMs: 1500, webcam: cam() }, { webcam });
  assert.equal(i.frames, 45);
});

await test('écran totalement immobile (une seule image) avec son et webcam', async () => {
  const still = webm('still.webm', [...quadrants(1 / 30), ...sine(6), ...VP8, ...OPUS]);
  const { output, info: i } = await encode({ durationMs: 6000, hasAudio: true, webcam: cam() },
    { screen: still, webcam });
  assert.equal(i.frames, 180);
  assert.ok(Math.abs(i.audioDuration - 6) < 0.05);
  color(frame(output, 179), 100, 60, 'red'); color(frame(output, 179), CAM.left, CAM.middle, 'cyan');
});

// Sous Linux, /usr/bin/time note le pic mémoire de chaque appel de ffmpeg (null : non mesuré).
async function peakMemory(name, options) {
  const measured = fs.existsSync('/usr/bin/time');
  const log = file(`${name}.txt`);
  const wrapper = file(`${name}.sh`);
  if (measured) {
    fs.writeFileSync(wrapper, `#!/bin/sh\nexec /usr/bin/time -a -o "${log}" -f %M "${FFMPEG}" "$@"\n`, { mode: 0o755 });
  }
  await exportVideo({ ...options, ffmpeg: measured ? wrapper : FFMPEG, workDir: dir });
  if (!measured) return null;
  return Math.round(Math.max(...fs.readFileSync(log, 'utf8').split('\n').map(Number).filter(Boolean)) / 1024);
}

const GAP = ['-vf', "select='lt(t,1)+gte(t,31)'", '-fps_mode', 'vfr'];
const gapJob = () => job({ durationMs: 33000, hasAudio: true, maskPng,
  webcam: { x: 0, y: 0, w: 0.2, h: 0.2, shape: 'circle', mirror: false, offsetMs: 0 } });
const gapScreen = () => webm('trou.webm', [...quadrants(33, { width: 1280, height: 720 }), ...sine(33),
  ...GAP, ...VP8, ...OPUS]);

await test('long écran immobile au milieu : bonnes images, mémoire bornée', async () => {
  const cam = webm('webcam-longue.webm', [...webcamSource(33), ...VP8]);
  const output = file('trou.mp4');
  const peak = await peakMemory('memoire', { screen: gapScreen(), webcam: cam, output, job: gapJob() });
  assert.equal(info(output).frames, 990);
  const during = frame(output, 450); // pendant le trou : la dernière image est répétée
  color(during, 630, 350, 'black');
  color(during, 100, 500, 'blue');
  color(frame(output, 960), 630, 350, 'yellow'); // après le trou
  if (peak === null) return 'mémoire non mesurée';
  assert.ok(peak < 800, `pic mémoire ${peak} Mo`);
  return `pic mémoire ${peak} Mo`;
});

await test('écran et webcam sans image en même temps (mise en veille) : mémoire bornée', async () => {
  // 1080p : avec moins de pixels, le défaut ne se voit pas
  const screen1080 = webm('veille-ecran.webm', [...quadrants(36, { rate: 2, width: 1920, height: 1080 }), ...sine(36),
    '-vf', "select='lt(t,2)+gte(t,34)'", '-fps_mode', 'vfr', ...VP8, ...OPUS]);
  const cam = webm('veille-webcam.webm', [...webcamSource(36), '-vf', "select='lt(t,1)+gte(t,34)'", '-fps_mode', 'vfr', ...VP8]);
  const output = file('veille.mp4');
  const peak = await peakMemory('memoire-veille', { screen: screen1080, webcam: cam, output,
    job: job({ durationMs: 36000, hasAudio: true, maskPng,
      webcam: { x: 0, y: 0, w: 0.2, h: 0.2, shape: 'circle', mirror: true, offsetMs: 300 } }) });
  assert.equal(info(output).frames, 1080);
  // boîte webcam ronde en haut à gauche, 384x216 : jaune la 1re seconde puis figée, ensuite magenta/cyan (miroir)
  color(frame(output, 450), 120, 108, 'yellow');
  color(frame(output, 1060), 120, 108, 'magenta');
  color(frame(output, 1060), 264, 108, 'cyan');
  if (peak === null) return 'mémoire non mesurée';
  assert.ok(peak < 900, `pic mémoire ${peak} Mo`);
  return `pic mémoire ${peak} Mo`;
});

await test('zone très fine en vidéo : agrandie au minimum sans être déformée', () => {
  const screenSize = { width: 1920, height: 1080 };
  for (const [w, h] of [[4, 600], [600, 4]]) {
    const plan = planExport(validateJob(job({ height: 480, crop: { x: 0, y: 0, w: w / 1920, h: h / 1080 } })), screenSize);
    assert.ok(plan.width >= 16 && plan.height >= 16);
    assert.ok(Math.abs(plan.width / plan.height - plan.crop.w / plan.crop.h) / (plan.crop.w / plan.crop.h) < 0.05,
      `${plan.crop.w}x${plan.crop.h} devient ${plan.width}x${plan.height}`);
  }
});

await test('première image après le début du son : pas de décalage', async () => {
  // images de 1 s à 3 s seulement, son de 0 à 4 s ; le carré change à 2 s
  const late = webm('late.webm', [...quadrants(3), ...sine(4), '-vf', "select='gte(t,1)'", '-fps_mode', 'vfr',
    ...VP8, ...OPUS]);
  const { output, info: i } = await encode({ hasAudio: true }, { screen: late });
  assert.equal(i.frames, 120);
  color(frame(output, 0), 100, 60, 'red');
  color(frame(output, 55), 320, 180, 'black');
  color(frame(output, 65), 320, 180, 'yellow');
});

await test('son plus court que la durée (et vitesse 4) : complété par du silence', async () => {
  const short = webm('short.webm', [...quadrants(1), ...sine(1), ...VP8, ...OPUS]);
  const { info: i } = await encode({ hasAudio: true, speed: 4, durationMs: 8000 }, { screen: short });
  assert.ok(Math.abs(i.audioDuration - 2) < 0.06 && i.frames === 60, `${i.audioDuration} ${i.frames}`);
});

await test('résolution de l’écran modifiée en cours d’enregistrement', async () => {
  const small = webm('part1.webm', [...quadrants(1, { change: 9 }), ...VP8]);
  const big = webm('part2.webm', [...quadrants(1, { change: 0, width: 800, height: 600 }), ...VP8]);
  fs.writeFileSync(file('list.txt'), `file '${small}'\nfile '${big}'\n`);
  ff(['-f', 'concat', '-safe', '0', '-i', file('list.txt'), '-c', 'copy', '-f', 'webm', file('change.webm')]);
  const { output, info: i } = await encode({ durationMs: 2000 }, { screen: file('change.webm') });
  assert.deepEqual([i.width, i.height, i.frames], [640, 360, 60]);
  color(frame(output, 45), 320, 180, 'yellow');
  color(frame(output, 45), 500, 300, 'white');
});

await test('durée très courte à vitesse 16 : au moins une image', async () => {
  const { info: i } = await encode({ durationMs: 100, speed: 16, hasAudio: true });
  assert.equal(i.frames, 1);
});

await test('nom de fichier avec espaces, accents et apostrophe', async () => {
  const output = file("vidéo d'essai (1) é.mp4.partiel");
  await exportVideo({ ffmpeg: FFMPEG, screen, job: job({ durationMs: 500 }), output, workDir: dir });
  assert.ok(fs.statSync(output).size > 0);
});

await test('webcam et son absents : export quand même, avec avertissement', async () => {
  const silent = webm('silent.webm', [...quadrants(1), ...VP8]);
  fs.writeFileSync(file('empty.webm'), '');
  const { result, info: i } = await encode({ hasAudio: true, webcam: cam(), durationMs: 1000 },
    { screen: silent, webcam: file('empty.webm') });
  assert.equal(result.warnings.length, 2);
  assert.equal(i.audio, undefined);
});

await test('enregistrement vide ou ffmpeg absent : message clair, rien de créé', async () => {
  fs.writeFileSync(file('nothing.webm'), 'pas une vidéo');
  const output = file('none.mp4');
  await assert.rejects(exportVideo({ ffmpeg: FFMPEG, screen: file('nothing.webm'), job: job(), output, workDir: dir }),
    /vide ou illisible/);
  await assert.rejects(exportVideo({ ffmpeg: file('absent'), screen, job: job(), output, workDir: dir }),
    /ffmpeg introuvable/);
  assert.ok(!fs.existsSync(output));
});

await test('échec de ffmpeg en cours de route : sortie supprimée, source intacte', async () => {
  const size = fs.statSync(screen).size;
  await assert.rejects(exportVideo({ ffmpeg: FFMPEG, screen, job: job(), output: file('pas/de/dossier.mp4'), workDir: dir }),
    /ffmpeg a échoué/);
  assert.equal(fs.statSync(screen).size, size);
});

await test('annulation pendant l’encodage : ffmpeg arrêté, sortie supprimée, source intacte', async () => {
  const output = file('aborted.mp4');
  const size = fs.statSync(screen).size;
  const controller = new AbortController();
  const promise = exportVideo({ ffmpeg: FFMPEG, screen, job: job({ durationMs: 600000, height: 1080 }), output,
    workDir: dir, signal: controller.signal, onProgress: () => controller.abort() });
  await assert.rejects(promise, { name: 'AbortError' });
  assert.ok(!fs.existsSync(output));
  assert.equal(fs.statSync(screen).size, size);
});

await test('paramètres invalides refusés', () => {
  const bad = [
    { speed: 0.1 }, { speed: 17 }, { speed: '2' }, { speed: NaN }, { fps: 25 }, { durationMs: 0 },
    { durationMs: Infinity }, { crop: null }, { crop: { x: 0, y: 0, w: 0, h: 1 } },
    { crop: { x: 0, y: 0, w: '1;x', h: 1 } }, { height: 100000 }, { height: '720' },
    { maskPng: new Uint8Array(20) }, { webcam: cam({ shape: 'star' }) }, { webcam: cam({ offsetMs: 'a' }) },
  ];
  for (const patch of bad) assert.throws(() => validateJob(job(patch)), /invalide/, JSON.stringify(patch));
  const ok = validateJob(job({ crop: { x: 0.5, y: 0, w: 0.5000001, h: 1 }, webcam: cam({ x: 0.9 }) }));
  assert.ok(ok.crop.x + ok.crop.w <= 1 && ok.webcam.x + ok.webcam.w <= 1);
});

fs.rmSync(dir, { recursive: true, force: true });
console.log(`\n${passed} réussis, ${failed} en échec`);
process.exitCode = failed ? 1 : 0;
