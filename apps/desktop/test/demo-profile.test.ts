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
    const { vaults, env } = await buildProfile(root, desktop, {
      PATH: process.env.PATH,
      GIT_DIR: join(root, 'not-a-repository'),
      GIT_AUTHOR_NAME: 'Recorder',
      GIT_AUTHOR_EMAIL: 'host@example.com',
      GIT_COMMITTER_NAME: 'Recorder',
      GIT_COMMITTER_EMAIL: 'host@example.com',
    })
    const clone = join(vaults, 'syv-demo', 'garden')
    const { stdout: ignored } = await exec(
      'git',
      ['check-ignore', 'Private.local.md', '.holi-tmp-123', 'Thumbs.db', '.DS_Store', 'Shared.md'],
      { cwd: clone, env },
    )
    const { stdout } = await exec('git', ['log', '-2', '--format=%an <%ae>'], { cwd: clone, env })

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
    await exec('git', ['commit', '--allow-empty', '-m', 'Recording'], { cwd: clone, env })
    const { stdout: author } = await exec('git', ['log', '-1', '--format=%an <%ae> %cn <%ce>'], {
      cwd: clone,
      env,
    })
    expect(author.trim()).toBe('Ada Holm <ada@syv.ai> Ada Holm <ada@syv.ai>')
  })
})
