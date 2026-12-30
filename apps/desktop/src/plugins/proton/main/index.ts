import { createHash } from 'node:crypto'
import { cap, paramsObject, stringParam, type MainPlugin } from '../../../main/plugin-api'
import { PROTON_INFO } from '../info'
import { createQrLogin } from './qr-login'

const namespace = ['proton'] as const
const kinds = ['mail', 'calendar', 'contacts'] as const

type Kind = (typeof kinds)[number]

export const protonMain: MainPlugin = {
  info: PROTON_INFO,
  activate(ctx) {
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
            const key = createHash('sha256')
              .update(`${account.profile}\0${account.id}`)
              .digest('hex')
            const metadata = JSON.stringify({
              profile: account.profile,
              id: account.id,
              email: account.email,
            })
            const observed = await ctx.providerBindings()
            await ctx.replaceProviderAccountGroup(
              observed.map((binding) => binding.bindingId),
              {
                account: key,
                secret: `proton-cli-profile:${account.profile}`,
                metadata,
              },
              signal,
            )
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
            if (!metadata) continue
            try {
              const identity: unknown = JSON.parse(metadata)
              if (
                identity &&
                typeof identity === 'object' &&
                'profile' in identity &&
                typeof identity.profile === 'string' &&
                'id' in identity &&
                typeof identity.id === 'string' &&
                'email' in identity &&
                typeof identity.email === 'string' &&
                createHash('sha256').update(`${identity.profile}\0${identity.id}`).digest('hex') ===
                  binding.account
              )
                result.push({ ...binding, profile: identity.profile, email: identity.email })
            } catch {}
          }
          return result
        },
      }),
    })
    return register
  },
}
