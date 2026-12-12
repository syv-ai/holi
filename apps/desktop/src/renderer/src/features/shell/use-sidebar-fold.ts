import { useEffect, useRef, useState } from 'react'
import type { PanelImperativeHandle } from 'react-resizable-panels'

import { readStoredSize, writeStoredSize } from '@/lib/stored-size'
import { leadWidth } from './title-bar'

const SIDEBAR_WIDTH = 248
export const SIDEBAR_MIN_WIDTH = 208
export const SIDEBAR_MAX_WIDTH = 360
const RAIL_THRESHOLD = 190

const WIDTH_KEY = 'holi.sidebar.width'
const OPEN_KEY = 'holi.sidebar.open'

const SETTLE_MS = 280

const readSidebarWidth = () =>
  readStoredSize(WIDTH_KEY, SIDEBAR_WIDTH, SIDEBAR_MIN_WIDTH, SIDEBAR_MAX_WIDTH)

export function useSidebarFold(app: string | null, railWidth = 0) {
  const [sidebarOpen, setSidebarOpen] = useState(() => {
    try {
      return localStorage.getItem(OPEN_KEY) !== 'false'
    } catch {
      return true
    }
  })
  const [defaultWidth] = useState(readSidebarWidth)
  const [initialPanelSize] = useState(() => (sidebarOpen ? defaultWidth : railWidth > 0 ? 0 : 48))
  const restoreInitialWidth = useRef(!sidebarOpen)
  const [sidebarWidth, setSidebarWidth] = useState(defaultWidth)

  const [animate, setAnimate] = useState(false)
  const sidebarPanel = useRef<PanelImperativeHandle>(null)
  const fadeRef = useRef<HTMLDivElement>(null)
  const pinRef = useRef<HTMLDivElement>(null)

  const leadRef = useRef<HTMLDivElement>(null)
  const widthRef = useRef(defaultWidth)
  const groupExtent = useRef<number | null>(null)
  const settling = useRef(false)
  const settleTimer = useRef<number | null>(null)

  const openBeforeApp = useRef(false)
  const appBefore = useRef<string | null>(null)

  useEffect(() => {
    return () => {
      if (settleTimer.current) window.clearTimeout(settleTimer.current)
    }
  }, [])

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

  function togglePanel(savePreference = true) {
    const panel = sidebarPanel.current
    if (!panel) return
    const next = panel.isCollapsed()
    fadeRef.current?.setAttribute('data-state', next ? 'open' : 'collapsed')

    settleOpen(next)
    if (savePreference) {
      try {
        localStorage.setItem(OPEN_KEY, String(next))
      } catch {}
    }
    if (next && restoreInitialWidth.current) {
      restoreInitialWidth.current = false
      panel.resize(`${widthRef.current}px`)
    } else if (next) panel.expand()
    else panel.collapse()
  }

  function toggleSidebar() {
    togglePanel()
  }

  function showSidebar() {
    if (sidebarPanel.current?.isCollapsed()) toggleSidebar()
  }

  function onPanelResize(size: { asPercentage: number; inPixels: number }) {
    if (size.asPercentage > 0) {
      groupExtent.current = (size.inPixels / size.asPercentage) * 100
    }

    const lead = leadRef.current
    if (lead) {
      const wide = size.inPixels > RAIL_THRESHOLD
      lead.style.setProperty(
        '--lead-width',
        wide ? `${leadWidth(size.inPixels + railWidth)}px` : '',
      )
      lead.toggleAttribute('data-open', wide)
    }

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

  function onLayoutChanged(_layout: unknown, meta: { isUserInteraction: boolean }) {
    if (!meta.isUserInteraction) return
    const percentage = sidebarPanel.current?.getSize().asPercentage
    if (percentage === undefined || groupExtent.current === null) return
    const open = percentage > (RAIL_THRESHOLD / groupExtent.current) * 100
    try {
      localStorage.setItem(OPEN_KEY, String(open))
    } catch {}
    if (!open) return
    widthRef.current = (percentage / 100) * groupExtent.current
    writeStoredSize(WIDTH_KEY, widthRef.current)
  }

  useEffect(() => {
    const was = appBefore.current
    appBefore.current = app
    const panel = sidebarPanel.current
    if (was === null && app !== null) {
      openBeforeApp.current = !!panel && !panel.isCollapsed()
      if (openBeforeApp.current) togglePanel(false)
    } else if (was !== null && app === null) {
      if (openBeforeApp.current && panel?.isCollapsed()) togglePanel(false)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [app])

  return {
    sidebarOpen,
    sidebarWidth,
    defaultWidth,
    initialPanelSize,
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
