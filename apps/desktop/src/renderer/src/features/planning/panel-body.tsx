import type { ReactNode } from 'react'

import { cn } from '@/lib/cn'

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
