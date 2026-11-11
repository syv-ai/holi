import { useAtomValue } from 'jotai'
import { useEffect, useRef, useState } from 'react'
import type { PanelImperativeHandle } from 'react-resizable-panels'

import { foldSidebarForAppsAtom } from '@/state/fold-sidebar'
/** The panel's width in pixels when out, and the drag point below which it
 *  is folded. */
export const SIDEBAR_WIDTH = 248
const FOLD_THRESHOLD = 142
/** Matches the panel transition, so state lands after the motion finishes. */
const SETTLE_MS = 280

/**
 * The sidebar's panel: out or folded away, its width, and the imperative
 * parts of moving between them.
 *
 * The motion is driven by hand during a gesture: a React render there
 * re-renders the whole shell, and a flex transition cannot draw behind that.
 * So `toggleSidebar` and a drag set the fade and the pinned width on their
 * elements directly, and React state (`sidebarOpen`, `sidebarWidth`) catches
 * up once the motion has finished.
 *
 * An app in front that is its view alone (`app`: the board, Mail, a vault
 * app) folds the panel, unless this machine's `foldSidebarForApps` is off;
 * leaving it for an app that keeps a list there gives it back as it was.
 */
export function useSidebarFold(app: string | null) {
  const [sidebarOpen, setSidebarOpen] = useState(true)
  const [sidebarWidth, setSidebarWidth] = useState(SIDEBAR_WIDTH)
  /** Armed on the first resize: any earlier and the first layout animates in. */
  const [animate, setAnimate] = useState(false)
  const sidebarPanel = useRef<PanelImperativeHandle>(null)
  const fadeRef = useRef<HTMLDivElement>(null)
  const pinRef = useRef<HTMLDivElement>(null)
  /** The folded sidebar's tab, which shows as the panel goes. */
  const tabRef = useRef<HTMLDivElement>(null)
  const widthRef = useRef(SIDEBAR_WIDTH)
  const settling = useRef(false)
  const settleTimer = useRef<number | null>(null)
  const foldForApps = useAtomValue(foldSidebarForAppsAtom)
  /** Whether the files sidebar was open when an app came forward, so leaving
   *  the app gives it back as it was. */
  const openBeforeApp = useRef(false)
  const appBefore = useRef<string | null>(null)

  useEffect(() => {
    return () => {
      if (settleTimer.current) window.clearTimeout(settleTimer.current)
    }
  }, [])

  /** The panel's fade and the folded tab follow a gesture at once, ahead of
   *  React. */
  function stamp(open: boolean) {
    for (const element of [fadeRef.current, tabRef.current]) {
      element?.setAttribute('data-state', open ? 'open' : 'collapsed')
    }
  }

  /** React state catches up only after the motion has finished. */
  function settleOpen(next: boolean) {
    if (settleTimer.current) window.clearTimeout(settleTimer.current)
    settling.current = true
    settleTimer.current = window.setTimeout(() => {
      settling.current = false
      setSidebarWidth(widthRef.current)
      setSidebarOpen(next)
    }, SETTLE_MS)
  }

  function toggleSidebar() {
    const panel = sidebarPanel.current
    if (!panel) return
    const next = panel.isCollapsed()
    stamp(next)
    // Guard first: collapse()/expand() fire onResize synchronously, and that
    // callback must not re-render the shell while the motion runs.
    settleOpen(next)
    if (next) panel.expand()
    else panel.collapse()
  }

  /** Open the sidebar if it is folded. */
  function showSidebar() {
    if (sidebarPanel.current?.isCollapsed()) toggleSidebar()
  }

  /** The panel's `onResize`, every frame of a drag or of the animated toggle. */
  function onPanelResize(size: { inPixels: number }) {
    // A drag updates everything live; the animated toggle updates nothing
    // until it settles.
    if (!settling.current) {
      const open = size.inPixels > FOLD_THRESHOLD
      stamp(open)
      if (open && pinRef.current) {
        widthRef.current = size.inPixels
        pinRef.current.style.setProperty('--sidebar-pin', `${size.inPixels}px`)
      }
      setSidebarOpen(open)
    }
    setAnimate(true)
  }

  useEffect(() => {
    const was = appBefore.current
    appBefore.current = app
    const panel = sidebarPanel.current
    if (was === null && app !== null) {
      openBeforeApp.current = foldForApps && !!panel && !panel.isCollapsed()
      if (openBeforeApp.current) toggleSidebar()
    } else if (was !== null && app === null) {
      if (openBeforeApp.current && panel?.isCollapsed()) toggleSidebar()
    }
    // Only the app changing folds; the toggle reads the latest state.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [app])

  return {
    sidebarOpen,
    sidebarWidth,
    animate,
    sidebarPanel,
    fadeRef,
    pinRef,
    tabRef,
    toggleSidebar,
    showSidebar,
    onPanelResize,
  }
}
