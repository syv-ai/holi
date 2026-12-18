import { copyFile, lstat, mkdir, readdir, writeFile } from 'node:fs/promises'
import { isAbsolute, join, relative, resolve, sep } from 'node:path'
import { serializeDemoSession, serializeDemoVaults } from './demo/profile-state.mjs'

const remotes = ['holi-production/alpha', 'holi-production/beta']
const gitSettings = [
  ['user.name', 'Holi Production Fixture'],
  ['user.email', 'fixture@holi.invalid'],
  ['commit.gpgsign', 'false'],
  ['core.hooksPath', '/dev/null'],
  ['credential.helper', ''],
  ['core.askPass', '/usr/bin/false'],
]

async function validateRoot(root) {
  if (typeof root !== 'string' || !isAbsolute(root) || resolve(root) !== root)
    throw new Error('Production fixture root must be an absolute normalized path')
  const stat = await lstat(root)
  if (
    !stat.isDirectory() ||
    stat.isSymbolicLink() ||
    (typeof process.getuid === 'function' && stat.uid !== process.getuid())
  )
    throw new Error('Production fixture root must be an owned directory')
  if ((await readdir(root)).length !== 0) throw new Error('Production fixture root must be empty')
}

function within(root, path) {
  const rel = relative(root, path)
  return rel === '' || (!rel.startsWith(`..${sep}`) && rel !== '..' && !isAbsolute(rel))
}

export async function prepareProductionAppProfile({ root, run }) {
  await validateRoot(root)
  if (typeof run !== 'function') throw new TypeError('run must be an async process executor')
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
  await writeFile(
    harnessConfig,
    JSON.stringify(
      {
        version: 1,
        harnesses: [
          ['claude', 'Claude Code'],
          ['codex', 'Codex'],
          ['pi', 'Pi'],
        ].map(([id, label]) => ({
          id,
          label,
          integration: id,
          command: { bin: join(root, 'missing', id), args: [] },
        })),
      },
      null,
      2,
    ),
  )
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
    GIT_CONFIG_COUNT: String(gitSettings.length),
    HOLI_DEMO_PROFILE: profile,
    HOLI_VAULT_ROOT: vaultRoot,
  }
  for (const [index, [key, value]] of gitSettings.entries()) {
    env[`GIT_CONFIG_KEY_${index}`] = key
    env[`GIT_CONFIG_VALUE_${index}`] = value
  }
  const vaults = []
  for (const [index, remote] of remotes.entries()) {
    const origin = join(root, `${index}.git`)
    const clone = join(vaultRoot, ...remote.split('/'))
    if (![origin, clone].every((path) => within(root, path)))
      throw new Error('Production fixture path escaped its root')
    const notePath = `notes/${index === 0 ? 'alpha' : 'beta'}.md`
    const content = `# ${index === 0 ? 'Alpha' : 'Beta'} production fixture\n\nSynthetic note ${index + 1}.\n`
    await mkdir(join(vaultRoot, remote.split('/')[0]), { recursive: true })
    await run('git', ['init', '--bare', '-b', 'main', origin], { env, cwd: root })
    await mkdir(join(clone, '..'), { recursive: true })
    await run('git', ['clone', '--quiet', origin, clone], { env, cwd: root })
    await mkdir(join(clone, 'notes'), { recursive: true })
    await writeFile(join(clone, notePath), content)
    await mkdir(join(clone, '.holi'), { recursive: true })
    await copyFile(
      new URL('../src/main/vault/seed/vault/once/.holi/vault', import.meta.url),
      join(clone, '.holi/vault'),
    )
    await run('git', ['add', '-A'], { env, cwd: clone })
    await run('git', ['commit', '--quiet', '-m', 'Add fixture note'], { env, cwd: clone })
    await run('git', ['push', '--quiet', '-u', 'origin', 'main'], { env, cwd: clone })
    vaults.push({ remote, clone, origin, notePath, content })
  }
  await writeFile(
    join(profile, 'vaults.json'),
    serializeDemoVaults(
      vaults.map(({ remote, clone }) => ({
        remote,
        path: clone,
        name: remote.split('/')[1],
        lastOpenedAt: new Date(0).toISOString(),
      })),
    ),
  )
  await writeFile(join(profile, 'github-auth.json'), serializeDemoSession())
  return { env, profile, vaultRoot, vaults }
}
