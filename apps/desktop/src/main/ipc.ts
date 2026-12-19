import type { AnyRouter } from '@trpc/server'
import { app, BrowserWindow, dialog, ipcMain, nativeImage, nativeTheme, shell } from 'electron'
import { isDockIconPng } from './dock-icon'
import { followVimKeyRepeat } from './press-and-hold'
import { unauthorizedApplicationSender } from './application-sender'
import type { FlushChannel } from './flush'
import { basename, dirname, join } from 'node:path'
import { vaultRelPath } from '@holi/shared'
import { callProcedure, toEnvelope, type TrpcEnvelope, type TrpcOp } from './trpc-call'

const DRAG_ICON = nativeImage.createFromDataURL(
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
)

export function registerIpc(deps: {
  router: AnyRouter
  rootFor: (remote: string) => Promise<string | null>
  authorizeSender: (event: Electron.IpcMainInvokeEvent | Electron.IpcMainEvent) => boolean
}): void {
  ipcMain.handle('holi:trpc', (event, op: TrpcOp): Promise<TrpcEnvelope> => {
    if (!deps.authorizeSender(event)) {
      return toEnvelope(Promise.reject(unauthorizedApplicationSender()))
    }
    return toEnvelope(callProcedure(deps.router, op))
  })

  ipcMain.handle('holi:openExternal', async (event, url: unknown) => {
    if (!deps.authorizeSender(event)) throw unauthorizedApplicationSender()
    if (typeof url !== 'string' || !/^(https?:\/\/|mailto:)/i.test(url)) return
    await shell.openExternal(url)
  })

  ipcMain.handle('holi:openPath', (event, path: string) => {
    if (!deps.authorizeSender(event)) throw unauthorizedApplicationSender()
    shell.showItemInFolder(path)
  })

  ipcMain.on('holi:appearance', (event, scheme: unknown) => {
    if (!deps.authorizeSender(event)) return
    if (scheme === 'light' || scheme === 'dark' || scheme === 'system') {
      nativeTheme.themeSource = scheme
    }
  })

  ipcMain.on('holi:vimKeyRepeat', (event, vim: unknown) => {
    if (!deps.authorizeSender(event)) return
    if (typeof vim === 'boolean') followVimKeyRepeat(vim)
  })

  ipcMain.on('holi:dockIcon', (event, pngDataUrl: unknown) => {
    if (!deps.authorizeSender(event)) return
    if (!app.dock || !isDockIconPng(pngDataUrl)) return
    const image = nativeImage.createFromDataURL(pngDataUrl)
    if (!image.isEmpty()) app.dock.setIcon(image)
  })

  ipcMain.on('holi:startDrag', (event, paths: string[]) => {
    if (!deps.authorizeSender(event)) return
    if (paths.length === 0) return
    event.sender.startDrag({ files: paths, file: paths[0]!, icon: DRAG_ICON })
  })

  ipcMain.handle(
    'holi:showSaveDialog',
    async (
      event,
      input: { remote: string; path: string; extension: string; filterName: string },
    ): Promise<string | null> => {
      if (!deps.authorizeSender(event)) throw unauthorizedApplicationSender()
      if (!/^[a-z0-9]+$/i.test(input.extension)) {
        throw new Error(`not a file extension: ${input.extension}`)
      }
      const win = BrowserWindow.fromWebContents(event.sender)
      const name = basename(input.path).replace(/\.[^.]+$/, '') + '.' + input.extension
      const root = await deps.rootFor(input.remote).catch(() => null)
      let dir = app.getPath('downloads')
      try {
        if (root !== null) dir = join(root, dirname(vaultRelPath(input.path)))
      } catch {}
      const opts = {
        defaultPath: join(dir, name),
        filters: [{ name: input.filterName, extensions: [input.extension] }],
      }
      const result = win
        ? await dialog.showSaveDialog(win, opts)
        : await dialog.showSaveDialog(opts)
      return result.canceled || result.filePath === undefined ? null : result.filePath
    },
  )

  ipcMain.handle('holi:chooseFolder', async (event): Promise<string | null> => {
    if (!deps.authorizeSender(event)) throw unauthorizedApplicationSender()
    const win = BrowserWindow.fromWebContents(event.sender)
    const opts = { properties: ['openDirectory' as const, 'createDirectory' as const] }
    const result = win ? await dialog.showOpenDialog(win, opts) : await dialog.showOpenDialog(opts)
    return result.canceled ? null : (result.filePaths[0] ?? null)
  })
}

export function listenForPluginMessages(
  channel: string,
  handler: (message: unknown) => void,
  authorizeSender: (event: Electron.IpcMainEvent) => boolean,
): () => void {
  const listener = (event: Electron.IpcMainEvent, message: unknown) => {
    if (authorizeSender(event)) handler(message)
  }
  ipcMain.on(channel, listener)
  return () => void ipcMain.removeListener(channel, listener)
}

export function createRendererFlushChannel(
  win: BrowserWindow | null,
  authorizeSender: (event: Electron.IpcMainEvent) => boolean,
  purpose?: 'window-close',
): FlushChannel {
  const target = win !== null && !win.isDestroyed() ? win : null
  const contents = target?.webContents ?? null
  let requestId: string | undefined
  let done: ((id: string, error?: string) => void) | undefined
  return {
    onDone(cb) {
      done = cb
      if (target === null)
        return () => {
          done = undefined
        }
      const listener = (event: Electron.IpcMainEvent, id: string, error?: string) => {
        if (!authorizeSender(event) || event.sender !== contents) return
        if (typeof id !== 'string' || (error !== undefined && typeof error !== 'string')) return
        cb(id, error)
      }
      ipcMain.on('vault:flush-done', listener)
      return () => ipcMain.removeListener('vault:flush-done', listener)
    },
    send(id) {
      requestId = id
      if (target === null) queueMicrotask(() => done?.(id))
      else target.webContents.send('vault:flush', { id, ...(purpose ? { purpose } : {}) })
    },
    cancel(id = requestId) {
      if (target !== null && !target.isDestroyed() && id !== undefined) {
        target.webContents.send('vault:flush-cancel', { id })
      }
    },
  }
}
