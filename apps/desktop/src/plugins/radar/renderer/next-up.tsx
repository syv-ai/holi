/**
 * Next up (docs/features/radar.md, Next up): atop the Radar chat docked
 * beside the board, the one item to take now in the chosen scope, with
 * everything that can be done to it (send it to an agent or a Dash task,
 * snooze, close), and where the ball is across everything open. The arrows
 * step through the queue: today's plan, then Now, then Next. Above the
 * card, the project it is in and its case, if any, which opens the case's
 * sheet, and "This is wrong", which begins a correction in the input. An
 * item picked elsewhere that is not in the queue is shown here in its place
 * until the person goes back to the queue. The chat's input
 * (`chat-input.tsx`) is about the item shown here.
 */
import { useAtom, useAtomValue, useSetAtom } from 'jotai'
import { Briefcase, ChevronLeft, ChevronRight, FolderKanban } from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { ItemGroup } from '@/components/ui/item'
import { IconButton } from '@/composites/icon-button'
import { ballCounts } from '../shared/next-up'
import { viewItems, type Item } from '../shared/rank'
import { RadarRow, useSayWrong } from './radar-row'
import { chatTargetAtom, newTaskAtom, radarAtom, shownCaseAtom } from './state'
import { useScope } from './use-scope'
import { useNextUp } from './use-next-up'

/** The project the item is in and the open case it is part of, if any. */
function WhereItBelongs({ item }: { item: Item }): React.JSX.Element {
  const radar = useAtomValue(radarAtom)
  const showCase = useSetAtom(shownCaseAtom)
  const sayWrong = useSayWrong()
  const kase = radar?.cases.find((c) => !c.done && c.open.some((i) => i.id === item.id))
  return (
    <div role="group" aria-label="Where it belongs" className="flex min-w-0 items-center gap-2">
      <span className="flex min-w-0 items-center gap-1 text-sm font-medium">
        <FolderKanban aria-hidden className="size-4 shrink-0 text-muted-foreground" />
        <span className="truncate">{item.project ?? 'No project'}</span>
      </span>
      {kase !== undefined && (
        <Button
          variant="text"
          size="inline"
          aria-label={`Case: ${kase.title}`}
          onClick={() => showCase(kase.path)}
          className="min-w-0 text-sm text-muted-foreground hover:text-primary"
        >
          <Briefcase aria-hidden />
          <span className="truncate">{kase.title}</span>
        </Button>
      )}
      <Button
        variant="text"
        size="inline"
        onClick={() => sayWrong(item)}
        className="ml-auto shrink-0 text-xs text-muted-foreground hover:text-primary"
      >
        This is wrong
      </Button>
    </div>
  )
}

export function NextUp(): React.JSX.Element | null {
  const radar = useAtomValue(radarAtom)
  const newTask = useSetAtom(newTaskAtom)
  const [target, setTarget] = useAtom(chatTargetAtom)
  const { queue, at, item: next, step } = useNextUp()
  const { shows, placeOf } = useScope()
  if (radar === null) return null
  // An open item picked outside the queue stands in for Next up's.
  const picked =
    target.to === 'item' && !queue.some((i) => i.id === target.itemId)
      ? viewItems(radar.view).find((i) => i.id === target.itemId)
      : undefined
  const item = picked ?? next
  // Where the ball is in the chosen scope, as the queue is.
  const ball = ballCounts(radar.view, (i) => shows(placeOf(i.id)))
  return (
    <section
      aria-label="Next up"
      className="flex shrink-0 flex-col gap-2 border-b border-divider p-3"
    >
      <div className="flex items-center gap-1">
        <h3 className="text-sm font-medium">{picked === undefined ? 'Next up' : 'Picked'}</h3>
        {picked !== undefined ? (
          <Button variant="ghost" size="xs" onClick={() => setTarget({ to: 'next' })}>
            Back to next up
          </Button>
        ) : (
          queue.length > 0 && (
            <span className="text-xs text-muted-foreground tabular-nums">
              {at + 1} of {queue.length}
            </span>
          )
        )}
        <div className="ml-auto flex items-center">
          <IconButton
            label="The one before"
            disabled={at === 0}
            onClick={() => step(queue[at - 1]?.id ?? null)}
          >
            <ChevronLeft aria-hidden />
          </IconButton>
          <IconButton
            label="The one after"
            disabled={at >= queue.length - 1}
            onClick={() => step(queue[at + 1]?.id ?? null)}
          >
            <ChevronRight aria-hidden />
          </IconButton>
        </div>
      </div>
      <div className="flex flex-wrap gap-1" role="status" aria-label="Where the ball is">
        <Badge variant="secondary">{ball.onMe} on you</Badge>
        {ball.asked > 0 && (
          <Badge variant="warning">
            {ball.asked} {ball.asked === 1 ? 'agent asks' : 'agents ask'}
          </Badge>
        )}
        {ball.agents > 0 && (
          <Badge variant="info">
            {ball.agents} {ball.agents === 1 ? 'agent working' : 'agents working'}
          </Badge>
        )}
        <Badge variant="secondary">{ball.others} with others</Badge>
      </div>
      {item === undefined ? (
        <div className="flex items-center gap-2">
          <p className="text-sm text-muted-foreground">Nothing is on you right now.</p>
          <Button variant="outline" size="xs" onClick={() => newTask({})}>
            New task
          </Button>
        </div>
      ) : (
        <>
          <WhereItBelongs item={item} />
          <ItemGroup role="list">
            <RadarRow key={item.id} item={item} card />
          </ItemGroup>
        </>
      )}
    </section>
  )
}
