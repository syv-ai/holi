import { afterEach, describe, expect, it, vi } from 'vitest'
import { googleMain } from '../main'

const createGoogleAccountsManager = vi.fn()
vi.mock('../main/electron', () => ({
  createGoogleAccountsManager: (...args: unknown[]) => createGoogleAccountsManager(...args),
  onGooglePowerResume: () => () => {},
  openGoogleExternal: vi.fn(),
}))
vi.mock('../../../main/plugin-api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../main/plugin-api')>()
  return { ...actual, readVaultSettings: async () => ({ pluginValues: {} }) }
})

describe('Google background reminders', () => {
  afterEach(() => {
    vi.restoreAllMocks()
    createGoogleAccountsManager.mockReset()
  })

  it('polls an owned connection without activating a view and stops with its worker', async () => {
    const bindingFor = vi.fn(async () => null)
    const list = vi.fn(() => [{ sub: 'account' }])
    const accounts = {
      list,
      bindingFor,
      onChange: () => () => {},
      sessionFor: async () => null,
      sessionForSub: () => null,
    }
    createGoogleAccountsManager.mockResolvedValue(accounts)
    const timer = vi.spyOn(globalThis, 'setInterval')
    const clearTimer = vi.spyOn(globalThis, 'clearInterval')
    const start = googleMain.background?.start
    expect(start).toBeTypeOf('function')
    const dispose = await start!({
      userData: '/tmp/google-background-test',
      vaults: async () => [{ remote: 'ada/notes', root: '/vault' }],
      notify: vi.fn(),
    } as never)

    await vi.waitFor(() => expect(bindingFor).toHaveBeenCalledWith('ada/notes', 'account'))
    expect(list).toHaveBeenCalledWith('ada/notes')
    expect(timer).toHaveBeenCalledOnce()
    await dispose()
    expect(clearTimer).toHaveBeenCalledOnce()
  })
})
