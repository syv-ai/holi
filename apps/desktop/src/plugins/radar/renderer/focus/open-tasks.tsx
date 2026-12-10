/**
 * Focus's middle column (docs/features/radar.md, Focus): the open tasks, at
 * most `OPEN_SLOTS`, in priority order, and one quiet line saying how many
 * wait for a slot. The first is expanded until another is chosen. A task
 * sent leaves its slot at once, and the next one rises into the freed slot:
 * the view's one entrance. Props only for the list; the column wires it.
 */
import { useAtom, useAtomValue, useSetAtom } from 'jotai'
import { useEffect, useState } from 'react'
import { Skeleton } from '@/components/ui/skeleton'
import { EmptyState, ErrorState } from '@/composites/empty-state'
import { openTasksOf, OPEN_SLOTS, type OpenTasks } from '../../shared/focus'
import type { Item } from '../../shared/rank'
import { commandsAtom, loadRadarAtom, newTaskAtom, radarAtom, radarErrorAtom } from '../state'
import { useScope } from '../use-scope'
import { expandedTaskAtom, useSent } from './state'
import { TaskCard } from './task-card'
import { useStepAction } from './use-flow'
import { useGoToPlace, useOpenPreview, useOpenTask, useSendTask } from './use-send'

/** The open tasks in the chosen scope, less what came back (`returned`). */
export function useOpenTasks(returned: ReadonlySet<string>): OpenTasks | null {
  const radar = useAtomValue(radarAtom)
  const commands = useAtomValue(commandsAtom)
  const { shows, placeOf } = useScope()
  const { sent } = useSent()
  if (radar === null) return null
  const busy = new Set(commands.flatMap((c) => (c.itemId === undefined ? [] : [c.itemId])))
  return openTasksOf(radar, { shows: (id) => shows(placeOf(id)), sent, returned, busy })
}

/** Where a task lives, in words: its project and its case ("Holi ·
 *  Login"), either alone, or null with neither. */
function useWhere(): (item: Item) => string | null {
  const radar = useAtomValue(radarAtom)
  return (item) => {
    const kase = radar?.cases.find((c) => !c.done && c.open.some((i) => i.id === item.id))
    const parts = [item.project, kase?.title].filter((p) => p !== undefined)
    return parts.length === 0 ? null : parts.join(' · ')
  }
}

/** The tasks that came into a slot after the column first showed, so each
 *  rises in once; what showed at first is simply there. */
function useArrived(ids: readonly string[]): (id: string) => boolean {
  const [seen, setSeen] = useState<{
    known: ReadonlySet<string>
    arrived: ReadonlySet<string>
  } | null>(null)
  const key = ids.join('\n')
  useEffect(() => {
    const now = key === '' ? [] : key.split('\n')
    setSeen((s) => {
      if (s === null) return { known: new Set(now), arrived: new Set() }
      const fresh = now.filter((id) => !s.known.has(id))
      if (fresh.length === 0) return s
      return { known: new Set([...s.known, ...fresh]), arrived: new Set([...s.arrived, ...fresh]) }
    })
  }, [key])
  return (id) => seen !== null && (seen.arrived.has(id) || !seen.known.has(id))
}

function Loading(): React.JSX.Element {
  return (
    <div role="status" aria-label="Loading the open tasks" className="flex flex-col gap-4">
      {Array.from({ length: OPEN_SLOTS }, (_, n) => (
        <Skeleton key={n} className="h-24 w-full" />
      ))}
    </div>
  )
}

export function OpenTasksColumn({
  returned,
}: {
  returned: ReadonlySet<string>
}): React.JSX.Element {
  const radar = useAtomValue(radarAtom)
  const error = useAtomValue(radarErrorAtom)
  const reload = useSetAtom(loadRadarAtom)
  const newTask = useSetAtom(newTaskAtom)
  const [expandedId, setExpanded] = useAtom(expandedTaskAtom)
  const { scope } = useScope()
  const tasks = useOpenTasks(returned)
  const where = useWhere()
  const send = useSendTask()
  const open = useOpenTask()
  const act = useStepAction()
  const goTo = useGoToPlace()
  const openPreview = useOpenPreview()
  const arrived = useArrived(tasks?.shown.map((i) => i.id) ?? [])

  if (radar === null && error !== null) {
    return (
      <ErrorState title="Radar could not be read" message={error} onRetry={() => void reload()} />
    )
  }
  if (tasks === null) return <Loading />
  if (tasks.shown.length === 0) {
    return (
      <EmptyState
        title="Nothing needs you right now"
        action={{
          label: 'New task',
          onClick: () => newTask(scope.kind === 'project' ? { project: scope.title } : {}),
        }}
      />
    )
  }
  const expanded = tasks.shown.find((i) => i.id === expandedId)?.id ?? tasks.shown[0]?.id ?? null
  return (
    <section aria-label="Open tasks" className="flex flex-col gap-4">
      <div role="list" className="flex flex-col gap-4">
        {tasks.shown.map((item) => (
          <TaskCard
            key={item.id}
            item={item}
            where={where(item)}
            expanded={item.id === expanded}
            arrived={arrived(item.id)}
            onExpand={() => setExpanded(item.id)}
            onOpen={() => open(item)}
            onSend={(word) => void send(item, word)}
            onAct={() => act(item)}
            onPlace={() => void goTo(item)}
            onPreview={() => openPreview(item)}
          />
        ))}
      </div>
      {tasks.waiting > 0 && (
        <p role="status" className="text-center text-xs text-muted-foreground">
          {tasks.waiting} more {tasks.waiting === 1 ? 'waits' : 'wait'} for a slot
        </p>
      )}
    </section>
  )
}
