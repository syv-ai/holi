import type { CommitAccount } from './api'

const COMMIT_AUTHORS_RETRY_MS = 60 * 1000

interface Account {
  login: string
  avatarUrl: string | null
}

export interface CommitAuthors {
  identify(remote: string, sha: string, email: string): Account | null
  learn(remote: string, wanted: readonly { sha: string; email: string }[]): Promise<boolean>
  forget(remote?: string): void
}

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
      const unknown = wanted.some(
        (w) => !known.bySha.has(w.sha) && identify(remote, w.sha, w.email) === null,
      )
      if (!unknown || now() - known.askedAt < COMMIT_AUTHORS_RETRY_MS) return Promise.resolve(false)
      known.askedAt = now()
      const asking = fetch(remote)
        .then((accounts) => {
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
