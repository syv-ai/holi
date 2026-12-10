import '@testing-library/jest-dom/vitest'
import { setTimeout as nodeSetTimeout } from 'node:timers/promises'
import { act, cleanup, configure } from '@testing-library/react'
import { afterEach, beforeEach } from 'vitest'

beforeEach(() => {
  for (const key of Object.keys(localStorage)) {
    if (key.startsWith('holi.workspace.')) localStorage.removeItem(key)
  }
})
afterEach(async () => {
  await act(async () => {
    cleanup()
    await nodeSetTimeout(0)
  })
})

configure({ asyncUtilTimeout: 5_000 })

if (!Element.prototype.hasPointerCapture) {
  Element.prototype.hasPointerCapture = () => false
  Element.prototype.setPointerCapture = () => {}
  Element.prototype.releasePointerCapture = () => {}
}
if (!('moveBefore' in Element.prototype)) {
  Object.defineProperty(Element.prototype, 'moveBefore', {
    configurable: true,
    writable: true,
    value(this: Element, node: Node, before: Node | null) {
      this.insertBefore(node, before)
    },
  })
}
if (!Element.prototype.scrollIntoView) Element.prototype.scrollIntoView = () => {}
if (!Range.prototype.getClientRects) {
  Range.prototype.getClientRects = () => [] as unknown as DOMRectList
}
if (!Element.prototype.scrollTo) Element.prototype.scrollTo = () => {}
HTMLCanvasElement.prototype.getContext = (() =>
  null) as typeof HTMLCanvasElement.prototype.getContext
globalThis.ResizeObserver ??= class {
  observe() {}
  unobserve() {}
  disconnect() {}
}

globalThis.matchMedia ??= ((query: string) => ({
  matches: false,
  media: query,
  onchange: null,
  addListener: () => {},
  removeListener: () => {},
  addEventListener: () => {},
  removeEventListener: () => {},
  dispatchEvent: () => false,
})) as typeof globalThis.matchMedia

const HANDLE_ORIGIN = 10_000
const boundingRect = Element.prototype.getBoundingClientRect
Element.prototype.getBoundingClientRect = function (this: Element): DOMRect {
  if (!(this instanceof HTMLElement) || this.dataset.slot !== 'resizable-handle') {
    return boundingRect.call(this)
  }
  const rect = {
    x: HANDLE_ORIGIN,
    y: HANDLE_ORIGIN,
    left: HANDLE_ORIGIN,
    top: HANDLE_ORIGIN,
    right: HANDLE_ORIGIN + 1,
    bottom: HANDLE_ORIGIN + 1,
    width: 1,
    height: 1,
  }
  return { ...rect, toJSON: () => rect } as DOMRect
}
