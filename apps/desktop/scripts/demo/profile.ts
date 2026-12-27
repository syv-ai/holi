import { execFile } from 'node:child_process'
import { lstat, mkdir, readdir, writeFile } from 'node:fs/promises'
import { dirname, isAbsolute, join, resolve } from 'node:path'
import { promisify } from 'node:util'
import { SETTINGS_LOCAL_FILE } from '@holi/shared'
import { serializeDemoSession, serializeDemoVaults } from './profile-state.mjs'
import { vaultGitignore } from '../../src/main/vault/seed/gitignore'
import { writeGoogleProfile } from './google'
import { ADA_GOOGLE, type DemoAccount } from './google-fixtures'

const exec = promisify(execFile)

const DEMO_REMOTE = 'syv-demo/garden'

export const GOOGLE_BY_VAULT: Record<string, DemoAccount> = { [DEMO_REMOTE]: ADA_GOOGLE }

type Author = readonly [name: string, email: string]
const ADA: Author = ['Ada Holm', 'ada@syv.ai']
const GRACE: Author = ['Grace Lind', 'grace@syv.ai']
const GRACE_PATHS = ['Meetings', 'kunder/nordlys']

const git = (cwd: string, args: string[], [name, email]: Author, env: NodeJS.ProcessEnv) =>
  exec(
    'git',
    [
      '-c',
      `user.name=${name}`,
      '-c',
      `user.email=${email}`,
      '-c',
      'commit.gpgsign=false',
      '-c',
      'core.hooksPath=/dev/null',
      '-c',
      'credential.helper=',
      ...args,
    ],
    { cwd, env },
  )

function inheritedEnv(parent: NodeJS.ProcessEnv): Record<string, string> {
  const dropped = new Set([
    'ELECTRON_RENDERER_URL',
    'ELECTRON_RUN_AS_NODE',
    'HOLI_GOOGLE_CLIENT_ID',
    'HOLI_GOOGLE_CLIENT_SECRET',
  ])
  return Object.fromEntries(
    Object.entries(parent).filter(
      (entry): entry is [string, string] =>
        entry[1] !== undefined && !dropped.has(entry[0]) && !/^git_/i.test(entry[0]),
    ),
  )
}

export async function buildProfile(
  root: string,
  desktop: string,
  parent: NodeJS.ProcessEnv = process.env,
): Promise<{ profile: string; vaults: string; env: Record<string, string> }> {
  if (!isAbsolute(root) || resolve(root) !== root)
    throw new Error('Demo fixture root must be an absolute normalized path')
  const rootStat = await lstat(root)
  if (
    !rootStat.isDirectory() ||
    rootStat.isSymbolicLink() ||
    (typeof process.getuid === 'function' && rootStat.uid !== process.getuid())
  )
    throw new Error('Demo fixture root must be an owned directory')
  if ((await readdir(root)).length !== 0) throw new Error('Demo fixture root must be empty')
  const profile = join(root, 'profile')
  const vaults = join(root, 'vaults')
  const origin = join(root, 'origin.git')
  const clone = join(vaults, ...DEMO_REMOTE.split('/'))
  const home = join(root, 'home')
  const gitconfig = join(root, 'gitconfig')
  const gitEnv = {
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_CONFIG_GLOBAL: gitconfig,
    GIT_TERMINAL_PROMPT: '0',
    GIT_ASKPASS: '/usr/bin/false',
    SSH_ASKPASS: '/usr/bin/false',
    GIT_CONFIG_COUNT: '4',
    GIT_CONFIG_KEY_0: 'user.name',
    GIT_CONFIG_VALUE_0: ADA[0],
    GIT_CONFIG_KEY_1: 'user.email',
    GIT_CONFIG_VALUE_1: ADA[1],
    GIT_CONFIG_KEY_2: 'commit.gpgsign',
    GIT_CONFIG_VALUE_2: 'false',
    GIT_CONFIG_KEY_3: 'core.hooksPath',
    GIT_CONFIG_VALUE_3: '/dev/null',
  }
  const env = { PATH: '/usr/bin:/bin:/usr/sbin:/sbin', HOME: home, USERPROFILE: home, ...gitEnv }
  await mkdir(profile, { recursive: true })
  await mkdir(vaults, { recursive: true })
  await mkdir(home, { recursive: true })
  await writeFile(gitconfig, '')

  await exec('git', ['init', '--bare', '-b', 'main', origin], { env })
  await exec('git', ['clone', '--quiet', origin, clone], { env })
  await exec(process.execPath, [join(desktop, 'scripts', 'seed-demo.mjs'), clone], { env })
  await writeFile(join(clone, '.gitignore'), vaultGitignore(null)!)
  await git(clone, ['add', '--', ...GRACE_PATHS], ADA, env)
  await git(clone, ['commit', '--quiet', '-m', 'Kickoff notes and Nordlys'], GRACE, env)
  await git(clone, ['add', '-A', '--', '.', ':(exclude)*.local.*'], ADA, env)
  await git(clone, ['commit', '--quiet', '-m', 'Customers, projects and Holis'], ADA, env)
  await git(clone, ['push', '--quiet', '-u', 'origin', 'main'], ADA, env)
  await git(clone, ['remote', 'set-head', 'origin', '--auto'], ADA, env)
  const settings = join(clone, SETTINGS_LOCAL_FILE)
  await mkdir(dirname(settings), { recursive: true })
  await writeFile(settings, 'colorScheme: dark\n')

  const entry = {
    remote: DEMO_REMOTE,
    path: clone,
    name: 'garden',
    lastOpenedAt: new Date(0).toISOString(),
  }
  await writeFile(join(profile, 'vaults.json'), serializeDemoVaults([entry]))
  await writeFile(join(profile, 'github-auth.json'), serializeDemoSession())
  await writeGoogleProfile(profile, GOOGLE_BY_VAULT)
  return { profile, vaults, env: { ...inheritedEnv(parent), ...gitEnv } }
}
