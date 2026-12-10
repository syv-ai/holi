import { atom } from 'jotai'
import { activeRemoteRevisionValueAtom, openTabAtom } from '@/plugin-api'
import { googleAccountRevisionAtom } from './account'
import type { MailAddress } from './mail-types'

interface NewEventRequest {
  id: number
  remote: string
  remoteRevision: number
  sub: string | null
  accountRevision: number
  guest: MailAddress
}

const sequenceAtom = atom(0)

export const newEventRequestAtom = atom<NewEventRequest | null>(null)

export const requestNewEventAtom = atom(
  null,
  (get, set, request: { remote: string; sub: string | null; guest: MailAddress }): void => {
    const id = get(sequenceAtom) + 1
    set(sequenceAtom, id)
    set(newEventRequestAtom, {
      ...request,
      id,
      remoteRevision: get(activeRemoteRevisionValueAtom),
      accountRevision: get(googleAccountRevisionAtom),
    })
    set(openTabAtom, { kind: 'app', id: 'calendar' })
  },
)

export const consumeNewEventRequestAtom = atom(null, (get, set, id: number): void => {
  if (get(newEventRequestAtom)?.id === id) set(newEventRequestAtom, null)
})
