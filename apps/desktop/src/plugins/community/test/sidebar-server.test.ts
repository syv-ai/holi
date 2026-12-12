import { expect, test } from 'vitest'
import {
  sidebarFixture as harness,
  serverStarts as starts,
  serverResponse as response,
} from './sidebar-fixture'

test.each([false, undefined])(
  'omitted or false background leaves servers view-owned (%s)',
  async (background) => {
    const h = await harness({ background })
    const a = await h.activate('a')
    await a.refresh()
    expect(await starts(a.root)).toEqual([])
    const ui = await a.call('community.sidebarAcquire', { id: 'sample' })
    expect(await response(ui.port)).toMatch(/^\d+$/)
    await a.call('community.release', { lease: ui.lease })
    await expect(response(ui.port)).rejects.toThrow()
  },
)
