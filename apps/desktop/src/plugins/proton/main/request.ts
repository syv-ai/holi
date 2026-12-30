import { ProviderSyncError, type PluginCtx } from '../../../main/plugin-api'
import type { ProtonAccount } from '../shared/cli'

export async function protonRequest<T>(
  ctx: PluginCtx,
  kind: 'mail' | 'calendar' | 'contacts',
  account: string,
  bindingId: string,
  identity: Pick<ProtonAccount, 'profile' | 'id'>,
  signal: AbortSignal,
  run: (signal: AbortSignal) => Promise<T>,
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
  try {
    return await run(AbortSignal.any([signal, ctx.activationSignal]))
  } catch (error) {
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
