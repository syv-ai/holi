/**
 * Next up (docs/features/radar.md, Next up): atop the Radar chat, the one
 * item to take now with everything that can be done to it (send it to an
 * agent or a Dash task, snooze, close), where the ball is across everything
 * open, and a field for what Radar missed about it. A word there goes to
 * the Radar chat as a turn about that item, or, while the item's Dash task
 * waits on the person, to that task as its answer. The arrows step through
 * the queue: today's plan, then Now, then Next.
 */
import { useAtomValue, useSetAtom } from 'jotai'
import { ArrowUp, ChevronLeft, ChevronRight } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import {
  InputGroup,
  InputGroupAddon,
  InputGroupButton,
  InputGroupInput,
} from '@/components/ui/input-group'
import { ItemGroup } from '@/components/ui/item'
import { IconButton } from '@/composites/icon-button'
import { ballCounts, dashTaskToAnswer, nextQueue } from '../shared/next-up'
import type { Item } from '../shared/rank'
import { useRadarChat } from './chat-session'
import { RadarRow } from './radar-row'
import { newTaskAtom, radarAtom } from './state'
import { useStartDash } from './work-on'

/** What the person says about the item: to its Dash task while that waits
 *  on them, else to the Radar chat. */
function SayAbout({ item }: { item: Item }): React.JSX.Element {
  const chat = useRadarChat()
  const tellDash = useStartDash()
  const [text, setText] = useState('')
  const [busy, setBusy] = useState(false)
  const task = dashTaskToAnswer(item)
  const send = async () => {
    const said = text.trim()
    if (busy || said === '') return
    setBusy(true)
    try {
      const ok =
        task === null
          ? await chat.ask(`About ${item.id} (${item.title}): ${said}`)
          : await tellDash(item, { task, prompt: said })
      if (ok) setText('')
    } finally {
      setBusy(false)
    }
  }
  const label = task === null ? 'Tell the chat about this' : 'Answer its Dash task'
  return (
    <InputGroup>
      <InputGroupInput
        aria-label={label}
        placeholder={
          task === null ? 'Something Radar missed? Tell the chat' : 'Answer its Dash task'
        }
        value={text}
        disabled={busy}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
            e.preventDefault()
            void send()
          }
        }}
      />
      <InputGroupAddon align="inline-end">
        <InputGroupButton
          size="icon-xs"
          aria-label="Send"
          disabled={busy || text.trim() === ''}
          onClick={() => void send()}
        >
          <ArrowUp aria-hidden />
        </InputGroupButton>
      </InputGroupAddon>
    </InputGroup>
  )
}

export function NextUp(): React.JSX.Element | null {
  const radar = useAtomValue(radarAtom)
  const newTask = useSetAtom(newTaskAtom)
  // The item the person stepped to (null: the first), so a closed item above
  // it does not move the card to another; once it is gone itself, the card
  // stays at the place it had.
  const [shownId, setShownId] = useState<string | null>(null)
  const lastAt = useRef(0)
  const queue = radar === null ? [] : nextQueue(radar.today, radar.view)
  const found = shownId === null ? 0 : queue.findIndex((i) => i.id === shownId)
  const at = found >= 0 ? found : Math.min(lastAt.current, Math.max(queue.length - 1, 0))
  useEffect(() => {
    lastAt.current = at
  })
  if (radar === null) return null
  const item = queue[at]
  const ball = ballCounts(radar.view)
  return (
    <section
      aria-label="Next up"
      className="flex shrink-0 flex-col gap-2 border-b border-divider p-3"
    >
      <div className="flex items-center gap-1">
        <h3 className="text-sm font-medium">Next up</h3>
        {queue.length > 0 && (
          <span className="text-xs text-muted-foreground tabular-nums">
            {at + 1} of {queue.length}
          </span>
        )}
        <div className="ml-auto flex items-center">
          <IconButton
            label="The one before"
            disabled={at === 0}
            onClick={() => setShownId(queue[at - 1]?.id ?? null)}
          >
            <ChevronLeft aria-hidden />
          </IconButton>
          <IconButton
            label="The one after"
            disabled={at >= queue.length - 1}
            onClick={() => setShownId(queue[at + 1]?.id ?? null)}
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
          <ItemGroup role="list">
            <RadarRow key={item.id} item={item} card />
          </ItemGroup>
          <SayAbout key={item.id} item={item} />
        </>
      )}
    </section>
  )
}
