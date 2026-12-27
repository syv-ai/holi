/**
 * After MonoCode's `SessionPane` (MIT, Copyright (c) 2026 Nick; see NOTICE.md).
 */
import { useAtomValue, useSetAtom } from 'jotai'
import { Inbox, SquarePen, TerminalSquare } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { IconStackEmpty } from '@/components/ui/icon-stack-empty'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import {
  Frame,
  FrameDescription,
  FrameFooter,
  FrameHeader,
  FramePanel,
  FrameTitle,
} from '@/components/ui/frame'
import { Input } from '@/components/ui/input'
import {
  activeRemoteAtom,
  activeVaultSettingsAtom,
  agentsSlotsAtom,
  openSettingsSectionAtom,
  useNow,
} from '@/plugin-api'
import { agentCap } from '../agent-cap'
import { isPiRun } from '../lib/pi-run'
import { SessionTerminal } from '../session-terminal'
import { inboxCountAtom } from '../state/agents-status'
import { inboxAtom } from '../state/inbox'
import { agentsViewAtom, agentsViewOf, viewTerminalsAtom } from '../state/agents-view'
import { newSessionProviderAtom, providerLabel, providersAtom } from '../state/providers'
import { newSessionAtom, sessionRowsAtom } from '../state/session-list'
import { SessionCard } from '../sessions/session-card'
import { SessionSearch } from '../sessions/session-filters'
import { SessionHistory } from '../sessions/session-list'
import {
  agentGeometryAtom,
  agentSessionsAtom,
  agentTerminalsAtom,
  type AgentSession,
} from '../state/sessions'
import { InboxEntries } from './inbox-entries'
import { MemoryList } from './memory-list'
import { Skeleton } from '@/components/ui/skeleton'

function Bar({
  children,
  end,
}: {
  children: React.ReactNode
  end?: React.ReactNode
}): React.JSX.Element {
  return (
    <div className="flex h-12 shrink-0 items-center gap-2 border-b border-divider pe-3 ps-4 text-sm">
      <div className="flex min-w-0 flex-1 items-center gap-2">{children}</div>
      {end !== undefined && <div className="flex shrink-0 items-center gap-0.5">{end}</div>}
    </div>
  )
}

function InboxView(): React.JSX.Element {
  const sessions = useAtomValue(agentSessionsAtom)
  const rows = useAtomValue(sessionRowsAtom)
  const slots = useAtomValue(agentsSlotsAtom)
  const count = useAtomValue(inboxCountAtom)
  const entries = useAtomValue(inboxAtom).entries.length
  const setView = useSetAtom(agentsViewAtom)
  const create = useSetAtom(newSessionAtom)
  const now = useNow()
  const ids = new Set(sessions.filter((s) => s.state === 'needs-you').map((s) => s.id))
  const waiting = rows.filter((r) => r.item.jobId !== undefined && ids.has(r.item.jobId))
  return (
    <>
      <Bar>
        <span className="font-medium">Inbox</span>
        {count > 0 && <span className="text-muted-foreground tabular-nums">{count}</span>}
      </Bar>
      {count === 0 && entries === 0 ? (
        <IconStackEmpty
          icon={Inbox}
          title="Nothing needs you"
          description="A session waiting on a permission prompt or a question lands here, and so does what an agent asks you to look at, a teammate's mention, and a Holi that asks for you."
          action={{
            label: 'New session',
            icon: SquarePen,
            onClick: () => void create(),
          }}
        />
      ) : (
        <div className="min-h-0 flex-1 overflow-y-auto">
          <div className="mx-auto flex w-full max-w-2xl flex-col gap-6 px-6 py-6">
            {waiting.length > 0 && (
              <section aria-label="Sessions waiting on you" className="flex flex-col gap-2">
                <h2 className="type-eyebrow">Waiting on you</h2>
                <div className="flex flex-col gap-1">
                  {waiting.map((row) => (
                    <SessionCard
                      key={row.item.key}
                      row={row}
                      now={now}
                      focusable
                      onFocus={() => {}}
                      onOpen={() => setView({ kind: 'session', id: row.item.jobId ?? '' })}
                    />
                  ))}
                </div>
              </section>
            )}
            <InboxEntries />
            {slots.map((slot) =>
              slot.inbox === undefined ? null : <slot.inbox key={slot.plugin} />,
            )}
          </div>
        </div>
      )}
    </>
  )
}

function HomeView(): React.JSX.Element {
  const historyEnabled = useAtomValue(activeVaultSettingsAtom)?.agentHistory ?? true
  const create = useSetAtom(newSessionAtom)
  const provider = useAtomValue(newSessionProviderAtom)
  const providers = useAtomValue(providersAtom)
  const setView = useSetAtom(agentsViewAtom)
  return (
    <IconStackEmpty
      icon={TerminalSquare}
      title="No session here"
      description={`Start one and it opens in its terminal, in ${provider === null ? 'your default agent' : providerLabel(providers, provider)}. Use the sidebar's + to choose an agent.`}
      action={{ label: 'New session', icon: SquarePen, onClick: () => void create() }}
      secondary={
        historyEnabled
          ? { label: 'History', onClick: () => setView({ kind: 'history' }) }
          : undefined
      }
    />
  )
}

function HistoryView(): React.JSX.Element {
  return (
    <>
      <Bar>
        <span className="font-medium">History</span>
      </Bar>
      <div className="min-h-0 flex-1 overflow-y-auto" data-agents-history="">
        <div className="mx-auto flex w-full max-w-2xl flex-col gap-4 px-6 py-6">
          <SessionSearch />
          <SessionHistory />
        </div>
      </div>
    </>
  )
}

function PiRunView({ session }: { session: AgentSession }): React.JSX.Element {
  const remote = useAtomValue(activeRemoteAtom)
  const [text, setText] = useState('')
  const [sending, setSending] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const send = async () => {
    if (remote === null || sending || text.trim() === '') return
    setSending(true)
    setError(null)
    try {
      await agentCap.message(remote, { session: session.id, text: text.trim() })
      setText('')
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setSending(false)
    }
  }
  const usage = session.usage
  const canMessage = session.outcome !== 'failed' && session.outcome !== 'aborted'
  return (
    <div className="flex min-h-0 flex-1 overflow-y-auto p-6">
      <Frame className="mx-auto w-full max-w-2xl self-start">
        <FrameHeader>
          <FrameTitle>{session.name}</FrameTitle>
          <FrameDescription role="status">
            Pi background run ·{' '}
            {session.state === 'working' ? 'Working' : (session.outcome ?? 'Idle')}
          </FrameDescription>
        </FrameHeader>
        <FramePanel>
          <div className="flex flex-col gap-3 text-sm">
            {session.model && <p>Model: {session.model}</p>}
            {usage?.total !== undefined && <p>Tokens: {usage.total.toLocaleString()}</p>}
            {usage?.cost !== undefined && <p>Cost: ${usage.cost.toFixed(4)}</p>}
            {session.contextPercent !== undefined && <p>Context: {session.contextPercent}%</p>}
            {session.outcome === 'failed' && (
              <Alert variant="destructive">
                <AlertTitle>Pi run failed</AlertTitle>
                <AlertDescription>
                  {session.error ?? 'Pi could not finish this run.'}
                </AlertDescription>
              </Alert>
            )}
            {session.outcome === 'aborted' && <p>Run stopped.</p>}
            {session.state === 'working' && !session.model && <Skeleton className="h-4 w-1/2" />}
          </div>
        </FramePanel>
        {canMessage && (
          <FrameFooter>
            <div className="flex w-full gap-2">
              <Input
                aria-label="Follow up with Pi"
                placeholder="Follow up with Pi"
                value={text}
                onChange={(event) => setText(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === 'Enter') void send()
                }}
              />
              <Button
                type="button"
                disabled={sending || text.trim() === ''}
                onClick={() => void send()}
              >
                Send
              </Button>
            </div>
          </FrameFooter>
        )}
        {error && (
          <Alert variant="destructive">
            <AlertTitle>Could not send</AlertTitle>
            <AlertDescription>{error}</AlertDescription>
          </Alert>
        )}
      </Frame>
    </div>
  )
}

function MemoryView(): React.JSX.Element {
  const remote = useAtomValue(activeRemoteAtom)
  return (
    <>
      <Bar>
        <span className="font-medium">Memory</span>
      </Bar>
      <div className="min-h-0 flex-1 overflow-y-auto" data-agents-memory="">
        <div className="mx-auto flex w-full max-w-2xl flex-col gap-4 px-6 py-6">
          <MemoryList key={remote ?? ''} />
        </div>
      </div>
    </>
  )
}

function SessionView({ id, visible }: { id: string; visible: boolean }): React.JSX.Element {
  const remote = useAtomValue(activeRemoteAtom)
  const session = useAtomValue(agentSessionsAtom).find((row) => row.id === id)
  const geometry = useAtomValue(agentGeometryAtom)
  const setGeometry = useSetAtom(agentGeometryAtom)
  const owned = useAtomValue(viewTerminalsAtom)[id]
  const setOwned = useSetAtom(viewTerminalsAtom)
  const [terminal, setTerminal] = useState<{ remote: string | null; id: string } | null>(
    owned === undefined ? null : { remote, id: owned },
  )
  const terminalId = terminal?.remote === remote ? terminal.id : null
  const [error, setError] = useState<string | null>(null)
  const [attempt, setAttempt] = useState(0)
  const opened = useRef<string | null>(owned ?? null)

  useEffect(() => {
    if (remote === null || session?.closed) return
    let gone = false
    if (opened.current === null) {
      void agentCap.open(remote, { attach: id, ...geometry }).then((res) => {
        if (gone) {
          if (res.ok) void agentCap.detach(remote, { id: res.terminalId })
          return
        }
        if (res.ok) {
          opened.current = res.terminalId
          setTerminal({ remote, id: res.terminalId })
          setOwned((terminals) => ({ ...terminals, [id]: res.terminalId }))
          setError(null)
        } else setError(res.message)
      })
    }
    return () => {
      gone = true
      if (opened.current !== null) void agentCap.detach(remote, { id: opened.current })
      opened.current = null
      setTerminal(null)
      setOwned((t) => {
        const { [id]: _gone, ...rest } = t
        return rest
      })
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [remote, id, attempt, session?.closed])

  if (session?.closed) {
    return (
      <IconStackEmpty
        icon={TerminalSquare}
        title={session.outcome === 'failed' ? 'Vault app copy failed' : 'Session ended'}
        description={session.error ?? session.message ?? 'The session has finished.'}
        role="status"
      />
    )
  }
  if (error !== null) {
    return (
      <IconStackEmpty
        icon={TerminalSquare}
        title="Couldn't open its terminal"
        description={error}
        role="alert"
        action={{
          label: 'Retry',
          onClick: () => {
            setError(null)
            setAttempt((n) => n + 1)
          },
        }}
      />
    )
  }
  if (terminalId === null) {
    return (
      <div
        className="flex flex-1 flex-col gap-2 p-6"
        role="status"
        aria-label="Opening the terminal"
      >
        <Skeleton className="h-4 w-2/3" />
        <Skeleton className="h-4 w-1/2" />
        <Skeleton className="h-4 w-3/5" />
      </div>
    )
  }
  return (
    <SessionTerminal
      key={terminalId}
      terminalId={terminalId}
      sessionId={id}
      focusId={`session:${id}`}
      provider={session?.provider as 'pi' | 'claude' | 'codex' | undefined}
      visible={visible}
      onGeometry={(cols, rows) => setGeometry({ cols, rows })}
    />
  )
}

export function AgentsView({
  selection,
  visible = true,
}: {
  selection: { owner: string; id: string } | null
  visible?: boolean
}): React.JSX.Element {
  const view = agentsViewOf(selection)
  const settings = useAtomValue(activeVaultSettingsAtom)
  const openSettings = useSetAtom(openSettingsSectionAtom)
  const optional =
    view.kind === 'inbox'
      ? { name: 'Inbox', enabled: settings?.agentInbox }
      : view.kind === 'history'
        ? { name: 'History', enabled: settings?.agentHistory }
        : view.kind === 'memory'
          ? { name: 'Memory', enabled: settings?.agentMemory }
          : null
  const sessions = useAtomValue(agentSessionsAtom)
  const viewTerminals = useAtomValue(viewTerminalsAtom)
  const terminals = useAtomValue(agentTerminalsAtom)
  const slots = useAtomValue(agentsSlotsAtom)
  const slot = view.kind === 'slot' ? slots.find((s) => s.plugin === view.owner) : undefined
  const Home = slots.find((s) => s.home !== undefined)?.home ?? HomeView

  const missing =
    (view.kind === 'session' &&
      !sessions.some((s) => s.id === view.id) &&
      !terminals.some(
        (terminal) => terminal.id === viewTerminals[view.id] && terminal.launchedFor === view.id,
      )) ||
    (view.kind === 'slot' && slot?.main === undefined)

  if (optional !== null && settings === null) {
    return <Skeleton className="flex-1" aria-label="Loading feature settings" />
  }
  if (optional !== null && !optional.enabled) {
    return (
      <IconStackEmpty
        icon={Inbox}
        title={`${optional.name} is off`}
        description="Enable it in Settings to use it in this vault."
        action={{ label: 'Open Settings', onClick: () => openSettings('general') }}
      />
    )
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col" data-agents-main={view.kind}>
      {view.kind === 'session' && !missing ? (
        isPiRun(sessions.find((s) => s.id === view.id)?.provider, view.id) ? (
          <PiRunView key={view.id} session={sessions.find((s) => s.id === view.id)!} />
        ) : (
          <SessionView key={view.id} id={view.id} visible={visible} />
        )
      ) : view.kind === 'slot' && slot?.main !== undefined ? (
        <slot.main key={view.id} id={view.id} />
      ) : view.kind === 'inbox' ? (
        <InboxView />
      ) : view.kind === 'history' ? (
        <HistoryView />
      ) : view.kind === 'memory' ? (
        <MemoryView />
      ) : (
        <Home />
      )}
    </div>
  )
}
