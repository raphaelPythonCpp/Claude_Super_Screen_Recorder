'use strict';
// Enregistrements en attente d'export : un dossier temporaire par session, les morceaux de
// MediaRecorder ajoutés dans l'ordre des appels. Sans dépendance à Electron.
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const TRACKS = ['screen', 'webcam'];
const MAX_CHUNK = 512 * 1024 * 1024;
const STALE_MS = 24 * 3600 * 1000;
const REMOVE = { recursive: true, force: true, maxRetries: 10, retryDelay: 100 };

function createStore(root) {
  const sessions = new Map();

  const get = (id) => {
    const session = sessions.get(id);
    if (!session) throw new Error('Enregistrement inconnu ou déjà supprimé');
    return session;
  };

  return {
    get,

    all: () => [...sessions.values()],

    async start() {
      await fs.promises.mkdir(root, { recursive: true });
      const dir = await fs.promises.mkdtemp(path.join(root, 'rec-'));
      const session = { id: crypto.randomUUID(), dir, files: {}, tail: {}, bytes: {} };
      for (const track of TRACKS) {
        session.files[track] = path.join(dir, `${track}.webm`);
        session.tail[track] = Promise.resolve();
        session.bytes[track] = 0;
      }
      sessions.set(session.id, session);
      return session.id;
    },

    // Aucune attente avant le chaînage : l'ordre des appels est celui du fichier. Après une erreur
    // d'écriture, les morceaux suivants sont refusés (le fichier garde un début lisible).
    write(id, track, data) {
      const session = get(id);
      if (!TRACKS.includes(track)) throw new Error('Piste inconnue');
      if (!(data instanceof Uint8Array) || data.byteLength > MAX_CHUNK) throw new Error('Morceau invalide');
      const chunk = Buffer.from(data.buffer, data.byteOffset, data.byteLength);
      const written = session.tail[track].then(async () => {
        try {
          await fs.promises.appendFile(session.files[track], chunk);
        } catch (error) {
          throw new Error(`Écriture de l'enregistrement impossible (disque plein ?) : ${error.message}`);
        }
        session.bytes[track] += chunk.length;
      });
      session.tail[track] = written;
      written.catch(() => {});
      return written;
    },

    async flush(id) {
      await Promise.allSettled(Object.values(get(id).tail));
    },

    // Sans effet si la session n'existe plus.
    async remove(id) {
      const session = sessions.get(id);
      if (!session) return;
      sessions.delete(id);
      await Promise.allSettled(Object.values(session.tail));
      await fs.promises.rm(session.dir, REMOVE).catch(() => {});
    },

    removeAllSync() {
      for (const session of sessions.values()) {
        try { fs.rmSync(session.dir, REMOVE); } catch { /* repris au prochain démarrage */ }
      }
      sessions.clear();
    },

    // Y a-t-il des images qui seraient perdues en quittant ?
    unsaved() {
      return [...sessions.values()].some((session) => session.bytes.screen > 0 && !session.rawSaved);
    },

    // Dossiers laissés par un arrêt brutal, après un jour (le temps de les récupérer à la main).
    async removeStale(now = Date.now()) {
      const entries = await fs.promises.readdir(root, { withFileTypes: true }).catch(() => []);
      for (const entry of entries) {
        if (!entry.isDirectory() || !entry.name.startsWith('rec-')) continue;
        const dir = path.join(root, entry.name);
        try {
          const paths = [dir, ...(await fs.promises.readdir(dir)).map((name) => path.join(dir, name))];
          const stats = await Promise.all(paths.map((p) => fs.promises.stat(p)));
          if (now - Math.max(...stats.map((s) => s.mtimeMs)) > STALE_MS) await fs.promises.rm(dir, REMOVE);
        } catch { /* dossier occupé ou déjà parti */ }
      }
    },
  };
}

module.exports = { createStore };
