import { useRef, useState, type ReactNode } from 'react'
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
}: {
  list: ReactNode
  children: ReactNode
  singleColumn?: boolean
  showingReader?: boolean
}) {
  const [defaultWidth] = useState(() =>
    readStoredSize(WIDTH_KEY, LIST_WIDTH, LIST_MIN_WIDTH, LIST_MAX_WIDTH),
  )
  const panel = useRef<PanelImperativeHandle>(null)
  const width = useRef(defaultWidth)
  const pressX = useRef<number | null>(null)
  const [folded, setFolded] = useState(false)

  const toggle = () => {
    const current = panel.current
    if (current === null) return
    if (current.isCollapsed()) current.expand()
    else current.collapse()
  }

  return (
    <ResizablePanelGroup
      orientation="horizontal"
      // Only a person's drag is saved: mounting and the fold report too.
      onLayoutChanged={(_layout, meta) => {
        if (meta.isUserInteraction) writeStoredSize(WIDTH_KEY, width.current)
      }}
      className={cn('min-h-0 flex-1', singleColumn && 'relative overflow-hidden')}
    >
      <ResizablePanel
        panelRef={panel}
        defaultSize={defaultWidth}
        minSize={LIST_MIN_WIDTH}
        maxSize={LIST_MAX_WIDTH}
        collapsible
        collapsedSize={0}
        groupResizeBehavior="preserve-pixel-size"
        onResize={(size) => {
          if (size.inPixels > 0) width.current = size.inPixels
          setFolded(panel.current?.isCollapsed() ?? false)
        }}
        className={cn(
          'min-h-0',
          singleColumn && 'absolute inset-0 z-0 !w-full !max-w-full !basis-full',
        )}
      >
        <div
          inert={folded || (singleColumn && showingReader)}
          hidden={singleColumn && showingReader}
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
        className={cn(
          'min-h-0',
          singleColumn && 'absolute inset-0 z-10 !w-full !max-w-full !basis-full',
        )}
      >
        <div
          hidden={singleColumn && !showingReader}
          inert={singleColumn && !showingReader}
          className="flex h-full min-h-0 min-w-0 flex-col"
        >
          {children}
        </div>
      </ResizablePanel>
    </ResizablePanelGroup>
  )
}
