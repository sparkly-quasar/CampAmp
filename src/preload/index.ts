// Preload for CampAmp's own window: a narrow, typed bridge to the main process.

import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron';
import type { CampAmpApi } from '../shared/api.ts';

function subscribe<T>(channel: string, listener: (value: T) => void): () => void {
  const handler = (_event: IpcRendererEvent, value: T) => listener(value);
  ipcRenderer.on(channel, handler);
  return () => ipcRenderer.removeListener(channel, handler);
}

const api: CampAmpApi = {
  library: {
    get: () => ipcRenderer.invoke('library:get'),
    onChange: (listener) => subscribe('library:changed', listener),
    saveRelease: (release, playlistId, tracks) => ipcRenderer.invoke('library:save', release, playlistId, tracks),
    removeRelease: (url) => ipcRenderer.invoke('library:remove-release', url),
    clearSeen: () => ipcRenderer.invoke('library:clear-seen'),
    forgetSeen: (url) => ipcRenderer.invoke('library:forget-seen', url),
    setSettings: (settings) => ipcRenderer.invoke('library:settings', settings),
    exportAll: () => ipcRenderer.invoke('library:export'),
    import: () => ipcRenderer.invoke('library:import')
  },
  playlists: {
    create: (name) => ipcRenderer.invoke('playlist:create', name),
    rename: (id, name) => ipcRenderer.invoke('playlist:rename', id, name),
    remove: (id) => ipcRenderer.invoke('playlist:delete', id),
    removeEntries: (id, entryIds) => ipcRenderer.invoke('playlist:remove-entries', id, entryIds),
    moveEntry: (id, entryId, toIndex) => ipcRenderer.invoke('playlist:move-entry', id, entryId, toIndex),
    export: (id, format) => ipcRenderer.invoke('playlist:export', id, format),
    choose: () => ipcRenderer.invoke('playlist:choose')
  },
  browser: {
    navigate: (input) => ipcRenderer.invoke('browser:navigate', input),
    back: () => ipcRenderer.invoke('browser:back'),
    forward: () => ipcRenderer.invoke('browser:forward'),
    reload: () => ipcRenderer.invoke('browser:reload'),
    stop: () => ipcRenderer.invoke('browser:stop'),
    showBuy: () => ipcRenderer.invoke('browser:show-buy'),
    setBounds: (rect) => ipcRenderer.send('browser:bounds', rect),
    openExternal: (url) => ipcRenderer.invoke('browser:open-external', url),
    onState: (listener) => subscribe('browser:state', listener),
    onPage: (listener) => subscribe('browser:page', listener),
    getPage: () => ipcRenderer.invoke('browser:get-page')
  },
  player: {
    resolve: (url, force) => ipcRenderer.invoke('player:resolve', url, force),
    onCommand: (listener) => subscribe('player:command', listener)
  },
  menu: {
    releaseActions: (release) => ipcRenderer.invoke('menu:release', release)
  },
  onNavigate: (listener) => subscribe('app:navigate', listener),
  platform: process.platform
};

contextBridge.exposeInMainWorld('campamp', api);
