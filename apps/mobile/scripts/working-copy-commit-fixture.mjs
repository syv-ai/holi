import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { mkdtemp, mkdir, writeFile, chmod } from 'node:fs/promises'
import { join } from 'node:path'

const exec = promisify(execFile)
const git = async (root, ...args) => (await exec('git', ['-C', root, ...args])).stdout.trim()

/** Create isolated real-Git working copies for native commit acceptance. */
export async function createWorkingCopyCommitFixture(parent, runId) {
  const root = await mkdtemp(join(parent, `holi-${runId}-commit-`))
  await git(root, 'init', '-b', 'fixture-start')
  await git(root, 'config', 'user.name', 'Fixture Author')
  await git(root, 'config', 'user.email', 'fixture@example.invalid')
  const hookMarker = join(root, 'hook-ran')
  const hooks = join(root, '.git/hooks')
  await mkdir(hooks, { recursive: true })
  await writeFile(
    join(hooks, 'pre-commit'),
    `#!/bin/sh\nprintf invoked > '${hookMarker}'\nexit 91\n`,
  )
  await chmod(join(hooks, 'pre-commit'), 0o755)
  await git(root, 'remote', 'add', 'origin', 'https://github.com/fixture/vault.git')
  await writeFile(join(root, 'note.md'), 'before\n')
  await writeFile(join(root, 'keep.md'), 'protected bytes\n')
  await git(root, 'add', '.')
  await git(root, 'commit', '-m', 'fixture base')
  await writeFile(join(root, 'note.md'), 'after\n')
  await mkdir(join(root, 'folder'))
  await writeFile(join(root, 'folder', 'nested.md'), 'nested\n')
  await writeFile(join(root, 'image.bin'), Buffer.from([0, 255, 17, 128]))
  await writeFile(join(root, '.env'), 'must not publish\n')
  await writeFile(join(root, 'private.local.md'), 'machine-local\n')
  await chmod(join(root, 'image.bin'), 0o755)
  return { root, remote: 'fixture/vault', branch: 'fixture-start', hookMarker }
}

/** Independent Git view used by the host contract to inspect committed objects. */
export async function inspectWorkingCopyCommit(root) {
  const commitOID = await git(root, 'rev-parse', 'HEAD')
  const details = await git(root, 'show', '-s', '--format=%P%n%an%n%ae%n%cn%n%ce%n%B', commitOID)
  const treeOID = await git(root, 'rev-parse', `${commitOID}^{tree}`)
  const entries = await git(root, 'ls-tree', '-r', '-z', commitOID)
  return { commitOID, treeOID, details, entries }
}
