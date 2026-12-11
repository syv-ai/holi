/**
 * The agent's capabilities (docs/features/agent-sessions.md).
 *
 * **Sessions** are of two kinds, one list (docs/features/agent-sessions.md,
 * Providers): Claude Code's background sessions, named by their job id, and
 * the sessions Holi runs itself for a provider with no supervisor
 * (`pty-sessions.ts`), named by Holi's id. Each verb goes to the kind the id
 * names; one a kind cannot do is refused in words. **Terminals** are Holi's
 * PTYs, named by a terminal id: listed, attached, detached. Every verb acts in the open vault, and one asked about any other
 * vault is refused. What changes is pushed as the agent's events
 * (`sessions`, `terminals`, `pty-data`, `pty-exit`), and keystrokes and
 * resizes come back as events too, because they must keep their order.
 *
 * **Jobs** (`jobs.ts`) are a third kind, for a provider that runs a prompt
 * unattended without a supervisor: named by Holi's id, with no terminal.
 * **Fenced sessions** (`fenced.ts`) are sessions Holi runs in a folder of
 * its own, the same kind as the rest of its sessions.
 *
 * **Turns** are what the agent's last turns changed: a commit range each, so
 * the file list is asked of git every time rather than stored. A revert is a
 * write and a new commit, never a rewrite, the same rule history's restore
 * follows (docs/features/history.md).
 *
 * No `electron` import: this loads under plain Node in the tests.
 */
import { readFile } from 'node:fs/promises'
import { isAbsolute } from 'node:path'
import { shownPathOrNull, merge3, vaultRelPath, type VaultRelPath } from '@holi/shared'
import {
  cap,
  CapabilityError,
  GitHistoricalPathMissingError,
  noParams,
  optionalStringParam,
  paramsObject,
  readableOrNull,
  removeDocFile,
  stringParam,
  VAULT_NOT_OPEN,
  withFileLock,
  withFileLocks,
  writableFile,
  writeAtomic,
  type CapabilityContext,
  type RangeFile,
} from '../../../../main/plugin-api'
import type { ActionResult, AgentSessions, Geometry, OpenResult, StartResult } from './sessions'
import type { AgentTerminals, PresentationLease, TerminalSummary } from './terminals'
import { JOB_ID, type SessionSummary } from '../claude/listing'
import {
  hasBackground,
  hasJobs,
  isProviderId,
  type AgentProvider,
  type ProviderId,
} from '../provider'
import type { FencedSessions } from './fenced'
import { jobMayRead, type JobResult, type Jobs, type JobScope } from './jobs'
import { openTurnLog, type TurnRecord } from './turn-log'
import type { PtySessions } from './pty-sessions'

/** One of the agents a session can run, as the new-session menu lists it. */
export interface ProviderSummary {
  id: ProviderId
  label: string
  /** Its CLI is on this machine. */
  installed: boolean
  /** Its sessions can run with nobody watching (Holis, automations). */
  background: boolean
  /** It can run a job: one prompt, unwatched, in a folder of Holi's. */
  jobs: boolean
  /** It can provide native SessionStart document context. */
  documentContext: boolean
  /** It has a picker of its earlier conversations to resume. */
  resumePicker: boolean
}

export const AGENT_NAMESPACES = ['agent'] as const

export interface AgentCapabilitiesDeps {
  /** The sessions of the open vault. */
  sessions: Pick<
    AgentSessions,
    | 'ensure'
    | 'sessions'
    | 'past'
    | 'open'
    | 'start'
    | 'launch'
    | 'watched'
    | 'send'
    | 'message'
    | 'stop'
    | 'respawn'
    | 'duplicate'
  >
  /** The sessions Holi runs itself. */
  own: Pick<
    PtySessions,
    | 'sessions'
    | 'past'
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
  /** The jobs Holi runs for a provider with `jobs`. */
  jobs: Pick<Jobs, 'sessions' | 'has' | 'start' | 'message' | 'stop'>
  /** Sessions Holi runs fenced to a folder, for a provider with `fenced`. */
  fenced: Pick<FencedSessions, 'start'>
  /** This machine's agent for the vault (`agentProvider`): what a job runs
   *  on when its caller does not say. */
  defaultProvider(): Promise<ProviderId>
  /** Every provider, the background one first: this machine's harnesses,
   *  read per call (`../harness/registry.ts`). */
  providers(): readonly AgentProvider[]
  terminals: Pick<AgentTerminals, 'list' | 'attach' | 'close' | 'claim'>
  /** Snapshot display authority when a foreground capability is admitted. */
  presentationLease(): PresentationLease
  /** The open vault's remote, or null with none open. */
  liveRemote(): string | null
  /** Commit the open vault now. */
  commitNow(): Promise<unknown>
  trackMutation?<T>(work: () => Promise<T>): Promise<T>
  agentHistoryEnabled?: () => boolean | Promise<boolean>
  captureFinalization?: () => <T>(work: () => Promise<T>) => Promise<T>
  /** Pi's per-job RPC supervisor; unlike Claude it is managed by Holi. */
  pi?: {
    isDrained(id: string): boolean
    sessions(): SessionSummary[]
    launch(args: {
      name: string
      prompt: string
      model?: string
      system?: string
      noTools?: boolean
      keep?: boolean
    }): Promise<unknown>
    message(id: string, text: string): Promise<void>
    reply(id: string): string | null
    stop(id: string): Promise<ActionResult>
  }
}

const notOpen = { ok: false as const, message: VAULT_NOT_OPEN }

/** Far under Claude Code's own cap of about a million characters: a message
 *  is a note to a session, not a document. */
const MAX_MESSAGE = 100_000
const TURN_READ_BUDGET = { maxBuffer: 4 * 1024 * 1024, timeout: 10_000 }

function turnPathAllowed(path: string): boolean {
  return shownPathOrNull(path) !== null
}

/** An optional whole number, such as a terminal's columns. */
function countParam(raw: Record<string, unknown>, key: string): number | undefined {
  const value = raw[key]
  if (value === undefined || value === null) return undefined
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 1) {
    throw new CapabilityError('BAD_REQUEST', `${key} must be a positive integer`)
  }
  return value
}

/** The size to open a terminal at, as the renderer last measured one. */
function geometry(raw: Record<string, unknown>): Geometry {
  const cols = countParam(raw, 'cols')
  const rows = countParam(raw, 'rows')
  return {
    ...(cols === undefined ? {} : { cols }),
    ...(rows === undefined ? {} : { rows }),
  }
}

/** An optional provider id. */
function providerParam(raw: Record<string, unknown>): ProviderId | undefined {
  const value = raw['provider']
  if (value === undefined || value === null) return undefined
  if (!isProviderId(value))
    throw new CapabilityError('BAD_REQUEST', 'provider is not an agent Holi knows')
  return value
}

const idParams = (raw: unknown): { id: string } => ({ id: stringParam(paramsObject(raw), 'id') })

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

/** The most paths a job's scope names. */
const MAX_SCOPE = 50

/**
 * A job's scope: vault paths it reads, and paths or `folder/**` it writes.
 * Each must be a path a capability may read (never the agent surface, an
 * app's records, a secret or this machine's state) in no hidden folder
 * (`jobMayRead`: `.codex/` would configure the run), and a write names no
 * other wildcard.
 */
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

/** A job's scope as Claude Code's permission rules: what a background
 *  session started for it is allowed without asking.
 * @public exported for its test
 */
export function scopeRules(scope: JobScope): string[] {
  return [
    ...scope.read.map((p) => `Read(./${p})`),
    ...scope.write.flatMap((p) => [`Read(./${p})`, `Edit(./${p})`, `Write(./${p})`]),
  ]
}

/** A vault path, checked. The params keep it a plain string, as the renderer
 *  sends it; `run` brands it again. */
function relPath(path: string): VaultRelPath {
  try {
    return vaultRelPath(path)
  } catch (err) {
    throw new CapabilityError('BAD_REQUEST', (err as Error).message)
  }
}

export const agentCapabilities = (deps: AgentCapabilitiesDeps) => {
  const live = (ctx: CapabilityContext): boolean => deps.liveRemote() === ctx.remote
  /** Whether a provider's sessions are the background kind. None named is
   *  the background provider, which every caller before providers meant; one
   *  named that is not on this machine is not, so it is refused where it is
   *  started rather than run on Claude Code. */
  const isBackground = (id: ProviderId | undefined): boolean => {
    if (id === undefined) return true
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

  return {
    'agent.sessions': cap({
      doors: ['ui', 'app', 'cli'],
      cli: { args: [], summary: "the vault's live agent sessions and their state" },
      params: noParams,
      run: async (ctx): Promise<SessionSummary[]> => {
        if (!live(ctx)) return []
        // Asked as the renderer mounts, and the vault may only just have
        // opened: finish attaching to it first.
        await deps.sessions.ensure()
        return [
          ...deps.sessions.sessions(),
          ...(deps.pi?.sessions() ?? []),
          ...deps.own.sessions(),
          ...deps.jobs.sessions(),
        ]
      },
      text: (sessions) => sessions.map((s) => `${s.state}\t${s.name}`).join('\n'),
    }),

    /** The vault's stopped background sessions, which History lists and
     *  opening brings back. */
    'agent.history': cap({
      doors: ['ui'],
      params: noParams,
      run: async (ctx): Promise<SessionSummary[]> => {
        if (!live(ctx) || (deps.agentHistoryEnabled && !(await deps.agentHistoryEnabled())))
          return []
        await deps.sessions.ensure()
        if (deps.agentHistoryEnabled && !(await deps.agentHistoryEnabled())) return []
        const past = [...deps.sessions.past(), ...(await deps.own.past())]
        return deps.agentHistoryEnabled && !(await deps.agentHistoryEnabled()) ? [] : past
      },
    }),

    /** The agents a session can run, and which are on this machine. */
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
          documentContext:
            (p.id === 'codex' || p.id === 'claude' || p.id === 'pi') &&
            p.installed() &&
            p.capabilities.documentContext === true &&
            p.custom !== true,
          resumePicker: !hasBackground(p) && (p.refuses?.({ resume: 'pick' }) ?? null) === null,
        })),
    }),

    'agent.terminals': cap({
      doors: ['ui'],
      params: noParams,
      run: async (ctx): Promise<TerminalSummary[]> => (live(ctx) ? deps.terminals.list() : []),
    }),

    /** A terminal on the agents list, on one session with `attach`, on a
     *  copy of a conversation (Claude Code's session id) with `fork`, or on
     *  Claude Code's `/login` for the vault with `login`: a session Holi
     *  runs, since once signed in it is a working one (`pty-sessions.ts`). */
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
        // A session Holi runs is its own terminal: that one, never a second.
        if (
          args.attach !== undefined &&
          deps.pi?.sessions().some((session) => session.id === args.attach)
        ) {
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
        // Anything else is a background session's job id, which reaches
        // `claude attach` as an argument: nothing else gets that far.
        if (args.attach !== undefined && !JOB_ID.test(args.attach)) {
          throw new CapabilityError('BAD_REQUEST', `not a session id: ${args.attach}`)
        }
        return deps.sessions.open(args, lease)
      },
    }),

    /** A new session of `provider` (the background one when omitted) and
     *  its terminal. A `prompt` is its first turn; without one it waits for
     *  yours. `resume` picks up one of the provider's conversations, by its
     *  id or `pick` for the provider's own picker. */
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
      run: async (ctx, { provider, resume, documentPath, ...args }): Promise<StartResult> => {
        if (!live(ctx)) return notOpen
        const lease = deps.presentationLease()
        if (!lease()) return notOpen
        if (documentPath !== undefined) {
          const selectedId = provider ?? (await deps.defaultProvider())
          const selected = deps.providers().find((item) => item.id === selectedId)
          if (
            !selected ||
            !['codex', 'claude', 'pi'].includes(selected.id) ||
            selected.custom === true ||
            selected.capabilities.documentContext !== true ||
            !selected.installed()
          )
            return { ok: false, message: 'Document context is unavailable for this provider.' }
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
        if (provider !== undefined && !isBackground(provider)) {
          return deps.own.start(
            provider,
            { ...args, ...(resume === undefined ? {} : { resume }) },
            lease,
          )
        }
        return deps.sessions.start(args, lease)
      },
    }),

    /**
     * A background session whose first turn is `prompt`, with no terminal:
     * how a plugin built on the agent runs Claude Code (a Holi's send, an
     * automation's run), from its main side through `ctx.call`, once it has
     * approved what runs. `model`, `allow`, `deny` (Claude Code permission
     * rules it may never use, `--disallowedTools`, which beat any allow in
     * any scope, the vault's included), `system` (appended to Claude Code's
     * system prompt) and `mcpConfig` (an absolute path to an MCP JSON
     * config, `--mcp-config`, additive to the vault's own) are that
     * approval's. A Pi run takes no rules; instead `tools: 'none'` runs it
     * with no tools at all (`NO_TOOLS`), so it can only answer, and `keep`
     * keeps it between turns until it is stopped, for a caller that reads
     * each answer (`agent.reply`). The UI door alone, never
     * the CLI's: a session could otherwise start another with rules of its
     * own choosing.
     */
    'agent.launch': cap({
      doors: ['ui'],
      params: (raw) => {
        const p = paramsObject(raw)
        const model = optionalStringParam(p, 'model')
        const system = optionalStringParam(p, 'system')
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
        return {
          name: stringParam(p, 'name'),
          prompt: stringParam(p, 'prompt'),
          ...(provider === undefined ? {} : { provider }),
          ...(model === undefined ? {} : { model }),
          ...(allow === undefined ? {} : { allow }),
          ...(deny === undefined ? {} : { deny }),
          ...(system === undefined ? {} : { appendSystemPrompt: system }),
          ...(mcpConfig === undefined ? {} : { mcpConfig }),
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
          })
        }
        if (provider === 'codex') {
          return { ok: false as const, message: 'Codex cannot run unattended jobs in Holi yet.' }
        }
        if (provider !== 'claude') {
          const selected = deps.providers().find((p) => p.id === provider)
          return {
            ok: false as const,
            message:
              selected === undefined
                ? `${provider} is not an agent on this machine. Choose the default in Settings, General, Agents.`
                : (selected.unattended ?? `${selected.label} cannot run with nobody watching.`),
          }
        }
        return deps.sessions.launch(args)
      },
    }),

    /**
     * One prompt run with nobody watching, by `provider` (this machine's
     * agent when omitted), touching either its `scope` (the files it reads
     * and the paths, or `folder/**`, it writes) or the vault under `allow`,
     * Claude Code permission rules (a Holi's or an automation's run). A
     * provider with `background` runs it as a background session allowed
     * exactly that; one with `jobs` runs it sandboxed (`jobs.ts`), in a folder
     * of Holi's whose writes are copied back, or in the vault with only the
     * folders `allow` names writable, refused when a rule is not one. Any
     * other provider is refused, never run on another agent. The UI door
     * alone, as `agent.launch`.
     */
    'agent.job': cap({
      doors: ['ui'],
      params: (raw) => {
        const p = paramsObject(raw)
        const model = optionalStringParam(p, 'model')
        const system = optionalStringParam(p, 'system')
        const provider = providerParam(p)
        const allow = p['allow']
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
          where: (allow === undefined
            ? { scope: scopeParam(p) }
            : { allow: allow as readonly string[] }) as
            { scope: JobScope } | { allow: readonly string[] },
          ...(model === undefined ? {} : { model }),
          ...(system === undefined ? {} : { system }),
          ...(provider === undefined ? {} : { provider }),
        }
      },
      run: async (ctx, { provider: id, where, system, model, ...args }): Promise<JobResult> => {
        if (!live(ctx)) return notOpen
        const wanted = id ?? (await deps.defaultProvider())
        const provider = deps.providers().find((p) => p.id === wanted)
        if (provider === undefined) {
          return {
            ok: false,
            message: `${wanted} is not an agent on this machine. Choose the default in Settings, General, Agents.`,
          }
        }
        if (hasBackground(provider)) {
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
            ...args,
            // A run in the vault names a model for Claude Code (a Holi's
            // `model`): another agent runs on its own default.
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

    /**
     * A session the person can watch, answer and add to, whose first turn is
     * `prompt`, touching only its `scope` (as `agent.job`): Create vault
     * app's. A provider with `background` runs it as a background session
     * allowed exactly that scope; one with `fenced` runs it in its terminal
     * in a folder of Holi's (sandboxed there on Codex, not on Pi, which runs
     * with the person's own permissions), and what it wrote is copied back as each turn
     * ends and when it exits (`fenced.ts`). Any other is refused, never run
     * on another agent. The UI door alone, as `agent.launch`.
     */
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
      run: async (ctx, { provider: id, scope, system, model, ...args }): Promise<JobResult> => {
        if (!live(ctx)) return notOpen
        const provider =
          id === undefined ? deps.providers()[0] : deps.providers().find((p) => p.id === id)
        if (provider === undefined) return { ok: false, message: 'No agent can run this.' }
        if (hasBackground(provider)) {
          return deps.sessions.launch({
            name: args.name,
            prompt: args.prompt,
            allow: scopeRules(scope),
            ...(model === undefined ? {} : { model }),
            ...(system === undefined ? {} : { appendSystemPrompt: system }),
          })
        }
        if (provider.capabilities.fenced !== undefined) {
          const lease = deps.presentationLease()
          if (!lease()) return notOpen
          return deps.fenced.start(
            {
              provider,
              ...args,
              scope,
              ...(system === undefined ? {} : { system }),
            },
            lease,
          )
        }
        return {
          ok: false,
          message: `${provider.label} cannot run a session fenced to what it may touch.`,
        }
      },
    }),

    /** Whether Holi has a terminal open on the session: someone may be
     *  watching it, so it is not to be stopped from under them. */
    'agent.watched': cap({
      doors: ['ui'],
      params: idParams,
      run: async (ctx, { id }): Promise<boolean> =>
        live(ctx) && (deps.own.has(id) || deps.sessions.watched(id)),
    }),

    /** Put text in a session's input, unsent: a live one by id, or `'new'`,
     *  a new session of `provider`. Refused, back to the sender with the text
     *  still in the box, when that session ended between being picked and
     *  being sent to. */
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
      run: async (ctx, { provider, ...args }): Promise<OpenResult> => {
        if (!live(ctx)) return notOpen
        const lease = deps.presentationLease()
        if (!lease()) return notOpen
        if (deps.jobs.has(args.target)) return jobOnly
        if (deps.own.has(args.target)) return deps.own.send(args.target, args.text, lease)
        if (args.target === 'new' && provider !== undefined && !isBackground(provider)) {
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

    /**
     * What a Pi run's last completed turn answered: how a plugin that runs
     * one with no tools (`agent.launch` with `tools: 'none'`) hears it. Null
     * before its first answer. The UI door alone, as the launch is.
     */
    'agent.reply': cap({
      doors: ['ui'],
      params: (raw) => ({ session: stringParam(paramsObject(raw), 'session') }),
      run: async (ctx, { session }): Promise<{ output: string | null }> => {
        if (!live(ctx)) throw new CapabilityError('UNAVAILABLE', VAULT_NOT_OPEN)
        if (!deps.pi?.sessions().some((item) => item.id === session)) {
          throw new CapabilityError('NOT_FOUND', `no Pi run ${session}`)
        }
        return { output: deps.pi.reply(session) }
      },
    }),

    /**
     * Add a message to a running session's conversation through its inbox
     * socket (`claude/messaging.ts`): it starts a turn when the session is
     * idle, and is read after the tool call in flight when it is working.
     * Nothing is typed into a terminal, so a person's half-written prompt is
     * left alone. Sent once, never retried. A job in the vault (`jobs.ts`)
     * takes it as its next turn on the agent's thread, queued while a turn
     * runs: it cannot be read mid-turn.
     */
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
        if (!JOB_ID.test(session) && !deps.own.has(session) && !deps.jobs.has(session)) {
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
        // A job takes it as its next turn, queued while one runs.
        if (deps.jobs.has(session)) {
          deps.jobs.message(session, text)
          return { ok: true }
        }
        // A session Holi runs in a terminal has no inbox, and typing into
        // the person's terminal is not this.
        if (deps.own.has(session)) {
          throw new CapabilityError(
            'UNAVAILABLE',
            'This session takes messages in its terminal only.',
          )
        }
        if (deps.pi?.sessions().some((item) => item.id === session)) {
          await deps.pi.message(session, text)
        } else {
          await deps.sessions.message(session, text)
        }
        return { ok: true }
      },
      text: () => 'sent',
    }),

    'agent.stop': cap({
      doors: ['ui'],
      params: idParams,
      run: async (ctx, { id }): Promise<ActionResult> => {
        if (!live(ctx)) return notOpen
        if (deps.jobs.has(id)) return deps.jobs.stop(id)
        if (deps.own.has(id)) return deps.own.stop(id)
        if (deps.pi?.isDrained(id)) return { ok: true }
        return deps.pi?.sessions().some((item) => item.id === id)
          ? deps.pi.stop(id)
          : deps.sessions.stop(id)
      },
    }),

    /** A fresh process for the same conversation (`claude respawn`), or a
     *  closed session Holi ran brought back on its conversation (`codex
     *  resume`) under the same id. A live one of those is not restarted. */
    'agent.respawn': cap({
      doors: ['ui'],
      params: idParams,
      run: async (ctx, { id }): Promise<ActionResult> => {
        const lease = deps.presentationLease()
        if (!live(ctx) || !lease()) return notOpen
        if (deps.jobs.has(id)) return jobOnly
        if (deps.pi?.sessions().some((session) => session.id === id)) {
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

    /** A background copy of the conversation, and a terminal on it. */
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
        if (deps.pi?.sessions().some((session) => session.id === id)) {
          return { ok: false, message: 'Pi background sessions cannot be duplicated from a TUI.' }
        }
        return deps.own.has(id)
          ? deps.own.duplicate(id, size, lease)
          : deps.sessions.duplicate(id, size, lease)
      },
    }),

    /** A renderer is taking over a terminal: its replayable state, and its
     *  data tap opens. */
    'agent.attach': cap({
      doors: ['ui'],
      params: idParams,
      run: async (ctx, { id }): Promise<string> => {
        if (!live(ctx)) return ''
        const lease = deps.presentationLease()
        return lease() ? deps.terminals.attach(id, lease) : ''
      },
    }),

    /** Detach: ends the window, never the session. A session Holi runs is
     *  its terminal, so its stays open until the session is stopped. */
    'agent.detach': cap({
      doors: ['ui'],
      params: idParams,
      run: async (ctx, { id }): Promise<null> => {
        const lease = deps.presentationLease()
        if (live(ctx) && lease() && !deps.own.ownsTerminal(id)) await deps.terminals.close(id)
        return null
      },
    }),

    /** This machine's turn records for the vault, newest first. */
    'agent.turns': cap({
      doors: ['ui'],
      params: noParams,
      run: (ctx): Promise<TurnRecord[]> => openTurnLog(ctx.root).list(),
    }),

    /** The files one turn changed, with line counts. Empty rather than an
     *  error when the range's shas are gone: a turn record outlives the
     *  commits it names. */
    'agent.turnFiles': cap({
      doors: ['ui'],
      params: rangeParams,
      run: async (ctx, { base, end }): Promise<RangeFile[]> =>
        (await ctx.core.repo().rangeFiles(base, end, TURN_READ_BUDGET)).filter((file) =>
          turnPathAllowed(file.path),
        ),
    }),

    /** One file's before and after across the turn. Either side is `''` when
     *  the turn added or deleted the file, so the diff reads as a pure add or
     *  delete instead of failing. */
    'agent.turnDiff': cap({
      doors: ['ui'],
      params: (raw) => {
        const p = paramsObject(raw)
        const path: string = relPath(stringParam(p, 'path'))
        return { ...rangeParams(p), path }
      },
      run: async (ctx, { base, end, path }): Promise<{ before: string; after: string }> => {
        const repo = ctx.core.repo()
        const rel = relPath(path)
        if (!turnPathAllowed(rel))
          throw new CapabilityError('BAD_REQUEST', 'This path is not available in turn history.')
        const before = await repo.show(base, rel, TURN_READ_BUDGET).catch((error: unknown) => {
          if (error instanceof GitHistoricalPathMissingError) return ''
          throw error
        })
        const after = await repo.show(end, rel, TURN_READ_BUDGET).catch((error: unknown) => {
          if (error instanceof GitHistoricalPathMissingError) return ''
          throw error
        })
        return { before, after }
      },
    }),

    /**
     * Write the text the reviewer resolved to, and commit it; or, with
     * `delete`, remove a file the turn created: taking a turn back leaves the
     * vault as it was before it, not with an empty file in its place.
     *
     * `base`, when given, is the text the review was built from (the file at
     * the turn's end). The file may have changed since (the person typing, a
     * teammate's pull, the agent's next turn): those changes are kept by a
     * three-way merge, and when they overlap what the reviewer kept nothing
     * is written (CONFLICT), so a revert never takes back work the review
     * never showed.
     */
    'agent.revert': cap({
      doors: ['ui'],
      writes: true,
      params: (
        raw,
      ): { path: string; text: string; base?: string } | { path: string; delete: true } => {
        const p = paramsObject(raw)
        const path: string = relPath(stringParam(p, 'path'))
        if (p['delete'] === true) return { path, delete: true }
        const { text, base } = p
        if (typeof text !== 'string') throw new CapabilityError('BAD_REQUEST', 'text is required')
        if (base !== undefined && typeof base !== 'string') {
          throw new CapabilityError('BAD_REQUEST', 'base must be the text the review showed')
        }
        return { path, text, ...(base === undefined ? {} : { base }) }
      },
      run: async (ctx, args): Promise<{ ok: true }> => {
        if (!live(ctx)) throw new CapabilityError('UNAVAILABLE', VAULT_NOT_OPEN)
        const rel = relPath(args.path)
        // Bind the commit to the admitting activation before revocation or any
        // lock wait, not to whichever vault is displayed when it eventually runs.
        const finalize = deps.captureFinalization?.() ?? (<T>(work: () => Promise<T>) => work())
        const mutation = async (): Promise<{ ok: true } | { refusal: CapabilityError }> => {
          let mutationStarted = false
          try {
            if ('delete' in args) {
              await writableFile(ctx, rel)
              await withFileLocks(ctx.root, [rel], () => {
                mutationStarted = true
                return removeDocFile(ctx.root, rel)
              })
            } else {
              const { text, base } = args
              const abs = await writableFile(ctx, rel)
              let conflict = false
              await withFileLock(abs, async () => {
                // A file the turn deleted is absent on disk and empty in the review.
                const current = await readFile(abs, 'utf8').catch(
                  (error: NodeJS.ErrnoException) => {
                    if (error.code === 'ENOENT') return ''
                    throw error
                  },
                )
                let next = text
                if (base !== undefined && current !== base) {
                  const merged = merge3(base, text, current)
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
            }
            await finalize(() => deps.commitNow().then(() => undefined))
            return { ok: true }
          } catch (error) {
            if (!mutationStarted && error instanceof CapabilityError) return { refusal: error }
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
