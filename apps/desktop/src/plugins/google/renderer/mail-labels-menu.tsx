import { TagsIcon } from 'lucide-react'
import { Button } from '@/components/ui/button'
import {
  ContextMenuCheckboxItem,
  ContextMenuItem,
  ContextMenuSub,
  ContextMenuSubContent,
  ContextMenuSubTrigger,
} from '@/components/ui/context-menu'
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { MAIL_LABELS, MAIL_LABEL_NAMES } from '../shared/mail-labels'
import type { MailLabelsControl } from './use-mail-labels'

export function MailLabelsMenu({
  control,
  threadId,
  context = false,
}: {
  control: MailLabelsControl
  threadId: string
  context?: boolean
}) {
  const state = control.get(threadId)
  const ready = state !== undefined && control.preferences !== null
  const Item = context ? ContextMenuCheckboxItem : DropdownMenuCheckboxItem
  const rows = ready ? (
    MAIL_LABELS.map((label) => {
      const present = state.labels.includes(label)
      return (
        <Item
          key={label}
          checked={present}
          disabled={!present && !control.preferences!.enabled.includes(label)}
          onSelect={(event) => event.preventDefault()}
          onCheckedChange={() => control.change(threadId, label, !present)}
        >
          {MAIL_LABEL_NAMES[label]}
        </Item>
      )
    })
  ) : context ? (
    <ContextMenuItem
      disabled={control.error === null}
      onSelect={(event) => {
        event.preventDefault()
        control.retry()
      }}
    >
      {control.error === null ? 'Loading labels…' : 'Retry loading labels'}
    </ContextMenuItem>
  ) : (
    <DropdownMenuItem
      disabled={control.error === null}
      onSelect={(event) => {
        event.preventDefault()
        control.retry()
      }}
    >
      {control.error === null ? 'Loading labels…' : 'Retry loading labels'}
    </DropdownMenuItem>
  )
  if (context)
    return (
      <ContextMenuSub>
        <ContextMenuSubTrigger>Personal labels</ContextMenuSubTrigger>
        <ContextMenuSubContent>{rows}</ContextMenuSubContent>
      </ContextMenuSub>
    )
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="ghost" size="icon-sm" aria-label="Personal labels">
          <TagsIcon aria-hidden="true" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" aria-label="Personal labels">
        {rows}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
