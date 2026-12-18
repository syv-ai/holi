import { taskMentionAdded, type TaskMentioned } from '@holi/shared'
import { changedBetween, tryGit } from '../git'

const TASK_FILES = ':(glob)**/task.*.md'

export interface PulledTaskMention extends TaskMentioned {
  path: string
  author: string
}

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
  const name = rawName.replace(/[\p{Cc}\p{Cf}]/gu, ' ').trim()
  return name === '' ? 'Someone' : name.slice(0, 60)
}
