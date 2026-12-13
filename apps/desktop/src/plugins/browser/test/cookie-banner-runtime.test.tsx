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
  test('does not activate a rule restricted to an embedded consent frame at the top level', () => {
    const target = runPage(
      'https://cookies.truecaller.com/consent/test',
      '<div id="consent"><div id="consent-dialog"><button id="btn-accept-necessary">Essential only</button></div></div>',
    )
    let changed = false
    target.document.querySelector('button')!.addEventListener('click', () => {
      changed = true
    })
    target.eval(COOKIE_BANNER_SCRIPT)
    expect(changed).toBe(false)
  })

  test('does not hide an inactive maintained CMP footprint', () => {
    const target = runPage(
      'https://example.com/',
      '<div id="cookie-information-template-wrapper"><div id="coiConsentBanner" style="display:none">Inactive</div></div>',
    )
    target.eval(COOKIE_BANNER_SCRIPT)
    expect(
      target.document.querySelector<HTMLElement>('#cookie-information-template-wrapper')!.style
        .visibility,
    ).toBe('')
  })

  test('uses the maintained Adroll reject action and never accepts', () => {
    const target = runPage(
      'https://www.adroll.com/',
      `<div id="adroll_consent_container">
        <button id="adroll_consent_accept">Accept all</button>
        <button id="adroll_consent_reject">Reject</button>
      </div>`,
    )
    const reject = vi.spyOn(
      target.document.querySelector<HTMLElement>('#adroll_consent_reject')!,
      'click',
    )
    const accept = vi.spyOn(
      target.document.querySelector<HTMLElement>('#adroll_consent_accept')!,
      'click',
    )
    target.eval(COOKIE_BANNER_SCRIPT)

    expect(reject).toHaveBeenCalledOnce()
    expect(accept).not.toHaveBeenCalled()
  })

  test('chooses the maintained essential-only control', () => {
    const target = runPage(
      'https://www.diebank.de/startseite.html',
      `<hra-consent-layer-ui>
        <hra-cookie-buttons>
          <button data-automation-id="consent-layer-accept-all">Accept all</button>
          <button data-automation-id="consent-layer-accept-required">Required only</button>
        </hra-cookie-buttons>
      </hra-consent-layer-ui>`,
    )
    const reject = vi.spyOn(
      target.document.querySelector<HTMLElement>(
        '[data-automation-id="consent-layer-accept-required"]',
      )!,
      'click',
    )
    const accept = vi.spyOn(
      target.document.querySelector<HTMLElement>(
        '[data-automation-id="consent-layer-accept-all"]',
      )!,
      'click',
    )
    target.eval(COOKIE_BANNER_SCRIPT)

    expect(reject).toHaveBeenCalledOnce()
    expect(accept).not.toHaveBeenCalled()
  })

  test('recognizes unsupported CMP markup without clicking and leaves unrelated content visible', () => {
    const target = runPage(
      'https://example.com/',
      '<main><article>Article</article><div id="cookie-information-template-wrapper"><div id="coiConsentBanner">Notice</div></div></main>',
    )
    target.eval(COOKIE_BANNER_SCRIPT)

    expect(target.document.querySelector('article')!.style.visibility).toBe('')
    expect(
      target.document.querySelector<HTMLElement>('#cookie-information-template-wrapper')!.style
        .visibility,
    ).toBe('hidden')
  })

  test('a delayed rejection remains usable after the banner was briefly hidden', async () => {
    const target = runPage('https://www.adroll.com/', '<div id="adroll_consent_container"></div>')
    target.eval(COOKIE_BANNER_SCRIPT)
    target.document
      .querySelector('#adroll_consent_container')!
      .insertAdjacentHTML('beforeend', '<button id="adroll_consent_reject">Reject</button>')
    const reject = vi.spyOn(
      target.document.querySelector<HTMLElement>('#adroll_consent_reject')!,
      'click',
    )
    await new Promise((resolve) => setTimeout(resolve, 500))

    expect(reject).toHaveBeenCalledOnce()
  })

  test('disposal stops queued rejection and restores cosmetic changes', async () => {
    const target = runPage('https://example.com/', '<div id="adroll_consent_container"></div>')
    target.eval(COOKIE_BANNER_SCRIPT)
    const banner = target.document.querySelector<HTMLElement>('#adroll_consent_container')!
    expect(banner.style.visibility).toBe('hidden')
    const button = target.document.createElement('button')
    button.id = 'adroll_consent_reject'
    let changed = false
    button.addEventListener('click', () => {
      changed = true
    })
    banner.append(button)
    ;(target as unknown as RuntimeWindow).__holiCookieBanners!.dispose()
    await new Promise((resolve) => setTimeout(resolve, 150))
    expect(changed).toBe(false)
    expect(banner.style.visibility).toBe('')
  })

  test('repeated initialization and mutations never click the same control twice', async () => {
    const target = runPage(
      'https://www.adroll.com/',
      '<div id="adroll_consent_container"><button id="adroll_consent_reject">Reject</button></div>',
    )
    const reject = vi.spyOn(
      target.document.querySelector<HTMLElement>('#adroll_consent_reject')!,
      'click',
    )
    target.eval(COOKIE_BANNER_SCRIPT)
    target.eval(COOKIE_BANNER_SCRIPT)
    target.document.body.append(target.document.createElement('span'))
    await new Promise((resolve) => setTimeout(resolve, 120))

    expect(reject).toHaveBeenCalledOnce()
  })
})
