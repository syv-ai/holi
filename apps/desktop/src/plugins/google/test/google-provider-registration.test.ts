import { describe, expect, it, vi } from 'vitest'
import type { PluginCtx } from '../../../main/plugin-api'
import type { GoogleAccountsManager } from '../main/accounts'
import { registerGoogleProviders } from '../main/provider-registration'
import type { ScheduledSends } from '../main/scheduled-send'

function setup() {
  const reconnectProviderAccount = vi.fn(async () => {})
  const registerMailProvider = vi.fn(() => () => {})
  const session = {
    accountSub: 'account-1',
    missingScopes: () => [],
    getAccessToken: async () => 'token',
  }
  let changed: GoogleAccountsManager['onChange'] extends (listener: infer T) => unknown ? T : never
  const accounts = {
    list: () => [{ sub: 'account-1', email: 'ada@example.com' }],
    bindingFor: async () => ({ session, revision: 'revision-1', isCurrent: () => true }),
    onChange: (listener: typeof changed) => {
      changed = listener
      return () => {}
    },
  } as unknown as GoogleAccountsManager
  const ctx = {
    remote: 'ada/notes',
    activationSignal: new AbortController().signal,
    providerBindings: async () => [{ kind: 'mail', account: 'account-1' }],
    providerAccounts: async () => [{ account: 'account-1', connected: false }],
    registerMailProvider,
    registerCalendarProvider: () => () => {},
    registerContactProvider: () => () => {},
    reconnectProviderAccount,
    registerProviderAccount: vi.fn(async () => {}),
    providerAccountSecret: vi.fn(async () => null),
    unlinkProviderAccount: vi.fn(async () => {}),
    removeProviderAccount: vi.fn(async () => {}),
    revokeProviderAccount: vi.fn(async () => {}),
    log: vi.fn(),
  } as unknown as PluginCtx
  const sends = {} as ScheduledSends
  return {
    ctx,
    accounts,
    sends,
    reconnectProviderAccount,
    registerMailProvider,
    change: (id: string, reason: 'connected' | 'expired' | 'removed' | 'unlinked') =>
      changed?.(id, reason, 'ada/notes'),
  }
}

describe('Google provider registration', () => {
  it('does not restore a disconnected service binding during startup', async () => {
    const { ctx, accounts, sends, reconnectProviderAccount, registerMailProvider } = setup()

    const close = await registerGoogleProviders(ctx, accounts, sends)

    expect(registerMailProvider).toHaveBeenCalledOnce()
    expect(reconnectProviderAccount).not.toHaveBeenCalled()
    await close()
  })

  it('restores a binding only after the account reconnects', async () => {
    const { ctx, accounts, sends, reconnectProviderAccount, change } = setup()
    const close = await registerGoogleProviders(ctx, accounts, sends)

    await change('account-1', 'connected')

    expect(reconnectProviderAccount).toHaveBeenCalledOnce()
    await close()
  })
})
