import {
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
  type Ref,
} from 'react'
import {
  CalendarDaysIcon,
  ChevronDownIcon,
  ClockIcon,
  EllipsisIcon,
  FilePenIcon,
  InboxIcon,
  Columns2Icon,
  PanelTopIcon,
  MailXIcon,
  RefreshCwIcon,
  ReplyIcon,
  SearchIcon,
  SquarePenIcon,
  SquarePlusIcon,
  StarIcon,
  XIcon,
} from 'lucide-react'
import { useAtomValue } from 'jotai'
import { toast } from 'sonner'
import { selectedGoogleAccountIdAtom } from '../account'
import { useMailLabels } from '../use-mail-labels'
import { MAIL_LABEL_NAMES, type MailLabelState } from '../../shared/mail-labels'
import { MailLabelIndicators } from './mail-label-indicators'
import { Badge } from '@/components/ui/badge'
import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from '@/components/ui/empty'
import {
  InputGroup,
  InputGroupAddon,
  InputGroupButton,
  InputGroupTextarea,
} from '@/components/ui/input-group'
import { ScrollArea } from '@/components/ui/scroll-area'
import { Skeleton } from '@/components/ui/skeleton'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { cn } from '@/plugin-api'
import { ThreadMenu, type ThreadActions } from '../thread-menu'
import { useErrorToast } from '../use-error-toast'
import { CatchUpButton, type CatchUpControl } from './catch-up-button'
import { listStamp } from '../mail-stamp'
import { useTimeFormat } from '../calendar/calendar-settings'
import type { TimeFormat } from '../calendar/calendar-format'
import { explainWriteFailure } from '../google-errors'
import {
  MAY_HAVE_GONE_BODY,
  MAY_HAVE_GONE_TITLE,
  holdCopy,
  mayHaveGone,
  scheduledStatus,
  sendTime,
} from '../scheduled-send-copy'
import { SendLaterDialog } from '../send-later-dialog'
import { ConfirmDialog } from '@/composites/confirm-dialog'
import type { ScheduledSend, ScheduledSendOutcome } from '../../shared/scheduled-send'
import { MailMarkerStatus } from '../mail-marker-icon'
import type { MailMarkerStatus as MarkerState } from '../use-mail-markers'
import { MAILBOXES, initialsOf, type MailFolder } from './data'
import { MailLabelFilter } from './mail-header'
import { senderIconUrl } from './sender-icon'
import type { DraftSummary, MailState, ThreadSummary } from './use-mail'
import { useMailListViewport } from './use-mail-list-viewport'

type MailView = 'inbox' | 'sent' | 'drafts' | 'scheduled' | 'unread' | 'starred'

const MAIL_VIEWS: { id: MailView; label: string; folder: MailFolder; unread: boolean }[] = [
  { id: 'inbox', label: 'Inbox', folder: 'inbox', unread: false },
  { id: 'sent', label: 'Sent', folder: 'sent', unread: false },
  { id: 'drafts', label: 'Drafts', folder: 'drafts', unread: false },
  { id: 'scheduled', label: 'Scheduled', folder: 'scheduled', unread: false },
  { id: 'unread', label: 'Unread', folder: 'inbox', unread: true },
  { id: 'starred', label: 'Starred', folder: 'starred', unread: false },
]

function MailRow({
  id,
  isSelected,
  onClick,
  children,
  measureRef,
}: {
  id: string
  isSelected: boolean
  onClick: () => void
  children: ReactNode
  measureRef?: Ref<HTMLDivElement>
}) {
  return (
    <div
      id={id}
      ref={measureRef}
      role="listitem"
      data-host-hint
      aria-current={isSelected ? 'true' : undefined}
      tabIndex={0}
      onClick={onClick}
      onKeyDown={(e) => {
        if (
          e.target !== e.currentTarget &&
          e.target instanceof HTMLElement &&
          e.target.closest(
            'button, a, input, select, textarea, [role="button"], [role="checkbox"], [tabindex="0"]',
          )
        )
          return
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault()
          onClick()
        }
      }}
      className={cn(
        'relative flex h-28 cursor-pointer items-start gap-1.5 md:gap-2.5',
        'border-border/40 border-b px-1.5 py-2 md:px-3 md:py-3',
        'focus-visible:ring-ring motion-respond focus-visible:ring-1 focus-visible:outline-none focus-visible:ring-inset',
        isSelected
          ? 'bg-accent/60 dark:bg-accent/20'
          : 'hover:bg-accent/60 dark:hover:bg-accent/20',
      )}
    >
      {children}
    </div>
  )
}

function SenderAvatar({ name, email }: { name: string; email: string }) {
  const icon = senderIconUrl(email)
  return (
    <Avatar size="sm" className="mt-0.5 shrink-0">
      {icon !== null && (
        <AvatarImage
          src={icon}
          alt=""
          referrerPolicy="no-referrer"
          className="bg-muted object-contain"
        />
      )}
      <AvatarFallback className="text-xs font-semibold">{initialsOf(name, email)}</AvatarFallback>
    </Avatar>
  )
}

function MailItem({
  thread,
  isSelected,
  onClick,
  marker,
  labels,
  visible,
  onRetryMarker,
  onPrimaryMarker,
  measureRef,
}: {
  thread: ThreadSummary
  isSelected: boolean
  onClick: () => void
  marker: MarkerState
  labels: MailLabelState | undefined
  visible: boolean
  onRetryMarker: () => void
  onPrimaryMarker: () => void
  measureRef?: Ref<HTMLDivElement>
}) {
  return (
    <MailRow id={thread.id} isSelected={isSelected} onClick={onClick} measureRef={measureRef}>
      {}
      <div className="flex w-2 shrink-0 justify-center pt-3 md:pt-3.5">
        {thread.unread && (
          <span
            className="bg-primary size-1.5 shrink-0 rounded-full"
            role="img"
            aria-label="Unread"
          />
        )}
      </div>

      {}
      <SenderAvatar name={thread.from.name} email={thread.from.email} />

      {}
      <div className="flex min-w-0 flex-1 flex-col">
        {}
        <div className="mb-1 flex items-center justify-between gap-1">
          <div className="flex min-w-0 items-center gap-1">
            <span
              className={cn(
                'truncate text-sm leading-tight',
                thread.unread ? 'text-foreground font-semibold' : 'text-foreground font-medium',
              )}
            >
              {thread.from.name}
            </span>
            {thread.messageCount > 1 && (
              <span className="type-caption shrink-0 tabular-nums">{thread.messageCount}</span>
            )}
          </div>

          {}
          <div className="flex shrink-0 items-center gap-1">
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              aria-label={thread.starred ? 'Unstar thread' : 'Star thread'}
              aria-pressed={thread.starred}
              onClick={(event) => {
                event.stopPropagation()
                onPrimaryMarker()
              }}
              onKeyDown={(event) => event.stopPropagation()}
            >
              {thread.starred && marker.kind === 'ready' ? (
                <MailMarkerStatus state={marker} starred />
              ) : (
                <StarIcon aria-hidden="true" />
              )}
            </Button>
            {marker.kind === 'error' && (
              <MailMarkerStatus state={marker} starred={thread.starred} onRetry={onRetryMarker} />
            )}
            {thread.hasDraft && (
              <FilePenIcon
                className="text-muted-foreground size-3"
                role="img"
                aria-label="Unsent draft"
              />
            )}
            {thread.answered && (
              <ReplyIcon
                className="text-muted-foreground size-3"
                role="img"
                aria-label="You replied"
              />
            )}
            <span className="flex size-3 shrink-0 items-center justify-center">
              {thread.hasInvite && (
                <CalendarDaysIcon
                  className="text-info size-3"
                  role="img"
                  aria-label="Meeting invite"
                />
              )}
            </span>
            <span
              className={cn(
                'text-xs whitespace-nowrap tabular-nums',
                thread.unread ? 'text-foreground font-medium' : 'text-muted-foreground',
              )}
            >
              {listStamp(thread.previewDate ?? thread.date)}
            </span>
          </div>
        </div>

        {}
        <div className="mb-1 grid">
          <p
            className={cn(
              'min-w-0 truncate text-xs leading-tight',
              thread.unread ? 'text-foreground font-medium' : 'text-foreground',
            )}
          >
            {thread.subject}
          </p>
        </div>

        {}
        <div className="flex min-h-5 min-w-0 items-center gap-2">
          <p className="type-caption min-w-0 flex-1 truncate leading-snug">{thread.snippet}</p>
          <MailLabelIndicators labels={labels?.labels ?? []} visible={visible} />
        </div>
      </div>
    </MailRow>
  )
}

function recipients(draft: DraftSummary): string {
  if (draft.to.length === 0) return '(no recipient)'
  return draft.to.map((address) => (address.name === '' ? address.email : address.name)).join(', ')
}

function DraftItem({
  draft,
  scheduled,
  onClick,
}: {
  draft: DraftSummary
  scheduled: ScheduledSend | undefined
  onClick: () => void
}) {
  const first = draft.to[0]
  return (
    <MailRow id={draft.draftId} isSelected={false} onClick={onClick}>
      <div className="flex w-2 shrink-0" />
      {first === undefined ? (
        <Avatar size="sm" className="mt-0.5 shrink-0">
          <AvatarFallback className="text-xs font-semibold">
            <FilePenIcon className="size-3.5" aria-hidden="true" />
          </AvatarFallback>
        </Avatar>
      ) : (
        <SenderAvatar name={first.name} email={first.email} />
      )}
      <div className="flex min-w-0 flex-1 flex-col">
        <div className="mb-1 flex items-center justify-between gap-1">
          <span className="type-body truncate leading-tight font-medium">{recipients(draft)}</span>
          {scheduled !== undefined && (
            <Badge variant={scheduled.state === 'held' ? 'warning' : 'secondary'}>
              {scheduled.state === 'held' ? 'Held' : 'Scheduled'}
            </Badge>
          )}
          <span className="type-caption shrink-0 whitespace-nowrap tabular-nums">
            {listStamp(draft.date)}
          </span>
        </div>
        <div className="mb-1 grid">
          <p className="text-foreground min-w-0 truncate type-caption leading-tight">
            {draft.subject === '' ? '(no subject)' : draft.subject}
          </p>
        </div>
        <div className="mb-1 grid">
          <p className="type-caption truncate leading-snug">{draft.snippet}</p>
        </div>
      </div>
    </MailRow>
  )
}

function ScheduledItem({
  entry,
  clock,
  onOpen,
  onSendNow,
  onReschedule,
  onCancel,
}: {
  entry: ScheduledSend
  clock: TimeFormat
  onOpen: () => void
  onSendNow: () => void
  onReschedule: () => void
  onCancel: () => void
}) {
  const held = entry.state === 'held'
  const sending = entry.state === 'sending'
  const gone = entry.hold === 'draft-gone'
  const changed = entry.hold === 'draft-changed'
  const people = [...entry.to, ...entry.cc, ...entry.bcc].join(', ')
  return (
    <DropdownMenu>
      <MailRow
        id={`scheduled-${entry.id}`}
        isSelected={false}
        onClick={() => {
          if (!sending && !gone) onOpen()
        }}
      >
        <div className="flex w-2 shrink-0" />
        <Avatar size="sm" className="mt-0.5 shrink-0">
          <AvatarFallback className="text-xs font-semibold">
            <ClockIcon className="size-3.5" aria-hidden="true" />
          </AvatarFallback>
        </Avatar>
        <div className="flex min-w-0 flex-1 flex-col">
          <div className="mb-1 flex items-center justify-between gap-1">
            <span className="type-body truncate leading-tight font-medium">{people}</span>
            <Badge variant={held ? 'warning' : 'secondary'}>
              {held ? 'Held' : sending ? 'Sending' : 'Scheduled'}
            </Badge>
          </div>
          <div className="mb-1 grid">
            <p className="text-foreground min-w-0 truncate type-caption leading-tight">
              {entry.subject === '' ? '(no subject)' : entry.subject}
            </p>
          </div>
          <div className="flex min-w-0 items-start gap-2">
            <p className="type-caption line-clamp-2 min-w-0 flex-1 leading-snug">
              {scheduledStatus(entry, clock)}
            </p>
            <DropdownMenuTrigger asChild>
              <Button
                type="button"
                variant="ghost"
                size="icon-xs"
                aria-label={`Actions for the message to ${people}`}
                disabled={sending}
                onClick={(event) => event.stopPropagation()}
              >
                <EllipsisIcon aria-hidden="true" />
              </Button>
            </DropdownMenuTrigger>
          </div>
        </div>
      </MailRow>
      <DropdownMenuContent align="end">
        {held && (
          <>
            <DropdownMenuLabel>
              <span className="block max-w-64 font-normal">{scheduledStatus(entry, clock)}</span>
            </DropdownMenuLabel>
            <DropdownMenuSeparator />
          </>
        )}
        {!gone && !changed && <DropdownMenuItem onSelect={onSendNow}>Send now</DropdownMenuItem>}
        {!gone && !changed && entry.hold !== 'unconfirmed' && (
          <DropdownMenuItem onSelect={onReschedule}>Reschedule</DropdownMenuItem>
        )}
        {changed && <DropdownMenuItem onSelect={onOpen}>Open draft</DropdownMenuItem>}
        <DropdownMenuItem onSelect={onCancel}>
          {mayHaveGone(entry) ? 'Remove' : 'Cancel schedule'}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

function MailSkeleton({ label, measureRef }: { label: string; measureRef?: Ref<HTMLDivElement> }) {
  return (
    <div role="status" aria-label={label}>
      {Array.from({ length: 6 }, (_, index) => (
        <div
          key={index}
          ref={index === 0 ? measureRef : undefined}
          className="border-border/40 flex h-28 items-start gap-1.5 border-b px-1.5 py-2 md:gap-2.5 md:px-3 md:py-3"
        >
          <div className="w-2 shrink-0" />
          <Skeleton className="size-6 shrink-0 rounded-full md:size-8" />
          <div className="flex flex-1 flex-col gap-2">
            <Skeleton className="h-3.5 w-1/3" />
            <Skeleton className="h-3 w-2/3" />
            <Skeleton className="h-3 w-full" />
          </div>
        </div>
      ))}
    </div>
  )
}

function ListMessage({
  icon,
  title,
  description,
  action,
  alert,
}: {
  icon: ReactNode
  title: string
  description?: string
  action?: ReactNode
  alert?: boolean
}) {
  return (
    <Empty role={alert ? 'alert' : undefined}>
      <EmptyHeader>
        <EmptyMedia variant="icon">{icon}</EmptyMedia>
        <EmptyTitle>{title}</EmptyTitle>
        {description !== undefined && <EmptyDescription>{description}</EmptyDescription>}
      </EmptyHeader>
      {action !== undefined && <EmptyContent>{action}</EmptyContent>}
    </Empty>
  )
}

interface MailListProps {
  mail: MailState

  account?: ReactNode

  onSelectTab: (folder: MailFolder, unreadOnly: boolean) => void
  onCompose: () => void
  onOpenDraft: (draftId: string) => void
  onOpenConnections: () => void
  catchUp: CatchUpControl

  threadActions: ThreadActions
  visible: boolean
  singleColumn?: boolean
  onToggleLayout?: () => void
}

export function MailList({
  mail,
  account,
  onSelectTab,
  onCompose,
  onOpenDraft,
  onOpenConnections,
  catchUp,
  threadActions,
  visible,
  singleColumn = false,
  onToggleLayout,
}: MailListProps) {
  const accountSub = useAtomValue(selectedGoogleAccountIdAtom) ?? null
  const clock = useTimeFormat()
  const ownList = mail.showsDrafts || mail.showsScheduled
  const [reschedule, setReschedule] = useState<{
    remote: string | null
    entry: ScheduledSend
  } | null>(null)
  const rescheduling = reschedule?.remote === mail.remote ? reschedule.entry : null
  const [sendingNow, setSendingNow] = useState<{
    remote: string | null
    entry: ScheduledSend
  } | null>(null)
  const confirmingSend = sendingNow?.remote === mail.remote ? sendingNow.entry : null
  const [query, setQuery] = useState(mail.searchQuery)
  const rowIds = mail.list.kind === 'ready' ? mail.list.threads.map((thread) => thread.id) : []
  const labels = useMailLabels({
    remote: mail.remote,
    accountSub,
    ids: ownList ? [] : rowIds,
  })
  const viewport = useMailListViewport(
    visible,
    rowIds,
    mail.listScope,
    mail.reportVisibleRowCount ?? (() => {}),
  )

  const [shownSearch, setShownSearch] = useState(mail.searchQuery)
  if (shownSearch !== mail.searchQuery) {
    setShownSearch(mail.searchQuery)
    setQuery(mail.searchQuery)
  }
  const [searchOpen, setSearchOpen] = useState(false)
  const searchId = useId()

  const mailbox = MAILBOXES.find((m) => m.id === mail.folder) ?? MAILBOXES[0]!
  const inbox = mail.folder === 'inbox' && !mail.searching

  const filterable = mail.folder === 'inbox' || mail.folder === 'starred'
  const title = mail.searching
    ? 'Search'
    : mail.label !== null
      ? MAIL_LABEL_NAMES[mail.label]
      : mail.folder === 'starred'
        ? 'Starred'
        : mailbox.label
  const unreadCount = inbox && mail.label === null ? (mail.counts?.unread ?? null) : null

  const clearSearch = () => {
    setQuery('')
    mail.search('')
  }

  const searchShown = searchOpen || query !== '' || mail.searching
  const toggleSearch = () => {
    if (!searchShown) return setSearchOpen(true)
    setSearchOpen(false)
    if (query !== '' || mail.searching) clearSearch()
  }

  useErrorToast('mail-write', mail.writeError, { onClose: mail.dismissWriteError })
  const partial =
    mail.list.kind === 'ready' && !ownList
      ? mail.list.recoveryError !== undefined
        ? {
            message: mail.list.recoveryError,
            tone: 'error' as const,
            label: 'Try again',
            retry: mail.refreshList,
          }
        : mail.list.unreadableThreadIds?.length
          ? {
              message: 'Some threads couldn’t be loaded.',
              tone: 'warning' as const,
              label: 'Retry',
              retry: mail.retryPartial,
            }
          : null
      : null
  const showPartialError = useErrorToast('mail-partial', partial?.message ?? null, {
    tone: partial?.tone,
    action:
      partial === null
        ? undefined
        : {
            label: partial.label,
            onClick: () => {
              void Promise.resolve(partial.retry()).finally(() => {
                showPartialError()
              })
            },
          },
  })

  const { scheduled } = mail
  const settle = (
    work: Promise<ScheduledSendOutcome | void>,
    done: string,
  ): Promise<string | null> =>
    work.then(
      (result) => {
        if (result?.outcome === 'held') toast.warning(holdCopy(result.hold))
        else if (result?.outcome === 'unchanged')
          toast('That message had already changed, so nothing was done.')
        else if (result?.outcome === 'stopped')
          toast.warning(
            'This attempt stopped before leaving Google. Try sending again if you still want to.',
          )
        else toast.success(done)
        return null
      },
      (error: unknown) => explainWriteFailure(error),
    )
  const reported = (work: Promise<string | null>) =>
    void work.then((refusal) => {
      if (refusal !== null) mail.reportError(refusal)
    })

  const sendNow = (entry: ScheduledSend) =>
    reported(settle(scheduled.sendNow(entry.id), 'Message sent.'))

  const body = (() => {
    if (mail.showsScheduled) {
      const { state } = scheduled
      if (state.kind === 'loading')
        return <MailSkeleton label="Loading scheduled messages" measureRef={viewport.rowRef} />
      if (state.kind === 'error')
        return (
          <ListMessage
            alert
            icon={<MailXIcon aria-hidden="true" />}
            title="Couldn’t load your scheduled messages"
            description={state.message}
            action={
              <Button variant="outline" size="xs" onClick={scheduled.retry}>
                Try again
              </Button>
            }
          />
        )
      if (state.sends.length === 0)
        return (
          <ListMessage
            icon={<ClockIcon aria-hidden="true" />}
            title="Nothing scheduled"
            description="A message you choose to send later waits here until it goes out."
            action={
              <Button variant="outline" size="xs" onClick={onCompose}>
                <SquarePlusIcon aria-hidden="true" />
                Compose
              </Button>
            }
          />
        )
      return (
        <div role="list" aria-label="Scheduled">
          {state.sends.map((entry) => (
            <ScheduledItem
              key={entry.id}
              entry={entry}
              clock={clock}
              onOpen={() => onOpenDraft(entry.draftId)}
              onSendNow={() => {
                if (entry.hold === 'unconfirmed' || entry.subject.trim() === '')
                  setSendingNow({ remote: mail.remote, entry })
                else sendNow(entry)
              }}
              onReschedule={() => setReschedule({ remote: mail.remote, entry })}
              onCancel={() =>
                reported(
                  settle(
                    scheduled.cancel(entry.id),
                    mayHaveGone(entry) ? 'Removed from Scheduled.' : 'Schedule cancelled.',
                  ),
                )
              }
            />
          ))}
        </div>
      )
    }

    if (mail.showsDrafts) {
      const drafts = mail.drafts
      if (drafts.kind === 'loading')
        return <MailSkeleton label="Loading drafts" measureRef={viewport.rowRef} />
      if (drafts.kind === 'error')
        return (
          <ListMessage
            alert
            icon={<MailXIcon aria-hidden="true" />}
            title="Couldn’t load your drafts"
            description={drafts.message}
            action={
              <Button variant="outline" size="xs" onClick={mail.reloadDrafts}>
                Try again
              </Button>
            }
          />
        )
      if (drafts.drafts.length === 0)
        return (
          <ListMessage
            icon={<FilePenIcon aria-hidden="true" />}
            title="No drafts"
            description="A message you start and leave unsent waits here."
            action={
              <Button variant="outline" size="xs" onClick={onCompose}>
                <SquarePlusIcon aria-hidden="true" />
                Compose
              </Button>
            }
          />
        )
      return (
        <div role="list" aria-label="Drafts">
          {drafts.drafts.map((draft) => (
            <DraftItem
              key={draft.draftId}
              draft={draft}
              scheduled={scheduled.of(draft.draftId)}
              onClick={() => onOpenDraft(draft.draftId)}
            />
          ))}
        </div>
      )
    }

    const list = mail.list
    if (list.kind === 'loading')
      return <MailSkeleton label="Loading mail" measureRef={viewport.rowRef} />
    if (list.kind === 'disconnected')
      return (
        <ListMessage
          icon={<MailXIcon aria-hidden="true" />}
          title="Google isn’t connected"
          description="Connect an account to read mail here."
          action={
            <Button variant="outline" size="xs" onClick={onOpenConnections}>
              Open Connections
            </Button>
          }
        />
      )
    if (list.kind === 'error')
      return (
        <ListMessage
          alert
          icon={<MailXIcon aria-hidden="true" />}
          title="Couldn’t load your mail"
          description={list.message}
          action={
            <Button variant="outline" size="xs" onClick={mail.refreshList}>
              Try again
            </Button>
          }
        />
      )
    if (
      list.recoveryError === undefined &&
      list.threads.length === 0 &&
      !list.unreadableThreadIds?.length &&
      list.nextPageToken === null
    )
      return (
        <ListMessage
          icon={<InboxIcon aria-hidden="true" />}
          title={
            mail.searching
              ? 'No messages matching your search'
              : mail.unreadOnly && filterable
                ? 'Nothing unread'
                : `Nothing in ${title}`
          }
          action={
            mail.searching ? (
              <Button variant="outline" size="xs" onClick={clearSearch}>
                Clear search
              </Button>
            ) : mail.unreadOnly && filterable ? (
              <Button variant="outline" size="xs" onClick={() => mail.setUnreadOnly(false)}>
                Show all mail
              </Button>
            ) : (
              <Button variant="outline" size="xs" onClick={onCompose}>
                <SquarePlusIcon aria-hidden="true" />
                Compose
              </Button>
            )
          }
        />
      )
    return (
      <>
        <div role="list" aria-label={title}>
          {list.threads.map((thread) => {
            const intent = mail.markerActions.get(thread.id)
            const displayed = intent === undefined ? thread : { ...thread, starred: intent.starred }
            const marker =
              intent === undefined
                ? mail.markers.get(thread.id)
                : intent.error
                  ? { kind: 'error' as const }
                  : { kind: 'ready' as const, marker: intent.marker }
            return (
              <ThreadMenu
                key={`${mail.remote}:${accountSub}:${thread.id}`}
                thread={displayed}
                actions={threadActions}
                onOpen={() => mail.openThread(thread)}
                visible={visible}
                labels={labels}
              >
                <MailItem
                  thread={displayed}
                  isSelected={mail.openId === thread.id}
                  measureRef={thread.id === rowIds[0] ? viewport.rowRef : undefined}
                  marker={marker}
                  labels={labels.get(thread.id)}
                  visible={visible}
                  onRetryMarker={() => {
                    mail.markers.invalidate([thread.id])
                    void mail.retryMarker(thread.id)
                  }}
                  onClick={() => mail.openThread(thread)}
                  onPrimaryMarker={() => mail.activateMarker(thread.id, displayed.starred)}
                />
              </ThreadMenu>
            )
          })}
        </div>
        {list.nextPageToken !== null && (
          <div className="flex justify-center px-3 py-3">
            {}
            <Button
              variant="outline"
              size="xs"
              disabled={mail.listWorking !== null}
              onClick={mail.loadMore}
            >
              {mail.listWorking === 'more' ? 'Loading…' : 'Load more'}
            </Button>
          </div>
        )}
      </>
    )
  })()

  const selectedView: MailView =
    mail.folder === 'starred'
      ? 'starred'
      : mail.folder === 'sent'
        ? 'sent'
        : mail.folder === 'drafts'
          ? 'drafts'
          : mail.folder === 'scheduled'
            ? 'scheduled'
            : mail.unreadOnly
              ? 'unread'
              : 'inbox'
  const navigationRef = useRef<HTMLDivElement>(null)
  const viewsRef = useRef<HTMLDivElement>(null)
  const [viewsFit, setViewsFit] = useState(true)
  useLayoutEffect(() => {
    const navigation = navigationRef.current
    const views = viewsRef.current
    if (navigation === null || views === null) return
    const measure = () => setViewsFit(views.scrollWidth <= navigation.clientWidth)
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(navigation)
    observer.observe(views)
    return () => observer.disconnect()
  }, [])

  const selectView = (value: string) => {
    const view = MAIL_VIEWS.find((item) => item.id === value)
    if (view !== undefined) onSelectTab(view.folder, view.unread)
  }

  return (
    <Tabs
      value={selectedView}
      onValueChange={selectView}
      className="flex min-h-0 flex-1 flex-col overflow-hidden"
    >
      <div className="flex flex-1 flex-col overflow-hidden">
        {}
        {account === undefined ? null : (
          <div className="border-border flex h-(--header-height) shrink-0 items-center border-b px-2">
            <div className="min-w-0 flex-1">{account}</div>
          </div>
        )}

        {}
        <div className="border-border flex min-h-(--header-height) shrink-0 flex-col gap-2 border-b px-3 py-2">
          <div className="flex min-w-0 items-center gap-2">
            <div ref={navigationRef} className="relative min-w-0 flex-1">
              <div
                ref={viewsRef}
                aria-hidden={!viewsFit}
                inert={!viewsFit}
                className={cn('w-max overflow-hidden', !viewsFit && 'invisible absolute')}
              >
                <TabsList>
                  {MAIL_VIEWS.map((view) => (
                    <TabsTrigger key={view.id} value={view.id} className="flex-none">
                      {view.label}
                    </TabsTrigger>
                  ))}
                </TabsList>
              </div>
              {!viewsFit && (
                <DropdownMenu key={`mail-views-${visible ? 'visible' : 'hidden'}`}>
                  <DropdownMenuTrigger asChild>
                    <Button
                      variant="secondary"
                      size="lg"
                      aria-label={`Mail view: ${MAIL_VIEWS.find((view) => view.id === selectedView)?.label}`}
                    >
                      {MAIL_VIEWS.find((view) => view.id === selectedView)?.label}
                      <ChevronDownIcon data-icon="inline-end" aria-hidden="true" />
                    </Button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="start" size="roomy">
                    <DropdownMenuRadioGroup value={selectedView} onValueChange={selectView}>
                      {MAIL_VIEWS.map((view) => (
                        <DropdownMenuRadioItem key={view.id} value={view.id}>
                          {view.label}
                        </DropdownMenuRadioItem>
                      ))}
                    </DropdownMenuRadioGroup>
                  </DropdownMenuContent>
                </DropdownMenu>
              )}
            </div>
            {unreadCount !== null && unreadCount > 0 && (
              <Badge radius="full" variant="secondary">
                {unreadCount}
              </Badge>
            )}
          </div>

          {}
          <div className="ms-auto flex shrink-0 items-center gap-0.5">
            {inbox && <CatchUpButton control={catchUp} visible={visible} />}
            {}
            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  variant="ghost"
                  size="icon-sm"
                  aria-label="Search"
                  aria-expanded={searchShown}
                  aria-controls={searchShown ? searchId : undefined}
                  onClick={toggleSearch}
                >
                  <SearchIcon aria-hidden="true" />
                </Button>
              </TooltipTrigger>
              {visible && <TooltipContent>Search</TooltipContent>}
            </Tooltip>
            {}
            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  variant="ghost"
                  size="icon-sm"
                  aria-label="Refresh mail"
                  aria-busy={mail.refreshing}
                  disabled={mail.refreshing}
                  onClick={mail.refresh}
                >
                  <RefreshCwIcon
                    aria-hidden="true"
                    className={mail.refreshing ? 'motion-pulse' : undefined}
                  />
                </Button>
              </TooltipTrigger>
              {visible && <TooltipContent>Refresh</TooltipContent>}
            </Tooltip>

            {}
            {!ownList && <MailLabelFilter mail={mail} visible={visible} />}

            {onToggleLayout !== undefined && (
              <Tooltip>
                <TooltipTrigger asChild>
                  <Button
                    variant="ghost"
                    size="icon-sm"
                    aria-label={
                      singleColumn ? 'Use split mail layout' : 'Use single-column mail layout'
                    }
                    onClick={onToggleLayout}
                  >
                    <>
                      {singleColumn ? (
                        <Columns2Icon aria-hidden="true" />
                      ) : (
                        <PanelTopIcon aria-hidden="true" />
                      )}
                    </>
                  </Button>
                </TooltipTrigger>
                {visible && (
                  <TooltipContent>
                    {singleColumn ? 'Use split layout' : 'Use single-column layout'}
                  </TooltipContent>
                )}
              </Tooltip>
            )}
            {}
            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  variant="ghost"
                  size="icon-sm"
                  aria-label="Compose new email"
                  onClick={onCompose}
                >
                  <SquarePenIcon aria-hidden="true" />
                </Button>
              </TooltipTrigger>
              {visible && <TooltipContent>Compose</TooltipContent>}
            </Tooltip>
          </div>
        </div>

        {searchShown && (
          <MailSearchField
            id={searchId}
            query={query}
            onChange={setQuery}
            onSubmit={() => mail.search(query.trim())}
            onClear={() => {
              if (query === '' && !mail.searching) setSearchOpen(false)
              else clearSearch()
            }}
            clearable={query !== '' || mail.searching}
            focus={visible && searchOpen}
          />
        )}

        {}
        <TabsContent value={selectedView} className="max-h-full min-h-0 grow">
          <div ref={viewport.viewportRef} className="h-full min-h-0 grow">
            <ScrollArea className="h-full grow [&>[data-slot=scroll-area-viewport]>div]:block! [&>[data-slot=scroll-area-viewport]>div]:h-full">
              {body}
            </ScrollArea>
          </div>
        </TabsContent>
      </div>
      <SendLaterDialog
        open={rescheduling !== null}
        onOpenChange={(open) => {
          if (!open) setReschedule(null)
        }}
        title="Reschedule"
        confirmLabel="Reschedule"
        initial={rescheduling?.sendAt}
        onSchedule={(sendAt) =>
          rescheduling === null
            ? Promise.resolve(null)
            : settle(
                scheduled.reschedule(rescheduling.id, sendAt),
                `Rescheduled to send ${sendTime(sendAt, clock)}.`,
              )
        }
      />
      <ConfirmDialog
        open={confirmingSend !== null}
        onOpenChange={(open) => {
          if (!open) setSendingNow(null)
        }}
        title={
          confirmingSend?.hold === 'unconfirmed' ? MAY_HAVE_GONE_TITLE : 'Send without a subject?'
        }
        description={confirmingSend?.hold === 'unconfirmed' ? MAY_HAVE_GONE_BODY : undefined}
        confirmLabel={confirmingSend?.hold === 'unconfirmed' ? 'Send now' : 'Send anyway'}
        cancelLabel="Go back"
        onConfirm={() => {
          if (confirmingSend !== null) sendNow(confirmingSend)
          setSendingNow(null)
        }}
      />
    </Tabs>
  )
}

function MailSearchField({
  id,
  query,
  onChange,
  onSubmit,
  onClear,
  clearable,
  focus,
}: {
  id: string
  query: string
  onChange: (query: string) => void
  onSubmit: () => void
  onClear: () => void
  clearable: boolean

  focus: boolean
}) {
  const field = useRef<HTMLDivElement>(null)
  const [height, setHeight] = useState<number | null>(null)
  useLayoutEffect(() => {
    const element = field.current
    if (element === null || typeof ResizeObserver === 'undefined') return
    const measure = () => setHeight(element.offsetHeight)
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(element)
    return () => observer.disconnect()
  }, [])
  return (
    <div id={id} className="border-border/60 motion-in-fade border-b px-3 py-2">
      <div
        className="motion-grow h-(--search-height) overflow-hidden"
        style={{ '--search-height': height === null ? 'auto' : `${height}px` } as CSSProperties}
      >
        <InputGroup ref={field}>
          <InputGroupAddon>
            <SearchIcon aria-hidden="true" />
          </InputGroupAddon>
          <InputGroupTextarea
            autoFocus={focus}
            size="line"
            placeholder="Search mail..."
            value={query}
            onChange={(e) => onChange(e.target.value.replace(/\n/g, ' '))}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault()
                onSubmit()
              }
              if (e.key === 'Escape') onClear()
            }}
            aria-label="Search mail"
          />
          {clearable && (
            <InputGroupAddon align="inline-end">
              <InputGroupButton size="icon-xs" onClick={onClear} aria-label="Clear search">
                <XIcon aria-hidden="true" />
              </InputGroupButton>
            </InputGroupAddon>
          )}
        </InputGroup>
      </div>
    </div>
  )
}
