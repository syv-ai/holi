import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { app, session, WebContentsView, type BrowserWindow } from 'electron'
import { createMdxExecutionProgram } from './mdx-execution-program'
import type {
  MdxExecutionBounds,
  MdxExecutionHost,
  MdxExecutionPresentation,
} from './mdx-execution-contract'

const ORIGIN = 'https://mdx-execution.invalid'
app.commandLine.appendSwitch('force-webrtc-ip-handling-policy', 'disable_non_proxied_udp')

export function createMdxExecutionHost(getWindow: () => BrowserWindow | null): MdxExecutionHost {
  const active = new Set<() => Promise<void>>()
  let closing = false
  const asset = (name: string) => join(app.getAppPath(), 'out', 'mdx-runtime', name)
  return {
    async create({ graph, bounds, signal, current }) {
      if (closing || signal.aborted || !current())
        throw new Error('MDX execution is no longer current')
      const owner = getWindow()
      if (!owner || owner.isDestroyed()) throw new Error('MDX execution owner is unavailable')
      const ses = session.fromPartition(`mdx-execution-${randomUUID()}`, { cache: false })
      const contentsView = new WebContentsView({
        webPreferences: {
          session: ses,
          sandbox: true,
          contextIsolation: true,
          nodeIntegration: false,
          webSecurity: true,
          javascript: true,
        },
      })
      const contents = contentsView.webContents
      let live = true
      let added = false
      let resolveClosed!: () => void
      let aborted = () => {}
      let documentUrl = ''
      let bootstrap = ''
      let resources = new Map<string, { bytes: Buffer; mime: string }>()
      let removeRequestHandler = () => {}
      let onOwnerClosed = () => {}
      const closed = new Promise<void>((resolve) => (resolveClosed = resolve))
      const drain = async () => {
        if (!live) return closed
        live = false
        if (added && !owner.isDestroyed()) owner.contentView.removeChildView(contentsView)
        added = false
        if (!contents.isDestroyed()) contents.destroy()
        const failures: unknown[] = []
        for (const cleanup of [
          () => ses.clearStorageData(),
          () => ses.clearCache(),
          () => ses.closeAllConnections(),
        ]) {
          try {
            await cleanup()
          } catch (error) {
            failures.push(error)
          }
        }
        signal.removeEventListener('abort', aborted)
        owner.removeListener('closed', onOwnerClosed)
        removeRequestHandler()
        ses.setPermissionRequestHandler(null)
        ses.setPermissionCheckHandler(null)
        ses.removeAllListeners('will-download')
        ses.protocol.unhandle('https')
        active.delete(drain)
        resolveClosed()
        if (failures.length) console.error('MDX execution cleanup failed', failures)
      }
      active.add(drain)
      const valid = () => live && !closing && !signal.aborted && current() && !owner.isDestroyed()
      contents.setWindowOpenHandler(() => ({ action: 'deny' }))
      contents.on('will-navigate', (event) => event.preventDefault())
      contents.on('will-redirect', (event) => event.preventDefault())
      contents.on('will-frame-navigate', (event, details) => {
        if (details.url !== documentUrl) event.preventDefault()
      })
      contents.on('will-attach-webview', (event) => event.preventDefault())
      contents.on('render-process-gone', () => {
        void drain()
      })
      contents.once('destroyed', () => {
        void drain()
      })
      onOwnerClosed = () => {
        void drain()
      }
      owner.once('closed', onOwnerClosed)
      ses.setPermissionRequestHandler((_wc, _permission, callback) => callback(false))
      ses.setPermissionCheckHandler(() => false)
      ses.on('will-download', (event) => event.preventDefault())
      const onBeforeRequest = (
        details: Electron.OnBeforeRequestListenerDetails,
        callback: (response: { cancel: boolean }) => void,
      ) => {
        const allowed =
          valid() &&
          details.webContentsId === contents.id &&
          details.method === 'GET' &&
          (details.url === documentUrl
            ? details.resourceType === 'mainFrame'
            : details.resourceType === 'script' && resources.has(details.url))
        callback({ cancel: !allowed })
      }
      ses.webRequest.onBeforeRequest(onBeforeRequest)
      removeRequestHandler = () => ses.webRequest.removeListener('onBeforeRequest', onBeforeRequest)
      let csp = ''
      ses.protocol.handle('https', async (request) => {
        if (
          !valid() ||
          request.method !== 'GET' ||
          (request.referrer && !request.referrer.startsWith(ORIGIN + '/'))
        ) {
          return new Response('', { status: 404 })
        }
        if (request.url === documentUrl)
          return new Response(bootstrap, {
            headers: {
              'content-type': 'text/html; charset=utf-8',
              'content-security-policy': csp,
              'cache-control': 'no-store',
              'x-content-type-options': 'nosniff',
            },
          })
        const resource = resources.get(request.url)
        return resource
          ? new Response(resource.bytes, {
              headers: {
                'content-type': resource.mime,
                'cache-control': 'no-store',
                'x-content-type-options': 'nosniff',
              },
            })
          : new Response('', { status: 404 })
      })
      aborted = () => {
        void drain()
      }
      signal.addEventListener('abort', aborted, { once: true })
      try {
        await ses.setProxy({ mode: 'direct' })
        if (!valid()) throw new Error('MDX execution is no longer current')
        const runtime = await readFile(asset('runtime.js'))
        if (!valid()) throw new Error('MDX execution is no longer current')
        const program = createMdxExecutionProgram(graph, runtime)
        documentUrl = program.documentUrl
        bootstrap = program.bootstrap
        csp = program.csp
        resources = program.resources
        if (!valid()) throw new Error('MDX execution is no longer current')
        owner.contentView.addChildView(contentsView)
        added = true
        contentsView.setBounds(bounds)
        if (!valid()) throw new Error('MDX execution is no longer current')
        await contents.loadURL(documentUrl)
        if (!valid()) throw new Error('MDX execution is no longer current')
      } catch (error) {
        await drain()
        throw error instanceof Error ? error : new Error('MDX execution failed to start')
      }
      const place = (next: MdxExecutionBounds) => {
        if (valid()) contentsView.setBounds(next)
      }
      const presentation: MdxExecutionPresentation = {
        place,
        retire: () => {
          void drain()
        },
        closed,
      }
      return presentation
    },
    async close() {
      closing = true
      await Promise.all([...active].map((drain) => drain()))
    },
  }
}
