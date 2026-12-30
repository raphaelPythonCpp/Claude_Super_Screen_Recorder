'use strict';
// Toute l'interface des fenêtres (voir ARCHITECTURE.md). Le processus principal vérifie quelle
// fenêtre appelle : exposer la même liste partout ne donne pas plus de droits.
const { contextBridge, ipcRenderer } = require('electron');

async function invoke(channel, ...args) {
  try {
    return await ipcRenderer.invoke(channel, ...args);
  } catch (error) {
    // sans le préfixe technique « Error invoking remote method ... »
    throw new Error(String(error.message).replace(/^Error invoking remote method '[^']*': (?:\w*Error: )?/, ''));
  }
}

// Rend une fonction de désabonnement.
function subscribe(channel, callback) {
  const listener = (_event, value) => callback(value);
  ipcRenderer.on(channel, listener);
  return () => { ipcRenderer.removeListener(channel, listener); };
}

contextBridge.exposeInMainWorld('api', {
  // fenêtre principale
  getDisplays: () => invoke('getDisplays'),
  setTheme: (theme) => invoke('setTheme', theme),
  selectRegion: (options) => invoke('selectRegion', options),
  screenshot: (displayId) => invoke('screenshot', displayId),
  openEditor: (png) => invoke('openEditor', png),
  prepareCapture: (options) => invoke('prepareCapture', options),
  recStart: () => invoke('recStart'),
  recWrite: (id, track, bytes) => invoke('recWrite', id, track, bytes),
  recExport: (id, job) => invoke('recExport', id, job),
  recDiscard: (id) => invoke('recDiscard', id),
  onExportProgress: (callback) => subscribe('exportProgress', callback),
  showDrawOverlay: (region) => invoke('showDrawOverlay', region),
  hideDrawOverlay: () => invoke('hideDrawOverlay'),
  onDrawClosed: (callback) => subscribe('drawClosed', callback),
  showInFolder: (path) => invoke('showInFolder', path),

  // sélection de la zone
  getSelectOptions: () => invoke('getSelectOptions'),
  selectDone: (region) => invoke('selectDone', region),

  // pinceau en direct
  getDrawRegion: () => invoke('getDrawRegion'),
  setBrush: (brush) => invoke('setBrush', brush),
  onBrush: (callback) => subscribe('brush', callback),
  drawCommand: (command) => invoke('drawCommand', command),
  onDrawCommand: (callback) => subscribe('drawCommand', callback),

  // éditeur
  getEditorImage: () => invoke('getEditorImage'),
  editorChanged: () => invoke('editorChanged'),
  savePng: (png) => invoke('savePng', png),
  copyPng: (png) => invoke('copyPng', png),
});
