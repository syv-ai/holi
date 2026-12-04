import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { execFileSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { createGitReader } from '../main/skill-release'

const roots: string[] = []
const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', args, { cwd, encoding: 'utf8' }).trim()

async function tempRoot() {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'holi-release-checkout-')))
  roots.push(root)
  return root
}

afterEach(async () =>
  Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true }))),
)

describe('the release verification git reader', () => {
  it('runs system git against a release checkout on this platform', async () => {
    const repo = join(await tempRoot(), 'release')
    await mkdir(repo)
    await writeFile(join(repo, 'holi-plugin.json'), '{}\n')
    git(repo, 'init', '-q', '-b', 'main')
    git(repo, 'add', '.')
    git(repo, '-c', 'user.name=Holi', '-c', 'user.email=holi@example.test', 'commit', '-qm', 'r')
    const head = git(repo, 'rev-parse', 'HEAD')
    const read = await createGitReader(repo).read(['rev-parse', '--verify', 'HEAD'])
    expect(read.toString('ascii').trim()).toBe(head)
  })

  it('gives git an empty global config, not the one in HOME', async () => {
    const root = await tempRoot()
    const home = join(root, 'home')
    await mkdir(home)
    await writeFile(join(home, '.gitconfig'), '[holi]\n\tleaked = yes\n')
    const saved = { HOME: process.env.HOME, USERPROFILE: process.env.USERPROFILE }
    process.env.HOME = home
    process.env.USERPROFILE = home
    try {
      // Plain git reads it, so the reader's empty answer means isolation, not a missing file.
      const env = Object.fromEntries(
        Object.entries(process.env).filter(([key]) => !key.startsWith('GIT_')),
      )
      expect(
        execFileSync('git', ['config', '--global', 'holi.leaked'], { env, encoding: 'utf8' }),
      ).toBe('yes\n')
      const global = await createGitReader(root).read(['config', '--global', '--list'])
      expect(global.toString('utf8')).toBe('')
      // The null device it names: os.devNull on POSIX, `NUL` where git rejects `\\.\nul`.
      const hooks = await createGitReader(root).read(['config', '--get', 'core.hooksPath'])
      expect(hooks.toString('utf8').trim()).toBe(process.platform === 'win32' ? 'NUL' : '/dev/null')
    } finally {
      for (const [key, value] of Object.entries(saved))
        if (value === undefined) delete process.env[key]
        else process.env[key] = value
    }
  })
})
