/**
 * The file tree's unread marks, per vault, kept in `userData`: what this
 * person has not looked at since someone else changed it. Machine-local like
 * subscriptions, never in the vault, because what one person has read is not
 * a fact about the vault. Main keeps it rather than the renderer because a
 * pull lands here whether or not a window is listening.
 *
 * The rules are `unreadAfterPull` and `markRead` in `@holi/shared`; this file
 * reads a pull's commits off git and keeps the result.
 */
import { isRemote, vaultRelPath, type PulledCommit, type PulledFileChange } from '@holi/shared'
import { jsonFileStore } from '../json-file-store'
import { runGit, tryGit } from '../git'

interface UnreadFile {
  version: 1
  remotes: Record<string, string[]>
}

const empty = (): UnreadFile => ({ version: 1, remotes: {} })

/** What does not parse is dropped: a lost unread mark costs a glance, not data. */
function parseUnread(raw: unknown): UnreadFile {
  const remotes = (raw as { version?: unknown; remotes?: unknown } | null)?.remotes
  if ((raw as { version?: unknown } | null)?.version !== 1 || typeof remotes !== 'object')
    return empty()
  const file = empty()
  for (const [remote, paths] of Object.entries(remotes ?? {})) {
    if (!isRemote(remote) || !Array.isArray(paths)) continue
    file.remotes[remote] = paths.filter((path): path is string => typeof path === 'string')
  }
  return file
}

const same = (a: readonly string[], b: readonly string[]) =>
  a.length === b.length && a.every((path, i) => path === b[i])

export type Unread = ReturnType<typeof createUnread>

export function createUnread(file: string) {
  const store = jsonFileStore<UnreadFile>(file, parseUnread, { cache: true })
  return {
    list: async (remote: string): Promise<string[]> => (await store.read()).remotes[remote] ?? [],
    /**
     * Replace one vault's set with `change(current)`. Resolves to the new set
     * when it changed, and to null when it did not, so a caller tells the
     * renderer only about a change.
     */
    async update(remote: string, change: (paths: string[]) => string[]): Promise<string[] | null> {
      const current = (await store.read()).remotes[remote] ?? []
      if (same(current, change(current))) return null
      let next: string[] = []
      await store.update((saved) => {
        next = change(saved.remotes[remote] ?? [])
        const remotes = { ...saved.remotes, [remote]: next }
        if (next.length === 0) delete remotes[remote]
        return { version: 1, remotes }
      })
      return next
    },
  }
}

/**
 * The commits a pull brought in, oldest first, each with its author's email
 * and the files it touched, renames followed. Merge commits list nothing: what
 * they merged is in the commits under them.
 */
export async function pulledCommits(
  root: string,
  from: string,
  to: string,
): Promise<PulledCommit[]> {
  const raw = await runGit(root, [
    'log',
    '-z',
    '--reverse',
    '--topo-order',
    '--no-merges',
    '-M',
    '--name-status',
    '--format=%x1e%ae',
    `${from}..${to}`,
  ])
  const commits: PulledCommit[] = []
  for (const record of raw.split('\x1e')) {
    // `-z`: the email, then each status and its one path (two for a rename);
    // the file list opens on the newline that ends the format line.
    const [author, ...fields] = record.split('\0').map((field) => field.replace(/^\n/, ''))
    if (author === undefined || author === '') continue
    const files: PulledFileChange[] = []
    for (let i = 0; i < fields.length;) {
      const status = fields[i++]!
      if (status === '') continue
      const was = fields[i++] ?? ''
      const path = status.startsWith('R') ? (fields[i++] ?? '') : was
      if (!isVaultPath(path) || (status.startsWith('R') && !isVaultPath(was))) continue
      if (status.startsWith('D')) files.push({ kind: 'deleted', path })
      else if (status.startsWith('R')) files.push({ kind: 'renamed', from: was, path })
      else files.push({ kind: 'changed', path })
    }
    commits.push({ author, files })
  }
  return commits
}

function isVaultPath(path: string): boolean {
  try {
    return path !== '' && vaultRelPath(path) === path
  } catch {
    return false
  }
}

/**
 * The emails this person's commits carry: the one git commits with in this
 * clone, and GitHub's noreply addresses for the signed-in account, which
 * commits made on github.com carry.
 */
export async function myEmails(
  root: string,
  viewer: { accountId: number; login: string } | null,
): Promise<string[]> {
  const configured = await tryGit(root, ['config', '--get', 'user.email'])
  const emails = configured.ok && configured.stdout.trim() !== '' ? [configured.stdout.trim()] : []
  if (viewer !== null)
    emails.push(
      `${viewer.login}@users.noreply.github.com`,
      `${viewer.accountId}+${viewer.login}@users.noreply.github.com`,
    )
  return emails
}
