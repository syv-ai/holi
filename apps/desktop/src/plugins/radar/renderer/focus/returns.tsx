/**
 * Focus's top right (docs/features/radar.md, Focus): what came back and
 * needs the person, as small cards, newest first: a Dash task that finished,
 * stopped or asks; a command that finished or asks a permission; a question
 * Radar asked. At most `RETURN_SLOTS` show, the rest counted, shown on
 * asking. Each opens in its program (the Dash task, the command's terminal,
 * the question in the chat) or is dismissed; either way it is not shown
 * again for the same return, and its task, if any, is an ordinary open task
 * again.
 */
import { useAtomValue, useSetAtom } from 'jotai'
import { ArrowUpRight, XIcon } from 'lucide-react'
import { useState } from 'react'
import { toast } from 'sonner'
import { activeRemoteAtom } from '@/plugin-api'
import { Button } from '@/components/ui/button'
import { Card, CardAction, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { IconButton } from '@/composites/icon-button'
import { returnsOf, RETURN_SLOTS, type CommandBack, type Return } from '../../shared/focus'
import { viewItems } from '../../shared/rank'
import {
  chatPrefillAtom,
  chatTargetAtom,
  commandsAtom,
  commandsDoneAtom,
  radarAtom,
  scopeAtom,
  shownItemAtom,
  shownSessionAtom,
} from '../state'
import { useScope } from '../use-scope'
import { useStartDash } from '../work-on'
import { focusChatOpenAtom, useDismissed, useSent } from './state'

const NO_DONE: readonly CommandBack[] = []

/** What came back in the open vault, less what was dismissed. */
export function useReturns(): readonly Return[] {
  const radar = useAtomValue(radarAtom)
  const remote = useAtomValue(activeRemoteAtom)
  const running = useAtomValue(commandsAtom)
  const done = useAtomValue(commandsDoneAtom)
  const { dismissed } = useDismissed()
  if (radar === null) return []
  const commands: CommandBack[] = [
    ...running.flatMap((c): CommandBack[] =>
      c.seen === 'needs-you'
        ? [
            {
              session: c.id,
              ...(c.itemId === undefined ? {} : { itemId: c.itemId }),
              text: c.text,
              at: c.since,
              state: 'needs-you',
            },
          ]
        : [],
    ),
    ...(remote === null ? NO_DONE : (done[remote] ?? NO_DONE)).map((c): CommandBack => ({
      ...c,
      state: 'done',
    })),
  ]
  return returnsOf(radar, commands, dismissed)
}

/** Open what came back in its program, or put it away. */
function useActOnReturn(): { open: (r: Return) => void; dismiss: (r: Return) => void } {
  const radar = useAtomValue(radarAtom)
  const { scopes } = useScope()
  const startDash = useStartDash()
  const showItem = useSetAtom(shownItemAtom)
  const showSession = useSetAtom(shownSessionAtom)
  const setTarget = useSetAtom(chatTargetAtom)
  const setPrefill = useSetAtom(chatPrefillAtom)
  const setScope = useSetAtom(scopeAtom)
  const setChatOpen = useSetAtom(focusChatOpenAtom)
  const { dismiss: dismissKeys } = useDismissed()
  const { unmark } = useSent()

  const dismiss = (r: Return): void => {
    dismissKeys([r.key])
    if (r.itemId !== undefined) unmark(r.itemId)
  }

  const open = (r: Return): void => {
    const item =
      r.itemId === undefined || radar === null
        ? undefined
        : viewItems(radar.view).find((i) => i.id === r.itemId)
    switch (r.kind) {
      case 'dash':
        if (item === undefined) toast('That task is closed', { description: r.title })
        // A task Dash no longer lists is looked over here.
        else if (item.dash?.state === 'finished') showItem(item.id)
        else void startDash(item)
        break
      case 'command':
        if (r.session !== undefined) {
          showSession(r.session)
          setChatOpen(true)
        } else if (item !== undefined) showItem(item.id)
        else toast(r.line, { description: r.title })
        break
      case 'ask': {
        const ask = radar?.view.asks.find((a) => a.id === r.askId)
        if (ask === undefined) break
        if (scopes.some((s) => s.id === ask.scope)) setScope(ask.scope)
        setTarget({ to: 'ask', askId: ask.id })
        setChatOpen(true)
        // Puts the cursor in the chat's input.
        setPrefill('')
        break
      }
    }
    dismiss(r)
  }
  return { open, dismiss }
}

function ReturnCard({
  back,
  onOpen,
  onDismiss,
}: {
  back: Return
  onOpen: () => void
  onDismiss: () => void
}): React.JSX.Element {
  return (
    <Card size="sm" role="listitem" aria-label={back.title}>
      <CardHeader>
        <CardTitle>
          <span className="line-clamp-2">{back.title}</span>
        </CardTitle>
        <CardDescription>{back.line}</CardDescription>
        <CardAction>
          <div className="flex items-center gap-1">
            <IconButton label={`Dismiss ${back.title}`} onClick={onDismiss}>
              <XIcon aria-hidden />
            </IconButton>
            <IconButton label={`Open ${back.title}`} variant="default" onClick={onOpen}>
              <ArrowUpRight aria-hidden />
            </IconButton>
          </div>
        </CardAction>
      </CardHeader>
    </Card>
  )
}

export function Returns({ returns }: { returns: readonly Return[] }): React.JSX.Element | null {
  const { open, dismiss } = useActOnReturn()
  const [all, setAll] = useState(false)
  if (returns.length === 0) return null
  const shown = all ? returns : returns.slice(0, RETURN_SLOTS)
  const more = returns.length - shown.length
  return (
    <section aria-label="What came back" className="flex flex-col gap-2">
      <div role="list" className="flex flex-col gap-2">
        {shown.map((r) => (
          <ReturnCard key={r.key} back={r} onOpen={() => open(r)} onDismiss={() => dismiss(r)} />
        ))}
      </div>
      {more > 0 && (
        <Button variant="ghost" size="xs" className="self-end" onClick={() => setAll(true)}>
          +{more} more
        </Button>
      )}
    </section>
  )
}
