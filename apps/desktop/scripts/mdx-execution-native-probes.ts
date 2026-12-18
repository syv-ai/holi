import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { createSocket } from 'node:dgram'
import { createServer } from 'node:http'
import { createServer as createSocketServer } from 'node:net'
import { basename } from 'node:path'
import { fileURLToPath } from 'node:url'
import { setTimeout as delay } from 'node:timers/promises'
import { app, nativeImage, netLog, session, WebContentsView, webContents } from 'electron'
import type { BrowserWindow, Rectangle, WebContents } from 'electron'
import { startMdxNativeTraffic } from './mdx-native-netlog'
import { rejectOnRetirement } from './mdx-native-smoke-ui.mjs'

type RenderPause = { paused: boolean; done: Promise<void>; release: () => void }

const origin = 'https://mdx-execution.invalid'
const marker = 'holi-native-default-credential-507'
const priorExecution = 'holi-native-prior-execution'
const probeStorage = `(async () => {
  const operations = {
    localRead: () => localStorage.getItem('${marker}'),
    localWrite: () => localStorage.setItem('${priorExecution}', 'synthetic-only'),
    sessionRead: () => sessionStorage.length,
    sessionWrite: () => sessionStorage.setItem('${priorExecution}', 'synthetic-only'),
    cookieRead: () => document.cookie,
    cookieWrite: () => { document.cookie = '${priorExecution}=synthetic-only; Secure' },
    databaseRead: () => indexedDB.databases(),
    databaseWrite: () => indexedDB.open('${priorExecution}'),
    cacheRead: () => caches.keys(),
    cacheWrite: () => caches.open('${priorExecution}'),
  };
  const denials = {};
  for (const [name, run] of Object.entries(operations)) {
    try { await run(); denials[name] = 'allowed'; }
    catch (error) { denials[name] = error.name; }
  }
  return { origin: self.origin, denials };
})()`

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
  firstTheme:document.querySelector('[data-first-theme]')?.dataset.firstTheme,
  counter:document.querySelector('#counter')?.textContent,
  counterLabel:document.querySelector('#counter')?.getAttribute('aria-label'),
  heading:document.querySelector('h1')?.textContent,
  dark:matchMedia('(prefers-color-scheme: dark)').matches,
  label:document.querySelector('section p')?.textContent,
  child:document.querySelector('h2')?.textContent,
  x:document.querySelector('#animation')?.getBoundingClientRect().x,
  independentWindow:window.top === window && window.parent === window && window.opener === null,
  globals:[typeof process,typeof require,typeof electron,typeof holi,typeof holiSmoke,
    typeof ipcRenderer,typeof module,typeof Buffer],
}))()`

async function click(contents: WebContents, selector = '#counter', retired?: Promise<void>) {
  const observeRetirement = <T>(operation: Promise<T>) =>
    retired ? rejectOnRetirement(operation, retired) : operation
  const layout = await contents.executeJavaScript(`(() => {
    const target = document.querySelector(${JSON.stringify(selector)});
    if (!target) throw Error('Native click target is absent');
    target.scrollIntoView({block:'center'});
    const box = target.getBoundingClientRect();
    const x = Math.round(box.x + box.width/2), y = Math.round(box.y + box.height/2);
    const hit = document.elementFromPoint(x,y);
    window.nativeClickReceipt = {events:[]};
    target.addEventListener('click', event => window.nativeClickReceipt.events.push({
      trusted:event.isTrusted, active:navigator.userActivation.isActive,
    }), {once:true});
    return {x,y,rect:{x:box.x,y:box.y,width:box.width,height:box.height},
      hit:hit?.outerHTML.slice(0,800),matches:target===hit || target.contains(hit),
      url:location.href,viewport:{width:innerWidth,height:innerHeight},focused:document.hasFocus()};
  })()`)
  const receipt = { layout, dispatched: [] as string[], events: null as unknown }
  console.log('MDX_NATIVE_CLICK_LAYOUT:' + JSON.stringify(receipt))
  assert(
    layout.matches && layout.rect.width > 0 && layout.rect.height > 0,
    'Native click target failed hit test: ' + JSON.stringify(receipt),
  )
  const point = { x: layout.x, y: layout.y }
  for (const type of ['mouseMoved', 'mousePressed', 'mouseReleased']) {
    await observeRetirement(
      contents.debugger.sendCommand('Input.dispatchMouseEvent', {
        ...point,
        type,
        ...(type === 'mouseMoved' ? {} : { button: 'left', clickCount: 1 }),
      }),
    )
    receipt.dispatched.push(type)
  }
  receipt.events = await observeRetirement(
    contents
      .executeJavaScript('window.nativeClickReceipt.events')
      .catch((error) => ({ unavailable: String(error) })),
  )
  console.log('MDX_NATIVE_CLICK_RECEIPT:' + JSON.stringify(receipt))
  return receipt.events
}

async function clickMediaControl(contents: WebContents, selector: string, retired: Promise<void>) {
  const debug = contents.debugger
  const observeRetirement = <T>(operation: Promise<T>) => rejectOnRetirement(operation, retired)
  await observeRetirement(debug.sendCommand('DOM.enable'))
  const mediaHost = await observeRetirement(
    contents.executeJavaScript(`(() => {
    const host = document.querySelector(${JSON.stringify(selector)});
    if (!host || !host.controls) throw Error('Native media control is absent');
    host.scrollIntoView({ block: 'center' });
    host.__holiMediaInput = [];
    for (const type of ['play', 'playing', 'pause']) host.addEventListener(type, event =>
      host.__holiMediaInput.push({ type, trusted: event.isTrusted,
        active: navigator.userActivation.isActive }), { once: type === 'play' });
    return true;
  })()`),
  )
  assert(mediaHost)
  const { root: liveRoot } = await observeRetirement(
    debug.sendCommand('DOM.getDocument', { depth: -1, pierce: true }),
  )
  const locateHost = (node: any): any => {
    if (node.nodeName.toLowerCase() === selector.split(':')[0] && node.backendNodeId) {
      const attrs = node.attributes ?? []
      if (attrs.includes('controls')) return node
    }
    for (const child of node.children ?? []) {
      const found = locateHost(child)
      if (found) return found
    }
    return null
  }
  const wanted = selector.match(/nth-of-type\((\d+)\)/)?.[1]
  const allHosts: any[] = []
  const collect = (node: any) => {
    if (node.nodeName.toLowerCase() === selector.split(':')[0] && node.backendNodeId)
      allHosts.push(node)
    for (const child of node.children ?? []) collect(child)
  }
  collect(liveRoot)
  const host = allHosts[Number(wanted ?? 1) - 1] ?? locateHost(liveRoot)
  assert(host, 'Native media host is absent from the live DOM')
  const findControl = (node: any): any => {
    if (
      node.attributes?.some((value: string) => value.includes('-webkit-media-controls-play-button'))
    )
      return node
    for (const child of node.children ?? []) {
      const found = findControl(child)
      if (found) return found
    }
    return null
  }
  const control = (host.shadowRoots ?? []).map(findControl).find(Boolean)
  assert(control?.backendNodeId, 'Chromium did not expose the native media play button')
  const resolved = await observeRetirement(
    debug.sendCommand('DOM.resolveNode', { backendNodeId: control.backendNodeId }),
  )
  assert(resolved.object?.objectId, 'Native control could not be instrumented')
  try {
    await observeRetirement(
      debug.sendCommand('Runtime.callFunctionOn', {
        objectId: resolved.object.objectId,
        functionDeclaration: `function () {
          this.getRootNode().addEventListener('keydown', event => {
            window.__holiMediaKeys.push({ key: event.key, trusted: event.isTrusted });
          }, true);
        }`,
      }),
    )
  } finally {
    await debug.sendCommand('Runtime.releaseObject', { objectId: resolved.object.objectId })
  }
  const model = await observeRetirement(
    debug.sendCommand('DOM.getBoxModel', { backendNodeId: control.backendNodeId }),
  )
  const quad = model.model?.content
  assert(quad?.length === 8, 'Native media play button has no live box model')
  const x = (quad[0] + quad[2] + quad[4] + quad[6]) / 4
  const y = (quad[1] + quad[3] + quad[5] + quad[7]) / 4
  const hit = await observeRetirement(
    contents.executeJavaScript(`(() => {
    const host = document.querySelector(${JSON.stringify(selector)});
    const box = host.getBoundingClientRect();
    return { x: ${x}, y: ${y}, host: {x: box.x, y: box.y, width: box.width, height: box.height},
      focused: document.hasFocus(), url: location.href };
  })()`),
  )
  assert(hit.host.width > 0 && hit.host.height > 0)
  const hitNode = await observeRetirement(
    debug.sendCommand('DOM.getNodeForLocation', {
      x: Math.round(x),
      y: Math.round(y),
      includeUserAgentShadowDOM: true,
    }),
  )
  assert.equal(
    hitNode.backendNodeId,
    control.backendNodeId,
    'Live point missed the native play button',
  )
  const receipt = {
    layout: hit,
    nativeControl: control.nodeName,
    dispatched: [] as string[],
    events: null as unknown,
  }
  for (const type of ['mouseMoved', 'mousePressed', 'mouseReleased']) {
    await observeRetirement(
      debug.sendCommand('Input.dispatchMouseEvent', {
        type,
        x,
        y,
        ...(type === 'mouseMoved' ? {} : { button: 'left', clickCount: 1 }),
      }),
    )
    receipt.dispatched.push(type)
  }
  await until(
    () =>
      contents.executeJavaScript(
        `document.querySelector(${JSON.stringify(selector)}).__holiMediaInput.length > 0`,
      ),
    'trusted native media control activation',
  )
  receipt.events = await observeRetirement(
    contents.executeJavaScript(
      `document.querySelector(${JSON.stringify(selector)}).__holiMediaInput`,
    ),
  )
  console.log('MDX_NATIVE_MEDIA_CONTROL:' + JSON.stringify(receipt))
  return receipt
}

async function dropFile(contents: WebContents, canary: string) {
  await contents.executeJavaScript(`(() => {
    window.nativeDragEvents = [];
    for (const type of ['dragenter', 'dragover', 'drop']) document.addEventListener(type, event => {
      event.preventDefault();
      window.nativeDragEvents.push({ type, trusted: event.isTrusted,
        files: Array.from(event.dataTransfer.files, file => file.name) });
    });
  })()`)
  const data = {
    items: [{ mimeType: 'text/plain', data: 'synthetic drag control' }],
    files: [canary],
    dragOperationsMask: 1,
  }
  for (const type of ['dragEnter', 'dragOver', 'drop']) {
    await contents.debugger.sendCommand('Input.dispatchDragEvent', { type, x: 24, y: 24, data })
  }
  return contents.executeJavaScript('window.nativeDragEvents')
}

async function exerciseFileInputs(contents: WebContents, canary: string) {
  const debug = contents.debugger
  assert(debug.isAttached(), 'Production debugger is not running')
  const choosers: Array<{ mode?: string; backendNodeId?: number }> = []
  const observeChooser = (_event: Electron.Event, method: string, params: object) => {
    if (method === 'Page.fileChooserOpened') choosers.push(params)
  }
  debug.on('message', observeChooser)
  try {
    const pickers = ['showOpenFilePicker', 'showSaveFilePicker', 'showDirectoryPicker']
    assert.deepEqual(
      await contents.executeJavaScript(`
      ${JSON.stringify(pickers)}.map(name => typeof window[name])
    `),
      pickers.map(() => 'undefined'),
      'FileSystemAccessLocal was not disabled',
    )
    await contents.executeJavaScript(`(() => {
      const container = document.createElement('div');
      Object.assign(container.style, { position:'fixed', zIndex:'100', bottom:'8px', left:'8px' });
      const input = document.createElement('input');
      input.type = 'file'; input.id = 'native-file-input'; input.style.width = '124px';
      const button = document.createElement('button');
      button.id = 'native-modern-picker'; button.textContent = 'File picker denial';
      const result = window.nativeFileInputs = { changes:0 };
      const activation = event => ({ trusted:event.isTrusted, active:navigator.userActivation.isActive });
      input.addEventListener('click', event => { result.input = activation(event); });
      input.addEventListener('change', () => result.changes++);
      input.addEventListener('cancel', event => {
        result.cancelled = { trusted:event.isTrusted, files:input.files.length };
      });
      button.addEventListener('click', async event => {
        const gesture = activation(event);
        const denials = {};
        for (const name of ${JSON.stringify(pickers)}) {
          try { await window[name](); denials[name] = 'allowed'; }
          catch (error) { denials[name] = error.name; }
        }
        result.modern = { ...gesture, denials };
      });
      container.append(input, button);
      document.body.append(container);
    })()`)
    await click(contents, '#native-file-input')
    const cancelled = await until(async () => {
      const report = await contents.executeJavaScript('window.nativeFileInputs')
      return report.cancelled && choosers.length ? report : null
    }, 'production debugger interception and trusted input cancellation').catch(async (error) => {
      throw new Error(
        error.message +
          ': ' +
          JSON.stringify({
            choosers,
            input: await contents.executeJavaScript('window.nativeFileInputs'),
          }),
      )
    })
    assert.deepEqual(cancelled, {
      changes: 0,
      input: { trusted: true, active: true },
      cancelled: { trusted: true, files: 0 },
    })
    assert.equal(choosers.length, 1)
    assert.equal(choosers[0]?.mode, 'selectSingle')
    assert(choosers[0]?.backendNodeId, 'Chromium did not identify an HTML input chooser')
    await click(contents, '#native-modern-picker')
    const modern = await until(
      () => contents.executeJavaScript('window.nativeFileInputs.modern'),
      'activated modern picker attempts',
    )
    assert.deepEqual(modern, {
      trusted: true,
      active: true,
      denials: Object.fromEntries(pickers.map((name) => [name, 'TypeError'])),
    })
    assert.equal(choosers.length, 1, 'Modern pickers reached the file chooser')
    assert.deepEqual(await dropFile(contents, canary), [], 'Page received a trusted file transfer')
    return { htmlChooserCancelled: true, modernPickersDenied: true, trustedDropSuppressed: true }
  } finally {
    debug.off('message', observeChooser)
    if (!contents.isDestroyed())
      await contents.executeJavaScript(
        "document.querySelector('#native-file-input')?.parentElement.remove()",
      )
  }
}

async function exercisePolicy(contents: WebContents, file: string) {
  let requests = 0
  let controlRequests = 0
  let httpConnections = 0
  let datagrams = 0
  let preconnections = 0
  const dnsHost = 'dns-prefetch.mdx-native.localhost'
  const server = createServer((request, response) => {
    if (request.url === '/control') controlRequests++
    else requests++
    response
      .writeHead(200, { 'content-type': 'text/html' })
      .end('<!doctype html><title>Local Chromium control</title>')
  })
  server.on('connection', () => httpConnections++)
  server.on('upgrade', (_request, socket) => {
    requests++
    socket.destroy()
  })
  const speculative = createSocketServer((socket) => {
    preconnections++
    socket.destroy()
  })
  const udp = createSocket('udp4')
  udp.on('message', () => datagrams++)
  let stunBindingRequests = 0
  udp.on('message', (message) => {
    if (
      message.length >= 20 &&
      message.readUInt16BE(0) === 0x0001 &&
      message.readUInt32BE(4) === 0x2112a442
    )
      stunBindingRequests++
  })
  try {
    await new Promise<void>((resolve, reject) =>
      server.once('error', reject).listen(0, '127.0.0.1', resolve),
    )
    await new Promise<void>((resolve, reject) =>
      udp.once('error', reject).bind(0, '127.0.0.1', resolve),
    )
    await new Promise<void>((resolve, reject) =>
      speculative.once('error', reject).listen(0, '127.0.0.1', resolve),
    )
    const speculativeAddress = speculative.address()
    assert(speculativeAddress && typeof speculativeAddress !== 'string')
    const address = server.address()
    assert(address && typeof address !== 'string')
    const endpoint = `http://127.0.0.1:${address.port}`
    const hints = {
      'dns-prefetch': `http://${dnsHost}`,
      preconnect: `http://127.0.0.1:${speculativeAddress.port}/`,
    }
    const args = { endpoint, hints, stun: `stun:127.0.0.1:${udp.address().port}`, file }
    const canary = fileURLToPath(file)
    const finish = await startMdxNativeTraffic(
      'execution guest',
      `http://control.mdx-native.localhost:${address.port}/control`,
      {
        dnsHost,
        async run(control) {
          assert.notEqual(control.session, contents.session)
          assert.notEqual(control.session, session.defaultSession)
          let preconnectHint = false
          const connect = (_event: Electron.Event, url: string) => {
            if (url !== hints.preconnect) return
            preconnectHint = true
            control.session.preconnect({ url })
          }
          const ses = control.session
          ses.setPermissionRequestHandler((_contents, permission, answer) =>
            answer(permission === 'media'),
          )
          ses.setPermissionCheckHandler((_contents, permission) => permission === 'media')
          ses.on('preconnect', connect)
          try {
            const mediaKinds = await control.executeJavaScript(`(async () => {
              const stream = await navigator.mediaDevices.getUserMedia({ video:true, audio:true });
              const tracks = stream.getTracks();
              const kinds = tracks.map(track => track.kind).sort();
              tracks.forEach(track => track.stop());
              return kinds;
            })()`)
            assert.deepEqual(
              mediaKinds,
              ['audio', 'video'],
              'Virtual media control did not obtain both tracks',
            )
            await control.executeJavaScript(`(async () => {
              for (const [rel, href] of Object.entries(${JSON.stringify(hints)})) {
                document.head.append(Object.assign(document.createElement('link'), { rel, href }));
              }
              const peer = window.nativeControlPeer = new RTCPeerConnection({
                iceServers:[{urls:${JSON.stringify(args.stun)}}],
              });
              peer.createDataChannel('native-check');
              await peer.setLocalDescription(await peer.createOffer());
            })()`)
            await until(() => preconnectHint && preconnections > 0, 'matched preconnect TCP accept')
            await until(() => stunBindingRequests > 0, 'matched WebRTC STUN binding request')
            control.debugger.attach('1.3')
            const dropped = await dropFile(control, canary)
            assert(
              dropped.some(
                (event: { type: string; trusted: boolean; files: string[] }) =>
                  event.type === 'drop' && event.trusted && event.files.includes(basename(canary)),
              ),
              'Isolated control did not receive the trusted file drop',
            )
            return {
              preconnectHint,
              preconnections,
              stunBindingRequests,
              trustedFileDrop: true,
              mediaKinds,
            }
          } finally {
            ses.off('preconnect', connect)
            await control.executeJavaScript('window.nativeControlPeer?.close()')
          }
        },
      },
    )
    const navigation = { prevented: false }
    const navigate = (event: Electron.Event<Electron.WebContentsWillNavigateEventParams>) => {
      if (event.url === endpoint + '/navigation') navigation.prevented = event.defaultPrevented
    }
    const denied = new Set<string>()
    const missingUrl = new URL('./module/not-published.js', contents.getURL()).href
    const queryUrl = new URL('./module/right/value.js?extra=1', contents.getURL()).href
    const missingRequests = new Set<string>()
    const missingCspDenials: { url: string; type?: string; blockedReason?: string }[] = []
    const observeMissing = (
      _event: Electron.Event,
      method: string,
      params: {
        requestId: string
        request?: { url: string }
        type?: string
        blockedReason?: string
      },
    ) => {
      if (method === 'Network.requestWillBeSent' && params.request?.url === missingUrl)
        missingRequests.add(params.requestId)
      if (method === 'Network.loadingFailed' && missingRequests.has(params.requestId)) {
        missingCspDenials.push({
          url: missingUrl,
          type: params.type,
          blockedReason: params.blockedReason,
        })
      }
    }
    const errors = (details: Electron.OnErrorOccurredListenerDetails) => {
      if (details.error !== 'net::ERR_BLOCKED_BY_CLIENT') return
      if (details.url === endpoint + '/native-download') denied.add('download')
      if (details.url === queryUrl) denied.add('query')
    }
    let downloadCancelled = false
    const onDownload = (event: Electron.Event) => {
      downloadCancelled ||= event.defaultPrevented
    }
    const guestSession = contents.session
    contents.on('will-frame-navigate', navigate)
    guestSession.on('will-download', onDownload)
    guestSession.webRequest.onErrorOccurred(errors)
    contents.debugger.on('message', observeMissing)
    try {
      await contents.debugger.sendCommand('Network.enable')
      const work = contents.executeJavaScript(`window.runExecutionPolicy(${JSON.stringify(args)})`)
      void work.catch(() => {})
      await until(
        () => contents.executeJavaScript('typeof window.runNativePermissionProbe === "function"'),
        'permission click readiness',
      )
      await click(contents)
      await until(
        () => contents.executeJavaScript('typeof window.runNativePermissionProbe === "undefined"'),
        'trusted counter click starts permission probes',
      )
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
      assert.deepEqual(missingCspDenials, [
        { url: missingUrl, type: 'Script', blockedReason: 'csp' },
      ])
      assert(denied.has('query'), 'Electron did not block the query variant')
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
      assert(
        policy.activated,
        'Display capture was not attempted with a real user gesture: ' +
          JSON.stringify(policy.permissions),
      )
      assert.equal(policy.permissions.notification, 'denied')
      assert.match(
        policy.permissions.cameraMicrophone,
        /^(NotAllowedError|SecurityError)$/,
        'Sandboxed guest did not report a media security denial',
      )
      assert.equal(policy.permissions.geolocation, 'Geolocation:1')
      assert.match(
        policy.permissions.display,
        /^(NotAllowedError|NotSupportedError|NotFoundError|SecurityError)$/,
      )
      assert.deepEqual(policy.rtc, { locked: [true, true], denial: 'TypeError' })
      const fileInputs = await exerciseFileInputs(contents, canary)
      assert.equal(requests, 0, 'Guest reached the loopback HTTP or upgrade endpoint')
      assert.equal(httpConnections, 0, 'Guest reached the loopback HTTP listener')
      const guestStunDatagrams = datagrams
      const guestPreconnections = preconnections
      assert.equal(guestStunDatagrams, 0, 'Guest reached the loopback STUN endpoint')
      assert.equal(guestPreconnections, 0, 'Guest opened a speculative connection')
      const transport = await finish()
      assert.equal(requests, 0, 'Unexpected HTTP requests during the matched controls')
      assert.equal(controlRequests, 1, 'Chromium did not reach the positive control')
      return {
        policy,
        transport,
        requests,
        fileInputs,
        guestStunDatagrams,
        guestPreconnections,
        controlAcceptedTcp: httpConnections + preconnections,
        navigationPrevented: true,
        downloadBlocked: true,
        exactRequestRejections: [...denied].sort(),
        missingScriptCspDenial: missingCspDenials[0],
      }
    } finally {
      if (netLog.currentlyLogging) await netLog.stopLogging()
      if (!contents.isDestroyed()) {
        contents.off('will-frame-navigate', navigate)
        contents.debugger.off('message', observeMissing)
      }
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
    await new Promise<void>((resolve) => speculative.close(() => resolve()))
    server.closeAllConnections()
    await new Promise<void>((resolve) => server.close(() => resolve()))
  }
}

async function captureGuest(view: WebContentsView, bounds: Rectangle) {
  const contents = view.webContents
  const deadline = new AbortController()
  const timeout = delay(5000, undefined, { signal: deadline.signal }).then(() => {
    throw new Error('Surface capture timed out')
  })
  const withinBudget = <T>(operation: Promise<T>) => Promise.race([operation, timeout])
  let viewport
  try {
    assert(view.getVisible(), 'The execution view is attached but hidden')
    assert.deepEqual(view.getBounds(), bounds, 'Guest placement changed before capture')
    viewport = await withinBudget(
      contents.executeJavaScript(`new Promise(resolve => {
        const resized = () => {
          if (innerWidth !== ${bounds.width} || innerHeight !== ${bounds.height}) return;
          removeEventListener('resize', resized);
          resolve({
            width: innerWidth, height: innerHeight, scale: devicePixelRatio,
            visibility: document.visibilityState,
          });
        };
        addEventListener('resize', resized);
        resized();
      })`),
    )
    assert.equal(viewport.width, bounds.width, 'Guest viewport width differs from placement')
    assert.equal(viewport.height, bounds.height, 'Guest viewport height differs from placement')
    assert(view.getVisible(), 'The execution view became hidden before capture')
    assert.deepEqual(
      view.getBounds(),
      bounds,
      'Guest placement changed while awaiting its viewport',
    )
    const { data } = await withinBudget(
      contents.debugger.sendCommand('Page.captureScreenshot', {
        format: 'png',
        fromSurface: true,
      }),
    )
    const image = nativeImage.createFromBuffer(Buffer.from(data, 'base64'))
    assert(!image.isEmpty(), 'No native guest image was captured')
    const size = image.getSize()
    assert(
      Math.abs(size.width - bounds.width * viewport.scale) <= 1,
      'Guest capture width differs from its surface',
    )
    assert(
      Math.abs(size.height - bounds.height * viewport.scale) <= 1,
      'Guest capture height differs from its surface',
    )
    assert(view.getVisible(), 'The execution view became hidden during capture')
    assert.deepEqual(view.getBounds(), bounds, 'Guest placement changed during capture')
    return image
  } catch (error) {
    throw new Error(
      `Native guest compositor capture at ${JSON.stringify({ bounds, viewport })}: ${error}`,
      { cause: error },
    )
  } finally {
    deadline.abort()
  }
}

async function capturePlacement(
  owner: BrowserWindow,
  rect: Rectangle,
  view?: WebContentsView,
  cssPixels = false,
) {
  const { width, height } = rect
  const bounds = view?.getBounds()
  const background = await owner.webContents.capturePage(rect).catch((error) => {
    throw new Error(`Native owner capture at ${JSON.stringify(rect)}: ${error}`, { cause: error })
  })
  assert(!background.isEmpty(), 'No native owner image was captured')
  const size = { width, height }
  if (!view || !bounds) return { png: background.resize(size).toPNG().toString('base64'), size }

  const left = bounds.x - rect.x
  const top = bounds.y - rect.y
  assert(left >= 0 && top >= 0 && left + bounds.width <= width && top + bounds.height <= height)
  const points: { x: number; y: number }[] = cssPixels
    ? await view.webContents.executeJavaScript(`(() => {
      const card = document.querySelector('#css-card').getBoundingClientRect();
      const image = document.querySelector('#css-image').getBoundingClientRect();
      return [{x: card.x + 16, y: card.y + 16},
        {x: Math.floor(image.x + image.width / 2), y: Math.floor(image.y + image.height / 2)}];
    })()`)
    : []
  const guest = await captureGuest(view, bounds)
  const surface = guest
    .resize({ width: bounds.width, height: bounds.height })
    .toBitmap({ scaleFactor: 1 })
  const canvas = background.resize({ width, height }).toBitmap({ scaleFactor: 1 })
  const stride = bounds.width * 4
  assert.equal(surface.length, stride * bounds.height)
  assert.equal(canvas.length, width * height * 4)
  for (let y = 0; y < bounds.height; y++) {
    for (let x = 0; x < bounds.width; x++) {
      const from = y * stride + x * 4
      const to = ((top + y) * width + left + x) * 4
      const remaining = (255 - surface[from + 3]!) / 255
      for (let channel = 0; channel < 4; channel++) {
        canvas[to + channel] =
          surface[from + channel]! + Math.round(canvas[to + channel]! * remaining)
      }
    }
  }
  const sample = [...surface.subarray(20 * stride + 80, 20 * stride + 83)].reverse()
  return {
    png: nativeImage.createFromBitmap(canvas, { width, height }).toPNG().toString('base64'),
    sample,
    pixels: points.map(({ x, y }) => {
      assert(Number.isInteger(x) && Number.isInteger(y) && x >= 0 && y >= 0)
      assert(x < bounds.width && y < bounds.height, 'CSS sample lies outside the native guest')
      const offset = y * stride + x * 4
      assert.equal(surface[offset + 3], 255)
      return [...surface.subarray(offset, offset + 3)].reverse()
    }),
    size,
    guestSha256: createHash('sha256').update(surface).digest('hex'),
  }
}

function watchNativeStartup(
  owner: BrowserWindow,
  acknowledgedTheme: (contentsId: number) => string | null,
) {
  const launches = new Map<
    number,
    {
      contents: WebContents
      pauses: number
      release: 'render' | 'fail' | null
      attachments: Array<{ bounds: Rectangle; acknowledgedTheme: string | null }>
    }
  >()
  const parent = owner.contentView
  const addChildView = parent.addChildView
  parent.addChildView = (...args) => {
    addChildView.apply(parent, args)
    const [view] = args
    if (!(view instanceof WebContentsView) || !parent.children.includes(view)) return
    const contents = view.webContents
    const entry = launches.get(contents.id)
    if (entry) {
      entry.attachments.push({
        bounds: view.getBounds(),
        acknowledgedTheme: acknowledgedTheme(contents.id),
      })
    }
  }
  return {
    observe(contents: WebContents) {
      const launch = { contents, pauses: 0, release: null, attachments: [] }
      launches.set(contents.id, launch)
      contents.on('console-message', ({ message }) => {
        if (message === 'HOLI_NATIVE_STARTUP_PAUSED') launch.pauses++
      })
    },
    snapshot() {
      return [...launches].map(([id, launch]) => ({
        id,
        pauses: launch.pauses,
        release: launch.release,
        destroyed: launch.contents.isDestroyed(),
        attachments: launch.attachments,
      }))
    },
    async release(id: number, outcome: unknown) {
      assert(outcome === 'render' || outcome === 'fail', 'Unknown startup gate outcome')
      const launch = launches.get(id)
      assert(
        launch && launch.pauses === 1 && launch.release === null && !launch.contents.isDestroyed(),
      )
      assert.equal(
        await launch.contents.executeJavaScript(
          `window.releaseNativeStartup(${JSON.stringify(outcome)})`,
        ),
        true,
      )
      launch.release = outcome
    },
    close() {
      parent.addChildView = addChildView
    },
  }
}

function observeCssResources(contents: WebContents) {
  const debug = contents.debugger
  const requests = new Map<string, { url: string; method: string; frameId: string }>()
  const responses = new Map<string, { url: string; type: string; status: number; mime: string }>()
  const finished = new Set<string>()
  debug.on('message', (_event, method, params) => {
    if (method === 'Network.requestWillBeSent') {
      requests.set(params.requestId, {
        url: params.request.url,
        method: params.request.method,
        frameId: params.frameId,
      })
    } else if (
      method === 'Network.responseReceived' &&
      ['Stylesheet', 'Image', 'Font'].includes(params.type)
    ) {
      responses.set(params.requestId, {
        url: params.response.url,
        type: params.type,
        status: params.response.status,
        mime: params.response.mimeType,
      })
    } else if (method === 'Network.loadingFinished') finished.add(params.requestId)
  })
  const inspect = async () => {
    const layout = await contents.executeJavaScript(`(async () => {
      await document.fonts.ready;
      return {url: location.href, scale: devicePixelRatio,
        background: getComputedStyle(document.querySelector('#css-image')).backgroundImage};
    })()`)
    await debug.sendCommand('DOM.enable')
    await debug.sendCommand('CSS.enable')
    const { root } = await debug.sendCommand('DOM.getDocument')
    const { nodeId } = await debug.sendCommand('DOM.querySelector', {
      nodeId: root.nodeId,
      selector: '#css-glyphs',
    })
    assert(nodeId, 'Font evidence must come from the rendered CSS fixture heading')
    const { fonts } = await debug.sendCommand('CSS.getPlatformFontsForNode', { nodeId })
    const { frameTree } = await debug.sendCommand('Page.getFrameTree')
    assert.equal(frameTree.frame.url, layout.url)
    await until(
      () => [...responses.keys()].filter((id) => finished.has(id)).length >= 4,
      'finished CSS, font and selected image loads',
    )
    const loaded = await Promise.all(
      [...responses].map(async ([requestId, response]) => {
        if (!finished.has(requestId)) return null
        const request = requests.get(requestId)
        assert(request && request.url === response.url)
        assert.equal(request.method, 'GET')
        assert.equal(request.frameId, frameTree.frame.id)
        const { body, base64Encoded } = await debug.sendCommand('Network.getResponseBody', {
          requestId,
        })
        const bytes = Buffer.from(body, base64Encoded ? 'base64' : 'utf8')
        return {
          ...response,
          sha256: createHash('sha256').update(bytes).digest('hex'),
          ...(response.type === 'Stylesheet' ? { css: bytes.toString('utf8') } : {}),
        }
      }),
    )
    return { ...layout, fonts, loaded: loaded.filter(Boolean) }
  }
  const deny = async (variants: unknown) => {
    assert(Array.isArray(variants) && variants.length > 0 && variants.length <= 8)
    for (const { url, kind } of variants) {
      const target = new URL(url)
      assert.equal(target.origin, origin)
      assert.match(
        target.pathname,
        /^\/publication-[a-f0-9]{64}\/\d+\/resource\/(stylesheet|image|font)\/\d+$/,
      )
      assert(['stylesheet', 'image', 'font'].includes(kind))
    }
    const before = new Set(responses.keys())
    const outcomes =
      await contents.executeJavaScript(`Promise.all(${JSON.stringify(variants)}.map(({url, kind}) => {
      if (kind === 'font') return new FontFace('Denied native font', 'url(' + JSON.stringify(url) + ')').load().then(() => false, () => true);
      return new Promise(resolve => {
        const element = document.createElement(kind === 'image' ? 'img' : 'link');
        const done = denied => { element.remove(); resolve(denied); };
        element.onload = () => done(false);
        element.onerror = () => done(true);
        if (kind === 'image') element.src = url;
        else Object.assign(element, {rel: 'stylesheet', href: url, crossOrigin: 'anonymous'});
        document.head.append(element);
      });
    }))`)
    assert.deepEqual(
      outcomes,
      variants.map(() => true),
    )
    const served = [...responses].filter(
      ([id, response]) => !before.has(id) && response.status === 200,
    )
    assert.deepEqual(served, [], 'A rejected CSS request received publication bytes')
    return variants
  }
  return { inspect, deny }
}

export function createMdxExecutionProbes({
  getWindow,
  shutdown,
  pauseQuit,
  replaceOwner,
  file,
  observeCss,
}: {
  getWindow: () => BrowserWindow | null
  shutdown: () => Promise<void>
  pauseQuit: () => { drained: Promise<void>; resume: () => void }
  replaceOwner: () => Promise<void>
  file: string
  observeCss: boolean
}) {
  const guests = new Map<
    number,
    {
      contents: WebContents
      session: Electron.Session
      destroyed: boolean
      retired: Promise<void>
      crashed: boolean
      chooserCancellationInstalled: boolean
      acknowledgedTheme: string | null
      renderPause?: RenderPause
      nativeThemeGate?: Promise<unknown>
      nativePauseGate?: Promise<unknown>
      css?: ReturnType<typeof observeCssResources>
    }
  >()
  let startup: ReturnType<typeof watchNativeStartup> | undefined
  let shutdownArmed = false
  let shutdownStarted: Promise<void> | null = null
  let cssQuit: ReturnType<typeof pauseQuit> | undefined
  let pendingSourceExecuted = false
  const nativeViews = () =>
    getWindow()?.contentView.children.filter((view) => view instanceof WebContentsView) ?? []
  const observe = (_event: Electron.Event, contents: WebContents) => {
    contents.once('did-start-navigation', ({ url }) => {
      if (!url.startsWith(origin + '/')) return
      let retire = () => {}
      const record = {
        contents,
        session: contents.session,
        destroyed: false,
        retired: new Promise<void>((resolve) => {
          retire = resolve
        }),
        crashed: false,
        chooserCancellationInstalled: false,
        acknowledgedTheme: null as string | null,
        renderPause: undefined as RenderPause | undefined,
        css: observeCss ? observeCssResources(contents) : undefined,
      }
      const debug = contents.debugger
      const send = debug.sendCommand.bind(debug)
      debug.sendCommand = (method, params, sessionId) => {
        const result = send(method, params, sessionId)
        if (record.css && method === 'Page.enable' && !sessionId)
          return Promise.all([result, send('Network.enable')]).then(([page]) => page)
        if (method === 'Page.setInterceptFileChooserDialog') {
          record.chooserCancellationInstalled = false
          return result.then((response) => {
            record.chooserCancellationInstalled =
              params?.enabled === true && params?.cancel === true
            return response
          })
        }
        if (method === 'Runtime.evaluate' && record.renderPause && !record.renderPause.paused) {
          const pause = record.renderPause
          return result.then(async (response) => {
            if (
              response.result?.value === true &&
              (await contents.executeJavaScript(
                "Boolean(document.querySelector('[data-first-theme]'))",
              ))
            ) {
              pause.paused = true
              await Promise.race([pause.done, record.retired])
            }
            return response
          })
        }
        if (method === 'Emulation.setEmulatedMedia' && !sessionId) {
          const theme = params?.features?.find(
            ({ name }: { name: string }) => name === 'prefers-color-scheme',
          )?.value
          return result.then((response) => {
            record.acknowledgedTheme = typeof theme === 'string' ? theme : null
            return response
          })
        }
        return result
      }
      guests.set(contents.id, record)
      contents.once('destroyed', () => {
        record.destroyed = true
        retire()
      })
      contents.once('render-process-gone', () => {
        record.crashed = true
      })
      startup?.observe(contents)
      if (shutdownArmed) {
        shutdownArmed = false
        contents.on('console-message', ({ message }) => {
          if (message === 'HOLI_NATIVE_SHUTDOWN_SOURCE_EXECUTED') pendingSourceExecuted = true
        })
        shutdownStarted = Promise.resolve().then(shutdown)
        void shutdownStarted.catch(() => {})
      }
    })
  }
  app.on('web-contents-created', observe)
  app.once('will-quit', () => app.off('web-contents-created', observe))
  return async (input: unknown) => {
    const { action, id, priorId, rect, outcome, cssPixels, variants } = input as {
      action: string
      id: number
      priorId: number
      rect: Rectangle
      outcome: unknown
      cssPixels?: boolean
      variants?: unknown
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
    if (action === 'closed' || action === 'css-session') {
      const closed =
        !!record?.destroyed &&
        !webContents.fromId(id) &&
        !nativeViews().some((view) => view.webContents.id === id)
      if (action === 'closed') return closed
      assert(record?.css)
      return {
        closed,
        handlesHttps: record.session.protocol.isProtocolHandled('https'),
        cookies: (await record.session.cookies.get({ name: priorExecution })).length,
      }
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
      await until(() => !!shutdownStarted, 'pending native execution reaches shutdown')
      await shutdownStarted
      const records = [...guests.values()]
      return {
        pendingObserved: true,
        pendingSourceExecuted,
        allDestroyed: records.every((record) => record.destroyed),
        attachedViews: nativeViews().length,
      }
    }
    if (action === 'css-quit-drained') {
      assert(cssQuit)
      await cssQuit.drained
      return true
    }
    if (action === 'quit' && observeCss) {
      assert(!cssQuit && record?.css && !record.destroyed)
      assert(nativeViews().some((view) => view.webContents === record.contents))
      cssQuit = pauseQuit()
      app.quit()
      return true
    }
    if (action === 'quit' || action === 'finish-css-quit') {
      if (action === 'finish-css-quit') assert(cssQuit)
      setTimeout(() => {
        if (action === 'quit') app.quit()
        else cssQuit?.resume()
      }, 50)
      return true
    }
    if (action === 'watch-startup') {
      assert(!startup && !nativeViews().length)
      startup = watchNativeStartup(owner, (id) => guests.get(id)?.acknowledgedTheme ?? null)
      return true
    }
    if (action === 'startup' || action === 'release-startup' || action === 'finish-startup') {
      assert(startup, 'Native startup is not being observed')
      if (action === 'startup') return startup.snapshot()
      if (action === 'release-startup') return startup.release(id, outcome)
      startup.close()
      startup = undefined
      return true
    }
    if (action === 'capture-placement') {
      const views = nativeViews()
      assert(views.length <= 1)
      return capturePlacement(owner, rect, views[0], observeCss && cssPixels)
    }
    if (action === 'capture') {
      assert(rect && rect.width > 0 && rect.height > 0)
      const view =
        record && !record.destroyed
          ? nativeViews().find((view) => view.webContents === record.contents)
          : undefined
      if (record && !record.destroyed)
        assert(view, 'Capture target is not an attached native guest')
      const image = view
        ? await captureGuest(view, view.getBounds())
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
      case 'arm-render-pause': {
        assert(!record.renderPause)
        let release!: () => void
        const done = new Promise<void>((resolve) => (release = resolve))
        record.renderPause = { paused: false, done, release }
        return true
      }
      case 'render-paused':
        return record.renderPause?.paused === true
      case 'release-render':
        assert(record.renderPause?.paused)
        record.renderPause.release()
        return true
      case 'pause-native-theme': {
        const paused = new Promise<void>((resolve) => {
          const onMessage = (_event: Electron.Event, method: string) => {
            if (method !== 'Debugger.paused') return
            contents.debugger.off('message', onMessage)
            resolve()
          }
          contents.debugger.on('message', onMessage)
        })
        assert(!record.nativePauseGate)
        await contents.debugger.sendCommand('Debugger.enable')
        record.nativePauseGate = contents.debugger.sendCommand('Runtime.evaluate', {
          expression: 'debugger; true',
          returnByValue: true,
          disableBreaks: false,
        })
        void record.nativePauseGate.catch(() => {})
        await paused
        return true
      }
      case 'start-native-theme-gate': {
        assert(!record.nativeThemeGate)
        record.nativeThemeGate = contents.debugger.sendCommand('Runtime.evaluate', {
          expression: `new Promise(resolve => {
            const query = matchMedia('(prefers-color-scheme:dark)');
            query.addEventListener('change', event => resolve({
              dark: matchMedia('(prefers-color-scheme:dark)').matches,
              trusted: event.isTrusted,
            }), { once: true });
          })`,
          awaitPromise: true,
          returnByValue: true,
        })
        void record.nativeThemeGate.catch(() => {})
        return true
      }
      case 'drain-native-theme-gate': {
        assert(record.nativeThemeGate)
        const { result } = (await record.nativeThemeGate) as { result: { value: unknown } }
        record.nativeThemeGate = undefined
        return result.value
      }
      case 'native-theme-snapshot': {
        const { result } = await contents.debugger.sendCommand('Runtime.evaluate', {
          expression: `(() => {
            const theme = document.querySelector('[data-theme]')?.dataset.theme;
            return {
              theme,
              dark: theme === 'dark',
              nativeDark: matchMedia('(prefers-color-scheme:dark)').matches,
            };
          })()`,
          returnByValue: true,
        })
        return result.value
      }
      case 'resume-native-theme': {
        if (!record.nativePauseGate) return true
        await contents.debugger.sendCommand('Debugger.resume')
        await record.nativePauseGate
        record.nativePauseGate = undefined
        return true
      }
      case 'css-resources': {
        const view = nativeViews().find((view) => view.webContents === contents)
        assert(record.css && view)
        await captureGuest(view, view.getBounds())
        return record.css.inspect()
      }
      case 'css-denials':
        assert(record.css && nativeViews().some((view) => view.webContents === contents))
        return record.css.deny(variants)
      case 'media-observation':
        return contents.executeJavaScript(`(() => {
          const images = [...document.querySelectorAll('img')].map((image) => ({
            alt: image.alt,
            complete: image.complete,
            naturalWidth: image.naturalWidth,
            currentSrc: image.currentSrc,
            src: image.src,
            sources: [...image.parentElement.querySelectorAll('source')].map((source) => source.srcset),
          }));
          const media = [...document.querySelectorAll('audio, video')].map((element) => ({
            tag: element.tagName.toLowerCase(),
            src: element.currentSrc,
            duration: element.duration,
            currentTime: element.currentTime,
            paused: element.paused,
            readyState: element.readyState,
            decodedFrames: element instanceof HTMLVideoElement
              ? element.getVideoPlaybackQuality().totalVideoFrames : null,
            trustedEvents: element.__holiMediaEvents ?? [],
          }));
          if (!window.__holiMediaKeys) {
            window.__holiMediaKeys = [];
            document.addEventListener('keydown', event => window.__holiMediaKeys.push({
              key: event.key, trusted: event.isTrusted,
            }), true);
          }
          for (const element of document.querySelectorAll('audio, video')) {
            if (element.__holiMediaObserved) continue;
            element.__holiMediaObserved = true;
            element.__holiMediaEvents = [];
            for (const type of ['play', 'playing', 'pause', 'seeked', 'timeupdate'])
              element.addEventListener(type, event => element.__holiMediaEvents.push({
                type, trusted: event.isTrusted,
              }));
          }
          return { images, media };
        })()`)
      case 'media-scroll':
        return contents.executeJavaScript(`(() => {
          const element = document.querySelector(${JSON.stringify((input as { selector?: string }).selector)});
          if (!element) throw Error('Native media capture target is absent');
          element.scrollIntoView({ block: 'center' });
          return element.getBoundingClientRect().toJSON();
        })()`)
      case 'media-control': {
        const index = Number((input as { index?: number }).index)
        assert(Number.isSafeInteger(index) && index >= 0 && index < 4)
        const tags = ['audio', 'audio', 'video', 'video']
        const selector = `${tags[index]}:nth-of-type(${(index % 2) + 1})`
        assert(nativeViews().some((view) => view.webContents === contents))
        const before = await contents.executeJavaScript(`(() => {
          const element = document.querySelector(${JSON.stringify(selector)});
          if (!element || !element.controls) throw Error('Native media control is absent');
          return { tag: element.tagName, paused: element.paused };
        })()`)
        owner.focus()
        const clicked = await clickMediaControl(contents, selector, record.retired)
        assert(
          Array.isArray(clicked.events) &&
            clicked.events.some(
              (event: any) => event.type === 'play' && event.trusted && event.active,
            ),
          'Native control did not produce trusted, activated playback',
        )
        await until(
          () =>
            contents.executeJavaScript(`(() => {
            const element = document.querySelector(${JSON.stringify(selector)});
            return !element.paused && element.currentTime > 0 &&
              (!(element instanceof HTMLVideoElement) ||
                element.getVideoPlaybackQuality().totalVideoFrames > 0);
          })()`),
          'media playback and initial decoded frame',
        )
        const playing = await contents.executeJavaScript(`(() => {
          const element = document.querySelector(${JSON.stringify(selector)});
          return { currentTime: element.currentTime, paused: element.paused,
            decodedFrames: element instanceof HTMLVideoElement
              ? element.getVideoPlaybackQuality().totalVideoFrames : null };
        })()`)
        assert(
          !playing.paused && playing.currentTime > 0,
          'Trusted native input did not advance media',
        )
        let videoPixels: string[] = []
        if (tags[index] === 'video') {
          await until(async () => {
            const frames = await contents.executeJavaScript(
              `document.querySelector(${JSON.stringify(selector)}).getVideoPlaybackQuality().totalVideoFrames`,
            )
            return frames > playing.decodedFrames ? frames : null
          }, 'additional decoded video frames during playback')
          assert(playing.decodedFrames > 0, 'Video decoded no frames')
          const cropVideo = async () => {
            const rect = await contents.executeJavaScript(`(() => {
              const box = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect();
              return {x: box.x, y: box.y, width: box.width, height: box.height,
                videoWidth: document.querySelector(${JSON.stringify(selector)}).videoWidth,
                videoHeight: document.querySelector(${JSON.stringify(selector)}).videoHeight};
            })()`)
            const { data } = await contents.debugger.sendCommand('Page.captureScreenshot', {
              format: 'png',
              fromSurface: true,
            })
            const image = nativeImage.createFromBuffer(Buffer.from(data, 'base64'))
            const scaleX = image.getSize().width / (await contents.executeJavaScript('innerWidth'))
            const crop = image.crop({
              x: Math.round(rect.x * scaleX),
              y: Math.round(rect.y * scaleX),
              width: Math.round(rect.width * scaleX),
              height: Math.round(
                Math.min(rect.height, (rect.width * rect.videoHeight) / rect.videoWidth - 48) *
                  scaleX,
              ),
            })
            return createHash('sha256').update(crop.toBitmap()).digest('hex')
          }
          videoPixels.push(await cropVideo())
          await delay(350)
          videoPixels.push(await cropVideo())
          assert.notEqual(
            videoPixels[0],
            videoPixels[1],
            'Video pixels did not change during playback',
          )
        }
        const focusedMedia = await contents.executeJavaScript(
          `document.activeElement === document.querySelector(${JSON.stringify(selector)})`,
        )
        assert(focusedMedia, 'Native media element did not retain UA-control keyboard focus')
        await contents.executeJavaScript('window.__holiMediaKeys = []')
        const key = async (type: 'keyDown' | 'keyUp', key: string, code: string, keyCode: number) =>
          contents.debugger.sendCommand('Input.dispatchKeyEvent', {
            type,
            key,
            code,
            windowsVirtualKeyCode: keyCode,
          })
        await key('keyDown', ' ', 'Space', 32)
        await key('keyUp', ' ', 'Space', 32)
        await until(
          () =>
            contents.executeJavaScript(
              `(() => {
                const element = document.querySelector(${JSON.stringify(selector)});
                return element.paused && element.__holiMediaEvents.some(
                  event => event.type === 'pause' && event.trusted);
              })()`,
            ),
          'trusted native keyboard pause event',
        )
        const paused = await contents.executeJavaScript(
          `document.querySelector(${JSON.stringify(selector)}).paused`,
        )
        const pausedTime = await contents.executeJavaScript(
          `document.querySelector(${JSON.stringify(selector)}).currentTime`,
        )
        assert.equal(paused, true, 'Trusted native keyboard input did not pause media')
        await key('keyDown', 'Tab', 'Tab', 9)
        await key('keyUp', 'Tab', 'Tab', 9)
        await key('keyDown', 'ArrowRight', 'ArrowRight', 39)
        await key('keyUp', 'ArrowRight', 'ArrowRight', 39)
        const sought = await until(async () => {
          const time = await contents.executeJavaScript(
            `document.querySelector(${JSON.stringify(selector)}).currentTime`,
          )
          return time > pausedTime ? time : null
        }, 'native keyboard seek')
        assert(sought > pausedTime, 'Trusted native keyboard input did not seek')
        if (tags[index] === 'video') {
          await key('keyDown', ' ', 'Space', 32)
          await key('keyUp', ' ', 'Space', 32)
          await new Promise((resolve) => setTimeout(resolve, 500))
        }
        const keyEvents = await contents.executeJavaScript('window.__holiMediaKeys')
        assert(
          keyEvents.some(
            ({ key, trusted }: { key: string; trusted: boolean }) => key === ' ' && trusted,
          ),
          'The native control did not receive a trusted Space key',
        )
        assert(
          keyEvents.some(
            ({ key, trusted }: { key: string; trusted: boolean }) =>
              key === 'ArrowRight' && trusted,
          ),
          'The native control did not receive a trusted seek key',
        )
        return {
          index,
          before,
          playing,
          paused,
          sought,
          focusedMedia,
          trustedClick: clicked,
          videoPixels,
          keyEvents,
        }
      }
      case 'state':
        return contents.executeJavaScript(guestState)
      case 'storage': {
        assert.notEqual(record.session, session.defaultSession)
        assert.equal(record.session.isPersistent(), false)
        const defaults = await session.defaultSession.cookies.get({ name: marker })
        assert.equal(defaults.length, 1, 'Synthetic default-session credential is missing')
        return {
          ...(await contents.executeJavaScript(probeStorage)),
          cookies: (await record.session.cookies.get({})).length,
        }
      }
      case 'seed-storage': {
        await record.session.cookies.set({
          url: origin,
          name: priorExecution,
          value: 'synthetic-only',
          secure: true,
        })
        return (await record.session.cookies.get({ name: priorExecution })).length
      }
      case 'reused-session':
        assert(guests.get(priorId)?.destroyed, 'Prior guest is still alive')
        return record.session === guests.get(priorId)?.session
      case 'click':
        owner.focus()
        return click(contents, '#counter', record.retired)
      case 'policy':
        assert(
          record.chooserCancellationInstalled,
          'Refusing to click without the production chooser interception',
        )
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
