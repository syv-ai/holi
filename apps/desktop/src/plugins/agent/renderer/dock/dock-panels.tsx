/**
 * The dock's menu: one panel behind its ⋯ for what is not the everyday task.
 * What needs you (Inbox), every conversation (History), and the rest (More:
 * Memory, and what other plugins add through the Agents slot, Automations and
 * Holis). What is picked in one opens as a tab.
 */
import { useAtomValue, useSetAtom } from 'jotai'
import { BrainIcon, XIcon } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { LiquidButton, LiquidCount, LiquidGlass } from '@/components/ui/liquid-metal'
import { SidebarMenu } from '@/components/ui/sidebar'
import { SidebarNavItem } from '@/composites/sidebar-nav-item'
import { agentsSlotsAtom, useNow } from '@/plugin-api'
import { InboxEntries } from '../agents/inbox-entries'
import { SessionCard } from '../sessions/session-card'
import { SessionSearch } from '../sessions/session-filters'
import { SessionHistory } from '../sessions/session-list'
import { inboxCountAtom } from '../state/agents-status'
import { agentsViewAtom } from '../state/agents-view'
import { inboxAtom } from '../state/inbox'
import { openSessionRowAtom, sessionRowsAtom } from '../state/session-list'
import { agentSessionsAtom } from '../state/sessions'
import type { DockPanelView } from './state'

const LABELS: Record<DockPanelView, string> = { inbox: 'Inbox', history: 'History', more: 'More' }

export function DockPanel({
  view,
  onView,
  onClose,
}: {
  view: DockPanelView
  onView: (view: DockPanelView) => void
  onClose: () => void
}): React.JSX.Element {
  const inbox = useAtomValue(inboxCountAtom)
  const tab = (id: DockPanelView) => ({ 'aria-pressed': view === id, onClick: () => onView(id) })
  return (
    <LiquidGlass role="dialog" aria-label={LABELS[view]} data-slot="dock-panel">
      <div data-slot="dock-panel-head">
        <div role="group" aria-label="Show" className="me-auto flex items-center gap-1">
          <LiquidButton
            {...tab('inbox')}
            aria-label={inbox > 0 ? `Inbox, ${inbox} need you` : 'Inbox'}
          >
            Inbox
            {inbox > 0 && <LiquidCount alert>{inbox}</LiquidCount>}
          </LiquidButton>
          <LiquidButton {...tab('history')}>History</LiquidButton>
          <LiquidButton {...tab('more')}>More</LiquidButton>
        </div>
        <Button variant="ghost" size="icon-xs" aria-label="Close" onClick={onClose}>
          <XIcon aria-hidden="true" />
        </Button>
      </div>
      <div data-slot="dock-panel-body">
        {view === 'inbox' ? <Inbox /> : view === 'history' ? <History /> : <More />}
      </div>
    </LiquidGlass>
  )
}

/** What needs you: the sessions waiting on a prompt or a question, what the
 *  agents told you, and what other plugins add. */
function Inbox(): React.JSX.Element {
  const sessions = useAtomValue(agentSessionsAtom)
  const rows = useAtomValue(sessionRowsAtom)
  const slots = useAtomValue(agentsSlotsAtom)
  const count = useAtomValue(inboxCountAtom)
  const entries = useAtomValue(inboxAtom).entries.length
  const openRow = useSetAtom(openSessionRowAtom)
  const now = useNow()
  const ids = new Set(sessions.filter((s) => s.state === 'needs-you').map((s) => s.id))
  const waiting = rows.filter((r) => r.item.jobId !== undefined && ids.has(r.item.jobId))
  if (count === 0 && entries === 0) {
    return <p className="px-1 text-xs text-muted-foreground">Nothing needs you.</p>
  }
  return (
    <div className="flex flex-col gap-5">
      {waiting.length > 0 && (
        <section aria-label="Sessions waiting on you" className="flex flex-col gap-2">
          <h2 className="px-1 text-xs font-medium text-muted-foreground">Waiting on you</h2>
          <div className="flex flex-col gap-1">
            {waiting.map((row) => (
              <SessionCard
                key={row.item.key}
                row={row}
                now={now}
                focusable
                onFocus={() => {}}
                onOpen={() => void openRow(row.item)}
              />
            ))}
          </div>
        </section>
      )}
      <InboxEntries />
      {slots.map((slot) => (slot.inbox === undefined ? null : <slot.inbox key={slot.plugin} />))}
    </div>
  )
}

/** Every conversation and run, by day, under its search. */
function History(): React.JSX.Element {
  return (
    <div className="flex flex-col gap-3">
      <SessionSearch />
      <SessionHistory />
    </div>
  )
}

/** Memory, then what other plugins add: their rows (Automations), then their
 *  sections (Holis). */
function More(): React.JSX.Element {
  const slots = useAtomValue(agentsSlotsAtom)
  const setView = useSetAtom(agentsViewAtom)
  const view = useAtomValue(agentsViewAtom)
  return (
    <div className="flex flex-col gap-4">
      <SidebarMenu>
        <SidebarNavItem
          icon={BrainIcon}
          label="Memory"
          current={view.kind === 'memory'}
          onClick={() => setView({ kind: 'memory' })}
        />
        {slots.map((slot) => (slot.nav === undefined ? null : <slot.nav key={slot.plugin} />))}
      </SidebarMenu>
      {slots.map((slot) =>
        slot.sidebar === undefined ? null : <slot.sidebar key={slot.plugin} />,
      )}
    </div>
  )
}
