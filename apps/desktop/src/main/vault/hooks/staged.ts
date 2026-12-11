import { execFile } from 'node:child_process'
import { promisify } from 'node:util'

const exec = promisify(execFile)

export interface StagedChanges {
  added: string[]
  modified: string[]
  renamed: { from: string; to: string }[]
  deleted: string[]
}

export async function stagedChanges(root: string): Promise<StagedChanges> {
  const { stdout } = await exec(
    'git',
    ['diff', '--cached', '--name-status', '-M', '-z', '--no-color'],
    { cwd: root, maxBuffer: 32 * 1024 * 1024 },
  )

  const changes: StagedChanges = { added: [], modified: [], renamed: [], deleted: [] }
  const fields = stdout.split('\0')

  for (let i = 0; i < fields.length; i += 1) {
    const status = fields[i]
    if (status === undefined || status === '') continue

    const kind = status[0]
    if (kind === 'R' || kind === 'C') {
      const from = fields[i + 1]
      const to = fields[i + 2]
      i += 2
      if (from !== undefined && to !== undefined) changes.renamed.push({ from, to })
      continue
    }

    const path = fields[i + 1]
    i += 1
    if (path === undefined) continue
    if (kind === 'A') changes.added.push(path)
    else if (kind === 'M') changes.modified.push(path)
    else if (kind === 'D') changes.deleted.push(path)
  }
  return changes
}
