import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { mkdtemp, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterAll, beforeAll, test, vi } from 'vitest'
import { authorizeCommittedTree } from '../app/native-integration.ios'

// Model only Foundation's metadata collections; Git metadata itself comes from
// the real native interface. The authorizer must explicitly convert collections.
class NativeArray {
  constructor(values) {
    this.values = values
  }
  get count() {
    return this.values.length
  }
  objectAtIndex(index) {
    return this.values[index]
  }
}
class NativeDictionary {
  constructor(values) {
    this.values = values
  }
  objectForKey(key) {
    return this.values[key]
  }
}
function foundation(value) {
  if (Array.isArray(value)) return new NativeArray(value.map(foundation))
  if (value && typeof value === 'object')
    return new NativeDictionary(
      Object.fromEntries(Object.entries(value).map(([key, item]) => [key, foundation(item)])),
    )
  return value
}

// Opt-in real Foundation/libgit2 contract loop. Use the same pinned, patched
// archive/headers as the app, compiled for the host (not the Simulator ABI).
const archive = process.env.HOLI_NATIVE_CONTRACT_LIBGIT2
const headers = process.env.HOLI_NATIVE_CONTRACT_HEADERS
const enabled = process.platform === 'darwin' && archive && headers
const mobile = fileURLToPath(new URL('..', import.meta.url))
let base, binary
const env = {
  ...Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('GIT_'))),
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_TERMINAL_PROMPT: '0',
}
const gitInput = (root, input, ...args) =>
  execFileSync(
    'git',
    ['-C', root, '-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', ...args],
    { env, input, encoding: 'utf8' },
  ).trim()
const git = (root, ...args) => gitInput(root, undefined, ...args)
const invoke = (root, action, expectedExit = 0) => {
  const result = spawnSync(binary, [root, action], { env, encoding: 'utf8', timeout: 15000 })
  assert.equal(result.status, expectedExit, `${result.stdout}\n${result.stderr}`)
  return expectedExit === 0 ? JSON.parse(result.stdout) : undefined
}
async function fixture(name, structural = false) {
  const root = join(base, name)
  await mkdir(root)
  git(root, 'init', '-q', '-b', 'main')
  git(root, 'remote', 'add', 'origin', 'https://127.0.0.1:1/fixture/vault.git')
  git(root, 'config', 'remote.origin.fetch', '+refs/heads/main:refs/remotes/origin/main')
  if (structural) await mkdir(join(root, 'nested/structural'), { recursive: true })
  await writeFile(join(root, structural ? 'nested/structural/old.md' : 'note.md'), 'old\n')
  git(root, 'add', '.')
  git(root, 'commit', '-qm', 'old')
  const old = git(root, 'rev-parse', 'HEAD')
  if (structural) await rm(join(root, 'nested'), { recursive: true })
  await writeFile(join(root, structural ? 'nested' : 'note.md'), 'new\n')
  git(root, 'add', '--all')
  git(root, 'commit', '-qm', 'new')
  const tip = git(root, 'rev-parse', 'HEAD')
  git(root, 'update-ref', 'refs/remotes/origin/main', tip)
  git(root, 'reset', '--hard', old)
  return { root, old, tip }
}
// Git plumbing builds trees without checking unsafe aliases/protected paths out
// onto the host filesystem. Each paths array is one full committed snapshot.
function commitTree(root, paths, mode = '100644') {
  const object =
    mode === '160000'
      ? git(root, 'rev-parse', 'HEAD')
      : gitInput(root, 'fixture\n', 'hash-object', '-w', '--stdin')
  const kind = mode === '160000' ? 'commit' : 'blob'
  function writeTree(names) {
    const children = new Map()
    for (const name of names) {
      const [first, ...rest] = name.split('/')
      if (!children.has(first)) children.set(first, [])
      if (rest.length) children.get(first).push(rest.join('/'))
    }
    const records = [...children].map(([name, nested]) =>
      nested.length
        ? `040000 tree ${writeTree(nested)}\t${name}\0`
        : `${mode} ${kind} ${object}\t${name}\0`,
    )
    return gitInput(root, records.join(''), 'mktree', '-z')
  }
  const tree = writeTree(paths)
  const commit = gitInput(root, 'snapshot\n', 'commit-tree', tree, '-p', 'HEAD')
  git(root, 'update-ref', 'refs/heads/main', commit)
  return commit
}
async function publicationFixture(name) {
  const { root, tip } = await fixture(name)
  git(root, 'reset', '--hard', tip)
  return root
}
async function manifestPath(root) {
  const directory = join(root, '.git/holi-integration')
  const names = (await readdir(directory)).filter((name) => name.startsWith('txn-'))
  assert.equal(names.length, 1)
  return join(directory, names[0], 'manifest.json')
}

beforeAll(async () => {
  if (!enabled) return
  vi.stubGlobal('NSArray', NativeArray)
  vi.stubGlobal('NSDictionary', NativeDictionary)
  vi.stubGlobal('NSString', class {})
  // macOS Foundation abbreviates existing /private/var temporary paths. A real
  // /Users/Shared directory satisfies the coordinator's canonical no-follow root.
  base = await mkdtemp('/Users/Shared/holi-native-contract-')
  binary = join(base, 'contract')
  const native = join(mobile, 'App_Resources/iOS/src')
  const sources = [
    'HoliNativeGit',
    'HoliManagedIdentity',
    'HoliGitSnapshot',
    'HoliGitTree',
    'HoliGitIntegration',
    'HoliGitIntegrationJournal',
    'HoliGitIntegrationFiles',
  ].map((name) => join(native, `${name}.m`))
  execFileSync('xcrun', [
    'clang',
    '-g',
    '-fobjc-arc',
    '-fblocks',
    '-Wno-deprecated-declarations',
    `-I${native}`,
    `-I${resolve(headers)}`,
    join(mobile, 'test/native-integration-contract.m'),
    ...sources,
    resolve(archive),
    '-framework',
    'Foundation',
    '-framework',
    'Security',
    '-framework',
    'SystemConfiguration',
    '-liconv',
    '-lz',
    '-o',
    binary,
  ])
}, 30000)
afterAll(async () => {
  vi.unstubAllGlobals()
  if (base) await rm(base, { recursive: true, force: true })
})

test.skipIf(!enabled)(
  'authorizes structural changes across real unpublished trees and an empty range',
  async () => {
    const root = await publicationFixture('publication-structural')
    const empty = invoke(root, 'committed-history')
    assert.equal(empty.error, null)
    assert.doesNotThrow(() => authorizeCommittedTree(foundation(empty.result)))
    commitTree(root, ['nested/structural', 'Notes/one.md'])
    commitTree(root, ['nested/structural/leaf', 'notes/two.md'])
    const tip = commitTree(root, ['nested', 'notes/three.md'])
    const history = invoke(root, 'committed-history')
    assert.equal(history.error, null)
    assert.doesNotThrow(() => authorizeCommittedTree(foundation(history.result)))
    const head = invoke(root, 'committed-head')
    assert.equal(head.error, null)
    assert.doesNotThrow(() => authorizeCommittedTree(foundation(head.result)))
    assert.equal(git(root, 'rev-parse', 'HEAD'), tip)
  },
)

test.skipIf(!enabled)(
  'refuses aliases and protected content in a historical tree even with a safe head',
  async () => {
    const unsafeTrees = [
      { paths: ['Folder/a.md', 'folder/b.md'] },
      { paths: ['café.md', 'cafe\u0301.md'] },
      { paths: ['.env'] },
      { paths: ['private.local.md'] },
      { paths: ['node_modules/dependency.js'] },
      { paths: ['link.md'], mode: '120000' },
      { paths: ['module'], mode: '160000' },
    ]
    for (const [index, { paths, mode }] of unsafeTrees.entries()) {
      const root = await publicationFixture(`publication-unsafe-${index}`)
      commitTree(root, paths, mode)
      const tip = commitTree(root, ['safe.md'])
      const head = invoke(root, 'committed-head')
      assert.equal(head.error, null)
      assert.doesNotThrow(() => authorizeCommittedTree(foundation(head.result)))
      const history = invoke(root, 'committed-history')
      assert.equal(history.error, null)
      assert.throws(
        () => authorizeCommittedTree(foundation(history.result)),
        (error) => error.refusal?.code === 'protected-content',
      )
      assert.equal(git(root, 'rev-parse', 'HEAD'), tip)
    }
  },
)

test.skipIf(!enabled)(
  'refuses a history whose aggregate metadata exceeds the publication budget',
  async () => {
    const root = await publicationFixture('publication-budget')
    const paths = Array.from({ length: 17000 }, (_, index) => `note-${index}.md`)
    commitTree(root, paths)
    const tip = commitTree(root, paths)
    const history = invoke(root, 'committed-history')
    assert.equal(history.result, null)
    assert.notEqual(history.error, null)
    assert.equal(git(root, 'rev-parse', 'HEAD'), tip)
  },
)

test.skipIf(!enabled)('real coordinator integrates and reports no pending recovery', async () => {
  const { root, tip } = await fixture('complete')
  const result = invoke(root, 'integrate')
  assert.equal(result.error, null)
  assert.equal(result.result.outcome, 'fast-forward')
  assert.equal(git(root, 'rev-parse', 'HEAD'), tip)
  assert.equal(await readFile(join(root, 'note.md'), 'utf8'), 'new\n')
  assert.deepEqual(invoke(root, 'pending'), { error: null, result: false })
})

test.skipIf(!enabled)(
  'structural refusal preserves protected sibling and readable checkout',
  async () => {
    const { root, old } = await fixture('obstruction', true)
    const protectedFile = join(root, 'nested/.env')
    await writeFile(protectedFile, 'protected fixture\n', { mode: 0o000 })
    const result = invoke(root, 'integrate')
    assert.equal(result.result, null)
    assert.notEqual(result.error, null)
    assert.equal(git(root, 'rev-parse', 'HEAD'), old)
    assert.equal(await readFile(join(root, 'nested/structural/old.md'), 'utf8'), 'old\n')
    assert.deepEqual(invoke(root, 'pending'), { error: null, result: false })
  },
)

test.skipIf(!enabled)(
  'cold recovery replays staged decimal identities without exceptions',
  async () => {
    const { root, tip } = await fixture('recovery')
    invoke(root, 'interrupt', 86)
    assert.deepEqual(invoke(root, 'pending'), { error: null, result: true })
    assert.deepEqual(invoke(root, 'recover'), { error: null, result: true })
    assert.equal(git(root, 'rev-parse', 'HEAD'), tip)
    assert.deepEqual(invoke(root, 'pending'), { error: null, result: false })
  },
)

test.skipIf(!enabled)(
  'read-only probe refuses malformed unsigned witnesses without mutation',
  async () => {
    const { root, old } = await fixture('malformed')
    invoke(root, 'interrupt', 86)
    const path = await manifestPath(root)
    const original = JSON.parse(await readFile(path, 'utf8'))
    const variants = [
      ['rootIno', '18446744073709551616'],
      ['rootDev', '00'],
      ['gitIno', '+1'],
      ['gitDev', '1suffix'],
      ['rootIno', '-1'],
      ['rootIno', ' 1'],
      ['rootIno', '１'],
      ['rootIno', true],
      ['rootIno', '9007199254740993'],
    ].map(([key, value]) => ({ ...original, [key]: value }))
    for (const size of [true, -1, 0.5, 16777217, '1']) {
      variants.push({
        ...original,
        artifacts: original.artifacts.map((record, i) => (i === 0 ? { ...record, size } : record)),
      })
    }
    for (const manifest of variants) {
      await writeFile(path, JSON.stringify(manifest))
      const before = await readFile(path)
      const result = invoke(root, 'pending')
      assert.equal(result.result, false)
      assert.equal(result.error?.recoveryNeeded, true)
      assert.deepEqual(await readFile(path), before)
      assert.equal(git(root, 'rev-parse', 'HEAD'), old)
      assert.equal(await readFile(join(root, 'note.md'), 'utf8'), 'old\n')
    }
    await writeFile(path, JSON.stringify(original))
    assert.deepEqual(invoke(root, 'pending'), { error: null, result: true })
  },
)
