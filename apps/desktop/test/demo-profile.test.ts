import { execFile } from 'node:child_process'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { afterEach, describe, expect, it } from 'vitest'
import { buildProfile } from '../scripts/demo/profile'

const exec = promisify(execFile)
let root: string | undefined

afterEach(async () => {
  if (root) await rm(root, { recursive: true, force: true })
  root = undefined
})

describe('demo profile', () => {
  it('seeds production ignore rules and keeps the fixture authors', async () => {
    root = await mkdtemp(join(tmpdir(), 'holi-demo-profile-'))
    const desktop = dirname(dirname(fileURLToPath(import.meta.url)))
    const { vaults } = await buildProfile(root, desktop)
    const clone = join(vaults, 'syv-demo', 'garden')
    const { stdout: ignored } = await exec(
      'git',
      ['check-ignore', 'Private.local.md', '.holi-tmp-123', 'Thumbs.db', '.DS_Store', 'Shared.md'],
      { cwd: clone },
    )
    const { stdout } = await exec('git', ['log', '-2', '--format=%an <%ae>'], { cwd: clone })

    expect(ignored.trim().split('\n')).toEqual([
      'Private.local.md',
      '.holi-tmp-123',
      'Thumbs.db',
      '.DS_Store',
    ])
    expect(stdout.trim().split('\n')).toEqual([
      'Ada Holm <ada@syv.ai>',
      'Grace Lind <grace@syv.ai>',
    ])
  })
})
