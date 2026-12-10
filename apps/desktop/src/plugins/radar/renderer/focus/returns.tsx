/**
 * Focus's top right (docs/features/radar.md, Focus): what came back and
 * needs the person, as small cards, newest first: a Dash task that finished,
 * stopped or asks; a workflow step that came back to the person (the review
 * failed or passed, the pull request opened, closed or merged); a command
 * that finished or asks a permission; a question Radar asked. At most
 * `RETURN_SLOTS` show, the rest counted, shown on asking. Each opens in its
 * program (the Dash task, where the step happens, the command's terminal,
 * the question in the chat) or is dismissed; either way it is not shown
 * again for the same return, and its task, if any, is an ordinary open task
 * again. Work that merged while its Dash task is still open offers the next
 * step instead of a place to go: Close task, which is Done on that task.
 * Merged work with nothing left open has Close, which puts the card away,
 * and Reopen for the merge that went wrong, which undoes Radar's close.
 */
import { useAtomValue, useSetAtom } from 'jotai'
import { ArrowUpRight, XIcon } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { toast } from 'sonner'
import { activeRemoteAtom } from '@/plugin-api'
import { Button } from '@/components/ui/button'
import { Card, CardAction, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { IconButton } from '@/composites/icon-button'
import {
  returnsOf,
  RETURN_SLOTS,
  sameSeen,
  seenStepsOf,
  type CommandBack,
  type Return,
  type SeenSteps,
} from '../../shared/focus'
import { viewItems } from '../../shared/rank'
import { radarCap } from '../radar-cap'
import {
  chatPrefillAtom,
  chatTargetAtom,
  commandsAtom,
  commandsDoneAtom,
  message,
  radarAtom,
  scopeAtom,
  shownItemAtom,
  shownSessionAtom,
} from '../state'
import { useUndoToast } from '../undo-toast'
import { useScope } from '../use-scope'
import { useStartDash } from '../work-on'
import { focusChatOpenAtom, useDismissed, useSeenSteps, useSent } from './state'
import { useGoToPlace } from './use-send'

const NO_DONE: readonly CommandBack[] = []

/** Receipts read back to find Radar's close of merged work: it may be some
 *  changes old by the time it is reopened. */
const CLOSE_LOOK_BACK = 50

/** What came back in the open vault, less what was dismissed. */
export function useReturns(): readonly Return[] {
  const radar = useAtomValue(radarAtom)
  const remote = useAtomValue(activeRemoteAtom)
  const running = useAtomValue(commandsAtom)
  const done = useAtomValue(commandsDoneAtom)
  const { dismissed } = useDismissed()
  const { seen, keep } = useSeenSteps()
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
  const returns = radar === null ? [] : returnsOf(radar, commands, dismissed, seen)
  // Once drawn, each workflow step is seen where it is, except one that
  // stands as a return, which waits for it to be opened or dismissed.
  const standing = new Set(
    returns.flatMap((r) => (r.kind === 'flow' && r.itemId !== undefined ? [r.itemId] : [])),
  )
  const next = radar === null ? null : seenStepsOf(viewItems(radar.view), seen, standing)
  const nextKey = next === null || sameSeen(next, seen) ? null : JSON.stringify(next)
  useEffect(() => {
    if (nextKey !== null) keep(JSON.parse(nextKey) as SeenSteps)
  }, [nextKey, keep])
  return returns
}

/** Open what came back in its program, or put it away. */
function useActOnReturn(): {
  open: (r: Return) => void
  dismiss: (r: Return) => void
  close: (r: Return) => void
  reopen: (r: Return) => void
} {
  const radar = useAtomValue(radarAtom)
  const remote = useAtomValue(activeRemoteAtom)
  const setRadar = useSetAtom(radarAtom)
  const closing = useRef(new Set<string>())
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
  const goTo = useGoToPlace()
  const undoToast = useUndoToast()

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
      case 'flow':
        // Closed since it came back: nothing is left to open.
        if (item === undefined) toast('That task is closed', { description: r.title })
        else void goTo(item)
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
  // The Dash task of work that merged, closed as Done on it would: archived
  // in Dash, and undone from the toast.
  const close = (r: Return): void => {
    const id = r.closes
    if (remote === null || id === undefined || closing.current.has(id)) return
    closing.current.add(id)
    void radarCap
      .done(remote, { id, by: 'you' })
      .then((next) => {
        if (next !== null) setRadar(next)
        dismiss(r)
        void undoToast('Closed its Dash task', id, r.title)
      })
      .catch((e: unknown) => toast(`Could not close its Dash task: ${message(e)}`))
      .finally(() => closing.current.delete(id))
  }
  // Radar's close of merged work, undone: the work is an open task again.
  const reopen = (r: Return): void => {
    const id = r.itemId
    if (remote === null || id === undefined || closing.current.has(id)) return
    closing.current.add(id)
    void radarCap
      .log(remote, { limit: CLOSE_LOOK_BACK })
      .then((log) => {
        const receipt = log?.entries.find((e) => e.itemId === id && e.verb === 'done')
        if (receipt === undefined || !receipt.undoable || receipt.undone === true) {
          throw new Error('its close is too far back to undo')
        }
        return radarCap.undo(remote, { id: receipt.id })
      })
      .then(() => radarCap.state(remote))
      .then((next) => {
        if (next !== null) setRadar(next)
        dismiss(r)
        toast('Reopened', { description: r.title })
      })
      .catch((e: unknown) => toast(`Could not reopen it: ${message(e)}`))
      .finally(() => closing.current.delete(id))
  }
  return { open, dismiss, close, reopen }
}

function ReturnCard({
  back,
  onOpen,
  onDismiss,
  onClose,
  onReopen,
}: {
  back: Return
  onOpen: () => void
  onDismiss: () => void
  onClose: () => void
  onReopen: () => void
}): React.JSX.Element {
  // Merged, nothing left open: closing the card is the step, and reopening
  // the work the exception.
  if (back.settled === true) {
    return (
      <Card size="sm" role="listitem" aria-label={back.title}>
        <CardHeader>
          <CardTitle>
            <span className="line-clamp-2 wrap-anywhere">{back.title}</span>
          </CardTitle>
          <CardDescription>
            <span className="line-clamp-2 wrap-anywhere">{back.line}</span>
          </CardDescription>
          <CardAction>
            <div className="flex items-center gap-1">
              <Button variant="ghost" size="sm" onClick={onReopen}>
                Reopen
              </Button>
              <Button size="sm" onClick={onDismiss}>
                Close
              </Button>
            </div>
          </CardAction>
        </CardHeader>
      </Card>
    )
  }
  return (
    <Card size="sm" role="listitem" aria-label={back.title}>
      <CardHeader>
        <CardTitle>
          <span className="line-clamp-2 wrap-anywhere">{back.title}</span>
        </CardTitle>
        <CardDescription>
          {/* A line may be one long address: it wraps, never widens the card. */}
          <span className="line-clamp-2 wrap-anywhere">{back.line}</span>
        </CardDescription>
        <CardAction>
          <div className="flex items-center gap-1">
            <IconButton label={`Dismiss ${back.title}`} onClick={onDismiss}>
              <XIcon aria-hidden />
            </IconButton>
            {back.closes === undefined ? (
              <IconButton label={`Open ${back.title}`} variant="default" onClick={onOpen}>
                <ArrowUpRight aria-hidden />
              </IconButton>
            ) : (
              <Button size="sm" onClick={onClose}>
                Close task
              </Button>
            )}
          </div>
        </CardAction>
      </CardHeader>
    </Card>
  )
}

export function Returns({ returns }: { returns: readonly Return[] }): React.JSX.Element | null {
  const { open, dismiss, close, reopen } = useActOnReturn()
  const [all, setAll] = useState(false)
  if (returns.length === 0) return null
  const shown = all ? returns : returns.slice(0, RETURN_SLOTS)
  const more = returns.length - shown.length
  return (
    <section aria-label="What came back" className="flex flex-col gap-2">
      <div role="list" className="flex flex-col gap-2">
        {shown.map((r) => (
          <ReturnCard
            key={r.key}
            back={r}
            onOpen={() => open(r)}
            onDismiss={() => dismiss(r)}
            onClose={() => close(r)}
            onReopen={() => reopen(r)}
          />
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
