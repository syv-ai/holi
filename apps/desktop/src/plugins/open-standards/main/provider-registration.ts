import type { PluginCtx } from '../../../main/plugin-api'
import { OPEN_STANDARDS_INFO } from '../info'
import type { Config } from '../shared/discovery'
import type { StoredCredential } from './index'
import { createJmapClient } from './jmap-client'
import type { JmapProvider, MailHandlers } from './jmap'
import { writeOperations } from './jmap-write'
import { readOperations } from './jmap-read'
import { createCaldavClient } from './caldav-client'
import { caldavOperations } from './caldav'
import { createCarddavClient } from './carddav-client'
import { carddavOperations } from './carddav'

const activeReconciliations = new Map<string, Set<() => void | Promise<void>>>()

export async function reconcileStandardsAccount(account: string) {
  await Promise.all([...(activeReconciliations.get(account) ?? [])].map((reconcile) => reconcile()))
}

export function registerStandardsProviders(ctx: PluginCtx) {
  const registrations = new Map<
    string,
    { revision: string; bindingId: string; dispose: () => void }
  >()
  let closed = false
  let queue = Promise.resolve()
  const subscribed = new Set<string>()
  const reconcile = () => {
    queue = queue
      .then(async () => {
        if (closed || ctx.activationSignal.aborted) return
        const bindings = (await ctx.providerBindings()).filter(
          (item) => item.kind === 'mail' || item.kind === 'calendar' || item.kind === 'contacts',
        )
        const live = new Map<string, { revision: string; dispose: () => void }>()
        for (const binding of bindings) {
          if (closed || ctx.activationSignal.aborted) return
          if (!subscribed.has(binding.account)) {
            const listeners = activeReconciliations.get(binding.account) ?? new Set()
            listeners.add(reconcile)
            activeReconciliations.set(binding.account, listeners)
            subscribed.add(binding.account)
          }
          const grant = await ctx.providerAccountSecret(binding.kind, binding.account)
          if (closed || ctx.activationSignal.aborted) return
          if (!grant) continue
          let stored: StoredCredential
          try {
            stored = JSON.parse(grant.secret) as StoredCredential
          } catch {
            continue
          }
          if (stored.kind !== binding.kind || !stored.endpoint || !stored.config.username) continue
          const revoke = async () => {
            const metadata = JSON.stringify({
              kind: stored.kind,
              identity: stored.identity,
              endpoint: stored.endpoint,
              label: stored.label,
              config: stored.config,
            })
            await ctx.revokeProviderAccount(binding.account, grant.revision, metadata)
            await reconcileStandardsAccount(binding.account)
          }
          if (binding.kind === 'contacts') {
            const existing = registrations.get(binding.account)
            if (existing?.revision === grant.revision && existing.bindingId === binding.bindingId) {
              live.set(binding.account, existing)
              continue
            }
            existing?.dispose()
            if (!configOrigins(stored.config).includes(new URL(stored.endpoint).origin)) continue
            const client = createCarddavClient(
              stored.endpoint,
              stored.config.username,
              stored.password,
            )
            const operations = carddavOperations({
              scope: {
                vault: ctx.remote,
                provider: OPEN_STANDARDS_INFO.id,
                account: binding.account,
              },
              binding,
              client,
              ctx,
              revoke,
              current: async () => {
                if (closed || ctx.activationSignal.aborted) return false
                const [current, bindings] = await Promise.all([
                  ctx.providerAccountSecret('contacts', binding.account),
                  ctx.providerBindings(),
                ])
                const live = bindings.some(
                  (item) =>
                    item.kind === 'contacts' &&
                    item.account === binding.account &&
                    item.bindingId === binding.bindingId,
                )
                if (current?.revision === grant.revision && live)
                  return !closed && !ctx.activationSignal.aborted
                void reconcile()
                return false
              },
            })
            const dispose = ctx.registerContactProvider({
              account: binding.account,
              label: stored.label + ' · ' + new URL(stored.endpoint).host,
              operations,
            })
            const registered = { revision: grant.revision, bindingId: binding.bindingId, dispose }
            registrations.set(binding.account, registered)
            live.set(binding.account, registered)
            continue
          }
          if (binding.kind === 'calendar') {
            const existing = registrations.get(binding.account)
            if (existing?.revision === grant.revision && existing.bindingId === binding.bindingId) {
              live.set(binding.account, existing)
              continue
            }
            existing?.dispose()
            if (!configOrigins(stored.config).includes(new URL(stored.endpoint).origin)) continue
            const client = createCaldavClient(
              stored.endpoint,
              stored.config.username,
              stored.password,
            )
            const operations = caldavOperations({
              scope: {
                vault: ctx.remote,
                provider: OPEN_STANDARDS_INFO.id,
                account: binding.account,
              },
              binding,
              revoke,
              current: async () => {
                if (closed || ctx.activationSignal.aborted) return false
                const current = await ctx.providerAccountSecret('calendar', binding.account)
                if (current?.revision === grant.revision)
                  return !closed && !ctx.activationSignal.aborted
                void reconcile()
                return false
              },
              client,
              ctx,
              writable: !stored.isReadOnly,
            })
            const dispose = ctx.registerCalendarProvider({
              account: binding.account,
              label: stored.label + ' · ' + new URL(stored.endpoint).host,
              operations,
            })
            const registered = { revision: grant.revision, bindingId: binding.bindingId, dispose }
            registrations.set(binding.account, registered)
            live.set(binding.account, registered)
            continue
          }
          const existing = registrations.get(binding.account)
          if (existing?.revision === grant.revision && existing.bindingId === binding.bindingId) {
            live.set(binding.account, existing)
            continue
          }
          existing?.dispose()
          const endpoint = stored.apiUrl ?? stored.endpoint
          const consentedOrigins = configOrigins(stored.config)
          if (!consentedOrigins.includes(new URL(endpoint).origin)) continue
          const core = stored.capabilities?.['urn:ietf:params:jmap:core']
          const coreLimits = record(core) ? core : {}
          const mailLimits = stored.accountCapabilities?.['urn:ietf:params:jmap:mail']
          const provider: JmapProvider = {
            scope: {
              vault: ctx.remote,
              provider: OPEN_STANDARDS_INFO.id,
              account: binding.account,
            },
            bindingId: binding.bindingId,
            ctx,
            client: createJmapClient({
              endpoint,
              username: stored.config.username,
              password: stored.password,
              accountId: stored.identity,
              maxObjectsInGet: number(coreLimits.maxObjectsInGet, 256),
              maxObjectsInSet: number(coreLimits.maxObjectsInSet, 256),
              consentedOrigins,
              using: [
                'urn:ietf:params:jmap:core',
                'urn:ietf:params:jmap:mail',
                ...(stored.capabilities?.['urn:ietf:params:jmap:submission'] &&
                stored.accountCapabilities?.['urn:ietf:params:jmap:submission']
                  ? ['urn:ietf:params:jmap:submission']
                  : []),
              ],
            }),
            writable: !stored.isReadOnly,
            submission: !!(
              stored.capabilities?.['urn:ietf:params:jmap:submission'] &&
              stored.accountCapabilities?.['urn:ietf:params:jmap:submission']
            ),
            ...(record(mailLimits) && typeof mailLimits.maxMailboxesPerEmail === 'number'
              ? { maxMailboxesPerEmail: mailLimits.maxMailboxesPerEmail }
              : {}),
          }
          const handlers: MailHandlers = {
            ...readOperations(provider),
            ...writeOperations(provider),
          }
          const operations: MailHandlers = Object.fromEntries(
            Object.entries(handlers).map(([name, handler]) => [
              name,
              async (
                request: Parameters<NonNullable<MailHandlers[keyof MailHandlers]>>[0],
                signal: AbortSignal,
              ) => {
                const current = await ctx.providerAccountSecret(binding.kind, binding.account)
                if (!current || current.revision !== grant.revision) {
                  void reconcile()
                  return {
                    ok: false,
                    error: { code: 'unavailable', message: 'Provider grant changed' },
                  }
                }
                const result = await handler!(request as never, signal)
                if (!result.ok && result.error.code === 'revoked') await revoke()
                return result
              },
            ]),
          ) as MailHandlers
          const dispose = ctx.registerMailProvider({
            account: binding.account,
            label: stored.label + ' · ' + new URL(stored.endpoint).host,
            operations,
          })
          const registered = { revision: grant.revision, bindingId: binding.bindingId, dispose }
          registrations.set(binding.account, registered)
          live.set(binding.account, registered)
        }
        for (const account of subscribed) {
          if (live.has(account)) continue
          const listeners = activeReconciliations.get(account)
          listeners?.delete(reconcile)
          if (!listeners?.size) activeReconciliations.delete(account)
          subscribed.delete(account)
        }
        for (const [account, registration] of registrations) {
          if (live.has(account)) continue
          registration.dispose()
          registrations.delete(account)
        }
      })
      .catch(() => {
        if (!closed) ctx.log('error', 'Open Standards provider registration failed')
      })
    return queue
  }
  const dispose = () => {
    if (closed) return queue
    closed = true
    ctx.activationSignal.removeEventListener('abort', abort)
    for (const account of subscribed) {
      const listeners = activeReconciliations.get(account)
      listeners?.delete(reconcile)
      if (!listeners?.size) activeReconciliations.delete(account)
    }
    subscribed.clear()
    return queue.then(() => {
      for (const registration of registrations.values()) registration.dispose()
      registrations.clear()
    })
  }
  const abort = () => void dispose()
  ctx.activationSignal.addEventListener('abort', abort, { once: true })
  void reconcile()
  return { reconcile, dispose }
}

function configOrigins(config: Config) {
  return [config.server, ...Object.values(config.endpoints)]
    .filter((value): value is string => !!value)
    .map((value) => new URL(value).origin)
}

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function number(value: unknown, fallback: number): number {
  return Number.isSafeInteger(value) && typeof value === 'number' && value > 0 ? value : fallback
}
