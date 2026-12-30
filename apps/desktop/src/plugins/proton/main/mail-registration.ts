import { createHash } from 'node:crypto'
import { type PluginCtx } from '../../../main/plugin-api'
import { protonRequest } from './request'
import { PROTON_INFO } from '../info'
import { validProfile } from '../shared/cli'
import { protonMail } from './cli'
import { mailReads } from './mail-read'
import { mailWrites } from './mail-write'
import { guardProtonDispatch } from './send-recovery'

export function protonIdentity(metadata: string | null | undefined, account: string) {
  if (!metadata) return
  try {
    const { profile, id, email, originProfile = profile } = JSON.parse(metadata)
    if (
      typeof profile !== 'string' ||
      !validProfile(profile) ||
      typeof id !== 'string' ||
      typeof email !== 'string' ||
      typeof originProfile !== 'string' ||
      !validProfile(originProfile) ||
      createHash('sha256')
        .update(originProfile + '\0' + id)
        .digest('hex') !== account
    )
      return
    return { profile, id, email, originProfile }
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
          return protonRequest(
            ctx,
            'mail',
            binding.account,
            binding.bindingId,
            identity,
            signal,
            (requestSignal) => protonMail(identity, args, requestSignal, options),
            args[1] === 'get' && args.includes('--dry-run')
              ? 'calendar'
              : args[1] === 'send' || (args[1] === 'reply' && !args.includes('--draft'))
                ? 'contacts'
                : undefined,
          )
        }
        registration = {
          bindingId: binding.bindingId,
          dispose: ctx.registerMailProvider({
            account: binding.account,
            label: identity.email + ' · Proton',
            operations: {
              ...mailReads(scope, run),
              ...mailWrites(scope, run, identity.email, guardProtonDispatch(ctx, binding)),
            },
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
