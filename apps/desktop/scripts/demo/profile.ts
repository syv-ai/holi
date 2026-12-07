/*
 * A throwaway Holi profile for a demo recording: a signed-in session, one
 * registered vault and that vault's origin, all under one directory that the
 * recording deletes afterwards. Nothing here touches GitHub or the person's
 * own profile; the app reads it through demo mode (src/main/demo-mode.ts).
 *
 *   <root>/profile          userData: vaults.json, github-auth.json
 *   <root>/origin.git       the vault's remote, a local bare repository
 *   <root>/vaults/<remote>  the managed clone, filled by seed-demo.mjs
 */
import { execFile } from 'node:child_process'
import { lstat, mkdir, readdir, writeFile } from 'node:fs/promises'
import { isAbsolute, join, resolve } from 'node:path'
import { promisify } from 'node:util'
import { serializeDemoSession, serializeDemoVaults } from './profile-state.mjs'

const exec = promisify(execFile)

/** The vault's identity: a remote nobody owns, so nothing can sync to GitHub. */
const DEMO_REMOTE = 'syv-demo/garden'

/** Who the recording is signed in as. The token is a dummy: demo mode is offline. */
type Author = readonly [name: string, email: string]
const ADA: Author = ['Ada Holm', 'ada@syv.ai']
/** A second member, so the activity feed and authorship show someone else. */
const GRACE: Author = ['Grace Lind', 'grace@syv.ai']
/** What Grace wrote of seed-demo.mjs's files; Ada wrote the rest. */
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

/** Builds a disposable signed-in profile and returns the directories Holi uses. */
export async function buildProfile(
  root: string,
  desktop: string,
): Promise<{ profile: string; vaults: string }> {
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
  const env = {
    PATH: '/usr/bin:/bin:/usr/sbin:/sbin',
    HOME: home,
    USERPROFILE: home,
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_CONFIG_GLOBAL: gitconfig,
    GIT_TERMINAL_PROMPT: '0',
    GIT_ASKPASS: '/usr/bin/false',
    SSH_ASKPASS: '/usr/bin/false',
    GIT_CONFIG_COUNT: '4',
    GIT_CONFIG_KEY_0: 'user.name',
    GIT_CONFIG_VALUE_0: 'Holi Demo Fixture',
    GIT_CONFIG_KEY_1: 'user.email',
    GIT_CONFIG_VALUE_1: 'fixture@holi.invalid',
    GIT_CONFIG_KEY_2: 'commit.gpgsign',
    GIT_CONFIG_VALUE_2: 'false',
    GIT_CONFIG_KEY_3: 'core.hooksPath',
    GIT_CONFIG_VALUE_3: '/dev/null',
  }
  await mkdir(profile, { recursive: true })
  await mkdir(vaults, { recursive: true })
  await mkdir(home, { recursive: true })
  await writeFile(gitconfig, '')

  await exec('git', ['init', '--bare', '-b', 'main', origin], { env })
  await exec('git', ['clone', '--quiet', origin, clone], { env })
  await exec(process.execPath, [join(desktop, 'scripts', 'seed-demo.mjs'), clone], { env })
  await git(clone, ['add', '--', ...GRACE_PATHS], ADA, env)
  await git(clone, ['commit', '--quiet', '-m', 'Kickoff notes and Nordlys'], GRACE, env)
  await git(clone, ['add', '-A'], ADA, env)
  await git(clone, ['commit', '--quiet', '-m', 'Customers, projects and Holis'], ADA, env)
  await git(clone, ['push', '--quiet', '-u', 'origin', 'main'], ADA, env)

  const entry = {
    remote: DEMO_REMOTE,
    path: clone,
    name: 'garden',
    lastOpenedAt: new Date(0).toISOString(),
  }
  await writeFile(join(profile, 'vaults.json'), serializeDemoVaults([entry]))
  await writeFile(join(profile, 'github-auth.json'), serializeDemoSession())
  return { profile, vaults }
}
