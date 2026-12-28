import { isUtf8 } from 'node:buffer'
import { readFile } from 'node:fs/promises'
import { isAbsolute } from 'node:path'
import {
  quoteIdentifier,
  RUN_PERMISSIONS,
  shownPathOrNull,
  merge3,
  vaultRelPath,
  type VaultRelPath,
  type VaultRun,
} from '@holi/shared'
import {
  cap,
  CapabilityError,
  DefaultAgentUnknownError,
  GitHistoricalPathMissingError,
  noParams,
  optionalStringParam,
  paramsObject,
  readableOrNull,
  removeDocFile,
  stringParam,
  VAULT_NOT_OPEN,
  within,
  withFileLocks,
  writableFile,
  writeAtomic,
  type CapabilityContext,
  type EndedRuns,
  type RangeFile,
} from '../../../../main/plugin-api'
import type { ActionResult, AgentSessions, Geometry, OpenResult, StartResult } from './sessions'
import type { AgentTerminals, PresentationLease, TerminalSummary } from './terminals'
import { JOB_ID, type SessionSummary } from '../claude/listing'
import {
  hasBackground,
  hasJobs,
  isProviderId,
  vaultRunOf,
  type AgentProvider,
  type ProviderId,
} from '../provider'
import type { FencedSessions } from './fenced'
import { createOneSession, type OneSessionDeps, type OneSessionResult } from './one-session'
import { jobMayRead, type JobResult, type Jobs, type JobScope } from './jobs'
import { openTurnLog, type TurnRecord } from './turn-log'
import type { HistoryGap, PtySessions } from './pty-sessions'
import { createAgentTabClose, type AgentTabCloseTarget } from './tab-close'

type ScopedResult =
  (Extract<JobResult, { ok: true }> & { provider: ProviderId }) | Extract<JobResult, { ok: false }>

export interface ProviderSummary {
  id: ProviderId
  label: string
  installed: boolean
  background: boolean
  jobs: boolean
  resumePicker: boolean
}

export interface AgentHistory {
  sessions: SessionSummary[]
  gap: HistoryGap | null
}

export const AGENT_NAMESPACES = ['agent'] as const

export interface AgentCapabilitiesDeps {
  sessions: Pick<
    AgentSessions,
    | 'ensure'
    | 'refresh'
    | 'sessions'
    | 'past'
    | 'open'
    | 'start'
    | 'launch'
    | 'watched'
    | 'send'
    | 'message'
    | 'stop'
    | 'goneRuns'
    | 'runStatus'
    | 'stopRuns'
    | 'respawn'
    | 'duplicate'
  >
  own: Pick<
    PtySessions,
    | 'sessions'
    | 'past'
    | 'pastGap'
    | 'hasPast'
    | 'reopen'
    | 'duplicate'
    | 'has'
    | 'ownsTerminal'
    | 'terminalOf'
    | 'discard'
    | 'start'
    | 'send'
    | 'stop'
  >
  jobs: Pick<Jobs, 'sessions' | 'has' | 'start' | 'message' | 'stop' | 'reply' | 'firstResult'>
  fenced: Pick<FencedSessions, 'start'>
  startedFor: Pick<OneSessionDeps, 'read' | 'write'>
  defaultProvider(): Promise<ProviderId>
  providers(): readonly AgentProvider[]
  terminals: Pick<AgentTerminals, 'list' | 'attach' | 'close' | 'claim'>
  presentationLease(): PresentationLease
  liveRemote(): string | null
  commitNow(): Promise<unknown>
  trackMutation?<T>(work: () => Promise<T>): Promise<T>
  agentHistoryEnabled?: () => boolean | Promise<boolean>
  killAgentSessionWhenClosing?: () => boolean | Promise<boolean>
  captureFinalization?: () => <T>(work: () => Promise<T>) => Promise<T>
  pi?: {
    stopOwned(id: string): Promise<ActionResult | null>
    sessions(): SessionSummary[]
    ran(id: string): boolean
    launch(args: {
      name: string
      prompt: string
      model?: string
      system?: string
      noTools?: boolean
      keep?: boolean
      reportToken?: string
    }): Promise<unknown>
    message(id: string, text: string): Promise<void>
    reply(id: string): string | null
  }
}

const notOpen = { ok: false as const, message: VAULT_NOT_OPEN }

const unknownAgent = (id: ProviderId) => ({
  ok: false as const,
  message: `${id} is not an agent on this machine. Choose the default in Settings, General, Agents.`,
})

const MAX_MESSAGE = 100_000
const STOP_WAIT_MS = 20_000
type TurnDiff =
  | { binary?: false; before: string; after: string }
  | { binary: true; before: string | null; after: string | null }

function binary(bytes: Buffer): boolean {
  return bytes.includes(0) || !isUtf8(bytes)
}

function binaryParam(value: unknown): string | null {
  if (
    value === null ||
    (typeof value === 'string' && Buffer.from(value, 'base64').toString('base64') === value)
  )
    return value
  throw new CapabilityError('BAD_REQUEST', 'Expected file bytes or a missing file.')
}

const TURN_READ_BUDGET = { maxBuffer: 4 * 1024 * 1024, timeout: 10_000 }

function turnPathAllowed(path: string): boolean {
  return shownPathOrNull(path) !== null
}

function countParam(raw: Record<string, unknown>, key: string): number | undefined {
  const value = raw[key]
  if (value === undefined || value === null) return undefined
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 1) {
    throw new CapabilityError('BAD_REQUEST', `${key} must be a positive integer`)
  }
  return value
}

function geometry(raw: Record<string, unknown>): Geometry {
  const cols = countParam(raw, 'cols')
  const rows = countParam(raw, 'rows')
  return {
    ...(cols === undefined ? {} : { cols }),
    ...(rows === undefined ? {} : { rows }),
  }
}

function providerParam(raw: Record<string, unknown>): ProviderId | undefined {
  const value = raw['provider']
  if (value === undefined || value === null) return undefined
  if (!isProviderId(value))
    throw new CapabilityError('BAD_REQUEST', 'provider is not an agent Holi knows')
  return value
}

const idParams = (raw: unknown): { id: string } => ({ id: stringParam(paramsObject(raw), 'id') })

const runParams = (raw: unknown): { ids: string[] } => {
  const { ids } = paramsObject(raw)
  if (!Array.isArray(ids) || ids.length > 1000 || ids.some((id) => typeof id !== 'string'))
    throw new CapabilityError('BAD_REQUEST', 'Expected session ids.')
  return { ids: ids as string[] }
}

const rangeParams = (raw: unknown): { base: string; end: string } => {
  const p = paramsObject(raw)
  const endpoint = (key: 'base' | 'end'): string => {
    const value = stringParam(p, key)
    if (!/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/i.test(value)) {
      throw new CapabilityError('BAD_REQUEST', `${key} must be a full Git object id`)
    }
    return value
  }
  return { base: endpoint('base'), end: endpoint('end') }
}

const MAX_SCOPE = 50

function scopeParam(raw: Record<string, unknown>): JobScope {
  const scope = raw['scope']
  if (scope === null || typeof scope !== 'object') {
    throw new CapabilityError('BAD_REQUEST', 'scope must say what the job reads and writes')
  }
  const list = (key: 'read' | 'write'): string[] => {
    const value = (scope as Record<string, unknown>)[key]
    if (
      !Array.isArray(value) ||
      value.length > MAX_SCOPE ||
      value.some((p) => typeof p !== 'string')
    ) {
      throw new CapabilityError('BAD_REQUEST', `scope.${key} must be a list of vault paths`)
    }
    return value as string[]
  }
  const checked = (path: string, glob: boolean): string => {
    const base = glob && path.endsWith('/**') ? path.slice(0, -3) : path
    const rel = base.includes('*') ? null : readableOrNull(base)
    if (rel === null || !jobMayRead(rel)) {
      throw new CapabilityError(
        'FORBIDDEN',
        `A job cannot touch ${path}: it is not a vault file an agent may be given.`,
      )
    }
    return base === path ? rel : `${rel}/**`
  }
  return {
    read: list('read').map((p) => checked(p, false)),
    write: list('write').map((p) => checked(p, true)),
  }
}

/** @public */
export function scopeRules(scope: JobScope): string[] {
  return [
    ...scope.read.map((p) => `Read(./${p})`),
    ...scope.write.flatMap((p) => [`Read(./${p})`, `Edit(./${p})`, `Write(./${p})`]),
  ]
}

function relPath(path: string): VaultRelPath {
  try {
    return vaultRelPath(path)
  } catch (err) {
    throw new CapabilityError('BAD_REQUEST', (err as Error).message)
  }
}

export const agentCapabilities = (deps: AgentCapabilitiesDeps) => {
  const live = (ctx: CapabilityContext): boolean => deps.liveRemote() === ctx.remote
  const isBackground = (id: ProviderId): boolean => {
    const p = deps.providers().find((x) => x.id === id)
    return p !== undefined && hasBackground(p)
  }
  const jobOnly = {
    ok: false as const,
    message: 'A job runs with no terminal: what it did shows where it was started.',
  }
  const ownOnly = (verb: string) => ({
    ok: false as const,
    message: `Only a Claude Code session can be ${verb} from Holi.`,
  })

  const piOwning = (id: string) => (deps.pi?.ran(id) === true ? deps.pi : null)
  const everySession = (): SessionSummary[] => [
    ...deps.sessions.sessions(),
    ...(deps.pi?.sessions() ?? []),
    ...deps.own.sessions(),
    ...deps.jobs.sessions(),
  ]
  const oneSession = createOneSession({
    ...deps.startedFor,
    sessions: async () => {
      await deps.sessions.ensure()
      await deps.sessions.refresh()
      return everySession()
    },
    gone: async (id) => (await deps.sessions.runStatus(id)).kind === 'gone',
  })

  const stop = async (id: string, retiredOkay = false): Promise<ActionResult> => {
    if (deps.jobs.has(id)) return deps.jobs.stop(id)
    if (deps.own.has(id)) return deps.own.stop(id)
    const pi = await deps.pi?.stopOwned(id)
    if (pi !== null && pi !== undefined) return pi
    if (retiredOkay && !deps.sessions.sessions().some((session) => session.id === id))
      return { ok: true }
    return deps.sessions.stop(id)
  }
  const held = (id: string): boolean =>
    [...deps.jobs.sessions(), ...deps.own.sessions(), ...(deps.pi?.sessions() ?? [])].some(
      (session) => session.id === id,
    )
  const claudeRuns = (ids: readonly string[]): string[] =>
    ids.filter((id) => !held(id) && JOB_ID.test(id))
  const endedRuns = (ids: readonly string[]): string[] =>
    ids.filter((id) => !held(id) && !JOB_ID.test(id))
  const stopHeld = async (id: string): Promise<ActionResult> => {
    const result = await within(stop(id), STOP_WAIT_MS).catch((error: unknown) => ({
      ok: false as const,
      message: error instanceof Error ? error.message : String(error),
    }))
    return result === 'late'
      ? { ok: false, message: 'The agent did not stop the run in time.' }
      : result
  }
  const closeTabs = createAgentTabClose({
    enabled: () => deps.killAgentSessionWhenClosing?.() ?? false,
    terminals: () =>
      deps.terminals.list().map((terminal) => ({
        id: terminal.id,
        ...(terminal.launchedFor === null ? {} : { launchedFor: terminal.launchedFor }),
      })),
    sessions: everySession,
    stop: (id) => stop(id, true),
    detach: async (id) => {
      if (!deps.own.ownsTerminal(id)) await deps.terminals.close(id)
    },
  })

  const agentFor = async (
    named: ProviderId | undefined,
  ): Promise<{ ok: true; id: ProviderId } | { ok: false; message: string }> => {
    try {
      return { ok: true, id: named ?? (await deps.defaultProvider()) }
    } catch (error) {
      if (error instanceof DefaultAgentUnknownError) return { ok: false, message: error.message }
      throw error
    }
  }

  return {
    'agent.sessions': cap({
      doors: ['ui', 'app', 'cli'],
      cli: { args: [], summary: "the vault's live agent sessions and their state" },
      params: noParams,
      run: async (ctx): Promise<SessionSummary[]> => {
        if (!live(ctx)) return []
        await deps.sessions.ensure()
        return everySession()
      },
      text: (sessions) => sessions.map((s) => `${s.state}\t${quoteIdentifier(s.name)}`).join('\n'),
    }),

    'agent.history': cap({
      doors: ['ui'],
      params: noParams,
      run: async (ctx): Promise<AgentHistory> => {
        const off: AgentHistory = { sessions: [], gap: null }
        if (!live(ctx) || (deps.agentHistoryEnabled && !(await deps.agentHistoryEnabled())))
          return off
        await deps.sessions.ensure()
        if (deps.agentHistoryEnabled && !(await deps.agentHistoryEnabled())) return off
        const own = await deps.own.past()
        const history = { sessions: [...deps.sessions.past(), ...own], gap: deps.own.pastGap() }
        return deps.agentHistoryEnabled && !(await deps.agentHistoryEnabled()) ? off : history
      },
    }),

    'agent.providers': cap({
      doors: ['ui'],
      params: noParams,
      run: async (): Promise<ProviderSummary[]> =>
        deps.providers().map((p) => ({
          id: p.id,
          label: p.label,
          installed: p.installed(),
          background: p.id === 'pi' || hasBackground(p),
          jobs: hasJobs(p),
          resumePicker: !hasBackground(p) && (p.refuses?.({ resume: 'pick' }) ?? null) === null,
        })),
    }),

    'agent.default': cap({
      doors: ['ui'],
      params: noParams,
      run: async (): Promise<{ provider: ProviderId }> => ({
        provider: await deps.defaultProvider(),
      }),
    }),

    'agent.vaultRun': cap({
      doors: ['ui'],
      params: (raw) => ({ provider: providerParam(paramsObject(raw)) }),
      run: async (_ctx, { provider }): Promise<VaultRun | null> => {
        const wanted = provider ?? (await deps.defaultProvider())
        return vaultRunOf(deps.providers().find((p) => p.id === wanted))
      },
    }),

    'agent.terminals': cap({
      doors: ['ui'],
      params: noParams,
      run: async (ctx): Promise<TerminalSummary[]> => (live(ctx) ? deps.terminals.list() : []),
    }),

    'agent.open': cap({
      doors: ['ui'],
      params: (raw) => {
        const p = paramsObject(raw)
        const attach = optionalStringParam(p, 'attach')
        const fork = optionalStringParam(p, 'fork')
        return {
          ...geometry(p),
          ...(attach === undefined ? {} : { attach }),
          ...(fork === undefined ? {} : { fork }),
          ...(p['login'] === true ? { login: true } : {}),
        }
      },
      run: async (ctx, args): Promise<OpenResult> => {
        if (!live(ctx)) return notOpen
        const lease = deps.presentationLease()
        if (!lease()) return notOpen
        if (args.login === true) {
          const { login: _login, attach: _attach, fork: _fork, ...size } = args
          const claude = deps.providers().find(hasBackground)
          if (claude === undefined) return { ok: false, message: 'No agent here signs in.' }
          const started = await deps.own.start(claude.id, { ...size, login: true }, lease)
          return started.ok ? { ok: true, terminalId: started.terminalId } : started
        }
        if (args.attach !== undefined && deps.jobs.has(args.attach)) return jobOnly
        if (args.attach !== undefined && piOwning(args.attach) !== null) {
          return { ok: false, message: 'Pi background sessions have no TUI to attach to.' }
        }
        if (args.attach !== undefined && deps.own.has(args.attach)) {
          const terminalId = deps.own.terminalOf(args.attach)
          return terminalId === null
            ? { ok: false, message: 'That session has ended.' }
            : deps.terminals.claim(terminalId, lease)
              ? { ok: true, terminalId }
              : { ok: false, message: 'This vault is no longer displayed.' }
        }
        if (args.attach !== undefined && (await deps.own.hasPast(args.attach))) {
          const reopened = await deps.own.reopen(args.attach, args, lease)
          return reopened.ok ? { ok: true, terminalId: reopened.terminalId } : reopened
        }
        if (args.attach !== undefined && !JOB_ID.test(args.attach)) {
          throw new CapabilityError('BAD_REQUEST', `not a session id: ${args.attach}`)
        }
        return deps.sessions.open(args, lease)
      },
    }),

    'agent.start': cap({
      doors: ['ui'],
      params: (raw) => {
        const p = paramsObject(raw)
        const name = optionalStringParam(p, 'name')
        const prompt = optionalStringParam(p, 'prompt')
        const resume = optionalStringParam(p, 'resume')
        const documentPath = optionalStringParam(p, 'documentPath')
        const provider = providerParam(p)
        return {
          ...geometry(p),
          ...(name === undefined ? {} : { name }),
          ...(prompt === undefined ? {} : { prompt }),
          ...(resume === undefined ? {} : { resume }),
          ...(documentPath === undefined ? {} : { documentPath }),
          ...(provider === undefined ? {} : { provider }),
        }
      },
      run: async (
        ctx,
        { provider: named, resume, documentPath, ...args },
      ): Promise<StartResult> => {
        if (!live(ctx)) return notOpen
        const lease = deps.presentationLease()
        if (!lease()) return notOpen
        const chosen = await agentFor(named)
        if (!chosen.ok) return chosen
        const provider = chosen.id
        if (documentPath !== undefined) {
          const selected = deps.providers().find((item) => item.id === provider)
          if (selected === undefined) return unknownAgent(provider)
          if (
            !['codex', 'claude', 'pi'].includes(selected.id) ||
            selected.custom === true ||
            selected.capabilities.documentContext !== true
          )
            return {
              ok: false,
              message: `${selected.label} cannot start a session about a document.`,
            }
          if (!selected.installed()) return { ok: false, message: selected.notInstalled }
          if (hasBackground(selected)) {
            const startArgs = { ...args, ...(resume === undefined ? {} : { resume }), documentPath }
            return deps.sessions.start(startArgs, lease)
          }
          return deps.own.start(
            selected.id,
            { ...args, ...(resume === undefined ? {} : { resume }), documentPath },
            lease,
          )
        }
        if (!isBackground(provider)) {
          return deps.own.start(
            provider,
            { ...args, ...(resume === undefined ? {} : { resume }) },
            lease,
          )
        }
        return deps.sessions.start(args, lease)
      },
    }),

    'agent.startOnce': cap({
      doors: ['ui'],
      params: (raw) => {
        const p = paramsObject(raw)
        const provider = providerParam(p)
        return {
          ...geometry(p),
          work: stringParam(p, 'work'),
          name: stringParam(p, 'name'),
          prompt: stringParam(p, 'prompt'),
          ...(provider === undefined ? {} : { provider }),
        }
      },
      run: async (ctx, { work, provider: named, ...args }): Promise<OneSessionResult> => {
        if (!live(ctx)) return notOpen
        const lease = deps.presentationLease()
        if (!lease()) return notOpen
        return oneSession.start(work, async () => {
          const provider = named ?? (await deps.defaultProvider())
          return isBackground(provider)
            ? deps.sessions.start(args, lease)
            : deps.own.start(provider, args, lease)
        })
      },
    }),

    'agent.launch': cap({
      doors: ['ui'],
      params: (raw) => {
        const p = paramsObject(raw)
        const model = optionalStringParam(p, 'model')
        const system = optionalStringParam(p, 'system')
        const reportToken = optionalStringParam(p, 'reportToken')
        if (reportToken !== undefined && !/^[0-9a-f]{64}$/.test(reportToken)) {
          throw new CapabilityError(
            'BAD_REQUEST',
            'reportToken must be 64 lowercase hex characters',
          )
        }
        const provider = providerParam(p)
        const rules = (key: 'allow' | 'deny'): string[] | undefined => {
          const list = p[key]
          if (list === undefined) return undefined
          if (!Array.isArray(list) || list.some((r) => typeof r !== 'string')) {
            throw new CapabilityError('BAD_REQUEST', `${key} must be a list of rules`)
          }
          return list as string[]
        }
        const allow = rules('allow')
        const deny = rules('deny')
        const tools = p['tools']
        if (tools !== undefined && tools !== 'none') {
          throw new CapabilityError('BAD_REQUEST', "tools is 'none' or absent")
        }
        const keep = p['keep'] === true
        if ((tools !== undefined || keep) && provider !== 'pi') {
          throw new CapabilityError('BAD_REQUEST', 'tools and keep are for a Pi run')
        }
        const mcpConfig = optionalStringParam(p, 'mcpConfig')
        if (mcpConfig !== undefined && !isAbsolute(mcpConfig)) {
          throw new CapabilityError('BAD_REQUEST', 'mcpConfig must be an absolute path')
        }
        if (mcpConfig !== undefined && !mcpConfig.endsWith('.json')) {
          throw new CapabilityError('BAD_REQUEST', 'mcpConfig must be a .json file')
        }
        const asked = p['permissions']
        const permissions = RUN_PERMISSIONS.find((word) => word === asked)
        if (asked !== undefined && permissions === undefined) {
          throw new CapabilityError(
            'BAD_REQUEST',
            `permissions is ${RUN_PERMISSIONS.join(', ')} or absent`,
          )
        }
        return {
          name: stringParam(p, 'name'),
          prompt: stringParam(p, 'prompt'),
          ...(provider === undefined ? {} : { provider }),
          ...(model === undefined ? {} : { model }),
          ...(allow === undefined ? {} : { allow }),
          ...(deny === undefined ? {} : { deny }),
          ...(system === undefined ? {} : { appendSystemPrompt: system }),
          ...(reportToken === undefined ? {} : { reportToken }),
          ...(mcpConfig === undefined ? {} : { mcpConfig }),
          ...(permissions === undefined ? {} : { permissions }),
          ...(tools === undefined ? {} : { noTools: true }),
          ...(keep ? { keep } : {}),
        }
      },
      run: async (ctx, { provider = 'claude', noTools, keep, ...args }) => {
        if (!live(ctx)) return notOpen
        if (provider === 'pi') {
          if (!deps.pi)
            return { ok: false as const, message: 'Pi background runs are unavailable.' }
          return deps.pi.launch({
            name: args.name,
            prompt: args.prompt,
            ...(args.model === undefined ? {} : { model: args.model }),
            ...(args.appendSystemPrompt === undefined ? {} : { system: args.appendSystemPrompt }),
            ...(noTools === true ? { noTools } : {}),
            ...(keep === true ? { keep } : {}),
            ...(args.reportToken === undefined ? {} : { reportToken: args.reportToken }),
          })
        }
        if (provider === 'codex') {
          return { ok: false as const, message: 'Codex cannot run unattended jobs in Holi yet.' }
        }
        if (provider !== 'claude') {
          const selected = deps.providers().find((p) => p.id === provider)
          if (selected === undefined) return unknownAgent(provider)
          return {
            ok: false as const,
            message: selected.unattended ?? `${selected.label} cannot run with nobody watching.`,
          }
        }
        return deps.sessions.launch(args)
      },
    }),

    'agent.job': cap({
      doors: ['ui'],
      params: (raw) => {
        const p = paramsObject(raw)
        const model = optionalStringParam(p, 'model')
        const system = optionalStringParam(p, 'system')
        const provider = providerParam(p)
        const allow = p['allow']
        const tools = p['tools']
        if (tools !== undefined && tools !== 'none') {
          throw new CapabilityError('BAD_REQUEST', "tools is 'none' or absent")
        }
        if (tools !== undefined && (provider !== 'claude' || allow !== undefined)) {
          throw new CapabilityError('BAD_REQUEST', 'tools requires a scoped Claude print job')
        }
        const scope = allow === undefined ? scopeParam(p) : undefined
        if (tools !== undefined && (scope!.read.length > 0 || scope!.write.length > 0)) {
          throw new CapabilityError('BAD_REQUEST', 'a tools-disabled job must have an empty scope')
        }
        if (allow !== undefined && p['scope'] !== undefined) {
          throw new CapabilityError('BAD_REQUEST', 'a job has a scope or allow, not both')
        }
        if (
          allow !== undefined &&
          (!Array.isArray(allow) || allow.some((r) => typeof r !== 'string'))
        ) {
          throw new CapabilityError('BAD_REQUEST', 'allow must be a list of rules')
        }
        return {
          name: stringParam(p, 'name'),
          prompt: stringParam(p, 'prompt'),
          ...(tools === undefined ? {} : { noTools: true }),
          where: (allow === undefined
            ? { scope: scope! }
            : { allow: allow as readonly string[] }) as
            { scope: JobScope } | { allow: readonly string[] },
          ...(model === undefined ? {} : { model }),
          ...(system === undefined ? {} : { system }),
          ...(provider === undefined ? {} : { provider }),
        }
      },
      run: async (
        ctx,
        { provider: id, where, system, model, noTools, ...args },
      ): Promise<JobResult> => {
        if (!live(ctx)) return notOpen
        const chosen = await agentFor(id)
        if (!chosen.ok) return chosen
        const wanted = chosen.id
        const provider = deps.providers().find((p) => p.id === wanted)
        if (provider === undefined) return unknownAgent(wanted)
        if (hasBackground(provider) && !noTools) {
          return deps.sessions.launch({
            ...args,
            ...(model === undefined ? {} : { model }),
            allow: 'scope' in where ? scopeRules(where.scope) : [...where.allow],
            ...(system === undefined ? {} : { appendSystemPrompt: system }),
          })
        }
        if (hasJobs(provider)) {
          return deps.jobs.start({
            provider,
            ...(noTools ? { noTools } : {}),
            ...args,
            ...(model === undefined || !('scope' in where) ? {} : { model }),
            ...where,
            ...(system === undefined ? {} : { system }),
          })
        }
        return {
          ok: false,
          message:
            provider.unattended ?? `${provider.label} cannot run a job with nobody watching.`,
        }
      },
    }),

    'agent.scoped': cap({
      doors: ['ui'],
      params: (raw) => {
        const p = paramsObject(raw)
        const model = optionalStringParam(p, 'model')
        const system = optionalStringParam(p, 'system')
        const provider = providerParam(p)
        return {
          ...geometry(p),
          name: stringParam(p, 'name'),
          prompt: stringParam(p, 'prompt'),
          scope: scopeParam(p),
          ...(model === undefined ? {} : { model }),
          ...(system === undefined ? {} : { system }),
          ...(provider === undefined ? {} : { provider }),
        }
      },
      run: async (ctx, { provider: id, scope, system, model, ...args }): Promise<ScopedResult> => {
        if (!live(ctx)) return notOpen
        const lease = deps.presentationLease()
        const chosen = await agentFor(id)
        if (!chosen.ok) return chosen
        const wanted = chosen.id
        const provider = deps.providers().find((p) => p.id === wanted)
        if (provider === undefined) return unknownAgent(wanted)
        const ranOn = (result: JobResult): ScopedResult =>
          result.ok ? { ...result, provider: provider.id } : result
        if (hasBackground(provider)) {
          const launched = await deps.sessions.launch({
            name: args.name,
            prompt: args.prompt,
            allow: scopeRules(scope),
            permissions: 'guarded',
            ...(model === undefined ? {} : { model }),
            ...(system === undefined ? {} : { appendSystemPrompt: system }),
          })
          return ranOn(launched)
        }
        if (provider.capabilities.fenced !== undefined) {
          if (!lease()) return notOpen
          const started = await deps.fenced.start(
            {
              provider,
              ...args,
              scope,
              ...(system === undefined ? {} : { system }),
            },
            lease,
          )
          return ranOn(started)
        }
        return {
          ok: false,
          message: `${provider.label} cannot run a session fenced to what it may touch.`,
        }
      },
    }),

    'agent.watched': cap({
      doors: ['ui'],
      params: idParams,
      run: async (ctx, { id }): Promise<boolean> =>
        live(ctx) && (deps.own.has(id) || deps.sessions.watched(id)),
    }),

    'agent.send': cap({
      doors: ['ui'],
      params: (raw) => {
        const p = paramsObject(raw)
        const provider = providerParam(p)
        return {
          ...geometry(p),
          text: stringParam(p, 'text'),
          target: stringParam(p, 'target'),
          ...(provider === undefined ? {} : { provider }),
        }
      },
      run: async (ctx, { provider: named, ...args }): Promise<OpenResult> => {
        if (!live(ctx)) return notOpen
        const lease = deps.presentationLease()
        if (!lease()) return notOpen
        if (deps.jobs.has(args.target)) return jobOnly
        if (deps.own.has(args.target)) return deps.own.send(args.target, args.text, lease)
        if (args.target !== 'new') return deps.sessions.send(args, lease)
        const chosen = await agentFor(named)
        if (!chosen.ok) return chosen
        const provider = chosen.id
        if (!isBackground(provider)) {
          const started = await deps.own.start(
            provider,
            {
              name: args.text,
              ...(args.cols === undefined ? {} : { cols: args.cols }),
              ...(args.rows === undefined ? {} : { rows: args.rows }),
            },
            lease,
          )
          if (!lease()) {
            if (started.ok) await deps.own.discard(started.sessionId, lease)
            return notOpen
          }
          return started.ok ? deps.own.send(started.sessionId, args.text, lease) : started
        }
        return deps.sessions.send(args, lease)
      },
    }),

    'agent.reply': cap({
      doors: ['ui'],
      params: (raw) => {
        const p = paramsObject(raw)
        return {
          session: stringParam(p, 'session'),
          firstTurn: p.firstTurn === true,
        }
      },
      run: async (
        ctx,
        { session, firstTurn },
      ): Promise<{
        output: string | null
        outcome?: 'completed' | 'failed'
        error?: string
      }> => {
        if (!live(ctx)) throw new CapabilityError('UNAVAILABLE', VAULT_NOT_OPEN)
        if (deps.jobs.has(session)) {
          if (!firstTurn) return { output: deps.jobs.reply(session) }
          const result = deps.jobs.firstResult?.(session) ?? null
          return {
            output: result?.reply ?? null,
            ...(result === null
              ? {}
              : {
                  outcome: result.outcome,
                  ...(result.outcome === 'failed' && result.message !== undefined
                    ? { error: result.message }
                    : {}),
                }),
          }
        }
        if (!deps.pi?.sessions().some((item) => item.id === session)) {
          throw new CapabilityError('NOT_FOUND', `no Pi run ${session}`)
        }
        return { output: deps.pi.reply(session) }
      },
    }),

    'agent.message': cap({
      doors: ['ui', 'cli'],
      cli: {
        args: ['session', 'text'],
        summary:
          "add a message to a running session's conversation: a turn when it is idle, read after its current step when it is working",
      },
      params: (raw) => {
        const p = paramsObject(raw)
        const session = stringParam(p, 'session')
        if (
          !JOB_ID.test(session) &&
          !deps.own.has(session) &&
          !deps.jobs.has(session) &&
          !deps.pi?.sessions().some((item) => item.id === session)
        ) {
          throw new CapabilityError('BAD_REQUEST', `not a session id: ${session}`)
        }
        const text = stringParam(p, 'text')
        if (text.trim() === '') throw new CapabilityError('BAD_REQUEST', 'text is empty')
        if (text.length > MAX_MESSAGE) {
          throw new CapabilityError('BAD_REQUEST', `text is over ${MAX_MESSAGE} characters`)
        }
        return { session, text }
      },
      run: async (ctx, { session, text }): Promise<{ ok: true }> => {
        if (!live(ctx)) throw new CapabilityError('UNAVAILABLE', VAULT_NOT_OPEN)
        if (deps.jobs.has(session)) {
          deps.jobs.message(session, text)
          return { ok: true }
        }
        if (deps.own.has(session)) {
          throw new CapabilityError(
            'UNAVAILABLE',
            'This session takes messages in its terminal only.',
          )
        }
        await (piOwning(session) ?? deps.sessions).message(session, text)
        return { ok: true }
      },
      text: () => 'sent',
    }),

    'agent.stop': cap({
      doors: ['ui'],
      params: idParams,
      run: async (ctx, { id }): Promise<ActionResult> => {
        if (!live(ctx)) return notOpen
        return stop(id)
      },
    }),

    'agent.runStatus': cap({
      doors: ['ui'],
      params: idParams,
      run: async (ctx, { id }) => {
        if (!live(ctx)) return { kind: 'unknown' as const }
        const session = [
          ...deps.jobs.sessions(),
          ...deps.own.sessions(),
          ...(deps.pi?.sessions() ?? []),
        ].find((item) => item.id === id)
        if (session) return { kind: 'live' as const, session }
        return JOB_ID.test(id) ? deps.sessions.runStatus(id) : { kind: 'gone' as const }
      },
    }),

    'agent.goneRuns': cap({
      doors: ['ui'],
      params: runParams,
      run: async (ctx, { ids }): Promise<string[]> => {
        if (!live(ctx)) throw new CapabilityError('UNAVAILABLE', VAULT_NOT_OPEN)
        const claude = claudeRuns(ids)
        return [
          ...endedRuns(ids),
          ...(claude.length === 0 ? [] : await deps.sessions.goneRuns(claude)),
        ]
      },
    }),

    'agent.stopRuns': cap({
      doors: ['ui'],
      params: runParams,
      run: async (ctx, { ids }): Promise<EndedRuns> => {
        if (!live(ctx)) throw new CapabilityError('UNAVAILABLE', VAULT_NOT_OPEN)
        const none = (): EndedRuns => ({ stopped: [], gone: [], failed: [] })
        const ended = { ...none(), gone: endedRuns(ids) }
        const claude = claudeRuns(ids)
        const [rest] = await Promise.all([
          claude.length === 0 ? none() : deps.sessions.stopRuns(claude),
          ...ids.filter(held).map(async (id) => {
            const result = await stopHeld(id)
            if (result.ok) ended.stopped.push(id)
            else if (held(id)) ended.failed.push({ id, message: result.message })
            else ended.gone.push(id)
          }),
        ])
        return {
          stopped: [...ended.stopped, ...rest.stopped],
          gone: [...ended.gone, ...rest.gone],
          failed: [...ended.failed, ...rest.failed],
        }
      },
    }),

    'agent.closeTabs': cap({
      doors: ['ui'],
      params: (raw): { targets: AgentTabCloseTarget[] } => {
        const { targets } = paramsObject(raw)
        if (!Array.isArray(targets) || targets.length > 1000)
          throw new CapabilityError('BAD_REQUEST', 'Expected agent tab targets.')
        return {
          targets: targets.map((target: unknown) => {
            const item = paramsObject(target)
            if (item.kind !== 'session' && item.kind !== 'terminal')
              throw new CapabilityError('BAD_REQUEST', 'Expected a session or terminal target.')
            return { kind: item.kind, id: stringParam(item, 'id') }
          }),
        }
      },
      run: async (ctx, { targets }): Promise<ActionResult> => {
        if (!live(ctx)) return notOpen
        await deps.sessions.ensure()
        return closeTabs(targets)
      },
    }),

    'agent.respawn': cap({
      doors: ['ui'],
      params: idParams,
      run: async (ctx, { id }): Promise<ActionResult> => {
        const lease = deps.presentationLease()
        if (!live(ctx) || !lease()) return notOpen
        if (deps.jobs.has(id)) return jobOnly
        if (piOwning(id) !== null) {
          return { ok: false, message: 'Pi background sessions cannot be restarted from a TUI.' }
        }
        if (deps.own.has(id)) {
          const signIn = deps.own.sessions().some((s) => s.id === id && s.signIn === true)
          return signIn
            ? {
                ok: false,
                message:
                  'The sign-in terminal is not a background session, so Claude Code cannot restart it. Start a session from the Agents tab.',
              }
            : ownOnly('restarted')
        }
        if (await deps.own.hasPast(id)) {
          const res = await deps.own.reopen(id, {}, lease)
          return res.ok ? { ok: true } : res
        }
        return deps.sessions.respawn(id, lease)
      },
    }),

    'agent.duplicate': cap({
      doors: ['ui'],
      params: (raw) => {
        const p = paramsObject(raw)
        return { ...geometry(p), id: stringParam(p, 'id') }
      },
      run: async (ctx, { id, ...size }): Promise<StartResult> => {
        const lease = deps.presentationLease()
        if (!live(ctx) || !lease()) return notOpen
        if (deps.jobs.has(id)) return jobOnly
        if (piOwning(id) !== null) {
          return { ok: false, message: 'Pi background sessions cannot be duplicated from a TUI.' }
        }
        return deps.own.has(id)
          ? deps.own.duplicate(id, size, lease)
          : deps.sessions.duplicate(id, size, lease)
      },
    }),

    'agent.attach': cap({
      doors: ['ui'],
      params: idParams,
      run: async (ctx, { id }): Promise<string> => {
        if (!live(ctx)) return ''
        const lease = deps.presentationLease()
        return lease() ? deps.terminals.attach(id, lease) : ''
      },
    }),

    'agent.detach': cap({
      doors: ['ui'],
      params: idParams,
      run: async (ctx, { id }): Promise<null> => {
        const lease = deps.presentationLease()
        if (live(ctx) && lease() && !deps.own.ownsTerminal(id)) await deps.terminals.close(id)
        return null
      },
    }),

    'agent.turns': cap({
      doors: ['ui'],
      params: noParams,
      run: (ctx): Promise<TurnRecord[]> => openTurnLog(ctx.root).list(),
    }),

    'agent.turnFiles': cap({
      doors: ['ui'],
      params: rangeParams,
      run: async (ctx, { base, end }): Promise<RangeFile[]> =>
        (await ctx.core.repo().rangeFiles(base, end, TURN_READ_BUDGET)).filter((file) =>
          turnPathAllowed(file.path),
        ),
    }),

    'agent.turnDiff': cap({
      doors: ['ui'],
      params: (raw) => {
        const p = paramsObject(raw)
        const path: string = relPath(stringParam(p, 'path'))
        return { ...rangeParams(p), path }
      },
      run: async (ctx, { base, end, path }): Promise<TurnDiff> => {
        const repo = ctx.core.repo()
        const rel = relPath(path)
        if (!turnPathAllowed(rel))
          throw new CapabilityError('BAD_REQUEST', 'This path is not available in turn history.')
        const read = async (sha: string) => {
          try {
            return Buffer.from(await repo.show(sha, rel, TURN_READ_BUDGET, 'base64'), 'base64')
          } catch (error) {
            if (error instanceof GitHistoricalPathMissingError) return null
            throw error
          }
        }
        const before = await read(base)
        const after = await read(end)
        if ((before && binary(before)) || (after && binary(after))) {
          return {
            binary: true,
            before: before?.toString('base64') ?? null,
            after: after?.toString('base64') ?? null,
          }
        }
        return { before: before?.toString() ?? '', after: after?.toString() ?? '' }
      },
    }),

    'agent.revert': cap({
      doors: ['ui'],
      writes: true,
      params: (
        raw,
      ):
        | { path: string; text: string; base?: string }
        | { path: string; binary: true; base: string | null; restore: string | null }
        | { path: string; delete: true; base?: string } => {
        const p = paramsObject(raw)
        const path: string = relPath(stringParam(p, 'path'))
        if (p['binary'] === true)
          return {
            path,
            binary: true,
            base: binaryParam(p['base']),
            restore: binaryParam(p['restore']),
          }
        const { text, base } = p
        if (base !== undefined && typeof base !== 'string') {
          throw new CapabilityError('BAD_REQUEST', 'base must be the text the review showed')
        }
        const shown = base === undefined ? {} : { base }
        if (p['delete'] === true) return { path, delete: true, ...shown }
        if (typeof text !== 'string') throw new CapabilityError('BAD_REQUEST', 'text is required')
        return { path, text, ...shown }
      },
      run: async (ctx, args): Promise<{ ok: true }> => {
        if (!live(ctx)) throw new CapabilityError('UNAVAILABLE', VAULT_NOT_OPEN)
        const rel = relPath(args.path)
        const finalize = deps.captureFinalization?.() ?? (<T>(work: () => Promise<T>) => work())
        const mutation = async (): Promise<{ ok: true } | { refusal: unknown }> => {
          let mutationStarted = false
          let conflict = false
          try {
            const abs = await writableFile(ctx, rel)
            await withFileLocks(ctx.root, [rel], async () => {
              const bytes = await readFile(abs).catch((error: NodeJS.ErrnoException) => {
                if (error.code === 'ENOENT') return null
                throw error
              })
              if ('binary' in args) {
                const current = bytes?.toString('base64') ?? null
                if (current === args.restore) return
                if (current !== args.base) {
                  conflict = true
                  return
                }
                mutationStarted = true
                if (args.restore === null) await removeDocFile(ctx.root, rel)
                else await writeAtomic(ctx.root, rel, Buffer.from(args.restore, 'base64'))
                return
              }
              if (bytes && binary(bytes)) {
                conflict = true
                return
              }
              const current = bytes?.toString() ?? ''
              const { base } = args
              if ('delete' in args) {
                if (base !== undefined && bytes !== null && current !== base) {
                  conflict = true
                  return
                }
                mutationStarted = true
                await removeDocFile(ctx.root, rel)
                return
              }
              let next = args.text
              if (base !== undefined && current !== base) {
                const merged = merge3(base, args.text, current)
                if (merged.kind === 'conflict') {
                  conflict = true
                  return
                }
                next = merged.text
              }
              mutationStarted = true
              await writeAtomic(ctx.root, rel, next)
            })
            if (conflict) {
              return {
                refusal: new CapabilityError(
                  'CONFLICT',
                  `${rel} has changed since this turn, where you are changing it. Nothing was written: open the file to see what changed.`,
                ),
              }
            }
            await finalize(() => deps.commitNow().then(() => undefined))
            return { ok: true }
          } catch (error) {
            if (!mutationStarted) return { refusal: error }
            throw error
          }
        }
        const result = await (deps.trackMutation?.(mutation) ?? mutation())
        if ('refusal' in result) throw result.refusal
        return { ok: true }
      },
    }),
  }
}
