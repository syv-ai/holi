import { checkPluginCatalogue } from '@holi/shared'
import { Provider, createStore } from 'jotai'
import React from 'react'
import { createRoot } from 'react-dom/client'
import { App } from '@/App'
import { ReadyUpdateDialog } from '@/features/shell/ready-update-dialog'
import { TooltipProvider } from '@/components/ui/tooltip'
import { saveBuffersOnBlur } from '@/lib/buffer-registry'
import { listenForQuitFlush } from '@/lib/quit-flush'
import { stampPlatform } from '@/lib/platform'
import { hostPluginVaults, installedPluginsAtom } from '@/state/plugins'
import { reportUiToMain } from '@/state/ui-report'
import { watchPendingSkills } from '@/state/skills'
import { subscribeToUpdates } from '@/state/updates'
import { subscribeToVault } from '@/state/vaults'
import { subscribeToUnread } from '@/state/unread'
import { subscribeToWorkspaces } from '@/state/shell-tabs'
import { RENDERER_PLUGINS } from '../../plugins/renderer'
import '@fontsource-variable/geist'
import '@fontsource-variable/geist-mono'
import './index.css'

const store = createStore()
stampPlatform()
window.holi.window.onFullScreen((on) => {
  if (on) document.documentElement.dataset.fullscreen = ''
  else delete document.documentElement.dataset.fullscreen
})
checkPluginCatalogue(RENDERER_PLUGINS.map((p) => p.info))
store.set(installedPluginsAtom, RENDERER_PLUGINS)
subscribeToVault(store, RENDERER_PLUGINS)
subscribeToUnread(store)
subscribeToWorkspaces(store)
subscribeToUpdates(store)
watchPendingSkills(store)
hostPluginVaults(store)
reportUiToMain(store)

listenForQuitFlush(window.holi.vault)
saveBuffersOnBlur()

createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <Provider store={store}>
      <TooltipProvider>
        <App />
        <ReadyUpdateDialog />
      </TooltipProvider>
    </Provider>
  </React.StrictMode>,
)
