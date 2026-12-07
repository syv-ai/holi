import assert from 'node:assert/strict'
import { app, type BrowserWindow, type WebContents } from 'electron'
import type { MdxExecutionHost } from '../src/main/mdx-execution-contract'
import type { MdxTrustStore } from '../src/main/mdx-trust'

export function createMdxNavigationProbes(
  host: MdxExecutionHost,
  trust: MdxTrustStore,
  getWindow: () => BrowserWindow | null,
) {
  const guests = new Map<number, WebContents>()
  const deliveries: Array<{ remote: string; path: string; heading?: string }> = []
  const external: string[] = []
  const callbacks: Array<{ href: string; completed: boolean }> = []
  const inputs: unknown[] = []
  const policy: unknown[] = []
  let inCallback = 0
  let held: { admitted: boolean; release(): void; promise: Promise<void> } | null = null
  app.on('web-contents-created', (_event, contents) => {
    contents.once('did-start-navigation', ({ url }) => {
      if (!url.startsWith('https://mdx-execution.invalid/')) return
      guests.set(contents.id, contents)
      const observeNavigation = (event: { url: string; defaultPrevented: boolean }) => {
        policy.push({
          id: contents.id,
          event: 'navigation',
          url: event.url,
          prevented: event.defaultPrevented,
        })
      }
      contents.on('will-navigate', observeNavigation)
      contents.on('will-frame-navigate', observeNavigation)
      contents.on('did-navigate-in-page', (_event, url) =>
        policy.push({ id: contents.id, event: 'history', url }),
      )
      contents.on('did-create-window', () =>
        policy.push({ id: contents.id, event: 'popup-created' }),
      )
      contents.session.webRequest.onErrorOccurred((details) => {
        policy.push({
          id: contents.id,
          event: 'request-error',
          url: details.url,
          error: details.error,
        })
      })
    })
  })
  const executionHost: MdxExecutionHost = {
    start(input) {
      return host.start({
        ...input,
        async activateLink(href) {
          const receipt = { href, completed: false }
          callbacks.push(receipt)
          inCallback++
          try {
            return (await input.activateLink?.(href)) ?? null
          } finally {
            inCallback--
            receipt.completed = true
          }
        },
      })
    },
    close: () => host.close(),
  }
  const trustStore: MdxTrustStore = {
    ...trust,
    async status(owner) {
      if (inCallback && held && !held.admitted) {
        held.admitted = true
        await held.promise
      }
      return trust.status(owner)
    },
  }
  return {
    executionHost,
    trustStore,
    showPath(remote: string, path: string, options: { heading?: string }) {
      const delivery = { remote, path, ...options }
      deliveries.push(delivery)
      const owner = getWindow()
      assert(owner && !owner.isDestroyed())
      owner.webContents.send('vault:open', delivery)
    },
    async openExternal(url: string) {
      external.push(url)
    },
    release() {
      held?.release()
      held = null
    },
    async probe(input: unknown) {
      const { action, id, selector, expression, keyboard } = input as {
        action: string
        id: number
        selector: string
        expression: string
        keyboard: boolean
      }
      if (action === 'receipts')
        return { deliveries, external, callbacks, inputs, policy, held: held?.admitted ?? false }
      if (action === 'arm') {
        assert(!held)
        let release!: () => void
        const promise = new Promise<void>((resolve) => {
          release = resolve
        })
        held = { admitted: false, release, promise }
        return true
      }
      if (action === 'release') {
        held?.release()
        held = null
        return true
      }
      const contents = guests.get(id)
      assert(contents, 'Unknown captured navigation guest')
      if (action === 'closed') return contents.isDestroyed()
      assert(!contents.isDestroyed(), 'Captured navigation guest is destroyed')
      if (action === 'download') {
        contents.downloadURL('https://example.invalid/native-download')
        return true
      }
      if (action === 'evaluate') return contents.executeJavaScript(expression)
      if (action === 'input') {
        getWindow()?.focus()
        contents.focus()
        const layout = await contents.executeJavaScript(`(() => {
          const target = document.querySelector(${JSON.stringify(selector)});
          if (!target) throw Error('Native input target absent');
          target.scrollIntoView({block:'center'});
          const r = target.getBoundingClientRect();
          const x = Math.round(r.x+r.width/2), y = Math.round(r.y+r.height/2);
          const hit = document.elementFromPoint(x,y);
          window.nativeNavigationInputs ??= [];
          for (const type of ['click','keydown']) target.addEventListener(type, event => {
            window.nativeNavigationInputs.push({type, trusted:event.isTrusted, active:navigator.userActivation.isActive, key:event.key});
          }, {once:true});
          return {x,y,rect:{x:r.x,y:r.y,width:r.width,height:r.height},hit:hit?.outerHTML.slice(0,800),matches:target===hit || target.contains(hit),url:location.href,viewport:{width:innerWidth,height:innerHeight}};
        })()`)
        const receipt = {
          id,
          selector,
          keyboard,
          layout,
          dispatched: [] as string[],
          events: null as unknown,
        }
        inputs.push(receipt)
        assert(
          layout.matches && layout.rect.width > 0 && layout.rect.height > 0,
          'Native navigation input missed target: ' + JSON.stringify(receipt),
        )
        const send = async (method: string, params: object) => {
          await contents.debugger.sendCommand(method, params)
          receipt.dispatched.push(method + ':' + ('type' in params ? params.type : ''))
        }
        if (keyboard) {
          await contents.executeJavaScript(
            `document.querySelector(${JSON.stringify(selector)}).focus()`,
          )
          for (const type of ['keyDown', 'keyUp'])
            await send('Input.dispatchKeyEvent', {
              type,
              key: 'Enter',
              code: 'Enter',
              windowsVirtualKeyCode: 13,
            })
        } else {
          const point = { x: layout.x, y: layout.y }
          await send('Input.dispatchMouseEvent', { ...point, type: 'mouseMoved' })
          for (const type of ['mousePressed', 'mouseReleased'])
            await send('Input.dispatchMouseEvent', {
              ...point,
              type,
              button: 'left',
              clickCount: 1,
            })
        }
        if (!contents.isDestroyed())
          receipt.events = await contents
            .executeJavaScript('window.nativeNavigationInputs')
            .catch((error) => ({ unavailable: String(error) }))
        return receipt
      }
      throw new Error('Unknown navigation probe')
    },
  }
}
