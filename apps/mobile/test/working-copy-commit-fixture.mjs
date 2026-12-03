import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { mkdtemp, mkdir, writeFile, chmod, realpath } from 'node:fs/promises'
import { join } from 'node:path'

const exec = promisify(execFile)

/** Read or set up a disposable Git fixture without ambient Git configuration. */
export async function workingCopyFixtureGit(root, ...args) {
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([key]) => !key.startsWith('GIT_')),
  )
  const { stdout } = await exec('git', ['-C', root, ...args], {
    env: { ...env, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null' },
    encoding: 'buffer',
    maxBuffer: 1024 * 1024,
  })
  return stdout
}

/** Create an isolated real-Git working copy for the native host contract. */
export async function createWorkingCopyCommitFixture(parent, runId) {
  const root = await mkdtemp(join(await realpath(parent), `holi-${runId}-commit-`))
  const git = (...args) => workingCopyFixtureGit(root, ...args)
  const branch = 'fixture-start'
  await git('init', '--template=', '-b', branch)
  await git('config', 'user.name', 'Fixture Author')
  await git('config', 'user.email', 'fixture@example.invalid')
  await git('remote', 'add', 'origin', 'https://github.com/fixture/vault.git')
  await writeFile(join(root, 'note.md'), 'before\n')
  await writeFile(join(root, 'keep.md'), 'retained bytes\n')
  await git('add', '.')
  await git('commit', '--no-gpg-sign', '-m', 'fixture base')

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
  return { root, remote: 'fixture/vault', branch, hookMarker }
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
