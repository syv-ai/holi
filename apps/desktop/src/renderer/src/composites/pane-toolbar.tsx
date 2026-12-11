import type { ComponentProps } from 'react'
import { cn } from '@/lib/cn'

export function PaneToolbar({ className, ...props }: ComponentProps<'div'>): React.JSX.Element {
  return (
    <div
      data-slot="pane-toolbar"
      className={cn('flex h-11 shrink-0 items-center gap-1 px-4', className)}
      {...props}
    />
  )
}
