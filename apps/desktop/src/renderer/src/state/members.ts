import { cleanLogins, sameLogin } from '@holi/shared'
import { atom, useAtomValue, useSetAtom } from 'jotai'
import { useEffect } from 'react'
import { trpc } from '@/lib/trpc'
import { sessionAtom } from './session'
import { snapshotTasksAtom } from './tasks'
import { activeRemoteAtom } from './vaults'

const fetchedMembersAtom = atom<{ remote: string; logins: string[] } | null>(null)

function peopleList(logins: Iterable<string>, me: string | null): string[] {
  const isMe = (login: string) => me !== null && sameLogin(login, me)
  return cleanLogins(logins).sort((a, b) =>
    isMe(a) ? -1 : isMe(b) ? 1 : a.localeCompare(b, undefined, { sensitivity: 'base' }),
  )
}

export const memberLoginsAtom = atom((get): string[] => {
  const remote = get(activeRemoteAtom)
  const fetched = get(fetchedMembersAtom)
  const me = get(sessionAtom)?.login ?? null
  return peopleList(
    [
      ...(fetched !== null && fetched.remote === remote ? fetched.logins : []),
      ...(me === null ? [] : [me]),
      ...get(snapshotTasksAtom).items.flatMap((task) => task.assignees),
    ],
    me,
  )
})

export function useVaultMembers(): void {
  const remote = useAtomValue(activeRemoteAtom)
  const setFetched = useSetAtom(fetchedMembersAtom)
  useEffect(() => {
    if (remote === null) return
    let live = true
    trpc.github.collaborators
      .query({ remote })
      .then(({ collaborators }) => {
        if (live) setFetched({ remote, logins: collaborators.map((c) => c.login) })
      })
      .catch((err: unknown) => console.warn('[members] not listed:', err))
    return () => {
      live = false
    }
  }, [remote, setFetched])
}
