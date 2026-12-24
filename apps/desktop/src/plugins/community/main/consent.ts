import { jsonFileStore } from '../../../main/plugin-api'

export interface ConsentStore {
  readable(): Promise<boolean>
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
    readable: () =>
      file.read().then(
        () => true,
        () => false,
      ),
    has: (id, commit) =>
      file.read().then(
        (all) => keyOf(id, commit) in all,
        () => false,
      ),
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
