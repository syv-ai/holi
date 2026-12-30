import { ProviderSyncError, type PluginCtx } from '../../../main/plugin-api'
import type { ProtonAccount } from '../shared/cli'

const cooldowns = new WeakMap<PluginCtx, Map<string, number>>()

export async function protonRequest<T>(
  ctx: PluginCtx,
  kind: 'mail' | 'calendar' | 'contacts',
  account: string,
  bindingId: string,
  identity: Pick<ProtonAccount, 'profile' | 'id'>,
  signal: AbortSignal,
  run: (signal: AbortSignal) => Promise<T>,
  requiredService?: 'calendar' | 'contacts',
): Promise<T> {
  const [grant, bindings] = await Promise.all([
    ctx.providerAccountSecret(kind, account),
    ctx.providerBindings(),
  ])
  if (
    signal.aborted ||
    ctx.activationSignal.aborted ||
    grant?.secret !== `proton-cli-profile:${identity.profile}` ||
    !bindings.some((item) => item.kind === kind && item.bindingId === bindingId)
  )
    throw new ProviderSyncError({
      code: 'unavailable',
      message: `The Proton ${kind} binding is no longer available.`,
    })
  const keys = [kind + ':' + bindingId]
  if (requiredService) {
    const dependency = bindings.find(
      (item) => item.kind === requiredService && item.account === account,
    )
    const unavailable = () =>
      new ProviderSyncError({
        code: 'unavailable',
        message: 'This Proton mail operation requires its ' + requiredService + ' connection.',
      })
    if (!dependency) throw unavailable()
    await ctx.assertProviderExecution(requiredService, account, dependency.bindingId).catch(() => {
      throw unavailable()
    })
    keys.push(requiredService + ':' + dependency.bindingId)
  }
  const cooldown = cooldowns.get(ctx)
  const now = Date.now()
  const remaining = Math.max(...keys.map((key) => (cooldown?.get(key) ?? 0) - now))
  if (remaining > 0)
    throw new ProviderSyncError({
      code: 'rate-limited',
      message: 'Proton is rate limiting this service.',
      retryAfterMs: remaining,
    })
  for (const key of keys) cooldown?.delete(key)
  try {
    return await run(AbortSignal.any([signal, ctx.activationSignal]))
  } catch (error) {
    if (error instanceof ProviderSyncError && error.error.retryAfterMs !== undefined) {
      const active = cooldowns.get(ctx) ?? new Map<string, number>()
      const until = Date.now() + error.error.retryAfterMs
      for (const key of keys) active.set(key, Math.max(until, active.get(key) ?? 0))
      cooldowns.set(ctx, active)
    }
    if (
      !signal.aborted &&
      !ctx.activationSignal.aborted &&
      error instanceof ProviderSyncError &&
      error.error.code === 'revoked'
    )
      await ctx.revokeProviderAccount(account, grant.revision)
    throw error
  }
}
