import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { serializeDemoSession, serializeDemoVaults } from './demo/profile-state.mjs'

const remotes = ['holi-production/alpha', 'holi-production/beta']
const gitConfig = [
  '-c', 'user.name=Holi Production Fixture',
  '-c', 'user.email=fixture@holi.invalid',
  '-c', 'commit.gpgsign=false',
  '-c', 'core.hooksPath=/dev/null',
]

export async function prepareProductionAppProfile({ root, run }) {
  const profile = join(root, 'profile')
  const vaultRoot = join(root, 'vaults')
  const home = join(root, 'home')
  const config = join(root, 'config')
  const cache = join(root, 'cache')
  const temp = join(root, 'tmp')
  const bin = join(root, 'bin')
  const gitConfigPath = join(root, 'gitconfig')
  const harnessConfig = join(profile, 'agent-harnesses.json')
  for (const dir of [profile, vaultRoot, home, config, cache, temp, bin]) {
    await mkdir(dir, { recursive: true })
  }
  await writeFile(gitConfigPath, '')
  await writeFile(harnessConfig, JSON.stringify({
    version: 1,
    harnesses: [
      { id: 'claude', label: 'Claude Code', integration: 'claude', command: { bin: join(root, 'missing', 'claude'), args: [] } },
      { id: 'codex', label: 'Codex', integration: 'codex', command: { bin: join(root, 'missing', 'codex'), args: [] } },
      { id: 'pi', label: 'Pi', integration: 'pi', command: { bin: join(root, 'missing', 'pi'), args: [] } },
    ],
  }, null, 2))
  const env = {
    PATH: '/usr/bin:/bin:/usr/sbin:/sbin',
    HOME: home,
    USERPROFILE: home,
    XDG_CONFIG_HOME: config,
    XDG_CACHE_HOME: cache,
    TMPDIR: temp,
    TMP: temp,
    TEMP: temp,
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_CONFIG_GLOBAL: gitConfigPath,
    GIT_TERMINAL_PROMPT: '0',
    GIT_ASKPASS: '/usr/bin/false',
    SSH_ASKPASS: '/usr/bin/false',
    GIT_SSH_COMMAND: 'ssh -o BatchMode=yes -o StrictHostKeyChecking=yes',
    HOLI_DEMO_PROFILE: profile,
    HOLI_VAULT_ROOT: vaultRoot,
  }
  const vaults = []
  for (const [index, remote] of remotes.entries()) {
    const origin = join(root, `${index}.git`)
    const clone = join(vaultRoot, ...remote.split('/'))
    const notePath = `notes/${index === 0 ? 'alpha' : 'beta'}.md`
    const content = `# ${index === 0 ? 'Alpha' : 'Beta'} production fixture\n\nSynthetic note ${index + 1}.\n`
    await mkdir(join(vaultRoot, remote.split('/')[0]), { recursive: true })
    await run('git', ['init', '--bare', '-b', 'main', origin], { env, cwd: root })
    await mkdir(join(clone, '..'), { recursive: true })
    await run('git', ['clone', '--quiet', origin, clone], { env, cwd: root })
    await mkdir(join(clone, 'notes'), { recursive: true })
    await writeFile(join(clone, notePath), content)
    await run('git', [...gitConfig, 'add', '-A'], { env, cwd: clone })
    await run('git', [...gitConfig, 'commit', '--quiet', '-m', 'Add fixture note'], { env, cwd: clone })
    await run('git', [...gitConfig, 'push', '--quiet', '-u', 'origin', 'main'], { env, cwd: clone })
    vaults.push({ remote, clone, origin, notePath, content })
  }
  await writeFile(join(profile, 'vaults.json'), serializeDemoVaults(vaults.map(({ remote, clone }) => ({
    remote,
    path: clone,
    name: remote.split('/')[1],
    lastOpenedAt: new Date(0).toISOString(),
  }))))
  await writeFile(join(profile, 'github-auth.json'), serializeDemoSession())
  return { env, profile, vaultRoot, vaults }
}
