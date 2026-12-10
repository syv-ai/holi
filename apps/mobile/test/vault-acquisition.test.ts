import { execFileSync } from 'node:child_process'
import {
  mkdtempSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
  renameSync,
  existsSync,
  rmSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { createVaultAcquisition } from '../app/vault-acquisition'
import { createCancellation } from '../app/device-auth'
import { createVaultSelectionRegistry, type VaultSelection } from '../app/vault-selection-registry'

const roots: string[] = []
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})
const gitEnvironment = {
  ...Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('GIT_'))),
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_TERMINAL_PROMPT: '0',
}
const git = (root: string, ...args: string[]) =>
  execFileSync('git', ['-C', root, ...args], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim()
function fixture() {
  const base = mkdtempSync(join(tmpdir(), 'holi-acquisition-'))
  roots.push(base)
  const source = join(base, 'source')
  mkdirSync(source)
  git(source, 'init', '-b', 'main')
  git(source, 'config', 'user.name', 'Fixture')
  git(source, 'config', 'user.email', 'fixture@example.invalid')
  writeFileSync(join(source, 'note.md'), 'main bytes\n')
  git(source, 'add', '.')
  git(source, 'commit', '-m', 'main')
  git(source, 'checkout', '-b', 'release')
  writeFileSync(join(source, 'note.md'), 'release bytes\n')
  git(source, 'commit', '-am', 'release')
  const preferences = join(base, 'preferences.json')
  let preferenceFailure: 'read' | 'write' | undefined
  let transport: 'auth' | 'partial' | undefined
  let offline = false
  let credential: string | null = 'disposable'
  let gate: (() => Promise<void>) | undefined
  const rootFor = (remote: string) => join(base, remote.toLowerCase().replace('/', '-'))
  const registry = () =>
    createVaultSelectionRegistry({
      get() {
        if (preferenceFailure === 'read') throw new Error('/private/preferences token=secret')
        return existsSync(preferences) ? readFileSync(preferences, 'utf8') : undefined
      },
      set(_key, value) {
        if (preferenceFailure === 'write') throw new Error('/private/preferences token=secret')
        writeFileSync(`${preferences}.tmp`, value)
        renameSync(`${preferences}.tmp`, preferences)
      },
    })
  const coordinator = () =>
    createVaultAcquisition({
      registry: registry(),
      rootFor,
      credential: () => {
        if (offline) throw new Error('offline credential lookup')
        return credential
      },
      workingCopy: (selection) => ({
        async acquire() {
          await gate?.()
          if (offline || transport === 'auth')
            throw new Error('authentication secret /private/path')
          const stage = `${selection.root}.stage`
          if (transport === 'partial') {
            mkdirSync(stage)
            writeFileSync(join(stage, 'partial'), 'incomplete')
            throw new Error('partial secret /private/path')
          }
          execFileSync(
            'git',
            ['clone', '--branch', selection.branch, '--single-branch', source, stage],
            { stdio: 'pipe', env: gitEnvironment },
          )
          const binding = {
            remote: selection.remote,
            branch: selection.branch,
            nativeId: selection.remote + '-binding',
          }
          writeFileSync(join(stage, 'binding.json'), JSON.stringify(binding))
          renameSync(stage, selection.root)
          return binding
        },
        async reopen() {
          await gate?.()
          const binding = JSON.parse(readFileSync(join(selection.root, 'binding.json'), 'utf8'))
          if (git(selection.root, 'branch', '--show-current') !== selection.branch)
            throw new Error('wrong branch')
          return binding
        },
      }),
    })
  const one = { remote: 'owner/one', branch: 'release' }
  const two = { remote: 'owner/two', branch: 'main' }
  return {
    base,
    preferences,
    rootFor,
    registry,
    coordinator,
    one,
    two,
    failPreferences: (value?: typeof preferenceFailure) => {
      preferenceFailure = value
    },
    failTransport: (value?: typeof transport) => {
      transport = value
    },
    withoutCredential: () => {
      credential = null
    },
    goOffline: () => {
      offline = true
    },
    pause: (value?: typeof gate) => {
      gate = value
    },
  }
}

it('publishes the chosen branch then reconstructs two clones and switches offline on fresh handles', async () => {
  const f = fixture()
  await f.coordinator().acquire(f.one)
  await f.coordinator().acquire(f.two)
  expect(readFileSync(join(f.rootFor(f.one.remote), 'note.md'), 'utf8')).toBe('release bytes\n')
  expect(git(f.rootFor(f.one.remote), 'branch', '--show-current')).toBe('release')
  f.goOffline()
  expect(await f.coordinator().restore()).toEqual(f.two)
  expect(await f.coordinator().open(f.one)).toEqual(f.one)
  expect(await f.coordinator().restore()).toEqual(f.one)
  expect(f.coordinator().list()).toEqual([f.one, f.two])
})

it('preserves a published clone and old persisted selection after activation failure, then opens that binding offline', async () => {
  const f = fixture()
  await f.coordinator().acquire(f.one)
  const before = readFileSync(f.preferences)
  f.failPreferences('write')
  await expect(f.coordinator().acquire(f.two)).rejects.toThrow('Vault could not be opened')
  expect(readFileSync(f.preferences)).toEqual(before)
  const binding = readFileSync(join(f.rootFor(f.two.remote), 'binding.json'))
  f.failPreferences()
  f.goOffline()
  expect(await f.coordinator().open(f.two)).toEqual(f.two)
  expect(await f.coordinator().restore()).toEqual(f.two)
  expect(readFileSync(join(f.rootFor(f.two.remote), 'binding.json'))).toEqual(binding)
})

it.each(['remote', 'branch', 'nativeId'])(
  'refuses an actual persisted %s mismatch without activating it',
  async (field) => {
    const f = fixture()
    await f.coordinator().acquire(f.one)
    await f.coordinator().acquire(f.two)
    const before = readFileSync(f.preferences)
    const path = join(f.rootFor(f.one.remote), 'binding.json')
    const binding = JSON.parse(readFileSync(path, 'utf8'))
    binding[field] = field === 'nativeId' ? '' : 'wrong/identity'
    writeFileSync(path, JSON.stringify(binding))
    f.goOffline()
    await expect(f.coordinator().open(f.one)).rejects.toThrow('Vault could not be opened')
    expect(readFileSync(f.preferences)).toEqual(before)
    expect(await f.coordinator().restore()).toEqual(f.two)
  },
)

it.each(['read', 'write', 'corrupt'] as const)(
  'reports preference %s failure without losing clone or prior selection',
  async (failure) => {
    const f = fixture()
    await f.coordinator().acquire(f.one)
    const before = readFileSync(f.preferences)
    if (failure === 'corrupt') writeFileSync(f.preferences, '{corrupt')
    else f.failPreferences(failure)
    await expect(f.coordinator().open(f.one)).rejects.toThrow('Vault could not be opened')
    if (failure === 'write') expect(readFileSync(f.preferences)).toEqual(before)
    f.failPreferences()
    writeFileSync(f.preferences, before)
    f.goOffline()
    expect(await f.coordinator().restore()).toEqual(f.one)
  },
)

it.each(['auth', 'partial', 'missing-branch'] as const)(
  'preserves old selection and working bytes on %s acquisition refusal',
  async (failure) => {
    const f = fixture()
    await f.coordinator().acquire(f.one)
    const before = readFileSync(f.preferences)
    f.failTransport(failure === 'missing-branch' ? undefined : failure)
    await expect(
      f
        .coordinator()
        .acquire({ ...f.two, branch: failure === 'missing-branch' ? 'absent' : 'main' }),
    ).rejects.toThrow('Vault could not be opened')
    expect(readFileSync(f.preferences)).toEqual(before)
    expect(readFileSync(join(f.rootFor(f.one.remote), 'note.md'), 'utf8')).toBe('release bytes\n')
    expect(existsSync(f.rootFor(f.two.remote))).toBe(false)
    f.goOffline()
    expect(await f.coordinator().restore()).toEqual(f.one)
  },
)

it('uses one canonical remote identity even after publication before activation and case-changing requests', async () => {
  const f = fixture()
  f.failPreferences('write')
  await expect(
    f.coordinator().acquire({ remote: 'OWNER/ONE', branch: 'release' }),
  ).rejects.toThrow()
  f.failPreferences()
  f.goOffline()
  expect(await f.coordinator().open({ remote: 'Owner/One', branch: 'release' })).toEqual(f.one)
  expect(f.coordinator().list()).toEqual([f.one])
})

it('snapshots concurrent requests, serializes selection changes and recovers after failure', async () => {
  const f = fixture()
  await f.coordinator().acquire(f.one)
  await f.coordinator().acquire(f.two)
  f.goOffline()
  let release!: () => void
  let entered!: () => void
  const started = new Promise<void>((resolve) => {
    entered = resolve
  })
  const held = new Promise<void>((resolve) => {
    release = resolve
  })
  f.pause(async () => {
    entered()
    await held
  })
  const coordinator = f.coordinator()
  const first = coordinator.open(f.one)
  await started
  const bad = coordinator.open({ remote: 'missing/repo', branch: 'main' })
  const badResult = expect(bad).rejects.toThrow('Vault could not be opened')
  const request: VaultSelection = { ...f.two }
  const last = coordinator.open(request)
  const restored = coordinator.restore()
  request.remote = 'mutated/request'
  expect(f.registry().selected()).toEqual(f.two)
  release()
  expect(await first).toEqual(f.one)
  await badResult
  expect(await last).toEqual(f.two)
  expect(await restored).toEqual(f.two)
  expect(f.registry().selected()).toEqual(f.two)
})

it('rejects pre-cancelled and queued acquisitions before credential lookup or activation', async () => {
  const f = fixture()
  let credentialReads = 0
  let release!: () => void
  let entered!: () => void
  const started = new Promise<void>((resolve) => (entered = resolve))
  const held = new Promise<void>((resolve) => (release = resolve))
  const registry = f.registry()
  const coordinator = createVaultAcquisition({
    registry,
    rootFor: f.rootFor,
    credential: () => {
      credentialReads++
      return 'token'
    },
    workingCopy: (selection) => ({
      reopen: async () => ({ ...selection, nativeId: 'native' }),
      acquire: async () => {
        entered()
        await held
        return { ...selection, nativeId: 'native' }
      },
    }),
  })
  const preCancelled = createCancellation()
  preCancelled.abort()
  await expect(coordinator.acquire(f.one, { signal: preCancelled.signal })).rejects.toThrow(
    'Vault acquisition cancelled',
  )
  expect(credentialReads).toBe(0)
  const first = coordinator.acquire(f.one)
  await started
  const queued = createCancellation()
  const second = coordinator.acquire(f.two, { signal: queued.signal })
  queued.abort()
  release()
  await expect(first).resolves.toEqual(f.one)
  await expect(second).rejects.toThrow('Vault acquisition cancelled')
  expect(credentialReads).toBe(1)
  expect(registry.selected()).toEqual(f.one)
})

it('keeps a published clone usable and selection unchanged when cancellation precedes activation', async () => {
  const f = fixture()
  await f.coordinator().acquire(f.one)
  const before = readFileSync(f.preferences)
  const cancellation = createCancellation()
  const coordinator = createVaultAcquisition({
    registry: f.registry(),
    rootFor: f.rootFor,
    credential: () => 'token',
    workingCopy: (selection) => ({
      reopen: async () => ({ ...selection, nativeId: 'native' }),
      acquire: async () => {
        const stage = `${selection.root}.stage`
        mkdirSync(stage)
        writeFileSync(
          join(stage, 'binding.json'),
          JSON.stringify({ ...selection, nativeId: 'native' }),
        )
        renameSync(stage, selection.root)
        cancellation.abort()
        return { ...selection, nativeId: 'native' }
      },
    }),
  })
  await expect(coordinator.acquire(f.two, { signal: cancellation.signal })).rejects.toThrow(
    'Vault acquisition cancelled',
  )
  expect(readFileSync(f.preferences)).toEqual(before)
  expect(existsSync(join(f.rootFor(f.two.remote), 'binding.json'))).toBe(true)
})

it('sanitizes invalid inputs and underlying filesystem errors, including list failures', async () => {
  const f = fixture()
  for (const selection of [
    { remote: '../escape', branch: 'main' },
    { remote: './escape', branch: 'main' },
    { remote: 'owner/.', branch: 'main' },
    { remote: 'owner/repo', branch: '../secret' },
    { remote: 42, branch: 'main' },
  ]) {
    await expect(f.coordinator().open(selection as VaultSelection)).rejects.toThrow(
      /^Vault could not be opened$/,
    )
  }
  await expect(f.coordinator().open(f.one)).rejects.toThrow(/^Vault could not be opened$/)
  f.failPreferences('read')
  expect(() => f.coordinator().list()).toThrow(/^Vault could not be opened$/)
})

it('refuses missing credentials before publication and still restores the prior selection offline', async () => {
  const f = fixture()
  expect(await f.coordinator().restore()).toBeNull()
  await f.coordinator().acquire(f.one)
  const before = readFileSync(f.preferences)
  f.withoutCredential()
  await expect(f.coordinator().acquire(f.two)).rejects.toThrow('Vault could not be opened')
  expect(existsSync(f.rootFor(f.two.remote))).toBe(false)
  expect(readFileSync(f.preferences)).toEqual(before)
  f.goOffline()
  expect(await f.coordinator().restore()).toEqual(f.one)
})
