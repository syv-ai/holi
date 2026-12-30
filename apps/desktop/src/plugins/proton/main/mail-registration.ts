import { createHash } from 'node:crypto'
import { ProviderSyncError, type PluginCtx } from '../../../main/plugin-api'
import { PROTON_INFO } from '../info'
import { validProfile } from '../shared/cli'
import { protonMail } from './cli'
import { mailReads } from './mail-read'
import { mailWrites } from './mail-write'

export function protonIdentity(metadata: string | null | undefined, account: string) {
  if (!metadata) return
  try {
    const { profile, id, email } = JSON.parse(metadata)
    if (
      typeof profile !== 'string' ||
      !validProfile(profile) ||
      typeof id !== 'string' ||
      typeof email !== 'string' ||
      createHash('sha256')
        .update(profile + '\0' + id)
        .digest('hex') !== account
    )
      return
    return { profile, id, email }
  } catch {}
}

export function registerProtonMail(ctx: PluginCtx) {
  let registration: { bindingId: string; dispose: () => void } | undefined
  let queue = Promise.resolve()
  const refresh = () => {
    queue = queue
      .then(async () => {
        if (ctx.activationSignal.aborted) return
        const binding = (await ctx.providerBindings()).find(({ kind }) => kind === 'mail')
        if (ctx.activationSignal.aborted || registration?.bindingId === binding?.bindingId) return
        registration?.dispose()
        registration = undefined
        if (!binding) return
        const identity = protonIdentity(
          await ctx.providerAccountMetadata(binding.account),
          binding.account,
        )
        if (!identity || ctx.activationSignal.aborted) return
        const scope = { vault: ctx.remote, provider: PROTON_INFO.id, account: binding.account }
        const run = async (
          args: string[],
          signal: AbortSignal,
          options?: Parameters<typeof protonMail>[3],
        ) => {
          const [grant, bindings] = await Promise.all([
            ctx.providerAccountSecret('mail', binding.account),
            ctx.providerBindings(),
          ])
          if (
            signal.aborted ||
            ctx.activationSignal.aborted ||
            grant?.secret !== 'proton-cli-profile:' + identity.profile ||
            !bindings.some((item) => item.kind === 'mail' && item.bindingId === binding.bindingId)
          )
            throw new ProviderSyncError({
              code: 'unavailable',
              message: 'The Proton mail binding is no longer available.',
            })
          return protonMail(
            identity,
            args,
            AbortSignal.any([signal, ctx.activationSignal]),
            options,
          )
        }
        registration = {
          bindingId: binding.bindingId,
          dispose: ctx.registerMailProvider({
            account: binding.account,
            label: identity.email + ' · Proton',
            operations: { ...mailReads(scope, run), ...mailWrites(scope, run) },
          }),
        }
      })
      .catch(() => {
        if (!ctx.activationSignal.aborted) ctx.log('error', 'Proton mail registration failed')
      })
    return queue
  }
  void refresh()
  return refresh
}
