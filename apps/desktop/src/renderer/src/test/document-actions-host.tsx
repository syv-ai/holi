import { DocumentActions } from '@/features/documents/document-actions'
import { installedPluginsAtom } from '@/state/plugins'
import { openTabAtom, shellWorkspaceAtom } from '@/state/shell-tabs'
import { focusedView } from '@/state/shell-workspace'
import { tabKey } from '@/state/tab-descriptor'
import { useAtomValue } from 'jotai'
import type { PluginStore, RendererPlugin, SidebarApp } from '@/plugin-api'
export function documentActionsHost(
  store: PluginStore,
  plugin: RendererPlugin,
  path: string,
  app: SidebarApp,
) {
  store.set(installedPluginsAtom, [plugin])
  const App = app.render
  const doc = { kind: 'doc', path: path } as const
  function Workspace() {
    const visible =
      focusedView(useAtomValue(shellWorkspaceAtom)) === tabKey({ kind: 'app', id: app.id })
    return (
      <>
        {!visible && (
          <DocumentActions
            editor={null}
            path={path}
            markdown={() => ''}
            fullWidth={false}
            smallText={false}
            onFullWidthChange={() => {}}
            onSmallTextChange={() => {}}
            onCreateVaultApp={null}
          />
        )}
        <div hidden={!visible}>
          <App visible={visible} focused={visible} />
        </div>
      </>
    )
  }
  const openDocument = () => store.set(openTabAtom, doc)
  openDocument()
  return { Workspace, openDocument }
}
