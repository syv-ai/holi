/**
 * The chosen scope's conversation (docs/features/radar.md, Ask Radar): the
 * session's own terminal (the agent service's `Window`), the agent's
 * session UI, which Holi draws around and never redraws. It folds to its
 * header; whoever shows it says whether it is open. A command that waits
 * for a permission is offered in its header, and shown here in the
 * conversation's place while the person answers it.
 */
import { useAtom, useAtomValue } from 'jotai'
import { ChevronDown, ChevronRight, SquarePen } from 'lucide-react'
import { cn, useAgentService, type AgentSessionRow } from '@/plugin-api'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import { IconButton } from '@/composites/icon-button'
import { commandsAtom, shownSessionAtom } from './state'
import { useScopeThread, useSessionRows } from './threads'
import { useScope } from './use-scope'

const STATE_LABEL: Record<AgentSessionRow['state'], string> = {
  'needs-you': 'Needs you',
  working: 'Working',
  idle: 'Ready',
}

function StateBadge({ row }: { row: AgentSessionRow }): React.JSX.Element {
  return (
    <span role="status" aria-label="Chat state">
      <Badge variant={row.state === 'needs-you' ? 'warning' : 'secondary'}>
        {STATE_LABEL[row.state]}
      </Badge>
    </span>
  )
}

export function Conversation({
  open,
  onOpenChange,
  className,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  className?: string
}): React.JSX.Element | null {
  const agent = useAgentService()
  const thread = useScopeThread()
  const rows = useSessionRows()
  const { scope } = useScope()
  const commands = useAtomValue(commandsAtom)
  const [shownId, setShown] = useAtom(shownSessionAtom)
  if (agent === null) return null
  const Window = agent.Window
  const command = shownId === null ? null : (rows.find((r) => r.id === shownId) ?? null)
  const shown = command ?? thread.session
  const about = scope.kind === 'all' ? 'all your work' : scope.title
  // A command that asks a permission, offered while another thing shows.
  const asking = commands.find((c) => c.seen === 'needs-you' && c.id !== shownId)
  const setOpen = onOpenChange

  return (
    // Open, it takes what the column has left, never less than a few lines;
    // folded, its header alone.
    <div
      className={cn(
        'flex flex-col border-t border-divider',
        open ? 'min-h-24 flex-1' : 'min-h-0 shrink-0',
        className,
      )}
    >
      <Collapsible open={open} onOpenChange={setOpen} className="flex min-h-0 flex-1 flex-col">
        <div className="flex shrink-0 items-center gap-1 px-2 py-1">
          <CollapsibleTrigger asChild>
            <Button variant="ghost" size="xs" className="min-w-0">
              {open ? <ChevronDown aria-hidden /> : <ChevronRight aria-hidden />}
              <span className="truncate">
                {command === null ? `Conversation about ${about}` : `A command: ${command.name}`}
              </span>
            </Button>
          </CollapsibleTrigger>
          {shown !== null && <StateBadge row={shown} />}
          <div className="ml-auto flex items-center">
            {asking !== undefined && (
              <Button
                variant="outline"
                size="xs"
                onClick={() => {
                  setShown(asking.id)
                  setOpen(true)
                }}
              >
                A command asks your permission
              </Button>
            )}
            {command !== null && (
              <Button variant="ghost" size="xs" onClick={() => setShown(null)}>
                Back to the conversation
              </Button>
            )}
            <IconButton
              label="New conversation"
              onClick={() => {
                setOpen(true)
                void thread.fresh()
              }}
            >
              <SquarePen aria-hidden />
            </IconButton>
          </div>
        </div>
        <CollapsibleContent className="flex min-h-0 flex-1 flex-col overflow-hidden">
          {shown === null ? (
            // One line, so it fits the few lines the conversation may have.
            <div role="status" className="flex flex-wrap items-center gap-2 px-3 py-2">
              <p className="text-xs text-muted-foreground">
                No conversation about {about} yet. Type below with no item picked, or
              </p>
              <Button variant="outline" size="xs" onClick={() => void thread.fresh()}>
                Start with an overview
              </Button>
            </div>
          ) : (
            <div className="flex min-h-0 flex-1 flex-col">
              <Window session={shown.id} />
            </div>
          )}
        </CollapsibleContent>
      </Collapsible>
    </div>
  )
}
