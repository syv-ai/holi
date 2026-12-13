import { useEffect, useState } from 'react'
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger,
} from '@/components/ui/context-menu'

import { MailLabelsMenu } from './mail-labels-menu'
import type { MailLabelsControl } from './use-mail-labels'

export interface ThreadActions {
  setRead: (id: string, read: boolean) => void
  toggleStar: (id: string, starred: boolean) => void
  archive: (id: string) => void
  trash: (id: string) => void
  linkToTask: (thread: { subject: string; webUrl: string }) => void
  canLinkToTask: boolean
  openExternal: (url: string) => void
}

export interface MenuThread {
  id: string
  subject: string
  webUrl: string
  unread: boolean
  starred: boolean
  unsubscribeUrl: string | null
}

export function ThreadMenu({
  thread,
  actions,
  onOpen,
  children,
  visible = true,
  labels,
}: {
  thread: MenuThread
  actions: ThreadActions
  onOpen: () => void
  children: React.ReactNode
  visible?: boolean
  labels?: MailLabelsControl
}): React.JSX.Element {
  const [open, setOpen] = useState(false)
  useEffect(() => {
    if (!visible) setOpen(false)
  }, [visible])
  return (
    <ContextMenu open={open} onOpenChange={setOpen}>
      {}
      <ContextMenuTrigger asChild>
        <div>{children}</div>
      </ContextMenuTrigger>
      <ContextMenuContent>
        <ContextMenuItem onSelect={onOpen}>Open</ContextMenuItem>

        {}
        <ContextMenuItem onSelect={() => actions.setRead(thread.id, thread.unread)}>
          {thread.unread ? 'Mark read' : 'Mark unread'}
        </ContextMenuItem>
        <ContextMenuItem onSelect={() => actions.toggleStar(thread.id, thread.starred)}>
          {thread.starred ? 'Unstar' : 'Star'}
        </ContextMenuItem>

        {labels !== undefined && <MailLabelsMenu control={labels} threadId={thread.id} context />}

        <ContextMenuSeparator />

        <ContextMenuItem onSelect={() => actions.archive(thread.id)}>Archive</ContextMenuItem>
        {}
        <ContextMenuItem variant="destructive" onSelect={() => actions.trash(thread.id)}>
          Move to trash
        </ContextMenuItem>

        <ContextMenuSeparator />

        {actions.canLinkToTask && (
          <ContextMenuItem onSelect={() => actions.linkToTask(thread)}>
            Link to task
          </ContextMenuItem>
        )}
        <ContextMenuItem onSelect={() => actions.openExternal(thread.webUrl)}>
          Open in Gmail
        </ContextMenuItem>
        {}
        {thread.unsubscribeUrl !== null && (
          <ContextMenuItem onSelect={() => actions.openExternal(thread.unsubscribeUrl!)}>
            Unsubscribe
          </ContextMenuItem>
        )}
      </ContextMenuContent>
    </ContextMenu>
  )
}
