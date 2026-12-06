import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { app, session, WebContentsView, type BrowserWindow } from 'electron'
import { createMdxExecutionProgram } from './mdx-execution-program'
import type { MdxExecutionHost, MdxExecutionPresentation } from './mdx-execution-contract'

type Cleanup = () => void | Promise<void>

export function createMdxExecutionHost(getWindow: () => BrowserWindow | null): MdxExecutionHost {
  const active = new Set<MdxExecutionPresentation>()
  const failures: unknown[] = []
  let shutdown: Promise<void> | undefined
  let closing = false
  return {
    async create(input) {
      if (closing || input.signal.aborted || !input.current())
        throw new Error('MDX execution is no longer current')
      let owner = getWindow()
      if (!owner || owner.isDestroyed()) throw new Error('MDX execution owner is unavailable')

      let request: typeof input | undefined = input
      let view: WebContentsView | undefined
      let live = true
      let beginCleanup!: () => void
      const stopGuest: Cleanup[] = []
      const clearSession: Cleanup[] = []
      const retired = new Promise<void>((resolve) => (beginCleanup = resolve))
      const retire = () => {
        if (!live) return
        live = false
        beginCleanup()
      }
      const valid = () =>
        live &&
        !closing &&
        !!owner &&
        !owner.isDestroyed() &&
        request !== undefined &&
        !request.signal.aborted &&
        request.current()
      const assertCurrent = () => {
        if (!valid()) throw new Error('MDX execution is no longer current')
      }

      const setup = Promise.resolve().then(async () => {
        assertCurrent()
        const window = owner!
        const { graph, bounds, signal } = request!
        stopGuest.push(() => signal.removeEventListener('abort', retire))
        signal.addEventListener('abort', retire, { once: true })
        stopGuest.push(() => {
          window.removeListener('closed', retire)
        })
        window.once('closed', retire)

        const ses = session.fromPartition(`mdx-execution-${randomUUID()}`, { cache: false })
        clearSession.push(
          () => ses.closeAllConnections(),
          () => ses.clearStorageData(),
          () => ses.clearCache(),
        )
        const guest = new WebContentsView({
          webPreferences: {
            session: ses,
            sandbox: true,
            contextIsolation: true,
            nodeIntegration: false,
            webSecurity: true,
            javascript: true,
          },
        })
        view = guest
        const contents = guest.webContents
        let added = false
        stopGuest.push(
          () => {
            if (added && !window.isDestroyed()) window.contentView.removeChildView(guest)
          },
          async () => {
            if (contents.isDestroyed()) return
            let destroyed!: () => void
            const destruction = new Promise<void>((resolve) => (destroyed = resolve))
            contents.once('destroyed', destroyed)
            try {
              contents.close({ waitForBeforeUnload: false })
              await destruction
            } finally {
              contents.removeListener('destroyed', destroyed)
            }
          },
        )
        const denyNavigation = (event: Electron.Event) => event.preventDefault()
        stopGuest.push(() => {
          contents.removeListener('will-navigate', denyNavigation)
          contents.removeListener('will-redirect', denyNavigation)
          contents.removeListener('will-frame-navigate', denyNavigation)
          contents.removeListener('will-attach-webview', denyNavigation)
          contents.removeListener('render-process-gone', retire)
          contents.removeListener('destroyed', retire)
        })
        contents.setWebRTCIPHandlingPolicy('disable_non_proxied_udp')
        contents.setWindowOpenHandler(() => ({ action: 'deny' }))
        contents.on('will-navigate', denyNavigation)
        contents.on('will-redirect', denyNavigation)
        contents.on('will-frame-navigate', denyNavigation)
        contents.on('will-attach-webview', denyNavigation)
        contents.on('render-process-gone', retire)
        contents.once('destroyed', retire)

        const denyDownload = (event: Electron.Event) => event.preventDefault()
        clearSession.push(
          () => ses.setPermissionRequestHandler(null),
          () => ses.setPermissionCheckHandler(null),
          () => ses.setDisplayMediaRequestHandler(null),
          () => {
            ses.removeListener('will-download', denyDownload)
          },
          () => ses.webRequest.onBeforeRequest(null),
        )
        ses.setPermissionRequestHandler((_contents, _permission, callback) => callback(false))
        ses.setPermissionCheckHandler(() => false)
        ses.setDisplayMediaRequestHandler((_details, callback) => callback({}))
        ses.on('will-download', denyDownload)

        let program: ReturnType<typeof createMdxExecutionProgram> | undefined
        let documentState: 'blocked' | 'pending' | 'admitted' | 'served' = 'blocked'
        ses.webRequest.onBeforeRequest((details, callback) => {
          let allow = false
          try {
            if (
              valid() &&
              !contents.isDestroyed() &&
              program &&
              details.webContentsId === contents.id &&
              details.method === 'GET' &&
              !details.uploadData?.length &&
              details.frame
            ) {
              if (
                documentState === 'pending' &&
                details.url === program.documentUrl &&
                details.resourceType === 'mainFrame' &&
                details.frame.frameTreeNodeId === contents.mainFrame.frameTreeNodeId
              ) {
                documentState = 'admitted'
                allow = true
              } else {
                allow =
                  documentState === 'served' &&
                  details.resourceType === 'script' &&
                  details.frame === contents.mainFrame &&
                  program.resources.has(details.url)
              }
            }
          } catch {
            allow = false
          }
          callback({ cancel: !allow })
        })
        ses.protocol.handle('https', (incoming) => {
          if (!valid() || !program || incoming.method !== 'GET')
            return new Response(null, { status: 404 })
          if (documentState === 'admitted' && incoming.url === program.documentUrl) {
            documentState = 'served'
            return new Response(program.bootstrap, {
              headers: {
                'content-type': 'text/html; charset=utf-8',
                'content-security-policy': program.csp,
                'cache-control': 'no-store',
                'x-content-type-options': 'nosniff',
              },
            })
          }
          const resource = documentState === 'served' && program.resources.get(incoming.url)
          return resource
            ? new Response(new Uint8Array(resource.bytes), {
                headers: {
                  'content-type': resource.mime,
                  'access-control-allow-origin': 'null',
                  'cache-control': 'no-store',
                  'x-content-type-options': 'nosniff',
                },
              })
            : new Response(null, { status: 404 })
        })
        clearSession.push(() => {
          program = undefined
          ses.protocol.unhandle('https')
        })

        await ses.setProxy({ mode: 'direct' })
        assertCurrent()
        const runtime = await readFile(join(app.getAppPath(), 'out', 'mdx-runtime', 'runtime.js'))
        assertCurrent()
        program = createMdxExecutionProgram(graph, runtime)
        added = true
        window.contentView.addChildView(guest)
        guest.setBounds(bounds)
        assertCurrent()
        documentState = 'pending'
        await contents.loadURL(program.documentUrl)
        assertCurrent()
      })

      const closed = retired.then(async () => {
        const errors: unknown[] = []
        const clean = async (actions: Cleanup[]) => {
          for (const action of actions.splice(0)) {
            try {
              await action()
            } catch (error) {
              errors.push(error)
            }
          }
        }
        await clean(stopGuest)
        await setup.catch(() => {})
        await clean(clearSession)
        owner = null
        request = undefined
        view = undefined
        if (errors.length) throw new AggregateError(errors, 'MDX execution cleanup failed')
      })
      const presentation = {
        place(next) {
          if (valid()) view?.setBounds(next)
        },
        retire,
        closed,
      } satisfies MdxExecutionPresentation
      active.add(presentation)
      void closed.then(
        () => {
          active.delete(presentation)
        },
        (error) => {
          active.delete(presentation)
          failures.push(error)
        },
      )
      try {
        await setup
        assertCurrent()
        return presentation
      } catch (error) {
        retire()
        try {
          await closed
        } catch (cleanupError) {
          throw new AggregateError(
            [error, cleanupError],
            'MDX execution failed to start and clean up',
          )
        }
        throw error
      }
    },
    close() {
      if (shutdown) return shutdown
      closing = true
      const presentations = [...active]
      for (const presentation of presentations) presentation.retire()
      shutdown = Promise.allSettled(presentations.map(({ closed }) => closed)).then(() => {
        if (failures.length) throw new AggregateError(failures, 'MDX execution shutdown failed')
      })
      void shutdown.catch(() => {})
      return shutdown
    },
  }
}
