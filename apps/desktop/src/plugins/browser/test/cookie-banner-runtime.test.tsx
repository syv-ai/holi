import { JSDOM } from 'jsdom'
import { afterEach, describe, expect, test, vi } from 'vitest'
import { COOKIE_BANNER_SCRIPT } from '../main/cookie-banner-source'

let page: JSDOM
type RuntimeWindow = Window & { __holiCookieBanners?: { dispose(): void } }

function runPage(url: string, html: string) {
  page = new JSDOM(html, { url, runScripts: 'outside-only' })
  Object.defineProperty(page.window.HTMLElement.prototype, 'getClientRects', {
    configurable: true,
    value() {
      return this.isConnected ? [{ width: 10, height: 10 }] : []
    },
  })
  return page.window
}

afterEach(() => {
  ;(page.window as unknown as RuntimeWindow).__holiCookieBanners?.dispose()
  page.window.close()
  vi.restoreAllMocks()
})

describe('browser cookie banner runtime', () => {
  test('chooses maintained explicit rejection and never the acceptance control', () => {
    const target = runPage(
      'https://www.imdb.com/title/tt0000000/',
      `<div data-testid="consent-banner">
        <button data-testid="accept-button">Accept</button>
        <button data-testid="reject-button">Reject</button>
      </div>`,
    )
    const accept = vi.spyOn(
      target.document.querySelector<HTMLElement>('[data-testid="accept-button"]')!,
      'click',
    )
    const reject = vi.spyOn(
      target.document.querySelector<HTMLElement>('[data-testid="reject-button"]')!,
      'click',
    )
    target.eval(COOKIE_BANNER_SCRIPT)

    expect(reject).toHaveBeenCalledOnce()
    expect(accept).not.toHaveBeenCalled()
  })

  test('does not click when a recognized rule has no rejection control', () => {
    const target = runPage(
      'https://www.imdb.com/title/tt0000000/',
      `<div data-testid="consent-banner">
        <button data-testid="accept-button">Accept</button>
      </div>`,
    )
    const banner = target.document.querySelector<HTMLElement>('[data-testid="consent-banner"]')!
    const accept = vi.spyOn(target.document.querySelector<HTMLElement>('button')!, 'click')
    target.eval(COOKIE_BANNER_SCRIPT)

    expect(accept).not.toHaveBeenCalled()
    expect(banner.style.visibility).toBe('hidden')
    ;(target as unknown as RuntimeWindow).__holiCookieBanners?.dispose()
    expect(banner.style.visibility).toBe('')
  })

  test('disposal restores the document and stops observing it', async () => {
    const target = runPage(
      'https://www.gayfute.com/',
      '<div id="popup_disclaimer_cookies"><button id="btn-refuser">Reject</button></div>',
    )
    const reject = vi.spyOn(target.document.querySelector<HTMLElement>('#btn-refuser')!, 'click')
    target.eval(COOKIE_BANNER_SCRIPT)

    target.document.body.insertAdjacentHTML(
      'beforeend',
      '<div id="popup_disclaimer_cookies"><button id="later-reject">Reject</button></div>',
    )
    const laterReject = vi.spyOn(
      target.document.querySelector<HTMLElement>('#later-reject')!,
      'click',
    )
    await Promise.resolve()
    ;(target as unknown as RuntimeWindow).__holiCookieBanners?.dispose()

    expect(reject).toHaveBeenCalledOnce()
    expect((target as unknown as RuntimeWindow).__holiCookieBanners).toBeUndefined()
    await new Promise((resolve) => setTimeout(resolve, 120))
    expect(laterReject).not.toHaveBeenCalled()
  })
})
