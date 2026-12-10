import { describe, expect, it, vi } from 'vitest'
import { GoogleApi } from '../main/api'
import { fetchEventColors } from '../main/event-colors'

function googleApi(routes: Record<string, unknown | unknown[]>) {
  const seen: string[] = []
  const pageCounts: Record<string, number> = {}

  const fetchImpl = vi.fn(async (url: string) => {
    seen.push(url)
    const key = Object.keys(routes).find((k) => url.startsWith(k))
    if (key === undefined) {
      return { ok: false, status: 404, text: async () => '{}', json: async () => ({}) }
    }
    const route = routes[key]!
    const body = Array.isArray(route) ? route[pageCounts[key] ?? 0] : route
    pageCounts[key] = (pageCounts[key] ?? 0) + 1
    return { ok: true, status: 200, json: async () => body, text: async () => JSON.stringify(body) }
  }) as unknown as typeof globalThis.fetch

  return {
    api: new GoogleApi({ accessToken: async () => 'at-1', fetch: fetchImpl }),
    seen,
    fetchImpl,
  }
}

const COLORS = 'https://www.googleapis.com/calendar/v3/colors'

describe('fetchEventColors', () => {
  it('maps a colorId to the hex Google actually uses', async () => {
    const { api } = googleApi({
      [COLORS]: {
        calendar: { '1': { background: '#ac725e', foreground: '#1d1d1d' } },
        event: {
          '5': { background: '#fbd75b', foreground: '#1d1d1d' },
          '11': { background: '#dc2127', foreground: '#1d1d1d' },
        },
      },
    })

    const palette = await fetchEventColors(api)

    expect(palette['5']).toBe('#fbd75b')
    expect(palette['11']).toBe('#dc2127')
  })

  it('returns an empty map rather than throwing when the palette is unavailable', async () => {
    const { api } = googleApi({})

    await expect(fetchEventColors(api)).resolves.toEqual({})
  })
})
