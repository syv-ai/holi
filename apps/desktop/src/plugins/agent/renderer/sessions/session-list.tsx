import { useAtomValue, useSetAtom } from 'jotai'
import {
  BrainIcon,
  HistoryIcon,
  InboxIcon,
  MessageSquarePlusIcon,
  TriangleAlertIcon,
} from 'lucide-react'
import { useMemo, useRef, useState, type KeyboardEvent } from 'react'
import { Alert, AlertAction, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { IconButton } from '@/composites/icon-button'
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyTitle,
} from '@/components/ui/empty'
import { Skeleton } from '@/components/ui/skeleton'
import { activeVaultSettingsAtom, cn, useNow, useTabDrag } from '@/plugin-api'
import { agentsViewAtom } from '../state/agents-view'
import { inboxCountAtom } from '../state/agents-status'
import { agentSessionsAtom, historyGapAtom, reloadHistoryAtom } from '../state/sessions'
import {
  closeSessionRowAtom,
  groupRows,
  historyRowsAtom,
  keyOwner,
  newSessionAtom,
  NO_FILTER,
  openSessionRowAtom,
  openSessionRowsAtom,
  reloadSessionsAtom,
  rowAbilitiesAtom,
  sessionFilterAtom,
  sessionQueryAtom,
  sessionRowsAtom,
  sessionsStatusAtom,
  type SessionGroup,
  type SessionRow,
} from '../state/session-list'
import { NewSessionButton } from './new-session-button'
import { SessionCard, tabOf } from './session-card'
import { CardWithMenu, DeleteDialog } from './session-card-menu'

function LoadingCards(): React.JSX.Element {
  return (
    <div role="status" aria-label="Loading conversations" className="flex flex-col gap-1">
      {[0, 1, 2].map((i) => (
        <div key={i} className="flex flex-col gap-1.5 px-2 py-1.5">
          <Skeleton className="h-4 w-full" />
          <Skeleton className="h-3 w-24" />
        </div>
      ))}
    </div>
  )
}

type CardGroup = Pick<SessionGroup, 'rows'> & { id: string; label?: string }

function SessionCards({
  groups,
  now,
  openKeys,
  closable,
}: {
  groups: readonly CardGroup[]
  now: number
  openKeys: ReadonlySet<string>
  closable: boolean
}): React.JSX.Element {
  const open = useSetAtom(openSessionRowAtom)
  const close = useSetAtom(closeSessionRowAtom)
  const listRef = useRef<HTMLDivElement>(null)
  const [focusKey, setFocusKey] = useState<string | null>(null)
  const [renaming, setRenaming] = useState<string | null>(null)
  const [deleting, setDeleting] = useState<SessionRow | null>(null)
  const abilities = useAtomValue(rowAbilitiesAtom)
  const live = useAtomValue(agentSessionsAtom)
  const tabDrag = useTabDrag()

  const rows = groups.flatMap((g) => g.rows)
  const order = rows.map((r) => r.item.key)
  const tabKey =
    (focusKey !== null && order.includes(focusKey) && focusKey) ||
    rows.find((r) => r.current)?.item.key ||
    order[0]

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const keys = ['ArrowDown', 'ArrowUp', 'Home', 'End']
    if (!keys.includes(e.key)) return
    const cards = Array.from(
      listRef.current?.querySelectorAll<HTMLButtonElement>('[data-session-card]') ?? [],
    )
    if (cards.length === 0) return
    e.preventDefault()
    const at = cards.findIndex((c) => c === document.activeElement)
    if (at === 0 && e.key === 'ArrowUp') {
      const field = listRef.current
        ?.closest('[data-agents-history]')
        ?.querySelector<HTMLElement>('[data-session-launcher]')
      if (field) return field.focus()
    }
    const next =
      e.key === 'Home'
        ? 0
        : e.key === 'End'
          ? cards.length - 1
          : e.key === 'ArrowDown'
            ? Math.min(cards.length - 1, at + 1)
            : Math.max(0, at - 1)
    cards[next]?.focus()
  }

  return (
    <>
      <div ref={listRef} onKeyDown={onKeyDown} className="flex flex-col gap-3" data-session-list="">
        {groups.map((group) => (
          <div
            key={group.id}
            role={group.label === undefined ? undefined : 'group'}
            aria-label={group.label}
            className="flex flex-col gap-0.5"
          >
            {group.label !== undefined && (
              <div
                aria-hidden="true"
                className={cn(
                  'px-2 pt-1 pb-0.5 type-caption',
                  group.id === 'needs-you' && 'font-medium text-foreground',
                )}
              >
                {group.label}
              </div>
            )}
            {group.rows.map((row) => {
              const isOpen = openKeys.has(row.item.key)
              const withClose = closable && isOpen
              return (
                <CardWithMenu
                  key={row.item.key}
                  row={row}
                  renaming={renaming === row.item.key}
                  onRename={() => setRenaming(row.item.key)}
                  onRenamed={() => {
                    setRenaming(null)
                    requestAnimationFrame(() =>
                      listRef.current
                        ?.querySelector<HTMLButtonElement>(
                          `[data-session-card="${CSS.escape(row.item.key)}"]`,
                        )
                        ?.focus(),
                    )
                  }}
                  onDelete={() => setDeleting(row)}
                  onClose={isOpen ? () => void close(row.item) : undefined}
                  closable={withClose}
                >
                  <SessionCard
                    row={row}
                    now={now}
                    focusable={row.item.key === tabKey}
                    onFocus={() => setFocusKey(row.item.key)}
                    onOpen={() => void open(row.item)}
                    {...tabDrag(tabOf(row.item, live))}
                    onKeyDown={(e) => {
                      if (e.key === 'F2' && abilities.get(keyOwner(row.item.key))?.rename) {
                        e.preventDefault()
                        setRenaming(row.item.key)
                      }
                    }}
                    className={
                      withClose
                        ? 'group-hover/card:pe-16 group-focus-within/card:pe-16'
                        : 'group-hover/card:pe-9 group-focus-within/card:pe-9'
                    }
                  />
                </CardWithMenu>
              )
            })}
          </div>
        ))}
      </div>
      <DeleteDialog row={deleting} onClose={() => setDeleting(null)} />
    </>
  )
}

function useOpenKeys(): ReadonlySet<string> {
  const rows = useAtomValue(openSessionRowsAtom)
  return useMemo(() => new Set(rows.map((r) => r.item.key)), [rows])
}

export function SessionList(): React.JSX.Element {
  const settings = useAtomValue(activeVaultSettingsAtom)
  const historyEnabled = settings?.agentHistory === true
  const inboxEnabled = settings?.agentInbox === true
  const memoryEnabled = settings?.agentMemory === true
  const inboxCount = useAtomValue(inboxCountAtom)
  const rows = useAtomValue(openSessionRowsAtom)
  const all = useAtomValue(sessionRowsAtom)
  const status = useAtomValue(sessionsStatusAtom)
  const create = useSetAtom(newSessionAtom)
  const reload = useSetAtom(reloadSessionsAtom)
  const setView = useSetAtom(agentsViewAtom)
  const activeView = useAtomValue(agentsViewAtom)
  const openKeys = useOpenKeys()
  const now = useNow()

  return (
    <section aria-label="Sessions" className="flex min-h-0 flex-1 flex-col gap-2">
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-x-2 gap-y-1 pe-1">
        <h3 className="type-eyebrow flex min-w-0 items-center gap-1.5 px-2 select-none">
          Sessions
          {rows.length > 0 && <span className="tabular-nums">{rows.length}</span>}
        </h3>
        <div className="ms-auto flex shrink-0 items-center gap-1">
          {[
            ...(inboxEnabled
              ? [{ label: 'Inbox', icon: InboxIcon, view: { kind: 'inbox' as const } }]
              : []),
            ...(historyEnabled
              ? [{ label: 'History', icon: HistoryIcon, view: { kind: 'history' as const } }]
              : []),
            ...(memoryEnabled
              ? [{ label: 'Memory', icon: BrainIcon, view: { kind: 'memory' as const } }]
              : []),
          ].map(({ label, icon: Icon, view }) => {
            const current = activeView.kind === view.kind
            return (
              <IconButton
                key={label}
                label={
                  label === 'Inbox' && inboxCount > 0 ? `${label}, ${inboxCount} need you` : label
                }
                tooltip={label}
                size="icon-sm"
                aria-current={current ? 'page' : undefined}
                className={current ? 'bg-accent text-accent-foreground' : undefined}
                onClick={() => setView(view)}
              >
                <Icon aria-hidden="true" />
                {label === 'Inbox' && inboxCount > 0 ? (
                  <span aria-hidden="true" className="tabular-nums">
                    {inboxCount}
                  </span>
                ) : null}
              </IconButton>
            )
          })}
          <NewSessionButton />
        </div>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto">
        {status === 'error' ? (
          <div role="alert" className="flex items-center justify-between gap-2 px-2 type-caption">
            Could not load the conversations.
            <Button size="xs" variant="outline" onClick={() => reload()}>
              Retry
            </Button>
          </div>
        ) : status === 'loading' && all.length === 0 ? (
          <LoadingCards />
        ) : rows.length === 0 ? (
          <Empty>
            <EmptyHeader>
              <EmptyTitle className="text-sm">No active sessions</EmptyTitle>
              <EmptyDescription className="text-xs">
                Start one and it works in this vault while you write. Closed ones are in History.
              </EmptyDescription>
            </EmptyHeader>
            <EmptyContent className="flex-row justify-center">
              <Button size="sm" onClick={() => void create()}>
                <MessageSquarePlusIcon aria-hidden="true" />
                New session
              </Button>
            </EmptyContent>
          </Empty>
        ) : (
          <SessionCards groups={[{ id: 'open', rows }]} now={now} openKeys={openKeys} closable />
        )}
      </div>
    </section>
  )
}

function HistoryGapNotice(): React.JSX.Element | null {
  const gap = useAtomValue(historyGapAtom)
  const reload = useSetAtom(reloadHistoryAtom)
  const [reading, setReading] = useState(false)
  if (gap === null) return null
  const retry = (): void => {
    setReading(true)
    void reload()
      .catch((error: unknown) => console.error('[agent] history:', error))
      .finally(() => setReading(false))
  }
  return (
    <Alert variant="warning">
      <TriangleAlertIcon aria-hidden="true" />
      <AlertTitle>
        {gap === 'unreadable'
          ? 'Session history may be incomplete'
          : 'Earlier sessions cannot be shown'}
      </AlertTitle>
      <AlertDescription>
        {gap === 'unreadable'
          ? 'Holi could not read or save Codex and Pi history. Retry before leaving this vault to save recent sessions.'
          : 'The history of Codex and Pi sessions on this computer was damaged. Holi kept that file and started a new one.'}
      </AlertDescription>
      {gap === 'unreadable' && (
        <AlertAction>
          <Button variant="outline" size="sm" disabled={reading} onClick={retry}>
            Retry
          </Button>
        </AlertAction>
      )}
    </Alert>
  )
}

export function SessionHistory(): React.JSX.Element {
  const gap = useAtomValue(historyGapAtom)
  const rows = useAtomValue(sessionRowsAtom)
  const status = useAtomValue(sessionsStatusAtom)
  const query = useAtomValue(sessionQueryAtom)
  const filter = useAtomValue(sessionFilterAtom)
  const create = useSetAtom(newSessionAtom)
  const reload = useSetAtom(reloadSessionsAtom)
  const setQuery = useSetAtom(sessionQueryAtom)
  const setFilter = useSetAtom(sessionFilterAtom)
  const openKeys = useOpenKeys()
  const now = useNow()

  const visible = useAtomValue(historyRowsAtom)
  const groups = useMemo(() => groupRows(visible, now), [visible, now])
  const listed = rows.some((r) => r.item.archived !== true || filter.archived)

  return (
    <section aria-label="History" className="flex flex-col gap-4">
      <HistoryGapNotice />
      {status === 'error' ? (
        <div role="alert" className="flex items-center justify-between gap-2 px-2 type-label">
          Could not load the conversations.
          <Button size="xs" variant="outline" onClick={() => reload()}>
            Retry
          </Button>
        </div>
      ) : status === 'loading' && rows.length === 0 ? (
        <LoadingCards />
      ) : !listed ? (
        <Empty>
          <EmptyHeader>
            <EmptyTitle className="text-sm">
              {gap === null ? 'No conversations yet' : 'No conversations to show'}
            </EmptyTitle>
            <EmptyDescription className="text-xs">
              Start one and it works in this vault while you write. Holis and automations list their
              runs here too.
            </EmptyDescription>
          </EmptyHeader>
          <EmptyContent>
            <Button size="sm" onClick={() => void create()}>
              <MessageSquarePlusIcon aria-hidden="true" />
              New session
            </Button>
          </EmptyContent>
        </Empty>
      ) : visible.length === 0 ? (
        <div className="flex items-center justify-between gap-2 px-2 type-label">
          <span>
            No conversations match.
            {query.trim() !== '' && ' Press Enter to start a new session with this as the prompt.'}
          </span>
          <Button
            size="xs"
            variant="ghost"
            onClick={() => {
              setQuery('')
              setFilter(NO_FILTER)
            }}
          >
            Clear
          </Button>
        </div>
      ) : (
        <SessionCards groups={groups} now={now} openKeys={openKeys} closable={false} />
      )}
    </section>
  )
}
