/**
 * The Radar chat's one input (docs/features/radar.md, Ask Radar), with what
 * it is about over it: the scope chip, and the item or question it points
 * at. Docked beside the board it is about Next up's item until told
 * otherwise; in Focus it is about the scope's conversation, where tasks are
 * added and changed, unless "This is wrong" or a question that came back
 * points it elsewhere.
 *
 * What is typed goes, in this order:
 * - a slash command (`/snooze`, `/wake`, `/done`, `/correct`, `/dash`,
 *   `/next`, and the item's path: `/skip`, `/step`, `/add`, `/workflow`)
 *   straight to Radar's capabilities, said to be the person's (`by:
 *   'you'`), with no agent run, then a toast with Undo; a menu offers them
 *   while only the verb is typed. In Focus, with no item picked, one acts on
 *   the open task that is expanded;
 * - when a question Radar asked is picked, as its answer: to the
 *   conversation of the question's scope, and the question goes
 *   (`radar.answered`);
 * - about an item whose Dash task waits on the person, to that task as its
 *   answer;
 * - about any other item, as a command (`commands.ts`): a background run
 *   that acts and stops;
 * - with no item, to the scope's conversation (`threads.ts`); Enter on an
 *   empty field asks it for an overview.
 */
import { useAtom, useAtomValue, useSetAtom } from 'jotai'
import { ArrowUp, XIcon } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { toast } from 'sonner'
import { activeRemoteAtom } from '@/plugin-api'
import { Button } from '@/components/ui/button'
import { Command, CommandGroup, CommandItem, CommandList } from '@/components/ui/command'
import {
  InputGroup,
  InputGroupAddon,
  InputGroupButton,
  InputGroupInput,
} from '@/components/ui/input-group'
import { dashTaskToAnswer } from '../shared/next-up'
import { viewItems, type Item } from '../shared/rank'
import type { Ask } from '../shared/receipts'
import { parseSlash, slashMatches, takesMore, type Slash } from '../shared/slash'
import { snoozeUntil } from '../shared/snooze'
import { WORKFLOWS } from '../shared/workflow'
import { useCommands } from './commands'
import { useSteer, type Steer } from './focus/use-flow'
import { radarCap } from './radar-cap'
import { ScopeChip } from './scope-chip'
import { chatPrefillAtom, chatTargetAtom, message, radarAtom } from './state'
import { useUndoToast } from './undo-toast'
import { useScopeThread } from './threads'
import { CHAT_INPUT, useChatKeys } from './use-chat-keys'
import { useScope } from './use-scope'
import { useNextUp } from './use-next-up'
import { useStartDash } from './work-on'

/** Where the input stands: beside the board, about Next up's item by
 *  default; or in Focus, about the scope's conversation by default. */
export type ChatPlace = 'docked' | 'focus'

/** The item the input is about: the one picked, while it is open, else Next
 *  up's beside the board; none in Focus, or when the person turned it to the
 *  conversation. */
function useTargetItem(place: ChatPlace): Item | undefined {
  const radar = useAtomValue(radarAtom)
  const target = useAtomValue(chatTargetAtom)
  const next = useNextUp()
  if (target.to === 'thread') return undefined
  if (target.to === 'ask') {
    // While the question stands, the word answers it; once it is gone the
    // input is about Next up's again.
    if (radar?.view.asks.some((a) => a.id === target.askId) === true) return undefined
  }
  if (target.to === 'item') {
    const picked =
      radar === null ? undefined : viewItems(radar.view).find((i) => i.id === target.itemId)
    if (picked !== undefined) return picked
  }
  return place === 'focus' ? undefined : next.item
}

/** The question Radar asked that the input answers, while it stands. */
function useTargetAsk(): Ask | undefined {
  const radar = useAtomValue(radarAtom)
  const target = useAtomValue(chatTargetAtom)
  if (target.to !== 'ask' || radar === null) return undefined
  return radar.view.asks.find((a) => a.id === target.askId)
}

/** Answer a question Radar asked: the word goes to the conversation of the
 *  question's scope, and the question goes. True when both went through. */
function useAnswer(ask: Ask | undefined): (text: string) => Promise<boolean> {
  const remote = useAtomValue(activeRemoteAtom)
  const setTarget = useSetAtom(chatTargetAtom)
  const thread = useScopeThread(ask?.scope)
  return async (text) => {
    if (ask === undefined || remote === null || text === '') return false
    const sent = await thread.say(`Your question: “${ask.question}”\nMy answer: ${text}`)
    if (!sent) return false
    try {
      await radarCap.answered(remote, { id: ask.id })
    } catch (e) {
      toast(`The answer went, but the question stayed: ${message(e)}`)
    }
    setTarget({ to: 'next' })
    return true
  }
}

/** What a slash command did, said in its toast. */
const SAID = { snooze: 'Snoozed', wake: 'Woken', correct: 'Corrected', done: 'Done' } as const

/** A step's title, by its id. */
const titleOf = (step: string): string =>
  WORKFLOWS['code-change'].steps.find((s) => s.id === step)?.title ?? step

/** A slash command about the item's path, as the change to it. */
function steerOf(slash: Extract<Slash, { verb: 'skip' | 'step' | 'add' | 'workflow' }>): Steer {
  switch (slash.verb) {
    case 'skip':
      return { to: 'skip', step: slash.step, title: titleOf(slash.step) }
    case 'step':
      return slash.to === 'next' || slash.to === 'back'
        ? { to: slash.to }
        : { to: 'step', step: slash.to, title: titleOf(slash.to) }
    case 'add':
      return { to: 'add', title: slash.title }
    case 'workflow':
      return { to: 'workflow', workflow: slash.workflow, title: WORKFLOWS[slash.workflow].title }
  }
}

/** Run a slash command; true when it went through. */
function useRunSlash(): (slash: Slash, item: Item | undefined) => Promise<boolean> {
  const remote = useAtomValue(activeRemoteAtom)
  const setRadar = useSetAtom(radarAtom)
  const next = useNextUp()
  const tellDash = useStartDash()
  const undoToast = useUndoToast()
  const steer = useSteer()
  const { placeOf } = useScope()
  return async (slash, item) => {
    if (slash.verb === 'wrong') {
      toast(slash.message)
      return false
    }
    if (slash.verb === 'next') {
      const after = next.queue[next.at + 1]
      if (after === undefined) {
        toast('That was the last one up next')
        return false
      }
      next.step(after.id)
      return true
    }
    if (item === undefined) {
      toast('Pick a task first: the one up next, or one in Focus')
      return false
    }
    if (slash.verb === 'dash') {
      if (slash.prompt === undefined) return tellDash(item)
      // A Dash task that waits on the person takes the words as its answer,
      // rather than a second task starting beside it.
      const task = dashTaskToAnswer(item)
      return tellDash(item, { ...(task === null ? {} : { task }), prompt: slash.prompt })
    }
    if (
      slash.verb === 'skip' ||
      slash.verb === 'step' ||
      slash.verb === 'add' ||
      slash.verb === 'workflow'
    ) {
      return steer(item, steerOf(slash))
    }
    if (remote === null) return false
    const said = { id: item.id, by: 'you' as const, scope: placeOf(item.id) }
    try {
      if (slash.verb === 'snooze') {
        const { verb: _verb, ...until } = slash
        setRadar(await radarCap.snooze(remote, { ...said, ...until }))
      } else if (slash.verb === 'wake') {
        setRadar(await radarCap.wake(remote, said))
      } else if (slash.verb === 'correct') {
        const { verb: _verb, ...right } = slash
        setRadar(await radarCap.correct(remote, { ...said, ...right }))
      } else {
        const { verb: _verb, ...why } = slash
        setRadar(await radarCap.done(remote, { ...said, ...why }))
      }
      void undoToast(SAID[slash.verb], item.id, item.title)
      return true
    } catch (e) {
      toast(`Radar could not do it: ${message(e)}`)
      return false
    }
  }
}

export function ChatInput({
  place,
  expanded,
}: {
  place: ChatPlace
  /** In Focus, the open task that is expanded: what a slash command acts
   *  on while no item is picked. */
  expanded?: Item
}): React.JSX.Element {
  const radar = useAtomValue(radarAtom)
  const [target, setTarget] = useAtom(chatTargetAtom)
  const item = useTargetItem(place)
  const ask = useTargetAsk()
  const answer = useAnswer(ask)
  const thread = useScopeThread()
  const commands = useCommands()
  const tellDash = useStartDash()
  const runSlash = useRunSlash()
  const { scope } = useScope()
  const [text, setText] = useState('')
  const [prefill, setPrefill] = useAtom(chatPrefillAtom)
  const field = useRef<HTMLInputElement>(null)
  const root = useRef<HTMLDivElement>(null)
  useChatKeys(root)
  // "This is wrong" on an item writes the start of a correction here.
  useEffect(() => {
    if (prefill === null) return
    setText(prefill)
    setPrefill(null)
    field.current?.focus()
  }, [prefill, setPrefill])
  const [busy, setBusy] = useState(false)
  const [active, setActive] = useState(0)
  const matches = slashMatches(text)
  const menu = matches.length > 0
  const task = item === undefined ? null : dashTaskToAnswer(item)

  const complete = (verb: string) => {
    setText(`/${verb} `)
    setActive(0)
  }

  const send = async () => {
    const said = text.trim()
    if (busy) return
    const open = new Set(radar === null ? [] : viewItems(radar.view).map((i) => i.id))
    const slash = parseSlash(said, {
      item: (id) => open.has(id),
      // The clock as the person sends, in a handler, never while drawing.
      time: (t) => snoozeUntil(t, Date.now()) !== null,
    })
    if (slash === null && (item !== undefined || ask !== undefined) && said === '') return
    setBusy(true)
    try {
      const ok =
        slash !== null
          ? await runSlash(slash, item ?? expanded)
          : ask !== undefined
            ? await answer(said)
            : item === undefined
              ? await thread.say(said)
              : task !== null
                ? await tellDash(item, { task, prompt: said })
                : await commands.run(item, said)
      if (ok) {
        setText('')
        // In Focus the input goes back to the conversation once an item's
        // word went.
        if (place === 'focus' && target.to === 'item') setTarget({ to: 'next' })
      }
    } finally {
      setBusy(false)
    }
  }

  const label =
    ask !== undefined
      ? 'Answer Radar'
      : item === undefined
        ? 'Ask Radar'
        : task !== null
          ? 'Answer its Dash task'
          : 'Tell Radar about this'
  const placeholder =
    ask !== undefined
      ? 'Your answer'
      : item === undefined
        ? place === 'focus'
          ? `Add, change or close a task in ${scope.kind === 'all' ? 'your work' : scope.title}`
          : `Ask about ${scope.kind === 'all' ? 'all your work' : scope.title}, or Enter for an overview`
        : task !== null
          ? 'Answer its Dash task'
          : 'Say what to do with it, or / for commands'

  return (
    <div ref={root} className="flex shrink-0 flex-col gap-2 border-t border-divider p-3">
      <div className="flex min-w-0 items-center gap-1">
        <ScopeChip />
        {ask !== undefined ? (
          <Button
            variant="ghost"
            size="xs"
            aria-label="Not now: leave the question for later"
            onClick={() => setTarget({ to: 'next' })}
            className="min-w-0"
          >
            <span className="truncate">Answering Radar</span>
            <XIcon aria-hidden />
          </Button>
        ) : item !== undefined ? (
          <Button
            variant="ghost"
            size="xs"
            aria-label={`About ${item.title}: ask the conversation instead`}
            onClick={() => setTarget({ to: 'thread' })}
            className="min-w-0"
          >
            <span className="truncate">{item.title}</span>
            <XIcon aria-hidden />
          </Button>
        ) : (
          place === 'docked' &&
          target.to === 'thread' && (
            <Button variant="ghost" size="xs" onClick={() => setTarget({ to: 'next' })}>
              About the one up next
            </Button>
          )
        )}
      </div>
      {ask !== undefined && (
        <p role="status" aria-label="Radar asks" className="text-sm">
          {ask.question}
        </p>
      )}
      {menu && (
        <Command
          label="Commands"
          shouldFilter={false}
          value={matches[active]?.verb ?? ''}
          onValueChange={(v) =>
            setActive(
              Math.max(
                0,
                matches.findIndex((m) => m.verb === v),
              ),
            )
          }
        >
          <CommandList>
            <CommandGroup>
              {matches.map((c) => (
                <CommandItem key={c.verb} value={c.verb} onSelect={() => complete(c.verb)}>
                  <span className="font-mono">/{c.verb}</span>
                  <span className="truncate text-muted-foreground">{c.summary}</span>
                </CommandItem>
              ))}
            </CommandGroup>
          </CommandList>
        </Command>
      )}
      <InputGroup>
        <InputGroupInput
          {...{ [CHAT_INPUT]: '' }}
          ref={field}
          aria-label={label}
          placeholder={placeholder}
          value={text}
          disabled={busy}
          onChange={(e) => {
            setText(e.target.value)
            setActive(0)
          }}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing) return
            if (menu && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) {
              e.preventDefault()
              const by = e.key === 'ArrowDown' ? 1 : -1
              setActive((a) => (a + by + matches.length) % matches.length)
            } else if (menu && (e.key === 'Enter' || e.key === 'Tab')) {
              e.preventDefault()
              const pick = matches[active]
              // A whole verb that needs nothing more runs; else it is
              // completed, ready for what follows.
              if (
                e.key === 'Enter' &&
                pick !== undefined &&
                !takesMore(pick.verb) &&
                text === `/${pick.verb}`
              ) {
                void send()
              } else if (pick !== undefined) complete(pick.verb)
            } else if (menu && e.key === 'Escape') {
              e.preventDefault()
              setText('')
            } else if (e.key === 'Enter') {
              e.preventDefault()
              void send()
            }
          }}
        />
        <InputGroupAddon align="inline-end">
          <InputGroupButton
            size="icon-xs"
            aria-label="Send"
            disabled={busy || ((item !== undefined || ask !== undefined) && text.trim() === '')}
            onClick={() => void send()}
          >
            <ArrowUp aria-hidden />
          </InputGroupButton>
        </InputGroupAddon>
      </InputGroup>
    </div>
  )
}
