import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PLUGIN_COMMANDS_DIR, RUN_ASK_RULES, vaultRelPath, type RunPermissions } from '@holi/shared'
import {
  delimiterFor,
  execProgram,
  isLinkedSync,
  isRunnable,
  JOB_ENV,
  nodeFallbackDir,
  resolveBin,
  toolPath,
  UnconfirmedOwnedProgramError,
  withPath,
} from '../../../../main/plugin-api'
import type { TerminalCommand } from '../provider'
import { parseListing } from './listing'

export interface AgentEnvOpts {
  binDir?: string | null
  commandsDir?: string | null
  configDir?: string | null
  job?: string
  platform?: NodeJS.Platform
}

const HOLI_OWNED_ENV = new Set(['HOLI_BIN', JOB_ENV, 'HOLI_REPORT_TOKEN'])

export function holiExecutable(binDir: string, platform = process.platform): string {
  return join(binDir, platform === 'win32' ? 'holi.exe' : 'holi')
}

export function buildAgentEnv(
  base: NodeJS.ProcessEnv,
  opts: AgentEnvOpts = {},
): Record<string, string> {
  const env: Record<string, string> = {}
  for (const [key, value] of Object.entries(base)) {
    if (value !== undefined) env[key] = value
  }
  delete env.CLAUDECODE
  delete env.CLAUDE_CODE_ENTRYPOINT
  delete env.CLAUDE_CODE_CHILD_SESSION
  delete env.CLAUDE_CODE_SESSION_ID
  delete env.CLAUDE_JOB_DIR
  delete env.CLAUDE_CODE_MESSAGING_SOCKET
  delete env.CLAUDE_CODE_MESSAGING_TOKEN
  delete env.CLAUDE_CODE_EXECPATH
  env.TERM = 'xterm-256color'
  delete env.CLAUDE_CODE_DISABLE_ALTERNATE_SCREEN
  env.CLAUDE_CODE_NO_FLICKER = '1'
  delete env.HOLI_BRIDGE_PORT
  delete env.HOLI_BRIDGE_TOKEN
  for (const key of Object.keys(env)) {
    if (
      HOLI_OWNED_ENV.has((opts.platform ?? process.platform) === 'win32' ? key.toUpperCase() : key)
    )
      delete env[key]
  }
  delete env.CLAUDE_CONFIG_DIR
  if (opts.configDir) env.CLAUDE_CONFIG_DIR = opts.configDir
  const platform = opts.platform ?? process.platform
  if (opts.binDir) env.HOLI_BIN = holiExecutable(opts.binDir, platform)
  if (opts.job) env[JOB_ENV] = opts.job
  return withPath(
    env,
    [
      opts.binDir,
      toolPath(env, platform),
      opts.binDir ? nodeFallbackDir(opts.binDir, platform) : undefined,
      opts.commandsDir,
    ]
      .filter((dir): dir is string => !!dir)
      .join(delimiterFor(platform)),
    platform,
  )
}

export function bindAgentBinEnv(
  base: Record<string, string>,
  binDir: string | null | undefined,
  platform: NodeJS.Platform = process.platform,
): Record<string, string> {
  const env = { ...base }
  for (const key of Object.keys(env)) {
    const normalized = platform === 'win32' ? key.toUpperCase() : key
    if (HOLI_OWNED_ENV.has(normalized)) delete env[key]
  }
  if (!binDir) return env
  env.HOLI_BIN = holiExecutable(binDir, platform)
  return withPath(
    env,
    [binDir, toolPath(base, platform), nodeFallbackDir(binDir, platform)].join(
      delimiterFor(platform),
    ),
    platform,
  )
}

export function resolveClaudeBin(env: NodeJS.ProcessEnv = process.env): string | null {
  const override = env.HOLI_CLAUDE_BIN
  if (override && isRunnable(override)) return override
  return resolveBin('claude', env)
}

const LIST_TIMEOUT_MS = 3_000
const ACTION_TIMEOUT_MS = 20_000

export interface VaultCliTarget {
  root: string
  configDir: string
  binDir: string | null
}

/** @public */
export interface RunOptions {
  cwd: string
  env: Record<string, string>
  timeoutMs: number
  retainDescendantsOnSuccess?: boolean
}

type ExecCallback = Parameters<typeof execProgram>[3]
type Ownership = NonNullable<Parameters<ExecCallback>[3]>
type RetainedLease = NonNullable<Extract<Ownership, { kind: 'settled' }>['lease']>

export interface ClaudeCliDeps {
  resolveBin?: () => string | null
  run?: (bin: string, args: string[], opts: RunOptions) => Promise<string>
  execProgram?: typeof execProgram
  platform?: NodeJS.Platform
  log?: (msg: string) => void
}

type CommandFailure = { ok: false; message: string; error?: Error; cleanupUnconfirmed?: never }
type UnconfirmedFailure = {
  ok: false
  message: string
  cleanupUnconfirmed: true
  error: UnconfirmedOwnedProgramError
}
type UnconfirmedLaunchFailure = UnconfirmedFailure & {
  revokeAttempted?: true
}
type MissingProviderReceipt = {
  ok: false
  message: string
  cleanupUnconfirmed: true
  missingProviderReceipt: true
  error: Error
}
type ActionResult = { ok: true } | CommandFailure | UnconfirmedFailure
type StartResult =
  | { ok: true; id: string; lease?: RetainedLease }
  | CommandFailure
  | UnconfirmedLaunchFailure
  | MissingProviderReceipt

export interface ClaudeCli {
  list(target: VaultCliTarget): Promise<string | null>
  stop(target: VaultCliTarget, id: string): Promise<ActionResult>
  respawn(target: VaultCliTarget, id: string): Promise<ActionResult>
  rm(target: VaultCliTarget, id: string): Promise<ActionResult>
  startBg(target: VaultCliTarget, opts: StartBgOptions): Promise<StartResult>
  forkBg(target: VaultCliTarget, sessionId: string, name?: string): Promise<StartResult>
}

interface StartBgOptions {
  name?: string
  prompt?: string
  model?: string
  allow?: readonly string[]
  deny?: readonly string[]
  appendSystemPrompt?: string
  mcpConfig?: string
  permissions?: RunPermissions
  reportToken?: string
}

const MAX_NAME = 60

/** @public */
export function sessionName(raw: string | undefined): string | null {
  if (raw === undefined) return null
  const line = raw.split('\n')[0] ?? ''
  const clean = line.replace(/\s+/g, ' ').trim().slice(0, MAX_NAME).trim()
  return clean === '' ? null : clean
}

const ANSI = /\x1b\[[0-9;]*m/g

/** @public */
export function parseBackgrounded(stdout: string, retained = false): string | null {
  const plain = stdout.replace(ANSI, '')
  if (!retained) return /^backgrounded\s+·\s+([0-9a-f]{8})\b/m.exec(plain)?.[1] ?? null
  let id: string | null = null
  for (const [, candidate] of plain.matchAll(
    /^backgrounded[ \t]+·[ \t]+([0-9a-f]{8})[ \t]+·(?:[ \t]|$)/gm,
  )) {
    if (candidate === undefined) continue
    if (id !== null && id !== candidate) return null
    id = candidate
  }
  return id
}

const ASK_SETTINGS = { permissions: { ask: RUN_ASK_RULES } }

function promptArgs(prompt: string | undefined): string[] {
  return prompt ? ['--', prompt] : []
}

export function pluginCommandsDir(root: string): string | null {
  return isLinkedSync(root, vaultRelPath(PLUGIN_COMMANDS_DIR))
    ? null
    : join(root, PLUGIN_COMMANDS_DIR)
}

function cliEnv(base: NodeJS.ProcessEnv, target: VaultCliTarget): Record<string, string> {
  return buildAgentEnv(base, {
    configDir: target.configDir,
    binDir: target.binDir,
    commandsDir: pluginCommandsDir(target.root),
  })
}

/** @public */
export function notInstalledText(platform: NodeJS.Platform = process.platform): string {
  return platform === 'win32'
    ? 'Claude CLI not found on PATH. Install it with `irm https://claude.ai/install.ps1 | iex` in PowerShell (or `npm install -g @anthropic-ai/claude-code`) and restart Holi.'
    : 'Claude CLI not found on PATH. Install it (https://claude.com/claude-code) and restart Holi.'
}

export const NOT_INSTALLED = notInstalledText()

export function terminalCommand(
  target: VaultCliTarget,
  attach?: string,
  resolveBin: () => string | null = () => resolveClaudeBin(),
  fork?: string,
  login?: boolean,
): TerminalCommand | null {
  const bin = resolveBin()
  if (bin === null) return null
  return {
    bin,
    args: login
      ? ['/login']
      : fork !== undefined
        ? ['--resume', fork, '--fork-session']
        : attach === undefined
          ? ['agents']
          : ['attach', attach],
    env: cliEnv(process.env, target),
  }
}

interface ExecOutcome {
  stdout: string
  stderr: string
  error: Error | null
  ownership?: Ownership
}

function defaultRun(
  launch: typeof execProgram,
  bin: string,
  args: string[],
  opts: RunOptions,
): Promise<ExecOutcome> {
  return new Promise((resolve) => {
    const child = launch(
      bin,
      args,
      {
        ...opts,
        maxBuffer: 1024 * 1024,
        encoding: 'utf8',
      },
      (error, stdout, stderr, ownership) => resolve({ error, stdout, stderr, ownership }),
    )
    child.stdin?.end()
  })
}

export function createClaudeCli(deps: ClaudeCliDeps = {}): ClaudeCli {
  const log = deps.log ?? ((msg: string) => console.log(`[claude-cli] ${msg}`))
  const resolveBin = deps.resolveBin ?? (() => resolveClaudeBin())
  const windows = (deps.platform ?? process.platform) === 'win32'

  async function exec(
    target: VaultCliTarget,
    args: string[],
    timeoutMs: number,
    retainDescendantsOnSuccess = false,
  ) {
    const bin = resolveBin()
    if (bin === null) throw new Error(NOT_INSTALLED)
    const opts = {
      cwd: target.root,
      env: cliEnv(process.env, target),
      timeoutMs,
      ...(retainDescendantsOnSuccess ? { retainDescendantsOnSuccess: true } : {}),
    }
    const result: ExecOutcome = deps.run
      ? { stdout: await deps.run(bin, args, opts), stderr: '', error: null }
      : await defaultRun(deps.execProgram ?? execProgram, bin, args, opts)
    const { ownership, error, stderr } = result
    const unconfirmed =
      ownership?.kind === 'unconfirmed'
        ? error instanceof UnconfirmedOwnedProgramError &&
          error.lease === ownership.lease &&
          error.cause === ownership.cause
          ? error
          : new UnconfirmedOwnedProgramError(ownership.cause, ownership.lease, error)
        : error instanceof UnconfirmedOwnedProgramError
          ? error
          : windows && !deps.run && ownership?.kind !== 'settled'
            ? new UnconfirmedOwnedProgramError(
                new Error('Windows Claude command did not report ownership completion'),
                undefined,
                error,
              )
            : undefined
    return { ...result, message: stderr || (error === null ? '' : String(error)), unconfirmed }
  }

  function failed(err: UnconfirmedOwnedProgramError): UnconfirmedFailure
  function failed(err: unknown): CommandFailure | UnconfirmedFailure
  function failed(err: unknown): CommandFailure | UnconfirmedFailure {
    const error = err instanceof Error ? err : new Error(String(err))
    return error instanceof UnconfirmedOwnedProgramError
      ? { ok: false, cleanupUnconfirmed: true, message: error.message, error }
      : { ok: false, message: error.message, error }
  }

  async function action(target: VaultCliTarget, args: string[]): Promise<ActionResult> {
    try {
      const result = await exec(target, args, ACTION_TIMEOUT_MS)
      if (result.unconfirmed) return failed(result.unconfirmed)
      if (result.error) return { ok: false, message: result.message, error: result.error }
      return { ok: true }
    } catch (err: unknown) {
      log(`${args[0]} failed: ${String(err)}`)
      return failed(err)
    }
  }

  async function start(target: VaultCliTarget, args: string[]): Promise<StartResult> {
    const message =
      'Claude Code could not start a session. Check that you can run claude and are signed in, then try again.'
    try {
      const result = await exec(target, args, ACTION_TIMEOUT_MS, true)
      if (result.unconfirmed) return failed(result.unconfirmed)
      const lease = result.ownership?.kind === 'settled' ? result.ownership.lease : undefined
      const id =
        result.error === null ? parseBackgrounded(result.stdout, lease !== undefined) : null
      if (id !== null) return { ok: true, id, ...(lease === undefined ? {} : { lease }) }

      const error =
        result.error ??
        new Error(
          lease === undefined
            ? 'Claude Code did not report its background session id.'
            : 'Claude Code did not report an unambiguous background session id.',
        )
      if (lease !== undefined) {
        try {
          await lease.revoke()
        } catch (cause) {
          return {
            ...failed(new UnconfirmedOwnedProgramError(cause, lease, error)),
            revokeAttempted: true,
          }
        }
      } else if (result.error === null) {
        return {
          ok: false,
          cleanupUnconfirmed: true,
          missingProviderReceipt: true,
          error,
          message:
            'Cleanup unconfirmed: Claude Code started a session but did not report its id. Holi cannot safely confirm cleanup until native session ownership is known; identify the run in Claude Code before stopping it.',
        }
      }
      return { ok: false, message: result.error === null ? error.message : message, error }
    } catch (err: unknown) {
      const failure = failed(err)
      return failure.cleanupUnconfirmed || failure.message === NOT_INSTALLED
        ? failure
        : { ...failure, message }
    }
  }

  class UnsupportedOption extends Error {}

  async function listing(target: VaultCliTarget, args: string[]): Promise<string> {
    const result = await exec(target, args, LIST_TIMEOUT_MS).catch((err: unknown) => {
      if (
        deps.run &&
        !(err instanceof UnconfirmedOwnedProgramError) &&
        /unknown option/i.test(String(err))
      )
        throw new UnsupportedOption(String(err))
      throw err
    })
    if (result.unconfirmed) throw result.unconfirmed
    if (result.ownership?.kind === 'settled' && result.ownership.lease !== undefined)
      throw new UnconfirmedOwnedProgramError(
        new Error('Claude listing unexpectedly retained native ownership'),
        result.ownership.lease,
        result.error,
      )
    if (result.error) {
      if (/unknown option/i.test(result.message)) throw new UnsupportedOption(result.message)
      throw result.error
    }
    parseListing(result.stdout, target.root)
    return result.stdout
  }

  let allRefused = false

  return {
    async list(target) {
      try {
        if (!allRefused) {
          try {
            return await listing(target, ['agents', '--json', '--all'])
          } catch (err: unknown) {
            if (!(err instanceof UnsupportedOption)) throw err
            allRefused = true
          }
        }
        return await listing(target, ['agents', '--json'])
      } catch (err: unknown) {
        if (err instanceof UnconfirmedOwnedProgramError) throw err
        log(`listing failed: ${String(err)}`)
        return null
      }
    },
    stop: (target, id) => action(target, ['stop', id]),
    respawn: (target, id) => action(target, ['respawn', id]),
    rm: (target, id) => action(target, ['rm', id]),
    async startBg(
      target,
      {
        name,
        prompt,
        model,
        allow = [],
        deny = [],
        appendSystemPrompt,
        mcpConfig,
        permissions = 'unguarded',
        reportToken,
      },
    ) {
      const label = sessionName(name)
      const settingsDir =
        reportToken === undefined ? undefined : await mkdtemp(join(tmpdir(), 'holi-report-'))
      try {
        const settingsPath =
          settingsDir === undefined ? undefined : join(settingsDir, 'settings.json')
        const settings = permissions === 'unguarded' ? {} : ASK_SETTINGS
        if (settingsPath !== undefined) {
          await writeFile(
            settingsPath,
            JSON.stringify({ ...settings, env: { HOLI_REPORT_TOKEN: reportToken } }),
            {
              mode: 0o600,
              flag: 'wx',
            },
          )
        }
        return await start(target, [
          '--bg',
          ...(model === undefined ? [] : ['--model', model]),
          ...(appendSystemPrompt === undefined
            ? []
            : ['--append-system-prompt', appendSystemPrompt]),
          ...(mcpConfig === undefined ? [] : [`--mcp-config=${mcpConfig}`]),
          ...(permissions === 'asking' ? ['--permission-mode', 'default'] : []),
          ...(settingsPath === undefined && permissions === 'unguarded'
            ? []
            : ['--settings', settingsPath ?? JSON.stringify(settings)]),
          ...allow.map((rule) => `--allowedTools=${rule}`),
          ...deny.map((rule) => `--disallowedTools=${rule}`),
          ...(label === null
            ? allow.length > 0 || deny.length > 0
              ? ['--name', 'Scheduled run']
              : []
            : ['--name', label]),
          ...promptArgs(prompt),
        ])
      } finally {
        if (settingsDir !== undefined) {
          await rm(settingsDir, { recursive: true, force: true, maxRetries: 3 }).catch(
            (error: unknown) => {
              log(`Could not remove temporary Claude report settings: ${String(error)}`)
            },
          )
        }
      }
    },
    forkBg(target, sessionId, name) {
      const label = sessionName(name)
      return start(target, [
        '--bg',
        '--resume',
        sessionId,
        '--fork-session',
        ...(label === null ? [] : ['--name', label]),
      ])
    },
  }
}
