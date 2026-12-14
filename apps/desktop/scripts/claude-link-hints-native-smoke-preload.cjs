const { contextBridge, ipcRenderer } = require('electron')
contextBridge.exposeInMainWorld('claudeReplayBridge', {
  isolation: { sandbox: process.sandboxed, contextIsolation: process.contextIsolated },
  captures: () => ipcRenderer.invoke('claude-replay:captures'),
  openExternal: (url) => ipcRenderer.invoke('claude-replay:external', url),
})
