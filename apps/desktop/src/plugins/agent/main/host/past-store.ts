import { join } from 'node:path'
import { jsonFileStore } from '../../../../main/plugin-api'
import { parsePastFile, type PastStore } from './pty-sessions'

export function openPastStore(userData: string, remote: string): PastStore {
  let setAside = false
  const file = jsonFileStore(join(userData, 'agent-pty-history.json'), parsePastFile, {
    guard: {
      onSetAside: (aside) => {
        setAside = true
        console.warn(
          `[agent] the session history could not be read and was set aside. History starts without it.\n${aside}`,
        )
      },
    },
  })
  return {
    read: async () => (await file.read())[remote] ?? [],
    write: async (list) => {
      await file.update((all) => ({ ...all, [remote]: list }))
    },
    setAside: () => setAside,
  }
}
