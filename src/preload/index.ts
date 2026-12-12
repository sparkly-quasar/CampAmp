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
  account: {
    link: (username) => ipcRenderer.invoke('account:link', username),
    unlink: () => ipcRenderer.invoke('account:unlink'),
    sync: (tab) => ipcRenderer.invoke('account:sync', tab),
    stopSync: () => ipcRenderer.invoke('account:sync-stop'),
    quickSync: () => ipcRenderer.invoke('account:quick-sync'),
    syncState: () => ipcRenderer.invoke('account:sync-state'),
    onSync: (listener) => subscribe('sync:state', listener)
  },
  local: {
    state: () => ipcRenderer.invoke('local:state'),
    onChange: (listener) => subscribe('local:changed', listener),
    addFolder: () => ipcRenderer.invoke('local:add-folder'),
    addAppleMusic: () => ipcRenderer.invoke('local:add-apple-music'),
    remove: (id) => ipcRenderer.invoke('local:remove', id),
    rescan: (id) => ipcRenderer.invoke('local:rescan', id),
    files: (url) => ipcRenderer.invoke('local:files', url)
  },
  downloads: {
    state: () => ipcRenderer.invoke('downloads:state'),
    onChange: (listener) => subscribe('downloads:changed', listener),
    queue: (urls) => ipcRenderer.invoke('downloads:queue', urls),
    stop: () => ipcRenderer.invoke('downloads:stop'),
    clearFinished: () => ipcRenderer.invoke('downloads:clear'),
    retryFailed: () => ipcRenderer.invoke('downloads:retry'),
    setFormat: (format) => ipcRenderer.invoke('downloads:set-format', format),
    chooseFolder: () => ipcRenderer.invoke('downloads:choose-folder'),
    openFolder: (folder) => ipcRenderer.invoke('downloads:open-folder', folder)
  },
  playlists: {
    create: (name, kind) => ipcRenderer.invoke('playlist:create', name, kind),
    addMany: (id, urls) => ipcRenderer.invoke('playlist:add-many', id, urls),
    removeOwned: (id) => ipcRenderer.invoke('playlist:remove-owned', id),
    rename: (id, name) => ipcRenderer.invoke('playlist:rename', id, name),
    remove: (id) => ipcRenderer.invoke('playlist:delete', id),
    removeEntries: (id, entryIds) => ipcRenderer.invoke('playlist:remove-entries', id, entryIds),
    moveEntry: (id, entryId, toIndex) => ipcRenderer.invoke('playlist:move-entry', id, entryId, toIndex),
    export: (id, format) => ipcRenderer.invoke('playlist:export', id, format),
    choose: (kind) => ipcRenderer.invoke('playlist:choose', kind)
  },
  bandcamp: {
    importCurrent: () => ipcRenderer.invoke('bandcamp:import-current'),
    linkCurrent: (id) => ipcRenderer.invoke('bandcamp:link-current', id),
    unlink: (id) => ipcRenderer.invoke('bandcamp:unlink', id),
    openPlaylists: () => ipcRenderer.invoke('bandcamp:open-playlists'),
    syncPlaylists: () => ipcRenderer.invoke('bandcamp:sync-playlists'),
    copyText: (text) => ipcRenderer.invoke('app:copy-text', text)
  },
  browser: {
    navigate: (input) => ipcRenderer.invoke('browser:navigate', input),
    signIn: () => ipcRenderer.invoke('browser:sign-in'),
    home: () => ipcRenderer.invoke('browser:home'),
    back: () => ipcRenderer.invoke('browser:back'),
    forward: () => ipcRenderer.invoke('browser:forward'),
    reload: () => ipcRenderer.invoke('browser:reload'),
    stop: () => ipcRenderer.invoke('browser:stop'),
    showBuy: () => ipcRenderer.invoke('browser:show-buy'),
    buy: (url) => ipcRenderer.invoke('browser:buy', url),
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
  onNotice: (listener) => subscribe('app:notice', listener),
  platform: process.platform
};

contextBridge.exposeInMainWorld('campamp', api);
