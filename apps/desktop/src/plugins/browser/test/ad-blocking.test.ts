import { describe, expect, it, vi } from 'vitest'
import { installBrowserAdBlocking } from '../main/ad-blocking'

describe('browser ad blocking', () => {
  it.each([
    { name: 'blank', frame: { isDestroyed: () => false, url: 'about:blank', parent: null } },
    { name: 'empty', frame: { isDestroyed: () => false, url: '', parent: null } },
    { name: 'retired', frame: { isDestroyed: () => true } },
    {
      name: 'throwing',
      frame: {
        isDestroyed: () => {
          throw new Error('frame retired')
        },
      },
    },
  ])('uses the referrer when a $name frame cannot provide document context', ({ frame }) => {
    const registration = vi.fn()
    installBrowserAdBlocking({ webRequest: { onBeforeRequest: registration } } as never)
    const listener = registration.mock.calls[0]![1]
    const done = vi.fn()
    listener(
      {
        id: 1,
        url: 'https://shop.biz/?ce=1',
        resourceType: 'script',
        referrer: 'https://news.example/',
        frame,
      },
      done,
    )
    expect(done).toHaveBeenCalledExactlyOnceWith({ cancel: true })
  })

  it('uses the parent document for a subframe navigation, not its previous document', () => {
    const registration = vi.fn()
    installBrowserAdBlocking({ webRequest: { onBeforeRequest: registration } } as never)
    const done = vi.fn()
    registration.mock.calls[0]![1](
      {
        id: 2,
        url: 'https://shop.biz/?ce=1',
        resourceType: 'subFrame',
        referrer: '',
        frame: {
          isDestroyed: () => false,
          url: 'https://shop.biz/old',
          parent: { isDestroyed: () => false, url: 'https://news.example/', parent: null },
        },
      },
      done,
    )
    expect(done).toHaveBeenCalledExactlyOnceWith({ cancel: true })
  })

  it('retries failed native listener registration before considering a session protected', () => {
    const registration = vi.fn().mockImplementationOnce(() => {
      throw new Error('registration failed')
    })
    const session = { webRequest: { onBeforeRequest: registration } } as never
    expect(() => installBrowserAdBlocking(session)).toThrow('registration failed')
    installBrowserAdBlocking(session)
    const done = vi.fn()
    registration.mock.calls[1]![1](
      {
        id: 3,
        url: 'https://pagead2.googlesyndication.com/pagead/js/adsbygoogle.js',
        resourceType: 'script',
        referrer: 'https://news.example/',
        frame: null,
      },
      done,
    )
    expect(done).toHaveBeenCalledExactlyOnceWith({ cancel: true })
  })

  it('uses the shipped EasyList for native requests and installs once per session', async () => {
    const listener = vi.fn()
    const session = {
      webRequest: { onBeforeRequest: listener },
    } as never
    await installBrowserAdBlocking(session)
    await installBrowserAdBlocking(session)
    expect(listener).toHaveBeenCalledTimes(1)
    const callback = listener.mock.calls[0]![1] as (
      details: Record<string, unknown>,
      done: (response: { cancel: boolean }) => void,
    ) => void
    const decide = (url: string, type = 'script', referrer = 'https://news.example/') =>
      new Promise<boolean>((resolve) =>
        callback(
          {
            id: 1,
            url,
            resourceType: type,
            referrer,
            frame: null,
          },
          (response) => resolve(response.cancel),
        ),
      )
    expect(await decide('https://pagead2.googlesyndication.com/pagead/js/adsbygoogle.js')).toBe(
      true,
    )
    expect(await decide('https://cdn.example/content.js')).toBe(false)
    expect(await decide('https://demand.supply/banner', 'script')).toBe(true)
    expect(await decide('https://demand.supply/banner', 'image')).toBe(false)
    expect(await decide('https://shop.biz/?ce=1', 'script', 'https://news.example/')).toBe(true)
    expect(await decide('https://shop.biz/?ce=1', 'script', 'https://shop.biz/')).toBe(false)
    expect(
      await decide('https://youtube.com/get_video_info?x=1', 'xhr', 'https://music.youtube.com/'),
    ).toBe(false)
  })

  it('answers a request with a missing frame once', async () => {
    const listener = vi.fn()
    await installBrowserAdBlocking({ webRequest: { onBeforeRequest: listener } } as never)
    const callback = listener.mock.calls[0]![1] as (
      details: Record<string, unknown>,
      done: (response: { cancel: boolean }) => void,
    ) => void
    const done = vi.fn()
    callback({ id: 2, url: 'https://example.com/', resourceType: 'mainFrame', frame: null }, done)
    expect(done).toHaveBeenCalledTimes(1)
  })
})
