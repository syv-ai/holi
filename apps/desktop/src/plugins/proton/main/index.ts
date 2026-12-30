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
    let preparing: { attempt: string } | undefined
    let approval:
      { attempt: string; bindings: Awaited<ReturnType<typeof ctx.providerBindings>> } | undefined
    const register = ctx.register(namespace, {
      'proton.qrBegin': cap({
        doors: ['ui'],
        params: (raw) => ({ attempt: stringParam(paramsObject(raw), 'attempt') }),
        run: async (_call, { attempt }) => {
          if (preparing) throw new Error('Proton sign-in is already in progress.')
          const pending = { attempt }
          preparing = pending
          try {
            const bindings = await ctx.providerBindings()
            if (preparing !== pending) throw new Error('Proton sign-in was cancelled.')
            const started = await login.begin(attempt)
            if (preparing !== pending) throw new Error('Proton sign-in was cancelled.')
            approval = { attempt, bindings }
            return started
          } finally {
            if (preparing === pending) preparing = undefined
          }
        },
      }),
      'proton.qrCancel': cap({
        doors: ['ui'],
        params: (raw) => ({ attempt: stringParam(paramsObject(raw), 'attempt') }),
        run: async (_call, { attempt }) => {
          if (preparing?.attempt === attempt) preparing = undefined
          login.cancel(attempt)
          if (approval?.attempt === attempt) approval = undefined
          return { cancelled: true }
        },
      }),
      'proton.bind': cap({
        doors: ['ui'],
        params: (raw) => ({ attempt: stringParam(paramsObject(raw), 'attempt') }),
        run: async (_call, { attempt }) => {
          const observed = approval?.attempt === attempt ? approval.bindings : undefined
          if (!observed) throw new Error('Proton sign-in did not complete. Start again.')
          approval = undefined
          return login.finish(attempt, async (account, signal) => {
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
                : createHash('sha256')
                    .update(account.profile + '\0' + account.id)
                    .digest('hex')
            const metadata = JSON.stringify({
              originProfile:
                priorIdentity?.id === account.id ? priorIdentity.originProfile : account.profile,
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
          const connected = new Set(
            (await ctx.providerAccounts())
              .filter((item) => item.connected)
              .map((item) => item.account),
          )
          const result = []
          for (const binding of bindings) {
            if (!kinds.includes(binding.kind as Kind)) continue
            const metadata = await ctx.providerAccountMetadata(binding.account)
            const identity = protonIdentity(metadata ?? undefined, binding.account)
            if (identity)
              result.push({
                ...binding,
                profile: identity.profile,
                email: identity.email,
                connected: connected.has(binding.account),
              })
          }
          return result
        },
      }),
    })
    return register
  },
}
