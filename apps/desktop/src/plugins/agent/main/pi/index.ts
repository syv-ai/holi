import { homedir } from 'node:os'
import { constants } from 'node:fs'
import { lstat, open } from 'node:fs/promises'
import { isAbsolute, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { resolveBin } from '../../../../main/plugin-api'
import { buildPiEnv } from './env'
import { vaultSkills } from './skills'
import type { AskFirst } from './ask-first'
import { hasPiHistory } from '../native-history'
import { SCRATCHPAD_GUIDANCE } from '../../shared/scratchpad-guidance'
import type { AgentProvider } from '../provider'

/** @public */
export const NOT_INSTALLED =
  'Pi is not installed. Install it with `npm install -g @earendil-works/pi-coding-agent`.'

const CONVERSATION_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const VALUE_OPTIONS = new Set([
  '--append-system-prompt',
  '--system-prompt',
  '--model',
  '--provider',
  '--thinking',
  '--mode',
  '--session',
  '--session-id',
  '--fork',
  '--name',
  '--export',
  '--extension',
  '--skill',
  '--theme',
  '--tools',
  '--session-dir',
  '--api-key',
  '--models',
  '--exclude-tools',
  '--prompt-template',
  '--use-theme',
  '--tui-mode',
  '-n',
  '-e',
  '-t',
  '-xt',
])
const MAX_SETTINGS_BYTES = 65536

function selectedSessionDirectory(args: readonly string[]) {
  let selected: string | undefined
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index]
    if (arg === '--') break
    if (arg === '--session-dir') {
      const value = args[index + 1]
      if (value === undefined || value.startsWith('--')) return null
      selected = value
      index += 1
    } else if (arg !== undefined && VALUE_OPTIONS.has(arg)) {
      index += 1
    }
  }
  return selected
}

function expandDirectory(value: string, cwd: string, env: Readonly<Record<string, string>>) {
  let normalized = value
  if (
    process.platform === 'win32' &&
    normalized.startsWith('/') &&
    !normalized.startsWith('//') &&
    !normalized.includes('\\')
  ) {
    const match = normalized.match(/^\/(?:mnt\/|cygdrive\/)?([a-z])(?:\/(.*))?$/i)
    if (match) normalized = match[1]!.toUpperCase() + ':\\' + (match[2] ?? '').replaceAll('/', '\\')
  }
  const home = (process.platform === 'win32' ? env.USERPROFILE : env.HOME) || homedir()
  const expanded =
    normalized === '~'
      ? home
      : normalized.startsWith('~/') ||
          (process.platform === 'win32' && normalized.startsWith('~\\'))
        ? join(home, normalized.slice(2))
        : /^file:\/\//.test(normalized)
          ? fileURLToPath(normalized)
          : normalized
  return isAbsolute(expanded) ? expanded : resolve(cwd, expanded)
}

async function configuredSessionDirectory(
  args: readonly string[],
  cwd: string,
  env: Readonly<Record<string, string>>,
) {
  const selector = selectedSessionDirectory(args)
  if (selector === null) return null
  const explicit = selector || env.PI_CODING_AGENT_SESSION_DIR
  if (explicit) return expandDirectory(explicit, cwd, env)
  const agentDir = expandDirectory(env.PI_CODING_AGENT_DIR || '~/.pi/agent', cwd, env)
  const settings = await readPiSettings(agentDir, cwd)
  if (settings === null) return null
  if (typeof settings.sessionDir === 'string' && settings.sessionDir.length > 0)
    return expandDirectory(settings.sessionDir, cwd, env)
  return join(agentDir, 'sessions', '--' + cwd.replace(/^[/\\]/, '').replace(/[/\\:]/g, '-') + '--')
}

async function readPiSettings(agentDir: string, cwd: string) {
  let merged: Record<string, unknown> = {}
  for (const path of [join(agentDir, 'settings.json'), join(cwd, '.pi', 'settings.json')]) {
    try {
      const info = await lstat(path)
      if (
        !info.isFile() ||
        info.isSymbolicLink() ||
        info.nlink !== 1 ||
        info.size > MAX_SETTINGS_BYTES
      )
        return null
      const file = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0))
      let parsed: unknown
      try {
        const current = await file.stat()
        if (
          !current.isFile() ||
          current.ino !== info.ino ||
          current.dev !== info.dev ||
          current.nlink !== 1 ||
          current.size > MAX_SETTINGS_BYTES
        )
          return null
        const buffer = Buffer.alloc(MAX_SETTINGS_BYTES + 1)
        const { bytesRead } = await file.read(buffer, 0, buffer.length, 0)
        if (bytesRead > MAX_SETTINGS_BYTES) return null
        parsed = JSON.parse(buffer.toString('utf8', 0, bytesRead).replace(/^\uFEFF/, ''))
      } finally {
        await file.close()
      }
      if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) return null
      merged = { ...merged, ...parsed }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') return null
    }
  }
  return merged
}

function hasEffectiveSessionSelector(args: readonly string[], id: string) {
  let selected: string | undefined
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index]
    if (arg === '--') break
    if (arg === '--session-id') selected = args[index + 1]
    if (
      ['--no-session', '--session', '--fork', '--resume', '-r', '--continue', '-c'].includes(
        arg ?? '',
      )
    )
      return false
    if (arg !== undefined && VALUE_OPTIONS.has(arg)) index += 1
  }
  return selected === id
}

export interface PiProviderDeps {
  resolveBin?: () => string | null
  env?: () => Readonly<Record<string, string>>
  askFirst?: (session: string) => AskFirst | undefined
}

export function piCommand(deps: PiProviderDeps = {}) {
  return {
    bin: deps.resolveBin ?? (() => resolveBin('pi')),
    env: (binDir: string | null | undefined): Record<string, string> =>
      buildPiEnv({ ...process.env, ...deps.env?.() }, { binDir }),
  }
}

export function piProvider(deps: PiProviderDeps = {}): AgentProvider {
  const { bin, env: envFor } = piCommand(deps)
  return {
    id: 'pi',
    label: 'Pi',
    notInstalled: NOT_INSTALLED,
    installed: () => bin() !== null,
    namesConversation: true,
    canResume: async (command, cwd, id) => {
      if (!hasEffectiveSessionSelector(command.args, id)) return false
      try {
        const directory = await configuredSessionDirectory(command.args, cwd, command.env)
        return directory === null ? false : hasPiHistory(directory, cwd, id)
      } catch {
        return false
      }
    },
    configure: async () => ({ dir: process.env.PI_CODING_AGENT_DIR ?? join(homedir(), '.pi') }),
    terminal: (target, opts = {}) => {
      const path = bin()
      if (path === null) return null
      const conversation = opts.conversation
      const args =
        opts.resume === 'pick'
          ? ['--resume']
          : opts.fork !== undefined && CONVERSATION_ID.test(opts.fork)
            ? [
                '--fork',
                opts.fork,
                ...(conversation && CONVERSATION_ID.test(conversation)
                  ? ['--session-id', conversation]
                  : []),
              ]
            : opts.resume !== undefined && CONVERSATION_ID.test(opts.resume)
              ? ['--session-id', opts.resume]
              : conversation !== undefined && CONVERSATION_ID.test(conversation)
                ? ['--session-id', conversation]
                : []
      const supplements = [SCRATCHPAD_GUIDANCE, opts.appendSystemPrompt]
        .filter((text): text is string => text !== undefined && text.trim() !== '')
        .join('\n\n')
      const skills = opts.fence === undefined ? vaultSkills(target.root) : undefined
      if (skills !== undefined) args.push('--skill', skills)
      const askFirst =
        opts.fence === undefined && opts.session !== undefined
          ? deps.askFirst?.(opts.session)
          : undefined
      if (askFirst !== undefined) args.push('--extension', askFirst.extension)
      args.push('--append-system-prompt', supplements)
      if (opts.prompt !== undefined && opts.prompt.trim() !== '') args.push('--', opts.prompt)
      return {
        bin: path,
        args,
        env: { ...envFor(target.binDir), ...askFirst?.env },
      }
    },
    capabilities: {
      fenced: 'folder',
      documentContext: true,
      vaultRun: { holiCommands: true, beyondRules: 'unchecked', reports: 'command' },
    },
  }
}
