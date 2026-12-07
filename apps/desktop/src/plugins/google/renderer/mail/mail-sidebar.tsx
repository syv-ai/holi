import { useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import type { PanelImperativeHandle } from 'react-resizable-panels'
import { ResizableHandle, ResizablePanel, ResizablePanelGroup } from '@/components/ui/resizable'
import { cn, readStoredSize, writeStoredSize } from '@/plugin-api'

/** The list column's width in pixels, and how far a drag may take it. */
const LIST_WIDTH = 440
const LIST_MIN_WIDTH = 320
const LIST_MAX_WIDTH = 640
/** The reader keeps at least this much beside it. */
const READER_MIN_WIDTH = 360
/** This machine's dragged width, as the app sidebar keeps its own. */
const WIDTH_KEY = 'holi.mail.list-width'
/** A press that moves less than this is a click on the divider, not a drag. */
const CLICK_SLOP = 4

/**
 * The mail list column beside the reader, split the way the app's own sidebar
 * is: the same resizable panel and divider. Dragging the divider resizes the
 * list and this machine remembers the width; a still click on it folds the
 * list away and brings it back. No fill of its own, so the window's surface
 * shows through.
 */
export function MailColumns({
  list,
  children,
  singleColumn = false,
  showingReader = false,
  visible = true,
}: {
  list: ReactNode
  children: ReactNode
  singleColumn?: boolean
  showingReader?: boolean
  visible?: boolean
}) {
  const [defaultWidth] = useState(() =>
    readStoredSize(WIDTH_KEY, LIST_WIDTH, LIST_MIN_WIDTH, LIST_MAX_WIDTH),
  )
  const panel = useRef<PanelImperativeHandle>(null)
  const width = useRef(defaultWidth)
  const pressX = useRef<number | null>(null)
  const [folded, setFolded] = useState(false)
  const element = useRef<HTMLDivElement>(null)
  const previous = useRef({ singleColumn, showingReader })
  const selectedRow = useRef<HTMLElement | null>(null)
  useLayoutEffect(() => {
    const root = element.current
    if (showingReader)
      selectedRow.current =
        root?.querySelector<HTMLElement>('[role="listitem"][aria-current="true"]') ?? null
    const changed =
      previous.current.singleColumn !== singleColumn ||
      previous.current.showingReader !== showingReader
    previous.current = { singleColumn, showingReader }
    if (!changed || !visible || !singleColumn) return
    const target = showingReader
      ? root?.querySelector<HTMLElement>('[data-mail-pane="reader"] header button')
      : selectedRow.current !== null && root?.contains(selectedRow.current)
        ? selectedRow.current
        : root?.querySelector<HTMLElement>(
            '[data-mail-pane="list"] [role="listitem"], [data-mail-pane="list"] button',
          )
    target?.focus({ preventScroll: true })
  })

  const toggle = () => {
    const current = panel.current
    if (current === null) return
    if (current.isCollapsed()) current.expand()
    else current.collapse()
  }

  return (
    <ResizablePanelGroup
      orientation="horizontal"
      elementRef={element}
      disabled={singleColumn}
      // Only a person's drag is saved: mounting and the fold report too.
      onLayoutChanged={(_layout, meta) => {
        if (meta.isUserInteraction) writeStoredSize(WIDTH_KEY, width.current)
      }}
      className={cn(
        'min-h-0 flex-1',
        singleColumn &&
          'relative [&>[data-panel]]:absolute [&>[data-panel]]:inset-0 [&>[data-panel]]:w-full',
        singleColumn &&
          (showingReader
            ? '[&>[data-mail-pane=list]]:hidden!'
            : '[&>[data-mail-pane=reader]]:hidden!'),
      )}
    >
      <ResizablePanel
        panelRef={panel}
        data-mail-pane="list"
        hidden={singleColumn && showingReader}
        inert={singleColumn && showingReader}
        defaultSize={defaultWidth}
        minSize={LIST_MIN_WIDTH}
        maxSize={LIST_MAX_WIDTH}
        collapsible
        collapsedSize={0}
        groupResizeBehavior="preserve-pixel-size"
        onResize={(size) => {
          if (!singleColumn && size.inPixels > 0) width.current = size.inPixels
          setFolded(panel.current?.isCollapsed() ?? false)
        }}
        className="min-h-0"
      >
        <div
          inert={!singleColumn && folded}
          className="text-sidebar-foreground flex h-full min-h-0 flex-col overflow-hidden"
        >
          {list}
        </div>
      </ResizablePanel>

      <ResizableHandle
        className={cn(singleColumn && 'hidden')}
        withHandle
        variant="grip"
        aria-label={folded ? 'Show the mail list' : 'Resize the mail list'}
        onPointerDown={(event) => {
          pressX.current = event.clientX
        }}
        onClick={(event) => {
          if (Math.abs(event.clientX - (pressX.current ?? event.clientX)) > CLICK_SLOP) return
          toggle()
        }}
      />

      <ResizablePanel
        minSize={READER_MIN_WIDTH}
        data-mail-pane="reader"
        hidden={singleColumn && !showingReader}
        inert={singleColumn && !showingReader}
        className="min-h-0"
      >
        <div className="flex h-full min-h-0 min-w-0 flex-col">{children}</div>
      </ResizablePanel>
    </ResizablePanelGroup>
  )
}
