import { atom } from 'jotai'

import { trpc } from '@/lib/trpc'

export const subscriptionEpochAtom = atom(0)

export const setSubscriptionAtom = atom(
  null,
  async (get, set, input: { remote: string; path: string; enabled: boolean }) => {
    await trpc.subscriptions.set.mutate(input)
    set(subscriptionEpochAtom, get(subscriptionEpochAtom) + 1)
  },
)
