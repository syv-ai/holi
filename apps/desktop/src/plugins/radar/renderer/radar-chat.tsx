/**
 * The Radar chat (docs/features/radar.md, Ask Radar): one assistant session
 * per vault on Radar's right, which stays whatever is asked of it, so the
 * person never loses the conversation they were having about their work.
 * Folded, it is a rail with a button to open it; open, the session's own
 * terminal (the agent's session UI, through the agent service's `Window`);
 * wide, the same at twice the room. New chat starts a fresh session.
 *
 * Ask Radar's field atop the Overview sends into it (`useRadarChat`): the
 * next turn of the session that is there, or a new one, briefed, when none
 * is.
 */
import { atom, useAtom, useAtomValue, useSetAtom } from 'jotai'
import {
  Maximize2,
  MessageSquare,
  Minimize2,
  PanelRightClose,
  PanelRightOpen,
  SquarePen,
} from 'lucide-react'
import { toast } from 'sonner'
import { activeRemoteAtom, cn, useAgentService, type AgentSessionRow } from '@/plugin-api'
import { Badge } from '@/components/ui/badge'
import { EmptyState } from '@/composites/empty-state'
import { IconButton } from '@/composites/icon-button'
import { PanelHeader } from '@/composites/panel-header'
import { assistantPrompt, OVERVIEW } from './assistant'
import { chatSessionsAtom, chatSizeAtom } from './state'

const NO_ROWS = atom<readonly AgentSessionRow[]>([])

/** The chat's session in this vault while it runs, and how to send to it. */
export function useRadarChat(): {
  /** Null with no agent part: the chat and the field are not offered. */
  available: boolean
  session: AgentSessionRow | null
  /** Send an ask: the session's next turn, or a new session's first. */
  ask: (text: string) => Promise<boolean>
  /** Forget this session and start a new one with an overview. */
  fresh: () => Promise<boolean>
} {
  const agent = useAgentService()
  const remote = useAtomValue(activeRemoteAtom)
  const [sessions, setSessions] = useAtom(chatSessionsAtom)
  const setSize = useSetAtom(chatSizeAtom)
  const rows = useAtomValue(agent?.sessions ?? NO_ROWS)
  const id = remote === null ? undefined : sessions[remote]
  const session = rows.find((r) => r.id === id) ?? null

  const begin = async (ask: string): Promise<boolean> => {
    if (agent === null || remote === null) return false
    const res = await agent.begin({ name: 'Radar chat', prompt: assistantPrompt(ask) })
    if (!res.ok) {
      toast(`Could not start the chat: ${res.message}`)
      return false
    }
    setSessions((s) => ({ ...s, [remote]: res.session }))
    setSize((s) => (s === 'folded' ? 'open' : s))
    return true
  }

  const ask = async (text: string): Promise<boolean> => {
    const said = text.trim() === '' ? OVERVIEW : text.trim()
    if (agent === null) return false
    if (session === null) return begin(said)
    const res = await agent.message({ session: session.id, text: said })
    if (!res.ok) {
      toast(`Could not send it: ${res.message}`)
      return false
    }
    setSize((s) => (s === 'folded' ? 'open' : s))
    return true
  }

  return { available: agent !== null, session, ask, fresh: () => begin(OVERVIEW) }
}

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
      {session === null ? (
        <EmptyState
          icon={MessageSquare}
          title="Ask Radar here"
          description="One chat that stays beside your work: sum up, tidy up, or ask what needs you now."
          action={{ label: 'Start with an overview', onClick: () => void fresh() }}
        />
      ) : (
        <div className="flex min-h-0 flex-1 flex-col">
          <Window session={session.id} />
        </div>
      )}
    </aside>
  )
}
