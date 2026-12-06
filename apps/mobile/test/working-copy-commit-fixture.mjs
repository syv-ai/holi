import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import {
  mkdtemp,
  mkdir,
  writeFile,
  chmod,
  realpath,
  readFile,
  lstat,
  readdir,
  readlink,
  symlink,
  rm,
} from 'node:fs/promises'
import { join } from 'node:path'

const exec = promisify(execFile)
const protectedHistory = new Map([
  ['.env', 'historical secret\n'],
  ['folder/.ENV', 'historical secret case variant\n'],
  ['private.local.md', 'historical local note\n'],
  // Use an asset: a move scans Markdown for backlinks, independently of Git's folded policy.
  ['case.LOCAL.bin', 'historical case-folded local asset\n'],
])
const managedRecordPath = '.git/holi-managed.json'

/** Read or set up a disposable Git fixture without ambient Git configuration. */
export async function workingCopyFixtureGit(root, ...args) {
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([key]) => !key.startsWith('GIT_')),
  )
  // A recovery probe may have no live HEAD. Its isolated Git directory can
  // still read the fixture's live index and immutable object inventory.
  const { directory, index, objects } = typeof root === 'string' ? { directory: root } : root
  const { stdout } = await exec('git', ['-C', directory, ...args], {
    env: {
      ...env,
      GIT_CONFIG_NOSYSTEM: '1',
      GIT_CONFIG_GLOBAL: '/dev/null',
      GIT_OPTIONAL_LOCKS: '0',
      ...(index ? { GIT_INDEX_FILE: index, GIT_OBJECT_DIRECTORY: objects } : {}),
    },
    encoding: 'buffer',
    timeout: 15_000,
    maxBuffer: 1024 * 1024,
  })
  return stdout
}

/** Create an isolated real-Git working copy for the native host contract. */
export async function createWorkingCopyCommitFixture(
  parent,
  runId,
  { full = false, managed = false } = {},
) {
  const root = await mkdtemp(join(await realpath(parent), `holi-${runId}-commit-`))
  const git = (...args) => workingCopyFixtureGit(root, ...args)
  const branch = 'fixture-start'
  await git('init', '--template=', '-b', branch)
  await git('config', 'user.name', 'Fixture Author')
  await git('config', 'user.email', 'fixture@example.invalid')
  const remote = 'fixture/vault'
  const endpoint = `https://github.com/${remote}.git`
  await git('remote', 'add', 'origin', endpoint)
  await mkdir(join(root, 'folder'))
  for (const [path, bytes] of protectedHistory) await writeFile(join(root, path), bytes)
  await writeFile(join(root, 'note.md'), 'before\n')
  await writeFile(join(root, 'keep.md'), 'retained bytes\n')
  if (full) {
    await writeFile(join(root, 'delete.md'), 'remove this tracked note\n')
    await writeFile(join(root, 'settings.json'), '{"before":true}\n')
    await writeFile(join(root, '.gitignore'), 'ignored.bin\n')
  }
  await git('add', '.')
  await git('commit', '--no-gpg-sign', '-m', 'fixture base')

  const base = (await git('rev-parse', 'HEAD')).toString().trim()
  await git('update-ref', 'refs/remotes/origin/fixture-start', base)
  await git('update-ref', 'refs/heads/unrelated', base)
  if (full) {
    await rm(join(root, 'delete.md'))
    await writeFile(join(root, 'settings.json'), '{"offline":true}\n')
    await writeFile(join(root, 'ignored.bin'), Buffer.from([255, 0, 128]))
  }
  const hookMarker = join(root, 'hook-ran')
  const hooks = join(root, '.git/hooks')
  await mkdir(hooks, { recursive: true })
  const hook = join(hooks, 'pre-commit')
  await writeFile(hook, '#!/bin/sh\nprintf invoked > hook-ran\nexit 91\n')
  await chmod(hook, 0o755)

  await writeFile(join(root, 'note.md'), 'after\n')
  await writeFile(join(root, 'folder', 'nested.md'), 'nested\n')
  await writeFile(join(root, 'image.bin'), Buffer.from([0, 255, 17, 128]))
  await chmod(join(root, 'image.bin'), 0o755)
  for (const path of protectedHistory.keys()) {
    const file = join(root, path)
    await writeFile(file, `Unpublished fixture bytes for ${path}\n`)
    await chmod(file, 0o000)
  }
  if (managed) {
    await writeFile(
      join(root, managedRecordPath),
      JSON.stringify({ version: 1, nativeId: randomUUID(), remote, branch, endpoint }),
      { mode: 0o600, flag: 'wx' },
    )
  }
  const protectedWorking = (await snapshotCommitFixture(root)).filter(
    ({ path }) => protectedHistory.has(path) || path === managedRecordPath,
  )
  return { root, base, remote, branch, hookMarker, full, protectedWorking }
}

/** Put an actual merge conflict or unsupported filesystem entry in a disposable checkout. */
export async function prepareCommitFixtureRefusal({ root, base }, kind) {
  if (kind === 'unsafe symlink') {
    await symlink('note.md', join(root, 'unsafe.md'))
    return
  }
  assert.equal(kind, 'unmerged index')
  const git = (...args) => workingCopyFixtureGit(root, ...args)
  await git('add', 'note.md')
  const left = (await git('write-tree')).toString().trim()
  await writeFile(join(root, 'note.md'), 'another version\n')
  await git('add', 'note.md')
  const right = (await git('write-tree')).toString().trim()
  await git('read-tree', '--empty')
  await git('read-tree', '-i', '-m', base, left, right)
  assert.equal((await git('ls-files', '-u')).toString().trim().split('\n').length, 3)
}

/** Independent Git view used by the host contract to inspect committed objects. */
export async function inspectWorkingCopyCommit(root) {
  const git = async (...args) => (await workingCopyFixtureGit(root, ...args)).toString('utf8')
  const commitOID = (await git('rev-parse', 'HEAD')).trim()
  const details = await git('show', '-s', '--format=format:%P%n%an%n%ae%n%cn%n%ce%n%B', commitOID)
  const treeOID = (await git('rev-parse', `${commitOID}^{tree}`)).trim()
  const entries = await git('ls-tree', '-r', '-z', commitOID)
  return { commitOID, treeOID, details, entries }
}

/** Byte, mode and identity image; never follows links or captures fixture secrets. */
export async function snapshotCommitFixture(root, exclude = () => false) {
  const entries = []
  async function visit(relative) {
    if (exclude(relative)) return
    const file = join(root, relative)
    const info = await lstat(file, { bigint: true })
    const image = { path: relative, mode: Number(info.mode), inode: String(info.ino) }
    if (protectedHistory.has(relative)) {
      // Protected fixtures are deliberately unreadable. Check identity and
      // change metadata without opening their working-tree contents.
      image.protected = [info.size, info.atimeNs, info.mtimeNs, info.ctimeNs].map(String)
    } else if (info.isFile())
      image.sha256 = createHash('sha256')
        .update(await readFile(file))
        .digest('hex')
    if (info.isSymbolicLink()) image.link = await readlink(file)
    entries.push(image)
    if (info.isDirectory())
      for (const name of (await readdir(file)).sort())
        await visit(relative ? `${relative}/${name}` : name)
  }
  await visit('')
  return entries
}

/** Git itself checks the entire committed image, not just the native result OIDs. */
export async function assertCommitFixtureImage(
  fixture,
  metadata,
  { parent = fixture.base, notePath = 'note.md', noteBytes = 'after\n', pending = false } = {},
) {
  const { root, base, branch, hookMarker, full, protectedWorking } = fixture
  const git = (...args) => workingCopyFixtureGit(root, ...args)
  const text = async (...args) => (await git(...args)).toString('utf8').trimEnd()
  const { commitOID, treeOID, entries } = await inspectWorkingCopyCommit(root)
  const actor = `${metadata.author.name} <${metadata.author.email}>`
  const raw = await git('cat-file', 'commit', commitOID)
  const separator = raw.indexOf('\n\n')
  const headers = raw.subarray(0, separator).toString().split('\n')
  assert.deepEqual(
    headers.map((line) => line.split(' ')[0]),
    ['tree', 'parent', 'author', 'committer'],
  )
  assert.equal(headers[0], `tree ${treeOID}`)
  assert.equal(headers[1], `parent ${parent}`)
  assert.deepEqual(
    headers.slice(2).map((header) => header.replace(/ \d+ [+-]\d{4}$/, '')),
    [`author ${actor}`, `committer ${actor}`],
  )
  assert.deepEqual(raw.subarray(separator + 2), Buffer.from(metadata.message))
  assert.equal(await text('symbolic-ref', 'HEAD'), `refs/heads/${branch}`)
  assert.deepEqual((await text('for-each-ref', '--format=%(refname) %(objectname)')).split('\n'), [
    `refs/heads/${branch} ${commitOID}`,
    `refs/heads/unrelated ${base}`,
    `refs/remotes/origin/${branch} ${base}`,
  ])
  assert.equal(await text('rev-list', '--count', `${parent}..HEAD`), '1')
  for (const [path, bytes] of protectedHistory)
    assert.deepEqual(await git('show', `${base}:${path}`), Buffer.from(bytes), path)
  const expected = new Map([
    ['folder/nested.md', ['100644', 'nested\n']],
    ['image.bin', ['100755', Buffer.from([0, 255, 17, 128])]],
    ['keep.md', ['100644', 'retained bytes\n']],
    [notePath, ['100644', noteBytes]],
  ])
  if (full) {
    expected.set('.gitignore', ['100644', 'ignored.bin\n'])
    expected.set('settings.json', ['100644', '{"offline":true}\n'])
  }
  const index = []
  const actual = entries.split('\0').filter(Boolean)
  assert.equal(actual.length, expected.size)
  for (const entry of actual) {
    const [mode, type, oid, path] = entry.split(/[ \t]/)
    const [expectedMode, bytes] = expected.get(path) ?? []
    assert.equal(type, 'blob')
    assert.equal(mode, expectedMode, path)
    assert.deepEqual(await git('cat-file', 'blob', oid), Buffer.from(bytes), path)
    expected.delete(path)
    index.push(`${mode} ${oid} 0\t${path}`)
  }
  assert.equal(expected.size, 0)
  assert.deepEqual(
    (await git('ls-files', '--stage', '-z')).toString().split('\0').filter(Boolean),
    index,
  )
  // While publication is interrupted, only use Git commands that cannot refresh the index.
  if (!pending) assert.equal(await text('write-tree'), treeOID)
  assert.deepEqual(
    (await snapshotCommitFixture(root)).filter(
      ({ path }) => protectedHistory.has(path) || path === managedRecordPath,
    ),
    protectedWorking,
  )
  await assert.rejects(lstat(hookMarker), { code: 'ENOENT' })
  return { commitOID, treeOID }
}
