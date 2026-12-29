import type { PluginCtx } from '../../../main/plugin-api'
import { OPEN_STANDARDS_INFO } from '../info'
import type { Config } from '../shared/discovery'
import type { StoredCredential } from './index'
import { createJmapClient } from './jmap-client'
import type { JmapProvider, MailHandlers } from './jmap'
import { writeOperations } from './jmap-write'
import { readOperations } from './jmap-read'

export function registerJmapProviders(ctx: PluginCtx) {
  const registrations = new Map<string, { revision: string; dispose: () => void }>()
  let closed = false
  let queue = Promise.resolve()
  const reconcile = () => {
    queue = queue
      .then(async () => {
        if (closed || ctx.activationSignal.aborted) return
        const bindings = (await ctx.providerBindings()).filter((item) => item.kind === 'mail')
        const live = new Map<string, { revision: string; dispose: () => void }>()
        for (const binding of bindings) {
          const grant = await ctx.providerAccountSecret('mail', binding.account)
          if (!grant) continue
          let stored: StoredCredential
          try {
            stored = JSON.parse(grant.secret) as StoredCredential
          } catch {
            continue
          }
          if (
            stored.kind !== 'mail' ||
            !stored.endpoint ||
            !stored.identity ||
            !stored.config.username
          )
            continue
          const existing = registrations.get(binding.account)
          if (existing?.revision === grant.revision) {
            live.set(binding.account, existing)
            continue
          }
          existing?.dispose()
          const endpoint = stored.apiUrl ?? stored.endpoint
          const consentedOrigins = configOrigins(stored.config)
          if (!consentedOrigins.includes(new URL(endpoint).origin)) continue
          const core = stored.capabilities?.['urn:ietf:params:jmap:core']
          const coreLimits = record(core) ? core : {}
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
          }
          const operations: MailHandlers = {
            ...readOperations(provider),
            ...writeOperations(provider),
          }
          const dispose = ctx.registerMailProvider({ account: binding.account, operations })
          const registered = { revision: grant.revision, dispose }
          registrations.set(binding.account, registered)
          live.set(binding.account, registered)
        }
        for (const [account, registration] of registrations) {
          if (live.has(account)) continue
          registration.dispose()
          registrations.delete(account)
        }
      })
      .catch(() => {
        if (!closed) ctx.log('error', 'JMAP provider registration failed')
      })
    return queue
  }
  const dispose = () => {
    if (closed) return queue
    closed = true
    ctx.activationSignal.removeEventListener('abort', abort)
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
