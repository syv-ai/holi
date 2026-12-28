import { useAtomValue, useStore } from 'jotai'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { toast } from '@/lib/toast'
import type { AgentProviderId, SyncState } from '@holi/shared'

import { Button } from '@/components/ui/button'
import {
  Popover,
  PopoverContent,
  PopoverDescription,
  PopoverHeader,
  PopoverTitle,
  PopoverTrigger,
} from '@/components/ui/popover'
import { Spinner } from '@/components/ui/spinner'
import { ConfirmDialog } from '@/composites/confirm-dialog'
import { withSavedBuffers } from '@/lib/buffer-registry'
import { trpc } from '@/lib/trpc'
import { useAgentService } from '@/state/agent-service'
import { agentCapability } from '@/state/document-runs'
import { agentProviderSettingAtom } from '@/state/settings'
import { activeRemoteAtom } from '@/state/vaults'

import { reconcilePrompt } from './reconcile-prompt'

type Unsettled = Extract<SyncState, { kind: 'conflict' | 'reconciling' }>
type HeldPush = Extract<SyncState, { kind: 'markers' }>
type Act = 'ask' | 'retry' | 'abandon' | 'push'

function unsettled(state: SyncState): Unsettled | HeldPush | null {
  return 'paths' in state ? state : null
}

const files = (count: number): string => `${count} file${count === 1 ? '' : 's'}`

const messageOf = (error: unknown): string =>
  error instanceof Error ? error.message : String(error)

function FileList({ paths }: { paths: readonly string[] }) {
  return (
    <ul className="type-body flex max-h-40 flex-col gap-1 overflow-y-auto">
      {paths.map((path) => (
        <li key={path} className="break-all">
          {path}
        </li>
      ))}
    </ul>
  )
}

function useDefaultAgent(remote: string): { label: string; missing: string | null } {
  const running = useAgentService() !== null
  const id = useAtomValue(agentProviderSettingAtom)
  const [providers, setProviders] = useState<
    readonly { id: string; label: string; installed: boolean }[] | null
  >(null)
  useEffect(() => {
    if (!running) return
    let live = true
    agentCapability<typeof providers>(remote, 'agent.providers', {})
      .then((list) => {
        if (live && Array.isArray(list)) setProviders(list)
      })
      .catch(() => undefined)
    return () => {
      live = false
    }
  }, [remote, running])
  const provider = providers?.find((candidate) => candidate.id === id)
  const label = provider?.label ?? 'the agent'
  if (!running)
    return { label, missing: 'No agent is running in this vault, so none can be asked.' }
  if (provider?.installed === false)
    return { label, missing: `${label} is not installed on this computer, so it cannot be asked.` }
  return { label, missing: null }
}

function ConflictPanel({
  remote,
  shown,
  busy,
  onAsk,
  onRetry,
  onAbandon,
  waiting,
  onOpenSession,
}: {
  remote: string
  shown: Unsettled
  busy: Act | null
  onAsk: () => void
  onRetry: () => void
  onAbandon: () => void
  waiting: { path: string; session: string; name: string; turn: string } | null
  onOpenSession: (session: string) => void
}) {
  const agent = useDefaultAgent(remote)
  const open = shown.kind === 'reconciling'
  const halfway = open && shown.halfway === true
  const copy = halfway
    ? {
        title: 'The merge stopped halfway',
        text: 'Part of it is still in the vault folder. Nothing is committed or synced until you abandon it.',
      }
    : open
      ? {
          title: `Reconciling ${files(shown.paths.length)}`,
          text: 'The merge is open in the vault. Your edits are saved on this computer, but nothing is committed or synced until the merge is finished.',
        }
      : {
          title: `${files(shown.paths.length)} conflict${shown.paths.length === 1 ? 's' : ''}`,
          text: 'Changed both here and on GitHub. Your edits are safe on this computer, but nothing is sent or fetched until this is settled.',
        }
  return (
    <>
      <PopoverHeader>
        <PopoverTitle>{copy.title}</PopoverTitle>
        <PopoverDescription>{copy.text}</PopoverDescription>
      </PopoverHeader>
      <FileList paths={shown.paths} />
      {waiting === null ? null : (
        <div className="type-body flex flex-wrap items-center justify-between gap-2">
          <span className="min-w-0 break-all">
            Waiting for “{waiting.name}” to finish editing {waiting.path}.
          </span>
          <Button size="sm" variant="quiet" onClick={() => onOpenSession(waiting.session)}>
            Open session
          </Button>
        </div>
      )}
      {halfway || agent.missing === null ? null : <p className="type-label">{agent.missing}</p>}
      <div className="flex flex-wrap items-center justify-end gap-2">
        {open ? (
          <Button size="sm" variant="ghost" disabled={busy !== null} onClick={onAbandon}>
            {busy === 'abandon' ? <Spinner data-icon="inline-start" /> : null}
            Abandon the merge
          </Button>
        ) : (
          <Button size="sm" variant="ghost" disabled={busy !== null} onClick={onRetry}>
            {busy === 'retry' ? <Spinner data-icon="inline-start" /> : null}
            Try again
          </Button>
        )}
        {halfway ? null : (
          <Button size="sm" disabled={busy !== null || agent.missing !== null} onClick={onAsk}>
            {busy === 'ask' ? <Spinner data-icon="inline-start" /> : null}
            Ask {agent.label} to reconcile
          </Button>
        )}
      </div>
    </>
  )
}

export function SyncConflict({
  remote,
  state,
  onPlainClick,
  children,
}: {
  remote: string
  state: SyncState
  onPlainClick: () => void
  children: ReactNode
}) {
  const store = useStore()
  const agent = useAgentService()
  const now = unsettled(state)
  const [shown, setShown] = useState<Unsettled | HeldPush | null>(now)
  const [open, setOpen] = useState(false)
  const panel = useRef<HTMLDivElement>(null)
  const [busy, setBusy] = useState<Act | null>(null)
  const [waiting, setWaiting] = useState<{
    path: string
    session: string
    name: string
    turn: string
  } | null>(null)
  const [losing, setLosing] = useState<{ paths: readonly string[]; again: boolean } | null>(null)
  const mounted = useRef(false)

  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])

  if (now !== null && now !== shown) setShown(now)
  if (now === null && busy === null && open) setOpen(false)
  if (now?.kind !== 'reconciling' && losing !== null) setLosing(null)

  async function run(act: Act, work: () => Promise<void>): Promise<void> {
    if (busy !== null) return
    setBusy(act)
    try {
      await work()
    } catch (error) {
      toast.error(messageOf(error))
    } finally {
      setWaiting(null)
      setBusy(null)
    }
  }

  const ask = () =>
    run('ask', async () => {
      if (agent === null) return
      const alreadyOpen = now?.kind === 'reconciling'
      const provider = alreadyOpen
        ? null
        : (await agentCapability<{ provider: AgentProviderId }>(remote, 'agent.default', {}))
            .provider
      if (!mounted.current || store.get(activeRemoteAtom) !== remote) return
      let result = await withSavedBuffers(() => trpc.sync.reconcile.mutate({ remote }))
      if (result === undefined || !mounted.current || store.get(activeRemoteAtom) !== remote) return
      while (result.kind === 'waiting') {
        setWaiting({
          path: result.path,
          session: result.session,
          name: result.name,
          turn: result.turn,
        })
        await trpc.sync.waitForTurn.query({ remote, turn: result.turn })
        if (!mounted.current || store.get(activeRemoteAtom) !== remote) return
        setWaiting(null)
        result = await withSavedBuffers(() => trpc.sync.reconcile.mutate({ remote }))
        if (result === undefined || !mounted.current || store.get(activeRemoteAtom) !== remote)
          return
      }
      setWaiting(null)
      if (result.kind === 'refused')
        throw new Error(alreadyOpen ? result.reason : `The merge was not opened. ${result.reason}`)
      if (result.kind === 'settled') {
        setOpen(false)
        toast.success('The files no longer conflict, and the changes are merged.')
        return
      }
      const started =
        store.get(activeRemoteAtom) === remote
          ? await agent
              .startOnce({
                ...(provider === null ? {} : { provider }),
                work: result.merge,
                name: 'Reconcile a sync conflict',
                prompt: reconcilePrompt(result.paths),
              })
              .catch((error: unknown) => ({ ok: false as const, message: messageOf(error) }))
          : { ok: false as const, message: 'The vault changed before the session opened.' }
      if (started.ok) {
        setOpen(false)
        return
      }
      const mayRun = 'cleanupUnconfirmed' in started && started.cleanupUnconfirmed === true
      const left =
        alreadyOpen || mayRun ? null : await trpc.sync.abandon.mutate({ remote, agreed: [] })
      const stays = left?.kind === 'refused' || left?.kind === 'loses'
      throw new Error(
        `Couldn’t start the session. ${started.message}${stays ? ' The merge is still open.' : ''}`,
      )
    })

  const retry = () =>
    run('retry', async () => {
      const after = await withSavedBuffers(() => trpc.sync.retry.mutate({ remote }))
      if (after?.kind === 'conflict' && panel.current === null)
        toast.info('Tried again, and it still conflicts.')
    })

  const askToAbandon = () =>
    run('abandon', async () => {
      const paths = await withSavedBuffers(() => trpc.sync.lostByAbandon.query({ remote }))
      setOpen(false)
      setLosing({ paths: paths ?? [], again: false })
    })

  async function abandon(): Promise<boolean> {
    if (losing === null) return true
    const agreed = [...losing.paths]
    const result = await withSavedBuffers(() => trpc.sync.abandon.mutate({ remote, agreed }))
    if (result?.kind === 'refused') throw new Error(result.reason)
    if (result?.kind === 'loses') {
      setLosing({ paths: result.paths, again: true })
      return false
    }
    if (result?.kind === 'settled') toast.info('The merge was already finished.')
    if (result?.kind === 'abandoned' && result.restored !== undefined)
      toast.info(`Put back whole: ${result.restored.join(', ')}`)
    return true
  }

  const mayPutBack =
    shown?.kind === 'reconciling' && shown.halfway === true
      ? 'Holi may put back whole a file that is now missing, empty or cut short, also if you did that yourself, and then names it.'
      : null

  return (
    <>
      <Popover
        open={open && shown !== null}
        onOpenChange={(next) => {
          if (next && now === null) onPlainClick()
          else setOpen(next)
        }}
      >
        <PopoverTrigger asChild>{children}</PopoverTrigger>
        <PopoverContent ref={panel} side="top" align="start" size="xl">
          {shown === null ? null : shown.kind === 'markers' ? (
            <>
              <PopoverHeader>
                <PopoverTitle>Push paused</PopoverTitle>
                <PopoverDescription>
                  Remove the conflict markers before syncing, or push if they’re intentional.
                </PopoverDescription>
              </PopoverHeader>
              <FileList paths={shown.paths} />
              <div className="flex justify-end">
                <Button
                  size="sm"
                  disabled={busy !== null || now !== shown}
                  onClick={() =>
                    void run('push', async () => {
                      await trpc.sync.pushAnyway.mutate({ remote, oid: shown.oid })
                    })
                  }
                >
                  {busy === 'push' ? <Spinner data-icon="inline-start" /> : null}
                  Push anyway
                </Button>
              </div>
            </>
          ) : (
            <ConflictPanel
              remote={remote}
              shown={shown}
              busy={busy}
              onAsk={() => void ask()}
              onRetry={() => void retry()}
              onAbandon={() => void askToAbandon()}
              waiting={waiting}
              onOpenSession={(session) => {
                if (agent !== null)
                  void agent
                    .show({ session, live: true })
                    .then((result) => {
                      if (result.ok) setOpen(false)
                      else toast.error(result.message)
                    })
                    .catch((error: unknown) => toast.error(messageOf(error)))
              }}
            />
          )}
        </PopoverContent>
      </Popover>
      <ConfirmDialog
        open={losing !== null}
        onOpenChange={(next) => {
          if (!next) setLosing(null)
        }}
        title="Abandon the merge?"
        description={
          losing === null || losing.paths.length === 0
            ? `The conflicting files go back to how they were here before the merge. ${mayPutBack ?? 'Nothing written since then is lost.'} The conflict stays, and syncing stays stopped until it is settled.`
            : `${losing.again ? 'More was written while you were asked. ' : ''}What you or an agent wrote in ${losing.paths.length === 1 ? 'this file' : 'these files'} since the merge began is thrown away. Edits to other files are kept. ${mayPutBack === null ? '' : `${mayPutBack} `}The conflict stays, and syncing stays stopped until it is settled.`
        }
        confirmLabel="Abandon the merge"
        cancelLabel="Keep the merge"
        destructive
        onConfirm={abandon}
      >
        {losing === null || losing.paths.length === 0 ? null : <FileList paths={losing.paths} />}
      </ConfirmDialog>
    </>
  )
}
