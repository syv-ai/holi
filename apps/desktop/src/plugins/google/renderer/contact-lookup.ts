import { atom } from 'jotai'

export type ContactLookup = (
  query: string,
  signal?: AbortSignal,
) => Promise<{ address: string; name?: string }[]>

export const contactLookupsAtom = atom<Record<string, ContactLookup | null | undefined>>({})
