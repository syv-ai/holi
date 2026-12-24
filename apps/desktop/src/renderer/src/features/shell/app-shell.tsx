import { advanceNavigationEpochAtom } from '@/state/navigation'
// Adapted from ReUI's app-shell-21 block (`npx shadcn@latest view @reui/app-shell-21` shows the published source).
import { SCRATCHPAD_PATH, VAULT_SETTING_DEFAULTS } from '@holi/shared'
import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from 'react'
import { useAtom, useAtomValue, useSetAtom, useStore } from 'jotai'
import { toast } from '@/lib/toast'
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
import { ShareConfirm } from './share-confirm'
import { ConfirmDialog } from '@/composites/confirm-dialog'
import {
  closesSplit,
  saveEntryClose,
  type EntryCloseIntent,
  type EntryCloseRequest,
} from '@/state/shell-close'

import {
  activeSplit,
  entryIds,
  entryOf,
  entryViews,
  focusedView,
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

import { BottomPanel } from '@/features/bottom-panel/bottom-panel'
import { StatusBar } from '@/features/status-bar/status-bar'
import { AppSidebar } from '@/features/sidebar/app-sidebar'
import { NavigationRail } from '@/features/sidebar/navigation-rail'
import { useSidebarApps } from '@/features/sidebar/sidebar-apps'
import { SidebarHostsProvider } from '@/features/sidebar/sidebar-hosts'
import { FILES, SETTINGS, sidebarFront } from '@/features/sidebar/sidebar-front'
import { useNewDocument } from '@/features/sidebar/use-files'
import { DialogHost } from './dialog-host'
import { NewAppDialog } from '@/features/apps/new-app-dialog'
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

const NO_TAB = 'holi:none'

export function AppShell({ onAddVault }: { onAddVault: () => void }) {
  const isMobile = useIsMobile()

  const [ws, setWs] = useAtom(shellWorkspaceAtom)
  const remote = useAtomValue(activeRemoteAtom)
  const vaultRevision = useAtomValue(activeRemoteRevisionValueAtom)
  const snapshotLoaded = useAtomValue(snapshotLoadedAtom)
  const revealRequest = useAtomValue(revealInFilesRequestAtom)
  const navigationKey = useAtomValue(vaultNavigationKeyAtom)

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

  const keyFor = (id: string): string =>
    parseTabKey(id)?.kind === 'doc' || id.endsWith('.app')
      ? tabKey(store.get(shellTabForPathAtom)(id))
      : id

  const split = ws.destination === null ? activeSplit(ws) : null

  const focusedKey = focusedView(ws)
  const activeTab = focusedKey === null ? null : parseTabKey(focusedKey)
  const [mobileNavOpen, setMobileNavOpen] = useState(false)
  const [searchOpen, setSearchOpen] = useState(false)

  const pressX = useRef<number | null>(null)
  const apps = useSidebarApps()

  const app = activeTab?.kind === 'app' ? activeTab.id : null

  const [filesFor, setFilesFor] = useState<string | null>(null)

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

  const setSection = useSetAtom(appModeAtom)
  const running = useAtomValue(runningPluginsAtom)
  const hasAgents = running.some((plugin) => plugin.agentsMode !== undefined)
  const newAgentSession = useSetAtom(newAgentSessionAtom)
  useSettingsHotkey()
  useSessionTabs(focusedKey)

  const splitId = split?.id ?? null
  const memberCount = split?.views.length ?? 1
  const seeded = useRef(new Set<string>())
  const seenVaults = useRef(new Set<string | null>())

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

    if (placedByDrop(splitId, memberCount)) return
    if (stored !== null) setWs((w) => setShares(w, splitId, stored))
  }, [splitId, memberCount, remote, setWs])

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

  function leaveSettings() {
    setMobileNavOpen(false)
    backFromSettings()
  }

  function openNewTab() {
    if (isAgentTab(activeTab) && hasAgents) {
      if (newAgentSession()) return
      setWs((w) => openTabIn(w, AGENTS_HOME_KEY))
      return
    }
    setWs(openNewTabIn)
  }

  function closeTab(key: string) {
    if (ws.destination !== null) {
      setWs((w) => ({ ...w, destination: null }))
      return
    }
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
        const available = owner.remote === store.get(activeRemoteAtom)
        const path = available ? owner.path : null
        const destination = owner.tab ?? path
        toast.error(
          path ? `Could not close ${path}. Your changes are still open.` : 'Could not close tabs.',
          {
            description: `${current.message} Resolve the save issue in the editor before closing.`,
            ...(available && destination !== null
              ? {
                  id: `close:${destination}`,
                  action: {
                    label: owner.tab === undefined ? 'Open file' : 'Open Mail',
                    onClick: () => {
                      if (store.get(activeRemoteAtom) === owner.remote) openTabKey(destination)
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

  function openTabKey(id: string) {
    setFilesFor(null)
    store.set(advanceNavigationEpochAtom)
    const key = keyFor(id)

    if (parseTabKey(id)?.kind === 'doc' || id.endsWith('.app')) {
      setSection('documents')
    }

    const beside = openingBeside()
    setWs((w) => (beside ? openInSplit(w, key) : openTabIn(w, key)))
    setMobileNavOpen(false)
  }

  const openFrontPage = useFrontPage({
    open: (key, beside) => (beside ? setWs((w) => openInSplit(w, keyFor(key))) : openTabKey(key)),
    openNewTab: (beside) => setWs(beside ? splitActive : openNewTabIn),
  })

  function retargetTabs(moves: Move[]) {
    setWs((w) => retargetTabsIn(w, moves, folders))
  }

  function resizeMember(key: string, share: number) {
    setWs((w) => {
      const s = w.destination === null ? activeSplit(w) : null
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

  function showFiles() {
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

  const retryActivity = useActivityLog()
  usePanelTerminals()

  useDocChangeMarks()
  useClaudeFirstRun(openTabKey)
  const pendingSplitFocus = useRef<{ remote: string | null; key: string | null } | null>(null)
  useLayoutEffect(() => {
    const requested = pendingSplitFocus.current
    pendingSplitFocus.current = null
    if (
      !requested ||
      store.get(activeRemoteAtom) !== requested.remote ||
      focusedView(ws) !== requested.key ||
      focusedView(store.get(shellWorkspaceAtom)) !== requested.key
    )
      return
    const pane = document.querySelector<HTMLElement>('[data-pane-focused]')
    if (pane?.getAttribute('data-pane') !== requested.key) return
    const target =
      pane.querySelector<HTMLElement>('.cm-content, .tiptap, .xterm-helper-textarea') ??
      pane.querySelector<HTMLElement>(
        'input:not([disabled]), textarea:not([disabled]), button:not([disabled]), [tabindex="0"], iframe',
      ) ??
      pane
    target.focus({ preventScroll: true })
    if (!pane.contains(document.activeElement)) pane.focus({ preventScroll: true })
  }, [ws, store])

  function stepSplitMember(step: number) {
    const next = stepMember(store.get(shellWorkspaceAtom), step)
    pendingSplitFocus.current = { remote, key: focusedView(next) }
    setWs(next)
  }

  useShellShortcuts({
    tabIds: entryIds(ws),
    activeTabId: focusedKey,
    newTab: openNewTab,
    separate: split === null ? undefined : () => setWs((w) => separate(w, split.id)),
    stepMember: split === null ? undefined : stepSplitMember,
    app,
    apps,
    open: openTabKey,
    selectTab: (id) => setWs((w) => selectEntry(w, id)),
    closeTab,
    closeAllTabs: () => requestEntryClose({ kind: 'all' }),
    reopenTab: () => setWs(reopenClosed),
    splitRight: () => {
      if (ws.destination === null) setWs(splitActive)
    },
    newDocument,
    openScratchpad,
    toggleFiles: toggleSidebar,
    showFiles,
    openApp,
    openFrontPage: () => openFrontPage(false),
    setSearchOpen,
  })

  const settingsActive = activeTab?.kind === 'settings'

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

  const multi = !isMobile && split !== null

  const members: MemberSlot[] =
    split !== null
      ? split.views.map((key, i) => ({ key, share: split.shares[i]! }))
      : [{ key: focusedKey ?? NO_TAB, share: 1 }]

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
        tabIndex={-1}
        data-pane-focused={(multi && isFocused) || undefined}
        onPointerDownCapture={focus}
        onFocusCapture={focus}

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
              focused={visible && isFocused}
              settingsNavInSidebar={
                isFocused && settingsActive && front.id === SETTINGS && !isMobile && sidebarOpen
              }
              onOpen={openTabKey}
              onOpenBeside={(id) => setWs((w) => openInSplit(w, keyFor(id)))}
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
      {}
      {isMobile ? <div className="bg-background flex h-12 shrink-0 border-b">{header}</div> : null}
      {}
      {}
      <div className="flex min-h-0 flex-1">
        {}
        <div className="flex min-h-0 min-w-0 flex-1 flex-col">
          <main className="flex min-h-0 min-w-0 flex-1 flex-col">
            {isMobile ? (
              retained.slot(focusedKey ?? NO_TAB)
            ) : (
              <SplitView
                entryId={ws.destination ?? ws.active}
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
      {}
      {isMobile ? null : <StatusBar />}
    </div>
  )

  return (
    <SidebarProvider
      open={sidebarOpen}
      onOpenChange={toggleSidebar}
      className="bg-background text-foreground h-svh min-h-0 w-full"
    >
      <SidebarHostsProvider hosted={!isMobile} shown={!isMobile && sidebarOpen} front={front.id}>
        {retained.content}
        {isMobile ? (
          <Sheet open={mobileNavOpen} onOpenChange={setMobileNavOpen}>
            {}
            <div className="flex h-full min-h-0 w-full min-w-0 flex-col">
              <MobileHeader onOpenSearch={() => setSearchOpen(true)} onNewDocument={newDocument} />
              {main}
            </div>
            {}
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
              {}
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
                {}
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

                {}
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
        <ShareConfirm />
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
        <NewAppDialog />
        <HostHintLayer scopeKey={`${remote}:${ws.active}:${focusedKey}`} />
      </SidebarHostsProvider>
    </SidebarProvider>
  )
}

const RAIL_WIDTH = 48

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
