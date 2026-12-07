/**
 * Holi's own Claude Code config directory.
 *
 * Without it a vault agent would inherit the machine's `~/.claude`: its skills,
 * plugins, marketplaces, MCP servers and claude.ai connectors. `CLAUDE_CONFIG_DIR`
 * is the only lever that reaches all of them at once (project settings cannot
 * disable user-scope skills or plugins), and this module provisions what it
 * points at.
 *
 * **One directory per vault**, at `userData/agent-config/<vault-slug>/`.
 * Transcripts are keyed by cwd anyway, but `plugins/` and user-scope
 * `settings.json` are keyed by nothing, so a shared directory would let a plugin
 * installed in one vault reach every vault.
 *
 * The price: credentials are keyed to the config directory (the keychain entry
 * is suffixed per directory), so this costs a `/login` per vault, paid lazily
 * the first time the agent is opened there.
 */
import { randomUUID, createHash } from 'node:crypto'
import { lock } from 'proper-lockfile'
import { chmod, mkdir, readFile, realpath, rename, rm, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { resolveColorMode } from '@holi/shared'
import { readVaultSettings } from '../../../../main/plugin-api'

/**
 * Under `userData/`, beside `vaults.json`, `google-cache.db` and the rest.
 * @public exported for its test
 */
export const AGENT_CONFIG_DIR_NAME = 'agent-config'

const SETTINGS = 'settings.json'
/** Claude Code's own state file, where a folder's workspace trust is kept. */
const CLAUDE_STATE = '.claude.json'
/** Holi's, and named as Holi's: this directory has had an agent in it. */
const SPAWNED_MARKER = '.holi-spawned'

/**
 * The directory name a vault's config lives under, from its remote.
 *
 * Stable and filesystem-safe, because it is the address of a login and of a
 * transcript store: a name that drifts orphans both.
 *
 * The readable half follows Claude Code's own `projects/<cwd-slug>` convention:
 * every character outside `[A-Za-z0-9]` becomes a dash. That alone is **not injective** (`syv/better-holi` and `syv-better/holi` collide),
 * and two vaults sharing one directory is the plugin leak this exists to close,
 * so eight hex of a hash of the *remote* rides along.
 * @public exported for its test
 */
export function agentConfigSlug(remote: string): string {
  const readable = remote
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
  const hash = createHash('sha1').update(remote).digest('hex').slice(0, 8)
  // A remote of pure punctuation leaves nothing readable; the hash is the name.
  return readable === '' ? hash : `${readable}-${hash}`
}

/** What Holi resolved the app's colour mode to (the renderer's `activeModeAtom`). */
type AgentTheme = 'dark' | 'light'

/** What a spawn stamps into the config directory's `settings.json`. */
interface ConfigDirStamp {
  theme?: AgentTheme
  /**
   * Variables every session on this directory gets, through Claude Code's own
   * settings `env` block. A background session's environment is the
   * supervisor's, not Holi's, but a settings `env` block reaches every session,
   * a pre-warmed one included. Only static paths go here: anything that changes
   * per app run lives in the vault's `bridge.local.env` (`bridge/env-file.ts`).
   */
  env?: Record<string, string>
}

/**
 * The settings text this directory should have, or **null** if it already
 * carries what Holi requires (or cannot be parsed).
 *
 * Key-wise, like the vault's `.claude/settings.json` merge: this file accumulates the
 * user's own choices, and rewriting it wholesale would discard them. A different
 * required set, because the vault's hook commands mean nothing at user scope.
 *
 * - `disableClaudeAiConnectors` is a **default**, written only when absent. It is
 *   a second layer under the vault's own copy of the same key, so a vault whose
 *   `.claude/settings.json` was deleted still gets no cloud connectors, and a
 *   user who deliberately wrote `false` is not overruled.
 * - `theme` **tracks a setting**, so it is written whenever it differs. Claude
 *   Code's `"auto"` detects the terminal background, and inside Holi's embedded
 *   PTY there is nothing reliable to detect.
 * - `env` keys Holi names **track paths** that move with the app, so they are
 *   written whenever they differ. The user's own `env` keys stay.
 *
 * Written here rather than into the vault's own `.claude/settings.json`, which
 * syncs: a path on this machine means nothing on a teammate's.
 */
function settingsWithRequired(existing: string | null, stamp: ConfigDirStamp = {}): string | null {
  const { theme, env } = stamp
  if (existing === null || existing.trim() === '') {
    const seed: Record<string, unknown> = { disableClaudeAiConnectors: true }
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
    return null // the user's file; unparseable JSON is not ours to "fix"
  }

  let changed = false
  if (settings.disableClaudeAiConnectors === undefined) {
    settings.disableClaudeAiConnectors = true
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

/**
 * Create and top up **this vault's** config directory, returning its absolute path.
 *
 * Run whenever Holi opens a terminal in the vault: a seed that only runs at
 * creation is a migration that never happens, the active vault changes while
 * the app runs, and `theme` has to track a setting the user can flip without
 * restarting.
 *
 * `projects/` and `sessions/` are deliberately NOT created: Claude Code owns
 * those, and pre-creating them would guess at its schema. `.claude.json` is
 * Claude Code's too; Holi sets one key in it, the vault clone's workspace
 * trust, when the vault opens (`trustVaultWorkspace`).
 * @public exported for its test
 */
export async function ensureAgentConfigDir(
  userDataDir: string,
  remote: string,
  stamp: ConfigDirStamp = {},
): Promise<string> {
  const configDir = join(userDataDir, AGENT_CONFIG_DIR_NAME, agentConfigSlug(remote))
  await mkdir(configDir, { recursive: true })

  const path = join(configDir, SETTINGS)
  const next = settingsWithRequired(await readFile(path, 'utf8').catch(() => null), stamp)
  if (next !== null) await writeFile(path, next, 'utf8')

  return configDir
}

/**
 * `.claude.json` text with `projects[<workspace>].hasTrustDialogAccepted` set,
 * or **null** if it already is set (or the file cannot be parsed).
 *
 * Every other key, the project's own included, is kept: the file is Claude
 * Code's state store and Holi owns only this one flag in it. Unparseable JSON
 * is left for Claude Code to report; overwriting it would discard what it held.
 * @public exported for its test
 */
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

/**
 * The key Claude Code files a folder's trust under: its real path (so macOS's
 * `/tmp` is `/private/tmp`), with forward slashes on Windows.
 */
async function workspaceKey(root: string): Promise<string> {
  const real = await realpath(root).catch(() => root)
  const normalized = real.normalize('NFC')
  return process.platform === 'win32' ? normalized.replaceAll('\\', '/') : normalized
}

/**
 * Accept Claude Code's workspace trust for the vault clone, in this vault's
 * own config directory.
 *
 * A background session starts with stdin closed, so the trust dialog cannot
 * show and the run fails with "Workspace not trusted"; and trust is read from
 * the config directory, so a plain `claude` run elsewhere does not count.
 * Holi cloned the repository the person chose into a folder Holi manages,
 * which is the decision the dialog asks for. Trust is not a tool permission:
 * every tool call still goes through Claude Code's own prompts.
 *
 * Written only while the flag is missing, through a temporary file and a
 * rename, so a running Claude Code never reads half a file.
 */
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

/** Acquire Claude Code's directory lock for its global state file. */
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

/**
 * Printed into the first terminal Holi opens on a fresh config directory.
 * Credentials are keyed to the directory, so one Holi has never used cannot be
 * signed in. In the scrollback, because `/login` fires nothing Holi sees.
 */
export const SIGN_IN_NOTICE =
  '\x1b[33mThis vault needs its own Claude sign-in. Type /login below.\r\n' +
  'Each vault keeps its own Claude Code config, so signing in here\r\n' +
  'does not touch your other vaults.\x1b[0m\r\n\r\n'

/**
 * Has Holi ever spawned an agent in this config directory? Consumes the answer:
 * true once, false forever after.
 *
 * Drives the notice that a vault needs its own `/login`, and is deliberately
 * **Holi's own marker rather than a reading of Claude Code's state**.
 * `oauthAccount` in `<dir>/.claude.json` records an account, not whether the
 * keychain credential behind it is reachable, so it can say "signed in" while
 * the session prints `Not logged in`.
 *
 * The marker is a **proxy, not a heuristic**: credentials are keyed to the config
 * directory, so a directory Holi has never spawned in cannot be signed in.
 *
 * Never scrapes the PTY for any of this.
 */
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

/** Everything a spawn needs to know about the vault's config directory. */
export interface AgentConfigResolution {
  /** Absolute path, handed to the child as `$CLAUDE_CONFIG_DIR`. */
  dir: string
}

/**
 * Everything the spawn path needs, in one call: provision the vault's config
 * directory, stamp the theme it should open in, and trust the vault clone as a
 * workspace (`trustVaultWorkspace`). The sign-in marker is left
 * alone (`takeFirstSpawn`): it is taken by the first terminal, not the open.
 *
 * The mode comes from the same pair the app uses for `data-theme` (the vault's
 * `colorScheme` and the OS preference), through the same `resolveColorMode`, so
 * `system` cannot mean one thing to the app and another to the agent.
 *
 * `systemPrefersDark` is **injected** rather than read here: this module must
 * load under vitest, so no runtime `electron` import may appear in it. The
 * caller owns `nativeTheme`.
 */
export async function resolveVaultAgentConfig(args: {
  userDataDir: string
  remote: string
  /** The vault's clone dir — where `colorScheme` is read from. */
  root: string
  systemPrefersDark: boolean
  trustWorkspace?: boolean
  /** Static paths every session should see (`ConfigDirStamp.env`). */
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
