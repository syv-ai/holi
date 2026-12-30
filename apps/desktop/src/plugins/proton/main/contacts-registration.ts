import { ProviderSyncError, type PluginCtx } from '../../../main/plugin-api'
import { protonIdentity } from './mail-registration'
import { protonCommand } from './cli'
import { protonContactSuggestions } from './contacts-search'

export function registerProtonContacts(ctx: PluginCtx) {
  let registration: { bindingId: string; dispose: () => void } | undefined
  let queue = Promise.resolve()
  const refresh = () => {
    queue = queue
      .then(async () => {
        if (ctx.activationSignal.aborted) return
        const binding = (await ctx.providerBindings()).find(({ kind }) => kind === 'contacts')
        if (ctx.activationSignal.aborted || registration?.bindingId === binding?.bindingId) return
        registration?.dispose()
        registration = undefined
        if (!binding) return
        const identity = protonIdentity(
          await ctx.providerAccountMetadata(binding.account),
          binding.account,
        )
        if (!identity || ctx.activationSignal.aborted) return
        const run = async (args: string[], signal: AbortSignal) => {
          const valid = async () => {
            const [grant, bindings] = await Promise.all([
              ctx.providerAccountSecret('contacts', binding.account),
              ctx.providerBindings(),
            ])
            return (
              !signal.aborted &&
              !ctx.activationSignal.aborted &&
              grant?.secret === `proton-cli-profile:${identity.profile}` &&
              bindings.some(
                (item) => item.kind === 'contacts' && item.bindingId === binding.bindingId,
              )
            )
          }
          if (!(await valid()))
            throw new ProviderSyncError({
              code: 'unavailable',
              message: 'The Proton contacts binding is no longer available.',
            })
          const value = await protonCommand(
            identity,
            'contacts',
            args,
            AbortSignal.any([signal, ctx.activationSignal]),
          )
          if (!(await valid()))
            throw new ProviderSyncError({
              code: 'unavailable',
              message: 'The Proton contacts binding changed during search.',
            })
          return value
        }
        registration = {
          bindingId: binding.bindingId,
          dispose: ctx.registerContactProvider({
            account: binding.account,
            label: `${identity.email} · Proton`,
            operations: { suggestions: protonContactSuggestions(run) },
          }),
        }
      })
      .catch(() => {
        if (!ctx.activationSignal.aborted) ctx.log('error', 'Proton contacts registration failed')
      })
    return queue
  }
  void refresh()
  return refresh
}
