import { randomBytes } from 'node:crypto'
import { isInIgnoredDir, isLocalOnlyPath, isRemote, isSecretPath, vaultRelPath } from '@holi/shared'
import { canonicalGitHubRemote } from '../mdx-trust'
import { isNonContentPath } from './vault-files'

const SHA = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/i
const MAX_RECEIPTS = 512

type Entry = { path: string; revision: string }
type Receipt = {
  remote: string
  entries: readonly Entry[]
  valid: () => boolean
  acknowledge: (path: string, revision: string, valid: () => boolean) => Promise<unknown>
}

function validPath(path: string): boolean {
  try {
    return (
      vaultRelPath(path) === path &&
      !isInIgnoredDir(path) &&
      !isLocalOnlyPath(path) &&
      !isSecretPath(path) &&
      !isNonContentPath(path) &&
      path !== '.holi' &&
      !path.startsWith('.holi/')
    )
  } catch {
    return false
  }
}

function live(receipt: Receipt): boolean {
  try {
    return receipt.valid()
  } catch {
    return false
  }
}

/** Issues bounded, single-use proof for revisions captured by the server. */
export function createUnreadReceipts() {
  const receipts = new Map<string, Receipt>()
  return {
    capture(args: {
      remote: string
      entries: Entry[]
      valid: () => boolean
      acknowledge: Receipt['acknowledge']
    }): string | null {
      let remote: string
      try {
        remote = canonicalGitHubRemote(args.remote)
      } catch {
        return null
      }
      if (
        !isRemote(args.remote) ||
        !Array.isArray(args.entries) ||
        args.entries.some(
          (entry) =>
            !entry ||
            typeof entry.path !== 'string' ||
            !validPath(entry.path) ||
            typeof entry.revision !== 'string' ||
            !SHA.test(entry.revision),
        )
      )
        return null
      const receipt: Receipt = {
        remote,
        entries: args.entries.map(({ path, revision }) => ({ path, revision })),
        valid: args.valid,
        acknowledge: args.acknowledge,
      }
      if (!live(receipt)) return null
      const token = randomBytes(24).toString('base64url')
      if (receipts.size >= MAX_RECEIPTS) receipts.delete(receipts.keys().next().value!)
      receipts.set(token, receipt)
      return token
    },
    async acknowledge(args: { remote: string; path: string; receipt: string }): Promise<boolean> {
      const saved = receipts.get(args.receipt)
      receipts.delete(args.receipt)
      let remote: string
      try {
        remote = canonicalGitHubRemote(args.remote)
      } catch {
        return false
      }
      if (!saved || saved.remote !== remote || !validScope(args.path) || !live(saved)) return false
      const selected = saved.entries.filter(
        ({ path }) => args.path === '' || path === args.path || path.startsWith(`${args.path}/`),
      )
      if (selected.length === 0) return true
      const valid = () => live(saved)
      for (const entry of selected) {
        if (!valid()) return false
        await saved.acknowledge(entry.path, entry.revision, valid)
        if (!valid()) return false
      }
      return true
    },
  }
}

function validScope(path: string): boolean {
  if (path === '') return true
  try {
    return vaultRelPath(path) === path && !path.startsWith('/') && !path.includes('\\')
  } catch {
    return false
  }
}
