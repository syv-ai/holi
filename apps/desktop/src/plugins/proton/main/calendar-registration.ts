import { type PluginCtx } from '../../../main/plugin-api'
import { protonRequest } from './request'
import { PROTON_INFO } from '../info'
import { protonCommand } from './cli'
import { protonIdentity } from './mail-registration'
import { protonCalendarReads } from './calendar-read'
import { protonCalendarWrites } from './calendar-write'
import { result } from './mail-read'

export function registerProtonCalendar(ctx: PluginCtx) {
  let registration: { bindingId: string; dispose: () => void } | undefined
  let queue = Promise.resolve()
  const refresh = () => {
    queue = queue
      .then(async () => {
        if (ctx.activationSignal.aborted) return
        const binding = (await ctx.providerBindings()).find(({ kind }) => kind === 'calendar')
        if (ctx.activationSignal.aborted || registration?.bindingId === binding?.bindingId) return
        registration?.dispose()
        registration = undefined
        if (!binding) return
        const identity = protonIdentity(
          await ctx.providerAccountMetadata(binding.account),
          binding.account,
        )
        if (!identity || ctx.activationSignal.aborted) return
        const run = async (args: string[], signal: AbortSignal, options?: { write?: boolean }) => {
          return protonRequest(
            ctx,
            'calendar',
            binding.account,
            binding.bindingId,
            identity,
            signal,
            (requestSignal) => protonCommand(identity, 'calendar', args, requestSignal, options),
          )
        }
        const scope = { vault: ctx.remote, provider: PROTON_INFO.id, account: binding.account }
        const reads = protonCalendarReads(scope, run, identity.email)
        const writes = protonCalendarWrites(scope, run, identity.email)
        registration = {
          bindingId: binding.bindingId,
          dispose: ctx.registerCalendarProvider({
            account: binding.account,
            label: `${identity.email} · Proton`,
            operations: {
              ...reads,
              createEvent: (request, signal) => result(() => writes.createEvent(request, signal)),
              updateEvent: (request, signal) => result(() => writes.updateEvent(request, signal)),
              deleteEvent: (request, signal) => result(() => writes.deleteEvent(request, signal)),
              respondEvent: (request, signal) => result(() => writes.respondEvent(request, signal)),
            },
          }),
        }
      })
      .catch(() => {
        if (!ctx.activationSignal.aborted) ctx.log('error', 'Proton calendar registration failed')
      })
    return queue
  }
  void refresh()
  return refresh
}
