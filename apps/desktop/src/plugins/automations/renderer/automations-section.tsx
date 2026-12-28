import { useAtomValue, useSetAtom } from 'jotai'
import { Zap } from 'lucide-react'
import { automationsAtom, openAutomationAtom, selectAutomationAtom } from './state'
import { SidebarNavItem } from '@/composites/sidebar-nav-item'
import { AUTOMATIONS_READY } from '../info'

export function AutomationsSection(): React.JSX.Element {
  const open = useAtomValue(openAutomationAtom)
  const select = useSetAtom(selectAutomationAtom)
  const active = useAtomValue(automationsAtom).filter((a) => a.status === 'on').length
  if (!AUTOMATIONS_READY) return <SidebarNavItem icon={Zap} label="Automations" inProgress />
  return (
    <SidebarNavItem
      icon={Zap}
      label="Automations"
      current={open !== null}
      count={active}
      countLabel="on"
      onClick={() => select('list')}
    />
  )
}

export function AutomationWaits(): React.JSX.Element | null {
  const waiting = useAtomValue(automationsAtom).filter((a) => a.runStatusUnknown)
  if (waiting.length === 0) return null
  return (
    <div
      role="status"
      className="max-h-32 shrink-0 overflow-y-auto px-4 py-2 type-caption wrap-anywhere"
    >
      {waiting.map((a) => (
        <p key={a.path}>
          <strong>{a.name}</strong> is waiting for Holi to confirm the previous run ended.
        </p>
      ))}
    </div>
  )
}
