// Flux de l'écran, mélange et niveaux des sons, enregistrement de l'écran envoyé au processus principal.
(() => {
  'use strict';

  const CAPTURE_TIMEOUT = 15000;
  const START_TIMEOUT = 10000;

  // Rejette si la réponse tarde trop ; `late` reçoit une valeur arrivée après coup.
  function within(promise, ms, message, late) {
    return new Promise((resolve, reject) => {
      let expired = false;
      const timer = setTimeout(() => {
        expired = true;
        reject(Object.assign(new Error(message), { name: 'TimeoutError' }));
      }, ms);
      promise.then((value) => {
        clearTimeout(timer);
        if (!expired) resolve(value);
        else if (late) late(value);
      }, (error) => {
        clearTimeout(timer);
        reject(error);
      });
    });
  }

  // Sans ces réglages, Chromium traite le son du PC comme une voix : mono, atténué, musique « débruitée ».
  const SYSTEM_AUDIO = { echoCancellation: false, noiseSuppression: false, autoGainControl: false, channelCount: 2 };

  // ---------- Écran ----------

  // prepareCapture vaut pour le « prochain » getDisplayMedia : les demandes passent une par une.
  let queue = Promise.resolve();

  function getDisplay({ displayId, systemAudio, fps }) {
    const run = queue.then(() => within((async () => {
      await window.api.prepareCapture({ displayId, systemAudio });
      return navigator.mediaDevices.getDisplayMedia({
        video: { frameRate: { ideal: fps, max: fps } },
        audio: systemAudio ? { ...SYSTEM_AUDIO } : false,
      });
    })(), CAPTURE_TIMEOUT, 'La capture de l’écran ne répond pas. Réessayez, ou relancez l’application.',
    (stream) => stream.getTracks().forEach((t) => t.stop())));
    queue = run.catch(() => {});
    return run;
  }

  // Attend la première image (au plus 1 s), pour que les deux vidéos partent ensemble.
  async function firstFrame(stream) {
    const video = document.createElement('video');
    video.muted = true;
    const ready = new Promise((resolve) => {
      video.onloadeddata = resolve;
      setTimeout(resolve, 1000);
    });
    video.srcObject = stream;
    video.play().catch(() => {});
    await ready;
    video.srcObject = null;
  }

  // ---------- Sons ----------

  const sources = {}; // 'system' | 'mic' → {node, gain, analyser, data}
  const volumes = { system: 1, mic: 1 };
  let context = null;
  let live = null; // { destination, used } : la piste son de la vidéo en cours

  // Pendant une vidéo, un son activé rejoint la piste ; coupé, il la quitte.
  function feed(source) {
    if (!live) return;
    source.gain.connect(live.destination);
    live.used = true;
  }

  function setSource(kind, stream) {
    const old = sources[kind];
    if (old) {
      old.node.disconnect();
      old.gain.disconnect();
      delete sources[kind];
    }
    if (!stream) return;
    context = context || new AudioContext({ sampleRate: 48000 });
    context.resume();
    const node = context.createMediaStreamSource(stream);
    const gain = context.createGain();
    const analyser = context.createAnalyser();
    gain.gain.value = volumes[kind];
    analyser.fftSize = 4096; // couvre presque tout l’intervalle entre deux affichages
    node.connect(gain).connect(analyser);
    sources[kind] = { stream, node, gain, analyser, data: new Float32Array(analyser.fftSize) };
    feed(sources[kind]);
  }

  // Après un démarrage bloqué : un contexte audio neuf (son horloge peut rester figée).
  function resetAudio() {
    if (!context) return;
    const open = Object.entries(sources).map(([kind, s]) => [kind, s.stream]);
    for (const [kind] of open) setSource(kind, null);
    context.close().catch(() => {});
    context = null;
    for (const [kind, stream] of open) setSource(kind, stream);
  }

  function setVolume(kind, value) {
    volumes[kind] = value;
    if (sources[kind]) sources[kind].gain.gain.value = value;
  }

  // Niveau de 0 à 1 (échelle en décibels, -60 dB = 0).
  function level(kind) {
    const source = sources[kind];
    if (!source) return 0;
    source.analyser.getFloatTimeDomainData(source.data);
    let sum = 0;
    for (const v of source.data) sum += v * v;
    const db = 10 * Math.log10(sum / source.data.length || 1e-12);
    return Math.min(1, Math.max(0, 1 + db / 60));
  }

  // La piste son de la vidéo : toujours présente (muette sans source), pour pouvoir activer un son en route.
  function mix() {
    context = context || new AudioContext({ sampleRate: 48000 });
    context.resume();
    const current = { destination: context.createMediaStreamDestination(), used: false };
    // sans rien de branché, la piste n'émet aucune donnée et MediaRecorder attend sans rien écrire
    const silence = context.createConstantSource();
    silence.offset.value = 0;
    silence.connect(current.destination);
    silence.start();
    live = current;
    Object.values(sources).forEach(feed);
    return {
      track: current.destination.stream.getAudioTracks()[0],
      get used() { return current.used; }, // faux : aucun son n'a été activé
      close() {
        if (live === current) live = null;
        silence.stop();
        silence.disconnect();
        for (const s of Object.values(sources)) {
          try { s.gain.disconnect(current.destination); } catch { /* source branchée après */ }
        }
        current.destination.stream.getTracks().forEach((t) => t.stop());
      },
    };
  }

  // ---------- Enregistrement ----------

  // H.264 (encodé par la carte graphique quand c'est possible) puis VP8, le moins coûteux en logiciel.
  function mimeType(width, height, audio) {
    const codecs = [];
    if (width * height <= 4096 * 2304) codecs.push('h264'); // au-delà, hors limites du H.264
    codecs.push('vp8');
    return codecs
      .map((c) => `video/webm;codecs=${c}${audio ? ',opus' : ''}`)
      .find((t) => MediaRecorder.isTypeSupported(t)) || 'video/webm';
  }

  // Débit large : la vidéo est réencodée à l'export.
  const bitrate = (width, height, fps) => Math.round(Math.min(80e6, Math.max(4e6, width * height * fps * 0.15)));

  function createTrack(id, kind, stream, options, onError) {
    const recorder = new MediaRecorder(stream, options);
    let writes = Promise.resolve();
    let failed = false;

    const fail = (error) => {
      if (failed) return;
      failed = true;
      onError(kind, error);
    };
    let startedAt = 0;
    const started = new Promise((resolve, reject) => {
      recorder.onstart = resolve;
      recorder.onerror = (e) => {
        const error = e.error || new Error('Erreur de l’enregistreur');
        reject(error);
        fail(error);
      };
    });
    const stopped = new Promise((resolve) => { recorder.onstop = resolve; });

    recorder.ondataavailable = (e) => {
      if (!e.data.size) return;
      writes = writes.then(async () => {
        if (failed) return;
        await window.api.recWrite(id, kind, new Uint8Array(await e.data.arrayBuffer()));
      }).catch(fail);
    };

    return {
      recorder,
      started,
      get startedAt() { return startedAt; },
      // La vidéo commence à l'appel de start() ; l'événement « start » arrive bien plus tard.
      start() {
        startedAt = performance.now();
        recorder.start(1000);
      },
      pause() { if (recorder.state === 'recording') recorder.pause(); },
      resume() { if (recorder.state === 'paused') recorder.resume(); },
      async stop() {
        if (recorder.state !== 'inactive') recorder.stop();
        await stopped;
        await writes;
      },
    };
  }

  // options : {displayId, fps, systemAudio, onError(kind, error), onEnded(), onAudioEnded() : le son du PC
  // s'est coupé}. La webcam n'a pas de piste : sa vignette est à l'écran, donc filmée.
  async function start({ displayId, fps, systemAudio, onError, onEnded, onAudioEnded }) {
    const screen = await getDisplay({ displayId, systemAudio, fps });
    const tracks = [];
    let audio = null;
    let id = null;
    let loopback = null;

    const release = () => {
      screen.getTracks().forEach((t) => t.stop());
      if (audio) audio.close();
      if (systemAudio) setSource('system', null);
    };

    try {
      const video = screen.getVideoTracks()[0];
      if (systemAudio) {
        const found = screen.getAudioTracks();
        if (!found.length) throw new Error('Le son du PC n’est pas disponible.');
        [loopback] = found;
        setSource('system', new MediaStream(found));
      }
      audio = mix();
      await firstFrame(screen);

      const { width = 1920, height = 1080 } = video.getSettings();
      id = await window.api.recStart();
      tracks.push(createTrack(id, 'screen', new MediaStream([video, audio.track]), {
        mimeType: mimeType(width, height, true),
        videoBitsPerSecond: bitrate(width, height, fps),
        audioBitsPerSecond: 192000,
      }, onError));
      tracks.forEach((t) => t.start());
      let activeMs = 0;
      let since = tracks[0].startedAt;
      // échoue si un encodeur refuse de démarrer, ou ne répond jamais
      await within(Promise.all(tracks.map((t) => t.started)), START_TIMEOUT,
        'L’enregistrement n’a pas démarré. Réessayez ; si cela continue, relancez l’application.');
      video.addEventListener('ended', onEnded);
      if (video.readyState === 'ended') onEnded(); // arrêtée pendant le démarrage
      if (loopback) {
        loopback.addEventListener('ended', onAudioEnded);
        if (loopback.readyState === 'ended') onAudioEnded();
      }

      const elapsed = () => activeMs + (since === null ? 0 : performance.now() - since);

      return {
        id,
        width,
        height,
        get hasAudio() { return audio.used; },
        elapsed,
        get paused() { return since === null; },
        pause() {
          if (since === null) return;
          tracks.forEach((t) => t.pause());
          activeMs = elapsed();
          since = null;
        },
        resume() {
          if (since !== null) return;
          tracks.forEach((t) => t.resume());
          since = performance.now();
        },
        // Rend la durée hors pauses, une fois tous les morceaux écrits.
        async stop() {
          const durationMs = Math.round(elapsed());
          activeMs = durationMs;
          since = null;
          video.removeEventListener('ended', onEnded);
          if (loopback) loopback.removeEventListener('ended', onAudioEnded);
          await Promise.all(tracks.map((t) => t.stop()));
          release();
          return durationMs;
        },
      };
    } catch (error) {
      // un enregistreur bloqué peut ne jamais confirmer son arrêt
      await Promise.all(tracks.map((t) => within(t.stop(), 3000, 'arrêt').catch(() => {})));
      release();
      if (error.name === 'TimeoutError') resetAudio();
      if (id !== null) await window.api.recDiscard(id).catch(() => {});
      throw error;
    }
  }

  window.Recorder = { getDisplay, setSource, setVolume, level, start, within, CAPTURE_TIMEOUT };
})();
