import { describe, expect, it, vi } from 'vitest'
import { installBrowserAdBlocking } from '../main/ad-blocking'

describe('browser ad blocking', () => {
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
