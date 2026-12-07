import { EventEmitter } from 'node:events'
import { setImmediate } from 'node:timers/promises'
import type { Debugger } from 'electron'
import { JSDOM } from 'jsdom'
import { describe, expect, it } from 'vitest'
import { createMdxExecutionInput } from '../src/main/mdx-execution-input'
import { within } from './fixtures/fixture-deadline'

function deferred() {
  let resolve!: () => void
  const promise = new Promise<void>((done) => {
    resolve = done
  })
  return { promise, resolve }
}

function nativeInput() {
  const debug = new EventEmitter()
  const dom = new JSDOM('<h1>Notes</h1><h2>Notes</h2><output>7</output>', {
    runScripts: 'outside-only',
    url: 'https://mdx.invalid/doc',
  })
  const scrolled: Element[] = []
  dom.window.HTMLElement.prototype.scrollIntoView = function () {
    scrolled.push(this)
  }
  const captured = deferred()
  const resume = deferred()
  let delayEvaluation = true
  let revision = 1
  let retirements = 0
  let binding = ''
  const created = (context: Record<string, unknown>) =>
    debug.emit('message', {}, 'Runtime.executionContextCreated', { context })
  const sendCommand = async (method: string, params: Record<string, unknown> = {}) => {
    switch (method) {
      case 'Page.enable':
        return {}
      case 'Page.getFrameTree':
        return { frameTree: { frame: { id: 'main-frame', url: 'https://mdx.invalid/doc' } } }
      case 'Runtime.enable':
        created({
          id: 7,
          name: '',
          auxData: { frameId: 'main-frame', isDefault: true, type: 'default' },
        })
        return {}
      case 'Runtime.addBinding':
        binding = String(params.name)
        return {}
      case 'Page.addScriptToEvaluateOnNewDocument':
        created({
          id: 8,
          name: params.worldName,
          auxData: { frameId: 'main-frame', isDefault: false, type: 'isolated' },
        })
        created({
          id: 9,
          name: params.worldName,
          auxData: { frameId: 'blocked-child-frame', isDefault: false, type: 'isolated' },
        })
        dom.window.eval(String(params.source))
        return {}
      case 'Runtime.evaluate': {
        if (params.contextId !== 8) throw new Error('Unknown execution context')
        const value: unknown = dom.window.eval(String(params.expression))
        if (delayEvaluation) {
          delayEvaluation = false
          captured.resolve()
          await resume.promise
        }
        return { result: { value } }
      }
      default:
        throw new Error(`Unsupported CDP command: ${method}`)
    }
  }
  Object.assign(debug, { sendCommand })
  const input = createMdxExecutionInput({
    debug: debug as Debugger,
    documentUrl: 'https://mdx.invalid/doc',
    isCurrent: () => retirements === 0,
    retire() {
      retirements++
    },
    async activateLink(href) {
      const requestedRevision = revision
      return { heading: href.slice(1), current: () => revision === requestedRevision }
    },
  })
  return {
    input,
    dom,
    scrolled,
    captured,
    resume,
    get retirements() {
      return retirements
    },
    advanceRevision() {
      revision++
    },
    activate() {
      debug.emit('message', {}, 'Runtime.bindingCalled', {
        name: binding,
        executionContextId: 8,
        payload: JSON.stringify({ href: '#notes-1' }),
      })
    },
  }
}

describe('MDX native input adapter heading activation', () => {
  it.each([false, true])(
    'scrolls only while the activation revision owns the delayed DOM capture (superseded: %s)',
    async (superseded) => {
      const guest = nativeInput()
      try {
        await guest.input.install()
        const heading = guest.dom.window.document.querySelector('h2')!
        guest.activate()
        await within(guest.captured.promise, 3000, 'native heading capture')
        if (superseded) guest.advanceRevision()
        guest.resume.resolve()
        await setImmediate()
        expect(guest.scrolled).toHaveLength(superseded ? 0 : 1)
        if (!superseded) expect(guest.scrolled[0]).toBe(heading)
        expect(guest.retirements).toBe(0)
        expect(guest.dom.window.document.querySelector('output')?.textContent).toBe('7')
        if (superseded) {
          guest.activate()
          await setImmediate()
          expect(guest.scrolled).toHaveLength(1)
          expect(guest.scrolled[0]).toBe(heading)
        }
      } finally {
        guest.resume.resolve()
        guest.dom.window.close()
      }
    },
  )
})
