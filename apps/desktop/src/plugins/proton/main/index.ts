import { createHash } from 'node:crypto'
import { cap, paramsObject, stringParam, type MainPlugin } from '../../../main/plugin-api'
import { PROTON_INFO } from '../info'
import { createQrLogin } from './qr-login'
import { protonIdentity, registerProtonMail } from './mail-registration'
import { registerProtonCalendar } from './calendar-registration'
import { registerProtonContacts } from './contacts-registration'

const namespace = ['proton'] as const
const kinds = ['mail', 'calendar', 'contacts'] as const

type Kind = (typeof kinds)[number]

export const protonMain: MainPlugin = {
  info: PROTON_INFO,
  activate(ctx) {
    const refreshMail = registerProtonMail(ctx)
    const refreshCalendar = registerProtonCalendar(ctx)
    const refreshContacts = registerProtonContacts(ctx)
    const login = createQrLogin(ctx.activationSignal)
    const register = ctx.register(namespace, {
      'proton.qrBegin': cap({
        doors: ['ui'],
        params: (raw) => ({ attempt: stringParam(paramsObject(raw), 'attempt') }),
        run: async (_call, { attempt }) => login.begin(attempt),
      }),
      'proton.qrCancel': cap({
        doors: ['ui'],
        params: (raw) => ({ attempt: stringParam(paramsObject(raw), 'attempt') }),
        run: async (_call, { attempt }) => {
          login.cancel(attempt)
          return { cancelled: true }
        },
      }),
      'proton.bind': cap({
        doors: ['ui'],
        params: (raw) => ({ attempt: stringParam(paramsObject(raw), 'attempt') }),
        run: async (_call, { attempt }) => {
          return login.finish(attempt, async (account, signal) => {
            const observed = await ctx.providerBindings()
            const previous = observed.length ? observed[0] : undefined
            const priorIdentity =
              previous && observed.every((binding) => binding.account === previous.account)
                ? protonIdentity(
                    await ctx.providerAccountMetadata(previous.account),
                    previous.account,
                  )
                : undefined
            const key =
              priorIdentity?.id === account.id
                ? previous!.account
                : createHash('sha256').update(account.id).digest('hex')
            const metadata = JSON.stringify({
              profile: account.profile,
              id: account.id,
              email: account.email,
            })
            await ctx.replaceProviderAccountGroup(
              observed.map((binding) => binding.bindingId),
              {
                account: key,
                secret: `proton-cli-profile:${account.profile}`,
                metadata,
              },
              signal,
            )
            await Promise.all([refreshMail(), refreshCalendar(), refreshContacts()])
            return account
          })
        },
      }),
      'proton.unlink': cap({
        doors: ['ui'],
        params: (raw) => {
          const value = paramsObject(raw)
          const bindingIds = value['bindingIds']
          if (
            !Array.isArray(bindingIds) ||
            !bindingIds.length ||
            !bindingIds.every((id) => typeof id === 'string')
          )
            throw new Error('Choose valid service bindings.')
          return { bindingIds: bindingIds as string[] }
        },
        run: async (_call, { bindingIds }) => {
          if (!Array.isArray(bindingIds) || !bindingIds.every((id) => typeof id === 'string'))
            throw new Error('Choose valid service bindings.')
          if (ctx.activationSignal.aborted) throw new Error('Proton is disabled.')
          await ctx.replaceProviderAccountGroup(bindingIds, null)
          await Promise.all([refreshMail(), refreshCalendar(), refreshContacts()])
          return { unlinked: true }
        },
      }),
      'proton.bindings': cap({
        doors: ['ui'],
        params: () => ({}),
        run: async () => {
          const bindings = await ctx.providerBindings()
          const result = []
          for (const binding of bindings) {
            if (!kinds.includes(binding.kind as Kind)) continue
            const metadata = await ctx.providerAccountMetadata(binding.account)
            const identity = protonIdentity(metadata ?? undefined, binding.account)
            if (identity)
              result.push({ ...binding, profile: identity.profile, email: identity.email })
          }
          return result
        },
      }),
    })
    return register
  },
}
