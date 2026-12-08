/**
 * One open task in Focus (docs/features/radar.md, Focus): its title, which
 * opens it where it lives; one line of why it is open (whose turn, who
 * waits, how long); its project and case; Send, the card's one primary
 * button, at its top right; and the rest behind one menu. Expanded, it has
 * a field for a word to send with it, where Enter sends. A collapsed card
 * expands when it is clicked or reached by the keyboard.
 */
import { useAtomValue, useSetAtom } from 'jotai'
import { ArrowUpRight, MoreHorizontal } from 'lucide-react'
import { useState } from 'react'
import { toast } from 'sonner'
import { activeRemoteAtom, cn } from '@/plugin-api'
import { Button } from '@/components/ui/button'
import {
  Card,
  CardAction,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@/components/ui/card'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { InputGroup, InputGroupInput } from '@/components/ui/input-group'
import { IconButton } from '@/composites/icon-button'
import type { Item } from '../../shared/rank'
import { radarCap } from '../radar-cap'
import { useSayWrong } from '../radar-row'
import { doneNoteAtom, message, radarAtom, shownItemAtom } from '../state'
import { useUndoToast } from '../undo-toast'
import { useScope } from '../use-scope'

const SNOOZES = [
  { label: 'For 3 hours', until: '3h' },
  { label: 'Until tomorrow', until: 'tomorrow' },
  { label: 'Until Monday', until: 'monday' },
  { label: 'Until next week', until: 'next-week' },
] as const

type Act = { verb: 'snooze'; until: string } | { verb: 'done' } | { verb: 'drop' }

const SAID: Readonly<Record<Act['verb'], string>> = {
  snooze: 'Snoozed',
  done: 'Done',
  drop: 'Dropped',
}

/** Snooze, close or drop a task as the person's own change, then say so
 *  with Undo. */
function useAct(): (item: Item, act: Act) => Promise<void> {
  const remote = useAtomValue(activeRemoteAtom)
  const setRadar = useSetAtom(radarAtom)
  const undoToast = useUndoToast()
  const { placeOf } = useScope()
  return async (item, act) => {
    if (remote === null) return
    const said = { id: item.id, by: 'you' as const, scope: placeOf(item.id) }
    try {
      setRadar(
        act.verb === 'snooze'
          ? await radarCap.snooze(remote, { ...said, until: act.until })
          : act.verb === 'done'
            ? await radarCap.done(remote, said)
            : await radarCap.drop(remote, said),
      )
      void undoToast(SAID[act.verb], item.id, item.title)
    } catch (e) {
      toast(`Could not do that: ${message(e)}`)
    }
  }
}

/** Everything else that can be done to a task, quietly, in one menu. */
function MoreMenu({ item }: { item: Item }): React.JSX.Element {
  const act = useAct()
  const sayWrong = useSayWrong()
  const doneNote = useSetAtom(doneNoteAtom)
  const show = useSetAtom(shownItemAtom)
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <IconButton label={`More for ${item.title}`}>
          <MoreHorizontal aria-hidden />
        </IconButton>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        <DropdownMenuSub>
          <DropdownMenuSubTrigger>Snooze</DropdownMenuSubTrigger>
          <DropdownMenuSubContent>
            {SNOOZES.map((s) => (
              <DropdownMenuItem
                key={s.until}
                onSelect={() => void act(item, { verb: 'snooze', until: s.until })}
              >
                {s.label}
              </DropdownMenuItem>
            ))}
          </DropdownMenuSubContent>
        </DropdownMenuSub>
        <DropdownMenuItem onSelect={() => void act(item, { verb: 'done' })}>Done</DropdownMenuItem>
        <DropdownMenuItem onSelect={() => doneNote(item)}>Close with a note…</DropdownMenuItem>
        <DropdownMenuItem onSelect={() => sayWrong(item)}>This is wrong…</DropdownMenuItem>
        <DropdownMenuItem onSelect={() => show(item.id)}>Everything about it</DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuItem variant="destructive" onSelect={() => void act(item, { verb: 'drop' })}>
          Not mine: never show it
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

export function TaskCard({
  item,
  where,
  expanded,
  arrived,
  onExpand,
  onOpen,
  onSend,
}: {
  item: Item
  /** Its project, and its case when it is in one. */
  where: string
  expanded: boolean
  /** It came into a freed slot: it rises in, once. */
  arrived: boolean
  onExpand: () => void
  /** Open it where it lives, without sending it. */
  onOpen: () => void
  /** Send it, with the person's word (maybe empty). */
  onSend: (word: string) => void
}): React.JSX.Element {
  const [word, setWord] = useState('')
  const send = () => onSend(word)
  return (
    <div
      role="listitem"
      aria-label={item.title}
      data-expanded={expanded ? '' : undefined}
      className={cn(arrived && 'motion-in-rise')}
      onClick={expanded ? undefined : onExpand}
      onFocus={expanded ? undefined : onExpand}
    >
      <Card>
        <CardHeader>
          <CardTitle>
            <Button
              type="button"
              variant="text"
              size="inline"
              onClick={onOpen}
              className="text-start hover:text-primary"
            >
              <span className="line-clamp-2">{item.title}</span>
            </Button>
          </CardTitle>
          <CardDescription>{item.reason}</CardDescription>
          <CardAction>
            <div className="flex items-center gap-1">
              <MoreMenu item={item} />
              <IconButton label={`Send ${item.title}`} variant="default" onClick={send}>
                <ArrowUpRight aria-hidden />
              </IconButton>
            </div>
          </CardAction>
        </CardHeader>
        <CardContent>
          <div className="flex flex-col gap-3">
            <p className="truncate text-xs text-muted-foreground">{where}</p>
            {expanded && (
              <InputGroup>
                <InputGroupInput
                  aria-label={`A word for ${item.title}`}
                  placeholder="Add a word for it, optional"
                  value={word}
                  onChange={(e) => setWord(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.nativeEvent.isComposing || e.key !== 'Enter') return
                    e.preventDefault()
                    send()
                  }}
                />
              </InputGroup>
            )}
          </div>
        </CardContent>
      </Card>
    </div>
  )
}
