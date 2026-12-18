import type { ReactNode } from 'react'
import { cn } from '@/lib/cn'

export function SectionLabel({
  children,
  className,
}: {
  children: ReactNode
  className?: string
}): React.JSX.Element {
  return <div className={cn('type-eyebrow px-2 pb-1 select-none', className)}>{children}</div>
}
