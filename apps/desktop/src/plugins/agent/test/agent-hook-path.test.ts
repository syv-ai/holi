import { execFileSync } from 'node:child_process'
import { chmod, mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { loadLoginPath, VAULT_PLUGIN_COMMANDS_DIR } from '../../../main/bin'
import { installNodeFallback } from '../../../main/bridge/node-fallback'
import { buildAgentEnv } from '../main/claude/cli'

const FINDER_PATH = '/usr/bin:/bin:/usr/sbin:/sbin'

const dirs: string[] = []
async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'holi-hookpath-'))
  dirs.push(dir)
  return dir
}
afterEach(async () => {
  await Promise.all(dirs.splice(0).map((d) => rm(d, { recursive: true, force: true })))
})

async function fakeNode(dir: string, name: string): Promise<void> {
  await mkdir(dir, { recursive: true })
  await writeFile(join(dir, 'node'), `#!/bin/sh\necho ${name}\n`)
  await chmod(join(dir, 'node'), 0o755)
}

async function finderEnv(over: { path?: string } = {}) {
  const userData = await tempDir()
  const home = await tempDir()
  const binDir = join(userData, 'bin')
  await mkdir(binDir, { recursive: true })
  await installNodeFallback(userData, process.execPath)
  const env = buildAgentEnv(
    { PATH: over.path ?? FINDER_PATH, HOME: home },
    { binDir, configDir: join(userData, 'agent-config') },
  )
  return { env, binDir, home, userData }
}

const sh = (env: Record<string, string>, script: string, input = ''): string =>
  execFileSync('/bin/sh', ['-c', script], { env, input, encoding: 'utf8' }).trim()

describe('the agent finds node from a Dock-launched Holi', () => {
  it('has a node on its PATH when the Dock gave it none', async () => {
    const { env, binDir } = await finderEnv()
    expect(sh(env, 'command -v node')).toBeTruthy()
    const path = env.PATH!.split(':')
    expect(path[0]).toBe(binDir)
    expect(path.at(-1)).toBe(join(binDir, 'fallback'))
  })

  it('runs a script through it, as a hook does', async () => {
    const { env, home } = await finderEnv()
    const script = join(home, 'hook.mjs')
    await writeFile(script, "import { basename } from 'node:path'\nconsole.log(basename('/a/b'))\n")
    expect(sh(env, `node "${script}"`)).toBe('b')
  })

  it('prefers a node the machine has to Holi’s own', async () => {
    const real = await tempDir()
    await fakeNode(real, 'the-machines-node')
    const { env } = await finderEnv({ path: `${FINDER_PATH}:${real}` })
    expect(sh(env, 'node')).toBe('the-machines-node')
  })

  it('looks where tools usually are, which a Dock launch does not', async () => {
    const { env, home } = await finderEnv()
    const dir = join(home, '.local', 'bin')
    await mkdir(dir, { recursive: true })
    await writeFile(join(dir, 'holi-probe-tool'), '#!/bin/sh\necho local-bin-tool\n')
    await chmod(join(dir, 'holi-probe-tool'), 0o755)
    expect(sh(env, 'holi-probe-tool')).toBe('local-bin-tool')
  })

  it('finds what the login shell’s PATH has, as a terminal would', async () => {
    const dir = await tempDir()
    const commands = join(dir, VAULT_PLUGIN_COMMANDS_DIR)
    await writeFile(join(dir, 'holi-login-tool'), '#!/bin/sh\necho login-tool\n')
    await chmod(join(dir, 'holi-login-tool'), 0o755)
    await loadLoginPath({ SHELL: '/bin/zsh' }, async (shell, args) => {
      expect([shell, args[0]]).toEqual(['/bin/zsh', '-ilc'])
      return `welcome back\n__HOLI_LOGIN_PATH__/usr/bin:${commands}:${dir}__HOLI_LOGIN_PATH__`
    })
    const { env, binDir } = await finderEnv()
    const path = env.PATH!.split(':')
    expect(sh(env, 'holi-login-tool')).toBe('login-tool')
    expect(path[0]).toBe(binDir)
    expect(path).toContain(dir)
    expect(path).not.toContain(commands)
    expect(path.indexOf(dir)).toBeLessThan(path.indexOf(join(binDir, 'fallback')))
  })

  describe('every hook Holi seeds', () => {
    const shipped = [
      join(__dirname, '../main/claude/vault/shipped'),
      join(__dirname, '../../google/main/vault/shipped'),
      join(__dirname, '../../apps/main/vault/shipped'),
    ]

    it('starts instead of exiting 127, command not found', async () => {
      const { env } = await finderEnv()
      const ran: string[] = []
      for (const project of shipped) {
        const hooks = await readdir(join(project, '.claude/hooks'))
        for (const file of hooks.filter((f) => f.endsWith('.mjs'))) {
          let status = 0
          try {
            execFileSync('/bin/sh', ['-c', `node "$CLAUDE_PROJECT_DIR/.claude/hooks/${file}"`], {
              env: { ...env, CLAUDE_PROJECT_DIR: project },
              cwd: await tempDir(),
              input: '{}',
              stdio: ['pipe', 'ignore', 'ignore'],
            })
          } catch (err) {
            status = (err as { status?: number }).status ?? -1
          }
          expect([file, status === 127]).toEqual([file, false])
          ran.push(file)
        }
      }
      expect(ran.sort()).toEqual([
        'google-send-gate.mjs',
        'memory-index-guard.mjs',
        'memory-overview.mjs',
        'turn-signal.mjs',
        'user-prompt-submit.mjs',
        'vault-app-check.mjs',
      ])
    })
  })
})
