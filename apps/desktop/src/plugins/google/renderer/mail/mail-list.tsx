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
  FilePenIcon,
  FilterIcon,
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
import { Badge } from '@/components/ui/badge'
import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuLabel,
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
import { LabelBadge } from '@/composites/label-badge'
import { cn } from '@/plugin-api'
import { ThreadMenu, type ThreadActions } from '../thread-menu'
import { useErrorToast } from '../use-error-toast'
import { CatchUpButton, type CatchUpControl } from './catch-up-button'
import { listStamp } from '../mail-stamp'
import { MailMarkerStatus } from '../mail-marker-icon'
import type { MailMarkerStatus as MarkerState } from '../use-mail-markers'
import { CATEGORIES, MAILBOXES, initialsOf, type MailFolder } from './data'
import { senderIconUrl } from './sender-icon'
import type { DraftSummary, MailState, ThreadSummary } from './use-mail'
import { useMailListViewport } from './use-mail-list-viewport'

// ── Filter Tabs ──

/** The pills that narrow the inbox. Starred is Gmail's `is:starred`, the
 *  list's starred folder, so it and Unread are one or the other. */
type FilterTab = 'all' | 'unread' | 'starred'

const TABS: { id: FilterTab; label: string }[] = [
  { id: 'all', label: 'All' },
  { id: 'unread', label: 'Unread' },
  { id: 'starred', label: 'Starred' },
]

/** Each Gmail tab's badge: a solid variant per tab, so a tab reads by its
 *  colour before its word. Primary and no tab say nothing. */
const CATEGORY_BADGES = {
  social: 'success',
  promotions: 'warning',
  updates: 'info',
  forums: 'focus',
} as const

function categoryChip(
  category: ThreadSummary['category'],
): { label: string; variant: (typeof CATEGORY_BADGES)[keyof typeof CATEGORY_BADGES] } | null {
  if (category === null || category === 'primary') return null
  const label = CATEGORIES.find((c) => c.value === category)?.label
  return label === undefined ? null : { label, variant: CATEGORY_BADGES[category] }
}

// ── Mail Preview Item ──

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
      aria-current={isSelected ? 'true' : undefined}
      tabIndex={0}
      onClick={onClick}
      onKeyDown={(e) => {
        if (
          e.target !== e.currentTarget &&
          e.target instanceof HTMLElement &&
          e.target.closest('button, a, input, select, textarea, [role="button"], [role="checkbox"]')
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

/** A row's avatar. The icon is shown whole, inset, rather than cropped to the
 *  circle; the initials stay until it loads and stand in if it never does. */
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
  onRetryMarker,
  onPrimaryMarker,
  measureRef,
}: {
  thread: ThreadSummary
  isSelected: boolean
  onClick: () => void
  marker: MarkerState
  onRetryMarker: () => void
  onPrimaryMarker: () => void
  measureRef?: Ref<HTMLDivElement>
}) {
  const chip = categoryChip(thread.category)
  return (
    <MailRow id={thread.id} isSelected={isSelected} onClick={onClick} measureRef={measureRef}>
      {/* Unread indicator */}
      <div className="flex w-2 shrink-0 justify-center pt-3 md:pt-3.5">
        {thread.unread && (
          <span
            className="bg-primary size-1.5 shrink-0 rounded-full"
            role="img"
            aria-label="Unread"
          />
        )}
      </div>

      {/* Avatar: the sender's site icon, else their initials */}
      <SenderAvatar name={thread.from.name} email={thread.from.email} />

      {/* Content */}
      <div className="flex min-w-0 flex-1 flex-col">
        {/* Sender row */}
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

          {/* Timestamp + icons */}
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
              {listStamp(thread.date)}
            </span>
          </div>
        </div>

        {/* Subject */}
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

        {/* Preview, with Gmail's tab and the person's own labels at its end:
            one line a badge's height, so every card is as tall as the next.
            Gmail's tab is always whole, however narrow the column: the
            preview gives way first; the labels share at most half the row. */}
        <div className="flex h-5 min-w-0 items-center gap-2">
          <p className="type-caption min-w-0 flex-1 truncate leading-snug">{thread.snippet}</p>
          {chip !== null && (
            <Badge variant={chip.variant} className="shrink-0">
              {chip.label}
            </Badge>
          )}
          <div className="flex max-w-1/2 min-w-0 shrink-0 items-center gap-1 overflow-hidden empty:hidden">
            {thread.detailsPending ? (
              <Skeleton
                variant="shimmer"
                className="h-5 w-16 shrink-0"
                role="status"
                aria-label="Loading mail details"
              />
            ) : (
              thread.labels.map((label) => <LabelBadge key={label} name={label} />)
            )}
          </div>
        </div>
      </div>
    </MailRow>
  )
}

function recipients(draft: DraftSummary): string {
  if (draft.to.length === 0) return '(no recipient)'
  return draft.to.map((address) => (address.name === '' ? address.email : address.name)).join(', ')
}

function DraftItem({ draft, onClick }: { draft: DraftSummary; onClick: () => void }) {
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

/** Loading, in the rows' own shape. */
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

/** The list's empty, error and disconnected states, in the block's look. */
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

// ── Mail List ──

interface MailListProps {
  mail: MailState
  /** The account menu, full width at the top of the column; left out where
   *  the shell's sidebar header holds it. */
  account?: ReactNode
  /** Switch mailbox from the mailbox menu. */
  onSelectFolder: (folder: MailFolder) => void
  /** Change inbox/unread/starred state in one navigation transaction. */
  onSelectTab: (folder: MailFolder, unreadOnly: boolean) => void
  onCompose: () => void
  onOpenDraft: (draft: DraftSummary) => void
  onOpenConnections: () => void
  catchUp: CatchUpControl
  /** What a row's context menu does to its thread. */
  threadActions: ThreadActions
  visible: boolean
  singleColumn?: boolean
  onToggleLayout?: () => void
}

export function MailList({
  mail,
  account,
  onSelectFolder,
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
  const [query, setQuery] = useState(mail.searchQuery)
  const rowIds = mail.list.kind === 'ready' ? mail.list.threads.map((thread) => thread.id) : []
  const viewport = useMailListViewport(
    visible,
    rowIds,
    mail.listScope,
    mail.reportVisibleRowCount ?? (() => {}),
  )
  // A search sent from elsewhere (an address's Filter inbox to) shows in the
  // field, adjusted while rendering rather than in an effect.
  const [shownSearch, setShownSearch] = useState(mail.searchQuery)
  if (shownSearch !== mail.searchQuery) {
    setShownSearch(mail.searchQuery)
    setQuery(mail.searchQuery)
  }
  const [searchOpen, setSearchOpen] = useState(false)
  const searchId = useId()
  /** Starred is a pill on the inbox, so the title still says Inbox. */
  const mailbox = MAILBOXES.find((m) => m.id === mail.folder) ?? MAILBOXES[0]!
  const inbox = mail.folder === 'inbox' && !mail.searching
  /** Sent and Drafts have no unread or starred pills. */
  const filterable = mail.folder === 'inbox' || mail.folder === 'starred'
  const categoryLabel = CATEGORIES.find((c) => c.value === mail.category)?.label ?? 'All tabs'

  const title = mail.searching
    ? 'Search'
    : inbox && mail.category !== null
      ? categoryLabel
      : mail.folder === 'starred'
        ? 'Starred'
        : mailbox.label
  const unreadCount = !inbox
    ? null
    : mail.category === null
      ? (mail.counts?.unread ?? null)
      : (mail.categoryCounts?.[mail.category]?.count ?? null)

  const clearSearch = () => {
    setQuery('')
    mail.search('')
  }
  /** The field stays while it holds a query or a search is showing. */
  const searchShown = searchOpen || query !== '' || mail.searching
  const toggleSearch = () => {
    if (!searchShown) return setSearchOpen(true)
    setSearchOpen(false)
    if (query !== '' || mail.searching) clearSearch()
  }

  // Why the last write did not stick, and why some threads are missing: a
  // toast each, not a line above the list (docs/ui-system.md, States).
  useErrorToast('mail-write', mail.writeError, { onClose: mail.dismissWriteError })
  const partial =
    mail.list.kind === 'ready' && !mail.showsDrafts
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
                // Sonner dismisses action toasts. Re-show the still-current
                // warning after the retry has published its result.
                showPartialError()
              })
            },
          },
  })

  const body = (() => {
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
            <DraftItem key={draft.draftId} draft={draft} onClick={() => onOpenDraft(draft)} />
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
          description={
            inbox && mail.category !== null
              ? 'Gmail’s tabs only apply if your inbox uses them.'
              : undefined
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
                key={thread.id}
                thread={displayed}
                actions={threadActions}
                onOpen={() => mail.openThread(thread)}
                visible={visible}
              >
                <MailItem
                  thread={displayed}
                  isSelected={mail.openId === thread.id}
                  measureRef={thread.id === rowIds[0] ? viewport.rowRef : undefined}
                  marker={marker}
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
            {/* A button, not an infinite scroll: Gmail is rate limited. */}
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

  const tab: FilterTab =
    mail.folder === 'starred' ? 'starred' : mail.unreadOnly && filterable ? 'unread' : 'all'

  const selectTab = (next: FilterTab) => {
    onSelectTab(next === 'starred' ? 'starred' : 'inbox', next === 'unread')
  }

  return (
    <div className="flex flex-1 flex-col overflow-hidden">
      {/* ── Account ── */}
      {account === undefined ? null : (
        <div className="border-border flex h-(--header-height) shrink-0 items-center border-b px-2">
          <div className="min-w-0 flex-1">{account}</div>
        </div>
      )}

      {/* ── Header: the mailbox is the title's menu. In a narrow column the
          tools wrap under it rather than run over it. ── */}
      <div className="border-border flex min-h-(--header-height) shrink-0 flex-wrap items-center justify-between gap-x-2 gap-y-1 border-b px-3 py-2">
        <div className="flex min-w-0 items-center gap-2">
          <DropdownMenu key={`mailbox-${visible ? 'visible' : 'hidden'}`}>
            <DropdownMenuTrigger asChild>
              <Button
                variant="secondary"
                size="lg"
                aria-label={`Mailbox: ${mailbox.label}`}
                className="min-w-0"
              >
                <span className="truncate">{mail.searching ? 'Search' : mailbox.label}</span>
                <ChevronDownIcon
                  data-icon="inline-end"
                  className="text-muted-foreground"
                  aria-hidden="true"
                />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start" size="roomy">
              <DropdownMenuRadioGroup
                value={mail.searching ? '' : mailbox.id}
                onValueChange={(value) => onSelectFolder(value as MailFolder)}
              >
                {MAILBOXES.map((m) => (
                  <DropdownMenuRadioItem key={m.id} value={m.id}>
                    {m.label}
                  </DropdownMenuRadioItem>
                ))}
              </DropdownMenuRadioGroup>
            </DropdownMenuContent>
          </DropdownMenu>
          {unreadCount !== null && unreadCount > 0 && (
            <Badge radius="full" variant="secondary">
              {unreadCount}
            </Badge>
          )}
        </div>

        {/* Header tools */}
        <div className="ms-auto flex shrink-0 items-center gap-0.5">
          {inbox && <CatchUpButton control={catchUp} visible={visible} />}
          {/* Search: Gmail's own grammar, in a field that opens below */}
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
          {/* Refresh */}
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

          {/* Gmail's tabs: the inbox's own subdivisions */}
          {inbox && (
            <DropdownMenu
              key={`category-${visible ? 'visible' : 'hidden'}`}
              onOpenChange={(open) => {
                if (open && mail.categoryCounts === null) mail.loadCategoryCounts()
              }}
            >
              <DropdownMenuTrigger asChild>
                <Button variant="ghost" size="icon-sm" aria-label={`Inbox tab: ${categoryLabel}`}>
                  <FilterIcon aria-hidden="true" />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" size="roomy">
                <DropdownMenuGroup>
                  <DropdownMenuLabel className="type-caption">Gmail tab</DropdownMenuLabel>
                  <DropdownMenuRadioGroup
                    value={mail.category ?? 'all'}
                    onValueChange={(value) =>
                      mail.setCategory(
                        value === 'all' ? null : (value as NonNullable<typeof mail.category>),
                      )
                    }
                  >
                    {CATEGORIES.map((category) => {
                      const count =
                        category.value === null
                          ? mail.counts?.unread
                          : mail.categoryCounts?.[category.value]
                      const shown =
                        typeof count === 'number'
                          ? count
                          : count == null
                            ? null
                            : `${count.count}${count.more ? '+' : ''}`
                      return (
                        <DropdownMenuRadioItem
                          key={category.value ?? 'all'}
                          value={category.value ?? 'all'}
                        >
                          {category.label}
                          {shown !== null && shown !== 0 && (
                            <span className="type-caption ml-auto tabular-nums">{shown}</span>
                          )}
                        </DropdownMenuRadioItem>
                      )
                    })}
                  </DropdownMenuRadioGroup>
                </DropdownMenuGroup>
              </DropdownMenuContent>
            </DropdownMenu>
          )}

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
          {/* Compose */}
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

      {/* ── Filter Tabs + Mail Content ── */}
      <Tabs value={tab} onValueChange={(v) => selectTab(v as FilterTab)} className="min-h-0 flex-1">
        {/* Tab bar row: only on the inbox, where the pills apply */}
        {filterable && (
          <div className="border-border/60 flex shrink-0 items-center overflow-x-auto border-b px-1.5 py-1.5 md:px-2">
            <TabsList>
              {TABS.map((t) => (
                <TabsTrigger key={t.id} value={t.id} className="flex-none">
                  {t.label}
                </TabsTrigger>
              ))}
            </TabsList>
          </div>
        )}

        <TabsContent value={tab} className="max-h-full min-h-0 grow">
          <div ref={viewport.viewportRef} className="h-full min-h-0 grow">
            <ScrollArea className="h-full grow [&>[data-slot=scroll-area-viewport]>div]:block! [&>[data-slot=scroll-area-viewport]>div]:h-full">
              {body}
            </ScrollArea>
          </div>
        </TabsContent>
      </Tabs>
    </div>
  )
}

/**
 * The search field, opened from the header's Search. It wraps to show the
 * whole query and grows to fit it: its box follows the text's measured
 * height through `motion-grow`, so a new line opens rather than jumps.
 * Enter sends Gmail's grammar; Escape clears, then closes.
 */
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
  /** Opened by Search, so the caret goes there; not when a search arrives
   *  from elsewhere. */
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
