import { atom, useAtomValue, useSetAtom } from 'jotai'
import { useMemo } from 'react'
import { toast } from '@/lib/toast'

import type { SidebarApp } from '@/plugin-api'
import { newAgentSessionAtom, showAgentsOverviewAtom } from '@/state/agents-slots'
import { ensureTodaysDailyAtom } from '@/state/daily'
import {
  pluginSidebarShortcutsAtom,
  runningPluginsAtom,
  sidebarAppsAtom,
  surfacesAtom,
} from '@/state/plugins'
import { useShortcutHandlers } from '@/hooks/use-shortcuts'
import { shortcutsDialogOpenAtom } from '@/state/shortcuts'
import { appModeAtom } from '@/state/app-mode'
import { APPS_KEY, BOARD_KEY, isAgentTab, parseTabKey } from '@/state/tab-descriptor'
import { shellWorkspaceAtom } from '@/state/shell-tabs'
import { focusedView } from '@/state/shell-workspace'

export interface ShellActions {
  tabIds: readonly string[]
  activeTabId: string | null

  newTab?: () => void

  separate?: () => void

  stepMember?: (step: number) => void

  app: string | null
  apps: readonly SidebarApp[]
  open: (id: string) => void
  selectTab: (id: string) => void
  closeTab: (id: string) => void
  closeAllTabs: () => void
  reopenTab: () => void

  splitRight: () => void
  newDocument: () => void
  openScratchpad?: () => void
  toggleFiles: () => void

  showFiles: () => void
  openApp: (id: string) => void

  openFrontPage?: () => void
  setSearchOpen: (update: (open: boolean) => boolean) => void
}

export function useShellShortcuts(shell: ShellActions): void {
  const setDialogOpen = useSetAtom(shortcutsDialogOpenAtom)
  const setSection = useSetAtom(appModeAtom)
  const newAgentSession = useSetAtom(newAgentSessionAtom)
  const showAgentsOverview = useSetAtom(showAgentsOverviewAtom)
  const ensureDaily = useSetAtom(ensureTodaysDailyAtom)
  const hasAgents = useAtomValue(runningPluginsAtom).some(
    (plugin) => plugin.agentsMode !== undefined,
  )
  const listedAtom = useMemo(
    () =>
      atom((get) =>
        [...shell.apps, ...get(sidebarAppsAtom)]
          .filter((app) => app.visible === undefined || get(app.visible))
          .map((app) => app.id),
      ),
    [shell.apps],
  )
  const listed = useAtomValue(listedAtom)
  const appsOn = useAtomValue(surfacesAtom).has('app')
  const pluginShortcuts = useAtomValue(pluginSidebarShortcutsAtom)
  const workspace = useAtomValue(shellWorkspaceAtom)
  const focused = parseTabKey(focusedView(workspace) ?? '')
  const focusedDocument = focused?.kind === 'doc' && /\.md$/i.test(focused.path)

  const { tabIds, activeTabId } = shell

  function toggleSidebar() {
    shell.toggleFiles()
  }
  function toggleDialog() {
    shell.setSearchOpen(() => false)
    setDialogOpen((open) => !open)
  }
  function showSection(section: 'documents' | 'agents') {
    setSection(section)
    shell.showFiles()
  }
  function app(id: string) {
    return listed.includes(id) ? () => shell.openApp(id) : undefined
  }

  useShortcutHandlers({
    'shortcuts.show': toggleDialog,
    'shortcuts.toggle': toggleDialog,
    'search.open': () => {
      setDialogOpen(false)
      shell.setSearchOpen((open) => !open)
    },
    'sidebar.toggle': toggleSidebar,
    'sidebar.documents': () => showSection('documents'),
    'sidebar.agents': hasAgents ? () => showSection('agents') : undefined,
    'agents.overview': hasAgents
      ? () => {
          if (showAgentsOverview()) shell.showFiles()
        }
      : undefined,
    'board.open': () => shell.open(BOARD_KEY),
    'frontPage.open': shell.openFrontPage,
    'apps.open': appsOn ? () => shell.open(APPS_KEY) : undefined,

    'tab.goto': (index) => {
      const id = index === 8 ? tabIds[tabIds.length - 1] : tabIds[index]
      if (id !== undefined) shell.selectTab(id)
    },

    'tab.close': () => {
      if (activeTabId !== null) shell.closeTab(activeTabId)
    },
    'tab.closeAll': shell.closeAllTabs,
    'tab.reopen': shell.reopenTab,
    'document.reload': focusedDocument ? undefined : () => window.location.reload(),
    'pane.split': shell.splitRight,

    'tab.new': shell.newTab,
    'split.separate': shell.separate,
    'split.next': shell.stepMember === undefined ? undefined : () => shell.stepMember?.(1),
    'split.previous': shell.stepMember === undefined ? undefined : () => shell.stepMember?.(-1),

    'document.new': () => {
      const tab = activeTabId === null ? null : parseTabKey(activeTabId)
      if (isAgentTab(tab) && hasAgents && newAgentSession()) return
      shell.newDocument()
    },
    'scratchpad.open': shell.openScratchpad,
    'daily.open': () => {
      ensureDaily().then(
        (path) => {
          if (path !== null) shell.open(path)
        },
        () =>
          toast.error(
            'Couldn’t open today’s note. Check that the vault is reachable, then try again.',
          ),
      )
    },
    ...Object.fromEntries(
      pluginShortcuts.map((shortcut) => [
        shortcut.id,
        app(shortcut.id.slice('plugin.sidebar.'.length)),
      ]),
    ),
    'app.mail': app('mail'),
    'app.calendar': app('calendar'),
    'app.meetings': app('meetings'),
  })
}
