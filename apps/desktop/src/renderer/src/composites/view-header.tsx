import type { ReactNode, Ref } from 'react'

import { cn } from '@/lib/cn'

import { VaultBreadcrumb } from './vault-breadcrumb'

export function ViewHeader({
  ref,
  className,
  children,
}: {
  ref?: Ref<HTMLElement>
  className?: string
  children: ReactNode
}) {
  return (
    <header
      ref={ref}
      className={cn(
        '@container/view-header flex h-14 shrink-0 items-center gap-3 border-b px-4 @2xl/view-header:px-6',
        className,
      )}
    >
      {children}
    </header>
  )
}

export function ViewHeaderTitle({
  title,
  badge,
  path,
}: {
  title: ReactNode
  badge?: ReactNode
  path?: string
}) {
  return (
    <div className="flex min-w-20 flex-1 items-center gap-2">
      {path === undefined ? (
        <h1 className="type-body truncate font-medium">{title}</h1>
      ) : (
        <VaultBreadcrumb path={path} current={title} />
      )}
      {badge}
    </div>
  )
}
