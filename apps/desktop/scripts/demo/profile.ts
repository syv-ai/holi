/**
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
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { promisify } from 'node:util'

const exec = promisify(execFile)

/** The vault's identity: a remote nobody owns, so nothing can sync to GitHub. */
const DEMO_REMOTE = 'syv-demo/garden'

/** Who the recording is signed in as. The token is a dummy: demo mode is offline. */
const VIEWER = {
  token: 'holi-demo-not-a-token',
  accountId: 1001,
  login: 'ada-holm',
  name: 'Ada Holm',
  scopes: ['repo', 'read:user', 'read:org'],
}
type Author = readonly [name: string, email: string]
const ADA: Author = ['Ada Holm', 'ada@syv.ai']
/** A second member, so the activity feed and authorship show someone else. */
const GRACE: Author = ['Grace Lind', 'grace@syv.ai']
/** What Grace wrote of seed-demo.mjs's files; Ada wrote the rest. */
const GRACE_PATHS = ['Meetings', 'kunder/nordlys']

const git = (cwd: string, args: string[], [name, email]: Author = ADA) =>
  exec(
    'git',
    ['-c', `user.name=${name}`, '-c', `user.email=${email}`, '-c', 'commit.gpgsign=false', ...args],
    { cwd },
  )

/** Builds the profile under `root`, an empty directory, with the content of
 *  `apps/desktop` (`desktop`)'s seed-demo.mjs, and returns the directories
 *  the app is started with. */
export async function buildProfile(
  root: string,
  desktop: string,
): Promise<{ profile: string; vaults: string }> {
  const profile = join(root, 'profile')
  const vaults = join(root, 'vaults')
  const origin = join(root, 'origin.git')
  const clone = join(vaults, ...DEMO_REMOTE.split('/'))
  await mkdir(profile, { recursive: true })
  await mkdir(vaults, { recursive: true })

  await exec('git', ['init', '--bare', '-b', 'main', origin])
  await exec('git', ['clone', '--quiet', origin, clone])
  await exec(process.execPath, [join(desktop, 'scripts', 'seed-demo.mjs'), clone])
  await git(clone, ['add', '--', ...GRACE_PATHS])
  await git(clone, ['commit', '--quiet', '-m', 'Kickoff notes and Nordlys'], GRACE)
  await git(clone, ['add', '-A'])
  await git(clone, ['commit', '--quiet', '-m', 'Customers, projects and Holis'])
  await git(clone, ['push', '--quiet', '-u', 'origin', 'main'])

  const entry = {
    remote: DEMO_REMOTE,
    path: clone,
    name: 'garden',
    lastOpenedAt: new Date().toISOString(),
  }
  await writeFile(join(profile, 'vaults.json'), JSON.stringify([entry], null, 2))
  // The token store's envelope, "encrypted" by demo mode's plaintext storage.
  const data = Buffer.from(JSON.stringify(VIEWER)).toString('base64')
  await writeFile(join(profile, 'github-auth.json'), JSON.stringify({ v: 1, data }))
  return { profile, vaults }
}
