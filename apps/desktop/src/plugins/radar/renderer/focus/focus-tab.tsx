/**
 * Focus (docs/features/radar.md, Focus): Radar's tab for working through
 * what needs the person now, and nothing else. On the left the projects and
 * their cases (`project-rail.tsx`), which narrow the rest to one; in the
 * middle the open tasks, a few at a time (`open-tasks.tsx`); at the top
 * right what came back from the agents (`returns.tsx`); at the bottom right
 * the chat, for adding and changing tasks: the scope's conversation and its
 * input, folded to its header while the scope has no conversation.
 */
import { useAtom, useAtomValue, useSetAtom } from 'jotai'
import { useMemo } from 'react'
import { cn } from '@/plugin-api'
import { Card } from '@/components/ui/card'
import { ScrollArea } from '@/components/ui/scroll-area'
import type { Item } from '../../shared/rank'
import type { ScopeId } from '../../shared/receipts'
import { ChatInput } from '../chat-input'
import { Conversation } from '../conversation'
import {
  chatTargetAtom,
  loadRadarAtom,
  newProjectAtom,
  radarAtom,
  radarErrorAtom,
  scopeAtom,
  shownSessionAtom,
} from '../state'
import { useScopeThread } from '../threads'
import { useScope } from '../use-scope'
import { OpenTasksColumn, useOpenTasks } from './open-tasks'
import { ProjectRail } from './project-rail'
import { Returns, useReturns } from './returns'
import { expandedTaskAtom, focusChatOpenAtom } from './state'

/** The chat at the bottom right: open while the scope has a conversation
 *  (or a command's terminal shows), until the person folds or opens it. */
function FocusChat({ expanded }: { expanded: Item | undefined }): React.JSX.Element {
  const thread = useScopeThread()
  const shownSession = useAtomValue(shownSessionAtom)
  const [chosen, setOpen] = useAtom(focusChatOpenAtom)
  const open = chosen ?? (thread.session !== null || shownSession !== null)
  return (
    <Card role="region" aria-label="Radar chat" className={cn(open ? 'min-h-0 flex-1' : 'mt-auto')}>
      <Conversation open={open} onOpenChange={setOpen} className="border-t-0" />
      <ChatInput place="focus" {...(expanded === undefined ? {} : { expanded })} />
    </Card>
  )
}

export function FocusTab(): React.JSX.Element {
  const radar = useAtomValue(radarAtom)
  const loadError = useAtomValue(radarErrorAtom)
  const reload = useSetAtom(loadRadarAtom)
  const newProject = useSetAtom(newProjectAtom)
  const setScope = useSetAtom(scopeAtom)
  const setTarget = useSetAtom(chatTargetAtom)
  const [expandedId, setExpanded] = useAtom(expandedTaskAtom)
  const { scopes, scope } = useScope()
  const returns = useReturns()
  // What came back takes no open slot until it is dismissed or opened.
  const returned = useMemo(
    () => new Set(returns.flatMap((r) => (r.itemId === undefined ? [] : [r.itemId]))),
    [returns],
  )
  const tasks = useOpenTasks(returned)
  const expanded = tasks?.shown.find((i) => i.id === expandedId) ?? tasks?.shown[0]

  const pick = (id: ScopeId): void => {
    setScope(id)
    setTarget({ to: 'next' })
    setExpanded(null)
  }

  return (
    <div className="flex min-h-0 flex-1">
      <div className="flex w-56 shrink-0 flex-col border-r border-divider">
        <ScrollArea className="min-h-0 flex-1">
          <div className="p-2">
            <ProjectRail
              scopes={radar === null ? null : scopes}
              chosen={scope.id}
              onPick={pick}
              error={radar === null ? loadError : null}
              onRetry={() => void reload()}
              onNewProject={() => newProject(true)}
            />
          </div>
        </ScrollArea>
      </div>
      <ScrollArea className="min-h-0 min-w-0 flex-1">
        <div className="mx-auto flex w-full max-w-xl flex-col gap-6 px-6 py-8">
          <OpenTasksColumn returned={returned} />
        </div>
      </ScrollArea>
      <div className="flex min-h-0 w-90 shrink-0 flex-col gap-4 p-4">
        <Returns returns={returns} />
        <FocusChat expanded={expanded} />
      </div>
    </div>
  )
}
