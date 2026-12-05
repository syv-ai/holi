import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { app, session, WebContentsView, type BrowserWindow } from 'electron'
import type { MdxArtifactGraph } from '@holi/shared'
import type { MdxExecutionBounds, MdxExecutionHost, MdxExecutionPresentation } from './mdx-execution-contract'
import { createMdxExecutionProgram } from './mdx-execution-program'

const ORIGIN = 'https://mdx-execution.invalid'

/** Owns isolated, offline native presentations for the active main window. */
export function createMdxExecutionHost(getWindow: () => BrowserWindow | null): MdxExecutionHost {
  const active = new Set<() => Promise<void>>()
  let closing = false
  const asset = (name: string) => join(app.getAppPath(), 'out', 'mdx-runtime', name)
  const deny = (contents: Electron.WebContents) => {
    contents.setWindowOpenHandler(() => ({ action: 'deny' }))
    contents.on('will-navigate', (event) => event.preventDefault())
    contents.on('will-redirect', (event) => event.preventDefault())
    contents.on('will-attach-webview', (event) => event.preventDefault())
    contents.session.setPermissionRequestHandler((_wc, _permission, callback) => callback(false))
    contents.session.setPermissionCheckHandler(() => false)
    contents.session.on('will-download', (event) => event.preventDefault())
    contents.on('render-process-gone', () => {})
  }
  return {
    async create({ graph, bounds, signal, current }) {
      if (closing || signal.aborted || !current()) throw new Error('MDX execution is no longer current')
      const ses = session.fromPartition(`mdx-execution-${randomUUID()}`, { cache: false })
      ses.setProxy({ mode: 'direct' })
      const contentsView = new WebContentsView({
        webPreferences: {
          session: ses, sandbox: true, contextIsolation: true, nodeIntegration: false,
          webSecurity: true, javascript: true,
        },
      })
      const contents = contentsView.webContents
      deny(contents)
      const runtime = {
        react: await readFile(asset('runtime.js')),
        reactDom: await readFile(asset('runtime.js')),
      }
      if (signal.aborted || !current() || closing) {
        contentsView.webContents.close()
        throw new Error('MDX execution is no longer current')
      }
      const program = createMdxExecutionProgram(graph, runtime)
      const bootstrapUrl = `${ORIGIN}/${randomUUID()}/index.html`
      let live = true
      let resolveClosed!: () => void
      const closed = new Promise<void>((resolve) => (resolveClosed = resolve))
      const drain = async () => {
        if (!live) return
        live = false
        const owner = getWindow()
        if (owner && !owner.isDestroyed()) owner.contentView.removeChildView(contentsView)
        if (!contents.isDestroyed()) contents.destroy()
        try { await ses.clearStorageData(); await ses.clearCache(); await ses.closeAllConnections() } catch { /* retiring */ }
        resolveClosed()
      }
      active.add(drain)
      contents.once('destroyed', () => { void drain() })
      signal.addEventListener('abort', () => { void drain() }, { once: true })
      ses.protocol.handle('https', async (request) => {
        if (!live || signal.aborted || !current() || request.method !== 'GET' ||
            request.url.startsWith(ORIGIN + '/') === false || request.referrer && !request.referrer.startsWith(ORIGIN)) {
          return new Response('', { status: 404 })
        }
        if (request.url === bootstrapUrl) return new Response(program.bootstrap, {
          headers: { 'content-type': 'text/html; charset=utf-8', 'content-security-policy': "default-src 'none'; script-src https://mdx-execution.invalid; style-src 'unsafe-inline'; connect-src 'none'; img-src 'none'; object-src 'none'; frame-src 'none'; worker-src 'none'" },
        })
        const resource = program.resources.get(request.url)
        return resource ? new Response(resource.bytes, { headers: { 'content-type': resource.mime } }) : new Response('', { status: 404 })
      })
      ses.webRequest.onBeforeRequest((details, callback) => {
        const allowed = live && !signal.aborted && current() && details.webContentsId === contents.id &&
          details.method === 'GET' && (details.url === bootstrapUrl || program.resources.has(details.url))
        callback({ cancel: !allowed })
      })
      contents.on('will-frame-navigate', (event, details) => {
        if (details.url !== bootstrapUrl) event.preventDefault()
      })
      const owner = getWindow()
      if (!owner || owner.isDestroyed() || signal.aborted || !current()) {
        await drain()
        throw new Error('MDX execution owner is unavailable')
      }
      owner.contentView.addChildView(contentsView)
      contentsView.setBounds(bounds)
      try { await contents.loadURL(bootstrapUrl) } catch { await drain(); throw new Error('MDX execution failed to start') }
      if (!live || signal.aborted || !current()) { await drain(); throw new Error('MDX execution is no longer current') }
      const place = (next: MdxExecutionBounds) => {
        const win = getWindow()
        if (live && !signal.aborted && current() && win === owner && !owner.isDestroyed()) contentsView.setBounds(next)
      }
      const presentation: MdxExecutionPresentation = {
        place,
        retire: () => { void drain() },
        closed: closed.finally(() => active.delete(drain)),
      }
      return presentation
    },
    async close() {
      closing = true
      await Promise.all([...active].map((drain) => drain()))
    },
  }
}
