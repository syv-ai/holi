/**
 * One item of Radar: where it came from, what it is, why it stands where it
 * does, and what the person can do about it. On its card, opening it where
 * it lives sits in the top corner; along the bottom, closing it with a note
 * on the left, and on the right sending it to an agent, snoozing it, the
 * rest in a menu, and Done last. Done, snooze and drop say so in a toast
 * with Undo.
 */
import { useAtomValue, useSetAtom } from 'jotai'
import {
  AlarmClock,
  ArrowUpRight,
  AudioLines,
  Bot,
  CalendarDays,
  Check,
  CircleDot,
  GitBranch,
  GitPullRequest,
  Hourglass,
  ListTodo,
  Mail,
  MessageCircle,
  MessageSquareCheck,
  MessageSquareText,
  MoreHorizontal,
  Pin,
  Plug,
  Send,
  SquareCheck,
  type LucideIcon,
} from 'lucide-react'
import { toast } from 'sonner'
import { activeRemoteAtom, useNow } from '@/plugin-api'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemFooter,
  ItemHeader,
  ItemMedia,
  ItemTitle,
} from '@/components/ui/item'
import { IconButton } from '@/composites/icon-button'
import type { Item as RadarItem } from '../shared/rank'
import { type SignalKind } from '../shared/signal'
import { CaseTags, useCasesOf } from './case-card'
import { DashStatus } from './dash-status'
import { badgesOf } from './item-badges'
import { SendPopover } from './start-dialog'
import { useStartDash } from './work-on'
import { useOpenItem } from './open-item'
import { radarCap } from './radar-cap'
import { SourceMark } from './source-mark'
import {
  doneNoteAtom,
  message,
  projectChoices,
  radarAtom,
  radarTabAtom,
  shownItemAtom,
} from './state'

const KIND_ICON: Readonly<Record<SignalKind, LucideIcon>> = {
  review: GitPullRequest,
  'pull-request': GitPullRequest,
  issue: CircleDot,
  'dash-task': Bot,
  branch: GitBranch,
  invite: CalendarDays,
  task: ListTodo,
  checkbox: SquareCheck,
  'action-point': SquareCheck,
  message: MessageCircle,
  external: Plug,
  'follow-up': Hourglass,
  conversation: MessageSquareText,
}

export function iconOf(item: RadarItem): LucideIcon {
  if (item.kind === 'message' && item.source === 'mail') return Mail
  if (item.kind === 'message' && item.source === 'meetings') return AudioLines
  return KIND_ICON[item.kind]
}

const SNOOZES = [
  { label: 'For 3 hours', until: '3h' },
  { label: 'Until tomorrow', until: 'tomorrow' },
  { label: 'Until Monday', until: 'monday' },
  { label: 'Until next week', until: 'next-week' },
] as const

/** Do something to an item, show what main answers, and offer Undo. */
type Act =
  | { verb: 'done' }
  | { verb: 'drop' }
  | { verb: 'snooze'; until: string }
  | { verb: 'pin'; off: boolean }

function useAct(): (item: RadarItem, act: Act) => Promise<void> {
  const remote = useAtomValue(activeRemoteAtom)
  const setRadar = useSetAtom(radarAtom)
  return async (item, act) => {
    if (remote === null) return
    const { verb } = act
    const id = item.id
    try {
      const next =
        act.verb === 'snooze'
          ? await radarCap.snooze(remote, { id, until: act.until })
          : act.verb === 'pin'
            ? await radarCap.pin(remote, { id, off: act.off })
            : act.verb === 'done'
              ? await radarCap.done(remote, { id })
              : await radarCap.drop(remote, { id })
      setRadar(next)
      if (verb === 'pin') return
      // A ticked box or a completed task is undone where it lives.
      const undoable = !(verb === 'done' && (item.kind === 'task' || item.kind === 'checkbox'))
      toast(verb === 'done' ? 'Done' : verb === 'snooze' ? 'Snoozed' : 'Dropped', {
        description: item.title,
        ...(undoable
          ? {
              action: {
                label: 'Undo',
                onClick: () =>
                  void radarCap.restore(remote, { id: item.id }).then(setRadar, (e: unknown) => {
                    toast(`Could not undo: ${message(e)}`)
                  }),
              },
            }
          : {}),
      })
    } catch (e) {
      toast(`Could not do that: ${message(e)}`)
    }
  }
}

/** Start a focus block on an item: the window shows the block. */
function useStartFocus(): (item: RadarItem) => Promise<void> {
  const remote = useAtomValue(activeRemoteAtom)
  const setRadar = useSetAtom(radarAtom)
  const setTab = useSetAtom(radarTabAtom)
  return async (item) => {
    if (remote === null) return
    try {
      setRadar(await radarCap.focus(remote, { id: item.id }))
      setTab('overview')
    } catch (e) {
      toast(`Could not start the block: ${message(e)}`)
    }
  }
}

/** Put an item in another project, or in none, for good (`radar.place`). */
function MoveTo({ item }: { item: RadarItem }): React.JSX.Element | null {
  const remote = useAtomValue(activeRemoteAtom)
  const radar = useAtomValue(radarAtom)
  const setRadar = useSetAtom(radarAtom)
  if (radar === null) return null
  const move = async (project: string) => {
    if (remote === null) return
    try {
      setRadar(await radarCap.place(remote, { id: item.id, project }))
    } catch (e) {
      toast(`Could not move it: ${message(e)}`)
    }
  }
  const choices = projectChoices(radar).filter((p) => p !== item.project)
  return (
    <DropdownMenuSub>
      <DropdownMenuSubTrigger>Move to project</DropdownMenuSubTrigger>
      <DropdownMenuSubContent>
        {choices.map((p) => (
          <DropdownMenuItem key={p} onSelect={() => void move(p)}>
            {p}
          </DropdownMenuItem>
        ))}
        {item.project !== undefined && (
          <>
            {choices.length > 0 && <DropdownMenuSeparator />}
            <DropdownMenuItem onSelect={() => void move('')}>No project</DropdownMenuItem>
          </>
        )}
      </DropdownMenuSubContent>
    </DropdownMenuSub>
  )
}

/** Put an item in a case, or take it out (`radar.caseItem`): the open
 *  cases, those it is in ticked. */
function CaseMenu({ item }: { item: RadarItem }): React.JSX.Element | null {
  const remote = useAtomValue(activeRemoteAtom)
  const radar = useAtomValue(radarAtom)
  const setRadar = useSetAtom(radarAtom)
  const cases = radar?.cases.filter((c) => !c.done) ?? []
  if (cases.length === 0) return null
  const toggle = async (path: string, link: string | undefined) => {
    if (remote === null) return
    try {
      setRadar(
        await radarCap.caseItem(remote, {
          path,
          id: link ?? item.id,
          remove: link !== undefined,
        }),
      )
    } catch (e) {
      toast(`Could not change the case: ${message(e)}`)
    }
  }
  return (
    <DropdownMenuSub>
      <DropdownMenuSubTrigger>Add to case</DropdownMenuSubTrigger>
      <DropdownMenuSubContent>
        {cases.map((c) => {
          // It may be in by its own id or its message's.
          const link = c.items.find((l) => l.id === item.id || l.id === item.signalId)?.id
          return (
            <DropdownMenuCheckboxItem
              key={c.path}
              checked={link !== undefined}
              onSelect={() => void toggle(c.path, link)}
            >
              {c.title}
            </DropdownMenuCheckboxItem>
          )
        })}
      </DropdownMenuSubContent>
    </DropdownMenuSub>
  )
}

/** How urgent it is, who it is between, and the cases it serves. */
function useTags(item: RadarItem): {
  badges: ReturnType<typeof badgesOf>
  cases: ReturnType<typeof useCasesOf>
} {
  const now = useNow(60_000)
  return { badges: badgesOf(item, now), cases: useCasesOf(item) }
}

/** An item's tags in a row of their own; on a card, `end` beside them in
 *  the top corner. Null when it has none. */
function Badges({
  tags: { badges, cases },
  end,
}: {
  tags: ReturnType<typeof useTags>
  end?: React.ReactNode
}): React.JSX.Element | null {
  if (badges.length === 0 && cases.length === 0) return null
  return (
    <ItemHeader>
      <div className="flex min-w-0 flex-wrap items-center gap-1">
        {badges.map((b) => (
          <Badge key={b.text} variant={b.variant}>
            <span className="truncate">{b.text}</span>
          </Badge>
        ))}
        <CaseTags cases={cases} />
      </div>
      {end}
    </ItemHeader>
  )
}

/** Why it stands there, who it is for, and what state it is in, each once. */
function subline(item: RadarItem): string {
  const parts = [item.reason]
  if (item.who !== undefined && !item.reason.includes(item.who)) parts.push(item.who)
  if (item.next !== undefined && !item.reason.includes(item.next)) parts.push(`Next: ${item.next}`)
  if (item.detail !== undefined && item.detail !== item.reason) parts.push(item.detail)
  return parts.join(' · ')
}

/** Open an item where it lives: the mail, the invite, the page, the note,
 *  the conversation, its Dash task; for a chase, a message to whom it waits
 *  on. Null when it has no place of its own. */
export function OpenButton({
  item,
  size,
}: {
  item: RadarItem
  /** `icon-xs` in a card's corner, so it adds no height to the row it is in. */
  size?: 'icon-xs'
}): React.JSX.Element | null {
  const startDash = useStartDash()
  const where = useOpenItem()(item)
  if (where !== null) {
    return (
      <IconButton label={where.label} size={size} onClick={where.open}>
        {where.write ? <Mail aria-hidden /> : <ArrowUpRight aria-hidden />}
      </IconButton>
    )
  }
  if (item.kind !== 'dash-task') return null
  return (
    <IconButton label="Open in Dash" size={size} onClick={() => void startDash(item)}>
      <ArrowUpRight aria-hidden />
    </IconButton>
  )
}

/** Close an item with a note of how it ended, kept for later context
 *  (`done-note-dialog.tsx`). */
export function CloseWithNote({ item }: { item: RadarItem }): React.JSX.Element {
  const doneNote = useSetAtom(doneNoteAtom)
  return (
    <IconButton label="Close with a note" onClick={() => doneNote(item)}>
      <MessageSquareCheck aria-hidden />
    </IconButton>
  )
}

/** What can be done with an item, in this order: send it to an agent (a
 *  Holi agent, Dash or the Claude app, each asking first what it should
 *  know), snooze it, the rest in a menu, and Done last. On its card and in
 *  its sheet. */
export function ItemActionBar({ item }: { item: RadarItem }): React.JSX.Element {
  const act = useAct()
  const focus = useStartFocus()
  return (
    <>
      {item.kind !== 'dash-task' && (
        <SendPopover item={item}>
          <IconButton label="Send to an agent">
            <Send aria-hidden />
          </IconButton>
        </SendPopover>
      )}
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <IconButton label="Snooze">
            <AlarmClock aria-hidden />
          </IconButton>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          {SNOOZES.map((s) => (
            <DropdownMenuItem
              key={s.until}
              onSelect={() => void act(item, { verb: 'snooze', until: s.until })}
            >
              {s.label}
            </DropdownMenuItem>
          ))}
        </DropdownMenuContent>
      </DropdownMenu>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button variant="ghost" size="icon-sm" aria-label="More">
            <MoreHorizontal aria-hidden />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          <DropdownMenuItem onSelect={() => void focus(item)}>Focus on this</DropdownMenuItem>
          <MoveTo item={item} />
          <CaseMenu item={item} />
          <DropdownMenuItem onSelect={() => void act(item, { verb: 'pin', off: item.pinned })}>
            {item.pinned ? 'Unpin' : 'Pin to the top'}
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem variant="destructive" onSelect={() => void act(item, { verb: 'drop' })}>
            Not mine: never show it
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      <IconButton label="Done" onClick={() => void act(item, { verb: 'done' })}>
        <Check aria-hidden />
      </IconButton>
    </>
  )
}

/** One item: a row in a list, or with `card` a card on the projects board,
 *  its title on two lines and its actions beneath. Its mark carries its
 *  source's colour. */
export function RadarRow({
  item,
  card = false,
}: {
  item: RadarItem
  card?: boolean
}): React.JSX.Element {
  const show = useSetAtom(shownItemAtom)
  const startDash = useStartDash()
  const tags = useTags(item)
  const actions = <ItemActionBar item={item} />
  const dash = item.dash !== undefined && (
    <DashStatus dash={item.dash} onOpen={() => void startDash(item)} />
  )
  const media = (
    <ItemMedia>
      <SourceMark source={item.source} icon={iconOf(item)} />
    </ItemMedia>
  )
  const pin = item.pinned && (
    <Pin aria-label="Pinned" className="size-3 shrink-0 text-muted-foreground" />
  )
  if (card) {
    // Open sits in the card's top corner: at the end of its tags, or beside
    // its title when it has none, never on a row of its own.
    const open = <OpenButton item={item} size="icon-xs" />
    const tagged = tags.badges.length > 0 || tags.cases.length > 0
    return (
      <Item variant="outline" size="sm" role="listitem">
        <Badges tags={tags} end={open} />
        {media}
        <ItemContent className="min-w-0">
          <ItemTitle className="w-full">
            {/* The title opens the whole item; the rest of the card drags it. */}
            <Button
              type="button"
              variant="text"
              size="inline"
              onClick={() => show(item.id)}
              className="min-w-0 text-start font-medium hover:text-primary"
            >
              <span className="line-clamp-2">{item.title}</span>
            </Button>
            {pin}
          </ItemTitle>
          <ItemDescription>{subline(item)}</ItemDescription>
          {dash}
        </ItemContent>
        {!tagged && <ItemActions className="self-start">{open}</ItemActions>}
        <ItemFooter>
          <CloseWithNote item={item} />
          <ItemActions>{actions}</ItemActions>
        </ItemFooter>
      </Item>
    )
  }
  return (
    <Item size="sm" role="listitem">
      <Badges tags={tags} />
      {media}
      <ItemContent className="min-w-0">
        <ItemTitle className="w-full">
          <Button
            type="button"
            variant="text"
            size="inline"
            onClick={() => show(item.id)}
            className="min-w-0 text-start font-medium hover:text-primary"
          >
            <span className="truncate">{item.title}</span>
          </Button>
          {pin}
        </ItemTitle>
        <ItemDescription>{subline(item)}</ItemDescription>
        {dash}
      </ItemContent>
      <ItemActions>
        <OpenButton item={item} />
        <CloseWithNote item={item} />
        {actions}
      </ItemActions>
    </Item>
  )
}
