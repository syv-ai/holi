import { randomBytes } from 'node:crypto'

type DisplayContext = { remote: string; root: string; path: string }

type DisplayOwner = DisplayContext & { valid: () => boolean }

export function createSubscriptionDisplayOwners() {
  const owners = new Map<string, DisplayOwner>()
  return {
    issue(args: DisplayOwner): { token: string; dispose: () => void } {
      const token = randomBytes(24).toString('base64url')
      const owner = { ...args }
      if (owners.size >= 512) owners.delete(owners.keys().next().value!)
      owners.set(token, owner)
      return {
        token,
        dispose: () => {
          owners.delete(token)
        },
      }
    },
    resolve(token: string, expected: DisplayContext): (() => boolean) | null {
      const owner = owners.get(token)
      if (
        !owner ||
        owner.remote !== expected.remote ||
        owner.root !== expected.root ||
        owner.path !== expected.path
      )
        return null
      const valid = (): boolean => {
        if (owners.get(token) !== owner) return false
        try {
          if (owner.valid()) return true
        } catch {}
        owners.delete(token)
        return false
      }
      return valid() ? valid : null
    },
  }
}
