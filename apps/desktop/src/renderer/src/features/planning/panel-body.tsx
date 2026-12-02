import type { ReactNode } from 'react'

import { cn } from '@/lib/cn'

/** What sits under the toolbar: the tab's scrolling content. `flush` runs
 *  it to the pane's edges, for a grid whose rows are the edge; `bottom` runs
 *  only its foot there, for a board that scrolls inside itself and keeps its
 *  room at the end of that scroll. */
export function PanelBody({
  children,
  flush = false,
}: {
  children: ReactNode
  flush?: boolean | 'bottom'
}) {
  return (
    <div
      className={cn(
        'flex min-h-0 flex-1 flex-col overflow-auto',
        flush !== true && 'gap-4 px-4 pt-4 lg:px-6',
        flush === false && 'pb-4',
      )}
    >
      {children}
    </div>
  )
}
