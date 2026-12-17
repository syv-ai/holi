import { randomUUID } from 'node:crypto'
import type { TerminalCommand } from '../provider'
import { AgentRuntime, type AgentRuntimeDeps, type PidState, type SpawnPty } from './pty'
import { TerminalMirror } from './terminal-mirror'
import { TerminalAppearanceProtocol } from './terminal-appearance'

const bracketedPaste = (text: string): string => `\x1b[200~${text}\x1b[201~`

const PASTE_SETTLE_MS = 200
const PASTE_BACKSTOP_MS = 5_000

export interface TerminalSummary {
  id: string
  launchedFor: string | null
  title: string
}

export type PresentationLease = () => boolean

/** @public */
export interface OpenArgs {
  lease: PresentationLease
  remote: string
  cwd: string
  command: TerminalCommand | null
  notInstalled: string
  attach?: string
  retainOnExit?: boolean
  onInput?(data: string): void
  onOutput?(data: string): void
  onProgramStatus?(status: import('./terminal-appearance').ProgramStatus | null): void
  onDraining?(physical?: Promise<void>): void
  onStartupCleanup?(work: Promise<void>): void
  onExit?(title?: string, signal?: AbortSignal, nonAdmission?: true): void | Promise<void>
  onExitAbandoned?(): void
  onRetired?(): void
  cols?: number
  rows?: number
  notice?: string
}

export interface AgentTerminalsDeps {
  emit(remote: string, name: string, payload: unknown, guard?: () => boolean): void
  activationSignal?: AbortSignal
  spawnPty?: SpawnPty
  platform?: AgentRuntimeDeps['platform']
  launchWindowsPty?: AgentRuntimeDeps['launchWindowsPty']
  probePid?: (pid: number) => PidState
  superviseGroup?: AgentRuntimeDeps['superviseGroup']
  killGraceMs?: number
  killBackstopMs?: number
  pasteSettleMs?: number
  pasteBackstopMs?: number
  log?: (msg: string) => void
}

export interface AgentTerminals {
  open(args: OpenArgs): { ok: true; id: string } | { ok: false; message: string }
  attach(id: string, lease: PresentationLease): Promise<string>
  claim(id: string, lease: PresentationLease): boolean
  discard(id: string, originatingLease: PresentationLease): Promise<boolean>
  write(id: string, data: string, lease: PresentationLease): void
  resize(id: string, cols: number, rows: number, lease: PresentationLease): void
  paste(id: string, text: string, lease: PresentationLease): boolean
  setAppearance(id: string, appearance: unknown, lease: PresentationLease): void
  close(id: string): Promise<void>
  closeAll(): Promise<void>
  list(): TerminalSummary[]
  launchedFor(sessionId: string): string | null
  listTerminal(): string | null
}

interface Attachment {
  lease: PresentationLease
  ready: boolean
  pending: Array<{ data: string; sequence: number }>
}

interface Terminal {
  id: string
  remote: string
  launchedFor: string | null
  title: string
  runtime: AgentRuntime
  mirror: TerminalMirror
  appearance: TerminalAppearanceProtocol
  onInput: ((data: string) => void) | undefined
  attachment?: Attachment
  lease: PresentationLease
  claimant?: PresentationLease
  retainOnExit: boolean
  draining: boolean
  hidden: boolean
  closeWork?: Promise<void>
  ready: boolean
  settling: boolean
  pending: Array<{ text: string; lease: PresentationLease }>
  timers: ReturnType<typeof setTimeout>[]
}

export function createAgentTerminals(deps: AgentTerminalsDeps): AgentTerminals & {
  joinFailedStarts(): Promise<void>
} {
  const log = deps.log ?? ((msg: string) => console.log(`[agent-terminals] ${msg}`))
  const settleMs = deps.pasteSettleMs ?? PASTE_SETTLE_MS
  const backstopMs = deps.pasteBackstopMs ?? PASTE_BACKSTOP_MS
  const terminals = new Map<string, Terminal>()
  const failedStarts = new Map<string | null, Promise<void>>()
  deps.activationSignal?.addEventListener(
    'abort',
    () => {
      for (const t of terminals.values()) void t.runtime.kill().catch(() => {})
    },
    { once: true },
  )
  let lastPushed = ''
  const valid = (lease: PresentationLease): boolean => {
    try {
      return lease()
    } catch {
      return false
    }
  }

  const rows = (published = false): TerminalSummary[] =>
    [...terminals.values()]
      .filter((t) => !published || !t.hidden)
      .map(({ id, launchedFor, title }) => ({ id, launchedFor, title }))

  const pushList = (remote: string): void => {
    const next = rows(true)
    const encoded = JSON.stringify(next)
    if (encoded === lastPushed) return
    deps.emit(remote, 'terminals', next)
    lastPushed = encoded
  }

  function emitData(t: Terminal, attachment: Attachment, data: string): void {
    deps.emit(
      t.remote,
      'pty-data',
      { id: t.id, data },
      () => terminals.get(t.id) === t && t.attachment === attachment && valid(attachment.lease),
    )
  }

  function markReady(t: Terminal): void {
    if (t.ready) return
    t.ready = true
    for (const item of t.pending.splice(0))
      if (valid(item.lease)) t.runtime.write(bracketedPaste(item.text), item.lease)
  }

  function stopInput(t: Terminal): void {
    for (const timer of t.timers.splice(0)) clearTimeout(timer)
    t.pending.length = 0
  }

  async function joinCloses(work: Promise<void>[]): Promise<void> {
    const results = await Promise.allSettled(work)
    const errors = results.flatMap((r) => (r.status === 'rejected' ? [r.reason] : []))
    if (errors.length === 1) throw errors[0]
    if (errors.length > 1) throw new AggregateError(errors, 'Terminal cleanup failed.')
  }

  const api: ReturnType<typeof createAgentTerminals> = {
    open({
      remote,
      cwd,
      command,
      notInstalled,
      attach,
      retainOnExit,
      onInput,
      onOutput,
      onProgramStatus,
      onDraining,
      onStartupCleanup,
      onExit,
      onExitAbandoned,
      onRetired,
      cols,
      rows,
      notice,
      lease,
    }) {
      if (!valid(lease)) return { ok: false, message: 'The presentation is no longer active.' }
      if (deps.activationSignal?.aborted)
        return { ok: false, message: 'The vault was left before the terminal opened.' }
      if (command === null) return { ok: false, message: notInstalled }
      const key = attach ?? null
      const failed = failedStarts.get(key)
      if (failed !== undefined) {
        onStartupCleanup?.(failed)
        return { ok: false, message: 'Previous terminal launch cleanup is unconfirmed.' }
      }
      if ([...terminals.values()].some((t) => t.launchedFor === key && t.draining))
        return { ok: false, message: 'The previous terminal is still closing.' }
      const id = randomUUID()
      const mirror = new TerminalMirror(cols ?? 80, rows ?? 24)
      if (notice !== undefined) mirror.write(notice)
      const runtime = new AgentRuntime({
        ...(deps.activationSignal && { activationSignal: deps.activationSignal }),
        ...(deps.spawnPty === undefined ? {} : { spawnPty: deps.spawnPty }),
        ...(deps.platform === undefined ? {} : { platform: deps.platform }),
        ...(deps.launchWindowsPty === undefined ? {} : { launchWindowsPty: deps.launchWindowsPty }),
        ...(deps.superviseGroup === undefined ? {} : { superviseGroup: deps.superviseGroup }),
        ...(deps.probePid === undefined ? {} : { probePid: deps.probePid }),
        ...(deps.killGraceMs === undefined ? {} : { killGraceMs: deps.killGraceMs }),
        ...(deps.killBackstopMs === undefined ? {} : { killBackstopMs: deps.killBackstopMs }),
      })
      const t: Terminal = {
        id,
        remote,
        launchedFor: attach ?? null,
        title: '',
        runtime,
        mirror,
        appearance: new TerminalAppearanceProtocol(),
        onInput,
        lease,
        claimant: lease,
        retainOnExit: retainOnExit ?? false,
        draining: false,
        hidden: false,
        ready: false,
        settling: false,
        pending: [],
        timers: [],
      }
      mirror.onTitle((title) => {
        t.title = title
        pushList(remote)
      })
      let hasOutput = false
      runtime.onDraining((physical) => {
        t.draining = true
        stopInput(t)
        onDraining?.(physical)
      })
      runtime.onData((data) => {
        hasOutput = true
        if (!t.draining)
          for (const reply of t.appearance.feed(data, (status) => onProgramStatus?.(status)))
            runtime.write(reply)
        const sequence = mirror.write(data)
        onOutput?.(data)
        const attachment = t.attachment
        if (attachment?.ready) emitData(t, attachment, data)
        else attachment?.pending.push({ data, sequence })
        if (!t.draining && !t.ready && !t.settling) {
          t.settling = true
          t.timers.push(setTimeout(() => markReady(t), settleMs))
        }
      })
      runtime.onExit((e, signal) => {
        const finish = () => {
          signal?.throwIfAborted()
          if (e.nonAdmission) t.retainOnExit = false
          log(`terminal ${id} exited (code ${e.exitCode})`)
          deps.emit(remote, 'pty-exit', { id, code: e.exitCode }, () =>
            valid(t.claimant ?? t.lease),
          )
          if (!t.retainOnExit) {
            t.hidden = true
            pushList(remote)
            mirror.dispose()
          }
          return e.nonAdmission ? onExit?.(t.title, signal, true) : onExit?.(t.title, signal)
        }
        return hasOutput ? mirror.serialize().then(finish) : finish()
      })
      if (onExitAbandoned) runtime.onExitAbandoned(onExitAbandoned)
      runtime.onClosed(() => {
        if (!t.retainOnExit) terminals.delete(t.id)
        onRetired?.()
      })
      try {
        runtime.start({
          bin: command.bin,
          args: command.args,
          cwd,
          env: command.env,
          ...(cols === undefined ? {} : { cols }),
          ...(rows === undefined ? {} : { rows }),
        })
      } catch (err: unknown) {
        mirror.dispose()
        const cleanup = runtime.failedLaunchCleanup
        if (cleanup !== undefined) {
          failedStarts.set(key, cleanup)
          void cleanup.then(
            () => failedStarts.delete(key),
            () => {},
          )
          onStartupCleanup?.(cleanup)
        }
        return { ok: false, message: err instanceof Error ? err.message : String(err) }
      }
      if (!t.draining) t.timers.push(setTimeout(() => markReady(t), backstopMs))
      terminals.set(id, t)
      pushList(remote)
      return { ok: true, id }
    },

    async attach(id, lease) {
      if (!valid(lease)) return ''
      const t = terminals.get(id)
      if (t === undefined) return ''
      const attachment: Attachment = { lease, ready: false, pending: [] }
      t.attachment = attachment
      t.claimant = lease
      const { state, through } = await t.mirror.snapshot()
      if (
        terminals.get(id) !== t ||
        t.attachment !== attachment ||
        !valid(lease) ||
        (t.draining && !t.retainOnExit)
      ) {
        if (t.attachment === attachment) t.attachment = undefined
        attachment.pending.length = 0
        return ''
      }
      attachment.ready = true
      for (const item of attachment.pending.splice(0))
        if (item.sequence > through) emitData(t, attachment, item.data)
      return state
    },

    claim(id, lease) {
      const t = terminals.get(id)
      if (!valid(lease) || t === undefined || (t.draining && !t.retainOnExit)) return false
      t.claimant = lease
      return true
    },

    async discard(id, originatingLease) {
      const t = terminals.get(id)
      if (t === undefined || t.claimant !== originatingLease) return false
      await api.close(id)
      return true
    },

    write(id, data, lease) {
      const t = terminals.get(id)
      if (!valid(lease) || t === undefined || t.draining) return
      t.runtime.write(data, lease, () => t.onInput?.(data))
    },

    resize(id, cols, rows, lease) {
      const t = terminals.get(id)
      if (!valid(lease) || t === undefined || t.draining) return
      t.runtime.resize(cols, rows, lease)
      t.mirror.resize(cols, rows)
    },

    paste(id, text, lease) {
      const t = terminals.get(id)
      if (!valid(lease) || t === undefined || t.draining) return false
      if (t.ready) t.runtime.write(bracketedPaste(text), lease)
      else t.pending.push({ text, lease })
      return true
    },

    setAppearance(id, appearance, lease) {
      const t = terminals.get(id)
      if (!valid(lease) || t === undefined || t.draining) return
      if (t.appearance.update(appearance)) t.runtime.write(t.appearance.notification(), lease)
    },

    close(id) {
      const t = terminals.get(id)
      if (t === undefined) return Promise.resolve()
      return (t.closeWork ??= t.runtime.kill().then(() => {
        if (terminals.get(id) !== t) return
        t.hidden = true
        pushList(t.remote)
        t.mirror.dispose()
        terminals.delete(id)
      }))
    },

    async joinFailedStarts() {
      await joinCloses([...failedStarts.values()])
    },

    async closeAll() {
      await joinCloses([
        ...failedStarts.values(),
        ...[...terminals.keys()].map((id) => api.close(id)),
      ])
    },

    list: () => rows(),

    launchedFor(sessionId) {
      for (const t of terminals.values()) if (t.launchedFor === sessionId) return t.id
      return null
    },

    listTerminal() {
      for (const t of terminals.values()) if (t.launchedFor === null) return t.id
      return null
    },
  }
  return api
}
