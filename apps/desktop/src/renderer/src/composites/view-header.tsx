/**
 * The top row of a view in a tab: a document, a file, a session, the apps.
 * One height everywhere (56px) and one line that never wraps, so two views
 * side by side line up. It is a size container (`view-header`): what it
 * holds answers to the pane's width, not the window's, so a split narrows
 * it the way a small window would. Its parts give way in order, the
 * breadcrumb's folders first, then labels, then secondary actions, and the
 * title truncates last (it keeps at least a short name's room).
 */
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

/** The title, on one line with an optional badge after it. Given a vault
 *  `path`, the title ends that file's breadcrumb (`VaultBreadcrumb`). One
 *  `text-sm` line centred in the 56px row, so it sits on the baseline of the
 *  sidebar's vault row beside it (12px, a 32px button, 12px). */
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
