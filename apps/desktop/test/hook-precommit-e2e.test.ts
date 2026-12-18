import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { taskClaim } from '@holi/shared'
import { afterEach, describe, expect, it } from 'vitest'
import { createBridgeServer, type BridgeServer } from '../src/main/bridge/server'
import { registerGitRoutes } from '../src/main/vault/git-routes'
import { installGitHook } from '../src/main/vault/large-files'
import { bridgeLines, writeVaultEnv } from './helpers/bridge-env'
import { resetBreaker } from '../src/main/vault/hooks/runner'

const exec = promisify(execFile)
const dirs: string[] = []
const servers: BridgeServer[] = []

afterEach(async () => {
  for (const s of servers.splice(0)) await s.stop()
  for (const d of dirs.splice(0)) await rm(d, { recursive: true, force: true })
})

const git = (dir: string, args: string[]) => exec('git', ['-C', dir, ...args])

async function vault(settings: Record<string, boolean> = {}): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'holi-e2e-'))
  dirs.push(dir)
  await exec('git', ['init', '-q', '-b', 'main', dir])
  await git(dir, ['config', 'user.email', 'test@holi.invalid'])
  await git(dir, ['config', 'user.name', 'Holi Test'])
  await mkdir(join(dir, '.holi/state'), { recursive: true })
  await mkdir(join(dir, '.holi/settings'), { recursive: true })
  await writeFile(join(dir, '.gitignore'), '*.local.*\n', 'utf8')
  await writeFile(
    join(dir, '.holi/settings/app.yaml'),
    JSON.stringify({ hooks: settings }, null, 2),
    'utf8',
  )

  resetBreaker()
  const server = createBridgeServer({ log: () => {} })
  registerGitRoutes(server, {
    rootFor: async () => dir,
    claims: async () => [taskClaim],
    transforms: async () => [],
  })
  servers.push(server)
  await server.start()

  await installGitHook(dir, 10 * 1024 * 1024)
  await writeVaultEnv(dir, bridgeLines(server.port()!, server.tokenForVault('owner/repo')))
  return dir
}

async function committed(dir: string, rel: string): Promise<string> {
  const { stdout } = await git(dir, ['show', `HEAD:${rel}`])
  return stdout
}

describe('relink, through a real commit', () => {
  it('rewrites the referring note IN the same commit as the rename', async () => {
    const dir = await vault()
    await mkdir(join(dir, 'projects'), { recursive: true })
    await writeFile(join(dir, 'projects/roadmap.md'), '# Roadmap\n', 'utf8')
    await writeFile(join(dir, 'notes.md'), 'see [[projects/roadmap.md]]\n', 'utf8')
    await git(dir, ['add', '-A'])
    await git(dir, ['commit', '-q', '-m', 'seed'])

    await git(dir, ['mv', 'projects/roadmap.md', 'projects/plan.md'])
    await git(dir, ['commit', '-q', '-m', 'rename'])

    expect(await committed(dir, 'notes.md')).toBe('see [[projects/plan.md]]\n')
    const { stdout } = await git(dir, ['status', '--porcelain'])
    expect(stdout.trim()).toBe('')
  })

  it('leaves the commit alone when relink is turned off', async () => {
    const dir = await vault({ relink: false })
    await writeFile(join(dir, 'a.md'), '# a\n', 'utf8')
    await writeFile(join(dir, 'notes.md'), 'see [[a.md]]\n', 'utf8')
    await git(dir, ['add', '-A'])
    await git(dir, ['commit', '-q', '-m', 'seed'])

    await git(dir, ['mv', 'a.md', 'b.md'])
    await git(dir, ['commit', '-q', '-m', 'rename'])

    expect(await committed(dir, 'notes.md')).toBe('see [[a.md]]\n')
  })
})

describe('normalize-md, through a real commit', () => {
  it('tidies a staged file and commits the tidied version', async () => {
    const dir = await vault()
    await writeFile(join(dir, 'a.md'), '# Title \n\nbody', 'utf8')
    await git(dir, ['add', '-A'])
    await git(dir, ['commit', '-q', '-m', 'write'])

    expect(await committed(dir, 'a.md')).toBe('# Title\n\nbody\n')
  })
})

describe('the log', () => {
  it('records the run, and is not in the commit', async () => {
    const dir = await vault()
    await writeFile(join(dir, 'a.md'), '# a\n', 'utf8')
    await writeFile(join(dir, 'notes.md'), 'see [[a.md]]\n', 'utf8')
    await git(dir, ['add', '-A'])
    await git(dir, ['commit', '-q', '-m', 'seed'])
    await git(dir, ['mv', 'a.md', 'b.md'])
    await git(dir, ['commit', '-q', '-m', 'rename'])

    const log = await readFile(join(dir, '.holi/state/hooks.local.log'), 'utf8')
    expect(log).toMatch(/relink: rewrote links in 1 file/)

    const { stdout } = await git(dir, ['ls-files'])
    expect(stdout).not.toContain('hooks.local.log')
  })
})

describe('nothing here can stop a commit', () => {
  it('commits fine when the pre-commit route itself throws', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'holi-e2e-'))
    dirs.push(dir)
    await exec('git', ['init', '-q', '-b', 'main', dir])
    await git(dir, ['config', 'user.email', 'test@holi.invalid'])
    await git(dir, ['config', 'user.name', 'Holi Test'])

    const server = createBridgeServer({ log: () => {} })
    server.route('/hooks/pre-commit', {
      body: 'discard',
      handle: () => Promise.reject(new Error('everything is broken')),
    })
    servers.push(server)
    await server.start()
    await installGitHook(dir, 10 * 1024 * 1024)
    await writeVaultEnv(dir, bridgeLines(server.port()!, server.tokenForVault('owner/repo')))

    await writeFile(join(dir, 'a.md'), '# a\n', 'utf8')
    await git(dir, ['add', '-A'])
    await expect(git(dir, ['commit', '-q', '-m', 'x'])).resolves.toBeDefined()
  })

  it('commits fine when Holi has quit and the endpoint is gone', async () => {
    const dir = await vault()
    await writeVaultEnv(dir, null)
    await writeFile(join(dir, 'a.md'), '# a\n', 'utf8')
    await git(dir, ['add', '-A'])
    await expect(git(dir, ['commit', '-q', '-m', 'x'])).resolves.toBeDefined()
  })
})
