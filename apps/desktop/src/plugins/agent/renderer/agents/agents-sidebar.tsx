/**
 * The Agents mode's sidebar. Other plugins contribute their generic navigation
 * and sections; the agent's Inbox, History and Memory live with Sessions.
 */
import { useAtomValue } from 'jotai'
import { SidebarMenu } from '@/components/ui/sidebar'
import { agentsSlotsAtom } from '@/plugin-api'
import { SessionList } from '../sessions/session-list'

/** Where the agent's own sessions sit among the slots' sections. */
const SESSIONS_ORDER = 100

export function AgentsNavigation(): React.JSX.Element {
  const slots = useAtomValue(agentsSlotsAtom)
  const sections = slots.filter((slot) => (slot.order ?? 200) < SESSIONS_ORDER)

  return (
    <nav aria-label="Agents" className="flex flex-col gap-4 px-2" data-agents-navigation="">
      <SidebarMenu>
        {slots.map((slot) => (slot.nav === undefined ? null : <slot.nav key={slot.plugin} />))}
      </SidebarMenu>
      {sections.map((slot) =>
        slot.sidebar === undefined ? null : <slot.sidebar key={slot.plugin} />,
      )}
    </nav>
  )
}

export function AgentsSidebar(): React.JSX.Element {
  const slots = useAtomValue(agentsSlotsAtom)
  const after = slots.filter((slot) => (slot.order ?? 200) >= SESSIONS_ORDER)

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-4 px-2 pb-2" data-agents-sidebar="">
      <SessionList />
      {after.map((slot) =>
        slot.sidebar === undefined ? null : <slot.sidebar key={slot.plugin} />,
      )}
    </div>
  )
}
