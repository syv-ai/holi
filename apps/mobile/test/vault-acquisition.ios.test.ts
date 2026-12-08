import {
  mkdtempSync,
  mkdirSync,
  lstatSync,
  realpathSync,
  readdirSync,
  rmSync,
  existsSync,
  symlinkSync,
  writeFileSync,
  readFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { createVaultSelectionRegistry } from '../app/vault-selection-registry'

const sandbox = vi.hoisted(() => ({ documents: '', denyCredentialConstruction: false }))
vi.mock('@nativescript/core', async () => ({
  knownFolders: { documents: () => ({ path: sandbox.documents }) },
  path: await import('node:path'),
}))
vi.mock('../app/native-posix.ios', async () => {
  const fs = await import('node:fs')
  return {
    nativeIO: {
      canonical: fs.realpathSync,
      names: fs.readdirSync,
      kind: (path: string) => {
        try {
          const info = fs.lstatSync(path)
          return info.isSymbolicLink() ? 'symlink' : info.isDirectory() ? 'directory' : 'file'
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
          throw error
        }
      },
      mkdir: fs.mkdirSync,
    },
  }
})
vi.mock('../app/native-credentials.ios', () => ({
  createNativeCredentialStore: () => {
    if (sandbox.denyCredentialConstruction) throw new Error('Keychain construction while offline')
    return {
      read: () => {
        throw new Error('Keychain read while offline')
      },
      write: () => undefined,
      remove: () => undefined,
    }
  },
}))
vi.mock('../app/vault-selection-settings.ios', () => ({
  createNativeVaultSelectionRegistry: () => {
    throw new Error('unexpected settings')
  },
}))
vi.mock('../app/managed-working-copy.ios', () => ({
  createManagedWorkingCopyIOS: () => {
    throw new Error('unexpected native Git')
  },
}))
import { createNativeVaultAcquisition } from '../app/vault-acquisition.ios'

const roots: string[] = []
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})
function fixture() {
  sandbox.denyCredentialConstruction = false
  sandbox.documents = realpathSync(mkdtempSync(join(tmpdir(), 'holi-composition-')))
  roots.push(sandbox.documents)
  const registry = createVaultSelectionRegistry({ get: () => undefined, set: () => undefined })
  const workingCopy = ((selection: { root: string; remote: string; branch: string }) => ({
    acquire: async () => {
      if (existsSync(selection.root)) throw new Error('acquisition leaf must be absent')
      mkdirSync(selection.root)
      writeFileSync(
        join(selection.root, 'binding.json'),
        JSON.stringify({ ...selection, nativeId: 'published' }),
      )
      return { ...selection, nativeId: 'published' }
    },
    reopen: async () => {
      if (!existsSync(selection.root)) throw new Error('missing checkout')
      const binding = JSON.parse(readFileSync(join(selection.root, 'binding.json'), 'utf8'))
      if (binding.remote !== selection.remote || binding.branch !== selection.branch)
        throw new Error('identity mismatch')
      return binding
    },
  })) as unknown as NonNullable<Parameters<typeof createNativeVaultAcquisition>[0]>['workingCopy']
  return { registry, workingCopy }
}

it('leaves the native publication leaf absent and resolves both owner and repository case on a fresh handle', async () => {
  const deps = fixture()
  const first = createNativeVaultAcquisition({ ...deps, credential: () => 'disposable' })
  await expect(first.acquire({ remote: 'Owner/Repo', branch: 'main' })).resolves.toEqual({
    remote: 'owner/repo',
    branch: 'main',
  })
  const offline = createNativeVaultAcquisition(deps)
  await expect(offline.open({ remote: 'OWNER/REPO', branch: 'main' })).resolves.toEqual({
    remote: 'owner/repo',
    branch: 'main',
  })
  expect(readdirSync(join(sandbox.documents, 'vaults'))).toEqual(['owner'])
  expect(lstatSync(join(sandbox.documents, 'vaults/owner/repo')).isDirectory()).toBe(true)
})

it('missing offline opens never create sandbox directories or consult Keychain', async () => {
  const deps = fixture()
  const acquisition = createNativeVaultAcquisition(deps)
  await expect(acquisition.open({ remote: 'missing/repo', branch: 'main' })).rejects.toThrow()
  expect(readdirSync(sandbox.documents)).toEqual([])
})

it.each(['symlink', 'file', 'case-alias'])('refuses unsafe owner mapping: %s', async (kind) => {
  const deps = fixture()
  mkdirSync(join(sandbox.documents, 'vaults'))
  const owner = join(sandbox.documents, 'vaults/owner')
  if (kind === 'symlink') symlinkSync(sandbox.documents, owner)
  if (kind === 'file') writeFileSync(owner, 'not a directory')
  if (kind === 'case-alias') {
    rmSync(join(sandbox.documents, 'vaults'), { recursive: true })
    mkdirSync(join(sandbox.documents, 'VAULTS'))
  }
  await expect(
    createNativeVaultAcquisition({ ...deps, credential: () => 'token' }).acquire({
      remote: 'owner/repo',
      branch: 'main',
    }),
  ).rejects.toThrow()
  expect(existsSync(join(sandbox.documents, 'repo'))).toBe(false)
})

it('uses the single existing owner and repository spelling without creating case aliases', async () => {
  const deps = fixture()
  mkdirSync(join(sandbox.documents, 'vaults/Owner/Repo'), { recursive: true })
  writeFileSync(
    join(sandbox.documents, 'vaults/Owner/Repo/binding.json'),
    JSON.stringify({ remote: 'owner/repo', branch: 'main', nativeId: 'existing' }),
  )
  await expect(
    createNativeVaultAcquisition(deps).open({ remote: 'OWNER/REPO', branch: 'main' }),
  ).resolves.toEqual({ remote: 'owner/repo', branch: 'main' })
  expect(readdirSync(join(sandbox.documents, 'vaults'))).toEqual(['Owner'])
  expect(readdirSync(join(sandbox.documents, 'vaults/Owner'))).toEqual(['Repo'])
})

it.each(['symlink', 'file'])('refuses an unsafe checkout leaf: %s', async (kind) => {
  const deps = fixture()
  mkdirSync(join(sandbox.documents, 'vaults/owner'), { recursive: true })
  const leaf = join(sandbox.documents, 'vaults/owner/repo')
  if (kind === 'symlink') symlinkSync(sandbox.documents, leaf)
  else writeFileSync(leaf, 'not a checkout')
  await expect(
    createNativeVaultAcquisition(deps).open({ remote: 'owner/repo', branch: 'main' }),
  ).rejects.toThrow()
  expect(readdirSync(sandbox.documents)).toEqual(['vaults'])
})

it('constructs offline handles without constructing a Keychain adapter', async () => {
  const deps = fixture()
  sandbox.denyCredentialConstruction = true
  const acquisition = createNativeVaultAcquisition(deps)
  await expect(acquisition.restore()).resolves.toBeNull()
})
