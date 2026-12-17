import {
  ArchiveIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  ListFilterIcon,
  MoreHorizontalIcon,
  ReplyAllIcon,
  ReplyIcon,
  StarIcon,
  Trash2Icon,
} from 'lucide-react'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { Separator } from '@/components/ui/separator'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { cn, openExternal } from '@/plugin-api'
import { MailMarkerStatus } from '../mail-marker-icon'
import { isMailLabelId } from '../../shared/mail-labels'
import { MAIL_LABEL_FILTERS, isNoReply } from './data'
import { replyAllAddsRecipients } from '../compose-intent'
import { replyTarget, type MailState } from './use-mail'

export interface ThreadCommands {
  reply: (all: boolean) => void
  forward: () => void
  continueDraft: () => void
  summarize: (() => void) | null
  linkToTask: (() => void) | null
}

interface AppHeaderProps {
  mail: MailState
  commands: ThreadCommands
  singleColumn?: boolean
  onBack?: () => void
  hasStandaloneComposer?: boolean
  sendActionRef?: (element: HTMLDivElement | null) => void
}

export function AppHeader({
  mail,
  commands,
  visible,
  singleColumn = false,
  onBack,
  hasStandaloneComposer = false,
  sendActionRef,
}: AppHeaderProps & { visible: boolean }) {
  const reader = mail.reader
  const thread = reader.kind === 'ready' ? reader.thread : null
  const row = mail.openRow
  const subject = thread?.subject ?? row?.subject ?? ''
  const sender = thread === null ? undefined : replyTarget(thread, mail.sendAs)?.from.email
  const parent = thread === null ? null : replyTarget(thread, mail.sendAs)
  const canReply = sender !== undefined && !isNoReply(sender)
  const canReplyAll = canReply && parent !== null && replyAllAddsRecipients(parent, mail.sendAs)
  const openId = mail.openId
  const intent = openId === null ? undefined : mail.markerActions.get(openId)
  const starred = intent === undefined ? row?.starred === true : intent.starred
  const marker =
    openId === null
      ? null
      : intent === undefined
        ? mail.markers.get(openId)
        : intent.error
          ? { kind: 'error' as const }
          : { kind: 'ready' as const, marker: intent.marker }

  const index = mail.threads.findIndex((t) => t.id === openId)
  const previous = index > 0 ? mail.threads[index - 1] : undefined
  const next = index !== -1 && index < mail.threads.length - 1 ? mail.threads[index + 1] : undefined

  return (
    <header
      className={cn(
        'border-border flex h-(--header-height) min-w-0 shrink-0 items-center gap-1 border-b px-2 py-1.5',
        'sm:gap-1.5 sm:px-4',
      )}
    >
      {singleColumn && (openId !== null || hasStandaloneComposer) && onBack !== undefined && (
        <Tooltip>
          <TooltipTrigger asChild>
            <Button variant="ghost" size="icon-sm" aria-label="Back to mail list" onClick={onBack}>
              <ChevronLeftIcon aria-hidden="true" />
            </Button>
          </TooltipTrigger>
          {visible && <TooltipContent>Back to mail list</TooltipContent>}
        </Tooltip>
      )}
      <Tooltip>
        <TooltipTrigger asChild>
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label="Previous thread"
            disabled={previous === undefined}
            onClick={() => previous !== undefined && mail.openThread(previous)}
            className="text-muted-foreground shrink-0"
          >
            <ChevronLeftIcon aria-hidden="true" />
          </Button>
        </TooltipTrigger>
        {visible && <TooltipContent>Previous thread</TooltipContent>}
      </Tooltip>
      <Tooltip>
        <TooltipTrigger asChild>
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label="Next thread"
            disabled={next === undefined}
            onClick={() => next !== undefined && mail.openThread(next)}
            className="text-muted-foreground shrink-0"
          >
            <ChevronRightIcon aria-hidden="true" />
          </Button>
        </TooltipTrigger>
        {visible && <TooltipContent>Next thread</TooltipContent>}
      </Tooltip>

      <div className="hidden items-center sm:flex">
        <Separator orientation="vertical" className="h-5" />
      </div>

      <h3 className="type-title w-0 flex-1 truncate">{subject}</h3>
      {openId !== null && marker !== null && marker.kind !== 'ready' && (
        <MailMarkerStatus
          state={marker}
          starred={row?.starred === true}
          onRetry={() => {
            mail.markers.invalidate([openId])
            void mail.retryMarker(openId)
          }}
        />
      )}

      {}
      {openId !== null && (
        <div
          role="toolbar"
          aria-label="Thread actions"
          className="ml-auto flex shrink-0 items-center gap-0.5"
        >
          {sendActionRef !== undefined && (
            <div ref={sendActionRef} className="flex items-center gap-1" />
          )}
          {canReply && (
            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  variant="secondary"
                  size="icon-sm"
                  aria-label="Reply"
                  disabled={thread === null}
                  onClick={() => commands.reply(false)}
                  className="hidden sm:flex"
                >
                  <ReplyIcon aria-hidden="true" />
                </Button>
              </TooltipTrigger>
              {visible && <TooltipContent>Reply</TooltipContent>}
            </Tooltip>
          )}
          {canReplyAll && (
            <>
              <Tooltip>
                <TooltipTrigger asChild>
                  <Button
                    variant="secondary"
                    size="icon-sm"
                    aria-label="Reply all"
                    disabled={thread === null}
                    onClick={() => commands.reply(true)}
                    className="hidden sm:flex"
                  >
                    <ReplyAllIcon aria-hidden="true" />
                  </Button>
                </TooltipTrigger>
                {visible && <TooltipContent>Reply all</TooltipContent>}
              </Tooltip>

              <div className="me-0.5 ml-2 hidden items-center sm:flex">
                <Separator orientation="vertical" className="h-5" />
              </div>
            </>
          )}

          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                variant="ghost"
                size="icon-sm"
                aria-label={starred ? 'Unstar thread' : 'Star thread'}
                aria-pressed={starred}
                onClick={() => mail.activateMarker(openId, starred)}
              >
                {starred && marker?.kind === 'ready' ? (
                  <MailMarkerStatus state={marker} starred />
                ) : (
                  <StarIcon aria-hidden="true" className="shrink-0 text-muted-foreground" />
                )}
              </Button>
            </TooltipTrigger>
            {visible && <TooltipContent>{starred ? 'Unstar' : 'Star'}</TooltipContent>}
          </Tooltip>

          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                variant="ghost"
                size="icon-sm"
                aria-label="Archive thread"
                onClick={() => void mail.removeThreads([openId], 'archive')}
                className="text-muted-foreground shrink-0"
              >
                <ArchiveIcon aria-hidden="true" />
              </Button>
            </TooltipTrigger>
            {visible && (
              <TooltipContent>Archive: out of the inbox, kept in All Mail</TooltipContent>
            )}
          </Tooltip>

          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                variant="ghost"
                size="icon-sm"
                aria-label="Move thread to trash"
                onClick={() => void mail.removeThreads([openId], 'trash')}
                className="text-muted-foreground hover:text-destructive shrink-0"
              >
                <Trash2Icon aria-hidden="true" />
              </Button>
            </TooltipTrigger>
            {visible && <TooltipContent>Move to trash: recoverable for 30 days</TooltipContent>}
          </Tooltip>

          <div className="mx-0.5 hidden items-center sm:flex">
            <Separator orientation="vertical" className="h-5" />
          </div>

          <DropdownMenu key={`more-${visible ? 'visible' : 'hidden'}`}>
            <DropdownMenuTrigger asChild>
              <Button
                variant="ghost"
                size="icon-sm"
                aria-label="More actions"
                className="text-muted-foreground shrink-0"
              >
                <MoreHorizontalIcon aria-hidden="true" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-60">
              <DropdownMenuGroup>
                <DropdownMenuItem disabled={thread === null} onSelect={() => commands.reply(false)}>
                  Reply
                </DropdownMenuItem>
                <DropdownMenuItem disabled={thread === null} onSelect={commands.forward}>
                  Forward
                </DropdownMenuItem>
                {row?.hasDraft === true && (
                  <DropdownMenuItem onSelect={commands.continueDraft}>
                    Continue your draft
                  </DropdownMenuItem>
                )}
                <DropdownMenuItem onSelect={() => void mail.setRead(openId, false)}>
                  Mark as unread
                </DropdownMenuItem>
              </DropdownMenuGroup>

              {(commands.summarize !== null || commands.linkToTask !== null) && (
                <>
                  <DropdownMenuSeparator />
                  <DropdownMenuGroup>
                    {commands.summarize !== null && (
                      <DropdownMenuItem disabled={thread === null} onSelect={commands.summarize}>
                        Summarize with the assistant
                      </DropdownMenuItem>
                    )}
                    {commands.linkToTask !== null && (
                      <DropdownMenuItem onSelect={commands.linkToTask}>
                        Make a task linking this thread
                      </DropdownMenuItem>
                    )}
                  </DropdownMenuGroup>
                </>
              )}

              <DropdownMenuSeparator />

              <DropdownMenuGroup>
                {}
                {row?.unsubscribeUrl != null && (
                  <DropdownMenuItem onSelect={() => openExternal(row.unsubscribeUrl!)}>
                    Open the sender’s unsubscribe page
                  </DropdownMenuItem>
                )}
              </DropdownMenuGroup>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      )}
    </header>
  )
}

export function MailLabelFilter({
  mail,
  visible,
}: {
  mail: Pick<MailState, 'label' | 'setLabel'>
  visible: boolean
}) {
  const selected =
    MAIL_LABEL_FILTERS.find(({ value }) => value === mail.label)?.label ?? 'All labels'
  return (
    <DropdownMenu key={`labels-${visible ? 'visible' : 'hidden'}`}>
      <DropdownMenuTrigger asChild>
        <Button variant="ghost" size="icon-sm" aria-label={`Personal mail label: ${selected}`}>
          <ListFilterIcon aria-hidden="true" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        <DropdownMenuRadioGroup
          value={mail.label ?? 'all'}
          onValueChange={(value) => {
            if (value === 'all' || isMailLabelId(value))
              mail.setLabel(value === 'all' ? null : value)
          }}
        >
          {MAIL_LABEL_FILTERS.map(({ value, label }) => (
            <DropdownMenuRadioItem key={value ?? 'all'} value={value ?? 'all'}>
              {label}
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
