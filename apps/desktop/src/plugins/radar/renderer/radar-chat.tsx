/**
 * The Radar chat (docs/features/radar.md, Ask Radar): one assistant session
 * per vault on Radar's right, which stays whatever is asked of it, so the
 * person never loses the conversation they were having about their work.
 * Folded, it is a rail with a button to open it; open, the session's own
 * terminal (the agent's session UI, through the agent service's `Window`);
 * wide, the same at twice the room. New chat starts a fresh session.
 *
 * Atop it stands what is next (`next-up.tsx`), so the person always sees
 * what to take and where the ball is. With no session yet, Ask Radar's
 * field at its foot starts one (`ask-radar.tsx`); after that the session's
 * own terminal is the field.
 */
import { useAtom } from 'jotai'
import {
  Maximize2,
  MessageSquare,
  Minimize2,
  PanelRightClose,
  PanelRightOpen,
  SquarePen,
} from 'lucide-react'
import { cn, useAgentService, type AgentSessionRow } from '@/plugin-api'
import { Badge } from '@/components/ui/badge'
import { EmptyState } from '@/composites/empty-state'
import { IconButton } from '@/composites/icon-button'
import { PanelHeader } from '@/composites/panel-header'
import { AskRadar } from './ask-radar'
import { useRadarChat } from './chat-session'
import { NextUp } from './next-up'
import { chatSizeAtom } from './state'

const STATE_LABEL: Record<AgentSessionRow['state'], string> = {
  'needs-you': 'Needs you',
  working: 'Working',
  idle: 'Ready',
}

export function RadarChat(): React.JSX.Element | null {
  const agent = useAgentService()
  const [size, setSize] = useAtom(chatSizeAtom)
  const { available, session, fresh } = useRadarChat()
  if (!available || agent === null) return null
  const Window = agent.Window

  if (size === 'folded') {
    return (
      <aside
        aria-label="Radar chat"
        className="flex shrink-0 flex-col items-center gap-2 border-l border-divider py-2"
      >
        <IconButton label="Open the Radar chat" tooltipSide="left" onClick={() => setSize('open')}>
          <PanelRightOpen aria-hidden />
        </IconButton>
        {session?.state === 'needs-you' && (
          <IconButton
            label="The Radar chat needs you"
            tooltipSide="left"
            onClick={() => setSize('open')}
          >
            <MessageSquare aria-hidden className="text-warning" />
          </IconButton>
        )}
      </aside>
    )
  }

  return (
    <aside
      aria-label="Radar chat"
      className={cn(
        'flex min-h-0 shrink-0 flex-col border-l border-divider',
        size === 'wide' ? 'w-1/2' : 'w-md',
      )}
    >
      <PanelHeader
        actions={[
          { icon: SquarePen, label: 'New chat', onSelect: () => void fresh() },
          size === 'wide'
            ? { icon: Minimize2, label: 'Make the chat narrower', onSelect: () => setSize('open') }
            : { icon: Maximize2, label: 'Make the chat wider', onSelect: () => setSize('wide') },
        ]}
        close={{
          icon: PanelRightClose,
          label: 'Fold the chat away',
          onSelect: () => setSize('folded'),
        }}
      >
        <div className="flex min-w-0 items-center gap-2 text-sm">
          <span className="truncate font-medium">Radar chat</span>
          {session !== null && (
            <Badge variant={session.state === 'needs-you' ? 'warning' : 'secondary'}>
              {STATE_LABEL[session.state]}
            </Badge>
          )}
        </div>
      </PanelHeader>
      <NextUp />
      {session === null ? (
        <>
          <EmptyState
            icon={MessageSquare}
            title="Ask Radar here"
            description="One chat that stays beside your work: sum up, tidy up, or ask what needs you now."
            action={{ label: 'Start with an overview', onClick: () => void fresh() }}
          />
          <div className="border-t border-divider p-3">
            <AskRadar />
          </div>
        </>
      ) : (
        <div className="flex min-h-0 flex-1 flex-col">
          <Window session={session.id} />
        </div>
      )}
    </aside>
  )
}
