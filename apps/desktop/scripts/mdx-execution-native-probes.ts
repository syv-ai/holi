import assert from 'node:assert/strict'
import { createSocket } from 'node:dgram'
import { createServer } from 'node:http'
import { setTimeout as delay } from 'node:timers/promises'
import { app, nativeTheme, netLog, WebContentsView, webContents } from 'electron'
import type { BrowserWindow, Rectangle, WebContents } from 'electron'
import { startMdxNativeTraffic } from './mdx-native-netlog'

const origin = 'https://mdx-execution.invalid'
const marker = 'holi-native-default-credential-507'
const readStorage = `async () => ({
  local:localStorage.length, session:sessionStorage.length, cookie:document.cookie.length,
  marker:localStorage.getItem('${marker}') !== null || document.cookie.includes('${marker}'),
  databases:(await indexedDB.databases()).length, caches:(await caches.keys()).length,
})`

async function until<T>(probe: () => T | Promise<T>, name: string) {
  const deadline = Date.now() + 5000
  do {
    const value = await probe()
    if (value) return value
    await delay(20)
  } while (Date.now() < deadline)
  throw new Error(`Native execution did not observe ${name}`)
}

const guestState = `(() => ({
  theme:document.querySelector('[data-theme]')?.dataset.theme,
  counter:document.querySelector('#counter')?.textContent,
  label:document.querySelector('section p')?.textContent,
  child:document.querySelector('h2')?.textContent,
  x:document.querySelector('#animation')?.getBoundingClientRect().x,
  independentWindow:window.top === window && window.parent === window && window.opener === null,
  globals:[typeof process,typeof require,typeof electron,typeof holi,typeof holiSmoke,
    typeof ipcRenderer,typeof module,typeof Buffer],
}))()`

async function click(contents: WebContents) {
  const point: { x: number; y: number } = await contents.executeJavaScript(`(() => {
    const box = document.querySelector('#counter').getBoundingClientRect();
    return {x:Math.round(box.x + box.width/2),y:Math.round(box.y + box.height/2)};
  })()`)
  contents.focus()
  contents.sendInputEvent({ ...point, type: 'mouseMove' })
  contents.sendInputEvent({ ...point, type: 'mouseDown', button: 'left', clickCount: 1 })
  contents.sendInputEvent({ ...point, type: 'mouseUp', button: 'left', clickCount: 1 })
}

async function exercisePolicy(contents: WebContents, file: string) {
  let requests = 0
  let controlRequests = 0
  let datagrams = 0
  const hint = 'mdx-native.test'
  const server = createServer((request, response) => {
    if (request.url === '/control') controlRequests++
    else requests++
    response
      .writeHead(200, { 'content-type': 'text/html' })
      .end('<!doctype html><title>Local Chromium control</title>')
  })
  server.on('upgrade', (_request, socket) => {
    requests++
    socket.destroy()
  })
  const udp = createSocket('udp4')
  udp.on('message', () => datagrams++)
  try {
    await new Promise<void>((resolve, reject) =>
      server.once('error', reject).listen(0, '127.0.0.1', resolve),
    )
    await new Promise<void>((resolve, reject) =>
      udp.once('error', reject).bind(0, '127.0.0.1', resolve),
    )
    const address = server.address()
    assert(address && typeof address !== 'string')
    const endpoint = `http://127.0.0.1:${address.port}`
    const args = { endpoint, hint, stun: `stun:127.0.0.1:${udp.address().port}`, file }
    const finish = await startMdxNativeTraffic(
      'execution guest',
      `http://control.${hint}:${address.port}/control`,
    )
    const navigation = { prevented: false }
    const navigate = (event: Electron.Event<Electron.WebContentsWillNavigateEventParams>) => {
      if (event.url === endpoint + '/navigation') navigation.prevented = event.defaultPrevented
    }
    const denied = new Set<string>()
    const errors = (details: Electron.OnErrorOccurredListenerDetails) => {
      if (details.error !== 'net::ERR_BLOCKED_BY_CLIENT') return
      if (details.url === endpoint + '/native-download') denied.add('download')
      if (details.url.startsWith(origin + '/')) {
        if (details.url.endsWith('/not-published.js')) denied.add('missing')
        if (details.url.endsWith('/value.js?extra=1')) denied.add('query')
      }
    }
    let downloadCancelled = false
    const onDownload = (event: Electron.Event) => {
      downloadCancelled ||= event.defaultPrevented
    }
    const guestSession = contents.session
    contents.on('will-navigate', navigate)
    guestSession.on('will-download', onDownload)
    guestSession.webRequest.onErrorOccurred(errors)
    try {
      const work = contents.executeJavaScript(`window.runExecutionPolicy(${JSON.stringify(args)})`)
      void work.catch(() => {})
      await until(
        () => contents.executeJavaScript('typeof window.runNativePermissionProbe === "function"'),
        'permission click readiness',
      )
      await click(contents)
      const deadline = new AbortController()
      const policy = await Promise.race([
        work,
        delay(5000, undefined, { signal: deadline.signal }).then(() => {
          throw new Error('Policy probes did not settle without a native permission prompt')
        }),
      ]).finally(() => deadline.abort())
      contents.downloadURL(endpoint + '/native-download')
      await until(() => denied.has('download') || downloadCancelled, 'native download cancellation')
      assert(navigation.prevented, 'Guest top-level navigation was not prevented by Electron')
      assert(policy.navigationDenied)
      assert.deepEqual([...denied].filter((label) => label !== 'download').sort(), [
        'missing',
        'query',
      ])
      for (const [resource, allowed] of Object.entries(policy.resources))
        assert.equal(allowed, true, `resource check failed: ${resource}`)
      assert.deepEqual(policy.attempted, [
        'fetch',
        'xhr',
        'websocket',
        'eventSource',
        'beacon',
        'script',
        'stylesheet',
        'image',
        'font',
        'audio',
        'video',
        'frame',
        'worker',
        'popup',
        'download',
        'dns-prefetch',
        'preconnect',
        'WebRTC STUN',
        'navigation',
      ])
      for (const directive of [
        'connect-src',
        'script-src-elem',
        'style-src-elem',
        'img-src',
        'font-src',
        'media-src',
        'frame-src',
        'worker-src',
      ])
        assert(policy.violations.includes(directive), `No enforced ${directive} violation`)
      assert(policy.activated, 'Display capture was not attempted with a real user gesture')
      assert.equal(policy.permissions.notification, 'denied')
      assert.equal(policy.permissions.cameraMicrophone, 'NotAllowedError')
      assert.equal(policy.permissions.geolocation, 'Geolocation:1')
      assert.match(
        policy.permissions.display,
        /^(NotAllowedError|NotSupportedError|NotFoundError)$/,
      )
      assert(
        policy.rtcStarted && !policy.publicIce,
        'WebRTC did not attempt ICE without public candidates',
      )
      const transport = await finish()
      assert.equal(requests, 0, 'Guest reached the loopback HTTP or upgrade endpoint')
      assert.equal(datagrams, 0, 'Guest reached the loopback STUN endpoint')
      assert.equal(controlRequests, 1, 'Chromium did not reach the positive control')
      return {
        policy,
        transport,
        requests,
        datagrams,
        navigationPrevented: true,
        downloadBlocked: true,
        exactRequestRejections: [...denied].sort(),
      }
    } finally {
      if (netLog.currentlyLogging) await netLog.stopLogging()
      if (!contents.isDestroyed()) contents.off('will-navigate', navigate)
      guestSession.off('will-download', onDownload)
      guestSession.webRequest.onErrorOccurred(null)
    }
  } finally {
    await new Promise<void>((resolve) => {
      try {
        udp.close(resolve)
      } catch {
        resolve()
      }
    })
    server.closeAllConnections()
    await new Promise<void>((resolve) => server.close(() => resolve()))
  }
}

export function createMdxExecutionProbes({
  getWindow,
  shutdown,
  replaceOwner,
  file,
}: {
  getWindow: () => BrowserWindow | null
  shutdown: () => Promise<void>
  replaceOwner: () => Promise<void>
  file: string
}) {
  const guests = new Map<number, { contents: WebContents; destroyed: boolean; crashed: boolean }>()
  let shutdownArmed = false
  let shutdownStarted: Promise<void> | null = null
  const nativeViews = () =>
    getWindow()?.contentView.children.filter((view) => view instanceof WebContentsView) ?? []
  const observe = (_event: Electron.Event, contents: WebContents) => {
    contents.once('did-start-navigation', ({ url }) => {
      if (!url.startsWith(origin + '/')) return
      const record = { contents, destroyed: false, crashed: false }
      guests.set(contents.id, record)
      contents.once('destroyed', () => {
        record.destroyed = true
      })
      contents.once('render-process-gone', () => {
        record.crashed = true
      })
      if (shutdownArmed) {
        shutdownArmed = false
        shutdownStarted = Promise.resolve().then(shutdown)
        void shutdownStarted.catch(() => {})
      }
    })
  }
  app.on('web-contents-created', observe)
  app.once('will-quit', () => app.off('web-contents-created', observe))
  return async (input: unknown) => {
    const { action, id, rect, theme } = input as {
      action: string
      id: number
      rect: Rectangle
      theme: 'light' | 'dark'
    }
    const owner = getWindow()
    assert(owner && !owner.isDestroyed())
    const record = guests.get(id)
    if (action === 'current') {
      const views = nativeViews()
      assert(views.length <= 1, 'Retired views remain attached to the owner')
      const view = views[0]
      if (!view) return null
      const contents = view.webContents
      assert(guests.has(contents.id), 'Native view is not an observed execution guest')
      return { id: contents.id, bounds: view.getBounds() }
    }
    if (action === 'theme') {
      assert(theme === 'light' || theme === 'dark')
      nativeTheme.themeSource = theme
      return true
    }
    if (action === 'closed') {
      return (
        !!record?.destroyed &&
        !webContents.fromId(id) &&
        !nativeViews().some((view) => view.webContents.id === id)
      )
    }
    if (action === 'owner') {
      setTimeout(
        () =>
          void replaceOwner().catch((error) => {
            console.error(error)
            app.exit(1)
          }),
        50,
      )
      return true
    }
    if (action === 'arm-shutdown') {
      assert(!shutdownArmed && !shutdownStarted && nativeViews().length === 1)
      shutdownArmed = true
      return true
    }
    if (action === 'shutdown-state') {
      assert(shutdownStarted, 'No pending native execution reached shutdown')
      await shutdownStarted
      const records = [...guests.values()]
      return {
        pendingObserved: true,
        allDestroyed: records.every((record) => record.destroyed),
        attachedViews: nativeViews().length,
      }
    }
    if (action === 'quit') {
      setTimeout(() => app.quit(), 50)
      return true
    }
    if (action === 'capture') {
      assert(rect && rect.width > 0 && rect.height > 0)
      const image =
        record && !record.destroyed
          ? await record.contents.capturePage({
              x: 0,
              y: 0,
              width: rect.width,
              height: rect.height,
            })
          : await owner.capturePage(rect)
      assert(!image.isEmpty(), 'No native image was captured')
      const resized = image.resize({ width: rect.width, height: rect.height })
      const sample = [
        ...resized
          .toBitmap({ scaleFactor: 1 })
          .subarray((20 * rect.width + 20) * 4, (20 * rect.width + 20) * 4 + 3),
      ].reverse()
      return { png: resized.toPNG().toString('base64'), sample }
    }
    assert(record, 'Unknown native guest')
    if (action === 'crashed') return record.crashed
    assert(!record.destroyed)
    const contents = record.contents
    assert(!contents.isDestroyed())
    switch (action) {
      case 'state':
        return contents.executeJavaScript(guestState)
      case 'storage':
        return contents.executeJavaScript(`(${readStorage})()`)
      case 'seed-storage':
        return contents.executeJavaScript(`(async () => {
        localStorage.setItem('prior-execution', 'disposable');
        sessionStorage.setItem('prior-execution', 'disposable');
        document.cookie = 'prior-execution=disposable; Secure';
        await caches.open('prior-execution');
        await new Promise((resolve, reject) => {
          const request = indexedDB.open('prior-execution');
          request.onsuccess = () => { request.result.close(); resolve(); };
          request.onerror = () => reject(request.error);
        });
        return (${readStorage})();
      })()`)
      case 'click':
        owner.focus()
        await click(contents)
        return true
      case 'policy':
        owner.focus()
        return exercisePolicy(contents, file)
      case 'crash':
        contents.forcefullyCrashRenderer()
        return true
      default:
        throw new Error('Unknown fixture execution observation')
    }
  }
}
