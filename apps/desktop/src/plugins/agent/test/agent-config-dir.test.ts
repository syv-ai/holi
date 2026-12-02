import { SETTINGS_LOCAL_FILE } from '@holi/shared'
import { lock } from 'proper-lockfile'
import {
  chmod,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  realpath,
  rm,
  stat,
  utimes,
  writeFile,
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  AGENT_CONFIG_DIR_NAME,
  agentConfigSlug,
  claudeStateWithTrust,
  ensureAgentConfigDir,
  takeFirstSpawn,
  resolveVaultAgentConfig,
} from '../main/claude/config-dir'

const dirs: string[] = []
async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'holi-agent-config-'))
  dirs.push(dir)
  return dir
}
afterEach(async () => {
  await Promise.all(dirs.splice(0).map((d) => rm(d, { recursive: true, force: true })))
})

async function settings(configDir: string): Promise<Record<string, unknown>> {
  return JSON.parse(await readFile(join(configDir, 'settings.json'), 'utf8')) as Record<
    string,
    unknown
  >
}

const VAULT = 'owner/repo'
const OTHER_VAULT = 'owner/other'

describe('ensureAgentConfigDir', () => {
  it("creates the vault's own directory under userData and returns its absolute path", async () => {
    const userData = await tempDir()
    const configDir = await ensureAgentConfigDir(userData, VAULT)

    expect(configDir).toBe(join(userData, AGENT_CONFIG_DIR_NAME, agentConfigSlug(VAULT)))
    expect(await readdir(configDir)).toContain('settings.json')
  })

  it('gives two vaults two directories, and what one holds the other never sees', async () => {
    // The whole point of a directory per vault: `plugins/`, marketplaces and settings are keyed by the
    // config directory and by nothing else, so sharing one shares capability.
    const userData = await tempDir()
    const mine = await ensureAgentConfigDir(userData, VAULT)
    const theirs = await ensureAgentConfigDir(userData, OTHER_VAULT)

    expect(mine).not.toBe(theirs)
    await writeFile(join(mine, 'settings.json'), JSON.stringify({ model: 'opus' }))
    expect((await settings(theirs)).model).toBeUndefined()
  })

  it('seeds the connector opt-out — a second layer under the vault own', async () => {
    const configDir = await ensureAgentConfigDir(await tempDir(), VAULT)
    expect((await settings(configDir)).disableClaudeAiConnectors).toBe(true)
  })

  it("stamps Claude Code's theme, and re-stamps it on every spawn", async () => {
    // `theme` is not a default: it tracks a live Holi setting (the resolved
    // colour mode), so unlike the connector opt-out the last write has to win. What the
    // user typed alongside it still survives.
    const userData = await tempDir()
    const configDir = await ensureAgentConfigDir(userData, VAULT, { theme: 'light' })
    expect((await settings(configDir)).theme).toBe('light')

    await writeFile(
      join(configDir, 'settings.json'),
      JSON.stringify({ theme: 'light', model: 'opus' }),
    )
    await ensureAgentConfigDir(userData, VAULT, { theme: 'dark' })

    const after = await settings(configDir)
    expect(after.theme).toBe('dark')
    expect(after.model).toBe('opus')
  })

  it('leaves an existing theme alone when Holi has no mode to offer', async () => {
    const userData = await tempDir()
    const configDir = await ensureAgentConfigDir(userData, VAULT, { theme: 'light' })

    await ensureAgentConfigDir(userData, VAULT)

    expect((await settings(configDir)).theme).toBe('light')
  })

  it('runs on every launch and preserves what the user or the CLI added', async () => {
    // `ensureSeeded`'s lesson: a seed that only runs at creation is a migration
    // that never happens. So this re-runs — and must not discard `/login`'s
    // work, or a model preference typed into the panel.
    const userData = await tempDir()
    const first = await ensureAgentConfigDir(userData, VAULT)
    await writeFile(
      join(first, 'settings.json'),
      JSON.stringify({ disableClaudeAiConnectors: true, model: 'opus' }),
    )

    const second = await ensureAgentConfigDir(userData, VAULT)

    expect(second).toBe(first)
    const after = await settings(second)
    expect(after.model).toBe('opus')
    expect(after.disableClaudeAiConnectors).toBe(true)
  })

  it("hands every session Holi's static paths through the settings env block", async () => {
    // A background session's environment is the supervisor's, but a settings
    // `env` block reaches it. The user's own keys stay; Holi's track.
    const userData = await tempDir()
    const configDir = await ensureAgentConfigDir(userData, VAULT, {
      env: { HOLI_BIN: '/old/bin/holi' },
    })
    await writeFile(
      join(configDir, 'settings.json'),
      JSON.stringify({ env: { HOLI_BIN: '/old/bin/holi', MINE: '1' } }),
    )

    await ensureAgentConfigDir(userData, VAULT, { env: { HOLI_BIN: '/new/bin/holi' } })

    expect((await settings(configDir)).env).toEqual({ HOLI_BIN: '/new/bin/holi', MINE: '1' })
  })

  it('adds the opt-out to a settings file that predates it', async () => {
    const userData = await tempDir()
    const configDir = await ensureAgentConfigDir(userData, VAULT)
    await writeFile(join(configDir, 'settings.json'), JSON.stringify({ model: 'opus' }))

    await ensureAgentConfigDir(userData, VAULT)

    const after = await settings(configDir)
    expect(after.disableClaudeAiConnectors).toBe(true)
    expect(after.model).toBe('opus')
  })

  it('does not overrule a user who deliberately set it false', async () => {
    const userData = await tempDir()
    const configDir = await ensureAgentConfigDir(userData, VAULT)
    await writeFile(
      join(configDir, 'settings.json'),
      JSON.stringify({ disableClaudeAiConnectors: false }),
    )

    await ensureAgentConfigDir(userData, VAULT)

    expect((await settings(configDir)).disableClaudeAiConnectors).toBe(false)
  })

  it('leaves a malformed settings file alone rather than overwriting it', async () => {
    const userData = await tempDir()
    const configDir = await ensureAgentConfigDir(userData, VAULT)
    await writeFile(join(configDir, 'settings.json'), '{ not json')

    await ensureAgentConfigDir(userData, VAULT, { theme: 'dark' })

    expect(await readFile(join(configDir, 'settings.json'), 'utf8')).toBe('{ not json')
  })

  it('creates nothing Claude Code owns — no projects/, no .claude.json', async () => {
    // Pre-creating another program's state store is guessing at its schema.
    const configDir = await ensureAgentConfigDir(await tempDir(), VAULT)
    expect(await readdir(configDir)).toEqual(['settings.json'])
  })
})

describe('agentConfigSlug', () => {
  it('reads as the vault it belongs to, and is filesystem-safe', () => {
    const slug = agentConfigSlug('nthomsencph/privat')
    expect(slug).toMatch(/^nthomsencph-privat-/)
    expect(slug).toMatch(/^[a-z0-9-]+$/)
  })

  it('is stable — the same remote is the same directory, forever', () => {
    // A slug that drifts orphans a login and a transcript store.
    expect(agentConfigSlug('owner/repo')).toBe(agentConfigSlug('owner/repo'))
  })

  it('separates two remotes that sanitize alike', () => {
    // Claude Code's own projects/ convention (non-alphanumerics to dashes) maps
    // both of these to `syv-better-holi`. Two vaults sharing one config dir is
    // the plugin leak a directory per vault exists to kill, so the name carries a hash of the remote.
    expect(agentConfigSlug('syv/better-holi')).not.toBe(agentConfigSlug('syv-better/holi'))
  })

  it('still names a directory when nothing in the remote survives sanitizing', () => {
    const slug = agentConfigSlug('///')
    expect(slug).not.toBe('')
    expect(slug).not.toContain('/')
    expect(slug).toMatch(/^[a-z0-9-]+$/)
  })
})

describe('takeFirstSpawn', () => {
  // §6 of the 2026-08-14 spec, never built: without it an unauthenticated agent
  // prints a bare `Not logged in` and the user is left to infer that `/login` is
  // the answer. Survivable once per install; not once per vault.
  //
  // The first draft read `oauthAccount` out of Claude Code's `.claude.json`, and
  // a real install proved that wrong: the key OUTLIVES the credential. Renaming a
  // config directory re-keys the macOS keychain entry (they are suffixed by a
  // hash of the path), so a migrated directory reports an account it can no
  // longer use — a false "signed in" precisely where the notice was needed most.
  //
  // Holi's own marker instead, and it is a proxy rather than a guess: credentials
  // are keyed to the config directory, so a directory Holi has never spawned in
  // is a directory that cannot be signed in.
  it('is true the first time, and never again', async () => {
    const configDir = await ensureAgentConfigDir(await tempDir(), 'owner/repo')
    expect(await takeFirstSpawn(configDir)).toBe(true)
    expect(await takeFirstSpawn(configDir)).toBe(false)
    expect(await takeFirstSpawn(configDir)).toBe(false)
  })

  it('is per directory, so every vault is greeted once', async () => {
    const userData = await tempDir()
    const mine = await ensureAgentConfigDir(userData, 'owner/repo')
    const theirs = await ensureAgentConfigDir(userData, 'owner/other')

    expect(await takeFirstSpawn(mine)).toBe(true)
    expect(await takeFirstSpawn(theirs)).toBe(true)
    expect(await takeFirstSpawn(mine)).toBe(false)
  })

  it('does not count as something Claude Code owns', async () => {
    // The marker is Holi's, so it is named as Holi's and sits beside the settings
    // file rather than inside anything the CLI writes.
    const configDir = await ensureAgentConfigDir(await tempDir(), 'owner/repo')
    await takeFirstSpawn(configDir)
    const entries = await readdir(configDir)
    expect(entries).toContain('settings.json')
    expect(entries.filter((e) => e !== 'settings.json')).toEqual(['.holi-spawned'])
  })
})

describe('resolveVaultAgentConfig', () => {
  /** A vault clone with a machine-local colour choice, or none at all. */
  async function vault(colorScheme?: string): Promise<string> {
    const root = join(await tempDir(), 'clone')
    await mkdir(join(root, '.holi/settings'), { recursive: true })
    if (colorScheme !== undefined) {
      await writeFile(join(root, SETTINGS_LOCAL_FILE), JSON.stringify({ colorScheme }))
    }
    return root
  }

  it("hands the agent the vault's own colour, not Claude Code's `auto`", async () => {
    const userDataDir = await tempDir()
    const { dir } = await resolveVaultAgentConfig({
      userDataDir,
      remote: 'owner/repo',
      root: await vault('light'),
      systemPrefersDark: true,
    })
    expect((await settings(dir)).theme).toBe('light')
  })

  it('resolves `system` the same way the app does', async () => {
    // Same pure `resolveColorMode` that drives `data-theme`, so `system` cannot
    // come to mean one thing to the app and another to the agent.
    const userDataDir = await tempDir()
    const root = await vault('system')

    const dark = await resolveVaultAgentConfig({
      userDataDir,
      remote: 'owner/dark',
      root,
      systemPrefersDark: true,
    })
    const light = await resolveVaultAgentConfig({
      userDataDir,
      remote: 'owner/light',
      root,
      systemPrefersDark: false,
    })

    expect((await settings(dark.dir)).theme).toBe('dark')
    expect((await settings(light.dir)).theme).toBe('light')
  })

  it('resolves a vault that has never been asked, rather than throwing', async () => {
    const { dir } = await resolveVaultAgentConfig({
      userDataDir: await tempDir(),
      remote: 'owner/repo',
      root: await vault(),
      systemPrefersDark: false,
    })
    expect((await settings(dir)).theme).toBe('light') // the default is `system`
  })

  it('leaves the sign-in marker for the first terminal, however often it resolves', async () => {
    const args = {
      userDataDir: await tempDir(),
      remote: 'owner/repo',
      root: await vault('dark'),
      systemPrefersDark: true,
    }
    await resolveVaultAgentConfig(args)
    const { dir } = await resolveVaultAgentConfig(args)
    expect(dir).toContain(agentConfigSlug('owner/repo'))
    expect(await takeFirstSpawn(dir)).toBe(true)
  })

  it('normalizes the real workspace path to NFC before saving Claude trust', async () => {
    const userDataDir = await tempDir()
    const parent = await tempDir()
    const root = join(parent, 'cafe\u0301', 'clone')
    await mkdir(root, { recursive: true })
    const { dir } = await resolveVaultAgentConfig({
      userDataDir,
      remote: 'owner/unicode',
      root,
      systemPrefersDark: false,
    })
    const state = JSON.parse(await readFile(join(dir, '.claude.json'), 'utf8')) as {
      projects: Record<string, { hasTrustDialogAccepted?: boolean }>
    }
    const key = (await realpath(root)).normalize('NFC').replaceAll('\\', '/')
    expect(state.projects[key]?.hasTrustDialogAccepted).toBe(true)
  })

  it('retains the existing Claude state file permissions when adding trust', async () => {
    if (process.platform === 'win32') return
    const root = await vault()
    const userDataDir = await tempDir()
    const { dir } = await resolveVaultAgentConfig({
      userDataDir,
      remote: 'owner/private-state',
      root,
      systemPrefersDark: false,
    })
    const statePath = join(dir, '.claude.json')
    await writeFile(statePath, JSON.stringify({ oauthAccount: { accountUuid: 'kept' } }))
    await chmod(statePath, 0o400)

    await resolveVaultAgentConfig({
      userDataDir,
      remote: 'owner/private-state',
      root,
      systemPrefersDark: false,
    })

    expect((await stat(statePath)).mode & 0o777).toBe(0o400)
    expect(JSON.parse(await readFile(statePath, 'utf8')).oauthAccount).toEqual({
      accountUuid: 'kept',
    })
  })

  it('waits for Claude Code’s state lock before writing trust', async () => {
    const root = await vault()
    const userDataDir = await tempDir()
    const { dir } = await resolveVaultAgentConfig({
      userDataDir,
      remote: 'owner/locked-state',
      root,
      systemPrefersDark: false,
    })
    const statePath = join(dir, '.claude.json')
    await rm(statePath)
    const release = await lock(statePath, {
      lockfilePath: `${statePath}.lock`,
      realpath: false,
    })

    let finished = false
    const resolving = resolveVaultAgentConfig({
      userDataDir,
      remote: 'owner/locked-state',
      root,
      systemPrefersDark: false,
    }).then(() => {
      finished = true
    })
    await new Promise((resolve) => setTimeout(resolve, 100))
    expect(finished).toBe(false)

    await release()
    await resolving
    expect(finished).toBe(true)
  })

  it('recovers a stale Claude Code lock and writes trust', async () => {
    const root = await vault()
    const userDataDir = await tempDir()
    const { dir } = await resolveVaultAgentConfig({
      userDataDir,
      remote: 'owner/stale-state',
      root,
      systemPrefersDark: false,
    })
    const statePath = join(dir, '.claude.json')
    await rm(statePath)
    const lockPath = `${statePath}.lock`
    await mkdir(lockPath)
    const stale = new Date(Date.now() - 20_000)
    await utimes(lockPath, stale, stale)

    await resolveVaultAgentConfig({
      userDataDir,
      remote: 'owner/stale-state',
      root,
      systemPrefersDark: false,
    })

    expect(JSON.parse(await readFile(statePath, 'utf8')).projects).toBeDefined()
    await expect(stat(lockPath)).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('does not replace Claude state when reading it fails for a reason other than absence', async () => {
    const root = await vault()
    const userDataDir = await tempDir()
    const { dir } = await resolveVaultAgentConfig({
      userDataDir,
      remote: 'owner/unreadable-state',
      root,
      systemPrefersDark: false,
    })
    const statePath = join(dir, '.claude.json')
    await rm(statePath)
    await mkdir(statePath)

    await expect(
      resolveVaultAgentConfig({
        userDataDir,
        remote: 'owner/unreadable-state',
        root,
        systemPrefersDark: false,
      }),
    ).rejects.toMatchObject({ code: 'EISDIR' })
    expect((await stat(statePath)).isDirectory()).toBe(true)
  })

  it('trusts the vault clone under its real path, where Claude Code looks it up', async () => {
    // A background session cannot show the trust dialog (stdin is closed), and
    // trust is read from this directory's `.claude.json`, not the machine's.
    const root = await vault()
    const { dir } = await resolveVaultAgentConfig({
      userDataDir: await tempDir(),
      remote: 'owner/repo',
      root,
      systemPrefersDark: false,
    })
    const state = JSON.parse(await readFile(join(dir, '.claude.json'), 'utf8')) as {
      projects: Record<string, { hasTrustDialogAccepted?: boolean }>
    }
    const key = await realpath(root)
    expect(state.projects[key.replaceAll('\\', '/')]?.hasTrustDialogAccepted).toBe(true)
  })
})

describe('claudeStateWithTrust', () => {
  it("sets the flag and keeps every other key, the project's own included", () => {
    const existing = JSON.stringify({
      oauthAccount: { emailAddress: 'ada@syv.ai' },
      projects: { '/v': { allowedTools: ['Bash'] }, '/other': { hasTrustDialogAccepted: false } },
    })
    expect(JSON.parse(claudeStateWithTrust(existing, '/v')!)).toEqual({
      oauthAccount: { emailAddress: 'ada@syv.ai' },
      projects: {
        '/v': { allowedTools: ['Bash'], hasTrustDialogAccepted: true },
        '/other': { hasTrustDialogAccepted: false },
      },
    })
  })

  it('creates the file when there is none', () => {
    expect(JSON.parse(claudeStateWithTrust(null, '/v')!)).toEqual({
      projects: { '/v': { hasTrustDialogAccepted: true } },
    })
  })

  it('writes nothing when the folder is already trusted', () => {
    const trusted = JSON.stringify({ projects: { '/v': { hasTrustDialogAccepted: true } } })
    expect(claudeStateWithTrust(trusted, '/v')).toBeNull()
  })

  it('leaves a malformed file alone rather than overwriting it', () => {
    expect(claudeStateWithTrust('{ not json', '/v')).toBeNull()
    expect(claudeStateWithTrust('[]', '/v')).toBeNull()
  })
})
