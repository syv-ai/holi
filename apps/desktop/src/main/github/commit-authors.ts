/**
 * The GitHub account behind each commit's people, for the activity feed.
 *
 * Git knows a name and an email; GitHub knows which account an email belongs
 * to. One page of the repo's commits teaches both a commit's author account
 * (by sha) and, through its email, the account of that person's unpushed
 * commits and co-author trailers. A GitHub noreply address names its account
 * outright and needs no request.
 *
 * Kept in memory per vault, like the collaborator list (`members-cache.ts`),
 * and asked at most once a minute while something is still unknown: an
 * unpushed commit stays unknown until its push, and must not spend the rate
 * limit meanwhile. Only main holds the token; the renderer gets logins.
 *
 * No `electron` import: the tests hand in a fake fetch and clock.
 */
import type { CommitAccount } from './api'

/** How long an unanswered person waits before GitHub is asked again. */
const COMMIT_AUTHORS_RETRY_MS = 60 * 1000

interface Account {
  login: string
  avatarUrl: string | null
}

export interface CommitAuthors {
  /** The account behind `email` on commit `sha`, from what is known now. */
  identify(remote: string, sha: string, email: string): Account | null
  /**
   * Ask GitHub about `wanted` when one of them is unknown and the last ask is
   * a retry interval old. Resolves true when it learned an account, false
   * otherwise, and never rejects: offline, the names stand in.
   */
  learn(remote: string, wanted: readonly { sha: string; email: string }[]): Promise<boolean>
  /** Drop one vault's accounts, or every vault's (a sign-out). */
  forget(remote?: string): void
}

/** `12345+ada@users.noreply.github.com`, or the older `ada@users.noreply…`. */
function noreplyLogin(email: string): string | null {
  return (
    /^(?:\d+\+)?([a-z\d](?:[a-z\d-]*[a-z\d])?)@users\.noreply\.github\.com$/i.exec(email)?.[1] ??
    null
  )
}

export function createCommitAuthors(
  fetch: (remote: string) => Promise<CommitAccount[]>,
  now: () => number = Date.now,
): CommitAuthors {
  const vaults = new Map<
    string,
    {
      bySha: Map<string, { email: string; account: Account | null }>
      byEmail: Map<string, Account>
      askedAt: number
      asking: Promise<boolean> | null
    }
  >()
  const vault = (remote: string) => {
    let known = vaults.get(remote)
    if (known === undefined) {
      known = { bySha: new Map(), byEmail: new Map(), askedAt: -Infinity, asking: null }
      vaults.set(remote, known)
    }
    return known
  }

  function identify(remote: string, sha: string, email: string): Account | null {
    const known = vault(remote)
    const bySha = known.bySha.get(sha)
    if (bySha?.email.toLowerCase() === email.toLowerCase()) return bySha.account
    const byEmail = known.byEmail.get(email.toLowerCase())
    if (byEmail) return byEmail
    const login = noreplyLogin(email)
    return login === null ? null : { login, avatarUrl: null }
  }

  return {
    identify,
    learn(remote, wanted) {
      const known = vault(remote)
      if (known.asking !== null) return known.asking
      // A commit GitHub has answered for stays answered, even without an
      // account: asking again would not change it.
      const unknown = wanted.some(
        (w) => !known.bySha.has(w.sha) && identify(remote, w.sha, w.email) === null,
      )
      if (!unknown || now() - known.askedAt < COMMIT_AUTHORS_RETRY_MS) return Promise.resolve(false)
      known.askedAt = now()
      const asking = fetch(remote)
        .then((accounts) => {
          // A `forget` meanwhile (a sign-out) drops what this answer says.
          if (vaults.get(remote) !== known) return false
          let learned = false
          for (const { sha, email, login, avatarUrl } of accounts) {
            const account = login === null ? null : { login, avatarUrl }
            if (!known.bySha.has(sha) && account !== null) learned = true
            known.bySha.set(sha, { email, account })
            if (account !== null && !known.byEmail.has(email.toLowerCase())) {
              known.byEmail.set(email.toLowerCase(), account)
              learned = true
            }
          }
          return learned
        })
        .catch(() => false)
        .finally(() => {
          known.asking = null
        })
      known.asking = asking
      return asking
    },
    forget(remote) {
      if (remote === undefined) vaults.clear()
      else vaults.delete(remote)
    },
  }
}
