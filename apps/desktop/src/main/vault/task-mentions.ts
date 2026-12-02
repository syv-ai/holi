/**
 * The tasks a pull brought that newly mention the person signed in
 * (docs/features/tasks.md). The rule is `@holi/shared`'s `taskMentionAdded`;
 * this is the git half, beside the comments' `pulledMentions`.
 *
 * No `electron` import: this loads under plain Node in the tests.
 */
import { taskMentionAdded, type TaskMentioned } from '@holi/shared'
import { changedBetween, tryGit } from '../git'

/** Every task file, at the root or in any folder. */
const TASK_FILES = ':(glob)**/task.*.md'

/** A task whose description a pull made name the person. */
export interface PulledTaskMention extends TaskMentioned {
  path: string
  /** Who wrote it: the commit author's GitHub login, else their git name, else `Someone`. */
  author: string
}

/**
 * The tasks changed between two commits (a pull's before and after) whose
 * description now mentions `login` and did not before. A task that only moved
 * is compared with itself at its old path, so moving it announces nothing.
 *
 * Only a merge's incoming side is in the range, so a mention written on this
 * machine is never found here. A task carries no author of its own, so who
 * mentioned the person is the author of the range's latest commit to it:
 * their GitHub login when `accountOf` knows it, as the activity feed shows
 * them, else the name git records.
 */
export async function pulledTaskMentions(
  root: string,
  from: string,
  to: string,
  login: string,
  accountOf: (sha: string, email: string) => Promise<string | null>,
): Promise<PulledTaskMention[]> {
  const show = async (rev: string, path: string): Promise<string | null> => {
    const r = await tryGit(root, ['show', `${rev}:${path}`])
    return r.ok ? r.stdout : null
  }
  const out: PulledTaskMention[] = []
  for (const { was, path } of await changedBetween(root, from, to, TASK_FILES)) {
    const after = await show(to, path)
    if (after === null) continue
    const mentioned = taskMentionAdded(await show(from, was), after, path, login)
    if (mentioned === null) continue
    out.push({ path, ...mentioned, author: await authorOf(root, from, to, path, accountOf) })
  }
  return out
}

/** The author of the latest commit in `from..to` that touched `path`. */
async function authorOf(
  root: string,
  from: string,
  to: string,
  path: string,
  accountOf: (sha: string, email: string) => Promise<string | null>,
): Promise<string> {
  const r = await tryGit(root, [
    'log',
    '-1',
    '--format=%H%x00%ae%x00%an',
    `${from}..${to}`,
    '--',
    path,
  ])
  const [sha = '', email = '', rawName = ''] = r.ok ? r.stdout.split('\0') : []
  const login = sha === '' ? null : await accountOf(sha, email)
  if (login !== null) return login
  // A teammate's name, printed in the inbox: one line, no invisible characters.
  const name = rawName.replace(/[\p{Cc}\p{Cf}]/gu, ' ').trim()
  return name === '' ? 'Someone' : name.slice(0, 60)
}
