import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { app, session, WebContentsView, type BrowserWindow, type WebContents } from 'electron'
import { renderedHeadingAnchors, type MdxExecutionTheme } from '@holi/shared'
import { createMdxExecutionProgram } from './mdx-execution-program'
import { createMdxExecutionInput } from './mdx-execution-input'
import type {
  MdxExecutionHost,
  MdxExecutionPlacement,
  MdxExecutionPresentation,
} from './mdx-execution-contract'

const partitions = Array.from({ length: 2 }, (_, index) => ({
  name: `mdx-execution-${index}`,
  state: 'free' as 'free' | 'leased' | 'quarantined',
}))
const nativeDeadline = 2_000
const launchDeadline = 5_000
const denyRequest: Parameters<Electron.WebRequest['onBeforeRequest']>[0] = (_details, reply) =>
  reply({ cancel: true })
const denyNavigation = (event: Electron.Event) => event.preventDefault()
const lockPeerConnections = `Object.defineProperties(globalThis, {
  RTCPeerConnection: { value: undefined, configurable: false, writable: false },
  webkitRTCPeerConnection: { value: undefined, configurable: false, writable: false },
});`

async function bounded<T>(stage: string, operation: () => T | Promise<T>, ms = nativeDeadline) {
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    return await Promise.race([
      operation(),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(`MDX execution timed out: ${stage}`)), ms)
      }),
    ])
  } finally {
    clearTimeout(timer)
  }
}

async function destroy(contents: WebContents) {
  if (contents.isDestroyed()) return
  let acknowledge!: () => void
  const destroyed = new Promise<void>((resolve) => (acknowledge = resolve))
  contents.once('destroyed', acknowledge)
  try {
    await bounded('guest destruction', () => {
      contents.close({ waitForBeforeUnload: false })
      return destroyed
    })
  } finally {
    contents.removeListener('destroyed', acknowledge)
  }
}

export function createMdxExecutionHost(getWindow: () => BrowserWindow | null): MdxExecutionHost {
  const active = new Set<MdxExecutionPresentation>()
  const failures: unknown[] = []
  let shutdown: Promise<void> | undefined
  let closing = false
  return {
    start(input) {
      const expired = () => new Error('MDX execution is no longer current')
      if (closing || !input.placement()) throw expired()
      let owner = getWindow()
      if (!owner || owner.isDestroyed()) throw new Error('MDX execution owner is unavailable')
      const partition = partitions.find(({ state }) => state === 'free')
      if (!partition) throw new Error('MDX execution capacity is exhausted')
      partition.state = 'leased'

      let ses: Electron.Session | undefined
      let protocolInstalled = false
      let request: typeof input | undefined = input
      let view: WebContentsView | undefined
      let added = false
      let program: ReturnType<typeof createMdxExecutionProgram> | undefined
      let documentState: 'blocked' | 'pending' | 'admitted' | 'served' = 'blocked'
      let live = true
      const controller = new AbortController()
      const errors: unknown[] = []
      let beginCleanup!: () => void
      const retired = new Promise<void>((resolve) => (beginCleanup = resolve))
      const retire = () => {
        if (!live) return
        live = false
        program = undefined
        controller.abort()
        if (added && view && owner && !owner.isDestroyed()) {
          try {
            view.setVisible(false)
          } catch (error) {
            errors.push(error)
          }
          try {
            owner.contentView.removeChildView(view)
          } catch (error) {
            errors.push(error)
          }
        }
        added = false
        beginCleanup()
      }
      const placement = () =>
        live && !closing && owner && !owner.isDestroyed() && owner === getWindow()
          ? (request?.placement() ?? null)
          : null
      const requirePlacement = () => {
        const next = placement()
        if (!next) throw expired()
        return next
      }
      const assertCurrent = () => void requirePlacement()
      let appliedTheme: MdxExecutionTheme | undefined
      const syncTheme = async (after?: (placement: MdxExecutionPlacement) => void) => {
        for (;;) {
          const next = requirePlacement()
          if (next.theme === appliedTheme) return after?.(next)
          await view!.webContents.debugger.sendCommand('Emulation.setEmulatedMedia', {
            features: [{ name: 'prefers-color-scheme', value: next.theme }],
          })
          appliedTheme = next.theme
        }
      }

      const setup = Promise.resolve().then(async () => {
        assertCurrent()
        const window = owner!
        const { graph } = request!
        window.once('closed', retire)
        const runtime = await bounded('runtime read', () =>
          readFile(join(app.getAppPath(), 'out', 'mdx-runtime', 'runtime.js'), {
            signal: controller.signal,
          }),
        )
        assertCurrent()
        program = createMdxExecutionProgram(graph, runtime)

        const guestSession = session.fromPartition(partition.name, { cache: false })
        ses = guestSession
        guestSession.webRequest.onBeforeRequest(denyRequest)
        guestSession.enableNetworkEmulation({ offline: true })
        guestSession.setPermissionRequestHandler((_contents, _permission, callback) =>
          callback(false),
        )
        guestSession.setPermissionCheckHandler(() => false)
        guestSession.setDevicePermissionHandler(() => false)
        guestSession.setDisplayMediaRequestHandler((_details, callback) => callback({}))
        guestSession.off('file-system-access-restricted', denyRestrictedPath)
        guestSession.on('file-system-access-restricted', denyRestrictedPath)
        guestSession.off('will-download', denyNavigation)
        guestSession.on('will-download', denyNavigation)
        await bounded('guest proxy configuration', () => guestSession.setProxy({ mode: 'direct' }))
        assertCurrent()

        const guest = new WebContentsView({
          webPreferences: {
            session: guestSession,
            sandbox: true,
            contextIsolation: true,
            nodeIntegration: false,
            webSecurity: true,
            devTools: false,
            disableDialogs: true,
            navigateOnDragDrop: false,
            spellcheck: false,
            disableBlinkFeatures: 'FileSystemAccessLocal',
            additionalArguments: ['--blink-settings=dnsPrefetchingEnabled=false'],
          },
        })
        view = guest
        guest.setVisible(false)
        guest.setBounds(requirePlacement().bounds)
        const contents = guest.webContents
        const debug = contents.debugger
        const isolatedContexts = new Set<number>()
        let mainFrameId: string | undefined
        const input = createMdxExecutionInput((href) => {
          const currentRequest = request
          if (!placement() || !added || !currentRequest?.activateLink || !isolatedContexts.size)
            return
          void currentRequest
            .activateLink(href)
            .then(async (result) => {
              if (
                !result ||
                !placement() ||
                !added ||
                request !== currentRequest ||
                contents.isDestroyed()
              )
                return
              const contextId = isolatedContexts.values().next().value
              if (typeof contextId !== 'number' || !isolatedContexts.has(contextId)) return
              const snapshot = await debug.sendCommand('Runtime.evaluate', {
                expression: `JSON.stringify([...document.querySelectorAll('h1,h2,h3,h4,h5,h6')].slice(0, 1000).map(node => ({ id: node.id, text: node.textContent || '' })))`,
                contextId,
                returnByValue: true,
              })
              if (!isolatedContexts.has(contextId) || !placement() || request !== currentRequest)
                return
              let headings: { id: string; text: string }[]
              try {
                headings = JSON.parse(snapshot.result?.value ?? '[]')
              } catch {
                return
              }
              const target = renderedHeadingAnchors(headings).find(
                ({ id, slug }) => id === result.heading || slug === result.heading,
              )
              if (!target?.id || !isolatedContexts.has(contextId) || !placement()) return
              const expression = `document.getElementById(${JSON.stringify(target.id)})?.scrollIntoView({ block: 'start' })`
              void debug
                .sendCommand('Runtime.evaluate', { expression, contextId })
                .catch(() => undefined)
            })
            .catch(() => undefined)
        })
        debug.on('message', (_event, method, params) => {
          if (method === 'Runtime.executionContextCreated') {
            const context = params.context
            if (
              context?.name === 'holi-mdx-file-transfer-guard' &&
              context.auxData?.frameId === mainFrameId &&
              context.auxData?.isDefault === false
            )
              isolatedContexts.add(context.id)
          }
          if (method === 'Runtime.executionContextDestroyed')
            isolatedContexts.delete(params.executionContextId)
          if (method === 'Runtime.executionContextsCleared') {
            isolatedContexts.clear()
            retire()
          }
          if (
            method === 'Runtime.bindingCalled' &&
            params.name === input.binding &&
            Number.isInteger(params.executionContextId) &&
            isolatedContexts.has(params.executionContextId)
          )
            input.activate(params.payload)
          const url = params.exceptionDetails?.url
          if (
            method === 'Runtime.exceptionThrown' &&
            typeof url === 'string' &&
            program?.resources.has(url)
          )
            retire()
        })
        contents.on('focus', () => {
          if (placement() && added && !contents.isDestroyed()) request?.focused()
        })
        contents.setWebRTCIPHandlingPolicy('disable_non_proxied_udp')
        contents.setWindowOpenHandler(() => ({ action: 'deny' }))
        contents.on('will-navigate', denyNavigation)
        contents.on('will-redirect', denyNavigation)
        contents.on('will-frame-navigate', denyNavigation)
        contents.on('will-attach-webview', denyNavigation)
        contents.on('did-navigate', (_event, url) => {
          if (url !== program?.documentUrl) retire()
        })
        contents.on('did-navigate-in-page', () => retire())
        contents.once('render-process-gone', retire)
        contents.once('unresponsive', retire)
        contents.once('destroyed', retire)
        debug.on('detach', retire)
        guestSession.webRequest.onBeforeRequest((details, callback) => {
          let allow = false
          try {
            if (
              placement() &&
              !contents.isDestroyed() &&
              program &&
              details.webContentsId === contents.id &&
              details.method === 'GET' &&
              !details.uploadData?.length &&
              details.frame?.frameTreeNodeId === contents.mainFrame.frameTreeNodeId
            ) {
              if (
                documentState === 'pending' &&
                details.url === program.documentUrl &&
                details.resourceType === 'mainFrame'
              ) {
                documentState = 'admitted'
                allow = true
              } else {
                allow =
                  documentState === 'served' &&
                  details.resourceType === 'script' &&
                  program.resources.has(details.url)
              }
            }
          } catch {
            allow = false
          }
          callback({ cancel: !allow })
        })
        guestSession.protocol.handle('https', (incoming) => {
          if (!placement() || !program || incoming.method !== 'GET')
            return new Response(null, { status: 404 })
          if (documentState === 'admitted' && incoming.url === program.documentUrl) {
            documentState = 'served'
            return new Response(program.bootstrap, {
              headers: {
                'content-type': 'text/html; charset=utf-8',
                'content-security-policy': program.csp,
                'cache-control': 'no-store',
                'x-content-type-options': 'nosniff',
                'x-dns-prefetch-control': 'off',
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
        protocolInstalled = true

        const { documentUrl, launchExpression } = program!
        documentState = 'pending'
        await bounded('document load', () => contents.loadURL(documentUrl))
        assertCurrent()
        debug.attach('1.3')
        await bounded('guest page instrumentation', () =>
          Promise.all([debug.sendCommand('Page.enable'), debug.sendCommand('Runtime.enable')]),
        )
        const frameTree = await bounded('main frame identity', () =>
          debug.sendCommand('Page.getFrameTree'),
        )
        mainFrameId = frameTree.frameTree?.frame?.id
        if (!mainFrameId) throw new Error('MDX execution main frame is unavailable')
        await bounded('guest restrictions', () =>
          Promise.all([
            debug.sendCommand('Page.setInterceptFileChooserDialog', {
              enabled: true,
              cancel: true,
            }),
            debug.sendCommand('Page.addScriptToEvaluateOnNewDocument', {
              source: lockPeerConnections,
              runImmediately: true,
            }),
            debug.sendCommand('Runtime.addBinding', {
              name: input.binding,
              executionContextName: input.worldName,
            }),
            debug.sendCommand('Page.addScriptToEvaluateOnNewDocument', {
              source: input.source,
              worldName: input.worldName,
              runImmediately: true,
            }),
            syncTheme(),
          ]),
        )
        assertCurrent()
        await bounded(
          'module linking, first render and attachment',
          async () => {
            const rendered = await debug.sendCommand('Runtime.evaluate', {
              expression: launchExpression,
              awaitPromise: true,
              returnByValue: true,
            })
            if (rendered?.exceptionDetails || rendered?.result?.value !== true)
              throw new Error('MDX execution did not complete its first render')
            await syncTheme(({ bounds }) => {
              guest.setBounds(bounds)
              added = true
              window.contentView.addChildView(guest)
              guest.setVisible(true)
            })
          },
          launchDeadline,
        )
      })

      const closed = retired.then(async () => {
        const clean = async (action: () => void | Promise<void>) => {
          try {
            await action()
          } catch (error) {
            errors.push(error)
          }
        }
        await clean(() => {
          owner?.removeListener('closed', retire)
        })
        await clean(() => (view ? destroy(view.webContents) : undefined))
        await setup.catch(() => {})
        if (ses) {
          const used = ses
          await clean(() => used.webRequest.onBeforeRequest(denyRequest))
          await clean(() => {
            if (protocolInstalled) used.protocol.unhandle('https')
          })
          await clean(() => bounded('connection drain', () => used.closeAllConnections()))
          await clean(() => bounded('session data drain', () => used.clearData()))
          await clean(() => bounded('resolver cache drain', () => used.clearHostResolverCache()))
        }
        owner = null
        request = undefined
        view = undefined
        ses = undefined
        partition.state = errors.length ? 'quarantined' : 'free'
        if (errors.length) throw new AggregateError(errors, 'MDX execution cleanup failed')
      })
      const ready = Promise.race([
        setup,
        retired.then(() => {
          throw expired()
        }),
      ]).catch((error: unknown) => {
        retire()
        throw error
      })
      let syncingTheme = false
      const presentation = {
        place() {
          const next = placement()
          if (!next) {
            retire()
            return
          }
          if (!added || !view) return
          view.setBounds(next.bounds)
          if (syncingTheme || next.theme === appliedTheme) return
          syncingTheme = true
          void bounded('guest theme', syncTheme)
            .then(() => {
              syncingTheme = false
              if (placement()?.theme !== appliedTheme && live) presentation.place()
            }, retire)
            .catch(retire)
        },
        retire,
        ready,
        retired,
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
      return presentation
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

function denyRestrictedPath(
  _event: Electron.Event,
  _details: Electron.FileSystemAccessRestrictedDetails,
  answer: (action: 'allow' | 'deny' | 'tryAgain') => void,
) {
  answer('deny')
}
