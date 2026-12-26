import assert from 'node:assert/strict'
import { execFileSync, spawn, spawnSync } from 'node:child_process'
import {
  chmod,
  cp,
  link,
  lstat,
  mkdtemp,
  mkdir,
  readFile,
  readdir,
  readlink,
  realpath,
  rename,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises'
import { basename, dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterAll, beforeAll, test, vi } from 'vitest'
import { authorizeCommittedTree } from '../app/native-integration.ios'
import { createManagedWorkingCopy, createWorkingCopy } from '../app/working-copy'
import { mobileGitPathPolicy } from '@holi/shared/mobile-path-safety'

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

const archive = process.env.HOLI_NATIVE_CONTRACT_LIBGIT2
const headers = process.env.HOLI_NATIVE_CONTRACT_HEADERS
const enabled = process.platform === 'darwin' && archive && headers
const mobile = fileURLToPath(new URL('..', import.meta.url))
let base, binary, readObserver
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
const invoke = (root, action, expectedExit = 0, observer) => {
  const args = [root, action, ...(observer ? [JSON.stringify(observer)] : [])]
  const result = spawnSync(binary, args, {
    env: { ...env, DYLD_INSERT_LIBRARIES: readObserver },
    encoding: 'utf8',
    timeout: 15000,
  })
  assert.equal(result.status, expectedExit, `${result.stdout}\n${result.stderr}`)
  const lines = result.stdout.trim().split('\n').filter(Boolean)
  return lines.length ? JSON.parse(lines.at(-1)) : undefined
}
const interrupt = (root, action, checkpoint) =>
  invoke(root, action, 86, { mode: 'interrupt', occurrence: 1, ...checkpoint })

function workingCopy(root, protectedPath) {
  const request = (action, options = {}) => {
    const response = invoke(root, action, 0, {
      ...options,
      ...(protectedPath ? { protectedPath } : {}),
    })
    if (protectedPath) assert.equal(response.protectedReads, 0)
    if (response.error)
      throw Object.assign(new Error(response.error.underlying || response.error.message), {
        refusal: response.error,
      })
    return response.result
  }
  const native = {
    canonicalRoot: async () => request('canonical'),
    identity: async () => {
      const binding = request('identity')
      return { remotes: [binding.remote], branch: binding.branch, attached: true }
    },
    binding: async () => {
      const { remote, branch, nativeId } = request('binding')
      return { remote, branch, nativeId }
    },
    reopen: async () => request('identity'),
    recoveryPending: async () => request('pending'),
    candidates: async () => request('candidates'),
    authorize: async (_root, path) => request('authorize', { path }),
    status: async (_root, paths) => request('status', { paths }),
    mergeStatus: async () => request('merge-status').merge,
    inspectMerge: async () => request('merge-status').merge,
    readMergeSide: async (_root, identity, mergeId, path, side) =>
      request('merge-read-side', { identity, mergeId, path, side }),
    captureMergeResult: async (_root, identity, mergeId) =>
      request('merge-capture-result', { identity, mergeId }),
    acknowledgeMerge: async (_root, identity, mergeId, resultEntries) =>
      request('acknowledge', { identity, mergeId, resultEntries }),
    completeMerge: async (_root, identity, mergeId, acknowledgmentId, metadata) =>
      request('complete', { identity, mergeId, acknowledgmentId, metadata }),
    abortMerge: async (_root, identity, mergeId) => {
      request('abort', { identity, mergeId })
    },
  }
  const vault = { root, remote: 'fixture/vault', branch: 'main' }
  return {
    ...createManagedWorkingCopy(native, vault, 'offline-unused-token'),
    ...createWorkingCopy(native, vault),
  }
}

async function hold(root, action, checkpoint) {
  const child = spawn(
    binary,
    [root, action, JSON.stringify({ mode: 'hold', occurrence: 1, ...checkpoint })],
    { env: { ...env, DYLD_INSERT_LIBRARIES: readObserver }, stdio: ['ignore', 'pipe', 'pipe'] },
  )
  let stdout = '',
    stderr = ''
  const exited = new Promise((resolve, reject) => {
    child.once('error', reject)
    child.once('exit', (code, signal) => resolve({ code, signal }))
  })
  const closed = new Promise((resolve) => child.once('close', resolve))
  child.stderr.on('data', (bytes) => (stderr += bytes))
  try {
    const event = await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`checkpoint not reached: ${stderr}`)), 1500)
      child.stdout.on('data', (bytes) => {
        stdout += bytes
        if (stdout.includes('\n')) {
          clearTimeout(timer)
          try {
            const event = JSON.parse(stdout.split('\n')[0])
            assert.equal(event.phase, checkpoint.phase, stdout)
            resolve(event)
          } catch (error) {
            reject(error)
          }
        }
      })
      exited.then((status) => {
        clearTimeout(timer)
        reject(new Error(`owner exited before hold: ${JSON.stringify(status)} ${stdout} ${stderr}`))
      }, reject)
    })
    return {
      event,
      async resume() {
        child.kill('SIGUSR1')
        await closed
        assert.deepEqual(await exited, { code: 0, signal: null }, stderr)
        return JSON.parse(stdout.trim().split('\n').at(-1))
      },
      async stop(signal = 'SIGKILL') {
        child.kill(signal)
        return exited
      },
    }
  } catch (error) {
    child.kill('SIGKILL')
    await exited
    throw error
  }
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

function incoming(root, parent, text) {
  const blob = gitInput(root, text, 'hash-object', '-w', '--stdin')
  const tree = gitInput(root, `100644 blob ${blob}\tnote.md\0`, 'mktree', '-z')
  const tip = gitInput(root, 'incoming\n', 'commit-tree', tree, '-p', parent)
  git(root, 'update-ref', 'refs/remotes/origin/main', tip)
  return tip
}
const proofPath = (root) => join(root, '.git/holi-integration-reclaim.json')
async function absent(path) {
  await assert.rejects(lstat(path), { code: 'ENOENT' })
}
async function reclaimed(root) {
  const entries = await readdir(join(root, '.git/holi-integration'))
  assert.deepEqual(entries, [], 'completed transaction storage must not accumulate')
  await absent(proofPath(root))
  assert.deepEqual(invoke(root, 'pending'), { error: null, result: false })
}
async function checkout(root, tip, text) {
  assert.equal(git(root, 'rev-parse', 'HEAD'), tip)
  assert.equal(git(root, 'write-tree'), git(root, 'rev-parse', `${tip}^{tree}`))
  assert.equal(git(root, 'status', '--porcelain=v1'), '')
  assert.equal(await readFile(join(root, 'note.md'), 'utf8'), text)
}
async function nextIntegration(root, parent, text = 'next native integration\n') {
  const tip = incoming(root, parent, text)
  const result = invoke(root, 'integrate')
  assert.equal(result.error, null)
  assert.equal(result.result.outcome, 'fast-forward')
  await checkout(root, tip, text)
  await reclaimed(root)
  return tip
}
async function namespace(path, omit = []) {
  let stat
  try {
    stat = await lstat(path)
  } catch (error) {
    if (error.code === 'ENOENT') return null
    throw error
  }
  const identity = { dev: stat.dev, ino: stat.ino, mode: stat.mode, nlink: stat.nlink }
  if (stat.isSymbolicLink()) return { ...identity, target: await readlink(path) }
  if (stat.isDirectory()) {
    const names = (await readdir(path)).filter((name) => !omit.includes(name)).sort()
    return {
      ...identity,
      entries: Object.fromEntries(
        await Promise.all(names.map(async (name) => [name, await namespace(join(path, name))])),
      ),
    }
  }
  try {
    return { ...identity, bytes: await readFile(path) }
  } catch (error) {
    if (error.code === 'EACCES') return { ...identity, unreadable: true }
    throw error
  }
}
async function evidence(root) {
  return namespace(join(root, '.git'))
}
async function userState(root) {
  return {
    head: git(root, 'rev-parse', 'HEAD'),
    refs: git(root, 'show-ref'),
    index: await readFile(join(root, '.git/index')),
    working: await namespace(await realpath(root), ['.git']),
  }
}
async function integrationFixture(name) {
  const root = join(base, name)
  await mkdir(join(root, 'assets'), { recursive: true })
  await mkdir(join(root, 'flip-dir/deep'), { recursive: true })
  await mkdir(join(root, 'flip-file/deep'), { recursive: true })
  const oldFiles = [
    ['assets/binary.bin', Buffer.from([0, 1, 2, 255])],
    ['main.md', Buffer.from('old main\n')],
    ['flip-dir/deep/old.md', Buffer.from('old nested\n')],
    ['flip-file/deep/new.md', Buffer.from('old file ancestor\n')],
    ['selected.md', Buffer.from('old selected\n')],
    ['run.sh', Buffer.from('#!/bin/sh\necho old\n')],
  ]
  for (const [path, bytes] of oldFiles) await writeFile(join(root, path), bytes)
  await chmod(join(root, 'run.sh'), 0o755)
  git(root, 'init', '-q', '-b', 'main')
  git(root, 'remote', 'add', 'origin', 'https://127.0.0.1:1/fixture/vault.git')
  git(root, 'config', 'remote.origin.fetch', '+refs/heads/main:refs/remotes/origin/main')
  git(root, 'add', '.')
  git(root, 'commit', '-qm', 'old integration tree')
  const old = git(root, 'rev-parse', 'HEAD')

  await rm(join(root, 'main.md'))
  await rm(join(root, 'flip-dir'), { recursive: true })
  await rm(join(root, 'flip-file'), { recursive: true })
  await mkdir(join(root, 'flip-file/deep'), { recursive: true })
  await writeFile(join(root, 'assets/binary.bin'), Buffer.from([9, 8, 7, 0]))
  await writeFile(join(root, 'flip-dir'), 'nested directory became file\n')
  await writeFile(join(root, 'flip-file/deep/new.md'), 'ancestor became nested file\n')
  await writeFile(join(root, 'selected.md'), 'new selected\n')
  await writeFile(join(root, 'run.sh'), '#!/bin/sh\necho new\n')
  await chmod(join(root, 'run.sh'), 0o755)
  git(root, 'add', '--all')
  git(root, 'commit', '-qm', 'new integration tree')
  const tip = git(root, 'rev-parse', 'HEAD')
  git(root, 'update-ref', 'refs/remotes/origin/main', tip)
  git(root, 'reset', '--hard', old)
  return { root, old, tip }
}
async function probeUnchanged(root, pending) {
  const before = await evidence(root)
  const working = await namespace(root, ['.git'])
  for (let i = 0; i < 2; i++) {
    assert.deepEqual(invoke(root, 'pending'), { error: null, result: pending })
    assert.deepEqual(await evidence(root), before)
    assert.deepEqual(await namespace(root, ['.git']), working)
  }
}

beforeAll(async () => {
  if (process.env.HOLI_NATIVE_CONTRACT_REQUIRED === '1') {
    assert.equal(process.platform, 'darwin', 'native host contract requires macOS')
    assert.ok(archive && headers, 'native host libgit2 archive and headers are required')
  }
  if (!enabled) return
  vi.stubGlobal('NSArray', NativeArray)
  vi.stubGlobal('NSDictionary', NativeDictionary)
  vi.stubGlobal('NSString', class {})
  base = await mkdtemp('/Users/Shared/holi-native-contract-')
  binary = join(base, 'contract')
  readObserver = join(base, 'read-observer.dylib')
  execFileSync('xcrun', [
    'clang',
    '-dynamiclib',
    '-Wall',
    '-Wextra',
    '-Werror',
    join(mobile, 'test/native-read-observer.c'),
    '-o',
    readObserver,
  ])
  const native = join(mobile, 'App_Resources/iOS/src')
  const sources = [
    'HoliNativeGit',
    'HoliManagedIdentity',
    'HoliGitSnapshot',
    'HoliGitTree',
    'HoliGitCommit',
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

test.skipIf(!enabled).each([
  { id: 'case-aliases', paths: ['Folder/a.md', 'folder/b.md'] },
  { id: 'unicode-aliases', paths: ['café.md', 'cafe\u0301.md'] },
  { id: 'secret', paths: ['.env'] },
  { id: 'local', paths: ['private.local.md'] },
  { id: 'ignored', paths: ['node_modules/dependency.js'] },
  { id: 'symlink', paths: ['link.md'], mode: '120000' },
  { id: 'gitlink', paths: ['module'], mode: '160000' },
])('refuses $id in a historical tree even with a safe head', async ({ id, paths, mode }) => {
  const root = await publicationFixture(`publication-unsafe-${id}`)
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
})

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

function treeCommit(root, parent, files, message) {
  const records = Object.entries(files).map(([path, value]) => {
    const bytes = Buffer.isBuffer(value.bytes) ? value.bytes : Buffer.from(value.bytes)
    const blob = gitInput(root, bytes, 'hash-object', '-w', '--stdin')
    return `${value.mode ?? '100644'} blob ${blob}\t${path}\0`
  })
  const tree = gitInput(root, records.join(''), 'mktree', '-z')
  return gitInput(root, `${message}\n`, 'commit-tree', tree, '-p', parent)
}

async function divergedFixture(name, incomingFiles, localFiles) {
  const { root } = await fixture(name)
  const initial = git(root, 'rev-parse', 'HEAD')
  const old = treeCommit(
    root,
    initial,
    { 'note.md': { bytes: Buffer.from('first\nsecond\nthird\n') } },
    'merge base',
  )
  git(root, 'update-ref', '-m', 'fixture branch advance', 'refs/heads/main', old)
  git(root, 'reset', '--hard', old)
  const baseTree = git(root, 'rev-parse', `${old}^{tree}`)
  const source = { 'note.md': { bytes: Buffer.from('first\nsecond\nthird\n') }, ...localFiles }
  const local = treeCommit(root, old, source, 'local change')
  git(root, 'update-ref', '-m', 'fixture branch advance', 'refs/heads/main', local)
  git(root, 'reset', '--hard', local)
  const incoming = treeCommit(
    root,
    old,
    {
      'note.md': { bytes: Buffer.from('first\nsecond\nthird\n') },
      ...incomingFiles,
    },
    'incoming change',
  )
  git(root, 'update-ref', 'refs/remotes/origin/main', incoming)
  assert.equal(git(root, 'rev-parse', `${old}^{tree}`), baseTree)
  return { root, old, local, incoming }
}

const mergeMetadata = {
  message: 'Integrate incoming changes',
  author: { name: 'Fixture', email: 'fixture@example.invalid' },
}

test.skipIf(!enabled)(
  'real host merges disjoint and non-overlapping edits with ordered parents',
  async () => {
    const cases = [
      [
        'merge-disjoint',
        {
          'incoming.md': { bytes: Buffer.from('incoming\n') },
          'incoming.bin': { bytes: Buffer.from([0, 255, 7]) },
        },
        {
          'local.md': { bytes: Buffer.from('local\n') },
          'run.sh': { bytes: Buffer.from('#!/bin/sh\necho fixture\n'), mode: '100755' },
        },
      ],
      [
        'merge-same-file',
        { 'note.md': { bytes: Buffer.from('incoming\nsecond\nthird\n') } },
        { 'note.md': { bytes: Buffer.from('first\nsecond\nlocal\n') } },
      ],
    ]
    for (const [name, incomingFiles, localFiles] of cases) {
      const { root, local, incoming } = await divergedFixture(name, incomingFiles, localFiles)
      const identity = invoke(root, 'identity').result
      const result = invoke(root, 'integrate', 0, { identity, metadata: mergeMetadata })
      assert.equal(result.error, null)
      assert.equal(result.result.outcome, 'merged')
      assert.equal(
        git(root, 'rev-list', '--parents', '-n', '1', 'HEAD'),
        `${git(root, 'rev-parse', 'HEAD')} ${local} ${incoming}`,
      )
      assert.equal(git(root, 'write-tree'), git(root, 'rev-parse', 'HEAD^{tree}'))
      assert.equal(git(root, 'status', '--porcelain=v1'), '')
      if (name === 'merge-disjoint') {
        assert.deepEqual(await readFile(join(root, 'incoming.bin')), Buffer.from([0, 255, 7]))
        assert.equal((await lstat(join(root, 'run.sh'))).mode & 0o777, 0o755)
      }
      await reclaimed(root)
    }
  },
)

async function retainedFixture(name, variant) {
  const { root } = await fixture(name)
  const initial = git(root, 'rev-parse', 'HEAD')
  const commit = async (parent, files, message) => {
    git(root, 'reset', '--hard', parent)
    for (const path of [
      'note.md',
      'added.md',
      'shape',
      'clean.md',
      'local.md',
      'merged.md',
      'ours-name.md',
      'theirs-name.md',
    ])
      await rm(join(root, path), { recursive: true, force: true })
    for (const [path, bytes] of Object.entries(files)) {
      await mkdir(dirname(join(root, path)), { recursive: true })
      await writeFile(join(root, path), bytes)
    }
    if (variant === 'text' && message === 'ours') await chmod(join(root, 'note.md'), 0o755)
    git(root, 'add', '-A')
    git(root, 'commit', '-m', message)
    return git(root, 'rev-parse', 'HEAD')
  }
  const binary = variant === 'binary'
  const baseFiles = {
    'note.md':
      variant === 'oversized-base'
        ? Buffer.alloc(16 * 1024 * 1024 + 1)
        : binary
          ? Buffer.from([0, 1, 2])
          : 'base\n',
    ...(variant.startsWith('directory-file') ? { 'shape/base.md': 'base shape\n' } : {}),
    ...(variant === 'text' ? { 'merged.md': 'first\nsecond\nthird\n' } : {}),
  }
  const baseOid = await commit(initial, baseFiles, 'base')
  const oursFiles = {
    ...baseFiles,
    'note.md': binary ? Buffer.from([0, 3, 2]) : 'ours\n',
    'local.md': 'local\n',
  }
  const theirsFiles = {
    ...baseFiles,
    'note.md': binary ? Buffer.from([0, 4, 2]) : 'theirs\n',
    'clean.md': 'incoming clean\n',
  }
  if (variant === 'text') {
    oursFiles['merged.md'] = 'first\nsecond\nlocal\n'
    theirsFiles['merged.md'] = 'incoming\nsecond\nthird\n'
  }
  if (variant === 'add-add') {
    oursFiles['note.md'] = theirsFiles['note.md'] = baseFiles['note.md']
    oursFiles['added.md'] = 'ours addition\n'
    theirsFiles['added.md'] = 'theirs addition\n'
  }
  if (variant === 'rename-rename') {
    oursFiles['ours-name.md'] = theirsFiles['theirs-name.md'] = baseFiles['note.md']
    delete oursFiles['note.md']
    delete theirsFiles['note.md']
  }
  if (variant === 'empty-side') oursFiles['note.md'] = ''
  if (variant === 'modify-delete') delete theirsFiles['note.md']
  if (variant === 'delete-modify') delete oursFiles['note.md']
  if (variant.startsWith('directory-file')) {
    oursFiles['note.md'] = theirsFiles['note.md'] = baseFiles['note.md']
    const fileSide = variant === 'directory-file-ours' ? oursFiles : theirsFiles
    const directorySide = fileSide === oursFiles ? theirsFiles : oursFiles
    delete fileSide['shape/base.md']
    fileSide.shape = 'file replaces directory\n'
    directorySide['shape/base.md'] = 'directory edit\n'
    directorySide['shape/added.md'] = 'directory addition\n'
  }
  const ours = await commit(baseOid, oursFiles, 'ours')
  const theirs = await commit(baseOid, theirsFiles, 'theirs')
  git(root, 'reset', '--hard', ours)
  git(root, 'update-ref', 'refs/remotes/origin/main', theirs)
  return { root, baseOid, ours, theirs, oursFiles }
}

test
  .skipIf(!enabled)
  .each([
    'text',
    'binary',
    'add-add',
    'modify-delete',
    'delete-modify',
    'directory-file-ours',
    'directory-file-theirs',
  ])('prepares %s conflicts without publishing or changing the checkout', async (variant) => {
  const { root, baseOid, ours, theirs, oursFiles } = await retainedFixture(
    `retained-${variant}`,
    variant,
  )
  const indexBefore = await readFile(join(root, '.git/index'))
  const statusBefore = git(root, 'status', '--porcelain=v1')
  const prepared = invoke(root, 'prepare', 0, { metadata: mergeMetadata })
  assert.equal(prepared.error, null)
  const { plan, newIndex, changes } = prepared.result
  assert.equal(plan.version, 2)
  assert.equal(plan.kind, 'retained-conflict')
  assert.equal(plan.outcome, 'retained-conflict')
  assert.equal(plan.baseOid, baseOid)
  assert.equal(plan.headOid, ours)
  assert.equal(plan.targetOid, ours)
  assert.equal(plan.incomingOid, theirs)
  assert.equal(plan.stagedIndex, newIndex)
  assert.ok(plan.conflicts.length > 0)
  const stageTrees = { base: baseOid, ours, theirs }
  const expectedStages = []
  for (const conflict of plan.conflicts) {
    assert.deepEqual(Object.keys(conflict).sort(), ['base', 'ours', 'theirs'])
    for (const [side, entry] of Object.entries(conflict)) {
      if (entry === null) continue
      assert.equal(git(root, 'rev-parse', `${stageTrees[side]}:${entry.path}`), entry.oid)
      expectedStages.push(
        `${entry.mode.toString(8)} ${entry.oid} ${['base', 'ours', 'theirs'].indexOf(side) + 1}\t${entry.path}`,
      )
    }
  }
  const indexPath = join(base, `retained-${variant}.index`)
  await writeFile(indexPath, Buffer.from(newIndex, 'base64'))
  const staged = execFileSync('git', ['-C', root, 'ls-files', '--stage'], {
    env: { ...env, GIT_INDEX_FILE: indexPath },
    encoding: 'utf8',
  })
    .trim()
    .split('\n')
  const stageZero = Object.entries(plan.cleanEntries).map(
    ([path, entry]) => `${entry.mode.toString(8)} ${entry.oid} 0\t${path}`,
  )
  assert.deepEqual(staged.sort(), [...stageZero, ...expectedStages].sort())
  const oracleIndex = join(base, `oracle-${variant}.index`)
  const oracleEnv = { ...env, GIT_INDEX_FILE: oracleIndex }
  execFileSync('git', ['-C', root, 'read-tree', '-i', '-m', baseOid, ours, theirs], {
    env: oracleEnv,
  })
  const oracleStages = execFileSync('git', ['-C', root, 'ls-files', '--stage'], {
    env: oracleEnv,
    encoding: 'utf8',
  })
    .trim()
    .split('\n')
  const entries = (lines) =>
    [
      ...new Set(
        lines
          .filter((line) => !line.endsWith('\tmerged.md'))
          .map((line) => line.replace(/ [0-3]\t/, '\t')),
      ),
    ].sort()
  assert.deepEqual(entries(staged), entries(oracleStages))
  assert.equal(plan.newEntries['clean.md'].oid, git(root, 'rev-parse', `${theirs}:clean.md`))
  assert.equal(plan.newEntries['local.md'].oid, git(root, 'rev-parse', `${ours}:local.md`))
  for (const [path, bytes] of Object.entries(oursFiles)) {
    if (path !== 'merged.md')
      assert.equal(plan.newEntries[path].oid, git(root, 'rev-parse', `${ours}:${path}`))
    assert.deepEqual(await readFile(join(root, path)), Buffer.from(bytes))
  }
  if (variant === 'text') {
    assert.equal(plan.newEntries['merged.md'].oid, plan.cleanEntries['merged.md'].oid)
    assert.equal(
      git(root, 'cat-file', 'blob', plan.newEntries['merged.md'].oid),
      'incoming\nsecond\nlocal',
    )
  }
  if (variant === 'delete-modify') assert.equal(plan.newEntries['note.md'], undefined)
  if (variant === 'directory-file-ours') assert.equal(plan.newEntries['shape/added.md'], undefined)
  assert.ok(changes.some((change) => change.path === 'clean.md'))
  assert.equal(git(root, 'rev-parse', 'HEAD'), ours)
  assert.equal(git(root, 'rev-parse', 'refs/remotes/origin/main'), theirs)
  assert.equal(git(root, 'status', '--porcelain=v1'), statusBefore)
  assert.deepEqual(await readFile(join(root, '.git/index')), indexBefore)
  assert.deepEqual(invoke(root, 'pending'), { error: null, result: false })
  const retained = invoke(root, 'integrate', 0, { metadata: mergeMetadata })
  assert.equal(retained.error, null)
  assert.equal(retained.result.outcome, 'retained-conflict')
  const mergeId = retained.result.mergeId
  const mergeStatus = invoke(root, 'merge-status').result.merge
  assert.deepEqual(
    {
      id: mergeStatus.id,
      headOID: mergeStatus.headOID,
      incomingOID: mergeStatus.incomingOID,
      baseOID: mergeStatus.baseOID,
    },
    { id: mergeId, headOID: ours, incomingOID: theirs, baseOID: baseOid },
  )
  assert.equal(git(root, 'rev-parse', 'HEAD'), ours)
  assert.deepEqual(git(root, 'ls-files', '--unmerged').split('\n').sort(), expectedStages.sort())
  assert.equal(await readFile(join(root, 'clean.md'), 'utf8'), 'incoming clean\n')
  assert.deepEqual(invoke(root, 'pending'), { error: null, result: false })
  assert.notEqual(invoke(root, 'tree').error, null)
  assert.notEqual(invoke(root, 'commit').error, null)
  assert.equal(invoke(root, 'abort', 0, { mergeId }).error, null)
  assert.equal(git(root, 'rev-parse', 'HEAD'), ours)
  assert.deepEqual(await readFile(join(root, '.git/index')), indexBefore)
  for (const [path, bytes] of Object.entries(oursFiles))
    assert.deepEqual(await readFile(join(root, path)), Buffer.from(bytes))
  await absent(join(root, 'clean.md'))
  assert.equal(invoke(root, 'merge-status').result.merge, null)
  assert.equal(invoke(root, 'abort', 0, { mergeId }).error, null)
  await reclaimed(root)
})

test.skipIf(!enabled).each(['missing', 'invalid', 'dirty', 'staged', 'protected'])(
  'divergent %s refusal preserves the checkout',
  async (kind) => {
    const { root, local } = await divergedFixture(
      'merge-refusal-' + kind,
      { 'note.md': { bytes: Buffer.from('incoming\nsecond\nthird\n') } },
      {
        'note.md': {
          bytes: Buffer.from(
            kind === 'conflict' ? 'local\nsecond\nthird\n' : 'first\nsecond\nlocal\n',
          ),
        },
      },
    )
    if (kind === 'dirty' || kind === 'staged') {
      await writeFile(join(root, 'note.md'), 'newer working content\n')
      if (kind === 'staged') git(root, 'add', 'note.md')
    }
    const before = await readFile(join(root, 'note.md'))
    const index = await readFile(join(root, '.git/index'))
    const identity = invoke(root, 'identity').result
    const result = invoke(root, 'integrate', 0, {
      identity,
      ...(kind === 'missing'
        ? {}
        : {
            metadata:
              kind === 'invalid' ? { message: '', author: mergeMetadata.author } : mergeMetadata,
          }),
      ...(kind === 'protected' ? { denyPath: 'note.md' } : {}),
    })
    assert.equal(result.result, null)
    assert.notEqual(result.error, null)
    assert.equal(git(root, 'rev-parse', 'HEAD'), local)
    assert.deepEqual(await readFile(join(root, 'note.md')), before)
    assert.deepEqual(await readFile(join(root, '.git/index')), index)
    assert.deepEqual(invoke(root, 'pending'), { error: null, result: false })
  },
)

test.skipIf(!enabled).each(['artifact-writing', 'staged', 'files', 'metadata-published'])(
  'cold divergent recovery after %s preserves both histories',
  async (phase) => {
    const { root, local, incoming } = await divergedFixture(
      'merge-recover-' + phase,
      { 'incoming.md': { bytes: Buffer.from('incoming bytes\n') } },
      { 'local.md': { bytes: Buffer.from('local bytes\n') } },
    )
    const identity = invoke(root, 'identity').result
    invoke(root, 'integrate', 86, {
      identity,
      metadata: mergeMetadata,
      phase,
      mode: 'interrupt',
      occurrence: 1,
    })
    assert.deepEqual(invoke(root, 'recover'), { error: null, result: true })
    if (phase === 'artifact-writing') assert.equal(git(root, 'rev-parse', 'HEAD'), local)
    else {
      const head = git(root, 'rev-parse', 'HEAD')
      assert.equal(git(root, 'show', '-s', '--format=%P', head), local + ' ' + incoming)
      assert.equal(await readFile(join(root, 'local.md'), 'utf8'), 'local bytes\n')
      assert.equal(await readFile(join(root, 'incoming.md'), 'utf8'), 'incoming bytes\n')
      assert.equal(git(root, 'write-tree'), git(root, 'rev-parse', 'HEAD^{tree}'))
      assert.equal(git(root, 'status', '--porcelain'), '')
    }
    await reclaimed(root)
  },
)

test.skipIf(!enabled)('divergent recovery refuses to replace newer edits', async () => {
  const { root } = await divergedFixture(
    'merge-newer-edit',
    { 'incoming.md': { bytes: Buffer.from('incoming\n') } },
    { 'local.md': { bytes: Buffer.from('local\n') } },
  )
  const identity = invoke(root, 'identity').result
  invoke(root, 'integrate', 86, {
    identity,
    metadata: mergeMetadata,
    phase: 'files',
    mode: 'interrupt',
    occurrence: 1,
  })
  await writeFile(join(root, 'incoming.md'), 'newer work\n')
  const result = invoke(root, 'recover')
  assert.equal(result.result, false)
  assert.equal(result.error.recoveryNeeded, true)
  assert.equal(await readFile(join(root, 'incoming.md'), 'utf8'), 'newer work\n')
})

test.skipIf(!enabled)(
  'rename/rename divergence retains ours instead of duplicating a document',
  async () => {
    const { root, local } = await divergedFixture('merge-rename-conflict', {}, {})
    const ancestor = git(root, 'rev-parse', local + '^')
    const ours = treeCommit(
      root,
      ancestor,
      { 'ours.md': { bytes: Buffer.from('first\nsecond\nthird\n') } },
      'local rename',
    )
    const theirs = treeCommit(
      root,
      ancestor,
      { 'theirs.md': { bytes: Buffer.from('first\nsecond\nthird\n') } },
      'incoming rename',
    )
    git(root, 'update-ref', '-m', 'local rename', 'refs/heads/main', ours)
    git(root, 'reset', '--hard', ours)
    git(root, 'update-ref', 'refs/remotes/origin/main', theirs)
    const result = invoke(root, 'integrate', 0, { metadata: mergeMetadata })
    assert.equal(result.error, null)
    assert.equal(result.result.outcome, 'retained-conflict')
    assert.equal(git(root, 'rev-parse', 'HEAD'), ours)
    assert.notEqual(git(root, 'ls-files', '--unmerged'), '')
    assert.equal(await readFile(join(root, 'ours.md'), 'utf8'), 'first\nsecond\nthird\n')
    await assert.rejects(lstat(join(root, 'theirs.md')), { code: 'ENOENT' })
    assert.equal(invoke(root, 'abort', 0, { mergeId: result.result.mergeId }).error, null)
    assert.equal(git(root, 'status', '--porcelain'), '')
  },
)

test.skipIf(!enabled)('text integration never opens configured external attributes', async () => {
  const { root } = await divergedFixture(
    'merge-external-attributes',
    { 'note.md': { bytes: Buffer.from('incoming\nsecond\nthird\n') } },
    { 'note.md': { bytes: Buffer.from('first\nsecond\nlocal\n') } },
  )
  const external = join(base, 'attributes-pipe')
  execFileSync('mkfifo', [external])
  git(root, 'config', 'core.attributesfile', external)
  const result = invoke(root, 'integrate', 0, { metadata: mergeMetadata })
  assert.equal(result.error, null)
  assert.equal(result.result.outcome, 'merged')
  assert.equal(await readFile(join(root, 'note.md'), 'utf8'), 'incoming\nsecond\nlocal\n')
  await rm(external)
})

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
    const originalBytes = await readFile(path, 'utf8')
    const original = JSON.parse(originalBytes)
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
    ].map(([key, value]) =>
      originalBytes.replace(
        `"${key}":${JSON.stringify(original[key])}`,
        `"${key}":${JSON.stringify(value)}`,
      ),
    )
    for (const size of [true, -1, 0.5, 16777217, '1']) {
      variants.push(originalBytes.replace(/"size":\d+/, `"size":${JSON.stringify(size)}`))
    }
    for (const manifest of variants) {
      await writeFile(path, manifest)
      const before = await readFile(path)
      const result = invoke(root, 'pending')
      assert.equal(result.result, false)
      assert.equal(result.error?.recoveryNeeded, true)
      assert.deepEqual(await readFile(path), before)
      assert.equal(git(root, 'rev-parse', 'HEAD'), old)
      assert.equal(await readFile(join(root, 'note.md'), 'utf8'), 'old\n')
    }
    await writeFile(path, originalBytes)
    assert.deepEqual(invoke(root, 'pending'), { error: null, result: true })
  },
)

const reclaimCheckpoints = [
  { id: 'ready', phase: 'journal-reclaim-ready', pending: false },
  { id: 'proof-moved', phase: 'journal-proof-moved', pending: true },
  { id: 'proof-durable', phase: 'journal-proof-durable', pending: true },
  {
    id: 'manifest-unlinked',
    phase: 'journal-leaf-unlinked',
    occurrence: 1,
    leaf: 'manifest.tmp',
    pending: true,
  },
  {
    id: 'manifest-durable',
    phase: 'journal-leaf-durable',
    occurrence: 1,
    leaf: 'manifest.tmp',
    pending: true,
  },
  {
    id: 'lease-unlinked',
    phase: 'journal-leaf-unlinked',
    occurrence: 2,
    leaf: 'lease',
    pending: true,
  },
  {
    id: 'lease-durable',
    phase: 'journal-leaf-durable',
    occurrence: 2,
    leaf: 'lease',
    pending: true,
  },
  { id: 'directory-removed', phase: 'journal-directory-removed', pending: true },
  { id: 'directory-durable', phase: 'journal-directory-durable', pending: true },
  { id: 'proof-unlinked', phase: 'journal-proof-unlinked', pending: false },
  { id: 'reclaimed', phase: 'journal-reclaimed', pending: false },
]
const coldRecoveries = ['integrate', 'recover'].flatMap((action) =>
  reclaimCheckpoints.map((checkpoint) => ({ ...checkpoint, action })),
)

test.skipIf(!enabled)(
  'repeated distinct native fast-forwards leave no completed records and remain usable',
  async () => {
    const { root, tip } = await fixture('repeated-reclamation')
    const result = invoke(root, 'integrate')
    assert.equal(result.error, null)
    assert.equal(result.result.outcome, 'fast-forward')
    await checkout(root, tip, 'new\n')
    await reclaimed(root)
    let previous = tip
    for (let i = 1; i < 8; i++) {
      previous = await nextIntegration(root, previous, `distinct incoming ${i}\n`)
    }
  },
  60_000,
)

test.skipIf(!enabled).each(coldRecoveries)(
  'cold recovery after $action interruption at $id is read-only when probed and repeatable',
  async ({ action, phase, occurrence = 1, leaf, pending, id }) => {
    const { root, tip } = await fixture(`cold-${action}-${id}`)
    let originalManifest, originalBytes, originalManifestPath
    let path
    if (action === 'recover') {
      interrupt(root, 'integrate', { phase: 'journal-reclaim-ready' })
      const manifest = await manifestPath(root)
      originalManifestPath = manifest
      originalManifest = await lstat(manifest)
      originalBytes = await readFile(manifest)
      if (leaf) path = relative(join(root, '.git'), join(dirname(manifest), leaf))
    }
    const event = interrupt(root, action, {
      phase,
      occurrence: path ? 1 : occurrence,
      ...(path ? { path } : {}),
    })
    assert.equal(event.phase, phase)
    assert.equal(event.occurrence, path ? 1 : occurrence)
    assert.ok(!event.path.startsWith('/') && !event.path.startsWith('.git/'))
    if (leaf) {
      assert.equal(basename(event.path), leaf)
      assert.equal(
        event.path,
        relative(join(root, '.git'), join(dirname(await manifestPath(root)), leaf)),
      )
    }
    if (phase.startsWith('journal-proof-'))
      assert.equal(event.path, 'holi-integration-reclaim.json')
    if (originalManifest && ['journal-proof-moved', 'journal-proof-durable'].includes(phase)) {
      const proof = await lstat(proofPath(root))
      assert.equal(proof.dev, originalManifest.dev)
      assert.equal(
        proof.ino,
        originalManifest.ino,
        'proof must be the existing finalized manifest inode',
      )
      assert.deepEqual(await readFile(proofPath(root)), originalBytes)
      await absent(originalManifestPath)
    }
    await probeUnchanged(root, pending)
    assert.deepEqual(invoke(root, 'recover'), { error: null, result: true })
    await checkout(root, tip, 'new\n')
    await reclaimed(root)
    assert.deepEqual(invoke(root, 'recover'), { error: null, result: true })
    await nextIntegration(root, tip)
  },
)

test
  .skipIf(!enabled)
  .each(
    ['recover', 'integrate'].flatMap((action) =>
      ['multiple-legacy-records', 'proof'].map((layout) => ({ action, layout })),
    ),
  )('$action reclaims $layout without touching later user work', async ({ action, layout }) => {
  const { root, tip } = await fixture(`later-work-${layout}-${action}`)
  const legacy = layout === 'multiple-legacy-records'
  const parked = []
  let previous = tip
  for (let i = 0; i < (legacy ? 2 : 1); i++) {
    if (i) previous = incoming(root, previous, `legacy incoming ${i}\n`)
    interrupt(root, 'integrate', {
      phase: legacy ? 'journal-reclaim-ready' : 'journal-proof-durable',
    })
    await probeUnchanged(root, !legacy)
    if (legacy) {
      const transaction = dirname(await manifestPath(root))
      const parking = join(base, `parked-${action}-${i}`)
      const identity = await lstat(transaction)
      await rename(transaction, parking)
      parked.push({ transaction, parking, identity })
    }
  }
  for (const { transaction, parking, identity } of parked) {
    await rename(parking, transaction)
    assert.equal((await lstat(transaction)).ino, identity.ino)
  }
  await writeFile(join(root, 'later.md'), 'later committed document\n')
  await writeFile(join(root, 'deleted.md'), 'later committed deletion target\n')
  git(root, 'add', '.')
  git(root, 'commit', '-qm', 'user work after completed integrations')
  await writeFile(join(root, 'note.md'), 'user staged edit\n')
  git(root, 'add', 'note.md')
  await writeFile(join(root, 'note.md'), 'user unstaged edit on staged edit\n')
  await rm(join(root, 'deleted.md'))
  await writeFile(join(root, 'untracked.md'), 'untracked user content\n')
  const before = await userState(root)
  await probeUnchanged(root, !legacy)
  const result = invoke(root, action)
  if (action === 'recover') assert.deepEqual(result, { error: null, result: true })
  await reclaimed(root)
  assert.deepEqual(await userState(root), before)
  assert.deepEqual(invoke(root, 'recover'), { error: null, result: true })
  assert.deepEqual(await userState(root), before)
})

async function replaceNamespace(path, alias = false) {
  const parked = join(base, `parked-namespace-${relative(base, path).replaceAll('/', '-')}`)
  await rename(path, parked)
  if (alias) {
    await symlink(parked, path)
  } else {
    await mkdir(path)
    for (const name of await readdir(parked)) await rename(join(parked, name), join(path, name))
  }
  return parked
}
const unsafeEvidence = [
  { id: 'unknown-protected-file', target: 'transaction', kind: 'unknown' },
  { id: 'unknown-base-entry', target: 'base', kind: 'unknown' },
  { id: 'unknown-directory', target: 'transaction', kind: 'unknown-directory' },
  { id: 'foreign-native-identity', target: 'identity', kind: 'identity' },
  { id: 'malformed-manifest', target: 'manifest.json', kind: 'malformed' },
  { id: 'unreadable-manifest', target: 'manifest.json', kind: 'unreadable' },
  { id: 'replaced-manifest', target: 'manifest.json', kind: 'replace' },
  { id: 'linked-manifest', target: 'manifest.json', kind: 'link' },
  { id: 'aliased-manifest', target: 'manifest.json', kind: 'symlink' },
  { id: 'replaced-inactive-manifest', target: 'manifest.tmp', kind: 'replace' },
  { id: 'linked-inactive-manifest', target: 'manifest.tmp', kind: 'link' },
  { id: 'aliased-inactive-manifest', target: 'manifest.tmp', kind: 'symlink' },
  { id: 'replaced-lease', target: 'lease', kind: 'replace' },
  { id: 'linked-lease', target: 'lease', kind: 'link' },
  { id: 'aliased-lease', target: 'lease', kind: 'symlink' },
  ...['transaction', 'base', 'git', 'root'].flatMap((target) => [
    { id: `replaced-${target}`, target, kind: 'directory' },
    { id: `aliased-${target}`, target, kind: 'directory-symlink' },
  ]),
  ...['malformed', 'unreadable', 'replace', 'link', 'symlink'].map((kind) => ({
    id: `${kind}-proof`,
    target: 'proof',
    kind,
    phase: 'journal-proof-durable',
  })),
  {
    id: 'unknown-after-proof',
    target: 'transaction',
    kind: 'unknown',
    phase: 'journal-proof-durable',
  },
  ...['manifest.tmp', 'lease'].flatMap((target) =>
    ['replace', 'link', 'symlink'].map((kind) => ({
      id: `proof-${kind}-${target}`,
      target,
      kind,
      phase: 'journal-proof-durable',
    })),
  ),
  {
    id: 'proof-foreign-native-identity',
    target: 'identity',
    kind: 'identity',
    phase: 'journal-proof-durable',
  },
  ...['transaction', 'base', 'git', 'root'].map((target) => ({
    id: `proof-replaced-${target}`,
    target,
    kind: 'directory',
    phase: 'journal-proof-durable',
  })),
]

test.skipIf(!enabled).each(unsafeEvidence)(
  '$id is retained and refused without changing user Git or working state',
  async ({ id, target, kind, phase = 'journal-reclaim-ready' }) => {
    const { root } = await fixture(`unsafe-${id}`)
    const identity = invoke(root, 'identity')
    assert.equal(identity.error, null)
    interrupt(root, 'integrate', { phase })
    const directory = join(root, '.git/holi-integration')
    const [name] = await readdir(directory)
    const transaction = join(directory, name)
    const path =
      {
        transaction,
        base: directory,
        git: join(root, '.git'),
        root,
        proof: proofPath(root),
        identity: join(root, '.git/holi-managed.json'),
      }[target] ?? join(transaction, target)
    let parked
    if (kind === 'unknown') {
      await writeFile(join(path, '.env'), 'unknown protected content\n', { mode: 0o000 })
    } else if (kind === 'unknown-directory') {
      await mkdir(join(path, 'unknown'))
    } else if (kind === 'identity') {
      const foreign = await fixture(`foreign-${id}`)
      assert.equal(invoke(foreign.root, 'identity').error, null)
      parked = join(base, `original-${id}`)
      await rename(path, parked)
      await rename(join(foreign.root, '.git/holi-managed.json'), path)
    } else if (kind === 'malformed') {
      await writeFile(path, '{not valid JSON\n')
    } else if (kind === 'unreadable') {
      await chmod(path, 0o000)
    } else if (kind === 'link') {
      await link(path, join(base, `hardlink-${id}`))
    } else if (kind === 'replace' || kind === 'symlink') {
      const bytes = await readFile(path)
      parked = join(base, `original-${id}`)
      await rename(path, parked)
      if (kind === 'symlink') await symlink(parked, path)
      else await writeFile(path, bytes)
    } else {
      parked = await replaceNamespace(path, kind === 'directory-symlink')
    }
    const before = await userState(root)
    const retained = await evidence(root)
    const parkedBefore = parked ? await namespace(parked) : undefined
    for (const action of ['pending', 'pending', 'recover', 'integrate']) {
      const result = invoke(
        root,
        action,
        0,
        action === 'integrate' ? { identity: identity.result } : undefined,
      )
      assert.notEqual(result.error, null, `${action} must not report all-clear for ${id}`)
      assert.ok(result.result === false || result.result === null)
      assert.deepEqual(await evidence(root), retained)
      if (parked) assert.deepEqual(await namespace(parked), parkedBefore)
      assert.deepEqual(await userState(root), before)
    }
    if (kind === 'unknown') await chmod(join(path, '.env'), 0o600)
    if (kind === 'unreadable') await chmod(path, 0o600)
  },
)

const interruptedMutationCases = [
  {
    id: 'replaced-publication-scratch',
    phase: 'file-scratch-claimed',
    path: 'assets/binary.bin',
    mutation: 'replaced-scratch',
  },
  {
    id: 'unknown-working-file-after-displacement',
    phase: 'file-old-displaced',
    path: 'assets/binary.bin',
    mutation: 'unknown-file',
  },
  { id: 'unknown-transaction-entry', phase: 'staged', mutation: 'unknown-namespace' },
  { id: 'replaced-transaction-namespace', phase: 'staged', mutation: 'replaced-namespace' },
  {
    id: 'replaced-working-parent',
    phase: 'file-new-published',
    path: 'assets/binary.bin',
    mutation: 'replaced-file-parent',
  },
  {
    id: 'replaced-index-lock',
    phase: 'lock-acquired',
    path: 'index.lock',
    mutation: 'replaced-lock',
  },
  ...['file-new-consumed', 'file-new-published'].flatMap((phase) =>
    ['assets/binary.bin', 'flip-dir', 'flip-file/deep/new.md'].flatMap((path) => [
      { id: `${phase}-${path}-newer-edit`, phase, path, mutation: 'newer-edit' },
      { id: `${phase}-${path}-newer-deletion`, phase, path, mutation: 'newer-deletion' },
    ]),
  ),
  {
    id: 'byte-identical-new-inode-replacement',
    phase: 'file-new-published',
    path: 'assets/binary.bin',
    mutation: 'identical-replacement',
  },
  {
    id: 'recreated-cleaned-lock',
    phase: 'lock-cleaned',
    path: 'index.lock',
    mutation: 'replaced-lock',
  },
  { id: 'reappeared-cleaned-artifact', phase: 'artifact-cleaned', mutation: 'reappeared-artifact' },
]

test.skipIf(!enabled).each(interruptedMutationCases)(
  '$id recovers safely or repeatedly refuses user-state mutation',
  async ({ id, phase, path, mutation }) => {
    const { root } = await integrationFixture(`mutation-${id}`)
    const marker = interrupt(root, 'integrate', { phase, ...(path ? { path } : {}) })
    assert.equal(marker.phase, phase)
    if (path) assert.equal(marker.path, path)
    const transactionRoot = join(root, '.git/holi-integration')
    const [transactionName] = await readdir(transactionRoot)
    const transaction = join(transactionRoot, transactionName)
    let sentinel, retained
    const changedFile = join(root, path ?? 'assets/binary.bin')
    if (mutation === 'replaced-scratch') {
      const scratch = (await readdir(transaction)).filter((name) => name.endsWith('.publish'))
      assert.equal(scratch.length, 1)
      sentinel = join(transaction, scratch[0])
      if (mutation === 'replaced-scratch') {
        retained = `${sentinel}.retained`
        await rename(sentinel, retained)
      }
      await writeFile(sentinel, 'unowned publication bytes')
    } else if (mutation === 'unknown-file') {
      sentinel = changedFile
      await writeFile(sentinel, 'unknown working content must stay')
    } else if (mutation === 'unknown-namespace') {
      sentinel = join(transactionRoot, 'unknown-user-namespace')
      await mkdir(sentinel)
      await writeFile(join(sentinel, 'keep'), 'unowned namespace must stay')
    } else if (mutation === 'replaced-namespace') {
      retained = `${transactionRoot}.retained`
      await rename(transactionRoot, retained)
      await mkdir(transactionRoot)
      await cp(join(retained, transactionName), transaction, { recursive: true })
      sentinel = transactionRoot
    } else if (mutation === 'replaced-file-parent') {
      retained = join(root, 'assets-retained')
      await rename(join(root, 'assets'), retained)
      await cp(retained, join(root, 'assets'), { recursive: true })
      sentinel = join(root, 'assets')
    } else if (mutation === 'replaced-lock') {
      sentinel = join(root, '.git/index.lock')
      const existing = await lstat(sentinel).catch((error) => {
        if (error.code === 'ENOENT') return null
        throw error
      })
      if (existing) {
        retained = `${sentinel}.retained`
        await rename(sentinel, retained)
      }
      await writeFile(sentinel, Buffer.alloc(0))
    } else if (mutation === 'newer-edit' || mutation === 'newer-deletion') {
      sentinel = changedFile
      if (mutation === 'newer-edit') await writeFile(changedFile, 'newer user edit must stay')
      else await rm(changedFile)
    } else if (mutation === 'identical-replacement') {
      sentinel = changedFile
      retained = join(root, '.git/acceptance-retained-file')
      const bytes = await readFile(changedFile)
      const mode = (await lstat(changedFile)).mode & 0o777
      await rename(changedFile, retained)
      await writeFile(changedFile, bytes, { mode })
    } else if (mutation === 'reappeared-artifact') {
      assert.ok(marker.path.startsWith(`holi-integration/${transactionName}/`))
      sentinel = join(root, '.git', marker.path)
      await writeFile(sentinel, 'unowned recreated artifact')
    }

    const before = await userState(root)
    const retainedEvidence = await evidence(root)
    const sentinelBefore = sentinel ? await namespace(sentinel) : null
    const retainedBefore = retained ? await namespace(retained) : null
    let previousPending, previousRecovery
    for (let attempt = 0; attempt < 2; attempt++) {
      const pending = invoke(root, 'pending')
      assert.ok(pending.result === true || pending.result === false || pending.result === null)
      if (previousPending) assert.deepEqual(pending, previousPending)
      previousPending = pending
      assert.deepEqual(await evidence(root), retainedEvidence)
      assert.deepEqual(await userState(root), before)
      if (sentinel) assert.deepEqual(await namespace(sentinel), sentinelBefore)
      if (retained) assert.deepEqual(await namespace(retained), retainedBefore)

      const recovery = invoke(root, 'recover')
      assert.notEqual(recovery.error, null, `${id}: recovery must refuse`)
      assert.ok(recovery.result === false || recovery.result === null)
      if (previousRecovery) assert.deepEqual(recovery, previousRecovery)
      previousRecovery = recovery
      assert.deepEqual(await evidence(root), retainedEvidence)
      assert.deepEqual(await userState(root), before)
      if (sentinel) assert.deepEqual(await namespace(sentinel), sentinelBefore)
      if (retained) assert.deepEqual(await namespace(retained), retainedBefore)
    }
  },
)

test.skipIf(!enabled)('partial publication scratch is safely replayed and reclaimed', async () => {
  const { root, tip } = await integrationFixture('mutation-partial-publication-replay')
  const marker = interrupt(root, 'integrate', {
    phase: 'file-scratch-claimed',
    path: 'assets/binary.bin',
  })
  assert.equal(marker.path, 'assets/binary.bin')
  const transactionName = (await readdir(join(root, '.git/holi-integration'))).find((name) =>
    name.startsWith('txn-'),
  )
  assert.ok(transactionName)
  const transaction = join(root, '.git/holi-integration', transactionName)
  const scratch = (await readdir(transaction)).find((name) => name.endsWith('.publish'))
  assert.ok(scratch)
  await writeFile(join(transaction, scratch), 'partial publication bytes')
  assert.deepEqual(invoke(root, 'recover'), { error: null, result: true })
  assert.equal(git(root, 'rev-parse', 'HEAD'), tip)
  assert.equal(git(root, 'write-tree'), git(root, 'rev-parse', `${tip}^{tree}`))
  assert.equal(git(root, 'status', '--porcelain=v1'), '')
  assert.deepEqual(await readFile(join(root, 'assets/binary.bin')), Buffer.from([9, 8, 7, 0]))
  await reclaimed(root)
  assert.deepEqual(invoke(root, 'recover'), { error: null, result: true })
})

test.skipIf(!enabled).each([
  { action: 'integrate', phase: 'journal-reclaim-ready' },
  { action: 'integrate', phase: 'journal-proof-durable' },
  { action: 'recover', phase: 'journal-reclaim-ready' },
  { action: 'recover', phase: 'journal-proof-durable' },
])(
  'recovery refuses a live $action owner at $phase and succeeds after observed owner death',
  async ({ action, phase }) => {
    const { root, tip } = await fixture(`live-${action}-${phase}`)
    if (action === 'recover') interrupt(root, 'integrate', { phase: 'journal-reclaim-ready' })
    const owner = await hold(root, action, { phase })
    try {
      await probeUnchanged(root, phase === 'journal-proof-durable')
      const before = await userState(root)
      const retained = await evidence(root)
      const competing = invoke(root, 'recover')
      assert.equal(competing.result, false)
      assert.notEqual(competing.error, null)
      assert.deepEqual(await evidence(root), retained)
      assert.deepEqual(await userState(root), before)
    } finally {
      assert.deepEqual(await owner.stop(), { code: null, signal: 'SIGKILL' })
    }
    assert.deepEqual(invoke(root, 'recover'), { error: null, result: true })
    await checkout(root, tip, 'new\n')
    await reclaimed(root)
    await nextIntegration(root, tip)
  },
)

test.skipIf(!enabled)(
  'retained inspection preserves original conflict evidence after live stages clear',
  async () => {
    const { root } = await retainedFixture('retained-inspection', 'text')
    const integrated = invoke(root, 'integrate', 0, { metadata: mergeMetadata }).result
    const before = invoke(root, 'merge-status').result.merge
    assert.equal(before.id, integrated.mergeId)
    assert.equal(before.remote, 'fixture/vault')
    assert.equal(before.branch, 'main')
    assert.equal(Boolean(before.acknowledged), false)
    assert.ok(before.conflicts.some((conflict) => conflict.ours?.path === 'note.md'))
    assert.deepEqual(before.oursEntries['note.md'], {
      mode: 0o100755,
      oid: git(root, 'rev-parse', before.headOID + ':note.md'),
    })
    assert.deepEqual(before.theirsEntries['clean.md'], {
      mode: 0o100644,
      oid: git(root, 'rev-parse', before.incomingOID + ':clean.md'),
    })
    assert.equal(before.cleanEntries['clean.md'].mode, 33188)
    git(root, 'add', 'note.md')
    assert.equal(git(root, 'ls-files', '--unmerged'), '')
    const after = invoke(root, 'merge-status').result.merge
    assert.deepEqual(after.conflicts, before.conflicts)
    assert.equal(after.id, before.id)
  },
)

test.skipIf(!enabled)(
  'settled recovery preserves later edits and abort preserves unrelated working and staged changes',
  async () => {
    const { root, ours } = await retainedFixture('retained-later-edits', 'text')
    const retained = invoke(root, 'integrate', 0, { metadata: mergeMetadata })
    assert.equal(retained.error, null)
    const mergeId = retained.result.mergeId
    await writeFile(join(root, 'local.md'), 'newer local edit\n')
    await writeFile(join(root, 'unrelated.md'), 'newer staged addition\n')
    git(root, 'add', 'unrelated.md')
    assert.equal(invoke(root, 'recover').error, null)
    assert.equal(await readFile(join(root, 'local.md'), 'utf8'), 'newer local edit\n')
    assert.equal(invoke(root, 'abort', 0, { mergeId }).error, null)
    assert.equal(git(root, 'rev-parse', 'HEAD'), ours)
    assert.equal(await readFile(join(root, 'local.md'), 'utf8'), 'newer local edit\n')
    assert.equal(git(root, 'show', ':unrelated.md'), 'newer staged addition')
    assert.equal(git(root, 'ls-files', '--unmerged'), '')
    await absent(join(root, 'clean.md'))
    await reclaimed(root)
  },
)

test
  .skipIf(!enabled)
  .each([
    'bytes',
    'mode',
    'permissions',
    'inode',
    'conflict',
    'index',
    'index-inode',
    'lock',
    'identity',
    'merge-id',
  ])('abort refuses overlapping or foreign %s without blocking settled storage', async (kind) => {
  const { root, ours } = await retainedFixture('retained-refusal-' + kind, 'text')
  const retained = invoke(root, 'integrate', 0, { metadata: mergeMetadata })
  assert.equal(retained.error, null)
  let mergeId = retained.result.mergeId
  if (kind === 'bytes') await writeFile(join(root, 'clean.md'), 'newer clean content\n')
  if (kind === 'mode') await chmod(join(root, 'clean.md'), 0o755)
  if (kind === 'permissions') await chmod(join(root, 'clean.md'), 0o600)
  if (kind === 'inode') {
    const bytes = await readFile(join(root, 'clean.md'))
    await rename(join(root, 'clean.md'), join(root, 'previous-clean.md'))
    await writeFile(join(root, 'clean.md'), bytes)
  }
  if (kind === 'conflict') await writeFile(join(root, 'note.md'), 'newer conflict edit\n')
  if (kind === 'index') {
    await writeFile(join(root, 'clean.md'), 'new index\n')
    git(root, 'add', 'clean.md')
  }
  if (kind === 'index-inode') {
    const bytes = await readFile(join(root, '.git/index'))
    await rename(join(root, '.git/index'), join(root, '.git/previous-index'))
    await writeFile(join(root, '.git/index'), bytes)
  }
  if (kind === 'lock') await writeFile(join(root, '.git/index.lock'), 'foreign lock\n')
  if (kind === 'merge-id') mergeId = '00000000-0000-4000-8000-000000000000'
  const identity = invoke(root, 'identity').result
  const options = {
    mergeId,
    ...(kind === 'identity' ? { identity: { ...identity, nativeId: 'stale' } } : {}),
  }
  const index = await readFile(join(root, '.git/index'))
  const clean = await readFile(join(root, 'clean.md'))
  const refused = invoke(root, 'abort', 0, options)
  assert.notEqual(refused.error, null)
  assert.equal(refused.error.recoveryNeeded, false)
  assert.equal(git(root, 'rev-parse', 'HEAD'), ours)
  assert.deepEqual(await readFile(join(root, '.git/index')), index)
  assert.deepEqual(await readFile(join(root, 'clean.md')), clean)
  assert.deepEqual(invoke(root, 'pending'), { error: null, result: false })
  assert.equal(invoke(root, 'recover').error, null)
})

test.skipIf(!enabled)(
  'ordinary publication remains held after external staging clears all conflict stages',
  async () => {
    const { root, ours } = await retainedFixture('retained-external-resolution', 'text')
    assert.equal(invoke(root, 'integrate', 0, { metadata: mergeMetadata }).error, null)
    git(root, 'add', '-A')
    assert.equal(git(root, 'ls-files', '--unmerged'), '')
    assert.notEqual(invoke(root, 'tree').error, null)
    assert.notEqual(invoke(root, 'commit').error, null)
    assert.equal(git(root, 'rev-parse', 'HEAD'), ours)
    assert.notEqual(invoke(root, 'merge-status').result.merge, null)
  },
)

test
  .skipIf(!enabled)
  .each(['new-consumed', 'abort-index-displaced', 'abort-index-published', 'aborted'])(
  'cold abort replay after %s restores the premerge state',
  async (phase) => {
    const { root, ours } = await retainedFixture('retained-abort-recover-' + phase, 'text')
    const before = await readFile(join(root, '.git/index'))
    const retained = invoke(root, 'integrate', 0, { metadata: mergeMetadata })
    assert.equal(retained.error, null)
    invoke(root, 'abort', 86, {
      mergeId: retained.result.mergeId,
      mode: 'interrupt',
      occurrence: 1,
      phase,
    })
    assert.deepEqual(invoke(root, 'pending'), { error: null, result: true })
    assert.equal(invoke(root, 'recover').error, null)
    assert.equal(git(root, 'rev-parse', 'HEAD'), ours)
    assert.deepEqual(await readFile(join(root, '.git/index')), before)
    assert.equal(invoke(root, 'merge-status').result.merge, null)
    await absent(join(root, 'clean.md'))
    await reclaimed(root)
  },
)

test.skipIf(!enabled).each(['staged', 'file-new-consumed', 'metadata-published', 'settling'])(
  'cold retained publication after %s keeps staged evidence without advancing head',
  async (phase) => {
    const { root, ours, theirs, baseOid } = await retainedFixture(
      'retained-publication-' + phase,
      'text',
    )
    const before = await readFile(join(root, '.git/index'))
    invoke(root, 'integrate', 86, {
      metadata: mergeMetadata,
      phase,
      mode: 'interrupt',
      occurrence: 1,
    })
    assert.deepEqual(invoke(root, 'pending'), { error: null, result: true })
    assert.equal(invoke(root, 'recover').error, null)
    assert.deepEqual(invoke(root, 'pending'), { error: null, result: false })
    const merge = invoke(root, 'merge-status').result.merge
    assert.equal(merge.headOID, ours)
    assert.equal(merge.incomingOID, theirs)
    assert.equal(merge.baseOID, baseOid)
    assert.equal(git(root, 'rev-parse', 'HEAD'), ours)
    assert.notEqual(git(root, 'ls-files', '--unmerged'), '')
    assert.equal(await readFile(join(root, 'clean.md'), 'utf8'), 'incoming clean\n')
    assert.equal(invoke(root, 'abort', 0, { mergeId: merge.id }).error, null)
    assert.deepEqual(await readFile(join(root, '.git/index')), before)
    await reclaimed(root)
  },
)

test.skipIf(!enabled).each([false, true])(
  'abort restores an absent premerge index while preserving newer staging: %s',
  async (newer) => {
    const { root, baseOid } = await retainedFixture(
      'retained-absent-index-' + newer,
      'delete-modify',
    )
    const tree = gitInput(root, '', 'mktree')
    const ours = gitInput(root, 'ours deletes all files\n', 'commit-tree', tree, '-p', baseOid)
    git(root, 'reset', '--hard', ours)
    await rm(join(root, '.git/index'))
    const retained = invoke(root, 'integrate', 0, { metadata: mergeMetadata })
    assert.equal(retained.error, null)
    if (newer) {
      await writeFile(join(root, 'unrelated.md'), 'newer staged addition\n')
      git(root, 'add', 'unrelated.md')
    }
    assert.equal(invoke(root, 'abort', 0, { mergeId: retained.result.mergeId }).error, null)
    assert.equal(git(root, 'rev-parse', 'HEAD'), ours)
    if (newer) assert.equal(git(root, 'show', ':unrelated.md'), 'newer staged addition')
    else await absent(join(root, '.git/index'))
    await absent(join(root, 'clean.md'))
    assert.equal(invoke(root, 'merge-status').result.merge, null)
    await reclaimed(root)
  },
)

test.skipIf(!enabled)(
  'managed abort refuses an unknown protected transaction child without reading it or changing settled state',
  async () => {
    const { root } = await retainedFixture('retained-unknown-child', 'text')
    const beforeIndex = await readFile(join(root, '.git/index'))
    const retained = invoke(root, 'integrate', 0, { metadata: mergeMetadata })
    assert.equal(retained.error, null)
    const observed = invoke(root, 'binding', 0, {
      protectedPath: join(root, '.git/holi-managed.json'),
    })
    assert.equal(observed.error, null)
    assert.ok(observed.protectedReads > 0)
    const transactions = (await readdir(join(root, '.git/holi-integration'))).filter((name) =>
      name.startsWith('txn-'),
    )
    assert.equal(transactions.length, 1)
    const protectedPath = join(root, '.git/holi-integration', transactions[0], 'secret.local.md')
    await writeFile(protectedPath, 'private bytes must not enter a snapshot\n')
    const before = await userState(root)
    const retainedEvidence = await evidence(root)
    const copy = workingCopy(root, protectedPath)
    await assert.rejects(
      copy.abortMerge(retained.result.mergeId),
      (error) => error.refusal?.recoveryNeeded === false,
    )
    assert.deepEqual(await userState(root), before)
    assert.deepEqual(await evidence(root), retainedEvidence)
    assert.deepEqual(invoke(root, 'pending'), { error: null, result: false })
    await rm(protectedPath)
    await workingCopy(root).abortMerge(retained.result.mergeId)
    assert.deepEqual(await readFile(join(root, '.git/index')), beforeIndex)
    await absent(join(root, 'clean.md'))
    await reclaimed(root)
  },
)

test.skipIf(!enabled).each(['directory-file-ours', 'directory-file-theirs'])(
  'working-copy status reports real %s conflict stages and rejects unsafe ancestor aliases',
  async (variant) => {
    const { root } = await retainedFixture('retained-public-status-' + variant, variant)
    const retained = invoke(root, 'integrate', 0, { metadata: mergeMetadata })
    assert.equal(retained.error, null)
    const copy = workingCopy(root)
    const status = await copy.status()
    assert.equal(status.merge.id, retained.result.mergeId)
    const conflicts = [
      ...new Set(
        git(root, 'ls-files', '--unmerged')
          .split('\n')
          .map((line) => line.split('\t')[1]),
      ),
    ]
    for (const path of conflicts) {
      if (mobileGitPathPolicy(path) !== 1) continue
      assert.ok(
        status.changes.some((change) => change.path === path && change.conflict && change.staged),
        path,
      )
    }
    if (variant === 'directory-file-ours') {
      assert.ok(status.changes.some((change) => change.path === 'shape/added.md' && change.staged))
      const outside = join(base, 'status-outside')
      await mkdir(outside, { recursive: true })
      await writeFile(join(outside, 'added.md'), 'outside private bytes\n')
      await rename(join(root, 'shape'), join(root, 'original-shape'))
      await symlink(outside, join(root, 'shape'))
      await assert.rejects(copy.status())
      await rm(join(root, 'shape'))
      await rename(join(root, 'original-shape'), join(root, 'shape'))
    }
    await copy.abortMerge(retained.result.mergeId)
    await reclaimed(root)
  },
)

test.skipIf(!enabled).each(['HEAD.lock', 'refs/heads/main.lock'])(
  'cold abort replay preserves foreign %s and all recovery evidence until safe retry',
  async (path) => {
    const { root, ours } = await retainedFixture('retained-cold-lock-' + basename(path), 'text')
    const index = await readFile(join(root, '.git/index'))
    const retained = invoke(root, 'integrate', 0, { metadata: mergeMetadata })
    assert.equal(retained.error, null)
    invoke(root, 'abort', 86, {
      mergeId: retained.result.mergeId,
      mode: 'interrupt',
      occurrence: 1,
      phase: 'aborting',
    })
    const lock = join(root, '.git', path)
    await writeFile(lock, 'foreign writer lock\n')
    const before = await userState(root)
    const retainedEvidence = await evidence(root)
    const refused = invoke(root, 'recover')
    assert.notEqual(refused.error, null)
    assert.equal(refused.result, false)
    assert.deepEqual(await userState(root), before)
    assert.deepEqual(await evidence(root), retainedEvidence)
    assert.equal(await readFile(lock, 'utf8'), 'foreign writer lock\n')
    await rm(lock)
    assert.equal(invoke(root, 'recover').error, null)
    assert.equal(git(root, 'rev-parse', 'HEAD'), ours)
    assert.deepEqual(await readFile(join(root, '.git/index')), index)
    await absent(join(root, 'clean.md'))
    await reclaimed(root)
  },
)

test.skipIf(!enabled)(
  'abort holds witnessed head and branch locks across inverse working and index publication',
  async () => {
    const { root } = await retainedFixture('retained-abort-exclusion', 'text')
    const retained = invoke(root, 'integrate', 0, { metadata: mergeMetadata })
    assert.equal(retained.error, null)
    const owner = await hold(root, 'abort', {
      mergeId: retained.result.mergeId,
      phase: 'abort-index-displaced',
    })
    try {
      for (const path of ['HEAD.lock', 'refs/heads/main.lock', 'index.lock']) {
        await assert.rejects(
          writeFile(join(root, '.git', path), 'competing lock\n', { flag: 'wx' }),
          { code: 'EEXIST' },
        )
      }
    } finally {
      await owner.stop()
    }
    assert.equal(invoke(root, 'recover').error, null)
    await reclaimed(root)
  },
)

async function resolutionIndexTree(root) {
  const scratch = await mkdtemp(join(base, 'ack-index-'))
  const index = join(scratch, 'index')
  await cp(join(root, '.git/index'), index)
  return execFileSync('git', ['-C', root, 'write-tree'], {
    env: { ...env, GIT_INDEX_FILE: index },
    encoding: 'utf8',
  }).trim()
}

async function resolutionManifest(root, paths) {
  return Object.fromEntries(
    await Promise.all(
      paths.map(async (path) => {
        const mode = (await lstat(join(root, path))).mode & 0o100 ? 0o100755 : 0o100644
        return [path, { mode, oid: git(root, 'hash-object', '--no-filters', '--', path) }]
      }),
    ),
  )
}

test.skipIf(!enabled)(
  'retained inspection reads recorded sides and captures the full permitted result without publishing',
  async () => {
    const { root, oursFiles } = await retainedFixture('inspection', 'binary')
    const mergeId = invoke(root, 'integrate', 0, { metadata: mergeMetadata }).result.mergeId
    const recordedBinding = invoke(root, 'binding').result
    const binding = {
      remote: recordedBinding.remote,
      branch: recordedBinding.branch,
      nativeId: recordedBinding.nativeId,
    }
    const sideResponse = invoke(root, 'merge-read-side', 0, {
      identity: binding,
      mergeId,
      path: 'note.md',
      side: 'ours',
    })
    assert.equal(sideResponse.error, null)
    const side = sideResponse.result
    assert.equal(Buffer.from(side.bytes, 'base64').toString('hex'), '000302')
    const managed = workingCopy(root)
    assert.equal((await managed.inspectMerge()).id, mergeId)
    assert.deepEqual(
      (await managed.readMergeSide(mergeId, 'note.md', 'ours')).bytes,
      Uint8Array.from([0, 3, 2]),
    )
    for (const path of ['clean.md', 'unknown.md', 'local.md']) {
      const refused = invoke(root, 'merge-read-side', 0, {
        identity: binding,
        mergeId,
        path,
        side: 'base',
      })
      assert.notEqual(refused.error, null)
    }
    await writeFile(join(root, 'unrelated.md'), 'unrelated\n')
    await chmod(join(root, 'unrelated.md'), 0o755)
    const beforeHead = git(root, 'rev-parse', 'HEAD')
    const beforeIndex = await readFile(join(root, '.git/index'))
    const owned = await evidence(root)
    const working = await userState(root)
    const captured = invoke(root, 'merge-capture-result', 0, { identity: binding, mergeId })
    assert.equal(captured.error, null)
    const capture = captured.result
    assert.equal(capture.mergeId, mergeId)
    assert.deepEqual(await managed.captureMergeResult(mergeId), capture.entries)
    assert.deepEqual(
      capture.entries,
      await resolutionManifest(root, [...Object.keys(oursFiles), 'clean.md', 'unrelated.md']),
    )
    assert.deepEqual(await evidence(root), owned)
    assert.deepEqual(await userState(root), working)
    assert.ok(capture.entries['unrelated.md'])
    assert.equal(capture.entries['unrelated.md'].mode, 0o100755)
    assert.equal(git(root, 'rev-parse', 'HEAD'), beforeHead)
    assert.deepEqual(await readFile(join(root, '.git/index')), beforeIndex)
  },
)

async function inspectionFixture(name, variant = 'text') {
  const fixture = await retainedFixture(name, variant)
  const { root } = fixture
  const { mergeId } = invoke(root, 'integrate', 0, { metadata: mergeMetadata }).result
  const { remote, branch, nativeId } = invoke(root, 'binding').result
  return { ...fixture, mergeId, identity: { remote, branch, nativeId } }
}

test.skipIf(!enabled)(
  'capture records unresolved content without granting acknowledgment',
  async () => {
    const { root, mergeId, identity, oursFiles } = await inspectionFixture('inspection-unresolved')
    await writeFile(join(root, 'note.md'), '<<<<<<< ours\nleft\n=======\nright\n>>>>>>> theirs\n')
    await writeFile(join(root, '.env'), 'private bytes\n')
    const captured = invoke(root, 'merge-capture-result', 0, {
      mergeId,
      identity,
      protectedPath: join(root, '.env'),
    })
    assert.equal(captured.error, null)
    assert.equal(captured.protectedReads, 0)
    assert.deepEqual(
      captured.result.entries,
      await resolutionManifest(root, [...Object.keys(oursFiles), 'clean.md']),
    )
    assert.equal(invoke(root, 'merge-status').result.merge.acknowledgmentId, null)
    assert.notEqual(git(root, 'ls-files', '--unmerged'), '')
  },
)

test.skipIf(!enabled)(
  'capture authorizes all new files before reading any working bytes',
  async () => {
    const { root, mergeId, identity } = await inspectionFixture('inspection-authorization')
    await mkdir(join(root, 'new'))
    await writeFile(join(root, 'new/unrelated.md'), 'not yet authorized\n')
    const before = await userState(root)
    const owned = await evidence(root)
    const denied = invoke(root, 'merge-capture-result', 0, {
      mergeId,
      identity,
      denyPath: 'new/unrelated.md',
      protectedPath: join(root, 'note.md'),
    })
    assert.notEqual(denied.error, null)
    assert.equal(denied.protectedReads, 0)
    assert.deepEqual(await userState(root), before)
    assert.deepEqual(await evidence(root), owned)
  },
)

test.skipIf(!enabled)(
  'recorded side reads refuse content above the native byte budget',
  async () => {
    const { root, mergeId, identity } = await inspectionFixture(
      'inspection-oversized-side',
      'oversized-base',
    )
    assert.equal(invoke(root, 'merge-status').result.merge.id, mergeId)
    const refused = invoke(root, 'merge-read-side', 0, {
      mergeId,
      identity,
      path: 'note.md',
      side: 'base',
    })
    assert.notEqual(refused.error, null)
    assert.equal(refused.result, null)
  },
)

test.skipIf(!enabled)(
  'capture refuses an oversized permitted file before content access',
  async () => {
    const { root, mergeId, identity } = await inspectionFixture('inspection-oversized')
    await writeFile(join(root, 'large.md'), Buffer.alloc(16 * 1024 * 1024 + 1))
    const refused = invoke(root, 'merge-capture-result', 0, {
      mergeId,
      identity,
      protectedPath: join(root, 'note.md'),
    })
    assert.notEqual(refused.error, null)
    assert.equal(refused.protectedReads, 0)
  },
)

test.skipIf(!enabled).each(['hardlink', 'symlink', 'fifo', 'unreadable'])(
  'capture refuses a permitted %s without silently omitting it',
  async (kind) => {
    const { root, mergeId, identity } = await inspectionFixture(`inspection-${kind}`)
    const path = join(root, 'unrelated.md')
    if (kind === 'hardlink') await link(join(root, 'local.md'), path)
    if (kind === 'symlink') await symlink('local.md', path)
    if (kind === 'fifo') execFileSync('mkfifo', [path])
    if (kind === 'unreadable') {
      await writeFile(path, 'unreadable\n')
      await chmod(path, 0)
    }
    try {
      assert.notEqual(invoke(root, 'merge-capture-result', 0, { mergeId, identity }).error, null)
    } finally {
      if (kind === 'unreadable') await chmod(path, 0o600)
    }
  },
)

test.skipIf(!enabled).each(['addition', 'deletion', 'edit', 'ancestor', 'guard'])(
  'capture refuses a racing %s across authorization and capture',
  async (kind) => {
    const { root, mergeId, identity } = await inspectionFixture(`inspection-race-${kind}`)
    await mkdir(join(root, 'nested'))
    await writeFile(join(root, 'nested/file.md'), 'original\n')
    const outside = `${root}-outside`
    await mkdir(outside)
    await writeFile(join(outside, 'file.md'), 'private bytes\n')
    const mutation = {
      trigger: 'nested/file.md',
      when: kind === 'ancestor' ? 'metadata' : 'content',
      kind: kind === 'ancestor' ? 'swap' : kind === 'deletion' ? 'delete' : 'write',
      path:
        kind === 'ancestor'
          ? 'nested'
          : kind === 'addition'
            ? 'added.md'
            : kind === 'guard'
              ? '.git/refs/remotes/origin/main'
              : 'nested/file.md',
      target: outside,
    }
    const refused = invoke(root, 'merge-capture-result', 0, {
      mergeId,
      identity,
      mutation,
      protectedPath: join(outside, 'file.md'),
    })
    assert.notEqual(refused.error, null)
    assert.equal(refused.protectedReads, 0)
    assert.equal(invoke(root, 'pending').result, false)
  },
)

test.skipIf(!enabled).each(['merge-read-side', 'merge-capture-result'])(
  '%s refuses stale bindings, merge ids, guarded refs, native lease and recovery',
  async (action) => {
    const { root, mergeId, identity, baseOid } = await inspectionFixture(
      `inspection-admission-${action}`,
    )
    const request = { mergeId, identity, path: 'note.md', side: 'ours' }
    for (const options of [
      { ...request, mergeId: '00000000-0000-4000-8000-000000000000' },
      { ...request, identity: { ...identity, nativeId: '00000000-0000-4000-8000-000000000000' } },
    ])
      assert.notEqual(invoke(root, action, 0, options).error, null)
    const owner = await hold(root, action, { ...request, phase: 'inspection-authorization' })
    try {
      const alias = `${root}-lease-alias`
      await symlink(root, alias)
      assert.notEqual(invoke(alias, action, 0, request).error, null)
    } finally {
      await owner.stop()
    }
    const incoming = git(root, 'rev-parse', 'refs/remotes/origin/main')
    git(root, 'update-ref', 'refs/remotes/origin/main', baseOid)
    assert.notEqual(invoke(root, action, 0, request).error, null)
    git(root, 'update-ref', 'refs/remotes/origin/main', incoming)
    const pending = await inspectionFixture(`inspection-recovery-${action}`)
    interrupt(pending.root, 'abort', { mergeId: pending.mergeId, phase: 'aborting' })
    const before = await userState(pending.root)
    const owned = await evidence(pending.root)
    assert.notEqual(
      invoke(pending.root, action, 0, {
        ...request,
        mergeId: pending.mergeId,
        identity: pending.identity,
      }).error,
      null,
    )
    assert.deepEqual(await userState(pending.root), before)
    assert.deepEqual(await evidence(pending.root), owned)
    assert.equal(invoke(pending.root, 'pending').result, true)
  },
)

test
  .skipIf(!enabled)
  .each(['add-add', 'modify-delete', 'directory-file-ours', 'rename-rename', 'empty-side'])(
  'side reads preserve the recorded %s stages including genuine absence',
  async (variant) => {
    const { root, mergeId, identity } = await inspectionFixture(
      `inspection-stages-${variant}`,
      variant,
    )
    const conflicts = invoke(root, 'merge-status').result.merge.conflicts
    for (const conflict of conflicts) {
      const path = Object.values(conflict).find(Boolean).path
      const matches = conflicts.filter((record) =>
        Object.values(record).some((entry) => entry?.path === path),
      )
      for (const side of ['base', 'ours', 'theirs']) {
        const response = invoke(root, 'merge-read-side', 0, { mergeId, identity, path, side })
        if (matches.length > 1) {
          assert.notEqual(response.error, null)
          continue
        }
        assert.equal(response.error, null)
        const entry = conflict[side]
        assert.equal(response.result.present, entry !== null)
        if (entry) {
          assert.equal(response.result.oid, entry.oid)
          assert.equal(response.result.mode, entry.mode)
          assert.equal(response.result.path, entry.path)
          assert.deepEqual(
            Buffer.from(response.result.bytes, 'base64'),
            execFileSync('git', ['-C', root, 'cat-file', 'blob', entry.oid], { env }),
          )
        }
      }
    }
  },
)

test.skipIf(!enabled)(
  'explicit acknowledgment publishes the chosen index without advancing HEAD, and remains abortable',
  async () => {
    const { root, ours, oursFiles } = await retainedFixture('ack-text', 'text')
    const mergeId = invoke(root, 'integrate', 0, { metadata: mergeMetadata }).result.mergeId
    await writeFile(join(root, 'note.md'), 'chosen\n=======\nordinary Markdown\n')
    await chmod(join(root, 'note.md'), 0o644)
    const entries = await resolutionManifest(root, [...Object.keys(oursFiles), 'clean.md'])
    const copy = workingCopy(root)
    const receipt = await copy.acknowledgeMerge(mergeId, entries)
    assert.match(receipt.acknowledgmentId, /^[0-9a-f-]{36}$/i)
    assert.equal(receipt.mergeId, mergeId)
    assert.equal(git(root, 'ls-files', '--unmerged'), '')
    assert.equal(await resolutionIndexTree(root), receipt.resultTreeOID)
    assert.equal(git(root, 'rev-parse', 'HEAD'), ours)
    assert.equal(invoke(root, 'pending').result, false)
    assert.notEqual(invoke(root, 'tree').error, null)
    assert.notEqual(invoke(root, 'commit').error, null)
    assert.deepEqual(await workingCopy(root).acknowledgeMerge(mergeId, entries), receipt)
    await writeFile(join(root, 'unrelated.md'), 'keep\n')
    git(root, 'add', '--', 'unrelated.md')
    await copy.abortMerge(mergeId)
    assert.equal(git(root, 'show', ':note.md'), 'ours')
    assert.equal(await readFile(join(root, 'note.md'), 'utf8'), 'ours\n')
    assert.ok((await lstat(join(root, 'note.md'))).mode & 0o100)
    assert.equal(git(root, 'diff', '--cached', '--name-only'), 'unrelated.md')
    await assert.rejects(copy.acknowledgeMerge(mergeId, entries))
  },
)

test
  .skipIf(!enabled)
  .each([
    'binary',
    'add-add',
    'modify-delete',
    'directory-file-ours',
    'directory-file-theirs',
    'rename-rename',
    'empty',
  ])('acknowledges and aborts the selected %s result', async (variant) => {
  const { root, ours, oursFiles } = await retainedFixture(
    `ack-${variant}`,
    variant === 'empty' ? 'text' : variant,
  )
  const result = invoke(root, 'integrate', 0, { metadata: mergeMetadata }).result
  assert.equal(result.outcome, 'retained-conflict')
  const paths = new Set([...Object.keys(oursFiles), 'clean.md'])
  const block = '<<<<<<< ours\nleft\n=======\nright\n>>>>>>> theirs\n'
  if (variant === 'binary') {
    await writeFile(join(root, 'note.md'), Buffer.concat([Buffer.from([0]), Buffer.from(block)]))
  } else if (variant === 'add-add') {
    await writeFile(join(root, 'added.md'), 'selected addition\n')
    git(root, 'add', '--', 'added.md')
  } else if (variant === 'modify-delete') {
    await rm(join(root, 'note.md'))
    paths.delete('note.md')
  } else if (variant.startsWith('directory-file')) {
    await rm(join(root, 'shape'), { recursive: true })
    for (const path of paths) if (path === 'shape' || path.startsWith('shape/')) paths.delete(path)
    const path = variant === 'directory-file-ours' ? 'shape/chosen.md' : 'shape'
    await mkdir(dirname(join(root, path)), { recursive: true })
    await writeFile(join(root, path), 'selected shape\n')
    paths.add(path)
  } else if (variant === 'rename-rename') {
    await rm(join(root, 'ours-name.md'))
    paths.delete('ours-name.md')
    await writeFile(join(root, 'chosen-name.md'), 'chosen\n')
    paths.add('chosen-name.md')
  } else {
    for (const path of paths) await rm(join(root, path))
    paths.clear()
  }
  const entries = await resolutionManifest(root, [...paths])
  const copy = workingCopy(root)
  if (variant === 'directory-file-theirs') {
    const denied = invoke(root, 'acknowledge', 0, {
      mergeId: result.mergeId,
      resultEntries: entries,
      denyPath: 'shape/base.md',
      protectedPath: join(root, 'shape'),
    })
    assert.notEqual(denied.error, null)
    assert.equal(denied.protectedReads, 0)
  }
  const receipt = await copy.acknowledgeMerge(result.mergeId, entries)
  const indexed = git(root, 'ls-files', '--stage')
    .split('\n')
    .filter(Boolean)
    .map((line) => {
      const [metadata, path] = line.split('\t')
      const [mode, oid, stage] = metadata.split(' ')
      assert.equal(stage, '0')
      return [path, { mode: Number.parseInt(mode, 8), oid }]
    })
  assert.deepEqual(Object.fromEntries(indexed), entries)
  assert.equal(await resolutionIndexTree(root), receipt.resultTreeOID)
  await copy.abortMerge(result.mergeId)
  assert.equal(git(root, 'rev-parse', 'HEAD'), ours)
  assert.equal(git(root, 'status', '--porcelain', '--untracked-files=all'), '')
})

test.skipIf(!enabled)(
  'abort preserves a pre-existing untracked file outside the merge inventory',
  async () => {
    const { root, ours } = await retainedFixture('ack-preexisting-draft', 'text')
    const draft = Buffer.from('draft before integration\n')
    const draftPath = join(root, 'draft.md')
    await writeFile(draftPath, draft, { mode: 0o640 })
    const indexBefore = await readFile(join(root, '.git/index'))
    const result = invoke(root, 'integrate', 0, { metadata: mergeMetadata }).result
    const paths = ['note.md', 'merged.md', 'local.md', 'clean.md', 'draft.md']
    const copy = workingCopy(root)
    const entries = await resolutionManifest(root, paths)
    await copy.acknowledgeMerge(result.mergeId, entries)
    await copy.abortMerge(result.mergeId)
    assert.deepEqual(await readFile(draftPath), draft)
    assert.equal((await lstat(draftPath)).mode & 0o777, 0o640)
    assert.equal(git(root, 'rev-parse', 'HEAD'), ours)
    assert.deepEqual(await readFile(join(root, '.git/index')), indexBefore)
  },
)

test.skipIf(!enabled)(
  'refuses incorrect, unconsented, or protected resolutions without changing working or Git state',
  async () => {
    const { root, oursFiles } = await retainedFixture('ack-refusal', 'text')
    const mergeId = invoke(root, 'integrate', 0, { metadata: mergeMetadata }).result.mergeId
    const paths = [...Object.keys(oursFiles), 'clean.md']
    const copy = workingCopy(root)
    await writeFile(
      join(root, 'note.md'),
      '<<<<<<< ours\nleft\n||||||| base\nbase\n=======\nright\n>>>>>>> theirs\n',
    )
    const markers = await resolutionManifest(root, paths)
    const before = await evidence(root)
    await assert.rejects(copy.acknowledgeMerge(mergeId, markers))
    assert.deepEqual(await evidence(root), before)
    await writeFile(join(root, 'note.md'), 'resolved\n')
    git(root, 'add', '-A')
    assert.equal(git(root, 'ls-files', '--unmerged'), '')
    assert.notEqual(invoke(root, 'commit').error, null)
    const entries = await resolutionManifest(root, paths)
    const { 'note.md': note, ...omitted } = entries
    const binding = invoke(root, 'binding').result
    const request = { mergeId, resultEntries: entries }
    const staged = await evidence(root)
    for (const options of [
      { ...request, mergeId: '00000000-0000-4000-8000-000000000000' },
      {
        ...request,
        identity: {
          remote: binding.remote,
          branch: binding.branch,
          nativeId: '00000000-0000-4000-8000-000000000000',
        },
      },
      { ...request, resultEntries: omitted },
      { ...request, resultEntries: { ...entries, 'note.md': { ...note, mode: 0o100644 } } },
      { ...request, resultEntries: { ...entries, 'note.md': { ...note, oid: '0'.repeat(40) } } },
      { ...request, denyPath: 'note.md', protectedPath: join(root, 'note.md') },
    ]) {
      const refused = invoke(root, 'acknowledge', 0, options)
      assert.notEqual(refused.error, null)
      if (options.protectedPath) assert.equal(refused.protectedReads, 0)
      assert.deepEqual(await evidence(root), staged)
      assert.equal(invoke(root, 'pending').result, false)
    }
    await writeFile(join(root, '.env'), 'private bytes\n')
    const privateEntry = await resolutionManifest(root, ['.env'])
    const protectedResult = invoke(root, 'acknowledge', 0, {
      ...request,
      resultEntries: { ...entries, ...privateEntry },
      protectedPath: join(root, '.env'),
    })
    assert.notEqual(protectedResult.error, null)
    assert.equal(protectedResult.protectedReads, 0)
    const lock = join(root, '.git/refs/heads/main.lock')
    await writeFile(lock, 'foreign lock')
    await assert.rejects(copy.acknowledgeMerge(mergeId, entries))
    assert.equal(await readFile(lock, 'utf8'), 'foreign lock')
    await rm(lock)
    const transaction = dirname(await manifestPath(root))
    await writeFile(join(transaction, 'foreign-child'), 'foreign bytes')
    const unknown = invoke(root, 'acknowledge', 0, {
      ...request,
      protectedPath: join(transaction, 'foreign-child'),
    })
    assert.notEqual(unknown.error, null)
    assert.equal(unknown.protectedReads, 0)
    assert.equal(await readFile(join(transaction, 'foreign-child'), 'utf8'), 'foreign bytes')
    await rm(join(transaction, 'foreign-child'))
    await workingCopy(root, join(root, '.env')).acknowledgeMerge(mergeId, entries)
    assert.equal(await readFile(join(root, '.env'), 'utf8'), 'private bytes\n')
  },
)

test
  .skipIf(!enabled)
  .each([
    'acknowledging',
    'acknowledgment-index-displaced',
    'acknowledgment-index-published',
    'acknowledgment-cleanup',
  ])('cold acknowledgment replay after %s never republishes working files', async (phase) => {
  const { root, ours, oursFiles } = await retainedFixture(`ack-recovery-${phase}`, 'text')
  const mergeId = invoke(root, 'integrate', 0, { metadata: mergeMetadata }).result.mergeId
  await writeFile(join(root, 'note.md'), 'chosen resolution\n')
  const resultEntries = await resolutionManifest(root, [...Object.keys(oursFiles), 'clean.md'])
  interrupt(root, 'acknowledge', { mergeId, resultEntries, phase })
  assert.equal(invoke(root, 'pending').result, true)
  await writeFile(join(root, 'note.md'), 'later user work\n')
  assert.equal(invoke(root, 'recover').error, null)
  assert.equal(invoke(root, 'pending').result, false)
  assert.equal(git(root, 'rev-parse', 'HEAD'), ours)
  assert.equal(git(root, 'show', ':note.md'), 'chosen resolution')
  assert.equal(await readFile(join(root, 'note.md'), 'utf8'), 'later user work\n')
  const copy = workingCopy(root)
  const newer = await evidence(root)
  await assert.rejects(copy.acknowledgeMerge(mergeId, resultEntries))
  assert.deepEqual(await evidence(root), newer)
  await assert.rejects(copy.abortMerge(mergeId))
  assert.deepEqual(await evidence(root), newer)
  await writeFile(join(root, 'note.md'), 'chosen resolution\n')
  assert.equal(
    (await copy.acknowledgeMerge(mergeId, resultEntries)).resultTreeOID,
    await resolutionIndexTree(root),
  )
  await copy.abortMerge(mergeId)
  assert.equal(git(root, 'status', '--porcelain'), '')
})

test.skipIf(!enabled)(
  'acknowledged abort refuses newer index work even when ours was acknowledged unchanged',
  async () => {
    const { root, oursFiles } = await retainedFixture('ack-overlap-index', 'text')
    const mergeId = invoke(root, 'integrate', 0, { metadata: mergeMetadata }).result.mergeId
    const copy = workingCopy(root)
    await copy.acknowledgeMerge(
      mergeId,
      await resolutionManifest(root, [...Object.keys(oursFiles), 'clean.md']),
    )
    const blob = gitInput(root, 'staged later\n', 'hash-object', '-w', '--stdin')
    git(root, 'update-index', '--cacheinfo', `100755,${blob},note.md`)
    const newer = await evidence(root)
    await assert.rejects(copy.abortMerge(mergeId))
    assert.deepEqual(await evidence(root), newer)
    assert.equal(invoke(root, 'pending').result, false)
    assert.equal(git(root, 'show', ':note.md'), 'staged later')
  },
)

test.skipIf(!enabled)(
  'a crash before acknowledgment intent leaves the conflicted index and permits a fresh choice',
  async () => {
    const { root, oursFiles } = await retainedFixture('ack-before-intent', 'text')
    const mergeId = invoke(root, 'integrate', 0, { metadata: mergeMetadata }).result.mergeId
    const paths = [...Object.keys(oursFiles), 'clean.md']
    const index = await readFile(join(root, '.git/index'))
    await writeFile(join(root, 'note.md'), 'first choice\n')
    const first = await resolutionManifest(root, paths)
    interrupt(root, 'acknowledge', { mergeId, resultEntries: first, phase: 'artifact-ready' })
    await writeFile(join(root, 'note.md'), 'second choice\n')
    assert.equal(invoke(root, 'recover').error, null)
    assert.equal(invoke(root, 'pending').result, false)
    assert.deepEqual(await readFile(join(root, '.git/index')), index)
    assert.equal(await readFile(join(root, 'note.md'), 'utf8'), 'second choice\n')
    const copy = workingCopy(root)
    await assert.rejects(copy.acknowledgeMerge(mergeId, first))
    await copy.acknowledgeMerge(mergeId, await resolutionManifest(root, paths))
    assert.equal(git(root, 'show', ':note.md'), 'second choice')
  },
)

test.skipIf(!enabled)(
  'cold abort of an acknowledged result restores the original checkout and preserves unrelated staging',
  async () => {
    const { root, ours, oursFiles } = await retainedFixture('ack-abort-recovery', 'text')
    const mergeId = invoke(root, 'integrate', 0, { metadata: mergeMetadata }).result.mergeId
    await writeFile(join(root, 'note.md'), 'chosen resolution\n')
    await workingCopy(root).acknowledgeMerge(
      mergeId,
      await resolutionManifest(root, [...Object.keys(oursFiles), 'clean.md']),
    )
    await writeFile(join(root, 'unrelated.md'), 'keep me\n')
    git(root, 'add', '--', 'unrelated.md')
    interrupt(root, 'abort', { mergeId, phase: 'abort-index-displaced' })
    assert.equal(invoke(root, 'pending').result, true)
    assert.equal(invoke(root, 'recover').error, null)
    assert.equal(invoke(root, 'merge-status').result.merge, null)
    assert.equal(git(root, 'rev-parse', 'HEAD'), ours)
    assert.equal(await readFile(join(root, 'note.md'), 'utf8'), 'ours\n')
    assert.equal(git(root, 'status', '--porcelain'), 'A  unrelated.md')
  },
)

test
  .skipIf(!enabled)
  .each([
    'text',
    'binary',
    'add-add',
    'modify-delete',
    'delete-modify',
    'directory-file-ours',
    'directory-file-theirs',
    'rename-rename',
    'empty',
  ])('completes the acknowledged %s result with exact ordered parents', async (variant) => {
  const { root, ours, theirs, oursFiles } = await retainedFixture(
    `complete-${variant}`,
    variant === 'empty' ? 'text' : variant,
  )
  const { mergeId } = invoke(root, 'integrate', 0, { metadata: mergeMetadata }).result
  const paths = new Set([...Object.keys(oursFiles), 'clean.md'])
  if (variant === 'text' || variant === 'empty') {
    for (const path of paths) await rm(join(root, path))
    paths.clear()
    if (variant === 'text')
      for (const path of Object.keys(oursFiles)) {
        await writeFile(join(root, path), oursFiles[path])
        if (path === 'note.md') await chmod(join(root, path), 0o755)
        paths.add(path)
      }
  } else if (variant === 'binary') {
    await writeFile(join(root, 'note.md'), Buffer.from([0, 7, 255]))
    await chmod(join(root, 'note.md'), 0o755)
  } else if (variant === 'modify-delete') {
    await rm(join(root, 'note.md'))
    paths.delete('note.md')
  } else if (variant === 'delete-modify') {
    await writeFile(join(root, 'note.md'), 'selected restored content\n')
    paths.add('note.md')
  } else if (variant.startsWith('directory-file')) {
    await rm(join(root, 'shape'), { recursive: true })
    for (const path of paths) if (path === 'shape' || path.startsWith('shape/')) paths.delete(path)
    const path = variant === 'directory-file-ours' ? 'shape/chosen.md' : 'shape'
    await mkdir(dirname(join(root, path)), { recursive: true })
    await writeFile(join(root, path), 'selected shape\n')
    paths.add(path)
  }
  const copy = workingCopy(root)
  const entries = await resolutionManifest(root, [...paths])
  const { acknowledgmentId, resultTreeOID } = await copy.acknowledgeMerge(mergeId, entries)
  if (variant === 'text') assert.equal(resultTreeOID, git(root, 'rev-parse', `${ours}^{tree}`))
  const priorLogs = await Promise.all(
    ['logs/HEAD', 'logs/refs/heads/main'].map((path) => readFile(join(root, '.git', path), 'utf8')),
  )
  await writeFile(join(root, '.env'), 'protected fixture\n')
  const result = await workingCopy(root, join(root, '.env')).completeMerge(
    mergeId,
    acknowledgmentId,
    mergeMetadata,
  )
  assert.deepEqual(result, {
    outcome: 'completed',
    treeOID: resultTreeOID,
    branch: 'main',
    commitOID: git(root, 'rev-parse', 'HEAD'),
    parentOIDs: [ours, theirs],
  })
  assert.equal(
    git(root, 'show', '-s', '--format=%P%n%T%n%s', 'HEAD'),
    `${ours} ${theirs}\n${resultTreeOID}\n${mergeMetadata.message}`,
  )
  const expected = Object.entries(entries).sort(([a], [b]) => a.localeCompare(b))
  const tree = git(root, 'ls-tree', '-r', 'HEAD')
    .split('\n')
    .filter(Boolean)
    .map((line) => {
      const [image, path] = line.split('\t')
      const [mode, type, oid] = image.split(' ')
      assert.equal(type, 'blob')
      return [path, { mode: Number.parseInt(mode, 8), oid }]
    })
  assert.deepEqual(tree, expected)
  assert.equal(git(root, 'ls-files', '--unmerged'), '')
  assert.equal(await resolutionIndexTree(root), resultTreeOID)
  assert.equal(git(root, 'rev-parse', 'refs/remotes/origin/main'), theirs)
  assert.equal(await readFile(join(root, '.env'), 'utf8'), 'protected fixture\n')
  for (const [i, path] of ['logs/HEAD', 'logs/refs/heads/main'].entries()) {
    const after = await readFile(join(root, '.git', path), 'utf8')
    assert.ok(after.startsWith(priorLogs[i]))
    const appended = after.slice(priorLogs[i].length).trim().split('\n')
    assert.equal(appended.length, 1)
    assert.ok(appended[0].startsWith(`${ours} ${result.commitOID} `))
  }
  assert.equal((await copy.status()).merge, null)
  await copy.abortMerge(mergeId)
  assert.equal(git(root, 'rev-parse', 'HEAD'), result.commitOID)
  await reclaimed(root)
})

async function acknowledgedCompletion(name) {
  const fixture = await retainedFixture(name, 'text')
  const { root, oursFiles } = fixture
  const { mergeId } = invoke(root, 'integrate', 0, { metadata: mergeMetadata }).result
  const copy = workingCopy(root)
  const conflicted = await readFile(join(root, '.git/index'))
  const entries = await resolutionManifest(root, [...Object.keys(oursFiles), 'clean.md'])
  const { acknowledgmentId, resultTreeOID } = await copy.acknowledgeMerge(mergeId, entries)
  return {
    ...fixture,
    copy,
    mergeId,
    acknowledgmentId,
    resultTreeOID,
    conflicted,
    metadata: mergeMetadata,
  }
}

test.skipIf(!enabled).each(['retry', 'abort', 'resume'])(
  'recovering an interrupted completion safely supports %s',
  async (resolution) => {
    const { root, copy, mergeId, acknowledgmentId, metadata, ours, theirs, resultTreeOID } =
      await acknowledgedCompletion(`completion-recovery-${resolution}`)
    const request = { mergeId, acknowledgmentId, metadata }
    const afterRef = resolution === 'resume'
    const logs = ['logs/HEAD', 'logs/refs/heads/main'].map((path) => join(root, '.git', path))
    const priorLogs = await Promise.all(logs.map((path) => readFile(path, 'utf8')))
    const phase = afterRef ? 'commit-ref-published' : 'merge-completion-prepared'
    assert.equal(interrupt(root, 'complete', { ...request, phase }).phase, phase)
    assert.equal(invoke(root, 'pending').result, true)
    const recorded = git(root, 'rev-parse', 'HEAD')
    assert.equal(recorded === ours, !afterRef)
    const acknowledgedIndex = await readFile(join(root, '.git/index'))
    if (afterRef) await writeFile(join(root, 'note.md'), 'newer working content\n')
    assert.equal(
      interrupt(root, 'recover', { phase: 'merge-completion-recovering' }).phase,
      'merge-completion-recovering',
    )
    const replayPhase = afterRef ? 'commit-index-published' : 'commit-lock-retired'
    assert.equal(interrupt(root, 'recover', { phase: replayPhase }).phase, replayPhase)
    assert.equal(invoke(root, 'merge-status').result.merge.id, mergeId)
    assert.equal(invoke(root, 'recover').error, null)
    assert.equal(invoke(root, 'recover').error, null)
    assert.deepEqual(await readFile(join(root, '.git/index')), acknowledgedIndex)
    if (afterRef) {
      assert.equal(git(root, 'rev-parse', 'HEAD'), recorded)
      assert.equal(
        git(root, 'show', '-s', '--format=%P%n%T', 'HEAD'),
        `${ours} ${theirs}\n${resultTreeOID}`,
      )
      assert.equal(await readFile(join(root, 'note.md'), 'utf8'), 'newer working content\n')
      for (const [i, path] of logs.entries()) {
        const log = await readFile(path, 'utf8')
        assert.ok(log.startsWith(priorLogs[i]))
        const appended = log.slice(priorLogs[i].length).trim().split('\n')
        assert.equal(appended.length, 1)
        assert.ok(appended[0].startsWith(`${ours} ${recorded} `))
      }
      assert.equal((await copy.status()).merge, null)
    } else {
      assert.equal((await copy.status()).merge.id, mergeId)
      assert.equal(git(root, 'rev-parse', 'HEAD'), ours)
      if (resolution === 'retry') {
        assert.equal(
          (await copy.completeMerge(mergeId, acknowledgmentId, metadata)).treeOID,
          resultTreeOID,
        )
      } else {
        await copy.abortMerge(mergeId)
        assert.equal(git(root, 'rev-parse', 'HEAD'), ours)
        await absent(join(root, 'clean.md'))
      }
    }
    await reclaimed(root)
  },
)

test
  .skipIf(!enabled)
  .each([
    'wrong acknowledgment',
    'wrong merge',
    'mode',
    'markers',
    'unsafe content',
    'working inode',
    'index inode',
    'index stages',
    'new staging',
    'ours',
    'incoming',
    'base object',
    'result tree',
    'checkout identity',
    'foreign lock',
    'unknown child',
    'denied input',
  ])('refuses completion with %s without mutating checkout or evidence', async (variant) => {
  const { root, mergeId, acknowledgmentId, metadata, conflicted, baseOid, resultTreeOID } =
    await acknowledgedCompletion(`completion-refusal-${variant}`)
  const options = { mergeId, acknowledgmentId, metadata }
  const bogus = '00000000-0000-4000-8000-000000000003'
  if (variant === 'wrong acknowledgment') options.acknowledgmentId = bogus
  if (variant === 'wrong merge') options.mergeId = bogus
  if (variant === 'mode') await chmod(join(root, 'note.md'), 0o644)
  if (variant === 'markers')
    await writeFile(join(root, 'note.md'), '<<<<<<< HEAD\nours\n=======\ntheirs\n>>>>>>> theirs\n')
  if (variant === 'unsafe content') {
    await writeFile(join(root, '.env'), 'protected fixture\n')
    await rm(join(root, 'note.md'))
    await symlink('.env', join(root, 'note.md'))
    options.protectedPath = join(root, '.env')
  }
  if (variant === 'working inode' || variant === 'index inode') {
    const path = join(root, variant === 'working inode' ? 'note.md' : '.git/index')
    await cp(path, `${path}.replacement`, { preserveTimestamps: true })
    await rename(`${path}.replacement`, path)
  }
  if (variant === 'index stages') await writeFile(join(root, '.git/index'), conflicted)
  if (variant === 'new staging') {
    await writeFile(join(root, 'staged.md'), 'foreign staging\n')
    git(root, 'add', 'staged.md')
  }
  if (variant === 'ours') git(root, 'update-ref', 'refs/heads/main', baseOid)
  if (variant === 'incoming') git(root, 'update-ref', 'refs/remotes/origin/main', baseOid)
  if (variant === 'base object' || variant === 'result tree') {
    const oid = variant === 'base object' ? baseOid : resultTreeOID
    const object = join(root, '.git/objects', oid.slice(0, 2), oid.slice(2))
    await chmod(object, 0o644)
    await writeFile(object, 'corrupted object\n')
  }
  if (variant === 'checkout identity')
    options.identity = { ...invoke(root, 'binding').result, nativeId: bogus }
  if (variant === 'foreign lock')
    await writeFile(join(root, '.git/refs/remotes/origin/main.lock'), 'foreign lock\n')
  if (variant === 'unknown child') {
    const [directory] = await readdir(join(root, '.git/holi-integration'))
    await writeFile(join(root, '.git/holi-integration', directory, 'foreign'), 'foreign evidence\n')
  }
  if (variant === 'denied input') {
    options.denyPath = 'note.md'
    const [directory] = await readdir(join(root, '.git/holi-integration'))
    options.protectedPath = join(root, '.git/holi-integration', directory, 'target-index')
  }
  const prior = await userState(root)
  const owned = await evidence(root)
  const refused = invoke(root, 'complete', 0, options)
  assert.notEqual(refused.error, null)
  if (options.protectedPath) assert.equal(refused.protectedReads, 0)
  assert.deepEqual(await userState(root), prior)
  assert.deepEqual(await evidence(root), owned)
  assert.equal(invoke(root, 'pending').result, false)
})

test.skipIf(!enabled)('completion refuses a retained merge with no acknowledgment', async () => {
  const { root, ours } = await retainedFixture('complete-no-ack', 'text')
  const { mergeId } = invoke(root, 'integrate', 0, { metadata: mergeMetadata }).result
  const copy = workingCopy(root)
  await assert.rejects(
    copy.completeMerge(mergeId, '00000000-0000-4000-8000-000000000003', mergeMetadata),
  )
  await copy.abortMerge(mergeId)
  assert.equal(git(root, 'rev-parse', 'HEAD'), ours)
  await reclaimed(root)
})

test.skipIf(!enabled)(
  'completion holds the native mutation lease across an aliased recovery attempt',
  async () => {
    const { root, mergeId, acknowledgmentId, metadata, copy, ours } =
      await acknowledgedCompletion('completion-alias')
    const alias = `${root}-alias`
    await symlink(root, alias)
    const owner = await hold(root, 'complete', {
      mergeId,
      acknowledgmentId,
      metadata,
      phase: 'merge-completion-prepared',
    })
    try {
      await assert.rejects(workingCopy(alias).abortMerge(mergeId))
      assert.equal(git(root, 'rev-parse', 'HEAD'), ours)
    } finally {
      await owner.stop()
    }
    assert.equal(invoke(root, 'recover').error, null)
    await copy.abortMerge(mergeId)
    await reclaimed(root)
  },
)

test.skipIf(!enabled)(
  'post-ref completion recovery does not overwrite a foreign ref or retire its evidence',
  async () => {
    const { root, ours, mergeId, acknowledgmentId, metadata } =
      await acknowledgedCompletion('completion-foreign-ref')
    assert.equal(
      interrupt(root, 'complete', {
        mergeId,
        acknowledgmentId,
        metadata,
        phase: 'commit-ref-published',
      }).phase,
      'commit-ref-published',
    )
    await writeFile(join(root, '.git/refs/heads/main'), `${ours}\n`)
    const prior = await userState(root)
    const owned = await evidence(root)
    assert.notEqual(invoke(root, 'recover').error, null)
    assert.deepEqual(await userState(root), prior)
    assert.deepEqual(await evidence(root), owned)
    assert.equal(invoke(root, 'pending').result, true)
  },
)

test.skipIf(!enabled).each([false, true])(
  'acknowledgment refuses an in-place source edit after displacement (renewal: %s)',
  async (renewal) => {
    const { root, ours, oursFiles } = await retainedFixture(`ack-source-edit-${renewal}`, 'text')
    const { mergeId } = invoke(root, 'integrate', 0, { metadata: mergeMetadata }).result
    const paths = [...Object.keys(oursFiles), 'clean.md']
    const copy = workingCopy(root)
    if (renewal) await copy.acknowledgeMerge(mergeId, await resolutionManifest(root, paths))
    const index = await readFile(join(root, '.git/index'))
    await writeFile(join(root, 'note.md'), 'new choice\n')
    const resultEntries = await resolutionManifest(root, paths)
    const owner = await hold(root, 'acknowledge', {
      phase: 'acknowledgment-index-displaced',
      mergeId,
      resultEntries,
    })
    try {
      const area = join(root, '.git/holi-integration', `txn-${mergeId}`)
      const source = (await readdir(area)).find((name) => name.startsWith('abort-source-'))
      assert.ok(source)
      const image = await readFile(join(area, source))
      await writeFile(join(area, source), Buffer.alloc(image.length, 0x58))
      assert.equal((await owner.stop('SIGUSR1')).code, 0)
      await absent(join(root, '.git/index'))
      assert.equal(invoke(root, 'pending').result, true)
      assert.notEqual(invoke(root, 'recover').error, null)
      await absent(join(root, '.git/index'))
      assert.deepEqual(await readFile(join(area, 'abort-displaced-index')), index)
      await writeFile(join(area, source), image)
      assert.equal(invoke(root, 'recover').error, null)
      assert.equal(git(root, 'rev-parse', 'HEAD'), ours)
      assert.equal(git(root, 'show', ':note.md'), 'new choice')
      await copy.abortMerge(mergeId)
      await reclaimed(root)
    } finally {
      await owner.stop()
    }
  },
)

test.skipIf(!enabled)(
  'fresh full consent can replace bytes, modes, paths and deletions',
  async () => {
    const { root, ours, mergeId, acknowledgmentId, metadata, copy, oursFiles } =
      await acknowledgedCompletion('renew-resolution')
    const paths = [...Object.keys(oursFiles), 'clean.md']
    const original = await resolutionManifest(root, paths)
    await writeFile(join(root, 'note.md'), 'renewed\n')
    await chmod(join(root, 'note.md'), 0o644)
    await rename(join(root, 'local.md'), join(root, 'renamed.md'))
    await rm(join(root, 'clean.md'))
    const declared = await resolutionManifest(root, ['merged.md', 'note.md', 'renamed.md'])
    const before = await userState(root)
    const oldEvidence = await evidence(root)
    await assert.rejects(copy.acknowledgeMerge(mergeId, original))
    await assert.rejects(copy.acknowledgeMerge(mergeId, { 'note.md': declared['note.md'] }))
    assert.deepEqual(await userState(root), before)
    assert.deepEqual(await evidence(root), oldEvidence)
    const renewed = await copy.acknowledgeMerge(mergeId, declared)
    assert.notEqual(renewed.acknowledgmentId, acknowledgmentId)
    assert.notEqual(renewed.resultTreeOID, null)
    assert.equal(await resolutionIndexTree(root), renewed.resultTreeOID)
    assert.equal(git(root, 'rev-parse', 'HEAD'), ours)
    assert.equal(git(root, 'ls-files'), 'merged.md\nnote.md\nrenamed.md')
    assert.match(git(root, 'ls-files', '--stage', '--', 'note.md'), /^100644 /)
    await assert.rejects(copy.completeMerge(mergeId, acknowledgmentId, metadata))
    assert.deepEqual(await copy.acknowledgeMerge(mergeId, declared), renewed)
    await copy.abortMerge(mergeId)
    assert.equal(git(root, 'status', '--porcelain'), '')
    await reclaimed(root)
  },
)

test.skipIf(!enabled).each(['artifact-ready', 'acknowledgment-index-displaced', 'lock-retired'])(
  'renewal interrupted at %s retains witnessed consent and does not overwrite external staging',
  async (phase) => {
    const { root, mergeId, acknowledgmentId, metadata, copy, oursFiles } =
      await acknowledgedCompletion(`renew-recovery-${phase}`)
    const paths = [...Object.keys(oursFiles), 'clean.md']
    const original = await resolutionManifest(root, paths)
    const acceptedIndex = await readFile(join(root, '.git/index'))
    await writeFile(join(root, 'note.md'), 'renewed before death\n')
    const resultEntries = await resolutionManifest(root, paths)
    interrupt(root, 'acknowledge', {
      mergeId,
      resultEntries,
      phase,
      ...(phase === 'lock-retired' ? { path: 'index.lock' } : {}),
    })
    if (phase === 'lock-retired') {
      assert.equal(git(root, 'show', ':note.md'), 'renewed before death')
      await writeFile(join(root, 'note.md'), 'staging after publication\n')
      git(root, 'add', '--', 'note.md')
      const external = await userState(root)
      assert.equal(invoke(root, 'recover').error, null)
      assert.equal(invoke(root, 'pending').result, false)
      await assert.rejects(copy.acknowledgeMerge(mergeId, resultEntries))
      await assert.rejects(copy.completeMerge(mergeId, acknowledgmentId, metadata))
      assert.deepEqual(await userState(root), external)
      return
    }
    if (phase === 'acknowledgment-index-displaced') {
      const scratch = await mkdtemp(join(base, 'renewed-foreign-index-'))
      const index = join(scratch, 'index')
      await writeFile(index, acceptedIndex)
      await writeFile(join(root, 'note.md'), 'external choice during recovery\n')
      execFileSync('git', ['-C', root, 'add', '--', 'note.md'], {
        env: { ...env, GIT_INDEX_FILE: index },
      })
      await rename(index, join(root, '.git/index'))
      const external = await userState(root)
      assert.notEqual(invoke(root, 'recover').error, null)
      assert.deepEqual(await userState(root), external)
      assert.equal(git(root, 'show', ':note.md'), 'external choice during recovery')
      await rename(join(root, '.git/index'), index)
      await writeFile(join(root, 'note.md'), 'renewed before death\n')
    }
    assert.equal(invoke(root, 'recover').error, null)
    if (phase === 'artifact-ready') {
      assert.equal(git(root, 'show', ':note.md'), 'ours')
      await writeFile(join(root, 'note.md'), 'ours\n')
      assert.equal(
        (await copy.acknowledgeMerge(mergeId, original)).acknowledgmentId,
        acknowledgmentId,
      )
      await writeFile(join(root, 'note.md'), 'renewed before death\n')
    } else {
      assert.equal(git(root, 'show', ':note.md'), 'renewed before death')
      await assert.rejects(copy.completeMerge(mergeId, acknowledgmentId, metadata))
    }
    const accepted = await copy.acknowledgeMerge(mergeId, resultEntries)
    assert.notEqual(accepted.acknowledgmentId, acknowledgmentId)
    await writeFile(join(root, 'note.md'), 'externally staged\n')
    git(root, 'add', '--', 'note.md')
    await writeFile(join(root, 'note.md'), 'later working choice\n')
    const before = await userState(root)
    await assert.rejects(copy.acknowledgeMerge(mergeId, resultEntries))
    await assert.rejects(copy.acknowledgeMerge(mergeId, await resolutionManifest(root, paths)))
    assert.deepEqual(await userState(root), before)
    assert.equal(git(root, 'show', ':note.md'), 'externally staged')
  },
)

test.skipIf(!enabled)(
  'Git text with non-UTF8 conflict blocks still requires resolution',
  async () => {
    const { root, oursFiles } = await retainedFixture('ack-marker-encoding', 'text')
    const { mergeId } = invoke(root, 'integrate', 0, { metadata: mergeMetadata }).result
    const paths = [...Object.keys(oursFiles), 'clean.md']
    const copy = workingCopy(root)
    const markers = Buffer.from(
      '<<<<<<< ours\r\nol\xe9\r\n=======\r\nright\r\n>>>>>>> theirs\r\n',
      'latin1',
    )
    await writeFile(join(root, 'note.md'), markers)
    const text = await resolutionManifest(root, paths)
    assert.match(
      git(root, 'diff', '--textconv', '--no-ext-diff', 'HEAD', '--', 'note.md'),
      /<<<<<<< ours/,
    )
    const before = await userState(root)
    await assert.rejects(copy.acknowledgeMerge(mergeId, text))
    assert.deepEqual(await userState(root), before)
    await writeFile(join(root, 'note.md'), Buffer.concat([markers, Buffer.from([0])]))
    const binary = await resolutionManifest(root, paths)
    const accepted = await copy.acknowledgeMerge(mergeId, binary)
    assert.equal(git(root, 'rev-parse', ':note.md'), binary['note.md'].oid)
    assert.equal(await resolutionIndexTree(root), accepted.resultTreeOID)
    await copy.abortMerge(mergeId)
  },
)

test.skipIf(!enabled)(
  'acknowledged inverse restores untouched tracked permissions from premerge',
  async () => {
    const { root, oursFiles } = await retainedFixture('ack-premerge-permissions', 'text')
    await chmod(join(root, 'local.md'), 0o600)
    await chmod(join(root, 'note.md'), 0o701)
    const originalIndex = await readFile(join(root, '.git/index'))
    const { mergeId } = invoke(root, 'integrate', 0, { metadata: mergeMetadata }).result
    await writeFile(join(root, 'local.md'), 'new private-file bytes\n')
    await chmod(join(root, 'local.md'), 0o640)
    await writeFile(join(root, 'note.md'), 'new executable-file bytes\n')
    await chmod(join(root, 'note.md'), 0o644)
    const copy = workingCopy(root)
    await copy.acknowledgeMerge(
      mergeId,
      await resolutionManifest(root, [...Object.keys(oursFiles), 'clean.md']),
    )
    const unrelated = join(root, 'later.md')
    await writeFile(unrelated, 'preserve\n', { mode: 0o600 })
    const unrelatedBefore = await namespace(unrelated)
    await copy.abortMerge(mergeId)
    assert.deepEqual(await readFile(join(root, '.git/index')), originalIndex)
    for (const [path, mode] of [
      ['local.md', 0o600],
      ['note.md', 0o701],
    ]) {
      assert.equal(
        await readFile(join(root, path), 'utf8'),
        `${git(root, 'show', `HEAD:${path}`)}\n`,
      )
      assert.equal((await lstat(join(root, path))).mode & 0o777, mode)
    }
    assert.deepEqual(await namespace(unrelated), unrelatedBefore)
    await reclaimed(root)
  },
)

test.skipIf(!enabled)(
  'retained public status refuses an exact leaf alias without reading its target',
  async () => {
    const { root, ours } = await retainedFixture('retained-leaf-status-alias', 'text')
    const { mergeId } = invoke(root, 'integrate', 0, { metadata: mergeMetadata }).result
    const copy = workingCopy(root)
    const clean = join(root, 'clean.md')
    const held = join(root, 'clean.md.retained')
    await rename(clean, held)
    assert.equal((await copy.status()).merge.id, mergeId)
    await writeFile(clean, 'ordinary modification\n')
    assert.equal((await copy.status()).merge.id, mergeId)
    await rm(clean)
    await symlink(held, clean)
    const before = await userState(root)
    const gitBefore = await evidence(root)
    await assert.rejects(workingCopy(root, held).status())
    assert.deepEqual(await userState(root), before)
    assert.deepEqual(await evidence(root), gitBefore)
    assert.equal(git(root, 'rev-parse', 'HEAD'), ours)
  },
)
test.skipIf(!enabled)(
  'a long managed branch can recover and complete an acknowledged merge',
  async () => {
    const { root, ours, theirs, oursFiles } = await retainedFixture(
      'completion-long-branch',
      'text',
    )
    const branch = 'b'.repeat(221)
    git(root, 'branch', '-m', branch)
    git(root, 'update-ref', `refs/remotes/origin/${branch}`, theirs)
    git(
      root,
      'config',
      'remote.origin.fetch',
      `+refs/heads/${branch}:refs/remotes/origin/${branch}`,
    )
    const retained = invoke(root, 'integrate', 0, {
      fixtureBranch: branch,
      metadata: mergeMetadata,
    })
    assert.equal(retained.error, null)
    const { mergeId } = retained.result
    const ack = invoke(root, 'acknowledge', 0, {
      mergeId,
      resultEntries: await resolutionManifest(root, [...Object.keys(oursFiles), 'clean.md']),
    })
    assert.equal(ack.error, null)
    const { acknowledgmentId, resultTreeOID } = ack.result
    const request = { mergeId, acknowledgmentId, metadata: mergeMetadata }
    const prior = await evidence(root)
    assert.notEqual(invoke(root, 'complete', 0, { ...request, metadata: {} }).error, null)
    assert.deepEqual(await evidence(root), prior)
    assert.equal(invoke(root, 'merge-status').result.merge.id, mergeId)
    interrupt(root, 'complete', { ...request, phase: 'commit-ref-published' })
    const commit = git(root, 'rev-parse', 'HEAD')
    assert.equal(invoke(root, 'recover').error, null)
    assert.equal(git(root, 'symbolic-ref', 'HEAD'), `refs/heads/${branch}`)
    assert.equal(git(root, 'rev-parse', 'HEAD'), commit)
    assert.equal(
      git(root, 'show', '-s', '--format=%P%n%T', 'HEAD'),
      `${ours} ${theirs}\n${resultTreeOID}`,
    )
    assert.equal(await resolutionIndexTree(root), resultTreeOID)
    await reclaimed(root)
  },
)

test.skipIf(!enabled)(
  'pre-ref recovery leaves newer staging alone and retains the acknowledged abort',
  async () => {
    const { root, copy, mergeId, acknowledgmentId, metadata, ours } = await acknowledgedCompletion(
      'completion-unlocked-index',
    )
    const request = { mergeId, acknowledgmentId, metadata }
    interrupt(root, 'complete', { ...request, phase: 'artifact-ready' })
    const lock = join(root, '.git/index.lock')
    await absent(lock)
    const newerFile = join(root, 'newer.md')
    await writeFile(newerFile, 'new staged bytes\n')
    git(root, 'add', '--', 'newer.md')
    await writeFile(newerFile, 'newer working bytes\n')
    const prior = await userState(root)
    await writeFile(lock, 'foreign lock\n')
    const owned = await evidence(root)
    assert.notEqual(invoke(root, 'recover').error, null)
    assert.deepEqual(await evidence(root), owned)
    await rm(lock)
    assert.equal(invoke(root, 'recover').error, null)
    assert.deepEqual(await userState(root), prior)
    assert.equal(invoke(root, 'pending').result, false)
    assert.equal(invoke(root, 'merge-status').result.merge.id, mergeId)
    const settled = await evidence(root)
    await assert.rejects(copy.completeMerge(mergeId, acknowledgmentId, metadata))
    assert.deepEqual(await evidence(root), settled)
    await copy.abortMerge(mergeId)
    assert.equal(git(root, 'rev-parse', 'HEAD'), ours)
    assert.equal(git(root, 'show', ':newer.md'), 'new staged bytes')
    assert.equal(await readFile(newerFile, 'utf8'), 'newer working bytes\n')
    assert.equal(git(root, 'status', '--porcelain'), 'AM newer.md')
    await reclaimed(root)
  },
)

test.skipIf(!enabled).each(['index', 'logs/HEAD', 'logs/refs/heads/main'])(
  'cleanup refuses a replaced published %s while its lock is still owned',
  async (path) => {
    const { root, mergeId, acknowledgmentId, metadata, ours, theirs, resultTreeOID } =
      await acknowledgedCompletion(`completion-replaced-${path.replaceAll('/', '-')}`)
    interrupt(root, 'complete', { mergeId, acknowledgmentId, metadata, phase: 'commit-cleanup' })
    const target = join(root, '.git', path)
    const published = await readFile(target)
    assert.equal(
      git(root, 'show', '-s', '--format=%P%n%T', 'HEAD'),
      `${ours} ${theirs}\n${resultTreeOID}`,
    )
    assert.equal(await resolutionIndexTree(root), resultTreeOID)
    assert.equal((await lstat(`${target}.lock`)).isFile(), true)
    const editedInPlace = path === 'logs/refs/heads/main'
    const changed = Buffer.concat([published, Buffer.from('foreign bytes\n')])
    if (!editedInPlace) await rename(target, `${target}.original`)
    await writeFile(target, path === 'logs/HEAD' ? published : changed)
    const owned = await evidence(root)
    assert.notEqual(invoke(root, 'recover').error, null)
    assert.deepEqual(await evidence(root), owned)
    assert.equal(invoke(root, 'pending').result, true)
    if (editedInPlace) await writeFile(target, published)
    else await rename(`${target}.original`, target)
    assert.equal(invoke(root, 'recover').error, null)
    assert.deepEqual(await readFile(target), published)
    await reclaimed(root)
  },
)

test.skipIf(!enabled)(
  'cleanup preserves newer staging after interrupted index lock retirement',
  async () => {
    const { root, mergeId, acknowledgmentId, metadata, ours, theirs, resultTreeOID } =
      await acknowledgedCompletion('completion-retired-index-lock')
    interrupt(root, 'complete', {
      mergeId,
      acknowledgmentId,
      metadata,
      phase: 'commit-lock-retired',
      path: 'index.lock',
    })
    const lock = join(root, '.git/index.lock')
    await absent(lock)
    await writeFile(join(root, 'newer.md'), 'later stage\n')
    git(root, 'add', '--', 'newer.md')
    await writeFile(lock, 'next writer\n')
    const prior = await userState(root)
    const lockBefore = await namespace(lock)
    assert.equal(invoke(root, 'recover').error, null)
    assert.deepEqual(await userState(root), prior)
    assert.deepEqual(await namespace(lock), lockBefore)
    assert.equal(git(root, 'show', ':newer.md'), 'later stage')
    assert.equal(
      git(root, 'show', '-s', '--format=%P%n%T', 'HEAD'),
      `${ours} ${theirs}\n${resultTreeOID}`,
    )
    await rm(lock)
    await reclaimed(root)
  },
)

test.skipIf(!enabled)(
  'post-ref object verification never reads an unknown retained journal file',
  async () => {
    const { root, mergeId, acknowledgmentId, metadata, ours, theirs, resultTreeOID } =
      await acknowledgedCompletion('completion-private-read')
    const protectedPath = `${root}-sentinel`
    await writeFile(protectedPath, 'foreign evidence\n')
    const owner = await hold(root, 'complete', {
      mergeId,
      acknowledgmentId,
      metadata,
      protectedPath,
      phase: 'commit-ref-published',
    })
    const journal = join(root, '.git/holi-integration')
    const [directory] = await readdir(journal)
    const sentinel = join(journal, directory, 'foreign')
    let resumed, owned
    try {
      await rename(protectedPath, sentinel)
      owned = await evidence(root)
      resumed = await owner.resume()
    } finally {
      await owner.stop()
    }
    assert.notEqual(resumed.error, null)
    assert.equal(resumed.protectedReads, 0)
    assert.deepEqual(await evidence(root), owned)
    assert.equal(
      git(root, 'show', '-s', '--format=%P%n%T', 'HEAD'),
      `${ours} ${theirs}\n${resultTreeOID}`,
    )
    const cold = invoke(root, 'recover', 0, { protectedPath: sentinel })
    assert.notEqual(cold.error, null)
    assert.equal(cold.protectedReads, 0)
    assert.deepEqual(await evidence(root), owned)
    await rm(sentinel)
    assert.equal(invoke(root, 'recover').error, null)
    assert.equal(await resolutionIndexTree(root), resultTreeOID)
    await reclaimed(root)
  },
)
