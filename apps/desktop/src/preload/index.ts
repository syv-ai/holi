import { contextBridge, ipcRenderer, webUtils, type IpcRendererEvent } from 'electron'

function pushChannel<T>(channel: string) {
  const subscribers = new Set<(payload: T) => void>()
  ipcRenderer.on(channel, (_e: IpcRendererEvent, payload: T) => {
    for (const cb of subscribers) cb(payload)
  })
  return (cb: (payload: T) => void) => {
    subscribers.add(cb)
    return () => void subscribers.delete(cb)
  }
}

const onSnapshot = pushChannel<{ remote: string; snapshot: unknown }>('vault:snapshot')

const onSyncState = pushChannel<{ remote: string; state: unknown }>('vault:sync')

const onHeldBack = pushChannel<{ remote: string; files: unknown }>('vault:heldback')

const onCommitted = pushChannel<{ remote: string; paths: string[] | null }>('vault:committed')

const onCommitAuthors = pushChannel<{ remote: string }>('vault:authors')

const onSkillsUpdated = pushChannel<unknown>('vault:skills')

const onFlushRequest = pushChannel<{ id: string; purpose?: 'window-close' }>('vault:flush')
const onFlushCancelled = pushChannel<{ id: string }>('vault:flush-cancel')

const onOpen = pushChannel<{
  remote: string
  path: string
  heading?: string
  kind?: 'directory'
  focus?: boolean
  requestId?: string
  provenance?: 'displayed-only' | 'user'
}>('vault:open')
const onNavigate = pushChannel<{
  remote: string
  plugin: string
  name: string
  payload: unknown
  provenance?: 'displayed-only' | 'user'
}>('vault:navigate')

const onLocate = pushChannel<{ id: string; remote: string; path: string }>('vault:locate')

const pluginChannels = new Map<string, ReturnType<typeof pushChannel<unknown>>>()
function onPlugin(id: string, cb: (event: unknown) => void): () => void {
  let channel = pluginChannels.get(id)
  if (channel === undefined) {
    channel = pushChannel<unknown>(`plugin:${id}`)
    pluginChannels.set(id, channel)
  }
  return channel(cb)
}

const onTestOnboarding = pushChannel<void>('dev:test-onboarding')

const onMenuCommand = pushChannel<string>('menu:command')

const onUpdateStatus = pushChannel<unknown>('updates:status')

const onActivityEntry = pushChannel<unknown>('activity:entry')
const onLogEntry = pushChannel<unknown>('logs:entry')

const onTerminalData = pushChannel<unknown>('terminal:data')
const onTerminalExit = pushChannel<unknown>('terminal:exit')
const onTerminalContext = pushChannel<unknown>('terminal:context')

const onFullScreen = pushChannel<boolean>('window:fullscreen')
const onVisible = pushChannel<boolean>('window:visible')

contextBridge.exposeInMainWorld('holi', {
  trpc: (op: unknown) => ipcRenderer.invoke('holi:trpc', op),
  vault: {
    onSnapshot,
    onSyncState,
    onHeldBack,
    onCommitted,
    onCommitAuthors,
    onSkillsUpdated,
    onFlushRequest,
    onFlushCancelled,
    flushDone: (id: string, error?: string) => ipcRenderer.send('vault:flush-done', id, error),
    onOpen,
    onNavigate,
    openReady: () => ipcRenderer.send('vault:open-ready'),
    canOpen: (id: string): Promise<boolean> => ipcRenderer.invoke('vault:open-admit', id),
    openDone: (id: string, error?: string) => ipcRenderer.send('vault:opened', { id, error }),
    onLocate,
    located: (answer: unknown) => ipcRenderer.send('vault:located', answer),
  },
  plugin: {
    on: onPlugin,
    send: (id: string, event: { remote: string; name: string; payload: unknown }) =>
      ipcRenderer.send(`plugin:${id}`, event),
  },
  dev: {
    onTestOnboarding,
  },
  menu: {
    onCommand: onMenuCommand,
  },
  updates: {
    onStatus: onUpdateStatus,
  },
  window: {
    onFullScreen,
    onVisible,
    isVisible: (): Promise<boolean> => ipcRenderer.invoke('window:is-visible'),
  },
  activity: {
    onEntry: onActivityEntry,
  },
  logs: {
    onEntry: onLogEntry,
  },
  terminal: {
    onData: onTerminalData,
    onExit: onTerminalExit,
    onContext: onTerminalContext,
  },
  openExternal: (url: string) => ipcRenderer.invoke('holi:openExternal', url),
  openPath: (path: string) => ipcRenderer.invoke('holi:openPath', path),
  pathForFile: (file: File): string => webUtils.getPathForFile(file),
  startDrag: (paths: string[]) => ipcRenderer.send('holi:startDrag', paths),
  setAppearance: (scheme: 'light' | 'dark' | 'system') =>
    ipcRenderer.send('holi:appearance', scheme),
  setDockIcon: (pngDataUrl: string) => ipcRenderer.send('holi:dockIcon', pngDataUrl),
  setVimKeyRepeat: (vim: boolean) => ipcRenderer.send('holi:vimKeyRepeat', vim),
  showSaveDialog: (input: {
    remote: string
    path: string
    extension: string
    filterName: string
  }): Promise<string | null> => ipcRenderer.invoke('holi:showSaveDialog', input),
  chooseFolder: (): Promise<string | null> => ipcRenderer.invoke('holi:chooseFolder'),
})
