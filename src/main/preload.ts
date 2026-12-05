import {contextBridge, ipcRenderer} from 'electron';
import type {EditorBridge} from '../shared.ts';

const bridge: EditorBridge = {
  preferences: () => ipcRenderer.invoke('editor:preferences'),
  pickDirectory: kind => ipcRenderer.invoke('editor:pick', kind),
  pickResource: kind => ipcRenderer.invoke('editor:pick-resource', kind),
  openProject: (paths, context) => ipcRenderer.invoke('editor:open', paths, context),
  setUiLanguage: language => ipcRenderer.invoke('editor:ui-language', language),
  setAppearance: appearance => ipcRenderer.invoke('editor:appearance', appearance),
  setUiScale: scale => ipcRenderer.invoke('editor:ui-scale', scale),
  setContext: (context, shortcuts, contentPath) => ipcRenderer.invoke('editor:context', context, shortcuts, contentPath),
  readLanguage: (project, filename) => ipcRenderer.invoke('editor:language', project, filename),
  readAsset: (project, path) => ipcRenderer.invoke('editor:asset', project, path),
  saveLanguage: (project, filename, revision, bytes) => ipcRenderer.invoke('editor:save', project, filename, revision, bytes),
  setDirty: dirty => ipcRenderer.send('editor:dirty', dirty),
  confirmDiscard: scope => ipcRenderer.invoke('editor:discard', scope),
};
contextBridge.exposeInMainWorld('editor', bridge);
