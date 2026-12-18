import { activeRemoteAtom, openSurfaceAtom, type RendererPlugin } from '@/plugin-api'
import { APPS_INFO } from '../info'
import { appCodeGenerationsAtom, appOpensAtom } from './apps'
import { appSlashCommandsAtom, commandsChangedAtom, followAppCommands } from './commands'
import { APP_CLAIM, APP_RAIL, APP_SURFACE } from './surface'

export const appsRenderer: RendererPlugin = {
  info: APPS_INFO,
  surfaces: [APP_SURFACE],
  claims: [APP_CLAIM],
  rail: [APP_RAIL],
  slashCommands: appSlashCommandsAtom,
  vault: followAppCommands,
  events: {
    'code-changed': ({ remote, payload }, store) => {
      if (remote !== store.get(activeRemoteAtom)) return
      const { bundle } = payload as { bundle: string; codeHash: string }
      store.set(appCodeGenerationsAtom, (generations) => ({
        ...generations,
        [remote]: { ...generations[remote], [bundle]: (generations[remote]?.[bundle] ?? 0) + 1 },
      }))
    },
    open: ({ remote, payload }, store) => {
      if (remote !== store.get(activeRemoteAtom)) return
      const { bundle } = payload as { bundle: string }
      store.set(openSurfaceAtom, 'app', bundle)
      store.set(appOpensAtom, (n) => ({ ...n, [bundle]: (n[bundle] ?? 0) + 1 }))
    },
    'commands-changed': ({ remote }, store) => {
      if (remote !== store.get(activeRemoteAtom)) return
      store.set(commandsChangedAtom, (n) => n + 1)
    },
  },
}
