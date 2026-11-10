/**
 * The agent's part of the dock's status tray (docs/features/dock.md): New
 * task, the one thing done there all day, as a button of its own, and the
 * Inbox with how many wait on you, which opens the panel that also holds
 * History and the rest. The cards they open are drawn over the page by
 * `agent-dock.tsx`.
 */
import { useAtom, useAtomValue } from 'jotai'
import { InboxIcon, PlusIcon } from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { StatusBarItem, usePluginSetting } from '@/plugin-api'
import { AGENT_INFO } from '../../info'
import { inboxCountAtom } from '../state/agents-status'
import { dockChatAtom, dockPanelAtom } from './state'

export function AgentTray(): React.JSX.Element | null {
  const enabled = usePluginSetting(AGENT_INFO, 'dock') !== false
  const [chat, setChat] = useAtom(dockChatAtom)
  const [panel, setPanel] = useAtom(dockPanelAtom)
  const inbox = useAtomValue(inboxCountAtom)
  if (!enabled) return null
  return (
    <span data-slot="agent-tray" className="flex items-center gap-1">
      <Tooltip>
        <TooltipTrigger asChild>
          <Button
            variant="secondary"
            size="sm"
            aria-keyshortcuts="Meta+J"
            aria-pressed={chat?.kind === 'new'}
            onClick={() => {
              setPanel(null)
              setChat((c) => (c?.kind === 'new' ? null : { kind: 'new' }))
            }}
          >
            <PlusIcon aria-hidden="true" />
            New task
          </Button>
        </TooltipTrigger>
        <TooltipContent side="top">Describe a task for an agent (⌘J)</TooltipContent>
      </Tooltip>
      <StatusBarItem
        tooltip={
          inbox > 0 ? `Inbox: ${inbox} need you. Also History and more` : 'Inbox, History and more'
        }
        label={inbox > 0 ? `Inbox, ${inbox} need you` : 'Inbox'}
        pressed={panel !== null}
        aria-haspopup="dialog"
        onClick={() => {
          setChat(null)
          setPanel((p) => (p === null ? 'inbox' : null))
        }}
      >
        <InboxIcon aria-hidden="true" />
        {inbox > 0 ? (
          <Badge aria-hidden="true" variant="warning-light">
            {inbox}
          </Badge>
        ) : null}
      </StatusBarItem>
    </span>
  )
}
