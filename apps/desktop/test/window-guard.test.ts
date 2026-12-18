import { EventEmitter } from 'node:events'
import type { BrowserWindow } from 'electron'
import { expect, test, vi } from 'vitest'
import {
  appFrameExit,
  guardNavigation,
  externalUrl,
  isAllowedNavigation,
  originFrameExit,
} from '../src/main/window-guard'

const DEV = 'http://localhost:5173'
const PROD = 'file:///Applications/Holi.app/Contents/Resources/app/out/renderer/index.html'

test('the dev server may reload itself', () => {
  expect(isAllowedNavigation(DEV, DEV)).toBe(true)
  expect(isAllowedNavigation(DEV, `${DEV}/`)).toBe(true)
  expect(isAllowedNavigation(DEV, `${DEV}/?t=1730`)).toBe(true)
  expect(isAllowedNavigation(DEV, `${DEV}/index.html`)).toBe(true)
})

test('the packaged app may reload itself', () => {
  expect(isAllowedNavigation(PROD, PROD)).toBe(true)
  expect(isAllowedNavigation(PROD, `${PROD}#/notes`)).toBe(true)
})

test('a dropped file is refused', () => {
  expect(isAllowedNavigation(PROD, 'file:///Users/ada/Downloads/paper.pdf')).toBe(false)
  expect(isAllowedNavigation(DEV, 'file:///Users/ada/Downloads/paper.pdf')).toBe(false)
})

test('a dropped file living beside the app bundle is still refused', () => {
  expect(
    isAllowedNavigation(
      PROD,
      'file:///Applications/Holi.app/Contents/Resources/app/out/renderer/notes.md',
    ),
  ).toBe(false)
})

test('an outside site is refused', () => {
  expect(isAllowedNavigation(DEV, 'https://example.com')).toBe(false)
  expect(isAllowedNavigation(PROD, 'https://example.com')).toBe(false)
  expect(isAllowedNavigation(DEV, 'http://localhost:5174')).toBe(false)
})

test('a vault app’s own origin is refused at the top level', () => {
  expect(isAllowedNavigation(PROD, 'holi-app://retro-board/index.html')).toBe(false)
})

test('a malformed URL is refused rather than throwing', () => {
  expect(isAllowedNavigation(PROD, 'not a url')).toBe(false)
  expect(isAllowedNavigation('not a url', PROD)).toBe(false)
})

const APP = 'holi-app://4865.app/index.html'
const FRAMES = new Set(['holi-app'])

test('a web or mail link out of a vault app opens in the browser instead', () => {
  expect(appFrameExit(APP, 'https://example.com/a', FRAMES)).toEqual({
    open: 'https://example.com/a',
  })
  expect(appFrameExit(APP, 'mailto:ada@syv.ai', FRAMES)).toEqual({ open: 'mailto:ada@syv.ai' })
})

test('any other way out of a vault app opens nothing, and still stops the frame', () => {
  for (const url of ['file:///etc/passwd', 'holi-vault://x/a.md', 'javascript:alert(1)']) {
    expect(appFrameExit(APP, url, FRAMES)).toEqual({ open: null })
  }
})

test('a move within the app, and a frame that is not an app, are left alone', () => {
  expect(appFrameExit(APP, 'holi-app://4865.app/page.html', FRAMES)).toBeNull()
  expect(appFrameExit('https://example.com/', 'https://example.org/', FRAMES)).toBeNull()
})

test('only web and mail links are handed to the system', () => {
  expect(externalUrl('http://a.b/')).toBe('http://a.b/')
  expect(externalUrl('file:///x')).toBeNull()
  expect(externalUrl('not a url')).toBeNull()
})

test("a plugin's frame moves within its server, and a link out of it opens in the browser", () => {
  const origins = new Set(['http://127.0.0.1:3040'])
  const deck = 'http://127.0.0.1:3040/1'
  expect(originFrameExit(deck, 'http://127.0.0.1:3040/presenter/2', origins)).toBeNull()
  expect(originFrameExit(deck, 'https://example.com/a', origins)).toEqual({
    open: 'https://example.com/a',
  })
  expect(originFrameExit(deck, 'http://127.0.0.1:3041/', origins)).toEqual({
    open: 'http://127.0.0.1:3041/',
  })
  expect(originFrameExit(deck, 'file:///etc/passwd', origins)).toEqual({ open: null })
})

test('a frame on no registered origin is left alone, as before', () => {
  const origins = new Set(['http://127.0.0.1:3040'])
  expect(originFrameExit('http://127.0.0.1:3050/', 'https://example.com', origins)).toBeNull()
  expect(originFrameExit('about:blank', 'http://127.0.0.1:3040/', origins)).toBeNull()
})

test('registered community-frame links use the host browser route and retain their source lease', () => {
  const contents = Object.assign(new EventEmitter(), { setWindowOpenHandler: vi.fn() })
  const win = { webContents: contents } as unknown as BrowserWindow
  const external = vi.fn()
  const community = vi.fn()
  const origins = new Set(['http://127.0.0.1:3040'])
  guardNavigation(win, PROD, external, FRAMES, origins, community)
  const frame = { url: 'http://127.0.0.1:3040/', detached: false }
  const preventDefault = vi.fn()
  contents.emit('will-frame-navigate', {
    isMainFrame: false,
    frame,
    url: 'https://www.reuters.com/world/',
    preventDefault,
  })
  expect(preventDefault).toHaveBeenCalledOnce()
  expect(external).not.toHaveBeenCalled()
  expect(community).toHaveBeenCalledWith('https://www.reuters.com/world/', expect.any(Function))
  const current = community.mock.calls[0]![1] as () => boolean
  expect(current()).toBe(true)
  frame.detached = true
  expect(current()).toBe(false)
  frame.detached = false
  origins.clear()
  expect(current()).toBe(false)
})
