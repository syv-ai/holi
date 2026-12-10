import { advanceNavigationEpochAtom } from '@/state/navigation'
// Adapted from ReUI's app-shell-21 block (`npx shadcn@latest view @reui/app-shell-21` shows the published source).
import { SCRATCHPAD_PATH, VAULT_SETTING_DEFAULTS } from '@holi/shared'
import { useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import { useAtom, useAtomValue, useSetAtom, useStore } from 'jotai'
import { toast } from 'sonner'
import { BufferWriteError } from '@/lib/buffer-registry'

import { useIsMobile } from '@/hooks/use-mobile'
import { useClaudeFirstRun } from '@/hooks/use-claude-first-run'
import { useSessionTabs } from '@/hooks/use-session-tabs'
import { ResizableHandle, ResizablePanel, ResizablePanelGroup } from '@/components/ui/resizable'
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from '@/components/ui/sheet'
import { SidebarProvider } from '@/components/ui/sidebar'
import { useSettingsHotkey } from '@/features/settings/use-settings-hotkey'
import { newAgentSessionAtom } from '@/state/agents-slots'
import { appModeAtom } from '@/state/app-mode'
import { folderSurfacesAtom, runningPluginsAtom } from '@/state/plugins'
import { shellWorkspaceAtom } from '@/state/shell-tabs'
import { loadVaultSettingsAtom, vaultSettingsAtom } from '@/state/settings'
import { ConfirmDialog } from '@/composites/confirm-dialog'
import {
  closesSplit,
  saveEntryClose,
  type EntryCloseIntent,
  type EntryCloseRequest,
} from '@/state/shell-close'
// Split tabs (docs/features/tabs-panes.md): one strip, a split being one
// entry of it.
import {
  activeSplit,
  entryIds,
  entryOf,
  entryViews,
  focusedTab,
  focusMember,
  openInSplit,
  openNewTab as openNewTabIn,
  openTab as openTabIn,
  reopenClosed,
  retargetTabs as retargetTabsIn,
  selectEntry,
  separate,
  setShares,
  isSplit,
  splitActive,
  stepMember,
} from '@/state/shell-workspace'
import { openingBeside } from '@/state/alt-open'
import { AGENTS_HOME_KEY, isAgentTab, parseTabKey, tabKey, tabPath } from '@/state/tab-descriptor'
import { shellTabForPathAtom } from '@/state/surfaces'
import {
  activeRemoteAtom,
  activeRemoteRevisionValueAtom,
  openedRemoteAtom,
  retryVaultOpenAtom,
  vaultOpenFailureAtom,
  snapshotAtom,
  snapshotLoadedAtom,
  vaultNavigationKeyAtom,
} from '@/state/vaults'
import { revealInFilesRequestAtom } from '@/state/reveal-in-files'
import type { Move } from '@/lib/tree-actions'
import { useShortcutDispatcher } from '@/hooks/use-shortcuts'
import { useHoliLinkPaste } from '@/hooks/use-holi-link-paste'
import { useActivityLog } from '@/state/activity'
import { useDocChangeMarks } from '@/state/doc-changes'
import { usePanelTerminals } from '@/state/panel-terminals'

import { CommandMenu } from '@/features/command-menu/command-menu'
import { ShortcutsDialog } from '@/features/command-menu/shortcuts-dialog'
// The status bar and the bottom panel (docs/features/status-bar.md).
import { BottomPanel } from '@/features/bottom-panel/bottom-panel'
import { StatusBar } from '@/features/status-bar/status-bar'
import { AppSidebar } from '@/features/sidebar/app-sidebar'
import { NavigationRail } from '@/features/sidebar/navigation-rail'
import { useSidebarApps } from '@/features/sidebar/sidebar-apps'
import { SidebarHostsProvider } from '@/features/sidebar/sidebar-hosts'
import { FILES, sidebarFront } from '@/features/sidebar/sidebar-front'
import { useNewDocument } from '@/features/sidebar/use-files'
import { DialogHost } from './dialog-host'
import { HostHintLayer } from './host-hint-layer'
import { MobileHeader } from './mobile-header'
import { readShares, writeShares } from './split-shares'
import { SplitView, type MemberSlot } from './split-view'
import { isLauncherSurfaceKey, useRetainedSurfaces } from './retained-surfaces'
import { isCoreTextFilePath } from '@/features/files/file-view'
import { Skeleton } from '@/components/ui/skeleton'
import { ErrorState } from '@/composites/empty-state'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { claimsAtom } from '@/state/plugins'
import { TabStrip } from './tab-strip'
import { TabView } from './tab-view'
import { TitleBar } from './title-bar'
import { useActivityFeedSync } from '../activity/use-activity-feed-sync'
import { placedByDrop } from './use-tab-drag'
import { SIDEBAR_MAX_WIDTH, SIDEBAR_MIN_WIDTH, useSidebarFold } from './use-sidebar-fold'
import { useSettingsTab } from './use-settings-tab'
import { useShellRequests } from './use-shell-requests'
import { useShellShortcuts } from './use-shell-shortcuts'
import { useFrontPage } from './use-front-page'
import { navigationRailAtom } from '@/state/navigation-rail'

/** Split tabs: the view slot of an empty strip, which shows the New tab's
 *  view. No tab key reads this way (`holi:` keys name a known kind). */
const NO_TAB = 'holi:none'

export function AppShell({ onAddVault }: { onAddVault: () => void }) {
  const isMobile = useIsMobile()
  /** The tab strip and its splits, this vault's (`state/shell-tabs.ts`). */
  const [ws, setWs] = useAtom(shellWorkspaceAtom)
  const remote = useAtomValue(activeRemoteAtom)
  const vaultRevision = useAtomValue(activeRemoteRevisionValueAtom)
  const snapshotLoaded = useAtomValue(snapshotLoadedAtom)
  const revealRequest = useAtomValue(revealInFilesRequestAtom)
  const navigationKey = useAtomValue(vaultNavigationKeyAtom)
  // The sidebar's activity popover reads it; kept here so it is live and ready.
  useActivityFeedSync()
  const showFilesForReveal =
    revealRequest?.directory === true &&
    revealRequest.remote === remote &&
    revealRequest.navigation === navigationKey
  const openedRemote = useAtomValue(openedRemoteAtom)
  const openFailure = useAtomValue(vaultOpenFailureAtom)
  const retryVaultOpen = useSetAtom(retryVaultOpenAtom)
  const settings = useAtomValue(vaultSettingsAtom)
  const loadSettings = useSetAtom(loadVaultSettingsAtom)
  const store = useStore()
  const [pendingClose, setPendingClose] = useState<EntryCloseIntent | null>(null)
  const [presentedClose, setPresentedClose] = useState<EntryCloseIntent | null>(null)
  const closeConfirmationEnabled =
    settings !== null && settings.remote === remote
      ? settings.settings.confirmCloseSplitTabs
      : VAULT_SETTING_DEFAULTS.confirmCloseSplitTabs
  const [settingsReadFailed, setSettingsReadFailed] = useState<string | null>(null)
  const [settingsReadAttempt, setSettingsReadAttempt] = useState(0)
  useEffect(() => {
    let disposed = false
    setSettingsReadFailed(null)
    void loadSettings().catch((error: unknown) => {
      console.warn('[settings] read failed:', error)
      if (!disposed) setSettingsReadFailed(remote)
    })
    return () => {
      disposed = true
    }
  }, [loadSettings, remote, settingsReadAttempt])
  useEffect(() => {
    if (pendingClose !== null && pendingClose.remote !== remote) setPendingClose(null)
  }, [pendingClose, remote])
  const folders = useAtomValue(folderSurfacesAtom)
  const claims = useAtomValue(claimsAtom)
  const vaultFiles = useAtomValue(snapshotAtom).files
  /** The key a sidebar row, a search hit or a plugin's request opens: a view's
   *  own key (the board), or a vault path's tab, which a plugin's folder
   *  document (a deck) opens as its surface. */
  // Resolved from the store as it is now, not as it was at the last render:
  // a caller that just made or renamed a folder document opens it in the
  // same tick its snapshot arrived.
  const keyFor = (id: string): string =>
    parseTabKey(id)?.kind === 'doc' || id.endsWith('.app')
      ? tabKey(store.get(shellTabForPathAtom)(id))
      : id
  /** Split tabs: the active split, when the active entry is one. */
  const split = activeSplit(ws)
  /** The view in front (the active tab, or the split's focused member):
   *  what the sidebar marks and the keys act on. */
  const focusedKey = focusedTab(ws)
  const activeTab = focusedKey === null ? null : parseTabKey(focusedKey)
  const [mobileNavOpen, setMobileNavOpen] = useState(false)
  const [searchOpen, setSearchOpen] = useState(false)
  /** Pointer x at press, so a drag does not also register as a click. */
  const pressX = useRef<number | null>(null)
  const apps = useSidebarApps()
  /** The app in front (Mail, Calendar): the focused pane's tab, when it is
   *  one. */
  const app = activeTab?.kind === 'app' ? activeTab.id : null
  /** The sidebar in front: the files, Settings' pages, the vault apps, or
   *  the app's own; and whether the app in front asks for the room instead
   *  (`SidebarApp.sidebar`). Asking for the files (Show vault, Reveal in
   *  Files, a folder link) shows them whatever is in front, until another
   *  tab comes forward; on a phone the apps keep their columns in their
   *  views. */
  const [filesFor, setFilesFor] = useState<string | null>(null)
  // Another tab coming forward, by any route (the strip, a key, a link),
  // ends the request; coming back to that tab later gives its own sidebar.
  useEffect(() => {
    setFilesFor((tab) => (tab === (focusedKey ?? NO_TAB) ? tab : null))
  }, [focusedKey])
  const front =
    showFilesForReveal || filesFor === (focusedKey ?? NO_TAB)
      ? { id: FILES, collapse: false }
      : sidebarFront(activeTab, isMobile ? [] : apps)
  const ownApps = useMemo(
    () => apps.filter((entry) => entry.sidebar === 'own').map((entry) => entry.id),
    [apps],
  )
  /** The destinations in a rail of their own before the sidebar, which then
   *  folds to nothing rather than to a rail (`navigationRail`). */
  const navigationRail = useAtomValue(navigationRailAtom) && !isMobile
  const railWidth = navigationRail ? RAIL_WIDTH : 0
  const {
    sidebarOpen,
    sidebarWidth,
    defaultWidth,
    animate,
    sidebarPanel,
    fadeRef,
    pinRef,
    leadRef,
    toggleSidebar,
    showSidebar,
    onPanelResize,
    onLayoutChanged,
  } = useSidebarFold(front.collapse ? app : null, railWidth)
  /** Kept for plugins that still report their navigation preference. */
  const setSection = useSetAtom(appModeAtom)
  const running = useAtomValue(runningPluginsAtom)
  const hasAgents = running.some((plugin) => plugin.agentsMode !== undefined)
  const newAgentSession = useSetAtom(newAgentSessionAtom)
  useSettingsHotkey()
  useSessionTabs(focusedKey)

  // Split tabs: a split, or a member count, this vault has not laid out in
  // this session opens at the widths it last had for that count.
  const splitId = split?.id ?? null
  const memberCount = split?.views.length ?? 1
  const seeded = useRef(new Set<string>())
  const seenVaults = useRef(new Set<string | null>())
  // Existing layouts (including restored ones) already own their widths.
  // Only splits made after this vault first appears use the count preference.
  if (!seenVaults.current.has(remote)) {
    seenVaults.current.add(remote)
    for (const entry of ws.entries) {
      if (isSplit(entry)) seeded.current.add(`${remote}:${entry.id}:${entry.views.length}`)
    }
  }
  useEffect(() => {
    if (splitId === null) return
    const seen = `${remote}:${splitId}:${memberCount}`
    if (seeded.current.has(seen)) return
    seeded.current.add(seen)
    const stored = readShares(remote, memberCount)
    // A drop placed its widths already, as its preview showed them.
    if (placedByDrop(splitId, memberCount)) return
    if (stored !== null) setWs((w) => setShares(w, splitId, stored))
  }, [splitId, memberCount, remote, setWs])

  /** An app opens as a tab, or comes forward where it is. */
  function openApp(id: string) {
    setFilesFor(null)
    setMobileNavOpen(false)
    setWs((w) => openTabIn(w, tabKey({ kind: 'app', id })))
  }

  const { openSettings: showSettings, leaveSettings: backFromSettings } = useSettingsTab({
    update: setWs,
    showSidebar: () => {
      if (!isMobile) showSidebar()
    },
  })
  function openSettings() {
    setMobileNavOpen(false)
    showSettings()
  }
  /** Settings' Back goes to another tab, so on mobile the sheet that held
   *  its nav closes, as it does for any other tab opened from it. */
  function leaveSettings() {
    setMobileNavOpen(false)
    backFromSettings()
  }

  /** + and ⌘T follow the focused view, not a retired sidebar mode. */
  function openNewTab() {
    if (isAgentTab(activeTab) && hasAgents) {
      if (newAgentSession()) return
      setWs((w) => openTabIn(w, AGENTS_HOME_KEY))
      return
    }
    setWs(openNewTabIn)
  }

  function closeTab(key: string) {
    requestEntryClose({ kind: 'member', id: key })
  }

  function requestEntryClose(request: EntryCloseRequest) {
    if (store.get(activeRemoteAtom) !== remote || store.get(shellWorkspaceAtom) !== ws) return
    const current = store.get(shellWorkspaceAtom)
    const intent = { remote: store.get(activeRemoteAtom), workspace: current, request }
    if (closesSplit(current, request) && closeConfirmationEnabled) {
      setPresentedClose(intent)
      setPendingClose(intent)
      return
    }
    void saveEntryClose(store, intent).catch(showCloseFailure)
  }

  function showCloseFailure(error: unknown) {
    let current = error
    while (current instanceof Error) {
      if (current instanceof BufferWriteError) {
        const owner = current.owner
        const path = owner.remote === store.get(activeRemoteAtom) ? owner.path : null
        toast.error(
          path ? `Could not close ${path}. Your changes are still open.` : 'Could not close tabs.',
          {
            description: `${current.message} Resolve the save issue in the editor before closing.`,
            ...(path
              ? {
                  action: {
                    label: 'Open file',
                    onClick: () => {
                      if (store.get(activeRemoteAtom) === owner.remote) openTabKey(path)
                    },
                  },
                }
              : {}),
          },
        )
        return
      }
      if (current.cause === undefined) break
      current = current.cause
    }
    toast.error('Could not close tabs. Your changes are still open.', {
      description: `${error instanceof Error ? error.message : String(error)} Resolve the save issue before closing.`,
    })
  }

  function confirmPendingClose() {
    if (pendingClose === null) return
    return saveEntryClose(store, pendingClose).catch((error: unknown) => {
      showCloseFailure(error)
      throw error
    })
  }

  /** Open a vault path, the board, or any tab key: as a tab, or in the
   *  active split's focused member (`openTab`). */
  function openTabKey(id: string) {
    setFilesFor(null)
    store.set(advanceNavigationEpochAtom)
    const key = keyFor(id)
    // A vault path, whatever tab it opens as (a deck is a surface tab).
    if (parseTabKey(id)?.kind === 'doc' || id.endsWith('.app')) {
      setSection('documents')
    }
    // ⌥-click (or ⌥↩) opens it beside what is in front.
    const beside = openingBeside()
    setWs((w) => (beside ? openInSplit(w, key) : openTabIn(w, key)))
    setMobileNavOpen(false)
  }

  const openFrontPage = useFrontPage({
    open: (key, beside) => (beside ? setWs((w) => openInSplit(w, keyFor(key))) : openTabKey(key)),
    openNewTab: (beside) => setWs(beside ? splitActive : openNewTabIn),
  })

  /** A moved file's tab follows it to its new path, splits included. */
  function retargetTabs(moves: Move[]) {
    setWs((w) => retargetTabsIn(w, moves, folders))
  }

  /** Split tabs: a sized member of the active split was resized; it takes
   *  `share`, and the member that fills takes the rest. */
  function resizeMember(key: string, share: number) {
    setWs((w) => {
      const s = activeSplit(w)
      if (s === null) return w
      const fill = s.views.length >= 3 ? 1 : 0
      const shares = s.views.map((v, i) => (v === key ? share : s.shares[i]!))
      const others = shares.reduce((sum, x, i) => (i === fill ? sum : sum + x), 0)
      shares[fill] = Math.max(0.05, 1 - others)
      const next = setShares(w, s.id, shares)
      const after = activeSplit(next)
      if (next !== w && after !== null) writeShares(remote, after.shares)
      return next
    })
  }

  const createDocument = useNewDocument(openTabKey)
  const openScratchpad =
    remote !== null && snapshotLoaded && store.get(openedRemoteAtom) === remote
      ? () => {
          if (
            store.get(activeRemoteAtom) === remote &&
            store.get(openedRemoteAtom) === remote &&
            store.get(snapshotLoadedAtom)
          ) {
            openTabKey(SCRATCHPAD_PATH)
          }
        }
      : undefined
  function newDocument() {
    void createDocument()
  }

  /** The Documents side forward and open: the sheet on mobile, else the panel. */
  function showFiles() {
    // The files come forward over the sidebar of whatever is in front.
    setFilesFor(focusedKey ?? NO_TAB)
    if (isMobile) return setMobileNavOpen(true)
    showSidebar()
  }
  useShellRequests({
    openSettings,
    openTabKey,
    revealFiles: () => {
      setSection('documents')
      showFiles()
    },
  })

  useShortcutDispatcher()
  useHoliLinkPaste()
  // The activity log and the panel's shells are followed from here, for the
  // window's life, so the Output collects while the panel is closed.
  const retryActivity = useActivityLog()
  usePanelTerminals()
  // Which hidden document tabs changed, for the strip's Updated.
  useDocChangeMarks()
  useClaudeFirstRun(openTabKey)
  useShellShortcuts({
    // Split tabs: ⌘1–9 go over strip entries, and ⌘W closes the view in
    // front (a split's focused member).
    tabIds: entryIds(ws),
    activeTabId: focusedKey,
    newTab: openNewTab,
    separate: split === null ? undefined : () => setWs((w) => separate(w, split.id)),
    stepMember: split === null ? undefined : (step) => setWs((w) => stepMember(w, step)),
    app,
    apps,
    open: openTabKey,
    selectTab: (id) => setWs((w) => selectEntry(w, id)),
    closeTab,
    closeAllTabs: () => requestEntryClose({ kind: 'all' }),
    reopenTab: () => setWs(reopenClosed),
    splitRight: () => setWs(splitActive),
    newDocument,
    openScratchpad,
    toggleFiles: toggleSidebar,
    showFiles,
    openApp,
    openFrontPage: () => openFrontPage(false),
    setSearchOpen,
  })
  /** Settings in front: its nav takes the sidebar's place. */
  const settingsActive = activeTab?.kind === 'settings'

  /** In the sheet the header button closes it; on desktop it collapses the panel. */
  const sidebar = (
    <AppSidebar
      collapsed={false}
      navigation={navigationRail ? 'rail' : 'foot'}
      onToggle={isMobile ? () => setMobileNavOpen(false) : toggleSidebar}
      onOpenSearch={() => setSearchOpen(true)}
      activeId={focusedKey}
      onOpen={openTabKey}
      onMoved={retargetTabs}
      onNewDocument={newDocument}
      onAddVault={onAddVault}
      activeApp={app}
      onOpenApp={openApp}
      onOpenFrontPage={openFrontPage}
      front={front.id}
      ownApps={isMobile ? [] : ownApps}
      onLeaveSettings={leaveSettings}
    />
  )

  const rail = (
    <AppSidebar
      collapsed
      onToggle={toggleSidebar}
      onOpenSearch={() => setSearchOpen(true)}
      activeId={focusedKey}
      onOpen={openTabKey}
      onMoved={retargetTabs}
      onNewDocument={newDocument}
      onAddVault={onAddVault}
      activeApp={app}
      onOpenApp={openApp}
      onOpenFrontPage={openFrontPage}
    />
  )

  // Split tabs: the active entry's views side by side, a split's members
  // each under a header of its own; one strip, always in the title band.
  const multi = !isMobile && split !== null
  /** The views in front: the split's members, else the active tab, else
   *  the New tab's view of an empty strip. */
  const members: MemberSlot[] =
    split !== null
      ? split.views.map((key, i) => ({ key, share: split.shares[i]! }))
      : [{ key: focusedKey ?? NO_TAB, share: 1 }]

  /** One view: its header in a split, then what it shows. Focus follows a
   *  press or keyboard focus into a split's member. */
  function memberBody(key: string, visible: boolean) {
    const tab = key === NO_TAB ? null : key
    const isFocused = tab === focusedKey
    const focus = () => {
      if (visible && split !== null && tab !== null) {
        setWs((w) => focusMember(w, split.id, tab))
      }
    }
    return (
      <section
        aria-label={multi ? `View ${members.findIndex((m) => m.key === key) + 1}` : undefined}
        data-pane={key}
        data-pane-focused={(multi && isFocused) || undefined}
        onPointerDownCapture={focus}
        onFocusCapture={focus}
        // No header of its own: the view's own top row is its header, and
        // the split's pill in the strip names, closes and moves its members.
        // A hairline over the focused member says where an open lands.
        className="data-pane-focused:before:bg-ring relative flex min-h-0 min-w-0 flex-1 flex-col data-pane-focused:before:absolute data-pane-focused:before:inset-x-0 data-pane-focused:before:top-0 data-pane-focused:before:z-10 data-pane-focused:before:h-px"
      >
        <div className="flex min-h-0 min-w-0 flex-1 flex-col">
          <VaultReadyView
            key={vaultRevision}
            ready={
              remote !== null &&
              openedRemote === remote &&
              snapshotLoaded &&
              settings?.remote === remote
            }
            fallback={
              openFailure !== null ? (
                <ErrorState
                  title={`Could not open ${openFailure.remote}`}
                  message={openFailure.message}
                  onRetry={() => void retryVaultOpen()}
                />
              ) : settingsReadFailed === remote && remote !== null ? (
                <Alert variant="destructive">
                  <AlertTitle>Could not load this vault's settings</AlertTitle>
                  <AlertDescription>
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() => setSettingsReadAttempt((attempt) => attempt + 1)}
                    >
                      Retry
                    </Button>
                  </AlertDescription>
                </Alert>
              ) : (
                <Skeleton className="h-full w-full" role="status" aria-label="Loading view" />
              )
            }
          >
            <TabView
              tab={tab}
              visible={visible}
              focused={isFocused}
              settingsNavInSidebar={
                isFocused && settingsActive && !showFilesForReveal && !isMobile && sidebarOpen
              }
              onOpen={openTabKey}
              onOpenBeside={(id) =>
                setWs((w) =>
                  openInSplit(w, keyFor(id), parseTabKey(key)?.kind === 'board' ? key : undefined),
                )
              }
              reading={
                tab === null
                  ? null
                  : (entryViews(entryOf(ws, tab) ?? tab)
                      .map((member) => tabPath(member))
                      .find((path) => path !== null && path !== tab) ?? null)
              }
              onMoved={(from, to) => retargetTabs([{ from, to }])}
              onNewDocument={newDocument}
              onOpenSearch={() => setSearchOpen(true)}
            />
          </VaultReadyView>
        </div>
      </section>
    )
  }

  const retained = useRetainedSurfaces(
    isMobile ? [focusedKey ?? NO_TAB] : members.map((member) => member.key),
    memberBody,
    (key) => {
      const descriptor = parseTabKey(key)
      if (isLauncherSurfaceKey(key)) return true
      // TabView routes every markdown document to DocumentView before claims
      // or file-kind dispatch, so retain it by the same rule even while its
      // snapshot entry is absent.
      if (descriptor?.kind === 'doc' && /\.md$/i.test(descriptor.path)) {
        return true
      }
      if (descriptor?.kind === 'doc' && vaultFiles.some((file) => file.path === descriptor.path)) {
        if (isCoreTextFilePath(descriptor.path, claims)) return true
        if (claims.some((claim) => claim.retainView === true && claim.match(descriptor.path))) {
          return true
        }
      }
      if (
        descriptor?.kind === 'board' ||
        descriptor?.kind === 'settings' ||
        descriptor?.kind === 'catch-up'
      )
        return true
      return (
        descriptor?.kind === 'session' &&
        (running
          .find((plugin) => plugin.agentsMode)
          ?.agentsMode?.keepsSelectionMounted?.({
            owner: descriptor.owner,
            id: descriptor.id,
          }) ??
          false)
      )
    },
  )
  const header = (
    <TabStrip onNewTab={openNewTab} onCloseRequest={requestEntryClose} draggable={!isMobile} />
  )

  const main = (
    <div className="flex h-full min-h-0 min-w-0 flex-1 flex-col">
      {/* On desktop the header rides in the title band above both columns. */}
      {isMobile ? <div className="bg-background flex h-12 shrink-0 border-b">{header}</div> : null}
      {/* The landmark stays with the shell, so whatever fills the view
          inherits it. */}
      {/* The main area, then the running plugins' right-hand drawers (the
          agent's turn review, the Holis' dialogs), each deciding whether it
          is open, as the old shell mounted them. */}
      <div className="flex min-h-0 flex-1">
        {/* The views, then the bottom panel under all of them: one column,
            so the panel spans every split and stays put across tabs. */}
        <div className="flex min-h-0 min-w-0 flex-1 flex-col">
          <main className="flex min-h-0 min-w-0 flex-1 flex-col">
            {isMobile ? (
              retained.slot(focusedKey ?? NO_TAB)
            ) : (
              <SplitView
                entryId={ws.active}
                members={members}
                renderMember={retained.slot}
                onShareChange={resizeMember}
              />
            )}
          </main>
          {isMobile ? null : <BottomPanel onRetryOutput={retryActivity} />}
        </div>
        {running.flatMap(({ info, drawers = [] }) =>
          drawers.map((Drawer, i) => <Drawer key={`${info.id}:${i}`} />),
        )}
      </div>
      {/* The status bar: the column's foot, under the drawers too, on
          desktop only. */}
      {isMobile ? null : <StatusBar />}
    </div>
  )

  return (
    <SidebarProvider
      open={sidebarOpen}
      onOpenChange={toggleSidebar}
      className="bg-background text-foreground h-svh min-h-0 w-full"
    >
      <SidebarHostsProvider hosted={!isMobile} shown={!isMobile && sidebarOpen}>
        {retained.content}
        {isMobile ? (
          <Sheet open={mobileNavOpen} onOpenChange={setMobileNavOpen}>
            {/* The brand bar is global chrome and the header below is this
                chat's toolbar, so both stay pinned while the column scrolls. */}
            <div className="flex h-full min-h-0 w-full min-w-0 flex-col">
              <MobileHeader onOpenSearch={() => setSearchOpen(true)} onNewDocument={newDocument} />
              {main}
            </div>
            {/* No stock close button: it would sit on the sidebar's Search
                  button, and the sidebar header carries Close chats instead. */}
            <SheetContent side="left" showCloseButton={false} className="w-72">
              <SheetHeader className="sr-only">
                <SheetTitle>Chats</SheetTitle>
                <SheetDescription>Switch between your conversations.</SheetDescription>
              </SheetHeader>
              {sidebar}
            </SheetContent>
          </Sheet>
        ) : (
          <div className="flex min-h-0 w-full min-w-0 flex-1 flex-col">
            <TitleBar
              sidebarOpen={sidebarOpen}
              sidebarWidth={sidebarWidth + railWidth}
              leadRef={leadRef}
              onToggleSidebar={toggleSidebar}
            >
              {header}
            </TitleBar>
            <div className="flex min-h-0 flex-1">
              {/* The navigation rail: always there, outside the panels so their
              sizes stay the sidebar's and the view's. Its edge is drawn while
              the sidebar is open; folded, the resize handle is the edge. */}
              {navigationRail ? (
                <div
                  data-state={sidebarOpen ? 'open' : 'collapsed'}
                  className="data-[state=open]:border-e h-full w-12 shrink-0"
                >
                  <NavigationRail
                    activeId={focusedKey}
                    activeApp={app}
                    onOpen={openTabKey}
                    onOpenApp={openApp}
                    onOpenSearch={() => setSearchOpen(true)}
                    onOpenFrontPage={openFrontPage}
                  />
                </div>
              ) : null}
              <ResizablePanelGroup
                orientation="horizontal"
                animateFirst={animate}
                onLayoutChanged={onLayoutChanged}
                className="group/panels min-h-0 min-w-0 flex-1"
              >
                {/* One mounted panel that animates between rail and full width, the
                way the shadcn sidebar transitions. */}
                <ResizablePanel
                  panelRef={sidebarPanel}
                  defaultSize={defaultWidth}
                  minSize={SIDEBAR_MIN_WIDTH}
                  maxSize={SIDEBAR_MAX_WIDTH}
                  collapsible
                  collapsedSize={navigationRail ? 0 : RAIL_WIDTH}
                  groupResizeBehavior="preserve-pixel-size"
                  onResize={onPanelResize}
                  className="min-h-0"
                >
                  <div
                    ref={fadeRef}
                    data-state={sidebarOpen ? 'open' : 'collapsed'}
                    className="group/fade relative h-full overflow-hidden"
                  >
                    <div
                      ref={pinRef}
                      inert={!sidebarOpen}
                      style={{ '--sidebar-pin': `${sidebarWidth}px` } as CSSProperties}
                      className="motion-respond h-full w-(--sidebar-pin) group-data-[state=collapsed]/fade:pointer-events-none group-data-[state=collapsed]/fade:opacity-0"
                    >
                      {sidebar}
                    </div>
                    {navigationRail ? null : (
                      <div
                        inert={sidebarOpen}
                        className="pointer-events-none absolute inset-y-0 start-0 w-12 opacity-0 motion-respond group-data-[state=collapsed]/fade:pointer-events-auto group-data-[state=collapsed]/fade:opacity-100"
                      >
                        {rail}
                      </div>
                    )}
                  </div>
                </ResizablePanel>

                {/* One hairline divider: drag resizes, a still click toggles. */}
                <ResizableHandle
                  withHandle
                  data-shell-divider=""
                  title="Drag to resize. Click to collapse."
                  onPointerDown={(event) => {
                    pressX.current = event.clientX
                  }}
                  onClick={(event) => {
                    const moved = Math.abs(event.clientX - (pressX.current ?? 0))
                    if (moved > 4) return
                    toggleSidebar()
                  }}
                  variant="grip"
                />

                <ResizablePanel minSize={360} className="min-h-0">
                  {main}
                </ResizablePanel>
              </ResizablePanelGroup>
            </div>
          </div>
        )}

        <CommandMenu
          open={searchOpen}
          onOpenChange={setSearchOpen}
          onOpen={(id, beside) =>
            beside ? setWs((w) => openInSplit(w, keyFor(id))) : openTabKey(id)
          }
          onAddVault={onAddVault}
          onOpenScratchpad={openScratchpad}
        />
        <ShortcutsDialog />
        <ConfirmDialog
          open={pendingClose !== null && pendingClose.remote === remote}
          onOpenChange={(open) => {
            if (!open) setPendingClose(null)
          }}
          title={
            presentedClose?.request.kind === 'entry'
              ? 'Close split tab?'
              : 'Close tabs with splits?'
          }
          description={
            presentedClose?.request.kind === 'entry'
              ? 'This tab contains multiple views. Closing it will close every view in the split.'
              : 'This will close tab entries containing multiple views, including every view in each split.'
          }
          confirmLabel={presentedClose?.request.kind === 'entry' ? 'Close tab' : 'Close tabs'}
          confirmVariant="secondary"
          onConfirm={confirmPendingClose}
        />
        <DialogHost />
        <HostHintLayer scopeKey={`${remote}:${ws.active}:${focusedKey}`} />
      </SidebarHostsProvider>
    </SidebarProvider>
  )
}

/** The rail's width: the folded sidebar's, or the navigation rail's. */
const RAIL_WIDTH = 48

/** Admission belongs to each mounted view, not the whole vault: recovery must
 * retain dirty editors without admitting a newly selected plugin surface.
 * The selection revision resets admission even for an A→B→A transition. */
function VaultReadyView({
  ready,
  children,
  fallback,
}: {
  ready: boolean
  children: ReactNode
  fallback: ReactNode
}) {
  const [admitted, setAdmitted] = useState(ready)
  if (ready && !admitted) setAdmitted(true)
  return ready || admitted ? children : fallback
}
