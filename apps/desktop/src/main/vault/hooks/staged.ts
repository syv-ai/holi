import { execFile } from 'node:child_process'
import { promisify } from 'node:util'

const exec = promisify(execFile)

const LINK_MODE = '120000'

export interface StagedChanges {
  added: string[]
  modified: string[]
  renamed: { from: string; to: string; linked?: true }[]
  deleted: string[]
}

export async function stagedChanges(root: string): Promise<StagedChanges> {
  const { stdout } = await exec('git', ['diff', '--cached', '--raw', '-M', '-z', '--no-color'], {
    cwd: root,
    maxBuffer: 32 * 1024 * 1024,
  })

  const changes: StagedChanges = { added: [], modified: [], renamed: [], deleted: [] }
  const fields = stdout.split('\0')

  for (let i = 0; i < fields.length; i += 1) {
    const entry = fields[i]
    if (entry === undefined || entry === '') continue

    const [, mode, , , status] = entry.split(' ')
    const kind = status?.[0]
    if (kind === 'R' || kind === 'C') {
      const from = fields[i + 1]
      const to = fields[i + 2]
      i += 2
      if (from !== undefined && to !== undefined)
        changes.renamed.push(mode === LINK_MODE ? { from, to, linked: true } : { from, to })
      continue
    }

    const path = fields[i + 1]
    i += 1
    if (path === undefined || mode === LINK_MODE) continue
    if (kind === 'A') changes.added.push(path)
    else if (kind === 'M') changes.modified.push(path)
    else if (kind === 'D') changes.deleted.push(path)
  }
  return changes
}
