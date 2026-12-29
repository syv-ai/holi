import { atom } from 'jotai'
import { activeRemoteRevisionValueAtom } from '@/plugin-api'

interface MailNavigationRequest {
  id: number
  remote: string
  mailbox: 'inbox'
  expectedAccountSub: string
  expectedBindingRevision: string
  remoteRevision: number
}

const sequenceAtom = atom(0)

export const mailNavigationRequestAtom = atom<MailNavigationRequest | null>(null)

export const requestMailNavigationAtom = atom(
  null,
  (get, set, request: Omit<MailNavigationRequest, 'id' | 'remoteRevision'>): void => {
    const id = get(sequenceAtom) + 1
    set(sequenceAtom, id)
    set(mailNavigationRequestAtom, {
      ...request,
      id,
      remoteRevision: get(activeRemoteRevisionValueAtom),
    })
  },
)

export const consumeMailNavigationAtom = atom(null, (get, set, id: number): void => {
  if (get(mailNavigationRequestAtom)?.id === id) set(mailNavigationRequestAtom, null)
})

export const taskThreadAtom = atom<{
  remote: string
  account: string
  id: string
  revision: number
} | null>(null)
