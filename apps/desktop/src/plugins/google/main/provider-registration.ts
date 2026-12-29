import type { ProviderServiceKind } from '@holi/shared'
import type { PluginCtx, ProviderRegistration } from '../../../main/plugin-api'
import type { GoogleAccountsManager } from './accounts'
import { accountApi } from './account-api'
import { contactsOperations } from './provider-contacts'
import type { GoogleProvider } from './provider'
import type { GoogleSession } from './session'
import { GOOGLE_INFO } from '../info'

export interface GoogleProviderServiceFactory<K extends ProviderServiceKind> {
  kind: K
  scopes: readonly string[]
  operations(
    provider: GoogleProvider,
    session: GoogleSession,
  ): ProviderRegistration<K>['operations']
}

const contactsFactory: GoogleProviderServiceFactory<'contacts'> = {
  kind: 'contacts',
  scopes: [
    'https://www.googleapis.com/auth/contacts.readonly',
    'https://www.googleapis.com/auth/contacts.other.readonly',
  ],
  operations: contactsOperations,
}

export function registerGoogleProviders(
  ctx: PluginCtx,
  accounts: GoogleAccountsManager,
  additional: readonly GoogleProviderServiceFactory<ProviderServiceKind>[] = [],
): () => Promise<void> {
  const factories: readonly GoogleProviderServiceFactory<ProviderServiceKind>[] = [
    contactsFactory,
    ...additional,
  ]
  const disposers = new Map<string, () => void>()
  let queue = Promise.resolve()
  let closed = false
  const key = (kind: ProviderServiceKind, account: string) => `${kind}\0${account}`
  const reconcile = async (reason?: 'connected' | 'expired' | 'removed' | 'unlinked') => {
    if (closed || ctx.activationSignal.aborted) return
    const live = new Set<string>()
    for (const { sub: connectionId } of accounts.list(ctx.remote)) {
      const session = await accounts.sessionForSub(connectionId)
      const account = session?.googleSubject
      if (!session || !account) continue
      const missing = new Set(session.missingScopes())
      const provider: GoogleProvider = {
        scope: { vault: ctx.remote, provider: GOOGLE_INFO.id, account },
        api: accountApi(account, (sub) => {
          const current = accounts.sessionForSub(connectionId)
          return current?.googleSubject === sub ? current : null
        }),
      }
      for (const factory of factories) {
        if (factory.scopes.every((scope) => missing.has(scope))) continue
        const serviceKey = key(factory.kind, account)
        live.add(serviceKey)
        const existing = disposers.get(serviceKey)
        if (existing) continue
        const registered = {
          account,
          operations: factory.operations(provider, session),
        } as ProviderRegistration<ProviderServiceKind>
        const dispose =
          factory.kind === 'mail'
            ? ctx.registerMailProvider(registered as ProviderRegistration<'mail'>)
            : factory.kind === 'calendar'
              ? ctx.registerCalendarProvider(registered as ProviderRegistration<'calendar'>)
              : ctx.registerContactProvider(registered as ProviderRegistration<'contacts'>)
        disposers.set(serviceKey, dispose)
      }
    }
    const bindings = await ctx.providerBindings()
    if (reason === 'expired') {
      const revoked = new Set<string>()
      for (const binding of bindings) {
        if (revoked.has(binding.account)) continue
        const grant = await ctx.providerAccountSecret(binding.kind, binding.account)
        if (grant) {
          await ctx.revokeProviderAccount(binding.account, grant.revision)
          revoked.add(binding.account)
        }
      }
    }
    if (reason === 'removed') {
      for (const account of new Set(bindings.map(({ account }) => account)))
        await ctx.removeProviderAccount(account)
    } else if (reason !== 'expired') {
      for (const { kind, account } of bindings) {
        if (!live.has(key(kind, account))) await ctx.unlinkProviderAccount(kind, account)
      }
    }
    for (const [serviceKey, dispose] of disposers) {
      if (live.has(serviceKey)) continue
      dispose()
      disposers.delete(serviceKey)
    }
    for (const serviceKey of live) {
      const [kind, account] = serviceKey.split('\0') as [ProviderServiceKind, string]
      const state = (await ctx.providerAccounts()).find((item) => item.account === account)
      if (state === undefined) {
        await ctx.registerProviderAccount(account, `google-account:${account}`)
      } else if (!state.connected) {
        await ctx.reconnectProviderAccount(account, `google-account:${account}`)
      }
      const existing = (await ctx.providerBindings()).some(
        (binding) => binding.kind === kind && binding.account === account,
      )
      if (!existing) await ctx.bindProviderAccount(kind, account)
    }
  }
  const schedule = (reason?: 'connected' | 'expired' | 'removed' | 'unlinked') => {
    queue = queue
      .then(() => reconcile(reason))
      .catch((error: unknown) => {
        if (!closed) ctx.log('error', `Google provider registration failed: ${String(error)}`)
      })
  }
  const unsubscribe = accounts.onChange((_, reason) => schedule(reason))
  const abort = () => void close()
  ctx.activationSignal.addEventListener('abort', abort, { once: true })
  schedule()
  const close = async () => {
    if (closed) return
    closed = true
    unsubscribe()
    ctx.activationSignal.removeEventListener('abort', abort)
    await queue
    for (const dispose of disposers.values()) dispose()
    disposers.clear()
  }
  return close
}
