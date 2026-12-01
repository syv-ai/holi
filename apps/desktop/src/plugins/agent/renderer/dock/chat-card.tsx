/**
 * The dock's small chat. Most work is "describe a task, it is done, archive
 * it", so that is all the card shows by default:
 *
 * - **A new task**: one field. Enter starts a session with it as the first
 *   turn, and the card stays on that session.
 * - **A session**: what you asked last, its reply (or what it is doing
 *   now), a field to reply, and Archive once it has finished. Waiting on you
 *   (a permission prompt, a question), it offers Answer, which shows its
 *   terminal in the card.
 *
 * - **A session that is not running** (Holi restarted since, or it was
 *   stopped): what it said last, and Resume, which starts it again in the
 *   background, so the card takes replies again.
 *
 * Everything else (its terminal, restart, duplicate, rename, review the
 * turn…) is behind the card's ⋯, and a double press on its head, or ⤢ here,
 * opens it as a tab.
 *
 * A card sits just above the dock: a session's over the head it opened from,
 * a new task's over the tray.
 */
import { useAtomValue, useSetAtom } from 'jotai'
import {
  ArchiveIcon,
  EllipsisIcon,
  Maximize2Icon,
  PlayIcon,
  SquareTerminalIcon,
  XIcon,
} from 'lucide-react'
import { useEffect, useRef, useState, type CSSProperties } from 'react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { Input } from '@/components/ui/input'
import { LiquidGlass, LiquidWell } from '@/components/ui/liquid-metal'
import { Textarea } from '@/components/ui/textarea'
import { activeRemoteAtom, cn, useNow } from '@/plugin-api'
import { agentCap } from '../agent-cap'
import { SessionView } from '../agents/agents-view'
import { DropdownMenuActions, useRowActions } from '../sessions/session-card-menu'
import {
  closeSessionRowAtom,
  openSessionRowAtom,
  sessionRowsAtom,
  type SessionRow,
  type SessionRowState,
} from '../state/session-list'
import { respawnSessionAtom } from '../state/send'
import { NEW_SESSION, agentSessionsAtom, type AgentSession } from '../state/sessions'
import { AgentOrb } from './agent-orb'
import { subline } from './rows'
import { replyAtom, startTaskAtom } from './state'

/** A session's last prompt, reply and what it is doing now. */
type Exchange = NonNullable<Awaited<ReturnType<typeof agentCap.exchange>>>

/** How often a session's reply is read again while it works. */
const POLL_MS = 1500

/** A reply's text with its `code` drawn as code and its **bold** marks
 *  dropped: the chat is a glance, not a document. */
function ReplyText({ text }: { text: string }): React.JSX.Element {
  return (
    <>
      {text
        .split(/(`[^`\n]+`)/)
        .map((part, i) =>
          part.length > 2 && part.startsWith('`') && part.endsWith('`') ? (
            <code key={i}>{part.slice(1, -1)}</code>
          ) : (
            part.replace(/\*\*(.+?)\*\*/g, '$1')
          ),
        )}
    </>
  )
}

/** Close on Escape, unless the key belongs to a terminal in the card. */
function onEscape(close: () => void) {
  return (event: React.KeyboardEvent) => {
    if (event.key !== 'Escape') return
    if ((event.target as HTMLElement).closest('.xterm') !== null) return
    event.stopPropagation()
    close()
  }
}

/** A new task: describe it, Enter starts it. */
export function NewTaskCard({ onClose }: { onClose: () => void }): React.JSX.Element {
  const start = useSetAtom(startTaskAtom)
  const [text, setText] = useState('')
  const [busy, setBusy] = useState(false)
  const submit = async () => {
    if (busy || text.trim() === '') return
    setBusy(true)
    const res = await start(text)
    setBusy(false)
    if (res.ok) setText('')
  }
  return (
    <LiquidGlass
      role="dialog"
      aria-label="New task"
      data-slot="chat"
      data-at="tray"
      onKeyDown={onEscape(onClose)}
    >
      <div data-slot="chat-head">
        <span className="me-auto text-sm font-medium text-foreground">New task</span>
        <Button variant="ghost" size="icon-xs" aria-label="Close" onClick={onClose}>
          <XIcon aria-hidden="true" />
        </Button>
      </div>
      <div data-slot="chat-foot" className="flex-col items-stretch">
        <Textarea
          autoFocus
          rows={3}
          aria-label="Describe the task"
          placeholder="Describe the task, then press Enter"
          value={text}
          disabled={busy}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault()
              void submit()
            }
          }}
        />
      </div>
    </LiquidGlass>
  )
}

/** Why a session's words are not in the card: Holi's main side is older
 *  than the card (it was not restarted), or its transcript is not found. */
type Unreadable = 'restart' | 'missing' | null

/** A session's latest exchange, read again while it works, and why not when
 *  it could not be, so the card does not claim nothing was said. */
function useExchange(
  id: string,
  state: SessionRowState,
  pending: boolean,
): { exchange: Exchange | null; unreadable: Unreadable } {
  const remote = useAtomValue(activeRemoteAtom)
  const [exchange, setExchange] = useState<Exchange | null>(null)
  const [unreadable, setUnreadable] = useState<Unreadable>(null)
  useEffect(() => {
    if (remote === null) return
    let gone = false
    const load = () =>
      agentCap
        .exchange(remote, { id })
        .then((ex) => {
          if (gone) return
          setExchange(ex)
          setUnreadable(ex === null ? 'missing' : null)
        })
        .catch((err: unknown) => {
          if (gone) return
          const message = err instanceof Error ? err.message : String(err)
          setUnreadable(message.includes('no such method') ? 'restart' : 'missing')
        })
    void load()
    const busy = state === 'working' || state === 'needs-you' || pending
    const timer = busy ? setInterval(() => void load(), POLL_MS) : undefined
    return () => {
      gone = true
      clearInterval(timer)
    }
  }, [remote, id, state, pending])
  return { exchange, unreadable }
}

/** Whether a session takes a reply from the card: Claude Code's background
 *  sessions do, through their inbox; one Holi runs in a terminal does not. */
const repliable = (session: AgentSession | undefined): boolean =>
  session !== undefined && session.provider === 'claude' && session.signIn !== true

export function SessionChatCard({
  id,
  x,
  prompt: described,
  onClose,
  onDelete,
}: {
  id: string
  /** The middle of its orb, from the layer's left edge; without one the
   *  card sits over the tray. */
  x?: number
  /** The task as it was just described, for a session not listed yet. */
  prompt?: string
  onClose: () => void
  onDelete: (row: SessionRow) => void
}): React.JSX.Element {
  const row = useAtomValue(sessionRowsAtom).find((r) => r.item.jobId === id)
  const session = useAtomValue(agentSessionsAtom).find((s) => s.id === id)
  const openRow = useSetAtom(openSessionRowAtom)
  const closeRow = useSetAtom(closeSessionRowAtom)
  const reply = useSetAtom(replyAtom)
  const respawn = useSetAtom(respawnSessionAtom)
  const [resuming, setResuming] = useState(false)
  const now = useNow()
  const [terminal, setTerminal] = useState(false)
  const [draft, setDraft] = useState('')
  /** What was just sent, shown as the prompt until the transcript has it. */
  const [sent, setSent] = useState<string | null>(described ?? null)
  const state: SessionRowState = row?.state ?? (session === undefined ? 'working' : 'idle')
  const { exchange, unreadable } = useExchange(id, state, sent !== null)
  const body = useRef<HTMLDivElement>(null)

  // A session that was there and has gone (stopped, archived) takes its card
  // with it. One just started is not listed yet, so absence alone says nothing.
  const seen = useRef(false)
  useEffect(() => {
    if (row !== undefined) seen.current = true
    else if (seen.current) onClose()
  }, [row, onClose])

  useEffect(() => {
    if (sent !== null && exchange?.prompt === sent) setSent(null)
  }, [exchange?.prompt, sent])

  // New words land at the bottom, where the eye is.
  useEffect(() => {
    const el = body.current
    if (el !== null) el.scrollTop = el.scrollHeight
  }, [exchange?.reply, exchange?.activity, sent])

  const title = row?.item.title ?? session?.name ?? described?.split('\n')[0] ?? NEW_SESSION
  const starting = row === undefined && session === undefined
  const prompt = sent ?? exchange?.prompt ?? null
  const answer = sent === null ? (exchange?.reply ?? null) : null
  const working = state === 'working' || sent !== null
  const canReply = repliable(session)
  const finished = state === 'idle' || state === 'done'
  /** Listed, but no session of the agent's runs it: nothing to reply to
   *  until it is resumed. */
  const ended = row !== undefined && session === undefined
  const resume = async () => {
    setResuming(true)
    const res = await respawn(id)
    setResuming(false)
    if (!res.ok) toast.error(`Couldn't resume ${title}. ${res.message}`)
  }
  const openAsTab = () => {
    onClose()
    if (row !== undefined) void openRow(row.item)
  }

  const archive = () => {
    if (row !== undefined) void closeRow(row.item)
    onClose()
  }
  const send = async () => {
    const text = draft.trim()
    if (text === '') return
    setDraft('')
    setSent(text)
    const res = await reply({ id, text })
    if (!res.ok) {
      setSent(null)
      setDraft(text)
      toast.error(`Couldn't send. ${res.message}`)
    }
  }

  return (
    <LiquidGlass
      role="dialog"
      aria-label={title}
      data-slot="chat"
      data-at={x === undefined ? 'tray' : 'orb'}
      data-terminal={terminal ? '' : undefined}
      data-session={id}
      style={x === undefined ? undefined : ({ '--cx': `${x}px` } as CSSProperties)}
      onKeyDown={onEscape(onClose)}
    >
      <div data-slot="chat-head">
        <AgentOrb
          seed={row?.item.key ?? `agent:${id}`}
          state={state}
          live={session !== undefined}
          tint={row?.item.by?.color}
          size="sm"
        />
        <div className="flex min-w-0 flex-1 flex-col">
          <span className="truncate text-sm font-medium text-foreground">{title}</span>
          <span
            className={cn(
              'truncate text-xs',
              state === 'needs-you'
                ? 'text-amber-700 dark:text-amber-300'
                : 'text-muted-foreground',
            )}
          >
            {row === undefined ? 'Starting…' : subline(row, now)}
          </span>
        </div>
        {row !== undefined && (
          <CardMenu
            row={row}
            canTerminal={!ended}
            terminal={terminal}
            onTerminal={() => setTerminal((t) => !t)}
            onArchive={archive}
            onDelete={() => onDelete(row)}
          />
        )}
        <Button
          variant="ghost"
          size="icon-xs"
          aria-label={`Open ${title} as a tab`}
          onClick={openAsTab}
        >
          <Maximize2Icon aria-hidden="true" />
        </Button>
        <Button variant="ghost" size="icon-xs" aria-label="Close" onClick={onClose}>
          <XIcon aria-hidden="true" />
        </Button>
      </div>

      {terminal ? (
        <LiquidWell>
          {/* Keyed, so another session gets a window of its own. */}
          <SessionView key={id} id={id} trackGeometry={false} />
        </LiquidWell>
      ) : (
        <>
          <div ref={body} data-slot="chat-body" className="text-sm text-foreground">
            {prompt !== null && <p data-slot="chat-prompt">{prompt}</p>}
            {answer !== null && (
              <p data-slot="chat-reply">
                <ReplyText text={answer} />
              </p>
            )}
            {state === 'needs-you' ? (
              <p className="text-xs text-amber-700 dark:text-amber-300">
                Waiting for you{row?.item.waitingFor ? `: ${row.item.waitingFor}` : ''}.
              </p>
            ) : working ? (
              <p role="status" className="motion-pulse text-xs text-muted-foreground">
                {exchange?.activity ?? 'Working…'}
              </p>
            ) : prompt === null && answer === null ? (
              <p className="text-xs text-muted-foreground">
                {unreadable === 'restart'
                  ? 'Restart Holi to see its replies here. Until then, open it as a tab.'
                  : unreadable === 'missing'
                    ? 'Its conversation can’t be read here. Open it as a tab to see it.'
                    : 'Nothing said yet.'}
              </p>
            ) : null}
          </div>
          <div data-slot="chat-foot" hidden={starting}>
            {ended ? (
              <Button
                variant="outline"
                size="sm"
                className="flex-1"
                disabled={resuming}
                onClick={() => void resume()}
              >
                <PlayIcon aria-hidden="true" />
                {resuming ? 'Resuming…' : 'Resume'}
              </Button>
            ) : state === 'needs-you' || !canReply ? (
              <Button
                variant="outline"
                size="sm"
                className="w-full"
                onClick={() => setTerminal(true)}
              >
                <SquareTerminalIcon aria-hidden="true" />
                {state === 'needs-you' ? 'Answer' : 'Reply in its terminal'}
              </Button>
            ) : (
              <Input
                aria-label={`Reply to ${title}`}
                placeholder={working ? 'Add to the task…' : 'Reply…'}
                value={draft}
                onChange={(e) => setDraft(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
                    e.preventDefault()
                    void send()
                  }
                }}
              />
            )}
            {finished && (
              <Button variant="secondary" size="sm" onClick={archive}>
                <ArchiveIcon aria-hidden="true" />
                Archive
              </Button>
            )}
          </div>
        </>
      )}
    </LiquidGlass>
  )
}

/** The card's ⋯: its terminal (while it runs), then the session's whole menu. */
function CardMenu({
  row,
  canTerminal,
  terminal,
  onTerminal,
  onArchive,
  onDelete,
}: {
  row: SessionRow
  /** Whether it has a terminal to show: a session that runs. */
  canTerminal: boolean
  terminal: boolean
  onTerminal: () => void
  onArchive: () => void
  onDelete: () => void
}): React.JSX.Element {
  const actions = useRowActions(row, { onRename: () => {}, onDelete, onClose: onArchive })
    // Rename lives on the orb's own menu, where its field can open.
    .filter((a) => a.kind === 'separator' || a.label !== 'Rename')
    .map((a) => (a.kind === 'item' && a.label === 'Close session' ? { ...a, label: 'Archive' } : a))
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="ghost" size="icon-xs" aria-label={`More for ${row.item.title}`}>
          <EllipsisIcon aria-hidden="true" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-52">
        {canTerminal && (
          <>
            <DropdownMenuItem onSelect={onTerminal}>
              <SquareTerminalIcon aria-hidden="true" />
              {terminal ? 'Hide terminal' : 'Show terminal'}
            </DropdownMenuItem>
            <DropdownMenuSeparator />
          </>
        )}
        <DropdownMenuActions actions={actions} />
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
