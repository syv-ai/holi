import type { ProviderServiceKind } from '@holi/shared'
import type { PluginCtx } from '../../../main/plugin-api'
import type { GoogleAccountsManager } from './accounts'
import { accountApi } from './account-api'
import { calendarOperations } from './provider-calendar'
import { contactsOperations } from './provider-contacts'
import { mailOperations } from './provider-mail'
import type { GoogleProvider } from './provider'
import type { ScheduledSends } from './scheduled-send'
import { GOOGLE_CALENDAR_READ_SCOPE, GOOGLE_CALENDAR_WRITE_SCOPE } from './session'
import { GOOGLE_INFO } from '../info'

const CONTACTS_SCOPES = [
  'https://www.googleapis.com/auth/contacts.readonly',
  'https://www.googleapis.com/auth/contacts.other.readonly',
]
const MAIL_SCOPES = ['https://www.googleapis.com/auth/gmail.modify']
const CALENDAR_READ_SCOPES = [GOOGLE_CALENDAR_READ_SCOPE]

type Service = { kind: ProviderServiceKind; register: () => () => void }

function hasAnyScope(scopes: readonly string[], missing: ReadonlySet<string>): boolean {
  return scopes.some((scope) => !missing.has(scope))
}

export async function registerGoogleProviders(
  ctx: PluginCtx,
  accounts: GoogleAccountsManager,
  scheduledSends: ScheduledSends,
): Promise<() => Promise<void>> {
  const disposers = new Map<string, { revision: string; dispose: () => void }>()
  const pending = new Set<Promise<unknown>>()
  let queue = Promise.resolve()
  let closed = false
  const key = (kind: ProviderServiceKind, account: string) => `${kind}\0${account}`
  const reconcile = async (
    changedId?: string | null,
    reason?: 'connected' | 'expired' | 'removed' | 'unlinked',
  ) => {
    if (closed || ctx.activationSignal.aborted) return
    const live = new Map<string, { revision: string; connectionId: string }>()
    const connections = accounts.list(ctx.remote)
    for (const { sub: connectionId, email } of connections) {
      if (changedId && connectionId !== changedId) continue
      const binding = await accounts.bindingFor(ctx.remote, connectionId)
      if (!binding || !binding.isCurrent()) continue
      const session = binding.session
      const missing = new Set(session.missingScopes())
      const provider: GoogleProvider = {
        pending,
        scope: { vault: ctx.remote, provider: GOOGLE_INFO.id, account: connectionId },
        api: accountApi(connectionId, (sub) =>
          sub === connectionId && binding.isCurrent() ? session : null,
        ),
      }
      const candidate: Service[] = []
      if (hasAnyScope(MAIL_SCOPES, missing))
        candidate.push({
          kind: 'mail',
          register: () =>
            ctx.registerMailProvider({
              account: connectionId,
              label: email,
              operations: mailOperations(provider, {
                scheduledSends,
                accountSub: session.accountSub,
              }),
            }),
        })
      if (hasAnyScope(CALENDAR_READ_SCOPES, missing)) {
        const writableOperations = calendarOperations(
          provider,
          !missing.has(GOOGLE_CALENDAR_WRITE_SCOPE),
        )
        candidate.push({
          kind: 'calendar',
          register: () =>
            ctx.registerCalendarProvider({
              account: connectionId,
              label: email,
              operations: writableOperations,
            }),
        })
      }
      if (hasAnyScope(CONTACTS_SCOPES, missing))
        candidate.push({
          kind: 'contacts',
          register: () =>
            ctx.registerContactProvider({
              account: connectionId,
              label: email,
              operations: contactsOperations(
                provider,
                CONTACTS_SCOPES.flatMap((scope, i) =>
                  missing.has(scope) ? [] : [i === 0 ? 'contacts' : 'otherContacts'],
                ),
              ),
            }),
        })
      for (const service of candidate) {
        const serviceKey = key(service.kind, connectionId)
        live.set(serviceKey, { revision: binding.revision, connectionId })
        const existing = disposers.get(serviceKey)
        if (existing?.revision === binding.revision) continue
        existing?.dispose()
        disposers.set(serviceKey, { revision: binding.revision, dispose: service.register() })
      }
    }
    const bindings = await ctx.providerBindings()
    const states = await ctx.providerAccounts()
    if (
      changedId &&
      reason !== 'removed' &&
      !bindings.some((b) => b.account === changedId) &&
      !connections.some((c) => c.sub === changedId)
    )
      return
    if (reason === 'expired' && changedId) {
      for (const binding of bindings.filter((item) => item.account === changedId)) {
        const grant = await ctx.providerAccountSecret(binding.kind, changedId)
        if (grant) await ctx.revokeProviderAccount(changedId, grant.revision)
      }
    } else if (reason === 'removed' && changedId) {
      await ctx.removeProviderAccount(changedId)
    } else if (reason !== 'expired') {
      for (const binding of bindings) {
        if (changedId != null && binding.account !== changedId) continue
        if (
          !changedId &&
          states.some((state) => state.account === binding.account && !state.connected)
        )
          continue
        if (!live.has(key(binding.kind, binding.account)))
          await ctx.unlinkProviderAccount(binding.kind, binding.account)
      }
    }
    for (const [serviceKey, registered] of disposers) {
      if (live.has(serviceKey) || (changedId != null && !serviceKey.endsWith(`\0${changedId}`)))
        continue
      registered.dispose()
      disposers.delete(serviceKey)
    }
    for (const account of new Set([...live.values()].map((item) => item.connectionId))) {
      const state = states.find((item) => item.account === account)
      if (state === undefined)
        await ctx.registerProviderAccount(account, `google-account:${account}`)
      else if (!state.connected && reason === 'connected' && changedId === account)
        await ctx.reconnectProviderAccount(account, `google-account:${account}`)
    }
    for (const serviceKey of live.keys()) {
      const [kind, account] = serviceKey.split('\0') as [ProviderServiceKind, string]
      if (bindings.some((binding) => binding.kind === kind && binding.account === account)) continue
      await ctx.bindProviderAccount(kind, account)
    }
  }
  const schedule = (
    id: string | null,
    reason: 'connected' | 'expired' | 'removed' | 'unlinked',
  ) => {
    return (queue = queue
      .then(() => reconcile(id, reason))
      .catch((error: unknown) => {
        if (!closed) ctx.log('error', `Google provider registration failed: ${String(error)}`)
      }))
  }
  const unsubscribe = accounts.onChange((id, reason, remote) => {
    if (remote === undefined || remote === ctx.remote) return schedule(id, reason)
  })
  const abort = () => void close()
  ctx.activationSignal.addEventListener('abort', abort, { once: true })
  let draining: Promise<void> | undefined
  const close = () => {
    if (draining) return draining
    closed = true
    unsubscribe()
    ctx.activationSignal.removeEventListener('abort', abort)
    draining = queue.then(async () => {
      for (const registered of disposers.values()) registered.dispose()
      disposers.clear()
      await Promise.allSettled(pending)
    })
    return draining
  }
  await schedule(null, 'connected')
  return close
}
