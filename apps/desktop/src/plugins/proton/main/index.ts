import { createHash } from 'node:crypto'
import { cap, paramsObject, stringParam, type MainPlugin } from '../../../main/plugin-api'
import { PROTON_INFO } from '../info'
import { inspectProfile } from './cli'

const namespace = ['proton'] as const
const kinds = ['mail', 'calendar', 'contacts'] as const

type Kind = (typeof kinds)[number]

export const protonMain: MainPlugin = {
  info: PROTON_INFO,
  activate(ctx) {
    const register = ctx.register(namespace, {
      'proton.bind': cap({
        doors: ['ui'],
        params: (raw) => {
          const value = paramsObject(raw)
          const services = value.services
          if (
            !Array.isArray(services) ||
            services.some((service) => !kinds.includes(service as Kind)) ||
            services.length === 0
          )
            throw new Error('Choose at least one service binding.')
          return {
            profile: stringParam(value, 'profile'),
            services: [...new Set(services)] as Kind[],
          }
        },
        run: async (_call, { profile, services }) => {
          if (ctx.activationSignal.aborted) throw new Error('Proton is disabled.')
          const account = await inspectProfile(profile, ctx.activationSignal)
          if (ctx.activationSignal.aborted) throw new Error('Proton is disabled.')
          const key = createHash('sha256').update(`${account.profile}\0${account.id}`).digest('hex')
          const metadata = JSON.stringify({
            profile: account.profile,
            id: account.id,
            email: account.email,
          })
          const known = await ctx.providerAccounts()
          if (!known.some((entry) => entry.account === key))
            await ctx.registerProviderAccount(
              key,
              `proton-cli-profile:${account.profile}`,
              metadata,
            )
          for (const kind of services) {
            if (ctx.activationSignal.aborted) throw new Error('Proton is disabled.')
            const previous = (await ctx.providerBindings()).filter(
              (binding) => binding.kind === kind && binding.account !== key,
            )
            for (const binding of previous)
              await ctx.unlinkProviderAccount(kind, binding.account, binding.bindingId)
            await ctx.bindProviderAccount(kind, key)
          }
          return account
        },
      }),
      'proton.unlink': cap({
        doors: ['ui'],
        params: (raw) => {
          const value = paramsObject(raw)
          const kind = stringParam(value, 'kind')
          if (!kinds.includes(kind as Kind)) throw new Error('Choose a valid service binding.')
          return {
            kind: kind as Kind,
            account: stringParam(value, 'account'),
            bindingId: stringParam(value, 'bindingId'),
          }
        },
        run: async (_call, { kind, account, bindingId }) => {
          if (ctx.activationSignal.aborted) throw new Error('Proton is disabled.')
          await ctx.unlinkProviderAccount(kind, account, bindingId)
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
