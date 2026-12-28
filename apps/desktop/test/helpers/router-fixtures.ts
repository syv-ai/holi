import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, afterEach, vi } from 'vitest'
import { taskClaim } from '@holi/shared'
import { createVaultHost, type VaultHost } from '../../src/main/vault/active-vault'
import { seedVault } from './seed'
import { makeClone, makeRemote, plainGit } from './git-fixtures'
import { createCapabilityHost } from '../../src/main/capabilities/dispatch'
import { createCapabilityRegistry } from '../../src/main/capabilities/registry'
import { noCoreServices } from '../../src/main/capabilities/services'
import { vaultCapabilities, VAULT_NAMESPACES } from '../../src/main/capabilities/vault-caps'
import { taskCapabilities, TASKS_NAMESPACES } from '../../src/plugins/tasks/main/capabilities'
import { createRouter, type RouterDeps } from '../../src/main/router'
import { GitHubSession } from '../../src/main/github/session'
import {
  TokenStore,
  type SafeStorageLike,
  type StoredAuth,
} from '../../src/main/github/token-store'
import { VaultRegistry } from '../../src/main/vault/registry'

export const REMOTE = 'syv-ai/1brain'
export const TODAY = '2026-07-21'
export const TASKS = async () => [{ ...taskClaim, plugin: 'tasks' }]

export const dirs: string[] = []
afterAll(async () => {
  for (const d of dirs) await rm(d, { recursive: true, force: true })
})

export const storage: SafeStorageLike = {
  isEncryptionAvailable: () => true,
  encryptString: (plain) => Buffer.from(`enc:${Buffer.from(plain, 'utf8').toString('base64')}`),
  decryptString: (buf) => Buffer.from(buf.toString('utf8').slice(4), 'base64').toString('utf8'),
}

async function idleSession(base: string, auth?: StoredAuth): Promise<GitHubSession> {
  const store = new TokenStore(join(base, 'github-auth.enc'), storage)
  if (auth) await store.write(auth)
  return GitHubSession.load({
    store,
    fetch: (() => {
      throw new Error('no network in this rig')
    }) as unknown as typeof globalThis.fetch,
  })
}

export const hosts: VaultHost[] = []

afterEach(async () => {
  for (const h of hosts.splice(0)) await h.close().catch(() => {})
})

export async function rig(
  files: Record<string, string> = {},
  auth?: StoredAuth,
  overridesOrPrepare:
    | (Partial<Pick<RouterDeps, 'seed' | 'opened'>> & {
        reconcile?: RouterDeps['plugins']['reconcile']
        editorSaved?: RouterDeps['plugins']['editorSaved']
        setDisplayed?: RouterDeps['plugins']['setDisplayed']
        prepareClone?: RouterDeps['prepareClone']
        htmlPages?: RouterDeps['htmlPages']
        htmlPageOwner?: RouterDeps['htmlPageOwner']
        initializeGit?: boolean
        commitFailingMs?: number
      })
    | (() => Promise<void>) = {},
  onSeed: typeof seedVault = seedVault,
) {
  const overrides =
    typeof overridesOrPrepare === 'function'
      ? { prepareClone: overridesOrPrepare, seed: onSeed }
      : overridesOrPrepare
  const base = await mkdtemp(join(tmpdir(), 'holi-rt-'))
  dirs.push(base)
  const root = await makeClone(await makeRemote())
  if (overrides.initializeGit === false)
    await rm(join(root, '.git'), { recursive: true, force: true })
  for (const [rel, text] of Object.entries(files)) {
    await mkdir(join(root, rel, '..'), { recursive: true })
    await writeFile(join(root, rel), text, 'utf8')
  }
  await seedVault(root)
  if (overrides.initializeGit !== false) {
    await plainGit(root, ['add', '-A'])
    await plainGit(root, ['-c', 'core.hooksPath=/dev/null', 'commit', '-m', 'fixture vault'])
    await plainGit(root, ['push', 'origin', 'main'])
    await plainGit(root, ['fetch', 'origin'])
  }
  const registry = new VaultRegistry(join(base, 'vaults.json'))
  await registry.add({
    remote: REMOTE,
    path: root,
    name: '1brain',
    lastOpenedAt: '2026-07-01T00:00:00Z',
  })
  const session = await idleSession(base, auth)
  const host = createVaultHost({
    registry,
    gitDeps: { env: { GIT_OPTIONAL_LOCKS: '0' } },
    resolveDefaultBranch: async () => 'main',
    prepareClone: async (remote) => {
      const entry = (await registry.list()).find((item) => item.remote === remote)
      if (!entry) throw new Error(`no such vault: ${remote}`)
      await overrides.prepareClone?.(entry.path)
      await (overrides.seed ?? seedVault)(entry.path)
    },
    claims: TASKS,
    onSnapshot: () => {},
    onSyncState: () => {},
    timings: {
      ...(overrides.commitFailingMs === undefined
        ? {}
        : { commitFailingMs: overrides.commitFailingMs }),
      pullIntervalMs: 3_600_000,
      healIntervalMs: 3_600_000,
      commitQuietMs: 3_600_000,
    },
  })
  hosts.push(host)
  const trashItem = vi.fn(async () => {})
  const showItemInFolder = vi.fn()
  const capabilities = createCapabilityRegistry()
  capabilities.register(
    VAULT_NAMESPACES,
    vaultCapabilities({
      updateSkills: async () => ({ summary: '', conflicts: null, changed: [] }),
      skillsStatus: async () => ({ pending: [], linked: [], release: null, autoUpdate: false }),
      open: () => {},
      screenshot: async () => new Uint8Array(),
    }),
  )
  capabilities.register(TASKS_NAMESPACES, taskCapabilities({ today: () => TODAY }))
  const capabilityHost = createCapabilityHost({
    registry: capabilities,
    rootFor: async (remote) =>
      (await registry.list()).find((e) => e.remote === remote)?.path ?? null,
    get: (remote) => {
      const active = host.active()
      return active?.remote === remote ? active : null
    },
    core: noCoreServices,
    pluginEnabled: async () => true,
    claims: TASKS,
  })
  const openPastedHoliLink = vi.fn(async (url: string) =>
    url.includes('valid')
      ? { ok: true as const }
      : { ok: false as const, message: 'failure', detail: 'detail' },
  )
  const caller = createRouter({
    openPastedHoliLink,
    seed: overrides.seed ?? seedVault,
    plugins: {
      reconcile: overrides.reconcile ?? (async () => {}),
      invalidate: () => {},
      setDisplayed: overrides.setDisplayed ?? (() => {}),
      syncBackground: async () => {},
      failures: () => ({}),
      scanClaimsFor: TASKS,
      editorSaved: overrides.editorSaved ?? (() => {}),
    },
    capabilities: capabilityHost,
    registry,
    session,
    host,
    htmlPages: overrides.htmlPages,
    htmlPageOwner: overrides.htmlPageOwner,
    userData: join(base, 'user-data'),
    vaultRoot: join(base, 'Holi'),
    prepareClone: async () => {},
    openExternal: async () => {},
    trashItem,
    showItemInFolder,
    now: () => '2026-07-21T12:00:00Z',
    today: () => TODAY,
    opened: overrides.opened,
  }).createCaller({})
  return {
    caller,
    root,
    registry,
    host,
    session,
    base,
    userData: join(base, 'user-data'),
    trashItem,
    showItemInFolder,
    capabilities,
    openPastedHoliLink,
  }
}
