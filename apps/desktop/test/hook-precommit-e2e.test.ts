import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { promisify } from 'node:util'
import sharp from 'sharp'
import { MEMORY_INDEX, taskClaim } from '@holi/shared'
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

describe('a link, through a real commit', () => {
  const UNTIDY = '# Title \n\nbody'

  async function elsewhere(name: string, data: string | Uint8Array): Promise<string> {
    const dir = await mkdtemp(join(tmpdir(), 'holi-e2e-'))
    dirs.push(dir)
    await writeFile(join(dir, name), data)
    return join(dir, name)
  }

  const modeOf = async (dir: string, rel: string) =>
    (await git(dir, ['ls-tree', 'HEAD', '--', rel])).stdout.split(' ')[0]
  it('relinks a renamed staged link without restaging its unstaged replacement', async () => {
    const dir = await vault()
    await symlink('missing', join(dir, 'old.md'))
    await writeFile(join(dir, 'ref.md'), '[[old.md]]\n')
    await git(dir, ['add', '-A'])
    await git(dir, ['commit', '-qm', 'link'])
    await git(dir, ['mv', 'old.md', 'new.md'])
    await rm(join(dir, 'new.md'))
    await writeFile(join(dir, 'new.md'), UNTIDY)
    await git(dir, ['commit', '-qm', 'rename'])
    expect(await modeOf(dir, 'new.md')).toBe('120000')
    expect(await committed(dir, 'new.md')).toBe('missing')
    expect(await committed(dir, 'ref.md')).toContain('[[new.md]]')
    expect(await readFile(join(dir, 'new.md'), 'utf8')).toBe(UNTIDY)
  })

  it('commits a linked note and a linked image as links', async () => {
    const dir = await vault()
    const png = await sharp({
      create: { width: 512, height: 384, channels: 3, background: '#204060' },
    })
      .png({ compressionLevel: 0 })
      .toBuffer()
    const note = await elsewhere('note.md', UNTIDY)
    const image = await elsewhere('image.png', png)
    await symlink(note, join(dir, 'linked.md'))
    await symlink(image, join(dir, 'linked.png'))
    await writeFile(join(dir, 'plain.md'), UNTIDY)
    await writeFile(join(dir, 'plain.png'), png)
    await git(dir, ['add', '-A'])
    await git(dir, ['commit', '-q', '-m', 'links'])

    expect(await modeOf(dir, 'linked.md')).toBe('120000')
    expect(await committed(dir, 'linked.md')).toBe(note)
    expect(await modeOf(dir, 'linked.png')).toBe('120000')
    expect(await committed(dir, 'linked.png')).toBe(image)
    expect(await readFile(note, 'utf8')).toBe(UNTIDY)
    expect(await committed(dir, 'plain.md')).toBe('# Title\n\nbody\n')
    const { stdout } = await git(dir, ['cat-file', '-s', 'HEAD:plain.png'])
    expect(Number(stdout)).toBeLessThan(png.length)
  })

  it.each(['folder/note.md', 'folder'])(
    'commits the staged note when a link took the place of %s after staging',
    async (replaced) => {
      const dir = await vault()
      const note = await elsewhere('note.md', UNTIDY)
      await mkdir(join(dir, 'folder'))
      await writeFile(join(dir, 'folder/note.md'), 'staged\n')
      await git(dir, ['add', '-A'])
      await rm(join(dir, replaced), { recursive: true })
      await symlink(replaced === 'folder' ? dirname(note) : note, join(dir, replaced))
      await git(dir, ['commit', '-q', '-m', 'write'])

      expect(await committed(dir, 'folder/note.md')).toBe('staged\n')
      expect(await readFile(note, 'utf8')).toBe(UNTIDY)
    },
  )

  it('leaves a linked memory index as it is', async () => {
    const dir = await vault({ 'memory-index': true })
    const index = await elsewhere('index.md', 'kept elsewhere\n')
    await mkdir(join(dir, '.holi/memory'), { recursive: true })
    await writeFile(
      join(dir, '.holi/memory/a.md'),
      '---\ntype: environment\ntitle: A\ndescription: a\n---\n\nThe fact.\n',
    )
    await symlink(index, join(dir, MEMORY_INDEX))
    await git(dir, ['add', '-A'])
    await git(dir, ['commit', '-q', '-m', 'remember'])

    expect(await modeOf(dir, MEMORY_INDEX)).toBe('120000')
    expect(await committed(dir, MEMORY_INDEX)).toBe(index)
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
