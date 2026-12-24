import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { PluginManifest } from '@holi/shared'
import { createVaultPreCommit } from '../src/main/vault/hooks/pre-commit'
import { VaultRegistry } from '../src/main/vault/registry'
import { createAppGrants } from '../src/plugins/apps/main/grants'
import { schedulesStore } from '../src/plugins/automations/main/store'
import { createCommunityAgentDelegation } from '../src/plugins/community/main/agent-delegation'
import { createConsentStore } from '../src/plugins/community/main/consent'
import { createInstallStore } from '../src/plugins/community/main/store'
import { createVaultAccounts } from '../src/plugins/google/main/vault-accounts'
import { holisStore } from '../src/plugins/holis/main/store'

const REMOTE = 'o/r'
const COMMIT = 'c'.repeat(40)
const manifest: PluginManifest = {
  id: 'notes',
  name: 'Notes',
  version: '0.1.0',
  opens: [],
  bin: { note: 'note' },
}

let dir: string
let userData: string
let vault: string

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'holi-machine-files-'))
  userData = join(dir, 'data')
  vault = join(dir, 'vault')
  await mkdir(userData, { recursive: true })
  await mkdir(join(vault, 'Mail.app'), { recursive: true })
  await writeFile(join(vault, 'Mail.app', 'index.html'), '')
  await writeFile(join(vault, 'Mail.app', 'app.yaml'), 'dangerously-allow: [mail]\n')
  await writeFile(
    join(vault, '.pre-commit-config.yaml'),
    'repos:\n  - repo: local\n    hooks:\n      - id: tidy\n        name: Tidy\n        entry: ./tidy.sh\n        language: system\n',
  )
  vi.spyOn(console, 'warn').mockImplementation(() => {})
})

afterEach(async () => {
  vi.restoreAllMocks()
  await rm(dir, { recursive: true, force: true })
})

interface MachineFile {
  file: string
  open(): { write(): Promise<unknown>; holds(): Promise<boolean> }
}

const files: MachineFile[] = [
  {
    file: 'vaults.json',
    open: () => {
      const registry = new VaultRegistry(join(userData, 'vaults.json'))
      return {
        write: () =>
          registry.add({
            remote: REMOTE,
            path: vault,
            name: 'r',
            lastOpenedAt: '2026-12-24T00:00:00Z',
          }),
        holds: async () => (await registry.list()).some((entry) => entry.remote === REMOTE),
      }
    },
  },
  {
    file: 'plugins/installed.json',
    open: () => {
      const store = createInstallStore(userData)
      return {
        write: () =>
          store.put({ id: 'notes', source: { kind: 'dev', folder: dir }, manifest, setup: 'ok' }),
        holds: async () => (await store.get('notes')) !== null,
      }
    },
  },
  {
    file: 'plugin-consent.json',
    open: () => {
      const store = createConsentStore(join(userData, 'plugin-consent.json'))
      return {
        write: () => store.grant('notes', COMMIT),
        holds: () => store.has('notes', COMMIT),
      }
    },
  },
  {
    file: 'plugin-agent-consent.json',
    open: () => {
      const delegation = createCommunityAgentDelegation({
        userData,
        root: vault,
        remote: REMOTE,
        snapshot: async () => ({ source: {}, manifest: {}, pin: {}, allow: ['Read'] }),
        provider: async () => 'claude',
        launch: async () => ({ ok: true, sessionId: 'session' }),
        stop: async () => ({ ok: true }),
        privateRoute: () => ({ url: 'http://local', token: 'token', dispose() {} }),
      })
      return {
        write: async () => delegation.grant('notes', (await delegation.approval('notes')).token),
        holds: async () => (await delegation.approval('notes')).approved,
      }
    },
  },
  {
    file: 'app-grants.json',
    open: () => {
      const grants = createAppGrants(join(userData, 'app-grants.json'))
      return {
        write: async () => grants.grant(REMOTE, vault, 'Mail.app', ['mail'], await codeHash()),
        holds: async () =>
          (await grants.status(REMOTE, vault, 'Mail.app')).affordances.some((a) => a.granted),
      }
    },
  },
  {
    file: 'pre-commit-allowed.json',
    open: () => {
      const hooks = createVaultPreCommit({
        file: join(userData, 'pre-commit-allowed.json'),
        env: { HOME: dir, PATH: '' },
      })
      return {
        write: async () => hooks.allow(REMOTE, vault, (await hooks.status(REMOTE, vault)).hash!),
        holds: async () => (await hooks.status(REMOTE, vault)).allowed === 'yes',
      }
    },
  },
  {
    file: 'google-vault-accounts.json',
    open: () => {
      const accounts = createVaultAccounts(join(userData, 'google-vault-accounts.json'))
      return {
        write: () => accounts.link(REMOTE, 'sub'),
        holds: async () => (await accounts.subFor(REMOTE)) === 'sub',
      }
    },
  },
  {
    file: 'google-vault-accounts.expired.json',
    open: () => {
      const accounts = createVaultAccounts(join(userData, 'google-vault-accounts.json'))
      return {
        write: async () => {
          await accounts.link(REMOTE, 'sub')
          await accounts.expireAccount('sub')
        },
        holds: () => accounts.needsReconnect(REMOTE),
      }
    },
  },
  {
    file: 'holis.json',
    open: () => {
      const store = holisStore(userData, () => {})
      return {
        write: () => store.update((all) => ({ ...all, [REMOTE]: { ada: { runs: [] } } })),
        holds: async () => (await store.read())[REMOTE]?.ada !== undefined,
      }
    },
  },
  {
    file: 'schedules.json',
    open: () => {
      const store = schedulesStore(userData, () => {})
      return {
        write: () => store.update((all) => ({ ...all, [REMOTE]: { 'a.md': { runs: [] } } })),
        holds: async () => (await store.read())[REMOTE]?.['a.md'] !== undefined,
      }
    },
  },
]

const codeHash = async () =>
  (await createAppGrants(join(dir, 'other-grants.json')).status(REMOTE, vault, 'Mail.app')).codeHash

describe.each(files)('$file', ({ file, open }) => {
  const path = () => join(userData, file)
  const setAside = async () =>
    (await readdir(dirname(path()))).filter((name) =>
      name.startsWith(`${basename(file)}.unreadable-`),
    )

  it('is read back as it was written after a restart', async () => {
    await open().write()
    const text = await readFile(path(), 'utf8')

    expect(await open().holds()).toBe(true)

    expect(await setAside()).toEqual([])
    expect(await readFile(path(), 'utf8')).toBe(text)
  })

  it('is kept when it is damaged and something is saved over it', async () => {
    await open().write()
    const damaged = (await readFile(path(), 'utf8')).trimEnd().slice(0, -1)
    await writeFile(path(), damaged)

    expect(await open().holds()).toBe(false)
    await open().write()

    expect(await open().holds()).toBe(true)
    const [aside, ...more] = await setAside()
    expect(more).toEqual([])
    expect(await readFile(join(dirname(path()), aside!), 'utf8')).toBe(damaged)
  })

  it('is not written over when a newer Holi wrote it', async () => {
    await open().write()
    const newer = JSON.stringify({
      version: 2,
      entries: JSON.parse(await readFile(path(), 'utf8')),
    })
    await writeFile(path(), newer)

    await expect(open().write()).rejects.toThrow()

    expect(await readFile(path(), 'utf8')).toBe(newer)
    expect(await setAside()).toEqual([])
  })
})
