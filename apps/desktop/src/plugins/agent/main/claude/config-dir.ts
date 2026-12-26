import { randomUUID, createHash } from 'node:crypto'
import { lock } from 'proper-lockfile'
import { chmod, mkdir, readFile, realpath, rename, rm, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { resolveColorMode } from '@holi/shared'
import { readVaultSettings } from '../../../../main/plugin-api'
import { withAskHook } from './ask-hook'

/** @public */
export const AGENT_CONFIG_DIR_NAME = 'agent-config'

const SETTINGS = 'settings.json'
const CLAUDE_STATE = '.claude.json'
const SPAWNED_MARKER = '.holi-spawned'

/** @public */
export function agentConfigSlug(remote: string): string {
  const readable = remote
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
  const hash = createHash('sha1').update(remote).digest('hex').slice(0, 8)
  return readable === '' ? hash : `${readable}-${hash}`
}

type AgentTheme = 'dark' | 'light'

interface ConfigDirStamp {
  theme?: AgentTheme
  env?: Record<string, string>
}

function settingsWithRequired(existing: string | null, stamp: ConfigDirStamp = {}): string | null {
  const { theme, env } = stamp
  if (existing === null || existing.trim() === '') {
    const seed: Record<string, unknown> = {
      disableClaudeAiConnectors: true,
      hooks: withAskHook(undefined),
    }
    if (theme) seed.theme = theme
    if (env && Object.keys(env).length > 0) seed.env = { ...env }
    return JSON.stringify(seed, null, 2) + '\n'
  }

  let settings: Record<string, unknown>
  try {
    const parsed: unknown = JSON.parse(existing)
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return null
    settings = parsed as Record<string, unknown>
  } catch {
    return null
  }

  let changed = false
  if (settings.disableClaudeAiConnectors === undefined) {
    settings.disableClaudeAiConnectors = true
    changed = true
  }
  const hooks = withAskHook(settings.hooks)
  if (JSON.stringify(hooks) !== JSON.stringify(settings.hooks)) {
    settings.hooks = hooks
    changed = true
  }
  if (theme && settings.theme !== theme) {
    settings.theme = theme
    changed = true
  }
  if (env) {
    const current =
      settings.env !== null && typeof settings.env === 'object' && !Array.isArray(settings.env)
        ? (settings.env as Record<string, unknown>)
        : {}
    const pathAliases =
      process.platform === 'win32' && env.PATH !== undefined
        ? Object.keys(current).filter((key) => key !== 'PATH' && key.toUpperCase() === 'PATH')
        : []
    const differs =
      pathAliases.length > 0 || Object.entries(env).some(([key, value]) => current[key] !== value)
    if (differs) {
      const merged = { ...current, ...env }
      for (const key of pathAliases) delete merged[key]
      settings.env = merged
      changed = true
    }
  }
  return changed ? JSON.stringify(settings, null, 2) + '\n' : null
}

export const agentConfigDir = (userDataDir: string, remote: string): string =>
  join(userDataDir, AGENT_CONFIG_DIR_NAME, agentConfigSlug(remote))

/** @public */
export async function ensureAgentConfigDir(
  userDataDir: string,
  remote: string,
  stamp: ConfigDirStamp = {},
): Promise<string> {
  const configDir = agentConfigDir(userDataDir, remote)
  await mkdir(configDir, { recursive: true })

  const path = join(configDir, SETTINGS)
  const next = settingsWithRequired(await readFile(path, 'utf8').catch(() => null), stamp)
  if (next !== null) await writeFile(path, next, 'utf8')

  return configDir
}

/** @public */
export function claudeStateWithTrust(existing: string | null, workspace: string): string | null {
  let state: Record<string, unknown> = {}
  if (existing !== null && existing.trim() !== '') {
    try {
      const parsed: unknown = JSON.parse(existing)
      if (!isRecord(parsed)) return null
      state = parsed
    } catch {
      return null
    }
  }
  const projects = isRecord(state.projects) ? state.projects : {}
  const project = isRecord(projects[workspace]) ? projects[workspace] : {}
  if (project.hasTrustDialogAccepted === true) return null
  state.projects = { ...projects, [workspace]: { ...project, hasTrustDialogAccepted: true } }
  return JSON.stringify(state, null, 2) + '\n'
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

async function workspaceKey(root: string): Promise<string> {
  const real = await realpath(root).catch(() => root)
  const normalized = real.normalize('NFC')
  return process.platform === 'win32' ? normalized.replaceAll('\\', '/') : normalized
}

async function trustVaultWorkspace(configDir: string, root: string): Promise<void> {
  const path = join(configDir, CLAUDE_STATE)
  const lockPath = `${path}.lock`
  const stateLock = await acquireClaudeStateLock(path)
  try {
    let existing: string | null
    let mode = 0o600
    try {
      const metadata = await stat(path)
      mode = metadata.mode & 0o777
      existing = await readFile(path, 'utf8')
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
      existing = null
    }
    const next = claudeStateWithTrust(existing, await workspaceKey(root))
    if (next === null) return
    const tmp = `${path}.holi-${process.pid}-${randomUUID()}.tmp`
    try {
      await writeFile(tmp, next, { encoding: 'utf8', mode: 0o600, flag: 'wx' })
      await chmod(tmp, mode)
      await assertClaudeStateLock(lockPath, stateLock)
      await rename(tmp, path)
    } finally {
      await rm(tmp, { force: true })
    }
  } finally {
    await stateLock.release()
  }
}

const CLAUDE_LOCK_STALE_MS = 10_000
const CLAUDE_LOCK_HEARTBEAT_MS = 5_000

interface ClaudeStateLock {
  release: () => Promise<void>
  compromised: () => Error | null
  device: number
  inode: number
}

async function acquireClaudeStateLock(statePath: string): Promise<ClaudeStateLock> {
  const lockPath = `${statePath}.lock`
  let compromised: Error | null = null
  const unlock = await lock(statePath, {
    lockfilePath: lockPath,
    realpath: false,
    stale: CLAUDE_LOCK_STALE_MS,
    update: CLAUDE_LOCK_HEARTBEAT_MS,
    retries: { retries: 600, minTimeout: 50, maxTimeout: 50 },
    onCompromised: (error) => {
      compromised = error
    },
  })
  try {
    await chmod(lockPath, 0o700)
    const { dev: device, ino: inode } = await stat(lockPath)
    const release = async () => {
      if (compromised) return
      const current = await stat(lockPath).catch((error: NodeJS.ErrnoException) => {
        if (error.code === 'ENOENT') return null
        throw error
      })
      if (current?.dev === device && current.ino === inode) await unlock()
    }
    return { release, compromised: () => compromised, device, inode }
  } catch (error) {
    await unlock()
    throw error
  }
}

async function assertClaudeStateLock(lockPath: string, lock: ClaudeStateLock): Promise<void> {
  const compromised = lock.compromised()
  if (compromised) throw compromised
  const current = await stat(lockPath).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') throw new Error('Claude state lock ownership was lost')
    throw error
  })
  if (current.dev !== lock.device || current.ino !== lock.inode) {
    throw new Error('Claude state lock ownership was lost')
  }
}

export const SIGN_IN_NOTICE =
  '\x1b[33mThis vault needs its own Claude sign-in. Type /login below.\r\n' +
  'Each vault keeps its own Claude Code config, so signing in here\r\n' +
  'does not touch your other vaults.\x1b[0m\r\n\r\n'

export async function takeFirstSpawn(configDir: string): Promise<boolean> {
  const marker = join(configDir, SPAWNED_MARKER)
  if (
    await stat(marker).then(
      () => true,
      () => false,
    )
  )
    return false
  await writeFile(marker, '', 'utf8')
  return true
}

export interface AgentConfigResolution {
  dir: string
}

export async function resolveVaultAgentConfig(args: {
  userDataDir: string
  remote: string
  root: string
  systemPrefersDark: boolean
  trustWorkspace?: boolean
  env?: Record<string, string>
}): Promise<AgentConfigResolution> {
  const { colorScheme } = await readVaultSettings(args.root)
  const theme = resolveColorMode(colorScheme, args.systemPrefersDark)
  const dir = await ensureAgentConfigDir(args.userDataDir, args.remote, {
    theme,
    ...(args.env === undefined ? {} : { env: args.env }),
  })
  if (args.trustWorkspace ?? true) await trustVaultWorkspace(dir, args.root)
  return { dir }
}
