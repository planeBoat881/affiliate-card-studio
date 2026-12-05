import { contextBridge, ipcRenderer } from 'electron';
import type { StudioApi } from '../shared/model.js';
const api: StudioApi = {
  getState: () => ipcRenderer.invoke('studio:state'),
  saveDraft: input => ipcRenderer.invoke('studio:save', input),
  duplicateDraft: id => ipcRenderer.invoke('studio:duplicate', id),
  deleteDraft: id => ipcRenderer.invoke('studio:delete', id),
  stopVersion: code => ipcRenderer.invoke('studio:stop', code),
  setOrigin: origin => ipcRenderer.invoke('studio:origin', origin),
  importImage: () => ipcRenderer.invoke('studio:import'),
  readImage: (hash, kind) => ipcRenderer.invoke('studio:image', hash, kind),
  exportSite: ids => ipcRenderer.invoke('studio:export', ids),
  exportBootstrap: () => ipcRenderer.invoke('studio:bootstrap'),
  copyText: text => ipcRenderer.invoke('studio:copy', text),
  openFolder: kind => ipcRenderer.invoke('studio:folder', kind),
  revealLatestExport: () => ipcRenderer.invoke('studio:reveal'),
  createBackup: () => ipcRenderer.invoke('studio:backup-create'),
  listBackups: () => ipcRenderer.invoke('studio:backup-list'),
  restoreBackup: name => ipcRenderer.invoke('studio:backup-restore', name),
};
contextBridge.exposeInMainWorld('studio', Object.freeze(api));
