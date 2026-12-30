import { pluginSettingValue } from '@holi/shared'
import {
  cap,
  paramsObject,
  stringParam,
  readVaultSettings,
  writePluginSettings,
  type MainPlugin,
} from '../../../main/plugin-api'
import { PROTON_INFO } from '../info'
import { inspectProfile } from './cli'

const namespace = ['proton'] as const

export const protonMain: MainPlugin = {
  info: PROTON_INFO,
  activate(ctx) {
    const register = ctx.register(namespace, {
      'proton.bind': cap({
        doors: ['ui'],
        params: (raw) => ({ profile: stringParam(paramsObject(raw), 'profile') }),
        run: async (_call, { profile }) => {
          if (ctx.activationSignal.aborted) throw new Error('Proton is disabled.')
          const account = await inspectProfile(profile, ctx.activationSignal)
          if (ctx.activationSignal.aborted) throw new Error('Proton is disabled.')
          const refused = await writePluginSettings(ctx.root, PROTON_INFO.id, {
            profile: [profile],
          })
          if (refused.length) throw new Error('Could not bind this Proton profile.')
          return account
        },
      }),
      'proton.unlink': cap({
        doors: ['ui'],
        params: (raw) => ({ profile: stringParam(paramsObject(raw), 'profile') }),
        run: async (_call, { profile }) => {
          if (ctx.activationSignal.aborted) throw new Error('Proton is disabled.')
          const settings = await readVaultSettings(ctx.root)
          const bound = pluginSettingValue(settings.pluginValues, PROTON_INFO, 'profile')
          if (!Array.isArray(bound) || bound[0] !== profile)
            throw new Error('This Proton profile is no longer the selected binding.')
          const refused = await writePluginSettings(ctx.root, PROTON_INFO.id, { profile: [] })
          if (refused.length) throw new Error('Could not unlink this Proton profile.')
          return { unlinked: true, profile }
        },
      }),
    })
    return register
  },
}
