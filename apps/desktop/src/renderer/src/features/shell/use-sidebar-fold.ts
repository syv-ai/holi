import { useAtomValue } from 'jotai'
import { useEffect, useRef, useState } from 'react'
import type { PanelImperativeHandle } from 'react-resizable-panels'

import { readStoredSize, writeStoredSize } from '@/lib/stored-size'
import { activeVaultSettingsAtom } from '@/state/settings'
import { foldSidebarForAppsAtom } from '@/state/fold-sidebar'
import { leadWidth } from './title-bar'

/** Expanded width in pixels, its drag bounds, and the drag point below which
 *  the rail takes over. */
const SIDEBAR_WIDTH = 248
export const SIDEBAR_MIN_WIDTH = 208
export const SIDEBAR_MAX_WIDTH = 360
const RAIL_THRESHOLD = 190
/** This machine's dragged width, the way the bottom panel keeps its height. */
const WIDTH_KEY = 'holi.sidebar.width'
/** Matches the panel transition, so state lands after the motion finishes. */
const SETTLE_MS = 280

const readSidebarWidth = () =>
  readStoredSize(WIDTH_KEY, SIDEBAR_WIDTH, SIDEBAR_MIN_WIDTH, SIDEBAR_MAX_WIDTH)

/**
 * The sidebar's panel: open or folded to its rail, its width, and the
 * imperative parts of moving between them.
 *
 * The motion is driven by hand during a gesture: a React render there
 * re-renders the whole shell, and a flex transition cannot draw behind that.
 * So `toggleSidebar` and a drag set the fade, the pinned width and the title
 * band's lead on their elements directly, and React state (`sidebarOpen`,
 * `sidebarWidth`) catches up once the motion has finished.
 *
 * An app in front (`app`: Mail, Calendar) folds the files to the rail when
 * this machine's `foldSidebarForApps` is on (off by default); leaving it for
 * any other tab gives them back as they were.
 *
 * The width a person drags to is this machine's: it is saved when the drag
 * ends and is the panel's starting width on the next load.
 */
export function useSidebarFold(app: string | null) {
  const [sidebarOpen, setSidebarOpen] = useState(true)
  /** Read once: the panel takes its default size only on mount. */
  const [defaultWidth] = useState(readSidebarWidth)
  const [sidebarWidth, setSidebarWidth] = useState(defaultWidth)
  /** Armed on the first resize: any earlier and the first layout animates in. */
  const [animate, setAnimate] = useState(false)
  const sidebarPanel = useRef<PanelImperativeHandle>(null)
  const fadeRef = useRef<HTMLDivElement>(null)
  const pinRef = useRef<HTMLDivElement>(null)
  /** The title band's sidebar half, kept to the sidebar's width the same way. */
  const leadRef = useRef<HTMLDivElement>(null)
  const widthRef = useRef(defaultWidth)
  const groupExtent = useRef<number | null>(null)
  const settling = useRef(false)
  const settleTimer = useRef<number | null>(null)
  const foldForApps = useAtomValue(foldSidebarForAppsAtom)
  const settingsReady = useAtomValue(activeVaultSettingsAtom) !== null
  /** Whether the files sidebar was open when an app came forward, so leaving
   *  the app gives it back as it was. */
  const openBeforeApp = useRef(false)
  const appBefore = useRef<string | null>(null)
  /** An app was already open before matching-vault settings finished loading. */
  const waitingForAppSettings = useRef(false)

  useEffect(() => {
    return () => {
      if (settleTimer.current) window.clearTimeout(settleTimer.current)
    }
  }, [])

  /** React state catches up only after the motion has finished. */
  function settleOpen(next: boolean) {
    if (settleTimer.current) window.clearTimeout(settleTimer.current)
    settling.current = true
    settleTimer.current = window.setTimeout(() => {
      settling.current = false
      if (next && sidebarPanel.current) {
        widthRef.current = sidebarPanel.current.getSize().inPixels
      }
      setSidebarWidth(widthRef.current)
      setSidebarOpen(next)
    }, SETTLE_MS)
  }

  function togglePanel() {
    const panel = sidebarPanel.current
    if (!panel) return
    const next = panel.isCollapsed()
    fadeRef.current?.setAttribute('data-state', next ? 'open' : 'collapsed')
    // Guard first: collapse()/expand() fire onResize synchronously, and that
    // callback must not re-render the shell while the motion runs.
    settleOpen(next)
    if (next) panel.expand()
    else panel.collapse()
  }

  function toggleSidebar() {
    waitingForAppSettings.current = false
    togglePanel()
  }

  /** Open the sidebar if it is folded. */
  function showSidebar() {
    if (sidebarPanel.current?.isCollapsed()) toggleSidebar()
  }

  /** The panel's `onResize`, every frame of a drag or of the animated toggle. */
  function onPanelResize(size: { asPercentage: number; inPixels: number }) {
    if (size.asPercentage > 0) {
      groupExtent.current = (size.inPixels / size.asPercentage) * 100
    }
    // The band's divider follows the panel every frame, the animated toggle
    // included, so the two never part.
    const lead = leadRef.current
    if (lead) {
      const wide = size.inPixels > RAIL_THRESHOLD
      lead.style.setProperty('--lead-width', wide ? `${leadWidth(size.inPixels)}px` : '')
      lead.toggleAttribute('data-open', wide)
    }
    // Drags update everything else live too; the animated toggle updates
    // nothing else until it settles.
    if (!settling.current) {
      const open = size.inPixels > RAIL_THRESHOLD
      fadeRef.current?.setAttribute('data-state', open ? 'open' : 'collapsed')
      if (open && pinRef.current) {
        widthRef.current = size.inPixels
        pinRef.current.style.setProperty('--sidebar-pin', `${size.inPixels}px`)
      }
      setSidebarOpen(open)
    }
    setAnimate(true)
  }

  /** The group's `onLayoutChanged`, once a gesture ends. Only a person's drag
   *  is saved: mounting and the animated toggle report too, and would
   *  overwrite the width they chose. */
  function onLayoutChanged(_layout: unknown, meta: { isUserInteraction: boolean }) {
    if (!meta.isUserInteraction) return
    const percentage = sidebarPanel.current?.getSize().asPercentage
    if (
      percentage === undefined ||
      groupExtent.current === null ||
      percentage <= (RAIL_THRESHOLD / groupExtent.current) * 100
    ) {
      return
    }
    widthRef.current = (percentage / 100) * groupExtent.current
    writeStoredSize(WIDTH_KEY, widthRef.current)
  }

  useEffect(() => {
    const was = appBefore.current
    appBefore.current = app
    const panel = sidebarPanel.current
    if (was === null && app !== null) {
      waitingForAppSettings.current = !settingsReady
      if (settingsReady) foldOnAppEntry(panel)
    } else if (was !== null && app === null) {
      waitingForAppSettings.current = false
      if (openBeforeApp.current && panel?.isCollapsed()) togglePanel()
    } else if (app !== null && waitingForAppSettings.current && settingsReady) {
      waitingForAppSettings.current = false
      foldOnAppEntry(panel)
    }
    // A delayed initial load is reconciled once; manual toggles cancel it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [app, settingsReady, foldForApps])

  function foldOnAppEntry(panel: PanelImperativeHandle | null) {
    openBeforeApp.current = foldForApps && !!panel && !panel.isCollapsed()
    if (openBeforeApp.current) togglePanel()
  }

  return {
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
  }
}
