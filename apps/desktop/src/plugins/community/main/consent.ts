import { jsonFileStore, JsonFileUnreadableError } from '../../../main/plugin-api'

export interface ConsentStore {
  has(id: string, commit: string): Promise<boolean>
  grant(id: string, commit: string): Promise<void>
  forget(id: string): Promise<void>
}

const keyOf = (id: string, commit: string) => `${id}@${commit}`

export function createConsentStore(path: string, now = () => Date.now()): ConsentStore {
  const file = jsonFileStore(path, (raw): Record<string, number> =>
    typeof raw === 'object' && raw !== null && !Array.isArray(raw)
      ? Object.fromEntries(
          Object.entries(raw).filter((e): e is [string, number] => typeof e[1] === 'number'),
        )
      : {},
  )
  return {
    has: async (id, commit) => {
      try {
        return keyOf(id, commit) in (await file.read())
      } catch (error) {
        if (error instanceof JsonFileUnreadableError) return false
        throw error
      }
    },
    grant: async (id, commit) => {
      await file.update((all) => ({ ...all, [keyOf(id, commit)]: now() }))
    },
    forget: async (id) => {
      await file.update((all) =>
        Object.fromEntries(Object.entries(all).filter(([k]) => !k.startsWith(`${id}@`))),
      )
    },
  }
}
