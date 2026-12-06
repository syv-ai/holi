import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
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
  rm,
} from 'node:fs/promises'
import { join } from 'node:path'

const exec = promisify(execFile)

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
export async function createWorkingCopyCommitFixture(parent, runId, { full = false } = {}) {
  const root = await mkdtemp(join(await realpath(parent), `holi-${runId}-commit-`))
  const git = (...args) => workingCopyFixtureGit(root, ...args)
  const branch = 'fixture-start'
  await git('init', '--template=', '-b', branch)
  await git('config', 'user.name', 'Fixture Author')
  await git('config', 'user.email', 'fixture@example.invalid')
  await git('remote', 'add', 'origin', 'https://github.com/fixture/vault.git')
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
  await mkdir(join(root, 'folder'))
  await writeFile(join(root, 'folder', 'nested.md'), 'nested\n')
  await writeFile(join(root, 'image.bin'), Buffer.from([0, 255, 17, 128]))
  await chmod(join(root, 'image.bin'), 0o755)
  await writeFile(join(root, 'folder', '.ENV'), 'must not publish\n')
  await chmod(join(root, 'folder', '.ENV'), 0o600)
  await writeFile(join(root, 'private.local.md'), 'machine-local\n')
  await chmod(join(root, 'private.local.md'), 0o700)
  return { root, base, remote: 'fixture/vault', branch, hookMarker }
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
    if (info.isFile())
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
export async function assertCommitFixtureImage(fixture, metadata, { moved = false } = {}) {
  const { root, base, branch, hookMarker } = fixture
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
  assert.equal(headers[1], `parent ${base}`)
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
  const parent = await text('rev-parse', `refs/heads/unrelated`)
  assert.equal(parent, base)
  assert.equal(await text('rev-list', '--count', `${base}..HEAD`), '1')
  const expected = new Map([
    ['.gitignore', ['100644', 'ignored.bin\n']],
    ['folder/nested.md', ['100644', 'nested\n']],
    ['image.bin', ['100755', Buffer.from([0, 255, 17, 128])]],
    ['keep.md', ['100644', 'retained bytes\n']],
    [moved ? 'moved.md' : 'note.md', ['100644', moved ? 'retained bytes\n' : 'after\n']],
    ['settings.json', ['100644', '{"offline":true}\n']],
  ])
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
  assert.equal(await text('write-tree'), treeOID)
  await assert.rejects(lstat(hookMarker), { code: 'ENOENT' })
  return { commitOID, treeOID }
}
